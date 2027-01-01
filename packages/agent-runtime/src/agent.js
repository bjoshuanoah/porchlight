// agent.js — the agent entity of record (PORCH-147).
//
// One entity per member per runtime session. The entity binds the member's
// own stores (memory stream, topics, keyset, soul), runs the agent loop
// over the injected inference seam, records the provenance line of every
// inference (which model answered, under which provider/class, at which
// time — member-tagged), and routes every tool call through the registry
// with member-derived authority. Nothing on this object references or can
// reach another member's state: cross-member key attempts refuse at the
// storage seam, cross-member authority mismatch refuses at the delegation
// seam — both fail closed and both land on the refusal trail.

import { MemoryStream, SESSION_DEFAULT } from "./memory.js";
import { TopicsStore } from "./topics.js";
import { SessionsStore } from "./sessions.js";
import { KeysetStore } from "./keyset.js";
import { createMemberStores } from "./store.js";
import { AgentCurationError } from "./errors.js";
import { renderSoulInjection, DEFAULT_SOUL, normalizeSoul } from "./soul.js";
import { MemoryEngine } from "./engine.js";
import { isEffectivelyEmpty } from "./silence.js";
import { memoryToolDescriptors, MEMORY_TOOL_NAMES } from "./memory-tools.js";

/** @typedef {import("./runtime.js").AgentRuntime} AgentRuntime */

/**
 * The loop cap of record (PORCH-181, Brian Dec 13): 50 tool-call
 * iterations by default, configurable per caller (`maxToolTurns`); at the
 * cap the turn composes an honest answer and settles — never the shipped
 * 6-iteration throw, never a silent truncation.
 */
export const DEFAULT_MAX_TOOL_TURNS = 50;

/** The cap's compose law: the final tool-free round is told to close the turn honestly. */
const CAP_LAW = (cap) => `The tool-call cap for this turn (${cap}) is reached. Stop using tools now: compose your answer in plain words, and tell the member plainly that you reached your tool-use limit for this turn and stopped there.`;

/**
 * PORCH-275 (Brian, Dec 18, 2026: "the agent MUST be able to not send a
 * response"): the quiet close — the loop's deterministic no-reply terminal
 * state. The judgment to stay silent stays with the agent (persona and
 * prompt side); the runtime provides the capability: the loop declares
 * this control tool on EVERY turn (member-initiated, wake-triggered, and
 * job-triggered alike), calling it ALONE ends the turn with no
 * member-facing message — no row stores, nothing renders, nothing
 * notifies. The control never executes, never lands a tool row when
 * called alone, and never counts as tool work; beside real calls it
 * refuses plainly (every advertised tool executes or refuses plainly).
 */
export const QUIET_CLOSE_TOOL = "close_quietly";

export const QUIET_CLOSE_DESCRIPTOR = Object.freeze({
	name: QUIET_CLOSE_TOOL,
	description:
		"End your turn WITHOUT sending any message. Call this alone when your settled work leaves nothing the member should hear — the turn closes silently: no message is recorded, nothing is delivered, and silence is never a failure. Never a substitute for an answer the member should hear, never an apology, never a status line, never self-narration.",
	parameters: Object.freeze({
		type: "object",
		properties: {},
		required: [],
		additionalProperties: false,
	}),
});

/**
 * PORCH-314 (the ERR_OUT_OF_RANGE record wedge of s000008-87867819): the
 * tool-record cap of record. Every tool entry's text — the serialized
 * outcome (PORCH-181's record-first law) — is capped at
 * TOOL_RECORD_TEXT_CAP BEFORE memory.append, well below the storage seam's
 * two real bounds: bson's 16,777,216-byte document limit and the driver's
 * module-level 17 MiB common serialization buffer (MAXSIZE = 1024 * 1024 *
 * 17 = 17825792) whose Buffer.write threw the recorded RangeError
 * (bound 17825792, received 17825794). A record near either bound can
 * never store as one member_kv document anyway — an oversized outcome
 * composes honestly instead: a bounded excerpt plus a plain-language
 * notice rides the record (the never-silent law), the wire projection
 * re-enters valid JSON, and the turn continues.
 */
export const TOOL_RECORD_TEXT_CAP = 4 * 1024 * 1024;

/**
 * Cap one tool outcome for the record: null when the serialized outcome
 * already fits the cap (the returned-unchanged signal); otherwise the
 * outcome with its result shrunk to a bounded head excerpt (string
 * results) or replaced by the plain-language notice (structured results —
 * their serialized shape can never be truncated honestly) until the
 * capped outcome serializes under the cap. Deterministic: the shrink
 * halves the excerpt until it fits.
 * @param {unknown} outcome the tool outcome ({ ok, result, ... })
 * @param {number} [cap] the cap of record (TOOL_RECORD_TEXT_CAP)
 * @returns {object|null} the capped outcome, or null when no cap applies
 */
export function capToolRecord(outcome, cap = TOOL_RECORD_TEXT_CAP) {
	const serialized = JSON.stringify(outcome);
	if (serialized.length <= cap) return null;
	const notice =
		`[The tool result was too large to keep in full: it serialized to ${serialized.length.toLocaleString("en-US")} characters, above this conversation's ` +
		`${cap.toLocaleString("en-US")}-character record cap. A bounded excerpt rides in its place; nothing was silently dropped — retrieve smaller slices ` +
		`(one topic at a time) instead of whole-conversation recall.]`;
	const result = outcome && typeof outcome === "object" ? outcome.result : undefined;
	let excerpt = typeof result === "string" ? result : "";
	let shaped;
	for (;;) {
		shaped = { ...(outcome && typeof outcome === "object" ? outcome : { ok: true }), result: excerpt ? `${excerpt}\n\n${notice}` : notice };
		if (JSON.stringify(shaped).length <= cap || excerpt.length === 0) break;
		excerpt = excerpt.slice(0, Math.max(Math.floor(excerpt.length / 2), 0));
	}
	return shaped;
}

/** PORCH-209 tool-sight promotion: the maximum image rows one turn may promote from tool results. */
const TOOL_RESULT_MEDIA_CAP = 12;

/**
 * PORCH-209 tool-sight promotion: a successful tool result may carry `media`
 * image rows (the loop's turn media shape, { mime?, imageBase64, note? }) —
 * most notably workspace_read on an image file. The rows promote into the
 * turn's media accumulator for the turn's remaining inference rounds; the
 * stream of record stores the outcome with the pixel payloads stripped
 * (media never enters the memory stream — the same law the turn's initial
 * media payload carries). Returns { rows, result }: rows are the promoted
 * (cap-truncated) image rows in order; result is the outcome's result with
 * the media field removed.
 * @param {object|null} result the tool run's result object
 * @param {{ cap: number }} bounds the promotion cap of record
 */
function promoteToolResultMedia(result, { cap }) {
	if (!result || typeof result !== "object" || !Array.isArray(result.media) || result.media.length === 0) {
		return { rows: [], result };
	}
	const rows = [];
	for (const row of result.media) {
		if (row && typeof row === "object" && typeof row.imageBase64 === "string" && row.imageBase64.length > 0 && rows.length < cap) {
			rows.push(row);
		}
	}
	const { media: _stripped, ...rest } = result;
	return { rows, result: rest };
}

