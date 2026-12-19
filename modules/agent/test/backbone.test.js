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
      if (script.length > 0) {
        // A script entry may itself be an async factory: the loop re-enters
        // earlier rounds' tool results before the next round is built, so a
        // later round can resolve its args against what the loop just
        // carried in (PORCH-273's driving create-then-close turn).
        const entry = script.shift();
        const round = typeof entry === "function" ? await entry(call) : entry;
        return { ...round, modelId: call?.modelId };
      }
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

/* ---- PORCH-257: the todo addressing path (create echoes ids, the list read tool, an end-to-end close, the honest refusal) ---- */

test("PORCH-257 ac-1: todo_create carries the machine todoId beside its confirmation, and the agent addresses that exact todo in the same conversation", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const { conversation } = await hub.mod.conversationService.createConversation(MEMBER);

  hub.script.push({ text: "", toolCalls: [{ name: "todo_create", args: { title: "water the porch plants", scope: "cross-session" } }] }, { text: "On it — watching the plants.", toolCalls: [] });
  const created = await hub.mod.conversationService.send({ did: MEMBER, text: "watch the porch plants for me", session: conversation.id });
  const createOutcome = toolEntriesOf(created).find((o) => o.ok && o.result?.todoId);
  assert.ok(createOutcome, "the create result carries a machine todoId");
  assert.match(createOutcome.result.confirmation, /Todo recorded: “water the porch plants”/, "the human-readable confirmation rides beside the id");
  assert.equal(createOutcome.result.ok, true);
  const todoId = createOutcome.result.todoId;
  assert.match(todoId, /^bbtodo_/, "the id is the record's machine id of record");

  // The agent addresses THAT exact id in the same conversation.
  hub.script.push({ text: "", toolCalls: [{ name: "todo_update", args: { todoId, title: "water the porch plants twice a day" } }] }, { text: "Noted — twice a day now.", toolCalls: [] });
  const updated = await hub.mod.conversationService.send({ did: MEMBER, text: "make it twice a day", session: conversation.id });
  const updateOutcome = toolEntriesOf(updated).find((o) => o.ok);
  assert.ok(updateOutcome, "the update with the echoed id executed (the addressing path works)");
  assert.equal((await hub.store.collection("agent_todos").findOne({ _id: todoId })).title, "water the porch plants twice a day");
});

test("PORCH-257 ac-2: todo_list exposes every real todoId beside its title/status/scope; guessed ids stay refused", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const open = await hub.mod.backboneService.createTodo({ memberId: MEMBER, title: "water the porch plants", scope: "cross-session" });
  const closed = await hub.mod.backboneService.createTodo({ memberId: MEMBER, title: "return the ladder", scope: "cross-session" });
  await hub.mod.backboneService.updateTodo({ memberId: MEMBER, todoId: closed.id, status: "dropped" });

  hub.script.push({ text: "", toolCalls: [{ name: "todo_list", args: {} }] }, { text: "Here is my backbone.", toolCalls: [] });
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "what's on your list?" });
  const listOutcome = toolEntriesOf(settled).find((o) => o.ok && o.result?.todos);
  assert.ok(listOutcome, "the read path executed through the real registry");
  const byId = Object.fromEntries(listOutcome.result.todos.map((t) => [t.todoId, t]));
  assert.deepEqual({ todoId: byId[open.id].todoId, title: byId[open.id].title, status: byId[open.id].status, scope: byId[open.id].scope }, { todoId: open.id, title: "water the porch plants", status: "open", scope: "cross-session" }, "the real id rides beside title, status, and scope");
  assert.equal(byId[closed.id].status, "dropped", "closed items stay readable (addressable) on the read path");
  assert.equal(listOutcome.result.count, 2);

  // The probed invented set stays refused — nothing addresses by guess.
  // Driven through the registry execute seam directly (the exact call the
  // loop makes) so the refusal proof is deterministic per probed id.
  const authority = { memberId: MEMBER, scopes: [] };
  for (const invented of ["1", "2", "3", "7", "garden-watch"]) {
    await assert.rejects(
      () => hub.mod.toolRegistry.execute("todo_update", { todoId: invented, status: "done" }, authority),
      (err) => err.message.startsWith("No todo of that id is on your backbone"),
      `the invented id ${invented} refused`,
    );
    assert.ok((await hub.store.collection("agent_todos").find({ status: "open" })).length === 1, "the open record was never touched by a guess");
  }
});

