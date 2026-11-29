// PORCH-164: the LLM Settings endpoint-management surfaces. The pure model
// helpers pin directly (node --test); the EndpointsAdmin panel bundles with
// esbuild and renders server-side (the agent.test.js render-sweep pattern —
// no fetch, no MUI theme Provider); the dialogs pin at source the same way
// the repo's other MUI Dialogs do (Dialog contents render nothing on SSR).
//
// The copy law of record: the endpoints section is the admin's view (the
// hub's own admin-gated read refuses non-admins and the refusal renders
// verbatim); unreachable rows speak the hub's verbatim reason; an
// unreachable save is a saved named state, never a refusal; the credential
// is optional and lands hub-side as a secret reference.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import {
  endpointFormReady, endpointSaveCopy, endpointStateCopy, modelsFromText, providerClassLabel,
} from "../src/agent-model.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const agentSource = await readFile(join(webRoot, "src/agent.jsx"), "utf8");
const actionsSource = await readFile(join(webRoot, "src/agent-actions.js"), "utf8");
const modelSource = await readFile(join(webRoot, "src/agent-model.js"), "utf8");
// SSR escapes quotes and apostrophes in rendered text — sweep through a
// de-escaped copy of the markup.
const htmlOf = (element) => renderToString(element).replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];

