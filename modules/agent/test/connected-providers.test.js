// PORCH-305, the December 2026 rework of record, Brian — the Big-3
// connected providers over the REAL services (the real service + route
// verticals; the OAuth wire and the loopback listener are the injected
// seams), amended by PORCH-311 (the December 2026 build correction): the
// Anthropic and xAI connect options render nowhere and start no flow, the
// redirect resolves from the hub's own served origin where the provider's
// verified contract accepts a hosted origin (the loopback transport's own
// bound shape otherwise, and the contract-capped shape for OpenAI), and the
// callback validation rides the resolved origin. The laws under test: the
// openai flow rides its published mechanics (cited in
// connected-providers.service.js); tokens live ONLY as
// inference_secrets rows (refs everywhere else, zero token text in any
// surface store); refresh rotates in place and lands its audit row; an
// upstream revocation flips the row "revoked", lands its audit row, and
// refuses plainly to the transport; the guarded removal refuses naming
// every referencing profile and deletes clean when nothing references; the
// discovery scan shows connected endpoints as candidates beside the
// other classes.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { createConnectedOauthProvider, CONNECTED_PROVIDER_MECHANICS, CONNECTED_PROVIDER_FLAGS, connectedProviderCallbackPage } from "../src/index.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:member";

/** The scripted OAuth + model wire: every call lands in .calls; .queue answers by url-agnostic order. */
function makeWire() {
  const calls = [];
  const queue = [];
  const answer = (scripted) => {
    if (scripted.status !== undefined && scripted.status !== 200) {
      return { ok: false, status: scripted.status, text: async () => JSON.stringify(scripted.body ?? {}), json: async () => scripted.body ?? {}, body: null };
    }
    if (scripted.sse) {
      return {
        ok: true,
        status: 200,
        json: async () => { throw new Error("no body on an SSE response"); },
        text: async () => "",
        body: scripted.sse,
      };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(scripted.body ?? {}), json: async () => scripted.body ?? {}, body: null };
  };
  const wire = async (url, init = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    const scripted = queue.shift();
    if (!scripted) return answer({ status: 500, body: { error: "no script for a hub call" } });
    return answer(scripted);
  };
  wire.calls = calls;
  wire.queue = queue;
  return wire;
}

/** The loopback-listener seam: nothing binds; the exchange rides complete({code, state}). The seam names its OWN bound origin (the loopback transport of record carries it — the minted redirect never hardcodes a literal, PORCH-311). */
const fakeListener = async ({ ports, path }) => ({ port: ports[0], origin: `http://127.0.0.1:${ports[0]}`, url: `http://127.0.0.1:${ports[0]}${path}`, close() {} });

function connectedHub({ admins = [ADMIN], discoverySeam = null, publicOrigin = null, mechanics = null, listener = null, onConnectedChange = null } = {}) {
  const wire = makeWire();
  const hub = makeAgentHub({
    admins,
    connectedProvidersSeam: {
      fetchImpl: wire,
      listener: listener ?? fakeListener,
      ...(publicOrigin !== null ? { publicOrigin } : {}),
      ...(mechanics ? { mechanics } : {}),
    },
    ...(discoverySeam ? { discoverySeam } : {}),
    ...(onConnectedChange ? { onConnectedChange } : {}),
  });
  return { hub, wire };
}

/** A stored connection of record seeded DIRECTLY into the stores — the
 * pre-existing row class of record (PORCH-311: connections that landed
 * before the hide keep their whole behavior). Shape rides the live
 * landing: the connected row + its endpoint record + its secret rows. */
async function seedConnectedConnection(hub, provider, {
  state = "connected",
  accessToken = `${provider}-access-SECRET`,
  refreshToken = `${provider}-refresh-SECRET`,
  expiresAt = "2020-01-01T00:00:00.000Z",
  serviceAddress = "https://api.example.internal",
  flags = [],
} = {}) {
  const endpointId = `endpoint_${provider}`;
  await hub.store.collection("inference_endpoints").insertOne({
    _id: endpointId,
    name: provider === "openai" ? "OpenAI (Codex)" : provider === "anthropic" ? "Anthropic (Claude)" : provider === "xai" ? "xAI" : provider,
    providerClass: "connected-oauth",
    serviceAddress,
    serviceIdentity: provider,
    models: [],
    modelCapabilities: {},
    source: "connected-oauth",
    credentialRef: null,
    probe: { status: "alive", reason: null, at: "2026-12-23T00:00:00.000Z" },
    disclosedAt: "2026-12-23T00:00:00.000Z",
    disclosedBy: ADMIN,
  });
  if (accessToken) {
    await hub.store.collection("inference_secrets").insertOne({ _id: `secref_${provider}_a`, credential: accessToken, connectionId: `conn_${provider}`, kind: "access", createdAt: "2026-12-23T00:00:00.000Z" });
  }
  if (refreshToken) {
    await hub.store.collection("inference_secrets").insertOne({ _id: `secref_${provider}_r`, credential: refreshToken, connectionId: `conn_${provider}`, kind: "refresh", createdAt: "2026-12-23T00:00:00.000Z" });
  }
  await hub.store.collection("connected_providers").insertOne({
    _id: `conn_${provider}`,
    provider,
    state,
    reason: state === "connected" ? null : "seeded",
    clientId: provider === "anthropic" ? "siwc-owner-app" : null,
    credentialRef: accessToken ? `secref_${provider}_a` : null,
    refreshRef: refreshToken ? `secref_${provider}_r` : null,
    expiresAt: state === "connected" ? expiresAt : null,
    endpointRef: endpointId,
    flags,
    lastRefreshAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    createdBy: ADMIN,
    updatedAt: null,
  });
  return endpointId;
}

async function connectAndComplete({ hub, wire, provider, clientId = null, tokenBody }) {
  const service = hub.mod.connectedProvidersService;
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider, ...(clientId ? { clientId } : {}) });
  assert.ok(started.authorizeUrl, "the connect write returns the authorize URL");
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  wire.queue.push({ body: tokenBody });
  await service.complete({ code: `authcode_${provider}`, state });
  const row = await hub.store.collection("connected_providers").findOne({ provider });
  assert.equal(row.state, "connected");
  return { row, started };
}

test("ac-3 (PORCH-311): the Anthropic and xAI connect options render nowhere — a connect write for either refuses audited with plain family language, no row, no flow", async () => {
  const { hub, wire } = connectedHub();
  for (const provider of ["anthropic", "xai"]) {
    await assertDenied(
      await hub.mod.connectedProvidersService.connect({ actorDid: ADMIN, isAdmin: true, provider }).catch((e) => e),
      "E_VALIDATION",
      /isn't offered on this hub/,
    );
  }
  // Nothing was ever rendered into existence: no flow ride, no endpoint, no secret, no row of any kind.
  assert.equal(wire.calls.length, 0, "no OAuth flow material ever started");
  assert.equal((await hub.store.collection("connected_providers").find({})).length, 0);
  assert.equal((await hub.store.collection("inference_endpoints").find({})).length, 0);
  assert.equal((await hub.store.collection("inference_secrets").find({})).length, 0);
  const audits = await hub.store.collection("agent_audit").find({});
  const refusals = audits.filter((r) => r.type === "connected-provider-connect-refused" && r.outcome === "denied");
  assert.deepEqual(refusals.map((r) => r.detail?.provider).sort(), ["anthropic", "xai"]);
  for (const row of refusals) {
    assert.match(row.detail.reason, /not offered on this hub/, "the audited refusal names the hide");
  }
  // The honest list carries the connect OPTIONS of record — the rendered surface invents nothing.
  const list = await hub.mod.connectedProvidersService.list({ actorDid: ADMIN, isAdmin: true });
  assert.deepEqual(list.providers, []);
  assert.deepEqual(list.options, ["openai"]);
  assert.ok(list.constraints.openai && list.constraints.openai.length > 0);
});

