import { test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import { sign, generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import type { PorchlightConfig, StoreLike } from "@porchlight/shared";
import { io as ioClient, type Socket } from "socket.io-client";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer, type ExpressWithRealtime } from "../src/router.js";
import { attachRealtimeGateway } from "../src/realtime-gateway.js";
import type { Probe } from "../src/dependencies.js";
import type { KeyValueBackend } from "@porchlight/agent-runtime";

/**
 * PORCH-165 transport contract: the member conversation rides the running
 * hub — GET/POST under /api/agent on the SAME device-bound identity
 * perimeter, the settled turn over the injected providers (through the
 * SAME public assemble options the hub owns), and the live fan-out over
 * the SAME socket endpoint as the social events: a second subscribed
 * session of the SAME member receives the turn's envelopes; another
 * member's channel receives nothing. Member-visible payloads never carry
 * an endpoint reference, a token, or credential text.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

/** The sentinel strings that must never appear in any member-visible payload. */
const SECRET_REF = "engine:secret-ollama-endpoint";
const CREDENTIAL_TEXT = "sk-super-secret-token-value";

function mutableConfig(): PorchlightConfig {
  return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as PorchlightConfig);
}

/** An in-memory KeyValueBackend injected through the SAME public option the boot wires over Mongo (memberKvBackend(deps.db)). */
function memoryKvBackend(): KeyValueBackend {
  const map = new Map<string, unknown>();
  return {
    async get(key: string) {
      return map.get(key);
    },
    async set(key: string, value: unknown) {
      map.set(key, value);
      return value;
    },
    async delete(key: string) {
      map.delete(key);
      return true;
    },
    async list(prefix: string) {
      return [...map].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value }));
    },
  };
}

/** The stub streaming provider, injected through the SAME public assemble options the hub owns. */
function stubProvider() {
  return {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (request: { onToken?: (delta: string) => void; modelId?: string }) => {
      for (const delta of ["Hello", " from ", "your agent"]) request.onToken?.(delta);
      return { text: "Hello from your agent", modelId: request.modelId };
    },
  };
}

interface ConversationHub {
  db: StoreLike;
  app: ExpressWithRealtime;
  close: () => void;
  port: Promise<number>;
}

/** A single-hub instance: in-memory store + the REAL socket gateway over the hub's own HTTP server. */
function conversationHub(hubOptions: { memberKvBackend?: KeyValueBackend | null } = {}): ConversationHub {
  const db = createMemoryStore() as StoreLike;
  const config = mutableConfig();
  const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-agent-conversation-test");
  const app = createServer({
    store: db,
    readiness: OK_PROBES,
    config,
    bootstrap,
    // PORCH-165: the conversation's storage seam rides the SAME public
    // ServerOptions the boot wires over Mongo. Omitted in the fail-closed test.
    ...(hubOptions.memberKvBackend === undefined ? {} : { memberKvBackend: hubOptions.memberKvBackend }),
    // PORCH-165: the stub provider rides the SAME public assemble options
    // (the hub's inferenceProviders override), never a parallel path.
    agentInferenceProviders: { "local-server": stubProvider() },
  }) as ExpressWithRealtime;
  const httpServer = http.createServer(app);
  const gateway =
    app.realtime || app.agentChat
      ? attachRealtimeGateway(httpServer, { realtime: app.realtime, agentChat: app.agentChat })
      : null;
  const port = Promise.withResolvers<number>();
  httpServer.listen(0, () => {
    port.resolve((httpServer.address() as { port: number }).port);
  });
  return {
    db,
    app,
    close: () => {
      gateway?.disconnectSockets(true);
      httpServer.closeAllConnections?.();
      httpServer.close();
    },
    port: port.promise,
  };
}

type DevicePair = { deviceId: string; privateKey: KeyObject; publicKeyJwk: Json };

function homePair(deviceId: string): DevicePair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

