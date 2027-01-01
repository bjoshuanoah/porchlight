// torch.service.js — the hub admin agent entity (PORCH-303, PORCH-I-015
// pairs 1 + 4). Torch is the same driftless runtime as every member agent,
// instantiated as a hub-scoped entity: one per hub, its own memory stream
// and stores (keyset `member:torch:hub:…`), hub-admin authority class, and
// zero member-context reach.
//
// Three standing laws hold here, fixture-tested:
//  - Member-context firewall at BOTH seams (belt-and-backstop): the Torch
//    tool registry carries no member-context tool family (a foreign tool
//    name refuses fail closed, audited), and the storage seam refuses any
//    key that is not Torch's own namespace (fail closed, audited).
//  - Approval gate: a mutation executes only on an approved, unconsumed
//    approval row whose fingerprint matches the proposed action — proposal,
//    approval, refusal, and refused-execution all land audit rows.
//  - Access: the owner and owner-granted delegates only; everyone else is
//    refused with plain-language owner-class copy, audited.
import { randomUUID, createHash } from "node:crypto";
import { AgentRuntime, ToolRegistry, SESSION_DEFAULT, APPROVAL_TRIGGER_KIND } from "@porchlight/agent-runtime";
import { fail } from "./errors.js";
// PORCH-312: the standing interface's panel projections reuse the SAME
// projections the member-experience panel renders — one projection family,
// never a second one. PORCH-319: the standing chat's history read resolves
// the SAME entries-page shape through the ONE page builder the member read
// uses (consumed, never reimplemented).
import { sessionProjection, agentEntriesPage } from "./conversation.service.js";
import { topicProjection } from "./memory.service.js";
import { projectProjection } from "./projects.service.js";

export const TORCH_MEMBER_ID = "torch:hub";
export const TORCH_AGENT_TYPE = "hub-admin";
export const TORCH_AUTHORITY_CLASS = "hub-admin";
export const TORCH_DISPLAY_NAME = "Torch";
export const TORCH_ATTRIBUTION = "Torch (hub admin)";

/** Torch's own storage-namespace head: the MemberStore namespacing prefix. */
const TORCH_KEY_PREFIX = `member:${TORCH_MEMBER_ID}:`;

function defaultNow() {
	return new Date().toISOString();
}

/** Stable fingerprint of a proposed action (sorted keys, recursive). */
export function actionFingerprint({ action, detail }) {
	const stable = (value) => {
		if (Array.isArray(value)) return value.map(stable);
		if (value && typeof value === "object") {
			return Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])]));
		}
		return value;
	};
	return createHash("sha256").update(JSON.stringify(stable({ action, detail })), "utf8").digest("hex");
}

/**
 * The storage-seam guard (PORCH-303 ac-2, the backstop seam): wraps the
 * ONE backend the Torch runtime reads and writes, and refuses any key
 * outside Torch's own member namespace — fail closed, audited. Member
 * stores (`member:<did>:…`), foreign namespaces, and un-namespaced keys
 * all refuse; Torch's own keys (`member:torch:hub:<scope>:…`) pass
 * untouched. This is the belt's backstop: the registry absence is the
 * front door (ac-2), the storage guard stands behind every runtime
 * store access no matter what a tool or loop composes.
 *
 * @param {{
 *   backend: import("@porchlight/agent-runtime").KeyValueBackend,
 *   audit: import("./audit.service.js").AgentAuditService,
 *   now?: () => string,
 * }} deps
 * @returns {import("@porchlight/agent-runtime").KeyValueBackend}
 */
export function createTorchStorageSeam({ backend, audit }) {
	if (!backend || typeof backend.get !== "function") {
		throw new TypeError("createTorchStorageSeam: a KeyValueBackend backend is required");
	}
	if (!audit || typeof audit.record !== "function") {
		throw new TypeError("createTorchStorageSeam: the agent audit service is required — refusals land audit rows, never silent");
	}
	const refuse = async (op, key) => {
		await audit.record({
			type: "torch-firewall-refusal",
			actorIdentityRef: null,
			detail: { seam: "storage", op, key: String(key), agent: TORCH_ATTRIBUTION, reason: "The key is outside Torch's own hub-scoped namespace — member context never crosses the Torch seam." },
			outcome: "refused",
		});
		throw fail(
			"E_TORCH_FIREWALL",
			"Torch cannot read or write that record: it sits outside Torch's own hub-scoped namespace. Member context never crosses the Torch seam.",
		);
	};
	const assertKey = async (op, key) => {
		if (typeof key !== "string" || key.length === 0 || !key.startsWith(TORCH_KEY_PREFIX)) {
			await refuse(op, key);
		}
	};
	return {
		async get(key) {
			await assertKey("get", key);
			return backend.get(key);
		},
		async set(key, value) {
			await assertKey("set", key);
			return backend.set(key, value);
		},
		async delete(key) {
			await assertKey("delete", key);
			return backend.delete(key);
		},
		async list(prefix) {
			await assertKey("list", prefix);
			return backend.list(prefix);
		},
	};
}

/**
 * The Torch tool registry (PORCH-303 ac-2/ac-5): the registry seam of the
 * member-context firewall. Only the hub-scoped tool families register —
 * the registry structurally carries no member-context tool. Execution of
 * any name outside the declared Torch set refuses fail closed with
 * plain-language copy and lands an audited firewall row; execution of an
 * unknown name through a non-Torch authority (a foreign memberId or a
 * scope set without the hub-admin class) refuses the same way before the
 * tool runs. Every successful tool call lands one audited row in the
 * module's audit family, attributed to Torch.
 */
export class TorchToolRegistry {
	/** @param {{ audit: import("./audit.service.js").AgentAuditService, now?: () => string }} deps */
	constructor({ audit, now = defaultNow }) {
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("TorchToolRegistry: the agent audit service is required — refusals and calls are audited, never silent");
		}
		this.audit = audit;
		this.now = now;
		this.#registry = new ToolRegistry();
	}

	#registry;

	/** Register one hub-scoped tool implementation (descriptors ride the runtime contract). */
	register(tool) {
		this.#registry.register(tool);
		return this;
	}

	/** The declared surface: hub tools only — zero member-context families, by construction. */
	async list(context = null) {
		return this.#registry.list(context);
	}

	/**
	 * Execute under hub-admin authority: an unregistered name is the
	 * registry seam's firewall refusal (no member-context tool exists here
	 * to call); a foreign authority refuses before the tool runs.
	 */
	async execute(name, args = {}, authority) {
		const refuse = async (message) => {
			await this.audit.record({
				type: "torch-firewall-refusal",
				actorIdentityRef: null,
				detail: { seam: "registry", tool: name, agent: TORCH_ATTRIBUTION, reason: message },
				outcome: "refused",
			});
			throw fail("E_TORCH_FIREWALL", message);
		};
		if (
			!authority ||
			authority.memberId !== TORCH_MEMBER_ID ||
			!Array.isArray(authority.scopes) ||
			!authority.scopes.includes(TORCH_AUTHORITY_CLASS)
		) {
			await refuse(
				`That call does not carry Torch's hub-admin authority (tool: ${name}) — the hub-scoped tool seam refuses foreign authority, and member-context tooling never crosses the Torch seam.`,
			);
		}
		if (typeof name !== "string" || !name || !this.#registry.has(name)) {
			await refuse(`Torch does not carry that tool (${name}) — the Torch registry is hub-scoped, and member-context tooling never crosses the Torch seam.`);
		}
		const result = await this.#registry.execute(name, args, authority);
		await this.audit.record({
			type: "torch-tool-call",
			actorIdentityRef: null,
			detail: { tool: name, agent: TORCH_ATTRIBUTION },
			outcome: "recorded",
		});
		return result;
	}
}

