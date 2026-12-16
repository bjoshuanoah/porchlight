import { instantToWallClock } from "@porchlight/jobs";
import type { MigrationContext, MigrationOutcome, MigrationStep } from "../migration.service.js";

/**
 * The structured-schedule rebuild's data passenger (PORCH-201's reopened
 * scope, the structured-schedule ruling, Brian, Dec 2026), declared as the
 * migration runner's third versioned step. The prior build stored every
 * scheduled job's `schedule.spec` from its plain-language grammar — the
 * classes carried build shapes ({class:"interval",ms,label},
 * {class:"daily",hour,minute,label}, {class:"weekly",hour,minute,days,
 * label}, {class:"monthly-ordinal",ordinal:<number>,weekday,hour,minute},
 * and the one-time {class:"once",at:<absolute ISO>[,wallClock]}). The
 * schedule of record is now the STRUCTURED recurrence spec the scheduler
 * reads field by field ({once: {at:"YYYY-MM-DDTHH:mm"}}; interval {hours};
 * daily {time}; weekly {weekday,time}; monthly-ordinal
 * {ordinal:"first"…|"last",weekday,time}) — this step converts every jobs
 * row in place, never a second collection.
 *
 * Conversion of record (legacy build shapes → the spec of record; a
 * legacy plain-language STRING spec — the v2 cutover's old fallback or a
 * foreign copy — translates through the same legacy grammar the prior
 * build accepted; a migration-time translation of legacy data, never a
 * runtime parse):
 * - interval {ms} → {hours: ms/3600000} (a minutes interval becomes a
 *   fractional-hours interval; the readback renders minutes).
 * - daily {hour,minute} → {time:"HH:mm"}.
 * - weekly {hour,minute,days:[...]} → {weekday:<earliest day>,time} — the
 *   weekly class of record carries ONE weekday; extra days are data the
 *   record cannot carry and each row's conversion logs a collision line.
 * - monthly-ordinal {ordinal:<1..5|"last">,weekday,hour,minute} →
 *   {ordinal:"<first…fifth>"|"last",weekday,time}.
 * - once {at:<absolute ISO>} → {at:"YYYY-MM-DDTHH:mm"} — the wall clock
 *   of the stored instant in the row's own timezone. A wall-clock string
 *   (a v2-era {wallClock} row) stays. A moment no calendar carries → the
 *   spec clears (null) and the row's occurrence drops honestly.
 * - spec null/string-unreadable/foreign → spec null, nextRunAt null (and
 *   the schedule block's copy with it): the engine re-parses nothing at
 *   runtime, so an unreadable spec carries no occurrence — every collision
 *   logs its row id. Rows the engine itself retired (member_jobs leftovers
 *   copied as string specs) surface here.
 *
 * nextRunAt stays otherwise: every converted recurrence class resolves to
 * the same occurrence the legacy shape computed (the conversion renames
 * fields, never re-times). Idempotency: a row already in the spec of
 * record's shape converts to itself — the deep-equal guard skips the
 * write, so a re-run writes nothing and the row counts as complete.
 * `collisions` counts the rows whose spec dropped to null.
 */
export const JOBS_STRUCTURED_SCHEDULE_VERSION = 3;

/** The one-time wall-clock format of record (YYYY-MM-DDTHH:mm). */
const ONCE_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const ORDINAL_WORDS: Record<number, string> = { 1: "first", 2: "second", 3: "third", 4: "fourth", 5: "fifth" };

/** A legacy build spec's `at` value as the wall clock of record, or null. */
function onceAtAsWallClock(at: unknown, tz: string | null): string | null {
	if (typeof at !== "string" || !at.trim()) return null;
	if (ONCE_AT_RE.test(at)) return at; // already the wall clock of record
	const instant = new Date(at).getTime();
	if (!Number.isFinite(instant)) return null;
	return instantToWallClock(instant, tz);
}

/** A legacy interval's `ms` as the hours field of record, or null. */
function intervalHoursOf(ms: unknown): number | null {
	const value = Number(ms);
	if (!Number.isFinite(value) || value <= 0) return null;
	return value / 3_600_000;
}

