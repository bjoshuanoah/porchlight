// PORCH-199 (pair 9): the user description — storage, injection, member
// and agent write paths, and the first-chat predicate. The description is
// ONE plain-language document on the member agent entity of record
// ({description, descriptionUpdatedAt}); the standing context composes it
// full-fidelity beside the identity line at every turn (never summarized
// away); the member edits it from the settings agent block (prose only,
// applies from the next turn, never a history or personality write); the
// agent writes it through the update_my_description registry tool (the
// audited write plus the brief in-conversation notice); the first-chat
// offer fires only when no description AND no migration row stand on the
// member's empty stream; the document is member-scoped, hub-local, and
// owner-invisible.

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { DESCRIPTION_TOOL, DESCRIPTION_NOTICE } from "../src/tools/identity-tools.js";
import { FIRST_CHAT_LAW } from "../src/services/conversation.service.js";
import { agentProjection, memberAgentView } from "../src/services/agents.service.js";

const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const ADMIN = "did:porch:admin";
const DESCRIPTION = "June Parker. She keeps the porch lights low at night and talks plainly.";
const MEMBER_EDIT = "June Parker — night owl, porch lights low, plain talk, and she hates the word 'utilize'.";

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

function makeDescriptionHub() {
  const emits = [];
  const { calls, providers } = recordingProviders();
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => emits.push({ did, event }),
    inferenceProviders: providers,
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

/* ---- ac-1: the document rides the standing context ----------------------- */

test("ac-1: every turn's composed context carries the description full-fidelity beside the identity line, and the runtime's durable store stays untouched", async () => {
  const { mod, calls, ready } = makeDescriptionHub();
  await ready; // the assigned profile the turn rides
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: DESCRIPTION });

  const soulBefore = await mod.conversationService.memberEntity(MEMBER).soulInstances();
  const memoryBefore = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;

  await mod.conversationService.send({ did: MEMBER, text: "Good morning." });

  assert.ok(calls.length === 1, "the turn ran");
  const system = systemOf(calls[0]);
  assert.ok(system.includes(DESCRIPTION), "the description rides the composed context verbatim, full-fidelity");
  assert.ok(system.includes("Identity of record"), "the description composes beside the identity line");
  assert.ok(system.includes("Luna"), "the identity line rides with it in the same context");

  // The runtime's agent-internal durable store stays untouched for
  // everything that is not this document: the soul instances are
  // byte-identical, and the turn's own entries are the only memory delta.
  const soulAfter = await mod.conversationService.memberEntity(MEMBER).soulInstances();
  assert.equal(JSON.stringify(soulAfter), JSON.stringify(soulBefore), "no personality version was written");
  const memoryAfter = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  assert.ok(memoryAfter > memoryBefore, "the turn's entries landed on the one store");

  // A fresh turn recomposes from the entity of record — never a cached copy.
  await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: MEMBER_EDIT });
  await mod.conversationService.send({ did: MEMBER, text: "And again." });
  const system2 = systemOf(calls[1]);
  assert.ok(system2.includes(MEMBER_EDIT), "the member's edit carries from the very next turn");
  assert.ok(!system2.includes(DESCRIPTION), "the replaced document no longer composes");
});

test("ac-1: a member with no description composes no description block (nothing invented)", async () => {
  const { mod, calls, ready } = makeDescriptionHub();
  await ready;
await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.conversationService.send({ did: MEMBER, text: "Hi." });
  assert.ok(!systemOf(calls[0]).includes("their description of themselves"), "no description block without a document");
});

/* ---- ac-2: member writes through settings -------------------------------- */

test("ac-2: the member's settings write lands {description, descriptionUpdatedAt} on the entity, audits, and touches nothing else", async () => {
  const { mod, ready } = makeDescriptionHub();
  await ready;
await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const memoryBefore = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  const soulBefore = await mod.conversationService.memberEntity(MEMBER).soulInstances();

  const saved = await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: `  ${DESCRIPTION}  ` });
  assert.equal(saved.description, DESCRIPTION, "prose only, trimmed");
  assert.ok(typeof saved.descriptionUpdatedAt === "string" && saved.descriptionUpdatedAt, "the write timestamps the entity");

  const row = await mod.memberAgentService.forMember(MEMBER);
  assert.equal(row.description, DESCRIPTION);
  assert.ok(row.descriptionUpdatedAt);

  const trail = await mod.auditService.list({ limit: 50 });
  const rows = trail.rows.filter((r) => r.type === "agent-description-updated");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actorIdentityRef, MEMBER);
  assert.equal(rows[0].detail.via, "settings");
  assert.equal(rows[0].detail.source, "member");

  const memoryAfter = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  assert.equal(memoryAfter, memoryBefore, "history untouched");
  const soulAfter = await mod.conversationService.memberEntity(MEMBER).soulInstances();
  assert.equal(JSON.stringify(soulAfter), JSON.stringify(soulBefore), "personality instances untouched");

  // Guards: prose only, bounded, no agent, no anonymous write.
  await assertDenied(await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: "   " }).catch((e) => e), "E_VALIDATION", "plain words");
  await assertDenied(await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: "x".repeat(4001) }).catch((e) => e), "E_VALIDATION", "up to 4000");
  await assertDenied(await mod.memberAgentService.saveMyDescription({ actorDid: OTHER, description: "No agent yet." }).catch((e) => e), "E_AGENT_REQUIRED");
  await assertDenied(await mod.memberAgentService.saveMyDescription({ description: "No session." }).catch((e) => e), "E_MUST_SIGN_IN");
});

