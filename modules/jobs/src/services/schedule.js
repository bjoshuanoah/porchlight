import { fail } from "./errors.js";

/**
 * PORCH-201 (the structured-schedule ruling, Brian, Dec 2026): the
 * schedule engine of record — the ONE recurrence-computing seam, pure and
 * testable. The schedule of record is the STRUCTURED recurrence spec the
 * scheduler reads field by field, in the job's own `tz` ({tz, spec,
 * nextRunAt}). No free-text schedule is stored and nothing is re-parsed
 * at runtime: plain language is the member's interface (the agent tools'
 * structured parameter schema and the schedule editor's controls resolve
 * it), never the storage format, and the plain-language readback is
 * display-only, generated from the spec, never parsed back. Occurrences
 * compute in the job's own timezone (the timezone-per-job carried law).
 *
 * Spec classes of record (the grammar's fields — the job_schedule schema
 * and the editor's controls enumerate exactly these):
 *   { class: "once",            at }                     at: "YYYY-MM-DDTHH:mm" — the hub's existing one-time wall-clock format, in the job's zone
 *   { class: "once",            delayMs }                the relative timer (PORCH-217, "set a timer for 2 minutes"): fires delayMs milliseconds after the schedule write; exactly one of at / delayMs validates, the write materializes nextRunAt = write moment + delay, and recovery consumes the materialized moment (never re-anchored)
 *   { class: "interval",        hours }                  hours: a number > 0 (an integer from the editor's controls; fractional only through the legacy-cutover migration)
 *   { class: "daily",           time }                   time: "HH:mm"
 *   { class: "weekly",          weekday, time }          weekday: 0 (Sunday) … 6 (Saturday)
 *   { class: "monthly-ordinal", ordinal, weekday, time } ordinal: "first" … "fifth" | "last"
 */

/** The recurrence classes of record, in editor order. */
export const SPEC_CLASSES = Object.freeze(["once", "interval", "daily", "weekly", "monthly-ordinal"]);
/** The monthly ordinals of record (the words the editor and the tool schema enumerate). */
export const SPEC_ORDINALS = Object.freeze(["first", "second", "third", "fourth", "fifth", "last"]);

/**
 * The delay timer's upper bound of record (PORCH-217 resolved the
 * PRD's [Assumed] at build): 30 days — a timer that long is a scheduled
 * one-time job, and the absolute {class: "once", at} form stays the
 * moment-of-record face for anything beyond a timer's horizon.
 */
export const MAX_ONCE_DELAY_MS = 30 * 24 * 3_600_000;

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ONCE_AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * The minute offset (from UTC) one real instant carries in a timezone —
 * the wall clock it renders as. DST edges resolve by iteration.
 */
function tzOffsetMinutes(instant, timeZone) {
	const formatter = new Intl.DateTimeFormat("en-US", {
		timeZone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
		hour: "2-digit", minute: "2-digit", second: "2-digit",
	});
	const parts = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
	const asUTC = Date.UTC(
		Number(parts.year), Number(parts.month) - 1, Number(parts.day),
		Number(parts.hour) % 24, Number(parts.minute), Number(parts.second),
	);
	return (asUTC - instant.getTime()) / 60_000;
}

/**
 * The UTC instant whose wall clock in `timeZone` is the given local
 * fields. DST edges resolve by iteration: a spring-forward gap and a
 * rolled-over calendar date (Feb 30) return NaN; a fall-back
 * double-clock resolves to one of its two instants.
 */
function wallClockFields(year, month, day, hour, minute, timeZone) {
	const naive = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
	let resolved = naive - tzOffsetMinutes(new Date(naive), timeZone) * 60_000;
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const next = naive - tzOffsetMinutes(new Date(resolved), timeZone) * 60_000;
		if (next === resolved) break;
		resolved = next;
	}
	if (naive - tzOffsetMinutes(new Date(resolved), timeZone) * 60_000 !== resolved) return NaN;
	// The calendar round-trip: a wall clock the zone never carried (a
	// rolled-over date like Feb 30) is no occurrence, never an invention.
	const [y, m, d] = localYMD(resolved, timeZone);
	return y === year && m === month && d === day ? resolved : NaN;
}

/**
 * The UTC instant (millis, or NaN) of a spec's one-time wall clock
 * ("YYYY-MM-DDTHH:mm") in the given zone — the pure conversion the
 * scheduler, the migration cutover, and the surfaces share.
 */
export function wallClockToInstant(at, timeZone = "UTC") {
	if (typeof at !== "string") return NaN;
	const match = ONCE_AT_RE.exec(at);
	if (!match) return NaN;
	return wallClockFields(
		Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]),
		typeof timeZone === "string" && timeZone.trim() ? timeZone.trim() : "UTC",
	);
}

