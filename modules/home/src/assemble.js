import { HomeService } from "./services/home.service.js";
import { AreaService } from "./services/area.service.js";
import { DeviceService } from "./services/device.service.js";
import { DeviceAdapterManager } from "./services/adapter.registry.js";
import { DeviceDiscoveries } from "./services/discovery.registry.js";
import { DiscoveryService } from "./services/discovery.service.js";
import { SceneService } from "./services/scene.service.js";
import { AutomationService } from "./services/automation.service.js";
import { GrantService } from "./services/grant.service.js";
import { HomeAuditService } from "./services/audit.service.js";
import { CameraService } from "./services/camera.service.js";
import { CameraDiscoveryService } from "./services/camera.discovery.service.js";
import { EnginePairingService } from "./services/engine.pairing.service.js";
import { EngineStorageService } from "./services/engine.storage.service.js";
import { createEnginePairingClient } from "./services/engine.pairing.client.js";
import { createEngineBrowse } from "./services/engine.browse.js";
import { createLiveEngineAdapter } from "./services/engine.live.js";
import { EventService } from "./services/event.service.js";
import { HomeController } from "./controllers/home.controller.js";
import { DeviceController } from "./controllers/device.controller.js";
import { AutomationController } from "./controllers/automation.controller.js";
import { CameraController } from "./controllers/camera.controller.js";
import { CameraDiscoveryController } from "./controllers/camera.discovery.controller.js";
import { EnginePairingController } from "./controllers/engine.pairing.controller.js";
import { EngineStorageController } from "./controllers/engine.storage.controller.js";
import { EventController } from "./controllers/event.controller.js";
import { DiscoveryController } from "./controllers/discovery.controller.js";
import { createHomeRouter } from "./routes.js";

