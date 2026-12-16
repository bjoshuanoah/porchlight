// PORCH-201: the member's jobs — the pure half of the jobs tab, cut over
// to the ONE jobs engine (modules/jobs). The same pure-module discipline
// the workspace half rides (agent-workspace.js): no socket, no DOM, no
// React import — node --test loads it without a loader. The jobs panel
// renders these projections anywhere it is fed.
//
// Rows are the server's own projection fields only (jobId, kind
// ("scheduled"|"event"), title, instructions, action, schedule, the
// engine's scheduleReadback, timezone, delivery, status, active,
// nextRunAt, lastRunAt, missedAt, consumedAt, createdAt, updatedAt) —
// nothing invented client-side, no client-side recomputation of the next
// run (the hub's scheduler is the ONE computation of record), and no
// client-side re-derivation of the plain-language readback (the engine's
// own scheduleReadback is the ONE readback of record; this module reads
// it back and falls to its own grammar copy only when the row carries
// none).

/** One job row as the surfaces render it. Rows without a renderable id
 * or title are dropped, never guessed into shape. */
export function jobRow(doc) {
  if (!doc || typeof doc.jobId !== "string" || !doc.jobId || typeof doc.title !== "string" || !doc.title) return null;
  if (doc.kind !== "scheduled" && doc.kind !== "event") return null;
  return {
    jobId: doc.jobId,
    kind: doc.kind,
    title: doc.title,
    instructions: typeof doc.instructions === "string" && doc.instructions ? doc.instructions : null,
    action: doc.action && typeof doc.action === "object" && !Array.isArray(doc.action) ? doc.action : null,
    schedule: doc.schedule && typeof doc.schedule === "object" && !Array.isArray(doc.schedule) ? doc.schedule : null,
    scheduleReadback: typeof doc.scheduleReadback === "string" && doc.scheduleReadback ? doc.scheduleReadback : null,
    timezone: typeof doc.timezone === "string" && doc.timezone ? doc.timezone : null,
    delivery: doc.delivery ?? null,
    status: typeof doc.status === "string" && doc.status ? doc.status : null,
    active: doc.active === true,
    nextRunAt: typeof doc.nextRunAt === "string" && doc.nextRunAt ? doc.nextRunAt : null,
    lastRunAt: typeof doc.lastRunAt === "string" && doc.lastRunAt ? doc.lastRunAt : null,
    missedAt: typeof doc.missedAt === "string" && doc.missedAt ? doc.missedAt : null,
    consumedAt: typeof doc.consumedAt === "string" && doc.consumedAt ? doc.consumedAt : null,
    createdAt: typeof doc.createdAt === "string" ? doc.createdAt : null,
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
  };
}

/** The list read (GET /jobs) as the panel's rows — the server's own order
 * (soonest next run first), nothing re-sorted here. The rows ride the
 * read's `jobs` envelope. */
export function jobsRowsFromRead(read) {
  const source = Array.isArray(read?.jobs) ? read.jobs : [];
  return source.map((doc) => jobRow(doc)).filter(Boolean);
}

/** Any empty shape renders the honest empty state (the never-silent law). */
export function jobsIsEmpty(rows) {
  return (Array.isArray(rows) ? rows : []).length === 0;
}

/** The schedule grammar the hub reads (the ONE grammar of record —
 * modules/jobs schedule.js parseScheduleSpec, mirrored here for the
 * member's edit validation): "every N minutes|hours|days|weeks",
 * "daily at HH:mm", "weekly at HH:mm on <days>", the ordinal rules
 * ("the fourth Sunday of each month at HH:mm", "monthly on the fourth
 * Sunday at HH:mm"), and the one-time "YYYY-MM-DDTHH:mm". */
