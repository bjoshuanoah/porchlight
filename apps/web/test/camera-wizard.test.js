// PORCH-171: the camera bring-up wizard — the web half of PORCH-I-008 PRD 2
// ("Camera bring-up wizard") / TS 2 ("Bring-up wizard: consuming contract").
// Pins: the three steps CONSUME the machinery of record and reimplement none
// of it (engine pairing rides the PORCH-170 endpoints, the storage question
// rides PORCH-136's validated setup plane through the hub relay, cameras
// ride discovery-first onboarding with manual entry as the named fallback);
// resumability derives from the hub's state of record; every failure class
// is an earned state; the family-copy sweep holds across the wizard copy set.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { build } from "esbuild";
import { parse } from "espree";

import {
  wizardStageModel, storageTestResultModel, storageSaveResultModel,
  wizardRefusalCopy, cameraScanFailureModel, cameraConfirmFailureModel,
  stepIntroModel, storageStatusLine, wizardCompleteModel,
  familyVocabularyOk, STEP_TITLES,
} from "../src/camera-wizard-model.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));

/* ---- the stage of record: resumability from the hub's state (ac-2) ------- */

test("the wizard's stage derives from state of record — no stored wizard copy, the hub's facts decide", () => {
  assert.deepEqual(wizardStageModel({ engine: { state: "unpaired" } }), { step: "engine", engineDegraded: false });
  // A degraded connection re-opens the engine step — the honest repair state.
  assert.deepEqual(wizardStageModel({ engine: { state: "degraded" } }), { step: "engine", engineDegraded: true });
  assert.deepEqual(wizardStageModel({ engine: { state: "connected" }, storage: null }), { step: "storage", engineDegraded: false });
  assert.deepEqual(wizardStageModel({ engine: { state: "connected" }, storage: { configured: false } }), { step: "storage", engineDegraded: false });
  assert.deepEqual(
    wizardStageModel({ engine: { state: "connected" }, storage: { configured: true }, cameras: 0 }),
    { step: "cameras", engineDegraded: false },
  );
  // Confirmed work is never re-asked: cameras live → the wizard is done.
  assert.deepEqual(
    wizardStageModel({ engine: { state: "connected" }, storage: { configured: true }, cameras: 2 }),
    { step: "done", engineDegraded: false },
  );
});

/* ---- earned failure states, family-read (ac-4) --------------------------- */

test("the storage write-test verdicts read family-safe, and the hub's verbatim reason renders when it is", () => {
  assert.deepEqual(storageTestResultModel({ ok: true }), { ok: true, copy: "Works — this spot can take video." });
  const refused = storageTestResultModel({ ok: false, reason: "permission denied" });
  assert.equal(refused.ok, false);
  assert.equal(refused.copy, "permission denied", "the hub's own words carry verbatim");
  // Wire vocabulary never reaches the viewport — the earned fallback does.
  const raw = storageTestResultModel({ ok: false, reason: "EACCES at /etc/config.json" });
  assert.ok(!familyVocabularyOk("EACCES at /etc/config.json"), "the test's banned input is genuinely banned");
  assert.ok(familyVocabularyOk(raw.copy), "the fallback is family-read, never the raw refusal");
});

test("a refused storage save keeps the hub's refusal verbatim and never invents a state", () => {
  assert.equal(storageSaveResultModel({ ok: true }).ok, true);
  const refused = storageSaveResultModel({ ok: false, message: "storage location test failed: permission denied" });
  assert.ok(familyVocabularyOk(refused.copy));
  assert.equal(refused.copy, "storage location test failed: permission denied");
});

test("wizardRefusalCopy is the one guard: family-safe hub copy passes, wire detail falls back", () => {
  assert.equal(wizardRefusalCopy("That candidate isn't on this home's discovery list — scan again.", "fallback"), "That candidate isn't on this home's discovery list — scan again.");
  assert.equal(wizardRefusalCopy("the mqtt broker refused", "fallback"), "fallback");
  assert.equal(wizardRefusalCopy(null, "fallback"), "fallback");
  assert.equal(wizardRefusalCopy(42, "fallback"), "fallback");
});

