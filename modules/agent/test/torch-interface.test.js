// PORCH-312: the standing interface's server seam — the owner-settings
// Torch item's visibility-panel reads (topics, projects, workspace, jobs)
// and their chat-access gate. Pins of record:
//  - ac-2: every panel read resolves ONLY through Torch's own stores or
//    Torch's own id on an existing family (a member's keyset, project row,
//    workspace root, and jobs owner never appear); the reads ride the SAME
//    services and projections the member-experience panels render.
//  - ac-3: owner + owner-granted delegates only, everywhere — the reads
//    refuse an ungranted member with the audited plain-language denial.
//  - ac-4: the standing chat composes no setup directive block (no setup
//    state read rides a standing turn; no directive composition exists on
//    the Torch surface).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";

import { makeAgentHub } from "./helpers/fixture.js";
import { MapBackend } from "@porchlight/agent-runtime";
import { TORCH_MEMBER_ID, TORCH_ATTRIBUTION } from "../src/services/torch.service.js";

const OWNER = "did:porch:admin";
const ALICE = "did:porch:alice";

async function hubWithFixture({ jobsRows = null, workspaceRoot = null, infer = true, ...extraOptions } = {}) {
  const calls = { bootstrapStatus: 0, hubStatus: 0 };
  const engine = { askedFor: [] };
  const hub = makeAgentHub({
    admins: [OWNER],
    ...extraOptions,
    ...(infer
      ? {
          inferenceProviders: { "local-server": { name: "stub", providerClass: "local-server", complete: async () => ({ text: "hub checks out green." }) } },
          torch: {
            ownerDid: () => Promise.resolve(OWNER),
            verticals: {
              hubStatus: async () => { calls.hubStatus += 1; return { status: "ok" }; },
              bootstrapStatus: async () => { calls.bootstrapStatus += 1; return { resumable: false, steps: {} }; },
              tunnelStatus: async () => ({ tunnelUrl: null }),
              llmEndpoints: async () => ({ endpoints: [] }),
              apply: async ({ action, detail }) => ({ action, detail, applied: true }),
            },
          },
        }
      : {}),
    ...(workspaceRoot ? { workspaceRoot } : {}),
    ...(jobsRows !== null
      ? {
          jobs: {
            engine: {
              bindFire: () => {},
              createJob: async () => { throw new Error("not exercised in this fixture"); },
              recordCompletion: async () => {},
              getJob: async () => null,
              listRuns: async () => [],
              auditRead: async () => [],
              listJobs: async (memberId) => { engine.askedFor.push(memberId); return jobsRows; },
              now: () => "2026-12-23T12:00:00.000Z",
            },
          },
        }
      : {}),
  });
  const mod = hub.mod;
  if (infer) {
    const profile = await mod.profileService.define({
      actorDid: OWNER,
      isAdmin: true,
      name: "Hub GLM",
      providerClass: "local-server",
      modelId: "hub-model",
    });
    await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: "hub-admin" }, profileId: profile._id });
  }
  await mod.torch.service.ensureEntity();
  return { hub, mod, calls, engine };
}

function auditRows(mod, type) {
  return (async () => (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === type))();
}

// ---------------------------------------------------------------------------
// ac-2/ac-3 — the panel reads: torch-scoped, chat-access gated
// ---------------------------------------------------------------------------

test("the visibility-panel reads are chat-access gated: an ungranted member refuses with the audited plain-language denial, an owner-granted delegate reads", async () => {
  const { mod } = await hubWithFixture({ jobsRows: [], workspaceRoot: mkdtempSync(join(tmpdir(), "torch-ws-")) });
  for (const read of [
    () => mod.torch.service.topics({ actorDid: ALICE }),
    () => mod.torch.service.listProjects({ actorDid: ALICE }),
    () => mod.torch.service.workspaceTree({ actorDid: ALICE }),
    () => mod.torch.service.jobs({ actorDid: ALICE }),
    () => mod.torch.service.conversations({ actorDid: ALICE }),
  ]) {
    await assert.rejects(read, (error) => {
      assert.equal(error.code, "E_NOT_PERMITTED");
      assert.match(error.message, /Only the owner/);
      return true;
    });
  }
  const refused = await auditRows(mod, "torch-chat-refusal");
  assert.equal(refused.length, 5, "every refusal audited");
  assert.equal(refused[0].detail.agent, TORCH_ATTRIBUTION);

  // The owner's own grant flip admits the delegate — then every read opens.
  await mod.torch.service.setChatGrant({ actorDid: OWNER, memberId: ALICE, granted: true });
  const granted = await mod.torch.service.topics({ actorDid: ALICE });
  assert.deepEqual(granted, { topics: [] });
});