/**
 * PORCH-206: the heartbeat wake's envelope kind of record (TS 11 of the
 * pair-11 spec, verbatim: "structured fields (wake id, kind: todo_review,
 * review instruction, provenance)"). A wake trigger carries exactly this
 * kind — anything else refuses rather than inventing a shape.
 */
export const WAKE_TRIGGER_KIND = "todo_review";

/**
 * PORCH-341: the approval-decision wake's envelope kind of record. A
 * decision on a Torch approval row wakes the proposing agent to compose
 * exactly one report turn — structured, invisible turn context carrying
 * the decision and the real outcome. The class refuses anything else
 * rather than inventing a shape (the same law the heartbeat wake rides).
 */
export const APPROVAL_TRIGGER_KIND = "approval_report";

/**
 * PORCH-206: the heartbeat wake's envelope — the SAME class of record the
 * Jobs trigger envelope law defines (PORCH-194 ac-6 / PORCH-201), rendered
 * for the wake's own structured fields: a structured, invisible-to-user
 * turn context (wake id, kind, review instruction, provenance) — never a
 * member message: no user entry is appended for the wake, and the review
 * instruction renders nowhere in the transcript. Provenance-bound so the
 * agent never disowns its wake activity.
 * @param {{ source?: string, wakeId: string, conversationId: string | null, instruction: string, firedAt?: string }} trigger
 * @returns {string}
 */
function wakeEnvelopeNote(trigger) {
	const envelope = {
		kind: WAKE_TRIGGER_KIND,
		source: typeof trigger.source === "string" && trigger.source.trim() ? trigger.source.trim() : "agent-heartbeat",
		wakeId: trigger.wakeId,
		conversationId: trigger.conversationId ?? null,
		...(typeof trigger.firedAt === "string" && trigger.firedAt.trim() ? { firedAt: trigger.firedAt.trim() } : {}),
	};
	return [
		`Heartbeat wake trigger envelope (system context — invisible to the member, it renders nowhere in the transcript, and it is never a member message): ${JSON.stringify(envelope)}`,
		`Provenance of record: this turn is your OWN heartbeat wake (wake ${trigger.wakeId}) — your periodic self-review of your todo and goal posture, bound to the conversation it reviews (${trigger.conversationId ?? "this one"}). The review below is YOUR OWN watch — never disown it, never attribute it to a member request, and speak on your own watch, not relaying any job or schedule.`,
		`Review instruction (your self-review of record): ${trigger.instruction}`,
	].join("\n");
}

/**
 * PORCH-341: the approval-decision wake's envelope — the SAME class of
 * record the Jobs trigger envelope law defines (PORCH-194 ac-6), rendered
 * for the approval wake's own structured fields: a structured,
 * invisible-to-user turn context (the proposal reference, the decision,
 * the real outcome, the originating conversation) — never a member
 * message: no user entry is appended for the wake, the instruction and
 * the outcome render nowhere in the transcript, and the treated turn
 * reads as the agent's own decision report. Provenance-bound: the agent
 * reports, it never proposes, applies, or gates (the decision already
 * executed at the gate's own seam).
 * @param {{ source?: string, approvalId: string, decision: "approved" | "refused",
 *   outcome?: object | null, conversationId: string | null, instruction: string, firedAt?: string }} trigger
 * @returns {string}
 */
function approvalEnvelopeNote(trigger) {
	const envelope = {
		kind: APPROVAL_TRIGGER_KIND,
		source: typeof trigger.source === "string" && trigger.source.trim() ? trigger.source.trim() : "torch-approval-gate",
		approvalId: trigger.approvalId,
		decision: trigger.decision,
		outcome: trigger.outcome ?? null,
		conversationId: trigger.conversationId ?? null,
		...(typeof trigger.firedAt === "string" && trigger.firedAt.trim() ? { firedAt: trigger.firedAt.trim() } : {}),
	};
	return [
		`Approval-decision trigger envelope (system context — invisible to the member, it renders nowhere in the transcript, and it is never a member message): ${JSON.stringify(envelope)}`,
		`Provenance of record: this turn is the decision report on your proposal ${trigger.approvalId} (${trigger.decision}) — the owner's decision already executed through the approval gate itself, so you are the reporting agent, never the executor: do not propose, do not apply, do not touch the gate this turn.`,
		`Report this turn (the decision's real outcome): ${trigger.instruction}`,
	].join("\n");
}

/**
 * PORCH-334: the trigger turn's wire anchor. The envelope note carries the
 * work inside the system composition, but a wire conversation with no user
 * row gives the provider no live turn to answer — the live-hub evidence
 * (the hollow-run exhibit: zero tools, an empty final compose, non-outcome)
 * recorded the model answering either nothing or the conversation's standing
 * threads, never the envelope's work. The anchor is the one wire-only row
 * that makes the work the LIVE turn: it rides the inference request's
 * messages only — it never appends to the stream (the transcript stays
 * clean, the invisibility law holds) — and it names the system context's
 * work as this turn's work of record.
 * @param {{ jobId?: string, wakeId?: string }} trigger
 * @returns {string}
 */
function triggerWireAnchor(trigger) {
	const isWake = trigger != null && typeof trigger.wakeId === "string" && Boolean(trigger.wakeId.trim());
	// PORCH-341: the approval wake anchors as its own class of record.
	const isApproval = !isWake && trigger != null && typeof trigger.approvalId === "string" && Boolean(trigger.approvalId.trim());
	const opener = isWake
		? "your heartbeat wake is asking you to act now"
		: isApproval
			? `the approval decision on proposal ${trigger.approvalId} is asking you to report now`
			: `the scheduled firing of job ${trigger.jobId} is asking you to act now`;
	return [
		`Turn anchor (system context on the wire — ${opener}; this is not a member message and it renders nowhere in the transcript):`,
		"Execute the work described in the system context above — this turn, not a summary of it and not a continuation of the conversation's older threads. Start the work now, use your tools as it calls for, and settle the turn only when the work has an outcome. When the work cannot be carried through, your reply says so honestly.",
	].join("\n");
}

/**
 * PORCH-194 ac-6: the trigger envelope of record. A scheduled fire
 * arrives as structured, invisible-to-user turn context carrying its
 * provenance (the job id and the originating conversation id) — never a
 * member message: no user entry is appended for the trigger, and the
 * instruction renders nowhere in the transcript. The treated turn reads
 * as the agent's own scheduled work, provenance-bound so disownment has
 * no room.
 * @param {{ source?: string, jobId: string, conversationId: string | null, instruction: string, firedAt?: string,
 *   jobKind?: string, schedule?: object | null, action?: object | null }} trigger
 * @returns {string}
 */
