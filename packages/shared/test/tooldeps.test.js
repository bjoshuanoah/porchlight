// PORCH-189/200: runtime-setup provisioning of the tools' dependencies —
// the green-field law: the tool dependencies install beside Mongo and Redis,
// nothing pre-deployed, no sidecar process; a missing dependency renders
// its tool family disabled with the plain reason; a failing install blocks
// setup completion with its explicit state (and a single-dependency run
// lands the failed row, nothing claiming provisioned); provisioning is
// idempotent. The functions of record live in shared since PORCH-200 (the
// hub's owner-surface provision trigger runs the SAME functions
// in-process; `porchlight setup` stays the full entrance).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ensureToolDependencies,
  ensureToolDependency,
  homePaths,
  loadToolDependencyManifest,
  saveToolDependencyManifest,
  TOOL_DEPENDENCY_NAMES,
  toolDependencyStatus,
} from "../src/index.js";

function tempHome() {
  const root = mkdtempSync(join(tmpdir(), "porchlight-tooldeps-"));
  const paths = { ...homePaths({ PORCHLIGHT_HOME: root }), root };
  mkdirSync(paths.bin, { recursive: true });
  // The fake hub runtime install closure: the entry exists and the
  // runtime + playwright-core + the parser packages of record (PORCH-190)
  // resolve from it.
  writeFileSync(join(paths.bin, "dist-entry.js"), "export {};\n");
  const runtimePath = join(paths.bin, "node_modules", "@porchlight", "agent-runtime", "package.json");
  const corePath = join(paths.bin, "node_modules", "playwright-core", "package.json");
  mkdirSync(join(paths.bin, "node_modules", "@porchlight", "agent-runtime"), { recursive: true });
  mkdirSync(join(paths.bin, "node_modules", "playwright-core"), { recursive: true });
  writeFileSync(runtimePath, '{"name":"@porchlight/agent-runtime"}');
  writeFileSync(corePath, '{"name":"playwright-core"}');
  const parserDir = join(paths.bin, "node_modules");
  for (const name of ["xlsx", "pdf-parse"]) {
    mkdirSync(join(parserDir, name), { recursive: true });
    writeFileSync(join(parserDir, name, "package.json"), `{"name":"${name}"}`);
  }
  return { paths, serverEntry: join(paths.bin, "dist-entry.js"), runtimePath, corePath, parserDir };
}

const SEAMS = (fx) => ({
  run: async () => {
    // The engine "download" lands its binary on disk, like the real
    // provisioner's result.
    const engineBin = join(fx.paths.bin, "playwright", "chrome_headless_shell-1", "chrome-headless-shell");
    mkdirSync(join(fx.paths.bin, "playwright", "chrome_headless_shell-1"), { recursive: true });
    writeFileSync(engineBin, "#!/bin/sh\n");
    return { status: 0, stderr: "" };
  },
  resolveFrom: fx.serverEntry,
  resolveRuntime: (_from) => fx.runtimePath,
  resolveCore: (_from) => fx.corePath,
  // The fake closure carries the parser packages of record too (PORCH-190).
  resolveParser: (_from, parserPackage) => join(fx.parserDir, parserPackage),
});

test("tooldeps: a fresh home provisions all three dependencies with their states recorded", async () => {
  const fx = tempHome();
  const manifest = await ensureToolDependencies(fx.paths.root, () => {}, SEAMS(fx));
  assert.equal(manifest.engine.state, "ok");
  assert.ok(manifest.engine.path && manifest.engine.path.includes("chrome-headless-shell"));
  assert.equal(manifest.parsers.state, "ok");
  assert.equal(manifest.scheduler.state, "ok");
  const written = loadToolDependencyManifest(fx.paths.root);
  assert.equal(written.scheduler.state, "ok");
  // No sidecar: the scheduler dependency carries no binary path and no
  // daemon — in-process machinery.
  assert.equal(written.scheduler.path, undefined);
});

