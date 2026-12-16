// PORCH-212: the member projects — the ruled projects concept (the member
// creates projects, adds conversations to them, the panel renders them;
// the agent files workspace material into the member's projects). The
// serving rides member-scoped module routes, additive to the conversation
// envelope family; conversation membership rides the sessions model's real
// ids; the mirror's project buckets are the read-time filing projection.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";
import { mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";

import { createMemoryStore } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

import { WorkspaceService } from "../src/services/workspace.service.js";
import { createWorkspaceTools } from "../src/tools/workspace-tools.js";

const MEMBER = "did:porch:alice";
const MEMBER_B = "did:porch:mallory";

function seamAuditor() {
  const rows = [];
  return {
    rows,
    record: async (row) => {
      rows.push(row);
      return row;
    },
    list: async () => ({ rows }),
  };
}

/** A hub with the conversation store wired: the conversations list is the
 * membership's id source of record. */
async function conversationHub() {
  const hub = makeAgentHub({
    memberBackend: new MapBackend(),
    inferenceProviders: {
      "local-server": { name: "stub-local", providerClass: "local-server", complete: async ({ modelId }) => ({ text: "Hello from your agent", modelId }) },
    },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: "did:porch:admin", isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" });
  await mod.assignmentService.assign({ actorDid: "did:porch:admin", isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  return hub;
}

// ═════════════════ the service ═════════════════

test("projects refuse to exist before the member names their agent — fail closed, plainly", async () => {
  const hub = makeAgentHub({ memberBackend: new MapBackend() });
  const projects = hub.mod.memberProjectsService;
  await assertDenied(await projects.create({ memberId: MEMBER, name: "Home" }).catch((e) => e), "E_AGENT_REQUIRED", /Name your agent first/);
  await assertDenied(await projects.list(MEMBER).catch((e) => e), "E_AGENT_REQUIRED", /Name your agent first/);
});

test("the member creates projects, adds their own conversations, and the list renders the membership", async () => {
  const hub = await conversationHub();
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const projects = hub.mod.memberProjectsService;
  // The membership rides the ONE conversation list: open the live
  // conversation (the entry law mints the standing conversation).
  const conversations = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  assert.ok(conversations.length > 0);
  const conversationId = conversations[0].id;

  const created = await projects.create({ memberId: MEMBER, name: "Lakeside reno" });
  assert.equal(created.name, "Lakeside reno");
  assert.deepEqual(created.conversations, []);

  // A duplicate name refuses plainly — no second project of one name.
  await assertDenied(await projects.create({ memberId: MEMBER, name: " Lakeside  reno " }).catch((e) => e), "E_VALIDATION", /already have a project/);
  await assertDenied(await projects.create({ memberId: MEMBER, name: "   " }).catch((e) => e), "E_VALIDATION", /plain words/);

  const withMember = await projects.addConversation({ memberId: MEMBER, projectId: created.id, conversationId });
  assert.deepEqual(withMember.conversations.map((row) => row.id), [conversationId], "the projection joins the conversation list's own rows");
  assert.equal(withMember.conversations[0].label ?? null, conversations[0].label ?? null);

  // Idempotent add: already filed reads back unchanged, no duplicate ids.
  const again = await projects.addConversation({ memberId: MEMBER, projectId: created.id, conversationId });
  assert.deepEqual(again.conversations.map((row) => row.id), [conversationId]);

  // A foreign conversation id never enters the project (delegation law);
  // a foreign project id resolves nothing (the per-member scoping; a
  // member with no agent refuses before any row resolves).
  await assertDenied(await projects.addConversation({ memberId: MEMBER, projectId: created.id, conversationId: "session-of-someone-else" }).catch((e) => e), "E_VALIDATION", /not one of yours/);

  const rows = (await projects.list(MEMBER)).projects;
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].conversations.map((row) => row.id), [conversationId]);

  // Remove: the conversation leaves the membership; the record stays.
  const removed = await projects.removeConversation({ memberId: MEMBER, projectId: created.id, conversationId });
  assert.deepEqual(removed.conversations, []);
  await assertDenied(await projects.removeConversation({ memberId: MEMBER, projectId: created.id, conversationId }).catch((e) => e), "E_VALIDATION", /not in this project/);
  // A foreign project id resolves nothing (the per-member scoping; a
  // member with no agent refuses before any row resolves).
  await assertDenied(await projects.addConversation({ memberId: MEMBER_B, projectId: created.id, conversationId }).catch((e) => e), "E_AGENT_REQUIRED", /the projects open once it exists/);

  // Every mutation audited.
  const audited = (await hub.mod.auditService.list({ limit: 200 })).rows.filter((row) => row.type.startsWith("member-project"));
  assert.ok(audited.some((row) => row.type === "member-project.create" && row.detail.name === "Lakeside reno"));
  assert.ok(audited.some((row) => row.type === "member-project.conversation.add"));
  assert.ok(audited.some((row) => row.type === "member-project.conversation.remove"));
});

// ═════════════════ the agent's filing seam ═════════════════

const FILING_MEMBER = "did:porch:member-a";

function filingRoot() {
  const root = join(tmpdir(), "porch-projects-test", randomUUID());
  mkdirSync(root, { recursive: true });
  return root;
}

/** The member root's on-disk key from the public layout. */
function rootKeyOf(memberId) {
  return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

test("workspace_deliver with a project files the delivery under the member's project; an unknown name refuses plainly", async (t) => {
  const root = filingRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auditor = seamAuditor();
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: auditor });
  const store = createMemoryStore();
  const agents = { forMember: async (did) => (did === FILING_MEMBER ? { _id: "agent_1", name: "Jarvis" } : null) };
  const audit = { record: auditor.record, list: async () => ({ rows: auditor.rows }) };
  const { MemberProjectsService } = await import("../src/services/projects.service.js");
  const service = new MemberProjectsService({ projects: store.collection("member_projects"), conversations: null, agents, audit, now: () => "t0" });
  const created = await service.create({ memberId: FILING_MEMBER, name: "Home" });

  await workspace.write(FILING_MEMBER, { path: "reports/summary.md", content: "# Summary", via: "agent-tool" });
  const tools = createWorkspaceTools({ workspace, projects: () => service });
  const deliver = tools.find((tool) => tool.name === "workspace_deliver");
  const write = tools.find((tool) => tool.name === "workspace_write");

  const delivered = await deliver.run({ path: "reports/summary.md", note: "here you are", project: "Home" }, { memberId: FILING_MEMBER, sessionId: "conv-a" });
  assert.equal(delivered.filedUnder, "Home", "the filing names the project");
  await write.run({ path: "reports/extra.md", content: "extra", project: "Home" }, { memberId: FILING_MEMBER, sessionId: "conv-a" });

  // The audit provenance carries the filing: the mirror projects it.
  const deliverRow = auditor.rows.find((row) => row.type === "workspace-deliver" && row.detail.path === "reports/summary.md");
  assert.equal(deliverRow.detail.project, created.id, "the audit detail carries the project id of record");
  await write.run({ path: "reports/extra.md", content: "extra2" }, { memberId: FILING_MEMBER, sessionId: "conv-a" });

  // An unknown project name refuses plainly — never a silent misfiling.
  await assert.rejects(
    () => deliver.run({ path: "reports/summary.md", project: "Nowhere" }, { memberId: FILING_MEMBER, sessionId: "conv-a" }),
    /no project named “Nowhere”/,
  );
  // Nothing was misfiled by the refusal.
  const refusedRows = auditor.rows.filter((row) => row.detail?.project === "nowhere-project");
  assert.equal(refusedRows.length, 0);

  // The mirror groups the filed material under the project; an unfiled
  // write stays in the read-time unfiled bucket (never hidden).
  const mirror = workspace.mirror(
    workspace.list(FILING_MEMBER).files,
    [],
    await workspace.provenanceFor(FILING_MEMBER),
    [{ id: created.id, name: "Home", conversationIds: [], updatedAt: created.createdAt }],
  );
  const projectGroups = mirror.projects;
  assert.deepEqual(projectGroups.map((group) => group.name), ["Home"]);
  assert.ok(projectGroups[0].files.some((file) => file.path === "reports/summary.md"), "the delivered file renders under its project");
  assert.ok(!("sessions" in mirror) && mirror.unfiled.some((file) => file.path === "reports/extra.md"), "the latest unprojected write's conversation attribution decides — sessions never render as groups");
  // On-disk material is byte-identical — filing moved nothing.
  assert.equal(readFileSync(join(root, rootKeyOf(FILING_MEMBER), "reports", "summary.md"), "utf8"), "# Summary");
});

test("the filing project rides the member's OWN projects only — another member's name resolves nothing", async () => {
  const store = createMemoryStore();
  const agents = {
    forMember: async (did) => (did === FILING_MEMBER ? { _id: "agent_1", name: "Jarvis" } : did === MEMBER_B ? { _id: "agent_2", name: "Kit" } : null),
  };
  const audit = { record: async (row) => row, list: async () => ({ rows: [] }) };
  const { MemberProjectsService } = await import("../src/services/projects.service.js");
  const service = new MemberProjectsService({ projects: store.collection("member_projects"), conversations: null, agents, audit, now: () => "t0" });
  await service.create({ memberId: FILING_MEMBER, name: "Home" });

  // A member whose project it isn't resolves NOTHING by that name (the
  // per-member scoping; the filing tool's refusal composes on the null).
  assert.equal(await service.resolveForFiling(MEMBER_B, "Home"), null);
  const resolved = await service.resolveForFiling(FILING_MEMBER, "Home");
  assert.equal(resolved?.name, "Home", "the owner resolves the filing project by its name");
  assert.match(String(resolved?.id ?? ""), /^memberproject_/);
});

// ═════════════════ the REST vertical ═════════════════

async function startServer() {
  const hub = makeAgentHub({ memberBackend: new MapBackend() });
  await hub.mod.profileService.define({ actorDid: "did:porch:admin", isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" });
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const close = () => listener.close();
  return { hub, port, close };
}

async function call(port, path, { method = "GET", token = null, body = null } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

test("the projects vertical rides the member-scoped module routes: unsigned 401s, the member creates and lists", async () => {
  const srv = await startServer();
  try {
    const unsigned = await call(srv.port, "/me/projects");
    assert.equal(unsigned.status, 401, "unsigned calls refuse first");
    const member = srv.hub.sign(MEMBER);
    await call(srv.port, "/me/agent", { method: "POST", token: member, body: { name: "Jarvis" } });
    const created = await call(srv.port, "/me/projects", { method: "POST", token: member, body: { name: "Home" } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.project.name, "Home");
    const list = await call(srv.port, "/me/projects", { token: member });
    assert.deepEqual(list.body.projects.map((row) => row.name), ["Home"]);
    // Another signed member lists their own (empty) projects — never
    // another member's.
    const stranger = srv.hub.sign(MEMBER_B);
    await call(srv.port, "/me/agent", { method: "POST", token: stranger, body: { name: "Kit" } });
    const strangerList = await call(srv.port, "/me/projects", { token: stranger });
    assert.deepEqual(strangerList.body.projects, []);
    // The duplicate name refusal renders verbatim.
    const again = await call(srv.port, "/me/projects", { method: "POST", token: member, body: { name: "Home" } });
    assert.match(again.body.error, /already have a project/);
  } finally {
    srv.close();
  }
});
