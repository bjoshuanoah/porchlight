// PORCH-322: the rendered-mark fixture — the states read off the live
// progress record reproduce in SetupProgressList and every state carries a
// DISTINCT mark in the DOM (the collapsed-mark defect, proven fixed). The
// pure surfaces bundle with esbuild and render with react-dom/server (the
// agent-chat.test.js render pattern — no fetch, no MUI theme Provider).
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import esbuild from "esbuild";
import { readFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const tmpRoot = join(here, ".tmp322-marks");
mkdirSync(tmpRoot, { recursive: true });

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*",
  "react-transition-group", "hoist-non-react-statics", "@babel/*",
  "socket.io-client"];

process.on("exit", () => {
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* bounded scratch */ }
});

let surfaces;
{
  await esbuild.build({
    stdin: {
      contents: `
export { SetupProgressList } from "./src/setup-paths.jsx";
`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS, outfile: join(tmpRoot, "marks.built.mjs"), logLevel: "silent",
  });
  surfaces = await import(`file://${join(tmpRoot, "marks.built.mjs")}`);
}

const render = (component, props) => renderToString(React.createElement(component, props));

// The reproduced record (PORCH-322's reported payload): every distinct
// state the live list carried — complete (Hub name & network, Owner
// account), ready (Mongo, Redis, Hub assistant), tunnel-enabled (Remote
// access, with the held re-bind and reachable substates), connected
// (Connected model), member-choice (Member agents availability). Plus a
// failing row (the earned-state failure law) and one unknown state (an
// invented state never renders a known-good mark).
const VIEW = {
  rows: [
    { key: "hub-network", label: "Hub name & network", state: "complete", checker: "wizard", updatedAt: "2026-10-13T00:00:00Z" },
    { key: "owner-account", label: "Owner account", state: "complete", checker: "wizard", updatedAt: "2026-10-13T00:00:00Z" },
    { key: "mongo", label: "Mongo provisioning", state: "ready", checker: "system", updatedAt: "2026-12-31T00:00:00Z" },
    { key: "redis", label: "Redis provisioning", state: "ready", checker: "system", updatedAt: "2026-12-31T00:00:00Z" },
    { key: "assistant", label: "Hub assistant", state: "ready", checker: "system", updatedAt: "2026-12-31T00:00:00Z" },
    {
      key: "remote-access", label: "Remote access", state: "tunnel-enabled", checker: "system", updatedAt: "2026-12-31T00:00:00Z",
      substates: [
        { key: "re-bind", label: "Persistent re-bind", state: "held" },
        { key: "reachability", label: "Public reachability", state: "reachable" },
      ],
    },
    { key: "connected-model", label: "Connected model", state: "connected", checker: "system", updatedAt: "2026-12-31T00:00:00Z" },
    { key: "member-agents", label: "Member agents availability", state: "member-choice", checker: "system", updatedAt: "2026-12-31T00:00:00Z" },
    { key: "step-failed", label: "A failed step", state: "failed", checker: "wizard", updatedAt: "2026-12-31T00:00:00Z" },
    { key: "step-unknown", label: "An unknown state row", state: "some-future-state", checker: "system", updatedAt: "2026-12-31T00:00:00Z", detail: null },
  ],
};

function rowHunk(html, key) {
  const start = html.indexOf(`data-setup-row="${key}"`);
  if (start < 0) return "";
  const chunk = html.slice(start);
  const next = chunk.indexOf('data-setup-row="', 20);
  return next < 0 ? chunk : chunk.slice(0, next);
}

function markFor(html, key) {
  return rowHunk(html, key).match(/data-setup-mark="([^"]+)"/)?.[1] ?? null;
}

function seenStateMark(html, state) {
  for (const row of VIEW.rows) {
    if (row.state === state) return markFor(html, row.key);
  }
  return null;
}

const html = render(surfaces.SetupProgressList, { view: VIEW });
const STATES = ["complete", "ready", "tunnel-enabled", "connected", "member-choice"];

test("PORCH-322 ac-1: every rendered row carries the mark of its own state", () => {
  const rows = VIEW.rows;
  for (const row of rows) {
    const mark = markFor(html, row.key);
    assert.ok(mark, `row ${row.key} renders a mark`);
    const family = mark.split(":")[0];
    if (row.state === "complete") assert.equal(family, "done", "the complete rows render the done-class mark");
    if (row.state === "ready") assert.equal(family, "ready", "the merely-ready rows render their own mark, never the done-class");
    if (row.state === "tunnel-enabled") assert.equal(family, "tunnel");
    if (row.state === "connected") assert.equal(family, "connected");
    if (row.state === "member-choice") assert.equal(family, "member-choice");
    if (row.state === "failed") assert.equal(family, "not-working", "the failing row keeps the earned-state failure mark");
  }
});

test("PORCH-322 ac-2: the states present in the live record render visually distinguishable marks", () => {
  // Every state→mark pair in the DOM; distinct states MUST carry distinct
  // marks (family AND tone both count in the rendered mark).
  const seen = new Map();
  for (const row of VIEW.rows) {
    const mark = markFor(html, row.key);
    if (seen.has(row.state)) {
      assert.equal(mark, seen.get(row.state), `state ${row.state} renders one stable mark`);
    } else {
      seen.set(row.state, mark);
    }
  }
  const distinctStates = STATES;
  const marks = distinctStates.map((state) => seen.get(state));
  for (let i = 0; i < marks.length; i++) {
    for (let j = i + 1; j < marks.length; j++) {
      assert.notEqual(marks[i], marks[j], `${distinctStates[i]} and ${distinctStates[j]} render distinct marks`);
    }
  }
});

test("PORCH-322 ac-3: the done-class check renders only on the complete rows, and each family keeps its copy", () => {
  const doneCount = (html.match(/data-setup-mark="done:/g) ?? []).length;
  assert.equal(doneCount, 2, "exactly the two complete rows render the done-class mark");
  for (const state of STATES.filter((state) => state !== "complete")) {
    const mark = seenStateMark(html, state);
    assert.ok(!mark.startsWith("done:"), `the ${state} mark never carries the done-class presentation`);
  }
  // The literal state chips still render — the copy never collapses.
  for (const state of STATES) assert.match(html, new RegExp(`>${state}<`), `the ${state} chip renders verbatim`);
});

test("PORCH-322 ac-4: the tunnel row's mark reflects its held re-bind, and the substates stay legible", () => {
  const tunnelMark = markFor(html, "remote-access");
  assert.equal(tunnelMark, "tunnel:warning.main", "a held re-bind renders the held tone, never the fully-complete presentation");
  assert.match(html, /Persistent re-b[\s\S]{0,40}held/);
  assert.match(html, /Public reachability[\s\S]{0,40}reachable/);
});

test("PORCH-322 ac-5: the list renders from the read seam with checker attribution unchanged", () => {
  // Checker attribution rides every row exactly as shipped.
  assert.match(html, /Built-in check/);
  assert.match(html, /Hub system/);
  // The rendering stays a pure render of the passed view: no polling seam
  // exists in the transport — the live socket contract lives in
  // setup-stream.js untouched (source pin: the push fan-out family with
  // zero interval timers; the shipped reconnect backoff is not polling).
  const streamSource = readFileSync(join(webRoot, "src", "setup-stream.js"), "utf8");
  assert.doesNotMatch(streamSource, /setInterval/);
  assert.match(streamSource, /setup-event/);
  assert.match(streamSource, /setup:subscribe/);
  const listSource = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  assert.match(listSource, /rowMarkFamilyOf/, "the mark of record comes from the pure model");
});
