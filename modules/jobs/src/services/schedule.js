import { fail } from "./errors.js";

/**
 * PORCH-201: the schedule engine of record — the ONE recurrence-computing
 * seam, pure and testable. Plain-language schedules parse into structured
 * specs (never a cron string anywhere), occurrences compute in the job's
 * own timezone (the timezone-per-job carried law), and the readback
 * renders the plain language.
 *
 * Accepted grammar (build-confirmed):
 *   - one-time: "YYYY-MM-DDTHH:mm" (wall clock in the job's timezone) or a
 *     full ISO datetime with offset/Z (an absolute instant)
 *   - interval:      "every 6 hours" / "every 30 minutes" / "every 2 days" / "weeks"
 *   - daily:         "daily at 09:30"
 *   - weekly:        "weekly at 18:00 on fri" (day names or three-letter, comma-separated)
 *   - monthly ordinal (both word orders):
 *       "the fourth Sunday of each month at 23:00"
 *       "monthly on the last Friday at 09:15"
 */

const DAY_ALIASES = Object.freeze(Object.fromEntries([
	["sun", 0], ["sunday", 0],
	["mon", 1], ["monday", 1],
	["tue", 2], ["tues", 2], ["tuesday", 2],
	["wed", 3], ["weds", 3], ["wednesday", 3],
	["thu", 4], ["thur", 4], ["thurs", 4], ["thursday", 4],
	["fri", 5], ["friday", 5],
	["sat", 6], ["saturday", 6],
]));

const ORDINAL_ALIASES = Object.freeze({ first: 1, second: 2, third: 3, fourth: 4, "4th": 4, last: "last" });

/** A plain-language schedule string parses into one structured spec (or null). */
export function parseScheduleSpec(text) {
	const raw = String(text ?? "").trim().toLowerCase();
	if (!raw) return null;
	const once = /^(\d{4})-(\d{2})-(\d{2})t(\d{2}):(\d{2})(?::\d{2})?(z|[+-]\d{2}:?\d{2})?$/.exec(raw);
	if (once) {
		return {
			class: "once",
			at: once[6]
				? new Date(raw.replace(/([+-])(\d{2})(\d{2})$/, "$1$2:$3")).toISOString()
				: `${once[1]}-${once[2]}-${once[3]}T${once[4]}:${once[5]}`,
			wallClock: !once[6],
			label: raw,
		};
	}
	const interval = /^every\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)$/.exec(raw);
	if (interval) {
		const count = Number(interval[1]);
		if (!(count >= 1) || !(count <= 3650)) return null;
		const unit = interval[2];
		const ms =
			unit.startsWith("minute") || unit === "mins" ? count * 60_000
			: unit.startsWith("hour") || unit === "hrs" ? count * 3_600_000
			: unit.startsWith("day") ? count * 86_400_000
			: count * 7 * 86_400_000;
		return { class: "interval", ms, label: raw };
	}
	const daily = /^daily\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
	if (daily) return { class: "daily", hour: Number(daily[1]), minute: Number(daily[2]), label: raw };
	const weekly = /^weekly\s+at\s+([01]\d|2[0-3]):([0-5]\d)\s+on\s+([a-z, ]+)$/.exec(raw);
	if (weekly) {
		const days = weekly[3].split(",").map((part) => {
			const day = DAY_ALIASES[part.trim()];
			return day == null ? -1 : day;
		});
		if (days.some((day) => !Number.isInteger(day) || day < 0)) return null;
		return { class: "weekly", hour: Number(weekly[1]), minute: Number(weekly[2]), days: [...new Set(days)], label: raw };
	}
	// Ordinal weekday forms — the first-of-record phrasing and the monthly-first phrasing.
	const ordinalA = /^the\s+(first|second|third|fourth|4th|last)\s+([a-z]+)\s+of\s+each\s+month\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
	if (ordinalA) {
		const weekday = DAY_ALIASES[ordinalA[2]];
		if (weekday == null) return null;
		return { class: "monthly-ordinal", ordinal: ORDINAL_ALIASES[ordinalA[1]], weekday, hour: Number(ordinalA[3]), minute: Number(ordinalA[4]), label: raw };
	}
	const ordinalB = /^monthly\s+on\s+the\s+(first|second|third|fourth|4th|last)\s+([a-z]+)\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
	if (ordinalB) {
		const weekday = DAY_ALIASES[ordinalB[2]];
		if (weekday == null) return null;
		return { class: "monthly-ordinal", ordinal: ORDINAL_ALIASES[ordinalB[1]], weekday, hour: Number(ordinalB[3]), minute: Number(ordinalB[4]), label: raw };
	}
	return null;
}

/**
 * The structured spec of record for a schedule string (refusal is the
 * caller's): a one-time wall-clock form resolves to its absolute instant
 * in the job's timezone at parse time.
 */
export function scheduleSpecOf(text, { timezone = null } = {}) {
	const spec = parseScheduleSpec(text);
	if (!spec) return null;
	if (spec.class === "once" && spec.wallClock) {
		const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(spec.at);
		const instant = wallClockInstant(
			Number(match[1]), Number(match[2]), Number(match[3]),
			Number(match[4]), Number(match[5]),
			timezone ?? "UTC",
		);
		if (!Number.isFinite(instant)) return null;
		return { ...spec, at: new Date(instant).toISOString(), wallClock: false };
	}
	return spec;
}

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
 * fields. DST edges resolve by iteration: a spring-forward gap returns
 * NaN; a fall-back double-clock resolves to one of its two instants.
 */
