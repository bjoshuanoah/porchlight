import { ToolRegistry, toolContractImplementation } from "@porchlight/agent-runtime";
import { fail } from "../services/errors.js";
import { HOME_TOOLS, createHomeTools } from "./home-tools.js";
import { createWorkspaceTools } from "./workspace-tools.js";
import { createGatedTool } from "./gates.js";

/**
 * The delegation-law enforcement layer of the agent tool registry
 * (PORCH-149). The registry rides the agent runtime library's
 * tool-execution seam — composition seam 2 exactly: the runtime resolves
 * member-derived authority per call through `authorityFor` (this service),
 * and every tool execution passes exactly the frozen
 * `{ memberId, scopes }` the seam hands the tool. Nothing hub-specific is
 * re-implemented here — no loop, no memory, no inference.
 *
 * Enforcement resolves the acting member's identity, then their permission
 * surface of record, then executes the home-module service the UI route
 * resolves to (the injected home tool surface's callables — no hidden API).
 * The permission verdicts live at the home module's authorization
 * resolution (authorizeMember's one code path, re-resolved LIVE on every
 * call), so revocation, expiry, and parent distributions deny the very
 * next agent tool call exactly as they deny the member's own UI action.
 *
 * A call beyond the member's scopes refuses fail closed BEFORE the
 * underlying service runs: the refusal is plain language and lands an
 * agent-audit row carrying the agent attribution (via: "agent-tool", the
 * tool, the member it acted for).
 */
export class ToolDelegationService {
	#surface;
	#audit;
	#registry;
	#gates;

