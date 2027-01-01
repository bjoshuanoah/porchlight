import { createHash } from "node:crypto";

/**
 * Lux enablement of record (PORCH-306, pair 5 — the tiered
 * agent-availability contract). The owner global toggle (Lux & AI
 * Settings), the owner per-member toggle (the merged governance roster),
 * and the member self-toggle (member settings, Lux family) compose
 * fail-closed into ONE availability predicate evaluated hub-side at the
 * seams that already resolve agent surfaces:
 *
 *   owner global toggle → owner per-member toggle → member self-toggle
 *
 * (the profile-availability ceiling and the parental narrowing ride the
 * resolution chain downstream of this predicate, unchanged).
 *
 * The chain composes fail-closed at every layer; each layer's refusal is
 * audited with the layer's name and the acting member's own attribution.
 * Toggling on re-opens surfaces live from the next read — no restart, no
 * cache — because every composed read resolves from the collection of
 * record at call time.
 *
 * No-purge law: a toggle write carries ZERO deletion code on any path —
 * an off state stores nothing beyond the boolean fields and their audit
 * rows. Memory, workspace, topics, and profiles are untouched by any
 * toggle; re-enabling resumes the same state.
 *
 * Storage: ONE owner-governance document family (the
 * agent_network_grants pattern, PORCH-252) — the `agent_lux` collection
 * carries the hub-level global doc (`_id: "global"`) and one member-keyed
 * doc per member (owner per-member boolean + the member's own self
 * boolean, each with its own attribution). Absence IS the enabled
 * default: a hub that never flipped a toggle has every layer open, which
 * keeps the pre-Lux-posture behavior of every existing surface.
 *
 * The audit rows follow the agent module's append-only family
 * (AgentAuditService): flip rows carry from/to and the acting owner's
 * resolved display name seam renders the attribution (never a DID), and
 * every refusal lands a `lux-gate-refused` row with the deciding layer's
 * name.
 */
const LUX_GLOBAL_ID = "global";

/** Per-layer refusal copy — the plain family language of record. */
const LAYER_COPY = Object.freeze({
	global: "Lux is off for the whole household right now — the owner can turn it back on in Lux & AI Settings.",
	member: "Lux is off for you right now — the household owner manages this.",
	self: "Lux is off — you turned it off. Turn it back on from your settings to pick up where you left off.",
});

