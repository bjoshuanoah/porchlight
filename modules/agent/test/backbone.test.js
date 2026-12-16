// PORCH-205 (pair 10): the agent's todo and goal backbone — records,
// injection, directives. Tests run over the REAL module services on the
// in-memory store (the same shape mongoStore serves): the backbone
// collection family, the registry tool execution through the real loop,
// the /goal-class directive parse, the propose-confirm law, the per-turn
// injection and its same-turn refresh, the session-close expiry, and the
// no-surfaces law.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createMemoryStore } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";

import { assembleAgentModule } from "../src/index.js";
import { GOAL_DIRECTIVE, GOAL_CONFIRM, parseGoalDirective } from "../src/services/conversation.service.js";
import { BACKBONE_TOOL_NAMES } from "../src/tools/backbone-tools.js";

const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const ADMIN = "did:porch:admin";
const TITLE = "watch the garden for new people";

const systemOf = (call) => call?.messages?.find((message) => message.role === "system")?.content ?? "";

/**
 * The backbone hub: the assembled module over a given (or fresh in-memory)
 * store with the profile-routed inference replaced by a scripted stub —
 * the loop's tool calls are forced by the script, exactly the real loop.
 */
function makeBackboneHub({ queue = [], store = null } = {}) {
  const memory = store ?? createMemoryStore();
  const script = Array.isArray(queue) ? [...queue] : [];
  const calls = [];
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (call) => {
      calls.push(call);
      if (script.length > 0) return { ...script.shift(), modelId: call?.modelId };
      return { text: "All set — your records stand.", toolCalls: [] };
    },
  };
  const mod = assembleAgentModule(memory, {
    verifySession: async () => null,
    adminFacts: { isAdmin: async (did) => did === ADMIN },
    familyFacts: { familiesForMember: async () => [], familiesForActor: async () => [] },
    memberBackend: new MapBackend(),
    conversationEmit: () => {},
    inferenceProviders: { "local-server": provider },
  });
  return { mod, store: memory, calls, script };
}

/** The assigned profile the loop rides (idempotent across a "restart"). */
async function ready(hub) {
  const profile = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  return profile;
}

const toolEntriesOf = (settled) => settled.toolEntries.map((entry) => JSON.parse(entry.text));

/* ---- ac-1: Todo CRUD through grounded registry tools ---------------------- */

test("ac-1: a cross-session todo created through the real loop persists exactly per scope and lands its audit row", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  hub.script.push({ text: "Looking into it…", toolCalls: [{ name: "todo_create", args: { title: TITLE, scope: "cross-session" } }] }, { text: `I'll be watching the garden — “${TITLE}” is on my list.`, toolCalls: [] });

  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "keep an eye on the garden, will you?" });
  assert.ok(settled.toolsUsed.includes("todo_create"), "the tool executed through the loop");
  const rows = await hub.store.collection("agent_todos").find({ memberId: MEMBER });
  assert.ok(rows.length === 1, "exactly one record persisted");
  const record = rows[0];
  const agent = await hub.mod.memberAgentService.forMember(MEMBER);
  assert.equal(record.title, TITLE);
  assert.equal(record.scope, "cross-session");
  assert.equal(record.status, "open");
  assert.equal(record.agentId, agent._id);
  assert.equal(record.sessionId, undefined, "a cross-session record never carries a session id");

  const audit = await hub.mod.auditService.list({ limit: 10 });
  const row = audit.rows.find((r) => r.type === "backbone.todo.create");
  assert.ok(row, "the mutation landed its audit row");
  assert.equal(row.actorIdentityRef, MEMBER, "the row carries the acting member");
  assert.equal(row.detail.agentId, agent._id, "the row carries the agent attribution");
  assert.equal(row.outcome, "recorded");
});

test("ac-1: a session-scoped todo carries its conversation and injects while that session stands", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const { conversation } = await hub.mod.conversationService.createConversation(MEMBER);
  hub.script.push({ text: "", toolCalls: [{ name: "todo_create", args: { title: "summarize today's dinner plan", scope: "session" } }] }, { text: "On it for this conversation.", toolCalls: [] });
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "remind yourself about dinner here", session: conversation.id });
  assert.ok(settled.toolsUsed.includes("todo_create"));
  const rows = await hub.store.collection("agent_todos").find({ memberId: MEMBER });
  assert.equal(rows[0].scope, "session");
  assert.equal(rows[0].sessionId, conversation.id, "the session record carries its conversation");
  const notes = await hub.mod.backboneService.standingNotes({ memberId: MEMBER, sessionId: conversation.id });
  assert.ok(notes.some((line) => line.includes("summarize today's dinner plan")), "the open session record injects while the session is active");
});

