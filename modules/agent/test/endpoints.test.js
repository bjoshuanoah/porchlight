// PORCH-164: LLM Settings endpoint management over the REAL services and the
// real express vertical (the api-contract pattern). The ONE endpoint store of
// record: the endpoints section read re-probes and names live state; the add
// flow rides the PORCH-162 confirm write path (source-labeled discovery and
// first-class manual); the provider-class probe's verdict lands on the record
// and renders; an unreachable save is a saved named state, never a refusal;
// an optional credential lands as a secret REFERENCE, never record text; the
// removal guardrail refuses while profiles reference the endpoint (naming
// them, fail closed) and an unreferenced delete is succeeded clean, audited,
// never a cascade.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

const seam = {
  discoverServices: async () => [
    { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Ollama on the deployment host", models: ["glm-5.3"] },
  ],
  probeService: async (endpoint) => {
    if (endpoint.providerClass === "native-mlx") return { status: "alive", models: [], reason: null };
    if (endpoint.serviceAddress === "http://127.0.0.1:9999") {
      return { status: "unreachable", models: endpoint.models ?? [], reason: `${endpoint.serviceAddress} did not answer the ${endpoint.providerClass} enumeration call.` };
    }
    return { status: "alive", models: endpoint.models ?? [], reason: null };
  },
};

async function startServer() {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  return { hub, port, close: () => listener.close() };
}

async function call(port, path, { method = "GET", token = null, body = null } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

test("ac-1: the endpoints section read re-probes and carries name, class, live state, and the hub's verbatim reason (admin-only)", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const alive = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Studio Ollama", models: ["glm-5.3"],
    source: "manual",
  });
  const dead = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "openai-spec", serviceAddress: "http://127.0.0.1:9999", serviceIdentity: "Sleepy gateway", models: [],
    source: "manual",
  });
  const listing = await hub.mod.discoveryService.listEndpointsLive({ actorDid: "did:porch:admin", isAdmin: true });
  const rows = listing.endpoints;
  assert.equal(rows.length, 2, "every endpoint of record renders — discovered and manually added alike");
  const studio = rows.find((row) => row._id === alive._id);
  assert.equal(studio.name, "Studio Ollama");
  assert.equal(studio.providerClass, "local-server");
  assert.equal(studio.state, "alive", "the live verdict rides the read, recomputed by the hub's own probe");
  assert.equal(studio.reason, null);

  const sleepy = rows.find((row) => row._id === dead._id);
  assert.equal(sleepy.state, "unreachable");
  assert.match(sleepy.reason, /http:\/\/127\.0\.0\.1:9999 did not answer the openai-spec enumeration call\./,
    "the hub's verbatim reason rides the unreachable row — never silent, never a stand-in");

  // The address is the admin's view: the read refuses non-admins, audited.
  await assertDenied(
    await hub.mod.discoveryService.listEndpointsLive({ actorDid: "did:porch:member", isAdmin: false }).catch((e) => e),
    "E_NOT_PERMITTED",
    /Only the hub admin/,
  );
  const trail = await hub.mod.auditService.list({ limit: 20 });
  const denied = trail.rows.find((row) => row.type === "endpoint-list");
  assert.equal(denied.outcome, "denied", "the refusal is an audit row too");
});

test("ac-1/ac-4: the REST vertical serves the endpoints section; addresses render to admins only and members refuse", async () => {
  const srv = await startServer();
  try {
    const added = await call(srv.port, "/endpoints", {
      method: "POST", token: srv.hub.sign("did:porch:admin"),
      body: { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Studio Ollama", models: ["glm-5.3"], source: "manual" },
    });
    assert.equal(added.status, 200);

    const asAdmin = await call(srv.port, "/endpoints", { token: srv.hub.sign("did:porch:admin") });
    assert.equal(asAdmin.status, 200);
    const row = asAdmin.body.endpoints.find((candidate) => candidate._id === added.body._id);
    assert.equal(row.serviceAddress, "http://127.0.0.1:11434", "the admin projection carries the address of record");

    const asMember = await call(srv.port, "/endpoints", { token: srv.hub.sign("did:porch:member") });
    assert.equal(asMember.status, 403, "addresses render admin-side only — member reads refuse");
    const unsigned = await call(srv.port, "/endpoints");
    assert.equal(unsigned.status, 401);
  } finally {
    srv.close();
  }
});

test("ac-2: a manual save runs the provider-class probe; an unreachable save lands in the named unreachable state, never refused for being down", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const saved = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "openai-spec", serviceAddress: "http://127.0.0.1:9999", serviceIdentity: "Sleepy gateway", models: ["gpt-6-mini"],
    source: "manual",
  });
  assert.match(saved._id, /^endpoint_/);
  assert.equal(saved.source, "manual", "the first-class manual path labels its rows honestly");
  assert.equal(saved.probe.status, "unreachable", "the save's probe verdict lands on the record");
  assert.match(saved.probe.reason, /did not answer/);
  assert.ok(saved.serviceAddress, "the record carries the admin-typed address");

  const trail = await hub.mod.auditService.list({ limit: 10 });
  const row = trail.rows.find((result) => result.type === "endpoint-disclosed");
  assert.equal(row.detail.source, "manual");
  assert.equal(row.detail.probeStatus, "unreachable", "the save verdict lands its audit row");
  assert.equal(row.detail.credentialSet, false);
});

