// PORCH-165: the member conversation foundation. The conversation IS the
// runtime memory stream (one store; no parallel chat store), the turn rides
// the ONE profile router over injected per-class providers, the live
// fan-out rides the emit seam (closed vocabulary), and every degradation is
// a named state — never silent. Member-visible payloads never carry
// endpoint addresses, tokens, or secret refs.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend, createMemberStores, MemoryStream, TopicsStore } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
// PORCH-286: the migrated-session probe lands a Pepper-class export artifact.
import { MIGRATION_FORMAT } from "../src/index.js";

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

/** A provider that cannot answer (the never-silent degradation premise). */
function failingStub(message) {
  return {
    name: "stub-local",
    providerClass: "local-server",
    complete: async () => {
      throw new Error(message);
    },
  };
}

/** Both conversation channels capture every event: the registry fans one emit to every session of the SAME member. */
let sessions;

function multiSessionEmit() {
  sessions = [[], []];
  return (did, event) => {
    for (const session of sessions) session.push({ did, event });
  };
}

/** A hub with the full conversation wiring: member backend, fan-out registry, stub providers. */
async function setupHub({ providers, withAgent = true, fallback = false } = {}) {
  if (!providers) providers = streamingStub().provider;
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    inferenceProviders: { "local-server": providers, "native-mlx": { name: "stub-mlx", providerClass: "native-mlx", complete: async ({ modelId }) => ({ text: "native answered", modelId }) } },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  if (fallback) {
    await mod.profileService.updateFallbackSet({
      actorDid: ADMIN, isAdmin: true, profileId: profile._id,
      fallbackEntries: [{ providerClass: "native-mlx", modelId: "gemma4:mlx", endpointRef: null }],
    });
  }
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  if (withAgent) {
    await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  }
  return { hub, mod, profile };
}

/** The member-visible sweep: no endpoint address, no token, no secret-ref KEY anywhere in member-visible data. */
function assertMemberVisible(...payloads) {
  const text = payloads.map((payload) => JSON.stringify(payload ?? null)).join("\n");
  assert.equal(text.includes(ENDPOINT_URL), false, "member-visible data carried the endpoint address");
  assert.equal(text.includes(MEMBER_TOKEN), false, "member-visible data carried a token string");
  assert.equal(text.includes("credentialRef"), false, "member-visible data carried the secret-ref field name");
  assert.equal(text.includes("endpointRef"), false, "member-visible data carried the endpoint-ref field name");
  assert.equal(text.includes("serviceAddress"), false, "member-visible data carried the service-address field name");
}

test("ac-1: the conversation history is the runtime memory stream — one store, same keys a migration import writes, reload reads identical", async () => {
  const { mod } = await setupHub();

  // The member's history starts on their stream through the ONE write path
  // a migration import also uses: createMemberStores over the backend with
  // member:<did>:... keying.
  const stores = createMemberStores({ memberId: MEMBER, backend: mod.conversationService.backend, refuse: () => {} });
  const topics = new TopicsStore({ store: stores.topics });
  const memory = new MemoryStream({ store: stores.memory, topics });
  await memory.append({ role: "user", text: "Migrated hello", topic: "general" });

  const first = await mod.conversationService.surface(MEMBER);
  assert.equal(first.agent.name, "Jarvis");
  assert.deepEqual(first.entries.map((entry) => [entry.role, entry.text]), [["user", "Migrated hello"]]);

  // Reload: a second service over the SAME backend reads the same stream.
  const { ConversationService } = await import("../src/services/conversation.service.js");
  const reloaded = new ConversationService({
    inference: { name: "stub-local", providerClass: "local-server", complete: async ({ onToken }) => {
      for (const delta of ["again", " later"]) onToken?.(delta);
      return { text: "again later", modelId: "glm-5.3" };
    } },
    backend: mod.conversationService.backend,
    agents: mod.memberAgentService,
    resolution: mod.resolutionService,
    provenance: mod.provenanceService,
    emit: multiSessionEmit(),
  });
  const second = await reloaded.surface(MEMBER);
  assert.deepEqual(second.entries, first.entries);
  assert.deepEqual(second.agent, first.agent);
  // The model read re-resolves per call (resolvedAt moves with real time);
  // the NAME, class, and state are identical across both reloads.
  assert.deepEqual(
    { ...second.model, resolvedAt: first.model.resolvedAt },
    first.model,
  );
});

test("ac-2: token deltas, entry order user → agent, multi-session fan-out of the SAME member, and the provenance state — via the emit seam", async () => {
  const { mod, profile } = await setupHub();

  const result = await mod.conversationService.send({ did: MEMBER, text: "hi there" });
  assert.equal(typeof result.turnId, "string");
  assert.deepEqual(result.toolsUsed, []);
  assert.equal(result.user.role, "user");
  assert.equal(result.user.text, "hi there");
  assert.equal(result.answer.role, "agent");
  assert.equal(result.answer.text, "Hello from your agent");
  assert.equal(result.provenance.modelId, "glm-5.3");
  assert.equal(result.provenance.providerClass, "local-server");

  assert.equal(sessions.length, 2, "two subscribed sessions of the same member");
  const [firstSession, otherSession] = sessions;
  assert.deepEqual(firstSession, otherSession, "every subscribed session of the member receives the identical event sequence");

  const types = firstSession.map((row) => row.event.type);
  // PORCH-181: the activity family rides the same fan-out and the closed
  // vocabulary — the user entry rides the loop's append itself (PORCH-236:
  // the onUserEntry observational seam, before the round's composing
  // state), thinking opens the round, turn_end closes the loop's emission.
  assert.equal(types[0], "conversation.entry", "the user's entry rides the append itself");
  assert.equal(types[1], "conversation.thinking", "the thinking event opens the turn's live stream");
  assert.deepEqual(types.slice(2, 5), ["conversation.token", "conversation.token", "conversation.token"]);
  assert.equal(types[5], "conversation.turn_end", "the settled turn's turn_end closes the loop's emission");
  assert.equal(types[6], "conversation.entry", "the agent entry settles the stream");
  assert.equal(types[7], "conversation.state");
  // PORCH-176: the vocabulary grew by ONE type — the settled turn's topic
  // rides the fan-out, then the agent's own post-turn curation rides a
  // topic-only confirmation.
  assert.deepEqual(types.slice(8, 10), ["conversation.topic", "conversation.topic"], "the turn's topic and the curation confirmation ride the topic wire");
  assert.deepEqual(types.slice(10), [], "nothing else is emitted — the vocabulary is closed");
  assert.ok(firstSession.slice(8).every((row) => row.event.topic === "general"), "each topic event names the turn's topic");

  const userEvent = firstSession[0];
  assert.equal(userEvent.did, MEMBER, "the envelope's did key is the member's own (routing key only)");
  assert.equal(userEvent.event.entry.role, "user");
  const tokens = firstSession.filter((row) => row.event.type === "conversation.token");
  assert.deepEqual(tokens.map((row) => row.event.delta), ["Hello", " from ", "your agent"]);
  for (const row of tokens) assert.equal(row.event.turnId, result.turnId);
  const agentEvent = firstSession[6].event;
  assert.equal(agentEvent.entry.role, "agent");
  assert.equal(agentEvent.entry.text, "Hello from your agent");
  const stateEvent = firstSession[7].event;
  assert.equal(stateEvent.turnId, result.turnId);
  assert.deepEqual(stateEvent.provenance, result.provenance);

  // The fan-out carried nothing member-visible beyond their own did key.
  assertMemberVisible(firstSession.map((row) => ({ ...row, did: "<own-did-key>" })));

  // The history read after the turn: user + agent, off the stream.
  const surface = await mod.conversationService.surface(MEMBER);
  assert.deepEqual(
    surface.entries.map((entry) => [entry.role, entry.text]),
    [["user", "hi there"], ["agent", "Hello from your agent"]],
  );
  assert.equal(profile.providerClass, "local-server");
});

test("ac-3: the assigned profile rides the turn — provider receives the member's profileId, modelId, and endpointRef", async () => {
  const stub = streamingStub();
  const { mod, profile } = await setupHub({ providers: stub.provider });
  assert.equal(stub.calls.length, 0);
  await mod.conversationService.send({ did: MEMBER, text: "say hi" });
  assert.equal(stub.calls.length, 1);
  const call = stub.calls[0];
  assert.equal(call.profileId, profile._id);
  assert.equal(call.modelId, profile.modelId);
  assert.equal(call.endpointRef, profile.endpointRef);
  assert.equal(call.memberId, MEMBER);
});

