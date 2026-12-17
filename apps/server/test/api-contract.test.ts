import { test } from "node:test";
import assert from "node:assert/strict";
import type { Express } from "express";
import { sign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import type { PorchlightConfig } from "@porchlight/shared";
import type { StoreLike } from "@porchlight/shared";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

function mutableConfig(
  overrides: Partial<PorchlightConfig["mode"]> = {},
  identity: Partial<PorchlightConfig["identity"]> = {},
): PorchlightConfig {
  const config = JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as PorchlightConfig;
  Object.assign(config.mode, overrides);
  Object.assign(config.identity, identity);
  // Re-normalize so derived fields (identity-only disables social serving)
  // stay consistent with what setup writes to disk.
  return normalizeConfig(config);
}

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

interface Json {
  [key: string]: unknown;
}
async function call(port: number, path: string, init?: RequestInit): Promise<{ status: number; body: Json }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  return { status: res.status, body: (await res.json()) as Json };
}

interface TestHub {
  app: Express;
  bootstrap: BootstrapService;
  db: StoreLike;
  config: PorchlightConfig;
  close: () => void;
  port: Promise<number>;
}

function testHub(
  overrides: Partial<PorchlightConfig["mode"]> = {},
  home = "/tmp/porchlight-test-home",
  hubUrl: () => string | null = () => null,
  identity: Partial<PorchlightConfig["identity"]> = {},
): TestHub {
  const db = createMemoryStore();
  const config = mutableConfig(overrides, identity);
  const bootstrap = new BootstrapService(db, config, home);
  const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap, hubUrl });
  const { promise, resolve } = Promise.withResolvers<number>();
  const listener = app.listen(0, () => {
    const address = listener.address();
    const port = typeof address === "object" && address ? address.port : 0;
    resolve(port);
  });
  return { app, bootstrap, db, config, close: () => { listener.closeIdleConnections(); listener.close(); }, port: promise };
}

test("health route returns ok with dependency probes (contract)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  const res = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(res.status, 200);

  const body = (await res.json()) as { status: string; service: string; deps: { mongo: string; redis: string } };
  assert.equal(body.status, "ok");
  assert.equal(body.service, "porchlight-server");
  assert.deepEqual(body.deps, { mongo: "ok", redis: "ok" });
});

test("identity module owns the device-key account + auth flow (contract)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;
  const base = `http://127.0.0.1:${port}/api/identity`;

  // The member's browser generates a non-extractable Ed25519 device key; only
  // the public half ever reaches the hub (ac-1 — hub verifies, never signs).
  const device = generateKeyPairSync("ed25519");
  const publicKeyJwk = device.publicKey.export({ format: "jwk" });
  const created = await fetch(`${base}/bootstrap/account`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: "dev_1", publicKeyJwk } }),
  });
  assert.equal(created.status, 201);
  interface CreatedAccountBody { account: { did: string; actorType: string } }
  const createdBody = (await created.json()) as CreatedAccountBody;
  const account = createdBody.account;
  assert.match(account.did, /^did:porch:[0-9a-f]{40}$/);
  assert.equal(account.actorType, "human");

  // Challenge-signature auth proof → session tokens.
  const challengeRes = await fetch(`${base}/session/challenge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did: account.did }),
  });
  assert.equal(challengeRes.status, 200);
  interface ChallengeBody { nonce: string }
  const challenge = (await challengeRes.json()) as ChallengeBody;
  const signature = sign(null, Buffer.from(challenge.nonce, "utf8"), device.privateKey).toString("base64url");
  const sessionRes = await fetch(`${base}/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did: account.did, deviceId: "dev_1", nonce: challenge.nonce, signature }),
  });
  assert.equal(sessionRes.status, 201);
  interface SessionBody { accessToken: string; expiresInSeconds: number }
  const session = (await sessionRes.json()) as SessionBody;
  assert.equal(typeof session.accessToken, "string");
  assert.equal(session.expiresInSeconds, 600);

  // The DID document is served by the home hub as the homing pointer (ac-9).
  const docRes = await fetch(`${base}/did/${encodeURIComponent(account.did)}`);
  assert.equal(docRes.status, 200);
  assert.match(docRes.headers.get("content-type") ?? "", /did\+json/);
  interface DidDocumentBody { id: string }
  const document = (await docRes.json()) as DidDocumentBody;
  assert.equal(document.id, account.did);
});

test("identity hub serves well-known discovery surfaces (contract)", async (t) => {
  const hub = testHub({}, "/tmp/porchlight-test-home", () => "https://hub.test");
  t.after(hub.close);
  const port = await hub.port;

  const jwks = await fetch(`http://127.0.0.1:${port}/.well-known/jwks.json`);
  assert.equal(jwks.status, 200);
  interface JwksBody { keys: unknown[] }
  const jwksBody = (await jwks.json()) as JwksBody;
  assert.ok(jwksBody.keys.length >= 1);

  const oidc = await fetch(`http://127.0.0.1:${port}/.well-known/openid-configuration`);
  assert.equal(oidc.status, 200);
  interface DiscoveryBody { issuer: string; jwks_uri: string }
  const discovery = (await oidc.json()) as DiscoveryBody;
  assert.equal(discovery.issuer, "https://hub.test");
});

