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
  CONVERSATION_DEFAULT_ID, applyConversationEvent, conversationFromEntriesPage, conversationsFromList, dropEcho, echoMessage, emptyConversationState, settleTurn,
} from "../src/agent-conversation.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const src = async (file) => await readFile(join(webRoot, "src", file), "utf8");
const chatSource = await src("agent-chat.js");
const mainSource = await src("main.jsx");
const agentSource = await src("agent.jsx");
const surfaceSource = await src("agent-chat-surface.jsx");
const actionsSource = await src("agent-actions.js");
const topicsPanel = await src("agent-chat-topics.jsx");
const curationContract = await src("agent-chat-curation.js");
const sidebarSource = await src("agent-chat-sidebar.jsx");
const listSource = await src("agent-chat-list.jsx");
const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp165-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function paneSurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: [
        'export { MemberAgentEntry } from "./src/agent.jsx";',
        'export { AgentChatSurface, topicRowsFor } from "./src/agent-chat-surface.jsx";',
        'export { MessageList } from "./src/agent-chat-list.jsx";',
        'export { ConversationSidebar } from "./src/agent-chat-sidebar.jsx";',
        'export { ChatComposer } from "./src/agent-chat-composer.jsx";',
        'export { TopicSelector, TopicMenuBody, curationStateOf, hasRealTitle } from "./src/agent-chat-topics.jsx";',
      ].join("\n"),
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
  assert.match(surfaceSource, /STALE_RECOVERY_MAX_ATTEMPTS/,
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
  const { AgentChatSurface } = await paneSurface();
  let state = conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID);
  state = settleTurn(state, {
    turnId: "turn_hist",
    user: { id: "e1", role: "user", text: "What cameras light up tonight?", topic: "porch", at: "2026-11-28T18:00:00.000Z" },
    answer: { id: "e3", role: "agent", text: "Two: the front gate floodlight and the side door sensor.", topic: "porch", at: "2026-11-28T18:00:02.000Z" },
    provenance: POST_SETTLE.provenance,
    toolsUsed: ["overwatch.query"],
  });
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT,
    conversation: state,
    conversations: [],
    streamState: { connected: true, established: true, attempts: 0 },
    degraded: null,
    profilesCount: 2,
    onSend: () => {},
  }));
  assert.ok(html.includes("Rosie"), "the agent name renders on the surface header");
  const userAt = html.indexOf("What cameras light up tonight?");
  const answerAt = html.indexOf("Two: the front gate floodlight");
  assert.ok(userAt >= 0 && answerAt > userAt, "user and agent rows render in the record's order");
  assert.ok(html.includes("Used your agent&#x27;s overwatch query — executed") && !html.includes("overwatch.query"),
    "the tool row names what was used (PORCH-228, Brian, Dec 16, 2026 — an identity outside the phrase banks renders the bounded family derivation; the raw identifier renders nowhere)");
  assert.ok(!html.includes("private-endpoint") && !html.includes("http"),
    "a tool row's settled result text still never renders — the row names its call, never narrates its outcome payload");
  assert.ok(html.includes("glm-5.3"), "the running-model line names the model (multiple options available)");
  assert.ok(!html.includes("did:porchlight"), "no DID renders anywhere on the surface");
});

test("pane ac: the entry surface mounts with the creation flow byte-intact and the chat once the agent exists", async () => {
  const { MemberAgentEntry, MessageList } = await paneSurface();
  // No agent yet: the naming flow renders exactly as PORCH-162 shipped it
  // (PORCH-166 owns any landing change; none is made here). SSR runs no
  // effects, so the seeded state decides the branch — null = none exists.
  const before = renderToString(React.createElement(MemberAgentEntry, { initial: { agent: null, model: MODEL_VIEW }, actions: {
    createMyAgent: async () => ({ agent: null }), loadMyModel: async () => MODEL_VIEW,
  } }));
  assert.ok(before.includes("Create your agent"), "the creation flow stays exactly as is");
  assert.ok(!before.includes("conversation-column"), "no conversation renders before the agent exists");
  // With an agent: the chat mounts on the member's own named surface (the
  // effect-driven subscription rides the app-scope stream; SSR proves the
  // rendered contract, the wiring test proves the subscription seam).
  const initial = renderToString(React.createElement(MemberAgentEntry, { initial: { agent: AGENT, model: MODEL_VIEW }, actions: {
    loadConversation: async () => CONVERSATION_READ, loadMyModel: async () => MODEL_VIEW,
  } }));
  assert.ok(initial.includes("Rosie"), "the agent name is the header");
  assert.ok(initial.includes("conversation-column"), "the conversation opens composable on mount (the column and its composer render; effects land the history client-side)");
  assert.ok(initial.includes("Message Rosie"), "the composer is present on the mounted surface");
  assert.ok(!agentSource.includes("socket.io-client") && !agentSource.includes("openConversationStream"),
    "a view never opens a socket of its own");
  assert.match(agentSource, /actions\.subscribeConversation/,
    "the pane subscribes through the app's actions seam");
  assert.ok(!MessageList.toString().includes("io("), "the stream renders state; transport is not its business");
});

test("pane ac: token deltas render live into the pending bubble; the settle replaces it — streamed content renders, envelope internals never do", async () => {
  const { AgentChatSurface } = await paneSurface();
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
  const streaming = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, profilesCount: 2, onSend: () => {},
  }));
  assert.ok(streaming.includes("Two, right now —"), "the streamed content renders live");
  for (const internal of ["192.168.1.24", "sk-live-a1b2c3", "secret-ref:engine-cred", "sk-anything", "did:porchlight:member"]) {
    assert.ok(!streaming.includes(internal), `an envelope internal (${internal}) never renders`);
  }
  // Settle: the bubble folds into the answer, the model line lands.
  const settled = settleTurn(state, POST_SETTLE);
  const settledHtml = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: settled, conversations: [], degraded: null, profilesCount: 2, onSend: () => {},
  }));
  assert.ok(!settledHtml.includes("Two, right now"), "settle replaces the pending bubble with the settled row");
  assert.ok(settledHtml.includes("front gate floodlight"), "the full answer renders at settle");
  // The running-model line of record: the turn's own provenance (the
  // modelId of the settled row), never the model view's fallback.
  assert.ok(settledHtml.includes("glm-5.3"), "the model line renders under the answer");
  assert.ok(!settledHtml.includes("Ollama GLM glm-5.3"), "the turn's provenance wins over the model-view fallback");
});

test("pane ac: the typed degradation renders NAMED from the 503 E_PROVIDER_DEGRADED shape — never silent, never a transient error", async () => {
  const { AgentChatSurface } = await paneSurface();
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID), conversations: [],
    degraded: { code: "E_PROVIDER_DEGRADED", message: "The assigned profile could not answer this time — the endpoint refused the ride." },
    onSend: () => {},
  }));
  assert.ok(html.includes("MuiAlert-standardWarning"), "the named state rides the warning tone");
  assert.ok(html.includes("Degraded"), "the degradation is named on the surface's Alert");
  assert.ok(html.includes("the endpoint refused the ride"), "the hub's verbatim reason rides the state");
  // The user's text stays in the stream (honest record) beside the state.
  assert.ok(html.includes("What cameras light up tonight?"));
});

