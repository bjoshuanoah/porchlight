// PORCH-219 (pair 8 backfill): the lazy conversion of record — any profile
// read or write resolving an agent whose entity carries no personality KVP
// array converts in that same write: the seven Lux persona defaults seed
// verbatim from the seed of record, the carried prose persona is preserved
// verbatim as the custom key (the pair-9 never-dropped law), one audit row
// records the conversion, and the assembled set serializes through the ONE
// versioned-instance seam — live from the next turn, nothing restarts.
// Post-conversion agents are no-ops; nobody else's machinery moves.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { MapBackend, createMemberStores } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { DEFAULT_PROFILE_KEYS } from "../src/services/personality-defaults.js";
import { serializeProfileKeys } from "../src/services/personality.service.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";

const CARRIED_PROSE = [
  "I am warm and a little wry, the family's own Rosie.",
  "I answer first and keep detail where it is useful.",
].join("\n");

/** A stub provider that records the turns so the composed context is readable. */
function recordingStub() {
  const calls = [];
  return {
    calls,
    provider: {
      name: "stub-local",
      providerClass: "local-server",
      complete: async (call) => {
        calls.push(call);
        return { text: "Noted.", modelId: call?.modelId };
      },
    },
  };
}

/** The member-visible sweep: never the runtime's internal word of record. */
function assertMemberClean(...payloads) {
  const text = payloads.map((payload) => JSON.stringify(payload ?? null)).join("\n");
  assert.equal(text.toLowerCase().includes("soul"), false, "member-visible data carried the internal word");
}

/** A hub with a PRE-conversion agent: carried prose persona instance, no KVP array on the entity. */
async function setupBackfillHub() {
  const stub = recordingStub();
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    inferenceProviders: { "local-server": stub.provider, "native-mlx": { name: "stub-local", providerClass: "local-server", complete: async () => ({ text: "answered" }) } },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  // The pre-PORCH-210 shape: the live injection document carries the prose
  // persona (PORCH-174's free-prose editor wrote it), and the entity carries
  // NO personality KVP array — the shipped no-backfill line left it absent.
  const stores = createMemberStores({ memberId: MEMBER, backend: mod.conversationService.backend, refuse: () => {} });
  await stores.soul.set("doc", { identity: "Rosie, the family's own agent", voice: CARRIED_PROSE, law: ["Porch lights low at night."] });
  await mod.memberAgentService.memberAgents.updateOne({ memberId: MEMBER }, { $set: { personalityKeys: undefined } });
  const row = await mod.memberAgentService.forMember(MEMBER);
  assert.equal(Array.isArray(row.personalityKeys), false, "the fixture stands — the KVP array is absent");
  return { hub, mod, stores, stub };
}

test("ac-1: a profile read of a pre-conversion agent seeds the seven Lux defaults verbatim and preserves the carried prose verbatim as the custom key", async () => {
  const { mod } = await setupBackfillHub();

  const view = await mod.memberPersonalityService.view(MEMBER);
  const keys = view.personality.keys;

  // The seven defaults seed verbatim from the seed of record.
  const defaults = keys.slice(0, 7);
  assert.deepEqual(
    defaults.map(({ key, value, addedBy }) => ({ key, value, addedBy })),
    DEFAULT_PROFILE_KEYS.map(({ key, value, addedBy }) => ({ key, value, addedBy })),
    "the seven Lux persona defaults seed verbatim",
  );
  assert.ok(defaults.every((row) => typeof row.updatedAt === "string" && row.updatedAt), "every seeded pair carries updatedAt");

  // The carried prose persona rides the custom key, verbatim, never dropped.
  const custom = keys.find((row) => row.key === "Personality notes");
  assert.ok(custom, "the carried persona lands as the custom key");
  assert.equal(custom.value, CARRIED_PROSE, "the carried persona is preserved verbatim — nothing confirmed drops");
  assert.equal(custom.addedBy, "member", "the carried prose is the member's confirmed words");

  // One conversion write, one audit row recording it.
  const trail = await mod.auditService.list({ limit: 50 });
  const rows = trail.rows.filter((r) => r.type === "agent-personality-converted");
  assert.equal(rows.length, 1, "the conversion lands exactly one audit row");
  assert.equal(rows[0].detail?.origin, "kvp-conversion", "the row carries the conversion origin");
  assert.equal(rows[0].actorIdentityRef, MEMBER, "the row attributes the member profile");
  assert.deepEqual(rows[0].detail?.keys, keys.map((row) => row.key), "the assembled set's keys ride the row");
  assertMemberClean(view, rows);

  // Idempotent: a second read converts nothing.
  const again = await mod.memberPersonalityService.view(MEMBER);
  assert.deepEqual(again.personality.keys, keys, "the second read rerenders the stored set unchanged");
  assert.equal(again.personality.version, view.personality.version, "the second read writes nothing — no new instance");
  const trail2 = await mod.auditService.list({ limit: 50 });
  assert.equal(
    trail2.rows.filter((r) => r.type === "agent-personality-converted").length,
    1,
    "a second read converts nothing",
  );
});

