import crypto from "crypto";
import CRMProject, { PROJECT_STATUSES, PROJECT_HEALTH, MILESTONE_STATUSES } from "../models/crm/crmProject.model.js";
import CRMTimeEntry from "../models/crm/crmTimeEntry.model.js";
import CRMInvoice from "../models/crm/crmInvoice.model.js";
import CRMDeal from "../models/crm/crmDeal.model.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import {
  parsePaging, isValidId, pick, isCrmAdmin, ownerFilter, dealOwnerFilter, activeUserExists, sendCrmError,
} from "../utils/crmQuery.js";
import { milestonesFromEstimate } from "../utils/crmInvoiceMath.js";

const round2 = (n) => Math.round(n * 100) / 100;
const notFound = (res, what = "Project") => res.status(404).json({ success: false, message: `${what} not found` });
const scope = (req, id) => (isValidId(String(id)) ? { _id: id, isDeleted: false, ...ownerFilter(req) } : null);

const logActivity = (projectId, type, title, body, performedBy, metadata = {}) =>
  CRMActivity.create({ type, title, body, metadata, relatedToType: "project", relatedToId: projectId, performedBy })
    .catch((e) => console.error("Activity log failed:", e.message));

// ── Auto-creation ────────────────────────────────────────────────────────────

// Creates the delivery project for a won IT-services deal. Idempotent: the unique index on `deal` means a
// repeated call (or two racing ones) returns the existing project instead of making a second.
export async function ensureProjectForDeal(deal, performedBy) {
  if (!deal || deal.status !== "won" || deal.businessUnit !== "ai") return null;
  const existing = await CRMProject.findOne({ deal: deal._id });
  if (existing) return existing;

  const est = deal.estimate;
  const start = new Date();
  const base = est ? round2((est.subtotal || 0) - (est.discount || 0)) : deal.value || 0;
  try {
    const project = await CRMProject.create({
      name: deal.title,
      deal: deal._id,
      company: deal.company, contact: deal.contact, lead: deal.lead,
      assignedTo: deal.assignedTo,
      currency: deal.currency || "INR",
      budget: base,
      startDate: start,
      milestones: milestonesFromEstimate(est, start),
      createdBy: performedBy,
    });
    await logActivity(project._id, "created", "Project created", `Created automatically when "${deal.title}" was won`, performedBy, { dealId: deal._id });
    await CRMActivity.create({
      type: "created", title: "Project created", body: `Delivery project started for ${deal.title}`,
      relatedToType: "deal", relatedToId: deal._id, performedBy, metadata: { projectId: project._id },
    }).catch(() => {});
    return project;
  } catch (err) {
    if (err?.code === 11000) return CRMProject.findOne({ deal: deal._id });
    throw err;
  }
}

// POST /projects { deal } — for a won deal whose project was never created (or was deleted).
export const createProject = async (req, res) => {
  try {
    const dealId = req.body.deal;
    if (!isValidId(String(dealId))) return res.status(400).json({ success: false, message: "deal is required" });
    const deal = await CRMDeal.findOne({ _id: dealId, isDeleted: false, ...(await dealOwnerFilter(req)) });
    if (!deal) return notFound(res, "Deal");
    if (deal.businessUnit !== "ai") return res.status(400).json({ success: false, message: "Projects are for IT-services deals" });
    if (deal.status !== "won") return res.status(400).json({ success: false, message: "Win the deal first. A project is created when it is won." });
    const stale = await CRMProject.findOne({ deal: deal._id, isDeleted: true });
    if (stale) {
      stale.isDeleted = false; stale.deletedAt = undefined;
      await stale.save();
      return res.status(201).json({ success: true, data: stale, message: "Project restored" });
    }
    const project = await ensureProjectForDeal(deal, req.admin._id);
    res.status(201).json({ success: true, data: project, message: "Project created" });
  } catch (err) {
    sendCrmError(res, err, "Failed to create project");
  }
};

// ── Projects ─────────────────────────────────────────────────────────────────

