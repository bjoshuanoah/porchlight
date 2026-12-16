// PORCH-210: agent personality as key-value pairs on the member surface.
// The conversation surface carries conversation controls only (the rebuild
// ruling): the guided flow runs AS conversation (the member's plain-language
// ask; the hub's intent detection carries the guided law onto the exchange,
// and the confirmed keys land through the audited update_my_personality
// tool), the internal draft markers render nowhere on any surface, and the
// per-key editor in Settings → AI → Agent edits the key-value set (defaults
// plus customs, an add-key affordance, no free-prose authoring field) — the
// ONE write path's home. The copy discipline holds: the internal word of
// record renders nowhere member-side (DOM + source pins across the member
// surfaces), and no template syntax or system internals render in keys,
// values, or the editor.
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
const tmpRoot = join(here, `.tmp210-${process.pid}`);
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

const AGENT = { agentId: "member-agent_1", name: "Lux", createdAt: "2026-11-28T10:00:00.000Z" };

const SEEDED_KEYS = [
  { key: "Vibe", value: "Warm, capable, and quietly attentive. Remembers the little things that make life at home easier.", addedBy: "member", updatedAt: "2026-12-15T10:00:00.000Z" },
  { key: "Tone", value: "Conversational and direct. Use everyday language and speak with familiarity when the user invites it.", addedBy: "member", updatedAt: "2026-12-15T10:00:00.000Z" },
  { key: "Detail level", value: "Concise by default. Give the answer or outcome first, then add detail when it helps the user decide or act.", addedBy: "member", updatedAt: "2026-12-15T10:00:00.000Z" },
  { key: "Initiative", value: "Proactive within the user's preferences. Follow through on reminders and jobs, flag changes worth their attention, and honor quiet delivery settings.", addedBy: "member", updatedAt: "2026-12-15T10:00:00.000Z" },
  { key: "Humor level", value: "7/10. Dry, playful, and quick. A water reminder can get a one-liner. An urgent alert gets plain language.", addedBy: "member", updatedAt: "2026-12-15T10:00:00.000Z" },
  { key: "Non-negotiables", value: "Protect private information, respect each person's permissions, and share publicly only when explicitly authorized. Report what you observed or confirmed. If a job fails or a device doesn't confirm a change, say so plainly.", addedBy: "member", updatedAt: "2026-12-15T10:00:00.000Z" },
  { key: "Values", value: "Warmth, discretion, honesty, and follow-through. Respect the user's time, attention, and choices.", addedBy: "member", updatedAt: "2026-12-15T10:00:00.000Z" },
];

const DRAFT = "Vibe: warm and unhurried\nTone: plain, family-first\nValues: warmth, discretion, honesty";
const DRAFTED_CONVERSATION = {
  sessionId: "default", label: "Personality", pending: {}, pendingOrder: [], hasMore: false,
  provenanceByTurn: {},
  entries: [
    { entry: { id: "e1", role: "user", text: "Define my agent personality for me", topic: "general", at: "2026-11-29T10:00:00.000Z" } },
    { entry: { id: "e2", role: "agent", text: "Got it. How should I talk around the family?", topic: "general", at: "2026-11-29T10:00:01.000Z" } },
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
  // the confirm path of record; the agent's audited tool lands the write).
  assert.ok(!pane.includes("Confirm this"), "no in-pane confirm control renders");
  assert.ok(!/PERSONALITY-DRAFT-BEGINS/.test(pane), "no marker rides the rendered surface");
  for (const never of ["soul", "SOUL"]) {
    assert.ok(!pane.includes(never), `the internal word never renders: ${never}`);
  }
});

test("ac-1: the draft machine's per-key helpers keep their contract — the draft of record and the marker-free render", () => {
  assert.equal(personalityDraftOf(DRAFTED_CONVERSATION.entries[3].entry.text), DRAFT);
  const stripped = stripPersonalityDrafts(DRAFTED_CONVERSATION.entries[3].entry.text);
  assert.ok(!stripped.includes(DRAFT_OPEN) && !stripped.includes(DRAFT_CLOSE), "no marker survives the strip");
  // The renderer routes every agent row through the strip:
  assert.match(listSource, /stripPersonalityDrafts\(content\)/, "the conversation render strips the markers");
});

