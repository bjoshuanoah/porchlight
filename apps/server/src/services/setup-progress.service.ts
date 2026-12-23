import type { BootstrapService, BootstrapStatus } from "./bootstrap.service.js";

/** PORCH-304: the setup progress list's read seam. One read over the
 *  shared progress record, rendered live on both front doors — the rows
 *  are the steps' own states, published to the record by the machinery
 *  that runs them. Zero machinery beyond the read: this service reads
 *  the ledger, the health probes, and the configured remote-access facts,
 *  then shapes rows of record.
 *
 *  Row shape (the render contract): { key, label, state, detail?, checker,
 *  updatedAt }. Rendering laws carried here: earned states only — nothing
 *  transient renders as failure; the declared-alternative and
 *  not-configured remote-access states are earned states, never failure.
 *  Privacy law: ZERO DID, key, token, or URL strings ride any row — the
 *  configured origins, tunnel URL, and actor identities stay server-side;
 *  reachability renders as its verdict only. */

export type SetupChecker = "wizard" | "assisted" | "system";

export const STEP_ATTRIBUTIONS: ReadonlyArray<SetupChecker> = ["wizard", "assisted", "system"];

export interface SetupRow {
  key: string;
  label: string;
  state: string;
  detail: string | null;
  checker: SetupChecker;
  updatedAt: string | null;
  substates?: Array<{ key: string; label: string; state: string }>;
}

/** The access projection the view carries — the declared family and its verdict only; the origin stays ledger-side. */
export interface SetupAccessView {
  decision: "tunnel" | "alternative" | "not-configured";
  detail: string | null;
  at: string;
  by: string | null;
  reachability: "reachable" | "unreachable" | "unverified" | null;
}

export interface SetupProgressView {
  pathOfRecord: BootstrapStatus["pathOfRecord"];
  access: SetupAccessView | null;
  resumable: boolean;
  updatedAt: string;
  rows: SetupRow[];
}

/** The hub-assistant entity state the router wires from the agent module (null when no assistant machinery exists). */
export interface AssistantState {
  created: boolean;
  modelReady: boolean | null;
  reason: string | null;
}

/** The connected-model projection the router wires from the endpoint store of record — names, classes, verdicts only. */
export interface ModelEndpointSummary {
  name: string | null;
  providerClass: string;
  models: string[];
  verdict: string;
  reason: string | null;
}

/** The member-agent availability projection: members of record vs agents enabled, read-only. */
export interface AvailabilitySummary {
  members: number;
  agents: number;
}

export interface SetupProgressDeps {
  bootstrap: BootstrapService;
  health: () => Promise<{ deps: { mongo: string; redis: string } }>;
  /** The configured public origin of record — used for reachability verification only, never rendered. */
  publicOrigin: () => string | null;
  /** The reachability machinery of record (the same cross-origin verification the address move uses). */
  reachability: (origin: string) => Promise<{ ok: boolean }>;
  /** Whether the hub binds the LAN interface (the LAN serving fact). */
  lanEnabled: () => boolean;
  /** The connected model endpoints of record — projection carries names, classes, verdicts only. */
  modelEndpoints: () => Promise<ModelEndpointSummary[]>;
  /** The hub-assistant entity state on the assisted path — null when the hub carries no assistant machinery. */
  assistant: () => Promise<AssistantState | null>;
  /** The member-agent availability summary (the owner's global enablement projection, read-only). */
  availability: () => Promise<AvailabilitySummary | null>;
}

const now = () => new Date().toISOString();

/** The checker of record for a ledger row: the recorded attribution, or the hub system for hub-computed rows. */
function ledgerChecker(by: string | null): SetupChecker {
  return by === "wizard" || by === "assisted" ? by : "system";
}

export class SetupProgressService {
  private readonly deps: SetupProgressDeps;
  private publish: ((view: SetupProgressView) => void) | null = null;

  constructor(deps: SetupProgressDeps) {
    this.deps = deps;
  }

  /** PORCH-304: the live seat — each shared-record write re-rows and fans out. Delivery failures never error the write. */
  attach(publish: (view: SetupProgressView) => void) {
    this.publish = publish;
    this.deps.bootstrap.onWrite(() => {
      void this.rows().then(
        (view) => this.publish?.(view),
        () => {
          // An unreadable row source degrades silently here — the hub's
          // own surfaces re-read per action; nothing blocks the write.
        },
      );
    });
  }