/**
 * The one-time wall clock of record ("YYYY-MM-DDTHH:mm") in the given
 * zone for a real instant (millis) — the pure conversion the legacy
 * cutover migration and the surfaces share. Non-finite input → null.
 */
export function instantToWallClock(ms, timeZone = "UTC") {
	if (!Number.isFinite(ms)) return null;
	const zone = typeof timeZone === "string" && timeZone.trim() ? timeZone.trim() : "UTC";
	const [year, month, day] = localYMD(ms, zone);
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", { timeZone: zone, hour12: false, hour: "2-digit", minute: "2-digit" })
			.formatToParts(new Date(ms)).map((part) => [part.type, part.value]),
	);
	const hour = String(Number(parts.hour) % 24).padStart(2, "0");
	const minute = String(Number(parts.minute)).padStart(2, "0");
	return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${hour}:${minute}`;
}

/** The weekday index of one instant in a timezone (0=Sunday), or -1. */
function weekdayIndexOf(timeZone, millis) {
	const label = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" })
		.formatToParts(new Date(millis)).find((part) => part.type === "weekday")?.value?.toLowerCase() ?? "";
	const short = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(label);
	return short >= 0 ? short : ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(label);
}

/** The local Y/M/D of one instant in a zone. */
function localYMD(millis, timeZone) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", {
			timeZone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
		}).formatToParts(new Date(millis)).map((part) => [part.type, part.value]),
	);
	return [Number(parts.year), Number(parts.month), Number(parts.day)];
}

/** The day-of-month the nth (or last) weekday of a month lands on. */
function ordinalWeekdayDay(year, month, weekday, ordinal) {
	if (ordinal === "last") {
		const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
		for (let day = lastDay; day >= lastDay - 6; day -= 1) {
			if (new Date(Date.UTC(year, month - 1, day)).getUTCDay() === weekday) return day;
		}
		return null;
	}
	let seen = 0;
	for (let day = 1; day <= 31; day += 1) {
		const date = new Date(Date.UTC(year, month - 1, day));
		if (date.getUTCMonth() !== month - 1) break;
		if (date.getUTCDay() === weekday) {
			seen += 1;
			if (seen === ordinal) return day;
		}
	}
	return null;
}

const WEEKDAY_FULL = Object.freeze(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);
const MONTH_NAMES = Object.freeze(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);

/** Plain 12-hour clock copy ("2:38 PM"). */
function clockCopy(hour, minute) {
	const meridiem = hour >= 12 ? "PM" : "AM";
	const hour12 = hour % 12 === 0 ? 12 : hour % 12;
	return `${hour12}:${String(minute).padStart(2, "0")} ${meridiem}`;
}

/**
 * The delay timer's duration copy of record ("~2 minutes", PORCH-217):
 * duration style, never a fabricated clock time — the timer's face is
 * its length, not the moment it resolves to.
 */
function durationCopy(delayMs) {
	const unit = (amount, word) => `${Math.round(amount)} ${Math.round(amount) === 1 ? word : `${word}s`}`;
	const seconds = delayMs / 1_000;
	if (seconds < 60) return `~${unit(seconds, "second")}`;
	const minutes = delayMs / 60_000;
	if (minutes < 60) return `~${unit(minutes, "minute")}`;
	const hours = delayMs / 3_600_000;
	if (hours < 48) return `~${unit(hours, "hour")}`;
	return `~${unit(delayMs / 86_400_000, "day")}`;
}

/** The "HH:mm" fields of one spec's time value, or null. */
function timeFields(time) {
	const match = typeof time === "string" ? TIME_RE.exec(time) : null;
	return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

/** The spec's monthly ordinal as its word of record, or null. */
function ordinalOfRecord(value) {
	if (typeof value === "string" && SPEC_ORDINALS.includes(value)) return value;
	if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5) {
		return SPEC_ORDINALS[value - 1];
	}
	return null;
}

/**
 * The structured spec of record's validation of record: every field is
 * read and checked one by one, the refusal names the missing field (the
 * editor's ruled copies — "Choose a day of the week", "Pick a time in
 * the future"), and a normalized spec (numbers as numbers, ordinals as
 * their words) returns. `after` (UTC millis, optional) refuses a
 * one-time moment at or before it. Nothing is invented: a missing field
 * is a refusal, never a default.
 * @param {unknown} spec
 * @param {{ timezone?: string | null, after?: number | null }} [options]
 * @returns {object} the normalized spec of record
 */
export function assertScheduleSpec(spec, { timezone = null, after = null } = {}) {
	if (!spec || typeof spec !== "object" || Array.isArray(spec) || typeof spec.class !== "string") {
		fail(
			"E_JOB_SCHEDULE_INVALID",
			'A scheduled job carries its schedule as the structured recurrence spec of record: a class (once, interval, daily, weekly, or monthly-ordinal) with that class\'s fields.',
			{ field: "schedule.class" },
		);
	}
	if (!SPEC_CLASSES.includes(spec.class)) {
		fail("E_JOB_SCHEDULE_INVALID", `The schedule class "${spec.class}" is not one of this engine's: ${SPEC_CLASSES.join(", ")}.`, { field: "schedule.class" });
	}
	if (spec.class === "once") {
		const momentOfRecord = typeof spec.at === "string" ? spec.at : undefined;
		const hasDelay = spec.delayMs != null;
		// Exactly one of at / delayMs validates (PORCH-217): both or
		// neither refuses the write with the fields named.
		if (momentOfRecord !== undefined && hasDelay) {
			fail("E_JOB_SCHEDULE_INVALID", "A one-time schedule carries exactly one of at or delayMs — both arrived, so nothing resolved.", { field: "schedule.delayMs" });
		}
		if (hasDelay) {
			const delayMs = spec.delayMs;
			if (typeof delayMs !== "number" || !Number.isInteger(delayMs) || delayMs <= 0) {
				fail("E_JOB_SCHEDULE_INVALID", "Give the timer a duration — delayMs as a positive whole number of milliseconds.", { field: "schedule.delayMs" });
			}
			if (delayMs > MAX_ONCE_DELAY_MS) {
				fail("E_JOB_SCHEDULE_INVALID", "The longest timer is 30 days — a longer delay schedules a one-time moment (at) instead.", { field: "schedule.delayMs" });
			}
			return { class: "once", delayMs };
		}
		if (momentOfRecord === undefined) {
			fail("E_JOB_SCHEDULE_INVALID", "Give a duration for the timer (delayMs) — or the one-time moment it delivers (at).", { field: "schedule.delayMs" });
		}
		if (!ONCE_AT_RE.test(momentOfRecord)) {
			fail("E_JOB_SCHEDULE_INVALID", "Pick a date and time — a one-time job carries YYYY-MM-DDTHH:mm in its own zone.", { field: "schedule.at" });
		}
		if (Number.isFinite(after)) {
			const instant = wallClockToInstant(momentOfRecord, timezone);
			if (Number.isFinite(instant) && instant <= after) {
				fail("E_JOB_SCHEDULE_INVALID", "Pick a time in the future.", { field: "schedule.at" });
			}
		}
		return { class: "once", at: momentOfRecord };
	}
	if (spec.class === "interval") {
		const hours = Number(spec.hours);
		if (!Number.isFinite(hours) || hours <= 0) {
			fail("E_JOB_SCHEDULE_INVALID", "Choose how many hours — an interval job carries hours > 0.", { field: "schedule.hours" });
		}
		return { class: "interval", hours };
	}
	if (spec.class === "daily") {
		if (!timeFields(spec.time)) {
			fail("E_JOB_SCHEDULE_INVALID", "Pick a time — a daily job carries HH:mm.", { field: "schedule.time" });
		}
		return { class: "daily", time: spec.time };
	}
	if (spec.class === "weekly") {
		if (!Number.isInteger(spec.weekday) || spec.weekday < 0 || spec.weekday > 6) {
			fail("E_JOB_SCHEDULE_INVALID", "Choose a day of the week.", { field: "schedule.weekday" });
		}
		if (!timeFields(spec.time)) {
			fail("E_JOB_SCHEDULE_INVALID", "Pick a time — a weekly job carries HH:mm.", { field: "schedule.time" });
		}
		return { class: "weekly", weekday: spec.weekday, time: spec.time };
	}
	const ordinal = ordinalOfRecord(spec.ordinal);
	if (!ordinal) {
		fail("E_JOB_SCHEDULE_INVALID", "Choose the ordinal — first, second, third, fourth, fifth, or last.", { field: "schedule.ordinal" });
	}
	if (!Number.isInteger(spec.weekday) || spec.weekday < 0 || spec.weekday > 6) {
		fail("E_JOB_SCHEDULE_INVALID", "Choose a day of the week.", { field: "schedule.weekday" });
	}
	if (!timeFields(spec.time)) {
		fail("E_JOB_SCHEDULE_INVALID", "Pick a time — a monthly job carries HH:mm.", { field: "schedule.time" });
	}
	return { class: "monthly-ordinal", ordinal, weekday: spec.weekday, time: spec.time };
}

