// PORCH-194: the scheduled-jobs family at the module level — the hub
// scheduler (in-process; time rides in as data, the interval never runs),
// the schedule grammar of record, the member-scoped jobs store, the
// missed-run skip-forward law, the owner gate's whole-existence decision,
// the job_schedule registration through the contract + gate composition
// (both assembly paths), and the member jobs tab's REST vertical.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";
import { TOOL_CONTRACT_TOOLS } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import {
  JOBS_DISABLED_COPY,
  JobsService,
  fireComposition,
  jobProjection,
  nextOccurrence,
  parseRecurringSchedule,
} from "../src/services/jobs.service.js";
import { createJobsTools } from "../src/tools/jobs-tools.js";

const NOW = () => "2026-12-14T18:00:00.000Z";
// The pinned-hub clock: the hub-assembled tests create reminders whose
// schedule instants land later in the fixture day (17:30Z and 18:30Z, then
// the next morning's 12:00Z) — the live clock would read every pinned
// schedule as past and trip the past-time refusal.
const EARLY_NOW = () => "2026-12-14T14:00:00.000Z";
// Monday, Dec 14 2026, 18:00 UTC.
const T0 = Date.UTC(2026, 11, 14, 18, 0);

test("the schedule grammar of record resolves intervals, daily, time-of-week, and reminder times", () => {
  assert.deepEqual(parseRecurringSchedule("every 6 hours"), { class: "interval", ms: 6 * 3_600_000 });
  assert.deepEqual(parseRecurringSchedule("every 30 minutes"), { class: "interval", ms: 30 * 60_000 });
  assert.deepEqual(parseRecurringSchedule("daily at 09:30"), { class: "daily", hour: 9, minute: 30 });
  const weekly = parseRecurringSchedule("weekly at 18:00 on fri");
  assert.equal(weekly.class, "weekly");
  assert.deepEqual(weekly.days, [5]);
  assert.equal(parseRecurringSchedule("whenever"), null);

  // Intervals ride UTC; wall clocks ride the job's timezone.
  assert.equal(nextOccurrence({ kind: "recurring", schedule: "every 6 hours", timezone: null }, T0), T0 + 6 * 3_600_000);
  // 09:30 America/New_York after Mon 18:00Z is Tue Dec 15 09:30 EST = 14:30Z.
  assert.equal(
    nextOccurrence({ kind: "recurring", schedule: "daily at 09:30", timezone: "America/New_York" }, T0),
    Date.UTC(2026, 11, 15, 14, 30),
  );
  // Time-of-week: the next Friday (Dec 18) 18:00 UTC.
  assert.equal(
    nextOccurrence({ kind: "recurring", schedule: "weekly at 18:00 on fri", timezone: null }, T0),
    Date.UTC(2026, 11, 18, 18, 0),
  );
  // A wall-clock reminder in the member's own timezone.
  assert.equal(
    nextOccurrence({ kind: "reminder", schedule: "2026-12-14T13:45", timezone: "America/New_York" }, T0),
    Date.UTC(2026, 11, 14, 18, 45),
  );
  // An absolute reminder instant carries through.
  assert.equal(
    nextOccurrence({ kind: "reminder", schedule: "2026-12-20T09:00:00Z", timezone: null }, T0),
    Date.UTC(2026, 11, 20, 9, 0),
  );
  // A schedule in the past resolves to no occurrence (the caller refuses).
  assert.equal(nextOccurrence({ kind: "reminder", schedule: "2026-12-14T13:45", timezone: "America/New_York" }, T0 + 3_600_000), null);
});

