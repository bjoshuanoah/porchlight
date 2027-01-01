// engine.js — the driftless memory architecture (PORCH-178; the drift
// pipeline of record is PORCH-183's four-way engine).
//
// Three mechanisms of record, built on the runtime's own stores — no
// parallel memory store anywhere:
//
//   1. JIT topic summarization — debounced, idempotent, with the 5-entry
//      floor. Triggers of record: a drift fork, a manual new topic, the
//      always-on per-turn drift cycle's refresh, and session exit.
//      Summarization regenerates the topic's title, summary, and (via
//      the curation law) its memory flag from the topic's history — the
//      refreshed entry reflects the conversation's final state, never a
//      stale snapshot from the topic's first turns — and never overrides
//      a member-set flag (the manual-set guards).
//
//   2. Remembered topics riding the standing context — promoted topics
//      (keepInMemory true, deprecated false) ride [Memory] as
//      title + summary + topicId across every session every turn;
//      deprecated topics ride title-only flagged [DEPRECATED] with no
//      summary; demoted topics ride nothing. Full history never rides: the
//      store keeps every word and the retrieval tools pull it on demand.
//
//   3. Bounded active-window context assembly — the active window carries
//      in full as the trailing window (FIFO truncation with topicId kept
//      for lookup), prior topics of the session ride as summaries, and the
//      carry-forward result is cached per the runtime's identity scope
//      (agentId:userId:orgId) until a curation change invalidates it.
//
// PORCH-183 — the drift pipeline of record (drift.js, ported from the
// reference engine): windowed batch evaluation every DRIFT_BATCH_SIZE
// user turns over the trailing DRIFT_EVAL_WINDOW turn pairs, the four-way
// verdict family (fork | tangent | continue | regenerate_label), the
// silent fork with boundary scan-back relocating bleed-over rows, prior-
// topic regeneration + continuity carry, checkpoint audits at message
// milestones, the forced-fork ceiling, and the exit-audit state machine.
// The single-shot STAY-or-DRIFT prompt this file used to carry is retired.
//
// The memory tool family (get_topic_messages, search_session_messages,
// get_session_messages, search_conversations, manage_topic_memory, notes,
// important_info) executes HERE, against the agent's own stream — never
// through the runtime's registry, the delegation checks, or any audit
// machinery: the agent's memory is its own operations.

import { randomUUID } from "node:crypto";

// PORCH-300: the topic-name charset gate — key composition normalizes
// through the ensured record's name of record.
import { ensureSafeTopicName } from "./topics.js";

// PORCH-172: the standing conversation id of record — entries without a
// stored session tag read under it (the cross-conversation search folds
// them in).
import { SESSION_DEFAULT } from "./memory.js";

import {
	DRIFT_BATCH_SIZE,
	DRIFT_FORCE_FORK_CEILING,
	DRIFT_RECENT_MESSAGES,
	DRIFT_SCAN_BACK_CAP,
	MIN_MEMORY_TURNS,
	DRIFT_EVAL_FAILURE_VERDICT,
	evaluateDrift,
	detectBoundary,
	runCheckpointAudit,
	isCheckpointDue,
	computeRelocation,
	snapRelocationToTurnBoundary,
	computeForcedForkBoundary,
	generateForkTitle,
	deriveFallbackTitle,
} from "./drift.js";

/** The memory tool names of record — re-exported from memory-tools.js. */
export { MEMORY_TOOL_NAMES } from "./memory-tools.js";

/** Engine configuration of record — every timing overridable for tests. */
export const ENGINE_DEFAULTS = Object.freeze({
	/** Entries riding in full as the bounded trailing window (FIFO). */
	windowSize: 60,
	/** The 5-turn floor: summarization never fires below this many topic entries. */
	floor: 5,
	/** The windowed drift evaluation's cadence: one evaluation per DRIFT_BATCH_SIZE user turns within the topic (PORCH-183: window ≠ cadence). */
	driftBatchSize: DRIFT_BATCH_SIZE,
	/** Wall-clock debounce window coalescing summarization jobs (ms). */
	summarizeDebounceMs: 5_000,
	/** The summary bound of record (PORCH-271): every topic summary — at generation and wherever it composes into standing context — clamps to this many characters. */
	summaryCarryMaxChars: 400,
	/** The bounded-prefix budget of record (PORCH-272, the MC-I-064 law): the remembered set's carried rows compose within this many characters, filling from the newest topics first (copy only); the older topics' summaries truncate FIFO from the prefix and ride by id for lookup. Assembly-side only — the store's records never change to fit. */
	carryBudgetChars: 20_000,
	/** The notes ride budget of record (PORCH-279, the image-memory law): the active topic's working notes — text only, pixel bytes never — compose into standing context within this many characters, filling from the newest notes first (copy only); the older notes stay retrievable through the notes tool's read. Assembly-side only — the store's records never change to fit. */
	notesRideBudgetChars: 4_000,
	/** The identity scope's org segment when the hub injects none. */
	orgId: "porchlight",
	/** The always-on drift cycle — the per-settled-turn check. */
	driftEnabled: true,
	/** The forced-fork ceiling: a topic above this entry count partitions whatever the verdict (the reference's HARD invariant). */
	driftForceForkCeiling: DRIFT_FORCE_FORK_CEILING,
	/** The exit floor: below this many user turns a topic never enters an exit audit. */
	minMemoryTurns: MIN_MEMORY_TURNS,
});

/** The loop's summarizer law of record, exported verbatim (PORCH-285): migration's windowed summarization pass asks the member's assigned profile the SAME three-line judgment the loop asks a live topic — the same law text, the same parse, never a second prompt of record. */
export const SUMMARIZER_LAW =
	"You write a topic's title and running summary for a family agent's memory, and you decide what belongs in that memory. " +
	"Reply with exactly three labeled lines and nothing else. " +
	"TITLE: a plain-language title of three to six everyday words. " +
	"SUMMARY: two to four short plain-language sentences — what the topic is about, where it stands now, and what is still open — never a running narration of the exchanges, never tool-by-tool detail, never transcript text or stray artifacts. " +
	"KEEP: yes or no — the keep-in-memory analysis. Answer yes only when this topic carries durable material worth carrying into every later conversation (standing preferences, household facts, ongoing plans, commitments, open decisions); " +
	"answer no for one-off or transient exchanges (a question that was answered and done, chit-chat, a single errand with nothing still open).";

/**
 * The store law at the notes seam (PORCH-279, the image-memory law): a
 * note records text, never pixel bytes — zero base64 pixel payloads ride
 * any note record, any store record, or any summary (the store law
 * extends to the notes path). A write whose text carries a long
 * contiguous base64 run refuses plainly and stores nothing; the model
 * rewrites what it saw in words.
 * @param {unknown} text the note text (set and update writes)
 * @returns {void}
 */
export function assertNoteTextFreeOfPixels(text) {
	if (typeof text === "string" && /[A-Za-z0-9+/]{512}/.test(text)) {
		throw new TypeError(
			"notes: a note records text, never pixel bytes — that text carries a base64 payload (an image's bytes). Write what the image shows in words instead: its file name or path and what it shows.",
		);
	}
}

/**
 * The summary bound of record (PORCH-271): a topic summary clamps to the
 * configured bound — truncated at a word boundary with the marker, never
 * cut mid-word. Copies only: the compose-side clamps never rewrite the
 * store's record; the generation-side clamp keeps the stored summary of
 * record itself terse.
 * @param {unknown} text the summary text
 * @param {number} maxChars the configured bound
 * @returns {string} the clamped summary
 */
export function clampSummary(text, maxChars) {
	if (typeof text !== "string") return "";
	if (text.length <= maxChars) return text;
	const cut = text.slice(0, maxChars);
	const lastSpace = cut.lastIndexOf(" ");
	const head = lastSpace > Math.floor(cut.length * 0.6) ? cut.slice(0, lastSpace) : cut;
	return `${head.trimEnd()}…`;
}

/**
 * The three-line summary verdict's parser of record (PORCH-285): exports
 * the loop's own TITLE/SUMMARY/KEEP parse so the migration pass reads the
 * verdict EXACTLY as the loop reads a live topic's — one parse of record,
 * never a divergent second parser.
 * @param {unknown} text the model response
 * @param {{ maxChars?: number }} [options] the SUMMARY clamp bound (the
 *   caller's configured summary clamp; the engine passes its own)
 * @returns {{ title: string, summary: string, keep: boolean | null } | null}
 *   null when the response carries no TITLE/SUMMARY lines (no verdict); a
 *   KEEP line missing or unparseable leaves keep null (the flag of record
 *   stays untouched — the loop's no-verdict law).
 */
export function parseTopicSummaryLines(text, { maxChars = ENGINE_DEFAULTS.summaryCarryMaxChars } = {}) {
	if (typeof text !== "string") return null;
	const title = /^\s*TITLE:\s*(.+)$/im.exec(text);
	const summary = /^\s*SUMMARY:\s*(.+)$/im.exec(text);
	if (!title || !summary) return null;
	const keep = /^\s*KEEP:\s*(yes|no)\s*$/im.exec(text);
	return {
		title: title[1].trim().slice(0, 120),
		// PORCH-271: the stored summary of record is itself terse — the generation write clamps to the configured bound, never the raw 2000-char narrative.
		summary: clampSummary(summary[1].trim(), maxChars),
		keep: keep ? keep[1] === "yes" : null,
	};
}