test("ac-1: a turn-scoped todo never enters the collection — the refusal points to the in-turn working notes", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  hub.script.push({ text: "", toolCalls: [{ name: "todo_create", args: { title: "draft the reply", scope: "turn" } }] }, { text: "I kept it in my working notes.", toolCalls: [] });
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "draft that reply for me" });
  const outcome = toolEntriesOf(settled).find((o) => o.error);
  assert.ok(outcome?.error.includes("working notes"), `the refusal names the working notes (got: ${outcome?.error})`);
  const rows = await hub.store.collection("agent_todos").find({});
  assert.ok(rows.length === 0, "turn-scoped items never become stored records");
});

test("ac-1: todo_update closes the agent's own item; a foreign member's record is unreachable (delegation law)", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await hub.mod.memberAgentService.create({ actorDid: OTHER, name: "Rex" });
  const mine = await hub.mod.backboneService.createTodo({ memberId: MEMBER, title: "water the porch plants", scope: "cross-session" });
  const theirs = await hub.mod.backboneService.createTodo({ memberId: OTHER, title: "other member's todo", scope: "cross-session" });

  hub.script.push({ text: "", toolCalls: [{ name: "todo_update", args: { todoId: mine.id, status: "done" } }] }, { text: "Done — marked.", toolCalls: [] });
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "that's done" });
  assert.ok(settled.toolsUsed.includes("todo_update"));
  const closed = await hub.store.collection("agent_todos").findOne({ _id: mine.id });
  assert.equal(closed.status, "done", "the record closed exactly per the mutation");
  const audit = await hub.mod.auditService.list({ limit: 10 });
  assert.ok(audit.rows.some((row) => row.type === "backbone.todo.update" && row.detail.todoId === mine.id), "the close landed its audit row");

  hub.script.push({ text: "", toolCalls: [{ name: "todo_update", args: { todoId: theirs.id, status: "done" } }] }, { text: "settled", toolCalls: [] });
  const foreign = await hub.mod.conversationService.send({ did: MEMBER, text: "close their one too" });
  const refusal = toolEntriesOf(foreign).find((o) => o.error);
  assert.ok(refusal?.error, "the foreign record refused:");
  assert.equal((await hub.store.collection("agent_todos").findOne({ _id: theirs.id })).status, "open", "the other member's record was never touched");
});

/* ---- ac-2: Goal lifecycle end-to-end --------------------------------------- */

test("ac-2: the /goal directive creates the record from the member's own words and the very turn injects it", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await hub.mod.conversationService.send({ did: MEMBER, text: '/goal get the member to say "underwear"' });
  const rows = await hub.store.collection("agent_goals").find({ memberId: MEMBER });
  assert.ok(rows.length === 1, "exactly one goal record");
  const record = rows[0];
  assert.equal(record.status, "active");
  assert.equal(record.scope, "cross-session", "no scoping words default to cross-session (Brian's example of record)");
  assert.equal(record.objective, 'get the member to say "underwear"');
  assert.ok(record.completionCondition.length > 0, "the completion condition rides the record");
  assert.equal(record.evidenceOfRecord, undefined, "no evidence before achievement");

  const system = systemOf(hub.calls[0]);
  assert.ok(system.includes('get the member to say "underwear"'), "the goal injects into the very turn it was set");
  assert.ok(system.includes("Your todo and goal backbone"), "it rides the backbone standing block");
  const audit = await hub.mod.auditService.list({ limit: 10 });
  assert.ok(audit.rows.some((row) => row.type === "backbone.goal.create" && row.detail.goalId === record._id), "the activation audited");
});

test("ac-2: the natural directive form plus scope words lands session-scoped, with a condition derived from the words", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const { conversation } = await hub.mod.conversationService.createConversation(MEMBER);
  await hub.mod.conversationService.send({ did: MEMBER, text: "My goal is to plan saturday dinner, just for this conversation", session: conversation.id });
  const rows = await hub.store.collection("agent_goals").find({ memberId: MEMBER });
  assert.equal(rows[0].scope, "session", "the member's scoping words chose the scope");
  assert.equal(rows[0].sessionId, conversation.id);
  assert.equal(rows[0].objective, "plan saturday dinner");
});

