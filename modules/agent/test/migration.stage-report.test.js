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
  assert.deepEqual(report.map((event) => `${event.phase}:${event.state}`), [
    "upload-and-detect:started",
    "upload-and-detect:complete",
    "map:started",
    "map:complete",
    "analyze-and-land:started",
    "analyze-and-land:complete",
  ]);
  // The routing key is the ACTOR's did — the owner wizard's channel — and
  // the subject member rides the envelope (routing only, never a name).
  for (const event of report) {
    assert.equal(event.did, ADMIN, "every stage envelope routes to the actor's own key");
    assert.equal(event.memberId, MEM);
    assert.equal(typeof event.at, "string");
  }
  // The detection verdict carries what detection actually found — never an
  // invented total.
  assert.equal(report[1].detail.sourceRuntime, "openclaw");
  assert.equal(report[1].detail.sessionsFound, 1);
  assert.equal(report[1].detail.entries, 2);
  // The map completion carries the single-session law's fact.
  assert.equal(report[3].detail.sessionsMapped, 1);
  assert.equal(report[3].detail.singleSessionToMain, true);
  // The landing completion carries the landed counts of record — exactly
  // what the row carries.
  assert.deepEqual(
    { sessions: report[5].detail.sessions, topics: report[5].detail.topics, entries: report[5].detail.entries },
    { sessions: result.counts.sessions ?? 1, topics: result.counts.topics, entries: result.counts.entries },
  );
  assert.equal(report[5].detail.topicsTitled > 0, true, "the landed topics carried titles from the analysis");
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
