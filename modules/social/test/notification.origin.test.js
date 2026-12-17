import { test } from "node:test";
import assert from "node:assert/strict";
import { device, fixture } from "./helpers/content.fixture.js";
import { NotificationService } from "../src/services/notification.service.js";

const SUSAN = "did:porchlight:susan";
const JUNE = "did:porchlight:june";
const MEG = "did:porchlight:meg";
const FAMILY = "net_family";
const OTHER = "net_other";

/** The exact content-free row contract: event + origin + ids, nothing else. */
const CONTENT_FREE_KEYS = ["_id", "networkId", "memberId", "type", "postId", "commentId", "actorDid", "createdAt"].sort();

const NAMES = { [SUSAN]: "Susan Bell", [JUNE]: "June Bell", [MEG]: "Meg Rivers" };
const nameResolver = async (dids) => dids.map((did) => ({ did, displayName: NAMES[did] ?? null }));

async function notificationFixture() {
  const fx = fixture({ networkIds: [FAMILY, OTHER], memberNames: nameResolver });
  const dev = device("dev_s");
  const juneDev = device("dev_j");
  const megDev = device("dev_m");
  const familyToken = (await fx.admit({ networkId: FAMILY, did: SUSAN, device: dev })).accessToken;
  const juneToken = (await fx.admit({ networkId: FAMILY, did: JUNE, device: juneDev })).accessToken;
  const otherToken = (await fx.admit({ networkId: OTHER, did: MEG, device: megDev })).accessToken;
  const juneOtherToken = (await fx.admit({ networkId: OTHER, did: JUNE, device: juneDev })).accessToken;
  const postPayload = { type: "text", text: "curated-caption-sunrise-archival" };
  const post = (await fx.posts.create({ accessToken: familyToken, payload: postPayload, signature: dev.signPayload(postPayload) })).post;
  return { ...fx, dev, juneDev, megDev, familyToken, juneToken, otherToken, juneOtherToken, post };
}

test("ac-1: mention and reply push payloads carry zero member content", async () => {
  const { interactions, notifications, collections, dev, juneDev, familyToken, juneToken, post } =
    await notificationFixture();

  const SECRET_BODY = "zebra-pockets-secret-phrase";
  const mentionPayload = { postId: post._id, body: SECRET_BODY, mentions: [JUNE] };
  const root = (await interactions.comment({ accessToken: familyToken, payload: mentionPayload, signature: dev.signPayload(mentionPayload) })).comment;
  const replyPayload = { postId: post._id, body: "silver-lantern-reply", parentId: root._id };
  await interactions.comment({ accessToken: juneToken, payload: replyPayload, signature: juneDev.signPayload(replyPayload) });

  // Rows: a mention to JUNE, a reply to SUSAN — never a self-notification.
  const rows = await collections.notifications.find({ networkId: FAMILY });
  assert.equal(rows.length, 2);
  assert.ok(rows.some((row) => row.type === "mention" && row.memberId === JUNE));
  assert.ok(rows.some((row) => row.type === "reply" && row.memberId === SUSAN));
  assert.ok(!rows.some((row) => row.memberId === SUSAN && row.type === "mention"));

  // Zero-leak guarantee: every composed payload, serialized whole, carries
  // event + origin only — none of the authored content strings appear
  // anywhere in the transport, and every row holds exactly the allowlisted
  // content-free keys.
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), CONTENT_FREE_KEYS);
  }
  const serialized = JSON.stringify(rows);
  assert.equal(serialized.includes("zebra-pockets-secret-phrase"), false);
  assert.equal(serialized.includes("silver-lantern-reply"), false);
  assert.equal(serialized.includes("curated-caption-sunrise-archival"), false);

  // The member-facing inbox projection holds the same zero-leak property.
  const inbox = (await notifications.inbox({ accessToken: juneToken })).notifications;
  assert.equal(inbox.length >= 1, true);
  assert.equal(JSON.stringify(inbox).includes("zebra-pockets-secret-phrase"), false);
  for (const row of inbox) {
    assert.deepEqual(Object.keys(row).sort(), ["_id", "type", "postId", "commentId", "actorDid", "createdAt"].sort());
  }
});

