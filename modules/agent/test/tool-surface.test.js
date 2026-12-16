// PORCH-200 (PORCH-I-013 pair 7): the owner Tools surface at the module
// level — the surface read renders every family with its gate of record,
// capability line, dependency state of record, and recent activity (reads
// compose the same pair-1 documents, never a parallel copy), and the
// provisioning trigger runs the hub's OWN runtime-setup provisioning for
// ONE dependency: live manifest flip with the audit row, the failed run
// landing failed-with-reason and never a provisioned claim, the per-hub
// single flight refusing a second call while one runs (the running run
// completes uncorrupted), and the no-seam hub refusing with the named
// unavailability state.

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadToolDependencyManifest, saveToolDependencyManifest } from "@porchlight/shared";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeAgentHub } from "./helpers/fixture.js";

test("owner tool surface: every family renders gate, capability line, dependency state, and recent activity from the same documents", async () => {
  const hub = makeAgentHub({
    admins: ["did:porch:admin"],
    toolDependencies: async () => [
      { toolKey: "reader", dependency: "engine", state: "missing", reason: "the headless browser engine is not provisioned yet", installedAt: null },
      { toolKey: "pdf", dependency: "engine", state: "missing", reason: "the headless browser engine is not provisioned yet", installedAt: null },
      { toolKey: "jobs", dependency: "scheduler", state: "provisioned", reason: null, installedAt: "2026-12-15T10:00:00.000Z" },
    ],
  });
  const mod = hub.mod;

  // A flip and an install land their audit rows; both shape recentActivity.
  await mod.toolGateService.set({ actorDid: "did:porch:admin", toolKey: "search", enabled: false });
  await mod.auditService.record({ type: "tool-dependency-install", actorIdentityRef: "did:porch:admin", detail: { dependency: "engine", state: "failed" }, outcome: "failed" });

  const surface = await mod.toolGateService.surface();
  assert.deepEqual(
    surface.families.map((f) => f.toolKey).sort(),
    ["code", "fetch", "image", "jobs", "pdf", "reader", "search", "social", "workspace"],
  );
  const reader = surface.families.find((f) => f.toolKey === "reader");
  assert.ok(reader.capabilityLine && reader.capabilityLine.length > 0, "the plain-language capability line rides the row");
  assert.equal(reader.enabled, true, "the gate is untouched by the dependency state");
  assert.equal(reader.runnable, false, "the gate never claims a tool that cannot run");
  assert.equal(reader.dependency.state, "missing");
  assert.equal(reader.dependency.dependency, "engine");
  assert.match(reader.dependency.reason, /engine is not provisioned/);
  const jobs = surface.families.find((f) => f.toolKey === "jobs");
  assert.equal(jobs.runnable, true, "a provisioned dependency keeps the family runnable");
  assert.equal(jobs.dependency.installedAt, "2026-12-15T10:00:00.000Z");
  assert.ok(surface.families.every((f) => typeof f.capabilityLine === "string"), "every family carries its capability line");

  // Recent activity: the LATEST row only (the owner's Dec 16, 2026
  // cleanup ruling — one line, the latest status, never a run-on chain),
  // and the actor resolves through the display-name seam, never a DID.
  const search = surface.families.find((f) => f.toolKey === "search");
  assert.equal(search.recentActivity.length, 1);
  assert.equal(search.recentActivity[0].type, "gate-flip");
  assert.equal(search.recentActivity[0].by, "Unknown member", "an unresolvable identity renders the fallback, never the DID");
  assert.equal(search.recentActivity[0].outcome, "recorded");
  const pdf = surface.families.find((f) => f.toolKey === "pdf");
  assert.deepEqual(pdf.recentActivity.map((r) => r.type), ["install"]);
  assert.equal(pdf.recentActivity[0].outcome, "failed");
  // The top-level flip history stays the flip rows of record.
  assert.deepEqual(surface.history.map((r) => (r.detail ?? {}).toolKey), ["search"]);
});

test("owner tool surface: recent-activity actors resolve to display names, and a null actor renders the hub", async () => {
  const hub = makeAgentHub({
    admins: ["did:porch:admin"],
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === "did:porch:admin" ? "Brian Noah" : null })),
  });
  const mod = hub.mod;
  // Two rows land before the read: the flip on search (newest of the two
  // audit writes, resolved to the display name) and an install on the
  // engine families. A boot/setup-attributed row (no actor DID) rides a
  // separate dependency: the jobs family carries it as "the hub", never a
  // DID or an invented member.
  await mod.toolGateService.set({ actorDid: "did:porch:admin", toolKey: "search", enabled: false });
  await mod.auditService.record({ type: "tool-dependency-install", actorIdentityRef: "did:porch:admin", detail: { dependency: "engine", state: "failed" }, outcome: "failed" });
  await mod.auditService.record({ type: "tool-dependency-install", actorIdentityRef: null, detail: { dependency: "scheduler", state: "ok" }, outcome: "succeeded" });
  const surface = await mod.toolGateService.surface();
  const search = surface.families.find((f) => f.toolKey === "search");
  assert.equal(search.recentActivity[0].by, "Brian Noah");
  // Boot/setup-attributed rows (no actor DID) render "the hub", never a
  // DID or an invented member.
  const jobs = surface.families.find((f) => f.toolKey === "jobs");
  assert.deepEqual(jobs.recentActivity.map((r) => r.type), ["install"]);
  assert.equal(jobs.recentActivity[0].by, "the hub");
  const pdf = surface.families.find((f) => f.toolKey === "pdf");
  assert.deepEqual(pdf.recentActivity.map((r) => r.type), ["install"]);
  assert.equal(pdf.recentActivity[0].by, "Brian Noah");
});

