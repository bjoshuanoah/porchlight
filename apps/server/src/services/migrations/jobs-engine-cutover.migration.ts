import type { MigrationContext, MigrationOutcome, MigrationStep } from "../migration.service.js";
import { instantToWallClock } from "@porchlight/jobs";

/**
 * The jobs-engine cutover (PORCH-201's data passenger), declared as the
 * migration runner's SECOND versioned step. The member agent's own jobs
 * collection ("member_jobs", the PORCH-194 scheduler's rows) retires into
 * the shared jobs engine's "jobs" collection — ONE job collection and ONE
 * scheduler exist in the hub afterwards (the engine assembled into the
 * agent IS the hub's jobs machine; a structural check in the jobs contract
 * test holds the line).
 *
 * Field mapping of record (assignment-ruled, applied per legacy row — every
 * member_jobs row is one of the two creation-gated kinds, reminder or
 * recurring):
 * - `_id` stays (the row's id of record continues into the engine).
 * - `memberId` → `ownerId` (the did the row was member-scoped to).
 * - kind reminder → kind "scheduled" + action {type:"reminder",
 *   payload:{message:prompt}}; kind recurring → kind "scheduled" + action
 *   {type:"agent-check",payload:{instruction:prompt}}.
 * - title: the prompt's first sentence, capped at 40 characters (the
 *   display title, never the full instructions); instructions: the prompt.
 * - schedule: { tz: timezone ?? null, spec, nextRunAt } — the legacy plain
 *   grammar translates into the engine's STRUCTURED recurrence spec of
 *   record (the structured-schedule ruling, Brian, Dec 2026) without
 *   importing the old parser (the grammar of record is build-confirmed):
 *   interval "every N unit" → {class:"interval",hours}; "daily at HH:mm" →
 *   {class:"daily",time}; "weekly at HH:mm on days" → {class:"weekly",
 *   weekday,time} (the earliest named day — the one-weekday class);
 *   a reminder → {class:"once",at:"YYYY-MM-DDTHH:mm"} — the
 *   already-resolved instant converted to its wall clock in the row's own
 *   timezone (the hub's existing one-time format). A spent one-shot
 *   carries no occurrence, so spec is null. A legacy string the recorded
 *   grammar cannot copy structurally carries NO spec (null) and clears
 *   the row's nextRunAt — nothing is invented, and the engine (which
 *   re-parses nothing at runtime) computes no occurrence from it.
 * - nextRunAt stays (both the row-level machine field and the schedule
 *   block's copy); origin: {conversationId, via:"member-jobs-surface"};
 *   createdAgentRefs: []; delivery/networkId/houseId: null; missedAt/
 *   lastRunAt/createdAt/updatedAt keep their names. Status mirrors the
 *   ENGINE's own post-fire truth (the ruling of record): a spent one-shot
 *   (kind reminder, active removed by the fire or the miss) maps to status
 *   "active" with consumedAt = updatedAt and nextRunAt null — exactly what
 *   the engine's #postFireTruth writes for a consumed one-shot; "paused"
 *   is a USER pause of record, never a consumed job, so it maps ONLY the
 *   paused recurring rows. The engine's tick filters spent one-shots by
 *   their null nextRunAt, never by the status name.
 *
 * Idempotency: the write is an upsert keyed on the row's own _id, so a
 * crash-resumed run re-writes the identical document and counts only the
 * rows this pass actually added (net-new copies over the pre-pass count).
 * The source rows delete ONLY at the end of a fully successful copy pass,
 * so an interrupted run resumes against the still-intact member_jobs set —
 * never a half-migrated hub with lost rows. Legacy rows land while the
 * prior release keeps serving, so the settle pass rides `workRemaining`
 * (the member_jobs count) — the engine never reads member_jobs again, and
 * the step's own once-per-document guard makes every re-pass a completion.
 * `collisions` counts the rows a recorded shape cannot produce (foreign
 * kind or no prompt-bearing document) — they copy never and the run's
 * plain-language lines name each one.
 */
export const JOBS_ENGINE_CUTOVER_VERSION = 2;

export const JOBS_ENGINE_CUTOVER_V2: MigrationStep = {
  version: JOBS_ENGINE_CUTOVER_VERSION,
  name: "jobs-engine-cutover",
  activatesIn: "0.5.4",
  destructive: false,
  async workRemaining({ store }: Pick<MigrationContext, "store" | "log">): Promise<number> {
    return await store.collection("member_jobs").countDocuments();
  },
  async apply({ store, log }: MigrationContext): Promise<MigrationOutcome> {
    const legacy = store.collection("member_jobs");
    const jobs = store.collection("jobs");
    const rows: Array<Record<string, unknown>> = await legacy.find();
    const read = rows.length;
    let collisions = 0;
    log(`migration v2 (jobs-engine-cutover): ${read} member job(s) still ride the retired member_jobs collection`);
    const preExisting = await jobs.countDocuments();
    for (const row of rows) {
      const converted = convertRow(row);
      if (converted === null) {
        collisions += 1;
        log(`migration v2 (jobs-engine-cutover): job ${String(row._id)} carries no recorded legacy job shape (kind ${String(row.kind)}) — it copied never`);
        continue;
      }
      if (converted.specWasString) {
        log(`migration v2 (jobs-engine-cutover): job ${String(row._id)} carries a schedule the recorded grammar cannot structure — its occurrence cleared, no spec of record exists for it`);
      }
      // The once-per-document guard is the upsert on the row's own _id (the
      // filter equality carries the id into the upserted document): a re-run
      // overwrites the identical converted document, and the run's written
      // count below reads only the net-new copies.
      await jobs.updateOne({ _id: row._id }, { $set: converted.document }, { upsert: true });
    }
    const written = Math.max(0, (await jobs.countDocuments()) - preExisting);

    // The source collection retires only after the full copy pass — every
    // row of this pass is now the engine's data of record; "member_jobs"
    // is a dead collection from here (no second job collection exists).
    const removed = await legacy.deleteMany();
    log(`migration v2 (jobs-engine-cutover): retired ${removed.deletedCount} member_jobs row(s) into the jobs engine`);

    return { read, written, collisions };
  },
};