test("PORCH-257 ac-3: todo_update with a real id runs open → done end to end — record, audit row, and the block refresh drop the closed item", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const record = await hub.mod.backboneService.createTodo({ memberId: MEMBER, title: "water the porch plants", scope: "cross-session" });
  assert.ok((await hub.mod.backboneService.standingNotes({ memberId: MEMBER })).some((line) => line.includes("water the porch plants")), "the open item rides the standing injection first");

  hub.script.push({ text: "", toolCalls: [{ name: "todo_update", args: { todoId: record.id, status: "done" } }] }, { text: "Done — the plants are watered.", toolCalls: [] });
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "the plants are watered, close it out" });
  assert.ok(settled.toolsUsed.includes("todo_update"));
  const closed = await hub.store.collection("agent_todos").findOne({ _id: record.id });
  assert.equal(closed.status, "done", "the status transition ran per the record shape of record");

  const audit = await hub.mod.auditService.list({ limit: 10 });
  const row = audit.rows.find((r) => r.type === "backbone.todo.update" && r.detail.todoId === record.id);
  assert.ok(row, "the close landed its audit row");
  assert.equal(row.actorIdentityRef, MEMBER);
  assert.equal(row.detail.status, "done");
  assert.equal(row.outcome, "recorded");
  const readBack = toolEntriesOf(settled).find((o) => o.ok);
  assert.match(readBack?.result ?? "", /is now done.*stopped riding/, "the confirmation lands in plain language");
  assert.ok(!readBack?.result?.toString().includes("standing"), "sanity on the plain-language read-back");

  // Same-turn invalidation: the loop's next round assembles without the closed todo.
  assert.ok(systemOf(hub.calls[0]).includes("water the porch plants"), "the pre-mutation round carried the open todo");
  assert.ok(!systemOf(hub.calls[1]).includes("water the porch plants"), "the block refreshed in-turn — the closed item stopped riding");
  assert.ok(!(await hub.mod.backboneService.standingNotes({ memberId: MEMBER })).some((line) => line.includes("water the porch plants")), "the closed item stopped riding the open-todos standing-context injection");

  // The dropped transition closes the same way.
  const other = await hub.mod.backboneService.createTodo({ memberId: MEMBER, title: "return the ladder", scope: "cross-session" });
  await hub.mod.backboneService.updateTodo({ memberId: MEMBER, todoId: other.id, status: "dropped" });
  assert.equal((await hub.store.collection("agent_todos").findOne({ _id: other.id })).status, "dropped", "open → dropped is the other of the two close transitions");
});

test("PORCH-257 ac-4: the refusal stays plain-language, member-scoped, audited, and claims no standing-context ids", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await hub.mod.memberAgentService.create({ actorDid: OTHER, name: "Rex" });
  const theirs = await hub.mod.backboneService.createTodo({ memberId: OTHER, title: "other member's todo", scope: "cross-session" });

  // Both refusals run through the registry execute seam directly (the exact
  // call the loop makes) so the copy, scoping, and audit proof is
  // deterministic per probed id.
  const authority = { memberId: MEMBER, scopes: [] };

  const refusal = await hub.mod.toolRegistry.execute("todo_update", { todoId: "1", status: "done" }, authority).catch((err) => err);
  const copy = String(refusal.message ?? refusal);
  assert.ok(refusal instanceof Error, "the refusal throws as the tool error");
  assert.ok(copy.startsWith("No todo of that id is on your backbone"), "the refusal stays plain language");
  assert.ok(copy.includes("todo_list"), "the copy points at the real read path");
  assert.ok(!copy.includes("standing context"), "the copy never claims ids exist in standing context");

  assert.equal((await hub.store.collection("agent_todos").findOne({ _id: theirs.id })).status, "open", "never another member's record (delegation law)");
  const foreignRefusal = await hub.mod.toolRegistry.execute("todo_update", { todoId: theirs.id, status: "done" }, authority).catch((err) => err);
  const foreignCopy = String(foreignRefusal.message ?? foreignRefusal);
  assert.ok(foreignCopy.startsWith("No todo of that id is on your backbone"), "a foreign id refuses exactly like a guessed one — never another member's record");
  assert.equal((await hub.store.collection("agent_todos").findOne({ _id: theirs.id })).status, "open");

  const audit = await hub.mod.auditService.list({ limit: 10 });
  const rows = audit.rows.filter((r) => r.type === "backbone.todo.update-refused");
  assert.ok(rows.length === 2, "each refused update landed its audit row");
  assert.ok(rows.every((r) => r.actorIdentityRef === MEMBER && r.outcome === "refused" && r.detail.todoId), "the refusal rows name the acting member, the probed id, and the refused outcome");
  assert.ok(rows.some((r) => r.detail.todoId === "1") && rows.some((r) => r.detail.todoId === theirs.id), "both probed ids are on the refusal trail");
});

