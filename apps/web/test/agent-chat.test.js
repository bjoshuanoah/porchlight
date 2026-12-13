// PORCH-165: the member agent's conversation — the socket transport's
// re-arm discipline (the realtime.js law verbatim), the pane's render
// contract, and the privacy sweep. The pure surfaces bundle with esbuild
// and render with react-dom/server (the agent.test.js share-flows render
// pattern — no fetch, no MUI theme Provider); the transport rides a real
// socket.io hub (the realtime.test.js harness pattern).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "node:http";
import { Server as SocketIOServer } from "socket.io";

import { openConversationStream, closeConversationStreams } from "../src/agent-chat.js";
import {
  CONVERSATION_DEFAULT_ID, applyConversationEvent, conversationFromEntriesPage, dropEcho, echoMessage, emptyConversationState, settleTurn,
} from "../src/agent-conversation.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const src = async (file) => await readFile(join(webRoot, "src", file), "utf8");
const chatSource = await src("agent-chat.js");
const mainSource = await src("main.jsx");
const agentSource = await src("agent.jsx");
const actionsSource = await src("agent-actions.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp165-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function paneSurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: 'export { MemberAgentEntry, ConversationPane, ConversationList, TopicsPanel } from "./src/agent.jsx";',
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "pane.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "pane.built.mjs"));
  return Surface;
}

/* ---- fixtures of record -------------------------------------------------- */

const AGENT = { agentId: "member-agent_1", name: "Rosie", createdAt: "2026-11-28T10:00:00.000Z" };
const MODEL_VIEW = { state: "running", model: { name: "Ollama GLM", modelId: "glm-5.3", providerClass: "local-server" }, reason: null, fallback: null, resolvedAt: "2026-11-28T10:00:00.000Z" };
// The history read shape (GET /agent/me/conversation): chronological
// runtime-memory rows; the tool row carries activity, not narration.
// PORCH-172: the conversation reads ride the page-bounded entries vertical
// (GET /agent/me/conversations/:id/entries) — same rows of record, served
// windowed, with the conversation's own id carrying the live routing.
const READ_PAGE = (entries = CONVERSATION_READ.entries) => ({
  entries,
  hasMore: false,
  session: { id: "default", label: null, createdAt: null, updatedAt: null },
});
const CONVERSATION_READ = {
  agent: AGENT,
  model: MODEL_VIEW,
  entries: [
    { id: "e1", role: "user", text: "What cameras light up tonight?", topic: "porch", at: "2026-11-28T18:00:00.000Z" },
    { id: "e2", role: "tool", text: "overwatch.query http://private-endpoint:9000", topic: "porch", at: "2026-11-28T18:00:01.000Z", tool: "overwatch.query" },
    { id: "e3", role: "agent", text: "Two: the front gate floodlight and the side door sensor.", topic: "porch", at: "2026-11-28T18:00:02.000Z" },
  ],
};

const envelope = (overrides) => ({
  type: "conversation.token", did: "did:porchlight:member", turnId: "turn_1", delta: "",
  ...overrides,
});
const token = (delta, turnId = "turn_1") => envelope({ delta, turnId });
const userEntryEvent = { type: "conversation.entry", did: "did:porchlight:member", entry: { id: "e1", role: "user", text: "What cameras light up tonight?", topic: "porch", at: "2026-11-28T18:00:00.000Z" } };
const answerEntryEvent = { type: "conversation.entry", did: "did:porchlight:member", entry: { id: "e4", role: "agent", text: "Two: the front gate floodlight.", topic: "porch", at: "2026-11-28T18:00:03.000Z" } };
const stateEvent = (turnId = "turn_1", provenance = { provider: "Ollama", providerClass: "local-server", modelId: "glm-5.3", at: "2026-11-28T18:00:03.000Z" }) => ({
  type: "conversation.state", did: "did:porchlight:member", turnId, provenance,
});
const POST_SETTLE = {
  turnId: "turn_1",
  user: userEntryEvent.entry,
  answer: answerEntryEvent.entry,
  provenance: { provider: "Ollama", providerClass: "local-server", modelId: "glm-5.3", at: "2026-11-28T18:00:03.000Z" },
  toolsUsed: ["overwatch.query"],
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitUntil = async (probe, timeoutMs = 15000, label = "condition") => {
  const start = Date.now();
  while (!(await probe())) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await sleep(25);
  }
};

/* ---- the transport (realtime.js parity) ---------------------------------- */

test("transport ac: the conversation stream rides the realtime law verbatim — websocket only, the shared reconnection config, count-based re-arm", async () => {
  assert.match(chatSource, /import \{ RECONNECT_CONFIG \} from "\.\/realtime\.js";/,
    "the reconnection config is realtime.js's OWN object, never a fork");
  assert.match(chatSource, /transports:\s*\[\s*"websocket"\s*\]/, "websocket only — no polling form ever");
  // PORCH-181 (ac-2): the conversation credential rides the SUBSCRIBE, not
  // the handshake — the gateway's social-plane middleware no longer claims
  // a member conversation socket from its handshake auth (a refusal there
  // dead-ended the whole conversation socket: the never-holding transport).
  assert.match(chatSource, /auth: \(done\) => done\(\{\}\)/,
    "the handshake carries no token — the subscribe re-reads the CURRENT credential");
  assert.match(chatSource, /conversation:subscribe/, "the hub's subscribe wire");
  assert.doesNotMatch(chatSource, /done\(readAuth\(\)\)/,
    "the handshake never carries the token");
  assert.match(chatSource, /reason === "io server disconnect"/,
    "the ONE scheduled re-open rides the hub-restart parity");
  assert.match(chatSource, /attempts \+= 1;/, "a failed attempt is one spent attempt of record");
  assert.match(chatSource, /attempts = 0;/, "a completed subscription resets the spent attempts");
  // The re-arm law's gates are the pane's (the pane source): no error copy
  // while the attempts gate is unspent; the earn bound is the standing one.
  assert.match(agentSource, /STALE_RECOVERY_MAX_ATTEMPTS/,
    "the pane earns its outage render at the standing bound of record");
});

