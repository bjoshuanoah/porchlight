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
    const fallbackProfile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Native Gemma", providerClass: "native-mlx", modelId: "gemma4:mlx" });
    await mod.profileService.profiles.updateOne({ _id: profile._id }, { $set: { safetyFields: { fallbackProfileRef: fallbackProfile._id } } });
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
  assert.equal(types[0], "conversation.entry", "the user entry leads the stream");
  assert.deepEqual(types.slice(1, 4), ["conversation.token", "conversation.token", "conversation.token"]);
  assert.equal(types[4], "conversation.entry", "the agent entry settles the stream");
  assert.equal(types[5], "conversation.state");
  assert.deepEqual(types.slice(6), [], "nothing else is emitted — the vocabulary is closed");

  const userEvent = firstSession[0];
  assert.equal(userEvent.did, MEMBER, "the envelope's did key is the member's own (routing key only)");
  assert.equal(userEvent.event.entry.role, "user");
  const tokens = firstSession.filter((row) => row.event.type === "conversation.token");
  assert.deepEqual(tokens.map((row) => row.event.delta), ["Hello", " from ", "your agent"]);
  for (const row of tokens) assert.equal(row.event.turnId, result.turnId);
  const agentEvent = firstSession[4].event;
  assert.equal(agentEvent.entry.role, "agent");
  assert.equal(agentEvent.entry.text, "Hello from your agent");
  const stateEvent = firstSession[5].event;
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

  // The emitted stream: only the user entry rode out (no answer, no fake settle state).
  assert.deepEqual(events.map((row) => row.event.type), ["conversation.entry"]);
  assert.equal(events[0].event.entry.role, "user");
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

test("ac-3: a fallback ride names the fallback profile's NAME in the model view — never a silent switch", async () => {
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
  const fallbackProfile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Native Gemma", providerClass: "native-mlx", modelId: "gemma4:mlx" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  await mod.profileService.profiles.updateOne({ _id: primary._id }, { $set: { safetyFields: { fallbackProfileRef: fallbackProfile._id } } });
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
  assert.equal(after.model.model.name, "Native Gemma", "the fallback ride renders the fallback profile's name — never silent");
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

/* ---- PORCH-167: single source of record for identity and provenance ---- */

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
