// agent-chat-tools.js — PORCH-220 (pair 14) as amended PORCH-228 (pair 14,
// Dec 16, 2026 second rendering round): the tool activity rows'
// family-language source, read into the pane. The phrase of record for
// registry-contract tools is the descriptor's presentation field (the
// runtime package's contract bank, packages/agent-runtime/src/tool-contracts.js
// — one phrase beside each parameter schema); this module only READS that
// bank: it invents no copy beyond the ruled pane-side transport. The
// hub-side descriptor families — social, identity/personality, backbone,
// projects, home, and the runtime's memory tools — resolve through the
// ruled member-side presentation bank of record (TS 14: "a member-side
// presentation bank keyed on the registry's tool identities"), one entry
// per registered identity, written family-worded at build and never a
// per-render guess.
//
// PORCH-228 row-naming ruling: the generic placeholder retires — no row
// composes a generic "Used a tool" label in any state. An identity outside
// both banks (a data defect — registry execution refuses unknown names)
// still renders a bounded family derivation naming what was used, never
// the raw identifier and never a generic placeholder [Assumed, confirm at
// build: the bounded derivation for unbanked identities].
//
// Pure module discipline (agent-web.js): no socket, no DOM, no React
// import — node --test loads it without a loader.
import { TOOL_CONTRACT_TOOLS } from "@porchlight/agent-runtime/tool-contracts";

/** The member-side presentation bank of record (the ruled pane transport,
 * keyed on the registry's tool identities — hub-side families whose phrase
 * does not ride the runtime contract bank, plus the runtime's own memory
 * tools). Family wording, past-tense exemplar grammar; the jobs family's
 * exemplars stay verbatim in the contract bank below. */
export const PANE_TOOL_PHRASES = Object.freeze({
	// social family (modules/agent/src/tools/social-tools.js)
	social_read_feed: "Read your feed",
	social_read_groups: "Reviewed your groups",
	social_read_group: "Read one of your groups",
	social_draft_post: "Drafted a post for you",
	// identity/personality family (identity-tools.js, personality-tools.js)
	update_my_personality: "Updated your agent's personality",
	update_my_user_profile: "Updated your profile",
	// backbone family (backbone-tools.js)
	todo_create: "Added a todo",
	todo_update: "Updated a todo",
	goal_propose: "Proposed a goal",
	goal_achieve: "Marked the goal achieved",
	goal_abandon: "Set the goal aside",
	// projects family (projects-tools.js, PORCH-222)
	project_create: "Created a project",
	project_move_conversation: "Filed a conversation into a project",
	// skills family (skills-tools.js, PORCH-229) — manage_skills lands its
	// family row; skill_load never renders a row at the hub fan-out (skills
	// are loaded, never executed)
	manage_skills: "Updated your skill library",
	// home family (home-tools.js, the pair-14 e2e exemplar family)
	home_list_homes: "Reviewed your homes",
	home_list_devices: "Reviewed your devices",
	home_status: "Checked a device's status",
	home_device_command: "Ran a device command",
	home_run_scene: "Ran one of your scenes",
	home_review_events: "Reviewed your home events",
	// the runtime's memory tools (agent-runtime/src/memory-tools.js)
	get_topic_messages: "Reread a topic's conversation",
	search_session_messages: "Searched your conversations",
	get_session_messages: "Reread a conversation's messages",
	// PORCH-315: the cross-conversation recall search
	search_conversations: "Searched all your conversations",
	// PORCH-330: the approval gate's affordance family — the plain-language
	// copy rides the entry itself (the proposal's own rendered line); the
	// row's family phrase names the call family only.
	propose_admin_action: "Proposed a change for your approval",
	apply_admin_action: "Applied an approved change",
	manage_topic_memory: "Updated what your agent remembers",
	notes: "Jotted a note",
	important_info: "Saved something important",
	// PORCH-275: the loop's quiet-close control — never executes (a sole
	// close stores no row and renders nothing); beside real calls its
	// plain refusal names the consideration, never the raw identifier.
	close_quietly: "Considered a silent close",
});

/** The pane's phrase table, projected off the descriptor bank of record
 * (the jobs family's exemplars verbatim: "Reviewed your jobs list",
 * "Scheduled a job", "Marked the job done") joined with the pane-side
 * presentation bank; the descriptor's field wins where both speak. */
export const TOOL_PHRASES = Object.freeze({
	...PANE_TOOL_PHRASES,
	...Object.fromEntries(
		Object.entries(TOOL_CONTRACT_TOOLS)
			.map(([name, descriptor]) => [name, descriptor?.phrase])
			.filter(([, phrase]) => typeof phrase === "string" && phrase.length > 0),
	),
});

/**
 * The bounded family derivation for an identity outside both banks: the
 * row still names what was used, in family wording, with the identifier's
 * raw form (underscores, dots, casing) never rendered.
 * @param {string} tool
 * @returns {string}
 */
function derivedPhrase(tool) {
	const words = tool.replace(/[^a-zA-Z0-9]+/g, " ").trim().toLowerCase();
	return words ? `Used your agent's ${words}` : "Used your agent's tool";
}

/**
 * The row's family phrase for one tool id: the presentation phrase where
 * it resolves (descriptor bank or pane bank), otherwise the bounded
 * family derivation — never the raw identifier, never a generic
 * placeholder.
 * @param {string | null | undefined} tool
 * @returns {string}
 */
export function toolPhrase(tool) {
	if (typeof tool !== "string" || tool.length === 0) return derivedPhrase("tool");
	const phrase = TOOL_PHRASES[tool];
	return typeof phrase === "string" ? phrase : derivedPhrase(tool);
}

/** The row copy of record: the family phrase plus its honest outcome —
 * `${phrase} — executed` / `${phrase} — failed` (a failed call never
 * renders as a success, and the raw tool identifier renders nowhere). */
export function toolRowCopy(tool, failed) {
	return `${toolPhrase(tool)} — ${failed ? "failed" : "executed"}`;
}
