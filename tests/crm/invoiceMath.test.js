import { test } from "node:test";
import assert from "node:assert/strict";
import { priceInvoice, milestonesFromEstimate, toMinor, isOverdue } from "../../src/utils/crmInvoiceMath.js";
import { buildEstimate } from "../../src/utils/crmEstimate.js";

test("priceInvoice computes totals server-side and ignores client amounts", () => {
  const r = priceInvoice({
    lineItems: [{ description: "Build", quantity: 2, rate: 1000.5, amount: 1 }, { description: "Host", quantity: 1, rate: 500 }],
    taxPercent: 18,
  });
  assert.equal(r.subtotal, 2501);
  assert.equal(r.tax, 450.18);
  assert.equal(r.total, 2951.18);
  assert.equal(r.lineItems[0].amount, 2001);
});

test("priceInvoice rejects empty, unnamed and zero-value invoices", () => {
  assert.ok(priceInvoice({ lineItems: [] }).error);
  assert.ok(priceInvoice({ lineItems: [{ description: " ", rate: 5 }] }).error);
  assert.ok(priceInvoice({ lineItems: [{ description: "Free", rate: 0 }] }).error);
});

test("milestones keep the discounted base and tax, and add up to the estimate total", () => {
  const { estimate } = buildEstimate({
    lineItems: [{ name: "Site", pricingModel: "fixed", rate: 100000 }],
    discountPercent: 10, taxPercent: 18,
    milestones: [{ title: "Advance", percent: 40, dueInDays: 0 }, { title: "Go-live", percent: 60, dueInDays: 30 }],
  });
  assert.equal(estimate.total, 106200);
  const ms = milestonesFromEstimate(estimate, new Date("2026-12-01T00:00:00Z"));
  assert.deepEqual(ms.map((m) => m.baseAmount), [36000, 54000]);
  assert.deepEqual(ms.map((m) => m.amount), [42480, 63720]);
  assert.equal(ms[0].amount + ms[1].amount, estimate.total);
  assert.equal(ms[1].dueDate.toISOString().slice(0, 10), "2026-12-31");
});

test("an estimate without milestones produces none", () => {
  assert.deepEqual(milestonesFromEstimate({ subtotal: 10, discount: 0, taxPercent: 18, milestones: [] }), []);
});

test("toMinor avoids float drift", () => {
  assert.equal(toMinor(2951.18), 295118);
  assert.equal(toMinor(0.1 + 0.2), 30);
});

test("only a sent invoice past its due date is overdue", () => {
  const past = new Date(Date.now() - 86400000);
  assert.equal(isOverdue({ status: "sent", dueDate: past }), true);
  assert.equal(isOverdue({ status: "paid", dueDate: past }), false);
  assert.equal(isOverdue({ status: "draft", dueDate: past }), false);
  assert.equal(isOverdue({ status: "sent", dueDate: new Date(Date.now() + 86400000) }), false);
});
