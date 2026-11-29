import mongoose from "mongoose";

export const SERVICE_CATEGORIES = ["website", "mobile_app", "web_app", "ai", "cloud_devops", "consulting", "support", "other"];
export const PRICING_MODELS = ["fixed", "time_and_materials", "retainer"];

const crmServiceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    category: { type: String, enum: SERVICE_CATEGORIES, default: "other" },
    description: { type: String, trim: true },
    pricingModel: { type: String, enum: PRICING_MODELS, default: "fixed" },
    // Fixed: price for the whole service. T&M / retainer: hourly rate / monthly fee.
    defaultRate: { type: Number, default: 0, min: 0 },
    defaultHours: { type: Number, default: 0, min: 0 },
    currency: { type: String, default: "INR" },
    isActive: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  },
  { timestamps: true }
);

crmServiceSchema.index({ isActive: 1, category: 1 });
crmServiceSchema.index({ name: 1 }, { unique: true });

export default mongoose.model("CRMService", crmServiceSchema);
