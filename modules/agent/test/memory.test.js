// PORCH-173: member memory management — the honest view, the member's
// protected remember/set-down curation, the carry-forward into later
// conversations, and the agent-curation precedence law (refused + audited).
// Every read and write rides the member's ONE runtime memory stream; no
// parallel store; administration never reads a member's memory.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { MapBackend, createMemberStores, MemoryStream, TopicsStore } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

import { MemberMemoryService } from "../src/services/memory.service.js";
import { ConversationService } from "../src/services/conversation.service.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";
const MEMBER_TOKEN = "tok-secret-token-value";
const ENDPOINT_URL = "http://10.0.0.5:11434";

/** A streaming stub provider that records every call it settles. */
function streamingStub() {
  const calls = [];
  return {
    calls,
    provider: {
      name: "stub-local",
      providerClass: "local-server",
      complete: async (call) => {
        calls.push(call);
        if (typeof call.onToken === "function") {
          for (const delta of ["Hello", " from ", "your agent"]) call.onToken(delta);
        }
        return { text: "Hello from your agent", modelId: call?.modelId };
      },
    },
  };
}

/** A hub with the full conversation + memory wiring and stub providers. */
async function setupHub({ providers } = {}) {
  if (!providers) providers = streamingStub().provider;
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    inferenceProviders: { "local-server": providers, "native-mlx": { name: "stub-mlx", providerClass: "native-mlx", complete: async ({ modelId }) => ({ text: "native answered", modelId }) } },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  return { hub, mod, profile };
}

/** The member-visible sweep: no endpoint address, no token, no secret-ref KEY, no DID anywhere. */
function assertMemberVisible(...payloads) {
  const text = payloads.map((payload) => JSON.stringify(payload ?? null)).join("\n");
  assert.equal(text.includes(ENDPOINT_URL), false, "member-visible data carried the endpoint address");
  assert.equal(text.includes(MEMBER_TOKEN), false, "member-visible data carried a token string");
  assert.equal(text.includes("credentialRef"), false, "member-visible data carried the secret-ref field name");
  assert.equal(text.includes("endpointRef"), false, "member-visible data carried the endpoint-ref field name");
  assert.equal(text.includes("did:porch"), false, "member-visible data carried a DID");
  assert.equal(text.includes("soul"), false, "member-visible data carried the internal word of record");
}

/** Seed a topic's content the way a migration import or a real exchange does: the member's own stream. */
async function seedTopic(backend, did, topic, rows) {
  const stores = createMemberStores({ memberId: did, backend, refuse: () => {} });
  const memory = new MemoryStream({ store: stores.memory, topics: new TopicsStore({ store: stores.topics }) });
  for (const [role, text] of rows) await memory.append({ role, text, topic });
  return memory;
}

test("ac-1 over the member's real send path: the remembered topic rides the runtime's [Memory] section, never its raw full history", async () => {
  const { mod } = await setupHub();
  const stub = streamingStub();
  const reloaded = new ConversationService({
    inference: stub.provider,
    backend: mod.conversationService.backend,
    agents: mod.memberAgentService,
    resolution: mod.resolutionService,
    provenance: mod.provenanceService,
    curate: (input) => mod.memberMemoryService.agentCuratedTopic(input),
  });
  await seedTopic(reloaded.backend, MEMBER, "weekend", [["user", "We are repainting the shed this weekend"]]);
  await mod.memberMemoryService.remember(MEMBER, "weekend");

  const freshId = (await reloaded.createConversation(MEMBER)).conversation.id;
  await reloaded.send({ did: MEMBER, text: "what about the house this weekend?", session: freshId });
  // The turn's inference call, not the post-settle naming call (the naming
  // law composes its own messages): find the call that carried the turn.
  const call = stub.calls.find((c) => c.messages?.some((m) => m.role === "user" && m.content === "what about the house this weekend?"));
  const system = call.messages.find((m) => m.role === "system");
  // PORCH-178: the carry-forward ride is the runtime's [Memory] section —
  // title + summary + topicId cross-session — and the prefix NEVER carries
  // raw full history: the remembered topic's summary (its final state)
  // rides here while its raw words only ride the store + retrieval tools.
  assert.ok(system.content.includes("[Memory]"), "the runtime rides the [Memory] section");
  assert.ok(/\[t\d+-[0-9a-f]+\] weekend/.test(system.content), "the remembered topic rides with its id");
  assert.equal(system.content.includes("We are repainting the shed this weekend"), false, "raw full history never rides the standing context");
  // The store keeps every word regardless — nothing deleted.
  const fresh = new ConversationService({
    inference: stub.provider,
    backend: mod.conversationService.backend,
    agents: mod.memberAgentService,
    resolution: mod.resolutionService,
    provenance: mod.provenanceService,
  });
  const entities = (await fresh.memberEntity(MEMBER).memory.byTopic("weekend"));
  assert.ok(entities.some((e) => e.text === "We are repainting the shed this weekend"), "the store keeps every word; history is retrievable");
});

