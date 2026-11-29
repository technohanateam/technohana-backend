// Creates CRM call leads for people who took a practice assessment (one lead per person).
// Safe to re-run: people already in the CRM (same email or phone) are matched, not duplicated.
//
//   node scripts/backfill-assessments-to-crm.js [--limit 1000] [--apply]
//
// Without --apply it only lists what it would create. Run against the test DB first.
import "dotenv/config";
import mongoose from "mongoose";
import { syncAssessments } from "../src/services/learnerLeadSync.js";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const limitArg = Number(args[args.indexOf("--limit") + 1]);
const limit = args.includes("--limit") && limitArg > 0 ? limitArg : undefined;

const run = async () => {
  await mongoose.connect(process.env.MONGO_DB);
  const t = await syncAssessments({ apply: APPLY, ...(limit && { limit }) });
  console.log(`${APPLY ? "" : "[dry-run] "}seen ${t.seen} · created ${t.created} · matched existing ${t.matched} · skipped ${t.skipped}`);
  await mongoose.disconnect();
};

run().catch((err) => { console.error("Backfill failed:", err.message); process.exit(1); });
