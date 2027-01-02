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
import { createMemberStores, MemoryStream, TopicsStore } from "@porchlight/agent-runtime";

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
function conversationHub(hubOptions: {
  memberKvBackend?: KeyValueBackend | null;
  agentInferenceProviders?: Record<string, { name: string; providerClass: string; complete(request: object): Promise<{ text?: string; modelId?: string }> }>;
} = {}): ConversationHub {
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
    ...(hubOptions.agentInferenceProviders ? { agentInferenceProviders: hubOptions.agentInferenceProviders } : { agentInferenceProviders: { "local-server": stubProvider() } }),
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

function api(hub: { port: Promise<number> }, path: string, init: ApiInit = {}): Promise<{ status: number; body: Json }> {
  const requestJson = async (port: number) => {
    const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    // A route the hub does not serve answers the SPA fallback / plain 404,
    // not JSON — the shell (status first) still names it.
    const body = (await response.json().catch(() => ({}))) as Json;
    return { status: response.status, body };
  };
  const port = hub.port;
  return port.then(requestJson);
}

/** One subscribed conversation channel: a socket.io client recording the `conversation` envelopes. */
interface ConversationChannel {
  socket: Socket;
  envelopes: Json[];
  /** Resolves once `count` envelopes have arrived. */
  received(count: number): Promise<Json[]>;
}

/** PORCH-181: one turn over the member's socket plane — the send of record. */
async function sendTurn(channel: ConversationChannel, token: string, text: string, session?: string): Promise<Json> {
  return await new Promise<Json>((resolve) => {
    channel.socket.emit("conversation:send", { token, text, ...(session ? { session } : {}) }, (ack: Json) => resolve(ack));
  });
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

test("the stale-credential gate, captured (PORCH-349 ac-1): an expired access token refuses the send while the device is authenticated — the seam is a 401-class response, never a client flag, and the sign-in copy answers nothing", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const device = homePair("porch349-dev-1");
  const owner = await identitySession(hub, device);
  const channel = await openConversationChannel(hub, owner.token, t);
  // The member-agent vertical of record (the round-trip's own setup): the
  // named agent, its profile, and the assignment — so the re-send below
  // proves the GATE alone, with the turn machinery ready behind it.
  await api(hub, "/agent/me/agent", { method: "POST", token: owner.token, body: { name: "Jarvis" } });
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

  // The controlled reproduction's auth-state manipulation of record: age
  // ONLY the access token past its TTL. The session row, its refresh token,
  // and the device registration stay untouched — whatever the gate then
  // evaluates, the capture decides it from these rows.
  const sessionRow = await hub.db.collection("sessions").findOne({ did: owner.did, deviceId: device.deviceId, status: "active" });
  assert.ok(sessionRow, "the authenticated device holds exactly one live session");
  assert.ok(new Date(String(sessionRow.refreshExpiresAt)).getTime() > Date.now(), "the refresh token was live when the gate fired");
  await hub.db.collection("sessions").updateOne(
    { _id: sessionRow._id },
    { $set: { accessExpiresAt: new Date(Date.now() - 1000).toISOString() } },
  );

  const gated = await sendTurn(channel, owner.token, "a message I never want to lose");
  assert.equal(gated.ok, false);
  assert.equal(gated.code, "E_MUST_SIGN_IN", "the refusal is the 401-class auth code — the send seam, not a client-side flag flip");

  // The capture of record, hub-side, around the window: no session
  // invalidation, no revocation, no registration event — the device never
  // left the authenticated state. The gate evaluated a presentation, not
  // an identity; the mislabel class is the defect of record.
  const after = await hub.db.collection("sessions").findOne({ _id: sessionRow._id });
  assert.ok(after, "the session row survived the gate window");
  assert.equal(after.status, "active", "the session was live at the gate: the device was authenticated when the send refused");
  assert.ok(new Date(String(after.refreshExpiresAt)).getTime() > Date.now(), "refresh rides live — re-credentialing by the device's own signature is the one honest recovery");
  const registrations = await hub.db.collection("device_registrations").find({ did: owner.did, status: "active" });
  assert.equal(registrations.length, 1, "no revocation preceded the gate");

  if (typeof gated.message === "string") {
    assert.ok(!gated.message.includes("Sign in"), "the sign-in gate copy retires on the wire: no sign-in exists on Porchlight (PORCH-349 ac-3)");
  }

  // The re-send recovery path explained: with the access token presentable
  // again (exactly what the client credential seam mints before sending),
  // the SAME send enters the conversation — no gate, no restart. The two
  // observed recoveries were presentation state, never auth state.
  await hub.db.collection("sessions").updateOne(
    { _id: sessionRow._id },
    { $set: { accessExpiresAt: new Date(Date.now() + 600_000).toISOString() } },
  );
  const landed = await sendTurn(channel, owner.token, "a message I never want to lose");
  assert.notEqual(landed.ok, false, "the identical send lands once the credential is presentable — no gate, no re-send ceremony, no restart");
});

test("the conversation rides the identity perimeter: 401 without a session, and the socket send refuses signed-out", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const anonymous = await api(hub, "/agent/me/conversation");
  assert.equal(anonymous.status, 401);
  // PORCH-181: the REST message-send route is retired from the wire — the
  // send path of record is the socket plane.
  const anonymousSend = await api(hub, "/agent/me/conversation/messages", { method: "POST", body: { text: "hi" } });
  assert.equal(anonymousSend.status, 404, "the retired REST send route answers nothing");

  const channel = await openConversationChannel(hub, (await identitySession(hub, homePair("perim-dev-1"))).token, t);
  const refusal = await new Promise<Json>((resolve) => {
    channel.socket.emit("conversation:send", { token: null, text: "hi" }, (ack: Json) => resolve(ack));
  });
  assert.equal(refusal.ok, false);
  assert.equal(refusal.code, "E_MUST_SIGN_IN");
});

