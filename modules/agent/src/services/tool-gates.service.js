import { TOOL_GATE_FAMILIES } from "@porchlight/agent-runtime";
import { TOOL_DEPENDENCY_CONSUMERS } from "@porchlight/shared";

/**
 * The one-line capability description per owner-gate family (the Tools
 * surface's plain-language line; the presentation text of record for pair
 * 7 — the machinery stays pair-1's).
 */
export const TOOL_FAMILY_CAPABILITIES = Object.freeze({
	workspace: "The member agent's own file store — list, read, write, delete, parse, and deliver files.",
	search: "Web search on a free provider — titles, links, and snippets.",
	fetch: "Full HTTP requests the agent makes for its member — method, URL, headers, body.",
	reader: "Loads JavaScript-heavy pages and returns readable text — a reader, never an actor.",
	pdf: "Composes text and rich-layout documents as PDFs into the workspace.",
	image: "Generates images locally and lands model file output in the workspace.",
	social: "Reads what the member can see and drafts posts the member publishes.",
	jobs: "Reminders and recurring agent turns on schedules the member manages.",
	code: "Runs the agent's own Python venv beside the workspace — agent-written scripts and pip installs, jailed, bounded, audited.",
});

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
 * workspace, search, fetch, reader, pdf, image, social, jobs, code. (The home
 * families are registry tools of the already-shipped vertical and are not
 * owner-gateable in pair 1.)
 */
export class ToolGateService {
	/**
	 * @param {import("@porchlight/shared").CollectionLike} gates the "tool_gates" collection
	 * @param {import("./audit.service.js").AgentAuditService} audit
	 * @param {{ isAdmin: (did: string) => Promise<boolean> | boolean, dependencies?: (() => Promise<Array<{ toolKey: string, dependency: string, state: "provisioned" | "missing" | "failed", reason: string | null, installedAt: string | null }>>) | null, names?: ((dids: string[]) => Promise<Array<{ did: string, displayName: string | null }>>) | null }} seams
	 *   The seam block: `dependencies` is the tool-dependency state provider
	 *   of record (runtime-setup provisioning reports here): when a family's
	 *   dependency is missing or failed, the gate surface renders that
	 *   family's disabled-with-reason state — the owner gate never claims a
	 *   tool that cannot run. `names` is the identity-plane display-name
	 *   resolver (member names, never DIDs — PORCH-169's law carries onto
	 *   this surface): the recent-activity actor resolves through it before
	 *   the row reaches the client; an unresolved identity renders "Unknown
	 *   member" and a null (boot/setup-attributed) actor renders "the hub",
	 *   never a raw DID.
	 */
	constructor(gates, audit, { isAdmin = null, dependencies = null, names = null } = {}, now = defaultNow) {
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
		if (names != null && typeof names !== "function") {
			throw new TypeError("ToolGateService: names must be a (dids) => display-names resolver");
		}
		this.gates = gates;
		this.audit = audit;
		this.isAdmin = isAdmin;
		this.dependencies = dependencies;
		this.names = names;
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

	/** The full owner surface: every family's gate of record, its capability line, its dependency state of record, and its recent activity from the audit family — all read live from the pair-1 documents, never a parallel copy. */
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
		// A family can consume more than one dependency (the workspace rides
		// engine AND parsers): the family's rendered dependency of record is
		// the most BLOCKING one — failed beats missing beats provisioned,
		// first-seen wins a tie — because that is the state the owner acts on.
		const BLOCKING_ORDER = { provisioned: 0, missing: 1, failed: 2 };
		const byFamily = new Map();
		for (const row of dependencyRows) {
			const existing = byFamily.get(row.toolKey);
			if (!existing || (BLOCKING_ORDER[row.state] ?? 0) > (BLOCKING_ORDER[existing.state] ?? 0)) {
				byFamily.set(row.toolKey, row);
			}
		}
		const auditRows = (await this.audit.list({ limit: 500 })).rows;
		const isFamilyRow = (row, toolKey) => {
			if (row.type === "tool-gate-flip") return row.detail?.toolKey === toolKey;
			if (row.type === "tool-dependency-install") return TOOL_DEPENDENCY_CONSUMERS[row.detail?.dependency]?.includes(toolKey) ?? false;
			return false;
		};
		// The recent-activity law of record (the owner's Dec 16, 2026 cleanup
		// ruling: "we don't need to see everything, just the latest status"):
		// each family renders ONE line — its latest relevant audit row — with
		// the actor resolved to a display name at this seam, never a DID.
		const latestRows = familyRows.map((row) => ({
			toolKey: row.toolKey,
			latest: auditRows.find((auditRow) => isFamilyRow(auditRow, row.toolKey)) ?? null,
		}));
		const nameByDid = new Map();
		const dids = new Set(latestRows.map(({ latest }) => latest?.actorIdentityRef).filter((did) => typeof did === "string" && did));
		if (this.names && dids.size > 0) {
			const resolved = await this.names([...dids]);
			for (const row of Array.isArray(resolved) ? resolved : []) {
				if (row?.did && typeof row.displayName === "string" && row.displayName.trim()) nameByDid.set(row.did, row.displayName.trim());
			}
		}
		const actorLabel = (did) => (did == null ? "the hub" : nameByDid.get(did) || "Unknown member");
		return {
			families: familyRows.map((row) => {
				const dependency = byFamily.get(row.toolKey) ?? null;
				const latestRow = latestRows.find(({ toolKey }) => toolKey === row.toolKey)?.latest ?? null;
				return {
					...row,
					capabilityLine: TOOL_FAMILY_CAPABILITIES[row.toolKey] ?? null,
					// The owner gate never claims a tool that cannot run: a
					// dependency-missing or failed family renders its disabled state
					// with the plain reason, enabled or not.
					runnable: row.enabled && (!dependency || dependency.state === "provisioned"),
					dependency: dependency
						? {
							dependency: dependency.dependency,
							state: dependency.state,
							reason: dependency.reason,
							installedAt: dependency.installedAt ?? null,
						}
						: null,
					// The family's latest flip or install with the actor's display
					// name and time (the audit family of record, newest first;
					// ONE line — the latest status, never a run-on history).
					recentActivity: latestRow
						? [{
							type: latestRow.type === "tool-gate-flip" ? "gate-flip" : "install",
							by: actorLabel(latestRow.actorIdentityRef),
							at: latestRow.at,
							outcome: latestRow.outcome ?? null,
						}]
						: [],
				};
			}),
			history: auditRows.filter((row) => row.type === "tool-gate-flip").slice(0, 20),
		};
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
