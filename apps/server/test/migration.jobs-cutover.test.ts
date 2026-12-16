// Fixture tests for the migration runner's second versioned step — the
// jobs-engine cutover (PORCH-201's data passenger). Pinned against a
// fixture hub carrying legacy member_jobs rows: the field mapping of
// record (memberId→ownerId, the two kinds' action payloads, the legacy
// plain grammar's structured spec of record — the once class's wall
// clock in the row's own zone, the recurrence classes' time/hours/
// weekday fields with no build labels), the unreadable legacy string's
// honest clear (spec null AND nextRunAt null), the consumed one-shot's
// consumedAt, the source collection's retirement in the same pass, the
// idempotent re-run, and the document counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { instantToWallClock } from "@porchlight/jobs";
import { MigrationRunner, MIGRATION_LEDGER_COLLECTION } from "../src/services/migration.service.js";
import { JOBS_ENGINE_CUTOVER_V2, JOBS_ENGINE_CUTOVER_VERSION } from "../src/services/migrations/jobs-engine-cutover.migration.js";
import { fakeMigrationStore, type Row } from "./helpers/migration-store.js";

type JobRow = {
  _id: string;
  memberId: string;
  kind: string;
  prompt?: unknown;
  schedule?: unknown;
  timezone?: unknown;
  conversationId?: unknown;
  active?: unknown;
  nextRunAt?: unknown;
  lastRunAt?: unknown;
  missedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
};

function job(overrides: Partial<JobRow> & { _id: string }): JobRow {
  return {
    memberId: "did:porchlight:member-1",
    kind: "recurring",
    prompt: "Check the bins calendar",
    schedule: "every 6 hours",
    timezone: null,
    conversationId: null,
    active: true,
    nextRunAt: "2026-12-14T18:30:00.000Z",
    lastRunAt: null,
    missedAt: null,
    createdAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-10T10:00:00.000Z",
    ...overrides,
  };
}

/** The legacy fixture hub: every shape the PORCH-194 write path produced
 * (including the string the legacy grammar cannot read — the honest-empty
 * conversion case). */
function fixtureHubRows(): JobRow[] {
  return [
    job({ _id: "job_interval-1", prompt: "Check the bins calendar", schedule: "every 6 hours", nextRunAt: "2026-12-14T18:30:00.000Z" }),
    job({ _id: "job_daily-1", prompt: "Morning walk. Then check the weather.", schedule: "daily at 09:30", timezone: "America/New_York", nextRunAt: "2026-12-14T14:30:00.000Z" }),
    job({ _id: "job_weekly-1", prompt: "Friday photo recap", schedule: "weekly at 18:00 on fri", timezone: "America/New_York", nextRunAt: "2026-12-18T23:00:00.000Z" }),
    job({ _id: "job_reminder-1", kind: "reminder", prompt: "Bins go out Sunday night", schedule: "2026-12-14T13:30", timezone: "America/New_York", nextRunAt: "2026-12-14T18:30:00.000Z" }),
    // The spent one-shot: the fire consumed it (active false, no next run).
    job({ _id: "job_reminder-fired", kind: "reminder", prompt: "Call the dentist", schedule: "2026-12-12T09:00", active: false, nextRunAt: null, lastRunAt: "2026-12-12T14:00:00.000Z", updatedAt: "2026-12-12T14:00:01.000Z" }),
    // The paused recurring row (the member's pause write).
    job({ _id: "job_paused-1", prompt: "Water the plants", schedule: "daily at 07:00", active: false, nextRunAt: null }),
    // The missed one-shot: the skip-forward law consumed it with a stamp.
    job({ _id: "job_reminder-missed", kind: "reminder", prompt: "Move the car", schedule: "2026-12-11T08:00", active: false, nextRunAt: null, missedAt: "2026-12-12T15:00:00.000Z", updatedAt: "2026-12-12T15:00:00.000Z" }),
    // The unreadable legacy string: the recorded grammar cannot structure
    // it, so the row carries NO spec and NO occurrence.
    job({ _id: "job_gibberish-1", prompt: "Check the bins calendar", schedule: "whenever the bins fill up" }),
  ];
}

function storeWith(seed: Record<string, Row[]> = {}) {
  return fakeMigrationStore({ member_jobs: fixtureHubRows() as unknown as Row[], ...seed });
}

test("the second versioned step is the jobs engine cutover, activating in the cut of record (v0.5.4)", () => {
  assert.equal(JOBS_ENGINE_CUTOVER_VERSION, 2);
  assert.equal(JOBS_ENGINE_CUTOVER_V2.name, "jobs-engine-cutover");
  assert.equal(JOBS_ENGINE_CUTOVER_V2.activatesIn, "0.5.4");
  assert.equal(JOBS_ENGINE_CUTOVER_V2.destructive, false, "the cutover copies first and retires the source in the same pass — never an owner-only step");
});

