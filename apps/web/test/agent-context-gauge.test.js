// PORCH-280 (pair 15): the context gauge's surface proof — the 24px donut
// renders in the composer chrome immediately before the attachments icon on
// BOTH forms while the composer is EMPTY (the composer is the one shared
// render site; one DOM order everywhere), the rendered percentage and band
// match the cached last-turn measurement summary, and its click opens the
// breakdown modal with one row per component of record, counts and
// cap/budget shares matching the measured values. No prompt content string
// renders in the modal (the source pin; the sweep family extends). The
// pure surfaces bundle with esbuild and render with react-dom/server (the
// agent-chrome.test.js render pattern). PORCH-290 (pair 1's composer
// toolbar of record, Brian live use Dec 19, 2026) adds the second site:
// while the composer carries text, the donut + attach affordance ride the
// toolbar row above the input; these tests prove both states and the live
// flip between them.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import { emptyConversationState, applyConversationEvent } from "../src/agent-conversation.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const composerSource = await readFile(join(webRoot, "src", "agent-chat-composer.jsx"), "utf8");
const surfaceSource = await readFile(join(webRoot, "src", "agent-chat-surface.jsx"), "utf8");
const gaugeSource = await readFile(join(webRoot, "src", "agent-context-gauge.jsx"), "utf8");
// The comment-free code view of the composer family — source pins run
// against it so the family's own law comments never trip them.
const composerCode = composerSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp280-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Built = null;
async function gaugeSuite() {
  if (Built) return Built;
  await build({
    stdin: {
      contents: [
        'export { ChatComposer } from "./src/agent-chat-composer.jsx";',
        'export { BreakdownBody, bandColorOf } from "./src/agent-context-gauge.jsx";',
      ].join("\n"),
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "gauge.built.mjs"), logLevel: "silent",
  });
  Built = await import(join(tmpRoot, "gauge.built.mjs"));
  return Built;
}

/** The turn's measurement summary of record (the exact shape the settle
 * frame carries; values matching a real measured turn). */
const SUMMARY = {
  budget: 20000,
  total: 12450,
  percent: 62,
  band: "yellow",
  rows: [
    { id: "identity", label: "Identity & standing context", tokens: 1240, cap: 1500, flagged: false },
    { id: "soul", label: "Agent personality", tokens: 502, cap: 500, flagged: true },
    { id: "profile", label: "User profile", tokens: 512, cap: 500, flagged: true },
    { id: "importantInfo", label: "Important info", tokens: 380, cap: 500, flagged: false },
    { id: "summaries", label: "Topic summaries", tokens: 4010, cap: 2000, flagged: false },
    { id: "backbone", label: "Todos & goals", tokens: 260, cap: 400, flagged: false },
    { id: "skills", label: "Skills & tools", tokens: 0, cap: 400, flagged: false },
    { id: "window", label: "Active conversation window", tokens: 5286, cap: null, flagged: false },
    { id: "activeMessage", label: "Active message", tokens: 260, cap: null, flagged: false },
  ],
};

/** The conversation's entry texts — the sweep's content strings that must
 * NEVER render in the modal (counts and labels only). */
const CONTENT_OF_RECORD = [
  "the member's own words about their garage project",
  "the agent's answer with its own private phrasing",
];

function composerWith(summary, extra = {}) {
  return renderToString(React.createElement(Built.ChatComposer, {
    agent: { agentId: "member-agent_1", name: "Rosie" },
    contextSummary: summary,
    onSend: () => {}, onStop: () => {},
    ...extra,
  }));
}

/* ---- ac-3: the 24px donut, both forms, the modal, the source pin --------- */

