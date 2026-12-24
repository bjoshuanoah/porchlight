// sessions.js — the per-member conversation session registry (PORCH-172).
//
// A conversation IS a runtime session on the member's memory stream: this
// store is the session index of record, its records and the memory entries
// alike living inside the member's own namespace (scope "sessions"). The
// list is a projection over this index — no conversation-list collection is
// invented anywhere, and a fork is stream structure (append-only copies
// carrying parent provenance), never a rewrite of history.
//
// The default conversation of record (`SESSION_DEFAULT`, exported from
// memory.js) is the member's standing conversation: the pre-existing
// single-pane stream. Entries appended without an explicit session tag
// belong to it (memory.js coalesces on read), so a member's existing
// history renders under the same one store — nothing is migrated, nothing
// is rewritten.

import { randomUUID } from "node:crypto";
// PORCH-300: the topic-name charset gate — the pointer write normalizes.
import { ensureSafeTopicName } from "./topics.js";

/**
 * @typedef {object} Session
 * @property {string} id
 * @property {string | null} label   the conversation name of record — the
 *   agent names it from its first exchange; the member may rename (the
 *   member's choice is the label's law after that).
 * @property {string} createdAt
 * @property {string} updatedAt      bumped by activity (the recent-first
 *   list sort of record).
 * @property {{ session: string, entry: string } | null} [origin]
 *   fork provenance: the parent session and the entry the branch runs
 *   through. Absent on a started conversation. (PORCH-172)
 * @property {string} [activeTopic]
 *   the runtime's topic boundary of record (PORCH-178): the topic new
 *   conversation entries append to until a boundary (the member's explicit
 *   new topic or a drift fork) moves it. Absent until first resolved.
 */

export class SessionsStore {
	/** @param {{ store: import("./store.js").MemberStore }} opts */
	constructor({ store }) {
		this.#store = store;
	}

	#store;

