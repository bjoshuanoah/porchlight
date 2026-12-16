// PORCH-172: sessions and forks — the full conversation model. A
// conversation IS a runtime session on the member's memory stream (one
// store; no parallel conversation store ever): the list is a projection
// over the runtime session index read through the memberBackend seam, the
// agent names a conversation at its first exchange (a member rename is
// never overridden), and every envelope names its conversation so arrival
// stays live across all of the member's conversations. History serving is
// page-bounded; nothing member-visible carries an endpoint address, token,
// or secret ref. PORCH-176: the fork is retired (topics are the branching
// surface of record — the service carries no fork path, historical origin
// rows render in place, and topic arrival rides the member-scoped fan-out).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import express from "express";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";
const ENDPOINT_URL = "http://10.0.0.5:11434";
const MEMBER_TOKEN = "tok-secret-token-value";

/** A streaming stub provider that records every call it settles. */
function streamingStub() {
  const calls = [];
  return {
    calls,
    provider: {
      name: "stub-local",
      providerClass: "local-server",
      complete: async (call) => {
        calls.push(call);
        if (typeof call.onToken === "function") {
          for (const delta of ["Hello", " from ", "your agent"]) call.onToken(delta);
        }
        return { text: "Hello from your agent", modelId: call?.modelId };
      },
    },
  };
}

/** A scripted provider: the naming call answers from a queue of replies. */
function scriptStub(replies, { streaming = [] } = {}) {
  const queue = [...replies];
  const calls = [];
  return {
    calls,
    name: "script-local",
    providerClass: "local-server",
    complete: async (call) => {
      calls.push(call);
      if (typeof call.onToken === "function") for (const delta of streaming) call.onToken(delta);
      return { text: queue.shift() ?? "(script ran dry)", modelId: call?.modelId };
    },
  };
}

/** Both conversation channels capture every event (the member's registry family). */
let fanout;

function multiSessionEmit() {
  fanout = [[], []];
  return (did, event) => {
    for (const session of fanout) session.push({ did, event });
  };
}

/** A hub with the full conversation wiring: member backend, fan-out registry, stub providers. */
async function setupHub({ providers, withAgent = true } = {}) {
  if (!providers) providers = streamingStub().provider;
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    inferenceProviders: { "local-server": providers, "native-mlx": { name: "stub-mlx", providerClass: "native-mlx", complete: async ({ modelId }) => ({ text: "native answered", modelId }) } },
  });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  if (withAgent) {
    await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  }
  return { hub, mod, profile };
}

/** The member-visible sweep (PORCH-165's family carries to every new surface). */
function assertMemberVisible(...payloads) {
  const text = payloads.map((payload) => JSON.stringify(payload ?? null)).join("\n");
  assert.equal(text.includes(ENDPOINT_URL), false, "member-visible data carried the endpoint address");
  assert.equal(text.includes(MEMBER_TOKEN), false, "member-visible data carried a token string");
  assert.equal(text.includes("credentialRef"), false, "member-visible data carried the secret-ref field name");
  assert.equal(text.includes("endpointRef"), false, "member-visible data carried the endpoint-ref field name");
  assert.equal(text.includes("serviceAddress"), false, "member-visible data carried the service-address field name");
}

/** The conversation projection of one member (the list of record). */
const conversations = (mod) => mod.conversationService.conversations(MEMBER).then((r) => r.conversations);