export const getProjects = async (req, res) => {
  try {
    const { page, limit, skip } = parsePaging(req.query, { max: 100 });
    const filter = { isDeleted: false, ...ownerFilter(req) };
    if (req.query.status) {
      if (!PROJECT_STATUSES.includes(req.query.status)) return res.status(400).json({ success: false, message: "Invalid status" });
      filter.status = req.query.status;
    }
    if (req.query.health && PROJECT_HEALTH.includes(req.query.health)) filter.health = req.query.health;
    if (req.query.company && isValidId(req.query.company)) filter.company = req.query.company;
    if (req.query.search?.trim()) filter.name = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

    const [data, total] = await Promise.all([
      CRMProject.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
        .populate("company", "name").populate("assignedTo", "name").lean(),
      CRMProject.countDocuments(filter),
    ]);
    res.json({ success: true, data, meta: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch projects");
  }
};

export async function computeProfitability(project) {
  const [hoursRows, invRows] = await Promise.all([
    CRMTimeEntry.aggregate([
      { $match: { project: project._id, isDeleted: false } },
      { $group: { _id: null, hours: { $sum: "$hours" }, billable: { $sum: { $cond: ["$billable", "$hours", 0] } } } },
    ]),
    CRMInvoice.aggregate([
      { $match: { project: project._id, isDeleted: false, status: { $in: ["sent", "paid"] } } },
      { $group: { _id: "$status", subtotal: { $sum: "$subtotal" }, total: { $sum: "$total" } } },
    ]),
  ]);
  const hours = round2(hoursRows[0]?.hours || 0);
  const invoiced = round2(invRows.reduce((a, r) => a + r.subtotal, 0));
  const collected = round2(invRows.find((r) => r._id === "paid")?.subtotal || 0);
  const notes = [];

  const cost = project.costPerHour == null ? null : round2(hours * project.costPerHour);
  if (cost === null) notes.push("Set the project's cost per hour to calculate cost and margin.");

  const raw = process.env.SETTLEMENT_OVERHEAD_PERCENT;
  const pct = raw === undefined || String(raw).trim() === "" ? NaN : Number(raw);
  const overheadKnown = Number.isFinite(pct) && pct >= 0 && pct <= 100;
  const overhead = overheadKnown ? round2(collected * pct / 100) : null;
  if (!overheadKnown) notes.push("Overhead percentage (SETTLEMENT_OVERHEAD_PERCENT) is not set, so overhead and margin are not calculated.");

  const margin = cost !== null && overhead !== null ? round2(collected - cost - overhead) : null;
  notes.push("Revenue counts paid invoices excluding tax. Money in different currencies is never converted.");
  return {
    currency: project.currency,
    hours: { logged: hours, billable: round2(hoursRows[0]?.billable || 0), planned: project.plannedHours || 0,
      burnPercent: project.plannedHours ? round2((hours / project.plannedHours) * 100) : null },
    revenue: { budget: project.budget, invoiced, collected, uninvoiced: round2(Math.max(0, project.budget - invoiced)) },
    cost, overhead, margin,
    marginPercent: margin !== null && collected > 0 ? round2((margin / collected) * 100) : null,
    notes,
  };
}

export const getProject = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const project = q && await CRMProject.findOne(q)
      .populate("deal", "title value currency stageKey status estimate.total")
      .populate("company", "name industry").populate("contact", "firstName lastName email phone")
      .populate("assignedTo", "name email").lean();
    if (!project) return notFound(res);
    const [profitability, activities] = await Promise.all([
      computeProfitability(project),
      CRMActivity.find({ relatedToType: "project", relatedToId: project._id }).sort({ createdAt: -1 }).limit(30).populate("performedBy", "name").lean(),
    ]);
    res.json({ success: true, data: { ...project, profitability, activities } });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch project");
  }
};