test("ac-2: the per-key editor renders the seeded key-value set (defaults plus customs) and saves through the one seam", async () => {
  const { PersonalityEditor } = await personalitySurface();
  const calls = [];
  const view = { agent: AGENT, personality: { keys: SEEDED_KEYS, version: 1, updatedAt: "2026-12-15T10:02:00.000Z" } };
  const actions = {
    loadPersonality: async () => view,
    savePersonality: async (input) => { calls.push(input); return { agent: AGENT, personality: { ...input, version: 2, updatedAt: "2026-12-15T11:00:00.000Z" } }; },
  };
  const editor = renderToString(React.createElement(PersonalityEditor, { actions, navigate: () => {}, initial: view }));
  assert.ok(editor.includes("Agent personality"), "Settings renders the per-key editor");
  assert.ok(editor.includes("Vibe"), "the Vibe key renders");
  assert.ok(editor.includes("Non-negotiables"), "the Non-negotiables key renders");
  assert.ok(editor.includes("Remembers the little things that make life at home easier."), "the seeded value renders verbatim");
  assert.ok(editor.includes("Add new personality trait"), "the one-step add affordance renders under the ruled label");
  assert.ok(editor.includes("Trait name") && editor.includes("Describe this trait"), "the one-step add carries key and value together");
  assert.ok(!editor.toLowerCase().includes("soul"), "the internal word renders nowhere in the editor");
  assert.ok(!editor.includes(DRAFT_OPEN), "no template syntax renders in the editor");

  // Source pins: the one actions seam carries both reads and writes, and
  // the save payload is the KVP set (no prose fields remain).
  assert.ok(actionsSource.includes("agent/me/personality"), "the editor rides the assembled personality routes");
  assert.match(actionsSource, /keys:/, "the save payload carries the key set");
  assert.ok(!/savePersonality:\s*\(\{\s*description/.test(actionsSource), "no free-prose save field remains on the actions seam");
  assert.ok(!agentSource.includes("How your agent talks — the plain description"), "the free-prose authoring field left the editor");
  assert.ok(calls.length === 0, "no write rides on render");
});

test("ac-2: the editor renders the seeded keys and affordances — the save wires the whole confirmed set, plain language only", async () => {
  const { PersonalityEditor } = await personalitySurface();
  const view = { agent: AGENT, personality: { keys: SEEDED_KEYS, version: 0, updatedAt: null } };
  const editor = renderToString(React.createElement(PersonalityEditor, { actions: { loadPersonality: async () => view, savePersonality: async () => view }, navigate: () => {}, initial: view }));
  assert.ok(editor.includes("Humor level"), "each of the seven keys renders per key");
  assert.ok(editor.includes("Values"), "the Values key renders per key");
  assert.ok(editor.includes("Add new personality trait"), "the one-step add affordance renders under the ruled label");
  assert.ok(editor.includes("Save personality"), "the one save control renders");
});

test("PORCH-221 ac-1/ac-2/ac-3: every value field renders as a multi-line text area; the one-step add saves the carried pair once; the per-key removal rides the one seam", async () => {
  const { PersonalityEditor } = await personalitySurface();
  const view = { agent: AGENT, personality: { keys: SEEDED_KEYS, version: 1, updatedAt: "2026-12-15T10:02:00.000Z" } };
  const editor = renderToString(React.createElement(PersonalityEditor, { actions: { loadPersonality: async () => view, savePersonality: async () => view }, navigate: () => {}, initial: view }));
  // ac-1: every profile value field is a multi-line text area — one per
  // stored key plus the add form's description field (MUI's multiline
  // field renders the visible textarea plus its hidden measuring twin).
  const textareas = [...editor.matchAll(/<textarea/g)].length;
  assert.equal(textareas, 2 * (SEEDED_KEYS.length + 1), "one text area per stored key plus the add form's field");
  // ac-2: the ruled one-step add; the two-step flow renders nowhere
  // (source pin).
  assert.ok(!editor.includes("Add a key") && !editor.includes(">Add key<"), "the retired two-step add renders nowhere");
  assert.ok(editor.includes("Add new personality trait"), "the label of record renders");
  // ac-3: one remove affordance per key row.
  const removes = [...editor.matchAll(/Remove</g)].length;
  assert.equal(removes, SEEDED_KEYS.length, "each key row carries its remove affordance");
  // Source pins: the add saves the whole carried pair once and the removal
  // rides the same one seam via removedKeys (member-only hub-side).
  assert.ok(agentSource.includes("keys: [{ key: name, value }]"), "the one-step add saves the carried pair once");
  assert.match(agentSource, /savePersonality\(\{\s*keys:\s*\[\],\s*removedKeys:\s*\[name\]\s*\}\)/, "removal rides the one personality seam");
  assert.match(actionsSource, /removedKeys/, "the actions seam carries the member's removal");
});

test("ac-3: the guided flow composes as conversation — the plain-language ask rides the one send path, and the hub's intent detection carries the guided law", async () => {
  // The conversation carries conversation controls only: no guided button
  // renders on the rebuilt surface — the member asks in conversation.
  assert.ok(!agentSource.includes("Help me define my agent's personality"), "no guided entry button renders on the chat surface");
  assert.match(conversationSource, /PERSONALITY_DRAFT_OPEN/,
    "the draft markers of record stay in the machine (the marker-free render law rides them)");
  // The send path stays the one socket-plane send; the member's ask (typed
  // or spoken in conversation) triggers the hub's guided ride server-side:
  assert.match(agentSource, /actions\.conversationSend\?\.\(\{ text, session: selectedId/, "the ask rides the one send seam");
});

test("ac-5 word ban: the internal word renders nowhere member-side — DOM pin and source pins across the personality surfaces", async () => {
  const { PersonalityEditor } = await personalitySurface();
  const editor = renderToString(React.createElement(PersonalityEditor, { actions: { loadPersonality: async () => ({ agent: AGENT, personality: { keys: [{ key: "Vibe", value: "warm" }], version: 1 } }), savePersonality: async () => ({}) }, navigate: () => {}, initial: { agent: AGENT, personality: { keys: [{ key: "Vibe", value: "warm" }] } } }));
  assert.ok(!editor.toLowerCase().includes("soul"), "editor renders the internal word");
  // Source pins across the member surfaces of record (the copy-discipline
  // family's CI-runnable assertion).
  for (const [name, source] of [["agent.jsx", agentSource], ["agent-chat-surface.jsx", surfaceSource], ["agent-chat-list.jsx", listSource], ["agent-actions.js", actionsSource], ["agent-conversation.js", conversationSource], ["settings-shell.jsx", shellSource], ["console-tabs.js", tabsSource]]) {
    assert.ok(!source.toLowerCase().includes("soul"), `${name} carries the internal word`);
  }
});
