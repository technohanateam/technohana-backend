import Course from "../models/course.model.js";
import { generateCoursePdf, coursePdfFilename } from "../utils/generateCoursePdf.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import CRMTag from "../models/crm/crmTag.model.js";
import CRMLead from "../models/crm/crmLead.model.js";
import CRMDeal from "../models/crm/crmDeal.model.js";
import CRMProject from "../models/crm/crmProject.model.js";
import CRMInvoice from "../models/crm/crmInvoice.model.js";
import CRMContact from "../models/crm/crmContact.model.js";
import CRMCompany from "../models/crm/crmCompany.model.js";
import Subscription from "../models/subscription.model.js";
import { parsePaging, attachRelated, isValidId, isOwnerScoped, ownerFilter, createdByFilter, canAccessRelated, sendCrmError } from "../utils/crmQuery.js";
import { sendEmail, fromAddresses, crmCopyAddress } from "../config/emailService.js";
import { buildSignatureHtml } from "./crmUser.controller.js";
import { escapeHtml } from "../utils/emailTemplate.js";
import { getActiveConnection, sendZohoMail } from "../services/zohoService.js";
import { isDoNotContact } from "../services/emailSuppression.js";

// System events (deal_won, stage_change, …) are written by the server; people log these.
const LOGGABLE_TYPES = ["note", "call", "email", "meeting", "whatsapp"];

const plainObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

export const getActivities = async (req, res) => {
  try {
    const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 30 });

    const { relatedToType, relatedToId, type } = req.query;
    if (relatedToId && !isValidId(relatedToId)) {
      return res.status(400).json({ success: false, message: "Invalid relatedToId" });
    }
    if (relatedToId && !(await canAccessRelated(req, relatedToType, relatedToId))) {
      return res.status(404).json({ success: false, message: "Record not found" });
    }

    const filter = {};
    if (relatedToType) filter.relatedToType = relatedToType;
    if (relatedToId)   filter.relatedToId   = relatedToId;
    if (type)          filter.type          = type;

    // A rep sees what they did plus everything on their own leads and deals.
    if (isOwnerScoped(req) && !relatedToId) {
      const me = req.admin._id;
      const [leadIds, dealIds, projectIds, invoiceIds] = await Promise.all([
        CRMLead.distinct("_id", { assignedTo: me }),
        CRMDeal.distinct("_id", { assignedTo: me }),
        CRMProject.distinct("_id", { assignedTo: me }),
        CRMInvoice.distinct("_id", { assignedTo: me }),
      ]);
      filter.$or = [
        { performedBy: me },
        { relatedToType: "lead", relatedToId: { $in: leadIds } },
        { relatedToType: "deal", relatedToId: { $in: dealIds } },
        { relatedToType: "project", relatedToId: { $in: projectIds } },
        { relatedToType: "invoice", relatedToId: { $in: invoiceIds } },
      ];
    }

    const [activities, total] = await Promise.all([
      CRMActivity.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip).limit(limit)
        .populate("performedBy", "name email")
        .lean(),
      CRMActivity.countDocuments(filter),
    ]);

    res.json({ success: true, data: await attachRelated(activities), meta: { page, limit, total } });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch activities");
  }
};


// Call outcomes drive the lead: stage, lost reason and the next follow-up.
const CALL_OUTCOMES = {
  not_connected:  { followUpDays: 1 },
  callback:       { followUpHours: 4 },
  interested:     { status: "discovery", followUpDays: 1 },
  not_interested: { status: "lost", lostReason: "Not interested" },
  wrong_number:   { status: "junk" },
  do_not_contact: { status: "junk", tag: "do-not-contact" },
};
const OPEN_STAGES = ["new", "contacted"];
const MAX_CALL_ATTEMPTS = 5;