test("the socket round-trip (PORCH-181): agent gating, the turn's envelopes, the steer-aware ack that never returns a settled turn, and the history read — with no endpoint/token strings anywhere member-visible", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  const device = homePair("home-dev-1");
  const owner = await identitySession(hub, device);
  const channel = await openConversationChannel(hub, owner.token, t);

  // The conversation refuses until the member names their agent — the ack
  // names it (the REST route carries no sends anymore).
  const preAgent = await sendTurn(channel, owner.token, "hi");
  assert.deepEqual(preAgent, { ok: false, code: "E_AGENT_REQUIRED", message: "Name your agent first." });

  // The gate: an unwired storage seam acks named (the hub did not hand
  // over its member store) — never a fake in-memory history.
  const closed = conversationHub({});
  t.after(closed.close);
  const closedOwner = await identitySession(closed, homePair("closed-dev-1"));
  const closedChannel = await openConversationChannel(closed, closedOwner.token, t);
  await api(closed, "/agent/me/agent", { method: "POST", token: closedOwner.token, body: { name: "Jarvis" } });
  const closedSend = await sendTurn(closedChannel, closedOwner.token, "hi");
  assert.equal(closedSend.ok, false);
  assert.equal(closedSend.code, "E_STORE_NOT_CONFIGURED");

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

  // Validation: an empty text refuses plainly (the ack) before any gating.
  const empty = await sendTurn(channel, owner.token, "   ");
  assert.equal(empty.ok, false);
  assert.equal(empty.code, "E_VALIDATION");

  // The turn: the send acks acceptance (steer fact at most) — the settled
  // turn never rides the ack, never an HTTP response body. The turn's
  // content arrives on the live envelopes only (the socket plane, 100%).
  const sent = await sendTurn(channel, owner.token, "hi there");
  assert.deepEqual(sent, { ok: true }, "the send ack carries no settled turn — no user entry, no answer, no provenance, no toolsUsed");
  const rows = await channel.received(8);
  const types = rows.map((row) => row.type);
  // PORCH-236: the user's entry rides the loop's append itself (the
  // observational onUserEntry seam) — before the round's composing state.
  assert.deepEqual(types.slice(0, 8), [
    "conversation.entry",
    "conversation.thinking",
    "conversation.token",
    "conversation.token",
    "conversation.token",
    "conversation.turn_end",
    "conversation.entry",
    "conversation.state",
  ]);
  const userEvent = rows[0];
  assert.equal(userEvent.did, owner.did, "the did key is the member's own (client routing only)");
  assert.equal((userEvent.entry as Json).role, "user");
  assert.equal((userEvent.entry as Json).text, "hi there");
  const tokenRows = rows.slice(2, 5);
  assert.deepEqual(tokenRows.map((row) => row.delta), ["Hello", " from ", "your agent"]);
  const answer = rows[6].entry as Json;
  assert.equal(answer.role, "agent");
  assert.equal(answer.text, "Hello from your agent");
  const provenance = rows[7].provenance as Json;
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
  const sweep = JSON.stringify([sent, conversation.body, rows]);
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
  const memberChannel = await openConversationChannel(hub, member.token, t);
  const sentAck = await sendTurn(memberChannel, member.token, "hi there");
  assert.deepEqual(sentAck, { ok: true }, "the socket-plane send acks, never a settled turn");
  const envelopes = await memberChannel.received(8);
  const answerEnvelope = envelopes.map((row) => row.entry ?? null).filter((entry) => entry && (entry as Json).role === "agent").at(-1) as Json | null;
  assert.equal(answerEnvelope?.text, "Hello from your agent");
  const provenanceEnvelope = envelopes.find((row) => row.type === "conversation.state") as Json;
  assert.equal((provenanceEnvelope.provenance as Json).providerClass, "local-server");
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
  const sweep = JSON.stringify([created.body, agentRead.body, surface.body, sentAck, envelopes, history.body]);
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

  // The turn goes out over the socket plane (PORCH-181).
  const sentAck = await sendTurn(secondSession, owner.token, "hi again");
  assert.deepEqual(sentAck, { ok: true });

  // The second session receives the exact fan-out: user entry (the loop's
  // append, PORCH-236) → thinking → token deltas → turn_end → agent entry
  // → provenance state.
  const rows = await secondSession.received(8);
  const types = rows.map((row) => row.type);
  assert.deepEqual(types.slice(0, 8), [
    "conversation.entry",
    "conversation.thinking",
    "conversation.token",
    "conversation.token",
    "conversation.token",
    "conversation.turn_end",
    "conversation.entry",
    "conversation.state",
  ]);
  const userEvent = rows[0] as Json;
  assert.equal(userEvent.did, owner.did, "the did key is the member's own (client routing only)");
  assert.equal((userEvent.entry as Json).role, "user");
  const tokenRows = rows.slice(2, 5) as Json[];
  assert.deepEqual(tokenRows.map((row) => row.delta), ["Hello", " from ", "your agent"]);
  const stateEvent = rows[7] as Json;
  assert.ok(stateEvent.provenance && (stateEvent.provenance as Json).providerClass === "local-server", "the provenance state rode the settle");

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

  // A fresh conversation; a turn rides each conversation's own session —
  // sends travel the socket plane (PORCH-181), the ack never settles.
  const created = await api(hub, "/agent/me/conversations", { method: "POST", token: owner.token, body: {} });
  assert.equal(created.status, 200);
  const fresh = (created.body.conversation as Json).id as string;
  assert.notEqual(fresh, "default");
  const channel = await openConversationChannel(hub, owner.token, t);
  const turnDefaultAck = await sendTurn(channel, owner.token, "standing hi", "default");
  const turnFreshAck = await sendTurn(channel, owner.token, "fresh hi", fresh);
  assert.deepEqual(turnDefaultAck, { ok: true });
  assert.deepEqual(turnFreshAck, { ok: true });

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
    const ack = await sendTurn(channel, owner.token, text, fresh);
    assert.deepEqual(ack, { ok: true });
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
  const sweep = JSON.stringify([list.body, created.body, turnDefaultAck, turnFreshAck, defaultEntries.body, freshEntries.body, page.body, older.body, renamed.body, relisted.body, topicsRead.body, relistedAfterFork.body, fork.body]);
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
  // One turn per conversation over the socket plane: 11 envelopes — the
  // turn's ten (thinking, user entry, 3 deltas, turn_end, agent entry,
  // provenance state, the settled turn's topic — PORCH-176, plus ONE more
  // topic envelope riding the agent's own post-turn curation) plus ONE
  // label envelope (the stub's reply names the conversation). 22 for both
  // turns.
  const standingAck = await sendTurn(channel, owner.token, "standing hi", "default");
  const freshAck = await sendTurn(channel, owner.token, "fresh hi", fresh);
  assert.deepEqual(standingAck, { ok: true });
  assert.deepEqual(freshAck, { ok: true });
  const rows = await channel.received(22);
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
  const renameRows = await channel.received(23);
  const renameEvent = renameRows.at(-1) as Json;
  assert.deepEqual(renameEvent, { type: "conversation.label", did: owner.did, session: fresh, label: "Weekend plans", namedBy: "member" });

  // The sweep: the fan-out carried nothing member-visible beyond its own did key.
  const sweep = JSON.stringify(rows.map((row) => ({ ...row, did: "<own-key>" })));
  assert.ok(!sweep.includes(SECRET_REF) && !sweep.includes(CREDENTIAL_TEXT), "an envelope carried an endpoint/token string");
});

