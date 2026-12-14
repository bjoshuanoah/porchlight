// tools.js — the tool-execution seam (PORCH-147 ac-4).
//
// Registry-registered tools; the registry passes exactly member-derived
// authority to the tool — a frozen { memberId, scopes } the hub resolves
// per call through the runtime's injected authority resolver (PORCH-149's
// delegation enforcement). The library never fabricates, widens, or
// re-slices authority: a missing or shape-invalid authority refuses fail
// closed before the tool runs.

/**
 * Validate member-derived authority. Returns a frozen copy.
 *
 * re-slices authority: a missing or shape-invalid authority refuses fail
 * closed before the tool runs. PORCH-190: an OPTIONAL `sessionId` — the
 * acting turn's conversation — may ride the authority as context, never
 * as reach (the scopes stay exactly the member's); a workspace tool's
 * provenance audit carries it, and a resolver that fabricates a
 * mismatched member still refuses.
 *
 * @param {{ memberId: string, scopes: string[], sessionId?: string }} [authority]
 * @returns {{ memberId: string, scopes: string[], sessionId?: string }}
 */
export function assertMemberAuthority(authority) {
	if (
		!authority ||
		typeof authority.memberId !== "string" ||
		authority.memberId.length === 0 ||
		!Array.isArray(authority.scopes) ||
		authority.scopes.some((s) => typeof s !== "string")
	) {
		throw new TypeError(
			"member-derived authority required: { memberId: string, scopes: string[] } — the tool-execution seam never runs a tool without it",
		);
	}
	if (authority.sessionId !== undefined && (typeof authority.sessionId !== "string" || authority.sessionId.length === 0)) {
		throw new Error("authority.sessionId must be a non-empty string (the acting turn's conversation) or be absent");
	}
	return Object.freeze({
		memberId: authority.memberId,
		scopes: Object.freeze([...authority.scopes]),
		...(authority.sessionId !== undefined ? { sessionId: authority.sessionId } : {}),
	});
}

export class ToolRegistry {
	#tools = new Map();

	/**
	 * Register one tool (duplicate names refuse — the registry never
	 * silently replaces a registered authority surface).
	 *
	 * PORCH-181: `parameters` is the tool's real parameter schema of record
	 * (every advertised tool declares one; the wire projects it verbatim
	 * and refuses inert descriptors), and `allowed(context)` is the
	 * declaration-time verdict of record — when the acting member's
	 * context fails it, the tool leaves the declared set entirely and is
	 * never advertised (the execution-time refusal stays the backstop for
	 * races and revocations, never the front door).
	 * @param {import("./types.js").AgentTool} tool
	 */
	register(tool) {
		if (!tool || typeof tool.name !== "string" || !tool.name || typeof tool.run !== "function") {
			throw new TypeError("ToolRegistry.register: tool must carry a name and a run(args, authority) function");
		}
		if (tool.parameters !== undefined && tool.parameters !== null && typeof tool.parameters !== "object") {
			throw new TypeError("ToolRegistry.register: a declared parameter schema must be an object");
		}
		if (tool.allowed !== undefined && tool.allowed !== null && typeof tool.allowed !== "function") {
			throw new TypeError("ToolRegistry.register: allowed must be a (context) => boolean | Promise<boolean> declaration verdict");
		}
		if (this.#tools.has(tool.name)) {
			throw new Error(`ToolRegistry.register: tool ${tool.name} is already registered`);
		}
		this.#tools.set(tool.name, tool);
		return this;
	}

	/** @returns {boolean} */
	has(name) {
		return this.#tools.has(name);
	}

	/**
	 * The declared tool surface for the acting member's context (PORCH-181
	 * allowed-only declaration at the seam): the descriptors the inference
	 * seam receives, filtered to the tools whose live `allowed` verdict
	 * passes the context (a tool without a verdict stays declared). Verdicts
	 * may resolve async — the call returns a promise always. A verdict
	 * failure is a defect, not a refusal: it throws loudly, never filters
	 * silently.
	 * @returns {Promise<Array<{ name: string, description?: string, parameters?: object }>>} descriptors for the inference seam
	 */
	async list(context = null) {
		const tools = [...this.#tools.values()].sort((a, b) => a.name.localeCompare(b.name));
		const declared = [];
		for (const tool of tools) {
			if (typeof tool.allowed === "function" && context && !(await tool.allowed(context))) {
				// Beyond the acting member's resolved scopes — the tool is
				// never declared, never advertised, never seen by the model.
				continue;
			}
			declared.push({
				name: tool.name,
				...(tool.description ? { description: tool.description } : {}),
				...(tool.parameters && typeof tool.parameters === "object" ? { parameters: tool.parameters } : {}),
			});
		}
		return declared;
	}

	/**
	 * Execute one tool under member-derived authority.
	 * @returns {Promise<unknown>} the tool's own result
	 */
	async execute(name, args = {}, authority) {
		if (typeof name !== "string" || !name) {
			throw new TypeError("ToolRegistry.execute: tool name required");
		}
		const tool = this.#tools.get(name);
		if (!tool) {
			throw new Error(`ToolRegistry.execute: no tool registered under ${JSON.stringify(name)}`);
		}
		const sealed = assertMemberAuthority(authority);
		return tool.run(args ?? {}, sealed);
	}
}
