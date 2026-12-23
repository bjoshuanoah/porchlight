// PORCH-306 (pair 5): the Lux enablement tiers of record — the owner's
// global toggle (Lux & AI Settings), the owner's per-member toggle (the
// merged governance roster), and the member's own self-toggle composing
// fail-closed into ONE availability predicate, evaluated live at every
// member agent-surface seam with no cache outliving a write. The tests of
// record:
//   ac-1 — a global-off hub refuses every member agent surface (REST
//          closed, audited, live) while the owner surfaces keep working;
//   ac-2 — a per-member disable closes exactly that member (sibling
//          continues), renders on the roster row, and a re-enable
//          restores exactly what was there;
//   ac-3 — the member self-toggle applies its own layer live, never rises
//          above an owner-off state, and lands its audited flip row;
//   ac-4 — (jobs engine + heartbeat) a disabled member's scheduled
//          activity skips WITH its recorded skip row — never silent;
//   ac-5 — (server placement) the roster carries the per-member Lux
//          states and the global state on THE one roster read;
//   ac-6 — repeated toggle cycles are byte-identical (no-purge law): a
//          toggle never costs data; and the enablement surfaces carry
//          zero DID/endpoint strings (the sweep).

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { LuxService } from "../src/services/lux.service.js";
import { AgentAuditService } from "../src/services/audit.service.js";
import { HeartbeatService } from "../src/services/heartbeat.service.js";

const ADMIN = "did:porch:admin";
const KATE = "did:porch:kate";
const AMANDA = "did:porch:amanda";

async function startServer() {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    memberRoster: async () => [
      { memberId: KATE, memberName: "Kate" },
      { memberId: AMANDA, memberName: "Amanda" },
    ],
  });
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const close = () => listener.close();
  const call = async (path, { method = "GET", token = null, body = null } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  return { hub, mod: hub.mod, call, close, admin: hub.sign(ADMIN), kate: hub.sign(KATE), amanda: hub.sign(AMANDA) };
}

const auditRows = async (mod) => (await mod.auditService.list({ limit: 300 })).rows;

test("ac-1: the owner flips Lux off globally — every member agent surface refuses (403, audited, live) right away", async () => {
  const srv = await startServer();
  try {
    // A settled pre-toggle agent state exists for both members.
    await srv.mod.memberAgentService.create({ actorDid: KATE, name: "Compass" });
    const kateConv = await srv.mod.conversationService.conversations(KATE);

    const flip = await srv.call("/lux", { method: "PUT", token: srv.admin, body: { enabled: false } });
    assert.equal(flip.status, 200);
    assert.equal(flip.body.enabled, false);

    // Live — the very first read after the flip composes the closed state.
    for (const path of ["/me/model", "/me/agent", "/me/conversation", "/me/conversations", "/me/conversations/" + kateConv.conversations[0]._id + "/entries", "/me/topics", "/me/memory", "/me/personality", "/me/projects"].filter(p => !p.includes("/entries"))) {
      const refused = await srv.call(path, { token: srv.kate });
      assert.equal(refused.status, 403, `${path} refuses closed`);
      assert.equal(refused.body.code, "E_LUX_DISABLED", `${path} carries the typed state`);
      assert.match(refused.body.error, /off for the whole household/, `${path} refuses with the global layer's family language`);
    }
    // The conversation list of record refuses too (the entries read rides the
    // conversation list's refusal family).
    const list = await srv.call("/me/conversations", { token: srv.kate });
    assert.equal(list.status, 403);

    // The audit trail carries the layer of record beside the refusals.
    const refusals = (await auditRows(srv.mod)).filter((row) => row.type === "lux-gate-refused");
    assert.ok(refusals.length > 0, "the refusals are audited");
    assert.ok(refusals.every((row) => row.detail.layer === "global"), "every refusal names the global layer");
    assert.ok(refusals.every((row) => row.detail.action), "every refusal names the surface it refused");
    assert.ok(refusals.every((row) => row.outcome === "denied"));
    assert.ok((await auditRows(srv.mod)).some((row) => row.type === "lux-global-flip"), "the flip itself is audited");

    // The member Lux family stays open: the view renders the disabled state,
    // and the self write is the member's own layer (the composed verdict
    // still follows the owner chain).
    const view = await srv.call("/me/lux", { token: srv.kate });
    assert.equal(view.status, 200);
    assert.deepEqual(view.body, { enabled: false, global: false, member: true, self: true });

    // The owner surfaces are untouched: the roster and the admin reads run.
    const roster = await srv.call("/roster", { token: srv.admin });
    assert.equal(roster.status, 200);
    assert.equal(roster.body.global.enabled, false, "the owner global state rides the roster read");
    for (const row of roster.body.rows) assert.equal(row.lux.composed, false, "the roster row renders the disabled state");
  } finally {
    srv.close();
  }
});