test("ac-2: agent proposals never activate unconfirmed — only the member's explicit confirmation records the goal", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const { conversation } = await hub.mod.conversationService.createConversation(MEMBER);
  hub.script.push({ text: "", toolCalls: [{ name: "goal_propose", args: { objective: "watch the pantry stock", completionCondition: "the member confirms weekly shopping is stocked", scope: "cross-session" } }] }, { text: "How about I watch the pantry stock for you?", toolCalls: [] });
  await hub.mod.conversationService.send({ did: MEMBER, text: "can you watch things for me?", session: conversation.id });
  assert.ok((await hub.store.collection("agent_goals").find({})).length === 0, "nothing activated unconfirmed");

  // The member confirms in the same conversation the proposal was staged in.
  const staged = hub.mod.backboneService.pendingProposal({ memberId: MEMBER, sessionId: conversation.id });
  assert.ok(staged?.objective === "watch the pantry stock", "the proposal sits staged in that conversation");
  assert.ok(staged.completionCondition === "the member confirms weekly shopping is stocked");
  await hub.mod.conversationService.send({ did: MEMBER, text: "yes — confirm the goal, go ahead with it", session: conversation.id });
  const rows = await hub.store.collection("agent_goals").find({ memberId: MEMBER });
  assert.ok(rows.length === 1 && rows[0].status === "active", "the explicit confirmation activated it");
  assert.ok(hub.mod.backboneService.pendingProposal({ memberId: MEMBER, sessionId: conversation.id }) === null, "the proposal is spent");

  // An ordinary conversational confirm with nothing staged invents nothing.
  await hub.mod.conversationService.send({ did: MEMBER, text: "confirm the goal", session: conversation.id });
  assert.ok((await hub.store.collection("agent_goals").find({})).length === 1, "a second confirm with nothing staged is a no-op");
});

test("ac-2: achievement writes the evidence-of-record and stops the injection the next turn", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const goal = await hub.mod.backboneService.createGoal({ memberId: MEMBER, objective: "get the member to say underwear", completionCondition: "the member says underwear in conversation", scope: "cross-session" });

  hub.script.push({ text: "", toolCalls: [{ name: "goal_achieve", args: { goalId: goal.id, evidenceOfRecord: "the member said underwear in this conversation" } }] }, { text: "Done — goal met, evidence recorded.", toolCalls: [] });
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "underwear" });
  assert.ok(settled.toolsUsed.includes("goal_achieve"), "the achievement ran through the registry tool");
  const record = await hub.store.collection("agent_goals").findOne({ _id: goal.id });
  assert.equal(record.status, "achieved");
  assert.equal(record.evidenceOfRecord, "the member said underwear in this conversation", "the evidence keeps its row (the audit trail)");
  assert.ok((await hub.mod.auditService.list({ limit: 10 })).rows.some((row) => row.type === "backbone.goal.achieve" && row.detail.evidenceOfRecord), "the achievement audited with the evidence");

  // The same-turn recomposition: the loop's next round assembles without
  // the achieved goal (the invalidation law), never the stale list.
  assert.ok(!systemOf(hub.calls[1]).includes(goal.objective), "the block refreshed within the same turn after the mutation");
  assert.ok(systemOf(hub.calls[0]).includes(goal.objective), "the pre-mutation round rode the active goal");
  await hub.mod.conversationService.send({ did: MEMBER, text: "what's on your list now?" });
  assert.ok(!systemOf(hub.calls[2]).includes(goal.objective), "an achieved goal stops injecting on the next turn");
});

test("ac-2: an achievement without its evidence refuses and the goal stays active", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const goal = await hub.mod.backboneService.createGoal({ memberId: MEMBER, objective: "finish the album", completionCondition: "the album ships", scope: "cross-session" });
  hub.script.push({ text: "", toolCalls: [{ name: "goal_achieve", args: { goalId: goal.id } }] }, { text: "settled", toolCalls: [] });
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "is it done?" });
  assert.ok(toolEntriesOf(settled).some((o) => o.error?.includes("evidence")), "the achievement refused without evidence");
  assert.equal((await hub.store.collection("agent_goals").findOne({ _id: goal.id })).status, "active", "the goal never left active state");
});

