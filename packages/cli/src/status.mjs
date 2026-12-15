// `porchlight status` — local-only diagnostics: supervisor and child
// processes, tunnel reachability note, runtime config summary, and the
// resumable-bootstrap ledger state (fetched over HTTP from the hub).
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { supervisorRunningState, readChildStateByPaths, hubFallbackState, serverEntryPath } from "./supervisor.mjs";
import { toolDependencyStatus } from "@porchlight/shared";
import { home, readJson } from "./state.mjs";
import { loadHomeConfig, hubJson } from "./httpx.mjs";

const require = createRequire(import.meta.url);
const { version: installedVersion } = require("../package.json");

/**
 * Dev-checkout awareness (Nov 2026): a dev-mode hub serves WHATEVER branch
 * the checkout carries, and several sessions share one checkout — the
 * stale-pages confusion class (PORCH-164, Brian, Nov 2026: main-merged work
 * invisible because the tree sat on a branch). When the serving server entry
 * resolves inside a git worktree, status names the checkout: branch, commit,
 * and dirty-file count, so any operator sees which tree the hub is building.
 */
function devCheckoutState(serverEntry) {
  try {
    let dir = dirname(join(serverEntry, ".."));
    if (!dir) return null;
    dir = require("node:fs").realpathSync(dir);
    let current = dir;
    for (;;) {
      if (require("node:fs").existsSync(join(current, ".git"))) {
        const head = require("node:fs").readFileSync(join(current, ".git", "HEAD"), "utf8").trim();
        const ref = head.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : head.slice(0, 12);
        let short = "";
        let dirty = null;
        try {
          short = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: current }).toString().trim();
        } catch { /* no git binary: the branch name still says which tree */ }
        try {
          dirty = execFileSync("git", ["status", "--porcelain"], { cwd: current }).toString().split("\n").filter((line) => line.trim() && !line.includes(".tmp")).length;
        } catch { /* no git binary or unreadable tree */ }
        return { repo: current, ref, short, dirty };
      }
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  } catch {
    return null;
  }
}

export async function run(args = {}) {
  const paths = home({ PORCHLIGHT_HOME: args.home ?? process.env.PORCHLIGHT_HOME });
  const supervisor = supervisorRunningState(paths);
  process.stdout.write(`home:        ${paths.root}\n`);
  process.stdout.write(`supervisor:  ${supervisor ? `running (pid ${supervisor.pid})` : "not running"}\n`);
  const checkout = devCheckoutState(serverEntryPath());
  if (checkout) {
    const dirtyNote = checkout.dirty == null ? "" : checkout.dirty === 0
      ? " (clean)"
      : ` (${checkout.dirty} uncommitted change${checkout.dirty === 1 ? "" : "s"})`;
    process.stdout.write(
      `checkout:    branch ${checkout.ref}${checkout.short ? ` @ ${checkout.short}` : ""}${dirtyNote}\n` +
        `             the hub serves THIS working tree — changes on other branches (e.g. main) do not appear until checked out\n`,
    );
  }
  if (supervisor?.version && supervisor.version !== installedVersion) {
    // Release mixing diagnostic (PORCH-016 ac-5): the running release and
    // the installed release differ — the npm update is on disk but the
    // restart that applies it has not happened yet. Never silent.
    process.stdout.write(
      `release:     UPDATE PENDING — running v${supervisor.version}, installed v${installedVersion} ` +
        "(complete it: porchlight stop, then porchlight start)\n",
    );
  } else if (supervisor?.version) {
    process.stdout.write(`release:     v${supervisor.version} (running = installed)\n`);
  } else {
    process.stdout.write(`release:     installed v${installedVersion}\n`);
  }
  const fallback = hubFallbackState(paths);
  if (fallback) {
    process.stdout.write(
      `hub fallback: ${fallback.state} — ${fallback.child} failed ${fallback.failedAttempts} ` +
        "consecutive starts without readiness (process group stopped)\n",
    );
    process.stdout.write(`  diagnosis:  ${fallback.lastError}\n`);
    process.stdout.write(`  hub log:    ${fallback.log}\n`);
    process.stdout.write(
      "  recovery:   reinstall the previous release (npm install -g porchlight@<previous>), " +
        "then `porchlight stop` and `porchlight start`\n",
    );
  }

  for (const name of ["mongo", "redis", "hub", "tunnel"]) {
    const child = readChildStateByPaths(paths, name);
    if (!child) {
      process.stdout.write(`${name}:\n  (no journaled state — never started since last clear)\n`);
      continue;
    }
    process.stdout.write(
      `${name}: pid=${child.pid ?? "—"} restarts=${child.restarts ?? 0}` +
        `${child.lastExitCode != null ? ` lastExit=${child.lastExitCode}` : ""}` +
        `${child.lastError ? ` lastError="${child.lastError}"` : ""}\n`,
    );
  }

  // PORCH-189: the tools' dependencies and their states (the tooldeps
  // manifest runtime setup landed; absent = setup has not provisioned yet).
  const toolDeps = toolDependencyStatus(paths.root);
  if (toolDeps) {
    for (const dep of toolDeps) {
      process.stdout.write(
        `tools:       ${dep.name}=${dep.state}` + (dep.reason ? ` (${dep.reason})` : "") + "\n",
      );
    }
  } else {
    process.stdout.write("tools:       (no tooldeps manifest — run `porchlight setup` to provision)\n");
  }

  const tunnel = readJson(join(paths.state, "tunnel.json"));
  const identity = readJson(join(paths.root, "tunnel", "identity.json"));
  if (identity?.mode) {
    process.stdout.write(
      `tunnel:      ${tunnel?.url ?? "not established"} (named ${identity.tunnelId ?? "—"}, ` +
        `host ${identity.hostname ?? "not recorded"}, mode ${identity.mode} — re-bound on every start)\n`,
    );
  } else {
    process.stdout.write(
      `tunnel:      ${tunnel?.url ?? "not established"} (ephemeral quick tunnel — URL churns per boot; ` +
        "bind: `cloudflared tunnel login` once, then `porchlight tunnel mint --hostname <your-host>`)\n",
    );
  }

  try {
    const { config } = loadHomeConfig(args);
    process.stdout.write(
      `mode:        ${config.mode.deploymentMode} (identity=${config.mode.identityServingEnabled} social=${config.mode.socialServingEnabled})\n`,
    );
    process.stdout.write(`quota:       ${JSON.stringify(config.quota)}\n`);
    const state = (await hubJson(config, "/api/bootstrap/state")).body;
    process.stdout.write(
      `bootstrap:   ${Object.entries(state.steps).map(([step, record]) => `${step}=${record.status}`).join(" ")}\n`,
    );
    if (state.lastError) process.stdout.write(`last error:  ${state.lastError}\n`);
  } catch (error) {
    process.stdout.write(`bootstrap:   (unavailable — ${error.message})\n`);
  }
}