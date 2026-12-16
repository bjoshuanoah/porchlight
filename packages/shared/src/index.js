/**
 * Shared, domain-agnostic surface. By definition this package contains no
 * domain models — it carries types/helpers used across the module boundary.
 * It does NOT contain identity or social models.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createRequire } from "node:module";

export const DOMAIN = "porchlight";

/**
 * Canonical JSON encoding (sorted keys, arrays in order) — the stable
 * byte-string device signatures are verified over. The web device vault
 * (apps/web/src/device.js `canonical`) and the social plane's write
 * verification (membership.js `verifyMemberWrite`) both sign exactly this
 * encoding, so it lives here as cross-module wire law, not per-module code.
 */
export function canonicalJson(value) {
  return JSON.stringify(canonicalKeys(value));
}

function canonicalKeys(value) {
  if (Array.isArray(value)) return value.map(canonicalKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalKeys(value[key])]),
    );
  }
  return value;
}

export function isPresent(value) {
  return value !== undefined && value !== null && value !== "";
}

/**
 * Auth-failure capture (PORCH-019). Every 401 writes ONE auditable line: the
 * failing endpoint, the failing step resolved against the session plane
 * (reason), and the session/device/membership identity state. Token material
 * is NEVER included — tokens are stored as hashes and are never logged.
 * The default sink is console.log: the hub supervisor pipes the hub child's
 * stdout into $PORCHLIGHT_HOME/logs/hub.log, so captured failures persist
 * beside the hub's other logs. Both domain modules call this so the 401
 * evidence shape stays identical across the identity and membership planes.
 *
 * @param {Record<string, unknown>} event - {endpoint, reason, code} plus
 *        whatever session/device identity state the caller resolved.
 * @param {((line: string) => void) | null} [log] - sink override (tests);
 *        defaults to console.log.
 */
export function logAuthFailure(event, log = null) {
  const line = `[${new Date().toISOString()}] hub: auth-failure ${JSON.stringify(event)}`;
  if (log) log(line);
  else console.log(line);
}

export default { DOMAIN, isPresent, logAuthFailure };

/**
 * Runtime-config schema version (phase-configuration architecture, Porchlight
 * Server TS 6: deployment modes are runtime configuration, never forks).
 */
export const CONFIG_SCHEMA_VERSION = 1;

/**
 * Default runtime configuration for the phase-1 self-hosted hub. Quota
 * ceilings are owner-set (quantity-only limits rule) — null means unset and
 * is reported, never silently defaulted, so the owner dashboard can prompt.
 */