	/**
	 * @param {{
	 *   surface: import("./home-tools.js").HomeToolSurface,
	 *   audit: import("../services/audit.service.js").AgentAuditService,
	 *   registry?: import("@porchlight/agent-runtime").ToolRegistry,
	 *   gates?: import("../services/tool-gates.service.js").ToolGateService | null,
	 *     PORCH-189: the owner tool gates of record — a registered tool
	 *     carrying a `gateKey` composes them (gates decide existence, the
	 *     delegation law underneath decides reach). Absent → no gated
	 *     family is registered and no gate check runs.
	 *   web?: Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }> | null,
	 *     PORCH-191: the web-access family's contract implementations
	 *     (search, fetch, reader) — registered through registerGatedTool
	 *     beside the workspace family (gates decide existence; the managed
	 *     egress path carries the path law inside the tools).
	 *   artifacts?: Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }> | null,
	 *     PORCH-192: the composed-artifacts family's contract
	 *     implementations (pdf_render, image_generate) — registered through
	 *     registerGatedTool beside the workspace and web families; every
	 *     artifact lands through the workspace storage seam.
	 *   social?: Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }> | null,
	 *     PORCH-193: the social connector family's implementations
	 *     (read-within-view + draft-and-handoff, createSocialTools output).
	 *     Hub-side only — they ride the injected social module's service
	 *     verticals and never enter the runtime package; the `social`
	 *     owner gate composes at registration.
	 *   jobs?: Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }> | null,
	 *     PORCH-194: the scheduled-jobs family's contract implementation
	 *     (job_schedule over the hub scheduler) — registered through
	 *     registerGatedTool beside the workspace, web, artifacts, and
	 *     social families; the `jobs` owner gate composes at registration.
	 *   workspace?: import("./workspace.service.js").WorkspaceService | null,
	 *     PORCH-190: the workspace storage seam of record — the family's
	 *     contract implementations compose over it (jail, quota, audit
	 *     provenance live in the seam; no tool carries a sandbox).
	 *   projects?: (() => import("./projects.service.js").MemberProjectsService | null) | null,
	 *     PORCH-212: the member projects service getter behind the
	 *     workspace family's filing seam (workspace_write /
	 *     workspace_deliver with a project argument). Absent → a filing
	 *     project argument refuses plainly.
	 * }} opts
	 */
	constructor({ surface, audit, registry = null, gates = null, workspace = null, projects = null, web = null, artifacts = null, social = null, jobs = null, code = null } = {}) {
		if (!surface || typeof surface !== "object") {
			throw new TypeError("ToolDelegationService: the home tool surface is required (the MCP-for-the-home seams ride the home module's services)");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("ToolDelegationService: the agent audit service is required (refusals are audited, never silent)");
		}
		const missing = SURFACE_METHODS.filter((method) => typeof surface[method] !== "function");
		if (missing.length > 0) {
			throw new TypeError(`ToolDelegationService: the home tool surface is missing ${missing.join(", ")} — the tool seams resolve to the home module's actor services and refuse to build without them`);
		}
		this.#surface = surface;
		this.#audit = audit;
		this.#gates = gates;
		this.#registry = registry ?? new ToolRegistry();
		for (const tool of createHomeTools({ surface })) {
			this.#registry.register({
				name: tool.name,
				description: tool.description,
				// PORCH-181 ac-6: the real parameter schema of record rides the
				// registration — the wire projects it verbatim and refuses an
				// inert descriptor.
				parameters: tool.parameters,
				run: (args, authority) => this.#runTool(tool, args, authority),
				// PORCH-181 ac-5, allowed-only declaration at the seam: the
				// acting member's live home-access verdicts gate the list —
				// a tool the member reaches nothing with is never declared,
				// never advertised. Per-call refusal stays the backstop for
				// races and revocations.
				allowed: async (context) => {
					const blocks = await this.#allowedHomes(context?.memberId);
					return CONTROL_TOOLS.has(tool.name) ? blocks.some(canControl) : blocks.length > 0;
				},
			});
		}
		// PORCH-190: the workspace family — the runtime contract's tools
		// implemented over the workspace storage seam (the jail, the quota,
		// the audit provenance live in the seam; the tools carry no sandbox
		// of their own). Every member's own workspace resolves from the
		// acting member's authority, so declaration needs no resource
		// verdict — only the owner gate composes.
		if (workspace) {
			if (typeof workspace.write !== "function") {
				throw new TypeError("ToolDelegationService: workspace must be the workspace storage seam of record (WorkspaceService)");
			}
			// PORCH-212: the projects getter rides the filing seam (the
			// workspace_write / workspace_deliver `project` argument).
			for (const impl of createWorkspaceTools({ workspace, projects })) {
				this.registerGatedTool(impl);
			}
		}
		// PORCH-191: the web family rides the same gated registration — each
		// tool's contract gateKey (search / fetch / reader) names its owner
		// gate; the path law lives in the egress seams the tools ride.
		if (web) {
			if (!Array.isArray(web) || web.length === 0 || web.some((impl) => !impl || typeof impl.name !== "string" || typeof impl.run !== "function")) {
				throw new TypeError("ToolDelegationService: web must be the web family's contract implementations (createWebTools output)");
			}
			for (const impl of web) {
				this.registerGatedTool(impl);
			}
		}
		// PORCH-192: the artifacts family rides the same gated registration —
		// pdf_render and image_generate under their contract gateKeys; every
		// artifact lands through the workspace storage seam the tools carry.
		if (artifacts) {
			if (!Array.isArray(artifacts) || artifacts.length === 0 || artifacts.some((impl) => !impl || typeof impl.name !== "string" || typeof impl.run !== "function")) {
				throw new TypeError("ToolDelegationService: artifacts must be the artifacts family's contract implementations (createArtifactsTools output)");
			}
			for (const impl of artifacts) {
				this.registerGatedTool(impl);
			}
		}
		// PORCH-193: the social connector family — hub-side registry tools
		// under the `social` owner gate. NOT contract implementations (the
		// social connectors are deliberately absent from the runtime
		// package's contracts): they register through the same gate
		// composition seam, each tool carrying its own gateKey and its own
		// declaration verdict (a member with no social membership is never
		// declared the connectors).
		if (social) {
			if (!Array.isArray(social) || social.length === 0 || social.some((impl) => !impl || typeof impl.name !== "string" || typeof impl.run !== "function")) {
				throw new TypeError("ToolDelegationService: social must be the social connector family's implementations (createSocialTools output)");
			}
			for (const impl of social) {
				this.#registry.register(createGatedTool({ tool: impl, gates: this.#gateEnabledSeam(), audit: this.#audit, family: impl.gateKey ?? "social" }));
			}
		}
		// PORCH-194: the scheduled-jobs family rides the same gated
		// registration — job_schedule under its contract gateKey (`jobs`).
		if (jobs) {
			if (!Array.isArray(jobs) || jobs.length === 0 || jobs.some((impl) => !impl || typeof impl.name !== "string" || typeof impl.run !== "function")) {
				throw new TypeError("ToolDelegationService: jobs must be the scheduled-jobs family's contract implementations (createJobsTools output)");
			}
			for (const impl of jobs) {
				this.registerGatedTool(impl);
			}
		}
		// PORCH-229 (pair 8): the code family rides the same gated
		// registration — run_code and install_libraries under their contract
		// gateKey (`code`); the jail, ceilings, env sweep, and egress law
		// live in the hub implementation the service carries.
		if (code) {
			if (!Array.isArray(code) || code.length === 0 || code.some((impl) => !impl || typeof impl.name !== "string" || typeof impl.run !== "function")) {
				throw new TypeError("ToolDelegationService: code must be the code family's contract implementations (createCodeTools output)");
			}
			for (const impl of code) {
				this.registerGatedTool(impl);
			}
		}
	}

	/**
	 * The home access blocks one member's declaration verdict resolves from.
	 * @returns {Promise<Array<{ homeId: string, accessClass: string, scopes?: object[] | null }>>}
	 */
	async #allowedHomes(memberId) {
		if (typeof memberId !== "string" || memberId.length === 0) {
			throw new TypeError("allowed: the acting member's id is required — tools declare against a member, never against nobody");
		}
		return this.#surface.homes({ did: memberId });
	}

	/**
	 * PORCH-189: register one generic-family tool under its owner gate. The
	 * registration projects the runtime contract's descriptor
	 * (toolContractImplementation — one schema of record) and composes the
	 * owner gate (gates decide existence; the gate check below is the
	 * execution backstop; the delegation law underneath decides reach).
	 * @param {{ name: string, run: (args: object, authority: object) => Promise<unknown> }} impl
	 * @returns {Promise<unknown>} the registry's registration result
	 */
	registerGatedTool(impl) {
		const descriptor = toolContractImplementation(impl);
		return this.#registry.register(
			createGatedTool({ tool: descriptor, gates: this.#gateEnabledSeam(), audit: this.#audit, family: descriptor.gateKey }),
		);
	}

	/** @returns {{ enabled: (toolKey: string) => Promise<boolean> }} */
	#gateEnabledSeam() {
		if (!this.#gates || typeof this.#gates.enabled !== "function") {
			throw new Error("ToolDelegationService: a gated family registers only where the owner tool gates of record are wired");
		}
		return this.#gates;
	}

	/** @type {import("@porchlight/agent-runtime").ToolRegistry} */
	get registry() {
		return this.#registry;
	}

	/**
	 * Composition seam 2 (member-derived authority injections): resolve the
	 * acting member's permission surface of record live via the home module's
	 * authorization resolution — membership access blocks plus every live
	 * grant (individual or family-distributed). The scope strings carry
	 * `home:<homeId>:<accessClass>`; resource-level verdicts stay at the home
	 * services (never re-sliced here, never cached).
	 */
	async authorityFor(memberId, sessionId = null) {
		if (typeof memberId !== "string" || memberId.length === 0) {
			throw new TypeError("authorityFor: memberId required — member-derived authority resolves from the acting member's identity");
		}
		const blocks = await this.#surface.homes({ did: memberId });
		if (!Array.isArray(blocks)) {
			throw new Error("the home authorization surface answered without an access list — refusing to derive authority from nothing");
		}
		return {
			memberId,
			scopes: blocks.map((block) => `home:${block.homeId}:${block.accessClass}`),
			// PORCH-190: the acting turn's conversation rides as context (the
			// workspace provenance's session attribution) — never as reach.
			...(sessionId != null ? { sessionId } : {}),
		};
	}

	/**
	 * One enforcement pass: scope check (fail closed, audited, the
	 * underlying home service never runs) then the tool's home call — the
	 * home service re-enforces the live verdicts (revocation, expiry,
	 * distributions) and refuses with its own plain-language failure, which
	 * this layer also audits with the agent attribution.
	 *
	 * @returns {Promise<unknown>} the tool's home service answer
	 */
	async #runTool(tool, args, authority) {
		if (!args || typeof args !== "object") {
			throw new Error("Porchlight needs the tool's arguments as named fields — the tool was called with none.");
		}
		// PORCH-189: the execution-time gate backstop — the owner gate decides
		// existence at declaration, and a direct call against a family whose
		// gate flipped mid-flight (or a gate-declaring tool called without
		// declaration) refuses here with plain language and an audited row.
		// Home tools carry no gateKey and never hit this seam.
		if (tool.gateKey && this.#gates && !(await this.#gates.enabled(tool.gateKey))) {
			const message = `That tool is switched off by the household's owner right now — the ${tool.gateKey} tool family is disabled, so I can't run it.`;
			await this.#auditRefusal({
				tool: tool.name,
				memberId: authority.memberId,
				homeId: null,
				detail: { reason: message, gate: tool.gateKey },
			});
			return fail("E_TOOL_REFUSED", message);
		}
		const homeScope = homeScopeOf(tool, args);
		if (homeScope != null && !authority.scopes.some((scope) => scope.startsWith(homeScope))) {
			const message = "The agent can't act in that home — no access for this member is on record there.";
			await this.#auditRefusal({
				tool: tool.name,
				memberId: authority.memberId,
				homeId: args.homeId,
				detail: { reason: message, scope: homeScope },
			});
			return fail("E_TOOL_REFUSED", message);
		}
		try {
			return await tool.run(args, authority);
		} catch (cause) {
			if (cause?.code === "E_NOT_PERMITTED") {
				// The home service denied the call under the member's live
				// verdicts (grant control coverage, camera authorization, the
				// visitor's envelope). Refused beyond the member's scopes — the
				// refusal is plain language (the cause's message) and audited
				// with the agent attribution; the underlying action never
				// executed. A device command's refusal additionally lands the
				// home module's denied command row, the SAME audit family the
				// UI command refusal carries.
				await this.#auditRefusal({
					tool: tool.name,
					memberId: authority.memberId,
					homeId: args.homeId ?? null,
					detail: { reason: cause.message, serviceDenial: cause.code },
				});
			}
			throw cause;
		}
	}

	async #auditRefusal({ tool, memberId, homeId, detail }) {
		await this.#audit.record({
			type: "tool-refusal",
			actorIdentityRef: memberId,
			detail: {
				via: "agent-tool",
				tool,
				homeId: homeId ?? null,
				...(detail ?? {}),
			},
			outcome: "refused",
		});
	}
}

/** The scope prefix the registry pre-checks a tool's target home against. */
function homeScopeOf(tool, args) {
	if (tool.homeScope === false) return null; // the home resolves inside the service (scene run)
	if (args.homeId != null && args.homeId !== "") return `home:${args.homeId}:`;
	return null;
}

/**
 * The tools whose call carries the control verb (commands and scene runs)
 * — declaration-time verdict class at the seam (PORCH-181 ac-5).
 */
const CONTROL_TOOLS = new Set(["home_device_command", "home_run_scene"]);

/**
 * Does one home access block reach the control verb — the home's owner
 * (full access) or any grant whose scopes carry a control verb (the same
 * resource-level slice the device/scene services enforce per call).
 */
function canControl(block) {
	if (block?.accessClass === "owner-membership") return true;
	return (block?.scopes ?? []).some((scope) => Array.isArray(scope?.verbs) && scope.verbs.includes("control"));
}

/** The home tool surface's callable bank of record (the home module's toolSurface). */
export const SURFACE_METHODS = Object.freeze([
	"homes", "status", "listDevices", "sendCommand", "runScene", "reviewEvents",
]);

export { HOME_TOOLS, createHomeTools };

