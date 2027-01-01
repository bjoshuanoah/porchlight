import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import AdmZip from "adm-zip";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntime, MapBackend, PROVIDER_CLASSES } from "@porchlight/agent-runtime";
import { DEFAULT_WORKSPACE_UPLOAD_LIMIT_BYTES } from "@porchlight/shared";
import { makeAgentHub } from "./helpers/fixture.js";

const ADMIN = "did:porch:admin";
const ALICE = "did:porch:alice";
const BOB = "did:porch:bob";

function workspaceZip(runtime = "openclaw", sessions = [{ id: "main", messages: [
  { role: "user", content: "plan the garden", topic: "garden", timestamp: "2026-12-13T10:00:00.000Z" },
  { role: "assistant", content: "The garden plan is ready.", topic: "garden", timestamp: "2026-12-13T10:00:01.000Z" },
] }], layout = "folder") {
  const zip = new AdmZip();
  const prefix = layout === "contents" ? "" : `${runtime}/`;
  zip.addFile(`${prefix}runtime.json`, Buffer.from(JSON.stringify({ runtime })));
  zip.addFile(`${prefix}sessions.json`, Buffer.from(JSON.stringify({ sessions })));
  zip.addFile(`${prefix}config.json`, Buffer.from(JSON.stringify({ soul: { identity: "A personal family agent" } })));
  return zip.toBuffer().toString("base64");
}
function nanobotWorkspaceZip(layout = "folder", sessions = 2) {
  const zip = new AdmZip();
  const prefix = layout === "contents" ? "" : "pepper/";
  zip.addFile(`${prefix}config.json`, Buffer.from(JSON.stringify({ agents: { defaults: { model: "local" } } })));
  zip.addFile(`${prefix}workspace/SOUL.md`, Buffer.from("# Soul\n\nI am Pepper, a personal AI assistant.\n\n## Core Principles\n\n- Be helpful.\n- Be honest.\n"));
  zip.addFile(`${prefix}workspace/USER.md`, Buffer.from("# User Profile\n\nSarah likes gardening.\n"));
  zip.addFile(`${prefix}workspace/memory/history.jsonl`, Buffer.from(`${JSON.stringify({ cursor: 1, timestamp: "2026-12-16 10:00", content: "- Likes gardening" })}\n`));
  const sessionRoot = `${prefix}sessions/09d0653ecdf9f1503dd7c1df625b7583/`;
  const rows = [
    { file: "main.jsonl", text: "plan the garden", reply: "The garden plan is ready." },
    { file: "evening.jsonl", text: "plan dinner", reply: "Dinner plan is ready." },
  ];
  for (const [index, row] of rows.slice(0, sessions).entries()) {
    zip.addFile(`${sessionRoot}${row.file}`, Buffer.from([
      JSON.stringify({ _type: "metadata", key: `web:${row.file}`, created_at: `2026-12-16T${String(10 + index).padStart(2, "0")}:00:00.000Z` }),
      JSON.stringify({ role: "user", content: row.text, timestamp: `2026-12-16T${String(10 + index).padStart(2, "0")}:00:01.000Z` }),
      JSON.stringify({ role: "assistant", content: row.reply, timestamp: `2026-12-16T${String(10 + index).padStart(2, "0")}:00:02.000Z` }),
    ].join("\n") + "\n"));
  }
  return zip.toBuffer();
}

async function serverFor(hub, uploadLimit = DEFAULT_WORKSPACE_UPLOAD_LIMIT_BYTES) {
  const app = express();
  app.use("/agent/roster/:memberId/migrate", express.raw({
    type: ["application/zip", "application/octet-stream", "application/x-zip-compressed"],
    limit: uploadLimit,
  }));
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  app.use((error, req, res, next) => {
    if (req.path.endsWith("/migrate") && error?.type === "entity.too.large") {
      // PORCH-298: the hub's earned over-cap refusal verbatim — the cap's
      // CONFIGURED number named, nothing imported, hub-side configurable;
      // "choose a smaller zip" and cache-pruning advice render never.
      const limitMiB = Math.ceil(uploadLimit / (1024 * 1024));
      return res.status(413).json({ error: `This workspace zip is larger than the hub upload limit of ${limitMiB} MiB — nothing was imported. The member's whole workspace zips as it stands, transient caches and everything included: the hub cleans up and only imports what's necessary, then deletes the zip. The upload limit itself is configurable on the hub side.`, code: "E_MIGRATION_UPLOAD_TOO_LARGE" });
    }
    return next(error);
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, port: server.address().port };
}

async function call(port, token, path, options = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
    ...options,
    headers: { authorization: `Bearer ${token}`, ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers ?? {}) },
  });
  return { status: response.status, body: await response.json() };
}

