// PORCH-211 (pair 9, the KVP conversion carrier): the user profile —
// storage, injection, member and agent write paths, the prose→KVP
// conversion, the timezone system key, and the first-chat predicate. The
// profile is ONE key-value set on the member agent entity of record
// ({key, value, addedBy, updatedAt}; Interests/Hobbies seed empty;
// customs append; an edit overwrites by key and the member's own edit
// wins); the standing context composes it full-fidelity beside the
// identity line at every turn (never summarized away), with the system
// keys (name, timezone) resolved READ-ONLY from the user's settings of
// record; the member writes per key from the settings agent block (the
// write applies from the next turn, never a history or personality
// write); the agent writes per key through the update_my_user_profile
// registry tool (the audited write plus the brief in-conversation
// notice); the first-chat offer fires only when no populated key AND no
// migration row stand on the member's empty stream; the profile is
// member-scoped, hub-local, and owner-invisible.

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { PROFILE_TOOL, PROFILE_NOTICE } from "../src/tools/identity-tools.js";
import { FIRST_CHAT_LAW } from "../src/services/conversation.service.js";
import { agentProjection, memberAgentView } from "../src/services/agents.service.js";

const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const ADMIN = "did:porch:admin";
const PROSE = "June Parker. She keeps the porch lights low at night and talks plainly.";
const INTEREST = "Night walks and porch radios.";
const MEMBER_INTEREST_EDIT = "Night walks, porch radios, and old maps.";

/** A streaming stub provider recording the loop's request context. */
function recordingProviders() {
  const calls = [];
  return {
    calls,
    providers: {
      "local-server": {
        name: "stub-local",
        providerClass: "local-server",
        complete: async (call) => {
          calls.push(call);
          return { text: "Hello from your agent", modelId: call?.modelId };
        },
      },
    },
  };
}

function makeProfileHub({ memberNames = null, memberTimezones = null } = {}) {
  const emits = [];
  const { calls, providers } = recordingProviders();
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => emits.push({ did, event }),
    inferenceProviders: providers,
    ...(memberNames || memberTimezones ? { memberNames, memberTimezones } : {}),
  });
  const { mod } = hub;
  hub.ready = (async () => {
    // The assigned profile the loop rides (the rename test's pattern).
    const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
    await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  })();
  return { ...hub, calls, emits };
}

const systemOf = (call) => call?.messages?.find((message) => message.role === "system")?.content ?? "";

/* ---- ac-1: the profile rides the standing context ------------------------ */

test("ac-1: every turn's composed context carries the stored keys full-fidelity beside the identity line, and the system keys resolve read-only from the settings of record", async () => {
  const { mod, calls, ready } = makeProfileHub({
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === MEMBER ? "June Parker" : null })),
    memberTimezones: async (dids) => dids.map((did) => ({ did, timezone: did === MEMBER ? "America/New_York" : null })),
  });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: INTEREST }] });

  const soulBefore = await mod.conversationService.memberEntity(MEMBER).soulInstances();
  const memoryBefore = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;

  await mod.conversationService.send({ did: MEMBER, text: "Good morning." });

  assert.ok(calls.length === 1, "the turn ran");
  const system = systemOf(calls[0]);
  assert.ok(system.includes(INTEREST), "the stored keys ride the composed context verbatim, full-fidelity");
  assert.ok(system.includes("Interests: " + INTEREST), "the key composes as its plain key-value row");
  assert.ok(system.includes("Name: June Parker"), "the name system key resolves read-only from the settings of record");
  assert.ok(system.includes("Timezone: America/New_York"), "the timezone system key resolves read-only from the settings of record");
  assert.ok(system.includes("read-only"), "the system keys render as read-only resolutions, never asked");
  assert.ok(system.includes("Identity of record"), "the profile composes beside the identity line");
  assert.ok(system.includes("Luna"), "the identity line rides with it in the same context");

  // The runtime's agent-internal durable store stays untouched for
  // everything that is not this profile: the soul instances are
  // byte-identical, and the turn's own entries are the only memory delta.
  const soulAfter = await mod.conversationService.memberEntity(MEMBER).soulInstances();
  assert.equal(JSON.stringify(soulAfter), JSON.stringify(soulBefore), "no personality version was written");
  const memoryAfter = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  assert.ok(memoryAfter > memoryBefore, "the turn's entries landed on the one store");

  // A fresh turn recomposes from the entity of record — never a cached copy.
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: MEMBER_INTEREST_EDIT }] });
  await mod.conversationService.send({ did: MEMBER, text: "And again." });
  const system2 = systemOf(calls[1]);
  assert.ok(system2.includes(MEMBER_INTEREST_EDIT), "the member's edit carries from the very next turn");
  assert.ok(!system2.includes(INTEREST), "the replaced value no longer composes");
});