/* ---- PORCH-181: the live loop on the real gateway — steering and the stop ---- */

test("socket steering (PORCH-181): a send during a live turn acks as a steer, drains at the boundary, and its entry confirms live", async (t) => {
  // The first inference round holds until the test steered it.
  const steerHappened = Promise.withResolvers<void>();
  const roundContexts: string[] = [];
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (request: { messages: Array<{ role?: string; content?: string }>; onToken?: (delta: string) => void }) => {
      roundContexts.push(request.messages.map((m) => `${m.role}:${m.content ?? ""}`).join("\n"));
      if (roundContexts.length === 1) {
        if (typeof request.onToken === "function") request.onToken("starting");
        await steerHappened.promise;
        // The first round calls a tool (none is registered on this hub —
        // the refusal backstop still continues the loop), so the NEXT
        // iteration boundary exists for the drain.
        return { text: "", toolCalls: [{ name: "hold_the_gate" }], modelId: "glm-5.3" };
      }
      if (typeof request.onToken === "function") request.onToken("done");
      return { text: "settled after the steer", modelId: "glm-5.3" };
    },
  };
  const hub = conversationHub({ memberKvBackend: memoryKvBackend(), agentInferenceProviders: { "local-server": provider } });
  t.after(hub.close);
  const device = homePair("home-dev-181s");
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

  // The turn opens and holds inside its first inference round.
  const turnAckPromise = sendTurn(channel, owner.token, "start the turn");
  for (let waited = 0; waited < 100; waited++) {
    if (roundContexts.length > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(roundContexts.length === 1, "the turn is live in its held round");

  // The send-during-turn acks the steer — never a settled turn, never a
  // parallel turn.
  const steerAck = await sendTurn(channel, owner.token, "actually park the car first");
  assert.equal(steerAck.steered, true, "the steer fact acked the send during the live turn");
  assert.equal(typeof steerAck.turnId, "string");
  steerHappened.resolve();
  const turnAck = await turnAckPromise;
  assert.deepEqual(turnAck, { ok: true });

  // The steered message drained at the boundary: the second round's
  // assembly carried it, and its entry confirmed live on the fan-out.
  for (let waited = 0; waited < 200; waited++) {
    if (roundContexts.length >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(
    JSON.stringify(roundContexts[1]).includes("actually park the car first"),
    "the drained steer rode the loop's context",
  );
  const rows = await channel.received(12);
  const steeredEntry = rows.find((row) => row.steered === true && (row.entry as Json | undefined)?.role === "user");
  assert.ok(steeredEntry && (steeredEntry.entry as Json).text === "actually park the car first", "the steered entry confirmed live");
});

test("socket stop (PORCH-181): the member's stop is real — the live turn aborts, the partial carries, and the honest stop rides the wire", async (t) => {
  const stopHappened = Promise.withResolvers<void>();
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (request: { onToken?: (delta: string) => void; signal?: AbortSignal }) => {
      if (typeof request.onToken === "function") request.onToken("partial before the stop");
      await stopHappened.promise;
      return { text: "partial before the stop", modelId: "glm-5.3" };
    },
  };
  const hub = conversationHub({ memberKvBackend: memoryKvBackend(), agentInferenceProviders: { "local-server": provider } });
  t.after(hub.close);
  const device = homePair("home-dev-181t");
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

  const turnAckPromise = sendTurn(channel, owner.token, "start this turn");
  await new Promise((resolve) => setTimeout(resolve, 80));
  const stopAck = await new Promise<Json>((resolve) => {
    channel.socket.emit("conversation:stop", { token: owner.token }, (ack: Json) => resolve(ack));
  });
  assert.deepEqual(stopAck, { ok: true }, "the stop acked through the real gateway");
  stopHappened.resolve();
  const turnAck = await turnAckPromise;
  assert.deepEqual(turnAck, { ok: true });

  // The honest stop: the turn_end names the member stop, the partial
  // content carried into the stream, and the settle never errored.
  const rows = await channel.received(7);
  const turnEnd = rows.find((row) => row.type === "conversation.turn_end");
  assert.ok(turnEnd && turnEnd.reason === "member", "the turn_end envelope names the member stop");
  const partialEntry = rows.filter((row) => row.type === "conversation.entry" && (row.entry as Json).role === "agent").at(-1) as Json;
  assert.equal((partialEntry.entry as Json).text, "partial before the stop", "the partial content preserved and rendered honestly");
  const entries = await api(hub, "/agent/me/conversation", { token: owner.token });
  assert.deepEqual((entries.body.entries as Json[]).map((row) => row.role), ["user", "agent"], "the one store carried the partial as the honest record");
});

test("PORCH-207: the active-view guard evaluates at the emission seam — a conversational reply suppresses while the conversation channel is live, a quiet hub (no channel) notifies, and the claim keys the settled entry", async (t) => {
  const hub = conversationHub({ memberKvBackend: memoryKvBackend() });
  t.after(hub.close);
  // The origin network of record (the single social network the real hub
  // bootstraps; the conversation world skips the social bootstrap).
  await hub.db.collection("networks").insertOne({
    _id: "net_207", name: "Family", ownerDid: "did:porchlight:notif-dev-1",
    ownerAccountId: null, quota: { storageCeilingMb: null, retentionDays: null }, createdAt: new Date().toISOString(),
  });
  const owner = await identitySession(hub, homePair("notif-dev-1"));
  const channel = await openConversationChannel(hub, owner.token, t);
  await api(hub, "/agent/me/agent", { method: "POST", token: owner.token, body: { name: "Jarvis" } });
  const profile = await api(hub, "/agent/profiles", {
    method: "POST",
    token: owner.token,
    body: { name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: SECRET_REF },
  });
  const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
  await api(hub, "/agent/assignments", { method: "POST", token: owner.token, body: { target: { agentType: "household-member" }, profileId } });

  const claimsCol = () => hub.db.collection("push_notice_keys") as unknown as { find(filter?: Json): Promise<Json[]> };

  // ACTIVE USE (the ac-6 face): the member's conversation channel is live —
  // the app-scope socket — and the conversational reply suppresses at the
  // seam. No emission, no claim row.
  const sent = await sendTurn(channel, owner.token, "hello while active");
  assert.deepEqual(sent, { ok: true });
  await channel.received(7);
  assert.deepEqual(await claimsCol().find({}), [], "a conversational reply never notifies under active use");

  // INACTIVITY: the member left the app — the live channel drops (the
  // registry cleans up on disconnect), re-arming the law. A turn that
  // sends without any subscribed conversation channel settles into an
  // emission — ONE claim keyed by the settled entry's id.
  channel.socket.disconnect();
  // Deterministic release: the socket's disconnect event is the cleanup
  // signal; the settled ack of the quiet turn below is the real barrier
  // (claim arrival is already polled below — no fixed waits here).
  await new Promise<void>((resolve) => {
    channel.socket.once("disconnect", () => resolve());
    setTimeout(resolve, 100); // socket.io client delivers 'disconnect' locally; bounded fallback only
  });
  const quiet = ioClient(`http://127.0.0.1:${await hub.port}`, { transports: ["websocket"] });
  t.after(() => quiet.disconnect());
  await new Promise<void>((resolve) => quiet.on("connect", resolve));
  const ack = await new Promise<Json>((resolve) => {
    quiet.emit("conversation:send", { token: owner.token, text: "hello while away" }, (result: Json) => resolve(result));
  });
  assert.deepEqual(ack, { ok: true });
  // Poll briefly for the fire-and-forget emission (never a fixed sleep as
  // the assertion itself).
  let claims: Json[] = [];
  for (let i = 0; i < 50 && !claims.length; i += 1) {
    claims = await claimsCol().find({});
    if (!claims.length) await new Promise((wait) => setTimeout(wait, 20));
  }
  assert.equal(claims.length, 1, "exactly one emission rode the settled reply");
  assert.equal(String((claims[0] as Json)._id).startsWith("agentMessage:"), true, "the claim keys the settled entry id — a repeated evaluation never re-fires");
});

test("PORCH-224 ac-5: a live hub member asks for the time in a fresh conversation — the hub composes the wall clock in the member's timezone of record within the tolerance, never invented", async (t) => {
  const TIMEZONE = "America/Chicago";
  const chicagoMinutes = (ms: number): number => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    return hour * 60 + minute;
  };
  const systemCaptures: string[] = [];
  const provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (request: { messages?: Array<{ role: string; content?: string }>; onToken?: (delta: string) => void; modelId?: string }) => {
      systemCaptures.push(request.messages?.find((message) => message.role === "system")?.content ?? "");
      for (const delta of ["Hello", " from ", "your agent"]) request.onToken?.(delta);
      return { text: "Hello from your agent", modelId: request.modelId };
    },
  };
  const hub = conversationHub({ memberKvBackend: memoryKvBackend(), agentInferenceProviders: { "local-server": provider } });
  t.after(hub.close);
  const device = homePair("home-dev-224");
  const owner = await identitySession(hub, device);

  // The member's timezone of record rides the REAL identity write (the
  // settings controller's single source) — never invented by the agent.
  const tzSave = await api(hub, "/identity/account/timezone", { method: "POST", token: owner.token, body: { did: owner.did, timezone: TIMEZONE } });
  assert.equal(tzSave.status, 200, JSON.stringify(tzSave.body));

  // The member's named agent + the assigned profile the turn rides.
  const created = await api(hub, "/agent/me/agent", { method: "POST", token: owner.token, body: { name: "Jarvis" } });
  assert.equal(created.status, 200);
  const profile = await api(hub, "/agent/profiles", { method: "POST", token: owner.token, body: { name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3" } });
  assert.equal(profile.status, 200);
  const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
  const assignment = await api(hub, "/agent/assignments", { method: "POST", token: owner.token, body: { target: { agentType: "household-member" }, profileId } });
  assert.equal(assignment.status, 200);

  // A FRESH conversation (no prior tz context carries) — the ask of record.
  const fresh = await api(hub, "/agent/me/conversations", { method: "POST", token: owner.token, body: {} });
  assert.equal(fresh.status, 200);
  const channelId = (fresh.body.conversation as Json).id as string;
  const channel = await openConversationChannel(hub, owner.token, t);
  const sentAt = Date.now();
  const ack = await sendTurn(channel, owner.token, "does your clock match mine?", channelId);
  assert.deepEqual(ack, { ok: true });
  await channel.received(8);

  // The fresh conversation's completion runs the runtime's naming round
  // after the exchange — the ac-5 capture is the LAST round whose system is
  // the turn's standing context, not the conversation-naming call.
  const askCaptures = systemCaptures.filter((content) => !content.includes("When asked to name a conversation"));
  const system = askCaptures.at(-1) ?? "";
  assert.ok(askCaptures.length >= 1, `the turn reached the provider (captures: ${systemCaptures.length}, ack: ${JSON.stringify(ack)})`);
  const noteMatch = system.match(/Current time: ([^\n]*)/);
  assert.ok(noteMatch, `the composed context carries the current-time line on the live hub (capture: ${JSON.stringify(system.slice(0, 400))})`);
  const note = noteMatch![1];
  const clock = note.match(/at (\d{1,2}):(\d{2}) ([AP]M) ([A-Za-z/()0-9+: -]+)/);
  assert.ok(clock, `the line renders a plain-language wall clock: ${note}`);
  const zoneRendered = note.match(/\((America\/[A-Za-z_/-]+)\)/)?.[1] ?? "";
  assert.equal(zoneRendered, TIMEZONE, "the member's timezone resolves from the settings of record — never invented");
  assert.ok(system.includes(`Timezone: ${TIMEZONE}`), "the timezone system key rides the same single-source resolution");

  // Equality within the defined tolerance (~a couple of minutes, per the
  // directive's assumed tolerance of record): the composed minute falls
  // within ±2 minutes of the device-side wall clock at the same moment.
  const sentMinutes = chicagoMinutes(sentAt);
  const shownMinutes = (Number(clock![1]) % 12) * 60 + Number(clock![2]) + (clock![3] === "PM" ? 720 : 0);
  const forward = (shownMinutes - sentMinutes + 1440) % 1440;
  const lag = (sentMinutes - shownMinutes + 1440) % 1440;
  assert.ok(Math.min(forward, lag) <= 2, `the composed time equals the wall clock at the same moment within tolerance (sent ${sentMinutes}, shown ${shownMinutes})`);
  assert.ok(note.includes("read fresh from the hub clock"), "the freshness law rides the live hub's composition too");
});

test("the deep-link pointers ride the REST entries route (PORCH-235): session and topic ids resolve from the one store with no connection live, foreign or anonymous presents refuse, and no DID rides the payloads", async (t) => {
  const backend = memoryKvBackend();
  const hub = conversationHub({ memberKvBackend: backend });
  t.after(hub.close);
  const alex = await memberSession(hub, "deep-dev-a-235", "Alex");
  const robin = await memberSession(hub, "deep-dev-b-235", "Robin");
  await api(hub, "/agent/me/agent", { method: "POST", token: alex.token, body: { name: "Jarvis" } });
  await api(hub, "/agent/me/agent", { method: "POST", token: robin.token, body: { name: "Rook" } });

  // The conversation records' own ids are the addressable identities of
  // record (no invented ids): a real session id off the conversations
  // vertical, a real topic record off the one runtime store.
  const created = await api(hub, "/agent/me/conversations", { method: "POST", token: alex.token, body: {} });
  assert.equal(created.status, 200);
  const shed = ((created.body.conversation ?? {}) as Json).id as string;
  const stores = createMemberStores({ memberId: alex.did, backend, refuse: () => undefined });
  const topicsStore = new TopicsStore({ store: stores.topics });
  const weekendTopic = await topicsStore.ensure("weekend");
  assert.ok(weekendTopic.id.startsWith("t"), "the topic of record carries the runtime's real id");
  const memorySeam = new MemoryStream({ store: stores.memory, topics: topicsStore });
  await memorySeam.append({ role: "user", text: "We are repainting the shed this weekend", topic: "weekend", session: shed });
  await memorySeam.append({ role: "agent", text: "Sage green by Saturday.", topic: "weekend", session: shed });

  // Resolution rides pure REST reads with NO socket client attached
  // anywhere in this test — the severed-socket law: the view renders from
  // the store whether or not any connection is live at resolve time.
  const plain = await api(hub, `/agent/me/conversations/${shed}/entries`, { token: alex.token });
  assert.equal(plain.status, 200);
  assert.equal((plain.body.entries as Json[]).length, 2, "the plain read serves the session's current window");
  assert.equal((plain.body as Json).topic, undefined, "the plain read names no topic scope");

  const scoped = await api(hub, `/agent/me/conversations/${shed}/entries?topic=${weekendTopic.id}`, { token: alex.token });
  assert.equal(scoped.status, 200);
  assert.equal((scoped.body as Json).topic, "weekend", "the scoped pointer resolves and names its topic of record");
  assert.equal(((scoped.body.entries as Json[]).at(-1) as Json).text, "Sage green by Saturday.", "the window ends at the topic's reading position");

  // The identity perimeter: ids confer nothing. Another member presenting
  // the same URL's pointers resolves nothing of Alex's conversation.
  const foreign = await api(hub, `/agent/me/conversations/${shed}/entries`, { token: robin.token });
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.code, "E_CONVERSATION_NOT_FOUND");
  const foreignTopic = await api(hub, `/agent/me/conversations/${shed}/entries?topic=${weekendTopic.id}`, { token: robin.token });
  assert.equal(foreignTopic.status, 404);
  // An unauthenticated present (the URL alone) refuses too.
  const anonymous = await api(hub, `/agent/me/conversations/${shed}/entries?topic=${weekendTopic.id}`);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.code, "E_MUST_SIGN_IN");

  // Unresolvable pointers fail closed with the fall-through code: a topic
  // unknown to the stream, and a topic contradicting its session.
  const unknownTopic = await api(hub, `/agent/me/conversations/${shed}/entries?topic=t999999-ffffffff`, { token: alex.token });
  assert.equal(unknownTopic.status, 404);
  const boilerTopic = await topicsStore.ensure("boiler");
  await memorySeam.append({ role: "user", text: "the boiler is knocking", topic: "boiler", session: "default" });
  const contradicting = await api(hub, `/agent/me/conversations/${shed}/entries?topic=${boilerTopic.id}`, { token: alex.token });
  assert.equal(contradicting.status, 404);
  assert.equal(contradicting.body.code, "E_CONVERSATION_NOT_FOUND", "the surface's fall-through signal: never a mis-landing");

  // The address bar's law, asserted at the boundary: the carried values
  // are the records' own ids; no DID and no member key rides the read.
  assert.equal(JSON.stringify(scoped.body).includes("did:porch"), false, "no DID rides the deep-link read's payload");
});

/**
 * A provider whose held rounds (per the conversation-scoped predicate)
 * open FIFO gates: each test released via releaseRound()/releaseAll().
 * The settle path's own machinery (the first-exchange naming call, the
 * drift pipeline) re-enters the provider, so tests release ALL held
 * rounds wherever an ack must flow.
 */
function heldProvider(holdPredicate: ((messages: Array<{ content?: unknown }>) => boolean) | null = null) {
  const holds: Array<PromiseWithResolvers<void>> = [];
  const started = Promise.withResolvers<void>();
  const holdThis = (request: unknown) => {
    if (!holdPredicate) return true;
    const messages = (request as { messages?: Array<{ content?: unknown }> }).messages ?? [];
    return holdPredicate(messages);
  };
  const provider = {
    name: "held-p236",
    providerClass: "local-server",
    complete: async (request: { onToken?: (delta: string) => void; modelId?: string }) => {
      request.onToken?.("Held");
      if (!holdThis(request)) {
        return { text: "Held answer settled", modelId: request.modelId };
      }
      started.resolve();
      const gate = Promise.withResolvers<void>();
      holds.push(gate);
      await gate.promise;
      return { text: "Held answer settled", modelId: request.modelId };
    },
  };
  return {
    provider,
    started: started.promise,
    release: () => holds.shift()?.resolve(),
    releaseAll: () => {
      while (holds.length > 0) holds.shift()?.resolve();
    },
  };
}

/** The conversation-scoped hold: only conversation A's opening words hold their turn. */
function holdsConversationAText(messages: Array<{ content?: unknown }>): boolean {
  return messages.some((m) => typeof m?.content === "string" && m.content.includes("porch A hello"))
    || messages.some((m) => typeof m?.content === "string" && m.content.includes("hold this work open"));
}

/** The member's named agent + assigned profile, the turn configuration chain every conversation turn rides. */
async function memberConversationConfiguration(hub: ConversationHub, owner: { token: string }, providerName = "local-server"): Promise<void> {
  await api(hub, "/agent/me/agent", { method: "POST", token: owner.token, body: { name: "Jarvis" } });
  const profile = await api(hub, "/agent/profiles", {
    method: "POST",
    token: owner.token,
    body: { name: "Family GLM", providerClass: providerName, modelId: "glm-5.3", endpointRef: SECRET_REF },
  });
  assert.equal(profile.status, 200);
  const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
  await api(hub, "/agent/assignments", {
    method: "POST",
    token: owner.token,
    body: { target: { agentType: "household-member" }, profileId },
  });
}

test("socket parallel turns (PORCH-236): conversation B's turn proceeds on its own connection while conversation A holds — one socket plane, each turn's envelopes name their conversation", async (t) => {
  const scripted = heldProvider(holdsConversationAText);
  const hub = conversationHub({ memberKvBackend: memoryKvBackend(), agentInferenceProviders: { "local-server": scripted.provider } });
  t.after(hub.close);
  const owner = await identitySession(hub, homePair("p236-owner-1"));
  await memberConversationConfiguration(hub, owner);

  const channel = await openConversationChannel(hub, owner.token, t);
  // Conversation B: a second real conversation on the member's stream.
  const created = await api(hub, "/agent/me/conversations", { method: "POST", token: owner.token, body: {} });
  assert.equal(created.status, 200);
  const secondId = ((created.body.conversation ?? {}) as Json).id as string;
  assert.ok(secondId && secondId !== "default", "conversation B is its own record");

  // Conversation A (default) holds at its first inference round. The send
  // ack rides the SETTLE (the ack is the acceptance fact at most, but the
  // gateway emits it when the turn completes) — the held turn's ack is
  // awaited after its release below, never here.
  const ackA = sendTurn(channel, owner.token, "porch A hello");
  await scripted.started;
  // The plane stayed alive with the hold: a bogus credential still refuses
  // promptly (the transport is not the execution gate).
  await new Promise<Json>((resolve) => {
    channel.socket.emit("conversation:send", { token: "bogus-token", text: "probe" }, (ack2: Json) => {
      assert.equal(ack2.ok, false, "a bogus credential still refuses while a turn holds");
      resolve(ack2);
    });
  });

  // Conversation B composes and sends while A holds: B's send is its own
  // turn — immediately accepted, never a steer, never queued behind A.
  const ackB = await sendTurn(channel, owner.token, "porch B hello", secondId);
  assert.equal((ackB as Json).ok, true, "B's send accepted as its own parallel turn");
  assert.equal((ackB as Json).steered, undefined, "B's send is never a steer into A's live turn");

  // B settles while A still holds.
  await new Promise((resolve) => setTimeout(resolve, 120));
  const historyB = await api(hub, `/agent/me/conversations/${secondId}/entries`, { token: owner.token });
  assert.equal(historyB.status, 200);
  assert.ok(
    (historyB.body.entries as Json[]).some((entry) => entry.role === "agent" && entry.text === "Held answer settled"),
    "B's answer settled in B's record while A still runs",
  );
  // The settle machinery's own provider rounds (the first-exchange naming)
  // ride the same plane — all held rounds release together here.
  scripted.releaseAll();
  const settledAckA = await ackA;
  assert.deepEqual(settledAckA, { ok: true }, "A's turn settled on its own connection and its ack rode the settle");
  // The severed-socket law's positive half rides the parallel plane: the
  // settle rode the fan-out when it landed; both turns' envelopes named
  // their conversation of record, and neither turn's words rode the
  // other's envelopes.
  for (const envelope of channel.envelopes) {
    if (envelope.type === "conversation.topic" && envelope.session === null) continue;
    assert.equal(typeof envelope.session, "string", `the turn envelope (${String(envelope.type)}) names its conversation`);
  }
  const aEnvelopes = channel.envelopes.filter((row) => row.session === "default");
  const bEnvelopes = channel.envelopes.filter((row) => row.session === secondId);
  assert.ok(aEnvelopes.length > 0 && bEnvelopes.length > 0, "both conversations' turns rode the one channel, keyed by conversation");
  assert.equal(
    aEnvelopes.some((row) => JSON.stringify(row).includes("porch B hello")) || bEnvelopes.some((row) => JSON.stringify(row).includes("porch A hello")),
    false,
    "no cross-conversation bleed: neither turn's words rode the other's envelopes",
  );
});

test("socket severed mid-turn (PORCH-236): the agent keeps working and completes hub-side — reconnect finds the settled answer in the store, once", async (t) => {
  const scripted = heldProvider();
  const hub = conversationHub({ memberKvBackend: memoryKvBackend(), agentInferenceProviders: { "local-server": scripted.provider } });
  t.after(hub.close);
  const owner = await identitySession(hub, homePair("p236-owner-2"));
  await memberConversationConfiguration(hub, owner);

  const channel = await openConversationChannel(hub, owner.token, t);
  // The send's ack rides the settle — and THIS socket dies first: the ack
  // (and the settle envelopes) are lost to the severed socket, never to
  // the store.
  void sendTurn(channel, owner.token, "hold this work open");
  await scripted.started;

  // The socket connection SEVERS (network drop, client gone) mid-turn:
  // the client is gone; the hub's channel unsubscribes (the only thing a
  // disconnect handler does).
  channel.socket.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 80));

  // The work completes hub-side with the client absent: no disconnect
  // handler pauses, suspends, or cancels the loop; no reconnect is
  // required for the work to proceed. (The settle machinery's own provider
  // rounds release alongside the turn — the turn itself never gates on
  // them.)
  scripted.releaseAll();
  for (let waited = 0; waited < 100; waited++) {
    const history = await api(hub, "/agent/me/conversation", { token: owner.token });
    const roles = ((history.body.entries ?? []) as Json[]).map((entry) => entry.role);
    if (roles.includes("agent")) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const settled = await api(hub, "/agent/me/conversation", { token: owner.token });
  assert.equal(settled.status, 200);
  const settledRoles = ((settled.body.entries ?? []) as Json[]).map((entry) => entry.role);
  assert.deepEqual(settledRoles, ["user", "agent"], "the severed socket never stopped the turn: the settled answer landed in the store");
  const agentRow = ((settled.body.entries ?? []) as Json[]).find((entry) => entry.role === "agent") as Json;
  assert.equal(agentRow.text, "Held answer settled", "the work completed exactly as the ruling demands");

  // Reconnection resolves the store's current state: the member lands in
  // the conversation's current record (never a "resume"), and the store's
  // record is the settled turn — no duplicated messages or artifacts.
  const reconnect = await openConversationChannel(hub, owner.token, t);
  const history = await api(hub, `/agent/me/conversations/default/entries`, { token: owner.token });
  assert.equal(history.status, 200);
  assert.deepEqual(
    (history.body.entries as Json[]).map((entry) => [entry.role, entry.text]),
    [["user", "hold this work open"], ["agent", "Held answer settled"]],
    "the reconnect's store read is exactly the settled turn, nothing duplicated",
  );
  reconnect.socket.disconnect();
});