test("ac-2: the converted set serializes through the one seam — identity and carried standing guidance untouched, one new instance, live from the next turn", async () => {
  const { mod, stub } = await setupBackfillHub();
  const entity = mod.conversationService.memberEntity(MEMBER);
  const before = await entity.soulInstances();
  assert.equal(before.length, 0, "the fixture carries its persona on the bare document");

  const view = await mod.memberPersonalityService.view(MEMBER);

  // The assembled set lands ONE new versioned instance through the seam.
  const after = await entity.soulInstances();
  assert.equal(after.length, before.length + 1, "the conversion lands exactly one new instance");
  assert.equal(view.personality.version, after.length, "the read of record reports the landed instance");
  const doc = after.at(-1).doc;
  assert.equal(doc.voice, serializeProfileKeys(view.personality.keys), "the instance serializes the assembled set verbatim");
  assert.equal(doc.identity, "Rosie, the family's own agent", "the agent's identity of record carries untouched");
  assert.deepEqual(doc.law, ["Porch lights low at night."], "carried standing guidance carries untouched");

  // Live from the next turn: the composed context now carries the assembled
  // persona — the carried prose's words still express, beside the defaults.
  await mod.conversationService.send({ did: MEMBER, text: "Good morning." });
  const system = stub.calls.at(-1)?.messages.find((m) => m.role === "system")?.content ?? "";
  assert.ok(system.includes(CARRIED_PROSE), "the next turn carries the carried persona's words");
  assert.ok(system.includes(`Vibe: ${DEFAULT_PROFILE_KEYS.find((r) => r.key === "Vibe").value}`), "the seeded defaults ride the same composition");
  assert.equal((await entity.soulInstances()).length, 1, "a conversation turn lands no new instance — the conversion did the writing");
});

test("ac-2: a profile write on a pre-conversion agent converts inside that single write — seeds plus the member's edit land one instance, both rows audited", async () => {
  const { mod } = await setupBackfillHub();
  const entity = mod.conversationService.memberEntity(MEMBER);

  const saved = await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "Warmer than the seed." }] });
  const keys = saved.personality.keys;
  assert.equal(keys.length, 8, "the edit merged onto the conversion's seeded set");
  assert.equal(keys.find((row) => row.key === "Tone").value, "Warmer than the seed.", "the member's edit wins over the seed");
  assert.equal(keys.find((row) => row.key === "Vibe").value, DEFAULT_PROFILE_KEYS.find((row) => row.key === "Vibe").value, "untouched seeds carry verbatim");
  assert.ok(keys.some((row) => row.key === "Personality notes"), "the carried persona still rides the write path's conversion");

  assert.equal((await entity.soulInstances()).length, 1, "the conversion and the edit land ONE instance — the conversion write is this write");
  const doc = (await entity.soulInstances()).at(-1).doc;
  assert.ok(doc.voice.includes("Tone: Warmer than the seed."), "the landed instance carries the member's edit");
  assert.ok(doc.voice.includes(`Vibe: ${DEFAULT_PROFILE_KEYS.find((row) => row.key === "Vibe").value}`), "the landed instance carries the seeds");

  const trail = await mod.auditService.list({ limit: 50 });
  const converted = trail.rows.filter((r) => r.type === "agent-personality-converted");
  const updated = trail.rows.filter((r) => r.type === "agent-personality-updated");
  assert.equal(converted.length, 1, "the conversion lands its row on the write path too");
  assert.equal(converted[0].detail?.version, 1, "the conversion row anchors the landed instance");
  assert.equal(updated.length, 1, "the member's edit lands its own row");
  assert.deepEqual(updated[0].detail?.keys, ["Tone"], "the edit's changed keys ride its row");
});