async function applyCallOutcome(req, activity, metadata) {
  const rule = CALL_OUTCOMES[metadata.outcome];
  if (!rule || activity.relatedToType !== "lead") return;
  const lead = await CRMLead.findOne({ _id: activity.relatedToId, isDeleted: false, ...ownerFilter(req) }).select("status nextFollowUp callAttempts");
  if (!lead) return;
  const set = { lastCalledAt: new Date(), lastCallOutcome: metadata.outcome };
  if (metadata.outcome === "do_not_contact") set.doNotContact = true;
  const when = new Date(metadata.followUpAt);
  if (!Number.isNaN(when.getTime()) && when > new Date()) set.nextFollowUp = when;
  else if (metadata.outcome === "not_connected") {
    // Retry cadence: 3h after the first miss, then next day; give up after MAX_CALL_ATTEMPTS.
    const attempts = (lead.callAttempts || 0) + 1;
    if (attempts >= MAX_CALL_ATTEMPTS) set.nextFollowUp = null;
    else set.nextFollowUp = new Date(Date.now() + (attempts === 1 ? 3 * 3600000 : 86400000));
  } else if (rule.followUpDays || rule.followUpHours) set.nextFollowUp = new Date(Date.now() + (rule.followUpDays || 0) * 86400000 + (rule.followUpHours || 0) * 3600000);
  const terminal = ["won", "enrolled"].includes(lead.status);
  if (rule.status && !terminal && (OPEN_STAGES.includes(lead.status) || ["lost", "junk"].includes(rule.status))) {
    set.status = rule.status;
    if (rule.status === "lost") { set.lostReason = rule.lostReason; set.lostAt = new Date(); }
    set.nextFollowUp = null;
  }
  const update = { $set: set, $inc: { callAttempts: 1 } };
  if (rule.tag) {
    const tag = await CRMTag.findOneAndUpdate({ name: rule.tag }, { $setOnInsert: { name: rule.tag } }, { upsert: true, new: true });
    update.$addToSet = { tags: tag._id };
  }
  await CRMLead.updateOne({ _id: lead._id }, update);
  if (set.status && set.status !== lead.status) {
    await CRMActivity.create({
      type: "status_change", title: `Status: ${lead.status} → ${set.status}`, relatedToType: "lead",
      relatedToId: lead._id, metadata: { from: lead.status, to: set.status, via: "call_outcome" }, performedBy: req.admin._id,
    });
  }
}

export const logActivity = async (req, res) => {
  try {
    const { type, title, body, relatedToType, relatedToId, metadata } = req.body;

    if (!LOGGABLE_TYPES.includes(type)) {
      return res.status(400).json({ success: false, message: `type must be one of: ${LOGGABLE_TYPES.join(", ")}` });
    }
    if (!(await canAccessRelated(req, relatedToType, String(relatedToId)))) {
      return res.status(400).json({ success: false, message: "Invalid related record" });
    }

    const activity = await CRMActivity.create({
      type,
      title: typeof title === "string" ? title.slice(0, 200) : undefined,
      body: typeof body === "string" ? body.slice(0, 10000) : undefined,
      relatedToType,
      relatedToId,
      metadata: plainObject(metadata),
      performedBy: req.admin._id,
    });
    if (type === "call") {
      try {
        await applyCallOutcome(req, activity, activity.metadata || {});
      } catch (outcomeErr) {
        console.error("applyCallOutcome error (call already logged):", outcomeErr);
      }
    }

    res.status(201).json({ success: true, data: activity, message: "Activity logged" });
  } catch (err) {
    sendCrmError(res, err, "Failed to log activity");
  }
};

// ── Email (sent through Resend) ──────────────────────────────────────────────

const toHtmlParagraphs = (text) => text
  .split(/\r?\n\s*\r?\n/)
  .map((p) => `<p style="margin:0 0 14px">${escapeHtml(p).replace(/\r?\n/g, "<br/>")}</p>`)
  .join("");

const emailLayout = ({ body, admin }) => `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#1e293b;max-width:600px">
  ${toHtmlParagraphs(body)}
  ${buildSignatureHtml(admin)}
</div>`;

