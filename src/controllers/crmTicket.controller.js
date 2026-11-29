import CRMTicket, { TICKET_STATUSES, ACTIVE_TICKET_STATUSES, TICKET_PRIORITIES } from "../models/crm/crmTicket.model.js";
import CRMProject from "../models/crm/crmProject.model.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import CRMTask from "../models/crm/crmTask.model.js";
import { nextSequence } from "../models/crm/crmCounter.model.js";
import { parsePaging, isValidId, ownerFilter, isCrmAdmin, activeUserExists, sendCrmError } from "../utils/crmQuery.js";
import { slaTargets, slaState } from "../utils/crmTicketSla.js";
import { queueMail, notifyTicketOpened, notifyStaffReply, notifyTicketResolved } from "../services/crmSupportNotify.js";

const notFound = (res) => res.status(404).json({ success: false, message: "Ticket not found" });
const scope = (req, id) => (isValidId(String(id)) ? { _id: id, isDeleted: false, ...ownerFilter(req) } : null);
const withSla = (t) => ({ ...t, sla: slaState(t) });

const istYear = (d = new Date()) => new Date(d.getTime() + 330 * 60 * 1000).getUTCFullYear();
export const nextTicketNumber = async () => {
  const year = istYear();
  return `TKT-${year}-${String(await nextSequence(`ticket-${year}`)).padStart(4, "0")}`;
};

const log = (ticket, type, title, body, performedBy) =>
  CRMActivity.create({ type, title, body, relatedToType: "ticket", relatedToId: ticket._id, performedBy })
    .catch((e) => console.error("Activity log failed:", e.message));

// Creates a ticket on a project (internal or from the portal) with SLA targets and a "respond by" task for the owner.
export async function openTicket({ project, subject, description, priority = "normal", source, requester, performedBy }) {
  const targets = slaTargets(priority, project.amc?.slaTier);
  let ticket = null;
  for (let attempt = 0; attempt < 2 && !ticket; attempt++) {
    try {
      ticket = await CRMTicket.create({
        number: await nextTicketNumber(), subject, description, priority, source,
        project: project._id, company: project.company, contact: project.contact, assignedTo: project.assignedTo,
        requester, slaTier: project.amc?.slaTier || "standard", ...targets, createdBy: performedBy,
        comments: description ? [{ body: description, authorType: source === "portal" ? "client" : "staff", authorName: requester?.name, author: performedBy }] : [],
      });
    } catch (err) {
      if (!(err?.code === 11000 && attempt === 0)) throw err;
    }
  }
  await log(ticket, "created", "Ticket opened", `${ticket.number}: ${subject}${source === "portal" ? " (from client portal)" : ""}`, performedBy);
  if (project.assignedTo) {
    await CRMTask.create({
      title: `Respond to ${ticket.number}: ${subject}`.slice(0, 200), type: "follow_up",
      priority: ["urgent", "high"].includes(priority) ? "high" : "medium", assignedTo: project.assignedTo, dueDate: targets.dueFirstResponseAt,
      relatedToType: "project", relatedToId: project._id, sequenceKey: `ticket:${ticket._id}`,
    }).catch((e) => console.error("Ticket task failed:", e.message));
  }
  if (source === "portal") queueMail("ticket opened", () => notifyTicketOpened(ticket._id));
  return ticket;
}

// Staff reply or status change that counts as the first response closes the "respond by" task.
const completeResponseTask = (ticket) =>
  CRMTask.updateMany({ sequenceKey: `ticket:${ticket._id}`, status: { $in: ["open", "in_progress"] } }, { $set: { status: "done", completedAt: new Date() } })
    .catch((e) => console.error("Ticket task update failed:", e.message));

export const getTickets = async (req, res) => {
  try {
    const { page, limit, skip } = parsePaging(req.query, { max: 100 });
    const filter = { isDeleted: false, ...ownerFilter(req) };
    const { status, priority, project, sla, search } = req.query;
    if (status === "active") filter.status = { $in: ACTIVE_TICKET_STATUSES };
    else if (status) {
      if (!TICKET_STATUSES.includes(status)) return res.status(400).json({ success: false, message: "Invalid status" });
      filter.status = status;
    }
    if (priority) {
      if (!TICKET_PRIORITIES.includes(priority)) return res.status(400).json({ success: false, message: "Invalid priority" });
      filter.priority = priority;
    }
    if (project) { if (!isValidId(project)) return res.status(400).json({ success: false, message: "Invalid project" }); filter.project = project; }
    if (sla === "breached") {
      const now = new Date();
      filter.status = { $in: ACTIVE_TICKET_STATUSES };
      filter.$or = [{ firstResponseAt: null, dueFirstResponseAt: { $lt: now } }, { dueResolutionAt: { $lt: now } }];
    }
    if (search?.trim()) {
      const re = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$and = [{ $or: [{ number: re }, { subject: re }, { "requester.name": re }] }];
    }
    const [rows, total] = await Promise.all([
      CRMTicket.find(filter).select("-comments").sort({ createdAt: -1 }).skip(skip).limit(limit)
        .populate("project", "name").populate("company", "name").populate("assignedTo", "name").lean(),
      CRMTicket.countDocuments(filter),
    ]);
    res.json({ success: true, data: rows.map(withSla), meta: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch tickets");
  }
};

export const getTicket = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const ticket = q && await CRMTicket.findOne(q).populate("project", "name amc.slaTier").populate("company", "name").populate("assignedTo", "name").lean();
    if (!ticket) return notFound(res);
    res.json({ success: true, data: withSla(ticket) });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch ticket");
  }
};