export const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  /** Product phase configuration: one codebase, modes via config only. */
  mode: {
    /** self-hosted | hosted | identity-only (Porchlight Server TS 6). */
    deploymentMode: "self-hosted",
    identityServingEnabled: true,
    socialServingEnabled: true,
    homeServingEnabled: true,
    /** PORCH-140: the overwatch REST plane's serving toggle (default on). */
    overwatchServingEnabled: true,
    /** PORCH-141: the People & Things REST plane's serving toggle (default on;
     *  the per-household recognition switch of record is separate + opt-in). */
    recognitionServingEnabled: true,
  },
  /** PORCH-186: Home and Security entry points start hidden from family members. */
  surfaceVisibility: { home: false, security: false },
  /** Hub listener + tunnel binding. */
  hub: {
    /**
     * Operator bind address for the hub listener (PORCH-025). Default
     * "127.0.0.1" keeps the loopback-plus-tunnel posture; "0.0.0.0" adds LAN
     * reachability beside the tunnel. Zero trust on the LAN boundary:
     * membership-token enforcement is identical on every interface, the
     * tunnel target stays pinned to loopback (packages/cli
     * tunnel-identity.mjs), and identity issuance stays pinned to the tunnel
     * issuer regardless of which interface a request arrived on.
     */
    host: "127.0.0.1",
    httpPort: 8710,
    tunnel: {
      enabled: true,
      /** Public hub URL once the tunnel is up; null until captured. */
      url: null,
    },
  },
  /**
   * Identity-plane feature switches. Second-hub identity adoption (Oct 14,
   * 2026 ruling, PORCH-026): flag-hidden in the current build — no adoption
   * entry point is visible anywhere and the capability refuses when hidden.
   * The adoption architecture is unchanged; setting adoptionEnabled re-enters
   * it exactly as before (a flag flip, never a rebuild).
   */
  identity: {
    adoptionEnabled: false,
  },
  /** Installer-managed daemon bindings (local-only, not the app surface). */
  daemons: {
    mongoPort: 27217,
    redisPort: 27379,
  },
  /** Quantity-only owner limits. null = owner has not set a ceiling. */
  quota: {
    storageCeilingMb: null,
    retentionDays: null,
  },
  /**
   * Media pipeline rendition ladder (PORCH-044, media pipeline TS 5). The
   * rungs are owner-readable configuration values, documented here:
   * image rungs are pixel widths for the photo-first treatments —
   * feed-thumb = full-bleed mobile, album = contained desktop cards,
   * detail = the detail view — and video posts carry the poster + playable
   * set. Widths clamp to the original at generation (never upscaled), and
   * the whole ladder generation lands inside the ≤2–4x rendition budget.
   */
  media: {
    /**
     * Configurable media root (PORCH-054, Brian Oct 14, 2026): the mounted
     * POSIX path the family's archive lives on (internal volume, DAS, or a
     * NAS mount — the application never distinguishes protocols). Runtime
     * configuration set at setup and editable later from the owner console;
     * null = the hub's own data directory (the legitimate local install).
     * A root change never moves existing media (owner-run move and repoint).
     */
    root: null,
    /**
     * Volume readiness poll interval (PORCH-054) [Assumed: 10s, tune at
     * build]: a known-good root that dropped pauses media in the
     * ready-and-waiting state and auto-resumes within one poll interval
     * once the volume mounts again — poll-and-recover, never refuse-and-
     * restart.
     */
    volumePollSeconds: 10,
    renditions: {
      image: { "feed-thumb": 640, album: 1080, detail: 1600 },
      video: { poster: 640, playable: 1280 },
    },
  },
  /**
   * Real-time event delivery (PORCH-047): the bounded per-origin replay
   * window held server-side (Redis stream class) behind the reconnect
   * catch-up. Owner-readable configuration value; beyond the window the
   * client falls back to REST with the freshness note.
   */
  realtime: {
    replayHours: 24,
  },
  /**
   * The member workspace root (PORCH-190, PORCH-I-013 pair 2): the
   * workspace's OWN storage configuration — independent of the media root
   * and the NVR storage (the storage-separation law; nothing crosses).
   * null = the hub data directory default (`<configDir>/workspace`);
   * otherwise an absolute POSIX path (validated like the media root — a
   * relative root would resolve against the process cwd and fail loudly).
   */
  workspace: {
    root: null,
    // PORCH-187: raw owner-agent workspace uploads use their own cap,
    // separate from the JSON body parser.
    uploadLimitBytes: 64 * 1024 * 1024,
  },
  /**
   * The engine connection of record (PORCH-139, TS 2). The camera/NVR
   * engine (PORCH-I-009) is a separate service consumed by the hub's home
   * bridge: `baseUrl` is the engine's HTTP surface (the bridge proxies the
   * standing feed/media paths through it), `busUrl` is the MQTT bus URL the
   * hub subscribes for DetectObject facts, and `secret` is the shared
   * engine-token secret the bridge's scoped view tokens carry. Unwired
   * (every null) → the camera surfaces fail closed with plain language.
   */
  engine: {
    baseUrl: null,
    busUrl: null,
    secret: null,
  },
});

export function configPath(root) {
  return join(root, "config.json");
}

/**
 * Normalize + validate a raw config object against the defaults. Unknown
 * top-level mode values and out-of-range ports fail loudly (bootstrap
 * diagnostics contract: no silent half-configured state).
 */