/** A legacy "HH:mm" time of record from hour/minute fields, or null. */
function timeOf(hour: unknown, minute: unknown): string | null {
	const h = Number(hour);
	const m = Number(minute);
	if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
	return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * The legacy grammar's own shapes a plain string could have carried (the
 * prior build's accepted input) — the migration-time translation of
 * legacy DATA, never a runtime parser.
 */
function legacyStringSpecOf(raw: string): Record<string, unknown> | null {
	const text = raw.trim().toLowerCase();
	const interval = /^every\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)$/.exec(text);
	if (interval) {
		const count = Number(interval[1]);
		const unit = interval[2];
		const hours =
			unit.startsWith("minute") || unit === "mins" ? count / 60
			: unit.startsWith("hour") || unit === "hrs" ? count
			: unit.startsWith("day") ? count * 24
			: count * 24 * 7;
		return { class: "interval", hours };
	}
	const daily = /^daily\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
	if (daily) return { class: "daily", time: `${daily[1]}:${daily[2]}` };
	const weekly = /^weekly\s+at\s+([01]\d|2[0-3]):([0-5]\d)\s+on\s+([a-z, ]+)$/.exec(text);
	if (weekly) {
		const aliases: Record<string, number> = {
			sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
			wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
			fri: 5, friday: 5, sat: 6, saturday: 6,
		};
		const days = weekly[3].split(",").map((part) => aliases[part.trim()]).filter((day) => day != null && day >= 0);
		if (days.length === 0) return null;
		return { class: "weekly", weekday: Math.min(...days), time: `${weekly[1]}:${weekly[2]}` };
	}
	// The ordinal phrases — both word orders the legacy grammar accepted.
	const ordinalA = /^the\s+(first|second|third|fourth|4th|last)\s+([a-z]+)\s+of\s+each\s+month\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
	const ordinalB = /^monthly\s+on\s+the\s+(first|second|third|fourth|4th|last)\s+([a-z]+)\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
	const ordinal = ordinalA ?? ordinalB;
	if (ordinal) {
		const aliases: Record<string, number> = {
			sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
		};
		const weekday = aliases[ordinal[2]];
		if (weekday == null) return null;
		const ordinalWord = ordinal[1] === "4th" ? "fourth" : ordinal[1];
		return { class: "monthly-ordinal", ordinal: ordinalWord, weekday, time: `${ordinal[3]}:${ordinal[4]}` };
	}
	return null;
}

/** A row's conversion result: the spec of record, or null (a collision). */
type ConvertedSpec = { spec: Record<string, unknown> | null };

/**
 * One legacy spec's conversion of record. Returns the spec of record in
 * the row's own timezone, or `{spec: null}` when the record cannot carry
 * it (an unreadable shape or a moment no calendar carries).
 */
function legacySpecOfRecord(spec: unknown, tz: string | null): ConvertedSpec {
	if (spec == null) return { spec: null };
	if (typeof spec === "string") return { spec: legacyStringSpecOf(spec) };
	if (typeof spec !== "object") return { spec: null };
	const legacy = spec as Record<string, unknown>;
	switch (legacy.class) {
		case "once": {
			const at = onceAtAsWallClock(legacy.at, tz);
			return at ? { spec: { class: "once", at } } : { spec: null };
		}
		case "interval": {
			const hours = intervalHoursOf(legacy.ms ?? legacy.hours);
			return (hours != null && hours > 0) ? { spec: { class: "interval", hours } } : { spec: null };
		}
		case "daily": {
			const time = typeof legacy.time === "string" && /^\d{2}:\d{2}$/.test(legacy.time)
				? legacy.time
				: timeOf(legacy.hour, legacy.minute);
			return time ? { spec: { class: "daily", time } } : { spec: null };
		}
		case "weekly": {
			const time = typeof legacy.time === "string" && /^\d{2}:\d{2}$/.test(legacy.time)
				? legacy.time
				: timeOf(legacy.hour, legacy.minute);
			const days = Array.isArray(legacy.days) ? legacy.days : legacy.weekday != null ? [legacy.weekday] : [];
			const valid = days.map((day) => Number(day)).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
			// The weekly class of record carries ONE weekday — the earliest of
			// the days the legacy shape named (the same ruling v2 carries).
			const weekday = valid.length ? Math.min(...valid) : null;
			return time && weekday != null ? { spec: { class: "weekly", weekday, time } } : { spec: null };
		}
		case "monthly-ordinal": {
			const time = typeof legacy.time === "string" && /^\d{2}:\d{2}$/.test(legacy.time)
				? legacy.time
				: timeOf(legacy.hour, legacy.minute);
			const ordinalValue = legacy.ordinal;
			const ordinal = typeof ordinalValue === "string"
				? (["first", "second", "third", "fourth", "fifth", "last"].includes(ordinalValue) ? ordinalValue : null)
				: typeof ordinalValue === "number" && Number.isInteger(ordinalValue)
					? (ORDINAL_WORDS[ordinalValue] ?? null)
					: null;
			const weekday = Number(legacy.weekday);
			const weekdayOk = Number.isInteger(weekday) && weekday >= 0 && weekday <= 6;
			return time && ordinal && weekdayOk ? { spec: { class: "monthly-ordinal", ordinal, weekday, time } } : { spec: null };
		}
		default:
			return { spec: null };
	}
}

