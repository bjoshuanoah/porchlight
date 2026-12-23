/**
 * PORCH-305, the December 2026 rework of record, Brian — the Big-3
 * connected providers (OpenAI Codex local-systems OAuth class, Anthropic,
 * xAI Grok). The ConnectedProvidersService is the ONE write path for the
 * `connected_providers` collection: the owner signs in through each
 * provider's own published OAuth flow, the tokens ride the hub's secrets
 * handling as REFERENCE fields only (never token text on the record, never
 * a log line, never an audit or provenance row), and the connection owns an
 * endpoint record of record (providerClass "connected-oauth") that the
 * discovery-led define flows read beside the other classes.
 *
 * Privacy law of record (TS 2): connection rows carry `credentialRef` /
 * `refreshRef` references; the text lives in `inference_secrets` and rides
 * the Authorization header and nothing else. Token text NEVER lands an
 * audit row, NEVER renders from list(), and NEVER returns any further
 * than accessTokenFor's caller (the transport's Authorization header).
 *
 * Never silent: every connect start/completion/refusal, every refresh, and
 * every removal (granted or refused) lands an audit row. Upstream revocation
 * flips the row "revoked" with the hub's plain reason and refuses in plain
 * language — never a silent 401 downgrade.
 *
 * xAI law of record: xAI publishes no local-application OAuth flow (API
 * keys only; verified against docs.x.ai, 2026-12-23). The connect write
 * therefore lands a "flagged" row naming exactly that, with NO flow — the
 * hub never ships an invented OAuth. Any connected-row call with provider
 * xai refuses fail closed (there is nothing to call).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fail, typed } from "./errors.js";
import { requireAdmin } from "./profiles.service.js";

/**
 * The OAuth mechanics of record, each constant cited against the published
 * docs it was verified against (PORCH-305 ac-4: anything the published docs
 * cannot verify becomes a flags entry on the connection row — never a
 * silently assumed term). Verified 2026-12-23.
 */
export const CONNECTED_PROVIDER_MECHANICS = {
  openai: {
    /** Verified against the openai/codex client's login flow (github.com/openai/codex, codex-rs/login/src — server.rs), 2026-12-23. */
    authorizeUrl: "https://auth.openai.com/oauth/authorize",
    /** Verified against github.com/openai/codex codex-rs/login/src (form-encoded POST), 2026-12-23. */
    tokenUrl: "https://auth.openai.com/oauth/token",
    /** Codex's public CLI client id ("local-systems" class). Verified against github.com/openai/codex codex-rs/login/src, 2026-12-23. */
    clientId: "app_EMoamEEZ73f0CkXaXp7hrann",
    /** The hub requests only the login scopes. The Codex client itself also
     * requests api.connectors.read/invoke — this narrower set is a flags
     * entry on the row (ac-4), never a silently narrowed request. Verified
     * against github.com/openai/codex codex-rs/login/src, 2026-12-23. */
    scope: "openid profile email offline_access",
    /** Verified against github.com/openai/codex codex-rs/login/src (localhost:1455 callback), 2026-12-23. */
    callbackPath: "/auth/callback",
    redirectPorts: [1455, 1457],
    /** "form" — the Codex token endpoint takes the form-encoded shape; verified 2026-12-23 (above). */
    tokenBody: "form",
    /** The ChatGPT-backend Responses route the Codex client itself calls. Verified against github.com/openai/codex (codex-rs/backend-client/src/client.rs) and developers.openai.com Codex docs, 2026-12-23. NOT a versioned public API contract — flagged on every openai row. */
    serviceAddress: "https://chatgpt.com/backend-api/codex",
    endpointName: "OpenAI (Codex)",
    /** Verified against github.com/openai/codex codex-rs/login/src (refresh rides client_id only), 2026-12-23. */
    refreshBody: "form",
  },
  anthropic: {
    /** Verified against platform.claude.com "Sign in with Claude" flow docs (Beta), 2026-12-23. */
    authorizeUrl: "https://auth.claude.com/oauth/authorize",
    /** Verified against platform.claude.com sign-in-with-claude scopes/tokens/claims + setup docs (JSON body), 2026-12-23. */
    tokenUrl: "https://auth.claude.com/v1/oauth/token",
    /** No built-in public client id — the owner supplies the client id of their registered "Sign in with Claude" app (the setup docs' Console flow), 2026-12-23. */
    clientId: null,
    /** Verified against platform.claude.com sign-in-with-claude scopes/tokens/claims (offline_access grants the refresh token and must be enabled on the app), 2026-12-23. */
    scope: "openid email profile offline_access",
    callbackPath: "/callback",
    redirectPorts: [1455, 1457],
    /** "json" — the Claude token endpoint takes the JSON shape; verified 2026-12-23 (above). */
    tokenBody: "json",
    /** The Messages API base of record. Verified against platform.claude.com API docs, 2026-12-23. */
    serviceAddress: "https://api.anthropic.com",
    endpointName: "Anthropic (Claude)",
  },
};

