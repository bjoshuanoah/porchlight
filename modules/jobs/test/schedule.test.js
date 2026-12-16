// PORCH-201 (the structured-schedule ruling, Brian, Dec 2026): the
// schedule engine's pure seams — the STRUCTURED recurrence spec of record
// (once / interval / daily / weekly / monthly-ordinal) validated field by
// field, occurrences computed in the job's own timezone, the plain-language
// readback generated from the spec (display-only, never parsed back), and
// the refusals naming the missing field. No free-text schedule parse
// exists anywhere: nothing is re-parsed at runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertScheduleSpec, nextOccurrence, describeSchedule, wallClockToInstant, instantToWallClock, fireInstruction } from "../src/services/schedule.js";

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