export function parseScheduleCopy(schedule) {
  const raw = String(schedule ?? "").trim().toLowerCase();
  if (!raw) return null;
  const interval = /^every\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)$/.exec(raw);
  if (interval) {
    const count = Number(interval[1]);
    if (!(count >= 1) || count > 3650) return null;
    const unit = interval[2].toLowerCase();
    const word =
      unit.startsWith("minute") || unit === "mins" ? (count === 1 ? "minute" : "minutes")
      : unit.startsWith("hour") || unit === "hrs" ? (count === 1 ? "hour" : "hours")
      : unit.startsWith("day") ? (count === 1 ? "day" : "days")
      : (count === 1 ? "week" : "weeks");
    return `Every ${count} ${word}`;
  }
  const daily = /^daily\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (daily) {
    return `Daily at ${clockCopy(`${daily[1]}:${daily[2]}`)}`;
  }
  const weekly = /^weekly\s+at\s+([01]\d|2[0-3]):([0-5]\d)\s+on\s+([a-z, ]+)$/.exec(raw);
  if (weekly) {
    const days = rawDaysCopy(weekly[3]);
    return days ? `Weekly at ${clockCopy(`${weekly[1]}:${weekly[2]}`)} on ${days}` : null;
  }
  const ordinalA = /^the\s+(first|second|third|fourth|4th|last)\s+([a-z]+)\s+of\s+each\s+month\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (ordinalA) return ordinalCopyOf(ordinalA[1], ordinalA[2], ordinalA[3], ordinalA[4]);
  const ordinalB = /^monthly\s+on\s+the\s+(first|second|third|fourth|4th|last)\s+([a-z]+)\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (ordinalB) return ordinalCopyOf(ordinalB[1], ordinalB[2], ordinalB[3], ordinalB[4]);
  const absolute = /^(\d{4})-(\d{2})-(\d{2})t([01]\d|2[0-3]):([0-5]\d)/.exec(raw);
  if (absolute) {
    return `At ${clockCopy(`${absolute[4]}:${absolute[5]}`)} ${dateCopy(raw)}`;
  }
  return null;
}

/** The "when" caption line: the engine's own plain-language readback (the
 * ONE readback of record — its grammar copy reads back here only when the
 * row carries none) + the zone it rides + the state of record: "· Paused"
 * for a paused row, "· Missed" with the stored stamp for a marked one. */
export function whenCopy(row) {
  const specText = scheduleSpecText(row);
  const readback = typeof row?.scheduleReadback === "string" && row.scheduleReadback ? row.scheduleReadback : parseScheduleCopy(specText) ?? specText;
  const zone = row?.timezone ? ` (${row.timezone})` : "";
  const paused = row && (row.status === "paused" || row.active !== true) ? " · Paused" : "";
  const missed = typeof row?.missedAt === "string" && row.missedAt ? ` · Missed ${stampCopy(row.missedAt)}` : "";
  return `${readback}${zone}${paused}${missed}`;
}

/** The "next run" line: the stored nextRunAt rendered in the viewer's own
 * locale (the hub computed it in the job's zone; the stamp is the truth);
 * the engine's own readback when the stamp hasn't landed — never a
 * client-side recompute; the consumed fact plainly (a one-time job ran
 * its one run and never fires again); and nothing for a paused row — its
 * state reads on the caption line and the stored next run is stale by law
 * (resume recomputes from now). */
export function nextRunCopy(row, nowInput = null) {
  if (typeof row?.consumedAt === "string" && row.consumedAt) return `Ran once — ${stampCopy(row.consumedAt, nowInput)}`;
  if (row?.active !== true) return "";
  if (typeof row?.nextRunAt === "string" && row.nextRunAt && !Number.isNaN(new Date(row.nextRunAt).getTime())) return stampCopy(row.nextRunAt, nowInput);
  if (typeof row?.scheduleReadback === "string" && row.scheduleReadback) return row.scheduleReadback;
  return "—";
}