test("tooldeps: provisioning is idempotent — a satisfied engine is not re-downloaded", async () => {
  const fx = tempHome();
  const seams = SEAMS(fx);
  let runs = 0;
  seams.run = async (...args) => { runs += 1; return SEAMS(fx).run(...args); };
  await ensureToolDependencies(fx.paths.root, () => {}, seams);
  const firstManifest = loadToolDependencyManifest(fx.paths.root);
  await ensureToolDependencies(fx.paths.root, () => {}, seams);
  assert.equal(runs, 1, "the engine installed once; the second run found its binary present");
  assert.equal(loadToolDependencyManifest(fx.paths.root).engine.state, "ok");
  assert.ok(firstManifest.engine.path);
});

test("tooldeps: a failing engine install blocks setup completion with the explicit state (never half-landed)", async () => {
  const fx = tempHome();
  await assert.rejects(
    () =>
      ensureToolDependencies(fx.paths.root, () => {}, {
        ...SEAMS(fx),
        run: async () => ({ status: 1, stderr: "download failed: no prebuilt engine bottle" }),
      }),
    /tool dependency provisioning failed \(engine\)/,
  );
  const manifest = loadToolDependencyManifest(fx.paths.root);
  assert.equal(manifest.engine.state, "failed", "the explicit state of record rides the manifest");
  assert.match(manifest.engine.reason, /could not install/);
  // The owner tool-gate surface consumes exactly this state: the affected
  // families render disabled with the plain reason (the hub's provider).
  assert.ok(manifest.engine.reason.length > 0);
});

test("tooldeps: a missing hub runtime refuses provisioning (the state names the plain reason)", async () => {
  const fx = tempHome();
  await assert.rejects(
    () => ensureToolDependencies(fx.paths.root, () => {}, { resolveFrom: join(fx.paths.root, "missing", "index.js") }),
    /hub runtime is not installed/,
  );
});

test("tooldeps: one dependency at a time — a single engine run records only its own row (PORCH-200)", async () => {
  const fx = tempHome();
  const row = await ensureToolDependency(fx.paths.root, "engine", SEAMS(fx));
  assert.equal(row.state, "ok");
  assert.ok(row.path && row.path.includes("chrome-headless-shell"));
  // scheduler runs in-process: zero-cost to re-affirm from the surface,
  // and only the requested row changed (parsers untouched).
  const manifest = loadToolDependencyManifest(fx.paths.root);
  assert.deepEqual(Object.keys(manifest).sort(), ["engine"]);
  await assert.rejects(
    () => ensureToolDependency(fx.paths.root, "not-a-dependency", SEAMS(fx)),
    /Unknown tool dependency/,
  );
  assert.deepEqual([...TOOL_DEPENDENCY_NAMES], ["engine", "parsers", "scheduler"]);
});

test("tooldeps: a failed single-dependency run lands the failed row, never a throw (the owner retries)", async () => {
  const fx = tempHome();
  const row = await ensureToolDependency(fx.paths.root, "engine", {
    ...SEAMS(fx),
    run: async () => ({ status: 1, stderr: "download failed: engine bottle unreachable" }),
  });
  assert.equal(row.state, "failed");
  assert.match(row.reason, /could not install/);
  assert.equal(loadToolDependencyManifest(fx.paths.root).engine.state, "failed");
});

test("tooldeps: status reads the manifest of record", async () => {
  const fx = tempHome();
  assert.equal(toolDependencyStatus(fx.paths.root), null, "no manifest until setup provisions");
  saveToolDependencyManifest(fx.paths.root, { engine: { state: "ok", path: "/engine/bin" }, scheduler: { state: "ok" } });
  const rows = toolDependencyStatus(fx.paths.root);
  assert.deepEqual(rows.map((r) => r.name).sort(), ["engine", "scheduler"]);
  assert.equal(rows.find((r) => r.name === "engine").state, "ok");
});
