// PORCH-201: the schedule engine — the pure recurrence seam of record.
// One-time consumption facts, per-job timezone resolution, ordinal
// weekday rules resolving correctly and reading in plain language, and
// the fire-path instruction composition.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScheduleSpec, scheduleSpecOf, nextOccurrence, describeSchedule, fireInstruction } from "../src/services/schedule.js";

const CHICAGO = "America/Chicago";
const NOW = new Date("2026-12-15T18:00:00.000Z").getTime();

test("ac-2: a one-time wall-clock schedule resolves in the job's own timezone", () => {
	const spec = scheduleSpecOf("2026-12-20T14:38", { timezone: CHICAGO, after: NOW });
	// 14:38 CST is 20:38Z — never a UTC-literal interpretation.
	assert.equal(spec.class, "once");
	assert.equal(spec.at, "2026-12-20T20:38:00.000Z");
	const next = nextOccurrence({ spec, tz: CHICAGO }, NOW);
	assert.equal(next, new Date("2026-12-20T20:38:00.000Z").getTime());
	assert.equal(nextOccurrence({ spec, tz: CHICAGO }, new Date("2026-12-20T20:38:00.001Z").getTime()), null);
});

test("ac-2: an absolute one-time instant carries its own offset", () => {
	const spec = scheduleSpecOf("2026-12-20T14:38:00-05:00", { after: NOW });
	assert.equal(spec.class, "once");
	assert.equal(spec.at, new Date("2026-12-20T19:38:00.000Z").toISOString());
});

test("ac-2: the ordinal weekday rule — the fourth Sunday of each month", () => {
	const spec = scheduleSpecOf("the fourth Sunday of each month at 23:00", { timezone: CHICAGO, after: NOW });
	assert.equal(spec.class, "monthly-ordinal");
	assert.deepEqual({ ordinal: spec.ordinal, weekday: spec.weekday, hour: spec.hour, minute: spec.minute }, { ordinal: 4, weekday: 0, hour: 23, minute: 0 });
	// December 2026's fourth Sunday is the 27th; 23:00 CST = 05:00Z on the 28th.
	assert.equal(nextOccurrence({ spec, tz: CHICAGO }, NOW), new Date("2026-12-28T05:00:00.000Z").getTime());
	assert.equal(nextOccurrence({ spec, tz: CHICAGO }, new Date("2026-12-28T05:00:00.001Z").getTime()), new Date("2027-01-25T05:00:00.000Z").getTime());
	// The plain-language readback renders from the structured spec.
	assert.equal(describeSchedule(spec), "The fourth Sunday of each month at 11:00 PM");
});

test("ac-2: the monthly-first ordinal phrasing and the last-weekday form parse to the same spec family", () => {
	const lastFriday = scheduleSpecOf("monthly on the last Friday at 09:15", { timezone: CHICAGO, after: NOW });
	assert.equal(lastFriday.class, "monthly-ordinal");
	assert.equal(lastFriday.ordinal, "last");
	// December 2026's last Friday is the 25th; 09:15 CST = 15:15Z.
	assert.equal(nextOccurrence({ spec: lastFriday, tz: CHICAGO }, NOW), new Date("2026-12-25T15:15:00.000Z").getTime());
	assert.equal(describeSchedule(lastFriday), "The last Friday of each month at 9:15 AM");
});

test("ac-2: recurring wall-clock classes ride the timezone", () => {
	const daily = scheduleSpecOf("daily at 15:00", { timezone: CHICAGO, after: NOW });
	assert.equal(nextOccurrence({ spec: daily, tz: CHICAGO }, NOW), new Date("2026-12-15T21:00:00.000Z").getTime());
	const weekly = scheduleSpecOf("weekly at 23:00 on fri", { timezone: CHICAGO, after: NOW });
	assert.equal(nextOccurrence({ spec: weekly, tz: CHICAGO }, NOW), new Date("2026-12-19T05:00:00.000Z").getTime());
	assert.equal(describeSchedule(weekly), "Weekly at 11:00 PM on Friday");
});

test("ac-2: the interval class computes strictly after the resume moment", () => {
	const spec = parseScheduleSpec("every 6 hours");
	assert.deepEqual(spec, { class: "interval", ms: 6 * 3_600_000, label: "every 6 hours" });
	assert.equal(nextOccurrence({ spec, tz: null }, NOW), NOW + 6 * 3_600_000);
	assert.equal(describeSchedule(spec), "Every 6 hours");
});

test("the plain-language readbacks of record", () => {
	// The directive's own example: the next run shows in the job's zone.
	assert.equal(
		describeSchedule(scheduleSpecOf("2026-12-15T14:38", { after: NOW }), { now: NOW }),
		"Today at 2:38 PM",
	);
	assert.equal(describeSchedule(parseScheduleSpec("daily at 09:30")), "Daily at 9:30 AM");
	assert.equal(describeSchedule(parseScheduleSpec("daily at 15:00")), "Daily at 3:00 PM");
	assert.equal(describeSchedule(parseScheduleSpec("every 30 minutes")), "Every 30 minutes");
	// A one-time instant that already passed still reads honestly (the drawer renders it).
	const past = scheduleSpecOf("2026-12-10T14:38", { after: NOW });
	assert.equal(describeSchedule(past, { now: NOW }), "Dec 10 at 2:38 PM");
});

test("the unsupported forms refuse at parse (refusal is the caller's)", () => {
	for (const text of ["", "0 17 * * *", "every -3 hours", "daily at 25:00", "weekly at 10:00 on frazzle", "the ninth Sunday of each month at 10:00"]) {
		assert.equal(parseScheduleSpec(text), null, JSON.stringify(text));
	}
});

test("the fire-path instruction composition (the envelope law's work instruction)", () => {
	const reminder = fireInstruction({ action: { type: "reminder", payload: { message: "Drink water" } } });
	assert.match(reminder, /going off now/);
	assert.match(reminder, /Drink water/);
	const check = fireInstruction({ action: { type: "agent-check", payload: {} }, instructions: "Check the guest house porch lights" });
	assert.match(check, /Do its work fresh from the live context and your tools/);
	assert.match(check, /Check the guest house porch lights/);
	const control = fireInstruction({ action: { type: "device-control", payload: { homeId: "home_1", deviceId: "dev_9", command: "turn-off" } } });
	assert.match(control, /home tools/);
});
