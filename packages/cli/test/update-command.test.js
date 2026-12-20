// `porchlight update` (PORCH-040): the CLI drives the hub's ONE shared
// update service over HTTP — the same path the owner console uses. Already-
// latest is a version statement only; a failed apply reports plain language
// and changes nothing; a successful apply waits for the restarted hub and
// reports clean completion. All hub behavior is injected; no network, no
// real hub process.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveConfig, DEFAULT_CONFIG } from "@porchlight/shared";

async function tempHome(t) {
  const dir = await mkdtemp(join(tmpdir(), "porchlight-update-"));
  t.after(() => void rm(dir, { recursive: true, force: true }));
  saveConfig(dir, DEFAULT_CONFIG);
  return dir;
}

function harness({ statusBody, applyBody, applyStatus = 200, statusError = null, healthy = true } = {}) {
  const calls = { status: 0, apply: 0, wait: 0, lines: [] };
  return {
    calls,
    impl: {
      write: (line) => calls.lines.push(line),
      fetchStatus: async () => {
        calls.status += 1;
        if (statusError) throw statusError;
        return { status: 200, body: statusBody };
      },
      fetchApply: async () => {
        calls.apply += 1;
        return { status: applyStatus, body: applyBody };
      },
      waitForHub: async () => {
        calls.wait += 1;
        return healthy;
      },
    },
  };
}

test("ac-2: an already-latest hub is a version statement — no apply, no restart, no side effects", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: { release: { current: "1.2.3", latest: "1.2.3", updateAvailable: false } },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  assert.equal(h.calls.apply, 0);
  assert.equal(h.calls.wait, 0);
  assert.deepEqual(
    h.calls.lines,
    ["porchlight v1.2.3 is the latest release — nothing to do.\n"],
  );
  assert.equal(process.exitCode ?? 0, 0);
});

test("ac-2: a newer release is applied through the shared path and completion is reported after the hub returns", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: { release: { current: "1.2.3", latest: "2.0.0", updateAvailable: true } },
    applyBody: { status: "applied", release: { from: "1.2.3", to: "2.0.0" } },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  assert.equal(h.calls.apply, 1);
  assert.equal(h.calls.wait, 1);
  assert.deepEqual(h.calls.lines, [
    "running release: v1.2.3 (the hub's processes)\n",
    "latest release:  v2.0.0 (npm registry)\n",
    "applying the update through the hub's update service...\n",
    "update applied — the installed disk reads v2.0.0; the hub is restarting (v1.2.3 → v2.0.0)...\n",
    "porchlight updated: v1.2.3 → v2.0.0 — the hub serves v2.0.0 again at http://127.0.0.1:8710\n",
  ]);
  assert.equal(process.exitCode ?? 0, 0);
});

