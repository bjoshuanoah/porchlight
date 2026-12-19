// PORCH-201 (the structured-schedule ruling, Brian, Dec 2026): the
// schedule engine's pure seams — the STRUCTURED recurrence spec of record
// (once / interval / daily / weekly / monthly-ordinal) validated field by
// field, occurrences computed in the job's own timezone, the plain-language
// readback generated from the spec (display-only, never parsed back), and
// the refusals naming the missing field. No free-text schedule parse
// exists anywhere: nothing is re-parsed at runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertScheduleSpec, nextOccurrence, describeSchedule, wallClockToInstant, instantToWallClock, fireInstruction, MAX_ONCE_DELAY_MS } from "../src/services/schedule.js";

const CHICAGO = "America/Chicago";
const NOW = new Date("2026-12-15T18:00:00.000Z").getTime();
const refusalOf = (call) => {
	try {
		call();
		return null;
	} catch (error) {
		return { message: error.message, field: error.field, code: error.code };
	}
};

test("ac-2: a one-time job resolves its wall clock in the job's own timezone and is consumed on fire", () => {
	// The spec of record carries YYYY-MM-DDTHH:mm — the hub's existing
	// one-time format — in the job's zone; 14:38 CST is 20:38Z, never a
	// UTC-literal interpretation. When the time passes exactly one run
	// fires (the engine consumes it) and a past moment never fires again.
	const spec = assertScheduleSpec({ class: "once", at: "2026-12-20T14:38" }, { timezone: CHICAGO });
	assert.deepEqual(spec, { class: "once", at: "2026-12-20T14:38" });
	assert.equal(nextOccurrence({ spec, tz: CHICAGO }, NOW), new Date("2026-12-20T20:38:00.000Z").getTime());
	assert.equal(nextOccurrence({ spec, tz: CHICAGO }, new Date("2026-12-20T20:38:00.000Z").getTime()), null, "a passed moment never fires again (consumed on fire)");
	// A one-time in the past refuses the write with the ruled copy.
	const past = refusalOf(() => assertScheduleSpec({ class: "once", at: "2026-12-20T14:38" }, { timezone: CHICAGO, after: new Date("2026-12-21T00:00:00.000Z").getTime() }));
	assert.equal(past?.code, "E_JOB_SCHEDULE_INVALID");
	assert.equal(past?.message, "Pick a time in the future.");
	assert.equal(past?.field, "schedule.at");
});

test("ac-2: the ordinal rule — the fourth Sunday of each month — resolves correctly and reads in plain language", () => {
	const spec = assertScheduleSpec({ class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" }, { timezone: CHICAGO });
	// December 2026's fourth Sunday is the 27th; 23:00 CST = 05:00Z on the 28th.
	assert.equal(nextOccurrence({ spec, tz: CHICAGO }, NOW), new Date("2026-12-28T05:00:00.000Z").getTime());
	// The canonical readback of record (the PRD's own phrasing).
	assert.equal(describeSchedule(spec, { timezone: CHICAGO }), "The fourth Sunday of each month at 23:00");
	// The last-weekday form: December 2026's last Friday is the 25th; 09:15 CST = 15:15Z.
	const lastFriday = assertScheduleSpec({ class: "monthly-ordinal", ordinal: "last", weekday: 5, time: "09:15" });
	assert.equal(nextOccurrence({ spec: lastFriday, tz: CHICAGO }, NOW), new Date("2026-12-25T15:15:00.000Z").getTime());
	assert.equal(describeSchedule(lastFriday), "The last Friday of each month at 09:15");
	// A numeric ordinal (the legacy cutover's own shape) normalizes to the word of record.
	assert.deepEqual(assertScheduleSpec({ class: "monthly-ordinal", ordinal: 4, weekday: 0, time: "23:00" }), spec);
});

test("ac-2: recurring classes ride the job's timezone", () => {
	const daily = assertScheduleSpec({ class: "daily", time: "15:00" });
	assert.equal(nextOccurrence({ spec: daily, tz: CHICAGO }, NOW), new Date("2026-12-15T21:00:00.000Z").getTime());
	// A month-end occurrence steps through the zone's own calendar.
	assert.equal(
		nextOccurrence({ spec: daily, tz: CHICAGO }, new Date("2026-12-31T23:00:00.000Z").getTime()),
		new Date("2027-01-01T21:00:00.000Z").getTime(),
	);
	const weekly = assertScheduleSpec({ class: "weekly", weekday: 5, time: "23:00" });
	// Friday 23:00 CST = Saturday 05:00Z.
	assert.equal(nextOccurrence({ spec: weekly, tz: CHICAGO }, NOW), new Date("2026-12-19T05:00:00.000Z").getTime());
	const interval = assertScheduleSpec({ class: "interval", hours: 6 });
	assert.equal(nextOccurrence({ spec: interval, tz: null }, NOW), NOW + 6 * 3_600_000);
	assert.equal(nextOccurrence({ spec: assertScheduleSpec({ class: "interval", hours: 0.5 }), tz: null }, NOW), NOW + 1_800_000, "a fractional-hours interval (the legacy minutes class) computes its own minute spacing");
});

test("the plain-language readbacks of record", () => {
	assert.equal(describeSchedule(assertScheduleSpec({ class: "once", at: "2026-12-15T13:38" }), { timezone: CHICAGO, now: NOW }), "Today at 1:38 PM");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "once", at: "2026-12-10T14:38" }), { timezone: CHICAGO, now: NOW }), "Dec 10 at 2:38 PM");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "daily", time: "09:30" })), "Daily at 9:30 AM");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "daily", time: "15:00" })), "Daily at 3:00 PM");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "interval", hours: 6 })), "Every 6 hours");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "interval", hours: 0.5 })), "Every 30 minutes");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "weekly", weekday: 5, time: "23:00" })), "Weekly at 11:00 PM on Friday");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" })), "The fourth Sunday of each month at 23:00");
});

