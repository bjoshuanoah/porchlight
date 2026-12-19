// PORCH-212: the member projects — the ruled projects concept (the member
// creates projects, adds conversations to them, the panel renders them;
// the agent files workspace material into the member's projects). The
// serving rides member-scoped module routes, additive to the conversation
// envelope family; conversation membership rides the sessions model's real
// ids; the mirror's project buckets are the read-time filing projection.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";
import { mkdirSync, rmSync, readFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";

import { createMemoryStore } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { assembleAgentModule } from "../src/index.js";

import { WorkspaceService } from "../src/services/workspace.service.js";
import { createWorkspaceTools } from "../src/tools/workspace-tools.js";
import { projectDirName } from "../src/services/projects.service.js";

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

  // PORCH-222: the membership write of record is ONE audited move — the
  // member's panel (menus, drag, pickers) and the agent's self-management
  // all re-file through moveConversation. Moving into the project files
  // the conversation; a foreign conversation id refuses plainly (the
  // delegation law) and a foreign project id resolves nothing (the
  // per-member scoping; a member with no agent refuses before any row
  // resolves).
  const filed = await projects.moveConversation({ memberId: MEMBER, conversationId, projectId: created.id });
  assert.equal(filed.moved, true);
  assert.equal(filed.projectId, created.id);
  const withMember = await projects.list(MEMBER);
  assert.deepEqual(withMember.projects[0].conversations.map((row) => row.id), [conversationId],
    "the projection joins the conversation list's own rows");
  assert.equal(withMember.projects[0].conversations[0].label ?? null, conversations[0].label ?? null);

  // Idempotent move: already exactly there reads back unchanged.
  const again = await projects.moveConversation({ memberId: MEMBER, conversationId, projectId: created.id });
  assert.deepEqual(again, { moved: false, conversationId, projectId: created.id });

  // A foreign conversation id never enters the project (delegation law);
  // a foreign project id resolves nothing (the per-member scoping; a
  // member with no agent refuses before any row resolves).
  await assertDenied(await projects.moveConversation({ memberId: MEMBER, conversationId: "session-of-someone-else", projectId: created.id }).catch((e) => e), "E_VALIDATION", /not one of yours/);
  await assertDenied(await projects.moveConversation({ memberId: MEMBER, conversationId, projectId: "memberproject_not-one-of-yours" }).catch((e) => e), "E_VALIDATION", /not one of yours/);

  const rows = (await projects.list(MEMBER)).projects;
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].conversations.map((row) => row.id), [conversationId]);

  // Unfile: the conversation leaves the membership (to the unfiled group
  // — General); the conversation and its history stay, no record moves.
  const unfiled = await projects.moveConversation({ memberId: MEMBER, conversationId, projectId: null });
  assert.equal(unfiled.moved, true);
  assert.equal(unfiled.projectId, null);
  assert.deepEqual((await projects.list(MEMBER)).projects[0].conversations, []);
  // Un-filing an unfiled conversation is a no-op (already exactly there).
  assert.deepEqual(
    await projects.moveConversation({ memberId: MEMBER, conversationId, projectId: null }),
    { moved: false, conversationId, projectId: null },
  );
  await assertDenied(await projects.moveConversation({ memberId: MEMBER_B, conversationId, projectId: created.id }).catch((e) => e), "E_AGENT_REQUIRED", /the projects open once it exists/);

  // Every mutation audited (the move rows carry the audited attribution).
  const audited = (await hub.mod.auditService.list({ limit: 200 })).rows.filter((row) => row.type.startsWith("member-project"));
  assert.ok(audited.some((row) => row.type === "member-project.create" && row.detail.name === "Lakeside reno"));
  assert.ok(audited.some((row) => row.type === "member-project.conversation.move" && String(row.detail.toProjectId) === String(created.id)), "the file-in move audited");
  assert.ok(audited.some((row) => row.type === "member-project.conversation.move" && row.detail.toProjectId === null), "the unfile move audited");
});

// ═════════════════ one project per conversation; the re-file ═════════════════

test("moving a conversation between projects re-files it — it leaves every other project, one project per conversation at a time", async () => {
  const hub = await conversationHub();
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const projects = hub.mod.memberProjectsService;
  const conversations = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  const conversationId = conversations[0].id;

  const lakeside = await projects.create({ memberId: MEMBER, name: "Lakeside reno" });
  const taco = await projects.create({ memberId: MEMBER, name: "Taco Tuesday" });

  // File into Lakeside, then drag into Taco Tuesday: the conversation
  // leaves Lakeside (one project per conversation), lands in Taco
  // Tuesday, nothing duplicates, nothing else moves.
  await projects.moveConversation({ memberId: MEMBER, conversationId, projectId: lakeside.id });
  await projects.moveConversation({ memberId: MEMBER, conversationId, projectId: taco.id });
  const rows = (await projects.list(MEMBER)).projects;
  const lakesideRow = rows.find((row) => row.id === lakeside.id);
  const tacoRow = rows.find((row) => row.id === taco.id);
  assert.deepEqual(lakesideRow.conversations.map((row) => row.id), [], "the conversation left the old project");
  assert.deepEqual(tacoRow.conversations.map((row) => row.id), [conversationId], "the conversation landed in the new project");
  const totalRefs = rows.reduce((count, row) => count + row.conversations.length, 0);
  assert.equal(totalRefs, 1, "one membership for the conversation — nothing mints or duplicates");

  // The audited move carries fromProjectIds for the re-file.
  const audited = (await hub.mod.auditService.list({ limit: 300 })).rows
    .filter((row) => row.type === "member-project.conversation.move");
  assert.ok(audited.some((row) => String(row.detail.fromProjectIds) === String([lakeside.id]) && String(row.detail.toProjectId) === String(taco.id)),
    "the re-file's audit row carries the old and new projects");
});

