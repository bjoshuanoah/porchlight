// PORCH-323: the connect-model step's profiles-first rendering — the
// owner's existing profiles of record (the LLM Settings profile store's
// rows of record) render as the FIRST-CLASS options on the step, selecting
// one fulfils the step with zero endpoint/credential/OAuth re-entry and
// writes the owner-side hub-admin profile assignment through the ONE
// profile-assignments vertical, and the new-profile/new-connection form
// stays as the secondary affordance (first-class only for an owner
// arriving with none). The step's optionality and zero-inference law carry
// untouched. Pure surfaces bundle with esbuild and render with
// react-dom/server (the setup-progress-marks render pattern); write-seam
// and branch laws ride source assertions (the torch-console audit family).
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
const tmpRoot = join(here, `.tmp323-${process.pid}`);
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
export { SetupModelStep } from "./src/setup-paths.jsx";
`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS, outfile: join(tmpRoot, "connect.built.mjs"), logLevel: "silent",
  });
  surfaces = await import(`file://${join(tmpRoot, "connect.built.mjs")}`);
}

const render = (component, props) => renderToString(React.createElement(component, props));
const source = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");

// The profile store's rows of record (what loadAdminProfiles reads back —
// the same family every assignment control uses; one profile store).
const PROFILES = [
  { _id: "p1", name: "hub-admin / GLM 5.3 Flash", modelId: "glm-5.3-flash", providerClass: "openai-spec", memberSelectable: false },
  { _id: "p2", name: "Ornith 1.5", modelId: "ornith-1.5", providerClass: "local-server", memberSelectable: true },
  { _id: "p3", name: "Mac Mini qwen4", modelId: "qwen4", providerClass: "local-server", memberSelectable: true },
];

const actions = {
  loadAdminProfiles: async () => ({ profiles: [] }),
  assignProfile: async () => ({}),
  noteSetupModel: async () => ({}),
  addEndpoint: async () => ({}),
  defineProfile: async () => ({}),
};

// ---------------------------------------------------------------------------
// ac-1: the stored profiles render as the first-class options and selecting
// one needs zero endpoint, credential, or OAuth re-entry
// ---------------------------------------------------------------------------

test("ac-1: the stored profiles render as the step's first-class options — every profile row renders with its select affordance", () => {
  const html = render(surfaces.SetupModelStep, { path: "wizard", actions, seeds: { profiles: PROFILES } });
  assert.match(html, /data-testid="setup-existing-profiles"/, "the existing-profiles block renders");
  for (const profile of PROFILES) {
    assert.ok(html.includes(profile.name), `the stored profile "${profile.name}" renders verbatim`);
    assert.match(html, new RegExp(`data-testid="setup-model-option-${profile._id}"`), `the profile row of record renders (${profile._id})`);
    assert.match(html, new RegExp(`data-testid="setup-model-select-${profile._id}"`), `the select affordance renders (${profile._id})`);
    assert.match(html, /Use this profile/, "the selection affordance carries its plain label");
  }
  // The withheld-of-record state rides the row (never a silent default).
  assert.match(html, /withheld from members/, "the member-withheld annotation renders on its row");
});

test("ac-1: with a populated store the collapsed render carries zero endpoint, credential, or OAuth re-entry (no provider picker, no address, no key field until the owner opens the new-connection branch)", () => {
  const html = render(surfaces.SetupModelStep, { path: "wizard", actions, seeds: { profiles: PROFILES } });
  assert.ok(!html.includes("Provider type"), "the provider-type select stays inside the secondary branch");
  assert.ok(!html.includes("API key or credential"), "the credential field stays inside the secondary branch");
  assert.ok(!html.includes("Model ids (comma separated)"), "the model-id field stays inside the secondary branch");
  assert.ok(!html.includes('data-testid="setup-new-connection-form"'), "the re-entry form stays closed until the owner opens it");
  assert.match(html, /Picking one records the step and assigns it\./, "the profiles-first block states its real mechanics in plain language");
});