async function makeJobs({ gates = { enabled: async () => true }, fire = async () => ({ settled: true }), now = NOW } = {}) {
  const rows = [];
  const auditRows = [];
  const jobs = new JobsService({
    jobs: {
      async insertOne(document) {
        rows.push({ ...document });
        return { insertedId: document._id };
      },
      async find(filter = {}) {
        return rows
          .filter((row) => Object.entries(filter).every(([key, value]) => row[key] === value))
          .map((row) => ({ ...row }));
      },
      async findOne(filter = {}) {
        return rows.find((row) => Object.entries(filter).every(([key, value]) => row[key] === value)) ?? null;
      },
      async updateOne(filter, update) {
        const target = rows.find((row) => Object.entries(filter).every(([key, value]) => row[key] === value));
        if (!target) return { matchedCount: 0 };
        Object.assign(target, structuredClone(update.$set ?? {}));
        return { matchedCount: 1 };
      },
      async deleteOne(filter = {}) {
        const index = rows.findIndex((row) => Object.entries(filter).every(([key, value]) => row[key] === value));
        if (index < 0) return { deletedCount: 0 };
        rows.splice(index, 1);
        return { deletedCount: 1 };
      },
    },
    audit: {
      async record(row) {
        auditRows.push({ ...row });
        return row;
      },
      async list({ limit = 50 } = {}) {
        return { rows: auditRows.slice(0, limit), total: auditRows.length };
      },
    },
    gates,
    fire,
    now,
  });
  return { jobs, rows, auditRows };
}

test("creation, listing, and management are member-scoped with plain-language cross-member refusals", async () => {
  const { jobs, rows, auditRows } = await makeJobs();
  const created = await jobs.create({
    actorDid: "did:porch:alice",
    kind: "recurring",
    prompt: "Friday photo recap",
    schedule: "every 1 weeks",
    timezone: "America/New_York",
  });
  assert.equal(created.job.memberId, "did:porch:alice");
  assert.equal(created.job.active, true);
  assert.ok(created.job.nextRunAt > NOW());
  assert.ok(rows.length === 1);

  // The member's list carries only their own jobs.
  const listed = await jobs.list("did:porch:alice");
  assert.equal(listed.length, 1);
  assert.deepEqual(listed, [jobProjection(rows[0])]);
  assert.equal((await jobs.list("did:porch:bob")).length, 0);

  // Cross-member references resolve NOTHING (the management writes too).
  await assert.rejects(() => jobs.update({ actorDid: "did:porch:bob", jobId: created.job._id, active: false }), /no such job/);
  await assert.rejects(() => jobs.remove({ actorDid: "did:porch:bob", jobId: created.job._id }), /no such job/);

  // Pausing and resuming of record.
  await jobs.update({ actorDid: "did:porch:alice", jobId: created.job._id, active: false });
  assert.equal(rows[0].active, false);
  await jobs.update({ actorDid: "did:porch:alice", jobId: created.job._id, active: true });
  assert.equal(rows[0].active, true);
  // The edit recomputes the next occurrence.
  await jobs.update({ actorDid: "did:porch:alice", jobId: created.job._id, prompt: "Friday recap", schedule: "every 2 weeks" });
  assert.equal(rows[0].schedule, "every 2 weeks");
  assert.ok(Date.parse(rows[0].nextRunAt) > T0 + 6 * 86_400_000);

  // The delete of record is audited and gone.
  await jobs.remove({ actorDid: "did:porch:alice", jobId: created.job._id });
  assert.equal(rows.length, 0);
  const types = auditRows.map((row) => row.type);
  for (const type of ["job-created", "job-updated", "job-deleted"]) assert.ok(types.includes(type), `${type} audited`);
});