test("porch-111 ac-3: the CLI prints the pending release's notes before any apply — terminal-formatted from the shared chain", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const notesText = ["## What v2.0.0 changes", "", "- **Formatted release notes** — [markdown](https://example.com) and `code`.", "- second bullet"].join("\n");
  const h = harness({
    statusBody: {
      release: {
        current: "1.2.3",
        latest: "2.0.0",
        updateAvailable: true,
        notes: { source: "github-release", text: notesText },
      },
    },
    applyBody: { status: "applied", release: { from: "1.2.3", to: "2.0.0" } },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  // The notes print BEFORE the apply call, terminal-formatted from their
  // markdown (headings bold, bullets marked, bold/link/code de-glyphed; no
  // ANSI on the captured non-TTY stdout) — never a summary, never glyph soup.
  assert.deepEqual(h.calls.lines, [
    `release notes for v2.0.0 (from the GitHub release):\n`,
    "\n",
    `What v2.0.0 changes\n\n• Formatted release notes — markdown (https://example.com) and code.\n• second bullet\n\n`,
    "running release: v1.2.3 (the hub's processes)\n",
    "latest release:  v2.0.0 (npm registry)\n",
    "applying the update through the hub's update service...\n",
    "update applied — the installed disk reads v2.0.0; the hub is restarting (v1.2.3 → v2.0.0)...\n",
    "porchlight updated: v1.2.3 → v2.0.0 — the hub serves v2.0.0 again at http://127.0.0.1:8710\n",
  ]);
  assert.equal(h.calls.apply, 1);
  assert.equal(process.exitCode ?? 0, 0);
});

test("porch-077 ac-3: an unavailable notes chain prints the named-unavailable line and still applies cleanly", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const unavailableLine =
    "Release notes for v2.0.0 are unavailable — the GitHub release body and the published package's CHANGELOG section both could not be read. Notes are always the release's own published content and are never generated.";
  const h = harness({
    statusBody: {
      release: {
        current: "1.2.3",
        latest: "2.0.0",
        updateAvailable: true,
        notes: { source: "unavailable", text: unavailableLine },
      },
    },
    applyBody: { status: "applied", release: { from: "1.2.3", to: "2.0.0" } },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  const joined = h.calls.lines.join("");
  assert.match(joined, new RegExp(unavailableLine.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  // Notes never gate the apply: unavailable notes, applied anyway.
  assert.equal(h.calls.apply, 1);
  assert.match(joined, /porchlight updated: v1\.2\.3 → v2\.0\.0/);
  assert.equal(process.exitCode ?? 0, 0);
});

test("ac-2: the CLI reports the running version and an unreachable registry in plain language", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: { release: { current: "1.2.3", latest: null, note: "the npm registry could not be reached, so the latest release is unknown (ETIMEDOUT). Nothing was fetched, installed, or changed." } },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  assert.equal(h.calls.apply, 0);
  assert.match(h.calls.lines.join(""), /running release: v1\.2\.3/);
  assert.match(h.calls.lines.join(""), /npm registry could not be reached/);
  assert.equal(process.exitCode, 1);
});

test("ac-3: a failed apply reports the hub's plain-language state — nothing is restarted", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: { release: { current: "1.2.3", latest: "2.0.0", updateAvailable: true } },
    applyBody: {
      status: "failed",
      error: "the update to v2.0.0 could not be installed (npm EACCES). npm leaves the previous release in place on a failed install — the installed tree reads v1.2.3 — the hub was NOT restarted and keeps serving v1.2.3.",
      release: { current: "1.2.3" },
      installed: "1.2.3",
    },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  assert.equal(h.calls.wait, 0);
  assert.match(h.calls.lines.join(""), /could not be installed \(npm EACCES\)/);
  assert.match(h.calls.lines.join(""), /the hub was NOT restarted and keeps serving v1\.2\.3/);
  assert.equal(process.exitCode, 1);
});

test("ac-3: a hub that does not come back healthy after the restart is named, with the status command as the next step", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: { release: { current: "1.2.3", latest: "2.0.0", updateAvailable: true } },
    applyBody: { status: "applied", release: { from: "1.2.3", to: "2.0.0" } },
    healthy: false,
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, { ...h.impl, waitMs: 5 }));
  assert.match(h.calls.lines.join(""), /has not come back healthy within/);
  assert.match(h.calls.lines.join(""), /porchlight status/);
  assert.equal(process.exitCode, 1);
});

test("ac-4: an unreachable hub is refused — the command changes nothing", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({ statusError: new Error("hub unreachable for /api/social/console/update") });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  assert.equal(h.calls.apply, 0);
  assert.match(h.calls.lines.join(""), /hub is unreachable/);
  assert.match(h.calls.lines.join(""), /nothing was checked or changed/);
  assert.equal(process.exitCode, 1);
});

test("the command refuses without any credential and points at the console", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  // No ops-token file in the temp home; the hub answer is perimeter-gated.
  const h = harness({ statusBody: { code: "E_SESSION_REQUIRED" }, applyStatus: 401 });
  // Simulate the hub's 401: fetchStatus returns the non-JSON-free JSON body with status.
  h.impl.fetchStatus = async () => ({ status: 401, body: { code: "E_SESSION_REQUIRED" } });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  assert.equal(h.calls.apply, 0);
  assert.match(h.calls.lines.join(""), /the hub refused this command/);
  assert.match(h.calls.lines.join(""), /owner console instead/);
  assert.equal(process.exitCode, 1);
});

