// PORCH-162: inference service discovery + member-agent entities over the
// real services and the real express vertical (the api-contract pattern).
//
// Discovery law of record (TS 2 "Inference service discovery"): the scan
// re-checks every disclosed endpoint (a saved service that stops answering
// scans out with the named unreachable state — never silent), merges what is
// reachable on the deployment, and always lists the native runtime; every
// scan lands an audit row. The confirm write turns a picked candidate (or the
// labeled advanced hand-entry) into the endpoint OF RECORD whose REFERENCE
// the profile carries — the address never rides the profile. Member-agent
// entities: creation is a real flow with a member-chosen name, one per
// member, audited, refusals plain.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

import express from "express";

import { defaultProbeService } from "../src/services/discovery.service.js";
import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

const SERVICES = [
  { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Ollama on the deployment host", models: ["glm-5.3", "gemma4:e2b"] },
  { providerClass: "openai-spec", serviceAddress: "http://127.0.0.1:1234", serviceIdentity: null, models: ["gpt-6-mini"] },
];

const seam = {
  discoverServices: async () => SERVICES,
  probeService: async (endpoint) => (endpoint.serviceAddress === "http://127.0.0.1:8080"
    ? { status: "unreachable", models: endpoint.models ?? [], reason: `${endpoint.serviceAddress} did not answer the ${endpoint.providerClass} enumeration call.` }
    : { status: "alive", models: endpoint.models ?? [], reason: null }),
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

test("discovery: the scan lists reachable services with their model lists, and the native runtime always rides", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const scan = await hub.mod.discoveryService.scan({ actorDid: "did:porch:admin", isAdmin: true });
  const classes = scan.candidates.map((candidate) => candidate.providerClass);
  assert.ok(classes.includes("local-server"), "the Ollama-class server rides the candidates");
  assert.ok(classes.includes("openai-spec"), "the OpenAI-spec endpoint rides the candidates");
  assert.ok(classes.includes("native-mlx"), "the hub's own runtime always rides");
  const ollama = scan.candidates.find((candidate) => candidate.providerClass === "local-server");
  assert.deepEqual(ollama.models, ["glm-5.3", "gemma4:e2b"], "model enumeration rides the provider-class protocol");
  assert.equal(scan.unreachable.length, 0);
  assert.equal(ollama.endpointRef, null, "a fresh discovery yields no endpoint reference yet");

  // Every scan lands an audit row.
  const trail = await hub.mod.auditService.list({ limit: 10 });
  assert.ok(trail.rows.some((row) => row.type === "inference-discovery"), "every scan lands an audit row");
});

test("discovery: non-admins refuse, plainly and audited", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  await assertDenied(
        await hub.mod.discoveryService.scan({ actorDid: "did:porch:member", isAdmin: false }).catch((e) => e),
    "E_NOT_PERMITTED",
    /Only the hub admin/,
  );
  const trail = await hub.mod.auditService.list({ limit: 10 });
  const denied = trail.rows.find((row) => row.type === "inference-discovery");
  assert.equal(denied.outcome, "denied", "the refusal is an audit row too");
  await assertDenied(
        await hub.mod.discoveryService.saveCandidate({ actorDid: "did:porch:member", isAdmin: false, providerClass: "local-server", serviceAddress: "http://x" }).catch((e) => e),
    "E_NOT_PERMITTED",
    /Only the hub admin/,
  );
});

test("discovery: a disclosed endpoint that stops answering scans out with the named unreachable state — never silent", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const saved = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "local-server", serviceAddress: "http://127.0.0.1:8080", serviceIdentity: "Was alive", models: ["glm-5.3"],
    source: "discovery",
  });
  assert.match(saved._id, /^endpoint_/);
  const scan = await hub.mod.discoveryService.scan({ actorDid: "did:porch:admin", isAdmin: true });
  const dead = scan.unreachable.find((candidate) => candidate.endpointRef === saved._id);
  assert.ok(dead, "the stopped service stays visible");
  assert.equal(dead.status, "unreachable");
  assert.match(dead.reason, /did not answer/);
  assert.deepEqual(dead.models, ["glm-5.3"], "the last-known model list stays rendered with the state");
  // The alive candidate set dedupes the saved endpoint (one row per service).
  assert.ok(!scan.candidates.some((candidate) => candidate.endpointRef === saved._id));
  // The endpoint of record keeps its identity for the profile system.
  const endpoints = await hub.mod.discoveryService.listEndpoints();
  assert.equal(endpoints.length, 1);
  assert.equal(endpoints[0].source, "discovery");
});

test("discovery: the advanced hand-entry lands the SAME fields, labeled advanced, audited", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  const advanced = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "openai-spec", serviceAddress: "https://api.family-gateway.internal/v1", serviceIdentity: "Gateway", models: [],
    source: "advanced",
  });
  assert.equal(advanced.source, "advanced");
  assert.deepEqual(advanced.models, []);
  const trail = await hub.mod.auditService.list({ limit: 10 });
  const row = trail.rows.find((row) => row.type === "endpoint-disclosed");
  assert.equal(row.detail.source, "advanced", "the advanced disclosure is its own audited row");
});

