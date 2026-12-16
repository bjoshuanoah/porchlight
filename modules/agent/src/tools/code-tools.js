/**
 * The code family's hub implementations (PORCH-229, pair 8, the code-home
 * split): the runtime package declares the contract (CODE_TOOL_CONTRACT —
 * run_code, install_libraries with their real parameter schemas); the
 * agent module implements behind it over the CodeFamilyService — the pair-2
 * jail, the ceilings, the environment sweep, the in-interpreter
 * confinement, pip's
 * sanctioned egress legs, and the audit rows all live in the service; the
 * tools carry no schema, no gate, and no permission logic of their own.
 * The owner gate (`code`) composes at registration (createGatedTool) —
 * gates decide existence; the delegation law underneath decides reach.
 *
 * @param {{ code: import("../services/code-family.service.js").CodeFamilyService }} deps
 * @returns {Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createCodeTools({ code }) {
	if (!code || typeof code.run !== "function" || typeof code.installLibraries !== "function") {
		throw new TypeError("createCodeTools: the code family service (code.run / code.installLibraries) is required — the tools implement nothing of their own");
	}

	return [
		{
			name: "run_code",
			run: async (args, authority) => {
				const memberId = authority?.memberId;
				const input = args && typeof args === "object" ? args : {};
				return await code.run(memberId, {
					script: typeof input.script === "string" ? input.script : "",
					args: Array.isArray(input.args) ? input.args : [],
					sessionId: typeof authority?.sessionId === "string" ? authority.sessionId : null,
					project: typeof input.project === "string" && input.project.trim().length > 0 ? input.project : null,
				});
			},
		},
		{
			name: "install_libraries",
			run: async (args, authority) => {
				const memberId = authority?.memberId;
				const input = args && typeof args === "object" ? args : {};
				return await code.installLibraries(memberId, {
					packages: Array.isArray(input.packages) ? input.packages : [],
					sessionId: typeof authority?.sessionId === "string" ? authority.sessionId : null,
				});
			},
		},
	];
}