test("a disabled jobs gate refuses creation plainly and holds every scheduler beat", async () => {
  const disabled = await makeJobs({
    gates: { enabled: async (key) => key !== "jobs" ? true : false },
  });
  await assert.rejects(() => disabled.jobs.create({ actorDid: "did:porch:alice", kind: "reminder", prompt: "bins", schedule: "2026-12-14T19:00" }), (error) => {
    assert.equal(error?.code, "E_JOBS_DISABLED");
    return /switched off/.test(error.message);
  });
  assert.equal(disabled.rows.length, 0, "nothing stores while the family is disabled");
  const due = await makeJobs({
    gates: { enabled: async (key) => key !== "jobs" ? true : false },
    now: () => "2026-12-14T18:02:00.000Z",
  });
  // A pre-existing due row holds: nothing fires, nothing advances.
  await due.jobs.jobs.insertOne({
    _id: "job_due", memberId: "did:porch:alice", kind: "recurring", prompt: "work",
    schedule: "every 1 hours", timezone: null, active: true,
    nextRunAt: "2026-12-14T17:00:00.000Z", lastRunAt: null, missedAt: null,
    createdAt: NOW(), updatedAt: NOW(),
  });
  const beat = await due.jobs.tick("2026-12-14T18:02:00.000Z");
  assert.equal(beat.held, "gate-off");
  assert.equal(beat.fired, 0);
  assert.equal(due.rows[0].nextRunAt, "2026-12-14T17:00:00.000Z");
  assert.ok(JSON.stringify(JOBS_DISABLED_COPY).includes("owner"));
});

test("a reminder fires as the agent turn at its time in the member's timezone and is consumed", async () => {
  const fires = [];
  const { jobs, rows, auditRows } = await makeJobs({ fire: async (job) => { fires.push(job); return { ok: true }; } });
  const created = await jobs.create({
    actorDid: "did:porch:alice",
    kind: "reminder",
    prompt: "bins out",
    schedule: "2026-12-14T13:30", // 18:30 UTC
    timezone: "America/New_York",
  });
  assert.equal(created.job.nextRunAt, "2026-12-14T18:30:00.000Z");
  // Before its time: no fire.
  assert.deepEqual(await jobs.tick(Date.UTC(2026, 11, 14, 18, 29)), { fired: 0, skipped: 0, held: null });
  assert.equal(rows[0].active, true);
  // At its time (first tick after): the fire lands with the composition.
  const beat = await jobs.tick(Date.UTC(2026, 11, 14, 18, 30, 30));
  assert.equal(beat.fired, 1);
  assert.equal(fires.length, 1);
  assert.match(fires[0].prompt, /bins out/);
  assert.match(fireComposition(rows[0]), /reminder/i);
  // A one-shot reminder is spent: inactive, no next run.
  assert.equal(rows[0].active, false);
  assert.equal(rows[0].nextRunAt, null);
  assert.ok(rows[0].lastRunAt);
  assert.ok(auditRows.some((row) => row.type === "job-fired" && row.detail.jobId === created.job._id));
  // The late beat never re-fires it (no catch-up).
  assert.deepEqual(await jobs.tick(Date.UTC(2026, 11, 14, 19, 0)), { fired: 0, skipped: 0, held: null });
});

