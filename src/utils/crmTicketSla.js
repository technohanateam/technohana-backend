// Support SLA targets, in calendar hours (not business hours). A "priority" AMC tier gets half the time.
const HOURS = {
  urgent: { respond: 4, resolve: 24 },
  high: { respond: 8, resolve: 48 },
  normal: { respond: 24, resolve: 120 },
  low: { respond: 48, resolve: 240 },
};
const HOUR_MS = 3600 * 1000;

export function slaTargets(priority, tier = "standard", from = new Date()) {
  const h = HOURS[priority] || HOURS.normal;
  const factor = tier === "priority" ? 0.5 : 1;
  return {
    dueFirstResponseAt: new Date(from.getTime() + h.respond * factor * HOUR_MS),
    dueResolutionAt: new Date(from.getTime() + h.resolve * factor * HOUR_MS),
  };
}

const CLOSED = ["resolved", "closed"];

// "met" once done in time, "late" once done after the target, "pending" while open and in time, "breached" when open and overdue.
export function slaState(ticket, now = new Date()) {
  const judge = (due, doneAt) => {
    if (!due) return null;
    if (doneAt) return new Date(doneAt) <= new Date(due) ? "met" : "late";
    return now > new Date(due) && !CLOSED.includes(ticket.status) ? "breached" : "pending";
  };
  return {
    response: judge(ticket.dueFirstResponseAt, ticket.firstResponseAt),
    resolution: judge(ticket.dueResolutionAt, ticket.resolvedAt),
  };
}
