// Fixture tests for the migration runner's third versioned step — the
// structured-schedule conversion (PORCH-201's reopened scope, the
// structured-schedule ruling, Brian, Dec 2026). Pinned against a fixture
// hub carrying jobs rows in the PRIOR build's spec shapes: the in-place
// field conversions of record (interval ms→hours, daily hour/minute→time,
// weekly days[]→the earliest single weekday, monthly-ordinal number→word,
// once's absolute ISO→the wall clock in the row's own timezone), the
// wall-clock once that already carries the format of record, the null
// spec that stays, the unreadable string spec's honest clear (spec null
// AND nextRunAt null), the multi-day weekly's collision line, the
// nextRunAt preservation, the idempotent re-run (reads 0 and writes 0),
// and the ledger bound to the step identity.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MigrationRunner, MIGRATION_LEDGER_COLLECTION } from "../src/services/migration.service.js";
import { JOBS_STRUCTURED_SCHEDULE_V3, JOBS_STRUCTURED_SCHEDULE_VERSION } from "../src/services/migrations/jobs-structured-schedule.migration.js";
import { fakeMigrationStore, type Row } from "./helpers/migration-store.js";

type JobRow = {
  _id: string;
  kind?: string;
  ownerId?: string;
  title?: string;
  schedule?: unknown;
  nextRunAt?: unknown;
  lastRunAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
};

/** One jobs row in the prior build's storage shape: a schedule block
 * {tz, spec, nextRunAt} and the row-level occurrence copy. */
function legacyJob(overrides: Partial<JobRow> & { _id: string }): JobRow {
  return {
    kind: "scheduled",
    ownerId: "did:porchlight:member-1",
    title: "Check the bins calendar",
    schedule: {
      tz: null,
      spec: { class: "interval", ms: 6 * 3_600_000, label: "every 6 hours" },
      nextRunAt: "2026-12-14T18:30:00.000Z",
    },
    nextRunAt: "2026-12-14T18:30:00.000Z",
    lastRunAt: null,
    createdAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-10T10:00:00.000Z",
    ...overrides,
  };
}

/** The fixture hub: every spec shape the prior build stored on the jobs
 * rows (including the once classes, the null spec, and the string the
 * structured spec of record cannot read). */
function fixtureRows(): JobRow[] {
  return [
    legacyJob({ _id: "job_interval-1" }),
    legacyJob({
      _id: "job_daily-1", title: "Morning walk.",
      schedule: { tz: "America/New_York", spec: { class: "daily", hour: 9, minute: 30, label: "daily at 09:30" }, nextRunAt: "2026-12-14T14:30:00.000Z" },
      nextRunAt: "2026-12-14T14:30:00.000Z",
    }),
    legacyJob({
      _id: "job_weekly-1", title: "Friday photo recap of the bins calendar",
      // The legacy days array rides in the order the row named them — this
      // one DESCENDS (fri, tues) — and the conversion keeps the EARLIEST
      // named day regardless of array order.
      schedule: { tz: "America/New_York", spec: { class: "weekly", hour: 18, minute: 0, days: [5, 2], label: "weekly at 18:00 on tues, fri" }, nextRunAt: "2026-12-15T23:00:00.000Z" },
      nextRunAt: "2026-12-15T23:00:00.000Z",
    }),
    legacyJob({
      _id: "job_monthly-1", title: "Recycling night",
      schedule: { tz: null, spec: { class: "monthly-ordinal", ordinal: 4, weekday: 0, hour: 23, minute: 0 }, nextRunAt: "2026-12-27T23:00:00.000Z" },
      nextRunAt: "2026-12-27T23:00:00.000Z",
    }),
    legacyJob({
      _id: "job_once-iso-1", kind: "reminder", title: "Bins go out Sunday night",
      schedule: { tz: "America/New_York", spec: { class: "once", at: "2026-12-14T18:30:00.000Z" }, nextRunAt: "2026-12-14T18:30:00.000Z" },
      nextRunAt: "2026-12-14T18:30:00.000Z",
    }),
    legacyJob({
      _id: "job_once-wall-1", kind: "reminder", title: "Call the dentist",
      schedule: { tz: "America/New_York", spec: { class: "once", at: "2027-01-05T09:00" }, nextRunAt: "2027-01-05T14:00:00.000Z" },
      nextRunAt: "2027-01-05T14:00:00.000Z",
    }),
    legacyJob({
      _id: "job_null-1", title: "Water the plants",
      schedule: { tz: "America/New_York", spec: null, nextRunAt: "2026-12-14T18:30:00.000Z" },
      nextRunAt: "2026-12-14T18:30:00.000Z",
    }),
    legacyJob({
      _id: "job_gibberish-1",
      schedule: { tz: null, spec: "whenever the bins fill up", nextRunAt: "2026-12-14T18:30:00.000Z" },
      nextRunAt: "2026-12-14T18:30:00.000Z",
    }),
  ];
}

