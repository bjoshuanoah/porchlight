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
import { scheduleSpecOfCopy, scheduleCopyOfSpec } from "./jobs-schedule.js";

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

/** The member's typed schedule copy, read back in display phrasing — the
 * resolution rides jobs-schedule.js scheduleSpecOfCopy (the ONE copy⇄spec
 * seam of record; the storage is always the structured spec) and this
 * renders the engine's own readback phrasing client-side only for
 * captions. A copy outside the grammar reads back as nothing. */
export function parseScheduleCopy(schedule) {
  return displayCopyOfSpec(scheduleSpecOfCopy(schedule));
}

/** The spec's own display copy (the engine's readback phrasing, mirrored
 * for captions only): "Every 6 hours", "Daily at 3:00 PM", "Weekly at
 * 6:00 PM on Friday", "The fourth Sunday of each month at 11:00 PM", the
 * one-time "At 1:30 PM Dec 20, 2026". A spec the record cannot print
 * reads back as nothing. */
function displayCopyOfSpec(spec) {
  if (!spec || typeof spec !== "object") return null;
  const time = typeof spec.time === "string" ? spec.time : "";
  if (spec.class === "once") {
    return typeof spec.at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(spec.at)
      ? `At ${clockCopy(spec.at.slice(11))} ${dateCopy(spec.at)}`
      : null;
  }
  if (spec.class === "interval") {
    const hours = Number(spec.hours);
    if (!(hours > 0)) return null;
    if (Number.isInteger(hours) && hours > 24 && hours % 24 === 0) return `Every ${hours / 24} days`;
    if (Number.isInteger(hours)) return `Every ${hours} hours`;
    return Number.isInteger(hours * 60) ? `Every ${hours * 60} minutes` : null;
  }
  if (spec.class === "daily") return time ? `Daily at ${clockCopy(time)}` : null;
  if (spec.class === "weekly") {
    return time && Number.isInteger(spec.weekday) ? `Weekly at ${clockCopy(time)} on ${WEEKDAY_FULL[spec.weekday]}` : null;
  }
  if (spec.class === "monthly-ordinal") {
    return time && Number.isInteger(spec.weekday) && typeof spec.ordinal === "string"
      ? `The ${spec.ordinal === "last" ? "last" : spec.ordinal} ${WEEKDAY_FULL[spec.weekday]} of each month at ${clockCopy(time)}`
      : null;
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

/** The typed schedule copy of record (the interim free-text editor's
 * prefill and the refusal's input): the stored spec printed back through
 * the ONE copy⇄spec seam (jobs-schedule.js scheduleCopyOfSpec) — a row
 * already carrying a typed string rides it through verbatim. */
export function scheduleSpecText(row) {
  const spec = row?.schedule?.spec;
  if (typeof spec === "string") return spec;
  return scheduleCopyOfSpec(spec);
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

/** The readback's own weekday words (modules/jobs schedule.js WEEKDAY_FULL). */
const WEEKDAY_FULL = Object.freeze(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);

/** The edit field's validation of record (the same surface the hub reads):
 * a non-empty display title (short, friendly — the engine's own law,
 * PORCH-201's E_JOB_BODY), non-empty instructions (what your agent runs
 * when it fires), and a structured schedule draft with its kind and class
 * picked (the Schedule section's controls — the engine validates every
 * field authoritatively and its refusals land at the field through the
 * pre-save preview). The two delivery switches hold the engine's own
 * explicit-recipient and explicit-destination law client-side. The title
 * (line one) and the instructions (the editor's contract) are separate
 * fields by law — the title never carries instruction text.
 * @returns {string | null} the refusal or null */
export function jobEditRefusal({ title, instructions, schedule, delivery } = {}) {
	if (typeof title !== "string" || !title.trim()) return "Every job carries its short, friendly display title (\u201CDrink water\u201D) — separate from the full agent instructions.";
	if (typeof instructions !== "string" || !instructions.trim()) return "A job carries what your agent runs when it fires — the text is required.";
	if (!schedule || typeof schedule !== "object" || !schedule.kind) {
		return "Pick one — One time, or Recurring with its rule (Every N hours, Daily, Weekly, or Monthly).";
	}
	if (schedule.kind === "recurring" && !schedule.class) {
		return "Choose a recurrence — Every N hours, Daily, Weekly, or Monthly.";
	}
	if (delivery?.notifyEnabled && !(Array.isArray(delivery.notifyRecipients) && delivery.notifyRecipients.length > 0)) {
		return "A notification switch that is on names who receives the notification — no implicit recipients, ever.";
	}
	if (delivery?.channelEnabled && delivery.channelDestination === "conversation" && !(typeof delivery.channelConversationId === "string" && delivery.channelConversationId.trim())) {
		return "A channel switch that is on names its explicit destination — pick the conversation it posts into. No implicit destination, ever.";
	}
	if (delivery?.channelEnabled && delivery.channelDestination === "group" && !(typeof delivery.channelGroupId === "string" && delivery.channelGroupId.trim())) {
		return "A channel switch that is on names its explicit destination — a channel or the Porchlight timeline. No implicit destination, ever.";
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

// ---------------------------------------------------------------------------
// Run history (PORCH-244: silent runs are member-visible)
// ---------------------------------------------------------------------------

/** One run row as the drawer's details render it — the engine's own
 * fields only (runProjection: runId, firedAt, outcome, log, toolsUsed,
 * deliveryResults, settledAt), nothing invented. Rows without a run id
 * drop. The work the run performed rides as the toolsUsed name array —
 * the honest representation of a run that did its work. */
export function jobRunRow(doc) {
  if (!doc || typeof doc.runId !== "string" || !doc.runId) return null;
  return {
    runId: doc.runId,
    jobId: doc.jobId ?? null,
    firedAt: typeof doc.firedAt === "string" ? doc.firedAt : null,
    outcome: typeof doc.outcome === "string" && doc.outcome ? doc.outcome : null,
    log: typeof doc.log === "string" && doc.log ? doc.log : null,
    toolsUsed: Array.isArray(doc.toolsUsed) ? doc.toolsUsed.filter((name) => typeof name === "string" && name) : [],
    deliveryResults: Array.isArray(doc.deliveryResults)
      ? doc.deliveryResults.filter((row) => row && typeof row === "object")
      : [],
    settledAt: typeof doc.settledAt === "string" ? doc.settledAt : null,
  };
}

/** The run history read (GET /jobs/:jobId/runs) as the drawer's rows —
 * the hub's own order (newest first), nothing re-sorted here. */
export function jobRunsRowsFromRead(read) {
  const source = Array.isArray(read?.runs) ? read.runs : [];
  return source.map((doc) => jobRunRow(doc)).filter(Boolean);
}

/** The run's outcome in plain words — the engine's vocabulary is the
 * record. A settled run with no verdict reads honestly as "No outcome"
 * (the non-outcome law — never dressed up as success or failure); a run
 * still settling reads as not settled yet. Pure. */
export function jobRunOutcomeCopy(outcome) {
  if (outcome === "success") return "Success";
  if (outcome === "failure") return "Failed";
  if (outcome === "skipped-forward") return "Skipped forward";
  if (outcome === "non-outcome") return "No outcome";
  return null;
}

/** The run's work line: the tool names the engine recorded, prefixed for
 * plain reading — a run that did its work is represented, never omitted.
 * Runs with no tool work read as nothing (the run's log carries what it
 * did instead). Pure. */
export function jobRunWorkCopy(run) {
  const tools = Array.isArray(run?.toolsUsed) ? run.toolsUsed : [];
  if (!tools.length) return null;
  return `Work done: ${tools.join(", ")}.`;
}

/**
 * The run's delivery line in plain words — the honest face of the
 * delivery results the engine recorded (the resolver's own decision
 * rows): a silent decision row reads as the run's configuration, never
 * as loss; an enabled run names what it delivered. A REFUSED delivery
 * says nothing here — the panel renders its refusal verbatim beside the
 * run (deliveryFailureCopy, the Automations surface's own phrasing; the
 * failure is the honesty law, never hidden). Returns null when the rows
 * produce nothing to say. Pure.
 * @param {Array} deliveryResults - the run's recorded decision rows
 * @returns {string | null} the line or null
 */
export function jobRunDeliveryCopy(deliveryResults) {
  const rows = Array.isArray(deliveryResults) ? deliveryResults : [];
  if (!rows.length) return null;
  const silent = rows.find((row) => row.kind === "none" && row.status === "silent");
  if (silent) return "Silent run — no delivery configured, the run's outcome is recorded above.";
  const notified = rows.filter((row) => row.kind === "notify" && row.status === "delivered").length;
  const posted = rows.filter((row) => row.kind === "channel" && row.status === "delivered").length;
  if (notified && posted) return `Delivered: notified ${notified} ${notified === 1 ? "member" : "members"} and posted to the ${posted === 1 ? "channel" : `${posted} channels`} it names.`;
  if (notified) return `Delivered: notified ${notified} ${notified === 1 ? "member" : "members"}.`;
  if (posted) return `Delivered: posted to the ${posted === 1 ? "channel" : `${posted} channels`} it names.`;
  return null;
}
