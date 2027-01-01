// The engine pairing surface's pure view model (PORCH-170): every banner
// state, every refusal class, and the scan-row redaction — an engine row is
// "the engine found near you" and never carries the wire vocabulary (no
// host, no port, no address, no protocol word). The family-copy sweep of
// record runs over the engine copy set at source: every member-facing
// string in engine-model.js and engine-dialog.jsx passes familyVocabularyOk,
// and home.jsx's wiring pins the banner/dialog contract verbatim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "espree";
import {
  engineStateModel, scanListModel, pairErrorModel, familyVocabularyOk,
} from "../src/engine-model.js";

test("the unpaired banner explains the engine and offers the connect path (ac: family copy)", () => {
  const banner = engineStateModel({ status: { state: "unpaired", engine: null, reason: null } });
  assert.equal(banner.state, "unpaired");
  assert.equal(banner.title, "The camera engine isn't connected yet");
  assert.equal(banner.action, "Connect it");
  assert.ok(familyVocabularyOk(banner.reason));
  assert.ok(familyVocabularyOk(banner.title));
});

test("a connected engine renders no banner at all", () => {
  assert.equal(engineStateModel({ status: { state: "connected", engine: { name: "Hallway", host: "anywhere" }, reason: null } }), null);
});

test("the degraded banner names the state and the repair path, keeping family-read hub reasons", () => {
  const banner = engineStateModel({ status: { state: "degraded", engine: { name: "Hallway" }, reason: "Some cameras are late right now." } });
  assert.equal(banner.state, "degraded");
  assert.match(banner.title, /degraded/);
  assert.equal(banner.action, "Reconnect it");
  assert.equal(banner.reason, "Some cameras are late right now.");
  assert.ok(familyVocabularyOk(banner.reason));
});

