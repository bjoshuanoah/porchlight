import express, { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import type { Express } from "express-serve-static-core";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSystemRouter } from "./routes/system.routes.js";
import { createSetupRouter } from "./routes/setup.routes.js";
import { SetupProgressService } from "./services/setup-progress.service.js";
import type { AssistantState, AvailabilitySummary } from "./services/setup-progress.service.js";
import { createFrontDoorRouter } from "./routes/frontdoor.routes.js";
import { createOverwatchPlaneRouter } from "./overwatch-plane.js";
import type { OverwatchHomeModule } from "./overwatch-plane.js";
import { createRecognitionPlaneRouter } from "./recognition-plane.js";
import type { RecognitionHomeModule, VisionProviderLike } from "./recognition-plane.js";
import { MAX_BODY_BYTES as RECOGNITION_BODY_LIMIT } from "@porchlight/recognition/server";
import type { FrontDoorAccountService, FrontDoorDeviceService } from "./routes/frontdoor.routes.js";
import { assembleIdentityModule, treatAvatar } from "@porchlight/identity";
import { assembleSocialModule } from "@porchlight/social";
import { assembleAgentModule } from "@porchlight/agent";
import type { AgentModuleServices } from "@porchlight/agent";
// PORCH-331: the Lux flip rows' actor detail carries Torch's hub-admin
// attribution beside the approving owner's (resolved names, never DIDs).
import { TORCH_ATTRIBUTION } from "@porchlight/agent";
import { assembleJobsModule, CONVERSATION_DESTINATION_PREFIX, destinationFamily } from "@porchlight/jobs";
import type { JobsModuleSurface } from "@porchlight/jobs";
import { assembleHomeModule, createHttpEngineAdapter, createMqttEngineConsumer, createEngineBrowse, ENGINE_DETECTIONS_PREFIX, DeviceDiscoveries, createMdnsDiscoverer, createSsdpDiscoverer, createCameraScanPipeline, MatterAdapter, createMatterController } from "@porchlight/home";
import type { DeviceAdapterManager, EngineAdapter, EngineSeamConfig, HomeModule } from "@porchlight/home";
import { TRACKED_CLASSES, extendTrackedVocabulary } from "@porchlight/overwatch";
import mqtt from "mqtt";
import { DEFAULT_WORKSPACE_UPLOAD_LIMIT_BYTES, loadConfig, saveConfig, loadToolDependencyManifest, ensureToolDependency, ensureToolDependencies, TOOL_DEPENDENCY_CONSUMERS } from "@porchlight/shared";
import { createBootTooldepsEnsure, type BootTooldepsEnsureOutcome } from "./services/tooldeps-boot.service.js";
import { createBootProjectWorkspaceSeed, type BootProjectWorkspaceSeedOutcome } from "./services/projects-seed-boot.service.js";
import { HealthService } from "./services/health.service.js";
// PORCH-305: the Big-3 connected providers' loopback callback transport —
// the hub's ONE transport layer owns every socket path.
import { connectedProviderLoopbackListener } from "./services/agent-connected-loopback.js";
import { UpdateService, npmInstaller, npmRegistry, readInstalledVersion } from "./services/update.service.js";
import { spawnMigrator } from "./services/migration.service.js";
import { ReauthService } from "./services/reauth.service.js";
import { loadVapidKeys } from "./services/push-keys.js";
import type { PorchlightConfig, StoreLike } from "@porchlight/shared";
import type { BootstrapService, BootstrapStep } from "./services/bootstrap.service.js";
import type { Probe } from "./dependencies.js";
import { createMemberChannelRegistry } from "./agent-channel.js";
import { createJobChannelRegistry } from "./jobs-channel.js";
import type { RealtimeEndpointLike, AgentChatGatewayOptions, JobsChatGatewayOptions, WorkspaceChatGatewayOptions, RosterChatGatewayOptions, TorchChatGatewayOptions, SetupChatGatewayOptions } from "./realtime-gateway.js";
import type { KeyValueBackend } from "@porchlight/agent-runtime";

/**
 * The running hub's Express app carries its assembled real-time surface so
 * the boot attaches the socket gateway exactly once, to the hub's own
 * HTTP server (PORCH-047). Undefined when social serving is disabled.
 * PORCH-165: the same boot carries the member conversation's socket seam
 * (agentChat) when the hub serves the agent conversation.
 */
export interface ExpressWithRealtime extends Express {
  realtime?: RealtimeEndpointLike;
  agentChat?: AgentChatGatewayOptions;
  /** PORCH-201: the jobs surface's socket seam (the jobs:subscribe family) when the hub serves the jobs engine. */
  jobsChat?: JobsChatGatewayOptions;
  /** PORCH-202: the workspace change socket seam (the workspace:subscribe family) when the hub serves the agent workspace. */
  workspaceChat?: WorkspaceChatGatewayOptions;
  /** PORCH-264: the migration wizard's stage-report socket seam (the roster:subscribe family) when the hub serves the agent roster. */
  rosterChat?: RosterChatGatewayOptions;
  /** PORCH-303: the Torch chat's socket seam (the torch:subscribe family) when the hub wires the Torch entity. */
  torchChat?: TorchChatGatewayOptions;
  /** PORCH-304: the setup progress channels (the setup:subscribe family) when the hub serves first-run setup. */
  setupChat?: SetupChatGatewayOptions;
  /** PORCH-194: the in-process jobs machine of record — start()/stop() by the boot and its graceful shutdown. */
  agentJobsScheduler?: { start: () => void; stop: () => void };
  /** PORCH-206: the in-process heartbeat wake machine of record — start()/stop() by the boot and its graceful shutdown. */
  agentHeartbeatScheduler?: { start: () => void; stop: () => void };
  /** PORCH-200: the hub's own provision trigger service (tests observe the route-level run's status/settling). */
  agentToolProvisionService?: {
    status(): { dependency: string; startedAt: string; finishedAt?: string; state?: string; reason?: string | null; failedRows?: Array<{ dependency: string; reason: string | null }>; running: boolean } | null;
    settling: Promise<{ dependency: string; state: string; reason: string | null; startedAt: string; finishedAt: string; failedRows?: Array<{ dependency: string; reason: string | null }> }> | null;
  };
  /** PORCH-214: the boot-time tooldeps ensure starter (the boot fires it fire-and-forget; never blocks traffic readiness). */
  bootTooldepsEnsure?: () => Promise<BootTooldepsEnsureOutcome | null>;
  /** PORCH-247: the boot-time project workspace-directory seeding starter (the retroactive pass; fire-and-forget, never blocks traffic). */
  bootProjectWorkspaceSeed?: () => Promise<BootProjectWorkspaceSeedOutcome | null>;
}

export interface ServerOptions {
  store: StoreLike | null;
  readiness: { mongo: Probe; redis: Probe } | null;
  config: PorchlightConfig;
  bootstrap: BootstrapService;
  /** Live tunnel URL; defaults to re-reading the runtime config per call. */
  hubUrl?: () => string | null;
  /** Running hub release version; defaults to the server package's own. */
  version?: string | null;
  /**
   * Hub home root (PORCH-040 update surface). The machine-local ops token
   * for `porchlight update` lives under <homeRoot>/state (0600).
   */
  homeRoot?: string | null;
  /**
   * Graceful self-restart after a successful update apply (PORCH-040) —
   * the hub's own shutdown; the supervisor respawns the new release.
   * Defaults to exiting the process.
   */
  restart?: (() => void) | null;
  /** Built SPA directory; defaults to the files copied into the published server package. */
  webRoot?: string;
  /** PORCH-019: 401 capture sink; defaults to console.log (the supervisor
   *  pipes the hub child's stdout into logs/hub.log).
   */
  log?: ((line: string) => void) | null;
  /**
   * PORCH-065: the pre-commit verification's cross-origin fetch seam for the
   * console address action (stage-1 test hook). Defaults to globalThis.fetch.
   */
  verifyFetchImpl?: typeof fetch | null;
  /**
   * PORCH-140: the overwatch plane's content seams. The plane itself stays
   * empty (nothing tracked yet); the engine pipeline — or a test — supplies
   * these. Never domain logic: the plane owns it.
   */
  overwatch?: {
    chainsProvider?: () => unknown[];
    clipsProvider?: (chain: unknown) => Array<{ cameraId: string; path: string; from: number; to: number }> | undefined;
    outagesProvider?: () => Array<{ cameraId: string; from: number; to: number }>;
  } | null;
  /**
   * PORCH-141: the People & Things plane's supply seam. The local pipeline's
   * vision provider factory is what setup provisions per stage (absent =
   * registry surfaces serve, recognition refuses closed with plain
   * language). The engine bus subscription rides the SAME detections the
   * home module's event ingest consumes; only recognition-bearing evidence
   * (a bus `reid` descriptor or a locally read `plateText`) triggers a run.
   */
  recognition?: {
    visionProviderFactory?: (() => VisionProviderLike) | null;
    providerName?: string;
  } | null;
  /**
   * Real-time event plane (PORCH-047): the Redis-backed fan-out + replay
   * window adapter, created from deps.redis by the boot. Optional —
   * tests and daemon-less runs leave it unset and the social module's
   * in-memory plane serves (an event plane is never required to run the
   * REST hub: the degrade path IS the REST reads).
   */
  eventPlane?: unknown;
  /**
   * PORCH-165: the member conversation's per-member storage seam — the
   * KeyValueBackend the conversation history rides (the runtime's
   * member:<did>:... keyed stream over the hub's own store). The boot
   * builds it over Mongo (memberKvBackend(deps.db)); tests inject an
   * in-memory backend through the SAME public option. Absent → the agent
   * module's conversation fails closed with the named E_STORE_NOT_CONFIGURED
   * state — never a fake in-memory history.
   */
  memberKvBackend?: KeyValueBackend | null;
  /**
   * PORCH-170: the engine announcement browse seam override (tests inject
   * a fake browse; production rides the real `_porchlight-engine._tcp`
   * mDNS browse). Always the owner's explicit scan — never ambient.
   */
  engineBrowse?: { size: number; scan(): Promise<{ engines: Array<{ id: string; name: string | null; host: string; port: number; health: { reachable: boolean; state: string; summary?: string | null } }>; scans: Array<{ source: string; ok: boolean; detail: string }> }> } | null;
  /**
   * PORCH-165: per-class inference providers overriding the hub's network
   * providers of record (createHubInferenceProviders over the
   * inference_endpoints collection). Contract-test seam through the SAME
   * assemble options — never a parallel injection path.
   */
  agentInferenceProviders?: Record<
    string,
    { name: string; providerClass: string; complete(request: object): Promise<{ text?: string; modelId?: string; [key: string]: unknown }> }
  > | null;
  /**
   * PORCH-192: the image family's endpoint transport override (tests
   * inject a fake fetch; production rides the hub's own transport to the
   * deployment's own inference endpoint). Contract-test seam through the
   * SAME assemble options — never a parallel injection path.
   */
  imagesFetch?: typeof fetch | null;
  /**
   * PORCH-214: the boot-time tooldeps ensure's provisioning entrance override
   * (tests inject a fake; production rides the shared ensureToolDependencies
   * — the SAME functions `porchlight setup` runs). Contract-test seam through
   * the SAME wiring — never a parallel injection path.
   */
  tooldepsEnsure?: typeof ensureToolDependencies | null;
  /**
   * PORCH-203: the device adapter registrations for the home module's
   * adapter registry (the contract-test seam through the SAME assemble
   * options — never a parallel injection path; production rides the hub's
   * own Matter adapter, which registers into the same registry). The
   * supplied registry replaces the default empty one: its adapters serve
   * every device command, state read-back, and report beside the Matter
   * adapter that still registers on top.
   */
  deviceAdapters?: DeviceAdapterManager;
}

/**
 * PORCH-142: the trained-class emission publisher (the plane's
 * publishDetection seam). A trained watchlist class asserting at the
 * camera re-rides the SAME DetectedObject family the engine's own
 * detections use (`${ENGINE_DETECTIONS_PREFIX}/+/+`, the recorder's
 * `<camera>/<cls>` shape), so the home module's event pipeline and the
 * recognition plane consume identical facts. QoS 0 fire-and-forget: a bus
 * outage degrades to the plane's detection rows, never the ingest pipe —
 * publish failures log and resolve.
 */
function createEngineDetectionPublisher(busUrl: string, log: ((line: string) => void) | null) {
  const sink = log ?? ((line: string) => console.error(line));
  const client = mqtt.connect(busUrl, { clientId: "porchlight-recognition-publish", reconnectPeriod: 5000, clean: true });
  client.on("error", (error) => sink(`[engine-publish] connection error: ${error.message}`));
  return {
    /** PORCH-170: the stale bus drains on a re-point before the new one dials. */
    close: () =>
      new Promise<void>((resolve) => {
        if (!client.connected) {
          client.end(true);
          resolve();
          return;
        }
        client.end(false, {}, () => resolve());
      }),
    publish: async (detection: { camera: string; trackId: string; cls: string; conf: number; t?: number; provider: string }): Promise<void> => {
      const topic = `${ENGINE_DETECTIONS_PREFIX}/${detection.camera}/${detection.cls}`;
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      client.publish(topic, JSON.stringify(detection), { qos: 0 }, (error) => (error ? reject(error) : resolve()));
      return promise;
    },
  };
}

const DOWN_PROBES: { mongo: Probe; redis: Probe } = {
  mongo: async () => "down",
  redis: async () => "down",
};

/**
 * The og: tag set (PORCH-079) the shared-route HTML injection carries —
 * content-free by construction (fixed template frame + network name + the
 * composed image route + the canonical link, opaque ids only).
 */
export interface OgTagSet {
  title: string;
  image: string;
  url: string;
}

/** PORCH-304: the narrowed live-endpoint projection every setup read rides.
 * Takes the agent module's live list (deliberately typed coarse across the
 * module boundary) and returns only what the setup surfaces verify against:
 * name, provider class, model ids, and the probe verdict — never an
 * address, never a credential reference. */
function liveEndpointSummaries(live: unknown): Array<{ name: string | null; providerClass: string; models: string[]; state: string; reason: string | null }> {
  if (!live || typeof live !== "object") return [];
  const endpoints = "endpoints" in live ? live.endpoints : null;
  if (!Array.isArray(endpoints)) return [];
  return endpoints.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const rec = row as Record<string, unknown>;
    const providerClass = typeof rec.providerClass === "string" ? rec.providerClass : "";
    if (!providerClass) return [];
    return [{
      name: typeof rec.name === "string" ? rec.name : null,
      providerClass,
      models: Array.isArray(rec.models) ? rec.models.filter((model): model is string => typeof model === "string") : [],
      state: typeof rec.state === "string" ? rec.state : "",
      reason: typeof rec.reason === "string" ? rec.reason : null,
    }];
  });
}

