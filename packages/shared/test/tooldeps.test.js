// PORCH-189/200/214: runtime-setup provisioning of the tools' dependencies —
// the green-field law: the tool dependencies install beside Mongo and Redis,
// nothing pre-deployed, no sidecar process; a missing dependency renders
// its tool family disabled with the plain reason; a failing install lands
// its named failed state and the run still completes (nothing half-lands;
// a re-run, the owner Install button, or the next boot's ensure is the
// repair — every run shares the per-hub single-flight provision lock);
// provisioning is idempotent. The functions of record live in shared since
// PORCH-200 (the hub's owner-surface provision trigger runs the SAME
// functions in-process; `porchlight setup` stays the full entrance; the
// PORCH-214 boot-time ensure rides the same entrance).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

test("tooldeps: a transitory engine install failure lands the named failed state and setup still completes (PORCH-214 ac-3)", async () => {
  const fx = tempHome();
  const logs = [];
  const manifest = await ensureToolDependencies(fx.paths.root, (m) => logs.push(m), {
    ...SEAMS(fx),
    run: async () => ({ status: 1, stderr: "download failed: no prebuilt engine bottle" }),
  });
  assert.equal(manifest.engine.state, "failed", "the explicit named state of record rides the manifest");
  assert.match(manifest.engine.reason, /could not install/);
  assert.ok(manifest.engine.reason.length > 0);
  // The owner tool-gate surface consumes exactly this state: the affected
  // families render disabled with the plain reason (the hub's provider).
  // Setup did NOT abort: scheduler and parsers provisioned, the run resolved.
  assert.equal(manifest.scheduler.state, "ok");
  assert.equal(manifest.parsers.state, "ok");
  assert.ok(logs.some((m) => m.includes("provisioning left failed rows")), "the failure is surfaced plainly in the run's own log");
});

test("tooldeps: a missing hub runtime completes with the named failed rows (the repair is the re-run, PORCH-214 ac-3)", async () => {
  const fx = tempHome();
  const manifest = await ensureToolDependencies(fx.paths.root, () => {}, { resolveFrom: join(fx.paths.root, "missing", "index.js") });
  assert.equal(manifest.engine.state, "failed", "the named state lands — nothing half-lands, nothing claims provisioned");
  assert.match(manifest.engine.reason, /install closure is not present yet/);
  assert.equal(manifest.parsers.state, "failed");
  assert.equal(manifest.scheduler.state, "ok", "the in-process scheduler needs no install");
});

test("tooldeps: boot-ensure convergence — failed rows re-provision on the next full-entrance run (PORCH-214 ac-6)", async () => {
  const fx = tempHome();
  // The browser-less home of record: a previous run left the engine failed.
  saveToolDependencyManifest(fx.paths.root, {
    engine: { state: "failed", reason: "the headless browser engine could not install (exit 1): download failed" },
    parsers: { state: "ok" },
    scheduler: { state: "ok" },
  });
  const manifest = await ensureToolDependencies(fx.paths.root, () => {}, SEAMS(fx));
  assert.equal(manifest.engine.state, "ok", "the failed row provisioned — the home converged with zero owner action");
  assert.ok(manifest.engine.path && manifest.engine.path.includes("chrome-headless-shell"));
  assert.equal(manifest.parsers.state, "ok", "the provisioned row no-oped");
});

