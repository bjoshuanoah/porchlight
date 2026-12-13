// topics.js — per-member conversation topics (PORCH-147; PORCH-178 builds
// the memory architecture of record).
//
// Topics organize the member's memory stream; every topic record and every
// entry lives inside the member's own namespace (scope "topics").
//
// PORCH-178 (MC-I-064): each topic record carries the runtime's curation
// model on itself — {title, summary, keepInMemory, keepInMemoryManuallySet,
// deprecated, deprecatedManuallySet} — the tri-state of record the agent
// and the member both operate, with the manual-set guards protecting any
// member decision from agent curation. `title`/`summary` are the JIT
// summarization's generated name and running summary (the final state of
// the conversation, never a stale snapshot from the topic's first turns);
// `summarizedSeq` is the last memory-stream entry the summary covers
// (idempotency: a summary newer than the stream's tail is never redone).

import { randomUUID } from "node:crypto";

/**
 * @typedef {object} Topic
 * @property {string} id
 * @property {string} name
 * @property {number} entryCount
 * @property {string} createdAt
 * @property {string} [title]     summarization's generated title (defaults to the topic name until first summarized)
 * @property {string} [summary]   summarization's running summary of the topic's history
 * @property {string} [summarizedAt]  ISO 8601 — when the summary last regenerated
 * @property {string} [summarizedSeq] the memory-stream entry id the summary covers through
 * @property {boolean} [keepInMemory] the topic rides the standing context (the remembered set)
 * @property {boolean} [keepInMemoryManuallySet] the member took a position on carry-forward — agent curation refused
 * @property {boolean} [deprecated] the topic is retired — carried title-only flagged [DEPRECATED], never its summary
 * @property {boolean} [deprecatedManuallySet] the member retired it — agent deprecation refused, un-deprecation member-only
 * @property {boolean} [pendingDeprecation] the agent asked the member to retire it — awaiting the member's confirmation
 * @property {string} [lastDriftVerdict] the last landed four-way drift verdict (PORCH-183: fork/tangent/continue/regenerate_label)
 * @property {number} [lastDriftEvalAtTurns] the topic's user-turn count at the last windowed evaluation (the cadence stamp)
 * @property {string} [lastDriftEvalError] the machine-readable reason of the last failed evaluation (never a fabricated verdict)
 * @property {number} [checkpointAuditedAt] the topic's entry count at the last whole-topic checkpoint audit
 * @property {"none"|"pending"|"done"} [exitAuditState] the exit-audit state machine's durable state (PORCH-183)
 * @property {string} [lastExitAuditedAt] ISO 8601 — when the exit audit last settled
 */

/** Topic fields the record-level write path may touch: the curation model plus the drift pipeline's durable bookkeeping (PORCH-183) — verdicts, evaluation stamps, checkpoint milestones, and the exit-audit state machine's durable state. Identity and count bookkeeping still refuse. */
const TOPIC_CURATION_FIELDS = new Set([
	"title",
	"summary",
	"summarizedAt",
	"summarizedSeq",
	"keepInMemory",
	"keepInMemoryManuallySet",
	"deprecated",
	"deprecatedManuallySet",
	"pendingDeprecation",
	// PORCH-183: the four-way drift pipeline's durable state on the topic.
	"lastDriftVerdict",
	"lastDriftEvalAtTurns",
	"lastDriftEvalError",
	"checkpointAuditedAt",
	"exitAuditState",
	"lastExitAuditedAt",
]);

export class TopicsStore {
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
		return `t${String(seq).padStart(6, "0")}-${randomUUID().slice(0, 8)}`;
	}

	/**
	 * Ensure a topic exists by name; returns it either way (idempotent).
	 * @returns {Promise<Topic>}
	 */
	async ensure(name) {
		if (typeof name !== "string" || !name.trim()) {
			throw new TypeError("TopicsStore.ensure: topic name required");
		}
		const existing = (await this.list()).find((t) => t.name === name);
		if (existing) return existing;
		const topic = {
			id: await this.#nextId(),
			name,
			entryCount: 0,
			createdAt: new Date().toISOString(),
			title: name,
			summary: null,
			keepInMemory: false,
			keepInMemoryManuallySet: false,
			deprecated: false,
			deprecatedManuallySet: false,
			pendingDeprecation: false,
		};
		await this.#store.set(`topic:${topic.id}`, topic);
		return topic;
	}

	/**
	 * Write one topic's curation/summarization fields (PORCH-178): the
	 * record-level write path of the tri-state model. Only the curation
	 * fields are writable; anything else refuses — the record's identity and
	 * bookkeeping never move through this path.
	 * @returns {Promise<Topic | null>}
	 */
	async setFields(id, patch) {
		const topic = await this.get(id);
		if (!topic) return null;
		for (const [field, value] of Object.entries(patch ?? {})) {
			if (!TOPIC_CURATION_FIELDS.has(field)) {
				throw new TypeError(`TopicsStore.setFields: ${JSON.stringify(field)} is not a topic curation field — only the curation/summarization fields write here`);
			}
			topic[field] = value;
		}
		await this.#store.set(`topic:${id}`, topic);
		return topic;
	}

	/** @returns {Promise<Topic | null>} */
	async byName(name) {
		if (typeof name !== "string" || !name) return null;
		return (await this.list()).find((t) => t.name === name) ?? null;
	}

	/**
	 * Count a memory entry against a topic (called by the memory stream).
	 * @returns {Promise<Topic | null>}
	 */
	async touch(topicId) {
		const topic = await this.get(topicId);
		if (!topic) return null;
		topic.entryCount += 1;
		await this.#store.set(`topic:${topicId}`, topic);
		return topic;
	}

	/**
	 * Adjust a topic's entry count by a signed delta (PORCH-183: the silent
	 * fork's boundary relocation moves rows between topic records — the
	 * counts stay the honest reflection of the stream).
	 * @returns {Promise<Topic | null>}
	 */
	async adjustCount(topicId, delta) {
		const topic = await this.get(topicId);
		if (!topic || !Number.isInteger(delta)) return topic ?? null;
		topic.entryCount = Math.max(0, topic.entryCount + delta);
		await this.#store.set(`topic:${topicId}`, topic);
		return topic;
	}

	/** @returns {Promise<Topic | null>} */
	async get(id) {
		return (await this.#store.get(`topic:${id}`)) ?? null;
	}

	/** @returns {Promise<Topic[]>} every topic of the member, oldest first */
	async list() {
		const rows = await this.#store.list("topic:");
		return rows
			.map((r) => r.value)
			.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
	}
}