/**
 * The /api router aggregates the module routers plus the thin system routes
 * (health, bootstrap orchestration). Server performs no domain logic —
 * routes stay thin, controllers are transport-specific, services own the
 * models (inside the modules). The ledger callback is injected into the
 * module routers so bootstrap progress is recorded without any module
 * depending on the system layer.
 */
export function createServerRouter(options: ServerOptions): { api: Router; wellKnown: Router | null; realtime: unknown; ogTags: ((path: string) => Promise<OgTagSet | null>) | null; agentChat: AgentChatGatewayOptions | null; jobsChat: JobsChatGatewayOptions | null; workspaceChat: WorkspaceChatGatewayOptions | null; rosterChat: RosterChatGatewayOptions | null; torchChat: TorchChatGatewayOptions | null; setupChat: SetupChatGatewayOptions | null; workspaceServing: Router | null; jobsScheduler: { start: () => void; stop: () => void } | null; heartbeatScheduler: { start: () => void; stop: () => void } | null; agentToolProvisionService: ExpressWithRealtime["agentToolProvisionService"]; bootTooldepsEnsure: ExpressWithRealtime["bootTooldepsEnsure"]; bootProjectWorkspaceSeed: ExpressWithRealtime["bootProjectWorkspaceSeed"] } {
  const router: Router = Router();
  // PORCH-170: the assembled home module reference the front door's
  // machine-local engine connect route reads (null when home serving is off).
  let assembledHomeRef: HomeModule | null = null;
  // PORCH-240: the workspace virtual directory's origin-root serving family —
  // assigned where the agent module assembles (null when no module assembles).
  let workspaceServing: Router | null = null;
  // Auth-scoped JSON is never cacheable: a browser-conditional revalidation
  // (304) carries no body, and a member's cached read would otherwise
  // silently degrade to empty on every revisit.
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  // The tunnel URL is captured by the supervisor after the server booted, so
  // health/bootstrap surfaces re-read the runtime config instead of holding
  // a stale copy (config file stays the single source of truth).
  const hubUrl = options.hubUrl ?? readTunnelUrl(options);
  const ledger = {
    record: (step: string, detail?: { detail?: string; inviteId?: string }) =>
      options.bootstrap.record(step as BootstrapStep, detail),
    hubUrl,
    // Bootstrap-era gate: the social module reads the ledger's step statuses
    // to decide whether a bootstrap write's era is still open. Fail-closed
    // is the module's rule — an unreadable ledger reads as a closed era.
    steps: async (): Promise<{
      account?: { status: string };
      network?: { status: string };
      invite?: { status: string };
      quota?: { status: string };
    }> => {
      // PORCH-020 narrowed the flow to account + network; legacy hubs may
      // still carry invite/quota rows recorded by the older flow, so every
      // row is passed through when present and omitted when absent — the
      // module-side era gate treats an absent row as an open era.
      const doc = await options.bootstrap.load();
      const rows: {
        account?: { status: string };
        network?: { status: string };
        invite?: { status: string };
        quota?: { status: string };
      } = {};
      for (const [step, record] of Object.entries(doc.steps) as [BootstrapStep, { status: string }][]) {
        rows[step] = { status: record.status };
      }
      return rows;
    },
  };
  const hub = new HealthService(options.readiness ?? DOWN_PROBES, options.config.mode, hubUrl);
  router.use("/", createSystemRouter(hub, options.bootstrap));
  // PORCH-304: the two-path setup progress — ONE shared progress record,
  // ONE read seam. The read stays reachable pre-auth (the wizard reads it
  // before the owner signs in, exactly like the bootstrap state read);
  // every write rides the owner gate of record; the setup channels fan
  // each shared-record write live over the hub socket (no polling exists).
  const setupChannels = createMemberChannelRegistry();
  const setupChat: SetupChatGatewayOptions = {
    subscribe: async (token: string | null) => {
      const session = await identityAuth?.verifyAccessTokenWithDevice(token ?? "");
      return session?.did ? { did: session.did } : null;
    },
    unsubscribe: (channelId: string) => setupChannels.unsubscribe(channelId),
    registry: setupChannels,
  };
  // PORCH-304: the agent module's setup reads bind late — the module
  // assembles only when identity serving is on, so the read-seam thunks
  // resolve live per call; an unassembled module reads as the honest
  // "nothing of record yet" states, never a manufactured verdict.
  let setupAgentReads: {
    ownerDid: () => Promise<string | null>;
    liveEndpointRows: () => Promise<Array<{ name: string | null; providerClass: string; models: string[]; state: string; reason: string | null }>>;
    savedEndpointRows: () => Promise<Array<{ name: string | null; providerClass: string; models: string[]; verdict: string; reason: string | null }>>;
    assistant: () => Promise<AssistantState | null>;
    memberCounts: () => Promise<AvailabilitySummary | null>;
  } = {
    ownerDid: () => Promise.resolve(null),
    liveEndpointRows: () => Promise.resolve([]),
    savedEndpointRows: () => Promise.resolve([]),
    assistant: () => Promise.resolve(null),
    memberCounts: () => Promise.resolve(null),
  };
  const setupGuards = {
    verifySession: (token: string | null) =>
      identityAuth ? identityAuth.verifyAccessTokenWithDevice(token) : Promise.resolve(null),
    ownerDid: () => setupAgentReads.ownerDid(),
    // The connect-and-test gate of record: the model step records only
    // when a live endpoint of the endpoint store of record answers its
    // probe — the same store the owner console's LLM Settings surface
    // reads, never a parallel credential store.
    verifyModelConnect: async (): Promise<{ ok: boolean; detail: string | null }> => {
      const owner = await setupAgentReads.ownerDid();
      if (!owner) {
        return { ok: false, detail: "The owner identity of record is unavailable — nothing verifies while the hub has no owner." };
      }
      const rows = await setupAgentReads.liveEndpointRows();
      const ready = rows.find((row) => row.models.length > 0 && row.state === "alive");
      if (!ready) {
        return { ok: false, detail: "No tested model endpoint stands behind this hub yet — connect and test one first." };
      }
      return { ok: true, detail: `${ready.name ?? "The model endpoint"} — ${ready.providerClass} · ${ready.models[0]} — the live test passed.` };
    },
  };
  const setupProgress = new SetupProgressService({
    bootstrap: options.bootstrap,
    health: () => hub.getHealth(),
    // The public origin of record — read fresh per call from the runtime
    // config (the tunnel URL lives there); never rendered into any row.
    publicOrigin: () => hubUrl(),
    // The reachability machinery of record — the same cross-origin
    // verification the address move consults. Reads only.
    reachability: (origin: string) => (reauthService ? reauthService.verifyOrigin(origin) : Promise.reject(new Error("the reachability seam is not wired on this hub yet"))),
    // The LAN serving fact: the hub binds the LAN interface.
    lanEnabled: () => options.config.hub.host === "0.0.0.0",
    modelEndpoints: () => setupAgentReads.savedEndpointRows(),
    assistant: () => setupAgentReads.assistant(),
    availability: () => setupAgentReads.memberCounts(),
  });
  setupProgress.attach((view) => setupChannels.fanoutAll({ type: "setup.progress", ...view }));
  router.use("/setup", createSetupRouter(setupProgress, options.bootstrap, setupGuards));
  // Owner-console release/launch surface (PORCH-011 ac-4): the running
  // release identity plus the bootstrap ledger's diagnostics. Update surface
  // (PORCH-040, Brian Oct 14, 2026): the same `system` injection carries the
  // ONE shared npm-backed update service behind both owner-initiated surfaces
  // (the console's update action and `porchlight update`). Still no registry
  // polling, no background update check, no background machinery anywhere:
  // the service fetches and applies ONLY inside an owner-initiated request.
  const update = new UpdateService({
    version: options.version ?? SERVER_PACKAGE_VERSION,
    registry: npmRegistry(),
    installer: npmInstaller(),
    // PORCH-156: the update-time data migration runs the freshly installed
    // release's own runner against the hub's data before the restart. The
    // entry resolves through this process's on-disk location — npm swaps the
    // closure in place before the restart is scheduled, so it is the NEW
    // release's runner even inside the still-running prior release. Null
    // when no compiled entry sits beside this module (tsx-era dev runs), in
    // which case the boot gate on the new release is the traffic barrier.
    migrate: spawnMigrator({ entry: fileURLToPath(new URL("./index.js", import.meta.url)) }),
    opsTokenFile: options.homeRoot ? join(options.homeRoot, "state", "ops-token.json") : null,
    restart: options.restart ?? (() => process.exit(0)),
    // PORCH-296: the version gate. The fresh disk read is the restart's
    // precondition — the hub is restarted only behind an installed tree that
    // reads the named target version, and the status surface carries the
    // running-versus-installed divergence for the owner-facing displays.
    diskVersion: readInstalledVersion,
    log: options.log ?? null,
  });
  const system = {
    release: { service: "porchlight-server", version: options.version ?? SERVER_PACKAGE_VERSION },
    update,
    launch: async () => {
      const status = await options.bootstrap.status();
      return {
        resumable: status.resumable,
        lastError: status.lastError,
        steps: status.steps,
        diagnostics: status.diagnostics,
      };
    },
  };
  let wellKnown: Router | null = null;
  let frontDoor: Router | null = null;
  let ogTags: ((path: string) => Promise<OgTagSet | null>) | null = null;
  let identityModule: ReturnType<typeof assembleIdentityModule> | null = null;
  let identityAuth: {
    verifyAccessToken: (token: string) => Promise<{ did: string; sessionId: unknown } | null>;
    verifyAccessTokenWithDevice: (token: string | null) => Promise<{ did: string; sessionId: unknown; deviceId?: string } | null>;
    activeDeviceRegistration: (did: string, deviceId: string) => Promise<{ publicKeyJwk: Record<string, unknown>; [key: string]: unknown } | null>;
  } | null = null;
  let socialModule: ReturnType<typeof assembleSocialModule> | null = null;
  // PORCH-243: the late-bound agent-presence seam the social module's
  // delivery-target candidates resolve their eligibility state through —
  // the agent module assembles AFTER the social module, so the seam rides
  // a stable thunk that reads this ref live per call (unwired → the
  // candidates degrade to no claimed state, never a manufactured one).
  let agentPresenceSeam: ((dids: string[]) => Promise<Array<{ did: string; hasAgent: boolean }>>) | null = null;
  // PORCH-165: the member agent conversation's socket seam — built when the
  // agent module assembles, carried out by createServerRouter for the boot
  // to hand to the gateway.
  let agentChat: AgentChatGatewayOptions | null = null;
  // PORCH-303: the Torch chat channels — the conversation channel
  // registry's verbatim shape, keyed by the ACTOR's own DID (the owner or
  // the owner-granted delegate chatting; only that actor's sessions
  // receive their own Torch turn envelopes).
  const torchChannels = createMemberChannelRegistry();
  let torchChat: TorchChatGatewayOptions | null = null;
  // PORCH-201: the jobs surface's socket seam — the same shape, carrying
  // the job channel registry the engine's emit closure fans out through.
  let jobsChat: JobsChatGatewayOptions | null = null;
  // PORCH-202: the member workspace's socket seam — the workspace change
  // channels (the subscribe verifier and the channel registry the gateway
  // registers into).
  let workspaceChat: WorkspaceChatGatewayOptions | null = null;
  // PORCH-264: the migration wizard's socket seam — the migration stage
  // channels (the subscribe verifier and the channel registry the agent
  // module's migrationEmit closure fans out through).
  let rosterChat: RosterChatGatewayOptions | null = null;
  // PORCH-194 → PORCH-201: the jobs machine of record — the jobs engine
  // the assembly fills (the ONE scheduler of record); the return exposes
  // it (the boot starts it, the graceful shutdown stops it).
  let jobsScheduler: { start: () => void; stop: () => void } | null = null;
  // PORCH-206: the heartbeat wake's cadence machine of record — the agent
  // assembly fills it (the boot starts it, the graceful shutdown stops it).
  let heartbeatScheduler: { start: () => void; stop: () => void } | null = null;
  // PORCH-200: the route-level provision trigger's service of record — the
  // boot/tests observe the ONE run. Null without the agent assembly.
  let agentToolProvisionService: ExpressWithRealtime["agentToolProvisionService"];
  // PORCH-214: the boot-time tooldeps ensure's starter of record — the boot
  // fires it fire-and-forget after the stores are reachable. Null without
  // the agent assembly (the attempt rows ride the agent audit family).
  let bootTooldepsEnsure: ExpressWithRealtime["bootTooldepsEnsure"];
  // PORCH-247: the boot-time project workspace-directory seeding starter
  // of record — the boot fires it fire-and-forget after the stores are
  // reachable. Null without the agent assembly.
  let bootProjectWorkspaceSeed: ExpressWithRealtime["bootProjectWorkspaceSeed"];
  // PORCH-070: the member avatar plane — identity stores its rendition bytes
  // through the media pipeline's content-addressed blob store (same root,
  // same re-point) and SERVES to a member token of this hub; social
  // assembles after identity, so both adapters late-bind, and a hub running
  // identity alone refuses avatar storage plainly (never a silent no-op).
  let socialBlobs: {
    put: (key: string, bytes: Buffer) => Promise<unknown>;
    get: (key: string) => Promise<Buffer | null>;
    has: (key: string) => Promise<boolean>;
    delete: (key: string) => Promise<boolean>;
  } | null = null;
  /** The avatar store is unwired (no social serving): refuse plainly, never silently. */
  const avatarStoreDown = () => {
    const error: Error & { code?: string } = new Error("The hub's media storage isn't available, so photos can't be stored right now.");
    error.code = "E_AVATAR_UNAVAILABLE";
    return error;
  };
  interface AvatarBlobStore {
    put: (key: string, bytes: Buffer) => Promise<unknown>;
    get: (key: string) => Promise<Buffer | null>;
    has: (key: string) => Promise<boolean>;
    delete: (key: string) => Promise<boolean>;
  }
  const avatarBlobStore = (): AvatarBlobStore =>
    new Proxy({} as AvatarBlobStore, {
      get: (_target, method: string) => {
        if (method === "put") {
          return (key: string, bytes: Buffer) => (socialBlobs ? socialBlobs.put(String(key), bytes) : Promise.reject(avatarStoreDown()));
        }
        if (method === "get") return (key: string) => socialBlobs?.get(String(key)) ?? Promise.resolve(null);
        if (method === "has") return (key: string) => socialBlobs?.has(String(key)) ?? Promise.resolve(false);
        if (method === "delete") return (key: string) => socialBlobs?.delete(String(key)) ?? Promise.resolve(false);
        return undefined;
      },
    });
  /** Any member token of this hub opens the faces: identity session token, or the open turn's social membership token. */
  const avatarPerimeter = (): ((token: string | null) => Promise<{ did: string } | null>) => async (token) => {
    const identity = await identityAuth?.verifyAccessToken(token ?? "");
    const did: string | undefined | null =
      identity?.did
      ?? (await socialModule?.membershipService.verifyAccessToken(token ?? "", { surface: "avatar" }) as { session?: { did?: string }; membership?: { did?: string } } | null | undefined)?.session?.did
      ?? null;
    return did ? { did } : null;
  };
  // PORCH-065: the re-auth orchestration (system vertical). Declared before
  // the modules assemble so the identity consume-observer can late-bind to
  // it — social assembles after identity, and the reauth service needs both.
  let reauthService: ReauthService | null = null;
  if (options.store && options.config.mode.identityServingEnabled) {
    // The identity module assembles its own route → controller → service →
    // model path at its published entry; the server performs no domain logic.
    // Standards discovery surfaces (.well-known/*) mount at the host root, so
    // the app factory mounts them outside the /api prefix.
    // Identity keeps a record-only ledger: its bootstrap surface records
    // progress but carries no era gate (the gate is the social perimeter's).
    const identity = assembleIdentityModule(options.store, {
      hubUrl,
      ledger: { record: ledger.record },
      // PORCH-070: the avatar plane rides the media pipeline's blob store
      // (late-bound above — social assembles after identity) and serves to
      // any member token of this hub (identity sessions always; social
      // membership tokens once social is up).
      avatar: {
        blobs: avatarBlobStore(),
        // The serving perimeter (one verifier, both token planes): the
        // social perimeter resolves {membership, session}; the session
        // carries the did.
        verifyMemberToken: avatarPerimeter(),
      },
      // PORCH-026: second-hub identity adoption is flag-hidden (default off);
      // the runtime config flip re-enables the unchanged architecture.
      adoptionEnabled: options.config.identity.adoptionEnabled,
      // PORCH-019: 401 auth-failure capture.
      log: options.log ?? null,
      // PORCH-059: device notifications observe every owner-routed
      // device-link mint; the social push pipeline resolves downstream
      // (late-bound — social assembles after identity).
      onDeviceLinkMinted: (event) => socialModule?.pushService.notifyDeviceLink(event),
      // PORCH-065: the self-reauth grant's consumption triggers the
      // idempotent re-point, deriving the origin from the serving bind of
      // the consume request (transport-side, never owner-typed input);
      // ordinary device links flow unchanged. Late-bound — the reauth
      // service needs both modules.
      onDeviceLinkConsumed: (event: { did: string; purpose: string | null; serveOrigin?: string | null }) =>
        reauthService?.handleSelfGrantConsumed({ did: event.did, purpose: event.purpose, serveOrigin: event.serveOrigin ?? null }) ?? null,
      // PORCH-344 device recovery: every re-home mint, consumption,
      // refusal, and re-key lands exactly one audit row; the roster surfaces
      // resolve the names hub-side, never a rendered DID. Late-bound — the
      // social module (which owns the audit plane) assembles after identity.
      onRehomeEvent: async (event: { kind: "mint" | "consumed" | "refused"; linkId?: string | null; registrationId?: string | null; did?: string | null; deviceId?: string | null; mintedBy?: string | null; serveOrigin?: string | null; reason?: string | null }) => {
        const social = socialModule;
        if (!social) return null;
        // The re-home family is hub-plane work, but the owner-visible
        // activity trail is the network's of record: the row lands there
        // with the member DID (the surface resolves the name).
        const network = (await social.networkService.get()) as { _id?: string } | null;
        if (!network?._id) return null;
        const action = event.kind === "mint" ? "re_home_link_mint" : event.kind === "consumed" ? "re_home_consume" : "re_home_refused";
        return social.auditService.record({
          networkId: network._id,
          did: event.did ?? null,
          action,
          detail: {
            linkId: event.linkId ?? null,
            registrationId: event.registrationId ?? null,
            deviceId: event.deviceId ?? null,
            mintedBy: event.mintedBy ?? null,
            serveOrigin: event.serveOrigin ?? null,
            reason: event.reason ?? null,
          },
        } as never);
      },
      // PORCH-307: the /.well-known/porchlight-hub-state provider, late-bound
      // to the re-auth orchestrator (which owns the config of record — the
      // address, the instance identity, and the last transfer record).
      hubState: () => reauthService?.hubState() ?? null,
    });
    identityModule = identity;
    router.use("/identity", identity.api);
    wellKnown = identity.wellKnown;
    identityAuth = {
      verifyAccessToken: (token: string) => identity.authService.verifyAccessToken(token),
      // The session's own device (did, deviceId) — the pair a member-issued
      // home write signature verifies against (PORCH-137).
      verifyAccessTokenWithDevice: (token: string | null) => identity.authService.verifyAccessTokenWithDevice(token ?? ""),
      // The possession-proven device key (identity plane) — the social
      // founder binding copies it for write verification (PORCH-018).
      activeDeviceRegistration: (did: string, deviceId: string) => identity.authService.activeDeviceRegistration(did, deviceId),
    };
  }
  if (options.store && options.config.mode.socialServingEnabled) {
    // The social module assembles the full membership perimeter; identity is
    // referenced only by DID through the injected verifier callback — the
    // modules share zero code and the boundary check enforces it. The media
    // pipeline's content-addressed blob store roots under the hub config
    // directory (PORCH-008); its disk guard probes the same filesystem.
    socialModule = assembleSocialModule(options.store, {
      hubUrl,
      ledger,
      system,
      // PORCH-186: config is the setting of record; normalization supplies
      // the off defaults for legacy files without running a migration.
      surfaceVisibility: {
        read: async () => {
          const current = loadConfig(options.bootstrap.configDir);
          return current?.surfaceVisibility ?? { home: false, security: false };
        },
        write: async (surfaceVisibility: { home: boolean; security: boolean }) => {
          const current = loadConfig(options.bootstrap.configDir);
          if (!current) throw new Error("the hub runtime config could not be re-read for surface visibility");
          return saveConfig(options.bootstrap.configDir, { ...current, surfaceVisibility }).surfaceVisibility;
        },
      },
      verifyMemberIdToken: identityAuth ? (token: string | null) => (token ? identityAuth!.verifyAccessToken(token) : Promise.resolve(null)) : undefined,
      registeredDeviceKey: identityAuth ? (did: string, deviceId: string) => identityAuth!.activeDeviceRegistration(did, deviceId) : undefined,
      // PORCH-029: the member directory joins membership rows with the
      // identity-plane display names through this injected callback — the
      // same DI boundary shape as the two resolvers above.
      memberNames: identityModule ? (dids: string[]) => identityModule.accountService.namesFor(dids) : undefined,
      // PORCH-243: the agent-plane presence seam behind the delivery
      // candidates' eligibility state (the recipient pickers' rows carry
      // agentEnabled: enabled agent → agent-delivered; none → plain
      // notification; presence IS the enablement law). The agent module
      // assembles after this engine — the seam resolves LAZILY through
      // the module ref, live per call; unwired, the state degrades null.
      agentPresence: async (dids: string[]) => {
        const seam = agentPresenceSeam;
        if (!seam) {
          throw Object.assign(new Error("the agent presence seam is not wired on this hub — no agent module resolved the member-agent rows"), { code: "E_PRESENCE_UNWIRED" });
        }
        return seam(dids);
      },
      // PORCH-031: the owner-bind handoff mints the single-use device-link
      // grant at founder binding through the identity device service —
      // same injected-callback boundary, no identity import anywhere.
      mintOwnerDeviceLink: identityModule
        ? (did: string) => identityModule.deviceService.mintDeviceLink({ did })
        : undefined,
      // PORCH-070: the member purge calls the identity-plane avatar
      // retirement in the same cascade — the avatar set dies with the
      // account record.
      purgeAvatar: identityModule
        ? (did: string) => identityModule.avatarService.retireFor(did)
        : undefined,
      // PORCH-088: the group-avatar write rides the identity plane's
      // member-avatar ingest treatment (the same deterministic square crop
      // then compression, geometry stamps, no rectangular original
      // retained) — the media pipeline's blob store binds below through
      // the media root.
      groupAvatar: identityModule
        ? { treatImage: (bytes: Buffer, contentType: string) => treatAvatar(bytes, contentType) }
        : undefined,
      media: {
        // PORCH-054: the media root is runtime configuration — the config
        // file's media.root (set at setup, editable post-install from the
        // owner console); null keeps the hub data-directory default
        // (created by the gate: the legitimate local install). The
        // owner's edit persists through persistRoot — the config file
        // stays the single source of truth — and re-points the running
        // pipeline without moving any bytes.
        mediaRoot: options.config.media.root ?? join(options.bootstrap.configDir, "media"),
        mediaRootIsDefault: options.config.media.root == null,
        persistRoot: (root: string) => {
          const current = loadConfig(options.bootstrap.configDir);
          if (!current) {
            throw new Error("the hub runtime config could not be re-read for the media root edit");
          }
          saveConfig(options.bootstrap.configDir, { ...current, media: { ...current.media, root } });
        },
        volumePollIntervalMs: options.config.media.volumePollSeconds * 1000,
        // PORCH-044: the rendition ladder rungs are owner-readable config.
        renditions: options.config.media.renditions,
      },
      // PORCH-047: the real-time event plane (Redis-backed in the hub
      // runtime) plus the replay window from the owner-readable config.
      realtime: {
        plane: options.eventPlane ?? null,
        replayHours: options.config.realtime.replayHours,
      },
      // PORCH-059: the hub's VAPID material — generated at first run by the
      // runtime setup, held in hub server state (never committed). Every
      // push carries the same VAPID identity across restarts, so member
      // subscriptions never churn per boot. The hub origin names the VAPID
      // subject (Apple's relay rejects non-DNS subjects; push-keys.ts).
      push: {
        vapid: loadVapidKeys(
          options.homeRoot ?? null,
          options.config.hub.tunnel?.url ?? null,
          options.log ?? undefined,
        ),
      },
      // PORCH-019: 401 auth-failure capture.
      log: options.log ?? null,
    });
    router.use("/social", socialModule.api);
    // PORCH-079: the og: tag resolver behind the shared-route HTML injection —
    // transport-level only. It matches the shareable deep-link paths (the
    // post detail route and the join-link route, exactly; every other path
    // yields null and the plain SPA document serves) and asks the social og
    // service for the content-free tag set. No credentials are consulted
    // anywhere in the chain, so a credentialed member's served HTML carries
    // the identical tags (ac-4) — no personalized variant exists.
    const ogTagMatcher: Array<{ pattern: RegExp; kind: "post" | "invite" }> = [
      { pattern: /^\/posts\/([^/]+)$/, kind: "post" },
      { pattern: /^\/join\/([^/]+)$/, kind: "invite" },
    ];
    ogTags = async (path: string): Promise<OgTagSet | null> => {
      const match = ogTagMatcher.find(({ pattern }) => pattern.test(path));
      if (!match || !socialModule) return null;
      let id: string | null = null;
      try {
        id = decodeURIComponent(path.replace(match.pattern, "$1"));
      } catch {
        id = null;
      }
      if (id === null || id.length === 0) return null;
      // The live tunnel URL of record rides in as the origin fallback: the
      // og service prefers the network row's re-pointed hub URL, then this.
      return socialModule.ogService.tags({ kind: match.kind, id, origin: hubUrl() });
    };
    // PORCH-070: the identity avatar plane's byte storage binds to the
    // media pipeline's store (same content-addressed root, same re-point —
    // the owner's media-root edit moves avatar bytes exactly as it moves
    // renditions).
    socialBlobs = socialModule.blobs;
    // PORCH-054 (ac-1): the health surface names the configured media root
    // and its readiness state (ready / volume not ready) — late-bound to
    // the social module's volume status, never a stale copy.
    hub.setMediaStatus(() => socialModule!.mediaVolume.status());
  }
    if (options.store && options.config.mode.homeServingEnabled && identityAuth) {
    // PORCH-201: the shared jobs engine assembles BEFORE the agent module —
    // the agent's job tools and fire wire consume the SAME assembled surface
    // (options.jobs), so ONE engine and ONE scheduler exist in the hub.
    // The verifier is the SAME device-bound identity seam the agent module
    // receives (the REST agent surface's), and the owner gates are the
    // agent module's tool gates — the agent assembles after the engine, so
    // the gates resolve LAZILY through the contract's thunk (resolved live
    // per check, never cached): a hub that never assembled an agent module
    // refuses plainly, never a silent open gate. networkId stays null: the
    // identity plane carries no hub network id of record (the social plane's
    // network row is the only source, and its serving may be off).
    let agentModuleRef: AgentModuleServices | null = null;
    const jobsChannels = createJobChannelRegistry();
    const jobsModule: JobsModuleSurface = assembleJobsModule(options.store, {
      verifySession: (token: string | null) => identityAuth!.verifyAccessTokenWithDevice(token ?? ""),
      networkId: null,
      gates: () => agentModuleRef?.toolGateService ?? null,
      // PORCH-306: the Lux enablement seam — the ONE composed availability
      // predicate dereferenced live through the agent module holder (the
      // module assembles below; the gates-thunk posture). Unwired or
      // absent → open (the pre-enablement behavior).
      availability: async (memberId: string) => (await agentModuleRef?.luxService?.enabledFor(memberId)) ?? true,
      // PORCH-203: the Automations surface's house law — the membership
      // resolution rides the home module's authorizeMember through the
      // injected seam (the home module assembles after this engine, so the
      // seam resolves LAZILY through the module ref, live per call). A
      // non-member (a visit grantee, an anonymous call) is refused with a
      // plain reason; unwired (no home module on this hub) refuses honestly.
      authorizeHouse: async ({ did, houseId }: { did: string; houseId: string }) => {
        const home = assembledHomeRef;
        if (!home?.homeService) {
          throw Object.assign(new Error("no home module resolved this hub — the Automations house surface resolves nothing"), { code: "E_STORE_NOT_CONFIGURED" });
        }
        return home.homeService.authorizeMember({ did, homeId: houseId });
      },
      // PORCH-203: the home vertical's contract-level validation for the
      // rule builder — a device-state trigger names a device of the house
      // and a recognition trigger names its house's cameras, resolved
      // through the home module's actor seams (the device list's grant
      // scope filter and the camera refs' membership gate), never a
      // cross-module import.
      houseFacts: {
        deviceVisible: async ({ did, houseId, deviceId }: { did: string; houseId: string; deviceId: string }) => {
          const home = assembledHomeRef;
          if (!home?.deviceService) return null;
          const listed = await home.deviceService.listForActor({ did, homeId: houseId });
          const devices = Array.isArray(listed?.devices) ? listed.devices : [];
          return devices.find((device) => device?._id === deviceId) ?? null;
        },
        cameraVisible: async ({ did, houseId, cameraRef }: { did: string; houseId: string; cameraRef: string }) => {
          const home = assembledHomeRef;
          if (!home?.cameraService) return null;
          const listed = await home.cameraService.listRefsForActor({ did, homeId: houseId });
          const cameras = Array.isArray(listed?.cameras) ? listed.cameras : [];
          return cameras.find((camera) => camera?.engineCameraId === cameraRef || camera?._id === cameraRef) ?? null;
        },
      },
      // PORCH-201: the live-events seam — the engine's emit closures fan out
      // through the job channel registry of record: the owner's own socket
      // channels (fanout keyed by the envelope's ownerId) plus every
      // all-jobs scoped channel (the Automations surface, PORCH-203).
      emit: (envelope) => {
        jobsChannels.fanout(envelope.ownerId, envelope);
        jobsChannels.fanoutAll(envelope);
      },
      // PORCH-204: the delivery law's seams. The delivery resolver runs
      // after every run verdict: the recipient agent's structured-context
      // delivery turn rides the agent module's trigger-envelope machinery
      // (resolved LIVE — the agent module assembles after this engine, the
      // gates-thunk posture), the plain notification rides the social
      // module's push send pipeline (master switch, per-event toggle, live
      // membership resolved per member at send time; the `jobResult` event
      // class is the delivery law's plain route), and the channel switch's
      // post write rides the automation-attributed post seam (no implicit
      // destination — `timeline` names the origin network's timeline, a
      // group id names the channel). Running agent ≠ delivering agent by
      // design: routing resolves per recipient, never per job.
      deliverTurn: ({ did, job, run, instruction }: { did: string; job: Record<string, unknown>; run: Record<string, unknown> | null; instruction: string }) => {
        if (!agentModuleRef?.conversationService) {
          throw Object.assign(new Error("the delivery turn seam is not wired on this hub — no agent module resolved the recipient's turn machinery"), { code: "E_DELIVERY_TURN_UNWIRED" });
        }
        const jobId = typeof job._id === "string" ? job._id : "";
        const jobKind = typeof job.kind === "string" ? job.kind : null;
        const schedule = job.schedule != null && typeof job.schedule === "object" && !Array.isArray(job.schedule) ? job.schedule : null;
        const action = job.action != null && typeof job.action === "object" && !Array.isArray(job.action) ? job.action : null;
        const firedAt = typeof run?.firedAt === "string" ? run.firedAt : null;
        return agentModuleRef.conversationService.scheduledTurn({
          did,
          jobId,
          conversationId: null,
          instruction,
          firedAt,
          jobKind,
          schedule,
          action,
        });
      },
      notify: ({ networkId, targetDids, excerpt }: { networkId: string; targetDids: string[]; excerpt: string | null }) => {
        if (!socialModule?.pushService) {
          throw new Error("the social module's push send pipeline is not wired on this hub — no plain notification resolves");
        }
        return socialModule.pushService.notify({ networkId, type: "jobResult", targetDids, excerpt });
      },
      post: async ({ job, destination, text }: { job: Record<string, unknown>; run: Record<string, unknown> | null; destination: string; text: string }) => {
        const automationRef = typeof job._id === "string" ? job._id : null;
        const authorDid = typeof job.ownerId === "string" ? job.ownerId : null;
        // PORCH-242: the conversation family — "conversation:<sessionId>"
        // writes the delivered post into that conversation the member is
        // part of, through the agent module's own seam (the automation-
        // attributed entry of record); no conversation write rides the
        // post pipeline, and an unwired agent module refuses honestly.
        const family = destinationFamily(destination);
        if (family === "conversation") {
          if (!agentModuleRef?.conversationService) {
            throw new Error("the conversation delivery seam is not wired on this hub — no agent module resolved the member's conversations");
          }
          if (!authorDid) {
            throw new Error("no acting member scope resolved this hub — the conversation post resolves nothing");
          }
          if (automationRef == null) {
            throw new Error("the job of record carries no id — the delivered post cannot attribute itself");
          }
          const sessionId = (destination ?? "").slice(CONVERSATION_DESTINATION_PREFIX.length).trim();
          const delivered = await agentModuleRef.conversationService.deliverPost({
            did: authorDid,
            sessionId,
            text,
            automationRef,
          });
          const entryId = typeof delivered?.entry?._id === "string"
            ? delivered.entry._id
            : typeof delivered?.entry?.id === "string" ? delivered.entry.id : null;
          return { postId: entryId };
        }
        if (!socialModule?.postService) {
          throw new Error("the social module's post pipeline is not wired on this hub — no channel post resolves");
        }
        const networkId = typeof job.networkId === "string" && job.networkId ? job.networkId : (await socialModule.networkService.get())?._id ?? null;
        if (!networkId || !authorDid) {
          throw new Error("no origin network of record or acting member scope resolved this hub — the channel post resolves nothing");
        }
        const created = await socialModule.postService.createFromAutomation({
          networkId,
          did: authorDid,
          text,
          groupId: destination === "timeline" ? null : destination,
          automationRef,
        });
        const postId = typeof created.post?._id === "string" ? created.post._id : null;
        return { postId };
      },
      resolveNetworkId: async () => {
        return (await socialModule?.networkService?.get())?._id ?? null;
      },
    });
    jobsChat = {
      subscribe: async (token: string | null) => {
        const session = await identityAuth!.verifyAccessTokenWithDevice(token ?? "");
        return session?.did ? { did: session.did } : null;
      },
      unsubscribe: (channelId: string) => jobsChannels.unsubscribe(channelId),
      registry: jobsChannels,
    };
    // PORCH-201: the module's api router declares its own /jobs namespaced
    // subpaths (the landed routes.js of record), so the hub mounts it at
    // the /api root — the mounted hub surface is /api/jobs (never a doubled
    // /api/jobs/jobs), exactly the REST vertical the drawer and Automations
    // compose against.
    router.use("/", jobsModule.api);
    // PORCH-203: the Automations surface mounts beside it at the /api root
    // — the mounted hub surface is /api/automations (the owner-gated,
    // house-scoped rule builder over the ONE engine).
    router.use("/", jobsModule.automationsApi);
    // PORCH-137: the home module assembles after identity on the same
    // injected-callback boundary — the device-bound identity plane is the
    // only auth surface (no new passwords, emails, or vendor auth), and the
    // hub side enforces home scope on every read and command. The bus
    // subscription seam rides the module's onDeviceEvent injection; the
    // engine's detection/entity events feed automations from there.
    // PORCH-139: the engine bridge seam builds from the runtime config of
    // record — unwired config assembles a fail-closed bridge.
    // PORCH-170: the seam is LIVE. The pairing write re-points config.engine
    // after boot, and every engine consumer re-resolves per call — the
    // no-restart law (the pair flow reports connected while the hub runs).
    // The MQTT detection-bus consumers are rebuilt on a re-point, stale
    // clients draining first so a replaced bus never keeps feeding.
    const engineConfigDir = options.bootstrap.configDir;
    const ENGINE_SEAM_NULL = { baseUrl: null, busUrl: null, secret: null, statusUrl: null };
    const readEngineConfigFile = (): PorchlightConfig | null => {
      try {
        return loadConfig(engineConfigDir);
      } catch {
        return null;
      }
    };
    const readEngineConfig = (): EngineSeamConfig =>
      readEngineConfigFile()?.engine ?? (options.config.engine as EngineSeamConfig) ?? { ...ENGINE_SEAM_NULL };
    const engineAdapterCache = new Map<string, EngineAdapter>();
    const engineProvider = (): EngineAdapter | null => {
      const cfg = readEngineConfig();
      if (!cfg.baseUrl || !cfg.secret) return null;
      const key = `${cfg.baseUrl}|${cfg.secret}`;
      let adapter = engineAdapterCache.get(key);
      if (!adapter) {
        adapter = createHttpEngineAdapter({ baseUrl: cfg.baseUrl });
        engineAdapterCache.set(key, adapter);
      }
      return adapter;
    };
    const engineSecretProvider = (): string | null => readEngineConfig().secret ?? null;
    const engineBus = {
      homeHandler: null as ((detection: Record<string, unknown>) => Promise<unknown>) | null,
      homeConsumer: null as { status(): Record<string, unknown>; close(): Promise<void> } | null,
      recognition: null as ((busUrl: string | null) => Promise<void>) | null,
    };
    const onEngineEvent = (handler: (detection: Record<string, unknown>) => Promise<unknown>) => {
      engineBus.homeHandler = handler;
      const busUrl = readEngineConfig().busUrl;
      if (busUrl) {
        engineBus.homeConsumer = createMqttEngineConsumer({
          url: busUrl,
          log: options.log ?? undefined,
          onEvent: handler,
        });
      }
      return null;
    };
    // The re-wire of record behind the pairing write (the config seam's
    // write callback): home consumer first, then the recognition plane's
    // publisher + subscription bus (registered by the recognition block).
    let rewireEngineBus: (engine: EngineSeamConfig) => Promise<void> = async () => {};
    const engineConfigSeam = {
      read: (): EngineSeamConfig => readEngineConfig(),
      write: async (engine: EngineSeamConfig | null): Promise<EngineSeamConfig> => {
        const current = readEngineConfigFile() ?? options.config;
        const merged: PorchlightConfig = { ...current, engine: { ...ENGINE_SEAM_NULL, ...(engine ?? {}) } };
        const saved = saveConfig(engineConfigDir, merged);
        await rewireEngineBus(saved.engine ?? { ...ENGINE_SEAM_NULL });
        return saved.engine ?? { ...ENGINE_SEAM_NULL };
      },
    };
    // The CLI fallback's actor resolution (PORCH-170): the hub's own owner
    // (the identity plane's account of record) and their first home — the
    // machine-local ops token already authenticated the operator, so the
    // pairing flow treats the actor as authenticated.
    let assembledHome: HomeModule | null = null;
    const engineMachineOwner = async (): Promise<{ did: string; homeId: string } | null> => {
      if (!identityModule || !assembledHome) return null;
      const account = (await identityModule.accountService.get()) as { did?: string } | null;
      if (!account?.did) return null;
      const homes = (await assembledHome.homeService.homesForActor({ did: account.did })) as Array<{ homeId?: string; _id?: string }>;
      const homeId = homes[0]?.homeId ?? homes[0]?._id ?? null;
      return homeId ? { did: account.did, homeId: String(homeId) } : null;
    };
    // PORCH-161: discovery-first device onboarding — the hub builds the
    // LAN scan sources of record at the transport layer: the DNS-SD browse
    // (Matter commissioning candidates first-class, HomeKit, ESPHome) and
    // the SSDP M-SEARCH. Scanning only ever runs on the owner's explicit
    // scan request (LAN-first by construction), and a fleet of hub adapters
    // can add its own protocol scans through the adapter seam.
    const discoveries = new DeviceDiscoveries({});
    discoveries.register(createMdnsDiscoverer());
    discoveries.register(createSsdpDiscoverer());
    // PORCH-185: the Matter controller and its fabric live on the hub. The
    // adapter owns commissioning and all later LAN exchanges; the app only
    // submits the owner's one-time code to that operation.
    const matterAdapter = new MatterAdapter({
      controller: () => createMatterController({ storagePath: join(options.homeRoot ?? options.bootstrap.configDir, "matter") }),
    });
    // PORCH-185 (commissioning progress): each hub-side phase rides the hub's
    // live event channel as an ephemeral control-plane envelope
    // (broadcastControl — live only, never the content replay log). The app
    // renders progress in family language and learns the outcome from the
    // confirm call itself; it performs no network exchange either way, so a
    // session arriving through the front tunnel watches the identical hub
    // operation (the hub is the network actor, enforcement source-blind).
    const matterProgress = async ({ homeId, candidate, phase, at }: {
      homeId?: string; candidate?: { _id?: string; name?: string | null; vendor?: string | null }; phase: string; at?: string;
    }) => {
      const network = (await socialModule?.networkService.get()) as { _id?: string } | null;
      if (!network?._id) return;
      await socialModule!.realtimeService.broadcastControl(String(network._id), {
        type: "matter.commission.progress",
        content: {
          homeId: String(homeId ?? ""),
          candidateId: String(candidate?._id ?? ""),
          name: candidate?.name ?? null,
          vendor: candidate?.vendor ?? null,
          phase,
        },
        createdAt: at ?? new Date().toISOString(),
      });
    };
    // PORCH-160: camera-class discovery of record — ONVIF device discovery
    // first-class (WS-Discovery probe), the camera-class mDNS/SSDP
    // advertisements, and the RTSP-class probe of the discovered hosts.
    // Scanning rides the owner's explicit add-camera request (LAN-first by
    // construction) and never takes an owner-typed stream URL.
    const cameraDiscoveries = createCameraScanPipeline();
    const homeModule = assembleHomeModule(options.store, {
      verifySession: (token: string | null) => identityAuth!.verifyAccessTokenWithDevice(token ?? ""),
      registeredDeviceKey: (did: string, deviceId: string) => identityAuth!.activeDeviceRegistration(did, deviceId),
      orgId: () => null,
      // PORCH-138: the grant flow's identity-plane facts — grants ride the
      // EXISTING identity (resolveIdentity, never a mint), family grants
      // resolve through the family organizer (identity plane), all through
      // injected callbacks: the home module never imports identity.
      identityFacts: {
        resolveIdentity: (did: string) => identityModule!.accountService.resolveByDid(did),
        familyById: (familyId: string) => identityModule!.familyService.familyById(familyId),
        familiesForMember: (did: string) => identityModule!.familyService.familiesForMember(did),
      },
      // PORCH-139: the engine bridge seam from the config of record.
      // PORCH-170: live resolution — the pairing write re-points it, no
      // restart; the pairing flow rides the module with the hub-built
      // browse + config seam and the machine-local CLI actor resolution.
      engineProvider,
      engineSecretProvider,
      enginePairing: {
        browse: options.engineBrowse ?? createEngineBrowse(),
        engineConfig: engineConfigSeam,
        machineOwner: engineMachineOwner,
      },
      onEngineEvent,
      // PORCH-203: the transport-level device adapter registry override
      // (contract-test seam through the SAME assemble options; when
      // supplied its registry serves the device commands and read-backs
      // beside the Matter adapter that still registers on top).
      ...(options.deviceAdapters ? { adapters: options.deviceAdapters } : {}),
      // PORCH-203: the device-state seam of record — every CONFIRMED
      // device-attribute change fans to the shared jobs engine's
      // device-state rules (the matching active rules fire through the
      // ONE fireEvent path; the engine's refusal or a gate flip never
      // blocks the state write, and the engine seam resolves live).
      onDeviceStateChange: (event: { homeId?: string | null; deviceId?: string | null; attribute?: string | null; value?: unknown; at?: string | null }) =>
        jobsModule.engine.fireDeviceState({
          homeId: typeof event?.homeId === "string" ? event.homeId : null,
          deviceId: typeof event?.deviceId === "string" ? event.deviceId : null,
          attribute: typeof event?.attribute === "string" ? event.attribute : null,
          value: event?.value ?? null,
          at: typeof event?.at === "string" ? event.at : null,
        }),
      // PORCH-203: the home-event fan-out — a freshly CREATED detection
      // event (the dedup window's opening) resolves the shared jobs
      // engine's recognition rules against the camera ref and tracked
      // class of record.
      onHomeEvent: (event: { homeId?: string | null; cameraRef?: string | null; cls?: string | null; at?: string | null }) =>
        jobsModule.engine.fireRecognition({
          homeId: typeof event?.homeId === "string" ? event.homeId : null,
          cameraRef: typeof event?.cameraRef === "string" ? event.cameraRef : null,
          cls: typeof event?.cls === "string" ? event.cls : null,
          at: typeof event?.at === "string" ? event.at : null,
        }),
      // PORCH-161: the discovery seam implementations.
      discoveries,
      matterAdapter,
      // PORCH-185: the hub's own commissioning progress publisher (the
      // live event channel of record).
      matterProgress,
      // PORCH-160: the camera-class scan pipeline.
      cameraDiscoveries,
      log: options.log ?? null,
    });
    router.use("/home", homeModule.api);
    // PORCH-170: the assembled module is now reachable for the machine-local
    // CLI actor resolution, and the pairing write's bus re-wire is live.
    assembledHome = homeModule as HomeModule;
    assembledHomeRef = assembledHome;
    rewireEngineBus = async (engine: EngineSeamConfig): Promise<void> => {
      if (engineBus.homeConsumer) {
        const stale = engineBus.homeConsumer;
        engineBus.homeConsumer = null;
        try {
          await stale.close();
        } catch {
          /* a half-drained stale client never blocks the re-point */
        }
      }
      const busUrl = engine?.busUrl ?? null;
      if (engineBus.homeHandler && busUrl) {
        engineBus.homeConsumer = createMqttEngineConsumer({
          url: busUrl,
          log: options.log ?? undefined,
          onEvent: engineBus.homeHandler,
        });
      }
      await engineBus.recognition?.(busUrl);
      (options.log ?? ((line: string) => console.log(line)))(
        `[engine] connection of record re-pointed — the bridge re-resolves live (${busUrl ? "detection bus attached" : "no detection bus on the connection"})`,
      );
    };
    // PORCH-148: the agent module's model-profile machinery mounts under the
    // hub's JSON /api prefix on the SAME identity perimeter — the device-bound
    // identity plane verifies every session, the hub-admin fact resolves
    // through the identity module's first account (the hub's admin of
    // record), and the family facts the parental narrowing composes against
    // ride the identity family organizer through injected callbacks (the
    // agent module never imports identity — CI-enforced boundary).
    // PORCH-165: the conversation's channel registry of record is created
    // right here, by the gateway wiring: the agent module fans out live
    // turns through it (conversationEmit), the gateway options register/
    // clean up channels in it, and the verify rides the SAME device-bound
    // identity verifier the REST agent surface uses.
    const agentChannels = createMemberChannelRegistry();
    // PORCH-202: the workspace change channels of record — the member
    // workspace's live fan-out registry keyed by the member's own DID,
    // the exact shape the conversation channels ride. The agent module's
    // workspaceEmit fans out through it; the gateway registers each
    // verified workspace subscription into it.
    const workspaceChannels = createMemberChannelRegistry();
    // The socket seam (the conversation/jobs seam's verbatim shape): the
    // subscribe verbatim-verifies the device-bound identity token; the
    // registry unsubscribe is the disconnect cleanup of record.
    workspaceChat = {
      subscribe: async (token: string | null) => {
        const session = await identityAuth!.verifyAccessTokenWithDevice(token ?? "");
        return session?.did ? { did: session.did } : null;
      },
      unsubscribe: (channelId: string) => workspaceChannels.unsubscribe(channelId),
      registry: workspaceChannels,
    };
    // PORCH-264: the migration stage channels of record — the wizard
    // family's live fan-out registry keyed by the ACTOR's did (the owner
    // who runs the owner-gated import; only the owner's own channels
    // receive their own runs' envelopes), the exact shape the conversation
    // channels ride. The agent module's migrationEmit fans out through
    // it; the gateway registers each verified roster subscription into it.
    const rosterChannels = createMemberChannelRegistry();
    // The socket seam (the conversation/jobs seam's verbatim shape): the
    // subscribe verbatim-verifies the device-bound identity token; the
    // registry unsubscribe is the disconnect cleanup of record.
    rosterChat = {
      subscribe: async (token: string | null) => {
        const session = await identityAuth!.verifyAccessTokenWithDevice(token ?? "");
        return session?.did ? { did: session.did } : null;
      },
      unsubscribe: (channelId: string) => rosterChannels.unsubscribe(channelId),
      registry: rosterChannels,
    };
    // PORCH-181: the send/stop seams reference the conversation service the
    // assemble below builds — a late-bound holder (the gateway options are
    // built before the module's services exist).
    const conversationSeam: { converse?: (input: { did: string; text: string; session?: string | null; guided?: boolean; attachment?: { path: string } | null; timezone?: string | null }) => Promise<object>; stopTurn?: (did: string, session?: string | null) => object } = {};
    agentChat = {
      subscribe: async (token: string | null) => {
        const session = await identityAuth!.verifyAccessTokenWithDevice(token ?? "");
        return session?.did ? { did: session.did } : null;
      },
      unsubscribe: (channelId: string) => agentChannels.unsubscribe(channelId),
      registry: agentChannels,
      // The socket plane of record (PORCH-181): the send opens the turn
      // (or queues a pending-steer when a turn runs); the ack carries only
      // acceptance or the steer fact — the settled turn NEVER rides the
      // ack, never an HTTP response body.
      send: async ({ did, text, session, guided, attachment, timezone }: { did: string; text: string; session?: string | null; guided?: boolean; attachment?: { path: string } | null; timezone?: string | null }) => {
        if (typeof conversationSeam.converse !== "function") {
          return { ok: false, code: "E_AGENT_CHAT_UNAVAILABLE", message: "The agent conversation is not available on this hub." };
        }
        const result = await conversationSeam.converse({ did, text, session, guided, attachment, timezone });
        // A service fail object (E_VALIDATION, E_AGENT_REQUIRED, the named
        // degradation) acks as the named refusal — the transport maps it,
        // never a silent drop.
        if (result && typeof result === "object" && "code" in result && typeof result.code === "string") {
          return { ok: false, code: result.code, message: "message" in result && typeof result.message === "string" ? result.message : "Refused." };
        }
        // The steer fact rides the ack; a settled turn NEVER does.
        if (result && typeof result === "object" && "steered" in result && result.steered === true) {
          return { steered: true, turnId: "turnId" in result ? result.turnId : null, session: "session" in result ? result.session : null };
        }
        return { ok: true };
      },
      // The member's stop through the conversation abort seam (PORCH-181);
      // PORCH-236: the conversation of record rides the stop so parallel
      // conversations address their own turns.
      stop: (did: string, session?: string | null) => {
        if (typeof conversationSeam.stopTurn !== "function") return { stopped: false };
        return conversationSeam.stopTurn(did, session ?? null);
      },
    };
    // PORCH-189: the tool-dependency state provider of record — runtime
    // setup's provisioning manifest, re-probed at read time (each dependency's
    // file path must still exist: a removed binary renders its families'
    // disabled states with the plain reason, never a stale copy). PORCH-200:
    // the pair-7 read vocabulary — provisioned | missing | failed with the
    // reason and the provisioned-at stamp; a hub whose runtime setup never
    // landed a manifest reports every dependency of record missing (the
    // honest not-yet-provisioned state the Tools surface renders with the
    // Install affordance).
    const toolDependencyStates = async (): Promise<Array<{ toolKey: string; dependency: string; state: "provisioned" | "missing" | "failed"; reason: string | null; installedAt: string | null }>> => {
      const manifest = loadToolDependencyManifest(options.bootstrap.configDir) ?? {};
      const rows: Array<{ toolKey: string; dependency: string; state: "provisioned" | "missing" | "failed"; reason: string | null; installedAt: string | null }> = [];
      // Every dependency of record reports — a dependency with no manifest
      // row yet is the honest not-yet-provisioned state, never a
      // provisioned-by-absence claim.
      for (const [dependency, toolKeys] of Object.entries(TOOL_DEPENDENCY_CONSUMERS)) {
        const raw = (manifest as Record<string, { state?: string; path?: string; reason?: string | null; at?: string | null }>)[dependency];
        const provisioned = raw?.state === "ok" && (!raw.path || existsSync(raw.path));
        const state: "provisioned" | "missing" | "failed" = provisioned ? "provisioned" : raw?.state === "failed" ? "failed" : "missing";
        const reason = provisioned ? null
          : raw?.state === "failed"
            ? raw?.reason ?? `${JSON.stringify(dependency)} provisioning failed — use the Install button to retry.`
            : raw?.path
              ? `The provisioned ${dependency} is not present where runtime setup installed it — use the Install button to re-provision.`
              : `${JSON.stringify(dependency)} has not been provisioned yet — use the Install button on the Tools surface.`;
        for (const toolKey of toolKeys) {
          rows.push({ toolKey, dependency, state, reason, installedAt: provisioned ? raw?.at ?? null : null });
        }
      }
      return rows;
    };

    // PORCH-303: the hub-admin fact of record for Torch — the identity
    // owner account's DID (the same equality the admin surfaces resolve),
    // resolved live per read.
    const torchOwnerDid = async (): Promise<string | null> => {
      const account = await identityModule?.accountService.get();
      const did: unknown = account && typeof account === "object" && "did" in account ? account.did : null;
      return typeof did === "string" ? did : null;
    };

    const agentModule = assembleAgentModule(options.store, {
      verifySession: (token: string | null) => identityAuth!.verifyAccessTokenWithDevice(token ?? ""),
      adminFacts: {
        isAdmin: async (did: string) => {
          const account = (await identityModule!.accountService.get()) as { did?: string } | null;
          return Boolean(account && account.did === did);
        },
      },
      familyFacts: {
        familiesForMember: (did: string) => identityModule!.familyService.familiesForMember(did),
        // PORCH-196 (pair 3): the household standing-context block's
        // family resolve beside the identity line — the actor's own
        // households by holding role (designated parent, governed member,
        // or the administering creator — PORCH-310), resolved fresh
        // per turn.
        familiesForActor: (did: string) => identityModule!.familyService.familiesForActor(did),
      },
      // PORCH-169: the removal guardrail's plain-language refusals ride the
      // SAME identity-plane name resolver the member directory reads through
      // (member names, never DIDs).
      memberNames: identityModule ? (dids: string[]) => identityModule.accountService.namesFor(dids) : undefined,
      // PORCH-211 (pair 9, ac-2/ac-3): the member-record timezone of record
      // through the identity account service — the profile's timezone
      // system key and every per-turn composition resolve it live (the
      // single timezone source; identity consumed, never imported).
      memberTimezones: identityModule ? (dids: string[]) => identityModule.accountService.timezonesFor(dids) : undefined,
      // PORCH-187: owner roster identity projection through the identity service.
      // PORCH-333 (Brian's Jan 1, 2027 live-hub report): the agent roster
      // renders ACTIVE members only — a member whose household access this
      // hub revoked (the social membership vertical's state) never loads
      // on the page. The state rides the ONE membership read through the
      // server's OWN composition of the wired modules (identity consumed,
      // never imported; no second read path): a DID carrying a revoked
      // membership and no active one drops; absence of the fabric keeps
      // the identity rows standing (fail-open, nothing invented).
      memberRoster: identityModule
        ? async () => activeMemberRoster(
            await identityModule!.accountService.memberRoster(),
            socialModule?.membershipService
              ? (await socialModule.membershipService.listMembers({})) as Array<{ did?: string | null; state?: string | null }>
              : [],
          )
        : undefined,
      // PORCH-149: the MCP-for-the-home tool registry rides the home
      // module's OWN service verticals through its session-free actor seams
      // (toolSurface) — the same callables the UI routes resolve into, no
      // hidden API, no new authorization pathway: every tool call
      // re-enforces the member's authorizeMember verdicts live. The
      // delegation law is enforced hub-side by the agent module's registry.
      homeSurface: homeModule.toolSurface,
      // PORCH-165/PORCH-187: the per-member storage seam — the boot hands
      // over `memberKvBackend(deps.db)`; conversation history and migration
      // landing share this namespace, and absence makes each path fail closed.
      // The live fan-out still rides the SAME registry the gateway registers
      // channels into. `agentInferenceProviders` rides the SAME public
      // assemble options (test seam, never a parallel injection path).
      memberBackend: options.memberKvBackend ?? null,
      migrationBackend: options.memberKvBackend ?? null,
      conversationEmit: (did: string, envelope: unknown) => agentChannels.fanout(did, envelope),
      // PORCH-306: the Lux enablement fan-out — every owner/member flip
      // emits { type: "lux.changed" } to the roster channel so the merged
      // governance roster and the Lux & AI Settings re-render live (the
      // socket law: events, never polling).
      onLuxChange: (envelope: unknown) => rosterChannels.fanoutAll(envelope),
      // PORCH-329: the connect completion's fan-out — the connected
      // providers' service emits ONE member-safe
      // `connected-provider.completed` envelope (the connection, the
      // provider, and the row fields the surface renders; never a token or
      // secret) after the exchange lands, and this hub's EXISTING roster
      // channel registry carries it to every connected client — any open
      // connect surface re-renders the row live, no refresh, no navigation,
      // no page load, no polling.
      onConnectedChange: (envelope: unknown) => rosterChannels.fanoutAll(envelope),
      // PORCH-207: the settled agent-entry notification seam — the general
      // agent-message law rides the social module's push pipeline from ONE
      // emission point (the conversation service's settle), late-bound here
      // exactly like the device-link mint observer (module law: the agent
      // module imports nothing social).
      notifyAgentEntry: async ({ did, sessionId, entryId, source, jobId: _jobId, text }: { did: string; sessionId: string; entryId: string | null; source: string | null; jobId: string | null; text: string }) => {
        const push = socialModule?.pushService;
        if (!push) return;
        // Active-view suppression (Brian, Dec 15, 2026), evaluated AT THE
        // EMISSION SEAM — never a settings field. The session-active fact of
        // record hub-side is the member's live conversation channel: the
        // app-scope conversation socket (subscribed the moment the app opens
        // with an open identity session, agent-chat.js / main.jsx), cleaned
        // up on disconnect. While that channel is live, a CONVERSATIONAL
        // reply raises no notification (live back-and-forth never chimes per
        // message); leaving the app drops the channel and re-arms the law.
        // The job/delivery exception never suppresses: a scheduled job's
        // reply (the trigger envelope law) and a delivery-law result resolve
        // their row on EVERY settled arrival — source "jobs-engine".
        if (source !== "jobs-engine" && agentChannels.count(did) > 0) return;
        const networkId = (await socialModule?.networkService?.get())?._id ?? null;
        if (!networkId) return;
        // The copy names the agent (the member's agent entity of record);
        // an unresolved name composes the bare platform line — never
        // invented, never a membership attribution ("Your agent …").
        let agentName: string | null = null;
        try {
          const agent = await agentModuleRef?.memberAgentService?.forMember?.(did);
          agentName = agent?.name ?? null;
        } catch { agentName = null; }
        // entryId is the settled entry's id — the emission idempotency key:
        // a second evaluation of the same settled entry never re-fires.
        await push.notify({
          networkId,
          type: "agentMessage",
          targetDids: [did],
          sessionId: sessionId ?? null,
          agentName,
          excerpt: typeof text === "string" && text.trim() ? text : null,
          noticeKey: entryId ?? null,
        });
      },
      // PORCH-202: the workspace fan-out — one change envelope per jailed
      // write/delete through the workspace channel registry (the drawer's
      // no-refresh law).
      workspaceEmit: (did: string, envelope: unknown) => workspaceChannels.fanout(did, envelope),
      // PORCH-305: the Big-3 connected providers' loopback callback
      // transport of record — the hub's ONE transport layer owns the socket
      // path; the agent module's connect flow binds nothing itself
      // (boundary law PORCH-189). PORCH-311: the seam also carries the
      // hub's own served origin of record (the front-tunnel URL, re-read
      // fresh per call) so the redirect resolves from the hub's own origin
      // configuration wherever the provider's verified contract accepts a
      // hosted origin.
      connectedProvidersSeam: { listener: connectedProviderLoopbackListener, publicOrigin: hubUrl },
      // PORCH-264: the migration's own stage reporting — one envelope per
      // real import stage transition through the roster channel registry
      // (the wizard's no-polling law; routing key = the ACTOR's did, so
      // only the owner's own channels carry their own runs).
      migrationEmit: (did: string, envelope: unknown) => rosterChannels.fanout(did, envelope),
      // PORCH-189: the managed egress path — the hub's own origins of record
      // (the local serving origin + the captured tunnel URL) ride the
      // service's hub-origin guard; the hub never reaches itself or its LAN
      // through the member agent's web tools.
      egressSelfOrigins: hubSelfOrigins(options.config, options.bootstrap.configDir),
      // PORCH-190: the hub-configurable workspace root of record — the
      // workspace's OWN storage configuration (its own guard tests ride
      // the storage-separation law); the hub data directory default.
      workspaceRoot: options.config.workspace?.root ?? join(options.bootstrap.configDir, "workspace"),
      // PORCH-189: the tool-dependency state provider of record — runtime
      // setup's provisioning manifest, re-probed at read time (the owner
      // gate never claims a tool that cannot run).
      toolDependencies: toolDependencyStates,
      // PORCH-200: the owner Tools surface's provisioning trigger — the hub's
      // own runtime-setup provisioning functions (the SAME functions
      // `porchlight setup` runs from shared), invoked in-process for ONE
      // dependency at a time. Resolution rides this hub's own install
      // closure; the module adds the single-flight guard and the audit rows.
      provisionToolDependency: (dependency: string) =>
        ensureToolDependency(options.bootstrap.configDir, dependency, {
          resolveFrom: import.meta.url,
          logger: (message: string) => process.stdout.write(`${message}\n`),
        }),
      // PORCH-193: the social connector family rides the social module's
      // OWN agent connector surface (its service verticals under the
      // acting member's perimeter; audit lands in the social module's
      // audit family with agent attribution) — absent when the hub serves
      // no social surfaces, and the family never registers then.
      socialSurface: socialModule ? socialModule.agentConnectorSurface : undefined,
      // PORCH-209: the vision media surface — the turn-time media resolution
      // step rides the social module's OWN member-scoped read path (one read
      // per member-referenced post; absent when the hub serves no social
      // surfaces, and referenced posts resolve nothing then).
      visionMedia: socialModule ? socialModule.visionMediaSurface : undefined,
      // PORCH-201: the assembled jobs surface (the ONE engine: the agent's
      // job tools, the fire wire, and the completion surface all ride it).
      jobs: jobsModule,
      // PORCH-191: the tooldeps manifest's state root — the page reader's
      // engine state loads from the same provisioning manifest of record
      // (a missing engine refuses the read plainly, never a stale copy).
      toolDepsRoot: options.bootstrap.configDir,
      // PORCH-303: Torch — the hub admin agent (one hub-scoped entity over
      // the same runtime; the owner and owner-granted delegates chat). Its
      // tool seams ride the hub's own verticals only: the health service,
      // the bootstrap ledger, the runtime-config'd tunnel URL, and the LLM
      // endpoint store's live list — the same reads and owner-side service
      // writes the owner console rides. Unwired elsewhere → zero Torch
      // machinery (the module builds none).
      torch: {
        // The hub-admin fact of record — the identity owner account's DID
        // (the same equality the admin surfaces resolve).
        ownerDid: () => torchOwnerDid(),
        // The Torch turn fan-out — keyed by the ACTOR's own DID (the owner
        // or the granted delegate chatting; only that actor's channels
        // receive the envelopes).
        emit: (did: string, envelope: unknown) => torchChannels.fanout(did, envelope),
        verticals: {
          hubStatus: () => hub.getHealth(),
          bootstrapStatus: () => options.bootstrap.status(),
          // The persistent tunnel's live bound URL — re-read from the
          // runtime config (the supervisor rewrites it on bind; the config
          // file stays the single source of truth).
          tunnelStatus: () => Promise.resolve({ tunnelUrl: readTunnelUrl(options)() }),
          // The LLM endpoint store's live list (re-probed) — the owner
          // console's own read seam, ridden with the owner's attribution.
          llmEndpoints: async () => {
            if (!agentModuleRef?.discoveryService) return { endpoints: [] };
            return agentModuleRef.discoveryService.listEndpointsLive({ actorDid: await torchOwnerDid(), isAdmin: true });
          },
          // PORCH-331: the Lux enablement read — the ONE merged governance
          // roster projection's global state and per-member composed
          // verdicts, member names resolved (never DIDs). The toggle rows
          // carry the member key so an approved per-member flip can target
          // exactly its member.
          luxState: async () => {
            const agent = agentModuleRef;
            if (!agent?.luxService || !agent.rosterService) {
              return { global: { enabled: true, updatedAt: null, updatedByName: null }, members: [] };
            }
            const owner = await torchOwnerDid();
            if (!owner) return { global: { enabled: true, updatedAt: null, updatedByName: null }, members: [] };
            const projection = await agent.rosterService.list({ actorDid: owner, isAdmin: true });
            return {
              global: projection.global,
              members: projection.rows.map((row: { memberId: string; memberName: string; lux: { enabled?: boolean; self?: boolean; composed?: boolean; updatedAt?: string | null; updatedByName?: string | null } }) => ({
                memberId: row.memberId,
                memberName: row.memberName,
                enabled: row.lux?.enabled ?? true,
                self: row.lux?.self ?? true,
                composed: row.lux?.composed ?? true,
                updatedAt: row.lux?.updatedAt ?? null,
                updatedByName: row.lux?.updatedByName ?? null,
              })),
            };
          },
          // PORCH-304: the assisted path's connect-and-test gate of record —
          // the assistant composes no turn while no tested model endpoint
          // stands behind the hub (the same store of record, read live).
          providerGate: async () => {
            if (!agentModuleRef?.discoveryService) {
              return { ok: false, reason: "No model endpoints of record exist on this hub yet — connect and test a provider first." };
            }
            const owner = await torchOwnerDid();
            if (!owner) {
              return { ok: false, reason: "The owner identity of record is unavailable — the provider test cannot verify just now." };
            }
            try {
              const live = await agentModuleRef.discoveryService.listEndpointsLive({ actorDid: owner, isAdmin: true });
              const ready = liveEndpointSummaries(live).some((row) => row.models.length > 0 && row.state === "alive");
              return ready
                ? { ok: true, reason: null }
                : { ok: false, reason: "No tested model provider stands behind the assistant yet — connect and test one first." };
            } catch (error) {
              return { ok: false, reason: error instanceof Error ? error.message : "The provider test could not verify just now." };
            }
          },
          // The founding administrative actions of record — each rides the
          // vertical's EXISTING owner-side write path verbatim, attributed
          // to the approval's deciding owner.
          apply: async ({ action, detail, actorDid }: { action: string; detail: Record<string, unknown>; actorDid: string | null }) => {
            const agent = agentModuleRef;
            if (!agent) {
              return Promise.reject(Object.assign(new Error("The administrative action seams are not wired on this hub yet — nothing applies."), { code: "E_ADMIN_ACTION_UNKNOWN" }));
            }
            const actor = actorDid ?? (await torchOwnerDid());
            if (!actor) {
              return Promise.reject(Object.assign(new Error("The owner identity of record is unavailable — the action cannot attribute, so nothing applies."), { code: "E_ADMIN_ACTION_UNKNOWN" }));
            }
            if (action === "tool_gate_flip") {
              return agent.toolGateService.set({ actorDid: actor, toolKey: String(detail.toolKey ?? ""), enabled: detail.enabled === true });
            }
            if (action === "network_grant_flip") {
              return agent.networkGrantService?.set?.({ actorDid: actor, memberId: String(detail.memberId ?? ""), granted: detail.granted === true });
            }
            if (action === "torch_chat_grant_flip") {
              return agent.torch?.service?.setChatGrant({ actorDid: actor, memberId: String(detail.memberId ?? ""), granted: detail.granted === true });
            }
            // PORCH-331: the Lux enablement family's flips — the owner
            // global toggle and the owner per-member toggle ride the
            // LuxService owner-side write paths verbatim (the same writes
            // the AI-settings and governance-roster surfaces drive), with
            // Torch's attribution riding in the flip row's actor detail
            // beside the approving owner's. Composition law: the toggles
            // govern member agents only — Torch and admin surfaces are
            // unaffected either way.
            if (action === "set_lux_global") {
              return agent.luxService.setGlobal({ actorDid: actor, enabled: detail.enabled === true, attribution: TORCH_ATTRIBUTION });
            }
            if (action === "set_lux_member") {
              return agent.luxService.setForMember({ actorDid: actor, memberId: String(detail.memberId ?? ""), enabled: detail.enabled === true, attribution: TORCH_ATTRIBUTION });
            }
            // PORCH-304: the assisted path's remote-access decision rides the
            // SAME shared-record write seam the wizard front door drives —
            // the approval envelope is the only gate that differs.
            if (action === "remote_access_decide") {
              const decision = detail.decision === "tunnel" || detail.decision === "alternative" || detail.decision === "not-configured"
                ? (detail.decision as "tunnel" | "alternative" | "not-configured")
                : null;
              if (!decision) {
                return Promise.reject(Object.assign(new Error("The remote-access decision names one of the three declared states."), { code: "E_ADMIN_ACTION_UNKNOWN" }));
              }
              return options.bootstrap.declareAccess(decision, {
                origin: typeof detail.origin === "string" ? detail.origin : undefined,
                detail: typeof detail.detail === "string" ? detail.detail : undefined,
                by: "assisted",
              });
            }
            return Promise.reject(Object.assign(new Error(`Unknown administrative action ${JSON.stringify(action)} — nothing applies.`), { code: "E_ADMIN_ACTION_UNKNOWN" }));
          },
        },
      },
      ...(options.agentInferenceProviders ? { inferenceProviders: options.agentInferenceProviders } : {}),
      // PORCH-192: the image family's endpoint transport seam rides the
      // SAME public assemble options (test seam, never a parallel path).
      ...(options.imagesFetch ? { imagesFetch: options.imagesFetch } : {}),
    });
    // PORCH-181: the conversation service of record binds into the
    // gateway's send/stop seams (built above, before this assemble ran).
    conversationSeam.converse = (input: { did: string; text: string; session?: string | null; guided?: boolean; attachment?: { path: string } | null; timezone?: string | null }) =>
      agentModule.conversationService.converse(input);
    conversationSeam.stopTurn = (did: string, session?: string | null) => agentModule.conversationService.stopTurn(did, session ?? null);
    // PORCH-303: the Torch chat's send/stop seams (the conversation seam's
    // verbatim shape) — the access gate (owner + owner-granted delegates
    // only) lives in TorchService; the ack carries acceptance or the named
    // refusal, never a settled turn (the envelopes fan on the torch
    // channel).
    torchChat = {
      subscribe: async (token: string | null) => {
        const session = await identityAuth!.verifyAccessTokenWithDevice(token ?? "");
        return session?.did ? { did: session.did } : null;
      },
      unsubscribe: (channelId: string) => torchChannels.unsubscribe(channelId),
      registry: torchChannels,
      send: async ({ did, text, session }: { did: string; text: string; session?: string | null }) => {
        const torchSurface = agentModule.torch?.service;
        if (!torchSurface) {
          return { ok: false, code: "E_TORCH_UNAVAILABLE", message: "Torch is not available on this hub yet." };
        }
        try {
          await torchSurface.converse({ actorDid: did, text, session });
          return { ok: true };
        } catch (error) {
          const code: unknown = error && typeof error === "object" && "code" in error ? error.code : undefined;
          return { ok: false, code: typeof code === "string" ? code : "E_NOT_PERMITTED", message: error instanceof Error ? error.message : "Refused." };
        }
      },
      stop: (did: string, session?: string | null) =>
        agentModule.torch?.service?.stopTurn({ actorDid: did, session: session ?? null }) ?? { stopped: false },
    };
    // PORCH-201: the late-bound owner-gates reference is live (the engine's
    // gate thunk resolved the agent module's tool gates on first check).
    agentModuleRef = agentModule;
    // PORCH-304: the setup reads bind now that the module is assembled —
    // the same service seams the module's own surface rides, projected to
    // the names/classes/verdicts only (never an address, never a
    // credential, never a DID) for the setup views.
    setupAgentReads = {
      ownerDid: torchOwnerDid,
      liveEndpointRows: async () => {
        if (!agentModuleRef?.discoveryService) return [];
        const owner = await torchOwnerDid();
        if (!owner) return [];
        const live = await agentModuleRef.discoveryService.listEndpointsLive({ actorDid: owner, isAdmin: true });
        return liveEndpointSummaries(live);
      },
      savedEndpointRows: async () => {
        if (!agentModuleRef?.discoveryService) return [];
        const saved = await agentModuleRef.discoveryService.listEndpoints();
        return (Array.isArray(saved) ? saved : []).map((endpoint: Record<string, unknown>) => ({
          name: typeof endpoint.name === "string" ? endpoint.name : typeof endpoint.serviceIdentity === "string" ? endpoint.serviceIdentity : null,
          providerClass: typeof endpoint.providerClass === "string" ? endpoint.providerClass : "",
          models: Array.isArray(endpoint.models) ? endpoint.models.filter((model): model is string => typeof model === "string") : [],
          verdict: endpoint.probe && typeof endpoint.probe === "object" && "status" in endpoint.probe && endpoint.probe.status === "alive" ? "alive" : "unreachable",
          reason: endpoint.probe && typeof endpoint.probe === "object" && "reason" in endpoint.probe && typeof endpoint.probe.reason === "string" ? endpoint.probe.reason : null,
        }));
      },
      assistant: async () => {
        const torch = agentModuleRef?.torch;
        if (!torch?.service) return null;
        const entity = await torch.service.entity();
        if (!entity || Object.keys(entity).length === 0) return null;
        const owner = await torchOwnerDid();
        if (!owner) return { created: true, modelReady: null, reason: "The owner identity of record is unavailable — the model test cannot verify." };
        if (!agentModuleRef.discoveryService) return { created: true, modelReady: false, reason: "No model endpoints of record exist on this hub yet." };
        const live = await agentModuleRef.discoveryService.listEndpointsLive({ actorDid: owner, isAdmin: true });
        const rows = liveEndpointSummaries(live);
        const ready = rows.some((row) => row.models.length > 0 && row.state === "alive");
        return { created: true, modelReady: ready ? true : false, reason: ready ? null : "No tested model endpoint stands behind the assistant yet." };
      },
      memberCounts: async () => {
        const presence = agentModuleRef?.memberAgentService;
        if (!presence || !socialModule) return null;
        // The membership roster reads live through the assembled social
        // plane; the projection carries counts only — never names or DIDs.
        const members = await socialModule.membershipService.listMembers({});
        const dids = (Array.isArray(members) ? members : [])
          .map((row) => (row && typeof row === "object" && "did" in row && typeof row.did === "string" ? row.did : null))
          .filter((did): did is string => did !== null);
        const rows = await Promise.all(dids.map((did) => presence.forMember(did)));
        return { members: dids.length, agents: rows.filter(Boolean).length };
      },
    };
    // PORCH-243: the delivery candidates' eligibility seam goes live with
    // the agent module — presence IS the enablement law (no agent row
    // means no enabled agent), read live per call.
    agentPresenceSeam = async (dids: string[]) => {
      const rows = await Promise.all(dids.map((did) => agentModule.memberAgentService.forMember(did)));
      return rows.map((row, index) => ({ did: dids[index], hasAgent: Boolean(row) }));
    };
    // PORCH-201: the jobs machine of record is the jobs engine itself (the
    // in-process scheduler, never a sidecar) — the ONE engine the agent
    // module consumed.
    jobsScheduler = jobsModule.engine;
    // PORCH-200: the route-level provision trigger's service of record rides
    // the router factory's seam (the boot/tests observe the ONE run).
    agentToolProvisionService = agentModule.toolProvisionService;
    // PORCH-214: the boot-time tooldeps ensure — the SAME provisioning
    // functions `porchlight setup` runs, over the full manifest, started
    // once by the boot after the stores are reachable (never blocking boot
    // or traffic readiness). Failed rows keep their named states (the shared
    // single-flight provision lock serializes it with the owner Install
    // button and any setup rerun); boot-attempt rows land system attribution
    // through the agent audit family. The entrance override is the
    // contract-test seam — never a parallel injection path.
    bootTooldepsEnsure = createBootTooldepsEnsure({
      configDir: options.bootstrap.configDir,
      audit: agentModule.auditService,
      resolveFrom: import.meta.url,
      ...(options.tooldepsEnsure ? { ensure: options.tooldepsEnsure } : {}),
      log: (line: string) => process.stdout.write(`${line}\n`),
    });
    // PORCH-247: the boot-time project workspace-directory seeding — the
    // retroactive pass over the member_projects records through the SAME
    // jailed ensureDir seam creation rides (idempotent, exactly-once per
    // project, creates only, machinery attribution). Started once by the
    // boot after the stores are reachable, never blocking boot or traffic
    // readiness; the test seam rides the module's own service, never a
    // parallel injection path.
    bootProjectWorkspaceSeed = createBootProjectWorkspaceSeed({
      seed: () => agentModule.memberProjectsService?.ensureWorkspaceDirs?.() ?? null,
      log: (line: string) => process.stdout.write(`${line}\n`),
    });
    // PORCH-206: the heartbeat wake's cadence machine of record (the ONE
    // scheduler over the agent entities — never a jobs component).
    heartbeatScheduler = agentModule.heartbeatScheduler;
    router.use("/agent", agentModule.api);
    // PORCH-240: the workspace virtual directory's origin-root serving
    // family — the member-scoped html serving the app factory mounts last
    // (after every hub surface and the SPA's own mounts, so nothing of the
    // hub's own namespace is ever claimed).
    workspaceServing = agentModule.workspaceServingRouter ?? null;
    // PORCH-140: the overwatch REST plane mounts under the hub's JSON /api
    // prefix riding the SAME identity+home perimeter — the bearer token
    // resolves a did through the assembled identity plane, and the homeId
    // query param scopes through the home module's own authorize seam
    // (members read, only the home's owner mutates). The adapter is
    // transport-thin: the store/audit files live under the hub root, and the
    // domain behavior stays in @porchlight/overwatch.
    if (options.config.mode.overwatchServingEnabled) {
      router.use("/overwatch", createOverwatchPlaneRouter({
        root: options.homeRoot ?? options.bootstrap.configDir,
        identityAuth,
        homeModule: homeModule as unknown as OverwatchHomeModule,
        chainsProvider: options.overwatch?.chainsProvider,
        clipsProvider: options.overwatch?.clipsProvider,
        outagesProvider: options.overwatch?.outagesProvider,
        log: options.log ?? null,
      }));
    }
    // PORCH-141: the People & Things REST plane mounts under the hub's JSON
    // /api prefix riding the SAME identity+home perimeter (members read, the
    // owner mutates and exports). The registry collections ride the hub's
    // Mongo store of record; the audit file lives under the hub root. The
    // per-household recognition switch of record is opt-in INSIDE this
    // plane — serving the surfaces is not running recognition.
    if (options.config.mode.recognitionServingEnabled) {
      // PORCH-142: the trained-class emission publisher rides the engine
      // bus when the bus of record exists; absent, classification still
      // runs and lands as detection rows — nothing publishes. Tracked
      // classes of record stay @porchlight/overwatch's static set.
      // PORCH-170: publisher + subscription are LIVE — a pairing write
      // re-points the bus of record and this block re-wires both, the
      // stale client draining first so a replaced bus never keeps feeding.
      interface EngineDetectionFact { camera: string; trackId: string; cls: string; conf: number; t?: number; provider: string }
      let recognitionPublisher: { publish(fact: EngineDetectionFact): Promise<void>; close(): Promise<void> } | null = readEngineConfig().busUrl
        ? createEngineDetectionPublisher(readEngineConfig().busUrl as string, options.log ?? null)
        : null;
      let recognitionConsumer: { close(): Promise<void> } | null = null;
      engineBus.recognition = async (busUrl: string | null): Promise<void> => {
        if (recognitionPublisher) {
          const stalePublisher = recognitionPublisher;
          recognitionPublisher = null;
          try {
            await stalePublisher.close();
          } catch {
            /* a half-drained stale publisher never blocks the re-point */
          }
        }
        if (recognitionConsumer) {
          const staleConsumer = recognitionConsumer;
          recognitionConsumer = null;
          try {
            await staleConsumer.close();
          } catch {
            /* a half-drained stale consumer never blocks the re-point */
          }
        }
        if (busUrl) {
          recognitionPublisher = createEngineDetectionPublisher(busUrl, options.log ?? null);
          recognitionConsumer = createMqttEngineConsumer({
            url: busUrl,
            clientId: "porchlight-recognition",
            log: options.log ?? undefined,
            onEvent: (detection: Record<string, unknown>) => recognitionPlane.ingestEngineDetection(detection),
          });
        }
      };
      const publishDetection = (fact: EngineDetectionFact): Promise<void> =>
        recognitionPublisher ? recognitionPublisher.publish(fact) : Promise.resolve();
      // PORCH-142: the trained vocabulary of record re-extends the entity
      // layer's tracked set — once at boot, then after every watchlist
      // mutation (the plane's onVocabularyChanged hook). Never fatal.
      const refreshTrackedVocabulary = async () => {
        try {
          extendTrackedVocabulary(await recognitionPlane.refreshWatchlistVocabulary());
        } catch (error) {
          (options.log ?? ((line: string) => console.error(line)))?.(
            `[recognition] tracked vocabulary refresh skipped: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      };
      const recognitionPlane = createRecognitionPlaneRouter({
        root: options.homeRoot ?? options.bootstrap.configDir,
        store: options.store,
        identityAuth,
        homeModule: homeModule as unknown as RecognitionHomeModule,
        visionProviderFactory: options.recognition?.visionProviderFactory ?? null,
        providerName: options.recognition?.providerName,
        trackedClasses: [...TRACKED_CLASSES],
        publishDetection,
        onVocabularyChanged: refreshTrackedVocabulary,
        // The home module's read-only engine-camera → home resolution seam.
        homeForCamera: (engineCameraId: string) => homeModule.cameraService.homeForEngineCamera(engineCameraId),
        log: options.log ?? null,
      });
      router.use("/recognition", recognitionPlane.router);
      void refreshTrackedVocabulary();
      // The engine bus subscription of record for recognition runs — the
      // SAME detections the home module's event ingest consumes. Only
      // recognition-bearing evidence (bus `reid`, locally read `plateText`)
      // triggers a run; the switch of record bites before anything runs.
      // PORCH-170: the same re-wireable seam (never a second pathway).
      if (readEngineConfig().busUrl) {
        void engineBus.recognition(readEngineConfig().busUrl);
      }
    }
  }
  if (identityModule && socialModule) {
    // PORCH-065: the owner re-auth orchestration — the system-vertical
    // service behind both minting surfaces. The re-point writes the config
    // halves directly (the config file is the single source of truth, the
    // persistRoot pattern), composes the identity DID service and device
    // grant mint, and the social network row + audit surface through the
    // injected boundaries below; it owns no domain logic itself.
    reauthService = new ReauthService({
      configDir: options.bootstrap.configDir,
      networks: {
        get: () => socialModule!.networkService.get() as Promise<{ _id: string; ownerDid?: string | null; hubUrl?: string | null } | null>,
        recordHubUrl: (url: string) => socialModule!.networkService.recordHubUrl(url),
      },
      deviceService: identityModule.deviceService,
      didService: identityModule.didService,
      // PORCH-307: the address-move issuer transitions land in the identity
      // module's recorded transitions (the re-pin claims verify against them).
      addressTransfer: {
        recordTransition: (options) => identityModule.addressTransferService.recordTransition(options),
      },
      audit: (record) => socialModule!.auditService.record(record as never),
      hubUrl,
      // PORCH-065: the instance identity rides the health doc — the instance
      // provider wired here (late: the service exists only when both domains
      // serve; the identity mint persists once into the runtime config).
      // PORCH-019: 401 auth-failure capture.
      log: options.log ?? null,
      // PORCH-065: the pre-commit verification's cross-origin fetch seam.
      fetchImpl: options.verifyFetchImpl ?? null,
    });
    hub.setInstanceProvider(() => reauthService?.instanceId() ?? null);
    // PORCH-296: the running release rides the health doc for the honest
    // display surfaces and the CLI's post-restart served-version check.
    hub.setReleaseProvider(() => options.version ?? SERVER_PACKAGE_VERSION);
    // PORCH-010: the SPA front door spans both domains (member identity
    // birth + owner-routed device links); composition routes stay transport-
    // level and mount only when both serving domains are enabled. The
    // re-auth console surfaces ride the same front door (identity refuses
    // cross-identity reads; the social perimeter authorizes the owner).
    frontDoor = createFrontDoorRouter({
      invites: socialModule.inviteService,
      networks: socialModule.networkService,
      membership: socialModule.membershipService,
      audit: (record) => socialModule!.auditService.record(record as never),
      accountService: identityModule.accountService as FrontDoorAccountService,
      deviceService: identityModule.deviceService as FrontDoorDeviceService,
      // PORCH-065: the re-auth orchestration + the machine-local ops-token
      // check (the CLI escape hatch's authentication, shared with the
      // update surface — one minted token, one compare).
      reauth: reauthService,
      verifyOpsToken: (token: string | null) => (token ? update.verifyToken(token) : false),
      // PORCH-170: the machine-local engine connect fallback rides the same
      // pairing flow of record the family app uses (no second mechanic).
      engineConnect: assembledHomeRef?.enginePairingService ?? null,
      hubUrl,
      // PORCH-019: 401 auth-failure capture.
      log: options.log ?? null,
    });
    router.use("/", frontDoor);
  }
  return {
    api: router,
    wellKnown,
    realtime: socialModule?.realtimeService ?? null,
    ogTags,
    agentChat,
    // PORCH-201: the jobs surface's socket seam (the jobs:subscribe family
    // and the job channel registry) — the boot hands it to the gateway.
    jobsChat,
    // PORCH-202: the workspace change socket seam (the workspace:subscribe
    // family and the workspace channel registry) — the boot hands it to
    // the gateway beside the conversation/jobs seams.
    workspaceChat,
    // PORCH-264: the migration wizard's socket seam (the roster:subscribe
    // family and the migration channel registry) — the boot hands it to
    // the gateway beside the other seams.
    rosterChat,
    // PORCH-303: the Torch chat's socket seam (the torch:subscribe family
    // and the Torch channel registry) — the boot hands it to the gateway
    // beside the other seams.
    torchChat,
    // PORCH-304: the setup progress channels (the setup:subscribe family
    // and the setup channel registry) — the boot hands it to the gateway
    // beside the other seams.
    setupChat,
    // PORCH-240: the workspace virtual directory's origin-root serving
    // family (the member-scoped html + reference serving) — mounted last
    // by the app factory.
    workspaceServing,
    // PORCH-201: the jobs machine of record (the ONE engine — the boot
    // starts it after wiring, the graceful shutdown stops it).
    jobsScheduler,
    // PORCH-206: the heartbeat wake's cadence machine (the boot starts it
    // after wiring, the graceful shutdown stops it).
    heartbeatScheduler,
    // PORCH-200: the route-level provision trigger's service of record —
    // the boot/tests observe the ONE run.
    agentToolProvisionService,
    // PORCH-214: the boot-time tooldeps ensure's starter of record — the
    // boot fires it fire-and-forget; tests may drive it directly.
    bootTooldepsEnsure,
    // PORCH-247: the retroactive project workspace-directory seeding's
    // starter of record — the boot fires it fire-and-forget; tests drive
    // it directly.
    bootProjectWorkspaceSeed,
  };
}

function readTunnelUrl(options: ServerOptions): () => string | null {
  // The supervisor rewrites the runtime config when the tunnel binds, so
  // the server re-reads it per call instead of holding a stale copy — the
  // config file remains the single source of truth (never a fork).
  return () => loadConfig(options.bootstrap.configDir)?.hub.tunnel.url ?? null;
}

/**
 * PORCH-189: the hub's own origins of record for the managed egress path's
 * hub-origin guard — the local serving origin (loopback bind host and
 * loopback alias on the hub's port) plus the captured tunnel URL. A request
 * back to any of them refuses as hub-origin (the member agent's web tools
 * reach the internet, never the hub itself).
 */
function hubSelfOrigins(config: PorchlightConfig, configDir: string): string[] {
  const port = config.hub.httpPort;
  const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  if (config.hub.host && config.hub.host !== "127.0.0.1") origins.push(`http://${config.hub.host}:${port}`);
  // The captured tunnel URL of record (the config file is the single
  // source of truth — re-read, never a stale copy).
  const tunnel = loadConfig(configDir)?.hub.tunnel.url ?? config.hub.tunnel.url;
  if (tunnel) origins.push(tunnel.replace(/\/$/, ""));
  return origins;
}

/**
 * The running release version of this hub process — read from the server
 * package file that carries it (owner-run updates, Brian Oct 13, 2026, mean
 * npm swaps the package between restarts; the version is static for the
 * life of the process and no call ever consults a registry).
 */
const SERVER_PACKAGE_VERSION: string | null = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string };
    return pkg.version ?? null;
  } catch {
    return null;
  }
})();

/** App factory. Null store/readiness = system surfaces only (dependency-less use). */
export function createServer(options: ServerOptions) {
  const app = express() as ExpressWithRealtime;
  // The recognition plane's requests parse under the plane's own cap of
  // record (base64-frame enrollment/training JSON, MAX_BODY_BYTES in
  // @porchlight/recognition/server). The app-unscoped parser's ~100 kb
  // default 413'd every real enrollment before the plane ever answered
  // (Brian, Nov 28, 2026 — "I just get a 413 whenever I try to add a person
  // or train an item"; measured on the live hub: 90 KB bodies parsed and
  // reached the plane, 120 KB bodies 413'd from body-parser's raw-body, NOT
  // the hypothesized 8 MiB express.raw). This parser mounts BEFORE it;
  // body-parser skips an already-parsed request (`req._body`).
  app.use("/api/recognition", express.json({ limit: RECOGNITION_BODY_LIMIT }));
  // PORCH-187: the owner roster's workspace upload is a binary stream with
  // its own configurable cap. It must be parsed before the app-wide JSON
  // parser, otherwise a real workspace is base64-expanded and 413'd before
  // the migration route can render an earned state.
  // PORCH-218: the member agent chat's attachment intake is the second
  // workspace upload lane — the same law: raw file bytes with the name/mime/
  // session in headers, never the base64-in-JSON shape whose expansion met
  // the app-wide `express.json()` ~100 kb default and 413'd every real
  // file (the composer's attachment affordance was unusable above ~73 kb).
  // PORCH-298: the fresh-install fallback rides the one named default of
  // record (the measured-archive peg in @porchlight/shared) — no drifting
  // duplicate of it lives here.
  const workspaceUploadLimit = options.config.workspace?.uploadLimitBytes ?? DEFAULT_WORKSPACE_UPLOAD_LIMIT_BYTES;
  app.use("/api/agent/roster/:memberId/migrate", express.raw({
    type: ["application/zip", "application/octet-stream", "application/x-zip-compressed"],
    limit: workspaceUploadLimit,
  }));
  app.use("/api/agent/me/workspace/files", express.raw({ type: () => true, limit: workspaceUploadLimit }));
  app.use(express.json());
  const routers = createServerRouter(options);
  // PORCH-047: the assembled real-time surface rides the app so the boot
  // (index.ts) attaches the socket gateway to the hub's own HTTP server.
  app.realtime = (routers.realtime as RealtimeEndpointLike | null) ?? undefined;
  // PORCH-165: the member conversation's socket seam rides the app the same
  // way — the boot passes it to the gateway with the realtime surface.
  app.agentChat = routers.agentChat ?? undefined;
  // PORCH-303: the Torch chat's socket seam rides the app the same way —
  // the boot passes it to the gateway beside the conversation seam.
  app.torchChat = routers.torchChat ?? undefined;
  // PORCH-201: the jobs surface's socket seam rides the app the same way —
  // the boot passes it to the gateway beside the conversation seam.
  app.jobsChat = routers.jobsChat ?? undefined;
  // PORCH-202: the workspace change socket seam rides the app the same way
  // — the boot passes it to the gateway with the other seams.
  app.workspaceChat = routers.workspaceChat ?? undefined;
  // PORCH-264: the migration wizard's socket seam rides the app the same
  // way — the boot passes it to the gateway with the other seams.
  app.rosterChat = routers.rosterChat ?? undefined;
  // PORCH-201: the in-process jobs engine rides the app the same way —
  // the boot calls start() after wiring (its first beat applies the
  // missed-run skip-forward on a hub resume) and the graceful shutdown
  // calls stop().
  app.agentJobsScheduler = routers.jobsScheduler ?? undefined;
  // PORCH-206: the heartbeat wake machine rides the app seam the same way —
  // the boot calls start() after wiring and the graceful shutdown stop().
  app.agentHeartbeatScheduler = routers.heartbeatScheduler ?? undefined;
  // PORCH-200: the route-level provision trigger rides the app seam too —
  // the boot/tests observe the ONE run of record.
  app.agentToolProvisionService = routers.agentToolProvisionService ?? undefined;
  // PORCH-214: the boot-time tooldeps ensure rides the app seam the same
  // way — the boot fires it fire-and-forget after the stores are reachable.
  app.bootTooldepsEnsure = routers.bootTooldepsEnsure ?? undefined;
  // PORCH-247: the retroactive project workspace-directory seeding rides
  // the app seam the same way — the boot fires it fire-and-forget after
  // the stores are reachable.
  app.bootProjectWorkspaceSeed = routers.bootProjectWorkspaceSeed ?? undefined;
  if (routers.wellKnown) {
    // RFC-style discovery paths live at the host root, not under /api.
    app.use("/", routers.wellKnown);
  }
  app.use("/api", routers.api);
  // A parser failure happens before the controller, so Express's default
  // handler would otherwise return an HTML error page and the roster would
  // have no earned failure to render. The chat intake lane gets the same
  // treatment (PORCH-218: the composer's error of record is plain language,
  // never the raw HTML 413 body-parser used to answer).
  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    const path = req.path ?? "";
    const isWorkspaceUpload = /^\/api\/agent\/roster\/[^/]+\/migrate$/.test(path);
    const isWorkspaceIntake = /^\/api\/agent\/me\/workspace\/files$/.test(path);
    if (isWorkspaceIntake) {
      const typed = error as { type?: string; message?: string };
      const tooLarge = typed?.type === "entity.too.large";
      const limitMiB = Math.ceil(workspaceUploadLimit / (1024 * 1024));
      return res.status(tooLarge ? 413 : 400).json({
        error: tooLarge
          ? `That file is larger than the hub upload limit of ${limitMiB} MiB — nothing was attached. Send a smaller file and hand it over again.`
          : "The attachment could not be read during the hand-over. Nothing was attached; choose the file again and retry.",
        code: tooLarge ? "E_WORKSPACE_UPLOAD_TOO_LARGE" : "E_WORKSPACE_UPLOAD_READ_FAILED",
      });
    }
    if (isWorkspaceUpload) {
      const typed = error as { type?: string; message?: string };
      const tooLarge = typed?.type === "entity.too.large";
      const limitMiB = Math.ceil(workspaceUploadLimit / (1024 * 1024));
      return res.status(tooLarge ? 413 : 400).json({
        error: tooLarge
          ? `This workspace zip is larger than the hub upload limit of ${limitMiB} MiB — nothing was imported.`
          : "The workspace upload could not be read. Nothing was imported; choose the zip again and retry.",
        code: tooLarge ? "E_MIGRATION_UPLOAD_TOO_LARGE" : "E_MIGRATION_UPLOAD_READ_FAILED",
      });
    }
    return next(error);
  });
  // Legacy bring-up URL (PORCH-020): the old server-rendered bootstrap page
  // is gone; every owner surfaces lands in the SPA's setup wizard. Keeping
  // the redirect preserves pre-printed instructions and old tunnel copy.
  app.get("/bootstrap", (_req, res) => {
    res.redirect("/setup");
  });

  // The build copies the private web workspace's output next to dist/router.js.
  // No web package is needed at runtime: published server/dist contains it.
  // The src dev entry (`turbo run dev` → --watch src/index.ts) runs this file
  // from src/, where no static web copy is checked in — fall back to the web
  // workspace's built copy so the hub's SPA surface stays live in dev too.
  const moduleWebRoot = fileURLToPath(new URL("./web/", import.meta.url));
  const webWorkspaceRoot = fileURLToPath(new URL("../../web/dist/", import.meta.url));
  const webRoot =
    options.webRoot ?? (existsSync(join(moduleWebRoot, "index.html")) ? moduleWebRoot : webWorkspaceRoot);
  // The first-paint boot icon is tiny and stable across routine visits.
  // Reuse it without a round trip, but let replaced installs refresh within
  // an hour (the public filename is not content-addressed).
  const staticFiles = express.static(webRoot, {
    index: false,
    setHeaders(res, path) {
      if (path === join(webRoot, "icon-192.png")) {
        res.setHeader("Cache-Control", "public, max-age=3600");
      }
    },
  });
  const reservedPaths = /^\/(?:api|\.well-known|bootstrap)(?:\/|$)/;
  app.use((req, res, next) => {
    if (reservedPaths.test(req.path)) return next();
    staticFiles(req, res, next);
  });
  app.get("*", async (req, res, next) => {
    // Missing assets remain real 404s, not successful HTML responses.
    if (reservedPaths.test(req.path) || req.path.startsWith("/assets/") || extname(req.path)) return next();
    // PORCH-079: shareable routes (post deep links, join links) serve the SPA
    // document with the og: metas the unauthenticated unfetchers read — the
    // tag set is content-free, resolved from the path alone, so a
    // credentialed member request carries the identical HTML (ac-4). Any
    // other client route serves the plain document.
    try {
      const tags = routers.ogTags ? await routers.ogTags(req.path).catch(() => null) : null;
      if (!tags) return res.sendFile(join(webRoot, "index.html"));
      const html = await readFile(join(webRoot, "index.html"), "utf8");
      // Tag-bearing HTML must not cache (network renames change the tags; the
      // og IMAGES are the content-addressed, immutable layer).
      res.set("Content-Type", "text/html; charset=utf-8");
      res.set("Cache-Control", "no-store");
      return res.send(injectOgMetas(html, tags));
    } catch (error) {
      return next(error as Error);
    }
  });
  // PORCH-240: the workspace virtual directory mounts LAST — the member's
  // agent-made pages render live at their workspace path (session-scoped by
  // the serving grant), so the browser resolves a page's references
  // natively through the member-scoped family. The mount comes after every
  // hub surface and the SPA's own handlers, so the hub's namespace is never
  // claimed; the router itself never claims reserved prefixes or
  // extension-less paths.
  if (routers.workspaceServing) {
    app.use("/", routers.workspaceServing);
  }
  return app;
}