  async rows(): Promise<SetupProgressView> {
    const status = await this.deps.bootstrap.status();
    const rows: SetupRow[] = [];
    const steps = status.steps as Record<string, { status: string; at: string | null; detail: string | null; by: string | null }>;

    // Hub name & network creation, with the owner-binding state carried
    // in the step's own detail (the network bootstrap writes it).
    {
      const row = steps["network"];
      rows.push({
        key: "hub-network",
        label: "Hub name & network",
        state: row?.status === "complete" ? "complete" : row?.status === "failed" ? "failed" : "in-progress",
        detail: row?.status === "complete" ? "The network exists and the owner binds it." : row?.detail ?? null,
        checker: ledgerChecker(row?.by ?? null),
        updatedAt: row?.at ?? null,
      });
    }
    // Owner account (identity creation state).
    {
      const row = steps["account"];
      rows.push({
        key: "owner-account",
        label: "Owner account",
        state: row?.status === "complete" ? "complete" : row?.status === "failed" ? "failed" : "in-progress",
        detail: row?.status === "complete" ? "The owner's identity holds its keys on their device." : row?.detail ?? null,
        checker: ledgerChecker(row?.by ?? null),
        updatedAt: row?.at ?? null,
      });
    }
    // Mongo and Redis provisioning states — the hub's own live probes,
    // attributed to the system that runs them.
    try {
      const health = await this.deps.health();
      for (const dep of ["mongo", "redis"] as const) {
        const result = health.deps[dep];
        const ready = result === "ok";
        rows.push({
          key: dep,
          label: dep === "mongo" ? "Mongo provisioning" : "Redis provisioning",
          state: ready ? "ready" : "down",
          detail: ready ? "The daemon answers its local probe." : "The daemon is not answering its local probe right now.",
          checker: "system",
          updatedAt: now(),
        });
      }
    } catch {
      rows.push({
        key: "provisioning",
        label: "Mongo & Redis provisioning",
        state: "unverified",
        detail: "The hub could not read its own provisioning probes just now.",
        checker: "system",
        updatedAt: now(),
      });
    }
    // Remote access / declared access family of record.
    rows.push(await this.#remoteAccessRow(status));
    // LAN bind state — carried only when the hub binds the LAN interface.
    if (this.deps.lanEnabled()) {
      rows.push({
        key: "lan-bind",
        label: "LAN serving",
        state: "lan-enabled",
        detail: "The hub serves members on the local network too.",
        checker: "system",
        updatedAt: now(),
      });
    }
    // Connected model: provider, model, and the live test verdict.
    rows.push(await this.#modelRow(steps));
    // The hub-assistant entity state (the assisted path's own row).
    rows.push(await this.#assistantRow());
    // Member-agent global availability — read-only; setup never enables
    // anyone's agent: members choose for themselves.
    rows.push(await this.#availabilityRow());

    // The declared origin stays ledger-side (the reachability machinery
    // verifies it) and never enters the view — the privacy sweep's zero
    // URL law binds this seam too.
    const access: SetupAccessView | null = status.access
      ? { decision: status.access.decision, detail: status.access.detail, at: status.access.at, by: status.access.by, reachability: status.access.reachability ?? null }
      : null;
    return {
      pathOfRecord: status.pathOfRecord,
      access,
      resumable: status.resumable,
      updatedAt: now(),
      rows,
    };
  }

  /** The remote-access row: tunnel states when enabled; the declared alternative's reachability; the earned not-configured state otherwise. */
  async #remoteAccessRow(status: BootstrapStatus): Promise<SetupRow> {
    const decision = status.access?.decision ?? null;
    const tunnelBound = typeof this.deps.publicOrigin() === "string" && this.deps.publicOrigin() !== null;
    if (tunnelBound) {
      const origin = this.deps.publicOrigin() as string;
      let reachability: "reachable" | "unreachable" = "unreachable";
      let verified = false;
      try {
        const verdict = await this.deps.reachability(origin);
        verified = true;
        reachability = verdict.ok ? "reachable" : "unreachable";
      } catch {
        verified = false;
      }
      return {
        key: "remote-access",
        label: "Remote access",
        state: "tunnel-enabled",
        detail: "The Cloudflare tunnel serves the household remotely.",
        checker: ledgerChecker(status.access?.by ?? null),
        updatedAt: status.access?.at ?? now(),
        substates: [
          { key: "re-bind", label: "Persistent re-bind", state: "held" },
          { key: "reachability", label: "Public reachability", state: verified ? reachability : "unverified" },
        ],
      };
    }
    if (decision === "tunnel") {
      return {
        key: "remote-access",
        label: "Remote access",
        state: "awaiting-tunnel",
        detail: "The tunnel family is chosen but the tunnel is not bound yet — run the tunnel setup when convenient.",
        checker: ledgerChecker(status.access?.by ?? null),
        updatedAt: status.access?.at ?? null,
      };
    }
    if (decision === "alternative") {
      const origin = status.access?.origin ?? null;
      let reachability: "reachable" | "unreachable" | "unverified" = "unverified";
      if (origin) {
        try {
          reachability = (await this.deps.reachability(origin)).ok ? "reachable" : "unreachable";
        } catch {
          reachability = "unverified";
        }
      }
      return {
        key: "remote-access",
        label: "Remote access",
        state: "declared-alternative",
        detail: "The owner keeps remote access through their own declared tool — the hub verifies reachability and adds nothing else there.",
        checker: ledgerChecker(status.access?.by ?? null),
        updatedAt: status.access?.at ?? null,
        substates: [{ key: "reachability", label: "Declared-origin reachability", state: reachability }],
      };
    }
    if (decision === "not-configured") {
      return {
        key: "remote-access",
        label: "Remote access",
        state: "not-configured",
        detail: "No remote access is configured — a LAN-only household is a valid, earned setup.",
        checker: ledgerChecker(status.access?.by ?? null),
        updatedAt: status.access?.at ?? null,
      };
    }
    return {
      key: "remote-access",
      label: "Remote access",
      state: "not-configured",
      detail: "No remote access is configured yet — a LAN-only household is a valid setup.",
      checker: "system",
      updatedAt: null,
    };
  }

  async #modelRow(steps: Record<string, { status: string; at: string | null; detail: string | null; by: string | null }>): Promise<SetupRow> {
    let endpoints: ModelEndpointSummary[] = [];
    try {
      endpoints = await this.deps.modelEndpoints();
    } catch {
      endpoints = [];
    }
    const connected = endpoints.find((endpoint) => (endpoint.models ?? []).length > 0 && endpoint.verdict === "alive")
      ?? endpoints.find((endpoint) => (endpoint.models ?? []).length > 0)
      ?? endpoints[0];
    const step = steps["model"];
    if (connected) {
      const model = connected.models?.[0] ?? null;
      return {
        key: "connected-model",
        label: "Connected model",
        state: connected.verdict === "alive" ? "connected" : "connected-unreachable",
        detail: `${connected.name ?? "Model endpoint"} — ${connected.providerClass}${model ? ` · ${model}` : ""}${connected.verdict === "alive" ? "" : ` · ${connected.reason ?? "the endpoint is not answering its live test"}`}`,
        checker: ledgerChecker(step?.by ?? null),
        updatedAt: step?.at ?? now(),
      };
    }
    return {
      key: "connected-model",
      label: "Connected model",
      state: step?.status === "complete" ? "connected" : "not-connected",
      detail: step?.status === "complete" ? (step.detail ?? "A model is connected for use on this hub.") : "Connecting a model is optional — the household runs without one until you connect it.",
      checker: ledgerChecker(step?.by ?? null),
      updatedAt: step?.at ?? null,
    };
  }

  async #assistantRow(): Promise<SetupRow> {
    let assistant: AssistantState | null = null;
    try {
      assistant = await this.deps.assistant();
    } catch {
      assistant = null;
    }
    if (!assistant) {
      return {
        key: "assistant",
        label: "Hub assistant",
        state: "not-created",
        detail: "The hub assistant appears here once it is set up with a working model.",
        checker: "system",
        updatedAt: null,
      };
    }
    const state = assistant.created ? (assistant.modelReady === true ? "ready" : assistant.modelReady === null ? "awaiting-model" : "awaiting-model") : "not-created";
    return {
      key: "assistant",
      label: "Hub assistant",
      state,
      detail: state === "ready"
        ? "Created, model tested, and tools ready."
        : state === "awaiting-model"
          ? (assistant.reason ?? "The assistant exists but no tested model stands behind it yet.")
          : "The assistant is not created yet.",
      checker: "system",
      updatedAt: now(),
    };
  }

  async #availabilityRow(): Promise<SetupRow> {
    let summary: AvailabilitySummary | null = null;
    try {
      summary = await this.deps.availability();
    } catch {
      summary = null;
    }
    if (summary && summary.members > 0) {
      return {
        key: "member-agents",
        label: "Member agents availability",
        state: "member-choice",
        detail: `${summary.agents} of ${summary.members} members have an agent — each member enables their own; setup never enables anyone's agent.`,
        checker: "system",
        updatedAt: now(),
      };
    }
    return {
      key: "member-agents",
      label: "Member agents availability",
      state: "member-choice",
      detail: "Members enable their own agent when they join — setup never enables anyone's agent.",
      checker: "system",
      updatedAt: now(),
    };
  }
}

export default SetupProgressService;