test("discovery: the confirm write refuses malformed candidates", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], discoverySeam: seam });
  await assertDenied(
        await hub.mod.discoveryService.saveCandidate({ actorDid: "did:porch:admin", isAdmin: true, providerClass: "bogus", serviceAddress: "http://x" }).catch((e) => e),
    "E_VALIDATION",
    /provider class must be one of/,
  );
  await assertDenied(
        await hub.mod.discoveryService.saveCandidate({ actorDid: "did:porch:admin", isAdmin: true, providerClass: "local-server", serviceAddress: "ollama.local" }).catch((e) => e),
    "E_VALIDATION",
    /service address/,
  );
  await assertDenied(
        await hub.mod.discoveryService.saveCandidate({ actorDid: "did:porch:admin", isAdmin: true, providerClass: "native-mlx", serviceAddress: "http://x" }).catch((e) => e),
    "E_VALIDATION",
    /no endpoint address/,
  );
});

test("member agents: the real creation flow — one per member, member-chosen name, audited refusals", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  const created = await hub.mod.memberAgentService.create({ actorDid: "did:porch:alice", name: "  Rosie  " });
  assert.equal(created.name, "Rosie");
  assert.match(created._id, /^magent_/);
  assert.equal((await hub.mod.memberAgentService.forMember("did:porch:alice")).name, "Rosie");

  await assertDenied(
        await hub.mod.memberAgentService.create({ actorDid: "did:porch:alice", name: "Other" }).catch((e) => e),
    "E_AGENT_EXISTS",
    /already have an agent.*Rosie/,
  );
  await assertDenied(
        await hub.mod.memberAgentService.create({ actorDid: "did:porch:bob", name: "  " }).catch((e) => e),
    "E_NAME_REQUIRED",
    /Give your agent a name/,
  );
  // A member cannot create for another member; the admin can.
  await assertDenied(
        await hub.mod.memberAgentService.create({ actorDid: "did:porch:alice", forMemberId: "did:porch:bob", name: "No" }).catch((e) => e),
    "E_NOT_PERMITTED",
    /Only the hub admin/,
  );
  const adminCreated = await hub.mod.memberAgentService.create({ actorDid: "did:porch:admin", isAdmin: true, forMemberId: "did:porch:bob", name: "Bitsy" });
  assert.equal(adminCreated.memberId, "did:porch:bob");

  const trail = await hub.mod.auditService.list({ limit: 10 });
  assert.ok(trail.rows.some((row) => row.type === "agent-created" && row.detail.name === "Rosie"));
});