test("owner roster projects every member, joins the running profile and migration state, and refuses non-owner reads", async () => {
  const backend = new MapBackend();
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: backend,
    memberRoster: async () => [
      { memberId: ALICE, memberName: "Alice" },
      { memberId: BOB, memberName: "Bob" },
    ],
  });
  const profile = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Local family model", providerClass: "local-server", modelId: "family-model" });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: ALICE, name: "Luna" });
  await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: ALICE }, profileId: profile._id });
  const listed = await hub.mod.rosterService.list({ actorDid: ADMIN, isAdmin: true });
  assert.deepEqual(listed.rows.map((row) => ({ memberName: row.memberName, agentName: row.agentName, profileName: row.profileName, migration: row.migrationState.state })), [
    { memberName: "Alice", agentName: "Luna", profileName: "Local family model", migration: "not-migrated" },
    { memberName: "Bob", agentName: null, profileName: null, migration: "not-migrated" },
  ]);
  assert.equal(listed.rows[1].profileState, "unassigned");

  const signed = hub.sign(ADMIN);
  const memberSigned = hub.sign(BOB);
  const { server, port } = await serverFor(hub);
  try {
    const refusal = await call(port, memberSigned, "/roster");
    assert.equal(refusal.status, 403);
    const renameRefusal = await call(port, memberSigned, `/roster/${encodeURIComponent(BOB)}/name`, { method: "PUT", body: JSON.stringify({ name: "Nope" }) });
    assert.equal(renameRefusal.status, 403);
    const migrationRefusal = await call(port, memberSigned, `/roster/${encodeURIComponent(BOB)}/migrate`, { method: "POST", body: JSON.stringify({ workspaceZip: "not-read" }) });
    assert.equal(migrationRefusal.status, 403);
    assert.match(refusal.body.error, /hub admin|owner/i);
    const read = await call(port, signed, "/roster");
    assert.equal(read.status, 200);
    assert.equal(read.body.rows[0].memberName, "Alice");
    assert.ok(!JSON.stringify(read.body).includes("endpoint"));
    assert.ok(!JSON.stringify(read.body).includes("token"));
  } finally {
    server.close();
  }
});

test("effective-profile composition (PORCH-333): the roster row names the member's own assignment winner and the type-default inheritance — override wins, clearing restores inheritance, unassigned stays explicit", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberRoster: async () => [
      { memberId: ALICE, memberName: "Alice" },
      { memberId: BOB, memberName: "Bob" },
      { memberId: "did:porch:carol", memberName: "Carol" },
    ],
  });
  const premium = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Premium cloud", providerClass: "openai-spec", modelId: "sol-6.2" });
  const local = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Local family", providerClass: "local-server", modelId: "family-model" });
  // The personal-agent type default: every member without their own rides it.
  const typeDefault = await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: local._id });
  // Alice carries her own override — it wins over the type default.
  const override = await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: ALICE }, profileId: premium._id });
  const listed = await hub.mod.rosterService.list({ actorDid: ADMIN, isAdmin: true });
  const byMember = new Map(listed.rows.map((row) => [row.memberName, row]));
  assert.deepEqual(byMember.get("Alice").effectiveProfile, { name: "Premium cloud", state: "assigned" }, "the member-specific assignment wins over the personal-agent default");
  assert.deepEqual(byMember.get("Bob").effectiveProfile, { name: "Local family", state: "household-default" }, "an inheriting member renders the type default with its source");
  assert.deepEqual(byMember.get("Carol").effectiveProfile, { name: "Local family", state: "household-default" });

  // Clearing the override: inheritance restores live (the same compose).
  await hub.mod.assignmentService.revoke({ actorDid: ADMIN, isAdmin: true, assignmentId: override._id });
  const afterClear = await hub.mod.rosterService.list({ actorDid: ADMIN, isAdmin: true });
  assert.deepEqual(afterClear.rows.find((row) => row.memberName === "Alice").effectiveProfile, { name: "Local family", state: "household-default" }, "removing the override restores the household inheritance");

  // Clearing the type default too: every member renders the explicit unassigned state.
  await hub.mod.assignmentService.revoke({ actorDid: ADMIN, isAdmin: true, assignmentId: typeDefault._id });
  const afterDefaultClear = await hub.mod.rosterService.list({ actorDid: ADMIN, isAdmin: true });
  for (const row of afterDefaultClear.rows) {
    assert.deepEqual(row.effectiveProfile, { name: null, state: "unassigned" });
  }
  const sweep = JSON.stringify(afterDefaultClear);
  assert.ok(!sweep.includes("endpoint"), "no endpoint strings ride the projection");
  assert.ok(!sweep.includes("token"), "no token strings ride the projection");
});

