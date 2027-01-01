// PORCH-343: the Setup & Diagnostics post-decision amendment — the status
// rows are the page; decided and completed items collapse to their recorded
// state (the option picker renders only behind the explicit change
// affordance); the wizard framing (Remaining card + setup-path front doors)
// dissolves over the SAME progress record the rows render; every gate line
// derives from the live state (the stale "needs a connected model" line is
// the pinned regression); and the diagnostics affordances stay with the
// compact profile-assignment row (TS 5 amendment). Pure surfaces bundle
// with esbuild and render with react-dom/server (the setup-access render
// pattern); derivation laws pin on the pure model first.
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
const tmpRoot = join(here, `.tmp343-${process.pid}`);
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
export { SetupDiagnosticsScreen, SetupPathChooser } from "./src/setup-paths.jsx";
export { remainingStepsOf, connectedModelState, accessDecisionLabel } from "./src/setup-model.js";
`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS, outfile: join(tmpRoot, "status.built.mjs"), logLevel: "silent",
  });
  surfaces = await import(`file://${join(tmpRoot, "status.built.mjs")}`);
}

const render = (component, props) => renderToString(React.createElement(component, props));

// The progress read's row of record shape ({ key, label, state, detail,
// checker, updatedAt }) — the same rows the SetupProgressList renders.
const rowsFor = (overrides = {}) => ([
  { key: "hub-network", label: "Hub name & network", state: "complete", detail: "The network exists and the owner binds it.", checker: "wizard", updatedAt: null },
  { key: "owner-account", label: "Owner account", state: "complete", detail: "The owner's identity holds its keys on their device.", checker: "wizard", updatedAt: null },
  { key: "mongo", label: "Mongo provisioning", state: "ready", detail: "The daemon answers its local probe.", checker: "system", updatedAt: null },
  { key: "redis", label: "Redis provisioning", state: "ready", detail: "The daemon answers its local probe.", checker: "system", updatedAt: null },
  { key: "remote-access", label: "Remote access", state: "declared-alternative", detail: "The owner keeps remote access through their own declared tool.", checker: "wizard", updatedAt: null, substates: [{ key: "reachability", label: "Declared-origin reachability", state: "reachable" }] },
  { key: "connected-model", label: "Connected model", state: "connected", detail: "Hub Ollama — local-server · qwen3", checker: "wizard", updatedAt: null },
  { key: "assistant", label: "Hub assistant", state: "ready", detail: "Created, model tested, and tools ready.", checker: "system", updatedAt: null },
  { key: "member-agents", label: "Member agents availability", state: "member-choice", detail: "Members enable their own agent when they join.", checker: "system", updatedAt: null },
  ...overrides.rows ?? [],
]);

const access = (decision, extra = {}) => ({
  decision, detail: null, at: "2027-01-01T00:00:00.000Z", by: "wizard", reachability: "reachable", ...extra,
});

// A fully decided hub (the live-use report's hub: remote access declared,
// model connected, Torch ready) — the record every derivation must dissolve
// the wizard framing over.
const DECIDED_VIEW = {
  pathOfRecord: "wizard",
  access: access("alternative"),
  resumable: false,
  updatedAt: "2027-01-01T00:00:00.000Z",
  rows: rowsFor(),
};

// The same hub with the model step still open (undecided optional step).
const MODEL_UNDECIDED_VIEW = {
  ...DECIDED_VIEW,
  rows: rowsFor().map((row) => (row.key === "connected-model"
    ? { ...row, state: "not-connected", detail: "No model connected — the household runs without one." }
    : row.key === "assistant"
      ? { ...row, state: "not-created", detail: "Awaiting a working model." }
      : row)),
};

const decidedOptionalView = {
  ...DECIDED_VIEW,
  access: access("not-configured"),
  resumable: false,
  rows: (rowsFor()).map((row) => (row.key === "remote-access"
    ? { ...row, state: "not-configured", detail: "No remote access is configured — a LAN-only household is a valid, earned setup.", substates: undefined }
    : row)),
};

const screenActions = { setupAuth: () => null, setupOrigin: () => null };
const renderScreen = (view, extra = {}) => render(surfaces.SetupDiagnosticsScreen, {
  actions: screenActions, navigate: () => {}, busy: false, seeds: { view }, ...extra,
});

// ---------------------------------------------------------------------------
// ac-2: the wizard framing dissolves over the live record
// ---------------------------------------------------------------------------