test("the topics read resolves Torch's own keyset only — a member's runtime topics never appear", async () => {
  const { mod } = await hubWithFixture();
  const torchEntity = mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID);
  await torchEntity.topics.ensure("Hub diagnostics");
  // A REAL member runtime entity carries its own topic — a different keyset
  // (member:<did>:topics:…) the Torch read can never touch.
  const aliceEntity = mod.conversationService.memberEntity(ALICE);
  await aliceEntity.topics.ensure("Alice private");
  const view = await mod.torch.service.topics({ actorDid: OWNER });
  assert.equal(view.topics.length, 1, "only Torch's own topic renders");
  assert.equal(view.topics[0].topic, "Hub diagnostics");
  assert.equal(view.topics[0].title, "Hub diagnostics");
  assert.equal(view.topics[0].remembered, false, "no member curation invented — Torch holds no curation records");
  assert.equal(view.topics[0].state, null);
});

test("the projects read keys the module's one projects family to torch:hub only — a member's project row never renders", async () => {
  const { mod } = await hubWithFixture();
  assert.ok(mod.torch.service.projects, "the projects family seam is wired for the panel read");
  await mod.torch.service.projects.insertOne({
    _id: "proj_torch", memberId: TORCH_MEMBER_ID, name: "Setup notes", agentId: "hub", conversationIds: [], createdAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T01:00:00.000Z",
  });
  await mod.torch.service.projects.insertOne({
    _id: "proj_alice", memberId: ALICE, name: "Alice's garden plans", agentId: "agent_alice", conversationIds: [], createdAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T02:00:00.000Z",
  });
  const view = await mod.torch.service.listProjects({ actorDid: OWNER });
  assert.equal(view.projects.length, 1);
  assert.equal(view.projects[0].id, "proj_torch");
  assert.equal(view.projects[0].name, "Setup notes");
  // The member row's presence on the family is a data fact; the projection
  // must never carry it through a Torch read.
  const again = await mod.torch.service.listProjects({ actorDid: OWNER });
  assert.ok(!again.projects.some((row) => row.id === "proj_alice"));
});

test("the workspace tree read resolves Torch's own root only — a member's workspace rows never render; the unconfigured hub refuses in the family's own language", async () => {
  const root = mkdtempSync(join(tmpdir(), "torch-ws-"));
  const { mod } = await hubWithFixture({ workspaceRoot: root });
  // A member's live workspace file never renders through Torch's read.
  const aliceRoot = mod.workspaceService.memberRoot(ALICE);
  mkdirSync(aliceRoot, { recursive: true });
  writeFileSync(join(aliceRoot, "private.txt"), "member content");
  const torch = await mod.torch.service.workspaceTree({ actorDid: OWNER });
  assert.deepEqual(torch, { entries: [] }, "Torch's own root is honestly empty");
  void mod;

  // The same read on a hub that never configured the workspace storage:
  const unwired = await hubWithFixture();
  await assert.rejects(
    () => unwired.mod.torch.service.workspaceTree({ actorDid: OWNER }),
    (error) => {
      assert.equal(error.code, "E_WORKSPACE_UNCONFIGURED");
      assert.match(error.message, /not configured on this hub/);
      return true;
    },
  );
});

test("the jobs read rides the ONE assembled jobs engine keyed to Torch's id only", async () => {
  const rows = [{ id: "job_1", title: "Nightly check", ownerId: TORCH_MEMBER_ID }];
  const { mod, engine } = await hubWithFixture({ jobsRows: rows });
  const view = await mod.torch.service.jobs({ actorDid: OWNER });
  assert.equal(view.jobs.length, 1);
  assert.equal(view.jobs[0].title, "Nightly check");
  assert.equal(view.serverNow, "2026-12-23T12:00:00.000Z");
  assert.deepEqual(engine.askedFor, [TORCH_MEMBER_ID], "the read names Torch's id and nothing else");

  // Unwired engine: the jobs family's own plain-language refusal.
  const unwired = await hubWithFixture();
  await assert.rejects(
    () => unwired.mod.torch.service.jobs({ actorDid: OWNER }),
    (error) => {
      assert.equal(error.code, "E_STORE_NOT_CONFIGURED");
      return true;
    },
  );
});

test("the conversation list rides the member-experience session projection family — no second conversation shape", async () => {
  const { mod } = await hubWithFixture();
  await mod.torch.service.converse({ actorDid: OWNER, text: "How is the hub?" });
  // PORCH-320: the standing send lands its session row (the member send's
  // own #ensureDefault law carries verbatim) — the standing default
  // composes on the conversations list, so a first exchange binds its pane
  // and renders its row.
  const view = await mod.torch.service.conversations({ actorDid: OWNER });
  assert.equal(view.conversations.length, 1, "the standing default rides the list");
  assert.equal(view.conversations[0].id, "default", "the standing send's session row landed");
  // A named conversation on the standing stream (the runtime's REAL session
  // identity — a minted id).
  const created = await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).sessions.create({ label: "Setup notes" });
  const later = await mod.torch.service.conversations({ actorDid: OWNER });
  assert.equal(later.conversations.length, 2, "both conversations render");
  const row = later.conversations.find((candidate) => candidate.id === created.id);
  assert.equal(row.id, created.id, "the projection carries the runtime session id");
  assert.equal(row.label, "Setup notes");
  assert.ok("createdAt" in row && "updatedAt" in row, "the projection carries the family-facing timestamps");
  assert.ok(!("value" in row) && !("store" in row), "no internal store fields leak through the projection");
});