export function normalizeConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const merged = structuredClone(DEFAULT_CONFIG);
  merged.mode = { ...merged.mode, ...src.mode };
  merged.daemons = { ...merged.daemons, ...src.daemons };
  merged.quota = { ...merged.quota, ...src.quota };
  merged.hub = { ...merged.hub, ...src.hub, tunnel: { ...merged.hub.tunnel, ...src.hub?.tunnel } };
  merged.identity = { ...merged.identity, ...src.identity };
  // PORCH-186: merge at read time; old config files need no migration.
  merged.surfaceVisibility = { ...merged.surfaceVisibility, ...src.surfaceVisibility };
  for (const surface of ["home", "security"]) {
    if (typeof merged.surfaceVisibility[surface] !== "boolean") {
      throw new Error(`config surfaceVisibility.${surface} must be a boolean`);
    }
  }
  merged.realtime = { ...merged.realtime, ...src.realtime };
  // PORCH-190: the workspace root of record — same validation family as
  // the media root (null = the hub data directory default; otherwise an
  // absolute POSIX path, because a relative root would resolve against
  // the process cwd: a silently moving store).
  merged.workspace = { ...merged.workspace, ...src.workspace };
  if (merged.workspace.root != null) {
    if (typeof merged.workspace.root !== "string" || !isAbsolute(merged.workspace.root)) {
      throw new Error("config workspace.root must be an absolute path (or null for the hub data directory default)");
    }
  }
  if (!Number.isSafeInteger(merged.workspace.uploadLimitBytes) || merged.workspace.uploadLimitBytes <= 0) {
    throw new Error("config workspace.uploadLimitBytes must be a positive safe integer");
  }
  // PORCH-139: the engine connection of record — string-or-null fields,
  // validated below.
  merged.engine = { ...merged.engine, ...src.engine };
  merged.media = {
    ...merged.media,
    ...src.media,
    renditions: {
      image: { ...merged.media.renditions.image, ...src.media?.renditions?.image },
      video: { ...merged.media.renditions.video, ...src.media?.renditions?.video },
    },
  };
  // An incoming schemaVersion is honored, never silently defaulted: a file
  // written by a newer reader must fail loudly at read time (bootstrap
  // diagnostics contract).
  merged.schemaVersion = src.schemaVersion ?? DEFAULT_CONFIG.schemaVersion;
  if (merged.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    throw new Error(`config schemaVersion ${merged.schemaVersion} is not supported (expected ${CONFIG_SCHEMA_VERSION})`);
  }
  const modes = ["self-hosted", "hosted", "identity-only"];
  if (!modes.includes(merged.mode.deploymentMode)) {
    throw new Error(`config mode.deploymentMode must be one of ${modes.join(", ")}`);
  }
  // Configurable media root (PORCH-054): null = the hub data directory
  // default; otherwise it must be an absolute POSIX path the hub could
  // write to — a relative or malformed root would resolve against the
  // process cwd (a silently moving archive) so it fails loudly at boot.
  if (merged.media.root != null) {
    if (typeof merged.media.root !== "string" || !isAbsolute(merged.media.root)) {
      throw new Error("config media.root must be an absolute path (or null for the hub data directory default)");
    }
  }
  // Volume readiness poll (PORCH-054) [Assumed: 10s default]: the one
  // poll-and-recover interval for a dropped known-good root.
  if (!Number.isInteger(merged.media.volumePollSeconds) || merged.media.volumePollSeconds < 1 || merged.media.volumePollSeconds > 3600) {
    throw new Error("config media.volumePollSeconds must be an integer number of seconds between 1 and 3600");
  }
  // Engine connection of record (PORCH-139): every field is a non-empty
  // string or null — a half-configured engine (URL without its token
  // secret) refuses closed with a loud boot diagnostic.
  for (const [field, value] of Object.entries(merged.engine ?? {})) {
    if (value != null && (typeof value !== "string" || value.trim().length === 0)) {
      throw new Error(`config engine.${field} must be a non-empty string or null`);
    }
  }
  if ((merged.engine?.baseUrl != null) !== (merged.engine?.secret != null) && merged.engine?.baseUrl != null) {
    throw new Error("config engine.baseUrl and engine.secret wire together — the bridge refuses a URL it cannot mint view tokens for");
  }
  // Rendition ladder rungs (PORCH-044): the documented configuration values
  // — known kinds only, integer pixel widths inside the generation range.
  // Validation mirrors normalizeRenditionRungs (media.service) at config
  // normalize time so a bad owner edit fails loudly at boot.
  for (const group of ["image", "video"]) {
    for (const [kind, width] of Object.entries(merged.media.renditions[group])) {
      if (!Number.isInteger(width) || width < 16 || width > 8192) {
        throw new Error(`config media.renditions.${group}.${kind} must be an integer width between 16 and 8192`);
      }
    }
  }
  for (const portField of [
    ["hub.httpPort", merged.hub.httpPort],
    ["daemons.mongoPort", merged.daemons.mongoPort],
    ["daemons.redisPort", merged.daemons.redisPort],
  ]) {
    const [name, value] = portField;
    if (!Number.isInteger(value) || value <= 0 || value > 65535) {
      throw new Error(`config ${name} must be an integer TCP port`);
    }
  }
  // Real-time replay window (PORCH-047): an owner-readable configuration
  // value; a non-integer or absurd window fails loudly at boot rather than
  // degrading reconnect catch-up silently.
  if (!Number.isInteger(merged.realtime.replayHours) || merged.realtime.replayHours < 1 || merged.realtime.replayHours > 720) {
    throw new Error("config realtime.replayHours must be an integer number of hours between 1 and 720");
  }
  // hub.host is the operator bind address (PORCH-025). Like the ports, it is
  // validated at normalize time — a value that could never be a bind host
  // (empty, whitespace, a URL with a scheme/path) fails loudly instead of
  // surfacing later as a boot failure without diagnostics.
  const bindHost = merged.hub.host;
  if (typeof bindHost !== "string" || !bindHost || /[\s/\\:%]/.test(bindHost)) {
    throw new Error("config hub.host must be a bind address (e.g. \"127.0.0.1\" for loopback plus tunnel, or \"0.0.0.0\" for LAN reachability)");
  }
  // Phase-3 mode name is its contract (Porchlight Server TS 6): an
  // identity-only hub hosts accounts with no network attached, so social
  // serving is off and identity serving stays on — derived at runtime,
  // never a build-time fork. Hosted and self-hosted keep the flags
  // owner-choosable (configuration may disable identity serving for hosted
  // network modes).
  if (merged.mode.deploymentMode === "identity-only") {
    merged.mode.socialServingEnabled = false;
    merged.mode.identityServingEnabled = true;
  }
  return merged;
}

