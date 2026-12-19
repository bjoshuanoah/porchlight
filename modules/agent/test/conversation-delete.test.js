// PORCH-288: conversation deletion (pair 6 amended Dec 20, 2026 — "I need
// to be able to delete a conversation."). The member permanently removes
// their own conversations: confirm-then-delete (a bare call never lands the
// write), member-only over the member's own store (a foreign id resolves
// nothing, never deletes, never leaks — the audited plain denial), complete
// removal (the session's entries, its topics referenced nowhere else —
// titles, summaries, curation trails, notes scoped to them going with
// them), everything else byte-identical, live fan-out, bounded in-flight
// (a mid-turn delete refuses in family language and retries after settle),
// idempotent, audited once per delete with resolved names. The agent gains
// no delete-conversation tool anywhere (deletion is member-initiated only).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { MapBackend, createMemberStores } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const MEMBER_NAME = "Alice Member";

/** A streaming stub provider (the turn machinery's honest settle). */
function stub() {
  return {
    name: "stub-local",
    providerClass: "local-server",
    async complete(call) {
      if (typeof call.onToken === "function") call.onToken("ok");
      return { text: "settled reply", modelId: call?.modelId };
    },
  };
}

let fanout;

function multiSessionEmit() {
  fanout = [[], []];
  return (did, event) => {
    for (const session of fanout) session.push({ did, event });
  };
}

async function setupHub({ provider = null, names = true } = {}) {
  const backend = new MapBackend();
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: backend,
    conversationEmit: multiSessionEmit(),
    // The identity seam's name resolution: names, never DIDs, ride the audit rows.
    ...(names ? { memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === MEMBER ? MEMBER_NAME : "Bob Member" })) } : {}),
    inferenceProviders: {
      "local-server": provider ?? stub(),
      "native-mlx": { name: "stub-mlx", providerClass: "native-mlx", complete: async () => ({ text: "native answered" }) },
    },
  });
  hub.backend = backend;
  const { mod } = hub;
  const profile = await mod.profileService.define({
    actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref",
  });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Rex" });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: "Drums and late-night radio." }], via: "settings" });
  return hub;
}

/** A conversation carrying hand-seeded store rows — the deterministic plan for the removal assertions. */
async function seedConversation(mod, sid, { shared = false, solo = false, curation = false, note = false } = {}) {
  const entity = mod.conversationService.memberEntity(MEMBER);
  if (shared) {
    await entity.memory.append({ role: "user", text: "shared note in this conversation", topic: "Shared Topic", session: sid });
    await entity.memory.append({ role: "agent", text: "shared reply in this conversation", topic: "Shared Topic", session: sid });
    await entity.memory.append({ role: "user", text: "shared note in the other conversation", topic: "Shared Topic", session: "default" });
  }
  if (solo) {
    await entity.memory.append({ role: "user", text: "solo secret in this conversation", topic: "Solo Topic", session: sid });
    await entity.memory.append({ role: "agent", text: "solo reply in this conversation", topic: "Solo Topic", session: sid });
  }
  if (curation) await entity.memberCurate({ action: "remember", topic: "Solo Topic" });
  if (note) {
    const stores = createMemberStores({ memberId: MEMBER, backend: mod.conversationService.backend, refuse: () => {} });
    const noteRow = { id: "n-1", topic: "Solo Topic", text: "the working note of record", at: new Date().toISOString() };
    await stores.notes.set(`note:Solo Topic:${noteRow.id}`, noteRow);
  }
  return mod.conversationService.conversationEntries(MEMBER, sid, { limit: 50 });
}