// ---------------------------------------------------------------------------
// ac-3 — the interface route surface refuses non-granted principals
// ---------------------------------------------------------------------------

test("the interface REST routes refuse an ungranted member and open for the owner (the panel reads registered only with the wired hub)", async () => {
  const { hub, mod } = await hubWithFixture({ jobsRows: [], workspaceRoot: mkdtempSync(join(tmpdir(), "torch-ws-rest-")) });
  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const tokenOf = (did) => hub.sign(did); // the fixture's device-bound session tokens
  const call = async (path, token) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };

  try {
    for (const path of [
      "/agent/me/torch/topics",
      "/agent/me/torch/projects",
      "/agent/me/torch/workspace/tree",
      "/agent/me/torch/jobs",
    ]) {
      const memberCall = await call(path, tokenOf(ALICE));
      assert.equal(memberCall.status, 403, `${path} refuses the ungranted member (got ${memberCall.status}: ${JSON.stringify(memberCall.body)})`);
      assert.equal(memberCall.body.code, "E_NOT_PERMITTED");
      const ownerCall = await call(path, tokenOf(OWNER));
      assert.equal(ownerCall.status, 200, `${path} opens for the owner`);
    }
    // PORCH-320: the conversations route carries the projection VERBATIM —
    // the flat { conversations } shape the panel's list parser composes.
    // The double re-wrap that rendered the standing surface's row list
    // empty (and with it the pane's landed view) is pinned out.
    await mod.torch.service.converse({ actorDid: OWNER, text: "How is the hub?" });
    const list = await call("/agent/me/torch/conversations", tokenOf(OWNER));
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.ok(Array.isArray(list.body.conversations), `the projection rides flat: ${JSON.stringify(list.body)}`);
    assert.equal(list.body.conversations[0]?.id, "default", "the standing default's row rides the route");
    assert.ok(!Array.isArray(list.body.conversations?.conversations), "no nested re-wrap composes");
  } finally {
    listener.close();
  }
});

// ---------------------------------------------------------------------------
// ac-4 — no setup directive composes on the standing surface
// ---------------------------------------------------------------------------

test("a standing-interface turn composes no setup directive block: no setup state is read into the standing conversation", async () => {
  const { mod, calls } = await hubWithFixture();
  const turn = await mod.torch.service.converse({ actorDid: OWNER, text: "How is the hub?" });
  assert.ok(turn.text.length > 0);
  // The standing composition reads NO setup state — the directive's
  // insertion key is the hub's setup-incomplete fact, and the standing
  // surface never composes it (post-setup reopen: no directive of record).
  assert.equal(calls.bootstrapStatus, 0, "the standing turn never reads the setup progress state");
  assert.equal(calls.hubStatus, 0, "the standing turn reads nothing outside the turn's own tool calls");
  for (const entry of turn.entries) {
    assert.ok(!String(entry.text ?? "").includes("help this user set everything up"), "no directive block composes");
  }
  // And the source holds: no directive composition seam exists on the
  // standing chat's service — the future setup-mode directive (keyed to the
  // hub's setup-incomplete state) never rides the standing interface.
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, "../src/services/torch.service.js"), "utf8");
  assert.ok(!source.includes("help this user set everything up"), "no setup directive composes here");
  assert.ok(!source.includes("compositionGroup"), "no composition-group directive seam rides the standing chat");
});

// ---------------------------------------------------------------------------
// PORCH-319 — the parity surface's conversation seam: the member entries-page
// shape (one builder, one shape) and the ONE conversation write family
// (create/rename/delete), keyed to torch:hub
// ---------------------------------------------------------------------------