test("ac-3: a degraded provider names the state (E_PROVIDER_DEGRADED), the user entry stays in the stream, and nothing member-visible leaks", async () => {
  const events = [];
  const failing = failingStub("connection refused");
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => events.push({ did, event }),
    inferenceProviders: { "local-server": failing },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  await assertDenied(await mod.conversationService.send({ did: MEMBER, text: "hello?" }).catch((e) => e), "E_PROVIDER_DEGRADED", "connection refused");

  // The honest record: the user's message stays in the stream; no answer.
  const surface = await mod.conversationService.surface(MEMBER);
  assert.deepEqual(
    surface.entries.map((entry) => entry.role),
    ["user"],
  );
  assert.equal(surface.model.state, "degraded");
  assert.match(surface.model.reason, /could not answer: connection refused/);
  assert.equal(surface.model.model.name, "Family GLM", "the running model keeps its name on a degraded read");

  // The view never leaks: the degradation reason is family-facing copy.
  assertMemberVisible(surface, events);

  // The emitted stream: the user's entry rides the loop's append itself
  // (PORCH-236: the observational onUserEntry seam — the entry surfaces at
  // the append, before the round's composing state), the thinking event
  // opens the round, the failed compose renders its NAMED degradation
  // (PORCH-300: the failure class rides the pane, never a silent die), and
  // the turn settles with the settled+empty turn_end (PORCH-182) — the
  // member's surface folds its composing state and streaming bubble (no
  // stuck Stop control, no lingering Thinking row). No answer, no
  // provenance, no fake settled turn: the fold carries the honest empty
  // end beside its named degradation.
  assert.deepEqual(events.map((row) => row.event.type), ["conversation.entry", "conversation.thinking", "conversation.degradation", "conversation.turn_end"]);
  assert.equal(events[0].event.entry.role, "user");
  assert.equal(events[2].event.code, "E_PROVIDER_DEGRADED", "the degradation carries the failure class");
  assert.match(events[2].event.message, /Your agent could not compose this turn/);
  assert.equal(events[3].event.reason, "settled");
  assert.equal(events[3].event.empty, true);
});

test("ac-9 (PORCH-182): a leftover steer lands as its own turn when the live turn settles before the next boundary — the member's queued words are never lost", async () => {
  const events = [];
  const held = {
    name: "held", providerClass: "local-server",
    complete: async () => { await new Promise((resolve) => setTimeout(resolve, 400)); return { text: "held answer", modelId: "glm-5.3" }; },
  };
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => events.push({ did, event }),
    inferenceProviders: { "local-server": held },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Stub GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const live = mod.conversationService.converse({ did: MEMBER, text: "the live turn", session: "default" });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const steerAck = await mod.conversationService.converse({ did: MEMBER, text: "the leftover steer note", session: "default" });
  assert.equal(steerAck.steered, true, "the ack names the send steered while the turn is live");
  await live;
  await new Promise((resolve) => setTimeout(resolve, 300));
  // The queued note is never lost: it lands as its own turn (its entry in
  // the record and its live envelopes riding the fan-out — the member's
  // surface reconciles its queued row on the arrival).
  const surface = await mod.conversationService.conversationEntries(MEMBER, "default", { limit: 50 });
  const texts = (surface.entries ?? []).map((entry) => entry.text);
  assert.ok(texts.some((text) => text.includes("the leftover steer note")), "the queued note landed in the record");
  assert.ok(events.some(({ event }) => event.type === "conversation.entry" && event.entry?.text?.includes("the leftover steer note")),
    "the note's entry rode the fan-out live");
});

test("ac-3: the member-visible sweep covers surface, send responses, and every emitted envelope — no endpoint, token, or secret strings", async () => {
  const stub = streamingStub();
  const events = [];
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => events.push({ did, event }),
    inferenceProviders: { "local-server": stub.provider },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const result = await mod.conversationService.send({ did: MEMBER, text: "hi" });
  const surface = await mod.conversationService.surface(MEMBER);
  assertMemberVisible(result, surface, events);
});

test("ac-3: a fallback ride names the backup entry's model and class in the model view — never a silent switch", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    inferenceProviders: {
      "local-server": failingStub("primary down right now"),
      "native-mlx": { name: "stub-mlx", providerClass: "native-mlx", complete: async ({ onToken }) => {
        onToken?.("Native ");
        onToken?.("answer");
        return { text: "Native answer", modelId: "gemma4:mlx" };
      } },
    },
  });
  const { mod } = hub;
  const primary = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  // The admin-configured backup walk: typed entries, not profile references.
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [{ providerClass: "native-mlx", modelId: "gemma4:mlx", endpointRef: null }],
  });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const surface = await mod.conversationService.surface(MEMBER);
  // The assigned profile is the primary (type assignment); the READ names
  // the fallback ride's name once the degradation has happened.
  assert.equal(surface.model.model.name, "Family GLM");
  assert.equal(surface.model.state, "running");

  const result = await mod.conversationService.send({ did: MEMBER, text: "hi" });
  assert.equal(result.answer.text, "Native answer");
  assert.equal(result.provenance.providerClass, "native-mlx");
  const after = await mod.conversationService.surface(MEMBER);
  assert.equal(after.model.state, "degraded");
  assert.match(after.model.reason, /Running the explicitly configured fallback/);
  assert.equal(after.model.model.name, "gemma4:mlx (native-mlx)", "the fallback ride renders the serving entry's model + class — never silent, never a host");
  assert.equal(after.model.model.providerClass, "native-mlx");
});

test("creation gating: without the agent entity the turn refuses with E_AGENT_REQUIRED — and unassigned members still read their surface", async () => {
  const { mod } = await setupHub({ withAgent: false });
  await assertDenied(await mod.conversationService.send({ did: MEMBER, text: "hello?" }).catch((e) => e), "E_AGENT_REQUIRED", "Name your agent first");
  const surface = await mod.conversationService.surface(MEMBER);
  assert.equal(surface.agent, null);
  assert.deepEqual(surface.entries, []);
  assert.equal(surface.model.state, "running", "the model read stands alone");

  // Empty/absent text is validation, before any gating.
  await assertDenied(await mod.conversationService.send({ did: MEMBER, text: "" }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.conversationService.send({ did: MEMBER, text: "   " }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.conversationService.send({ did: MEMBER }).catch((e) => e), "E_VALIDATION");

  // Once the member names their agent, the conversation opens.
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Ranger" });
  const result = await mod.conversationService.send({ did: MEMBER, text: "hi" });
  assert.equal(result.answer.text, "Hello from your agent");
});

test("fail closed: an unwired member storage backend names E_STORE_NOT_CONFIGURED on surface and send — never a fake in-memory history", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    conversationEmit: multiSessionEmit(),
    inferenceProviders: { "local-server": streamingStub().provider },
  });
  const { mod } = hub;
  await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  await assertDenied(await mod.conversationService.send({ did: MEMBER, text: "hello?" }).catch((e) => e), "E_STORE_NOT_CONFIGURED", "storage is not wired");
  await assertDenied(await mod.conversationService.surface(MEMBER).catch((e) => e), "E_STORE_NOT_CONFIGURED", "storage is not wired");
});

test("the model view carries the profile's NAME beside its class and model id", async () => {
  const { mod } = await setupHub();
  const surface = await mod.conversationService.surface(MEMBER);
  assert.deepEqual(surface.model.model, { name: "Family GLM", modelId: "glm-5.3", providerClass: "local-server" });
});

/* ---- PORCH-168: grounded home tooling in conversation ---- */

/** A scripted home tool surface: the exact seams the home module's toolSurface carries. */
function homeSurfaceDouble({ homes = [] } = {}) {
  const calls = [];
  const surface = {
    homes: async ({ did }) => { calls.push(["homes", { did }]); return homes; },
    status: async ({ did, homeId }) => { calls.push(["status", { did, homeId }]); return { areas: [], scenes: [], devices: [{ _id: "dev-1", name: "Porch light", capabilities: ["light"] }] }; },
    listDevices: async ({ did, homeId }) => { calls.push(["listDevices", { did, homeId }]); return { devices: [{ _id: "dev-1", name: "Porch light" }] }; },
    sendCommand: async ({ did, deviceId, command, detail }) => { calls.push(["sendCommand", { did, deviceId, command, detail }]); return { deviceId, command, accepted: true }; },
    runScene: async ({ did, sceneId, detail }) => { calls.push(["runScene", { did, sceneId, detail }]); return { sceneId, dispatched: true }; },
    reviewEvents: async ({ did, homeId }) => { calls.push(["reviewEvents", { did, homeId }]); return { events: [], total: 0, hasMore: false }; },
  };
  return { surface, calls };
}

/** A scripted provider: the tool-calling loop of record over a queue. */
function toolScript(script) {
  const calls = [];
  const queue = [...script];
  const provider = {
    name: "scripted",
    providerClass: "local-server",
    complete: async (call) => {
      calls.push(call);
      return queue.shift() ?? { text: "settled", toolCalls: [] };
    },
  };
  return { calls, provider };
}

/** Standard profile + assignment for the conversation provider class of record. */
async function assignProfile(mod) {
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  return profile;
}