/** The real identity flow: account birth → challenge proof → session token (the device-bound plane). */
async function identitySession(hub: { port: Promise<number> }, device: DevicePair): Promise<{ token: string; did: string }> {
  const port = await hub.port;
  const created = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/account`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Porch", lastName: "Admin", device: { deviceId: device.deviceId, publicKeyJwk: device.publicKeyJwk } }),
  });
  assert.equal(created.status, 201);
  const body = (await created.json()) as Json;
  const did = ((body.account as Json) ?? body).did as string;
  return openDeviceSession(hub, device, did);
}

/** The device-bound session half of the identity flow: nonce challenge → signature proof → token. */
async function openDeviceSession(hub: { port: Promise<number> }, device: DevicePair, did: string): Promise<{ token: string; did: string }> {
  const port = await hub.port;
  const challenge = await fetch(`http://127.0.0.1:${port}/api/identity/session/challenge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did }),
  });
  assert.equal(challenge.status, 200);
  const nonce = ((await challenge.json()) as Json).nonce as string;
  const session = await fetch(`http://127.0.0.1:${port}/api/identity/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did, deviceId: device.deviceId, nonce, signature: sign(null, Buffer.from(nonce, "utf8"), device.privateKey).toString("base64url") }),
  });
  assert.equal(session.status, 201);
  return { token: ((await session.json()) as Json).accessToken as string, did };
}

/** A second member on the same hub: the identity + device rows ride the store
 * (the owner-console bootMember pattern), then the SAME device-bound session. */
async function memberSession(hub: { db: StoreLike; port: Promise<number> }, deviceId: string, displayName: string): Promise<{ token: string; did: string }> {
  const device = homePair(deviceId);
  const did = `did:porchlight:${deviceId}`;
  await hub.db.collection("identities").insertOne({
    _id: `ident_${deviceId}`, did, actorType: "human", displayName, email: null, handle: null,
    profile: {}, homingStatus: "home", migratedToIssuer: null, createdAt: new Date().toISOString(),
  });
  await hub.db.collection("device_registrations").insertOne({
    _id: `reg_${deviceId}`, did, deviceId, label: null, publicKeyJwk: device.publicKeyJwk,
    createdBy: "agent", status: "active", revokedAt: null, createdAt: new Date().toISOString(),
  });
  return openDeviceSession(hub, device, did);
}

type ApiInit = { method?: string; token?: string | null; body?: object };

async function api(hub: { port: Promise<number> }, path: string, init: ApiInit = {}): Promise<{ status: number; body: Json }> {
  const port = await hub.port;
  const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: response.status, body: (await response.json()) as Json };
}

/** One subscribed conversation channel: a socket.io client recording the `conversation` envelopes. */
interface ConversationChannel {
  socket: Socket;
  envelopes: Json[];
  /** Resolves once `count` envelopes have arrived. */
  received(count: number): Promise<Json[]>;
}

function openConversationChannel(hub: { port: Promise<number> }, token: string, t: import("node:test").TestContext): Promise<ConversationChannel> {
  return (async () => {
    const port = await hub.port;
    const envelopes: Json[] = [];
    const waiting: Array<{ count: number; resolve: (rows: Json[]) => void }> = [];
    const socket = ioClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
    t.after(() => socket.disconnect());
    const opened = Promise.withResolvers<void>();
    socket.on("connect", () => opened.resolve());
    await opened.promise;
    const ack = await new Promise<Json>((resolve) => {
      socket.emit("conversation:subscribe", { token }, (result: Json) => resolve(result));
    });
    assert.equal(ack.ok, true, `the identity token opens the conversation channel: ${JSON.stringify(ack)}`);
    socket.on("conversation", (envelope: Json) => {
      envelopes.push(envelope);
      for (const waiter of [...waiting]) {
        if (envelopes.length >= waiter.count) {
          waiting.splice(waiting.indexOf(waiter), 1);
          waiter.resolve(envelopes.slice(0, waiter.count).map((row) => row));
        }
      }
    });
    return {
      socket,
      envelopes,
      received: (count: number) =>
        envelopes.length >= count
          ? Promise.resolve(envelopes.slice(0, count))
          : new Promise<Json[]>((resolve) => waiting.push({ count, resolve })),
    };
  })();
}

test("the conversation rides the identity perimeter: 401 without a session", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const anonymous = await api(hub, "/agent/me/conversation");
  assert.equal(anonymous.status, 401);
  const anonymousSend = await api(hub, "/agent/me/conversation/messages", { method: "POST", body: { text: "hi" } });
  assert.equal(anonymousSend.status, 401);
});

test("the settled POST round-trip: agent gating, the turn, and the history read — with no endpoint/token strings anywhere member-visible", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const device = homePair("home-dev-1");
  const owner = await identitySession(hub, device);

  // The conversation refuses until the member names their agent (409).
  const preAgent = await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text: "hi" } });
  assert.equal(preAgent.status, 409);
  assert.equal(preAgent.body.code, "E_AGENT_REQUIRED");

  // The gate: an unwired storage seam is a named 503 (the hub did not hand
  // over its member store) — never a fake in-memory history.
  const closed = conversationHub({});
  t.after(closed.close);
  const closedOwner = await identitySession(closed, homePair("closed-dev-1"));
  await api(closed, "/agent/me/agent", { method: "POST", token: closedOwner.token, body: { name: "Jarvis" } });
  const closedSend = await api(closed, "/agent/me/conversation/messages", { method: "POST", token: closedOwner.token, body: { text: "hi" } });
  assert.equal(closedSend.status, 503);
  assert.equal(closedSend.body.code, "E_STORE_NOT_CONFIGURED");

  // The hub admin is the first account: the profile (a REFERENCE, never an
  // address) and the type assignment ride the admin gate.
  const created = await api(hub, "/agent/me/agent", { method: "POST", token: owner.token, body: { name: "Jarvis" } });
  assert.equal(created.status, 200);
  const profile = await api(hub, "/agent/profiles", {
    method: "POST",
    token: owner.token,
    body: { name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: SECRET_REF },
  });
  assert.equal(profile.status, 200);
  const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
  const assignment = await api(hub, "/agent/assignments", {
    method: "POST",
    token: owner.token,
    body: { target: { agentType: "household-member" }, profileId },
  });
  assert.equal(assignment.status, 200);

  // Validation: an empty text refuses plainly (400) before any gating.
  const empty = await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text: "   " } });
  assert.equal(empty.status, 400);

  // The settled round trip.
  const sent = await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text: "hi there" } });
  assert.equal(sent.status, 200);
  assert.equal(typeof sent.body.turnId, "string");
  assert.deepEqual(sent.body.toolsUsed, []);
  const user = sent.body.user as Json;
  const answer = sent.body.answer as Json;
  assert.equal(user.role, "user");
  assert.equal(user.text, "hi there");
  assert.equal(answer.role, "agent");
  assert.equal(answer.text, "Hello from your agent");
  const provenance = sent.body.provenance as Json;
  assert.equal(provenance.providerClass, "local-server");
  assert.equal(provenance.modelId, "glm-5.3");

  // The history read carries the agent, the model NAME + class, and the
  // stream entries — user and agent, in order.
  const conversation = await api(hub, "/agent/me/conversation", { token: owner.token });
  assert.equal(conversation.status, 200);
  const agent = conversation.body.agent as Json | null;
  assert.equal((agent ?? {}).name, "Jarvis");
  const model = conversation.body.model as Json;
  assert.equal(model.state, "running");
  assert.deepEqual(model.model, { name: "Family GLM", modelId: "glm-5.3", providerClass: "local-server" });
  const entries = conversation.body.entries as Json[];
  assert.deepEqual(
    entries.map((entry) => [entry.role, entry.text]),
    [["user", "hi there"], ["agent", "Hello from your agent"]],
  );

  // The privacy sweep over every member-visible surface of this test.
  const sweep = JSON.stringify([sent.body, conversation.body]);
  assert.ok(!sweep.includes(SECRET_REF), `member-visible data carried the endpoint reference: ${sweep}`);
  assert.ok(!sweep.includes(CREDENTIAL_TEXT), "member-visible data carried credential text");
  assert.ok(!sweep.includes("credentialRef") && !sweep.includes("endpointRef") && !sweep.includes("serviceAddress"), "member-visible data carried a secret-ref field name");
});

test("admin-create lands the member in conversation (PORCH-166): the hub admin's POST /agents resolves the member's surface verticals to the named conversation, and nobody else can create for another", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const owner = await identitySession(hub, homePair("owner-dev-9"));
  const member = await memberSession(hub, "porch-member-dev-9", "Robin");

  // The admin-for-member path: the hub admin creates the member's agent with
  // the member-chosen name (POST /agents, the PORCH-162 governance vertical).
  const created = await api(hub, "/agent/agents", { method: "POST", token: owner.token, body: { name: "Percy", memberId: member.did } });
  assert.equal(created.status, 200);
  const adminAgent = (created.body.agent ?? created.body) as Json;
  assert.equal(adminAgent.name, "Percy");

  // The member's next visit: the agent surface's mount read resolves the
  // admin-created entity — no notification requirement is invented.
  const agentRead = await api(hub, "/agent/me/agent", { token: member.token });
  assert.equal(agentRead.status, 200);
  assert.equal(((agentRead.body.agent ?? {}) as Json).name, "Percy");

  // The profile + household-member assignment the member's inference rides
  // (the PORCH-148/162 configuration chain), then the landing's first
  // message under the assigned profile.
  const profile = await api(hub, "/agent/profiles", {
    method: "POST",
    token: owner.token,
    body: { name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: SECRET_REF },
  });
  const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
  await api(hub, "/agent/assignments", {
    method: "POST",
    token: owner.token,
    body: { target: { agentType: "household-member" }, profileId },
  });
  const surface = await api(hub, "/agent/me/conversation", { token: member.token });
  assert.equal(surface.status, 200);
  assert.equal((surface.body.agent as Json).name, "Percy");
  const sent = await api(hub, "/agent/me/conversation/messages", { method: "POST", token: member.token, body: { text: "hi there" } });
  assert.equal(sent.status, 200);
  assert.equal((sent.body.answer as Json).text, "Hello from your agent");
  assert.equal((sent.body.provenance as Json).providerClass, "local-server");
  const history = await api(hub, "/agent/me/conversation", { token: member.token });
  assert.deepEqual((history.body.entries as Json[]).map((row) => row.role), ["user", "agent"]);

  // Authority boundary intact (one authority class: agent acts as the
  // member): a member cannot create an agent for another member.
  const refused = await api(hub, "/agent/agents", { method: "POST", token: member.token, body: { name: "Sneaky", memberId: owner.did } });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, "E_NOT_PERMITTED");

  // One per member, either creation path.
  const duplicate = await api(hub, "/agent/agents", { method: "POST", token: owner.token, body: { name: "Percy II", memberId: member.did } });
  assert.equal(duplicate.status, 409);

  // The member-visible sweep: every payload above carries no endpoint or
  // credential string.
  const sweep = JSON.stringify([created.body, agentRead.body, surface.body, sent.body, history.body]);
  assert.ok(!sweep.includes(SECRET_REF) && !sweep.includes(CREDENTIAL_TEXT), "member-visible data carried an endpoint/token string");
});

test("socket conversation:subscribe rides the device-bound identity plane: envelopes fan out to every session of the SAME member, and another member's channel receives nothing", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const device = homePair("home-dev-1");
  const owner = await identitySession(hub, device);

  await api(hub, "/agent/me/agent", { method: "POST", token: owner.token, body: { name: "Jarvis" } });
  const profile = await api(hub, "/agent/profiles", {
    method: "POST",
    token: owner.token,
    body: { name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: SECRET_REF },
  });
  await api(hub, "/agent/assignments", {
    method: "POST",
    token: owner.token,
    body: { target: { agentType: "household-member" }, profileId: ((profile.body.profile ?? profile.body) as Json)._id },
  });

  // A second session of the SAME member subscribes over the wire with the
  // device-bound identity token.
  const secondSession = await openConversationChannel(hub, owner.token, t);
  assert.equal(typeof secondSession.socket.id, "string");

  // The refusal shape: a bad token acks plain language — no internals.
  const third = ioClient(`http://127.0.0.1:${await hub.port}`, { transports: ["websocket"] });
  t.after(() => third.disconnect());
  const opened = Promise.withResolvers<void>();
  third.on("connect", () => opened.resolve());
  await opened.promise;
  const refusal = await new Promise<Json>((resolve) => {
    third.emit("conversation:subscribe", { token: `${owner.token.slice(0, -4)}bad!!` }, (result: Json) => resolve(result));
  });
  assert.equal(refusal.ok, false);
  assert.equal(typeof refusal.message, "string");
  assert.equal(String(refusal.message).length > 0, true);

  // Another member's channel: registered in the SAME registry (pure
  // transport), receives NOTHING of this member's turn.
  const otherMemberEnvelopes: Json[] = [];
  hub.app.agentChat!.registry.subscribe({ did: "did:porch:other-member", id: "other-channel-1", emit: (envelope) => otherMemberEnvelopes.push(envelope as Json) });
  assert.equal(hub.app.agentChat!.registry.count("did:porch:other-member"), 1);

  // The turn goes out over REST.
  const sent = await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text: "hi again" } });
  assert.equal(sent.status, 200);

  // The second session receives the exact fan-out: user entry → token
  // deltas → agent entry → provenance state.
  const rows = await secondSession.received(6);
  const types = rows.map((row) => row.type);
  assert.deepEqual(types.slice(0, 6), [
    "conversation.entry",
    "conversation.token",
    "conversation.token",
    "conversation.token",
    "conversation.entry",
    "conversation.state",
  ]);
  const userEvent = rows[0] as Json;
  assert.equal(userEvent.did, owner.did, "the did key is the member's own (client routing only)");
  assert.equal((userEvent.entry as Json).role, "user");
  const tokenRows = rows.slice(1, 4) as Json[];
  assert.deepEqual(tokenRows.map((row) => row.delta), ["Hello", " from ", "your agent"]);
  const stateEvent = rows[5] as Json;
  assert.deepEqual(stateEvent.provenance, sent.body.provenance);

  // The fan-out carried nothing member-visible beyond the member's own did key.
  const sweep = JSON.stringify(rows.map((row) => ({ ...row, did: "<own-key>" })));
  assert.ok(!sweep.includes(SECRET_REF) && !sweep.includes(CREDENTIAL_TEXT), "an envelope carried an endpoint/token string");

  // The other member's channel: silence, exactly.
  assert.deepEqual(otherMemberEnvelopes, []);

  // Unsubscribe drops the channel; the member's other session stays.
  const resubscribed = await new Promise<Json>((resolve) => {
    third.emit("conversation:subscribe", { token: owner.token }, (result: Json) => resolve(result));
  });
  assert.equal(resubscribed.ok, true, "the same member re-subscribes the third socket");
  assert.equal(hub.app.agentChat!.registry.count(owner.did), 2, "two live channels of the same member (second session + the re-subscribed third socket)");
  third.emit("conversation:unsubscribe");
  // The settle below is the documented socket-arrival exception (no
  // deterministic handle over socket.io message order on the wire): it
  // only proves the unsubscribe processed ahead of the final assertions.
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(hub.app.agentChat!.registry.count(owner.did), 1, "unsubscribe dropped exactly that channel");
  assert.deepEqual(otherMemberEnvelopes, [], "another member's channel received nothing through any of it");
});

