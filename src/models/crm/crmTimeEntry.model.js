import mongoose from "mongoose";

const crmTimeEntrySchema = new mongoose.Schema(
  {
    project: { type: mongoose.Schema.Types.ObjectId, ref: "CRMProject", required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser", required: true },
    // Calendar day the work was done (stored at UTC midnight of that date).
    date: { type: Date, required: true },
    hours: { type: Number, required: true, min: 0.25, max: 24 },
    note: { type: String, trim: true, maxlength: 500 },
    billable: { type: Boolean, default: true },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

crmTimeEntrySchema.index({ project: 1, date: -1 });
crmTimeEntrySchema.index({ user: 1, date: -1 });

export default mongoose.model("CRMTimeEntry", crmTimeEntrySchema);
