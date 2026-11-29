import { test } from "node:test";
import assert from "node:assert/strict";
import { slaTargets, slaState } from "../../src/utils/crmTicketSla.js";

const H = 3600 * 1000;
const T0 = new Date("2026-12-01T10:00:00Z");

test("standard tier targets by priority, in calendar hours", () => {
  const n = slaTargets("normal", "standard", T0);
  assert.equal(n.dueFirstResponseAt - T0, 24 * H);
  assert.equal(n.dueResolutionAt - T0, 120 * H);
  const u = slaTargets("urgent", "standard", T0);
  assert.equal(u.dueFirstResponseAt - T0, 4 * H);
  assert.equal(u.dueResolutionAt - T0, 24 * H);
});

test("the priority AMC tier halves every target, and unknown input falls back to normal", () => {
  assert.equal(slaTargets("high", "priority", T0).dueFirstResponseAt - T0, 4 * H);
  assert.equal(slaTargets("whatever", "standard", T0).dueFirstResponseAt - T0, 24 * H);
});

test("SLA state: pending, breached, met, late", () => {
  const base = { status: "open", dueFirstResponseAt: new Date(T0.getTime() + 4 * H), dueResolutionAt: new Date(T0.getTime() + 24 * H) };
  assert.deepEqual(slaState(base, new Date(T0.getTime() + 1 * H)), { response: "pending", resolution: "pending" });
  assert.deepEqual(slaState(base, new Date(T0.getTime() + 5 * H)), { response: "breached", resolution: "pending" });
  const answered = { ...base, firstResponseAt: new Date(T0.getTime() + 2 * H) };
  assert.equal(slaState(answered, new Date(T0.getTime() + 30 * H)).response, "met");
  const lateAnswer = { ...base, firstResponseAt: new Date(T0.getTime() + 9 * H) };
  assert.equal(slaState(lateAnswer, new Date(T0.getTime() + 10 * H)).response, "late");
  const done = { ...answered, status: "resolved", resolvedAt: new Date(T0.getTime() + 20 * H) };
  assert.equal(slaState(done, new Date(T0.getTime() + 90 * H)).resolution, "met");
});

test("a closed ticket is never shown as breached just because time passed", () => {
  const closed = { status: "closed", dueFirstResponseAt: new Date(T0.getTime() + 4 * H), dueResolutionAt: new Date(T0.getTime() + 24 * H) };
  assert.deepEqual(slaState(closed, new Date(T0.getTime() + 500 * H)), { response: "pending", resolution: "pending" });
});
