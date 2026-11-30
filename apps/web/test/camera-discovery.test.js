// PORCH-160: discovery-first add-camera flow — the web half of 008 PRD 2 /
// TS 2 ("Discovery and onboarding"). Pins: the scan POSTs the hub's
// camera-class scan on the open identity session; the confirm posts the
// device-signed write; the scan surfaces NEVER take an owner-typed stream
// URL (manual entry is the named fallback, not the front door); credentials
// render only when the camera demands them and the hub doesn't already
// remember them; the camera-dependent surfaces render the explained empty
// state that names the discovery-first path.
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

const outDir = join(here, ".tmp160");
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

test("ac-1: the owner's camera scan POSTs the hub's camera discovery read on the open identity session", async () => {
  record.length = 0;
  const actions = createHomeActions(ACTIVE);
  await actions.discoverCameras("home-1");
  const row = record.find((entry) => entry.url.includes("/cameras/discovery"));
  assert.ok(row, "the camera scan rode the wire");
  assert.equal(row.method, "POST");
  assert.equal(row.connection.token, "tok-identity", "the identity plane's own session, never the membership token");
  assert.match(row.url, /\/api\/home\/homes\/home-1\/cameras\/discovery$/);
});

test("ac-2: the confirmed camera joins ONLY through the device-signed confirm — nothing else lands a camera", async () => {
  record.length = 0;
  const actions = createHomeActions(ACTIVE);
  await actions.confirmDiscoveredCamera("home-1", {
    candidateId: "camd-1", areaId: "area-9", name: "Front door",
    credentials: { username: "svc@home", password: "p@ss w" },
  });
  const row = record.find((entry) => entry.url.includes("/cameras/discovery/confirm"));
  assert.ok(row, "the confirm rode the wire");
  assert.equal(row.method, "POST");
  assert.match(row.url, /\/api\/home\/homes\/home-1\/cameras\/discovery\/confirm$/);
  assert.equal(row.body.payload.candidateId, "camd-1");
  assert.equal(row.body.payload.areaId, "area-9");
  assert.equal(row.body.payload.credentials.username, "svc@home");
  assert.equal(row.body.signature, "sig", "the confirm is a device-signed write");
  assert.equal(record.filter((entry) => entry.url.includes("/cameras/discovery")).length, 1, "exactly one scan-or-confirm call — no other camera write rode this action");
});

/* ---- the screen half ------------------------------------------------------ */

const homeSource = await readFile(join(webRoot, "src/home.jsx"), "utf8");
const cameraDialogSlice = homeSource.slice(
  homeSource.indexOf("function AddCameraDiscoveryDialog("),
  homeSource.indexOf("function HomeDialogs("),
);
// The compiled surface proves the source bundles and the component mounts.
await build({
  stdin: { contents: 'export { HomeDashboard } from "./src/home.jsx";', resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx" },
  bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
  external: ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*", "socket.io-client", "unicode-emoji-json", "react-transition-group", "hoist-non-react-statics"],
  outfile: join(outDir, "surfaces.built.mjs"), logLevel: "silent",
});
const surfaces = await import(join(outDir, "surfaces.built.mjs"));
assert.equal(typeof surfaces.HomeDashboard, "function", "the home surface bundles with the camera discovery dialog in place");

test("ac-1: the camera scan opens by scanning and every add-camera screen is URL-free — the owner never types a stream URL", () => {
  assert.match(cameraDialogSlice, /open && home\?\._id && typeof cameraDiscovery\?\.discover === "function"/,
    "opening the dialog runs the scan");
  assert.doesNotMatch(cameraDialogSlice.split("const submitManual = async")[0], /label=\{?"?\s*(Stream URL|RTSP|Camera URL|Host|Address)/i,
    "the discovery phase of the flow holds no owner-typed stream URL field");
  assert.match(cameraDialogSlice, /Scanning the home network for cameras/, "the scan state renders while the hub scans");
  assert.match(cameraDialogSlice, /Stream path found/, "the scan surfaces the stream paths the scan actually observed");
});

test("ac-2: the confirm phase gathers the area and the camera's credentials — only when demanded and not remembered", () => {
  assert.match(cameraDialogSlice, /Covering area/, "the home/area association is the owner's one pick at confirm");
  assert.match(cameraDialogSlice, /\(candidate\.credentialFields \?\? \[\]\)\.filter\(\(field\) => !candidate\.credentialsKnown\)/,
    "the remembered-credential rule rides the render condition");
  assert.match(cameraDialogSlice, /Asked once/, "the once-at-confirm law is named in the surface");
  assert.match(cameraDialogSlice, /Using the credentials Porchlight already remembers for this camera/,
    "a remembered credential explains itself instead of rendering fields");
});

test("ac-2: the outcome renders the video-verify states distinctly — verified vs the named reason", () => {
  assert.match(cameraDialogSlice, /outcome\.outcome === "verified"/);
  assert.match(cameraDialogSlice, /the live feed hasn't been verified yet/, "a gap renders the honest explanation, never a fake verified");
  assert.match(cameraDialogSlice, /The feed will explain its state on the cameras surface/, "the gap hands the member to the explained state");
});

test("ac-3: manual stream-URL entry is the named fallback — reachable, labeled, and never the front door", () => {
  assert.match(cameraDialogSlice, /Discovery can't see your camera\? Manual stream-URL entry is the fallback/,
    "the fallback is named where the flow lives");
  assert.match(cameraDialogSlice, /Add manually instead/);
  assert.match(cameraDialogSlice, /Manual entry — the fallback for cameras discovery cannot see\./,
    "the manual screen names itself the fallback");
  assert.match(cameraDialogSlice, /Back to the scan/, "the fallback returns to the scan — it never owns the flow");
  assert.match(cameraDialogSlice, /label="Stream URL \(RTSP\)"/, "the stream URL field lives ONLY on the manual fallback screen");
  const discoveryPhase = cameraDialogSlice.slice(0, cameraDialogSlice.indexOf("? Manual stream-URL entry is the fallback"));
  assert.doesNotMatch(discoveryPhase, /label="Stream URL \(RTSP\)"/, "the discovery front door stays URL-free");
});

test("ac-4: the camera-dependent surface renders the explained empty state that names the discovery-first path", () => {
  const camerasSlice = homeSource.slice(
    homeSource.indexOf("function CamerasSurface("),
    homeSource.indexOf("const HOME_SECTIONS"),
  );
  assert.match(camerasSlice, /Connect cameras to use this/, "the empty state names the state, never a blank panel");
  // PORCH-171: the empty state POINTS INTO the bring-up wizard — the named
  // prerequisite path is the wizard, resuming at the step of record.
  assert.match(camerasSlice, /The bring-up wizard finishes whatever's left in plain language\./,
    "the discovery-first path IS the named prerequisite path for the owner");
  assert.match(camerasSlice, /<AddCameraDiscoveryDialog/, "the named path is the discovery dialog itself, mounted on the surface");
});