test("ac-2: non-member targeting is refused at composition", async () => {
  const { notifications, collections } = await notificationFixture();

  // A total stranger: no membership anywhere.
  await assert.rejects(
    () => notifications.record({ networkId: FAMILY, memberId: "did:porchlight:stranger", type: "mention", postId: "post_x" }),
    (error) => error.code === "E_NOTIFICATION_NOT_MEMBER",
  );

  // A member of ANOTHER origin: not targetable on this origin's network.
  const meg = await collections.memberships.findOne({ networkId: OTHER, did: MEG });
  assert.ok(meg);
  await assert.rejects(
    () => notifications.record({ networkId: FAMILY, memberId: MEG, type: "mention", postId: "post_x" }),
    (error) => error.code === "E_NOTIFICATION_NOT_MEMBER",
  );

  // Refused composition never lands a row.
  assert.equal((await collections.notifications.find({})).length, 0);
});

test("ac-2: cross-origin reply triggers are refused at composition", async () => {
  const { notifications, collections } = await notificationFixture();

  await assert.rejects(
    () =>
      notifications.forComment({
        comment: { _id: "cmt_x", postId: "post_x", networkId: FAMILY, authorDid: SUSAN },
        parent: { _id: "cmt_origin", postId: "post_x", networkId: OTHER, authorDid: JUNE },
        mentions: [],
      }),
    (error) => error.code === "E_NOTIFICATION_CROSS_ORIGIN",
  );
  assert.equal((await collections.notifications.find({})).length, 0);
});

