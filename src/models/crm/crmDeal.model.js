import mongoose from "mongoose";

const noteSchema = new mongoose.Schema(
  { body: { type: String, required: true }, createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" } },
  { timestamps: true }
);

const estimateSchema = new mongoose.Schema(
  {
    // Snapshot of the catalog service at quote time, so later catalog edits never change a sent quote.
    lineItems: [
      {
        service: { type: mongoose.Schema.Types.ObjectId, ref: "CRMService" },
        name: { type: String, required: true, trim: true },
        description: { type: String, trim: true },
        pricingModel: { type: String, enum: ["fixed", "time_and_materials", "retainer"], default: "fixed" },
        // Hours for time-and-materials, months for a retainer; informational for fixed price.
        quantity: { type: Number, default: 1, min: 0 },
        rate: { type: Number, default: 0, min: 0 },
        amount: { type: Number, default: 0 },
      },
    ],
    milestones: [
      {
        title: { type: String, required: true, trim: true },
        percent: { type: Number, default: 0, min: 0, max: 100 },
        amount: { type: Number, default: 0 },
        dueInDays: { type: Number, min: 0 },
      },
    ],
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    taxPercent: { type: Number, default: 18, min: 0, max: 100 },
    subtotal: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    tax: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    validUntil: { type: Date },
    assumptions: { type: String, trim: true },
    status: { type: String, enum: ["draft", "sent", "accepted", "rejected"], default: "draft" },
    sentAt: { type: Date },
  },
  { _id: false, timestamps: { createdAt: false, updatedAt: true } }
);

const crmDealSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    value: { type: Number, default: 0 },
    currency: { type: String, default: "INR" },

    status: { type: String, enum: ["open", "won", "lost"], default: "open" },
    // Derived from the pipeline type; null shows as "Unassigned" in reports.
    businessUnit: { type: String, enum: ["b2c", "b2b", "ai"], default: null },
    lostReason: { type: String, trim: true },
    wonAt: { type: Date },
    lostAt: { type: Date },

    pipeline: { type: mongoose.Schema.Types.ObjectId, ref: "CRMPipeline", required: true },
    stageKey: { type: String, required: true },
    stageOrder: { type: Number, default: 0 },
    probability: { type: Number, min: 0, max: 100, default: 20 },
    expectedCloseDate: { type: Date },

    // CRM entity links
    lead: { type: mongoose.Schema.Types.ObjectId, ref: "CRMLead" },
    contact: { type: mongoose.Schema.Types.ObjectId, ref: "CRMContact" },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "CRMCompany" },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },

    // IT services
    engagementType: { type: String, enum: ["project", "retainer", "consulting"], default: undefined },
    techStack: [{ type: String, trim: true }],
    estimate: { type: estimateSchema, default: undefined },

    // Training lifecycle links (connected as deal progresses)
    proposalId: { type: mongoose.Schema.Types.ObjectId, ref: "Proposal" },
    quotationRef: { type: String },
    purchaseOrderRef: { type: String },
    purchaseOrderUrl: { type: String },
    invoiceRef: { type: String },
    batchId: { type: String },

    tags: [{ type: mongoose.Schema.Types.ObjectId, ref: "CRMTag" }],
    notes: [noteSchema],
    attachments: [
      {
        name: String,
        url: { type: String, required: true },
        uploadedAt: { type: Date, default: Date.now },
      },
    ],

    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  },
  { timestamps: true }
);

crmDealSchema.index({ pipeline: 1, stageKey: 1 });
crmDealSchema.index({ status: 1 });
crmDealSchema.index({ businessUnit: 1, status: 1 });
crmDealSchema.index({ assignedTo: 1 });
crmDealSchema.index({ lead: 1 });
crmDealSchema.index({ company: 1 });
crmDealSchema.index({ isDeleted: 1 });
crmDealSchema.index({ expectedCloseDate: 1 });
// Daily report, revenue trend and analytics range over these dates.
crmDealSchema.index({ wonAt: 1 }, { sparse: true });
crmDealSchema.index({ lostAt: 1 }, { sparse: true });
crmDealSchema.index({ createdAt: -1 });

export default mongoose.model("CRMDeal", crmDealSchema);
