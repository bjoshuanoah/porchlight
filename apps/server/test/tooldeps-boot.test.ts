import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CONFIG,
  createMemoryStore,
  ensureToolDependencies,
  loadToolDependencyManifest,
  normalizeConfig,
  saveToolDependencyManifest,
  type ToolDependencyManifest,
} from "@porchlight/shared";
import { createServer } from "../src/router.js";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createBootTooldepsEnsure } from "../src/services/tooldeps-boot.service.js";

/**
 * PORCH-214: the boot-time tooldeps ensure — the hub boot's idempotent pass
 * over the tooldeps manifest with the SAME provisioning functions
 * `porchlight setup` runs. The upgraded-running-hub convergence (ac-6): the
 * ensure runs asynchronously, never blocking traffic; provisioned rows
 * no-op, missing or failed rows provision. Boot failures render named
 * states and never take the hub down (ac-7); attempt rows land system
 * attribution (null actorIdentityRef — the surface renders "the hub",
 * never a member name, never a DID); one ensure per boot; the wiring rides
 * the SAME createBootTooldepsEnsure the boot fires (the tooldepsEnsure
 * option is the contract-test seam, never a parallel path).
 */

type AuditRow = { type: string; actorIdentityRef: string | null; detail: Record<string, unknown>; outcome: string; at: string };

function auditRecorder(rows: AuditRow[]) {
  return {
    record(input: { type: string; actorIdentityRef?: string | null; detail?: object; outcome?: string }): Promise<unknown> {
      rows.push({
        type: input.type,
        actorIdentityRef: input.actorIdentityRef ?? null,
        detail: (input.detail ?? {}) as Record<string, unknown>,
        outcome: input.outcome ?? "recorded",
        at: "2026-12-15T00:00:00Z",
      });
      return Promise.resolve(true);
    },
  };
}

function fakeEnsure(flips: (manifest: ToolDependencyManifest) => ToolDependencyManifest) {
  const calls: Array<{ root: string; resolveFrom: string | null }> = [];
  const ensure: typeof ensureToolDependencies = async (root, _logger, seams) => {
    calls.push({ root, resolveFrom: seams?.resolveFrom ?? null });
    saveToolDependencyManifest(root, flips(loadToolDependencyManifest(root) ?? {}));
    return loadToolDependencyManifest(root) ?? {};
  };
  return { ensure, calls };
}