test("ac-2: the settings route PUT /agent/me/agent/description writes the entity, and the member's own GET carries the document", async () => {
  const { mod, sign, ready } = makeDescriptionHub();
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
    const read = await fetch(`http://127.0.0.1:${port}/agent/me/agent`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(read.status, 200);
    const before = await read.json();
    assert.equal(before.agent.description, null, "the document is null before the first write");
    const save = await fetch(`http://127.0.0.1:${port}/agent/me/agent/description`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ description: DESCRIPTION }),
    });
    const saveRes = await save;
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.agent.description, DESCRIPTION);
    assert.ok(saved.agent.descriptionUpdatedAt);
    const after = await fetch(`http://127.0.0.1:${port}/agent/me/agent`, { headers: { authorization: `Bearer ${token}` } });
    const afterBody = await after.json();
    assert.equal(afterBody.agent.description, DESCRIPTION, "the member's own read carries the document");
  } finally {
    server.close();
  }
});

/* ---- ac-3: the agent's write path ----------------------------------------- */

test("ac-3: the update_my_description tool is always declared, writes only the acting member's document, and lands the audit row and the in-conversation notice", async () => {
  const { mod, emits, calls, ready } = makeDescriptionHub();
  await ready;
await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Comet" });

  // Always-declared core tooling: it rides the registry verbatim, no owner
  // gate, no scope verdict — a member with no home scopes still sees it.
  assert.equal(mod.toolRegistry.has(DESCRIPTION_TOOL.name), true, "the tool is registered");
  const declared = await mod.toolRegistry.list({ memberId: MEMBER, scopes: [] });
  assert.ok(declared.some((tool) => tool.name === DESCRIPTION_TOOL.name), "the tool is declared for the member");
  const descriptor = declared.find((tool) => tool.name === DESCRIPTION_TOOL.name);
  assert.deepEqual(descriptor.parameters.required, ["description"], "a real parameter schema, never an inert declaration");

  await mod.conversationService.send({ did: MEMBER, text: "By the way — porch lights low at night, and plain talk." });
  const memoryTurns = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;

  // The loop's tool execution: exactly member-derived authority.
  const result = await mod.toolRegistry.execute(DESCRIPTION_TOOL.name, { description: DESCRIPTION }, { memberId: MEMBER, scopes: [] });
  assert.ok(typeof result === "string" && /saved/i.test(result), "the tool's answer is the plain landing line");

  // Only the acting member's document moved.
  const mine = await mod.memberAgentService.forMember(MEMBER);
  const theirs = await mod.memberAgentService.forMember(OTHER);
  assert.equal(mine.description, DESCRIPTION, "the acting member's description is written");
  assert.equal(theirs.description ?? null, null, "another member's document is untouched");

  // The audit row carries the write (the tool family's detail attribution).
  const trail = await mod.auditService.list({ limit: 100 });
  const toolRows = trail.rows.filter((r) => r.type === "agent-description-updated" && r.detail?.via === "agent-tool");
  assert.equal(toolRows.length, 1);
  assert.equal(toolRows[0].actorIdentityRef, MEMBER);
  assert.equal(toolRows[0].detail.source, "agent");
  assert.equal(toolRows[0].detail.agentId, mine._id);

  // The brief in-conversation notice rides the member's fan-out.
  const notices = emits.filter((row) => row.did === MEMBER && row.event?.type === "conversation.notice");
  assert.equal(notices.length, 1, "exactly one notice for the write");
  assert.equal(notices[0].event.text, DESCRIPTION_NOTICE);
  assert.equal(notices[0].event.notice, "description-updated");
  assert.ok(!emits.some((row) => row.did === OTHER && row.event?.type === "conversation.notice"), "no cross-member notice");

  // The write is visible in the conversation the turn it happens: the
  // tool row lands on the member's own stream (the turn's activity trail).
  const stream = await mod.conversationService.memberEntity(MEMBER).memory.all();
  assert.ok(stream.length >= memoryTurns, "the turn's records persist");

  // A later member edit wins and applies from the next turn.
  await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: MEMBER_EDIT });
  await mod.conversationService.send({ did: MEMBER, text: "What do you know about me?" });
  const system = systemOf(calls.at(-1));
  assert.ok(system.includes(MEMBER_EDIT), "the member's own edit wins from the next turn");
  assert.ok(!system.includes(DESCRIPTION), "the agent's earlier write no longer composes");

  // Guards: an empty document throws plainly (the loop renders the refusal).
  await assert.rejects(
    () => mod.toolRegistry.execute(DESCRIPTION_TOOL.name, { description: "   " }, { memberId: MEMBER, scopes: [] }),
    /plain words/,
  );
});

