// PORCH-173 → PORCH-182: member memory management is curation on the
// topics themselves (the runtime's tri-state, rendered by the brain icon's
// color states in the topics menu). The honest-view memory panel retired
// with the surface rebuild (the Dec 13 reference ruling: no memory panel
// renders in the reference at all — curation is icon-driven on the topic
// row), so this suite pins the rebuilt surface's curation contract: the
// tri-state icon cycle, the verbatim tooltips, the one runtime write path,
// and the sweep of what must never render member-side.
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
const topicsSource = await src("agent-chat-topics.jsx");
const curationSource = await src("agent-chat-curation.js");
const actionsSource = await src("agent-actions.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp173-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function curationSurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: [
        'export { TopicSelector, TopicMenuBody, curationStateOf } from "./src/agent-chat-topics.jsx";',
        'export { AgentChatSurface, topicRowsFor } from "./src/agent-chat-surface.jsx";',
      ].join("\n"),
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

// The topic rows of record (GET /me/topics) as the member surface renders
// them: title, summary, and the curation state, WITH every leak class a
// fixture can carry — the row reader is field-by-field and never prints
// internals.
const TOPICS = [
  { topic: "porch", title: "Porch lights", summary: "Three floods and a sensor.", entries: 3, remembered: true, deprecated: false, setBy: "member", at: "2026-11-29T13:00:00.000Z" },
  { topic: "weekend", title: "Weekend plans", summary: "Saturday errands.", entries: 2, remembered: true, deprecated: false, setBy: "agent", at: "2026-11-28T19:00:00.000Z" },
  { topic: "groceries", title: "Groceries", summary: null, entries: 1, remembered: false, deprecated: false, state: null, setBy: null, at: null, did: "did:porchlight:member", endpoint: "http://192.168.1.24:11434", token: "sk-live-a1b2c3", credentialRef: "secret-ref:engine-cred" },
  { topic: "old-plan", title: "The old plan", summary: "Retired.", entries: 4, remembered: true, deprecated: true, deprecatedManuallySet: true, setBy: "member", at: null },
];

/* ---- tests ---------------------------------------------------------------- */

