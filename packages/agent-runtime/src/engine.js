// engine.js — the driftless memory architecture (PORCH-178, MC-I-064).
//
// Three mechanisms of record, built on the runtime's own stores — no
// parallel memory store anywhere:
//
//   1. JIT topic summarization — debounced, idempotent, with the 5-entry
//      floor. Triggers of record: a drift fork, a manual new topic, the
//      always-on per-turn drift cycle, and session exit. Summarization
//      regenerates the topic's title, summary, and (via the curation law)
//      its memory flag from the topic's history — the refreshed entry
//      reflects the conversation's final state, never a stale snapshot —
//      and never overrides a member-set flag (the manual-set guards).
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
// The memory tool family (get_topic_messages, search_session_messages,
// get_session_messages, manage_topic_memory, notes, important_info)
// executes HERE, against the agent's own stream — never through the
// runtime's registry, the delegation checks, or any audit machinery: the
// agent's memory is its own operations.

import { randomUUID } from "node:crypto";

/** The memory tool names of record — re-exported from memory-tools.js. */
export { MEMORY_TOOL_NAMES } from "./memory-tools.js";

/** Engine configuration of record — every timing overridable for tests. */
export const ENGINE_DEFAULTS = Object.freeze({
	/** Entries riding in full as the bounded trailing window (FIFO). */
	windowSize: 60,
	/** The 5-turn floor: summarization never fires below this many topic entries. */
	floor: 5,
	/** Minimum settled turns between drift checks on one session. */
	driftAfterTurns: 4,
	/** Wall-clock debounce between drift checks on one session (ms). */
	driftDebounceMs: 120_000,
	/** Wall-clock debounce window coalescing summarization jobs (ms). */
	summarizeDebounceMs: 5_000,
	/** The identity scope's org segment when the hub injects none. */
	orgId: "porchlight",
	/** The always-on drift cycle — the per-settled-turn check. */
	driftEnabled: true,
});

const SUMMARIZER_LAW =
	"You write a topic's title and running summary for a family agent's memory. Reply with exactly two labeled lines and nothing else. " +
	"TITLE: a plain-language title of three to six everyday words. " +
	"SUMMARY: one short plain-language paragraph capturing where the conversation stands — its final state, decisions, and open threads — never a running narration.";

