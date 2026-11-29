// Emails for support tickets and AMC renewals.
//
// Everything here is fire-and-forget and never throws: a mail problem must not break a ticket or a stage move.
// Staff mail follows each rep's notify preference (email on by default) and goes only to active users.
//
// Client mail is transactional (the client asked for support), so the marketing suppression list does not apply, but:
//  - the portal lets anyone holding the link type an email address, so emails to a client-supplied address use fixed
//    wording (ticket number + link) and never echo what was typed in;
//  - a staff reply's text goes only to an address already on file for the project (its contact or lead); anyone else
//    just gets a "you have a reply" notice and reads it in the portal.
// Set CRM_SUPPORT_EMAILS=off to switch all of this off.
import CrmUser from "../models/crmUser.model.js";
import CRMTicket, { ACTIVE_TICKET_STATUSES } from "../models/crm/crmTicket.model.js";
import CRMProject from "../models/crm/crmProject.model.js";
import { sendEmail, fromAddresses } from "../config/emailService.js";
import { escapeHtml } from "../utils/emailTemplate.js";
import { shell } from "./crmReminders.js";

const enabled = () => String(process.env.CRM_SUPPORT_EMAILS || "on").toLowerCase() !== "off";
const crmBase = () => (process.env.CRM_FRONTEND_URL || "https://crm.technohana.in").replace(/\/$/, "");
const oneLine = (s, max = 150) => String(s ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
const fmtIst = (d) => new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Sends one message; reports instead of throwing.
async function deliver(opts) {
  if (!enabled()) return { skipped: "disabled" };
  try {
    const out = await sendEmail({ from: fromAddresses.support, ...opts });
    return out?.error ? { error: out.error.message || "rejected" } : { sent: true };
  } catch (err) {
    console.error("[support-mail] send failed:", err.message);
    return { error: err.message };
  }
}

async function staffUser(userId) {
  if (!userId) return null;
  const u = await CrmUser.findOne({ _id: userId, active: true }).select("name email notifyPrefs").lean();
  return u?.email && u.notifyPrefs?.email !== false ? u : null;
}

const portalUrl = (project) => (project?.portalToken ? `${crmBase()}/portal/${project.portalToken}` : null);

// Addresses on file for the project's client.
const knownClientEmails = (project) => new Set([project?.contact?.email, project?.lead?.email].filter(Boolean).map((e) => e.toLowerCase()));

const loadTicket = async (id) => {
  const ticket = await CRMTicket.findById(id).lean();
  if (!ticket) return {};
  const project = await CRMProject.findById(ticket.project).populate("contact", "email").populate("lead", "email").lean();
  return { ticket, project };
};

const staffMail = (ticket, project, title, intro, extra = "") =>
  shell(
    escapeHtml(title),
    `<p>${intro}</p>
     <p><strong>${escapeHtml(ticket.number)}</strong>: ${escapeHtml(oneLine(ticket.subject, 200))}<br>
     <span style="color:#64748b">${escapeHtml(project?.name || "")} · ${escapeHtml(ticket.priority)} priority</span></p>${extra}`,
    { href: `${crmBase()}/tickets`, cta: "Open tickets" },
  );

// A client raised a request in the portal: tell the owner, and confirm to the client.
export async function notifyTicketOpened(ticketId) {
  const { ticket, project } = await loadTicket(ticketId);
  if (!ticket || ticket.source !== "portal") return;

  const owner = await staffUser(ticket.assignedTo);
  if (owner) {
    const who = [ticket.requester?.name, ticket.requester?.email].filter(Boolean).map(escapeHtml).join(" · ");
    await deliver({
      to: owner.email,
      subject: `New support request ${ticket.number}: ${oneLine(ticket.subject, 80)}`,
      html: staffMail(ticket, project, "New support request", `A client raised a request through their portal${who ? ` (${who})` : ""}.`,
        `<p>First response due by <strong>${escapeHtml(fmtIst(ticket.dueFirstResponseAt))}</strong>.</p>`),
    });
  }

  const to = ticket.requester?.email;
  if (to && EMAIL_RE.test(to)) {
    const link = portalUrl(project);
    await deliver({
      to,
      subject: `We've received your request ${ticket.number}`,
      html: shell("We've received your request",
        `<p>Thanks for getting in touch. Your request <strong>${escapeHtml(ticket.number)}</strong> has been logged and our team will respond shortly.</p>
         <p>You can follow progress and add messages in your project portal.</p>`,
        { href: link || crmBase(), cta: link ? "Open your portal" : "Visit TechnoHana" }),
    });
  }
}

// A client wrote on an existing request: tell the owner.
export async function notifyClientReply(ticketId, excerpt) {
  const { ticket, project } = await loadTicket(ticketId);
  if (!ticket) return;
  const owner = await staffUser(ticket.assignedTo);
  if (!owner) return;
  await deliver({
    to: owner.email,
    subject: `Client replied on ${ticket.number}: ${oneLine(ticket.subject, 80)}`,
    html: staffMail(ticket, project, "Client replied", "A client added a message to their request.",
      `<blockquote style="margin:12px 0;padding:8px 12px;border-left:3px solid #c4b5fd;color:#334155">${escapeHtml(String(excerpt || "").slice(0, 600))}</blockquote>`),
  });
}

// Staff replied publicly: tell the client there is an answer.
export async function notifyStaffReply(ticketId, replyBody) {
  const { ticket, project } = await loadTicket(ticketId);
  const to = ticket?.requester?.email;
  if (!ticket || !to || !EMAIL_RE.test(to)) return;
  const link = portalUrl(project);
  const trusted = knownClientEmails(project).has(to.toLowerCase());
  const text = trusted && replyBody
    ? `<blockquote style="margin:12px 0;padding:8px 12px;border-left:3px solid #c4b5fd;color:#334155;white-space:pre-wrap">${escapeHtml(String(replyBody).slice(0, 1500))}</blockquote>`
    : "<p>Open your portal to read it.</p>";
  await deliver({
    to,
    subject: `New reply on your request ${ticket.number}`,
    html: shell("New reply on your request",
      `<p>Our team replied to your request <strong>${escapeHtml(ticket.number)}</strong>.</p>${text}
       <p style="color:#64748b">Please reply from your portal so everything stays in one place.</p>`,
      { href: link || crmBase(), cta: link ? "Open your portal" : "Visit TechnoHana" }),
  });
}

// Marked resolved: let the client know.
export async function notifyTicketResolved(ticketId) {
  const { ticket, project } = await loadTicket(ticketId);
  const to = ticket?.requester?.email;
  if (!ticket || !to || !EMAIL_RE.test(to)) return;
  const link = portalUrl(project);
  await deliver({
    to,
    subject: `Your request ${ticket.number} is resolved`,
    html: shell("Your request is resolved",
      `<p>Your request <strong>${escapeHtml(ticket.number)}</strong> has been marked resolved. If it isn't fixed, just reply in your portal and we'll reopen it.</p>`,
      { href: link || crmBase(), cta: link ? "Open your portal" : "Visit TechnoHana" }),
  });
}

// Runs every 15 minutes: one alert per ticket per kind when a target has been missed. Claimed before sending, so
// overlapping runs or restarts never repeat it.
export async function runSlaAlerts(now = new Date()) {
  // Only targets missed in the last day: the first run after deploy must not email about every old overdue ticket.
  const since = new Date(now.getTime() - 24 * 3600 * 1000);
  const kinds = [
    ["response", { firstResponseAt: null, dueFirstResponseAt: { $lt: now, $gte: since } }, "slaAlerts.response"],
    ["resolution", { dueResolutionAt: { $lt: now, $gte: since } }, "slaAlerts.resolution"],
  ];
  let sent = 0;
  for (const [kind, due, flag] of kinds) {
    const tickets = await CRMTicket.find({ isDeleted: false, status: { $in: ACTIVE_TICKET_STATUSES }, ...due, [flag]: null })
      .select("_id").limit(100).lean();
    for (const t of tickets) {
      const claim = await CRMTicket.updateOne({ _id: t._id, [flag]: null, status: { $in: ACTIVE_TICKET_STATUSES } }, { $set: { [flag]: now } });
      if (!claim.modifiedCount) continue;
      const { ticket, project } = await loadTicket(t._id);
      const owner = await staffUser(ticket?.assignedTo);
      if (!owner) continue;
      const result = await deliver({
        to: owner.email,
        subject: `SLA missed: ${ticket.number} ${kind === "response" ? "needs a response" : "is past its resolution target"}`,
        html: staffMail(ticket, project, kind === "response" ? "Response overdue" : "Resolution overdue",
          kind === "response" ? "This request has not had a reply within its target time." : "This request is still open past its resolution target."),
      });
      if (result.sent) sent += 1;
    }
  }
  return sent;
}

// Told once when an AMC's renewal task is created (see createRenewalTasks).
export async function notifyRenewalDue(project, daysLeft) {
  const owner = await staffUser(project.assignedTo);
  if (!owner) return;
  const lapsed = daysLeft < 0;
  await deliver({
    to: owner.email,
    subject: lapsed ? `AMC lapsed: ${oneLine(project.name, 80)}` : `AMC renewal due in ${daysLeft} days: ${oneLine(project.name, 70)}`,
    html: shell(lapsed ? "AMC has lapsed" : "AMC renewal coming up",
      `<p><strong>${escapeHtml(project.name)}</strong>: the maintenance contract ${lapsed ? "ended" : "ends"} on <strong>${escapeHtml(new Date(project.amc.endDate).toISOString().slice(0, 10))}</strong>${lapsed ? "" : ` (${daysLeft} days)`}.</p>
       <p>Monthly fee ${escapeHtml(String(project.amc.monthlyFee))} ${escapeHtml(project.currency || "INR")}. A follow-up task has been added to your list.</p>`,
      { href: `${crmBase()}/renewals`, cta: "Open renewals" }),
  });
}

// Fire-and-forget wrapper for call sites: logs a failure, never rejects, never delays the caller.
export const queueMail = (label, fn) => { Promise.resolve().then(fn).catch((err) => console.error(`[support-mail] ${label} failed:`, err.message)); };
