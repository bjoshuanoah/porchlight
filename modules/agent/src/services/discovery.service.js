/**
 * Inference service discovery (PORCH-162, TS 2 "Inference service discovery"):
 * the hub discovers reachable inference services on the deployment host and
 * network — Ollama-class local servers (model enumeration via the
 * provider-class protocol, GET /api/tags), OpenAI-spec endpoints (GET
 * /v1/models), and the native MLX/CoreML runtime (always present where the
 * platform runs) — and the create-profile flow lists what it found. The
 * admin picks provider and model from lists, never by typing; hand-entry
 * remains the explicit advanced fallback into the SAME endpoint fields.
 *
 * Secrets law of record: addresses found by discovery are rendered to the
 * admin (the admin sees what the hub sees); they live ONLY in this module's
 * endpoint store as admin-visible rows (no credentials are ever captured —
 * keys ride the hub's existing secrets handling, nothing is invented). A
 * profile references a disclosed endpoint by REFERENCE (endpointRef), never
 * by address. Every scan lands an audit row; a previously disclosed endpoint
 * that stops answering scans out with the named, rendered unreachable state —
 * never silent (the TS-2 degradation law composes with the profile surfaces).
 */
import { randomUUID } from "node:crypto";
import { PROVIDER_CLASSES } from "@porchlight/agent-runtime";
import { fail } from "./errors.js";
import { requireAdmin } from "./profiles.service.js";

const DEFAULT_SCAN_TIMEOUT_MS = 1500;

/** Well-known inference-server ports probed on the deployment host. */
export const WELL_KNOWN_PORTS = {
  "local-server": [11434],
  "openai-spec": [1234, 8000, 8080],
};

