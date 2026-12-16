// PORCH-201 (the structured-schedule ruling, Brian, Dec 2026): the member's
// schedule copy resolved into the STRUCTURED recurrence spec of record —
// the ONE serialization both web surfaces (the jobs tab's interim free-text
// field and the Automations builder) share. Storage is always the spec the
// engine reads field by field ({tz, spec, nextRunAt}; classes once /
// interval / daily / weekly / monthly-ordinal) — never free text, never a
// cron string. This module owns the copy⇄spec seam only: the display
// readback is the engine's own scheduleReadback, and drawer pair 2's class
// controls replace the free-text field whose copy this resolves.
//
// Pure: no socket, no DOM, no React — node --test loads it without a loader.

/** The hub's weekday aliases of record (modules/jobs schedule.js): the
 * short forms and the full names, including tue/tues/weds/thur/thurs. */
export const DAY_INDEX = Object.freeze({
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
});
/** The weekday words for the typed copy ("weekly at 18:00 on sun"). */
const DAY_SHORT = Object.freeze(["sun", "mon", "tue", "wed", "thu", "fri", "sat"]);
const DAY_LONG = Object.freeze(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]);
const ORDINAL_WORDS = Object.freeze({ first: "first", second: "second", third: "third", fourth: "fourth", "4th": "fourth", fifth: "fifth", last: "last" });

/** The interval ceiling the typed copy accepts (the member-facing bound;
 * the engine reads any hours > 0). */
const INTERVAL_UNIT_CAP = 3650;

/**
 * The member's typed schedule copy resolved into the structured recurrence
 * spec of record — the class plus that class's fields, exactly what the
 * engine validates field by field. Weekly carries ONE weekday (the drawer's
 * ruled day-of-the-week field); the interval rides hours (minutes and days
 * convert). An unresolvable copy — a phrase outside the grammar, a missing
 * time, a missing day — resolves nothing (null), and the refusal copy the
 * surfaces render names the accepted forms. The one-time moment rides the
 * hub's existing YYYY-MM-DDTHH:mm wall-clock format; whether it lies in the
 * future is the hub's own authoritative check ("Pick a time in the
 * future") rendered at the field — no client-side time judgment.
 * @returns {object | null} the spec of record, or null
 */
export function scheduleSpecOfCopy(schedule) {
  const raw = String(schedule ?? "").trim().toLowerCase();
  if (!raw) return null;
  const interval = /^every\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)$/.exec(raw);
  if (interval) {
    const count = Number(interval[1]);
    if (!(count >= 1) || count > INTERVAL_UNIT_CAP) return null;
    const unit = interval[2];
    const hours =
      unit.startsWith("minute") || unit === "mins" ? count / 60
      : unit.startsWith("hour") || unit === "hrs" ? count
      : unit.startsWith("day") ? count * 24
      : count * 24 * 7;
    return { class: "interval", hours };
  }
  const daily = /^daily\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (daily) return { class: "daily", time: `${daily[1]}:${daily[2]}` };
  // The weekly class of record carries ONE day of the week — the drawer's
  // ruled field; a multi-day copy resolves nothing.
  const weekly = /^weekly\s+at\s+([01]\d|2[0-3]):([0-5]\d)\s+on\s+([a-z]+)$/.exec(raw);
  if (weekly) {
    const weekday = DAY_INDEX[weekly[3]];
    return weekday == null ? null : { class: "weekly", weekday, time: `${weekly[1]}:${weekly[2]}` };
  }
  const ordinalA = /^the\s+(first|second|third|fourth|4th|fifth|last)\s+([a-z]+)\s+of\s+each\s+month\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  const ordinalB = /^monthly\s+on\s+the\s+(first|second|third|fourth|4th|fifth|last)\s+([a-z]+)\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  const ordinal = ordinalA ?? ordinalB;
  if (ordinal) {
    const weekday = DAY_INDEX[ordinal[2]];
    if (weekday == null) return null;
    return { class: "monthly-ordinal", ordinal: ORDINAL_WORDS[ordinal[1]], weekday, time: `${ordinal[3]}:${ordinal[4]}` };
  }
  const once = /^(\d{4})-(\d{2})-(\d{2})t([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (once) return { class: "once", at: `${once[1]}-${once[2]}-${once[3]}T${once[4]}:${once[5]}` };
  return null;
}

/**
 * A stored spec rendered back into the typed copy the interim free-text
 * field carries (the editor's prefill — expanded rows open populated).
 * The ordinal renders its canonical copy ("the fourth Sunday of each
 * month at 23:00"); a spec the record cannot print reads back empty.
 * @returns {string} the typed copy, or "" for no renderable spec
 */
export function scheduleCopyOfSpec(spec) {
  if (!spec || typeof spec !== "object") return "";
  const time = typeof spec.time === "string" ? spec.time : "";
  if (spec.class === "once") {
    return typeof spec.at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(spec.at) ? spec.at : "";
  }
  if (spec.class === "interval") {
    const hours = Number(spec.hours);
    if (!(hours > 0)) return "";
    if (Number.isInteger(hours) && hours > 24 && hours % 24 === 0) return `every ${hours / 24} days`;
    if (Number.isInteger(hours)) return `every ${hours} hours`;
    if (Number.isInteger(hours * 60)) return `every ${hours * 60} minutes`;
    return "";
  }
  if (spec.class === "daily") return time ? `daily at ${time}` : "";
  if (spec.class === "weekly") {
    return time && Number.isInteger(spec.weekday) ? `weekly at ${time} on ${DAY_SHORT[spec.weekday]}` : "";
  }
  if (spec.class === "monthly-ordinal") {
    return time && Number.isInteger(spec.weekday) && typeof spec.ordinal === "string"
      ? `the ${spec.ordinal} ${DAY_LONG[spec.weekday] ?? ""} of each month at ${time}`
      : "";
  }
  return "";
}
