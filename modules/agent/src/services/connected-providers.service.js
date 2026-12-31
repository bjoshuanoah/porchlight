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
 * keys only; verified against docs.x.ai, 2026-12-23). No flow ships and no
 * flagged row is ever minted by the connect write — the option is hidden
 * outright (PORCH-311, below). A pre-existing xai flagged row keeps its
 * honest rendering, its guarded removal, and never-silent degradation.
 *
 * PORCH-311, the December 2026 build correction of record (Brian): (1) the
 * connect flow resolves its redirect origin from the HUB'S OWN origin
 * configuration (the front-tunnel/public address the hub serves from) where
 * one exists and the provider's verified contract accepts a hosted origin;
 * the loopback listener's own bound shape is the local fallback (and the
 * contract-capped shape — OpenAI's published contract caps redirect_uri at
 * 127.0.0.1, cited in the mechanics below); no hardcoded localhost rides
 * the mint anywhere. (2) The Anthropic and xAI connect options render
 * nowhere and start no flow ("hide those options for now" — a hidden
 * option is nothing rendered, never a broken affordance); existing stored
 * connections keep their guarded removal and never-silent degradation.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fail, typed } from "./errors.js";
import { requireAdmin } from "./profiles.service.js";

/** The hub's own version of record for the listing call's client_version query — the hub identifies itself as itself, never as a codex-cli mimic. */
const MODULE_VERSION = createRequire(import.meta.url)("../../package.json").version;

/**
 * The listing body parse of record per provider shape (PORCH-326):
 *  - "codex": the Codex backend catalog, { models: [{ slug, … }] } — only the
 *    catalog's own listable rows (visibility absent or "list") are picker
 *    candidates; anything else the catalog marks is not offered.
 *  - "openai": the standard { data: [{ id }] } shape.
 * Unparsable or empty listings return [] — the caller renders the named
 * degradation, never a guessed list.
 */
function listedModels(doc, shape) {
  if (!doc || typeof doc !== "object") return [];
  const rows = shape === "codex" ? (Array.isArray(doc.models) ? doc.models : []) : (Array.isArray(doc.data) ? doc.data : []);
  return [...new Set(rows.map((row) => {
    if (!row || typeof row !== "object") return null;
    const id = shape === "codex" ? row.slug : row.id;
    if (typeof id !== "string" || id.trim().length === 0) return null;
    if (shape === "codex" && typeof row.visibility === "string" && row.visibility.length > 0 && row.visibility !== "list") return null;
    return id.trim();
  }).filter(Boolean))];
}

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
    /** PORCH-311 doc verification of record (ac-2): OpenAI's published
     * Sign-in-with-ChatGPT / Codex local-systems contract caps redirect_uri
     * at an HTTP loopback callback on 127.0.0.1 — "Keep the scheme, host,
     * and path unchanged ... Do not substitute with localhost" (verified
     * against developers.openai.com/siwc/token-sharing-open-source/sign-in,
     * 2026-12-23). A hosted origin is NOT accepted for this flow class: the
     * flow of record stays the listener's loopback shape even when the hub
     * serves a public origin, and the connect surface names that constraint
     * in plain language (never a flow only the hub machine can complete
     * unwarned, never invented terms). */
    hostedRedirect: false,
    redirectConstraint:
      "OpenAI's published sign-in contract requires the callback to land on the hub machine (a 127.0.0.1 loopback address). Finish the OpenAI sign-in in a browser on the computer running the hub — a sign-in started from another device can't complete for this provider.",
    /** PORCH-326 doc verification of record (Brian, Dec 31, 2026: "I KNOW that open AI lists available models"): the model catalog call the Codex client itself rides — GET {serviceAddress}/models with the Bearer access token; the body is the Codex catalog shape ({ models: [{ slug, … }] }), NOT the OpenAI-API /v1/models shape. Cited against github.com/openai/codex codex-rs/model-provider/src/models_endpoint.rs and codex-api/src/endpoint/models.rs, 2026-12-31. NOT a versioned public API contract — the same flagged posture the serviceAddress carries (the backend-contract flag). */
    modelsListPath: "/models",
    /** The Codex catalog row shape (slug-keyed); the picker-eligible entries are the catalog's own listable ones. Verified against codex-api/src/endpoint/models.rs (ModelsResponse), 2026-12-31. */
    modelsListShape: "codex",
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
    /** PORCH-326: the provider's own models listing the published API documents — GET /v1/models with the Bearer access token, rows { data: [{ id }] } (verified against platform.claude.com API docs, 2026-12-31). Mechanism of record for a later re-opening ruling; no flow starts while hidden. */
    modelsListPath: "/v1/models",
    modelsListShape: "openai",
    /** PORCH-311: the Anthropic connect option is HIDDEN (Brian, December
     * 2026: "let's hide those options for now") — no Anthropic flow starts
     * while hidden. This contract entry records the mechanism decision for a
     * later ruling: the published redirect-URI rules
     * (platform.claude.com OAuth-apps docs, verified 2026-12-23) accept
     * exactly-registered URIs, so the owner's registered app CAN carry the
     * hub's hosted callback origin (a new non-local URI starts a review of
     * the live app) — hostedRedirect stays true where the flow ever
     * reopens. */
    hostedRedirect: true,
  },
};