test("ac-2: native runtime adds carry no address and probe alive", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const saved = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "native-mlx", serviceIdentity: "This hub's own runtime", source: "manual",
  });
  assert.equal(saved.serviceAddress, null);
  assert.equal(saved.probe.status, "alive");
});

test("ac-2: an optional credential lands as a secret reference — the record never carries the text", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const saved = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "openai-spec", serviceAddress: "http://127.0.0.1:1234", serviceIdentity: "Keyed gateway", models: ["gpt-6-mini"],
    source: "manual", credential: "sk-never-keep-me-plaintext-12345",
  });
  assert.ok(saved.credentialRef, "the credential lands as a reference");
  assert.match(saved.credentialRef, /^secref_/);
  const store = await hub.mod.discoveryService.listEndpoints();
  for (const row of store) {
    assert.ok(!JSON.stringify(row).includes("sk-never-keep-me-plaintext-12345"),
      "the endpoint record never carries the credential text");
  }
  const trail = await hub.mod.auditService.list({ limit: 10 });
  for (const row of trail.rows) {
    assert.ok(!JSON.stringify(row).includes("sk-never-keep-me-plaintext-12345"),
      "the audit trail never carries the credential text either");
  }
});

test("ac-2: edits re-probe, carry the verdict, and land their audit row", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const saved = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Studio Ollama", models: ["glm-5.3"],
    source: "manual",
  });
  const edited = await hub.mod.discoveryService.updateEndpoint({
    actorDid: "did:porch:admin", isAdmin: true,
    endpointId: saved._id, name: "Renamed Ollama", serviceAddress: "http://127.0.0.1:9999", models: ["glm-5.3", "gemma4:e2b"],
  });
  assert.equal(edited.name, "Renamed Ollama");
  assert.equal(edited.serviceAddress, "http://127.0.0.1:9999");
  assert.deepEqual(edited.models, ["glm-5.3", "gemma4:e2b"]);
  assert.equal(edited.probe.status, "unreachable", "the edit re-probes and the verdict rides");
  assert.match(edited.probe.reason, /did not answer/);
  assert.ok(edited.serviceAddress, "the edited record still carries the address");
  const trail = await hub.mod.auditService.list({ limit: 10 });
  const row = trail.rows.find((result) => result.type === "endpoint-updated");
  assert.equal(row.detail.endpointId, saved._id);
  assert.equal(row.detail.probeStatus, "unreachable");

  // A native endpoint refuses an attempt to bolt an address on.
  const native = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true, providerClass: "native-mlx", serviceIdentity: "This hub's own runtime", source: "manual",
  });
  await assertDenied(
    await hub.mod.discoveryService.updateEndpoint({
      actorDid: "did:porch:admin", isAdmin: true, endpointId: native._id, serviceAddress: "http://127.0.0.1:11434",
    }).catch((e) => e),
    "E_VALIDATION",
    /no endpoint address/,
  );
  await assertDenied(
    await hub.mod.discoveryService.updateEndpoint({
      actorDid: "did:porch:admin", isAdmin: true, endpointId: "endpoint_missing",
    }).catch((e) => e),
    "E_ENDPOINT_NOT_FOUND",
    /does not exist/,
  );
});

