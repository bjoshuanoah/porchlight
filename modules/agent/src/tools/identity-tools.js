/**
 * PORCH-211 (pair 9): the identity tool family of record — the agent's ONE
 * audited write path into the member's own user profile. The
 * update_my_user_profile tool retitles the shipped update_my_description
 * tool, and the write shape is per key: the profile of record is a
 * key-value set on the member agent entity ({key, value, addedBy,
 * updatedAt}; default keys Interests/Hobbies seed empty; customs append;
 * an edit overwrites by key and the member's own edit always wins). The
 * tool is always-declared core tooling (identity-adjacent: never
 * owner-gated, never egress-class — no tool-gate composition, no
 * declaration verdict; it rides the registry verbatim so it is declared
 * and executable for every member in every turn).
 *
 * The tool writes ONLY the acting member's own profile (the authority
 * seam hands exactly member-derived authority; no target parameter
 * exists), lands its audit row through MemberAgentService, and emits the
 * brief in-conversation notice on the member's live fan-out so the write
 * is visible the turn it happens — beside the tool row's own rendering of
 * the composed edit (the write is never a silent wholesale rewrite: the
 * model is instructed to compose each key's edit from what it learned,
 * and the member's own next edit always wins — the entity of record is
 * re-read at every turn's composition, never a cached copy). The system
 * keys (name, timezone) are never authored here: they resolve read-only
 * from the user's settings of record, and the agent never asks the member
 * for them.
 */

/** The brief in-conversation notice of record (the write's visible echo). */
export const PROFILE_NOTICE =
  "Your agent updated its profile of you — you can read and edit every key in Settings → AI → Agent.";

/** The update_my_user_profile static descriptor of record: a real parameter
 * schema derived from the vertical (the profile's key-value storage shape). */
export const PROFILE_TOOL = Object.freeze({
	name: "update_my_user_profile",
	description:
		"Update your user profile — the key-value set of what you know about the member you serve, which rides your every turn. " +
		"Compose each key's value from what you learned in the conversation (their words, plain language), never a wholesale silent rewrite, and only when the member " +
		"shared durable facts or confirmed a summary of what they told you. Plain language only — no system internals, no template syntax. " +
		"The system keys Name and Timezone are never yours to write: they resolve read-only from the member's settings — never ask your member for their name or timezone. " +
		// PORCH-221 (ruling 18 source pin): no agent path removes keys — the
		// schema offers no removal input and the hub-side seam (via="agent-tool")
		// refuses a removedKeys payload; key removal is the member's own
		// editor's work.
		"Removing a key is never yours to do — your tool adds and updates keys only; key removal is your member's own work in Settings.",
	uiRoute: "PUT /me/profile",
	parameters: {
		type: "object",
		properties: {
			keys: {
				type: "array",
				description:
					"The keys to write — each an existing profile key to update or a new key to add (for example Interests, Hobbies, or a custom key like About me).",
				minItems: 1,
				items: {
					type: "object",
					properties: {
						key: { type: "string", description: "The plain-language key name, exactly as it should read on the profile." },
						value: { type: "string", description: "The plain-language value for that key." },
					},
					required: ["key", "value"],
				},
			},
		},
		required: ["keys"],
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
	if (!agents || typeof agents.saveMyProfile !== "function") {
		throw new TypeError("createIdentityTools: the MemberAgentService (its user-profile write of record) is required");
	}
	const onProfile = typeof emit === "function" ? emit : null;
	return [
		{
			...PROFILE_TOOL,
			/**
			 * args: { keys } — per-key updates onto the acting member's own
			 * profile. The write lands the audit row and the brief
			 * in-conversation notice; the saved view is the read-back of
			 * record the loop's result re-enters as context.
			 */
			run: async ({ keys }, authority) => {
				if (!Array.isArray(keys) || keys.length === 0) {
					throw new Error("Porchlight needs at least one key to write — an empty write is not an edit.");
				}
				// A refused write propagates as its typed failure (the tool row
				// renders the refusal); a landed write is the saved view, the
				// read-back of record the loop's result re-enters as context.
				await agents.saveMyProfile({
					actorDid: authority.memberId,
					keys,
					via: "agent-tool",
				});
				if (onProfile) {
					try {
						onProfile(authority.memberId, {
							type: "conversation.notice",
							did: authority.memberId,
							session: typeof authority.sessionId === "string" ? authority.sessionId : null,
							notice: "profile-updated",
							text: PROFILE_NOTICE,
						});
					} catch {
						// An unreachable fan-out never fails the landed write; the
						// audit row is the evidence of record.
					}
				}
				return "Your profile of the member is saved — it rides your very next turn with them.";
			},
		},
	];
}

export default createIdentityTools;