test("projectForConversation resolves a conversation's project of record; unfiled resolves null; a foreign member's rows never resolve", async () => {
  const hub = await conversationHub();
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const projects = hub.mod.memberProjectsService;
  const conversations = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  const conversationId = conversations[0].id;

  // Unfiled: no membership anywhere resolves null (no invented framing).
  assert.equal(await projects.projectForConversation(MEMBER, conversationId), null);

  const created = await projects.create({ memberId: MEMBER, name: "Lakeside reno" });
  await projects.moveConversation({ memberId: MEMBER, conversationId, projectId: created.id });
  const found = await projects.projectForConversation(MEMBER, conversationId);
  assert.equal(found?.name, "Lakeside reno");
  assert.deepEqual(found?.conversationIds, [conversationId], "the block consumes the project's membership ids from the same read");

  // Another member's project world never resolves this conversation.
  await assertDenied(await projects.projectForConversation(MEMBER_B, conversationId).catch((e) => e), "E_AGENT_REQUIRED", /Name your agent first/);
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

const enc = encodeURIComponent;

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
    const strangerToken = srv.hub.sign(MEMBER_B);
    await call(srv.port, "/me/agent", { method: "POST", token: strangerToken, body: { name: "Kit" } });
    const strangerList = await call(srv.port, "/me/projects", { token: strangerToken });
    assert.deepEqual(strangerList.body.projects, []);
    // The duplicate name refusal renders verbatim.
    const again = await call(srv.port, "/me/projects", { method: "POST", token: member, body: { name: "Home" } });
    assert.match(again.body.error, /already have a project/);

    // PORCH-222: the membership write rides the REST vertical as the ONE
    // audited move — the member files their standing conversation into
    // Home, then unfiles it (the conversation and its history stay).
    const stream = await call(srv.port, "/me/conversations", { token: member });
    const conversationId = stream.body.conversations?.[0]?.id;
    assert.ok(conversationId, "the member's standing conversation resolves (the entry law mints it)");
    const filed = await call(srv.port, `/me/projects/${enc(created.body.project.id)}/conversations`, { method: "POST", token: member, body: { conversationId } });
    assert.equal(filed.status, 200, JSON.stringify(filed.body));
    assert.equal(filed.body.moved.projectId, created.body.project.id);
    const filedList = await call(srv.port, "/me/projects", { token: member });
    assert.deepEqual(filedList.body.projects[0].conversations.map((row) => row.id), [conversationId]);
    const unfiled = await call(srv.port, `/me/projects/${enc(created.body.project.id)}/conversations/${enc(conversationId)}`, { method: "DELETE", token: member });
    assert.equal(unfiled.status, 200, JSON.stringify(unfiled.body));
    assert.equal(unfiled.body.moved.projectId, null);
    const unfiledList = await call(srv.port, "/me/projects", { token: member });
    assert.deepEqual(unfiledList.body.projects[0].conversations, []);
    // A foreign member's project id resolves nothing on the POST (never a
    // leak); the unsigned write refuses first.
    const stranger = srv.hub.sign(MEMBER_B);
    const foreign = await call(srv.port, `/me/projects/${encodeURIComponent(created.body.project.id)}/conversations`, { method: "POST", token: stranger, body: { conversationId } });
    assert.match(foreign.body.error, /not one of yours|not one of theirs/);
    const unsignedWrite = await call(srv.port, `/me/projects/${enc(created.body.project.id)}/conversations`, { method: "POST", body: { conversationId } });
    assert.equal(unsignedWrite.status, 401);
  } finally {
    srv.close();
  }
});

// ═════════════════ the agent's self-management (PORCH-222, the reshape) ═════════════════

const ADMIN = "did:porch:admin";

/** The projects hub: the assembled module with the loop's inference
 * replaced by a scripted stub — tool calls forced by the script, exactly
 * the real loop (the backone.test.js harness pattern). */
function makeProjectsHub({ memberNames = null, workspaceRoot = null } = {}) {
  const memory = createMemoryStore();
  const script = [];
  const calls = [];
  const events = []; // { did, envelope } — the live fan-out collector
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (call) => {
      calls.push(call);
      if (script.length > 0) return { ...script.shift(), modelId: call?.modelId };
      return { text: "Done.", toolCalls: [] };
    },
  };
  const mod = assembleAgentModule(memory, {
    verifySession: async () => null,
    adminFacts: { isAdmin: async () => false },
    familyFacts: { familiesForMember: async () => [], familiesForActor: async () => [] },
    memberBackend: new MapBackend(),
    conversationEmit: (did, envelope) => events.push({ did, envelope }),
    inferenceProviders: { "local-server": provider },
    ...(memberNames ? { memberNames } : {}),
    ...(workspaceRoot ? { workspaceRoot } : {}),
  });
  return { mod, store: memory, calls, script, events };
}

async function projectsReady(hub) {
  const profile = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" });
  await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  return hub;
}

const systemOf = (call) => call?.messages?.find((message) => message.role === "system")?.content ?? "";
const toolEntriesOf = (settled) => settled.toolEntries.map((entry) => JSON.parse(entry.text));