test("content engine: membership-gated signed post creation ends to end (contract)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  // Member identity + admission (perimeter; see membership-perimeter test
  // for the full join flow): account → session → network → invite → admit.
  const device = generateKeyPairSync("ed25519");
  const publicKeyJwk = device.publicKey.export({ format: "jwk" });
  const account = await call(port, "/api/identity/bootstrap/account", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: "dev_1", publicKeyJwk } }),
  });
  assert.equal(account.status, 201);
  const did = (account.body.account as Json).did as string;
  const challenge = await call(port, "/api/identity/session/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did }),
  });
  const session = await call(port, "/api/identity/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did, deviceId: "dev_1", nonce: challenge.body.nonce, signature: sign(null, Buffer.from(challenge.body.nonce as string, "utf8"), device.privateKey).toString("base64url") }),
  });
  assert.equal(session.status, 201);
  const identityToken = (session.body as Json).accessToken as string;

  await call(port, "/api/social/bootstrap/network", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Family" }) });
  const invite = await call(port, "/api/social/bootstrap/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
  const code = (invite.body.joinUrl as string).split("/join/")[1];
  const admit = await call(port, "/api/social/join/admit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      identityAccessToken: identityToken,
      deviceId: "dev_1",
      devicePublicKeyJwk: publicKeyJwk,
      signature: sign(null, Buffer.from(`porchlight-join:${code}`, "utf8"), device.privateKey).toString("base64url"),
    }),
  });
  assert.equal(admit.status, 201);
  const membershipToken = (admit.body as Json).accessToken as string;

  // A post write carries the signed payload + the membership Bearer token.
  const payload = { type: "text", text: "hello family" };
  const signature = sign(null, Buffer.from(canonicalJson(payload), "utf8"), device.privateKey).toString("base64url");
  const created = await fetch(`http://127.0.0.1:${port}/api/social/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${membershipToken}` },
    body: JSON.stringify({ payload, signature }),
  });
  assert.equal(created.status, 200);
  const createdBody = (await created.json()) as { post: Json; did: string };
  assert.equal(createdBody.post.type, "text");
  assert.equal(createdBody.post.text, "hello family");
  assert.equal("interactionCounters" in createdBody.post, false); // rank inputs never leave
  assert.equal(createdBody.did, did);

  // An unsigned write is refused before any domain state exists.
  const unsigned = await fetch(`http://127.0.0.1:${port}/api/social/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${membershipToken}` },
    body: JSON.stringify({ payload }),
  });
  assert.equal(unsigned.status, 403);

  // A tokenless write cannot resolve a perimeter at all.
  const tokenless = await fetch(`http://127.0.0.1:${port}/api/social/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ payload, signature }),
  });
  assert.equal(tokenless.status, 401);

  // Comment + vote under the same perimeter; the view strips vote data.
  const postId = createdBody.post._id as string;
  const commentPayload = { postId, body: "nice!" };
  const comment = await fetch(`http://127.0.0.1:${port}/api/social/posts/${postId}/comments`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${membershipToken}` },
    body: JSON.stringify({
      payload: commentPayload,
      signature: sign(null, Buffer.from(canonicalJson(commentPayload), "utf8"), device.privateKey).toString("base64url"),
    }),
  });
  assert.equal(comment.status, 200);
  const reactions = await fetch(`http://127.0.0.1:${port}/api/social/posts/${postId}/reactions`);
  assert.equal(reactions.status, 401); // reads need a membership too

  // Deleting the authored post cascades through the same surface.
  const postJson = createdBody.post as Json;
  const originNetworkId = postJson.originNetworkId as string;
  const deletePayload = { kind: "delete", postId, networkId: originNetworkId };
  const removed = await fetch(`http://127.0.0.1:${port}/api/social/posts/${postId}`, {
    method: "DELETE",
    headers: { "content-type": "application/json", authorization: `Bearer ${membershipToken}` },
    body: JSON.stringify({ signature: sign(null, Buffer.from(canonicalJson(deletePayload), "utf8"), device.privateKey).toString("base64url") }),
  });
  assert.equal(removed.status, 200);
  const removedBody = (await removed.json()) as { deleted: boolean; cascadeRows: number };
  assert.equal(removedBody.deleted, true);
  assert.equal(removedBody.cascadeRows >= 2, true); // post + comment at minimum
});

interface NotificationAccountBody {
  did: string;
}
interface NotificationCreatedBody {
  post: { _id: string };
}
type NotificationAuth = { "content-type": string; authorization: string };
type NotificationDevicePair = { deviceId: string; privateKey: KeyObject; publicKeyJwk: Json };
type NotificationAdmission = { accessToken: string; refreshToken: string; membership: Json };

function bearerAuth(token: string): NotificationAuth {
  return { "content-type": "application/json", authorization: `Bearer ${token}` };
}