test("ac-1 (PORCH-168): home questions through chat ride the registry — real surface seams, agent attribution detail, tool rows on the wire and in the stream", async () => {
  const { surface, calls: surfaceCalls } = homeSurfaceDouble({
    homes: [{ homeId: "home_1", name: "Fieldstone", accessClass: "owner-membership" }],
  });
  const { provider } = toolScript([
    { text: "Checking the home for you…", toolCalls: [{ name: "home_list_devices", args: { homeId: "home_1" } }] },
    { text: "", toolCalls: [{ name: "home_device_command", args: { deviceId: "dev-1", command: "on", homeId: "home_1" } }] },
    { text: "", toolCalls: [{ name: "home_run_scene", args: { sceneId: "scene-1" } }] },
    { text: "", toolCalls: [{ name: "home_status", args: { homeId: "home_1" } }] },
    { text: "", toolCalls: [{ name: "home_review_events", args: { homeId: "home_1" } }] },
    { text: "Done — the porch light is on, the movie scene ran, and I reviewed the latest events." },
  ]);
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    homeSurface: surface,
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "What devices do we have, and turn the porch light on?" });

  // The registry executed the home module's OWN seams — the actor the tool
  // acted for is the member themself, resolved live per call (authority
  // re-resolves before EVERY tool execution). PORCH-181: the
  // declaration-time verdicts resolve the SAME live surface too (one read
  // per advertised tool per loop round, never cached — allowed-only
  // declaration frontdoors the delegation law).
  const homesCalls = surfaceCalls.filter(([seam]) => seam === "homes");
  assert.ok(homesCalls.length >= 5, `authority and the declaration verdicts resolve live from the surface (saw ${homesCalls.length})`);
  assert.ok(homesCalls.every(([, args]) => args.did === MEMBER), "the actor of record is the member themself, every call");
  assert.deepEqual(surfaceCalls.find(([seam]) => seam === "listDevices")[1], { did: MEMBER, homeId: "home_1" });
  assert.deepEqual(
    surfaceCalls.find(([seam]) => seam === "sendCommand")[1],
    { did: MEMBER, deviceId: "dev-1", command: "on", detail: { agentTool: "home_device_command" } },
    "the command seam carried the agent attribution detail the home audit family stamps",
  );
  assert.deepEqual(
    surfaceCalls.find(([seam]) => seam === "runScene")[1],
    { did: MEMBER, sceneId: "scene-1", detail: { agentTool: "home_run_scene" } },
    "the scene seam carried the attribution detail too",
  );
  assert.deepEqual(surfaceCalls.find(([seam]) => seam === "status")[1], { did: MEMBER, homeId: "home_1" });
  assert.deepEqual(surfaceCalls.find(([seam]) => seam === "reviewEvents")[1], { did: MEMBER, homeId: "home_1" });
  assert.deepEqual(settled.toolsUsed, ["home_list_devices", "home_device_command", "home_run_scene", "home_status", "home_review_events"],
    "all five home question kinds rode the registry's real seams");
  assert.deepEqual(settled.toolEntries.map((entry) => entry.tool), settled.toolsUsed);
  assert.equal(settled.answer.text, "Done — the porch light is on, the movie scene ran, and I reviewed the latest events.");

  // The stream of record carries the tool rows; the wire carries them TOO
  // (conversation.tool), refusals and successes alike.
  const stream = await mod.conversationService.surface(MEMBER);
  for (const toolEntry of settled.toolEntries) {
    const inStream = stream.entries.find((e) => e.id === toolEntry.id);
    assert.ok(inStream, "each tool row lives in the ONE memory stream");
    assert.equal(inStream.role, "tool");
  }
  assert.deepEqual(JSON.parse(settled.toolEntries[0].text), { ok: true, result: { devices: [{ _id: "dev-1", name: "Porch light" }] } });

  const toolWires = sessions[0].filter((row) => row.event.type === "conversation.tool");
  assert.equal(toolWires.length, 5, "every tool entry rode the fan-out as it landed");
  for (const [index, wire] of toolWires.entries()) {
    assert.equal(wire.event.turnId, settled.turnId);
    assert.deepEqual(wire.event.entry, settled.toolEntries[index]);
    assert.equal(wire.event.did, MEMBER, "the envelope keys the member's own did only");
  }
  assertMemberVisible(settled, sessions.flatMap((s) => s.map((r) => r.event)));
});

test("turn rendering (Brian, Dec 15, 2026): every agent entry the loop appends fans out AS it lands — narration beside its tool rows mid-turn; the settle re-emits nothing", async () => {
  // A two-round acting turn whose narration says something: the per-round
  // narration rows and the final answer each ride ONE conversation.entry
  // as the loop appends them (the pane renders the turn's real sequence
  // live — message / tool rows / message / tool rows / final message).
  const { surface } = homeSurfaceDouble({
    homes: [{ homeId: "home_1", name: "Fieldstone", accessClass: "owner-membership" }],
  });
  const { provider } = toolScript([
    { text: "Checking the porch for you.", toolCalls: [{ name: "home_list_devices", args: { homeId: "home_1" } }] },
    { text: "", toolCalls: [{ name: "home_device_command", args: { deviceId: "dev-1", command: "off", homeId: "home_1" } }] },
    { text: "The porch light is off." },
  ]);
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    homeSurface: surface,
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "kill the porch light" });
  assert.equal(settled.answer.text, "The porch light is off.");

  const rows = sessions[0].map((row) => row.event);
  const indices = {};
  rows.forEach((row, at) => { (indices[row.type] ??= []).push(at); });
  // A tool-call round whose narration says something emits its agent
  // entry BEFORE its tool rows (the loop appends first); the empty round
  // emits no entry; the final answer's entry arrives once — the settle
  // never re-emits it (one emission per entry, the closed vocabulary).
  assert.deepEqual(indices["conversation.entry"].length, 3, "user + narration + final, one emission each (the empty round emits none)");
  const narrationAt = indices["conversation.entry"][1];
  const finalAt = indices["conversation.entry"].at(-1);
  const firstToolAt = indices["conversation.tool"][0];
  const stateAt = indices["conversation.state"][0];
  assert.ok(narrationAt < firstToolAt, "the round's narration rides the fan-out before its tools");
  assert.ok(finalAt < stateAt, "the final answer's own entry precedes the provenance state (the settle re-emits nothing)");
  assert.ok(rows[finalAt].entry.text === settled.answer.text, "the settled answer rides its own single entry");

  // The stored stream reads identically to the live fan-out: the real
  // sequence user / narration / tool / tool / final from the one store.
  const stream = await mod.conversationService.surface(MEMBER);
  assert.deepEqual(
    stream.entries.map((entry) => [entry.role, entry.tool ?? null]),
    [["user", null], ["agent", null], ["tool", "home_list_devices"], ["tool", "home_device_command"], ["agent", null]],
  );
  assertMemberVisible(settled, sessions.flatMap((s) => s.map((r) => r.event)));
});

test("ac-2 (PORCH-168): a tool call beyond the member's scopes refuses hub-side and renders plain-language inline — never fabricated success, never a silent drop", async () => {
  // The member holds home_1 only; the scripted turn reaches for a home
  // their authorizations never name.
  const { surface, calls: surfaceCalls } = homeSurfaceDouble({
    homes: [{ homeId: "home_1", name: "Fieldstone", accessClass: "owner-membership" }],
  });
  const { provider } = toolScript([
    { text: "", toolCalls: [{ name: "home_status", args: { homeId: "home_other" } }] },
    { text: "I can't reach that home — no access for you is on record there." },
  ]);
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    homeSurface: surface,
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "What's happening at the lake house?" });

  // The refusal was hub-side BEFORE the home service ever saw a homeId it
  // could answer — the underlying service never ran.
  assert.deepEqual(surfaceCalls.filter(([seam]) => seam === "status"), []);
  assert.deepEqual(settled.toolsUsed, [], "a refused call never reports as used");
  const refusalEntry = settled.toolEntries[0];
  const refusalOutcome = JSON.parse(refusalEntry.text);
  assert.equal(refusalOutcome.ok, false);
  assert.match(refusalOutcome.error, /can't act in that home/);

  // The delegation law audits the refusal with the agent attribution of
  // record (the member it acted for, the tool, the agent-tool via).
  const trail = await mod.auditService.list({ limit: 20 });
  const refusal = trail.rows.find((row) => row.type === "tool-refusal" && row.outcome === "refused");
  assert.ok(refusal, "the refusal is audited");
  assert.equal(refusal.actorIdentityRef, MEMBER);
  assert.deepEqual({ via: refusal.detail.via, tool: refusal.detail.tool }, { via: "agent-tool", tool: "home_status" });

  // Plain language rides the wire inline — the refusal renders, never a
  // caption drop and never a fabricated success.
  const toolWire = sessions[0].find((row) => row.event.type === "conversation.tool").event;
  assert.deepEqual(toolWire.entry, refusalEntry);
  assert.equal(toolWire.turnId, settled.turnId);

  // The full member-visible surface stays clean.
  assertMemberVisible(settled, sessions.flatMap((s) => s.map((r) => r.event)));
});