test("the agent creates a project and files a conversation on the member's behalf — the audited registry family, never minting a conversation", async () => {
  const hub = makeProjectsHub();
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const before = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  const conversationId = before[0].id;

  hub.script.push(
    { text: "", toolCalls: [{ name: "project_create", args: { name: "Taco Tuesday" } }, { name: "project_move_conversation", args: { conversation: conversationId, project: "Taco Tuesday" } }] },
    { text: "Filed today's chat under Taco Tuesday.", toolCalls: [] },
  );
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "get this conversation organized under taco tuesday, please" });

  assert.ok(settled.toolsUsed.includes("project_create") && settled.toolsUsed.includes("project_move_conversation"),
    "both tools executed through the registry");
  const rows = (await hub.mod.memberProjectsService.list(MEMBER)).projects;
  assert.deepEqual(rows.map((row) => row.name), ["Taco Tuesday"], "the agent-created project is an ordinary member project");
  assert.deepEqual(rows[0].conversations.map((row) => row.id), [conversationId], "the agent filed the member's conversation under it");

  const audit = (await hub.mod.auditService.list({ limit: 50 })).rows.filter((row) => row.type.startsWith("member-project"));
  assert.ok(audit.some((row) => row.type === "member-project.create" && row.detail.name === "Taco Tuesday"), "the create audited");
  const moves = audit.filter((row) => row.type === "member-project.conversation.move");
  assert.ok(moves.some((row) => String(row.detail.toProjectId) === String(rows[0].id) && rows.some((r) => r.id === row.detail.toProjectId)),
    "the agent's move audited (the ONE membership move write path, attribution riding every mutation)");

  // The containment law: the self-management family never mints a
  // conversation — the member's stream count is byte-identical.
  const after = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  assert.equal(after.length, before.length, "the agent organizes; it never creates conversations");
});

test("the agent's self-management refuses plainly: an unknown project name, a foreign conversation, a missing name", async () => {
  const hub = makeProjectsHub();
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const before = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  const conversationId = before[0].id;

  hub.script.push(
    { text: "", toolCalls: [{ name: "project_move_conversation", args: { conversation: conversationId, project: "No Such Project" } }] },
    { text: "", toolCalls: [{ name: "project_move_conversation", args: { conversation: "someone-elses-session", project: "" } }] },
    { text: "", toolCalls: [{ name: "project_create", args: { name: "   " } }] },
    { text: "I couldn't file that.", toolCalls: [] },
  );
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "file things away for me" });
  const outcomes = toolEntriesOf(settled);
  const errors = outcomes.filter((entry) => entry.error);
  assert.equal(errors.length, 3, "every refusal rendered as the tool row's honest error");
  assert.ok(errors[0].error.includes("No Such Project"), "an unknown project name refuses plainly (never a silent misfiling)");
  assert.ok(errors[1].error.includes("not one of yours"), "a foreign conversation id refuses plainly (the delegation law)");
  assert.ok(errors[2].error.includes("plain words"), "a missing/empty name refuses plainly");

  // Nothing was created, nothing moved: a hub with zero projects and an
  // unfiled conversation.
  const rows = (await hub.mod.memberProjectsService.list(MEMBER)).projects;
  assert.deepEqual(rows, [], "the refused family minted no project");
  assert.equal((await hub.mod.memberProjectsService.projectForConversation(MEMBER, conversationId)), null);

  // Another member's world never resolves: the acting member's authority
  // is exactly member-derived (a member with no agent refuses first).
  await assertDenied(await hub.mod.memberProjectsService.moveConversation({ memberId: MEMBER_B, conversationId, projectId: null }).catch((e) => e), "E_AGENT_REQUIRED", /Name your agent first/);
});

test("project_move_conversation with no project unfiles to General; the agent-created project is the member's own to re-file", async () => {
  const hub = makeProjectsHub();
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const before = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  const conversationId = before[0].id;

  hub.script.push(
    { text: "", toolCalls: [{ name: "project_create", args: { name: "Lakeside reno" } }, { name: "project_move_conversation", args: { conversation: conversationId, project: "Lakeside reno" } }] },
    { text: "", toolCalls: [{ name: "project_move_conversation", args: { conversation: conversationId } }] },
    { text: "Unfiled as asked.", toolCalls: [] },
  );
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "put it away for now" });
  assert.ok(settled.toolsUsed.includes("project_move_conversation"));
  const rows = (await hub.mod.memberProjectsService.list(MEMBER)).projects;
  assert.deepEqual(rows[0].conversations, [], "the unfile move cleared the membership");
  assert.equal(await hub.mod.memberProjectsService.projectForConversation(MEMBER, conversationId), null);
});

// ═════════════════ PORCH-238: the agent moves its own conversation ═════════════════

