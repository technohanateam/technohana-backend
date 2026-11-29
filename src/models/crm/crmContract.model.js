import mongoose from "mongoose";

export const CONTRACT_TYPES = ["sow", "msa", "nda", "change_request", "other"];
export const CONTRACT_STATUSES = ["draft", "sent", "signed", "rejected", "superseded"];

const versionSchema = new mongoose.Schema({
  version: { type: Number, required: true },
  note: { type: String, trim: true, maxlength: 500 },
  fileName: { type: String, trim: true },
  // Either an uploaded private file (publicId) or an external link (url), e.g. a shared-drive document.
  url: { type: String },
  publicId: { type: String },
  size: { type: Number },
  mimeType: { type: String },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  uploadedAt: { type: Date, default: Date.now },
});

const crmContractSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    type: { type: String, enum: CONTRACT_TYPES, default: "sow" },
    status: { type: String, enum: CONTRACT_STATUSES, default: "draft" },

    deal: { type: mongoose.Schema.Types.ObjectId, ref: "CRMDeal", required: true },
    project: { type: mongoose.Schema.Types.ObjectId, ref: "CRMProject" },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "CRMCompany" },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },

    // For a change request: the change in contract value (may be negative). Informational; it does not edit the estimate.
    valueChange: { type: Number },
    currency: { type: String, default: "INR" },
    notes: { type: String, trim: true, maxlength: 2000 },

    versions: [versionSchema],
    currentVersion: { type: Number, default: 0 },
    // Version that was signed; later versions after signing require a new contract or change request.
    signedVersion: { type: Number },
    sentAt: { type: Date },
    signedAt: { type: Date },

    isDeleted: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  },
  { timestamps: true }
);

crmContractSchema.index({ deal: 1, isDeleted: 1 });
crmContractSchema.index({ project: 1 });

export default mongoose.model("CRMContract", crmContractSchema);
