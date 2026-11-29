// Creates CRM call leads for old enquiries and masterclass registrations that never got a CRM lead.
// Safe to re-run: people already in the CRM (same email or phone) are linked, not duplicated.
// Individual-learner enquiries only unless --all is passed.
//
//   node scripts/backfill-enquiries-to-crm.js [--limit 1000] [--all] [--apply]
//
// Without --apply it only lists what it would create. Run against the test DB first.
import "dotenv/config";
import mongoose from "mongoose";
import { syncOldEnquiries } from "../src/services/learnerLeadSync.js";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const limitArg = Number(args[args.indexOf("--limit") + 1]);
const limit = args.includes("--limit") && limitArg > 0 ? limitArg : undefined;

const run = async () => {
  await mongoose.connect(process.env.MONGO_DB);
  const t = await syncOldEnquiries({ apply: APPLY, individualOnly: !args.includes("--all"), ...(limit && { limit }) });
  console.log(`${APPLY ? "" : "[dry-run] "}seen ${t.seen} · created ${t.created} · linked existing ${t.matched} · skipped ${t.skipped}`);
  await mongoose.disconnect();
};

run().catch((err) => { console.error("Backfill failed:", err.message); process.exit(1); });