	/** @returns {Promise<string>} next sequence number (a key-safe counter) */
	async #nextId() {
		const current = await this.#store.get("seq");
		const seq = (typeof current === "number" ? current : 0) + 1;
		await this.#store.set("seq", seq);
		return `s${String(seq).padStart(6, "0")}-${randomUUID().slice(0, 8)}`;
	}

	/**
	 * Create a session. `id` is reserved for the member's default
	 * conversation the compose layer mints on demand; every other session
	 * carries a minted id. Fork provenance rides `origin` verbatim.
	 * @returns {Promise<Session>}
	 */
	async create({ id = null, label = null, origin = null, at } = {}) {
		if (id !== null && (typeof id !== "string" || id.trim().length === 0 || id.includes("/"))) {
			throw new TypeError("SessionsStore.create: the explicit id must be a non-empty, key-safe string");
		}
		const record = {
			id: id ?? (await this.#nextId()),
			label: normalizeLabel(label),
			createdAt: (at ? new Date(at) : new Date()).toISOString(),
			updatedAt: (at ? new Date(at) : new Date()).toISOString(),
			...(isOrigin(origin) ? { origin } : {}),
		};
		await this.#store.set(`session:${record.id}`, record);
		return record;
	}

	/** @returns {Promise<Session | null>} */
	async get(id) {
		if (typeof id !== "string" || !id) {
			throw new TypeError("SessionsStore.get: session id required");
		}
		return (await this.#store.get(`session:${id}`)) ?? null;
	}

	/** @returns {Promise<Session[]>} every session, recent-first (updatedAt desc) */
	async list() {
		const rows = await this.#store.list("session:");
		return rows
			.map((r) => r.value)
			.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || String(b.id).localeCompare(String(a.id)));
	}

	/**
	 * Set the conversation's label (the member rename or the agent's
	 * first-exchange name) and bump its list position.
	 * @returns {Promise<Session | null>}
	 */
	async rename(id, label) {
		const record = await this.get(id);
		if (!record) return null;
		const next = normalizeLabel(label);
		if (next === null) {
			throw new TypeError("SessionsStore.rename: a label must be a non-empty string");
		}
		record.label = next;
		record.updatedAt = new Date().toISOString();
		await this.#store.set(`session:${id}`, record);
		return record;
	}

	/**
	 * Count activity on a session (bumps the recent-first list position;
	 * never rewrites any other field).
	 * @returns {Promise<Session | null>}
	 */
	async touch(id) {
		const record = await this.get(id);
		if (!record) return null;
		record.updatedAt = new Date().toISOString();
		await this.#store.set(`session:${id}`, record);
		return record;
	}

	/**
	 * The PORCH-315 recall-search audit row: one row per cross-conversation
	 * search (the search_conversations memory tool call), machine-attributed
	 * to the agent runtime exactly as the PORCH-302 repair rows carry it —
	 * the runtime carries no member or owner identity and the row stays
	 * inside the member's own store (member-own-store-only, zero egress).
	 * The row records the acting conversation and the query — enough to
	 * reproduce the recall.
	 * @param {{ conversation: string, query: string, matched: number, conversations: number }} input
	 * @returns {Promise<object>} the landed audit row
	 */
	async auditConversationSearch({ conversation, query, matched, conversations }) {
		const row = {
			id: `search-${randomUUID().slice(0, 8)}`,
			at: new Date().toISOString(),
			conversation,
			query,
			matched,
			conversations,
			attributedTo: "agent-runtime",
		};
		await this.#store.set(`audit:conversation-search:${conversation}:${row.id}`, row);
		return row;
	}

	/**
	 * Every recall-search audit row of record (PORCH-315), oldest first —
	 * the member-side read of the search calls the agent has run.
	 * @returns {Promise<object[]>}
	 */
	async auditSearches() {
		return (await this.#store.list("audit:conversation-search:"))
			.map((r) => r.value)
			.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
	}

	/**
	 * The session's active topic pointer (PORCH-178): the runtime's topic
	 * boundary of record — conversation entries append to the named topic
	 * until a topic boundary moves it (the member's explicit new topic, the
	 * drift detector's silent fork). The pointer is the runtime's own
	 * machinery; entries are never rewritten when it moves.
	 * @returns {Promise<Session | null>}
	 */
	async setActiveTopic(id, topic) {
		const session = await this.get(id);
		if (!session) return null;
		// PORCH-300: the pointer never takes a name whose raw form composes
		// a key the storage guard must refuse — the write seam normalizes
		// (the topic-name charset gate, topics.js safeTopicName).
		session.activeTopic = ensureSafeTopicName(String(topic));
		await this.#store.set(`session:${id}`, session);
		return session;
	}

	/**
	 * The PORCH-302 repair audit row (pair 16): a composition-time
	 * sanitization repair lands exactly one member-scoped row naming the
	 * conversation, the stored-before pointer value, the sanitized-after
	 * value, and the mechanism. Machine-attributed (the runtime's own
	 * repair — no member or owner took the action); the conversation is
	 * named by its id of record (no DIDs — the runtime carries none). The
	 * healed session record is an update in place; this row is the only
	 * new document the repair lands, and repeated sends on a healed
	 * conversation land zero further rows.
	 * @param {{ conversation: string, before: string, after: string }} input
	 * @returns {Promise<object>} the landed audit row
	 */
	async auditPointerRepair({ conversation, before, after }) {
		const row = {
			id: `pointer-repair-${randomUUID().slice(0, 8)}`,
			at: new Date().toISOString(),
			conversation,
			before,
			after,
			mechanism: "composition-time sanitization",
			attributedTo: "agent-runtime",
		};
		await this.#store.set(`audit:pointer-repair:${conversation}:${row.id}`, row);
		return row;
	}

	/** @returns {Promise<object[]>} every pointer-repair audit row on record */
	async listPointerRepairAudits() {
		const rows = await this.#store.list("audit:pointer-repair:");
		return rows.map((r) => r.value).sort((a, b) => String(a.at).localeCompare(String(b.at)));
	}
}

/** @returns {string | null} a trimmed label, or null when empty/absent */
function normalizeLabel(label) {
	if (label === null || label === undefined) return null;
	if (typeof label !== "string") {
		throw new TypeError("SessionsStore: label must be a string or null");
	}
	const trimmed = label.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/** @returns {boolean} the fork provenance shape of record */
function isOrigin(origin) {
	return Boolean(origin
		&& typeof origin === "object"
		&& typeof origin.session === "string" && origin.session
		&& typeof origin.entry === "string" && origin.entry);
}
