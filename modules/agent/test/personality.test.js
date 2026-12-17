// PORCH-210 (pair 8): agent personality as key-value pairs — the seven
// seeded Lux-persona defaults on the entity of record (both creation
// paths, the platform's creation write), the per-key editor's read and
// save through the ONE versioned-instance write seam (live from the next
// turn, nothing restarts), the guided definition flow's per-key draft, and
// the copy discipline (the internal word of record renders nowhere
// member-side). Every read and write rides the member's ONE runtime store;
// no parallel profile store.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { MapBackend, createMemberStores } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { DEFAULT_PROFILE_KEYS } from "../src/services/personality-defaults.js";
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

const DRAFT = [
  "Vibe: warm and unhurried",
  "Tone: plain, family-first",
  "Detail level: answer first, detail when asked",
  "Initiative: nudge gently, never nag",
  "Humor level: 6/10, dry when invited",
  "Non-negotiables: never share the family's plans outside the house",
  "Values: warmth, discretion, honesty, follow-through",
].join("\n");

/** The per-key draft reply of record between the draft markers. */
const DRAFTED_REPLY = [
  "Here is the personality I heard from you:",
  PERSONALITY_DRAFT_OPEN,
  DRAFT,
  PERSONALITY_DRAFT_CLOSE,
  "Read that over — confirm and it goes live from your next exchange.",
].join("\n");

/** Parse the per-key draft of record back into {key, value} rows. */
function draftKeys(text) {
  return (text ?? "")
    .split("\n")
    .map((line) => line.match(/^([^:]+):\s*(.+)$/))
    .filter(Boolean)
    .map(([, key, value]) => ({ key: key.trim(), value: value.trim() }));
}

/** A stub provider that records calls: guided turns ask, then land the per-key draft of record. */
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
  for (const never of ["did:porch", "http://", "credentialRef", "endpointRef", "soul", "PERSONALITY-DRAFT"]) {
    assert.equal(text.toLowerCase().includes(never.toLowerCase()), false, `member-visible data carried ${never}`);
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

test("ac-1: both creation paths seed the seven Lux-persona defaults as key-value pairs on the entity of record", async () => {
  const { mod } = await setupHub();
  const seeds = [
    { key: "Vibe", value: "Warm, capable, and quietly attentive. Remembers the little things that make life at home easier.", addedBy: "member" },
    { key: "Tone", value: "Conversational and direct. Use everyday language and speak with familiarity when the user invites it.", addedBy: "member" },
    { key: "Detail level", value: "Concise by default. Give the answer or outcome first, then add detail when it helps the user decide or act.", addedBy: "member" },
    { key: "Initiative", value: "Proactive within the user's preferences. Follow through on reminders and jobs, flag changes worth their attention, and honor quiet delivery settings.", addedBy: "member" },
    { key: "Humor level", value: "7/10. Dry, playful, and quick. A water reminder can get a one-liner. An urgent alert gets plain language.", addedBy: "member" },
    { key: "Non-negotiables", value: "Protect private information, respect each person's permissions, and share publicly only when explicitly authorized. Report what you observed or confirmed. If a job fails or a device doesn't confirm a change, say so plainly.", addedBy: "member" },
    { key: "Values", value: "Warmth, discretion, honesty, and follow-through. Respect the user's time, attention, and choices.", addedBy: "member" },
  ];

  // The member's own creation path.
  const mine = await mod.memberAgentService.forMember(MEMBER);
  assert.deepEqual(
    mine.personalityKeys.map(({ key, value, addedBy }) => ({ key, value, addedBy })),
    seeds,
    "the seven defaults seed verbatim with the Lux persona of record",
  );
  assert.ok(mine.personalityKeys.every((row) => typeof row.updatedAt === "string" && row.updatedAt), "every seeded pair carries updatedAt");

  // The admin-for-member creation path rides the same create write.
  const OTHER = "did:porch:bob";
  await mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, name: "Comet", forMemberId: OTHER });
  const theirs = await mod.memberAgentService.forMember(OTHER);
  assert.deepEqual(
    theirs.personalityKeys.map(({ key }) => key),
    seeds.map((row) => row.key),
    "the admin path seeds the same seven defaults",
  );

  // The seeds match the module constants of record exactly.
  assert.deepEqual(
    mine.personalityKeys.map(({ key, value, addedBy }) => ({ key, value, addedBy })),
    DEFAULT_PROFILE_KEYS.map(({ key, value, addedBy }) => ({ key, value, addedBy })),
  );
});

