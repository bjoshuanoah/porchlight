// drift.js — the four-way drift verdict pipeline (PORCH-183, ported from
// the open-sourced driftless agent reference engine — driftDetector.js /
// verdictParser.js / silentFork.js / checkpointAudit.js / exitAudit.js).
//
// The pipeline of record replaces the port's single-shot STAY-or-DRIFT
// prompt entirely:
//
//   - Windowed batch evaluation: every DRIFT_BATCH_SIZE (5) user turns
//     within the active topic, one LLM call judges the trailing
//     DRIFT_EVAL_WINDOW (20) turn pairs (user + agent) against the topic's
//     title, with prior topics' titles/summaries and the last recorded
//     verdict riding the prompt. Cadence ≠ window: the cadence stays 5
//     user turns; the window is the evidence.
//   - Four-way verdict family: fork | tangent | continue |
//     regenerate_label — a digression anchored in the topic is a tangent,
//     never a fork; a stale label is a regenerate_label, never a fork.
//   - Bounded retries with the DISTINCT failure verdict
//     (evaluation_failed): a failed/unparseable evaluation is never a
//     fabricated continue, never a fabricated fork.
//   - Silent fork: boundary scan-back over the prior topic's trailing
//     DRIFT_SCAN_BACK_CAP (10) rows relocates the bleed-over rows into
//     the new topic (no-empty guards + turn-pair snapping), the prior
//     topic's title/summary regenerate from its remaining rows, the new
//     topic's title generates from the first exchange of the new subject
//     (never a null/placeholder title), and the new topic carries the
//     prior topic's summary for continuity.
//   - Checkpoint audits: whole-topic audits at message-count milestones
//     (20 first, then every 50) on top of the windowed loop.
//   - Forced-fork ceiling: a HARD invariant — a topic above
//     DRIFT_FORCE_FORK_CEILING (100) partitions through the fork's own
//     array-move with zero LLM in the move, whatever the outcome.
//   - Exit-audit state machine: the durable exitAuditState
//     "none" → "pending" → "done" on the topic record serializes exit
//     triggers; the next turn's evaluation consumes a pending claim (the
//     resume backstop) and every fresh message re-arms a settled topic.
//
// All machinery is pure or store-agnostic: the engine (engine.js) owns
// the stores and orchestrates; this module only talks to the runtime's
// inference seam and returns verdicts/prompts/boundaries.

/** Number of user turns that trigger a batch drift evaluation. */
export const DRIFT_BATCH_SIZE = 5;

/** Number of trailing turn pairs the periodic evaluation judges against (the window is evidence, not cadence). */
export const DRIFT_EVAL_WINDOW = 20;

/** Bounded retry bound for the drift evaluation call before terminal handling. */
export const DRIFT_EVAL_MAX_ATTEMPTS = 3;

/** Rows used by the silent-fork boundary scan and the new topic's title derivation. */
export const DRIFT_RECENT_MESSAGES = 5;

/** Maximum trailing rows scanned backward to find the drift boundary (and relocation cap). */
export const DRIFT_SCAN_BACK_CAP = 10;

/** The forced-fork ceiling: a topic above this entry count partitions regardless of the verdict. */
export const DRIFT_FORCE_FORK_CEILING = 100;

/** First whole-topic checkpoint milestone (persisted topic entries). */
export const CHECKPOINT_FIRST_MESSAGES = 20;

/** Recurring whole-topic checkpoint interval after the first milestone. */
export const CHECKPOINT_INTERVAL_MESSAGES = 50;

/** Below the exit floor a topic never exits into an audit (the shipped 5-turn floor). */
export const MIN_MEMORY_TURNS = 5;

/** The four verdicts of record. */
export const DRIFT_VERDICTS = Object.freeze(["fork", "tangent", "continue", "regenerate_label"]);

/** The distinct failure verdict — never a fabricated `continue` after exhausted retries. */
export const DRIFT_EVAL_FAILURE_VERDICT = "evaluation_failed";