// The pinned ac-2 fixture: a decided-optional-step hub computes ZERO
// remaining — the recorded remote-access declaration (even the earned
// none state) is decided, never Remaining.
test("ac-2 fixture: a fully decided hub derives zero remaining — decided optional steps sit out", () => {
  assert.deepEqual(surfaces.remainingStepsOf(DECIDED_VIEW), [], "a fully decided record computes zero remaining");
  assert.deepEqual(surfaces.remainingStepsOf(decidedOptionalView), [], "a decided-optional-step hub computes zero remaining");
});

test("ac-2: a fully decided record renders no Remaining card and no setup-path front doors", () => {
  const html = renderScreen(DECIDED_VIEW);
  assert.doesNotMatch(html, /Remaining:/, "no Remaining card renders — the wizard framing dissolved");
  assert.doesNotMatch(html, /Resume setup/, "no resume affordance renders without genuinely undecided steps");
  assert.doesNotMatch(html, /Standard, or assisted by/, "no setup-path front doors render");
  assert.doesNotMatch(html, /Standard setup<\/|Set up with/, "the front-door toggles dissolve with the framing");
  assert.match(html, /data-testid="setup-complete-line"/, "the honest earned completion line renders instead");
});

test("ac-2: unread rows derive zero — the page renders nothing from a state it cannot read", () => {
  assert.deepEqual(surfaces.remainingStepsOf(null), [], "an unread view derives zero remaining");
  assert.deepEqual(surfaces.remainingStepsOf({ rows: [] }), [], "an empty row set derives zero remaining");
});

test("ac-2: Remaining reads the same record the rows render — only genuinely undecided or incomplete steps", () => {
  assert.deepEqual(
    surfaces.remainingStepsOf(MODEL_UNDECIDED_VIEW).map((row) => row.key),
    ["connected-model"],
    "the undecided optional step is the only remaining row on the decided hub",
  );
  // An incomplete gating step rides alongside (the first-run truth).
  const midway = {
    ...DECIDED_VIEW,
    access: null,
    rows: rowsFor().map((row) => (
      row.key === "owner-account"
        ? { ...row, state: "in-progress", detail: "Pending" }
        : row.key === "connected-model"
          ? { ...row, state: "not-connected", detail: "No model connected — the household runs without one." }
          : row.key === "remote-access"
            ? { ...row, state: "not-configured", detail: "No remote access is configured yet — a LAN-only household is a valid setup.", checker: "system" }
            : row.key === "assistant"
              ? { ...row, state: "not-created", detail: "Awaiting a working model." }
              : row)),
  };
  assert.deepEqual(
    surfaces.remainingStepsOf(midway).map((row) => row.key),
    ["owner-account", "connected-model", "remote-access"],
    "the incomplete gating step and the two undecided optional steps are the Remaining rows",
  );
  // The undecided remote-access row's own affordance keeps the open form
  // (the genuinely undecided step renders with its own affordance).
  const html = renderScreen(midway);
  assert.match(html, /Remaining:(?:\s|<!-- -->)*Owner account · Connected model · Remote access/, "the Remaining card names the genuinely opened steps");
  assert.match(html, /data-testid="setup-remaining"/, "the Remaining card rides its test id");
  assert.match(html, /data-testid="setup-resume"/, "the resume affordance renders while work remains");
  assert.match(html, /Standard, or assisted by/, "the setup-path front doors render while work remains");
});

test("ac-2: the undecided model step renders its own affordance on the page", () => {
  const html = renderScreen(MODEL_UNDECIDED_VIEW);
  assert.match(html, /Remaining:(?:\s|<!-- -->)*Connected model/, "the Remaining card carries the undecided step");
  assert.match(html, /Connect a model \(optional\)/, "the undecided step's own affordance renders (optionality copy intact)");
  const first = html.indexOf('data-setup-row="hub-network"');
  assert.ok(first >= 0, "the status rows render");
  assert.ok(html.indexOf("Connect a model") > first, "the status list is the page's first block");
});

// ---------------------------------------------------------------------------
// ac-1: the status list is the page; decided items collapse behind the
// explicit change affordance
// ---------------------------------------------------------------------------

test("ac-1: the status rows render as the page's first block with live states", () => {
  const html = renderScreen(DECIDED_VIEW);
  const firstRow = html.indexOf('data-setup-row="hub-network"');
  assert.ok(firstRow > 0, "the rows of record render");
  for (const laterMarker of ["data-testid=\"setup-complete-line\"", "Reopen", "data-testid=\"setup-assignment-heading\"", "Recorded:"]) {
    const later = html.indexOf(laterMarker);
    assert.ok(later > firstRow, `the first block is the status list (before "${laterMarker}")`);
  }
  // The remote-access row renders its tunnel-class substates live.
  assert.match(html, /Declared-origin reachability(?:\s|<!-- -->)*:(?:\s|<!-- -->)*reachable/, "the declared row's reachability substate renders from the row");
});