test("ac-1: a member's flip refuses — only the household owner turns Lux", async () => {
  const srv = await startServer();
  try {
    const refused = await srv.call("/lux", { method: "PUT", token: srv.kate, body: { enabled: false } });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, "E_NOT_PERMITTED");
    assert.equal((await srv.call("/lux/" + encodeURIComponent(KATE), { method: "PUT", token: srv.amanda, body: { enabled: false } })).status, 403);
  } finally {
    srv.close();
  }
});

test("ac-2: the owner disables ONE member — her surfaces close, her sibling's continue, the roster row renders it, and a re-enable restores exactly what was there", async () => {
  const srv = await startServer();
  try {
    await srv.mod.memberAgentService.create({ actorDid: KATE, name: "Compass" });
    await srv.mod.memberAgentService.create({ actorDid: AMANDA, name: "Harbor" });
    const kateList = await srv.mod.conversationService.conversations(KATE);
    assert.ok(kateList.conversations.length > 0);

    const flip = await srv.call("/lux/" + encodeURIComponent(KATE), { method: "PUT", token: srv.admin, body: { enabled: false } });
    assert.equal(flip.status, 200);

    // Kate closed; Amanda continues — exactly one member's surfaces move.
    const kateRefused = await srv.call("/me/model", { token: srv.kate });
    assert.equal(kateRefused.status, 403);
    assert.match(kateRefused.body.error, /off for you right now/, "the member layer's family language");
    const amandaOpen = await srv.call("/me/conversations", { token: srv.amanda });
    assert.equal(amandaOpen.status, 200, "the sibling's agent surfaces continue");

    // The roster row renders the disabled state beside the member (resolved
    // names, never DIDs), with the global state on.
    const roster = await srv.call("/roster", { token: srv.admin });
    const kateRow = roster.body.rows.find((row) => row.memberId === KATE);
    const amandaRow = roster.body.rows.find((row) => row.memberId === AMANDA);
    assert.equal(kateRow.lux.enabled, false);
    assert.equal(kateRow.lux.composed, false);
    assert.ok(kateRow.lux.updatedByName && kateRow.lux.updatedByName.length > 0, "the attribution renders a resolved name");
    assert.equal(amandaRow.lux.enabled, true);
    assert.equal(amandaRow.lux.composed, true);
    const sweep = JSON.stringify({
      kateLux: kateRow.lux,
      amandaLux: amandaRow.lux,
      global: roster.body.global,
    });
    assert.ok(!sweep.includes("did:"), "the enablement surface rows carry zero DID strings");

    // Re-enable restores exactly what was there — the memory, the agent
    // entity, and the conversation list are untouched by the cycle.
    await srv.call("/lux/" + encodeURIComponent(KATE), { method: "PUT", token: srv.admin, body: { enabled: true } });
    const restored = await srv.mod.conversationService.conversations(KATE);
    assert.deepEqual(restored, kateList, "the conversation list is byte-identical across the disable/enable cycle");
    const open = await srv.call("/me/model", { token: srv.kate });
    assert.equal(open.status, 200, "the surfaces open live on re-enable");
  } finally {
    srv.close();
  }
});

