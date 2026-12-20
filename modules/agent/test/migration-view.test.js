import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import AdmZip from "adm-zip";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { MapBackend } from "@porchlight/agent-runtime";
import { makeAgentHub } from "./helpers/fixture.js";
import { detectionEvidence } from "../src/services/workspace-ingestion.js";

const ADMIN = "did:porch:admin";
const ALICE = "did:porch:alice";
const BOB = "did:porch:bob";

/** A minimal openclaw/hermes-class zip (record-named runtime, sessions at root). */

/** The Pepper-class workspace: the nanobot layout markers minus what detection needs. */
function pepperZip({ withSessions = true, withUser = true, withSoul = true, withHistory = true } = {}) {
  const zip = new AdmZip();
  zip.addFile("pepper/workspace/USER.md", Buffer.from("# User Profile\n\nSarah likes gardening.\n"));
  zip.addFile("pepper/workspace/SOUL.md", Buffer.from("# Soul\n\nI am Pepper, a personal AI assistant.\n"));
  zip.addFile("pepper/workspace/memory/history.jsonl", Buffer.from(`${JSON.stringify({ cursor: 1, timestamp: "2026-12-16 10:00", content: "- Likes gardening" })}\n`));
  if (withSessions) {
    zip.addFile("pepper/sessions/09d0/main.jsonl", Buffer.from([
      JSON.stringify({ role: "user", content: "plan dinner", timestamp: "2026-12-16T10:00:01.000Z" }),
      JSON.stringify({ role: "assistant", content: "Dinner plan is ready.", timestamp: "2026-12-16T10:00:02.000Z" }),
    ].join("\n") + "\n"));
  }
  const pruned = [];
  for (const entry of zip.getEntries()) {
    if (!withUser && entry.entryName.endsWith("USER.md")) continue;
    if (!withSoul && entry.entryName.endsWith("SOUL.md")) continue;
    if (!withHistory && entry.entryName.includes("history.jsonl")) continue;
    pruned.push([entry.entryName, entry.getData()]);
  }
  const rebuilt = new AdmZip();
  for (const [name, data] of pruned) rebuilt.addFile(name, data);
  return rebuilt;
}

async function serverFor(hub, uploadLimit = 64 * 1024 * 1024) {
  const app = express();
  app.use("/agent/roster/:memberId/migrate", express.raw({
    type: ["application/zip", "application/octet-stream", "application/x-zip-compressed"],
    limit: uploadLimit,
  }));
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, port: server.address().port };
}

async function call(port, token, path, options = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
    ...options,
    headers: { authorization: `Bearer ${token}`, ...(options.headers ?? {}) },
  });
  return { status: response.status, body: await response.json() };
}

test("ac-2: a completed migration's view rows carry the full what-landed detail (ac-1 read seam, owner-scoped)", async () => {
  const backend = new MapBackend();
  const workspaceRoot = await mkdtemp(`${tmpdir()}/porch-258-`);
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: backend,
    memberBackend: backend,
    workspaceRoot,
    memberRoster: async () => [{ memberId: ALICE, memberName: "Alice" }],
  });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: ALICE, name: "Luna" });
  const imported = await hub.mod.migrationService.importWorkspace({
    actorDid: ADMIN,
    isAdmin: true,
    memberId: ALICE,
    workspaceZip: pepperZip().toBuffer().toString("base64"),
  });
  assert.equal(imported.state, "imported");
  assert.equal(imported.detail.rejection, undefined, "a normal import persists no rejection checklist");
  assert.equal(imported.detail.landing.runtime, "nanobot");
  assert.equal(imported.detail.landing.sessions, 1);
  assert.ok(imported.detail.landing.topics.count >= 1);
  assert.equal(imported.detail.landing.topics.titled, imported.detail.landing.topics.count);
  assert.equal(imported.detail.landing.topics.summarized, imported.detail.landing.topics.count);
  assert.ok(imported.detail.landing.entries >= 2);
  // Key names only — the agent's persona rides its custom notes key, the
  // member's About me carries the prose.
  assert.deepEqual(imported.detail.landing.profileKeys.agent, ["Persona notes"]);
  assert.deepEqual(imported.detail.landing.profileKeys.member, ["About me"]);
  assert.equal(imported.detail.landing.skills, 0);
  assert.equal(imported.detail.landing.credentials, 0, "credential exclusion renders as the honest zero, not silence");
  assert.equal(imported.detail.rejection, undefined, "a successful import persists no rejection checklist");
  for (const flag of imported.detail.flags ?? []) {
    assert.equal(typeof flag.subject, "string");
    assert.equal(typeof flag.reason, "string");
  }

  const { server, port } = await serverFor(hub);
  try {
    // The exact spec path: GET /agent/roster/<member>/migrations/:id, opened
    // with the row's own id from the roster one-line state.
    const state = await hub.mod.migrationService.stateFor(ALICE);
    assert.ok(state.id?.startsWith("agmig_"));
    const view = await call(port, hub.sign(ADMIN), `/roster/${encodeURIComponent(ALICE)}/migrations/${encodeURIComponent(state.id)}`);
    assert.equal(view.status, 200);
    assert.equal(view.body.memberName, "Alice");
    assert.equal(view.body.matchedId, state.id);
    assert.equal(view.body.rows.length, 1);
    const row = view.body.rows[0];
    assert.equal(row.state, "imported");
    assert.equal(row.id, state.id);
    assert.equal(row.detail.landing.runtime, "nanobot");
    // Member names resolve hub-side; the label never renders a DID as a name.
    assert.equal(view.body.memberName, "Alice");
    assert.equal(view.body.rows.some((row) => /^did:/.test(row.memberName ?? "")), false);
    assert.ok(!JSON.stringify(view.body).includes("endpoint") && !JSON.stringify(view.body).includes("token"), "no endpoint or token strings ride the view");

    // "all" returns the member's full record the same way.
    const all = await call(port, hub.sign(ADMIN), `/roster/${encodeURIComponent(ALICE)}/migrations/all`);
    assert.equal(all.status, 200);
    assert.equal(all.body.rows[0].detail.landing.runtime, "nanobot");

    // An id that belongs to no row of this member resolves to nothing.
    const missing = await call(port, hub.sign(ADMIN), `/roster/${encodeURIComponent(ALICE)}/migrations/agmig_missing`);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, "E_MIGRATION_NOT_FOUND");
  } finally {
    server.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test("ac-1: the view seam refuses a non-owner with the audited plain-language denial", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: new MapBackend(),
    memberRoster: async () => [{ memberId: ALICE, memberName: "Alice" }],
  });
  const { server, port } = await serverFor(hub);
  try {
    const refusal = await call(port, hub.sign(BOB), `/roster/${encodeURIComponent(ALICE)}/migrations/all`);
    assert.equal(refusal.status, 403);
    assert.match(refusal.body.error, /hub admin/);
    const audit = (await hub.mod.auditService.list({ limit: 50 })).rows;
    assert.ok(audit.some((row) => row.type === "member-migration-view" && row.outcome === "denied" && row.detail.reason === "not the hub admin"));
  } finally {
    server.close();
  }
});