const SYSTEM_PROMPT = [
	"You are a conversation topic drift detector.",
	"Given a topic label and the most recent messages, return ONE verdict.",
	"",
	"Respond with ONLY a JSON object:",
	'  {"verdict": "fork"} — the conversation has moved to a clearly new',
	"    durable subject that should become its own topic.",
	'  {"verdict": "tangent"} — the conversation took a digression, but it',
	"    remains anchored in (or has returned to) the labeled subject; it",
	"    should stay in this topic.",
	'  {"verdict": "continue"} — the conversation is still on the original',
	"    subject.",
	'  {"verdict": "regenerate_label"} — the subject has not changed, but the',
	"    label no longer describes the current content; the label is stale",
	"    and should be regenerated without forking.",
	"",
	'A verdict of "fork" ONLY when the conversation has moved to a clearly',
	"different durable subject. The following are NOT a fork:",
	"  - Meandering within one broad subject (e.g., discussing different",
	'    baseball players, stats, or games is still "baseball" — tangent,',
	"    not fork).",
	"  - Follow-up questions, examples, or going deeper on the same subject.",
	"  - Tangents that remain within or return to the original subject.",
	"",
	'When the topic label is missing, vague, or "(untitled topic)", do NOT',
	'fork unless the subject change is unambiguous and clearly substantive —',
	'an untitled topic provides no anchor to compare against, so prefer',
	'"continue" or "regenerate_label" when in doubt.',
	"",
	"One signal OVERRIDES this conservatism: when the USER explicitly declares",
	"that the subject has changed — e.g., states the topic has drifted, asks why",
	"the topic is still live, or says the conversation has moved on to something",
	'else — that IS drift. Return {"verdict": "fork"} even when every message',
	"stays within the same broad project: an explicit user declaration of a",
	"subject change must never be answered with a non-fork verdict.",
	"",
	"Do not include any text outside the JSON object.",
].join("\n");

const BOUNDARY_PROMPT = [
	"You are a conversation topic boundary detector.",
	"Given a list of recent messages (oldest first) and the title of the new",
	"topic the conversation drifted to, identify how many messages from the",
	"START of the list still belong to the ORIGINAL topic. Messages after that",
	"point belong to the NEW topic.",
	"",
	"boundary = the count of leading messages that belong to the original topic.",
	"  0 = every message is the new topic (clean topic switch).",
	"N = no message is the new topic (no drift within this window).",
	"",
	'Respond with ONLY a JSON object: {"boundary": <integer>}',
	"Do not include any text outside the JSON object.",
].join("\n");

const TITLE_LAW = [
	"You are a conversation topic titler.",
	"Given the most recent messages from a conversation that has shifted to a",
	"new subject, produce a concise topic title (3 to 6 words) that names the",
	"new subject. Never a question and never a verbatim user message. Respond",
	"with ONLY the title — no quotes, no trailing punctuation, no extra text.",
].join("\n");

const CHECKPOINT_LAW = [
	"You are a whole-topic conversation auditor.",
	"You are given a topic label and the topic arc — the complete message",
	"history of the topic (possibly truncated in the middle). Judge the arc",
	"as a whole against the label, not just the most recent messages.",
	"",
	'Respond with ONLY a JSON object with one field "outcome":',
	'  {"outcome": "fork"} — the conversation has moved to a clearly new',
	"    durable subject that should become its own topic.",
	'  {"outcome": "tangent"} — the conversation took a digression that',
	"    remains anchored in (or returned to) the labeled subject; it",
	"    should stay in this topic.",
	'  {"outcome": "continue"} — the arc is still about the labeled subject.',
	'  {"outcome": "regenerate_label"} — the arc is one coherent topic but',
	"    the current label no longer describes it; the label is stale and",
	"    should be regenerated without forking.",
	"",
	"A subject change counts as a fork ONLY when the conversation has moved",
	"to a clearly different subject. The following are NOT a fork:",
	"  - Meandering within one broad subject (e.g., discussing different",
	'    baseball players, stats, or games is still "baseball").',
	"  - Follow-up questions, examples, or going deeper on the subject.",
	"  - Tangents that remain within or return to the original subject.",
	"",
	'When in doubt, prefer "continue". Do not include any text outside the',
	"JSON object.",
].join("\n");