test("ac-3: a referenced delete refuses, names the referencing profiles, fails closed, never cascades", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const endpoint = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Studio Ollama", models: ["glm-5.3"],
    source: "manual",
  });
  await hub.mod.profileService.define({
    actorDid: "did:porch:admin", isAdmin: true,
    name: "Ollama GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: endpoint._id,
  });
  await hub.mod.profileService.define({
    actorDid: "did:porch:admin", isAdmin: true,
    name: "Backup GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: endpoint._id,
  });
  await assertDenied(
    await hub.mod.discoveryService.removeEndpoint({ actorDid: "did:porch:admin", isAdmin: true, endpointId: endpoint._id }).catch((e) => e),
    "E_ENDPOINT_DELETE_REFERENCED",
    /Studio Ollama.*can't be removed.*Ollama GLM, Backup GLM/,
  );
  // Fail closed: the endpoint row survives the refused delete.
  assert.ok((await hub.mod.discoveryService.listEndpoints()).some((row) => row._id === endpoint._id));
  // Never a cascade: both referencing profiles survive intact.
  const profiles = await hub.mod.profileService.adminList();
  assert.equal(profiles.filter((profile) => profile.endpointRef === endpoint._id).length, 2);
  // The refusal is an audit row naming the referencing profiles.
  const trail = await hub.mod.auditService.list({ limit: 10 });
  const denied = trail.rows.find((row) => row.type === "endpoint-deleted");
  assert.equal(denied.outcome, "denied");
  assert.deepEqual(denied.detail.profileNames, ["Ollama GLM", "Backup GLM"]);
});

test("ac-3: an unreferenced delete succeeds clean and is audited", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const endpoint = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "openai-spec", serviceAddress: "http://127.0.0.1:1234", serviceIdentity: "Lonely gateway", models: [],
    source: "manual",
  });
  const removed = await hub.mod.discoveryService.removeEndpoint({ actorDid: "did:porch:admin", isAdmin: true, endpointId: endpoint._id });
  assert.equal(removed.deleted, true);
  assert.ok(!(await hub.mod.discoveryService.listEndpoints()).some((row) => row._id === endpoint._id));
  const trail = await hub.mod.auditService.list({ limit: 10 });
  const recorded = trail.rows.find((row) => row.type === "endpoint-deleted" && row.outcome === "recorded");
  assert.equal(recorded.detail.endpointId, endpoint._id, "the clean delete lands its audit row");
  assert.equal(recorded.detail.name, "Lonely gateway");
});

test("ac-4: stored endpoints render as first-class candidates beside live-scan results; the pick→confirm→profile chain rides one store", async () => {
  const srv = await startServer();
  try {
    const token = srv.hub.sign("did:porch:admin");
    // The manual endpoint of record exists before the scan.
    const manually = await call(srv.port, "/endpoints", {
      method: "POST", token,
      body: { providerClass: "local-server", serviceAddress: "http://10.0.0.5:11434", serviceIdentity: "Basement Ollama", models: ["glm-5.3"], source: "manual" },
    });
    assert.equal(manually.status, 200);

    const scan = await call(srv.port, "/discovery/inference", { token });
    assert.equal(scan.status, 200);
    const stored = scan.body.candidates.find((candidate) => candidate.endpointRef === manually.body._id);
    assert.ok(stored, "the stored endpoint renders as a first-class candidate with its reference");
    assert.equal(stored.serviceIdentity, "Basement Ollama");
    assert.equal(stored.status, "alive");
    const fresh = scan.body.candidates.find((candidate) => candidate.endpointRef === null && candidate.providerClass === "local-server");
    assert.ok(fresh, "a live-scan result renders beside it — one candidates list, no parallel endpoint world");

    // The pick→confirm→profile chain: the endpoint ref the profile carries IS
    // the stored row — one store of record throughout.
    const confirmed = await call(srv.port, "/discovery/endpoints", {
      method: "POST", token,
      body: { providerClass: fresh.providerClass, serviceAddress: fresh.serviceAddress, serviceIdentity: fresh.serviceIdentity, models: fresh.models, source: "discovery" },
    });
    assert.equal(confirmed.status, 200);
    const profile = await call(srv.port, "/profiles", {
      method: "POST", token,
      body: { name: "GLM from discovery", providerClass: fresh.providerClass, modelId: "glm-5.3", endpointRef: confirmed.body._id },
    });
    assert.equal(profile.status, 200);
    assert.equal(profile.body.endpointRef, confirmed.body._id);

    // The referencing delete refuses exactly as the guardrail names it.
    const guarded = await call(srv.port, `/endpoints/${enc(confirmed.body._id)}`, { method: "DELETE", token });
    assert.equal(guarded.status, 409);
    assert.match(guarded.body.error, /GLM from discovery/);
    const clean = await call(srv.port, `/endpoints/${enc(manually.body._id)}`, { method: "DELETE", token });
    assert.equal(clean.status, 200);
    assert.equal(clean.body.deleted, true);
    const after = await call(srv.port, "/endpoints", { token });
    assert.ok(after.body.endpoints.some((row) => row._id === confirmed.body._id), "the referenced endpoint survives");
  } finally {
    srv.close();
  }
});

