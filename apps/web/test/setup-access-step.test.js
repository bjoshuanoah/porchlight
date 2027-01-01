// PORCH-324: the remote-access step's record affordance — the copy states
// the affordance's REAL mechanics (a progress-record write that starts
// nothing), the recorded decision renders on re-entry, and the tunnel
// option's true next action (owner-choice CLI binding) is plain. The
// pre-fix defect: the step's terminal caption was opaque ("the decision
// records here either way") and promised substate rendering as truth about
// the click, leaving the owner unable to tell what recording does.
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
const tmpRoot = join(here, ".tmp324-access");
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
export { SetupAccessStep, SetupDiagnosticsScreen } from "./src/setup-paths.jsx";
`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS, outfile: join(tmpRoot, "access.built.mjs"), logLevel: "silent",
  });
  surfaces = await import(`file://${join(tmpRoot, "access.built.mjs")}`);
}

const render = (component, props) => renderToString(React.createElement(component, props));

// A fresh view of record (the SetupProgressView read seam's access projection —
// the origin stays ledger-side; the view carries the family and verdict only).
const access = (decision, extra = {}) => ({
  decision, detail: null, at: "2027-01-01T00:00:00.000Z", by: "wizard", reachability: null, ...extra,
});
const onDecision = async () => ({ ok: true });

// ac-1: the copy matches the affordance's actual mechanics — what the click
// executes/records (one progress-record write), what happens next (the row
// renders the declared family), and what never runs from this step.
test("ac-1: the record affordance copy states its real mechanics — the opaque pre-fix copy is retired", () => {
  const html = render(surfaces.SetupAccessStep, { onDecision, busy: false, path: "wizard" });
  assert.match(html, /Record the decision/, "the affordance keeps its name");
  assert.match(html, /Recording writes your declared choice to the hub&#x27;s setup progress record/,
    "the mechanics line names the one thing the click does");
  assert.match(html, /executes nothing else/, "the copy does not overpromise execution");
  assert.match(html, /The row renders the recorded state, and you can record again to change it/,
    "the copy states what happens next");
  // The retired defect copy: an opaque mechanics claim with no stated effect.
  assert.doesNotMatch(html, /records here either way/, "the opaque 'records here either way' line is gone");
  assert.doesNotMatch(html, /runs from the hub service \(&#x60;porchlight tunnel&#x60;\)/,
    "the pre-fix mechanics framing is gone");
});

// ac-2: the choice is durably recorded and re-entering the step shows the
// recorded decision (the readout renders beside a preselected radio).
test("ac-2: re-entering the step renders the recorded decision and frames a re-record visibly", () => {
  const html = render(surfaces.SetupAccessStep, { onDecision, busy: false, path: "wizard", recorded: access("tunnel") });
  assert.match(html, /setup-access-recorded/, "the recorded readout renders");
  assert.match(html, /Recorded:(\s|<!-- -->)*Cloudflare tunnel/, "the readout names the declared family");
  assert.match(html, /changed below and recorded again whenever you like\. Nothing runs from this step either way\./,
    "re-recording is framed plainly and honestly");
  assert.match(html, /checked/, "the radio reflects the recorded decision, not a blank pick");
});

// ac-3: for the tunnel option the real next action is plain — the machinery
// runs by owner choice from the hub machine's CLI, never from this step, and
// the not-bound state is named (awaiting-tunnel) with the bound-row promise.
test("ac-3: the tunnel option's copy makes the owner's real next action plain — no hidden dependency", () => {
  const html = render(surfaces.SetupAccessStep, { onDecision, busy: false, path: "wizard", recorded: access("tunnel") });
  assert.match(html, /the tunnel machinery does not run from this step/, "the step is not where the machinery runs");
  assert.match(html, /cloudflared tunnel login/, "the one-time auth command is named");
  assert.match(html, /porchlight tunnel mint --hostname(\s|<!-- -->|&lt;)*your-host/, "the binding command is named with its argument");
  assert.doesNotMatch(html, /<your-host>/, "the placeholder renders escaped, never as raw JSX text");
  assert.match(html, /reads awaiting-tunnel/, "the not-bound state is named");
  assert.match(html, /the progress list renders the tunnel&#x27;s persistent re-bind state and public reachability/,
    "the bound-state promise is anchored to the progress list");
});

// The other two options' captions state their own real mechanics (and only
// their own — no tunnel machinery language on them).
test("ac-1: the alternative and not-configured options state their real mechanics", () => {
  const alternative = render(surfaces.SetupAccessStep, { onDecision, busy: false, path: "wizard", recorded: access("alternative") });
  assert.match(alternative, /Recorded:(\s|<!-- -->)*My own remote access/);
  assert.match(alternative, /the hub runs no machinery for your tool; you front it yourself/,
    "the owner-fronted law renders in the affordance copy");
  assert.match(alternative, /The reachability machinery verifies the address on later reads/,
    "the probe timing is stated — nothing probes at record time");
  assert.doesNotMatch(alternative, /porchlight tunnel mint/, "no tunnel machinery language on the alternative path");
  const none = render(surfaces.SetupAccessStep, { onDecision, busy: false, path: "wizard", recorded: access("not-configured") });
  assert.match(none, /Recorded:(\s|<!-- -->)*No remote access/);
  assert.match(none, /the earned not-configured state — a valid, completed setup/,
    "the optionality copy carries: a LAN-only household is a valid setup, never failure");
  assert.doesNotMatch(none, /porchlight tunnel mint/, "no tunnel machinery language on the not-configured path");
});

// ac-2 re-entry from Setup & Diagnostics: the access re-entry renders from
// the same surface that renders the rows (available any time — the pre-fix
// dead `currentSetupStep(view)` gate never rendered the box, since the
// rows-shaped progress view carries no `steps` map). The read seam feeds
// the rows-shaped view (renderToString fires no effects), so the recorded
// hand-off itself asserts at the wiring: `recorded={view?.access ?? null}`.
test("ac-2: Setup & Diagnostics re-enters the step from the same progress read that renders the rows", () => {
  const actions = { setupAuth: () => null, setupOrigin: () => null };
  const html = render(surfaces.SetupDiagnosticsScreen, { actions, navigate: () => {}, busy: false });
  assert.match(html, /Remote access \(optional\)/, "the access re-entry step renders on the surface");
  assert.doesNotMatch(html, /severity="error"/, "the re-entry renders as an earned state, never as failure");
  const screen = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  assert.match(screen, /recorded=\{view\?\.access \?\? null\}/,
    "the diagnostics re-entry hands the recorded decision from the same read that renders the rows");
});

// ac-4 (source pin): the optionality law carries in the source of record —
// the step records into the optional-step class (never gating) and the
// three declared families stay the only options.
test("ac-4: the optionality law carries untouched in the step's source", () => {
  const model = readFileSync(join(webRoot, "src", "setup-model.js"), "utf8");
  const step = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  assert.match(model, /OPTIONAL_STEPS = \["model", "remote-access"\]/, "the optional-step law of record carries untouched");
  assert.match(step, /A LAN-only household is a complete, valid setup\./, "the valid-completion copy renders on the step");
  assert.match(step, /Record the decision<\/Button>/, "one record affordance remains the step's terminal action");
  assert.equal((step.match(/What recording does:/g) ?? []).length, 3,
    "each of the three options carries its own mechanics caption");
  for (const decision of ["tunnel", "alternative", "not-configured"]) {
    assert.match(step, new RegExp(`choice === '${decision}' && \\(\\s*<Typography`),
      `the ${decision} caption hangs off its own choice`);
  }
});
