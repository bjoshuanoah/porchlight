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
  credentialSet: true, credentialRef: "secref_dead", state: "unreachable", reason: "The openai-spec enumeration call did not answer.",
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
    "The openai-spec enumeration call did not answer.",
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

test("screen ac: the Providers tab renders every connection of record with name, runtime, live state, and the hub's reason — and never a URL", async () => {
  const { EndpointsAdmin } = await endpointsSurface();
  const HUB = { _id: "endpoint_hub", name: "This hub", providerClass: "native-mlx", serviceAddress: null, models: ["gemma4:e2b-mlx"], source: "discovery", state: "alive", reason: null };
  const html = htmlOf(React.createElement(EndpointsAdmin, {
    endpoints: [HUB, ALIVE, DEAD], error: "", busy: false, deleteError: "",
    onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {},
  }));
  assert.match(html, /Studio Ollama/);
  assert.match(html, /On your network/, "the local connection's family sub-label renders");
  assert.match(html, /Sleepy gateway/);
  assert.match(html, /API key/, "the credentialed cloud connection's sub-label names the credential form, never its text");
  assert.match(html, /On this hub/, "the hub's own runtime rows under Local");
  assert.match(html, /Ollama/, "the runtime badge renders");
  assert.match(html, /Reachable/);
  assert.match(html, /Unreachable/);
  assert.match(html, /The openai-spec enumeration call did not answer/, "the hub's verbatim unreachable reason renders");
  assert.match(html, /data-testid="provider-row-menu"/, "each row carries its actions menu (Edit endpoint, guarded Remove)");
  assert.match(html, /Re-check connections/);
  assert.match(html, /Add provider/);
  // The row-level privacy law: provider URLs and internal credential
  // references render NOWHERE on the composed surface — the column names the
  // connection, never the address, never the secret.
  for (const needle of ["http://", "credential", "secrets ref"]) {
    assert.ok(!html.includes(needle), `${needle} renders nowhere on the Providers tab`);
  }
  // The empty section speaks before it hides.
  const empty = htmlOf(React.createElement(EndpointsAdmin, {
    endpoints: [], error: "", busy: false, deleteError: "",
    onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {},
  }));
  assert.match(empty, /No providers of record yet/);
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
  assert.match(agentSource, /candidatePayload\(\{/, "the define payload of record shapes the pick");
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

test("wire ac: the composed Inference page mounts the endpoints and profiles surfaces in the LLM Settings scope", () => {
  assert.match(agentSource, /\{llmScope && \(\s*<AgentLLMScope/s);
  assert.match(agentSource, /export function AgentLLMScope\(/, "the tab shell composes both tabs over the standing surfaces");
  assert.match(agentSource, /loadDiscovery=\{actions\?\.loadDiscovery \?\? \(\(\) => Promise\.resolve\(\{ candidates: \[\], unreachable: \[\], at: null \}\)\)\}/);
  // Non-admin reads refuse hub-side and the refusal renders verbatim inline.
  assert.match(agentSource, /\{error && <Alert severity="warning" sx=\{\{ mb: 1\.5 \}\}>\{error\}<\/Alert>\}/);
  assert.doesNotMatch(agentSource, /Only the hub admin/, "refusal text is the hub's, never a client-pinned stand-in");
});

/* ---- PORCH-326: the connected provider's model discovery ---- */

// The discovered-state lines interpolate counts and timestamps — SSR rides
// JSX comment markers between the text nodes; this test's view strips them.
const textOf = (element) => htmlOf(element).replace(/<!-- -->/g, "");

const DISCOVERED_CONNECTED = {
  _id: "endpoint_openai", name: "OpenAI (Codex)", providerClass: "connected-oauth",
  serviceAddress: "https://chatgpt.com/backend-api/codex", models: ["gpt-5-codex", "gpt-5-codex-mini"],
  source: "connected-oauth", credentialSet: false, state: "alive", reason: null,
  modelDiscovery: { state: "listed", reason: null, at: "2026-12-31T00:00:00.000Z" },
};
const DEGRADED_CONNECTED = {
  _id: "endpoint_openai", name: "OpenAI (Codex)", providerClass: "connected-oauth",
  serviceAddress: "https://chatgpt.com/backend-api/codex", models: ["gpt-5-codex"],
  source: "connected-oauth", credentialSet: false, state: "alive", reason: null,
  modelDiscovery: { state: "unreachable", reason: "OpenAI (Codex) did not answer the model listing call (HTTP 500) — the endpoint keeps its stored model list", at: "2026-12-31T00:00:00.000Z" },
};
const CONNECTED_ROW = { provider: "openai", state: "connected", reason: null, flags: [], clientId: null, endpointName: "OpenAI (Codex)", endpointModels: ["gpt-5-codex"], endpointRef: "endpoint_openai" };

test("screen ac: the connected endpoint row renders the discovered ids of record — the Edit dialog's list fills itself", () => {
  assert.match(
    endpointStateCopy(DISCOVERED_CONNECTED).tone, /success|warning/, "a connected row's probe verdict stays its own state",
  );
  return (async () => {
    const { EndpointsAdmin } = await endpointsSurface();
    const html = textOf(React.createElement(EndpointsAdmin, {
      endpoints: [DISCOVERED_CONNECTED], error: "", busy: false,
      connected: [CONNECTED_ROW], connectOptions: ["openai"],
      onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {}, onRecheckConnected: () => {}, onRediscoverConnected: () => {},
    }));
    // The listed outcome renders the discovered count with its stamp — the
    // fact that fills the Edit dialog and the profile picker.
    assert.match(html, /2 models discovered/, "the discovered listing renders on the connection row");
    assert.match(agentSource, /"Run discovery"/, "the retry affordance renders (the connection row's Run discovery)");
  })();
});

test("screen ac: the unreachable listing renders its named state, never silent — stored ids stay and the manual path stays", () => {
  return (async () => {
    const { EndpointsAdmin } = await endpointsSurface();
    const html = textOf(React.createElement(EndpointsAdmin, {
      endpoints: [DEGRADED_CONNECTED], error: "", busy: false,
      connected: [CONNECTED_ROW], connectOptions: ["openai"],
      onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {}, onRecheckConnected: () => {}, onRediscoverConnected: () => {},
    }));
    assert.match(html, /The connection's model listing didn't come back/, "the named degradation renders on the connection row");
    assert.match(html, /did not answer the model listing call \(HTTP 500\)/, "the hub's verbatim reason renders");
    assert.match(html, /stored model ids are untouched/, "the stored ids stay beside the named state");
    assert.match(agentSource, /"Run discovery"/, "the retry affordance names itself");
  })();
});

test("screen ac: a connected row whose list was never pulled names the run-discovery path, and a non-connected row renders none", () => {
  return (async () => {
    const { EndpointsAdmin } = await endpointsSurface();
    const neverListed = { ...DISCOVERED_CONNECTED, models: [], modelDiscovery: undefined };
    const html = textOf(React.createElement(EndpointsAdmin, {
      endpoints: [neverListed, { ...neverListed, _id: "endpoint_openai_x" }], error: "", busy: false,
      connected: [{ ...CONNECTED_ROW, endpointModels: [] }, { provider: "openai", state: "revoked", reason: "seeded", flags: [], endpointName: null, endpointModels: [], endpointRef: "endpoint_openai_x" }],
      connectOptions: ["openai"],
      onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {}, onRecheckConnected: () => {}, onRediscoverConnected: () => {},
    }));
    assert.match(html, /model list hasn't been pulled yet/, "the never-listed state names itself (never silent)");
    assert.match(html, /type model ids by hand in its Edit dialog/, "the manual path renders beside the named state");
    const revokedOnly = textOf(React.createElement(EndpointsAdmin, {
      endpoints: [{ ...neverListed, _id: "endpoint_openai_r" }], error: "", busy: false,
      connected: [{ provider: "openai", state: "revoked", reason: "seeded", flags: [], endpointName: null, endpointModels: [], endpointRef: "endpoint_openai_r" }],
      connectOptions: ["openai"],
      onRefresh: () => {}, onOpenAdd: () => {}, onEdit: () => {}, onDelete: () => {}, onRecheckConnected: () => {}, onRediscoverConnected: () => {},
    }));
    assert.doesNotMatch(revokedOnly, /Run discovery/, "a non-connected row offers no re-run (the reconnect is the fix)");
  })();
});

test("wire ac: the discovery re-run rides the same agent connection, once, POST keyed by provider", () => {
  // The retry affordance's one call of record.
  assert.match(
    actionsSource,
    /rediscoverProviderModels: \(providerId\) =>\s*request\(connection\(\), `agent\/connected-providers\/\$\{enc\(providerId\)\}\/rediscover`, \{ method: "POST"/,
  );
  // The thread: the handler rides the connected row into EndpointsAdmin.
  assert.match(agentSource, /onRediscoverConnected=\{rediscoverConnectedRow\}/);
  assert.match(agentSource, /function ProviderRow\(\{ endpoint, connection, busy, onEdit, onDelete, onConnect, onRemoveConnected, onRediscoverConnected \}\)/,
    "the providers-tab connection row of record carries the retry affordance");
});

test("picker ac: the discovered candidates carry the named degradation state inside the picker flow", () => {
  // Dialog contents render nothing on SSR — the two-step candidate law pins
  // at source, exactly like the repo's other dialogs.
  assert.match(agentSource, /pick\.modelDiscovery\?\.state === "unreachable"/, "the picked provider's model step renders the unreachable listing's named state");
  assert.match(agentSource, /run discovery from the provider's connection row/, "the degraded candidate names where the re-run lives");
});

/* ---- PORCH-329: the connect surface learns on its own ---- */

test("ac-1 (PORCH-329): the open connect surface re-renders live off the completion event — the roster stream's connected-provider.completed envelope triggers the honest re-read, and the surface invents no poll cadence anywhere", () => {
  // The SAME app-scope roster stream the Lux seam rides carries the connect
  // completion fan-out; the subscriber re-reads the list of record (the
  // live hub state), never a guessed row, and nothing polls.
  assert.match(agentSource, /else if \(envelope\?\.type === "connected-provider\.completed"\) \{ void reloadConnected\(\); void reloadEndpoints\(\); \}/,
    "the completion envelope triggers the live re-read of record — the connection row AND the provider's model candidacy");
  assert.match(agentSource, /onEvent: \(envelope\) => \{\s*if \(envelope\?\.type === "lux\.changed"\) void reloadRoster\(\);\s*\/\/ The completion's re-read covers BOTH surfaces: the connection row\s*\/\/ \(the connected list\) and the provider's model candidacy \(the\s*\/\/ endpoint read that fills the Edit dialog and the profile picker\)\.\s*else if \(envelope\?\.type === "connected-provider\.completed"\) \{ void reloadConnected\(\); void reloadEndpoints\(\); \}/,
    "the single subscription carries both event families — one stream, no second transport");
  assert.doesNotMatch(agentSource, /setInterval/, "no poll cadence exists anywhere on the surface");
  // The reload reads the hub's list of record — the same admin read the Re-check affordance rides; a refresh instruction never exists.
  assert.match(agentSource, /const reloadConnected = async \(\) => \{\s*if \(typeof actions\?\.loadConnectedProviders !== "function"\) return;\s*setAdminBusy\(true\);\s*try \{\s*const listed = await actions\.loadConnectedProviders\(\);/);
  assert.doesNotMatch(agentSource, /window\.location\.reload|location\.refresh/, "no page reload rides the completion (no refresh, no navigation)");
});

test("ac-3 (PORCH-329): the restored-from-cache surface re-composes from live state before presenting any row as truth — the bfcache pageshow restore triggers the live re-read", () => {
  assert.match(agentSource, /window\.addEventListener\("pageshow", onShow\);/);
  assert.match(agentSource, /if \(!event\?\.persisted\) return;\s*void reloadConnected\(\);\s*void reloadEndpoints\(\);/,
    "a persisted restore re-reads the connect rows AND the endpoint candidacy from the live hub state — a browser-restore stale row fails the build");
  assert.match(agentSource, /return \(\) => window\.removeEventListener\("pageshow", onShow\);/,
    "the restore listener cleans up (no leaked listener)");
});
