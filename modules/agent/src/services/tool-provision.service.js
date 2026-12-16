/**
 * The owner tool-surface provisioning trigger (PORCH-200, PORCH-I-013 pair
 * 7): the ONE wiring surface over the hub's own runtime-setup provisioning
 * functions (the SAME functions `porchlight setup` runs — the CLI stays the
 * full entrance). Zero new machinery: dependency state of record lives in
 * the tooldeps manifest (pair 1); a completed run flips it and the
 * affected families enable on the next read with no restart; a failed run
 * leaves the failed state with the plain reason and refuses nothing else
 * to install (the setup law: nothing half-lands; the Install affordance
 * remains for retry). Every attempt lands an audit row (actor, dependency,
 * outcome).
 *
 * PORCH-214 ac-9: the settled run record carries `failedRows` — the manifest
 * of record's failed rows read AFTER the run lands — so the surface's run
 * report never renders a finished/success line while a failed row stands
 * (the live Dec 16 case: a "finished" announcement beside a failed family).
 *
 * Per-hub single flight: one provisioning run at a time. A second call
 * while one runs refuses with plain language and the running run completes
 * uncorrupted (the guard is a plain in-memory flag — the run record keeps
 * the current/last run's state for the surface's poll).
 */

import { loadToolDependencyManifest } from "@porchlight/shared";

export class ToolProvisionService {
  /**
   * @param {{
   *   provision: ((dependency: string) => Promise<{ state: string, reason?: string | null, path?: string | null, at?: string }>) | null,
   *     the hub's runtime-setup provisioning seam of record (apps/server
   *     wires the shared ensureToolDependency); absent → every call refuses
   *     with the named unavailability state (never a fake success).
   *   audit: import("./audit.service.js").AgentAuditService
   *   now?: () => string
   *   manifestRoot?: string | null,
   *     PORCH-214 ac-9: the hub state root the tooldeps manifest of record
   *     loads from (the same root the reader/engine state reads). When
   *     present, the settled run record names the manifest's still-failed
   *     rows with their reasons.
   *   loadManifest?: ((root: string) => unknown) | null,
   *     The manifest loader seam (defaults to the shared loader; tests
   *     inject their own).
   * }} deps
   */
  constructor({ provision, audit, now = defaultNow, manifestRoot = null, loadManifest = null }) {
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("ToolProvisionService: the agent audit service is required (attempts are audited, never silent)");
    }
    if (provision != null && typeof provision !== "function") {
      throw new TypeError("ToolProvisionService: provision must be the hub's (dependency) => manifest-row seam");
    }
    this.provision = provision ?? null;
    this.audit = audit;
    this.now = now;
    this.manifestRoot = typeof manifestRoot === "string" && manifestRoot.length > 0 ? manifestRoot : null;
    this.loadManifest = typeof loadManifest === "function" ? loadManifest : defaultLoadManifest;
    /** One provisioning run per hub: null when idle; the run record while running. */
    this.running = null;
    /** The settled outcome of the last completed run (the poll's read of record). */
    this.last = null;
    /** The in-flight run's settling promise (tests and supervision await this). */
    this.settling = null;
  }

  /** The dependencies the surface may provision (the runtime-setup set of record). */
  static names() {
    // PORCH-229 (pair 8): the code family's Python runtime is owner-installable
    // through the same surface affordance (the boot ensure converges it too).
    return ["engine", "parsers", "scheduler", "python"];
  }

  /**
   * Start one provisioning run for the named dependency: owner already
   * resolved by the controller. Returns the acceptance row immediately —
   * the run continues in the background (the surface's poll reads the
   * manifest family states and this run record). Refuses: an unknown
   * dependency (400 vocabulary), no provisioning seam wired (503 named
   * state), or a run already in flight (409, plain language).
   */
  run({ actorDid, dependency }) {
    if (typeof dependency !== "string" || !ToolProvisionService.names().includes(dependency)) {
      const e = new Error(
        `Unknown tool dependency: ${JSON.stringify(dependency ?? null)} — the dependencies of record are ${ToolProvisionService.names().join(", ")}.`,
      );
      e.code = "E_TOOL_DEPENDENCY_UNKNOWN";
      throw e;
    }
    if (!this.provision) {
      const e = new Error("Provisioning is not available on this hub — the hub's provisioning seam is not wired.");
      e.code = "E_PROVISION_UNAVAILABLE";
      throw e;
    }
    if (this.running) {
      const e = new Error(`A provisioning run is already in progress (${this.running.dependency}) — wait for it to finish before starting another.`);
      e.code = "E_PROVISION_IN_FLIGHT";
      throw e;
    }
    const startedAt = this.now();
    this.running = { dependency, startedAt, actorDid };
    // The run continues past this call: flips the manifest of record,
    // lands its audit row, and settles the run record — never a fake
    // completion, never a half-landed claim. The settling promise rides
    // the instance for tests and supervision (`await service.settling`).
    this.settling = this.#execute({ actorDid, dependency, startedAt });
    return { dependency, startedAt };
  }

  async #execute({ actorDid, dependency, startedAt }) {
    let row = null;
    try {
      row = await this.provision(dependency);
    } catch (cause) {
      row = { state: "failed", reason: cause?.message ?? "unknown provisioning failure", at: this.now() };
    }
    const finishedAt = this.now();
    // PORCH-214 ac-9: the report of record names the WHOLE landed state —
    // the manifest of record's still-failed rows read after the run (their
    // plain causes ride with them), so the surface never renders a finished
    // announcement against a failed row. A read failure degrades to the
    // empty list, never a false success claim (the touched row's own state
    // still carries the report).
    let failedRows = [];
    if (this.manifestRoot) {
      try {
        const manifest = this.loadManifest(this.manifestRoot) ?? {};
        failedRows = Object.entries(manifest)
          .filter(([, manifestRow]) => manifestRow?.state === "failed")
          .map(([failedDependency, manifestRow]) => ({ dependency: failedDependency, reason: manifestRow?.reason ?? null }));
      } catch {
        failedRows = [];
      }
    }
    this.last = { dependency, startedAt, finishedAt, state: row.state, reason: row.reason ?? null, failedRows };
    this.running = null;
    await this.audit.record({
      type: "tool-dependency-install",
      actorIdentityRef: actorDid,
      detail: { dependency, state: row.state },
      outcome: row.state === "ok" ? "succeeded" : "failed",
    });
    return this.last;
  }

  /**
   * The run status of record for the surface's poll: the in-flight run
   * (startedAt, no outcome yet) or the settled last run, null when a run
   * never happened.
   */
  status() {
    if (this.running) {
      return { dependency: this.running.dependency, startedAt: this.running.startedAt, running: true };
    }
    if (!this.last) return null;
    return { ...this.last, running: false };
  }
}

function defaultNow() {
  return new Date().toISOString();
}

/** The manifest loader of record (the shared tooldeps loader; tests inject). */
function defaultLoadManifest(root) {
  return loadToolDependencyManifest(root);
}
