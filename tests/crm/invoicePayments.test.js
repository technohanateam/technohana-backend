import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

let invoice;
let updates;
let nextModified;
let activities;

mock.module("../../src/models/crm/crmInvoice.model.js", {
  defaultExport: {
    findOne: (filter) => {
      const doc = invoice && String(filter._id) === String(invoice._id) ? invoice : null;
      // The service uses both the document form (links) and .lean() (paid handling).
      const result = doc && { ...doc };
      // save() persists whatever the service changed on the returned document.
      if (result) result.save = async () => { const { save, ...fields } = result; invoice = fields; return result; };
      const p = Promise.resolve(result);
      p.lean = async () => (doc ? { ...doc } : null);
      return p;
    },
    updateOne: async (filter, update) => { updates.push({ filter, update }); return { modifiedCount: nextModified }; },
  },
});
mock.module("../../src/models/crm/crmActivity.model.js", { defaultExport: { create: async (a) => { activities.push(a); return a; } } });
// The real client is never constructed in these tests; a fake one is injected.
mock.module("razorpay", { defaultExport: class { constructor() { throw new Error("real Razorpay must not be used in tests"); } } });

const { createInvoicePaymentLink, markInvoicePaid } = await import("../../src/services/crmInvoicePayments.js");

const makeInvoice = (over = {}) => ({
  _id: "inv1", number: "INV-C-2026-0001", status: "sent", currency: "INR", total: 46728, billTo: { name: "Rohan", email: "r@x.com" }, ...over,
});
const fakeRazorpay = () => {
  const calls = [];
  return { calls, paymentLink: { create: async (args) => { calls.push(args); return { id: `plink_${calls.length}`, short_url: `https://rzp.io/i/${calls.length}` }; } } };
};

beforeEach(() => { invoice = makeInvoice(); updates = []; nextModified = 1; activities = []; });

test("a payment link is created in minor units with a note that routes the webhook back to the invoice", async () => {
  const razorpay = fakeRazorpay();
  const out = await createInvoicePaymentLink("inv1", { razorpay, now: new Date("2026-12-01T00:00:00Z") });
  assert.equal(out.url, "https://rzp.io/i/1");
  const args = razorpay.calls[0];
  assert.equal(args.amount, 4672800);
  assert.equal(args.currency, "INR");
  assert.equal(args.accept_partial, false);
  assert.deepEqual(args.notes, { kind: "crm_invoice", invoiceId: "inv1", number: "INV-C-2026-0001" });
  assert.deepEqual(args.notify, { sms: false, email: false });
  assert.equal(invoice.payment.shortUrl, "https://rzp.io/i/1");
});

test("an existing link for the same amount is reused; a changed total gets a new one", async () => {
  const razorpay = fakeRazorpay();
  await createInvoicePaymentLink("inv1", { razorpay });
  const again = await createInvoicePaymentLink("inv1", { razorpay });
  assert.equal(again.reused, true);
  assert.equal(razorpay.calls.length, 1);
  invoice = { ...invoice, total: 50000 };
  const fresh = await createInvoicePaymentLink("inv1", { razorpay });
  assert.equal(fresh.reused, false);
  assert.equal(razorpay.calls.length, 2);
  assert.equal(razorpay.calls[1].amount, 5000000);
});

test("no link for a missing, paid or void invoice", async () => {
  const razorpay = fakeRazorpay();
  assert.equal((await createInvoicePaymentLink("nope", { razorpay })).status, 404);
  for (const status of ["paid", "void"]) {
    invoice = makeInvoice({ status });
    assert.equal((await createInvoicePaymentLink("inv1", { razorpay })).status, 409);
  }
  assert.equal(razorpay.calls.length, 0);
});

test("a payment matching the total marks the invoice paid exactly once", async () => {
  const out = await markInvoicePaid({ invoiceId: "inv1", paymentId: "pay_1", amountMinor: 4672800, paidAtMs: 1764547200000 });
  assert.deepEqual(out, { updated: true });
  const { filter, update } = updates[0];
  assert.deepEqual(filter.status, { $in: ["draft", "sent"] });
  assert.equal(update.$set.status, "paid");
  assert.equal(update.$set.paidVia, "razorpay");
  assert.equal(update.$set.paymentRef, "pay_1");
  assert.equal(update.$set.paidAmount, 46728);
  assert.equal(activities.length, 1);
});

test("a payment for the wrong amount is never recorded", async () => {
  const out = await markInvoicePaid({ invoiceId: "inv1", paymentId: "pay_1", amountMinor: 4672700 });
  assert.deepEqual(out, { updated: false, reason: "amount-mismatch" });
  assert.equal(updates.length, 0);
});

test("repeat deliveries and lost races do nothing", async () => {
  invoice = makeInvoice({ status: "paid" });
  assert.equal((await markInvoicePaid({ invoiceId: "inv1", paymentId: "p", amountMinor: 4672800 })).reason, "already-paid");
  invoice = makeInvoice({ status: "void" });
  assert.equal((await markInvoicePaid({ invoiceId: "inv1", paymentId: "p", amountMinor: 4672800 })).reason, "void");
  invoice = makeInvoice();
  nextModified = 0; // another delivery claimed it between the read and the update
  const out = await markInvoicePaid({ invoiceId: "inv1", paymentId: "p", amountMinor: 4672800 });
  assert.deepEqual(out, { updated: false, reason: "already-paid" });
  assert.equal(activities.length, 0);
  assert.equal((await markInvoicePaid({ invoiceId: "ghost", paymentId: "p", amountMinor: 1 })).reason, "no-invoice");
});