// PORCH-296 (ac-1/ac-3: the prod divergence and the 1.0.1 second face as the
// regressions of record, plus the migration outcome and the divergence read).
test("porch-296: a completed exit-0 update states its true reach — disk converged, hub rotated, migration outcome", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: { release: { current: "1.2.3", latest: "2.0.0", updateAvailable: true } },
    applyBody: { status: "applied", release: { from: "1.2.3", to: "2.0.0" }, migration: 2 },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  const joined = h.calls.lines.join("");
  // The old shape (silent converge, unreadable display) fails these: exit 0
  // must state the disk's converged version, the hub's rotation, and the
  // migration's outcome — readable without npm logs or process internals.
  assert.match(joined, /update applied — the installed disk reads v2\.0\.0/);
  assert.match(joined, /data migration: complete \(2 step\(s\) applied\)/);
  assert.match(joined, /the hub serves v2\.0\.0 again/);
  assert.equal(process.exitCode ?? 0, 0);
});

test("porch-296: an exit-1 apply at the data-migration step names both facts — the disk converged, the hub was not touched", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: { release: { current: "0.5.3", latest: "1.0.1", updateAvailable: true } },
    applyBody: {
      status: "failed",
      error:
        "the update to v1.0.1 installed — the disk converged to v1.0.1 — but its data migration could not complete " +
        "(the canvas render crashed). The hub's running processes were NOT touched: the hub keeps serving v0.5.3. " +
        "The completed steps are recorded once-only in the hub's migration ledger, and the set resumes exactly at " +
        "the incomplete step on the next boot.",
      release: { current: "0.5.3" },
      installed: "1.0.1",
    },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  const joined = h.calls.lines.join("");
  assert.match(joined, /the disk converged to v1\.0\.1/);
  assert.match(joined, /running processes were NOT touched/);
  assert.match(joined, /data migration could not complete/);
  assert.match(joined, /keeps serving v0\.5\.3/);
  assert.equal(h.calls.wait, 0);
  assert.equal(process.exitCode, 1);
});

test("porch-296: the CLI names the running-versus-installed divergence before the apply rides the hub", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: {
      release: { current: "0.5.3", latest: "1.0.1", updateAvailable: true, installed: "1.0.1", diverged: true },
    },
    applyBody: { status: "applied", release: { from: "0.5.3", to: "1.0.1" } },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  const joined = h.calls.lines.join("");
  assert.match(joined, /running release: v0\.5\.3 \(the hub's processes\)/);
  assert.match(joined, /installed on disk: v1\.0\.1/);
  assert.match(joined, /ahead of the running hub/);
  assert.equal(h.calls.apply, 1);
  assert.equal(process.exitCode ?? 0, 0);
});

test("porch-296: an already-latest hub still names the divergence — the plain-npm surface is never a silent state", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: {
      release: { current: "0.5.3", latest: "1.0.1", updateAvailable: true, installed: "1.0.1", diverged: true },
    },
  });
  // Force the already-latest arm: the registry reports 1.0.1, the RUNNING
  // process is new-er — the divergence line alone carries the plain-npm fact.
  h.impl.fetchStatus = async () => ({
    status: 200,
    body: { release: { current: "2.0.0", latest: "2.0.0", updateAvailable: false, installed: "1.9.0", diverged: true } },
  });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  const joined = h.calls.lines.join("");
  assert.match(joined, /hub's running processes serve v2\.0\.0/);
  assert.match(joined, /the installed tree on disk reads v1\.9\.0/);
  assert.equal(h.calls.apply, 0);
  assert.equal(process.exitCode ?? 0, 0);
});

test("porch-296: the CLI verifies the hub came back serving the TARGET version — a mismatch is named, not claimed", async (t) => {
  t.after(() => { process.exitCode = undefined; });
  const dir = await tempHome(t);
  const h = harness({
    statusBody: { release: { current: "1.2.3", latest: "2.0.0", updateAvailable: true } },
    applyBody: { status: "applied", release: { from: "1.2.3", to: "2.0.0" } },
  });
  h.impl.waitForHub = async () => ({ served: "1.2.3" });
  await import("../src/update.mjs").then(({ run }) => run({ home: dir }, h.impl));
  const joined = h.calls.lines.join("");
  assert.match(joined, /came back healthy serving v1\.2\.3, not the target v2\.0\.0/);
  assert.match(joined, /restart the hub to converge it/);
  assert.equal(process.exitCode, 1);
});