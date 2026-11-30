// PORCH-173: member memory management — the honest view renders the three
// phases of record (full history read-only, remembered topics with
// attribution, essentials) with the member's remember/set-down controls;
// nothing the agent carries is hidden, and nothing that must never render
// member-side does (DIDs, endpoint addresses, tokens, secret refs, the
// internal word of record, session internals).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const src = async (file) => await readFile(join(webRoot, "src", file), "utf8");
const agentSource = await src("agent.jsx");
const actionsSource = await src("agent-actions.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp173-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function memorySurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: 'export { MemoryPanel, ConversationPane } from "./src/agent.jsx";',
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "memory.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "memory.built.mjs"));
  return Surface;
}

/* ---- fixtures of record -------------------------------------------------- */

const AGENT = { agentId: "member-agent_1", name: "Rosie", createdAt: "2026-11-28T10:00:00.000Z" };

// The honest view of record (GET /agent/me/memory): the three phases. The
// leaky fields a fixture can carry prove the field-by-field renderers:
// members carry DID/endpoints/tokens/secret refs only where they never print.
const MEMBERSHIP_VIEW = {
  agent: AGENT,
  essentials: {
    identity: "You are Rosie, the family's own agent.",
    voice: "Warm, plain, a little funny.",
    law: ["Never wake the house at night."],
    // internals that must never render:
    docRef: "member:did:porchlight:member:injection",
  },
  topics: [
    { topic: "porch", entries: 3, remembered: true, state: "remember", setBy: "member", at: "2026-11-28T18:00:00.000Z" },
    { topic: "weekend", entries: 2, remembered: true, state: "remember", setBy: "agent", at: "2026-11-28T19:00:00.000Z" },
    { topic: "groceries", entries: 1, remembered: false, state: null, setBy: null, at: null, did: "did:porchlight:member" },
  ],
  history: {
    entries: [
      { id: "e0", role: "user", text: "What cameras light up tonight?", topic: "porch", at: "2026-11-28T18:00:00.000Z", session: "default", endpoint: "http://192.168.1.24:11434" },
      { id: "e1", role: "tool", text: "overwatch.query", topic: "porch", at: "2026-11-28T18:00:01.000Z", session: "default", tool: "overwatch.query", token: "sk-live-a1b2c3" },
      { id: "e2", role: "agent", text: "Two.", topic: "porch", at: "2026-11-28T18:00:02.000Z", session: "default", credentialRef: "secret-ref:engine-cred" },
      { id: "e3", role: "curation", action: "remember", topic: "porch", actor: "member", text: "The member remembered the topic “porch”.", at: "2026-11-28T18:05:00.000Z" },
    ],
    hasMore: true,
    cursor: "mem-cursor-9f2e",
  },
};

const CONVERSATION_STATE = {
  sessionId: "default", label: "Porch", pending: {}, pendingOrder: [],
  hasMore: false, entries: [
    { entry: { id: "e1", role: "user", text: "What cameras light up tonight?", topic: "porch", at: "2026-11-28T18:00:00.000Z" } },
    { entry: { id: "e2", role: "agent", text: "Two.", topic: "porch", at: "2026-11-28T18:00:02.000Z" } },
  ],
};

/* ---- tests ---------------------------------------------------------------- */

test("the honest view renders the three phases with attribution and the member controls", async () => {
  const { MemoryPanel } = await memorySurface();
  const memory = renderToString(React.createElement(MemoryPanel, {
    agent: AGENT, memory: MEMBERSHIP_VIEW, busy: false, error: "",
    onRemember: () => {}, onSetDown: () => {}, onLoadEarlier: () => {},
  }));

  // The three phases, family words, one honest view.
  assert.ok(memory.includes("Always carried"), "the essentials tier renders");
  assert.ok(memory.includes("Remembered topics"), "the remembered set renders");
  assert.ok(memory.includes("Full history"), "the full history renders");
  assert.ok(memory.includes("Rosie, the family&#x27;s own agent."), "the essentials' plain content renders verbatim");
  assert.ok(memory.includes("What cameras light up tonight?"), "the full history keeps every word, in order");
  assert.ok(memory.includes("The member remembered the topic"), "a curation record is honest history, attributed");

  // Attribution: member-set vs agent-curated, plainly.
  assert.ok(memory.includes("Marked by you"));
  assert.ok(memory.includes(`Carried by Rosie`), "the agent's own curation carries agent attribution");

  // The controls: a remembered topic offers set-down; a set (or not yet
  // remembered) topic offers remember.
  assert.ok(/Set down/.test(memory));
  assert.ok(/Remember/.test(memory));

  // Page bounded: an older page rides the cursor button.
  assert.ok(memory.includes("Load earlier"));
});

test("the honest view never renders what must never render member-side", async () => {
  const { MemoryPanel } = await memorySurface();
  const memory = renderToString(React.createElement(MemoryPanel, {
    agent: AGENT, memory: MEMBERSHIP_VIEW, busy: false, error: "",
    onRemember: () => {}, onSetDown: () => {}, onLoadEarlier: () => {},
  }));
  for (const never of [
    "192.168.1.24", "sk-live-a1b2c3", "secret-ref:engine-cred", "did:porchlight:member",
    "docRef", "endpoint", "token", "credentialRef", "mem-cursor-9f2e",
  ]) {
    assert.ok(!memory.includes(never), `must never render member-side: ${never}`);
  }
  // The internal word of record (pair 8's copy law, extended to this
  // surface by source pin) renders nowhere — source pin on the rendered
  // DOM and on the component source.
  assert.ok(!memory.toLowerCase().includes("soul"));
  assert.ok(!agentSource.toLowerCase().includes("soul"), "the member agent surface never carries the internal word");
});

test("the member's remember/set-down control rides the conversation pane's topic of record", async () => {
  const { ConversationPane } = await memorySurface();
  const notYet = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: null, conversation: CONVERSATION_STATE, degraded: null, sendBusy: false, onSend: () => {},
    topicRemembered: false, onRemember: () => {}, onSetDown: () => {},
  }));
  assert.ok(notYet.includes("Remember “porch”"), "the pane offers the member's own remember for the conversation's topic");
  const carried = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: null, conversation: CONVERSATION_STATE, degraded: null, sendBusy: false, onSend: () => {},
    topicRemembered: true, onRemember: () => {}, onSetDown: () => {},
  }));
  assert.ok(carried.includes("Set “porch” down"), "a remembered topic offers the member's set-down");
  const empty = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: null, conversation: { ...CONVERSATION_STATE, entries: [] }, degraded: null, sendBusy: false, onSend: () => {},
    topicRemembered: false, onRemember: () => {}, onSetDown: () => {},
  }));
  assert.ok(!/Remember “/.test(empty), "no topic of record → no memory control");
});

test("the honest view is wired on the member agent surface through the one actions seam", async () => {
  await memorySurface();
  // The surface carries the toggle; the panel is a pure renderer.
  assert.ok(agentSource.includes("What your agent remembers"), "the toggle of record renders on the member agent surface");
  assert.ok(agentSource.includes("<MemoryPanel"), "the honest view mounts on the agent surface");
  // The wire rides GET /me/memory + the member's curate write — nothing
  // else; no admin path exists (administration never reads a member's
  // memory).
  assert.match(actionsSource, /agent\/me\/memory/, "the honest view read rides the member scope");
  assert.match(actionsSource, /agent\/me\/memory\/topics/, "the member's remember/set-down rides the member scope");
  assert.ok(!actionsSource.includes("agent/memory/admin"), "no admin memory path exists anywhere on the wire");
});