// POST /email/send — emails a lead or contact from the CRM sales address (replies
// go to the rep) and logs it on the record with the Resend id for delivery tracking.
export const sendCrmEmail = async (req, res) => {
  try {
    const { leadId, contactId, subject, body } = req.body;
    if (typeof subject !== "string" || !subject.trim() || subject.length > 200) {
      return res.status(400).json({ success: false, message: "Add a subject (up to 200 characters)" });
    }
    if (typeof body !== "string" || !body.trim() || body.length > 20000) {
      return res.status(400).json({ success: false, message: "Write the email body" });
    }

    let record;
    let relatedToType;
    if (leadId) {
      relatedToType = "lead";
      record = await CRMLead.findOne({ _id: isValidId(String(leadId)) ? leadId : null, isDeleted: false, ...ownerFilter(req) })
        .select("name email tags").populate("tags", "name").lean();
    } else if (contactId) {
      relatedToType = "contact";
      record = isValidId(String(contactId)) && await CRMContact.findOne({ _id: contactId, isDeleted: false, ...createdByFilter(req) })
        .select("firstName lastName email tags").populate("tags", "name").lean();
      if (record) record.name = [record.firstName, record.lastName].filter(Boolean).join(" ");
    }
    if (!record) return res.status(404).json({ success: false, message: "Recipient not found" });

    // Optional course syllabus PDF, built before anything is logged or sent.
    let attachments = [];
    if (typeof req.body.attachCourseId === "string" && req.body.attachCourseId.trim()) {
      const course = await Course.findOne({ id: req.body.attachCourseId.trim().slice(0, 50) }).lean();
      if (!course) return res.status(404).json({ success: false, message: "Course not found" });
      try {
        attachments = [{ filename: coursePdfFilename(course), content: await generateCoursePdf(course) }];
      } catch (err) {
        console.error("Course PDF generation failed:", err.message);
        return res.status(500).json({ success: false, message: "Couldn't create the syllabus PDF. Try again, or send without it." });
      }
    }

    const out = await deliverCrmEmail(req, { record, relatedToType, subject, body, attachments });
    res.status(out.status).json(out.json);
  } catch (err) {
    sendCrmError(res, err, "Failed to send email");
  }
};

