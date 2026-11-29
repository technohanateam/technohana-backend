const round2 = (n) => Math.round(n * 100) / 100;
const num = (v, { min = 0, max = Infinity } = {}) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
};

// Normalises line items and computes totals server-side. Returns { lineItems, subtotal, taxPercent, tax, total } or { error }.
export function priceInvoice({ lineItems, taxPercent = 18 }) {
  const raw = Array.isArray(lineItems) ? lineItems : [];
  if (raw.length === 0) return { error: "Add at least one line item" };
  if (raw.length > 40) return { error: "An invoice can have at most 40 line items" };
  const items = [];
  for (const it of raw) {
    const description = typeof it?.description === "string" ? it.description.trim().slice(0, 500) : "";
    if (!description) return { error: "Every line item needs a description" };
    const quantity = num(it.quantity ?? 1, { max: 100000 });
    const rate = num(it.rate, { max: 1e9 });
    items.push({ description, quantity, rate, amount: round2(quantity * rate) });
  }
  const pct = num(taxPercent, { max: 100 });
  const subtotal = round2(items.reduce((a, i) => a + i.amount, 0));
  if (subtotal <= 0) return { error: "Invoice total must be more than zero" };
  const tax = round2(subtotal * pct / 100);
  return { lineItems: items, subtotal, taxPercent: pct, tax, total: round2(subtotal + tax) };
}

// Splits an accepted estimate into project milestones. Each carries its pre-tax base and tax rate so the
// invoice raised later never has to re-read (or trust) the estimate. Returns [] when there are no milestones.
export function milestonesFromEstimate(estimate, startDate = new Date()) {
  if (!estimate?.milestones?.length) return [];
  const base = round2((estimate.subtotal || 0) - (estimate.discount || 0));
  const taxPercent = estimate.taxPercent || 0;
  return estimate.milestones.map((m) => {
    const baseAmount = round2(base * (m.percent || 0) / 100);
    return {
      title: m.title,
      percent: m.percent || 0,
      baseAmount,
      taxPercent,
      amount: round2(baseAmount + baseAmount * taxPercent / 100),
      ...(m.dueInDays != null ? { dueDate: new Date(startDate.getTime() + m.dueInDays * 86400000) } : {}),
    };
  });
}

export const toMinor = (major) => Math.round(Number(major) * 100);

// Derived state: a sent invoice past its due date is shown as overdue.
export const isOverdue = (inv, now = new Date()) => inv.status === "sent" && !!inv.dueDate && new Date(inv.dueDate) < now;
