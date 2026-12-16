import { delegate } from "./transport.js";

/**
 * The Automations surface's controller of record (PORCH-203): transport
 * translation between HTTP and the domain — the AutomationsService owns
 * every rule (owner gate, house scoping, the ONE engine underneath).
 * Each method carries the device-bound identity verifier injected at
 * assembly; an anonymous call refuses plainly (E_MUST_SIGN_IN).
 */
export class AutomationsController {
	/** @param {{service: object, verifySession: (token: string|null) => Promise<{did: string}|null>}} deps */
	constructor({ service, verifySession }) {
		this.service = service;
		this.verifySession = verifySession;
	}

	bearer(req) {
		const header = req.headers?.authorization ?? "";
		return header.startsWith("Bearer ") ? header.slice(7) : null;
	}

	async #memberDid(req) {
		const session = await this.verifySession(this.bearer(req));
		if (!session?.did) {
			const error = new Error("Sign in first.");
			error.code = "E_MUST_SIGN_IN";
			throw error;
		}
		return session.did;
	}

	#requireService() {
		if (!this.service) {
			const error = new Error("The Automations surface is not wired on this hub.");
			error.code = "E_STORE_NOT_CONFIGURED";
			throw error;
		}
	}

	/** GET /automations?houseId=… — the selected house's rules of record. */
	list = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireService();
			const read = await this.service.listRules({ did, houseId: String(req.query?.houseId ?? "") });
			return { rules: read.rules, serverNow: this.service.engine.now() };
		});
	};

	/** POST /automations — the owner's creation write (the rule builder). */
	create = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireService();
			const body = req.body && typeof req.body === "object" ? req.body : {};
			const created = await this.service.createRule({ did, houseId: String(body.houseId ?? ""), body });
			return created;
		});
	};

	/** GET /automations/:ruleId?houseId=… — one house-scoped rule. */
	read = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireService();
			return this.service.readRule({ did, houseId: String(req.query?.houseId ?? ""), jobId: req.params?.ruleId });
		});
	};

	/** PUT /automations/:ruleId?houseId=… — title/instructions/schedule/delivery + pause/resume. */
	update = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireService();
			const body = req.body && typeof req.body === "object" ? req.body : {};
			return this.service.updateRule({ did, houseId: String(body.houseId ?? req.query?.houseId ?? ""), jobId: req.params?.ruleId, body });
		});
	};

	/** DELETE /automations/:ruleId?houseId=… — the delete of record: audited, gone for good. */
	remove = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireService();
			return this.service.removeRule({ did, houseId: String(req.query?.houseId ?? ""), jobId: req.params?.ruleId });
		});
	};

	/** GET /automations/:ruleId/runs?houseId=… — the one run history (failures first-class). */
	listRuns = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireService();
			return this.service.listRuleRuns({
				did,
				houseId: String(req.query?.houseId ?? ""),
				jobId: req.params?.ruleId,
				limit: req.query?.limit ?? 50,
				offset: req.query?.offset ?? 0,
				day: req.query?.day ?? null,
			});
		});
	};
}

export default AutomationsController;