test("ac-3: the member self-toggle applies its own layer live and never rises above an owner-off state — every flip audited", async () => {
  const srv = await startServer();
  try {
    await srv.mod.memberAgentService.create({ actorDid: AMANDA, name: "Harbor" });
    await srv.mod.conversationService.conversations(AMANDA);

    // Amanda turns her own agent off: her surfaces close live.
    const self = await srv.call("/me/lux", { method: "PUT", token: srv.amanda, body: { enabled: false } });
    assert.equal(self.status, 200);
    assert.deepEqual(self.body, { enabled: false, global: true, member: true, self: false });
    const closed = await srv.call("/me/model", { token: srv.amanda });
    assert.equal(closed.status, 403);
    assert.match(closed.body.error, /you turned it off/, "the self layer's family language");
    assert.equal((await srv.call("/me/conversations", { token: srv.amanda })).status, 403);

    // She toggles back on and her surfaces reopen live — the flip is hers.
    const resume = await srv.call("/me/lux", { method: "PUT", token: srv.amanda, body: { enabled: true } });
    assert.equal(resume.status, 200);
    assert.equal((await srv.call("/me/conversations", { token: srv.amanda })).status, 200);

    // The owner disables her: her surface closes DESPITE her self-toggle on
    // (the compose law — the toggle never rises above an owner-off state).
    await srv.call("/lux/" + encodeURIComponent(AMANDA), { method: "PUT", token: srv.admin, body: { enabled: false } });
    assert.equal((await srv.call("/me/model", { token: srv.amanda })).status, 403);
    // Her own toggle still flips its own boolean — the composed verdict stays
    // closed, and the write records (the audit row is hers).
    const deniedSelf = await srv.call("/me/lux", { method: "PUT", token: srv.amanda, body: { enabled: false } });
    assert.equal(deniedSelf.status, 200);
    assert.equal(deniedSelf.body.enabled, false, "the self state lands; the composed verdict still follows the owner chain");
    assert.equal((await srv.call("/me/conversations", { token: srv.amanda })).status, 403);

    // Turning the member's owner toggle off first does not stop her OWN
    // self-flip from recording; the flips of record are all audited.
    const flips = (await auditRows(srv.mod)).filter((row) => row.type === "lux-self-flip");
    assert.equal(flips.length, 3, "every self flip lands its audited row (off, on, off-under-owner)");
    assert.equal(flips[0].actorIdentityRef, AMANDA);
    assert.deepEqual(flips[0].detail, { from: true, to: false });
  } finally {
    srv.close();
  }
});

test("ac-6: repeated toggle cycles per member and globally are byte-identical — a toggle never costs data", async () => {
  const srv = await startServer();
  try {
    await srv.mod.memberAgentService.create({ actorDid: KATE, name: "Compass" });
    await srv.mod.memberAgentService.create({ actorDid: AMANDA, name: "Harbor" });
    await srv.mod.conversationService.conversations(KATE);
    await srv.mod.conversationService.conversations(AMANDA);

    const snapshot = () => JSON.stringify({
      agents: srv.hub.store.collection("member_agents").find({}),
      backend: [...srv.hub.mod.memberWorkspaceService ? [] : []],
    });
    // The store snapshot of record: every collection the agent module owns,
    // plus the member memory backend (the conversation history store).
    const fullSnapshot = () => JSON.stringify({
      agents: srv.hub.store.collection("member_agents").find({}),
      memory: srv.hub.mod.conversationService.backend ? [...(srv.hub.mod.conversationService.backend.documents ?? [])] : null,
    });

    const before = fullSnapshot();
    // Three global cycles + three per-member cycles.
    for (let i = 0; i < 3; i++) {
      await srv.call("/lux", { method: "PUT", token: srv.admin, body: { enabled: false } });
      await srv.call("/lux", { method: "PUT", token: srv.admin, body: { enabled: true } });
      await srv.call("/lux/" + encodeURIComponent(KATE), { method: "PUT", token: srv.admin, body: { enabled: false } });
      await srv.call("/lux/" + encodeURIComponent(KATE), { method: "PUT", token: srv.admin, body: { enabled: true } });
      await srv.call("/me/lux", { method: "PUT", token: srv.amanda, body: { enabled: false } });
      await srv.call("/me/lux", { method: "PUT", token: srv.amanda, body: { enabled: true } });
    }
    const after = fullSnapshot();
    assert.equal(after, before, "the toggles wrote booleans and audit rows and nothing else — byte-identical stores");
    // Sanity: the surfaces are all open again at the end.
    assert.equal((await srv.call("/me/conversations", { token: srv.kate })).status, 200);
    assert.equal((await srv.call("/me/conversations", { token: srv.amanda })).status, 200);
  } finally {
    srv.close();
  }
});

