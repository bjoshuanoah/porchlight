// PORCH-236: parallel conversations on per-conversation connections with
// severed-socket turn continuity. The per-conversation connection law of
// record (Brian, Dec 16, 2026: "each chat MUST be its own unique
// connection" / "I'm trying to start a new conversation while another
// conversation is going. unfortunately, it shows that it's still thinking.
// I need to be able to go back and forth."): conversations run in parallel,
// the send-during-turn steer is scoped to ITS conversation, a started turn
// runs and completes hub-side regardless of the member's actions, and the
// session-exit machinery composes around a mid-turn loop, never against it.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:p236";

/** A gate the test controls; whatever waits holds until released. */
function deferred() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

/**
 * A scripted provider that distinguishes the conversations by their member
 * text: every round that carries conversation A's opening words opens a
 * FIFO gate (each test round awaits its own signal) and holds; everything
 * else (conversation B, the post-turn steer leftover, trigger turns)
 * answers outright.
 */
function heldConversationProvider() {
  const holdsA = (call) => (call.messages ?? []).some((m) => typeof m?.content === "string" && m.content.includes("porch A hello"));
  const gates = [];
  const started = [];
  return {
    provider: {
      name: "scripted-p236",
      providerClass: "local-server",
      complete: async (call) => {
        if (!holdsA(call)) {
          if (typeof call.onToken === "function") call.onToken("B");
          return { text: "B answered", modelId: call.modelId };
        }
        const gate = deferred();
        const round = deferred();
        gates.push(gate);
        started.push(round);
        round.release();
        await gate.promise;
        return { text: "A answered", modelId: call.modelId };
      },
    },
    /** Resolves once the next held A round is inside the provider. */
    async nextRoundStarted() {
      for (let waited = 0; waited < 400; waited++) {
        const round = started.shift();
        if (round) {
          await round.promise;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("no held provider round was entered");
    },
    releaseRound() {
      gates.shift()?.release();
    },
  };
}

async function setupHub({ provider, emit = null } = {}) {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: emit ?? (() => {}),
    inferenceProviders: { "local-server": provider },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  return hub;
}

/** The member's second real conversation on their stream (PORCH-172), plus its id. */
async function secondConversation(mod) {
  const created = await mod.conversationService.createConversation(MEMBER, { label: "Second room" });
  return created.conversation.id;
}

test("ac-1: parallel conversations compose and send freely — conversation B's turn proceeds while A's runs, on its own connection", async () => {
  const scripted = heldConversationProvider();
  const captured = [];
  const { mod } = await setupHub({
    provider: scripted.provider,
    emit: (_did, event) => captured.push(event),
  });
  const secondId = await secondConversation(mod);

  // Conversation A's turn opens (session "default") and holds at its first
  // inference round.
  const turnA = mod.conversationService.converse({ did: MEMBER, text: "porch A hello" });
  await scripted.nextRoundStarted();

  // Conversation B composes and sends while A is in flight: B accepts, its
  // turn starts and proceeds on its OWN connection — never queued behind
  // A, never steered into A.
  const settledB = await mod.conversationService.converse({ did: MEMBER, text: "porch B hello", session: secondId });
  assert.equal(settledB.steered, undefined, "B's send is a parallel turn, never a steer into A's live turn");
  assert.equal(settledB.session, secondId, "B's settled turn landed in B");
  assert.ok(settledB.answer?.text === "B answered", "B's answer settled while A still runs");
  assert.equal(typeof settledB.turnId, "string", "B's turn minted its own turnId");

  // A is STILL mid-turn when B settled (parallel, not one-at-a-time).
  const probe = { done: false };
  turnA.then(() => { probe.done = true; }, () => { probe.done = true; });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(probe.done, false, "A's in-flight turn was unaffected by B's parallel turn");
  assert.equal(mod.conversationService.isMidTurn(MEMBER), true, "the member is mid-turn in A while B has already settled");

  scripted.releaseRound();
  const settledA = await turnA;
  assert.equal(settledA.session, "default", "A's settled turn landed in A");
  assert.ok(settledA.answer?.text === "A answered", "A's answer completed on its own connection");

  // ac-2's hub-side half: the TURN envelope routing carries the
  // conversation of record — each turn's envelopes name their own
  // conversation and never the other's words. (Topic lifecycle refreshes
  // carry their conversation of record only when the topic's rows name
  // one; they render nowhere as turn state.)
  for (const envelope of captured) {
    if (envelope.type === "conversation.topic" && (envelope.session ?? null) === null) continue;
    assert.ok(typeof envelope.session === "string" && envelope.session.length > 0, `the turn envelope (${envelope.type}) carries its conversation of record`);
  }
  const aTurnEvents = captured.filter((e) => e.session === "default");
  const bTurnEvents = captured.filter((e) => e.session === secondId);
  assert.ok(aTurnEvents.some((e) => e.type === "conversation.thinking"), "A's thinking rode A's envelopes");
  assert.ok(bTurnEvents.some((e) => e.type === "conversation.thinking"), "B's thinking rode B's envelopes");
  assert.equal(
    aTurnEvents.some((e) => e.entry?.text === "porch B hello") || bTurnEvents.some((e) => e.entry?.text === "porch A hello"),
    false,
    "no turn's entries land in the other conversation's envelopes (no cross-conversation bleed)",
  );
});

test("ac-1/ac-2: the send-during-turn steer is scoped to ITS conversation — a steer joins the live turn, another conversation opens its own", async () => {
  const scripted = heldConversationProvider();
  const { mod } = await setupHub({ provider: scripted.provider });
  const secondId = await secondConversation(mod);

  // A's turn holds at its first inference round (session "default").
  const turnA = mod.conversationService.converse({ did: MEMBER, text: "porch A hello" });
  await scripted.nextRoundStarted();

  // A send aimed at A's own conversation joins A's live turn (the steer,
  // unchanged for its own conversation).
  const steerAck = await mod.conversationService.converse({ did: MEMBER, text: "actually park it first" });
  assert.equal(steerAck.steered, true, "the send-during-turn steer joins its own conversation's live turn");
  assert.equal(steerAck.session, "default", "the steer names A's conversation");

  // A send aimed at conversation B while A runs is never a steer: it opens
  // B's own turn (the cross-conversation bleed and the one-at-a-time
  // limitation are retired together).
  const settledB = await mod.conversationService.converse({ did: MEMBER, text: "porch B hello", session: secondId });
  assert.equal(settledB.steered, undefined, "B's send opened B's own turn, never steered into A");
  assert.equal(settledB.session, secondId);
  assert.notEqual(settledB.turnId, steerAck.turnId, "B's turn is its own turn, never A's live turn");

  scripted.releaseRound();
  const settledA = await turnA;
  assert.ok(settledA.answer?.text === "A answered", "A completed on its own connection");

  // The steered note never sits lost: it drained at A's boundary or
  // landed as its own consecutive turn in A (PORCH-182's leftover path),
  // always in A's record.
  for (let waited = 0; waited < 40; waited++) {
    const rows = await mod.conversationService.conversationEntries(MEMBER, "default", {});
    if (rows.entries.some((entry) => entry.role === "user" && entry.text === "actually park it first")) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const aRows = await mod.conversationService.conversationEntries(MEMBER, "default", {});
  assert.ok(
    aRows.entries.some((entry) => entry.role === "user" && entry.text === "actually park it first"),
    "the steered note landed in A's record (drained or as its own turn)",
  );
});

test("ac-4: the stop names its conversation — parallel conversations stop their own turns, never each other's", async () => {
  const scripted = heldConversationProvider();
  const { mod } = await setupHub({ provider: scripted.provider });
  const secondId = await secondConversation(mod);

  // Conversation A holds at its first inference round.
  const turnA = mod.conversationService.converse({ did: MEMBER, text: "porch A hello" });
  await scripted.nextRoundStarted();

  // A stop aimed at conversation B (idle) stops nothing and is honest; A's
  // turn keeps running.
  const idleStop = mod.conversationService.stopTurn(MEMBER, secondId);
  assert.deepEqual(idleStop, { stopped: false }, "a stop for an idle conversation stops nothing");
  await new Promise((resolve) => setTimeout(resolve, 40));
  const probe = { done: false };
  turnA.then(() => { probe.done = true; }, () => { probe.done = true; });
  assert.equal(probe.done, false, "A's live turn ignored another conversation's stop");
  assert.equal(mod.conversationService.isMidTurn(MEMBER), true, "A's turn still runs after another conversation's idle stop");

  // The stop that names ITS conversation aborts it: the loop's stop
  // semantics settle it honestly (partial preserved, never an error).
  const named = mod.conversationService.stopTurn(MEMBER, "default");
  assert.equal(named.stopped, true, "the named conversation's stop is real");
  assert.equal(named.session, "default", "the stop named the conversation it stopped");
  scripted.releaseRound();
  const settledA = await turnA;
  assert.equal(settledA.stopped, true, "the aborted turn settled honestly through the abort seam");
  assert.equal(settledA.session, "default");

  // The plane's fallback (no conversation named) still addresses the
  // member's one live turn — the shipped stop call keeps working.
  const turnC = mod.conversationService.converse({ did: MEMBER, text: "porch A hello" });
  await scripted.nextRoundStarted();
  const legacy = mod.conversationService.stopTurn(MEMBER);
  assert.equal(legacy.stopped, true, "the sessionless fallback still addresses the live turn");
  scripted.releaseRound();
  const settledC = await turnC;
  assert.equal(settledC.stopped, true, "the fallback's turn settled stopped");
});

test("ac-6: the session-exit machinery composes around a mid-turn loop — sending in another conversation never interrupts A's loop", async () => {
  const scripted = heldConversationProvider();
  const { mod } = await setupHub({ provider: scripted.provider });
  const secondId = await secondConversation(mod);

  // A's turn holds mid-loop; the member "leaves" it by sending into B —
  // the send path's session-exit trigger (PORCH-178) fires for A's
  // conversation, fire-and-forget, while A's loop runs.
  const turnA = mod.conversationService.converse({ did: MEMBER, text: "porch A hello" });
  await scripted.nextRoundStarted();
  const settledB = await mod.conversationService.converse({ did: MEMBER, text: "porch B hello", session: secondId });
  assert.equal(settledB.session, secondId);

  // A's loop completes straight through the exit trigger: nothing paused,
  // nothing suspended, nothing abandoned — the settled answer lands in A.
  scripted.releaseRound();
  const settledA = await turnA;
  assert.ok(settledA.answer?.text === "A answered", "the mid-turn loop completed through the session-exit machinery");
  assert.equal(settledA.session, "default");

  // Both conversations' records stand in the one store, each its own.
  const aRows = await mod.conversationService.conversationEntries(MEMBER, "default", {});
  const bRows = await mod.conversationService.conversationEntries(MEMBER, secondId, {});
  assert.ok(aRows.entries.length >= 2, "A's settled turn is in A's store record");
  assert.ok(
    bRows.entries.some((entry) => entry.role === "user" && entry.text === "porch B hello"),
    "B's settled turn is in B's store record",
  );
  assert.equal(
    bRows.entries.some((entry) => entry.role === "user" && entry.text === "porch A hello"),
    false,
    "A's words never landed in B's record",
  );
});