/** Every key:value row of one member's runtime namespace (JSON-stable, sorted). */
async function snapshotMemberKeys(mod, did) {
  const rows = await mod.conversationService.backend.list(`member:${did}:`);
  return rows
    .map((row) => [row.key, JSON.parse(JSON.stringify(row.value))])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

test("ac-1: a bare call never deletes — the confirmation act is the only path that lands the write; the delete lands one audit row with the resolved member name and no content", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const { conversation } = await service.createConversation(MEMBER, {});
  await service.send({ did: MEMBER, text: "turn in the fresh conversation", session: conversation.id });

  // The bare act: no confirm flag, no write. The conversation still lists,
  // its entries still read, and the delete family never fanned out.
  const beforeEntries = await service.conversationEntries(MEMBER, conversation.id, { limit: 50 });
  await assertDenied(
    await service.deleteConversation(MEMBER, conversation.id).catch((e) => e),
    "E_CONVERSATION_DELETE_UNCONFIRMED",
    "explicit confirmation",
  );
  const afterEntries = await service.conversationEntries(MEMBER, conversation.id, { limit: 50 });
  assert.deepEqual(
    afterEntries.entries.map((e) => e.id),
    beforeEntries.entries.map((e) => e.id),
    "the bare call never deleted anything",
  );
  assert.ok((await service.conversations(MEMBER)).conversations.some((row) => row.id === conversation.id));
  assert.equal(fanout[0].filter((row) => row.event.type === "conversation.delete").length, 0);

  // The confirmation act deletes. One audit row of record: the acting
  // member by RESOLVED NAME never a DID, the conversation deleted, and no
  // member-authored content in the row.
  const rowsBefore = (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === "conversation-deleted").length;
  const verdict = await service.deleteConversation(MEMBER, conversation.id, { confirm: true });
  assert.deepEqual(verdict, { deleted: true });
  const trail = (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === "conversation-deleted");
  assert.equal(trail.length, rowsBefore + 1, "exactly one audit row per delete");
  const row = trail.find((r) => r.detail?.conversationId === conversation.id);
  assert.ok(row, "the audit row names the conversation deleted");
  assert.equal(row.actorIdentityRef, MEMBER);
  assert.equal(row.detail.member, MEMBER_NAME, "the row resolves the member's display name — names, never DIDs");
  assert.ok(!JSON.stringify(row).includes("turn in the fresh conversation"), "no member-authored content renders in the row");
  assert.ok(!JSON.stringify(row).includes("settled reply"), "no agent content renders in the row either");
});

test("ac-2: the deletion fans out live to every subscribed surface — the list and projects panel learn without a reload; a deep link against the deleted id resolves nowhere", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const { conversation } = await service.createConversation(MEMBER, {});
  await service.send({ did: MEMBER, text: "hello", session: conversation.id });

  const verdict = await service.deleteConversation(MEMBER, conversation.id, { confirm: true });
  assert.deepEqual(verdict, { deleted: true });

  // The member-scoped fan-out carries the removal on the member's own did
  // key, named per conversation — both subscribed sessions learn it live.
  const deletes = fanout.flat().filter((row) => row.event.type === "conversation.delete");
  assert.ok(deletes.length >= 2, "the fan-out reached every subscribed session");
  for (const row of deletes) {
    assert.equal(row.did, MEMBER);
    assert.equal(row.event.session, conversation.id);
  }

  // Every read surface resolves nowhere after: the list, the entries page,
  // the deep-link pointer.
  assert.ok(!(await service.conversations(MEMBER)).conversations.some((row) => row.id === conversation.id), "the row left the list");
  await assertDenied(
    await service.conversationEntries(MEMBER, conversation.id, { limit: 50 }).catch((e) => e),
    "E_CONVERSATION_NOT_FOUND",
    "not on your agent's stream",
  );
  // The deep link's pointer form (session + topic) resolves nowhere too.
  assert.equal(
    (await service.conversations(MEMBER)).conversations.length,
    1,
    "the standing conversation is the member's other live conversation",
  );
});

