import { createHash } from "node:crypto";

/**
 * The per-member local network access grants (PORCH-252, PORCH-I-013 PRD 1
 * + TS 1 — the member grant class, Brian's Dec 17, 2026 ruling with the
 * same-day loopback correction): the owner-managed, member-keyed grant
 * document family the internal-range guard consults at call time. The
 * default state of every member is ungranted — a member's agent reaching a
 * private-range (LAN) target refuses exactly as the standing guard does,
 * with plain language naming the owner as the fix path. The grant admits
 * private/LAN ranges INCLUDING loopback (the engine's local model host at
 * 127.0.0.1 is the motivating admitted target), and the admitted calls ride
 * the ONE managed egress path unchanged — the grant never opens a second
 * egress route.
 *
 * Delegation composes untouched: the grant is the acting member's own
 * boundary, the whole boundary their agent inherits — no agent-side surface
 * exists and no separate agent permission world is invented here.
 *
 * The storage of record is the owner-governance family's per-member
 * document pattern (the workspace quota's `agent_workspace_quotas` shape):
 * one document per member, keyed by the member key, read LIVE on every
 * guard verdict and every surface read — a grant or revoke applies with no
 * restart, and every flip lands an audited row attributed to the acting
 * owner (type "network-grant-flip", detail { memberId, from, to }), the
 * same law the tool gates ride. Equal flips are no-ops (a no-op is not a
 * flip: no write, no row).
 */
export class NetworkGrantsService {
	/**
	 * @param {import("@porchlight/shared").CollectionLike} grants the "agent_network_grants" collection
	 * @param {import("./audit.service.js").AgentAuditService} audit
	 * @param {{ isAdmin?: ((did: string) => Promise<boolean> | boolean) | null, names?: ((dids: string[]) => Promise<Array<{ did: string, displayName: string | null }>>) | null }} seams
	 *   `names` is the identity-plane display-name resolver: the owner
	 *   surface's attribution renders the acting owner's resolved display
	 *   name at this seam, never a DID (the identity-rendering law); an
	 *   unresolved identity renders "Unknown member".
	 * @param {() => string} [now]
	 */
	constructor(grants, audit, { isAdmin = null, names = null } = {}, now = defaultNow) {
		if (!grants || typeof grants.findOne !== "function" || typeof grants.insertOne !== "function") {
			throw new TypeError("NetworkGrantsService: the agent_network_grants collection is required");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("NetworkGrantsService: the agent audit service is required (flips are audited, never silent)");
		}
		if (isAdmin != null && typeof isAdmin !== "function") {
			throw new TypeError("NetworkGrantsService: isAdmin must be a (did) => boolean seam");
		}
		if (names != null && typeof names !== "function") {
			throw new TypeError("NetworkGrantsService: names must be a (dids) => display-names resolver");
		}
		this.grants = grants;
		this.audit = audit;
		this.isAdmin = isAdmin;
		this.names = names;
		this.now = now;
	}

	/**
	 * The member's grant of record, read LIVE from the collection — the
	 * guard's read-at-call-time seam (a flip applies from the member's next
	 * agent call with no restart).
	 *
	 * @param {string} memberId
	 * @returns {Promise<boolean>}
	 */
	async grantedFor(memberId) {
		const doc = await this.grants.findOne({ _id: keyOf(memberId) });
		return doc ? !!doc.granted : false; // no document = the ungranted default of every member
	}

	/**
	 * The owner surface's rows of record (beside the member roster's
	 * workspace governance): each member's grant state with timestamps —
	 * the attribution line resolved to a display name at THIS seam, never a
	 * DID; an unresolvable identity renders "Unknown member".
	 *
	 * @param {string[]} memberIds
	 * @returns {Promise<Array<{ memberId: string, granted: boolean, updatedAt: string | null, updatedByName: string | null }>>}
	 */
	async rowsFor(memberIds) {
		const wanted = [...new Set((Array.isArray(memberIds) ? memberIds : []).filter((id) => typeof id === "string" && id))];
		const rows = await Promise.all(wanted.map(async (memberId) => {
			const doc = await this.grants.findOne({ _id: keyOf(memberId) });
			return {
				memberId,
				granted: doc ? !!doc.granted : false,
				updatedAt: doc?.updatedAt ?? null,
				updatedBy: doc?.updatedBy ?? null,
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
	 * The owner flips one member's grant (grant or revoke): the write of
	 * record + its audited flip row (owner-attributed; the identity seam
	 * resolves the display name at render). Admin-gated — members never see
	 * and never write this seam. Applies live (the guard reads the
	 * collection per call) with no restart.
	 *
	 * @param {{ actorDid: string, memberId: string, granted: boolean }} input
	 * @returns {Promise<{ memberId: string, granted: boolean, updatedAt: string | null }>}
	 */
	async set({ actorDid, memberId, granted }) {
		if (!((await this.isAdmin?.(actorDid)) === true)) {
			throw this.#error("E_NOT_PERMITTED", "Only the hub's owner manages member local network access.");
		}
		if (typeof memberId !== "string" || memberId.trim().length === 0) {
			throw this.#error("E_GRANT_BODY", "A grant flip names the member it governs — nothing else flips a member's local network access.");
		}
		if (typeof granted !== "boolean") {
			throw this.#error("E_GRANT_BODY", "A grant flip carries { granted: boolean } — nothing else flips a member's local network access.");
		}
		const id = keyOf(memberId);
		const current = await this.grants.findOne({ _id: id });
		const from = current ? !!current.granted : false;
		if (from === granted) {
			// Equal flips are no-ops: the state of record already matches — no
			// write, no flip row (a no-op is not a flip).
			return { memberId, granted: from, updatedAt: current?.updatedAt ?? null };
		}
		const at = this.now();
		const existing = await this.grants.findOne({ _id: id });
		if (existing) await this.grants.updateOne({ _id: id }, { $set: { granted, updatedBy: actorDid, updatedAt: at } });
		else await this.grants.insertOne({ _id: id, memberId, granted, updatedBy: actorDid, updatedAt: at });
		await this.audit.record({
			type: "network-grant-flip",
			actorIdentityRef: actorDid,
			detail: { memberId, from, to: granted },
			outcome: "recorded",
		});
		return { memberId, granted, updatedAt: at };
	}

	#error(code, message) {
		const e = new Error(message);
		e.code = code;
		return e;
	}
}

/** The owner-governance family's member key (the workspace quota's convention). */
function keyOf(memberId) {
	return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

function defaultNow() {
	return new Date().toISOString();
}
