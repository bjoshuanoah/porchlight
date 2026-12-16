import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import {
  createDecipheriv,
  createECDH,
  createHmac,
  randomBytes,
} from "node:crypto";
import express from "express";
import webpush from "web-push";
import { assembleSocialModule } from "../src/assemble.js";
import { pushExcerpt, pushTitle, pushPlaintext, DEFAULT_EVENT_SWITCHES } from "../src/services/push.service.js";
import { fixture, device } from "./helpers/content.fixture.js";

const FAMILY = "net_family";
const OWNER = "did:porch:test-owner";
const ALICE = "did:porch:test-alice";
const BOB = "did:porch:test-bob";
const NAMES = { [OWNER]: "Brian Rivers", [ALICE]: "Alice Rivers", [BOB]: "Bob Mills" };

/** Collector sender: records every send attempt, answers per queue. */
function senderOf(...statusCodes) {
  const sends = [];
  const sender = async ({ subscription, plaintext }) => {
    const statusCode = sends.length < statusCodes.length ? statusCodes[sends.length] : statusCodes[statusCodes.length - 1];
    sends.push({ subscription, plaintext, statusCode });
    return { statusCode };
  };
  sender.sends = sends;
  return sender;
}

/**
 * Assembled social module over the shared fixture (the real membership
 * perimeter, real services) with an injected sender collector — the same
 * route → controller → service → model path the hub serves.
 */
async function pushFixture({ sender = null, log = null } = {}) {
  const fx = fixture({
    memberNames: (dids) => dids.map((did) => ({ did, displayName: NAMES[did] ?? null })),
  });
  await fx.collections.networks.updateOne({ _id: FAMILY }, { $set: { ownerDid: OWNER } });
  const vapidKeys = webpush.generateVAPIDKeys();
  const mod = assembleSocialModule(fx.store, {
    verifyMemberIdToken: (token) => (token ? { did: token } : null),
    memberNames: (dids) => dids.map((did) => ({ did, displayName: NAMES[did] ?? null })),
    log,
    push: {
      vapid: { subject: "mailto:test@example.com", publicKey: vapidKeys.publicKey, privateKey: vapidKeys.privateKey },
      sender,
    },
  });
  // Collections live on the shared fixture store (single source of truth —
  // the same rows the assembled module served read here for assertions).
  const subs = fx.store.collection("push_subscriptions");
  const settings = fx.store.collection("push_settings");
  const devs = { owner: device("dev_owner"), alice: device("dev_alice"), bob: device("dev_bob"), pip: device("dev_pip") };
  const admit = async (did, memberDevice, role = "member") => {
    const invite = await mod.inviteService.issue({ networkId: FAMILY, role });
    return mod.membershipService.admit({
      code: invite.token,
      identityAccessToken: did,
      deviceId: memberDevice.deviceId,
      devicePublicKeyJwk: memberDevice.publicKeyJwk,
      signature: memberDevice.sign(`porchlight-join:${invite.token}`),
    });
  };
  const owner = await admit(OWNER, devs.owner, "owner");
  const alice = await admit(ALICE, devs.alice);
  const bob = await admit(BOB, devs.bob);
  assert.equal(owner.membership.role, "owner");
  assert.equal(alice.membership.role, "member");
  return { ...fx, mod, devs, vapidKeys, subs, settings, tokens: { owner: owner.accessToken, alice: alice.accessToken, bob: bob.accessToken, pip: null } };
}

async function mkPost(mod, token, memberDevice, payload) {
  return (await mod.postService.create({ accessToken: token, payload, signature: memberDevice.signPayload(payload) })).post;
}

/**
 * The walked enable flow (PORCH-063 ac-2): the settings write persists
 * enabled=true FIRST (the hub registers only enabled identities — an
 * off-state identity, including the fresh default, holds no subscription),
 * then the subscription registers. Tests that need a live subscription
 * without caring about the flow use this; tests pinning the gate call the
 * two steps explicitly.
 */
async function subscribe(mod, token, endpoint, devLabel) {
  await mod.pushService.updateSettings({ accessToken: token, enabled: true });
  return mod.pushService.registerSubscription({ accessToken: token, endpoint, keys: { p256dh: `B_${devLabel}`, auth: `A_${devLabel}` } });
}

/** Serve the assembled router; return base URL + closer. */
async function serve(mod) {
  const app = express();
  app.use(express.json());
  app.use("/api/social", mod.api);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { base: `http://127.0.0.1:${server.address().port}/api/social`, close: () => server.close() };
}

/* ---- ac-1: VAPID transport and identity-scoped subscriptions -------------- */

test("ac-1: registration persists an identity-scoped, per-device subscription record", async () => {
  const { mod, tokens, subs } = await pushFixture();
  await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: true });
  const result = await mod.pushService.registerSubscription({
    accessToken: tokens.bob,
    endpoint: "https://push.example.com/endpoint-1",
    keys: { p256dh: "B_key1", auth: "B_auth1" },
  });
  assert.equal(result.subscription._id, "https://push.example.com/endpoint-1", "the _id IS the endpoint — the replace-never-duplicate arbiter under concurrent registrations");
  const [stored] = await subs.find({});
  assert.equal(stored.identityId, BOB, "the subscription binds to the identity the session speaks for");
  assert.equal(stored.endpoint, "https://push.example.com/endpoint-1");
  assert.deepEqual(stored.keys, { p256dh: "B_key1", auth: "B_auth1" });
  assert.equal(stored.deviceId, "dev_bob", "per identity, per device — the session's device carries it");
  assert.ok(stored.createdAt && stored.lastSeen);
  assert.deepEqual(result.subscription, {
    _id: stored._id,
    identityId: BOB,
    endpoint: stored.endpoint,
    createdAt: stored.createdAt,
    lastSeen: stored.lastSeen,
  });
});

test("ac-1: re-registration replaces, never duplicates (same device, new endpoint)", async () => {
  const { mod, tokens, subs } = await pushFixture();
  await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: true });
  await mod.pushService.registerSubscription({ accessToken: tokens.bob, endpoint: "https://push.example.com/old", keys: { p256dh: "B_k", auth: "B_a" } });
  const second = await mod.pushService.registerSubscription({ accessToken: tokens.bob, endpoint: "https://push.example.com/new", keys: { p256dh: "B_k2", auth: "B_a2" } });
  const stored = await subs.find({});
  assert.equal(stored.length, 1, "the device's re-registration supersedes its older endpoint");
  assert.equal(stored[0].endpoint, "https://push.example.com/new");
  assert.equal(stored[0].keys.p256dh, "B_k2");
  assert.ok(second.subscription.lastSeen >= stored[0].createdAt);
});

test("ac-1: re-registering the SAME endpoint on one identity stays one row with identity preserved", async () => {
  const { mod, tokens, subs } = await pushFixture();
  await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: true });
  const first = await mod.pushService.registerSubscription({ accessToken: tokens.bob, endpoint: "https://push.example.com/e", keys: { p256dh: "B_k", auth: "B_a" } });
  await mod.pushService.registerSubscription({ accessToken: tokens.bob, endpoint: "https://push.example.com/e", keys: { p256dh: "B_k2", auth: "B_a2" } });
  const stored = await subs.find({});
  assert.equal(stored.length, 1);
  assert.equal(stored[0].createdAt, first.subscription.createdAt, "the identity's original registration time carries");
  assert.equal(stored[0].keys.p256dh, "B_k2", "fresh keys replace");
});