/**
 * Parse an LLM drift verdict response into a four-way verdict.
 * Accepts (JSON first, then a keyword scan): {"verdict": "..."} and
 * {"outcome": "..."} (checkpoint shape). Unknown verdict strings degrade
 * to continue-with-error; they never fabricate a fork.
 * @returns {{ verdict: string, evaluated: boolean, error?: string }}
 */
export function parseDriftVerdict(content) {
	if (!content || typeof content !== "string") {
		return { verdict: "continue", evaluated: false, error: "unparseable" };
	}
	const jsonMatch = content.match(/\{[\s\S]*?\}/);
	if (jsonMatch) {
		try {
			const parsed = JSON.parse(jsonMatch[0]);
			const raw =
				(typeof parsed.verdict === "string" && parsed.verdict) ||
				(typeof parsed.outcome === "string" && parsed.outcome) ||
				null;
			if (raw) {
				const verdict = raw.trim().toLowerCase();
				if (DRIFT_VERDICTS.includes(verdict)) return { verdict, evaluated: true };
				return { verdict: "continue", evaluated: false, error: `unknown-verdict:${verdict}` };
			}
		} catch {
			// Fall through to the keyword scan.
		}
	}
	const lower = content.toLowerCase();
	for (const verdict of DRIFT_VERDICTS) {
		if (lower.includes(`"verdict": "${verdict}"`) || lower.includes(`"outcome": "${verdict}"`) || lower.includes(`verdict: ${verdict}`) || lower.includes(`outcome: ${verdict}`)) {
			return { verdict, evaluated: true };
		}
	}
	return { verdict: "continue", evaluated: false, error: "unparseable" };
}

/**
 * Assemble the drift evaluation batch from a topic's stream rows: group
 * them into turn pairs (a member message + the agent response that
 * follows it; tool rows and curation rows are not turn content) and keep
 * the most recent DRIFT_EVAL_WINDOW pairs (oldest → newest). The most
 * recent pair is marked incomplete when it carries a member message with
 * no agent response yet.
 * @returns {Array<{user: string, assistant: (string|null), incomplete: boolean}>}
 */
export function assembleDriftBatch({ rows }) {
	const turns = [];
	let current = null;
	for (const row of rows ?? []) {
		if (!row || typeof row.text !== "string") continue;
		if (row.role === "user") {
			if (current) turns.push(current);
			current = { user: row.text, assistant: null, incomplete: true };
		} else if (row.role === "agent" && current && current.assistant === null) {
			current.assistant = row.text;
			current.incomplete = false;
		}
	}
	if (current) turns.push(current);
	return turns.slice(-DRIFT_EVAL_WINDOW);
}

/**
 * Build the user-message portion of the drift evaluation prompt: the
 * trailing turn pairs, the current topic's title (the comparison anchor),
 * the prior topics' titles/summaries, and the last recorded verdict (a
 * known digression is not re-litigated).
 * @returns {string}
 */
export function buildDriftPrompt({ turns, topicTitle, priorTopics, lastVerdict }) {
	const title = topicTitle || "(untitled topic)";
	const sections = [`Current topic: ${title}`];
	if (lastVerdict) {
		sections.push(
			`Previous evaluation verdict (same topic): ${lastVerdict}` +
				(lastVerdict === "tangent" ? " — this digression was already judged anchored in the topic; do not re-litigate it." : ""),
		);
	}
	const priors = (priorTopics ?? []).filter((t) => t && (t.title || t.summary));
	if (priors.length > 0) {
		const lines = priors.map((t, i) => {
			const label = t.title || "(untitled topic)";
			return t.summary ? `${i + 1}. ${label} — ${t.summary}` : `${i + 1}. ${label}`;
		});
		sections.push(`Previous topics:\n${lines.join("\n")}`);
	}
	const turnLines = (turns ?? []).map((t, i) => {
		const n = i + 1;
		if (t.incomplete) return `Turn ${n} (incomplete — no agent response yet):\nmember: ${t.user}`;
		return `Turn ${n}:\nmember: ${t.user}\nagent: ${t.assistant}`;
	});
	sections.push(`Recent turns:\n${turnLines.join("\n")}`);
	return sections.join("\n\n");
}