test("camera scan and confirm failures are earned states with their next action — never a raw wire dump (ac-4)", () => {
  const scan = cameraScanFailureModel("the hub returned 503");
  assert.ok(familyVocabularyOk(scan.copy));
  const scanRefusal = cameraScanFailureModel("camera discovery couldn't run on this hub — scan again");
  assert.ok(familyVocabularyOk(scanRefusal.copy));
  const confirm = cameraConfirmFailureModel("That candidate isn't on this home's discovery list — scan again and confirm from the fresh list.");
  assert.ok(familyVocabularyOk(confirm.copy));
});

test("every step intro and the completion state their state in family language before anything loads", () => {
  for (const step of ["engine", "storage", "cameras"]) {
    const intro = stepIntroModel(step);
    assert.ok(intro.title && intro.body);
    assert.ok(familyVocabularyOk(intro.title));
    assert.ok(familyVocabularyOk(intro.body));
  }
  assert.ok(familyVocabularyOk(storageStatusLine(null)));
  assert.ok(familyVocabularyOk(storageStatusLine({ configured: true })));
  const done = wizardCompleteModel();
  assert.ok(familyVocabularyOk(done.title));
  assert.ok(familyVocabularyOk(done.body));
  assert.ok(familyVocabularyOk(done.actionLabel));
});

// ---- The family-copy sweep of record over the wizard copy set (the same
// discipline as engine-model.test.js: every member-facing string in
// camera-wizard-model.js and camera-wizard.jsx passes familyVocabularyOk).

const parseLiterals = async (relative) => {
  const source = await readFile(new URL(relative, import.meta.url), "utf8");
  const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } });
  const strings = [];
  (function visit(node) {
    if (!node || typeof node !== "object") return;
    if ((node.type === "Literal" && typeof node.value === "string") || node.type === "JSXText") strings.push(node.value ?? "");
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && typeof value.type === "string") visit(value);
    }
  })(tree);
  return { source, strings };
};

test("every string in the wizard copy set passes the family-vocabulary rule (ac-1, ac: family copy)", async () => {
  for (const relative of ["../src/camera-wizard-model.js", "../src/camera-wizard.jsx"]) {
    const { strings } = await parseLiterals(relative);
    const offenders = strings.filter((text) => !familyVocabularyOk(text));
    assert.deepEqual(offenders, [], `${relative} renders banned vocabulary: ${JSON.stringify(offenders)}`);
  }
});

/* ---- the wire half: the wizard consumes the flows of record --------------- */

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

const outDir = join(here, ".tmp171");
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
  return import(outfile);
})();
test.after?.(async () => { await rm(outDir, { recursive: true, force: true }); });

const ACTIVE = {
  url: "https://hub.example.com",
  identityToken: "tok-identity",
  token: "tok-membership",
  identity: { id: "did:porch:me", name: "Me" },
  deviceId: "dev-1",
};

test("the storage question rides the hub relay: status read, write-test POST on the identity session (ac-3)", async () => {
  record.length = 0;
  const actions = createHomeActions(ACTIVE);
  await actions.engineStorageStatus("home-1");
  const status = record.find((entry) => entry.url.includes("/engine/storage"));
  assert.ok(status, "the storage status rode the wire");
  assert.equal(status.method, "GET");
  assert.match(status.url, /\/api\/home\/homes\/home-1\/engine\/storage$/);
  assert.equal(status.connection.token, "tok-identity", "the identity plane's own session");

  record.length = 0;
  await actions.engineStorageTest("home-1", "/Volumes/Recordings");
  const probe = record.find((entry) => entry.url.includes("/engine/storage/test"));
  assert.ok(probe, "the write-test rode the wire");
  assert.equal(probe.method, "POST");
  assert.deepEqual(probe.body, { location: "/Volumes/Recordings" });
  assert.equal(probe.connection.token, "tok-identity");
});

