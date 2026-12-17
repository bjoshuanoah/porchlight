import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createMemoryStore, DEFAULT_CONFIG, normalizeConfig } from "@porchlight/shared";

import { createServer } from "../src/router.js";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createBootProjectWorkspaceSeed, type BootProjectWorkspaceSeedOutcome } from "../src/services/projects-seed-boot.service.js";

/**
 * PORCH-247: the boot-time project workspace-directory seeding pass — the
 * retroactive idempotent pass over the member_projects records through the
 * SAME jailed ensureDir seam creation rides. The boot-ensure shape of
 * record (the tooldeps ensure PORCH-214): one pass per boot (a second
 * start returns null), fire-and-forget safe (a failure never rejects —
 * the next boot retries), never blocking boot or traffic readiness.
 */

function summariesLog() {
  const calls: Array<{ seeded: string[]; present: string[] }> = [];
  return {
    calls,
    seed: async (summary: BootProjectWorkspaceSeedOutcome): Promise<BootProjectWorkspaceSeedOutcome> => {
      calls.push(summary);
      return summary;
    },
  };
}

test("boot project seeding pass: runs once, returns the real summary, a second start returns null", async () => {
  const { calls, seed } = summariesLog();
  const logs: string[] = [];
  const run = createBootProjectWorkspaceSeed({
    seed: async () => seed({ seeded: ["memberproject_1"], present: ["memberproject_2"] }),
    log: (line) => logs.push(line),
    now: () => "2026-12-17T00:00:00Z",
  });
  const outcome = await run();
  assert.ok(outcome);
  assert.deepEqual(outcome, { seeded: ["memberproject_1"], present: ["memberproject_2"] }, "the pass returns the seeding summary of record");
  assert.equal(calls.length, 1, "the seeding entrance ran exactly once");
  assert.ok(logs.some((line) => line.includes("seeded 1, already present 1")), "the settle logs the honest counts");
  const second = await run();
  assert.equal(second, null, "one pass per boot — a second start returns null");
  assert.equal(calls.length, 1, "the second start never re-runs the seeding entrance");
});

test("boot project seeding pass: a seeding failure never rejects the boot — the honest skip the next boot retries", async () => {
  const logs: string[] = [];
  const run = createBootProjectWorkspaceSeed({
    seed: async () => {
      throw new Error("the projects store refused the pass");
    },
    log: (line) => logs.push(line),
    now: () => "2026-12-17T00:00:00Z",
  });
  const outcome = await run();
  assert.ok(outcome);
  assert.deepEqual(outcome, { seeded: [], present: [] }, "the failed pass claims nothing seeded");
  assert.ok(logs.some((line) => line.includes("the projects store refused the pass")), "the failure is logged with its cause, never silent");
  assert.ok(logs.some((line) => line.includes("never errors the boot")), "the log names the pass's own never-rejects law");
});

test("boot project seeding pass: no projects surface wired claims nothing and stays fire-and-forget safe", async () => {
  const logs: string[] = [];
  const run = createBootProjectWorkspaceSeed({ log: (line) => logs.push(line), now: () => "2026-12-17T00:00:00Z" });
  const outcome = await run();
  assert.deepEqual(outcome, { seeded: [], present: [] }, "no surface wired claims no seeding");
});

test("boot project seeding pass: the hub wiring rides the app seam (the boot fires the ONE starter after the stores are reachable)", async () => {
  // The wiring shape of record: a hub built through createServer exposes
  // the starter on the app seam beside the tooldeps ensure (the boot's
  // single machinery — never a parallel injection path).
  const config = normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
  const db = createMemoryStore();
  const root = mkdtempSync(join(tmpdir(), "porchlight-boot-seed-"));
  try {
    const bootstrap = new BootstrapService(db, config, root);
    const app = createServer({
      store: createMemoryStore(),
      readiness: { mongo: async () => true, redis: async () => true },
      config,
      bootstrap,
    } as never);
    assert.equal(typeof app.bootProjectWorkspaceSeed, "function", "the starter rides the app seam");
    assert.equal(typeof app.bootTooldepsEnsure, "function", "it rides beside the tooldeps ensure — one boot machinery family");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