/** Device-signed payload per the write-verification contract. */
function signPayload(pair: NotificationDevicePair, payload: object): string {
  return sign(null, Buffer.from(canonicalJson(payload), "utf8"), pair.privateKey).toString("base64url");
}

/** A fresh member device: real Ed25519 keypair + signer pair. */
function devicePair(deviceId: string): NotificationDevicePair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

async function identitySession(port: number, did: string, pair: NotificationDevicePair): Promise<string> {
  const challenge = await call(port, "/api/identity/session/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did }),
  });
  const session = await call(port, "/api/identity/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      did,
      deviceId: pair.deviceId,
      nonce: challenge.body.nonce,
      signature: sign(null, Buffer.from(challenge.body.nonce as string, "utf8"), pair.privateKey).toString("base64url"),
    }),
  });
  if (session.status !== 201) {
    throw new Error(`identity session failed: ${session.status} ${JSON.stringify(session.body)}`);
  }
  return (session.body as Json).accessToken as string;
}

async function admit(port: number, identityToken: string, pair: NotificationDevicePair, code: string): Promise<NotificationAdmission> {
  const admitResult = await call(port, "/api/social/join/admit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      identityAccessToken: identityToken,
      deviceId: pair.deviceId,
      devicePublicKeyJwk: pair.publicKeyJwk,
      signature: sign(null, Buffer.from(`porchlight-join:${code}`, "utf8"), pair.privateKey).toString("base64url"),
    }),
  });
  if (admitResult.status !== 201) {
    throw new Error(`admission failed: ${admitResult.status} ${JSON.stringify(admitResult.body)}`);
  }
  return {
    accessToken: (admitResult.body as Json).accessToken as string,
    refreshToken: (admitResult.body as Json).refreshToken as string,
    membership: admitResult.body.membership as Json,
  };
}

