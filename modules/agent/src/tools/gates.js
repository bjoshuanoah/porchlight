import { TOOL_GATE_FAMILIES } from "@porchlight/agent-runtime";
import { fail } from "../services/errors.js";

/**
 * The owner-gate composition at the tool-registry seam (PORCH-189,
 * PORCH-I-013 pair 1). Gates decide EXISTENCE at declaration time: a
 * disabled family's tool never enters the declared set (the registry never
 * advertises it). The execution-time gate check stays the backstop for
 * races and flips mid-declaration (the same shape the delegation law's
 * declaration/execution pair already carries): a direct call against a
 * disabled family refuses with plain language and lands an audited
 * tool-refusal row.
 *
 * This wrapper is the one seam every gated tool family registers through;
 * no tool family carries its own gate or permission logic — gates come
 * from the owner's ToolGate documents, scopes stay with the delegation
 * law underneath.
 *
 * @param {{
 *   tool: { name: string, description?: string, parameters?: object, gateKey?: string, allowed?: (context) => Promise<boolean> | boolean, run: (args, authority) => Promise<unknown> },
 *   gates: { enabled: (toolKey: string) => Promise<boolean> },
 *   audit: { record: (input: object) => Promise<unknown> },
 *   family?: string,
 * }} deps
 * @returns the registry-ready gated tool descriptor
 */
export function createGatedTool({ tool, gates, audit, family = null }) {
	if (!tool || typeof tool.name !== "string" || !tool.name || typeof tool.run !== "function") {
		throw new TypeError("createGatedTool: a named tool with run() is required");
	}
	const gateKey = tool.gateKey ?? family;
	if (!gateKey || !TOOL_GATE_FAMILIES.includes(gateKey)) {
		throw new TypeError(
			`createGatedTool: ${tool.name} must declare its family gate of record — one of ${TOOL_GATE_FAMILIES.join(", ")}`,
		);
	}
	if (!gates || typeof gates.enabled !== "function") {
		throw new TypeError("createGatedTool: the ToolGateService (or its enabled() seam) is required — gates decide a family's existence");
	}
	if (!audit || typeof audit.record !== "function") {
		throw new TypeError("createGatedTool: the agent audit service is required (gate refusals are audited, never silent)");
	}
	return {
		name: tool.name,
		description: tool.description,
		parameters: tool.parameters,
		// Gates decide existence: the family's live gate of record ANDs into
		// the tool's own declaration verdict — a flipped gate applies on the
		// next composition with no restart.
		allowed: async (context) => {
			if (!(await gates.enabled(gateKey))) return false;
			return tool.allowed ? !!(await tool.allowed(context)) : true;
		},
		run: async (args, authority) => {
			if (!(await gates.enabled(gateKey))) {
				const message = `That tool is switched off by the household's owner right now — the ${gateKey} tool family is disabled, so I can't run it.`;
				await audit.record({
					type: "tool-refusal",
					actorIdentityRef: authority?.memberId ?? null,
					detail: { via: "agent-tool", tool: tool.name, gate: gateKey, reason: message },
					outcome: "refused",
				});
				return fail("E_TOOL_REFUSED", message);
			}
			return tool.run(args, authority);
		},
	};
}
