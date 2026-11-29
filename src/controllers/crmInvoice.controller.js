import CRMInvoice, { INVOICE_STATUSES } from "../models/crm/crmInvoice.model.js";
import CRMProject from "../models/crm/crmProject.model.js";
import CRMDeal from "../models/crm/crmDeal.model.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import { nextSequence } from "../models/crm/crmCounter.model.js";
import {
  parsePaging, isValidId, ownerFilter, dealOwnerFilter, sendCrmError,
} from "../utils/crmQuery.js";
import { priceInvoice, isOverdue } from "../utils/crmInvoiceMath.js";
import { createInvoicePaymentLink, cancelInvoicePaymentLink, afterPaid } from "../services/crmInvoicePayments.js";
import { generateInvoicePdf } from "../utils/generateInvoicePdf.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const notFound = (res) => res.status(404).json({ success: false, message: "Invoice not found" });
const scope = (req, id) => (isValidId(String(id)) ? { _id: id, isDeleted: false, ...ownerFilter(req) } : null);
const withFlags = (inv) => ({ ...inv, overdue: isOverdue(inv) });

const log = (invoice, title, body, performedBy, metadata = {}) =>
  CRMActivity.create({ type: "note", title, body, metadata, relatedToType: "invoice", relatedToId: invoice._id, performedBy })
    .catch((e) => console.error("Activity log failed:", e.message));

// Calendar year in IST, so an invoice raised on 31 Dec evening IST doesn't get next year's series.
const istYear = (d = new Date()) => new Date(d.getTime() + 330 * 60 * 1000).getUTCFullYear();
async function nextInvoiceNumber() {
  const year = istYear();
  const seq = await nextSequence(`invoice-${year}`);
  return `INV-C-${year}-${String(seq).padStart(4, "0")}`;
}

// Only fields the caller actually sent are returned, so merging over defaults never blanks them.
const BILL_TO_LIMITS = { name: 200, company: 200, email: 200, address: 500, gstin: 20 };
const cleanBillTo = (b) => {
  const out = {};
  if (!b || typeof b !== "object") return out;
  for (const [key, max] of Object.entries(BILL_TO_LIMITS)) {
    if (b[key] === undefined || b[key] === null) continue;
    let v = String(b[key]).trim().slice(0, max);
    if (key === "email") v = v.toLowerCase();
    if (key === "gstin") v = v.toUpperCase();
    out[key] = v;
  }
  return out;
};

const dueFrom = (body, fallbackDays = 15) => {
  if (body.dueDate) {
    const d = new Date(body.dueDate);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const days = body.dueInDays === undefined || body.dueInDays === "" ? fallbackDays : Number(body.dueInDays);
  return Number.isFinite(days) && days >= 0 && days <= 365 ? new Date(Date.now() + days * DAY_MS) : null;
};

async function defaultBillTo(deal) {
  const d = await CRMDeal.findById(deal._id).populate("company", "name").populate("contact", "firstName lastName email").lean();
  const c = d?.contact;
  return {
    name: c ? [c.firstName, c.lastName].filter(Boolean).join(" ") : "",
    company: d?.company?.name || "",
    email: c?.email || "",
  };
}

// Creates the invoice document with a fresh sequential number. Retries once if a number was taken meanwhile.
async function createWithNumber(fields) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await CRMInvoice.create({ ...fields, number: await nextInvoiceNumber() });
    } catch (err) {
      if (!(err?.code === 11000 && /number/.test(err.message || "") && attempt === 0)) throw err;
    }
  }
  return null;
}

// ── Reads ────────────────────────────────────────────────────────────────────

