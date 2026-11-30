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
// migrated, nothing rewritten. Forks append copies carrying parent
// provenance (`origin`); they never rewrite or delete any existing entry.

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
 */

const ALLOWED_ROLES = new Set(["user", "agent", "tool"]);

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
	 * @returns {Promise<MemoryEntry>}
	 */
	async append({ role, text, topic = "general", at, tool, session, origin, count = true }) {
		if (!ALLOWED_ROLES.has(role)) {
			throw new TypeError(`MemoryStream.append: role ${JSON.stringify(role)} not in ${[...ALLOWED_ROLES].join(", ")}`);
		}
		if (typeof text !== "string") {
			throw new TypeError("MemoryStream.append: text must be a string");
		}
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
			...(role === "tool" ? { tool: String(tool ?? "unknown") } : {}),
		};
		await this.#store.set(`entry:${entry.id}`, entry);
		if (count !== false) {
			const t = await this.#topics.ensure(topic);
			await this.#topics.touch(t.id);
		}
		return entry;
	}

	/**
	 * The most recent n entries, chronological.
	 * @returns {Promise<MemoryEntry[]>}
	 */
	async recent(n = 20) {
		const all = await this.all();
		return all.slice(-n);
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
	 * @returns {Promise<MemoryEntry[]>}
	 */
	async bySession(session) {
		const sid = normalizeSession(session);
		return (await this.all()).filter((e) => (e.session ?? SESSION_DEFAULT) === sid);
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