// Shared by POST /email/send and recommend-course: checks suppression, logs the
// activity, then sends via the rep's Zoho mailbox (or Resend). Returns { status, json }.
// `requireZoho`: send only from the rep's own connected Zoho mailbox, never the shared Resend address.
// `attachments`: [{ filename, content: Buffer }] — sent with the email and listed on the activity.
export const deliverCrmEmail = async (req, { record, relatedToType, subject, body, requireZoho = false, attachments = [] }) => {
  const fail = (status, message) => ({ status, json: { success: false, message } });
  if (!record.email) return fail(400, "This record has no email address");
  if (isDoNotContact(record)) return fail(409, `${record.name} is marked do not contact — not sending.`);

  // Don't keep mailing an address that bounced or complained before. A marketing
  // unsubscribe alone doesn't block a rep's 1:1 email.
  const [crmBounce, siteBounce] = await Promise.all([
    CRMActivity.exists({ type: "email", "metadata.to": record.email, "metadata.status": { $in: ["bounced", "complained"] } }),
    Subscription.exists({ email: record.email.trim().toLowerCase(), isActive: false, unsubscribeReason: { $in: ["bounced", "complained"] } })
      .collation({ locale: "en", strength: 2 }),
  ]);
  if (crmBounce || siteBounce) return fail(409, `${record.email} bounced or marked a previous email as spam — not sending.`);

  const zoho = await getActiveConnection(req.admin._id);
  if (requireZoho && !zoho?.zohoMailAccountId) {
    return fail(409, "Connect your Zoho Mail account (Profile) to send from your own mailbox.");
  }
  const cc = crmCopyAddress(record.email, req.admin.email, zoho?.emailAddress);

  // Log first so the Resend tag can point back at this activity.
  const activity = await CRMActivity.create({
    type: "email",
    title: subject.trim(),
    body: body.trim(),
    relatedToType,
    relatedToId: record._id,
    performedBy: req.admin._id,
    metadata: {
      to: record.email, ...(cc ? { cc } : {}), subject: subject.trim(), status: "sending", events: [],
      ...(attachments.length ? { attachments: attachments.map((a) => a.filename) } : {}),
    },
  });

  // Prefer the rep's own Zoho mailbox; fall back to Resend if unconnected or Zoho fails.
  if (zoho?.zohoMailAccountId) {
    try {
      const sent = await sendZohoMail(zoho, {
        to: record.email,
        cc,
        subject: subject.trim(),
        html: emailLayout({ body: body.trim(), admin: req.admin }),
        attachments,
      });
      await CRMActivity.updateOne({ _id: activity._id }, {
        "metadata.status": "sent", "metadata.provider": "zoho", "metadata.direction": "out",
        "metadata.zohoMessageId": sent.messageId, "metadata.from": zoho.emailAddress, "metadata.sentAt": new Date(),
      });
      return { status: 201, json: { success: true, data: { activityId: activity._id }, message: `Email sent to ${record.email} from ${zoho.emailAddress}` } };
    } catch (err) {
      console.error(requireZoho ? "Zoho send failed:" : "Zoho send failed, falling back to Resend:", err.message);
      if (requireZoho) {
        await CRMActivity.updateOne({ _id: activity._id }, { "metadata.status": "failed", "metadata.error": err.message });
        return fail(502, "Zoho couldn't send the email. Reconnect your Zoho account in Profile and try again.");
      }
    }
  }

  let result;
  try {
    result = await sendEmail({
      from: process.env.CRM_FROM_EMAIL || fromAddresses.sales,
      to: record.email,
      cc,
      replyTo: req.admin.email,
      subject: subject.trim(),
      html: emailLayout({ body: body.trim(), admin: req.admin }),
      text: `${body.trim()}\n\n${[req.admin.name || "Technohana Sales", req.admin.title, "Technohana", req.admin.phone, req.admin.signature].filter(Boolean).join("\n")}`,
      tags: [{ name: "source", value: "crm" }, { name: "crm_activity", value: String(activity._id) }],
      ...(attachments.length ? { attachments } : {}),
    });
    if (result?.error) throw new Error(result.error.message || "Resend rejected the email");
  } catch (err) {
    await CRMActivity.updateOne({ _id: activity._id }, { "metadata.status": "failed", "metadata.error": err.message });
    console.error("CRM email send failed:", err.message);
    return fail(502, "The email couldn't be sent. It's logged as failed — try again shortly.");
  }

  await CRMActivity.updateOne({ _id: activity._id }, {
    "metadata.status": "sent", "metadata.resendId": result?.data?.id, "metadata.sentAt": new Date(),
  });
  return { status: 201, json: { success: true, data: { activityId: activity._id, resendId: result?.data?.id }, message: `Email sent to ${record.email}` } };
};

// ── Tags ─────────────────────────────────────────────────────────────────────

export const getTags = async (req, res) => {
  try {
    const tags = await CRMTag.find().sort({ name: 1 }).limit(500).lean();
    res.json({ success: true, data: tags });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch tags");
  }
};

export const createTag = async (req, res) => {
  try {
    const { name, color, category } = req.body;
    if (typeof name !== "string" || !name.trim()) return res.status(400).json({ success: false, message: "Tag name is required" });
    const exists = await CRMTag.exists({ name: name.trim() });
    if (exists) return res.status(409).json({ success: false, message: "Tag already exists" });
    const tag = await CRMTag.create({ name: name.trim(), color, category, createdBy: req.admin._id });
    res.status(201).json({ success: true, data: tag });
  } catch (err) {
    sendCrmError(res, err, "Failed to create tag");
  }
};

export const deleteTag = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(404).json({ success: false, message: "Tag not found" });
    await CRMTag.findByIdAndDelete(req.params.id);
    // Drop the dangling reference everywhere the tag was used.
    const pull = { $pull: { tags: req.params.id } };
    await Promise.all([CRMLead, CRMDeal, CRMContact, CRMCompany].map((m) => m.updateMany({ tags: req.params.id }, pull)));
    res.json({ success: true, message: "Tag deleted" });
  } catch (err) {
    sendCrmError(res, err, "Failed to delete tag");
  }
};