test("notifications: content-free transport, origin-only mention autocomplete (contract)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  // Owner boot: account → session → network (founder rule) → invite → admit.
  const ownerPair = devicePair("dev_owner");
  const ownerAccount = await call(port, "/api/identity/bootstrap/account", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Susan", lastName: "Bell", device: { deviceId: ownerPair.deviceId, publicKeyJwk: ownerPair.publicKeyJwk } }),
  });
  assert.equal(ownerAccount.status, 201);
  const ownerDid = (ownerAccount.body.account as NotificationAccountBody).did as string;
  const ownerIdentityToken = await identitySession(port, ownerDid, ownerPair);

  await call(port, "/api/social/bootstrap/network", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Family", ownerDid }) });
  const ownerInvite = await call(port, "/api/social/bootstrap/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
  const ownerCode = ((ownerInvite.body as Json).joinUrl as string).split("/join/")[1] as string;
  const owner = await admit(port, ownerIdentityToken, ownerPair, ownerCode);
  const ownerToken = owner.accessToken;

  // Second member (June): seeded identity + device registration (the
  // bootstrap endpoint is first-account-only), then admitted through the
  // same origin's join link.
  const junePair = devicePair("dev_june");
  const juneDid = `did:porch:${randomBytes(20).toString("hex")}`;
  await hub.db.collection("identities").insertOne({
    _id: `ident_${randomUUID()}`,
    did: juneDid,
    actorType: "human",
    displayName: "June",
    email: null,
    handle: null,
    profile: {},
    homingStatus: "home",
    migratedToIssuer: null,
    createdAt: new Date().toISOString(),
  });
  await hub.db.collection("device_registrations").insertOne({
    _id: `reg_${randomUUID()}`,
    did: juneDid,
    deviceId: junePair.deviceId,
    label: null,
    publicKeyJwk: junePair.publicKeyJwk,
    createdBy: "agent",
    status: "active",
    revokedAt: null,
    createdAt: new Date().toISOString(),
  });
  const juneIdentityToken = await identitySession(port, juneDid, junePair);
  const juneInvite = await call(port, "/api/social/console/invites", { method: "POST", headers: bearerAuth(ownerToken), body: JSON.stringify({}) });
  const juneCode = (((juneInvite.body as Json).invite ?? (juneInvite.body as Json)) as Json).token as string;
  const june = await admit(port, juneIdentityToken, junePair, juneCode);

  // Owner posts; June comments mentioning the owner — the mention trigger.
  const postPayload = { type: "text", text: "family-photo-caption-original" };
  const created = await fetch(`http://127.0.0.1:${port}/api/social/posts`, {
    method: "POST",
    headers: bearerAuth(ownerToken),
    body: JSON.stringify({ payload: postPayload, signature: signPayload(ownerPair, postPayload) }),
  });
  assert.equal(created.status, 200);
  const postId = ((await created.json()) as NotificationCreatedBody).post._id as string;

  const commentPayload = { postId, body: "SECRET-mention-body-phrase", mentions: [ownerDid] };
  const commented = await fetch(`http://127.0.0.1:${port}/api/social/posts/${postId}/comments`, {
    method: "POST",
    headers: bearerAuth(june.accessToken),
    body: JSON.stringify({ payload: commentPayload, signature: signPayload(junePair, commentPayload) }),
  });
  assert.equal(commented.status, 200);

  // The owner's transport: event + origin only, zero member content, and
  // exactly the content-free projection keys.
  const inbox = await call(port, "/api/social/notifications", { headers: bearerAuth(ownerToken) });
  assert.equal(inbox.status, 200);
  const rows = (inbox.body.notifications as Json[]) ?? [];
  assert.equal(rows.length, 1);
  assert.equal((rows[0] as Json).type, "mention");
  assert.equal((rows[0] as Json).actorDid, juneDid);
  assert.deepEqual(Object.keys(rows[0] as Json).sort(), ["_id", "type", "postId", "commentId", "actorDid", "createdAt"].sort());
  const serialized = JSON.stringify(inbox.body);
  assert.equal(serialized.includes("SECRET-mention-body-phrase"), false); // zero-leak guarantee
  assert.equal(serialized.includes("family-photo-caption-original"), false);

  // Mention autocomplete resolves against origin membership only: the owner
  // sees June (same origin) under a NAME query and nobody else. PORCH-037:
  // autocomplete keys on the family-facing name — identity ids are write
  // payloads, never what a member types to find someone.
  const matched = await call(port, `/api/social/mentions/candidates?q=${encodeURIComponent("june")}`, { headers: bearerAuth(ownerToken) });
  assert.equal(matched.status, 200);
  const candidateRows = ((matched.body.candidates as Json[]) ?? []);
  assert.deepEqual(candidateRows.map((row) => row.did), [juneDid]);
  assert.deepEqual(candidateRows.map((row) => row.name), ["June"]);

  // A query matching no member of the origin — including members of other
  // networks, if any existed — resolves to nothing; roster is origin-scoped.
  const emptyQuery = await call(port, "/api/social/mentions/candidates?q=zzz-no-candidate", { headers: bearerAuth(ownerToken) });
  assert.deepEqual((emptyQuery.body.candidates as Json[]) ?? [], []);

  // Autocomplete without a membership perimeter is refused outright.
  const tokenless = await call(port, "/api/social/mentions/candidates");
  assert.equal(tokenless.status, 401);

  // PORCH-243 (ac-1/ac-2): the delivery-option mode the recipient pickers
  // request — the configuring member stays a candidate of their own job's
  // notifications with their row flagged self, and every row carries its
  // honest delivery-route state (presence IS the enablement law). The
  // default mention mode above stays untouched.
  const agentCreate = await call(port, "/api/agent/me/agent", { method: "POST", headers: bearerAuth(await identitySession(port, ownerDid, ownerPair)), body: JSON.stringify({ name: "Rosie" }) });
  assert.equal(agentCreate.status, 200, JSON.stringify(agentCreate.body));
  const delivery = await call(port, "/api/social/mentions/candidates?delivery=1", { headers: bearerAuth(ownerToken) });
  assert.equal(delivery.status, 200);
  const deliveryRows = (delivery.body.candidates as Json[]) ?? [];
  const selfRow = deliveryRows.find((row) => row.did === ownerDid) as Json | undefined;
  assert.ok(selfRow, "the configuring member rides their own job's recipient options");
  assert.equal(selfRow.self, true);
  assert.equal(selfRow.agentEnabled, true, "the named agent reads as the agent-delivered route");
  const juneDelivery = deliveryRows.find((row) => row.did === juneDid) as Json | undefined;
  assert.ok(juneDelivery);
  assert.equal(juneDelivery.self, false);
  assert.equal(juneDelivery.agentEnabled, false, "a member without an agent reads as the plain-notification route");
  // The name filter and the roster scoping hold in the delivery mode too.
  const deliveryQuery = await call(port, `/api/social/mentions/candidates?delivery=1&q=${encodeURIComponent("june")}`, { headers: bearerAuth(ownerToken) });
  assert.deepEqual(((deliveryQuery.body.candidates as Json[]) ?? []).map((row) => (row as Json).did), [juneDid]);
});