test("ac-2: a non-admin connect refuses (and lands its audited refusal)", async () => {
  const { hub } = connectedHub();
  await assertDenied(
    await hub.mod.connectedProvidersService.connect({ actorDid: MEMBER, isAdmin: false, provider: "openai" }).catch((e) => e),
    "E_NOT_PERMITTED",
  );
  const deniedRows = (await hub.store.collection("agent_audit").find({})).filter((r) => r.outcome === "denied");
  assert.ok(deniedRows.some((r) => r.type === "connected-provider-connect"), "the refused write lands its audit row");
});

test("ac-3: the openai (Codex) flow rides the published mechanics; the exchange stores refs ONLY — zero token text outside inference_secrets", async () => {
  const { hub, wire } = connectedHub();
  const { started, row: _row } = await connectAndComplete({
    hub,
    wire,
    provider: "openai",
    tokenBody: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 },
  });
  // The authorize URL of record (verified mechanics: openai/codex login flow).
  const u = new URL(started.authorizeUrl);
  assert.equal(`${u.protocol}//${u.host}${u.pathname}`, "https://auth.openai.com/oauth/authorize");
  assert.equal(u.searchParams.get("client_id"), "app_EMoamEEZ73f0CkXaXp7hrann");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("scope"), "openid profile email offline_access");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.ok(u.searchParams.get("code_challenge").length >= 43, "a real S256 challenge rides the URL");
  assert.ok(u.searchParams.get("state").length >= 43);
  assert.equal(u.searchParams.get("redirect_uri"), "http://127.0.0.1:1455/auth/callback");
  // PORCH-311: the plain-language redirect constraint of record rides the connect result —
  // the flow only completes from the hub machine, and the surface says so.
  assert.ok(started.redirectConstraint && /127\.0\.0\.1/.test(started.redirectConstraint) && /hub machine/.test(started.redirectConstraint));
  // The token POST was form-encoded at the published token endpoint.
  const tokenCall = wire.calls[0];
  assert.ok(tokenCall.url.startsWith("https://auth.openai.com/oauth/token"));
  assert.equal(tokenCall.init.headers["content-type"], "application/x-www-form-urlencoded");
  assert.ok(tokenCall.init.body.includes("grant_type=authorization_code"));
  assert.ok(tokenCall.init.body.includes("code_verifier="));

  // The connected row carries refs, never token text.
  const row = await hub.store.collection("connected_providers").findOne({ provider: "openai" });
  assert.equal(row.state, "connected");
  assert.ok(row.credentialRef.startsWith("secref_"));
  assert.ok(row.refreshRef.startsWith("secref_"));
  assert.ok(row.endpointRef.startsWith("endpoint_"));
  assert.ok(row.expiresAt);
  // The flags of record ride every openai row (ac-4).
  assert.deepEqual(row.flags.map((flag) => flag.term), ["scope-set", "backend-contract", "token-lifetime", "model-entitlements"]);
  // The endpoint record of record (the define flows resolve against it).
  const endpoints = await hub.store.collection("inference_endpoints").find({});
  assert.equal(endpoints.length, 1);
  assert.equal(endpoints[0].providerClass, "connected-oauth");
  assert.equal(endpoints[0].serviceAddress, "https://chatgpt.com/backend-api/codex");
  // The fresh row carries no invented list: in this fixture the listing pass rides the wire
  // unscripted (the honest 5xx stub), so the row carries the honest zero beside its named
  // unreachable stamp (PORCH-326).
  assert.deepEqual(endpoints[0].models, [], "an honest zero: nothing invented for the endpoint list");
  assert.equal(endpoints[0].modelDiscovery?.state, "unreachable");
  // The tokens live ONLY as secret rows.
  const secrets = await hub.store.collection("inference_secrets").find({});
  assert.deepEqual(secrets.map((s) => s.credential).sort(), ["openai-access-SECRET", "openai-refresh-SECRET"]);
  // The sweep: no token text anywhere outside inference_secrets, ever.
  for (const name of ["connected_providers", "inference_endpoints", "agent_audit"]) {
    const dump = JSON.stringify(await hub.store.collection(name).find({}));
    assert.ok(!dump.includes("SECRET"), `${name} carries no token text`);
  }
  // The audit trail: started + completed, none of them secrets-bearing.
  const audits = await hub.store.collection("agent_audit").find({});
  assert.ok(audits.some((r) => r.type === "connected-provider-connect-started"));
  assert.ok(audits.some((r) => r.type === "connected-provider-connect-completed"));
  // One connected connection per provider: the reconnect refuses plainly.
  await assertDenied(
    await hub.mod.connectedProvidersService.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" }).catch((e) => e),
    "E_CONNECTED_PROVIDER_EXISTS",
    /already connected/,
  );
});

test("ac-1 (PORCH-311): the hub's served origin composes the verified contract — OpenAI's mint stays the loopback shape when the contract caps the flow", async () => {
  // The hub serves a public origin (the front-tunnel address), yet OpenAI's
  // published contract caps redirect_uri at 127.0.0.1 (ac-2 citation) — the
  // mint resolves through the contract, never past it.
  const { hub } = connectedHub({ publicOrigin: () => "https://hub.family" });
  const service = hub.mod.connectedProvidersService;
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const u = new URL(started.authorizeUrl);
  assert.equal(u.searchParams.get("redirect_uri"), "http://127.0.0.1:1455/auth/callback",
    "the served origin does NOT mint a hosted redirect where the contract caps the flow");
  assert.ok(started.redirectConstraint && /127\.0\.0\.1/.test(started.redirectConstraint) && /hub machine/.test(started.redirectConstraint),
    "the connect result carries the plain-language constraint the surface renders");
  // And with NO served origin at all, the same loopback local fallback mints.
  const { hub: localHub } = connectedHub({ publicOrigin: () => null });
  const localStarted = await localHub.mod.connectedProvidersService.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  assert.equal(new URL(localStarted.authorizeUrl).searchParams.get("redirect_uri"), "http://127.0.0.1:1455/auth/callback");
});

