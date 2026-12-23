import { createJobsApiRouter } from "./routes.js";
import { createAutomationsApiRouter } from "./automations.routes.js";
import { JobsController } from "./controllers/jobs.controller.js";
import { AutomationsController } from "./controllers/automations.controller.js";
import { JobEngineService, JOBS_GATE_KEY } from "./services/jobs-engine.service.js";
import { JobsAuditService } from "./services/audit.service.js";
import { JobDeliveryService } from "./services/delivery.service.js";
import { AutomationsService } from "./services/automations.service.js";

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
 *   deliverTurn?: (({ did, job, run, instruction }: object) => Promise<object>) | null,
 *     PORCH-204: the recipient agent's delivery turn seam (the agent
 *     module's trigger-envelope machinery keyed to the recipient's own
 *     agent). The delivery resolution resolves per recipient — a hub that
 *     never wires it routes every recipient through the plain
 *     notification law, honestly.
 *   notify?: (({ networkId, targetDids, excerpt }: object) => Promise<object>) | null,
 *     PORCH-204: the plain-notification seam (the social module's push
 *     send pipeline — master switch, per-event toggle, live membership,
 *     resolved per member at send time).
 *   post?: (({ job, run, destination, text }: object) => Promise<object>) | null,
 *     PORCH-204: the automation-attributed channel post write (the social
 *     module's post pipeline with the automation attribution).
 *   resolveNetworkId?: (() => Promise<string | null>) | null,
 *     PORCH-204: the origin network of record resolver for the
 *     notification/post delivery (the social plane's network row).
 *   authorizeHouse?: (({ did, houseId }) => Promise<{ access?: { accessClass?: string|null }, role?: string|null }> | null) | null,
 *     PORCH-203: the house membership resolution behind the Automations
 *     surface (the home module's authorizeMember, wired by the hub — the
 *     module never imports home). Absent → the surface refuses every open
 *     and mutation honestly rather than opening ungated.
 *   houseFacts?: {
 *     deviceVisible?: (({ did, houseId, deviceId }) => Promise<object|null>) | null,
 *       PORCH-203: the house's device-visibility resolution (the home
 *       module's device actor seam, wired by the hub) behind the
 *       contract-level validation of device-state triggers and
 *       device-control actions. Unwired → the engine's own shape
 *       validation only.
 *     cameraVisible?: (({ did, houseId, cameraRef }) => Promise<object|null>) | null,
 *       PORCH-203: the house's camera-visibility resolution (the home
 *       module's camera actor seam, wired by the hub) behind the
 *       contract-level validation of recognition triggers. Unwired →
 *       the engine's own shape validation only.
 *   } | null,
 * }} options
 * @returns {{ engine: JobEngineService, audit: JobsAuditService, automations: AutomationsService, controllers, api, automationsApi }}
 */
export function assembleJobsModule(store, options = {}) {
	const collection = (name) => store.collection(name);
	const now = options.now ?? (() => new Date().toISOString());
	const audit = new JobsAuditService(collection("job_audit"), now);
	const delivery = new JobDeliveryService({
		deliverTurn: options.deliverTurn ?? null,
		notify: options.notify ?? null,
		post: options.post ?? null,
		resolveNetworkId: options.resolveNetworkId ?? null,
		audit,
		now,
	});
	const engine = new JobEngineService({
		jobs: collection("jobs"),
		runs: collection("job_runs"),
		audit,
		gates: options.gates ?? { enabled: async () => true },
		fire: options.fire ?? null,
		emit: options.emit ?? null,
		delivery,
		networkId: options.networkId ?? null,
		// PORCH-306 (pair 5): the Lux enablement seam of record — the ONE
		// composed availability predicate (owner global → per-member →
		// self), resolved live per member on every member-facing write and
		// every fire (a disabled owner's run skips with its recorded run
		// row, never a failure verdict). The hub wires it as a closure that
		// dereferences the agent module's service at call time (the agent
		// module assembles after this engine — a holder ref, the
		// gates-thunk posture), unwired → open.
		availability: options.availability ?? null,
		now,
	});
	const controllers = { jobs: new JobsController({ engine, verifySession: options.verifySession }) };
	// PORCH-203: the Automations surface of record — the owner-gated,
	// house-scoped rule builder over the SAME engine (rules ARE the
	// engine's job documents; the house law and the home vertical's
	// contract-level validation ride the injected seams).
	const automations = new AutomationsService({
		engine,
		authorizeHouse: options.authorizeHouse ?? null,
		houseFacts: options.houseFacts ?? null,
		now,
	});
	controllers.automations = new AutomationsController({ service: automations, verifySession: options.verifySession });
	return { engine, audit, automations, controllers, api: createJobsApiRouter(controllers), automationsApi: createAutomationsApiRouter(controllers) };
}

export { JOBS_GATE_KEY };
