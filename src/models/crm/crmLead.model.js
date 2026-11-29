import mongoose from "mongoose";
import { normalizePhone } from "../../utils/phone.js";

const noteSchema = new mongoose.Schema(
  { body: { type: String, required: true }, createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" } },
  { timestamps: true }
);

const attachmentSchema = new mongoose.Schema({
  name: String,
  url: { type: String, required: true },
  publicId: String,
  size: Number,
  mimeType: String,
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  uploadedAt: { type: Date, default: Date.now },
});

const crmLeadSchema = new mongoose.Schema(
  {
    // Identity
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    // "+<digits>" form of phone, kept in sync below — used for duplicate detection.
    phoneNormalized: { type: String },
    // Same for the separate WhatsApp number, so chats can be matched to the lead that owns it.
    whatsAppNormalized: { type: String },
    whatsApp: { type: String, trim: true },
    designation: { type: String, trim: true },
    company: { type: String, trim: true },

    // Address
    country: { type: String, trim: true },
    state: { type: String, trim: true },
    city: { type: String, trim: true },

    // Source
    source: {
      type: String,
      enum: [
        "meta_ads", "google_ads", "linkedin_ads", "outbound_email", "outbound_linkedin", "cold_call",
        "referral", "event", "campaign", "social", "partner", "other",
        "website", "chat", "enquiry_form", "promo_modal", "website_enquiry",
        "abandoned_enrollment", "webinar", "assessment",
      ],
      default: "other",
    },
    referredBy: { type: String, trim: true },
    website: { type: String, trim: true },
    linkedIn: { type: String, trim: true },
    utm: { type: Object, default: {} },

    // Qualification
    interest: { type: String, trim: true },
    budget: { type: Number },
    currency: { type: String, default: "INR" },
    teamSize: { type: Number },
    industry: { type: String, trim: true },
    priority: { type: String, enum: ["low", "medium", "high", "urgent"], default: "medium" },
    leadScore: { type: Number, min: 0, max: 100, default: null },
    expectedRevenue: { type: Number },
    probability: { type: Number, min: 0, max: 100, default: 20 },

    // IT-services qualification
    engagementType: { type: String, enum: ["project", "retainer", "consulting", "unsure"], default: undefined },
    projectType: { type: String, trim: true },
    techStack: [{ type: String, trim: true }],
    decisionMaker: { type: String, trim: true },
    timeline: { type: String, trim: true },
    serviceInterests: [{ type: mongoose.Schema.Types.ObjectId, ref: "CRMService" }],
    // Answers the lead submitted through their public discovery link.
    discoveryData: { type: Object },

    // AI Enrichment
    aiScore: { type: Number, min: 0, max: 100 },
    aiScoreBand: { type: String, enum: ["hot", "warm", "cold"] },
    aiReasoning: { type: String },
    aiSuggestedFollowUp: { type: String },
    aiScoredAt: { type: Date },

    // CRM State — this is the spine field connecting all lifecycle stages
    status: {
      type: String,
      enum: ["new", "contacted", "discovery", "needs_analysis", "skill_gap_assessed", "course_recommended",
             "demo_scheduled", "demo_done", "proposal_sent", "negotiation", "quotation_sent", "purchase_order",
             "payment_pending", "won", "enrolled", "lost", "junk"],
      default: "new",
    },
    lostReason: { type: String, trim: true },
    wonAt: { type: Date },
    lostAt: { type: Date },

    // Pipeline linkage
    businessUnit: { type: String, enum: ["b2c", "b2b", "ai"], default: null },
    pipeline: { type: mongoose.Schema.Types.ObjectId, ref: "CRMPipeline" },
    pipelineStage: { type: String },

    // Assignments
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
    nextFollowUp: { type: Date },
    // Set once when the "no contact yet" alert for a paid-ad lead has gone out.
    slaAlertedAt: { type: Date, default: null },

    // Outbound calling
    doNotContact: { type: Boolean, default: false },
    callAttempts: { type: Number, default: 0 },
    lastCalledAt: { type: Date },
    lastCallOutcome: { type: String },

    // Related CRM entities (set as lead progresses)
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "CRMContact" },
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "CRMCompany" },
    dealId: { type: mongoose.Schema.Types.ObjectId, ref: "CRMDeal" },
    proposalId: { type: mongoose.Schema.Types.ObjectId, ref: "Proposal" },
    enrollmentId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

    // Enrichment
    tags: [{ type: mongoose.Schema.Types.ObjectId, ref: "CRMTag" }],
    customFields: { type: Map, of: mongoose.Schema.Types.Mixed, default: {} },
    notes: [noteSchema],
    attachments: [attachmentSchema],

    // Source reference — set when lead is promoted from an Enquiry
    enquiryRef: { type: mongoose.Schema.Types.ObjectId, ref: "Enquiry", default: null },

    // Meta Lead Ads leadgen id — makes webhook redeliveries idempotent.
    metaLeadgenId: { type: String },
    // LinkedIn Lead Gen Form response id — same idempotency role for the LinkedIn poller.
    linkedinLeadId: { type: String },

    // Unguessable token embedded in links sent to this lead (e.g. the Skills Gap page),
    // so a public form submission can be attached back to the lead.
    publicToken: { type: String },

    // Dedup
    isDuplicate: { type: Boolean, default: false },
    mergedInto: { type: mongoose.Schema.Types.ObjectId, ref: "CRMLead" },
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    archivedReason: { type: String },

    // Skills gap data captured during needs analysis
    skillGapData: { type: Object },
    recommendedCourses: [{ courseId: String, courseTitle: String, reason: String }],

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  },
  { timestamps: true }
);

