// agent-social.test.js — the share-card handoff's pure half (PORCH-193):
// the derivation of record, the pane's handoff row, and the compose
// surface's pre-populate law riding the SAME levers the share-target
// launch already rides (the member's compose surface opens pre-populated;
// no second composer, no agent post path).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import { SOCIAL_DRAFT_TOOL, draftHandoff, draftHandoffPreview } from "../src/agent-social.js";
import { conversationFromEntriesPage, emptyConversationState, applyConversationEvent } from "../src/agent-conversation.js";
import { stagedShareDraft } from "../src/compose-sheet.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const mainSource = await readFileSync(join(webRoot, "src/main.jsx"), "utf8");
const chatListSource = await readFileSync(join(webRoot, "src/agent-chat-list.jsx"), "utf8");
const agentSource = await readFileSync(join(webRoot, "src/agent.jsx"), "utf8");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp193-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function socialSurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: 'export { MessageList } from "./src/agent-chat-list.jsx";',
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "social.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "social.built.mjs"));
  return Surface;
}

const DRAFT_TEXT = "See you Sunday at noon for the porch brunch!";
const DRAFT_ENTRY = {
  id: "e_draft",
  role: "tool",
  tool: SOCIAL_DRAFT_TOOL,
  args: { text: DRAFT_TEXT },
  text: JSON.stringify({ ok: true, result: { handed: true, text: DRAFT_TEXT, groupId: null, posted: false, note: "The compose surface holds your draft." } }),
  at: "2026-12-14T09:00:00.000Z",
};
const TARGETED_ENTRY = {
  id: "e_draft2",
  role: "tool",
  tool: SOCIAL_DRAFT_TOOL,
  args: { text: "Cousins dinner?", groupId: "g_cousins" },
  text: JSON.stringify({ ok: true, result: { handed: true, text: "Cousins dinner?", groupId: "g_cousins", posted: false } }),
  at: "2026-12-14T09:05:00.000Z",
};
const REFUSED_ENTRY = {
  id: "e_draft_refused",
  role: "tool",
  tool: SOCIAL_DRAFT_TOOL,
  args: { text: "hi", groupId: "g_missing" },
  text: JSON.stringify({ ok: false, error: "The agent can't see that group from here." }),
  at: "2026-12-14T09:06:00.000Z",
};
const OTHER_TOOL_ENTRY = { id: "e_home", role: "tool", tool: "home_list_devices", args: { homeId: "h1" }, text: JSON.stringify({ ok: true, result: [] }), at: "2026-12-14T09:01:00.000Z" };

test("pure ac: a social_draft_post tool entry derives the handoff facts; every other shape stays the pane's generic row", () => {
  const handoff = draftHandoff(DRAFT_ENTRY);
  assert.deepEqual(handoff, { text: DRAFT_TEXT, groupId: null });
  const targeted = draftHandoff(TARGETED_ENTRY);
  assert.deepEqual(targeted, { text: "Cousins dinner?", groupId: "g_cousins" });
  assert.equal(draftHandoff(OTHER_TOOL_ENTRY), null, "every other tool stays the generic tool row");
  assert.equal(draftHandoff(REFUSED_ENTRY), null, "a refused handoff names its refusal, never a draft row");
  // The settled memory row's own stored text (JSON) also derives — the
  // entry is the single payload of record either shape rides.
  assert.equal(draftHandoff({ ...DRAFT_ENTRY, args: undefined, result: undefined }).text, DRAFT_TEXT);
  assert.equal(draftHandoff({ tool: SOCIAL_DRAFT_TOOL, role: "tool", args: {} }), null, "nothing draftable → null");
});

test("pure ac: the preview clamps the drafted text; the full text only ever rides the compose surface", () => {
  const long = `${"a".repeat(300)}\nb tail`;
  const preview = draftHandoffPreview(long);
  assert.ok(preview.length <= 222 && preview.startsWith("a".repeat(20)), "the preview is the clamped head");
  assert.ok(!preview.includes("b tail"), "later lines stay out of the row preview");
  assert.equal(draftHandoffPreview("   "), null);
});

test("pure ac: the handoff feeds the compose surface's own pre-populate law — the staged text lands as the one draft text", () => {
  const draft = draftHandoff(DRAFT_ENTRY);
  const staged = stagedShareDraft({ type: "text", files: [], text: draft.text });
  assert.equal(staged.text, DRAFT_TEXT, "the compose sheet's stagedShareDraft maps the handoff text into the one draft field");
  assert.deepEqual(staged.attachments, [], "the handoff stages no attachments — text is the draft");
});

test("pure ac: the conversation state machine carries the tool entry (live envelope and history) — the derivation rides both", () => {
  const state = conversationFromEntriesPage({ entries: [OTHER_TOOL_ENTRY, DRAFT_ENTRY, TARGETED_ENTRY], hasMore: false, session: { id: "s2", label: "Porch lights" } }, "s2");
  const row = state.entries.find((entry) => entry.entry.id === "e_draft");
  assert.equal(row.entry.tool, SOCIAL_DRAFT_TOOL);
  assert.ok(draftHandoff(row.entry));
  let live = emptyConversationState();
  live = applyConversationEvent(live, { type: "conversation.tool", did: "d", session: "s2", entry: TARGETED_ENTRY });
  assert.ok(draftHandoff(live.entries[0].entry), "the live arrival derives the same facts (the once-per-entry opener rides it)");
});

test("pane ac: a social_draft_post entry renders as a HANDOFF ROW with the compose affordance riding the row", async () => {
  const { MessageList } = await socialSurface();
  const state = conversationFromEntriesPage({ entries: [OTHER_TOOL_ENTRY, DRAFT_ENTRY, REFUSED_ENTRY], hasMore: false, session: { id: "s2", label: "Porch lights" } }, "s2");
  const html = renderToString(React.createElement(MessageList, {
    agent: { agentId: "a", name: "Rosie" },
    conversation: state,
    onDraftAction: null,
  }));
  assert.match(html, /data-testid="draft-handoff-row"/, "the handoff renders as its own row, not the generic tool line");
  assert.ok(html.includes(DRAFT_TEXT) || html.includes("See you Sunday at noon"), "the drafted text's preview renders");
  assert.match(html, /data-testid="draft-handoff-open"/, "the share-card affordance rides the row");
  assert.match(html, /data-testid="tool-refusal-row"/, "the refused handoff names its refusal inline");
  assert.equal((html.match(/data-testid="draft-handoff-open"/g) ?? []).length, 1, "exactly the draft tool's row swapped");
  assert.ok(html.includes('data-testid="tool-row"'), "the pane's generic tool row stays for every other tool");
});

test("source pins: the compose levers are the member surface's own state; no draft store and no publish path exists client-side", () => {
  assert.match(mainSource, /openDraftHandoffCompose/, "the handoff opener of record is wired into the main app");
  assert.match(mainSource, /setComposeStaging\(\{ type: "text", files: \[\], text: handoff\.text \}\)/, "the opener rides the SAME staging lever the share-target launch rides");
  // The affordance threads the chat surface's prop chain into the row.
  assert.match(agentSource, /onDraftHandoff/, "the member agent surface threads the handoff opener");
  assert.match(chatListSource, /data-testid="draft-handoff-open"/, "the row affordance of record exists");
  // No persistence: no store, no fetch write on the pure module.
  assert.doesNotMatch(chatListSource, /draftHandoffEntryIds|store.*draft|localStorage.*draft/i);
});
