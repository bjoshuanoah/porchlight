import { createJobsApiRouter } from "./routes.js";
import { JobsController } from "./controllers/jobs.controller.js";
import { JobEngineService, JOBS_GATE_KEY } from "./services/jobs-engine.service.js";
import { JobsAuditService } from "./services/audit.service.js";

/**
 * The jobs module's assembly seam of record (the identity/agent modules'
 * pattern): every service builds from the store's collections + injected
 * hub facts — no cross-module imports anywhere. The fire and live-event
 * seams arrive injected (the conversation's scheduled fire and the hub's
 * socket channel); the owner gates may be a thunk deferring to the agent
 * module's gate service, which builds later in the hub assembly.
 *
 * @param {import("@porchlight/shared").StoreLike} store
 * @param {{
 *   now?: () => string,
 *   verifySession: (token: string | null) => Promise<{ did: string } | null>, the device-bound identity verifier
 *   log?: ((line: string) => void) | null,
 *   networkId?: string | null,
 *   gates?: { enabled: (key: string) => Promise<boolean> } | (() => { enabled: (key: string) => Promise<boolean> }),
 *   fire?: ((job: object) => Promise<object>) | null,
 *   emit?: ((envelope: object) => void) | null,
 * }} options
 * @returns {{ engine: JobEngineService, audit: JobsAuditService, controllers, api }}
 */
export function assembleJobsModule(store, options = {}) {
	const collection = (name) => store.collection(name);
	const now = options.now ?? (() => new Date().toISOString());
	const audit = new JobsAuditService(collection("job_audit"), now);
	const engine = new JobEngineService({
		jobs: collection("jobs"),
		runs: collection("job_runs"),
		audit,
		gates: options.gates ?? { enabled: async () => true },
		fire: options.fire ?? null,
		emit: options.emit ?? null,
		networkId: options.networkId ?? null,
		now,
	});
	const controllers = { jobs: new JobsController({ engine, verifySession: options.verifySession }) };
	return { engine, audit, controllers, api: createJobsApiRouter(controllers) };
}

export { JOBS_GATE_KEY };
