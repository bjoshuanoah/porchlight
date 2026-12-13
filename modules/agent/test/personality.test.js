// PORCH-174: agent personality, member-shaped — the guided definition flow
// in conversation (one pattern on the pair-1 surface), the ONE versioned
// write path (latest instance applies live, nothing restarts), the plain
// editor's read/save, and the copy discipline (the internal word of record
// renders nowhere member-side). Every read and write rides the member's
// ONE runtime store; no parallel personality store.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { MapBackend, createMemberStores } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import {
  ConversationService,
  PERSONALITY_GUIDE_LAW,
  PERSONALITY_DRAFT_OPEN,
  PERSONALITY_DRAFT_CLOSE,
  personalityDraftOf,
  stripPersonalityDrafts,
  PERSONALITY_INTENT,
} from "../src/services/conversation.service.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";

const DRAFT = "Easy-going and warm; you keep it plain around the family and you care that the porch lights stay low at night.";

const DRAFTED_REPLY = [
  "Here is the personality I heard from you:",
  PERSONALITY_DRAFT_OPEN,
  DRAFT,
  PERSONALITY_DRAFT_CLOSE,
  "Read that over — confirm and it goes live from your next exchange.",
].join("\n");

/** A stub provider that records calls: guided turns ask, then land the draft of record. */
function guidedStub() {
  const calls = [];
  let guidedTurns = 0;
  return {
    calls,
    get guidedTurns() {
      return guidedTurns;
    },
    provider: {
      name: "stub-local",
      providerClass: "local-server",
      complete: async (call) => {
        calls.push(call);
        const system = call.messages.find((m) => m.role === "system")?.content ?? "";
        if (system.includes(PERSONALITY_GUIDE_LAW)) {
          guidedTurns += 1;
          return { text: guidedTurns === 1 ? "Got it. How formal should I be around the family?" : DRAFTED_REPLY, modelId: call?.modelId };
        }
        return { text: "Noted — anything else?", modelId: call?.modelId };
      },
    },
  };
}

/** The member-visible sweep: no endpoint, no token, no secret-ref, no DID, and never the internal word of record. */
function assertMemberClean(...payloads) {
  const text = payloads.map((payload) => JSON.stringify(payload ?? null)).join("\n");
  for (const never of ["did:porch", "http://", "credentialRef", "endpointRef", "soul"]) {
    assert.equal(text.toLowerCase().includes(never), false, `member-visible data carried ${never}`);
  }
}

/** A hub with the full conversation wiring, a member agent, and stub providers. */
async function setupHub() {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    inferenceProviders: { "local-server": guidedStub().provider, "native-mlx": { name: "stub-local", providerClass: "local-server", complete: async () => ({ text: "answered" }) } },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  return { hub, mod };
}

test("ac-1: the plain-language ask is the guided intent; a passing turn never rewrites the conversation", async () => {
  assert.equal(PERSONALITY_INTENT.test("Help me define my agent's personality"), true);
  assert.equal(PERSONALITY_INTENT.test("can you help me define my agent's personality?"), true);
  assert.equal(PERSONALITY_INTENT.test("what about the thermostat?"), false);
});

test("ac-1: the guided exchange rides ONE conversation pattern — the law in the turn's context, the draft in the member's reply", async () => {
  const { mod } = await setupHub();
  const stub = guidedStub();
  const guidedService = new ConversationService({
    inference: stub.provider,
    backend: mod.conversationService.backend,
    agents: mod.memberAgentService,
    resolution: mod.resolutionService,
    provenance: mod.provenanceService,
    curate: (input) => mod.memberMemoryService.agentCuratedTopic(input),
  });

  const first = await guidedService.send({ did: MEMBER, text: "Help me define my agent's personality" });
  const firstCall = stub.calls.find((c) => c.messages.some((m) => m.role === "user" && m.content === "Help me define my agent's personality"));
  const firstSystem = firstCall.messages.find((m) => m.role === "system");
  assert.ok(firstSystem.content.includes(PERSONALITY_GUIDE_LAW), "the guided law rides the ask's turn");
  assert.ok(!PERSONALITY_GUIDE_LAW.toLowerCase().includes("soul"), "the guided law itself never carries the internal word");

  const settled = await guidedService.send({ did: MEMBER, text: "easy-going, warm, and porch lights low at night" });
  assert.equal(first.answer.text.includes("formal"), true, "the first guided exchange asks its question in conversation");
  assert.equal(stub.guidedTurns, 2, "the whole exchange rides the same conversation pattern — no separate mechanism");
  assert.ok(settled.answer.text.includes(PERSONALITY_DRAFT_OPEN), "the agent lands its plain-language draft in conversation");
});