test("ac-3 (PORCH-168): an unconnected home gets honest capability answers from live registry verdicts — the capability law rides every turn, no static list", async () => {
  // NO homes at all: the member's authorization resolution answers empty.
  const { surface, calls: surfaceCalls } = homeSurfaceDouble({ homes: [] });
  const { calls, provider } = toolScript([
    { text: "", toolCalls: [{ name: "home_status", args: { homeId: "guess" } }] },
    { text: "Right now I can't reach any home — nothing is on record for you, so I can't see or change anything." },
  ]);
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    homeSurface: surface,
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "What can you see around the house?" });

  // The capability question resolved through the LIVE registry verdicts,
  // never a static list: authority resolved from the real surface (empty),
  // the probing call refused hub-side, and the answer states the real set.
  assert.deepEqual(surfaceCalls[0], ["homes", { did: MEMBER }], "the authorization surface was consulted live");
  assert.deepEqual(settled.toolsUsed, []);
  const refusal = JSON.parse(settled.toolEntries[0].text);
  assert.equal(refusal.ok, false);
  assert.match(refusal.error, /can't act in that home/);
  assert.match(settled.answer.text, /can't reach any home/);

  // The honest-capability law of record rides EVERY turn's context;
  // with NO home access, the home tools are never DECLARED anymore
  // (PORCH-181 ac-5, allowed-only declaration — the turn's backstop
  // refusal is execution-time only) and every descriptor that does ride
  // carries a real parameter schema from its service vertical — the
  // empty-object wire projection is retired. PORCH-178: the memory family
  // rides with real parameter schemas; no system internals render on any
  // descriptor.
  const { CAPABILITY_LAW } = await import("../src/services/conversation.service.js");
  for (const call of calls) {
    assert.ok(call.messages[0].content.includes(CAPABILITY_LAW), "the capability law rides the system message");
    for (const tool of call.tools ?? []) {
      assert.ok(Object.keys(tool).includes("name") && Object.keys(tool).includes("description"), "every descriptor carries a name and description");
      assert.ok(!String(tool.name).startsWith("home_"), "a withheld-scope member's turn never declares a home tool");
      assert.deepEqual(Object.keys(tool).sort(), ["description", "name", "parameters"], "every advertised tool carries a real parameter schema");
      assert.equal(tool.parameters.properties != null && typeof tool.parameters.properties === "object", true, `${tool.name} declares real properties`);
    }
  }
  // The withheld home family is absent from the declared set entirely
  // (ac-5); the agent's own memory family rides beside it.
  assert.ok(calls.every((call) => (call.tools ?? []).every((tool) => !String(tool.name).startsWith("home_"))), "no home tool ever declares for a member with no home access");
  assert.ok(calls.some((call) => (call.tools ?? []).some((tool) => tool.name === "get_topic_messages")), "the memory family rides beside the home family");
  const descriptorBlob = JSON.stringify(calls.flatMap((c) => c.tools ?? []));
  assert.equal(descriptorBlob.includes("endpoint"), false, "no endpoint strings on any descriptor");
  assertMemberVisible(settled, sessions.flatMap((s) => s.map((r) => r.event)));
});
test("single-source (PORCH-167): surface() resolves identity and provenance from the injected services only — one projection, no parallel identity path", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const realAgents = service.agents;
  const realResolution = service.resolution;
  let agentReads = 0;
  let modelReads = 0;
  service.agents = { forMember: async (did) => { agentReads += 1; return realAgents.forMember(did); } };
  service.resolution = { memberModelView: async (args) => { modelReads += 1; return realResolution.memberModelView(args); } };

  const surface = await service.surface(MEMBER);
  assert.equal(agentReads, 1, "the agent entity reads MemberAgentService exactly once — no second lookup");
  assert.equal(modelReads, 1, "the running model read rides the resolution service exactly once");
  // The identity projection of record carries exactly {agentId, createdAt,
  // name}: the member's DID stays store-side, member-side surfaces receive
  // names.
  assert.deepEqual(Object.keys(surface.agent).sort(), ["agentId", "createdAt", "name"]);
  assert.deepEqual(surface.model.model, { name: "Family GLM", modelId: "glm-5.3", providerClass: "local-server" });
  assertMemberVisible(surface);

  // The store row keeps its owner — the projection is what never carries it.
  const entity = await realAgents.forMember(MEMBER);
  assert.equal(entity.memberId, MEMBER, "ownership lives on the entity, not the member projection");

  // A conversation service lacking its injected sources refuses to exist —
  // no parallel identity store or duplicate lookup path can be constructed.
  const inference = { name: "stub", complete: async () => ({ text: "" }) };
  assert.throws(
    () => new ConversationService({ inference, backend: new MapBackend(), provenance: mod.provenanceService }),
    /entity service is required/,
    "no agents source → no service",
  );
  assert.throws(
    () => new ConversationService({ inference, backend: new MapBackend(), agents: realAgents, provenance: mod.provenanceService }),
    /resolution service is required/,
    "no resolution source → no service",
  );
});

/* ---- PORCH-181: the server live-loop contract — steer, stop, cap, wire shapes ---- */

/** A gate the test controls; whatever waits holds until released. */
function deferred() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

test("ac-9: a send during an active turn queues as pending-steer, drains at the boundary, and enters the loop's context", async () => {
  const gate = deferred();
  const toolStarted = deferred();
  const rounds = [];
  const provider = {
    name: "scripted",
    providerClass: "local-server",
    complete: async (call) => {
      rounds.push(call.messages.map((m) => m.content));
      if (rounds.length === 1) {
        return { text: "checking the home first", toolCalls: [{ name: "home_status", args: { homeId: "home_1" } }, { name: "hold_the_gate" }] };
      }
      return { text: `steer seen: ${rounds.at(-1).some((content) => content === "actually run the movie scene too") ? "yes" : "no"}` };
    },
  };
  const { surface } = homeSurfaceDouble({
    homes: [{ homeId: "home_1", name: "Fieldstone", accessClass: "owner-membership" }],
  });
  const events = [];
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => events.push({ did, event }),
    inferenceProviders: { "local-server": provider },
    homeSurface: surface,
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  // The gate tool: the turn holds while the member steers it.
  mod.delegationService.registry.register({
    name: "hold_the_gate",
    description: "holds the turn open",
    parameters: { type: "object", properties: {}, required: [] },
    run: async () => {
      toolStarted.release();
      return await gate.promise;
    },
  });

  const turnPromise = mod.conversationService.send({ did: MEMBER, text: "how does the round go?" });
  // The turn rides: the model's first round calls home_status, then the
  // loop reaches the gate tool — the test steers while that call runs.
  await toolStarted.promise;
  const live = await mod.conversationService.converse({ did: MEMBER, text: "actually run the movie scene too" });
  assert.equal(live.steered, true, "the send-during-turn ack names the steer");
  gate.release();
  const settled = await turnPromise;

  assert.ok(rounds.at(-1).some((content) => content === "actually run the movie scene too"), "the drained steer rode the next round's assembly");
  assert.ok(settled.answer.text.includes("yes"), "the answer reflects the steered context");
  const steeredWire = events.find((row) => row.event.type === "conversation.entry" && row.event.steered === true);
  assert.ok(steeredWire, "the steered entry confirmed live on the fan-out");
});

test("ac-7: the member's stop aborts the live turn through the seam — partial preserved, honest settle, live turn_end", async () => {
  const gate = deferred();
  const entered = deferred();
  const events = [];
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => events.push({ did, event }),
    inferenceProviders: { "local-server": {
      name: "holding",
      providerClass: "local-server",
      complete: async () => {
        entered.release();
        await gate.promise;
        return { text: "the partial answer before the stop" };
      },
    } },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const turnPromise = mod.conversationService.send({ did: MEMBER, text: "hold this turn open" });
  await entered.promise;
  const stopped = mod.conversationService.stopTurn(MEMBER);
  assert.equal(stopped.stopped, true, "the stop named the live turn");
  gate.release();
  const settled = await turnPromise;

  assert.equal(settled.stopped, true, "the turn settles honestly stopped");
  assert.equal(settled.stopReason, "member");
  assert.ok(!events.some((row) => row.event.type === "conversation.entry" && row.event.entry.text === "never reached"), "no post-stop answer exists");
  const turnEnd = events.find((row) => row.event.type === "conversation.turn_end");
  assert.ok(turnEnd && turnEnd.event.turnId === settled.turnId, "the turn_end event rode the fan-out and named the turn");
  const agentRow = (await mod.conversationService.surface(MEMBER)).entries.filter((e) => e.role === "agent");
  assert.equal(agentRow.at(-1)?.text, "the partial answer before the stop", "the partial content carried into the stream");
});

test("ac-4: the cap of record ends a runaway turn honestly — configurable per member through the hub's option", async () => {
  let _rounds = 0;
  const events = [];
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => events.push({ did, event }),
    // The cap of record, per member: the hub's option (assumed admin-set).
    agentLoopCap: 2,
    inferenceProviders: { "local-server": {
      name: "scripted",
      providerClass: "local-server",
      complete: async ({ tools }) => {
        _rounds++;
        if (Array.isArray(tools) && tools.length === 0) return { text: "I hit my tool cap and stopped." };
        return { text: "calling again", toolCalls: [{ name: "home_status", args: { homeId: "home_1" } }] };
      },
    } },
    homeSurface: homeSurfaceDouble({
      homes: [{ homeId: "home_1", name: "Fieldstone", accessClass: "owner-membership" }],
    }).surface,
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "keep going" });
  assert.equal(settled.capped, true, "the turn ends at the cap, never a throw");
  assert.equal(_rounds, 3, "two tool rounds plus the capped compose round");
  assert.ok(settled.answer.text.includes("tool cap"), "the honest answer names the cap");
});

