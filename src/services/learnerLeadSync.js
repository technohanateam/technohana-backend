import { User } from "../models/user.model.js";
import { Order } from "../models/order.model.js";
import Enquiry from "../models/enquiry.model.js";
import { AssessmentResult } from "../models/assessmentResult.model.js";
import CRMLead from "../models/crm/crmLead.model.js";
import CRMTag from "../models/crm/crmTag.model.js";
import { upsertCrmLead, findDuplicateLead } from "./crmLeadIntake.js";
import { routeAdLead } from "./adLeadRouter.js";

export const EXISTING_LEARNER_TAG = "existing-learner-data";
const ABANDON_GRACE_MS = 2 * 60 * 60 * 1000;
const PAID_STATUSES = ["paid", "partially_paid"];

const learnerTagId = async () =>
  (await CRMTag.findOneAndUpdate({ name: EXISTING_LEARNER_TAG }, { $setOnInsert: { name: EXISTING_LEARNER_TAG } }, { upsert: true, new: true }))._id;

// Users who already paid (or enrolled in anything) must never be called as prospects.
async function enrolledIdentity(users) {
  const emails = users.map((u) => u.email).filter(Boolean);
  const orderIds = users.map((u) => u.orderId).filter(Boolean);
  const [paidOrders, enrolledUsers] = await Promise.all([
    orderIds.length ? Order.find({ orderId: { $in: orderIds }, status: { $in: PAID_STATUSES } }).select("orderId").lean() : [],
    emails.length ? User.find({ email: { $in: emails }, status: { $in: ["enrolled", "completed"] } }).select("email").lean() : [],
  ]);
  return {
    paidOrderIds: new Set(paidOrders.map((o) => o.orderId)),
    enrolledEmails: new Set(enrolledUsers.map((u) => String(u.email).toLowerCase())),
  };
}

/**
 * Turns users who started but never finished enrolling into CRM leads (source abandoned_enrollment).
 * Dry-run unless apply is true. Idempotent: handled users are marked and skipped next time.
 */
export async function syncAbandonedEnrollments({ apply = false, limit = 500, graceMs = ABANDON_GRACE_MS, sinceDays = 30 } = {}) {
  const totals = { seen: 0, created: 0, matched: 0, skipped: 0 };
  const cutoff = new Date(Date.now() - graceMs);
  // Recent only, so the first run doesn't flood reps with every old abandonment; and old enough that
  // someone still filling in the form or paying right now is never treated as abandoned.
  const users = await User.find({
    crmLeadSyncedAt: { $exists: false },
    phoneE164: { $nin: [null, ""] },
    status: { $nin: ["enrolled", "completed"] },
    createdAt: { $gte: new Date(Date.now() - sinceDays * 86400000) },
    $or: [
      { enrollmentFormAbandonedAt: { $lte: cutoff } },
      { status: { $in: ["pending-payment", "rejected"] }, createdAt: { $lte: cutoff } },
    ],
  }).sort({ createdAt: -1 }).limit(limit)
    .select("name email phone phoneE164 courseTitle status orderId utm").lean();

  const { paidOrderIds, enrolledEmails } = await enrolledIdentity(users);
  const tag = apply ? await learnerTagId() : null;
  const markDone = (u) => apply && User.updateOne({ _id: u._id }, { crmLeadSyncedAt: new Date() });

  for (const u of users) {
    totals.seen++;
    const paid = (u.orderId && paidOrderIds.has(u.orderId)) || (u.email && enrolledEmails.has(String(u.email).toLowerCase()));
    if (paid || !u.name) { totals.skipped++; await markDone(u); continue; }

    if (await findDuplicateLead({ email: u.email, phone: u.phoneE164 || u.phone })) { totals.matched++; await markDone(u); continue; }
    if (!apply) { console.log(`[dry-run] ${u.name} <${u.email || u.phoneE164}> · ${u.courseTitle || "no course"}`); totals.created++; continue; }

    const { created } = await upsertCrmLead({
      fields: {
        name: u.name, email: u.email, phone: u.phoneE164 || u.phone, interest: u.courseTitle,
        source: "abandoned_enrollment", utm: u.utm && typeof u.utm === "object" ? u.utm : {},
        priority: "medium", tags: [tag], customFields: { origin: "abandoned_enrollment", originId: String(u._id) },
      },
      activityTitle: "Started enrolling but did not finish",
      activityBody: `${u.courseTitle || "A course"} · enrollment status: ${u.status || "unknown"}`,
      metadata: { userId: String(u._id) },
    });
    if (created) totals.created++; else totals.matched++;
    await markDone(u);
  }
  return totals;
}