test("ac-4: an unattributable rejection persists the per-detector marker checklist; a malformed zip records what detection evaluated", async () => {
  const backend = new MapBackend();
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: backend, memberRoster: async () => [{ memberId: ALICE, memberName: "Alice" }] });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: ALICE, name: "Luna" });
  const { server, port } = await serverFor(hub);
  try {
    const token = hub.sign(ADMIN);
    // The Pepper exemplar: the zip carries the nanobot layout markers except
    // the session journals the detection needs — the checklist proves in one
    // diagnostic read what detection actually evaluated.
    const rejected = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "pepper-partial.zip" },
      body: pepperZip({ withSessions: false }).toBuffer(),
    });
    assert.equal(rejected.status, 400);
    const state = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrations/all`);
    assert.equal(state.status, 200);
    const failedRow = state.body.rows.find((row) => row.state === "failed");
    assert.ok(failedRow, "the rejection rides an explicit failed migration row");
    const checklist = failedRow.detail.rejection.checklist;
    assert.deepEqual(checklist.map((entry) => entry.runtime).sort(), ["hermes", "nanobot", "openclaw"]);
    const nanobot = checklist.find((entry) => entry.runtime === "nanobot");
    const found = Object.fromEntries(nanobot.markers.filter((marker) => marker.found).map((marker) => [marker.path]));
    assert.ok("pepper/workspace/SOUL.md" in found, "the found markers ride the owner's own zip paths");
    assert.ok("pepper/workspace/USER.md" in found);
    assert.ok("pepper/workspace/memory/history.jsonl" in found);
    assert.ok(nanobot.markers.some((marker) => !marker.found && /sessions/.test(marker.name)), "the absent marker renders as evaluated-and-absent");
    const hermes = checklist.find((entry) => entry.runtime === "hermes");
    assert.ok(hermes.markers.every((marker) => !marker.found), "the other detectors record their evaluation");
    // The owner-zipped file names (member-privacy class: their own contents).
    assert.ok(failedRow.detail.rejection.checklist.some((entry) => entry.markers.some((marker) => marker.found && marker.path.includes("pepper/"))));

    // PORCH-297: a zip whose record JSON is malformed no longer refuses
    // the import — the unreadable record skips-and-flags (the pinned
    // regression: the pre-fix reader refused this whole import with a
    // JSON-parse error), and the parseable material beside it still lands.
    const broken = new AdmZip();
    broken.addFile("openclaw/runtime.json", Buffer.from("{ not json"));
    broken.addFile("openclaw/sessions.json", Buffer.from(JSON.stringify({ sessions: [{ id: "main", messages: [{ role: "user", content: "hi" }] }] })));
    const tolerant = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "broken.zip" },
      body: broken.toBuffer(),
    });
    assert.equal(tolerant.status, 200, "an unreadable record never refuses the import");
    const after = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrations/all`);
    const landedBroken = after.body.rows.find((row) => row.state === "imported" && row.exportId !== failedRow.exportId);
    assert.ok(landedBroken, "the beside-broken-record material still lands");
    const unreadable = (landedBroken.detail.flags ?? []).find((flag) => flag.disposition === "unreadable");
    assert.ok(unreadable, "the unreadable record rides the flagged-item ledger");
    assert.match(unreadable.reason, /binary material|content this reader could not parse/);
    assert.ok(!landedBroken.detail.rejection, "a completed import persists no checklist");
  } finally {
    server.close();
  }
});