const dateOrNull = (v) => {
  if (v === undefined || v === null || v === "") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

// AMC terms from the form. An active AMC must have an end date, since renewals and SLAs hang off it.
export function cleanAmc(b) {
  if (!b || typeof b !== "object") return { error: "Invalid AMC terms" };
  const startDate = dateOrNull(b.startDate), endDate = dateOrNull(b.endDate);
  if (startDate === undefined || endDate === undefined) return { error: "Invalid AMC date" };
  const monthlyFee = Number(b.monthlyFee || 0), hoursIncluded = Number(b.hoursIncluded || 0);
  if (![monthlyFee, hoursIncluded].every((n) => Number.isFinite(n) && n >= 0)) return { error: "Fee and hours must be zero or more" };
  const active = b.active === true;
  if (active && !endDate) return { error: "An active AMC needs an end date" };
  if (startDate && endDate && endDate <= startDate) return { error: "AMC end date must be after the start date" };
  const slaTier = b.slaTier === "priority" ? "priority" : "standard";
  return { value: { active, startDate: startDate || undefined, endDate: endDate || undefined, monthlyFee, hoursIncluded, slaTier } };
}

// POST /projects/:id/portal-link { rotate? } returns the client's personal portal link. Rotating replaces the token,
// which stops the old link working.
export const createPortalLink = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const project = q && await CRMProject.findOne(q);
    if (!project) return notFound(res);
    if (!project.portalToken || req.body.rotate === true) {
      project.portalToken = crypto.randomBytes(18).toString("base64url");
      await project.save();
    }
    const base = (process.env.CRM_FRONTEND_URL || "https://crm.technohana.in").replace(/\/$/, "");
    await logActivity(project._id, "note", req.body.rotate === true ? "Portal link replaced" : "Portal link created", "Client portal link generated", req.admin._id);
    res.json({ success: true, data: { link: `${base}/portal/${project.portalToken}` }, message: "Portal link ready" });
  } catch (err) {
    sendCrmError(res, err, "Failed to create the portal link");
  }
};

const PROJECT_FIELDS = ["name", "status", "health", "startDate", "endDate", "plannedHours", "costPerHour", "notes"];

export const updateProject = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const project = q && await CRMProject.findOne(q);
    if (!project) return notFound(res);
    const f = pick(req.body, PROJECT_FIELDS);
    if (f.status !== undefined && !PROJECT_STATUSES.includes(f.status)) return res.status(400).json({ success: false, message: "Invalid status" });
    if (f.health !== undefined && !PROJECT_HEALTH.includes(f.health)) return res.status(400).json({ success: false, message: "Invalid health" });
    if (f.name !== undefined && !String(f.name).trim()) return res.status(400).json({ success: false, message: "Name is required" });
    // Blank clears: planned hours back to 0, cost per hour back to "unknown" (null).
    for (const [k, blank] of [["plannedHours", 0], ["costPerHour", null]]) {
      if (f[k] === undefined) continue;
      if (f[k] === "" || f[k] === null) { f[k] = blank; continue; }
      f[k] = Number(f[k]);
      if (!Number.isFinite(f[k]) || f[k] < 0) return res.status(400).json({ success: false, message: `Invalid ${k}` });
    }
    for (const k of ["startDate", "endDate"]) {
      if (f[k] === "" || f[k] === null) { f[k] = undefined; continue; }
      if (f[k] !== undefined && Number.isNaN(new Date(f[k]).getTime())) return res.status(400).json({ success: false, message: `Invalid ${k}` });
    }
    if (isCrmAdmin(req) && req.body.assignedTo !== undefined) {
      if (req.body.assignedTo && !(await activeUserExists(req.body.assignedTo))) return res.status(400).json({ success: false, message: "Invalid assignee" });
      project.assignedTo = req.body.assignedTo || null;
    }
    if (req.body.amc !== undefined) {
      const amc = cleanAmc(req.body.amc);
      if (amc.error) return res.status(400).json({ success: false, message: amc.error });
      project.amc = amc.value;
    }
    const prev = { status: project.status, health: project.health };
    Object.assign(project, f);
    await project.save();
    if (f.status && f.status !== prev.status) await logActivity(project._id, "status_change", "Status changed", `Project status ${prev.status} → ${f.status}`, req.admin._id);
    if (f.health && f.health !== prev.health) await logActivity(project._id, "status_change", "Health changed", `Project health ${prev.health} → ${f.health}`, req.admin._id);
    res.json({ success: true, data: project, message: "Project updated" });
  } catch (err) {
    sendCrmError(res, err, "Failed to update project");
  }
};

export const deleteProject = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const project = q && await CRMProject.findOne(q);
    if (!project) return notFound(res);
    project.isDeleted = true; project.deletedAt = new Date();
    await project.save();
    res.json({ success: true, message: "Project deleted" });
  } catch (err) {
    sendCrmError(res, err, "Failed to delete project");
  }
};

