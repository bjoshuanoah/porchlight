// PORCH-174 → PORCH-182: agent personality, member-shaped. The conversation
// surface carries conversation controls only (the rebuild ruling): the
// guided flow runs AS conversation (the member's plain-language ask; the
// hub's intent detection carries the guided law onto the exchange), the
// internal draft markers render nowhere on any surface, and the plain
// editor in Settings → AI → Personality stays the confirm/one-write-path
// home. The copy discipline holds: the internal word of record renders
// nowhere member-side (DOM + source pins across the member surfaces).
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
const surfaceSource = await src("agent-chat-surface.jsx");
const listSource = await src("agent-chat-list.jsx");
const actionsSource = await src("agent-actions.js");
const conversationSource = await src("agent-conversation.js");
const shellSource = await src("settings-shell.jsx");
const tabsSource = await src("console-tabs.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*", "@porchlight/*"];
const tmpRoot = join(here, `.tmp174-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function personalitySurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: [
        'export { MemberAgentEntry } from "./src/agent.jsx";',
        'export { PersonalityEditor } from "./src/agent.jsx";',
        'export { AgentChatSurface } from "./src/agent-chat-surface.jsx";',
      ].join("\n"),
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

test("ac-1: the guided exchange renders plain on the rebuilt surface — the internal markers render nowhere, and no in-pane confirm control renders (conversation controls only)", async () => {
  const { AgentChatSurface } = await personalitySurface();
  const pane = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT,
    memberLabel: "June",
    conversation: DRAFTED_CONVERSATION,
    conversations: [],
    topics: [],
    degraded: null,
    onSend: () => {},
  }));
  assert.ok(pane.includes("Define my agent personality for me"), "the member's ask renders verbatim");
  for (const marker of [DRAFT_OPEN, DRAFT_CLOSE]) {
    assert.ok(!pane.includes(marker), `the internal draft marker never renders: ${marker}`);
  }
  // The conversation surface carries conversation controls only: no
  // in-pane personality confirm button renders (the editor in settings is
  // the confirm path of record).
  assert.ok(!pane.includes("Confirm this"), "no in-pane confirm control renders");
  assert.ok(!/PERSONALITY-DRAFT-BEGINS/.test(pane), "no marker rides the rendered surface");
  for (const never of ["soul", "SOUL"]) {
    assert.ok(!pane.includes(never), `the internal word never renders: ${never}`);
  }
});

test("ac-1: the draft machine's prose helpers keep their contract — the draft of record and the marker-free render", () => {
  assert.equal(personalityDraftOf(DRAFTED_CONVERSATION.entries[3].entry.text), DRAFT);
  const stripped = stripPersonalityDrafts(DRAFTED_CONVERSATION.entries[3].entry.text);
  assert.ok(!stripped.includes(DRAFT_OPEN) && !stripped.includes(DRAFT_CLOSE), "no marker survives the strip");
  // The renderer routes every agent row through the strip:
  assert.match(listSource, /stripPersonalityDrafts\(content\)/, "the conversation render strips the markers");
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
  assert.ok(!editor.toLowerCase().includes("soul"), "the internal word renders nowhere in the editor");
  assert.ok(!editor.includes(DRAFT_OPEN), "no template syntax renders in the editor");

  // Source pins: the one actions seam carries both reads and writes.
  assert.ok(actionsSource.includes("agent/me/personality"), "the editor rides the assembled personality routes");
});

test("ac-3: the editor is the Settings → AI → Personality item of record, reachable and mapped", () => {
  assert.ok(shellSource.includes("ai/personality"), "the settings shell renders the personality item");
  assert.ok(shellSource.includes("PersonalityEditor"), "the item mounts the plain editor");
  assert.ok(tabsSource.includes("editAgentPersonality: 'ai/personality'"), "the capability map keeps the editor reachable");
});

test("ac-1: the guided flow composes as conversation — the plain-language ask rides the one send path, and the hub's intent detection carries the guided law", async () => {
  // The conversation carries conversation controls only: no guided button
  // renders on the rebuilt surface — the member asks in conversation.
  assert.ok(!agentSource.includes("Help me define my agent's personality"), "no guided entry button renders on the chat surface");
  assert.match(conversationSource, /PERSONALITY_DRAFT_OPEN/,
    "the draft markers of record stay in the machine (the marker-free render law rides them)");
  // The send path stays the one socket-plane send; the member's ask (typed
  // or spoken in conversation) triggers the hub's guided ride server-side:
  assert.match(agentSource, /actions\.conversationSend\?\.\(\{ text, session: selectedId/, "the ask rides the one send seam");
});

test("ac-4 word ban: the internal word renders nowhere member-side — DOM pin and source pins across the personality surfaces", async () => {
  const { PersonalityEditor } = await personalitySurface();
  const editor = renderToString(React.createElement(PersonalityEditor, { actions: { loadPersonality: async () => ({ agent: AGENT, personality: { description: "warm", guidance: [], version: 1 } }), savePersonality: async () => ({}) }, navigate: () => {}, initial: { agent: AGENT, personality: { description: "warm", guidance: [] } } }));
  assert.ok(!editor.toLowerCase().includes("soul"), "editor renders the internal word");
  // Source pins across the member surfaces of record (the copy-discipline
  // family's CI-runnable assertion).
  for (const [name, source] of [["agent.jsx", agentSource], ["agent-chat-surface.jsx", surfaceSource], ["agent-chat-list.jsx", listSource], ["agent-actions.js", actionsSource], ["agent-conversation.js", conversationSource], ["settings-shell.jsx", shellSource], ["console-tabs.js", tabsSource]]) {
    assert.ok(!source.toLowerCase().includes("soul"), `${name} carries the internal word`);
  }
});
