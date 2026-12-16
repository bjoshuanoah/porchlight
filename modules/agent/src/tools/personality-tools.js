/**
 * PORCH-210 (pair 8): the personality profile tool family of record — the
 * agent's ONE audited write path into its OWN personality profile (the
 * key-value set on the member agent entity of record). The
 * update_my_personality tool is always-declared core tooling
 * (identity-adjacent: never owner-gated, never egress-class — no tool-gate
 * composition, no declaration verdict; it rides the registry verbatim so it
 * is declared and executable for every member in every turn), exactly as
 * the guided personality definition flow's confirmation path and the TS 8
 * audited profile tool family require.
 *
 * The tool writes ONLY the acting agent's own profile — the authority seam
 * hands exactly member-derived authority (no target parameter exists) —
 * through the MemberPersonalityService's ONE save seam: per-key merge
 * (later write wins; the member's own later edit standing), agent additions
 * to Non-negotiables landing as audited, visible additions (never a silent
 * overwrite), and the confirmed KVP set serialized into a new versioned
 * instance that applies live from the member's next turn. Each write lands
 * its audit row (with agent attribution) and emits the brief in-conversation
 * notice on the member's live fan-out — beside the tool row's own rendering
 * of the composed edit, the write is never silent.
 */

/** The brief in-conversation notice of record (the write's visible echo). */
export const PERSONALITY_NOTICE =
  "Your agent updated its own personality profile — you can read and edit every key in Settings → AI → Agent.";

/** The update_my_personality static descriptor of record: a real parameter
 * schema derived from the profile storage shape ({key, value} pairs). */
export const PERSONALITY_TOOL = Object.freeze({
	name: "update_my_personality",
	description:
		"Update your own personality profile — the key-value set of how you talk and behave, which rides your every turn and " +
		"which your member reads and tunes per key in Settings. Compose each update from the conversation (what your member told " +
		"you or confirmed about how you should be — plain language), never a wholesale silent rewrite, and only when they shared " +
		"durable preferences or confirmed a summary. Plain language only — no template syntax, no system internals. " +
		"Your member's own edits always win on the same key; every write is audited and shown in conversation. " +
		"For Non-negotiables, add entries — never replace what stands. " +
		// PORCH-221 (ruling 18 source pin): no agent path removes keys — the
		// schema offers no removal input and the hub-side seam (via="agent-tool")
		// refuses a removedKeys payload; key removal is the member's own
		// editor's work.
		"Removing a key is never yours to do — your tool adds and updates keys only; key removal is your member's own work in Settings.",
	uiRoute: "PUT /me/personality",
	parameters: {
		type: "object",
		properties: {
			keys: {
				type: "array",
				description:
					"The keys to write — each an existing profile key to update or a new key to add (for example Vibe, Tone, Detail level, Initiative, Humor level, Non-negotiables, Values, or a custom key).",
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
 * Build the personality profile tool. `personality` may be the assembled
 * MemberPersonalityService or a lazy getter (the assembly wires the tool
 * before the conversation machinery exists); `emit` is the live fan-out.
 *
 * @param {{
 *   personality: import("../services/personality.service.js").MemberPersonalityService | (() => import("../services/personality.service.js").MemberPersonalityService | null),
 *   emit?: ((memberId: string, event: object) => void) | null,
 * }} deps
 */
export function createPersonalityTools({ personality, emit = null } = {}) {
	if (!personality || (typeof personality !== "object" && typeof personality !== "function")) {
		throw new TypeError("createPersonalityTools: the MemberPersonalityService (its one profile write seam) is required");
	}
	const resolve = typeof personality === "function" ? personality : () => personality;
	const onWrite = typeof emit === "function" ? emit : null;
	return [
		{
			...PERSONALITY_TOOL,
			/**
			 * args: { keys } — per-key updates onto the acting agent's own
			 * profile. The write lands the audit row (with agent attribution)
			 * and the brief in-conversation notice; the saved profile view is
			 * the read-back of record the loop's result re-enters as context.
			 */
			run: async ({ keys }, authority) => {
				const service = resolve();
				if (!service) {
					throw new Error("The personality write seam is not wired on this hub yet — nothing was stored.");
				}
				if (!Array.isArray(keys) || keys.length === 0) {
					throw new Error("Porchlight needs at least one key to write — an empty write is not an edit.");
				}
				await service.save(authority.memberId, { keys, via: "agent-tool" });
				if (onWrite) {
					try {
						onWrite(authority.memberId, {
							type: "conversation.notice",
							did: authority.memberId,
							session: typeof authority.sessionId === "string" ? authority.sessionId : null,
							notice: "personality-updated",
							text: PERSONALITY_NOTICE,
						});
					} catch {
						// An unreachable fan-out never fails the landed write; the
						// audit row is the evidence of record.
					}
				}
				return "Your personality profile is saved — it rides your very next turn, and your member can tune every key in Settings.";
			},
		},
	];
}

export default createPersonalityTools;