// Runs for save() and insertMany() alike; bulk updateMany() never touches phone.
crmLeadSchema.pre("validate", function syncPhoneNormalized(next) {
  if (this.isModified("phone") || this.isModified("country") || this.isNew) {
    this.phoneNormalized = normalizePhone(this.phone, this.country);
  }
  if (this.isModified("whatsApp") || this.isModified("country") || this.isNew) {
    this.whatsAppNormalized = normalizePhone(this.whatsApp, this.country);
  }
  next();
});

crmLeadSchema.index({ businessUnit: 1, createdAt: -1 });
crmLeadSchema.index({ email: 1 });
crmLeadSchema.index({ phoneNormalized: 1 });
crmLeadSchema.index({ whatsAppNormalized: 1 });
crmLeadSchema.index({ metaLeadgenId: 1 }, { unique: true, sparse: true });
crmLeadSchema.index({ linkedinLeadId: 1 }, { unique: true, sparse: true });
crmLeadSchema.index({ publicToken: 1 }, { unique: true, sparse: true });
crmLeadSchema.index({ assignedTo: 1 });
crmLeadSchema.index({ pipeline: 1 });
crmLeadSchema.index({ createdAt: -1 });
crmLeadSchema.index({ leadScore: -1 });
crmLeadSchema.index({ isDeleted: 1, status: 1 });
crmLeadSchema.index({ status: 1, assignedTo: 1 });
// A rep's list view (isDeleted + owner, newest first) and the won-leads report.
crmLeadSchema.index({ isDeleted: 1, assignedTo: 1, createdAt: -1 });
crmLeadSchema.index({ wonAt: 1 }, { sparse: true });
crmLeadSchema.index({ "utm.utm_campaign": 1, createdAt: -1 }, { sparse: true });
crmLeadSchema.index({ "utm.meta_ad_id": 1 }, { sparse: true });
crmLeadSchema.index({ assignedTo: 1, nextFollowUp: 1 });
crmLeadSchema.index({ assignedTo: 1, doNotContact: 1, status: 1, nextFollowUp: 1 });
crmLeadSchema.index({ referredBy: 1 }, { sparse: true });

export default mongoose.model("CRMLead", crmLeadSchema);