// Frequently-used emoji usage (PORCH-120, Brian Oct 21 2026): the picker's
// account-level tab rides the member's own usage read — recorded by the one
// signed reaction route (picker adds AND chip joins), identity-scoped (the
// token's DID is the only list any request can touch), never decremented by
// an un-react, and served as the emoji order alone with no count fields on
// the wire and no usage event in any envelope.
test("emoji usage: account-level frequently-used order serves the member's own record (contract)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  // Owner boot: account → session → network → invite → admit (same
  // perimeter flow as the notifications contract).
  const ownerPair = devicePair("dev_owner");
  const ownerAccount = await call(port, "/api/identity/bootstrap/account", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Susan", lastName: "Bell", device: { deviceId: ownerPair.deviceId, publicKeyJwk: ownerPair.publicKeyJwk } }),
  });
  const ownerDid = (ownerAccount.body.account as NotificationAccountBody).did as string;
  const ownerIdentityToken = await identitySession(port, ownerDid, ownerPair);
  await call(port, "/api/social/bootstrap/network", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Family", ownerDid }) });
  const ownerInvite = await call(port, "/api/social/bootstrap/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
  const ownerCode = ((ownerInvite.body as Json).joinUrl as string).split("/join/")[1] as string;
  const owner = await admit(port, ownerIdentityToken, ownerPair, ownerCode);

  // Second member June (same origin): seeded identity + registration, then
  // the console invite — she is the privacy counterpart below.
  const junePair = devicePair("dev_june");
  const juneDid = `did:porch:${randomBytes(20).toString("hex")}`;
  await hub.db.collection("identities").insertOne({
    _id: `ident_${randomUUID()}`,
    did: juneDid,
    actorType: "human",
    displayName: "June",
    email: null,
    handle: null,
    profile: {},
    homingStatus: "home",
    migratedToIssuer: null,
    createdAt: new Date().toISOString(),
  });
  await hub.db.collection("device_registrations").insertOne({
    _id: `reg_${randomUUID()}`,
    did: juneDid,
    deviceId: junePair.deviceId,
    label: null,
    publicKeyJwk: junePair.publicKeyJwk,
    createdBy: "agent",
    status: "active",
    revokedAt: null,
    createdAt: new Date().toISOString(),
  });
  const juneIdentityToken = await identitySession(port, juneDid, junePair);
  const juneInvite = await call(port, "/api/social/console/invites", { method: "POST", headers: bearerAuth(owner.accessToken), body: JSON.stringify({}) });
  const juneCode = (((juneInvite.body as Json).invite ?? (juneInvite.body as Json)) as Json).token as string;
  const june = await admit(port, juneIdentityToken, junePair, juneCode);

  const postPayload = { type: "text", text: "emoji usage route contract post" };
  const created = await fetch(`http://127.0.0.1:${port}/api/social/posts`, {
    method: "POST",
    headers: bearerAuth(owner.accessToken),
    body: JSON.stringify({ payload: postPayload, signature: signPayload(ownerPair, postPayload) }),
  });
  assert.equal(created.status, 200);
  const postId = ((await created.json()) as NotificationCreatedBody).post._id as string;

  const react = (pair: NotificationDevicePair, token: string, payload: object, method = "POST") =>
    fetch(`http://127.0.0.1:${port}/api/social/posts/${postId}/reactions`, {
      method,
      headers: bearerAuth(token),
      body: JSON.stringify({ payload, signature: signPayload(pair, payload) }),
    });

  // 🍂 added (picker add → recorded), cleared, added again (count 2):
  const first = { postId, emoji: "🍂" };
  assert.equal((await react(ownerPair, owner.accessToken, first)).status, 200);
  assert.equal((await react(ownerPair, owner.accessToken, first, "DELETE")).status, 200);
  assert.equal((await react(ownerPair, owner.accessToken, first)).status, 200);
  // 🌞 added once (a chip join rides this same route): count 1.
  assert.equal((await react(ownerPair, owner.accessToken, { postId, emoji: "🌞" })).status, 200);
  // June reacts with her own emoji: her account record, never Susan's.
  assert.equal((await react(junePair, june.accessToken, { postId, emoji: "🚲" })).status, 200);

  // The member's Frequently Used read: most-used first (🍂 2, 🌞 1), and
  // the un-react above left 🍂 recorded (never decremented).
  const usage = await call(port, "/api/social/usage", { headers: bearerAuth(owner.accessToken) });
  assert.equal(usage.status, 200);
  const usageBody = usage.body as Json;
  assert.deepEqual(usageBody.emoji, ["🍂", "🌞"]);
  // The wire law: no counts, ids, or timestamps ride the usage payload.
  const serial = JSON.stringify(usageBody);
  assert.equal(serial.includes("count"), false);
  assert.equal(serial.includes("memberDid"), false);
  assert.equal(serial.includes("lastUsedAt"), false);

  // June reads her own list only — Susan's usage is invisible to her.
  const juneUsage = await call(port, "/api/social/usage", { headers: bearerAuth(june.accessToken) });
  assert.equal(juneUsage.status, 200);
  assert.deepEqual((juneUsage.body as Json).emoji, ["🚲"]);

  // A tokenless read resolves no perimeter: 401, never a list.
  const tokenless = await call(port, "/api/social/usage");
  assert.equal(tokenless.status, 401);
});

type FeedAccountBody = { account: { did: string } };
type FeedChallengeBody = { nonce: string };
type FeedSessionBody = { accessToken: string };
type FeedInviteBody = { joinUrl: string };
type FeedAdmitBody = { accessToken: string };
type FeedCreatedPostBody = { post: { _id: string } };
type FeedGroupBody = { group: { _id: string } };
type FeedGroupTimelineBody = { group: { _id: string }; posts: { _id: string }[] };
type FeedListBody = { posts: { _id: string }[] };
type FeedVoteBody = { vote: { postId: string; effective: string } };
type FeedClearedVoteBody = { vote: { postId: string; effective: null } };
type FeedErrorBody = { error: string; code: string };
type FeedRankingBody = { formula: string; parameters: Record<string, Record<string, unknown>> };

