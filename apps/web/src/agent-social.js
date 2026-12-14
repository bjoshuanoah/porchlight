// agent-social.js — the social connector half of the member agent chat's
// pure modules (PORCH-193): the same pure-module discipline the workspace
// delivery and the web activity rows ride — no socket, no DOM, no React
// import; node --test loads it without a loader. The JSX surfaces render
// these projections anywhere they are fed.
//
// The share-card handoff of record: a role: "tool" memory entry whose tool
// is social_draft_post renders as a HANDOFF ROW — the drafted text and its
// group target ride the entry's args (the call's argument payload of
// record, the same payload-of-record pattern the delivered file row uses).
// The row's affordance opens the member's compose surface pre-populated
// (the compose sheet's own state levers — never a second composer, never
// an agent post path), and the member's finger does the posting.

/** The one tool whose tool entries render as draft handoff rows (the pane's
 * generic tool row stays for every other tool). */
export const SOCIAL_DRAFT_TOOL = "social_draft_post";

/**
 * The handoff fact of a role: "tool" memory entry with
 * `tool === "social_draft_post"`: the drafted text and the optional group
 * target ride the entry's args. Every other tool — or a handoff entry
 * without draftable text — returns null and stays the pane's generic tool
 * row.
 * @returns {{ text: string, groupId: string | null, targetLabel?: string | null } | null}
 */
export function draftHandoff(entry) {
  if (entry?.role !== "tool" || entry?.tool !== SOCIAL_DRAFT_TOOL) return null;
  if (entry?.ok === false) return null;
  let result = entry.result ?? null;
  if (result == null) {
    // The settled entry's stored shape: the JSON text line the loop
    // appended ({ ok, result }).
    if (typeof entry.text === "string") {
      try { result = JSON.parse(entry.text); } catch { result = null; }
    }
  }
  if (result && typeof result === "object" && typeof result.ok === "boolean") result = result.result ?? null;
  if (!result || typeof result !== "object") return null;
  const args = entry.args ?? null;
  // The drafted text's payload of record is the call's argument (the loop
  // re-enters it exactly as it was called); the handoff result mirrors it.
  const text = pickText(result.text, args);
  if (typeof text !== "string" || text.trim().length === 0) return null;
  const groupId = typeof result.groupId === "string" && result.groupId.length > 0 ? result.groupId : null;
  return { text, groupId };
}

function pickText(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) return candidate;
  }
  return null;
}

/**
 * One draft handoff row's clamped preview: the drafted text, first lines
 * only — the full text rides the compose surface (the single source of
 * record), never a second editor here.
 */
export function draftHandoffPreview(text, maxLines = 2, maxChars = 220) {
  if (typeof text !== "string" || text.trim().length === 0) return null;
  const lines = text.split("\n").slice(0, maxLines).join("\n");
  return lines.length > maxChars ? `${lines.slice(0, maxChars)}…` : lines;
}