/** The Big-3 provider keys of record (models.js connectedProvider.provider). */
export const CONNECTED_PROVIDERS = ["openai", "anthropic", "xai"];

/** The provider-flag contract terms of record (ac-4). Every unverifiable term lives here, never on the wire silently. */
export const CONNECTED_PROVIDER_FLAGS = {
  openai: [
    { term: "scope-set", detail: "The hub requests the login scopes only; the Codex client also requests api.connectors.read/api.connectors.invoke (verified against github.com/openai/codex codex-rs/login/src, 2026-12-23)." },
    { term: "backend-contract", detail: "The ChatGPT-backend Responses route follows the Codex client's own calls, not a versioned public API contract — OpenAI names Codex app-server the supported path (verified against github.com/openai/codex and developers.openai.com, 2026-12-23)." },
    { term: "token-lifetime", detail: "No published access-token lifetime; the hub trusts each token response's expires_in (verified against github.com/openai/codex login flow, 2026-12-23)." },
    { term: "model-entitlements", detail: "The model list a given entitlement serves is published nowhere (it varies by account/plan); the endpoint record starts with an empty model list and the define flow names nothing unverified (verified absent across OpenAI's published docs, 2026-12-23)." },
  ],
  anthropic: [
    { term: "beta-contract", detail: "\"Sign in with Claude\" is a documented Beta service — endpoints, parameters, and behavior can change during the beta (verified against platform.claude.com, 2026-12-23)." },
    { term: "inference-token-usage", detail: "The published docs describe the access token as the sign-in identity token and do not document its use as a Claude API bearer credential; the hub still rides it as Bearer on /v1/messages, and an upstream refusal degrades the honest way, never silently (verified against platform.claude.com, 2026-12-23)." },
    { term: "redirect-registration", detail: "The owner's Sign-in-with-Claude app must carry this hub's loopback callback URL in its registered redirect URIs, or the exchange refuses plainly at the token endpoint (verified against platform.claude.com flow docs, 2026-12-23)." },
  ],
  xai: [
    { term: "oauth-flow", detail: "xAI publishes no local-application OAuth flow — API keys with Bearer auth only (verified against docs.x.ai, 2026-12-23). No sign-in flow can be shipped, and no xAI connection row ever leaves the flagged state." },
  ],
};

function defaultNow() {
  return new Date().toISOString();
}

/** The plain-language provider label (the schema key never renders). */
export function connectedProviderLabel(provider) {
  return provider === "openai" ? "OpenAI (Codex)" : provider === "anthropic" ? "Anthropic (Claude)" : provider === "xai" ? "xAI" : String(provider ?? "Unknown provider");
}

const base64url = (buffer) => Buffer.from(buffer).toString("base64url");

/** PKCE S256 verifier/challenge of record (RFC 7636; both providers verify S256 — verified 2026-12-23, mechanics above). */
const codeVerifier = () => base64url(randomBytes(32));
const codeChallengeS256 = (verifier) => base64url(createHash("sha256").update(verifier).digest());
const randomFlowToken = () => base64url(randomBytes(32));

/**
 * The loopback callback transport of record: the service never binds. The
 * seam carries the one listener (the hub's own transport layer, where every
 * socket path lives — the agent module imports no node:http/net; boundary
 * law PORCH-189). A hub wiring without the seam refuses plainly (fail
 * closed, never a silent stall), and the exchange is unit-testable through
 * complete({code, state}) without any listener.
 */