test("ac-1 (PORCH-311): the hosted-redirect fixture — a served public origin with a hosted-accepting contract mints the authorize request against that origin and the callback completes through it, refusing any other origin", async () => {
  // The contract table override rides the seam: this fixture proves the
  // resolution MECHANISM of record (the entry stays doc-cited); today's
  // shipped OpenAI contract caps at loopback, so the mechanism is exercised
  // through a hosted-accepting entry.
  const hostedMechanics = {
    ...CONNECTED_PROVIDER_MECHANICS,
    openai: { ...CONNECTED_PROVIDER_MECHANICS.openai, hostedRedirect: true, redirectConstraint: null },
  };
  const { hub, wire } = connectedHub({ publicOrigin: () => "https://hub.family", mechanics: hostedMechanics });
  const service = hub.mod.connectedProvidersService;
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const u = new URL(started.authorizeUrl);
  assert.equal(u.searchParams.get("redirect_uri"), "https://hub.family/auth/callback",
    "the hub's own served origin carries the redirect_uri");
  // The callback lands through the minted origin and completes.
  const state = u.searchParams.get("state");
  wire.queue.push({ body: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 } });
  await service.complete({ code: "authcode_hosted", state, origin: "https://hub.family/" });
  const row = await hub.store.collection("connected_providers").findOne({ provider: "openai" });
  assert.equal(row.state, "connected", "the callback completed through the hub's own origin");
  // A flow minted against the served origin refuses every other origin fail closed — audited, nothing stored.
  await hub.store.collection("connected_providers").deleteOne({ provider: "openai" }); // the completed row clears so the next flow can mint
  const second = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const secondState = new URL(second.authorizeUrl).searchParams.get("state");
  await assertDenied(
    await service.complete({ code: "authcode_evil", state: secondState, origin: "https://evil.example" }).catch((e) => e),
    "E_VALIDATION",
    /different address than the sign-in started from/,
  );
  assert.equal((await hub.store.collection("connected_providers").find({})).length, 0, "the refused callback stored nothing");
  assert.ok((await hub.store.collection("agent_audit").find({})).some(
    (r) => r.type === "connected-provider-connect-refused" && r.outcome === "denied" && /origin other than the one the sign-in minted/.test(JSON.stringify(r.detail)),
  ));
  // An origin-less callback refuses too (fail closed on the hosted shape).
  const third = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const thirdState = new URL(third.authorizeUrl).searchParams.get("state");
  await assertDenied(
    await service.complete({ code: "authcode_noorigin", state: thirdState, origin: null }).catch((e) => e),
    "E_VALIDATION",
    /different address/,
  );
});

test("ac-3 (PORCH-311): a pre-existing Anthropic connection keeps its whole behavior — the published JSON refresh mechanics ride unchanged, its degradation stays never-silent", async () => {
  const { hub, wire } = connectedHub();
  // The stored row predates the hide: it keeps rendering, refreshing, and its removal.
  await seedConnectedConnection(hub, "anthropic", { serviceAddress: "https://api.anthropic.com" });
  const endpointRow = (await hub.store.collection("inference_endpoints").find({}))[0];
  // The refresh rides the published JSON token endpoint exactly as before.
  wire.queue.push({ body: { access_token: "anthropic-access-2", refresh_token: "anthropic-refresh-2", expires_in: 7200 } });
  const token = await hub.mod.connectedProvidersService.accessTokenFor(endpointRow);
  assert.equal(token, "anthropic-access-2");
  const refreshCall = wire.calls[0];
  assert.ok(refreshCall.url.startsWith("https://auth.claude.com/v1/oauth/token"));
  assert.equal(refreshCall.init.headers["content-type"], "application/json");
  const sentBody = JSON.parse(refreshCall.init.body);
  assert.ok(sentBody.refresh_token || sentBody.code, "the refresh POST carried its grant material");
  const refreshed = await hub.store.collection("connected_providers").findOne({ provider: "anthropic" });
  assert.ok(refreshed.lastRefreshAt, "the stored row's bookkeeping moved");
  // The list still renders the row honestly, beside the openai-only options of record.
  const list = await hub.mod.connectedProvidersService.list({ actorDid: ADMIN, isAdmin: true });
  assert.deepEqual(list.providers.map((provider) => provider.provider), ["anthropic"]);
  assert.deepEqual(list.options, ["openai"]);
});

test("ac-3: a declined authorization callback stores nothing and says so plainly", async () => {
  const { hub } = connectedHub();
  const service = hub.mod.connectedProvidersService;
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  await assertDenied(
    await service.complete({ error: "access_denied", code: null, state }).catch((e) => e),
    "E_VALIDATION",
    /declined/,
  );
  assert.equal((await hub.store.collection("connected_providers").find({})).length, 0, "nothing stored");
  assert.equal((await hub.store.collection("inference_secrets").find({})).length, 0, "nothing stored");
  assert.ok((await hub.store.collection("agent_audit").find({})).some((r) => r.type === "connected-provider-connect-refused"));
  // A foreign state refuses too (fail closed, audited).
  await assertDenied(
    await service.complete({ code: "x", state: "not-a-real-flow" }).catch((e) => e),
    "E_VALIDATION",
    /does not match a flow the hub started/,
  );
});

test("ac-3: refresh rotates the refresh token in place and lands the audit row with honest bookkeeping", async () => {
  const { hub, wire } = connectedHub();
  const { row } = await connectAndComplete({
    hub,
    wire,
    provider: "openai",
    tokenBody: { access_token: "openai-access-1", refresh_token: "openai-refresh-1", expires_in: 3600 },
  });
  // Age the row past its expiry.
  await hub.store.collection("connected_providers").updateOne({ _id: row._id }, { $set: { expiresAt: "2026-01-01T00:00:00.000Z" } });
  wire.queue.push({ body: { access_token: "openai-access-2", refresh_token: "openai-refresh-2", expires_in: 7200 } });
  const endpointRow = (await hub.store.collection("inference_endpoints").find({}))[0];
  const token = await hub.mod.connectedProvidersService.accessTokenFor(endpointRow);
  assert.equal(token, "openai-access-2");
  const refreshed = await hub.store.collection("connected_providers").findOne({ _id: row._id });
  assert.ok(refreshed.lastRefreshAt, "the last-refresh stamp lands");
  assert.ok(Date.parse(refreshed.expiresAt) > Date.now(), "the new expiry was trusted, never guessed");
  const secrets = await hub.store.collection("inference_secrets").find({});
  assert.equal(secrets.length, 2, "rotation replaces the text in place — never a third row");
  assert.deepEqual(
    secrets.map((s) => `${s._id}:${s.credential}`).sort(),
    [`${row.credentialRef}:openai-access-2`, `${row.refreshRef}:openai-refresh-2`].sort(),
  );
  const audits = await hub.store.collection("agent_audit").find({});
  const refreshedAudit = audits.filter((r) => r.type === "connected-provider-refresh");
  assert.equal(refreshedAudit.length, 1);
  assert.match(JSON.stringify(refreshedAudit[0].detail), /expiresAt/);
  assert.ok(!JSON.stringify(audits).includes("openai-access-2"), "token text never lands an audit row");
  // A still-fresh token rides without any refresh POST.
  wire.queue.push({ body: { access_token: "nope" } });
  const again = await hub.mod.connectedProvidersService.accessTokenFor(endpointRow);
  assert.equal(again, "openai-access-2");
  // PORCH-326: the exchange's listing call rode the wire unscripted here (answered the honest 5xx
  // stub and stamped the named unreachable state — nothing else) before the refresh POST.
  assert.equal(wire.calls.length, 3);
});