export function triggerEnvelopeNote(trigger) {
	// PORCH-206: the heartbeat wake rides the SAME envelope machinery — its
	// own class of record beside the scheduled-job envelope, never a member
	// send and never a fork of the loop.
	if (trigger != null && typeof trigger.wakeId === "string" && trigger.wakeId.trim()) {
		return wakeEnvelopeNote(trigger);
	}
	// PORCH-341: the approval-decision wake — its own class of record in
	// the same envelope machinery, never a member send and never a fork
	// of the loop.
	if (trigger != null && typeof trigger.approvalId === "string" && trigger.approvalId.trim()) {
		return approvalEnvelopeNote(trigger);
	}
	const envelope = {
		kind: "scheduled-job",
		source: typeof trigger.source === "string" && trigger.source.trim() ? trigger.source.trim() : "hub-scheduler",
		jobId: trigger.jobId,
		...(typeof trigger.jobKind === "string" && trigger.jobKind.trim() ? { jobKind: trigger.jobKind.trim() } : {}),
		...(trigger.schedule != null && typeof trigger.schedule === "object" && !Array.isArray(trigger.schedule)
			? { schedule: trigger.schedule }
			: {}),
		conversationId: trigger.conversationId ?? null,
		...(typeof trigger.firedAt === "string" && trigger.firedAt.trim() ? { firedAt: trigger.firedAt.trim() } : {}),
	};
	return [
		`Scheduled-job trigger envelope (system context — invisible to the member, it renders nowhere in the transcript, and it is never a member message): ${JSON.stringify(envelope)}`,
		`Provenance of record: this turn is the scheduled firing of job ${trigger.jobId}, bound to the conversation it was scheduled from (${trigger.conversationId ?? "this one"}). The work below is YOUR OWN scheduled work — never disown it, never attribute it to a member request.`,
		`Work this turn (the job's instruction): ${trigger.instruction}`,
	].join("\n");
}

export class AgentEntity {
	#runtime;
	#stores;