/**
 * The Torch entity service. One per hub: the entity of record, the
 * owner-managed chat grant list, the in-conversation approval ledger, and
 * the chat turns over the SAME runtime the member conversation rides
 * (composition seam 1's profile-routed inference, the loop, the memory
 * stream shape, and the tool seam — no special-cased inference path).
 */
export class TorchService {
	/**
	 * @param {{
	 *   torch: CollectionLike,           the agent_torch collection (entity of record)
	 *   chatGrants: CollectionLike,      the agent_torch_grants collection (delegates)
	 *   approvals: CollectionLike,       the agent_torch_approvals collection (ledger)
	 *   audit: import("./audit.service.js").AgentAuditService,
	 *   backend: object,                 the (already firewalled) KeyValueBackend for Torch's runtime stores
	 *   inference: object,               the ONE profile-routed inference seam (the conversation's own)
	 *   tools: TorchToolRegistry,        the hub-scoped tool registry
	 *   ownerDid: () => string | null,   the hub-admin fact of record (the owner's DID, or null)
	 *   emit?: (did: string, envelope: object) => void,  the live fan-out keyed by the acting actor's DID
	 *   memberNames?: (dids: string[]) => Promise<Array<{ did: string, displayName: string | null }>>,
	 *   providerGate?: () => Promise<{ ok: boolean, reason: string | null }>,  the connect-and-test gate of record (PORCH-304: no turn composes without a passing provider test)
	 *   resolution?: ResolutionService,  THE one resolution seam (PORCH-318: the assignment row's never-silent model view reads through it, never a parallel path)
	 *   provenance?: ProvenanceService,  the inference provenance of record (the degraded/fallback named states the row renders)
	 *   conversations?: () => ConversationService | null,  the lazy member conversation machinery (PORCH-319: the standing chat's history page and the audited conversation delete ride the ONE family)
	 *   now?: () => string,
	 * }} deps
	 */
	constructor({ torch, chatGrants, approvals, audit, backend, inference, tools, ownerDid, emit = null, memberNames = null, providerGate = null, projects = null, workspace = null, jobsList = null, resolution = null, provenance = null, conversations = null, now = defaultNow }) {
		for (const [name, dep] of [["torch", torch], ["chatGrants", chatGrants], ["approvals", approvals]]) {
			if (!dep || typeof dep.findOne !== "function") {
				throw new TypeError(`TorchService: the ${name} collection is required`);
			}
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("TorchService: the agent audit service is required — creation and refusals are audited, never silent");
		}
		if (!backend || typeof backend.get !== "function") {
			throw new TypeError("TorchService: the firewalled backend is required — Torch stores are fail-closed namespaced, never un-seamed");
		}
		if (!inference || typeof inference.complete !== "function" || !inference.name) {
			throw new TypeError("TorchService: the profile-routed inference seam is required — no parallel inference path");
		}
		if (!tools || typeof tools.execute !== "function" || typeof tools.list !== "function") {
			throw new TypeError("TorchService: the Torch tool registry (registry-seam firewall included) is required");
		}
		if (typeof ownerDid !== "function") {
			throw new TypeError("TorchService: the ownerDid fact of record is required — chat access fails closed without it");
		}
		// PORCH-341: the hub-scoped tool registry of record — the decision's
		// immediate apply rides the SAME seam the apply tool carries.
		this.tools = tools;
		this.torch = torch;
		this.chatGrants = chatGrants;
		this.approvals = approvals;
		this.audit = audit;
		this.ownerDid = ownerDid;
		this.emit = emit;
		this.memberNames = typeof memberNames === "function" ? memberNames : null;
		this.providerGate = typeof providerGate === "function" ? providerGate : null;
		// PORCH-312 visibility-panel seams. Every one RIDES an existing
		// vertical (no new write path, no parallel store): the projects read
		// is the module's own member_projects family keyed to Torch's id,
		// the workspace read is the jailed storage seam of record at Torch's
		// own root, and the jobs read is the assembled jobs engine's own
		// list read. All read-only; all Torch-scoped.
		this.projects = projects && typeof projects.find === "function" ? projects : null;
		this.workspace = workspace && typeof workspace.tree === "function" ? workspace : null;
		this.jobsList = typeof jobsList === "function" ? jobsList : null;
		// PORCH-318: the assignment row's never-silent state reads through the
		// ONE resolution seam at Torch's own id (running/degraded named, the
		// unassigned state rides the assignment row's own read family) —
		// never a parallel resolution path.
		this.resolution = resolution && typeof resolution.memberModelView === "function" ? resolution : null;
		// PORCH-319: the standing chat's history page and the audited
		// conversation delete ride the ONE member conversation machinery
		// (lazy-wired: the conversation service assembles below the Torch
		// block; a getter resolves it per ride). Private field — the
		// public conversations({actorDid}) read method stays the surface's
		// own read seam.
		this.#conversations = typeof conversations === "function" ? conversations : null;
		this.provenance = provenance && typeof provenance.latestForMember === "function" ? provenance : null;
		this.now = now;
		// The same runtime session shape the member conversation builds —
		// the loop, memory stream, topic/session/keyset stores, and tool
		// seam are the runtime library's, unchanged. Backend arrives already
		// wrapped in the storage-seam guard; the registry arrives already
		// wrapped in the registry-seam guard. Authority is the frozen
		// hub-admin class: no member scope exists in this registry by law.
		this.#runtime = new AgentRuntime({
			inference: {
				name: inference.name,
				...(Array.isArray(inference.providerClasses) ? { providerClasses: [...inference.providerClasses] } : inference.providerClass ? { providerClass: inference.providerClass } : {}),
				complete: (request) => inference.complete(request),
			},
			tools,
			backend,
			authority: () => ({ memberId: TORCH_MEMBER_ID, scopes: [TORCH_AUTHORITY_CLASS] }),
		});
	}

	#runtime;
	// The live-turn map of record (actor:session → AbortController) — the
	// abort seam the chat surface's stop control addresses.
	#active = new Map();
	// PORCH-341: each conversation's turn chain (session → last turn's
	// settle) — a decision's report turn composes behind any in-flight
	// turn of its conversation, never concurrent.
	#sessionChains = new Map();
	// PORCH-341: a decision's report settle by proposal id (the awaiter
	// of record for the detached wake).
	#pendingReports = new Map();
	/** PORCH-319: the lazy member conversation machinery (history page + the ONE delete family). */
	#conversations = null;

	/** The lazy member conversation machinery, or null before wiring. */
	#conversationsOf() {
		const service = this.#conversations?.() ?? null;
		return service && typeof service.createConversation === "function" ? service : null;
	}

	/** The Torch runtime (tests read the entity through it). */
	get runtime() {
		return this.#runtime;
	}

	/** The hub-scoped entity of record — created on first use, idempotent. */
	async ensureEntity() {
		const existing = await this.torch.findOne({ _id: "hub" });
		if (existing) return existing;
		const at = this.now();
		const entity = {
			_id: "hub",
			memberId: TORCH_MEMBER_ID,
			name: TORCH_DISPLAY_NAME,
			authority: TORCH_AUTHORITY_CLASS,
			attribution: TORCH_ATTRIBUTION,
			createdAt: at,
		};
		await this.torch.insertOne(entity);
		await this.audit.record({
			type: "torch-entity-created",
			actorIdentityRef: null,
			detail: { entity: TORCH_ATTRIBUTION, authority: TORCH_AUTHORITY_CLASS },
			outcome: "recorded",
		});
		return entity;
	}

	/** The entity of record (null before first use). */
	async entity() {
		return this.torch.findOne({ _id: "hub" });
	}

	/**
	 * PORCH-318: the assignment row's never-silent model state of record —
	 * THE one resolution seam read at Torch's own id and agent type
	 * (running/degraded named with the hub's own reason; the unassigned
	 * state remains the assignment row's own read family rendering the
	 * explicit unassigned copy). Unwired resolution (a hub assembled before
	 * the seam existed) resolves null — never an invented state.
	 */
	async modelView(actorDid) {
		await this.requireChatAccess(actorDid);
		if (!this.resolution) return null;
		return this.resolution.memberModelView({
			memberId: TORCH_MEMBER_ID,
			agentType: TORCH_AGENT_TYPE,
			provenance: this.provenance ?? null,
		});
	}

	/** The owner DID of record (resolved live — the fact may resolve asynchronously). */
	async owner() {
		return (typeof this.ownerDid === "function" ? await this.ownerDid() : null) ?? null;
	}

	/** The acting principal's access verdict: owner | delegate | null. */
	async resolveAccess(actorDid) {
		if (typeof actorDid !== "string" || !actorDid) return null;
		const owner = await this.owner();
		if (typeof owner === "string" && owner === actorDid) return { role: "owner" };
		const grant = await this.chatGrants.findOne({ _id: actorDid });
		if (grant?.granted === true) return { role: "delegate" };
		return null;
	}

	/** Owner-gated: the owner only, plain language, fail closed. */
	async #requireOwner(actorDid, action) {
		const owner = await this.owner();
		if (!(typeof owner === "string" && owner === actorDid)) {
			throw fail("E_NOT_PERMITTED", `Only the hub owner can ${action}.`);
		}
	}

	/** Chat-capable principal: owner or owner-granted delegate; everyone else refuses, audited. */
	async requireChatAccess(actorDid) {
		const access = await this.resolveAccess(actorDid);
		if (access) return access;
		await this.audit.record({
			type: "torch-chat-refusal",
			actorIdentityRef: actorDid ?? null,
			detail: { reason: "The actor holds neither the owner class nor an owner-granted Torch chat grant.", agent: TORCH_ATTRIBUTION },
			outcome: "refused",
		});
		throw fail(
			"E_NOT_PERMITTED",
			"Torch is the hub owner's admin agent. Only the owner — and the admin delegates the owner grants — can chat with it.",
		);
	}

	/** The owner's chat-grant list projection (member names, never DIDs). */
	async listGrants() {
		const rows = await this.chatGrants.find({});
		const named = this.memberNames
			? await this.memberNames(rows.map((r) => r.memberId).filter(Boolean)).catch(() => [])
			: [];
		const nameOf = (did) => named.find((n) => n.did === did)?.displayName ?? "Unknown member";
		return rows.map((r) => ({ memberId: r.memberId, granted: r.granted === true, grantedAt: r.updatedAt ?? r.grantedAt ?? null, name: nameOf(r.memberId) }));
	}

	/** The owner flips one delegate's chat grant: audited, no-op-safe. */
	async setChatGrant({ actorDid, memberId, granted }) {
		await this.#requireOwner(actorDid, "manage Torch's chat grants");
		if (typeof memberId !== "string" || !memberId.trim()) {
			throw fail("E_VALIDATION", "A Torch chat grant names the member it governs.");
		}
		if (typeof granted !== "boolean") {
			throw fail("E_VALIDATION", "A Torch chat grant flip carries { granted: boolean }.");
		}
		const current = await this.chatGrants.findOne({ _id: memberId });
		const from = current ? !!current.granted : false;
		if (from === granted) return { memberId, granted: from, updatedAt: current?.updatedAt ?? null };
		const at = this.now();
		const row = { _id: memberId, memberId, granted, updatedBy: actorDid, grantedAt: at, updatedAt: at };
		const existing = await this.chatGrants.findOne({ _id: memberId });
		if (existing) await this.chatGrants.updateOne({ _id: memberId }, { $set: row });
		else await this.chatGrants.insertOne(row);
		await this.audit.record({
			type: "torch-chat-grant-flip",
			actorIdentityRef: actorDid,
			detail: { memberId, from, to: granted, agent: TORCH_ATTRIBUTION },
			outcome: "recorded",
		});
		return { memberId, granted, updatedAt: at };
	}

	/** Render the intended action in plain language (the proposal row's copy). */
	#actionCopy({ action, detail }) {
		const shapes = {
			tool_gate_flip: (d) => `${d.enabled ? "Enable" : "Disable"} the owner tool gate family "${d.toolKey}"`,
			network_grant_flip: (d) => `${d.granted ? "Grant" : "Revoke"} the member's local network access`,
			torch_chat_grant_flip: (d) => `${d.granted ? "Grant" : "Revoke"} the member's Torch chat access`,
			remote_access_decide: (d) =>
				d.decision === "tunnel"
					? "Declare the household's remote access to ride the Cloudflare tunnel — applied by Torch only on this approval."
					: d.decision === "alternative"
						? "Declare the household's remote access as the owner's own alternative (a VPN-class tool you run) — applied by Torch only on this approval."
						: "Declare the household as remote-access-free (LAN only) — applied by Torch only on this approval.",
			// PORCH-331: the Lux enablement family — the owner global toggle
			// and the owner per-member toggle (member agents only; admin
			// surfaces and Torch unaffected).
			set_lux_global: (d) => `${d.enabled ? "Enable" : "Disable"} Lux for everyone on the hub — the owner's global toggle for the household's member agents`,
			set_lux_member: (d) => `${d.enabled ? "Enable" : "Disable"} Lux for ${d.memberName ?? "the member"} — the owner's per-member toggle`,
		};
		const line = shapes[action];
		if (!line) return `${action}`;
		return `${line(detail)} — applied by Torch only on this approval.`;
	}

	/**
	 * PORCH-330: the chat-access principals an approval re-render reaches
	 * — the owner plus every granted delegate, deduped (the ONE access
	 * model the chat surface already composes; an ungranted principal
	 * never receives anything).
	 */
	async #chatAccessDids() {
		const owner = await this.owner();
		const dids = typeof owner === "string" && owner ? [owner] : [];
		const grants = await this.chatGrants.find({});
		for (const grant of grants) {
			const memberId = grant?.memberId;
			if (grant?.granted === true && typeof memberId === "string" && memberId && !dids.includes(memberId)) dids.push(memberId);
		}
		return dids;
	}

	/**
	 * PORCH-330: the approval family's live re-render of record — a
	 * decision (or the consumed mark) fans the approval's CURRENT state to
	 * every chat-access principal on the hub's existing event channel (the
	 * conversation fan-out family, did-keyed, no polling). The envelope's
	 * approval payload carries the plain copy, the status, and the actor's
	 * RESOLVED name (never a DID, key, token, or URL) — nothing the
	 * control renders outside its details affordance.
	 */
	async #fanApproval(row) {
		if (!row || typeof row._id !== "string" || !this.emit) return;
		let decidedBy = null;
		if (row.decidedBy && this.memberNames) {
			const named = await this.memberNames([row.decidedBy]).catch(() => []);
			decidedBy = named.find((n) => n.did === row.decidedBy)?.displayName ?? null;
			if (typeof decidedBy !== "string" || !decidedBy) decidedBy = null;
		}
		const dids = await this.#chatAccessDids();
		for (const did of dids) {
			try {
				this.emit(did, {
					type: "conversation.approval",
					did,
					approval: {
						id: row._id,
						action: row.action,
						rendered: row.rendered,
						status: row.status,
						agent: row.agent ?? TORCH_ATTRIBUTION,
						proposedAt: row.proposedAt ?? null,
						decidedAt: row.decidedAt ?? null,
						appliedAt: row.appliedAt ?? null,
						...(decidedBy ? { decidedBy } : {}),
						// PORCH-341: the silent-decision posture's named
						// fallback state rides when the report could not
						// compose — an additive, optional key; the shipped
						// payload carries unchanged otherwise.
						...(row.report ? { report: row.report } : {}),
					},
				});
			} catch {
				// An unreachable fan-out never errors the ledger write.
			}
		}
	}

	/**
	 * Proposal: the conversation renders the intended action in plain
	 * language; nothing mutates here (a proposal alone never changes hub
	 * state) — the row is the approval gate's pending envelope.
	 */
	async propose({ actorDid = null, action, justification = null, detail = {}, origin = null }) {
		// When the proposal arrives through the runtime's gated tool seam,
		// the acting principal is not resolvable at the tool authority
		// (actorDid null): that call only exists inside a chat conversation
		// that already passed requireChatAccess at the send. Surface calls
		// (approvals ledger reads, decisions) always carry the actor.
		if (actorDid != null) await this.requireChatAccess(actorDid);
		if (typeof action !== "string" || !action.trim()) {
			throw fail("E_VALIDATION", "A proposal names the administrative action it seeks.");
		}
		// PORCH-341: the proposal's originating conversation of record —
		// the decision's report turn lands exactly where the proposal was
		// proposed from. Unstamped (an old row or a bare surface call) →
		// the standing conversation is the honest fallback, never an
		// invented session.
		const originConversationId =
			origin != null && typeof origin?.conversationId === "string" && origin.conversationId.trim().length > 0
				? origin.conversationId
				: null;
		const at = this.now();
		const row = {
			_id: `agapr_${randomUUID()}`,
			action,
			fingerprint: actionFingerprint({ action, detail }),
			detail: detail ?? {},
			justification: typeof justification === "string" ? justification : null,
			rendered: this.#actionCopy({ action, detail: detail ?? {} }),
			status: "pending",
			proposedBy: actorDid,
			agent: TORCH_ATTRIBUTION,
			proposedAt: at,
			updatedAt: at,
		};
		if (originConversationId) row.origin = { conversationId: originConversationId };
		await this.approvals.insertOne(row);
		await this.audit.record({
			type: "torch-mutation-proposed",
			actorIdentityRef: actorDid,
			detail: { approvalId: row._id, action, rendered: row.rendered, agent: TORCH_ATTRIBUTION },
			outcome: "recorded",
		});
		return row;
	}

	/** The approval ledger read for the chat surface (newest first, bounded). */
	async listApprovals({ actorDid, limit = 50 } = {}) {
		await this.requireChatAccess(actorDid);
		const rows = await this.approvals.find({});
		return rows
			.sort((a, b) => (a.proposedAt < b.proposedAt ? 1 : -1))
			.slice(0, Math.max(1, limit));
	}

	/** The owner-granted decision on one pending proposal: approve or refuse, audited. */
	async decide({ actorDid, approvalId, approved }) {
		await this.requireChatAccess(actorDid);
		if (typeof approvalId !== "string" || !approvalId) throw fail("E_VALIDATION", "A decision names the approval row it decides.");
		if (typeof approved !== "boolean") throw fail("E_VALIDATION", "A decision carries { approved: boolean }.");
		const row = await this.approvals.findOne({ _id: approvalId });
		if (!row) throw fail("E_NOT_FOUND", "That approval row does not exist.");
		if (row.status !== "pending") throw fail("E_VALIDATION", "That approval was already decided — a decided proposal never re-decides.");
		const at = this.now();
		row.status = approved ? "approved" : "refused";
		row.decidedBy = actorDid;
		row.decidedAt = at;
		await this.approvals.updateOne({ _id: approvalId }, { $set: { status: row.status, decidedBy: actorDid, decidedAt: at } });
		await this.audit.record({
			type: approved ? "torch-mutation-approved" : "torch-mutation-refused",
			actorIdentityRef: actorDid,
			detail: { approvalId, action: row.action, agent: TORCH_ATTRIBUTION },
			outcome: "recorded",
		});
		// PORCH-330: the decision's own audited row of record (the
		// approval-control write family) — actor-attributed, the actor's
		// resolved name riding beside the attribution (never a DID).
		const actorNames = this.memberNames ? await this.memberNames([actorDid]).catch(() => []) : [];
		const actorName = actorNames.find((n) => n.did === actorDid)?.displayName ?? null;
		await this.audit.record({
			type: "torch-approval-decision",
			actorIdentityRef: actorDid,
			detail: {
				approvalId,
				approved,
				action: row.action,
				...(actorName ? { actor: actorName } : {}),
				agent: TORCH_ATTRIBUTION,
			},
			outcome: "recorded",
		});
		// PORCH-330: the decision re-renders live on the event channel —
		// every chat-access principal's control row composes the new
		// state, no polling.
		await this.#fanApproval(row);
		// PORCH-341: an approved decision executes IMMEDIATELY through the
		// gate's own seam — the SAME registry apply machinery the shipped
		// apply_admin_action tool carries (assertApproval's fingerprint and
		// once-only consumption, the vertical's owner-side write path, the
		// same audit family), never routed through or delayed by the agent
		// wake. The wake is reporting, never the execution vehicle.
		const outcome = approved ? await this.#executeApprovedDecision(row) : { state: "declined", applied: false, approvalId, action: row.action };
		// PORCH-341: the decision wakes the proposing agent beside the
		// fan-out — structured, invisible trigger context; the agent composes
		// exactly one report turn in the proposal's originating conversation.
		// Detached: the decision write settles here; the wake composes at its
		// own settle (behind any in-flight turn in that conversation, never
		// concurrent). A missing wake attempt is the build failure of record,
		// so the attempt itself is unconditional.
		this.#beginApprovalReport(row, approved ? "approved" : "refused", outcome);
		return this.approvals.findOne({ _id: approvalId });
	}

	/**
	 * PORCH-341: the decision's immediate execution — the SAME registry
	 * seam the apply tool carries, at the gate's own seam, on the ledger
	 * the owner just decided (assertApproval's fingerprint law and
	 * once-only consumption ride verbatim). The outcome is structured and
	 * honest: the applied change, or the failure with its plain reason
	 * (an unwired administrative seam refuses the same plain language the
	 * apply tool renders). The gate's evaluation laws carry — nothing
	 * about the apply is invented here.
	 * @returns {Promise<{ state: "applied" | "failed", applied: boolean, result?: unknown, reason?: string, approvalId: string, action: string }>}
	 */
	async #executeApprovedDecision(row) {
		const approvalId = row._id;
		const action = row.action;
		try {
			const verdict = await this.tools.execute("apply_admin_action", { action, approvalId, detail: row.detail ?? {} }, { memberId: TORCH_MEMBER_ID, scopes: [TORCH_AUTHORITY_CLASS] });
			if (verdict?.applied !== true) {
				return { state: "failed", applied: false, reason: verdict?.reason ?? "the change did not apply", approvalId, action };
			}
			return { state: "applied", applied: true, result: verdict.result ?? null, approvalId, action };
		} catch (error) {
			// The gate's own refusal or the vertical's failure: the decision
			// stands as audited, and the wake reports the honest failure.
			return { state: "failed", applied: false, reason: error?.message ?? String(error ?? "the change could not apply"), approvalId, action };
		}
	}

	/**
	 * PORCH-341: the decision's wake, unconditionally scheduled beside the
	 * decision's fan-out — a decision with zero wake attempt is the build
	 * failure of record (the silent decision is the pinned regression).
	 * Detached: the decision write settles here; the report composes at
	 * its own settle, behind any in-flight turn of the proposal's
	 * originating conversation, never concurrent.
	 */
	#beginApprovalReport(row, decision, outcome) {
		const settle = this.#composeApprovalReport(row, decision, outcome);
		this.#pendingReports.set(row._id, settle);
		settle.catch(() => {}).finally(() => {
			this.#pendingReports.delete(row._id);
		});
	}

	/**
	 * PORCH-341: the awaiter of record for a decision's report turn — the
	 * detached wake's settle promise (a decision before the wake resolves,
	 * or an unknown id, resolves null).
	 */
	approvalReportSettled(approvalId) {
		return this.#pendingReports.get(approvalId) ?? Promise.resolve(null);
	}

	/** The report instruction of record: the decision's real outcome, and the reporting law. */
	#reportInstruction(decision, outcome) {
		const law = "Compose exactly ONE short report message now — the real outcome and nothing further, with no narration beyond it. You are reporting, never acting: the decision already executed at the approval gate, so do not propose, do not apply, and do not call the gate's tools this turn.";
		if (decision === "refused") {
			return `The owner declined your proposal ${outcome.approvalId}. The change did not apply — declined, nothing done. ${law}`;
		}
		if (outcome.state === "applied") {
			return `The owner approved your proposal ${outcome.approvalId} and the change applied through the approval gate. Report the change's real outcome, re-verifying the affected state live with your read tools where one exists. ${law}`;
		}
		return `The owner approved your proposal ${outcome.approvalId}, but the change did not apply: ${outcome.reason ?? "the change could not apply"}. Report the honest outcome and its reason. ${law}`;
	}

	/**
	 * PORCH-341: the wake's composition — exactly one report turn landed
	 * in the proposal's originating conversation (the stamped session
	 * when it truly exists on Torch's stream, else the standing
	 * conversation; never a minted session, never another conversation).
	 * The trigger context rides the runtime's structured trigger envelope
	 * (invisible to the member, never a rendered message, no extra
	 * message on the wire); the report turn is a real transcript turn.
	 * Composition failure (an unresolvable profile, a failed provider,
	 * an inference error) is NOT the decision's failure: the apply
	 * stands, the audit rows carry it, and the absence renders honestly
	 * as the named silent-decision fallback state — never a synthetic
	 * reply the gate invented.
	 */
	async #composeApprovalReport(row, decision, outcome) {
		const approvalId = row._id;
		let sid = SESSION_DEFAULT;
		try {
			await this.ensureEntity();
			const entity = this.#entityOf();
			// The never-silent posture the chat compose carries — an
			// unresolvable model profile (the connect-and-test gate refuses)
			// is the report's composition failure, never the decision's:
			// the apply stands, the wake attempt is audited (composed/
			// uncomposed), and the named fallback state renders honestly.
			if (this.providerGate) {
				const verdict = await this.providerGate().catch((error) => ({
					ok: false,
					reason: error?.message ?? String(error ?? "the provider test could not verify"),
				}));
				if (!verdict || verdict.ok !== true) {
					const reason = typeof verdict?.reason === "string" && verdict.reason.length > 0
						? verdict.reason
						: "the model profile is not available";
					return await this.#recordReportFailure({ row, decision, reason });
				}
			}
			const origin = row?.origin?.conversationId;
			if (typeof origin === "string" && origin && origin !== SESSION_DEFAULT && (await entity.sessions.get(origin))) {
				sid = origin;
			}
			if (!(await entity.sessions.get(sid))) {
				if (sid !== SESSION_DEFAULT) sid = SESSION_DEFAULT;
				if (!(await entity.sessions.get(sid))) await entity.sessions.create({ id: sid });
			}
			// The report turn composes behind any in-flight turn of this
			// conversation (the shared chain the chat send's turns ride),
			// never concurrent with it.
			const pending = (this.#sessionChains.get(sid) ?? Promise.resolve()).catch(() => {});
			await pending;
			// The report fans the SAME closed wire vocabulary the chat
			// composes, keyed to every chat-access principal (the family
			// the approval control already rides; an ungranted principal
			// never receives anything).
			const dids = await this.#chatAccessDids();
			const turnId = randomUUID();
			const sink = (event) => {
				for (const did of dids) {
					try {
						this.emit?.(did, { ...event, did });
					} catch {
						// An unreachable fan-out never errors the settled report.
					}
				}
			};
			const trigger = {
				kind: APPROVAL_TRIGGER_KIND,
				approvalId,
				decision,
				outcome: { ...outcome },
				conversationId: sid,
				instruction: this.#reportInstruction(decision, outcome),
				firedAt: this.now(),
			};
			const firedAt = trigger.firedAt;
			const result = await entity.runTurn({
				trigger,
				session: sid,
				onToken: (delta) => {
					if (typeof delta === "string" && delta.length > 0) sink({ type: "conversation.token", session: sid, turnId, delta });
				},
				onTool: ({ entry }) => {
					if (entry) sink({ type: "conversation.tool", session: sid, turnId, entry });
				},
				onAgentEntry: (entry) => {
					if (entry) sink({ type: "conversation.entry", session: sid, turnId, entry });
				},
				onUserEntry: (entry) => {
					if (entry) sink({ type: "conversation.entry", session: sid, turnId, entry });
				},
				onEvent: (event) => {
					const { type: kind, ...fields } = event ?? {};
					if (typeof kind !== "string") return;
					sink({ type: `conversation.${kind}`, session: sid, turnId, ...fields });
				},
			});
			sink({ type: "conversation.state", session: sid, turnId, provenance: result?.provenance ?? null });
			// The report turn landed: the wake attempt's audited row of
			// record (composed — exactly one report turn in the
			// originating conversation, zero user entries composed).
			await this.audit.record({
				type: "torch-approval-wake",
				actorIdentityRef: null,
				detail: { approvalId, decision, conversationId: sid, state: "composed", agent: TORCH_ATTRIBUTION },
				outcome: "recorded",
			});
			return { state: "composed", session: sid, approved: decision === "approved", firedAt };
		} catch (error) {
			// The wake attempted and could not compose (the agent's model
			// profile unresolvable or inference failed): the decision is
			// not blocked — the apply stands, the audit rows carry it, and
			// the absence renders honestly as the named fallback state on
			// the approval control (never an invented synthetic reply).
			return await this.#recordReportFailure({
				row,
				decision,
				reason: error?.message ?? String(error ?? "the report could not compose"),
				...(sid !== SESSION_DEFAULT ? { conversationId: sid } : {}),
			});
		}
	}

	/**
	 * PORCH-341: the silent-decision posture's named fallback of record —
	 * the report could not compose; the decision's audit trail stands, the
	 * named uncomposed state persists on the ledger row and fans live on
	 * the approval control, and nothing synthetic is ever invented in the
	 * report's place.
	 */
	async #recordReportFailure({ row, decision, reason, conversationId = null }) {
		const approvalId = row._id;
		const report = { state: "uncomposed", reason, at: this.now() };
		try {
			await this.approvals.updateOne({ _id: approvalId }, { $set: { report } });
		} catch {
			// An unwritable report mark never errors the settled wake.
		}
		await this.audit.record({
			type: "torch-approval-wake",
			actorIdentityRef: null,
			detail: { approvalId, decision, conversationId, state: "uncomposed", reason, agent: TORCH_ATTRIBUTION },
			outcome: "uncomposed",
		});
		// The fresh row of record fans the honest fallback state (the
		// control renders the decision's standing state, never a stale
		// pre-apply copy).
		const fresh = await this.approvals.findOne({ _id: approvalId }).catch(() => null);
		if (fresh) await this.#fanApproval({ ...fresh, report });
		return { state: "uncomposed", reason, approved: decision === "approved" };
	}

	/**
	 * The approval gate's execution check: an approved, unconsumed row
	 * whose fingerprint matches the exact proposed action. Everything else
	 * — no approval, a pending or refused row, a mismatched action, a
	 * replayed approval — refuses fail closed, audited, and the change
	 * never applies.
	 */
	async assertApproval({ actorDid, approvalId, action, detail }) {
		if (typeof approvalId !== "string" || !approvalId) {
			await this.audit.record({
				type: "torch-approval-required",
				actorIdentityRef: actorDid ?? null,
				detail: { action, agent: TORCH_ATTRIBUTION, reason: "No approval referenced — nothing applies without one." },
				outcome: "refused",
			});
			throw fail(
				"E_TORCH_APPROVAL_REQUIRED",
				"Torch applies no change without the owner's approval. Propose the change in the conversation first (propose_admin_action), then apply it once the owner approves it.",
			);
		}
		const row = await this.approvals.findOne({ _id: approvalId });
		const refusal = async (reason) => {
			await this.audit.record({
				type: "torch-approval-required",
				actorIdentityRef: actorDid ?? null,
				detail: { approvalId, action, agent: TORCH_ATTRIBUTION, reason },
				outcome: "refused",
			});
			throw fail("E_TORCH_APPROVAL_REQUIRED", `That change cannot apply: ${reason}. Torch applies no change without a matching approval rendered in the conversation.`);
		};
		if (!row || row.status === "refused") await refusal("the approval does not exist or was refused");
		if (row.status === "pending") await refusal("the owner has not approved it yet");
		if (row.action !== action) await refusal("the approval names a different action");
		// PORCH-341 carries the fingerprint law ahead of the once-only
		// consumption mark: under the decision's immediate apply the row
		// consumes within the decision itself, and a stale replay still
		// refuses on the fingerprint FIRST — the change must match the
		// approved action before any apply or replay is judged.
		if (row.fingerprint !== actionFingerprint({ action, detail })) await refusal("the change no longer matches the approved action");
		if (row.status === "consumed") await refusal("the approval was already applied once");
		const at = this.now();
		await this.approvals.updateOne({ _id: approvalId }, { $set: { status: "consumed", appliedAt: at } });
		// PORCH-330: the consumed mark fans live (the control's honest
		// post-apply state — the approval rides the ledger the
		// conversation and the console converge on).
		await this.#fanApproval({ ...row, status: "consumed", appliedAt: at });
		return { ...row, status: "consumed", appliedAt: at };
	}

	/**
	 * A Torch chat turn: chat access gates the send; the turn rides the
	 * SAME runtime loop and memory stream shape as every member agent, and
	 * the settled entries fan live to the acting actor's channels.
	 *
	 * @returns {Promise<{ text: string, entries: object[], toolsUsed: string[], session: string }>}
	 */
	async converse({ actorDid, text, session = null, onEvent = null }) {
		await this.requireChatAccess(actorDid);
		await this.ensureEntity();
		// PORCH-304: the Torch path's first law — no turn composes while no
		// tested model provider stands behind the hub. The gate reads the
		// connect-and-test verdict of record live; a failing gate refuses
		// with plain language (the renderer hangs its Continue-with-standard-
		// setup affordance beside it) and lands an audit row.
		if (this.providerGate) {
			const verdict = await this.providerGate().catch((error) => ({
				ok: false,
				reason: error?.message ?? String(error ?? "the provider test could not verify"),
			}));
			if (!verdict || verdict.ok !== true) {
				const reason = typeof verdict?.reason === "string" && verdict.reason.length > 0
					? verdict.reason
					: "No tested model provider stands behind the assistant yet — connect and test one first.";
				await this.audit.record({
					type: "torch-provider-gate-refused",
					actorIdentityRef: actorDid ?? null,
					detail: { reason, agent: TORCH_ATTRIBUTION },
					outcome: "refused",
				});
				throw fail("E_TORCH_PROVIDER_NOT_READY", reason);
			}
		}
		const entity = this.#runtime.agentFor(TORCH_MEMBER_ID);
		const sid = await this.#resolveSession(session);
		// PORCH-320: the session row of record exists from the turn — the
		// member send's #ensureDefault carry. A first exchange never leaves
		// its conversation rowless on the panel: the conversations list
		// composes every landed row, the landed pane binds, and the post-turn
		// projection carries a real row. Non-default sessions are verified
		// above, so this is a no-op for them.
		if (!(await entity.sessions.get(sid))) {
			await entity.sessions.create({ id: sid });
		}
		const before = (await entity.memory.bySession(sid)).length;
		// PORCH-319: the turn fans the SAME closed wire vocabulary every
		// member conversation composes (conversation.token/entry/tool and
		// the activity family, the settle's state frame) — the member
		// surface's stream machinery consumes it verbatim, keyed to the
		// acting actor's DID. The settled turn never rides the ack.
		const turnId = randomUUID();
		const sink = (event) => {
			try {
				this.emit?.(actorDid, event);
			} catch {
				// An unreachable fan-out never errors the settled turn.
			}
			if (typeof onEvent === "function") onEvent(event);
		};
		// The abort seam of record — the conversation abort's own law: the
		// loop preserves the partial and settles honestly, never an error.
		const controller = new AbortController();
		const turnKey = `${actorDid}:${sid}`;
		this.#active.set(turnKey, controller);
		const runTurn = async () => {
			try {
				return await entity.runTurn({
					text,
					session: sid,
					signal: controller.signal,
					onToken: (delta) => sink({ type: "conversation.token", did: actorDid, session: sid, turnId, delta }),
					// PORCH-168's law carries: every tool entry reports AS the loop
					// appends it — the pane renders the turn's real tool activity
					// live and a refusal never sits silent.
					onTool: ({ entry }) => {
						if (!entry) return;
						sink({ type: "conversation.tool", did: actorDid, session: sid, turnId, entry });
					},
					// PORCH-165 reopen's law carries: EVERY agent and user entry
					// reports AS the loop appends it.
					onAgentEntry: (entry) => sink({ type: "conversation.entry", did: actorDid, session: sid, entry }),
					onUserEntry: (entry) => sink({ type: "conversation.entry", did: actorDid, session: sid, entry }),
					// The activity family (thinking/tool_call_*/provider_retry/
					// turn_end) rides the SAME translation the member wire composes.
					onEvent: (event) => {
						const { type: kind, ...fields } = event ?? {};
						if (typeof kind !== "string") return;
						sink({ type: `conversation.${kind}`, did: actorDid, session: sid, turnId, ...fields });
					},
				});
			} finally {
				this.#active.delete(turnKey);
			}
		};
		// PORCH-341: each conversation's turns queue behind their own
		// conversation only — a decision's report turn composes behind any
		// in-flight turn here, never concurrent.
		const pending = (this.#sessionChains.get(sid) ?? Promise.resolve()).catch(() => {});
		const settle = pending.then(runTurn);
		this.#sessionChains.set(sid, settle.catch(() => {}));
		const result = await settle;
		// The settle's state frame of record (provenance beside turnId — the
		// pane's model line and the row's association ride it).
		sink({
			type: "conversation.state",
			did: actorDid,
			session: sid,
			turnId,
			provenance: result?.provenance ?? null,
		});
		const entries = (await entity.memory.bySession(sid)).slice(before);
		return { text: result.text, entries, toolsUsed: result.toolsUsed ?? [], session: sid, turnId };
	}

	async #resolveSession(session) {
		if (session === undefined || session === null) return SESSION_DEFAULT;
		if (session === SESSION_DEFAULT) return session;
		const record = await this.#runtime.agentFor(TORCH_MEMBER_ID).sessions.get(session);
		if (!record) {
			throw fail("E_CONVERSATION_NOT_FOUND", "That conversation is not on Torch's stream.");
		}
		return session;
	}

	/**
	 * One conversation's history for the chat surface (actor-gated) — the
	 * SAME page shape the member read composes (PORCH-319: one builder, one
	 * shape; the pane's machinery consumes it verbatim, topic pointer and
	 * page window included). Resolved fresh from Torch's own stores.
	 */
	async entries({ actorDid, session, before = null, limit = null, topic = null }) {
		await this.requireChatAccess(actorDid);
		await this.ensureEntity();
		const sid = await this.#resolveSession(session);
		const entity = this.#runtime.agentFor(TORCH_MEMBER_ID);
		let record = await entity.sessions.get(sid);
		// The standing conversation of record exists from first read (the
		// member history read's own law) — the page's session projection
		// carries the family-shaped row, never an invented one.
		if (!record && sid === SESSION_DEFAULT) {
			record = await entity.sessions.create({ id: SESSION_DEFAULT });
		}
		if (!record) {
			return fail("E_CONVERSATION_NOT_FOUND", "That conversation is not on Torch's stream.");
		}
		return agentEntriesPage({ entity, record, sessionId: sid, before, limit, topic });
	}

	/** The conversation sessions of record (actor-gated) — the SAME sessionProjection family the member panel renders (never a second shape). */
	async conversations({ actorDid }) {
		await this.requireChatAccess(actorDid);
		const entity = this.#runtime.agentFor(TORCH_MEMBER_ID);
		const rows = await entity.sessions.list();
		return { conversations: rows.map((row) => sessionProjection(row)) };
	}

	/**
	 * Start a fresh conversation on Torch's stream (PORCH-319) — the ONE
	 * conversation create family keyed to Torch's id (the same machinery
	 * the member pane's Start affordance rides, never a second write path).
	 */
	async startConversation({ actorDid, label = null }) {
		await this.requireChatAccess(actorDid);
		const conversations = this.#conversationsOf();
		if (!conversations) {
			return fail("E_STORE_NOT_CONFIGURED", "Agent conversation storage is not wired on this hub yet — nothing was created.");
		}
		return conversations.createConversation(TORCH_MEMBER_ID, {
			label: typeof label === "string" && label.trim().length > 0 ? label : null,
			agent: (await this.entity()) ?? { name: TORCH_DISPLAY_NAME },
		});
	}

	/**
	 * Rename a conversation on Torch's stream (PORCH-319) — the ONE label
	 * write family keyed to Torch's id.
	 */
	async renameConversation({ actorDid, session, label }) {
		await this.requireChatAccess(actorDid);
		const conversations = this.#conversationsOf();
		if (!conversations) {
			return fail("E_STORE_NOT_CONFIGURED", "Agent conversation storage is not wired on this hub yet — nothing was renamed.");
		}
		return conversations.renameConversation(TORCH_MEMBER_ID, session, label, {
			agent: (await this.entity()) ?? { name: TORCH_DISPLAY_NAME },
		});
	}

	/**
	 * The conversation delete of record (PORCH-319): the owner-class
	 * confirm-then-delete riding the member conversation machinery's ONE
	 * delete family, keyed to Torch's own stream. The confirm law lives in
	 * the family (an unconfirmed delete refuses before anything moves);
	 * the service re-verifies chat access, names a live turn's refusal
	 * plainly (Torch's own active-turn map is the one truth), and the
	 * audited removal lands exactly the member family's rows.
	 */
	async deleteConversation({ actorDid, session, confirm = false }) {
		await this.requireChatAccess(actorDid);
		if (typeof session !== "string" || session.trim().length === 0) {
			return fail("E_CONVERSATION_NOT_FOUND", "That conversation is not on Torch's stream.");
		}
		const sid = session.trim();
		for (const turnKey of this.#active.keys()) {
			if (turnKey.endsWith(`:${sid}`)) {
				return fail(
					"E_CONVERSATION_TURN_IN_FLIGHT",
					"Torch is mid-turn in that conversation — try again once it finishes.",
				);
			}
		}
		const conversations = this.#conversationsOf();
		if (!conversations) {
			return fail("E_STORE_NOT_CONFIGURED", "Agent conversation storage is not wired on this hub yet — nothing was deleted.");
		}
		const result = await conversations.deleteConversation(TORCH_MEMBER_ID, sid, {
			confirm: confirm === true,
			// PORCH-319: Torch's hub entity has no memberAgents row — the
			// standing surface passes the entity of record the delete family
			// stores over; the delete family itself re-verifies the live
			// record before anything moves.
			agent: (await this.entity()) ?? { name: TORCH_DISPLAY_NAME },
		});
		// The torch surface's own attribution of record: the ACTOR's audited
		// row beside the family's own (the family keys the conversation's
		// owner; the acting owner or delegate is the actor on this surface).
		if (result?.deleted === true) {
			await this.audit.record({
				type: "torch-conversation-deleted",
				actorIdentityRef: actorDid,
				detail: { conversationId: sid, agent: TORCH_ATTRIBUTION },
				outcome: "recorded",
			});
		}
		return result;
	}

	/**
	 * The abort seam of record (PORCH-181's own law carries): stops the
	 * named conversation's active turn — `session` names the conversation
	 * of record when carried; without one the actor's one live turn is
	 * addressed. The loop preserves the partial and settles honestly.
	 */
	stopTurn({ actorDid, session = null } = {}) {
		const resolve = (session ?? undefined) === undefined ? null : session;
		let stopped = 0;
		for (const [turnKey, controller] of this.#active) {
			if (actorDid != null && !turnKey.startsWith(`${actorDid}:`)) continue;
			if (actorDid != null && resolve !== null && !turnKey.endsWith(`:${resolve}`)) continue;
			if (actorDid == null && resolve !== null && !turnKey.endsWith(`:${resolve}`)) continue;
			controller.abort();
			stopped += 1;
		}
		return { stopped: stopped > 0 };
	}

	//
	// ── PORCH-312: the standing interface's visibility-panel reads ─────
	// Every read is chat-access gated (owner + owner-granted delegates
	// only, one audited refusal family), resolves ONLY through Torch's own
	// stores (keyset `member:torch:hub:…`) or through Torch's own id on an
	// existing family, and writes NOTHING: reads ride the same services
	// and projections the member-experience panels render — no parallel
	// read path, no new storage seam, no invented row anywhere.
	//

	/** The ONE entity of record's runtime agent (the single Torch context every panel read composes through). */
	#entityOf() {
		return this.#runtime.agentFor(TORCH_MEMBER_ID);
	}

	/** The topics of record: the runtime library's topic model read through Torch's own stores — the same runtime topic rows and projection the member memory view renders, with no member curation invented (Torch curates nothing member-side; its own curation records are the only trail). */
	async topics({ actorDid }) {
		await this.requireChatAccess(actorDid);
		const entity = this.#entityOf();
		const [topicRows, curation] = await Promise.all([
			entity.topics.list(),
			typeof entity.memory.curationState === "function"
				? entity.memory.curationState()
				: Promise.resolve(new Map()),
		]);
		return { topics: topicRows.map((t) => topicProjection(t, curation.get(t.name) ?? null)) };
	}

	/** Torch's own projects of record: the module's member_projects family read keyed to Torch's id ONLY (a member's project row never appears — the query names torch:hub and nothing else), projected through the projects family's own projection joined to Torch's conversation projections. Torch's registry holds no project write path, so its rows exist only if the machinery ever filed them — an empty list is the honest state, never invented. */
	async listProjects({ actorDid }) {
		await this.requireChatAccess(actorDid);
		if (!this.projects) {
			return fail("E_STORE_NOT_CONFIGURED", "The projects record family is not wired on this hub yet — Torch's project rows come through the same family once it is.");
		}
		const rows = await this.projects.find({ memberId: TORCH_MEMBER_ID });
		const sessionRows = (await this.#entityOf().sessions.list()).map((row) => sessionProjection(row));
		return {
			projects: (rows ?? [])
				.sort((a, b) => String(b.updatedAt ?? b.createdAt ?? "").localeCompare(String(a.updatedAt ?? a.createdAt ?? "")))
				.map((row) => projectProjection(row, sessionRows)),
		};
	}

	/** Torch's own workspace tree: the jailed storage seam of record read at Torch's own root (the same read the member browser renders — its refusals carry through verbatim when the hub never configured the workspace). Torch's registry holds no workspace tool family, so its root holds only what the machinery ever wrote there; an empty tree is the honest state, never invented. */
	async workspaceTree({ actorDid }) {
		await this.requireChatAccess(actorDid);
		if (!this.workspace) {
			return fail("E_STORE_NOT_CONFIGURED", "The workspace storage seam of record is not wired on this hub yet — the workspace browser opens once it is.");
		}
		return this.workspace.tree(TORCH_MEMBER_ID);
	}

	/** Torch's own jobs of record: the assembled jobs engine's own list read, keyed to Torch's id ONLY (Torch never holds a member's jobs — the ownerId of record is torch:hub or nothing). An unwired engine refuses in the jobs family's own plain language. */
	async jobs({ actorDid }) {
		await this.requireChatAccess(actorDid);
		if (!this.jobsList) {
			return fail("E_STORE_NOT_CONFIGURED", "The jobs engine is not wired on this hub yet — the jobs list opens once it is.");
		}
		return this.jobsList();
	}
}