test("feed assembly: timeline, group view, ranked order, and search end to end (contract)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  // Member identity + admission (same perimeter flow as the content test).
  const device = generateKeyPairSync("ed25519");
  const publicKeyJwk = device.publicKey.export({ format: "jwk" });
  const account = await call(port, "/api/identity/bootstrap/account", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Susan", lastName: "Bell", device: { deviceId: "dev_1", publicKeyJwk } }),
  });
  assert.equal(account.status, 201);
  const did = (account.body as FeedAccountBody).account.did;
  const challenge = await call(port, "/api/identity/session/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did }),
  });
  const session = await call(port, "/api/identity/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      did,
      deviceId: "dev_1",
      nonce: (challenge.body as FeedChallengeBody).nonce,
      signature: sign(null, Buffer.from((challenge.body as FeedChallengeBody).nonce, "utf8"), device.privateKey).toString("base64url"),
    }),
  });
  const identityToken = (session.body as FeedSessionBody).accessToken;
  // The network carries the founder rule: Susan's admit through the first
  // join invite lands as "owner", so her membership token opens the console.
  await call(port, "/api/social/bootstrap/network", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Family", ownerDid: did }) });
  const invite = await call(port, "/api/social/bootstrap/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
  const inviteBody = invite.body as FeedInviteBody;
  const code = inviteBody.joinUrl.split("/join/")[1];
  const admit = await call(port, "/api/social/join/admit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      identityAccessToken: identityToken,
      deviceId: "dev_1",
      devicePublicKeyJwk: publicKeyJwk,
      signature: sign(null, Buffer.from(`porchlight-join:${code}`, "utf8"), device.privateKey).toString("base64url"),
    }),
  });
  const membershipToken = (admit.body as FeedAdmitBody).accessToken;
  const auth = { "content-type": "application/json", authorization: `Bearer ${membershipToken}` };
  const signedBody = (payload: object) =>
    JSON.stringify({ payload, signature: sign(null, Buffer.from(canonicalJson(payload), "utf8"), device.privateKey).toString("base64url") });
  const createPost = async (payload: object) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/social/posts`, { method: "POST", headers: auth, body: signedBody(payload) });
    assert.equal(res.status, 200);
    return ((await res.json()) as FeedCreatedPostBody).post;
  };

  // The network row drives the origin the media row must commit into.
  const networkId = ((await hub.db.collection("networks").findOne({})) as { _id: string } | null)?._id ?? "net_unknown";
  // PORCH-143: the atomic create gate admits only committed origin media —
  // the contract post's attachment rides a committed original row.
  hub.db.collection("media_assets").insertOne({
    _id: "med_1",
    networkId,
    kind: "original",
    contentType: "image/jpeg",
    immutable: true,
    sha256: "seed",
    bytes: 1,
    blobKey: "seed",
    width: 480,
    height: 320,
    durationSeconds: null,
    createdAt: new Date().toISOString(),
    status: "committed",
  });
  const captioned = await createPost({ type: "photo", mediaRefs: ["med_1"], text: "Picnic at the Lake" });
  await createPost({ type: "text", text: "plain text post" });

  // Group container: group timeline is the origin-filtered groupId query.
  // The console screens are owner-only; Susan admits as the founder, so her
  // membership token is the console credential here.
  const group = await call(port, "/api/social/console/groups", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ name: "Picnic", members: [did] }),
  });
  assert.equal(group.status, 201);
  const groupId = (group.body as FeedGroupBody).group._id;
  const picnic = await createPost({ type: "text", text: "picnic logistics", groupId });
  const groupTimeline = await fetch(`http://127.0.0.1:${port}/api/social/timeline/groups/${groupId}`, { headers: auth });
  assert.equal(groupTimeline.status, 200);
  const groupBody = (await groupTimeline.json()) as FeedGroupTimelineBody;
  assert.equal(groupBody.group._id, groupId);
  assert.deepEqual(groupBody.posts.map((post) => post._id), [picnic._id]);

  // Base timeline: the member's origin posts, newest first; no rank inputs.
  const timeline = await fetch(`http://127.0.0.1:${port}/api/social/timeline`, { headers: auth });
  assert.equal(timeline.status, 200);
  const timelineBody = (await timeline.json()) as FeedListBody;
  assert.equal(timelineBody.posts.length, 3);
  for (const post of timelineBody.posts) {
    assert.equal("interactionCounters" in post, false); // vote privacy
    assert.equal("deviceSignature" in post, false);
  }

  // Ranked section: prominence order only; a signed vote keeps the vote
  // record internal; the ranked read exposes no vote arithmetic.
  const votePayload = { postId: captioned._id, value: "up" };
  const vote = await fetch(`http://127.0.0.1:${port}/api/social/posts/${captioned._id}/votes`, {
    method: "POST",
    headers: auth,
    body: signedBody(votePayload),
  });
  assert.equal(vote.status, 200);
  assert.deepEqual(Object.keys((await vote.json()) as FeedVoteBody).sort(), ["vote"]);
  const ranked = await fetch(`http://127.0.0.1:${port}/api/social/ranked`, { headers: auth });
  assert.equal(ranked.status, 200);
  const rankedBody = (await ranked.json()) as FeedListBody;
  assert.equal(rankedBody.posts.length >= 1, true);
  for (const post of rankedBody.posts) {
    assert.equal("interactionCounters" in post, false);
    assert.equal("voteVolume" in post, false);
  }

  // Un-vote clear ride (PORCH-113, Oct 20 2026): the signed clear route
  // ships on the real vertical; the clear removes the member's own row.
  const clearPayload = { postId: captioned._id };
  const clear = await fetch(`http://127.0.0.1:${port}/api/social/posts/${captioned._id}/votes`, {
    method: "DELETE",
    headers: auth,
    body: signedBody(clearPayload),
  });
  assert.equal(clear.status, 200);
  const cleared = (await clear.json()) as FeedClearedVoteBody;
  assert.deepEqual(cleared.vote, { postId: captioned._id, effective: null });
  // A clear with nothing held refuses plainly with zero mutation.
  const clearAgain = await fetch(`http://127.0.0.1:${port}/api/social/posts/${captioned._id}/votes`, {
    method: "DELETE",
    headers: auth,
    body: signedBody(clearPayload),
  });
  assert.equal(clearAgain.status, 400);
  assert.equal(((await clearAgain.json()) as FeedErrorBody).code, "E_VOTE_NOT_HELD");

  // Plain-text search over captions, scoped to the origin.
  const search = await fetch(`http://127.0.0.1:${port}/api/social/search?q=${encodeURIComponent("picnic")}`, { headers: auth });
  assert.equal(search.status, 200);
  const searchBody = (await search.json()) as FeedListBody;
  assert.equal(searchBody.posts.some((post) => post._id === captioned._id), true);

  // Owner-readable ranking parameters surface on the console.
  const ranking = await call(port, "/api/social/console/ranking", { headers: auth });
  assert.equal(ranking.status, 200);
  const rankingBody = ranking.body as FeedRankingBody;
  assert.equal(rankingBody.formula.length > 0, true);
  assert.deepEqual(Object.keys(rankingBody.parameters).sort(), ["ageDecay", "ratio", "weights", "window"]);
});

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value as Record<string, unknown>));
}
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

