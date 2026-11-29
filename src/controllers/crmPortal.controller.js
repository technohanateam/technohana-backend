// Public client portal. The unguessable token in the link is the only credential, so every handler returns the
// minimum a client should see: no internal notes, costs, hours, owners' contact details or other projects.
import CRMProject from "../models/crm/crmProject.model.js";
import CRMInvoice from "../models/crm/crmInvoice.model.js";
import CRMTicket from "../models/crm/crmTicket.model.js";
import CRMTask from "../models/crm/crmTask.model.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import { sendCrmError } from "../utils/crmQuery.js";
import { isOverdue } from "../utils/crmInvoiceMath.js";
import { generateInvoicePdf } from "../utils/generateInvoicePdf.js";
import { openTicket } from "./crmTicket.controller.js";
import { queueMail, notifyClientReply } from "../services/crmSupportNotify.js";

const MAX_PORTAL_TICKETS_PER_DAY = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

const findProject = (token) =>
  typeof token === "string" && token.length >= 10 && token.length <= 100
    ? CRMProject.findOne({ portalToken: token, isDeleted: false, status: { $ne: "cancelled" } }).populate("company", "name").lean()
    : null;
const gone = (res) => res.status(404).json({ success: false, message: "This link is no longer valid" });

const publicTicket = (t) => ({
  number: t.number, subject: t.subject, status: t.status, priority: t.priority, createdAt: t.createdAt, updatedAt: t.updatedAt,
});

export const getPortal = async (req, res) => {
  try {
    const q = findProject(req.params.token);
    const project = q && await q;
    if (!project) return gone(res);
    const [invoices, tickets] = await Promise.all([
      // Drafts are internal until sent.
      CRMInvoice.find({ project: project._id, isDeleted: false, status: { $in: ["sent", "paid"] } }).sort({ createdAt: -1 }).limit(50).lean(),
      CRMTicket.find({ project: project._id, isDeleted: false }).select("-comments").sort({ createdAt: -1 }).limit(30).lean(),
    ]);
    res.json({
      success: true,
      data: {
        name: project.name, company: project.company?.name || "", status: project.status, health: project.health,
        startDate: project.startDate, endDate: project.endDate, currency: project.currency,
        milestones: project.milestones.map((m) => ({ title: m.title, percent: m.percent, status: m.status, dueDate: m.dueDate })),
        amc: project.amc?.active ? { endDate: project.amc.endDate, slaTier: project.amc.slaTier, hoursIncluded: project.amc.hoursIncluded } : null,
        invoices: invoices.map((i) => ({
          id: i._id, number: i.number, status: isOverdue(i) ? "overdue" : i.status, total: i.total, currency: i.currency,
          dueDate: i.dueDate, paidAt: i.paidAt, payUrl: i.status === "sent" ? i.payment?.shortUrl || null : null,
        })),
        tickets: tickets.map(publicTicket),
      },
    });
  } catch (err) {
    sendCrmError(res, err, "Failed to load the portal");
  }
};

export const getPortalInvoicePdf = async (req, res) => {
  try {
    const q = findProject(req.params.token);
    const project = q && await q;
    if (!project || !/^[a-f\d]{24}$/i.test(req.params.id)) return gone(res);
    const inv = await CRMInvoice.findOne({ _id: req.params.id, project: project._id, isDeleted: false, status: { $in: ["sent", "paid"] } }).lean();
    if (!inv) return res.status(404).json({ success: false, message: "Invoice not found" });
    const pdf = await generateInvoicePdf(inv, { paymentUrl: inv.status === "sent" ? inv.payment?.shortUrl : undefined });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${inv.number}.pdf"`);
    res.send(pdf);
  } catch (err) {
    sendCrmError(res, err, "Failed to generate the invoice");
  }
};