test("ac-1: two conversations, one store — each renders its own history from the member's runtime memory stream, arrival live across both", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const first = await service.conversations(MEMBER);
  assert.equal(first.conversations.length, 1, "the member's standing conversation is minted on the first read");
  assert.equal(first.conversations[0].id, "default");

  const created = await service.createConversation(MEMBER, {});
  const second = created.conversation;
  assert.match(second.id, /^s\d{6}-/, "a fresh conversation is a new session id");

  // Each conversation answers from its own session on the same stream.
  const turnA = await service.send({ did: MEMBER, text: "turn in the standing conversation", session: "default" });
  const turnB = await service.send({ did: MEMBER, text: "turn in the fresh conversation", session: second.id });
  const surfaceDefault = await service.conversationEntries(MEMBER, "default");
  const surfaceSecond = await service.conversationEntries(MEMBER, second.id);
  assert.ok(surfaceDefault.entries.some((e) => e.id === turnA.user.id));
  assert.ok(!surfaceDefault.entries.some((e) => e.id === turnB.user.id), "the standing conversation never renders the fresh one's rows");
  assert.ok(surfaceSecond.entries.some((e) => e.id === turnB.user.id));
  assert.ok(!surfaceSecond.entries.some((e) => e.id === turnA.user.id), "the fresh conversation starts with no standing history");

  // One stream of record: both readings live on the SAME member backend.
  const all = await service.surface(MEMBER);
  assertMemberVisible(first, surfaceDefault, surfaceSecond, all);

  // Live across conversations: the envelopes name their conversation, so the
  // member's subscribed sessions route each one's arrival (the registry fans
  // ONE did key to every session — each conversation renders its own).
  const types = fanout[0].map((row) => ({ type: row.event.type, session: row.event.session }));
  assert.ok(types.some((t) => t.type === "conversation.entry" && t.session === "default"));
  assert.ok(types.some((t) => t.type === "conversation.entry" && t.session === second.id));
  assert.ok(fanout[0].every((row) => row.did === MEMBER), "the fan-out key is the member's own did");
  assertMemberVisible(fanout[0], fanout[1]);
});

test("ac-1: the list is the runtime session index recent-first — activity reorders it, nothing else is invented", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  // The standing conversation mints on the list's first read; the creation
  // order of record needs real later stamps — a same-millisecond creation
  // and mint tie is an honest ordering ambiguity (latest stamp wins, then
  // the id tiebreak), so the clock rides forward before each creation.
  let rows = await conversations(mod);
  await new Promise((resolve) => setTimeout(resolve, 2));
  const a = (await service.createConversation(MEMBER, { label: "Thermostat" })).conversation;
  await new Promise((resolve) => setTimeout(resolve, 2));
  const b = (await service.createConversation(MEMBER, {})).conversation;
  rows = await conversations(mod);
  assert.deepEqual(rows.map((row) => row.id), [b.id, a.id, "default"], "recent-first by the session index (creation order)");
  // The reorder premise needs a real later activity stamp: a same-millisecond
  // touch and creation tie is an honest ambiguity (latest stamp wins, then
  // the index tiebreak), so the activity rides the clock forward.
  await new Promise((resolve) => setTimeout(resolve, 5));
  await service.send({ did: MEMBER, text: "wake the thermostat thread", session: a.id });
  rows = await conversations(mod);
  assert.equal(rows[0].id, a.id, "the member's activity in a.conversation stamps its list position");
  assertMemberVisible(rows);
});

test("ac-1 (PORCH-182): the list carries each conversation's last-message preview — one pass over the member's stream, no parallel read", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  await service.send({ did: MEMBER, text: "wake the thermostat thread", session: "default" });
  await service.send({ did: MEMBER, text: "another exchange", session: "default" });
  const rows = await conversations(mod);
  const standing = rows.find((row) => row.id === "default");
  // The preview is the conversation's last non-curation entry line (the
  // sidebar's last-message rendering rides the one store).
  assert.equal(standing.preview, "Hello from your agent", "the newest entry's line rides the row");
  // The empty conversation carries no preview field (nothing invented):
  const fresh = (await service.createConversation(MEMBER, {})).conversation;
  const rowsAfter = await conversations(mod);
  assert.equal(rowsAfter.find((row) => row.id === fresh.id)?.preview, undefined, "an empty conversation carries no preview");
  for (const row of rowsAfter) assertMemberVisible([row]);
});