test("the agent files its own working conversation — the acting session is one of the member's own, and the live field report's decorated reference resolves to the real id", async () => {
  const workspaceRoot = join(tmpdir(), `porch-238-${process.pid}-${Date.now()}`);
  mkdirSync(workspaceRoot, { recursive: true });
  const hub = makeProjectsHub({ memberNames: async (dids) => dids.map((did) => ({ did, displayName: "Brian" })), workspaceRoot });
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  // A settled prior turn: the first-exchange naming machinery (the hub's
  // own turn law) fires on THIS conversation's opening exchange, so the
  // containment asserts below read an already-named conversation.
  hub.script.push({ text: "Good morning, sir.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "good morning" });
  const before = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  const acting = before[0].id;

  // The workspace material riding the acting conversation: it must
  // re-project under the new project on the next mirror read (ac-4).
  await hub.mod.memberWorkspaceService.intake(MEMBER, {
    fileName: "castle-notes.md", mime: "text/markdown", bytes: Buffer.from("# castle visitors"), session: acting,
  });
  const intakeMirror = await hub.mod.memberWorkspaceService.mirror(MEMBER);
  assert.ok(intakeMirror.unfiled.some((file) => file.path === "castle-notes.md"),
    "the conversation's material rides unfiled until the membership moves");

  hub.script.push(
    { text: "", toolCalls: [{ name: "project_create", args: { name: "Snek" } }] },
    // THE field report's exact shape (live store, e000001031, Dec 17
    // 04:02): the decorated "session <id>" reference the model carried —
    // refused then, resolved now against the member's real ids of record.
    { text: "", toolCalls: [{ name: "project_move_conversation", args: { conversation: `session ${acting}`, project: "Snek" } }] },
    { text: "Filed, sir.", toolCalls: [] },
  );
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "file this chat under snek" });
  const outcomes = toolEntriesOf(settled);
  assert.equal(outcomes.length, 2, "the create and the move both executed through the registry");
  assert.ok(outcomes.every((entry) => entry.ok), `every tool call succeeded: ${JSON.stringify(outcomes)}`);
  assert.ok(outcomes[1].result.includes(`“${acting}”`), "the move's own reply names the resolved real id, never the decorated reference");

  const rows = (await hub.mod.memberProjectsService.list(MEMBER)).projects;
  assert.deepEqual(rows.map((row) => row.name), ["Snek"]);
  assert.deepEqual(rows[0].conversations.map((row) => row.id), [acting],
    "the conversation the agent worked in carries the membership");

  // The audited attribution of record (ac-3): resolved display names
  // beside the acting agent's id, on every mutated family.
  const audit = (await hub.mod.auditService.list({ limit: 50 })).rows.filter((row) => row.type.startsWith("member-project"));
  const moveRow = audit.find((row) => row.type === "member-project.conversation.move");
  const createRow = audit.find((row) => row.type === "member-project.create");
  assert.ok(moveRow && createRow, "both mutations audited");
  assert.equal(moveRow.detail.agentName, "Jarvis", "the agent's attribution resolves its display name");
  assert.equal(moveRow.detail.memberName, "Brian", "the owning member's attribution resolves the display name");
  assert.equal(createRow.detail.agentName, "Jarvis", "every mutation carries the same resolved names");
  assert.deepEqual(moveRow.detail.fromProjectIds, [], "one real move audited with its real from-state");

  // The live fan-out (ac-4): ONE envelope per real move on the member's
  // own channels; the create lands none.
  const projectsEvents = hub.events.filter((row) => row.envelope.type === "projects.change");
  assert.equal(projectsEvents.length, 1);
  assert.equal(projectsEvents[0].did, MEMBER, "the envelope is member-keyed");
  assert.deepEqual(projectsEvents[0].envelope.conversationId, acting, "the envelope names the moved conversation");
  assert.deepEqual(projectsEvents[0].envelope.projectId, rows[0].id, "the envelope names its project");

  // The containment laws (ac-3): nothing minted, nothing titled, exactly
  // one project carries the membership.
  const after = (await hub.mod.conversationService.conversations(MEMBER)).conversations;
  assert.equal(after.length, before.length, "the move never mints a conversation");
  assert.deepEqual(after.find((row) => row.id === acting).label, before.find((row) => row.id === acting).label,
    "the move never titles a conversation");

  // The idempotent move lands nothing: no write, no audit row, no
  // envelope.
  const again = await hub.mod.memberProjectsService.moveConversation({ memberId: MEMBER, conversationId: acting, projectId: rows[0].id });
  assert.deepEqual(again, { moved: false, conversationId: acting, projectId: rows[0].id });
  const auditAfter = (await hub.mod.auditService.list({ limit: 50 })).rows.filter((row) => row.type === "member-project.conversation.move");
  assert.equal(auditAfter.length, 1, "the no-op move landed no extra audit row");
  assert.equal(hub.events.filter((row) => row.envelope.type === "projects.change").length, 1, "the no-op move fanned out nothing");

  // The pair-2 mirror law (ac-4): the conversation's workspace material
  // re-projects under its new project at the next read.
  const mirror = await hub.mod.memberWorkspaceService.mirror(MEMBER);
  const snek = mirror.projects.find((group) => group.name === "Snek");
  assert.ok(snek, "the project group renders");
  assert.ok(snek.files.some((file) => file.path === "castle-notes.md"),
    "the acting conversation's material re-projected under the new project");
  assert.ok(!mirror.unfiled.some((file) => file.path === "castle-notes.md"), "the unfiled bucket released it");
});

test("the scope perimeter holds: an undecorated foreign reference, a decorated foreign one, a partial id, an ambiguous reference, and an empty one all refuse plainly", async () => {
  const hub = makeProjectsHub();
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const standing = (await hub.mod.conversationService.conversations(MEMBER)).conversations[0].id;
  const { conversation: second } = await hub.mod.conversationService.createConversation(MEMBER);
  const projects = hub.mod.memberProjectsService;
  const created = await projects.create({ memberId: MEMBER, name: "Scope" });

  await assertDenied(await projects.moveConversation({ memberId: MEMBER, conversationId: "someone-elses-session", projectId: created.id }).catch((e) => e), "E_VALIDATION", /not one of yours/);
  await assertDenied(await projects.moveConversation({ memberId: MEMBER, conversationId: "session someone-elses-session", projectId: created.id }).catch((e) => e), "E_VALIDATION", /not one of yours/);
  await assertDenied(await projects.moveConversation({ memberId: MEMBER, conversationId: "the porch camera notes", projectId: created.id }).catch((e) => e), "E_VALIDATION", /not one of yours/);
  await assertDenied(await projects.moveConversation({ memberId: MEMBER, conversationId: `${standing}-clone`, projectId: created.id }).catch((e) => e), "E_VALIDATION", /not one of yours/);
  await assertDenied(await projects.moveConversation({ memberId: MEMBER, conversationId: `${standing} or ${second.id}`, projectId: created.id }).catch((e) => e), "E_VALIDATION", /matches several/);
  await assertDenied(await projects.moveConversation({ memberId: MEMBER, conversationId: "   ", projectId: created.id }).catch((e) => e), "E_VALIDATION", /Name the conversation/);

  const rows = (await projects.list(MEMBER)).projects;
  assert.deepEqual(rows[0].conversations, [], "no refused reference ever filed anything");
  assert.equal(hub.events.some((row) => row.envelope.type === "projects.change"), false, "no live envelope rode a refusal");
});

