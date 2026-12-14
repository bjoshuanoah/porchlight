// tooldeps.mjs — runtime-setup provisioning of the tools' dependencies
// (PORCH-189, PORCH-I-013 pair 1, the green-field law).
//
// The hub never ships sidecars and nothing pre-deploys: the same
// first-run provisioning that stands up Mongo and Redis installs the tool
// dependencies of record and records each one's state in
// <home>/state/tooldeps.json — the manifest the hub's owner tool-gate
// surface reads (a missing or failed dependency renders its tool family
// disabled with the plain reason; the owner gate never claims a tool that
// cannot run). A failing install refuses setup completion with the
// explicit state — provisioning is the product's own job and it never
// half-lands.
//
// The dependencies of record:
//   engine     — the headless browser engine (the page reader's render
//                path and the rich PDF render path ride the SAME engine),
//                provisioned from the @porchlight/agent-runtime install
//                closure's playwright-core; no sidecar process: the
//                engine runs in-process, on demand, hub-parented.
//   parsers    — the runtime package's parse seam (text/CSV ride Node's
//                own stdlib: zero extra packages, always present).
//   scheduler  — the recurring-jobs scheduler: in-process machinery, no
//                binary, never a sidecar.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  homePaths,
  loadToolDependencyManifest,
  saveToolDependencyManifest,
} from "@porchlight/shared";

const ENGINE_BROWSERS_DIRNAME = "playwright";
const ENGINE_MARKER = "chrome-headless-shell";

/** The workspace parse seam's parser packages of record (PORCH-190; npm-only, no sidecars). */
const PARSER_PACKAGES = ["xlsx/package.json", "pdf-parse/package.json"];

function runtimeResolveFrom(serverEntry) {
  const require = createRequire(serverEntry);
  return require.resolve("@porchlight/agent-runtime");
}

function playwrightCoreRequire(serverEntry) {
  const runtimeDir = runtimeResolveFrom(serverEntry);
  const require = createRequire(runtimeDir);
  return require.resolve("playwright-core/package.json");
}

/** Recursively find the engine's executable under the browsers directory. */
function findEngineExecutable(dir) {
  let found = null;
  const visit = (path, depth) => {
    if (found || depth > 8) return;
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) visit(full, depth + 1);
      else if (name.startsWith(ENGINE_MARKER)) found = full;
    }
  };
  visit(dir, 0);
  return found;
}

/**
 * One dependency's ensure step. Injected `deps` let tests fake the binary
 * installation and the npm closure without network or toolchain.
 */
