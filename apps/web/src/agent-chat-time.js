// PORCH-182: the member agent chat's message timestamps and conversation
// row stamps — the driftless reference's formatting discipline, plain and
// family-facing. Same local day reads "Today · h:mm A" (12-hour); any
// earlier day reads with its full date ("Mon, Aug 31, 2026 · h:mm A") —
// explicitly never "Yesterday", so no date is ever misread across days.
// Invalid or missing stamps render nothing.

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function atStamp(value) {
  if (!value) return null;
  const at = value instanceof Date ? value : new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

function clockOf(at) {
  let hours = at.getHours();
  const minutes = String(at.getMinutes()).padStart(2, "0");
  const meridiem = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return `${hours}:${minutes} ${meridiem}`;
}

function startOfLocalDay(at) {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate());
}

/** The start of the member's current local day, as an epoch — the shared
 * "today" bucket the whole message list is evaluated against. */
export function todayStart() {
  return startOfLocalDay(new Date()).getTime();
}

/**
 * A message timestamp: "Today · h:mm A" for the member's same local day,
 * otherwise the full date ("Mon, Aug 31, 2026 · 8:04 AM"); null for
 * invalid or missing stamps (the line renders nothing).
 * @param {string|Date|null|undefined} value
 * @param {number|null} [dayStart] epoch of the member's local midnight
 */
export function formatMessageTimestamp(value, dayStart = null) {
  const at = atStamp(value);
  if (!at) return null;
  const bucket = typeof dayStart === "number" && Number.isFinite(dayStart) && dayStart > 0 ? dayStart : todayStart();
  const clock = clockOf(at);
  if (startOfLocalDay(at).getTime() === bucket) return `Today · ${clock}`;
  const weekday = WEEKDAYS[at.getDay()];
  const month = MONTHS[at.getMonth()];
  return `${weekday}, ${month} ${at.getDate()}, ${at.getFullYear()} · ${clock}`;
}

/** The conversation list row's stamp: "MMM D" for the member's local
 * reading; an empty string when no stamp is carried (the row renders
 * nothing). */
export function formatRowStamp(value) {
  const at = atStamp(value);
  if (!at) return "";
  return `${MONTHS[at.getMonth()]} ${at.getDate()}`;
}

/** A bounded single-line preview of a row's text (the conversation list's
 * last-message line): whitespace flattened, hard-capped at a word
 * boundary with an ellipsis when it must fold. */
export function messagePreview(text, cap = 120) {
  if (typeof text !== "string") return "";
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= cap) return flat;
  const cut = flat.slice(0, cap);
  const boundary = cut.lastIndexOf(" ");
  return `${(boundary > cap * 0.6 ? cut.slice(0, boundary) : cut).trimEnd()}…`;
}