/** Links enquiries (including masterclass registrations) saved before CRM routing existed. */
export async function syncOldEnquiries({ apply = false, limit = 1000, individualOnly = true } = {}) {
  const totals = { seen: 0, created: 0, matched: 0, skipped: 0 };
  const filter = { crmLeadId: null, name: { $nin: [null, ""] }, $or: [{ phone: { $nin: [null, ""] } }, { email: { $nin: [null, ""] } }] };
  if (individualOnly) filter.trainingType = { $nin: ["group", "corporate"] };
  const enquiries = await Enquiry.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  const tag = apply ? await learnerTagId() : null;

  for (const e of enquiries) {
    totals.seen++;
    const dup = await findDuplicateLead({ email: e.email, phone: e.phone });
    if (dup) {
      totals.matched++;
      if (apply) await Enquiry.updateOne({ _id: e._id }, { crmLeadId: dup._id });
      continue;
    }
    if (!apply) { console.log(`[dry-run] ${e.name} <${e.email || e.phone}> · ${e.enquiryType || "enquiry"} · ${e.courseTitle || ""}`); totals.created++; continue; }
    const lead = await routeAdLead({
      name: e.name, email: e.email, phone: e.phone, company: e.company,
      interest: e.courseTitle, teamSize: e.teamSize, utm: e.utm, origin: "enquiry_backfill", originId: e._id,
      fallbackSource: "website_enquiry", extra: { enquiryType: e.enquiryType },
    });
    if (!lead) { totals.skipped++; continue; }
    await Enquiry.updateOne({ _id: e._id }, { crmLeadId: lead._id });
    await CRMLead.updateOne({ _id: lead._id }, { $addToSet: { tags: tag } });
    totals.created++;
  }
  return totals;
}

/** One lead per assessment taker (practice-test results always carry a phone). */
export async function leadFromAssessment(result, { tag } = {}) {
  if (!result?.name || !(result.phone || result.email)) return null;
  const { lead } = await upsertCrmLead({
    fields: {
      name: result.name, email: result.email, phone: result.phone, interest: result.courseTitle,
      source: "assessment", priority: "medium", ...(tag ? { tags: [tag] } : {}),
      customFields: { origin: "assessment", originId: String(result._id), scorePercent: String(result.percentage ?? "") },
    },
    activityTitle: "Took a practice assessment",
    activityBody: `${result.courseTitle} · scored ${result.percentage ?? "?"}%`,
    repeatTitle: "Took another practice assessment",
    metadata: { assessmentId: String(result._id) },
  });
  return lead;
}

export async function syncAssessments({ apply = false, limit = 1000 } = {}) {
  const totals = { seen: 0, created: 0, matched: 0, skipped: 0 };
  const results = await AssessmentResult.find({}).sort({ completedAt: -1 }).limit(limit).lean();
  const tag = apply ? await learnerTagId() : null;
  const seenKeys = new Set();
  for (const r of results) {
    totals.seen++;
    const key = String(r.email || r.phone).toLowerCase();
    if (seenKeys.has(key)) { totals.skipped++; continue; }
    seenKeys.add(key);
    if (await findDuplicateLead({ email: r.email, phone: r.phone })) { totals.matched++; continue; }
    if (!apply) { console.log(`[dry-run] ${r.name} <${r.email || r.phone}> · ${r.courseTitle} · ${r.percentage}%`); totals.created++; continue; }
    if (await leadFromAssessment(r, { tag })) totals.created++; else totals.skipped++;
  }
  return totals;
}
