// PORCH-209 (PORCH-I-012 PRD 13 / TS 13): the social module's vision media
// surface — the member-scoped read path behind the agent's turn-time media
// resolution. The referenced post read runs through the post module's OWN
// member gates (origin containment + group visibility); images resolve at
// their served rendition; videos resolve through their playable rendition
// sampled to frames — never a raw video pass; a post the member cannot see
// resolves null; and every byte comes from the hub's own storage: zero
// outbound network calls.

import { test } from "node:test";
import assert from "node:assert/strict";

import { device, fixture } from "./helpers/content.fixture.js";
import { assembleSocialModule } from "../src/assemble.js";
import { sha256Hex } from "../src/services/media.store.js";
import { sampleImageBytes, sampleVideoBytes } from "./media.service.test.js";
import { visionFrameCount, visionFrameTimes } from "../src/services/rendition.encoder.js";

const SUSAN = "did:porchlight:susan";
const JUNE = "did:porchlight:june";
const FAMILY = "net_family";
const OTHER = "net_other";

async function visionFixture({ names = null } = {}) {
  // memberNames is the identity-plane resolver callback (DIDs in, family-
  // facing display names out); tests pass a plain { did: name } map.
  const resolver = names ? (dids) => dids.map((did) => ({ did, displayName: names[did] ?? null })) : null;
  const fx = fixture({ memberNames: resolver });
  fx.collections.networks.updateOne({ _id: FAMILY }, { $set: { ownerDid: SUSAN } });
  const mod = assembleSocialModule(fx.store, {
    verifyMemberIdToken: (token) => (token ? { did: token } : null),
    memberNames: resolver,
    media: { chunkSize: 1024 * 1024 },
    realtime: { plane: fx.realtimePlane },
  });
  const susanDev = device("dev_s");
  const juneDev = device("dev_j");
  const susan = { did: SUSAN, dev: susanDev, ...(await fx.admit({ networkId: FAMILY, did: SUSAN, device: susanDev })) };
  const june = { did: JUNE, dev: juneDev, ...(await fx.admit({ networkId: FAMILY, did: JUNE, device: juneDev })) };
  // The upload/create flows read `member.token` (the mixed-media fixture's alias).
  susan.token = susan.accessToken;
  june.token = june.accessToken;
  return { ...fx, mod, susan, june, vision: mod.visionMediaSurface, posts: mod.postService };
}

/** Drive a full upload (begin → chunk → complete); returns the committed id. */
async function upload(media, token, dev, bytes, contentType) {
  const declare = { scope: "media-upload", size: bytes.length, contentType };
  const begin = await media.beginUpload({ accessToken: token, payload: declare, signature: dev.signPayload(declare) });
  const count = Math.ceil(bytes.length / begin.chunkSize);
  for (let index = 0; index < count; index += 1) {
    const chunk = bytes.subarray(index * begin.chunkSize, (index + 1) * begin.chunkSize);
    await media.putChunk({ accessToken: token, uploadId: begin.uploadId, index, bytes: chunk, chunkSha: sha256Hex(chunk) });
  }
  const committed = await media.completeUpload({
    accessToken: token,
    uploadId: begin.uploadId,
    payload: { sha256: sha256Hex(bytes), size: bytes.length },
    signature: dev.signPayload({ scope: "media-commit", uploadId: begin.uploadId, sha256: sha256Hex(bytes), size: bytes.length }),
  });
  return committed.mediaId;
}

async function createPost(fx, member, payload) {
  return fx.posts.create({ accessToken: member.token, payload, signature: member.dev.signPayload(payload) });
}

/* ---- ac-1: the served image resolves as base64 prompt content ----------- */