test("one pass copies every legacy shape under the ruled field mapping and retires member_jobs", async () => {
  const fixture = storeWith();
  const outcome = await JOBS_ENGINE_CUTOVER_V2.apply({ store: fixture.store, log: () => {} });
  assert.deepEqual(outcome, { read: 8, written: 8, collisions: 0 });
  const jobs = fixture.rows("jobs");
  assert.equal(jobs.length, 8);

  const byId = new Map(jobs.map((row) => [String(row._id), row]));
  // The interval row: the recurrence class of record carries hours, never
  // the legacy build's ms/label pair.
  const interval = byId.get("job_interval-1") as Row;
  assert.equal(interval.ownerId, "did:porchlight:member-1");
  assert.equal(interval.kind, "scheduled");
  assert.deepEqual(interval.action, { type: "agent-check", payload: { instruction: "Check the bins calendar" } });
  assert.deepEqual(interval.schedule, {
    tz: null,
    spec: { class: "interval", hours: 6 },
    nextRunAt: "2026-12-14T18:30:00.000Z",
  });
  assert.equal(interval.title, "Check the bins calendar");
  assert.equal(interval.instructions, "Check the bins calendar");
  assert.equal(interval.status, "active");
  assert.equal(interval.consumedAt, null);
  assert.deepEqual(interval.origin, { conversationId: null, via: "member-jobs-surface" });
  assert.deepEqual(interval.createdAgentRefs, []);
  assert.equal(interval.delivery, null);
  assert.equal(interval.networkId, null);
  assert.equal(interval.houseId, null);
  assert.equal(interval.nextRunAt, "2026-12-14T18:30:00.000Z");
  assert.equal(interval.createdAt, "2026-12-10T10:00:00.000Z");

  // The daily row: the class of record carries the HH:mm time (no
  // hour/minute/label build shape); tz carries; the title caps at the
  // first sentence.
  const daily = byId.get("job_daily-1") as Row;
  assert.deepEqual((daily.schedule as Row).spec, { class: "daily", time: "09:30" });
  assert.equal((daily.schedule as Row).tz, "America/New_York");
  assert.equal((daily.schedule as Row).nextRunAt, "2026-12-14T14:30:00.000Z");
  assert.equal(daily.title, "Morning walk.");

  // The weekly row: the class of record carries ONE weekday — the
  // earliest named day (0=Sunday indexing) — and the HH:mm time.
  const weekly = byId.get("job_weekly-1") as Row;
  assert.deepEqual((weekly.schedule as Row).spec, { class: "weekly", weekday: 5, time: "18:00" });

  // The pending reminder: the once class carries the WALL CLOCK of the
  // resolved instant the old scheduler already computed, in the row's own
  // timezone (18:30Z = 13:30 on the winter ET clock), the occurrence
  // itself riding the resolved ISO the engine beats.
  const reminder = byId.get("job_reminder-1") as Row;
  assert.deepEqual(reminder.action, { type: "reminder", payload: { message: "Bins go out Sunday night" } });
  assert.deepEqual((reminder.schedule as Row).spec, {
    class: "once",
    at: instantToWallClock(new Date("2026-12-14T18:30:00.000Z").getTime(), "America/New_York"),
  });
  assert.equal(((reminder.schedule as Row).spec as Row).at, "2026-12-14T13:30", "December ET rides its winter offset");
  assert.equal(reminder.nextRunAt, "2026-12-14T18:30:00.000Z");
  assert.equal((reminder.schedule as Row).nextRunAt, "2026-12-14T18:30:00.000Z");
  assert.equal(reminder.status, "active");
  assert.equal(reminder.consumedAt, null);

  // The spent one-shot: consumed at its final update — the engine's own
  // post-fire truth (status stays active, the null nextRunAt filters it).
  const fired = byId.get("job_reminder-fired") as Row;
  assert.equal(fired.status, "active");
  assert.equal(fired.consumedAt, "2026-12-12T14:00:01.000Z");
  assert.equal((fired.schedule as Row).spec, null);

  // The paused recurring row: a USER pause of record, paused, its machine
  // fields carried.
  const paused = byId.get("job_paused-1") as Row;
  assert.equal(paused.status, "paused");
  assert.equal(paused.nextRunAt, null);
  assert.equal(paused.consumedAt, null);

  // The missed one-shot: a consumed skip-forward, not a user pause —
  // missedAt stays under its own name, consumed at its final update.
  const missed = byId.get("job_reminder-missed") as Row;
  assert.equal(missed.missedAt, "2026-12-12T15:00:00.000Z");
  assert.equal(missed.status, "active");
  assert.equal(missed.consumedAt, "2026-12-12T15:00:00.000Z");

  // The unreadable legacy string: the recorded grammar cannot structure
  // it, so the copy carries NO spec of record and NO occurrence — the
  // engine re-parses nothing at runtime, nothing is invented.
  const gibberish = byId.get("job_gibberish-1") as Row;
  assert.deepEqual(gibberish.schedule, { tz: null, spec: null, nextRunAt: null });
  assert.equal(gibberish.nextRunAt, null, "the unreadable string drops its occurrence honestly");
  assert.equal(gibberish.status, "active");

  // The source collection retires in the same pass.
  assert.equal(fixture.rows("member_jobs").length, 0);
});