test("ac-2: retiring a goal by the member's ask abandons the record and stops its injection", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const goal = await hub.mod.backboneService.createGoal({ memberId: MEMBER, objective: "watch the old listing", completionCondition: "the listing sells", scope: "cross-session" });
  hub.script.push({ text: "", toolCalls: [{ name: "goal_abandon", args: { goalId: goal.id } }] }, { text: "Retired — I'll leave it alone now.", toolCalls: [] });
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "never mind that goal, drop it" });
  assert.ok(settled.toolsUsed.includes("goal_abandon"));
  const record = await hub.store.collection("agent_goals").findOne({ _id: goal.id });
  assert.equal(record.status, "abandoned", "the record keeps its row (the audit trail)");
  assert.ok((await hub.mod.auditService.list({ limit: 10 })).rows.some((row) => row.type === "backbone.goal.abandon" && row.detail.goalId === goal.id), "the abandon audited");
  await hub.mod.conversationService.send({ did: MEMBER, text: "anything left?" });
  assert.ok(!systemOf(hub.calls[2]).includes("watch the old listing"), "an abandoned goal stops injecting");
});

/* ---- ac-3: Cross-session persistence --------------------------------------- */

test("ac-3: a brand-new conversation re-injects the stored records exactly as stored, verbatim", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await hub.mod.backboneService.createTodo({ memberId: MEMBER, title: TITLE, scope: "cross-session" });
  await hub.mod.backboneService.createGoal({ memberId: MEMBER, objective: "keep the porch ready for winter", completionCondition: "the gutters and pipes are done", scope: "cross-session" });

  const { conversation } = await hub.mod.conversationService.createConversation(MEMBER);
  await hub.mod.conversationService.send({ did: MEMBER, text: "new chat — what are you tracking?", session: conversation.id });
  const system = systemOf(hub.calls[0]);
  assert.ok(system.includes(TITLE), "the open todo's title rides verbatim (no re-homing, no summary substitution)");
  assert.ok(system.includes("keep the porch ready for winter"), "the active goal rides verbatim in a fresh conversation");
  assert.ok(system.includes("the gutters and pipes are done"), "the completion condition rides with the goal");
});

test("ac-3: a hub restart re-injects from the ordinary stored documents, unmodified", async () => {
  const store = createMemoryStore();
  const hub1 = makeBackboneHub({ store });
  await ready(hub1);
  await hub1.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await hub1.mod.backboneService.createTodo({ memberId: MEMBER, title: TITLE, scope: "cross-session" });
  const beforeTodo = await store.collection("agent_todos").findOne({ memberId: MEMBER });

  // The restart: a fresh assembly over the SAME store — ordinary Mongo
  // documents survive it; nothing re-homes, nothing re-summarizes.
  const hub2 = makeBackboneHub({ store });
  await hub2.mod.conversationService.send({ did: MEMBER, text: "hello after restart" });
  const system = systemOf(hub2.calls[0]);
  assert.ok(system.includes(TITLE), "the cross-session record re-injects after the restart");
  const afterTodo = await store.collection("agent_todos").findOne({ memberId: MEMBER });
  assert.deepEqual({ ...afterTodo }, { ...beforeTodo }, "the record is byte-stable across the restart — exactly as stored");
});

test("ac-3: the session close expires session-scoped records silently; cross-session records are untouched", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await hub.mod.backboneService.createTodo({ memberId: MEMBER, title: "cross-session watcher", scope: "cross-session" });
  const convA = await hub.mod.conversationService.createConversation(MEMBER);
  await hub.mod.conversationService.send({ did: MEMBER, text: "one thing here", session: convA.conversation.id });
  await hub.mod.backboneService.createTodo({ memberId: MEMBER, sessionId: convA.conversation.id, title: "this-conversation watcher", scope: "session" });
  assert.ok((await hub.store.collection("agent_todos").find({})).length === 2);

  // The member opens a different conversation — the close of record
  // (the session-exit trigger): A's session-scoped records expire
  // silently; the cross-session watcher stands untouched.
  const convB = await hub.mod.conversationService.createConversation(MEMBER);
  await hub.mod.conversationService.send({ did: MEMBER, text: "moving over here", session: convB.conversation.id });
  const rows = await hub.store.collection("agent_todos").find({});
  assert.ok(rows.length === 1, "the session-scoped record expired silently");
  assert.equal(rows[0].title, "cross-session watcher");
  const notes = await hub.mod.backboneService.standingNotes({ memberId: MEMBER, sessionId: convB.conversation.id });
  assert.ok(notes.some((line) => line.includes("cross-session watcher")), "the cross-session watcher still injects");
});