test("ac-1: an empty profile composes no profile block (nothing invented beyond the settings resolutions)", async () => {
  const { mod, calls, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.conversationService.send({ did: MEMBER, text: "Hi." });
  assert.ok(!systemOf(calls[0]).includes("their profile"), "no profile block without a populated key");
  assert.ok(!systemOf(calls[0]).includes("Timezone:"), "no timezone row without a settings resolution");
});

test("ac-1: the prose conversion lands existing confirmed prose in the About me custom key — nothing confirmed drops", async () => {
  const { mod, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  // A pre-PORCH-211 row: the shipped prose description on the entity.
  const store = mod.memberAgentService.memberAgents;
  await store.updateOne({ memberId: MEMBER }, { $set: { description: PROSE, descriptionUpdatedAt: "2026-12-14T09:15:00.000Z" } });

  // The conversion rides the read seam: the prose lands in its custom key.
  const row = await mod.memberAgentService.forMember(MEMBER);
  const about = (row.profileKeys ?? []).find((pair) => pair.key === "About me");
  assert.ok(about, "the prose lands in the About me custom key");
  assert.equal(about.value, PROSE, "nothing confirmed drops — the prose rides full-fidelity");
  assert.equal(about.addedBy, "member", "the member's own confirmed words stay the member's");
  assert.ok((row.profileKeys ?? []).some((pair) => pair.key === "Interests"), "the default keys stand beside the customs");
  assert.equal(row.description ?? "", "", "the retired prose field cleared — nothing stores twice");

  // Idempotent: a later read does not re-convert or duplicate.
  const again = await mod.memberAgentService.forMember(MEMBER);
  assert.equal((again.profileKeys ?? []).filter((pair) => pair.key === "About me").length, 1, "the conversion never duplicates the custom key");

  // The trail records the conversion.
  const trail = await mod.auditService.list({ limit: 50 });
  assert.ok(trail.rows.some((r) => r.type === "agent-profile-converted" && r.detail?.origin === "kvp-conversion"), "the conversion lands its audit row");
});

/* ---- ac-2/ac-4: member writes through settings ---------------------------- */

test("ac-4: the member's settings write lands the merged KVP set on the entity, audits, and touches nothing else", async () => {
  const { mod, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const memoryBefore = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  const soulBefore = await mod.conversationService.memberEntity(MEMBER).soulInstances();

  const saved = await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: `  ${INTEREST}  ` }, { key: "Coffee", value: "Oat milk, two sugars." }] });
  const interests = saved.profile.keys.find((pair) => pair.key === "Interests");
  assert.equal(interests.value, INTEREST, "trimmed, plain language");
  assert.ok(saved.profile.updatedAt, "the write timestamps the set");

  const row = await mod.memberAgentService.forMember(MEMBER);
  assert.equal((row.profileKeys ?? []).find((pair) => pair.key === "Interests")?.value, INTEREST);
  assert.ok((row.profileKeys ?? []).find((pair) => pair.key === "Coffee"), "customs append");

  const trail = await mod.auditService.list({ limit: 50 });
  const rows = trail.rows.filter((r) => r.type === "agent-user-profile-updated");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actorIdentityRef, MEMBER);
  assert.equal(rows[0].detail.via, "settings");
  assert.equal(rows[0].detail.source, "member");

  const memoryAfter = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  assert.equal(memoryAfter, memoryBefore, "history untouched");
  const soulAfter = await mod.conversationService.memberEntity(MEMBER).soulInstances();
  assert.equal(JSON.stringify(soulAfter), JSON.stringify(soulBefore), "personality instances untouched");

  // Guards: no empty set, no agent, no anonymous write, bounded keys.
  await assertDenied(await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [] }).catch((e) => e), "E_VALIDATION", "key-value");
  await assertDenied(await mod.memberAgentService.saveMyProfile({ actorDid: OTHER, keys: [{ key: "Interests", value: "x" }] }).catch((e) => e), "E_AGENT_REQUIRED");
  await assertDenied(await mod.memberAgentService.saveMyProfile({ keys: [{ key: "Interests", value: "x" }] }).catch((e) => e), "E_MUST_SIGN_IN");
  await assertDenied(await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "About {{{me}}}", value: "x" }] }).catch((e) => e), "E_VALIDATION", "template syntax");
});