test("ac-2: set down stops the carry while the full history keeps every word", async () => {
  const { mod } = await setupHub();
  const stub = streamingStub();
  const reloaded = new ConversationService({
    inference: stub.provider,
    backend: mod.conversationService.backend,
    agents: mod.memberAgentService,
    resolution: mod.resolutionService,
    provenance: mod.provenanceService,
    curate: (input) => mod.memberMemoryService.agentCuratedTopic(input),
  });
  await seedTopic(reloaded.backend, MEMBER, "weekend", [["user", "We are repainting the shed this weekend"]]);
  await mod.memberMemoryService.remember(MEMBER, "weekend");
  await mod.memberMemoryService.setDown(MEMBER, "weekend");

  const freshId = (await reloaded.createConversation(MEMBER)).conversation.id;
  await reloaded.send({ did: MEMBER, text: "anything about the house?", session: freshId });
  const system = stub.calls.at(-1).messages.find((m) => m.role === "system");
  assert.equal(system.content.includes("repainting the shed"), false, "a set-down topic stops riding");

  // Management never deletes: the full history still contains every word.
  const view = await mod.memberMemoryService.view(MEMBER);
  assert.equal(view.history.entries.some((e) => e.text?.includes?.("We are repainting the shed")), true);
  const dropped = view.topics.find((t) => t.topic === "weekend");
  assert.deepEqual([dropped.remembered, dropped.state, dropped.setBy], [false, "set-down", "member"],
    "the carried state reads the runtime's real flags (PORCH-270: the remembered set is TS 7's read path — keepInMemory true and deprecated false); the set-down choice of record stays visible on the honest view as its attribution (state, setBy)");
});

test("ac-1 (PORCH-176): the member-visible topics render named from the one store — the same projection the honest view carries", async () => {
  const { mod } = await setupHub();
  const backend = mod.conversationService.backend;
  await seedTopic(backend, MEMBER, "weekend", [["user", "Shed paint"]]);
  await mod.memberMemoryService.remember(MEMBER, "weekend");
  await mod.conversationService.send({ did: MEMBER, text: "knock knock" });

  const read = await mod.memberMemoryService.topics(MEMBER);
  assert.equal(read.agent.name, "Jarvis");
  const weekend = read.topics.find((t) => t.topic === "weekend");
  // PORCH-178: the standing conversation's active topic is the boundary of
  // record — the seeded exchange named it "weekend", so the turn's rows
  // (the member's and the agent's) ride INTO the conversation's active
  // topic; entry counts render from the one store.
  assert.ok(weekend.entries >= 3, "the seeded exchange and the turn's rows live on the active topic from the one store");
  assert.deepEqual([weekend.remembered, weekend.state, weekend.setBy], [true, "remember", "member"],
    "the topic renders named with the member's protected-curation attribution");
  assert.equal(weekend.summary, null, "the runtime's topic row renders its summary of record (none before the first summarization)");

  // The topics read is the SAME projection the honest view carries — one
  // read path over the one store, never a parallel topic read.
  const view = await mod.memberMemoryService.view(MEMBER);
  assert.deepEqual(read.topics, view.topics);
  assertMemberVisible(read);
});

test("ac-1: the member memory view is limited to agent identity, topics, and history", async () => {
  const { mod } = await setupHub();
  const backend = mod.conversationService.backend;
  await seedTopic(backend, MEMBER, "weekend", [["user", "Shed paint"], ["agent", "Noted — sage green."]]);
  await mod.memberMemoryService.remember(MEMBER, "weekend");
  await mod.conversationService.send({ did: MEMBER, text: "knock knock" }); // the agent curates the standing topic as it works

  const view = await mod.memberMemoryService.view(MEMBER);
  assert.equal(view.agent.name, "Jarvis");
  const weekend = view.topics.find((t) => t.topic === "weekend");
  assert.ok(weekend.entries >= 4, "the seeded exchange (two rows) and the turn's rows (two) live on the active topic");
  assert.deepEqual([weekend.setBy, weekend.state], ["member", "remember"],
    "the member's protected curation holds through the agent's post-turn curation attempt (the refusal never rewrites their choice)");

  // The endpoint is a projection of member-visible data, not the runtime's
  // agent-internal context store.
  assert.deepEqual(Object.keys(view).sort(), ["agent", "history", "topics"]);

  // Full history: every word, read-only, newest window with a cursor.
  assert.equal(view.history.hasMore, false);
  assert.ok(view.history.entries.some((e) => e.text === "Shed paint"));

  assertMemberVisible(view, await mod.memberMemoryService.view(MEMBER));

  // The page bound rides the same family the conversation history uses.
  await assert.rejects(() => mod.memberMemoryService.view(MEMBER, { limit: 0 }), /whole-number page size/);
});