test("ac-5: an upstream revocation flips the row revoked, lands the audit row, and refuses plainly to the transport — never silent", async () => {
  const { hub, wire } = connectedHub();
  const { row } = await connectAndComplete({
    hub,
    wire,
    provider: "openai",
    tokenBody: { access_token: "openai-access-1", refresh_token: "openai-refresh-1", expires_in: 3600 },
  });
  await hub.store.collection("connected_providers").updateOne({ _id: row._id }, { $set: { expiresAt: "2026-01-01T00:00:00.000Z" } });
  wire.queue.push({ status: 401, body: { error: "invalid_grant" } });
  const endpointRow = (await hub.store.collection("inference_endpoints").find({}))[0];
  await assert.rejects(
    () => hub.mod.connectedProvidersService.accessTokenFor(endpointRow),
    /no longer accepts this connection's tokens/,
  );
  const flipped = await hub.store.collection("connected_providers").findOne({ _id: row._id });
  assert.equal(flipped.state, "revoked");
  assert.match(flipped.reason, /Reconnect the provider/);
  const audits = await hub.store.collection("agent_audit").find({});
  assert.ok(audits.some((r) => r.type === "connected-provider-revoked" && r.outcome === "denied"));
  // The transport rides the same plain refusal.
  const provider = createConnectedOauthProvider({
    connectedService: hub.mod.connectedProvidersService,
    endpoints: hub.store.collection("inference_endpoints"),
    fetchImpl: wire,
  });
  await assert.rejects(() => provider.complete({ endpointRef: endpointRow._id, modelId: "m", messages: [] }), /revoked/);
});

test("ac-2: the transport speaks the published Codex Responses wire — request shape, SSE deltas, settled text + tool calls", async () => {
  const { hub, wire } = connectedHub();
  const { started: _started } = await connectAndComplete({
    hub,
    wire,
    provider: "openai",
    tokenBody: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 },
  });
  const endpointRow = (await hub.store.collection("inference_endpoints").find({}))[0];
  const provider = createConnectedOauthProvider({
    connectedService: hub.mod.connectedProvidersService,
    endpoints: hub.store.collection("inference_endpoints"),
    fetchImpl: wire,
  });
  wire.queue.push({
    sse: [
      "data: " + JSON.stringify({ type: "response.output_text.delta", delta: "Hel" }) + "\n\n",
      "data: " + JSON.stringify({ type: "response.output_text.delta", delta: "lo" }) + "\n\n",
      "data: " + JSON.stringify({
        type: "response.completed",
        response: {
          model: "gpt-5-codex",
          output: [{ type: "function_call", call_id: "fc_1", name: "read_workspace", arguments: '{"path":"notes.md"}' }],
        },
      }) + "\n\n",
    ],
  });
  const deltas = [];
  const result = await provider.complete({
    endpointRef: endpointRow._id,
    modelId: "gpt-5-codex",
    messages: [
      { role: "system", content: "You are the hub" },
      { role: "user", content: "what changed?" },
    ],
    tools: [{ name: "read_workspace", description: "Read a workspace file", parameters: { type: "object", properties: { path: { type: "string" } } } }],
    onToken: (delta) => deltas.push(delta),
  });
  assert.deepEqual(deltas, ["Hel", "lo"], "the SSE text deltas ride onToken");
  assert.equal(result.text, "Hello");
  assert.deepEqual(result.toolCalls, [{ name: "read_workspace", args: { path: "notes.md" } }]);
  assert.equal(result.modelId, "gpt-5-codex");
  // PORCH-326: the connect completion now also rides the provider's listing
  // call — the Responses call is picked specifically, never the listing.
  const responseCall = wire.calls.find((c) => c.url.startsWith("https://chatgpt.com/backend-api/codex") && !c.url.includes("/models"));
  assert.ok(responseCall, "the call rode the Codex backend address of record");
  assert.equal(responseCall.init.headers.authorization, "Bearer openai-access-SECRET");
  // The live route's non-negotiables (HTTP 400 {"detail":"Store must be set to false"} / {"detail":"Stream must be set to true"} otherwise, 2026-12-31).
  assert.equal(responseCall.init.headers.accept, "text/event-stream");
  const sentBody = JSON.parse(responseCall.init.body);
  assert.equal(sentBody.instructions, "You are the hub");
  assert.equal(sentBody.model, "gpt-5-codex");
  assert.equal(sentBody.stream, true);
  assert.equal(sentBody.store, false);
  assert.deepEqual(sentBody.input[0], { type: "message", role: "user", content: [{ type: "input_text", text: "what changed?" }] });
  assert.deepEqual(sentBody.tools, [{ type: "function", name: "read_workspace", description: "Read a workspace file", parameters: { type: "object", properties: { path: { type: "string" } } } }]);
  assert.ok(!JSON.stringify(sentBody).includes("SECRET"));
  // The tool-round re-entry: the synthesized function_call/function_call_output pair rides the same input shape.
  // The live route never serves a settled JSON body — every re-entry answers as the same SSE.
  wire.queue.push({
    sse: [
      "data: " + JSON.stringify({ type: "response.output_text.delta", delta: "done" }) + "\n\n",
      "data: " + JSON.stringify({ type: "response.completed", response: { model: "gpt-5-codex" } }) + "\n\n",
    ],
  });
  const settled = await provider.complete({
    endpointRef: endpointRow._id,
    modelId: "gpt-5-codex",
    messages: [
      { role: "user", content: "go" },
      { role: "tool", tool: "read_workspace", args: { path: "notes.md" }, content: "the notes" },
    ],
  });
  assert.equal(settled.text, "done");
  const reentry = JSON.parse(wire.calls.at(-1).init.body);
  const functionCall = reentry.input.find((item) => item.type === "function_call");
  const functionOutput = reentry.input.find((item) => item.type === "function_call_output");
  // The re-entry rides the same non-negotiables: store:false + stream:true, always.
  assert.equal(reentry.stream, true);
  assert.equal(reentry.store, false);
  assert.equal(functionCall.name, "read_workspace");
  assert.equal(functionOutput.call_id, functionCall.call_id);
  assert.equal(functionOutput.output, "the notes");
});