/** Load the runtime config from <root>/config.json; null when none exists. */
export function loadConfig(root) {
  const path = configPath(root);
  if (!existsSync(path)) return null;
  return normalizeConfig(JSON.parse(readFileSync(path, "utf8")));
}

/** Save the runtime config to <root>/config.json (validated, pretty). */
export function saveConfig(root, config) {
  const normalized = normalizeConfig(config);
  mkdirSync(root, { recursive: true });
  writeFileSync(configPath(root), JSON.stringify(normalized, null, 2) + "\n");
  return normalized;
}

/** Porchlight home filesystem layout (installer-managed state). */
export function homePaths(env = {}) {
  const root = env.PORCHLIGHT_HOME
    ? (isAbsolute(env.PORCHLIGHT_HOME) ? env.PORCHLIGHT_HOME : join(process.cwd(), env.PORCHLIGHT_HOME))
    : join(homedir(), ".porchlight");
  return {
    root,
    bin: join(root, "bin"),
    state: join(root, "state"),
    logs: join(root, "logs"),
    data: join(root, "data"),
    mongoData: join(root, "data", "mongo"),
    redisData: join(root, "data", "redis"),
    pidfiles: join(root, "state", "processes"),
  };
}

/**
 * The tool-dependency manifest paths + save/load (PORCH-189). Runtime setup
 * is the provisioning of record: `porchlight setup` installs the tools'
 * dependencies beside Mongo and Redis and records each one's state in
 * <root>/state/tooldeps.json — the manifest the hub's tool surface reads
 * and re-probes at read time (never a stale copy of a removed binary).
 */
export function toolDependenciesPath(root) {
  return join(root, "state", "tooldeps.json");
}

const TOOL_DEPENDENCY_STATES = new Set(["ok", "missing", "failed"]);

/** Validate + normalize one manifest row of record ({ state, path?, reason?, at }). */
function normalizeToolDependency(raw) {
  const row = raw && typeof raw === "object" ? raw : {};
  const state = row.state;
  if (!TOOL_DEPENDENCY_STATES.has(state)) {
    throw new Error("tooldeps manifest row carries no state of record (ok | missing | failed)");
  }
  const out = { state };
  if (typeof row.path === "string" && row.path) out.path = row.path;
  if (typeof row.reason === "string" && row.reason) out.reason = row.reason;
  if (typeof row.at === "string" && row.at) out.at = row.at;
  return out;
}

