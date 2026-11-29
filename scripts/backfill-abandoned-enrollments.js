// Creates CRM call leads for users who started but did not finish enrolling.
// Safe to re-run: people already in the CRM (same email or phone) are matched, not duplicated.
// Paid and enrolled users are skipped.
//
//   node scripts/backfill-abandoned-enrollments.js [--limit 500] [--apply]
//
// Without --apply it only lists what it would create. Run against the test DB first.
import "dotenv/config";
import mongoose from "mongoose";
import { syncAbandonedEnrollments } from "../src/services/learnerLeadSync.js";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const limitArg = Number(args[args.indexOf("--limit") + 1]);
const limit = args.includes("--limit") && limitArg > 0 ? limitArg : undefined;

const run = async () => {
  await mongoose.connect(process.env.MONGO_DB);
  const t = await syncAbandonedEnrollments({ apply: APPLY, ...(limit && { limit }) });
  console.log(`${APPLY ? "" : "[dry-run] "}seen ${t.seen} · created ${t.created} · matched existing ${t.matched} · skipped ${t.skipped}`);
  await mongoose.disconnect();
};

run().catch((err) => { console.error("Backfill failed:", err.message); process.exit(1); });
