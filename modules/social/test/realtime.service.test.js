import { test } from "node:test";
import assert from "node:assert/strict";
import { RealtimeService, createMemoryEventPlane } from "../src/services/realtime.service.js";
import { fixture, device } from "./helpers/content.fixture.js";

function realtimeFixture() {
  // The content fixture already mirrors the module assembly: the realtime
  // service rides a memory event plane with the revocation hook wired.
  return fixture();
}

/** A live channel collecting delivered envelopes (the transport's handle). */
function channel(networkId) {
  const delivered = [];
  return {
    delivered,
    networkId,
    emit: (envelope) => delivered.push(envelope),
  };
}

test("realtime: per-origin isolation — an origin's events reach only that origin's channels (ac-1)", async () => {
  const fx = realtimeFixture();
  const memberA = await fx.admit({ networkId: "net_family", did: "did_a", device: device("dev_a") });
  const memberB = await fx.admit({ networkId: "net_other", did: "did_b", device: device("dev_b") });

  const chA = channel("net_family");
  const chB = channel("net_other");
  await fx.realtime.subscribe({ token: memberA.accessToken, networkId: chA.networkId, channel: { id: "chA", emit: chA.emit, close: () => {} } });
  await fx.realtime.subscribe({ token: memberB.accessToken, networkId: chB.networkId, channel: { id: "chB", emit: chB.emit, close: () => {} } });

  // An event on network A: only A's room receives it — no envelope, partial
  // or otherwise, crosses to B's channel (isolation e2e hook).
  await fx.realtime.published({
    networkId: "net_family",
    type: "post.created",
    postId: "post_1",
    content: { _id: "post_1", originNetworkId: "net_family", body: "Hello family" },
  });

  assert.equal(chA.delivered.length, 1);
  assert.equal(chA.delivered[0].networkId, "net_family");
  assert.equal(chA.delivered[0].type, "post.created");
  assert.equal(chB.delivered.length, 0);
});

test("realtime: surface visibility controls reach only live origin members and never enter content replay", async () => {
  const fx = realtimeFixture();
  const member = await fx.admit({ networkId: "net_family", did: "did_member", device: device("dev_member") });
  const seen = [];
  await fx.realtime.subscribe({
    token: member.accessToken,
    networkId: "net_family",
    channel: { id: "visibility-channel", emit: (event) => seen.push(event), close: () => {} },
  });
  const event = { type: "surface.visibility.updated", content: { surface: "home", enabled: true } };
  await fx.realtime.broadcastControl("net_family", event);
  assert.deepEqual(seen, [event]);
  const replay = await fx.realtime.catchUp({ accessToken: member.accessToken, since: null });
  assert.deepEqual(replay.events, [], "control-plane changes never enter the content replay stream");
});

test("realtime: payload privacy — envelopes carry content only, vote writes emit nothing (ac-2)", async () => {
  const fx = realtimeFixture();
  const ownerDevice = device("dev_owner");
  const owner = await fx.admit({ networkId: "net_family", did: "did_owner", device: ownerDevice });
  const memberDevice = device("dev_member");
  const member = await fx.admit({ networkId: "net_family", did: "did_member", device: memberDevice });

  const seen = [];
  await fx.realtime.subscribe({
    token: member.accessToken,
    networkId: "net_family",
    channel: { id: "ch_member", emit: (envelope) => seen.push(envelope), close: () => {} },
  });

  // A real signed write through the post service: the arriving post.created
  // payload must be the member view (content only — no rank inputs).
  const postPayload = { type: "text", text: "Vote-privacy audit post" };
  await fx.posts.create({ accessToken: owner.accessToken, payload: postPayload, signature: ownerDevice.signPayload(postPayload) });

  // The member's private vote: votes modulate prominence internally only —
  // no event exists for them in the closed vocabulary.
  const postRow = (await fx.posts.list({ accessToken: member.accessToken })).posts[0];
  const votePayload = { postId: postRow._id, value: "up" };
  const voteResult = await fx.interactions.vote({
    accessToken: member.accessToken,
    payload: votePayload,
    signature: memberDevice.signPayload(votePayload),
  });
  assert.ok(voteResult.vote.effective);

  // A reaction write DOES deliver — the as-authored emoji view only.
  const reactPayload = { postId: postRow._id, emoji: "❤️" };
  await fx.interactions.react({ accessToken: member.accessToken, payload: reactPayload, signature: memberDevice.signPayload(reactPayload) });

  // Exactly two deliveries: post.created + reaction.applied (the vote
  // emitted nothing).
  assert.deepEqual(
    seen.map((envelope) => envelope.type),
    ["post.created", "reaction.applied"],
  );

  // Payload audit across every delivered envelope: content only, no
  // counters, no vote records, no aggregate fields, no actor signatures.
  const forbidden = ["interactionCounters", "votes", "deviceSignature", "score", "rank", "volume", "ratio", "voteCount", "upvotes", "downvotes", "reactionCount", "commentCount"];
  for (const envelope of seen) {
    for (const field of forbidden) {
      if (typeof envelope.content === "object" || envelope.content === null) {
        assert.ok(!Object.hasOwn(envelope.content ?? {}, field), `forbidden field ${field} on payload ${JSON.stringify(envelope)}`);
      }
      assert.ok(!Object.hasOwn(envelope, field), `forbidden field ${field} on envelope ${JSON.stringify(envelope)}`);
    }
    assert.ok(["post.created", "reply.created", "reaction.applied", "media.attached"].includes(envelope.type));
  }
  // The post.created payload is the member post view (vote-privacy shape).
  const delivered = seen[0].content;
  assert.ok("text" in delivered);
  assert.ok("interactionCounters" in postRow === false);
});