export const createTicket = async (req, res) => {
  try {
    if (!isValidId(String(req.body.project))) return res.status(400).json({ success: false, message: "A ticket belongs to a project" });
    const project = await CRMProject.findOne({ _id: req.body.project, isDeleted: false, ...ownerFilter(req) }).lean();
    if (!project) return res.status(404).json({ success: false, message: "Project not found" });
    const subject = typeof req.body.subject === "string" ? req.body.subject.trim().slice(0, 200) : "";
    if (!subject) return res.status(400).json({ success: false, message: "Subject is required" });
    const priority = req.body.priority || "normal";
    if (!TICKET_PRIORITIES.includes(priority)) return res.status(400).json({ success: false, message: "Invalid priority" });
    const ticket = await openTicket({
      project, subject, priority, source: "internal", performedBy: req.admin._id,
      description: typeof req.body.description === "string" ? req.body.description.trim().slice(0, 5000) : "",
      requester: { name: String(req.body.requesterName ?? "").trim().slice(0, 120), email: String(req.body.requesterEmail ?? "").trim().toLowerCase().slice(0, 200) },
    });
    res.status(201).json({ success: true, data: ticket, message: `Ticket ${ticket.number} opened` });
  } catch (err) {
    sendCrmError(res, err, "Failed to open ticket");
  }
};

export const updateTicket = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const ticket = q && await CRMTicket.findOne(q);
    if (!ticket) return notFound(res);
    const { status, priority } = req.body;
    if (status !== undefined && !TICKET_STATUSES.includes(status)) return res.status(400).json({ success: false, message: "Invalid status" });
    if (priority !== undefined && !TICKET_PRIORITIES.includes(priority)) return res.status(400).json({ success: false, message: "Invalid priority" });
    if (typeof req.body.subject === "string") {
      if (!req.body.subject.trim()) return res.status(400).json({ success: false, message: "Subject is required" });
      ticket.subject = req.body.subject.trim().slice(0, 200);
    }
    if (isCrmAdmin(req) && req.body.assignedTo !== undefined) {
      if (req.body.assignedTo && !(await activeUserExists(req.body.assignedTo))) return res.status(400).json({ success: false, message: "Invalid assignee" });
      ticket.assignedTo = req.body.assignedTo || null;
    }
    const prev = { status: ticket.status, priority: ticket.priority };
    if (priority && priority !== ticket.priority) {
      ticket.priority = priority;
      // Targets restart from creation time under the new priority; a response already given is not undone.
      const t = slaTargets(priority, ticket.slaTier, ticket.createdAt);
      ticket.dueFirstResponseAt = t.dueFirstResponseAt;
      ticket.dueResolutionAt = t.dueResolutionAt;
    }
    if (status && status !== ticket.status) {
      ticket.status = status;
      if (["resolved", "closed"].includes(status)) { ticket.resolvedAt ||= new Date(); }
      else ticket.resolvedAt = undefined;
      // Taking the ticket on counts as responding to it.
      if (!ticket.firstResponseAt && status !== "open") ticket.firstResponseAt = new Date();
    }
    await ticket.save();
    if (ticket.firstResponseAt) await completeResponseTask(ticket);
    if (status && status !== prev.status) await log(ticket, "status_change", "Status changed", `${prev.status} → ${status}`, req.admin._id);
    if (status === "resolved" && prev.status !== "resolved") queueMail("ticket resolved", () => notifyTicketResolved(ticket._id));
    if (priority && priority !== prev.priority) await log(ticket, "status_change", "Priority changed", `${prev.priority} → ${priority}`, req.admin._id);
    res.json({ success: true, data: withSla(ticket.toObject()), message: "Ticket updated" });
  } catch (err) {
    sendCrmError(res, err, "Failed to update ticket");
  }
};

export const addTicketComment = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const ticket = q && await CRMTicket.findOne(q);
    if (!ticket) return notFound(res);
    const body = typeof req.body.body === "string" ? req.body.body.trim().slice(0, 5000) : "";
    if (!body) return res.status(400).json({ success: false, message: "Write a reply first" });
    const internal = req.body.internal === true;
    ticket.comments.push({ body, internal, authorType: "staff", author: req.admin._id, authorName: req.admin.name });
    // A public reply is the response the SLA clock is waiting for.
    if (!internal && !ticket.firstResponseAt) ticket.firstResponseAt = new Date();
    if (!internal && ticket.status === "open") ticket.status = "in_progress";
    await ticket.save();
    if (ticket.firstResponseAt) await completeResponseTask(ticket);
    await log(ticket, "note", internal ? "Internal note" : "Reply sent", body.slice(0, 200), req.admin._id);
    if (!internal) queueMail("staff reply", () => notifyStaffReply(ticket._id, body));
    res.status(201).json({ success: true, data: withSla(ticket.toObject()), message: internal ? "Note added" : "Reply added" });
  } catch (err) {
    sendCrmError(res, err, "Failed to add comment");
  }
};