test("ac-2: mention autocomplete lists same-origin members by name, never other networks", async () => {
  const { membership, notifications, collections, familyToken, juneOtherToken } = await notificationFixture();

  const familyCandidates = (await notifications.mentionCandidates({ accessToken: familyToken })).candidates;
  // MEG is other-origin only; SUSAN is the queryer. The roster carries the
  // family-facing name (PORCH-037) — no handle, no email, no identity row.
  assert.deepEqual(familyCandidates.map((row) => ({ did: row.did, name: row.name })), [{ did: JUNE, name: "June Bell" }]);
  for (const row of familyCandidates) {
    assert.equal("handle" in row, false);
    assert.equal("email" in row, false);
  }

  const otherCandidates = (await notifications.mentionCandidates({ accessToken: juneOtherToken })).candidates;
  assert.deepEqual(otherCandidates.map((row) => ({ did: row.did, name: row.name })), [{ did: MEG, name: "Meg Rivers" }]);

  // Query filter keys on the NAME the family knows each other by: first
  // name, last name, or both — still origin-only.
  const byFirstName = (await notifications.mentionCandidates({ accessToken: familyToken, q: "june" })).candidates;
  assert.deepEqual(byFirstName.map((row) => row.did), [JUNE]);
  const byLastName = (await notifications.mentionCandidates({ accessToken: familyToken, q: "Bell" })).candidates;
  assert.deepEqual(byLastName.map((row) => row.did), [JUNE]);

  // Revoked origin membership drops out of the roster.
  const juneRow = await collections.memberships.findOne({ networkId: FAMILY, did: JUNE });
  await membership.revokeMember({ memberId: juneRow._id });
  const afterRevoke = (await notifications.mentionCandidates({ accessToken: familyToken })).candidates;
  assert.deepEqual(afterRevoke.map((row) => ({ did: row.did, name: row.name })), []);

  // Tokenless and cross-perimeter calls are refused outright.
  await assert.rejects(
    () => notifications.mentionCandidates({}),
    (error) => error.code === "E_MUST_SIGN_IN",
  );
  await assert.rejects(
    () => notifications.mentionCandidates({ accessToken: "not-a-token" }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
});

test("PORCH-068: private-group triggers never compose a notification for a non-member", async () => {
  const fx = await notificationFixture();
  const { interactions, collections, dev, familyToken, post } = fx;

  // A private group holding SUSAN but not JUNE; the private-group post is
  // the fixture's plain post re-targeted at the group.
  await fx.groups.create({ networkId: FAMILY, name: "Picnic", members: [SUSAN], createdBy: SUSAN });
  await collections.posts.updateOne({ _id: post._id }, { $set: { groupId: (await collections.groups.find({ networkId: FAMILY, name: "Picnic" }))[0]._id } });

  // SUSAN (a member) mentions JUNE (a network member, not a group member)
  // inside the private-group post.
  const mentionPayload = { postId: post._id, body: "you are all invited", mentions: [JUNE] };
  await interactions.comment({ accessToken: familyToken, payload: mentionPayload, signature: dev.signPayload(mentionPayload) });

  // JUNE receives nothing — no inbox row pointing at the private post.
  const rows = await collections.notifications.find({ networkId: FAMILY });
  assert.deepEqual(rows.filter((row) => row.memberId === JUNE), []);
});

/** A NotificationService riding an injected agent-presence seam (the
 * PORCH-243 eligibility source), reusing the fixture's own membership. */
function deliveryNotifications(fx, agentPresence) {
  return new NotificationService({
    notifications: fx.collections.notifications,
    membership: fx.membership,
    groups: fx.collections.groups,
    agentPresence,
  });
}

test("PORCH-243 ac-1: the delivery-target candidates keep the session member — the configuring member is a first-class recipient of their own job's notifications", async () => {
  const fx = await notificationFixture();
  const presence = async (dids) => dids.map((did) => ({ did, hasAgent: did === JUNE }));
  const notifications = deliveryNotifications(fx, presence);

  // The delivery mode: self rides the roster flagged, every row carries
  // its honest route state, and the origin containment holds exactly as
  // in the mention mode (MEG, the other network's member, appears NOWHERE
  // on the family's delivery roster).
  const candidates = (await notifications.mentionCandidates({
    accessToken: fx.familyToken, deliveryMode: true,
  })).candidates;
  const self = candidates.find((row) => row.did === SUSAN);
  assert.ok(self, "the configuring member stays a candidate for their own job's notifications");
  assert.equal(self.self, true);
  assert.equal(self.agentEnabled, false, "presence IS the enablement law — no agent row reads as the plain-notification route");
  assert.equal(candidates.find((row) => row.did === JUNE).agentEnabled, true, "an enabled dedicated agent reads as the agent-delivered route");
  assert.equal(candidates.some((row) => row.did === MEG), false);

  // The name filter runs over the delivery roster the same way.
  const byName = (await notifications.mentionCandidates({
    accessToken: fx.familyToken, q: "susan", deliveryMode: true,
  })).candidates;
  assert.deepEqual(byName.map((row) => row.did), [SUSAN]);
});

test("PORCH-243 ac-2: the default mention mode keeps the PORCH-070 shape — self excluded, rows name-only; a failed presence read degrades to no state, never a manufactured hint", async () => {
  const fx = await notificationFixture();
  const presence = async () => { throw new Error("agent plane down"); };
  const notifications = deliveryNotifications(fx, presence);

  // The default call is byte-identical to the shipped mention mode.
  const mentionRows = (await notifications.mentionCandidates({ accessToken: fx.familyToken })).candidates;
  const juneRow = mentionRows.find((row) => row.did === JUNE);
  assert.deepEqual(Object.keys(juneRow).sort(), ["admittedAt", "did", "name", "role"]);
  assert.equal(mentionRows.some((row) => row.did === SUSAN), false);

  // The delivery mode with an unreachable presence seam degrades alone:
  // self stays a candidate flagged, agentEnabled reads null — honest.
  const degraded = (await notifications.mentionCandidates({
    accessToken: fx.familyToken, deliveryMode: true,
  })).candidates;
  const self = degraded.find((row) => row.did === SUSAN);
  assert.ok(self);
  assert.equal(self.self, true);
  assert.equal(self.agentEnabled, null);
});

test("PORCH-243 ac-2: an unwired presence seam leaves the delivery candidates with no claimed state", async () => {
  const fx = await notificationFixture();
  const notifications = deliveryNotifications(fx, null);
  const candidates = (await notifications.mentionCandidates({
    accessToken: fx.familyToken, deliveryMode: true,
  })).candidates;
  for (const row of candidates) {
    assert.equal(row.agentEnabled, null);
  }
  assert.ok(candidates.some((row) => row.self === true));
});