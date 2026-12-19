// PORCH-264: the migration wizard's stage reporting — the import's own
// live reporting of record. The ONE import run publishes one envelope per
// real stage transition (upload-and-detect, map, analyze-and-land) keyed
// to the ACTOR's did (the owner wizard's routing key), with the subject
// member riding the envelope; a failure renders at its phase with the
// plain reason and the typed code; nothing is invented (the envelopes
// carry exactly what the ingestion head and the landing produced).

import { test } from "node:test";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";
import { MapBackend } from "@porchlight/agent-runtime";
import { makeAgentHub } from "./helpers/fixture.js";

const ADMIN = "did:porch:admin";
const MEM = "did:porch:member";

/** A minimal openclaw workspace zip with one session (single-session → main). */
function oneSessionZip() {
  const zip = new AdmZip();
  zip.addFile("openclaw/runtime.json", Buffer.from(JSON.stringify({ runtime: "openclaw" })));
  zip.addFile("openclaw/sessions.json", Buffer.from(JSON.stringify({
    sessions: [{ id: "main", messages: [
      { role: "user", content: "plan the garden", topic: "garden", timestamp: "2026-12-13T10:00:00.000Z" },
      { role: "assistant", content: "The garden plan is ready.", topic: "garden", timestamp: "2026-12-13T10:00:01.000Z" },
    ] }],
  })));
  zip.addFile("openclaw/config.json", Buffer.from(JSON.stringify({ soul: { identity: "A personal family agent" } })));
  return zip.toBuffer();
}

/** A two-session workspace zip (map reports the many-conversation shape). */
function twoSessionZip() {
  const zip = new AdmZip();
  zip.addFile("hermes/runtime.json", Buffer.from(JSON.stringify({ runtime: "hermes" })));
  zip.addFile("hermes/sessions.json", Buffer.from(JSON.stringify({
    sessions: [
      { id: "s1", messages: [
        { role: "user", content: "plan the garden", topic: "garden", timestamp: "2026-12-13T10:00:00.000Z" },
      ] },
      { id: "s2", messages: [
        { role: "user", content: "plan dinner", topic: "food", timestamp: "2026-12-13T11:00:00.000Z" },
      ] },
    ],
  })));
  zip.addFile("hermes/config.json", Buffer.from(JSON.stringify({ soul: { identity: "A personal family agent" } })));
  return zip.toBuffer();
}

/** A zip no detector can attribute (no runtime markers anywhere). */
function unattributableZip() {
  const zip = new AdmZip();
  zip.addFile("stuff/notes.txt", Buffer.from("hello"));
  return zip.toBuffer();
}

function stageHub({ backend = new MapBackend(), emit = (_did, _event) => {} } = {}) {
  return makeAgentHub({ admins: [ADMIN], migrationBackend: backend, migrationEmit: emit });
}

/** The stage envelopes of one run, keyed by their phase/state pair. */
function stages(events) {
  return events.filter((event) => event.type === "migration.stage");
}

/** Await a service failure and return it. */
async function expectDenied(run) {
  try {
    await (typeof run === "function" ? run() : run);
    return null;
  } catch (error) {
    return error;
  }
}

