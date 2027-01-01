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
  assert.match(html, /Recording saves the choice; change it any time\./,
    "the mechanics line names the one thing the click does");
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
  assert.match(html, /Changeable any time\. Nothing runs from this step\./,
    "re-recording is framed plainly and honestly");
  assert.match(html, /checked/, "the radio reflects the recorded decision, not a blank pick");
});

// ac-3: for the tunnel option the real next action is plain — the machinery
// runs by owner choice from the hub machine's CLI, never from this step, and
// the not-bound state is named (awaiting-tunnel) with the bound-row promise.
test("ac-3: the tunnel option's copy makes the owner's real next action plain — no hidden dependency", () => {
  const html = render(surfaces.SetupAccessStep, { onDecision, busy: false, path: "wizard", recorded: access("tunnel") });
  assert.match(html, /The tunnel runs from the hub machine&#x27;s terminal, not this step\./, "the step is not where the machinery runs");
  assert.match(html, /Runs by owner choice from the hub machine\./, "the option's caption names the owner-choice mechanics");
  assert.doesNotMatch(html, /cloudflared tunnel login|porchlight tunnel mint/, "the retired CLI-command framing is gone");
});

// The other two options' captions state their own real mechanics (and only
// their own — no tunnel machinery language on them).
test("ac-1: the alternative and not-configured options state their real mechanics", () => {
  const alternative = render(surfaces.SetupAccessStep, { onDecision, busy: false, path: "wizard", recorded: access("alternative") });
  assert.match(alternative, /Recorded:(\s|<!-- -->)*My own remote access/);
  assert.match(alternative, /Recording saves the choice and the address\. Nothing runs from this step\./,
    "the owner-fronted law renders in the affordance copy");
  assert.match(alternative, /Verified by the hub\./,
    "the probe happens at the hub on later reads — never at record time");
  assert.doesNotMatch(alternative, /porchlight tunnel mint/, "no tunnel machinery language on the alternative path");
  const none = render(surfaces.SetupAccessStep, { onDecision, busy: false, path: "wizard", recorded: access("not-configured") });
  assert.match(none, /Recorded:(\s|<!-- -->)*No remote access/);
  assert.match(none, /Recording saves the choice\. A LAN-only household is complete\./,
    "the optionality copy carries: a LAN-only household is a valid setup, never failure");
  assert.doesNotMatch(none, /porchlight tunnel mint/, "no tunnel machinery language on the not-configured path");
});

// ac-2 re-entry from Setup & Diagnostics (PORCH-343 ac-1): the decided
// item collapses — the recorded readout renders and the option picker
// renders only behind the explicit change affordance (the readout rides
// the same progress read that renders the rows; the always-open form is
// the pinned regression). The recorded hand-off itself keeps its wiring:
// `recorded={view?.access ?? null}` from the one read the rows render.
test("ac-2: Setup & Diagnostics renders the recorded decision collapsed — the picker mounts only behind the change affordance", () => {
  const actions = { setupAuth: () => null, setupOrigin: () => null };
  const view = {
    pathOfRecord: "wizard",
    access: { decision: "alternative", detail: null, at: "2027-01-01T00:00:00.000Z", by: "wizard", reachability: "reachable" },
    resumable: false,
    updatedAt: "2027-01-01T00:00:00.000Z",
    rows: [
      { key: "hub-network", label: "Hub name & network", state: "complete", detail: null, checker: "wizard", updatedAt: null },
      { key: "owner-account", label: "Owner account", state: "complete", detail: null, checker: "wizard", updatedAt: null },
      { key: "mongo", label: "Mongo provisioning", state: "ready", detail: null, checker: "system", updatedAt: null },
      { key: "redis", label: "Redis provisioning", state: "ready", detail: null, checker: "system", updatedAt: null },
      { key: "remote-access", label: "Remote access", state: "declared-alternative", detail: "The owner keeps remote access through their own declared tool.", checker: "wizard", updatedAt: null },
      { key: "connected-model", label: "Connected model", state: "connected", detail: "Tested", checker: "wizard", updatedAt: null },
      { key: "member-agents", label: "Member agents availability", state: "member-choice", detail: "Members enable their own agent when they join.", checker: "system", updatedAt: null },
    ],
  };
  const html = render(surfaces.SetupDiagnosticsScreen, { actions, navigate: () => {}, busy: false, seeds: { view: view } });
  assert.match(html, /Recorded:/, "the recorded readout renders on the collapsed row");
  assert.match(html, /My own remote access/, "the recorded decision's readout label renders");
  assert.match(html, /data-testid="setup-access-change"/, "the explicit change affordance renders");
  assert.doesNotMatch(html, /Remote access \(optional\)/, "the option picker never renders with the default render — the always-open form is the pinned regression");
  assert.doesNotMatch(html, /Record the decision/, "no record affordance renders behind a closed change affordance");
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
  assert.equal((step.match(/Recording saves the choice/g) ?? []).length, 4,
    "each of the three options carries its own mechanics caption (plus the step's footer line)");
  for (const decision of ["tunnel", "alternative", "not-configured"]) {
    assert.match(step, new RegExp(`choice === '${decision}' && \\(\\s*<Typography`),
      `the ${decision} caption hangs off its own choice`);
  }
});
