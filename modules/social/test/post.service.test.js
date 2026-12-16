import { test } from "node:test";
import assert from "node:assert/strict";
import { device, fixture } from "./helpers/content.fixture.js";

const SUSAN = "did:porchlight:susan";
const JUNE = "did:porchlight:june";
const FAMILY = "net_family";
const OTHER = "net_other";

function textPayload(overrides = {}) {
  return { type: "text", text: "picnic at noon", ...overrides };
}

/** Susan on the family network only. */
async function susanFixture() {
  const fx = fixture();
  // PORCH-143: the atomic create gate admits only committed origin media —
  // this suite's fixed attachment ids ride committed original rows.
  for (const [id, ct] of [["med_1", "image/jpeg"], ["med_2", "video/mp4"], ["med_3", "audio/mpeg"]]) {
    fx.store.collection("media_assets").insertOne({ _id: id, networkId: FAMILY, kind: "original", contentType: ct, immutable: true, sha256: `seed_${id}`, bytes: 1, blobKey: `seed_${id}`, width: null, height: null, durationSeconds: null, createdAt: "2026-11-01T00:00:00.000Z" });
  }
  const dev = device("dev_s");
  const { accessToken } = await fx.admit({ networkId: FAMILY, did: SUSAN, device: dev });
  return { ...fx, dev, accessToken };
}

/** Susan on BOTH networks (dual membership) + June on the family network. */
async function dualFixture() {
  const fx = fixture();
  // PORCH-143: committed origin rows for this suite's fixed attachments,
  // each in the network its write targets (cross-post twins carry their own
  // independent ingest refs).
  for (const [networkId, ids] of [[FAMILY, ["med_src", "med_a"]], [OTHER, ["med_own", "med_own_ingest"]]]) {
    for (const id of ids) {
      fx.store.collection("media_assets").insertOne({ _id: id, networkId, kind: "original", contentType: "image/jpeg", immutable: true, sha256: `seed_${id}`, bytes: 1, blobKey: `seed_${id}`, width: null, height: null, durationSeconds: null, createdAt: "2026-11-01T00:00:00.000Z" });
    }
  }
  const dev = device("dev_s");
  const juneDev = device("dev_j");
  const familyToken = (await fx.admit({ networkId: FAMILY, did: SUSAN, device: dev })).accessToken;
  const otherToken = (await fx.admit({ networkId: OTHER, did: SUSAN, device: dev })).accessToken;
  const juneToken = (await fx.admit({ networkId: FAMILY, did: JUNE, device: juneDev })).accessToken;
  return { ...fx, dev, juneDev, familyToken, otherToken, juneToken };
}

test("ac-1: text, photo, video, audio posts store one origin with signed authorship", async () => {
  const { posts, collections, dev, accessToken } = await susanFixture();

  const payload = textPayload();
  const text = (await posts.create({ accessToken, payload, signature: dev.signPayload(payload) })).post;
  assert.equal(text.type, "text");
  assert.equal(text.originNetworkId, FAMILY);
  assert.equal(text.authorId, SUSAN);
  assert.equal(text.visibility, "members-only");

  const photoPayload = { type: "photo", mediaRefs: ["med_1"], text: "the pier" };
  const photo = (await posts.create({ accessToken, payload: photoPayload, signature: dev.signPayload(photoPayload) })).post;
  const videoPayload = { type: "video", mediaRefs: ["med_2"] };
  const video = (await posts.create({ accessToken, payload: videoPayload, signature: dev.signPayload(videoPayload) })).post;
  const audioPayload = { type: "audio", mediaRefs: ["med_3"] };
  const audio = (await posts.create({ accessToken, payload: audioPayload, signature: dev.signPayload(audioPayload) })).post;
  assert.deepEqual([photo.type, video.type, audio.type], ["photo", "video", "audio"]);

  // Exactly one origin; the verified device signature rides the document.
  const storedText = await collections.posts.findOne({ _id: text._id });
  assert.equal(storedText.originNetworkId, FAMILY);
  assert.equal(storedText.deviceSignature, dev.signPayload(payload));
  // PORCH-113: the creation write lands the author's own up-vote in the
  // same operation — the counters resolve the self-vote from birth.
  assert.deepEqual(storedText.interactionCounters, {
    upVolume: 1, downVolume: 0, voteVolume: 1, voteRatio: 1, commentCount: 0, reactionCount: 0,
  });
  const selfVotes = await collections.votes.find({ postId: text._id, memberDid: SUSAN, value: "up" });
  assert.equal(selfVotes.length, 1);
  assert.equal(selfVotes[0].deviceSignature, dev.signPayload(payload));
  // Nothing is stored on any other network.
  assert.deepEqual(await collections.posts.find({ originNetworkId: OTHER }), []);
});