/**
 * One absolute instant's moment copy in the job's zone ("Today at 2:38
 * PM"; "Dec 20 at ..." / "Jan 5, 2027 at ..." for the other days).
 */
function momentCopy(instant, tz, now) {
	const [year, month, day] = localYMD(instant, tz);
	const [thisYear, thisMonth, thisDay] = localYMD(now, tz);
	const when = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true })
		.format(new Date(instant));
	if (year === thisYear && month === thisMonth && day === thisDay) return `Today at ${when}`;
	return year === thisYear
		? `${MONTH_NAMES[month - 1]} ${day} at ${when}`
		: `${MONTH_NAMES[month - 1]} ${day}, ${year} at ${when}`;
}

/**
 * The plain-language readback of record, computed from the structured
 * spec (never a stored copy of the member's words). One string per
 * class; the ordinal rule's canonical readback is the hub's own phrasing
 * of record ("The fourth Sunday of each month at 23:00"); "Daily at
 * 3:00 PM" and "Today at 2:38 PM" ride the 12-hour clock.
 */
export function describeSchedule(spec, { timezone = null, now = Date.now(), nextRunAt = null } = {}) {
	if (!spec || typeof spec !== "object") return null;
	const tz = timezone ?? "UTC";
	if (spec.class === "once") {
		// The delay timer rides duration style (PORCH-217): "Fires in
		// ~2 minutes" — never a fabricated clock time (the write's
		// materialized nextRunAt is the absolute moment of record, the
		// spec's face stays the member's own duration). PORCH-261: that
		// face derives from the STORED materialized moment, never the
		// spec alone — a pending timer reads the time still to run
		// (recomputed live from the stored nextRunAt), a moment already
		// past reads itself (never a frozen future countdown), and a row
		// with no materialized moment left (consumed or skipped forward)
		// reads its spec plainly and statelessly.
		const delayMs = spec.delayMs;
		if (Number.isInteger(delayMs) && delayMs > 0) {
			const materialized = typeof nextRunAt === "string" && nextRunAt ? new Date(nextRunAt).getTime() : NaN;
			if (Number.isFinite(materialized)) {
				if (materialized > now) return `Fires in ${durationCopy(materialized - now)}`;
				return momentCopy(materialized, tz, now);
			}
			return `One-time timer ${durationCopy(delayMs)}`;
		}
		const instant = wallClockToInstant(spec.at, tz);
		if (!Number.isFinite(instant)) return null;
		return momentCopy(instant, tz, now);
	}
	if (spec.class === "interval") {
		const hours = Number(spec.hours);
		if (!Number.isFinite(hours) || hours <= 0) return null;
		if (Number.isInteger(hours) && hours > 24 && hours % 24 === 0) return `Every ${hours / 24} days`;
		if (Number.isInteger(hours)) return `Every ${hours} hours`;
		return `Every ${Math.round(hours * 60)} minutes`;
	}
	if (spec.class === "daily") {
		const { hour, minute } = timeFields(spec.time) ?? {};
		return hour == null ? null : `Daily at ${clockCopy(hour, minute)}`;
	}
	if (spec.class === "weekly") {
		const { hour, minute } = timeFields(spec.time) ?? {};
		return hour == null || !Number.isInteger(spec.weekday) ? null
			: `Weekly at ${clockCopy(hour, minute)} on ${WEEKDAY_FULL[spec.weekday]}`;
	}
	if (spec.class === "monthly-ordinal") {
		const { hour } = timeFields(spec.time) ?? {};
		const ordinalCopy = spec.ordinal === "last" ? "last" : ordinalOfRecord(spec.ordinal);
		return hour == null || !Number.isInteger(spec.weekday) || !ordinalCopy ? null
			: `The ${ordinalCopy} ${WEEKDAY_FULL[spec.weekday]} of each month at ${spec.time}`;
	}
	return null;
}