test("ac-1: the read of record renders the KVP set, and no free-prose authoring field exists anywhere", async () => {
  const { mod } = await setupHub();
  const view = await mod.memberPersonalityService.view(MEMBER);
  assert.equal(view.personality.keys.length, 7, "the seeded seven render");
  assert.equal(view.personality.version, 0, "no instance until a write");
  assert.deepEqual(Object.keys(view.personality).sort(), ["keys", "updatedAt", "version"], "the projection carries no prose field");
  assert.deepEqual(Object.keys(view.agent).sort(), ["agentId", "createdAt", "name"], "the agent projection carries no prose field");
  assertMemberClean(view);
});

test("ac-2: the per-key editor's save merges per key and lands a NEW versioned instance through the one seam", async () => {
  const { mod } = await setupHub();
  const saved = await mod.memberPersonalityService.save(MEMBER, {
    keys: [
      { key: "Tone", value: "Plainer than the seed — family slang when invited." },
      { key: "Weekend plans", value: "Ask before filling the calendar." },
    ],
  });
  assert.equal(saved.personality.version, 1, "the first confirmed set lands version 1");
  const tone = saved.personality.keys.find((row) => row.key === "Tone");
  assert.equal(tone.value, "Plainer than the seed — family slang when invited.");
  assert.equal(tone.addedBy, "member", "the editor's write is the member's own");
  const custom = saved.personality.keys.find((row) => row.key === "Weekend plans");
  assert.ok(custom, "custom keys append");
  assert.equal(saved.personality.keys.find((row) => row.key === "Vibe").value,
    "Warm, capable, and quietly attentive. Remembers the little things that make life at home easier.",
    "untouched seed keys carry their values verbatim");
  assert.equal(saved.personality.keys.find((row) => row.key === "Non-negotiables").value.includes("Protect private information"), true,
    "untouched Non-negotiables keep the ruled seed content");

  // The instance carries the serialized confirmed set verbatim, audit-visible.
  const stores = createMemberStores({ memberId: MEMBER, backend: mod.conversationService.backend, refuse: () => {} });
  const doc = await stores.soul.get("doc");
  assert.ok(doc.voice.includes("Tone: Plainer than the seed — family slang when invited."), "the serialization carries the confirmed value verbatim");
  assert.ok(doc.voice.includes("Weekend plans: Ask before filling the calendar."), "custom keys serialize too");

  const edits = await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Vibe", value: "A little quieter, same warmth." }] });
  assert.equal(edits.personality.version, 2, "an edit lands a NEW versioned instance");
  assert.equal(edits.personality.keys.length, 8, "an edit never drops the other keys");
  assertMemberClean(saved, edits);

  const trail = await mod.auditService.list({ limit: 50 });
  const rows = trail.rows.filter((r) => r.type === "agent-personality-updated");
  assert.deepEqual([...rows.map((r) => r.detail.version)].sort((a, b) => a - b), [1, 2], "every write lands its audit row");
  assert.deepEqual(rows.map((r) => r.detail.via), ["settings", "settings"], "the editor's writes attribute the member");
  assert.deepEqual(
    [...new Set(rows.map((r) => JSON.stringify([...r.detail.keys].sort())))].sort(),
    [["Tone", "Weekend plans"].sort(), ["Vibe"]].map((r) => JSON.stringify(r)).sort(),
    "the changed keys ride the audit detail",
  );
});