test("ac-4 (PORCH-176): the fork is retired — the service carries no fork path, and historical origin rows render in place never rewritten", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  await service.send({ did: MEMBER, text: "opening exchange", session: "default" });
  await service.send({ did: MEMBER, text: "second exchange", session: "default" });
  await service.send({ did: MEMBER, text: "third exchange", session: "default" });
  const parentBefore = (await service.conversationEntries(MEMBER, "default")).entries;

  // The fork capability left the conversation service (the Nov 30 retirement
  // ruling of record; topics are the branching surface of record).
  assert.equal(typeof service.forkConversation, "undefined", "no fork capability rides the conversation service");

  // Historical origin rows — entries already carrying parent provenance
  // {session, entry} from PORCH-172's shipped machinery — are historical
  // stream content: they render in place, byte for byte, never rewritten.
  const entity = service.memberEntity(MEMBER);
  await entity.sessions.create({ id: "s000042-hist", origin: { session: "default", entry: parentBefore[0].id } });
  await entity.memory.append({
    role: "user",
    text: "a copy parked by a shipped fork",
    topic: "porch",
    session: "s000042-hist",
    origin: { session: "default", entry: parentBefore[0].id },
    count: false,
  });
  const historical = (await service.conversationEntries(MEMBER, "s000042-hist")).entries;
  assert.equal(historical.length, 1);
  assert.deepEqual(historical[0].origin ?? null, { session: "default", entry: parentBefore[0].id },
    "the historical provenance renders in place, untouched");

  const parentAfter = (await service.conversationEntries(MEMBER, "default")).entries;
  assert.deepEqual(parentAfter, parentBefore, "the parent renders byte-identical — append-only, nothing rewritten");
  assertMemberVisible(historical, parentAfter, parentBefore);
});

test("ac-3/ac-4 (PORCH-176): the fork path refuses fail-closed on the wire — the retired route refuses plain, creates nothing", async () => {
  // The source pins of record: the fork path rides the retired refusal —
  // never a fork capability — and the transport names the state 410.
  const routesSource = await readFile(new URL("../src/routes.js", import.meta.url), "utf8");
  assert.match(routesSource, /router\.post\("\/me\/conversations\/:id\/fork", member\.retiredFork\)/,
    "the fork path wires the retired refusal");
  assert.doesNotMatch(routesSource, /forkMemberConversation/, "the fork controller capability is gone from the routes");
  const controllerSource = await readFile(new URL("../src/controllers/member.controller.js", import.meta.url), "utf8");
  assert.match(controllerSource, /E_FORK_RETIRED/, "the refusal is a typed, plain-language state");
  assert.doesNotMatch(controllerSource, /forkConversation|throughEntryId/, "the controller never reaches a fork capability");
  const transportSource = await readFile(new URL("../src/controllers/transport.js", import.meta.url), "utf8");
  assert.match(transportSource, /E_FORK_RETIRED:\s*410/, "a fork call fails closed at the retired state");

  // And the wire lives up to the pins: an authenticated fork call refuses
  // with the typed code, nothing is created, the parent is untouched.
  const { mod: wired, hub } = await setupHub();
  const app = express();
  app.use(express.json());
  app.use("/agent", wired.api);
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
    const refusal = await call("/me/conversations/default/fork", {
      method: "POST", token: hub.sign(MEMBER), body: { throughEntryId: "e000000001" },
    });
    assert.equal(refusal.status, 410);
    assert.equal(refusal.body.code, "E_FORK_RETIRED");
    assert.ok(refusal.body.error.length > 0 && !JSON.stringify(refusal.body).includes("throughEntryId"),
      "the refusal renders plain language — no internals");
    assert.equal(typeof refusal.body.conversation, "undefined", "a refused fork call creates nothing");
    const list = await call("/me/conversations", { token: hub.sign(MEMBER) });
    assert.deepEqual(list.body.conversations.map((row) => row.id), ["default"],
      "the refused fork call minted no conversation");
    assert.ok(!JSON.stringify(hub).includes(ENDPOINT_URL), "the sweep keeps hub state clean");
  } finally {
    listener.close();
  }
});