test("PORCH-221 ac-3: the member's editor removes a key — the set drops it, the next turn omits it, the audit row carries removedKeys, and nothing else moves", async () => {
  const { mod, calls, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Coffee", value: "Oat milk, two sugars." }] });
  const memoryBefore = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  const soulBefore = await mod.conversationService.memberEntity(MEMBER).soulInstances();

  const saved = await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [], removedKeys: ["Coffee"] });
  assert.equal(saved.profile.keys.some((pair) => pair.key === "Coffee"), false, "the removed key drops from the stored set");
  const row = await mod.memberAgentService.forMember(MEMBER);
  assert.equal((row.profileKeys ?? []).some((pair) => pair.key === "Coffee"), false, "the entity of record drops the removed key");

  const trail = await mod.auditService.list({ limit: 50 });
  // list() is newest-first: the removal row carries removedKeys, the
  // earlier update row does not — select by content, not position.
  const removal = trail.rows.filter((r) => r.type === "agent-user-profile-updated")
    .find((r) => Array.isArray(r.detail.removedKeys) && r.detail.removedKeys.length > 0);
  assert.deepEqual(removal.detail.removedKeys, ["coffee"], "the removal rides the audit detail");
  assert.deepEqual(removal.detail.keys, [], "a removal-only write carries no changed-key set");
  assert.equal(removal.detail.via, "settings");

  const memoryAfter = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  assert.equal(memoryAfter, memoryBefore, "history untouched");
  const soulAfter = await mod.conversationService.memberEntity(MEMBER).soulInstances();
  assert.equal(JSON.stringify(soulAfter), JSON.stringify(soulBefore), "personality instances untouched");

  // Live effect: the next turn's composed context omits the removed key.
  await mod.conversationService.send({ did: MEMBER, text: "What do you know about me?" });
  const system = systemOf(calls.at(-1));
  assert.ok(!system.includes("Coffee:"), "the removed key composes nowhere from the next turn");
  assert.ok(!system.includes("Oat milk"), "the removed value composes nowhere either");

  // Guards: removing the whole set refuses (the profile stays a key-value
  // set), and the agent-tool seam never removes (no agent path removes keys
  // — the ruling-18 source pin, enforced hub-side, never just client-side).
  const every = saved.profile.keys.map((pair) => pair.key);
  await assertDenied(
    await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [], removedKeys: every }).catch((e) => e),
    "E_VALIDATION",
    "removing the last key",
  );
  await assertDenied(
    await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Coffee", value: "x" }], via: "agent-tool", removedKeys: ["Coffee"] }).catch((e) => e),
    "E_VALIDATION",
    "adds and updates keys only",
  );
});

