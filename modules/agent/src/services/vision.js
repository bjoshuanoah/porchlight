/**
 * PORCH-209: the turn-time media resolution step — the member agent's
 * vision on referenced media (PORCH-I-012 PRD 13 / TS 13).
 *
 * Vision is a resolution step in the hub agent loop, not a standing agent
 * capability: the member's message is read for post references; every
 * resolved reference is the grant that fetches that post's media through
 * the social module's member-scoped read path; images ride the prompt
 * as-is at their served rendition and videos as sampled frames. The pure
 * helpers here carry ONLY shape: the reference token grammar, the turn
 * media payload shape, and the turn-scoped context notes. The authorized
 * read lives in the social module (delegation law: the agent's sight
 * structurally cannot exceed the member's own); the prompt placement lives
 * in the inference seam.
 *
 * Hard laws encoded at the shape level:
 * - No-browse: these helpers read a message for explicit references — they
 *   never list, search, or scan media, and no tool surface exists for any
 *   of that (absence of the tool is the enforcement).
 * - Turn-scoped: the media payload has exactly the lifetime of the turn's
 *   inference request; nothing here produces a record that persists.
 * - Egress-free: nothing here speaks the network — reads resolve through
 *   the injected surface against the hub's own storage.
 */

/**
 * The reference token grammar of record (build shape decision, PRD 13:
 * "the exact reference token shape resolves at build"). Post ids are
 * `post_<uuid>` (PostService's create shape of record); a member
 * references a post by its id token — written bare, or inside its
 * canonical `/posts/<postId>` deep link (the share carry's URL). Either
 * spelling is the same reference.
 */
const POST_UUID_TAIL = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const POST_REFERENCE_PATTERN = new RegExp(`post_${POST_UUID_TAIL}`, "gi");

/**
 * The turn's media cap of record (build frame-plan decision): images plus
 * video frames per turn. A member may reference several posts in one turn
 * and each resolves independently under the same laws; beyond the cap the
 * resolution stops reading (the note names it honestly) so no turn can
 * unboundedly load the prompt.
 */
export const MAX_TURN_MEDIA_ITEMS = 12;

/**
 * The image-memory law's notes duty (PORCH-279, PRD 13 amended
 * 6b21b7b6f2d942c3d2fd94ac / TS 13 6b21b7b6f2d942c3d2fd94ab): a turn whose
 * pixels actually ride records what it saw through the runtime's notes
 * seam within the turn — the image's file identity and path plus what it
 * shows, text only; later turns recall from the notes record with zero
 * image bytes, and fresh pixels ride one on-demand re-read (the
 * workspace-read promotion arm) when the member asks to look again. The
 * law rides the turn's composition only when media rides it; the notes
 * seam's pixel guard keeps the record text-only.
 */
export const IMAGE_MEMORY_NOTES_LAW =
	"The images in this turn ride it only — they never ride again on any later turn, and they are never carried or cached between turns. While you can still see them, use the notes tool (mode: set, on this topic) to record one line per image: its file name or path (or the post it came from) and what the image shows, text only — never the image's bytes. On later turns, answer questions about these images from your notes; never ask the member to re-attach, and never re-send the bytes. If the member asks you to look again and fresh pixels genuinely matter, read the file again with workspace_read inside that newer turn — pixels ride their own turn only, so your notes are your image memory.";

/**
 * The post references one turn message carries, deduplicated in first-
 * mention order (cross-post composition: one entry per referenced post,
 * however many times it is mentioned).
 * @param {string|null|undefined} text the member's raw message text
 * @returns {string[]} the referenced post ids of record
 */
export function postReferencesOf(text) {
  if (typeof text !== "string" || text.length === 0) return [];
  const seen = new Set();
  for (const match of text.matchAll(POST_REFERENCE_PATTERN)) {
    seen.add(match[0].toLowerCase());
  }
  return [...seen];
}

/**
 * The turn media payload shape (the inference seam's optional `media`
 * rows): base64 pixel payloads with their mime, one row per image or video
 * frame. Built from the social surface's resolved items in resolution
 * order (images first as their references carry, then a video's frames in
 * timeline order), truncated at the turn cap.
 * @param {Array<object>} items the surface's resolved media items
 * @param {{ max?: number }} [bounds]
 * @returns {{ rows: Array<{ mime: string, imageBase64: string }>, truncated: boolean }}
 */
export function turnMediaRowsOf(items, { max = MAX_TURN_MEDIA_ITEMS } = {}) {
  const rows = [];
  let truncated = false;
  for (const item of items ?? []) {
    if (item?.unreadable) continue;
    const base64 = item?.kind === "video" ? item?.frames ?? [] : [item?.imageBase64 ?? null];
    for (const imageBase64 of base64) {
      if (typeof imageBase64 !== "string" || imageBase64.length === 0) continue;
      if (rows.length >= max) {
        truncated = true;
        return { rows, truncated };
      }
      rows.push({ mime: item?.kind === "video" ? "image/jpeg" : typeof item?.mime === "string" && item.mime ? item.mime : "image/jpeg", imageBase64 });
    }
  }
  return { rows, truncated };
}

/**
 * The resolution outcome's turn notes (system composition, turn-scoped).
 * Media itself rides the inference request; these notes carry only the
 * outcome so the agent answers honestly: what resolved (and how to treat
 * it), what did NOT resolve under the member's access, what could not be
 * read, and the unwired state. Honest-capability note discipline: never
 * invented content, never a silent skip.
 * @param {{
 *   resolved: Array<{ postId: string, images: number, videos: number }>,
 *   unread: Array<{ postId: string, reason: string }>,
 *   unresolvable: string[],
 *   truncated: boolean,
 *   unwired: boolean,
 * }} plan
 * @returns {string[]} the turn notes composed from the outcome
 */
export function visionNotesOf({ resolved = [], unread = [], unresolvable = [], truncated = false, unwired = false } = {}) {
  const notes = [];
  if (unwired) {
    notes.push(
      "This hub cannot resolve referenced posts into images yet, so no media can be shown to you. Referenced media is invisible to you: say plainly you cannot take a look at it, and invent nothing about what it contains.",
    );
  }
  for (const post of resolved) {
    const parts = [
      ...(post.images > 0 ? [post.images === 1 ? "1 photo" : `${post.images} photos`] : []),
      ...(post.videos > 0 ? [post.videos === 1 ? `1 video (${post.frames} frames, read like photos)` : `${post.videos} videos (${post.frames} frames total, read like photos)`] : []),
    ];
    notes.push(
      `Referenced media for this turn: post ${post.postId} — ${parts.join(" and ")} — attached to this turn's message as images, in the order the member referenced them (a video's frames follow its timeline order). Describe only what they actually show; if you cannot tell what something is, say so plainly.`,
    );
  }
  for (const postId of unresolvable) {
    notes.push(
      `The member referenced post ${postId}, but your member cannot see it, so none of it resolved for this turn (their access gate). Never invent anything about that post or its media; be plain that you cannot look at that one.`,
    );
  }
  for (const { postId, reason } of unread) {
    notes.push(
      `One or more media items on post ${postId} could not be read (${reason}) and were not shown to you. Say plainly that part could not be opened; describe nothing you did not actually see.`,
    );
  }
  if (truncated) {
    notes.push(
      "This turn referenced more media than one turn can carry, so only the earliest referenced items were read before the cap. Mention plainly that not everything was looked at if the answer depends on it; never fill the gap by invention.",
    );
  }
  return notes;
}