test("boot tooldeps ensure: missing/failed rows converge with system-attributed audit rows (ac-6)", async () => {
  const root = mkdtempSync(join(tmpdir(), "porchlight-boot-tooldeps-"));
  try {
    saveToolDependencyManifest(root, {
      engine: { state: "failed", reason: "the headless browser engine could not install (exit 1): download failed" },
    });
    const ensure = fakeEnsure((manifest) => ({
      ...manifest,
      engine: { state: "ok", path: "/engine/bin/chrome-headless-shell", at: "2026-12-15T00:00:00Z" },
    }));
    const auditRows: AuditRow[] = [];
    const run = createBootTooldepsEnsure({
      configDir: root,
      audit: auditRecorder(auditRows),
      ensure: ensure.ensure as typeof ensureToolDependencies,
      resolveFrom: "/server/closure/index.js",
      now: () => "2026-12-15T00:00:01Z",
    });
    const outcome = await run();
    assert.ok(outcome);
    assert.deepEqual(outcome.flipped, [{ dependency: "engine", from: "failed", to: "ok" }]);
    assert.deepEqual(outcome.failed, [], "the home converged — nothing reads non-provisioned after the ensure");
    assert.equal(ensure.calls.length, 1);
    assert.equal(ensure.calls[0].resolveFrom, "/server/closure/index.js", "resolution rides the hub's own install closure");
    // The attempt row: system attribution, never a DID.
    const installRows = auditRows.filter((row) => row.type === "tool-dependency-install");
    assert.equal(installRows.length, 1);
    assert.equal(installRows[0].actorIdentityRef, null, "boot-attempted rows carry system attribution (the surface renders 'the hub')");
    assert.deepEqual(installRows[0].detail, { dependency: "engine", state: "ok", trigger: "boot" });
    assert.equal(installRows[0].outcome, "succeeded");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("boot tooldeps ensure: a failed row keeps its named state and the attempt lands 'the hub' attribution (ac-7)", async () => {
  const root = mkdtempSync(join(tmpdir(), "porchlight-boot-tooldeps-fail-"));
  try {
    saveToolDependencyManifest(root, {
      engine: { state: "missing" },
    });
    const failReason = "the headless browser engine could not install (exit 1): download returned not-found";
    const ensure = fakeEnsure((manifest) => ({
      ...manifest,
      engine: { state: "failed", reason: failReason, at: "2026-12-15T00:00:00Z" },
    }));
    const auditRows: AuditRow[] = [];
    const run = createBootTooldepsEnsure({
      configDir: root,
      audit: auditRecorder(auditRows),
      ensure: ensure.ensure as typeof ensureToolDependencies,
      resolveFrom: null,
    });
    // The ensure never rejects the boot — the failure rides the named state.
    const outcome = await run();
    assert.ok(outcome);
    assert.deepEqual(outcome.failed, [{ dependency: "engine", state: "failed", reason: failReason }]);
    assert.deepEqual(outcome.flipped, [{ dependency: "engine", from: "missing", to: "failed" }]);
    const installRows = auditRows.filter((row) => row.type === "tool-dependency-install");
    assert.equal(installRows.length, 1);
    assert.equal(installRows[0].actorIdentityRef, null);
    assert.deepEqual(installRows[0].detail, { dependency: "engine", state: "failed", trigger: "boot" });
    assert.equal(installRows[0].outcome, "failed");
    // Nothing half-lands: the manifest of record — the Tools surface's
    // dependency state — reads the named failure, never a provisioned claim.
    assert.equal(loadToolDependencyManifest(root)?.engine.state, "failed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("boot tooldeps ensure: provisioned rows no-op — no work, no audit noise; one ensure per boot (ac-6)", async () => {
  const root = mkdtempSync(join(tmpdir(), "porchlight-boot-tooldeps-noop-"));
  try {
    saveToolDependencyManifest(root, {
      engine: { state: "ok", path: "/engine/bin/chrome-headless-shell" },
      parsers: { state: "ok" },
      scheduler: { state: "ok" },
    });
    let ran = 0;
    const ensure: typeof ensureToolDependencies = async (root_) => {
      ran += 1;
      return loadToolDependencyManifest(root_) ?? {};
    };
    const auditRows: AuditRow[] = [];
    const run = createBootTooldepsEnsure({
      configDir: root,
      audit: auditRecorder(auditRows),
      ensure,
      resolveFrom: null,
    });
    const outcome = await run();
    assert.ok(outcome);
    assert.deepEqual(outcome.flipped, [], "a provisioned home converges with zero flips");
    assert.deepEqual(outcome.failed, []);
    assert.deepEqual(auditRows, [], "a no-op boot ensure is not an install event — no audit rows");
    assert.equal(await run(), null, "one ensure per boot — the second start is a no-op");
    assert.equal(ran, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("wiring: the assembled hub exposes the boot ensure starter over the SAME service (the boot fires it)", async () => {
  const db = createMemoryStore();
  const config = normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
  const configDir = mkdtempSync(join(tmpdir(), "porchlight-boot-tooldeps-wire-"));
  try {
    const bootstrap = new BootstrapService(db, config, configDir);
    let ran = 0;
    const ensure: typeof ensureToolDependencies = async (root_) => {
      ran += 1;
      saveToolDependencyManifest(root_, {
        ...loadToolDependencyManifest(root_),
        engine: { state: "ok", path: "/engine/bin/chrome-headless-shell" },
        parsers: { state: "ok" },
        scheduler: { state: "ok" },
      });
      return loadToolDependencyManifest(root_) ?? {};
    };
    const app = createServer({ store: db, readiness: { mongo: async () => "ok", redis: async () => "ok" }, config, bootstrap, tooldepsEnsure: ensure });
    assert.ok(app.bootTooldepsEnsure, "the boot ensure starter rides the app seam beside the provision trigger");
    const outcome = await app.bootTooldepsEnsure?.();
    assert.ok(outcome);
    assert.equal(ran, 1, "the starter drives the SAME entrance the boot fires");
    assert.deepEqual(
      outcome.flipped,
      [
        { dependency: "engine", from: null, to: "ok" },
        { dependency: "parsers", from: null, to: "ok" },
        { dependency: "scheduler", from: null, to: "ok" },
      ],
      "a fresh home converges from the manifest's absence — every row of record lands provisioned",
    );
    // Audit rows land the agent audit family of record with system attribution.
    const auditRows = (await db.collection("agent_audit").find({})) as AuditRow[];
    const installRows = auditRows.filter((row) => row.type === "tool-dependency-install");
    assert.equal(installRows.length, 3, "each converged dependency lands its attempt row");
    assert.ok(installRows.every((row) => row.actorIdentityRef === null), "boot-attempted rows carry system attribution, never a DID");
    assert.ok(installRows.every((row) => row.outcome === "succeeded"));
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});