test("ac-1: a referenced image post resolves its served rendition as one base64 image row", async () => {
  const fx = await visionFixture();
  const photo = await upload(fx.mediaService ?? fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleImageBytes({ seed: 3 }), "image/jpeg");
  const { post } = await createPost(fx, fx.susan, { type: "photo", mediaRefs: [photo], text: "the pier at dawn" });

  const resolved = await fx.vision.resolvePostMedia({ did: SUSAN, postId: post._id });
  assert.ok(resolved, "the member's own referenced post resolves");
  assert.equal(resolved.postId, post._id);
  assert.equal(resolved.media.length, 1);
  const item = resolved.media[0];
  assert.equal(item.kind, "image");
  assert.equal(item.unreadable ?? false, false);
  // The served-rendition law: images enter at their served rung (the
  // album-1080 webp row), never the archive original on its own.
  assert.ok(item.mime.startsWith("image/"), `the row carries a pixel mime (${item.mime})`);
  assert.ok(typeof item.imageBase64 === "string" && item.imageBase64.length > 0, "base64 pixel payload present");
  // Decodable: the payload is real pixels, not a descriptor.
  assert.ok(Buffer.from(item.imageBase64, "base64").length > 0);
});

/* ---- ac-2: video sight is frame-based ----------------------------------- */

test("ac-2: a referenced video post resolves sampled frames — the playable bytes never ride the payload", async () => {
  const fx = await visionFixture();
  const media = fx.mod.mediaService;
  const clip = await upload(media, fx.susan.token, fx.susan.dev, await sampleVideoBytes({ seconds: 8 }), "video/mp4");
  const { post } = await createPost(fx, fx.susan, { type: "video", mediaRefs: [clip], text: "the sprinkler" });

  const resolved = await fx.vision.resolvePostMedia({ did: SUSAN, postId: post._id });
  const item = resolved.media[0];
  assert.equal(item.kind, "video");
  assert.equal(item.unreadable ?? false, false);
  // The frame plan of record (build decision): an 8-second clip carries 3
  // frames spread across its timeline, read like photos.
  assert.equal(item.frameCount, visionFrameCount(8));
  assert.equal(item.frames.length, 3);
  for (const frame of item.frames) {
    assert.ok(typeof frame === "string" && frame.length > 0, "every frame is a base64 pixel payload");
  }
  assert.equal(item.mime, "image/jpeg", "frames ride as photos");
  // No raw video file ever passes: no playable bytes anywhere in the payload.
  const payload = JSON.stringify(resolved);
  assert.equal(/"playableBytes"/.test(payload), false, "no playable bytes in the resolution payload");
  assert.equal(/video\/mp4/.test(payload), false, "no video mime in the resolution payload");

  // The frame times spread: first, middle, last for a 3-frame plan.
  const times = visionFrameTimes(8, 3);
  assert.deepEqual(times, [0, 3.975, 7.95]);
});

/* ---- ac-4: sight is delegation-bounded ---------------------------------- */

test("ac-4: a private-group post a non-member references resolves null — no media, no read", async () => {
  const fx = await visionFixture();
  const photo = await upload(fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleImageBytes({ seed: 5 }), "image/jpeg");
  const group = await fx.groups.create({ networkId: FAMILY, name: "Picnic plans", members: [SUSAN] });
  const { post } = await createPost(fx, fx.susan, { type: "photo", mediaRefs: [photo], text: "secret beach spot", groupId: group._id });

  assert.equal(await fx.vision.resolvePostMedia({ did: JUNE, postId: post._id }), null, "June cannot see the private group — nothing resolves");
  // The member who CAN see it resolves normally.
  const own = await fx.vision.resolvePostMedia({ did: SUSAN, postId: post._id });
  assert.equal(own.media[0].kind, "image");
});