/* ---- PORCH-273: the filed member diagnostic — the backbone addresses
 * beyond create. The member's report (filed Dec 18, 2026, from the bobby
 * workspace diagnostic): todo_create worked, but every update/close refused
 * every identifier shape (numeric 1–11, "todo_1", slugs). The mechanism fix
 * of record is PORCH-257 (create echoes the machine todoId; todo_list reads
 * the ids of record); these tests pin its law under this report's own
 * scenario so the refused-every-shape state cannot silently regress:
 * the driving create-then-close turn, and the full create → probe → refuse
 * → close diagnostic as the regression fixture. ---- */

test("PORCH-273 ac-2: the driving turn creates then closes through the real tools — both executions honest, audited, and the close addresses exactly the echoed id", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  hub.script.push(
    { text: "", toolCalls: [{ name: "todo_create", args: { title: "watch the porch plants", scope: "cross-session" } }] },
    // The loop re-enters the create result before the next round is built;
    // the factory resolves the close against the record the create just
    // wrote, so the driving turn addresses the real echoed id.
    async () => {
      const rows = await hub.store.collection("agent_todos").find({});
      return { text: "", toolCalls: [{ name: "todo_update", args: { todoId: rows[0]._id, status: "done" } }] };
    },
    { text: "Watching the plants — and the watch is recorded, done of record.", toolCalls: [] },
  );
  const settled = await hub.mod.conversationService.send({ did: MEMBER, text: "watch the porch plants for me until the frost passes" });

  const entries = toolEntriesOf(settled);
  assert.deepEqual(settled.toolsUsed, ["todo_create", "todo_update"], "both executions ran through the registry within the one turn");
  const echoed = entries.find((e) => e.ok && e.result?.todoId);
  assert.ok(echoed, "the create carried its machine todoId in the loop read-back");
  assert.match(echoed.result.todoId, /^bbtodo_/, "the echo is the record's machine id of record");
  const closeEntry = entries.find((e) => e.ok && typeof e.result === "string");
  assert.match(closeEntry?.result ?? "", /is now done/, "the close echoed its plain-language read-back");
  const storeRecord = await hub.store.collection("agent_todos").findOne({ _id: echoed.result.todoId });
  assert.ok(storeRecord, "exactly the echoed record answers on the store");
  assert.equal(storeRecord.status, "done", "the close landed on the created record");

  const audit = await hub.mod.auditService.list({ limit: 10 });
  const createRow = audit.rows.find((r) => r.type === "backbone.todo.create");
  const updateRow = audit.rows.find((r) => r.type === "backbone.todo.update");
  assert.ok(createRow && updateRow, "both executions landed their audit rows");
  assert.ok(createRow.actorIdentityRef === MEMBER && createRow.outcome === "recorded" && createRow.detail.todoId === storeRecord._id, "the create audit row names the acting member and the id of record");
  assert.ok(updateRow.actorIdentityRef === MEMBER && updateRow.outcome === "recorded" && updateRow.detail.todoId === storeRecord._id && updateRow.detail.status === "done", "the close audit row names the acting member, the id of record, and the done transition");

  // The standing-block law of record: the block composes once at turn
  // start, and nothing was recorded then — no block rode this driving
  // turn's compositions (nothing invented, never a stale one); the record
  // was addressable within the turn through its echo, and the closed
  // record never rides any later standing composition.
  assert.ok(!systemOf(hub.calls[0]).includes("watch the porch plants"), "the driving turn composed with no record on the block yet (created mid-turn)");
  assert.ok(!systemOf(hub.calls[2]).includes("watch the porch plants"), "no later round of the turn rode stale block content");
  assert.ok((await hub.mod.backboneService.standingNotes({ memberId: MEMBER })).every((line) => !line.includes("watch the porch plants")), "the closed record stopped riding the standing composition entirely");
});

