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
  capabilitySource: "discovered",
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
  assert.match(html, /· discovered/, "the discovery-declared profile renders its provenance beside the flip affordance");
});

test("screen ac: the profile row renders the declaration provenance for both declaration sources (PORCH-251)", async () => {
  const { ProfileRow } = await profilesSurface();
  const row = (profile) => htmlOf(React.createElement(ProfileRow, {
    profile, busy: false, onAvailability: () => {}, onVision: () => {}, onDelete: () => {},
  }));
  const hand = row({ ...VISION, visionInput: false, capabilitySource: "hand" });
  assert.match(hand, /Text only/);
  assert.match(hand, /· hand/, "a hand declaration renders its provenance — the flip affordance is the review surface for both sources");
  assert.ok(!hand.includes("· discovered"));
  const legacy = row({ ...VISION, capabilitySource: undefined });
  assert.match(legacy, / · hand/, "a profile predating the provenance field renders the honest hand default — it was");
});

// The actions' wire shape is driven end-to-end in agent.test.js
// ("wire ac: every contract route rides request()…" — define carries the
// declaration; setProfileVision PUTs the flip).

test("screen ac: the define dialog offers the declaration on the advanced hand-entry form and the pick flow passes it through", () => {
  // The dialog's forms render behind interaction state (the discovery scan),
  // so the declaration affordance is pinned at source the same way
  // llm-endpoints.test.js pins its dialogs.
  assert.match(agentSource, /capabilitySource: "hand" \};\s*const \[draft, setDraft\] = useState\(emptyAdvanced\);/, "the advanced draft seeds the declaration with the honest hand provenance");
  assert.match(agentSource, /label=\{<Typography variant="body2">Takes images \(vision\) — declare this when the model can receive image input; a member referencing a post lets their agent see its media\.<\/Typography>\}/g);
  assert.match(agentSource, /candidatePayload\(\{ name: pick\.name\.trim\(\), candidate: pick, modelId: pickModel, endpointRef: endpoint\._id, memberSelectable: pick\.memberSelectable, visionInput: pick\.visionInput, capabilitySource: pick\.capabilitySource, fallbackProfileRefs: fallbackRows \}\)/, "the picked-candidate define carries the declaration and its provenance");
});

test("screen ac: the pick flow pre-fills the declaration from the probe's learning — reviewed, keepable, flippable (PORCH-251)", () => {
  // Pre-fill: picking a model reads that model's learned capabilities and
  // seeds the declaration default-on from the learning (the review surface):
  assert.match(agentSource, /const pickModelWithLearning = \(candidate, modelId\) => \{/, "picking a model runs the learn-read");
  assert.match(agentSource, /visionInput: learned\.includes\("vision"\)/, "the vision declaration pre-fills default-on from what the probe learned");
  assert.match(agentSource, /capabilitySource: learned\.length > 0 \? "discovered" : "hand"/, "the provenance records where the pre-fill came from — never a guess");
  // Never silent: the dialog states what discovery learned, and states the
  // honest zero just as plainly.
  assert.match(agentSource, /Discovery learned from \{pickModel\}'s own protocol:/, "the learned state renders plainly at define time");
  assert.match(agentSource, /Discovery reports no known capabilities for \{pickModel\} — nothing was pre-filled; declare by hand if you know the model can\./, "a model whose protocol revealed nothing states that plainly — honest zero, never guessed");
  // The profile row render carries the stored declaration state with the
  // flip affordance as the review surface for both sources:
  assert.match(agentSource, /\{profile\.capabilitySource === "discovered" \? " · discovered" : " · hand"\}/, "the row renders the declaration's stored provenance beside the flip");
});
