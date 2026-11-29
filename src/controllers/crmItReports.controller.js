// IT-services reports. Everything is aggregated from stored records; where an input is unknown the figure is null with a
// note, never an estimate. Money is in major units per currency and is never converted or summed across currencies.
import CRMDeal from "../models/crm/crmDeal.model.js";
import CRMLead from "../models/crm/crmLead.model.js";
import CRMProject from "../models/crm/crmProject.model.js";
import CRMInvoice from "../models/crm/crmInvoice.model.js";
import { sendCrmError } from "../utils/crmQuery.js";
import { computeProfitability } from "./crmProject.controller.js";
import { listAmcRenewals } from "../services/crmRenewals.js";

const round2 = (n) => Math.round(n * 100) / 100;
const cur = (c) => String(c || "INR").toUpperCase();
const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

function parseRange(q, now = new Date()) {
  const to = isDay(q.to) ? new Date(`${q.to}T23:59:59.999Z`) : now;
  const from = isDay(q.from) ? new Date(`${q.from}T00:00:00.000Z`) : new Date(to.getTime() - 90 * 86400000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) return { error: "Invalid date range" };
  if ((to - from) / 86400000 > 800) return { error: "Date range cannot exceed 800 days" };
  return { from, to };
}

// Value of each service across IT deals, from the estimate line items (before discount and tax).
async function pipelineByService(range) {
  const rows = await CRMDeal.aggregate([
    { $match: { isDeleted: false, businessUnit: "ai", estimate: { $exists: true }, createdAt: { $gte: range.from, $lte: range.to } } },
    { $unwind: "$estimate.lineItems" },
    { $group: {
      _id: { service: "$estimate.lineItems.name", currency: { $toUpper: { $ifNull: ["$currency", "INR"] } }, status: "$status" },
      amount: { $sum: "$estimate.lineItems.amount" }, deals: { $addToSet: "$_id" },
    } },
  ]);
  const map = new Map();
  for (const r of rows) {
    const key = `${r._id.service}|${r._id.currency}`;
    const row = map.get(key) || { service: r._id.service, currency: r._id.currency, open: { amount: 0, deals: 0 }, won: { amount: 0, deals: 0 }, lost: { amount: 0, deals: 0 } };
    row[r._id.status] = { amount: round2(r.amount), deals: r.deals.length };
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => (b.won.amount + b.open.amount) - (a.won.amount + a.open.amount));
}

// IT leads by source: how many, how many closed won/lost, and the win rate among the closed ones.
async function winRateBySource(range) {
  const rows = await CRMLead.aggregate([
    { $match: { isDeleted: false, isDuplicate: { $ne: true }, engagementType: { $exists: true, $ne: null }, createdAt: { $gte: range.from, $lte: range.to } } },
    { $group: {
      _id: "$source", leads: { $sum: 1 },
      won: { $sum: { $cond: [{ $in: ["$status", ["won", "enrolled"]] }, 1, 0] } },
      lost: { $sum: { $cond: [{ $in: ["$status", ["lost", "junk"]] }, 1, 0] } },
    } },
    { $sort: { leads: -1 } },
  ]);
  return rows.map((r) => ({
    source: r._id || "unknown", leads: r.leads, won: r.won, lost: r.lost,
    // Open leads aren't counted against the rate, so a new source isn't shown as 0% before anything has closed.
    winRate: r.won + r.lost > 0 ? round2((r.won / (r.won + r.lost)) * 100) : null,
  }));
}

async function projectProfitability() {
  const projects = await CRMProject.find({ isDeleted: false, status: { $ne: "cancelled" } })
    .sort({ updatedAt: -1 }).limit(50).populate("company", "name").lean();
  const out = await Promise.all(projects.map(async (p) => {
    const f = await computeProfitability(p);
    return { _id: p._id, name: p.name, company: p.company?.name || null, status: p.status, currency: p.currency,
      budget: f.revenue.budget, collected: f.revenue.collected, hours: f.hours.logged, cost: f.cost, margin: f.margin, marginPercent: f.marginPercent };
  }));
  return out;
}

async function forecast(now = new Date()) {
  const [open, outstanding, amcs] = await Promise.all([
    CRMDeal.aggregate([
      { $match: { isDeleted: false, businessUnit: "ai", status: "open" } },
      { $group: { _id: { $toUpper: { $ifNull: ["$currency", "INR"] } },
        pipeline: { $sum: { $ifNull: ["$value", 0] } },
        weighted: { $sum: { $multiply: [{ $ifNull: ["$value", 0] }, { $divide: [{ $ifNull: ["$probability", 0] }, 100] }] } }, deals: { $sum: 1 } } },
    ]),
    CRMInvoice.aggregate([
      { $match: { isDeleted: false, status: "sent" } },
      { $group: { _id: { $toUpper: { $ifNull: ["$currency", "INR"] } }, amount: { $sum: "$total" }, invoices: { $sum: 1 } } },
    ]),
    CRMProject.find({ isDeleted: false, "amc.active": true, "amc.endDate": { $gt: now } }).select("amc currency").lean(),
  ]);
  // Recurring fees still to come over the next 12 months, only while each AMC is in force.
  const recurring = {};
  for (const p of amcs) {
    const months = Math.min(12, Math.max(0, (new Date(p.amc.endDate) - now) / (30.44 * 86400000)));
    recurring[cur(p.currency)] = round2((recurring[cur(p.currency)] || 0) + p.amc.monthlyFee * months);
  }
  const currencies = new Set([...open.map((r) => r._id), ...outstanding.map((r) => r._id), ...Object.keys(recurring)]);
  return [...currencies].sort().map((c) => {
    const o = open.find((r) => r._id === c), i = outstanding.find((r) => r._id === c);
    return {
      currency: c,
      openPipeline: round2(o?.pipeline || 0), weightedPipeline: round2(o?.weighted || 0), openDeals: o?.deals || 0,
      outstandingInvoices: round2(i?.amount || 0), outstandingCount: i?.invoices || 0,
      recurringNext12Months: recurring[c] || 0,
    };
  });
}

export const getItReports = async (req, res) => {
  try {
    const range = parseRange(req.query);
    if (range.error) return res.status(400).json({ success: false, message: range.error });
    const [byService, bySource, projects, fc, renewals] = await Promise.all([
      pipelineByService(range), winRateBySource(range), projectProfitability(), forecast(), listAmcRenewals(req, { days: 365 }),
    ]);
    res.json({
      success: true,
      data: {
        range: { from: range.from.toISOString().slice(0, 10), to: range.to.toISOString().slice(0, 10) },
        byService, bySource, projects, forecast: fc,
        renewalsNext12Months: renewals.filter((r) => r.daysLeft >= 0).length,
        notes: [
          "Service values come from estimate line items before discount and tax.",
          "Win rate counts only leads that have closed (won or lost); open leads are left out.",
          "The forecast is weighted open pipeline, unpaid sent invoices and AMC fees until each contract ends. Currencies are never combined.",
          "Project margin is blank when a cost per hour or the overhead percentage is not set.",
        ],
      },
    });
  } catch (err) {
    sendCrmError(res, err, "Failed to build the IT services report");
  }
};
