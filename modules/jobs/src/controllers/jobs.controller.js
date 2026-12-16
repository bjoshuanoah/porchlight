import { delegate } from "./transport.js";
import { jobProjection } from "../services/projection.js";

/**
 * The jobs module's controllers: transport-specific translation between
 * HTTP and the domain — the engine owns every business rule. Each method
 * carries the device-bound identity verifier (the agent REST surface's
 * seam, injected at assembly); a member reads and manages ONLY their own
 * jobs (the ownership law: members create and manage their own agent jobs
 * from their agent's Jobs drawer).
 */
export class JobsController {
	/** @param {{engine: object, verifySession: (token: string|null) => Promise<{did: string}|null>}} deps */
	constructor({ engine, verifySession }) {
		this.engine = engine;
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

	#requireEngine() {
		if (!this.engine) {
			const error = new Error("The jobs engine is not wired on this hub.");
			error.code = "E_STORE_NOT_CONFIGURED";
			throw error;
		}
	}

	/** GET /jobs — the member's jobs of record (the drawer's list). */
	list = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireEngine();
			const projections = await this.engine.listJobs(did);
			return { jobs: projections, serverNow: this.engine.now() };
		});
	};

	/** POST /jobs — the member's creation write (the drawer's new-job affordance). */
	create = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireEngine();
			const body = body2object(req.body) ?? {};
			const created = await this.engine.createJob({
				ownerId: did,
				networkId: null,
				houseId: typeof body.houseId === "string" ? body.houseId : null,
				title: typeof body.title === "string" ? body.title : null,
				instructions: typeof body.instructions === "string" ? body.instructions : null,
				kind: typeof body.kind === "string" ? body.kind : "scheduled",
				action: typeof body.action === "string" ? { type: body.action } : body.action ?? null,
				// The structured schedule of record rides the body (the editor
				// serializes its controls into the spec classes); a free-text
				// schedule string refuses at the engine (nothing is re-parsed).
				schedule: body.schedule ?? null,
				timezone: typeof body.timezone === "string" ? body.timezone : null,
				trigger: body.trigger ?? null,
				delivery: body.delivery ?? null,
				conversationId: null,
				via: "jobs-surface",
			});
			return { job: jobProjection(created.job) };
		});
	};

	/** GET /jobs/:jobId — one owner-scoped job with its details. */
	read = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireEngine();
			const read = await this.engine.getJob({ actorDid: did, jobId: req.params?.jobId });
			return { job: jobProjection(read.job) };
		});
	};

	/** PUT /jobs/:jobId — the management write: title/instructions/schedule/delivery + pause/resume. */
	update = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireEngine();
			const body = body2object(req.body) ?? {};
			const updated = await this.engine.updateJob({
				actorDid: did,
				jobId: req.params?.jobId,
				title: typeof body.title === "string" ? body.title : null,
				instructions: typeof body.instructions === "string" ? body.instructions : null,
				schedule: body.schedule ?? null,
				timezone: typeof body.timezone === "string" ? body.timezone : null,
				delivery: body.delivery ?? null,
				active: typeof body.active === "boolean" ? body.active : null,
			});
			return { job: jobProjection(updated.job) };
		});
	};

	/** DELETE /jobs/:jobId — the delete of record: audited, gone for good. */
	remove = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireEngine();
			await this.engine.removeJob({ actorDid: did, jobId: req.params?.jobId });
			return { deleted: true };
		});
	};

	/** POST /jobs/schedule-preview — the editor's pre-save preview: the
	 * draft spec resolves through the engine's own scheduler resolution (the
	 * readback + the next run in the job's zone — one source, never a
	 * client-side reimplementation); a refused draft carries the refusal
	 * naming its field to the editor. */
	previewSchedule = async (req, res) => {
		return delegate(res, async () => {
			// The member's scope of record holds the route (an unauthenticated
			// draft resolves nothing), but a preview reads no job.
			await this.#memberDid(req);
			this.#requireEngine();
			const body = body2object(req.body) ?? {};
			return { schedule: this.engine.previewSchedule({ schedule: body.schedule ?? null, timezone: typeof body.timezone === "string" ? body.timezone : null }) };
		});
	};

	/** GET /jobs/:jobId/runs — the one run history (failures first-class; ?day= renders the day view). */
	listRuns = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#memberDid(req);
			this.#requireEngine();
			return this.engine.listRuns({
				actorDid: did,
				jobId: req.params?.jobId,
				limit: req.query?.limit ?? 50,
				offset: req.query?.offset ?? 0,
				day: typeof req.query?.day === "string" ? req.query.day : null,
			});
		});
	};
}

function body2object(value) {
	return value && typeof value === "object" ? value : null;
}
