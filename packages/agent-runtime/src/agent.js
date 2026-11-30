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

/** @typedef {import("./runtime.js").AgentRuntime} AgentRuntime */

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

	/** @returns {Promise<string>} the rendered SOUL injection of record */
	async soulInjection() {
		const doc = (await this.#stores.soul.get("doc")) ?? DEFAULT_SOUL;
		return renderSoulInjection(doc);
	}

	#toolDescriptors() {
		return this.#runtime.tools ? this.#runtime.tools.list() : [];
	}

	// ——— PORCH-173: member memory management — the curation seams of record ———
	//
	// A curation record is stream content ({MemoryStream.curate}), never a
	// separate store. Two write paths, one store, one precedence law: the
	// member's remember/set-down is protected in BOTH directions — an
	// agent-side write against a member-protected topic refuses fail closed
	// and lands on the refusal trail (the agent never does more than its
	// member chose). Full history keeps every word under every curation.

	/**
	 * The member's own memory curation (the "agent remembers this topic"
	 * member write): always allowed — the member's memory is the member's
	 * own, and their choice of record is law from the moment it lands.
	 * @param {{ action: "remember"|"set-down", topic: string, at?: string }} input
	 * @returns {Promise<object>} the appended curation record
	 */
	async memberCurate({ action, topic, at }) {
		const actor = "member";
		const record = await this.memory.curate({ action, topic, actor, at });
		this.#runtime.logLine(this.member.id, `member memory: ${action} “${topic}”`);
		return record;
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
	 * The agent's own curation write ("the agent curates on its own as it
	 * works"): refuses fail closed when the topic is member-protected —
	 * the member chose, and a curation refusal audits and trails exactly
	 * like a delegation refusal. Otherwise the record lands with agent
	 * attribution (the honest view renders member-set vs agent-curated).
	 * @param {{ action: "remember"|"set-down", topic: string, at?: string }} input
	 * @returns {Promise<object>} the appended curation record
	 */
	async agentCurate({ action, topic, at }) {
		if (await MemoryStream.topicIsMemberProtected(this.memory, topic)) {
			const attempt = { memberId: this.member.id, topic, action };
			this.#runtime.logRefusal({
				kind: "curation",
				...attempt,
				reason: "a member choice of record protects this topic — agent curation never overrides a member remember or set-down",
			});
			throw new AgentCurationError(
				`refused ${action} on topic ${JSON.stringify(topic)} for member ${this.member.id}: the member's own curation of record protects this topic`,
				attempt,
			);
		}
		const record = await this.memory.curate({ action, topic, actor: "agent", at });
		this.#runtime.logLine(this.member.id, `agent memory: ${action} “${topic}”`);
		return record;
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

	async #resolveAuthority() {
		const resolver = this.#runtime.authority;
		if (!resolver) {
			throw new Error(
				"no authority resolver configured — member-derived authority is required before any tool executes (delegation law seam)",
			);
		}
		const authority = await resolver(this.member.id);
		if (authority?.memberId !== this.member.id) {
			throw new Error(
				`resolved authority does not match the acting member: entity is ${this.member.id}, authority names ${String(authority?.memberId ?? "nothing")} — refusing`,
			);
		}
		return authority;
	}

	#toChatMessage(entry) {
		const role = entry.role === "agent" ? "assistant" : entry.role;
		return { role, content: entry.text };
	}

	/**
	 * One agent turn: append the member's input, render the SOUL injection,
	 * resolve the running history, call the inference seam, execute any tool
	 * calls under member-derived authority, and settle the final answer —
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
	 * An optional `notes: string[]` rides the system message (rendered
	 * after the SOUL injection); the caller carries standing family laws —
	 * the loop invents none.
	 *
	 * @param {{ text: string, topic?: string, session?: string, maxToolTurns?: number, onToken?: (delta: string) => void, onTool?: (event: { tool: string, ok: boolean, error: string | null, entry: object }) => void, notes?: string[] }} input
	 * @returns {Promise<{ text: string, provenance: object, toolsUsed: string[] }>}
	 */
	async runTurn({ text, topic = "general", session, maxToolTurns = 6, onToken, onTool, notes }) {
		if (typeof text !== "string" || text.length === 0) {
			throw new TypeError("AgentEntity.runTurn: text required");
		}
		if (session !== undefined && (typeof session !== "string" || session.trim().length === 0)) {
			throw new TypeError("AgentEntity.runTurn: session must be a non-empty string");
		}
		const sid = session ?? SESSION_DEFAULT;
		// The conversation's own history is the context of record (PORCH-172):
		// one session on the member's memory stream, read by session — the
		// other conversations' entries never ride this turn's assembly, and
		// the default conversation coalesces the pre-session single-pane
		// history. Nothing is read from anywhere but the one stream.
		const chat = async () => (await this.memory.bySession(sid)).map((e) => this.#toChatMessage(e));
		await this.topics.ensure(topic);
		await this.memory.append({ role: "user", text, topic, session: sid });
		const toolsUsed = [];
		// The caller's standing laws ride the system message after the SOUL
		// injection — observational context the member-facing surface carries
		// (PORCH-168's honest-capability law); the loop invents none.
		const noteRide = Array.isArray(notes) && notes.length > 0 ? `\n\n${notes.join("\n\n")}` : "";

		for (let turn = 0; ; turn++) {
			const messages = [
				{ role: "system", content: `${await this.soulInjection()}${noteRide}` },
				...(await chat()),
			];
			if (turn >= maxToolTurns) {
				throw new Error(`agent loop exceeded maxToolTurns (${maxToolTurns}) without a settled answer — never silent`);
			}

			const response = await this.#runtime.inference.complete({
				memberId: this.member.id,
				sessionId: this.#runtime.sessionId,
				messages,
				tools: this.#toolDescriptors(),
				...(typeof onToken === "function" ? { onToken } : {}),
			});
			const routed = Array.isArray(this.#runtime.inference.providerClasses);
			this.lastProvenance = {
				provider: this.#runtime.inference.name,
				providerClass: routed ? (response?.providerClass ?? null) : this.#runtime.inference.providerClass,
				modelId: response?.modelId ?? null,
				at: new Date().toISOString(),
			};
			this.#runtime.logLine(
				this.member.id,
				`inference: ${this.lastProvenance.provider} (${this.lastProvenance.providerClass}) model ${this.lastProvenance.modelId ?? "unspecified"} answered`,
			);

			const calls = Array.isArray(response?.toolCalls) ? response.toolCalls : [];
			if (calls.length === 0) {
				await this.memory.append({ role: "agent", text: String(response?.text ?? ""), topic, session: sid });
				return { text: String(response?.text ?? ""), provenance: this.lastProvenance, toolsUsed };
			}

			await this.memory.append({ role: "agent", text: String(response?.text ?? ""), topic, session: sid });
			for (const call of calls) {
				if (!call || typeof call.name !== "string" || !call.name) {
					throw new Error("inference returned a tool call without a name — refusing the turn");
				}
				let outcome;
				try {
					const authority = await this.#resolveAuthority();
					const result = await this.#runtime.tools.execute(call.name, call.args ?? {}, authority);
					outcome = { ok: true, result: result ?? null };
					toolsUsed.push(call.name);
				} catch (err) {
					this.#runtime.logRefusal({ kind: "tool", memberId: this.member.id, tool: call.name, reason: err.message });
					outcome = { ok: false, error: err.message };
				}
				// The record first, the report second (PORCH-168): the entry is
				// the stream of record; onTool observes it — refusals included,
				// so the conversation surface can render them inline.
				const entry = await this.memory.append({ role: "tool", text: JSON.stringify(outcome), topic, session: sid, tool: call.name });
				if (typeof onTool === "function") {
					onTool({ tool: entry.tool, ok: outcome.ok, error: outcome.ok ? null : outcome.error ?? null, entry });
				}
			}
		}
	}
}