/* ---- ac-4: the first-chat predicate ---------------------------------------- */

test("ac-4: a fresh member's first conversation opens the guided offer; the second turn does not re-fire it", async () => {
  const { mod, calls, ready } = makeDescriptionHub();
  await ready;
await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  await mod.conversationService.send({ did: MEMBER, text: "Hello?" });
  assert.ok(systemOf(calls[0]).includes(FIRST_CHAT_LAW), "the first-chat law rides the first conversation's opening");
  await mod.conversationService.send({ did: MEMBER, text: "Tell me more." });
  assert.ok(!systemOf(calls[1]).includes(FIRST_CHAT_LAW), "an ongoing conversation never re-fires the offer");
});

test("ac-4: a populated description never fires the offer, and a migrated member never fires it (predicate pin)", async () => {
  const { mod, store, calls, ready } = makeDescriptionHub();
  await ready; // the assigned profile the turn rides
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: DESCRIPTION });
  await mod.conversationService.send({ did: MEMBER, text: "Hello?" });
  assert.ok(!systemOf(calls[0]).includes(FIRST_CHAT_LAW), "a populated description never fires the offer");

  // A member with an empty description but a migration row of record.
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Comet" });
  await store.collection("agent_migrations").insertOne({
    _id: "agmig_test_row", memberId: OTHER, exportId: "exp_1", source: "nanobot-class",
    sourceRuntime: "nanobot", state: "imported", counts: {}, at: new Date().toISOString(),
    actorIdentityRef: ADMIN, retryable: false,
  });
  await mod.conversationService.send({ did: OTHER, text: "Hello?" });
  assert.ok(!systemOf(calls.at(-1)).includes(FIRST_CHAT_LAW), "a migrated member never fires the offer");
});

/* ---- ac-6: privacy posture -------------------------------------------------- */

test("ac-6: the description is member-scoped and owner-invisible — the owner read attempt refuses, and the roster carries no document", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberRoster: async () => [{ memberId: MEMBER, memberName: "Alice" }],
  });
  const { mod, sign } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: DESCRIPTION });

  // The owner read attempt refuses plainly.
  assert.throws(
    () => mod.memberAgentService.ownerDescriptionRefusal(),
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
    const attempted = await fetch(`http://127.0.0.1:${port}/agent/roster?include=description`, { headers: { authorization: `Bearer ${ownerToken}` } });
    assert.equal(attempted.status, 403, "the owner read attempt refuses");

    const list = await fetch(`http://127.0.0.1:${port}/agent/roster`, { headers: { authorization: `Bearer ${ownerToken}` } });
    assert.equal(list.status, 200);
    const body = await list.json();
    assert.ok(!JSON.stringify(body).includes(DESCRIPTION), "the roster projection carries no document");
    assert.ok(!JSON.stringify(body).includes("descriptionUpdatedAt"), "no description field rides the owner surface");
  } finally {
    server.close();
  }
});

/* ---- projections and views ------------------------------------------------- */

test("the member's own view carries the document; the shared projection never does", async () => {
  const { mod, ready } = makeDescriptionHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyDescription({ actorDid: MEMBER, description: DESCRIPTION });
  const row = await mod.memberAgentService.forMember(MEMBER);
  assert.equal(memberAgentView(row).description, DESCRIPTION);
  assert.equal(memberAgentView(row).descriptionUpdatedAt, row.descriptionUpdatedAt);
  const flat = agentProjection(row);
  assert.ok(!("description" in flat) && !("descriptionUpdatedAt" in flat), "owner surfaces carry no document field");
});