test("ac-4: a post of another origin and a deleted post resolve null", async () => {
  const fx = await visionFixture();
  // A genuinely foreign post: a member of the OTHER origin posts there, and
  // a family member references its id — origin containment makes it
  // nonexistent here, nothing resolves.
  const otherDev = device("dev_o");
  const ora = { did: "did:porchlight:ora", dev: otherDev, ...(await fx.admit({ networkId: OTHER, did: "did:porchlight:ora", device: otherDev })) };
  ora.token = ora.accessToken;
  const foreignBytes = await sampleImageBytes({ seed: 11 });
  const declare = { scope: "media-upload", size: foreignBytes.length, contentType: "image/jpeg" };
  const begin = await fx.mod.mediaService.beginUpload({ accessToken: ora.token, payload: declare, signature: ora.dev.signPayload(declare) });
  await fx.mod.mediaService.putChunk({ accessToken: ora.token, uploadId: begin.uploadId, index: 0, bytes: foreignBytes, chunkSha: sha256Hex(foreignBytes) });
  const foreign = await fx.mod.mediaService.completeUpload({
    accessToken: ora.token,
    uploadId: begin.uploadId,
    payload: { sha256: sha256Hex(foreignBytes), size: foreignBytes.length },
    signature: ora.dev.signPayload({ scope: "media-commit", uploadId: begin.uploadId, sha256: sha256Hex(foreignBytes), size: foreignBytes.length }),
  });
  const foreignPayload = { type: "photo", mediaRefs: [foreign.mediaId], text: "other family's pier" };
  const { post: foreignPost } = await fx.posts.create({ accessToken: ora.token, payload: foreignPayload, signature: ora.dev.signPayload(foreignPayload) });
  assert.equal(await fx.vision.resolvePostMedia({ did: JUNE, postId: foreignPost._id }), null, "a member without origin reach resolves null");
  // The originating member CAN resolve their own network's post.
  const ownForeign = await fx.vision.resolvePostMedia({ did: ora.did, postId: foreignPost._id });
  assert.equal(ownForeign.media[0].kind, "image");

  // The member's own post after deletion: the restore window holds the
  // read — deleted media never renders, never resolves.
  const ownPhoto = await upload(fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleImageBytes({ seed: 13 }), "image/jpeg");
  const { post: doomed } = await createPost(fx, fx.susan, { type: "photo", mediaRefs: [ownPhoto], text: "to be deleted" });
  assert.ok(await fx.vision.resolvePostMedia({ did: SUSAN, postId: doomed._id }), "visible before deletion");
  await fx.posts.deletePost({ accessToken: fx.susan.token, postId: doomed._id, signature: fx.susan.dev.signPayload({ kind: "delete", postId: doomed._id, networkId: FAMILY }) });
  assert.equal(await fx.vision.resolvePostMedia({ did: SUSAN, postId: doomed._id }), null, "deleted: nothing resolves");
});

/* ---- ac-6: hub-local + audited ------------------------------------------- */