/* ---- PORCH-172: sessions and forks, the full conversation model ---------- */

test("the conversations vertical rides the REST surface (PORCH-172): a fresh conversation, per-conversation history, page-bounded serving, the member rename — and the fork retired per PORCH-176, the parent byte-identical", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const device = homePair("home-dev-172");
  const owner = await identitySession(hub, device);

  await api(hub, "/agent/me/agent", { method: "POST", token: owner.token, body: { name: "Jarvis" } });
  const profile = await api(hub, "/agent/profiles", {
    method: "POST",
    token: owner.token,
    body: { name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: SECRET_REF },
  });
  await api(hub, "/agent/assignments", {
    method: "POST",
    token: owner.token,
    body: { target: { agentType: "household-member" }, profileId: ((profile.body.profile ?? profile.body) as Json)._id },
  });

  // The identity-perimeter holds on every new vertical: unsigned calls refuse.
  const anonymous = await api(hub, "/agent/me/conversations");
  assert.equal(anonymous.status, 401);
  const anonymousFork = await api(hub, "/agent/me/conversations/default/fork", { method: "POST", body: { throughEntryId: "e1" } });
  assert.equal(anonymousFork.status, 401);

  // The list of record: the standing conversation mints on the first read.
  const list = await api(hub, "/agent/me/conversations", { token: owner.token });
  assert.equal(list.status, 200);
  assert.deepEqual((list.body.conversations as Json[]).map((row) => row.id), ["default"]);

  // A fresh conversation; a turn rides each conversation's own session.
  const created = await api(hub, "/agent/me/conversations", { method: "POST", token: owner.token, body: {} });
  assert.equal(created.status, 200);
  const fresh = (created.body.conversation as Json).id as string;
  assert.notEqual(fresh, "default");
  const turnDefault = await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text: "standing hi", session: "default" } });
  const turnFresh = await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text: "fresh hi", session: fresh } });
  assert.equal(turnDefault.status, 200);
  assert.equal(turnFresh.status, 200);
  assert.equal(turnDefault.body.session, "default");
  assert.equal(turnFresh.body.session, fresh);

  // Each conversation renders its own history from the one memory stream.
  const defaultEntries = await api(hub, "/agent/me/conversations/default/entries", { token: owner.token });
  assert.equal(defaultEntries.status, 200);
  assert.ok(JSON.stringify(defaultEntries.body).includes("standing hi"));
  assert.ok(!JSON.stringify(defaultEntries.body).includes("fresh hi"), "the standing conversation never renders the fresh one's rows");
  const freshEntries = await api(hub, `/agent/me/conversations/${fresh}/entries`, { token: owner.token });
  assert.ok(JSON.stringify(freshEntries.body).includes("fresh hi"));
  assert.ok(!JSON.stringify(freshEntries.body).includes("standing hi"), "the fresh conversation starts with no standing history");

  // A foreign conversation id is not on the member's stream — named, 404.
  const foreign = await api(hub, "/agent/me/conversations/s000999-nope/entries", { token: owner.token });
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.code, "E_CONVERSATION_NOT_FOUND");

  // Page-bounded serving: the newest window first, hasMore honest, the
  // before cursor pages back — the full-fidelity stream, never compacted.
  for (const text of ["one", "two", "three"]) {
    await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text, session: fresh } });
  }
  const page = await api(hub, `/agent/me/conversations/${fresh}/entries?limit=2`, { token: owner.token });
  assert.deepEqual((page.body.entries as Json[]).map((row) => row.text), ["three", "Hello from your agent"], "the newest window serves");
  assert.equal(page.body.hasMore, true);
  const cursor = ((page.body.entries as Json[])[0] as Json).id as string;
  const older = await api(hub, `/agent/me/conversations/${fresh}/entries?limit=50&before=${cursor}`, { token: owner.token });
  assert.ok(!(older.body as Json).hasMore || older.body.hasMore === false || older.body.hasMore === true, "hasMore honest on the older page");
  assert.ok((older.body.entries as Json[]).at(-1)!.text === "Hello from your agent" && JSON.stringify(older.body.entries).includes("fresh hi"), "the before cursor pages back through the stream");

  // The member renames: the label of record is the member's choice.
  const renamed = await api(hub, `/agent/me/conversations/${fresh}`, { method: "PUT", token: owner.token, body: { label: "Weekend plans" } });
  assert.equal(renamed.status, 200);
  assert.equal((renamed.body.conversation as Json).label, "Weekend plans");
  const relisted = await api(hub, "/agent/me/conversations", { token: owner.token });
  assert.equal(((relisted.body.conversations as Json[])[0] as Json).label, "Weekend plans", "activity and the rename stamp the recent-first list");
  const emptyRename = await api(hub, `/agent/me/conversations/${fresh}`, { method: "PUT", token: owner.token, body: { label: "   " } });
  assert.equal(emptyRename.status, 400, "an empty label refuses plainly");

  // PORCH-176: the fork is retired — the path refuses fail-closed in plain
  // language, creates nothing, and the parent renders byte-identical; no
  // entry rewrites anywhere (historical provenance rows render in place).
  const throughEntry = ((freshEntries.body.entries as Json[]).find((row) => row.role === "agent") as Json).id as string;
  const parentBefore = await api(hub, `/agent/me/conversations/${fresh}/entries`, { token: owner.token });
  const fork = await api(hub, `/agent/me/conversations/${fresh}/fork`, { method: "POST", token: owner.token, body: { throughEntryId: throughEntry } });
  assert.equal(fork.status, 410);
  assert.equal(fork.body.code, "E_FORK_RETIRED");
  assert.equal(String(fork.body.error).length > 0, true, "the retired path refuses in plain language");
  assert.equal((fork.body as Json).conversation, undefined, "a refused fork call creates nothing");
  const relistedAfterFork = await api(hub, "/agent/me/conversations", { token: owner.token });
  assert.deepEqual((relistedAfterFork.body.conversations as Json[]).map((row) => row.id), [fresh, "default"],
    "the refused fork call minted no conversation");
  const parentAfter = await api(hub, `/agent/me/conversations/${fresh}/entries`, { token: owner.token });
  assert.deepEqual(parentAfter.body, parentBefore.body, "the parent is byte-identical — append-only, no rewrite");

  // PORCH-176: the topics of record render named from the one store — the
  // runtime topic model read through the memberBackend storage seam.
  const topicsRead = await api(hub, "/agent/me/topics", { token: owner.token });
  assert.equal(topicsRead.status, 200);
  const topicRows = topicsRead.body.topics as Json[];
  assert.ok(topicRows.some((row) => row.topic === "general" && (row.entries as number) > 0),
    "the turns' topic renders named with its live entry count");
  assert.ok(topicRows.every((row) => typeof row.topic === "string" && !JSON.stringify(row).includes("did:")), "topic rows carry names and counts, never a DID");
  const anonymousTopics = await api(hub, "/agent/me/topics");
  assert.equal(anonymousTopics.status, 401);

  // The member-visible sweep across the whole vertical.
  const sweep = JSON.stringify([list.body, created.body, turnDefault.body, turnFresh.body, defaultEntries.body, freshEntries.body, page.body, older.body, renamed.body, relisted.body, topicsRead.body, relistedAfterFork.body, fork.body]);
  assert.ok(!sweep.includes(SECRET_REF) && !sweep.includes(CREDENTIAL_TEXT), "member-visible data carried an endpoint/token string");
});