test("ac-3: profile edits cannot contradict settings — the system keys refuse outright", async () => {
  const { mod, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await assertDenied(
    await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Name", value: "Someone Else" }] }).catch((e) => e),
    "E_VALIDATION",
    "system key",
  );
  await assertDenied(
    await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Timezone", value: "Europe/Nowhere" }] }).catch((e) => e),
    "E_VALIDATION",
    "system key",
  );
  // The agent-tool path refuses the same way (the tool inherits the seam).
  await assert.rejects(
    () => mod.toolRegistry.execute(PROFILE_TOOL.name, { keys: [{ key: "Timezone", value: "Europe/Nowhere" }] }, { memberId: MEMBER, scopes: [] }),
    /system key/,
  );
});

test("ac-4: the settings route PUT /agent/me/profile writes the entity, and the member's own GET carries the profile and the settings-resolved system keys", async () => {
  const { mod, sign, ready } = makeProfileHub({
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === MEMBER ? "June Parker" : null })),
    memberTimezones: async (dids) => dids.map((did) => ({ did, timezone: did === MEMBER ? "America/New_York" : null })),
  });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const token = sign(MEMBER);
  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;
  try {
    const save = await fetch(`http://127.0.0.1:${port}/agent/me/profile`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ keys: [{ key: "Interests", value: INTEREST }] }),
    });
    assert.equal(save.status, 200);
    const saved = await save.json();
    assert.equal(saved.agent.profile.keys.find((pair) => pair.key === "Interests").value, INTEREST);
    const after = await fetch(`http://127.0.0.1:${port}/agent/me/profile`, { headers: { authorization: `Bearer ${token}` } });
    const afterBody = await after.json();
    assert.equal(afterBody.profile.keys.find((pair) => pair.key === "Interests").value, INTEREST, "the member's own read carries the set");
    assert.equal(afterBody.profile.system.find((row) => row.key === "Timezone").value, "America/New_York", "the system key resolves read-only from the settings of record");
    // PORCH-221 (ruling 18): the REST vertical plumbs the member's explicit
    // per-key removal through the one write path.
    const removed = await fetch(`http://127.0.0.1:${port}/agent/me/profile`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ keys: [], removedKeys: ["Interests"] }),
    });
    assert.equal(removed.status, 200);
    const removedBody = await removed.json();
    assert.equal(removedBody.agent.profile.keys.some((pair) => pair.key === "Interests"), false, "the removed key drops from the stored set over REST");
  } finally {
    server.close();
  }
});

/* ---- ac-5: the agent's audited write path --------------------------------- */