export function ensureToolDependencies(paths, logger, deps = {}) {
  const run = deps.spawnSync ?? spawnSync;
  const resolveServerEntry = deps.serverEntryPath ?? null;
  const resolveRuntime = deps.resolveRuntime ?? runtimeResolveFrom;
  const resolveCore = deps.resolveCore ?? playwrightCoreRequire;
  // PORCH-190: the parser packages of record resolve from the runtime
  // package's install closure (the npm-only install law); tests fake the
  // closure the same way they fake the engine's.
  const resolveParser = deps.resolveParser ?? ((serverEntry, parserPackage) => createRequire(resolveRuntime(serverEntry)).resolve(parserPackage));
  const log = (message) => logger(paths, `tooldeps: ${message}`);
  const manifest = loadToolDependencyManifest(paths.root) ?? {};
  const now = new Date().toISOString();
  const record = (key, row) => {
    manifest[key] = { ...row, at: now };
  };

  const serverEntry = resolveServerEntry?.() ?? null;
  if (!serverEntry || !existsSync(serverEntry)) {
    // The hub's runtime must exist before the tool dependencies can
    // resolve from its install closure; `porchlight setup` runs after the
    // npm install step has laid it down (start re-runs the ensures and
    // refuses exactly the same way).
    saveToolDependencyManifest(paths.root, {
      ...manifest,
      engine: { state: "failed", reason: "the hub runtime's install closure is not present yet — re-run `porchlight setup` after the hub lands" },
      parsers: { state: "failed", reason: "the runtime package's parse seam could not resolve — re-run `porchlight setup`" },
      scheduler: { state: "ok" },
    });
    throw new Error("tool dependency provisioning refused: the hub runtime is not installed yet — run `porchlight setup` again after the hub's npm install lands");
  }

  // scheduler — in-process machinery (never a sidecar, nothing to install).
  log("scheduler: in-process, present");
  record("scheduler", { state: "ok" });

  // parsers — the runtime package's parse seam (text/CSV ride Node stdlib;
  // the spreadsheet + PDF parsers ride the runtime's npm dependencies —
  // PORCH-190: a parser missing from the install closure renders its
  // families' disabled states with the plain reason, never a stale claim).
  const runtimeModule = resolveRuntime(serverEntry);
  const parserFailures = [];
  try {
    for (const parserPackage of PARSER_PACKAGES) {
      let resolved = null;
      try {
        resolved = resolveParser(serverEntry, parserPackage);
      } catch {
        parserFailures.push(parserPackage);
      }
      if (resolved && !existsSync(resolved)) parserFailures.push(parserPackage);
    }
    if (parserFailures.length) {
      log(`parsers: ${parserFailures.join(", ")} missing from the runtime install closure`);
      record("parsers", {
        state: "missing",
        reason: `the workspace's parser package(s) of record are missing from the hub's install closure — re-run \`porchlight setup\`.`,
        path: runtimeModule,
      });
    } else {
      log(`parsers: runtime parse seam present at ${runtimeModule}`);
      record("parsers", { state: "ok", path: runtimeModule });
    }
  } catch (cause) {
    record("parsers", { state: "missing", reason: `the runtime package's parse seam could not resolve: ${cause?.message ?? "unknown failure"}`, path: null });
  }

  // engine — the headless browser engine from the runtime's playwright-core.
  const browsersDir = join(paths.bin, ENGINE_BROWSERS_DIRNAME);
  try {
    const corePkg = resolveCore(serverEntry);
    if (!existsSync(corePkg)) {
      throw new Error("the runtime package's playwright-core is not present in the install closure");
    }
    let enginePath = null;
    if (existsSync(browsersDir)) {
      enginePath = findEngineExecutable(browsersDir);
    }
    if (!enginePath) {
      log("engine: downloading the headless browser engine (one-time install)");
      const result = run(process.execPath, [corePkg.replace(/[\\/]package\.json$/, "") + "/cli.js", "install", "chrome-headless-shell"], {
        env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersDir },
        encoding: "utf8",
      });
      if (result.status !== 0) {
        throw new Error(`the headless browser engine could not install (exit ${result.status}): ${String(result.stderr ?? "").slice(0, 400)}`);
      }
      enginePath = findEngineExecutable(browsersDir);
    }
    if (!enginePath) {
      throw new Error("the engine download reported success but no engine binary is on disk — setup refuses the half-landed state");
    }
    log(`engine ready: ${enginePath}`);
    record("engine", { state: "ok", path: enginePath });
  } catch (cause) {
    record("engine", { state: "failed", reason: cause?.message ?? "unknown engine install failure" });
    saveToolDependencyManifest(paths.root, manifest);
    // The setup law: a dependency install failure blocks completion with
    // the explicit state — provisioning never half-lands.
    throw new Error(`tool dependency provisioning failed (engine): ${cause?.message ?? "unknown failure"}`);
  }

  saveToolDependencyManifest(paths.root, manifest);
  log("tool dependencies ready — states recorded in the tooldeps manifest");
  return manifest;
}

/** The manifest state rows for `porchlight status`. */
export function toolDependencyStatus(paths) {
  const manifest = loadToolDependencyManifest(paths.root ?? homePaths(process.env).root);
  if (!manifest) return null;
  return Object.entries(manifest).map(([name, row]) => ({ name, ...row }));
}