function enc(value) {
  return encodeURIComponent(value);
}

// ---- PORCH-164 amendment (Brian's Nov 29 report: "in one breath it's
// reachable, in another it's getting a 401") — the dead secref. The probe
// and the model call now ride the SAME stored credential, the probe NAMES
// auth refusals, and a typed credential is kept in the hub's secret store
// of record as a resolvable reference. The real default probe is exercised
// against a live local credential-gated server — no probe seam here. ----

import http from "node:http";
import { InferenceDiscoveryService } from "../src/services/discovery.service.js";

test("ac-2 amendment: the save probe rides the typed credential, names an auth verdict (never 'reachable' while the model call would 401), and the secret lands in the hub's credential store of record", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  const seen = [];
  const gated = {
    url: null,
    server: http.createServer((req, res) => {
      seen.push({ path: req.url, auth: req.headers.authorization ?? null });
      if (req.headers.authorization !== "Bearer ollama-cloud-key-12345") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "qwen3.8" }, { name: "glm-5.3-flash" }] }));
    }),
  };
  await new Promise((resolve) => gated.server.listen(0, "127.0.0.1", resolve));
  gated.url = `http://127.0.0.1:${gated.server.address().port}`;
  try {
    // The unauthenticated save: the hub NAMES the 401 instead of lying "alive".
    const refused = await hub.mod.discoveryService.saveCandidate({
      actorDid: "did:porch:admin", isAdmin: true,
      providerClass: "local-server", serviceAddress: gated.url, serviceIdentity: "Ollama Cloud", models: [],
      source: "manual",
    });
    assert.equal(refused.probe.status, "unreachable");
    assert.match(refused.probe.reason, /HTTP 401/, "the verdict names the auth refusal verbatim");
    assert.match(refused.probe.reason, /wants a credential/, "an uncredentialed refusal says what to do, in plain language");

    // One endpoint of record per class+address: the refused row moves out of
    // the way before the credentialed save rides the same address again.
    await hub.mod.discoveryService.removeEndpoint({ actorDid: "did:porch:admin", isAdmin: true, endpointId: refused._id });

    // The credentialed save: the probe rides the typed key, the verdict is
    // honest "alive", and the enumeration fills the typed-empty model list —
    // the admin never re-types what the endpoint itself just named.
    const saved = await hub.mod.discoveryService.saveCandidate({
      actorDid: "did:porch:admin", isAdmin: true,
      providerClass: "local-server", serviceAddress: gated.url, serviceIdentity: "Ollama Cloud", models: [],
      source: "manual", credential: "ollama-cloud-key-12345",
    });
    assert.equal(saved.probe.status, "alive");
    assert.equal(saved.probe.reason, null);
    assert.deepEqual(saved.models, ["qwen3.8", "glm-5.3-flash"]);
    assert.deepEqual(
      seen.filter((row) => row.path === "/api/tags"),
      [{ path: "/api/tags", auth: null }, { path: "/api/tags", auth: "Bearer ollama-cloud-key-12345" }],
      "the probe sends the SAME credential inference will send",
    );
    // The capability learning rides the provider's own protocol after the
    // enumeration — under the same credential law.
    assert.deepEqual(
      seen.filter((row) => row.path === "/api/show").map((row) => row.auth),
      ["Bearer ollama-cloud-key-12345", "Bearer ollama-cloud-key-12345"],
      "the /api/show capability learning rides the stored credential too",
    );

    // Secret-law sweep: the text lives ONLY in the credential store of
    // record, keyed by the ref the endpoint row carries — the endpoint
    // record, the admin projection, and the audit trail never carry it.
    assert.match(saved.credentialRef, /^secref_/);
    const secretRow = await hub.store.collection("inference_secrets").findOne({ _id: saved.credentialRef });
    assert.equal(secretRow.credential, "ollama-cloud-key-12345", "the credential store of record holds the text");
    const sweep = JSON.stringify(await hub.mod.discoveryService.listEndpoints())
      + JSON.stringify(await hub.mod.discoveryService.listEndpointsLive({ actorDid: "did:porch:admin", isAdmin: true }))
      + JSON.stringify(await hub.mod.auditService.list({ limit: 50 }));
    assert.ok(!sweep.includes("ollama-cloud-key-12345"), "the credential text renders nowhere");

    // The model call resolves the SAME ref through the SAME store: the
    // authorization header rides the resolved text.
    const { createHubInferenceProviders } = await import("../src/index.js");
    const captured = [];
    const providers = createHubInferenceProviders({
      endpoints: hub.store.collection("inference_endpoints"),
      secrets: hub.store.collection("inference_secrets"),
      fetchImpl: async (url, init) => {
        captured.push({ url: String(url), auth: init.headers.authorization ?? null });
        return new Response(JSON.stringify({ message: { content: "hi" }, done: true }), { headers: { "content-type": "application/json" } });
      },
    });
    await providers["local-server"].complete({ endpointRef: saved._id, modelId: "qwen3.8", messages: [{ role: "user", content: "hi" }] });
    assert.equal(captured.at(-1).auth, "Bearer ollama-cloud-key-12345", "inference sends the stored credential");
    assert.ok(captured.at(-1).url.startsWith(gated.url), "the model call goes to the address of record");

    // A credential that resolves to nothing refuses BEFORE the call — never
    // a guaranteed endpoint 401 dressed as "reachable" again.
    await hub.store.collection("inference_secrets").deleteOne({ _id: saved.credentialRef });
    const outcome = await providers["local-server"]
      .complete({ endpointRef: saved._id, modelId: "qwen3.8", messages: [] })
      .then(() => null, (error) => error);
    assert.ok(outcome instanceof Error, "the unresolvable credential refuses the call");
    assert.equal(
      outcome.message,
      "The endpoint behind this profile has a stored credential the hub cannot resolve — the hub admin needs to re-save the credential in LLM Settings.",
    );
  } finally {
    gated.server.close();
  }
});