test("missing fields return 400 without domain state", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  const res = await fetch(`http://127.0.0.1:${port}/api/identity/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
});

test("the legacy bootstrap URL redirects into the SPA's setup wizard (PORCH-020)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  const res = await fetch(`http://127.0.0.1:${port}/bootstrap`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/setup");
});

test("bootstrap state route exposes the ledger with pending steps", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  const res = await fetch(`http://127.0.0.1:${port}/api/bootstrap/state`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { resumable: boolean; steps: Record<string, { status: string }> };
  assert.equal(body.resumable, false);
  // PORCH-020: the ledger owns exactly the flow's two steps; invites and
  // settings are owner-console surfaces, never bootstrap steps.
  assert.deepEqual(Object.keys(body.steps), ["account", "network"]);
  assert.deepEqual(Object.values(body.steps).map((step) => step.status), ["pending", "pending"]);
});

test("first account creation records into the bootstrap ledger", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  const device = generateKeyPairSync("ed25519");
  const publicKeyJwk = device.publicKey.export({ format: "jwk" });
  const devicePayload = { deviceId: "dev_1", publicKeyJwk };
  const res = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/account`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Brian", lastName: "Noah", email: "b@example.com", device: devicePayload }),
  });
  assert.equal(res.status, 201);
  const again = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/account`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Other", lastName: "Person", device: devicePayload }),
  });
  assert.equal(again.status, 200);

  const state = (await (await fetch(`http://127.0.0.1:${port}/api/bootstrap/state`)).json()) as { steps: Record<string, { status: string }> };
  assert.equal(state.steps.account.status, "complete");
});

interface BootstrapLedgerBody {
  resumable: boolean;
  lastError: string | null;
  steps: Record<string, { status: string }>;
}

test("the served ledger reads already-bootstrapped once both steps complete (PORCH-021)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  // Drive bootstrap through the same endpoints the CLI driver and the web
  // wizard call: the single stored state both surfaces resume from.
  const device = generateKeyPairSync("ed25519");
  const account = await call(port, "/api/identity/bootstrap/account", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: "dev_1", publicKeyJwk: device.publicKey.export({ format: "jwk" }) } }),
  });
  assert.equal(account.status, 201);
  assert.ok(account.body.account, "first-account creation returns the account row");
  const did = (account.body.account as NotificationAccountBody).did as string;
  const network = await call(port, "/api/social/bootstrap/network", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "The Noah Family", ownerDid: did }),
  });
  assert.equal(network.status, 201);

  const res = await fetch(`http://127.0.0.1:${port}/api/bootstrap/state`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as BootstrapLedgerBody;
  // Fresh boot, already-bootstrapped hub: both surfaces read these same
  // complete rows — the CLI prints the skips ("bootstrap already complete —
  // nothing to do"), the web wizard's stage derivation lands in the network.
  assert.deepEqual(Object.entries(body.steps).map(([step, row]) => [step, row.status]), [["account", "complete"], ["network", "complete"]]);
  assert.equal(body.resumable, false, "nothing to resume when every step is complete");
  assert.equal(body.lastError, null);
});