test("the validation of record reads every field and the refusal names the missing one", () => {
	// No class → the structured-spec refusal at the schedule field.
	const noClass = refusalOf(() => assertScheduleSpec("daily at 09:30"));
	assert.equal(noClass?.code, "E_JOB_SCHEDULE_INVALID");
	assert.equal(noClass?.field, "schedule.class");
	assert.match(noClass?.message, /structured recurrence spec/);
	// A class the engine doesn't know refuses with the enumeration.
	const badClass = refusalOf(() => assertScheduleSpec({ class: "cron", expression: "0 17 * * *" }));
	assert.match(badClass?.message, /once, interval, daily, weekly, monthly-ordinal/);
	// A weekly job without its weekday → the ruled copy, at the field.
	const missingDay = refusalOf(() => assertScheduleSpec({ class: "weekly", time: "18:00" }));
	assert.equal(missingDay?.message, "Choose a day of the week.");
	assert.equal(missingDay?.field, "schedule.weekday");
	// A monthly ordinal missing its ordinal → its own field.
	const missingOrdinal = refusalOf(() => assertScheduleSpec({ class: "monthly-ordinal", weekday: 0, time: "23:00" }));
	assert.equal(missingOrdinal?.field, "schedule.ordinal");
	// A daily job without its time → "Pick a time".
	const missingTime = refusalOf(() => assertScheduleSpec({ class: "daily" }));
	assert.match(missingTime?.message, /^Pick a time/);
	assert.equal(missingTime?.field, "schedule.time");
	// An interval without hours → its own field.
	const missingHours = refusalOf(() => assertScheduleSpec({ class: "interval" }));
	assert.equal(missingHours?.field, "schedule.hours");
	// A malformed one-time moment refuses at the same rule the once branch reads.
	const badOnce = refusalOf(() => assertScheduleSpec({ class: "once", at: "2026-12-20 14:38" }));
	assert.equal(badOnce?.field, "schedule.at");
	// The calendar of record: a moment no calendar carries (Feb 30) and a
	// moment no wall clock carries (the spring-forward gap) compute no
	// occurrence, never an invented one.
	assert.ok(!Number.isFinite(wallClockToInstant("2026-02-30T10:00", CHICAGO)));
	assert.ok(Number.isNaN(wallClockToInstant("2027-03-14T02:30", CHICAGO)), "the DST spring-forward gap is no occurrence");
	assert.equal(nextOccurrence({ spec: { class: "once", at: "2027-03-14T02:30" }, tz: CHICAGO }, NOW), null);
});

test("the timezone conversions of record round-trip through the wall clock", () => {
	const instant = wallClockToInstant("2026-12-20T14:38", CHICAGO);
	assert.equal(instant, new Date("2026-12-20T20:38:00.000Z").getTime());
	assert.equal(instantToWallClock(instant, CHICAGO), "2026-12-20T14:38");
	assert.equal(instantToWallClock(Number.NaN, CHICAGO), null);
	assert.equal(wallClockToInstant("not a moment", CHICAGO), NaN);
});

test("the fire-path composition of record (carried verbatim)", () => {
	assert.match(fireInstruction({ action: { type: "reminder", payload: { message: "Drink water" } } }), /The reminder the member scheduled is going off now/);
	assert.match(fireInstruction({ action: { type: "agent-check", payload: { instruction: "Check the lights" } }, instructions: "Check the lights" }), /Your scheduled job is running now/);
	assert.match(fireInstruction({ action: { type: "device-control", payload: { homeId: "h", deviceId: "d" } } }), /Your scheduled job is running now/);
});