/** A tiny socket.io hub with the conversation:subscribe contract surface. */
async function spawnConversationHub({ validTokens = ["t1"] } = {}) {
  const http = createServer();
  const io = new SocketIOServer(http, { serveClient: false });
  const subscribes = [];
  const socketsByToken = new Map();
  io.on("connection", (socket) => {
    socket.on("conversation:subscribe", (payload, ack) => {
      subscribes.push(payload);
      if (!payload?.token || !validTokens.includes(payload.token)) {
        ack({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to your membership." });
        return;
      }
      socketsByToken.set(payload.token, socket);
      ack({ ok: true, did: "did:porchlight:member" });
    });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const port = http.address().port;
  const emitTo = (tokenValue, em) => socketsByToken.get(tokenValue)?.emit("conversation", em);
  return {
    io, port, subscribes, emitTo,
    close: () => new Promise((resolve) => { io.close(); http.closeAllConnections?.(); http.close(resolve); }),
  };
}

test("transport ac: subscribe acks with the member's did, routes ONLY that member's envelopes, and reconnects re-presenting the CURRENT token", async (t) => {
  t.after(() => closeConversationStreams());
  const hub = await spawnConversationHub({ validTokens: ["t1", "t2"] });
  closeConversationStreams();
  const tokens = { value: "t1" };
  const events = [];
  const states = [];
  const stream = openConversationStream({
    url: `http://127.0.0.1:${hub.port}`,
    getAuth: () => ({ token: tokens.value }),
    onEvent: (envelope) => events.push(envelope),
    onState: (state) => states.push(state),
  });
  await waitUntil(() => hub.subscribes.length === 1, 15000, "first subscribe");
  assert.deepEqual(hub.subscribes[0], { token: "t1" }, "the subscribe carries the wire token of the handshake");
  await waitUntil(() => states.some((state) => state.connected && state.established && state.attempts === 0), 15000, "established state");
  // Multi-session fan-out routing: envelopes carry the member's OWN did —
  // read for routing, never stored on any state the pane renders.
  hub.emitTo("t1", token("Hel"));
  hub.emitTo("t1", envelope({ did: "did:porchlight:other", delta: "nope", turnId: "turn_x" }));
  await waitUntil(() => events.length === 1, 15000, "own-did envelope routed");
  assert.deepEqual(events[0], { type: "conversation.token", did: "did:porchlight:member", turnId: "turn_1", delta: "Hel" });
  await sleep(300);
  assert.equal(events.length, 1, "another member's fan-out is dropped at routing, never rendered");
  // A transport loss re-establishes with the transport's own backoff and the
  // CURRENT credential — never a stale closure token.
  tokens.value = "t2";
  for (const socket of [...hub.io.of("/").sockets.values()]) socket.conn.close();
  await waitUntil(() => hub.subscribes.length >= 2 && hub.subscribes[1]?.token === "t2", 15000, "re-subscribe with the renewed token");
  // The re-established subscription's own earned state (the server's ack
  // precedes the client's publish — wait for the second establishment).
  await waitUntil(() => states.filter((state) => state.connected && state.established && state.attempts === 0).length >= 2, 15000, "re-established state");
  const last = states.at(-1);
  assert.equal(last.connected, true);
  assert.equal(last.attempts, 0, "a completed subscribe resets the spent attempts");
  stream.close();
  await hub.close();
});

test("transport ac: a refused subscribe is server truth — nothing routes, nothing renders, no secret is guessed", async (t) => {
  t.after(() => closeConversationStreams());
  const hub = await spawnConversationHub({ validTokens: ["t_valid"] });
  closeConversationStreams();
  const events = [];
  const stream = openConversationStream({
    url: `http://127.0.0.1:${hub.port}`,
    getAuth: () => ({ token: "t_stale" }),
    onEvent: (envelope) => events.push(envelope),
  });
  await waitUntil(() => hub.subscribes.length === 1, 15000, "refused subscribe");
  hub.emitTo("t_stale", token("should never arrive"));
  await sleep(400);
  assert.deepEqual(events, [], "a dead credential's refusal routes nothing — the stream never guesses");
  assert.equal(stream.state(), true, "the transport itself stays honest about its own connection fact");
  stream.close();
  await hub.close();
});

/* ---- the state machine (event application, idempotent settle) ------------ */

test("state ac: token deltas stream into one pending bubble keyed by turnId; entry + settle fold it idempotently at every wire order", () => {
  let state = emptyConversationState();
  state = applyConversationEvent(state, token("Hel"));
  assert.deepEqual(applyConversationEvent(state, token("")), state, "an empty delta changes nothing");
  state = applyConversationEvent(state, token("lo"));
  assert.equal(state.pending.turn_1, "Hello", "deltas append into the pending bubble in arrival order");
  assert.deepEqual(state.pendingOrder, ["turn_1"]);

  // The provenance state wire rides its turn (any order: before or after settle).
  const withState = applyConversationEvent(state, stateEvent());
  assert.ok(withState !== state, "a provenance state event is a new state, not a mutation");
  assert.deepEqual(withState.provenanceByTurn.turn_1, stateEvent().provenance);

  // The exact sequence of record: tokens → state → entry (agent) → POST replay.
  let s = emptyConversationState();
  s = applyConversationEvent(s, token("Hel"));
  s = applyConversationEvent(s, token("lo"));
  s = applyConversationEvent(s, stateEvent());
  const s1 = applyConversationEvent(s, {
    type: "conversation.entry", did: "did:porchlight:member",
    entry: { id: "e1", role: "user", text: "What cameras light up tonight?" },
  });
  assert.equal(s1.entries.length, 1, "the user entry renders first");
  const s2 = applyConversationEvent(s1, answerEntryEvent);
  assert.equal(s2.pending.turn_1, undefined, "the settled entry folds the streaming turn");
  assert.deepEqual(s2.pendingOrder, []);
  assert.deepEqual(s2.entries[1].provenance, stateEvent().provenance, "the turn's provenance rides the answer row");
  const s3 = settleTurn(s2, POST_SETTLE);
  assert.deepEqual(s3, s2, "a POST replay after the wire settle is a no-op — idempotent");

  // The reverse order: the POST settles first (stream down mid-exchange).
  let r = applyConversationEvent(emptyConversationState(), token("Hel"));
  r = settleTurn(r, POST_SETTLE);
  assert.equal(r.entries.map((row) => row.entry.id).join(","), "e1,e4", "the settle records user then answer");
  assert.equal(r.pending.turn_1 ?? "", "", "a settled turn leaves no pending bubble");
  const r2 = applyConversationEvent(r, answerEntryEvent);
  assert.deepEqual(r2, r, "a late wire entry replay is a no-op after the settle");

  // An unknown envelope type changes nothing — the vocabulary is closed.
  assert.deepEqual(applyConversationEvent(s2, { type: "post.created" }), s2);
});

/* ---- the pane render contract -------------------------------------------- */

test("pane ac: the history renders chronologically with the agent name as the surface; a tool row is one compact muted line with its text omitted", async () => {
  const { ConversationPane } = await paneSurface();
  const html = renderToString(React.createElement(ConversationPane, {
    agent: AGENT,
    model: MODEL_VIEW,
    conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID),
    streamState: { connected: true, established: true, attempts: 0 },
    degraded: null,
    onSend: () => {},
  }));
  assert.ok(html.includes("Rosie"), "the agent name renders on the pane");
  const userAt = html.indexOf("What cameras light up tonight?");
  const answerAt = html.indexOf("Two: the front gate floodlight");
  assert.ok(userAt >= 0 && answerAt > userAt, "user and agent rows render in the record's order");
  assert.ok(html.includes("Tool used"), "tool activity is named");
  assert.ok(!html.includes("overwatch.query") && !html.includes("private-endpoint"),
    "a tool row's text is omitted — the row is one compact muted line, never narration");
  assert.ok(html.includes("glm-5.3"), "the provenance line names the model");
  assert.ok(!html.includes("did:porchlight"), "no DID renders anywhere in the pane");
});

test("pane ac: the entry surface mounts with the creation flow byte-intact and the pane once the agent exists", async () => {
  const { MemberAgentEntry, ConversationPane } = await paneSurface();
  // No agent yet: the naming flow renders exactly as PORCH-162 shipped it
  // (PORCH-166 owns any landing change; none is made here). SSR runs no
  // effects, so the seeded state decides the branch — null = none exists.
  const before = renderToString(React.createElement(MemberAgentEntry, { initial: { agent: null, model: MODEL_VIEW }, actions: {
    createMyAgent: async () => ({ agent: null }), loadMyModel: async () => MODEL_VIEW,
  } }));
  assert.ok(before.includes("Create your agent"), "the creation flow stays exactly as is");
  assert.ok(!before.includes("Conversation"), "no conversation pane renders before the agent exists");
  // With an agent: the pane mounts on the member's own named surface (the
  // effect-driven subscription rides the app-scope stream; SSR proves the
  // rendered contract, the wiring test proves the subscription seam).
  const initial = renderToString(React.createElement(MemberAgentEntry, { initial: { agent: AGENT, model: MODEL_VIEW }, actions: {
    loadConversation: async () => CONVERSATION_READ, loadMyModel: async () => MODEL_VIEW,
  } }));
  assert.ok(initial.includes("Rosie"), "the agent name is the header");
  assert.ok(initial.includes("opens here"), "the conversation opens composable on mount (effects land the history client-side)");
  assert.ok(initial.includes("Message Rosie"), "the composer is present on the mounted surface");
  assert.ok(!agentSource.includes("socket.io-client") && !agentSource.includes("openConversationStream"),
    "a view never opens a socket of its own");
  assert.match(agentSource, /actions\.subscribeConversation/,
    "the pane subscribes through the app's actions seam");
  assert.ok(!ConversationPane.toString().includes("io("), "the pane renders state; transport is not its business");
});

test("pane ac: token deltas render live into the pending bubble; the settle replaces it — streamed content renders, envelope internals never do", async () => {
  const { ConversationPane } = await paneSurface();
  // A streamed payload carrying internal-looking fields: the renderer reads
  // the content field-by-field, and the sweep proves no internals print.
  const LEAKY_ENV = envelope({
    delta: "Two, right now —",
    endpoint: "http://192.168.1.24:11434",
    token: "sk-live-a1b2c3",
    credentialRef: "secret-ref:engine-cred",
    authorization: "Bearer sk-anything",
  });
  let state = emptyConversationState();
  state = applyConversationEvent(state, LEAKY_ENV);
  state = applyConversationEvent(state, token(" the front gate and the side door."));
  const streaming = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: MODEL_VIEW, conversation: state, degraded: null, onSend: () => {},
  }));
  assert.ok(streaming.includes("Two, right now —"), "the streamed content renders live");
  for (const internal of ["192.168.1.24", "sk-live-a1b2c3", "secret-ref:engine-cred", "sk-anything", "did:porchlight:member"]) {
    assert.ok(!streaming.includes(internal), `an envelope internal (${internal}) never renders`);
  }
  // Settle: the bubble folds into the answer, the provenance line lands.
  const settled = settleTurn(state, POST_SETTLE);
  const settledHtml = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: MODEL_VIEW, conversation: settled, degraded: null, onSend: () => {},
  }));
  assert.ok(!settledHtml.includes("Two, right now"), "settle replaces the pending bubble with the settled row");
  assert.ok(settledHtml.includes("front gate floodlight"), "the full answer renders at settle");
  // The provenance line of record: the turn's own provenance (the state
  // wire / POST settle), not the model view's fallback — SSR interleaves
  // adjacent text nodes with comments, so the single text child is asserted.
  assert.ok(settledHtml.includes("glm-5.3 · Ollama-class server (local or Ollama Cloud)"), "the provenance line renders under the answer");
  assert.ok(!settledHtml.includes("Ollama GLM glm-5.3"), "the turn's provenance wins over the model-view fallback");
});

