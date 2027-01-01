// memory.js — the per-member memory stream (PORCH-147).
//
// One append-only interaction stream per member: every entry carries the
// member identity by construction (the underlying store is bound to the
// member's namespace), plus role, text, topic, timestamp, and the session
// (conversation, PORCH-172) the entry belongs to. Roles of record: "user",
// "agent", "tool".
//
// SESSION_DEFAULT is the member's standing conversation of record: entries
// appended without an explicit session tag belong to it. Reads coalesce —
// an entry with no stored tag reads as the default session — so the
// pre-existing single-pane history renders under the same one store, nothing
// migrated, nothing rewritten. The drift pipeline's relocation (PORCH-183)
// is the engine's owned write: relocate() moves exactly the bleed-over rows
// the scan-back decision re-homed, rewriting their topic field only.

/**
 * The member's default (standing) conversation id of record — the single
 * pane's conversation, pre-session history included.
 */
export const SESSION_DEFAULT = "default";

/**
 * @typedef {object} MemoryEntry
 * @property {string} id
 * @property {string} role   "user" | "agent" | "tool"
 * @property {string} text
 * @property {string} topic
 * @property {string} at     ISO 8601
 * @property {string} [tool] tool name for role "tool"
 * @property {string} [session] the conversation (runtime session) the
 *   entry belongs to — always set on append (default SESSION_DEFAULT);
 *   the pre-session single-pane entries carry no tag and read as default.
 * @property {{ session: string, entry: string }} [origin] fork provenance:
 *   the parent session and the PARENT entry this copy was carried from
 *   (present only on forked-in copies).
 * @property {"remember"|"set-down"} [action] curation rows only
 *   (role "curation", PORCH-173): what the memory-management record did.
 * @property {"member"|"agent"} [actor] curation rows only: whose
 *   choice of record landed this curation — member choices are protected
 *   from agent curation; the full-history view renders the attribution.
 * @property {{ source: string, ref: string }} [automationAttribution]
 *   the delivered automation post's attribution of record (PORCH-242):
 *   the write the automation made into this conversation, never the
 *   agent's or a member's own voice.
 *
 * Curation rows carry no session tag: they are member-level management
 * records, never a conversation's turns (bySession/recent exclude them;
 * all() and byTopic keep them — nothing hidden).
 */

const ALLOWED_ROLES = new Set(["user", "agent", "tool"]);

/**
 * PORCH-173: the curation actions of record. A curation entry is stream
 * content (the module- or loop-side write of "the agent remembers this
 * topic", member or agent), never a separate store: `remember` carries the
 * topic into every later conversation's context, `set-down` stops the
 * carry — the full history keeps every word either way, so management
 * never deletes history.
 *
 * PORCH-178 rides the runtime's tri-state (MC-I-064): the topic record's
 * curation fields (topics.js) are the state of record; these records are
 * the attribution trail of every state write. `retire` lands a manual
 * deprecation (member confirmation is inherent — the member's own write);
 * `un-retire` returns it, and is member-only by design: no agent path
 * appends it, ever.
 */
const CURATION_ACTIONS = new Set(["remember", "set-down", "retire", "un-retire"]);
const CURATION_ACTORS = new Set(["member", "agent"]);

export class MemoryStream {
	/**
	 * @param {{ store: import("./store.js").MemberStore, topics: import("./topics.js").TopicsStore }} opts
	 */
	constructor({ store, topics }) {
		this.#store = store;
		this.#topics = topics;
	}

	#store;
	#topics;
	// PORCH-236: the member's stream appends serialize on this chain. Member
	// conversations now run in parallel (per-conversation connections), so
	// two turns of one member may append concurrently — the seq counter is
	// a read-modify-write and the entry id minting must never interleave,
	// or two entries mint the same id and one is silently lost. The chain
	// is the stream's own guarantee (per-member, PORCH-178): entries land
	// one at a time, ids stay unique, ordering stays the appends' own.
	#appendChain = Promise.resolve();