/** The Big-3 provider keys of record (models.js connectedProvider.provider). */
export const CONNECTED_PROVIDERS = ["openai", "anthropic", "xai"];

/** PORCH-311, the hiding law of record ("hide those options for now",
 * Brian, December 2026): the providers whose connect option renders NOWHERE
 * and starts NO flow. A connect write for a hidden provider refuses audited
 * with plain family language; a pre-existing stored row keeps its honest
 * rendering, its guarded removal, and never-silent degradation. */
export const CONNECTED_PROVIDER_HIDDEN = new Set(["anthropic", "xai"]);

/** The connect options of record: the provider keys whose connect affordance exists on this hub. */
export const CONNECTED_PROVIDER_OPTIONS = CONNECTED_PROVIDERS.filter((provider) => !CONNECTED_PROVIDER_HIDDEN.has(provider));

/** The provider-flag contract terms of record (ac-4). Every unverifiable term lives here, never on the wire silently. */
export const CONNECTED_PROVIDER_FLAGS = {
  openai: [
    { term: "scope-set", detail: "The hub requests the login scopes only; the Codex client also requests api.connectors.read/api.connectors.invoke (verified against github.com/openai/codex codex-rs/login/src, 2026-12-23)." },
    { term: "backend-contract", detail: "The ChatGPT-backend Responses route follows the Codex client's own calls, not a versioned public API contract — OpenAI names Codex app-server the supported path (verified against github.com/openai/codex and developers.openai.com, 2026-12-23)." },
    { term: "token-lifetime", detail: "No published access-token lifetime; the hub trusts each token response's expires_in (verified against github.com/openai/codex login flow, 2026-12-23)." },
    { term: "model-entitlements", detail: "The model catalog a given entitlement serves rides the provider's own listing call (the Codex backend model catalog — not a versioned public contract), not a published entitlement list; the hub pulls it automatically on connect and on an explicit re-run fills the endpoint's model list, and an unreachable listing renders the named state — nothing assumed (verified against github.com/openai/codex codex-rs/model-provider/src/models_endpoint.rs and codex-api/src/endpoint/models.rs, 2026-12-31)." },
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

/**
 * PORCH-328: the connection row's plain-language clause of record, per flag
 * term class. PRESENTATION ONLY — the flags of record above stay the
 * machine source exactly as shipped (the full verification content:
 * scope identifiers, doc citations, verification URLs, code paths). Each
 * clause is ONE plain sentence: what the hub verified beside the practical
 * consequence for the owner. The surface renders these clauses by default
 * and the raw flag fields only behind its details affordance; no clause
 * ever invents a claim the stored record does not carry.
 */
export const CONNECTED_PROVIDER_FLAG_PLAIN = {
  "scope-set": "The hub signs in asking for the standard sign-in details only — fewer permissions than the provider's own app requests.",
  "backend-contract": "The hub verified how this connection talks with the provider, but the provider hasn't published it as a permanent public contract — if the provider changes how it works, the connection may need an update.",
  "token-lifetime": "The provider doesn't publish how long a sign-in lasts, so the hub follows the provider's own expiry signal — a connection that runs out shows up here as ended, never failing quietly.",
  "beta-contract": "The provider publishes this sign-in as a beta — how it works can change.",
  "inference-token-usage": "The provider documents this sign-in token as your sign-in identity, not as an API credential — the hub uses it for the API anyway, and a refusal from the provider shows up here instead of failing quietly.",
  "redirect-registration": "The sign-in only completes when the provider app you registered carries this hub's sign-in web address — otherwise the sign-in refuses with the reason shown.",
  "oauth-flow": "The provider offers API keys only — it publishes no app sign-in — so this connection can't sign in and sits flagged.",
};

/**
 * The clause for one flag of a rendered row. The model-entitlements clause
 * composes from the row's own fields (the endpoint's model list): the
 * empty-list consequence names the fill-from-the-define-flow posture, and
 * a served list names exactly that. An unrecorded term still renders —
 * never silent — with the neutral review clause, never an invented
 * consequence.
 */
export function flagPlainClause(row, flag) {
  if (!flag || typeof flag.term !== "string") return null;
  if (flag.term === "model-entitlements") {
    const models = Array.isArray(row?.endpointModels) ? row.endpointModels : (Array.isArray(row?.models) ? row.models : []);
    return models.length === 0
      ? "The connection starts with an empty model list — the provider doesn't publish which models your plan includes, so the list fills from what the connection actually serves when you set up a profile."
      : "The model list rides what the connection actually serves — the provider doesn't publish a fixed list, so it changes with what the connection answers.";
  }
  return CONNECTED_PROVIDER_FLAG_PLAIN[flag.term] ?? "The hub flagged this term for review — open the details to read exactly what the hub checked.";
}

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
 *     Promise<{ port: number, origin: string, close: () => void }>,
 *     The loopback listener seam (tests inject a fake; the default binds
 *     127.0.0.1 and names its own bound origin — the loopback shape of
 *     record resolves from the transport, never a hardcoded literal in this
 *     service). The exchange itself is unit-testable through
 *     complete({code, state}) without any listener.
 *   publicOrigin?: () => string | null,
 *     The hub's own SERVED origin of record (the front-tunnel/public
 *     address), re-read fresh per call — PORCH-311's redirect resolution
 *     reads it where the provider's contract accepts a hosted origin.
 *   mechanics?: typeof CONNECTED_PROVIDER_MECHANICS,
 *     The contract table of record; the hub wiring injects nothing (the
 *     verified constants apply). A seam may supply a table for a
 *     contract change of record — every entry stays doc-cited.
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
    this.publicOrigin = typeof seam.publicOrigin === "function" ? seam.publicOrigin : null;
    // PORCH-329: the connect completion's event seam — the hub's existing
    // event channel (the roster channel registry's fan-out). The service
    // emits ONE member-safe `connected-provider.completed` envelope after a
    // successful exchange; absent → the surface learns through the
    // re-check affordance exactly as before (no guessed emission).
    this.emit = typeof seam.emit === "function" ? seam.emit : null;
    this.mechanics = seam.mechanics ?? CONNECTED_PROVIDER_MECHANICS;
    this.now = now;
    // The pending sign-in flows of record (in-memory only: a hub restart
    // drops the browser-side flow honestly — the owner restarts the
    // connect write). Values never persist past the exchange and never
    // enter any store row.
    this.pendingFlows = new Map();
  }

  /**
   * The connect write of record. The connect OPTIONS of record are the
   * non-hidden providers (PORCH-311: Anthropic and xAI render nowhere and
   * start no flow — a write for either refuses audited). openai → the Codex
   * public client id and the loopback flow (its published contract caps
   * redirect_uri at 127.0.0.1 — the doc-verified redirectConstraint rides
   * the result and renders on the connect surface). One connected
   * connection per provider: a live connected row refuses the reconnect
   * plainly; a flagged/revoked row is superseded by the new flow.
   * Redirect resolution of record (PORCH-311): where the hub serves a
   * public origin AND the provider's verified contract accepts a hosted
   * origin, redirect_uri mints from the hub's own origin configuration; the
   * loopback listener's own bound shape is the local fallback — no
   * hardcoded localhost anywhere in the flow, and the callback validation
   * rides the resolved origin (complete's origin check on hosted flows).
   */
  async connect({ actorDid, isAdmin, provider, clientId = null } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "connected-provider-connect" });
    if (denied) return denied;
    if (!CONNECTED_PROVIDERS.includes(provider)) {
      return fail("E_VALIDATION", `The connected provider must be one of ${CONNECTED_PROVIDERS.join(", ")}.`);
    }
    if (CONNECTED_PROVIDER_HIDDEN.has(provider)) {
      await this.audit.record({
        type: "connected-provider-connect-refused",
        actorIdentityRef: actorDid,
        outcome: "denied",
        detail: { provider, reason: "the provider's connect option is not offered on this hub (hidden per ruling of record)" },
      });
      return fail("E_VALIDATION", `${connectedProviderLabel(provider)} connect isn't offered on this hub.`);
    }
    const existing = await this.connections.findOne({ provider });
    if (existing?.state === "connected") {
      return fail("E_CONNECTED_PROVIDER_EXISTS", `A ${connectedProviderLabel(provider)} connection is already connected — remove it before reconnecting.`);
    }
    const mech = this.mechanics[provider] ?? CONNECTED_PROVIDER_MECHANICS[provider];
    let effectiveClientId = mech.clientId ?? null;
    if (mech.clientId === null && provider !== "xai") {
      if (typeof clientId !== "string" || clientId.trim().length === 0) {
        return fail("E_VALIDATION", "The connection needs the client id of your registered provider application.");
      }
      effectiveClientId = clientId.trim();
    }
    // The served public origin of record, re-read fresh per call — the hub
    // config file stays the single source of truth (never a stale copy).
    const servedOrigin = this.publicOrigin ? (this.publicOrigin() ?? null) : null;
    const hosted = Boolean(servedOrigin) && mech.hostedRedirect !== false;
    let redirectOrigin = null;
    let callbackAddress = null;
    let listener = null;
    if (hosted) {
      // PORCH-311 hosted-origin mint: the hub's own served origin carries
      // the callback — the flow completes through that origin from any
      // browser; the callback (the hub's own route) validates the presented
      // origin against the minted one (complete()).
      redirectOrigin = servedOrigin.replace(/\/$/, "");
      callbackAddress = `${redirectOrigin}${mech.hostedCallbackPath ?? mech.callbackPath}`;
    } else {
      // The local shape: the callback transport lives in the hub's own
      // wiring (the agent module imports no socket transport, boundary law
      // PORCH-189) and names its OWN bound origin — a wiring without the
      // seam fails closed, and a loopback literal never rides this mint.
      if (!this.listener) {
        await this.audit.record({
          type: "connected-provider-connect-refused",
          actorIdentityRef: actorDid,
          outcome: "denied",
          detail: { provider, reason: "the hub wiring carries no local callback transport" },
        });
        return fail("E_VALIDATION", "This hub build cannot finish the sign-in locally yet — no local callback transport is wired. The provider stays unconnected, nothing stored.");
      }
      listener = await this.listener({
        ports: [...mech.redirectPorts],
        path: mech.callbackPath,
        onCallback: (query) => {
          // The verdict of record rides back to the transport: the listener
          // awaits it and renders the branded terminal with the actual
          // outcome (PORCH-325 — the loopback page never declares a success
          // the exchange refused). The typed E_VALIDATION refusal's own
          // family language rides as the detail line; anything else renders
          // the generic refusal copy, never internals.
          return this.complete({ code: query?.code, error: query?.error, state: query?.state })
            .then((outcome) => ({
              connected: Boolean(outcome && typeof outcome === "object" && "provider" in outcome),
              label: outcome?.provider ? connectedProviderLabel(outcome.provider) : null,
            }))
            .catch((error) => ({
              connected: false,
              detail: error?.code === "E_VALIDATION" && typeof error.message === "string" && error.message.trim().length > 0 ? error.message : null,
            }));
        },
      });
      if (typeof listener?.origin !== "string" || listener.origin.length === 0) {
        try {
          listener?.close?.();
        } catch {
          // nothing bound — nothing to close
        }
        await this.audit.record({
          type: "connected-provider-connect-refused",
          actorIdentityRef: actorDid,
          outcome: "denied",
          detail: { provider, reason: "the local callback transport carried no origin to mint the redirect from" },
        });
        return fail("E_VALIDATION", "This hub build could not resolve its local callback address — the provider stays unconnected, nothing stored.");
      }
      redirectOrigin = listener.origin;
      callbackAddress = `${listener.origin}${mech.callbackPath}`;
    }
    const state = randomFlowToken();
    this.pendingFlows.set(state, {
      provider,
      clientId: effectiveClientId,
      verifier: codeVerifier(),
      nonce: provider === "anthropic" ? randomFlowToken() : null,
      callbackAddress,
      // The resolved origin of record — hosted flows validate every
      // callback against exactly it ("callback validation rides the
      // resolved origin", PORCH-311).
      redirectOrigin,
      // "hosted" completes through the hub's own route (the origin check);
      // "loopback" completes through the loopback listener's exact path.
      shape: hosted ? "hosted" : "loopback",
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
    return { authorizeUrl: authorizeUrl.toString(), provider, callbackAddress, redirectConstraint: mech.redirectConstraint ?? null };
  }

  /**
   * The exchange seam of record — the one code path the loopback callback
   * AND any test seam ride. Validates the flow, refuses declined/error
   * callbacks in plain language, exchanges the code for tokens, and lands
   * the connected row + endpoint record + secret rows (refs only). Never
   * persists code/verifier/token anywhere but `inference_secrets`.
   * Returns the honest completion summary or throws the plain refusal.
   */
  async complete({ code, error, state, origin = null } = {}) {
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
      // PORCH-311: the callback validation rides the RESOLVED ORIGIN — a
      // hosted flow validates every callback against the exact origin the
      // authorize request minted; loopback flows validate through the
      // listener's exact-path serving (the state token rides both).
      if (flow.shape === "hosted") {
        const presented = typeof origin === "string" && origin.length > 0 ? origin.replace(/\/$/, "") : null;
        if (!presented || presented !== flow.redirectOrigin) {
          await this.audit.record({
            type: "connected-provider-connect-refused",
            actorIdentityRef: flow.actorDid ?? null,
            outcome: "denied",
            detail: { provider: flow.provider, reason: "the callback arrived from an origin other than the one the sign-in minted" },
          });
          return fail("E_VALIDATION", "This sign-in callback arrived from a different address than the sign-in started from — nothing was stored.");
        }
      }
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
        // PORCH-326: the model list itself lands in the discovery pass that
        // follows (the provider's own listing call over the ONE credential
        // seam) — a listing that doesn't answer leaves the honest empty
        // list beside the named "unreachable" stamp; nothing assumed here.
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
    // PORCH-326: the connect completion discovers the provider's served
    // models in the same pass — the exchange carries the token of record,
    // so the discovery rides THE SAME credential handling (accessTokenFor)
    // and nothing token-shaped ever touches the endpoint row. A listing
    // that comes back fills the endpoint's model ids (stored ids unioned
    // in — never dropped); a listing that doesn't stamps the named
    // "unreachable" state and touches nothing else (the fresh row keeps
    // its honest empty list; the plain-language reason renders on the
    // endpoint — never silent).
    const endpointRow = await this.endpoints.findOne({ _id: endpointId });
    if (endpointRow) {
      const outcome = await this.#discoverModels({ provider, endpoint: endpointRow });
      await this.#applyListing({ actorDid: flow.actorDid ?? null, provider, endpoint: endpointRow, outcome });
    }
    await this.audit.record({
      type: "connected-provider-connect-completed",
      actorIdentityRef: flow.actorDid ?? null,
      detail: { provider, endpointId, credentialSet: true, refreshSet: refreshRef !== null, expiresAt },
      // Token text never lands an audit row ("PORCH-305, the December 2026 rework of record, Brian").
    });
    // PORCH-329: the completion event of record — ONE member-safe envelope
    // on the hub's EXISTING event channel (the roster channel registry's
    // fan-out), composed from the row the surface renders: the connection,
    // the provider, and the row fields (state, endpoint name, the model
    // candidacy the surface re-reads). Never a token, never a secret, never
    // a ref, never the credential-bearing fields — a member session rides
    // the same channel family, so the payload stays member-safe by
    // construction. The emission carries the completion's truth to every
    // CONNECTED CLIENT at once (the exchange's browser tab is never the
    // state's only observer); the local loopback exchange tab lands its own
    // branded terminal through the onCallback verdict (PORCH-325). A
    // failed exchange publishes nothing (the refusal rows speak); an emit
    // seam that throws never starves the landed connection (the row and
    // the endpoint of record both stand — the surface re-reads live).
    if (this.emit) {
      try {
        const surfaceEndpoint = await this.endpoints?.findOne?.({ _id: endpointId }) ?? null;
        this.emit({
          type: "connected-provider.completed",
          at: this.now(),
          provider,
          state: "connected",
          endpointName: surfaceEndpoint?.name ?? null,
          endpointModels: Array.isArray(surfaceEndpoint?.models) ? [...surfaceEndpoint.models] : [],
          expiresAt,
        });
      } catch {
        // transport-local delivery; the landed connection stands (never
        // silent: the next re-check read still resolves the true state)
      }
    }
    return { provider, state: "connected", endpointId };
  }

  /**
   * The honest admin read: every connection row with its state, reason,
   * flags, endpoint name/models, and refresh bookkeeping, PLUS the connect
   * options of record (PORCH-311: only the non-hidden providers — the
   * rendered surface invents nothing, the sweep passes because the hub
   * itself carries the option set) and each option's plain-language
   * redirect constraint. ZERO token strings, zero refs, zero addresses —
   * the refs and the endpoint record never ride this projection (privacy
   * law of record, TS 2).
   */
  async list({ actorDid, isAdmin } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "connected-provider-list" });
    if (denied) return denied;
    const rows = [];
    for (const row of await this.connections.find({})) {
      const endpoint = this.endpoints && row.endpointRef ? await this.endpoints.findOne({ _id: row.endpointRef }) : null;
      // PORCH-328: the row carries BOTH surfaces of a flag — the plain
      // clause the row speaks by default (composed from this row's own
      // fields; the machine record above is untouched) and the raw flags
      // verbatim, which the client renders only behind its details
      // affordance.
      const flags = Array.isArray(row.flags) ? row.flags : [];
      const endpointModels = Array.isArray(endpoint?.models) ? endpoint.models : [];
      rows.push({
        provider: row.provider,
        state: row.state,
        reason: row.reason ?? null,
        flags,
        flagClauses: flags.map((flag) => ({ term: flag?.term ?? null, plain: flagPlainClause({ endpointModels }, flag) })),
        clientId: row.clientId ?? null,
        endpointName: endpoint?.name ?? null,
        endpointModels,
        expiresAt: row.expiresAt ?? null,
        lastRefreshAt: row.lastRefreshAt ?? null,
        createdAt: row.createdAt ?? null,
        updatedAt: row.updatedAt ?? null,
      });
    }
    const constraints = {};
    for (const provider of CONNECTED_PROVIDER_OPTIONS) {
      constraints[provider] = this.mechanics[provider]?.redirectConstraint ?? null;
    }
    return { providers: rows, options: [...CONNECTED_PROVIDER_OPTIONS], constraints };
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
   * PORCH-326 (Brian, Dec 31, 2026: "it doesn't list the models. let's fix
   * that… I KNOW that open AI lists available models"): the connected
   * provider's model discovery of record. ONE read, the provider's OWN
   * listing call (the mechanics' doc-cited modelsListPath/shape), riding the
   * ONE credential seam (accessTokenFor — the token resolves through the
   * hub's secrets handling, rides the Authorization header and nothing else,
   * never stored or rendered on the endpoint record). Never throws: the
   * outcome is a named state — "listed" with the provider's own model ids,
   * or "unreachable" with the plain-language reason of record. A stored
   * model list is never touched by a read that didn't come back.
   */
  async #discoverModels({ provider, endpoint }) {
    const at = this.now();
    const mech = this.mechanics?.[provider] ?? null;
    if (!mech || typeof mech.modelsListPath !== "string" || mech.modelsListPath.length === 0) {
      return { state: "unreachable", reason: `${connectedProviderLabel(provider)} publishes no model listing this hub runs — the endpoint keeps its stored model list`, at };
    }
    const address = typeof endpoint?.serviceAddress === "string" && endpoint.serviceAddress.length > 0 ? endpoint.serviceAddress.replace(/\/$/, "") : null;
    if (!address) {
      return { state: "unreachable", reason: `${connectedProviderLabel(provider)} has no service address of record to list models from — the endpoint keeps its stored model list`, at };
    }
    let token;
    try {
      // The ONE credential seam: the connection's expiry refresh and honest
      // revocation flip all ride here exactly as inference itself does.
      token = await this.accessTokenFor({ _id: endpoint._id ?? null });
    } catch (error) {
      return { state: "unreachable", reason: error?.message ?? `${connectedProviderLabel(provider)} model listing could not resolve its connection's credential`, at };
    }
    try {
      const url = `${address}${mech.modelsListPath}?client_version=${encodeURIComponent(MODULE_VERSION)}`;
      const response = await this.fetchImpl(url, { headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) {
        // The provider's response body never rides the reason (never an echo of endpoint internals).
        const reason = (response.status === 401 || response.status === 403)
          ? `${connectedProviderLabel(provider)} refused the model listing call (HTTP ${String(response.status)}) — the connection's token was rejected; reconnect the provider to continue`
          : `${connectedProviderLabel(provider)} did not answer the model listing call (HTTP ${String(response.status)}) — the endpoint keeps its stored model list`;
        return { state: "unreachable", reason, at: this.now() };
      }
      const doc = await response.json().catch(() => null);
      const models = listedModels(doc, mech.modelsListShape);
      if (models.length === 0) {
        const reason = `${connectedProviderLabel(provider)} answered the model listing call without any models this hub can serve — the endpoint keeps its stored model list`;
        return { state: "unreachable", reason, at: this.now() };
      }
      return { state: "listed", models, at: this.now() };
    } catch {
      return { state: "unreachable", reason: `${connectedProviderLabel(provider)} model listing could not be reached — the endpoint keeps its stored model list; run discovery again`, at: this.now() };
    }
  }

  /**
   * PORCH-326: the listing outcome's write of record. A listed outcome fills
   * the endpoint row's models — the provider's own ids first, every
   * previously stored id kept (the union: manual ids never drop) — and
   * stamps the row's modelDiscovery state. An unreachable outcome stamps the
   * named degradation and TOUCHES NOTHING ELSE: the stored ids stay exactly
   * as they were (never dropped silently), and the plain-language reason
   * renders on the endpoint row (never silent). Both outcomes audit, and
   * every stamp carries zero credential or token material.
   */
  async #applyListing({ actorDid, provider, endpoint, outcome }) {
    if (!this.endpoints || typeof this.endpoints.updateOne !== "function") {
      return { ...outcome, endpointId: endpoint?._id ?? null };
    }
    const stamp = { state: outcome.state, reason: outcome.reason ?? null, at: outcome.at };
    if (outcome.state === "listed") {
      const stored = Array.isArray(endpoint.models) ? endpoint.models.filter((m) => typeof m === "string" && m) : [];
      const merged = [...new Set([...outcome.models, ...stored])];
      await this.endpoints.updateOne({ _id: endpoint._id }, { $set: { models: merged, modelDiscovery: stamp } });
      await this.audit.record({
        type: "connected-provider-models-listed",
        actorIdentityRef: actorDid ?? null,
        detail: { provider, endpointId: endpoint._id, modelCount: merged.length, listedCount: outcome.models.length },
      });
      return { ...outcome, endpointId: endpoint._id, models: merged };
    }
    await this.endpoints.updateOne({ _id: endpoint._id }, { $set: { modelDiscovery: stamp } });
    await this.audit.record({
      type: "connected-provider-models-unreachable",
      actorIdentityRef: actorDid ?? null,
      outcome: "denied",
      detail: { provider, endpointId: endpoint._id, reason: outcome.reason ?? null },
    });
    return { ...outcome, endpointId: endpoint._id };
  }

  /**
   * PORCH-326: the explicit re-run of record (the retry affordance rides
   * this): the admin re-runs the connected provider's model discovery and
   * the endpoint's model list + discovery stamp update to exactly what the
   * provider's own listing answered. Admin-gated, audited, plain-language
   * refusals — a flagged or revoked connection refuses (the reconnect is the
   * fix), existing stored ids never drop.
   */
  async rediscoverModels({ actorDid, isAdmin, provider } = {}) {
    const denied = await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "connected-provider-models" });
    if (denied) return denied;
    if (!CONNECTED_PROVIDERS.includes(provider)) {
      return fail("E_VALIDATION", `The connected provider must be one of ${CONNECTED_PROVIDERS.join(", ")}.`);
    }
    const row = await this.connections.findOne({ provider });
    if (!row) {
      return fail("E_CONNECTED_PROVIDER_NOT_FOUND", `No ${connectedProviderLabel(provider)} connection exists to run model discovery against.`);
    }
    if (row.state === "flagged" || row.state === "revoked") {
      return fail("E_PROVIDER_UNCONFIGURED", `The ${connectedProviderLabel(provider)} connection is ${row.state} — reconnect the provider before running model discovery.`);
    }
    const endpoint = row.endpointRef ? await this.endpoints?.findOne({ _id: row.endpointRef }) : null;
    if (!endpoint) {
      return fail("E_ENDPOINT_NOT_FOUND", `The ${connectedProviderLabel(provider)} connection has no endpoint record behind it — reconnect the provider.`);
    }
    const outcome = await this.#discoverModels({ provider, endpoint });
    return this.#applyListing({ actorDid: actorDid ?? null, provider, endpoint, outcome });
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