/**
 * Home module assembly. Builds the full route → controller → service →
 * model path from an injected domain store — the same pure-DI shape
 * assembleSocialModule uses. The home domain owns every home collection;
 * the identity plane is referenced only through the injected callbacks
 * (home imports no identity source — CI-enforced by the boundary check).
 *
 * @param {import("@porchlight/shared").StoreLike} store
 * @param {{
 *   verifySession: (token: string | null) => Promise<{ did: string, deviceId?: string } | null>,
 *     The identity-plane access-token verifier (apps/server wires it from
 *     the identity module's public entry — the device-bound identity plane
 *     is the only auth surface; no new passwords, emails, or vendor auth).
 *   registeredDeviceKey?: (did: string, deviceId: string) => Promise<{ publicKeyJwk: object } | null>,
 *     The possession-proven device key resolution behind member-signed
 *     writes (audit stores the signature where member-issued).
 *   adapters?: import("./services/adapter.registry.js").DeviceAdapterManager,
 *     The device adapter seam implementations (Matter multi-admin and
 *     vendor adapters register here at the transport layer). Absent → an
 *     empty registry: devices register but refuse commands with plain
 *     language until an adapter connects (never a silent no-op).
 *   discoveries?: import("./services/discovery.registry.js").DeviceDiscoveries,
 *     PORCH-161: the discovery seam implementations (Matter commissioning
 *     candidate scan, mDNS/SSDP scans). Absent/empty → discovery fails
 *     closed with plain language; the owner always has the manual fallback.
 *     Only-adapter fleets still discover through the adapters' own
 *     optional discover() scans.
 *   cameraDiscoveries?: {
 *     size: number, scan: () => Promise<{candidates: object[], scans: object[]}>,
 *   } | null,
 *     PORCH-160: the camera-class scan pipeline (ONVIF WS-Discovery, the
 *     camera mDNS/SSDP browse, the RTSP probe of the discovered hosts).
 *     Absent/empty → camera discovery fails closed with plain language;
 *     the owner always has the manual stream-URL fallback.
 *   orgId?: (() => string | null) | null,
 *     The hub installation's org of record, stamped on homes.
 *   dark?: (() => boolean | null) | null,
 *     Hub-local after-dark resolution for automation time windows
 *     (sunset computed locally — the WAN is never consulted). Unwired →
 *     afterDark conditions fail closed.
 *   onDeviceEvent?: (handler: (event: object) => Promise<unknown>) => void,
 *     The bus subscription seam: the engine (PORCH-I-009) publishes
 *     detection/entity events; the home module subscribes and applies its
 *     rules. The handler resolves AutomationService.handleEvent. Absent →
 *     rules ride the REST surfaces and tests drive handleEvent directly.
 *   onDeviceStateChange?: (event: object) => Promise<unknown> | void,
 *     PORCH-203: the device-state seam of record — every CONFIRMED
 *     attribute change on a device (the diff against its previous
 *     lastKnownState: someone flips a wall switch, a command's read-back,
 *     a physical report) fans here with {homeId, deviceId, attribute,
 *     value, previous, at, source}. The hub resolves the shared jobs
 *     engine's device-state rules on it. A dead seam never blocks any
 *     state write.
 *   onHomeEvent?: (event: object) => Promise<unknown> | void,
 *     PORCH-203: the home-event fan-out seam — a freshly CREATED engine
 *     detection event (the dedup window's opening fact) fans here with
 *     {homeId, areaId, event, cameraRef, cls, at}; the hub resolves the
 *     shared jobs engine's recognition rules on it. Updates inside an
 *     open dedup window fan nothing. A dead consumer never blocks the
 *     ingest.
 *   engine?: object | null,
 *     PORCH-139: the engine bridge seam (see camera.service.js) — the hub
 *     builds the transport adapters from the runtime config of record.
 *     Absent → every camera surface fails closed with plain language.
 *   engineProvider?: (() => object | null) | null,
 *     PORCH-170: the LIVE engine adapter resolution (the hub re-resolves
 *     config.engine per call through the live facade) — the pairing write
 *     re-points the connection of record after boot, and camera surfaces
 *     see it on their next call (no restart law). Wins over `engine` when
 *     both are supplied.
 *   engineSecretProvider?: (() => string | null) | null,
 *     PORCH-170: the live bridge-secret resolution for the engine-token
 *     issuer (mint/verify resolve the current secret per call).
 *   enginePairing?: {
 *     browse?: { scan: () => Promise<{ engines: object[], scans: object[]}> } | null,
 *       The engine announcement browse (the hub builds the mDNS scan);
 *       absent → scan fails closed with the named fallback.
 *     client?: object | null,
 *       The engine pairing transport client override (tests); absent →
 *       assemble builds the default fetch-based client.
 *     engineConfig?: { read, write } | null,
 *       The hub's config.engine seam of record (the supported write path);
 *       absent → pairing fails closed and status reads unpaired.
 *     machineOwner?: (() => Promise<{did, homeId}|null>) | null,
 *       The machine-local CLI actor resolution behind the hub's ops-token
 *       boundary; absent → the CLI path refuses closed.
 *   } | null,
 *   engineSecret?: string | null,
 *     The shared engine-token secret of record; the bridge mints scoped
 *     camera-view tokens the engine verifies.
 *   interpreter?: { name, describe({ event, gate }) } | null,
 *     The Tier-1 interpretation seam (Ollama-class). Absent/unwired →
 *     events open with the factual fallback label only.
 *   onEngineEvent?: (handler: (detection: object) => Promise<unknown>) => void,
 *     The engine's detection bus subscription (DetectedObject facts). The
 *     handler resolves BOTH family consumers: the event pipeline's dedup
 *     and the automation rules. Absent → tests drive the services directly.
 *   identityFacts?: {
 *     resolveIdentity: (did) => Promise<{ did, displayName? } | null>,
 *       The resolve of a grantee's EXISTING Porchlight identity (grants never
 *       mint identities); absent → grant creation fails closed.
 *     familyById: (familyId) => Promise<family | null>, and
 *     familiesForMember: (did) => Promise<family[]>,
 *       The identity-plane family facts family grants consume (resolved
 *       through the family organizer, never a model import).
 *   },
 *   log?: ((line: string) => void) | null,
 *     Auth-failure capture sink (PORCH-019 shape); defaults to console.
 *   matterProgress?: ({ homeId, candidate, phase, at }) => void | Promise<void>,
 *     The Matter commissioning progress publisher (the hub's live event
 *     channel, wired by apps/server). Each phase of the hub-side
 *     commissioning operation publishes as it runs; the emitting confirm
 *     call never waits on it. Absent → phases ride the HTTP confirm
 *     lifecycle only.
 *   now?: () => string,
 * }} [options]
 */