test("the storage answer writes device-signed to the same configuration of record — never a parallel setting (ac-3)", async () => {
  record.length = 0;
  const actions = createHomeActions(ACTIVE);
  await actions.engineStorageConfigure("home-1", { primary: "/Volumes/Recordings", failover: "/Volumes/Spare", eventRetentionDays: 14 });
  const row = record.find((entry) => entry.url.includes("/engine/storage"));
  assert.ok(row, "the answer rode the wire");
  assert.equal(row.method, "POST");
  assert.match(row.url, /\/api\/home\/homes\/home-1\/engine\/storage$/);
  assert.deepEqual(row.body.payload, { primary: "/Volumes/Recordings", failover: "/Volumes/Spare", eventRetentionDays: 14 });
  assert.equal(row.body.signature, "sig", "the answer is a device-signed write");

  // An empty failover never ships as an empty string — the engine's
  // "no failover is a valid setup" contract holds.
  record.length = 0;
  await actions.engineStorageConfigure("home-1", { primary: "/One" });
  const plain = record.find((entry) => entry.url.includes("/engine/storage"));
  assert.deepEqual(plain.body.payload, { primary: "/One" });
});

/* ---- the screen half: the banner is the door, the steps earn their states - */

const wizardSource = await readFile(join(webRoot, "src/camera-wizard.jsx"), "utf8");
const homeSource = await readFile(join(webRoot, "src/home.jsx"), "utf8");
const mainSource = await readFile(join(webRoot, "src/main.jsx"), "utf8");