test("ac-1: a tool-call turn persists the call's argument payload on the tool entry — the wire projection re-enters it exactly", async () => {
  const { provider } = toolScript([
    { text: "", toolCalls: [{ name: "home_list_devices", args: { homeId: "home_1" } }] },
    { text: "two devices on the porch: the porch light and the camera." },
  ]);
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    homeSurface: homeSurfaceDouble({
      homes: [{ homeId: "home_1", name: "Fieldstone", accessClass: "owner-membership" }],
    }).surface,
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "what devices?" });
  const toolEntry = settled.toolEntries[0];
  assert.deepEqual(toolEntry.args, { homeId: "home_1" }, "the call's argument payload rides the tool entry of record");
  const stream = await mod.conversationService.surface(MEMBER);
  const stored = stream.entries.find((entry) => entry.id === toolEntry.id);
  assert.deepEqual(stored.args, { homeId: "home_1" }, "the one-store row carries the argument payload too");
});

/* ---- PORCH-207: the settled agent-entry notification seam ------------------ */

test("PORCH-207 ac-1: every settled agent reply reports once through the notify seam — the one emission point", async () => {
  const reported = [];
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    notifyAgentEntry: (report) => reported.push(report),
    inferenceProviders: { "local-server": streamingStub().provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "hello agent" });
  assert.equal(reported.length, 1, "ONE emission per settled reply (the settled entry, never per token)");
  const report = reported[0];
  assert.equal(report.did, MEMBER);
  assert.equal(report.sessionId, settled.session);
  assert.equal(report.turnId, settled.turnId);
  assert.equal(report.entryId, settled.answer.id, "the settled entry's id is the emission idempotency key of record");
  assert.equal(report.source, null, "a conversational reply carries no job provenance");
  assert.equal(report.jobId, null);
  assert.equal(report.text, "Hello from your agent", "the reply text rides (the copy's excerpt slot reads it)");
});

test("PORCH-207 ac-3: a scheduled job's reply lands through the SAME seam with its job provenance — no special path", async () => {
  const reported = [];
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    notifyAgentEntry: (report) => reported.push(report),
    inferenceProviders: { "local-server": streamingStub().provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  // PORCH-215 containment: a scheduled fire rides a live conversation of
  // the member's and never mints one — the fixture opens one first.
  await mod.conversationService.conversations(MEMBER);

  const settled = await mod.conversationService.scheduledTurn({
    did: MEMBER,
    jobId: "job_207",
    conversationId: null,
    instruction: "Run the nightly check.",
    jobKind: "scheduled",
    action: { type: "agent-check", payload: { check: "porch lights" } },
  });
  assert.equal(reported.length, 1, "the fired turn's settled reply reports through the SAME seam");
  const report = reported[0];
  assert.equal(report.source, "jobs-engine", "the trigger envelope's provenance rides the report");
  assert.equal(report.jobId, "job_207");
  assert.equal(report.sessionId, settled.session);
  assert.equal(report.entryId, settled.answer.id);
  assert.equal(typeof report.text, "string");
});

test("PORCH-207 ac-1: a turn that never settles a reply notifies nothing — and a seam failure never errors the settled turn", async () => {
  // A failing provider: the turn names the degradation, never invents an
  // answer — and NO notification reports (nothing settled as a reply).
  const failed = [];
  const failingHub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    notifyAgentEntry: (report) => failed.push(report),
    inferenceProviders: { "local-server": failingStub("provider unreachable") },
  });
  const failedMod = failingHub.mod;
  await assignProfile(failedMod);
  await failedMod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  await assert.rejects(
    () => failedMod.conversationService.send({ did: MEMBER, text: "hello" }),
    /provider unreachable|This profile's provider/,
  );
  assert.deepEqual(failed, [], "a turn that never settles an agent reply never notifies");

  // A seam that throws: the settled turn stands (fire-and-forget; the
  // refusal lands on the runtime's own trail) — the call returns the settle.
  const throwingHub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    notifyAgentEntry: () => { throw new Error("sink down"); },
    inferenceProviders: { "local-server": streamingStub().provider },
  });
  const mod = throwingHub.mod;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const settled = await mod.conversationService.send({ did: MEMBER, text: "say hi" });
  assert.equal(settled.answer.role, "agent", "the settled reply rides, the seam failure never errors the turn");
});

test("PORCH-207 ac-1: no notify dep wired → the hub sits honestly silent, never an invented emission", async () => {
  const { mod } = await setupHub();
  const settled = await mod.conversationService.send({ did: MEMBER, text: "quiet hub" });
  assert.equal(settled.answer.role, "agent", "the turn settles normally with no seam");
});

// ─── PORCH-275: the no-reply terminal state is a valid turn outcome ───

/** A provider that composes nothing: every round settles with an empty text of record. */
function silentStub() {
  const calls = [];
  return {
    calls,
    provider: {
      name: "stub-local",
      providerClass: "local-server",
      complete: async (call) => {
        calls.push(call);
        return { text: "", modelId: call?.modelId };
      },
    },
  };
}

test("PORCH-275 ac-1 ac-2 ac-3: a member-initiated turn with nothing to send resolves silently — no agent row stores, nothing renders live or on replay, nothing notifies", async () => {
  const reported = [];
  const silent = silentStub();
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    notifyAgentEntry: (report) => reported.push(report),
    inferenceProviders: { "local-server": silent.provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const before = await mod.conversationService.surface(MEMBER);
  const beforeCount = before.entries.length;

  const settled = await mod.conversationService.send({ did: MEMBER, text: "hello" });
  // ac-1: the no-reply terminal state is valid — the settle names it, and
  // the loop composed no fallback answer for the empty close.
  assert.equal(settled.answer, null, "the turn settles its no-reply state — no filler answer is composed");
  assert.equal(settled.provenance.modelId, "glm-5.3", "the inference seam really ran; the silence is the composed close, not a skipped turn");
  assert.deepEqual(settled.toolEntries, []);

  // ac-2 replay: the store carries no agent message row from the turn — the
  // member's own row and at most ordinary non-message activity; the replay
  // renders the store exactly.
  const after = await mod.conversationService.surface(MEMBER);
  assert.equal(after.entries.length, beforeCount + 1, "the user's own row is the only entry the turn appended");
  assert.ok(after.entries.every((entry) => entry.role !== "agent"), "the replay renders no message for the silent turn");

  // ac-2 live: no agent entry fanned out for the silent turn (the member's
  // own echo row is the only entry event); the turn_end rode in the
  // settled+empty shape so the pane folds its composing state cleanly.
  const agentEntryEvents = sessions[0].filter((row) => row.event?.type === "conversation.entry" && row.event?.entry?.role === "agent");
  assert.equal(agentEntryEvents.length, 0, "the silent turn delivered no agent message live");
  assert.ok(sessions[0].some((row) => row.event?.type === "conversation.turn_end" && row.event?.empty === true), "the no-reply settle rode the fan-out");
  assert.ok(sessions[0].some((row) => row.event?.type === "conversation.state"), "the turn's settle state rode the fan-out");

  // ac-3: the settled agent-entry notification seam evaluated the turn and
  // delivered nothing — nothing delivered means nothing notified.
  assert.deepEqual(reported, [], "a silent turn fires no notification");
});

test("PORCH-275 ac-1 ac-2 ac-3: the deterministic quiet close ends a member turn silently — declared on the wire, no row stores, nothing notifies", async () => {
  const reported = [];
  let sawTools = null;
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (call) => {
      sawTools = call.tools;
      return { text: "", toolCalls: [{ name: "close_quietly", args: {} }] };
    },
  };
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    notifyAgentEntry: (report) => reported.push(report),
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "anything quiet?" });
  assert.ok(sawTools.some((tool) => tool?.name === "close_quietly"), "the quiet close is declared on the turn's wire (the capability is the runtime's, for every turn kind)");
  assert.equal(settled.answer, null, "the close turns a no-reply terminal state — no message is composed");
  assert.deepEqual(settled.toolEntries, [], "the control executed nothing — no tool row stores for a sole quiet close");
  assert.deepEqual(sawTools.at(-1).parameters, { type: "object", properties: {}, required: [], additionalProperties: false }, "the control declares its real (no-parameter) contract");
  const after = await mod.conversationService.surface(MEMBER);
  assert.ok(after.entries.every((entry) => entry.role !== "agent" || entry.role === "tool"), "nothing user-visible stored from the silent close");
  const agentEvents = sessions[0].filter((row) => row.event?.type === "conversation.entry" && row.event?.entry?.role === "agent");
  assert.equal(agentEvents.length, 0, "nothing rendered live for the silent close");
  assert.ok(sessions[0].some((row) => row.event?.type === "conversation.turn_end" && row.event?.empty === true), "the no-reply settle rode the fan-out");
  assert.equal(sessions[0].some((row) => row.event?.type === "conversation.tool"), false, "the quiet close carries no tool activity row");
  assert.deepEqual(reported, [], "a silent close notifies nothing");
});

