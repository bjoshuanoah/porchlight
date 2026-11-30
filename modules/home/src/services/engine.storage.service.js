import { requireSignedSession, requireSession } from "../util/writes.js";
import { fail } from "./errors.js";

/**
 * Engine storage service (PORCH-171). The wizard's storage question rides
 * the engine console's validated setup plane of record (PORCH-136):
 *
 *   status     — the live storage answer (configured? primary/failover);
 *   test       — the write-test passthrough for one location;
 *   configure  — THE answer of record: the engine write-tests both
 *                locations and persists the same configuration of record
 *                PORCH-136 owns. Reimplemented nowhere — the relay only
 *                carries the family app's traffic to the engine plane, and
 *                the engine's refusal passes back verbatim.
 *
 * Owner-gated on every path (the storage answer is an owner surface, like
 * pairing and camera admin). The engine connection of record is required:
 * the engine keeps the recordings, so the storage question waits for it —
 * fail closed with plain language, never a silent relay.
 */

/** Family-language refusal copy of record for the storage relay, keyed by class. */
export const ENGINE_STORAGE_COPY = {
	E_ENGINE_UNPAIRED: "Connect the camera engine first — it keeps your recordings, so the storage answer waits for it. The bring-up wizard's first step connects it.",
	E_STORAGE_UNAVAILABLE: "Porchlight couldn't reach the engine's storage question — check that the engine is running, then try again.",
};

function defaultNow() {
	return new Date().toISOString();
}

export class EngineStorageService {
	/**
	 * @param {import("./home.service.js").HomeService} homes
	 * @param {import("./audit.service.js").HomeAuditService} audit
	 * @param {{ verifySession, registeredDeviceKey }} identity
	 * @param {object | null} engine — the engine seam of record (the live
	 *   facade or a static adapter); its `storageConsole` relay is the one
	 *   transport into the engine console's storage plane. Absent → every
	 *   path fails closed with plain language.
	 * @param {() => string} [now]
	 */
	constructor(homes, audit, identity, engine, now = defaultNow) {
		this.homes = homes;
		this.audit = audit;
		this.verifySession = identity.verifySession;
		this.registeredDeviceKey = identity.registeredDeviceKey ?? null;
		this.engine = engine ?? null;
		this.now = now;
	}

	/** GET /homes/:homeId/engine/storage — the live storage answer, owner-gated. */
	async status({ accessToken, homeId } = {}) {
		await this.#requireOwner({ accessToken, homeId });
		const answer = await this.#relay({ method: "GET" });
		return answer.body ?? { configured: false, state: "not-configured" };
	}

	/**
	 * POST /homes/:homeId/engine/storage/test — one location's write-test,
	 * answered by the engine's own test (PORCH-136's machinery, verbatim).
	 */
	async testLocation({ accessToken, homeId, location } = {}) {
		await this.#requireOwner({ accessToken, homeId });
		const spot = typeof location === "string" ? location.trim() : "";
		if (!spot) {
			return fail("E_VALIDATION", "Enter a spot for Porchlight to test before saving.");
		}
		const answer = await this.#relay({ method: "POST", path: "test", body: { location: spot } });
		return answer.body ?? { ok: false, reason: "the engine's write test couldn't run" };
	}

	/**
	 * PUT /homes/:homeId/engine/storage — the storage answer of record.
	 * Device-signed, owner-only: the engine write-tests the primary (and the
	 * optional failover) and persists the configuration of record. A failed
	 * write-test persists NOTHING (the engine refuses first) and the
	 * verbatim refusal rides back to the family surface.
	 */
	async configure({ accessToken, homeId, payload, signature } = {}) {
		const { did, deviceSignature } = await requireSignedSession({
			accessToken, payload, signature,
			verifySession: this.verifySession,
			registeredDeviceKey: this.registeredDeviceKey,
		});
		await this.#requireOwner({ accessToken, homeId, did });
		const primary = typeof payload?.primary === "string" ? payload.primary.trim() : "";
		if (!primary) {
			return fail("E_VALIDATION", "Answer the storage question: name the spot where your recordings should live.");
		}
		const body = { primary };
		const failover = typeof payload?.failover === "string" ? payload.failover.trim() : "";
		if (failover) body.failover = failover;
		if (Number.isInteger(payload?.eventRetentionDays) && payload.eventRetentionDays >= 1) {
			body.eventRetentionDays = payload.eventRetentionDays;
		}
		const answer = await this.#relay({ method: "PUT", body });
		if (answer.status === 422) {
			return fail("E_STORAGE_REFUSED", typeof answer.body?.error === "string" && answer.body.error.trim()
				? answer.body.error
				: "The engine refused that storage answer — neither location was saved.");
		}
		if (answer.status !== 200 && answer.status !== 201) {
			return fail("E_STORAGE_UNAVAILABLE", ENGINE_STORAGE_COPY.E_STORAGE_UNAVAILABLE);
		}
		// The audit law carries: the storage answer is a mutation, the actor
		// who issued the signed write lands in the property audit trail.
		await this.audit.record({
			type: "state-source-change",
			homeId,
			actorIdentityRef: did,
			deviceSignature,
			detail: { kind: "storage", action: "configure" },
			outcome: "configured",
		});
		return { configured: true, savedAt: this.now(), ...(answer.body ?? {}) };
	}

	// --- internals -------------------------------------------------------------

	/** The owner-only verdict (the same one pairing and camera admin apply). */
	async #requireOwner({ accessToken, homeId, did = null } = {}) {
		const actor = did ?? (await requireSession({ accessToken, verifySession: this.verifySession })).did;
		const authorized = await this.homes.authorizeMember({ did: actor, homeId });
		if (authorized.access?.accessClass !== "owner-membership" || authorized.role !== "owner") {
			return fail("E_NOT_PERMITTED", "The storage answer is the home owner's surface — ask them to answer it.");
		}
		return authorized;
	}

	/** The one relay into the engine console's storage plane; fail closed. */
	async #relay(input) {
		if (!this.engine?.storageConsole) {
			return fail("E_ENGINE_UNPAIRED", ENGINE_STORAGE_COPY.E_ENGINE_UNPAIRED);
		}
		const answer = await this.engine.storageConsole(input);
		if (!answer || answer.status === 0) {
			return fail("E_STORAGE_UNAVAILABLE", ENGINE_STORAGE_COPY.E_STORAGE_UNAVAILABLE);
		}
		return answer;
	}
}

export default EngineStorageService;