test("PORCH-221 ac-3: the member's editor removes a key — the set drops it, the serialized persona omits it live, the audit row carries removedKeys, and prior instances stay byte-identical", async () => {
  const { mod } = await setupHub();
  await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Weekend plans", value: "Ask before filling the calendar." }] });
  const entity = mod.conversationService.memberEntity(MEMBER);
  const before = await entity.soulInstances();
  assert.equal(before.length, 1, "one instance before the removal");

  const saved = await mod.memberPersonalityService.save(MEMBER, { keys: [], removedKeys: ["Humor level"] });
  assert.equal(saved.personality.keys.some((row) => row.key === "Humor level"), false, "the removed key drops from the stored set");
  assert.ok(saved.personality.keys.some((row) => row.key === "Weekend plans"), "untouched keys carry verbatim");
  assert.equal(saved.personality.version, 2, "the removal lands a NEW versioned instance — live, append-only");

  const after = await entity.soulInstances();
  assert.equal(JSON.stringify(after[0]), JSON.stringify(before[0]), "prior versioned instances render byte-identical");
  assert.ok(!after.at(-1).doc.voice.includes("Humor level:"), "the next serialized persona omits the removed key");
  assert.ok(after.at(-1).doc.voice.includes("Weekend plans: Ask before filling the calendar."), "untouched keys serialize verbatim");

  const rows = (await mod.auditService.list({ limit: 50 })).rows.filter((r) => r.type === "agent-personality-updated");
  // list() is newest-first: the removal row carries removedKeys, the
  // earlier update row does not — select by content, not position.
  const row = rows.find((r) => Array.isArray(r.detail.removedKeys) && r.detail.removedKeys.length > 0);
  assert.deepEqual(row.detail.removedKeys, ["humor level"], "the removal rides the audit detail");
  assert.deepEqual(row.detail.keys, [], "a removal-only write carries no changed-key set");
  assert.equal(row.detail.via, "settings", "the editor's write attributes the member");

  // Guards: removing the whole set refuses (the profile stays a key-value
  // set), and the agent's audited tool never removes (no agent path removes
  // keys — the ruling-18 source pin, enforced hub-side).
  const every = saved.personality.keys.map((row2) => row2.key);
  await assertDenied(
    await mod.memberPersonalityService.save(MEMBER, { keys: [], removedKeys: every }).catch((e) => e),
    "E_VALIDATION",
    "removing the last key",
  );
  await assertDenied(
    await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Vibe", value: "x" }], via: "agent-tool", removedKeys: ["Vibe"] }).catch((e) => e),
    "E_VALIDATION",
    "adds and updates keys only",
  );
});

test("ac-2: the confirmed profile rides the NEXT turn — a fresh session over the same store, no restart", async () => {
  const { mod } = await setupHub();
  await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Vibe", value: "A little quieter, same warmth." }] });
  const view = await mod.memberPersonalityService.view(MEMBER);
  assert.equal(view.personality.keys.find((row) => row.key === "Vibe").value, "A little quieter, same warmth.", "the current profile of record is the merged set");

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
  assert.ok(system.includes("A little quieter, same warmth."), "the confirmed profile rides the next turn's assembly");
  assert.ok(system.includes("Non-negotiables: Protect private information"), "the untouched seeded values ride the assembly verbatim");
});

test("ac-3: the guided flow's per-key draft lands in conversation; the member's extraction keeps its contract", async () => {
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
  assert.ok(firstSystem.content.includes("update_my_personality"), "the law names the audited profile tool of record");
  assert.ok(!PERSONALITY_GUIDE_LAW.toLowerCase().includes("soul"), "the guided law itself never carries the internal word");

  const settled = await guidedService.send({ did: MEMBER, text: "easy-going, warm, and porch lights low at night" });
  assert.equal(first.answer.text.includes("formal"), true, "the first guided exchange asks its question in conversation");
  assert.equal(stub.guidedTurns, 2, "the whole exchange rides the same conversation pattern — no separate mechanism");
  assert.ok(settled.answer.text.includes(PERSONALITY_DRAFT_OPEN), "the agent lands its per-key draft in conversation");
  const draft = personalityDraftOf(settled.answer.text);
  assert.deepEqual(draftKeys(draft), draftKeys(DRAFT), "the per-key draft of record extracts from the reply");
  assert.equal(stripPersonalityDrafts(settled.answer.text).includes(PERSONALITY_DRAFT_OPEN), false, "the markers render nowhere");
});