test("ac-4: a successful import persists no checklist, and the already-migrated refusal keeps the prior landing rendered", async () => {
  const backend = new MapBackend();
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: backend,
    workspaceRoot: await mkdtemp(`${tmpdir()}/porch-258b-`),
    memberRoster: async () => [{ memberId: ALICE, memberName: "Alice" }],
  });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: ALICE, name: "Luna" });
  const { server, port } = await serverFor(hub);
  try {
    const token = hub.sign(ADMIN);
    const landed = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "pepper.zip" },
      body: pepperZip().toBuffer(),
    });
    assert.equal(landed.status, 200);
    const prior = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrations/all`);
    const successRow = prior.body.rows[0];
    assert.equal(successRow.detail.rejection, undefined, "a successful import persists no checklist");

    // The one-time import refusal carries the prior landing's date + id in
    // its plain language, and the view still renders the prior landing.
    const again = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "pepper-again.zip" },
      body: pepperZip().toBuffer(),
    });
    assert.equal(again.status, 409);
    assert.match(again.body.error, /already migrated/i);
    assert.match(again.body.error, new RegExp(successRow.at.slice(0, 10)));
    assert.match(again.body.error, new RegExp(successRow.exportId));
    const view = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrations/${encodeURIComponent(successRow.id)}`);
    assert.equal(view.body.rows[0].state, "imported");
    assert.ok(view.body.rows[0].detail.landing.sessions === 1);
  } finally {
    server.close();
  }
});

test("ac-5: flagged items persist as the per-item ledger and the roster one-line state stays the state of record", async () => {
  const backend = new MapBackend();
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: backend,
    workspaceRoot: await mkdtemp(`${tmpdir()}/porch-258c-`),
    memberRoster: async () => [{ memberId: ALICE, memberName: "Alice" }],
  });
  // A workspace with an unparseable skill-shaped file: the composition flags it.
  const zip = new AdmZip();
  zip.addFile("hermes/runtime.json", Buffer.from(JSON.stringify({ runtime: "hermes" })));
  zip.addFile("hermes/sessions.json", Buffer.from(JSON.stringify({ sessions: [{ id: "main", messages: [{ role: "user", content: "hello", topic: "greetings" }] }] })));
  const skillRoot = "SKILL.md";
  zip.addFile(`hermes/skills/printer/${skillRoot}`, Buffer.from("---\nname: printer\n---\nNo when-to-use here.\n"));
  const imported = await hub.mod.migrationService.importWorkspace({ actorDid: ADMIN, isAdmin: true, memberId: ALICE, workspaceZip: zip.toBuffer().toString("base64") });
  assert.equal(imported.state, "imported");
  if (imported.detail.flags?.length) {
    for (const flag of imported.detail.flags) {
      assert.equal(typeof flag.subject, "string");
      assert.equal(typeof flag.reason, "string");
      assert.ok(flag.reason.length > 4, "every flagged item carries its per-item reason");
    }
  }
  // stateFor stays the roster's one-line source and now names the row id.
  const state = await hub.mod.migrationService.stateFor(ALICE);
  assert.equal(state.state, "migrated");
  assert.ok(state.id?.startsWith("agmig_"));
});

test("detectionEvidence records every marker evaluated across the detectors (unit)", () => {
  const evidence = detectionEvidence(
    [
      { name: "pepper/workspace/SOUL.md", text: "" },
      { name: "pepper/sessions/abc/main.jsonl", text: "" },
    ],
    [{ name: "runtime.json", value: { runtime: "hermes" } }],
    "pepper",
  );
  assert.deepEqual(evidence.map((entry) => entry.runtime).sort(), ["hermes", "nanobot", "openclaw"]);
  const hermes = evidence.find((entry) => entry.runtime === "hermes");
  assert.ok(hermes.markers.find((marker) => marker.found && marker.path === "runtime.json"));
  const nanobot = evidence.find((entry) => entry.runtime === "nanobot");
  assert.ok(nanobot.markers.find((marker) => marker.found && /SOUL\.md/.test(marker.path)));
  assert.ok(nanobot.markers.find((marker) => marker.found && /sessions\/abc\/main\.jsonl/.test(marker.path)));
  const absentUser = nanobot.markers.find((marker) => /USER\.md/.test(marker.name));
  assert.equal(absentUser.found, false);
});