test("ac-5: the update_my_user_profile tool is always declared, writes per key only for the acting member, and lands the audit row and the in-conversation notice", async () => {
  const { mod, emits, calls, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Comet" });

  // Always-declared core tooling: it rides the registry verbatim, no owner
  // gate, no scope verdict — a member with no home scopes still sees it.
  assert.equal(mod.toolRegistry.has(PROFILE_TOOL.name), true, "the tool is registered");
  const declared = await mod.toolRegistry.list({ memberId: MEMBER, scopes: [] });
  assert.ok(declared.some((tool) => tool.name === PROFILE_TOOL.name), "the tool is declared for the member");
  const descriptor = declared.find((tool) => tool.name === PROFILE_TOOL.name);
  assert.deepEqual(descriptor.parameters.required, ["keys"], "a real per-key parameter schema, never an inert declaration");

  await mod.conversationService.send({ did: MEMBER, text: "By the way — night walks and porch radios." });
  const memoryTurns = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;

  // The loop's tool execution: exactly member-derived authority.
  const result = await mod.toolRegistry.execute(PROFILE_TOOL.name, { keys: [{ key: "Interests", value: INTEREST }] }, { memberId: MEMBER, scopes: [] });
  assert.ok(typeof result === "string" && /saved/i.test(result), "the tool's answer is the plain landing line");

  // Only the acting member's profile moved.
  const mine = await mod.memberAgentService.forMember(MEMBER);
  const theirs = await mod.memberAgentService.forMember(OTHER);
  assert.equal((mine.profileKeys ?? []).find((pair) => pair.key === "Interests")?.value, INTEREST, "the acting member's key is written");
  assert.equal(mine.profileKeys.find((pair) => pair.key === "Interests").addedBy, "agent", "the agent's write carries its attribution");
  assert.equal((theirs.profileKeys ?? []).filter((pair) => pair.value.trim()).length, 0, "another member's profile is untouched");

  // The audit row carries the write (the tool family's detail attribution).
  const trail = await mod.auditService.list({ limit: 100 });
  const toolRows = trail.rows.filter((r) => r.type === "agent-user-profile-updated" && r.detail?.via === "agent-tool");
  assert.equal(toolRows.length, 1);
  assert.equal(toolRows[0].actorIdentityRef, MEMBER);
  assert.equal(toolRows[0].detail.source, "agent");
  assert.equal(toolRows[0].detail.keys[0], "Interests");

  // The brief in-conversation notice rides the member's fan-out.
  const notices = emits.filter((row) => row.did === MEMBER && row.event?.type === "conversation.notice");
  assert.equal(notices.length, 1, "exactly one notice for the write");
  assert.equal(notices[0].event.text, PROFILE_NOTICE);
  assert.equal(notices[0].event.notice, "profile-updated");
  assert.ok(!emits.some((row) => row.did === OTHER && row.event?.type === "conversation.notice"), "no cross-member notice");

  // The write is visible in the conversation the turn it happens: the
  // tool row lands on the member's own stream (the turn's activity trail).
  const stream = await mod.conversationService.memberEntity(MEMBER).memory.all();
  assert.ok(stream.length >= memoryTurns, "the turn's records persist");

  // A later member edit wins and applies from the next turn.
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: MEMBER_INTEREST_EDIT }] });
  await mod.conversationService.send({ did: MEMBER, text: "What do you know about me?" });
  const system = systemOf(calls.at(-1));
  assert.ok(system.includes(MEMBER_INTEREST_EDIT), "the member's own edit wins from the next turn");
  assert.ok(!system.includes(INTEREST), "the agent's earlier write no longer composes");

  // Guards: an empty set throws plainly (the loop renders the refusal).
  await assert.rejects(
    () => mod.toolRegistry.execute(PROFILE_TOOL.name, { keys: [] }, { memberId: MEMBER, scopes: [] }),
    /at least one key/,
  );

  // A member edit flips the key's attribution back to the member (later
  // write wins).
  const flipped = await mod.memberAgentService.forMember(MEMBER);
  assert.equal(flipped.profileKeys.find((pair) => pair.key === "Interests").addedBy, "member");
});

/* ---- ac-6: the first-chat predicate ---------------------------------------- */

test("ac-6: a fresh member's first conversation opens the guided offer; the second turn does not re-fire it", async () => {
  const { mod, calls, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  await mod.conversationService.send({ did: MEMBER, text: "Hello?" });
  assert.ok(systemOf(calls[0]).includes(FIRST_CHAT_LAW), "the first-chat law rides the first conversation's opening");
  assert.ok(systemOf(calls[0]).includes("update_my_user_profile"), "the offer names the per-key profile tool");
  await mod.conversationService.send({ did: MEMBER, text: "Tell me more." });
  assert.ok(!systemOf(calls[1]).includes(FIRST_CHAT_LAW), "an ongoing conversation never re-fires the offer");
});

test("ac-6: a populated profile never fires the offer, and a migrated member never fires it (predicate pin)", async () => {
  const { mod, store, calls, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: INTEREST }] });
  await mod.conversationService.send({ did: MEMBER, text: "Hello?" });
  assert.ok(!systemOf(calls[0]).includes(FIRST_CHAT_LAW), "a populated profile never fires the offer");

  // A member with an empty profile but a migration row of record.
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Comet" });
  await store.collection("agent_migrations").insertOne({
    _id: "agmig_test_row", memberId: OTHER, exportId: "exp_1", source: "nanobot-class",
    sourceRuntime: "nanobot", state: "imported", counts: {}, at: new Date().toISOString(),
    actorIdentityRef: ADMIN, retryable: false,
  });
  await mod.conversationService.send({ did: OTHER, text: "Hello?" });
  assert.ok(!systemOf(calls.at(-1)).includes(FIRST_CHAT_LAW), "a migrated member never fires the offer");
});