/**
 * @param {import("@porchlight/shared").CollectionLike} connections — the
 *   `connected_providers` collection of record.
 * @param {import("./audit.service.js").AgentAuditService} audit
 * @param {{
 *   endpoints?: import("@porchlight/shared").CollectionLike,
 *     The inference_endpoints store of record — the connection's endpoint
 *     row (providerClass "connected-oauth") lands here; profiles reference
 *     it, never carry it.
 *   secrets?: import("@porchlight/shared").CollectionLike,
 *     The credential store of record (inference_secrets) — token text lives
 *     ONLY here; the rows carry the refs.
 *   profiles?: import("@porchlight/shared").CollectionLike,
 *     The InferenceProfile store of record — the removal guardrail reads it
 *     for primary + fallbackEntries endpoint references (fail closed when
 *     unreachable, exactly like the profile removal guardrail).
 *   fetchImpl?: typeof fetch,
 *   listener?: (opts: { ports: number[], path: string, onCallback: (query: object) => void }) =>
 *     Promise<{ port: number, close: () => void }>,
 *     The loopback listener seam (tests inject a fake; the default binds
 *     127.0.0.1). The exchange itself is unit-testable through
 *     complete({code, state}) without any listener.
 * }} [seam]
 * @param {() => string} [now]
 */
export class ConnectedProvidersService {
  constructor(connections, audit, seam = {}, now = defaultNow) {
    if (!connections || typeof connections.findOne !== "function" || typeof connections.insertOne !== "function") {
      throw new TypeError("ConnectedProvidersService: the connected_providers collection of record is required");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("ConnectedProvidersService: audit service required — every connect/refresh/removal lands a row");
    }
    this.connections = connections;
    this.audit = audit;
    this.endpoints = seam.endpoints ?? null;
    this.secrets = seam.secrets ?? null;
    this.profiles = seam.profiles ?? null;
    this.fetchImpl = typeof seam.fetchImpl === "function" ? seam.fetchImpl : fetch;
    this.listener = typeof seam.listener === "function" ? seam.listener : null;
    this.now = now;
    // The pending sign-in flows of record (in-memory only: a hub restart
    // drops the browser-side flow honestly — the owner restarts the
    // connect write). Values never persist past the exchange and never
    // enter any store row.
    this.pendingFlows = new Map();
  }

