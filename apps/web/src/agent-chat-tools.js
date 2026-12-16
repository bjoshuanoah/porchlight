// agent-chat-tools.js — PORCH-220 (pair 14): the tool activity rows'
// family-language source, read into the pane. The phrase of record for
// every tool is the descriptor's presentation field (the runtime package's
// contract bank, packages/agent-runtime/src/tool-contracts.js — one phrase
// beside each parameter schema); this module only READS that bank: it
// invents no copy, never a per-render guess. A tool without a banked
// phrase (the hub-side descriptor families — home, social — whose phrase
// the V1 pane cannot ride without a wire extension) renders the bounded
// family fallback; the raw tool identifier renders nowhere.
//
// Pure module discipline (agent-web.js): no socket, no DOM, no React
// import — node --test loads it without a loader.
import { TOOL_CONTRACT_TOOLS } from "@porchlight/agent-runtime/tool-contracts";

/** The bounded family fallback: the unmapped tool's copy of record —
 * bounded, family-worded, never the raw identifier. */
export const TOOL_PHRASE_FALLBACK = "Used a tool";

/** The pane's phrase table, projected straight off the descriptor bank of
 * record (the jobs family's exemplars verbatim: "Reviewed your jobs list",
 * "Scheduled a job", "Marked the job done"). */
export const TOOL_PHRASES = Object.freeze(
	Object.fromEntries(
		Object.entries(TOOL_CONTRACT_TOOLS)
			.map(([name, descriptor]) => [name, descriptor?.phrase])
			.filter(([, phrase]) => typeof phrase === "string" && phrase.length > 0),
	),
);

/**
 * The row's family phrase for one tool id: the descriptor's presentation
 * phrase, or the bounded family fallback.
 * @param {string | null | undefined} tool
 * @returns {string}
 */
export function toolPhrase(tool) {
	const phrase = typeof tool === "string" ? TOOL_PHRASES[tool] : undefined;
	return typeof phrase === "string" ? phrase : TOOL_PHRASE_FALLBACK;
}

/** The row copy of record: the family phrase plus its honest outcome —
 * `${phrase} — executed` / `${phrase} — failed` (a failed call never
 * renders as a success, and the raw tool identifier renders nowhere). */
export function toolRowCopy(tool, failed) {
	return `${toolPhrase(tool)} — ${failed ? "failed" : "executed"}`;
}