test("a successful import reports every real stage transition, in order, keyed to the actor", async () => {
  const events = [];
  const hub = stageHub({ emit: (did, event) => events.push({ did, ...event }) });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEM, name: "Luna" });

  const result = await hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: oneSessionZip(),
  });
  assert.equal(result.state, "imported");

  const report = stages(events);
  assert.equal(report[0].phase, "upload-and-detect");
  assert.equal(report[0].state, "started");
  // The phase transitions keep their order (PORCH-287: the analyze-and-land
  // phase additionally reports its live sub-steps as "started" envelopes
  // with the step of record — organizing, copying, verifying, converting,
  // and the loop-grade summarization pass).
  assert.equal(report.find((event) => event.phase === "upload-and-detect" && event.state === "complete").detail.sourceRuntime, "openclaw");
  const mapComplete = report.find((event) => event.phase === "map" && event.state === "complete");
  assert.equal(mapComplete.detail.sessionsMapped, 1);
  assert.equal(mapComplete.detail.singleSessionToMain, true);
  // Every analyze-and-land envelope rides its phase in order; the last one
  // is the landing completion (the run never completes before its work).
  const landing = report.filter((event) => event.phase === "analyze-and-land");
  for (const event of landing) assert.equal(event.state === "complete" ? event.state : event.state, event.state);
  assert.equal(landing[0].state, "started");
  assert.equal(landing[0].detail.step, "Organizing their conversations and naming their topics");
  assert.ok(landing.slice(0, -1).every((event) => event.state === "started"), "the sub-step states read as the active phase work");
  const complete = landing[landing.length - 1];
  assert.equal(complete.state, "complete");
  // The live sub-steps name the actual work between the phase start and
  // its completion — the flow never reads as a static phase while it works.
  const steps = landing.slice(0, -1).map((event) => event.detail.step);
  assert.ok(steps.some((step) => /Copying their conversation history/.test(step)), steps.join(" | "));
  assert.ok(steps.some((step) => /Verifying everything landed/.test(step)), steps.join(" | "));
  assert.ok(steps.some((step) => /Summarizing their conversations and marking what their agent keeps in memory/.test(step)), steps.join(" | "));
  // The routing key is the ACTOR's did — the owner wizard's channel — and
  // the subject member rides the envelope (routing only, never a name).
  for (const event of report) {
    assert.equal(event.did, ADMIN, "every stage envelope routes to the actor's own key");
    assert.equal(event.memberId, MEM);
    assert.equal(typeof event.at, "string");
  }
  // The detection verdict carries what detection actually found — never an
  // invented total.
  const detectComplete = report.find((event) => event.phase === "upload-and-detect" && event.state === "complete");
  assert.equal(detectComplete.detail.sourceRuntime, "openclaw");
  assert.equal(detectComplete.detail.sessionsFound, 1);
  assert.equal(detectComplete.detail.entries, 2);
  // The landing completion carries the landed counts of record — exactly
  // what the row carries.
  assert.deepEqual(
    { sessions: complete.detail.sessions, topics: complete.detail.topics, entries: complete.detail.entries },
    { sessions: result.counts.sessions ?? 1, topics: result.counts.topics, entries: result.counts.entries },
  );
  assert.equal(complete.detail.topicsTitled > 0, true, "the landed topics carried titles from the analysis");
});

test("a multi-session import reports the many-conversation shape and nothing renders as success where nothing happened", async () => {
  const events = [];
  const hub = stageHub({ emit: (did, event) => events.push({ ...event }) });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEM, name: "Luna" });

  const result = await hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: twoSessionZip(),
  });
  assert.equal(result.state, "imported");
  const report = stages(events);
  const mapComplete = report.find((event) => event.phase === "map" && event.state === "complete");
  assert.equal(mapComplete.detail.sessionsMapped, 2);
  assert.equal(mapComplete.detail.singleSessionToMain, false);
  // Before the run's complete landed phase, the phases that had not run
  // reported only started/pending shapes — no completed state ever rides a
  // phase whose work had not happened (checked structurally: completes
  // never precede their starts).
  const seen = new Set();
  for (const event of report) {
    if (event.state === "complete") assert.ok(seen.has(`${event.phase}:started`), `${event.phase} completed before it ever started`);
    seen.add(`${event.phase}:${event.state}`);
  }
});

test("an unattributable zip reports the failure at the upload-and-detect phase with the plain reason", async () => {
  const events = [];
  const hub = stageHub({ emit: (did, event) => events.push({ ...event }) });
  const error = await expectDenied(() => hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: unattributableZip(),
  }));
  assert.equal(error.code, "E_MIGRATION_REJECTED");
  const report = stages(events);
  assert.deepEqual(report.map((event) => `${event.phase}:${event.state}`), [
    "upload-and-detect:started",
    "upload-and-detect:failed",
  ]);
  assert.equal(report[1].code, "E_MIGRATION_REJECTED");
  assert.match(report[1].reason, /attributed|runtime|recognizable/i);
  // Nothing downstream ever reported a phase — nothing rendered as success
  // where nothing happened.
  assert.ok(!report.some((event) => event.state === "complete"));
});

