import mongoose from "mongoose";

export const INVOICE_STATUSES = ["draft", "sent", "paid", "void"];

const crmInvoiceSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    status: { type: String, enum: INVOICE_STATUSES, default: "draft" },

    deal: { type: mongoose.Schema.Types.ObjectId, ref: "CRMDeal" },
    project: { type: mongoose.Schema.Types.ObjectId, ref: "CRMProject" },
    // _id of the project milestone this invoice bills, when it came from one.
    milestoneId: { type: mongoose.Schema.Types.ObjectId },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "CRMCompany" },
    contact: { type: mongoose.Schema.Types.ObjectId, ref: "CRMContact" },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
    businessUnit: { type: String, enum: ["b2c", "b2b", "ai"], default: "ai" },

    billTo: {
      name: { type: String, trim: true },
      company: { type: String, trim: true },
      email: { type: String, trim: true, lowercase: true },
      address: { type: String, trim: true },
      gstin: { type: String, trim: true, uppercase: true },
    },

    currency: { type: String, default: "INR" },
    lineItems: [
      {
        description: { type: String, required: true, trim: true },
        quantity: { type: Number, default: 1, min: 0 },
        rate: { type: Number, default: 0, min: 0 },
        amount: { type: Number, default: 0 },
      },
    ],
    // Money is major units with two decimals; the payment link converts to minor units.
    subtotal: { type: Number, default: 0 },
    taxPercent: { type: Number, default: 18, min: 0, max: 100 },
    tax: { type: Number, default: 0 },
    total: { type: Number, default: 0 },

    issueDate: { type: Date, default: Date.now },
    dueDate: { type: Date },
    notes: { type: String, trim: true, maxlength: 2000 },

    sentAt: { type: Date },
    paidAt: { type: Date },
    paidAmount: { type: Number },
    paidVia: { type: String, enum: ["razorpay", "manual"] },
    paymentRef: { type: String, trim: true },

    payment: {
      linkId: { type: String },
      shortUrl: { type: String },
      amountMinor: { type: Number },
      createdAt: { type: Date },
    },

    isDeleted: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  },
  { timestamps: true }
);

crmInvoiceSchema.index({ status: 1, dueDate: 1 });
crmInvoiceSchema.index({ deal: 1 });
crmInvoiceSchema.index({ project: 1 });
crmInvoiceSchema.index({ assignedTo: 1, status: 1 });
crmInvoiceSchema.index({ status: 1, paidAt: 1, businessUnit: 1 });
// A project milestone is billed once. Voiding an invoice unsets milestoneId, which frees the milestone again.
crmInvoiceSchema.index({ project: 1, milestoneId: 1 }, { unique: true, partialFilterExpression: { milestoneId: { $exists: true } } });

export default mongoose.model("CRMInvoice", crmInvoiceSchema);