export function saveToolDependencyManifest(root, dependencies) {
  if (!dependencies || typeof dependencies !== "object") {
    throw new Error("the tool-dependency manifest carries the dependencies of record — writing nothing is never a success");
  }
  const normalized = {};
  for (const [key, raw] of Object.entries(dependencies)) {
    normalized[key] = normalizeToolDependency(raw);
  }
  mkdirSync(join(root, "state"), { recursive: true });
  writeFileSync(toolDependenciesPath(root), JSON.stringify(normalized, null, 2) + "\n");
  return normalized;
}

/** Load the tool-dependency manifest; null when runtime setup has not landed one. */
export function loadToolDependencyManifest(root) {
  const path = toolDependenciesPath(root);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * The tool-dependency → consuming-family map of record: which owner-gated
 * tool families render a dependency's state beside their gate. The
 * scheduler is in-process (never a sidecar); the engine serves the reader,
 * the rich PDF render path, and the workspace's document parsing; search
 * and fetch ride the egress service itself (no further dependency).
 */
export const TOOL_DEPENDENCY_CONSUMERS = Object.freeze({
  engine: ["reader", "pdf", "workspace"],
  parsers: ["workspace"],
  scheduler: ["jobs"],
});

/* PORCH-200: runtime-setup provisioning of the tools' dependencies — the
 * same functions `porchlight setup` runs (the CLI stays the full entrance),
 * moved here so the hub invokes them in-process from the owner tool
 * surface. One dependency at a time; every run records its row in the
 * manifest of record (<root>/state/tooldeps.json). A failing install never
 * half-lands: the row lands `failed` with the plain reason, nothing claims
 * provisioned, and the owner's Install affordance remains for retry. */
const ENGINE_BROWSERS_DIRNAME = "playwright";
const ENGINE_MARKER = "chrome-headless-shell";

/**
 * The workspace parse seam's parser packages of record (PORCH-190; npm-only,
 * no sidecars). Resolved as ENTRY specifiers, never `…/package.json`
 * subpaths: pdf-parse's exports map carries no package.json subpath, so the
 * manifest-subpath resolution would false-miss a present closure.
 */
const PARSER_PACKAGES = ["xlsx", "pdf-parse"];

/** The tool dependencies of record (one manifest row each). */
export const TOOL_DEPENDENCY_NAMES = Object.freeze([...Object.keys(TOOL_DEPENDENCY_CONSUMERS)]);

/** Recursively find the engine's executable under the browsers directory. */
function findEngineExecutable(dir) {
  let found = null;
  const visit = (path, depth) => {
    if (found || depth > 8) return;
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) visit(full, depth + 1);
      else if (name.startsWith(ENGINE_MARKER)) found = full;
    }
  };
  visit(dir, 0);
  return found;
}

const defaultRunInstall = async (file, args, options) => {
  const { execFile } = await import("node:child_process");
  return await new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", ...options }, (cause, stdout, stderr) => {
      if (cause && (typeof cause.code !== "number" || cause.code !== 0)) {
        cause.stderr = String(stderr ?? "");
        reject(cause);
        return;
      }
      resolve({ status: typeof cause?.code === "number" ? cause.code : 0, stderr: String(stderr ?? "") });
    });
  });
};

/**
 * One dependency's ensure step: bring the named dependency to provisioned
 * state in the hub home and record its manifest row (state, path, reason).
 * Injected `seams` let tests fake the binary installation and the npm
 * closure without network or toolchain — the same seams `porchlight setup`
 * exercises. Returns the manifest row; never throws for a failed install
 * (the row carries the failed state + reason — nothing half-lands); the
 * full-entrance wrapper below applies the setup law for `porchlight setup`.
 *
 * @param {string} root the porchlight home root (manifest + bin live under it)
 * @param {"engine" | "parsers" | "scheduler"} dependency
 * @param {{
 *   resolveFrom?: string | null,          // resolve base for the runtime's npm closure (the CLI passes the hub server's entry)
 *   resolveRuntime?: (from: string) => string, // @porchlight/agent-runtime entry
 *   resolveCore?: (from: string) => string,    // playwright-core/package.json
 *   resolveParser?: (from: string, pkg: string) => string,
 *   run?: (file: string, args: string[], options: object) => Promise<{ status: number, stderr?: string }>,
 *   logger?: (message: string) => void,
 *   now?: () => string,
 *   env?: Record<string, string | undefined>,
 * } } [seams]
 */