  /**
   * The connect write of record. xai → a flagged row and NO flow (xAI
   * publishes no local-app OAuth; the hub never invents one). openai → the
   * Codex public client id and the localhost loopback flow. anthropic →
   * the owner-supplied "Sign in with Claude" client id (refused plainly
   * without it). One connected connection per provider: a live connected
   * row refuses the reconnect plainly; a flagged/revoked row is superseded
   * by the new flow.
   */
  async connect({ actorDid, isAdmin, provider, clientId = null } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "connected-provider-connect" });
    if (denied) return denied;
    if (!CONNECTED_PROVIDERS.includes(provider)) {
      return fail("E_VALIDATION", `The connected provider must be one of ${CONNECTED_PROVIDERS.join(", ")}.`);
    }
    const existing = await this.connections.findOne({ provider });
    if (provider === "xai") return this.#flagXai({ actorDid, existing });
    const mech = CONNECTED_PROVIDER_MECHANICS[provider];
    if (existing?.state === "connected") {
      return fail("E_CONNECTED_PROVIDER_EXISTS", `A ${connectedProviderLabel(provider)} connection is already connected — remove it before reconnecting.`);
    }
    let effectiveClientId = mech.clientId ?? null;
    if (provider === "anthropic") {
      if (typeof clientId !== "string" || clientId.trim().length === 0) {
        return fail("E_VALIDATION", "The Anthropic connection needs the client id of your registered “Sign in with Claude” application.");
      }
      effectiveClientId = clientId.trim();
    }
    // The loopback transport lives in the hub's own wiring (the agent module
    // imports no socket transport, boundary law PORCH-189): a wiring without
    // the seam refuses plainly — never a silent stall, never a fake URL.
    if (!this.listener) {
      await this.audit.record({
        type: "connected-provider-connect-refused",
        actorIdentityRef: actorDid,
        outcome: "denied",
        detail: { provider, reason: "the hub wiring carries no local callback transport" },
      });
      return fail("E_VALIDATION", "This hub build cannot finish the sign-in locally yet — no local callback transport is wired. The provider stays unconnected, nothing stored.");
    }
    const listener = await this.listener({
      ports: [...mech.redirectPorts],
      path: mech.callbackPath,
      onCallback: (query) => {
        void this.complete({ code: query?.code, error: query?.error, state: query?.state }).catch(() => {});
      },
    });
    const callbackAddress = `http://127.0.0.1:${listener.port}${mech.callbackPath}`;
    const state = randomFlowToken();
    this.pendingFlows.set(state, {
      provider,
      clientId: effectiveClientId,
      verifier: codeVerifier(),
      nonce: provider === "anthropic" ? randomFlowToken() : null,
      callbackAddress,
      listener,
      actorDid,
    });
    const authorizeUrl = new URL(mech.authorizeUrl);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", effectiveClientId);
    authorizeUrl.searchParams.set("redirect_uri", callbackAddress);
    authorizeUrl.searchParams.set("scope", mech.scope);
    authorizeUrl.searchParams.set("code_challenge", codeChallengeS256(this.pendingFlows.get(state).verifier));
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("state", state);
    if (this.pendingFlows.get(state).nonce) authorizeUrl.searchParams.set("nonce", this.pendingFlows.get(state).nonce);
    await this.audit.record({
      type: "connected-provider-connect-started",
      actorIdentityRef: actorDid,
      detail: { provider, clientId: effectiveClientId, callbackAddress },
      // No PKCE verifier, no state, no code: browser-side flow material
      // never lands an audit row ("PORCH-305, the December 2026 rework of record, Brian").
    });
    return { authorizeUrl: authorizeUrl.toString(), provider, callbackAddress };
  }

  /**
   * The exchange seam of record — the one code path the loopback callback
   * AND any test seam ride. Validates the flow, refuses declined/error
   * callbacks in plain language, exchanges the code for tokens, and lands
   * the connected row + endpoint record + secret rows (refs only). Never
   * persists code/verifier/token anywhere but `inference_secrets`.
   * Returns the honest completion summary or throws the plain refusal.
   */
  async complete({ code, error, state } = {}) {
    const flow = this.pendingFlows.get(state);
    if (!flow) {
      await this.audit.record({
        type: "connected-provider-connect-refused",
        actorIdentityRef: null,
        outcome: "denied",
        detail: { reason: "the browser callback named no pending sign-in flow" },
      });
      return fail("E_VALIDATION", "This sign-in callback does not match a flow the hub started — nothing was stored.");
    }
    this.pendingFlows.delete(state);
    try {
      return await this.#exchange(flow, { code, error });
    } finally {
      try {
        flow.listener?.close?.();
      } catch {
        // the listener seam already gone — the exchange result stands either way
      }
      this.pendingFlows.delete(state);
    }
  }

  async #exchange(flow, { code, error }) {
    const { provider, clientId } = flow;
    const mech = CONNECTED_PROVIDER_MECHANICS[provider];
    if (typeof error === "string" && error.length > 0) {
      await this.audit.record({
        type: "connected-provider-connect-refused",
        actorIdentityRef: flow.actorDid ?? null,
        outcome: "denied",
        detail: { provider, reason: "the sign-in was declined at the provider" },
      });
      return fail("E_VALIDATION", `The ${connectedProviderLabel(provider)} sign-in was declined — nothing was stored.`);
    }
    if (typeof code !== "string" || code.length === 0) {
      await this.audit.record({
        type: "connected-provider-connect-refused",
        actorIdentityRef: flow.actorDid ?? null,
        outcome: "denied",
        detail: { provider, reason: "the callback carried no authorization code" },
      });
      return fail("E_VALIDATION", `The ${connectedProviderLabel(provider)} sign-in callback carried no authorization code — nothing was stored.`);
    }
    const { status, doc } = await this.#tokenPost(mech, {
      grantType: "authorization_code",
      code,
      redirectUri: flow.callbackAddress,
      clientId,
      verifier: flow.verifier,
    });
    if (!doc || typeof doc.access_token !== "string" || doc.access_token.length === 0) {
      // The provider's error body never rides the refusal (never an echo of endpoint internals).
      await this.audit.record({
        type: "connected-provider-connect-refused",
        actorIdentityRef: flow.actorDid ?? null,
        outcome: "denied",
        detail: { provider, reason: "the token exchange was refused by the provider", httpStatus: status ?? null },
      });
      return fail("E_VALIDATION", `The ${connectedProviderLabel(provider)} sign-in exchange was refused (HTTP ${String(status ?? "unknown")}) — nothing was stored. Check the app registration and try again.`);
    }
    if (!this.secrets || typeof this.secrets.insertOne !== "function") {
      await this.audit.record({
        type: "connected-provider-connect-refused",
        actorIdentityRef: flow.actorDid ?? null,
        outcome: "denied",
        detail: { provider, reason: "no credential store mounted — the tokens could not be kept as secret references" },
      });
      return fail("E_VALIDATION", "The hub has no credential store mounted — the connected tokens cannot be kept as secret references, so nothing was stored (fail closed).");
    }
    // expires_in is the ONLY lifetime source (verified per provider in the
    // mechanics above; no lifetime is ever guessed).
    const expiresAt = Number.isFinite(doc.expires_in) && doc.expires_in > 0
      ? new Date(Date.parse(this.now()) + doc.expires_in * 1000).toISOString()
      : null;

    const existing = await this.connections.findOne({ provider });
    const rowId = existing?._id ?? `conn_${randomUUID()}`;
    const credentialRef = existing?.credentialRef ?? `secref_${randomUUID()}`;
    // Rotation law: the token text replaces IN PLACE for the same ref.
    const accessSecretRow = await this.secrets.findOne({ _id: credentialRef });
    if (accessSecretRow) {
      await this.secrets.updateOne({ _id: credentialRef }, { $set: { credential: doc.access_token } });
    } else {
      await this.secrets.insertOne({ _id: credentialRef, credential: doc.access_token, connectionId: rowId, kind: "access", createdAt: this.now() });
    }
    let refreshRef = null;
    if (typeof doc.refresh_token === "string" && doc.refresh_token.length > 0) {
      refreshRef = existing?.refreshRef ?? `secref_${randomUUID()}`;
      const refreshSecretRow = await this.secrets.findOne({ _id: refreshRef });
      if (refreshSecretRow) {
        await this.secrets.updateOne({ _id: refreshRef }, { $set: { credential: doc.refresh_token } });
      } else {
        await this.secrets.insertOne({ _id: refreshRef, credential: doc.refresh_token, connectionId: rowId, kind: "refresh", createdAt: this.now() });
      }
    }
    if (!this.endpoints || typeof this.endpoints.insertOne !== "function") {
      await this.audit.record({
        type: "connected-provider-connect-refused",
        actorIdentityRef: flow.actorDid ?? null,
        outcome: "denied",
        detail: { provider, reason: "no endpoint store mounted — the connection's endpoint record could not land" },
      });
      return fail("E_VALIDATION", "The hub has no endpoint store mounted — the connection cannot be completed (fail closed).");
    }
    const endpointId = existing?.endpointRef && (await this.endpoints.findOne({ _id: existing.endpointRef }))
      ? existing.endpointRef
      : `endpoint_${randomUUID()}`;
    if (!(await this.endpoints.findOne({ _id: endpointId }))) {
      // Token law: the endpoint row carries the service address and carries
      // NO credential text and NO token — the refs live on the connection row.
      await this.endpoints.insertOne({
        _id: endpointId,
        name: mech.endpointName,
        providerClass: "connected-oauth",
        serviceAddress: mech.serviceAddress ?? null,
        serviceIdentity: mech.endpointName,
        // Honest zero: no published entitlement list (see the
        // model-entitlements flag) — the define flow names nothing unverified.
        models: [],
        modelCapabilities: {},
        source: "connected-oauth",
        credentialRef: null,
        probe: { status: "alive", reason: null, at: this.now() },
        disclosedAt: this.now(),
        disclosedBy: flow.actorDid ?? null,
      });
    }
    const row = {
      _id: rowId,
      provider,
      state: "connected",
      reason: null,
      clientId,
      // References only — the token text lives ONLY in inference_secrets.
      credentialRef,
      refreshRef,
      expiresAt,
      endpointRef: endpointId,
      flags: CONNECTED_PROVIDER_FLAGS[provider],
      lastRefreshAt: null,
      createdAt: existing?.createdAt ?? this.now(),
      createdBy: existing?.createdBy ?? flow.actorDid ?? null,
      updatedAt: this.now(),
    };
    if (existing) {
      await this.connections.updateOne({ _id: rowId }, { $set: row });
    } else {
      await this.connections.insertOne(row);
    }
    await this.audit.record({
      type: "connected-provider-connect-completed",
      actorIdentityRef: flow.actorDid ?? null,
      detail: { provider, endpointId, credentialSet: true, refreshSet: refreshRef !== null, expiresAt },
      // Token text never lands an audit row ("PORCH-305, the December 2026 rework of record, Brian").
    });
    return { provider, state: "connected", endpointId };
  }

  /** The xAI write of record: a flagged row naming the unverified OAuth contract — NO flow, NO invented OAuth. */
  async #flagXai({ actorDid, existing }) {
    const reason = "xAI publishes no local-application OAuth flow — API keys only (docs.x.ai). No sign-in flow can be shipped for xAI; use an API-key endpoint instead.";
    const flags = CONNECTED_PROVIDER_FLAGS.xai;
    let row;
    if (existing) {
      await this.connections.updateOne({ _id: existing._id }, {
        $set: { state: "flagged", reason, flags, clientId: existing.clientId ?? null, updatedAt: this.now() },
      });
      row = await this.connections.findOne({ _id: existing._id });
    } else {
      row = {
        _id: `conn_${randomUUID()}`,
        provider: "xai",
        state: "flagged",
        reason,
        clientId: null,
        credentialRef: null,
        refreshRef: null,
        expiresAt: null,
        endpointRef: null,
        flags,
        lastRefreshAt: null,
        createdAt: this.now(),
        createdBy: actorDid ?? null,
        updatedAt: null,
      };
      await this.connections.insertOne(row);
    }
    await this.audit.record({
      type: "connected-provider-xai-flagged",
      actorIdentityRef: actorDid ?? null,
      detail: { provider: "xai", reason },
    });
    return row;
  }

  /**
   * The honest admin read: every connection row with its state, reason,
   * flags, endpoint name/models, and refresh bookkeeping. ZERO token
   * strings, zero refs, zero addresses — the refs and the endpoint record
   * never ride this projection (privacy law of record, TS 2).
   */
  async list({ actorDid, isAdmin } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "connected-provider-list" });
    if (denied) return denied;
    const rows = [];
    for (const row of await this.connections.find({})) {
      const endpoint = this.endpoints && row.endpointRef ? await this.endpoints.findOne({ _id: row.endpointRef }) : null;
      rows.push({
        provider: row.provider,
        state: row.state,
        reason: row.reason ?? null,
        flags: Array.isArray(row.flags) ? row.flags : [],
        clientId: row.clientId ?? null,
        endpointName: endpoint?.name ?? null,
        endpointModels: Array.isArray(endpoint?.models) ? endpoint.models : [],
        expiresAt: row.expiresAt ?? null,
        lastRefreshAt: row.lastRefreshAt ?? null,
        createdAt: row.createdAt ?? null,
        updatedAt: row.updatedAt ?? null,
      });
    }
    return { providers: rows };
  }

  /**
   * The guarded removal. While ANY profile's primary (providerClass
   * "connected-oauth" + endpointRef) or any fallbackEntries[].endpointRef
   * references the connection's endpoint record, the removal REFUSES
   * naming every referencing profile in plain language, fail closed,
   * audited. An unattached connection deletes clean: the connection row,
   * its endpoint record, and its secret rows all go — audited, never a
   * cascade beyond the connection's own three surfaces.
   */
  async remove({ actorDid, isAdmin, provider } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "connected-provider-remove" });
    if (denied) return denied;
    if (!CONNECTED_PROVIDERS.includes(provider)) {
      return fail("E_VALIDATION", `The connected provider must be one of ${CONNECTED_PROVIDERS.join(", ")}.`);
    }
    const row = await this.connections.findOne({ provider });
    if (!row) {
      return fail("E_CONNECTED_PROVIDER_NOT_FOUND", `No ${connectedProviderLabel(provider)} connection exists to remove.`);
    }
    if (row.endpointRef) {
      const labels = await this.#endpointReferences(row.endpointRef);
      if (labels.length > 0) {
        await this.audit.record({
          type: "connected-provider-remove",
          actorIdentityRef: actorDid ?? null,
          outcome: "denied",
          detail: { provider, endpointId: row.endpointRef, referencedBy: labels },
        });
        return fail(
          "E_CONNECTED_PROVIDER_REFERENCED",
          `The ${connectedProviderLabel(provider)} connection can't be removed yet — these profile settings still use its endpoint: ${labels.join("; ")}. Update those profiles first.`,
        );
      }
    }
    if (row.credentialRef) await this.secrets?.deleteOne({ _id: row.credentialRef });
    if (row.refreshRef) await this.secrets?.deleteOne({ _id: row.refreshRef });
    if (row.endpointRef && this.endpoints) await this.endpoints.deleteOne({ _id: row.endpointRef });
    await this.connections.deleteOne({ _id: row._id });
    await this.audit.record({
      type: "connected-provider-remove",
      actorIdentityRef: actorDid ?? null,
      detail: { provider, endpointId: row.endpointRef ?? null, secretsRemoved: Boolean(row.credentialRef || row.refreshRef) },
    });
    return { removed: true, provider, endpointId: row.endpointRef ?? null };
  }

  /** Every live profile reference to the endpoint, plain-language (fail closed when the profile store is unreachable). */
  async #endpointReferences(endpointId) {
    if (!this.profiles || typeof this.profiles.find !== "function") {
      return ["the hub's profile records (unreachable — nothing can be confirmed unattached)"];
    }
    const labels = [];
    for (const profile of await this.profiles.find({})) {
      const primary = profile.providerClass === "connected-oauth" && profile.endpointRef === endpointId;
      const backup = Array.isArray(profile.fallbackEntries) && profile.fallbackEntries.some((entry) => entry?.endpointRef === endpointId);
      if (primary && backup) labels.push(`the profile “${profile.name}” (its primary and its backup entries)`);
      else if (primary) labels.push(`the profile “${profile.name}” (its primary endpoint)`);
      else if (backup) labels.push(`the profile “${profile.name}” and its backup entries include it`);
    }
    return labels;
  }

  /**
   * The read-only provider/state view the transport routes on — zero
   * secrets, zero token material. Null when no connection backs the row.
   */
  async connectionForEndpoint(endpointRow) {
    if (!endpointRow || typeof endpointRow._id !== "string") return null;
    const row = await this.connections.findOne({ endpointRef: endpointRow._id });
    if (!row) return null;
    return { provider: row.provider, state: row.state, reason: row.reason ?? null, endpointId: row._id };
  }

  /**
   * The transport's token seam: resolves + refreshes the connection's
   * access token for the endpoint row and returns the token TEXT — it rides
   * the Authorization header and nothing else (never logged, never stored
   * anywhere but inference_secrets). Refresh runs only when expiresAt has
   * passed; an upstream revocation flips the row "revoked" and refuses in
   * plain language (never silent).
   */
  async accessTokenFor(endpointRow) {
    if (!endpointRow || typeof endpointRow._id !== "string") {
      throw typed("E_PROVIDER_UNCONFIGURED", "This endpoint has no connected provider record behind it — the hub admin needs to reconnect the provider.");
    }
    const row = await this.connections.findOne({ endpointRef: endpointRow._id });
    if (!row) {
      throw typed("E_PROVIDER_UNCONFIGURED", "This endpoint has no connected provider record behind it — the hub admin needs to reconnect the provider.");
    }
    if (row.state === "flagged" && row.reason) {
      throw typed("E_PROVIDER_UNCONFIGURED", `This provider's connection is flagged and cannot answer: ${row.reason}`);
    }
    if (row.state === "connected" && row.expiresAt && Date.parse(row.expiresAt) <= Date.parse(this.now())) {
      await this.#refresh(row);
    }
    const fresh = await this.connections.findOne({ _id: row._id });
    if (fresh?.state === "revoked" && fresh.reason) {
      throw typed("E_PROVIDER_UNCONFIGURED", `The ${connectedProviderLabel(row.provider)} connection was revoked: ${fresh.reason}`);
    }
    if (fresh?.state !== "connected") {
      throw typed("E_PROVIDER_UNCONFIGURED", `The ${connectedProviderLabel(row.provider)} connection is not in a connected state — the hub admin needs to reconnect the provider.`);
    }
    if (!this.secrets || typeof this.secrets.findOne !== "function" || !fresh.credentialRef) {
      throw typed("E_PROVIDER_UNCONFIGURED", "The connected provider has a stored credential the hub cannot resolve — the hub admin needs to reconnect the provider.");
    }
    const secretRow = await this.secrets.findOne({ _id: fresh.credentialRef });
    if (!secretRow || typeof secretRow.credential !== "string" || secretRow.credential.length === 0) {
      throw typed("E_PROVIDER_UNCONFIGURED", "The connected provider has a stored credential the hub cannot resolve — the hub admin needs to reconnect the provider.");
    }
    return secretRow.credential;
  }

  /** The refresh grant of record: provider-shaped request, in-place token rotation, audited bookkeeping — and the honest revocation flip. */
  async #refresh(row) {
    const mech = CONNECTED_PROVIDER_MECHANICS[row.provider];
    if (!mech) {
      throw typed("E_PROVIDER_UNCONFIGURED", `The connected provider (${String(row.provider)}) has no published OAuth mechanics of record — the transport refuses.`);
    }
    const refreshSecretRow = row.refreshRef && this.secrets ? await this.secrets.findOne({ _id: row.refreshRef }) : null;
    if (!refreshSecretRow || typeof refreshSecretRow.credential !== "string" || refreshSecretRow.credential.length === 0) {
      throw typed("E_PROVIDER_UNCONFIGURED", `The ${connectedProviderLabel(row.provider)} access token has expired and no refresh token is stored — the hub admin needs to reconnect the provider.`);
    }
    const { status, doc } = await this.#tokenPost(mech, {
      grantType: "refresh_token",
      refreshToken: refreshSecretRow.credential,
      clientId: row.clientId,
    });
    if (!doc || typeof doc.access_token !== "string" || doc.access_token.length === 0) {
      if (status === 401 || status === 403 || doc?.error === "invalid_grant") {
        // Upstream revocation of record: the row flips, the hub names why,
        // the audit row lands, and the refusal goes out plain — never silent.
        const reason = "The provider no longer accepts this connection's tokens. Reconnect the provider to continue using it.";
        await this.connections.updateOne({ _id: row._id }, { $set: { state: "revoked", reason, updatedAt: this.now() } });
        await this.audit.record({
          type: "connected-provider-revoked",
          actorIdentityRef: null,
          outcome: "denied",
          detail: { provider: row.provider, reason, httpStatus: status ?? null },
        });
        throw typed("E_PROVIDER_UNCONFIGURED", `The ${connectedProviderLabel(row.provider)} connection was revoked by the provider — ${reason.toLowerCase()}`);
      }
      await this.audit.record({
        type: "connected-provider-refresh",
        actorIdentityRef: null,
        outcome: "denied",
        detail: { provider: row.provider, reason: "the refresh grant was refused by the provider", httpStatus: status ?? null },
      });
      throw typed("E_PROVIDER_UNCONFIGURED", `The ${connectedProviderLabel(row.provider)} refresh was refused (HTTP ${String(status ?? "unknown")}) — the hub admin needs to reconnect the provider.`);
    }
    // Rotation replaces the text IN PLACE for the same refs — never new rows.
    if (row.credentialRef) {
      await this.secrets.updateOne({ _id: row.credentialRef }, { $set: { credential: doc.access_token } });
    }
    if (typeof doc.refresh_token === "string" && doc.refresh_token.length > 0 && row.refreshRef) {
      await this.secrets.updateOne({ _id: row.refreshRef }, { $set: { credential: doc.refresh_token } });
    }
    const expiresAt = Number.isFinite(doc.expires_in) && doc.expires_in > 0
      ? new Date(Date.parse(this.now()) + doc.expires_in * 1000).toISOString()
      : row.expiresAt;
    await this.connections.updateOne({ _id: row._id }, { $set: { expiresAt, lastRefreshAt: this.now(), updatedAt: this.now() } });
    await this.audit.record({
      type: "connected-provider-refresh",
      actorIdentityRef: null,
      detail: { provider: row.provider, expiresAt },
      // Token text never lands an audit row ("PORCH-305, the December 2026 rework of record, Brian").
    });
  }

  /** The provider-shaped token POST of record (form for OpenAI/Codex; JSON for Claude). Returns {status, doc} — never throws before status inspection. */
  async #tokenPost(mech, { grantType, code = null, redirectUri = null, clientId, verifier = null, refreshToken = null }) {
    if (mech.tokenBody === "form") {
      // Verified form-encoded shape: github.com/openai/codex codex-rs/login/src, 2026-12-23.
      const body = new URLSearchParams({ grant_type: grantType, client_id: clientId ?? "" });
      if (code !== null) body.set("code", code);
      if (redirectUri !== null) body.set("redirect_uri", redirectUri);
      if (verifier !== null) body.set("code_verifier", verifier);
      if (refreshToken !== null) body.set("refresh_token", refreshToken);
      const response = await this.fetchImpl(mech.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      const text = await response.text().catch(() => "");
      let doc = null;
      try { doc = JSON.parse(text); } catch { doc = null; }
      return { status: response.status, doc };
    }
    // Verified JSON shape: platform.claude.com sign-in-with-claude setup docs, 2026-12-23.
    const body = { grant_type: grantType, client_id: clientId ?? "" };
    if (code !== null) body.code = code;
    if (redirectUri !== null) body.redirect_uri = redirectUri;
    if (verifier !== null) body.code_verifier = verifier;
    if (refreshToken !== null) body.refresh_token = refreshToken;
    const response = await this.fetchImpl(mech.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await response.text().catch(() => "");
    let doc = null;
    try { doc = JSON.parse(text); } catch { doc = null; }
    return { status: response.status, doc };
  }
}