export const updateMilestone = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const project = q && await CRMProject.findOne(q);
    if (!project) return notFound(res);
    const m = project.milestones.id(req.params.mid);
    if (!m) return notFound(res, "Milestone");
    if (req.body.status !== undefined) {
      if (!MILESTONE_STATUSES.includes(req.body.status)) return res.status(400).json({ success: false, message: "Invalid status" });
      m.status = req.body.status;
    }
    if (req.body.dueDate !== undefined) {
      if (req.body.dueDate && Number.isNaN(new Date(req.body.dueDate).getTime())) return res.status(400).json({ success: false, message: "Invalid due date" });
      m.dueDate = req.body.dueDate || undefined;
    }
    await project.save();
    if (req.body.status) await logActivity(project._id, "status_change", "Milestone updated", `"${m.title}" is now ${m.status.replace("_", " ")}`, req.admin._id);
    res.json({ success: true, data: project, message: "Milestone updated" });
  } catch (err) {
    sendCrmError(res, err, "Failed to update milestone");
  }
};

// ── Time entries ─────────────────────────────────────────────────────────────

const parseDay = (v) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};
const entryFields = (b) => {
  const date = parseDay(b.date);
  const hours = Number(b.hours);
  if (!date) return { error: "Date must be YYYY-MM-DD" };
  if (date.getTime() > Date.now() + 36 * 3600 * 1000) return { error: "Time can't be logged for a future date" };
  if (!Number.isFinite(hours) || hours < 0.25 || hours > 24) return { error: "Hours must be between 0.25 and 24" };
  return { value: { date, hours: Math.round(hours * 4) / 4, note: typeof b.note === "string" ? b.note.trim().slice(0, 500) : "", billable: b.billable !== false } };
};

export const getTimeEntries = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const project = q && await CRMProject.findOne(q).select("_id").lean();
    if (!project) return notFound(res);
    const data = await CRMTimeEntry.find({ project: project._id, isDeleted: false }).sort({ date: -1, createdAt: -1 }).limit(500).populate("user", "name").lean();
    const byUser = {};
    data.forEach((e) => { const k = e.user?.name || "Unknown"; byUser[k] = round2((byUser[k] || 0) + e.hours); });
    res.json({ success: true, data, summary: { total: round2(data.reduce((a, e) => a + e.hours, 0)), byUser } });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch time entries");
  }
};

export const logTime = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const project = q && await CRMProject.findOne(q).select("_id status").lean();
    if (!project) return notFound(res);
    if (["completed", "cancelled"].includes(project.status)) return res.status(409).json({ success: false, message: `This project is ${project.status}. Reopen it to log time.` });
    const { value, error } = entryFields(req.body);
    if (error) return res.status(400).json({ success: false, message: error });
    const entry = await CRMTimeEntry.create({ ...value, project: project._id, user: req.admin._id });
    res.status(201).json({ success: true, data: entry, message: "Time logged" });
  } catch (err) {
    sendCrmError(res, err, "Failed to log time");
  }
};

// Everyone edits and deletes their own entries; admins can change anyone's.
const ownEntry = async (req) => {
  if (!isValidId(String(req.params.entryId))) return null;
  const q = scope(req, req.params.id);
  const project = q && await CRMProject.findOne(q).select("_id").lean();
  if (!project) return null;
  const filter = { _id: req.params.entryId, project: project._id, isDeleted: false };
  if (!isCrmAdmin(req)) filter.user = req.admin._id;
  return CRMTimeEntry.findOne(filter);
};

export const updateTimeEntry = async (req, res) => {
  try {
    const entry = await ownEntry(req);
    if (!entry) return notFound(res, "Time entry");
    const { value, error } = entryFields({ date: entry.date.toISOString().slice(0, 10), hours: entry.hours, billable: entry.billable, note: entry.note, ...req.body });
    if (error) return res.status(400).json({ success: false, message: error });
    Object.assign(entry, value);
    await entry.save();
    res.json({ success: true, data: entry });
  } catch (err) {
    sendCrmError(res, err, "Failed to update time entry");
  }
};

export const deleteTimeEntry = async (req, res) => {
  try {
    const entry = await ownEntry(req);
    if (!entry) return notFound(res, "Time entry");
    entry.isDeleted = true;
    await entry.save();
    res.json({ success: true, message: "Time entry deleted" });
  } catch (err) {
    sendCrmError(res, err, "Failed to delete time entry");
  }
};