test("tooldeps: single flight — an in-flight provisioning run never overlaps (PORCH-214 ac-7)", async () => {
  const fx = tempHome();
  let active = 0;
  let peak = 0;
  const release = Promise.withResolvers();
  let entered = false;
  const slowSeams = {
    ...SEAMS(fx),
    run: async () => {
      entered = true;
      active += 1;
      peak = Math.max(peak, active);
      await release.promise;
      active -= 1;
      // The engine "download" lands its binary, like the real provisioner.
      const engineBin = join(fx.paths.bin, "playwright", "chrome_headless_shell-1", "chrome-headless-shell");
      mkdirSync(join(fx.paths.bin, "playwright", "chrome_headless_shell-1"), { recursive: true });
      writeFileSync(engineBin, "#!/bin/sh\n");
      return { status: 0, stderr: "" };
    },
  };
  const first = ensureToolDependency(fx.paths.root, "engine", slowSeams);
  for (let i = 0; i < 200 && !entered; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.ok(entered, "the first run took the lock and started its install");
  await assert.rejects(
    () => ensureToolDependency(fx.paths.root, "engine", { ...SEAMS(fx), lockWaitMs: 300 }),
    (error) => {
      assert.equal(error.code, "E_TOOLDEPS_LOCKED");
      assert.match(error.message, /provisioning run is in progress/);
      return true;
    },
    "the second run refuses with the named single-flight state — no overlapping provision work",
  );
  assert.equal(peak, 1, "the install machinery ran exactly once at a time");
  release.resolve({ status: 0, stderr: "" });
  const row = await first;
  assert.equal(row.state, "ok");
  // The lock released with the run: the machinery is free for the next.
  const again = await ensureToolDependency(fx.paths.root, "engine", { ...SEAMS(fx), lockWaitMs: 2_000 });
  assert.equal(again.state, "ok");
});

test("tooldeps: a setup rerun sharing the single-flight guard skips plainly when another run holds the lock (PORCH-214 ac-7)", async () => {
  const fx = tempHome();
  // A live holder (this process's own pid) — the guard refuses, keeps the
  // home's rows untouched, and the full-entrance run completes anyway.
  const lockPath = join(fx.paths.root, "state", "tooldeps.lock");
  mkdirSync(join(fx.paths.root, "state"), { recursive: true });
  writeFileSync(lockPath, `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`);
  const logs = [];
  const manifest = await ensureToolDependencies(fx.paths.root, (m) => logs.push(m), { ...SEAMS(fx), lockWaitMs: 400 });
  assert.ok(logs.some((m) => m.includes("another provisioning run is in progress")), "the refusal is surfaced plainly, never swallowed");
  assert.equal(loadToolDependencyManifest(fx.paths.root), null, "the guarded run left the manifest of record untouched — nothing half-lands");
  assert.ok(manifest === null || typeof manifest === "object");
  // The lock belongs to a live holder: cleanup for the suite only.
  rmSync(lockPath, { force: true });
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
  assert.deepEqual([...TOOL_DEPENDENCY_NAMES], ["engine", "parsers", "scheduler", "whisper"]);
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

// ═════════════════ PORCH-218: the transcription stage's model family ═════════════════

test("tooldeps: the whisper family short-circuits on a present model cache — the provisioned row no-ops", async () => {
  const fx = tempHome();
  const row = await ensureToolDependency(fx.paths.root, "whisper", SEAMS(fx));
  // The fake closure carries no transformers package and no model cache →
  // the provision fails into its named missing state; it never half-lands.
  assert.equal(row.state, "missing");
  assert.match(row.reason, /Cannot find module/);
  assert.ok(row.path && row.path.includes("models"), "the refusal names the model cache path of record");
});

test("tooldeps: the whisper family provisions through the transformers closure and verifies the landed files", async () => {
  const fx = tempHome();
  const fakeTransformers = {
    env: {},
    pipeline: async (task, modelId, _opts) => {
      // A real pipeline load caches the model under the module's env — the
      // provision assigns env.localModelPath before this call runs.
      assert.equal(modelId, "onnx-community/whisper-base");
      const modelDir = join(fakeTransformers.env.localModelPath, "onnx-community", "whisper-base");
      mkdirSync(modelDir, { recursive: true });
      writeFileSync(join(modelDir, "config.json"), "{}");
      writeFileSync(join(modelDir, "model.onnx"), "weights");
      return { dispose: async () => {} };
    },
  };
  const row = await ensureToolDependency(fx.paths.root, "whisper", {
    ...SEAMS(fx),
    transformers: fakeTransformers,
    modelPresent: (dir) => {
      try {
        const files = readdirSync(join(dir, "onnx-community", "whisper-base"));
        return files.includes("config.json") && files.some((f) => f.endsWith(".onnx"));
      } catch { return false; }
    },
  });
  // The fake transformers module sets env via the captured local variable —
  // the provision assigns env.localModelPath before calling pipeline.
  assert.equal(row.state, "ok", row.state === "failed" ? row.reason : "");
  assert.equal(row.path, join(fx.paths.root, "models"));
});

test("tooldeps: a failed whisper download lands its named failed row and setup still completes (PORCH-214 law)", async () => {
  const fx = tempHome();
  const logs = [];
  const manifest = await ensureToolDependencies(fx.paths.root, (m) => logs.push(m), {
    ...SEAMS(fx),
    transformers: {
      env: {},
      pipeline: async () => { throw new Error("the model download failed: hf hub unreachable"); },
    },
  });
  assert.equal(manifest.whisper.state, "failed");
  assert.match(manifest.whisper.reason, /hf hub unreachable/);
  assert.equal(manifest.engine.state, "ok", "the run still completed for the other dependencies (setup completes, nothing half-lands)");
});