// PORCH-217 (Brian, Dec 16, 2026): the once class's relative timer form —
// {class:"once", delayMs}. Exactly one of at / delayMs validates; the write
// materializes nextRunAt = write moment + delay; recovery consumes the
// materialized moment; the readback renders duration style.
test("ac-1: the delay timer form — exactly one of at / delayMs, a positive whole duration, and the refusals naming the field", () => {
	// A positive-integer duration alone validates to its normalized spec.
	assert.deepEqual(assertScheduleSpec({ class: "once", delayMs: 120_000 }), { class: "once", delayMs: 120_000 });
	// Both arrive → the write refuses with the fields named.
	const both = refusalOf(() => assertScheduleSpec({ class: "once", at: "2026-12-20T14:38", delayMs: 120_000 }));
	assert.equal(both?.code, "E_JOB_SCHEDULE_INVALID");
	assert.match(both?.message, /\bat\b/);
	assert.match(both?.message, /delayMs/);
	assert.equal(both?.field, "schedule.delayMs");
	// Neither → the ruled timer refusal at the field.
	const neither = refusalOf(() => assertScheduleSpec({ class: "once" }));
	assert.match(neither?.message, /Give a duration for the timer/);
	assert.match(neither?.message, /delayMs/);
	assert.equal(neither?.field, "schedule.delayMs");
	// A non-positive, non-integer, or wrong-shape duration refuses at the field.
	for (const badDelay of [0, -1, 2.5, "120000", true, null, NaN]) {
		const bad = refusalOf(() => assertScheduleSpec({ class: "once", delayMs: badDelay }));
		assert.equal(bad?.code, "E_JOB_SCHEDULE_INVALID", `delayMs ${badDelay} refuses`);
		assert.match(bad?.message ?? "", /duration/, `delayMs ${badDelay}'s refusal names the duration field`);
		assert.equal(bad?.field, "schedule.delayMs");
	}
	// The resolved-at-build upper bound (MAX_ONCE_DELAY_MS, 30 days): the
	// boundary itself rides; anything past it refuses at the field.
	assert.deepEqual(
		assertScheduleSpec({ class: "once", delayMs: MAX_ONCE_DELAY_MS }),
		{ class: "once", delayMs: MAX_ONCE_DELAY_MS },
	);
	const over = refusalOf(() => assertScheduleSpec({ class: "once", delayMs: MAX_ONCE_DELAY_MS + 1 }));
	assert.equal(over?.code, "E_JOB_SCHEDULE_INVALID");
	assert.match(over?.message, /30 days/);
	assert.equal(over?.field, "schedule.delayMs");
});

test("ac-1/ac-4: the delay timer's readback derives from the materialized moment of record", () => {
	const spec = assertScheduleSpec({ class: "once", delayMs: 120_000 });
	// PORCH-261: the pending timer's face is the time still to run,
	// derived from the STORED materialized moment (write + delay), never
	// the spec alone — the readback recomputes live from the row's stamp.
	const materialized = "2026-12-15T18:02:00.000Z";
	assert.equal(describeSchedule(spec, { timezone: CHICAGO, now: NOW, nextRunAt: materialized }), "Fires in ~2 minutes");
	assert.equal(describeSchedule(spec, { timezone: "Pacific/Kiritimati", now: NOW + 86_400_000, nextRunAt: new Date(NOW + 86_400_000 + 120_000).toISOString() }), "Fires in ~2 minutes");
	assert.equal(describeSchedule(spec, { timezone: CHICAGO, now: NOW + 55_000, nextRunAt: materialized }), "Fires in ~1 minute", "the pending read recomputes the remainder from the stored moment");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "once", delayMs: 45_000 }), { now: NOW, nextRunAt: new Date(NOW + 45_000).toISOString() }), "Fires in ~45 seconds");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "once", delayMs: 10_800_000 }), { now: NOW, nextRunAt: new Date(NOW + 10_800_000).toISOString() }), "Fires in ~3 hours");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "once", delayMs: 7 * 86_400_000 }), { now: NOW, nextRunAt: new Date(NOW + 7 * 86_400_000).toISOString() }), "Fires in ~7 days");
	// The moment already past reads ITSELF — never a frozen future
	// countdown after the moment has passed (the bug of record: the
	// probe timer kept rendering "in ~5 minutes" past its fire).
	assert.equal(describeSchedule(spec, { timezone: CHICAGO, now: NOW + 180_000, nextRunAt: materialized }), "Today at 12:02 PM");
	assert.equal(describeSchedule(spec, { timezone: CHICAGO, now: new Date("2027-01-05T18:00:00.000Z").getTime(), nextRunAt: materialized }), "Dec 15, 2026 at 12:02 PM");
	// A row with no materialized moment left (consumed or skipped
	// forward) reads its spec plainly and statelessly — never a "Fires
	// in" phrasing with nothing pending.
	assert.equal(describeSchedule(spec), "One-time timer ~2 minutes");
	assert.equal(describeSchedule(assertScheduleSpec({ class: "once", delayMs: 45_000 })), "One-time timer ~45 seconds");
	// The spec alone carries NO anchor: the write seam materializes
	// nextRunAt = write moment + delay; recomputing from the spec alone
	// yields nothing (a recovery that consumed it would re-anchor).
	assert.equal(nextOccurrence({ spec, tz: CHICAGO }, NOW), null);
});
