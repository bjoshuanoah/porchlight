// PORCH-268 (pair 7): the member agent important-info entries surface.
// The member settings block renders the durable-facts store beside the
// profile editors (every entry, label + content, plain language); the
// member edits and removes entries member-side (removal member-only,
// audited, the store's only delete); the agent's important_info tool
// family carries through unchanged; the entries ride the standing context
// full-fidelity from the next turn; the store stays per-member keyed,
// hub-local, and owner-invisible.

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { MapBackend } from "@porchlight/agent-runtime";
import { SESSION_DEFAULT } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const ADMIN = "did:porch:admin";

const LABEL_A = "nov2026 decision";
const VALUE_A = "keep the porch gate latched";
const LABEL_B = "sister's birthday";
const VALUE_B = "Dec 24";
const MEMBER_EDIT = "keep the porch gate latched — and oil the hinge";
const MEMBER_EDITED_VALUE = "the spare gate keys live in the blue folder beside the maps";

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

function makeInfoHub() {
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
    const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
    await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  })();
  return { ...hub, calls, emits };
}

const systemOf = (call) => call?.messages?.find((message) => message.role === "system")?.content ?? "";

async function seedFact(mod, did, key, value) {
  return mod.conversationService.memberEntity(did).engine.executeMemoryTool("important_info", { mode: "set", key, value }, { session: SESSION_DEFAULT });
}

/* ---- ac-1: the entries render in the agent settings block ----------------- */

test("ac-1: every entry renders per entry beside the profile editors — label and content, current state only, in plain language", async () => {
  const { mod, ready } = makeInfoHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await seedFact(mod, MEMBER, LABEL_A, VALUE_A);
  await seedFact(mod, MEMBER, LABEL_B, VALUE_B);

  const view = await mod.memberImportantInfoService.view(MEMBER);
  assert.equal(view.agent.name, "Rosie", "the agent identity rides the read of record");
  assert.deepEqual(view.importantInfo.entries.map((row) => [row.label, row.value]), [
    [LABEL_A, VALUE_A],
    [LABEL_B, VALUE_B],
  ], "every entry renders label and content per entry");
  assert.ok(view.importantInfo.entries.every((row) => typeof row.addedBy === "string" && row.updatedAt), "the entry shape of record carries attribution and freshness");
  assert.ok(!JSON.stringify(view).includes("fact:"), "no store machinery renders member-side");

  // The honest zero still reads cleanly.
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Comet" });
  const empty = await mod.memberImportantInfoService.view(OTHER);
  assert.deepEqual(empty.importantInfo.entries, [], "no entries carry no invented placeholders");
});

test("ac-1: the entries ride the standing context full-fidelity beside the profile block, and the honest zero composes nothing", async () => {
  const { mod, calls, ready } = makeInfoHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await mod.conversationService.send({ did: MEMBER, text: "Morning." });
  assert.ok(!systemOf(calls[0]).includes("Important info you keep"), "no block without an entry — nothing invented");

  await seedFact(mod, MEMBER, LABEL_A, VALUE_A);
  await seedFact(mod, MEMBER, LABEL_B, VALUE_B);
  await mod.conversationService.send({ did: MEMBER, text: "And again." });
  const system = systemOf(calls[1]);
  assert.ok(system.includes(`${LABEL_A}: ${VALUE_A}`) && system.includes(`${LABEL_B}: ${VALUE_B}`), "the stored entries compose verbatim, nothing summarized away");
  assert.ok(system.includes("Important info you keep"), "the block rides beside the identity and profile lines");
  assert.ok(system.includes("their choices stand"), "the member's management authority composes with it");
});

/* ---- ac-2: member edits and removals, agent machinery untouched ----------- */