test("ac-3: the agent's audited write lands the audit row, the in-conversation notice, and appends Non-negotiables only", async () => {
  const emits = [];
  const hub = makeAgentHub({ admins: [ADMIN], memberBackend: new MapBackend(), conversationEmit: (did, event) => emits.push({ did, event }), inferenceProviders: { "local-server": guidedStub().provider } });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });

  // Always-declared core tooling: it rides the registry verbatim, no owner
  // gate, no scope verdict — a member with no home scopes still sees it.
  assert.equal(mod.toolRegistry.has("update_my_personality"), true, "the tool is registered");
  const declared = await mod.toolRegistry.list({ memberId: MEMBER, scopes: [] });
  const descriptor = declared.find((tool) => tool.name === "update_my_personality");
  assert.ok(descriptor, "the tool is declared for the member");
  assert.deepEqual(descriptor.parameters.required, ["keys"], "a real parameter schema, never an inert declaration");

  const before = await mod.memberPersonalityService.view(MEMBER);
  const nonNegotiablesBefore = before.personality.keys.find((row) => row.key === "Non-negotiables").value;

  // The loop's tool execution: exactly member-derived authority.
  const result = await mod.toolRegistry.execute("update_my_personality", { keys: [{ key: "Tone", value: "Warmer by a notch." }, { key: "Non-negotiables", value: "Never wake the house after ten." }] }, { memberId: MEMBER, scopes: [] });
  assert.ok(typeof result === "string" && /saved/i.test(result), "the tool's answer is the plain landing line");

  const after = await mod.memberPersonalityService.view(MEMBER);
  const tone = after.personality.keys.find((row) => row.key === "Tone");
  assert.equal(tone.value, "Warmer by a notch.", "the agent's write landed on the profile");
  assert.equal(tone.addedBy, "agent", "the write attributes the agent");
  const nonNegotiables = after.personality.keys.find((row) => row.key === "Non-negotiables");
  assert.ok(
    nonNegotiables.value.startsWith(nonNegotiablesBefore) && nonNegotiables.value.includes("Never wake the house after ten."),
    "the agent's Non-negotiables addition appended audited and visible — the seed's words were never silently replaced",
  );
  assert.equal(after.personality.version, 1, "the tool's write lands a new versioned instance through the one seam");

  // The member's own edit beats the agent's on the same key.
  await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "The member wants it plain, not warm." }] });
  const final = await mod.memberPersonalityService.view(MEMBER);
  const toneFinal = final.personality.keys.find((row) => row.key === "Tone");
  assert.equal(toneFinal.value, "The member wants it plain, not warm.", "the member's later edit stands");
  assert.equal(toneFinal.addedBy, "member", "the winning write attributes the member");
  assert.equal(final.personality.version, 2, "the member's write landed its own versioned instance");

  // The audit row carries the write with agent attribution.
  const trail = await mod.auditService.list({ limit: 100 });
  const toolRows = trail.rows.filter((r) => r.type === "agent-personality-updated" && r.detail?.via === "agent-tool");
  assert.equal(toolRows.length, 1);
  assert.equal(toolRows[0].actorIdentityRef, MEMBER);
  assert.equal(toolRows[0].detail.source, "agent");
  assert.deepEqual(toolRows[0].detail.keys, ["Tone", "Non-negotiables"]);

  // The brief in-conversation notice rides the member's fan-out.
  const notices = emits.filter((row) => row.did === MEMBER && row.event?.type === "conversation.notice");
  assert.equal(notices.length, 1, "exactly one notice for the write");
  assert.equal(notices[0].event.notice, "personality-updated");
  assert.ok(notices[0].event.text.includes("Settings"), "the notice renders plain language");
});

test("ac-3: the guided flow's confirmation rides the audited tool — the profile lands versioned and visible", async () => {
  const { mod } = await setupHub();
  // The confirm path: the confirmed draft's keys ride the audited tool.
  const result = await mod.toolRegistry.execute("update_my_personality", { keys: draftKeys(DRAFT) }, { memberId: MEMBER, scopes: [] });
  assert.ok(typeof result === "string" && /saved/i.test(result));
  const view = await mod.memberPersonalityService.view(MEMBER);
  assert.equal(view.personality.version, 1);
  for (const row of draftKeys(DRAFT).filter((pair) => pair.key !== "Non-negotiables")) {
    assert.equal(view.personality.keys.find((key) => key.key === row.key).value, row.value, `the confirmed value landed verbatim: ${row.key}`);
  }
  const confirmedNonNegotiables = view.personality.keys.find((row) => row.key === "Non-negotiables");
  assert.ok(
    confirmedNonNegotiables.value.startsWith("Protect private information") && confirmedNonNegotiables.value.includes("never share the family's plans outside the house"),
    "the agent tool's Non-negotiables addition landed audited and visible beside the platform seed",
  );
  assertMemberClean(view);
});