test("ac-1: the member reads the draft and confirms — the ONE write path lands it as version 1", async () => {
  const { mod } = await setupHub();
  await mod.conversationService.send({ did: MEMBER, text: "Help me define my agent's personality" });
  const settled = await mod.conversationService.send({ did: MEMBER, text: "easy-going, warm, and porch lights low at night" });
  const draft = personalityDraftOf(settled.answer.text);
  assert.equal(draft, DRAFT, "the draft of record extracts from the reply");
  assert.equal(stripPersonalityDrafts(settled.answer.text).includes(PERSONALITY_DRAFT_OPEN), false, "the markers render nowhere");

  const saved = await mod.memberPersonalityService.save(MEMBER, { description: draft });
  assert.equal(saved.personality.description, draft);
  assert.equal(saved.personality.version, 1);
  assertMemberClean(saved);
});

test("ac-1/ac-3: the plain editor's read and save ride the versioned write path; every shape lands its audit row", async () => {
  const { mod } = await setupHub();
  const before = await mod.memberPersonalityService.view(MEMBER);
  assert.deepEqual([before.personality.description, before.personality.version], [null, 0], "the not-yet-shaped state reads honestly");

  const saved = await mod.memberPersonalityService.save(MEMBER, {
    description: "Easy-going and warm; plain around the family.",
    guidance: ["Keep the porch lights low at night.", "Call the kids by their nicknames."],
  });
  assert.equal(saved.personality.version, 1);
  assert.equal(saved.agent.name, "Rosie");
  assert.deepEqual(saved.personality.guidance, ["Keep the porch lights low at night.", "Call the kids by their nicknames."]);

  // The same-millisecond repair of record (the PORCH-172/176 premise
  // repair): the audit trail's ordering assertion rides real stamps — the
  // clock moves forward before the second save so the two audit rows
  // cannot land a tie (an honest ordering ambiguity, never re-pinned).
  await new Promise((resolve) => setTimeout(resolve, 5));

  const edited = await mod.memberPersonalityService.save(MEMBER, { description: "A little quieter, same warmth." });
  assert.equal(edited.personality.version, 2, "an edit lands a NEW versioned instance");
  assert.deepEqual(edited.personality.guidance.length, 2, "guidance carries through untouched when the save names none");
  assertMemberClean(before, saved, edited);

  const trail = await mod.auditService.list({ limit: 50 });
  assert.deepEqual(
    trail.rows.filter((r) => r.type === "agent-personality-updated").map((r) => r.detail.version),
    [1, 2],
    "every shape lands its audit row",
  );
});

test("ac-2: the confirmed personality rides the NEXT turn — a fresh session over the same store, no restart", async () => {
  const { mod } = await setupHub();
  await mod.memberPersonalityService.save(MEMBER, { description: "A little quieter, same warmth.", guidance: ["Porch lights low at night."] });
  const view = await mod.memberPersonalityService.view(MEMBER);
  assert.equal(view.personality.description, "A little quieter, same warmth.", "the current instance of record is the latest");

  // The next device's session shape: a fresh conversation service over the
  // SAME backend — no rebuild of anything; the injection renders fresh
  // every turn from the member's own store.
  const captured = [];
  const reloaded = new ConversationService({
    inference: {
      name: "capture",
      providerClass: "local-server",
      complete: async (call) => {
        captured.push(call);
        return { text: "okay", modelId: call?.modelId };
      },
    },
    backend: mod.conversationService.backend,
    agents: mod.memberAgentService,
    resolution: mod.resolutionService,
    provenance: mod.provenanceService,
    curate: (input) => mod.memberMemoryService.agentCuratedTopic(input),
  });
  await reloaded.send({ did: MEMBER, text: "what should I know about you?" });
  const system = captured.at(-1).messages.find((m) => m.role === "system")?.content ?? "";
  assert.ok(system.includes("A little quieter, same warmth."), "the confirmed personality rides the next turn's assembly");
  assert.ok(system.includes("Porch lights low at night."), "the standing guidance rides the assembly verbatim");
});