/** HTML-attribute escaping (og: meta content values are data-derived text). */
function escapeHtmlAttribute(value: string): string {
  return value.replace(/[&<>"']/g, (char) =>
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === '"' ? "&quot;" : "&#39;",
  );
}

/**
 * PORCH-333 (Brian's Jan 1, 2027 live-hub report): the agent roster's
 * active-members law. Filters the identity projection's human rows through
 * the social membership vertical's state: a DID carrying a revoked
 * membership with no active one drops (the owner removed that access);
 * members with an active membership ride; a DID with no membership row at
 * all keeps standing when the fabric itself is unreachable (fail-open —
 * the filter never invents a revocation the hub does not hold).
 */
export function activeMemberRoster<T extends { memberId?: string | null }>(
  rows: T[],
  memberships: Array<{ did?: string | null; state?: string | null }> = [],
): T[] {
  if (!Array.isArray(memberships) || memberships.length === 0) return rows;
  const active = new Set(
    memberships.filter((row) => row?.state === "active").map((row) => row.did),
  );
  const revokedOnly = new Set(
    memberships.filter((row) => row?.state === "revoked" && !active.has(row.did)).map((row) => row.did),
  );
  return rows.filter((row) => !revokedOnly.has(row?.memberId ?? null));
}

/** The three required og: metas (PORCH-079 ac-4), injected at the top of <head>. */
export function injectOgMetas(html: string, tags: OgTagSet): string {
  const metas =
    `<meta property="og:title" content="${escapeHtmlAttribute(tags.title)}" />` +
    `<meta property="og:image" content="${escapeHtmlAttribute(tags.image)}" />` +
    `<meta property="og:url" content="${escapeHtmlAttribute(tags.url)}" />`;
  return html.replace(/<head[^>]*>/, (head) => `${head}${metas}`);
}