test("ac-6: the resolution path performs zero outbound network calls, and each resolved post lands one audited agent-attribution row", async () => {
  const fx = await visionFixture();
  const photo = await upload(fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleImageBytes({ seed: 17 }), "image/jpeg");
  const clip = await upload(fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleVideoBytes({ seconds: 5 }), "video/mp4");
  const { post: photoPost } = await createPost(fx, fx.susan, { type: "photo", mediaRefs: [photo], text: "dawn" });
  const { post: clipPost } = await createPost(fx, fx.susan, { type: "video", mediaRefs: [clip], text: "dusk" });

  const originalFetch = globalThis.fetch;
  let dialed = 0;
  globalThis.fetch = async (...args) => {
    dialed += 1;
    throw new Error(`outbound call attempted during resolution: ${args[0]}`);
  };
  try {
    const a = await fx.vision.resolvePostMedia({ did: SUSAN, postId: photoPost._id });
    const b = await fx.vision.resolvePostMedia({ did: SUSAN, postId: clipPost._id });
    assert.equal(a.media[0].kind, "image");
    assert.equal(b.media[0].kind, "video");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(dialed, 0, "zero outbound requests during resolution (egress-free law)");

  const rows = await fx.collections.auditEvents.find({ networkId: FAMILY });
  const visionRows = rows.filter((row) => row.action === "agent_vision_read");
  assert.equal(visionRows.length, 2, "one audited row per resolved post read");
  assert.ok(visionRows.every((row) => row.did === SUSAN), "rows carry the acting member");
  assert.ok(visionRows.every((row) => row.detail?.source === "agent"), "rows carry agent attribution");
  const clipRow = visionRows.find((row) => row.detail?.postId === clipPost._id);
  assert.equal(clipRow.detail.frameCount, visionFrameCount(5));

  // Cross-post composition: each post resolved independently under the
  // same laws — no shared state, no ordering dependency.
  assert.notEqual(photoPost._id, clipPost._id);
});

/* ---- PORCH-309 (pair-13 subject arm): the member-asked resolution -------- */

test("ac-1 (subject arm): a member-asked subject resolves exactly the member-visible posts matching the ask, through the same authorized-read pipeline", async () => {
  const fx = await visionFixture({ names: { [SUSAN]: "Sarah Newton", [JUNE]: "June River" } });
  const photo = await upload(fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleImageBytes({ seed: 31 }), "image/jpeg");
  const { post: sarahs } = await createPost(fx, fx.susan, { type: "photo", mediaRefs: [photo], text: "the pier at dawn" });
  const ownPhoto = await upload(fx.mod.mediaService, fx.june.token, fx.june.dev, await sampleImageBytes({ seed: 33 }), "image/jpeg");
  await createPost(fx, fx.june, { type: "photo", mediaRefs: [ownPhoto], text: "june's own pier" });

  const resolved = await fx.vision.resolveSubjectMedia({ did: JUNE, subject: "sarah" });
  assert.ok(resolved, "the ask resolves");
  assert.equal(resolved.truncated, false);
  assert.equal(resolved.matched.length, 1, "exactly the posts BY the named subject — June's own never rides another's ask");
  assert.equal(resolved.matched[0].postId, sarahs._id);
  assert.equal(resolved.matched[0].networkId, FAMILY);
  assert.equal(resolved.matched[0].media.length, 1);
  assert.equal(resolved.matched[0].media[0].kind, "image");
  assert.ok(typeof resolved.matched[0].media[0].imageBase64 === "string" && resolved.matched[0].media[0].imageBase64.length > 0, "the same served-rendition pixel payload the reference arm rides");

  // The full-name spelling answers for the same subject — token law.
  const byFullName = await fx.vision.resolveSubjectMedia({ did: JUNE, subject: "sarah newton" });
  assert.equal(byFullName.matched.length, 1);
  assert.equal(byFullName.matched[0].postId, sarahs._id);
});

test("ac-2 (subject arm): the audit row lands carrying the query class and the resolved count — never member content", async () => {
  const fx = await visionFixture({ names: { [SUSAN]: "Sarah Newton", [JUNE]: "June River" } });
  const photo = await upload(fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleImageBytes({ seed: 35 }), "image/jpeg");
  await createPost(fx, fx.susan, { type: "photo", mediaRefs: [photo], text: "the pier at dawn" });

  const resolved = await fx.vision.resolveSubjectMedia({ did: JUNE, subject: "sarah" });
  assert.equal(resolved.matched.length, 1);

  const rows = (await fx.collections.auditEvents.find({ networkId: FAMILY })).filter((row) => row.action === "agent_subject_resolve");
  assert.ok(rows.length >= 1, "the resolution's audit row lands");
  const askRows = rows.filter((row) => row.detail?.resolvedCount === 1);
  assert.ok(askRows.length >= 1, "the row carries the resolved count");
  for (const row of askRows) {
    assert.equal(row.did, JUNE, "rows carry the acting member");
    assert.equal(row.detail.queryClass, "subject_ask", "the query class of record");
    assert.equal(row.detail.source, "agent");
    const detail = JSON.stringify(row.detail);
    assert.equal(detail.includes("sarah"), false, "no subject name rides the row");
    assert.equal(/post_/i.test(detail), false, "no post id rides the resolution row (the per-post reads carry their own agent_vision_read rows)");
  }
});

test("ac-4 (subject arm): a post the member cannot see resolves nothing — no media, no read, an honest zero", async () => {
  const fx = await visionFixture({ names: { [SUSAN]: "Sarah Newton", [JUNE]: "June River" } });
  const photo = await upload(fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleImageBytes({ seed: 37 }), "image/jpeg");
  const group = await fx.groups.create({ networkId: FAMILY, name: "Picnic plans", members: [SUSAN] });
  const { post } = await createPost(fx, fx.susan, { type: "photo", mediaRefs: [photo], text: "secret beach spot", groupId: group._id });

  const resolved = await fx.vision.resolveSubjectMedia({ did: JUNE, subject: "sarah" });
  assert.equal(resolved.matched.length, 0, "June cannot see the private group — the subject resolves nothing");
  const readRows = (await fx.collections.auditEvents.find({ networkId: FAMILY })).filter((row) => row.action === "agent_vision_read");
  assert.equal(readRows.length, 0, "no authorized post read fired for a post the member cannot see");

  // The member who CAN see it resolves the same subject normally.
  const own = await fx.vision.resolveSubjectMedia({ did: SUSAN, subject: "sarah" });
  assert.equal(own.matched.length, 1);
  assert.equal(own.matched[0].postId, post._id);
});

test("ac-4 (subject arm): no ask, no enumeration — the surface carries no member-initiated scan", async () => {
  const fx = await visionFixture({ names: { [SUSAN]: "Sarah Newton", [JUNE]: "June River" } });
  const photo = await upload(fx.mod.mediaService, fx.susan.token, fx.susan.dev, await sampleImageBytes({ seed: 39 }), "image/jpeg");
  await createPost(fx, fx.susan, { type: "photo", mediaRefs: [photo], text: "the pier at dawn" });

  // Empty/degenerate calls are refused before any enumeration fires.
  assert.equal(await fx.vision.resolveSubjectMedia({ did: JUNE }), null, "no subject, no resolution");
  assert.equal(await fx.vision.resolveSubjectMedia({ did: JUNE, subject: "   " }), null, "a whitespace subject resolves nothing");
  const scans = (await fx.collections.auditEvents.find({ networkId: FAMILY })).filter((row) => row.action === "agent_subject_resolve");
  assert.equal(scans.length, 0, "no resolve, no audit row — nothing fired");

  // A subject nobody answers to resolves honestly empty — no error, no media.
  const nobody = await fx.vision.resolveSubjectMedia({ did: JUNE, subject: "nobody" });
  assert.deepEqual(nobody.matched, []);
});

test("ac-3 (subject arm): the read cap stops the enumeration honestly and stays egress-free", async () => {
  const fx = await visionFixture({ names: { [SUSAN]: "Sarah Newton", [JUNE]: "June River" } });
  for (let index = 0; index < 13; index += 1) {
    await createPost(fx, fx.susan, { type: "text", text: `note number ${index}` });
  }
  const originalFetch = globalThis.fetch;
  let dialed = 0;
  globalThis.fetch = async (...args) => {
    dialed += 1;
    throw new Error(`outbound call attempted during subject resolution: ${args[0]}`);
  };
  try {
    const resolved = await fx.vision.resolveSubjectMedia({ did: JUNE, subject: "sarah" });
    assert.equal(resolved.matched.length, 12, "the post cap of record stops the read");
    assert.equal(resolved.truncated, true, "the honest truncated marker rides when more existed");
    assert.ok(resolved.matched.every((match) => match.media.length === 0 || match.media.every((item) => item.kind !== "video")), "text posts carry no media rows");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(dialed, 0, "zero outbound requests during subject resolution (egress-free law)");

  const rows = (await fx.collections.auditEvents.find({ networkId: FAMILY })).filter((row) => row.action === "agent_subject_resolve");
  assert.ok(rows.some((row) => row.detail?.resolvedCount === 12), "the capped resolved count lands");
});

test("ac-5 (subject arm): the subject arm ships without the registry tag seam — attribution names are the only match surface", async () => {
  const fx = await visionFixture({ names: { [SUSAN]: "Sarah Newton", [JUNE]: "June River" } });
  // A manual people tag naming Sarah on JUNE's post never turns June's
  // post into one of Sarah's — the ask is author-scoped of record.
  const photo = await upload(fx.mod.mediaService, fx.june.token, fx.june.dev, await sampleImageBytes({ seed: 41 }), "image/jpeg");
  const { post: junephoto } = await createPost(fx, fx.june, { type: "photo", mediaRefs: [photo], text: "june's pier, sarah in frame" });
  // The manual people-tag surface of record (the only tag vocabulary in
  // the repo today): a member-authored derived-artifact row, exactly the
  // row the feed search matches — never a recognition-driven seam, which
  // does not exist yet, and which no code here anticipates.
  await fx.collections.derivedData.insertOne({
    _id: "ddt_tag_sarah_1",
    networkId: FAMILY,
    postId: junephoto._id,
    class: "tag",
    value: "Sarah Newton",
    createdAt: new Date().toISOString(),
  });
  const resolved = await fx.vision.resolveSubjectMedia({ did: JUNE, subject: "sarah" });
  assert.equal(resolved.matched.length, 0, "a tag on someone else's post never resolves under the subject ask — the registry tag seam carries nothing yet, and nothing here anticipates it");
});
