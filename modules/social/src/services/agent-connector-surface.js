import { typedError } from "./post.service.js";
import { groupVisibility } from "./group.service.js";
import { requirePerimeter } from "./feed.service.js";

/**
 * The social module's agent connector surface (PORCH-193, PORCH-I-013 pair
 * 5): the seam the agent module's social connector tools ride. Every read
 * is the social module's OWN service read under the acting member's
 * perimeter — the same filters the member's UI reads apply (the feed
 * delivery/visibility predicates, the group visibility gates) — so the
 * connector sees exactly what the member sees: a member who cannot see
 * something gets an honest answer, never a peek. No permission logic of
 * its own: the surface resolves the perimeter through the membership
 * service and delegates every read to the FeedService / GroupService
 * verticals.
 *
 * Audit lands with agent attribution in the same family as UI reads: one
 * `audit_events` row per connector read (the social module's audit
 * family), `did` = the acting member, `detail` carries the agent
 * attribution (`source: "agent"`, `agentTool`).
 *
 * There is NO publish path and NO draft store on this surface: the only
 * non-read callable is the draft handoff's target validation — the member
 * does the posting from the compose surface the handoff opens.
 */

/** Connectors answer from a bounded read: the freshest 25 posts. */
const READ_POST_LIMIT = 25;
/** One post's text stays whole up to the cap; longer bodies truncate. */
const READ_TEXT_LIMIT = 4000;
/** A comment's text truncates harder inside a card's reply slice. */
const READ_REPLY_TEXT_LIMIT = 600;

const REFUSALS = {
  E_GROUP_UNKNOWN: "That group doesn't exist in this network.",
  E_GROUP_NOT_MEMBER: "Only members of the group can post into it.",
};

function truncate(text, limit) {
  if (typeof text !== "string") return null;
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** One decorated feed view as the connector answers it — exactly the card
 * the member's timeline renders (author, text, at, group chip, the ruled
 * counters, the top-four reply slice), with media named, not fetched. */
function compactPost(view) {
  if (!view || typeof view !== "object") return null;
  const mediaCount = Array.isArray(view.mediaRefs) ? view.mediaRefs.length : 0;
  return {
    id: view._id,
    author: view.authorName ?? null,
    type: view.type ?? null,
    text: truncate(view.text, READ_TEXT_LIMIT),
    at: view.createdAt ?? null,
    inGroup: view.groupName ?? null,
    upCount: view.upCount ?? 0,
    replyTotal: view.replyTotal ?? null,
    mediaCount: mediaCount > 0 ? mediaCount : null,
    replies: (Array.isArray(view.replySlice) ? view.replySlice : []).map((comment) => ({
      author: comment?.authorName ?? null,
      text: truncate(comment?.text, READ_REPLY_TEXT_LIMIT),
      responseCount: comment?.responseCount ?? null,
    })),
  };
}

function compactPosts(views) {
  const rows = (Array.isArray(views) ? views : []).map(compactPost).filter(Boolean);
  return { posts: rows.slice(0, READ_POST_LIMIT), total: rows.length, truncated: rows.length > READ_POST_LIMIT };
}

function sumAggregates(perNetwork) {
  return {
    total: perNetwork.reduce((sum, r) => sum + r.total, 0),
    posts: perNetwork
      .flatMap((r) => r.posts)
      .sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")))
      .slice(0, READ_POST_LIMIT),
  };
}

/**
 * Build the connector surface over the social module's service verticals.
 *
 * @param {{
 *   membership: import("./membership.service.js").MembershipService,
 *   feed: import("./feed.service.js").FeedService,
 *   groups: import("./group.service.js").GroupService,
 *   audit: import("./audit.service.js").AuditService,
 * }} deps
 */
