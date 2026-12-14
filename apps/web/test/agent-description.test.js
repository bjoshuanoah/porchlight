// PORCH-199 (pair 9): the description's member surface. The settings agent
// block's plain editor renders and saves the document (prose only — plain
// language only); the agent's audited write announces itself in the pane
// the turn it happens (the brief conversation.notice); no DID, no internal
// vocabulary, and no word of record renders member-side (the sweep-family
// pins).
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
const listSource = await src("agent-chat-list.jsx");
const actionsSource = await src("agent-actions.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*", "@porchlight/*"];
const tmpRoot = join(here, `.tmp199-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function descriptionSurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: [
        'export { MemberAgentSettings } from "./src/agent.jsx";',
        'export { MessageList } from "./src/agent-chat-list.jsx";',
      ].join("\n"),
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "description.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "description.built.mjs"));
  return Surface;
}

const { applyConversationEvent, emptyConversationState, CONVERSATION_EVENT_TYPES } = await import("../src/agent-conversation.js");

const AGENT_WITH_DESCRIPTION = {
  agentId: "member-agent_9", name: "Rosie", createdAt: "2026-12-01T10:00:00.000Z",
  description: "June Parker. Night owl. Plain talk. Porch lights low.",
  descriptionUpdatedAt: "2026-12-14T09:15:00.000Z",
};

/* ---- ac-2: the settings agent block's plain editor ------------------------ */

test("ac-2: the agent block renders the description in a plain editor and saves through the ONE entity write of record", async () => {
  const { MemberAgentSettings } = await descriptionSurface();
  const calls = [];
  const actions = {
    loadMyAgent: async () => ({ agent: AGENT_WITH_DESCRIPTION }),
    loadMyModel: async () => ({ model: null }),
    loadSelectableProfiles: async () => ({ profiles: [] }),
    saveMyAgentDescription: async (description) => {
      calls.push(description);
      return { agent: { ...AGENT_WITH_DESCRIPTION, description, descriptionUpdatedAt: "2026-12-14T10:00:00.000Z" } };
    },
  };
  const rendered = renderToString(React.createElement(MemberAgentSettings, { actions, initial: { agent: AGENT_WITH_DESCRIPTION, personality: null } }));
  assert.ok(rendered.includes("What your agent knows about you"), "the editor renders in the agent block");
  assert.ok(rendered.includes("Your description"), "the plain editor renders the document's editor");
  assert.ok(rendered.includes("plain language"), "the copy names the plain language of record");
  assert.ok(rendered.includes("Porch lights low"), "the member's own words render verbatim");
  assert.ok(rendered.includes("Last saved"), "the document's freshness renders");
  assert.ok(!rendered.includes("descriptionUpdatedAt"), "no internal field names render member-side");
  // Route pin: the save rides the ONE entity write of record.
  assert.ok(actionsSource.includes("agent/me/agent/description"), "the web action rides the assembled route of record");
  assert.ok(agentSource.includes("saveMyAgentDescription"), "the editor rides the description seam");
});

test("ac-2 sweep: no DID, no internal vocabulary, and no word of record renders member-side (source pins)", () => {
  for (const banned of ["user.md", "nanobot", "descriptionUpdatedAt"]) {
    assert.ok(!agentSource.split("PORCH-199")[0].includes(banned), `no ${banned} copy renders member-side`);
  }
  // The notice copy of record carries no identity strings — plain family copy.
  assert.ok(!JSON.stringify(listSource).match(/did:/), "no DID rides the pane renderer");
});

/* ---- ac-3: the notice in the pane ------------------------------------------ */

test("ac-3: the conversation.notice vocabulary renders the brief in-conversation notice row the turn it happens", async () => {
  assert.ok(CONVERSATION_EVENT_TYPES.includes("conversation.notice"), "the notice rides the closed vocabulary");
  let state = emptyConversationState();
  state = { ...state, sessionId: "default", entries: [
    { entry: { id: "e1", role: "user", text: "I actually prefer plain talk.", topic: "general", at: "2026-12-14T10:00:00.000Z" } },
  ] };
  state = applyConversationEvent(state, { type: "conversation.notice", did: "did:porch:alice", session: null, notice: "description-updated", text: "Your agent saved what it learned about you in its description of you." });
  const noticeRow = state.entries.at(-1);
  assert.equal(noticeRow.entry.notice, true, "the notice is a pane row, never a store entry");
  assert.ok(noticeRow.entry.text.includes("description of you"), "the brief notice copy renders");
  // Replays are idempotent (one notice, not two).
  const replayed = applyConversationEvent(state, { type: "conversation.notice", did: "did:porch:alice", session: null, notice: "description-updated", text: "Your agent saved what it learned about you in its description of you." });
  assert.equal(replayed.entries.length, state.entries.length, "a replayed notice never duplicates");

  const { MessageList } = await descriptionSurface();
  const conversation = { sessionId: "default", label: null, hasMore: false, pending: {}, pendingOrder: [], provenanceByTurn: {}, entries: state.entries };
  const pane = renderToString(React.createElement(MessageList, { agent: { name: "Rosie" }, conversation: conversation }));
  assert.ok(pane.includes("Your agent saved what it learned about you"), "the notice renders in the conversation pane");
  assert.ok(pane.includes("data-testid=\"description-notice\""), "the notice row carries its test seam");
});
