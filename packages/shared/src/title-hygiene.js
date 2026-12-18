/**
 * The title-hygiene classifier of record (PORCH-I-012 TS 6, the Dec 15, 2026
 * title laws, amended): conversation and topic titles are content, never
 * machinery. Two exclusion classes of record, one deterministic screen:
 *
 *   1. Machinery vocabulary — setup-flow vocabulary, trigger and steer
 *      instruction text, and task/job machinery labels never title a
 *      conversation or topic ("PERSONALITY SETUP AND TESTING" is the live
 *      regression exemplar; the wake's envelope kind and machinery names
 *      ride the same class).
 *   2. The positional-ghost class — phrases describing the document's
 *      structure instead of its subject ("later in this conversation" is
 *      the live regression exemplar; "in this conversation" and its topic-
 *      and chat-worded siblings ride the same class).
 *
 * Consumers of record: the agent module's write seams (a generated title
 * matching the class is refused — the label of record stays null) and the
 * member surfaces' render seams (a stored title matching the class renders
 * the neutral placeholder instead; the store row stays byte-identical —
 * the screen is presentation, never data mutation).
 */

/** The machinery-vocabulary class of record (the write-side source exclusion). */
const MACHINERY_PATTERNS = Object.freeze([
	/\bpersonality\s+setup\b/i, // "PERSONALITY SETUP AND TESTING" — the live exemplar
	/\bsetup\s+(?:and|&|\/)\s+test(?:ing)?\b/i, // setup-and-testing flow labels
	/\btest(?:ing)?\s+(?:and|&|\/)\s+setup\b/i,
	/\btodo[\s_-]*review\b/i, // the heartbeat wake's envelope kind, rendered as words
	/\bheartbeat\b/i, // the wake's machinery name
	/\btrigger\s+envelope\b/i, // the trigger machinery's own vocabulary
	/\bsteer(?:ed|ing)?(?:\s+context)?\s+note\b/i, // the steering machinery's vocabulary
]);

/** The positional-ghost class of record (structure, never subject). */
const GHOST_PATTERNS = Object.freeze([
	/\bin\s+this\s+conversation\b/i, // "later in this conversation" — the live exemplar
	/\bin\s+this\s+chat\b/i,
	/\bin\s+this\s+topic\b/i,
	/\bin\s+this\s+thread\b/i,
	/\blater\s+on\s+in\b/i,
]);

/**
 * Whether a title candidate belongs to the machinery-vocabulary or
 * positional-ghost class — the title must never render or store as one.
 * Content-derived titles (any real subject, including the member's own
 * words) never match; a non-string or empty candidate is not machinery
 * (the caller's own emptiness rules apply).
 * @param {string | null | undefined} title
 * @returns {boolean}
 */
export function isMachineryTitle(title) {
	if (typeof title !== "string") return false;
	const candidate = title.trim();
	if (!candidate) return false;
	return MACHINERY_PATTERNS.some((pattern) => pattern.test(candidate)) || GHOST_PATTERNS.some((pattern) => pattern.test(candidate));
}

/**
 * Whether a title candidate belongs to the machinery-VOCABULARY class only
 * (the write-side source exclusion — setup-flow vocabulary, machinery
 * names), without the positional-ghost class. Consumers that classify
 * SESSION content (e.g. the migration's landed-history composition) use
 * the vocabulary class alone: a member's own phrase containing a ghost
 * pattern is still content, not machinery.
 * @param {string | null | undefined} title
 * @returns {boolean}
 */
export function isMachineryVocabulary(title) {
	if (typeof title !== "string") return false;
	const candidate = title.trim();
	if (!candidate) return false;
	return MACHINERY_PATTERNS.some((pattern) => pattern.test(candidate));
}

export default { isMachineryTitle, isMachineryVocabulary };