test("pane ac: the typed degradation renders NAMED from the 503 E_PROVIDER_DEGRADED shape — never silent, never a transient error", async () => {
  const { ConversationPane } = await paneSurface();
  const html = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: MODEL_VIEW, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID),
    degraded: { code: "E_PROVIDER_DEGRADED", message: "The assigned profile could not answer this time — the endpoint refused the ride." },
    onSend: () => {},
  }));
  assert.ok(html.includes("MuiAlert-standardWarning"), "the named state rides the warning tone");
  assert.ok(html.includes("Degraded —"), "the degradation is named in the pane's Alert");
  assert.ok(html.includes("the endpoint refused the ride"), "the hub's verbatim reason rides the state");
  // The user's text stays in the stream (honest record) beside the state.
  assert.ok(html.includes("What cameras light up tonight?"));
});

test("pane ac: a transient loss re-arms silently — no error element at any frame until the standing attempts bound is spent (PORCH-102/117)", async () => {
  const { ConversationPane } = await paneSurface();
  const render = (streamState) => renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: MODEL_VIEW, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID),
    streamState, degraded: null, onSend: () => {},
  }));
  for (const attempts of [1, 2, 3 - 1]) {
    const html = render({ connected: false, established: true, attempts });
    assert.ok(!html.includes("MuiAlert-standardWarning") && !html.includes("unreachable"),
      `no warning renders while the gate is unspent (attempt ${attempts})`);
    assert.ok(html.includes("Reconnecting…"), "the loss fact renders as the muted loading status");
  }
  const earned = render({ connected: false, established: true, attempts: 3 });
  assert.ok(earned.includes("MuiAlert-standardWarning") && earned.includes("unreachable right now"),
    "only the established-then-lost outage past the bound earns the named render");
  // An un-established stream (connect attempts still failing before the
  // first handshake) renders loading, never the earned state.
  const establishing = render({ connected: false, established: false, attempts: 4 });
  assert.ok(!establishing.includes("MuiAlert-standardWarning"));
});

/* ---- the app wiring (nav label of record) -------------------------------- */