test("ac-2: the transport speaks the published Anthropic Messages wire — request shape, settled text, tool_use projection, and the tool round", async () => {
  const { hub, wire } = connectedHub();
  // A stored connection predating the hide (PORCH-311): the transport reads it exactly as before.
  await seedConnectedConnection(hub, "anthropic", { expiresAt: "2099-01-01T00:00:00.000Z", serviceAddress: "https://api.anthropic.com" });
  const endpointRow = (await hub.store.collection("inference_endpoints").find({}))[0];
  const provider = createConnectedOauthProvider({
    connectedService: hub.mod.connectedProvidersService,
    endpoints: hub.store.collection("inference_endpoints"),
    fetchImpl: wire,
  });
  // Non-stream settled response with text + tool_use, plus a media-carrying turn.
  wire.queue.push({
    body: {
      model: "claude-x",
      content: [
        { type: "text", text: "Part 1 " },
        { type: "tool_use", id: "tu_1", name: "find_files", input: { q: "notes" } },
      ],
    },
  });
  const result = await provider.complete({
    endpointRef: endpointRow._id,
    modelId: "claude-x",
    messages: [
      { role: "system", content: "stand" },
      { role: "user", content: "look" },
    ],
    tools: [{ name: "find_files", description: "Find files", parameters: { type: "object", properties: { q: { type: "string" } } } }],
    media: [{ mime: "image/png", imageBase64: "cGl4ZWxz" }],
  });
  assert.equal(result.text, "Part 1 ");
  assert.deepEqual(result.toolCalls, [{ name: "find_files", args: { q: "notes" } }]);
  const messagesCall = wire.calls.find((c) => c.url.startsWith("https://api.anthropic.com/v1/messages"));
  assert.ok(messagesCall);
  assert.equal(messagesCall.init.headers.authorization, "Bearer anthropic-access-SECRET");
  assert.equal(messagesCall.init.headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(messagesCall.init.body);
  assert.equal(body.system, "stand");
  assert.equal(body.model, "claude-x");
  assert.ok(Number.isFinite(body.max_tokens) && body.max_tokens > 0);
  assert.equal(body.stream, false);
  assert.deepEqual(body.messages[0], {
    role: "user",
    content: [
      { type: "text", text: "look" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "cGl4ZWxz" } },
    ],
  });
  assert.deepEqual(body.tools, [{ name: "find_files", description: "Find files", input_schema: { type: "object", properties: { q: { type: "string" } } } }]);
  // The tool round re-entry: tool_use on the assistant carrier, tool_result in the following user row.
  wire.queue.push({ body: { model: "claude-x", content: [{ type: "text", text: "found them" }] } });
  const settled = await provider.complete({
    endpointRef: endpointRow._id,
    modelId: "claude-x",
    messages: [
      { role: "user", content: "find notes" },
      { role: "agent", content: "searching" },
      { role: "tool", tool: "find_files", args: { q: "notes" }, content: "2 files" },
    ],
  });
  assert.equal(settled.text, "found them");
  const round = JSON.parse(wire.calls.at(-1).init.body);
  const assistantRow = round.messages.find((m) => m.role === "assistant");
  const resultRow = round.messages.find((m) => m.role === "user" && m.content.some((b) => b.type === "tool_result"));
  assert.ok(assistantRow.content.some((b) => b.type === "tool_use" && b.name === "find_files"));
  const useBlock = assistantRow.content.find((b) => b.type === "tool_use");
  assert.equal(resultRow.content[0].tool_use_id, useBlock.id);
  assert.equal(resultRow.content[0].content, "2 files");
  // SSE: content_block_delta text_delta rides onToken.
  wire.queue.push({
    sse: [
      "data: " + JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Hey" } }) + "\n\n",
      "data: " + JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: " there" } }) + "\n\n",
    ],
  });
  const deltas = [];
  const streamed = await provider.complete({
    endpointRef: endpointRow._id,
    modelId: "claude-x",
    messages: [{ role: "user", content: "hi" }],
    onToken: (delta) => deltas.push(delta),
  });
  assert.deepEqual(deltas, ["Hey", " there"]);
  assert.equal(streamed.text, "Hey there");
  const streamedCall = JSON.parse(wire.calls.at(-1).init.body);
  assert.equal(streamedCall.stream, true);
});

test("ac-2: the xai transport refuses fail closed, naming the flagged state in plain language", async () => {
  const { hub, wire } = connectedHub();
  const endpoints = hub.store.collection("inference_endpoints");
  await endpoints.insertOne({
    _id: "endpoint_xai",
    name: "xAI",
    providerClass: "connected-oauth",
    serviceAddress: "https://api.x.ai",
    serviceIdentity: "xAI",
    models: [],
    modelCapabilities: {},
    source: "connected-oauth",
    credentialRef: null,
    probe: { status: "alive", reason: null, at: "2026-12-23T00:00:00.000Z" },
    disclosedAt: "2026-12-23T00:00:00.000Z",
    disclosedBy: ADMIN,
  });
  await hub.store.collection("connected_providers").insertOne({
    _id: "conn_xai",
    provider: "xai",
    state: "flagged",
    reason: "xAI publishes no local-application OAuth flow — API keys only (docs.x.ai).",
    clientId: null,
    credentialRef: null,
    refreshRef: null,
    expiresAt: null,
    endpointRef: "endpoint_xai",
    flags: [{ term: "oauth-flow", detail: "xAI publishes no local-application OAuth flow (docs.x.ai)." }],
    lastRefreshAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    createdBy: ADMIN,
    updatedAt: null,
  });
  const provider = createConnectedOauthProvider({
    connectedService: hub.mod.connectedProvidersService,
    endpoints,
    fetchImpl: wire,
  });
  await assert.rejects(
    () => provider.complete({ endpointRef: "endpoint_xai", modelId: "grok", messages: [{ role: "user", content: "hi" }] }),
    /no local-application OAuth flow/,
  );
  assert.equal(wire.calls.length, 0, "nothing was called — the refusal happens before any wire ride");
});

test("ac-2: the guarded removal refuses naming every referencing profile (primary AND a fallbackEntries ref), then deletes clean with audit", async () => {
  const { hub, wire } = connectedHub();
  const { row: _connectionRow } = await connectAndComplete({
    hub,
    wire,
    provider: "openai",
    tokenBody: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 },
  });
  const endpointRow = (await hub.store.collection("inference_endpoints").find({}))[0];
  // A profile using the connection as its PRIMARY.
  await hub.mod.profileService.define({
    actorDid: ADMIN, isAdmin: true, name: "Codex primary", providerClass: "connected-oauth", modelId: "gpt-5-codex", endpointRef: endpointRow._id,
  });
  // A profile whose backup entries include it.
  await hub.mod.profileService.define({
    actorDid: ADMIN, isAdmin: true, name: "Local first", providerClass: "openai-spec", modelId: "gateway-model", endpointRef: null, fallbackEntries: [],
  });
  await assertDenied(
    await hub.mod.profileService.updateFallbackSet({
      actorDid: ADMIN, isAdmin: true, profileId: "none", fallbackEntries: [],
    }).catch((e) => e),
    "E_PROFILE_NOT_FOUND",
  );
  const localFirst = (await hub.store.collection("inference_profiles").find({})).find((p) => p.name === "Local first");
  await hub.mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: localFirst._id,
    fallbackEntries: [{ providerClass: "connected-oauth", modelId: "gpt-5-codex", endpointRef: endpointRow._id }],
  });
  const service = hub.mod.connectedProvidersService;
  const refused = await service.remove({ actorDid: ADMIN, isAdmin: true, provider: "openai" }).catch((e) => e);
  assertDenied(refused, "E_CONNECTED_PROVIDER_REFERENCED");
  assert.match(refused.message, /Codex primary/, "the refusal names the primary-referencing profile");
  assert.match(refused.message, /Local first.*and its backup entries/, "the refusal names the backup-referencing profile");
  assert.ok((await hub.store.collection("agent_audit").find({})).some((r) => r.type === "connected-provider-remove" && r.outcome === "denied"));
  assert.equal((await hub.store.collection("connected_providers").find({})).length, 1, "nothing moved");
  // Clear every reference, then the removal deletes the connection + endpoint + secrets, audited.
  await hub.mod.profileService.deleteProfile({ actorDid: ADMIN, isAdmin: true, profileId: localFirst._id });
  const primary = (await hub.store.collection("inference_profiles").find({})).find((p) => p.name === "Codex primary");
  await hub.mod.profileService.deleteProfile({ actorDid: ADMIN, isAdmin: true, profileId: primary._id });
  const removed = await service.remove({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  assert.equal(removed.removed, true);
  assert.equal((await hub.store.collection("connected_providers").find({})).length, 0);
  assert.equal((await hub.store.collection("inference_endpoints").find({})).length, 0);
  assert.equal((await hub.store.collection("inference_secrets").find({})).length, 0);
  const audits = (await hub.store.collection("agent_audit").find({})).filter((r) => r.type === "connected-provider-remove");
  assert.ok(audits.some((r) => r.outcome !== "denied"));
});