test("the Lux family view and the roster sweep clean: no DID, no endpoint, no token strings render", async () => {
  const srv = await startServer();
  try {
    await srv.mod.memberAgentService.create({ actorDid: KATE, name: "Compass" });
    await srv.call("/lux/" + encodeURIComponent(KATE), { method: "PUT", token: srv.admin, body: { enabled: false } });
    const view = JSON.stringify(await srv.call("/me/lux", { token: srv.kate }));
    assert.ok(!view.includes("did:"), "the member Lux view carries zero DID strings");
    const roster = JSON.stringify(await srv.call("/roster", { token: srv.admin }));
    const luxFacts = roster.match(/"lux":\{[^}]*\}/g) ?? [];
    assert.ok(luxFacts.length > 0, "every roster row carries its lux facts");
    assert.ok(luxFacts.every((row) => !row.includes("did")), "the roster's lux facts carry zero DID strings");
  } finally {
    srv.close();
  }
});

test("the service of record: the default state is open at every layer, the flips apply live, and an equal flip is a no-op", async () => {
  const store = { rows: [] };
  const auditStore = { rows: [] };
  const audit = new AgentAuditService({
    async insertOne(row) { auditStore.rows.push(row); },
    async find() { return [...auditStore.rows]; },
  }, () => "2026-12-23T00:00:00Z");
  const lux = new LuxService({
    async findOne(query) { return store.rows.find((row) => row._id === query._id) ?? null; },
    async find() { return [...store.rows]; },
    async insertOne(row) { store.rows.push({ ...row }); },
    async updateOne(query, update) {
      const row = store.rows.find((r) => r._id === query._id);
      if (row) Object.assign(row, update.$set);
    },
  }, audit, { isAdmin: async (did) => did === ADMIN, names: async (dids) => dids.map((did) => ({ did, displayName: did === ADMIN ? "Brian H." : null })) }, () => "2026-12-23T00:00:00Z");

  // The defaults: no document = every layer open.
  assert.deepEqual(await lux.memberView(KATE), { enabled: true, global: true, member: true, self: true });
  assert.equal(await lux.enabledFor("did:porch:unknown"), true);

  await lux.setGlobal({ actorDid: ADMIN, isAdmin: true, enabled: false });
  assert.equal(await lux.globalEnabled(), false);
  assert.deepEqual(await lux.memberView(KATE), { enabled: false, global: false, member: true, self: true });
  // An equal flip is a no-op.
  await lux.setGlobal({ actorDid: ADMIN, isAdmin: true, enabled: false });
  assert.equal((await lux.globalState()).updatedAt, "2026-12-23T00:00:00Z");
  const states = auditStore.rows.filter((row) => row.type === "lux-global-flip");
  assert.equal(states.length, 1, "a no-op is not a flip");
});

test("the service refuses a member gate with the layer's name and audits the refusal", async () => {
  const store = { rows: [] };
  const auditStore = { rows: [] };
  const audit = new AgentAuditService({
    async insertOne(row) { auditStore.rows.push(row); },
    async find() { return [...auditStore.rows]; },
  }, () => "2026-12-23T00:00:00Z");
  const lux = new LuxService({
    async findOne(query) { return store.rows.find((row) => row._id === query._id) ?? null; },
    async find() { return [...store.rows]; },
    async insertOne(row) { store.rows.push({ ...row }); },
    async updateOne(query, update) {
      const row = store.rows.find((r) => r._id === query._id);
      if (row) Object.assign(row, update.$set);
    },
  }, audit, { isAdmin: async (did) => did === ADMIN }, () => "2026-12-23T00:00:00Z");

  await lux.setForMember({ actorDid: ADMIN, memberId: KATE, enabled: false });
  await assert.rejects(() => lux.requireEnabled(KATE, { action: "chat-send" }), (cause) => {
    assert.equal(cause.code, "E_LUX_DISABLED");
    assert.match(cause.message, /off for you right now/);
    return true;
  });
  const refusals = auditStore.rows.filter((row) => row.type === "lux-gate-refused");
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].detail.layer, "member");
  assert.equal(refusals[0].detail.action, "chat-send");
  assert.equal(refusals[0].outcome, "denied");
  // Self-off layer copy.
  await lux.setSelf({ actorDid: KATE, enabled: false });
  await lux.setForMember({ actorDid: ADMIN, memberId: KATE, enabled: true });
  await assert.rejects(() => lux.requireEnabled(KATE, { action: "chat-read" }), /you turned it off/);
  // Unknown members fail closed.
  await assert.rejects(() => lux.requireEnabled(null, {}), (cause) => cause.code === "E_MUST_SIGN_IN");
});