test("owner roster rename uses the live entity event and audit path, while assignment remains the existing assignment route", async () => {
  const events = [];
  const hub = makeAgentHub({ admins: [ADMIN], memberRoster: async () => [{ memberId: ALICE, memberName: "Alice" }], conversationEmit: (_memberId, event) => events.push(event) });
  const profile = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family model", providerClass: "native-mlx", modelId: "family" });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: ALICE, name: "Luna" });
  const { server, port } = await serverFor(hub);
  try {
    const token = hub.sign(ADMIN);
    const assigned = await call(port, token, "/assignments", { method: "POST", body: JSON.stringify({ target: { memberId: ALICE }, profileId: profile._id }) });
    assert.equal(assigned.status, 200);
    const renamed = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/name`, { method: "PUT", body: JSON.stringify({ name: "Nova" }) });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.name, "Nova");
    assert.ok(events.some((event) => event.type === "agent.renamed" && event.agent?.name === "Nova"));
    const audit = (await hub.mod.auditService.list({ limit: 50 })).rows;
    assert.ok(audit.some((row) => row.type === "agent-renamed" && row.detail.to === "Nova"));
  } finally {
    server.close();
  }
});

test("owner zip migration detects runtime, maps sessions, lands topic analysis, isolates bad workspaces, and retains no zip", async () => {
  const backend = new MapBackend();
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: backend, memberRoster: async () => [{ memberId: ALICE, memberName: "Alice" }] });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: ALICE, name: "Luna" });
  const { server, port } = await serverFor(hub);
  try {
    const token = hub.sign(ADMIN);
    const migrated = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "alice-openclaw.zip" },
      body: Buffer.from(workspaceZip("openclaw", [
        { id: "morning", messages: [
          { role: "user", content: "school plan", topic: "school", timestamp: "2026-12-13T10:00:00.000Z" },
          { role: "user", content: "home plan", topic: "home", timestamp: "2026-12-13T10:30:00.000Z" },
        ] },
        { id: "evening", messages: [{ role: "user", content: "bedtime plan", topic: "home", timestamp: "2026-12-13T11:00:00.000Z" }] },
      ]), "base64"),
    });
    assert.equal(migrated.status, 200);
    assert.equal(migrated.body.state, "imported");
    assert.equal(migrated.body.sourceRuntime, "openclaw");
    assert.equal(migrated.body.sessions.length, 2);
    assert.ok(migrated.body.topics.every((topic) => topic.title && topic.summary));
    assert.ok(migrated.body.topics.some((topic) => topic.driftBoundaries === 1));
    const topicRows = await backend.list(`member:${ALICE}:topics:`);
    assert.ok(topicRows.some((row) => row.value?.lastDriftVerdict === "fork"));
    const rows = await backend.list(`member:${ALICE}:`);
    assert.ok(rows.some((row) => row.key.includes(":sessions:session:migrated-morning")));
    assert.ok(rows.some((row) => row.key.includes(":sessions:session:migrated-evening")));
    const migrationRows = await hub.store.collection("agent_migrations").find({});
    assert.equal(migrationRows.length, 1);
    assert.ok(!("workspaceZip" in migrationRows[0]));

    const unknownZip = new AdmZip();
    unknownZip.addFile("mystery/data.json", Buffer.from(JSON.stringify({ messages: [{ role: "user", content: "unknown" }] })));
    const bad = await call(port, token, `/roster/${encodeURIComponent(BOB)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "unknown.zip" },
      body: unknownZip.toBuffer(),
    });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /could not be attributed|known runtime/i);
    const already = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "alice-openclaw.zip" },
      body: Buffer.from(workspaceZip("openclaw"), "base64"),
    });
    assert.equal(already.status, 409);
    assert.match(already.body.error, /already migrated/i);
  } finally {
    server.close();
  }

  const singleBackend = new MapBackend();
  const singleHub = makeAgentHub({ admins: [ADMIN], migrationBackend: singleBackend });
  await singleHub.mod.migrationService.importWorkspace({ actorDid: ADMIN, isAdmin: true, memberId: BOB, workspaceZip: workspaceZip("hermes", undefined, "contents") });
  const runtime = new AgentRuntime({ backend: singleBackend, inference: { name: "stub", providerClass: PROVIDER_CLASSES[0], complete: async () => ({ text: "ok" }) } });
  assert.deepEqual((await runtime.agentFor(BOB).sessions.list()).map((session) => session.id), ["default"]);
});
test("real nanobot workspaces detect authored layout and map session JSONL in both zip layouts", async () => {
  const backend = new MapBackend();
  const workspaceRoot = await mkdtemp(`${tmpdir()}/porch-187-`);
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: backend,
    workspaceRoot,
    memberRoster: async () => [
      { memberId: ALICE, memberName: "Alice" },
      { memberId: BOB, memberName: "Bob" },
    ],
  });
  const { server, port } = await serverFor(hub);
  try {
    const token = hub.sign(ADMIN);
    const folderRoot = await call(port, token, `/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "pepper.zip" },
      body: nanobotWorkspaceZip("folder", 2),
    });
    assert.equal(folderRoot.status, 200);
    assert.equal(folderRoot.body.sourceRuntime, "nanobot");
    assert.equal(folderRoot.body.sessions.length, 2);
    assert.equal(folderRoot.body.soulIdentity, "Pepper, a personal AI assistant.");
    assert.ok(folderRoot.body.topics.every((topic) => topic.title && topic.summary));

    const landed = await backend.list(`member:${ALICE}:memory:`);
    assert.ok(landed.some((row) => row.value?.text === "plan the garden"));
    assert.ok(landed.some((row) => row.value?.text === "The garden plan is ready."));

    const contentsRoot = await call(port, token, `/roster/${encodeURIComponent(BOB)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "pepper-contents.zip" },
      body: nanobotWorkspaceZip("contents", 1),
    });
    assert.equal(contentsRoot.status, 200);
    assert.equal(contentsRoot.body.sourceRuntime, "nanobot");
    assert.deepEqual(contentsRoot.body.sessions.map((session) => session.id), ["default"]);
  } finally {
    server.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
test("owner roster migration auto-provisions the member store when the hub omits the backend injection", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], memberRoster: async () => [{ memberId: ALICE, memberName: "Alice" }] });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: ALICE, name: "Luna" });
  const { server, port } = await serverFor(hub);
  try {
    const response = await call(port, hub.sign(ADMIN), `/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-workspace-file-name": "workspace.zip" },
      body: Buffer.from(workspaceZip("openclaw"), "base64"),
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.state, "imported");
    assert.equal(response.body.readBack, "verified");
    const rows = await hub.store.collection("member_kv").find({});
    assert.ok(rows.some((row) => String(row._id).startsWith(`member:${ALICE}:`)));
  } finally {
    server.close();
  }
});
test("binary roster uploads use a separate cap and return an earned JSON refusal", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend() });
  const { server, port } = await serverFor(hub, 1024);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/agent/roster/${encodeURIComponent(ALICE)}/migrate`, {
      method: "POST",
      headers: { authorization: `Bearer ${hub.sign(ADMIN)}`, "content-type": "application/zip", "x-workspace-file-name": "large.zip" },
      body: Buffer.alloc(2048, 0x61),
    });
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("content-type")?.split(";")[0], "application/json");
    const body = await response.json();
    assert.equal(body.code, "E_MIGRATION_UPLOAD_TOO_LARGE");
    assert.match(body.error, /upload limit of 1 MiB/, "the CONFIGURED limit's number renders, not the default");
    assert.match(body.error, /nothing was imported/i);
    assert.match(body.error, /configurable on the hub side/i);
    assert.doesNotMatch(body.error, /smaller zip|choose a smaller|leave out.*transient caches/i, "zero owner-slimming advice renders (PORCH-298 ac-2)");
  } finally {
    server.close();
  }
});
test("merged per-member governance (PORCH-274): the roster projection carries quota, usage, and grant state for every member — agentless included — and the writes ride the verticals' single paths", async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "roster-governance-"));
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberRoster: async () => [
      { memberId: ALICE, memberName: "Alice" },
      { memberId: BOB, memberName: "Bob" },
    ],
    memberNames: async (dids) => (dids ?? []).map((did) => ({ did, displayName: did === ADMIN ? "The Owner" : null })),
    workspaceRoot,
  });
  const { server, port } = await serverFor(hub);
  try {
    // The merged projection: governance columns carry real values for both
    // members while Bob renders the agentless empty state.
    const before = await call(port, hub.sign(ADMIN), "/roster");
    assert.equal(before.status, 200);
    const bob = before.body.rows.find((row) => row.memberId === BOB);
    assert.equal(bob.agentName, null, "the agentless member keeps the explained empty state values");
    assert.equal(bob.workspaceQuota, null, "governance is per-member regardless of agent state: no quota yet");
    assert.equal(bob.workspaceUsage, 0, "the usage read rides the workspace seam's owner read");
    assert.equal(bob.localNetworkAccess, "not granted", "the grant default renders on the row");
    const rowKeys = Object.keys(bob);
    assert.deepEqual(rowKeys, [
      "memberId", "memberName", "agentId", "agentName",
      // PORCH-283: the owner context-control prefill numbers ride the row —
      // the profile's budget and caps-table NUMBERS only (never context
      // content; the read refusal law is ownerContextContentRefusal's).
      "contextBudget", "contextAllotments",
      "profileName", "modelId", "providerClass",
      "profileState",
      // PORCH-333: the additive effective-profile composition — the
      // assignment source of record, no new fields beyond the name/state.
      "effectiveProfile",
      "migrationState", "workspaceQuota", "workspaceUsage", "localNetworkAccess", "localNetwork",
      // PORCH-306: the Lux enablement facts ride the same governance row —
      // the owner per-member state, the member's own self state, and the
      // composed verdict (names resolved, never DID strings in the facts).
      "lux",
    ], "the row carries the owner control numbers and quota/usage/grant state only — no file, context content, profile-ref, or tool-gate fields");

    // The quota write rides the workspace seam's owner quota path (the ONE
    // write path) and applies live on the next roster read.
    const quota = await call(port, hub.sign(ADMIN), `/workspace-governance/${encodeURIComponent(BOB)}/quota`, { method: "PUT", body: JSON.stringify({ quotaBytes: 2048 }) });
    assert.equal(quota.status, 200, JSON.stringify(quota.body));
    assert.equal(quota.body.quotaBytes, 2048);
    const memberQuota = await call(port, hub.sign(BOB), `/workspace-governance/${encodeURIComponent(BOB)}/quota`, { method: "PUT", body: JSON.stringify({ quotaBytes: 1 }) });
    assert.equal(memberQuota.status, 403, "the quota write stays owner-gated");
    const afterQuota = await call(port, hub.sign(ADMIN), "/roster");
    assert.equal(afterQuota.status, 200);
    assert.equal(afterQuota.body.rows.find((row) => row.memberId === BOB).workspaceQuota, 2048, "the quota applies live on the merged read");

    // The grant flip rides the grant-document path and its attributed state
    // renders on the same row (resolved names, never DIDs).
    const flip = await call(port, hub.sign(ADMIN), `/workspace-governance/${encodeURIComponent(BOB)}/local-network`, { method: "PUT", body: JSON.stringify({ granted: true }) });
    assert.equal(flip.status, 200, JSON.stringify(flip.body));
    assert.equal(flip.body.granted, true);
    const afterFlip = await call(port, hub.sign(ADMIN), "/roster");
    const bobAfter = afterFlip.body.rows.find((row) => row.memberId === BOB);
    assert.equal(bobAfter.localNetworkAccess, "granted", "the flip applies live with no restart");
    assert.equal(bobAfter.localNetwork.updatedByName, "The Owner", "the attribution resolves the owner's display name");

    // The audit family: one owner-attributed row per governance write.
    const trail = (await hub.mod.auditService.list({ actorDid: ADMIN, isAdmin: true })).rows;
    const quotaRows = trail.filter((row) => row.type === "workspace-quota");
    assert.equal(quotaRows.length, 1, "the quota write lands exactly one audited row");
    assert.deepEqual(quotaRows[0].detail, { memberId: BOB, quotaBytes: 2048 });
    const grantRows = trail.filter((row) => row.type === "network-grant-flip");
    assert.equal(grantRows.length, 1, "the grant flip lands exactly one audited row");
    assert.deepEqual(grantRows[0].detail, { memberId: BOB, from: false, to: true });

    // The privacy posture: a deep-read attempt through the roster route
    // returns the projection alone — no member file material, no member
    // context content, no endpoint/token strings anywhere.
    const deep = await call(port, hub.sign(ADMIN), `/roster?include=profile&memberId=${encodeURIComponent(BOB)}&path=secret.txt`);
    assert.equal(deep.status, 403, "an owner read attempt for a member profile refuses plainly");
    const read = await call(port, hub.sign(ADMIN), "/roster?path=secret.txt&context=1");
    assert.equal(read.status, 200);
    assert.ok(!JSON.stringify(read.body).includes("secret.txt"), "no member file material rides the projection");
    // The identity law: ids stay in the id coordinates (state and request
    // paths); the rendered name fields carry resolved names, never a DID.
    const stripped = JSON.stringify(read.body, (key, value) => (key === "memberId" ? "<id>" : value));
    assert.ok(!stripped.includes("did:porch:"), "no DID string rides a name field of the projection");
  } finally {
    server.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