test("PORCH-275: a quiet close beside real work refuses plainly — it cannot ride a tool round, and the round's real calls proceed", async () => {
  let mixedRound = 0;
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async () => (mixedRound++ === 0
      ? { text: "", toolCalls: [{ name: "close_quietly", args: {} }, { name: "todo_list", args: {} }] }
      : { text: "" }),
  };
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const settled = await mod.conversationService.send({ did: MEMBER, text: "close while working" });
  assert.deepEqual(settled.toolsUsed, ["todo_list"], "the round's real call executed through the registry");
  const refusal = settled.toolEntries.find((entry) => entry.tool === "close_quietly");
  assert.ok(refusal, "the quiet close's plain refusal stores as the round's one honest outcome");
  const payload = JSON.parse(String(refusal.text));
  assert.equal(payload.ok, false);
  assert.match(String(payload.error), /nothing needs telling/, "the refusal is family wording, never raw-id narration");
});

test("PORCH-275 ac-1 ac-2 ac-3: a job-triggered turn with nothing to deliver closes silently — no message, no notification (the capability is general, never wake-only)", async () => {
  const reported = [];
  let firedRound = 0;
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async () => (firedRound++ === 0
      ? { text: "", toolCalls: [{ name: "todo_list", args: {} }, { name: "close_quietly", args: {} }] }
      : { text: "" }),
  };
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    notifyAgentEntry: (report) => reported.push(report),
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  await mod.conversationService.conversations(MEMBER);
  const before = await mod.conversationService.surface(MEMBER);
  const beforeCount = before.entries.length;

  const settled = await mod.conversationService.scheduledTurn({
    did: MEMBER,
    jobId: "job_275",
    conversationId: null,
    instruction: "Check the porch and tell only what needs telling.",
    jobKind: "recurring",
    action: { type: "agent-check", payload: { check: "porch packages" } },
  });
  assert.equal(settled.answer, null, "the fired turn's nothing-to-deliver close is the no-reply terminal state");
  assert.deepEqual(settled.toolsUsed, ["todo_list"], "the turn's real work executed; the control is never tool work");
  assert.ok(settled.toolEntries.some((entry) => entry.tool === "close_quietly"), "the close rode the mixed round as its plain refusal (never silence claimed as work)");
  const after = await mod.conversationService.surface(MEMBER);
  assert.ok(after.entries.every((entry) => entry.role !== "agent"), "no message joined the stream on the replay");
  assert.equal(after.entries.length, beforeCount + settled.toolEntries.length, "the replay renders exactly the store — tool rows only");
  assert.deepEqual(reported, [], "a silent fired turn notifies nothing");
});

// ─── PORCH-235: deep links — the entries route carries the addressable pointer ───

async function seedEntries(backend, did, rows) {
  const stores = createMemberStores({ memberId: did, backend, refuse: () => {} });
  const memory = new MemoryStream({ store: stores.memory, topics: new TopicsStore({ store: stores.topics }) });
  for (const [role, text, topic, session] of rows) await memory.append({ role, text, topic, session });
}

async function topicIdOf(backend, did, name) {
  const stores = createMemberStores({ memberId: did, backend, refuse: () => {} });
  const topics = new TopicsStore({ store: stores.topics });
  return (await topics.list()).find((row) => row?.name === name)?.id ?? null;
}

test("PORCH-235 ac-1 ac-2: the deep link's pointers resolve from the one store — session scoped, window ending at the topic's reading position", async () => {
  const { mod } = await setupHub();
  const shed = (await mod.conversationService.createConversation(MEMBER)).conversation.id;
  const boiler = (await mod.conversationService.createConversation(MEMBER)).conversation.id;
  const backend = mod.conversationService.backend;
  await seedEntries(backend, MEMBER, [
    ["user", "We are repainting the shed this weekend", "weekend", shed],
    ["agent", "Noted — sage green by Saturday.", "weekend", shed],
    ["user", "the boiler is knocking", "boiler", boiler],
    ["agent", "I will take a look at the boiler.", "boiler", boiler],
    ["user", "and the shed door sticks", "weekend", shed],
  ]);
  const weekendTopic = await topicIdOf(backend, MEMBER, "weekend");
  assert.ok(weekendTopic, "the runtime topic record minted with its id of record");

  const scoped = await mod.conversationService.conversationEntries(MEMBER, shed, { limit: 50, topic: weekendTopic });
  assert.equal(scoped.topic, "weekend", "the scoped read names its resolved topic");
  assert.equal(scoped.session.id, shed, "the scoped read resolves the session of record");
  const texts = scoped.entries.map((entry) => `${entry.topic}: ${entry.text}`);
  assert.ok(texts.some((line) => line.includes("repainting the shed")), "the topic's first message renders");
  assert.ok(texts.some((line) => line.includes("shed door sticks")), "the window ends at the topic's own last entry — the landed reading position");
  assert.ok(!texts.some((line) => line.includes("boiler")), "the other conversation's content renders nowhere");

  // The unscoped read of the same session stays the one law's base depth:
  // the full current window, no topic naming, no topic narrowing.
  const plain = await mod.conversationService.conversationEntries(MEMBER, shed, { limit: 50 });
  assert.equal(plain.topic, undefined, "the plain read names no topic scope");
  assert.equal(plain.entries.length, 3, "the plain read serves the session's full current window");
});

// ─── PORCH-284: the entries read carries the session's COMPLETE topic index ───

test("PORCH-284: every entries read carries the session's complete topic index — every topic of the session regardless of the served window, read-only", async () => {
  const { mod } = await setupHub();
  const shed = (await mod.conversationService.createConversation(MEMBER)).conversation.id;
  const backend = mod.conversationService.backend;
  await seedEntries(backend, MEMBER, [
    ["user", "We are repainting the shed this weekend", "weekend", shed],
    ["agent", "Sage green by Saturday.", "weekend", shed],
    ["user", "the boiler is knocking", "boiler", shed],
    ["agent", "I will take a look at the boiler.", "boiler", shed],
    ["user", "and the shed door sticks", "weekend", shed],
    ["user", "the gutters are clogged", "gutters", shed],
    ["agent", "Gutters on the list.", "gutters", shed],
  ]);
  const weekendTopic = await topicIdOf(backend, MEMBER, "weekend");
  const boilerTopic = await topicIdOf(backend, MEMBER, "boiler");
  const guttersTopic = await topicIdOf(backend, MEMBER, "gutters");
  assert.ok(weekendTopic && boilerTopic && guttersTopic, "each session topic holds its store record and id of record");
  const storeSnapshot = async () => {
    const stores = createMemberStores({ memberId: MEMBER, backend, refuse: () => {} });
    const topics = new TopicsStore({ store: stores.topics });
    return JSON.stringify(await topics.list());
  };
  const before = await storeSnapshot();

  // The window bounded to two rows reaches only the newest topic — the
  // index still names all three (the selector's read path is never
  // bounded by the served window).
  const narrow = await mod.conversationService.conversationEntries(MEMBER, shed, { limit: 2 });
  assert.equal(narrow.entries.length, 2, "the served window stays its bounded size");
  assert.ok(narrow.entries.every((entry) => entry.topic === "gutters"), "the narrow window reaches one topic only");
  assert.deepEqual(narrow.topics.map((row) => row.topic), ["weekend", "boiler", "gutters"], "the index carries EVERY topic of the session in stream order");
  assert.deepEqual(narrow.topics.map((row) => row.id), [weekendTopic, boilerTopic, guttersTopic], "each index row carries the topic's id of record");
  assert.ok(narrow.topics.every((row) => row.remembered === false && row.deprecated === false), "uncurated rows render their default curation state");

  // The scoped landing carries the same complete index: the window ends
  // at the topic's reading position while the selector still lists all.
  const scoped = await mod.conversationService.conversationEntries(MEMBER, shed, { limit: 2, topic: weekendTopic });
  assert.equal(scoped.topic, "weekend", "the scoped read names its resolved topic");
  assert.equal(scoped.entries.length, 2, "the scoped window stays its bounded size");
  assert.deepEqual(scoped.topics.map((row) => row.topic), ["weekend", "boiler", "gutters"], "the scoped landing's index is complete like the plain read's");

  // The index is a read: the topic records ride untouched — the on-demand
  // load state is pane-rendering state only.
  assert.equal(await storeSnapshot(), before, "the read never mutates the topic records");
});

// ─── PORCH-286: the migrated conversation's FIRST read carries the complete index ───