test("ac-1: duplicate endpoint rows (the Oct 15 live-hub race defect) collapse to one row on the next registration", async () => {
  const { mod, tokens, subs } = await pushFixture();
  await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: true });
  // The live noah.hub shape: two psb_-era rows for ONE endpoint, 1ms apart,
  // because two concurrent same-endpoint registrations both ran the old
  // find-then-insert (the enable flow's registration racing the mount-time
  // quiet re-subscribe).
  const legacyCreated = "2026-10-15T18:26:32.683Z";
  for (const _id of ["psb_a", "psb_b"]) {
    await subs.insertOne({ _id, identityId: BOB, endpoint: "https://push.example.com/e", keys: { p256dh: "B_k", auth: "B_a" }, deviceId: "dev_bob", createdAt: legacyCreated, lastSeen: legacyCreated });
  }
  await mod.pushService.registerSubscription({ accessToken: tokens.bob, endpoint: "https://push.example.com/e", keys: { p256dh: "B_k2", auth: "B_a2" } });
  const stored = await subs.find({});
  assert.equal(stored.length, 1, "legacy duplicate endpoint rows leave with the replace");
  assert.equal(stored[0]._id, "https://push.example.com/e");
  assert.equal(stored[0].createdAt, legacyCreated, "the identity's original registration time carries across the migration");
  assert.equal(stored[0].keys.p256dh, "B_k2");
});

test("ac-1: a shared tablet endpoint re-bound to another member replaces the binding", async () => {
  const { mod, tokens, subs } = await pushFixture();
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true });
  await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: true });
  await mod.pushService.registerSubscription({ accessToken: tokens.alice, endpoint: "https://push.example.com/tablet", keys: { p256dh: "B_k", auth: "B_a" } });
  await mod.pushService.registerSubscription({ accessToken: tokens.bob, endpoint: "https://push.example.com/tablet", keys: { p256dh: "B_k2", auth: "B_a2" } });
  const stored = await subs.find({});
  assert.equal(stored.length, 1, "one endpoint, one member — the browser's own re-registration");
  assert.equal(stored[0].identityId, BOB);
});

test("ac-1: the subscription routes register through the real express vertical", async () => {
  const { mod, tokens, subs } = await pushFixture();
  const { base, close } = await serve(mod);
  try {
    // The walked enable flow over the routes (PORCH-063): enabled=true
    // persists first, then the subscription registers.
    const enabled = await fetch(`${base}/push/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.bob}` },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enabled.status, 200);
    const registered = await fetch(`${base}/push/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.bob}` },
      body: JSON.stringify({ endpoint: "https://push.example.com/http", keys: { p256dh: "B_route", auth: "A_route" } }),
    });
    assert.equal(registered.status, 200);
    const body = await registered.json();
    assert.equal(body.subscription.identityId, BOB);

    const removed = await fetch(`${base}/push/subscriptions`, {
      method: "DELETE",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.bob}` },
      body: JSON.stringify({ endpoint: "https://push.example.com/http" }),
    });
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { removed: true });
    const stored = await subs.find({});
    assert.equal(stored.length, 0);

    const refused = await fetch(`${base}/push/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "https://push.example.com/x", keys: { p256dh: "B", auth: "A" } }),
    });
    assert.equal(refused.status, 401, "registration is a member-token surface");
  } finally {
    close();
  }
});

/* ---- ac-2: send pipeline, hub-enforced settings, live membership ---------- */

test("ac-2: reply and mention triggers resolve through the hub-enforced settings and deliver", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunset at the lake" });
  await mod.interactionService.comment({
    accessToken: tokens.bob,
    payload: { postId: post._id, parentId: null, body: "Beautiful evening!", mentions: [ALICE] },
    signature: devs.bob.signPayload({ postId: post._id, parentId: null, body: "Beautiful evening!", mentions: [ALICE] }),
  });
  const aliceComment = await mod.interactionService.comment({
    accessToken: tokens.alice,
    payload: { postId: post._id, parentId: null, body: "Thanks!" },
    signature: devs.alice.signPayload({ postId: post._id, parentId: null, body: "Thanks!" }),
  });
  await mod.interactionService.comment({
    accessToken: tokens.bob,
    payload: { postId: post._id, parentId: aliceComment.comment._id, body: "Replying to Alice" },
    signature: devs.bob.signPayload({ postId: post._id, parentId: aliceComment.comment._id, body: "Replying to Alice" }),
  });
  const mention = sender.sends.find((s) => s.plaintext.type === "mention");
  const reply = sender.sends.find((s) => s.plaintext.type === "reply");
  assert.ok(mention, "mentions deliver");
  assert.ok(reply, "replies deliver");
  assert.equal(mention.subscription.identityId, ALICE);
  // The composed envelope: the network-name main line, the actor line,
  // the excerpt per the law (PORCH-115). Content-only, nothing else.
  assert.deepEqual(mention.plaintext, {
    type: "mention",
    postId: post._id,
    commentId: mention.plaintext.commentId,
    sessionId: null,
    title: "Family",
    body: "Bob Mills: mentioned you\nBeautiful evening!",
  });
  assert.equal(reply.subscription.identityId, ALICE);
  assert.deepEqual(reply.plaintext, {
    type: "reply",
    postId: post._id,
    commentId: reply.plaintext.commentId,
    sessionId: null,
    title: "Family",
    // The reply excerpt is the responder's own reply text (Brian, Oct 20,
    // 2026), never the parent post's text.
    body: "Bob Mills: replied\nReplying to Alice",
  });
});

test("ac-2: reactions to your post deliver with the post text as the excerpt", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "First dance" });
  await mod.interactionService.react({
    accessToken: tokens.bob,
    payload: { postId: post._id, emoji: "🎉" },
    signature: devs.bob.signPayload({ postId: post._id, emoji: "🎉" }),
  });
  assert.equal(sender.sends.length, 1);
  assert.deepEqual(sender.sends[0].plaintext, {
    type: "reaction",
    postId: post._id,
    commentId: null,
    sessionId: null,
    title: "Family",
    body: "Bob Mills: 🎉\nFirst dance",
  });
  assert.equal(sender.sends[0].subscription.identityId, ALICE);
});

test("PORCH-115 ac-1: the main line is the origin network's display name as authored, and no hub-composed line carries the product name", async () => {
  const sender = senderOf(201);
  const { collections, mod, devs, tokens } = await pushFixture({ sender });
  await collections.networks.updateOne({ _id: FAMILY }, { $set: { name: "The Noah Family Network" } });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Waiting on insulation and an mechanicals inspection" });
  await mod.interactionService.react({
    accessToken: tokens.bob,
    payload: { postId: post._id, emoji: "🎉" },
    signature: devs.bob.signPayload({ postId: post._id, emoji: "🎉" }),
  });
  assert.equal(sender.sends.length, 1);
  const envelope = sender.sends[0].plaintext;
  // The main line is the authored display name, resolved live at compose.
  assert.equal(envelope.title, "The Noah Family Network");
  // The next line reads "{actor}: {event word or emoji}".
  assert.equal(envelope.body, "Bob Mills: 🎉\nWaiting on insulation and an mechanicals inspection");
  // No hub-composed line contains the product name.
  assert.equal(`${envelope.title}\n${envelope.body}`.includes("Porchlight"), false);
});

test("PORCH-115 ac-2: a group post whose display name does not resolve composes bare \"posted\" without error", async () => {
  const sender = senderOf(201);
  const { mod, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const result = await mod.pushService.notify({
    networkId: FAMILY,
    type: "groupPost",
    targetDids: [ALICE],
    postId: "p_gone",
    actorDid: BOB,
    // A group id that resolves to nothing: bare "posted" falls back.
    groupId: "grp_gone",
    excerpt: "Where has everyone gone",
  });
  assert.equal(result.sent, 1);
  assert.equal(sender.sends.length, 1);
  assert.deepEqual(sender.sends[0].plaintext, {
    type: "groupPost",
    postId: "p_gone",
    commentId: null,
    sessionId: null,
    title: "Family",
    body: "Bob Mills: posted\nWhere has everyone gone",
  });
});

test("PORCH-204: the jobResult class composes platform-voiced with no actor member — a job result never reads as a member's voice", async () => {
  const sender = senderOf(201);
  const { mod, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const result = await mod.pushService.notify({
    networkId: FAMILY,
    type: "jobResult",
    targetDids: [ALICE],
    excerpt: "Check guest house — the job failed. Result: lights still on.",
  });
  assert.equal(result.sent, 1);
  assert.deepEqual(sender.sends[0].plaintext, {
    type: "jobResult",
    postId: null,
    commentId: null,
    sessionId: null,
    title: "Family",
    body: "delivered a job result\nCheck guest house — the job failed. Result: lights still on.",
  });
  // The delivery law's plain route respects the member's notification
  // settings: the per-event switch gates at send time.
  const current = await mod.pushService.memberSettings({ accessToken: tokens.alice });
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { ...current.settings.events, jobResult: false } });
  const gated = await mod.pushService.notify({ networkId: FAMILY, type: "jobResult", targetDids: [ALICE], excerpt: "again" });
  assert.equal(gated.sent, 0);
  assert.equal(gated.skipped, 1);
  assert.equal(sender.sends.length, 1, "no second send attempt");
});

