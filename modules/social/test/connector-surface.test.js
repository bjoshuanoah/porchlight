// connector-surface.test.js — the social module's agent connector surface
// (PORCH-193): the surface's reads ARE the module's own service reads
// under the acting member's perimeter (the same delivery/visibility
// predicates the member's UI applies — no duplicated logic), audit lands
// with agent attribution in the audit_events family per network read, the
// honest refusals are unknown-shaped for what the member cannot see, and
// the draft handoff carries the compose surface's own target rules while
// persisting nothing.
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { device, fixture } from "./helpers/content.fixture.js";
import { RankingService } from "../src/services/ranking.service.js";
import { FeedService } from "../src/services/feed.service.js";
import { GroupService } from "../src/services/group.service.js";
import { AuditService } from "../src/services/audit.service.js";
import { createSocialConnectorSurface } from "../src/services/agent-connector-surface.js";

const SUSAN = "did:porchlight:susan";
const JUNE = "did:porchlight:june";
const STRANGER = "did:porchlight:stranger";
const FAMILY = "net_family";

function socialFixture() {
  const fx = fixture({ networkIds: [FAMILY] });
  const ranking = new RankingService();
  const feed = new FeedService({
    posts: fx.collections.posts,
    derivedData: fx.collections.derivedData,
    groups: fx.collections.groups,
    membership: fx.membership,
    ranking,
    media: fx.media,
    comments: fx.collections.comments,
    reactions: fx.collections.reactions,
  });
  const groups = new GroupService({ groups: fx.collections.groups, memberships: fx.collections.memberships });
  const audit = new AuditService(fx.collections.auditEvents);
  const surface = createSocialConnectorSurface({ membership: fx.membership, feed, groups, audit });
  return { ...fx, feed, groups, audit, surface };
}

async function admitAll(fx) {
  const dev = device("dev_s");
  const juneDev = device("dev_j");
  const susan = (await fx.admit({ networkId: FAMILY, did: SUSAN, device: dev })).accessToken;
  const june = (await fx.admit({ networkId: FAMILY, did: JUNE, device: juneDev })).accessToken;
  return { susan, june, dev, juneDev };
}

async function mkPost(fx, token, memberDevice, payload) {
  return (await fx.posts.create({ accessToken: token, payload, signature: memberDevice.signPayload(payload) })).post;
}

async function auditRows(fx) {
  const read = await fx.audit.list({ networkId: FAMILY, limit: 50 });
  return read.events.filter((row) => typeof row?.action === "string" && row.action.startsWith("agent_"));
}