// The single-shot STAY-or-DRIFT drift law of the shipped port is retired
// (PORCH-183): the four-way verdict pipeline (drift.js) is the engine of
// record — windowed batch evaluation, fork | tangent | continue |
// regenerate_label, bounded retries with the distinct failure verdict,
// boundary scan-back with relocation, checkpoint audits, and the
// exit-audit state machine.

/** @returns {void} argument shape checks that refuse plainly */
function assertArgs(args, shape) {
	for (const [field, kind] of Object.entries(shape)) {
		const value = args?.[field];
		if (kind === "string" && (typeof value !== "string" || value.trim().length === 0)) {
			throw new TypeError(`the ${field} argument is required as a non-empty string`);
		}
		if (kind === "optional-string" && value !== undefined && (typeof value !== "string" || value.trim().length === 0)) {
			throw new TypeError(`the ${field} argument must be a non-empty string when given`);
		}
	}
}

/**
 * The engine bound to ONE member's entity. Instantiated by the agent
 * entity; never touches another member's namespace (the stores already
 * refuse cross-member keys at the storage seam).
 */
export class MemoryEngine {
	/**
	 * @param {{
	 *   memberId: string,
	 *   memory: import("./memory.js").MemoryStream,
	 *   topics: import("./topics.js").TopicsStore,
	 *   sessions: import("./sessions.js").SessionsStore,
	 *   stores: Record<string, import("./store.js").MemberStore>,
	 *   runtime: import("./runtime.js").AgentRuntime,
	 *   soul: () => Promise<string>,
	 *   config?: object,
	 * }} opts
	 */
	constructor({ memberId, memory, topics, sessions, stores, runtime, soul, config }) {
		this.memberId = memberId;
		this.#memory = memory;
		this.#topics = topics;
		this.#sessions = sessions;
		this.#runtime = runtime;
		this.#soul = typeof soul === "function" ? soul : async () => "";
		this.#notes = stores.notes;
		this.#facts = stores.facts;
		this.#config = { ...ENGINE_DEFAULTS, ...(config ?? {}) };
	}

	#memory;
	#topics;
	#sessions;
	#runtime;
	#soul;
	#notes;
	#facts;
	#config;

	// ——— the carry-forward cache (ac-8) ————————————————————————————————

	#carryCache = null;

