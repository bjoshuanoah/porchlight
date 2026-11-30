// `porchlight engine connect` (PORCH-170): the CLI half of engine↔hub
// pairing. The operator types the pairing code the engine is showing on its
// own screen; the command posts it to the machine-local hub over the
// ops-token-protected connect route and prints plain family language. All
// hub behavior is injected except for the refused-when-stopped case, which
// runs a real fetch against a dead listener — the hub must be running to
// pair an engine (it verifies the code with the engine and records the pair).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveConfig, DEFAULT_CONFIG } from "@porchlight/shared";

async function tempHome(t) {
  const dir = await mkdtemp(join(tmpdir(), "porchlight-engine-"));
  t.after(() => void rm(dir, { recursive: true, force: true }));
  saveConfig(dir, DEFAULT_CONFIG);
  return dir;
}

function response(status, body) {
  return { status, body };
}

/** A lines-capturing impl: `fetch` mirrors the server contract. */
function harness({ connect = null } = {}) {
  const calls = { connect: [] };
  const lines = [];
  const impl = {
    write: (line) => lines.push(line),
    fetch: async (config, path, init) => {
      if (path === "/api/engine/connect") {
        calls.connect.push({ path, init });
        if (!connect) throw new Error("ECONNREFUSED 127.0.0.1:8710");
        return connect;
      }
      throw new Error(`unexpected path ${path}`);
    },
  };
  return { impl, calls, lines };
}

test("connect: pairs the engine and prints the family confirmation with the Cameras pointer", async (t) => {
  const dir = await tempHome(t);
  // The pair is machine-local: the hub's own ops token rides the request.
  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(join(dir, "state", "ops-token.json"), `${JSON.stringify({ token: "ops-tok-1290" })}\n`);
  const h = harness({
    connect: response(200, { state: "connected", engine: { id: "eng_1", name: "Garage Mac", host: "192.168.1.20" }, verified: true }),
  });
  await import("../src/engine.mjs").then(({ run }) => run({ home: dir, _: ["connect", "  482914 "] }, h.impl));
  assert.equal(process.exitCode ?? 0, 0, h.lines.join(""));
  const out = h.lines.join("");
  assert.match(out, /Connected — the camera engine "Garage Mac" is paired with this hub\./);
  assert.match(out, /Open the Cameras page at your hub's address to finish setting up cameras\./);
  const call = h.calls.connect[0];
  assert.deepEqual(JSON.parse(call.init.body), { code: "482914" });
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers["x-porchlight-ops-token"], "ops-tok-1290");
  t.after(() => (process.exitCode = undefined));
});

test("connect: a paired-but-quiet engine reports degraded in family language and still succeeds", async (t) => {
  const dir = await tempHome(t);
  const h = harness({ connect: response(200, { state: "degraded", reason: "not answering" }) });
  await import("../src/engine.mjs").then(({ run }) => run({ home: dir, _: ["connect", "482914"] }, h.impl));
  assert.equal(process.exitCode ?? 0, 0, h.lines.join(""));
  assert.match(h.lines.join(""), /Paired, but the engine isn't answering yet — not answering/);
  t.after(() => (process.exitCode = undefined));
});

test("connect: a stopped hub is refused in plain language — nothing was changed", async (t) => {
  const dir = await tempHome(t);
  const h = harness({});
  await import("../src/engine.mjs").then(({ run }) => run({ home: dir, _: ["connect", "482914"] }, h.impl));
  assert.equal(process.exitCode, 1);
  const out = h.lines.join("");
  assert.match(out, /the hub is not reachable on this machine/);
  assert.match(out, /Nothing was changed\./);
  t.after(() => (process.exitCode = undefined));
});

test("connect: a wrong pairing code refuses with the engine's plain language — no machine vocabulary", async (t) => {
  const dir = await tempHome(t);
  const h = harness({
    connect: response(403, {
      error: "That pairing code doesn't match what the engine is showing — check the engine's own screen and try again.",
      code: "E_ENGINE_CODE_INVALID",
    }),
  });
  await import("../src/engine.mjs").then(({ run }) => run({ home: dir, _: ["connect", "482914"] }, h.impl));
  assert.equal(process.exitCode, 1);
  const out = h.lines.join("");
  assert.match(out, /porchlight engine: That pairing code doesn't match what the engine is showing/);
  // Family-copy law: the printed refusal never renders config/JSON/port/URL vocabulary.
  assert.doesNotMatch(out, /config|JSON|port|URL|secret|engineId/i);
  t.after(() => (process.exitCode = undefined));
});

test("connect: an engine the hub doesn't know refuses with the hub's plain language", async (t) => {
  const dir = await tempHome(t);
  const h = harness({
    connect: response(404, {
      error: "No camera engine answered with that pairing code — check the code on the engine's own screen and try again.",
      code: "E_ENGINE_NOT_FOUND",
    }),
  });
  await import("../src/engine.mjs").then(({ run }) => run({ home: dir, _: ["connect", "482914"] }, h.impl));
  assert.equal(process.exitCode, 1);
  assert.match(h.lines.join(""), /No camera engine answered with that pairing code/);
  t.after(() => (process.exitCode = undefined));
});

test("connect without a pairing code refuses with usage and never calls the hub", async (t) => {
  const dir = await tempHome(t);
  const h = harness({});
  await import("../src/engine.mjs").then(({ run }) => run({ home: dir, _: ["connect"] }, h.impl));
  assert.equal(process.exitCode, 1);
  assert.match(h.lines.join(""), /usage: porchlight engine connect <pairing-code>/);
  assert.equal(h.calls.connect.length, 0);
  t.after(() => (process.exitCode = undefined));
});

test("an unknown engine subcommand (or none) refuses with usage", async (t) => {
  const dir = await tempHome(t);
  for (const args of [{ _: [] }, { _: ["unpair"] }]) {
    process.exitCode = undefined;
    const h = harness({});
    await import("../src/engine.mjs").then(({ run }) => run({ home: dir, ...args }, h.impl));
    assert.equal(process.exitCode, 1);
    assert.match(h.lines.join(""), /unknown engine command/);
    t.after(() => (process.exitCode = undefined));
  }
});

test("connect runs for real against a dead local listener and refuses (the hub is stopped)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "porchlight-engine-dead-"));
  t.after(() => void rm(dir, { recursive: true, force: true }));
  const config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  // Port 1: nothing listens there — the refusal message exercises the real
  // fetch failure, not a coincidental neighbor on the default dev port.
  config.hub.httpPort = 1;
  await saveConfig(dir, config);
  const lines = [];
  await import("../src/engine.mjs").then(({ run }) => run({ home: dir, _: ["connect", "482914"] }, { write: (line) => lines.push(line) }));
  assert.equal(process.exitCode, 1);
  assert.match(lines.join(""), /not reachable/);
  t.after(() => (process.exitCode = undefined));
});

test("the bin dispatches engine (connect with no code exits nonzero with usage)", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const bin = fileURLToPath(new URL("../bin/porchlight.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [bin, "engine", "connect"], { encoding: "utf8", env: { ...process.env, PORCHLIGHT_HOME: "/tmp/porchlight-engine-bin-nosuch" } });
  assert.equal(r.status, 1);
  // The command's refusals print through the shared stdout write (the
  // reauth.mjs convention); the bin's unknown-command path goes to stderr.
  assert.match(r.stdout, /porchlight engine: usage: porchlight engine connect <pairing-code>/);
});