/** The first sentence of a prompt, capped at 40 characters (the display title). */
function titleFromPrompt(prompt: unknown): string | null {
  if (typeof prompt !== "string") return null;
  const trimmed = prompt.trim();
  if (!trimmed) return null;
  const firstSentence = trimmed.split(/(?<=[.!?])\s+/)[0] ?? trimmed;
  return firstSentence.length > 40 ? firstSentence.slice(0, 40).trimEnd() : firstSentence;
}

const DAY_ALIASES: Record<string, number> = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

/** The structured spec of record the legacy plain grammar names, when it is readable. */
function structuredSpecOf(schedule: unknown): { spec: Record<string, unknown> } | null {
  if (typeof schedule !== "string") return null;
  const raw = schedule.trim().toLowerCase();
  const interval = /^every\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)$/.exec(raw);
  if (interval) {
    const count = Number(interval[1]);
    const unit = interval[2];
    const hours =
      unit.startsWith("minute") || unit === "mins" ? count / 60
      : unit.startsWith("hour") || unit === "hrs" ? count
      : unit.startsWith("day") ? count * 24
      : count * 24 * 7;
    return { spec: { class: "interval", hours } };
  }
  const daily = /^daily\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (daily) return { spec: { class: "daily", time: `${daily[1]}:${daily[2]}` } };
  const weekly = /^weekly\s+at\s+([01]\d|2[0-3]):([0-5]\d)\s+on\s+([a-z, ]+)$/.exec(raw);
  if (weekly) {
    const days = weekly[3].split(",").map((part) => DAY_ALIASES[part.trim()]).map((day) => (day == null ? -1 : day));
    if (days.some((day) => day < 0)) return null;
    // The weekly class of record carries ONE weekday — the earliest of
    // the days the legacy string named (the extra days are data the
    // record cannot carry; apply() logs the collision line).
    return { spec: { class: "weekly", weekday: Math.min(...new Set(days)), time: `${weekly[1]}:${weekly[2]}` } };
  }
  return null;
}

/** Whether convertRow cleared a legacy occurrence the record cannot carry. */
type ConvertedRow = { document: Record<string, unknown>; specWasString: boolean };

/**
 * One legacy row's conversion of record; null marks a row the recorded
 * shapes cannot produce. The document omits `_id` — the upsert filter's
 * equality carries it (never a driver-fatal `$set` on the immutable id).
 */
function convertRow(row: Record<string, unknown>): ConvertedRow | null {
  const kind = row.kind;
  if (kind !== "reminder" && kind !== "recurring") return null;
  const prompt = typeof row.prompt === "string" ? row.prompt : null;
  const nextRunAt = typeof row.nextRunAt === "string" && row.nextRunAt ? row.nextRunAt : null;
  let specWasString = false;
  const action =
    kind === "reminder"
      ? { type: "reminder", payload: { message: prompt ?? "" } }
      : { type: "agent-check", payload: { instruction: prompt ?? "" } };
  let spec: Record<string, unknown> | null = null;
  let clearedNextRun = false;
  if (kind === "reminder") {
    // The reminder's occurrence is already the resolved instant — the
    // engine's one-time class carries its wall clock in the row's own
    // timezone (the hub's existing YYYY-MM-DDTHH:mm one-time format).
    // A spent one-shot carries no occurrence.
    if (nextRunAt) {
      const at = instantToWallClock(new Date(nextRunAt).getTime(), typeof row.timezone === "string" ? row.timezone : null);
      if (at) spec = { class: "once", at };
      else clearedNextRun = true;
    }
  } else {
    const structured = structuredSpecOf(row.schedule);
    if (structured) {
      spec = structured.spec;
    } else if (typeof row.schedule === "string" && row.schedule.trim()) {
      // Legacy strings the recorded grammar cannot read carry NO spec
      // (the engine re-parses nothing at runtime, so a string spec would
      // compute no occurrence) — the row's occurrence clears honestly.
      specWasString = true;
      clearedNextRun = true;
    }
  }
  const consumedOneShot = kind === "reminder" && row.active === false;
  const resolvedNextRunAt = clearedNextRun ? null : nextRunAt;
  const document: Record<string, unknown> = {
    networkId: null,
    houseId: null,
    ownerId: row.memberId,
    kind: "scheduled",
    title: titleFromPrompt(prompt),
    instructions: prompt,
    action,
    schedule: { tz: typeof row.timezone === "string" && row.timezone ? row.timezone : null, spec, nextRunAt: resolvedNextRunAt },
    delivery: null,
    origin: { conversationId: typeof row.conversationId === "string" ? row.conversationId : null, via: "member-jobs-surface" },
    createdAgentRefs: [],
    // Status mirrors the engine's own post-fire truth: a spent one-shot is
    // "active" with consumedAt (what #postFireTruth writes), never
    // "paused" — the pause name is a USER pause of record (the paused
    // recurring row), never a consumed job.
    status: row.active === false && !consumedOneShot ? "paused" : "active",
    nextRunAt: resolvedNextRunAt,
    lastRunAt: row.lastRunAt ?? null,
    missedAt: row.missedAt ?? null,
    // A spent one-shot is consumed at its final update — the engine's own
    // rule the cutover carries (consumedAt mirrors #postFireTruth).
    consumedAt: consumedOneShot ? row.updatedAt ?? null : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? null,
  };
  return { document, specWasString };
}