/**
 * The next occurrence strictly after `after` (UTC millis), computed from
 * the structured spec of record, field by field, in the job's timezone.
 * Null when no next occurrence exists (a one-shot in the past or an
 * invalid wall clock). The scheduler's ONE computation of record.
 * @param {{spec: object, tz: string|null}} schedule
 * @param {number} after UTC millis boundary (exclusive)
 * @returns {number | null}
 */
export function nextOccurrence({ spec, tz }, after) {
	const zone = typeof tz === "string" && tz.trim() ? tz.trim() : "UTC";
	if (!spec || typeof spec !== "object") return null;
	if (spec.class === "once") {
		// The delay form's anchor (PORCH-217) is the schedule WRITE moment,
		// never a property of the spec: the write materializes
		// nextRunAt = write moment + delayMs into the stored schedule, and
		// every consumer (recovery, resume, a timezone-only edit) consumes
		// the MATERIALIZED moment — recomputing write + delay from the spec
		// alone has no anchor and would re-anchor a pending timer, so the
		// engine's write seam (#resolveSchedule) materializes and this
		// pure read returns nothing for the delay form.
		if (spec.delayMs != null) return null;
		const instant = wallClockToInstant(spec.at, zone);
		return Number.isFinite(instant) && instant > after ? instant : null;
	}
	if (spec.class === "interval") {
		const hours = Number(spec.hours);
		return Number.isFinite(hours) && hours > 0 ? after + hours * 3_600_000 : null;
	}
	const time = timeFields(spec.time);
	if (!time) return null;
	const [year, month] = localYMD(after + 60_000, zone);
	if (spec.class === "daily") {
		const candidates = [];
		for (let offset = 0; offset <= 1; offset += 1) {
			// The day steps through the zone's own calendar (a month-end
			// caller's +1 is Feb 1, never Date.UTC's arithmetic rollover).
			const [y, mo, d] = localYMD(after + 60_000 + offset * 86_400_000, zone);
			const inst = wallClockFields(y, mo, d, time.hour, time.minute, zone);
			if (Number.isFinite(inst) && inst > after) candidates.push(inst);
		}
		return candidates.sort((a, b) => a - b)[0] ?? null;
	}
	if (spec.class === "weekly") {
		if (!Number.isInteger(spec.weekday) || spec.weekday < 0 || spec.weekday > 6) return null;
		const candidates = [];
		for (let offset = 0; offset < 10; offset += 1) {
			const [y, mo, d] = localYMD(after + 60_000 + offset * 86_400_000, zone);
			const inst = wallClockFields(y, mo, d, time.hour, time.minute, zone);
			if (!Number.isFinite(inst) || inst <= after) continue;
			if (weekdayIndexOf(zone, inst) !== spec.weekday) continue;
			candidates.push(inst);
		}
		return candidates.sort((a, b) => a - b)[0] ?? null;
	}
	if (spec.class === "monthly-ordinal") {
		const ordinal = ordinalOfRecord(spec.ordinal);
		if (!ordinal || !Number.isInteger(spec.weekday) || spec.weekday < 0 || spec.weekday > 6) return null;
		const ordinalCount = ordinal === "last" ? "last" : SPEC_ORDINALS.indexOf(ordinal) + 1;
		const candidates = [];
		for (let monthOffset = 0; monthOffset < 14; monthOffset += 1) {
			const probe = Date.UTC(year, month - 1 + monthOffset, 15);
			const probeYear = new Date(probe).getUTCFullYear();
			const probeMonth = new Date(probe).getUTCMonth() + 1;
			const dom = ordinalWeekdayDay(probeYear, probeMonth, spec.weekday, ordinalCount);
			if (!dom) continue;
			const inst = wallClockFields(probeYear, probeMonth, dom, time.hour, time.minute, zone);
			if (Number.isFinite(inst) && inst > after) candidates.push(inst);
		}
		return candidates.sort((a, b) => a - b)[0] ?? null;
	}
	return null;
}