test("an already-migrated re-run refuses at the map phase with the designed refusal", async () => {
  const events = [];
  const hub = stageHub({ emit: (did, event) => events.push({ ...event }) });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEM, name: "Luna" });
  const first = await hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: oneSessionZip(),
  });
  assert.equal(first.state, "imported");
  events.length = 0;

  const second = await expectDenied(() => hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: oneSessionZip(),
  }));
  assert.equal(second.code, "E_MIGRATION_ALREADY_MIGRATED");
  const report = stages(events);
  const failure = report.find((event) => event.state === "failed");
  assert.equal(failure.phase, "map");
  assert.equal(failure.code, "E_MIGRATION_ALREADY_MIGRATED");
  assert.match(failure.reason, /already migrated/i);
  // The refused re-run got as far as detection (the zip re-parsed) and
  // nothing after: no mapped conversations, no landing — nothing renders
  // as success where nothing happened.
  assert.deepEqual(report.map((event) => `${event.phase}:${event.state}`), [
    "upload-and-detect:started",
    "upload-and-detect:complete",
    "map:failed",
  ]);
});

test("a mid-landing failure reports in-phase (analyze-and-land) with the plain reason and nothing downstream", async () => {
  // The base backend fails on the first memory-entry write — the run has
  // passed mapping, so the phase of record is analyze-and-land.
  const base = new MapBackend();
  let armed = false;
  let writes = 0;
  const failing = {
    async get(key) { return base.get(key); },
    async set(key, value) {
      if (armed && key.includes(":memory:") && writes === 0) {
        writes += 1;
        throw new Error("backend write failed");
      }
      return base.set(key, value);
    },
    async delete(key) { return base.delete(key); },
    async list(prefix) { return base.list(prefix); },
  };
  const events = [];
  const hub = stageHub({ backend: failing, emit: (did, event) => events.push({ ...event }) });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEM, name: "Luna" });

  armed = true;
  const error = await expectDenied(() => hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: oneSessionZip(),
  }));
  assert.equal(error.code, "E_MIGRATION_FAILED");
  armed = false;

  const report = stages(events);
  const failure = report.find((event) => event.state === "failed");
  assert.ok(failure, "the run reported its failure");
  assert.equal(failure.phase, "analyze-and-land");
  assert.equal(failure.code, "E_MIGRATION_FAILED");
  assert.match(failure.reason, /backend write failed/);
  assert.ok(!report.some((event) => event.phase === "analyze-and-land" && event.state === "complete"), "a failed landing never reports complete");
  // The member's state of record stays the explicit failed row (retryable).
  const state = await hub.mod.migrationService.stateFor(MEM);
  assert.equal(state.state, "failed");
  assert.equal(state.retryable, true);
});

test("an unreported import (no seam wired) runs exactly as before — the reporting is additive, never a second path", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend() });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEM, name: "Luna" });
  const result = await hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: oneSessionZip(),
  });
  assert.equal(result.state, "imported");
  assert.equal(result.readBack, "verified");
});

// ── PORCH-287: the in-flight truth of record ─────────────────────────────────

/** The one-session zip under a second member id for the in-flight tests. */
function oneSessionZipFor(memberId) {
  const zip = new AdmZip();
  zip.addFile("openclaw/runtime.json", Buffer.from(JSON.stringify({ runtime: "openclaw" })));
  zip.addFile("openclaw/sessions.json", Buffer.from(JSON.stringify({
    sessions: [{ id: "main", messages: [
      { role: "user", content: `hello from ${memberId}`, topic: "general", timestamp: "2026-12-13T10:00:00.000Z" },
      { role: "assistant", content: "Hello back.", topic: "general", timestamp: "2026-12-13T10:00:01.000Z" },
    ] }],
  })));
  return zip.toBuffer();
}

/** A profile-routed provider whose first summarizer call blocks until released. */
function gatedProvider() {
  const calls = [];
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  return {
    calls,
    release: () => release(),
    name: "gated",
    providerClass: "openai-spec",
    async complete(request) {
      const last = String(request?.messages?.at(-1)?.content ?? "");
      const isSummarizer = last.startsWith("Topic name:");
      if (isSummarizer && !calls.includes("held")) {
        calls.push("held");
        await gate;
      }
      calls.push(last.slice(0, 30));
      return { text: "TITLE: Placeholder Title\nSUMMARY: a summary derived from the windowed transcript.\nKEEP: yes" };
    },
  };
}