	/** @returns {Promise<T>} the next exclusive link in the append chain */
	#chained(task) {
		const run = this.#appendChain.then(task, task);
		this.#appendChain = run.then(() => {}, () => {});
		return run;
	}

	async #nextSeq() {
		const current = await this.#store.get("seq");
		const seq = (typeof current === "number" ? current : 0) + 1;
		await this.#store.set("seq", seq);
		return seq;
	}

	/**
	 * Append one interaction to the member's stream; counts it on its topic.
	 * `session` names the conversation the entry belongs to (PORCH-172;
	 * default SESSION_DEFAULT). `origin` records fork provenance on the
	 * appended COPY (the parent session and parent entry) — the append of a
	 * fork, never a rewrite of an existing entry. `count: false` skips the
	 * topic count (a fork copy rides its parent's already-counted topic).
	 * Appends serialize on the stream's chain (PORCH-236): parallel member
	 * turns share this stream, and the append is its atomic unit.
	 * @returns {Promise<MemoryEntry>}
	 */
	async append({ role, text, topic = "general", at, tool, args, events, session, origin, automationAttribution, wakeAttribution, count = true }) {
		if (!ALLOWED_ROLES.has(role)) {
			throw new TypeError(`MemoryStream.append: role ${JSON.stringify(role)} not in ${[...ALLOWED_ROLES].join(", ")}`);
		}
		if (typeof text !== "string") {
			throw new TypeError("MemoryStream.append: text must be a string");
		}
		if (automationAttribution !== undefined && !(automationAttribution
			&& typeof automationAttribution === "object"
			&& typeof automationAttribution.source === "string" && automationAttribution.source.trim().length > 0
			&& typeof automationAttribution.ref === "string" && automationAttribution.ref.trim().length > 0)) {
			throw new TypeError("MemoryStream.append: automationAttribution carries its source and ref when present");
		}
		if (wakeAttribution !== undefined && !(wakeAttribution
			&& typeof wakeAttribution === "object"
			&& typeof wakeAttribution.source === "string" && wakeAttribution.source.trim().length > 0
			&& typeof wakeAttribution.ref === "string" && wakeAttribution.ref.trim().length > 0)) {
			throw new TypeError("MemoryStream.append: wakeAttribution carries its source and ref when present");
		}
		return this.#chained(() => this.#appendLocked({ role, text, topic, at, tool, args, events, session, origin, automationAttribution, wakeAttribution, count }));
	}

	/** The append body under the chain's exclusive link. */
	async #appendLocked({ role, text, topic = "general", at, tool, args, events, session, origin, automationAttribution, wakeAttribution, count = true }) {
		const sid = normalizeSession(session);
		const seq = await this.#nextSeq();
		const entry = {
			id: `e${String(seq).padStart(9, "0")}`,
			role,
			text,
			topic,
			at: (at ? new Date(at) : new Date()).toISOString(),
			session: sid,
			...(isOrigin(origin) ? { origin } : {}),
			// PORCH-181: the tool entry carries the call's argument payload
			// beside its outcome, so the wire projection re-enters a tool
			// result into the provider's context exactly as it was called.
			...(role === "tool"
				? { tool: String(tool ?? "unknown"), ...(args !== undefined && args !== null ? { args } : {}) }
				: {}),
			// PORCH-181: the activity family of record persists on the
			// turn's final agent entry — thinking, tool_call_start/end,
			// provider_retry, turn_end — durable, never only live.
			...(role === "agent" && Array.isArray(events) && events.length > 0
				? { events: events.map((row) => ({ ...row })) }
				: {}),
			// The automation-attribution passthrough (PORCH-242): the
			// delivered automation post appended into a conversation carries
			// its attribution of record on the entry — the presentation that
			// keeps platform output from ever reading as the agent's or a
			// member's own voice. Present only when the writer carries it.
			...(automationAttribution
				? { automationAttribution: { source: String(automationAttribution.source), ref: String(automationAttribution.ref) } }
				: {}),
			// PORCH-340: the qualifying wake post's attribution of record — the
			// heartbeat pass the delivery machinery composed this post from
			// (source "agent-heartbeat", ref the wake id). Machinery provenance
			// only; the entry's text is family copy spoken on the agent's own
			// watch.
			...(wakeAttribution
				? { wakeAttribution: { source: String(wakeAttribution.source), ref: String(wakeAttribution.ref) } }
				: {}),
		};
		await this.#store.set(`entry:${entry.id}`, entry);
		if (count !== false) {
			const t = await this.#topics.ensure(topic);
			await this.#topics.touch(t.id);
		}
		return entry;
	}

	/**
	 * The most recent n entries, chronological. Curation records are
	 * memory-management rows, not conversation turns — they never ride the
	 * recent-conversation window (PORCH-173).
	 * @returns {Promise<MemoryEntry[]>}
	 */
	async recent(n = 20) {
		const all = await this.all();
		return all.filter((e) => e.role !== "curation").slice(-n);
	}

	/** @returns {Promise<MemoryEntry[]>} the whole member stream, chronological */
	async all() {
		const rows = await this.#store.list("entry:");
		return rows
			.map((r) => r.value)
			.sort((a, b) => String(a.id).localeCompare(String(b.id)));
	}

	/**
	 * Entries of one topic.
	 * @returns {Promise<MemoryEntry[]>}
	 */
	async byTopic(topic) {
		if (typeof topic !== "string" || !topic) {
			throw new TypeError("MemoryStream.byTopic: topic string required");
		}
		return (await this.all()).filter((e) => e.topic === topic);
	}

	/**
	 * Entries of one conversation (PORCH-172). Untagged pre-session entries
	 * coalesce into SESSION_DEFAULT — the same one stream, read by session.
	 * Curation records (PORCH-173) are member-level memory-management rows,
	 * never a conversation's turns, and never ride any session read.
	 * @returns {Promise<MemoryEntry[]>}
	 */
	async bySession(session) {
		const sid = normalizeSession(session);
		return (await this.all()).filter((e) => e.role !== "curation" && (e.session ?? SESSION_DEFAULT) === sid);
	}

	/**
	 * Every curation record of the member, chronological (PORCH-173).
	 * @returns {Promise<MemoryEntry[]>}
	 */
	async curationRecords() {
		return (await this.all()).filter((e) => e.role === "curation");
	}

	/**
	 * The curation state of record per topic: the LATEST record wins (a
	 * set-down after a remember stops the carry; a member record after an
	 * agent one overrides it). Full history keeps every word regardless —
	 * the stream is append-only, nothing summarized, nothing destroyed.
	 * @returns {Promise<Map<string, MemoryEntry>>} topic name → latest curation record
	 */
	async curationState() {
		const state = new Map();
		for (const record of await this.curationRecords()) {
			state.set(record.topic, record);
		}
		return state;
	}

	/**
	 * Append one curation record (PORCH-173): the "agent remembers this
	 * topic" write of record — the member's or the agent's, never a third
	 * actor, never a history edit. The record is stream content: it rides
	 * `all()` (the honest view renders it with its attribution) and is
	 * excluded from conversation reads (it is not a turn).
	 * @param {{ action: "remember"|"set-down"|"retire"|"un-retire", topic: string, actor: "member"|"agent", at?: string }} input
	 * @returns {Promise<MemoryEntry>}
	 */
	async curate({ action, topic, actor, at }) {
		if (!CURATION_ACTIONS.has(action)) {
			throw new TypeError(`MemoryStream.curate: action ${JSON.stringify(action)} not in ${[...CURATION_ACTIONS].join(", ")}`);
		}
		if (!CURATION_ACTORS.has(actor)) {
			throw new TypeError(`MemoryStream.curate: actor ${JSON.stringify(actor)} not in ${[...CURATION_ACTORS].join(", ")}`);
		}
		if (typeof topic !== "string" || topic.trim().length === 0) {
			throw new TypeError("MemoryStream.curate: topic string required");
		}
		return this.#chained(() => this.#curateLocked({ action, topic, actor, at }));
	}

	/** The curation-row append body under the chain's exclusive link. */
	async #curateLocked({ action, topic, actor, at }) {
		const who = actor === "member" ? "The member" : "Your agent";
		const did =
			action === "remember" ? "remembered the topic"
			: action === "set-down" ? "set the topic down"
			: action === "retire" ? "retired the topic"
			: "returned the retired topic";
		const entry = {
			id: `e${String(await this.#nextSeq()).padStart(9, "0")}`,
			role: "curation",
			action,
			topic,
			actor,
			text: `${who} ${did} “${topic}”.`,
			at: (at ? new Date(at) : new Date()).toISOString(),
		};
		await this.#store.set(`entry:${entry.id}`, entry);
		return entry;
	}

	/**
	 * Whether the topic carries ANY member curation choice (PORCH-173): a
	 * member remember or set-down is the member's law of record in both
	 * directions — agent curation never overrides it.
	 * @param {MemoryStream} stream
	 * @param {string} topic
	 * @returns {Promise<boolean>}
	 */
	static async topicIsMemberProtected(stream, topic) {
		return (await stream.curationRecords()).some((r) => r.actor === "member" && r.topic === topic);
	}

	/**
	 * The drift pipeline's boundary relocation (PORCH-183): the bleed-over
	 * rows the scan-back decision moved out of the prior topic join the new
	 * topic — the rows' subject of record IS the topic they now belong to
	 * (the fork decision), and the topic counts stay honest both sides.
	 * Rewrites the relocated rows' topic field only; role, text, id, time,
	 * and session never move.
	 * @param {{ ids: string[], from: string, to: string }} input
	 * @returns {Promise<number>} how many rows relocated
	 */
	async relocate({ ids, from, to }) {
		if (!Array.isArray(ids) || ids.length === 0) return 0;
		if (typeof from !== "string" || typeof to !== "string" || from === to) {
			throw new TypeError("MemoryStream.relocate: from and to topic names are required and distinct");
		}
		const fromTopic = await this.#topics.byName(from);
		const toTopic = await this.#topics.ensure(to);
		if (!fromTopic) throw new TypeError(`MemoryStream.relocate: no topic record for ${JSON.stringify(from)}`);
		let moved = 0;
		for (const id of ids) {
			const entry = await this.#store.get(`entry:${id}`);
			if (!entry || entry.role === "curation") continue;
			await this.#store.set(`entry:${id}`, { ...entry, topic: to });
			moved += 1;
		}
		if (moved > 0) {
			await this.#topics.adjustCount(fromTopic.id, -moved);
			await this.#topics.adjustCount(toTopic.id, moved);
		}
		return moved;
	}
}

/** @returns {string} a validated conversation id (default coalesced) */
function normalizeSession(session) {
	if (session === undefined || session === null) return SESSION_DEFAULT;
	if (typeof session !== "string" || session.trim().length === 0) {
		throw new TypeError("MemoryStream: session must be a non-empty string");
	}
	return session;
}

/** @returns {boolean} the fork provenance shape of record */
function isOrigin(origin) {
	return Boolean(origin
		&& typeof origin === "object"
		&& typeof origin.session === "string" && origin.session
		&& typeof origin.entry === "string" && origin.entry);
}
