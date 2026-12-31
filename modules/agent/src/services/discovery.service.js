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
 * endpoint store as admin-visible rows. Credentials ride the hub's credential
 * store of record (`inference_secrets`) as ref targets — the endpoint row
 * keeps a `credentialRef` and NEVER the text; the text rides the probe's
 * enumeration and the inference calls, and renders nowhere. A profile
 * references a disclosed endpoint by REFERENCE (endpointRef), never
 * by address. Every scan lands an audit row; a previously disclosed endpoint
 * that stops answering scans out with the named, rendered unreachable state —
 * never silent (the TS-2 degradation law composes with the profile surfaces).
 *
 * Capability discovery (PORCH-251, Brian's Dec 17, 2026 ruling): at
 * probe/enumeration time the probe also interrogates the provider-class
 * protocol for what a discovered MODEL can do. The Ollama-class class rides
 * POST /api/show and counts ONLY the server's own `capabilities`
 * declaration; the OpenAI-spec and native classes report nothing learnable
 * per model at build. A model whose protocol reveals nothing declares
 * nothing (honest zero — never guessed from a name or a family). The
 * learning rides every discovery result beside the model identity
 * (`modelCapabilities`, keyed by model id), the define flow pre-fills from
 * it, and the endpoint row keeps the last-known learning beside its
 * last-known model list.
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

/** Auth header the probe rides when an endpoint of record carries a credential (the same Bearer shape inference sends). */
function authHeaders(credentialText) {
  return typeof credentialText === "string" && credentialText.length > 0
    ? { authorization: `Bearer ${credentialText}` }
    : {};
}

/**
 * The probe's enumeration read of record. Returns the enumerated model list,
 * or the status the endpoint refused with (a 401/403 must NAME the credential
 * verdict — the "reachable" that rides an unauthenticated call while the
 * model call itself 401s is exactly the lie the probe must never tell).
 * Null: the endpoint did not answer at all (network/timeout).
 */
async function fetchJson(url, timeoutMs, credentialText, extraHeaders = {}, postBody = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: postBody ? "POST" : "GET",
      signal: controller.signal,
      headers: { ...authHeaders(credentialText), ...(postBody ? { "content-type": "application/json" } : {}), ...extraHeaders },
      body: postBody ? JSON.stringify(postBody) : undefined,
    });
    if (!response.ok) return { refused: response.status };
    return { models: null, json: await response.json() };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Ollama-class model enumeration rides the provider-class protocol (GET /api/tags). */
async function ollamaModels(serviceAddress, timeoutMs, credentialText) {
  const result = await fetchJson(new URL("/api/tags", serviceAddress), timeoutMs, credentialText);
  if (!result || result.refused) return result;
  const models = Array.isArray(result.json?.models) ? result.json.models.map((row) => row?.name).filter((name) => typeof name === "string") : [];
  return models.length > 0 ? { models } : null;
}

/** OpenAI-spec model enumeration rides GET /v1/models. */
async function openaiSpecModels(serviceAddress, timeoutMs, credentialText) {
  const result = await fetchJson(new URL("/v1/models", serviceAddress), timeoutMs, credentialText);
  if (!result || result.refused) return result;
  const models = Array.isArray(result.json?.data) ? result.json.data.map((row) => row?.id).filter((id) => typeof id === "string") : [];
  return models.length > 0 ? { models } : null;
}

/**
 * Capability learning over the provider's own protocol (PORCH-251). The
 * Ollama-class learnable read of record is POST /api/show for the model:
 * ONLY the server's own `capabilities` declaration is counted — the probe
 * never infers a capability from a model name, a family, or a codebook
 * field. A server that does not answer, or answers without the field,
 * teaches nothing (empty learning — honest zero, never guessed).
 */
async function ollamaShowCapabilities(serviceAddress, modelId, timeoutMs, credentialText) {
  const result = await fetchJson(new URL("/api/show", serviceAddress), timeoutMs, credentialText, {}, { model: modelId });
  if (!result || result.refused) return [];
  const capabilities = Array.isArray(result.json?.capabilities)
    ? result.json.capabilities.map((name) => (typeof name === "string" ? name.trim().toLowerCase() : null)).filter((name) => name)
    : [];
  return [...new Set(capabilities)];
}