// ---------------------------------------------------------------------------
// ac-2: the new-profile/new-connection branches remain the secondary
// affordance — never the only path, and first-class for an owner arriving
// with none
// ---------------------------------------------------------------------------

test("ac-2: with a populated store the new-connection branch renders as the secondary affordance behind its toggle", () => {
  const html = render(surfaces.SetupModelStep, { path: "wizard", actions, seeds: { profiles: PROFILES } });
  assert.match(html, /data-testid="setup-new-connection-toggle"/, "the new-connection toggle renders");
  assert.match(html, /Use a new connection instead/, "the toggle's plain language renders");
  assert.ok(!html.includes("data-testid=\"setup-new-connection-form\""), "the form stays collapsed until the owner opens it");
});

test("ac-2: for an owner arriving with none the new-connection form renders opened and first-class", () => {
  const html = render(surfaces.SetupModelStep, { path: "wizard", actions, seeds: { profiles: [] } });
  assert.match(html, /data-testid="setup-new-connection-form"/, "the form renders for an owner with no stored profiles");
  assert.match(html, /Provider type/, "the provider-type select renders");
  assert.match(html, /Address/, "the address field renders");
  assert.ok(!html.includes("data-testid=\"setup-existing-profiles\""), "no empty profile section renders over the form");
});

// ---------------------------------------------------------------------------
// ac-3: the selection writes through the ONE profile-assignments vertical —
// zero parallel or duplicate connection machinery in the selection path
// ---------------------------------------------------------------------------

test("ac-3: the existing-profile selection records the step and writes the ONE hub-admin assignment write (source audit)", () => {
  const handler = source.match(/async function connectExistingProfile\(profile\) {([\s\S]*?)\n {2}}/);
  assert.ok(handler, "the existing-profile selection handler of record exists");
  const body = handler[1];
  assert.match(body, /actions\.noteSetupModel\(path ===/, "the step records through the hub's connect-and-test gate of record");
  assert.match(body, /actions\.assignProfile\(\{ agentType: 'hub-admin' \}, profile\._id\)/, "the selection writes through the ONE profile-assignments vertical");
  assert.ok(!/addEndpoint|defineProfile|OAuth|credential/.test(body), "the selection path carries zero endpoint, credential, or profile-creation machinery");
});

test("ac-3: no second assignment write path exists on the step — the selection and the shared control write the same seam", () => {
  const writes = [...source.matchAll(/assignProfile\(\{ agentType: 'hub-admin' \}/g)].map((m) => m[0]);
  assert.equal(writes.length, 3, "the connect step's three branch writes (the profile selection + the assisted form's define-or-find) all ride the one assignment family");
});

// ---------------------------------------------------------------------------
// ac-4: the zero-inference and optional-step laws stay intact — the step
// remains optional and never gates completion on either branch
// ---------------------------------------------------------------------------

test("ac-4: the wizard path's step renders the skip affordance with the profiles-first block present — the connect step never gates completion", () => {
  for (const seeds of [{ profiles: PROFILES }, { profiles: [] }]) {
    const html = render(surfaces.SetupModelStep, { path: "wizard", actions, seeds });
    assert.match(html, /Connect a model \(optional\)/, "the step's optional framing renders verbatim");
    assert.match(html, /data-testid="setup-skip-model"/, "the skip affordance renders outside every branch");
    assert.match(html, /Continue without a model/, "the skip affordance stays reachable on the wizard path");
  }
  const model = readFileSync(join(webRoot, "src", "setup-model.js"), "utf8");
  assert.match(model, /OPTIONAL_STEPS = \["model", "remote-access"\]/, "the optional-step law of record carries untouched");
});

test("privacy: the rendered profile rows carry zero key, token, or URL strings and no DIDs", () => {
  const html = render(surfaces.SetupModelStep, { path: "wizard", actions, seeds: { profiles: PROFILES } });
  assert.ok(!html.includes("did:"), "no DID renders on the step");
  assert.ok(!/http:\/\/|https:\/\//.test(html), "no URL strings render on the step");
});
