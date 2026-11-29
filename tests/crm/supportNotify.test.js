import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

let user;
let ticket;
let project;
let sent;
let sendBehaviour;
let staleTickets;
let claims;
let findFilters;

mock.module("../../src/models/crmUser.model.js", {
  defaultExport: { findOne: () => ({ select: () => ({ lean: async () => user }) }) },
});
mock.module("../../src/models/crm/crmTicket.model.js", {
  namedExports: { ACTIVE_TICKET_STATUSES: ["open", "in_progress", "waiting_client"] },
  defaultExport: {
    findById: () => ({ lean: async () => ticket }),
    find: (filter) => { findFilters.push(filter); return { select: () => ({ limit: () => ({ lean: async () => staleTickets }) }) }; },
    updateOne: async () => ({ modifiedCount: claims.shift() ?? 0 }),
  },
});
mock.module("../../src/models/crm/crmProject.model.js", {
  defaultExport: { findById: () => ({ populate: () => ({ populate: () => ({ lean: async () => project }) }) }) },
});
mock.module("../../src/config/emailService.js", {
  namedExports: {
    fromAddresses: { support: "Support <support@x.test>" },
    sendEmail: async (m) => { if (sendBehaviour === "throw") throw new Error("boom"); sent.push(m); return sendBehaviour === "reject" ? { error: { message: "no" } } : { data: { id: "1" } }; },
  },
});
mock.module("../../src/utils/emailTemplate.js", {
  namedExports: { escapeHtml: (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])) },
});
mock.module("../../src/services/crmReminders.js", {
  namedExports: { shell: (title, body, { href, cta } = {}) => `<h1>${title}</h1>${body}<a href="${href}">${cta}</a>` },
});

const { notifyTicketOpened, notifyClientReply, notifyStaffReply, notifyTicketResolved, runSlaAlerts, notifyRenewalDue } =
  await import("../../src/services/crmSupportNotify.js");

beforeEach(() => {
  process.env.CRM_FRONTEND_URL = "https://crm.test";
  delete process.env.CRM_SUPPORT_EMAILS;
  user = { name: "Rep", email: "rep@staff.test", notifyPrefs: { email: true } };
  ticket = {
    _id: "t1", number: "TKT-2026-0001", subject: "Checkout <b>broken</b>\nBcc: evil@x.test", priority: "high", source: "portal",
    assignedTo: "u1", project: "p1", requester: { name: "Asha", email: "asha@client.test" }, dueFirstResponseAt: new Date("2026-12-01T10:00:00Z"),
  };
  project = { _id: "p1", name: "Client site", portalToken: "tok123456789", contact: { email: "asha@client.test" }, lead: null };
  sent = []; sendBehaviour = "ok"; staleTickets = []; claims = []; findFilters = [];
});

test("a portal ticket emails the owner and sends the client a fixed-wording confirmation", async () => {
  await notifyTicketOpened("t1");
  assert.equal(sent.length, 2);
  const [staff, client] = sent;
  assert.equal(staff.to, "rep@staff.test");
  assert.match(staff.subject, /TKT-2026-0001/);
  assert.ok(!staff.subject.includes("\n"), "no newline survives into the subject (header injection)");
  assert.ok(!staff.html.includes("<b>broken"), "ticket text is escaped");
  assert.match(staff.html, /&lt;b&gt;broken/);
  assert.equal(client.to, "asha@client.test");
  assert.match(client.html, /TKT-2026-0001/);
  assert.match(client.html, /https:\/\/crm\.test\/portal\/tok123456789/);
  assert.ok(!/broken/i.test(client.html), "the client email never echoes what was typed into the portal");
});

test("tickets raised by staff do not email anyone", async () => {
  ticket.source = "internal";
  await notifyTicketOpened("t1");
  assert.equal(sent.length, 0);
});

test("a rep who switched email off, or an inactive rep, gets no staff mail but the client is still confirmed", async () => {
  user = { ...user, notifyPrefs: { email: false } };
  await notifyTicketOpened("t1");
  assert.deepEqual(sent.map((m) => m.to), ["asha@client.test"]);
  sent = []; user = null;
  await notifyTicketOpened("t1");
  assert.deepEqual(sent.map((m) => m.to), ["asha@client.test"]);
});

test("a client reply goes to the owner with an escaped excerpt", async () => {
  await notifyClientReply("t1", "still failing <script>x</script>");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "rep@staff.test");
  assert.match(sent[0].html, /still failing &lt;script&gt;/);
  assert.ok(!sent[0].html.includes("<script>"));
});

test("a staff reply includes its text only for an address on file", async () => {
  await notifyStaffReply("t1", "We rotated the gateway key.");
  assert.match(sent[0].html, /We rotated the gateway key/);
  sent = [];
  ticket.requester.email = "stranger@elsewhere.test";
  await notifyStaffReply("t1", "Internal-ish detail about the account.");
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].html.includes("Internal-ish detail"), "unverified addresses never receive reply text");
  assert.match(sent[0].html, /Open your portal/);
});

test("resolved notice goes to the requester without any ticket text", async () => {
  await notifyTicketResolved("t1");
  assert.equal(sent[0].to, "asha@client.test");
  assert.match(sent[0].subject, /resolved/);
  assert.ok(!/broken/i.test(sent[0].html));
});

test("the kill switch stops every email", async () => {
  process.env.CRM_SUPPORT_EMAILS = "off";
  await notifyTicketOpened("t1");
  await notifyStaffReply("t1", "x");
  await notifyRenewalDue({ name: "P", assignedTo: "u1", currency: "INR", amc: { endDate: "2026-12-31", monthlyFee: 5 } }, 10);
  assert.equal(sent.length, 0);
});

test("a failing or rejecting mail provider never throws into the caller", async () => {
  sendBehaviour = "throw";
  await assert.doesNotReject(notifyTicketOpened("t1"));
  sendBehaviour = "reject";
  await assert.doesNotReject(notifyTicketOpened("t1"));
});

test("SLA alerts: one email per newly missed target, never repeated, and only for targets missed in the last day", async () => {
  const now = new Date("2026-12-02T00:00:00Z");
  staleTickets = [{ _id: "t1" }, { _id: "t2" }];
  claims = [1, 0, 0, 0]; // t1 claimed by us; t2 already claimed by another run; resolution pass claims nothing
  const n = await runSlaAlerts(now);
  assert.equal(n, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /SLA missed/);
  const response = findFilters[0];
  assert.ok(response.dueFirstResponseAt.$gte instanceof Date && now - response.dueFirstResponseAt.$gte === 24 * 3600 * 1000);
  assert.equal(response["slaAlerts.response"], null);
});

test("renewal reminder tells the owner the contract and date", async () => {
  await notifyRenewalDue({ name: "Client site", assignedTo: "u1", currency: "INR", amc: { endDate: "2026-12-31T00:00:00Z", monthlyFee: 5000 } }, 30);
  assert.equal(sent[0].to, "rep@staff.test");
  assert.match(sent[0].subject, /due in 30 days/);
  assert.match(sent[0].html, /2026-12-31/);
  sent = [];
  await notifyRenewalDue({ name: "Old site", assignedTo: "u1", currency: "INR", amc: { endDate: "2026-11-01T00:00:00Z", monthlyFee: 100 } }, -10);
  assert.match(sent[0].subject, /lapsed/);
});