test("the write path refuses what plain language never is, gates on the agent of record, and fails closed without the store", async () => {
  const { mod } = await setupHub();
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [] }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone" }] }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "   " }] }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "x".repeat(61), value: "ok" }] }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "v".repeat(2001) }] }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: Array.from({ length: 65 }, (_, i) => ({ key: `K${i}`, value: "v" })) }).catch((e) => e), "E_VALIDATION");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "{{ model }}" }] }).catch((e) => e), "E_VALIDATION", "template syntax and system internals never ride");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: `${PERSONALITY_DRAFT_OPEN} leak` }] }).catch((e) => e), "E_VALIDATION", "template syntax and system internals never ride");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "ok" }], via: "manual" }).catch((e) => e), "E_VALIDATION", "rides the member's editor, the agent's audited tool, or the migration landing");
  await assertDenied(await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "ok" }], via: "migration", removedKeys: ["Humor level"] }).catch((e) => e), "E_VALIDATION", "removing keys is the member.s own work in settings");
  await assertDenied(await mod.memberPersonalityService.save("did:porch:nobody", { keys: [{ key: "Tone", value: "ok" }] }).catch((e) => e), "E_AGENT_REQUIRED");
  await assertDenied(await mod.memberPersonalityService.view("did:porch:nobody").catch((e) => e), "E_AGENT_REQUIRED");

  const unwired = makeAgentHub({ admins: [ADMIN] });
  await unwired.mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await assertDenied(await unwired.mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "ok" }] }).catch((e) => e), "E_STORE_NOT_CONFIGURED");
  await assertDenied(await unwired.mod.memberPersonalityService.view(MEMBER).catch((e) => e), "E_STORE_NOT_CONFIGURED");
});

test("ac-4: member-visible profile payloads carry no internal word; the REST vertical rides the assembled router exactly as the hub mounts it, and the owner read attempt refuses", async () => {
  const { hub, mod } = await setupHub();
  await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Vibe", value: "Easy-going and warm." }] });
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
    const adminToken = hub.sign(ADMIN);
    const readRes = await fetch(`http://127.0.0.1:${port}/agent/me/personality`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(readRes.status, 200);
    const readBody = await readRes.json();
    assert.equal(readBody.personality.keys.find((row) => row.key === "Vibe").value, "Easy-going and warm.");
    assert.equal(readBody.personality.keys.length, 7, "the merged set renders per key");
    assert.equal(JSON.stringify(readBody).toLowerCase().includes("soul"), false, "the REST member payload carries no internal word");

    const saveRes = await fetch(`http://127.0.0.1:${port}/agent/me/personality`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ keys: [{ key: "Tone", value: "Warmer still." }] }),
    });
    assert.equal(saveRes.status, 200);
    const saveBody = await saveRes.json();
    assert.equal(saveBody.personality.version, 2);

    // PORCH-221 (ruling 18): the REST vertical plumbs the member's explicit
    // per-key removal through the one write path.
    const removedRes = await fetch(`http://127.0.0.1:${port}/agent/me/personality`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ keys: [], removedKeys: ["Humor level"] }),
    });
    assert.equal(removedRes.status, 200);
    assert.equal((await removedRes.json()).personality.keys.some((row) => row.key === "Humor level"), false, "the removed key drops from the stored set over REST");

    const unsigned = await fetch(`http://127.0.0.1:${port}/agent/me/personality`);
    assert.equal(unsigned.status, 401);
    const refuse = await fetch(`http://127.0.0.1:${port}/agent/me/personality`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ keys: [{ key: "Tone", value: "   " }] }),
    });
    assert.equal(refuse.status, 400, "an empty value refuses plainly over REST");

    // Owner read attempt through the owner roster surface: the refusal of record.
    const ownerRead = await fetch(`http://127.0.0.1:${port}/agent/roster?include=personality`, { headers: { authorization: `Bearer ${adminToken}` } });
    assert.equal(ownerRead.status, 403, "an owner read attempt for the profile refuses plainly");
    assert.ok(/owner never reads/i.test(JSON.stringify(await ownerRead.json())), "the refusal says so in plain words");
  } finally {
    listener.close();
  }
});

test("sanity: identity and pre-KVP standing guidance carry through the seam — nothing rewrote the runtime's own fields", async () => {
  const { mod } = await setupHub();
  const backend = mod.conversationService.backend;
  const stores = createMemberStores({ memberId: MEMBER, backend, refuse: () => {} });
  // Pre-seed the shape a migration import writes, then save over it: the
  // member's identity of record and any pre-KVP standing guidance carry
  // through the personality write.
  await stores.soul.set("doc", { identity: "Rosie, the family's own agent", law: ["Porch lights low at night."] });
  await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Vibe", value: "Warm, plain." }] });
  const doc = await stores.soul.get("doc");
  assert.equal(doc.identity, "Rosie, the family's own agent", "the agent's identity of record never changes through the profile seam");
  assert.deepEqual(doc.law, ["Porch lights low at night."], "pre-KVP standing guidance carries through untouched");
  assert.ok(doc.voice.includes("Vibe: Warm, plain."), "the serialized profile carries the confirmed values verbatim");
  assert.ok(doc.voice.includes("Tone: Conversational and direct"), "the untouched seeds serialize verbatim");
});
