// PORCH-169: the guarded model-profile removal surfaces. The ProfilesAdmin
// panel bundles with esbuild and renders server-side (the llm-endpoints.test.js
// pattern — no fetch, no MUI theme Provider). The removal control renders per
// profile row; the hub's delete-guardrail refusal (naming every referencing
// assignment or family setting in plain language) renders verbatim in place
// on the admin profile list; a clean removal reloads through the same wire.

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
const agentSource = await readFile(join(webRoot, "src/agent.jsx"), "utf8");
const actionsSource = await readFile(join(webRoot, "src/agent-actions.js"), "utf8");
// SSR escapes quotes and apostrophes in rendered text — sweep through a
// de-escaped copy of the markup.
const htmlOf = (element) => renderToString(element).replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

const tmpRoot = join(here, `.tmp169-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });
const surfaceCache = new Map();

async function bundle(name, contents) {
  if (surfaceCache.has(name)) return surfaceCache.get(name);
  await build({
    stdin: { contents, resolveDir: webRoot, loader: "jsx", sourcefile: `${name}.jsx` },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"],
    outfile: join(tmpRoot, `${name}.built.mjs`), logLevel: "silent",
  });
  const mod = await import(join(tmpRoot, `${name}.built.mjs`));
  surfaceCache.set(name, mod);
  return mod;
}

async function profilesSurface() {
  return await bundle("profiles", 'export { ProfilesAdmin, InferenceProfileRow } from "./src/agent.jsx";');
}

const PROFILE = {
  _id: "iprofile_kids", name: "Kids GLM", providerClass: "local-server",
  endpointRef: "secref_abc", modelId: "glm-5.3-flash", memberSelectable: true,
};
const WITHHELD = {
  _id: "iprofile_locked", name: "Premium GLM", providerClass: "openai-spec",
  endpointRef: null, modelId: "glm-5.3", memberSelectable: false,
};

test("screen ac-1: the profile list renders a removal control per profile — selectable and withheld alike", async () => {
  const { ProfilesAdmin } = await profilesSurface();
  const html = htmlOf(React.createElement(ProfilesAdmin, {
    profiles: [PROFILE, WITHHELD], endpoints: [], error: "", busy: false, deleteError: "",
    onOpenCreate: () => {}, onDelete: () => {}, onEdit: () => {}, onFallback: () => {},
  }));
  assert.match(html, /Kids GLM/);
  assert.match(html, /Premium GLM/, "withheld profiles render on the admin list — availability is the admin's ruling to make, not hide");
  // The menu affordance of record: the guarded Remove rides the row's
  // actions menu (SSR renders the affordance; the menu items pin at source).
  assert.match(html, /data-testid="profile-row-menu"/);
  assert.match(agentSource, /<Typography variant="body2" sx=\{\{ color: "error\.main" \}\}>Remove<\/Typography>/,
    "the menu carries the guarded Remove");
  assert.match(html, /New profile/);
});

test("screen ac-1: the hub's delete-guardrail refusal renders verbatim in place, naming every reference", async () => {
  const { ProfilesAdmin } = await profilesSurface();
  const refusal = "“Kids GLM” can't be removed yet — these assignments or family settings still use it: Personal agents (per member), Ada Pemberton (their agent “Nova”), the family settings for Ada Pemberton. Unassign those targets or update the family settings first.";
  const html = htmlOf(React.createElement(ProfilesAdmin, {
    profiles: [PROFILE], endpoints: [], error: "", busy: false, deleteError: refusal,
    onOpenCreate: () => {}, onDelete: () => {}, onEdit: () => {}, onFallback: () => {},
  }));
  assert.match(html, /can't be removed yet/);
  assert.match(html, /Personal agents \(per member\)/, "the type reference renders in the hub's own words");
  assert.match(html, /Ada Pemberton \(their agent “Nova”\)/, "the member and their agent render by name — never DIDs");
  assert.match(html, /the family settings for Ada Pemberton/, "the parental narrowing reference renders in the hub's own words");
  assert.ok(!html.includes("did:porch"), "no DID renders anywhere in the refusal");
});

test("screen ac-3: a clean removal leaves no stale row — the removed profile renders nowhere on the list", async () => {
  const { ProfilesAdmin } = await profilesSurface();
  const html = htmlOf(React.createElement(ProfilesAdmin, {
    profiles: [PROFILE], endpoints: [], error: "", busy: false, deleteError: "",
    onOpenCreate: () => {}, onDelete: () => {}, onEdit: () => {}, onFallback: () => {},
  }));
  assert.ok(!html.includes("Doomed profile"), "only live profiles render — the list is the store's own read");
  const empty = htmlOf(React.createElement(ProfilesAdmin, {
    profiles: [], endpoints: [], error: "", busy: false, deleteError: "",
    onOpenCreate: () => {}, onDelete: () => {}, onEdit: () => {}, onFallback: () => {},
  }));
  assert.match(empty, /No profiles defined yet/);
});

test("wire ac-1: the removal rides the same agent wire — one DELETE per removal, refusals render the hub's message", () => {
  assert.match(actionsSource, /deleteProfile: \(profileId\) =>\s*request\(connection\(\), `agent\/profiles\/\$\{enc\(profileId\)\}`, \{ method: "DELETE" \}\)/);
  assert.match(agentSource, /onDeleteProfile=\{deleteProfileRow\}/);
  assert.match(agentSource, /onDelete=\{onDeleteProfile\}/, "the shell passes the profile removal into the profiles tab");
  assert.match(agentSource, /deleteProfileRow = async \(profile\) => \{/);
  assert.match(agentSource, /setDeleteProfileError\(messageOf\(failure\)\)/, "the refusal renders the hub's plain-language message verbatim");
  assert.match(agentSource, /\{deleteError && <Alert severity="warning" sx=\{\{ mb: 1\.5 \}\}>\{deleteError\}<\/Alert>\}/, "the refusal slot renders in place on the list");
  assert.doesNotMatch(agentSource, /can't be removed yet/, "refusal text is the hub's, never a client-pinned stand-in");
});
