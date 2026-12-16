import { ensureToolDependencies, loadToolDependencyManifest, type ToolDependencyManifest } from "@porchlight/shared";

/**
 * PORCH-214: the boot-time tool-dependency ensure — the ONE convergence pass
 * every hub boot runs over the tooldeps manifest, using the SAME provisioning
 * functions `porchlight setup` runs (single machinery, no second install
 * path). Semantics (the upgrades-converge ruling, Brian, Dec 15, 2026):
 *
 * - Provisioned rows no-op; missing or failed rows re-provision — an upgraded
 *   running hub converges with zero owner action (npm install + the
 *   post-update restart is the whole owner act).
 * - The ensure runs asynchronously and NEVER blocks boot or traffic
 *   readiness: the boot starts it fire-and-forget after the stores are
 *   reachable; the returned promise settles on its own.
 * - A provisioning failure at boot never takes the hub down: the row keeps
 *   its named failed state with the plain reason in the manifest of record
 *   (nothing renders provisioned at half-landing), the affected families
 *   render disabled-with-reason, and the owner Install affordance stays the
 *   standing retry (it shares the per-hub single-flight provision lock with
 *   the boot ensure — no overlapping provision work).
 * - Boot-attempted rows land system attribution: audit rows carry a null
 *   actorIdentityRef, which the Tools surface renders "the hub" — never a
 *   member name, never a DID (the names law).
 *
 * One ensure per boot: a second start while one ran returns null (tests
 * observe the ONE run).
 */

export interface BootTooldepsEnsureDeps {
  /** The porchlight home root — the tooldeps manifest state root. */
  configDir: string;
  /** The agent module's audit service of record (attempt rows land here). */
  audit: { record(input: { type: string; actorIdentityRef?: string | null; detail?: object; outcome?: string }): Promise<unknown> };
  /** Resolution base for the runtime's npm closure (the hub server's own module — its install closure). */
  resolveFrom: string | null;
  /** The provisioning entrance of record; tests inject a fake through the SAME seam (never a parallel path). */
  ensure?: typeof ensureToolDependencies;
  log?: (line: string) => void;
  now?: () => string;
}

export interface BootTooldepsEnsureOutcome {
  attempted: string[];
  /** Dependencies whose manifest state flipped during the ensure. */
  flipped: Array<{ dependency: string; from: string | null; to: string }>;
  /** Dependencies whose state of record after the ensure is not provisioned. */
  failed: Array<{ dependency: string; state: string; reason: string | null }>;
}

type EnsureSeam = typeof ensureToolDependencies;

/**
 * The boot's ensure starter: fire-and-forget safe — it never rejects (a
 * provisioning or audit surprise is logged, never an unhandled rejection
 * that could take the hub process down).
 */
export function createBootTooldepsEnsure(deps: BootTooldepsEnsureDeps): () => Promise<BootTooldepsEnsureOutcome | null> {
  const log = deps.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const ensure = (deps.ensure ?? ensureToolDependencies) as EnsureSeam;
  const now = deps.now ?? (() => new Date().toISOString());
  let started = false;

  return async (): Promise<BootTooldepsEnsureOutcome | null> => {
    // One ensure per boot — the upgrade path is npm install + one restart,
    // and one convergence pass per boot is the whole contract.
    if (started) return null;
    started = true;
    const before = loadToolDependencyManifest(deps.configDir) ?? {};
    try {
      await ensure(deps.configDir, (message: string) => log(`tooldeps boot ensure: ${message}`), {
        resolveFrom: deps.resolveFrom,
      });
    } catch (cause) {
      // Never rejects the boot: the ensure's own law is to land named states,
      // and anything unexpected here is logged, never thrown at the hub.
      log(`tooldeps boot ensure failed: ${(cause as Error | undefined)?.message ?? "unknown failure"}`);
    }
    const after: ToolDependencyManifest = loadToolDependencyManifest(deps.configDir) ?? {};
    const attempted = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    const flipped: BootTooldepsEnsureOutcome["flipped"] = [];
    for (const dependency of attempted) {
      if ((before[dependency]?.state ?? null) !== (after[dependency]?.state ?? null)) {
        flipped.push({ dependency, from: before[dependency]?.state ?? null, to: after[dependency]?.state ?? "missing" });
      }
    }
    const failed = attempted
      .filter((dependency) => after[dependency]?.state !== "ok")
      .map((dependency) => ({ dependency, state: after[dependency]?.state ?? "missing", reason: after[dependency]?.reason ?? null }));
    // Attempt rows (system attribution): every dependency the ensure left
    // non-provisioned, and every flip to provisioned. No-op provisioned rows
    // land nothing — the boot re-verification is not an install event.
    for (const dependency of attempted) {
      const state = after[dependency]?.state ?? "missing";
      const changed = (before[dependency]?.state ?? null) !== state;
      if (!(changed || state !== "ok")) continue;
      try {
        await deps.audit.record({
          type: "tool-dependency-install",
          actorIdentityRef: null, // system attribution — the surface renders "the hub", never a member name, never a DID
          detail: { dependency, state, trigger: "boot" },
          outcome: state === "ok" ? "succeeded" : "failed",
        });
      } catch (cause) {
        log(`tooldeps boot ensure: the attempt's audit row could not land: ${(cause as Error | undefined)?.message ?? "unknown failure"}`);
      }
    }
    if (flipped.length) {
      log(`tooldeps boot ensure: converged — ${flipped.map((flip) => `${flip.dependency}: ${flip.from ?? "absent"} → ${flip.to}`).join(", ")}`);
    }
    if (failed.length) {
      log(`tooldeps boot ensure: ${failed.map((row) => `${row.dependency} ${row.state} (${row.reason ?? "unavailable"})`).join("; ")} — the affected families render disabled-with-reason; the owner Install affordance remains the retry`);
    }
    log(`tooldeps boot ensure settled at ${now()}`);
    return { attempted, flipped, failed };
  };
}