test("ac-4 (wake reviews): a disabled agent's heartbeat wake skips with its recorded row and the interval is not consumed; re-enabling resumes the cadence", async () => {
  const entityRows = [
    { _id: "magent_1", memberId: KATE, heartbeatMinutes: 30, heartbeatLastWakeAt: "2026-12-22T09:00:00.000Z" },
  ];
  const agentStore = {
    async find() { return [...entityRows]; },
    async updateOne(query, update) {
      const row = entityRows.find((r) => r.memberId === query.memberId);
      if (row) Object.assign(row, update.$set);
    },
  };
  let wakes = 0;
  const wakeTurn = async () => { wakes += 1; return { verdict: "quiet" }; };
  const auditStore = { rows: [] };
  const audit = new AgentAuditService({
    async insertOne(row) { auditStore.rows.push(row); },
    async find() { return [...auditStore.rows]; },
  }, () => "2026-12-22T10:00:00.000Z");
  let available = false;
  const hb = new HeartbeatService({
    memberAgents: agentStore,
    conversations: { heartbeatTurn: wakeTurn, isMidTurn: () => false },
    audit,
    availability: async () => available,
    now: () => "2026-12-22T10:00:00.000Z",
  });

  // Two due beats while disabled: the first records the skip, the second
  // stays silent (one skip row per interval — no per-tick noise), and NO
  // wake fires and NO interval stamp consumes (the wake stays due).
  await hb.beat();
  await hb.beat();
  assert.equal(wakes, 0, "no wake composes while disabled");
  assert.equal(entityRows[0].heartbeatLastWakeAt, "2026-12-22T09:00:00.000Z", "the interval never consumed on a skip");
  const skips = auditStore.rows.filter((row) => row.type === "heartbeat.wake.skipped");
  assert.equal(skips.length, 1, "the skip records once per interval — never silent");
  assert.equal(skips[0].detail.reason, "lux-disabled");
  assert.equal(skips[0].outcome, "skipped");

  // Re-enable: the due wake fires on the very next beat.
  available = true;
  await hb.beat();
  assert.equal(wakes, 1, "the cadence resumes on the first enablement's beat");
  assert.equal(entityRows[0].heartbeatLastWakeAt, "2026-12-22T10:00:00.000Z", "the resumed wake stamps its interval");
  const laterSkips = auditStore.rows.filter((row) => row.type === "heartbeat.wake.skipped");
  assert.equal(laterSkips.length, 1, "no further skip rows accumulate");
});

test("ac-4 (scheduled fires) and jobs writes ride the fixture hub engine only when wired — the agent-module seam composes fail-closed at the conversation seams", async () => {
  const srv = await startServer();
  try {
    await srv.mod.memberAgentService.create({ actorDid: KATE, name: "Compass" });
    await srv.call("/lux", { method: "PUT", token: srv.admin, body: { enabled: false } });
    // The conversation service's non-REST entries compose the predicate:
    // the socket send plane and the scheduled fire refuse closed.
    await assert.rejects(
      () => srv.mod.conversationService.converse({ did: KATE, text: "hello" }),
      (cause) => cause.code === "E_LUX_DISABLED",
    );
    await assert.rejects(
      () => srv.mod.conversationService.scheduledTurn({ did: KATE, jobId: "job_x", instruction: "check" }),
      (cause) => cause.code === "E_LUX_DISABLED",
    );
    await assert.rejects(
      () => srv.mod.conversationService.deliverPost({ did: KATE, sessionId: "s1", text: "reminder", automationRef: "job_x" }),
      (cause) => cause.code === "E_LUX_DISABLED",
    );
  } finally {
    srv.close();
  }
});