	/**
	 * Instantiate directly only via AgentRuntime.agentFor — entity uniqueness
	 * per member is the runtime session's guarantee.
	 * @param {{ runtime: AgentRuntime, memberId: string }} opts
	 */
	constructor({ runtime, memberId }) {
		this.#runtime = runtime;
		/** @type {{ id: string }} the member this entity answers for — and nothing else */
		this.member = Object.freeze({ id: memberId });
		/** @type {import("./types.js").InferenceResponse | null} provenance line of the latest inference */
		this.lastProvenance = null;
		this.#stores = createMemberStores({
			memberId,
			backend: runtime.backend,
			refuse: (attempt) => runtime.logRefusal({ kind: "isolation", ...attempt }),
		});
		this.topics = new TopicsStore({ store: this.#stores.topics });
		this.memory = new MemoryStream({ store: this.#stores.memory, topics: this.topics });
		this.sessions = new SessionsStore({ store: this.#stores.sessions });
		this.keyset = new KeysetStore({ store: this.#stores.keyset });
		// PORCH-178: the memory architecture of record — summarization,
		// curation guards, context assembly, and the memory tool family all
		// live on the engine bound to this entity's stores.
		this.engine = new MemoryEngine({
			memberId,
			memory: this.memory,
			topics: this.topics,
			sessions: this.sessions,
			stores: this.#stores,
			runtime,
			soul: () => this.soulInjection(),
			config: runtime.engineConfig,
		});
		runtime.logLine(memberId, "agent entity created");
	}

	get memberId() {
		return this.member.id;
	}

	/**
	 * The member's authored personality (PORCH-174): one write path —
	 * member-guided confirmation or the plain editor — landing a NEW
	 * versioned instance each time. The latest instance applies at context
	 * assembly ("doc" holds it; the injection renders fresh every turn, so
	 * the next turn carries the change with no restart); every earlier
	 * instance persists on the member's store, never rewritten.
	 * @param {import("./types.js").Soul} doc the member's authored personality
	 * @param {{ at?: string }} [opts]
	 * @returns {Promise<{ version: number, doc: import("./types.js").Soul, at: string }>}
	 */
	async setSoul(doc, { at } = {}) {
		const normalized = normalizeSoul(doc);
		const stamp = at ?? new Date().toISOString();
		await this.#stores.soul.set("doc", normalized);
		const versions = (await this.#stores.soul.get("versions")) ?? [];
		const landed = { version: versions.length + 1, doc: normalized, at: stamp };
		versions.push(landed);
		await this.#stores.soul.set("versions", versions);
		this.#runtime.logLine(this.member.id, `personality updated — landed instance ${landed.version}`);
		return landed;
	}

	/**
	 * The member's versioned personality instances of record (PORCH-174):
	 * append-only, oldest first, the latest the one that applies. Member
	 * surfaces render the current instance only; nothing deletes history.
	 * @returns {Promise<Array<{ version: number, doc: import("./types.js").Soul, at: string }>>}
	 */
	async soulInstances() {
		const versions = (await this.#stores.soul.get("versions")) ?? [];
		return versions.map((row) => ({ ...row, doc: { ...row.doc } }));
	}

	/**
	 * PORCH-268: the member's durable important-info facts read (the
	 * runtime's important-info seam the engine's tool family writes — one
	 * store, per-member keyed, no parallel copy). Rows return in stable
	 * order (write time, then key), never the backend's own list order.
	 * @returns {Promise<Array<{key: string, value: string, at?: string, addedBy?: string, updatedAt?: string}>>}
	 */
	async importantInfo() {
		const rows = (await this.#stores.facts.list("fact:")).map((r) => r.value).filter(
			(row) => row != null && typeof row === "object" && typeof row.key === "string" && row.key.length > 0,
		);
		return rows.sort(
			(a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")) || String(a.key).localeCompare(b.key),
		);
	}

	/**
	 * PORCH-268: the member's own write into the important-info facts store
	 * (a settings edit or a new entry). The row keeps its creation stamp
	 * (`at` is never rewritten) and records the editor's attribution and
	 * the edit time. The engine's tool family never calls this — its own
	 * set/get/list rows are the tool family of record, unchanged.
	 */
	async setImportantInfo(key, value, { addedBy = "member", at } = {}) {
		const normalized = String(key).trim();
		if (!normalized) throw new Error("setImportantInfo: key required");
		const existing = await this.#stores.facts.get(`fact:${normalized}`);
		const stamp = typeof at === "string" && at ? at : new Date().toISOString();
		const row = {
			key: normalized,
			value: String(value),
			at: existing && typeof existing.at === "string" && existing.at ? existing.at : stamp,
			addedBy: typeof addedBy === "string" && addedBy ? addedBy : "member",
			updatedAt: stamp,
		};
		await this.#stores.facts.set(`fact:${normalized}`, row);
		return row;
	}

	/**
	 * PORCH-268: the removal half of the member's editor — the ONLY delete
	 * path the facts store carries. The agent's tool family adds and
	 * updates only and the migration writes rows only: no other call
	 * exists anywhere, member-side removal is the store's single delete.
	 */
	async removeImportantInfo(key) {
		const normalized = String(key).trim();
		if (!normalized) throw new Error("removeImportantInfo: key required");
		await this.#stores.facts.delete(`fact:${normalized}`);
	}

	/** @returns {Promise<string>} the rendered SOUL injection of record */
	async soulInjection() {
		const doc = (await this.#stores.soul.get("doc")) ?? DEFAULT_SOUL;
		return renderSoulInjection(doc);
	}

	/**
	 * The turn's declared tool surface (PORCH-181): the registry's
	 * descriptors ride the acting member's identity — allowed-only
	 * declaration resolved live at this seam (beyond-scope tools are never
	 * advertised) — plus the agent's own memory family (its own stream
	 * operations, always allowed).
	 */
	async #toolDescriptors() {
		// PORCH-275: the quiet close rides EVERY turn — the no-reply
		// terminal state's deterministic close, after the registry's
		// allowed-only set and the agent's own memory family.
		const registered = this.#runtime.tools ? await this.#runtime.tools.list({ memberId: this.member.id }) : [];
		return [...registered, ...memoryToolDescriptors(), QUIET_CLOSE_DESCRIPTOR];
	}

	/** The provenance line of record on one inference response. */
	#noteProvenance(response) {
		const routed = Array.isArray(this.#runtime.inference.providerClasses);
		this.lastProvenance = {
			provider: this.#runtime.inference.name,
			providerClass: routed ? (response?.providerClass ?? null) : this.#runtime.inference.providerClass,
			modelId: response?.modelId ?? null,
			at: new Date().toISOString(),
		};
	}

	// ——— PORCH-173/178: member memory management — the curation seams of record ———
	//
	// The state of record is the TOPIC RECORD's tri-state fields
	// {keepInMemory, keepInMemoryManuallySet, deprecated, deprecatedManuallySet}
	// (MC-I-064 TS 2); the stream curation records are the attribution trail
	// of every write. Two write paths, one store, one precedence law: the
	// member's choice is protected in BOTH directions — an agent-side write
	// against a member-protected topic refuses fail closed and lands on the
	// refusal trail (the agent never does more than its member chose). Full
	// history keeps every word under every curation.

	/**
	 * The member's own memory curation (tri-state, PORCH-178): `remember`
	 * (promote), `set-down` (not remembered), `retire` (deprecate — the
	 * member's own action IS the confirmation the ask-first rule requires),
	 * and `un-retire` (returns a retired topic — member-only by design; no
	 * agent path exists, ever). Always allowed — the member's memory is the
	 * member's own, and their choice of record is law from the moment it
	 * lands.
	 * @param {{ action: "remember"|"set-down"|"retire"|"un-retire", topic: string, at?: string }} input
	 * @returns {Promise<object>} the appended attribution record
	 */
	async memberCurate({ action, topic, at }) {
		this.#curateActionGuard(action, ["remember", "set-down", "retire", "un-retire"]);
		const record = await this.engine.memberCurate({ action, topic, at });
		this.#runtime.logLine(this.member.id, `member memory: ${action} “${topic}”`);
		return record;
	}

	/**
	 * The member's retirement of a topic (PORCH-178 pair-7 write path) —
	 * the confirmation-landing seam for `pendingDeprecation` asks.
	 */
	async memberRetire({ topic, at } = {}) {
		return this.memberCurate({ action: "retire", topic, at });
	}

	/**
	 * The member's return of a retired topic — the ONLY un-retirement
	 * write path in the runtime (the agent has none; manage_topic_memory
	 * refuses it).
	 */
	async memberUnRetire({ topic, at } = {}) {
		return this.memberCurate({ action: "un-retire", topic, at });
	}

	/**
	 * TRUE member-protected topics of the member (PORCH-173): every topic
	 * carrying any member curation record. Protected survives agent
	 * curation passes and restarts by construction — the records are
	 * append-only stream content keyed to the member's own namespace.
	 * @returns {Promise<Set<string>>}
	 */
	async memberProtectedTopics() {
		const protectedTopics = new Set();
		for (const record of await this.memory.curationRecords()) {
			if (record.actor === "member") protectedTopics.add(record.topic);
		}
		return protectedTopics;
	}

	/**
	 * The agent's own curation write (promote/demote): refuses fail closed
	 * when the member's choice protects the topic — the tri-state
	 * manual-set flags or any member curation record — and lands on the
	 * refusal trail (the agent never does more than its member chose).
	 * Deprecation is NOT an agent write here: it rides manage_topic_memory's
	 * ask-first path (agentDeprecate), and un-deprecation has no agent path.
	 * @param {{ action: "remember"|"set-down", topic: string, at?: string }} input
	 * @returns {Promise<object>} the appended attribution record
	 */
	async agentCurate({ action, topic, at }) {
		this.#curateActionGuard(action, ["remember", "set-down"]);
		try {
			const record = await this.engine.agentCurate({ action, topic, at });
			this.#runtime.logLine(this.member.id, `agent memory: ${action} “${topic}”`);
			return record;
		} catch (failure) {
			// The refusal shape the hub's audit seam consumes: an
			// AgentCurationError carrying the runtime's plain-language reason.
			throw failure instanceof AgentCurationError ? failure : new AgentCurationError(failure.message, { memberId: this.member.id, topic, action });
		}
	}

	#curateActionGuard(action, allowed) {
		if (!allowed.includes(action)) {
			throw new TypeError(`${action == null ? "a" : JSON.stringify(action)} is not a curation action of record — one of ${allowed.join(", ")}`);
		}
	}

	/**
	 * The remembered set of record: topics whose LATEST curation record is
	 * a remember (member or agent). These ride the agent's standing context
	 * in every conversation (the carry-forward law); a set-down's topic —
	 * member or agent — is absent while the full history keeps every word.
	 * @returns {Promise<Array<{ topic: string, actor: string, at: string }>>}
	 */
	async rememberedTopics() {
		const state = await this.memory.curationState();
		return [...state.values()]
			.filter((record) => record.action === "remember")
			.map((record) => ({ topic: record.topic, actor: record.actor, at: record.at }))
			.sort((a, b) => a.topic.localeCompare(b.topic));
	}

	/**
	 * The essentials document of record (PORCH-173): the standing facts the
	 * loop treats as always-present knowledge — the per-member injection
	 * document rendered fresh into every turn. Plain-language content only;
	 * the member-facing surfaces render it verbatim, never system internals.
	 * @returns {Promise<import("./types.js").Soul>}
	 */
	async essentials() {
		return (await this.#stores.soul.get("doc")) ?? DEFAULT_SOUL;
	}

	async #resolveAuthority(sessionId = null) {
		const resolver = this.#runtime.authority;
		if (!resolver) {
			throw new Error(
				"no authority resolver configured — member-derived authority is required before any tool executes (delegation law seam)",
			);
		}
		// PORCH-190: the acting turn's conversation may ride the resolution
		// as context (never as reach) — a workspace tool's provenance audit
		// carries the session id; the resolver may ignore it.
		const authority = await resolver(this.member.id, sessionId ?? undefined);
		if (authority?.memberId !== this.member.id) {
			throw new Error(
				`resolved authority does not match the acting member: entity is ${this.member.id}, authority names ${String(authority?.memberId ?? "nothing")} — refusing`,
			);
		}
		if (sessionId != null && authority?.sessionId == null) {
			return { ...authority, sessionId };
		}
		return authority;
	}

	/**
	 * One agent turn: append the member's input, assemble the turn's
	 * context through the memory engine (SOUL injection, the [Memory]
	 * section — carry-forward plus the session's prior topics as summaries
	 * — and the bounded active window), call the inference seam, execute
	 * any tool calls — memory tools on the agent's own stream, registry
	 * tools under member-derived authority — and settle the final answer,
	 * with the provenance line of record on every inference.
	 *
	 * Streaming: an optional `onToken(delta: string)` callback forwards the
	 * inference seam's partial deltas to the caller as they arrive. A
	 * provider MAY stream; the settled response stays the only thing the
	 * loop appends to memory — the stream never forks the record.
	 *
	 * PORCH-168: an optional `onTool(event)` callback reports every tool
	 * entry AS the loop appends it — { tool, ok, error, entry } where
	 * `entry` is the settled memory row of record (role "tool"). The loop
	 * appends first, reports second: the report never rides ahead of the
	 * record, and the callback is observational only (never a write path).
	 * Memory tools report the same way: they are the agent's own stream
	 * operations (PORCH-178), never registry/delegation/audit traffic.
	 *
	 * PORCH-165 reopen (Brian, Dec 15, 2026 — the turn rendering of record):
	 * an optional `onAgentEntry(entry)` callback reports every agent entry
	 * the turn appends AS it appends it — the per-round narration rows and
	 * the final answer alike — so the live surface renders the turn's real
	 * sequence (message / tool rows / message / tool rows / final message)
	 * instead of only the last message. The loop appends first, reports
	 * second; the callback is observational only. The turn renders prior
	 * in-turn messages for the whole turn and they persist in history
	 * afterward — nothing evaporates mid-turn or on settle.
	 *
	 * PORCH-181 — the loop contract of record:
	 *  - The cap is 50 tool-call iterations (DEFAULT_MAX_TOOL_TURNS), never
	 *    the shipped 6-iteration throw. At the cap the turn composes an
	 *    honest answer naming the cap — one final tool-free inference
	 *    round; a deterministic fallback line when that cannot answer —
	 *    and settles. Never a thrown error, never a silent truncation.
	 *  - An optional `signal` (an AbortSignal) is the abort seam: checked
	 *    at every iteration boundary, after every tool call, and carried on
	 *    the inference request (a mid-stream abort returns the provider's
	 *    partial answer). An aborted turn preserves its partial content in
	 *    the stream and settles `stopped: true` — an honest stop, never an
	 *    error, never a silent drop.
	 *  - An optional `onSteer()` drains the caller's pending-steer queue at
	 *    each iteration boundary: drained member messages enter the stream
	 *    (role "user") and ride the next assembly; `onSteered(entry)`
	 *    observes each appended one.
	 *  - An optional `onEvent(event)` reports the activity family as it
	 *    happens: thinking (each inference round's start), tool_call_start
	 *    and tool_call_end (with durations and status), provider_retry
	 *    (relayed from the inference seam), and turn_end (every exit path:
	 *    settled, capped, member-stopped). The events also persist on the
	 *    turn's final agent entry (`events`) — the durable half of the
	 *    family, never only live.
	 *  - Empty assistant rows never store: a tool-call round whose answer
	 *    text is empty records no agent entry (the tool rows carry the
	 *    round); each tool entry persists the call's argument payload
	 *    (`args`) so tool results re-enter the provider's context exactly
	 *    as they were called.
	 *
	 * An optional `notes: string[]` still rides the system message (the
	 * caller's standing family laws — the loop invents none); the memory
	 * ride itself is the engine's.
	 *
	 * PORCH-194 ac-6: a `trigger` option carries a scheduled fire as the
	 * trigger envelope (structured, invisible turn context — job id +
	 * originating conversation id as provenance). A trigger turn appends
	 * NO user entry: the instruction and its provenance ride the system
	 * composition only (`triggerEnvelopeNote`), so the transcript carries
	 * the trigger nowhere and the treated turn reads as the agent's own
	 * scheduled work. `text` and `trigger` are mutually exclusive —
	 * exactly one of them names the turn's work.
	 *
	 * PORCH-334: the work must be the turn's LIVE work on the wire — a
	 * wire conversation with no user row left the provider no turn to
	 * answer (the hollow-run exhibit). Every trigger round carries the
	 * wire-only anchor (`triggerWireAnchor`) as the inference request's
	 * final message; it never appends to the stream, so the invisibility
	 * law holds unchanged.
	 *
	 * PORCH-206: the heartbeat wake rides the SAME trigger machinery in its
	 * own class of record — a wake trigger carries `wakeId`, `kind:
	 * "todo_review"`, and its review instruction instead of a jobId; the
	 * envelope is composed for the wake (`wakeEnvelopeNote` path) and the
	 * same invisible-turn laws hold. PORCH-341: the approval-decision wake
	 * rides the same machinery in its own class of record — a trigger
	 * carrying `approvalId`, `decision`, the structured `outcome`, and the
	 * report instruction (`approvalEnvelopeNote` path). The envelope class
	 * carries ONE firing of record — a jobId, a wakeId, or an approvalId,
	 * never more.
	 *
	 * PORCH-178 topics: an explicit `topic` that differs from the
	 * conversation's active topic is a manual new topic (the runtime's
	 * internal topic-boundary flow; the outgoing topic enters the
	 * summarization pipeline). Without an explicit topic the conversation
	 * rides its active pointer, and after every settled turn the drift
	 * pipeline's cycle runs (fire-and-forget, never erroring the turn):
	 * the four-way evaluation on its cadence, the checkpoint audit on its
	 * milestones, and the refresh leg of the summarization pipeline.
	 *
	 * @param {{ text: string, topic?: string, session?: string, maxToolTurns?: number, onToken?: (delta: string) => void, onTool?: (event: { tool: string, ok: boolean, error: string | null, entry: object }) => void, onSteer?: () => Promise<Array<string | { text: string }>>, onSteered?: (entry: object) => void, onEvent?: (event: object) => void, onUserEntry?: (entry: object) => void, signal?: AbortSignal, notes?: string[], media?: { mime?: string, imageBase64: string, note?: string }[], trigger?: object }} input
	 * @returns {Promise<{ text: string, provenance: object, toolsUsed: string[], stopped?: boolean, stopReason?: string, capped?: boolean }>}
	 */
	async runTurn({ text, topic = null, session, maxToolTurns = DEFAULT_MAX_TOOL_TURNS, onToken, onTool, onAgentEntry, onUserEntry, onSteer, onSteered, onEvent, signal, notes, media, trigger }) {
		if ((text === undefined || text === null) && trigger == null) {
			throw new TypeError("AgentEntity.runTurn: text required (or a structured trigger envelope)");
		}
		if (text != null && trigger != null) {
			throw new TypeError("AgentEntity.runTurn: text and trigger are mutually exclusive — a turn rides one or the other, never both");
		}
		if (text != null && (typeof text !== "string" || text.length === 0)) {
			throw new TypeError("AgentEntity.runTurn: text required");
		}
		if (trigger != null) {
			// PORCH-206: the envelope class of record carries ONE firing of
			// record — a scheduled job (jobId), a heartbeat wake (wakeId,
			// PORCH-206), or an approval-decision wake (approvalId,
			// PORCH-341) — never both, never neither.
			const isJobTrigger = typeof trigger.jobId === "string" && Boolean(trigger.jobId.trim());
			const isWakeTrigger = typeof trigger.wakeId === "string" && Boolean(trigger.wakeId.trim());
			const isApprovalTrigger = typeof trigger.approvalId === "string" && Boolean(trigger.approvalId.trim());
			const firings = [isJobTrigger, isWakeTrigger, isApprovalTrigger].filter(Boolean).length;
			if (firings > 1) {
				throw new TypeError("AgentEntity.runTurn: a trigger carries one firing of record — a jobId, a wakeId, or an approvalId, never more than one");
			}
			if ((trigger.jobId != null && !isJobTrigger) || (trigger.wakeId != null && !isWakeTrigger) || (trigger.approvalId != null && !isApprovalTrigger)) {
				throw new TypeError("AgentEntity.runTurn: a trigger's firing of record (jobId, wakeId, or approvalId) is a non-empty string when carried");
			}
			if (!isJobTrigger && !isWakeTrigger && !isApprovalTrigger) {
				throw new TypeError("AgentEntity.runTurn: a trigger carries its jobId (the firing job of record)");
			}
			if (isWakeTrigger) {
				if (trigger.kind !== WAKE_TRIGGER_KIND) {
					throw new TypeError("AgentEntity.runTurn: a heartbeat wake carries its kind of record (todo_review)");
				}
				if (trigger.jobKind != null || trigger.schedule != null || trigger.action != null) {
					throw new TypeError("AgentEntity.runTurn: a heartbeat wake is a wake, never a job — it carries no job kind, schedule, or action");
				}
			}
			if (isApprovalTrigger) {
				// PORCH-341: the approval wake's pinned shape — a decision
				// (approved | refused), its structured outcome (or null while
				// nothing executed), and no job or wake machinery riding.
				if (trigger.decision !== "approved" && trigger.decision !== "refused") {
					throw new TypeError("AgentEntity.runTurn: an approval wake carries its decision of record (approved or refused)");
				}
				if (trigger.outcome != null && (typeof trigger.outcome !== "object" || Array.isArray(trigger.outcome))) {
					throw new TypeError("AgentEntity.runTurn: an approval wake's outcome is a structured object or null");
				}
				if (trigger.kind != null && trigger.kind !== APPROVAL_TRIGGER_KIND) {
					throw new TypeError(`AgentEntity.runTurn: an approval wake carries its kind of record (${APPROVAL_TRIGGER_KIND})`);
				}
				if (trigger.jobKind != null || trigger.schedule != null || trigger.action != null) {
					throw new TypeError("AgentEntity.runTurn: an approval wake is a report, never a job — it carries no job kind, schedule, or action");
				}
			}
			if (typeof trigger.instruction !== "string" || !trigger.instruction.trim()) {
				throw new TypeError("AgentEntity.runTurn: a trigger carries its instruction (the job's work of record)");
			}
			if (trigger.conversationId != null && (typeof trigger.conversationId !== "string" || !trigger.conversationId.trim())) {
				throw new TypeError("AgentEntity.runTurn: a trigger's provenance names its originating conversation (or carries null)");
			}
			// PORCH-201: the fired job's kind, structured schedule, and action may
			// ride the trigger (the provenance the engine attaches) — optional,
			// and a carried one must be its own shape (never a fake string blob).
			if (trigger.jobKind != null && (typeof trigger.jobKind !== "string" || !trigger.jobKind.trim())) {
				throw new TypeError("AgentEntity.runTurn: a trigger's jobKind names the fired job's kind (a string, when carried)");
			}
			if (trigger.schedule != null && (typeof trigger.schedule !== "object" || Array.isArray(trigger.schedule))) {
				throw new TypeError("AgentEntity.runTurn: a trigger's schedule rides the fired job's structured schedule (an object, when carried)");
			}
			if (trigger.action != null && (typeof trigger.action !== "object" || Array.isArray(trigger.action))) {
				throw new TypeError("AgentEntity.runTurn: a trigger's action rides the fired job's action (an object, when carried)");
			}
		}
		if ((topic !== null && topic !== undefined) && (typeof topic !== "string" || topic.trim().length === 0)) {
			throw new TypeError("AgentEntity.runTurn: topic must be a non-empty string when given");
		}
		// PORCH-209: the turn's optional vision payload — the images a
		// referenced post brought into the conversation. The loop carries it
		// to the inference seam's `media` field verbatim and NEVER stores it:
		// media exists only inside the turn being processed (it never enters
		// the memory stream, never a context document, never a summary).
		if (media !== undefined) {
			if (!Array.isArray(media) || media.some((item) => !item || typeof item !== "object" || typeof item.imageBase64 !== "string" || !item.imageBase64)) {
				throw new TypeError("AgentEntity.runTurn: media must be an array of { mime?, imageBase64 } image rows (base64 pixel payloads), or omitted");
			}
		}
		if (session !== undefined && (typeof session !== "string" || session.trim().length === 0)) {
			throw new TypeError("AgentEntity.runTurn: session must be a non-empty string");
		}
		const sid = session ?? SESSION_DEFAULT;
		// PORCH-209: the turn's optional vision payload — the images the
		// member brought into the conversation (a referenced post's media,
		// a composer attachment) PLUS any image rows a tool result promoted
		// mid-turn (the workspace-read path: the agent opens an image file,
		// the pixels ride the result as media rows). The accumulator feeds
		// every inference round of the turn and is NEVER stored: media
		// exists only inside the turn being processed (it never enters the
		// memory stream, never a context document, never a summary).
		const turnMedia = Array.isArray(media) ? [...media] : [];
		// The active topic of record: the conversation's pointer, or a
		// manual new topic when the caller named one explicitly (the
		// runtime's boundary move — the outgoing topic enters the
		// summarization pipeline, nothing rewritten).
		const resolved = await this.engine.resolveTopic({ session: sid, explicitTopic: topic ?? undefined });
		const activeTopic = resolved.topic;
		await this.topics.ensure(activeTopic);
		// PORCH-194 ac-6: a trigger turn appends NO user entry — the
		// trigger envelope rides the system composition invisibly (its
		// instruction renders nowhere in the transcript). A text turn
		// appends the member's input as always.
		const triggerNote = trigger != null ? triggerEnvelopeNote(trigger) : null;
		// PORCH-334: the wire-only turn anchor rides the inference request's
		// messages (never the stream) when the turn is a trigger — the live
		// turn of record for the envelope's work (see triggerWireAnchor).
		const wireAnchor = triggerNote != null ? { role: "user", content: triggerWireAnchor(trigger) } : null;
		if (trigger == null) {
			// PORCH-236: the appended user entry reports through the loop's
			// observational seam (`onUserEntry`) — the hub surfaces it to the
			// member from the append itself, so per-conversation parallel
			// turns never need to guess which turn's first inference appended
			// it (the seam carries the entry by value, exactly as appended).
			const userEntry = await this.memory.append({ role: "user", text, topic: activeTopic, session: sid });
			if (userEntry && typeof onUserEntry === "function") onUserEntry(userEntry);
		}
		// PORCH-340 (pair 11, "heartbeat is not a conversation"): on a
		// heartbeat wake pass the loop's rows journal IN-TURN only —
		// narration, tool records, and the final composition never append to
		// the member's conversation stream (no store record reads like
		// heartbeat narration in a conversation; nothing renders live or in
		// replay). The journal re-enters the next round's context through
		// engine.assemble (the same wire shape the stream rows take), so
		// multi-round wake reviews keep their continuity — the storage
		// suppression is exactly that, never a context loss. The pass's
		// output exits only through the hub's settle machinery (the
		// qualifying-post seam of record).
		const wakePass = trigger != null && trigger.kind === WAKE_TRIGGER_KIND;
		/** @type {object[] | null} the pass's in-turn journal (wake passes only) */
		const inTurn = wakePass ? [] : null;
		/** @returns {object[]} the journal rows for context re-entry */
		const journalRows = () => (inTurn ?? []).map((row) => ({
			role: row.role === "tool" ? "tool" : "assistant",
			content: row.content,
			...(row.tool ? { tool: row.tool } : {}),
			...(row.args !== undefined ? { args: row.args } : {}),
		}));
		const toolsUsed = [];
		// PORCH-165 reopen (Dec 15, 2026): every agent entry reports as the
		// loop appends it (observational only) — the caller renders the
		// turn's real sequence live, nothing evaporates on settle.
		const reportAgentEntry = (entry) => {
			if (entry && typeof onAgentEntry === "function") onAgentEntry(entry);
		};
		// The activity family of record: every event collected across the
		// turn, emitted live through `onEvent` as it lands and persisted on
		// the turn's final agent entry.
		const events = [];
		const emit = (event) => {
			const row = { ...event, at: event.at ?? new Date().toISOString() };
			events.push(row);
			if (typeof onEvent === "function") onEvent(row);
			return row;
		};
		// The honest stop path: the partial content carries into the stream
		// (an empty partial stores no row), the turn settles stopped —
		// never an error, never a silent drop.
		const stop = async (partial = "") => {
			const carried = typeof partial === "string" && partial.trim().length > 0 ? partial : "";
			emit({ type: "turn_end", reason: "member" });
			if (carried) {
				if (wakePass) {
					// PORCH-340: the pass journals its carried partial — the
					// stream stays clean.
					inTurn.push({ role: "assistant", content: carried });
				} else {
					const entry = await this.memory.append({ role: "agent", text: carried, topic: activeTopic, session: sid, events: [...events] });
					reportAgentEntry(entry);
				}
			}
			this.#postTurn(sid);
			return { text: carried, provenance: this.lastProvenance, toolsUsed, ...(wakePass ? { journal: journalRows() } : {}), stopped: true, stopReason: "member" };
		};

		for (let turn = 0; ; turn++) {
			if (signal?.aborted) {
				return await stop();
			}
			// The pending-steer drain rides the iteration boundary: the
			// caller's queue empties into the stream (role "user"), so the
			// drained messages enter THIS assembly — mid-turn context,
			// exactly once, nothing guessed.
			if (typeof onSteer === "function") {
				const drained = await onSteer();
				for (const item of Array.isArray(drained) ? drained : []) {
					const noteText = typeof item === "string" ? item : item?.text;
					if (typeof noteText !== "string" || noteText.trim().length === 0) continue;
					const entry = await this.memory.append({ role: "user", text: noteText, topic: activeTopic, session: sid });
					if (typeof onSteered === "function") onSteered(entry);
				}
			}
			if (turn >= maxToolTurns) {
				// The cap of record: the turn ends with an honest composed
				// answer naming the cap — one final tool-free round; when
				// that cannot answer, the deterministic line stands. Never
				// a throw, never a silent truncation.
				emit({ type: "thinking", round: turn + 1, capped: true });
				const assembly = await this.engine.assemble({ session: sid, notes: triggerNote ? [...(notes ?? []), triggerNote] : notes, journal: journalRows() });
				const messages = [
					{ role: "system", content: `${assembly.system}\n\n${CAP_LAW(maxToolTurns)}` },
					...assembly.window,
					...(wireAnchor != null ? [wireAnchor] : []),
				];
				let answer = "";
				try {
					const response = await this.#runtime.inference.complete({
						memberId: this.member.id,
						sessionId: this.#runtime.sessionId,
						messages,
						tools: [],
						...(turnMedia.length > 0 ? { media: [...turnMedia] } : {}),
						...(typeof onToken === "function" ? { onToken } : {}),
					});
					this.#noteProvenance(response);
					this.#runtime.logLine(
						this.member.id,
						`inference: ${this.lastProvenance.provider} (${this.lastProvenance.providerClass}) model ${this.lastProvenance.modelId ?? "unspecified"} composed the capped turn's answer`,
					);
					answer = String(response?.text ?? "").trim();
				} catch {
					// The capped compose cannot ride (provider down et al.):
					// the deterministic honest line stands — the cap never
					// becomes a failure of the turn.
					answer = "";
				}
				const carried = answer.length > 0
					? answer
					: `I reached my tool-call cap for this turn (${maxToolTurns}) and stopped using tools rather than guessing — everything above stands as recorded.`;
				emit({ type: "turn_end", reason: "cap", capped: true, cap: maxToolTurns });
				if (wakePass) {
					// PORCH-340: the pass journals its capped close — the stream
					// stays clean; the machinery line exits through the settle.
					inTurn.push({ role: "assistant", content: carried });
				} else {
					const cappedEntry = await this.memory.append({ role: "agent", text: carried, topic: activeTopic, session: sid, events: [...events] });
					reportAgentEntry(cappedEntry);
				}
				this.#postTurn(sid);
				return { text: carried, provenance: this.lastProvenance, toolsUsed: [...toolsUsed], ...(wakePass ? { journal: journalRows() } : {}), capped: true };
			}
			// The context of record (PORCH-178): SOUL + the caller's laws +
			// the [Memory] section — carried topics (title + summary +
			// topicId cross-session; [DEPRECATED] title-only) + the
			// conversation's prior topics as summaries — over the bounded
			// active window in full. The prefix never carries raw full
			// history; the one store keeps every word retrievable.
			emit({ type: "thinking", round: turn + 1 });
			const assembly = await this.engine.assemble({ session: sid, notes: triggerNote ? [...(notes ?? []), triggerNote] : notes, journal: journalRows() });
			const messages = [{ role: "system", content: assembly.system }, ...assembly.window, ...(wireAnchor != null ? [wireAnchor] : [])];
			const response = await this.#runtime.inference.complete({
				memberId: this.member.id,
				sessionId: this.#runtime.sessionId,
				messages,
				tools: await this.#toolDescriptors(),
				...(turnMedia.length > 0 ? { media: [...turnMedia] } : {}),
				...(typeof onToken === "function" ? { onToken } : {}),
				...(signal ? { signal } : {}),
				...(typeof onEvent === "function" ? { onRetry: (retry) => emit({ type: "provider_retry", ...retry }) } : {}),
			});
			this.#noteProvenance(response);
			this.#runtime.logLine(
				this.member.id,
				`inference: ${this.lastProvenance.provider} (${this.lastProvenance.providerClass}) model ${this.lastProvenance.modelId ?? "unspecified"} answered`,
			);
			if (signal?.aborted) {
				// A mid-stream abort: the provider returned what it had —
				// the partial carries into the stream and the turn stops.
				return await stop(String(response?.text ?? ""));
			}
			const calls = Array.isArray(response?.toolCalls) ? response.toolCalls : [];
			// PORCH-275: the no-reply terminal state's deterministic close.
			// The judgment to stay silent stays with the agent (persona and
			// prompt side); the runtime provides the capability: calling the
			// quiet close alone ends the turn with NO member-facing message —
			// no narration stores (the round's words are never the member's
			// copy), no tool row renders, and the settle carries
			// { text: "", silentClose: true }. The empty-text close below
			// stays as the second form of the same terminal state.
			if (calls.length === 1 && calls[0]?.name === QUIET_CLOSE_TOOL) {
				if (signal?.aborted) {
					return await stop();
				}
				emit({ type: "turn_end", reason: "settled", empty: true, silentClose: true });
				this.#postTurn(sid);
				return { text: "", provenance: this.lastProvenance, toolsUsed: [...toolsUsed], ...(wakePass ? { journal: journalRows() } : {}), silentClose: true };
			}
			if (calls.length === 0) {
				const answerText = String(response?.text ?? "");
				if (isEffectivelyEmpty(answerText)) {
					// PORCH-340: effective emptiness is silence — the empty-final
					// no-row law extends to the effectively-empty classes
					// (whitespace-only, emoji-only, filler one-liners): nothing
					// stores, nothing renders, nothing notifies.
					emit({ type: "turn_end", reason: "settled", empty: true, silence: "effective-empty" });
					this.#postTurn(sid);
					return { text: "", provenance: this.lastProvenance, toolsUsed, ...(wakePass ? { journal: journalRows() } : {}), silence: "effective-empty" };
				}
				if (answerText.length > 0) {
					emit({ type: "turn_end", reason: "settled" });
					if (wakePass) {
						// PORCH-340: the pass is not a conversation — the wake's
						// compositions journal for in-turn context only; they never
						// store as a conversation row. The pass's output exits
						// through the hub's settle machinery (the qualifying-post
						// seam), never through this stream.
						inTurn.push({ role: "assistant", content: String(response.text) });
					} else {
						const finalEntry = await this.memory.append({ role: "agent", text: answerText, topic: activeTopic, session: sid, events: [...events] });
						reportAgentEntry(finalEntry);
					}
				} else {
					// An empty final composition stores no assistant row —
					// the member's stream never carries an empty agent row.
					emit({ type: "turn_end", reason: "settled", empty: true });
				}
				this.#postTurn(sid);
				return { text: answerText, provenance: this.lastProvenance, toolsUsed, ...(wakePass ? { journal: [...inTurn] } : {}) };
			}
			// A tool-call round's narration stores only when it says
			// something — the empty agent rows the live defect stored are
			// retired with the fixed round.
			if (String(response?.text ?? "").trim().length > 0) {
				if (wakePass) {
					// PORCH-340: the pass is not a conversation — narration journals.
					inTurn.push({ role: "assistant", content: String(response.text) });
				} else {
					const narration = await this.memory.append({ role: "agent", text: String(response.text), topic: activeTopic, session: sid });
					reportAgentEntry(narration);
				}
			}
			for (const call of calls) {
				if (signal?.aborted) {
					return await stop();
				}
				if (!call || typeof call.name !== "string" || !call.name) {
					throw new Error("inference returned a tool call without a name — refusing the turn");
				}
				emit({ type: "tool_call_start", tool: call.name });
				const startedAt = Date.now();
				let outcome;
				if (call.name === QUIET_CLOSE_TOOL) {
					// The contract of record (every advertised tool executes or
					// refuses plainly): a quiet close beside real work is not
					// a silence — it refuses plainly (never executed), the
					// refusal stores as the round's one honest outcome, and
					// the rest of the round's calls proceed. The close ends a
					// turn only alone.
					this.#runtime.logRefusal({
						kind: "tool",
						memberId: this.member.id,
						tool: call.name,
						reason: "the quiet close carries no tool work beside it — finish that work first, then end the turn silently on its own",
					});
					outcome = { ok: false, error: "The quiet close is how you end a turn when nothing needs telling — it cannot ride beside tool calls. Finish that work first, then call it alone." };
				} else if (MEMORY_TOOL_NAMES.includes(call.name)) {
					// The agent's own stream operation (PORCH-178): no
					// registry, no authority resolution, no delegation check,
					// no audit row — the agent's memory is its own.
					try {
						const result = await this.engine.executeMemoryTool(call.name, call.args ?? {}, { session: sid });
						outcome = { ok: true, result: result ?? null };
						toolsUsed.push(call.name);
					} catch (err) {
						this.#runtime.logRefusal({ kind: "memory-tool", memberId: this.member.id, tool: call.name, reason: err.message });
						outcome = { ok: false, error: err.message };
					}
				} else {
					try {
						const authority = await this.#resolveAuthority(sid);
						const result = await this.#runtime.tools.execute(call.name, call.args ?? {}, authority);
						outcome = { ok: true, result: result ?? null };
						toolsUsed.push(call.name);
					} catch (err) {
						this.#runtime.logRefusal({ kind: "tool", memberId: this.member.id, tool: call.name, reason: err.message });
						outcome = { ok: false, error: err.message };
					}
				}
				// PORCH-209 tool-sight promotion: a successful tool result may
				// carry image rows (most notably workspace_read on an image
				// file). The rows join the turn's media accumulator for the
				// turn's remaining inference rounds — subject to the same
				// turn cap discipline the referenced-media payload carries —
				// and the stream of record stores the outcome with the pixel
				// payloads stripped: media never enters the memory stream.
				if (outcome.ok) {
					const promoted = promoteToolResultMedia(outcome.result, { cap: Math.max(TOOL_RESULT_MEDIA_CAP - turnMedia.length, 0) });
					if (promoted.rows.length > 0) {
						turnMedia.push(...promoted.rows);
						outcome = { ...outcome, result: promoted.result };
					}
				}
				// The record first, the report second (PORCH-168): the entry is
				// the stream of record; onTool observes it — refusals included,
				// so the conversation surface can render them inline. The
				// call's argument payload rides the entry (PORCH-181) so the
				// wire projection re-enters it exactly as it was called.
				// PORCH-314: the record's text is capped under the storage
				// seam's real bounds BEFORE the append — an oversized outcome
				// (the trigger of record: a whole-conversation recall whose
				// serialized text hit the driver's 17 MiB common buffer,
				// ERR_OUT_OF_RANGE, bound 17825792, received 17825794) records
				// its bounded excerpt honestly instead of wedging the turn.
				const recordOutcome = capToolRecord(outcome) ?? outcome;
				let recordedEntry = null;
				if (wakePass) {
					// PORCH-340: the pass journals its tool records — they
					// re-enter the next round's context through engine.assemble
					// and never store as conversation rows; the audit row below
					// (and every surface trace) is machinery-only.
					inTurn.push({ role: "tool", content: JSON.stringify(recordOutcome), tool: call.name, args: call.args ?? {} });
				} else {
					recordedEntry = await this.memory.append({ role: "tool", text: JSON.stringify(recordOutcome), topic: activeTopic, session: sid, tool: call.name, args: call.args ?? {} });
				}
				emit({
					type: "tool_call_end",
					tool: call.name,
					durationMs: Date.now() - startedAt,
					ok: Boolean(outcome.ok),
					error: outcome.ok ? null : outcome.error ?? null,
					...(recordedEntry ? { entryId: recordedEntry.id } : {}),
				});
				if (recordedEntry && typeof onTool === "function") {
					onTool({ tool: recordedEntry.tool, ok: outcome.ok, error: outcome.ok ? null : outcome.error ?? null, entry: recordedEntry });
				}
			}
		}
	}

	/**
	 * The always-on drift cycle fires after every settled turn,
	 * fire-and-forget: a failure inside the cycle (a provider hiccup, an
	 * unparseable drift reply) lands on the runtime's own trail and never
	 * errors the settled turn.
	 * @returns {void}
	 */
	#postTurn(sid) {
		this.engine
			.driftCycle({ session: sid })
			.catch((failure) => this.#runtime.logLine(this.member.id, `drift cycle skipped: ${failure?.message ?? "unknown failure"}`));
	}
}
