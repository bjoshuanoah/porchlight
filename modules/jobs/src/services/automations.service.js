import { fail } from "./errors.js";
import { jobProjection } from "./projection.js";

/**
 * The Automations surface's service of record (PORCH-203): the owner-gated,
 * house-scoped rule builder over the ONE shared job engine. Rules ARE the
 * engine's job documents — the same jobs collection, the same run history,
 * the same fire path, the same audit trail (no second scheduler, no second
 * rule store). The surface adds ONLY the ownership and house law:
 *
 * - Owner gate: every open and every mutation resolves the caller against
 *   the house of record through the injected house authorizer (the home
 *   module's membership resolution, wired by the hub) — a non-member (a
 *   visit grant, an anonymous call) is refused with a plain reason, never
 *   an empty success.
 * - House scoping: rules scope to the selected house filter — the list
 *   serves only that house's rules, and a cross-house rule reference
 *   resolves NOTHING (never a 200).
 * - Contract-level validation of the home vertical (PORCH-I-008): a
 *   device-state trigger names a device of the selected house and a
 *   device-control action names its control in the selected house,
 *   resolved through the injected house facts (the home module's device
 *   actor seams — never a cross-module import). Unwired facts keep the
 *   engine's own shape validation only (the honest default: the hub always
 *   wires them live).
 *
 * Fire-time law: every action rides the engine's ONE fire path (the
 * trigger-envelope turn). Delegation re-checks ride the machinery the
 * turn's tools and the home module's command path already enforce live
 * per call (PORCH-149-class hub-side checks with audit attribution).
 */

/** The plain refusal copy of record for a non-member open or mutation. */
export const AUTOMATIONS_MEMBERS_ONLY_COPY =
	"Automations belong to the home's members — a visit grant carries only the controls it was granted.";

function defaultNow() {
	return new Date().toISOString();
}

function cleanText(value) {
	return typeof value === "string" ? value.trim() : "";
}

/**
 * @param {{
 *   engine: object, the ONE shared job engine (JobEngineService)
 *   authorizeHouse?: (({ did: string, houseId: string }) => Promise<{ access?: { accessClass?: string|null }, role?: string|null }> | null) | null,
 *     The house membership resolution (the home module's authorizeMember,
 *     wired by the hub — the module never imports home). Absent → the
 *     surface refuses every open and mutation honestly rather than opening
 *     ungated.
 *   houseFacts?: {
 *     deviceVisible?: (({ did: string, houseId: string, deviceId: string }) => Promise<object|null>) | null,
 *       The house's device-visibility resolution (the home module's device
 *       actor seam, wired by the hub). Unwired → the engine's own shape
 *       validation only.
 *     cameraVisible?: (({ did: string, houseId: string, cameraRef: string }) => Promise<object|null>) | null,
 *       The house's camera-visibility resolution (the home module's camera
 *       actor seam, wired by the hub). Unwired → the engine's own shape
 *       validation only.
 *   } | null,
 *   now?: () => string,
 * }} deps
 */
export class AutomationsService {
	constructor({ engine, authorizeHouse = null, houseFacts = null, now = defaultNow }) {
		if (!engine || typeof engine.createJob !== "function") {
			throw new TypeError("AutomationsService: the ONE shared job engine is required (rules ARE the engine's job documents — no second rule store exists)");
		}
		this.engine = engine;
		this.authorizeHouse = typeof authorizeHouse === "function" ? authorizeHouse : null;
		const facts = houseFacts && typeof houseFacts === "object" ? houseFacts : {};
		this.deviceVisible = typeof facts.deviceVisible === "function" ? facts.deviceVisible : null;
		this.cameraVisible = typeof facts.cameraVisible === "function" ? facts.cameraVisible : null;
		this.now = now;
	}

	/**
	 * One rule of record: an owner-scoped projection, read fresh from the
	 * engine (the same document every surface serves).
	 */
	async readRule({ did, houseId, jobId }) {
		const projection = await this.#houseRule({ did, houseId, jobId });
		return { rule: projection };
	}

	/**
	 * The house's rules of record: the selected house filter (the rule
	 * list scopes to it — nothing else renders).
	 */
	async listRules({ did, houseId }) {
		await this.#requireMember({ did, houseId });
		const projections = await this.engine.listJobs(did);
		return { rules: projections.filter((projection) => projection.houseId === houseId) };
	}