test("ac-3 over the REST vertical: GET /me/memory and POST /me/memory/topics ride the member scope", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    inferenceProviders: { "local-server": streamingStub().provider },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const call = async (path, { method = "GET", token = null, body = null } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const unsigned = await call("/me/memory");
    assert.equal(unsigned.status, 401);
    assert.equal((await call("/me/topics")).status, 401, "the topics read rides the member scope too");

    const token = hub.sign(MEMBER);
    assert.deepEqual((await call("/me/memory/topics", { method: "POST", token, body: { topic: "weekend", action: "dust" } })).status, 400);

    // PORCH-183 (the Dec 13, 2026 ruling): topic drift is LLM-determined
    // only — the API carries NO member topic-creation path. A memory choice
    // over an unknown topic name refuses fail closed instead of silently
    // creating a topic row; the runtime's manual trigger stays internal.
    const unknown = await call("/me/memory/topics", { method: "POST", token, body: { topic: "never-on-the-stream", action: "remember" } });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.code, "E_VALIDATION");
    assert.ok(unknown.body.error.length > 0 && !JSON.stringify(unknown.body).includes("keepInMemory"), "the refusal renders plain language");
    const topicsBefore = await call("/me/topics", { token });
    assert.equal(topicsBefore.body.topics.some((t) => t.topic === "never-on-the-stream"), false, "the refused choice created no topic");

    // The topic of record exists on the stream (the drift model's own
    // machinery created it); the member's memory choice rides.
    await seedTopic(mod.conversationService.backend, MEMBER, "weekend", [["user", "the porch light flickers again"]]);
    const remembered = await call("/me/memory/topics", { method: "POST", token, body: { topic: "weekend", action: "remember" } });
    assert.equal(remembered.status, 200);
    assert.deepEqual([remembered.body.topic.state, remembered.body.topic.setBy], ["remember", "member"]);

    // PORCH-176: the topics of record render named from the one store.
    const topicsList = await call("/me/topics", { token });
    assert.equal(topicsList.status, 200);
    assert.equal(topicsList.body.topics.some((t) => t.topic === "weekend" && t.setBy === "member"), true,
      "the topics read renders the member's topics of record with attribution");
    assert.equal(typeof topicsList.body.agent.name, "string");
    assertMemberVisible(topicsList.body);

    const view = await call("/me/memory", { token });
    assert.equal(view.status, 200);
    assert.equal(view.body.topics.some((t) => t.topic === "weekend" && t.setBy === "member"), true);
    assert.deepEqual(Object.keys(view.body).sort(), ["agent", "history", "topics"]);
    assertMemberVisible(view.body);

    const setDown = await call("/me/memory/topics", { method: "POST", token, body: { topic: "weekend", action: "set-down" } });
    assert.deepEqual([setDown.body.topic.state, setDown.body.topic.setBy], ["set-down", "member"]);

    // Administration never reads a member's memory: the surface is the
    // member's own scope (the session's identity decides whose memory it
    // is — an admin token reads the ADMIN's agent state, never another
    // member's; there is no admin memory path at all).
    const admin = await call("/me/memory", { token: hub.sign(ADMIN) });
    assert.equal(admin.status, 409, "the acting identity's own memory scope is the only door — the admin has no agent, so nothing to read");
  } finally {
    listener.close();
  }
});