export const getInvoices = async (req, res) => {
  try {
    const { page, limit, skip } = parsePaging(req.query, { max: 100 });
    const filter = { isDeleted: false, ...ownerFilter(req) };
    const { status, project, deal, search } = req.query;
    if (project) { if (!isValidId(project)) return res.status(400).json({ success: false, message: "Invalid project" }); filter.project = project; }
    if (deal) { if (!isValidId(deal)) return res.status(400).json({ success: false, message: "Invalid deal" }); filter.deal = deal; }
    if (status === "overdue") { filter.status = "sent"; filter.dueDate = { $lt: new Date() }; }
    else if (status) {
      if (!INVOICE_STATUSES.includes(status)) return res.status(400).json({ success: false, message: "Invalid status" });
      filter.status = status;
    }
    if (search?.trim()) {
      const re = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [{ number: re }, { "billTo.name": re }, { "billTo.company": re }];
    }
    const [rows, total, sums] = await Promise.all([
      CRMInvoice.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
        .populate("project", "name").populate("deal", "title").lean(),
      CRMInvoice.countDocuments(filter),
      CRMInvoice.aggregate([
        { $match: { isDeleted: false, ...ownerFilter(req), status: { $in: ["sent", "paid"] } } },
        { $group: { _id: { status: "$status", currency: "$currency", overdue: { $cond: [{ $and: [{ $eq: ["$status", "sent"] }, { $lt: ["$dueDate", new Date()] }] }, true, false] } }, total: { $sum: "$total" } } },
      ]),
    ]);
    // Per-currency totals; currencies are never summed together.
    const summary = {};
    for (const s of sums) {
      const c = (summary[s._id.currency] ||= { outstanding: 0, overdue: 0, paid: 0 });
      if (s._id.status === "paid") c.paid += s.total;
      else { c.outstanding += s.total; if (s._id.overdue) c.overdue += s.total; }
    }
    res.json({ success: true, data: rows.map(withFlags), summary, meta: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch invoices");
  }
};

export const getInvoice = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const inv = q && await CRMInvoice.findOne(q).populate("project", "name").populate("deal", "title").lean();
    if (!inv) return notFound(res);
    const activities = await CRMActivity.find({ relatedToType: "invoice", relatedToId: inv._id }).sort({ createdAt: -1 }).limit(20).populate("performedBy", "name").lean();
    res.json({ success: true, data: { ...withFlags(inv), activities } });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch invoice");
  }
};

export const getInvoicePdf = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const inv = q && await CRMInvoice.findOne(q).lean();
    if (!inv) return notFound(res);
    const pdf = await generateInvoicePdf(inv, { paymentUrl: inv.status !== "paid" ? inv.payment?.shortUrl : undefined });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${inv.number}.pdf"`);
    res.send(pdf);
  } catch (err) {
    sendCrmError(res, err, "Failed to generate the invoice PDF");
  }
};

// ── Create / edit ────────────────────────────────────────────────────────────

// POST /projects/:id/milestones/:mid/invoice — bills one milestone using the amounts frozen on it.
export const createMilestoneInvoice = async (req, res) => {
  try {
    if (!isValidId(String(req.params.id))) return res.status(404).json({ success: false, message: "Project not found" });
    const project = await CRMProject.findOne({ _id: req.params.id, isDeleted: false, ...ownerFilter(req) });
    if (!project) return res.status(404).json({ success: false, message: "Project not found" });
    const m = project.milestones.id(req.params.mid);
    if (!m) return res.status(404).json({ success: false, message: "Milestone not found" });
    if (m.invoice) return res.status(409).json({ success: false, message: "This milestone is already invoiced" });
    if (!(m.baseAmount > 0)) return res.status(400).json({ success: false, message: "This milestone has no amount to invoice" });

    const due = dueFrom(req.body);
    if (!due) return res.status(400).json({ success: false, message: "Invalid due date" });
    const deal = await CRMDeal.findById(project.deal).select("title assignedTo company contact").lean();
    const priced = priceInvoice({
      lineItems: [{ description: `${project.name}: ${m.title} (${m.percent}% milestone)`, quantity: 1, rate: m.baseAmount }],
      taxPercent: m.taxPercent,
    });
    if (priced.error) return res.status(400).json({ success: false, message: priced.error });

    const invoice = await createWithNumber({
      ...priced, currency: project.currency, deal: project.deal, project: project._id, milestoneId: m._id,
      company: project.company, contact: project.contact, assignedTo: project.assignedTo || deal?.assignedTo,
      billTo: { ...(await defaultBillTo({ _id: project.deal })), ...cleanBillTo(req.body.billTo) },
      dueDate: due, notes: String(req.body.notes ?? "").slice(0, 2000), createdBy: req.admin._id,
    });
    m.invoice = invoice._id;
    await project.save();
    await log(invoice, "Invoice created", `${invoice.number} for milestone "${m.title}"`, req.admin._id);
    res.status(201).json({ success: true, data: invoice, message: `Invoice ${invoice.number} created` });
  } catch (err) {
    if (err?.code === 11000) return res.status(409).json({ success: false, message: "This milestone is already invoiced" });
    sendCrmError(res, err, "Failed to create invoice");
  }
};