test("ac-2: without a live subscription there is no send attempt", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  await mod.interactionService.react({ accessToken: tokens.bob, payload: { postId: post._id, emoji: "❤️" }, signature: devs.bob.signPayload({ postId: post._id, emoji: "❤️" }) });
  assert.equal(sender.sends.length, 0);
});

test("ac-2: the global switch and per-event toggles gate at send time — never cached", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  const react = (emoji) =>
    mod.interactionService.react({
      accessToken: tokens.bob,
      payload: { postId: post._id, emoji },
      signature: devs.bob.signPayload({ postId: post._id, emoji }),
    });
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: false });
  await react("❤️");
  assert.equal(sender.sends.length, 0, "the hub-enforced switch stops the send");
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true }); // decision re-read now
  // The off write expired the subscription (an off-state identity holds
  // none — PORCH-063); the walked re-enable re-subscribes this device.
  await mod.pushService.registerSubscription({ accessToken: tokens.alice, endpoint: "https://push.example.com/alice", keys: { p256dh: "B_alice", auth: "A_alice" } });
  await react("🎉");
  assert.equal(sender.sends.length, 1, "the pipeline reads settings at send time, never caches");
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { reaction: false } });
  await react("🔥");
  assert.equal(sender.sends.length, 1, "the toggled-off event type produces no send attempt");
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { reaction: true } });
  await mod.interactionService.comment({
    accessToken: tokens.bob,
    payload: { postId: post._id, parentId: null, body: "Hello" },
    signature: devs.bob.signPayload({ postId: post._id, parentId: null, body: "Hello" }),
  });
  assert.equal(sender.sends.length, 1, "a root comment carries no covered trigger");
  const aliceComment = await mod.interactionService.comment({
    accessToken: tokens.alice,
    payload: { postId: post._id, parentId: null, body: "Root" },
    signature: devs.alice.signPayload({ postId: post._id, parentId: null, body: "Root" }),
  });
  await mod.interactionService.comment({
    accessToken: tokens.bob,
    payload: { postId: post._id, parentId: aliceComment.comment._id, body: "Real reply" },
    signature: devs.bob.signPayload({ postId: post._id, parentId: aliceComment.comment._id, body: "Real reply" }),
  });
  assert.equal(sender.sends.length, 2, "enabled pairs deliver on the SAME subscription");
  assert.equal(sender.sends[1].plaintext.type, "reply");
  assert.equal(sender.sends[1].subscription.identityId, ALICE);
});

test("ac-2: the gating matrix is enforced over ROUTE-persisted settings — every matrix element rides HTTP routes", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens, settings, subs } = await pushFixture({ sender });
  const { base, close } = await serve(mod);
  const route = async (path, token, body, method = "POST") => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      ...(method === "GET" || method === "DELETE" ? {} : { body: JSON.stringify(body) }),
    });
    assert.ok([200, 201].includes(res.status), `${method} ${path} succeeded`);
    return res.json();
  };
  const putSettings = async (body) => route("/push/settings", tokens.alice, body, "PUT");
  try {
    // Registration, authorship, settings writes, and every trigger below
    // ride the routes on the real express vertical — nothing about this
    // matrix is service-injected. The walked enable flow (PORCH-063)
    // persists enabled=true BEFORE the subscription registers.
    await putSettings({ enabled: true });
    // Bob's own walk lands his row before his registration registers.
    const bobEnabled = await fetch(`${base}/push/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.bob}` },
      body: JSON.stringify({ enabled: true }),
    });
    assert.ok([200, 201].includes(bobEnabled.status), "bob's walked enable persists");
    await route("/push/subscriptions", tokens.alice, { endpoint: "https://push.example.com/routes", keys: { p256dh: "B_routes", auth: "A_routes" } });
    await route("/push/subscriptions", tokens.bob, { endpoint: "https://push.example.com/revoked", keys: { p256dh: "B_revoked", auth: "A_revoked" } });
    const { post: sunday } = await route("/posts", tokens.alice, {
      payload: { type: "text", text: "Sunday dinner at six" },
      signature: devs.alice.signPayload({ type: "text", text: "Sunday dinner at six" }),
    });
    const react = (emoji) =>
      route(`/posts/${sunday._id}/reactions`, tokens.bob, {
        payload: { postId: sunday._id, emoji },
        signature: devs.bob.signPayload({ postId: sunday._id, emoji }),
      });

    // The global switch gates at send time — the PUT route persisted it —
    // and a switch-off write also clears alice's stored subscription (an
    // off-state identity holds none), so later gates re-register. The
    // fresh default had already refused any registration before the walk.
    await putSettings({ enabled: false });
    await react("❤️");
    assert.equal(sender.sends.length, 0, "the route-persisted switch stops the send");
    assert.equal((await subs.find({ identityId: ALICE })).length, 0, "the switch-off write expired the off-state identity's subscriptions");
    await putSettings({ enabled: true, events: { reaction: false } });
    await route("/push/subscriptions", tokens.alice, { endpoint: "https://push.example.com/routes", keys: { p256dh: "B_routes", auth: "A_routes" } });
    await react("🎉");
    assert.equal(sender.sends.length, 0, "the toggled-off event type produces no send attempt");
    await putSettings({ enabled: true, events: { reaction: true } });
    await react("🔥");
    assert.equal(sender.sends.length, 1, "enabled pairs deliver over the route-registered subscription");

    // Per-network mutes gate at send time — and the GET route's read-back
    // is the same persisted row the pipeline reads on the next send.
    await putSettings({ enabled: true, mutes: [FAMILY] });
    const readBack = await route("/push/settings", tokens.alice, null, "GET");
    assert.deepEqual(readBack.settings.mutes, [FAMILY]);
    const [persisted] = await settings.find({});
    assert.deepEqual(persisted.mutes, [FAMILY], "the pipeline's enforcement source is the route-persisted row");
    assert.equal(persisted.events.reaction, true);
    await react("🥳");
    assert.equal(sender.sends.length, 1, "the muted origin stays silent");
    await putSettings({ enabled: true, mutes: [] });
    await react("💯");
    assert.equal(sender.sends.length, 2, "clearing the mute restores delivery");

    // Reply trigger through the comment route: a root comment carries no
    // covered trigger; the nested reply delivers.
    const root = await route(`/posts/${sunday._id}/comments`, tokens.alice, {
      payload: { postId: sunday._id, parentId: null, body: "Root" },
      signature: devs.alice.signPayload({ postId: sunday._id, parentId: null, body: "Root" }),
    });
    await route(`/posts/${sunday._id}/comments`, tokens.bob, {
      payload: { postId: sunday._id, parentId: root.comment._id, body: "We'll bring pie" },
      signature: devs.bob.signPayload({ postId: sunday._id, parentId: root.comment._id, body: "We'll bring pie" }),
    });
    assert.equal(sender.sends.length, 3, "enabled reply pairs deliver through the comment route");
    assert.equal(sender.sends[2].plaintext.type, "reply");

    // The member-controlled groupPost toggle gates through the routes.
    const { group } = await route("/groups", tokens.alice, { name: "Picnic", members: [OWNER, ALICE, BOB] });
    await putSettings({ enabled: true, events: { groupPost: true } });
    await route("/posts", tokens.bob, {
      payload: { type: "text", groupId: group._id, text: "Potluck list" },
      signature: devs.bob.signPayload({ type: "text", groupId: group._id, text: "Potluck list" }),
    });
    assert.equal(sender.sends[3].plaintext.type, "groupPost", "the toggle-on member receives the group post");
    await putSettings({ enabled: true, events: { groupPost: false } });
    await route("/posts", tokens.bob, {
      payload: { type: "text", groupId: group._id, text: "Rain check" },
      signature: devs.bob.signPayload({ type: "text", groupId: group._id, text: "Rain check" }),
    });
    assert.equal(sender.sends.length, 4, "the toggled-off groupPost class produces no further send");
    // PORCH-108 ac-3: no backfill — the persisted OFF toggle reads verbatim
    // on the next read; the shipping change never touches a stored row.
    const keptOff = await route("/push/settings", tokens.alice, null, "GET");
    assert.equal(keptOff.settings.events.groupPost, false, "the recorded OFF toggle is kept verbatim");

    // Removed member: bob's post still stands, alice reacts — deliverability
    // died at the revocation write (revoked through the console route).
    const { post: bobPost } = await route("/posts", tokens.bob, {
      payload: { type: "text", text: "Before leaving" },
      signature: devs.bob.signPayload({ type: "text", text: "Before leaving" }),
    });
    await route("/console/members/revoke", tokens.owner, { did: BOB });
    await route(`/posts/${bobPost._id}/reactions`, tokens.alice, {
      payload: { postId: bobPost._id, emoji: "👋" },
      signature: devs.alice.signPayload({ postId: bobPost._id, emoji: "👋" }),
    });
    assert.equal(sender.sends.length, 4, "the removed member produces no send attempt");
    assert.equal((await subs.find({})).length, 2, "bob's subscription survives for OTHER networks' reach");
  } finally {
    close();
  }
});