test("the write path refuses what plain language never is, gates on the agent of record, and fails closed without the store", async () => {
  const { mod } = await setupHub();
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { description: "   " }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { description: "x".repeat(4001) }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { description: "ok", guidance: Array.from({ length: 41 }, () => "line") }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { description: "ok", guidance: "not a list" }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save("did:porch:nobody", { description: "ok" }).catch((e) => e), "E_AGENT_REQUIRED");
  await assertDenied(await mod.memberPersonalityService.view("did:porch:nobody").catch((e) => e), "E_AGENT_REQUIRED");

  const unwired = makeAgentHub({ admins: [ADMIN] });
  const profile = await unwired.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" });
  await unwired.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await unwired.mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await assertDenied(await unwired.mod.memberPersonalityService.save(MEMBER, { description: "plain" }).catch((e) => e), "E_STORE_NOT_CONFIGURED");
  await assertDenied(await unwired.mod.memberPersonalityService.view(MEMBER).catch((e) => e), "E_STORE_NOT_CONFIGURED");
});

test("ac-4: member-visible personality payloads carry no internal word; the REST vertical rides the assembled router exactly as the hub mounts it", async () => {
  const { hub, mod } = await setupHub();
  await mod.memberPersonalityService.save(MEMBER, { description: "Easy-going and warm.", guidance: ["Porch lights low."] });
  const read = JSON.stringify(await mod.memberPersonalityService.view(MEMBER));
  assert.equal(read.toLowerCase().includes("soul"), false, "the internal word of record renders nowhere");
  assert.equal(read.includes("PERSONALITY-DRAFT"), false, "draft markers are conversation-internal, never the stored shape");

  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  try {
    const port = listener.address().port;
    const token = hub.sign(MEMBER);
    const readRes = await fetch(`http://127.0.0.1:${port}/agent/me/personality`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(readRes.status, 200);
    const readBody = await readRes.json();
    assert.equal(readBody.personality.description, "Easy-going and warm.");
    assert.equal(readBody.agent.name, "Rosie");

    const saveRes = await fetch(`http://127.0.0.1:${port}/agent/me/personality`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ description: "Warmer still." }),
    });
    assert.equal(saveRes.status, 200);
    const saveBody = await saveRes.json();
    assert.equal(saveBody.personality.version, 2);
    assert.equal(JSON.stringify(saveBody).toLowerCase().includes("soul"), false, "the REST member payload carries no internal word");

    const unsigned = await fetch(`http://127.0.0.1:${port}/agent/me/personality`);
    assert.equal(unsigned.status, 401);
    const refuse = await fetch(`http://127.0.0.1:${port}/agent/me/personality`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ description: "   " }),
    });
    assert.equal(refuse.status, 400, "an empty description refuses plainly over REST");
  } finally {
    listener.close();
  }
});

test("sanity: soul store versioning composes with the migrated doc — nothing rewrote, nothing else changed", async () => {
  const { mod } = await setupHub();
  const backend = mod.conversationService.backend;
  const stores = createMemberStores({ memberId: MEMBER, backend, refuse: () => {} });
  // Pre-seed the shape a migration import writes, then save over it: the
  // member's identity of record carries through the personality write.
  await stores.soul.set("doc", { identity: "Rosie, the family's own agent" });
  await mod.memberPersonalityService.save(MEMBER, { description: "Warm, plain." });
  const view = await mod.memberPersonalityService.view(MEMBER);
  void view;
  const doc = await stores.soul.get("doc");
  assert.equal(doc.identity, "Rosie, the family's own agent", "the agent's identity of record never changes through the personality seam");
  assert.equal(doc.voice, "Warm, plain.");
});