describe("social agent connector surface (PORCH-193)", () => {
  test("the timeline read rides the SAME delivery predicates as the member's feed", async () => {
    const fx = socialFixture();
    const { susan, june, dev, juneDev } = await admitAll(fx);
    // A private group Susan belongs to and one she does not.
    const cousins = await fx.groups.create({ networkId: FAMILY, name: "Cousins", members: [SUSAN], createdBy: SUSAN });
    const club = await fx.groups.create({ networkId: FAMILY, name: "Club", members: [JUNE], createdBy: JUNE });
    const cousinsPost = await mkPost(fx, susan, dev, { type: "text", text: "cousins dinner", groupId: cousins._id });
    const clubPost = await mkPost(fx, june, juneDev, { type: "text", text: "club meeting", groupId: club._id });
    const open = await mkPost(fx, susan, dev, { type: "text", text: "main feed note" });

    const read = await fx.surface.timeline({ did: SUSAN, agentTool: "social_read_feed" });
    const ids = read.posts.map((row) => row.id);
    assert.ok(ids.includes(open._id), "origin posts ride the member's timeline");
    assert.ok(ids.includes(cousinsPost._id), "a group the member holds rides the timeline");
    assert.ok(!ids.includes(clubPost._id), "a group the member is not part of never rides their timeline (public or private alike)");
    const cousinsRow = read.posts.find((row) => row.id === cousinsPost._id);
    assert.equal(cousinsRow.inGroup, "Cousins", "the group chip of record rides the connector answer");
  });

  test("the group read is the member's view exactly: a visible private group reads; a non-member's is honestly unknown", async () => {
    const fx = socialFixture();
    const { susan, dev } = await admitAll(fx);
    const cousins = await fx.groups.create({ networkId: FAMILY, name: "Cousins", members: [SUSAN], createdBy: SUSAN });
    await mkPost(fx, susan, dev, { type: "text", text: "cousins dinner", groupId: cousins._id });

    const read = await fx.surface.groupRead({ did: SUSAN, groupId: cousins._id, agentTool: "social_read_group" });
    assert.equal(read.group.isMember, true);
    assert.equal(read.group.name, "Cousins");
    assert.equal(read.posts.length, 1);
    assert.equal(read.posts[0].text, "cousins dinner");
    await assert.rejects(
      () => fx.surface.groupRead({ did: JUNE, groupId: cousins._id, agentTool: "social_read_group" }),
      /That group doesn't exist in this network/,
      "a private group a non-member asks for is refused exactly as unknown (never a peek)",
    );
    // The member's own groups list is visibility-filtered; the strangers' is not a leak.
    const list = await fx.surface.groupList({ did: STRANGER, agentTool: "social_read_groups" });
    assert.deepEqual(list.groups, []);
  });

  test("the search read rides the SAME visible-row set", async () => {
    const fx = socialFixture();
    const { susan, june, dev, juneDev } = await admitAll(fx);
    const club = await fx.groups.create({ networkId: FAMILY, name: "Club", members: [JUNE], createdBy: JUNE });
    await mkPost(fx, june, juneDev, { type: "text", text: "lake club meeting", groupId: club._id });
    await mkPost(fx, susan, dev, { type: "text", text: "lake photos" });

    const search = await fx.surface.search({ did: SUSAN, query: "lake", agentTool: "social_read_feed" });
    assert.equal(search.posts.length, 1, "the visible-row predicate holds: only what SUSAN can see matches");
    assert.equal(search.posts[0].text, "lake photos");
  });

  test("audit lands with agent attribution in the audit_events family, once per network read", async () => {
    const fx = socialFixture();
    const { susan, dev } = await admitAll(fx);
    await mkPost(fx, susan, dev, { type: "text", text: "hello family" });
    await fx.surface.timeline({ did: SUSAN, agentTool: "social_read_feed" });
    await fx.surface.groupList({ did: SUSAN, agentTool: "social_read_groups" });

    const rows = await auditRows(fx);
    assert.deepEqual(rows.map((row) => row.action).sort(), ["agent_feed_read", "agent_group_read"]);
    for (const row of rows) {
      assert.equal(row.networkId, FAMILY);
      assert.equal(row.did, SUSAN, "the audit row names the acting member");
      assert.equal(row.detail.source, "agent", "the agent attribution rides the same family as UI reads");
      assert.equal(row.detail.agentTool, row.action === "agent_feed_read" ? "social_read_feed" : "social_read_groups");
    }
    // The no-membership member lands no rows (nothing read).
    await fx.surface.timeline({ did: STRANGER, agentTool: "social_read_feed" });
    assert.equal((await auditRows(fx)).length, 2, "a member with no social network reads nothing and audits nothing");
  });

  test("the draft handoff writes nothing and carries the compose surface's own target rules", async () => {
    const fx = socialFixture();
    const { june, juneDev } = await admitAll(fx);
    const cousins = await fx.groups.create({ networkId: FAMILY, name: "Cousins", members: [SUSAN], createdBy: SUSAN });
    const club = await fx.groups.create({ networkId: FAMILY, name: "Club", members: [JUNE], createdBy: JUNE, visibility: "public" });
    const junePost = await mkPost(fx, june, juneDev, { type: "text", text: "club note", groupId: club._id });
    assert.ok(junePost._id);

    // No target: handed, nothing stored (no rows, no documents).
    const before = (await fx.collections.posts.find({})).length;
    const handed = await fx.surface.draftHandoff({ did: SUSAN, text: "See you Sunday at noon!" });
    assert.deepEqual(handed, { handed: true, text: "See you Sunday at noon!", groupId: null });
    assert.equal((await fx.collections.posts.find({})).length, before, "no draft store, no publish path — nothing persisted");
    assert.equal((await auditRows(fx)).length, 0, "the handoff lands no social read rows either");

    // A group the member holds: handed, still nothing stored.
    const intoGroup = await fx.surface.draftHandoff({ did: SUSAN, text: "Cousins dinner?", groupId: cousins._id });
    assert.deepEqual(intoGroup, { handed: true, text: "Cousins dinner?", groupId: cousins._id });
    assert.equal((await fx.collections.posts.find({})).length, before);

    // A group the member can see but does not hold: the compose path's own refusal.
    await assert.rejects(
      () => fx.surface.draftHandoff({ did: SUSAN, text: "hi club", groupId: club._id }),
      /Only members of the group can post into it/,
    );
    // A private group a non-member names: unknown-shaped, never a peek.
    await assert.rejects(
      () => fx.surface.draftHandoff({ did: JUNE, text: "hi", groupId: cousins._id }),
      /That group doesn't exist in this network/,
    );
    // An empty draft refuses plainly.
    await assert.rejects(
      () => fx.surface.draftHandoff({ did: SUSAN, text: "   " }),
      /A draft needs some text/,
    );
  });

  test("the surface refuses to build without its service verticals", () => {
    assert.throws(() => createSocialConnectorSurface({ membership: null, feed: {}, groups: {}, audit: {} }), /missing membership/);
    assert.throws(() => createSocialConnectorSurface({ membership: { activeNetworkMemberships: async () => [] }, feed: {}, groups: {}, audit: {} }), /missing feed/);
    assert.throws(() => createSocialConnectorSurface({ membership: { activeNetworkMemberships: async () => [] }, feed: { timelineFor: async () => ({posts:[]}) }, groups: {}, audit: {} }), /missing groups/);
    assert.throws(() => createSocialConnectorSurface({ membership: { activeNetworkMemberships: async () => [] }, feed: { timelineFor: async () => ({posts:[]}) }, groups: { list: async () => [] }, audit: {} }), /missing audit/);
  });
});