export async function ensureToolDependency(root, dependency, seams = {}) {
  if (!TOOL_DEPENDENCY_NAMES.includes(dependency)) {
    throw new Error(`Unknown tool dependency: ${JSON.stringify(dependency)} — the dependencies of record are ${TOOL_DEPENDENCY_NAMES.join(", ")}.`);
  }
  const log = (message) => seams.logger?.(`tooldeps: ${message}`);
  const now = seams.now ?? (() => new Date().toISOString());
  const resolveFrom = seams.resolveFrom ?? import.meta.url;
  const resolveRuntime = seams.resolveRuntime ?? ((from) => createRequire(from).resolve("@porchlight/agent-runtime"));
  const resolveParser = seams.resolveParser ?? ((from, parserPackage) => createRequire(resolveRuntime(from)).resolve(parserPackage));
  const manifest = loadToolDependencyManifest(root) ?? {};
  const record = (row) => {
    manifest[dependency] = { ...row, at: now() };
    return manifest[dependency];
  };

  if (dependency === "scheduler") {
    // In-process machinery (never a sidecar, nothing to install).
    log("scheduler: in-process, present");
    return save(manifest, record, { state: "ok" }, root);
  }

  // parsers + engine both resolve from the runtime package's npm closure.
  let runtimeModule = null;
  try {
    runtimeModule = resolveRuntime(resolveFrom);
  } catch {
    return save(manifest, record, {
      state: dependency === "engine" ? "failed" : "missing",
      reason: "the runtime package could not resolve from the hub's install closure — re-run `porchlight setup`",
      ...(dependency === "engine" ? {} : { path: null }),
    }, root);
  }

  if (dependency === "parsers") {
    const failures = [];
    for (const parserPackage of PARSER_PACKAGES) {
      let resolved = null;
      try {
        resolved = resolveParser(resolveFrom, parserPackage);
      } catch {
        failures.push(parserPackage);
      }
      if (resolved && !existsSync(resolved)) failures.push(parserPackage);
    }
    if (failures.length) {
      log(`parsers: ${failures.join(", ")} missing from the runtime install closure`);
      return save(manifest, record, {
        state: "missing",
        reason: "the workspace's parser package(s) of record are missing from the hub's install closure — re-run `porchlight setup`.",
        path: runtimeModule,
      }, root);
    }
    log(`parsers: runtime parse seam present at ${runtimeModule}`);
    return save(manifest, record, { state: "ok", path: runtimeModule }, root);
  }

  // engine — the headless browser engine from the runtime's playwright-core.
  const browsersDir = join(root, "bin", ENGINE_BROWSERS_DIRNAME);
  try {
    const resolveCore = seams.resolveCore ?? ((from) => createRequire(resolveRuntime(from)).resolve("playwright-core/package.json"));
    const corePkg = resolveCore(resolveFrom);
    if (!corePkg || !existsSync(corePkg)) {
      throw new Error("the runtime package's playwright-core is not present in the install closure");
    }
    let enginePath = existsSync(browsersDir) ? findEngineExecutable(browsersDir) : null;
    if (!enginePath) {
      log("engine: downloading the headless browser engine (one-time install)");
      const run = seams.run ?? defaultRunInstall;
      const result = await run(process.execPath, [corePkg.replace(/[\\/]package\.json$/, "") + "/cli.js", "install", "chromium-headless-shell"], {
        env: { ...(seams.env ?? process.env), PLAYWRIGHT_BROWSERS_PATH: browsersDir },
      });
      if (result.status !== 0) {
        throw new Error(`the headless browser engine could not install (exit ${result.status}): ${String(result.stderr ?? "").slice(0, 400)}`);
      }
      enginePath = findEngineExecutable(browsersDir);
    }
    if (!enginePath) {
      throw new Error("the engine download reported success but no engine binary is on disk — provisioning refuses the half-landed state");
    }
    log(`engine ready: ${enginePath}`);
    return save(manifest, record, { state: "ok", path: enginePath }, root);
  } catch (cause) {
    return save(manifest, record, { state: "failed", reason: cause?.message ?? "unknown engine install failure" }, root);
  }
}

function save(manifest, record, row, root) {
  const landed = record(row);
  saveToolDependencyManifest(root, manifest);
  return landed;
}

