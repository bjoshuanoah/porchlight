export declare const DOMAIN: string;
export declare function canonicalJson(value: unknown): string;
export declare function isPresent(value: unknown): boolean;

export declare const CONFIG_SCHEMA_VERSION: number;

export interface PorchlightConfig {
  schemaVersion: number;
  mode: {
    deploymentMode: "self-hosted" | "hosted" | "identity-only";
    identityServingEnabled: boolean;
    socialServingEnabled: boolean;
    /** PORCH-137: the home module's serving toggle (default on). */
    homeServingEnabled: boolean;
    /** PORCH-140: the overwatch REST plane's serving toggle (default on). */
    overwatchServingEnabled: boolean;
    /** PORCH-141: the People & Things REST plane's serving toggle (default on;
     *  the per-household recognition switch of record is separate + opt-in). */
    recognitionServingEnabled: boolean;
  };
  /** PORCH-186: owner-controlled visibility gates, default-off at read time. */
  surfaceVisibility: { home: boolean; security: boolean };
  hub: {
    host: string;
    httpPort: number;
    tunnel: { enabled: boolean; url: string | null };
    /**
     * PORCH-065: the hub's instance identity — minted once at first run and
     * persisted in the runtime config; the well-known instance marker serves
     * it and the console address action's pre-commit verification compares it
     * cross-origin before any re-point commits.
     */
    instanceId?: string | null;
    /**
     * PORCH-065: last self-reference re-point — {origin, at, surface}; null
     * until the first address move. Read by `porchlight reauth status`.
     */
    lastRepoint?: { origin: string; at: string; surface: string } | null;
    /**
     * PORCH-307: last owner-driven address transfer — the audited step
     * record with honest partial state ({transferId, from, to, at, surface,
     * status, remainingStep?, steps}); null until the first transfer.
     * Read by `porchlight reauth status`, the console panel, and the
     * /.well-known/porchlight-hub-state record.
     */
    lastTransfer?: {
      transferId: string;
      from: string | null;
      to: string;
      at: string;
      surface: string;
      status: "complete" | "partial";
      remainingStep?: string;
      steps: Array<{ step: string; applied: boolean; before: string | null; after: string | null }>;
    } | null;
  };
  /** PORCH-026: second-hub identity adoption is flag-hidden (default off). */
  identity: {
    adoptionEnabled: boolean;
  };
  daemons: { mongoPort: number; redisPort: number };
  quota: { storageCeilingMb: number | null; retentionDays: number | null };
  /** PORCH-044: the rendition ladder rungs (owner-readable configuration). */
  media: {
    /** PORCH-054: the configured media root; null = the hub data directory default. */
    root: string | null;
    /** PORCH-054: the ready-and-waiting readiness poll interval [Assumed: 10s]. */
    volumePollSeconds: number;
    renditions: {
      image: Record<string, number>;
      video: Record<string, number>;
    };
  };
  /** PORCH-047: the bounded per-origin replay window (owner-readable configuration). */
  realtime: {
    replayHours: number;
  };
  /** PORCH-190: the member workspace's OWN storage root of record (null = the hub data directory default). */
  workspace: {
    root: string | null;
    /** Maximum binary owner-agent workspace upload in bytes. */
    uploadLimitBytes: number;
  };
  /** PORCH-139: the engine connection of record (all null = unwired, fail closed). */
  engine: {
    baseUrl: string | null;
    busUrl: string | null;
    secret: string | null;
    /**
     * PORCH-170: the engine's health/pairing plane of record — the surface
     * the hub verifies the bridge live on (health plane reachable with the
     * issued secret) and live-reads the connection state from. Null on
     * unwired or pre-pairing (hand-edit era) connections.
     */
    statusUrl?: string | null;
  };
}

export declare const DEFAULT_CONFIG: Readonly<PorchlightConfig>;

/** PORCH-298: the measured-archive upload-cap default (see src/index.js). */
export declare const DEFAULT_WORKSPACE_UPLOAD_LIMIT_BYTES: number;

export interface HomePaths {
  root: string;
  bin: string;
  state: string;
  logs: string;
  data: string;
  mongoData: string;
  redisData: string;
  pidfiles: string;
}

export declare function homePaths(env?: Record<string, string | undefined>): HomePaths;