test("the missed-run law: an occurrence past the fire grace never burst-fires — a recurring job skips forward, a reminder is consumed as missed", async () => {
  const fires = [];
  const { jobs, rows, auditRows } = await makeJobs({ fire: async (job) => { fires.push(job); return { ok: true }; } });
  // A recurring job whose fire time is hours in the past (the hub was
  // down or asleep across it) — the resume tick skips FORWARD.
  await jobs.jobs.insertOne({
    _id: "job_down", memberId: "did:porch:alice", kind: "recurring", prompt: "recap",
    schedule: "every 1 hours", timezone: "America/New_York", active: true,
    nextRunAt: "2026-12-14T15:00:00.000Z", lastRunAt: "2026-12-14T14:00:00.000Z", missedAt: null,
    createdAt: NOW(), updatedAt: NOW(),
  });
  const beat = await jobs.tick(Date.UTC(2026, 11, 14, 18, 0));
  assert.equal(beat.fired, 0, "zero catch-up fires");
  assert.equal(beat.skipped, 1);
  assert.equal(rows[0].active, true);
  // The next occurrence computes from the resume moment, not the missed one.
  assert.equal(rows[0].nextRunAt, "2026-12-14T19:00:00.000Z");
  assert.ok(rows[0].missedAt, "the skip is stamped on the row");
  assert.ok(auditRows.some((row) => row.type === "job-skipped-missed" && row.detail.jobId === "job_down"));
  // And it still never fired late.
  assert.equal(fires.length, 0);

  // A one-shot reminder past its time is consumed as missed — never fired.
  const { jobs: one, rows: oneRows } = await makeJobs({ fire: async (job) => { fires.push(job); return {}; } });
  await one.jobs.insertOne({
    _id: "job_late", memberId: "did:porch:alice", kind: "reminder", prompt: "call",
    schedule: "2026-12-14T13:45", timezone: "America/New_York", active: true,
    nextRunAt: "2026-12-14T18:45:00.000Z", lastRunAt: null, missedAt: null,
    createdAt: NOW(), updatedAt: NOW(),
  });
  const late = await one.tick(Date.UTC(2026, 11, 14, 21, 0));
  assert.equal(late.fired, 0);
  assert.equal(oneRows[0].active, false);
  assert.ok(oneRows[0].missedAt);
  // Within the grace a due occurrence still fires at the first tick.
  const { jobs: tight } = await makeJobs({ fire: async (job) => { fires.push(job); return {}; } });
  await tight.jobs.insertOne({
    _id: "job_soon", memberId: "did:porch:alice", kind: "recurring", prompt: "soon",
    schedule: "every 1 hours", timezone: null, active: true,
    nextRunAt: "2026-12-14T17:59:59.000Z", lastRunAt: null, missedAt: null,
    createdAt: NOW(), updatedAt: NOW(),
  });
  const soonBeat = await tight.tick(Date.UTC(2026, 11, 14, 18, 0));
  assert.equal(soonBeat.fired, 1);
});

test("the fire seam unwired holds honestly (audited, never a fake fire)", async () => {
  const { jobs, auditRows } = await makeJobs({ fire: null });
  await jobs.jobs.insertOne({
    _id: "job_hold", memberId: "did:porch:alice", kind: "recurring", prompt: "work",
    schedule: "every 1 hours", timezone: null, active: true,
    nextRunAt: "2026-12-14T17:59:59.000Z", lastRunAt: null, missedAt: null,
    createdAt: NOW(), updatedAt: NOW(),
  });
  const beat = await jobs.tick(Date.UTC(2026, 11, 14, 18, 0));
  assert.equal(beat.fired, 1);
  assert.ok(auditRows.some((row) => row.type === "job-fire-failed" && row.outcome === "failed"));
});

test("job_schedule registers through the contract + gate composition (both assembly paths) and creates member-scoped jobs", async () => {
  // The contract descriptor of record (the one schema, the family gate).
  const descriptor = TOOL_CONTRACT_TOOLS.job_schedule;
  assert.equal(descriptor.gateKey, "jobs");

  // The no-home-surface assembly path: the family is declared when the
  // gate is on and the run creates the member's job.
  const hub = makeAgentHub({ admins: ["did:porch:admin"], now: EARLY_NOW });
  const token = hub.sign("did:porch:alice");
  const context = { memberId: "did:porch:alice" };
  const declared = (await hub.mod.toolRegistry.list(context)).map((tool) => tool.name);
  assert.equal(declared.includes("job_schedule"), true);

  const impl = createJobsTools({ jobs: hub.mod.jobsService });
  assert.equal(impl.length, 1);
  assert.equal(impl[0].name, "job_schedule");

  // A direct call through the gate seam creates an audited member-scoped job,
  // its provenance of record the conversation it was scheduled from
  // (PORCH-194 ac-7 — the tool authority's session).
  const created = await hub.mod.toolRegistry.execute("job_schedule", {
    kind: "reminder",
    prompt: "call mom",
    schedule: "2026-12-14T13:30",
    timezone: "America/New_York",
  }, { memberId: "did:porch:alice", scopes: [], sessionId: "cv_evening" });
  const answer = await created;
  assert.equal(answer?.job?.memberId, undefined, "the registry's answer carries the family projection");
  const listed = await hub.mod.jobsService.list("did:porch:alice");
  assert.equal(listed.length, 1);
  assert.equal(listed[0].prompt, "call mom");
  assert.equal(listed[0].timezone, "America/New_York");
  // The fire targets this originating conversation (the envelope law).
  const storeRow = await hub.mod.jobsService.jobs.findOne({ _id: listed[0].jobId });
  assert.equal(storeRow.conversationId, "cv_evening");
  assert.ok(token, "the vertical's token seam rides the fixture");

  // A bad schedule refuses plainly (nothing stores).
  await hub.mod.toolGateService.set({ actorDid: "did:porch:admin", toolKey: "jobs", enabled: false });
  const declaredAfter = (await hub.mod.toolRegistry.list(context)).map((tool) => tool.name);
  assert.equal(declaredAfter.includes("job_schedule"), false, "the disabled family never advertises");
  await assert.rejects(() => hub.mod.toolRegistry.execute("job_schedule", { kind: "reminder", prompt: "x", schedule: "2026-12-14T13:30" }, { memberId: "did:porch:alice", scopes: [] }), /switched off/);
  // The refusal stored nothing more (the member's own job of record stays).
  assert.equal((await hub.mod.jobsService.list("did:porch:alice")).length, 1);
});