/**
 * Run one drift evaluation through the runtime's inference seam, with a
 * bounded retry before terminal handling. Every attempt's resolution
 * (prompt size, response shape, parse outcome) rides the return so the
 * engine's trail carries what each attempt actually built and received.
 * Best effort: failures never throw.
 * @returns {Promise<{ verdict: string, evaluated: boolean, error?: string,
 *   detail?: string, attempts?: number, attemptResolutions?: object[] }>}
 */
export async function evaluateDrift({ inference, memberId, rows, topicTitle, priorTopics, lastVerdict }) {
	if (!inference || typeof inference.complete !== "function") {
		return { verdict: "continue", evaluated: false, error: "no-inference" };
	}
	const turns = assembleDriftBatch({ rows });
	if (turns.length === 0) {
		return { verdict: "continue", evaluated: false, error: "no-turns" };
	}
	const userPrompt = truncate(buildDriftPrompt({ turns, topicTitle, priorTopics, lastVerdict }));
	const messages = [
		{ role: "system", content: SYSTEM_PROMPT },
		{ role: "user", content: userPrompt },
	];
	const attemptResolutions = [];
	let lastError = "unparseable";
	let lastDetail;
	for (let attempt = 1; attempt <= DRIFT_EVAL_MAX_ATTEMPTS; attempt++) {
		const resolution = { attempt, promptChars: userPrompt.length, contentChars: null, finishReason: null, error: null, verdict: null };
		try {
			const response = await inference.complete({ memberId, messages });
			resolution.contentChars = typeof response?.text === "string" ? response.text.length : 0;
			resolution.finishReason = response?.finishReason ?? null;
			const parsed = parseDriftVerdict(response?.text);
			if (parsed.evaluated) {
				resolution.verdict = parsed.verdict;
				attemptResolutions.push(resolution);
				return { verdict: parsed.verdict, evaluated: true, attemptResolutions };
			}
			lastError = parsed.error || "unparseable";
			resolution.error = lastError;
		} catch (failure) {
			lastError = "inference-failure";
			lastDetail = failure?.message;
			resolution.error = lastError;
		}
		attemptResolutions.push(resolution);
	}
	return {
		verdict: DRIFT_EVAL_FAILURE_VERDICT,
		evaluated: false,
		error: lastError,
		detail: lastDetail,
		attempts: DRIFT_EVAL_MAX_ATTEMPTS,
		attemptResolutions,
	};
}

/**
 * Parse the boundary-scan response into a clamped { boundary } integer.
 * Degrades to the caller's deterministic fallback when parsing fails.
 */
export function parseBoundaryResponse(content, windowSize, fallback = 0) {
	const clamp = (n) => Math.max(0, Math.min(windowSize, Math.trunc(Number(n) || 0)));
	if (windowSize <= 0) return { boundary: 0 };
	if (!content || typeof content !== "string") return { boundary: clamp(fallback) };
	const jsonMatch = content.match(/\{[\s\S]*?\}/);
	if (jsonMatch) {
		try {
			const parsed = JSON.parse(jsonMatch[0]);
			if (Number.isFinite(parsed.boundary)) return { boundary: clamp(parsed.boundary) };
			if (Number.isFinite(parsed.splitIndex)) return { boundary: clamp(parsed.splitIndex) };
		} catch {
			// Fall through to the bare-integer scan.
		}
	}
	const trimmed = content.trim();
	if (/^\d+$/.test(trimmed)) return { boundary: clamp(trimmed) };
	return { boundary: clamp(fallback) };
}

/**
 * One boundary-scan call over the scan-back window (the semantic boundary
 * where the new topic started; the count of leading window rows that stay
 * in the prior topic). Best effort: no client or a failed call resolves to
 * the deterministic fallback (the last DRIFT_RECENT_MESSAGES are the
 * bleed-over candidates the drift verdict flagged).
 * @returns {Promise<{ boundary: number }>}
 */