const DRIFT_LAW =
	"You watch a family conversation for topic drift. The conversation has a current topic (its title and summary below). " +
	"Read the member's latest message. If it stays on the current topic's subject, reply exactly: STAY. " +
	"If it has moved to a different subject, reply exactly: DRIFT: <a fresh plain-language topic name of three to six everyday words>. No other text.";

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
			for (const topic of remembered.sort((a, b) => a.name.localeCompare(b.name))) {
				lines.push(`- [${topic.id}] ${topic.title ?? topic.name} — ${topic.summary ?? "(no summary yet)"}`);
			}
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

	/** Invalidate the carry cache — every curation and summarization write calls this. */
	invalidateCarry() {
		this.#carryCache = null;
	}

	// ——— context assembly (ac-3, ac-7) —————————————————————————————————

	/**
	 * The turn's context of record: SOUL injection, the [Memory] section
	 * (carry-forward + the session's prior topics as summaries, topicId
	 * kept for lookup), and the bounded active window in full. The prefix
	 * never carries raw full history — the store keeps every word and the
	 * retrieval tools pull it on demand.
	 * @returns {Promise<{ system: string, window: object[], dropped: number }>}
	 */
	async assemble({ session, notes = [] }) {
		const sid = session ?? "default";
		const sessionRows = await this.#memory.bySession(sid);
		const window = sessionRows.slice(-this.#config.windowSize);
		const dropped = Math.max(0, sessionRows.length - window.length);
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

		const system = [soul, ...blocks].join("\n\n");
		return {
			system,
			// PORCH-181: a tool entry's name and argument payload ride the
			// window row, so the inference seam's wire projection can
			// re-enter tool results in the provider's exact call/result
			// shape (assistant tool_calls + tool messages) — never a
			// malformed bare string the provider refuses.
			window: window.map((e) => ({
				role: e.role === "agent" ? "assistant" : e.role,
				content: e.text,
				...(e.tool ? { tool: e.tool } : {}),
				...(e.args !== undefined ? { args: e.args } : {}),
			})),
			dropped,
		};
	}

	/**
	 * The session's prior topics as summaries (the active window's dropped
	 * prefix rides as title + summary + topicId, never raw entries).
	 * @returns {Promise<string[]>}
	 */
	async #sessionSummaries(session, activeName) {
		const rows = await this.#memory.bySession(session);
		const names = [...new Set(rows.map((e) => e.topic))];
		const prior = [];
		for (const name of names) {
			if (name === activeName) continue;
			const topic = await this.#topics.byName(name);
			if (!topic) continue;
			prior.push(`- [${topic.id}] ${topic.title ?? topic.name} — ${topic.summary ?? "(no summary yet)"}`);
		}
		return prior.sort();
	}

	// ——— topic boundaries + the always-on drift cycle (ac-2) ————————————

	#driftBook = new Map(); // session → { turns: number, lastAt: number }

	/**
	 * The session's active topic: the pointer when the session record is
	 * registered, else the latest appended topic (the default
	 * standing-conversation derivation).
	 * @returns {Promise<string>}
	 */
	async activeTopicName(session) {
		const record = await this.#sessions.get(session);
		if (record?.activeTopic) return record.activeTopic;
		const rows = await this.#memory.bySession(session);
		return rows.length > 0 ? rows[rows.length - 1].topic : "general";
	}

	/**
	 * Resolve the topic this turn appends into. An explicit topic that
	 * differs from the active one is a manual new topic (the member's
	 * "New topic" affordance rides the runtime's flow): the boundary moves,
	 * and the outgoing topic enters the summarization pipeline (trigger:
	 * manual new topic).
	 * @returns {Promise<{ topic: string, boundary: boolean }>}
	 */
	async resolveTopic({ session, explicitTopic }) {
		const current = await this.activeTopicName(session);
		if (typeof explicitTopic === "string" && explicitTopic.trim() && explicitTopic !== current) {
			const record = await this.#sessions.setActiveTopic(session, explicitTopic);
			if (record && record.activeTopic === explicitTopic) {
				this.#runtime.logLine(this.memberId, `topic boundary: ${JSON.stringify(current)} → ${JSON.stringify(explicitTopic)} (manual)`);
				await this.scheduleSummarize({ topic: current, reason: "manual-new-topic" });
			}
			return { topic: explicitTopic, boundary: Boolean(record) };
		}
		return { topic: current, boundary: false };
	}

	/**
	 * The always-on drift cycle, fired after every settled turn
	 * (fire-and-forget by the loop — a failure lands on the runtime's trail,
	 * never on the settled turn). Debounced per session by both turns and
	 * wall clock. On drift: the silent fork — a new topic becomes the
	 * active pointer and the outgoing topic enters the summarization
	 * pipeline (trigger: drift fork). Either way, the active topic's fresh
	 * growth (≥ floor entries beyond the last summary) enters the
	 * summarization pipeline (trigger: the always-on drift cycle's refresh).
	 * @returns {Promise<void>}
	 */
	async driftCycle({ session }) {
		if (this.#config.driftEnabled === false) return;
		const book = this.#driftBook.get(session) ?? { turns: 0, lastAt: 0 };
		book.turns += 1;
		this.#driftBook.set(session, book);
		const now = Date.now();
		if (book.turns < this.#config.driftAfterTurns || now - book.lastAt < this.#config.driftDebounceMs) return;
		book.lastAt = now;

		const topicName = await this.activeTopicName(session);
		await this.#detectDrift({ session, topicName });
		await this.#refreshIfGrown(await this.activeTopicName(session), "drift-cycle");
	}

	/** The fork path: move the boundary, never rewrite an entry. */
	async #detectDrift({ session, topicName }) {
		const rows = (await this.#memory.bySession(session)).filter((e) => e.role === "user").slice(-6);
		if (rows.length === 0) return;
		const topic = await this.#topics.byName(topicName);
		try {
			const response = await this.#runtime.inference.complete({
				memberId: this.memberId,
				messages: [
					{ role: "system", content: DRIFT_LAW },
					{
						role: "user",
						content:
							`Current topic: ${JSON.stringify(topicName)}; title: ${JSON.stringify(topic?.title ?? topicName)}; summary: ${JSON.stringify(topic?.summary ?? "(none yet)")}\n` +
							`The member's latest message: ${JSON.stringify(rows[rows.length - 1]?.text ?? "")}`,
					},
				],
			});
			const drifted = /(^|\n)DRIFT:\s*(.+)/.exec(String(response?.text ?? ""));
			if (!drifted) {
				this.#runtime.logLine(this.memberId, `drift check: stayed on ${JSON.stringify(topicName)}`);
				return;
			}
			const next = (await this.#uniqueTopicName(drifted[2].trim().slice(0, 80))) || `New topic ${randomUUID().slice(0, 4)}`;
			await this.#sessions.setActiveTopic(session, next);
			this.#runtime.logLine(this.memberId, `drift fork: ${JSON.stringify(topicName)} → ${JSON.stringify(next)} (silent)`);
			await this.scheduleSummarize({ topic: topicName, reason: "drift-fork" });
		} catch (failure) {
			this.#runtime.logLine(this.memberId, `drift check skipped: ${failure?.message ?? "unknown failure"}`);
		}
	}

	/** A generated topic name that does not collide with an existing topic. */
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
	 * away). The session's touched topics enter the summarization pipeline
	 * (trigger: session-exit) so each carries its final state afterward.
	 * @returns {Promise<void>}
	 */
	async exitSession(session) {
		const names = [...new Set((await this.#memory.bySession(session)).map((e) => e.topic))];
		for (const name of names) await this.scheduleSummarize({ topic: name, reason: "session-exit" });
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
			if (!parsed) {
				this.#runtime.logLine(this.memberId, `summarization response unparseable — the topic's summary of record stays: ${JSON.stringify(topicName)}`);
				return;
			}
			await this.#topics.setFields(topic.id, {
				title: parsed.title,
				summary: parsed.summary,
				summarizedAt: new Date().toISOString(),
				summarizedSeq: rows[rows.length - 1].id,
			});
			this.invalidateCarry();
			this.#runtime.logLine(this.memberId, `summarized topic ${JSON.stringify(topicName)} (final state of ${rows.length} entries)`);
			// The agent curates by default during summarization: the memory
			// flag follows the curation law, and the manual-set guards hold —
			// a member demote/retire is never overridden (the guard's refusal
			// here IS the guard working, never a failure).
			try {
				await this.agentCurate({ action: "remember", topic: topicName });
			} catch {
				// The manual-set guard refused (already trailed with its reason
				// by the curation seam): the member's choice of record holds
				// across the cycle — that refusal IS the guard working.
				this.#runtime.logLine(this.memberId, `summarization curation skipped on ${JSON.stringify(topicName)} — the member's choice of record holds`);
			}
		} catch (failure) {
			this.#runtime.logLine(this.memberId, `summarization failed for ${JSON.stringify(topicName)}: ${failure?.message ?? "unknown failure"} — nothing rewritten`);
		}
	}

	#parseSummary(text) {
		const title = /^\s*TITLE:\s*(.+)$/im.exec(text);
		const summary = /^\s*SUMMARY:\s*(.+)$/im.exec(text);
		if (!title || !summary) return null;
		return { title: title[1].trim().slice(0, 120), summary: summary[1].trim().slice(0, 2000) };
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
		const rows = (await this.#memory.byTopic(topic.name)).filter((e) => e.role !== "curation");
		return {
			topic: { id: topic.id, name: topic.name, title: topic.title ?? topic.name, summary: topic.summary ?? null, deprecated: Boolean(topic.deprecated) },
			messages: rows.map((e) => ({ role: e.role, text: e.text, at: e.at, session: e.session })),
		};
	}

	async #searchSessionMessages(args, session) {
		assertArgs(args, { query: "string", sessionId: "optional-string" });
		const sid = await this.#resolveSessionFor(args.sessionId || session);
		const needle = args.query.toLowerCase();
		const rows = (await this.#memory.bySession(sid)).filter((e) => e.text.toLowerCase().includes(needle));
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
		const rows = await this.#memory.bySession(sid);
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
		await this.#topics.ensure(topicName);
		if (args.mode === "set") {
			assertArgs(args, { text: "string" });
			const note = { id: `n-${randomUUID().slice(0, 8)}`, topic: topicName, text: args.text, at: new Date().toISOString() };
			await this.#notes.set(`note:${topicName}:${note.id}`, note);
			return { set: note };
		}
		if (args.mode === "update") {
			assertArgs(args, { noteId: "string", text: "string" });
			const key = `note:${topicName}:${args.noteId}`;
			const existing = await this.#notes.get(key);
			if (!existing) throw new Error(`No note carries id ${JSON.stringify(args.noteId)} on topic ${JSON.stringify(topicName)} — read first to list the notes of record.`);
			existing.text = args.text;
			existing.updatedAt = new Date().toISOString();
			await this.#notes.set(key, existing);
			return { updated: existing };
		}
		const rows = (await this.#notes.list(`note:${topicName}:`)).map((r) => r.value);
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
