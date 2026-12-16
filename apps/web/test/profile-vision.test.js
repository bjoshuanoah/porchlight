// PORCH-209 remediation (Brian, Dec 16, 2026: "the agent isn't being sent
// the image"): the vision declaration surfaces. A profile whose model
// receives image input must DECLARE it (the schema default is false and
// every shipped define body omitted the field), or the provider gate strips
// all turn media — the live multimodal profile could never receive a
// referenced post's pixels. What ships: the define bodies (discovery pick
// and advanced) carry the declaration, the admin profile list carries the
// audited flip, and the wire rides the same governance vertical.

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
// SSR escapes quotes and apostrophes in rendered text — sweep through a
// de-escaped copy of the markup.
const htmlOf = (element) => renderToString(element).replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

const tmpRoot = join(here, `.tmp209-${process.pid}`);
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
  return await bundle("profiles", 'export { ProfilesAdmin, ProfileRow } from "./src/agent.jsx";');
}

const VISION = {
  _id: "iprofile_qwen", name: "Studio Qwen4", providerClass: "local-server",
  endpointRef: "secref_abc", modelId: "qwen4:35b-a3b-dflash2-nvfp4", memberSelectable: true,
  visionInput: true,
};
const TEXT_ONLY = {
  _id: "iprofile_text", name: "Text GLM", providerClass: "local-server",
  endpointRef: "secref_abc", modelId: "glm-5.3", memberSelectable: true,
};

test("screen ac: the admin profile list renders the vision declaration per profile — declared and undeclared alike", async () => {
  const { ProfilesAdmin } = await profilesSurface();
  const html = htmlOf(React.createElement(ProfilesAdmin, {
    profiles: [VISION, TEXT_ONLY], error: "", busy: false, deleteError: "",
    onAvailability: () => {}, onVision: () => {}, onOpenCreate: () => {}, onDelete: () => {},
  }));
  assert.match(html, /Studio Qwen4/);
  assert.match(html, /Text GLM/);
  assert.match(html, /Takes images \(vision\)/, "the declared profile renders its capability");
  assert.match(html, /Text only/, "the undeclared profile renders the plain text-only state — the undeclared capability is never hidden");
});

// The actions' wire shape is driven end-to-end in agent.test.js
// ("wire ac: every contract route rides request()…" — define carries the
// declaration; setProfileVision PUTs the flip).

test("screen ac: the define dialog offers the declaration on the advanced hand-entry form and the pick flow passes it through", () => {
  // The dialog's forms render behind interaction state (the discovery scan),
  // so the declaration affordance is pinned at source the same way
  // llm-endpoints.test.js pins its dialogs.
  assert.match(agentSource, /visionInput: false \};\s*const \[draft, setDraft\] = useState\(emptyAdvanced\);/, "the advanced draft seeds the declaration");
  assert.match(agentSource, /label=\{<Typography variant="body2">Takes images \(vision\) — declare this when the model can receive image input; a member referencing a post lets their agent see its media\.<\/Typography>\}/g);
  assert.match(agentSource, /candidatePayload\(\{ name: pick\.name\.trim\(\), candidate: pick, modelId: pickModel, endpointRef: endpoint\._id, memberSelectable: pick\.memberSelectable, visionInput: pick\.visionInput \}\)/, "the picked-candidate define carries the declaration");
});