// ═════════════════ the project-context memory block (PORCH-222) ═════════════════

test("a turn in a project conversation carries the project-context block: the project's other conversations' topic summaries plus the explicit in-context line; unfiled composes nothing; a member-retired topic never enters", async () => {
  const hub = makeProjectsHub();
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  // The member's standing conversation stays unfiled throughout — the
  // negative control for the unfiled group (it composes no block).
  await hub.mod.conversationService.conversations(MEMBER);
  const { conversation: deck } = await hub.mod.conversationService.createConversation(MEMBER);

  // The deck conversation gains a real entry (the runtime's own topic
  // record rides from the turn), then its topic carries the refreshed
  // title + summary the runtime generates.
  hub.script.push({ text: "Cedar decking it is — I'll price planks.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "let's plan the deck rebuild", session: deck.id });
  const entity = hub.mod.conversationService.memberEntity(MEMBER);
  const topic = await entity.topics.ensure("general");
  await entity.topics.setFields(topic.id, { title: "Deck rebuild", summary: "The member is rebuilding the deck with cedar planks at the lakeside cabin." });

  // The member files the deck conversation into Lakeside reno.
  const projects = hub.mod.memberProjectsService;
  const project = await projects.create({ memberId: MEMBER, name: "Lakeside reno" });
  await projects.moveConversation({ memberId: MEMBER, conversationId: deck.id, projectId: project.id });

  // A turn in the project conversation composes the block.
  hub.script.push({ text: "Your deck notes say cedar.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "what am I working on here?", session: deck.id });
  const projectCall = hub.calls.at(-1);
  const projectSystem = systemOf(projectCall);
  assert.ok(projectSystem.includes("Project context: the conversation you are in belongs to the member's project “Lakeside reno”"),
    "the explicit in-context line composes with the project's name of record");
  assert.ok(projectSystem.includes("Deck rebuild — The member is rebuilding the deck with cedar planks at the lakeside cabin."),
    "the project's other conversation's topic summary rides the block from the one store");

  // A turn in the standing (unfiled) conversation composes NONE.
  hub.script.push({ text: "Anything you say.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "and what about here?" });
  const unfiledSystem = systemOf(hub.calls.at(-1));
  assert.ok(!unfiledSystem.includes("Project context:"), "the unfiled group composes no project block (no invented framing)");

  // Member curation carries: retiring the topic drops it from the block
  // (the runtime guards hold; nothing overrides the member's choice).
  await entity.topics.setFields(topic.id, { deprecated: true, deprecatedManuallySet: true });
  hub.script.push({ text: "Your deck notes say cedar.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "again, what am I working on?", session: deck.id });
  const retiredSystem = systemOf(hub.calls.at(-1));
  assert.ok(retiredSystem.includes("Project context: the conversation you are in belongs to the member's project “Lakeside reno”"),
    "the explicit line still composes");
  // The engine's own [Memory] trace for the session's topic carries the
  // title-only flagged row; the BLOCK's summary row is what curation
  // retired: the member-retired summary never enters the composed block.
  assert.ok(!retiredSystem.includes("rebuilding the deck with cedar planks"), "a member-retired topic's summary never enters the block");

  // Moving the conversation out re-composes from the next turn.
  await projects.moveConversation({ memberId: MEMBER, conversationId: deck.id, projectId: null });
  hub.script.push({ text: "Of course.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "one more, after the move", session: deck.id });
  const movedSystem = systemOf(hub.calls.at(-1));
  assert.ok(!movedSystem.includes("Project context:"), "membership edits re-compose the block from the next turn (dynamic per turn)");
});

// ═════════════════ the project workspace-directory seeding (PORCH-247) ═════════════════

function freshWorkspaceRoot(tag) {
  const root = join(tmpdir(), `porch-247-${tag}-${process.pid}-${randomUUID()}`);
  mkdirSync(root, { recursive: true });
  return root;
}

function memberKey(memberId) {
  return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

test("projectDirName: the slug-normalized name of record — readable case carries, unsafe runs collapse, edge dashes strip, nothing slug-safe falls back", async () => {
  assert.equal(projectDirName("Snek Castles"), "Snek-Castles");
  assert.equal(projectDirName("Taco Tuesday!!"), "Taco-Tuesday");
  assert.equal(projectDirName("A/B: C?"), "A-B-C");
  assert.equal(projectDirName("  spaced  out  "), "spaced-out");
  assert.equal(projectDirName("--wrapped--"), "wrapped");
  assert.equal(projectDirName("///***"), "project");
  assert.equal(projectDirName("snek"), "snek");
  assert.equal(projectDirName(null), "project");
});

test("a created project seeds its workspace directory — the member path and the agent's registry path both, idempotently, machinery-audited", async (t) => {
  const root = freshWorkspaceRoot("seed");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = makeProjectsHub({ workspaceRoot: root });
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  // The member path: creation through the service (the member controller's
  // exact funnel) seeds the directory immediately.
  const memberCreated = await hub.mod.memberProjectsService.create({ memberId: MEMBER, name: "Snek Castles" });
  assert.equal(memberCreated.workspaceDir, "Snek-Castles", "the projection carries the seeded directory claim");
  assert.equal(existsSync(join(root, memberKey(MEMBER), "Snek-Castles")), true, "the directory stands in the member's workspace");
  assert.equal(statSync(join(root, memberKey(MEMBER), "Snek-Castles")).isDirectory(), true, "it is a real directory, not a metadata tag");

  // The agent's registry path: the project_create tool runs through the
  // same funnel (the assembled loop executing the registry tool).
  hub.script.push(
    { text: "", toolCalls: [{ name: "project_create", args: { name: "Lakeside reno" } }] },
    { text: "Project ready.", toolCalls: [] },
  );
  await hub.mod.conversationService.send({ did: MEMBER, text: "start a project for the lake house reno" });
  const rows = (await hub.mod.memberProjectsService.list(MEMBER)).projects;
  const lakeside = rows.find((row) => row.name === "Lakeside reno");
  assert.ok(lakeside, "the agent-created project is an ordinary member project");
  assert.equal(lakeside.workspaceDir, "Lakeside-reno", "the registry path seeds under the slug-normalized name too");
  assert.equal(existsSync(join(root, memberKey(MEMBER), "Lakeside-reno")), true, "the agent path's directory stands");

  // Machinery attribution: the seeding rows carry the hub's own act —
  // actorIdentityRef null (renders "the hub", never a member or agent
  // identity), the project's id riding the detail.
  const audit = (await hub.mod.auditService.list({ limit: 50 })).rows.filter((row) => row.type === "workspace-dir-seed");
  assert.equal(audit.length, 2, "each creation landed exactly one machinery seed row");
  for (const row of audit) {
    assert.equal(row.actorIdentityRef, null, "the seeding audit row carries machinery attribution, never a member or agent one");
    assert.ok(row.detail.project, "the row names the project it seeded for");
    assert.equal(row.detail.via, "project-seed");
    assert.ok(row.detail.path, "the row carries the seeded path (resolved names law: paths, never DIDs in prose)");
  }

  // Idempotence: a re-run over existing projects no-ops — no second row,
  // no directory write.
  const rowsBefore = audit.length;
  const summary = await hub.mod.memberProjectsService.ensureWorkspaceDirs();
  assert.deepEqual(
    { seeded: [...summary.seeded].sort(), present: [...summary.present].sort() },
    { seeded: [], present: rows.map((row) => row.id).sort() },
    "every directory already stands — the pass no-ops",
  );
  const auditAfter = (await hub.mod.auditService.list({ limit: 50 })).rows.filter((row) => row.type === "workspace-dir-seed");
  assert.equal(auditAfter.length, rowsBefore, "a repeat run lands no audit row (no-op rows land nothing)");
  assert.equal(existsSync(join(root, memberKey(MEMBER), "Lakeside-reno")), true, "the no-op left every directory standing");
});

test("seeding creates only — a pre-existing file never moves and a file squatting at the name is a plain skip, never an overwrite", async (t) => {
  const root = freshWorkspaceRoot("nomove");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = makeProjectsHub({ workspaceRoot: root });
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  // The member's workspace already carries material: a loose file and —
  // the pointed case — a FILE exactly where "Ghost Town"'s directory
  // would go (the workspace's reality predates the project).
  mkdirSync(join(root, memberKey(MEMBER)), { recursive: true });
  writeFileSync(join(root, memberKey(MEMBER), "loose-notes.txt"), "keep me");
  writeFileSync(join(root, memberKey(MEMBER), "Ghost-Town"), "a real file, not a directory");

  const ghost = await hub.mod.memberProjectsService.create({ memberId: MEMBER, name: "Ghost Town" });
  assert.equal(ghost.workspaceDir, null, "the skipped seeding carries no directory claim it cannot back");
  const ghostContent = readFileSync(join(root, memberKey(MEMBER), "Ghost-Town"), "utf8");
  assert.equal(ghostContent, "a real file, not a directory", "the file was never overwritten");
  assert.equal(statSync(join(root, memberKey(MEMBER), "Ghost-Town")).isDirectory(), false, "nothing converted or moved the file");
  assert.equal(readFileSync(join(root, memberKey(MEMBER), "loose-notes.txt"), "utf8"), "keep me", "existing material stands untouched");

  const normal = await hub.mod.memberProjectsService.create({ memberId: MEMBER, name: "Snek" });
  assert.equal(normal.workspaceDir, "Snek", "the unaffected project seeds normally beside the skip");
  assert.equal(existsSync(join(root, memberKey(MEMBER), "Snek")), true);
  const audit = (await hub.mod.auditService.list({ limit: 50 })).rows.filter((row) => row.type === "workspace-dir-seed");
  assert.equal(audit.length, 1, "the skip landed no machinery row — only the real creation did");
});

test("the retroactive pass seeds projects predating the machinery — exactly once, machinery-attributed, nothing moved", async (t) => {
  const root = freshWorkspaceRoot("retro");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = makeProjectsHub({ workspaceRoot: root });
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  await hub.mod.memberAgentService.create({ actorDid: MEMBER_B, name: "Perry" });

  // Three pre-machinery project rows: two plain, one for the second
  // member (the pass covers every member's projects), one whose slug name
  // is squatted by a file (the skip case).
  const projects = hub.store.collection("member_projects");
  await projects.insertOne({ _id: "memberproject_old-a", memberId: MEMBER, agentId: "agent-a", name: "Old Deck", conversationIds: [], createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  await projects.insertOne({ _id: "memberproject_old-b", memberId: MEMBER, agentId: "agent-a", name: "Old Deck Files!!", conversationIds: [], createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" });
  await projects.insertOne({ _id: "memberproject_other", memberId: MEMBER_B, agentId: "agent-b", name: "Mallory Notes", conversationIds: [], createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z" });
  mkdirSync(join(root, memberKey(MEMBER)), { recursive: true });
  mkdirSync(join(root, memberKey(MEMBER_B)), { recursive: true });
  writeFileSync(join(root, memberKey(MEMBER), "Old-Deck-Files"), "squatting file");
  writeFileSync(join(root, memberKey(MEMBER), "precious.md"), "never moved");

  const first = await hub.mod.memberProjectsService.ensureWorkspaceDirs();
  assert.equal(first.seeded.length, 2, "two projects gained their directories (the squatted one skipped)");
  assert.equal(existsSync(join(root, memberKey(MEMBER), "Old-Deck")), true, "the first predating project gained its directory");
  assert.equal(existsSync(join(root, memberKey(MEMBER_B), "Mallory-Notes")), true, "every member's projects are covered — the second member's too");
  assert.equal(readFileSync(join(root, memberKey(MEMBER), "Old-Deck-Files"), "utf8"), "squatting file", "the squatting file was never overwritten or moved");
  assert.equal(readFileSync(join(root, memberKey(MEMBER), "precious.md"), "utf8"), "never moved", "no existing file ever moves on a seeding run");

  const records = await projects.find({});
  const oldDeck = records.find((row) => row._id === "memberproject_old-a");
  const other = records.find((row) => row._id === "memberproject_other");
  assert.equal(oldDeck.workspaceDir, "Old-Deck", "the record carries its workspaceDir claim");
  assert.equal(other.workspaceDir, "Mallory-Notes", "the second member's record carries its claim");
  const squatted = records.find((row) => row._id === "memberproject_old-b");
  assert.equal(squatted.workspaceDir ?? null, null, "the skipped project carries no directory claim");

  const audit = (await hub.mod.auditService.list({ limit: 50 })).rows.filter((row) => row.type === "workspace-dir-seed");
  assert.equal(audit.length, 2, "exactly one machinery row per actual creation");
  for (const row of audit) assert.equal(row.actorIdentityRef, null, "machinery attribution on every retroactive row");

  // Exactly once: the second pass no-ops everything — no new rows, no
  // second writes.
  const second = await hub.mod.memberProjectsService.ensureWorkspaceDirs();
  assert.equal(second.seeded.length, 0, "the second pass created nothing (exactly once)");
  assert.deepEqual([...second.present].sort(), ["memberproject_old-a", "memberproject_other"], "the standing directories no-op");
  const auditAfter = (await hub.mod.auditService.list({ limit: 50 })).rows.filter((row) => row.type === "workspace-dir-seed");
  assert.equal(auditAfter.length, 2, "no-op rows land no audit rows");
});

test("the context anchor: a turn in a project conversation carries the project's workspace directory path; the unfiled group composes none; an unseeded project anchors nothing", async (t) => {
  const root = freshWorkspaceRoot("anchor");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = makeProjectsHub({ workspaceRoot: root });
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const standing = (await hub.mod.conversationService.conversations(MEMBER)).conversations[0].id;
  const { conversation: deck } = await hub.mod.conversationService.createConversation(MEMBER);

  const projects = hub.mod.memberProjectsService;
  const project = await projects.create({ memberId: MEMBER, name: "Snek Castles" });
  await projects.moveConversation({ memberId: MEMBER, conversationId: deck.id, projectId: project.id });

  hub.script.push({ text: "Castle notes filed.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "start on the castle report", session: deck.id });
  // The turn's composed notes ride the main loop's call (a conversation-
  // naming call may follow it) — search every composed system prompt.
  const anchorOf = (needle) => hub.calls.map((call) => systemOf(call)).filter((sys) => sys.includes(needle)).length > 0;
  assert.ok(
    anchorOf("Project anchor: the project's workspace directory is “Snek-Castles/” — file the work you do for this project there."),
    "the anchor line carries the project's workspace directory path (the agent files work under it without being told)",
  );

  // The unfiled group composes no project block at all — no anchor either.
  const callsBefore = hub.calls.length;
  hub.script.push({ text: "Sure.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "and over here?" });
  assert.ok(!hub.calls.slice(callsBefore).some((call) => systemOf(call).includes("Project anchor:")), "the unfiled conversation composes no anchor");

  // A project with no directory claim yet (a pre-machinery record the
  // retroactive pass has not reached) anchors nothing — never an invented
  // path — while the block's head line still composes.
  await hub.store.collection("member_projects").insertOne({
    _id: "memberproject_pre-seed",
    memberId: MEMBER,
    agentId: (await hub.mod.memberAgentService.forMember(MEMBER))?._id ?? "agent-x",
    name: "Snek Castles",
    conversationIds: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  });
  await projects.moveConversation({ memberId: MEMBER, conversationId: standing, projectId: "memberproject_pre-seed" });
  hub.script.push({ text: "Working on it.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "and now?", session: standing });
  const unseededSystems = hub.calls.slice(callsBefore).map((call) => systemOf(call)).join("\n");
  assert.ok(unseededSystems.includes("Project context: the conversation you are in belongs to the member's project “Snek Castles”"), "the head line composes regardless");
  assert.ok(!unseededSystems.includes("Project anchor:"), "a project with no directory claim anchors nothing");
});

test("the seeded directory renders as a plain real folder and holds stable — membership moves never touch it, and no rename surface follows project names", async (t) => {
  const root = freshWorkspaceRoot("stable");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = makeProjectsHub({ workspaceRoot: root });
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const standing = (await hub.mod.conversationService.conversations(MEMBER)).conversations[0].id;
  const { conversation: deck } = await hub.mod.conversationService.createConversation(MEMBER);

  const projects = hub.mod.memberProjectsService;
  const project = await projects.create({ memberId: MEMBER, name: "Snek Castles" });
  await projects.moveConversation({ memberId: MEMBER, conversationId: deck.id, projectId: project.id });

  // The browser's real tree renders the seeded directory as an ordinary
  // folder row — kind "dir", nothing special-cased, no project grouping.
  const entries = hub.mod.workspaceService.tree(MEMBER).entries;
  const dirRow = entries.find((entry) => entry.path === "Snek-Castles");
  assert.ok(dirRow, "the seeded directory renders in the real tree");
  assert.deepEqual({ kind: dirRow.kind, name: dirRow.name }, { kind: "dir", name: "Snek-Castles" }, "a plain real folder the store already holds");

  // Membership churn (the only project mutation surface) never relocates
  // or renames the directory — the stable-path law carries.
  await projects.moveConversation({ memberId: MEMBER, conversationId: deck.id, projectId: null });
  await projects.moveConversation({ memberId: MEMBER, conversationId: standing, projectId: project.id });
  assert.equal(existsSync(join(root, memberKey(MEMBER), "Snek-Castles")), true, "the directory stands at its original path");
  assert.equal(existsSync(join(root, memberKey(MEMBER), "Snek-Castles.md")), false, "no renaming followed any membership edit");

  // No project rename surface exists at all (the rename fork stays
  // Brian's call): the route family carries create/list/membership only,
  // and no seeding code re-keys on any name change.
  const routes = readFileSync(join(import.meta.dirname, "../src/routes.js"), "utf8");
  assert.ok(routes.includes('router.post("/me/projects"'), "the member project surfaces of record");
  assert.ok(!routes.includes("/rename"), "no project rename route exists — a rename can never relocate the directory");
});

// ═════════════════ PORCH-283: the per-topic summaries clamp (pair 15, Dec 19, 2026) ═════════════════

test("PORCH-283: the project-context block's topic summaries compose clamped at the 100-token per-topic bound before the aggregate — the head rides, the bound's tail composes nowhere, and the topic record renders byte-identical", async () => {
  const hub = makeProjectsHub();
  await projectsReady(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  // The standing conversation rides filed too — its turn's block composes
  // the project's OTHER conversation's topic summaries from the one store.
  const standing = (await hub.mod.conversationService.conversations(MEMBER)).conversations[0].id;
  const { conversation: deck } = await hub.mod.conversationService.createConversation(MEMBER);

  // The deck conversation gains a real topic record whose summary rides
  // far past the per-topic bound (100 tokens = 400 characters under the
  // shared estimator — the twin of the runtime's own summary carry).
  hub.script.push({ text: "Deck notes.", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "let's plan the deck rebuild", session: deck.id });
  const entity = hub.mod.conversationService.memberEntity(MEMBER);
  const topic = await entity.topics.ensure("general");
  // A NON-periodic summary (numbered sentences) — the bound's tail is a
  // unique substring whose presence would be a real unclamped ride.
  const longSummary = Array.from({ length: 45 }, (_, i) => `Cedar plank line ${i} runs the whole lakeside deck.`).join(" ");
  await entity.topics.setFields(topic.id, { title: "Deck rebuild", summary: longSummary });

  const projects = hub.mod.memberProjectsService;
  const project = await projects.create({ memberId: MEMBER, name: "Lakeside reno" });
  await projects.moveConversation({ memberId: MEMBER, conversationId: deck.id, projectId: project.id });
  await projects.moveConversation({ memberId: MEMBER, conversationId: standing, projectId: project.id });

  // A turn in the project's standing conversation composes the block with
  // the deck conversation's topic summaries inside it. The chat call of
  // record filters the session-naming machinery ride (its own payload).
  hub.script.push({ text: "Cedar notes.", toolCalls: [] });
  hub.script.push({ text: "Name: porch work", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "what am I working on here?", session: standing });
  const isNamingRide = (ride) => String(ride?.messages?.[0]?.content ?? "").startsWith("When asked to name");
  const chatCalls = hub.calls.filter((ride) => !isNamingRide(ride));
  const system = systemOf(chatCalls.at(-1));
  const entry = `- Deck rebuild — ${longSummary}`;
  assert.ok(system.includes("Project context:") && system.includes("Deck rebuild"), "the project block composes the topic summary row from the one store");
  // The composed COPY clamps: the first 400 characters ride (mechanical
  // truncation, machinery class), the tail composes nowhere.
  assert.ok(system.includes(entry.slice(0, 400)), "the entry's composed copy rides its clamped head (the per-topic bound)");
  assert.ok(!system.includes(longSummary.slice(-120)), "the bound's tail composes nowhere in the block");
  // The STORE stays untouched: the topic record's summary byte-identical.
  const record = await entity.topics.byName("general");
  assert.equal(record.summary, longSummary, "the topic record renders byte-identical — the clamp composes copies only");
});
