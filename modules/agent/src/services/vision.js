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

/**
 * PORCH-309 (pair-13 subject arm, amended at user testing Dec 31, 2026):
 * the subject-ask grammar of record. A member's own question about family
 * posts is the granted entry point beside the direct reference; the
 * contract is the member-asked resolution, never one sentence shape. The
 * shipped 12/23 grammar ("what did Sarah post?" only) never once fired
 * in live deployment use — the member's natural ask ("Bobby posted a
 * photo recently. can you tell me what's in it?") resolved zero, the
 * turn answered from the feed-read tool's metadata instead, and the
 * member heard "I can't see the image" against a working pipeline (the
 * production trail: zero agent_vision_read rows ever, one
 * agent_feed_read row for exactly that ask). The ask classes of record
 * now cover the natural shapes, all still member-asked in that turn's
 * own text:
 *   A. "what did|has <name> posted?" (the shipped shape, unchanged);
 *   B. "what <name> posted" — the reportive clause ("show me what Bobby
 *      posted", "tell me what Sarah shared");
 *   C. "did|has <name> post…?" — the bare did-question with an in-message
 *      question mark ("did Bobby post anything today?");
 *   D. "<name> posted|shared|uploaded … photo|picture|image|video …" — the
 *      verb-first ask, gated on an in-message question mark ("Bobby
 *      posted a photo recently. can you tell me what's in it?");
 *   E. "<name>'s photo|picture|image|video …" — the possessive ask, gated
 *      on an in-message question mark ("what's in Bobby's photo?").
 * Anything without an ask frame still never fires: a statement about a
 * post with no question carries no grant ("Bobby posted a photo of the
 * dog."), a bare name mention resolves nothing, a reference-carrying
 * message keeps the reference arm's precedence. The pronoun and
 * who/interrogative classes never resolve a member by design — the arm
 * answers about OTHERS in the family the member can see, never an
 * autonomous probe.
 */
const NAME_SPAN = "[\\p{L}][\\p{L}'’-]*(?:\\s+[\\p{L}][\\p{L}'’-]*?){0,3}";
const NAME_SPAN_LAZY = `[\\p{L}][\\p{L}'’-]*(?:\\s+[\\p{L}][\\p{L}'’-]*){0,3}?`;
const POST_VERB = "(?:posts?|posted|posting|shares?|shared|sharing|uploads?|uploaded|uploading)";

/** Arm A of record: the shipped "what did|has <name> post…?" shape. */
export const SUBJECT_ASK_PATTERN =
	new RegExp(`\\bwhat\\s+(?:(?:posts|photos|videos)\\s+(?:did|has)|did|has)\\s+(${NAME_SPAN})\\s+${POST_VERB}\\b`, "iu");
/** Arm B: the reportive "what <name> posted" clause. */
const ASK_PATTERN_B = new RegExp(`\\bwhat\\s+(${NAME_SPAN_LAZY})\\s+${POST_VERB}\\b`, "iu");
/** Arm C: bare did/has question, gated on an in-message question mark. */
const ASK_PATTERN_C = new RegExp(`\\b(?:did|has)\\s+(${NAME_SPAN_LAZY})\\s+${POST_VERB}\\b`, "iu");
/** Arm D: verb-first media ask, gated on an in-message question mark. */
const ASK_PATTERN_D = new RegExp(`\\b(${NAME_SPAN_LAZY})\\s+${POST_VERB}\\b[^?\\n]{0,120}?\\b(?:photos?|pics?|pictures?|images?|videos?|clips?)\\b`, "iu");
/** Arm E: possessive media ask, gated on an in-message question mark. */
const ASK_PATTERN_E = new RegExp(`\\b(${NAME_SPAN_LAZY})\\s?(?:'s|'’|')\\s?(?:photos?|pics?|pictures?|images?|videos?|clips?)\\b`, "iu");

/**
 * The subjects that never resolve by grammar: the ask is about a named
 * other, never a pronoun, never the question word, never a filler token
 * caught by a lazy name span.
 */
const NON_SUBJECTS = new Set([
	"you", "i", "me", "my", "we", "us", "our", "he", "she", "it", "its", "they", "them", "their",
	"everyone", "anyone", "someone", "anybody", "everybody", "nobody",
	"who", "whom", "whose", "when", "where", "why", "how", "which", "what",
	"that", "this", "these", "those", "there", "than", "then", "if", "as",
	"the", "a", "an", "in", "on", "at", "by", "for", "from", "with", "of",
	"to", "up", "out", "off", "over", "under", "about", "around", "and",
	"or", "but", "just", "only", "once", "now", "today", "yesterday",
	"tomorrow", "recently", "last", "next", "first", "new", "old",
]);

/**
 * The needle one ask candidate carries, or null: trimmed, lowercased,
 * possessive-stripped, and rejected when any token is a never-resolve
 * word (the capture is lazy and leftmost, so a candidate whose span
 * swallowed a filler token is refused and the scan continues to the next
 * candidate). A possessive ending on a captured token is not part of the
 * name ("bobby's photo" answers to "bobby"): the strip runs before the
 * rejection so a contraction like "what's" resolves to its never-resolve
 * word and refuses the candidate instead of leaking it as a subject.
 */
