import type { PorchlightConfig, CollectionLike, StoreLike } from "@porchlight/shared";

/** The ledger steps the bootstrap flow owns (PORCH-020): first account
 *  creation and network creation. Invites and network settings are
 *  decoupled — the owner issues join links and sets quotas from the owner
 *  console after landing, never inside the setup flow. Bootstrap-era
 *  endpoints may still record legacy invite rows on older hubs; the
 *  completion and resumability computations below ignore them. */
export type BootstrapStep = "account" | "network" | "invite" | "quota";

export const BOOTSTRAP_STEPS = ["account", "network"] as const;

/** PORCH-304: the first-run setup extension steps both front doors share.
 *  These live in the SAME progress record (one store, two paths) but never
 *  gate completion: a hub completes with no connected model and no decided
 *  remote access exactly as one that carries both — the optional steps are
 *  recorded states, never gaps. */
export type SetupOptionalStep = "model" | "remote-access";

export const SETUP_OPTIONAL_STEPS = ["model", "remote-access"] as const;

/**
 * PORCH-304: who produced a step's verdict, carried on every row. The
 * attribution vocabulary lives with the setup progress reader (the checker
 * of record renders beside its verdict); the ledger stores the caller's
 * named attribution verbatim — the wizard front door defaults, assisted
 * writes carry the assisted attribution.
 */
export type StepAttribution = string;

export interface StepRecord {
  status: "complete" | "pending" | "failed";
  at: string | null;
  detail: string | null;
  /** WHO recorded the step: the wizard front door, the assisted path, or the hub system. */
  by: StepAttribution | null;
}

export interface DiagnosticEntry {
  at: string;
  source: string;
  message: string;
}

/**
 * PORCH-304: the remote-access decision of record (reachability of record,
 * Porchlight Server TS 2): the owner declares whichever access family
 * serves the household. `tunnel` means the tunnel machinery runs
 * (owner/CLI-fronted); `alternative` means the owner fronts another
 * declared origin (a VPN-class tool) with its own verified reachability;
 * `not-configured` is the earned none state — never failure.
 */
export interface AccessDecision {
  decision: "tunnel" | "alternative" | "not-configured";
  /** The owner's declared origin when they chose an alternative; verified server-side on later reads, never rendered anywhere. */
  origin: string | null;
  detail: string | null;
  at: string;
  by: StepAttribution | null;
  reachability?: "reachable" | "unreachable" | "unverified" | null;
}

export interface BootstrapStatus {
  resumable: boolean;
  lastError: string | null;
  steps: Record<BootstrapStep | SetupOptionalStep, StepRecord>;
  diagnostics: DiagnosticEntry[];
  config: {
    mode: PorchlightConfig["mode"];
    quota: PorchlightConfig["quota"];
    hubUrl: string | null;
  };
  /** The remote-access decision of record (null before the owner declares one). */
  access: AccessDecision | null;
  /** The path last chosen by the owner — a presentation note of record, never a gate. */
  pathOfRecord: "wizard" | "assisted" | null;
}

interface BootstrapLedgerDoc {
  _id: string;
  steps: Partial<Record<BootstrapStep | SetupOptionalStep, StepRecord>>;
  diagnostics: DiagnosticEntry[];
  access: AccessDecision | null;
  pathOfRecord: "wizard" | "assisted" | null;
  updatedAt: string;
}

const STEP_ORDER: ReadonlyArray<BootstrapStep> = BOOTSTRAP_STEPS;

function freshLedger(): BootstrapLedgerDoc {
  const steps = {} as BootstrapLedgerDoc["steps"];
  for (const step of STEP_ORDER) {
    steps[step] = { status: "pending", at: null, detail: null, by: null };
  }
  return { _id: "hub", steps, diagnostics: [], access: null, pathOfRecord: null, updatedAt: new Date().toISOString() };
}

/** The hub system's own attribution (probes, boot writes). */
export const SYSTEM_ATTRIBUTION = "system";
/** The wizard front door's default attribution for recorded steps. */
export const WIZARD_ATTRIBUTION = "wizard";

export type SetupBroadcast = (status: BootstrapStatus) => void;

/**
 * Bootstrap ledger — the system-owned resumability + diagnostics store
 * (Porchlight Server TS 2: bootstrap resumable and re-runnable; a crashed
 * attempt never leaves a half-configured hub without diagnostics; PORCH-304:
 * ONE progress record both setup front doors read and write — a mid-setup
 * path switch resumes at the current step and never re-runs a completed
 * step, because every step's completion lives here). Lives in Mongo so it
 * survives supervisor restarts; every domain bootstrap endpoint records
 * through this service.
 */
export class BootstrapService {
  readonly config: PorchlightConfig;
  readonly configDir: string;
  private readonly ledger: CollectionLike;
  private broadcast: SetupBroadcast | null = null;

  constructor(store: StoreLike, config: PorchlightConfig, configDir: string) {
    this.ledger = store.collection("bootstrap_state");
    this.config = config;
    this.configDir = configDir;
  }

