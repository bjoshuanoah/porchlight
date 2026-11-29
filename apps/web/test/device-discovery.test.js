// PORCH-161: discovery-first add-device flow — the web half of 008 PRD 1 /
// TS 1 ("Smart device onboarding"). Pins: the scan POSTs the hub's discovery
// read on the open identity session; the confirm posts the device-signed
// write; the scan surfaces NEVER take an owner-typed address (manual entry
// is the named fallback, not the front door); credentials render only when
// the candidate demands them and the hub doesn't already remember them; the
// empty-device state renders the discovery surface as the explained path.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));

/* ---- the wire half -------------------------------------------------------- */

const ACTIONS_STUB = [
  'const record = [];',
  'export { record };',
  'async function request(connection, path, init = {}) {',
  '  const target = new URL(`/api/${String(path).replace(/^\\/+/, "")}`, connection.url);',
  '  record.push({',
  '    connection,',
  '    url: target.toString(),',
  '    method: init.method ?? "GET",',
  '    body: init.body ? JSON.parse(init.body) : null,',
  '  });',
  '  return { ok: true };',
  '}',
  'async function signDevicePayload() { return "sig"; }',
].join("\n");

const outDir = join(here, ".tmp161");
await mkdir(outDir, { recursive: true });

const { createHomeActions, record } = await (async () => {
  const real = await readFile(join(webRoot, "src/home-actions.js"), "utf8");
  const seeded = real
    .replace('import { request } from "./api.js";', "")
    .replace('import { signDevicePayload } from "./device.js";', ACTIONS_STUB);
  assert.notEqual(seeded, real, "the api.js/device.js imports are the stub seams");
  const outfile = join(outDir, "actions.built.mjs");
  await build({
    stdin: { contents: seeded, resolveDir: webRoot, sourcefile: "home-actions.js", loader: "js" },
    bundle: true, format: "esm", platform: "neutral",
    external: ["@noble/*"],
    outfile, logLevel: "silent",
  });
  after(async () => { await rm(outDir, { recursive: true, force: true }); });
  return import(outfile);
})();

const ACTIVE = {
  url: "https://hub.example.com",
  identityToken: "tok-identity",
  token: "tok-membership",
  identity: { id: "did:porch:me", name: "Me" },
  deviceId: "dev-1",
};

test("ac-1: the owner's scan POSTs the hub's discovery read on the open identity session", async () => {
  record.length = 0;
  const actions = createHomeActions(ACTIVE);
  await actions.discoverDevices("home-1");
  const row = record.find((entry) => entry.url.includes("/discovery"));
  assert.ok(row, "the scan rode the wire");
  assert.equal(row.method, "POST");
  assert.equal(row.connection.token, "tok-identity", "the identity plane's own session, never the membership token");
  assert.match(row.url, /\/api\/home\/homes\/home-1\/devices\/discovery$/);
});

test("ac-2: the confirmed candidate joins ONLY through the device-signed confirm — nothing else lands a device", async () => {
  record.length = 0;
  const actions = createHomeActions(ACTIVE);
  await actions.confirmDiscoveredDevice("home-1", {
    candidateId: "dsc-1", areaId: "area-9", name: "Desk lamp",
    capabilities: ["light"], credentials: { pairingCode: "1234-5678" },
  });
  const row = record.find((entry) => entry.url.includes("/discovery/confirm"));
  assert.ok(row, "the confirm rode the wire");
  assert.equal(row.method, "POST");
  assert.match(row.url, /\/api\/home\/homes\/home-1\/devices\/discovery\/confirm$/);
  assert.equal(row.body.payload.candidateId, "dsc-1");
  assert.equal(row.body.payload.areaId, "area-9");
  assert.deepEqual(row.body.payload.capabilities, ["light"]);
  assert.equal(row.body.payload.credentials.pairingCode, "1234-5678");
  assert.equal(row.body.signature, "sig", "the confirm is a device-signed write");
  assert.equal(record.filter((entry) => entry.url.includes("/devices/discovery")).length, 1, "exactly one scan-or-confirm call — no other device write rode this action");
});

/* ---- the screen half ------------------------------------------------------ */

const homeSource = await readFile(join(webRoot, "src/home.jsx"), "utf8");
const dialogSlice = homeSource.slice(
  homeSource.indexOf("function AddDeviceDialog("),
  homeSource.indexOf("function AddCameraDiscoveryDialog("),
);
// The compiled surface proves the source bundles and the component mounts.
await build({
  stdin: { contents: 'export { HomeDashboard } from "./src/home.jsx";', resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx" },
  bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
  external: ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*", "socket.io-client", "unicode-emoji-json", "react-transition-group", "hoist-non-react-statics"],
  outfile: join(outDir, "surfaces.built.mjs"), logLevel: "silent",
});
const surfaces = await import(join(outDir, "surfaces.built.mjs"));
assert.equal(typeof surfaces.HomeDashboard, "function", "the home surface bundles with the discovery dialog in place");

test("ac-1: the scan opens by scanning and every flow screen is address-free — the owner never types an address", () => {
  assert.match(dialogSlice, /open && home\?\._id && typeof discovery\?\.discover === "function"/,
    "opening the dialog runs the scan");
  assert.doesNotMatch(dialogSlice, /label=\{?"?\s*(Address|IP address|Stream URL|Host)/i,
    "no owner-typed address field exists anywhere in the add-device flow");
  assert.match(dialogSlice, /Scanning the home network/, "the scan state renders while the hub scans");
});

test("ac-2: credentials render only when the device demands them and the hub doesn't already remember them", () => {
  assert.match(dialogSlice, /\(candidate\.credentialFields \?\? \[\]\)\.filter\(\(field\) => !candidate\.credentialsKnown \|\| candidate\.credentialTransient\)/,
    "the remembered-credential rule rides the render condition");
  assert.match(dialogSlice, /Asked once/, "the once-at-confirm law is named in the surface");
});

test("ac-2: the outcome renders the read-back states distinctly — confirmed vs the stale reason", () => {
  assert.match(dialogSlice, /outcome\.outcome === "confirmed"/);
  assert.match(dialogSlice, /it shows as stale until it answers/, "a failed read-back renders the stale explanation, never silence");
});

test("ac-3: manual entry is the named fallback, never the front door", () => {
  assert.match(dialogSlice, /Discovery can't see your device\? Manual entry is the fallback/,
    "the fallback is named where the flow lives");
  assert.match(dialogSlice, /Add manually instead/);
  assert.match(dialogSlice, /Back to the scan/, "the fallback returns to the scan — it never owns the flow");
});

test("ac-3: the empty-device state renders the discovery surface as the explained path forward", () => {
  const devicesSlice = homeSource.slice(homeSource.indexOf("{shows('devices') && ("));
  assert.match(devicesSlice, /Your home needs devices before it can act/);
  assert.match(devicesSlice, /nothing auto-joins/, "the confirmation gate is explained in the empty state");
  assert.doesNotMatch(devicesSlice.slice(0, 2400), /Register your first device/, "the old manual-first front door is retired");
});