const POSSESSIVE_TAIL = /['’](?:s)?$/;
function needleOf(capture) {
  const subject = String(capture ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.,!?;:]+$/g, "")
    .toLowerCase();
  if (subject.length === 0) return null;
  const tokens = [];
  for (const raw of subject.split(" ")) {
    const token = raw.replace(POSSESSIVE_TAIL, "");
    if (NON_SUBJECTS.has(token)) return null;
    tokens.push(token);
  }
  return tokens.join(" ");
}

/**
 * The ask candidates one pattern carries, in scan order: every global
 * match is a candidate; the needle gate runs per candidate.
 */
function* candidatesOf(pattern, text) {
  const scan = new RegExp(pattern.source, pattern.flags.replace(/[dy]/g, "") + "g");
  let match;
  while ((match = scan.exec(text)) !== null) {
    const needle = needleOf(match[1]);
    if (needle !== null) {
      yield needle;
    } else {
      // A swallowed filler token refused this candidate: rescan from the
      // next position so the overlapping shorter candidate (the name the
      // lazy span wrapped) still gets its turn.
      scan.lastIndex = match.index + 1;
      continue;
    }
    if (match.index === scan.lastIndex) scan.lastIndex += 1;
  }
}

/**
 * The subject ask one turn message carries, or null. Deliberately fires
 * ONLY on a turn with no post reference: the reference arm keeps its
 * precedence (the member pointed at a post; that is the grant of record),
 * and the subject arm composes beside it only in a reference-free turn.
 * @param {string|null|undefined} text the member's raw message text
 * @returns {{ subject: string } | null}
 */
export function subjectAskOf(text) {
  if (typeof text !== "string" || text.length === 0) return null;
  if (postReferencesOf(text).length > 0) return null;
  // Arms A and B carry the "what" frame; no extra gate beyond the verb.
  for (const pattern of [SUBJECT_ASK_PATTERN, ASK_PATTERN_B]) {
    for (const subject of candidatesOf(pattern, text)) return { subject };
  }
  // Arms C, D, and E require an in-message question mark: a statement
  // about a post is a mention, never an ask.
  if (!text.includes("?")) return null;
  for (const pattern of [ASK_PATTERN_C, ASK_PATTERN_D, ASK_PATTERN_E]) {
    for (const subject of candidatesOf(pattern, text)) return { subject };
  }
  return null;
}

/**
 * The subject resolution outcome's turn notes (system composition,
 * turn-scoped, PORCH-309). The same honest-answer discipline the
 * reference notes carry, in the ask's own words: what the ask resolved
 * (the posts ride the message as images, described only from what they
 * show), what resolved with no media at all, what could not be read, and
 * the nothing-matched or capped states. Echo of the subject needle is
 * the member's own ask coming back to them — it never rides an audit row
 * (ac-2: the audit carries the query class and the resolved count).
 * @param {{
 *   subject: string,
 *   resolvedCount: number,
 *   noMediaCount: number,
 *   unreadCount: number,
 *   truncated: boolean,
 *   unwired: boolean,
 * }} outcome
 * @returns {string[]} the turn notes composed from the outcome
 */
export function subjectNotesOf({ subject, resolvedCount = 0, noMediaCount = 0, unreadCount = 0, truncated = false, unwired = false } = {}) {
  const notes = [];
  const name = typeof subject === "string" ? subject.trim() : "";
  if (unwired) {
    notes.push(
      "This hub cannot resolve who-asked subject questions into images yet, so no media can be shown to you; it also cannot search posts. The member's ask stays honest: say plainly you cannot look for and at those posts here, and invent nothing.",
    );
    return notes;
  }
  if (resolvedCount === 0) {
    if (noMediaCount === 0 && unreadCount === 0) {
      notes.push(
        `The member asked what ${name} posted, but no posts by anyone answering to that name resolved among the posts your member can see. Say plainly you found nothing; never invent posts, people, or media.`,
      );
    } else if (noMediaCount > 0) {
      const count = noMediaCount === 1 ? "one post" : `${noMediaCount} posts`;
      notes.push(
        `The member asked what ${name} posted: ${count} by that name resolved but ${noMediaCount === 1 ? "it carries" : "they carry"} no photos or videos — describe only ${noMediaCount === 1 ? "its" : "their"} words, and invent no media.`,
      );
    } else {
      notes.push(
        `The member asked what ${name} posted: posts by that name resolved but none of their media could be opened this turn. Say plainly nothing could be opened; describe nothing you did not actually see.`,
      );
    }
    return notes;
  }
  notes.push(
    `The member asked what ${name} posted: ${resolvedCount === 1 ? "one member-visible post" : `${resolvedCount} member-visible posts`} by that name resolved, with photos and video frames attached to this turn's message in the posts' newest-first order. Describe only what the images actually show; if you cannot tell what something is, say so plainly.`,
  );
  if (noMediaCount > 0) {
    notes.push(
      `Also ${noMediaCount === 1 ? "one post" : `${noMediaCount} posts`} by that name resolved but ${noMediaCount === 1 ? "it carries" : "they carry"} no photos or videos — describe only the words there, never invented media.`,
    );
  }
  if (unreadCount > 0) {
    notes.push(
      `${unreadCount === 1 ? "One post's" : `${unreadCount} posts'`} media could not be opened and was not shown to you; say plainly that part could not be read.`,
    );
  }
  if (truncated) {
    notes.push(
      "More posts by that name exist than one turn can carry, so only the first were read before the cap. Mention plainly that not everything was looked at if the answer depends on it; never fill the gap by invention.",
    );
  }
  return notes;
}