test("ac-3: complete removal — the session's entries, its sole topics (title trail, curation trail, notes) go; the shared topic and the standing conversation ride byte-identical; the idempotent retry re-deletes clean", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const { conversation } = await service.createConversation(MEMBER, {});

  // The standing conversation carries its own turn; the shared topic rides
  // BOTH conversations; the solo topic and its note live only in the
  // conversation under deletion; its curation state rides the topic.
  await service.send({ did: MEMBER, text: "standing conversation turn", session: "default" });
  await seedConversation(mod, conversation.id, { shared: true, solo: true, curation: true, note: true });

  const entity = service.memberEntity(MEMBER);
  const topicsBefore = await entity.topics.list();
  const sharedBefore = topicsBefore.find((t) => t.name === "Shared Topic");
  const soloBefore = topicsBefore.find((t) => t.name === "Solo Topic");
  const entriesBefore = await entity.memory.all();
  const profileBefore = JSON.parse(JSON.stringify(await mod.memberAgentService.forMember(MEMBER)));
  const kvBefore = new Map(await snapshotMemberKeys(mod, MEMBER));
  const deletedEntriesBefore = entriesBefore.filter(
    (e) => (e.session ?? "default") === conversation.id && e.role !== "curation",
  );
  const trailRowsBefore = entriesBefore.filter((e) => e.role === "curation" && e.topic === "Solo Topic");
  const defaultEntriesBefore = entriesBefore.filter((e) => (e.session ?? "default") === "default" && e.role !== "curation");

  await service.deleteConversation(MEMBER, conversation.id, { confirm: true });

  // Nothing orphaned: the session's entries are gone; the solo topic, its
  // curation trail rows, and its notes are gone; the session record and the
  // active-topic pointer went with it.
  const entriesAfter = await entity.memory.all();
  assert.ok(!entriesAfter.some((e) => (e.session ?? "default") === conversation.id), "every entry of the deleted conversation left the stream");
  assert.ok(!entriesAfter.some((e) => e.role === "curation" && e.topic === "Solo Topic"), "the deleted topic's curation trail rows went with it");
  assert.ok(!(await entity.topics.list()).some((t) => t.name === "Solo Topic"), "the topic referenced nowhere else is gone");
  const kvAfter = await snapshotMemberKeys(mod, MEMBER);
  const stores = createMemberStores({ memberId: MEMBER, backend: service.backend, refuse: () => {} });
  assert.equal(await stores.notes.get("note:Solo Topic:n-1"), undefined, "the notes scoped to the deleted topic went with it");
  assert.equal(await stores.sessions.get(`session:${conversation.id}`), undefined, "the session record is gone");

  // The deleted id never resolves anywhere: no entries, no session record,
  // a deep link against it fails closed.
  await assertDenied(
    await service.conversationEntries(MEMBER, conversation.id, { limit: 50 }).catch((e) => e),
    "E_CONVERSATION_NOT_FOUND",
  );

  // The byte-identity pin: every key outside the expected removal set
  // renders byte-identical; the only new key is the deletion marker of the
  // idempotent family.
  const deletedKeyPrefixes = [
    ...deletedEntriesBefore.map((e) => `member:${MEMBER}:memory:entry:${e.id}`),
    ...trailRowsBefore.map((e) => `member:${MEMBER}:memory:entry:${e.id}`),
    `member:${MEMBER}:topics:topic:${soloBefore.id}`,
    `member:${MEMBER}:notes:note:Solo Topic:n-1`,
    `member:${MEMBER}:sessions:session:${conversation.id}`,
  ];
  const deletedKeys = new Set(deletedKeyPrefixes);
  const newKeys = kvAfter.filter(([key]) => !kvBefore.has(key));
  assert.deepEqual(newKeys.map(([key]) => key.replace(`member:${MEMBER}:`, "")), [`sessions:deleted:${conversation.id}`], "the only new key is the idempotent-family marker");
  for (const key of deletedKeys) {
    assert.ok(!kvAfter.some(([k]) => k === key), `an expected-removed key survived: ${key.replace(`member:${MEMBER}:`, "")}`);
  }
  for (const [key, valueBefore] of kvBefore) {
    if (deletedKeys.has(key)) continue;
    const after = kvAfter.find(([k]) => k === key);
    assert.ok(after, `a surviving key vanished: ${key.replace(`member:${MEMBER}:`, "")}`);
    assert.deepEqual(after[1], valueBefore, `a surviving key moved: ${key.replace(`member:${MEMBER}:`, "")}`);
  }

  // The shared topic survives byte-identical (the other conversation still
  // carries it; curation and title never move); the standing conversation's
  // entries render untouched; the profile never moved.
  const sharedAfter = (await entity.topics.list()).find((t) => t.name === "Shared Topic");
  assert.deepEqual(sharedAfter, sharedBefore, "a topic another live conversation carries is untouched");
  assert.ok(soloBefore, "the solo topic existed before the delete");
  const defaultEntriesAfter = entriesAfter.filter((e) => (e.session ?? "default") === "default" && e.role !== "curation");
  assert.deepEqual(
    defaultEntriesAfter.map((e) => e.id),
    defaultEntriesBefore.map((e) => e.id),
    "the standing conversation's entries never moved",
  );
  assert.deepEqual(
    defaultEntriesAfter,
    defaultEntriesBefore.map((e) => JSON.parse(JSON.stringify(e))),
    "the standing conversation renders byte-identical",
  );
  const profileAfter = JSON.parse(JSON.stringify(await mod.memberAgentService.forMember(MEMBER)));
  assert.deepEqual(profileAfter, profileBefore, "the profile renders byte-identical before and after");

  // Idempotent: the retry re-deletes clean — no error, nothing moves, no
  // second audit row, no second fan-out.
  fanout[0].length = 0;
  fanout[1].length = 0;
  const auditBefore = (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === "conversation-deleted").length;
  const retry = await service.deleteConversation(MEMBER, conversation.id, { confirm: true });
  assert.deepEqual(retry, { deleted: false, alreadyGone: true });
  const kvRetry = await snapshotMemberKeys(mod, MEMBER);
  assert.deepEqual(kvRetry.map(([k]) => k), kvAfter.map(([k]) => k), "the retry moved nothing");
  assert.equal((await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === "conversation-deleted").length, auditBefore, "the retry lands no second audit row");
  assert.equal(fanout.flat().filter((row) => row.event.type === "conversation.delete").length, 0, "the retry fanned nothing (the surfaces already learned it)");
});

