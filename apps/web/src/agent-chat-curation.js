// PORCH-182: the curation icon system's contract data — the ruled
// color-to-state map of record, verbatim (Brian, Dec 13, 2026, grounded in
// the shipped driftless icon system of MC-923/MC-925). These values are
// contract data, never styling the file consumes by its own judgment:
// the tri-state brain icon renders exactly this map, and the values are
// pinned in CI (agent-chat-curation pinned to the ruled set, so the
// contract cannot widen silently).
export const CURATION_NOT_REMEMBERED = { color: "#9e9e9e", tooltip: "Keep in agent's memory" };
export const CURATION_REMEMBERED = { color: "#06b6d4", tooltip: "Keep in agent's memory" };
export const CURATION_RETIRED = { color: "#ef4444", tooltip: "Deprecated — click to reset" };

export const CURATION_TOOLTIP_NOT_REMEMBERED = CURATION_NOT_REMEMBERED.tooltip;
export const CURATION_TOOLTIP_REMEMBERED = CURATION_REMEMBERED.tooltip;
export const CURATION_TOOLTIP_RETIRED = CURATION_RETIRED.tooltip;