/**
 * Per-model capability learning for one service, over each provider class's
 * OWN protocol: the Ollama-class class calls /api/show per enumerated model;
 * the OpenAI-spec and native classes report no per-model capability metadata
 * at build, and a class with nothing learnable returns an EMPTY learning —
 * never a guess that invents a capability the provider cannot demonstrate.
 */
async function learnServiceCapabilities(providerClass, serviceAddress, modelIds, timeoutMs, credentialText = null) {
  if (providerClass !== "local-server") return {};
  const learned = {};
  for (const modelId of modelIds) {
    const capabilities = await ollamaShowCapabilities(serviceAddress, modelId, timeoutMs, credentialText);
    if (capabilities.length > 0) learned[modelId] = capabilities;
  }
  return learned;
}

/**
 * The default runtime probe: scan the deployment host's well-known inference
 * ports for Ollama-class and OpenAI-spec servers; the native runtime is the
 * hub itself (always present where the platform runs). Deployments needing
 * deeper network discovery or native model enumeration inject `probes`.
 */
export function defaultDiscoverServices(_, timeoutMs) {
  return Promise.all(
    Object.entries(WELL_KNOWN_PORTS).map(async ([providerClass, ports]) => {
      const found = await Promise.all(
        ports.map(async (port) => {
          const serviceAddress = `http://127.0.0.1:${port}`;
          const enumeration = (providerClass === "local-server"
            ? await ollamaModels(serviceAddress, timeoutMs)
            : await openaiSpecModels(serviceAddress, timeoutMs)) ?? null;
          if (!enumeration || !Array.isArray(enumeration.models)) return null;
          return {
            providerClass,
            serviceAddress,
            serviceIdentity: enumeration.models.length > 0 ? enumeration.models[0] : serviceAddress,
            models: enumeration.models,
            modelCapabilities: await learnServiceCapabilities(providerClass, serviceAddress, enumeration.models, timeoutMs),
          };
        }),
      );
      return found.filter(Boolean);
    }),
  ).then((groups) => groups.flat());
}

