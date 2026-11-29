import mongoose from "mongoose";

export const TICKET_STATUSES = ["open", "in_progress", "waiting_client", "resolved", "closed"];
export const ACTIVE_TICKET_STATUSES = ["open", "in_progress", "waiting_client"];
export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"];

const commentSchema = new mongoose.Schema(
  {
    body: { type: String, required: true, trim: true, maxlength: 5000 },
    // Internal notes are never shown in the client portal.
    internal: { type: Boolean, default: false },
    authorType: { type: String, enum: ["staff", "client"], default: "staff" },
    authorName: { type: String, trim: true },
    author: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const crmTicketSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 5000 },
    status: { type: String, enum: TICKET_STATUSES, default: "open" },
    priority: { type: String, enum: TICKET_PRIORITIES, default: "normal" },
    source: { type: String, enum: ["portal", "internal"], default: "internal" },

    project: { type: mongoose.Schema.Types.ObjectId, ref: "CRMProject", required: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "CRMCompany" },
    contact: { type: mongoose.Schema.Types.ObjectId, ref: "CRMContact" },
    // Copied from the project so the shared owner-scoping helpers apply.
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },

    requester: {
      name: { type: String, trim: true, maxlength: 120 },
      email: { type: String, trim: true, lowercase: true, maxlength: 200 },
    },

    // SLA targets are fixed when the ticket is created (see utils/crmTicketSla.js).
    slaTier: { type: String, enum: ["standard", "priority"], default: "standard" },
    dueFirstResponseAt: { type: Date },
    dueResolutionAt: { type: Date },
    firstResponseAt: { type: Date },
    resolvedAt: { type: Date },

    // Set when the "SLA missed" email for that target went out, so it is only sent once.
    slaAlerts: { response: { type: Date, default: null }, resolution: { type: Date, default: null } },

    comments: [commentSchema],

    isDeleted: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "CrmUser" },
  },
  { timestamps: true }
);

crmTicketSchema.index({ project: 1, status: 1 });
crmTicketSchema.index({ assignedTo: 1, status: 1 });
crmTicketSchema.index({ status: 1, dueFirstResponseAt: 1 });
crmTicketSchema.index({ status: 1, dueResolutionAt: 1 });

export default mongoose.model("CRMTicket", crmTicketSchema);