test("ac-1: write shapes fail plainly — unknown type, empty text, media-less photo", async () => {
  const { posts, dev, accessToken } = await susanFixture();

  await assert.rejects(
    () => posts.create({ accessToken, payload: { type: "story", body: "x" }, signature: dev.signPayload({ type: "story", body: "x" }) }),
    (error) => error.code === "E_TYPE_REQUIRED",
  );
  await assert.rejects(
    () => posts.create({ accessToken, payload: { type: "text", text: "   " }, signature: dev.signPayload({ type: "text", text: "   " }) }),
    (error) => error.code === "E_BODY_REQUIRED",
  );
  const photoPayload = { type: "photo", mediaRefs: [] };
  await assert.rejects(
    () => posts.create({ accessToken, payload: photoPayload, signature: dev.signPayload(photoPayload) }),
    (error) => error.code === "E_MEDIA_REQUIRED",
  );
});

test("ac-1: a write claiming a foreign origin never resolves", async () => {
  const { posts, dev, accessToken } = await susanFixture();
  await assert.rejects(
    () =>
      posts.create({
        accessToken,
        payload: { type: "text", text: "hi", networkId: OTHER },
        signature: dev.signPayload({ type: "text", text: "hi", networkId: OTHER }),
      }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
});

test("ac-1: every write is actor-signed — tampered payloads do not verify", async () => {
  const { posts, dev, accessToken } = await susanFixture();
  const payload = textPayload();
  const signature = dev.signPayload(payload);
  const ok = await posts.create({ accessToken, payload, signature });
  assert.ok(ok.post._id);

  await assert.rejects(
    () => posts.create({ accessToken, payload: textPayload({ text: "tampered" }), signature }),
    (error) => error.code === "E_SIGNATURE_INVALID",
  );
  await assert.rejects(
    () => posts.create({ accessToken, payload, signature: null }),
    (error) => error.code === "E_SIGNATURE_REQUIRED",
  );
  await assert.rejects(
    () => posts.create({ accessToken, payload }),
    (error) => error.code === "E_SIGNATURE_REQUIRED",
  );
});

test("ac-1: a group post verifies the group lives on the origin and holds the author", async () => {
  const { posts, groups, collections, dev, familyToken } = await dualFixture();
  const group = await groups.create({ networkId: FAMILY, name: "Picnic Crew", members: [SUSAN] });

  const payload = textPayload({ groupId: group._id });
  const created = await posts.create({ accessToken: familyToken, payload, signature: dev.signPayload(payload) });
  assert.equal(created.post.groupId, group._id);
  const stored = await collections.posts.findOne({ _id: created.post._id });
  assert.equal(stored.groupId, group._id);
  void collections;
});

test("ac-1: group containment rejects foreign groups and non-members", async () => {
  const { posts, groups, dev, familyToken } = await dualFixture();

  const foreignGroup = await groups.create({ networkId: OTHER, name: "Other Crew", members: [SUSAN] });
  await assert.rejects(
    () =>
      posts.create({
        accessToken: familyToken,
        payload: textPayload({ groupId: foreignGroup._id }),
        signature: dev.signPayload(textPayload({ groupId: foreignGroup._id })),
      }),
    (error) => error.code === "E_GROUP_UNKNOWN",
  );

  const closedGroup = await groups.create({ networkId: FAMILY, name: "Closed", members: [JUNE] });
  await assert.rejects(
    () =>
      posts.create({
        accessToken: familyToken,
        payload: textPayload({ groupId: closedGroup._id }),
        signature: dev.signPayload(textPayload({ groupId: closedGroup._id })),
      }),
    (error) => error.code === "E_GROUP_NOT_MEMBER",
  );
});

test("ac-2: cross-post creates an independent post — display hint is the only link", async () => {
  const { posts, collections, dev, familyToken, otherToken } = await dualFixture();

  const photoPayload = { type: "photo", mediaRefs: ["med_src"], text: "sunset" };
  const source = (await posts.create({ accessToken: familyToken, payload: photoPayload, signature: dev.signPayload(photoPayload) })).post;

  // Cross-post to the second network under ITS token: an independent write
  // with its own media ingest (own mediaRefs), no dedupe machinery.
  const crossPayload = { type: "photo", mediaRefs: ["med_own_ingest"], text: "sunset", crossPostRef: source._id };
  const cross = (await posts.create({ accessToken: otherToken, payload: crossPayload, signature: dev.signPayload(crossPayload) })).post;

  assert.notEqual(cross._id, source._id);
  assert.equal(cross.originNetworkId, OTHER);
  assert.equal(cross.authorId, SUSAN);
  assert.deepEqual(cross.mediaRefs, ["med_own_ingest"]); // separate ingest refs
  assert.deepEqual(cross.displayHint, { crossPostOf: source._id });
  assert.equal(source.displayHint, null); // the source document is untouched

  // Two independent stored documents. PORCH-113: cross-posted twins each
  // carry their own independent author self-vote (ac-2).
  const storedSource = await collections.posts.findOne({ _id: source._id });
  const storedCross = await collections.posts.findOne({ _id: cross._id });
  assert.equal(storedSource.originNetworkId, FAMILY);
  assert.equal(storedCross.originNetworkId, OTHER);
  assert.deepEqual(storedSource.interactionCounters.voteVolume, 1);
  assert.deepEqual(storedCross.interactionCounters.voteVolume, 1);

  // The family timeline never shows the cross-post.
  const familyList = await posts.list({ accessToken: familyToken });
  assert.deepEqual(familyList.posts.map((post) => post._id), [source._id]);
});

test("ac-2: cross-post interactions stay contained — voting on one copy leaves the other", async () => {
  const { posts, interactions, collections, dev, familyToken, otherToken } = await dualFixture();
  const photoPayload = { type: "photo", mediaRefs: ["med_src"] };
  const source = (await posts.create({ accessToken: familyToken, payload: photoPayload, signature: dev.signPayload(photoPayload) })).post;
  const crossPayload = { type: "photo", mediaRefs: ["med_own"], crossPostRef: source._id };
  const cross = (await posts.create({ accessToken: otherToken, payload: crossPayload, signature: dev.signPayload(crossPayload) })).post;

  // PORCH-113: each twin holds its own author self-vote. Susan flips the
  // cross copy down (a real write on that twin only); the source keeps its
  // own self-vote untouched.
  const crossVote = { postId: cross._id, value: "down" };
  await interactions.vote({ accessToken: otherToken, payload: crossVote, signature: dev.signPayload(crossVote) });

  const crossCounters = (await collections.posts.findOne({ _id: cross._id })).interactionCounters;
  assert.equal(crossCounters.voteVolume, 1, "the flip re-signed the twin's single effective vote");
  assert.equal(crossCounters.upVolume, 0);
  assert.equal((await collections.posts.findOne({ _id: source._id })).interactionCounters.voteVolume, 1,
    "the source twin keeps its own self-vote — the cross write never touched it");
});

test("ac-5: post deletion cascades transactionally — interactions, derived rows, artifacts all go", async () => {
  const { posts, interactions, quota, collections, dev, familyToken, juneToken, juneDev, realtimePlane } = await dualFixture();
  const payload = { type: "photo", mediaRefs: ["med_a"], text: "trip" };
  const post = (await posts.create({ accessToken: familyToken, payload, signature: dev.signPayload(payload) })).post;

  // Derived artifacts ledger rows + derived-data container rows keyed to the
  // original (rendition, tag, album memberships).
  await quota.recordArtifact({ networkId: FAMILY, kind: "original", bytes: 100, sourceId: post._id });
  await quota.recordArtifact({ networkId: FAMILY, kind: "rendition", bytes: 40, sourceId: "med_a" });
  await collections.derivedData.insertOne({ _id: "ddt_1", networkId: FAMILY, postId: post._id, class: "tag", createdAt: new Date().toISOString() });
  await collections.derivedData.insertOne({ _id: "ddt_2", networkId: FAMILY, postId: post._id, class: "album_membership", createdAt: new Date().toISOString() });

  // Interactions from another member on the post.
  const commentPayload = { postId: post._id, body: "beautiful" };
  await interactions.comment({ accessToken: juneToken, payload: commentPayload, signature: juneDev.signPayload(commentPayload) });
  const heart = { postId: post._id, emoji: "❤️" };
  await interactions.react({ accessToken: juneToken, payload: heart, signature: juneDev.signPayload(heart) });
  const juneVote = { postId: post._id, value: "down" };
  await interactions.vote({ accessToken: juneToken, payload: juneVote, signature: juneDev.signPayload(juneVote) });
  assert.equal((await collections.comments.find({ postId: post._id })).length, 1);

  const signature = dev.signPayload({ kind: "delete", postId: post._id, networkId: FAMILY });
  const result = await posts.deletePost({ accessToken: familyToken, postId: post._id, signature });
  assert.equal(result.deleted, true);
  // post + comment + reaction + 2 votes (the author's self-vote + June's
  // down) + 2 derived rows + 2 artifact rows
  // (this fixture's ledger rows are synthetic keyed counters — the kind
  // original row is keyed by the post id, not a held media ref — so both
  // die with the cascade; the REAL held-original retention of record runs
  // in the lifecycle suite against real asset rows).
  assert.equal(result.cascadeRows, 9);
  assert.ok(result.tombstoneId);

  assert.equal(await collections.posts.findOne({ _id: post._id }), null);
  assert.equal((await collections.comments.find({ postId: post._id })).length, 0);
  assert.equal((await collections.reactions.find({ postId: post._id })).length, 0);
  assert.equal((await collections.votes.find({ postId: post._id })).length, 0);
  assert.equal((await collections.derivedData.find({ postId: post._id })).length, 0);
  // The tombstone of record: attribution + the held original refs, restore
  // window open, nothing purged yet.
  const tombstone = await collections.tombstones.findOne({ _id: result.tombstoneId });
  assert.equal(tombstone.subjectType, "post");
  assert.equal(tombstone.subjectId, post._id);
  assert.equal(tombstone.deletedByRole, "author");
  assert.equal(tombstone.originNetworkId, FAMILY);
  assert.deepEqual(tombstone.mediaOrigins, ["med_a"]);
  assert.equal(tombstone.purgedAt, null);
  assert.ok(new Date(tombstone.purgeAt).getTime() >= new Date(tombstone.deletedAt).getTime() + 29 * 24 * 60 * 60 * 1000);
  // The comment cascade is captured on the tombstone for restore —
  // comments carry no tombstones of their own.
  assert.equal(tombstone.cascade.comments.length, 1);
  assert.equal(tombstone.cascade.subject._id, post._id);
  assert.equal((await collections.tombstones.find({ subjectType: "comment" })).length, 0);
  // The post.deleted event rode the plane, tree-scoped and content-only.
  const { events: planeEvents } = await realtimePlane.readSince(FAMILY, null);
  const removals = planeEvents.filter((row) => row.type === "post.deleted" && row.postId === post._id);
  assert.equal(removals.length, 1);
  assert.deepEqual(removals[0].content.cascadeIds.length, 1);
});

test("ac-5: only the author deletes — another member's signed deletion fails", async () => {
  const { posts, dev, familyToken, juneToken } = await dualFixture();
  const payload = textPayload();
  const post = (await posts.create({ accessToken: familyToken, payload, signature: dev.signPayload(payload) })).post;

  await assert.rejects(
    () => posts.deletePost({ accessToken: juneToken, postId: post._id, signature: "whatever" }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
  void dev;
});

test("ac-5: a mid-flight cascade failure rolls every removal back", async () => {
  const { posts, interactions, collections, dev, familyToken, juneToken, juneDev } = await dualFixture();
  const payload = textPayload();
  const post = (await posts.create({ accessToken: familyToken, payload, signature: dev.signPayload(payload) })).post;
  const commentPayload = { postId: post._id, body: "sweet" };
  await interactions.comment({ accessToken: juneToken, payload: commentPayload, signature: juneDev.signPayload(commentPayload) });
  const party = { postId: post._id, emoji: "🎉" };
  await interactions.react({ accessToken: juneToken, payload: party, signature: juneDev.signPayload(party) });

  // The comments collection fails its first deleteOne mid-cascade (after
  // the post itself was already removed).
  const rawComments = collections.comments;
  let calls = 0;
  const flaky = {
    ...rawComments,
    async deleteOne(filter) {
      calls += 1;
      if (calls === 1) throw new Error("simulated mid-flight failure");
      return rawComments.deleteOne(filter);
    },
  };
  posts.comments = flaky; // service field swap, same store surface

  const signature = dev.signPayload({ kind: "delete", postId: post._id, networkId: FAMILY });
  await assert.rejects(() => posts.deletePost({ accessToken: familyToken, postId: post._id, signature }));

  // The cascade rolled back: the post and both interactions are intact.
  assert.notEqual(await collections.posts.findOne({ _id: post._id }), null);
  assert.equal((await collections.comments.find({ postId: post._id })).length, 1);
  assert.equal((await collections.reactions.find({ postId: post._id })).length, 1);
});

test("ac-5: member-level deletion sweeps all authored originals at the origin", async () => {
  const { posts, interactions, collections, dev, juneDev, familyToken, juneToken } = await dualFixture();

  const minePayload = textPayload({ text: "first" });
  const mine = (await posts.create({ accessToken: familyToken, payload: minePayload, signature: dev.signPayload(minePayload) })).post;
  const junePayload = { type: "text", text: "june post" };
  const junePostObj = (await posts.create({ accessToken: juneToken, payload: junePayload, signature: juneDev.signPayload(junePayload) })).post;

  // Susan interacts with June's post: a comment and a vote, both to be swept.
  const onJune = { postId: junePostObj._id, body: "love it" };
  const susanComment = (await interactions.comment({ accessToken: familyToken, payload: onJune, signature: dev.signPayload(onJune) })).comment;
  const susanVote = { postId: junePostObj._id, value: "up" };
  await interactions.vote({ accessToken: familyToken, payload: susanVote, signature: dev.signPayload(susanVote) });
  // June's own self-vote rides her post from creation (PORCH-113); Susan's
  // vote joins it — two rows before the sweep.
  assert.equal((await collections.votes.find({ postId: junePostObj._id })).length, 2);

  const signature = dev.signPayload({ kind: "delete", scope: "member", networkId: FAMILY });
  const swept = await posts.memberContentSweep({ accessToken: familyToken, signature });
  assert.equal(swept.sweptPosts, 1);

  assert.equal(await collections.posts.findOne({ _id: mine._id }), null);
  assert.equal((await collections.comments.find({ authorDid: SUSAN, networkId: FAMILY })).length, 0);
  assert.equal((await collections.votes.find({ memberDid: SUSAN, networkId: FAMILY })).length, 0);
  assert.equal(await collections.comments.findOne({ _id: susanComment._id }), null);

  // June's post survives and its rank inputs forget Susan's swept vote —
  // June's own self-vote remains (PORCH-113).
  const surviving = await collections.posts.findOne({ _id: junePostObj._id });
  assert.notEqual(surviving, null);
  assert.deepEqual(surviving.interactionCounters, {
    upVolume: 1, downVolume: 0, voteVolume: 1, voteRatio: 1, commentCount: 0, reactionCount: 0,
  });
});

test("ac-5: the member sweep is origin-contained — the other network's posts survive", async () => {
  const { posts, collections, dev, familyToken, otherToken } = await dualFixture();
  const crossPayload = { type: "text", text: "on the other network" };
  const otherPost = (await posts.create({ accessToken: otherToken, payload: crossPayload, signature: dev.signPayload(crossPayload) })).post;

  const signature = dev.signPayload({ kind: "delete", scope: "member", networkId: FAMILY });
  await posts.memberContentSweep({ accessToken: familyToken, signature });

  // The sweep runs at the origin of the signing token only.
  assert.notEqual(await collections.posts.findOne({ _id: otherPost._id }), null);
});
/* ---- PORCH-204: the automation-attributed post write ---------------------- */

test("PORCH-204: an automated post carries its automation attribution and never reads as a member's signed write", async () => {
  const { posts, collections } = await susanFixture();
  const created = await posts.createFromAutomation({
    networkId: FAMILY,
    did: SUSAN,
    text: "Check guest house — the job succeeded. Result: porch lights still on.",
    groupId: null,
    automationRef: "job_1",
  });
  // The member-ambient presentation resolves from the attribution field of
  // record — the post is the member-scope automation's write, never a
  // human member's voice.
  assert.deepEqual(created.automationRef, "job_1");
  const stored = await collections.posts.findOne({ _id: created.post._id });
  assert.equal(stored.authorId, SUSAN);
  assert.equal(stored.groupId, null, "the timeline destination is groupId null on the origin network");
  assert.equal(stored.deviceSignature, null, "nothing member-signed fakes the authorship");
  assert.deepEqual(stored.automationAttribution, { source: "jobs-engine", ref: "job_1" });
  // No member action is invented: no author self-upvote exists on an
  // automation post (the PORCH-113 self-vote is the member behavior).
  assert.equal((await collections.votes.find({})).length, 0);
  assert.deepEqual(stored.interactionCounters, {
    upVolume: 0, downVolume: 0, voteVolume: 0, voteRatio: 0, commentCount: 0, reactionCount: 0,
  });
});

test("PORCH-204: the automated channel write enforces its explicit destination — group containment, no attribution no write", async () => {
  const { posts, groups, collections } = await dualFixture();
  const crew = await groups.create({ networkId: FAMILY, name: "Crew", members: [SUSAN, JUNE] });
  const posted = await posts.createFromAutomation({
    networkId: FAMILY,
    did: SUSAN,
    text: "Check guest house — the job succeeded.",
    groupId: crew._id,
    automationRef: "job_2",
  });
  assert.equal(posted.post.groupId, crew._id);
  // A group NOT holding the acting member refuses — the job runs with its
  // owner's scope, never wider (the delegation law).
  const closed = await groups.create({ networkId: FAMILY, name: "Closed", members: [JUNE] });
  await assert.rejects(
    () => posts.createFromAutomation({ networkId: FAMILY, did: SUSAN, text: "x", groupId: closed._id, automationRef: "job_3" }),
    (error) => error.code === "E_GROUP_NOT_MEMBER",
  );
  // No automation attribution, no write.
  await assert.rejects(
    () => posts.createFromAutomation({ networkId: FAMILY, did: SUSAN, text: "no ref", groupId: null, automationRef: null }),
    (error) => error.code === "E_AUTOMATION_REF_REQUIRED",
  );
  await assert.rejects(
    () => posts.createFromAutomation({ networkId: FAMILY, did: SUSAN, text: "", groupId: null, automationRef: "job_4" }),
    (error) => error.code === "E_BODY_REQUIRED",
  );
  // Only the delivered channel post exists — the refusals created nothing.
  const automated = (await collections.posts.find({})).filter((post) => post.automationAttribution != null);
  assert.equal(automated.length, 1);
});
