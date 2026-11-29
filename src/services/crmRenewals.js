// AMC renewals and training <-> IT cross-sell. Reads only; the one write is the renewal task job, which creates
// internal CRM tasks (no emails or messages go to anyone).
import CRMProject from "../models/crm/crmProject.model.js";
import CRMDeal from "../models/crm/crmDeal.model.js";
import CRMTask from "../models/crm/crmTask.model.js";
import { ownerFilter, dealOwnerFilter } from "../utils/crmQuery.js";
import { queueMail, notifyRenewalDue } from "./crmSupportNotify.js";

const DAY_MS = 86400000;
const REMIND_WITHIN_DAYS = 45;   // a renewal task appears this long before the AMC ends
const EXPIRED_GRACE_DAYS = 60;   // lapsed AMCs stay listed (and chased) this long after they end

export const daysUntil = (date, now = new Date()) => Math.ceil((new Date(date).getTime() - now.getTime()) / DAY_MS);
export const renewalState = (daysLeft) => (daysLeft < 0 ? "expired" : daysLeft <= 30 ? "due_soon" : "upcoming");

// Active AMCs ending within `days` (or lapsed recently), soonest first.
export async function listAmcRenewals(req, { days = 90, now = new Date() } = {}) {
  const horizon = new Date(now.getTime() + days * DAY_MS);
  const floor = new Date(now.getTime() - EXPIRED_GRACE_DAYS * DAY_MS);
  const projects = await CRMProject.find({
    isDeleted: false, "amc.active": true, "amc.endDate": { $gte: floor, $lte: horizon }, ...ownerFilter(req),
  }).sort({ "amc.endDate": 1 }).limit(200).populate("company", "name").populate("assignedTo", "name").lean();

  const keys = projects.map((p) => `amc-renewal:${p._id}:${new Date(p.amc.endDate).toISOString().slice(0, 10)}`);
  const tasks = keys.length ? await CRMTask.find({ sequenceKey: { $in: keys }, isDeleted: false }).select("sequenceKey status").lean() : [];
  const taskByKey = Object.fromEntries(tasks.map((t) => [t.sequenceKey, t.status]));

  return projects.map((p, i) => {
    const daysLeft = daysUntil(p.amc.endDate, now);
    return {
      _id: p._id, name: p.name, company: p.company?.name || null, owner: p.assignedTo?.name || null, currency: p.currency,
      endDate: p.amc.endDate, monthlyFee: p.amc.monthlyFee, annualValue: Math.round(p.amc.monthlyFee * 12 * 100) / 100,
      slaTier: p.amc.slaTier, daysLeft, state: renewalState(daysLeft), taskStatus: taskByKey[keys[i]] || null,
    };
  });
}

// Companies sold one side of the business but not the other. "Sold" means a won deal.
export async function listCrossSell(req, { limit = 100 } = {}) {
  const match = { isDeleted: false, status: "won", company: { $ne: null }, ...(await dealOwnerFilter(req)) };
  const rows = await CRMDeal.aggregate([
    { $match: match },
    { $group: {
      _id: "$company",
      itDeals: { $sum: { $cond: [{ $eq: ["$businessUnit", "ai"] }, 1, 0] } },
      trainingDeals: { $sum: { $cond: [{ $in: ["$businessUnit", ["b2b", "b2c"]] }, 1, 0] } },
      itValue: { $sum: { $cond: [{ $eq: ["$businessUnit", "ai"] }, { $ifNull: ["$value", 0] }, 0] } },
      trainingValue: { $sum: { $cond: [{ $in: ["$businessUnit", ["b2b", "b2c"]] }, { $ifNull: ["$value", 0] }, 0] } },
      currency: { $first: "$currency" },
      lastWonAt: { $max: "$wonAt" },
    } },
    { $lookup: { from: "crmcompanies", localField: "_id", foreignField: "_id", as: "company" } },
    { $unwind: "$company" },
    { $match: { "company.isDeleted": { $ne: true } } },
    { $sort: { lastWonAt: -1 } },
    { $limit: 500 },
  ]);
  const shape = (r) => ({ companyId: r._id, company: r.company.name, currency: r.currency, itDeals: r.itDeals, trainingDeals: r.trainingDeals, lastWonAt: r.lastWonAt });
  return {
    // IT clients who have never bought training: offer team upskilling on what was built.
    trainingOpportunities: rows.filter((r) => r.itDeals > 0 && r.trainingDeals === 0).slice(0, limit).map(shape),
    // Training clients who have never bought IT services: offer build, automation or AI work.
    itOpportunities: rows.filter((r) => r.trainingDeals > 0 && r.itDeals === 0).slice(0, limit).map(shape),
  };
}

// Creates one follow-up task per expiring AMC (idempotent: a task for the same project and end date is never made twice,
// even if the previous one was completed). Returns how many were created.
export async function createRenewalTasks(now = new Date()) {
  const horizon = new Date(now.getTime() + REMIND_WITHIN_DAYS * DAY_MS);
  const floor = new Date(now.getTime() - EXPIRED_GRACE_DAYS * DAY_MS);
  const projects = await CRMProject.find({
    isDeleted: false, "amc.active": true, "amc.endDate": { $gte: floor, $lte: horizon }, status: { $ne: "cancelled" },
  }).select("name assignedTo amc currency").limit(500).lean();

  let created = 0;
  for (const p of projects) {
    const key = `amc-renewal:${p._id}:${new Date(p.amc.endDate).toISOString().slice(0, 10)}`;
    if (await CRMTask.exists({ sequenceKey: key })) continue;
    const left = daysUntil(p.amc.endDate, now);
    const due = new Date(Math.max(now.getTime(), new Date(p.amc.endDate).getTime() - 14 * DAY_MS));
    try {
      await CRMTask.create({
        title: left < 0 ? `AMC lapsed: ${p.name}` : `Renew AMC: ${p.name}`,
        description: `AMC ${left < 0 ? "ended" : "ends"} on ${new Date(p.amc.endDate).toISOString().slice(0, 10)}. Monthly fee ${p.amc.monthlyFee} ${p.currency}.`,
        type: "follow_up", priority: left <= 14 ? "high" : "medium", assignedTo: p.assignedTo, dueDate: due,
        relatedToType: "project", relatedToId: p._id, sequenceKey: key,
      });
      created += 1;
      queueMail("renewal due", () => notifyRenewalDue(p, left));
    } catch (err) {
      console.error(`[amc-renewal] task for ${p.name} failed:`, err.message);
    }
  }
  return created;
}