test("ac-2 (PORCH-176): a topic arriving rides the member-scoped fan-out beside its session; a curation change rides topic-only", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const fresh = (await service.createConversation(MEMBER, {})).conversation.id;
  await service.send({ did: MEMBER, text: "the porch light flickers again", session: fresh });

  // The settled turn's topic arrives live: topic identity beside session
  // identity on the member's own did key (the fan-out is member-scoped).
  const topicRows = fanout[0].filter((row) => row.event.type === "conversation.topic");
  assert.ok(topicRows.some((row) => row.did === MEMBER && row.event.session === fresh && row.event.topic === "general"),
    "the turn's topic rode the wire with its session");
  assert.ok(topicRows.every((row) => row.did === MEMBER), "the fan-out key is the member's own did");
  assertMemberVisible(fanout[0], fanout[1]);

  // The member's remember changes the topic's carried state — the member's
  // other devices learn it live (a topic event with no session).
  fanout[0].length = 0;
  await mod.memberMemoryService.remember(MEMBER, "general");
  const curationRows = fanout[0].filter((row) => row.event.type === "conversation.topic");
  assert.deepEqual(curationRows.map((row) => [row.event.session ?? null, row.event.topic]), [[null, "general"]],
    "a curation change rides the topic wire topic-only");

  // A refused agent curation changed nothing — it emits nothing.
  fanout[0].length = 0;
  await mod.memberMemoryService.agentCuratedTopic({ did: MEMBER, topic: "general" });
  assert.equal(fanout[0].filter((row) => row.event.type === "conversation.topic" && row.event.session === null).length, 0,
    "a refused curation never rides the topic wire (nothing changed)");
});

test("ac-3: the agent names the conversation from its first exchange; the member's rename stands after", async () => {
  // The queue of record: the TURN answers first, the naming call composes
  // the plain-language name — both ride the one profile-routed seam.
  const naming = scriptStub(["Hello from your agent", "Porch lights plan"], { streaming: ["Hello", " from ", "your agent"] });
  const { mod } = await setupHub({ providers: naming });
  const service = mod.conversationService;
  const created = (await service.createConversation(MEMBER, {})).conversation;
  assert.equal(created.label, null, "a fresh conversation starts unnamed — the agent names it at the first exchange");

  await service.send({ did: MEMBER, text: "let's plan the porch lights", session: created.id });
  const named = (await conversations(mod)).find((row) => row.id === created.id);
  assert.equal(named.label, "Porch lights plan", "the naming call's plain-language reply is the label of record");
  // The naming call rode the member's profile-routed seam (same provider);
  // the naming prompt carries the conversation's own opening exchange.
  assert.ok(naming.calls.some((call) => call.memberId === MEMBER && call.messages?.[0]?.content?.includes("name a conversation")),
    "the naming call rides the profile router like any turn");

  // The member renames — the label of record becomes the member's choice.
  await service.renameConversation(MEMBER, created.id, "Weekend plans");
  const renamed = (await conversations(mod)).find((row) => row.id === created.id);
  assert.equal(renamed.label, "Weekend plans");
  // A later exchange NEVER overrides a member-set label.
  await service.send({ did: MEMBER, text: "another exchange here", session: created.id });
  assert.equal((await conversations(mod)).find((row) => row.id === created.id).label, "Weekend plans",
    "member-set labels are protected from agent naming");
  // Rename events ride the wire for every subscribed session of the member.
  assert.ok(fanout[0].some((row) => row.event.type === "conversation.label" && row.event.namedBy === "member" && row.event.label === "Weekend plans"), "the member rename broadcast rides the label envelope");
  assert.ok(fanout[0].some((row) => row.event.type === "conversation.label" && row.event.namedBy === "agent" && row.event.label === "Porch lights plan"), "the agent's naming broadcast rides the label envelope");
  assertMemberVisible(fanout[0]);
});

test("ac-3: a naming failure never errors the settled turn — the honest fallback names the conversation from the exchange's own words", async () => {
  const breaker = {
    name: "breaker",
    providerClass: "local-server",
    complete: async (call) => {
      if (call.messages?.[0]?.content?.includes("name a conversation")) {
        throw new Error("naming backend hiccup");
      }
      if (typeof call.onToken === "function") for (const delta of ["ok"]) call.onToken(delta);
      return { text: "the settled answer", modelId: call?.modelId };
    },
  };
  const { mod } = await setupHub({ providers: breaker });
  const service = mod.conversationService;
  const created = (await service.createConversation(MEMBER, {})).conversation;
  const turn = await service.send({ did: MEMBER, text: "what time is it, though?", session: created.id });
  assert.equal(turn.answer?.text, "the settled answer", "the turn settles regardless of the naming hiccup");
  const label = (await conversations(mod)).find((row) => row.id === created.id).label;
  assert.ok(label && label.startsWith("what time is it"), "the fallback names from the exchange's own words");
});