/**
 * The fire-path composition of record (the trigger-envelope law, carried
 * verbatim from the superseded shape): the prompt composes the job
 * INSTRUCTION that rides the runtime's trigger envelope — invisible turn
 * context, never a member message, rendered nowhere in the transcript. A
 * reminder delivers its message at the time; an agent-check runs fresh
 * work composed at run time — live context and tools, never a stored
 * snapshot; a device-control rides the home module's verticals.
 */
export function fireInstruction(job) {
	if (!job || typeof job !== "object" || !job.action) {
		fail("E_JOB_BODY", "A job fire composes its turn from the job of record — nothing else fires an agent turn.");
	}
	const action = job.action;
	if (action.type === "reminder") {
		const message = action.payload?.message ?? job.instructions ?? "";
		return `The reminder the member scheduled is going off now. Deliver it to the member plainly, as your own message in this conversation: “${message}”.`;
	}
	if (action.type === "device-control") {
		const target = action.payload ?? {};
		return `Your scheduled job is running now. Control the devices it names using your home tools — the job asks for ${JSON.stringify(target)} — then deliver the outcome to the member as your own message in this conversation.`;
	}
	const instruction = action.payload?.instruction ?? job.instructions ?? "";
	return `Your scheduled job is running now. Do its work fresh from the live context and your tools — never a stored copy — then deliver the result to the member as your own message in this conversation. The job's instruction: “${instruction}”.`;
}
