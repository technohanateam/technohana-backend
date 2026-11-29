import mongoose from "mongoose";

export const PROJECT_STATUSES = ["planning", "active", "on_hold", "completed", "cancelled"];
export const PROJECT_HEALTH = ["green", "amber", "red"];
export const MILESTONE_STATUSES = ["pending", "in_progress", "done"];

const milestoneSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  percent: { type: Number, default: 0, min: 0, max: 100 },
  // Amounts are major units (rupees), like the estimate they were copied from.
  baseAmount: { type: Number, default: 0, min: 0 },
  taxPercent: { type: Number, default: 0, min: 0, max: 100 },
  amount: { type: Number, default: 0, min: 0 },
  dueDate: { type: Date },
  status: { type: String, enum: MILESTONE_STATUSES, default: "pending" },
  invoice: { type: mongoose.Schema.Types.ObjectId, ref: "CRMInvoice" },
});

const crmProjectSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    deal: { type: mongoose.Schema.Types.ObjectId, ref: "CRMDeal", required: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "CRMCompany" },
    contact: { type: mongoose.Schema.Types.ObjectId, ref: "CRMContact" },
    lead: { type: mongoose.Schema.Types.ObjectId, ref: "CRMLead" },
    // Named like the deal's owner field so the shared owner-scoping helpers apply unchanged.
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },

    status: { type: String, enum: PROJECT_STATUSES, default: "planning" },
    health: { type: String, enum: PROJECT_HEALTH, default: "green" },
    businessUnit: { type: String, enum: ["b2c", "b2b", "ai"], default: "ai" },
    startDate: { type: Date },
    endDate: { type: Date },

    currency: { type: String, default: "INR" },
    // Contract value excluding tax, copied from the estimate when the deal was won.
    budget: { type: Number, default: 0, min: 0 },
    plannedHours: { type: Number, default: 0, min: 0 },
    // Internal cost of one working hour on this project. Null = unknown, so cost and margin are not calculated.
    costPerHour: { type: Number, default: null, min: 0 },

    // Annual maintenance contract terms for after go-live. Drives renewal reminders and ticket SLAs.
    amc: {
      active: { type: Boolean, default: false },
      startDate: { type: Date },
      endDate: { type: Date },
      monthlyFee: { type: Number, default: 0, min: 0 },
      hoursIncluded: { type: Number, default: 0, min: 0 },
      slaTier: { type: String, enum: ["standard", "priority"], default: "standard" },
    },
    // Unguessable token in the client's portal link. Rotating it revokes the old link.
    portalToken: { type: String },

    milestones: [milestoneSchema],
    notes: { type: String, trim: true },

    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  },
  { timestamps: true }
);

// One project per deal; makes auto-creation on "won" safe to repeat.
crmProjectSchema.index({ deal: 1 }, { unique: true });
crmProjectSchema.index({ assignedTo: 1, status: 1 });
crmProjectSchema.index({ company: 1 });
crmProjectSchema.index({ portalToken: 1 }, { unique: true, sparse: true });
crmProjectSchema.index({ "amc.active": 1, "amc.endDate": 1 });
crmProjectSchema.index({ isDeleted: 1, status: 1 });

export default mongoose.model("CRMProject", crmProjectSchema);