test("realtime: reconnect catch-up — deltas replay from the cursor inside the window, stale beyond it (ac-3)", async () => {
  const fx = realtimeFixture();
  const memberDevice = device("dev_m");
  const member = await fx.admit({ networkId: "net_family", did: "did_m", device: memberDevice });
  await fx.realtime.subscribe({ token: member.accessToken, networkId: "net_family", channel: { id: "ch_live", emit: () => {}, close: () => {} } });

  // PORCH-088: the replay window serves only events whose post is live in
  // the store (a removed post never replays) — these tests' envelopes
  // reference real post rows, like every production publish does.
  const postRow = (postId, extra = {}) => ({
    _id: postId, originNetworkId: "net_family", authorId: "did_m", type: "text", groupId: null, mediaRefs: [], createdAt: new Date().toISOString(), ...extra,
  });
  await fx.store.collection("posts").insertOne(postRow("p1"));
  await fx.store.collection("posts").insertOne(postRow("p2"));

  const first = await fx.realtime.published({ networkId: "net_family", type: "post.created", postId: "p1", content: { body: "first" } });
  const baseline = first.seq;
  const baselineRead = await fx.realtime.catchUp({ accessToken: member.accessToken, since: null });
  assert.equal(baselineRead.stale, false);

  // The device goes offline (channel removed); events still land in the window.
  fx.realtime.unsubscribe("ch_live");
  await fx.realtime.published({ networkId: "net_family", type: "reply.created", postId: "p1", content: { body: "while-away-1" } });
  await fx.realtime.published({ networkId: "net_family", type: "post.created", postId: "p2", content: { body: "while-away-2" } });

  // Reconnect catch-up from the baseline cursor: EXACTLY the two missed
  // deltas replay without a manual refresh; the cursor advances.
  const replay = await fx.realtime.catchUp({ accessToken: member.accessToken, since: baseline });
  assert.equal(replay.stale, false);
  assert.deepEqual(replay.events.map((row) => row.content.body), ["while-away-1", "while-away-2"]);
  assert.notEqual(replay.cursor, baseline);

  // Beyond the window: a plane whose retention consumed the cursor's
  // neighborhood resolves the gap stale → the client falls back to REST.
  const thin = createMemoryEventPlane({ maxEntries: 1 });
  const realtimeThin = new RealtimeService({ membership: fx.membership, plane: thin });
  await thin.append("net_family", { type: "post.created", networkId: "net_family", postId: "p3", content: {}, createdAt: new Date().toISOString() });
  await thin.append("net_family", { type: "reply.created", networkId: "net_family", postId: "p1", content: {}, createdAt: new Date().toISOString() });
  const thinRead = await realtimeThin.catchUp({ accessToken: member.accessToken, since: baseline });
  assert.equal(thinRead.stale, true);
  assert.deepEqual(thinRead.events, []);
});