test("ac-2: the discovery scan shows connected endpoints as candidates beside the other classes", async () => {
  const { hub, wire } = connectedHub({
    discoverySeam: {
      discoverServices: async () => [
        { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Studio Ollama", models: ["glm-5.3"] },
      ],
      probeService: async () => ({ status: "alive", models: [], reason: null, modelCapabilities: {} }),
    },
  });
  await connectAndComplete({
    hub,
    wire,
    provider: "openai",
    tokenBody: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 },
  });
  const scan = await hub.mod.discoveryService.scan({ actorDid: ADMIN, isAdmin: true });
  const connected = scan.candidates.filter((c) => c.providerClass === "connected-oauth");
  assert.equal(connected.length, 1, "exactly one connected candidate row rides beside the other classes");
  assert.ok(connected[0].endpointRef.startsWith("endpoint_"));
  assert.equal(connected[0].serviceAddress, "https://chatgpt.com/backend-api/codex");
  assert.deepEqual(connected[0].models, []);
  assert.ok(scan.candidates.some((c) => c.providerClass === "local-server" && c.models.includes("glm-5.3")));
  assert.ok(scan.candidates.some((c) => c.providerClass === "native-mlx"));
  // The connected endpoint renders an alive verdict through the default probe too.
  const live = await hub.mod.discoveryService.listEndpointsLive({ actorDid: ADMIN, isAdmin: true });
  assert.equal(live.endpoints[0].state, "alive");
});

test("ac-3: the routes stay thin transport — the admin list carries the options of record, the hidden providers' connect writes refuse, and the guarded removal over the real express vertical", async () => {
  const { hub } = connectedHub();
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const call = async (path, { method = "GET", token = null, body = null, headers = {} } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const adminToken = hub.sign(ADMIN);
  const memberToken = hub.sign(MEMBER);
  try {
    // Unsigned → 401 named; non-admin → 403 named.
    const unsigned = await call("/connected-providers");
    assert.equal(unsigned.status, 401);
    const memberHit = await call("/connected-providers", { token: memberToken });
    assert.equal(memberHit.status, 403);
    // PORCH-311: the hidden providers' connect writes refuse plainly — a discoverable flow start never exists.
    for (const provider of ["anthropic", "xai"]) {
      const refused = await call(`/connected-providers/${provider}/connect`, { method: "POST", token: adminToken, body: {} });
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, /isn't offered on this hub/);
      assert.ok(!refused.body.authorizeUrl, "no flow material ever returned");
    }
    // The list route carries the connect OPTIONS of record (hidden sweep passes hub-side).
    const listResponse = await call("/connected-providers", { token: adminToken });
    assert.equal(listResponse.status, 200);
    assert.deepEqual(listResponse.body.providers, []);
    assert.deepEqual(listResponse.body.options, ["openai"]);
    assert.match(listResponse.body.constraints.openai, /hub machine/);
    // A pre-existing flagged xAI row keeps its guarded removal (existing rows unaffected by the hide).
    await hub.store.collection("connected_providers").insertOne({
      _id: "conn_xai",
      provider: "xai",
      state: "flagged",
      reason: "xAI publishes no local-application OAuth flow — API keys only (docs.x.ai).",
      clientId: null,
      credentialRef: null,
      refreshRef: null,
      expiresAt: null,
      endpointRef: null,
      flags: [{ term: "oauth-flow", detail: "xAI publishes no local-application OAuth flow (docs.x.ai)." }],
      lastRefreshAt: null,
      createdAt: "2026-12-23T00:00:00.000Z",
      createdBy: ADMIN,
      updatedAt: null,
    });
    const flaggedList = await call("/connected-providers", { token: adminToken });
    assert.equal(flaggedList.body.providers[0].provider, "xai");
    assert.equal(flaggedList.body.providers[0].state, "flagged");
    assert.deepEqual(flaggedList.body.options, ["openai"], "a stored row never re-opens the connect option");
    const removed = await call("/connected-providers/xai", { method: "DELETE", token: adminToken });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.removed, true);
    // The removal route is a named 404 for a provider that never connected.
    const missing = await call("/connected-providers/openai", { method: "DELETE", token: adminToken });
    assert.equal(missing.status, 404);
  } finally {
    listener.close();
  }
});