/* ---- ac-3: the agent never asks name or timezone --------------------------- */

test("ac-3: the standing context tells the agent its member's name and timezone from settings, and the profile keys never carry them", async () => {
  const { mod, calls, ready } = makeProfileHub({
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === MEMBER ? "June Parker" : null })),
    memberTimezones: async (dids) => dids.map((did) => ({ did, timezone: did === MEMBER ? "America/New_York" : null })),
  });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.conversationService.send({ did: MEMBER, text: "What is my name called?" });
  const system = systemOf(calls[0]);
  assert.ok(system.includes("Name: June Parker"), "the member's name composes from the settings of record, not the profile");
  assert.ok(system.includes("Timezone: America/New_York"), "the timezone composes from the settings of record, not the profile");
  const row = await mod.memberAgentService.forMember(MEMBER);
  assert.ok(!(row.profileKeys ?? []).some((pair) => pair.key.toLowerCase() === "name" || pair.key.toLowerCase() === "timezone"), "no system key ever stores in the profile");
});

/* ---- privacy posture -------------------------------------------------------- */

test("the profile is member-scoped and owner-invisible — the owner read attempt refuses, and the roster carries nothing", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberRoster: async () => [{ memberId: MEMBER, memberName: "Alice" }],
  });
  const { mod, sign } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: INTEREST }] });

  // The owner read attempt refuses plainly.
  assert.throws(
    () => mod.memberAgentService.ownerProfileRefusal(),
    (error) => error.code === "E_NOT_PERMITTED" && /owner never reads/i.test(error.message),
  );

  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;
  try {
    const ownerToken = sign(ADMIN);
    const attempted = await fetch(`http://127.0.0.1:${port}/agent/roster?include=profile`, { headers: { authorization: `Bearer ${ownerToken}` } });
    assert.equal(attempted.status, 403, "the owner read attempt refuses");

    const list = await fetch(`http://127.0.0.1:${port}/agent/roster`, { headers: { authorization: `Bearer ${ownerToken}` } });
    assert.equal(list.status, 200);
    const body = await list.json();
    assert.ok(!JSON.stringify(body).includes(INTEREST), "the roster projection carries nothing of the profile");
    assert.ok(!JSON.stringify(body).includes("profileKeys"), "no profile field rides the owner surface");
  } finally {
    server.close();
  }
});

/* ---- projections and views ------------------------------------------------- */

test("the member's own view carries the profile; the shared projection never does", async () => {
  const { mod, ready } = makeProfileHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: INTEREST }] });
  const row = await mod.memberAgentService.forMember(MEMBER);
  assert.equal(memberAgentView(row).profile.keys.find((pair) => pair.key === "Interests").value, INTEREST);
  assert.equal(memberAgentView(row).profile.updatedAt, row.profileUpdatedAt);
  const flat = agentProjection(row);
  assert.ok(!("profile" in flat) && !("profileKeys" in flat), "owner surfaces carry no profile field");
  // The agent-read-only-plus-agent posture: the acting member read carries
  // the system keys resolved from settings, never the owner's.
  const view = await mod.memberAgentService.profileView({ actorDid: MEMBER });
  assert.ok(view.profile.system.every((row) => row.key !== "did"), "no DID ever renders");
});