test("ac-2 amendment: an endpoint whose stored credential is rejected probes unreachable NAMING the rejection; edits rotate the secret; deletes purge its credential rows; a hub with no credential store refuses credentialed saves fail-closed", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  const gated = {
    server: http.createServer((req, res) => {
      const auth = req.headers.authorization ?? "";
      if (auth === "Bearer stale-key") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "qwen3.8" }] }));
    }),
  };
  await new Promise((resolve) => gated.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${gated.server.address().port}`;
  try {
    const saved = await hub.mod.discoveryService.saveCandidate({
      actorDid: "did:porch:admin", isAdmin: true,
      providerClass: "local-server", serviceAddress: url, serviceIdentity: "Ollama Cloud", models: [],
      source: "manual", credential: "stale-key",
    });
    assert.equal(saved.probe.status, "unreachable");
    assert.match(saved.probe.reason, /HTTP 401/, "the stale-credential verdict names the rejection verbatim");
    assert.match(saved.probe.reason, /stored credential was rejected/, "and directs the admin to the Edit dialog");
    const listing = await hub.mod.discoveryService.listEndpointsLive({ actorDid: "did:porch:admin", isAdmin: true });
    const row = listing.endpoints.find((endpoint) => endpoint._id === saved._id);
    assert.equal(row.state, "unreachable", "the section renders the honest state, not the unauthenticated 'reachable' lie");
    assert.match(row.reason, /stored credential was rejected/, "the section carries the verbatim auth reason");

    // The edit rotates the secret: the fresh ref resolves to the new text,
    // the superseded ref's row is purged, and the verdict is "alive".
    const rotated = await hub.mod.discoveryService.updateEndpoint({
      actorDid: "did:porch:admin", isAdmin: true, endpointId: saved._id, credential: "fresh-key",
    });
    assert.notEqual(rotated.credentialRef, saved.credentialRef);
    assert.equal(rotated.probe.status, "alive");
    assert.deepEqual(rotated.models, ["qwen3.8"], "an edit leaving the model list empty takes the enumeration the probe just earned");
    const secretsStore = hub.store.collection("inference_secrets");
    assert.equal(await secretsStore.findOne({ _id: saved.credentialRef }), null, "the superseded credential text outlives nothing");
    assert.equal((await secretsStore.findOne({ _id: rotated.credentialRef })).credential, "fresh-key");

    // An unreferenced delete stays clean AND purges the endpoint's own
    // credential rows (never the profile cascade — that guardrail is above).
    const removed = await hub.mod.discoveryService.removeEndpoint({ actorDid: "did:porch:admin", isAdmin: true, endpointId: saved._id });
    assert.equal(removed.deleted, true);
    assert.equal(await secretsStore.findOne({ _id: rotated.credentialRef }), null, "the removed endpoint's credential rows go with it");
    assert.equal((await hub.mod.auditService.list({ limit: 50 })).rows.filter((entry) => entry.type === "endpoint-deleted").length, 1, "the delete is audited once");

    // Fail closed: a hub with NO credential store mounted refuses a
    // credentialed save in plain language rather than minting a dead ref —
    // exactly the defect the amendment fixes (the text discarded at the
    // door, the ref unresolvable forever).
    const bare = new InferenceDiscoveryService(
      hub.store.collection("inference_endpoints"),
      hub.mod.auditService,
      {},
      () => new Date().toISOString(),
      null,
      null,
    );
    const refused = await bare.saveCandidate({
      actorDid: "did:porch:admin", isAdmin: true,
      providerClass: "local-server", serviceAddress: url, serviceIdentity: "Ollama Cloud", models: [],
      source: "manual", credential: "some-key",
    }).catch((error) => error);
    await assertDenied(refused, "E_VALIDATION", /no credential store mounted/);
  } finally {
    gated.server.close();
  }
});

// PORCH-251, ac-1/ac-3: the probe earns its capability learning over the
// provider's OWN protocol (Ollama-class POST /api/show) against a live
// per-class wire — nothing guessed from names. The learning persists on the
// endpoint row of record, rides the LLM Settings read, and an edit that
// re-probes an honest-zero protocol never invents a capability.
test("ac: the probe's capability learning persists on the endpoint of record and rides the live read", async () => {
  // A live Ollama-class wire: /api/tags names two models; /api/show declares
  // capabilities for one and reveals nothing for the other.
  const fake = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const model = raw ? JSON.parse(raw).model : null;
      if (req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "glm-5.3" }, { name: "gemma4:e2b" }] }));
      } else if (req.url === "/api/show") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(model === "glm-5.3" ? { capabilities: ["completion", "vision"] } : {}));
      } else {
        res.writeHead(404).end();
      }
    });
  });
  await new Promise((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${fake.address().port}`;
  try {
    const hub = makeAgentHub({ admins: ["did:porch:admin"] });
    const saved = await hub.mod.discoveryService.saveCandidate({
      actorDid: "did:porch:admin", isAdmin: true,
      providerClass: "local-server", serviceAddress: base, models: [], source: "manual",
    });
    assert.deepEqual(saved.models, ["glm-5.3", "gemma4:e2b"], "the enumeration the save probe earned fills the typed-empty list");
    assert.deepEqual(
      saved.modelCapabilities,
      { "glm-5.3": ["completion", "vision"] },
      "the learning persists from the provider's own /api/show declaration — the model that revealed nothing stays an honest zero",
    );

    const live = await hub.mod.discoveryService.listEndpointsLive({ actorDid: "did:porch:admin", isAdmin: true });
    assert.deepEqual(live.endpoints[0].modelCapabilities, { "glm-5.3": ["completion", "vision"] }, "the LLM Settings read carries the last-known learning");

    // An edit re-probes; the learning refreshes from the same protocol.
    const edited = await hub.mod.discoveryService.updateEndpoint({ actorDid: "did:porch:admin", isAdmin: true, endpointId: saved._id, name: "Ollama" });
    assert.deepEqual(edited.modelCapabilities, { "glm-5.3": ["completion", "vision"] }, "the edit re-earns the learning over the same protocol");
  } finally {
    fake.close();
  }
});
