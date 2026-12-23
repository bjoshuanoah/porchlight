/**
 * The social module's vision media surface (PORCH-209, PORCH-I-012 PRD 13
 * / TS 13): the seam the agent module's turn-time media resolution step
 * rides. A member references a post in conversation; that reference is the
 * grant for EXACTLY one read of that post's media as the acting member —
 * the post module's own read path gates it (origin containment, group
 * visibility), so the agent's sight structurally cannot exceed the
 * member's vision (delegation law). A post the member cannot see (deleted,
 * tombstoned, other member's private group, another network) resolves to
 * null — the agent answers honestly with nothing to describe.
 *
 * There is NO listing, search, or archive-scan surface reachable by the
 * agent's own initiative and nothing of that class exists anywhere in the
 * tool registry: absence of the tool is the enforcement. The reference
 * arm is unreachable without a post id the member themselves brought into
 * the conversation; the subject arm (PORCH-309, pair 13 amended) is
 * unreachable without a member-asked subject ask — "what did Sarah
 * post?" class — whose only enumeration rides the feed service's own
 * member-visible read path. The member asks; the agent looks; the agent's
 * sight structurally cannot exceed the member's vision either way.
 *
 * Egress-free forever: every byte here comes from the pipeline's
 * content-addressed blob store reads and the bundled ffmpeg's local frame
 * sampling. Zero outbound calls; the egress classes enumeration gains
 * nothing. Media leaves this seam only as turn-scoped base64 payload rows
 * (images at their served rendition; a video as sampled frames read like
 * photos) and never persists: the resolution return is the turn's only
 * consumer, and frames land in no store, no summary, no context document.
 *
 * Audit rides the social audit family with agent attribution, one row per
 * resolved post read — the same family the connector surface reads land.
 */
import { requirePerimeter } from "./feed.service.js";

/**
 * The subject arm's post cap of record (PORCH-309): the read stops after
 * this many member-visible matching posts across the member's networks —
 * the same no-unbounded-load law the turn media cap carries, expressed at
 * the enumeration's source. Anything past the cap is never read and lands
 * as the honest truncated marker the turn's composition names.
 */
export const SUBJECT_POST_CAP = 12;

/**
 * The subject audit action of record (PORCH-309, ac-2): the resolution's
 * audit row — action + detail carrying ONLY the query class and the
 * resolved count, never member content (no post ids, no names in the row;
 * the per-post `agent_vision_read` rows keep carrying the post ids since
 * those are the authorized reads themselves).
 */
export const SUBJECT_AUDIT_ACTION = "agent_subject_resolve";

/**
 * Build the vision media surface over the social module's service verticals.
 *
 * @param {{
 *   membership: import("./membership.service.js").MembershipService,
 *   posts: import("./post.service.js").PostService,
 *   media: import("./media.service.js").MediaService,
 *   audit: import("./audit.service.js").AuditService,
 *   feed: import("./feed.service.js").FeedService,
 * }} deps
 */