test("owner tool surface: the provision trigger runs the hub's provisioning for one dependency — live flip + audit row", async () => {
  const root = mkdtempSync(join(tmpdir(), "porch-tool-surface-"));
  let ensured = [];
  const hub = makeAgentHub({
    admins: ["did:porch:admin"],
    provisionToolDependency: async (dependency) => {
      ensured.push(dependency);
      saveToolDependencyManifest(root, {
        ...(loadToolDependencyManifest(root) ?? {}),
        [dependency]: { state: "ok", at: "2026-12-15T11:00:00.000Z" },
      });
      return { state: "ok", at: "2026-12-15T11:00:00.000Z" };
    },
  });
  const mod = hub.mod;
  const accepted = mod.toolProvisionService.run({ actorDid: "did:porch:admin", dependency: "engine" });
  assert.equal(accepted.dependency, "engine");
  assert.ok(accepted.startedAt, "the acceptance carries the started stamp");
  await mod.toolProvisionService.settling;
  assert.deepEqual(ensured, ["engine"], "exactly the named dependency was provisioned");

  // The run status of record settled with the outcome (the finishedAt
  // stamp is the service's own settle time — the manifest row carries the
  // provisioning seam's stamp).
  const status = mod.toolProvisionService.status();
  assert.equal(status.running, false);
  assert.equal(status.state, "ok");
  assert.equal(status.dependency, "engine");
  assert.ok(status.finishedAt, "the settle stamp rides the status");

  // The audit row of record: actor, dependency, outcome.
  const rows = (await mod.auditService.list({ limit: 50 })).rows;
  const installRows = rows.filter((r) => r.type === "tool-dependency-install");
  assert.equal(installRows.length, 1);
  assert.equal(installRows[0].actorIdentityRef, "did:porch:admin");
  assert.deepEqual(installRows[0].detail, { dependency: "engine", state: "ok" });
  assert.equal(installRows[0].outcome, "succeeded");

  // The manifest of record flipped live — the next surface read renders
  // the family enabled-with-no-reason (no restart anywhere).
  const read = await loadToolDependencyManifest(root);
  assert.equal(read.engine.state, "ok");
});

test("owner tool surface: a failed provisioning run lands the failed-with-reason state, never a provisioned claim", async () => {
  const root = mkdtempSync(join(tmpdir(), "porch-tool-surface-fail-"));
  const hub = makeAgentHub({
    admins: ["did:porch:admin"],
    toolDepsRoot: root,
    provisionToolDependency: async () => {
      saveToolDependencyManifest(root, {
        ...(loadToolDependencyManifest(root) ?? {}),
        engine: { state: "failed", reason: "the headless browser engine could not install: the download is unreachable" },
      });
      return { state: "failed", reason: "the headless browser engine could not install: the download is unreachable" };
    },
  });
  const mod = hub.mod;
  mod.toolProvisionService.run({ actorDid: "did:porch:admin", dependency: "engine" });
  await mod.toolProvisionService.settling;
  const manifest = await loadToolDependencyManifest(root);
  assert.equal(manifest.engine.state, "failed", "nothing half-lands: the failed state of record rides the manifest");
  assert.match(manifest.engine.reason, /could not install/);
  const rows = (await mod.auditService.list({ limit: 50 })).rows;
  const installRows = rows.filter((r) => r.type === "tool-dependency-install");
  assert.equal(installRows[0].outcome, "failed", "the failed attempt lands its audited row");
  assert.deepEqual(installRows[0].detail, { dependency: "engine", state: "failed" });
  const status = mod.toolProvisionService.status();
  assert.equal(status.state, "failed");
  assert.match(status.reason, /could not install/);
  assert.equal(status.running, false, "the affordance is free for retry");
  // ac-9: the failed run's own report names the failure — the manifest of
  // record read after the run carries the engine row still failed.
  assert.deepEqual(status.failedRows, [{ dependency: "engine", reason: "the headless browser engine could not install: the download is unreachable" }]);
});

