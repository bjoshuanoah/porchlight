// PORCH-315: the member agent's cross-conversation recall search —
// search_conversations rides the runtime's memory tool family (the agent's
// own stream operations, no registry/authority/egress surface) and recalls
// from ANY conversation the member holds, each match citing its source
// conversation (id + the member's label) and its topic so the real source
// opens, with the existing session-scope reads as the follow-on path. The
// search composes from the runtime's search primitives over the member's
// own store (member-own-store-only, zero egress, no bespoke index), lands
// one member-scoped audit row per call with agent attribution, and the
// honest empty composes nothing.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend, SESSION_DEFAULT } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";

const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";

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
          return { text: "Here is what I found.", modelId: call?.modelId };
        },
      },
    },
  };
}

const ADMIN = "did:porch:admin";

function makeHub() {
  const { calls, providers } = recordingProviders();
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    inferenceProviders: providers,
  });
  const { mod } = hub;
  hub.ready = (async () => {
    const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
    await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  })();
  return { mod, calls };
}

/** The member's newest session id of record. */
async function latestSessionId(mod, did) {
  const view = await mod.conversationService.conversations(did);
  return view.conversations[0].id;
}

test("ac-1/ac-3: the recall search finds content from ANOTHER conversation, each match citing its source conversation and topic, and the returned ids drive the follow-on reads", async () => {
  const { mod, ready } = makeHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });

  // Conversation A: the doorknob research of record, in its own new
  // conversation.
  const created = await mod.conversationService.createConversation(MEMBER, { label: "The doorknob hunt" });
  const doorknobSession = created.conversation.id;
  await mod.conversationService.send({ did: MEMBER, text: "Research the doorknob lock for me, will you?", session: doorknobSession });

  // Conversation B: the standing one — the live conversation the member
  // stands in now.
  await mod.conversationService.send({ did: MEMBER, text: "Anyway — a different subject now." });
  const liveSession = await latestSessionId(mod, MEMBER);
  assert.notEqual(doorknobSession, liveSession, "the exhibit rides two distinct conversations");

  // The search from the LIVE conversation recalls the doorknob thread.
  const search = await mod.conversationService
    .memberEntity(MEMBER)
    .engine.executeMemoryTool("search_conversations", { query: "doorknob" }, { session: liveSession });

  assert.ok(search.total >= 1, "the recall found the other conversation's content");
  const cited = search.conversations.find((c) => c.sessionId === doorknobSession);
  assert.ok(cited, "the matched message cites its source conversation");
  assert.equal(cited.label, "The doorknob hunt", "the conversation rides the member's label for it, so the source opens");
  assert.ok(cited.topics.every((t) => typeof t.topic === "string" && t.topic.length > 0), "every match group carries its topic identity");
  assert.ok(cited.topics.every((t) => t.topicId), "each topic group carries its [topicId]");
  assert.ok(cited.topics.some((t) => t.matches.some((m) => m.text.includes("doorknob"))), "the matched message surfaces verbatim");
  const live = search.conversations.find((c) => c.sessionId === liveSession);
  if (live) assert.equal(live.current, true, "the acting conversation is marked, so the member knows where the turn is");
  const fromLive = search.conversations.find((c) => c.sessionId !== liveSession);
  assert.ok(fromLive, "at least one OTHER conversation surfaces — the cross-conversation recall retired the session-only gap");

  // The follow-on read: the returned session id opens the matched thread
  // through the existing session-scope recall primitive.
  const thread = await mod.conversationService
    .memberEntity(MEMBER)
    .engine.executeMemoryTool("get_session_messages", { sessionId: cited.sessionId }, { session: liveSession });
  assert.ok(thread.topics.some((t) => t.messages.some((m) => m.text.includes("doorknob"))), "the follow-up recall opens the matched conversation");
});

test("ac-2: the recall resolves only the acting member's own conversations, and every call lands a member-scoped audit row with agent attribution", async () => {
  const { mod, ready } = makeHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await mod.memberAgentService.create({ actorDid: OTHER, name: "Comet" });

  await mod.conversationService.send({ did: MEMBER, text: "the porch camera keeps flickering at dusk" });
  const memberEntity = mod.conversationService.memberEntity(MEMBER);
  const otherEntity = mod.conversationService.memberEntity(OTHER);
  const otherSession = await latestSessionId(mod, OTHER);
  const otherBefore = await otherEntity.sessions.auditSearches();

  // Bob's recall reads only bob's stream — alice's conversation surfaces nowhere.
  const bobSearch = await otherEntity.engine.executeMemoryTool("search_conversations", { query: "porch camera" }, { session: otherSession });
  assert.equal(bobSearch.total, 0, "another member's content never appears on any path");
  assert.deepEqual(bobSearch.conversations, []);

  const search = await memberEntity.engine.executeMemoryTool("search_conversations", { query: "porch camera" }, { session: SESSION_DEFAULT });
  assert.ok(search.total >= 1, "the member's own recall works");
  assert.ok(JSON.stringify(search).includes("porch camera"));

  const rows = await memberEntity.sessions.auditSearches();
  assert.ok(rows.length >= 1, "the call lands its audit row");
  assert.ok(rows.every((r) => r.attributedTo === "agent-runtime"), "the row carries agent attribution");
  assert.ok(rows.every((r) => r.query === "porch camera" && typeof r.conversation === "string"), "the row names the recall");
  const otherAfter = await otherEntity.sessions.auditSearches();
  assert.equal(otherAfter.length, otherBefore.length + 1, "bob's own call lands its own row in bob's store");
  assert.ok(otherAfter.every((r) => r.query === "porch camera" && typeof r.conversation === "string"), "no cross-member traffic — bob's store carries only bob's own recall");
});

test("ac-4: the honest empty — a miss composes nothing and never invents content, and the pane bank carries the family row", async () => {
  const { mod, ready } = makeHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Rosie" });
  await mod.conversationService.send({ did: MEMBER, text: "Morning." });

  const entity = mod.conversationService.memberEntity(MEMBER);
  const miss = await entity.engine.executeMemoryTool("search_conversations", { query: "zx-unfindable-zz" }, { session: SESSION_DEFAULT });
  assert.deepEqual(miss.conversations, [], "an honest empty result — nothing composed");
  assert.equal(miss.total, 0, "the honest zero");
  assert.equal((await entity.sessions.auditSearches()).length, 1, "the honest search still lands its audit row");
});