test("the REST vertical: discovery scan, endpoint confirm, agent naming, and the 409 duplicate refusal", async () => {
  const srv = await startServer();
  try {
    const scan = await call(srv.port, "/discovery/inference", { token: srv.hub.sign("did:porch:admin") });
    assert.equal(scan.status, 200);
    assert.ok(scan.body.candidates.some((candidate) => candidate.providerClass === "local-server"));
    assert.ok(scan.body.candidates.some((candidate) => candidate.providerClass === "native-mlx"));

    const asMember = await call(srv.port, "/discovery/inference", { token: srv.hub.sign("did:porch:member") });
    assert.equal(asMember.status, 403, "non-admins refuse the scan");
    const unsigned = await call(srv.port, "/discovery/inference");
    assert.equal(unsigned.status, 401);

    const confirmed = await call(srv.port, "/discovery/endpoints", {
      method: "POST", token: srv.hub.sign("did:porch:admin"),
      body: { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Ollama", models: ["glm-5.3"], source: "discovery" },
    });
    assert.equal(confirmed.status, 200);
    assert.match(confirmed.body._id, /^endpoint_/);

    const member = srv.hub.sign("did:porch:alice");
    const created = await call(srv.port, "/me/agent", { method: "POST", token: member, body: { name: "Rosie" } });
    assert.equal(created.status, 200);
    assert.equal(created.body.agent.name, "Rosie");

    const duplicate = await call(srv.port, "/me/agent", { method: "POST", token: member, body: { name: "Other" } });
    assert.equal(duplicate.status, 409, "the duplicate refusal rides the module's error mapping");
    assert.equal(duplicate.body.code, "E_AGENT_EXISTS");

    const read = await call(srv.port, "/me/agent", { token: member });
    assert.equal(read.status, 200);
    assert.equal(read.body.agent.name, "Rosie");

    // The member model read carries the agent's chosen name (the top-level
    // surfaces resolve it from this single read).
    const model = await call(srv.port, "/me/model", { token: member });
    assert.equal(model.status, 200);
    assert.equal(model.body.agent.name, "Rosie");

    const nobody = await call(srv.port, "/me/agent", { token: srv.hub.sign("did:porch:carol") });
    assert.equal(nobody.body.agent, null, "an agentless member reads null — the explained state's fact of record");
  } finally {
    srv.close();
  }
});

// PORCH-251, ac-1: capability discovery — at probe time the probe
// interrogates the provider-class protocol for what a discovered MODEL can
// do, the learning rides every discovery result beside the model identity,
// and a model whose protocol reveals nothing declares nothing (honest zero,
// never guessed).

const CAP_SERVICES = [
  { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Ollama on the deployment host", models: ["glm-5.3"], modelCapabilities: { "glm-5.3": ["completion", "vision"] } },
  { providerClass: "openai-spec", serviceAddress: "http://127.0.0.1:1234", serviceIdentity: null, models: ["gpt-6-mini"] },
];

test("capability discovery: the probe learns what the provider's OWN protocol reports — and nothing it doesn't", async () => {
  // A fake Ollama-class server answering its own protocol: /api/tags names
  // two models; /api/show carries the server's own `capabilities` declaration
  // for one and none for the other.
  const seen = [];
  const fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      seen.push({ path: req.url, method: req.method, model: raw ? JSON.parse(raw).model : null });
      if (req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "glm-5.3" }, { name: "gemma4:e2b" }] }));
      } else if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "gpt-6-mini" }] }));
      } else if (req.url === "/api/show") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(raw && JSON.parse(raw).model === "glm-5.3"
          ? { family: "qwen4", capabilities: ["Completion", "vision"] }
          : { family: "gemma3n" }));
      } else {
        res.writeHead(404).end();
      }
    });
  });
  await new Promise((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${fake.address().port}`;
  try {
    const verdict = await defaultProbeService({ providerClass: "local-server", serviceAddress: base, models: [] }, 500);
    assert.equal(verdict.status, "alive");
    assert.deepEqual(verdict.models, ["glm-5.3", "gemma4:e2b"]);
    assert.deepEqual(
      verdict.modelCapabilities,
      { "glm-5.3": ["completion", "vision"] },
      "the learning carries exactly what /api/show declared — the model whose protocol revealed nothing declares nothing (honest zero)",
    );
    assert.ok(
      seen.some((row) => row.path === "/api/show" && row.model === "glm-5.3") && seen.some((row) => row.path === "/api/show" && row.model === "gemma4:e2b"),
      "the learning interrogated each enumerated model over the provider's own protocol",
    );

    // OpenAI-spec: no per-model capability metadata at build — the class
    // learns nothing (an empty learning, never an inference from a name).
    const openai = await defaultProbeService({ providerClass: "openai-spec", serviceAddress: base, models: [] }, 500);
    assert.equal(openai.status, "alive");
    assert.deepEqual(openai.models, ["gpt-6-mini"]);
    assert.deepEqual(openai.modelCapabilities, {}, "a class with no learnable capability metadata declares nothing");
  } finally {
    fake.close();
  }
});

test("capability discovery: the learning rides every discovery result and lands the scan's audit row", async () => {
  let alive = true;
  const hub = makeAgentHub({
    admins: ["did:porch:admin"],
    discoverySeam: {
      discoverServices: async () => CAP_SERVICES,
      probeService: async (endpoint) => (alive
        ? { status: "alive", models: endpoint.models ?? [], reason: null, modelCapabilities: { "glm-5.3": ["completion", "vision"] } }
        : { status: "unreachable", models: endpoint.models ?? [], reason: `${endpoint.serviceAddress} did not answer the ${endpoint.providerClass} enumeration call.` }),
    },
  });
  const saved = await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Ollama", models: ["glm-5.3"], source: "discovery",
  });
  assert.deepEqual(saved.modelCapabilities, { "glm-5.3": ["completion", "vision"] }, "the probe-earned learning persists on the endpoint row of record");

  const scan = await hub.mod.discoveryService.scan({ actorDid: "did:porch:admin", isAdmin: true });
  const ollama = scan.candidates.find((candidate) => candidate.providerClass === "local-server");
  assert.deepEqual(ollama.modelCapabilities, { "glm-5.3": ["completion", "vision"] }, "the alive candidate carries exactly what this probe learned");
  const native = scan.candidates.find((candidate) => candidate.providerClass === "native-mlx");
  assert.deepEqual(native.modelCapabilities, {}, "native introspection at build reports nothing learnable — honest zero");
  const trail = await hub.mod.auditService.list({ limit: 10 });
  const scanRow = trail.rows.find((row) => row.type === "inference-discovery");
  assert.equal(scanRow.detail.learnedCapabilityModels, 1, "the scan's audit row names what the learning covered (one deduped Ollama candidate)");
  const discloseRow = trail.rows.find((row) => row.type === "endpoint-disclosed");
  assert.equal(discloseRow.detail.learnedCapabilityModels, 1, "the disclosure's audit row names the learned models too");

  // The unreachable state keeps the LAST-KNOWN learning beside the
  // last-known model list — never silently cleared, never a fresh guess.
  alive = false;
  const degraded = await hub.mod.discoveryService.scan({ actorDid: "did:porch:admin", isAdmin: true });
  const dead = degraded.unreachable.find((candidate) => candidate.endpointRef === saved._id);
  assert.equal(dead.status, "unreachable");
  assert.deepEqual(dead.modelCapabilities, { "glm-5.3": ["completion", "vision"] }, "the unreachable state keeps the last-known learning");
  assert.deepEqual(dead.models, ["glm-5.3"], "the last-known model list stays too");
});

