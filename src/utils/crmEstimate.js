const round2 = (n) => Math.round(n * 100) / 100;
const num = (v, { min = 0, max = Infinity } = {}) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
};

const lineAmount = (pricingModel, quantity, rate) =>
  round2(pricingModel === "fixed" ? rate : quantity * rate);

// Validates and prices an estimate. Totals are always recomputed here, never trusted from the client.
// Returns { estimate } or { error }.
export function buildEstimate(input) {
  if (!input || typeof input !== "object") return { error: "Estimate is required" };
  const rawItems = Array.isArray(input.lineItems) ? input.lineItems : [];
  if (rawItems.length === 0) return { error: "Add at least one line item" };
  if (rawItems.length > 40) return { error: "An estimate can have at most 40 line items" };

  const lineItems = [];
  for (const it of rawItems) {
    const name = typeof it?.name === "string" ? it.name.trim().slice(0, 200) : "";
    if (!name) return { error: "Every line item needs a name" };
    const pricingModel = ["fixed", "time_and_materials", "retainer"].includes(it.pricingModel) ? it.pricingModel : "fixed";
    const quantity = num(it.quantity, { max: 100000 });
    const rate = num(it.rate, { max: 1e9 });
    lineItems.push({
      ...(/^[a-f\d]{24}$/i.test(String(it.service)) ? { service: it.service } : {}),
      name,
      description: typeof it.description === "string" ? it.description.trim().slice(0, 1000) : "",
      pricingModel, quantity, rate,
      amount: lineAmount(pricingModel, quantity, rate),
    });
  }

  const discountPercent = num(input.discountPercent, { max: 100 });
  const taxPercent = num(input.taxPercent ?? 18, { max: 100 });
  const subtotal = round2(lineItems.reduce((a, l) => a + l.amount, 0));
  const discount = round2(subtotal * discountPercent / 100);
  const tax = round2((subtotal - discount) * taxPercent / 100);
  const total = round2(subtotal - discount + tax);

  const rawMilestones = Array.isArray(input.milestones) ? input.milestones : [];
  if (rawMilestones.length > 20) return { error: "At most 20 milestones" };
  const milestones = rawMilestones.map((m) => {
    const percent = num(m?.percent, { max: 100 });
    return {
      title: typeof m?.title === "string" ? m.title.trim().slice(0, 200) : "",
      percent,
      amount: round2(total * percent / 100),
      ...(m?.dueInDays !== undefined && m.dueInDays !== "" ? { dueInDays: num(m.dueInDays, { max: 3650 }) } : {}),
    };
  });
  if (milestones.some((m) => !m.title)) return { error: "Every milestone needs a title" };
  if (milestones.length && Math.abs(milestones.reduce((a, m) => a + m.percent, 0) - 100) > 0.01) {
    return { error: "Milestone percentages must add up to 100%" };
  }

  const validUntil = input.validUntil ? new Date(input.validUntil) : undefined;
  if (validUntil && Number.isNaN(validUntil.getTime())) return { error: "Invalid valid-until date" };

  // Editing always yields a draft; status moves only through the explicit send/accept actions.
  return {
    estimate: {
      lineItems, milestones, discountPercent, taxPercent, subtotal, discount, tax, total,
      validUntil,
      assumptions: typeof input.assumptions === "string" ? input.assumptions.trim().slice(0, 4000) : "",
      status: "draft",
    },
  };
}