test("the standing chat's history read composes the member entries-page shape through the one builder — torch:hub only", async () => {
  const { mod } = await hubWithFixture();
  const turn = await mod.torch.service.converse({ actorDid: OWNER, text: "How is the hub?" });
  const session = turn.session;
  const page = await mod.torch.service.entries({ actorDid: OWNER, session });
  assert.equal(page.session.id, session, "the page's session row is the runtime session of record");
  assert.ok(Array.isArray(page.entries) && page.entries.length > 0, "the page carries the conversation's entries");
  assert.equal(page.entries[0].role, "user", "the turn's user row composes");
  assert.ok(Array.isArray(page.topics), "the page carries the session topic index (the selector's read path)");
  assert.equal(page.hasMore, false, "the page bound rides the read");
  // The gating class carries: an ungranted member refuses the read.
  await assert.rejects(
    () => mod.torch.service.entries({ actorDid: ALICE, session }),
    (error) => error.code === "E_NOT_PERMITTED" && /Only the owner/.test(error.message),
  );
  // And a foreign conversation id on a GRANTED caller resolves nowhere —
  // the read stays Torch-scoped (a member's session id is never reachable).
  await mod.torch.service.setChatGrant({ actorDid: OWNER, memberId: ALICE, granted: true });
  const aliceEntity = mod.conversationService.memberEntity(ALICE);
  const aliceSession = (await aliceEntity.sessions.list())[0];
  if (aliceSession) {
    const foreign = await mod.torch.service.entries({ actorDid: OWNER, session: aliceSession.id });
    assert.equal(foreign.entries.length, 0, "a member's session id resolves nowhere on Torch's read (Torch's own store is the only resolution)");
  }
});

test("the standing surface's conversation lifecycle rides the ONE member write family keyed to torch:hub — owner-class confirmed, audited", async () => {
  const { hub, mod } = await hubWithFixture({ memberBackend: new MapBackend(), jobsRows: [], workspaceRoot: mkdtempSync(join(tmpdir(), "torch-ws-live-")) });
  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const tokenOf = (did) => hub.sign(did);
  const call = async (method, path, token, body = undefined) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };

  try {
    // The write routes refuse the ungranted member with the audited family.
    for (const [method, path] of [
      ["POST", "/agent/me/torch/conversations"],
      ["PUT", "/agent/me/torch/conversations/sX9"],
      ["DELETE", "/agent/me/torch/conversations/sX9"],
    ]) {
      const memberCall = await call(method, path, tokenOf(ALICE), method === "POST" ? {} : method === "PUT" ? { label: "No" } : { confirm: true });
      assert.equal(memberCall.status, 403, `${method} ${path} refuses the ungranted member (got ${memberCall.status}: ${JSON.stringify(memberCall.body)})`);
      assert.equal(memberCall.body.code, "E_NOT_PERMITTED");
    }

    // The owner starts a fresh conversation.
    const created = await call("POST", "/agent/me/torch/conversations", tokenOf(OWNER), { label: "Setup notes" });
    assert.equal(created.status, 200, `create opens for the owner: ${JSON.stringify(created.body)}`);
    const conversationId = created.body.conversation?.id;
    assert.ok(conversationId, "create returns the conversation projection");
    assert.equal(created.body.conversation.label, "Setup notes");

    // The rename rides the ONE label write family; the entries page's
    // session projection carries the label.
    const renamed = await call("PUT", `/agent/me/torch/conversations/${conversationId}`, tokenOf(OWNER), { label: "Hub repair" });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.conversation.label, "Hub repair");
    const page = await call("GET", `/agent/me/torch/conversations/${conversationId}/entries`, tokenOf(OWNER));
    assert.equal(page.body.session.label, "Hub repair");

    // Delete: the confirm law lives in the family — a bare call never
    // deletes; the confirm composes the audited removal and the id
    // resolves nowhere after.
    const bare = await call("DELETE", `/agent/me/torch/conversations/${conversationId}`, tokenOf(OWNER), {});
    assert.equal(bare.status, 400, "a bare delete refuses before anything moves");
    assert.equal(bare.body.code, "E_CONVERSATION_DELETE_UNCONFIRMED");
    const landed = await call("DELETE", `/agent/me/torch/conversations/${conversationId}`, tokenOf(OWNER), { confirm: true });
    assert.equal(landed.status, 200, JSON.stringify(landed.body));
    assert.equal(landed.body.deleted, true);
    const after = await call("GET", `/agent/me/torch/conversations/${conversationId}/entries`, tokenOf(OWNER));
    assert.equal(after.status, 404, "the deleted conversation resolves nowhere after");

    // The audited rows of record: the family's own delete audit keys the
    // conversation's owner; the torch surface's own attribution row carries
    // the ACTOR beside the agent attribution (names, never DIDs where
    // resolvable).
    const deletedRows = await auditRows(mod, "conversation-deleted");
    assert.ok(deletedRows.length >= 1, "the landed delete audited in the ONE family");
    const torchRows = await auditRows(mod, "torch-conversation-deleted");
    assert.equal(torchRows.length, 1, "the surface's own attribution row landed");
    assert.equal(torchRows[0].actorIdentityRef, OWNER);
    assert.equal(torchRows[0].detail.agent, TORCH_ATTRIBUTION);
  } finally {
    listener.close();
  }
});