test("realtime: membership enforcement — cross-origin subscribe refused, missing token refused, revocation kills the channel (ac-4)", async () => {
  const fx = realtimeFixture();
  const memberA = await fx.admit({ networkId: "net_family", did: "did_a", device: device("dev_a") });
  const memberB = await fx.admit({ networkId: "net_other", did: "did_b", device: device("dev_b") });

  // B's live membership token is for the OTHER origin: subscribing to A's
  // room refuses server-side at subscribe time.
  await assert.rejects(
    () =>
      fx.realtime.subscribe({ token: memberB.accessToken, networkId: "net_family", channel: { id: "ch_bad", emit: () => {}, close: () => {} } }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
  await assert.rejects(
    () => fx.realtime.subscribe({ token: null, networkId: "net_family", channel: { id: "ch_none", emit: () => {}, close: () => {} } }),
    (error) => error.code === "E_MUST_SIGN_IN",
  );

  // A legit channel, then the revocation: subscriptions close at the
  // revocation write, not at the member's next request.
  let closed = false;
  await fx.realtime.subscribe({ token: memberA.accessToken, networkId: "net_family", channel: { id: "ch_revoked", emit: () => {}, close: () => (closed = true) } });
  assert.equal(fx.realtime.channelsFor("net_family").length, 1);
  await fx.membership.revokeMember({ networkId: "net_family", did: "did_a" });
  assert.equal(closed, true);
  assert.equal(fx.realtime.channelsFor("net_family").length, 0);
});

test("realtime: catch-up requires the token and refuses non-members (ac-4 tail)", async () => {
  const fx = realtimeFixture();
  await fx.admit({ networkId: "net_family", did: "did_a", device: device("dev_a") });
  await assert.rejects(() => fx.realtime.catchUp({ accessToken: null }), (error) => error.code === "E_MUST_SIGN_IN");
  await assert.rejects(() => fx.realtime.catchUp({ accessToken: "not-a-token" }), (error) => error.code === "E_NOT_PERMITTED");
});

test("realtime: the event vocabulary is closed — unknown types never publish", async () => {
  const fx = realtimeFixture();
  await assert.rejects(
    () => fx.realtime.published({ networkId: "net_family", type: "badge", content: null }),
    /closed|Unknown event type/,
  );
  await assert.rejects(
    () => fx.realtime.published({ networkId: "net_family", type: "post.created", postId: "p1", content: { interactionCounters: {} } }),
    /payload-privacy/,
  );
});

test("realtime: a cursor older than the replay window resolves stale even when entries are retained (24h contract)", async () => {
  const fx = realtimeFixture();
  const member = await fx.admit({ networkId: "net_family", did: "did_m", device: device("dev_m") });
  const tiny = new RealtimeService({ membership: fx.membership, plane: fx.realtimePlane, replayHours: 0.0001 });
  await tiny.published({ networkId: "net_family", type: "post.created", postId: "p0", content: { body: "x" } });
  // A 1-hour-old cursor inside a 0.0001-hour window: retained or not, the
  // delta is beyond the promised window → REST fallback.
  const oldSeq = `${Date.now() - 60 * 60 * 1000}-0`;
  const read = await tiny.catchUp({ accessToken: member.accessToken, since: oldSeq });
  assert.equal(read.stale, true);
  assert.deepEqual(read.events, []);
  // The retained window (no cursor) still replays fresh.
  await tiny.published({ networkId: "net_family", type: "post.created", postId: "p1", content: { body: "x" } });
  const fresh = await tiny.catchUp({ accessToken: member.accessToken, since: null });
  assert.equal(fresh.stale, false);
  assert.equal(fresh.events.length, 2);
});

/** A tick: gated deliveries resolve the group roster in a microtask. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("realtime: gated group-post events never reach a non-member's room or catch-up (PORCH-068 ac-2/ac-5)", async () => {
  const fx = realtimeFixture();
  const insider = await fx.admit({ networkId: "net_family", did: "did_in", device: device("dev_in") });
  const outsider = await fx.admit({ networkId: "net_family", did: "did_out", device: device("dev_out") });

  // A private group and a public group on the same origin.
  const secretGroup = await fx.groups.create({ networkId: "net_family", name: "Picnic", members: ["did_in"], createdBy: "did_in" });
  const publicGroup = await fx.groups.create({ networkId: "net_family", name: "Harbor", members: ["did_in"], createdBy: "did_in", visibility: "public" });
  // PORCH-088: the replay window serves only events whose post is live in
  // the store — the tests' envelopes reference real post rows.
  const postRow = (postId) => ({ _id: postId, originNetworkId: "net_family", authorId: "did_in", type: "text", groupId: null, mediaRefs: [], createdAt: new Date().toISOString() });
  await fx.store.collection("posts").insertOne(postRow("p_private"));
  await fx.store.collection("posts").insertOne(postRow("p_public"));

  const insiderSeen = [];
  const outsiderSeen = [];
  await fx.realtime.subscribe({ token: insider.accessToken, networkId: "net_family", channel: { id: "ch_in", emit: (envelope) => insiderSeen.push(envelope), close: () => {} } });
  await fx.realtime.subscribe({ token: outsider.accessToken, networkId: "net_family", channel: { id: "ch_out", emit: (envelope) => outsiderSeen.push(envelope), close: () => {} } });

  // A private-group post event (the live fan-out face): only the member's
  // channel receives it; the non-member's stays silent.
  await fx.realtime.published({ networkId: "net_family", type: "post.created", postId: "p_private", groupId: secretGroup._id, content: { body: "hidden post" } });
  await settle();
  assert.equal(insiderSeen.length, 1, "the group member receives the private event");
  assert.equal(outsiderSeen.length, 0, "the non-member's room never emits the private event");

  // A public-group post event delivers to that GROUP's members only (the
  // refined ruling: broadcast differs never) — the non-member's room stays
  // silent; joining is what turns delivery on.
  await fx.realtime.published({ networkId: "net_family", type: "post.created", postId: "p_public", groupId: publicGroup._id, content: { body: "open post" } });
  await settle();
  assert.equal(insiderSeen.length, 2);
  assert.equal(outsiderSeen.length, 0, "the public group's event reaches only its members");

  // The catch-up face: the non-member's delta carries only envelopes their
  // memberships admit — here, none; the private-group one never replays.
  const baseline = insiderSeen[0].seq;
  const replay = await fx.realtime.catchUp({ accessToken: outsider.accessToken, since: null });
  assert.equal(replay.stale, false);
  assert.deepEqual(replay.events, [], "no gated envelope replays to a non-member");
  void baseline;
  const insiderReplay = await fx.realtime.catchUp({ accessToken: insider.accessToken, since: null });
  assert.deepEqual(insiderReplay.events.map((event) => event.postId), ["p_private", "p_public"]);

  // A reply inside the private-group conversation is gated like its post:
  // the member sees it, the non-member never does.
  await fx.realtime.published({ networkId: "net_family", type: "reply.created", postId: "p_private", groupId: secretGroup._id, content: { body: "secret reply" } });
  await settle();
  assert.equal(insiderSeen.length, 3);
  assert.equal(outsiderSeen.length, 0, "no envelope of any gated conversation replays or delivers");
});

test("realtime: joining a public group turns its delivery on from that catch-up onward (PORCH-068 refined)", async () => {
  const fx = realtimeFixture();
  const member = await fx.admit({ networkId: "net_family", did: "did_m", device: device("dev_m") });
  await fx.admit({ networkId: "net_family", did: "did_o", device: device("dev_o") }); // the group's manager
  const publicGroup = await fx.groups.create({ networkId: "net_family", name: "Harbor", members: ["did_o"], createdBy: "did_o", visibility: "public" });
  // PORCH-088: the replay window serves only events whose post is live in
  // the store — the tests' envelopes reference real post rows.
  const postRow = (postId) => ({ _id: postId, originNetworkId: "net_family", authorId: "did_o", type: "text", groupId: null, mediaRefs: [], createdAt: new Date().toISOString() });
  await fx.store.collection("posts").insertOne(postRow("p_dock"));
  await fx.store.collection("posts").insertOne(postRow("p_next"));

  const seen = [];
  await fx.realtime.subscribe({ token: member.accessToken, networkId: "net_family", channel: { id: "ch_m", emit: (envelope) => seen.push(envelope), close: () => {} } });
  await fx.realtime.published({ networkId: "net_family", type: "post.created", postId: "p_dock", groupId: publicGroup._id, content: { body: "dock party" } });
  await settle();
  assert.equal(seen.length, 0, "before the join the group's events are not this member's delivery");

  // The self-serve join resolves the live roster at delivery AND replay.
  await fx.groups.join({ groupId: publicGroup._id, networkId: "net_family", did: "did_m" });
  await fx.realtime.published({ networkId: "net_family", type: "post.created", postId: "p_next", groupId: publicGroup._id, content: { body: "next arrival" } });
  await settle();
  assert.deepEqual(seen.map((envelope) => envelope.postId), ["p_next"], "from the join onward delivery is live");

  const replay = await fx.realtime.catchUp({ accessToken: member.accessToken, since: null });
  assert.deepEqual(replay.events.map((event) => event.postId), ["p_dock", "p_next"],
    "the window replays once they hold membership — a member reads the group's whole timeline");
});

test("realtime: the private-group gate fails closed when the group is unknown", async () => {
  const fx = realtimeFixture();
  const member = await fx.admit({ networkId: "net_family", did: "did_m", device: device("dev_m") });
  const seen = [];
  await fx.realtime.subscribe({ token: member.accessToken, networkId: "net_family", channel: { id: "ch_m", emit: (envelope) => seen.push(envelope), close: () => {} } });
  // An envelope whose group target resolves to no live group delivers to
  // nobody — a dangling target is not a delivery to everyone.
  await fx.realtime.published({ networkId: "net_family", type: "post.created", postId: "p_dangling", groupId: "grp_gone", content: { body: "?" } });
  await settle();
  assert.equal(seen.length, 0);
});