function wallClockInstant(year, month, day, hour, minute, timeZone) {
	const naive = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
	let resolved = naive - tzOffsetMinutes(new Date(naive), timeZone) * 60_000;
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const next = naive - tzOffsetMinutes(new Date(resolved), timeZone) * 60_000;
		if (next === resolved) break;
		resolved = next;
	}
	if (naive - tzOffsetMinutes(new Date(resolved), timeZone) * 60_000 !== resolved) return NaN;
	return resolved;
}

/** The weekday index of one instant in a timezone (0=Sunday), or -1. */
function weekdayIndexOf(timeZone, millis) {
	const label = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" })
		.formatToParts(new Date(millis)).find((part) => part.type === "weekday")?.value?.toLowerCase() ?? "";
	return DAY_ALIASES[label] ?? -1;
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
 * The plain-language readback of record, computed from the structured
 * spec (never a stored copy of the input string).
 */
export function describeSchedule(spec, { timezone = null, now = Date.now() } = {}) {
	if (!spec || typeof spec !== "object") return null;
	const tz = timezone ?? "UTC";
	if (spec.class === "once") {
		const instant = new Date(spec.at).getTime();
		if (!Number.isFinite(instant)) return null;
		const [year, month, day] = localYMD(instant, tz);
		const [thisYear, thisMonth, thisDay] = localYMD(now, tz);
		const when = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true })
			.format(new Date(instant));
		if (year === thisYear && month === thisMonth && day === thisDay) return `Today at ${when}`;
		return year === thisYear
			? `${MONTH_NAMES[month - 1]} ${day} at ${when}`
			: `${MONTH_NAMES[month - 1]} ${day}, ${year} at ${when}`;
	}
	if (spec.class === "interval") {
		if (spec.ms % 86_400_000 === 0 && spec.ms / 86_400_000 > 1 && spec.ms / 86_400_000 % 1 === 0) {
			return `Every ${spec.ms / 86_400_000} days`;
		}
		if (spec.ms % 3_600_000 === 0) return `Every ${spec.ms / 3_600_000} hours`;
		return `Every ${spec.ms / 60_000} minutes`;
	}
	if (spec.class === "daily") return `Daily at ${clockCopy(spec.hour, spec.minute)}`;
	if (spec.class === "weekly") {
		const days = [...spec.days].sort((a, b) => a - b).map((day) => WEEKDAY_FULL[day]).join(", ");
		return `Weekly at ${clockCopy(spec.hour, spec.minute)} on ${days}`;
	}
	if (spec.class === "monthly-ordinal") {
		const ordinalCopy = spec.ordinal === "last" ? "last" : ORDINAL_WORD[spec.ordinal];
		return `The ${ordinalCopy} ${WEEKDAY_FULL[spec.weekday]} of each month at ${clockCopy(spec.hour, spec.minute)}`;
	}
	return null;
}

const ORDINAL_WORD = Object.freeze({ 1: "first", 2: "second", 3: "third", 4: "fourth" });

/**
 * The next occurrence strictly after `after` (UTC millis), computed from
 * the structured spec and the job's timezone. Null when no next
 * occurrence exists (a one-shot in the past).
 * @param {{spec: object, tz: string|null}} schedule
 * @param {number} after UTC millis boundary (exclusive)
 * @returns {number | null}
 */
export function nextOccurrence({ spec, tz }, after) {
	const zone = typeof tz === "string" && tz.trim() ? tz.trim() : "UTC";
	const specOfRecord = typeof spec === "string" ? parseScheduleSpec(spec) : spec;
	if (!specOfRecord) return null;
	if (specOfRecord.class === "once") {
		const instant = new Date(specOfRecord.at).getTime();
		if (!Number.isFinite(instant)) return null;
		return instant > after ? instant : null;
	}
	if (specOfRecord.class === "interval") return after + specOfRecord.ms;
	const [year, month, day] = localYMD(after + 60_000, zone);
	if (specOfRecord.class === "daily") {
		const candidates = [];
		for (let offset = 0; offset <= 1; offset += 1) {
			const inst = wallClockInstant(year, month, day + offset, specOfRecord.hour, specOfRecord.minute, zone);
			if (Number.isFinite(inst) && inst > after) candidates.push(inst);
		}
		return candidates.sort((a, b) => a - b)[0] ?? null;
	}
	if (specOfRecord.class === "weekly") {
		const wanted = new Set(specOfRecord.days);
		const candidates = [];
		for (let offset = 0; offset < 10; offset += 1) {
			const [y, mo, d] = localYMD(after + 60_000 + offset * 86_400_000, zone);
			const inst = wallClockInstant(y, mo, d, specOfRecord.hour, specOfRecord.minute, zone);
			if (!Number.isFinite(inst) || inst <= after) continue;
			if (!wanted.has(weekdayIndexOf(zone, inst))) continue;
			candidates.push(inst);
		}
		return candidates.sort((a, b) => a - b)[0] ?? null;
	}
	if (specOfRecord.class === "monthly-ordinal") {
		const candidates = [];
		for (let monthOffset = 0; monthOffset < 14; monthOffset += 1) {
			const probe = Date.UTC(year, month - 1 + monthOffset, 15);
			const probeYear = new Date(probe).getUTCFullYear();
			const probeMonth = new Date(probe).getUTCMonth() + 1;
			const dom = ordinalWeekdayDay(probeYear, probeMonth, specOfRecord.weekday, specOfRecord.ordinal);
			if (!dom) continue;
			const inst = wallClockInstant(probeYear, probeMonth, dom, specOfRecord.hour, specOfRecord.minute, zone);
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
