// silence.js — PORCH-340 (pair 11, "effective emptiness is silence").
//
// The settle composition gate's emptiness definition of record. The
// byte-empty final has stored no row since PORCH-275 ("an empty final
// composition stores no assistant row"); the Glacier member report showed
// the residual classes riding right past that gate: whitespace-only and
// emoji-only compositions, and one-line placeholder / reassurance /
// apology / promise strings ("ready when you are 💕", "STOP pinging —
// promise!"), which are not empty in bytes but are empty in meaning.
//
// `isEffectivelyEmpty` extends the loop's no-row law to those classes.
// It is deliberately CONSERVATIVE — it may only fire near-certain fillers:
//   1. byte-empty / whitespace-only;
//   2. emoji- or punctuation-only after Unicode pictographs, variation
//      selectors, punctuation, quotes, and whitespace are stripped;
//   3. a single short line whose every token sits in the filler
//      vocabulary (greetings, bare acknowledgements, apology-only,
//      promise-only, placeholder / reassurance phrases, wake-status
//      self-narration) or reads as a personal name — a line carrying a
//      question mark is never filler (a genuine question is a qualifying
//      check-in class, never a silenced one), and neither URLs nor any
//      markdown structure (lists, tables, code) ever compose here.
//
// Multi-line compositions, any URL, and any structured content are never
// effectively empty. The classifier composes a boolean only; it never
// rewrites content.

/** The maximum length of a filler one-liner (beyond it there is content). */
const FILLER_LINE_MAX_CHARS = 200;

/**
 * The filler vocabulary of record (class 3). Lowercased, apostrophes
 * already stripped ("won't" → "wont", "let's" → "lets"). Deliberately
 * bounded: only near-certain filler words — the Glacier report's classes,
 * not general vocabulary. Words with independent content ("settled",
 * "back", "camera", questions) are excluded on purpose.
 */
const FILLER_TOKENS = new Set([
	// greetings
	"hi", "hello", "hey", "yo", "greetings", "greeting", "morning", "evening", "afternoon",
	// bare acknowledgements
	"ok", "okay", "okie", "thanks", "thank", "thx", "welcome", "anytime", "sure", "got",
	// apology-only
	"apologize", "apologized", "apologizing", "apologies", "apology", "apologise", "apologised", "sorry",
	// the apology-adjacent closing family
	"close", "closes", "closed", "closing",
	// promise / anti-spam promise class
	"promise", "promised", "promises", "promising", "stop", "stopped", "stopping", "spam",
	"spamming", "spammed", "ping", "pings", "pinging", "pinged", "nagging", "nagged", "nag",
	"wont", "never", "again", "more", "less", "quietly",
	// placeholder / reassurance / standing-by phrases
	"ready", "whenever", "let", "lets", "know", "just", "checking", "standing", "by", "here",
	"need", "needs", "anything", "want", "available", "around", "call", "ring",
	"chat", "talk", "reach", "out", "shout", "holler", "waiting", "stand", "at", "your",
	"service", "disposal",
	// heartbeat self-review status narration
	"quiet", "watch", "watching", "watchlist", "own", "check", "checking-in", "checkin",
	"all", "set", "backbone", "todo", "todos", "goal", "goals", "posture", "status",
	"review", "reviewing", "reviews", "reviewed", "looking", "looked", "empty", "nothing",
	"clear", "all-clear", "clears", "complete", "completed", "idle", "unchanged", "same",
	"still", "fine", "good", "great", "well", "nice", "cool", "alright", "alrighty",
	"report", "reports", "reported", "reporting", "list", "open", "opened",
	// member-name-like tokens are allowed through the class separately,
	// never here — a lowercase unknown token means content.
	// some/them/one/etc. and possessive-stripped forms ("everything's" →
	// "everythings") ride the same filler class.
	"everything", "everythings", "everybody", "everybodys", "everyone", "everyones",
	"thats", "isnt", "wasnt", "dont", "doesnt", "going", "going-to", "gonna",
	// function words
	"i", "im", "ill", "ive", "id", "me", "my", "mine", "you", "youre", "your", "yours",
	"the", "a", "an", "to", "for", "of", "and", "or", "is", "am", "are", "was", "were",
	"be", "been", "being", "it", "its", "this", "that", "these", "those", "there", "as",
	"always", "so", "but", "with", "from", "in", "on", "at", "up", "out", "do", "does",
	"did", "done", "doing", "have", "has", "had", "will", "would", "can", "could",
	"should", "shall", "may", "might", "must", "now", "then", "today", "tomorrow",
	"yesterday", "if", "when", "while", "till", "until", "because", "since", "about",
	"over", "just", "only", "very", "really", "much", "lot", "lots", "bit", "little",
	"right", "away", "off", "yet", "already", "keep", "keeps", "keeping", "remains",
	"remain", "stay", "stays", "staying", "not", "no", "yes", "yeah", "yep", "nah",
	"nope", "either", "any", "some", "everything", "something", "anything", "nothing",
	"one", "two", "new", "old", "next", "last", "first", "send", "sending", "sent",
	"message", "messages", "messaging", "text", "texts", "reply", "replies", "responding",
]);