const tmpRoot = join(here, `.tmp164-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

const surfaceCache = new Map();
async function bundle(name, contents) {
  if (surfaceCache.has(name)) return surfaceCache.get(name);
  await build({
    stdin: { contents, resolveDir: webRoot, loader: "jsx", sourcefile: `${name}.jsx` },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, `${name}.built.mjs`), logLevel: "silent",
  });
  const mod = await import(join(tmpRoot, `${name}.built.mjs`));
  surfaceCache.set(name, mod);
  return mod;
}

async function endpointsSurface() {
  return await bundle("endpoints", 'export { EndpointsAdmin } from "./src/agent.jsx";');
}

/* ---- fixtures of record -------------------------------------------------- */

const ALIVE = {
  _id: "endpoint_alive", name: "Studio Ollama", providerClass: "local-server",
  serviceAddress: "http://127.0.0.1:11434", models: ["glm-5.3"], source: "manual",
  credentialSet: false, state: "alive", reason: null,
};
const DEAD = {
  _id: "endpoint_dead", name: "Sleepy gateway", providerClass: "openai-spec",
  serviceAddress: "http://127.0.0.1:9999", models: [], source: "discovery",
  credentialSet: true, state: "unreachable", reason: "http://127.0.0.1:9999 did not answer the openai-spec enumeration call.",
};

/* ---- the model ------------------------------------------------------------ */

test("model ac: the endpoint draft gates on field presence only — the hub's laws stay hub-side", () => {
  const local = { name: "Studio Ollama", providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434" };
  assert.equal(endpointFormReady(local), true);
  assert.equal(endpointFormReady({ ...local, serviceAddress: "" }), false, "a network endpoint needs its address");
  assert.equal(endpointFormReady({ ...local, providerClass: "weird" }), false);
  assert.equal(
    endpointFormReady({ name: "This hub's own runtime", providerClass: "native-mlx", serviceAddress: "" }),
    true,
    "a native-class endpoint needs no address — the hub's own runtime",
  );
  assert.equal(endpointFormReady(null), false);
});

test("model ac: models text shapes exactly as the wire carries it — trimmed tokens, arrays ride through", () => {
  assert.deepEqual(modelsFromText("glm-5.3, gemma4:e2b ,,"), ["glm-5.3", "gemma4:e2b"]);
  assert.deepEqual(modelsFromText(""), []);
  assert.deepEqual(modelsFromText(["glm-5.3"]), ["glm-5.3"]);
});

test("model ac: live-state and save-verdict copy name the hub's own verdict with its verbatim reason", () => {
  const alive = endpointStateCopy(ALIVE);
  assert.equal(alive.tone, "success");
  assert.equal(alive.line, "Reachable");
  assert.equal(alive.reason, null);

  const dead = endpointStateCopy(DEAD);
  assert.equal(dead.tone, "warning");
  assert.equal(dead.line, "Unreachable");
  assert.equal(
    dead.reason,
    "http://127.0.0.1:9999 did not answer the openai-spec enumeration call.",
    "the hub's verbatim reason renders — never a stand-in",
  );

  const unreachableSave = endpointSaveCopy({ probe: { status: "unreachable", reason: "…did not answer." } });
  assert.equal(unreachableSave.tone, "warning");
  assert.match(unreachableSave.line, /Saved as unreachable/, "an unreachable save lands as its named state — never refused for being down");
  assert.equal(unreachableSave.reason, "…did not answer.");

  const aliveSave = endpointSaveCopy({ probe: { status: "alive", reason: null } });
  assert.equal(aliveSave.tone, "success");
  assert.match(aliveSave.line, /the hub reached the endpoint/i);
});

test("model ac: provider-class labels stay the honest three", () => {
  assert.equal(providerClassLabel("local-server"), "Ollama-class server (local or Ollama Cloud)");
  assert.equal(providerClassLabel("openai-spec"), "OpenAI-spec endpoint");
  assert.equal(providerClassLabel("native-mlx"), "Native on-device (MLX)");
});

/* ---- the screens ----------------------------------------------------------- */

test("screen ac: the endpoints section renders every endpoint of record with name, class, live state, and the hub's reason", async () => {
  const { EndpointsAdmin } = await endpointsSurface();
  const html = htmlOf(React.createElement(EndpointsAdmin, {
    endpoints: [ALIVE, DEAD], error: "", busy: false, deleteError: "",
    onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {},
  }));
  assert.match(html, /Studio Ollama/);
  assert.match(html, /Sleepy gateway/);
  assert.match(html, /Ollama-class server \(local or Ollama Cloud\)/);
  assert.match(html, /http:\/\/127\.0\.0\.1:11434/, "the admin view carries the address of record");
  assert.match(html, /Reachable/);
  assert.match(html, /Unreachable/);
  assert.match(html, /did not answer the openai-spec enumeration call/, "the hub's verbatim unreachable reason renders");
  assert.match(html, /credential stored as a secrets ref/, "the credential-set note names the reference, never the text");
  assert.match(html, /Remove/);
  assert.match(html, /Edit/);
  assert.match(html, /Re-check/);
  assert.match(html, /Add endpoint/);
  // The empty section speaks before it hides.
  const empty = htmlOf(React.createElement(EndpointsAdmin, {
    endpoints: [], error: "", busy: false, deleteError: "",
    onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {},
  }));
  assert.match(empty, /No LLM endpoints of record yet/);
});

test("screen ac: the hub's delete-guardrail refusal renders verbatim, naming the referencing profiles", async () => {
  const { EndpointsAdmin } = await endpointsSurface();
  const html = htmlOf(React.createElement(EndpointsAdmin, {
    endpoints: [DEAD], error: "", busy: false,
    deleteError: "“Sleepy gateway” can't be removed yet — these model profiles still use it: Ollama GLM. Remove or reassign those profiles first.",
    onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {},
  }));
  assert.match(html, /can't be removed yet/);
  assert.match(html, /Ollama GLM/, "the refusal names the referencing profiles in the hub's own words");
});

test("screen ac: the add flow is discovery-first with manual entry first-class; the address is typed here only", () => {
  // MUI Dialog contents render nothing on SSR — the dialog law pins at
  // source, exactly like the repo's other dialogs (agent.test.js pattern).
  assert.match(agentSource, /function AddEndpointDialog/);
  // Discovery-first: the SAME scan the profile-creation flow uses.
  assert.match(agentSource, /Scan the deployment/);
  assert.match(agentSource, /discoveryShape\(await loadDiscovery\(\)\)/);
  // Manual entry as a first-class peer path, not a buried fallback.
  assert.match(agentSource, /Add manually/);
  assert.match(agentSource, /A first-class path for services discovery cannot see/);
  assert.match(agentSource, /the service address is typed here, by the hub admin, and nowhere else/);
  assert.match(agentSource, /label="Service address"/);
  assert.match(agentSource, /label="Credential \(optional\)"/);
  assert.match(agentSource, /the credential text is never kept on the endpoint record/);
  // Brian's Nov 29 report: the manual form silently preselected Ollama-class
  // for every typed address. The class is now the admin's explicit choice —
  // no default, an error state until chosen, and the protocol each class
  // speaks named where the choice happens.
  assert.match(agentSource, /providerClass: "", serviceAddress: "", models: "", credential: ""/);
  assert.match(agentSource, /Ollama-class covers a local Ollama .* AND Ollama Cloud/);
  assert.match(agentSource, /OpenAI-spec covers any \/v1\/chat\/completions service/);
  // The save verdict renders; unreachable stays a saved state.
  assert.match(modelSource, /Saved as unreachable/);
  // The edit surface exists on the same vertical and re-probes via the hub.
  assert.match(agentSource, /function EditEndpointDialog/);
  assert.match(agentSource, /Leave empty to keep the stored secrets reference/);
  // An endpoint of record that lists no models never dead-ends the pick
  // flow silently — the pick form says so and names the edit dialog.
  assert.match(agentSource, /This service lists no models/);
  assert.match(agentSource, /modelId: pickModel, endpointRef: endpoint\._id/);
});

test("wire ac: the endpoint wire rides the same agent connection — every call is exactly one request()", () => {
  assert.match(actionsSource, /loadEndpoints: \(\) => request\(connection\(\), "agent\/endpoints"\)/);
  assert.match(actionsSource, /addEndpoint: \(draft\) => request\(connection\(\), "agent\/endpoints", \{\s*method: "POST"/);
  assert.match(actionsSource, /updateEndpoint: \(endpointId, draft\) => request\(connection\(\), `agent\/endpoints\/\$\{enc\(endpointId\)\}`/);
  assert.match(actionsSource, /removeEndpoint: \(endpointId\) =>\s*request\(connection\(\), `agent\/endpoints\/\$\{enc\(endpointId\)\}`, \{ method: "DELETE" \}\)/);
  // The credential rides the saved body once; the wire never shapes record text beyond it.
  assert.match(actionsSource, /credential: String\(draft\.credential\)\.trim\(\)/);
  assert.doesNotMatch(actionsSource, /modelsFromText/, "the wire takes prepared payloads — shaping rides the model file");
});

test("wire ac: the endpoints section mounts exactly in the LLM Settings scope, beside the profiles panel", () => {
  assert.match(agentSource, /\{llmScope && \(\s*<>\s*<EndpointsAdmin/s);
  assert.match(agentSource, /loadDiscovery=\{actions\?\.loadDiscovery \?\? \(\(\) => Promise\.resolve\(\{ candidates: \[\], unreachable: \[\], at: null \}\)\)\}/);
  // Non-admin reads refuse hub-side and the refusal renders verbatim inline.
  assert.match(agentSource, /\{error && <Alert severity="warning" sx=\{\{ mb: 1\.5 \}\}>\{error\}<\/Alert>\}/);
  assert.doesNotMatch(agentSource, /Only the hub admin/, "refusal text is the hub's, never a client-pinned stand-in");
});
