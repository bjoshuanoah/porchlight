/**
 * Shared, domain-agnostic surface. By definition this package contains no
 * domain models — it carries types/helpers used across the module boundary.
 * It does NOT contain identity or social models.
 */

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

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
/**
 * PORCH-298: the owner roster's workspace upload cap default of record —
 * pegged from the measured family whole-workspace archives staged read-only
 * at `~/Dev/nanobot archives` (glacier.zip 1.78 MB, moonlark.zip 3.49 MB,
 * nanobot-pemberton 2.zip 34.0 MiB compressed — the largest, pemby.zip
 * 33.75 MiB). 256 MiB clears the largest measured archive with ~7.5×
 * headroom on a fresh hub install; the cap stays a transport guard, never a
 * data contract — the hub curates the whole-workspace input (PORCH-187
 * configurability carries; the over-cap refusal names this number).
 */
export const DEFAULT_WORKSPACE_UPLOAD_LIMIT_BYTES = 256 * 1024 * 1024;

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
    // separate from the JSON body parser. PORCH-298: the default rides the
    // one named constant of record (the measured-archive peg).
    uploadLimitBytes: DEFAULT_WORKSPACE_UPLOAD_LIMIT_BYTES,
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
  // PORCH-218: the member audio attachment's transcription stage — the
  // whisper-class local model the hub's media intake rides, gated by its own
  // manifest row. PORCH-214 ac-10 (the live Dec 16 defect): transcription is
  // audio-event machinery (PORCH-I-009), never a workspace parser — it reads
  // NO family row beside the gates and never fails one (the workspace row
  // carries only the stages that belong to the workspace family). Its
  // posture renders in-conversation through the TranscriptionService, and
  // its repair is the standing machinery of record: setup and every boot's
  // ensure re-provision the row.
  whisper: [],
  // PORCH-229 (pair 8): the code family's Python runtime — the pinned
  // python-build-standalone install of record below provisions into the
  // hub home, and the run/install tools refuse plainly until the row is ok.
  python: ["code"],
});

/**
 * The pinned python-build-standalone release of record (PORCH-229, pair 8).
 * Verified 2026-12-16: the release's assets follow
 * cpython-<version>+<tag>-<triple>-install_only.tar.gz and ship a SHA256SUMS
 * manifest beside them at
 * https://github.com/astral-sh/python-build-standalone/releases/download/<tag>/SHA256SUMS.
 */
export const PYTHON_STANDALONE_TAG = "20261215";
export const PYTHON_STANDALONE_VERSION = "3.12.16";

