// PORCH-326 — the connected provider's model discovery (Brian, Dec 31, 2026:
// "it doesn't list the models. let's fix that… I KNOW that open AI lists
// available models"). The REAL services over the injected wire: the connect
// completion runs the provider's OWN listing call in the same pass (the
// Codex backend model catalog, cited in connected-providers.service.js),
// the endpoint's model ids fill from exactly what the provider answered,
// a listing that doesn't answer stamps the named "unreachable" state and
// touches nothing (stored ids never drop, never silent), the explicit
// re-run (the retry affordance) re-runs the listing admin-gated, and the
// discovered ids flow into the discovery-led picker candidates in one pass.
// Zero credential material anywhere outside inference_secrets, ever.

import { test } from "node:test";
import assert from "node:assert/strict";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

const ADMIN = "did:porch:admin";

/** The scripted wire: every call lands in .calls; .queue answers in order. */
function makeWire() {
  const calls = [];
  const queue = [];
  const answer = (scripted) => {
    if (scripted.status && scripted.status !== 200) {
      return { ok: false, status: scripted.status, text: async () => JSON.stringify(scripted.body ?? {}), json: async () => scripted.body ?? {}, body: null };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(scripted.body ?? {}), json: async () => scripted.body ?? {}, body: null };
  };
  const wire = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const scripted = queue.shift();
    if (!scripted) return answer({ status: 500, body: { error: "no script for a hub call" } });
    return answer(scripted);
  };
  wire.calls = calls;
  wire.queue = queue;
  return wire;
}

function connectedHub({ discoverySeam = null } = {}) {
  const wire = makeWire();
  const hub = makeAgentHub({
    admins: [ADMIN],
    connectedProvidersSeam: {
      fetchImpl: wire,
      listener: async ({ ports }) => ({ port: ports[0], origin: `http://127.0.0.1:${ports[0]}`, close() {} }),
    },
    ...(discoverySeam ? { discoverySeam } : {}),
  });
  return { hub, wire };
}

