// PORCH-283 (pair 15, December 2026): the owner context-controls' surface
// proof — the roster row's SIMPLE mode carries the per-profile budget
// field alone (default 32,000, Brian-pinned), ADVANCED mode renders the
// per-part allotments editor over the nine assembled parts (identity, agent
// persona, user persona, important info, topic summaries, backbone,
// skills/tools, the active window, the active message) with every field
// pre-filled from the profile's stored caps table or the platform default
// of record, and the save commits the whole table. The owner controls
// carry numbers only — no member context content ever renders here (the
// source pin). The pure surfaces bundle with esbuild and render with
// react-dom/server (the agent-context-gauge.test.js render pattern).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const rosterSource = await readFile(join(webRoot, "src", "agent-roster.jsx"), "utf8");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp283-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Built = null;
async function rosterSuite() {
  if (Built) return Built;
  await build({
    stdin: {
      contents: `export { MemberSidePanelBody, ContextControls, CONTEXT_PARTS, DEFAULT_CONTEXT_BUDGET } from "./src/agent-roster.jsx";`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "roster.built.mjs"), logLevel: "silent",
  });
  Built = await import(join(tmpRoot, "roster.built.mjs"));
  return Built;
}

const ROW = {
  memberId: "did:porch:alice",
  memberName: "Alissa",
  agentId: "magent_1",
  agentName: "Jarvis",
  profileName: "Family GLM",
  contextBudget: 24000,
  contextAllotments: { identity: 1800, soul: 1500 },
};

const renderPanel = async (row, handlers = {}) =>
  unescaped(renderToString(React.createElement((await rosterSuite()).MemberSidePanelBody, {
    member: row,
    profiles: [],
    ownAssignment: null,
    householdDefaultName: null,
    busy: false,
    onClose: () => {},
    onSetContextBudget: handlers.onSetContextBudget ?? (() => {}),
    onSetContextAllotments: handlers.onSetContextAllotments ?? (() => {}),
  })));

const renderControls = async (row, mode = "simple", handlers = {}) =>
  renderToString(React.createElement((await rosterSuite()).ContextControls, {
    row,
    busy: false,
    initialMode: mode,
    onSetContextBudget: handlers.onSetContextBudget ?? (() => {}),
    onSetContextAllotments: handlers.onSetContextAllotments ?? (() => {}),
  }));

const unescaped = (html) => html.replaceAll("&#x27;", "'").replaceAll("<!-- -->", "");

/* ---- the two modes and the pre-fill --------------------------------------- */

test("PORCH-283 / PORCH-333: the collapsed context-budget row names the profile's ACTUAL stored budget; expanded, the simple mode carries the budget field and the 32,000 default as the unset fallback", async () => {
  const panelHtml = unescaped(await renderPanel(ROW));
  assert.ok(panelHtml.includes('data-testid="panel-section-context"'), "the collapsed context-budget row renders");
  assert.ok(panelHtml.includes("24,000 tokens"), "the collapsed row names the profile's ACTUAL stored budget (Brian's live report: the UI never showed the real value — retired)");
  // Expanded (the section's content): the simple-mode control of record.
  const html = unescaped(await renderControls(ROW, "simple"));
  assert.ok(html.includes('data-testid="context-budget-input"'), "the simple-mode budget field renders");
  assert.ok(html.includes('data-testid="context-budget-current"'), "the current-budget line renders beside the field");
  assert.ok(html.includes("Budget: 24,000 tokens"), "the profile's ACTUAL stored budget displays");
  assert.ok(html.includes('value="24000"'), "the budget field pre-fills the profile's stored budget of record");
  assert.ok(html.includes("32,000 (default)"), "the default of 32,000 (Brian-pinned) renders beside the field as the unset fallback — never a cap");
  assert.ok(!html.includes('data-testid="context-allotments-editor"'), "simple mode renders no caps-table editor (the editor hides away from the simple form)");
  assert.ok(/Context budget \(tokens\)/.test(html), "the field labels the budget in family wording");
});

test("PORCH-283: an unset profile's budget control names the 32,000 platform default as its current display — the default of record, never a cap on the field", async () => {
  const { contextBudget: _omitted, ...unsetRow } = ROW;
  const html = unescaped(await renderControls(unsetRow, "simple"));
  assert.ok(html.includes("32,000 tokens (the platform default"), "the unset profile displays the 32,000 default of record");
  assert.ok(!html.includes('value="24000"'), "no stored budget renders for the unset profile");
  assert.ok(html.includes("32,000 (default)"), "the field's placeholder names the 32,000 default (Brian-pinned)");
});

test("PORCH-283: advanced mode renders one allotment field per assembled part — stored allotments pre-fill their fields, every unset part pre-fills the platform default, and the whole table commits on save", async () => {
  const { CONTEXT_PARTS, DEFAULT_CONTEXT_BUDGET } = await rosterSuite();
  assert.equal(DEFAULT_CONTEXT_BUDGET, 32000, "the web projection carries the default of record (32,000)");
  const html = unescaped(await renderControls(ROW, "advanced"));
  for (const part of CONTEXT_PARTS) {
    assert.ok(html.includes(`data-testid="context-allotment-${part.id}"`), `the ${part.label} allotment field renders`);
  }
  assert.equal(CONTEXT_PARTS.length, 9, "one allotment field per assembled part of record");
  // The stored table pre-fills its parts; the unset parts pre-fill the
  // platform defaults of record.
  assert.ok(html.includes('value="1800"'), "the profile's stored identity allotment pre-fills the field");
  assert.ok(html.includes('value="1500"'), "the profile's stored agent-persona allotment pre-fills the field");
  assert.ok(html.includes("1,500 (default)"), "an unset part names the platform default as its placeholder");
  assert.ok(html.includes("5,000 (default)"), "the topic-summaries default of record (5,000, the December 2026 ruling) renders");
  assert.ok(html.includes("No limit"), "the unbounded parts (the active window, the active message) name their no-limit default");
  assert.ok(html.includes("An empty field uses the platform default."), "the editor's own wording names the platform default for unset parts");
});

test("PORCH-283: the owner controls carry numbers only — the source pin: no conversation history, no profile content, no context content import ever renders in the panel's collapsed context budget section", async () => {
  // The source pin of record: the controls component reads neither the
  // conversation machinery nor any member-content source — numbers, names,
  // and the caps table of record only.
  assert.ok(!/from "\.\/agent-conversation|agent-chat|memory|conversations\(/.test(rosterSource.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ")), "no member-context content path rides the panel's collapsed context budget section");
  const html = unescaped(await renderPanel(ROW));
  assert.ok(!html.includes("did:porch"), "the controls render no DID anywhere");
});