/** One tool-dependency row of record (PORCH-189): runtime setup's provisioning state. */
export interface ToolDependencyState {
  state: "ok" | "missing" | "failed";
  path?: string;
  reason?: string;
  at?: string;
}

export interface ToolDependencyManifest {
  [dependency: string]: ToolDependencyState;
}

export declare function toolDependenciesPath(root: string): string;
export declare function saveToolDependencyManifest(root: string, dependencies: Record<string, ToolDependencyState>): ToolDependencyManifest;
export declare function loadToolDependencyManifest(root: string): ToolDependencyManifest | null;
/** Dependency → consuming owner-gate tool families (the disabled-with-reason mapping). */
export declare const TOOL_DEPENDENCY_CONSUMERS: Readonly<Record<"engine" | "parsers" | "scheduler", readonly string[]>>;
/** The tool dependencies of record (one manifest row each; PORCH-200). */
export declare const TOOL_DEPENDENCY_NAMES: readonly ("engine" | "parsers" | "scheduler")[];

/**
 * One dependency's ensure step (PORCH-200): bring the named dependency to
 * provisioned state and record its manifest row. Never throws for a failed
 * install — the failed row + reason carry it (nothing half-lands). Every
 * run takes the per-hub single-flight provision lock (PORCH-214); a lock
 * held past `lockWaitMs` refuses with the named E_TOOLDEPS_LOCKED state.
 */
export declare function ensureToolDependency(
  root: string,
  dependency: string,
  seams?: {
    resolveFrom?: string | null;
    resolveRuntime?: (from: string) => string;
    resolveCore?: (from: string) => string;
    resolveParser?: (from: string, pkg: string) => string;
    run?: (file: string, args: string[], options: object) => Promise<{ status: number; stderr?: string }>;
    logger?: (message: string) => void;
    now?: () => string;
    env?: Record<string, string | undefined>;
    lockWaitMs?: number;
  },
): Promise<ToolDependencyState>;

/**
 * The full-entrance provisioning `porchlight setup` runs, and (PORCH-214)
 * the same function every hub boot re-runs over the manifest: provisioned
 * rows no-op, missing or failed rows re-provision. A failed dependency
 * lands its named failed state in the manifest and the run still completes
 * (the setup law since PORCH-214: setup never aborts on a provision
 * failure; the repair is a re-run, the owner Install button, or the next
 * boot's ensure).
 */
export declare function ensureToolDependencies(
  root: string,
  logger?: (message: string) => void,
  seams?: { resolveFrom?: string | null; env?: Record<string, string | undefined>; lockWaitMs?: number },
): Promise<ToolDependencyManifest>;

/** The manifest state rows for `porchlight status`. */
export declare function toolDependencyStatus(root?: string): Array<{ name: string } & ToolDependencyState> | null;

export declare function configPath(root: string): string;

export declare function normalizeConfig(raw: unknown): PorchlightConfig;
export declare function loadConfig(root: string): PorchlightConfig | null;
export declare function saveConfig(root: string, config: PorchlightConfig): PorchlightConfig;

export interface CollectionLike {
  findOne(filter?: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  /** All matching rows (flat equality filter), shallow copies. */
  find(filter?: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  insertOne(document: Record<string, unknown>): Promise<{ insertedId: unknown }>;
  updateOne(
    filter: Record<string, unknown>,
    update: { $set?: Record<string, unknown>; upsert?: boolean },
  ): Promise<{ matchedCount: number; upsertedId?: unknown }>;
  deleteOne(filter?: Record<string, unknown>): Promise<{ deletedCount: number }>;
  deleteMany(filter?: Record<string, unknown>): Promise<{ deletedCount: number }>;
}

export interface StoreLike {
  collection(name: string): CollectionLike;
}

export declare function createMemoryStore(): StoreLike;

/** PORCH-019: one captured 401's diagnosis payload. Token material never rides it. */
export type AuthFailureEvent = Record<string, unknown>;

export declare function logAuthFailure(event: AuthFailureEvent, log?: ((line: string) => void) | null): void;
/** PORCH-I-012 TS 6 (the Dec 15, 2026 title laws): the machinery-vocabulary and
 * positional-ghost classifier of record — the write seams refuse a matching
 * candidate (nothing stores), the render seams present the neutral placeholder
 * instead (the store row stays byte-identical). */
export declare function isMachineryTitle(title: string | null | undefined): boolean;
