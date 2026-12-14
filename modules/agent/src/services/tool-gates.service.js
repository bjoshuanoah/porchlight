import { TOOL_GATE_FAMILIES } from "@porchlight/agent-runtime";

/**
 * The owner tool gates (PORCH-189, PORCH-I-013 pair 1): one ToolGate
 * document per tool family, owned and flipped by the hub admin from the AI
 * settings family. A disabled family never enters the agent's declared set
 * and a direct call refuses with plain language. Gates decide EXISTENCE;
 * the delegation law (scopes) decides REACH — never one mechanism pretending
 * to be both.
 *
 * Flips apply live: every composition reads the gate of record from the
 * collection per call (the next turn re-resolves; no restart), and every
 * flip lands an agent-audit row (type "tool-gate-flip", detail
 * { toolKey, from, to }).
 *
 * The family list of record is the runtime package's TOOL_GATE_FAMILIES:
 * workspace, search, fetch, reader, pdf, image, social, jobs. (The home
 * families are registry tools of the already-shipped vertical and are not
 * owner-gateable in pair 1.)
 */
export class ToolGateService {
	/**
	 * @param {import("@porchlight/shared").CollectionLike} gates the "tool_gates" collection
	 * @param {import("./audit.service.js").AgentAuditService} audit
	 * @param {{ isAdmin: (did: string) => Promise<boolean> | boolean, actorDid: string }} flip identity
	 * @param {() => string} [now]
	 * @param {(() => Promise<Array<{ toolKey: string, dependency: string, state: "ok" | "down", reason: string | null }>>) | null} [dependencies]
	 *   The tool-dependency state provider of record (runtime-setup
	 *   provisioning reports here): when a family's dependency is down, the
	 *   gate surface renders that family's disabled-with-reason state — the
	 *   owner gate never claims a tool that cannot run.
	 */
	constructor(gates, audit, { isAdmin = null, dependencies = null } = {}, now = defaultNow) {
		if (!gates || typeof gates.findOne !== "function" || typeof gates.insertOne !== "function") {
			throw new TypeError("ToolGateService: the tool_gates collection is required");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("ToolGateService: the agent audit service is required (flips are audited, never silent)");
		}
		if (isAdmin != null && typeof isAdmin !== "function") {
			throw new TypeError("ToolGateService: isAdmin must be a (did) => boolean seam");
		}
		if (dependencies != null && typeof dependencies !== "function") {
			throw new TypeError("ToolGateService: dependencies must be a () => family dependency-state provider");
		}
		this.gates = gates;
		this.audit = audit;
		this.isAdmin = isAdmin;
		this.dependencies = dependencies;
		this.now = now;
	}

	/** A family key outside the family list of record refuses. */
	#assertFamily(toolKey) {
		if (!TOOL_GATE_FAMILIES.includes(toolKey)) {
			throw error("E_TOOL_GATE_UNKNOWN", `Unknown tool family: ${JSON.stringify(toolKey)} — the families of record are ${TOOL_GATE_FAMILIES.join(", ")}.`);
		}
	}

	/** The gate of record for one family, read LIVE from the collection (flips apply on the next resolve — no restart). */
	async enabled(toolKey) {
		this.#assertFamily(toolKey);
		const doc = await this.gates.findOne({ _id: toolKey });
		return doc ? !!doc.enabled : true; // no document = the family's enabled default
	}

	/** The full owner surface: every family's gate of record with its dependency state and its flip history, newest first. */
	async surface() {
		const familyRows = await Promise.all(
			TOOL_GATE_FAMILIES.map(async (toolKey) => {
				const doc = await this.gates.findOne({ _id: toolKey });
				return {
					toolKey,
					enabled: doc ? !!doc.enabled : true,
					updatedBy: doc?.updatedBy ?? null,
					updatedAt: doc?.updatedAt ?? null,
				};
			}),
		);
		const dependencyRows = (await this.dependencies?.()) ?? [];
		const byFamily = new Map(dependencyRows.map((row) => [row.toolKey, row]));
		return {
			families: familyRows.map((row) => {
				const dependency = byFamily.get(row.toolKey) ?? null;
				return {
					...row,
					// The owner gate never claims a tool that cannot run: a
					// dependency-down family renders its disabled state with the
					// plain reason, enabled or not.
					runnable: row.enabled && (!dependency || dependency.state === "ok"),
					dependency: dependency
						? { dependency: dependency.dependency, state: dependency.state, reason: dependency.reason }
						: null,
				};
			}),
			history: await this.flipHistory({ limit: 20 }),
		};
	}

	/** The recent flip rows of record (the surface's history), newest first. */
	async flipHistory({ limit = 20 } = {}) {
		const { rows } = await this.audit.list({ limit: 500 });
		return rows.filter((row) => row.type === "tool-gate-flip").slice(0, Math.max(1, limit));
	}

	/** The owner flips one gate: the write of record + its audited flip row. */
	async set({ actorDid, toolKey, enabled }) {
		if (!((await this.isAdmin?.(actorDid)) === true)) {
			throw error("E_NOT_PERMITTED", "Only the hub admin can manage the owner tool gates.");
		}
		this.#assertFamily(toolKey);
		if (typeof enabled !== "boolean") {
			throw error("E_TOOL_GATE_BODY", "A gate flip carries { toolKey, enabled: boolean } — nothing else flips a family.");
		}
		const current = await this.gates.findOne({ _id: toolKey });
		const from = current ? !!current.enabled : true;
		if (from === enabled) {
			// Equal flips are no-ops: the state of record already matches — no
			// write, no flip row (a no-op is not a flip).
			return { toolKey, enabled: from, updatedAt: current?.updatedAt ?? null };
		}
		const at = this.now();
		await this.gates.updateOne({ _id: toolKey }, { $set: { enabled, updatedBy: actorDid, updatedAt: at }, upsert: true });
		await this.audit.record({
			type: "tool-gate-flip",
			actorIdentityRef: actorDid,
			detail: { toolKey, from, to: enabled },
			outcome: "recorded",
		});
		return { toolKey, enabled, updatedAt: at };
	}
}

function error(code, message) {
	const e = new Error(message);
	e.code = code;
	return e;
}

function defaultNow() {
	return new Date().toISOString();
}