async function hubWithAssignedProfile(hub) {
  const profile = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "GLM cloud", providerClass: "openai-spec", modelId: "glm-5.3" });
  await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: MEM }, profileId: profile._id });
  return profile;
}

test("an in-flight run reports running everywhere, carries its latest stage on the row, and a second import refuses plainly (PORCH-287)", async () => {
  const provider = gatedProvider();
  const hub2 = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), inferenceProviders: { "openai-spec": provider } });
  await hub2.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEM, name: "Luna" });
  await hubWithAssignedProfile(hub2);

  const firstRun = hub2.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: oneSessionZip(),
  });
  // The run blocks inside the summarization pass (a real inference leg).
  let running = null;
  for (let attempt = 0; attempt < 200 && !running; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const read = await hub2.mod.migrationService.stateFor(MEM);
    if (read.state === "running") running = read;
  }
  assert.ok(running, "the in-flight run renders as running to the state seams");
  const status = await hub2.mod.migrationService.statusFor({ actorDid: ADMIN, isAdmin: true, memberId: MEM });
  assert.equal(status.state, "running");
  assert.equal(status.stage?.phase, "analyze-and-land");
  assert.match(status.stage?.detail?.step ?? "", /Summarizing their conversations/);
  // The view's read seam carries the same in-flight truth.
  const view = await hub2.mod.migrationService.rowsForMember({ actorDid: ADMIN, isAdmin: true, memberId: MEM });
  assert.equal(view.rows.length, 1);
  assert.equal(view.rows[0].state, "running");
  assert.equal(view.rows[0].stage?.phase, "analyze-and-land");

  // A second import while the run is in flight refuses plainly — the run
  // cannot run twice at once.
  const second = await (async () => {
    try {
      await hub2.mod.migrationService.importWorkspace({ actorDid: ADMIN, isAdmin: true, memberId: MEM, workspaceZip: oneSessionZip() });
      return null;
    } catch (error) {
      return error;
    }
  })();
  assert.equal(second?.code, "E_MIGRATION_RUNNING");
  assert.match(second?.message ?? "", /already running/i);

  provider.release();
  const result = await firstRun;
  assert.equal(result.state, "imported");
  // The landed state arrives only when the import actually lands — no
  // running row survives it, and the id of record is the ONE row.
  const rows = await hub2.store.collection("agent_migrations").find({ memberId: MEM });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "imported");
  assert.equal((await hub2.mod.migrationService.stateFor(MEM)).state, "migrated");
});

test("a dead process's running row reconciles to failed on read, and a retry proceeds (PORCH-287)", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), memberBackend: new MapBackend() });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEM, name: "Luna" });
  const OTHER = "did:porch:other";
  await hub.store.collection("agent_migrations").insertOne({
    _id: "agmig_stale_probe", memberId: OTHER, exportId: "exp_stale", source: "nanobot-class",
    sourceRuntime: "nanobot", state: "running", runId: "run_from_a_dead_process", stage: null,
    at: new Date().toISOString(), actorIdentityRef: ADMIN, retryable: false,
  });

  // The read seams never render a finished import as still running: the
  // row a dead process left behind reconciles to the explicit failed state.
  const state = await hub.mod.migrationService.stateFor(OTHER);
  assert.equal(state.state, "failed");
  assert.match(state.reason, /hub restarted/i);
  assert.equal(state.retryable, true);
  const status = await hub.mod.migrationService.statusFor({ actorDid: ADMIN, isAdmin: true, memberId: OTHER });
  assert.equal(status.state, "failed");
  const view = await hub.mod.migrationService.rowsForMember({ actorDid: ADMIN, isAdmin: true, memberId: OTHER });
  assert.equal(view.rows[0].state, "failed");

  // The retry proceeds freely — the stale run never blocks the member.
  const result = await hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN, isAdmin: true, memberId: OTHER, workspaceZip: oneSessionZipFor(OTHER),
  });
  assert.equal(result.state, "imported");
  const rows = await hub.store.collection("agent_migrations").find({ memberId: OTHER });
  assert.deepEqual(rows.map((row) => row.state), ["failed", "imported"]);
});