// The compiled surface proves the wizard bundles with the surface.
const surfacesOut = join(here, ".tmp171w");
await build({
  stdin: { contents: 'export { HomeDashboard } from "./src/home.jsx";', resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx" },
  bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
  external: ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*", "socket.io-client", "unicode-emoji-json", "react-transition-group", "hoist-non-react-statics"],
  outfile: join(surfacesOut, "surfaces.built.mjs"), logLevel: "silent",
});
const surfaces = await import(join(surfacesOut, "surfaces.built.mjs"));
assert.equal(typeof surfaces.HomeDashboard, "function", "the home surface bundles with the bring-up wizard in place");
test.after?.(async () => { await rm(surfacesOut, { recursive: true, force: true }); });

test("ac-1: the unpaired banner's action IS the wizard door — the surface never dead-ends", () => {
  // The banner render site wires its action to the wizard, with the
  // wizard's own action label — the fail-closed explanation stays.
  assert.match(homeSource, /engineBanner \? \(\s*<ExplainedEmpty[\s\S]*?onAction=\{ownerHere && wizardFlow \? \(\) => setWizardOpen\(true\) : null\}/,
    "the banner's primary action opens the bring-up wizard");
  assert.match(homeSource, /reason=\{ownerHere\s*\? `\$\{engineBanner\.reason\} \$\{wizardEntry\.reasonSuffix\}`/m,
    "the door names the path forward in family language beside the state of record");
  assert.match(homeSource, /const wizardEntry = wizardEntryModel\(\)/, "the door copy comes from the wizard model of record");
  // The header entry follows the same one path while the engine isn't connected.
  assert.match(homeSource, /engineStatus\.status\?\.state === "connected" \? setEngineOpen\(true\) : setWizardOpen\(true\)/,
    "unpaired, the owner's engine entry lands the wizard too");
});

test("ac-2: three steps of record, resumable — the shell derives the stage and quitting is a pause", () => {
  assert.match(wizardSource, /WIZARD_STEPS\.indexOf\(current\)/, "the rail renders the three steps of record");
  assert.match(wizardSource, /"Pause — you can finish later"/, "quitting mid-wizard is a pause, never a loss");
  assert.match(wizardSource, /wizardStageModel\(\{ engine, storage, cameras: cameraCount \}\)/,
    "the stage derives from the hub's state of record on every open");
  // The camera step rides the discovery-first machinery of record.
  assert.match(wizardSource, /flow\.discoverCameras\(home\._id\)/, "the camera step scans via the discovery endpoint of record");
  assert.match(wizardSource, /flow\.confirmDiscoveredCamera\(home\._id, \{/, "confirmation rides the signed confirm of record");
  assert.match(wizardSource, />Add manually instead<\/Button>/, "manual entry stays the named fallback");
  // The deep link of record opens the surface with the wizard already up.
  assert.match(mainSource, /route\.startsWith\("\/home\/cameras\/wizard"\)/, "the wizard has a deep link of record");
  assert.match(mainSource, /wizardOpen=\{wizardDeepLink\}/);
});

test("ac-3: the storage step re-hosts PORCH-136's validated question — test before save, refusal verbatim", () => {
  const storageSlice = wizardSource.slice(
    wizardSource.indexOf("function StorageStep("),
    wizardSource.indexOf("/* ---- step 3"),
  );
  assert.match(storageSlice, /"Test this spot"/, "the write-test is the step's explicit affordance");
  assert.match(storageSlice, /flow\.storageTest\(home\._id, primary\.trim\(\)\)/, "the test runs through the relayed write-test of record");
  assert.match(storageSlice, /flow\.storageConfigure\(home\._id, /, "the save writes the same configuration of record through the relay");
  assert.match(storageSlice, /storageTestResultModel\(answer\)/, "the verdict reads family-safe with the hub's reason verbatim");
  assert.match(storageSlice, /"Add a backup spot"/, "the optional failover question carries");
  assert.equal(STEP_TITLES.storage, "Choose where recordings are saved");
});

test("ac-4: every failure class is earned — distinct from loading, each carrying its one next action", () => {
  // Engine scan empty → explained empty + look again.
  assert.match(wizardSource, /"No engine showed up yet"/);
  // Pairing refused → PORCH-170's earned refusal copy, consumed.
  assert.match(wizardSource, /enginePairRefusalCopy\(refusal\)/);
  // Camera discovery empty → explained empty + scan again + manual fallback.
  assert.match(wizardSource, /"The scan didn't see any cameras yet"/);
  // Confirm refused → the hub's verdict family-guarded.
  assert.match(wizardSource, /cameraConfirmFailureModel\(messageOf\(cause\)\)/);
  // Storage refused → the hub's refusal verbatim family-guarded.
  assert.match(wizardSource, /storageSaveResultModel\(\{ ok: false, message: messageOf\(cause\) \}\)/);
  // Loading is never failure: every wait renders its own row, every failure its own alert.
  const waitingRows = wizardSource.match(/<WaitingRow /g)?.length ?? 0;
  assert.ok(waitingRows >= 3, `each async phase owns its waiting row (found ${waitingRows})`);
  const warnings = wizardSource.match(/<Alert severity="warning"/g)?.length ?? 0;
  assert.ok(warnings >= 4, `each failure class owns its earned alert (found ${warnings})`);
});

test("ac-5: the consuming contract holds — the wizard endpoints are the flows of record, no parallel machinery", () => {
  assert.match(wizardSource, /flow\.engineScan\(home\._id\)/, "step one rides the PORCH-170 scan endpoint");
  assert.match(wizardSource, /flow\.pairEngine\(home\._id, \{ engineId: picked\.id, code: code\.trim\(\) \}\)/, "step one pairs through the PORCH-170 pair endpoint");
  assert.match(wizardSource, /flow\.addCamera\(\{ homeId: home\._id, name: manualDraft\.name\.trim\(\)/, "the manual fallback rides the ONE register path");
  // The wizard never carries a second implementation of pairing or storage:
  // no direct fetch of the engine's plane inside the component source.
  assert.doesNotMatch(wizardSource, /fetch\(|\/api\/storage|engine\/pair|cameras\/discovery/,
    "the component source carries no wire paths — the flows of record ride the shared actions");
});

test("the empty-camera surface points into the wizard (TS 2: empty surfaces name the path)", () => {
  const emptySlice = homeSource.slice(
    homeSource.indexOf('title="Connect cameras to use this"'),
    homeSource.indexOf('{/* Playback: seek to a known time'),
  );
  assert.ok(emptySlice.length > 0, "the empty-camera render site pins");
  assert.match(emptySlice, /onAction=\{ownerHere && wizardFlow \? \(\) => setWizardOpen\(true\) : null\}/, "the owner's empty camera state opens the wizard");
  assert.match(emptySlice, /The bring-up wizard finishes whatever's left in plain language\./);
  // Members keep the settings-shelf link (the wizard is the owner's surface).
  assert.match(emptySlice, /\/settings\/home\/camera/);
});
