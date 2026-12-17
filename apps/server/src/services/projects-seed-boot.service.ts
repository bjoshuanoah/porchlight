/**
 * PORCH-247: the boot-time project workspace-directory seeding pass — the
 * retroactive idempotent pass that gives every project predating the
 * seeding machinery its workspace directory, running over the SAME
 * jailed ensureDir seam project creation uses (single machinery, no
 * second seeding path). Semantics (the boot-ensure shape of record, the
 * tooldeps ensure PORCH-214):
 *
 * - The pass runs asynchronously and NEVER blocks boot or traffic
 *   readiness; the boot starts it fire-and-forget after the stores are
 *   reachable.
 * - Idempotent and exactly-once per project: a directory already present
 *   no-ops, a record already carrying its workspaceDir composes nothing
 *   new, no-op rows land no audit rows; every actual creation lands its
 *   machinery audit row through the agent audit family.
 * - Creates ONLY: no existing file ever moves (a file squatting at a
 *   project's directory name is a plain skip, never an overwrite).
 * - A failure never takes the hub down: the pass is retried at the next
 *   boot (the skip is honest, never a half-landed claim).
 * - One pass per boot: a second start while one ran returns null (tests
 *   observe the ONE run).
 */

export interface BootProjectWorkspaceSeedDeps {
  /**
   * The retroactive seeding entrance of record (the agent module's
   * memberProjectsService.ensureWorkspaceDirs); tests inject a fake
   * through the SAME seam (never a parallel path).
   */
  seed?: (() => Promise<{ seeded: string[]; present: string[] }>) | null;
  log?: (line: string) => void;
  now?: () => string;
}

export interface BootProjectWorkspaceSeedOutcome {
  seeded: string[];
  present: string[];
}

/**
 * The boot's seeding starter: fire-and-forget safe — it never rejects
 * (a seeding surprise is logged, never an unhandled rejection that could
 * take the hub process down).
 */
export function createBootProjectWorkspaceSeed(deps: BootProjectWorkspaceSeedDeps): () => Promise<BootProjectWorkspaceSeedOutcome | null> {
  const log = deps.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = deps.now ?? (() => new Date().toISOString());
  let started = false;

  return async (): Promise<BootProjectWorkspaceSeedOutcome | null> => {
    // One pass per boot — the machinery pass repeats exactly once per
    // hub start, no-oping everything it has already landed.
    if (started) return null;
    started = true;
    const seed = deps.seed ?? null;
    if (!seed || typeof seed !== "function") {
      log("project workspace seed ensure: no projects surface wired — nothing to seed");
      return { seeded: [], present: [] };
    }
    try {
      const summary = await seed();
      const seeded = summary?.seeded ?? [];
      const present = summary?.present ?? [];
      log(
        `project workspace seed ensure settled at ${now()} — seeded ${seeded.length}, already present ${present.length} (skip rows are retried by the next boot's pass)`,
      );
      return summary ?? { seeded: [], present: [] };
    } catch (cause) {
      // Never rejects the boot: an unexpected seeding failure is the
      // honest skip the next boot retries, never an error thrown at the
      // hub process.
      log(
        `project workspace seed ensure failed: ${(cause as Error | undefined)?.message ?? "unknown failure"} — the pass never errors the boot; the next boot retries`,
      );
      return { seeded: [], present: [] };
    }
  };
}
