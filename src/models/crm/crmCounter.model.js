import mongoose from "mongoose";

const crmCounterSchema = new mongoose.Schema({
  _id: { type: String },
  seq: { type: Number, default: 0 },
});

const CRMCounter = mongoose.model("CRMCounter", crmCounterSchema);

// Atomic, gap-free per key (e.g. "invoice-2026"): concurrent callers can never receive the same number.
export async function nextSequence(key) {
  const doc = await CRMCounter.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { new: true, upsert: true });
  return doc.seq;
}

export default CRMCounter;
