// Razorpay payment links for CRM invoices. The same webhook as instalments receives the "paid" event and
// routes it here by `notes.kind`. Amounts are minor units; a payment that does not match the invoice total
// is never marked paid.
import Razorpay from "razorpay";
import CRMInvoice from "../models/crm/crmInvoice.model.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import { toMinor } from "../utils/crmInvoiceMath.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const LINK_LIFETIME_DAYS = 60;

let client;
const getRazorpay = () => {
  client ||= new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
  return client;
};

const log = (invoice, title, body, performedBy, metadata = {}) =>
  CRMActivity.create({ type: "note", title, body, metadata, relatedToType: "invoice", relatedToId: invoice._id, performedBy })
    .catch((e) => console.error("Activity log failed:", e.message));

// Creates (or reuses) a payment link for an invoice that is sent and unpaid.
export async function createInvoicePaymentLink(invoiceId, { razorpay, now = new Date() } = {}) {
  const invoice = await CRMInvoice.findOne({ _id: invoiceId, isDeleted: false });
  if (!invoice) return { error: "Invoice not found", status: 404 };
  if (!["draft", "sent"].includes(invoice.status)) return { error: `A ${invoice.status} invoice can't be paid online`, status: 409 };

  const amountMinor = toMinor(invoice.total);
  if (invoice.payment?.shortUrl && invoice.payment.amountMinor === amountMinor) {
    return { url: invoice.payment.shortUrl, amountMinor, reused: true };
  }
  const rp = razorpay || getRazorpay();
  const link = await rp.paymentLink.create({
    amount: amountMinor,
    currency: String(invoice.currency || "INR").toUpperCase(),
    accept_partial: false,
    reference_id: `${invoice.number}-${Math.floor(now.getTime() / 1000)}`,
    description: `Invoice ${invoice.number}`,
    customer: { name: invoice.billTo?.name || undefined, email: invoice.billTo?.email || undefined },
    notify: { sms: false, email: false },
    reminder_enable: false,
    expire_by: Math.floor((now.getTime() + LINK_LIFETIME_DAYS * DAY_MS) / 1000),
    notes: { kind: "crm_invoice", invoiceId: String(invoice._id), number: invoice.number },
  });
  invoice.payment = { linkId: link.id, shortUrl: link.short_url, amountMinor, createdAt: now };
  await invoice.save();
  return { url: link.short_url, amountMinor, reused: false };
}

export async function cancelInvoicePaymentLink(linkId, { razorpay } = {}) {
  return (razorpay || getRazorpay()).paymentLink.cancel(linkId);
}

// Marks an invoice paid from the Razorpay webhook. Safe to repeat for the same payment (webhook retries).
export async function markInvoicePaid({ invoiceId, paymentId, amountMinor, paidAtMs = Date.now() }) {
  const invoice = await CRMInvoice.findOne({ _id: invoiceId, isDeleted: false }).lean();
  if (!invoice) return { updated: false, reason: "no-invoice" };
  if (invoice.status === "paid") return { updated: false, reason: "already-paid" };
  if (invoice.status === "void") return { updated: false, reason: "void" };
  if (Number(amountMinor) !== toMinor(invoice.total)) {
    console.error(`[crm-invoice] ${invoice.number}: paid ${amountMinor} but the total is ${toMinor(invoice.total)}; not marked paid`);
    return { updated: false, reason: "amount-mismatch" };
  }
  // Conditional update: only one of two concurrent deliveries can flip the status.
  const claim = await CRMInvoice.updateOne(
    { _id: invoice._id, status: { $in: ["draft", "sent"] } },
    { $set: { status: "paid", paidAt: new Date(paidAtMs), paidAmount: invoice.total, paidVia: "razorpay", paymentRef: paymentId } },
  );
  if (!claim.modifiedCount) return { updated: false, reason: "already-paid" };
  await afterPaid(invoice, `Paid online (${paymentId})`);
  return { updated: true };
}

// Milestone status tracks delivery, not payment (an advance is paid before any work is done), so it is left alone.
export async function afterPaid(invoice, body, performedBy) {
  await log(invoice, "Invoice paid", `${invoice.number}: ${body}`, performedBy, { number: invoice.number });
}