/** Punctuation, quotes, symbols, and whitespace (stripped in class 2). */
const PUNCT_CLASS = /[\p{P}\p{S}\p{Z}\s]/gu;
/** Unicode pictographs (emoji), ZWJ sequences, and variation selectors. */
const ICON_CLASS = /[\p{Extended_Pictographic}\p{M}\p{Cf}]/gu;

/**
 * Is this settled composition effectively empty under the classes of
 * record? Deterministic, conservative, content-never-rewritten.
 * @param {string | null | undefined} text the composed output text
 * @returns {boolean}
 */
export function isEffectivelyEmpty(text) {
	if (typeof text !== "string") return true;
	// Class 1: byte-empty / whitespace-only.
	if (text.trim().length === 0) return true;
	const stripped = text.replace(PUNCT_CLASS, "").replace(ICON_CLASS, "");
	// Class 2: emoji- or punctuation-only (nothing but icons and marks).
	if (stripped.trim().length === 0) return true;
	// Class 3 never applies beyond one line, and never with structure.
	if (/[\n\r]/.test(text)) return false;
	const line = text.trim();
	if (line.length > FILLER_LINE_MAX_CHARS) return false;
	// URLs, markdown structure, and questions carry content classes of
	// their own (and a question is a qualifying check-in, never filler).
	if (/https?:\/\/|www\./i.test(line)) return false;
	if (/(^|\n)\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|\|)/.test(line)) return false;
	if (line.includes("`") || line.includes("|")) return false;
	if (line.includes("?")) return false;
	return fillerLine(line);
}

/**
 * Class 3: one short line whose every token is filler vocabulary, except
 * a personal-name-shaped token ("All set, Bridget!") — a name reads only
 * where a name reads (never opening the line, never opening a sentence:
 * "Bridget set it up." carries content and stays out).
 * @returns {boolean}
 */
function fillerLine(line) {
	const shaped = /^[A-Z][a-z']+$/u;
	const raw = line.match(/[\p{L}\p{N}'\u2018\u2019]+/gu);
	if (!raw || raw.length === 0) return false;
	const positions = new Map();
	for (const match of line.matchAll(/[\p{L}\p{N}'\u2018\u2019]+/gu)) {
		positions.set(String(match[0]), match.index);
	}
	const nameLike = (token) => {
		if (!shaped.test(token)) return false;
		const at = positions.get(token) ?? -1;
		if (at <= 0) return false;
		// Trim back through the spaces; if the character before the token
		// ends a sentence, the token opens a sentence — not a name.
		let before = at - 1;
		while (before >= 0 && /\s/u.test(line[before])) before -= 1;
		if (before < 0) return false;
		return !/[.!?…]/u.test(line[before]);
	};
	for (const token of raw) {
		const word = token.toLowerCase().replace(/['\u2018\u2019\u0060]/gu, "");
		if (FILLER_TOKENS.has(word)) continue;
		if (nameLike(token)) continue;
		return false;
	}
	return true;
}

export default isEffectivelyEmpty;