test("ac-2: the member's edit and removal write the one store, audit, apply from the next turn, and never touch history or personality", async () => {
  const { mod, calls, ready } = makeInfoHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await seedFact(mod, MEMBER, LABEL_A, VALUE_A);
  await seedFact(mod, MEMBER, LABEL_B, VALUE_B);
  const memoryBefore = (await mod.conversationService.memberEntity(MEMBER).memory.all()).length;
  const soulBefore = await mod.conversationService.memberEntity(MEMBER).soulInstances();

  // The edit.
  let saved = await mod.memberImportantInfoService.save(MEMBER, { entries: [{ label: LABEL_A, value: MEMBER_EDIT }] });
  assert.equal(saved.importantInfo.entries.find((row) => row.label === LABEL_A)?.value, MEMBER_EDIT, "the edit lands on the store");
  assert.equal(saved.importantInfo.entries.find((row) => row.label === LABEL_A)?.addedBy, "member", "the member's write carries its attribution");
  const history = await mod.conversationService.memberEntity(MEMBER).memory.all();
  assert.equal(history.length, memoryBefore, "history untouched");
  const soulAfter = await mod.conversationService.memberEntity(MEMBER).soulInstances();
  assert.equal(JSON.stringify(soulAfter), JSON.stringify(soulBefore), "personality instances untouched");

  // The audit row names the write with member attribution.
  let trail = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "agent-important-info-updated");
  const editRow = trail.find((row) => Array.isArray(row.detail.labels) && row.detail.labels.includes(LABEL_A));
  assert.ok(editRow, "the edit lands its audit row");
  assert.equal(editRow.actorIdentityRef, MEMBER);
  assert.equal(editRow.detail.via, "member");

  // Live effect: the next turn's composed context carries the edit.
  await mod.conversationService.send({ did: MEMBER, text: "What's on file?" });
  assert.ok(systemOf(calls.at(-1)).includes(MEMBER_EDIT), "the edit applies from the very next turn");

  // The removal — member-only, audited, and the store's only delete.
  saved = await mod.memberImportantInfoService.save(MEMBER, { entries: [], removedLabels: [LABEL_B] });
  assert.ok(!saved.importantInfo.entries.some((row) => row.label === LABEL_B), "the removed entry drops from the store");
  trail = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "agent-important-info-updated");
  const removalRow = trail.find((row) => Array.isArray(row.detail.removedLabels) && row.detail.removedLabels.length > 0);
  assert.deepEqual(removalRow?.detail.removedLabels, [LABEL_B], "the removal rides the audit detail");
  assert.equal(removalRow.actorIdentityRef, MEMBER);
  assert.equal(removalRow.detail.via, "member");

  await mod.conversationService.send({ did: MEMBER, text: "Once more." });
  const system = systemOf(calls.at(-1));
  assert.ok(system.includes(LABEL_A), "the surviving entry still composes");
  assert.ok(!system.includes(VALUE_B), "the removed entry composes nowhere from the next turn");
});

test("ac-2 (source pin): no agent or migration write path removes an entry — the write seam refuses every non-member via", async () => {
  const { mod, ready } = makeInfoHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await seedFact(mod, MEMBER, LABEL_A, VALUE_A);

  for (const via of ["agent-tool", "migration", "owner", "admin"]) {
    await assertDenied(
      await mod.memberImportantInfoService.save(MEMBER, { entries: [], removedLabels: [LABEL_A], via }).catch((error) => error),
      "E_VALIDATION",
      "The important-info editor is the member's own work.",
    );
  }
  // The store read of record after every refusal: the entry stands.
  const view = await mod.memberImportantInfoService.view(MEMBER);
  assert.equal(view.importantInfo.entries.find((row) => row.label === LABEL_A)?.value, VALUE_A, "the refused removals removed nothing");

  // Guards: empty set, empty entry, store-illegal label, over-long label.
  await assertDenied(await mod.memberImportantInfoService.save(MEMBER, { entries: [], removedLabels: [] }).catch((error) => error), "E_VALIDATION");
  await assertDenied(await mod.memberImportantInfoService.save(MEMBER, { entries: [{ label: LABEL_A, value: "  " }] }).catch((error) => error), "E_VALIDATION", "its words");
  await assertDenied(await mod.memberImportantInfoService.save(MEMBER, { entries: [{ label: "nov/2026", value: "x" }] }).catch((error) => error), "E_VALIDATION", "plain words");
  await assertDenied(await mod.memberImportantInfoService.save(MEMBER, { entries: [{ label: "x".repeat(120), value: "x" }] }).catch((error) => error), "E_VALIDATION", "short");
  // A label that was never stored removes nothing silently.
  const quiet = await mod.memberImportantInfoService.save(MEMBER, { entries: [], removedLabels: ["never stored"] });
  assert.equal(quiet.importantInfo.entries.length, 1, "the unknown removal removes nothing");
  const trail = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "agent-important-info-updated");
  assert.ok(!trail.some((row) => Array.isArray(row.detail.removedLabels) && row.detail.removedLabels.includes("never stored")), "the unremovable removal lands no row");
});

/* ---- ac-3: agent writes carry through unchanged ---------------------------- */

test("ac-3: the agent's important_info write renders in the settings block from the next turn with the shipped machinery unchanged, and the member's own correction wins", async () => {
  const { mod, calls, ready } = makeInfoHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });

  // The shipped machinery: the always-declared memory tool in the loop's
  // engine — set/get/list, no registry, no audit traffic (unchanged).
  await seedFact(mod, MEMBER, LABEL_A, VALUE_A);
  const view = await mod.memberImportantInfoService.view(MEMBER);
  const agentRow = view.importantInfo.entries.find((row) => row.label === LABEL_A);
  assert.equal(agentRow.addedBy, "agent", "the tool's rows project as agent writes");
  const trail = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "agent-important-info-updated");
  assert.equal(trail.length, 0, "the shipped machinery lands no member-surface audit row — memory tools never touch audit (the pair-178 pin)");

  // Live carry: the next turn's context carries the agent's write.
  await mod.conversationService.send({ did: MEMBER, text: "What did you save?" });
  assert.ok(systemOf(calls[-1 + calls.length]).includes(VALUE_A), "the write renders from the next turn");

  // The member's own correction wins from their next edit.
  await mod.memberImportantInfoService.save(MEMBER, { entries: [{ label: LABEL_A, value: MEMBER_EDITED_VALUE }] });
  await mod.conversationService.send({ did: MEMBER, text: "And now?" });
  const system = systemOf(calls.at(-1));
  assert.ok(system.includes(MEMBER_EDITED_VALUE), "the member's correction applies");
  assert.ok(!system.includes(`${LABEL_A}: ${VALUE_A}`), "the agent's earlier words no longer compose");
});