export async function detectBoundary({ inference, memberId, rows, topicLabel }) {
	const window = (rows ?? []).slice(-DRIFT_SCAN_BACK_CAP).map((r) => ({ role: r.role === "agent" ? "assistant" : String(r?.role ?? ""), content: String(r?.text ?? "") }));
	const windowSize = window.length;
	if (windowSize === 0) return { boundary: 0 };
	const fallback = Math.max(0, windowSize - DRIFT_RECENT_MESSAGES);
	if (!inference || typeof inference.complete !== "function") {
		return { boundary: fallback };
	}
	try {
		const numbered = window.map((m, i) => `${i + 1}. ${m.role}: ${m.content}`).join("\n");
		const response = await inference.complete({
			memberId,
			messages: [
				{ role: "system", content: BOUNDARY_PROMPT },
				{ role: "user", content: `The conversation drifted to a new topic: ${topicLabel || "(untitled topic)"}\n\nRecent messages (oldest first):\n${numbered}\n\nHow many of these messages (counted from the start) still belong to the ORIGINAL topic? The remaining messages belong to the new topic.` },
			],
		});
		return parseBoundaryResponse(response?.text, windowSize, fallback);
	} catch {
		return { boundary: fallback };
	}
}

/**
 * Compute the relocation slice after the no-empty-topic guards: the new
 * topic always receives at least one row; the prior topic keeps at least
 * one row when more than one exists to split. Pure.
 */
export function computeRelocation({ totalMessages, windowStart, boundary }) {
	const windowSize = totalMessages - windowStart;
	let b = Number.isFinite(boundary) ? Math.trunc(boundary) : windowSize;
	if (b > windowSize - 1) b = windowSize - 1;
	if (b < 0) b = 0;
	if (windowStart + b === 0 && windowSize > 1) b = 1;
	return { relocateFromIdx: windowStart + b, moveCount: Math.max(0, windowSize - b) };
}

/**
 * Snap a computed relocation boundary so it never splits a member→agent
 * turn pair: the prior topic's kept tail must end with an agent row (a
 * completed turn), never with a member message whose reply is about to
 * relocate. Prefer walking the boundary back so the pair relocates
 * together; in the degenerate corner (boundary 1 splitting the first pair
 * of a longer list) push forward instead. Pure.
 * @returns {number}
 */
export function snapRelocationToTurnBoundary(rows, idx) {
	let i = Number.isFinite(idx) ? Math.max(0, Math.trunc(idx)) : 0;
	while (i > 1 && rows[i - 1]?.role === "user" && rows[i]?.role === "agent") {
		i -= 1;
	}
	if (i === 1 && (rows?.length ?? 0) > 2 && rows[0]?.role === "user" && rows[1]?.role === "agent") {
		i = 2;
		while (i < rows.length - 1 && rows[i]?.role === "agent") i += 1;
	}
	return i;
}

/** The zero-LLM split of the forced-fork backstop: the last DRIFT_RECENT_MESSAGES relocate, snapped to a turn boundary. */
export function computeForcedForkBoundary(rows) {
	const total = (rows ?? []).length;
	const windowStart = Math.max(0, total - DRIFT_SCAN_BACK_CAP);
	const window = (rows ?? []).slice(windowStart).map((r) => ({ role: r.role }));
	const boundary = Math.max(0, window.length - DRIFT_RECENT_MESSAGES);
	const { relocateFromIdx } = computeRelocation({ totalMessages: total, windowStart, boundary });
	const snapped = snapRelocationToTurnBoundary(rows, relocateFromIdx);
	return { relocateFromIdx: snapped, moveCount: Math.max(0, total - snapped) };
}

/**
 * Generate the new topic's title from the first exchange of the new
 * subject (the rows that triggered the fork). Fallback of record: the
 * most recent member message truncated — a real, non-null label, never a
 * placeholder, never a question. Best effort; never throws.
 * @returns {Promise<string>}
 */