/**
 * The legacy-shape matcher of the workset filter: a spec the record
 * cannot read as-is — a string, any build marker (label/ms/hour/minute/
 * days/wallClock), or a once whose `at` is not yet the wall clock.
 */
const LEGACY_SHAPE_FILTER: Record<string, unknown> = {
	$or: [
		{ "schedule.spec": { $type: "string" } },
		{ "schedule.spec.label": { $exists: true } },
		{ "schedule.spec.ms": { $exists: true } },
		{ "schedule.spec.hour": { $exists: true } },
		{ "schedule.spec.minute": { $exists: true } },
		{ "schedule.spec.days": { $exists: true } },
		{ "schedule.spec.wallClock": { $exists: true } },
		{ "schedule.spec.at": { $exists: true, $not: ONCE_AT_RE } },
	],
};

export const JOBS_STRUCTURED_SCHEDULE_V3: MigrationStep = {
	version: JOBS_STRUCTURED_SCHEDULE_VERSION,
	name: "jobs-structured-schedule",
	activatesIn: "0.5.4",
	destructive: false,
	async workRemaining({ store }: Pick<MigrationContext, "store" | "log">): Promise<number> {
		// The prior release writes new legacy-shaped rows while it keeps
		// serving (the update-time pass runs inside that window) — the boot
		// settles against the live count.
		return await store.collection("jobs").countDocuments(LEGACY_SHAPE_FILTER);
	},
	async apply({ store, log }: MigrationContext): Promise<MigrationOutcome> {
		const jobs = store.collection("jobs");
		const rows: Array<Record<string, unknown>> = await jobs.find(LEGACY_SHAPE_FILTER);
		const read = rows.length;
		let written = 0;
		let collisions = 0;
		log(`migration v3 (jobs-structured-schedule): ${read} jobs row(s) still carry the legacy build's spec shapes`);
		for (const row of rows) {
			const schedule = row.schedule != null && typeof row.schedule === "object" ? (row.schedule as Record<string, unknown>) : null;
			const tz = typeof schedule?.tz === "string" && schedule.tz ? schedule.tz : null;
			const legacySpec = schedule?.spec != null && typeof schedule.spec === "object" ? (schedule.spec as Record<string, unknown>) : null;
			const converted = legacySpecOfRecord(schedule?.spec, tz);
			const rowId = String(row._id);
			if (converted.spec === null) {
				collisions += 1;
				log(`migration v3 (jobs-structured-schedule): job ${rowId} carries a spec the structured spec of record cannot carry — its spec cleared and its occurrence dropped honestly`);
			} else if (legacySpec?.class === "weekly" && Array.isArray(legacySpec.days) && legacySpec.days.length > 1) {
				collisions += 1;
				log(`migration v3 (jobs-structured-schedule): job ${rowId} carried a multi-day weekly rule — the record carries one weekday, the earliest kept`);
			}
			const nextRunAt = converted.spec === null ? null : typeof row.nextRunAt === "string" ? row.nextRunAt : null;
			const $set: Record<string, unknown> = {
				"schedule.spec": converted.spec,
				"schedule.nextRunAt": nextRunAt,
				nextRunAt,
			};
			const existingSpec = schedule?.spec != null && typeof schedule.spec === "object" ? schedule.spec : null;
			const specChanged = JSON.stringify(converted.spec ?? null) !== JSON.stringify(existingSpec);
			const rowNextChanged = row.nextRunAt !== nextRunAt;
			if (specChanged || rowNextChanged) {
				await jobs.updateOne({ _id: rowId }, { $set });
				written += 1;
			}
		}
		return { read, written, collisions };
	},
};
