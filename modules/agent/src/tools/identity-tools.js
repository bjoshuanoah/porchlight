/**
 * PORCH-199 (pair 9): the identity tool family of record — the agent's ONE
 * audited write path into the member's own description document. The
 * update_my_description tool is always-declared core tooling
 * (identity-adjacent: never owner-gated, never egress-class — no tool-gate
 * composition, no declaration verdict; it rides the registry verbatim so it
 * is declared and executable for every member in every turn).
 *
 * The tool writes ONLY the acting member's own description (the authority
 * seam hands exactly member-derived authority; no target parameter exists),
 * lands its audit row through MemberAgentService, and emits the brief
 * in-conversation notice on the member's live fan-out so the write is
 * visible the turn it happens — beside the tool row's own rendering of the
 * composed edit (the write is never a silent wholesale rewrite: the model
 * is instructed to compose the edit from what it learned, and the member's
 * own next edit always wins — the entity of record is re-read at every
 * turn's composition, never a cached copy).
 */

/** The brief in-conversation notice of record (the write's visible echo). */
export const DESCRIPTION_NOTICE =
  "Your agent saved what it learned about you in its description of you — you can read and edit it in Settings → AI → Agent.";

/** The update_my_description static descriptor of record: a real parameter
 * schema derived from the vertical (the entity's one document field). */
export const DESCRIPTION_TOOL = Object.freeze({
	name: "update_my_description",
	description:
		"Update your description of the member you serve — the ONE document of what you have learned about them, which rides your every turn. " +
		"Compose the updated document from what you learned in the conversation (their words, plain language), never a wholesale silent rewrite, and only when the member " +
		"shared durable facts or confirmed a summary of what they told you. Plain language only — no system internals, no template syntax.",
	uiRoute: "PUT /me/agent/description",
	parameters: {
		type: "object",
		properties: {
			description: {
				type: "string",
				description: "The full updated plain-language description of the member — the complete document as it should stand from their next turn.",
			},
		},
		required: ["description"],
	},
});

/**
 * Build the identity tool implementations. Each `run(args, authority)`
 * validates its arguments in plain language and calls exactly one
 * MemberAgentService seam with the acting member's identity; the write
 * lands the audit row (the service records it) and the brief in-conversation
 * notice rides the member's fan-out.
 *
 * @param {{
 *   agents: import("../services/agents.service.js").MemberAgentService,
 *   emit?: ((memberId: string, event: object) => void) | null,
 *     The live fan-out seam (the hub's channel registry). Absent → the
 *     notice still lands in the turn (the tool's answer names the write);
 *     the fan-out is an addition, never a gate.
 * }} deps
 * @returns {Array<{ name: string, description: string, uiRoute: string, parameters: object, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createIdentityTools({ agents, emit = null }) {
	if (!agents || typeof agents.saveMyDescription !== "function") {
		throw new TypeError("createIdentityTools: the MemberAgentService (its description write of record) is required");
	}
	const onDescription = typeof emit === "function" ? emit : null;
	return [
		{
			...DESCRIPTION_TOOL,
			/**
			 * args: { description } — the acting member's own description is
			 * the selector (the authority seam), so the schema carries no
			 * target parameter. The write lands the audit row and the brief
			 * in-conversation notice; the saved document is the read-back of
			 * record the loop's result re-enters as context.
			 */
			run: async ({ description }, authority) => {
				if (typeof description !== "string" || description.trim().length === 0) {
					throw new Error("Porchlight needs the updated description in plain words — an empty document is not an edit.");
				}
				// A refused write propagates as its typed failure (the tool row
				// renders the refusal); a landed write is the saved view, the
				// read-back of record the loop's result re-enters as context.
				await agents.saveMyDescription({
					actorDid: authority.memberId,
					description,
					via: "agent-tool",
				});
				if (onDescription) {
					try {
						onDescription(authority.memberId, {
							type: "conversation.notice",
							did: authority.memberId,
							session: typeof authority.sessionId === "string" ? authority.sessionId : null,
							notice: "description-updated",
							text: DESCRIPTION_NOTICE,
						});
					} catch {
						// An unreachable fan-out never fails the landed write; the
						// audit row is the evidence of record.
					}
				}
				return "Your description of the member is saved — it rides your very next turn with them.";
			},
		},
	];
}

export default createIdentityTools;