test("the topics of record render named with the tri-state curation icons carried by color", async () => {
  const { TopicMenuBody, curationStateOf } = await curationSurface();
  const body = renderToString(React.createElement(TopicMenuBody, { topics: TOPICS, onPick: () => {}, onCurate: () => {} }));
  for (const probe of ["Porch lights", "Weekend plans", "Groceries", "The old plan", "Three floods and a sensor."]) {
    assert.ok(body.includes(probe), `the topic row renders its row of record: ${probe}`);
  }
  // The color IS the state: gray = not remembered, teal = remembered, red
  // = retired (deprecated wins whenever both are ever set). The tooltip is
  // the copy of record verbatim.
  assert.equal(curationStateOf({ deprecated: true, remembered: true }), "retired");
  assert.equal(curationStateOf({ remembered: true }), "remembered");
  assert.equal(curationStateOf({}), "not-remembered");
  for (const state of ["remembered", "not-remembered", "retired"]) {
    assert.ok(body.includes(`data-topic-state="${state}"`), `the tri-state icon renders the ${state} state`);
  }
  assert.ok(body.includes("Keep in agent&#x27;s memory"), "the action tooltip of record renders");
  assert.ok(body.includes("Deprecated — click to reset"), "the retired tooltip of record renders");
  // The ruled color-to-state map is contract data pinned verbatim:
  assert.match(curationSource, /#9e9e9e/);
  assert.match(curationSource, /#06b6d4/);
  assert.match(curationSource, /#ef4444/);
});

test("the curation cycle writes through the one runtime path and re-reads the store — the member's choices are protected", async () => {
  await curationSurface();
  // The affordance-action cycle: one click advances one state; a retired
  // topic resets member-only.
  assert.match(agentSource, /row\.deprecated \? "un-retire" : row\.remembered \? "retire" : "remember"/,
    "gray → teal (remember), teal → red (retire), red → member-only reset (un-retire)");
  // PORCH-270: the demote path of record rides beside the cycle — the
  // member's demote on a REMEMBERED topic lands the protected gray via the
  // runtime's own set-down write, never the icon advance through
  // retirement, and through the ONE curation path (the same wire below).
  assert.match(agentSource, /demote \? "set-down"/,
    "the demote control rides the set-down write of record (the protected gray landing)");
  // The one write path rides the runtime's curation route; no parallel
  // curation store or second path exists.
  assert.match(actionsSource, /agent\/me\/memory\/topics/,
    "the tri-state writes through the runtime's curation path");
  assert.ok(!actionsSource.includes("agent/memory/admin"), "no admin memory path exists anywhere on the wire");
  // The write re-reads the topics of record (one store, no invented state):
  assert.match(agentSource, /actions\.curateTopic\(row\.topic, action\)/, "the icon's click curates the topic");
  assert.match(agentSource, /await refreshTopics\(\)/, "the write re-reads the topics of record from the one store");
  // Curation never navigates the row (stopPropagation) and the cycle's
  // busy state rides the icon rather than the whole menu:
  assert.match(topicsSource, /event\.stopPropagation\(\)/, "a curation click never navigates the topic");
});

test("curation renders nowhere a memory panel does — the panel died with the rebuild", async () => {
  await curationSurface();
  // The reference carries NO memory panel: the honest view, its toggle,
  // and the dead vocabulary family ("Set down", "Always carried",
  // "essentials") left the surface with the rebuild.
  const surfaces = [agentSource, surfaceSource, topicsSource, actionsSource];
  for (const source of surfaces) {
    assert.ok(!source.includes("MemoryPanel"), "the memory panel no longer exists");
    assert.ok(!source.includes("What your agent remembers"), "the retired view toggle no longer exists");
    assert.ok(!source.includes("Always carried"), "the retired essentials tier no longer exists");
    if (source !== actionsSource && source !== agentSource) assert.ok(!source.includes('"set-down"'), "the retired vocabulary leaves the surfaces (the action name rides the wire contract only)");
    assert.ok(!source.includes("essentials"), "the retired essentials vocabulary renders nowhere");
  }
  // The internal word of record renders nowhere on the member surfaces:
  for (const source of [agentSource, surfaceSource, topicsSource]) {
    assert.ok(!source.toLowerCase().includes("soul"), "the member agent surface never carries the internal word");
  }
});

test("the topics layer is wired on the member agent surface through the one actions seam", async () => {
  const { AgentChatSurface } = await curationSurface();
  // The member agent surface carries the chat; the topics selector rides
  // the sticky header.
  assert.ok(surfaceSource.includes("<TopicSelector"), "the topics selector mounts on the chat header");
  assert.match(agentSource, /actions\.loadTopics\(\)/, "the topics of record read the topics vertical (GET /me/topics)");
  // The sweep: the topic row reader is field-by-field — the leak classes
  // the fixture can carry never print.
  const body = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, memberLabel: "June",
    conversation: { sessionId: "default", label: null, hasMore: false, entries: [
      { entry: { id: "e1", role: "user", text: "What cameras light up tonight?", topic: "porch", at: "2026-11-28T18:00:00.000Z" } },
    ], pending: {}, pendingOrder: [], provenanceByTurn: {}, thinking: {}, retries: {} },
    conversations: [], topics: TOPICS, degraded: null, onSend: () => {},
  }));
  for (const never of [
    "192.168.1.24", "sk-live-a1b2c3", "secret-ref:engine-cred", "did:porchlight:member",
    "credentialRef", "deprecatedManuallySet", "setBy",
  ]) {
    assert.ok(!body.includes(never), `must never render member-side: ${never}`);
  }
});