test("PORCH-214 ac-9: the settled run record names the manifest's still-failed rows — no clean success against a failed row", async () => {
  const root = mkdtempSync(join(tmpdir(), "porch-tool-surface-ac9-"));
  // The live Dec 16 layout of record: a previous run left the transcription
  // stage's row failed (audio machinery, never a workspace parser).
  saveToolDependencyManifest(root, {
    whisper: { state: "failed", reason: "the runtime package's transcription stage could not resolve — the hub re-provisions it on its next boot" },
  });
  const hub = makeAgentHub({
    admins: ["did:porch:admin"],
    toolDepsRoot: root,
    provisionToolDependency: async (dependency) => {
      saveToolDependencyManifest(root, {
        ...(loadToolDependencyManifest(root) ?? {}),
        [dependency]: { state: "ok", at: "2026-12-16T17:00:00.000Z" },
      });
      return { state: "ok", at: "2026-12-16T17:00:00.000Z" };
    },
  });
  const mod = hub.mod;
  mod.toolProvisionService.run({ actorDid: "did:porch:admin", dependency: "parsers" });
  await mod.toolProvisionService.settling;
  let status = mod.toolProvisionService.status();
  assert.equal(status.state, "ok");
  assert.deepEqual(
    status.failedRows,
    [{ dependency: "whisper", reason: "the runtime package's transcription stage could not resolve — the hub re-provisions it on its next boot" }],
    "the run report names the standing failure with its cause — never a bare finished line",
  );
  // The repair lands (the boot ensure's or a rerun's work): the report
  // carries no failed rows and the success copy applies.
  saveToolDependencyManifest(root, {
    ...(loadToolDependencyManifest(root) ?? {}),
    whisper: { state: "ok", path: join(root, "models"), at: "2026-12-16T17:05:00.000Z" },
  });
  mod.toolProvisionService.run({ actorDid: "did:porch:admin", dependency: "scheduler" });
  await mod.toolProvisionService.settling;
  status = mod.toolProvisionService.status();
  assert.equal(status.state, "ok");
  assert.deepEqual(status.failedRows, [], "a converged manifest reports no failed rows");
});

test("owner tool surface: single flight — the second call refuses plainly while the running run completes uncorrupted", async () => {
  let runCount = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const hub = makeAgentHub({
    admins: ["did:porch:admin"],
    provisionToolDependency: async (_dependency) => {
      runCount += 1;
      await gate;
      return { state: "ok", at: "2026-12-15T12:00:00.000Z" };
    },
  });
  const mod = hub.mod;
  const first = mod.toolProvisionService.run({ actorDid: "did:porch:admin", dependency: "engine" });
  assert.equal(mod.toolProvisionService.status().running, true, "the run is in flight");
  assert.equal(mod.toolProvisionService.status().dependency, "engine");
  assert.throws(
    () => mod.toolProvisionService.run({ actorDid: "did:porch:admin", dependency: "parsers" }),
    (error) => {
      assert.equal(error.code, "E_PROVISION_IN_FLIGHT");
      assert.match(error.message, /already in progress \(engine\)/);
      return true;
    },
    "the second run refuses with plain language",
  );
  assert.equal(runCount, 1, "no second provisioning started");
  release();
  await mod.toolProvisionService.settling;
  assert.equal(runCount, 1, "the first run completed exactly once");
  assert.equal(mod.toolProvisionService.status().running, false);
  assert.equal(first.dependency, "engine");
  // The refusals did not disturb the running run's outcome.
  const status = mod.toolProvisionService.status();
  assert.equal(status.state, "ok");
});

test("owner tool surface: unknown dependencies and seam-less hubs refuse with the named states", async () => {
  const noSeamHub = makeAgentHub({ admins: ["did:porch:admin"] });
  assert.throws(
    () => noSeamHub.mod.toolProvisionService.run({ actorDid: "did:porch:admin", dependency: "engine" }),
    (error) => {
      assert.equal(error.code, "E_PROVISION_UNAVAILABLE");
      assert.match(error.message, /provisioning seam is not wired/);
      assert.doesNotMatch(error.message, /porchlight setup|re-run/, "no reason text ever instructs a terminal command (PORCH-214 ac-8)");
      assert.equal(noSeamHub.mod.toolProvisionService.status(), null, "a run never started — the status stays null");
      return true;
    },
  );
  const hub = makeAgentHub({
    admins: ["did:porch:admin"],
    provisionToolDependency: async () => ({ state: "ok" }),
  });
  assert.throws(
    () => hub.mod.toolProvisionService.run({ actorDid: "did:porch:admin", dependency: "home" }),
    (error) => {
      assert.equal(error.code, "E_TOOL_DEPENDENCY_UNKNOWN");
      assert.match(error.message, /Unknown tool dependency/);
      return true;
    },
    "a family key is not a dependency key — the trigger refuses",
  );
  // Nothing audited for refused starts.
  const rows = (await hub.mod.auditService.list({ limit: 50 })).rows;
  assert.equal(rows.filter((r) => r.type === "tool-dependency-install").length, 0);
});