/**
 * The full-entrance provisioning `porchlight setup` runs: every dependency
 * of record, in order, and the setup law — a failed engine install blocks
 * setup completion with the explicit state (the manifest row lands failed;
 * the throwing refusal names it).
 *
 * @param {string} root the porchlight home root
 * @param {(message: string) => void} [logger]
 * @param {{ resolveFrom?: string | null, env?: Record<string, string | undefined> }} [seams]
 */
export async function ensureToolDependencies(root, logger = () => {}, seams = {}) {
  const log = (message) => logger(`tooldeps: ${message}`);
  const resolveFrom = seams.resolveFrom ?? null;
  // The hub's runtime must exist before the tool dependencies can resolve
  // from its install closure; `porchlight setup` runs after the npm install
  // step has laid it down.
  if (resolveFrom && !existsSync(resolveFrom)) {
    const manifest = loadToolDependencyManifest(root) ?? {};
    const now = new Date().toISOString();
    saveToolDependencyManifest(root, {
      ...manifest,
      engine: { state: "failed", reason: "the hub runtime's install closure is not present yet — re-run `porchlight setup` after the hub lands", at: now },
      parsers: { state: "failed", reason: "the runtime package's parse seam could not resolve — re-run `porchlight setup`", at: now },
      scheduler: { state: "ok", at: now },
    });
    throw new Error("tool dependency provisioning refused: the hub runtime is not installed yet — run `porchlight setup` again after the hub's npm install lands");
  }
  await ensureToolDependency(root, "scheduler", { ...seams, resolveFrom, logger: (m) => log(m) });
  await ensureToolDependency(root, "parsers", { ...seams, resolveFrom, logger: (m) => log(m) });
  const engine = await ensureToolDependency(root, "engine", { ...seams, resolveFrom, logger: (m) => log(m) });
  if (engine.state !== "ok") {
    // The setup law: a dependency install failure blocks completion with
    // the explicit state — provisioning never half-lands.
    throw new Error(`tool dependency provisioning failed (engine): ${engine.reason ?? "unknown failure"}`);
  }
  log("tool dependencies ready — states recorded in the tooldeps manifest");
  return loadToolDependencyManifest(root);
}

/** The manifest state rows for `porchlight status`. */
export function toolDependencyStatus(root) {
  const manifest = loadToolDependencyManifest(root ?? homePaths(process.env).root);
  if (!manifest) return null;
  return Object.entries(manifest).map(([name, row]) => ({ name, ...row }));
}

/**
 * In-memory store exposing the mongodb-driver collection surface used by
 * services (findOne, insertOne, updateOne with upsert, plus counts). Real
 * dependency-free substitute for tests and for running without a daemon.
 */
export function createMemoryStore() {
  const collections = new Map();
  const byName = (name) => {
    if (!collections.has(name)) collections.set(name, []);
    return collections.get(name);
  };
  return {
    collection(name) {
      const rows = byName(name);
      const matches = (row, filter = {}) =>
        Object.entries(filter).every(([k, v]) => row[k] === v);
      const doc = (filter = {}) =>
        rows.find((row) => matches(row, filter)) ?? null;
      return {
        async findOne(filter = {}) {
          return doc(filter);
        },
        /** All matching rows as shallow copies (flat equality filter). */
        async find(filter = {}) {
          return rows.filter((row) => matches(row, filter)).map((row) => ({ ...row }));
        },
        async insertOne(document) {
          rows.push({ ...document });
          return { insertedId: document._id };
        },
        async updateOne(filter, update) {
          const target = doc(filter);
          const $set = update.$set ?? {};
          if (target) {
            Object.assign(target, structuredClone($set));
            return { matchedCount: 1, upsertedId: null };
          }
          if (update.upsert) {
            return this.insertOne({ ...filter, ...structuredClone($set) });
          }
          return { matchedCount: 0, upsertedId: null };
        },
        async deleteOne(filter = {}) {
          const target = doc(filter);
          if (!target) return { deletedCount: 0 };
          rows.splice(rows.indexOf(target), 1);
          return { deletedCount: 1 };
        },
        async deleteMany(filter = {}) {
          const doomed = rows.filter((row) => matches(row, filter));
          for (const row of doomed) rows.splice(rows.indexOf(row), 1);
          return { deletedCount: doomed.length };
        },
      };
    },
  };
}