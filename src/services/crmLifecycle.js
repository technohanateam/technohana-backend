// Keeps a lead and its deal telling the same story. Lead statuses and the
// default Corporate pipeline's stage keys mostly line up; this maps between them.
import CRMLead from "../models/crm/crmLead.model.js";
import CRMDeal from "../models/crm/crmDeal.model.js";
import CRMPipeline from "../models/crm/crmPipeline.model.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import { ensureProjectForDeal } from "../controllers/crmProject.controller.js";

const STATUS_TO_STAGE = {
  new: "lead", contacted: "contacted", discovery: "discovery", needs_analysis: "needs_analysis",
  skill_gap_assessed: "skill_gap", course_recommended: "course_recommended",
  demo_scheduled: "demo_scheduled", demo_done: "demo_done",
  proposal_sent: "proposal_sent", negotiation: "negotiation", quotation_sent: "quotation_sent",
  purchase_order: "purchase_order", payment_pending: "payment_pending", won: "won", lost: "lost",
};
// "enrolled" is deliberately unmapped: it follows "won" on the lead only, so the deal stays won.
const STAGE_TO_STATUS = {
  ...Object.fromEntries(Object.entries(STATUS_TO_STAGE).map(([status, stage]) => [stage, status])),
  // IT Services & Consulting pipeline stages
  requirements: "needs_analysis", estimate: "proposal_sent", proposal_sow: "proposal_sent",
};
// Lead statuses with no same-named consulting stage land on the closest one.
const CONSULTING_STAGE_FOR_STATUS = {
  needs_analysis: "requirements", skill_gap_assessed: "requirements", course_recommended: "estimate",
  demo_scheduled: "requirements", demo_done: "requirements", proposal_sent: "proposal_sow",
  quotation_sent: "proposal_sow", purchase_order: "negotiation", payment_pending: "negotiation",
};

// The stage of `pipeline` that matches a lead status, falling back to the first stage.
export function stageForLeadStatus(pipeline, status) {
  const stages = pipeline.stages.slice().sort((a, b) => a.order - b.order);
  if (status === "won" || status === "enrolled") return stages.find((s) => s.isWon) || stages[0];
  if (status === "lost" || status === "junk") return stages.find((s) => s.isLost) || stages[0];
  const wanted = pipeline.type === "consulting" && CONSULTING_STAGE_FOR_STATUS[status] || STATUS_TO_STAGE[status];
  return stages.find((s) => s.key === wanted) || stages[0];
}

const log = (relatedToType, relatedToId, type, title, body, performedBy, metadata = {}) =>
  CRMActivity.create({ type, title, body, relatedToType, relatedToId, performedBy, metadata })
    .catch((e) => console.error("Activity log failed:", e.message));

// After a deal's status/stage changes: carry the outcome (and matching stage) onto its lead.
export async function syncLeadFromDeal(deal, performedBy) {
  // A won IT-services deal starts its delivery project (idempotent), whether or not it has a lead.
  if (deal?.status === "won") await ensureProjectForDeal(deal, performedBy).catch((e) => console.error("Project creation failed:", e.message));
  if (!deal?.lead) return;
  const lead = await CRMLead.findOne({ _id: deal.lead, isDeleted: false });
  if (!lead) return;

  const next = deal.status === "won" ? "won"
    : deal.status === "lost" ? "lost"
    : STAGE_TO_STATUS[deal.stageKey] && !["won", "lost"].includes(STAGE_TO_STATUS[deal.stageKey])
      ? STAGE_TO_STATUS[deal.stageKey]
      : ["won", "lost"].includes(lead.status) ? "negotiation" : null;
  if (!next || next === lead.status) return;

  const prev = lead.status;
  lead.status = next;
  lead.pipelineStage = deal.stageKey;
  lead.wonAt = next === "won" ? deal.wonAt || new Date() : undefined;
  lead.lostAt = next === "lost" ? deal.lostAt || new Date() : undefined;
  if (next === "lost" && deal.lostReason && !lead.lostReason) lead.lostReason = deal.lostReason;
  await lead.save();
  await log("lead", lead._id, "status_change", "Status changed",
    `Status changed from ${prev} to ${next} (deal "${deal.title}")`, performedBy, { from: prev, to: next, dealId: deal._id });
}

// After a lead is marked won/lost by hand: close its open deal the same way.
export async function syncDealFromLead(lead, performedBy) {
  if (!lead?.dealId || !["won", "lost"].includes(lead.status)) return;
  const deal = await CRMDeal.findOne({ _id: lead.dealId, isDeleted: false, status: "open" });
  if (!deal) return;
  const pipeline = await CRMPipeline.findById(deal.pipeline);
  const stage = pipeline && stageForLeadStatus(pipeline, lead.status);
  const won = lead.status === "won";

  deal.status = lead.status;
  deal.wonAt = won ? new Date() : undefined;
  deal.lostAt = won ? undefined : new Date();
  if (!won && lead.lostReason) deal.lostReason = lead.lostReason;
  if (stage && (won ? stage.isWon : stage.isLost)) {
    deal.stageKey = stage.key;
    deal.stageOrder = stage.order;
    deal.probability = stage.probability ?? deal.probability;
  }
  await deal.save();
  await log("deal", deal._id, won ? "deal_won" : "deal_lost", won ? "Deal won" : "Deal lost",
    `${deal.title} marked as ${lead.status} from its lead`, performedBy);
  if (won) await ensureProjectForDeal(deal, performedBy).catch((e) => console.error("Project creation failed:", e.message));
}