test("the member jobs vertical rides the real REST surface, member-scoped throughout", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], now: EARLY_NOW });
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const call = async (path, { method = "GET", token = null, body = null } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const alice = hub.sign("did:porch:alice");
    const bob = hub.sign("did:porch:bob");

    // Unsigned refuses (the family's 401 law).
    assert.equal((await call("/me/jobs")).status, 401);

    // Alice's job of record rides the agent tool's service (direct create
    // here — the vertical manages it).
    const { job } = await hub.mod.jobsService.create({
      actorDid: "did:porch:alice",
      kind: "reminder",
      prompt: "bring the umbrella",
      schedule: "2026-12-14T12:30",
      timezone: "America/New_York",
    });

    const listed = await call("/me/jobs", { token: alice });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.jobs.length, 1);
    assert.equal(listed.body.jobs[0].prompt, "bring the umbrella");
    assert.equal(listed.body.jobs[0].timezone, "America/New_York");
    assert.ok(listed.body.serverNow);

    // Cross-member access refuses: resolve nothing (the 404 law).
    assert.equal((await call(`/me/jobs/${job._id}`, { method: "PUT", token: bob, body: { active: false } })).status, 404);
    assert.equal((await call(`/me/jobs/${job._id}`, { method: "DELETE", token: bob })).status, 404);

    // Pause and resume ride the management write; resume recomputes.
    const paused = await call(`/me/jobs/${job._id}`, { method: "PUT", token: alice, body: { active: false } });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.job.active, false);
    const resumed = await call(`/me/jobs/${job._id}`, { method: "PUT", token: alice, body: { active: true, timezone: "America/New_York" } });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.job.active, true);
    // The edit refusal renders plainly.
    const bad = await call(`/me/jobs/${job._id}`, { method: "PUT", token: alice, body: { schedule: "whenever it feels right" } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "E_JOB_SCHEDULE_INVALID");

    // The delete of record.
    const gone = await call(`/me/jobs/${job._id}`, { method: "DELETE", token: alice });
    assert.equal(gone.status, 200);
    assert.equal(gone.body.deleted, true);
  } finally {
    listener.close();
  }
});

test("the browser-timezone creation seam resolves the job's schedule in the member's zone", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], now: EARLY_NOW });
  hub.mod.jobsService.bindFire(async () => ({ settled: true }));
  await hub.mod.jobsService.create({
    actorDid: "did:porch:alice",
    kind: "reminder",
    prompt: "morning coffee",
    schedule: "2026-12-15T07:00", // wall clock in the member's zone
    timezone: "America/New_York",
  });
  const listed = await hub.mod.jobsService.list("did:porch:alice");
  // Dec 15 07:00 EST = 12:00 UTC — the hub computed the instant in the
  // member's zone, never a UTC-literal interpretation (which would be 07:00Z).
  assert.equal(listed[0].nextRunAt, "2026-12-15T12:00:00.000Z");
});