	#carryScope() {
		// The runtime's scope of record for one member's agent: agentId,
		// userId, orgId. One member = one agent entity in the runtime, so the
		// agentId segment derives from the bound member identity.
		return `agent-${this.memberId}:${this.memberId}:${this.#config.orgId}`;
	}

	/**
	 * The [Memory] ride computed through the cache. The state of record is
	 * the topic's tri-state fields; the member's curation records — the
	 * runtime's older attribution trail (pre-PORCH-178 data has no flags
	 * yet) — ride too: latest-record-wins when a topic carries no manual
	 * flags. A curation state change (member or agent — any write through
	 * the curation seams) and every summarization completion invalidate the
	 * cache, so the next turn re-fetches fresh carry-forward. A stale-cache
	 * turn after a state change is a failed contract; invalidation is on
	 * the write paths, not a guess.
	 * @returns {Promise<{scope: string, lines: string[], cachedAt: string}>}
	 */
	async carryRide() {
		if (this.#carryCache) return this.#carryCache;
		const topics = await this.#topics.list();
		const state = await this.#memory.curationState();
		// The tri-state of record per topic, flags first, the record trail
		// as the legacy fallback (latest record wins when flags carry no
		// manual position yet).
		const remembered = [];
		const retired = [];
		for (const topic of topics) {
			if (topic.deprecatedManuallySet || topic.deprecated) {
				retired.push(topic);
				continue;
			}
			const record = state.get(topic.name);
			// Legacy fallback: the latest record wins when no manual flags
			// hold (pre-PORCH-178 data carries curation only as records).
			if (topic.keepInMemory || (record?.action === "remember" && !topic.keepInMemoryManuallySet)) remembered.push(topic);
		}
		const lines = [];
		if (remembered.length > 0) {
			lines.push("Topics you remember — their summaries ride with you across every conversation:");
			// The FIFO age order of record: topic creation order (the store's
			// creation timestamps; the id's monotonically increasing sequence
			// prefix breaks same-millisecond ties deterministically).
			const ageOrder = [...remembered].sort(
				(a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) || String(a.id).localeCompare(String(b.id), "en", { numeric: true }),
			);
			lines.push(...this.#boundedSummaryRows(ageOrder));
		}
		if (retired.length > 0) {
			lines.push("Topics the member retired — title only, never carried:");
			for (const topic of retired.sort((a, b) => a.name.localeCompare(b.name))) {
				lines.push(`- [${topic.id}] [DEPRECATED] ${topic.title ?? topic.name}`);
			}
		}
		this.#carryCache = { scope: this.#carryScope(), lines, cachedAt: new Date().toISOString() };
		return this.#carryCache;
	}

	/**
	 * The bounded summary-segment composition of record (PORCH-272, the
	 * MC-I-064 bounded-prefix law): a summaries block — the remembered
	 * carry-forward or the session's prior topics — never rides unbounded.
	 * The rows fill from the NEWEST entries until the carry budget is
	 * spent; the OLDER topics' summaries truncate FIFO out of the prefix
	 * and ride by id only — their topicIds stay in the prefix for
	 * get_topic_messages lookup (ac-2's retrieval law). The newest summary
	 * always rides even when it alone exceeds the budget: a single-row
	 * segment never empties to zero. Assembly-side only (copy-only
	 * composition): the store's topic records — summaries included — are
	 * never written, clamped, or deleted by the truncation. The remembered
	 * segment's result rides the carryRide cache: every summarization and
	 * curation write invalidates it, so a summary that crosses the budget
	 * boundary recomposes on the next turn.
	 * @param {Array<object>} items the summary riders in FIFO age order (oldest first): {id, name, title?, summary?}
	 * @returns {string[]} the composed rows (full summary rows plus, under pressure, an honest-count line and the retained-id rows)
	 */
	#boundedSummaryRows(items) {
		const row = (item) => `- [${item.id}] ${item.title ?? item.name} — ${clampSummary(item.summary ?? "(no summary yet)", this.#config.summaryCarryMaxChars)}`;
		const budget = Number(this.#config.carryBudgetChars);
		let used = 0;
		let take = 0;
		for (let i = items.length - 1; i >= 0; i--) {
			const cost = row(items[i]).length;
			if (take > 0 && used + cost > budget) break;
			used += cost;
			take++;
		}
		const carried = items.slice(items.length - take); // the surviving newest, oldest kept first
		const dropped = items.slice(0, items.length - take); // the FIFO-truncated oldest
		if (dropped.length === 0) return items.map(row);
		return [
			...carried.map(row),
			`Older topics (${dropped.length}) sit beyond the summary carry budget — their summaries are not carried; call get_topic_messages by [id] to pull one in full:`,
			...dropped.map((item) => `- [${item.id}] ${item.title ?? item.name}`),
		];
	}

	/** Invalidate the carry cache — every curation and summarization write calls this. */
	invalidateCarry() {
		this.#carryCache = null;
	}

	/**
	 * The active topic's notes ride (PORCH-279, pair 13's image-memory
	 * law PRD 6b21b7b6f2d942c3d2fd94ac / TS 6b21b7b6f2d942c3d2fd94ab): the
	 * topic's working notes — text only; the notes seam refuses pixel
	 * bytes by construction — compose into the turn's standing context so
	 * a later turn recalls what an earlier turn's pixels showed from the
	 * notes record with zero image bytes on the request. Bounded by the
	 * notes ride budget of record, filling from the newest notes until the
	 * budget is spent (a single note always rides); the older notes stay
	 * retrievable through the notes tool's read. Copy-only composition:
	 * the store's note records never change to fit.
	 * @param {string | null | undefined} topicName the active topic's name
	 * @returns {Promise<string[]>} the composed lines (empty when nothing rides)
	 */
	async #activeNotesRide(topicName) {
		if (!topicName) return [];
		// PORCH-302: the ride composes its key from the sanitized name of
		// record — idempotent for already-safe names, the exact typed
		// refusal of record for a name nothing survives (the storage guard
		// only ever sees composed, key-safe material here).
		const safe = ensureSafeTopicName(topicName);
		const rows = (await this.#notes.list(`note:${safe}:`)).map((r) => r.value);
		if (!Array.isArray(rows) || rows.length === 0) return [];
		const line = (note) => `- ${note.text}`;
		const budget = Number(this.#config.notesRideBudgetChars);
		let used = 0;
		let take = 0;
		for (let i = rows.length - 1; i >= 0; i--) {
			const cost = line(rows[i]).length;
			if (take > 0 && used + cost > budget) break;
			used += cost;
			take++;
		}
		const kept = rows.slice(rows.length - take);
		const dropped = rows.slice(0, rows.length - take);
		const lines = [
			"[Notes]",
			"Your working notes on this topic (yours alone — set, read, and update them with the notes tool):",
			...kept.map(line),
		];
		if (dropped.length > 0) {
			lines.push(`Older notes (${dropped.length}) sit beyond the notes ride budget — read them in full with the notes tool (mode read).`);
		}
		return lines;
	}

	// ——— context assembly (ac-3, ac-7) —————————————————————————————————

	/**
	 * The turn's context of record: SOUL injection, the [Memory] section
	 * (carry-forward + the session's prior topics as summaries, topicId
	 * kept for lookup), and the bounded active window in full. The prefix
	 * never carries raw full history — the store keeps every word and the
	 * retrieval tools pull it on demand.
	 *
	 * PORCH-340: `journal` carries the caller's in-turn rows (the heartbeat
	 * wake pass's journaled narration and tool records — the pass is not a
	 * conversation, its rows never store, but multi-round continuity rides
	 * them). They compose after the stored window in the stream's own wire
	 * shape and never touch any store.
	 * @returns {Promise<{ system: string, window: object[], dropped: number }>}
	 */
	async assemble({ session, notes = [], journal = [] }) {
		const sid = session ?? "default";
		const sessionRows = await this.#memory.bySession(sid);
		const stored = sessionRows.slice(-this.#config.windowSize);
		const dropped = Math.max(0, sessionRows.length - stored.length);
		const active = await this.activeTopicName(sid);

		const soul = await this.#soul();
		const blocks = [];
		if (Array.isArray(notes) && notes.length > 0) blocks.push(...notes);

		const [carry, prior] = await Promise.all([this.carryRide(), this.#sessionSummaries(sid, active)]);
		if (carry.lines.length > 0 || prior.length > 0 || dropped > 0) {
			const memoryLines = ["[Memory]"];
			if (carry.lines.length > 0) memoryLines.push(...carry.lines);
			if (prior.length > 0) memoryLines.push("This conversation's earlier topics:");
			memoryLines.push(...prior);
			memoryLines.push(`Current conversation: session ${sid}, current topic ${JSON.stringify(active)}.`);
			if (dropped > 0) {
				memoryLines.push(
					`Earlier entries of this conversation are not carried in full — call get_session_messages for the whole recall, or get_topic_messages for one topic by its [id].`,
				);
			}
			blocks.push(memoryLines.join("\n"));
		}

		// PORCH-279 (pair 13, the image-memory law): the active topic's
		// working notes ride the standing context as text — a later turn
		// recalls what an earlier turn's pixels showed from the notes
		// record, never from re-sent bytes. Bounded, copy-only; nothing to
		// ride composes nothing.
		const notesRide = await this.#activeNotesRide(active);
		if (notesRide.length > 0) blocks.push(notesRide.join("\n"));

		const system = [soul, ...blocks].join("\n\n");
		// PORCH-340: the in-turn journal rows (a heartbeat wake pass's
		// journaled narration and tool records) compose after the stored
		// window in the same wire shape — multi-round continuity without a
		// conversation-row write; an invalid journal row never composes.
		const journalRows = (Array.isArray(journal) ? journal : [])
			.filter((row) => row && typeof row.content === "string" && (row.role === "assistant" || row.role === "agent" || row.role === "tool"))
			.map((row) => ({
				role: row.role === "agent" ? "assistant" : row.role,
				content: row.content,
				...(row.tool ? { tool: row.tool } : {}),
				...(row.args !== undefined ? { args: row.args } : {}),
			}));
		return {
			system,
			// PORCH-181: a tool entry's name and argument payload ride the
			// window row, so the inference seam's wire projection can
			// re-enter tool results in the provider's exact call/result
			// shape (assistant tool_calls + tool messages) — never a
			// malformed bare string the provider refuses.
			window: [
				...stored.map((e) => ({
					role: e.role === "agent" ? "assistant" : e.role,
					content: e.text,
					...(e.tool ? { tool: e.tool } : {}),
					...(e.args !== undefined ? { args: e.args } : {}),
				})),
				...journalRows,
			],
			dropped,
		};
	}

	/**
	 * The session's prior topics as summaries (the active window's dropped
	 * prefix rides as title + summary + topicId, never raw entries) — under
	 * the same bounded-prefix law of record as the carry-forward segment
	 * (PORCH-272): the rows fill from the newest topics, the older ones'
	 * summaries truncate FIFO and ride by id for lookup, and the store's
	 * records never change to fit.
	 * @returns {Promise<string[]>}
	 */
	async #sessionSummaries(session, activeName) {
		const rows = await this.#memory.bySession(session);
		// The FIFO age order of record: the topics' first-appearance order in
		// the session's stream (the order the dropped prefix accumulated).
		const names = [...new Set(rows.map((e) => e.topic))].filter((name) => name !== activeName);
		const riders = [];
		for (const name of names) {
			const topic = await this.#topics.byName(name);
			if (!topic) continue;
			riders.push({ id: topic.id, name: topic.name, title: topic.title ?? topic.name, summary: topic.summary ?? null });
		}
		return this.#boundedSummaryRows(riders);
	}

	// ——— topic boundaries + the PORCH-183 four-way drift funnel ————————————

	// One evaluation at a time per session (the loop's in-flight guard): a
	// settled turn and a steered drain never race two LLM evaluations.
	#auditFlights = new Map(); // session → Promise
	// The exit-audit's in-flight guard (one instance per session): every
	// exit trigger funnels through the durable claim, and concurrent
	// triggers inside this process await the same flight.
	#exitFlights = new Map(); // session → Promise

	/** Emit one topic lifecycle event on the runtime's seam (hub fan-out of record). */
	#emitTopic(event) {
		if (typeof this.#runtime.onTopicEvent !== "function") return;
		try {
			this.#runtime.onTopicEvent({ memberId: this.memberId, ...event });
		} catch (failure) {
			this.#runtime.logLine(this.memberId, `topic event skipped: ${failure?.message ?? "unknown failure"}`);
		}
	}

	/**
	 * The session's active topic: the pointer when the session record is
	 * registered, else the latest appended topic (the default
	 * standing-conversation derivation).
	 * @returns {Promise<string>}
	 */
	async activeTopicName(session) {
		const record = await this.#sessions.get(session);
		// PORCH-302: the stored pointer is sanitized BEFORE any key
		// composition sees it (sanitize-first compose seam). A legacy
		// pointer predating the write gate never reaches the storage guard
		// in raw form: the sanitized name composes the valid key, and the
		// heal below repairs the pointer in place through the audited
		// pointer-write seam. The all-fragments class keeps the exact
		// typed refusal of record — the gate refuses here, unchanged.
		if (record?.activeTopic) return this.#sanitizeActivePointer(session, record.activeTopic);
		const rows = await this.#memory.bySession(session);
		const derived = rows.length > 0 ? rows[rows.length - 1].topic : "general";
		// The derived topic name is stored material too (a legacy memory
		// row predates the gate) — sanitize it at the composition site as
		// well. No repair: there is no stored pointer to heal (the
		// conversation record's shape never changes on this path).
		return ensureSafeTopicName(derived);
	}

	/**
	 * PORCH-302 (the sanitize-first compose seam, pair 16): the stored
	 * pointer's name of record passes the key-safety normalization
	 * (topics.js safeTopicName family) before any key assembles from it.
	 * When a normalizing transform actually fired, the stored pointer is
	 * poisoned (it predates the write gate) and self-heals in place
	 * through the audited pointer-write seam (SessionsStore.setActiveTopic,
	 * which already carries the normalization): one write per poisoned
	 * pointer — the healed read makes every subsequent compose
	 * transform-free — plus exactly one member-scoped audit row naming
	 * the conversation, the before value, the after value, and the
	 * mechanism. The heal never blocks the turn: the sanitized
	 * composition is the contract, so a failed repair write degrades
	 * never-silently on the trail. An all-fragments name (nothing
	 * survives the normalization) keeps the exact typed refusal of
	 * record — the gate's TypeError, unchanged in copy and behavior.
	 * @param {string} session the conversation whose pointer composes
	 * @param {string} raw the stored raw pointer value
	 * @returns {Promise<string>} the sanitized topic name of record
	 */
	async #sanitizeActivePointer(session, raw) {
		const safe = ensureSafeTopicName(raw);
		if (safe === raw) return safe;
		// Re-read before healing — a concurrent turn may have healed the
		// pointer already (the repair is per poisoned pointer, never per
		// reader). The audit row's before value stays what this compose
		// observed.
		const current = await this.#sessions.get(session);
		if (!current || current.activeTopic === safe) return safe;
		try {
			const healed = await this.#sessions.setActiveTopic(session, raw);
			await this.#sessions.auditPointerRepair({ conversation: session, before: raw, after: healed?.activeTopic ?? safe });
			this.#runtime.logLine(
				this.memberId,
				`pointer repair (composition-time sanitization) on conversation ${session}: ${JSON.stringify(raw)} → ${JSON.stringify(healed?.activeTopic ?? safe)}`,
			);
		} catch (failure) {
			this.#runtime.logLine(
				this.memberId,
				`pointer repair skipped on conversation ${session}: ${failure?.message ?? "unknown failure"} — the turn composes on the sanitized name ${JSON.stringify(safe)}`,
			);
		}
		return safe;
	}

	/**
	 * Resolve the topic this turn appends into. An explicit topic that
	 * differs from the active one is a manual new topic — the runtime's
	 * INTERNAL machinery (the member surface renders no new-topic path per
	 * the Dec 13, 2026 ruling; the loop's explicit-topic seam stays
	 * runtime-side): the boundary moves, and the outgoing topic enters the
	 * summarization pipeline (trigger: manual new topic).
	 * @returns {Promise<{ topic: string, boundary: boolean }>}
	 */
	async resolveTopic({ session, explicitTopic }) {
		const current = await this.activeTopicName(session);
		if (typeof explicitTopic === "string" && explicitTopic.trim() && explicitTopic !== current) {
			// PORCH-300: the pointer write normalizes the name — the
			// boundary's truth is the RECORD's name of record (the
			// key-safe form), never the raw argument.
			const record = await this.#sessions.setActiveTopic(session, explicitTopic);
			const boundaryTopic = record?.activeTopic ?? ensureSafeTopicName(explicitTopic);
			const moved = Boolean(record) && boundaryTopic !== current;
			if (moved) {
				this.#runtime.logLine(this.memberId, `topic boundary: ${JSON.stringify(current)} → ${JSON.stringify(boundaryTopic)} (manual)`);
				await this.scheduleSummarize({ topic: current, reason: "manual-new-topic" });
			}
			return { topic: boundaryTopic, boundary: Boolean(record) };
		}
		return { topic: current, boundary: false };
	}

	/**
	 * The always-on pipeline cycle, fired after every settled turn
	 * (fire-and-forget by the loop — a failure lands on the runtime's trail,
	 * never on the settled turn). Order of record per session:
	 *   1. re-arm: a settled exit audit re-arms on fresh conversation
	 *      (done → none; done is per idle period, never forever);
	 *   2. the exit-audit backstop: a pending claim left by an exit trigger
	 *      is consumed right here, by the next turn in that conversation;
	 *   3. the checkpoint audit when its message milestone is due;
	 *   4. the windowed four-way evaluation when the DRIFT_BATCH_SIZE
	 *      cadence is due — fork/tangent/continue/regenerate_label;
	 *   5. the refresh leg (unchanged): the active topic with ≥ floor fresh
	 *      turns beyond its last summary re-enters the summarization
	 *      pipeline.
	 * @returns {Promise<void>}
	 */
	async driftCycle({ session }) {
		if (this.#config.driftEnabled === false) return;
		const topicName = await this.activeTopicName(session);
		const topic = await this.#topics.byName(topicName);
		if (topic) {
			if (topic.exitAuditState === "done") {
				await this.#topics.setFields(topic.id, { exitAuditState: "none" });
			} else if (topic.exitAuditState === "pending") {
				// The exit-audit backstop (the resume/message leg): consume the
				// claim through the same funnel — reconnect advances nothing;
				// only a real conversation turn (or a second exit attempt) does.
				const existing = this.#exitFlights.get(session);
				if (existing) await existing;
				await this.#exitAudit({ session, topicName, trigger: "backstop" });
				return;
			}
		}
		if (topic && topic.entryCount > this.#config.driftForceForkCeiling) {
			await this.#runForcedFork({ session, topicName });
			return;
		}
		if (topic && isCheckpointDue({ entryCount: topic.entryCount, checkpointAuditedAt: topic.checkpointAuditedAt })) {
			const checkpointVerdict = await this.#runCheckpoint({ session, topicName });
			// A checkpoint fork already re-homed the subject — the fresh
			// active topic carries its own fresh cadence stamp.
			if (checkpointVerdict !== "fork") {
				const active = await this.activeTopicName(session);
				if (active === topicName) {
					const rows = (await this.#memory.byTopic(topicName)).filter((e) => e.role !== "curation");
					const userTurns = rows.filter((e) => e.role === "user").length;
					const topicNow = await this.#topics.byName(topicName);
					if (
						topicNow &&
						userTurns >= (Number.isInteger(this.#config.driftBatchSize) ? this.#config.driftBatchSize : DRIFT_BATCH_SIZE) &&
						userTurns - (Number.isInteger(topicNow.lastDriftEvalAtTurns) ? topicNow.lastDriftEvalAtTurns : 0) >=
							(Number.isInteger(this.#config.driftBatchSize) ? this.#config.driftBatchSize : DRIFT_BATCH_SIZE)
					) {
						await this.#runEvaluation({ session, topicName, trigger: "cadence" });
					}
				}
			}
			await this.#refreshIfGrown(await this.activeTopicName(session), "drift-cycle");
			return;
		}
		const rows = (await this.#memory.byTopic(topicName)).filter((e) => e.role !== "curation");
		const userTurns = rows.filter((e) => e.role === "user").length;
		if (
			topic &&
			userTurns >= (Number.isInteger(this.#config.driftBatchSize) ? this.#config.driftBatchSize : DRIFT_BATCH_SIZE) &&
			userTurns - (Number.isInteger(topic.lastDriftEvalAtTurns) ? topic.lastDriftEvalAtTurns : 0) >=
				(Number.isInteger(this.#config.driftBatchSize) ? this.#config.driftBatchSize : DRIFT_BATCH_SIZE)
		) {
			await this.#runEvaluation({ session, topicName, trigger: "cadence" });
		}
		await this.#refreshIfGrown(await this.activeTopicName(session), "drift-cycle");
	}


	/**
	 * A generated topic name that does not collide with an existing topic.
	 * @returns {Promise<string | null>}
	 */
	async #uniqueTopicName(base) {
		const clean = String(base ?? "").trim();
		if (!clean) return null;
		if (!(await this.#topics.byName(clean))) return clean;
		for (let i = 2; i < 50; i++) {
			const candidate = `${clean} (${i})`;
			if (!(await this.#topics.byName(candidate))) return candidate;
		}
		return null;
	}

	/** The prior topics of one session as {name, title, summary} (the evaluation prompt's context). */
	async #priorTopicsFor(session, activeName) {
		const rows = await this.#memory.bySession(session);
		const names = [...new Set(rows.map((e) => e.topic))].filter((n) => n !== activeName);
		const priors = [];
		for (const name of names) {
			const topic = await this.#topics.byName(name);
			if (topic) priors.push({ name, title: topic.title ?? name, summary: topic.summary ?? null });
		}
		return priors;
	}

	/**
	 * The four-way evaluation funnel — the ONE place that decides
	 * fork-versus-stay for a session's active topic (the reference's single
	 * pipeline: the cadence leg, the checkpoint leg, and the exit audit all
	 * delegate here). Verdict handling of record:
	 *
	 *   fork             → the silent fork (boundary scan-back, row
	 *                      relocation, prior-topic regeneration, continuity
	 *                      carry, new title from the first exchange).
	 *   regenerate_label → the label is stale: an in-place title/summary
	 *                      regeneration, no fork.
	 *   tangent/continue → stay; the verdict is recorded so a known
	 *                      digression is not re-litigated.
	 *   evaluation_failed→ the distinct failure verdict is recorded, never
	 *                      a fabricated continue or fork.
	 *
	 * Best effort — any failure lands on the runtime's trail, never thrown
	 * at the caller's turn.
	 * @returns {Promise<{ verdict: string, evaluated: boolean, forked?: boolean }>}
	 */
	async #runEvaluation({ session, topicName, trigger }) {
		const inFlight = this.#auditFlights.get(session);
		if (inFlight) return inFlight;
		const flight = (async () => {
			const topic = await this.#topics.byName(topicName);
			if (!topic || topic.deprecated) return { verdict: "continue", evaluated: false };
			const rows = (await this.#memory.byTopic(topicName)).filter((e) => e.role !== "curation");
			const userTurns = rows.filter((e) => e.role === "user").length;
			const stamp = { lastDriftEvalAtTurns: userTurns };
			let verdict = "continue";
			let evaluated = false;
			let forked = false;
			try {
				const outcome = await evaluateDrift({
					inference: this.#runtime.inference,
					memberId: this.memberId,
					rows,
					topicTitle: topic.title ?? topicName,
					priorTopics: await this.#priorTopicsFor(session, topicName),
					lastVerdict: topic.lastDriftVerdict || undefined,
				});
				verdict = outcome.verdict;
				evaluated = outcome.evaluated === true;
				// The evaluator's own trail: one line per attempt so a live
				// trail settles what every attempt built and received.
				if (Array.isArray(outcome.attemptResolutions)) {
					for (const resolution of outcome.attemptResolutions) {
						this.#runtime.logLine(
							this.memberId,
							`drift evaluation attempt ${resolution.attempt}/${outcome.attempts ?? outcome.attemptResolutions.length} (${trigger}): prompt ${resolution.promptChars}c, reply ${resolution.contentChars ?? "n/a"}c${resolution.verdict ? `, result ${resolution.verdict}` : `, parse error ${resolution.error ?? "unparseable"}`}`,
						);
					}
				}
				if (!evaluated) {
					const error = outcome.error && outcome.error !== "no-turns" ? outcome.error : "unparseable";
					// The distinct failure verdict — never a fabricated continue
					// and never a fabricated fork; the last GENUINE verdict
					// stays on record (a failure verdict never rides the next
					// evaluation's prompt as verdict context).
					await this.#topics.setFields(topic.id, {
						...stamp,
						lastDriftEvalError: String(error),
					});
					this.#runtime.logLine(this.memberId, `drift evaluation failed on ${JSON.stringify(topicName)} (${trigger}): ${outcome.error ?? "unparseable"}${outcome.detail ? ` — ${outcome.detail}` : ""}`);
					return { verdict: DRIFT_EVAL_FAILURE_VERDICT, evaluated: false };
				}
				if (verdict === "fork") {
					const fork = await this.#runSilentFork({ session, priorName: topicName });
					forked = Boolean(fork);
					await this.#topics.setFields(topic.id, fork ? { ...stamp, lastDriftVerdict: "fork" } : { ...stamp, lastDriftEvalError: null, lastDriftVerdict: verdict });
					return { verdict, evaluated: true, forked };
				}
				if (verdict === "regenerate_label") {
					// The label is stale, not the subject: regenerate in place,
					// no fork. The refresh is the summarization path (one
					// regeneration per evaluation).
					const refreshed = await this.#regenerateTopicFromRows(topicName, rows);
					if (refreshed) {
						this.#emitTopic({ type: "label-refresh", session, topic: topicName });
					}
					this.#runtime.logLine(this.memberId, `drift verdict regenerate_label on ${JSON.stringify(topicName)} (${trigger}): the label refreshed${refreshed ? "" : " (regeneration skipped)"}`);
					await this.#topics.setFields(topic.id, { ...stamp, lastDriftEvalError: null, lastDriftVerdict: verdict });
					return { verdict, evaluated: true };
				}
				// tangent | continue: stay in the topic; the verdict of record is
				// durable so the next evaluation does not re-litigate a known
				// digression.
				await this.#topics.setFields(topic.id, { ...stamp, lastDriftEvalError: null, lastDriftVerdict: verdict });
				this.#runtime.logLine(this.memberId, `drift verdict ${verdict} on ${JSON.stringify(topicName)} (${trigger})`);
				return { verdict, evaluated: true };
			} catch (failure) {
				this.#runtime.logLine(this.memberId, `drift evaluation skipped: ${failure?.message ?? "unknown failure"}`);
				return { verdict: DRIFT_EVAL_FAILURE_VERDICT, evaluated: false };
			}
		})();
		this.#auditFlights.set(session, flight);
		try {
			return await flight;
		} finally {
			this.#auditFlights.delete(session);
		}
	}

	/**
	 * The whole-topic checkpoint audit (the message-milestone layer on top
	 * of the windowed loop): the topic's complete arc is judged against the
	 * label at 20 entries first, then every 50. Milestone recorded under
	 * every outcome (the audit never re-fires on the same count); fork and
	 * regenerate_label land through the funnel's own paths.
	 */
	async #runCheckpoint({ session, topicName }) {
		const topic = await this.#topics.byName(topicName);
		if (!topic) return "continue";
		const rows = (await this.#memory.byTopic(topicName)).filter((e) => e.role !== "curation");
		await this.#topics.setFields(topic.id, { checkpointAuditedAt: topic.entryCount });
		const audit = await runCheckpointAudit({
			inference: this.#runtime.inference,
			memberId: this.memberId,
			topicTitle: topic.title ?? topicName,
			rows,
		});
		this.#runtime.logLine(this.memberId, `drift checkpoint audit on ${JSON.stringify(topicName)}: outcome ${audit.outcome} (${rows.length} entries)`);
		if (audit.outcome === "fork") {
			await this.#runSilentFork({ session, priorName: topicName });
			return "fork";
		}
		if (audit.outcome === "regenerate_label") {
			const refreshed = await this.#regenerateTopicFromRows(topicName, rows);
			if (refreshed) this.#emitTopic({ type: "label-refresh", session, topic: topicName });
		}
		// tangent | continue: the arc is anchored — nothing beyond the
		// milestone, which was already recorded.
		return audit.outcome;
	}

	/**
	 * The silent fork of record (the reference's boundary scan-back with row
	 * relocation, adapted to the one store): a new topic becomes the active
	 * pointer, the scan-back window's bleed-over rows join it (no-empty
	 * guards, turn-pair snapping), the prior topic's title/summary
	 * regenerate from its remaining rows when they still carry a real
	 * conversation, and the new topic carries the prior topic's summary for
	 * continuity. The single-shot DRIFT-name path this replaces is retired.
	 * @returns {Promise<boolean>} whether the fork landed
	 */
	async #runSilentFork({ session, priorName }) {
		const priorTopic = await this.#topics.byName(priorName);
		const priorRows = (await this.#memory.byTopic(priorName)).filter((e) => e.role !== "curation");
		if (!priorTopic || priorRows.length === 0) return false;
		try {
			// The new topic's title: generated from the first exchange of the
			// new subject (the rows that triggered the fork), never a
			// placeholder.
			const generated = await generateForkTitle({
				inference: this.#runtime.inference,
				memberId: this.memberId,
				rows: priorRows.slice(-DRIFT_RECENT_MESSAGES),
			});
			// PORCH-300: the fork's name normalizes at birth — every write
			// below (relocation's topic rewrite, the topic record, the
			// pointer) rides the key-safe form and composes clean keys.
			const next = ensureSafeTopicName((await this.#uniqueTopicName(generated)) || deriveFallbackTitle(priorRows));
			// Boundary scan-back: the semantic boundary inside the trailing
			// window (capped), with no-empty guards and turn-pair snapping.
			const windowStart = Math.max(0, priorRows.length - DRIFT_SCAN_BACK_CAP);
			const { boundary } = await detectBoundary({
				inference: this.#runtime.inference,
				memberId: this.memberId,
				rows: priorRows.slice(windowStart),
				topicLabel: generated,
			});
			let { relocateFromIdx } = computeRelocation({
				totalMessages: priorRows.length,
				windowStart,
				boundary,
			});
			relocateFromIdx = snapRelocationToTurnBoundary(priorRows, relocateFromIdx);
			if (relocateFromIdx >= priorRows.length) {
				// An empty relocation is never persisted: the fork would create
				// a topic with nothing in it — skip instead.
				this.#runtime.logLine(this.memberId, `drift fork skipped on ${JSON.stringify(priorName)}: the relocation decision moved nothing`);
				return false;
			}
			const remaining = priorRows.slice(0, relocateFromIdx);
			const movedIds = priorRows.slice(relocateFromIdx).map((e) => e.id);
			// 1. The move lands and the fork announces live (the fork event
			//    leads the trail — the member's surface re-homes at once).
			const moved = await this.#memory.relocate({ ids: movedIds, from: priorName, to: next });
			const nextTopic = await this.#topics.ensure(next);
			// The cadence stamp of the new topic counts the rows that arrived
			// by relocation: the next windowed evaluation fires DRIFT_BATCH_SIZE
			// user turns BEYOND this fork's own subject (the cadence counter
			// resets at the boundary, never mid-subject).
			await this.#topics.setFields(nextTopic.id, {
				lastDriftEvalAtTurns: movedIds.filter((id) => {
					const row = priorRows.find((e) => e.id === id);
					return row?.role === "user";
				}).length,
			});
			await this.#sessions.setActiveTopic(session, next);
			// The fork announces live before the settlement passes continue:
			// the member's surface re-homes at once.
			this.#runtime.logLine(this.memberId, `drift fork: ${JSON.stringify(priorName)} → ${JSON.stringify(next)} (silent, ${moved} entries relocated)`);
			this.#emitTopic({ type: "fork", session, from: priorName, to: next });
			// Continuity carry at fork time: the new topic carries the prior
			// topic's summary so the conversation keeps its thread without
			// riding raw history. A landed regeneration (below) upgrades it to
			// the prior topic's fresh final-state summary.
			const immediateCarry = priorTopic.summary ?? null;
			if (immediateCarry) await this.#topics.setFields(nextTopic.id, { summary: immediateCarry });
			// The prior topic's title/summary regenerate from its REMAINING
			// rows (its final state), only while they still carry a real
			// conversation.
			const regen =
				remaining.filter((e) => e.role === "user").length >= this.#config.floor
					? await this.#regenerateTopicFromRows(priorName, remaining)
					: null;
			if (regen?.summary) await this.#topics.setFields(nextTopic.id, { summary: regen.summary });
			// The outgoing topic rides the summarization pipeline too — the
			// fork's trigger of record (idempotent when an inline
			// regeneration already landed its fresh state).
			await this.scheduleSummarize({ topic: priorName, reason: "drift-fork" });
			return true;
		} catch (failure) {
			this.#runtime.logLine(this.memberId, `drift fork failed on ${JSON.stringify(priorName)}: ${failure?.message ?? "unknown failure"}`);
			return false;
		}
	}

	/**
	 * The forced-fork backstop (the reference's HARD invariant): a topic
	 * above the forced-fork ceiling partitions through the fork's own
	 * array-move with zero LLM in the move — the last DRIFT_RECENT_MESSAGES
	 * relocate, snapped to a turn boundary — whatever the verdicts landed
	 * before. A dead evaluator cannot accumulate an unbounded topic.
	 */
	async #runForcedFork({ session, topicName }) {
		const inFlight = this.#auditFlights.get(session);
		if (inFlight) return inFlight;
		const flight = (async () => {
			try {
				const priorRows = (await this.#memory.byTopic(topicName)).filter((e) => e.role !== "curation");
				const { relocateFromIdx, moveCount } = computeForcedForkBoundary(priorRows);
				if (moveCount <= 0) {
					this.#runtime.logLine(this.memberId, `forced fork skipped on ${JSON.stringify(topicName)}: nothing to partition at the ceiling`);
					return;
				}
				// PORCH-215: the forced fork's topic name derives from the topic's
				// own content (the trailing rows' last member line) — the
				// positional-ghost fallback ("Later in this conversation") never
				// names a topic.
				// PORCH-300: the name normalizes at birth — the relocation's
				// topic rewrite, the record, and the pointer ride the key-safe
				// form and compose clean keys.
				const next = ensureSafeTopicName(
					(await this.#uniqueTopicName(deriveFallbackTitle(priorRows))) || deriveFallbackTitle(priorRows),
				);
				const carried = (await this.#topics.byName(topicName))?.summary ?? null;
				await this.#memory.relocate({ ids: priorRows.slice(relocateFromIdx).map((e) => e.id), from: topicName, to: next });
				const nextTopic = await this.#topics.ensure(next);
				if (carried) await this.#topics.setFields(nextTopic.id, { summary: carried });
				await this.#sessions.setActiveTopic(session, next);
				this.#runtime.logLine(this.memberId, `drift fork: ${JSON.stringify(topicName)} → ${JSON.stringify(next)} (forced at the ${this.#config.driftForceForkCeiling}-entry ceiling, ${moveCount} entries relocated)`);
				this.#emitTopic({ type: "fork", session, from: topicName, to: next });
			} catch (failure) {
				this.#runtime.logLine(this.memberId, `forced fork failed on ${JSON.stringify(topicName)}: ${failure?.message ?? "unknown failure"}`);
			}
		})();
		this.#auditFlights.set(session, flight);
		try {
			return await flight;
		} finally {
			this.#auditFlights.delete(session);
		}
	}

	/**
	 * The exit-audit state machine (the reference's durable
	 * none → pending → done on the topic record). The exit trigger of
	 * record in this runtime is exitSession (the member switched away);
	 * every trigger funnels through one flight per session and one durable
	 * claim on the active topic. A settled claim lands `done` — including a
	 * failed evaluation (the distinct failure verdict, never pending-
	 * forever once an inference was attempted); a trigger with no inference
	 * seam leaves the claim pending for the next turn's backstop.
	 * @returns {Promise<{ settled?: boolean, skipped?: boolean, verdict?: string }>}
	 */
	async #exitAudit({ session, topicName, trigger }) {
		const inFlight = this.#exitFlights.get(session);
		if (inFlight) return inFlight;
		const flight = (async () => {
			const topic = await this.#topics.byName(topicName);
			if (!topic || topic.deprecated) return { skipped: true };
			const rows = (await this.#memory.byTopic(topicName)).filter((e) => e.role !== "curation");
			const userTurns = rows.filter((e) => e.role === "user").length;
			if (userTurns < this.#config.minMemoryTurns) {
				return { skipped: true, reason: "below-the-exit-floor" };
			}
			// The durable claim: the state machine serializes concurrent
			// triggers — a second exit attempt on a pending claim re-evaluates
			// (the reference's ruling: an exit attempt always evaluates), and
			// the settled topic re-arms on the next fresh turn.
			await this.#topics.setFields(topic.id, { exitAuditState: "pending" });
			const evaluation = await this.#runEvaluation({ session, topicName, trigger: `exit-audit:${trigger}` });
			if (evaluation.verdict === DRIFT_EVAL_FAILURE_VERDICT && evaluation.evaluated === false) {
				const recorded = await this.#topics.byName(topicName);
				// The inference seam never produced a usable reply: leave the
				// claim pending for the backstop — never pending-forever once
				// a real attempt landed (the backstop settles it).
				if (recorded?.lastDriftEvalError === "no-inference") return { skipped: true, reason: "no-inference" };
			}
			await this.#topics.setFields((await this.#topics.byName(topicName)).id, {
				exitAuditState: "done",
				lastExitAuditedAt: new Date().toISOString(),
			});
			this.#runtime.logLine(this.memberId, `exit audit settled on ${JSON.stringify(topicName)} (${trigger}): ${evaluation.verdict}`);
			return { settled: true, verdict: evaluation.verdict };
		})();
		this.#exitFlights.set(session, flight);
		try {
			return await flight;
		} finally {
			this.#exitFlights.delete(session);
		}
	}

	/**
	 * The drift cycle's refresh leg: the active topic with ≥ floor FRESH
	 * turns beyond its last summary re-enters the summarization pipeline.
	 * @returns {Promise<boolean>} whether a summarization job was scheduled
	 */
	async #refreshIfGrown(topicName, reason) {
		const topic = await this.#topics.byName(topicName);
		if (!topic) return false;
		const rows = (await this.#memory.byTopic(topicName)).filter((e) => e.role !== "curation");
		if (rows.length === 0) return false;
		let freshTurns;
		if (topic.summarizedSeq) {
			const covered = rows.findIndex((e) => e.id === topic.summarizedSeq);
			const after = covered >= 0 ? rows.slice(covered + 1) : rows;
			freshTurns = after.filter((e) => e.role === "user").length;
		} else {
			freshTurns = rows.filter((e) => e.role === "user").length;
		}
		if (freshTurns < this.#config.floor) return false;
		await this.scheduleSummarize({ topic: topicName, reason });
		return true;
	}

	/**
	 * The topic's turn count of record — member messages, not entries (a
	 * turn may carry tool rows and an answer); the 5-TURN floor is a
	 * conversation floor, never an entry count.
	 * @returns {Promise<number>}
	 */
	async #turnCount(topicName) {
		return (await this.#memory.byTopic(topicName)).filter((e) => e.role === "user").length;
	}

	/**
	 * Session exit of record: the member left the conversation (switched
	 * away). Two legs ride here:
	 *   1. the touched topics' summarization (trigger: session-exit) so each
	 *      carries its final state afterward; and
	 *   2. the exit audit (PORCH-183): the active topic claims the durable
	 *      `pending` state and the four-way evaluation runs through the one
	 *      funnel — a drifted final exchange re-homes before it sits
	 *      misfiled until the member's return. The claim settles `done` even
	 *      when the evaluation failed (the distinct failure verdict, never
	 *      pending-forever once the inference was attempted); below the exit
	 *      floor the topic is never due.
	 * @returns {Promise<void>}
	 */
	async exitSession(session) {
		const names = [...new Set((await this.#memory.bySession(session)).map((e) => e.topic))];
		for (const name of names) await this.scheduleSummarize({ topic: name, reason: "session-exit" });
		const active = await this.activeTopicName(session);
		if (names.includes(active)) {
			await this.#exitAudit({ session, topicName: active, trigger: "exit" });
		}
	}

	// ——— JIT summarization: debounced, idempotent, 5-entry floor ————————

	#pendingSummaries = new Map(); // topicName → { timer, reasons: Set }
	#inFlight = new Map(); // topicName → Promise

	/**
	 * Enter the summarization pipeline. Requests inside the debounce window
	 * coalesce into one job per topic (debounced); a topic with a job in
	 * flight never starts a second concurrent job (idempotent), and the
	 * completion's freshness check makes a redo a no-op. With a zero
	 * debounce the returned promise resolves to the live job; with a
	 * debounce window the job runs at the window's end.
	 */
	scheduleSummarize({ topic, reason } = {}) {
		const pending = this.#pendingSummaries.get(topic) ?? { timer: null, reasons: new Set() };
		pending.reasons.add(String(reason ?? "unspecified"));
		const delay = Math.max(0, this.#config.summarizeDebounceMs);
		if (delay > 0 && !pending.timer) {
			pending.timer = setTimeout(() => {
				pending.timer = null;
				this.#pumpSummary(topic);
			}, delay);
		}
		if (delay === 0 && !pending.timer) {
			this.#pumpSummary(topic);
		}
		return this.#inFlight.get(topic) ?? Promise.resolve();
	}
	/**
	 * Coalesces repeated requests within the debounce window into one job
	 * per topic; the returned promise resolves to the live job when one is
	 * in flight (deterministic for callers that await).
	 */
	async #pumpSummary(topic) {
		if (this.#inFlight.has(topic)) return this.#inFlight.get(topic);
		const job = this.#runSummary(topic).finally(() => {
			this.#inFlight.delete(topic);
		});
		this.#inFlight.set(topic, job);
		return job;
	}

	/** One summarization pass: the floor, the idempotency check, the seam, the write. */
	async #runSummary(topicName) {
		try {
			const topic = await this.#topics.byName(topicName);
			if (!topic || topic.deprecated) return; // retired topics ride title-only; their summaries never regenerate
			const rows = (await this.#memory.byTopic(topicName)).filter((e) => e.role !== "curation");
			if ((await this.#turnCount(topicName)) < this.#config.floor) {
				this.#runtime.logLine(this.memberId, `summarization skipped (below the ${this.#config.floor}-turn floor): ${JSON.stringify(topicName)}`);
				return;
			}
			if (topic.summarizedSeq === rows[rows.length - 1].id) {
				this.#runtime.logLine(this.memberId, `summarization is fresh (idempotent skip): ${JSON.stringify(topicName)}`);
				return;
			}
			const landed = await this.#regenerateTopicFromRows(topicName, rows);
			if (!landed) {
				this.#runtime.logLine(this.memberId, `summarization response unparseable — the topic's summary of record stays: ${JSON.stringify(topicName)}`);
			}
		} catch (failure) {
			this.#runtime.logLine(this.memberId, `summarization failed for ${JSON.stringify(topicName)}: ${failure?.message ?? "unknown failure"} — nothing rewritten`);
		}
	}

	/**
	 * One title/summary regeneration over explicit rows — the shared write
	 * behind the JIT summarization pass and the drift pipeline's
	 * regenerate_label/fork paths (one generation path, never
	 * duplicated). Writes title, summary, and the freshness markers, emits
	 * the label-refresh event when the title changed (member surfaces
	 * update live), and lands the default agent curation with its guard.
	 * @returns {Promise<{title, summary} | null>} the regenerated pair, or
	 *   null when the summary could not be parsed (the record stays)
	 */
	async #regenerateTopicFromRows(topicName, rows) {
		if (!Array.isArray(rows) || rows.length === 0) return null;
		const topic = await this.#topics.byName(topicName);
		if (!topic) return null;
		const transcript = rows
			.map((e) => (e.role === "user" ? `the member said: ${e.text}` : e.role === "tool" ? `a tool answered: ${e.text}` : `you answered: ${e.text}`))
			.join("\n");
		const response = await this.#runtime.inference.complete({
			memberId: this.memberId,
			messages: [
				{ role: "system", content: SUMMARIZER_LAW },
				{ role: "user", content: `Topic name: ${JSON.stringify(topicName)}\n\nTranscript:\n${transcript}` },
			],
		});
		const parsed = this.#parseSummary(String(response?.text ?? ""));
		if (!parsed) return null;
		const titleChanged = (topic.title ?? topicName) !== parsed.title;
		await this.#topics.setFields(topic.id, {
			title: parsed.title,
			summary: parsed.summary,
			summarizedAt: new Date().toISOString(),
			summarizedSeq: rows[rows.length - 1].id,
		});
		this.invalidateCarry();
		this.#runtime.logLine(this.memberId, `summarized topic ${JSON.stringify(topicName)} (final state of ${rows.length} entries)`);
		if (titleChanged) this.#emitTopic({ type: "label-refresh", topic: topicName, session: rows[0]?.session ?? null });
		// The agent curates by default during summarization: the analysis
		// verdict the model rendered above (the keep-in-memory analysis)
		// lands through the curation seam — only durably-useful topics
		// promote, a no-verdict response never moves the flag, and the
		// manual-set guards hold — a member demote/retire is never
		// overridden (the guard's refusal here IS the guard working, never
		// a failure).
		try {
			if (parsed.keep === null) {
				this.#runtime.logLine(this.memberId, `the keep-in-memory analysis on ${JSON.stringify(topicName)} returned no verdict — the flag of record stays untouched`);
			} else {
				await this.agentCurate({ action: parsed.keep ? "remember" : "set-down", topic: topicName });
			}
		} catch {
			// The manual-set guard refused (already trailed with its reason
			// by the curation seam): the member's choice of record holds
			// across the cycle — that refusal IS the guard working.
			this.#runtime.logLine(this.memberId, `summarization curation skipped on ${JSON.stringify(topicName)} — the member's choice of record holds`);
		}
		return parsed;
	}

	#parseSummary(text) {
		// PORCH-285: one parse of record — the loop and the migration pass
		// read the SAME three-line verdict through the same parser.
		return parseTopicSummaryLines(text, { maxChars: this.#config.summaryCarryMaxChars });
	}

	// ——— the curation write paths (ac-1, ac-5) ————————————————————————

	/**
	 * The member's write: always allowed, protected by construction, and
	 * the tri-state record. `retire` requires no confirmation machinery —
	 * the member's own action IS the confirmation; `un-retire` rides here
	 * and nowhere else (no agent path exists).
	 * @returns {Promise<object>} the appended attribution record
	 */
	async memberCurate({ action, topic, at }) {
		const record = await this.#topics.ensure(topic);
		if (action === "remember") {
			await this.#topics.setFields(record.id, {
				keepInMemory: true,
				keepInMemoryManuallySet: true,
				...(record.deprecated ? { deprecated: false, deprecatedManuallySet: false } : {}),
			});
		} else if (action === "set-down") {
			if (record.deprecated) {
				throw new Error(`Topic ${JSON.stringify(topic)} is retired — only the member can return it first (un-retire), then set it down.`);
			}
			await this.#topics.setFields(record.id, { keepInMemory: false, keepInMemoryManuallySet: true });
		} else if (action === "retire") {
			await this.#topics.setFields(record.id, {
				deprecated: true,
				deprecatedManuallySet: true,
				keepInMemory: false,
				pendingDeprecation: false,
			});
		} else if (action === "un-retire") {
			await this.#topics.setFields(record.id, {
				deprecated: false,
				deprecatedManuallySet: false,
				pendingDeprecation: false,
			});
		} else {
			throw new TypeError(`memberCurate: action ${JSON.stringify(action)} is not a curation action of record`);
		}
		this.invalidateCarry();
		return this.#memory.curate({ action, topic, actor: "member", at });
	}

	/**
	 * The agent's promote/demote: refuses while the manual-set guard holds
	 * (the member took a position — both directions), refuses on a retired
	 * topic (un-deprecation is member-only), and appends an attributed
	 * record when it lands. Legacy member records keep their protection.
	 * @returns {Promise<object>}
	 */
	async agentCurate({ action, topic, at }) {
		const record = await this.#topics.ensure(topic);
		if (record.deprecated) {
			const refusal = `Topic ${JSON.stringify(topic)} is retired — returning it is the member's choice, never yours.`;
			this.#runtime.logRefusal({ kind: "curation", memberId: this.memberId, topic, action, reason: refusal });
			throw new Error(refusal);
		}
		const promoted = action === "remember";
		if (!promoted && action !== "set-down") {
			throw new TypeError(`agentCurate: action ${JSON.stringify(action)} is not an agent curation action`);
		}
		if (record.keepInMemoryManuallySet) {
			const refusal = `Topic ${JSON.stringify(topic)} carries the member's own choice of record — agent curation never overrides it.`;
			this.#runtime.logRefusal({ kind: "curation", memberId: this.memberId, topic, action, reason: refusal });
			throw new Error(refusal);
		}
		if ((await this.#memory.curationRecords()).some((r) => r.actor === "member" && r.topic === topic)) {
			const refusal = `Topic ${JSON.stringify(topic)} carries the member's own curation record — agent curation never overrides it.`;
			this.#runtime.logRefusal({ kind: "curation", memberId: this.memberId, topic, action, reason: refusal });
			throw new Error(refusal);
		}
		await this.#topics.setFields(record.id, { keepInMemory: promoted });
		this.invalidateCarry();
		return this.#memory.curate({ action: promoted ? "remember" : "set-down", topic, actor: "agent", at });
	}

	/**
	 * The agent's deprecation ask (the runtime's ask-first rule). Never a
	 * direct retraction: the write only marks pendingDeprecation; the
	 * dedeprecation-of-record lands ONLY through the member's retire path.
	 * While the member's retirement holds (deprecatedManuallySet) this is
	 * refused flat.
	 * @returns {Promise<{pending: true, topic: string}>}
	 */
	async agentDeprecate({ topic }) {
		const record = await this.#topics.ensure(topic);
		if (record.deprecatedManuallySet || record.deprecated) {
			const refusal = `Topic ${JSON.stringify(topic)} is already retired — un-retiring it is the member's choice, never yours.`;
			this.#runtime.logRefusal({ kind: "curation", memberId: this.memberId, topic, action: "deprecate", reason: refusal });
			throw new Error(refusal);
		}
		await this.#topics.setFields(record.id, { pendingDeprecation: true });
		this.#runtime.logLine(this.memberId, `deprecation ask recorded for ${JSON.stringify(topic)} — awaiting the member's confirmation`);
		return { pending: true, topic };
	}

	// ——— the memory tool family (ac-4, ac-6) ————————————————————————————

	/**
	 * The retrieval family's own rows (PORCH-314): a prior retrieval tool
	 * result never rides the next one's output. Each successful recall used
	 * to feed every later recall (self-amplification: the recorded rereads
	 * of s000008-87867819 grew 4.77 MB → 10.2 MB → 22.38 MB serialized
	 * until the write died against the storage seam's bound), and the
	 * family's own words are the amplifying cargo by construction. Every
	 * other role (member, agent) carries on; the record itself is untouched
	 * — the exclusion is the retrieval family's read projection only.
	 * @type {ReadonlySet<string>}
	 */
	static #RETRIEVAL_TOOLS = new Set(["get_topic_messages", "search_session_messages", "get_session_messages", "search_conversations"]);

	/** Whether one stream row is a retrieval-family row the family omits from its own outputs. */
	static #isRetrievalRow(row) {
		return row.role === "tool" && MemoryEngine.#RETRIEVAL_TOOLS.has(String(row.tool ?? ""));
	}

	/**
	 * Execute one memory tool against the agent's own stream. The loop
	 * dispatches here BEFORE the registry seam: memory tools never resolve
	 * member-derived authority, never run delegation checks, and never land
	 * audit rows — they are the agent's own operations. Refusals throw
	 * plain-language errors the loop records as the tool outcome.
	 * @returns {Promise<unknown>}
	 */
	async executeMemoryTool(name, args, { session }) {
		switch (name) {
			case "get_topic_messages": return this.#getTopicMessages(args);
			case "search_session_messages": return this.#searchSessionMessages(args, session);
			case "get_session_messages": return this.#getSessionMessages(args, session);
			case "search_conversations": return this.#searchConversations(args, session);
			case "manage_topic_memory": return this.#manageTopicMemory(args);
			case "notes": return this.#topicNotes(args, session);
			case "important_info": return this.#importantInfo(args);
			default: throw new Error(`no memory tool registered under ${JSON.stringify(name)}`);
		}
	}

	/**
	 * The retrieval family's session resolution: a retrieval call without an
	 * explicit session reads the conversation the turn is happening in —
	 * the loop always passes its own session.
	 */
	async #resolveSessionFor(session) {
		const sid = typeof session === "string" && session.trim() ? session : "default";
		return sid;
	}

	async #getTopicMessages(args) {
		assertArgs(args, { topicId: "string" });
		const topic = await this.#topics.get(args.topicId.trim());
		if (!topic) throw new Error(`No topic carries the [${args.topicId}] id — the [Memory] section and topic lines carry valid ids.`);
		// PORCH-314: the family's own prior rows never ride the recall.
		const rows = (await this.#memory.byTopic(topic.name)).filter((e) => e.role !== "curation" && !MemoryEngine.#isRetrievalRow(e));
		return {
			topic: { id: topic.id, name: topic.name, title: topic.title ?? topic.name, summary: topic.summary ?? null, deprecated: Boolean(topic.deprecated) },
			messages: rows.map((e) => ({ role: e.role, text: e.text, at: e.at, session: e.session })),
		};
	}

	async #searchSessionMessages(args, session) {
		assertArgs(args, { query: "string", sessionId: "optional-string" });
		const sid = await this.#resolveSessionFor(args.sessionId || session);
		const needle = args.query.toLowerCase();
		// PORCH-314: the family's own prior rows never ride the search.
		const rows = (await this.#memory.bySession(sid)).filter((e) => e.text.toLowerCase().includes(needle) && !MemoryEngine.#isRetrievalRow(e));
		const groups = [];
		for (const row of rows) {
			let group = groups.find((g) => g.topic === row.topic);
			if (!group) {
				const topic = await this.#topics.byName(row.topic);
				group = { topicId: topic?.id ?? null, topic: row.topic, matches: [] };
				groups.push(group);
			}
			group.matches.push({ role: row.role, text: row.text, at: row.at });
		}
		return { session: sid, matches: groups, total: rows.length };
	}

	async #getSessionMessages(args, session) {
		assertArgs(args, { sessionId: "optional-string" });
		const sid = await this.#resolveSessionFor(args.sessionId || session);
		// PORCH-314: the family's own prior rows never ride the recall —
		// the recorded trigger of s000008-87867819 was exactly this
		// self-feeding reread shape (each recall's 4.77 MB / 10.2 MB output
		// re-entered the next, until one serialized ~22.38 MB and the
		// record write died at the driver's 17 MiB common buffer).
		const rows = (await this.#memory.bySession(sid)).filter((e) => !MemoryEngine.#isRetrievalRow(e));
		const groups = [];
		for (const row of rows) {
			let group = groups.find((g) => g.topic === row.topic);
			if (!group) {
				const topic = await this.#topics.byName(row.topic);
				group = { topicId: topic?.id ?? null, topic: row.topic, title: topic?.title ?? row.topic, summary: topic?.summary ?? null, messages: [] };
				groups.push(group);
			}
			group.messages.push({ role: row.role, text: row.text, at: row.at });
		}
		return { session: sid, topics: groups };
	}

	/**
	 * The cross-conversation search (PORCH-315): one substring pass over the
	 * member's own ENTIRE stream — every conversation on record, not just
	 * the one the turn runs in — composed from the runtime's search
	 * primitives (a single memory.all() read partitioned by conversation,
	 * the sessions roster supplying each conversation's label), never a
	 * bespoke index and never a parallel store: member-own-store-only and
	 * zero egress by construction. Each matched conversation returns its id
	 * of record and the member's label for it, and each topic group its
	 * [topicId], so the member can open the real source and a follow-up
	 * get_session_messages / get_topic_messages can pull the thread in
	 * full. The call lands one member-scoped audit row with agent
	 * attribution (the SessionsStore's own audit family, the PORCH-302
	 * precedent — the runtime's only audit surface). An untouched stream
	 * returns the honest empty shape — nothing is ever composed.
	 * @returns {Promise<{query: string, conversations: object[], total: number}>}
	 */
	async #searchConversations(args, session) {
		assertArgs(args, { query: "string" });
		const acting = await this.#resolveSessionFor(session);
		const needle = args.query.toLowerCase();
		const roster = await this.#sessions.list();
		const matches = new Map();
		let matched = 0;
		for (const row of await this.#memory.all()) {
			// PORCH-314: the family's own prior rows never ride the search.
			if (row.role === "curation" || MemoryEngine.#isRetrievalRow(row) || !row.text.toLowerCase().includes(needle)) continue;
			const sid = row.session ?? SESSION_DEFAULT;
			let group = matches.get(sid);
			if (!group) {
				const record = await this.#sessions.get(sid);
				group = { sessionId: sid, label: record?.label ?? null, current: sid === acting, topics: [], total: 0 };
				matches.set(sid, group);
			}
			let topic = group.topics.find((t) => t.topic === row.topic);
			if (!topic) {
				const record = await this.#topics.byName(row.topic);
				topic = { topicId: record?.id ?? null, topic: row.topic, title: record?.title ?? row.topic, matches: [] };
				group.topics.push(topic);
			}
			topic.matches.push({ role: row.role, text: row.text, at: row.at });
			group.total += 1;
			matched += 1;
		}
		// Recent-first, the roster's own listing order of record; a
		// conversation with no roster row (never touched since creation)
		// trails by its id alone.
		const byId = new Map(roster.map((s) => [s.id, s]));
		const conversations = [...matches.values()].sort(
			(a, b) =>
				String(byId.get(b.sessionId)?.updatedAt ?? "").localeCompare(String(byId.get(a.sessionId)?.updatedAt ?? "")) ||
				String(b.sessionId).localeCompare(String(a.sessionId)),
		);
		for (const group of conversations) group.topics.sort((a, b) => a.topic.localeCompare(b.topic));
		await this.#sessions.auditConversationSearch({ conversation: acting, query: args.query, matched, conversations: conversations.length });
		return { query: args.query, conversations, total: matched };
	}

	async #manageTopicMemory(args) {
		assertArgs(args, { action: "string", topicId: "optional-string", topic: "optional-string" });
		const topicName =
			args.topic?.trim() ||
			(typeof args.topicId === "string" ? (await this.#topics.get(args.topicId.trim()))?.name : undefined);
		if (!topicName) throw new Error("Name the topic to manage — a curation action names a real topic (topic or topicId).");
		switch (args.action) {
			case "promote": return this.agentCurate({ action: "remember", topic: topicName });
			case "demote": return this.agentCurate({ action: "set-down", topic: topicName });
			case "deprecate": return this.agentDeprecate({ topic: topicName });
			case "un-retire":
				throw new Error("Only the member can return a retired topic — there is no agent path for un-retirement.");
			default:
				throw new TypeError(`manage_topic_memory: action ${JSON.stringify(args.action)} must be promote, demote, or deprecate`);
		}
	}

	async #topicNotes(args, session) {
		assertArgs(args, { mode: "string", topicId: "optional-string", topic: "optional-string", noteId: "optional-string", text: "optional-string" });
		if (!["set", "read", "update"].includes(args.mode)) {
			throw new TypeError(`notes: mode ${JSON.stringify(args.mode)} must be set, read, or update`);
		}
		const topicName =
			args.topic?.trim() ||
			(typeof args.topicId === "string" ? (await this.#topics.get(args.topicId.trim()))?.name : undefined) ||
			(await this.activeTopicName(await this.#resolveSessionFor(session)));
		if (!topicName) throw new Error("A note names a topic — pass the topic or its [id] from the [Memory] section.");
		// PORCH-300: the notes keys compose from the record's name of
		// record — the charset gate normalized the write, the keys ride
		// the normalized form.
		const safeTopic = (await this.#topics.ensure(topicName));
		const keyTopic = safeTopic.name;
		if (args.mode === "set") {
			assertArgs(args, { text: "string" });
			assertNoteTextFreeOfPixels(args.text);
			const note = { id: `n-${randomUUID().slice(0, 8)}`, topic: keyTopic, text: args.text, at: new Date().toISOString() };
			await this.#notes.set(`note:${keyTopic}:${note.id}`, note);
			return { set: note };
		}
		if (args.mode === "update") {
			assertArgs(args, { noteId: "string", text: "string" });
			assertNoteTextFreeOfPixels(args.text);
			const key = `note:${keyTopic}:${args.noteId}`;
			const existing = await this.#notes.get(key);
			if (!existing) throw new Error(`No note carries id ${JSON.stringify(args.noteId)} on topic ${JSON.stringify(keyTopic)} — read first to list the notes of record.`);
			existing.text = args.text;
			existing.updatedAt = new Date().toISOString();
			await this.#notes.set(key, existing);
			return { updated: existing };
		}
		const rows = (await this.#notes.list(`note:${keyTopic}:`)).map((r) => r.value);
		return { notes: rows };
	}

	async #importantInfo(args) {
		assertArgs(args, { mode: "string", key: "optional-string", value: "optional-string" });
		if (!["set", "get", "list"].includes(args.mode)) {
			throw new TypeError(`important_info: mode ${JSON.stringify(args.mode)} must be set, get, or list`);
		}
		if (args.mode === "set") {
			assertArgs(args, { key: "string", value: "string" });
			const row = { key: args.key, value: args.value, at: new Date().toISOString() };
			await this.#facts.set(`fact:${args.key}`, row);
			return { set: { key: args.key } };
		}
		if (args.mode === "get") {
			assertArgs(args, { key: "string" });
			const row = await this.#facts.get(`fact:${args.key}`);
			if (!row) throw new Error(`No important info carries the key ${JSON.stringify(args.key)} — call list first to see what is on record.`);
			return { fact: row };
		}
		const rows = (await this.#facts.list("fact:")).map((r) => r.value);
		return { facts: rows };
	}
}