export function defaultProbeService(endpoint, timeoutMs, credentialText = null) {
  if (endpoint.providerClass === "native-mlx") {
    return Promise.resolve({ status: "alive", models: [], reason: null, modelCapabilities: {} });
  }
  // PORCH-305, the December 2026 rework of record, Brian: the connected
  // OAuth class has no provider-class probe of its own — the connection row
  // (connected/flagged/revoked) is its ONE live state of record and renders
  // on the connected-providers surface. The endpoint row itself can only
  // exist because a sign-in exchange completed, so the verdict is alive and
  // the stored model list rides (no invented enumeration, ever). PORCH-326:
  // model enumeration rides the connector's own listing call at connect and
  // on the explicit re-run (ConnectedProvidersService), never this probe —
  // the row's modelDiscovery stamp carries that outcome verbatim.
  if (endpoint.providerClass === "connected-oauth") {
    return Promise.resolve({ status: "alive", models: endpoint.models ?? [], reason: null, modelCapabilities: {} });
  }
  const enumeration = endpoint.providerClass === "local-server"
    ? ollamaModels(endpoint.serviceAddress, timeoutMs, credentialText)
    : openaiSpecModels(endpoint.serviceAddress, timeoutMs, credentialText);
  return enumeration.then(async (result) => {
    if (result?.refused) {
      const reason = (result.refused === 401 || result.refused === 403)
        ? `${endpoint.serviceAddress} refused the ${endpoint.providerClass} enumeration call (HTTP ${result.refused}) — ${credentialText
          ? "the stored credential was rejected; correct or replace it in this endpoint's Edit dialog."
          : "the endpoint wants a credential; add one in this endpoint's Edit dialog."}`
        : `${endpoint.serviceAddress} did not answer the ${endpoint.providerClass} enumeration call (HTTP ${result.refused}).`;
      return { status: "unreachable", models: endpoint.models ?? [], reason };
    }
    if (!result) {
      return { status: "unreachable", models: endpoint.models ?? [], reason: `${endpoint.serviceAddress} did not answer the ${endpoint.providerClass} enumeration call.` };
    }
    const modelCapabilities = await learnServiceCapabilities(endpoint.providerClass, endpoint.serviceAddress, result.models, timeoutMs, credentialText);
    return { status: "alive", models: result.models, reason: null, modelCapabilities };
  });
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
   *   discoverServices?: (timeoutMs: number) => Promise<Array<{providerClass, serviceAddress, serviceIdentity, models, modelCapabilities?: Record<string, string[]>}>>,
   *   probeService?: (endpoint: object, timeoutMs: number, credentialText: string|null) => Promise<{status: "alive"|"unreachable", models: string[], reason: string|null, modelCapabilities?: Record<string, string[]>}>,
   *   timeoutMs?: number,
   * }} [seam] — the injectable scan seam (tests fake it; the defaults probe
   *   the real deployment host).
   * @param {() => string} [now]
   * @param {import("@porchlight/shared").CollectionLike} [profiles] — the
   *   InferenceProfile store of record, injected for the PORCH-164 removal
   *   guardrail (a referenced delete refuses; unreferenced deletes succeed).
   * @param {import("@porchlight/shared").CollectionLike} [secrets] — the
   *   credential store of record (PORCH-164 amendment, Nov 29 user report: a
   *   `secref_…` reference that resolves to nothing made every credentialed
   *   endpoint lie — the probe called it unauthenticated and reachable while
   *   the model call itself refused with 401). The endpoint row keeps ONLY the
   *   ref; the text lives here and never renders anywhere. Refusals to use it
   *   (a credential typed with no store mounted) fail closed in plain language.
   */
  constructor(endpoints, audit, seam = {}, now = defaultNow, profiles = null, secrets = null) {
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
    // PORCH-164 amendment: the credential store of record — ref-only law
    // stays on the endpoint rows; the text lives here and rides the probe.
    this.secrets = secrets;
    this.probes = {
      discoverServices: seam.discoverServices ?? defaultDiscoverServices,
      probeService: seam.probeService ?? defaultProbeService,
      timeoutMs: Number.isFinite(seam.timeoutMs) ? seam.timeoutMs : DEFAULT_SCAN_TIMEOUT_MS,
    };
    this.now = now;
  }

  /** The credential text an endpoint's secret ref names today (null: none, or unresolvable — the probe then calls unauthenticated and must NAME whatever the endpoint says). */
  async #credentialTextFor(endpoint) {
    if (!endpoint?.credentialRef || !this.secrets) return null;
    const row = await this.secrets.findOne({ _id: endpoint.credentialRef });
    return row && typeof row.credential === "string" && row.credential ? row.credential : null;
  }

  /** The probe with this row's credential of record riding the enumeration. An unsaved row's fresh credential text rides via the override — the save probe verifies the credential the admin just typed, before any ref exists. */
  async #probe(endpoint, credentialTextOverride = null) {
    return this.probes.probeService({ ...endpoint }, this.probes.timeoutMs, credentialTextOverride ?? (await this.#credentialTextFor(endpoint)));
  }

  /** A credential the admin typed this turn lands in the store of record; only its ref comes back. Fail closed when no store is mounted. */
  #requireCredentialStore(hasCredential) {
    if (!hasCredential || this.secrets) return null;
    return fail("E_VALIDATION", "The hub has no credential store mounted — the credential cannot be kept as a secret reference. Save the endpoint without a credential, or mount the hub's credential store.");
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
    // PORCH-305, the December 2026 rework of record, Brian: connected-OAuth
    // endpoint rows ride the sign-in exchange's own entitlement — the
    // provider-class probe has nothing to enumerate over them, and the
    // connection row is their single live state of record. They land their
    // own candidate rows beside the other classes so discovery-led define
    // flows show the connected models as candidates.
    const connectedOAuthRows = saved.filter((endpoint) => endpoint.providerClass === "connected-oauth");
    const probedRows = saved.filter((endpoint) => endpoint.providerClass !== "connected-oauth");
    const timeoutMs = this.probes.timeoutMs;
    const [fresh, probes] = await Promise.all([
      this.probes.discoverServices(timeoutMs),
      Promise.all(probedRows.map((endpoint) => this.#probe(endpoint).then((result) => ({ endpoint, result })))),
    ]);
    const savedByAddress = new Map();
    for (const endpoint of saved) {
      savedByAddress.set(`${endpoint.providerClass}|${endpoint.serviceAddress ?? ""}`, endpoint);
    }
    const candidates = [];
    const unreachable = [];
    for (const { endpoint, result } of probes) {
      // Capability law: an alive probe carries exactly what THIS probe
      // learned over the provider's own protocol (empty when the protocol
      // revealed nothing); an unreachable save keeps the last-known
      // learning beside its last-known model list — never a fresh guess.
      const modelCapabilities = result.status === "alive"
        ? (result.modelCapabilities && typeof result.modelCapabilities === "object" ? result.modelCapabilities : {})
        : (endpoint.modelCapabilities && typeof endpoint.modelCapabilities === "object" ? endpoint.modelCapabilities : {});
      const candidate = {
        providerClass: endpoint.providerClass,
        serviceAddress: endpoint.serviceAddress ?? null,
        serviceIdentity: endpoint.serviceIdentity ?? endpoint.name ?? endpoint.serviceAddress ?? null,
        models: Array.isArray(result.models) ? result.models : (endpoint.models ?? []),
        modelCapabilities,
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
        modelCapabilities: service.modelCapabilities && typeof service.modelCapabilities === "object" ? service.modelCapabilities : {},
        status: "alive",
        reason: null,
        endpointRef: null,
      });
      known.add(key);
    }
    // PORCH-305, the December 2026 rework of record, Brian: one read-only
    // candidate row per connected endpoint record — providerClass
    // "connected-oauth", carrying the row's models. Read-only and additive:
    // nothing probes, nothing writes, and the honest state (including any
    // flagged/revoked connection) renders on the connected-providers
    // surface, which stays the single state source. PORCH-326: the row's
    // own model-discovery state rides beside the models — an unreachable
    // listing renders its named reason in the picker flow, never silent.
    for (const endpoint of connectedOAuthRows) {
      candidates.push({
        providerClass: "connected-oauth",
        serviceAddress: endpoint.serviceAddress ?? null,
        serviceIdentity: endpoint.serviceIdentity ?? endpoint.name ?? endpoint.serviceAddress ?? null,
        models: Array.isArray(endpoint.models) ? endpoint.models : [],
        modelCapabilities: endpoint.modelCapabilities && typeof endpoint.modelCapabilities === "object" ? endpoint.modelCapabilities : {},
        modelDiscovery: endpoint.modelDiscovery && typeof endpoint.modelDiscovery === "object" ? endpoint.modelDiscovery : null,
        status: "alive",
        reason: null,
        endpointRef: endpoint._id,
      });
    }
    candidates.push({
      providerClass: "native-mlx",
      serviceAddress: null,
      serviceIdentity: "This hub's own runtime",
      models: [],
      modelCapabilities: {},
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
        learnedCapabilityModels: candidates.reduce((count, candidate) => count + Object.keys(candidate.modelCapabilities ?? {}).length, 0),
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
    // PORCH-305, the December 2026 rework of record, Brian: a connected-OAuth
    // endpoint is born ONLY from completing a connected-provider sign-in
    // exchange (the service of record lands it) — never the manual or
    // discovery add path. Fail closed: an endpoint the add path could not
    // prove would invite a dead profile entry.
    if (providerClass === "connected-oauth") {
      return fail("E_VALIDATION", "Connected OAuth endpoints are created only by completing a connected-provider sign-in flow — they never ride the manual or discovery add path.");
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
    const credentialText = typeof credential === "string" && credential.trim() ? credential.trim() : null;
    const storeDenied = this.#requireCredentialStore(credentialText !== null);
    if (storeDenied) return storeDenied;
    // PORCH-164: the LLM Settings manual path is a first-class source of
    // record — no second endpoint world either way; the same write path
    // labels scan-confirmed and manually typed rows.
    const normalizedSource = source === "advanced" ? "advanced" : source === "manual" ? "manual" : "discovery";
    const existing = (await this.endpoints.find({ providerClass, serviceAddress: address }))[0];
    if (existing) return existing;
    // PORCH-164: the save probe runs the provider-class probe whose verdict
    // renders; an unreachable save lands in the named unreachable state
    // (never refused for being down). The probe rides the endpoint's stored
    // credential (amendment, Nov 29 report) and the enumeration result fills
    // a typed-empty model list — the admin never re-types what the endpoint
    // itself just named.
    const verdict = await this.#probe({ providerClass, serviceAddress: address, models: modelIds }, credentialText);
    const row = {
      _id: `endpoint_${randomUUID()}`,
      name: serviceIdentity ?? address ?? "This hub's own runtime",
      providerClass,
      serviceAddress: address,
      serviceIdentity: typeof serviceIdentity === "string" && serviceIdentity.trim() ? serviceIdentity.trim() : (address ?? "This hub's own runtime"),
      models: modelIds.length > 0 ? modelIds : (Array.isArray(verdict.models) ? verdict.models.filter((m) => typeof m === "string" && m) : []),
      // Capability learning earned this probe rides the row of record; the
      // endpoint keeps the LAST-KNOWN learning beside its last-known model
      // list (learned over the provider's own protocol — never guessed).
      modelCapabilities: verdict.modelCapabilities && typeof verdict.modelCapabilities === "object" ? verdict.modelCapabilities : {},
      source: normalizedSource,
      // PORCH-164: an optional credential rides the hub's secrets handling as
      // a REFERENCE — the record never carries the credential text.
      credentialRef: credentialText ? `secref_${randomUUID()}` : null,
      probe: { status: verdict.status, reason: verdict.reason ?? null, at: this.now() },
      disclosedAt: this.now(),
      disclosedBy: actorDid,
    };
    if (row.credentialRef) {
      await this.secrets.insertOne({ _id: row.credentialRef, credential: credentialText, endpointId: row._id, createdAt: this.now() });
    }
    await this.endpoints.insertOne(row);
    await this.audit.record({
      type: "endpoint-disclosed",
      actorIdentityRef: actorDid,
      detail: {
        endpointId: row._id,
        providerClass,
        serviceAddress: row.serviceAddress,
        source: normalizedSource,
        modelCount: row.models.length,
        learnedCapabilityModels: Object.keys(row.modelCapabilities).length,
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
    const at = this.now();
    const endpoints = await Promise.all(saved.map(async (endpoint) => {
      const verdict = await this.#probe(endpoint);
      return {
        _id: endpoint._id,
        name: endpoint.name ?? endpoint.serviceIdentity ?? endpoint.serviceAddress ?? "This hub's own runtime",
        providerClass: endpoint.providerClass,
        serviceAddress: endpoint.serviceAddress ?? null,
        serviceIdentity: endpoint.serviceIdentity ?? null,
        models: Array.isArray(endpoint.models) ? endpoint.models : [],
        modelCapabilities: endpoint.modelCapabilities && typeof endpoint.modelCapabilities === "object" ? endpoint.modelCapabilities : {},
        // PORCH-326: the connected-provider listing state rides verbatim —
        // the endpoint row renders the named state (listed count, or the
        // unreachable reason with its retry affordance), never silent.
        modelDiscovery: endpoint.modelDiscovery && typeof endpoint.modelDiscovery === "object" ? endpoint.modelDiscovery : null,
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
      const credentialText = typeof credential === "string" && credential.trim() ? credential.trim() : null;
      const storeDenied = this.#requireCredentialStore(credentialText !== null);
      if (storeDenied) return storeDenied;
      const verdict = await this.#probe(endpoint);
      const updatedName = typeof name === "string" && name.trim() ? name.trim() : endpoint.name;
      const updated = { ...endpoint, name: updatedName, credentialRef: await this.#rotateCredential(endpoint, credentialText), probe: { status: verdict.status, reason: verdict.reason ?? null, at: this.now() } };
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
    const credentialText = typeof credential === "string" && credential.trim() ? credential.trim() : null;
    const storeDenied = this.#requireCredentialStore(credentialText !== null);
    if (storeDenied) return storeDenied;
    const modelIds = Array.isArray(models) ? models.map((m) => String(m)).filter((m) => m.trim().length > 0) : (endpoint.models ?? []);
    const updatedName = typeof name === "string" && name.trim() ? name.trim() : endpoint.name;
    const verdict = await this.#probe({ providerClass: endpoint.providerClass, serviceAddress: address, models: modelIds });
    // Symmetric with the save: an edit that leaves the model list empty
    // takes the enumeration the probe just earned (Brian's Nov 29 report:
    // a manual row stuck at models: [] with a perfectly enumeratable
    // endpoint behind it). A typed list always wins — never discarded.
    const enumerated = Array.isArray(verdict.models) ? verdict.models.filter((m) => typeof m === "string" && m) : [];
    const finalModels = modelIds.length > 0 ? modelIds : (enumerated.length > 0 ? enumerated : modelIds);
    // Capability learning: an alive probe refreshes the row's last-known
    // learning; an unreachable probe keeps the last-known one — never a fresh
    // guess, never a silent clearing.
    const modelCapabilities = verdict.status === "alive"
      ? (verdict.modelCapabilities && typeof verdict.modelCapabilities === "object" ? verdict.modelCapabilities : {})
      : (endpoint.modelCapabilities && typeof endpoint.modelCapabilities === "object" ? endpoint.modelCapabilities : {});
    const updated = {
      ...endpoint,
      name: updatedName,
      serviceIdentity: updatedName,
      serviceAddress: address,
      models: finalModels,
      modelCapabilities,
      credentialRef: await this.#rotateCredential(endpoint, credentialText),
      probe: { status: verdict.status, reason: verdict.reason ?? null, at: this.now() },
    };
    await this.endpoints.updateOne({ _id: endpointId }, { $set: {
      name: updated.name, serviceIdentity: updated.serviceIdentity, serviceAddress: updated.serviceAddress,
      models: updated.models, modelCapabilities: updated.modelCapabilities,
      credentialRef: updated.credentialRef, probe: updated.probe,
    } });
    await this.audit.record({
      type: "endpoint-updated",
      actorIdentityRef: actorDid,
      detail: {
        endpointId, providerClass: endpoint.providerClass, name: updated.name,
        serviceAddress: updated.serviceAddress, source: endpoint.source ?? null,
        modelCount: updated.models.length, probeStatus: updated.probe.status,
        credentialSet: updated.credentialRef !== null,
      },
    });
    return updated;
  }

  /** A rotated credential: new text lands in the store of record under a fresh ref; the superseded ref's row is purged — the old text outlives nothing. */
  async #rotateCredential(endpoint, credentialText) {
    if (!credentialText) return endpoint.credentialRef ?? null;
    const ref = `secref_${randomUUID()}`;
    await this.secrets.insertOne({ _id: ref, credential: credentialText, endpointId: endpoint._id, createdAt: this.now() });
    if (endpoint.credentialRef && endpoint.credentialRef !== ref) {
      await this.secrets.deleteOne({ _id: endpoint.credentialRef });
    }
    return ref;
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
    // The endpoint's own credential rows are its artifacts — the removal is
    // clean of record text too. This is never the profile cascade the
    // guardrail refuses: profiles are untouched above.
    await this.secrets?.deleteMany({ endpointId });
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