test("PORCH-273 ac-1: the member report's diagnostic cannot recur — create echoes the addressable id, every guessed shape the member tried refuses honestly, and the real id closes it", async () => {
  const hub = makeBackboneHub();
  await ready(hub);
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const { conversation } = await hub.mod.conversationService.createConversation(MEMBER);

  // The diagnostic's first step: create works.
  hub.script.push({ text: "", toolCalls: [{ name: "todo_create", args: { title: "watch the garden for new people", scope: "cross-session" } }] }, { text: "Watching the garden.", toolCalls: [] });
  const created = await hub.mod.conversationService.send({ did: MEMBER, text: "watch the garden for me", session: conversation.id });
  const echo = toolEntriesOf(created).find((e) => e.ok && e.result?.todoId);
  assert.ok(echo, "create echoes the machine todoId (the reachable identifier form of record)");
  const todoId = echo.result.todoId;
  assert.equal(todoId, (await hub.store.collection("agent_todos").findOne({ memberId: MEMBER }))._id, "the echo is the stored record's own id");
  assert.ok(
    (await hub.mod.backboneService.standingNotes({ memberId: MEMBER, sessionId: conversation.id })).some((line) => line.includes("watch the garden for new people")),
    "the created record rides the next turn's standing composition (open, cross-session)",
  );

  // The member-reported probe set — numeric ids 1–11 as the diagnostic ran
  // them, the "todo_1" shape, and a slug — through the exact seam the loop
  // uses, so every refusal and audit row is deterministic per shape.
  const authority = { memberId: MEMBER, scopes: [] };
  const probed = [...Array.from({ length: 11 }, (_, i) => String(i + 1)), "todo_1", "watch-the-garden"];
  for (const invented of probed) {
    const refusal = await hub.mod.toolRegistry.execute("todo_update", { todoId: invented, status: "done" }, authority).then(() => null, (err) => err);
    assert.ok(refusal instanceof Error, `the probed shape ${JSON.stringify(invented)} refused — nothing addresses by guess`);
    assert.ok(String(refusal.message).startsWith("No todo of that id is on your backbone"), `the ${JSON.stringify(invented)} refusal stays plain language`);
    assert.ok(String(refusal.message).includes("todo_list"), "the refusal names the real read path every time");
    assert.equal((await hub.store.collection("agent_todos").findOne({ memberId: MEMBER })).status, "open", "the created record was never touched by a guess");
  }
  const refusedRows = (await hub.mod.auditService.list({ limit: 20 })).rows.filter((r) => r.type === "backbone.todo.update-refused");
  assert.deepEqual(refusedRows.map((r) => r.detail.todoId).sort(), [...probed].sort(), "every guessed shape landed its refused audit row");

  // And the real echoed id closes it in the same conversation: the one-way
  // backbone the report filed is gone.
  hub.script.push({ text: "", toolCalls: [{ name: "todo_update", args: { todoId, status: "done" } }] }, { text: "Closed of record.", toolCalls: [] });
  const closed = await hub.mod.conversationService.send({ did: MEMBER, text: "the garden watch is done now", session: conversation.id });
  assert.ok(closed.toolsUsed.includes("todo_update"), "the close executed through the loop");
  const closeEntry = toolEntriesOf(closed).find((e) => e.ok && typeof e.result === "string");
  assert.match(closeEntry?.result ?? "", /is now done/, "the close echoed its honest read-back");
  assert.equal((await hub.store.collection("agent_todos").findOne({ _id: todoId })).status, "done", "the conversation closes the todo it created");
});