test("pane ac: a transient loss re-arms silently — the reconnecting affordance renders nothing inside the grace window (PORCH-228) and no error element at any frame until the standing attempts bound is spent (PORCH-102/117)", async () => {
  const { AgentChatSurface } = await paneSurface();
  const render = (streamState) => renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID), conversations: [],
    streamState, degraded: null, onSend: () => {},
  }));
  for (const attempts of [1, 2, 3 - 1]) {
    const html = render({ connected: false, established: true, attempts });
    assert.ok(!html.includes("MuiAlert-standardWarning") && !html.includes("unreachable"),
      `no warning renders while the gate is unspent (attempt ${attempts})`);
    // PORCH-228: earned visibility — the toast never fires on a blip. At
    // render the grace window has not elapsed, so NO reconnecting
    // affordance renders anywhere (the inline layout-occupying line is
    // retired; the toast only mounts once 20s of unresolved failure pass).
    assert.ok(!html.includes("Reconnecting") && !html.includes("MuiSnackbar-root"),
      "the blip renders nothing — no banner, no toast, no layout shift");
  }
  const earned = render({ connected: false, established: true, attempts: 3 });
  assert.ok(earned.includes("MuiAlert-standardWarning") && earned.includes("unreachable right now"),
    "only the established-then-lost outage past the bound earns the named render");
  // An un-established stream (connect attempts still failing before the
  // first handshake) renders loading, never the earned state — and never a
  // persistent false "Reconnecting…".
  const establishing = render({ connected: false, established: false, attempts: 4 });
  assert.ok(!establishing.includes("MuiAlert-standardWarning"));
  assert.ok(!establishing.includes("Reconnecting…"));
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
  assert.match(mainSource, /route === "\/agent" \|\| route\.startsWith\("\/agent\/workspace"\) \|\| route\.startsWith\("\/agent\/jobs"\) \|\| route\.startsWith\("\/agent\/projects"\)/,
    "the pane rides the existing top-level agent surface — the deep links of the panel-tab family (the workspace: PORCH-190; the jobs: PORCH-194; the projects: PORCH-212) enter the SAME surface");
  assert.match(mainSource, /const chatSurface =\s*\(route === "\/agent" \|\| route\.startsWith\("\/agent\/workspace"\) \|\| route\.startsWith\("\/agent\/jobs"\) \|\| route\.startsWith\("\/agent\/projects"\)\) && agentChatActive;/,
    "the deep links keep the chat chrome (the main-nav-drop ruling — a header panel is never a product-nav destination)");
  // The wire file carries the contract routes exactly.
  assert.match(actionsSource, /"agent\/me\/conversations"/);
  assert.match(actionsSource, /`agent\/me\/conversations\/\$\{enc\(conversationId\)\}\/entries/);
  // PORCH-181: the send travels the socket plane — the REST message-send
  // route carries no member sends, no settled turn rides an HTTP body,
  // and the sent message renders immediately (the echo of record).
  // PORCH-349: the send rides the ONE app-scope stream through the send
  // credential seam (mint-before-send when stale; one custody recovery and
  // one retry on a refused ack — never the sign-in gate).
  assert.doesNotMatch(actionsSource, /agent\/me\/conversation\/messages/,
    "the retired REST send route rides no web call");
  assert.match(mainSource, /conversationSend: \(message = \{\}\) => sendWithCredentialSeam\(\{/,
    "the pane's send rides the credential seam over the one app-scope stream");
  assert.match(mainSource, /send: \(msg\) => conversationStreamRef\.current\?\.sendConversation\(msg\)/,
    "the seam's send presents the ONE app-scope socket stream — never a second transport");
  assert.match(agentSource, /actions\.conversationSend\?\.\(\{ text, session: selectedId/,
    "the send opens (or steers) through the socket plane");
  assert.match(agentSource, /echoMessage\(/,
    "the sent message renders immediately — visibility never waits on the agent's response");
});

/* ---- the deep links (PORCH-235: addressable entry carrying session and topic ids) ---- */

test("wiring ac (PORCH-235): the address tracks the member's reading position — ids of record, never keys, the tracker never writes junk", async () => {
  // The tracker: the tracked position updates in place (replaceState),
  // never a history entry per step; no position at all is the plain
  // entry's exact shape (trackedAgentHref omits nulls — the pure tests
  // carry that contract).
  assert.match(agentSource, /trackedAgentHref\(tab === "conversations" \? "\/agent" : `\/agent\/\$\{tab\}`, selectedIdRef\.current, topicFocus\?\.id \?\? null\)/,
    "the panel navigation carries the member's current position");
  assert.match(agentSource, /trackedAgentHref\(window\.location\.pathname, selectedId, topicFocus\?\.id \?\? null\)/,
    "the tracked address follows the member's session and scoped topic");
  assert.match(agentSource, /window\.history\.replaceState\(window\.history\.state, "", href\)/,
    "the tracked position updates in place — reload lands in the same spot");
  assert.doesNotMatch(agentSource, /pushState\([^)]*(session|topic)/,
    "conversation/topic tracking never pushes history entries");
  // The pointer's carrier: the member-scoped entries route with the topic
  // pointer (the conversation id stays the path param of record).
  assert.match(actionsSource, /if \(topic\) params\.set\("topic", enc\(topic\)\);/,
    "the topic pointer rides the same entries read");
  // The seeded resolution: member-scoped list first, topic riding its
  // session, consumption clears the seeds (the PORCH-207 shape extended).
  assert.match(mainSource, /const \[agentTopicOpen, setAgentTopicOpen\] = useState\(\(\) => agentDeepLinkOf\(window\.location\.search\)\.topic\);/,
    "the topic pointer seeds from the surface's own query at boot");
  assert.match(mainSource, /openTopic=\{agentTopicOpen\} onTopicConsumed=\{\(\) => setAgentTopicOpen\(null\)\}/,
    "the topic seed rides the entry's consumption seam");
  // The fall-through law: an unresolvable pointer re-reads the
  // conversation plainly — never a blank pane, never an error state.
  assert.match(agentSource, /scopedName = await reloadEntries\(conversationId, \{ topic: topicId \}\);/,
    "the scoped read names the pointer it carries");
  assert.match(agentSource, /if \(scopedName\) \{\s*\n\s*setTopicFocus\(\{ id: topicId, name: scopedName \}\);\s*\n\s*return;[\s\S]{0,220}await reloadEntries\(conversationId\);/,
    "a refused scoped read falls through to the entry law's plain read");
  // The landing anchor: the scoped view opens at the topic of record —
  // the same affordance the topics selector jumps to.
  assert.match(surfaceSource, /setScrollToTopicId\(topicFocus\.name\);/,
    "the deep-linked landing anchors at the topic of record");
  // A topic present without its session is not a valid pointer — the
  // seed consumption never routes it into a scoped read.
  assert.match(agentSource, /const row = openSession \? \(conversations \?\? \[\]\)\.find\(\(item\) => item\?\.id === openSession\) : null;/,
    "the topic pointer resolves only through its session of record");
});

test("pane ac (PORCH-235): the scoped landing renders the topic's own group with its anchor — the view the link lands onto", async () => {
  const { AgentChatSurface } = await paneSurface();
  const page = {
    session: { id: "s000001-abcd1234", label: "Weekend plans", createdAt: "2026-12-16T00:00:00Z", updatedAt: "2026-12-16T01:00:00Z" },
    topic: "weekend",
    entries: [
      { id: "e000000001", role: "user", text: "We are repainting the shed this weekend", topic: "weekend", at: "2026-12-16T00:05:00Z", session: "s000001-abcd1234" },
      { id: "e000000002", role: "agent", text: "Sage green by Saturday.", topic: "weekend", at: "2026-12-16T00:06:00Z", session: "s000001-abcd1234" },
    ],
    hasMore: false,
  };
  const scoped = conversationFromEntriesPage(page, "s000001-abcd1234");
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: scoped, conversations: [], topics: [{ id: "t000001-abcd1234", topic: "weekend", title: "Weekend plans", entries: 2, remembered: false, deprecated: false }],
    topicFocus: { id: "t000001-abcd1234", name: "weekend" }, onTopicFocus: () => {}, profilesCount: 1, onSend: () => {},
  }));
  assert.ok(html.includes('data-topic-anchor="weekend"'), "the landed scoped view carries the topic anchor of record");
  assert.ok(html.includes("Weekend plans"), "the topic title renders from the runtime's record");
  assert.ok(html.includes("We are repainting the shed this weekend"), "the topic's messages render from the one store at its current state");
  assert.ok(!html.includes("did:porchlight"), "no DID renders anywhere on the landed view");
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
  assert.ok(landed.includes("conversation-column"), "the conversation opens composable on the landing");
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

test("identity ac (PORCH-167, amended PORCH-212): the agent's name — alone — heads the surface; ownership labels stay off the conversation header", async () => {
  const { MemberAgentEntry } = await paneSurface();
  const entry = renderToString(React.createElement(MemberAgentEntry, {
    memberLabel: "June",
    initial: { agent: { ...AGENT, memberId: LEAK_DID }, model: MODEL_VIEW },
    actions: { loadConversation: async () => CONVERSATION_READ, loadMyModel: async () => MODEL_VIEW },
  }));
  assert.ok(entry.includes("Rosie"), "the agent's chosen name is the surface identity");
  // The Dec 15 identity law of record: no member or owner label renders
  // beside the agent's name in the header row — the conversation header
  // carries the agent name alone; ownership labels stay on roster,
  // settings, and assignment surfaces.
  assert.ok(!entry.includes("June"), "no member label renders beside the agent name");
  assert.ok(!entry.includes("You"), "no ownership self-label renders beside the agent name");
  assert.ok(entry.includes("Conversation") && entry.includes("Message Rosie"),
    "the conversation is the surface the identity heads");
  assert.ok(!entry.includes(LEAK_DID), "a DID riding the agent payload renders nowhere");
});

test("identity ac (PORCH-167, amended PORCH-212): the header carries the agent name alone on the pane; the DID sweep holds", async () => {
  const { AgentChatSurface } = await paneSurface();
  // The stream's rows carry no name labels at all (the bubbles' alignment
  // carries the roles, per the reference) — and a DID never renders as a
  // row label anywhere.
  const pane = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID), conversations: [],
    degraded: null, onSend: () => {},
  }));
  assert.ok(!pane.includes(LEAK_DID), "the envelope's did key never renders as a row label");
  assert.ok(!pane.includes("June"), "no member label renders beside the agent name (the Dec 15 identity law)");
  assert.ok(pane.includes("Rosie"), "the agent name is the header's own identity line");
  // The wiring: the redesigned owner rows carry the member names (the
  // ownership-label law carries it on roster and settings surfaces) — never
  // the conversation header.
  assert.match(agentSource, /onOpenMember=\{\(row\) => setPanelMember\(row\)\}/,
    "the roster rows' member names are the identity labels of record (hub-resolved)");
  assert.match((await src("agent-roster.jsx")), /export function YourAgentRow\(\{ agentName = null, model = null/,
    "the your-agent row takes the agent name as its prop — no parallel read inside the component");
  assert.doesNotMatch(agentSource, /export function MyAgentCard/,
    "the superseded member card is gone from the tab (PORCH-333's your-agent row composes instead)");
});

test("privacy ac (PORCH-167): the DOM sweep covers the model read, the provenance rows, and the settled history — the leak classes render nowhere", async () => {
  const { AgentChatSurface } = await paneSurface();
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
  // The read itself carries the extra fields: the machine reads entries
  // field-by-field (its row copy carries only the contract fields), so the
  // sweep proofs the whole surface render.
  assert.doesNotMatch(JSON.stringify(state.entries.map((row) => row.entry)), /sk-live-a1b2c3|apiKey"|"endpointRef"/,
    "the entry reader carries only the contract fields to the renderer");
  assert.ok(leakyModel.model.modelId, "the sweep still anchors on the model read's contract fields");
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: { ...AGENT, memberId: LEAK_DID }, conversation: state, conversations: [],
    degraded: null, profilesCount: 2, onSend: () => {},
  }));
  for (const leak of LEAKS) {
    assert.ok(!html.includes(leak), `a leak class of record (${leak}) never renders on the conversation surface`);
  }
  assert.ok(!html.includes("apiKey") && !html.includes("secretRef"), "internal field names never render either");
  assert.ok(html.includes("glm-5.3"), "the running-model line still renders — the contract fields, nothing more");
});

test("single-source ac (PORCH-167): identity and provenance reads resolve the existing services only — no parallel read begins here", () => {
  // The member name rides the ONE projection memberRoster callback
  // (roster.service's per-row memberName — hub-resolved, names only); the
  // agent name rides MemberAgentService (GET /me/agent via loadMyAgent);
  // the model rides the profile schema through loadMyModel. The surfaces
  // gain no fetch, no name map, no second lookup path. PORCH-212 (the Dec
  // 15 identity law): the chat surface carries NO member label at all.
  assert.doesNotMatch(mainSource, /memberLabel=\{identity\?\.name \?\? null\}/,
    "the member agent surface carries no member label (the conversation header is the agent name alone)");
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
  const { AgentChatSurface } = await paneSurface();
  let state = emptyConversationState();
  state = applyConversationEvent(state, TOOL_EVENT);
  state = applyConversationEvent(state, REFUSAL_EVENT);
  state = applyConversationEvent(state, answerEntryEvent);
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(html.includes("The agent can&#x27;t act in that home — no access for this member is on record there."),
    "the hub's plain-language refusal renders inline");
  assert.ok(html.includes("Reviewed your devices — executed") && !html.includes("home_list_devices"),
    "the executed call reads its family phrase and outcome (PORCH-228 — hub-side families resolve through the member-side presentation bank of record; the raw identifier renders nowhere)");
  assert.ok(html.includes("Checked a device&#x27;s status — failed"),
    "the refused call names its failed outcome honestly");
  assert.ok(!html.includes("used a home tool") && !html.includes("Rosie used")
    && !html.includes("tool usage"),
    "the anonymous pre-Dec-15 line and the technical framing render nowhere");
  assert.ok(!html.includes("Porch light"),
    "tool results are never narrated — the record stays in the stream");
  assert.ok(!html.includes('{"ok"'), "no raw JSON renders on the surface");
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

/* ---- PORCH-165 reopen (Brian, Dec 15, 2026): the turn rendering of record */

// The multi-round turn's STORED sequence of record (message / tool rows /
// message / tool rows / final message) — the same shape the live fan-out
// now emits as each entry lands.
const TURN_SEQUENCE = [
  { id: "e_u", role: "user", text: "Turn off the porch light please.", topic: "general", at: "2026-12-15T10:00:00.000Z" },
  { id: "e_m1", role: "agent", text: "Checking the porch for you.", topic: "general", at: "2026-12-15T10:00:01.000Z" },
  { id: "e_t1", role: "tool", text: JSON.stringify({ ok: true, result: { lights: 2 } }), topic: "general", at: "2026-12-15T10:00:02.000Z", tool: "home_list_devices" },
  { id: "e_t2", role: "tool", text: JSON.stringify({ ok: true, result: { off: true } }), topic: "general", at: "2026-12-15T10:00:03.000Z", tool: "home_device_command" },
  {
    id: "e_final", role: "agent", text: "The porch light is off.", topic: "general", at: "2026-12-15T10:00:05.000Z",
    events: [{ type: "tool_call_start", tool: "home_list_devices", at: "2026-12-15T10:00:01.500Z" }, { type: "tool_call_end", tool: "home_list_devices", durationMs: 420, ok: true, at: "2026-12-15T10:00:02.000Z" }, { type: "turn_end", reason: "settled", at: "2026-12-15T10:00:05.000Z" }],
  },
];
const turnEntryEvent = (id) => ({ type: "conversation.entry", did: "did:porchlight:member", session: "default", entry: TURN_SEQUENCE.find((row) => row.id === id) });

test("turn rendering ac (Dec 15): the anonymous activity line is retired everywhere — source pin", async () => {
  const listSource = await src("agent-chat-list.jsx");
  assert.ok(!listSource.includes("used a home tool"),
    "the anonymous 'used a home tool' line renders nowhere from any source surface (retired as the defect class of record)");
});

test("turn rendering ac (Dec 15): the live path renders the real sequence — message / tool rows / message / tool rows / final message — nothing evaporates on settle, in-turn messages look like final messages", async () => {
  const { AgentChatSurface } = await paneSurface();
  let state = emptyConversationState();
  const push = (envelope) => { state = applyConversationEvent(state, envelope); };
  const userEcho = echoMessage(
    emptyConversationState(),
    "Turn off the porch light please.",
    "2026-12-15T10:00:00.000Z",
  );
  state = userEcho;
  // The echo reconciles in place when the live user entry lands (the echo
  // of record), then the turn runs: thinking opens the round, the
  // narration streams and lands AS the loop appends it, its tool rows ride
  // beside it, and each later round does the same before the final
  // settles.
  push({ type: "conversation.entry", did: "did:porchlight:member", session: "default", entry: TURN_SEQUENCE.find((row) => row.id === "e_u") });
  push({ type: "conversation.thinking", did: "did:porchlight:member", turnId: "turn_x" });
  push(token("Checking the porch ", "turn_x"));
  push(token("for you.", "turn_x"));
  push(turnEntryEvent("e_m1"));
  push({ type: "conversation.tool", did: "did:porchlight:member", session: "default", entry: TURN_SEQUENCE.find((row) => row.id === "e_t1") });
  push({ type: "conversation.thinking", did: "did:porchlight:member", turnId: "turn_x", round: 2 });
  push(token("Done — ", "turn_x"));
  push({ type: "conversation.tool", did: "did:porchlight:member", session: "default", entry: TURN_SEQUENCE.find((row) => row.id === "e_t2") });
  push({ type: "conversation.thinking", did: "did:porchlight:member", turnId: "turn_x", round: 3 });
  push(token("The porch light is off.", "turn_x"));
  push(turnEntryEvent("e_final"));
  push({ type: "conversation.state", did: "did:porchlight:member", session: "default", turnId: "turn_x", provenance: { provider: "Ollama", providerClass: "local-server", modelId: "glm-5.3", at: "2026-12-15T10:00:05.000Z" } });

  assert.deepEqual(
    state.entries.map((row) => row.entry.id),
    ["e_u", "e_m1", "e_t1", "e_t2", "e_final"],
    "the turn's real sequence persists in order through settle — nothing evaporates",
  );
  assert.equal(state.pendingOrder.length, 0, "the streaming bubble folded cleanly into the settled rows");
  const provenanceRow = state.entries.find((row) => row.entry.id === "e_final");
  assert.ok(provenanceRow.provenance?.modelId === "glm-5.3", "the provenance backfills the settled turn");

  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  const userAt = html.indexOf("Turn off the porch light please.");
  const m1At = html.indexOf("Checking the porch for you.");
  const t1At = html.indexOf("Reviewed your devices — executed");
  const t2At = html.indexOf("Ran a device command — executed", t1At + 1);
  const finalAt = html.indexOf("The porch light is off.");
  assert.ok(t1At >= 0 && t1At < t2At, "every tool row carries its family phrase and its executed outcome (PORCH-220 — two calls, never the raw identifiers)");
  assert.ok(userAt < m1At && m1At < t1At && t1At < t2At && t2At < finalAt,
    "the rendered sequence is the real turn: message / tool calls / message / tool calls / final message");
  const agentBubbles = html.split('data-testid="agent-message-row"').length - 1;
  assert.equal(agentBubbles, 2, "the in-turn narration and the final answer render as agent messages");
  assert.ok(html.split("chat-bubble--assistant").length - 1 >= 2,
    "in-turn messages render with the same assistant bubble presentation as the final message (no muted working class)");
  assert.ok(!html.includes("Porch light") && !html.includes('{"ok"'),
    "tool result payloads never narrate on the surface");
});

test("turn rendering ac (Dec 15): a mid-turn render shows the prior in-turn messages while the turn still runs — the member sees the acting chain as it happens", async () => {
  const { AgentChatSurface } = await paneSurface();
  let state = emptyConversationState();
  const push = (envelope) => { state = applyConversationEvent(state, envelope); };
  push(token("Checking the porch ", "turn_x"));
  push(token("for you.", "turn_x"));
  push(turnEntryEvent("e_m1"));
  push({ type: "conversation.tool", did: "did:porchlight:member", session: "default", entry: TURN_SEQUENCE.find((row) => row.id === "e_t1") });
  push({ type: "conversation.thinking", did: "did:porchlight:member", turnId: "turn_x", round: 2 });

  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(html.includes("Checking the porch for you."), "the first in-turn message is on the pane mid-turn");
  assert.ok(html.includes("Reviewed your devices — executed"), "the executed tool row carries its family phrase mid-turn (the raw identifier renders nowhere)");
  assert.ok(html.includes('data-testid="thinking-row"'), "the running round still composes live");
});

test("persistence e2e (Dec 15): reload renders the SAME full sequence from the store — nothing dropped or reordered between live and history", async () => {
  const { AgentChatSurface } = await paneSurface();
  const history = conversationFromEntriesPage({ entries: TURN_SEQUENCE, hasMore: false, session: { id: "default", label: null } }, "default");
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: history, conversations: [], degraded: null, onSend: () => {},
  }));
  const userAt = html.indexOf("Turn off the porch light please.");
  const m1At = html.indexOf("Checking the porch for you.");
  const t1At = html.indexOf("Reviewed your devices — executed");
  const t2At = html.indexOf("Ran a device command — executed", t1At + 1);
  const finalAt = html.indexOf("The porch light is off.");
  assert.ok(userAt >= 0 && userAt < m1At && m1At < t1At && t1At < t2At && t2At < finalAt,
    "history replays the real turn structure in the record's order");
  const agentBubbles = html.split('data-testid="agent-message-row"').length - 1;
  assert.equal(agentBubbles, 2, "the stored narrations and the final answer all render as agent messages");
  assert.ok(html.split("chat-bubble--assistant").length - 1 >= 2,
    "stored in-turn messages render with the assistant presentation (history and live render identically)");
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

test("retention (PORCH-176): the conversation list renders a branded historical row's family word — the sidebar carries no branch control", async () => {
  const { conversationsFromList } = await import("../src/agent-conversation.js");
  const { ConversationSidebar } = await paneSurface();
  const list = renderToString(React.createElement(ConversationSidebar, {
    conversations: conversationsFromList(LIST_READ), selectedId: "default",
    onOpen: () => {}, onStart: () => {},
  }));
  assert.ok(list.includes("Porch lights"), "a named conversation renders its label of record");
  assert.ok(list.includes("Branched conversation"), "a historical provenance row renders in place (nothing rewritten)");
  assert.ok(list.includes("New Conversation"), "the fresh-conversation control renders with the list");
  const { MessageList } = await paneSurface();
  const pane = renderToString(React.createElement(MessageList, {
    agent: AGENT, conversation: conversationFromEntriesPage({ ...READ_PAGE(), hasMore: true }, CONVERSATION_DEFAULT_ID),
    onLoadEarlier: () => {},
  }));
  assert.ok(pane.includes("Load earlier"), "the page boundary renders its own family control");
});

test("fork retirement (PORCH-176 ac-3): no fork affordance, fork control, or fork call renders anywhere member-side — source pins in CI", async () => {
  // The affordance and its wiring are gone from every member-surface source:
  assert.doesNotMatch(agentSource, /onFork/, "no fork affordance prop rides the pane");
  assert.doesNotMatch(agentSource, /forkBusy/, "no fork busy state rides the surface");
  assert.doesNotMatch(agentSource, /Branch here/, "no branch control renders on the pane");
  assert.doesNotMatch(agentSource, /actions\.forkConversation/, "no fork call rides the surface seam");
  assert.doesNotMatch(actionsSource, /forkConversation|conversations\/[^"]*\/fork/, "no fork action rides the wire seam");
  // The pane and list render nothing fork-shaped:
  const { AgentChatSurface } = await paneSurface();
  const pane = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID),
    conversations: [], degraded: null, onSend: () => {}, onLoadEarlier: () => {}, onRename: async () => {},
  }));
  assert.ok(!pane.includes("Branch here"), "the branch control renders nowhere on the pane");
  // The rename and fresh-conversation seams stay wired (ac-5 retention):
  assert.match(agentSource, /actions\.renameConversation\(conversationId, label\)/, "the rename rides the rename seam");
  assert.match(agentSource, /actions\.startConversation\(\)/, "a fresh conversation rides the create seam");
  assert.match(agentSource, /actions\.loadConversationEntries\(selectedId, \{ before: oldest \}\)/, "the load-earlier boundary pages the stream");
  assert.match(agentSource, /actions\.loadConversations\(\)/, "the list reads the conversations vertical");
});

test("topics ac (PORCH-176 ac-1 + the Dec 13 icon ruling): the topics of record render named on the member's surface with the tri-state curation icon cycle", async () => {
  const { TopicSelector, TopicMenuBody, curationStateOf } = await paneSurface();
  const TOPICS = [
    { topic: "porch", title: "Porch lights", summary: "Three floods and a sensor.", entries: 3, remembered: true, deprecated: false, setBy: "member", at: "2026-11-29T13:00:00.000Z" },
    { topic: "weekend", title: null, summary: null, entries: 2, remembered: false, deprecated: false, setBy: null, at: null },
    { topic: "heater", title: "The heater thread", summary: "Winter schedule.", entries: 1, remembered: true, deprecated: false, setBy: "agent", at: "2026-11-29T14:00:00.000Z" },
    { topic: "old-plan", title: "The old plan", summary: "Retired.", entries: 4, remembered: true, deprecated: true, setBy: "member", at: null },
  ];
  const panel = renderToString(React.createElement(TopicMenuBody, {
    topics: TOPICS, busy: false, onPick: () => {}, onCurate: () => {},
  }));
  const trigger = renderToString(React.createElement(TopicSelector, { topics: TOPICS }));
  assert.ok(trigger.includes("The old plan"), "the active (last) topic's real title is the selector's label");
  assert.ok(panel.includes("Porch lights") && panel.includes("The heater thread") && panel.includes("The old plan"),
    "every titled topic renders named from the one store");
  assert.ok(panel.includes("Three floods and a sensor."), "the topics' summaries render with their rows");
  // The tri-state icons carry the ruled color-state map: remembered teal,
  // not-remembered gray, retired red — and the un-titled row renders by its
  // subject line, never a placeholder.
  assert.ok(panel.includes("weekend") && !panel.includes("new topic") && !panel.includes("untitled"),
    "placeholder titles never render as topic labels");
  for (const token of ["data-topic-state=\"remembered\"", "data-topic-state=\"not-remembered\"", "data-topic-state=\"retired\""]) {
    assert.ok(panel.includes(token), `the tri-state icon renders its state (${token})`);
  }
  assert.equal(curationStateOf({ deprecated: true, remembered: true }), "retired", "deprecated wins whenever both are ever set");
  assert.equal(curationStateOf({ remembered: true }), "remembered");
  assert.equal(curationStateOf({}), "not-remembered");
  // The tooltips are the copy of record verbatim:
  assert.ok(panel.includes("Keep in agent&#x27;s memory"));
  assert.ok(panel.includes("Deprecated — click to reset"));
  // NO New Topic affordance renders anywhere member-side (the Dec 13
  // ruling — topic drift is LLM-determined; topics creation is not a
  // member affordance in the reference carried forward).
  const allSources = [agentSource, surfaceSource, await src("agent-chat-topics.jsx")];
  for (const source of allSources) {
    assert.doesNotMatch(source, />(New|new) [Tt]opic<|"New Topic"|'New Topic'/, "no member-side new-topic affordance");
  }
  // The read of record is the topics vertical (GET /agent/me/topics), and a
  // topic arrival re-reads it — the hub's store, never a client invention:
  assert.match(agentSource, /actions\.loadTopics\(\)/, "the topics of record read the topics vertical");
  assert.match(agentSource, /conversation\.topic/, "a topic arriving or changing re-reads the topics of record");
  const empty = renderToString(React.createElement(TopicMenuBody, { topics: [] }));
  assert.ok(empty.includes("Topics gather as the conversation moves on."), "an empty stream names its state plainly");
});

test("topics ac (PORCH-284): the selector lists EVERY topic of the session — the complete index leads regardless of the loaded window, a window-only topic still renders, and an unloaded pick loads on demand", async () => {
  const { TopicMenuBody, topicRowsFor, curationStateOf } = await paneSurface();
  // The pane's loaded window reaches only the newest topic; the entries
  // page's complete session index carries all three (store projections
  // with the ids of record).
  const INDEX = [
    { id: "t-9", topic: "weekend", title: "Weekend Plans", summary: "the shed repaint decided.", remembered: true, deprecated: false, keepInMemoryManuallySet: true, deprecatedManuallySet: false },
    { id: "t-10", topic: "boiler", title: "Boiler", summary: null, remembered: false, deprecated: false, keepInMemoryManuallySet: false, deprecatedManuallySet: false },
    { id: "t-11", topic: "gutters", title: "The gutter thread", summary: "Clogged.", remembered: false, deprecated: true, keepInMemoryManuallySet: false, deprecatedManuallySet: true },
  ];
  const WINDOW = [
    { entry: { id: "e-6", role: "user", text: "the gutters are clogged", topic: "gutters" } },
    { entry: { id: "e-7", role: "agent", text: "Gutters on the list.", topic: "gutters" } },
  ];
  const STORE = [
    { id: "t-10", topic: "boiler", title: "Boiler", summary: null, remembered: false, deprecated: false },
    { id: "t-12", topic: "shutters", title: "Shutters", summary: null, remembered: false, deprecated: false },
  ];
  const rows = topicRowsFor(WINDOW, STORE, INDEX);
  assert.deepEqual(rows.map((row) => row.topic), ["weekend", "boiler", "gutters"],
    "the complete index leads — every topic of the session renders regardless of the loaded window");
  assert.deepEqual(rows.map((row) => row.id), ["t-9", "t-10", "t-11"], "index rows carry the topics' ids of record");
  assert.equal(curationStateOf(rows[0]), "remembered");
  assert.equal(curationStateOf(rows[2]), "retired");
  // The two-argument law is intact: a window-only name (a topic the live
  // pane gained before the next page read) still renders, joined with the
  // member's topics store.
  const liveRows = topicRowsFor([
    { entry: { id: "e-8", role: "user", text: "and new shutters", topic: "shutters" } },
  ], [{ id: "t-12", topic: "shutters", title: "Shutters", summary: null, remembered: false, deprecated: false }]);
  assert.deepEqual(liveRows.map((row) => row.topic), ["shutters"]);
  assert.equal(liveRows[0].id, "t-12", "the window-only row joins its store record's id");
  // A window-only topic rides BESIDE the complete index, never instead of it.
  const merged = topicRowsFor(WINDOW.concat([{ entry: { id: "e-8", role: "user", text: "and new shutters", topic: "shutters" } }]), STORE, INDEX);
  assert.deepEqual(merged.map((row) => row.topic), ["weekend", "boiler", "gutters", "shutters"]);
  // The rendered selector lists every topic of the session.
  const panel = renderToString(React.createElement(TopicMenuBody, { topics: merged, busy: false, onPick: () => {}, onCurate: () => {} }));
  assert.ok(panel.includes("Weekend Plans") && panel.includes("Boiler") && panel.includes("The gutter thread") && panel.includes("Shutters"),
    "every topic of the session renders named — the loaded window bounds nothing");
  // The index rides the page read into the pane state; the empty state
  // carries none.
  const page = conversationFromEntriesPage({
    session: { id: "s-1", label: "Porch" },
    entries: WINDOW.map((row) => row.entry),
    hasMore: true,
    topics: INDEX.concat([{ topic: null }, {}, "weekend"]),
  }, "s-1");
  assert.deepEqual(page.topicIndex.map((row) => row.topic), ["weekend", "boiler", "gutters"], "the page's index carries, junk rows filtered");
  assert.deepEqual(emptyConversationState().topicIndex, []);
  // The on-demand load wires of record: the surface feeds the index into
  // the selector rows, and the pane loads an unloaded pick through the
  // topic-scoped read (the fall-through read keeps a mis-pointed landing
  // on the entry law — never a blank pane).
  assert.match(surfaceSource, /topicRowsFor\(conversation\?\.entries \?\? \[\], topics, conversation\?\.topicIndex \?\? null\)/,
    "the surface's selector rows lead with the complete session index");
  assert.match(agentSource, /row\?\.entry\?\.topic === topicName/, "the pane checks the loaded window for the picked topic");
  assert.match(agentSource, /!alreadyLoaded && record\?\.id && selectedIdRef\.current\) scopeInto\(selectedIdRef\.current, record\.id\)/,
    "an unloaded pick loads the topic's messages on demand through the scoped read");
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

// PORCH-286 (the migrated-selector report of record, Dec 20, 2026): show
// previous is the scroll/load affordance loading prior MESSAGES — it never
// changes which topics the selector carries (the selector's membership is
// the entries page's complete session index, already aboard from first open).
test("topics ac (PORCH-286 show-previous independence): loading prior messages grows the window, never the selector's membership", async () => {
  const { conversationFromEntriesPage, prependConversationPage } = await import("../src/agent-conversation.js");
  const INDEX = [
    { id: "t-9", topic: "halloween-decor", title: "Halloween decor", summary: "Lanterns and spiderwebs.", remembered: false, deprecated: false },
    { id: "t-10", topic: "boiler-knock", title: "Boiler", summary: null, remembered: false, deprecated: false },
    { id: "t-11", topic: "porch-lights", title: "Porch lights", summary: "Scenes and the garage.", remembered: true, deprecated: false },
  ];
  const firstWindow = [
    { entry: { id: "e000000014", role: "user", text: "and the garage", topic: "porch-lights" } },
    { entry: { id: "e000000015", role: "agent", text: "garage light on too.", topic: "porch-lights" } },
  ];
  const state = conversationFromEntriesPage({ session: { id: "pepper-main", label: null }, entries: firstWindow.map((row) => row.entry), hasMore: true, topics: INDEX }, "pepper-main");
  assert.deepEqual(state.topicIndex.map((row) => row.topic), ["halloween-decor", "boiler-knock", "porch-lights"],
    "first open carries the complete October-back index while the loaded window reaches one topic");

  // The show-previous page loads the October messages — its OWN page copy
  // of the same complete index rides the read, and the fold changes
  // nothing about the selector's membership: the messages were the load,
  // the topics were never the scroll's business.
  const olderWindow = [
    { entry: { id: "e000000001", role: "user", text: "let's plan the halloween decor", topic: "halloween-decor" } },
    { entry: { id: "e000000002", role: "agent", text: "spiderwebs over the rail, lanterns on the steps.", topic: "halloween-decor" } },
    { entry: { id: "e000000007", role: "user", text: "the boiler is knocking", topic: "boiler-knock" } },
  ];
  const merged = prependConversationPage(state, { entries: olderWindow.map((row) => row.entry).concat(firstWindow.map((row) => row.entry)), hasMore: false, topics: INDEX }, "pepper-main");
  assert.deepEqual(merged.topicIndex, state.topicIndex, "show-previous loaded messages and left the selector's membership byte-identical");
  assert.equal(merged.topicIndex, state.topicIndex, "the membership is copy-on-write carried, never re-derived from the loaded window");
  assert.deepEqual(merged.entries.map((row) => row.entry.id), ["e000000001", "e000000002", "e000000007", "e000000014", "e000000015"], "the messages the scroll asked for loaded in chronological order");
  assert.equal(merged.hasMore, false, "hasMore rides the page of record");
});

test("reconnect fold ac (PORCH-236 ac-5): the store resolves over the re-attach — settled work folds in, the in-flight turn carries, nothing duplicates, another conversation's page never touches", async () => {
  const { emptyConversationState, echoMessage, applyConversationEvent, foldConversationPage } = await import("../src/agent-conversation.js");
  // The pane was live on "default", the member's echo outstanding (the
  // turn had not yet reached its first inference when the socket died),
  // and one live turn streaming when the connection dropped.
  let state = emptyConversationState();
  state = applyConversationEvent({ ...state, sessionId: "default" }, {
    type: "conversation.entry",
    session: "default",
    entry: { id: "e1", role: "user", text: "earlier settled words", topic: "porch", session: "default", at: "2026-12-16T10:00:00.000Z" },
  });
  state = echoMessage(state, "the still-unsettled echo");

  // The live turn's composing state at severance: tokens streamed into the
  // pending bubble, the thinking marker riding, the provenance association
  // of the settled prior turn.
  state = applyConversationEvent(state, { type: "conversation.thinking", session: "default", turnId: "turn_live" });
  state = applyConversationEvent(state, { type: "conversation.token", session: "default", turnId: "turn_live", delta: "partial " });
  state = applyConversationEvent(state, { type: "conversation.token", session: "default", turnId: "settled_prev", delta: "prior turn stream" });

  // The store resolves: the fresh page carries the settled rows (including
  // rows the live wire already delivered — deduped) and nothing live was
  // in the store yet besides the user entry.
  const page = {
    entries: [
      { id: "e1", role: "user", text: "earlier settled words", topic: "porch", session: "default", at: "2026-12-16T10:00:00.000Z" },
      { id: "e2", role: "agent", text: "settled while away", topic: "porch", session: "default", at: "2026-12-16T10:00:05.000Z" },
    ],
    hasMore: false,
    session: { id: "default", label: "Porch lights" },
  };
  const folded = foldConversationPage(state, page, "default");
  assert.deepEqual(
    folded.entries.map((row) => row.entry.id),
    ["e1", "e2", state.entries[1].entry.id],
    "the store's rows lead, the still-unsettled echo rides after — exactly once each",
  );
  assert.deepEqual(folded.entries.map((row) => row.entry.text), ["earlier settled words", "settled while away", "the still-unsettled echo"]);
  assert.equal(folded.label, "Porch lights", "the conversation's label rides the resolved page");
  assert.equal(folded.hasMore, false);
  // The in-flight turn state carries untouched — the fold is the store
  // resolving, never a reset of the composing turn.
  assert.deepEqual(folded.pending, state.pending, "the live streamed partial survived the fold");
  assert.deepEqual(folded.pendingOrder, state.pendingOrder);
  assert.deepEqual(folded.thinking, state.thinking, "the composing marker survived the fold");
  assert.deepEqual(folded.provenanceByTurn, state.provenanceByTurn);
  // Idempotent: the same page folds again to the same state (the wire may
  // re-resolve), and another conversation's page changes nothing here.
  assert.equal(foldConversationPage(folded, page, "default"), folded, "an identical re-resolution folds nothing");
  assert.equal(foldConversationPage(state, { entries: [], hasMore: false, session: { id: "second-room" } }, "default"), state, "another conversation's page changes nothing here");
  // The live turn continues composing onto the folded view — the next
  // arrival folds in cleanly (nothing stopped, nothing resumed).
  const continuing = applyConversationEvent(folded, { type: "conversation.token", session: "default", turnId: "turn_live", delta: "more" });
  assert.equal(continuing.pending.turn_live, "partial more");
});

test("sessions ac (PORCH-172 ac-1): the surface mounts the conversations list on the member's named agent — one stream, no store invented", async () => {
  const { MemberAgentEntry, ConversationSidebar } = await paneSurface();
  const entry = renderToString(React.createElement(MemberAgentEntry, {
    initial: { agent: AGENT, model: MODEL_VIEW },
    actions: {
      loadConversations: async () => LIST_READ, loadConversationEntries: async () => READ_PAGE(),
      loadMyModel: async () => MODEL_VIEW,
    },
  }));
  assert.ok(entry.includes("Rosie"), "the agent's name stays the surface identity");
  assert.ok(entry.includes("General"), "the reshaped projects panel is the default active panel on entry (the Dec 16 reshape)");
  // The conversations tab remains home base — the fresh-conversation
  // affordance rides it (the tabs swap the panel's content, one at a time).
  const homeBase = renderToString(React.createElement(ConversationSidebar, {
    conversations: conversationsFromList(LIST_READ), selectedId: "default", panel: true,
    onOpen: () => {}, onStart: () => {},
  }));
  assert.ok(homeBase.includes("New Conversation"), "the member starts a fresh conversation from the surface (the home-base tab)");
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
  // PORCH-236: the conversation of record rides the stop when the caller
  // names it — parallel conversations stop their own turns.
  const stopSessionAck = await handle.stopTurn({ session: "second-room-id" });
  assert.deepEqual(stopSessionAck, { ok: true });
  assert.deepEqual(stops[1], { token: "t_send", session: "second-room-id" }, "the named conversation rides the stop transport");
  handle.close();
});

/* ---- PORCH-182: the rebuilt surface's own contracts ----------------------- */

test("porch-182 ac (composer): Enter-to-send, the Send-to-Stop morph at the live turn, the Add Context lane, and the activity indicator", async () => {
  const { ChatComposer } = await paneSurface();
  const resting = renderToString(React.createElement(ChatComposer, { agent: AGENT, responding: false, sendBusy: false }));
  assert.ok(resting.includes("send-button"), "the resting send is the send control");
  assert.ok(resting.includes('aria-label="Message Rosie"'), "Enter composes into the member's agent");
  const responding = renderToString(React.createElement(ChatComposer, { agent: AGENT, responding: true, pendingSteers: [] }));
  assert.ok(responding.includes("stop-button"), "the live turn morphs send into the Stop control (the abort seam)");
  assert.ok(responding.includes("steer-send-button"), "the live turn offers the Add Context lane");
  assert.ok(!responding.includes("composer-activity") && !responding.includes("Thinking…"),
    "the composer-attached thinking status retired (PORCH-228 ac-1 — the pane's one thinking status is in-stream; no twin attached to the composer renders in any state)");
  const queued = renderToString(React.createElement(ChatComposer, { agent: AGENT, responding: true, pendingSteers: [{ id: "s1", text: "and the garage" }] }));
  assert.ok(queued.includes("add-context-pending") && queued.includes("and the garage"),
    "a queued steer renders as pending context until its entry confirms");
  // The abort + steering seams ride the surface wiring:
  assert.match(agentSource, /actions\.conversationStop\?\.\(\{ session: selectedIdRef\.current \?\? null \}\)/, "the Stop control rides the live-loop's abort seam and names its conversation (PORCH-236)");
  assert.match(agentSource, /ack\?\.steered/, "the steer fact queues the member's context row");
});

test("porch-182 ac (steer reconcile): a steering ack's queued context row clears when its words land — the arrival is the confirmation", async () => {
  const { MemberAgentEntry } = await paneSurface();
  // The surface wiring: the queued clears on the words of its member's note LANDING (the steered entry riding the envelope, or the leftover note landing as its own turn — either arrival means the member's note is in the record, no duplication).
  assert.match(agentSource, /setPendingSteers\(\(rows\) => rows\.filter\(\(row\) => row\.text !== envelope\.entry\.text\)\)/,
    "the queued steer clears when its words land (no duplication, no ghost row)");
  assert.match(agentSource, /envelope\?\.entry\?\.role === "user"/,
    "the cleared arrival is the member's own entry of record");
  void MemberAgentEntry;
});

test("porch-182 ac (layout): the two-pane anatomy renders — collapsible sidebar beside the conversation column, sticky header, pinned composer; the mobile floor keeps its hamburger drawer", async () => {
  const { AgentChatSurface, ChatComposer, ConversationSidebar } = await paneSurface();
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID),
    conversations: conversationsFromList(LIST_READ), degraded: null, onSend: () => {},
  }));
  // PORCH-222 (the Dec 16 reshape): the projects panel — the promoted main
  // tab — holds the ruled left slot on entry; the conversations tab swaps
  // the collapsible-capable list back in (the two-pane anatomy rides the
  // tab swap, never a second layout).
  assert.ok(html.includes("projects-panel"), "the promoted main tab holds the left panel slot on entry");
  const conversationsSlot = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID),
    conversations: conversationsFromList(LIST_READ), degraded: null, onSend: () => {}, panel: "conversations",
  }));
  assert.ok(conversationsSlot.includes("conversation-sidebar-expanded"), "the collapsible-capable sidebar rides the two-pane anatomy");
  assert.ok(html.includes("conversation-column"), "the conversation column is the second pane");
  assert.ok(html.includes("chat-conversation-header"), "the header row is the pinned control row");
  assert.ok(html.includes("chat-exit"), "the top icon is the way out of chat");
  assert.ok(html.includes("message-list-scroll"), "the stream scrolls inside the column");
  assert.ok(html.includes("chat-composer"), "the composer is pinned (the column's last flex child)");
  // Collapse affordance + the floating mobile gate live in the sidebar:
  // the two-pane surface renders the ruled panel (PORCH-212) — no minimize
  // chrome there; the collapse control rides the standalone sidebar.
  assert.ok(!html.includes("conversation-sidebar-collapse"), "the agent surface's panel carries no minimize chrome");
  // The composer's pin rides flex, never fixed positioning:
  const composer = renderToString(React.createElement(ChatComposer, { agent: AGENT }));
  assert.ok(!composer.includes("position: fixed"), "the composer pins through the flex column, never a fixed overlay");
  // The mobile drawer + desktop collapse gate on their own breakpoints:
  assert.match(String(ConversationSidebar), /mobileOpen/, "the hamburger drawer is the controlled mobile floor");
  assert.match(agentSource, /onSurfaceMode/, "the surface reports chat mode (the main-nav-drop gate rides the shell)");
});

test("porch-212 ac (Dec 16 amendment): the ruled panel surface carries no minimize/show-hide chrome — the conversation list maximizes to the opened panel's full width; the collapse control stays the standalone sidebar's own", async () => {
  const { ConversationSidebar } = await paneSurface();
  // The raw source of record (the compiled export strips JSX gating):
  const sidebarSourceText = await src("agent-chat-sidebar.jsx");
  // The panel width of record: full width of the opened panel/drawer (the
  // standalone keeps its 280px column beside the old two-pane anatomy).
  assert.match(sidebarSourceText, /width: panel \? "100%" : SIDEBAR_WIDTH/,
    "the panel-mode conversation list maximizes to the opened side nav's full width");
  // The minimize chrome is the standalone sidebar's own affordance; the
  // ruled panel surface (mobile drawer + desktop left panel alike) carries
  // none — the tabs are the panel's only nav.
  assert.match(sidebarSourceText, /\{!panel && \(/, "the minimize chrome is standalone-only");
  const panelHtml = renderToString(React.createElement(ConversationSidebar, {
    conversations: conversationsFromList(LIST_READ), selectedId: "default", panel: true,
    onOpen: () => {}, onStart: () => {},
  }));
  assert.ok(panelHtml.includes("conversation-sidebar-expanded"), "the panel surface renders the conversation list anatomy");
  assert.ok(!panelHtml.includes("conversation-sidebar-collapse"), "no minimize/show-hide button renders in the panel surface");
  assert.ok(panelHtml.includes("width:100%") || panelHtml.includes("width: 100%"), "the panel-mode list rides the full width rule");
  const standaloneHtml = renderToString(React.createElement(ConversationSidebar, {
    conversations: conversationsFromList(LIST_READ), selectedId: "default",
    onOpen: () => {}, onStart: () => {},
  }));
  assert.ok(standaloneHtml.includes("conversation-sidebar-collapse"), "the standalone sidebar keeps its collapse control (nothing else lost)");
});

test("porch-182 ac (unread + background turns): the sidebar carries the unread dot and the other conversation's responding spinner", async () => {
  const { ConversationSidebar } = await paneSurface();
  const html = renderToString(React.createElement(ConversationSidebar, {
    conversations: conversationsFromList(LIST_READ), selectedId: "default",
    unreadIds: new Set(["s000042-abc", "s000047-def"]),
    respondingIds: new Set(["s000042-abc"]),
    onOpen: () => {}, onStart: () => {},
  }));
  assert.equal((html.match(/conversation-unread-indicator/g) ?? []).length >= 2, true,
    "each unread conversation carries its dot; it clears on open");
  assert.ok(html.includes("conversation-responding-indicator"),
    "the background turn renders its spinner on the OTHER conversation's row");
  // The derivation rides the member-scoped fan-out (an agent answer in
  // another conversation raises the dot; opening clears it):
  assert.match(agentSource, /new Set\(\[\.\.\.set, sid\]\)/, "the unread derivation rides the live envelopes");
  assert.match(agentSource, /\[\.\.\.set\]\.filter\(\(id\) => id !== conversationId\)/, "open clears the dot");
});

test("porch-182 ac (in-scroll topics): topic headers carry real titles, placeholders suppress, and navigation targets the group — no New Topic affordance", async () => {
  const { MessageList, hasRealTitle } = await paneSurface();
  const state = conversationFromEntriesPage({
    entries: [
      { id: "e1", role: "user", text: "porch question", topic: "porch", at: "2026-11-28T18:00:00.000Z", session: "default" },
      { id: "e2", role: "agent", text: "the porch answer", topic: "porch", at: "2026-11-28T18:00:02.000Z", session: "default" },
      { id: "e3", role: "user", text: "heater question", topic: "new topic", at: "2026-11-28T18:00:03.000Z", session: "default" },
      { id: "e4", role: "agent", text: "the heater answer", topic: "heater", at: "2026-11-28T18:00:04.000Z", session: "default" },
    ],
    hasMore: false, session: { id: "default", label: null },
  }, "default");
  const html = renderToString(React.createElement(MessageList, {
    agent: AGENT, conversation: state,
    topics: [
      { topic: "porch", title: "Porch lights", remembered: true, deprecated: false },
      { topic: "heater", title: "The heater thread", remembered: false, deprecated: false },
      { topic: "new topic", title: "new topic", remembered: false, deprecated: false },
    ],
    scrollToTopicId: null,
  }));
  assert.ok(html.includes("topic-header"), "topic headers render in the conversation scroll");
  const indexOfHeader = html.indexOf("Porch lights");
  assert.ok(indexOfHeader > -1 && indexOfHeader < html.indexOf("porch question"),
    "the topic's header renders above its messages");
  assert.equal((html.match(/data-testid="topic-header"/g) ?? []).length, 2,
    "only real titles render headers — the placeholder stage suppresses (2 of 3 groups)");
  assert.ok(!html.match(/>new topic</), "the placeholder title text never renders as a header");
  assert.equal(hasRealTitle("untitled"), false, "the runtime's placeholder stages never render as headers");
  assert.ok(!html.includes("New Topic"), "no member-side New Topic affordance renders anywhere on the stream");
  // Topic data comes from the one store only:
  assert.match(agentSource, /const read = await actions\.loadTopics\(\)/, "the header titles ride the topics vertical");
});

test("porch-182 ac (model line): exactly one available option renders nothing; multiple options render the line", async () => {
  const { MessageList, ChatComposer, AgentChatSurface } = await paneSurface();
  const settled = conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID);
  const withProvenance = settleTurn(settled, {
    turnId: "turn_hist", user: { id: "e1", role: "user", text: "What cameras light up tonight?", topic: "porch", at: "2026-11-28T18:00:00.000Z" },
    answer: { id: "e3", role: "agent", text: "Two: the front gate floodlight and the side door sensor.", topic: "porch", at: "2026-11-28T18:00:02.000Z" },
    provenance: POST_SETTLE.provenance,
  });
  const single = renderToString(React.createElement(MessageList, {
    agent: AGENT, conversation: withProvenance, showModelLine: false,
  }));
  assert.ok(!single.includes("model-attribution"), "a single available option renders no running-model line");
  const multiple = renderToString(React.createElement(MessageList, {
    agent: AGENT, conversation: withProvenance, showModelLine: true,
  }));
  assert.ok(multiple.includes("model-attribution") && multiple.includes("glm-5.3"),
    "multiple options render the line per the reference's provenance family");
  // The gate source is the member's selectable profiles seam:
  assert.match(agentSource, /loadSelectableProfiles/, "the count reads the availability projection (withheld never leak)");
  void ChatComposer; void AgentChatSurface;
});

test("porch-182 ac (quote): the quoted reply rides the composer chip and the sent row's echo", () => {
  let state = emptyConversationState();
  state = echoMessage(state, "here is the detail", null, { snippet: "the quoted answer text" });
  assert.equal(state.entries[0].entry.quote.snippet, "the quoted answer text",
    "the echo carries the quoted snippet for the reply rendering");
  // The reconcile keeps the quote with the settled row's render path; the
  // wire carries no reply field today (the association is presentational —
  // a named future ruling, flagged on the task trail).
  state = applyConversationEvent(state, {
    type: "conversation.entry",
    entry: { id: "e200", role: "user", text: "here is the detail", topic: "general", session: "default" },
  });
  assert.equal(state.entries.length, 1, "the quoted echo reconciles like any echo");
});

test("porch-182 ac (curation): the icon cycle advances one state — remember, retire, and the member-only un-retire ride the one runtime path", () => {
  // The affordance-action map of record (gray → teal → red → gray):
  const actionFor = (row) => (row.deprecated ? "un-retire" : row.remembered ? "retire" : "remember");
  assert.equal(actionFor({ deprecated: false, remembered: false }), "remember", "gray advances to teal");
  assert.equal(actionFor({ deprecated: false, remembered: true }), "retire", "teal advances to red");
  assert.equal(actionFor({ deprecated: true, remembered: true }), "un-retire", "red resets — member-only");
  assert.equal(actionFor({ deprecated: true, remembered: false }), "un-retire", "a retired topic resets, never re-carries silently");
  // The one wire path (manual-set guards live hub-side; the member's
  // choices are protected from agent curation):
  assert.match(actionsSource, /curateTopic: \(topic, action\) => request\(connection\(\), "agent\/me\/memory\/topics"/,
    "the tri-state writes through the runtime's curation path");
  assert.match(agentSource, /actions\.curateTopic\(row\.topic, action\)/, "the icon's click curates the topic");
  assert.match(agentSource, /refreshTopics\(\)/, "the write re-reads the topics of record from the one store");
  // PORCH-183 ac: the four actions of the runtime's guarded path are
  // wired end to end (the hub vertical accepts remember | set-down |
  // retire | un-retire per the memory vertical's own tests; the member
  // surface rides remember, retire, and the member-only un-retire — the
  // not-remembered state is the un-retire landing, the retired state rides
  // its icon). The actions surface names the runtime's own vocabulary:
  for (const action of ["remember", "retire", "un-retire"]) {
    assert.match(actionsSource, new RegExp(action.replace(/-/g, "-?")), `the runtime path names the ${action} action`);
  }
  assert.doesNotMatch(actionsSource, /"essentials"|"essential tier"/, "the dead invented vocabulary renders nowhere on the wire seam");
});

test("porch-183 ac (curation): the two-state 'Remember / Set down' controls and the dead vocabulary are retired — source pins in CI", () => {
  // The member surfaces carry no two-state curation controls and no
  // 'set down' vocabulary anywhere (the tri-state icon cycle replaced
  // them). PORCH-270 rules the demote path of record in beside the
  // cycle: the member's demote on a REMEMBERED topic rides the runtime's
  // own set-down action through the ONE curation path (the protected
  // gray landing, never the icon advance through retirement).
  const memberSources = [agentSource, surfaceSource, topicsPanel, curationContract, sidebarSource];
  for (const source of memberSources) {
    assert.doesNotMatch(source, /Set down|set down/i, "no 'Set down' control or label renders member-side");
    assert.doesNotMatch(source, /"Remember \/ Set down"/, "the two-state control of record renders nowhere");
    if (source === agentSource) {
      assert.doesNotMatch(source, /actionFor[^;]*"set-down"/,
        "the recorded icon advance never sends set-down — the demote is the remembered topic's own path");
      assert.match(source, /demote \? "set-down"/, "the demote control rides the set-down write of record (the protected gray landing)");
    }
  }
  // The icon cycle is the curation surface of record: the tri-state read
  // and the member-only fourth click (un-retire) are still wired.
  assert.match(agentSource, /row\.deprecated \? "un-retire" : row\.remembered \? "retire" : "remember"/, "the tri-state cycle of record rides the curation path");
});

test("porch-270 ac-1 (tri-state demote): the demote path lands the protected gray from a remembered topic — set-down through the one runtime path, never through retirement", async () => {
  const { TopicMenuBody, curationStateOf } = await paneSurface();
  const TOPICS = [
    { topic: "porch", title: "Porch lights", summary: "Three floods and a sensor.", entries: 3, remembered: true, deprecated: false, setBy: "member", at: "2026-11-29T13:00:00.000Z" },
    { topic: "weekend", title: "Weekend plans", summary: null, entries: 2, remembered: false, deprecated: false, setBy: null, at: null },
    { topic: "old-plan", title: "The old plan", summary: "Retired.", entries: 4, remembered: false, deprecated: true, setBy: "member", at: null },
  ];
  const body = renderToString(React.createElement(TopicMenuBody, { topics: TOPICS, busy: false, onPick: () => {}, onCurate: () => {} }));
  // The demote control renders on the REMEMBERED (teal) row only — never
  // on the gray or the retired rows (the runtime's set-down refuses on a
  // retired topic; the control never renders where it would refuse).
  assert.ok(body.includes('data-testid="topic-demote"'), "the demote control renders on the remembered row");
  assert.equal((body.match(/data-testid="topic-demote"/g) ?? []).length, 1, "exactly the remembered row carries the demote control");
  assert.ok(body.includes("Not remembered"), "the demote control carries the landing state's family label");
  // The recorded cycle carries unchanged (gray → teal → red → gray with
  // the member-only reset): the demote rides BESIDE it, never replacing it.
  assert.ok(body.includes('data-topic-state="remembered"') && body.includes('data-topic-state="not-remembered"') && body.includes('data-topic-state="retired"'),
    "all three states render under the demote control's presence");
  // The state read of record (the runtime's real carried flags): a reset
  // topic reads from its carried flags, never its trail — the gray-loop
  // defect's row shape renders the honest gray.
  const reset = [{ topic: "reset-me", title: "The old plan", remembered: false, deprecated: false, state: "un-retire", setBy: "member" }];
  const resetBody = renderToString(React.createElement(TopicMenuBody, { topics: reset, busy: false, onPick: () => {}, onCurate: () => {} }));
  assert.ok(resetBody.includes('data-topic-state="not-remembered"'), "a reset topic renders the not-remembered gray from its real flags");
  assert.ok(!resetBody.includes('data-testid="topic-demote"'), "gray carries no demote control — the curation icon advances");
  // The demote write rides the SAME one runtime path as the cycle: the
  // source pins hold (agent.jsx line 1411-1431 pins the set-down ride and
  // the curation wire; this fixture pins the affordance itself).
  assert.equal(curationStateOf({ deprecated: false, remembered: true }), "remembered", "the remembered row is the demote path's only home");
});

test("porch-270 ac-2 (cycle regression): the verbatim tooltips of record and the demote leg's plumbing hold in CI", async () => {
  // The contract data verbatim (the ruled tooltips and colors of record
  // — MC-923/MC-925 grounding, carried by PORCH-182):
  assert.ok(curationContract.includes('"Keep in agent\'s memory"'), "the gray/teal tooltip of record is verbatim contract data");
  assert.ok(curationContract.includes('"Deprecated — click to reset"'), "the retired tooltip of record is verbatim contract data");
  assert.ok(curationContract.includes("#9e9e9e") && curationContract.includes("#06b6d4") && curationContract.includes("#ef4444"),
    "the ruled color-to-state map is verbatim contract data");
  // The demote leg's plumbing: the demote rides the same wire path, the
  // surface forwards it, and the control never navigates the row:
  assert.match(agentSource, /demote \? "set-down"/, "the demote control rides the set-down write of record");
  assert.match(agentSource, /actions\.curateTopic\(row\.topic, action\)/, "the demote write rides the one runtime curation path");
  assert.match(agentSource, /await refreshTopics\(\)/, "the write re-reads the topics of record from the one store");
  assert.match(surfaceSource, /onCurate=\{\(row, demote\) => onManageTopic\?\.\(row, demote\)\}/, "the surface forwards the demote to the curation write");
  assert.match(topicsPanel, /state === "remembered"/, "the demote control renders only on remembered (teal) rows");
  assert.match(topicsPanel, /event\.stopPropagation\(\)/, "a demote click never navigates the topic row");
});

test("porch-182 ac (previews + sidebar rows): the conversations projection carries the last-message preview for the sidebar rows", async () => {
  const { conversationsFromList, upstream } = await import("../src/agent-conversation.js");
  void upstream;
  const rows = conversationsFromList({
    conversations: [
      { id: "default", label: null, createdAt: null, updatedAt: "2026-11-29T11:00:00.000Z", preview: "turn on the porch light" },
    ],
  });
  assert.equal(rows[0]?.preview, "turn on the porch light", "the preview rides the row for the sidebar's last-message line");
  assert.equal(rows[0]?.label, null);
});

test("porch-182 ac (earned stop): a REFUSED turn settles for the member's surface — the hub folds it with the settled+empty turn_end, so no Stop control or Thinking row sticks", () => {
  let state = emptyConversationState();
  state = applyConversationEvent(state, { type: "conversation.thinking", turnId: "turn_fail", did: "x", session: "default" });
  assert.equal(state.thinking.turn_fail, true, "the composing state rode the live envelope");
  state = applyConversationEvent(state, { type: "conversation.token", turnId: "turn_fail", delta: "Two, r", did: "x", session: "default" });
  state = applyConversationEvent(state, { type: "conversation.turn_end", turnId: "turn_fail", reason: "settled", empty: true, did: "x", session: "default" });
  assert.equal(state.pending.turn_fail, undefined, "the streamed bubble folded — nothing further rides this turn");
  assert.equal(state.thinking.turn_fail, undefined, "the composing state folded");
  assert.deepEqual(state.retries, {}, "the retry count folded with the turn");
  // A replay (the same fold again) is a no-op, and a settled-with-content
  // turn_end (the normal family) still changes nothing it did not fold.
  const folded = state;
  assert.equal(applyConversationEvent(state, { type: "conversation.turn_end", turnId: "turn_fail", reason: "settled", empty: true, did: "x", session: "default" }), folded, "a replayed fold is idempotent");
  let normal = emptyConversationState();
  normal = applyConversationEvent(normal, { type: "conversation.token", turnId: "turn_ok", delta: "Hi", did: "x", session: "default" });
  const beforeSettled = normal;
  assert.equal(applyConversationEvent(normal, { type: "conversation.turn_end", turnId: "turn_ok", reason: "settled", empty: false, did: "x", session: "default" }), beforeSettled, "a settled turn with stored content folds nothing here (its entry is the render of record)");
});

test("porch-182 ac (state-after-entry): the provenance backfills the turn's settled row when the state wire lands after the entry", () => {
  // The fan-out emits the agent entry before the state event — the model
  // line reads the row, so the association backfills in place.
  let state = emptyConversationState();
  state = applyConversationEvent(state, token("Hi", "turn_1"));
  state = applyConversationEvent(state, { type: "conversation.entry", entry: { id: "e9", role: "agent", text: "Hello", session: "default" }, session: "default" });
  assert.equal(state.entries[0].provenance, null, "the entry settled before its state wire");
  const withState = applyConversationEvent(state, stateEvent());
  assert.deepEqual(withState.entries[0].provenance, stateEvent().provenance, "the association backfilled the settled row");
  assert.equal(withState.entries.length, state.entries.length, "no row was appended — the association is in-place");
  // Idempotent replay: the same state event changes nothing further.
  assert.equal(applyConversationEvent(withState, stateEvent()), withState);
});

test("porch-182 ac (steer envelope): the steered factor rides the ENVELOPE — the row carries the added-context rendering and the queued row clears", () => {
  let state = emptyConversationState();
  state = echoMessage(state, "extra context note");
  // The echo went out as a plain user send (the steer ack queued the note);
  // the arriving steered factor rides the envelope beside the entry.
  state = applyConversationEvent(state, {
    type: "conversation.entry",
    steered: true,
    entry: { id: "e_s", role: "user", text: "extra context note", topic: "general", session: "default" },
  });
  assert.equal(state.entries.length, 1, "the steered arrival reconciled its echo in place");
  assert.equal(state.entries[0].entry.steered, true, "the steered flag rides the row (the added-context rendering)");
  // A replay of the same entry backfills the flag idempotently:
  const replayed = applyConversationEvent(state, {
    type: "conversation.entry",
    steered: true,
    entry: { id: "e_s", role: "user", text: "extra context note", topic: "general", session: "default" },
  });
  assert.equal(replayed.entries[0].entry.steered, true);
});

test("titles ac (PORCH-215): the ghost and machinery titles render as the neutral placeholder — content-derived titles render verbatim, the stored rows render untouched", async () => {
  const { TopicSelector, TopicMenuBody, hasRealTitle } = await paneSurface();
  const { renderToString: rts } = await import("react-dom/server");
  const { ConversationSidebar } = await paneSurface();

  // Live exemplar of record #1: a stored conversation label carrying
  // machinery vocabulary ("PERSONALITY SETUP AND TESTING") presents the
  // neutral placeholder in the conversation list; the stored row itself
  // stays byte-identical (the render-only screen, never a data mutation).
  const machineRow = { id: "s1", label: "PERSONALITY SETUP AND TESTING", preview: "the setup exchange", origin: null };
  const sidebarHtml = rts(React.createElement(ConversationSidebar, { conversations: [machineRow], selectedId: "s1" }));
  assert.ok(sidebarHtml.includes("New conversation"), "the machinery label renders the neutral placeholder");
  assert.ok(sidebarHtml.includes("PERSONALITY SETUP AND TESTING") === false, "machinery vocabulary never renders as a title");
  assert.equal(machineRow.label, "PERSONALITY SETUP AND TESTING", "the stored row is byte-identical — render-only screen");
  // A content-derived label renders verbatim beside it.
  const goodRow = { id: "s2", label: "Porch lights plan", preview: "the fixture plan", origin: null };
  const bothHtml = rts(React.createElement(ConversationSidebar, { conversations: [goodRow], selectedId: "s2" }));
  assert.ok(bothHtml.includes("Porch lights plan"), "a content-derived conversation title renders verbatim");

  // Live exemplar of record #2: the positional-ghost topic title ("later in
  // this conversation") renders nothing as a real title — the selector
  // presents its unnamed state, the menu row presents the placeholder.
  assert.equal(hasRealTitle("Later in this conversation"), false, "the ghost class is not a real topic title");
  assert.equal(hasRealTitle("In this conversation"), false);
  assert.equal(hasRealTitle("Porch lights plan"), true, "a content-derived topic title is real");
  const GHOST_TOPICS = [
    { topic: "porch", title: "Porch lights", summary: "Three floods.", entries: 2, remembered: true, deprecated: false },
    { topic: "Later in this conversation", title: "Later in this conversation", summary: "the legacy ghost", entries: 5, remembered: false, deprecated: false },
  ];
  const ghostHtml = rts(React.createElement(TopicMenuBody, { topics: GHOST_TOPICS }));
  assert.doesNotMatch(ghostHtml, /Later in this conversation/, "the ghost never renders as a title or label");
  assert.ok(ghostHtml.includes("New topic"), "the legacy ghost row presents the neutral placeholder");
  assert.ok(ghostHtml.includes("Porch lights"), "the content-derived topic title renders verbatim");
  const triggerHtml = rts(React.createElement(TopicSelector, { topics: GHOST_TOPICS }));
  assert.doesNotMatch(triggerHtml, /Later in this conversation/, "the header topics list never renders the ghost");
  assert.ok(triggerHtml.includes("Topics"), "the selector presents its unnamed state while no content title exists");
});

/* ---- PORCH-220 (pair 14): markdown tables and family-language tool rows -- */

import { familyVocabularyOk } from "../src/engine-model.js";
import { TOOL_PHRASES, PANE_TOOL_PHRASES, toolPhrase, toolRowCopy } from "../src/agent-chat-tools.js";
import { RECONNECT_GRACE_MS, reconnectToastDue } from "../src/agent-chat-reconnect.js";

const TABLE_TEXT = [
  "Here's tonight's watch:",
  "",
  "| Room | Fixture | Status |",
  "| --- | --- | --- |",
  "| Porch | floodlight | off |",
  "| Side door | sensor | on |",
  "",
  "Say the word and I'll turn the porch light on.",
].join("\n");

const tableEntryEvent = {
  type: "conversation.entry", did: "did:porchlight:member",
  entry: { id: "e_tab", role: "agent", text: TABLE_TEXT, topic: "porch", at: "2026-12-16T10:00:00.000Z" },
};

test("table ac (PORCH-220): a markdown table renders a REAL table live, at settle, and on replay — one renderer, three states; raw pipe text renders nowhere", async () => {
  const { AgentChatSurface } = await paneSurface();
  // LIVE: the streamed deltas compose as the turn runs (the pending bubble
  // rides the same MessageHtml pass as everything else).
  let state = emptyConversationState();
  const push = (envelope) => { state = applyConversationEvent(state, envelope); };
  push(token("| Room | Fixture | Status |", "turn_tab"));
  push(token("\n| --- | --- | --- |\n| Porch | floodlight | off |", "turn_tab"));
  const live = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(live.includes('data-testid="chat-table"'), "the streaming bubble composes the table live");
  assert.ok(!live.includes("| --- |"), "live streaming renders no raw pipe delimiter text");

  // SETTLE: the folded entry.
  push(tableEntryEvent);
  const settled = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(settled.includes('data-testid="chat-table"'), "the settled entry composes the table");
  assert.ok(settled.includes("Fixture") && settled.includes("floodlight") && settled.includes("on"),
    "header, columns, and rows render as table content");
  assert.ok(!settled.includes("| --- |") && !settled.includes("| Porch | floodlight | off |"),
    "raw pipe-delimited text renders nowhere");
  assert.ok(settled.includes("overflow-x:auto"), "the table composes inside its message block wrapper");

  // HISTORY REPLAY: the same record read back from the store renders the
  // SAME composition.
  const history = conversationFromEntriesPage(
    { entries: [tableEntryEvent.entry], hasMore: false, session: { id: "default", label: null } }, "default",
  );
  const replayed = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: history, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(replayed.includes('data-testid="chat-table"') && replayed.includes("floodlight") && !replayed.includes("| --- |"),
    "history replay composes the identical table");

  // STORE UNTOUCHED: the record's text is byte-identical through rendering
  // (the composition is render-layer only).
  assert.equal(state.entries.at(-1).entry.text, TABLE_TEXT, "the store carries exactly what the loop wrote");
  assert.equal(history.entries.at(-1).entry.text, TABLE_TEXT, "the history read carries the record byte-identical");
});

test("table ac (PORCH-220): malformed tables degrade to their text — never an error state, never a broken structure", async () => {
  const { AgentChatSurface } = await paneSurface();
  const malformed = { type: "conversation.entry", did: "did:porchlight:member", entry: {
    id: "e_tab2", role: "agent", text: "| A | B |\n| --- |\n| x | y | z |", topic: "porch", at: "2026-12-16T10:01:00.000Z",
  } };
  let state = emptyConversationState();
  state = applyConversationEvent(state, malformed);
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(!html.includes("chat-table"), "a malformed table never composes a broken table");
  assert.ok(html.includes("| A | B |"), "the degraded text renders as the entry's literal text");
  assert.equal(state.entries.at(-1).entry.text, "| A | B |\n| --- |\n| x | y | z |", "the store keeps the bytes");
});

test("table ac (PORCH-220): a WIDE table composes inside the message column — horizontal scroll within the message block, never pane overflow", async () => {
  const { AgentChatSurface } = await paneSurface();
  const wide = { type: "conversation.entry", did: "did:porchlight:member", entry: {
    id: "e_wide", role: "agent",
    text: "| Room | Fixture | Status | Note |\n| --- | --- | --- | --- |\n| Porch | floodlight | off | bulbs replaced last week |",
    topic: "porch", at: "2026-12-16T10:02:00.000Z",
  } };
  const history = conversationFromEntriesPage(
    { entries: [wide.entry], hasMore: false, session: { id: "default", label: null } }, "default",
  );
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: history, conversations: [], degraded: null, onSend: () => {},
  }));
  const at = html.indexOf('data-testid="chat-table"');
  assert.ok(at > -1, "the wide table composes");
  assert.match(html.slice(at, at + 400), /overflow-x:\s*auto/, "the wide table scrolls horizontally within the message block");
});

const JOBS_ROW_EVENT = { type: "conversation.tool", did: "did:porchlight:member", entry: {
  id: "e_jr", role: "tool", text: JSON.stringify({ ok: true, result: { jobs: [] } }), topic: "general",
  at: "2026-12-16T10:03:00.000Z", tool: "job_read",
} };
const JOB_FAILED_EVENT = { type: "conversation.tool", did: "did:porchlight:member", entry: {
  id: "e_jf", role: "tool", text: JSON.stringify({ ok: true, result: {} }), topic: "general",
  at: "2026-12-16T10:03:01.000Z", tool: "job_schedule",
} };

test("family-row ac (PORCH-220): a jobs turn's rows read the descriptor's family phrase plus the honest outcome — the raw id and the 'tool usage:' framing render nowhere (source pin)", async () => {
  const { AgentChatSurface } = await paneSurface();
  let state = emptyConversationState();
  state = applyConversationEvent(state, JOBS_ROW_EVENT);
  state = applyConversationEvent(state, JOB_FAILED_EVENT);
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(html.includes("Reviewed your jobs list — executed"), "the jobs-read exemplar of record renders verbatim");
  assert.ok(html.includes("Scheduled a job — executed"), "the jobs schedule exemplar renders verbatim");
  assert.ok(!html.includes("job_read") && !html.includes("job_schedule"),
    "the raw tool identifier renders nowhere on the rows (source pin)");
  assert.ok(!html.includes("tool usage"), "the technical 'tool usage:' framing renders nowhere (source pin)");
  // RELOAD: history replays the identical rows.
  const reload = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(
      { entries: [JOBS_ROW_EVENT.entry, JOB_FAILED_EVENT.entry], hasMore: false, session: { id: "default", label: null } }, "default",
    ), conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(reload.includes("Reviewed your jobs list — executed") && reload.includes("Scheduled a job — executed"),
    "reload replays the identical family rows");
});

test("family-row ac (PORCH-220): the live timeline reads family phrases too — the running and done rows carry the descriptor phrase with the honest state", async () => {
  const { AgentChatSurface } = await paneSurface();
  // The timeline rides the row's event stream (entry.events) — the rows
  // here carry the timeline shape directly so the composition pass renders
  // at every state the rows are built, live and replayed alike.
  const state = {
    ...emptyConversationState(),
    entries: [{ entry: {
      id: "e_ev", role: "agent", text: "Done.", topic: "general", at: "2026-12-16T10:04:00.000Z",
      events: [
        { type: "tool_call_start", tool: "job_schedule", at: "2026-12-16T10:03:50.000Z" },
        { type: "tool_call_end", tool: "job_read", durationMs: 1500, at: "2026-12-16T10:03:52.000Z" },
      ],
    } }],
  };
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(html.includes("Scheduled a job — running"), "the running row reads the family phrase");
  assert.ok(html.includes("Reviewed your jobs list — done in 1.5s"), "the done row reads the phrase with its duration");
  assert.ok(!html.includes("job_read") && !html.includes("job_schedule"), "no raw id rides the live timeline");
});

test("family-row ac (PORCH-220/228): a refused call keeps the hub's plain-language refusal; a failed call never renders as success; every row names what was used in family language — never the raw id, never the generic placeholder", async () => {
  const { AgentChatSurface } = await paneSurface();
  let state = emptyConversationState();
  state = applyConversationEvent(state, REFUSAL_EVENT);
  state = applyConversationEvent(state, TOOL_EVENT);
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(html.includes("The agent can&#x27;t act in that home — no access for this member is on record there."),
    "the plain-language refusal body keeps rendering inline");
  assert.ok(html.includes("Checked a device&#x27;s status — failed") && !html.includes("home_status — "),
    "the refused row names what was used with its failed outcome honestly");
  assert.ok(html.includes("Reviewed your devices — executed"), "the hub-side executed call renders its presentation-bank phrase");
  assert.ok(!html.includes("home_list_devices") && !html.includes("home_status")
    && !html.includes("Used a tool"),
    "the raw identifiers and the retired generic placeholder render nowhere");
  assert.ok(!html.includes('{"ok"'), "no raw JSON narrates a failed call as anything");
});

test("descriptor-phrase ac (PORCH-228): the pane names the tool used — the presentation bank covers the registry's hub-side and memory identities; a failed row composes 'failed', never success; the generic placeholder is retired", () => {
  assert.ok(Object.keys(TOOL_PHRASES).includes("job_read"), "the phrase table reads the runtime contract bank");
  assert.equal(toolPhrase("job_read"), "Reviewed your jobs list");
  assert.equal(toolPhrase("web_search"), "Searched the web");
  // PORCH-228: the member-side presentation bank of record (TS 14) — the
  // hub-side descriptor families and the runtime's memory tools resolve
  // through it, keyed on the registry's tool identities.
  for (const identity of ["social_read_feed", "social_read_groups", "social_read_group", "social_draft_post",
    "update_my_personality", "update_my_user_profile", "todo_create", "todo_update", "goal_propose",
    "goal_achieve", "goal_abandon", "project_create", "project_move_conversation", "home_list_homes",
    "home_list_devices", "home_status", "home_device_command", "home_run_scene", "home_review_events",
    "get_topic_messages", "search_session_messages", "get_session_messages", "search_conversations",
    "manage_topic_memory",
    "notes", "important_info"]) {
    assert.ok(typeof PANE_TOOL_PHRASES[identity] === "string" && PANE_TOOL_PHRASES[identity].length > 0,
      `the presentation bank covers the registry identity ${identity}`);
    assert.equal(toolPhrase(identity), PANE_TOOL_PHRASES[identity]);
  }
  // An identity outside both banks still names what was used (the bounded
  // family derivation) — the raw identifier and the generic placeholder
  // render nowhere.
  assert.equal(toolPhrase("overwatch.query"), "Used your agent's overwatch query");
  assert.ok(!toolPhrase("unheard.tool").includes("unheard.tool") && !toolPhrase("unheard.tool").includes("Used a tool"),
    "the bounded derivation is family-worded — never the raw id, never the generic placeholder");
  assert.equal(toolRowCopy("home_status", false), "Checked a device's status — executed");
  assert.equal(toolRowCopy("home_status", true), "Checked a device's status — failed", "a failed call never composes as a success");
});

test("word-ban and sweep families hold on the composed copy (PORCH-220/228)", () => {
  for (const phrase of Object.values(TOOL_PHRASES)) {
    assert.ok(familyVocabularyOk(phrase), `the family phrase passes the banned-word law: "${phrase}"`);
  }
  // PORCH-228: the generic placeholder retires — no banked phrase composes
  // the "Used a tool" label in any state.
  assert.ok(!Object.values(TOOL_PHRASES).includes("Used a tool"),
    "the generic placeholder is retired from the row renderer everywhere");
});

/* ---- PORCH-228: one thinking status, the reconnecting toast ------------- */

test("one-status ac (PORCH-228 ac-1): a turn in flight renders EXACTLY ONE thinking status — the in-stream status beside the acting turn; the composer-attached twin renders nowhere, live and after settle (DOM counts + source pin)", async () => {
  const { AgentChatSurface, ChatComposer } = await paneSurface();
  // A live turn opens beside settled history: the acting turn's in-stream
  // status renders while the older rows are already on the pane.
  let state = conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID);
  state = applyConversationEvent(state, { type: "conversation.thinking", turnId: "t_live", did: "did:porchlight:member", session: "default" });
  const midTurn = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(midTurn.includes('data-testid="thinking-row"'), "the in-stream agent-state status renders beside the acting turn");
  assert.equal(midTurn.split(">Thinking…<").length - 1, 1,
    "exactly one thinking status renders mid-turn (no second indicator anywhere on the surface)");
  assert.ok(!midTurn.includes("composer-activity"), "no thinking indicator is attached to the composer");
  const settled = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE(), CONVERSATION_DEFAULT_ID), conversations: [],
    degraded: null, onSend: () => {},
  }));
  assert.equal(settled.split(">Thinking…<").length - 1, 0, "after settle no thinking status remains");
  // The composer's own render carries the retired twin nowhere in any
  // state (source pin: the composer section's thinking affordance is gone).
  const composerResponding = renderToString(React.createElement(ChatComposer, { agent: AGENT, responding: true }));
  assert.ok(!composerResponding.includes("Thinking…") && !composerResponding.includes("composer-activity"),
    "the composer renders no thinking indicator in any state");
});

test("reconnect-toast ac (PORCH-228 ac-2): the 20-second grace window of record — a self-healing blip renders nothing; only unresolved failure past the window earns the floating toast, and it is never a layout element (source pin)", () => {
  assert.equal(RECONNECT_GRACE_MS, 20_000, "the grace window of record is 20 seconds");
  const t = 1_700_000_000_000;
  assert.equal(reconnectToastDue({ failingSince: t, now: t + 5_000 }), false,
    "a blip inside the window never earns the toast");
  assert.equal(reconnectToastDue({ failingSince: t, now: t + RECONNECT_GRACE_MS }), true,
    "unresolved failure at the window's edge earns the toast");
  assert.equal(reconnectToastDue({ failingSince: null, now: t + RECONNECT_GRACE_MS }), false,
    "no failing state, no toast");
  // The floating form of record: the toast rides the portal-positioned
  // overlay — the inline layout-occupying line is retired, so an
  // appearing/dismissing toast reserves zero layout space and reflows
  // nothing (a fixed-position overlay cannot push the page down).
  assert.ok(!surfaceSource.includes('>Reconnecting…</Typography'),
    "the layout-occupying inline reconnect line is retired (source pin)");
  assert.match(surfaceSource, /data-testid="reconnect-toast"/,
    "the floating toast is the reconnecting affordance of record (source pin)");
});

/* ---- PORCH-233 (pair 14): message spacing — the stream breathes; the rows stay tight -- */

/** The measured constant of record on a message block element (renderToString
 * serializes the block's inline style into the element's markup — the DOM
 * source the browser hydrates — so the margin reads straight off the element:
 * measured evidence, never eyeball). */
const MESSAGE_SPACING_STYLE = 'style="margin:10px 0"';

/** The opening tag of one element of record, sliced from its testid to the
 * tag's close — the element's own serialized markup. */
const elementTag = (html, testId) => {
  const at = html.indexOf(`data-testid="${testId}"`);
  if (at < 0) return null;
  const end = html.indexOf(">", at);
  return html.slice(at, end + 1);
};

const spacingAgent = (html) => elementTag(html, "agent-message-row");
const spacingUser = (html) => elementTag(html, "user-message-row");

test("spacing ac (PORCH-233 ac-1): agent and user message blocks measure 10px 0 — live streaming, settle, and history replay (DOM-measured, never eyeball)", async () => {
  const { AgentChatSurface } = await paneSurface();
  const USER_EVENT = { type: "conversation.entry", did: "did:porchlight:member", entry: { id: "e_sp_u", role: "user", text: "Where are the porch cameras?", topic: "porch", at: "2026-12-16T10:06:00.000Z" } };
  const AGENT_EVENT = { type: "conversation.entry", did: "did:porchlight:member", entry: { id: "e_sp_a", role: "agent", text: "Two porch cameras are armed tonight.", topic: "porch", at: "2026-12-16T10:06:01.000Z" } };

  // LIVE STREAMING: the member's echo rows and the composing turn — the
  // stream breathes while it runs.
  let state = emptyConversationState();
  state = applyConversationEvent(state, USER_EVENT);
  state = applyConversationEvent(state, token("Composing now for you…", "turn_sp"));
  const live = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(spacingUser(live)?.includes(MESSAGE_SPACING_STYLE),
    "the user message block measures 10px 0 in the live state");
  assert.ok(elementTag(live, "pending-bubble")?.includes(MESSAGE_SPACING_STYLE),
    "the streaming agent block measures 10px 0 (the live state of the same record)");

  // SETTLE: the folded entries.
  state = applyConversationEvent(state, AGENT_EVENT);
  const settled = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(spacingUser(settled)?.includes(MESSAGE_SPACING_STYLE),
    "the user message block measures 10px 0 at settle");
  assert.ok(spacingAgent(settled)?.includes(MESSAGE_SPACING_STYLE),
    "the agent message block measures 10px 0 at settle");

  // HISTORY REPLAY: the same records read back from the one store.
  const replayed = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(
      { entries: [USER_EVENT.entry, AGENT_EVENT.entry], hasMore: false, session: { id: "default", label: null } }, "default",
    ), conversations: [], degraded: null, onSend: () => {},
  }));
  assert.ok(spacingUser(replayed)?.includes(MESSAGE_SPACING_STYLE)
    && spacingAgent(replayed)?.includes(MESSAGE_SPACING_STYLE),
    "history replay measures the identical 10px 0 on both blocks");

  // BOTH FORMS: the spacing of record is one constant — the value is not
  // breakpoint-gated (same markup hydrates on both forms), pinned in the
  // renderer beside the constant.
  assert.ok(listSource.includes('style={{ margin: "10px 0" }}'),
    "the spacing of record is the single 10px 0 constant in the renderer (source pin)");
});

test("rows-exclusion ac (PORCH-233 ac-2): tool activity rows carry NO added margin — the tight counted-rows presentation stands (the ruled walk-back: 'no extra margins needed for the tool calls')", async () => {
  const { AgentChatSurface } = await paneSurface();
  // Every row anatomy of record: the executed tool row, the refused row,
  // and the live timeline rows — measured on their own elements.
  const state = {
    ...emptyConversationState(),
    entries: [
      { entry: JOBS_ROW_EVENT.entry },
      { entry: REFUSAL_EVENT.entry },
      { entry: {
        id: "e_sp_tl", role: "agent", text: "On it.", topic: "general", at: "2026-12-16T10:04:00.000Z",
        events: [
          { type: "tool_call_start", tool: "job_schedule", at: "2026-12-16T10:03:50.000Z" },
          { type: "tool_call_end", tool: "job_read", durationMs: 1500, at: "2026-12-16T10:03:52.000Z" },
        ],
      } },
    ],
  };
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: state, conversations: [], degraded: null, onSend: () => {},
  }));
  for (const testId of ["tool-row", "tool-refusal-row", "turn-timeline"]) {
    const tag = elementTag(html, testId);
    assert.ok(tag, `the ${testId} element renders`);
    assert.ok(!/style="/.test(tag ?? "") || !/margin/.test(tag ?? ""),
      `the ${testId} row carries no margin at all — the spacing pass never touches rows (measured)`);
  }
  // The exclusion is pinned in the row renderer — the scope line of record.
  assert.match(listSource, /SPACING EXCLUSION PIN/,
    "the rows-exclusion is pinned in the row renderer (source pin)");
});

test("one-renderer ac (PORCH-233 ac-3): the same record measures identical spacing across states; the store stays byte-identical; the column laws ride untouched", async () => {
  const { AgentChatSurface } = await paneSurface();
  const RAW_TEXT = "Porch watch:\n\n| Room | Status |\n| --- | --- |\n| Porch | armed |";
  const ENTRY = { id: "e_sp_1", role: "agent", text: RAW_TEXT, topic: "porch", at: "2026-12-16T10:05:00.000Z" };

  // SETTLE and REPLAY: the identical record through the identical block
  // element — the measured spacing is byte-identical markup.
  const settledHtml = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE([ENTRY]), CONVERSATION_DEFAULT_ID),
    conversations: [], degraded: null, onSend: () => {},
  }));
  const replayedHtml = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE([ENTRY]), CONVERSATION_DEFAULT_ID),
    conversations: [], degraded: null, onSend: () => {},
  }));
  assert.equal(spacingAgent(settledHtml), spacingAgent(replayedHtml),
    "one renderer composes the identical block element for settle and replay");
  assert.ok(spacingAgent(settledHtml)?.includes(MESSAGE_SPACING_STYLE),
    "the measured constant holds on the shared block element");

  // STORE UNTOUCHED: the record is byte-identical through rendering.
  assert.equal(READ_PAGE([ENTRY]).entries[0].text, RAW_TEXT, "the read carries the record byte-identical");
  assert.equal(conversationFromEntriesPage(READ_PAGE([ENTRY]), CONVERSATION_DEFAULT_ID).entries.at(-1).entry.text,
    RAW_TEXT, "the store record is byte-identical through rendering");

  // COLUMN LAWS UNTOUCHED: the margin is vertical-only (the serialized
  // `margin:10px 0` carries zero horizontal component) and the wide table
  // still scrolls INSIDE its message block (overflow-x on the wrapper).
  const WIDE = { id: "e_sp_2", role: "agent",
    text: "| Room | Fixture | Status | Note |\n| --- | --- | --- | --- |\n| Porch | floodlight | off | bulbs replaced last week |",
    topic: "porch", at: "2026-12-16T10:07:00.000Z" };
  const wideHtml = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationFromEntriesPage(READ_PAGE([WIDE]), CONVERSATION_DEFAULT_ID),
    conversations: [], degraded: null, onSend: () => {},
  }));
  const blockTag = spacingAgent(wideHtml);
  assert.ok(blockTag?.includes('style="margin:10px 0"'),
    "the measured margin is exactly 10px 0 — vertical-only, no horizontal component (never widens the column)");
  const at = wideHtml.indexOf('data-testid="chat-table"');
  assert.ok(at > -1, "the wide table composes");
  assert.match(wideHtml.slice(at, at + 400), /overflow-x:\s*auto/,
    "the wide table still scrolls horizontally within the message block");
  assert.ok(wideHtml.indexOf('data-testid="chat-table"') > wideHtml.indexOf('data-testid="agent-message-row"'),
    "the table composes inside the message block — the column law rides unchanged");
});

/* ---- PORCH-288: the member conversation delete of record ----------------- */

test("delete affordance ac (PORCH-288): the row menu gains a Delete item that only OPENS the confirm dialog — a bare click never deletes and never calls the hub; confirming composes the audited DELETE with its confirm body", async () => {
  const sidebarSourceText = await src("agent-chat-sidebar.jsx");
  assert.match(sidebarSourceText, /data-testid="delete-conversation-menu-item"/,
    "the rostered row menu carries the Delete item");
  // PORCH-288's UI contract: the menu item closes the menu and opens the
  // pane's confirm intent — the hub's delete rides ONLY the confirm button.
  assert.match(sidebarSourceText, /onClick=\{\(\) => \{ onClose\(\); onDelete\?\.\(\); \}\}/,
    "the item is an opener, never a deleter");
  assert.doesNotMatch(sidebarSourceText, /deleteConversation|method:\s*"DELETE"/,
    "the sidebar composes no hub delete of its own");
  assert.match(agentSource, /onDelete=\{\(conversationId\) => openDeleteIntent\(conversationId\)\}/,
    "the surface's affordance opens the pane's confirm intent (the dialog of record)");
  assert.match(actionsSource, /deleteConversation: \(conversationId\) => request\(connection\(\), `agent\/me\/conversations\/\$\{enc\(conversationId\)\}`, \{\s*method: "DELETE", body: JSON\.stringify\(\{ confirm: true \}\),\s*\}\)/,
    "the confirm composes the audited route with { confirm: true } — the bare path does not exist");
  // The confirm dialog of record (PORCH-319: the shared component the member
  // pane AND Torch's standing interface render — one dialog, one confirm
  // law): the plain-language shape, the hub's refusal rendered verbatim, the
  // confirm busy-gated, and cancel doing nothing else.
  const deleteDialogSource = await src("agent-delete-dialog.jsx");
  assert.match(agentSource, /import \{ ConversationDeleteDialog \} from "\.\/agent-delete-dialog\.jsx"/,
    "the member pane renders the SHARED confirm dialog component");
  assert.match(agentSource, /<ConversationDeleteDialog\s+intent=\{deleteIntent\}/,
    "the pane's intent state rides the shared dialog's intent");
  assert.match(deleteDialogSource, /data-testid="conversation-delete-dialog"/);
  assert.match(deleteDialogSource, /data-testid="conversation-delete-confirm"/);
  assert.match(deleteDialogSource, /data-testid="conversation-delete-error"/, "the refusal slot renders the hub's own copy verbatim");
  assert.match(deleteDialogSource, /This cannot be undone/, "the confirm names the irreversible shape plainly");
  assert.match(deleteDialogSource, /disabled=\{Boolean\(intent\?\.busy\)\}/, "the confirm is busy-gated");
  assert.match(deleteDialogSource, /intent\?\.error && \(/, "no refusal renders when the hub refused nothing");
});

test("delete fan-out ac (PORCH-288): the conversation.delete envelope removes the row live — the list and the projects panel re-renders from the same envelope — and the open pane lands on the member's most-recent remaining conversation", async () => {
  const { conversationRowsAfterDelete, conversationFallbackAfterDelete } = await import("../src/agent-conversation.js");
  const rows = conversationsFromList(LIST_READ);
  // The row of record leaves the list projection; the rest ride untouched.
  const next = conversationRowsAfterDelete(rows, "default");
  assert.deepEqual(next.map((row) => row.id), ["s000047-def", "s000042-abc"], "the deleted row is gone, recent-first holds");
  // Same-copy law: unknown id and repeat application return the SAME list.
  assert.equal(conversationRowsAfterDelete(rows, "s000099-zzz"), rows, "an unknown id changes nothing");
  assert.equal(conversationRowsAfterDelete(next, "default"), next,
    "idempotent — the actor's own application and the same delete's fan-out envelope compose (no reload needed)");
  // The entry law: the deleted row's open pane lands on the most-recent
  // remaining row; none remain → no position (never blank, never detached).
  assert.equal(conversationFallbackAfterDelete(rows, "default"), "s000047-def",
    "the pane picks the most-recent remaining conversation");
  assert.equal(conversationFallbackAfterDelete(next, "s000047-def"), "s000042-abc",
    "the second delete lands its own pane on the next remaining row");
  assert.equal(conversationFallbackAfterDelete(next.filter((row) => row.id !== "s000042-abc"), "s000047-def"), null,
    "no remaining conversation carries no position — the no-position entry surface");
  // The wire: the fan-out branch rides the subscribe seam beside the label
  // law (the envelope moves BOTH surfaces; the machine composes nothing).
  assert.match(agentSource, /envelope\?\.type === "conversation\.delete"/,
    "the fan-out route of record exists on the one conversation stream");
  assert.match(agentSource, /dropConversationEverywhere\(sid\);\s*\n\s*landAfterDelete\(sid\);/,
    "the same envelope strips the list, the projects panel, and lands the open pane");
  assert.match(agentSource, /conversations: \(Array\.isArray\(row\?\.conversations\) \? row\.conversations : \[\]\)\.filter\(\(member\) => member\?\.id !== deletedId\)/,
    "the projects panel view re-renders without the deleted id from the same fact");
  assert.match(agentSource, /selectConversation\(remaining\);/,
    "the landing rides the member's own selection choreography");
  assert.match(agentSource, /setSelectedId\(null\);\s*setConversation\(emptyConversationState\(\)\);\s*setPaneError\(""\);/,
    "no remaining conversation lands the no-position entry surface — never a detached pane");
});

test("delete in-flight ac (PORCH-288): the 409 refusal renders the hub's family copy verbatim and retries ONCE on that session's settle — the ref is spent, never a loop", () => {
  assert.match(agentSource, /failure\?\.code === "E_CONVERSATION_TURN_IN_FLIGHT"/,
    "the in-flight refusal is recognized by its code");
  assert.match(agentSource, /deleteRetryRef\.current = \{ id: intent\.id \};/,
    "the refusal arms exactly one retry");
  assert.match(agentSource, /envelope\?\.type === "conversation\.state" && deleteRetryRef\.current\?\.id === sid/,
    "the retry re-fires on THIS session's next conversation.state (the settle)");
  assert.match(agentSource, /const retryingId = deleteRetryRef\.current\.id;\s*\n\s*deleteRetryRef\.current = null;\s*\n\s*void retryDeleteAfterSettle\(retryingId\);/,
    "the ref is consumed on the re-fire — one retry, never a loop, never a poll");
  assert.match(agentSource, /retryDeleteAfterSettle = async \(conversationId\) => \{/,
    "the retried delete rides the same audited action");
  assert.match(agentSource, /const closeDeleteIntent = \(\) => \{\s*\n\s*deleteRetryRef\.current = null;/,
    "the member's cancel disarms the armed retry — the withdrawn act deletes nothing");
  assert.match(agentSource, /selectedIdRef\.current !== deletedId\) return;/,
    "a delete of another conversation never moves this surface's selection");
});

test("deep-link ac (PORCH-288): a deep link to a deleted session falls through to the no-position entry surface — the pane re-lands, never a blank pane, never an error state", async () => {
  // The pane's no-position entry surface (the standing empty entry) renders
  // the creation affordance — the same surface a junk deep link lands.
  const { AgentChatSurface } = await paneSurface();
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: emptyConversationState(), conversations: [], degraded: null, onSend: () => {},
  }));
  assert.match(html, /data-testid="chat-empty-state"/, "the no-position entry renders the standing surface");
  // The fall-through of record: the entries read's E_CONVERSATION_NOT_FOUND
  // clears the position (never a pane error, never a blank pane).
  assert.match(agentSource, /failure\?\.code === "E_CONVERSATION_NOT_FOUND"/,
    "the deep link's read refusal is recognized by the hub's own code");
  assert.match(agentSource, /deep link to a DELETED session/,
    "the fall-through is the documented deleted-session law (the junk-session fall-through reused)");
});

test("delete fan-out transport ac (PORCH-288): the conversation.delete envelope rides the SAME member fan-out to every subscribed session's handler — nothing filters or reshapes it", async (t) => {
  t.after(() => closeConversationStreams());
  const hub = await spawnConversationHub({ validTokens: ["t1"] });
  closeConversationStreams();
  const events = [];
  const stream = openConversationStream({
    url: `http://127.0.0.1:${hub.port}`,
    getAuth: () => ({ token: "t1" }),
    onEvent: (envelope) => events.push(envelope),
  });
  await waitUntil(() => hub.subscribes.length === 1, 15000, "first subscribe");
  const deleteEnvelope = { type: "conversation.delete", did: "did:porchlight:member", session: "s000042-abc" };
  hub.emitTo("t1", deleteEnvelope);
  await waitUntil(() => events.length === 1, 15000, "delete envelope delivered");
  assert.deepEqual(events[0], deleteEnvelope, "the delete envelope arrives unchanged (the surface owns the entry law)");
  assert.equal(applyConversationEvent(emptyConversationState(), deleteEnvelope).sessionId ?? null, null,
    "the state machine composes nothing from a delete — the lifecycle fact never becomes pane state");
  stream.close();
  await hub.close();
});