/** The connect flow of record driven through complete({code, state}) with the token POST + listing scripted. */
async function connectAndComplete({ hub, wire, tokenBody, listing = null }) {
  const service = hub.mod.connectedProvidersService;
  const started = await service.connect({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  wire.queue.push({ body: tokenBody });
  if (listing) wire.queue.push(listing);
  const state = new URL(started.authorizeUrl).searchParams.get("state");
  return await service.complete({ code: "auth-code", state });
}

/** A scan the picker candidates read (the discovery-led surfaces' one read), with the deployment scan stubbed quiet. */
function quietScan(hub) {
  return hub.mod.discoveryService.scan({ actorDid: ADMIN, isAdmin: true });
}

const CATALOG = {
  models: [
    { slug: "gpt-5-codex", display_name: "GPT-5-Codex", visibility: "list" },
    { slug: "gpt-5-codex-mini", display_name: "GPT-5-Codex mini", visibility: "list" },
    // A row the catalog itself marks non-listable is not a picker candidate.
    { slug: "internal-only", visibility: "hidden" },
  ],
};

test("ac-2: the connect completion lists the provider's served models in the same pass", async () => {
  const { hub, wire } = connectedHub();
  await connectAndComplete({
    hub,
    wire,
    tokenBody: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 },
    listing: { body: CATALOG },
  });

  // The listing call rode the provider's own address + mechanics path with
  // the ONE credential seam's token, and the client_version query.
  const listingCall = wire.calls[1];
  assert.ok(listingCall.url.startsWith("https://chatgpt.com/backend-api/codex/models"), `the Codex catalog path rides: ${listingCall.url}`);
  assert.match(listingCall.url, /client_version=/);
  const listingCallToken = listingCall.init.headers.authorization;
  assert.match(listingCallToken, /^Bearer /);
  assert.equal(listingCallToken, "Bearer openai-access-SECRET");

  // The endpoint row of record carries the provider's listable ids.
  const endpoint = (await hub.store.collection("inference_endpoints").find({}))[0];
  assert.deepEqual(endpoint.models, ["gpt-5-codex", "gpt-5-codex-mini"]);
  assert.equal(endpoint.modelDiscovery.state, "listed");
  assert.equal(endpoint.modelDiscovery.reason, null);
  assert.ok(endpoint.modelDiscovery.at);

  // The audit row of the listing landed, and zero token text anywhere outside inference_secrets.
  assert.ok((await hub.store.collection("agent_audit").find({})).some((r) => r.type === "connected-provider-models-listed"));
  for (const name of ["connected_providers", "inference_endpoints", "agent_audit"]) {
    const dump = JSON.stringify(await hub.store.collection(name).find({}));
    assert.ok(!dump.includes("SECRET"), `${name} carries no token text`);
    assert.ok(!dump.includes("openai-access"), `${name} carries no token fragment`);
  }
  // The endpoint record never carries credential material (refs of the connection, never endpoint text).
  assert.equal(endpoint.credentialRef, null);
});

test("ac-3: the discovered ids flow into the picker candidates in one pass — no endpoint Edit visit required", async () => {
  const { hub, wire } = connectedHub({
    discoverySeam: {
      discoverServices: async () => [],
      probeService: async () => ({ status: "alive", models: [], reason: null, modelCapabilities: {} }),
    },
  });
  await connectAndComplete({
    hub,
    wire,
    tokenBody: { access_token: "openai-access-SECRET", expires_in: 3600 },
    listing: { body: CATALOG },
  });
  const scan = await quietScan(hub);
  const connected = scan.candidates.filter((c) => c.providerClass === "connected-oauth");
  assert.equal(connected.length, 1);
  assert.deepEqual(connected[0].models, ["gpt-5-codex", "gpt-5-codex-mini"], "the provider's own listing rides the candidate as-is");
  assert.equal(connected[0].modelDiscovery.state, "listed");
  assert.equal(connected[0].reason, null);
});

test("ac-4: an unreachable listing stamps the named state and touches nothing else", async () => {
  const { hub, wire } = connectedHub();
  await connectAndComplete({
    hub,
    wire,
    tokenBody: { access_token: "openai-access-SECRET", expires_in: 3600 },
    listing: { status: 500, body: {} },
  });
  const endpoint = (await hub.store.collection("inference_endpoints").find({}))[0];
  assert.deepEqual(endpoint.models, [], "no invented list rides the row");
  assert.equal(endpoint.modelDiscovery.state, "unreachable");
  assert.match(endpoint.modelDiscovery.reason, /did not answer the model listing call \(HTTP 500\)/, "the named state speaks plain language");
  // The connection itself is exactly as connected as the exchange left it.
  const row = (await hub.store.collection("connected_providers").find({}))[0];
  assert.equal(row.state, "connected");
  // A timeout-shaped failure (no listing script: the wire's own 5xx) audits its row too.
  assert.ok((await hub.store.collection("agent_audit").find({})).some((r) => r.type === "connected-provider-models-unreachable"));
});

test("ac-4: a failed re-run keeps every stored id and names the refusal — the manual path stays intact", async () => {
  const { hub, wire } = connectedHub();
  await connectAndComplete({
    hub,
    wire,
    tokenBody: { access_token: "openai-access-SECRET", expires_in: 3600 },
    listing: { body: { models: [{ slug: "gpt-5-codex" }] } },
  });
  const service = hub.mod.connectedProvidersService;
  const endpointId = (await hub.store.collection("inference_endpoints").find({}))[0]._id;
  void endpointId;
  // The manual path of record: the admin's Edit-dialog write (the same
  // endpoint vertical) still lands typed ids on the connected row — a typed
  // list always wins (the standing PORCH-164 law), the manual entry the
  // admin typed is what the row carries.
  const manual = await hub.mod.discoveryService.updateEndpoint({
    actorDid: ADMIN, isAdmin: true,
    endpointId: (await hub.store.collection("inference_endpoints").find({}))[0]._id,
    models: ["hand-typed-id"],
  });
  assert.deepEqual(manual.models, ["hand-typed-id"]);

  // The re-run fails this time — the row keeps exactly what it carried
  // (the failing listing touches nothing, never a silent drop).
  wire.queue.push({ status: 503, body: {} });
  const outcome = await service.rediscoverModels({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  assert.equal(outcome.state, "unreachable");
  assert.match(outcome.reason, /did not answer the model listing call \(HTTP 503\)/);
  const row = (await hub.store.collection("inference_endpoints").find({}))[0];
  assert.deepEqual(row.models, ["hand-typed-id"], "existing stored ids never drop silently");
  assert.equal(row.modelDiscovery.state, "unreachable");
  assert.ok((await hub.store.collection("agent_audit").find({})).some((r) => r.type === "connected-provider-models-unreachable"));
});

test("ac-2/ac-4: the explicit re-run refreshes the list from the provider's own listing, unioned with stored ids", async () => {
  const { hub, wire } = connectedHub();
  await connectAndComplete({
    hub,
    wire,
    tokenBody: { access_token: "openai-access-SECRET", expires_in: 3600 },
    listing: { body: { models: [{ slug: "gpt-5-codex" }] } },
  });
  const service = hub.mod.connectedProvidersService;
  const endpointId = (await hub.store.collection("inference_endpoints").find({}))[0]._id;
  // A manual id lands through the Edit path first.
  await hub.mod.discoveryService.updateEndpoint({ actorDid: ADMIN, isAdmin: true, endpointId, models: ["hand-typed-id"] });
  // The re-run answers a fresh catalog.
  wire.queue.push({ body: { models: [{ slug: "gpt-5-codex" }, { slug: "gpt-5-codex-next" }] } });
  const outcome = await service.rediscoverModels({ actorDid: ADMIN, isAdmin: true, provider: "openai" });
  assert.equal(outcome.state, "listed");
  assert.deepEqual(outcome.models, ["gpt-5-codex", "gpt-5-codex-next", "hand-typed-id"]);
  const row = (await hub.store.collection("inference_endpoints").find({ _id: endpointId }))[0];
  assert.deepEqual(row.models, ["gpt-5-codex", "gpt-5-codex-next", "hand-typed-id"]);
  assert.equal(row.modelDiscovery.state, "listed");
  assert.equal(wire.calls.at(-1).url.startsWith("https://chatgpt.com/backend-api/codex/models"), true);
  assert.match(wire.calls.at(-1).init.headers.authorization, /^Bearer openai-access-SECRET$/, "the re-run rides the ONE credential seam");
});

test("ac-4: the re-run refuses plainly when the connection can't serve one and stays admin-gated", async () => {
  const { hub } = connectedHub();
  const service = hub.mod.connectedProvidersService;
  await assertDenied(
    await service.rediscoverModels({ actorDid: ADMIN, isAdmin: false, provider: "openai" }).catch((e) => e),
    "E_NOT_PERMITTED",
  );
  await assertDenied(
    await service.rediscoverModels({ actorDid: ADMIN, isAdmin: true, provider: "zzz" }).catch((e) => e),
    "E_VALIDATION",
  );
  await assertDenied(
    await service.rediscoverModels({ actorDid: ADMIN, isAdmin: true, provider: "openai" }).catch((e) => e),
    "E_CONNECTED_PROVIDER_NOT_FOUND",
  );
});

test("ac-4: a flagged connection refuses the re-run, naming the reconnect fix (never silent)", async () => {
  const { hub } = connectedHub();
  const service = hub.mod.connectedProvidersService;
  await hub.store.collection("connected_providers").insertOne({
    _id: "conn_openai",
    provider: "openai",
    state: "flagged",
    reason: "seeded-flagged",
    credentialRef: null,
    refreshRef: null,
    expiresAt: null,
    endpointRef: "endpoint_openai",
    flags: [],
    lastRefreshAt: null,
    createdAt: "2026-12-31T00:00:00.000Z",
    createdBy: ADMIN,
    updatedAt: null,
  });
  await assertDenied(
    await service.rediscoverModels({ actorDid: ADMIN, isAdmin: true, provider: "openai" }).catch((e) => e),
    "E_PROVIDER_UNCONFIGURED",
    /flagged — reconnect the provider before running model discovery/,
  );
});

test("ac-5: the whole discovery pass persists zero provider credentials on endpoint or connection records", async () => {
  const { hub, wire } = connectedHub();
  await connectAndComplete({
    hub,
    wire,
    tokenBody: { access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 },
    listing: { body: CATALOG },
  });
  const endpoint = (await hub.store.collection("inference_endpoints").find({}))[0];
  const row = (await hub.store.collection("connected_providers").find({}))[0];
  assert.equal(endpoint.credentialRef, null, "the endpoint record carries no credential ref for the connected class");
  assert.equal(typeof endpoint.models[0], "string", "the endpoint carries the discovered ids of record");
  for (const ref of [row.credentialRef, row.refreshRef]) {
    assert.ok(String(ref).startsWith("secref_"), "the connection carries refs only");
  }
  // The secrets store of record is where the token text lives — nowhere else.
  const secretsDump = JSON.stringify(await hub.store.collection("inference_secrets").find({}));
  assert.match(secretsDump, /openai-access-SECRET/);
  assert.doesNotMatch(JSON.stringify({ endpoint, row }), /SECRET/);
  assert.doesNotMatch(JSON.stringify(await hub.store.collection("agent_audit").find({})), /SECRET/);
});
