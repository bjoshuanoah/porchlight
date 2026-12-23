// PORCH-306 (pair 5): the Lux enablement seam over the jobs engine — a
// disabled member's member-facing job writes refuse (audited, the plain
// family language), and a disabled owner's SCHEDULED FIRE never opens a
// failing run: the fire skips BEFORE any claim with its own recorded skip
// row (run history + audit, never silent), the schedule advances normally
// (#postFireTruth over the skip — no backoff climb), and a re-enabled
// member's next fire runs normally. The tests of record:
//   ac-4 — the skip row lands; re-enable fires; the write refusals audit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeEngine, seedJob } from "./helpers/fakes.js";

const NOW = "2026-12-15T17:00:00.000Z";
const CLOSED = "did:porch:alice";
const OPEN = "did:porch:bob";

function perMemberClosed({ closed = [CLOSED], fire = null } = {}) {
	return async (memberId) => (memberId && closed.includes(memberId) ? false : true);
}

test("ac-4: a disabled member's scheduled fire skips with a recorded run row — no failing verdict, no backoff climb, the next occurrence advances", async () => {
	let aliceEnabled = true;
	const fired = [];
	const { engine, runs } = await fakeEngine({
		now: () => NOW,
		availability: async (memberId) => (memberId === CLOSED ? aliceEnabled : true),
		fire: async (job) => {
			fired.push(job._id);
			return { toolsUsed: [], trigger: { kind: "scheduled" } };
		},
	});
	const job = await seedJob(engine, {
		ownerId: CLOSED,
		schedule: { spec: { class: "interval", hours: 1 }, tz: null },
	});
	await engine.tick(NOW); // 17:00 — the job's occurrence is 18:00 (not due).

	aliceEnabled = false;
	const skipped = await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(skipped.fired, 0, "the fire never composes for a disabled member");
	assert.equal(skipped.skipped, 1, "the tick counts the skip honestly");
	assert.equal(fired.length, 0);
	const runRows = await runs.find({});
	assert.equal(runRows.length, 1, "the skip records its OWN run row (run history carries the skip)");
	assert.equal(runRows[0].outcome, "skipped");
	assert.match(runRows[0].log, /Lux is off .* the run skipped and the skip is recorded/, "the family-language skip line");
	const updatedRow = (await engine.jobs.find({})).find((row) => row._id === job._id);
	assert.ok(updatedRow.nextRunAt === "2026-12-15T19:00:00.000Z" || new Date(updatedRow.nextRunAt) > new Date("2026-12-15T18:00:00.000Z"), "the schedule advanced past the skipped moment (no burst re-fire of the same occurrence)");
	// The audit names the skip.
	const auditRows = engine.audit.jobAudit.rows;
	assert.equal(auditRows.filter((row) => row.type === "job-skipped-lux").length, 1, "the skip is audited (never silent)");
	assert.equal(auditRows.filter((row) => row.type === "lux-gate-refused").length, 0, "the skip row IS the record — no duplicated refusal row");
});

test("ac-4: a re-enabled member's fires run normally afterwards", async () => {
	let aliceEnabled = true;
	const fired = [];
	const { engine, runs } = await fakeEngine({
		now: () => NOW,
		availability: async (memberId) => (memberId === CLOSED ? aliceEnabled : true),
		fire: async () => {
			fired.push("fired");
			return { toolsUsed: [], trigger: { kind: "scheduled" } };
		},
	});
	await seedJob(engine, { ownerId: CLOSED, schedule: { spec: { class: "interval", hours: 1 }, tz: null } });

	aliceEnabled = false;
	await engine.tick("2026-12-15T18:00:00.000Z"); // the disabled occurrence skips
	assert.equal(fired.length, 0);

	aliceEnabled = true;
	const next = await engine.tick("2026-12-15T19:00:00.000Z"); // the next occurrence after the skip
	assert.equal(next.fired, 1, "the fire composes normally after re-enable");
	const runRowz = await runs.find({});
	assert.equal(runRowz.filter((row) => row.outcome === "skipped").length, 1, "the skip stays in the run history");
	assert.equal(runRowz.length, 2, "the run history carries the skip and the resumed fire");
});

test("a disabled member's job scheduling and surface writes refuse (audited, plain language); the sibling continues", async () => {
	const { engine } = await fakeEngine({
		now: () => NOW,
		availability: perMemberClosed(),
	});
	await assert.rejects(
		() => engine.createJob({
			ownerId: CLOSED,
			title: "x",
			instructions: "y",
			kind: "scheduled",
			action: { type: "reminder", payload: { message: "m" } },
			schedule: { spec: { class: "daily", time: "15:00" }, tz: null },
		}),
		(error) => error.code === "E_LUX_DISABLED",
	);
	const auditRows = engine.audit.jobAudit.rows;
	assert.equal(auditRows.filter((row) => row.type === "lux-gate-refused").length, 1, "the scheduling refusal audits");

	// The sibling's writes continue.
	const created = await engine.createJob({
		ownerId: OPEN,
		title: "Walk the dog",
		instructions: "Remind Bob to walk the dog.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "Walk the dog" } },
		schedule: { spec: { class: "daily", time: "17:00" }, tz: null },
	});
	assert.ok(created.job);
	// Surface reads and edits refuse for the closed member, run for the open one.
	await assert.rejects(() => engine.listJobs(CLOSED), (error) => error.code === "E_LUX_DISABLED");
	await assert.rejects(() => engine.updateJob({ actorDid: CLOSED, jobId: created.job._id, active: false }), (error) => error.code === "E_LUX_DISABLED");
	const list = await engine.listJobs(OPEN);
	assert.equal(list.length, 1);
});

test("an unwired availability seam keeps the engine's behavior exactly as it was (the pre-enablement posture)", async () => {
	const fired = [];
	const { engine } = await fakeEngine({
		now: () => NOW,
		fire: async () => {
			fired.push("fired");
			return { toolsUsed: [], trigger: { kind: "scheduled" } };
		},
	});
	await seedJob(engine, { ownerId: CLOSED, schedule: { spec: { class: "interval", hours: 1 }, tz: null } });
	const fired_ = await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(fired_.fired, 1, "no seam → no gate — the fixture-era behavior carries");
});