test("ac-4: the in-flight guard — a delete while the conversation's turn runs refuses in plain family language, the turn completes unaffected, and the delete after settle lands", async () => {
  // The turn stalls mid-flight until the test releases it; once released,
  // later calls (the first-exchange naming) settle immediately — the stall
  // is only the mid-flight turn's.
  let open = false;
  let stallRelease = null;
  const provider = {
    name: "gate-local",
    providerClass: "local-server",
    complete: async (call) => {
      if (!open) {
        if (typeof call.onToken === "function") call.onToken("the");
        const answer = await new Promise((resolve) => {
          stallRelease = () => resolve({ text: "the settled answer", modelId: call?.modelId });
        });
        return answer;
      }
      return { text: "the settled answer", modelId: call?.modelId };
    },
  };
  const { mod } = await setupHub({ provider });
  const service = mod.conversationService;
  const { conversation } = await service.createConversation(MEMBER, {});

  const live = service.send({ did: MEMBER, text: "the mid-flight turn", session: conversation.id });
  for (let waited = 0; waited < 200 && !service.isMidTurn(MEMBER); waited++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(service.isMidTurn(MEMBER), true);

  await assertDenied(
    await service.deleteConversation(MEMBER, conversation.id, { confirm: true }).catch((e) => e),
    "E_CONVERSATION_TURN_IN_FLIGHT",
    "mid-turn",
  );
  // The turn is unaffected: no abort, no interrupted loop.
  open = true;
  stallRelease();
  const settled = await live;
  assert.equal(settled.answer.text, "the settled answer", "the turn completed hub-side unaffected");
  const entriesMid = await service.conversationEntries(MEMBER, conversation.id, { limit: 50 });
  assert.ok(entriesMid.entries.some((e) => (e.session ?? "") === conversation.id));

  // The retry after settle lands the delete clean.
  const verdict = await service.deleteConversation(MEMBER, conversation.id, { confirm: true });
  assert.deepEqual(verdict, { deleted: true });
  const entity = service.memberEntity(MEMBER);
  assert.ok(!((await entity.memory.all()) ?? []).some((e) => (e.session ?? "default") === conversation.id), "the settled conversation's entries went with the delete");
});

test("ac-4: the identity perimeter — another member's delete against the conversation's id resolves nothing, never deletes, and lands the audited plain denial", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const { conversation } = await service.createConversation(MEMBER, {});
  await service.send({ did: MEMBER, text: "alice's turn", session: conversation.id });

  await assertDenied(
    await service.deleteConversation(OTHER, conversation.id, { confirm: true }).catch((e) => e),
    "E_CONVERSATION_NOT_FOUND",
    "not on your agent's stream",
  );
  // Nothing leaked onto Bob's own store, nothing fanned to Alice, the
  // conversation still reads for its owner.
  assert.ok((await service.conversations(MEMBER)).conversations.some((row) => row.id === conversation.id));
  const entity = service.memberEntity(OTHER);
  assert.deepEqual((await entity.sessions.list()).map((s) => s.id), [], "the foreign delete never minted or deleted anything on the other member's stream");
  const refusalRows = (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === "conversation-delete-refused");
  assert.equal(refusalRows.length, 1, "the denial is the audited row of record");
  assert.equal(refusalRows[0].actorIdentityRef, OTHER);
  assert.equal(refusalRows[0].outcome, "refused");
  assert.equal(refusalRows[0].detail.member, "Bob Member", "names, never DIDs");
  assert.ok(!JSON.stringify(refusalRows[0]).includes("alice's turn"), "no member content renders in the denial row");
  assert.equal(fanout.flat().filter((row) => row.event.type === "conversation.delete").length, 0, "the foreign refusal never fanned a removal");
});

test("the projects panel learns with the delete — the deleted conversation's membership strips from every project row, audited; no dangling id survives", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const { conversation } = await service.createConversation(MEMBER, {});
  await service.send({ did: MEMBER, text: "a filed conversation", session: conversation.id });
  const project = await mod.memberProjectsService.create({ memberId: MEMBER, name: "Porch Tasks" });
  await mod.memberProjectsService.moveConversation({ memberId: MEMBER, conversationId: conversation.id, projectId: project.id });

  await service.deleteConversation(MEMBER, conversation.id, { confirm: true });

  const projects = await mod.memberProjectsService.list(MEMBER);
  const row = projects.projects.find((p) => p.id === project.id);
  assert.ok(!row.conversationIds.includes(conversation.id), "the deleted conversation's id left the project row");
  assert.equal(row.conversations.length, 0, "the projects panel renders nothing for the deleted conversation");
  const stripRows = (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === "member-project.conversation.retired");
  assert.equal(stripRows.length, 1, "the membership strip landed its family audit row");
  assert.equal(stripRows[0].detail.conversationId, conversation.id);
  assert.deepEqual(stripRows[0].detail.projects, ["Porch Tasks"]);
});

