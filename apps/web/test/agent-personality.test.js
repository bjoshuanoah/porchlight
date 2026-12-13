// PORCH-174: agent personality, member-shaped — the member surface half:
// the guided flow's entry and confirmable draft card in the conversation
// pane (markers render nowhere), the plain editor in Settings → AI →
// Personality (plain language in, plain language out, one write path), and
// the copy discipline (the internal word of record renders nowhere — DOM
// and source pins, extending the copy-discipline family).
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
const conversationSource = await src("agent-conversation.js");
const shellSource = await src("settings-shell.jsx");
const tabsSource = await src("console-tabs.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp174-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function personalitySurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: 'export { ConversationPane, PersonalityEditor, PersonalityDraftCard } from "./src/agent.jsx";',
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "personality.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "personality.built.mjs"));
  return Surface;
}

const { PERSONALITY_DRAFT_OPEN: DRAFT_OPEN, PERSONALITY_DRAFT_CLOSE: DRAFT_CLOSE, personalityDraftOf, stripPersonalityDrafts } = await import("../src/agent-conversation.js");

/* ---- fixtures of record -------------------------------------------------- */

const AGENT = { agentId: "member-agent_1", name: "Rosie", createdAt: "2026-11-28T10:00:00.000Z" };

const DRAFT = "Easy-going and warm; you keep it plain around the family and you care that the porch lights stay low at night.";
const DRAFTED_CONVERSATION = {
  sessionId: "default", label: "Personality", pending: {}, pendingOrder: [], hasMore: false,
  provenanceByTurn: {},
  entries: [
    { entry: { id: "e1", role: "user", text: "Define my agent personality for me", topic: "general", at: "2026-11-29T10:00:00.000Z" } },
    { entry: { id: "e2", role: "agent", text: "Got it. How formal should I be around the family?", topic: "general", at: "2026-11-29T10:00:01.000Z" } },
    { entry: { id: "e3", role: "user", text: "Easy-going, warm, porch lights low at night.", topic: "general", at: "2026-11-29T10:01:00.000Z" } },
    { entry: { id: "e4", role: "agent", text: `Here is what I heard:\n${DRAFT_OPEN}\n${DRAFT}\n${DRAFT_CLOSE}\nConfirm and it goes live.`, topic: "general", at: "2026-11-29T10:01:10.000Z" } },
  ],
};

/* ---- tests ---------------------------------------------------------------- */

test("ac-1: the conversation renders the guided exchange plain and the draft as a confirmable card — the markers render nowhere", async () => {
  const { ConversationPane } = await personalitySurface();
  const pane = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: null, conversation: DRAFTED_CONVERSATION, degraded: null, sendBusy: false,
    onSend: () => {}, personalitySaved: null, onConfirmPersonality: () => {}, personalityConfirmBusy: false,
  }));
  assert.ok(pane.includes("Define my agent personality for me"), "the member's ask renders verbatim");
  assert.ok(pane.includes(DRAFT), "the plain-language draft renders as member-readable text");
  assert.ok(pane.includes("Confirm this"), "the draft carries the member's confirm control");
  for (const marker of [DRAFT_OPEN, DRAFT_CLOSE]) {
    assert.ok(!pane.includes(marker), `the internal draft marker never renders: ${marker}`);
  }
  for (const never of ["soul", "SOUL"]) {
    assert.ok(!pane.includes(never), `the internal word never renders: ${never}`);
  }
});

test("ac-1: confirming the draft rides the one write path and the card reads saved", async () => {
  const { ConversationPane } = await personalitySurface();
  const confirms = [];
  const unconfirmed = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: null, conversation: DRAFTED_CONVERSATION, degraded: null, sendBusy: false,
    onSend: () => {}, personalitySaved: null, onConfirmPersonality: (text) => confirms.push(text), personalityConfirmBusy: false,
  }));
  assert.ok(unconfirmed.includes("Confirming applies it live — nothing restarts."));

  const confirmed = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: null, conversation: DRAFTED_CONVERSATION, degraded: null, sendBusy: false,
    onSend: () => {}, personalitySaved: DRAFT, onConfirmPersonality: (text) => confirms.push(text), personalityConfirmBusy: false,
  }));
  assert.ok(confirmed.includes("Saved — live from your next exchange"), "a confirmed draft renders as saved, never a fresh ask");

  // The prose helpers: the draft of record and the marker-free render.
  assert.equal(personalityDraftOf(DRAFTED_CONVERSATION.entries[3].entry.text), DRAFT);
  assert.ok(!stripPersonalityDrafts(DRAFTED_CONVERSATION.entries[3].entry.text).includes(DRAFT_OPEN));
});