/* ---- ac-4: privacy and sweep hold ------------------------------------------- */

test("ac-4: reads stay member-scoped and the store stays per-member keyed hub-local — another member reads their own set, never the member's", async () => {
  const { mod, ready } = makeInfoHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Comet" });
  await seedFact(mod, MEMBER, LABEL_A, VALUE_A);

  const mine = await mod.memberImportantInfoService.view(MEMBER);
  assert.equal(mine.importantInfo.entries.length, 1, "the member's own read carries their entries");
  const theirs = await mod.memberImportantInfoService.view(OTHER);
  assert.deepEqual(theirs.importantInfo.entries, [], "another member's read carries their own honest zero");
  assert.ok(!JSON.stringify(theirs).includes(VALUE_A), "no cross-member leak anywhere on the read seam");

  // The write seam is member-scoped: each write lands on its own member's
  // store and never names another member (the actor DID is the store key).
  await mod.memberImportantInfoService.save(OTHER, { entries: [{ label: "Hobby", value: "Night walks." }] });
  const theirAfter = await mod.memberImportantInfoService.view(OTHER);
  assert.deepEqual(theirAfter.importantInfo.entries.map((row) => row.label), ["Hobby"], "the write landed on the acting member's store");
  const mineAfter = await mod.memberImportantInfoService.view(MEMBER);
  assert.equal(mineAfter.importantInfo.entries.length, 1, "the member's set is untouched by another's write");

  // An anonymous write and an agent-less write refuse.
  await assertDenied(await mod.memberImportantInfoService.save(null, { entries: [{ label: "x", value: "y" }] }).catch((error) => error), "E_AGENT_REQUIRED");
  await assertDenied(await mod.memberImportantInfoService.view(null).catch((error) => error), "E_AGENT_REQUIRED");
});

test("ac-4: no owner read path exists — the owner surface carries nothing of the entries and the read attempt refuses, audited by absence", async () => {
  const hub = makeInfoHub();
  const { mod, sign } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await mod.memberImportantInfoService.save(MEMBER, { entries: [{ label: LABEL_A, value: VALUE_A }] });

  assert.throws(
    () => mod.memberImportantInfoService.ownerImportantInfoRefusal(),
    (error) => error.code === "E_NOT_PERMITTED" && /owner never reads/i.test(error.message),
  );

  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;
  try {
    // The owner vertical never gains a gate on this material: the
    // member-scoped route under the owner's token reads the owner's own
    // (agentless) set, never the member's — the refusal is structural.
    const attempted = await fetch(`http://127.0.0.1:${port}/agent/me/important-info`, { headers: { authorization: `Bearer ${sign(ADMIN)}` } });
    if (attempted.status === 200) {
      const body = await attempted.json();
      assert.ok(!JSON.stringify(body).includes(VALUE_A), "the owner read attempt carries nothing of the member's entries");
    } else {
      assert.ok(attempted.status >= 400, "the owner read attempt refuses (fail closed — the owner holds no member surface here)");
    }
    const memberRead = await fetch(`http://127.0.0.1:${port}/agent/me/important-info`, { headers: { authorization: `Bearer ${sign(MEMBER)}` } });
    const memberBody = await memberRead.json();
    assert.equal(memberBody.importantInfo.entries.find((row) => row.label === LABEL_A)?.value, VALUE_A, "the member's own signed read carries their set");
    assert.ok(!JSON.stringify(memberBody).includes("did:"), "no DID renders anywhere on the member's own surface");
  } finally {
    server.close();
  }
});

/* ---- the REST vertical ------------------------------------------------------ */

test("the settings route writes and reads the entries over the assembled /me/important-info surface", async () => {
  const hub = makeInfoHub();
  const { mod, sign } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await seedFact(mod, MEMBER, LABEL_A, VALUE_A);

  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const port = server.address().port;
  try {
    const token = sign(MEMBER);
    const save = await fetch(`http://127.0.0.1:${port}/agent/me/important-info`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ entries: [{ label: LABEL_B, value: VALUE_B }] }),
    });
    assert.equal(save.status, 200);
    const saved = await save.json();
    assert.equal(saved.importantInfo.entries.length, 2, "the add landed beside the carried entry");
    const removed = await fetch(`http://127.0.0.1:${port}/agent/me/important-info`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ entries: [], removedLabels: [LABEL_A] }),
    });
    assert.equal(removed.status, 200);
    const removedBody = await removed.json();
    assert.ok(!removedBody.importantInfo.entries.some((row) => row.label === LABEL_A), "the removal rides the REST seam");
    const read = await fetch(`http://127.0.0.1:${port}/agent/me/important-info`, { headers: { authorization: `Bearer ${token}` } });
    const readBody = await read.json();
    assert.equal(readBody.importantInfo.entries.at(-1)?.value, VALUE_B, "the member's own GET carries the set");
  } finally {
    server.close();
  }
});