// POST /invoices — a one-off invoice on a deal or project (extra work, change request, retainer month).
export const createInvoice = async (req, res) => {
  try {
    let project = null; let deal = null;
    if (req.body.project) {
      if (!isValidId(String(req.body.project))) return res.status(400).json({ success: false, message: "Invalid project" });
      project = await CRMProject.findOne({ _id: req.body.project, isDeleted: false, ...ownerFilter(req) }).lean();
      if (!project) return res.status(404).json({ success: false, message: "Project not found" });
      deal = await CRMDeal.findById(project.deal).lean();
    } else if (req.body.deal) {
      if (!isValidId(String(req.body.deal))) return res.status(400).json({ success: false, message: "Invalid deal" });
      deal = await CRMDeal.findOne({ _id: req.body.deal, isDeleted: false, ...(await dealOwnerFilter(req)) }).lean();
      if (!deal) return res.status(404).json({ success: false, message: "Deal not found" });
      project = await CRMProject.findOne({ deal: deal._id, isDeleted: false }).lean();
    } else {
      return res.status(400).json({ success: false, message: "An invoice must belong to a deal or a project" });
    }
    if (deal.businessUnit !== "ai") return res.status(400).json({ success: false, message: "Invoices are for IT-services deals" });

    const priced = priceInvoice({ lineItems: req.body.lineItems, taxPercent: req.body.taxPercent ?? 18 });
    if (priced.error) return res.status(400).json({ success: false, message: priced.error });
    const due = dueFrom(req.body);
    if (!due) return res.status(400).json({ success: false, message: "Invalid due date" });

    const invoice = await createWithNumber({
      ...priced, currency: deal.currency || "INR", deal: deal._id, project: project?._id,
      company: deal.company, contact: deal.contact, assignedTo: project?.assignedTo || deal.assignedTo,
      billTo: { ...(await defaultBillTo(deal)), ...cleanBillTo(req.body.billTo) },
      dueDate: due, notes: String(req.body.notes ?? "").slice(0, 2000), createdBy: req.admin._id,
    });
    await log(invoice, "Invoice created", invoice.number, req.admin._id);
    res.status(201).json({ success: true, data: invoice, message: `Invoice ${invoice.number} created` });
  } catch (err) {
    sendCrmError(res, err, "Failed to create invoice");
  }
};

export const updateInvoice = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const inv = q && await CRMInvoice.findOne(q);
    if (!inv) return notFound(res);
    if (inv.status !== "draft") return res.status(409).json({ success: false, message: "Only a draft invoice can be edited. Void it and raise a new one." });

    if (req.body.lineItems !== undefined) {
      if (inv.milestoneId) return res.status(400).json({ success: false, message: "A milestone invoice's amounts come from the milestone" });
      const priced = priceInvoice({ lineItems: req.body.lineItems, taxPercent: req.body.taxPercent ?? inv.taxPercent });
      if (priced.error) return res.status(400).json({ success: false, message: priced.error });
      Object.assign(inv, priced);
      inv.payment = undefined;
    }
    if (req.body.billTo !== undefined) inv.billTo = { ...inv.billTo?.toObject?.(), ...cleanBillTo(req.body.billTo) };
    if (req.body.dueDate !== undefined || req.body.dueInDays !== undefined) {
      const due = dueFrom(req.body);
      if (!due) return res.status(400).json({ success: false, message: "Invalid due date" });
      inv.dueDate = due;
    }
    if (req.body.notes !== undefined) inv.notes = String(req.body.notes).slice(0, 2000);
    await inv.save();
    res.json({ success: true, data: inv, message: "Invoice updated" });
  } catch (err) {
    sendCrmError(res, err, "Failed to update invoice");
  }
};

// ── Lifecycle ────────────────────────────────────────────────────────────────