test("PORCH-280 ac-3 (PORCH-290 bound to the EMPTY composer): the 24px donut renders immediately before the attachments icon in the composer chrome — one shared render site, one DOM order, both forms", async () => {
  await gaugeSuite();
  const html = composerWith(SUMMARY, { draft: "" });
  const gaugeAt = html.indexOf('data-testid="context-gauge"');
  const attachAt = html.indexOf('data-testid="workspace-intake"');
  assert.ok(gaugeAt > -1, "the context gauge renders in the composer chrome");
  assert.ok(attachAt > gaugeAt, "the donut renders BEFORE the attachments icon");
  // Nothing interactive renders between them (immediately before): the gauge's
  // close is the attach control's next render (MUI's own style tags sit
  // between; no other control ever does).
  const betweenIDs = [...html.slice(gaugeAt, attachAt).matchAll(/data-testid="([^"]+)"/g)].map((mark) => mark[1]);
  assert.ok(betweenIDs.every((id) => id === "context-gauge" || id === "context-gauge-donut"),
    "the gauge is the immediate neighbor of the attachments icon — no control between");
  // The 24px measure of record rides the donut's own svg geometry
  // (attribute order is the render's; both attributes ride the tag).
  const donutTag = html.match(/<svg[^>]*data-testid="context-gauge-donut"[^>]*>/)?.[0];
  assert.ok(donutTag, "the donut svg renders in the chrome");
  assert.match(donutTag, /width="24"/, "the donut renders 24px wide");
  assert.match(donutTag, /height="24"/, "the donut renders 24px tall");
  // Both forms: the composer is the ONE shared render site — the surface
  // carries exactly one ChatComposer invocation (the mobile drawer swaps
  // the left panel, never the composer), so the donut's DOM order above
  // is the order on both forms by construction.
  const renderSites = surfaceSource.match(/<ChatComposer\b/g) ?? [];
  assert.equal(renderSites.length, 1, "exactly one composer render site (both forms ride the same DOM order)");
  // The composer carries no form branch of its own between the gauge and
  // the attach icon (one shared chrome everywhere).
  const chromeSlice = composerSource.slice(composerSource.indexOf("data-testid=\"context-gauge\""), composerSource.indexOf("data-testid=\"workspace-intake\""));
  assert.ok(!/\{\s*mobile/.test(chromeSlice), "the composer chrome carries no form branch between the gauge and the attach icon");
});

test("PORCH-280 ac-3: the rendered percentage and band match the measured turn summary — the yellow band of a 62% turn", async () => {
  await gaugeSuite();
  const html = composerWith(SUMMARY);
  // The percentage text rides the donut ("62%"), and the band's arc is the
  // yellow of record on a 62% turn (green ≤ 50, yellow ≤ 80, red past 80).
  assert.match(html, />62%<\/text>/, "the donut renders the measured percentage, not a rounded guess");
  const donut = html.slice(html.indexOf('data-testid="context-gauge-donut"') - 800, html.indexOf('data-testid="context-gauge-donut"') + 900);
  assert.match(donut, /stroke="#ed6c02"/, "the yellow band renders on the 62% turn");
  const green = composerWith({ ...SUMMARY, percent: 12, band: "green" });
  assert.match(green, /stroke="#2e7d32"/, "the green band renders under the 50% band");
  const red = composerWith({ ...SUMMARY, percent: 93, band: "red" });
  assert.match(red, /stroke="#d32f2f"/, "the red band renders past the 80% band");
  // No tooltip beyond the percentage; no content strings in the gauge.
  assert.doesNotMatch(gaugeSource, /entry\.text|row\.text|provenance/, "the gauge family renders counts and labels only (the source pin)");
});

test("PORCH-283 rework: the modal's flag of record is honest — an over-cap member block renders its true over-cap numbers, a clamped copy renders held-at-cap", async () => {
  await gaugeSuite();
  const summary = {
    ...SUMMARY,
    rows: SUMMARY.rows.map((row) => (
      row.id === "profile" ? { ...row, flagged: true, tokens: 693, cap: 500 }
        : row.id === "importantInfo" ? { ...row, flagged: true, tokens: 500, cap: 500 }
          : row
    )),
  };
  const html = renderToString(React.createElement(Built.BreakdownBody, { summary }));
  assert.match(html, /over cap \(693\/500\)/, "the member-authored block composed WHOLE past its allotment renders OVER CAP with its true numbers (it was never held)");
  const held = (html.match(/held at its cap/g) ?? []).length;
  assert.equal(held, 1, "a clamped copy at its cap renders the held-at-cap line exactly once — the over-cap composition never reads as held");
});

test("PORCH-280 ac-3: the breakdown modal lists every component of record with its token count and cap or budget share, over-cap blocks flagged", async () => {
  await gaugeSuite();
  const html = renderToString(React.createElement(Built.BreakdownBody, { summary: SUMMARY }));
  assert.match(html, /data-testid="context-breakdown-title"/, "the breakdown modal opens over the gauge click");
  assert.match(html, /12,450 of 20,000 tokens \(62%\)/, "the total renders against the measured budget and percent");
  const rows = (html.match(/data-testid="context-breakdown-row"/g) ?? []).length;
  assert.equal(rows, 9, "one row per component of record");
  for (const marker of ["Active conversation window", "Active message", "Topic summaries", "Agent personality", "User profile", "Important info", "Todos & goals", "Skills & tools", "Identity & standing context"]) {
    assert.ok(html.includes(marker) || html.includes(marker.replace("&", "&amp;")), `the modal labels the component of record: ${marker}`);
  }
  // Counts match the measured values; runtime rows render their budget
  // share, standing rows their cap. (SSR composes "&" as its entity; the
  // label sweep reads the plain words.)
  assert.match(html, />5,286</, "the window's measured token count renders");
  assert.match(html, /cap 2,000/, "standing rows render their cap");
  assert.match(html, /of 20,000/, "runtime rows render their budget share");
  // Over-cap blocks render flagged (the compose-time flag riding the row).
  const flagged = (html.match(/data-testid="context-breakdown-flag"/g) ?? []).length;
  assert.equal(flagged, 2, "exactly the two over-cap member-authored blocks render flagged");
  // The source pin: NO prompt content string renders in the modal —
  // counts, labels, and shares only (the sweep family extends).
  for (const content of CONTENT_OF_RECORD) {
    assert.ok(!html.includes(content), `no prompt content renders in the modal ("${content.slice(0, 24)}…")`);
  }
  assert.doesNotMatch(gaugeSource, /entry\b|rows\.map.*text/i, "the modal renders from the summary shape alone");
});

test("PORCH-280 ac-3: the settled measurement summary updates the gauge's cached last-turn summary, and the fresh summary supersedes a stale shape", async () => {
  let state = { ...emptyConversationState(), sessionId: "s1" };
  state = applyConversationEvent(state, {
    type: "conversation.state", did: "m1", session: "s1", turnId: "t1",
    provenance: { provider: "ollama", providerClass: "local", modelId: "m4", at: "2026-12-19T00:00:00Z" },
    context: SUMMARY,
  });
  assert.equal(state.contextSummary.percent, 62, "the cached last-turn summary carries the settle's measured percentage");
  assert.equal(state.contextSummary.rows.length, 9);
  // A settle frame whose context does not validate composes nothing — the
  // previous summary stays (counts and labels only, never a guess).
  state = applyConversationEvent(state, {
    type: "conversation.state", did: "m1", session: "s1", turnId: "t2",
    provenance: { provider: "ollama", providerClass: "local", modelId: "m4", at: "2026-12-19T00:01:00Z" },
    context: { budget: "many", rows: "nope" },
  });
  assert.equal(state.contextSummary.percent, 62, "the invalid frame composes nothing — the last measured summary stands");
  // The next settle's fresh measurement supersedes the cache.
  state = applyConversationEvent(state, {
    type: "conversation.state", did: "m1", session: "s1", turnId: "t3",
    provenance: { provider: "ollama", providerClass: "local", modelId: "m4", at: "2026-12-19T00:02:00Z" },
    context: { ...SUMMARY, percent: 71, total: 14200, band: "yellow" },
  });
  assert.equal(state.contextSummary.percent, 71, "the fresh settle's measurement supersedes the cached summary");
});

/* ---- PORCH-289 (pair 15 amendment, Brian Dec 19, 2026): the honest gauge percentage ------ */

test("PORCH-289 ac-2: an over-budget turn renders the honest percentage — the label states the true figure, the arc saturates, the modal carries the truth, both forms", async () => {
  await gaugeSuite();
  // The live reading of record class (139,768 of a 20,000 budget) renders
  // its true quotient — never a 100% clamp.
  const over = { ...SUMMARY, budget: 20000, total: 139768, percent: 699, band: "red" };
  const html = composerWith(over);
  assert.match(html, />699%<\/text>/, "the donut's label states the measured percentage over budget — never a 100% clamp");
  assert.match(html, /aria-label="Context: 699% of budget"/, "the donut's accessible label states the true figure");
  // The arc saturates the ring at the ceiling (the sanctioned display form
  // for a past-100% quotient) — the label stays the honest figure.
  const circumference = 2 * Math.PI * 10;
  assert.match(html, new RegExp(`stroke-dasharray="${circumference} 0"`), "the arc saturates the whole ring past 100%");
  const modal = renderToString(React.createElement(Built.BreakdownBody, { summary: over }));
  assert.match(modal, /139,768 of 20,000 tokens \(699%\)/, "the breakdown modal carries the true totals and quotient");
  // The data path: the settle frame's honest figure caches — the window's
  // shape guard never refuses a past-100 percentage (both forms ride the
  // one shared composer render site, so this is the both-forms proof).
  let state = { ...emptyConversationState(), sessionId: "s1" };
  state = applyConversationEvent(state, {
    type: "conversation.state", did: "m1", session: "s1", turnId: "t1",
    provenance: { provider: "ollama", providerClass: "local", modelId: "m4", at: "2026-12-19T00:03:00Z" },
    context: over,
  });
  assert.equal(state.contextSummary.percent, 699, "the honest over-budget summary caches (the shape guard carries no percent ceiling)");
});

test("PORCH-289 ac-2: the 100% clamp retires by source pin — the label composes from the summary's percent untouched in the gauge family", () => {
  // The donut's own arc saturation is the sanctioned display form; the
  // LABEL never derives from a ceiling. The gauge family source composes
  // no Math.min(100 clamp.
  assert.doesNotMatch(gaugeSource, /Math\.min\(\s*100/, "the gauge composes no 100% ceiling");
  assert.match(gaugeSource, /\{percent \? `\$\{percent\}%` : ""\}/, "the label renders the summary's measured percent untouched");
});

/* ---- PORCH-290 (pair 1's composer toolbar of record + pair 15's
   conditional donut site, Brian live use Dec 19, 2026): while the composer
   carries text, the attach affordance + gauge donut ride a toolbar row
   ABOVE the input; the empty composer keeps the shipped inline
   composition; the flip is live in both directions. ---------------------- */

test("PORCH-290 ac-1: while the composer carries text, the attach affordance and gauge donut render in a toolbar row ABOVE the input — donut immediately before attach, no icon beside the input, input at full width, both forms", async () => {
  await gaugeSuite();
  const html = composerWith(SUMMARY, { draft: "thinking about the garage" });
  // The toolbar row renders above the input row.
  const toolbarAt = html.indexOf('data-testid="chat-composer-toolbar"');
  assert.ok(toolbarAt > -1, "the composer toolbar renders while the composer carries text");
  const gaugeAt = html.indexOf('data-testid="context-gauge"');
  const attachAt = html.indexOf('data-testid="workspace-intake"');
  const inputAt = html.indexOf('data-testid="chat-input"');
  assert.ok(toolbarAt < gaugeAt && toolbarAt < attachAt, "the toolbar row sits entirely ABOVE the input row's controls");
  assert.ok(attachAt > gaugeAt, "the donut renders immediately BEFORE the attach affordance (pair 15's adjacency inside the toolbar)");
  const between = [...html.slice(gaugeAt, attachAt).matchAll(/data-testid="([^"]+)"/g)].map((mark) => mark[1]);
  assert.ok(between.every((id) => id === "context-gauge" || id === "context-gauge-donut"), "the gauge is the attach affordance's immediate neighbor — no control between");
  // Each control renders exactly once; both live above the input.
  assert.equal((html.match(/data-testid="context-gauge"/g) ?? []).length, 1, "exactly one gauge render site in the typing state");
  assert.equal((html.match(/data-testid="workspace-intake"/g) ?? []).length, 1, "exactly one attach render site in the typing state");
  // No icon beside the input: the form row carries only the field and the
  // labeled action controls — no gauge, no attach affordance inline.
  const formAt = html.lastIndexOf('component="form"', inputAt);
  const inlineRow = html.slice(formAt, inputAt);
  assert.doesNotMatch(inlineRow, /data-testid="context-gauge"|data-testid="workspace-intake"/, "no icon renders inline beside the input while typing — the input keeps its full available width");
  // Both forms: the composer is still the ONE shared render site (the
  // mobile drawer swaps the left panel, never the composer), so this DOM
  // order is the order on both forms by construction.
  const renderSites = surfaceSource.match(/<ChatComposer\b/g) ?? [];
  assert.equal(renderSites.length, 1, "exactly one composer render site (both forms ride the same DOM order)");
});

test("PORCH-290 ac-2: an empty composer keeps the shipped inline composition — no toolbar row renders above the input", async () => {
  await gaugeSuite();
  const html = composerWith(SUMMARY, { draft: "" });
  assert.ok(!html.includes('data-testid="chat-composer-toolbar"'), "no toolbar row renders above the input on the empty composer");
  const gaugeAt = html.indexOf('data-testid="context-gauge"');
  const attachAt = html.indexOf('data-testid="workspace-intake"');
  const inputAt = html.indexOf('data-testid="chat-input"');
  assert.ok(gaugeAt > -1 && attachAt > -1, "the gauge and attach affordance render in the composer chrome");
  assert.ok(gaugeAt < attachAt && attachAt < inputAt, "the shipped inline order holds: donut, attach icon, then the input");
  // A whitespace-only draft holds the idle composition too (a stray space
  // never flinches the chrome).
  const spaced = composerWith(SUMMARY, { draft: "  " });
  assert.ok(!spaced.includes('data-testid="chat-composer-toolbar"'), "a whitespace-only draft keeps the idle composition");
});

test("PORCH-290 ac-3: the flip is live in both directions with no stuck state — the same chrome elements render at both sites, so modal and attach behavior are identical from each", async () => {
  await gaugeSuite();
  // Gaining text: the chrome relocates from the inline site to the
  // toolbar; losing text: it relocates back. Each render is the same
  // component with only the draft changed.
  const idle = composerWith(SUMMARY, { draft: "" });
  const typing = composerWith(SUMMARY, { draft: "a real note" });
  assert.ok(idle.includes('data-testid="chat-composer"') && !idle.includes('data-testid="chat-composer-toolbar"'), "the empty composer carries no toolbar");
  assert.ok(typing.includes('data-testid="chat-composer-toolbar"'), "the typing composer carries the toolbar");
  assert.ok(!typing.match(/data-testid="context-gauge".*data-testid="chat-input"[\s\S]*data-testid="workspace-intake"/), "no inline chrome survives the flip to typing — no stuck state");
  const back = composerWith(SUMMARY, { draft: "" });
  assert.equal(back, idle, "losing text lands the exact shipped idle composition again — the flip back is live");
  // The SAME two chrome elements feed both sites: one gauge element, one
  // attach element — the breakdown modal and the attach behaviors are
  // identical from both sites by construction.
  assert.match(composerSource, /const toolbarVisible = draft\.trim\(\)\.length > 0;/, "the render site resolves from ONE derivation on the draft");
  const gaugeSites = [...composerSource.matchAll(/gaugeChrome/g)].length;
  const attachSites = [...composerSource.matchAll(/attachChrome/g)].length;
  assert.equal(gaugeSites, 3, "one gauge element definition + one render site per state (empty, typing) — the same element renders at whichever site resolves");
  assert.equal(attachSites, 3, "one attach element definition + one render site per state (empty, typing) — same element, one seam");
  // No duplicated chrome JSX: the attach affordance and gauge are composed
  // once in the whole composer family.
  assert.equal((composerSource.match(/data-testid="workspace-intake"/g) ?? []).length, 1, "the attach affordance is composed exactly once in the family (no duplicated attach copy; the rendered form carries button + hidden input as one element)");
  assert.equal((composerSource.match(/<ContextGauge\b/g) ?? []).length, 1, "exactly one gauge invocation in the composer family");
  // The gauge's own internals are untouched by the relocation: the modal's
  // open state rides the ContextGauge component itself, identical at both
  // sites (PORCH-280's modal proof carries unchanged below).
});

test("PORCH-290 ac-4: the relocation is render-layer only — no store seam, no gauge data-path change, and the surface laws' source pins stand", () => {
  // The composer imports no store, no conversation-state module, no
  // transport: the chrome flip composes nothing into the store — the
  // conversation records render byte-identical through rendering.
  // PORCH-349: the composer additionally imports ONE pure decision module
  // (send-recovery.js — the draft-restore decision of record); it imports
  // no store, no conversation-state module, no transport, so the render-
  // layer posture stands.
  assert.doesNotMatch(composerSource, /from "\.\/(agent-conversation|store|api|live|realtime)/, "the composer family imports no store or transport module");
  assert.equal((composerSource.match(/^import /gm) ?? []).length, 11, "the composer's import set carries no store or transport module (render-layer only; PORCH-349 adds one pure decision module)");
  // The gauge data path rides unchanged: the same cached last-turn summary
  // feeds the chrome at either site (the composer renders the same
  // gaugeChrome element from contextSummary in both states — proven by
  // ac-1/ac-2 renders); the gauge source is untouched by this task.
  assert.match(gaugeSource, /export function ContextGauge\(\{ summary = null \}\)/, "the gauge component's contract (summary in, modal out) is unchanged");
  // The surface laws' pins stand in the composer family, all states: one
  // thinking status (the composer-attached indicator retired by PORCH-228).
  assert.ok(!composerCode.includes('data-testid="composer-activity"'), "no second thinking indicator renders beside the composer (PORCH-228's pin)");
});
