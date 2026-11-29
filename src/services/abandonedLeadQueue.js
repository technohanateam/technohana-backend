import Bull from "bull";
import { redisConfig } from "../config/redis.js";
import { syncAbandonedEnrollments } from "./learnerLeadSync.js";

export const abandonedLeadQueue = new Bull("abandoned-enrollment-leads", { redis: redisConfig, settings: { maxStalledCount: 2, lockDuration: 5 * 60 * 1000 } });

abandonedLeadQueue.process(() => syncAbandonedEnrollments({ apply: true }));

abandonedLeadQueue.on("completed", (job, r) => console.log(`[abandoned-leads] job ${job.id}: created ${r?.created ?? 0}, matched ${r?.matched ?? 0}`));
abandonedLeadQueue.on("failed", (job, err) => console.error(`[abandoned-leads] job ${job.id} failed:`, err.message));
abandonedLeadQueue.on("error", (err) => console.error("[abandoned-leads] connection error:", err.message));

// Hourly. Bull dedupes repeatables by cron+data, so calling this on every boot is safe.
export async function scheduleAbandonedLeadRepeatable() {
  await abandonedLeadQueue.add({}, { repeat: { cron: "15 * * * *", tz: "Asia/Kolkata" }, attempts: 1 });
}
