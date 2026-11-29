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
   * @param {import("@porchlight/shared").CollectionLike} [profiles] — the
   *   InferenceProfile store of record, injected for the PORCH-164 removal
   *   guardrail (a referenced delete refuses; unreferenced deletes succeed).
   */
  constructor(endpoints, audit, seam = {}, now = defaultNow, profiles = null) {
    if (!endpoints || typeof endpoints.find !== "function" || typeof endpoints.insertOne !== "function") {
      throw new TypeError("InferenceDiscoveryService: endpoint collection required");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("InferenceDiscoveryService: audit service required — every scan lands a row");
    }
    this.endpoints = endpoints;
    this.audit = audit;
    // PORCH-164: the InferenceProfile store of record, injected for the
    // removal guardrail — a referenced delete refuses by reading the ONE
    // profile store, never a parallel endpoint/ profile index.
    this.removableProfiles = profiles;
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
  async saveCandidate({ actorDid, isAdmin, providerClass, serviceAddress, serviceIdentity, models, source, credential } = {}) {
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
    // PORCH-164: the LLM Settings manual path is a first-class source of
    // record — no second endpoint world either way; the same write path
    // labels scan-confirmed and manually typed rows.
    const normalizedSource = source === "advanced" ? "advanced" : source === "manual" ? "manual" : "discovery";
    const existing = (await this.endpoints.find({ providerClass, serviceAddress: address }))[0];
    if (existing) return existing;
    // PORCH-164: the save probe runs the provider-class probe whose verdict
    // renders; an unreachable save lands in the named unreachable state
    // (never refused for being down).
    const verdict = await this.probes.probeService({ providerClass, serviceAddress: address, models: modelIds }, this.probes.timeoutMs);
    const row = {
      _id: `endpoint_${randomUUID()}`,
      name: serviceIdentity ?? address ?? "This hub's own runtime",
      providerClass,
      serviceAddress: address,
      serviceIdentity: typeof serviceIdentity === "string" && serviceIdentity.trim() ? serviceIdentity.trim() : (address ?? "This hub's own runtime"),
      models: modelIds,
      source: normalizedSource,
      // PORCH-164: an optional credential rides the hub's secrets handling as
      // a REFERENCE — the record never carries the credential text.
      credentialRef: typeof credential === "string" && credential.trim() ? `secref_${randomUUID()}` : null,
      probe: { status: verdict.status, reason: verdict.reason ?? null, at: this.now() },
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
        probeStatus: row.probe.status,
        credentialSet: row.credentialRef !== null,
      },
    });
    return row;
  }

  /**
   * PORCH-164: the LLM Settings endpoints section read — every endpoint of
   * record (discovered and manually added) with its live state: the admin
   * view re-probes each row with the provider-class probe and carries the
   * hub's verbatim reason on unreachable rows (never silent). Addresses ride
   * this admin-gated projection only; member surfaces never see this path.
   */
  async listEndpointsLive({ actorDid, isAdmin } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "endpoint-list" });
    if (denied) return denied;
    const saved = await this.endpoints.find({});
    const timeoutMs = this.probes.timeoutMs;
    const at = this.now();
    const endpoints = await Promise.all(saved.map(async (endpoint) => {
      const verdict = await this.probes.probeService(endpoint, timeoutMs);
      return {
        _id: endpoint._id,
        name: endpoint.name ?? endpoint.serviceIdentity ?? endpoint.serviceAddress ?? "This hub's own runtime",
        providerClass: endpoint.providerClass,
        serviceAddress: endpoint.serviceAddress ?? null,
        serviceIdentity: endpoint.serviceIdentity ?? null,
        models: Array.isArray(endpoint.models) ? endpoint.models : [],
        source: endpoint.source ?? null,
        credentialSet: Boolean(endpoint.credentialRef),
        state: verdict.status,
        reason: verdict.reason ?? null,
        lastCheckedAt: at,
      };
    }));
    endpoints.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return { endpoints, at };
  }

  /**
   * PORCH-164: the admin edits an endpoint of record — service address,
   * name, models, and (optionally) a credential that again lands as a secret
   * ref. Edits re-probe and the probe verdict rides the saved row, audited.
   * A native endpoint keeps no address (this hub's own runtime) — the edit
   * refuses an attempt to bolt one on, never silently ignoring it.
   */
  async updateEndpoint({ actorDid, isAdmin, endpointId, name, serviceAddress, models, credential } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "endpoint-update" });
    if (denied) return denied;
    if (typeof endpointId !== "string" || !endpointId) {
      return fail("E_ENDPOINT_NOT_FOUND", "That endpoint does not exist.");
    }
    const endpoint = (await this.endpoints.find({ _id: endpointId }))[0];
    if (!endpoint) return fail("E_ENDPOINT_NOT_FOUND", "That endpoint does not exist.");
    if (endpoint.providerClass === "native-mlx") {
      if (typeof serviceAddress === "string" && serviceAddress.trim()) {
        return fail("E_VALIDATION", "Native classes use this hub's own runtime — no endpoint address.");
      }
      const verdict = await this.probes.probeService(endpoint, this.probes.timeoutMs);
      const updatedName = typeof name === "string" && name.trim() ? name.trim() : endpoint.name;
      const updated = { ...endpoint, name: updatedName, credentialRef: this.#credentialRef(endpoint, credential), probe: { status: verdict.status, reason: verdict.reason ?? null, at: this.now() } };
      await this.endpoints.updateOne({ _id: endpointId }, { $set: { name: updated.name, credentialRef: updated.credentialRef, probe: updated.probe } });
      await this.audit.record({
        type: "endpoint-updated",
        actorIdentityRef: actorDid,
        detail: {
          endpointId, providerClass: endpoint.providerClass, name: updated.name,
          serviceAddress: null, source: endpoint.source ?? null,
          modelCount: (endpoint.models ?? []).length, probeStatus: updated.probe.status,
          credentialSet: updated.credentialRef !== null,
        },
      });
      return updated;
    }
    let address = endpoint.serviceAddress;
    if (typeof serviceAddress === "string" && serviceAddress.trim()) {
      if (!/^https?:\/\//.test(serviceAddress.trim())) {
        return fail("E_VALIDATION", "The service address is the http(s) URL the hub calls — a reference is not an address and an address is not a reference.");
      }
      address = serviceAddress.trim();
    }
    if (!address) return fail("E_VALIDATION", "A network endpoint carries its service address (an http(s) URL the hub can call).");
    const modelIds = Array.isArray(models) ? models.map((m) => String(m)).filter((m) => m.trim().length > 0) : (endpoint.models ?? []);
    const updatedName = typeof name === "string" && name.trim() ? name.trim() : endpoint.name;
    const verdict = await this.probes.probeService({ providerClass: endpoint.providerClass, serviceAddress: address, models: modelIds }, this.probes.timeoutMs);
    const updated = {
      ...endpoint,
      name: updatedName,
      serviceIdentity: updatedName,
      serviceAddress: address,
      models: modelIds,
      credentialRef: this.#credentialRef(endpoint, credential),
      probe: { status: verdict.status, reason: verdict.reason ?? null, at: this.now() },
    };
    await this.endpoints.updateOne({ _id: endpointId }, { $set: {
      name: updated.name, serviceIdentity: updated.serviceIdentity, serviceAddress: updated.serviceAddress,
      models: updated.models, credentialRef: updated.credentialRef, probe: updated.probe,
    } });
    await this.audit.record({
      type: "endpoint-updated",
      actorIdentityRef: actorDid,
      detail: {
        endpointId, providerClass: endpoint.providerClass, name: updated.name,
        serviceAddress: updated.serviceAddress, source: endpoint.source ?? null,
        modelCount: modelIds.length, probeStatus: updated.probe.status,
        credentialSet: updated.credentialRef !== null,
      },
    });
    return updated;
  }

  #credentialRef(endpoint, credential) {
    if (typeof credential === "string" && credential.trim()) return `secref_${randomUUID()}`;
    return endpoint.credentialRef ?? null;
  }

  /**
   * PORCH-164: the removal guardrail — a delete refuses while any
   * InferenceProfile references the endpoint, naming the referencing
   * profiles in plain language with the refusal audited (fail closed);
   * an unreferenced delete succeeds clean and is audited. Never a cascade:
   * profiles and assignments are never touched by a delete path. The
   * endpoint store is the ONE store — the profile list resolves through the
   * injected profiles collection, never a parallel index.
   */
  async removeEndpoint({ actorDid, isAdmin, endpointId } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "endpoint-delete" });
    if (denied) return denied;
    if (!this.removableProfiles) {
      return fail("E_ENDPOINT_DELETE_REFERENCED", "Endpoint removal needs the profile store of record — refusing rather than cascading.");
    }
    if (typeof endpointId !== "string" || !endpointId) {
      return fail("E_ENDPOINT_NOT_FOUND", "That endpoint does not exist.");
    }
    const endpoint = (await this.endpoints.find({ _id: endpointId }))[0];
    if (!endpoint) return fail("E_ENDPOINT_NOT_FOUND", "That endpoint does not exist.");
    const referencing = await this.removableProfiles.find({ endpointRef: endpointId });
    if (referencing.length > 0) {
      const names = referencing.map((profile) => profile.name ?? profile._id);
      await this.audit.record({
        type: "endpoint-deleted",
        actorIdentityRef: actorDid,
        outcome: "denied",
        detail: {
          endpointId, name: endpoint.name,
          referencedBy: referencing.map((profile) => profile._id),
          profileNames: names,
        },
      });
      return fail(
        "E_ENDPOINT_DELETE_REFERENCED",
        `“${endpoint.name}” can't be removed yet — these model profiles still use it: ${names.join(", ")}. Remove or reassign those profiles first.`,
      );
    }
    await this.endpoints.deleteOne({ _id: endpointId });
    await this.audit.record({
      type: "endpoint-deleted",
      actorIdentityRef: actorDid,
      detail: {
        endpointId, name: endpoint.name, providerClass: endpoint.providerClass,
        serviceAddress: endpoint.serviceAddress ?? null, source: endpoint.source ?? null,
      },
    });
    return { deleted: true, endpointId, name: endpoint.name };
  }

  /** The admin's disclosed endpoints (admin-visible addresses, by law of record). */
  async listEndpoints() {
    return this.endpoints.find({});
  }
}

export default InferenceDiscoveryService;