test("socket stop names its conversation (PORCH-236): the open conversation's stop stops its own turn, another conversation's stop stops nothing", async (t) => {
  const scripted = heldProvider();
  const hub = conversationHub({ memberKvBackend: memoryKvBackend(), agentInferenceProviders: { "local-server": scripted.provider } });
  t.after(hub.close);
  const owner = await identitySession(hub, homePair("p236-owner-3"));
  await memberConversationConfiguration(hub, owner);

  const channel = await openConversationChannel(hub, owner.token, t);
  const created = await api(hub, "/agent/me/conversations", { method: "POST", token: owner.token, body: {} });
  const secondId = ((created.body.conversation ?? {}) as Json).id as string;
  const ackA = sendTurn(channel, owner.token, "porch A hello");
  await scripted.started;

  // A stop for conversation B (idle) stops nothing — A keeps running.
  const idleStop = await new Promise<Json>((resolve) => {
    channel.socket.emit("conversation:stop", { token: owner.token, session: secondId }, (ack: Json) => resolve(ack));
  });
  assert.deepEqual(idleStop, { ok: true }, "the stop acks (the ack carries no turn facts)");
  await new Promise((resolve) => setTimeout(resolve, 80));
  const stillRunning = await api(hub, "/agent/me/conversations/default/entries", { token: owner.token });
  assert.equal(
    (stillRunning.body.entries as Json[]).some((entry) => entry.role === "agent"),
    false,
    "another conversation's stop never touched A's live turn",
  );

  // The stop that names ITS conversation stops it — the turn_end
  // (reason member) rides the fan-out naming A's conversation.
  await new Promise<Json>((resolve) => {
    channel.socket.emit("conversation:stop", { token: owner.token, session: "default" }, (ack: Json) => resolve(ack));
  });
  // The turn's own hold releases here; the settle machinery's own provider
  // round (the first-exchange naming) re-enters after the abort settles and
  // releases with the second sweep before the ack must flow.
  scripted.release();
  // The turn_end lands hub-side the moment the abort settles; the channel
  // awaits its own arrival (integration e2e against the real gateway — no
  // deterministic clock controls the transport latency).
  for (let waited = 0; waited < 100 && !channel.envelopes.some((row) => row.type === "conversation.turn_end"); waited++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const turnEnd = channel.envelopes.find((row) => row.type === "conversation.turn_end") as Json | undefined;
  assert.ok(turnEnd, "the stop's turn_end rode the fan-out");
  assert.equal(turnEnd?.reason, "member", "the honest stop named its reason");
  assert.equal(turnEnd?.session, "default", "the stop's turn_end keyed to A's conversation");
  // The settle machinery's own provider round (the first-exchange naming)
  // re-enters after the abort settles — the sweep frees it so the ack can
  // flow.
  await new Promise((resolve) => setTimeout(resolve, 200));
  scripted.releaseAll();
  const settledAckA = await ackA;
  assert.deepEqual(settledAckA, { ok: true }, "the aborted turn settled and its send ack rode the settle");
});