const PYTHON_STANDALONE_TRIPLES = Object.freeze({
  darwin: Object.freeze({ arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" }),
  linux: Object.freeze({ arm64: "aarch64-unknown-linux-gnu", x64: "x86_64-unknown-linux-gnu" }),
});

/** The Python runtime directory of record under the hub home root. */
export function pythonRuntimeDir(root) {
  return join(root, "bin", "python-runtime");
}

/** The interpreter path of record inside the provisioned runtime. */
export function pythonInterpreterPath(root) {
  return join(pythonRuntimeDir(root), "bin", "python3");
}

/**
 * The install_only asset filename of record for this machine, or null when
 * the build carries no provisioned build for the platform/arch (the
 * dependency lands its named failed state — the code family never
 * improvises a download outside the pinned release).
 */
export function pythonStandaloneAsset({ platform, arch } = {}) {
  const triple = PYTHON_STANDALONE_TRIPLES[platform]?.[arch];
  if (!triple) return null;
  return `cpython-${PYTHON_STANDALONE_VERSION}+${PYTHON_STANDALONE_TAG}-${triple}-install_only.tar.gz`;
}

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
 *
 * The stage list of record is exactly the workspace family's dependency set
 * per PORCH-I-013 pair 2: xlsx (excel) + pdf-parse (PDF) here; CSV and text
 * ride Node's stdlib (no package). A stage belonging to another family —
 * the live class was the transcription stage resolving inside this set and
 * failing the Workspace row (PORCH-214 ac-10, Dec 16) — never rides this
 * bundle; the transcription stage has its own dependency row.
 */
const PARSER_PACKAGES = ["xlsx", "pdf-parse"];

/* PORCH-218: the transcription stage's model of record. The whisper-class
 * ONNX model is npm-delivered machinery (`@huggingface/transformers` from
 * the runtime's install closure) and its weights download ONCE at
 * provision time into the hub's model cache — the ONLY outbound call on
 * the transcription path. A turn-time transcription is egress-free: the
 * model is on disk before the turn, and an unprovisioned stage refuses
 * with plain language (never a silent download inside a turn). */
const TRANSFORMERS_PACKAGE = "@huggingface/transformers";
export const WHISPER_MODEL_ID = "onnx-community/whisper-base";
const WHISPER_MODEL_CACHE_SUBPATH = ["onnx-community", "whisper-base"];

/** The model cache directory of record under the hub home root — the
 * transformers.js `env.localModelPath` shape (the model reads at
 * <cache>/<publisher>/<model>). */
export function whisperModelCacheDir(root) {
	return join(root, "models");
}

/** The provisioned-model check of record: the cache holds the model's
 * directory with its config + onnx weights present (the weights ride the
 * dtype subfolder — the walk is depth-bounded, a hostile laydown cannot
 * scan the home). */
function whisperModelPresent(dir) {
	const modelDir = join(dir, ...WHISPER_MODEL_CACHE_SUBPATH);
	try {
		let config = false;
		let weights = false;
		const visit = (path, depth) => {
			if ((config && weights) || depth > 3) return;
			for (const entry of readdirSync(path, { withFileTypes: true })) {
				if (entry.isDirectory()) visit(join(path, entry.name), depth + 1);
				else if (entry.name === "config.json") config = true;
				else if (entry.name.endsWith(".onnx")) weights = true;
			}
		};
		visit(modelDir, 0);
		return config && weights;
	} catch {
		return false;
	}
}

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
 * The system-tar extractor of record for the Python runtime asset
 * (PORCH-229's pinned install_only layout: the tarball wraps one
 * top-level directory, and --strip-components=1 unpacks its contents
 * straight into the destination). The execFile-once helper pattern: one
 * call, output captured, the caller names the refusal.
 */
async function defaultPythonExtract(archivePath, destDir) {
  const { execFile } = await import("node:child_process");
  return await new Promise((resolve, reject) => {
    execFile("tar", ["-xzf", archivePath, "-C", destDir, "--strip-components=1"], { encoding: "utf8" }, (cause, stdout, stderr) => {
      if (cause) {
        cause.stdout = String(stdout ?? "");
        cause.stderr = String(stderr ?? "");
        reject(cause);
        return;
      }
      resolve({ status: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

/** The release's SHA256SUMS line of record for one asset (`<hex> <filename>`). */
function expectedPythonSha256(sumsText, assetName) {
  const match = String(sumsText)
    .split(/\r?\n/)
    .map((row) => /^([0-9a-fA-F]{64})\s+(\S+)\s*$/.exec(row))
    .find((found) => found && found[2] === assetName);
  if (!match) {
    throw new Error("the pinned release's checksum manifest carries no entry for the downloaded asset — the runtime installs only against the checksums of record");
  }
  return match[1].toLowerCase();
}

/** The manifest-reason tail of record: plain language, at most 400 characters of output, never a raw command line. */
function plainReasonTail(message, output = "") {
  let reason = String(message ?? "").replace(/\s+/g, " ").trim();
  const tail = String(output ?? "").replace(/\s+/g, " ").trim();
  if (tail) reason = `${reason} — output ended with: ${tail}`;
  return reason.length > 400 ? reason.slice(0, 400) : reason;
}

/* PORCH-214: the per-hub provisioning single-flight guard of record — the
 * ONE lock every provisioning run takes before touching the tooldeps
 * state, wherever the run starts: the boot-time ensure, an owner Install
 * button run, and a `porchlight setup` rerun (a different process!) all
 * serialize through it. Never overlapping provision work on the same home.
 *
 * The guard is a lock file under <root>/state (tooldeps.lock) so the
 * cross-process case (setup CLI + running hub boot ensure) is covered too:
 * acquire is an exclusive create, the holder writes {pid, at}, and a
 * waiter re-reads the owner — a lock whose writer's pid no longer exists
 * (a crashed run) is reclaimed; a live holder is waited for up to the
 * caller's `waitMs`, then the run refuses with the named
 * E_TOOLDEPS_LOCKED state (plain language, nothing half-landed). A live
 * holder is never stolen by age alone — a slow engine download must not
 * lose its lock to a waiter. */
const TOOLDEPS_LOCK_POLL_MS = 250;
const TOOLDEPS_LOCK_DEFAULT_WAIT_MS = 120_000;

function toolDepsLockPath(root) {
  return join(root, "state", "tooldeps.lock");
}

/**
 * The resolveFrom of record arrives either as a plain absolute path (`porchlight
 * setup` passes the discovered server entry) or as a file:// URL string — the
 * hub passes `import.meta.url` (PORCH-214 reopened, the live Dec 16 defect:
 * the closure-present guard's filesystem reads treated the URL string as a
 * relative path, so every hub boot re-failed the engine/parsers/whisper rows
 * with "install closure is not present yet" while the runtime sat beside
 * them). Every filesystem read of resolveFrom runs through this decoder; the
 * npm closure itself resolves through createRequire, which takes both forms.
 */
function resolveFromFsPath(from) {
  if (typeof from !== "string" || !from.startsWith("file://")) return from;
  try {
    return fileURLToPath(from);
  } catch {
    return from;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function writeToolDepsLock(fd) {
  writeFileSync(fd, `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`);
}

async function withToolDepsProvisionLock(root, fn, { waitMs = TOOLDEPS_LOCK_DEFAULT_WAIT_MS } = {}) {
  const path = toolDepsLockPath(root);
  mkdirSync(join(root, "state"), { recursive: true });
  const deadline = Date.now() + waitMs;
  let fd = null;
  for (;;) {
    try {
      fd = openSync(path, "wx");
      break;
    } catch (cause) {
      if (cause?.code !== "EEXIST") throw cause;
      let owner = null;
      try {
        owner = JSON.parse(readFileSync(path, "utf8"));
      } catch {
        owner = null;
      }
      if (!owner || typeof owner.pid !== "number" || !pidAlive(owner.pid)) {
        // A crashed run's lock is reclaimed — never a permanently wedged hub.
        try {
          unlinkSync(path);
        } catch {
          /* an overlapping waiter reclaimed it first */
        }
        continue;
      }
      if (Date.now() >= deadline) {
        const e = new Error(
          "another tool-dependency provisioning run is in progress for this hub — no overlapping provision work; try again when it finishes.",
        );
        e.code = "E_TOOLDEPS_LOCKED";
        throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, TOOLDEPS_LOCK_POLL_MS));
    }
  }
  try {
    writeToolDepsLock(fd);
    return await fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(path);
    } catch {
      /* an overlapping waiter may already own the reclaimed lock */
    }
  }
}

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
 * @param {"engine" | "parsers" | "scheduler" | "whisper" | "python"} dependency
 * @param {{
 *   resolveFrom?: string | null,          // resolve base for the runtime's npm closure (the CLI passes the hub server's entry)
 *   resolveRuntime?: (from: string) => string, // @porchlight/agent-runtime entry
 *   resolveCore?: (from: string) => string,    // playwright-core/package.json
 *   resolveParser?: (from: string, pkg: string) => string,
 *   run?: (file: string, args: string[], options: object) => Promise<{ status: number, stderr?: string }>,
 *   pythonFetch?: (url: string) => Promise<{ ok?: boolean, status?: number, arrayBuffer: () => Promise<ArrayBuffer> }>, // the pinned Python runtime fetch seam (defaults the platform fetch) — faked in tests, zero network
 *   pythonExtract?: (archivePath: string, destDir: string) => void | Promise<void>, // the pinned Python runtime unpack seam (defaults the system tar with strip-components) — faked in tests
 *   logger?: (message: string) => void,
 *   now?: () => string,
 *   env?: Record<string, string | undefined>,
 *   lockWaitMs?: number,   // the single-flight guard's wait ceiling (default 120 s)
 * } } [seams]
 */
export async function ensureToolDependency(root, dependency, seams = {}) {
  if (!TOOL_DEPENDENCY_NAMES.includes(dependency)) {
    throw new Error(`Unknown tool dependency: ${JSON.stringify(dependency)} — the dependencies of record are ${TOOL_DEPENDENCY_NAMES.join(", ")}.`);
  }
  // The single-flight guard of record (PORCH-214): every run — the boot
  // ensure, the owner Install button, a `porchlight setup` rerun — takes
  // the per-hub lock before it touches the manifest or installs anything.
  return withToolDepsProvisionLock(root, () => ensureToolDependencyUnlocked(root, dependency, seams), {
    waitMs: seams.lockWaitMs ?? TOOLDEPS_LOCK_DEFAULT_WAIT_MS,
  });
}

async function ensureToolDependencyUnlocked(root, dependency, seams = {}) {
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

  // PORCH-218: the transcription stage — the whisper-class ONNX model is
  // pre-downloaded into the hub's model cache at provision time (the ONLY
  // outbound call on the transcription path; a turn-time transcription is
  // egress-free). The npm machinery resolves from the runtime's install
  // closure like the parsers do — re-running `porchlight setup` repairs.
  if (dependency === "whisper") {
    const cacheDir = whisperModelCacheDir(root);
    if (seams.modelPresent ? seams.modelPresent(cacheDir) : whisperModelPresent(cacheDir)) {
      log(`whisper: transcription model of record present at ${cacheDir}`);
      return save(manifest, record, { state: "ok", path: cacheDir }, root);
    }
    try {
			const moduleEntry = resolveParser(resolveFrom, TRANSFORMERS_PACKAGE);
			const transformers = seams.transformers ?? (await import(moduleEntry));
			// The v4 layout: remote downloads land under env.cacheDir/<publisher>/<model>,
			// local loads read env.localModelPath — the cache of record is BOTH.
			transformers.env.cacheDir = cacheDir;
			transformers.env.localModelPath = cacheDir;
			log(`whisper: downloading the transcription model of record (${WHISPER_MODEL_ID}) — one-time local cache fill`);
      const pipe = await transformers.pipeline("automatic-speech-recognition", WHISPER_MODEL_ID, { dtype: "q8" });
      if (typeof pipe?.dispose === "function") await pipe.dispose();
      if (!(seams.modelPresent ? seams.modelPresent(cacheDir) : whisperModelPresent(cacheDir))) {
        throw new Error("the download reported success but no model files are on disk — provisioning refuses the half-landed state");
      }
      log(`whisper ready: transcription model cached at ${cacheDir}`);
      return save(manifest, record, { state: "ok", path: cacheDir }, root);
    } catch (cause) {
      return save(manifest, record,
        {
          state: cause?.message?.includes("Cannot find module") ? "missing" : "failed",
          reason: cause?.message ?? "unknown whisper provision failure",
          path: cacheDir,
        },
        root,
      );
    }
  }

  // PORCH-229 (pair 8): the code family's Python runtime — the pinned
  // python-build-standalone install of record. One download into
  // <root>/bin/python-runtime, verified against the release's SHA256SUMS
  // before anything extracts (the never-half-lands law), then the
  // interpreter's presence is what makes the row ok. Idempotent: a present
  // interpreter no-ops; a failed row re-provisions on the next ensure.
  if (dependency === "python") {
    const runtimeDir = pythonRuntimeDir(root);
    const interpreter = pythonInterpreterPath(root);
    if (existsSync(interpreter)) {
      log("python: interpreter present");
      return save(manifest, record, { state: "ok", path: interpreter }, root);
    }
    const asset = pythonStandaloneAsset({ platform: process.platform, arch: process.arch });
    if (!asset) {
      return save(manifest, record, {
        state: "failed",
        reason: `the code family's Python runtime has no provisioned build for this machine yet (${process.platform}/${process.arch}) — the code family renders unavailable with this named reason until a build of record lands`,
      }, root);
    }
    const archivePath = join(runtimeDir, "..", `python-runtime-${asset}`);
    const pythonFetch = seams.pythonFetch ?? ((url) => globalThis.fetch(url));
    const pythonExtract = seams.pythonExtract ?? defaultPythonExtract;
    try {
      const releaseUrl = `https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_STANDALONE_TAG}`;
      log(`python: downloading the pinned Python runtime (${PYTHON_STANDALONE_VERSION}, build ${PYTHON_STANDALONE_TAG}) — one-time local install`);
      const archiveResponse = await pythonFetch(`${releaseUrl}/${asset}`);
      if (archiveResponse.ok === false) {
        throw new Error(`the Python runtime download would not answer — the pinned release asset came back not-found (HTTP ${archiveResponse.status ?? "unknown"})`);
      }
      const sumsResponse = await pythonFetch(`${releaseUrl}/SHA256SUMS`);
      if (sumsResponse.ok === false) {
        throw new Error(`the release's checksum manifest would not answer (HTTP ${sumsResponse.status ?? "unknown"}) — the runtime installs only against the checksums of record`);
      }
      const archiveBytes = Buffer.from(await archiveResponse.arrayBuffer());
      const sumsText = Buffer.from(await sumsResponse.arrayBuffer()).toString("utf8");
      const expected = expectedPythonSha256(sumsText, asset);
      const actual = createHash("sha256").update(archiveBytes).digest("hex");
      if (actual !== expected) {
        throw new Error("the Python runtime download did not verify against the release's SHA256SUMS — the fetched bytes are not the pinned build, and provisioning refuses anything unverified");
      }
      mkdirSync(runtimeDir, { recursive: true });
      writeFileSync(archivePath, archiveBytes);
      try {
        await pythonExtract(archivePath, runtimeDir);
      } finally {
        try {
          unlinkSync(archivePath);
        } catch {
          /* already gone — cleanup only */
        }
      }
      if (!existsSync(interpreter)) {
        throw new Error("the Python runtime download reported success but no interpreter is on disk — provisioning refuses the half-landed state");
      }
      log(`python ready: interpreter at ${interpreter}`);
      return save(manifest, record, { state: "ok", path: interpreter }, root);
    } catch (cause) {
      if (cause?.code === "ENOENT") {
        return save(manifest, record, {
          state: "failed",
          reason: "this machine's tar utility did not answer — the system tar is what unpacks the one-time Python runtime install, and no answer means the runtime could not land. Use the Install button on the Tools surface to retry.",
        }, root);
      }
      return save(manifest, record, {
        state: "failed",
        reason: plainReasonTail(cause?.message ?? "unknown python provision failure"),
      }, root);
    }
  }

  // parsers + engine both resolve from the runtime package's npm closure.
  let runtimeModule = null;
  try {
    runtimeModule = resolveRuntime(resolveFrom);
  } catch {
    return save(manifest, record, {
      state: dependency === "engine" ? "failed" : "missing",
      reason: "the runtime package could not resolve from the hub's install closure — use the Install button on the Tools surface to retry",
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
        reason: "the workspace's parser package(s) of record are missing from the hub's install closure — use the Install button on the Tools surface to retry",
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
 * The full-entrance provisioning `porchlight setup` runs — and, since
 * PORCH-214, the SAME function every hub boot re-runs over the manifest
 * (the boot-time ensure). Every dependency of record, in order (scheduler,
 * parsers, whisper, python, engine); provisioned rows no-op, missing or
 * failed rows re-provision.
 *
 * The setup law, per PORCH-214 (Brian, Dec 15, 2026 — "the user doesn't
 * ever hit the Tools surface and have it not installed" and "setup still
 * completes"): a failed dependency never aborts the run. The row lands its
 * named failed state with the plain reason in the manifest of record
 * (nothing half-lands), the failure is logged plainly, and the full run
 * completes — the affected families render disabled-with-reason, and a
 * re-run (setup again, the owner Install button, or the next boot's
 * ensure) is the repair path.
 *
 * @param {string} root the porchlight home root
 * @param {(message: string) => void} [logger]
 * @param {{ resolveFrom?: string | null, env?: Record<string, string | undefined>, lockWaitMs?: number, pythonFetch?: (url: string) => Promise<{ ok?: boolean, arrayBuffer: () => Promise<ArrayBuffer> }>, pythonExtract?: (archivePath: string, destDir: string) => void | Promise<void> }} [seams]
 *   The pythonFetch / pythonExtract seams fake the pinned Python runtime's
 *   download and unpack for tests — zero network, zero toolchain.
 */
export async function ensureToolDependencies(root, logger = () => {}, seams = {}) {
  const log = (message) => logger(`tooldeps: ${message}`);
  const resolveFrom = seams.resolveFrom ?? null;
  // The hub's runtime must exist before the tool dependencies can resolve
  // from its install closure; `porchlight setup` runs after the npm install
  // step has laid it down. A missing closure lands the named failed rows
  // (the repair is a re-run once the hub's npm install lands) — setup still
  // completes, the affected families render disabled-with-reason.
  if (resolveFrom && !existsSync(resolveFromFsPath(resolveFrom))) {
    const manifest = loadToolDependencyManifest(root) ?? {};
    const now = new Date().toISOString();
    const landed = saveToolDependencyManifest(root, {
      ...manifest,
      engine: { state: "failed", reason: "the hub runtime's install closure is not present yet — use the Install button on the Tools surface to retry once the hub lands", at: now },
      parsers: { state: "failed", reason: "the runtime package's parse seam could not resolve — use the Install button on the Tools surface to retry", at: now },
      whisper: { state: "failed", reason: "the runtime package's transcription stage could not resolve — the hub re-provisions it on its next boot", at: now },
      python: { state: "failed", reason: "the hub runtime's install closure is not present yet, so the pinned Python runtime did not provision — use the Install button on the Tools surface to retry once the hub lands", at: now },
      scheduler: { state: "ok", at: now },
    });
    log("tool dependency provisioning refused: the hub runtime is not installed yet — run `porchlight setup` again after the hub's npm install lands");
    log("setup completes — engine and parsers render disabled-with-reason until the repair re-run");
    return landed;
  }
  const ensureOne = async (dependency, seams) => {
    try {
      return await ensureToolDependency(root, dependency, { ...seams, resolveFrom, logger: (m) => log(m) });
    } catch (cause) {
      if (cause?.code !== "E_TOOLDEPS_LOCKED") throw cause;
      // The per-hub single-flight guard refused: another run (the boot
      // ensure, an Install click, another setup process) holds the lock.
      // Nothing half-lands and the existing rows stay untouched — log the
      // skip plainly; the re-run (or the other run's own outcome) resolves.
      log(`${dependency}: another provisioning run is in progress for this hub — ${dependency} was left untouched this run; re-run when it finishes`);
      return { state: "skipped", reason: "another provisioning run is in progress" };
    }
  };
  await ensureOne("scheduler", seams);
  await ensureOne("parsers", seams);
  await ensureOne("whisper", seams);
  await ensureOne("python", seams);
  const engine = await ensureOne("engine", seams);
  const manifest = loadToolDependencyManifest(root);
  if (engine.state !== "ok") {
    // The setup law (PORCH-214): the failure lands its named state in the
    // manifest of record and the run completes — never half-landed, never
    // a claimed success. The affected families render disabled-with-reason;
    // a re-run is the repair path.
    log(`provisioning left failed rows — ${engine.state === "failed" ? "engine" : "dependencies"} carry their named reason in the manifest; re-run \`porchlight setup\` (or the owner Install affordance) to repair`);
  } else {
    log("tool dependencies ready — states recorded in the tooldeps manifest");
  }
  return manifest;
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