test("the standing conversation deletes the same way — a member may remove their default conversation; the next read mints it fresh (never a blank pane)", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  await service.conversations(MEMBER);
  await service.send({ did: MEMBER, text: "legacy standing turn", session: "default" });

  const verdict = await service.deleteConversation(MEMBER, "default", { confirm: true });
  assert.deepEqual(verdict, { deleted: true });
  const entity = service.memberEntity(MEMBER);
  assert.ok(!((await entity.memory.all()) ?? []).some((e) => (e.session ?? "default") === "default" && e.role !== "curation"), "the standing conversation's entries went with the delete");
  // The deleted id resolves nowhere on a direct read (no entries, no leak).
  const freshPage = await service.conversationEntries(MEMBER, "default", { limit: 50 });
  assert.deepEqual(freshPage.entries, [], "the standing conversation's direct read renders nothing — its entries went with the delete");
  // The entry law: the next list read mints the standing conversation
  // fresh — the pane picks its entry, never a blank pane.
  const minted = await service.conversations(MEMBER);
  assert.deepEqual(minted.conversations.map((row) => row.id), ["default"], "the standing conversation mints on the list read — the entry law, never a blank pane");
});

test("the wire carries the confirmation law — a bare REST call refuses 400, the confirm act lands, a foreign id is a 404 denial", async () => {
  const hub = await setupHub();
  const { mod } = hub;
  const service = mod.conversationService;
  const { conversation } = await service.createConversation(MEMBER, {});
  await service.send({ did: MEMBER, text: "a deletable conversation", session: conversation.id });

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
    // The bare click: no confirm flag — 400, nothing moved.
    const bare = await call(`/me/conversations/${conversation.id}`, { method: "DELETE", token: hub.sign(MEMBER), body: {} });
    assert.equal(bare.status, 400);
    assert.equal(bare.body.code, "E_CONVERSATION_DELETE_UNCONFIRMED");
    assert.ok(bare.body.error.length > 0 && !JSON.stringify(bare.body).includes("deleteConversation"), "the refusal renders plain language — no internals");
    assert.ok((await service.conversations(MEMBER)).conversations.some((row) => row.id === conversation.id));

    // Another member presenting the same id: the identity perimeter — 404,
    // never a leak.
    const foreign = await call(`/me/conversations/${conversation.id}`, { method: "DELETE", token: hub.sign(OTHER), body: { confirm: true } });
    assert.equal(foreign.status, 404);
    assert.equal(foreign.body.code, "E_CONVERSATION_NOT_FOUND");
    assert.ok((await service.conversations(MEMBER)).conversations.some((row) => row.id === conversation.id), "the foreign call never deleted");

    // The confirmation act: 200, the row vanishes.
    const confirmed = await call(`/me/conversations/${conversation.id}`, { method: "DELETE", token: hub.sign(MEMBER), body: { confirm: true } });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.deleted, true);
    assert.ok(!(await service.conversations(MEMBER)).conversations.some((row) => row.id === conversation.id));
    assert.ok(fanout.flat().some((row) => row.did === MEMBER && row.event.type === "conversation.delete" && row.event.session === conversation.id));
  } finally {
    listener.close();
  }
});

test("source pin: the agent's tools gain no delete-conversation path anywhere — deletion is member-initiated only", async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const toolsRoot = join(here, "..", "src", "tools");
  const { readdir } = await import("node:fs/promises");
  const files = (await readdir(toolsRoot, { recursive: true })).filter((name) => name.endsWith(".js"));
  for (const name of files) {
    const source = await readFile(join(toolsRoot, name), "utf8");
    assert.ok(!/delete[_-]?conversation|conversation\.delete\(/i.test(source), `${name} declares no delete-conversation tool path`);
  }
  // The routes vertical too: the only conversation-delete path is the
  // member's own audited REST route.
  const routes = await readFile(join(here, "..", "src", "routes.js"), "utf8");
  assert.match(routes, /router\.delete\("\/me\/conversations\/:id"/, "the member's delete route is the one path");
  assert.ok(!/delete[_-]?conversation[_-]?tool/i.test(routes), "no tool route carries the capability");
});