test("a degraded engine's technical hub reason never renders — the model's own copy carries the repair path", () => {
  const banner = engineStateModel({ status: { state: "degraded", reason: "broker unreachable on port 8970" } });
  assert.notEqual(banner.reason, "broker unreachable on port 8970");
  assert.match(banner.reason, /isn't answering right now, so some cameras may be missing or late/);
  assert.ok(familyVocabularyOk(banner.reason));
});

test("an absent or unknown engine state renders nothing — the surface keeps its own empty until the state lands", () => {
  assert.equal(engineStateModel({ status: null }), null);
  assert.equal(engineStateModel({ status: { state: "mystery" } }), null);
  assert.equal(engineStateModel({}), null);
});

test("scan rows render label and health summary only — the row never carries the host, port, or address", () => {
  const model = scanListModel({
    scan: {
      engines: [{
        id: "engine-1",
        name: "Hallway engine",
        host: "mDNS 192.168.1.12:8970",
        port: 8970,
        health: { state: "paired", summary: "The engine answers and its recordings are healthy." },
      }],
      scannedAt: "2026-11-29T00:00:00Z",
      fallback: { copy: "unused here" },
    },
  });
  assert.equal(model.rows.length, 1);
  assert.deepEqual(model.rows[0], {
    id: "engine-1",
    label: "Hallway engine",
    detail: "The engine answers and its recordings are healthy.",
  });
  const rendered = JSON.stringify(model.rows);
  assert.ok(!rendered.includes("192.168.1.12"), `row leaked the address: ${rendered}`);
  assert.ok(!rendered.includes("8970"), `row leaked the port: ${rendered}`);
  assert.ok(!rendered.toLowerCase().includes("mdns"), `row leaked the discovery protocol: ${rendered}`);
});

test("an engine without a name renders as the unnamed engine, never as its address", () => {
  const model = scanListModel({ scan: { engines: [{ id: "engine-2", name: "   ", host: "192.168.1.12", health: null }] } });
  assert.equal(model.rows[0].label, "Unnamed engine");
  assert.equal(model.rows[0].detail, null);
});

test("a health summary carrying wire vocabulary never renders the row detail", () => {
  const model = scanListModel({ scan: { engines: [{ id: "e", name: "Hallway", health: { state: "paired", summary: "mqtt://192.168.1.12:1883 healthy" } }] } });
  assert.equal(model.rows[0].detail, null);
});

test("the empty scan carries the hub's fallback copy, or the model's own when none arrives", () => {
  const withFallback = scanListModel({ scan: { engines: [], fallback: { copy: "If your engine isn't listed, connect it with the pairing code shown on the engine's own screen." } } });
  assert.deepEqual(withFallback.rows, []);
  assert.equal(withFallback.emptyCopy, "If your engine isn't listed, connect it with the pairing code shown on the engine's own screen.");
  assert.equal(scanListModel({ scan: { engines: [] } }).emptyCopy, "If your engine isn't listed, connect it with the pairing code shown on the engine's own screen.");
  assert.equal(scanListModel().emptyCopy, "If your engine isn't listed, connect it with the pairing code shown on the engine's own screen.");
});

test("every refusal code class reads as its earned plain-language state", () => {
  assert.equal(pairErrorModel("E_ENGINE_NOT_FOUND").copy, "No engine answered that pairing code — find the code on the engine's own screen.");
  assert.equal(pairErrorModel("E_ENGINE_CODE_INVALID").copy, "That code doesn't match what the engine is showing — check the engine's screen and try again.");
  assert.equal(pairErrorModel("E_ENGINE_CODE_EXPIRED").copy, "That code has expired — the engine shows a fresh one on its screen.");
  assert.equal(pairErrorModel("E_ENGINE_CODE_USED").copy, "That code was already used — the engine shows a fresh one on its screen.");
  assert.equal(pairErrorModel("E_NOT_PERMITTED").copy, "Connecting the engine is the home owner's surface — ask them to do it.");
});

test("an unknown or absent refusal keeps an earned family state, never the wire's error text", () => {
  for (const code of [null, "", "E_NO_SUCH_CODE"]) {
    const model = pairErrorModel(code);
    assert.ok(!model.copy.includes("port") && !/http/i.test(model.copy));
    assert.ok(/pairing code|engine/i.test(model.copy));
    assert.ok(familyVocabularyOk(model.copy));
  }
});

test("familyVocabularyOk holds the engine flow's banned word set and the raw-address class", () => {
  for (const ok of [
    "Connect it", "The pairing code refreshes on its own — a fresh one always works.",
    "Cameras stop appearing here until the engine is connected again.",
  ]) assert.ok(familyVocabularyOk(ok), `everyday copy rejected: ${ok}`);
  for (const banned of [
    "see the http endpoint", "the mqtt bus", "192.168.1.12:8970", "192.168.1.12",
    "it rides the secret", "set the token", "engine port 8970", "open the config",
    "read the URL", "parse the JSON", "HTTP/2",
  ]) assert.ok(!familyVocabularyOk(banned), `banned copy accepted: ${banned}`);
});

// ---- The family-copy sweep of record over the engine copy set (source pins,
// the same discipline as audit.mjs: the SPA harness never mounts components —
// the strings and wiring below must appear in the shipped screens verbatim). ----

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

test("every string in the engine copy set passes the family-vocabulary rule (ac: family copy)", async () => {
  for (const relative of ["../src/engine-model.js", "../src/engine-dialog.jsx"]) {
    const { strings } = await parseLiterals(relative);
    const offenders = strings.filter((text) => !familyVocabularyOk(text));
    assert.deepEqual(offenders, [], `${relative} renders banned vocabulary: ${JSON.stringify(offenders)}`);
  }
});

test("home.jsx renders the engine banner with the model's title, the wizard's door action, and the member's ask-the-owner copy", async () => {
  const { source } = await parseLiterals("../src/home.jsx");
  assert.match(source, /engineStateModel\(\{ status: engineStatus\.status \}\)/);
  assert.match(source, /title=\{engineBanner\.title\}/);
  // PORCH-171: the banner gains its path — the primary action opens the
  // bring-up wizard (the fail-closed posture is unchanged).
  assert.match(source, /actionLabel=\{wizardEntry\.actionLabel\}/);
  assert.match(source, /onAction=\{ownerHere && wizardFlow \? \(\) => setWizardOpen\(true\) : null\}/);
  assert.match(source, /pairErrorModel\("E_NOT_PERMITTED"\)/);
});

test("home.jsx mounts the engine dialog on the owner's engine actions and reloads on change", async () => {
  const { source } = await parseLiterals("../src/home.jsx");
  assert.match(source, /<AddEngineDialog[\s\S]*?engine=\{engineFlow\}[\s\S]*?onEngineChanged/);
  assert.match(source, /"Connect engine"/);
  assert.match(source, /"Camera engine"/);
});

test("the engine dialog carries the owner's disconnect affordance with the explained consequence", async () => {
  const { strings } = await parseLiterals("../src/engine-dialog.jsx");
  const join = strings.join(" ");
  assert.ok(join.includes("Disconnect the engine"));
  assert.ok(join.includes("Disconnect the engine?"));
  assert.ok(join.includes("Cameras stop appearing here until the engine is connected again."));
  assert.ok(join.includes("Pair"));
});
