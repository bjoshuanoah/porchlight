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
 * There is NO listing, search, or archive-scan surface here and nothing of
 * this class exists anywhere in the tool registry: absence of the tool is
 * the enforcement, and this surface is unreachable without a post id the
 * member themselves brought into the conversation.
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
 * Build the vision media surface over the social module's service verticals.
 *
 * @param {{
 *   membership: import("./membership.service.js").MembershipService,
 *   posts: import("./post.service.js").PostService,
 *   media: import("./media.service.js").MediaService,
 *   audit: import("./audit.service.js").AuditService,
 * }} deps
 */
export function createVisionMediaSurface({ membership, posts, media, audit }) {
  const missing = [
    ...(typeof membership?.activeNetworkMemberships !== "function" ? ["membership"] : []),
    ...(typeof posts?.readVisionPost !== "function" ? ["posts"] : []),
    ...(typeof media?.readVisionMedia !== "function" || typeof media?.sampleVisionFramesFor !== "function" ? ["media"] : []),
    ...(typeof audit?.record !== "function" ? ["audit"] : []),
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
   * The member-scoped resolution of one referenced post: the post read
   * through the member's own gates (first network that contains it), then
   * each media ref independently — images at their served rendition, videos
   * as sampled frames. Per-media failures (tombstone-held, foreign, undecodable)
   * name the item unreadable instead of fabricating an alternative.
   * @returns {Promise<{ postId: string, networkId: string, media: Array<object> } | null>}
   *   null when the post does not resolve under the member's access.
   */
  async function resolve({ did, postId } = {}) {
    if (typeof postId !== "string" || postId.length === 0) return null;
    const networks = await networksOf(did);
    let read = null;
    for (const row of networks) {
      try {
        read = { networkId: row.networkId, resolved: await posts.readVisionPost({ networkId: row.networkId, did, postId }) };
        break;
      } catch (cause) {
        if (cause?.code !== "E_POST_NOT_FOUND") throw cause;
      }
    }
    if (!read) return null;
    const { networkId, resolved } = read;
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

  return {
    /** Resolve one member-referenced post's media as that member. */
    resolvePostMedia: resolve,
  };
}

export default createVisionMediaSurface;