test("ac-4: history serving is page-bounded — the newest window first, hasMore honest, the before cursor pages back", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  for (const text of ["one", "two", "three", "four", "five"]) {
    await service.send({ did: MEMBER, text, session: "default" });
  }
  const newest = await service.conversationEntries(MEMBER, "default", { limit: 4 });
  assert.equal(newest.entries.length, 4);
  assert.deepEqual(newest.entries.map((e) => e.text), ["four", "Hello from your agent", "five", "Hello from your agent"],
    "the window is the NEWEST page of the conversation");
  assert.equal(newest.hasMore, true);
  assert.ok(!JSON.stringify(newest).includes(ENDPOINT_URL));

  const olderPage = await service.conversationEntries(MEMBER, "default", { limit: 10, before: newest.entries[0].id });
  assert.equal(olderPage.entries.length, 6, "the older page stops before the cursor");
  assert.equal(olderPage.hasMore, false, "no older page beyond the conversation's own history");
  assert.deepEqual(olderPage.entries.map((e) => e.text).filter((t) => t !== "Hello from your agent"), ["one", "two", "three"]);

  // A page bound is validation, plainly.
  await assert.rejects(
    () => service.conversationEntries(MEMBER, "default", { limit: 0 }),
    (error) => error.code === "E_VALIDATION",
  );
  // A foreign conversation is not on the member's stream — named, never guessed.
  await assert.rejects(
    () => service.conversationEntries(MEMBER, "s000999-nope", {}),
    (error) => error.code === "E_CONVERSATION_NOT_FOUND",
  );
});

test("ac-4: the send path and surfaces name their conversation — no member-visible secret anywhere on the new vertical", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const created = (await service.createConversation(MEMBER, { label: "Porch" })).conversation;
  const turn = await service.send({ did: MEMBER, text: "hi", session: created.id });
  assert.equal(turn.session, created.id, "the settled response names the conversation it rode");
  const read = await service.conversationEntries(MEMBER, created.id);
  assert.equal(read.session.id, created.id, "the page read names the conversation of record");
  const listed = await service.conversations(MEMBER);
  assert.equal(listed.agent.name, "Jarvis", "the list carries the agent's identity of record");
  assertMemberVisible(turn, read, listed, created);
});

test("ac-1/ac-6 (PORCH-183): a drift fork announces the new topic live through the member fan-out — the runtime's topic event rides the one channel of record", async () => {
  // A four-way pipeline double: the first windowed evaluation lands fork,
  // the titler names the new subject, the boundary scan-back relocates the
  // bleed-over rows.
  let driftEvals = 0;
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (call) => {
      const system = call.messages?.[0]?.content ?? "";
      if (system.startsWith("You are a conversation topic drift detector.")) {
        return { text: ++driftEvals === 1 ? '{"verdict": "fork"}' : '{"verdict": "continue"}' };
      }
      if (system.startsWith("You are a conversation topic titler.")) return { text: "Backyard Lights" };
      if (system.startsWith("You are a conversation topic boundary detector.")) return { text: '{"boundary": 10}' };
      if (system.startsWith("You are a whole-topic conversation auditor.")) return { text: '{"outcome": "continue"}' };
      if (system.startsWith("You write a topic's title and running summary")) return { text: "TITLE: Weekend Plans\nSUMMARY: the shed repaint decided." };
      return { text: "settled answer", modelId: "stub-model" };
    },
  };
  const { mod } = await setupHub({ providers: provider });
  const service = mod.conversationService;
  const created = (await service.createConversation(MEMBER, {})).conversation;
  for (let i = 0; i < 8; i++) {
    await service.send({ did: MEMBER, text: `the weekend plan part ${i}`, session: created.id });
  }
  // The pipeline cycle runs fire-and-forget after each settled turn (the
  // always-on cadence); this drives it once more against the member's one
  // runtime — the same engine the member's turns ride.
  await service.memberEntity(MEMBER).engine.driftCycle({ session: created.id });
  const forkRows = (fanout[0].concat(fanout[1])).filter((row) => row.event.type === "conversation.topic" && row.event.topic === "Backyard Lights");
  assert.ok(forkRows.some((row) => row.did === MEMBER && row.event.session === created.id),
    "the fork's new topic rode the member-scoped fan-out beside its session");
  assert.ok(forkRows.every((row) => row.did === MEMBER), "the fan-out key is the member's own did");
  assertMemberVisible(fanout[0], fanout[1]);
  // The topics of record already carry the forked subject (one store; the
  // re-read is what member surfaces do on arrival).
  const topics = (await mod.memberMemoryService.topics(MEMBER)).topics;
  assert.equal(topics.some((t) => t.topic === "Backyard Lights"), true, "the forked topic is on the member's topics of record");
  const prior = topics.find((t) => t.topic === "general") ?? topics.find((t) => t.topic.startsWith("weekend"));
  if (prior) assert.ok((await service.memberEntity(MEMBER).sessions.get(created.id)).activeTopic === "Backyard Lights");
});