test("ac-1: the decided item collapses — the readout renders and the option picker renders only behind the change affordance", () => {
  const html = renderScreen(DECIDED_VIEW);
  assert.match(html, /data-testid="setup-access-collapsed"/, "the collapsed recorded state renders");
  assert.match(html, /data-testid="setup-access-recorded-readout"/, "the recorded readout renders");
  assert.match(html, /Recorded:(?:\s|<!-- -->)*My own remote access/, "the readout renders the recorded decision's label");
  assert.match(html, /data-testid="setup-access-change"/, "the explicit change affordance renders");
  assert.doesNotMatch(html, /Remote access \(optional\)/, "no always-open decision form renders on the page");
  assert.doesNotMatch(html, /Record the decision/, "the record affordance stays behind the change affordance");
  // The opted-in re-entry rides the same SetupAccessStep of record (source
  // pin: the change affordance is the SOLE opener, renderToString cannot
  // click it — the conditional wiring carries the opt-in law).
  const source = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  const accessBlock = source.slice(source.indexOf("{recordedAccess &&"), source.indexOf("{remainingList.length > 0"));
  assert.match(accessBlock, /aria-expanded=\{accessChangeOpen\}/, "the affordance carries its open state");
  assert.match(accessBlock, /\{accessChangeOpen && \(/, "the option picker mounts only when the owner opts in");
  assert.ok(accessBlock.indexOf("SetupAccessStep") > 0, "the re-entry renders the step behind the affordance");
});

// ---------------------------------------------------------------------------
// ac-3: every gate line derives from the live state
// ---------------------------------------------------------------------------

test("ac-3 fixture: the chooser caption recomputes from the live connected-model state", () => {
  const chooser = (modelState, path = "assisted") => render(surfaces.SetupPathChooser, {
    path, onChoose: () => {}, modelState,
  });
  const staleRisk = chooser("connected");
  assert.doesNotMatch(staleRisk, /needs a connected model/, "no static needs-a-model copy under a connected row (the pinned regression)");
  const open = chooser("not-connected");
  assert.match(open, /needs a connected model first/, "the undecided state carries its honest gate line");
  const degraded = chooser("connected-unreachable");
  assert.match(degraded, /not answering right now/, "the degraded state's line names the live verdict");
  const unknown = chooser("unknown");
  assert.doesNotMatch(unknown, /needs a connected model|optional/, "an unknown state renders no line at all");
});

test("ac-3: the page copy derives from the connected-model row — connected rows never carry gate copy", () => {
  const connected = renderScreen(DECIDED_VIEW);
  assert.doesNotMatch(connected, /needs a connected model/, "the decided hub carries no needs-a-model copy anywhere");
  const undecided = renderScreen(MODEL_UNDECIDED_VIEW);
  assert.match(undecided, /needs a connected model first/, "the undecided copy renders where the record says not-connected");
  // The wire: the screen derives the caption input from the same view the
  // rows render (source pin — one derivation, no static copy).
  const source = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  assert.match(source, /const modelState = connectedModelState\(view\)/);
  assert.match(source, /<SetupPathChooser path=\{path \?\? 'wizard'\} modelState=\{modelState\}/);
});

// ---------------------------------------------------------------------------
// ac-4: the diagnostics affordances stay; the profile row goes compact
// ---------------------------------------------------------------------------

test("ac-4: reopen Torch, the remote-access change affordance, and the connect-when-unconnected stay reachable", () => {
  const html = renderScreen(MODEL_UNDECIDED_VIEW);
  assert.match(html, /data-testid="torch-reopen"/, "Reopen Torch renders");
  assert.match(html, /data-testid="setup-access-change"/, "the remote-access change affordance renders on the decided row");
  assert.match(html, /Use this profile|Connect and test/, "the connect-a-model affordance renders while the row is unconnected");
});

test("ac-4: the profile-assignment row renders compact with the option list mounting only when the picker opens", () => {
  const profiles = [
    { _id: "p1", name: "Hub GLM", modelId: "glm-5.3-flash", providerClass: "openai-spec", memberSelectable: false },
  ];
  const html = renderScreen(DECIDED_VIEW, { seeds: { view: DECIDED_VIEW, profiles, typeState: { state: "assigned", agentType: "hub-admin", profile: { name: "Hub GLM", modelId: "glm-5.3-flash" }, detail: null } } });
  assert.match(html, /data-testid="setup-assignment-row-compact"/, "the compact row renders");
  assert.match(html, /data-testid="setup-assignment-row-picker-toggle"/, "the picker toggle renders");
  assert.doesNotMatch(html, /setup-assignment-row-option-/, "zero option rows render with the picker closed (the always-visible dump is the pinned regression)");
  assert.doesNotMatch(html, /setup-assignment-row-control/, "the retired always-open rows control renders nowhere");
  // The selection writes through the ONE profile-assignments path (source
  // pin on the shared control — two renderings, one write).
  const source = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  assert.match(source, /<HubAdminAssignRow actions=\{actions\} testId="setup-assignment-row" seeds=\{seeds\} presentation="picker" \/>/);
});

test("ac-4: nothing already decided or completed renders as pending work", () => {
  const html = renderScreen(DECIDED_VIEW);
  assert.doesNotMatch(html, /Remote access \(optional\)</, "the decided remote-access step never renders as pending work");
  assert.doesNotMatch(html, /Remaining: Hub name/, "the completed gating steps never render as pending work");
  assert.doesNotMatch(html, /Remaining: Remote access/, "the decided optional step is never Remaining");
});

// ---------------------------------------------------------------------------
// ac-5: the laws carry
// ---------------------------------------------------------------------------

test("ac-5: the derivation is pure, deterministic, and reads no second source", () => {
  const once = surfaces.remainingStepsOf(DECIDED_VIEW);
  assert.deepEqual(surfaces.remainingStepsOf(DECIDED_VIEW), once, "the derivation is deterministic over the same view");
  assert.deepEqual(surfaces.connectedModelState(DECIDED_VIEW), "connected", "the gate-caption input reads the same rows");
  assert.deepEqual(surfaces.connectedModelState({ rows: [] }), null, "an unread row set reads unknown, never a guess");
  assert.equal(surfaces.accessDecisionLabel("alternative"), "My own remote access", "the readout label rides the decisions of record");
  assert.equal(surfaces.accessDecisionLabel("never"), null, "an unknown decision reads label-free");
});

test("ac-5: the source carries no parallel state read, no polling, and no new write path", () => {
  const source = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  const screen = source.slice(source.indexOf("export function SetupDiagnosticsScreen"));
  assert.match(screen, /remainingStepsOf\(view\)/, "Remaining derives from the one view the rows render");
  assert.doesNotMatch(screen, /loadSetupProgress\(\)[^;]*remaining|currentSetupStep\(view\)/, "the superseded parallel step calc stays retired");
  assert.doesNotMatch(screen, /setInterval/, "no polling rides the screen (the standing channel carries live updates)");
  assert.doesNotMatch(screen, /declareSetupAccess[\s\S]*?fetch\(|new Request/, "no new write path rides the screen");
  // The model module stays pure: no socket, no DOM, no React import.
  const model = readFileSync(join(webRoot, "src", "setup-model.js"), "utf8");
  assert.doesNotMatch(model, /from ['"]react|document\.|window\.|WebSocket/, "the pure model derives without side effects");
});

test("ac-5: checkers, earned states, and the socket live-update law carry untouched", () => {
  // Checker attribution renders beside every verdict (unchanged rows).
  const html = renderScreen(DECIDED_VIEW);
  assert.match(html, /Built-in check/, "the wizard checker chip renders");
  assert.match(html, /Hub system/, "the system checker chip renders");
  // The declared alternative is an earned state, never failure (no error mark on the row).
  const rowBlock = html.slice(html.indexOf('data-setup-row="remote-access"'), html.indexOf('data-setup-row="remote-access"') + 900);
  assert.ok(!/data-setup-mark="not-working/.test(rowBlock), "the earned declared state never renders the failure mark");
  // The standing channel re-seats the same view (openSetupStream wiring untouched).
  const screenSource = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  assert.match(screenSource, /onEvent: \(envelope\) => \{ if \(envelope\?\.type === 'setup\.progress' && envelope\.rows\) setView\(envelope\); \}/, "the standing channel re-seats the one view the rows render");
});

test("ac-5: zero DID, key, token, or URL strings render on the derived page", () => {
  const html = renderScreen(DECIDED_VIEW);
  assert.doesNotMatch(html, /did:/, "no DID renders");
  assert.doesNotMatch(html, /Bearer|identity-token|sk-/, "no key or token material renders");
  assert.doesNotMatch(html, /https?:\/\//, "no URL string renders");
});