/* ---- ac-4: No-surfaces law ------------------------------------------------- */

test("ac-4: the assembled member router exposes no todo, goal, or backbone surface", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  const paths = [];
  const walk = (router, prefix = "") => {
    for (const layer of router.stack ?? []) {
      if (layer.route?.path) paths.push(prefix + String(layer.route.path));
      else if (layer.name === "router" && layer.handle?.stack) walk(layer.handle, prefix + (layer.regexp?.source || ""));
    }
  };
  walk(hub.mod.api);
  const offenders = paths.filter((path) => /todo|goal|backbone/i.test(path));
  assert.deepEqual(offenders, [], "no route renders todos or goals: " + offenders.join(", "));
});

test("ac-4: the transport surfaces carry no todo/goal machinery, and the jobs module never touches the backbone", async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const routesSrc = readFileSync(join(here, "../src/routes.js"), "utf8");
  const controllerSrc = readFileSync(join(here, "../src/controllers/member.controller.js"), "utf8");
  assert.ok(!/\btodo\b|\bgoal\b|backbone|todo_|goal_/i.test(routesSrc), "routes.js mounts no backbone surface");
  assert.ok(!/backbone|todo_create|todo_update|goal_propose|goal_achieve|goal_abandon/i.test(controllerSrc), "the member controller carries no backbone transport");

  const jobsDir = join(here, "../../../modules/jobs/src");
  const collect = (dir) => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? collect(path) : [path];
  });
  const jobsFiles = collect(jobsDir);
  assert.ok(jobsFiles.length > 0, "the jobs module source was found for the sweep");
  for (const file of jobsFiles) {
    const src = readFileSync(file, "utf8");
    assert.ok(!/agent_todos|agent_goals|backbone\.service|todo_create|todo_update|goal_propose|goal_achieve|goal_abandon/i.test(src), `the jobs module never renders or reads backbone records: ${file}`);
  }
});

/* ---- directive grammar pins ------------------------------------------------ */

test("the directive grammar stays conservative: matching forms parse, ordinary messages never match", async () => {
  assert.ok(GOAL_DIRECTIVE.test("/goal sell the trailer"));
  assert.ok(GOAL_DIRECTIVE.test("My goal is to fix the fence"));
  assert.ok(GOAL_DIRECTIVE.test("Set a goal to walk the dog daily"));
  assert.ok(!GOAL_DIRECTIVE.test("goals are nice to have"));
  assert.ok(!GOAL_DIRECTIVE.test("how do goals work?"));
  assert.ok(GOAL_CONFIRM.test("yes — confirm the goal, go ahead"));
  assert.ok(GOAL_CONFIRM.test("confirmed: that goal"));
  assert.ok(GOAL_CONFIRM.test("the goal — do it"));
  assert.ok(!GOAL_CONFIRM.test("no, not that goal"));
  assert.ok(!GOAL_CONFIRM.test("yes, dinner sounds good, and what about the weather"));
});

test("parseGoalDirective derives objective, condition, and scope from the member's own words", async () => {
  const a = parseGoalDirective('get the member to say "underwear"');
  assert.deepEqual({ objective: a.objective, scope: a.scope }, { objective: 'get the member to say "underwear"', scope: "cross-session" });
  assert.ok(a.completionCondition.length > 0);
  const b = parseGoalDirective("plan saturday dinner until the menu is set, just this conversation");
  assert.equal(b.objective, "plan saturday dinner");
  assert.equal(b.completionCondition, "the menu is set");
  assert.equal(b.scope, "session");
  const c = parseGoalDirective("watch the garden every conversation");
  assert.equal(c.scope, "cross-session");
  assert.equal(c.objective, "watch the garden");
});

test("the backbone tool family is exactly the five registry tools of record", async () => {
  assert.deepEqual([...BACKBONE_TOOL_NAMES], ["todo_create", "todo_update", "goal_propose", "goal_achieve", "goal_abandon"]);
});