test("the conversation gates hold on every new vertical: no agent, no conversations; no store, no fake", async () => {
  const { mod: gateless } = await setupHub({ withAgent: false });
  await assert.rejects(() => gateless.conversationService.conversations(MEMBER), (e) => e.code === "E_AGENT_REQUIRED");
  await assert.rejects(() => gateless.conversationService.createConversation(MEMBER, {}), (e) => e.code === "E_AGENT_REQUIRED");
  await assert.rejects(() => gateless.memberMemoryService.topics(MEMBER), (e) => e.code === "E_AGENT_REQUIRED");
  await assert.rejects(() => gateless.memberMemoryService.view(MEMBER), (e) => e.code === "E_AGENT_REQUIRED");
  await assert.rejects(() => gateless.conversationService.renameConversation(MEMBER, "default", "x"), (e) => e.code === "E_AGENT_REQUIRED");

  const storeless = makeAgentHub({
    admins: [ADMIN],
    conversationEmit: multiSessionEmit(),
    inferenceProviders: { "local-server": streamingStub().provider },
  }).mod;
  await storeless.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  await assert.rejects(() => storeless.conversationService.conversations(MEMBER), (e) => e.code === "E_STORE_NOT_CONFIGURED");
  await assert.rejects(() => storeless.conversationService.conversationEntries(MEMBER, "default", {}), (e) => e.code === "E_STORE_NOT_CONFIGURED");
  await assert.rejects(() => storeless.memberMemoryService.topics(MEMBER), (e) => e.code === "E_STORE_NOT_CONFIGURED");
});

/* ---- PORCH-215 (Dec 15, 2026 title laws): working-turn containment +
 * content-derived titles — the two live exemplars of record are permanent
 * CI fixtures ------------------------------------------------------------- */

test("ac-1/ac-4 (PORCH-215): the guided flow rides the member's live conversation — the session count never moves and a machinery-titled conversation cannot store or land on the list", async () => {
  // The scripted seam of record: the guided turn answers like the live
  // defect's flow exchange and the naming call returns the machinery title
  // verbatim — the exact chain that once minted "PERSONALITY SETUP AND
  // TESTING" onto the member's list.
  const naming = scriptStub(
    ["PERSONALITY-DRAFT-BEGINS\nVibe: Warm\nPERSONALITY-DRAFT-ENDS", "PERSONALITY SETUP AND TESTING"],
    { streaming: ["PERSONALITY-DRAFT-BEGINS\nVibe: Warm\nPERSONALITY-DRAFT-ENDS"] },
  );
  const { mod } = await setupHub({ providers: naming });
  const service = mod.conversationService;
  const standing = (await service.conversations(MEMBER)).conversations;
  const beforeCount = standing.length;

  // The member asks for the guided definition inside their live
  // conversation — one conversation pattern, never a separate container.
  await service.send({ did: MEMBER, text: "help me define my agent's personality", session: "default", guided: true });

  const entity = service.memberEntity(MEMBER);
  const rows = await entity.sessions.list();
  assert.equal(rows.length, beforeCount, "the guided flow minted no new session (working turns are contained)");
  const list = (await service.conversations(MEMBER)).conversations;
  assert.equal(list.length, beforeCount, "the conversation list gains nothing from a hub-initiated or guided turn");
  const machineRow = list.find((row) => typeof row.label === "string" && /personality setup and testing/i.test(row.label));
  assert.equal(machineRow, undefined, "no machinery-titled conversation rides the list — the write seam refused it");
  // The source exclusion refused the machinery reply at the write seam: the
  // conversation still names from its own exchange — the member's words, a
  // content-derived title (never the flow vocabulary).
  const labeled = list.find((row) => row.id === "default");
  assert.equal(labeled.label, "help me define my agent's personality", "the exchange's own words name the conversation — machinery text never does");
  assertMemberVisible(list, fanout[0]);
});

