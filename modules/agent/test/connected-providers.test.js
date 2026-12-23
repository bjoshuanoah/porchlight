// PORCH-305, the December 2026 rework of record, Brian — the Big-3
// connected providers over the REAL services (the real service + route
// verticals; the OAuth wire and the loopback listener are the injected
// seams). The laws under test: xai lands flagged and ships NO flow; the
// openai/anthropic flows ride their published mechanics (cited in
// connected-providers.service.js); tokens live ONLY as
// inference_secrets rows (refs everywhere else, zero token text in any
// surface store); refresh rotates in place and lands its audit row; an
// upstream revocation flips the row "revoked", lands its audit row, and
// refuses plainly to the transport; the guarded removal refuses naming
// every referencing profile and deletes clean when nothing references;
// the discovery scan shows connected endpoints as candidates beside the
// other classes.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { createConnectedOauthProvider } from "../src/index.js";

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

/** The loopback-listener seam: nothing binds; the exchange rides complete({code, state}). */
const fakeListener = async ({ ports, path }) => ({ port: ports[0], url: `http://127.0.0.1:${ports[0]}${path}`, close() {} });

function connectedHub({ admins = [ADMIN], discoverySeam = null } = {}) {
  const wire = makeWire();
  const hub = makeAgentHub({
    admins,
    connectedProvidersSeam: { fetchImpl: wire, listener: fakeListener },
    ...(discoverySeam ? { discoverySeam } : {}),
  });
  return { hub, wire };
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

test("ac-1: xai lands the flagged row — no flow, no endpoint, no invented OAuth — and the audit row names the unverified contract", async () => {
  const { hub, wire } = connectedHub();
  const row = await hub.mod.connectedProvidersService.connect({ actorDid: ADMIN, isAdmin: true, provider: "xai" });
  assert.equal(row.state, "flagged");
  assert.equal(row.endpointRef, null, "no endpoint record: there is nothing to call");
  assert.equal(row.clientId, null);
  assert.match(row.reason, /no local-application OAuth/);
  assert.match(row.reason, /API keys only/);
  assert.deepEqual(row.flags.map((flag) => flag.term), ["oauth-flow"]);
  assert.match(row.flags[0].detail, /docs\.x\.ai/, "the flag cites the published docs");
  // No flow material ever started.
  assert.equal(wire.calls.length, 0, "xai ships NO OAuth flow");
  assert.equal((await hub.store.collection("inference_endpoints").find({})).length, 0);
  assert.equal((await hub.store.collection("inference_secrets").find({})).length, 0);
  const audits = await hub.store.collection("agent_audit").find({});
  const flagged = audits.filter((r) => r.type === "connected-provider-xai-flagged");
  assert.equal(flagged.length, 1);
  assert.match(JSON.stringify(flagged[0].detail), /docs\.x\.ai/);
  // A repeat write re-flags honestly.
  const again = await hub.mod.connectedProvidersService.connect({ actorDid: ADMIN, isAdmin: true, provider: "xai" });
  assert.equal(again.state, "flagged");
  // The honest list renders the flagged row.
  const list = await hub.mod.connectedProvidersService.list({ actorDid: ADMIN, isAdmin: true });
  assert.deepEqual(list.providers.map((provider) => provider.state), ["flagged"]);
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
  assert.deepEqual(endpoints[0].models, [], "an honest zero: no published entitlement list to copy");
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

test("ac-3: the anthropic flow requires the owner's client id and rides the published JSON mechanics", async () => {
  const { hub, wire } = connectedHub();
  await assertDenied(
    await hub.mod.connectedProvidersService.connect({ actorDid: ADMIN, isAdmin: true, provider: "anthropic" }).catch((e) => e),
    "E_VALIDATION",
    /client id/,
  );
  const { started } = await connectAndComplete({
    hub,
    wire,
    provider: "anthropic",
    clientId: "siwc-owner-app",
    tokenBody: { access_token: "anthropic-access-SECRET", refresh_token: "anthropic-refresh-SECRET", expires_in: 3600 },
  });
  const u = new URL(started.authorizeUrl);
  assert.equal(`${u.protocol}//${u.host}${u.pathname}`, "https://auth.claude.com/oauth/authorize");
  assert.equal(u.searchParams.get("client_id"), "siwc-owner-app");
  assert.equal(u.searchParams.get("scope"), "openid email profile offline_access");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.ok(u.searchParams.get("nonce"), "the docs' nonce rides the authorize URL");
  const tokenCall = wire.calls[0];
  assert.ok(tokenCall.url.startsWith("https://auth.claude.com/v1/oauth/token"));
  assert.equal(tokenCall.init.headers["content-type"], "application/json");
  const sentBody = JSON.parse(tokenCall.init.body);
  assert.equal(sentBody.grant_type, "authorization_code");
  assert.equal(sentBody.client_id, "siwc-owner-app");
  assert.ok(sentBody.code_verifier);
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
  assert.equal(wire.calls.length, 2);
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
  const responseCall = wire.calls.find((c) => c.url.startsWith("https://chatgpt.com/backend-api/codex"));
  assert.ok(responseCall, "the call rode the Codex backend address of record");
  assert.equal(responseCall.init.headers.authorization, "Bearer openai-access-SECRET");
  const sentBody = JSON.parse(responseCall.init.body);
  assert.equal(sentBody.instructions, "You are the hub");
  assert.equal(sentBody.model, "gpt-5-codex");
  assert.equal(sentBody.stream, true);
  assert.deepEqual(sentBody.input[0], { type: "message", role: "user", content: [{ type: "input_text", text: "what changed?" }] });
  assert.deepEqual(sentBody.tools, [{ type: "function", name: "read_workspace", description: "Read a workspace file", parameters: { type: "object", properties: { path: { type: "string" } } } }]);
  assert.ok(!JSON.stringify(sentBody).includes("SECRET"));
  // The tool-round re-entry: the synthesized function_call/function_call_output pair rides the same input shape.
  wire.queue.push({ body: { model: "gpt-5-codex", output: [{ type: "message", content: [{ type: "output_text", text: "done" }] }] } });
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
  assert.equal(functionCall.name, "read_workspace");
  assert.equal(functionOutput.call_id, functionCall.call_id);
  assert.equal(functionOutput.output, "the notes");
});

test("ac-2: the transport speaks the published Anthropic Messages wire — request shape, settled text, tool_use projection, and the tool round", async () => {
  const { hub, wire } = connectedHub();
  const { row: _row } = await connectAndComplete({
    hub,
    wire,
    provider: "anthropic",
    clientId: "siwc-owner-app",
    tokenBody: { access_token: "anthropic-access-SECRET", refresh_token: "anthropic-refresh-SECRET", expires_in: 3600 },
  });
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

test("ac-3: the routes stay thin transport — the admin list, the connect write, the flagged xai row, and the guarded removal over the real express vertical", async () => {
  const { hub } = connectedHub();
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const call = async (path, { method = "GET", token = null, body = null } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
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
    // The xai connect route lands the flagged row (POST → return the row).
    const flagResponse = await call("/connected-providers/xai/connect", { method: "POST", token: adminToken, body: {} });
    assert.equal(flagResponse.status, 200);
    assert.equal(flagResponse.body.state, "flagged");
    assert.ok(!flagResponse.body.authorizeUrl, "no flow was ever shipped");
    // The list route renders the flagged row honestly.
    const listResponse = await call("/connected-providers", { token: adminToken });
    assert.equal(listResponse.status, 200);
    assert.equal(listResponse.body.providers[0].provider, "xai");
    assert.equal(listResponse.body.providers[0].state, "flagged");
    // The removal route deletes the flagged row clean (no endpoint to guard).
    const removed = await call("/connected-providers/xai", { method: "DELETE", token: adminToken });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.removed, true);
    const gone = await call("/connected-providers", { token: adminToken });
    assert.deepEqual(gone.body.providers, []);
    // Removing a provider that never connected is a named 404.
    const missing = await call("/connected-providers/openai", { method: "DELETE", token: adminToken });
    assert.equal(missing.status, 404);
  } finally {
    listener.close();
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
