// Pure setup-wizard helpers (PORCH-020): name composition and the sanitized
// resumed-setup copy. The screens own every member-facing word — nothing here
// renders, and no raw server detail ever reaches the viewport. Porch-304:
// the two-path stage mapping lives in setup-model.js (one shared record,
// two front doors).

/** First and last names compose the family-facing display name. */
export function fullName(first = "", last = "") {
  return [String(first).trim(), String(last).trim()].filter(Boolean).join(" ");
}

/**
 * Required names (PORCH-024, Brian Oct 14, 2026): a join or identity form
 * submitted without a first or last name shows a clear error on the empty
 * field itself — the member is never left at a dead end.
 */
export function joinNameErrors(first = "", last = "") {
  return {
    first: String(first).trim() ? "" : "Add your first name — this is who your family sees.",
    last: String(last).trim() ? "" : "Add your last name — this is who your family sees.",
  };
}

/**
 * Resumed-setup banner copy. Old ledgers could embed a raw settings object
 * in a failure detail; the banner must name the state only — never a data
 * dump in the viewport.
 */
export function resumedDetail(detail) {
  const text = String(detail ?? "").trim();
  if (!text) return "";
  return /\{/.test(text)
    ? "Setup paused here earlier. Nothing was lost — continue below."
    : `Setup paused here earlier: ${text}. Continue below — nothing was lost.`;
}