test("ac-2 (PORCH-215): the naming fallback carries the content-derived source exclusion too — a member line naming machinery vocabulary never stores either", async () => {
  const naming = scriptStub(["(the naming model answers machinery)", "PERSONALITY SETUP AND TESTING"], { streaming: ["ok"] });
  const { mod } = await setupHub({ providers: naming });
  const service = mod.conversationService;
  const created = (await service.createConversation(MEMBER, {})).conversation;
  // The member's own words are the exchange — but they carry the defect
  // class verbatim, so neither generated nor fallback writes.
  await service.send({ did: MEMBER, text: "PERSONALITY SETUP AND TESTING", session: created.id });
  const list = (await service.conversations(MEMBER)).conversations;
  const row = list.find((candidate) => candidate.id === created.id);
  assert.equal(row.label, null, "no title writes from machinery vocabulary — the label of record stays null");
});

test("ac-1 (PORCH-215): a hub turn with no live conversation falls quiet — the wake mints nothing, the scheduled fire refuses closed", async () => {
  const { mod } = await setupHub();
  const service = mod.conversationService;
  const entity = service.memberEntity(MEMBER);
  // No read that mints the standing default: the member has NEVER opened a
  // conversation — the pure "no live conversation" state.
  const before = await entity.sessions.list();
  assert.equal(before.length, 0, "the fixture starts with no session of any kind");

  const wake = await service.heartbeatTurn({ did: MEMBER, wakeId: "wake_p215", instruction: "Review your list." });
  assert.equal(wake.verdict, "quiet", "a hub turn with no conversation to ride falls quiet");
  assert.equal(wake.reported, false);
  assert.equal(wake.session, null, "no conversation was invented for the wake to ride");
  assert.equal((await entity.sessions.list()).length, 0, "the wake minted no session (the PERSONALITY SETUP AND TESTING mint class is retired)");

  await assert.rejects(
    () => service.scheduledTurn({ did: MEMBER, jobId: "job_p215", conversationId: null, instruction: "Run the nightly check." }),
    (e) => e.code === "E_CONVERSATION_NOT_FOUND",
  );
  assert.equal((await entity.sessions.list()).length, 0, "the scheduled fire refused closed and minted nothing");
});

test("ac-1 (PORCH-215): a scheduled fire without an originating conversation rides the member's most recent — never minting one", async () => {
  const { mod } = await setupHub({ providers: scriptStub(["scheduled reply"]) });
  const service = mod.conversationService;
  await service.conversations(MEMBER); // the standing conversation opens the member's context
  await new Promise((resolve) => setTimeout(resolve, 2));
  const second = (await service.createConversation(MEMBER, {})).conversation;
  const settled = await service.scheduledTurn({ did: MEMBER, jobId: "job_p215b", conversationId: null, instruction: "Run the nightly check." });
  assert.equal(settled.session, second.id, "the fire rode the most recent conversation");
  const entity = service.memberEntity(MEMBER);
  assert.equal((await entity.sessions.list()).length, 2, "the fire minted nothing (the two member-owned conversations stand)");
});