test("ac-2: muted networks produce no send attempt", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, mutes: [FAMILY] });
  await mod.interactionService.react({ accessToken: tokens.bob, payload: { postId: post._id, emoji: "❤️" }, signature: devs.bob.signPayload({ postId: post._id, emoji: "❤️" }) });
  assert.equal(sender.sends.length, 0, "the muted origin stays silent");
  const refused = await mod.pushService
    .updateSettings({ accessToken: tokens.alice, enabled: true, mutes: ["net_stranger"] })
    .catch((error) => error);
  assert.equal(refused.code, "E_PUSH_MUTE_NOT_MEMBER", "mutes of networks without live membership are refused");
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, mutes: [] });
  await mod.interactionService.react({ accessToken: tokens.bob, payload: { postId: post._id, emoji: "🎉" }, signature: devs.bob.signPayload({ postId: post._id, emoji: "🎉" }) });
  assert.equal(sender.sends.length, 1, "clearing the mute restores delivery at the next send");
});

test("ac-2: a removed member is unreachable at the same write that revoked them", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.bob, "https://push.example.com/bob", "bob");
  const bobPost = await mkPost(mod, tokens.bob, devs.bob, { type: "text", text: "Before leaving" });
  await mod.membershipService.revokeMember({ networkId: FAMILY, did: BOB });
  // Alice reacts to bob's still-standing post — the trigger fires for bob:
  await mod.interactionService.react({
    accessToken: tokens.alice,
    payload: { postId: bobPost._id, emoji: "❤️" },
    signature: devs.alice.signPayload({ postId: bobPost._id, emoji: "❤️" }),
  });
  assert.equal(sender.sends.length, 0, "the revoked member resolves against nothing — no send attempt");
});

test("ac-2: new member joined notifies owner and delegates at the admission write", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.owner, "https://push.example.com/owner", "owner");
  await subscribe(mod, tokens.bob, "https://push.example.com/bob", "bob");
  const invite = await mod.inviteService.issue({ networkId: FAMILY });
  await mod.membershipService.admit({
    code: invite.token,
    identityAccessToken: "did:porch:test-pip",
    deviceId: devs.pip.deviceId,
    devicePublicKeyJwk: devs.pip.publicKeyJwk,
    signature: devs.pip.sign(`porchlight-join:${invite.token}`),
  });
  const joined = sender.sends.filter((s) => s.plaintext.type === "joined");
  assert.equal(joined.length, 1);
  assert.deepEqual(joined[0].plaintext, {
    type: "joined",
    postId: null,
    commentId: null,
    sessionId: null,
    title: "Family",
    // Owner event, no excerpt; the fixture's joining member carries no
    // display name, so the bare event word composes (never an invented
    // name, never product copy).
    body: "joined",
  });
  assert.equal(joined[0].subscription.identityId, OWNER, "the owner learns the join");
  assert.equal(sender.sends.some((s) => s.subscription.identityId === BOB), false, "plain members are not recipients");
});

test("ac-2: a device-link request notifies the origin's owner", async () => {
  const sender = senderOf(201);
  const { mod, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.owner, "https://push.example.com/owner", "owner");
  await subscribe(mod, tokens.bob, "https://push.example.com/bob", "bob");
  const result = await mod.pushService.notifyDeviceLink({ did: BOB });
  assert.equal(result.sent, 1);
  const link = sender.sends.filter((s) => s.plaintext.type === "deviceLink");
  assert.equal(link.length, 1);
  assert.deepEqual(link[0].plaintext, {
    type: "deviceLink",
    postId: null,
    commentId: null,
    sessionId: null,
    title: "Family",
    body: "Bob Mills: requested to link a device",
  });
  assert.equal(link[0].subscription.identityId, OWNER);
});

test("ac-2: group posts deliver by default once enabled; the member's toggle gates them off", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  await subscribe(mod, tokens.bob, "https://push.example.com/bob", "bob");
  const group = await mod.groupService.create({ networkId: FAMILY, name: "Picnic", members: [OWNER, ALICE, BOB], createdBy: OWNER });
  // PORCH-108 (Brian, Oct 19, 2026): the member walked the enable flow —
  // group posts ride the shipped default-ON toggle from now on.
  const post1 = await mkPost(mod, tokens.owner, devs.owner, { type: "text", groupId: group._id, text: "Picnic planning" });
  const defaultSends = sender.sends.filter((s) => s.plaintext.type === "groupPost");
  assert.equal(defaultSends.length, 2, "both enabled members receive the group post with zero event writes");
  assert.deepEqual(defaultSends[0].plaintext, {
    type: "groupPost",
    postId: post1._id,
    commentId: null,
    sessionId: null,
    title: "Family",
    // The group's display name resolves onto the actor line (PORCH-115).
    body: "Brian Rivers: posted in Picnic\nPicnic planning",
  });
  assert.equal(defaultSends[0].subscription.identityId, ALICE, "the enabled members receive, the author never does");
  assert.equal(defaultSends[1].subscription.identityId, BOB);
  // The toggle still gates: the member's explicit OFF act suppresses
  // exactly their own delivery.
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { groupPost: false } });
  await mkPost(mod, tokens.owner, devs.owner, { type: "text", groupId: group._id, text: "Rain check" });
  const afterSends = sender.sends.filter((s) => s.plaintext.type === "groupPost");
  assert.equal(afterSends.length, 3, "only the still-toggled-on member receives after the explicit OFF");
  assert.equal(afterSends[2].subscription.identityId, BOB, "alice's OFF suppressed only her own delivery");
  assert.ok(afterSends[2].plaintext.postId !== post1._id);
});

/* ---- ac-3: encrypted, content-only payloads ------------------------------- */