test("ac-1 (PORCH-311/PORCH-325): the hosted callback route completes the flow through the hub's OWN served origin — the browser lands the branded completion page, and a hostile origin lands the branded plain refusal", async () => {
  const hostedMechanics = {
    ...CONNECTED_PROVIDER_MECHANICS,
    openai: { ...CONNECTED_PROVIDER_MECHANICS.openai, hostedRedirect: true, redirectConstraint: null },
  };
  const { hub, wire } = connectedHub({ publicOrigin: () => "https://hub.family", mechanics: hostedMechanics });
  const service = hub.mod.connectedProvidersService;
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  const app = express();
  app.use("/agent", hub.mod.api);
  const httpListener = app.listen(0);
  await new Promise((resolve) => httpListener.once("listening", resolve));
  const port = httpListener.address().port;
  const callback = async (query, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent/connected-providers/openai/callback?${query}`, { headers });
    return { status: response.status, text: await response.text() };
  };
  try {
    wire.queue.push({ body: { access_token: "openai-access-SECRET", expires_in: 3600 } });
    // The redirect's own origin presents through the front-tunnel's forwarded headers.
    const landed = await callback(`code=authcode_route&state=${encodeURIComponent(state)}`, { "x-forwarded-host": "hub.family", "x-forwarded-proto": "https" });
    assert.equal(landed.status, 200);
    // PORCH-325: the branded terminal of record — the page is the renderer's
    // output for this verdict EXACTLY (the shared one-page law with the
    // loopback terminal), carrying the brand markup, never a bare shell.
    assert.equal(landed.text, connectedProviderCallbackPage({ connected: true, label: "OpenAI (Codex)" }),
      "the hosted callback renders the ONE branded page (both origins brand the same)");
    assert.match(landed.text, /Sign-in complete/);
    assert.match(landed.text, /OpenAI \(Codex\) connection is set up on this hub/);
    assert.match(landed.text, /theme-color" content="#0B1622"/, "the brand's navy canvas rides the page, never the white bare shell");
    assert.match(landed.text, /<style>/, "the page carries its own brand stylesheet");
    assert.equal((await hub.store.collection("connected_providers").findOne({ provider: "openai" })).state, "connected");
    // A hostile origin's callback lands the branded plain refusal page and stores nothing.
    await hub.store.collection("connected_providers").deleteOne({ provider: "openai" }); // the completed row clears so the next flow can mint
    const hostileStart = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
    const hostileState = new URL(hostileStart.authorizeUrl).searchParams.get("state");
    const hostile = await callback(`code=x&state=${encodeURIComponent(hostileState)}`, { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" });
    assert.equal(hostile.status, 200);
    assert.doesNotMatch(hostile.text, /evil|hub\.family|state/, "the page leaks nothing — plain language only");
    assert.match(hostile.text, /Sign-in didn&#39;t complete/);
    assert.match(hostile.text, /Nothing was stored/);
    assert.equal((await hub.store.collection("connected_providers").find({})).length, 0, "nothing stored by the refused callback");
  } finally {
    httpListener.close();
  }
});

test("no-transport hub: a wiring without the loopback listener seam refuses the connect plainly and audited — never a silent stall, nothing stored", async () => {
  const hub = makeAgentHub({ admins: [ADMIN] });
  await assertDenied(
    await hub.mod.connectedProvidersService.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" }).catch((e) => e),
    "E_VALIDATION",
    /no local callback transport is wired/,
  );
  const trail = await hub.mod.auditService.list({ limit: 20 });
  const refusal = trail.rows.find((row) => row.type === "connected-provider-connect-refused");
  assert.ok(refusal, "the refusal lands its audited row");
  assert.equal(refusal.outcome, "denied");
  assert.equal(refusal.detail.provider, "openai");
  assert.equal(await hub.mod.connectedProvidersService.connections.findOne({ provider: "openai" }), null, "nothing stored");
});

// PORCH-328 (the connected-provider row round): the row speaks one
// plain-language sentence per flag, composed from the stored record's
// fields; the raw evidence fields (scope identifiers, doc citations,
// verification URLs, code paths) stay only in the machine source of
// record, rendered just behind the surface's details affordance.
test("PORCH-328 ac-1: the list carries one plain clause per flag — what the hub verified beside the owner's consequence, composed from the record's own fields", async () => {
  const { hub, wire } = connectedHub();
  // The real openai row class of record: all four flags ride it; the
  // endpoint's model list is the honest zero (the listing never answered
  // in this fixture, so the empty-list consequence is the one the record
  // carries).
  await connectAndComplete({ hub, wire, provider: "openai", tokenBody: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 } });
  const list = await hub.mod.connectedProvidersService.list({ actorDid: ADMIN, isAdmin: true });
  const row = list.providers.find((provider) => provider.provider === "openai");
  assert.ok(row, "the connected row renders");
  assert.deepEqual(row.flagClauses.map((clause) => clause.term),
    ["scope-set", "backend-contract", "token-lifetime", "model-entitlements"],
    "one plain clause per flag, term-aligned");
  for (const clause of row.flagClauses) {
    assert.ok(typeof clause.plain === "string" && clause.plain.length > 0, "the clause never renders silent");
    // The engineering prose stays OUT of the clause: no citation host, no
    // verification URL, no scope identifier, no code path, no doc date.
    assert.doesNotMatch(clause.plain, /github\.com|developers\.openai\.com|platform\.claude\.com|docs\.x\.ai|https?:\/\//, "no citations or URLs in the clause");
    assert.doesNotMatch(clause.plain, /api\.connectors|openid profile email offline_access|codex-rs|127\.0\.0\.1/, "no scope identifiers or code paths in the clause");
    assert.doesNotMatch(clause.plain, /2026-12-23|2026-12-31/, "no doc dates in the clause");
  }
  // The model-entitlements clause composes from the row's own fields: the
  // honest zero carries the empty-list-fills-from-the-define-flow
  // consequence, and a served list carries the rides-what-it-serves fact —
  // nothing invented either way.
  const modelClause = row.flagClauses.find((clause) => clause.term === "model-entitlements");
  assert.match(modelClause.plain, /empty model list/, "the empty-list consequence composes from the record's zero");
  assert.match(modelClause.plain, /fills from what the connection actually serves/, "the fill-from-define-flow posture names itself");
  const endpointId = (await hub.store.collection("inference_endpoints").find({}))[0]._id;
  await hub.store.collection("inference_endpoints").updateOne({ _id: endpointId }, { $set: { models: ["gpt-6.2-sol"] } });
  const relisted = await hub.mod.connectedProvidersService.list({ actorDid: ADMIN, isAdmin: true });
  const relistedModelClause = relisted.providers.find((provider) => provider.provider === "openai").flagClauses.find((clause) => clause.term === "model-entitlements");
  assert.match(relistedModelClause.plain, /what the connection actually serves/, "a served list composes the consequence the record now carries");
  assert.doesNotMatch(relistedModelClause.plain, /empty model list/, "the empty-list consequence retires once the record carries a list");
});

test("PORCH-328 ac-2/ac-4: the machine source of record stays untouched — the raw flag fields keep the full verification content verbatim for the details affordance", async () => {
  const { hub, wire } = connectedHub();
  await connectAndComplete({ hub, wire, provider: "openai", tokenBody: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 } });
  const list = await hub.mod.connectedProvidersService.list({ actorDid: ADMIN, isAdmin: true });
  const row = list.providers.find((provider) => provider.provider === "openai");
  const stored = await hub.store.collection("connected_providers").findOne({ provider: "openai" });
  assert.deepEqual(row.flags, stored.flags, "the raw flags render exactly as stored — nothing deleted, nothing reworded");
  for (const flag of row.flags) {
    const machineFlag = CONNECTED_PROVIDER_FLAGS[stored.provider].find((entry) => entry.term === flag.term);
    assert.equal(flag.detail, machineFlag.detail, "the machine detail of record rides verbatim (the details affordance's content)");
  }
  assert.ok(row.flags.some((flag) => flag.detail.includes("github.com/openai/codex")), "the citations live in the machine fields, ready for the details affordance");
});

test("PORCH-328: an unrecorded flag term never renders a silent row nor an invented consequence", async () => {
  const { hub } = connectedHub();
  await seedConnectedConnection(hub, "anthropic", {
    state: "flagged",
    flags: [{ term: "some-future-term", detail: "The published docs verified something a later hub build added." }],
  });
  const list = await hub.mod.connectedProvidersService.list({ actorDid: ADMIN, isAdmin: true });
  const row = list.providers.find((provider) => provider.provider === "anthropic");
  assert.equal(row.flagClauses.length, 1);
  assert.equal(row.flagClauses[0].term, "some-future-term");
  assert.match(row.flagClauses[0].plain, /flagged this term for review/, "the neutral review clause renders — never silent");
  assert.doesNotMatch(row.flagClauses[0].plain, /consequence|refuse|beta|expire/, "no invented consequence for a term the record does not class");
});
/* ---- PORCH-329: the connect surface learns on its own ---- */

test("ac-1 (PORCH-329): the completion publishes ONE member-safe event on the module's event seam — the connection, the provider, and the row fields the surface renders (with the model candidacy the discovery pass landed); no token, no secret, no ref (payload sweep)", async () => {
  const connectedEvents = [];
  const { hub, wire } = connectedHub({ onConnectedChange: (event) => connectedEvents.push(event) });
  const service = hub.mod.connectedProvidersService;
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  wire.queue.push({ body: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 } });
  // The discovery pass rides the SAME exchange: the listing body next (the Codex catalog shape).
  wire.queue.push({ body: { models: [{ slug: "gpt-5-codex", visibility: "list" }, { slug: "gpt-5-codex-mini", visibility: "list" }] } });
  await service.complete({ code: "authcode_openai", state });
  assert.equal(connectedEvents.length, 1, "exactly one completion envelope per landed exchange — nothing else fans out");
  const envelope = connectedEvents[0];
  assert.equal(envelope.type, "connected-provider.completed");
  assert.equal(envelope.provider, "openai");
  assert.equal(envelope.state, "connected");
  assert.equal(envelope.endpointName, "OpenAI (Codex)");
  assert.deepEqual(envelope.endpointModels, ["gpt-5-codex", "gpt-5-codex-mini"], "the landed model candidacy rides the envelope");
  assert.ok(envelope.at);
  assert.ok(envelope.expiresAt);
  // The envelope's row fields compose from the SAME record the admin read renders — the surface re-renders from live state, never from a guessed copy.
  const list = await service.list({ actorDid: ADMIN, isAdmin: true });
  const row = list.providers.find((candidate) => candidate.provider === "openai");
  assert.deepEqual(envelope.endpointModels, row.endpointModels);
  assert.equal(envelope.endpointName, row.endpointName);
  // The member-safe sweep: the envelope rides a channel family member sessions subscribe to — no token or secret material, no refs, no credentials.
  const dump = JSON.stringify(envelope);
  for (const banned of ["SECRET", "secref", "credentialRef", "refreshRef", "endpointRef", "access_token", "refresh_token", "Bearer ", "authcode"]) {
    assert.ok(!dump.includes(banned), `the member-safe payload carries no ${banned}`);
  }
});

test("ac-1 (PORCH-329) pinned regression: a failed exchange publishes nothing, and the landed completion's event is the one emission the stale-after-refresh behavior lacked — row truth reaching the surface only after the manual re-check fails this build", async () => {
  const connectedEvents = [];
  const { hub, wire } = connectedHub({ onConnectedChange: (event) => connectedEvents.push(event) });
  const service = hub.mod.connectedProvidersService;
  // The pre-fix report of record (Brian, live use): the connection only appeared after closing the window and manually re-checking. A landed exchange with zero envelopes is exactly that failing shape.
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  await assertDenied(await service.complete({ error: "access_denied", code: null, state }).catch((e) => e), "E_VALIDATION");
  assert.deepEqual(connectedEvents, [], "a declined sign-in publishes no completion event");
  await assertDenied(await service.complete({ code: "x", state: "not-a-real-flow" }).catch((e) => e), "E_VALIDATION");
  assert.deepEqual(connectedEvents, [], "a foreign state publishes no completion event");
  const second = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const secondState = new URL(second.authorizeUrl).searchParams.get("state");
  wire.queue.push({ body: { access_token: "openai-access-SECRET", expires_in: 3600 } });
  await service.complete({ code: "authcode_openai", state: secondState });
  assert.equal(connectedEvents.length, 1, "the landed exchange publishes its ONE completion envelope — the pre-fix behavior never would");
});

test("ac-1 (PORCH-329): a throwing emit never starves the landed connection — the row, the endpoint, and the audit row stand (the surface's next read still resolves the true state)", async () => {
  const { hub, wire } = connectedHub({ onConnectedChange: () => { throw new Error("transport gone"); } });
  const { row } = await connectAndComplete({
    hub,
    wire,
    provider: "openai",
    tokenBody: { access_token: "openai-access-SECRET", expires_in: 3600 },
  });
  assert.equal(row.state, "connected");
  assert.ok((await hub.store.collection("agent_audit").find({})).some((r) => r.type === "connected-provider-connect-completed"), "the landed exchange lands its audit row despite the transport-local emit failure");
});

test("ac-2 (PORCH-329): the authorize tab's completion is not the state's only observer — the hosted callback's completion rides the SAME event fan-out (every connected client updates the same way), and the branded terminal renders at the redirect itself, no refresh", async () => {
  const hostedMechanics = {
    ...CONNECTED_PROVIDER_MECHANICS,
    openai: { ...CONNECTED_PROVIDER_MECHANICS.openai, hostedRedirect: true, redirectConstraint: null },
  };
  const connectedEvents = [];
  const { hub, wire } = connectedHub({
    publicOrigin: () => "https://hub.family",
    mechanics: hostedMechanics,
    onConnectedChange: (event) => connectedEvents.push(event),
  });
  const service = hub.mod.connectedProvidersService;
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  const app = express();
  app.use("/agent", hub.mod.api);
  const httpListener = app.listen(0);
  await new Promise((resolve) => httpListener.once("listening", resolve));
  const port = httpListener.address().port;
  try {
    wire.queue.push({ body: { access_token: "openai-access-SECRET", expires_in: 3600 } });
    const response = await fetch(`http://127.0.0.1:${port}/agent/connected-providers/openai/callback?code=authcode_tab&state=${encodeURIComponent(state)}`, { headers: { "x-forwarded-host": "hub.family", "x-forwarded-proto": "https" } });
    const page = await response.text();
    // The tab lands the branded terminal AT THE REDIRECT — the page is the redirect's own target; the tab never reloads anything to see the verdict.
    assert.equal(response.status, 200);
    assert.match(page, /Sign-in complete/);
    assert.match(page, /OpenAI \(Codex\) connection is set up on this hub/);
    // The OTHER observers: the fan-out rode the same completion, exactly once.
    assert.equal(connectedEvents.length, 1, "the completion fans out to every connected client — the sign-in tab is never the state's only observer");
    assert.equal(connectedEvents[0].type, "connected-provider.completed");
    assert.equal(connectedEvents[0].provider, "openai");
    assert.equal((await hub.store.collection("connected_providers").findOne({ provider: "openai" })).state, "connected");
    // The sweep: the fan-out payload carries no token or secret.
    const dump = JSON.stringify(connectedEvents[0]);
    for (const banned of ["SECRET", "secref", "credentialRef", "refreshRef", "access_token", "Bearer "]) {
      assert.ok(!dump.includes(banned), `the fan-out payload carries no ${banned}`);
    }
  } finally {
    httpListener.close();
  }
});