	/**
	 * The creation write of record: the owner-gated rule builder pairing a
	 * trigger (schedule or event) with an action through the engine's
	 * primitives.
	 */
	async createRule({ did, houseId, body = {} }) {
		await this.#requireMember({ did, houseId });
		const kind = body.kind === "event" ? "event" : body.kind === "scheduled" ? "scheduled" : null;
		if (!kind) {
			fail("E_JOB_BODY", "A rule pairs a trigger with an action: a scheduled rule carries its schedule, an event rule carries its trigger.");
		}
		const trigger = body.trigger && typeof body.trigger === "object" ? body.trigger : null;
		if (kind === "event" && trigger?.type === "device-state") {
			await this.#requireDeviceOfHouse({ did, houseId, deviceId: trigger.device });
		}
		if (kind === "event" && trigger?.type === "recognition") {
			for (const cameraRef of Array.isArray(trigger.cameraRefs) ? trigger.cameraRefs : []) {
				await this.#requireCameraOfHouse({ did, houseId, cameraRef });
			}
		}
		const action = body.action && typeof body.action === "object"
			? { ...body.action }
			: typeof body.action === "string" ? { type: body.action } : null;
		if (action?.type === "device-control") {
			const payload = action.payload && typeof action.payload === "object" ? action.payload : {};
			if (cleanText(payload.homeId) !== houseId) {
				fail("E_JOB_BODY", "A device-control rule controls a device in the rule's own selected house — the control names the same house the rule lives in.");
			}
			await this.#requireDeviceOfHouse({ did, houseId, deviceId: payload.deviceId });
		}
		const created = await this.engine.createJob({
			ownerId: did,
			networkId: null,
			houseId,
			title: cleanText(body.title) || null,
			instructions: cleanText(body.instructions) || null,
			kind,
			action,
			// The structured schedule of record rides the body (the editor
			// serializes its controls into the spec classes); a free-text
			// schedule string refuses at the engine (nothing is re-parsed).
			schedule: body.schedule ?? null,
			timezone: cleanText(body.timezone) || null,
			trigger,
			delivery: body.delivery ?? null,
			conversationId: null,
			via: "automations-surface",
		});
		return { rule: jobProjection(created.job) };
	}

	/**
	 * The management write of record: title, instructions, schedule,
	 * timezone, delivery, and the pause/resume switch (the engine's own
	 * update law — a trigger edit is a new rule: delete and rebuild, never
	 * a silent half-edit).
	 */
	async updateRule({ did, houseId, jobId, body = {} }) {
		await this.#houseRule({ did, houseId, jobId });
		const updated = await this.engine.updateJob({
			actorDid: did,
			jobId,
			title: cleanText(body.title) || null,
			instructions: cleanText(body.instructions) || null,
			schedule: body.schedule ?? null,
			timezone: cleanText(body.timezone) || null,
			delivery: body.delivery ?? null,
			active: typeof body.active === "boolean" ? body.active : null,
		});
		return { rule: jobProjection(updated.job) };
	}

	/** The delete of record: an owner-scoped rule of this house, audited, gone. */
	async removeRule({ did, houseId, jobId }) {
		await this.#houseRule({ did, houseId, jobId });
		return this.engine.removeJob({ actorDid: did, jobId });
	}

	/** The run history of record for one rule of this house (failures first-class). */
	async listRuleRuns({ did, houseId, jobId, limit = 50, offset = 0, day = null }) {
		await this.#houseRule({ did, houseId, jobId });
		return this.engine.listRuns({ actorDid: did, jobId, limit, offset, day });
	}

	/**
	 * The house-scoped read of record: membership first, then the rule's
	 * own house — a cross-house reference resolves NOTHING.
	 */
	async #houseRule({ did, houseId, jobId }) {
		await this.#requireMember({ did, houseId });
		const read = await this.engine.getJob({ actorDid: did, jobId });
		const projection = jobProjection(read.job);
		if (projection.houseId !== houseId) {
			fail("E_RULE_NOT_FOUND", "That rule isn't part of this house's automations.");
		}
		return projection;
	}

	/** The owner gate of record: membership resolves live per open and mutation. */
	async #requireMember({ did, houseId }) {
		const resolvedHouseId = cleanText(houseId);
		if (!resolvedHouseId) {
			fail("E_VALIDATION", "Choose the house whose automations you are opening — the surface is house-scoped.");
		}
		if (!this.authorizeHouse) {
			fail("E_STORE_NOT_CONFIGURED", "The house membership surface is not wired on this hub — Automations resolves nothing.");
		}
		const authorized = await this.authorizeHouse({ did, houseId: resolvedHouseId });
		if (!authorized?.access || authorized.access.accessClass !== "owner-membership") {
			fail("E_NOT_PERMITTED", AUTOMATIONS_MEMBERS_ONLY_COPY);
		}
		return authorized;
	}

	/** The device vertical's contract-level validation (PORCH-I-008). */
	async #requireDeviceOfHouse({ did, houseId, deviceId }) {
		if (!this.deviceVisible) return;
		const device = await this.deviceVisible({ did, houseId, deviceId: cleanText(deviceId) });
		if (!device) {
			fail("E_VALIDATION", "That device isn't one of this house's devices yet — devices show up here once they register to the home.");
		}
	}

	/** The camera association's contract-level validation (PORCH-I-010's join table). */
	async #requireCameraOfHouse({ did, houseId, cameraRef }) {
		if (!this.cameraVisible) return;
		const camera = await this.cameraVisible({ did, houseId, cameraRef: cleanText(cameraRef) });
		if (!camera) {
			fail("E_VALIDATION", "That camera isn't one of this house's cameras yet — cameras show up here once they register to the home.");
		}
	}
}

export default AutomationsService;