test("ac-3: the plaintext whitelist carries content only; unknown and forbidden fields never ride", () => {
  const plaintext = pushPlaintext({ type: "reply", postId: "p_1", commentId: "c_1", title: "Family", body: "Bob Mills: replied\nSee you there", voteCount: 3, upvotes: 2, extra: "x" });
  assert.deepEqual(Object.keys(plaintext).sort(), ["body", "commentId", "postId", "sessionId", "title", "type"]);
  assert.deepEqual(plaintext, {
    type: "reply",
    postId: "p_1",
    commentId: "c_1",
    sessionId: null,
    title: "Family",
    body: "Bob Mills: replied\nSee you there",
  });
  const long = "x".repeat(300);
  assert.ok(pushExcerpt(long).length <= 201);
  assert.equal(pushExcerpt("  spaced  "), "spaced");
  assert.equal(pushExcerpt(null), null);
  // The composed caps (PORCH-115 ac-4): long network display names
  // truncate on the main line; the body stays under the renderer's decode
  // cap.
  const longTitle = pushTitle("y".repeat(80));
  assert.ok(longTitle.length <= 65);
  assert.ok(longTitle.endsWith("…"));
  assert.equal(pushTitle(" The Noah Family Network "), "The Noah Family Network");
  assert.equal(pushTitle(null), null);
  assert.ok(pushPlaintext({ type: "reply", title: "Family", body: "a\n" + "z".repeat(400) }).body.length <= 301);
  assert.deepEqual(DEFAULT_EVENT_SWITCHES, { reply: true, reaction: true, mention: true, groupPost: true, joined: true, deviceLink: true, jobResult: true, agentMessage: true });
});