function keyOf(memberId) {
	return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

function defaultNow() {
	return new Date().toISOString();
}

function error(code, message) {
	return Object.assign(new Error(message), { code });
}

export class LuxService {
	/**
	 * @param {import("@porchlight/shared").CollectionLike} lux the "agent_lux" collection
	 * @param {import("./audit.service.js").AgentAuditService} audit
	 * @param {{
	 *   isAdmin?: ((did: string) => Promise<boolean> | boolean) | null,
	 *   names?: ((dids: string[]) => Promise<Array<{ did: string, displayName: string | null }>>) | null,
	 *   emit?: ((envelope: object) => void) | null,
	 * }} [seams]
	 *   `names` is the identity-plane display-name resolver (the owner
	 *   surface's attribution renders a display name, never a DID); `emit`
	 *   fans a `lux.changed` envelope to the hub's roster channel so the
	 *   owner surfaces re-render live (no polling).
	 * @param {() => string} [now]
	 */
	constructor(lux, audit, { isAdmin = null, names = null, emit = null } = {}, now = defaultNow) {
		if (!lux || typeof lux.findOne !== "function" || typeof lux.insertOne !== "function") {
			throw new TypeError("LuxService: the agent_lux collection is required");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("LuxService: the agent audit service is required (flips and refusals are audited, never silent)");
		}
		this.lux = lux;
		this.audit = audit;
		this.isAdmin = isAdmin;
		this.names = names;
		this.emit = typeof emit === "function" ? emit : null;
		this.now = now;
	}

	/** The owner global layer of record — read LIVE; absence is the enabled default. */
	async globalEnabled() {
		const doc = await this.lux.findOne({ _id: LUX_GLOBAL_ID });
		return doc?.enabled !== false;
	}

	/** The owner per-member layer of record — read LIVE; absence is the enabled default. */
	async memberEnabled(memberId) {
		if (typeof memberId !== "string" || memberId.length === 0) return false;
		const doc = await this.lux.findOne({ _id: keyOf(memberId) });
		return doc?.enabled !== false;
	}

	/** The member's own self-toggle layer of record — read LIVE; absence is the enabled default. */
	async selfEnabled(memberId) {
		if (typeof memberId !== "string" || memberId.length === 0) return false;
		const doc = await this.lux.findOne({ _id: keyOf(memberId) });
		return doc?.self !== false;
	}

	/**
	 * THE availability predicate of record — every gated seam composes
	 * through here: hub global ON, the member's owner toggle ON, the
	 * member's own self toggle ON. Fail-closed at every layer.
	 * @returns {Promise<boolean>}
	 */
	async enabledFor(memberId) {
		if (typeof memberId !== "string" || memberId.length === 0) return false;
		return (await this.globalEnabled()) && (await this.memberEnabled(memberId)) && (await this.selfEnabled(memberId));
	}

	/**
	 * The member-facing fact of record for the Lux family view: the
	 * composed state plus each layer — no identity refs, no owner
	 * attribution (the family-facing posture keeps the deciding party
	 * out of member copy).
	 */
	async memberView(memberId) {
		const state = await this.#layersFor(memberId);
		return {
			enabled: state.enabled,
			global: state.global,
			member: state.member,
			self: state.self,
		};
	}

	/**
	 * The gated-seam enforcement of record: a closed member's agent
	 * surface refuses with the layer's plain family language, and the
	 * refusal lands its audited row (`lux-gate-refused`, the layer named
	 * beside the action). An open member continues untouched.
	 * @returns {Promise<void>} resolves when the surface may open
	 */
	async requireEnabled(memberId, { action } = {}) {
		if (typeof memberId !== "string" || memberId.length === 0) {
			throw error("E_MUST_SIGN_IN", "Sign in first.");
		}
		const state = await this.#layersFor(memberId);
		if (state.enabled) return;
		const layer = state.global === false ? "global" : state.member === false ? "member" : "self";
		await this.audit.record({
			type: "lux-gate-refused",
			actorIdentityRef: memberId,
			detail: { memberId, action: action ?? null, layer },
			outcome: "denied",
		});
		throw error("E_LUX_DISABLED", LAYER_COPY[layer]);
	}

	/**
	 * The owner surface's per-member rows of record (the merged governance
	 * roster's Lux facts): owner state, the member's own self state, and
	 * the composed verdict — attribution resolved to display names, never
	 * DIDs.
	 * @returns {Promise<Array<{ memberId: string, enabled: boolean, self: boolean, composed: boolean, updatedAt: string | null, updatedByName: string | null, selfUpdatedAt: string | null }>>}
	 */
	async rowsFor(memberIds) {
		const wanted = [...new Set((Array.isArray(memberIds) ? memberIds : []).filter((id) => typeof id === "string" && id))];
		const rows = await Promise.all(wanted.map(async (memberId) => {
			const doc = await this.lux.findOne({ _id: keyOf(memberId) });
			const state = await this.#layersFor(memberId);
			return {
				memberId,
				enabled: doc?.enabled !== false,
				self: doc?.self !== false,
				composed: state.enabled,
				updatedAt: doc?.updatedAt ?? null,
				updatedBy: doc?.updatedBy ?? null,
				selfUpdatedAt: doc?.selfUpdatedAt ?? null,
				global: state.global,
			};
		}));
		const nameByDid = new Map();
		const dids = new Set(rows.map((row) => row.updatedBy).filter((did) => typeof did === "string" && did));
		if (this.names && dids.size > 0) {
			const resolved = await this.names([...dids]);
			for (const row of Array.isArray(resolved) ? resolved : []) {
				if (row?.did && typeof row.displayName === "string" && row.displayName.trim()) nameByDid.set(row.did, row.displayName.trim());
			}
		}
		return rows.map(({ updatedBy, ...rest }) => ({
			...rest,
			updatedByName: updatedBy == null ? null : nameByDid.get(updatedBy) || "Unknown member",
		}));
	}

	/**
	 * The owner surface's global facts of record (the Lux & AI Settings
	 * toggle): state + attribution, display name resolved, never a DID.
	 */
	async globalState() {
		const doc = await this.lux.findOne({ _id: LUX_GLOBAL_ID });
		const out = {
			enabled: doc?.enabled !== false,
			updatedAt: doc?.updatedAt ?? null,
			updatedByName: null,
		};
		if (typeof doc?.updatedBy === "string" && doc.updatedBy && this.names) {
			const resolved = await this.names([doc.updatedBy]);
			const row = (Array.isArray(resolved) ? resolved : []).find((r) => r?.did === doc.updatedBy);
			out.updatedByName = row?.displayName?.trim() || "Unknown member";
		}
		return out;
	}

	/**
	 * The owner flips Lux globally (Lux & AI Settings write of record):
	 * admin-gated, the equal flip a no-op, one audited `lux-global-flip`
	 * row, live from the next composed read. Toggles carry ZERO deletion
	 * code — the booleans and the audit row are the whole write.
	 * @param {string | null} [attribution]
	 *   An attributed agent riding the owner's decision (Torch's hub-admin
	 *   attribution rides in the flip row's actor detail beside the owner's,
	 *   resolved names never DIDs). Never a write authority — the acting
	 *   principal stays the owner the row composes.
	 * @returns {Promise<{ enabled: boolean, updatedAt: string | null, updatedByName: string | null }>}
	 */
	async setGlobal({ actorDid, isAdmin = null, enabled, attribution = null } = {}) {
		if (isAdmin !== true && !((await this.isAdmin?.(actorDid)) === true)) {
			throw error("E_NOT_PERMITTED", "Only the household owner turns Lux on or off for the whole household.");
		}
		if (typeof enabled !== "boolean") {
			throw error("E_LUX_BODY", "A Lux flip carries { enabled: boolean } — on or off, nothing else.");
		}
		const current = await this.lux.findOne({ _id: LUX_GLOBAL_ID });
		const from = current?.enabled !== false;
		if (from === enabled) {
			return { enabled: from, updatedAt: current?.updatedAt ?? null, updatedByName: await this.#resolvingNameFor(current?.updatedBy ?? null) };
		}
		const at = this.now();
		if (current) await this.lux.updateOne({ _id: LUX_GLOBAL_ID }, { $set: { enabled, updatedBy: actorDid, updatedAt: at } });
		else await this.lux.insertOne({ _id: LUX_GLOBAL_ID, enabled, updatedBy: actorDid, updatedAt: at });
		await this.audit.record({
			type: "lux-global-flip",
			actorIdentityRef: actorDid,
			detail: { from, to: enabled, ...(typeof attribution === "string" && attribution ? { agent: attribution } : {}) },
			outcome: "recorded",
		});
		this.#emitChanged();
		return { enabled, updatedAt: at, updatedByName: await this.#resolvingNameFor(actorDid) };
	}

	/**
	 * The owner flips Lux for ONE member (the merged governance roster's
	 * write seam): admin-gated, the equal flip a no-op, one audited
	 * `lux-member-flip` row. Exactly that member's surfaces open or close
	 * live — siblings continue. `attribution` carries the attributed agent
	 * riding the owner's decision in the flip row's actor detail (Torch's
	 * hub-admin attribution, resolved names never DIDs), never a write
	 * authority — the acting principal stays the owner the row composes.
	 * @returns {Promise<{ memberId: string, enabled: boolean, updatedAt: string | null, updatedByName: string | null }>}
	 */
	async setForMember({ actorDid, isAdmin = null, memberId, enabled, attribution = null } = {}) {
		if (isAdmin !== true && !((await this.isAdmin?.(actorDid)) === true)) {
			throw error("E_NOT_PERMITTED", "Only the household owner turns Lux on or off for one member.");
		}
		if (typeof memberId !== "string" || memberId.trim().length === 0) {
			throw error("E_LUX_BODY", "A member flip names the member it governs — nothing else flips a member's Lux.");
		}
		if (typeof enabled !== "boolean") {
			throw error("E_LUX_BODY", "A member flip carries { enabled: boolean } — on or off, nothing else.");
		}
		const id = keyOf(memberId.trim());
		const current = await this.lux.findOne({ _id: id });
		const from = current?.enabled !== false;
		if (from === enabled) {
			return { memberId, enabled: from, updatedAt: current?.updatedAt ?? null, updatedByName: await this.#resolvingNameFor(current?.updatedBy ?? null) };
		}
		const at = this.now();
		const $set = { enabled, updatedBy: actorDid, updatedAt: at };
		await this.#upsertMemberDoc(id, $set, memberId);
		await this.audit.record({
			type: "lux-member-flip",
			actorIdentityRef: actorDid,
			detail: { memberId, from, to: enabled, ...(typeof attribution === "string" && attribution ? { agent: attribution } : {}) },
			outcome: "recorded",
		});
		this.#emitChanged();
		return { memberId, enabled, updatedAt: at, updatedByName: await this.#resolvingNameFor(actorDid) };
	}

	/**
	 * The member's own self-toggle (member settings, Lux family — the ONE
	 * member-attributed write). The write always applies its own boolean
	 * live; the composed verdict still follows the owner chain — a member
	 * never self-enables above an owner-off state, because the predicate
	 * composes at every read. One audited `lux-self-flip` row.
	 * @returns {Promise<{ enabled: boolean, global: boolean, member: boolean, self: boolean }>} the composed state of record
	 */
	async setSelf({ actorDid, enabled } = {}) {
		if (typeof actorDid !== "string" || actorDid.length === 0) {
			throw error("E_MUST_SIGN_IN", "Sign in first.");
		}
		if (typeof enabled !== "boolean") {
			throw error("E_LUX_BODY", "Your Lux toggle carries { enabled: boolean } — on or off, nothing else.");
		}
		const id = keyOf(actorDid);
		const current = await this.lux.findOne({ _id: id });
		const from = current?.self !== false;
		if (from !== enabled) {
			const at = this.now();
			await this.#upsertMemberDoc(id, { self: enabled, selfUpdatedBy: actorDid, selfUpdatedAt: at }, actorDid);
			await this.audit.record({
				type: "lux-self-flip",
				actorIdentityRef: actorDid,
				detail: { from, to: enabled },
				outcome: "recorded",
			});
			this.#emitChanged();
		}
		const state = await this.#layersFor(actorDid);
		return { enabled: state.enabled, global: state.global, member: state.member, self: enabled };
	}

	// ── internal ──

	/** Every layer of record for one member, read live (no cache outlives a write). */
	async #layersFor(memberId) {
		const global = await this.globalEnabled();
		if (!global) {
			// The outer layer decides the verdict alone — the member facts
			// still resolve for the view, but the read stays fail-closed.
			const member = await this.memberEnabled(memberId);
			const self = await this.selfEnabled(memberId);
			return { enabled: false, global, member, self };
		}
		const member = await this.memberEnabled(memberId);
		const self = await this.selfEnabled(memberId);
		return { enabled: global && member && self, global, member, self };
	}

	/**
	 * The member doc's upsert of record. The collection stores the owner
	 * fields and the self fields side by side on ONE member-keyed doc: an
	 * owner flip and a self flip are two fields with their own
	 * attribution, never each other's writes.
	 */
	async #upsertMemberDoc(id, $set, memberId = null) {
		const current = await this.lux.findOne({ _id: id });
		if (current) await this.lux.updateOne({ _id: id }, { $set });
		else await this.lux.insertOne({ ...$set, _id: id, ...(memberId ? { memberId } : {}) });
	}

	async #resolvingNameFor(did) {
		if (typeof did !== "string" || !did || !this.names) return null;
		const resolved = await this.names([did]);
		const row = (Array.isArray(resolved) ? resolved : []).find((r) => r?.did === did);
		return row?.displayName?.trim() || "Unknown member";
	}

	#emitChanged() {
		if (this.emit) this.emit({ type: "lux.changed", at: this.now() });
	}
}

export { LAYER_COPY as LUX_LAYER_COPY, LUX_GLOBAL_ID };

export default LuxService;