// POST /invoices/:id/send — marks it sent and attaches a Razorpay link. If the link can't be made (gateway not
// configured, API down) the invoice is still marked sent; the response says so and the link can be retried.
export const sendInvoice = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const inv = q && await CRMInvoice.findOne(q);
    if (!inv) return notFound(res);
    if (!["draft", "sent"].includes(inv.status)) return res.status(409).json({ success: false, message: `A ${inv.status} invoice can't be sent` });
    if (!inv.billTo?.name && !inv.billTo?.company) return res.status(400).json({ success: false, message: "Add who the invoice is billed to first" });

    let link = null; let linkError = null;
    if (req.body.createLink !== false) {
      const out = await createInvoicePaymentLink(inv._id).catch((e) => ({ error: e?.error?.description || e?.message || "Payment gateway error" }));
      if (out.error) linkError = out.error; else link = out.url;
    }
    const fresh = await CRMInvoice.findById(inv._id);
    if (fresh.status === "draft") { fresh.status = "sent"; fresh.sentAt = new Date(); await fresh.save(); }
    await log(fresh, "Invoice sent", link ? `${fresh.number} sent with a payment link` : `${fresh.number} marked as sent`, req.admin._id);
    res.json({ success: true, data: fresh, paymentUrl: link || fresh.payment?.shortUrl || null, paymentLinkError: linkError,
      message: linkError ? "Marked as sent, but the payment link could not be created" : "Invoice sent" });
  } catch (err) {
    sendCrmError(res, err, "Failed to send invoice");
  }
};

export const regeneratePaymentLink = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const inv = q && await CRMInvoice.findOne(q).select("_id").lean();
    if (!inv) return notFound(res);
    const out = await createInvoicePaymentLink(inv._id).catch((e) => ({ error: e?.error?.description || e?.message || "Payment gateway error", status: 502 }));
    if (out.error) return res.status(out.status || 502).json({ success: false, message: out.error });
    res.json({ success: true, data: { url: out.url }, message: out.reused ? "Existing link is still valid" : "Payment link created" });
  } catch (err) {
    sendCrmError(res, err, "Failed to create the payment link");
  }
};

// POST /invoices/:id/mark-paid — for bank transfers and cheques. Admin-only (finance).
export const markInvoicePaidManually = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const inv = q && await CRMInvoice.findOne(q);
    if (!inv) return notFound(res);
    if (!["draft", "sent"].includes(inv.status)) return res.status(409).json({ success: false, message: `A ${inv.status} invoice can't be marked paid` });
    const reference = String(req.body.reference ?? "").trim().slice(0, 100);
    if (!reference) return res.status(400).json({ success: false, message: "Enter the bank reference or cheque number" });
    const paidAt = req.body.paidAt ? new Date(req.body.paidAt) : new Date();
    if (Number.isNaN(paidAt.getTime()) || paidAt.getTime() > Date.now() + DAY_MS) return res.status(400).json({ success: false, message: "Invalid payment date" });

    const claim = await CRMInvoice.updateOne(
      { _id: inv._id, status: { $in: ["draft", "sent"] } },
      { $set: { status: "paid", paidAt, paidAmount: inv.total, paidVia: "manual", paymentRef: reference } },
    );
    if (!claim.modifiedCount) return res.status(409).json({ success: false, message: "This invoice was just paid" });
    await afterPaid(inv, `Marked paid manually (ref ${reference})`, req.admin._id);
    res.json({ success: true, data: await CRMInvoice.findById(inv._id), message: "Invoice marked paid" });
  } catch (err) {
    sendCrmError(res, err, "Failed to mark invoice paid");
  }
};

export const voidInvoice = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const inv = q && await CRMInvoice.findOne(q);
    if (!inv) return notFound(res);
    if (inv.status === "paid") return res.status(409).json({ success: false, message: "A paid invoice can't be voided" });
    if (inv.status === "void") return res.json({ success: true, data: inv, message: "Already void" });
    const milestoneId = inv.milestoneId;
    const linkId = inv.payment?.linkId;
    inv.status = "void";
    inv.milestoneId = undefined;
    inv.payment = undefined;
    await inv.save();
    if (inv.project && milestoneId) {
      await CRMProject.updateOne({ _id: inv.project, "milestones._id": milestoneId }, { $unset: { "milestones.$.invoice": "" } });
    }
    // Best effort: a link left open could still take a payment that nothing would record.
    if (linkId) await cancelInvoicePaymentLink(linkId).catch((e) => console.error("Payment link cancel failed:", e?.message || e));
    await log(inv, "Invoice voided", `${inv.number} voided${req.body.reason ? `: ${String(req.body.reason).slice(0, 200)}` : ""}`, req.admin._id);
    res.json({ success: true, data: inv, message: "Invoice voided" });
  } catch (err) {
    sendCrmError(res, err, "Failed to void invoice");
  }
};