test("PORCH-286: a freshly migrated conversation's first entries read carries the complete topic index — the October topics render from first open with zero scroll load, and show-previous never narrows the selector", async () => {
  // One shared member backend: the migration writes the member's own
  // namespace and the conversation service reads the same one store (the
  // Pepper-class re-migration ride; the report of record Dec 20, 2026).
  const shared = new MapBackend();
  const hub = makeAgentHub({ admins: [ADMIN], memberBackend: shared, migrationBackend: shared });
  const { mod } = hub;
  const PEPPER = "did:porch:pepper";
  const artifact = {
    format: MIGRATION_FORMAT,
    source: "nanobot-class",
    memberId: PEPPER,
    exportId: "exp_pepper_286",
    exportedAt: "2026-12-19T19:00:00.000Z",
    config: {
      soul: { identity: "Pepper's agent", voice: "warm, concise" },
      keyset: {},
    },
    memory: {
      entries: [
        { role: "user", text: "let's plan the halloween decor", topic: "halloween-decor", at: "2026-10-18T14:00:00.000Z" },
        { role: "agent", text: "spiderwebs over the rail, lanterns on the steps.", topic: "halloween-decor", at: "2026-10-18T14:00:01.000Z" },
        { role: "user", text: "the furnace needs a tuneup", topic: "furnace-tuneup", at: "2026-10-22T09:00:00.000Z" },
        { role: "agent", text: "booked the tech for Tuesday.", topic: "furnace-tuneup", at: "2026-10-22T09:00:01.000Z" },
        { role: "user", text: "the leaves are everywhere", topic: "leaf-cleanup", at: "2026-10-28T11:00:00.000Z" },
        { role: "agent", text: "rake Saturday morning; bags are in the shed.", topic: "leaf-cleanup", at: "2026-10-28T11:00:01.000Z" },
        { role: "user", text: "the boiler is knocking", topic: "boiler-knock", at: "2026-10-30T08:30:00.000Z" },
        { role: "agent", text: "I will take a look at the boiler.", topic: "boiler-knock", at: "2026-10-30T08:30:01.000Z" },
        { role: "user", text: "thanksgiving menu?", topic: "thanksgiving-plan", at: "2026-11-25T12:00:00.000Z" },
        { role: "agent", text: "turkey at 2, pie after.", topic: "thanksgiving-plan", at: "2026-11-25T12:00:01.000Z" },
        { role: "user", text: "turn on the porch lights", topic: "porch-lights", at: "2026-12-15T17:00:00.000Z" },
        { role: "tool", text: '{"ok":true}', topic: "porch-lights", at: "2026-12-15T17:00:02.000Z", tool: "run_scene" },
        { role: "agent", text: "porch lights on.", topic: "porch-lights", at: "2026-12-15T17:00:03.000Z" },
        { role: "user", text: "and the garage", topic: "porch-lights", at: "2026-12-15T17:05:00.000Z" },
        { role: "agent", text: "garage light on too.", topic: "porch-lights", at: "2026-12-15T17:05:01.000Z" },
      ],
    },
    topics: [
      { name: "halloween-decor", createdAt: "2026-10-18T14:00:00.000Z" },
      { name: "furnace-tuneup", createdAt: "2026-10-22T09:00:00.000Z" },
      { name: "leaf-cleanup", createdAt: "2026-10-28T11:00:00.000Z" },
      { name: "boiler-knock", createdAt: "2026-10-30T08:30:00.000Z" },
      { name: "thanksgiving-plan", createdAt: "2026-11-25T12:00:00.000Z" },
      { name: "porch-lights", createdAt: "2026-12-15T17:00:00.000Z" },
    ],
  };
  const imported = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(imported.state, "imported", JSON.stringify(imported.reason ?? ""));
  await mod.memberAgentService.create({ actorDid: PEPPER, name: "Maple" });

  const read = await mod.conversationService.conversations(PEPPER);
  const sessionId = read.conversations[0].id;
  const COMPLETE = ["halloween-decor", "furnace-tuneup", "leaf-cleanup", "boiler-knock", "thanksgiving-plan", "porch-lights"];

  // First open: the window bounded to two rows reaches one topic only —
  // the index still names every October topic back (never a show-previous
  // prerequisite for the selector's membership).
  const first = await mod.conversationService.conversationEntries(PEPPER, sessionId, { limit: 2 });
  assert.equal(first.entries.length, 2, "the served window stays its bounded size");
  assert.equal(first.hasMore, true, "the loaded window is narrower than the landed history");
  assert.deepEqual(first.topics.map((row) => row.topic), COMPLETE,
    "the first open's index carries EVERY landed topic — the October topics back, no scroll load needed");

  // show-previous: the older page read loads the October messages and
  // carries the same complete index — loading prior messages never
  // changes which topics the selector carries.
  const older = await mod.conversationService.conversationEntries(
    PEPPER, sessionId, { before: first.entries[0].id, limit: 13 },
  );
  assert.ok(older.entries.length === 13
    && older.entries.some((entry) => entry.topic === "halloween-decor")
    && older.entries.every((entry) => entry.id < first.entries[0].id),
    "the show-previous page loads the October-back messages the first window excluded");
  assert.deepEqual(older.topics.map((row) => row.topic), COMPLETE, "the older page's index stays complete — selector-independent");
});

test("PORCH-235 ac-4: the pointer is a pointer — every read renders the store's current state, connection-independent", async () => {
  const { mod } = await setupHub();
  const shed = (await mod.conversationService.createConversation(MEMBER)).conversation.id;
  const backend = mod.conversationService.backend;
  await seedEntries(backend, MEMBER, [
    ["user", "We are repainting the shed this weekend", "weekend", shed],
    ["agent", "Sage green by Saturday.", "weekend", shed],
  ]);
  const weekendTopic = await topicIdOf(backend, MEMBER, "weekend");
  // Resolution reads with no live connection anywhere (no socket, no
  // fan-out registered — the severed-socket law at the read seam).
  const first = await mod.conversationService.conversationEntries(MEMBER, shed, { limit: 50, topic: weekendTopic });
  const firstAt = first.entries.length;
  await seedEntries(backend, MEMBER, [
    ["agent", "Paint arrives Thursday.", "weekend", shed],
    ["user", "the boiler door sticks", "boiler", shed],
  ]);
  // Same pointer re-read renders the store's moved-on state — the window
  // still ends at the topic's own last entry, never a frozen snapshot.
  const second = await mod.conversationService.conversationEntries(MEMBER, shed, { limit: 50, topic: weekendTopic });
  assert.equal(second.entries.at(-1).text, "Paint arrives Thursday.", "the landed view ends at the topic's refreshed reading position");
  assert.equal(second.entries.length, firstAt + 1, "the topic's new entry rides the window");
  assert.ok(!second.entries.some((entry) => entry.text === "the boiler door sticks"), "the window excludes everything after the topic's own reading position");
});

test("PORCH-235 ac-5: ids confer nothing — a foreign member's session and its topic ids resolve zero content through the perimeter", async () => {
  const OTHER = "did:porch:carol";
  const { mod } = await setupHub();
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Rook" });
  const backend = mod.conversationService.backend;
  const otherSession = (await mod.conversationService.createConversation(OTHER)).conversation.id;
  await seedEntries(backend, OTHER, [
    ["user", "carol's private weekend plans", "weekend", otherSession],
  ]);
  const otherTopic = await topicIdOf(backend, OTHER, "weekend");
  // MEMBER reads with OTHER's session in hand: the identity perimeter
  // refuses; none of M's content resolves (no leak, no blank pane
  // server-side — the surface falls through to its own entry law).
  await assertDenied(
    await mod.conversationService.conversationEntries(MEMBER, otherSession, { limit: 50 }).catch((e) => e),
    "E_CONVERSATION_NOT_FOUND",
    "is not on your",
  );
  // A cross-member topic id against the member's own session refuses too.
  const own = (await mod.conversationService.createConversation(MEMBER)).conversation.id;
  await assertDenied(
    await mod.conversationService.conversationEntries(MEMBER, own, { limit: 50, topic: otherTopic }).catch((e) => e),
    "E_CONVERSATION_NOT_FOUND",
    "pointer does not resolve",
  );
  // And the scoped read never carries the acting member's DID anywhere.
  const scoped = await mod.conversationService.conversationEntries(MEMBER, own, { limit: 50 });
  assert.equal(JSON.stringify(scoped).includes("did:porch"), false, "no DID rides the deep-link read's payload");
});

test("PORCH-235 ac-6: a topic contradicting its session refuses closed — the surface's fall-through signal, never a mis-landing", async () => {
  const { mod } = await setupHub();
  const shed = (await mod.conversationService.createConversation(MEMBER)).conversation.id;
  const boiler = (await mod.conversationService.createConversation(MEMBER)).conversation.id;
  const backend = mod.conversationService.backend;
  await seedEntries(backend, MEMBER, [
    ["user", "the boiler is knocking", "boiler", boiler],
  ]);
  const boilerTopic = await topicIdOf(backend, MEMBER, "boiler");
  // The topic exists (one session's record) but never touches `shed` —
  // a contradicting pointer fails closed with the fall-through code.
  await assertDenied(
    await mod.conversationService.conversationEntries(MEMBER, shed, { limit: 50, topic: boilerTopic }).catch((e) => e),
    "E_CONVERSATION_NOT_FOUND",
    "topic is not part of this conversation",
  );
  // An unknown topic id of record fails closed the same way.
  await assertDenied(
    await mod.conversationService.conversationEntries(MEMBER, shed, { limit: 50, topic: "t999999-ffffffff" }).catch((e) => e),
    "E_CONVERSATION_NOT_FOUND",
    "pointer does not resolve",
  );
});