function storeWith(seed: Record<string, Row[]> = {}) {
  return fakeMigrationStore({ jobs: fixtureRows() as unknown as Row[], ...seed });
}

function byId(rows: Row[], id: string): Row {
  const row = rows.find((entry) => entry._id === id);
  assert.ok(row, `the converted row of record landed: ${id}`);
  return row;
}

test("the third versioned step is the structured-schedule conversion, activating in the cut of record (v0.5.4)", () => {
  assert.equal(JOBS_STRUCTURED_SCHEDULE_VERSION, 3);
  assert.equal(JOBS_STRUCTURED_SCHEDULE_V3.name, "jobs-structured-schedule");
  assert.equal(JOBS_STRUCTURED_SCHEDULE_V3.activatesIn, "0.5.4");
  assert.equal(JOBS_STRUCTURED_SCHEDULE_V3.destructive, false, "the conversion edits the jobs rows in place — never a second collection");
});

test("one pass converts every prior-build spec shape to the spec of record in place", async () => {
  const fixture = storeWith();
  const logged: string[] = [];
  const outcome = await JOBS_STRUCTURED_SCHEDULE_V3.apply({ store: fixture.store, log: (line) => logged.push(line) });
  // The workset: every row still carrying a build marker or an absolute
  // ISO at — the wall-clock once and the null-spec row are already the
  // format of record and never enter it.
  assert.deepEqual(outcome, { read: 6, written: 6, collisions: 2 });
  const jobs = fixture.rows("jobs");
  assert.equal(jobs.length, 8, "the conversion edits the rows in place — no second collection, no new rows");

  // The interval row: the ms/label build shape converts to the hours
  // class of record; the occurrence carries over untouched.
  const interval = byId(jobs, "job_interval-1");
  assert.deepEqual(interval.schedule, {
    tz: null,
    spec: { class: "interval", hours: 6 },
    nextRunAt: "2026-12-14T18:30:00.000Z",
  });
  assert.equal(interval.nextRunAt, "2026-12-14T18:30:00.000Z");

  // The daily row: hour/minute → the HH:mm time of record.
  const daily = byId(jobs, "job_daily-1");
  assert.deepEqual(daily.schedule, {
    tz: "America/New_York",
    spec: { class: "daily", time: "09:30" },
    nextRunAt: "2026-12-14T14:30:00.000Z",
  });

  // The multi-day weekly row: the weekly class of record carries ONE
  // weekday — the earliest named day (Tuesday, 2=Tuesday indexing, kept
  // from the row's descending days array, never the first entry); the
  // pass logs the collision line (the extra day is data the record
  // cannot carry).
  const weekly = byId(jobs, "job_weekly-1");
  assert.deepEqual(weekly.schedule, {
    tz: "America/New_York",
    spec: { class: "weekly", weekday: 2, time: "18:00" },
    nextRunAt: "2026-12-15T23:00:00.000Z",
  }, "the weekly class keeps the EARLIEST named day — even from a descending days array, never the first entry");
  assert.ok(logged.some((line) => /multi-day weekly rule/.test(line)), JSON.stringify(logged));

  // The monthly-ordinal row: the numeric ordinal rides its word of
  // record ("fourth"), the weekday and time carrying under their names.
  const monthly = byId(jobs, "job_monthly-1");
  assert.deepEqual(monthly.schedule, {
    tz: null,
    spec: { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" },
    nextRunAt: "2026-12-27T23:00:00.000Z",
  });

  // The absolute-ISO once: the wall clock of the stored instant in the
  // row's own timezone (18:30Z = 13:30 on the winter ET clock — the
  // calendar date rides the zone, never the UTC offset math); the
  // occurrence stays the resolved ISO.
  const onceIso = byId(jobs, "job_once-iso-1");
  assert.deepEqual(onceIso.schedule, {
    tz: "America/New_York",
    spec: { class: "once", at: "2026-12-14T13:30" },
    nextRunAt: "2026-12-14T18:30:00.000Z",
  });
  assert.equal(onceIso.nextRunAt, "2026-12-14T18:30:00.000Z");

  // The once row that already carries the wall-clock format of record
  // stays byte-identical — the conversion renames fields, never re-times.
  const onceWall = byId(jobs, "job_once-wall-1");
  assert.deepEqual(onceWall.schedule, {
    tz: "America/New_York",
    spec: { class: "once", at: "2027-01-05T09:00" },
    nextRunAt: "2027-01-05T14:00:00.000Z",
  });

  // The null-spec row stays: a spent one-shot already carries no
  // occurrence, and the step never touches it.
  const nullSpec = byId(jobs, "job_null-1");
  assert.deepEqual(nullSpec.schedule, { tz: "America/New_York", spec: null, nextRunAt: "2026-12-14T18:30:00.000Z" });

  // The unreadable string spec: the structured spec of record cannot
  // carry it and the runtime re-parses nothing — spec null, the row copy
  // cleared with it, and the occurrence dropped honestly (both names).
  const gibberish = byId(jobs, "job_gibberish-1");
  assert.deepEqual(gibberish.schedule, { tz: null, spec: null, nextRunAt: null });
  assert.equal(gibberish.nextRunAt, null);
  assert.equal(gibberish.updatedAt, "2026-12-10T10:00:00.000Z", "the step edits fields, never the machine stamps");
  assert.ok(logged.some((line) => /cannot carry/.test(line)), JSON.stringify(logged));
});

test("the conversion is idempotent: a re-run reads 0 and writes 0", async () => {
  const fixture = storeWith();
  const first = await JOBS_STRUCTURED_SCHEDULE_V3.apply({ store: fixture.store, log: () => {} });
  assert.equal(first.written, 6);
  const second = await JOBS_STRUCTURED_SCHEDULE_V3.apply({ store: fixture.store, log: () => {} });
  // Every converted row now carries the spec of record (or no spec),
  // nothing matches the workset — the re-run reads nothing and writes
  // nothing.
  assert.deepEqual(second, { read: 0, written: 0, collisions: 0 });
  assert.equal(await JOBS_STRUCTURED_SCHEDULE_V3.workRemaining?.({ store: fixture.store, log: () => {} }), 0, "the workset drains in the same pass");
  const jobs = fixture.rows("jobs");
  assert.equal(jobs.length, 8, "a re-run never adds rows");
  const weekly = byId(jobs, "job_weekly-1");
  assert.deepEqual((weekly.schedule as Row).spec, { class: "weekly", weekday: 2, time: "18:00" }, "the earliest-day conversion stays put");
});

test("the full runner records the conversion's outcome counts on the hub's ledger, bound to the step identity", async () => {
  const fixture = storeWith();
  const runner = new MigrationRunner([JOBS_STRUCTURED_SCHEDULE_V3], fixture.store, { release: "0.5.4", log: () => {} });
  const result = await runner.runPending();
  assert.equal(result.applied.length, 1);
  const record = result.applied[0];
  assert.equal(record?.version, 3);
  assert.equal(record?.name, "jobs-structured-schedule");
  assert.deepEqual(record?.outcome, { read: 6, written: 6, collisions: 2 });
  const ledger = fixture.rows(MIGRATION_LEDGER_COLLECTION);
  const row = ledger.find((entry) => entry._id === "migration_v3");
  assert.ok(row, "the ledger row of record landed");
  assert.deepEqual((row as Row).outcome, { read: 6, written: 6, collisions: 2 });
  // A re-run is a no-op: every active step is once-only.
  const again = await runner.runPending();
  assert.equal(again.applied.length, 0);
});