test("ac-3: the plain editor renders the current personality in plain language and saves through the one seam", async () => {
  const { PersonalityEditor } = await personalitySurface();
  const calls = [];
  const actions = {
    loadPersonality: async () => ({
      agent: AGENT,
      personality: { description: "Easy-going and warm; plain around the family.", guidance: ["Keep the porch lights low at night."], version: 1, updatedAt: "2026-11-29T10:02:00.000Z" },
    }),
    savePersonality: async (input) => { calls.push(input); return { agent: AGENT, personality: { ...input, version: 2, updatedAt: "2026-11-29T11:00:00.000Z" } }; },
  };
  const editor = renderToString(React.createElement(PersonalityEditor, { actions, navigate: () => {}, initial: { agent: AGENT, personality: { description: "Easy-going and warm; plain around the family.", guidance: ["Keep the porch lights low at night."], version: 1, updatedAt: "2026-11-29T10:02:00.000Z" } } }));
  assert.ok(editor.includes("Agent personality"), "Settings renders the plain editor");
  assert.ok(editor.includes("Easy-going and warm; plain around the family."), "the current instance renders verbatim");
  assert.ok(editor.includes("Keep the porch lights low at night."), "the standing wishes render plain");
  assert.ok(editor.includes("Agent personality"), "the row is the AI group's personality item");
  assert.ok(!editor.toLowerCase().includes("soul"), "the internal word renders nowhere in the editor");
  assert.ok(!editor.includes(DRAFT_OPEN), "no template syntax renders in the editor");

  // Source pins: the one actions seam carries both reads and writes.
  assert.ok(actionsSource.includes("agent/me/personality"), "the editor rides the assembled personality routes");
});

test("ac-3: the editor is the Settings → AI → Personality item of record, reachable and mapped", async () => {
  assert.ok(shellSource.includes("ai/personality"), "the settings shell renders the personality item");
  assert.ok(shellSource.includes("PersonalityEditor"), "the item mounts the plain editor");
  assert.ok(tabsSource.includes("editAgentPersonality: 'ai/personality'"), "the capability map keeps the editor reachable");
  assert.ok(agentSource.includes("/settings/ai/personality"), "the member surface links the editor (Agent personality)");
});

test("ac-1: the member surface carries the guided entry — one tap sends the plain-language ask into the conversation", async () => {
  assert.ok(agentSource.includes("Help me define my agent's personality"), "the entry's copy of record is the plain-language ask");
  assert.ok(agentSource.includes('sendConversation("Help me define my agent\'s personality", true)'), "the ask rides the one send path with the guided ride onto the socket plane");
  assert.ok(agentSource.includes("guided: guided === true"), "the tap carries the guided ride to the hub's send seam");
});

test("ac-4 word ban: the internal word renders nowhere member-side — DOM pin and source pins across the personality surfaces", async () => {
  const { ConversationPane, PersonalityEditor } = await personalitySurface();
  const pane = renderToString(React.createElement(ConversationPane, {
    agent: AGENT, model: null, conversation: DRAFTED_CONVERSATION, degraded: null, sendBusy: false,
    onSend: () => {}, personalitySaved: DRAFT, onConfirmPersonality: () => {}, personalityConfirmBusy: false,
  }));
  const editor = renderToString(React.createElement(PersonalityEditor, { actions: { loadPersonality: async () => ({ agent: AGENT, personality: { description: "warm", guidance: [], version: 1 } }), savePersonality: async () => ({}) }, navigate: () => {}, initial: { agent: AGENT, personality: { description: "warm", guidance: [] } } }));
  for (const [name, dom] of [["pane", pane], ["editor", editor]]) {
    assert.ok(!dom.toLowerCase().includes("soul"), `${name} renders the internal word`);
  }
  // Source pins across the member surfaces of record (the copy-discipline
  // family's CI-runnable assertion).
  for (const [name, source] of [["agent.jsx", agentSource], ["agent-actions.js", actionsSource], ["agent-conversation.js", conversationSource], ["settings-shell.jsx", shellSource], ["console-tabs.js", tabsSource]]) {
    assert.ok(!source.toLowerCase().includes("soul"), `${name} carries the internal word`);
  }
});