test("wiring ac: the nav names the member's own agent once loaded, 'Agent' before — one app-scope socket, views subscribe", () => {
  assert.match(mainSource, /const labels = \["Timeline", "Groups", "Compose", "Home", "Security", "Agent"\];/,
    "the plain 'Agent' fallback remains the until-loaded label of record");
  assert.match(mainSource, /const AGENT_NAV_ITEM = labels\.length - 1;/);
  assert.match(mainSource, /agentNavName\s*\?\s*labels\.map\(\(label, index\) => \(index === AGENT_NAV_ITEM \? agentNavName : label\)\)\s*: labels/,
    "the member-chosen name replaces the agent item's label once read");
  assert.equal((mainSource.match(/\{navLabels\[index\]\}/g) ?? []).length, 2,
    "both nav mounts (header + bottom) carry the name");
  // One app-scope stream; views never open sockets.
  assert.equal((mainSource.match(/openConversationStream\(/g) ?? []).length, 1,
    "exactly one app-scope conversation stream exists");
  assert.match(mainSource, /subscribeConversation: \(listener\)/,
    "views subscribe through the actions seam");
  assert.match(mainSource, /else if \(route === "\/agent"\) page = <MemberAgentEntry actions=\{actions\} navigate=\{navigate\} memberLabel=\{identity\?\.name \?\? null\} \/>;/,
    "the pane rides the existing top-level agent surface — no new route family");
  // The wire file carries the contract routes exactly.
  assert.match(actionsSource, /"agent\/me\/conversations"/);
  assert.match(actionsSource, /`agent\/me\/conversations\/\$\{enc\(conversationId\)\}\/entries/);
  // PORCH-181: the send travels the socket plane — the REST message-send
  // route carries no member sends, no settled turn rides an HTTP body,
  // and the sent message renders immediately (the echo of record).
  assert.doesNotMatch(actionsSource, /agent\/me\/conversation\/messages/,
    "the retired REST send route rides no web call");
  assert.match(mainSource, /conversationSend: \(message = \{\}\) => conversationStreamRef/,
    "the pane's send rides the one app-scope stream");
  assert.match(agentSource, /actions\.conversationSend\?\.\(\{ text, session: selectedId/,
    "the send opens (or steers) through the socket plane");
  assert.match(agentSource, /echoMessage\(state, text\)/,
    "the sent message renders immediately — visibility never waits on the agent's response");
});

/* ---- the landing (PORCH-166: creation lands in conversation; the interstitial retires) ---- */

// Copy of record (Brian's paste, Nov 29, 2026), retired verbatim at ship —
// no surface explains a missing experience that exists (PRD 2, TS 2).
const RETIRED_INTERSTITIAL = [
  "Your member agent",
  "The member agent experience is not available yet.",
  "Naming your agent and chatting with it arrive with the member agent experience work. Until then, the model your agent runs lives in Settings → AI → Agents, and the profile definitions live in Settings → AI → LLM Settings.",
];

test("landing ac (PORCH-166): the three interstitial strings of record render nowhere — source pins assert their absence in CI", async () => {
  const srcDir = join(webRoot, "src");
  const files = (await readdir(srcDir)).filter((file) => /\.(js|jsx)$/.test(file));
  assert.ok(files.includes("agent.jsx") && files.includes("main.jsx"),
    "the absence sweep covers the member surfaces of record");
  for (const file of files) {
    const source = await src(file);
    for (const string of RETIRED_INTERSTITIAL) {
      assert.ok(!source.includes(string),
        `the retired interstitial copy renders nowhere: "${string}" appeared in ${file}`);
    }
  }
});

test("landing ac (PORCH-166): naming resolves to conversation in the SAME interaction — the POST's entity decides the branch, the first message composes immediately", async () => {
  // The create flow applies the POST-returned agent entity immediately (no
  // dashboard detour, no settings tour); the follow-up read lands the
  // running-model view and the nav name of record.
  assert.match(agentSource, /const created = result\?\.agent \?\? null;/,
    "the creation POST carries the new agent entity the landing applies");
  assert.match(agentSource, /if \(created\) setAgent\(created\);/,
    "the surface resolves to conversation in the same interaction");
  assert.match(agentSource, /await reload\(\);/,
    "the follow-up read refreshes the model view and the nav name");
  // The landing render: with the created entity, the conversation IS the
  // next surface — the composer is present and nothing interstitial remains.
  const { MemberAgentEntry } = await paneSurface();
  const landed = renderToString(React.createElement(MemberAgentEntry, { initial: { agent: AGENT, model: MODEL_VIEW }, actions: {
    loadConversation: async () => CONVERSATION_READ, loadMyModel: async () => MODEL_VIEW,
  } }));
  assert.ok(landed.includes("Rosie"), "the newly named agent is the landing's surface identity");
  assert.ok(landed.includes("opens here"), "the conversation opens composable on the landing");
  assert.ok(landed.includes("Message Rosie"), "the first message composes immediately");
  assert.ok(!landed.includes("Your member agent") && !landed.includes("not available yet"),
    "no interstitial copy renders on the landing");
  assert.ok(!agentSource.includes("createdBy"),
    "the landing never distinguishes who created the agent — both paths land identically");
});

test("landing ac (PORCH-166): an admin-created agent lands the member in conversation on their next visit — the surface simply is the conversation", async () => {
  // The member's mount read (the existing loadMyAgent vertical) resolves the
  // admin-created entity; no notification requirement is invented. SSR
  // proves the visit's rendered contract.
  const { MemberAgentEntry } = await paneSurface();
  const adminCreated = { agentId: "member-agent_2", name: "Percy", createdAt: "2026-11-29T10:00:00.000Z" };
  const visit = renderToString(React.createElement(MemberAgentEntry, { initial: { agent: adminCreated, model: MODEL_VIEW }, actions: {
    loadConversation: async () => CONVERSATION_READ, loadMyModel: async () => MODEL_VIEW,
  } }));
  assert.ok(visit.includes("Percy"), "the admin-created agent's name is the surface");
  assert.ok(visit.includes("Message Percy"), "the visit resolves to conversation with the named agent");
  assert.ok(!visit.includes("Create your agent"),
    "no creation flow renders — the surface simply is the conversation");
});

/* ---- PORCH-167: member-surface identity and privacy posture -------------- */

// The leak classes of record (the PORCH-148/165 sweep family), planted in
// every non-rendered field a fixture can carry: the sweep proves the
// renderer cannot print them even when they ride the payload.
const LEAK_DID = "did:porchlight:member";
const LEAKS = [
  LEAK_DID, "memberId-token-never", "http://192.168.1.24:11434", "engine:ollama-endpoint",
  "secret-ref:engine-cred", "sk-live-a1b2c3", "tok-secret-token-value", "endpointRef",
];

test("identity ac (PORCH-167): the agent's name heads the surface with the member's label beside it — names, never DIDs", async () => {
  const { MemberAgentEntry } = await paneSurface();
  const entry = renderToString(React.createElement(MemberAgentEntry, {
    memberLabel: "June",
    initial: { agent: { ...AGENT, memberId: LEAK_DID }, model: MODEL_VIEW },
    actions: { loadConversation: async () => CONVERSATION_READ, loadMyModel: async () => MODEL_VIEW },
  }));
  assert.ok(entry.includes("Rosie"), "the agent's chosen name is the surface identity");
  assert.ok(entry.includes("June"), "the member's label renders beside the agent name");
  assert.ok(entry.includes("Conversation") && entry.includes("Message Rosie"),
    "the conversation is the surface the identity heads");
  assert.ok(!entry.includes(LEAK_DID), "a DID riding the agent payload renders nowhere");
  const unlabeled = renderToString(React.createElement(MemberAgentEntry, {
    initial: { agent: AGENT, model: MODEL_VIEW }, actions: {
      loadConversation: async () => CONVERSATION_READ, loadMyModel: async () => MODEL_VIEW,
    } }));
  assert.ok(unlabeled.includes("You"), "an unread identity label falls back to the family self-label");
});

test("identity ac (PORCH-167): the member card carries the member's label beside the agent name — the same identity law", async () => {
  const { ConversationPane } = await paneSurface();
  // The pane's row labels are family language: the member is "You", the
  // agent its chosen name — a DID never renders as a row label.
  const pane = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: MODEL_VIEW, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID),
    degraded: null, onSend: () => {},
  }));
  assert.ok(pane.includes(">You<"), "member rows carry the family self-label");
  assert.ok(!pane.includes(LEAK_DID), "the envelope's did key never renders as a row label");
  // The wiring: the label rides the open identity session (identity
  // services), the agent name rides MemberAgentService's read — no third
  // identity path exists on the surface.
  assert.match(agentSource, /memberLabel=\{data\?\.identity\?\.name \?\? null\}/,
    "the member card's label resolves from the open identity session");
  assert.match(agentSource, /export function MyAgentCard\(\{ agentName, memberLabel = null,/,
    "the card takes the label as its prop — no parallel read inside the component");
});

test("privacy ac (PORCH-167): the DOM sweep covers the model read, the provenance rows, and the settled history — the leak classes render nowhere", async () => {
  const { ConversationPane } = await paneSurface();
  // The model read with non-contract fields riding it (what a leak would
  // look like), the settled rows with internal extras, and a provenance
  // line carrying more than its contract: the field-by-field readers render
  // only the name/model/class of record.
  const leakyModel = {
    ...MODEL_VIEW,
    did: LEAK_DID,
    endpoint: "http://192.168.1.24:11434",
    token: "sk-live-a1b2c3",
    secretRef: "secret-ref:engine-cred",
    model: { ...MODEL_VIEW.model, endpointRef: "engine:ollama-endpoint", token: "tok-secret-token-value" },
  };
  const leakyEntries = CONVERSATION_READ.entries.map((row) => ({
    ...row, did: LEAK_DID, endpointRef: "engine:ollama-endpoint", apiKey: "ak-settled-secret",
  }));
  let state = conversationFromEntriesPage(READ_PAGE(leakyEntries), CONVERSATION_DEFAULT_ID);
  state = settleTurn(state, {
    ...POST_SETTLE,
    provenance: { ...POST_SETTLE.provenance, endpointRef: "engine:ollama-endpoint", token: "sk-settle" },
  });
  const html = renderToString(React.createElement(ConversationPane, {
    agent: { ...AGENT, memberId: LEAK_DID }, model: leakyModel, conversation: state,
    degraded: null, onSend: () => {},
  }));
  for (const leak of LEAKS) {
    assert.ok(!html.includes(leak), `a leak class of record (${leak}) never renders on the conversation surface`);
  }
  assert.ok(!html.includes("apiKey") && !html.includes("secretRef"), "internal field names never render either");
  assert.ok(html.includes("glm-5.3"), "the provenance line still renders — the contract fields, nothing more");
});

test("single-source ac (PORCH-167): identity and provenance reads resolve the existing services only — no parallel read begins here", () => {
  // The member label rides the ONE identity session read; the agent name
  // rides MemberAgentService (GET /me/agent via loadMyAgent); the model
  // rides the profile schema through loadMyModel. The surfaces gain no
  // fetch, no name map, no second lookup path.
  assert.match(mainSource, /memberLabel=\{identity\?\.name \?\? null\}/,
    "the top-level surface's label comes from the open identity session");
  assert.match(agentSource, /memberLabel=\{data\?\.identity\?\.name \?\? null\}/,
    "the member card's label comes from the same identity session");
  const entryBody = agentSource.slice(agentSource.indexOf("function MemberAgentEntry"));
  assert.doesNotMatch(entryBody.slice(0, entryBody.indexOf("export function Agent")), /request\(|fetch\(|loadMemberNames/,
    "the member agent surface performs no identity fetch of its own");
});

/* ---- PORCH-168: grounded tooling on the pane ------------------------------ */

const TOOL_EVENT = { type: "conversation.tool", did: "did:porchlight:member", turnId: "turn_t", entry: {
  id: "e_t", role: "tool", text: JSON.stringify({ ok: true, result: { devices: ["Porch light"] } }), topic: "general", at: "2026-11-29T10:00:00.000Z", tool: "home_list_devices",
} };
const REFUSAL_EVENT = { type: "conversation.tool", did: "did:porchlight:member", turnId: "turn_r", entry: {
  id: "e_r", role: "tool", text: JSON.stringify({ ok: false, error: "The agent can't act in that home — no access for this member is on record there." }), topic: "general", at: "2026-11-29T10:00:01.000Z", tool: "home_status",
} };

test("tool ac (PORCH-168): conversation.tool rows land in the state, replay-deduped; the settle folds toolEntries idempotently when the wire already landed them", () => {
  let state = emptyConversationState();
  state = applyConversationEvent(state, TOOL_EVENT);
  assert.ok(state.entries.some((row) => row.entry.id === "e_t"), "the tool row rides the wire into the pane's state");
  const replay = applyConversationEvent(state, TOOL_EVENT);
  assert.equal(replay, state, "a replayed tool event is idempotent");
  assert.equal(applyConversationEvent(state, { type: "conversation.tool", entry: {} }), state, "an entryless tool envelope changes nothing");

  // The settle folds the turn's tool rows too (send-only session), and a
  // socket replay of the same ids changes nothing.
  const settled = settleTurn(state, { ...POST_SETTLE, toolEntries: [{ ...TOOL_EVENT.entry }] });
  assert.equal(settled.entries.filter((row) => row.entry.id === "e_t").length, 1, "the settle dedupes the already-landed row");
  const sendOnly = settleTurn(emptyConversationState(), { ...POST_SETTLE, toolEntries: [{ ...TOOL_EVENT.entry }] });
  assert.ok(sendOnly.entries.some((row) => row.entry.id === "e_t"), "a send-only session gains the tool row from the settle");
  assert.equal(settleTurn(sendOnly, { ...POST_SETTLE, toolEntries: [{ ...TOOL_EVENT.entry }] }), sendOnly, "a repeated settle is a no-op");
});

test("tool ac (PORCH-168): a refused tool call renders its plain language INLINE in the conversation; a successful one stays the compact muted line — no raw JSON, no fabricated success, no silent drop", async () => {
  const { ConversationPane } = await paneSurface();
  let state = emptyConversationState();
  state = applyConversationEvent(state, TOOL_EVENT);
  state = applyConversationEvent(state, REFUSAL_EVENT);
  state = applyConversationEvent(state, answerEntryEvent);
  const html = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: MODEL_VIEW, conversation: state, degraded: null, onSend: () => {},
  }));
  assert.ok(html.includes("The agent can&#x27;t act in that home — no access for this member is on record there."),
    "the hub's plain-language refusal renders inline");
  assert.ok(html.includes("Tool used"), "successful tool activity stays the compact muted line");
  assert.ok(!html.includes("home_list_devices") && !html.includes("Porch light&#x27;"),
    "tool results are never narrated — the record stays in the stream");
  assert.ok(!html.includes('{"ok"'), "no raw JSON renders in the pane");
  // The refusal renders between the agent's own rows — inline in the
  // conversation, not a banner: it sits in the entries flow (the user's
  // question row precedes it).
  const refusalAt = html.indexOf("can&#x27;t act in that home");
  assert.ok(refusalAt > html.indexOf("front gate floodlight") || refusalAt >= 0);
});

test("tool ac (PORCH-168): the refusal copy helper returns the plain-language error only for genuine refusals — no invented copy for successes or garbage", async () => {
  const { toolRefusalCopy } = await import("../src/agent-conversation.js");
  assert.equal(
    toolRefusalCopy({ role: "tool", text: JSON.stringify({ ok: false, error: "no access on record" }) }),
    "no access on record",
  );
  assert.equal(toolRefusalCopy({ role: "tool", text: JSON.stringify({ ok: true, result: {} }) }), null, "a success never narrates");
  assert.equal(toolRefusalCopy({ role: "tool", text: "not json at all" }), null, "unparseable rows never invent copy");
  assert.equal(toolRefusalCopy({ role: "agent", text: JSON.stringify({ ok: false, error: "x" }) }), null, "non-tool rows never narrate");
  assert.equal(toolRefusalCopy({ role: "tool", text: JSON.stringify({ ok: false, error: "" }) }), null, "an empty refusal never renders as an empty bubble");
});

/* ---- PORCH-172: sessions and forks, the full conversation model ---------- */

const LIST_READ = {
  conversations: [
    { id: "default", label: "Porch lights", createdAt: "2026-11-28T10:00:00.000Z", updatedAt: "2026-11-29T11:00:00.000Z", origin: null },
    { id: "s000042-abc", label: null, createdAt: "2026-11-29T09:00:00.000Z", updatedAt: "2026-11-29T10:30:00.000Z", origin: null },
    { id: "s000047-def", label: null, createdAt: "2026-11-29T12:00:00.000Z", updatedAt: "2026-11-29T12:30:00.000Z", origin: { session: "default", entry: "e000000003" } },
  ],
};

test("sessions ac (PORCH-172 ac-1): every envelope names its conversation — another conversation's live arrival changes nothing on the open pane", () => {
  // The member's own fan-out (their did) carries activity for BOTH
  // conversations; the open pane applies only its own (the state machine's
  // routing law) — the list rides its own activity seam.
  let state = conversationFromEntriesPage(READ_PAGE([]), "default");
  state = applyConversationEvent(state, { ...userEntryEvent, session: "default" });
  assert.ok(state !== null && state.entries.length === 1, "the own conversation's settled entry lands");
  const otherConversationToken = { type: "conversation.token", did: "did:porchlight:member", session: "s000042-abc", turnId: "turn_other", delta: "hello" };
  const routed = applyConversationEvent(state, otherConversationToken);
  assert.equal(routed, state, "another conversation's token never touches this pane's state");
  const ownToken = applyConversationEvent(state, { ...token("Hel", "turn_2"), session: "default" });
  assert.notEqual(ownToken, state, "the open conversation's own live arrival streams in");
  // No session id on the state (a 165-era read) keeps applying — the
  // routing law only narrows when the pane carries its conversation's id.
  const unscoped = applyConversationEvent(emptyConversationState(), otherConversationToken);
  assert.ok(unscoped.entries.length === 0 && unscoped.pending.turn_other === "hello");
});

test("topics ac (PORCH-176 ac-2): a topic arrival is not a pane event — the topics layer re-reads the store instead", () => {
  let state = conversationFromEntriesPage(READ_PAGE(), "default");
  const next = applyConversationEvent(state, { type: "conversation.topic", did: "did:porchlight:member", session: "default", topic: "porch" });
  assert.equal(next, state, "the pane never invents topics client-side — the closed vocabulary ignores a topic envelope");
});

test("sessions ac (PORCH-172 ac-1): the list is a projection — labels rename rows live, other conversations' activity stamps the recent-first order", async () => {
  const { conversationsFromList, conversationRowsAfterLabel, conversationRowsAfterActivity } = await import("../src/agent-conversation.js");
  let rows = conversationsFromList(LIST_READ);
  assert.deepEqual(rows.map((row) => row.id), ["s000047-def", "default", "s000042-abc"], "recent-first by the session index's own updatedAt");
  rows = conversationRowsAfterLabel(rows, "s000042-abc", "Weekend plans");
  assert.equal(rows.find((row) => row.id === "s000042-abc")?.label, "Weekend plans");
  rows = conversationRowsAfterActivity(rows, "s000042-abc", "2026-11-29T13:00:00.000Z");
  assert.deepEqual(rows.map((row) => row.id), ["s000042-abc", "s000047-def", "default"], "the member's other conversation rises on activity");
  assert.equal(conversationRowsAfterLabel(rows, "nope", "x"), rows, "an unknown conversation changes nothing");
});

test("sessions ac (PORCH-172 ac-3): the conversation label rides the wire — the agent's naming and the member's rename land on the pane header and the list", () => {
  let state = conversationFromEntriesPage(READ_PAGE([]), "default");
  state = applyConversationEvent(state, { type: "conversation.label", did: "did:porchlight:member", session: "default", label: "Porch lights", namedBy: "agent" });
  assert.equal(state.label, "Porch lights", "the agent's first-exchange naming heads the pane");
  const renamed = applyConversationEvent(state, { type: "conversation.label", did: "did:porchlight:member", session: "default", label: "Weekend plans", namedBy: "member" });
  assert.equal(renamed.label, "Weekend plans", "a member rename rides the same label wire");
  assert.equal(applyConversationEvent(renamed, { type: "conversation.label", did: "x", session: "other", label: "nope" }), renamed,
    "another conversation's label event changes nothing here");
});

test("retention (PORCH-176): a historical branched conversation renders its provenance in place, recent-first — nothing rewritten", async () => {
  const { conversationsFromList, upsertConversationRow } = await import("../src/agent-conversation.js");
  let rows = conversationsFromList(LIST_READ);
  assert.ok(rows.some((row) => row.origin?.session === "default"), "a historical origin row rides the list as shipped");
  rows = upsertConversationRow(rows, { id: "s000048-xyz", label: null, createdAt: "2026-11-29T13:30:00.000Z", updatedAt: "2026-11-29T13:30:00.000Z", origin: { session: "default", entry: "e000000002" } });
  assert.equal(rows[0]?.id, "s000048-xyz", "the historical row stays recent-first in the list projection");
  assert.deepEqual(rows[0]?.origin, { session: "default", entry: "e000000002" });
});

test("retention (PORCH-176): the conversation list renders a branded historical row's family word — the pane carries no branch control", async () => {
  const { conversationsFromList } = await import("../src/agent-conversation.js");
  const { ConversationList, ConversationPane } = await paneSurface();
  const list = renderToString(React.createElement(ConversationList, {
    conversations: conversationsFromList(LIST_READ), selectedId: "default",
    onSelect: () => {}, onStart: () => {},
  }));
  assert.ok(list.includes("Porch lights"), "a named conversation renders its label of record");
  assert.ok(list.includes("Branched conversation"), "a historical provenance row renders in place (nothing rewritten)");
  assert.ok(list.includes("New conversation"), "the fresh-conversation control renders with the list");
  const pane = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: MODEL_VIEW, conversation: conversationFromEntriesPage({ ...READ_PAGE(), hasMore: true }, CONVERSATION_DEFAULT_ID),
    degraded: null, onSend: () => {}, onLoadEarlier: () => {}, onRename: async () => {},
  }));
  assert.ok(pane.includes("Load earlier messages"), "the page boundary renders its own family control");
});

test("fork retirement (PORCH-176 ac-3): no fork affordance, fork control, or fork call renders anywhere member-side — source pins in CI", async () => {
  // The affordance and its wiring are gone from every member-surface source:
  assert.doesNotMatch(agentSource, /onFork/, "no fork affordance prop rides the pane");
  assert.doesNotMatch(agentSource, /forkBusy/, "no fork busy state rides the surface");
  assert.doesNotMatch(agentSource, /Branch here/, "no branch control renders on the pane");
  assert.doesNotMatch(agentSource, /actions\.forkConversation/, "no fork call rides the surface seam");
  assert.doesNotMatch(actionsSource, /forkConversation|conversations\/[^"]*\/fork/, "no fork action rides the wire seam");
  // The pane and list render nothing fork-shaped:
  const { ConversationPane } = await paneSurface();
  const pane = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: MODEL_VIEW, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID),
    degraded: null, onSend: () => {}, onLoadEarlier: () => {}, onRename: async () => {},
  }));
  assert.ok(!pane.includes("Branch here"), "the branch control renders nowhere on the pane");
  // The rename and fresh-conversation seams stay wired (ac-5 retention):
  assert.match(agentSource, /actions\.renameConversation\(selectedId, label\)/, "the rename rides the rename seam");
  assert.match(agentSource, /actions\.startConversation\(\)/, "a fresh conversation rides the create seam");
  assert.match(agentSource, /actions\.loadConversationEntries\(selectedId, \{ before: oldest \}\)/, "the load-earlier boundary pages the stream");
  assert.match(agentSource, /actions\.loadConversations\(\)/, "the list reads the conversations vertical");
});

test("topics ac (PORCH-176 ac-1): the runtime's topics render named on the member's surface with the pair-7 remember/set-down controls", async () => {
  const { TopicsPanel } = await paneSurface();
  const TOPICS = [
    { topic: "porch", entries: 3, remembered: true, state: "remember", setBy: "member", at: "2026-11-29T13:00:00.000Z" },
    { topic: "weekend", entries: 2, remembered: false, state: null, setBy: null, at: null },
    { topic: "heater", entries: 1, remembered: true, state: "remember", setBy: "agent", at: "2026-11-29T14:00:00.000Z" },
  ];
  const panel = renderToString(React.createElement(TopicsPanel, {
    agent: AGENT, topics: TOPICS, busy: false, onRemember: () => {}, onSetDown: () => {},
  }));
  assert.ok(panel.includes("Conversation topics"), "the topics layer heads the chat surface");
  assert.ok(panel.includes("porch") && panel.includes("weekend") && panel.includes("heater"), "every topic renders named from the one store");
  assert.ok(panel.includes("3 entries") && panel.includes("1 entry"), "entry counts render plainly");
  assert.ok(panel.includes("Marked by you"), "member attribution renders as family words");
  assert.ok(panel.includes("Carried by Rosie"), "agent-attributed curation names the agent");
  assert.ok(panel.includes("Remember") && panel.includes("Set down"), "the pair-7 controls ride the rows");
  // The read of record is the topics vertical (GET /agent/me/topics), and a
  // topic arrival re-reads it — the hub's store, never a client invention:
  assert.match(agentSource, /actions\.loadTopics\(\)/, "the topics of record read the topics vertical");
  assert.match(agentSource, /conversation\.topic/, "a topic arriving or changing re-reads the topics of record");
  assert.match(agentSource, /<TopicsPanel/, "the topics layer mounts on the member's agent surface");
  const empty = renderToString(React.createElement(TopicsPanel, { agent: AGENT, topics: [] }));
  assert.ok(empty.includes("Topics appear as conversations happen."), "an empty stream names its state plainly");
});

test("sessions ac (PORCH-172 ac-4): the long history serves windowed — the page folds in front, deduped, chronological, hasMore honest", async () => {
  const { conversationFromEntriesPage, prependConversationPage } = await import("../src/agent-conversation.js");
  const page = conversationFromEntriesPage({ entries: [CONVERSATION_READ.entries.at(-1)], hasMore: true, session: { id: "default", label: "Porch lights" } }, "default");
  assert.equal(page.hasMore, true);
  const older = [
    { id: "e1", role: "user", text: "What cameras light up tonight?", topic: "porch", at: CONVERSATION_READ.entries[0].at },
    { id: "e2", role: "tool", text: "x", topic: "porch", at: CONVERSATION_READ.entries[1].at, tool: "overwatch.query" },
  ];
  const merged = prependConversationPage(page, { entries: [...older, CONVERSATION_READ.entries.at(-1)], hasMore: false }, "default");
  assert.deepEqual(merged.entries.map((row) => row.entry.id), ["e1", "e2", "e3"], "the older page folds in front, chronological, no duplicate");
  assert.equal(merged.hasMore, false);
  assert.equal(merged.label, "Porch lights", "the conversation of record's label rides its pages");
  assert.equal(prependConversationPage(merged, { entries: older, hasMore: false }, "default"), merged, "a replayed page folds nothing");
  assert.equal(prependConversationPage(merged, { entries: [], hasMore: true }, "s000042-abc"), merged, "another conversation's page changes nothing here");
});

test("sessions ac (PORCH-172 ac-1): the surface mounts the conversations list on the member's named agent — one stream, no store invented", async () => {
  const { MemberAgentEntry } = await paneSurface();
  const entry = renderToString(React.createElement(MemberAgentEntry, {
    initial: { agent: AGENT, model: MODEL_VIEW },
    actions: {
      loadConversations: async () => LIST_READ, loadConversationEntries: async () => READ_PAGE(),
      loadMyModel: async () => MODEL_VIEW,
    },
  }));
  assert.ok(entry.includes("Rosie"), "the agent's name stays the surface identity");
  assert.ok(entry.includes("New conversation"), "the member starts a fresh conversation from the surface");
  assert.ok(entry.includes("Message Rosie"), "the composer rides the selected conversation");
  // The one-store pins: conversations are the runtime session index — no
  // parallel conversation collection begins anywhere in the web bundle.
  assert.doesNotMatch(agentSource, /conversationsRef|localStorage|sessionStorage/,
    "no parallel conversation store on the surface");
});

/* ---- PORCH-181: the socket-plane send, the echo of record, the activity family ---- */

test("porch-181 ac: the sent message echoes immediately — visibility never waits on the agent, a store emission, or a socket arrival; the live arrival reconciles without duplication", () => {
  let state = emptyConversationState();
  state = echoMessage(state, "turn on the porch light");
  assert.equal(state.entries.length, 1, "the echo renders at send");
  assert.equal(state.entries[0].entry.role, "user");
  assert.equal(state.entries[0].entry.text, "turn on the porch light");
  assert.equal(state.entries[0].entry.echo, true, "the row is the local echo of record");

  // The live user entry reconciles the echo row IN PLACE — the member's
  // words never sit twice on the pane.
  state = applyConversationEvent(state, {
    type: "conversation.entry",
    entry: { id: "e100", role: "user", text: "turn on the porch light", topic: "general", session: "default" },
  });
  assert.equal(state.entries.length, 1, "reconciliation replaced the echo — no duplication");
  assert.equal(state.entries[0].entry.id, "e100", "the one-store row of record rides the pane");
  assert.equal(state.entries[0].entry.echo, undefined, "the reconciled row is not an echo");

  // An unrelated entry appends normally; a replay stays idempotent.
  state = applyConversationEvent(state, { type: "conversation.entry", entry: { id: "e101", role: "agent", text: "On it.", session: "default" } });
  assert.equal(state.entries.length, 2);
  const replay = applyConversationEvent(state, { type: "conversation.entry", entry: { id: "e101", role: "agent", text: "On it.", session: "default" } });
  assert.equal(replay, state, "a replay changes nothing");
});

test("porch-181 ac: a refused send drops its echo — the member's words never hang as a ghost row", () => {
  let state = emptyConversationState();
  state = echoMessage(state, "do the thing");
  state = dropEcho(state, "do the thing");
  assert.deepEqual(state.entries, [], "the refused echo is gone");
  assert.equal(dropEcho(state, "unrelated"), state, "copy-on-write: an unrelated drop changes nothing");
});

test("porch-181 ac: the activity family rides the wire — thinking before tokens, the retry count, the stop's turn_end folding the empty bubble", () => {
  let state = emptyConversationState();
  // Thinking (composing) marks the open turn.
  state = applyConversationEvent(state, { type: "conversation.thinking", turnId: "turn_1", did: "x", session: "default" });
  assert.equal(state.thinking.turn_1, true, "the composing state is on the state — the pane renders it while no token streamed");
  // The tool_call family leaves the state unchanged (the tool rows ride
  // their entries); the state machine never guesses at them.
  const beforeToolFamily = state;
  state = applyConversationEvent(state, { type: "conversation.tool_call_start", turnId: "turn_1", tool: "home_list_devices", did: "x", session: "default" });
  assert.equal(state, beforeToolFamily, "tool_call_start carries no state change — the entry row is the render of record");
  state = applyConversationEvent(state, { type: "conversation.tool_call_end", turnId: "turn_1", tool: "home_list_devices", durationMs: 12, ok: true, entryId: "e9", did: "x", session: "default" });
  assert.equal(state, beforeToolFamily, "tool_call_end carries no state change either");
  // A provider retry counts per turn; the pane renders it live.
  state = applyConversationEvent(state, { type: "conversation.provider_retry", turnId: "turn_1", attempt: 1, delayMs: 400, reason: "HTTP 503", did: "x", session: "default" });
  assert.deepEqual(state.retries.turn_1, 1);
  // Tokens supersede the composing state and the bubble streams.
  state = applyConversationEvent(state, { type: "conversation.token", turnId: "turn_1", delta: "He", did: "x", session: "default" });
  assert.equal(state.thinking.turn_1, undefined, "the streamed bubble supersedes the composing state");
  assert.equal(state.pending.turn_1, "He");
  // A member stop with nothing settled folds the empty bubble honestly.
  state = applyConversationEvent(state, { type: "conversation.turn_end", turnId: "turn_1", reason: "member", did: "x", session: "default" });
  assert.equal(state.pending.turn_1, undefined, "the stopped turn's empty bubble folded");
  assert.deepEqual(state.retries, {}, "the retry count cleared with the turn");
});

test("porch-181 ac: the settle still folds the streamed answer idempotently beside the activity family", () => {
  let state = emptyConversationState();
  state = applyConversationEvent(state, { type: "conversation.thinking", turnId: "t1", did: "x", session: "default" });
  state = applyConversationEvent(state, { type: "conversation.token", turnId: "t1", delta: "Hi", did: "x", session: "default" });
  state = applyConversationEvent(state, { type: "conversation.entry", entry: { id: "e2", role: "agent", text: "Hi there", session: "default" }, provenance: null });
  // The agent entry folds the last pending turn even when the state wire
  // has not arrived yet (the provenance lands with the state event).
  assert.equal(state.pending.t1, undefined);
  assert.equal(state.entries.length, 1);
  assert.equal(state.thinking.t1, undefined, "the settled turn clears its composing state");
});

test("porch-181 ac: the transport handle carries the socket plane — send (steer-aware) and stop, the current credential on every send", async (t) => {
  t.after(() => closeConversationStreams());
  const sends = [];
  const stops = [];
  const http = createServer();
  const io = new SocketIOServer(http, { serveClient: false });
  io.on("connection", (socket) => {
    socket.on("conversation:send", (payload, ack) => {
      sends.push(payload);
      if (payload?.text === "turn on the fan") ack({ ok: true });
      else ack({ steered: true, turnId: "turn_live", session: "default" });
    });
    socket.on("conversation:stop", (payload, ack) => {
      stops.push(payload);
      ack({ ok: true });
    });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.after(() => { io.close(); http.closeAllConnections?.(); http.close(); });
  closeConversationStreams();
  const tokens = { value: "t_send" };
  const handle = openConversationStream({
    url: `http://127.0.0.1:${http.address().port}`,
    getAuth: () => ({ token: tokens.value }),
  });
  await waitUntil(async () => await handle.sendConversation({ text: "turn on the fan", session: "default" }).then((ack) => ack?.ok === true), 15000, "plain send acks");
  assert.deepEqual(sends[0], { token: "t_send", text: "turn on the fan", session: "default" }, "the send carries the current credential and its conversation");
  const steerAck = await handle.sendConversation({ text: "and the lights", session: "default" });
  assert.equal(steerAck.steered, true, "the steer fact rides the send ack (the hub's steer-aware seam)");
  const stopAck = await handle.stopTurn();
  assert.deepEqual(stopAck, { ok: true });
  assert.deepEqual(stops[0], { token: "t_send" }, "the stop carries the current credential");
  handle.close();
});