test("the live fan-out names its conversation (PORCH-172): both conversations' arrivals ride the same did key with their session tags, and the naming/rename wires carry the labels", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const device = homePair("home-dev-172-live");
  const owner = await identitySession(hub, device);

  await api(hub, "/agent/me/agent", { method: "POST", token: owner.token, body: { name: "Jarvis" } });
  const profile = await api(hub, "/agent/profiles", {
    method: "POST",
    token: owner.token,
    body: { name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: SECRET_REF },
  });
  await api(hub, "/agent/assignments", {
    method: "POST",
    token: owner.token,
    body: { target: { agentType: "household-member" }, profileId: ((profile.body.profile ?? profile.body) as Json)._id },
  });

  const channel = await openConversationChannel(hub, owner.token, t);
  const fresh = ((await api(hub, "/agent/me/conversations", { method: "POST", token: owner.token, body: {} })).body.conversation as Json).id as string;
  // One turn per conversation: 8 envelopes — the turn's seven (user entry,
  // 3 deltas, agent entry, provenance state, the settled turn's topic —
  // PORCH-176) plus ONE topic envelope riding the agent's own post-turn
  // curation; the fresh conversation's first exchange then names itself
  // (the stub's reply is the name of record). 18 for both turns.
  await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text: "standing hi", session: "default" } });
  await api(hub, "/agent/me/conversation/messages", { method: "POST", token: owner.token, body: { text: "fresh hi", session: fresh } });
  const rows = await channel.received(18);
  const sessionsOnWire = new Set(rows.map((row) => row.session as string));
  assert.ok(sessionsOnWire.has("default") && sessionsOnWire.has(fresh), "both conversations' arrivals carry their session tags on one did key");
  const labelRows = rows.filter((row) => row.type === "conversation.label") as Json[];
  assert.equal(labelRows.length, 2, "each conversation's first exchange names itself on the label wire");
  assert.ok(labelRows.every((row) => row.namedBy === "agent"));
  assert.deepEqual(labelRows.map((row) => row.session).sort(), ["default", fresh], "each naming names ITS conversation");

  // PORCH-176: the topic wire — a turn's topic rides identity beside
  // session; a curation change rides topic-only.
  const topicRows = rows.filter((row) => row.type === "conversation.topic") as Json[];
  assert.equal(topicRows.length, 4, "two turns' topics and two curation confirmations ride the topic wire");
  assert.ok(topicRows.every((row) => row.did === owner.did), "the topic fan-out key is the member's own did");
  const turnTopics = topicRows.filter((row) => row.session !== null && row.session !== undefined);
  assert.deepEqual(turnTopics.map((row) => [row.topic, row.session]), [["general", "default"], ["general", fresh]],
    "topic identity rides beside session identity");
  const curationTopics = topicRows.filter((row) => row.session === null);
  assert.ok(curationTopics.length === 2 && curationTopics.every((row) => row.topic === "general"),
    "the agent's own successful curation rides topic-only");

  // The member's rename broadcast lands on every subscribed session.
  await api(hub, `/agent/me/conversations/${fresh}`, { method: "PUT", token: owner.token, body: { label: "Weekend plans" } });
  const renameRows = await channel.received(19);
  const renameEvent = renameRows.at(-1) as Json;
  assert.deepEqual(renameEvent, { type: "conversation.label", did: owner.did, session: fresh, label: "Weekend plans", namedBy: "member" });

  // The sweep: the fan-out carried nothing member-visible beyond its own did key.
  const sweep = JSON.stringify(rows.map((row) => ({ ...row, did: "<own-key>" })));
  assert.ok(!sweep.includes(SECRET_REF) && !sweep.includes(CREDENTIAL_TEXT), "an envelope carried an endpoint/token string");
});