export function createVisionMediaSurface({ membership, posts, media, audit, feed }) {
  const missing = [
    ...(typeof membership?.activeNetworkMemberships !== "function" ? ["membership"] : []),
    ...(typeof posts?.readVisionPost !== "function" ? ["posts"] : []),
    ...(typeof media?.readVisionMedia !== "function" || typeof media?.sampleVisionFramesFor !== "function" ? ["media"] : []),
    ...(typeof audit?.record !== "function" ? ["audit"] : []),
    ...(typeof feed?.subjectPostsFor !== "function" ? ["feed"] : []),
  ];
  if (missing.length > 0) {
    throw new TypeError(
      `createVisionMediaSurface: missing ${missing.join(", ")} — the surface rides the social module's own read paths and refuses to build without them`,
    );
  }

  async function networksOf(did) {
    if (typeof did !== "string" || did.length === 0) return [];
    const rows = await membership.activeNetworkMemberships({ did });
    return Array.isArray(rows) ? rows : [];
  }

  /**
   * One authorized post read inside one network (PORCH-309 refactor of
   * PORCH-209): post read through the member's gates, then each media ref
   * independently — images at their served rendition, videos as sampled
   * frames. Per-media failures (tombstone-held, foreign, undecodable)
   * name the item unreadable instead of fabricating an alternative. One
   * audited `agent_vision_read` row per resolved read. Both arm's ride
   * this one path: the reference arm (a referenced post id) and the
   * subject arm (a post that matched a member-asked subject ask).
   * @returns {Promise<{ postId: string, networkId: string, media: Array<object> } | null>}
   *   null when the post does not resolve under the member's access.
   */
  async function resolvePost(networkId, did, postId) {
    if (typeof postId !== "string" || postId.length === 0) return null;
    const resolved = await posts.readVisionPost({ networkId, did, postId });
    const mediaItems = [];
    for (const mediaId of resolved.mediaIds ?? []) {
      try {
        const view = await media.readVisionMedia({ networkId, mediaId });
        if (view.kind === "image") {
          mediaItems.push({ mediaId, kind: "image", mime: view.mime, imageBase64: view.imageBase64, width: view.width, height: view.height });
        } else {
          const frames = await media.sampleVisionFramesFor(view);
          mediaItems.push({ mediaId, kind: "video", mime: "image/jpeg", frames, frameCount: frames.length, width: view.width, height: view.height });
        }
      } catch (cause) {
        mediaItems.push({ mediaId, kind: null, unreadable: true, reason: cause?.code ?? "E_MEDIA_UNREADABLE" });
      }
    }
    const perimeter = requirePerimeter({ networkId, did });
    await audit.record({
      networkId: perimeter.networkId,
      did: perimeter.did,
      action: "agent_vision_read",
      detail: {
        source: "agent",
        postId: resolved.postId,
        mediaCount: (resolved.mediaIds ?? []).length,
        resolvedCount: mediaItems.filter((item) => !item.unreadable).length,
        frameCount: mediaItems.reduce((count, item) => count + (Array.isArray(item.frames) ? item.frames.length : 0), 0),
      },
    });
    return { postId: resolved.postId, networkId, media: mediaItems };
  }

  /**
   * The member-scoped resolution of one referenced post: the first network
   * that contains it under the member's access grants the one read.
   */
  async function resolve({ did, postId } = {}) {
    if (typeof postId !== "string" || postId.length === 0) return null;
    const networks = await networksOf(did);
    for (const row of networks) {
      try {
        return await resolvePost(row.networkId, did, postId);
      } catch (cause) {
        if (cause?.code !== "E_POST_NOT_FOUND") throw cause;
      }
    }
    return null;
  }

  /**
   * PORCH-309 (pair-13 subject arm): the member-asked resolution. The
   * member's own ask ("what did Sarah post?" class) is the grant: the
   * feed service's member-visible enumeration matches posts BY the named
   * subject and each match reads through the SAME authorized-read and
   * frame pipeline as a reference (resolvePost above). A post the member
   * cannot see never rides the enumeration (postVisibleToViewer, the
   * readVisionPost gate's own law), so nothing invisible resolves. A cap
   * stops the read honestly; the audit row lands per network the member
   * holds — query class + resolved count, never member content.
   * @param {{ did?: string, subject?: string }} call
   * @returns {Promise<{ matched: Array<{ postId: string, networkId: string, media: Array<object> }>, matchedCount: number, truncated: boolean } | null>}
   *   null only when the call itself carries no subject (the agent's own
   *   grammar never produces that; an honest null, not a silent scan).
   */
  async function resolveSubject({ did, subject } = {}) {
    const needle = typeof subject === "string" ? subject.trim() : "";
    if (needle.length === 0) return null;
    const networks = await networksOf(did);
    const matched = [];
    let matchedCount = 0;
    let truncated = false;
    for (const row of networks) {
      const perimeter = requirePerimeter({ networkId: row.networkId, did });
      const seen = await feed.subjectPostsFor({ networkId: row.networkId, did: perimeter.did, subject: needle });
      const hits = Array.isArray(seen?.posts) ? seen.posts : [];
      let networkResolved = 0;
      for (const hit of hits) {
        if (matched.length >= SUBJECT_POST_CAP) {
          truncated = true;
          break;
        }
        let resolved = null;
        try {
          resolved = await resolvePost(row.networkId, did, hit.postId);
        } catch (cause) {
          if (cause?.code !== "E_POST_NOT_FOUND") throw cause;
        }
        if (resolved) {
          matched.push(resolved);
          matchedCount += 1;
          networkResolved += 1;
        }
      }
      await audit.record({
        networkId: perimeter.networkId,
        did: perimeter.did,
        action: SUBJECT_AUDIT_ACTION,
        detail: {
          source: "agent",
          queryClass: "subject_ask",
          resolvedCount: networkResolved,
        },
      });
      if (truncated) break;
    }
    return { matched, matchedCount, truncated };
  }

  return {
    /** Resolve one member-referenced post's media as that member. */
    resolvePostMedia: resolve,
    /** Resolve a member-asked subject ask's matching posts' media (PORCH-309). */
    resolveSubjectMedia: resolveSubject,
  };
}

export default createVisionMediaSurface;