test("ac-4: agent curation against a member-protected topic refuses, audits, and the member choice survives — restart included", async () => {
  const { mod } = await setupHub();
  const backend = mod.conversationService.backend;
  await seedTopic(backend, MEMBER, "weekend", [["user", "Shed weekend"]]);
  await mod.memberMemoryService.remember(MEMBER, "weekend");

  // The agent's own curation attempt against the member's choice refuses
  // (ac-4) — and audits like a delegation refusal.
  const refused = await mod.memberMemoryService.agentCuratedTopic({ did: MEMBER, topic: "weekend" });
  assert.deepEqual(refused, { refused: true });
  const auditRows = (await mod.auditService.list({ limit: 100 })).rows.filter((r) => r.type === "agent-curation-refused");
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].outcome, "refused");
  assert.equal(auditRows[0].actorIdentityRef, MEMBER, "agent attribution rides inside the member's identity — one authority class");
  assert.equal(auditRows[0].detail.topic, "weekend");

  // The member-set state survives the pass — and a restart (a fresh
  // service pair over the same backend).
  const reborn = new MemberMemoryService({
    conversations: mod.conversationService,
    agents: mod.memberAgentService,
    audit: mod.auditService,
  });
  const view = await reborn.view(MEMBER);
  const weekend = view.topics.find((t) => t.topic === "weekend");
  assert.deepEqual([weekend.setBy, weekend.state], ["member", "remember"]);

  // The protection holds in the other direction too (set-down is law).
  await seedTopic(mod.conversationService.backend, MEMBER, "general", [["user", "the boiler is knocking"]]);
  await mod.memberMemoryService.setDown(MEMBER, "general");
  const refusedSetDownSide = await mod.memberMemoryService.agentCuratedTopic({ did: MEMBER, topic: "general" });
  assert.deepEqual(refusedSetDownSide, { refused: true });
});

test("the agent curates on its own as it works — the standing topic carries agent attribution on the honest view", async () => {
  const { mod } = await setupHub();
  await mod.conversationService.send({ did: MEMBER, text: "the boiler is knocking again" });
  const view = await mod.memberMemoryService.view(MEMBER);
  const general = view.topics.find((t) => t.topic === "general");
  assert.deepEqual([general.remembered, general.setBy], [true, "agent"]);
});

test("fail-closed posture: the honest view without the store seam names the state; the curate write validates", async () => {
  const { mod } = await setupHub();
  const noStore = new MemberMemoryService({
    conversations: { backend: null, memberEntity: () => { throw new Error("never reached"); } },
    agents: mod.memberAgentService,
    audit: mod.auditService,
  });
  assertDenied(await noStore.view(MEMBER).catch((e) => e), "E_STORE_NOT_CONFIGURED");
  assertDenied(await noStore.topics(MEMBER).catch((e) => e), "E_STORE_NOT_CONFIGURED");
  assertDenied(await mod.memberMemoryService.view("did:porch:nobody").catch((e) => e), "E_AGENT_REQUIRED");
  assertDenied(await mod.memberMemoryService.topics("did:porch:nobody").catch((e) => e), "E_AGENT_REQUIRED");
  assertDenied(await mod.memberMemoryService.remember(MEMBER, "   ").catch((e) => e), "E_VALIDATION");
});

test("ac-1 (PORCH-270): the member's tri-state read rides the runtime's real carried flags — the demote lands the protected gray without retirement, and the reset lands the gray the member's trail could never re-render", async () => {
  const { mod } = await setupHub();
  const backend = mod.conversationService.backend;
  await seedTopic(backend, MEMBER, "weekend", [["user", "Shed weekend"]]);
  const rowOf = async () => (await mod.memberMemoryService.topics(MEMBER)).topics.find((t) => t.topic === "weekend");

  // Gray → teal: the member remembers; the row carries the real flag.
  await mod.memberMemoryService.memberCurate(MEMBER, "weekend", "remember");
  const kept = await rowOf();
  assert.deepEqual([kept.remembered, kept.state, kept.setBy], [true, "remember", "member"]);

  // Teal → gray through the demote path of record (the set-down write):
  // the protected gray landing — no deprecated trace lands on the store,
  // the manual-set guard holds with the write, and the choice carries
  // its attribution (state, setBy) while the carried state reads gray.
  await mod.memberMemoryService.memberCurate(MEMBER, "weekend", "set-down");
  const demoted = await rowOf();
  assert.deepEqual([demoted.remembered, demoted.deprecated, demoted.state, demoted.setBy], [false, false, "set-down", "member"],
    "the demote lands gray directly — never through retirement");
  assert.equal(demoted.keepInMemoryManuallySet, true, "the demote rides the member's protected manual-set guard");

  // The recorded cycle: retire lands the red, the member-only reset lands
  // the gray — the live defect is retired here: a reset topic renders the
  // not-remembered gray from its real carried flags, never remembered
  // again from its own curation trail.
  await mod.memberMemoryService.memberCurate(MEMBER, "weekend", "remember");
  await mod.memberMemoryService.memberCurate(MEMBER, "weekend", "retire");
  const retired = await rowOf();
  assert.deepEqual([retired.remembered, retired.deprecated, retired.state], [false, true, "retire"]);
  await mod.memberMemoryService.memberCurate(MEMBER, "weekend", "un-retire");
  const reset = await rowOf();
  assert.deepEqual([reset.remembered, reset.deprecated, reset.state], [false, false, "un-retire"],
    "the member-only reset lands the honest gray from the real flags — the trail's un-retire action never re-renders the state");
});