function stampCopy(nextRunAt, nowInput) {
  const stamp = new Date(nextRunAt);
  if (Number.isNaN(stamp.getTime())) return "—";
  const today = stamp.toDateString() === new Date(nowInput != null ? new Date(nowInput).getTime() : Date.now()).toDateString();
  const time = stamp.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return today ? `Today, ${time}` : stamp.toLocaleString(undefined, { month: "short", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** The plain-language schedule text of record (the editor's prefill and
 * the refusal's input): the row's stored spec — the string the hub parsed
 * (the structured spec's own label when the row carries that shape). */
export function scheduleSpecText(row) {
  const spec = row?.schedule?.spec;
  if (typeof spec === "string") return spec;
  return typeof spec?.label === "string" ? spec.label : "";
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

/** The hub's weekday aliases of record (module-jobs schedule.js parseScheduleSpec):
 * the short forms and the full names, including tue/tues/weds/thur/thurs. */
const DAY_INDEX = Object.freeze({ sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 });
/** The readback's own weekday words (module-jobs schedule.js WEEKDAY_FULL). */
const WEEKDAY_FULL = Object.freeze(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);
const ORDINAL_WORD = Object.freeze({ 1: "first", 2: "second", 3: "third", 4: "fourth" });
const ORDINAL_NUMBER = Object.freeze({ first: 1, second: 2, third: 3, fourth: 4, "4th": 4, last: null });

/** Day names from the schedule's grammar fragment ("fri, sat"), read back
 * in the hub's own readback order (deduplicated, calendar order) and the
 * engine's own weekday words — an unknown day reads back as nothing. Pure. */
function rawDaysCopy(fragment) {
  const indexes = String(fragment).trim().split(",").map((part) => DAY_INDEX[part.trim()] ?? null);
  if (!indexes.length || indexes.some((index) => index == null)) return null;
  return [...new Set(indexes)].sort((a, b) => a - b).map((index) => WEEKDAY_FULL[index]).join(", ");
}

/** The ordinal rule's readback (the engine's own phrasing: "The fourth
 * Sunday of each month at 11:00 PM") — an unknown weekday reads back as
 * nothing. Pure. */
function ordinalCopyOf(ordinal, weekday, hour, minute) {
  const index = DAY_INDEX[weekday];
  if (index == null) return null;
  const number = ORDINAL_NUMBER[ordinal];
  return `The ${number == null ? "last" : ORDINAL_WORD[number]} ${WEEKDAY_FULL[index]} of each month at ${clockCopy(`${hour}:${minute}`)}`;
}

/** The edit field's validation of record (the same surface the hub's
 * grammar reads): a non-empty display title (short, friendly — the
 * engine's own law, PORCH-201's E_JOB_BODY), non-empty instructions (what
 * your agent runs when it fires), and a schedule the hub reads — the check
 * reuses the pure schedule copy; a schedule that renders as nothing is not
 * a schedule. The title (line one) and the instructions (the editor's
 * contract) are separate fields by law — the title never carries
 * instruction text.
 * @returns {string | null} the refusal or null */
export function jobEditRefusal({ title, instructions, schedule } = {}) {
  if (typeof title !== "string" || !title.trim()) return "Every job carries its short, friendly display title (\u201CDrink water\u201D) — separate from the full agent instructions.";
  if (typeof instructions !== "string" || !instructions.trim()) return "A job carries what your agent runs when it fires — the text is required.";
  if (typeof schedule !== "string" || !parseScheduleCopy(schedule)) {
    return "That schedule is not one this hub reads — recurring jobs say “every 6 hours”, “daily at 09:30”, “weekly at 18:00 on fri”, or an ordinal rule (“the fourth Sunday of each month at 23:00” — also “monthly on the fourth Sunday at 23:00”); a one-time job carries “YYYY-MM-DDTHH:mm”.";
  }
  return null;
}

/**
 * One live jobs envelope applied to the panel's rows in place (PORCH-202
 * ac-3, the no-refresh law): the engine's lifecycle envelopes carry the
 * job's own projection — created and updated merge their job doc (a new
 * row appends; the row key stays the jobId), removed drops its job —
 * nothing is re-sorted or recomputed client-side. The run envelopes ride
 * no job projection; the wire half answers them with the list read (the
 * hub's ONE order of record). Unknown envelope shapes leave the rows
 * untouched — nothing is invented client-side. Pure.
 * @returns {Array} the rows after the envelope (a new array when it applied)
 */
export function jobsRowsAfterEnvelope(rows, envelope) {
  const list = Array.isArray(rows) ? rows : [];
  const type = typeof envelope?.type === "string" ? envelope.type : "";
  const merged = typeof envelope?.job === "object" && envelope.job !== null ? jobRow(envelope.job) : null;
  if (type === "jobs.job.removed") {
    const jobId = typeof envelope.jobId === "string" && envelope.jobId ? envelope.jobId : merged?.jobId;
    if (!jobId) return list;
    return list.filter((row) => row.jobId !== jobId);
  }
  if (!merged || !merged.jobId) return list;
  if (type !== "jobs.job.created" && type !== "jobs.job.updated") return list;
  const index = list.findIndex((row) => row.jobId === merged.jobId);
  if (index === -1) return [...list, merged];
  return [...list.slice(0, index), merged, ...list.slice(index + 1)];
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