  /**
   * PORCH-304: the live-seat seam — after each progress write the (optional)
   * broadcast receives the fresh status, so the setup surfaces render the
   * change over the hub's event channel instead of re-reading on a timer.
   * A failed delivery never errors the write itself.
   */
  onWrite(broadcast: SetupBroadcast | null) {
    this.broadcast = broadcast;
  }

  async load(): Promise<BootstrapLedgerDoc> {
    const doc = (await this.ledger.findOne({ _id: "hub" })) as BootstrapLedgerDoc | null;
    if (doc) {
      for (const step of STEP_ORDER) {
        doc.steps[step] ??= { status: "pending", at: null, detail: null, by: null };
      }
      return doc;
    }
    return freshLedger();
  }

  async status(): Promise<BootstrapStatus> {
    const doc = await this.load();
    const failed = Object.values(doc.steps).some((step) => step.status === "failed");
    const complete = STEP_ORDER.every((step) => doc.steps[step]?.status === "complete");
    const lastError = failed
      ? (doc.diagnostics[doc.diagnostics.length - 1]?.message ?? "a bootstrap step failed")
      : null;
    return {
      resumable: !complete && STEP_ORDER.some((step) => doc.steps[step]?.status === "complete"),
      lastError,
      steps: doc.steps as BootstrapStatus["steps"],
      diagnostics: doc.diagnostics,
      config: {
        mode: this.config.mode,
        quota: this.config.quota,
        hubUrl: this.config.hub.tunnel.url,
      },
      access: doc.access ?? null,
      pathOfRecord: doc.pathOfRecord ?? null,
    };
  }

  /** Record a completed (or failed) step; idempotent per completed step. */
  async record(
    step: BootstrapStep | SetupOptionalStep,
    options: { detail?: string; source?: string; failed?: boolean; by?: string } = {},
  ): Promise<void> {
    const { detail, source = "bootstrap", failed = false, by = WIZARD_ATTRIBUTION } = options;
    const doc = await this.load();
    const at = new Date().toISOString();
    if (failed) {
      doc.steps[step] = { status: "failed", at, detail: detail ?? null, by };
      doc.diagnostics.push({ at, source, message: detail ?? `${step} failed during bootstrap` });
    } else {
      doc.steps[step] = { status: "complete", at, detail: detail ?? null, by };
    }
    doc.updatedAt = at;
    const { _id, ...settable } = doc;
    await this.ledger.updateOne(
      { _id: "hub" },
      // Plain equality upsert keeps a re-run from failing on a missing
      // document; both the mongodb driver and the in-memory store honor it.
      { $set: { ...settable }, upsert: true },
    );
    await this.#emit();
  }

  /**
   * PORCH-304: the owner declares the household's remote-access family.
   * Re-enterable any time (skip now, enable later — the decision is a
   * recorded state, never a gap); re-declaring replaces the row of record.
   */
  async declareAccess(
    decision: AccessDecision["decision"],
    options: { origin?: string; detail?: string; by?: string } = {},
  ): Promise<AccessDecision> {
    if (decision !== "tunnel" && decision !== "alternative" && decision !== "not-configured") {
      throw new Error("The remote-access decision names one of the three declared states.");
    }
    const doc = await this.load();
    const row: AccessDecision = {
      decision,
      origin: typeof options.origin === "string" && options.origin.trim().length > 0 ? options.origin.trim() : null,
      detail: options.detail ?? null,
      at: new Date().toISOString(),
      by: options.by ?? WIZARD_ATTRIBUTION,
      reachability: null,
    };
    doc.access = row;
    doc.updatedAt = row.at;
    const { _id, ...settable } = doc;
    await this.ledger.updateOne(
      { _id: "hub" },
      { $set: { ...settable }, upsert: true },
    );
    await this.#emit();
    return row;
  }

  /**
   * PORCH-304: note the remote-access row's reachability verdict (the
   * reachability machinery of record probes the declared origin; the
   * verdict rides the row, the origin string never renders anywhere).
   */
  async noteAccessReachability(reachability: NonNullable<AccessDecision["reachability"]>): Promise<void> {
    const doc = await this.load();
    if (!doc.access) return;
    doc.access = { ...doc.access, reachability };
    doc.updatedAt = new Date().toISOString();
    const { _id, ...settable } = doc;
    await this.ledger.updateOne({ _id: "hub" }, { $set: { ...settable }, upsert: true });
    await this.#emit();
  }

  /**
   * PORCH-304: note the path the owner is working from. A presentation
   * fact of record only — switching front doors never migrates state and
   * every completed step stays complete on both paths.
   */
  async notePath(path: BootstrapStatus["pathOfRecord"]): Promise<void> {
    if (path !== "wizard" && path !== "assisted" && path !== null) {
      throw new Error("The path of record is the wizard or the assisted front door.");
    }
    const doc = await this.load();
    doc.pathOfRecord = path;
    doc.updatedAt = new Date().toISOString();
    const { _id, ...settable } = doc;
    await this.ledger.updateOne({ _id: "hub" }, { $set: { ...settable }, upsert: true });
    await this.#emit();
  }

  async #emit(): Promise<void> {
    if (!this.broadcast) return;
    try {
      this.broadcast(await this.status());
    } catch {
      // A broadcast failure never errors the progress write itself.
    }
  }
}

export default BootstrapService;