test("ac-3: the next turn's injection document carries the carried prose verbatim with its identity line byte-identical", async () => {
  const { mod, stores } = await setupBackfillHub();
  const identityBefore = (await stores.soul.get("doc")).identity;

  await mod.memberPersonalityService.view(MEMBER);

  const docAfter = await stores.soul.get("doc");
  assert.equal(docAfter.voice.includes(CARRIED_PROSE), true, "the live injection document carries the carried prose verbatim");
  assert.equal(docAfter.identity, identityBefore, "the identity line is byte-identical");
});

test("ac-4: post-conversion agents are no-ops — created-with-seeds and converted-once entities never reseed on repeated reads", async () => {
  const { mod } = await setupBackfillHub();
  const OTHER = "did:porch:bob";
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Comet" });

  // Created through the PORCH-210 seed: the stored set is the only surface of record.
  const seededCount = (await mod.auditService.list({ limit: 50 })).rows.length;
  const first = await mod.memberPersonalityService.view(OTHER);
  for (let i = 0; i < 3; i += 1) {
    const view = await mod.memberPersonalityService.view(OTHER);
    assert.deepEqual(view.personality.keys, first.personality.keys, "repeated reads render the stored set unchanged");
    assert.equal(view.personality.version, 0, "no instance ever lands on a seeded agent's read");
  }
  const afterCount = (await mod.auditService.list({ limit: 50 })).rows.length;
  assert.equal(afterCount, seededCount, "nothing writes — no conversion rows, no reseed");

  // A previously converted agent: the same no-op.
  await mod.memberPersonalityService.view(MEMBER);
  const onceCount = (await mod.auditService.list({ limit: 50 })).rows.filter((r) => r.type === "agent-personality-converted").length;
  const converted = await mod.memberPersonalityService.view(MEMBER);
  const viewedAgain = await mod.memberPersonalityService.view(MEMBER);
  assert.deepEqual(viewedAgain.personality.keys, converted.personality.keys, "the converted set renders unchanged");
  const endCount = (await mod.auditService.list({ limit: 50 })).rows.filter((r) => r.type === "agent-personality-converted").length;
  assert.equal(endCount, onceCount, "a converted agent never converts again");
});

test("ac-5: boundaries hold — only the KVP array and the new instance write; the entity's other fields, the member's own profile, and the memory store stay byte-identical; the owner read still refuses; member payloads stay clean", async () => {
  const { hub, mod } = await setupBackfillHub();

  const row = await mod.memberAgentService.forMember(MEMBER);
  const beforeRow = { ...row };
  delete beforeRow.personalityKeys;
  delete beforeRow.personalityKeysUpdatedAt;
  delete beforeRow.updatedAt;
  const memoryBefore = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;

  await mod.memberPersonalityService.view(MEMBER);

  const rowAfter = await mod.memberAgentService.forMember(MEMBER);
  const afterRow = { ...rowAfter };
  delete afterRow.personalityKeys;
  delete afterRow.personalityKeysUpdatedAt;
  delete afterRow.updatedAt;
  assert.equal(JSON.stringify(afterRow), JSON.stringify(beforeRow), "nothing outside the KVP array moved on the entity — name, identity fields, and the member's own profile keys byte-identical");
  const memoryAfter = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  assert.equal(memoryAfter, memoryBefore, "the member's memory store carried untouched");

  const read = JSON.stringify(await mod.memberPersonalityService.view(MEMBER));
  assert.equal(read.toLowerCase().includes("soul"), false, "the member payload carries no internal word");

  // Owner read attempt through the owner roster surface: the refusal of record stands.
  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  try {
    const port = listener.address().port;
    const adminToken = hub.sign(ADMIN);
    const ownerRead = await fetch(`http://127.0.0.1:${port}/agent/roster?include=personality`, { headers: { authorization: `Bearer ${adminToken}` } });
    assert.equal(ownerRead.status, 403, "an owner read attempt for the profile refuses plainly");
    const memberToken = hub.sign(MEMBER);
    const rest = await fetch(`http://127.0.0.1:${port}/agent/me/personality`, { headers: { authorization: `Bearer ${memberToken}` } });
    assert.equal(rest.status, 200, "the converted set opens in the per-key editor");
    const body = await rest.json();
    assert.equal(body.personality.keys.find((r) => r.key === "Personality notes").value, CARRIED_PROSE, "the carried persona renders verbatim in the editor");
    assert.equal(body.personality.keys.filter((r) => r.key === "Personality notes").length, 1, "the second open never duplicates the custom key");
    assert.equal(JSON.stringify(body).toLowerCase().includes("soul"), false, "the REST member payload carries no internal word");
  } finally {
    listener.close();
  }
});
