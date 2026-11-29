import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

const DAY = 86400000;
const NOW = new Date("2026-12-01T00:00:00Z");
let projects;
let existingKeys;
let created;
let mails;

mock.module("../../src/models/crm/crmProject.model.js", {
  defaultExport: { find: () => ({ select: () => ({ limit: () => ({ lean: async () => projects }) }) }) },
});
mock.module("../../src/models/crm/crmDeal.model.js", { defaultExport: {} });
mock.module("../../src/models/crm/crmTask.model.js", {
  defaultExport: {
    exists: async (q) => (existingKeys.has(q.sequenceKey) ? { _id: "t" } : null),
    create: async (t) => { created.push(t); existingKeys.add(t.sequenceKey); return t; },
  },
});
mock.module("../../src/services/crmSupportNotify.js", {
  namedExports: { queueMail: (label) => { mails.push(label); }, notifyRenewalDue: async () => {} },
});
mock.module("../../src/utils/crmQuery.js", { namedExports: { ownerFilter: () => ({}), dealOwnerFilter: async () => ({}) } });

const { createRenewalTasks, renewalState, daysUntil } = await import("../../src/services/crmRenewals.js");

const project = (id, endInDays, over = {}) => ({
  _id: id, name: `Project ${id}`, assignedTo: "owner1", currency: "INR",
  amc: { active: true, endDate: new Date(NOW.getTime() + endInDays * DAY), monthlyFee: 5000 }, ...over,
});

beforeEach(() => { projects = []; existingKeys = new Set(); created = []; mails = []; });

test("renewal state buckets", () => {
  assert.equal(renewalState(-1), "expired");
  assert.equal(renewalState(0), "due_soon");
  assert.equal(renewalState(30), "due_soon");
  assert.equal(renewalState(31), "upcoming");
  assert.equal(daysUntil(new Date(NOW.getTime() + 20 * DAY), NOW), 20);
});

test("an expiring AMC gets one internal task for its owner, due two weeks before it ends", async () => {
  projects = [project("p1", 30)];
  assert.equal(await createRenewalTasks(NOW), 1);
  const t = created[0];
  assert.equal(t.title, "Renew AMC: Project p1");
  assert.equal(t.assignedTo, "owner1");
  assert.equal(t.relatedToType, "project");
  assert.equal(t.sequenceKey, "amc-renewal:p1:2026-12-31");
  assert.equal(t.dueDate.toISOString().slice(0, 10), "2026-12-17");
  assert.equal(t.priority, "medium");
});

test("running again never duplicates, even if the earlier task was completed", async () => {
  projects = [project("p1", 30)];
  await createRenewalTasks(NOW);
  assert.equal(await createRenewalTasks(NOW), 0);
  assert.equal(created.length, 1);
});

test("a new end date after renewal gets a fresh task", async () => {
  projects = [project("p1", 30)];
  await createRenewalTasks(NOW);
  projects = [project("p1", 40)];
  assert.equal(await createRenewalTasks(NOW), 1);
  assert.equal(created.length, 2);
});

test("a lapsed AMC is chased as lapsed, high priority, due now", async () => {
  projects = [project("p2", -5)];
  await createRenewalTasks(NOW);
  assert.equal(created[0].title, "AMC lapsed: Project p2");
  assert.equal(created[0].priority, "high");
  assert.equal(created[0].dueDate.getTime(), NOW.getTime());
});

test("the owner is emailed once per new renewal task, and not again on a repeat run", async () => {
  projects = [project("p1", 30), project("p2", 10)];
  await createRenewalTasks(NOW);
  assert.equal(created.length, 2);
  assert.deepEqual(mails, ["renewal due", "renewal due"]);
  await createRenewalTasks(NOW);
  assert.equal(mails.length, 2);
});
