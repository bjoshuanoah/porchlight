// PORCH-194: the member's scheduled jobs — the pure half of the jobs tab.
// The same pure-module discipline the workspace half rides (agent-workspace.js):
// no socket, no DOM, no React import — node --test loads it without a
// loader. The jobs panel renders these projections anywhere it is fed.
//
// Rows are the server's own projection fields only (jobId, kind, prompt,
// schedule, timezone, active, nextRunAt, lastRunAt, missedAt, createdAt,
// updatedAt) — nothing invented client-side, no client-side recomputation
// of the next run (the hub's scheduler is the ONE computation of record).

/** One job row as the surfaces render it. Rows without a renderable id or
 * prompt are dropped, never guessed into shape. */
export function jobRow(doc) {
  if (!doc || typeof doc.jobId !== "string" || !doc.jobId || typeof doc.prompt !== "string" || !doc.prompt) return null;
  if (doc.kind !== "reminder" && doc.kind !== "recurring") return null;
  return {
    jobId: doc.jobId,
    kind: doc.kind,
    prompt: doc.prompt,
    schedule: typeof doc.schedule === "string" ? doc.schedule : "",
    timezone: typeof doc.timezone === "string" && doc.timezone ? doc.timezone : null,
    active: doc.active === true,
    nextRunAt: typeof doc.nextRunAt === "string" && doc.nextRunAt ? doc.nextRunAt : null,
    lastRunAt: typeof doc.lastRunAt === "string" && doc.lastRunAt ? doc.lastRunAt : null,
    missedAt: typeof doc.missedAt === "string" && doc.missedAt ? doc.missedAt : null,
    createdAt: typeof doc.createdAt === "string" ? doc.createdAt : null,
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
  };
}

/** The list read (GET /agent/me/jobs) as the panel's rows — the server's
 * own order (soonest next run first), nothing re-sorted here. */
export function jobsRowsFromRead(read) {
  const source = Array.isArray(read?.jobs) ? read.jobs : [];
  return source.map((doc) => jobRow(doc)).filter(Boolean);
}

/** Any empty shape renders the honest empty state (the never-silent law). */
export function jobsIsEmpty(rows) {
  return (Array.isArray(rows) ? rows : []).length === 0;
}

/** The "what" line: the job's kind word. */
export function kindCopy(kind) {
  return kind === "reminder" ? "Reminder" : "Recurring";
}

/** The schedule grammar the hub reads (the same one the pure tests pin). */
export function parseScheduleCopy(schedule) {
  const raw = String(schedule ?? "").trim();
  const interval = /^every\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)$/i.exec(raw);
  if (interval) {
    const unit = interval[2].toLowerCase();
    const word =
      unit.startsWith("minute") || unit === "mins" ? (Number(interval[1]) === 1 ? "minute" : "minutes")
      : unit.startsWith("hour") || unit === "hrs" ? (Number(interval[1]) === 1 ? "hour" : "hours")
      : unit.startsWith("day") ? (Number(interval[1]) === 1 ? "day" : "days")
      : (Number(interval[1]) === 1 ? "week" : "weeks");
    return `Every ${interval[1]} ${word}`;
  }
  const daily = /^daily\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/i.exec(raw);
  if (daily) {
    return `Daily at ${clockCopy(`${daily[1]}:${daily[2]}`)}`;
  }
  const weekly = /^weekly\s+at\s+([01]\d|2[0-3]):([0-5]\d)\s+on\s+([a-z, ]+)$/i.exec(raw);
  if (weekly) {
    const days = rawDaysCopy(weekly[3]);
    return days ? `Weekly at ${clockCopy(`${weekly[1]}:${weekly[2]}`)} on ${days}` : null;
  }
  const absolute = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)/.exec(raw);
  if (absolute) {
    return `At ${clockCopy(`${absolute[4]}:${absolute[5]}`)} ${dateCopy(raw)}`;
  }
  return null;
}

/** The "when" line: the schedule in plain language + the zone it rides.
 * The server's own fields only — the hub's grammar read back, never a
 * hub-independent re-parse of the time. */
export function whenCopy(row) {
  const schedule = parseScheduleCopy(row?.schedule);
  if (!schedule) return row?.schedule ?? "";
  const zone = row?.timezone ? ` (${row.timezone})` : "";
  return `${schedule}${zone}`;
}

/** The "next run" line: the stored nextRunAt rendered in the viewer's own
 * locale (the hub computed it in the job's zone; the stamp is the truth),
 * "Paused" for a paused row, "Missed" for a consumed-and-marked one. */
export function nextRunCopy(row, nowInput = null) {
  if (row?.missedAt && row?.active !== true) return "Missed — it never fired";
  if (row?.active !== true) return "Paused";
  if (row?.missedAt) return "One skipped — " + (typeof row?.nextRunAt === "string" && row.nextRunAt && !Number.isNaN(new Date(row.nextRunAt).getTime()) ? stampCopy(row.nextRunAt, nowInput) : "upcoming none");
  if (typeof row?.nextRunAt !== "string" || !row.nextRunAt) return "—";
  return stampCopy(row.nextRunAt, nowInput);
}

function stampCopy(nextRunAt, nowInput) {
  const stamp = new Date(nextRunAt);
  if (Number.isNaN(stamp.getTime())) return "—";
  const today = stamp.toDateString() === new Date(nowInput != null ? new Date(nowInput).getTime() : Date.now()).toDateString();
  const time = stamp.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return today ? `Today, ${time}` : stamp.toLocaleString(undefined, { month: "short", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** The 24h clock read back in the member's own locale. Pure. */
export function clockCopy(hhmm) {
  const [hour, minute] = String(hhmm).split(":").map(Number);
  if (!(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59)) return String(hhmm);
  const stamp = new Date(2000, 0, 1, hour, minute);
  return stamp.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** The reminder datetime's date part in the member's own locale. Pure. */
export function dateCopy(iso) {
  const stamp = new Date(iso);
  if (Number.isNaN(stamp.getTime())) return "";
  return stamp.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Day names from the schedule's grammar fragment ("fri, sat"). Pure. */
function rawDaysCopy(fragment) {
  const names = { sun: "Sun", mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat" };
  const parts = String(fragment).trim().split(",").map((part) => names[part.trim()] ?? null);
  if (!parts.length || parts.some((part) => part == null)) return null;
  return parts.join(", ");
}

/** The edit field's validation of record (the same surface the hub's
 * grammar reads): a non-empty prompt and a schedule the hub reads back —
 * the check reuses the pure schedule copy; a schedule that renders as
 * nothing is not a schedule. @returns {string | null} the refusal or null */
export function jobEditRefusal({ prompt, schedule } = {}) {
  if (typeof prompt !== "string" || !prompt.trim()) return "A job carries what your agent runs when it fires — the text is required.";
  if (typeof schedule !== "string" || !parseScheduleCopy(schedule)) {
    return "That schedule is not one this hub reads — recurring jobs say “every 6 hours”, “daily at 09:30”, or “weekly at 18:00 on fri”; a reminder carries “YYYY-MM-DDTHH:mm”.";
  }
  return null;
}

/** The browser timezone of record (the jobs family's creation seam): the
 * device's own Intl resolution, sent with every message the client sends
 * — never a hub guess. */
export function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}