test("ac-3: a real push decrypts with the subscription's own keys and carries content-only plaintext", { timeout: 15000 }, async (t) => {
  // The capture relay stands in for the vendor push relay: it records
  // exactly the bytes web-push would ship (encrypted with the
  // subscription's keys, VAPID-authenticated).
  const captured = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      captured.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(201, { location: "https://push.example.com/" });
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/relays/relay-a/send`;
  t.after(() => server.close());
  // web-push speaks HTTPS; the local relay speaks plain HTTP on 127.0.0.1.
  // The swap only bypasses TLS — the full real sender path (compose →
  // encrypt → request details) runs against the capture.
  const realHttpsRequest = https.request;
  https.request = (options, callback) => {
    if (options && String(options.hostname || "").endsWith("127.0.0.1")) {
      return http.request({ ...options, protocol: "http:" }, callback);
    }
    return realHttpsRequest(options, callback);
  };
  t.after(() => {
    https.request = realHttpsRequest;
  });

  const { mod, devs, tokens } = await pushFixture(); // default sender = the real web-push client
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true });
  // The member's device holds the private half (never shipped); the
  // subscription presents the public key material only.
  const client = createECDH("prime256v1");
  client.generateKeys();
  const clientPub = client.getPublicKey().toString("base64url");
  const auth = randomBytes(16).toString("base64url");
  await mod.pushService.registerSubscription({ accessToken: tokens.alice, endpoint, keys: { p256dh: clientPub, auth } });

  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Lake morning" });
  await mod.interactionService.react({
    accessToken: tokens.bob,
    payload: { postId: post._id, emoji: "🌅" },
    signature: devs.bob.signPayload({ postId: post._id, emoji: "🌅" }),
  });

  assert.equal(captured.length, 1);
  const { headers, body } = captured[0];
  assert.equal(headers["content-encoding"], "aes128gcm");
  assert.ok(String(headers.authorization).startsWith("vapid "), "the send carries VAPID server authentication");
  // web-push's protocol default retention (the relay holds the ciphertext).
  assert.equal(headers.ttl, "2419200");

  // RFC 8291 §4 + RFC 8188 §2.2 with the DEVICE's private key — the vendor
  // relay holds none of this and ships only ciphertext it cannot read.
  // Chain (http_ece's aes128gcm): secret = HKDF(authSecret, ECDH, "WebPush:
  // info\0"+receiverPub+senderPub, 32); prk = HKDF-extract(recordSalt,
  // secret); key/nonce = HKDF-expand(prk, "Content-Encoding: <encoding>\0").
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const senderPub = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);

  const hkdfExpand = (prk, info, length) => {
    const blocks = [];
    let t = Buffer.alloc(0);
    let counter = 1;
    while (Buffer.concat(blocks).length < length) {
      t = createHmac("sha256", prk).update(Buffer.concat([t, info, Uint8Array.of(counter)])).digest();
      blocks.push(t);
      counter += 1;
    }
    return Buffer.concat(blocks).subarray(0, length);
  };
  const ek = createHmac("sha256", Buffer.from(auth, "base64url")).update(client.computeSecret(senderPub)).digest();
  const secret = hkdfExpand(
    ek,
    Buffer.concat([Buffer.from("WebPush: info\0"), Buffer.from(clientPub, "base64url"), senderPub]),
    32,
  );
  const prk = createHmac("sha256", salt).update(secret).digest();
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0"), 12);
  // Single record: counter 0 leaves the base nonce unchanged.
  const decipher = createDecipheriv("aes-128-gcm", cek, Buffer.from(nonce));
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  let end = padded.length - 1;
  while (padded[end] === 0 && end > 0) {
    end -= 1;
  }
  assert.equal(padded[end], 2, "the aes128gcm padding delimiter");
  const plaintext = JSON.parse(Buffer.from(padded.subarray(0, end)).toString("utf8"));
  assert.deepEqual(plaintext, {
    type: "reaction",
    postId: post._id,
    commentId: null,
    sessionId: null,
    title: "Family",
    body: "Bob Mills: 🌅\nLake morning",
  });
});

/* ---- ac-4: revocation kill, lifecycle cleanup, zero phone-home ------------ */

test("ac-4: a 410 endpoint response expires the stored subscription server-side, log-only", async () => {
  const sender = senderOf(410);
  const logLines = [];
  const { mod, devs, tokens, subs } = await pushFixture({ sender, log: (line) => logLines.push(line) });
  await subscribe(mod, tokens.alice, "https://push.example.com/dying", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  await mod.interactionService.react({ accessToken: tokens.bob, payload: { postId: post._id, emoji: "❤️" }, signature: devs.bob.signPayload({ postId: post._id, emoji: "❤️" }) });
  const stored = await subs.find({});
  assert.equal(stored.length, 0, "the 410 expired the subscription");
  const expired = logLines.filter((line) => line.includes("push.subscription.expired"));
  assert.equal(expired.length, 1, "the expiry lands in the local structured log");
  assert.ok(expired[0].includes("410"));
  assert.ok(expired[0].includes(`"identityId":"${ALICE}"`));
  // No error fanout: the reaction write completes normally.
  const counted = await mod.interactionService.reactionsFor({ accessToken: tokens.alice, postId: post._id });
  assert.equal(counted.reactions.length, 1);
});

test("ac-4: transient failure takes one bounded retry then drop; a recovered retry delivers", async () => {
  const sender = senderOf(503, 503);
  const logLines = [];
  const { mod, devs, tokens, subs } = await pushFixture({ sender, log: (line) => logLines.push(line) });
  await subscribe(mod, tokens.alice, "https://push.example.com/flaky", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  await mod.interactionService.react({ accessToken: tokens.bob, payload: { postId: post._id, emoji: "❤️" }, signature: devs.bob.signPayload({ postId: post._id, emoji: "❤️" }) });
  assert.equal(sender.sends.length, 2, "exactly one bounded retry after the first failure");
  assert.equal(sender.sends[0].subscription._id, sender.sends[1].subscription._id, "the retry aims at the same subscription");
  assert.equal((await subs.find({})).length, 1, "a transient failure never expires the subscription");
  assert.ok(logLines.some((line) => line.includes("push.send.dropped")));

  // A transient failure that recovers on the one retry delivers.
  const recovering = senderOf(503, 201);
  const recoveringFx = await pushFixture({ sender: recovering });
  await subscribe(recoveringFx.mod, recoveringFx.tokens.alice, "https://push.example.com/recovering", "alice");
  const post2 = await mkPost(recoveringFx.mod, recoveringFx.tokens.alice, recoveringFx.devs.alice, { type: "text", text: "Sunday" });
  await recoveringFx.mod.interactionService.react({
    accessToken: recoveringFx.tokens.bob,
    payload: { postId: post2._id, emoji: "❤️" },
    signature: recoveringFx.devs.bob.signPayload({ postId: post2._id, emoji: "❤️" }),
  });
  assert.equal(recovering.sends.length, 2, "one failure + one retry");
  assert.equal((await recoveringFx.subs.find({})).length, 1, "the subscription survives the recovered retry");
});

test("ac-4: a relay reject's status and reason ride the drop line — the delivery discriminator", async () => {
  // Apple's relay class rejects with 403 and a JSON reason body
  // ({"reason":"BadJwtToken"}): the drop line must carry both, or a live
  // hub under test stays undiagnosable (Oct 15 finding).
  const sender = async () => ({ statusCode: 403, body: '{"reason":"BadJwtToken"}' });
  const logLines = [];
  const { mod, devs, tokens } = await pushFixture({ sender, log: (line) => logLines.push(line) });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  await mod.interactionService.react({
    accessToken: tokens.bob,
    payload: { postId: post._id, emoji: "❤️" },
    signature: devs.bob.signPayload({ postId: post._id, emoji: "❤️" }),
  });
  const dropped = logLines.find((line) => line.includes("push.send.dropped"));
  assert.ok(dropped, "the drop lands in the local structured log");
  assert.ok(dropped.includes('"statusCode":403'), "the drop line carries the relay status");
  assert.ok(dropped.includes("BadJwtToken"), "the drop line carries the relay's own reason");
  assert.ok(dropped.includes(`"identityId":"${ALICE}"`));
  // The 403 class never expires the row: the deliverable machinery state
  // (the bad-subject fix heals it) must survive for the next send.
});

test("ac-4: delivery outcomes land only in the local structured log — a sender crash never fans out", async () => {
  const crashy = async () => {
    throw new Error("tls hang");
  };
  const logLines = [];
  const { mod, devs, tokens } = await pushFixture({ sender: crashy, log: (line) => logLines.push(line) });
  await subscribe(mod, tokens.alice, "https://push.example.com/crashy", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  await mod.interactionService.react({
    accessToken: tokens.bob,
    payload: { postId: post._id, emoji: "❤️" },
    signature: devs.bob.signPayload({ postId: post._id, emoji: "❤️" }),
  });
  assert.ok(logLines.some((line) => line.includes("push.send.dropped")), "the outcome is a log line, locally");
  assert.ok(logLines.every((line) => line.includes('"kind":"push"')), "every delivery outcome rides the push log kind");
});

test("ac-4: every silent skip class lands a local structured line — the trail's no-send discriminator", async () => {
  const sender = senderOf(201);
  const logLines = [];
  const { mod, devs, tokens } = await pushFixture({ sender, log: (line) => logLines.push(line) });
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  const react = (emoji) =>
    mod.interactionService.react({
      accessToken: tokens.bob,
      payload: { postId: post._id, emoji },
      signature: devs.bob.signPayload({ postId: post._id, emoji }),
    });
  const skippedAs = (reason) => {
    const line = logLines.find(
      (l) => l.includes("push.send.skipped") && l.includes(`"reason":"${reason}"`) && l.includes(`"identityId":"${ALICE}"`),
    );
    assert.ok(line, `the ${reason} skip lands in the local structured log`);
    return line;
  };
  // No settings row (the fresh default) — the master switch skips first.
  await react("⭐");
  assert.equal(sender.sends.length, 0);
  await skippedAs("switch_off");
  // Enabled, but the identity holds zero subscription rows (the Oct 15
  // compound state: cards read on, nothing was ever registered).
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true });
  await react("🌟");
  assert.equal(sender.sends.length, 0);
  await skippedAs("no_subscription");
  // Subscribe, then toggle the event type off.
  await mod.pushService.registerSubscription({ accessToken: tokens.alice, endpoint: "https://push.example.com/alice", keys: { p256dh: "B_alice", auth: "A_alice" } });
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { reaction: false } });
  await react("✨");
  assert.equal(sender.sends.length, 0);
  await skippedAs("event_disabled");
  // Toggle back on, mute the origin network.
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { reaction: true }, mutes: [FAMILY] });
  await react("💗");
  assert.equal(sender.sends.length, 0);
  await skippedAs("network_muted");
  // Unmute: the same enabled pair delivers.
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { reaction: true }, mutes: [] });
  await react("💫");
  assert.equal(sender.sends.length, 1);
  assert.ok(logLines.some((line) => line.includes("push.send.ok")));
});

test("ac-4: a hub boot without an injected log sink still lands push lines on the hub log (deployed-hub shape)", async () => {
  const sender = senderOf(201);
  // The deployed entrypoint wires no log sink: the outcome must survive as
  // the auth-failure capture's console fallback (stdout → logs/hub.log),
  // never dropped.
  const { mod, devs, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/alice", "alice");
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  const written = [];
  const original = console.log;
  console.log = (line) => written.push(line);
  try {
    await mod.interactionService.react({
      accessToken: tokens.bob,
      payload: { postId: post._id, emoji: "❤️" },
      signature: devs.bob.signPayload({ postId: post._id, emoji: "❤️" }),
    });
  } finally {
    console.log = original;
  }
  assert.equal(sender.sends.length, 1);
  assert.ok(written.some((line) => line.includes("push.send.ok")), "the delivery outcome lands with no sink wired");
  assert.ok(written.some((line) => line.includes('"kind":"push"')), "the fallback line carries the push kind");
});

/* ---- ac-5: iOS gate honored, no workaround; the route serves the key ------ */

test("ac-5: the subscription route serves the VAPID public key; registration needs no capability gate", async () => {
  const { mod, vapidKeys, tokens } = await pushFixture();
  const { base, close } = await serve(mod);
  try {
    const vapid = await fetch(`${base}/push/vapid`);
    assert.equal(vapid.status, 200);
    const body = await vapid.json();
    assert.deepEqual(body, { publicKey: vapidKeys.publicKey, available: true });

    // No workaround, no capability sniffing: any browser that completes the
    // subscription handshake registers with endpoint + keys only (the
    // iOS 16.4+ gate is the browser's own; the server never fakes one past
    // it) — after the walked enable flow (PORCH-063) persisted enabled=true.
    await fetch(`${base}/push/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.bob}` },
      body: JSON.stringify({ enabled: true }),
    });
    const registered = await fetch(`${base}/push/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.bob}` },
      body: JSON.stringify({ endpoint: "https://push.example.com/any-class", keys: { p256dh: "B_c", auth: "A_c" } }),
    });
    assert.equal(registered.status, 200);
  } finally {
    close();
  }
});

test("ac-5: the settings routes read and update the hub-enforced member controls", async () => {
  const { mod, tokens } = await pushFixture();
  const { base, close } = await serve(mod);
  try {
    const fresh = await fetch(`${base}/push/settings`, { headers: { authorization: `Bearer ${tokens.alice}` } });
    const freshBody = await fresh.json();
    // PORCH-063 ac-1: the fresh identity's unset row resolves the opt-in
    // default — enabled=false, never the pre-PORCH-063 born-on default.
    // PORCH-088: the row carries the groups member (empty; unset resolves ON).
    // PORCH-108: groupPost rides the default-ON side.
    assert.deepEqual(freshBody.settings, {
      enabled: false,
      events: { reply: true, reaction: true, mention: true, groupPost: true, joined: true, deviceLink: true, jobResult: true, agentMessage: true },
      mutes: [],
      groups: {},
    });
    const updated = await fetch(`${base}/push/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.alice}` },
      body: JSON.stringify({ enabled: true, events: { reply: false }, mutes: [FAMILY] }),
    });
    assert.equal(updated.status, 200);
    const reread = await (await fetch(`${base}/push/settings`, { headers: { authorization: `Bearer ${tokens.alice}` } })).json();
    assert.equal(reread.settings.events.reply, false, "the per-event toggle persists for the hub to enforce");
    // PORCH-108 ac-4 (Brian, Oct 19, 2026): the full-row-replace defaults
    // carry the ON side — a PUT omitting the groupPost key lands it on.
    assert.equal(reread.settings.events.groupPost, true, "the absent groupPost key resolved the shipped ON default");
    const refused = await fetch(`${base}/push/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.alice}` },
      body: JSON.stringify({ enabled: true, mutes: ["net_stranger"] }),
    });
    assert.equal(refused.status, 403);
  } finally {
    close();
  }
});

/* ---- ac-2: the gating matrix rides the ROUTES ----------------------------- */

test("ac-2: settings written through the PUT route gate real trigger writes — the matrix against persisted route state", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Sunday" });
  const react = (emoji) =>
    mod.interactionService.react({
      accessToken: tokens.bob,
      payload: { postId: post._id, emoji },
      signature: devs.bob.signPayload({ postId: post._id, emoji }),
    });
  const put = (body) =>
    fetch(`${base}/push/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.alice}` },
      body: JSON.stringify(body),
    });
  const { base, close } = await serve(mod);
  try {
    // Every gate below is written through the HTTP route (the same
    // route → controller → service → model path the hub serves) into
    // the persisted push_settings row — the send pipeline enforces those
    // rows at send time; nothing is ever fixture-injected. PUT is a
    // full-row replace (absent event keys reset to defaults), so each
    // gate's PUT carries the toggles it intends: the previous gate's
    // state is turned back on so exactly one gate is operative per step.
    // The walked enable flow (PORCH-063) leads: enabled=true persists
    // before the subscription registers, and a later off PUT clears it —
    // so each gate that turns the master switch back on re-registers.
    await put({ enabled: true });
    await mod.pushService.registerSubscription({ accessToken: tokens.alice, endpoint: "https://push.example.com/routed", keys: { p256dh: "B_r", auth: "A_r" } });

    await put({ enabled: false });
    await react("1️⃣");
    assert.equal(sender.sends.length, 0, "the route-written global switch stops the send");

    await put({ enabled: true, events: { reaction: false } });
    await mod.pushService.registerSubscription({ accessToken: tokens.alice, endpoint: "https://push.example.com/routed", keys: { p256dh: "B_r", auth: "A_r" } });
    await react("2️⃣");
    assert.equal(sender.sends.length, 0, "the route-written toggled-off event type produces no send attempt");

    await put({ enabled: true, events: { reaction: true }, mutes: [FAMILY] });
    await react("3️⃣");
    assert.equal(sender.sends.length, 0, "the route-written network mute stops the send with the type toggle back on");

    await put({ enabled: true, events: { reaction: false }, mutes: [] });
    const aliceComment = await mod.interactionService.comment({
      accessToken: tokens.alice,
      payload: { postId: post._id, parentId: null, body: "Root" },
      signature: devs.alice.signPayload({ postId: post._id, parentId: null, body: "Root" }),
    });
    await mod.interactionService.comment({
      accessToken: tokens.bob,
      payload: { postId: post._id, parentId: aliceComment.comment._id, body: "Real reply" },
      signature: devs.bob.signPayload({ postId: post._id, parentId: aliceComment.comment._id, body: "Real reply" }),
    });
    assert.equal(sender.sends.length, 1, "the enabled pair delivers against the persisted route state");
    assert.equal(sender.sends[0].plaintext.type, "reply", "the deliver rides the reply trigger while the reaction toggle stays off");

    // GET over the wire reads back the same persisted row the sends gated on.
    const read = await (await fetch(`${base}/push/settings`, { headers: { authorization: `Bearer ${tokens.alice}` } })).json();
    assert.deepEqual(read.settings, { enabled: true, events: { ...DEFAULT_EVENT_SWITCHES, reaction: false }, mutes: [], groups: {} });
  } finally {
    close();
  }
});

test("ac-4: a member removed mid-life resolves against nothing on every later trigger", async () => {
  const sender = senderOf(201);
  const { mod, membership, subs, tokens } = await pushFixture({ sender });
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true });
  await mod.pushService.registerSubscription({ accessToken: tokens.alice, endpoint: "https://push.example.com/alice", keys: { p256dh: "B_l", auth: "A_l" } });
  const result = await mod.pushService.notify({
    networkId: FAMILY,
    type: "reply",
    targetDids: [ALICE],
    postId: "p_late",
    commentId: "c_late",
    actorDid: BOB,
    excerpt: "late trigger",
  });
  assert.equal(result.sent, 1);
  await membership.revokeMember({ networkId: FAMILY, did: ALICE });
  const after = await mod.pushService.notify({
    networkId: FAMILY,
    type: "reply",
    targetDids: [ALICE],
    postId: "p_late",
    commentId: "c_late",
    actorDid: BOB,
    excerpt: "late trigger",
  });
  assert.equal(after.sent, 0, "deliverability died at the revocation write");
  const stored = await subs.find({});
  assert.equal(stored.length, 1, "the identity's subscription is NOT deleted: other networks' reach persists");
  assert.equal(sender.sends.length, 1);
});
/* ---- PORCH-063: the opt-in default (Brian, Oct 13, 2026) ------------------ */

test("PORCH-063 ac-1: a fresh identity and a freshly created row both resolve enabled=false", async () => {
  const { mod, tokens, settings } = await pushFixture();
  // Unset: no row exists — the resolver falls to the off default, with no
  // write and no throw.
  assert.deepEqual((await settings.find({})), [], "a fresh identity carries no settings row");
  const unset = await mod.pushService.memberSettings({ accessToken: tokens.alice });
  assert.equal(unset.settings.enabled, false, "the unset identity resolves the opt-in default");
  assert.deepEqual((await settings.find({})), [], "resolution never creates a row as a side effect");
  // Freshly created: the member's first write resolves the row with
  // enabled=false (a fresh default row is NOT the born-on default).
  const created = await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: false });
  assert.equal(created.settings.enabled, false);
  const [row] = await settings.find({ identityId: BOB });
  assert.equal(row.enabled, false, "the created row persists enabled=false");
  // The per-event defaults survive the flip, but they never deliver while
  // the master switch is off.
  assert.deepEqual(row.events, { reply: true, reaction: true, mention: true, groupPost: true, joined: true, deviceLink: true, jobResult: true, agentMessage: true });
});

test("PORCH-063 ac-1: an off-state member (default or pre-set) produces no send attempt for any event — no composition, no Web Push", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens } = await pushFixture({ sender });
  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Quiet by default" });
  const react = (emoji) =>
    mod.interactionService.react({
      accessToken: tokens.bob,
      payload: { postId: post._id, emoji },
      signature: devs.bob.signPayload({ postId: post._id, emoji }),
    });
  const reply = () =>
    mod.interactionService.comment({
      accessToken: tokens.bob,
      payload: { postId: post._id, parentId: null, body: "Hello Alice", mentions: [ALICE] },
      signature: devs.bob.signPayload({ postId: post._id, parentId: null, body: "Hello Alice", mentions: [ALICE] }),
    });
  // The unset-default path (no row): no send for any covered event.
  await react("❤️");
  await reply();
  assert.equal(sender.sends.length, 0, "the unset default produces no send attempt");
  assert.equal(sender.sends.some((s) => s.plaintext), false, "no plaintext was ever composed for an off-state member");
  // The pre-existing off row with explicit toggles/mutes on the covered
  // class: the master switch still stops everything (the gating matrix
  // extends to the default row).
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: false, events: { reaction: true }, mutes: [] });
  await react("🎉");
  assert.equal(sender.sends.length, 0, "an off row with on toggles still produces no send attempt");
});

test("PORCH-063 ac-2: registration gates on the switch — an off-state identity holds no subscription anywhere", async () => {
  const { mod, tokens, subs } = await pushFixture();
  // The fresh default (no row): registration is refused.
  const fresh = await mod.pushService
    .registerSubscription({ accessToken: tokens.alice, endpoint: "https://push.example.com/never-enabled", keys: { p256dh: "B_o", auth: "A_o" } })
    .catch((error) => error);
  assert.equal(fresh.code, "E_PUSH_NOT_ENABLED", "an off-state identity's registration is refused at the walk");
  assert.ok(/Turn on notifications/.test(fresh.message));
  assert.deepEqual(await subs.find({}), [], "the off-state identity holds no subscription");
  // An explicit off row: the same refusal.
  await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: false });
  const off = await mod.pushService
    .registerSubscription({ accessToken: tokens.bob, endpoint: "https://push.example.com/off", keys: { p256dh: "B_f", auth: "A_f" } })
    .catch((error) => error);
  assert.equal(off.code, "E_PUSH_NOT_ENABLED");
  assert.deepEqual(await subs.find({}), []);

  // The walked flow: enabled=true persists first, THEN registration lands.
  await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: true });
  await mod.pushService.registerSubscription({ accessToken: tokens.bob, endpoint: "https://push.example.com/walked", keys: { p256dh: "B_w", auth: "A_w" } });
  assert.equal((await subs.find({})).length, 1, "the enabled identity's registration lands");

  // Flipping off expires the stored subscription at the same write.
  await mod.pushService.updateSettings({ accessToken: tokens.bob, enabled: false });
  assert.deepEqual(await subs.find({}), [], "the off-state identity holds no subscription after the flip");
});

test("PORCH-063 ac-4: the master switch enforces first and no backfill flips an enabled row", async () => {
  const sender = senderOf(201);
  const { mod, devs, tokens, settings, subs } = await pushFixture({ sender });
  // A member who enabled EARLIER (before this default lands): their row
  // exists with enabled=true and per-event state of their own (their own
  // walked PUT carried it; a full-row replace re-asserts the toggles).
  await subscribe(mod, tokens.alice, "https://push.example.com/kept", "kept");
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { groupPost: true } });
  const [kept] = await settings.find({ identityId: ALICE });
  assert.equal(kept.enabled, true, "the enabling member's row is not backfilled to the new default");
  assert.equal(kept.events.groupPost, true);

  const post = await mkPost(mod, tokens.alice, devs.alice, { type: "text", text: "Kept setting" });
  await mod.interactionService.react({
    accessToken: tokens.bob,
    payload: { postId: post._id, emoji: "🎊" },
    signature: devs.bob.signPayload({ postId: post._id, emoji: "🎊" }),
  });
  assert.equal(sender.sends.length, 1, "the enabled member still delivers over the same gating");

  // Master-switch-first on the live pipeline: flip the row off (the same
  // write expires the subscription) and a co-resident row cannot rescue
  // delivery — toggles on, mutes empty, and the old subscription expired.
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: false, events: { reaction: true } });
  assert.deepEqual(await subs.find({}), [], "no subscriptions survive the off write");
  // Even a manually kept subscription (a stale pre-existing row) is dead
  // while the master switch is off: the pipeline enforces it first.
  await subs.insertOne({ _id: "psb_stale", identityId: ALICE, endpoint: "https://push.example.com/stale", keys: { p256dh: "B_s", auth: "A_s" }, deviceId: "dev_alice", createdAt: new Date().toISOString(), lastSeen: new Date().toISOString() });
  await mod.interactionService.react({
    accessToken: tokens.bob,
    payload: { postId: post._id, emoji: "🥇" },
    signature: devs.bob.signPayload({ postId: post._id, emoji: "🥇" }),
  });
  assert.equal(sender.sends.length, 1, "the master switch stops the stale subscription's send attempt even with everything else open");
  assert.equal((await subs.find({})).length, 1, "the stale subscription is untouched — the switch alone gates");
  assert.equal((await settings.find({ identityId: ALICE }))[0].enabled, false);
});

/* ---- PORCH-207: the agent-message event class ------------------------------ */

test("PORCH-207 ac-1: a settled agent message notifies with platform-voiced copy naming the agent", async () => {
  const sender = senderOf(201);
  const { mod, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/207", "207");
  const fired = await mod.pushService.notify({
    networkId: FAMILY,
    type: "agentMessage",
    targetDids: [ALICE],
    sessionId: "sess_origin",
    agentName: "Jarvis",
    excerpt: "Here's the porch update you asked for",
    noticeKey: "entry_207_a",
  });
  assert.equal(fired.sent, 1);
  assert.deepEqual(sender.sends[0].plaintext, {
    type: "agentMessage",
    postId: null,
    commentId: null,
    sessionId: "sess_origin",
    title: "Family",
    // The composed line names the agent ("Your agent …") — platform-voiced,
    // never a membership attribution, never agent output as a human member's
    // message; the agent's words ride the excerpt slot beneath the line.
    body: "Your agent Jarvis has a new message\nHere's the porch update you asked for",
  });
  // An unresolved agent name composes the bare platform line — never an
  // invented name.
  const bare = await mod.pushService.notify({
    networkId: FAMILY,
    type: "agentMessage",
    targetDids: [ALICE],
    agentName: null,
    excerpt: null,
    noticeKey: "entry_207_b",
  });
  assert.equal(bare.sent, 1);
  assert.equal(sender.sends[1].plaintext.body, "Your agent has a new message");
  // The class never reads as a human member's post: no actor member rides
  // the line even when an actorDid lands in the call.
  const aliased = await mod.pushService.notify({
    networkId: FAMILY,
    type: "agentMessage",
    targetDids: [ALICE],
    actorDid: BOB,
    agentName: "Jarvis",
    noticeKey: "entry_207_c",
  });
  assert.equal(aliased.sent, 1, "the acting member is never excluded from their own agent's message");
  assert.equal(sender.sends[2].plaintext.body, "Your agent Jarvis has a new message");
});

test("PORCH-207 ac-1: a repeated evaluation of the same settled entry never re-fires", async () => {
  const sender = senderOf(201);
  const { mod, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/207", "207");
  const first = await mod.pushService.notify({
    networkId: FAMILY,
    type: "agentMessage",
    targetDids: [ALICE],
    agentName: "Jarvis",
    excerpt: "settled reply",
    noticeKey: "entry_207_dedup",
  });
  assert.equal(first.sent, 1);
  const second = await mod.pushService.notify({
    networkId: FAMILY,
    type: "agentMessage",
    targetDids: [ALICE],
    agentName: "Jarvis",
    excerpt: "settled reply",
    noticeKey: "entry_207_dedup",
  });
  assert.equal(second.sent, 0, "the same noticeKey evaluates once — no second composition or send");
  assert.equal(second.duplicate, true);
  assert.equal(sender.sends.length, 1, "exactly one send rode the settled entry");
  // A distinct settled entry fires normally.
  const other = await mod.pushService.notify({
    networkId: FAMILY,
    type: "agentMessage",
    targetDids: [ALICE],
    agentName: "Jarvis",
    noticeKey: "entry_207_next",
  });
  assert.equal(other.sent, 1);
  assert.equal(sender.sends.length, 2);
});

test("PORCH-207 ac-2: the agent-message toggle gates delivery and the full-row-replace reset carries", async () => {
  const sender = senderOf(201);
  const { mod, tokens } = await pushFixture({ sender });
  await subscribe(mod, tokens.alice, "https://push.example.com/207t", "207t");
  const fire = () => mod.pushService.notify({
    networkId: FAMILY,
    type: "agentMessage",
    targetDids: [ALICE],
    agentName: "Jarvis",
    noticeKey: null,
  });
  // The member's explicit OFF act suppresses exactly their delivery.
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { agentMessage: false } });
  let result = await fire();
  assert.equal(result.sent, 0);
  assert.ok(result.skipped >= 1, "the toggled-off agent-message class skips");
  // The full-row-replace semantics (the PORCH-108 pattern): a PUT omitting
  // the key lands the shipped ON default.
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: true, events: { reply: false } });
  result = await fire();
  assert.equal(result.sent, 1, "the omitted agentMessage key resolved the ON default");
  // The master-switch opt-in law carries untouched: no enabled row, ever no
  // delivery.
  await mod.pushService.updateSettings({ accessToken: tokens.alice, enabled: false });
  await mod.pushService.registerSubscription({ accessToken: tokens.alice, endpoint: "https://push.example.com/again", keys: { p256dh: "B_ag", auth: "A_ag" } }).catch(() => {});
  result = await fire();
  assert.equal(result.sent, 0, "a member who never enabled receives no agent-message notification");
});