export function createSocialConnectorSurface({ membership, feed, groups, audit }) {
  const missing = [
    ...(typeof membership?.activeNetworkMemberships !== "function" ? ["membership"] : []),
    ...(typeof feed?.timelineFor !== "function" ? ["feed"] : []),
    ...(typeof groups?.list !== "function" ? ["groups"] : []),
    ...(typeof audit?.record !== "function" ? ["audit"] : []),
  ];
  if (missing.length > 0) {
    throw new TypeError(`createSocialConnectorSurface: missing ${missing.join(", ")} — the surface rides the social module's own service verticals and refuses to build without them`);
  }

  async function networksOf(did) {
    if (typeof did !== "string" || did.length === 0) return [];
    const rows = await membership.activeNetworkMemberships({ did });
    return Array.isArray(rows) ? rows : [];
  }

  async function auditRead({ networkId, did, action, agentTool }) {
    const perimeter = requirePerimeter({ networkId, did });
    await audit.record({
      networkId: perimeter.networkId,
      did: perimeter.did,
      action,
      detail: { source: "agent", agentTool: agentTool ?? null },
    });
  }

  return {
    /** The acting member's active network memberships — the reach check of record. */
    networks: async ({ did } = {}) => networksOf(did),

    /** The member's timeline exactly as their feed serves it (all their
     * networks, newest first), one audited row per network read. */
    async timeline({ did, agentTool } = {}) {
      const rows = await networksOf(did);
      if (rows.length === 0) return { posts: [], total: 0, truncated: false };
      const perNetwork = [];
      for (const row of rows) {
        const read = await feed.timelineFor({ networkId: row.networkId, did });
        perNetwork.push({ networkId: row.networkId, ...compactPosts(read.posts) });
        await auditRead({ networkId: row.networkId, did, action: "agent_feed_read", agentTool });
      }
      return sumAggregates(perNetwork);
    },

    /** Plain-text search over the member's visible rows, as their search
     * surface serves it. */
    async search({ did, query, agentTool } = {}) {
      const rows = await networksOf(did);
      if (rows.length === 0) return { query: typeof query === "string" ? query.trim() : "", posts: [], total: 0, truncated: false };
      const perNetwork = [];
      for (const row of rows) {
        const read = await feed.searchFor({ networkId: row.networkId, did, query });
        perNetwork.push({ networkId: row.networkId, ...compactPosts(read.posts) });
        await auditRead({ networkId: row.networkId, did, action: "agent_feed_read", agentTool });
      }
      const summed = sumAggregates(perNetwork);
      return { query: typeof query === "string" ? query.trim() : "", ...summed };
    },

    /** The member's family groups exactly as their groups surface lists
     * them (visibility-filtered; a private non-member group is unknown). */
    async groupList({ did, agentTool } = {}) {
      const rows = await networksOf(did);
      if (rows.length === 0) return { groups: [] };
      const out = [];
      for (const row of rows) {
        const read = await groups.list({ networkId: row.networkId, viewerDid: did });
        for (const group of read) {
          out.push({
            id: group._id,
            name: group.name ?? null,
            visibility: groupVisibility(group),
            isMember: Boolean(group.isMember),
            memberCount: Array.isArray(group.members) ? group.members.length : null,
            networkId: row.networkId,
          });
        }
        await auditRead({ networkId: row.networkId, did, action: "agent_group_read", agentTool });
      }
      return { groups: out };
    },

    /** One group's read: the member's group detail + the group's recent
     * posts (the group timeline exactly as served; `canSeeGroup` gates —
     * a private group a non-member asks for is refused as unknown). */
    async groupRead({ did, groupId, agentTool } = {}) {
      if (typeof groupId !== "string" || groupId.length === 0) {
        throw typedError("E_GROUP_UNKNOWN", REFUSALS.E_GROUP_UNKNOWN);
      }
      const rows = await networksOf(did);
      if (rows.length === 0) {
        throw typedError("E_GROUP_UNKNOWN", REFUSALS.E_GROUP_UNKNOWN);
      }
      const container = await (async () => {
        for (const row of rows) {
          try {
            return { networkId: row.networkId, detail: await groups.get({ networkId: row.networkId, groupId, viewerDid: did }) };
          } catch (cause) {
            if (cause?.code !== "E_GROUP_UNKNOWN") throw cause;
          }
        }
        return null;
      })();
      if (!container) {
        throw typedError("E_GROUP_UNKNOWN", REFUSALS.E_GROUP_UNKNOWN);
      }
      const timeline = await feed.groupTimelineFor({ networkId: container.networkId, did, groupId });
      await auditRead({ networkId: container.networkId, did, action: "agent_group_read", agentTool });
      const compacted = compactPosts(timeline.posts);
      return {
        group: {
          id: container.detail._id,
          name: container.detail.name ?? null,
          visibility: container.detail.visibility ?? groupVisibility(container.detail),
          isMember: Boolean(container.detail.isMember),
          memberCount: Array.isArray(container.detail.members) ? container.detail.members.length : null,
        },
        posts: compacted.posts,
        total: compacted.total,
        truncated: compacted.truncated,
      };
    },

    /** The draft handoff's target validation of record — the ONLY
     * non-read callable, and it writes nothing: the target checks mirror
     * the post-create containment exactly (unknown/foreign group →
     * unknown-shaped; only a group member composes into a group, the same
     * refusals the compose surface's own publish path earns). The drafted
     * text itself is conversation output; nothing is stored here. */
    async draftHandoff({ did, text, groupId } = {}) {
      if (typeof text !== "string" || text.trim().length === 0) {
        throw typedError("E_BODY_REQUIRED", "A draft needs some text.");
      }
      if (groupId == null || groupId === "") {
        return { handed: true, text, groupId: null };
      }
      if (typeof groupId !== "string") {
        throw typedError("E_GROUP_UNKNOWN", REFUSALS.E_GROUP_UNKNOWN);
      }
      const rows = await networksOf(did);
      if (rows.length === 0) {
        throw typedError("E_GROUP_UNKNOWN", REFUSALS.E_GROUP_UNKNOWN);
      }
      for (const row of rows) {
        try {
          const detail = await groups.get({ networkId: row.networkId, groupId, viewerDid: did });
          if (!detail.isMember) {
            throw typedError("E_GROUP_NOT_MEMBER", REFUSALS.E_GROUP_NOT_MEMBER);
          }
          return { handed: true, text, groupId };
        } catch (cause) {
          if (cause?.code !== "E_GROUP_UNKNOWN") throw cause;
        }
      }
      throw typedError("E_GROUP_UNKNOWN", REFUSALS.E_GROUP_UNKNOWN);
    },
  };
}

export default createSocialConnectorSurface;