test("identity adoption flows through the API and records the ledger (flag-enabled, PORCH-026)", async (t) => {
  // Flag-on build = the re-enabled posture: the SAME architecture serves the
  // adoption (hidden capability, unchanged behavior — no rebuild, PORCH-026 ac-2).
  const homeHub = testHub();
  const adoptingHub = testHub({}, undefined, undefined, { adoptionEnabled: true });
  t.after(() => { homeHub.close(); adoptingHub.close(); });
  const homePort = await homeHub.port;
  const port = await adoptingHub.port;

  // The identity exists on its home hub first (second-hub adoption, ac-3).
  const device = generateKeyPairSync("ed25519");
  const publicKeyJwk = device.publicKey.export({ format: "jwk" });
  const created = await fetch(`http://127.0.0.1:${homePort}/api/identity/bootstrap/account`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Susan", lastName: "Bell", device: { deviceId: "dev_s1", publicKeyJwk } }),
  });
  const createdBody = (await created.json()) as { account: { did: string; displayName: string } };

  // The adopting hub verifies the DID at its home hub and stores a reference —
  // the identity record never copies (the server adapter carries only a public shape).
  const res = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/adopt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceHubUrl: `http://127.0.0.1:${homePort}`, did: createdBody.account.did }),
  });
  assert.equal(res.status, 201);
  interface AdoptedBody { adopted: boolean; account: { kind: string; did: string; adoptedIdentity: { sourceHubUrl: string; did: string } } }
  const body = (await res.json()) as AdoptedBody;
  assert.equal(body.adopted, true);
  assert.equal(body.account.kind, "adopted");
  assert.equal(body.account.did, createdBody.account.did);
  assert.equal(body.account.adoptedIdentity.did, createdBody.account.did);
});

test("default build hides adoption: no offer on the setup surface, fresh path only (PORCH-026)", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  // ac-1/ac-3: GET /account — the bootstrap state surface never advertises
  // an adopt-identity entry point; the only first-account path is creation.
  const res = await fetch(`http://127.0.0.1:${port}/api/identity/account`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { exists: boolean; adoptionAvailable: boolean };
  assert.equal(body.exists, false);
  assert.equal(body.adoptionAvailable, false, "no adopt-identity option is visible anywhere");

  // The adoption capability itself refuses while hidden (flag flip re-enters it).
  const adopt = await call(port, "/api/identity/bootstrap/adopt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceHubUrl: "https://home.example", did: "did:porch:abc" }),
  });
  assert.equal(adopt.status, 403);
  assert.equal(adopt.body.code, "E_ADOPTION_HIDDEN");
});

test("flag flip restores the adoption offer on a fresh hub without build work (PORCH-026 ac-2)", async (t) => {
  const hub = testHub({}, undefined, undefined, { adoptionEnabled: true });
  t.after(hub.close);
  const port = await hub.port;

  const res = await fetch(`http://127.0.0.1:${port}/api/identity/account`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { exists: boolean; adoptionAvailable: boolean };
  assert.equal(body.exists, false);
  assert.equal(body.adoptionAvailable, true, "identity.adoptionEnabled: true is the single re-entry switch");
});

test("network creation and invite issuance complete the social bootstrap steps", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  const network = await fetch(`http://127.0.0.1:${port}/api/social/bootstrap/network`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Family" }),
  });
  assert.equal(network.status, 201);

  const invite = await fetch(`http://127.0.0.1:${port}/api/social/bootstrap/invite`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hubUrl: "https://hub.example" }),
  });
  assert.equal(invite.status, 201);
  const inviteBody = (await invite.json()) as { invite: { state: string; token: string }, joinUrl: string | null };
  assert.equal(inviteBody.invite.state, "active");
  assert.ok(inviteBody.invite.token.length > 10);
});

test("invite issuance is refused before a network exists", async (t) => {
  const hub = testHub();
  t.after(hub.close);
  const port = await hub.port;

  const invite = await fetch(`http://127.0.0.1:${port}/api/social/bootstrap/invite`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(invite.status, 409);
});

test("identity-only mode exposes no social routes (phase configuration)", async (t) => {
  const hub = testHub({ deploymentMode: "identity-only" });
  t.after(hub.close);
  const port = await hub.port;

  const res = await fetch(`http://127.0.0.1:${port}/api/social/network`);
  assert.equal(res.status, 404);
  const identity = await fetch(`http://127.0.0.1:${port}/api/identity/account`);
  assert.equal(identity.status, 200);
});