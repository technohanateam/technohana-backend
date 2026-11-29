// Posts approved, due X posts for @technohana from the local post file. Run every 5 minutes by Windows Task Scheduler:
//   node --env-file=.env scripts/x-runner.mjs            (add --dry to print what would post and change nothing)
// Reads ../technohana-frontend-master/generated: x-social-factory-payloads-dec2026.json (posts), x-card-map.json (cards),
// x-approved.json (ids approved on the schedule page). Writes x-runner-state.json so nothing is ever posted twice.
import { readFile, writeFile } from "fs/promises";
import { existsSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { publishXPost } from "../src/services/xPublish.js";

const gen = process.env.X_RUNNER_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../technohana-frontend-master/generated");
const dry = process.argv.includes("--dry");
const nowArg = process.argv.find((a) => a.startsWith("--now="));
const now = nowArg ? new Date(nowArg.slice(6)) : new Date();
const MAX_LATE_MS = 6 * 60 * 60 * 1000;
const statePath = path.join(gen, "x-runner-state.json");

const readJson = async (f, fallback) => (existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : fallback);
const log = (...a) => console.log(new Date().toISOString(), ...a);

const payload = await readJson(path.join(gen, "x-social-factory-payloads-dec2026.json"), null);
if (!payload) { log("posts file not found in", gen); process.exit(1); }
const cards = await readJson(path.join(gen, "x-card-map.json"), {});
const approved = new Set(await readJson(path.join(gen, "x-approved.json"), []));
const state = await readJson(statePath, {});
const save = () => (dry ? null : writeFile(statePath, JSON.stringify(state, null, 2)));

const due = payload.posts
  .map((p) => ({ ...p, id: "p" + String(p.n).padStart(2, "0"), at: new Date(p.scheduleIST.replace(" ", "T") + ":00+05:30") }))
  .filter((p) => p.at <= now && !state[p.id]);

let posted = 0;
for (const p of due.sort((a, b) => a.at - b.at)) {
  if (!approved.has(p.id)) continue;
  if (now - p.at > MAX_LATE_MS) {
    state[p.id] = { status: "missed", at: now.toISOString(), reason: "more than 6 hours late" };
    log("missed (too late)", p.id, p.scheduleIST); await save(); continue;
  }
  const card = cards[p.id] && path.join(gen, cards[p.id]);
  if (!card || !existsSync(card)) { log("card missing, not posting", p.id); continue; }
  if (dry) { log("DRY would post", p.id, p.scheduleIST, "card", cards[p.id]); continue; }
  state[p.id] = { status: "attempting", at: now.toISOString() }; await save();
  try {
    const id = await publishXPost({ caption: p.paste.caption, cta: p.paste.cta, hashtags: [], imageFiles: [card] });
    state[p.id] = { status: "posted", tweetId: id, at: new Date().toISOString() };
    log("posted", p.id, id); posted++;
  } catch (e) {
    state[p.id] = { status: "failed", error: e.message, at: new Date().toISOString() };
    log("FAILED", p.id, e.message);
  }
  await save();
}
const stuck = Object.entries(state).filter(([, v]) => v.status === "attempting").map(([k]) => k);
if (stuck.length) log("CHECK MANUALLY on x.com, an earlier run stopped mid-post:", stuck.join(", "));
log(`done: ${posted} posted, ${due.filter((p) => approved.has(p.id)).length} approved due, ${approved.size} approved in total${dry ? " (dry run)" : ""}`);
