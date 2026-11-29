// Sets doNotContact on every CRM lead tagged "do-not-contact", so the call queue and sends honour the flag.
//
//   node scripts/backfill-do-not-contact.js [--apply]
import "dotenv/config";
import mongoose from "mongoose";
import CRMLead from "../src/models/crm/crmLead.model.js";
import CRMTag from "../src/models/crm/crmTag.model.js";
import { DO_NOT_CONTACT_TAG } from "../src/services/emailSuppression.js";

const APPLY = process.argv.includes("--apply");

const run = async () => {
  await mongoose.connect(process.env.MONGO_DB);
  const tag = await CRMTag.findOne({ name: DO_NOT_CONTACT_TAG }).select("_id").lean();
  const filter = tag ? { tags: tag._id, doNotContact: { $ne: true } } : null;
  const count = filter ? await CRMLead.countDocuments(filter) : 0;
  if (APPLY && filter) await CRMLead.updateMany(filter, { $set: { doNotContact: true } });
  console.log(`${APPLY ? "" : "[dry-run] "}${count} lead(s) ${APPLY ? "flagged" : "would be flagged"} doNotContact`);
  await mongoose.disconnect();
};

run().catch((err) => { console.error("Backfill failed:", err.message); process.exit(1); });