test("the step is idempotent by itself: a re-run finds an empty workset and copies nothing", async () => {
  const fixture = storeWith();
  await JOBS_ENGINE_CUTOVER_V2.apply({ store: fixture.store, log: () => {} });
  const second = await JOBS_ENGINE_CUTOVER_V2.apply({ store: fixture.store, log: () => {} });
  assert.deepEqual(second, { read: 0, written: 0, collisions: 0 });
  assert.equal(fixture.rows("jobs").length, 8, "a re-run never duplicates the copied rows");
  assert.equal(await JOBS_ENGINE_CUTOVER_V2.workRemaining?.({ store: fixture.store, log: () => {} }), 0, "the settle pass finds the retired collection empty");
});

test("a crash-resumed pass re-upserts the partially copied row and counts only the net-new copies", async () => {
  const fixture = storeWith();
  // The pass crashed after copying one row: that row stands in "jobs"
  // (its content here is the stale pre-crash shape), and its source row
  // still stands in member_jobs — the source deletes only on a fully
  // successful pass.
  fixture.store.collection("jobs").insertOne({ _id: "job_interval-1", stale: true });
  const resumed = await JOBS_ENGINE_CUTOVER_V2.apply({ store: fixture.store, log: () => {} });
  assert.deepEqual(resumed, { read: 8, written: 7, collisions: 0 }, "the re-pass counts only the rows it added");
  const repaired = (fixture.rows("jobs") as Row[]).find((row) => row._id === "job_interval-1") as Row;
  assert.deepEqual(repaired.action, { type: "agent-check", payload: { instruction: "Check the bins calendar" } }, "the re-upsert rewrites the row's mapped fields over the stale pre-crash copy");
  assert.equal(repaired.ownerId, "did:porchlight:member-1");
  assert.equal(fixture.rows("jobs").length, 8, "every recorded legacy shape lands");
  assert.equal(fixture.rows("member_jobs").length, 0, "the pass ends with the source retired");
});

test("a mid-serving-window row re-pass copies and retires it without double-counting", async () => {
  const fixture = storeWith();
  // First pass recorded...
  const first = await JOBS_ENGINE_CUTOVER_V2.apply({ store: fixture.store, log: () => {} });
  assert.equal(first.written, 8);
  // ...the prior release writes a new legacy row inside the window...
  fixture.store.collection("member_jobs").insertOne(job({ _id: "job_late-1", prompt: "Late arrival", schedule: "every 30 minutes" }) as unknown as Row);
  assert.equal(await JOBS_ENGINE_CUTOVER_V2.workRemaining?.({ store: fixture.store, log: () => {} }), 1);
  // ...and the settle pass copies it (and only it) before retiring it.
  const settle = await JOBS_ENGINE_CUTOVER_V2.apply({ store: fixture.store, log: () => {} });
  assert.deepEqual(settle, { read: 1, written: 1, collisions: 0 });
  const late = fixture.rows("jobs").find((row) => row._id === "job_late-1");
  assert.ok(late, "the settled row landed in the engine's collection");
  assert.deepEqual((late as Row).action, { type: "agent-check", payload: { instruction: "Late arrival" } });
  assert.deepEqual(((late as Row).schedule as Row).spec, { class: "interval", hours: 0.5 }, "a minutes interval converts to its fractional-hours class of record");
  assert.equal(await JOBS_ENGINE_CUTOVER_V2.workRemaining?.({ store: fixture.store, log: () => {} }), 0);
});

test("a foreign-shaped legacy row counts a collision and the run still retires the recorded rows", async () => {
  const fixture = storeWith();
  fixture.store.collection("member_jobs").insertOne({ _id: "job_foreign-1", memberId: "did:porchlight:member-1", kind: "event", prompt: "x" });
  const outcome = await JOBS_ENGINE_CUTOVER_V2.apply({ store: fixture.store, log: () => {} });
  assert.equal(outcome.collisions, 1);
  assert.equal(outcome.written, 8);
  assert.equal(fixture.rows("jobs").length, 8);
});

test("the full runner records the cutover's outcome counts on the hub's ledger, bound to the step identity", async () => {
  const fixture = storeWith();
  const runner = new MigrationRunner([JOBS_ENGINE_CUTOVER_V2], fixture.store, { release: "0.5.4", log: () => {} });
  const result = await runner.runPending();
  assert.equal(result.applied.length, 1);
  const record = result.applied[0];
  assert.equal(record.version, 2);
  assert.equal(record.name, "jobs-engine-cutover");
  assert.deepEqual(record.outcome, { read: 8, written: 8, collisions: 0 });
  const ledger = fixture.rows(MIGRATION_LEDGER_COLLECTION);
  const row = ledger.find((entry) => entry._id === "migration_v2");
  assert.ok(row, "the ledger row of record landed");
  assert.deepEqual((row as Row).outcome, { read: 8, written: 8, collisions: 0 });
  // A re-run is a no-op: every active step is once-only.
  const again = await runner.runPending();
  assert.equal(again.applied.length, 0);
});