// PORCH-242: the channel path's conversation destination — the delivered
// automation post writes into the member's conversation, automation-
// attributed, live-fanned, and never minting a session.
test("PORCH-242: a delivered automation post appends an attributed entry into the named conversation and fans out live", async () => {
  // setupHub wires the member's own agent (Jarvis).
  const { mod } = await setupHub();
  await assignProfile(mod);
  const conversation = (await mod.conversationService.conversations(MEMBER)).conversations[0];

  const delivered = await mod.conversationService.deliverPost({
    did: MEMBER,
    sessionId: conversation.id,
    text: "Drink water — the job succeeded. Result: 8 glasses logged.",
    automationRef: "job_242",
  });
  assert.equal(delivered.sessionId, conversation.id);
  assert.equal(delivered.entry.role, "agent");
  assert.equal(delivered.entry.text, "Drink water — the job succeeded. Result: 8 glasses logged.");
  // The attribution face of record rides the entry itself — never the
  // agent's own voice, never a member message.
  assert.deepEqual(delivered.entry.automationAttribution, { source: "jobs-engine", ref: "job_242" });

  // The read surface serves the same entry (the ONE memory stream).
  const page = await mod.conversationService.conversationEntries(MEMBER, conversation.id, { limit: 50 });
  const row = page.entries[page.entries.length - 1];
  assert.equal(row.id, delivered.entry.id);
  assert.deepEqual(row.automationAttribution, { source: "jobs-engine", ref: "job_242" });
  // The live fan-out carries the same entry on the conversation.entry envelope.
  const live = sessions[0].filter((call) => call.event?.type === "conversation.entry");
  assert.equal(live.length, 1);
  assert.equal(live[0].did, MEMBER);
  assert.equal(live[0].event.session, conversation.id);
  assert.equal(live[0].event.entry.id, delivered.entry.id);
});

test("PORCH-242: a delivered post refuses closed — a foreign session never mints, an unattributed write never lands, no agent refuses", async () => {
  // setupHub wires the member's own agent (Jarvis).
  const { mod } = await setupHub();
  await assignProfile(mod);
  await mod.conversationService.conversations(MEMBER);
  const before = (await mod.conversationService.conversations(MEMBER)).conversations.length;

  // An unknown session refuses (E_CONVERSATION_NOT_FOUND) and never mints.
  await assertDenied(
    await mod.conversationService.deliverPost({ did: MEMBER, sessionId: "s999999-gone", text: "hello", automationRef: "job_1" }).catch((e) => e),
    "E_CONVERSATION_NOT_FOUND",
    "not on your agent's stream",
  );
  // No attribution, no write.
  await assertDenied(
    await mod.conversationService.deliverPost({ did: MEMBER, sessionId: (await mod.conversationService.conversations(MEMBER)).conversations[0].id, text: "hello", automationRef: null }).catch((e) => e),
    "E_VALIDATION",
    "no attribution",
  );
  // A member without an agent refuses (the conversation the delivery law
  // writes into is the agent's own).
  const bare = await setupHub({ withAgent: false });
  await assignProfile(bare.mod);
  await assertDenied(
    await bare.mod.conversationService.deliverPost({ did: MEMBER, sessionId: "default", text: "hello", automationRef: "job_1" }).catch((e) => e),
    "E_AGENT_REQUIRED",
    "name your agent first",
  );
  const after = (await mod.conversationService.conversations(MEMBER)).conversations.length;
  assert.equal(after, before, "a refused delivery never mints a session");
});

// PORCH-300 (never-silent compose degradation): a compose-stage failure
// (the storage-seam refusal at assembly, an isolation refusal, any typed
// failure) renders a NAMED, family-facing degradation carrying the failure
// class on the member's pane, a log row records the class, and the turn
// keeps its settled+empty activity fold — never a silent empty turn_end
// with no response and no rendered reason.
test("PORCH-300: a failed compose renders the named degradation in the scroll with the failure class", async () => {
  // The typed provider failure of record: the envelope carries the typed
  // class (E_PROVIDER_DEGRADED), the pane renders the family line, and the
  // fold still settles honestly.
  const { mod } = await setupHub({ providers: failingStub("connection refused") });
  await assert.rejects(() => mod.conversationService.send({ did: MEMBER, text: "say hi" }));
  const events = sessions[0].map((row) => row.event);
  const degradation = events.find((event) => event.type === "conversation.degradation");
  const turnEnd = events.find((event) => event.type === "conversation.turn_end");
  assert.ok(degradation, "the named degradation rode the pane envelope");
  assert.ok(turnEnd, "the activity fold still settles honestly");
  assert.equal(degradation.code, "E_PROVIDER_DEGRADED", "a typed compose failure carries its own class");
  assert.match(degradation.message, /Your agent could not compose this turn/);
  assert.match(degradation.message, /connection refused/);
  assert.match(degradation.message, /Your message stays on this conversation's record/);
  assert.equal(turnEnd.reason, "settled");
  assert.equal(turnEnd.empty, true);
  // The degradation lands BEFORE the fold: the row survives the pane's
  // composing-state collapse.
  assert.ok(events.indexOf(degradation) < events.indexOf(turnEnd), "the degradation renders before the empty settle");
  // The member's own words stay on the record (the user row landed before
  // the failure; only the reply is absent).
  const entries = (await mod.conversationService.surface(MEMBER)).entries;
  assert.deepEqual(
    entries.filter((entry) => entry.role === "user").map((entry) => entry.text),
    ["say hi"],
  );
  assert.equal(entries.some((entry) => entry.role === "agent"), false, "no reply row was invented for a dead compose");

  // A code-less compose failure (a storage write that dies inside the
  // turn, before the inference call) names the compose-degradation class
  // of record — the exact class the s000002-ef35ec1d dead sends rode
  // (the compose died between the user append and the inference call).
  const streamed = [];
  class PoisonedStreamBackend extends MapBackend {
    async set(key, value) {
      if (String(key).includes(":memory:entry:") && String(key).includes("entry")) {
        throw new Error("the stream's store refused the write");
      }
      return super.set(key, value);
    }
  }
  const streamHub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new PoisonedStreamBackend(),
    conversationEmit: (did, event) => streamed.push({ did, event }),
    inferenceProviders: { "local-server": streamingStub().provider },
  });
  const streamMod = streamHub.mod;
  const streamProfile = await streamMod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await streamMod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: streamProfile._id });
  await streamMod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  await assert.rejects(() => streamMod.conversationService.send({ did: MEMBER, text: "compose should die" }));
  const streamDegradation = streamed.map((row) => row.event).find((event) => event.type === "conversation.degradation");
  assert.equal(streamDegradation.code, "E_TURN_COMPOSE_FAILED", "a code-less compose failure carries the compose class");
  assert.match(streamDegradation.message, /Your agent could not compose this turn/);
});

// ─── PORCH-340: effective emptiness is silence — the chat face ───

test("PORCH-340 ac-2: a member-initiated reply that is effectively empty stores no row, renders nothing live or on replay, and notifies nothing", async () => {
  const reported = [];
  const filler = "Ready when you are 💕";
  const fillerStub = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async () => ({ text: filler, modelId: "glm-5.3" }),
  };
  const emitted = multiSessionEmit();
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: emitted,
    notifyAgentEntry: (report) => reported.push(report),
    inferenceProviders: { "local-server": fillerStub },
  });
  const { mod } = hub;
  await assignProfile(mod);
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const before = await mod.conversationService.surface(MEMBER);
  const beforeCount = before.entries.length;

  const settled = await mod.conversationService.send({ did: MEMBER, text: "hello" });
  assert.equal(settled.answer, null, "the effectively-empty composition is the no-row silence");
  assert.equal(settled.provenance.modelId, "glm-5.3", "the inference seam really ran — the silence is the gate, not a skipped turn");

  // Replay: the store carries no agent message row from the turn.
  const after = await mod.conversationService.surface(MEMBER);
  assert.equal(after.entries.length, beforeCount + 1, "the member's own row is the only entry the turn appended");
  assert.ok(after.entries.every((entry) => entry.role !== "agent"), "the replay renders no message for the effectively-empty turn");

  // Live: no agent entry fanned out.
  const agentEntryEvents = sessions[0].filter((row) => row.event?.type === "conversation.entry" && row.event?.entry?.role === "agent");
  assert.equal(agentEntryEvents.length, 0, "nothing of the filler class rendered live");
  assert.ok(sessions[0].some((row) => row.event?.type === "conversation.turn_end" && row.event?.empty === true), "the turn settled in the empty shape");

  // Nothing notifies.
  assert.equal(reported.length, 0, "a silence fires no notification");
  // The filler text itself never landed anywhere member-visible.
  assert.ok(!JSON.stringify([after.entries, sessions[0]]).includes(filler), "the filler composition recurs nowhere");
});