async function fetchJson(url, timeoutMs = DEFAULT_SCAN_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Ollama-class model enumeration rides the provider-class protocol (GET /api/tags). */
async function ollamaModels(serviceAddress, timeoutMs) {
  const body = await fetchJson(new URL("/api/tags", serviceAddress), timeoutMs);
  const models = Array.isArray(body?.models) ? body.models.map((row) => row?.name).filter((name) => typeof name === "string") : [];
  return models.length > 0 ? { status: "alive", models } : null;
}

/** OpenAI-spec model enumeration rides GET /v1/models. */
async function openaiSpecModels(serviceAddress, timeoutMs) {
  const body = await fetchJson(new URL("/v1/models", serviceAddress), timeoutMs);
  const models = Array.isArray(body?.data) ? body.data.map((row) => row?.id).filter((id) => typeof id === "string") : [];
  return models.length > 0 ? { status: "alive", models } : null;
}

/**
 * The default runtime probe: scan the deployment host's well-known inference
 * ports for Ollama-class and OpenAI-spec servers; the native runtime is the
 * hub itself (always present where the platform runs). Deployments needing
 * deeper network discovery or native model enumeration inject `probes`.
 */
function defaultDiscoverServices(_, timeoutMs) {
  return Promise.all(
    Object.entries(WELL_KNOWN_PORTS).map(async ([providerClass, ports]) => {
      const found = await Promise.all(
        ports.map(async (port) => {
          const serviceAddress = `http://127.0.0.1:${port}`;
          const enumeration = providerClass === "local-server"
            ? await ollamaModels(serviceAddress, timeoutMs)
            : await openaiSpecModels(serviceAddress, timeoutMs);
          if (!enumeration) return null;
          return {
            providerClass,
            serviceAddress,
            serviceIdentity: enumeration.models.length > 0 ? enumeration.models[0] : serviceAddress,
            models: enumeration.models,
          };
        }),
      );
      return found.filter(Boolean);
    }),
  ).then((groups) => groups.flat());
}

function defaultProbeService(endpoint, timeoutMs) {
  if (endpoint.providerClass === "native-mlx") {
    return Promise.resolve({ status: "alive", models: [], reason: null });
  }
  const enumeration = endpoint.providerClass === "local-server"
    ? ollamaModels(endpoint.serviceAddress, timeoutMs)
    : openaiSpecModels(endpoint.serviceAddress, timeoutMs);
  return enumeration.then((found) => (found
    ? { status: "alive", models: found.models, reason: null }
    : { status: "unreachable", models: endpoint.models ?? [], reason: `${endpoint.serviceAddress} did not answer the ${endpoint.providerClass} enumeration call.` }));
}

function defaultNow() {
  return new Date().toISOString();
}

export class InferenceDiscoveryService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} endpoints — the
   *   module's disclosed-endpoint store (admin-visible addresses + model
   *   lists; endpointRef resolution target).
   * @param {import("./audit.service.js").AgentAuditService} audit
   * @param {{
   *   discoverServices?: (timeoutMs: number) => Promise<Array<{providerClass, serviceAddress, serviceIdentity, models}>>,
   *   probeService?: (endpoint: object, timeoutMs: number) => Promise<{status: "alive"|"unreachable", models: string[], reason: string|null}>,
   *   timeoutMs?: number,
   * }} [seam] — the injectable scan seam (tests fake it; the defaults probe
   *   the real deployment host).
   * @param {() => string} [now]
   */
  constructor(endpoints, audit, seam = {}, now = defaultNow) {
    if (!endpoints || typeof endpoints.find !== "function" || typeof endpoints.insertOne !== "function") {
      throw new TypeError("InferenceDiscoveryService: endpoint collection required");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("InferenceDiscoveryService: audit service required — every scan lands a row");
    }
    this.endpoints = endpoints;
    this.audit = audit;
    this.probes = {
      discoverServices: seam.discoverServices ?? defaultDiscoverServices,
      probeService: seam.probeService ?? defaultProbeService,
      timeoutMs: Number.isFinite(seam.timeoutMs) ? seam.timeoutMs : DEFAULT_SCAN_TIMEOUT_MS,
    };
    this.now = now;
  }

  /**
   * One scan: re-checks every disclosed endpoint (a saved service that stops
   * answering scans out with the named unreachable state — never silent),
   * then discovers what is reachable on the deployment. Every scan lands an
   * audit row.
   */
  async scan({ actorDid, isAdmin } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "inference-discovery" });
    if (denied) return denied;
    const saved = await this.endpoints.find({});
    const timeoutMs = this.probes.timeoutMs;
    const [fresh, probes] = await Promise.all([
      this.probes.discoverServices(timeoutMs),
      Promise.all(saved.map((endpoint) => this.probes.probeService(endpoint, timeoutMs).then((result) => ({ endpoint, result })))),
    ]);
    const savedByAddress = new Map();
    for (const endpoint of saved) {
      savedByAddress.set(`${endpoint.providerClass}|${endpoint.serviceAddress ?? ""}`, endpoint);
    }
    const candidates = [];
    const unreachable = [];
    for (const { endpoint, result } of probes) {
      const candidate = {
        providerClass: endpoint.providerClass,
        serviceAddress: endpoint.serviceAddress ?? null,
        serviceIdentity: endpoint.serviceIdentity ?? endpoint.name ?? endpoint.serviceAddress ?? null,
        models: Array.isArray(result.models) ? result.models : (endpoint.models ?? []),
        status: result.status,
        reason: result.reason ?? null,
        endpointRef: endpoint._id,
      };
      if (result.status === "unreachable") unreachable.push(candidate);
      else candidates.push(candidate);
    }
    const known = new Set(savedByAddress.keys());
    for (const service of Array.isArray(fresh) ? fresh : []) {
      if (!PROVIDER_CLASSES.includes(service?.providerClass)) continue;
      if (service.providerClass === "native-mlx") continue; // native rides the hub's own runtime — enumerated below
      const key = `${service.providerClass}|${service.serviceAddress ?? ""}`;
      if (known.has(key)) continue;
      candidates.push({
        providerClass: service.providerClass,
        serviceAddress: service.serviceAddress ?? null,
        serviceIdentity: service.serviceIdentity ?? service.serviceAddress ?? null,
        models: Array.isArray(service.models) ? service.models : [],
        status: "alive",
        reason: null,
        endpointRef: null,
      });
      known.add(key);
    }
    candidates.push({
      providerClass: "native-mlx",
      serviceAddress: null,
      serviceIdentity: "This hub's own runtime",
      models: [],
      status: "alive",
      reason: null,
      endpointRef: null,
    });
    const at = this.now();
    await this.audit.record({
      type: "inference-discovery",
      actorIdentityRef: actorDid,
      detail: {
        candidates: candidates.length,
        unreachable: unreachable.length,
        disclosedEndpoints: saved.length,
        at,
      },
    });
    return { candidates, unreachable, at };
  }

  /**
   * The admin confirms a candidate (or hand-enters the advanced fallback):
   * the same endpoint fields either way, explicitly labeled by source. The
   * endpoint row is the profile system's address of record — profiles
   * reference it by REFERENCE, never by carrying the address. A repeat
   * disclosure of the same class+address returns the existing row (one
   * endpoint of record per service).
   */
  async saveCandidate({ actorDid, isAdmin, providerClass, serviceAddress, serviceIdentity, models, source } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "endpoint-disclose" });
    if (denied) return denied;
    if (!PROVIDER_CLASSES.includes(providerClass)) {
      return fail("E_VALIDATION", `The provider class must be one of ${PROVIDER_CLASSES.join(", ")}.`);
    }
    const address =
      providerClass === "native-mlx"
        ? null
        : typeof serviceAddress === "string" && serviceAddress.trim() && /^https?:\/\//.test(serviceAddress.trim())
          ? serviceAddress.trim()
          : null;
    if (providerClass !== "native-mlx" && address === null) {
      return fail("E_VALIDATION", "A discovered or advanced endpoint carries its service address (an http(s) URL the hub can call).");
    }
    if (providerClass === "native-mlx" && serviceAddress != null) {
      return fail("E_VALIDATION", "Native classes use this hub's own runtime — no endpoint address.");
    }
    const modelIds = Array.isArray(models) ? models.map((m) => String(m)).filter((m) => m.trim().length > 0) : [];
    const normalizedSource = source === "advanced" ? "advanced" : "discovery";
    const existing = (await this.endpoints.find({ providerClass, serviceAddress: address }))[0];
    if (existing) return existing;
    const row = {
      _id: `endpoint_${randomUUID()}`,
      name: serviceIdentity ?? address ?? "This hub's own runtime",
      providerClass,
      serviceAddress: address,
      serviceIdentity: typeof serviceIdentity === "string" && serviceIdentity.trim() ? serviceIdentity.trim() : (address ?? "This hub's own runtime"),
      models: modelIds,
      source: normalizedSource,
      disclosedAt: this.now(),
      disclosedBy: actorDid,
    };
    await this.endpoints.insertOne(row);
    await this.audit.record({
      type: "endpoint-disclosed",
      actorIdentityRef: actorDid,
      detail: {
        endpointId: row._id,
        providerClass,
        serviceAddress: row.serviceAddress,
        source: normalizedSource,
        modelCount: modelIds.length,
      },
    });
    return row;
  }

  /** The admin's disclosed endpoints (admin-visible addresses, by law of record). */
  async listEndpoints() {
    return this.endpoints.find({});
  }
}

export default InferenceDiscoveryService;