export async function generateForkTitle({ inference, memberId, rows }) {
	const recent = (rows ?? []).filter((r) => r && typeof r.text === "string" && r.text.trim()).slice(-DRIFT_RECENT_MESSAGES);
	const fallback = deriveFallbackTitle(recent);
	if (recent.length === 0 || !inference || typeof inference.complete !== "function") {
		return fallback;
	}
	try {
		const response = await inference.complete({
			memberId,
			messages: [
				{ role: "system", content: TITLE_LAW },
				{ role: "user", content: recent.map((r) => `${r.role === "agent" ? "agent" : r.role}: ${r.text}`).join("\n") },
			],
		});
		const title = String(response?.text ?? "")
			.trim()
			.replace(/^["'`]+|["'`]+$/g, "")
			.replace(/[.\s]+$/, "")
			.trim();
		return title || fallback;
	} catch {
		return fallback;
	}
}

/** The deterministic fallback title: the most recent member message, truncated. */
export function deriveFallbackTitle(rows) {
	const lastUser = [...(rows ?? [])].reverse().find((r) => r?.role === "user" && typeof r.text === "string" && r.text.trim());
	if (!lastUser) return "New topic";
	const text = String(lastUser.text).trim().replace(/\s+/g, " ");
	return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

/** Next checkpoint milestone: 20 first, then every 50. */
export function nextCheckpointMilestone(auditedCount) {
	const audited = Number.isFinite(auditedCount) ? auditedCount : 0;
	if (audited < CHECKPOINT_FIRST_MESSAGES) return CHECKPOINT_FIRST_MESSAGES;
	return Math.floor(audited / CHECKPOINT_INTERVAL_MESSAGES) * CHECKPOINT_INTERVAL_MESSAGES + CHECKPOINT_INTERVAL_MESSAGES;
}

/** Whether a whole-topic checkpoint audit is due (persisted counts only). */
export function isCheckpointDue({ entryCount, checkpointAuditedAt }) {
	const count = Number.isFinite(entryCount) ? entryCount : 0;
	return count >= nextCheckpointMilestone(checkpointAuditedAt);
}

/** Build the checkpoint audit prompt: the topic arc (head+tail truncated) against the label. */
export function buildCheckpointPrompt({ topicTitle, transcript }) {
	return [
		`Current topic label: ${topicTitle || "(untitled topic)"}`,
		"",
		"Topic arc (complete message history, possibly truncated in the middle):",
		transcript,
		"",
		"Audit the topic arc as a whole against the label and return the outcome.",
	].join("\n");
}

/**
 * Run one whole-topic checkpoint audit (best effort; the outcome degrades
 * to `continue` on any failure so a broken provider never turns the
 * checkpoint into a per-message call).
 * @returns {Promise<{ outcome: string, evaluated: boolean }>}
 */
export async function runCheckpointAudit({ inference, memberId, topicTitle, rows }) {
	if (!inference || typeof inference.complete !== "function") {
		return { outcome: "continue", evaluated: false };
	}
	const transcript = truncate(
		(rows ?? [])
			.filter((r) => r && typeof r.text === "string" && r.text.trim())
			.map((r) => `${r.role === "agent" ? "agent" : r.role}: ${r.text}`)
			.join("\n"),
	);
	try {
		const response = await inference.complete({
			memberId,
			messages: [
				{ role: "system", content: CHECKPOINT_LAW },
				{ role: "user", content: buildCheckpointPrompt({ topicTitle, transcript }) },
			],
		});
		const parsed = parseDriftVerdict(response?.text);
		return { outcome: parsed.evaluated ? parsed.verdict : "continue", evaluated: parsed.evaluated };
	} catch {
		return { outcome: "continue", evaluated: false };
	}
}

/** Head+tail truncation (40/60) with a marker — the lightweight-call discipline. */
export function truncate(convo, cap = 12_000) {
	if (typeof convo !== "string" || convo.length <= cap) return convo;
	const headSize = Math.floor(cap * 0.4);
	const head = convo.slice(0, headSize);
	const tail = convo.slice(convo.length - (cap - headSize));
	return `${head}\n[… truncated …]\n${tail}`;
}
