// PORCH-184: the member agent rename write path and the identity line of
// record. The rename lives on the member agent entity of record (ONE source
// for every rendering surface and for the agent's own self-knowledge);
// a member only renames their own agent; a successful rename lands its
// audit row and fans the member-scoped `agent.renamed` envelope; the agent's
// standing context carries the new name from the NEXT TURN (the identity
// line recomposes per turn from the entity of record); no personality
// version is written and history is untouched.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const ADMIN = "did:porch:admin";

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

/** A hub with the full conversation wiring: backend, fan-out capture, stub providers. */
function makeRenameHub({ memberNames = null } = {}) {
  const emits = [];
  const { calls, providers } = recordingProviders();
  const { mod } = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => emits.push({ did, event }),
    memberNames,
    inferenceProviders: providers,
  });
  return { mod, calls, emits, ready: (async () => {
    const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
    await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  })() };
}

const systemOf = (call) => call?.messages?.find((message) => message.role === "system")?.content ?? "";

test("rename: the write rides the member agent entity of record, audits, and fans the member-scoped envelope", async () => {
  const { mod, emits } = makeRenameHub();
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });

  const renamed = await mod.memberAgentService.rename({ actorDid: MEMBER, name: "  Jeeves  " });
  assert.equal(renamed.name, "Jeeves");

  const reread = await mod.memberAgentService.forMember(MEMBER);
  assert.equal(reread.name, "Jeeves");

  // The audit row of record.
  const trail = await mod.auditService.list({ limit: 50 });
  const renameRows = trail.rows.filter((row) => row.type === "agent-renamed");
  assert.equal(renameRows.length, 1);
  assert.equal(renameRows[0].actorIdentityRef, MEMBER);
  assert.deepEqual(renameRows[0].detail, { agentId: reread._id, from: "Jarvis", to: "Jeeves" });

  // LIVE propagation: one member-scoped envelope, the member's OWN routing key.
  assert.equal(emits.filter((row) => row.event?.type === "agent.renamed").length, 1);
  const envelope = emits.find((row) => row.event?.type === "agent.renamed");
  assert.equal(envelope.did, MEMBER);
  assert.equal(envelope.event.agent.name, "Jeeves");
  assert.equal(envelope.event.agent.agentId, reread._id);
});

test("rename: fail-closed guards — no agent, empty name, oversized name, and the signed-in perimeter", async () => {
  const { mod } = makeRenameHub();

  await assertDenied(
    await mod.memberAgentService.rename({ actorDid: OTHER, name: "Nobody" }).catch((error) => error),
    "E_AGENT_REQUIRED",
    "a rename happens once an agent exists",
  );

  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  await assertDenied(
    await mod.memberAgentService.rename({ actorDid: MEMBER, name: "   " }).catch((error) => error),
    "E_VALIDATION",
    "empty name is not a rename",
  );
  await assertDenied(
    await mod.memberAgentService.rename({ actorDid: MEMBER, name: "x".repeat(65) }).catch((error) => error),
    "E_VALIDATION",
    "under 64 characters",
  );
  await assertDenied(
    await mod.memberAgentService.rename({ actorDid: null, name: "Rogue" }).catch((error) => error),
    "E_MUST_SIGN_IN",
  );
  // The entity is untouched after the refusals.
  assert.equal((await mod.memberAgentService.forMember(MEMBER)).name, "Jarvis");
});

test("rename: same-name save is a no-op — write, audit row, and envelope all stay absent", async () => {
  const { mod, emits } = makeRenameHub();
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const untouched = await mod.memberAgentService.rename({ actorDid: MEMBER, name: "Jarvis" });
  assert.equal(untouched.name, "Jarvis");
  assert.equal(emits.filter((row) => row.event?.type === "agent.renamed").length, 0);
  const trail = await mod.auditService.list({ limit: 50 });
  assert.equal(trail.rows.filter((row) => row.type === "agent-renamed").length, 0);
});

test("identity line: every turn's composed context carries the agent's name beside the member's name; a rename carries from the next turn without a personality version and without touching history", async () => {
  const { mod, calls, emits, ready } = makeRenameHub({ memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === MEMBER ? "Alice" : null })) });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "Warm, direct, brief sentences." }] });
  const versionsBefore = (await mod.memberPersonalityService.view(MEMBER)).personality.version;
  const historyBefore = JSON.stringify(await mod.conversationService.memberEntity(MEMBER).memory.all());

  // Turn one: the identity line rides the composed context (per turn).
  await mod.conversationService.send({ did: MEMBER, text: "hi there" });
  const first = calls.at(-1);
  assert.match(systemOf(first), /your name is “Jarvis”/, "the identity line carries the agent's name from the entity of record");
  assert.match(systemOf(first), /You belong to Alice/, "the identity line carries the owning member's name from user info of record");

  // The rename: entity + audit + envelope; personality instances untouched.
  const renamed = await mod.memberAgentService.rename({ actorDid: MEMBER, name: "Jeeves" });
  assert.equal(renamed.name, "Jeeves");
  const versionsAfter = (await mod.memberPersonalityService.view(MEMBER)).personality.version;
  assert.equal(versionsAfter, versionsBefore, "rename writes no personality version");
  const envelope = emits.find((row) => row.event?.type === "agent.renamed");
  assert.equal(envelope?.event?.agent?.name, "Jeeves", "the member-scoped fan-out carries the rename live");

  // Turn two (the next turn): the new name rides; the old one is gone.
  await mod.conversationService.send({ did: MEMBER, text: "say hi" });
  const next = calls.at(-1);
  assert.match(systemOf(next), /your name is “Jeeves”/);
  assert.match(systemOf(next), /You belong to Alice/);
  assert.doesNotMatch(systemOf(next), /"Jarvis"/);

  // History untouched by the rename: the rows that existed before the
  // rename render byte-identical after it (only the turns appended).
  const rowsAfter = JSON.parse(JSON.stringify(await mod.conversationService.memberEntity(MEMBER).memory.all()));
  const sliceLength = JSON.parse(historyBefore).length;
  assert.deepEqual(
    rowsAfter.slice(0, sliceLength),
    JSON.parse(historyBefore),
    "existing history renders in place, never rewritten",
  );
  assert.equal(JSON.stringify(rowsAfter).includes("Jeeves"), false, "no rename text lands in the conversation history");
});

test("identity line: an unreachable member-name seam never errors a turn — the line rides with the agent's own name", async () => {
  const { mod, calls, ready } = makeRenameHub({ memberNames: async () => { throw new Error("identity seam down"); } });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  const result = await mod.conversationService.send({ did: MEMBER, text: "hi there" });
  assert.match(systemOf(calls.at(-1)), /your name is “Jarvis”/);
  assert.doesNotMatch(systemOf(calls.at(-1)), /You belong to/);
  assert.equal(typeof result.user.id, "string");
});