export function assembleHomeModule(store, options = {}) {
  const now = options.now ?? (() => new Date().toISOString());
  const collection = store.collection.bind(store);
  const homes = collection("homes");
  const homeMembers = collection("home_members");
  const areas = collection("areas");
  const devices = collection("devices");
  const scenes = collection("scenes");
  const automations = collection("automations");
  const homeAudit = collection("home_audit");
  const grants = collection("grants");
  // PORCH-139: the camera association store, its separate authorization
  // scope class, and the family event pipeline's documents.
  const cameras = collection("cameras");
  const cameraAccess = collection("camera_access");
  const events = collection("home_events");
  // PORCH-161: the discovery candidate store and the hub's OWN device
  // credential store (passwords asked once at confirm, remembered here;
  // no cloud-hub surface ever holds device credentials).
  const discoveryCandidates = collection("discovery_candidates");
  const discoveryCredentials = collection("discovery_credentials");
  // PORCH-160: the camera discovery candidate store (camera-class
  // candidates {address, vendor, protocol, candidate stream URLs}; camera
  // credentials share the hub's OWN discovery credential store).
  const cameraCandidates = collection("camera_candidates");

  const audit = new HomeAuditService(homeAudit, now);
  const verifySession = (token) => (options.verifySession ? options.verifySession(token) : Promise.resolve(null));
  const registeredDeviceKey = options.registeredDeviceKey
    ? (did, deviceId) => options.registeredDeviceKey(did, deviceId)
    : null;
  const adapters = options.adapters ?? new DeviceAdapterManager();
  if (options.matterAdapter) adapters.register(options.matterAdapter);
  adapters.onReport(async ({ deviceRef, state, source, at } = {}) => {
    if (!deviceRef) return;
    const device = await devices.findOne({ "adapter.binding": String(deviceRef) });
    if (device) await deviceService.reportState({ deviceId: device._id, state, source, at });
  });

  const homeService = new HomeService(homes, homeMembers, {
    verifySession,
    registeredDeviceKey,
    orgId: options.orgId ?? null,
    now,
    // PORCH-195: the homes read vertical's audit family of record — the
    // registry tool's homes read lands its agent-attributed rows here.
    audit,
  });
  const areaService = new AreaService(areas, homeService, now, { devices });
  const deviceService = new DeviceService(devices, areas, homeService, audit, adapters, {
    verifySession,
    registeredDeviceKey,
    // PORCH-203: the hub's device-state seam (the shared jobs engine's
    // device-state rules subscribe on every CONFIRMED attribute change).
    onDeviceStateChange: typeof options.onDeviceStateChange === "function" ? options.onDeviceStateChange : null,
  }, now);
  const sceneService = new SceneService(scenes, homeService, deviceService, now);
  const automationService = new AutomationService(automations, homeService, deviceService, audit, {
    verifySession,
    registeredDeviceKey,
    dark: options.dark ?? null,
  }, now);
  // PORCH-138: the grant layer. identityFacts is the injected identity-plane
  // resolve (existing-identity check + family facts) — never an import of
  // identity; unwired facts fail closed (no grant can be created).
  const grantService = new GrantService(
    grants, homeService,
    { devices, scenes, areas },
    audit,
    { verifySession, registeredDeviceKey },
    options.identityFacts ?? null,
    now,
  );
  // Membership wins the resolution: the HomeService seam consults the grant
  // side only when no membership matches, so exactly one of the three V1
  // access classes applies with no parallel mechanism.
  homeService.grantResolver = ({ did, homeId = null }) => grantService.resolveFor({ did, homeId });

  // PORCH-139: the camera bridge + the family event/alert pipeline. The
  // engine seam is injected (the hub builds the transport adapters from the
  // runtime config); absent, every camera surface fails closed with plain
  // language and the event pipeline still captures — the engine is
  // consumed here, never built. PORCH-170: the LIVE provider resolution
  // wins when supplied (the pairing write re-points the connection of
  // record after boot; camera surfaces see it on their next call — the
  // no-restart law).
  const engineSeam = options.engineProvider
    ? createLiveEngineAdapter(options.engineProvider)
    : options.engine ?? null;
  const cameraService = new CameraService(
    cameras, cameraAccess, homeService, areas, events,
    engineSeam, audit,
    { verifySession, registeredDeviceKey },
    options.engineSecretProvider || options.engineSecret
      ? {
          ...(options.engineSecretProvider ? { secretProvider: options.engineSecretProvider } : { secret: options.engineSecret }),
          now,
        }
      : null,
    now,
  );
  const eventService = new EventService(events, cameras, areas, audit, options.interpreter ?? null, {
    now,
    auth: cameraService,
  });
  eventService.setEngine(engineSeam);
  eventService.dedupWindowSec = options.dedupWindowSec
    ? Math.max(1, Math.floor(options.dedupWindowSec))
    : eventService.dedupWindowSec;

  // PORCH-161: discovery-first device onboarding. The scan seam is
  // injected at the transport layer (the hub builds the network/protocol
  // scanners); absent → an empty registry that fails closed with plain
  // language, manual entry stays the named fallback.
  const discoveries = options.discoveries ?? new DeviceDiscoveries();
  const discoveryService = new DiscoveryService(
    discoveryCandidates, discoveryCredentials, homeService, deviceService,
    audit, discoveries, { verifySession, registeredDeviceKey }, now,
    options.matterAdapter ?? null, options.matterProgress ?? null,
  );

  // PORCH-160: discovery-first camera onboarding. The camera scan pipeline
  // is injected at the transport layer (the hub builds the network scans);
  // absent → camera discovery fails closed with plain language, manual
  // stream-URL entry stays the named fallback.
  const cameraDiscoveries = options.cameraDiscoveries ?? null;
  const cameraDiscoveryService = new CameraDiscoveryService(
    cameraCandidates, discoveryCredentials, homeService, cameraService,
    audit, cameraDiscoveries, { verifySession, registeredDeviceKey }, now,
  );

  // PORCH-170: the engine↔hub pairing flow of record. The hub injects the
  // transport (the mDNS browse, the pairing client) and the config.engine
  // seam of record (the supported write path); absent pieces fail closed
  // with plain language — never a silent half-flow.
  const enginePairingDeps = options.enginePairing ?? {};
  const enginePairingService = new EnginePairingService(
    homeService, audit,
    {
      // An explicitly-injected null seam STAYS null (the fail-closed test
      // shape); only an absent deps bag falls back to the defaults.
      browse: "browse" in enginePairingDeps ? enginePairingDeps.browse : createEngineBrowse(),
      client: "client" in enginePairingDeps ? enginePairingDeps.client : createEnginePairingClient(),
      engineConfig: enginePairingDeps.engineConfig ?? null,
      machineOwner: enginePairingDeps.machineOwner ?? null,
    },
    { verifySession, registeredDeviceKey },
    now,
  );

  // PORCH-171: the storage question's relay — the wizard consumes the
  // engine console's validated setup plane of record (PORCH-136) through
  // the live engine seam; absent seam fails closed with plain language.
  const engineStorageService = new EngineStorageService(
    homeService,
    audit,
    { verifySession, registeredDeviceKey },
    engineSeam,
    now,
  );

  if (typeof options.onDeviceEvent === "function") {
    options.onDeviceEvent((event) => automationService.handleEvent(event));
  }

  // PORCH-139: the engine's detection bus feeds BOTH family consumers —
  // the event pipeline (dedup, observation/inference split, evidence) and
  // the automation rules — off one subscription. The home/area resolution
  // lives in the event service's association lookups; automations see the
  // same home-scoped facts.
  if (typeof options.onEngineEvent === "function") {
    options.onEngineEvent(async (detection) => {
      const result = await eventService.ingest(detection);
      if (result?.event) {
        await automationService.handleEvent({
          homeId: result.event.homeId,
          areaId: result.event.areaId,
          eventClass: String(detection?.cls ?? ""),
        });
        // PORCH-203: a freshly CREATED event (the dedup window's opening —
        // never an update inside it) fans to the injected home-event
        // consumer: the hub resolves the shared jobs engine's recognition
        // rules against {homeId, cameraRef, cls, at}. A dead consumer
        // never blocks the ingest.
        if (result.created && typeof options.onHomeEvent === "function") {
          try {
            await options.onHomeEvent({
              homeId: result.event.homeId,
              areaId: result.event.areaId,
              event: result.event._id,
              cameraRef: String(detection?.camera ?? ""),
              cls: String(detection?.cls ?? detection?.class ?? ""),
              at: String(result.event.startedAt ?? ""),
            });
          } catch {
            /* a dead consumer never blocks the ingest */
          }
        }
      }
      return result;
    });
  }

  const controllers = {
    home: new HomeController({
      homes: homeService,
      areas: areaService,
      audit,
      grants: grantService,
    }),
    device: new DeviceController(deviceService),
    automation: new AutomationController({ scenes: sceneService, automations: automationService }),
    camera: new CameraController(cameraService),
    cameraDiscovery: new CameraDiscoveryController(cameraDiscoveryService),
    enginePairing: new EnginePairingController(enginePairingService),
    engineStorage: new EngineStorageController(engineStorageService),
    event: new EventController(eventService, verifySession),
    discovery: new DiscoveryController(discoveryService),
  };

  // PORCH-149: the surface-list callables surfacesForActor composes — the
  // exact list services the controller surfaces() aggregates, wired after
  // the services exist (the grantResolver pattern).
  homeService.surfaceLists = {
    areas: ({ did, homeId }) => areaService.listForActor({ did, homeId }),
    devices: ({ did, homeId }) => deviceService.listForActor({ did, homeId }),
    scenes: ({ did, homeId }) => sceneService.listForActor({ did, homeId }),
    automations: ({ did, homeId }) => automationService.listForActor({ did, homeId }),
  };

  // PORCH-149: the home module's session-free actor tool surface — every
  // callable IS the service path its UI route resolves to (the session
  // methods delegate into these seams; no hidden API, no parallel
  // authorization: each call enforces the member's authorizeMember verdicts
  // live). The agent tool registry consumes this through injected callbacks;
  // the agent module imports no home source (CI-enforced boundary).
  const toolSurface = {
    /** GET /homes: the one homes read of record (list() and this seam are
      * projections over it); `detail` carries the agent tool attribution,
      * the seam stamps the agent source (the command seam's pattern). */
    homes: ({ did, detail = null }) =>
      homeService.homesForActor({ did, detail: detail ? { source: "agent", ...detail } : null }),
    /** GET /homes/:homeId (the controller surfaces() payload), session-free. */
    status: ({ did, homeId }) => homeService.surfacesForActor({ did, homeId }),
    /** GET /homes/:homeId/devices (the UI device read's actor path);
      * `detail` carries the agent tool attribution, the seam stamps the
      * agent source (the homes seam's pattern). */
    listDevices: ({ did, homeId, detail = null }) =>
      deviceService.listForActor({ did, homeId, detail: detail ? { source: "agent", ...detail } : null }),
    /** POST /devices/:deviceId/command's verdict path; detail carries agent attribution. */
    sendCommand: ({ did, deviceId, command, detail = {} }) =>
      deviceService.commandForActor({ did, deviceId, command, source: "agent", detail }),
    /** POST /scenes/:sceneId/run's verdict path; detail carries agent attribution. */
    runScene: ({ did, sceneId, detail = {} }) =>
      sceneService.runForActor({ did, sceneId, detail }),
    reviewEvents: ({ did, homeId, limit, offset }) =>
      eventService.listForActor({ did, homeId, limit, offset }),
  };

  return {
    api: createHomeRouter(controllers),
    controllers,
    homeService,
    areaService,
    deviceService,
    sceneService,
    automationService,
    grantService,
    auditService: audit,
    adapters,
    cameraService,
    cameraDiscoveryService,
    enginePairingService,
    engineStorageService,
    eventService,
    discoveryService,
    toolSurface,
  };
}

export default assembleHomeModule;