export const getPortalTicket = async (req, res) => {
  try {
    const q = findProject(req.params.token);
    const project = q && await q;
    if (!project) return gone(res);
    const t = await CRMTicket.findOne({ number: String(req.params.number), project: project._id, isDeleted: false }).lean();
    if (!t) return res.status(404).json({ success: false, message: "Ticket not found" });
    res.json({
      success: true,
      data: {
        ...publicTicket(t),
        description: t.description,
        // Internal notes stay internal; staff are shown by team name rather than personal name.
        comments: t.comments.filter((c) => !c.internal).map((c) => ({ body: c.body, from: c.authorType === "client" ? c.authorName || "You" : "TechnoHana support", createdAt: c.createdAt })),
      },
    });
  } catch (err) {
    sendCrmError(res, err, "Failed to load the ticket");
  }
};

export const createPortalTicket = async (req, res) => {
  try {
    const q = findProject(req.params.token);
    const project = q && await q;
    if (!project) return gone(res);
    const name = text(req.body.name, 120), email = text(req.body.email, 200).toLowerCase();
    const subject = text(req.body.subject, 200), description = text(req.body.description, 5000);
    if (name.length < 2) return res.status(400).json({ success: false, message: "Please enter your name" });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ success: false, message: "Please enter a valid email" });
    if (!subject) return res.status(400).json({ success: false, message: "Please add a subject" });
    if (description.length < 10) return res.status(400).json({ success: false, message: "Please describe the issue in a sentence or two" });
    // Clients choose how urgent it feels, but "urgent" is for staff to set.
    const priority = ["low", "normal", "high"].includes(req.body.priority) ? req.body.priority : "normal";

    const today = await CRMTicket.countDocuments({ project: project._id, source: "portal", createdAt: { $gte: new Date(Date.now() - 86400000) } });
    if (today >= MAX_PORTAL_TICKETS_PER_DAY) return res.status(429).json({ success: false, message: "Too many requests today. Please call or email us instead." });

    const ticket = await openTicket({ project, subject, description, priority, source: "portal", requester: { name, email } });
    res.status(201).json({ success: true, data: { number: ticket.number }, message: `Thanks. Your request ${ticket.number} has been logged.` });
  } catch (err) {
    sendCrmError(res, err, "Failed to log the request");
  }
};

export const addPortalComment = async (req, res) => {
  try {
    const q = findProject(req.params.token);
    const project = q && await q;
    if (!project) return gone(res);
    const ticket = await CRMTicket.findOne({ number: String(req.params.number), project: project._id, isDeleted: false });
    if (!ticket) return res.status(404).json({ success: false, message: "Ticket not found" });
    const body = text(req.body.body, 5000), name = text(req.body.name, 120) || ticket.requester?.name || "Client";
    if (!body) return res.status(400).json({ success: false, message: "Write a message first" });
    if (ticket.status === "closed") return res.status(409).json({ success: false, message: "This ticket is closed. Please open a new request." });
    if (ticket.comments.length >= 200) return res.status(429).json({ success: false, message: "This ticket has too many messages. Please call us." });

    ticket.comments.push({ body, internal: false, authorType: "client", authorName: name });
    // A client reply wakes a ticket that was waiting on them, or reopens one marked resolved.
    if (["waiting_client", "resolved"].includes(ticket.status)) { ticket.status = "open"; ticket.resolvedAt = undefined; }
    await ticket.save();
    await CRMActivity.create({ type: "note", title: "Client replied", body: body.slice(0, 200), relatedToType: "ticket", relatedToId: ticket._id, metadata: { fromPortal: true } }).catch(() => {});
    if (project.assignedTo) {
      await CRMTask.updateOne(
        { sequenceKey: `ticket-reply:${ticket._id}`, status: { $in: ["open", "in_progress"] } },
        { $setOnInsert: { title: `Client replied on ${ticket.number}`.slice(0, 200), type: "follow_up", priority: "medium", assignedTo: project.assignedTo, dueDate: new Date(Date.now() + 86400000), relatedToType: "project", relatedToId: project._id } },
        { upsert: true },
      ).catch((e) => console.error("Reply task failed:", e.message));
    }
    queueMail("client reply", () => notifyClientReply(ticket._id, body));
    res.status(201).json({ success: true, message: "Message sent" });
  } catch (err) {
    sendCrmError(res, err, "Failed to send the message");
  }
};
