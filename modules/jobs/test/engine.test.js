// PORCH-201: the shared job engine — one engine, one collection, one
// scheduler, one run history; the fire path's run records; the completion
// surface; skip-forward and backoff; audit and live events.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeEngine, seedJob, wiredEngine } from "./helpers/fakes.js";

const NOW = "2026-12-15T17:00:00.000Z";

test("ac-1: one engine — the same job document reads identically from both projections of record", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	const job = await seedJob(engine);
	// The drawer list and the Automations read return the identical document.
	const listed = await engine.listJobs("did:porch:alice");
	const read = await engine.getJob({ actorDid: "did:porch:alice", jobId: job._id });
	assert.equal(listed.length, 1);
	assert.equal(listed[0].jobId, read.projection.jobId);
	assert.equal(listed[0].schedule.spec.class, read.projection.schedule.spec.class);
	assert.equal(listed[0].scheduleReadback, read.projection.scheduleReadback);
	// The projections both render the plain language — never a stored copy.
	assert.equal(read.projection.scheduleReadback, "Daily at 3:00 PM");
	// A cross-member reference resolves NOTHING.
	await assert.rejects(
		() => engine.getJob({ actorDid: "did:porch:bob", jobId: job._id }),
		(error) => error.code === "E_JOB_NOT_FOUND",
	);
});

test("ac-1: the engine owns exactly the collections of record — a structural fact the hub asserts again", async () => {
	const engineWrap = await fakeEngine({ now: () => NOW });
	// The engine's collection names are "jobs" and "job_runs" — no second
	// job collection exists (apps/server's contract test asserts the hub's
	// assembled store carries no other).
	assert.ok(engineWrap.engine);
});

test("the structured schedule of record refuses free text and names the missing field at the engine's boundary", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	// A plain-language schedule string is never accepted — nothing re-parses
	// at runtime: the refusals name the structured spec and its field.
	await assert.rejects(
		() => seedJob(engine, { schedule: { spec: "daily at 15:00", tz: null } }),
		(error) => error.code === "E_JOB_SCHEDULE_INVALID"
			&& /never a free-text schedule string/.test(error.message)
			&& error.field === "schedule",
	);
	// A bare string schedule refuses the same way (the envelope is optional).
	await assert.rejects(
		() => seedJob(engine, { schedule: "weekly at 23:00 on fri" }),
		(error) => error.code === "E_JOB_SCHEDULE_INVALID"
			&& /never a free-text schedule string/.test(error.message),
	);
	// The weekly class without its weekday refuses the editor's ruled copy.
	await assert.rejects(
		() => seedJob(engine, { schedule: { spec: { class: "weekly", time: "18:00" }, tz: null } }),
		(error) => error.code === "E_JOB_SCHEDULE_INVALID"
			&& error.message === "Choose a day of the week."
			&& error.field === "schedule.weekday",
	);
	// A one-time already in the past refuses the write with the ruled copy.
	await assert.rejects(
		() => seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T12:00" }, tz: null } }),
		(error) => error.code === "E_JOB_SCHEDULE_INVALID"
			&& error.message === "Pick a time in the future.",
	);
});

test("ac-2: a one-time job fires exactly once and is consumed", async () => {
	const { engine, runs } = await fakeEngine({ now: () => NOW });
	// A one-time already in the past refuses at creation (never fires late),
	// with the ruled copy at its field of record.
	await assert.rejects(
		() => seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-10T13:00" }, tz: null } }),
		(error) => error.code === "E_JOB_SCHEDULE_INVALID"
			&& error.message === "Pick a time in the future."
			&& error.field === "schedule.at",
	);
	// A one-time set within the grace of the 18:00Z beat fires once, then never again.
	const due = await seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T17:59" }, tz: null } });
	const first = await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(first.fired, 1);
	assert.equal((await runs.rows).length, 1);
	const after = await engine.tick("2026-12-15T18:02:00.000Z");
	assert.equal(after.fired, 0);
	const consumed = await engine.jobs.findOne({ _id: due._id });
	assert.ok(consumed.consumedAt, "the one-shot job is consumed on fire");
	assert.equal(consumed.nextRunAt, null);
});

test("ac-2: missed recurring runs skip forward and never burst-fire", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	const job = await seedJob(engine, { schedule: { spec: { class: "daily", time: "15:00" }, tz: null } });
	// The job rides its next future occurrence from creation (Dec 16, 15:00Z).
	// Simulate the missed occurrence: the stored stamp is an occurrence long
	// past the fire grace when the beat lands.
	await engine.jobs.updateOne({ _id: job._id }, { $set: { nextRunAt: "2026-12-15T15:00:00.000Z" } });
	// The 15:00Z occurrence missed its grace by hours: skipped, never fired.
	const tick = await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(tick.fired, 0);
	assert.equal(tick.skipped, 1);
	const updated = await engine.jobs.findOne({ _id: job._id });
	assert.equal(updated.nextRunAt, "2026-12-16T15:00:00.000Z");
	assert.ok(updated.missedAt);
	// The next beat (after the next occurrence) fires ONCE — no catch-up burst.
	const beat = await engine.tick("2026-12-16T15:00:30.000Z");
	assert.equal(beat.fired, 1);
	const history = await engine.runs.find({});
	// The skipped occurrence is a first-class run record of its own; the
	// fired beat's run is distinct (no burst of records, no re-fire).
	assert.equal(history.filter((run) => run.outcome === "skipped-forward").length, 1);
	assert.equal(history.filter((run) => run.outcome === "failure").length, 1);
	// A further tick cannot re-fire the same beat (the claim is consumed once).
	const again = await engine.tick("2026-12-16T15:01:00.000Z");
	assert.equal(again.fired, 0);
});

test("ac-2: a hub resuming across downtime re-derives nextRunAt on its first beat without double-firing", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	const job = await seedJob(engine, { schedule: { spec: { class: "daily", time: "15:00" }, tz: null } });
	// The hub was down for three days: the stored stamp is the Dec 15
	// occurrence, resumed Dec 18. The first beat after start ticks once.
	await engine.jobs.updateOne({ _id: job._id }, { $set: { nextRunAt: "2026-12-15T15:00:00.000Z" } });
	const resumed = await engine.tick("2026-12-18T16:00:00.000Z");
	assert.equal(resumed.fired, 0);
	assert.equal(resumed.skipped, 1);
	const resumedRow = await engine.jobs.findOne({ _id: job._id });
	assert.equal(resumedRow.nextRunAt, "2026-12-19T15:00:00.000Z");
	const history = await engine.runs.find({});
	assert.equal(history.length, 1, "one skip-forward record, never a burst");
});

test("ac-4: the fired turn's run records its non-outcome when no completion verdict arrives", async () => {
	const turns = [];
	const { engine, runs } = await fakeEngine({
		now: () => NOW,
		fire: async (job) => {
			turns.push(job);
			return { toolsUsed: ["home_device_command"], settled: true };
		},
	});
	const job = await seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T17:59" }, tz: null } });
	const beat = await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(beat.fired, 1);
	assert.equal(runs.rows[0].outcome, "non-outcome");
	assert.match(runs.rows[0].log, /without reaching a completion verdict/);
	assert.deepEqual(runs.rows[0].toolsUsed, ["home_device_command"]);
	// The fire carried the job of record (the envelope's provenance).
	assert.equal(turns[0]._id, job._id);
	assert.equal(turns[0].origin.conversationId, null);
});

test("ac-4: the agent's completion surface writes the run's outcome — success and failure both land", async () => {
	const { engine, runs, auditRows } = await fakeEngine({
		now: () => NOW,
		fire: async (job) => {
			await engine.recordCompletion({
				memberId: job.ownerId,
				jobId: job._id,
				outcome: "success",
				log: "Checked the porch lights; still on, notified Brian.",
			});
			return { toolsUsed: ["job_complete"], settled: true };
		},
	});
	const job = await seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T17:59" }, tz: null } });
	await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(runs.rows[0].outcome, "success");
	assert.match(runs.rows[0].log, /porch lights/);
	assert.ok(runs.rows[0].settledAt);
	// The completed verdict is a run audit of record.
	const types = auditRows.map((row) => row.type);
	assert.ok(types.includes("job-run-completed"));
	// A second completion resolves nothing (no open run).
	await assert.rejects(
		() => engine.recordCompletion({ memberId: job.ownerId, jobId: job._id, outcome: "failure" }),
		(error) => error.code === "E_RUN_NOT_FOUND",
	);
});

test("ac-4: the recurring day view renders the per-run completions for the day", async () => {
	const { engine } = await fakeEngine({
		now: () => NOW,
		fire: async (job) => {
			await engine.recordCompletion({ memberId: job.ownerId, jobId: job._id, outcome: "success", log: "done" });
			return { toolsUsed: ["job_complete"], settled: true };
		},
	});
	const job = await seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T17:59" }, tz: null } });
	await engine.tick("2026-12-15T18:00:00.000Z");
	// One fire, one completion, one day key in the job's own timezone.
	const dayView = await engine.listRuns({ actorDid: job.ownerId, jobId: job._id, day: "2026-12-15" });
	assert.equal(dayView.total, 1);
	assert.equal(dayView.runs[0].outcome, "success");
	assert.equal(dayView.runs[0].log, "done");
	assert.equal(dayView.runs[0].dayKey, "2026-12-15");
	const otherDay = await engine.listRuns({ actorDid: job.ownerId, jobId: job._id, day: "2026-12-14" });
	assert.equal(otherDay.total, 0);
});

test("ac-4: both delivery switches off — the silent run still logs", async () => {
	const { engine, runs } = await fakeEngine({
		now: () => NOW,
		fire: async () => ({ toolsUsed: [], settled: true }),
	});
	await seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T17:59" }, tz: null }, delivery: null });
	await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(runs.rows.length, 1, "the run is logged with no delivery config at all");
	assert.equal(runs.rows[0].outcome, "non-outcome");
});

test("PORCH-244 ac-2: delivery enabled later is honored by the next fired run, and earlier runs keep their history and rows", async () => {
	let engineRef = null;
	let notifyCalls = 0;
	const notify = async ({ targetDids }) => { notifyCalls += 1; return { sent: targetDids.length, skipped: 0 }; };
	const { engine, runs } = await wiredEngine({
		now: () => NOW,
		fire: async ({ ownerId, _id }) => {
			await engineRef.recordCompletion({ memberId: ownerId, jobId: _id, outcome: "success", log: "Checked the porch lights; off — nothing sent." });
			return { toolsUsed: ["web_search", "job_complete"] };
		},
		notify,
		resolveNetworkId: async () => "net_1",
	});
	engineRef = engine;
	// Created silent: both delivery switches off. The run settles, delivers
	// nowhere, and its silent decision row is the record.
	const job = await seedJob(engine, {
		ownerId: "did:porch:alice",
		schedule: { spec: { class: "interval", hours: 1 / 60 }, tz: null },
		delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } },
	});
	await engine.tick(job.nextRunAt);
	const firstRun = (await runs.find({}))[0];
	assert.equal(firstRun.outcome, "success");
	assert.deepEqual(firstRun.deliveryResults.map((row) => ({ kind: row.kind, status: row.status })), [{ kind: "none", status: "silent" }]);
	// The member enables Notifications later — the edit persists on the
	// live job doc.
	await engine.updateJob({
		actorDid: job.ownerId,
		jobId: job._id,
		delivery: { notify: { enabled: true, recipients: ["did:porch:bob"] }, channel: { enabled: false } },
	});
	// The next fired run delivers through the resolved path (the resolver
	// re-reads the live job doc at settle); the beat rides the stored
	// post-fire stamp.
	const afterEnable = await engine.jobs.findOne({ _id: job._id });
	await engine.tick(afterEnable.nextRunAt);
	const history = await runs.find({});
	assert.equal(history.length, 2);
	const secondRun = history.find((run) => run._id !== firstRun._id);
	assert.equal(secondRun.outcome, "success");
	assert.deepEqual(secondRun.deliveryResults.map((row) => ({ kind: row.kind, status: row.status })), [{ kind: "notify", status: "delivered" }]);
	assert.equal(notifyCalls, 1);
	// The earlier runs STAY in the run history with their own rows — not
	// only the newly delivered ones.
	const read = await engine.listRuns({ actorDid: job.ownerId, jobId: job._id });
	assert.equal(read.total, 2);
	const storedFirst = read.runs.find((row) => row.runId === firstRun._id);
	assert.equal(storedFirst.log, "Checked the porch lights; off — nothing sent.");
	assert.deepEqual(storedFirst.deliveryResults.map((row) => ({ kind: row.kind, status: row.status })), [{ kind: "none", status: "silent" }]);
});

test("ac-6: a disabled family gate holds the whole beat and refuses creation", async () => {
	const { engine } = await fakeEngine({ now: () => NOW, gates: { enabled: async () => false } });
	await assert.rejects(
		() => seedJob(engine),
		(error) => error.code === "E_JOBS_DISABLED",
	);
	const beat = await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(beat.held, "gate-off");
	assert.equal(beat.fired, 0);
});

test("ac-6: the scheduler's fire claim is consumed once — a resumed beat never double-fires", async () => {
	let fires = 0;
	let release;
	const gate = new Promise((resolve) => { release = resolve; });
	const { engine } = await fakeEngine({
		now: () => NOW,
		fire: async () => {
			fires += 1;
			await gate;
			return { toolsUsed: [], settled: true };
		},
	});
	await seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T17:59" }, tz: null } });
	const first = engine.tick("2026-12-15T18:00:00.000Z");
	await new Promise((resolve) => setTimeout(resolve, 10));
	// A concurrent (post-resume) beat against the same due stamp.
	const second = await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(second.fired, 0, "the second beat lost the unique-id claim race");
	release();
	const firstResult = await first;
	assert.equal(firstResult.fired, 1);
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(fires, 1);
});

test("ac-6: a repeatedly failing job backs off — no retries spam the conversation", async () => {
	const { engine } = await fakeEngine({
		now: () => NOW,
		fire: async () => { throw new Error("provider down"); },
	});
	// A short-cadence recurring job: the backoff ladder must push its next
	// fire forward, never storm the conversation with retries.
	const recurring = await seedJob(engine, { title: "Minute sweep", schedule: { spec: { class: "interval", hours: 1 / 60 }, tz: null } });
	// Make the job due within the grace of the 18:00Z beat (its next slot is
	// 17:01 — long past; an edit re-derives it near the beat).
	await engine.jobs.updateOne({ _id: recurring._id }, { $set: { nextRunAt: "2026-12-15T17:59:30.000Z" } });
	const beatOne = await engine.tick("2026-12-15T18:00:00.000Z");
	assert.equal(beatOne.fired, 1);
	const afterOne = await engine.jobs.findOne({ _id: recurring._id });
	assert.equal(afterOne.backoff.consecutiveFailures, 1);
	// The next fire waits at least the base backoff (5 minutes) past the beat.
	let nextMs = new Date(afterOne.nextRunAt).getTime();
	assert.ok(nextMs - new Date("2026-12-15T18:00:00.000Z").getTime() >= 5 * 60_000 - 1000, `backoff delayed the next run (${afterOne.nextRunAt})`);
	// A second beat against the pushed stamp waits until the backoff clears —
	// the tick before it fires nothing.
	await engine.jobs.updateOne({ _id: recurring._id }, { $set: { nextRunAt: "2026-12-15T18:02:00.000Z" } });
	const heldBeat = await engine.tick("2026-12-15T18:02:00.000Z");
	assert.equal(heldBeat.fired, 0, "backoff until holds the fire");
	// A second failure compounds the ladder.
	await engine.jobs.updateOne({ _id: recurring._id }, { $set: { nextRunAt: "2026-12-15T18:09:30.000Z" } });
	await engine.tick("2026-12-15T18:10:00.000Z");
	const afterTwo = await engine.jobs.findOne({ _id: recurring._id });
	assert.equal(afterTwo.backoff.consecutiveFailures, 2);
	nextMs = new Date(afterTwo.nextRunAt).getTime();
	assert.ok(nextMs - new Date("2026-12-15T18:10:00.000Z").getTime() >= 10 * 60_000 - 1000, `the ladder grew (${afterTwo.nextRunAt})`);
	// The failing beats wrote exactly one failure run each — never spam.
	const history = await engine.runs.find({});
	const failures = history.filter((run) => run.outcome === "failure");
	assert.equal(failures.length, 2);
});

test("ac-6: every lifecycle write and run verdict lands an audit row with attribution", async () => {
	const { engine, auditRows } = await fakeEngine({ now: () => NOW, fire: async () => ({ toolsUsed: [], settled: true }) });
	const job = await seedJob(engine, { via: "schedule-job", createdAgentRefs: ["did:porch:alice"] });
	await engine.updateJob({ actorDid: job.ownerId, jobId: job._id, active: false });
	await engine.updateJob({ actorDid: job.ownerId, jobId: job._id, active: true });
	// The timezone-only edit re-derives the occurrence from the STORED
	// structured spec — never a re-send of the plain-language string.
	await engine.updateJob({ actorDid: job.ownerId, jobId: job._id, schedule: null, timezone: "America/Denver" });
	const zoneRead = await engine.listJobs(job.ownerId);
	assert.equal(zoneRead[0].schedule.tz, "America/Denver");
	assert.deepEqual(zoneRead[0].schedule.spec, { class: "daily", time: "15:00" }, "the stored rule rode the edit unchanged");
	await engine.removeJob({ actorDid: job.ownerId, jobId: job._id });
	const types = auditRows.map((row) => row.type);
	for (const expected of ["job-created", "job-updated", "job-deleted"]) {
		assert.ok(types.includes(expected), expected);
	}
	const created = auditRows.find((row) => row.type === "job-created");
	assert.equal(created.actorIdentityRef, "did:porch:alice");
	assert.equal(created.detail.via, "schedule-job");
});

test("ac-5: job lifecycle and run events ride the injectable live-events seam", async () => {
	const events = [];
	const { engine } = await fakeEngine({
		now: () => NOW,
		emit: (envelope) => events.push(envelope),
		fire: async () => ({ toolsUsed: [], settled: true }),
	});
	const job = await seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T17:59" }, tz: null } });
	await engine.updateJob({ actorDid: job.ownerId, jobId: job._id, title: "Drink more water" });
	await engine.tick("2026-12-15T18:00:00.000Z");
	await engine.removeJob({ actorDid: job.ownerId, jobId: job._id });
	const types = events.map((event) => event.type);
	for (const expected of ["jobs.job.created", "jobs.job.updated", "jobs.run.fired", "jobs.run.settled", "jobs.job.removed"]) {
		assert.ok(types.includes(expected), expected);
	}
	const fired = events.find((event) => event.type === "jobs.run.fired");
	assert.ok(fired.runId && fired.ownerId === "did:porch:alice");
});

test("the event-kind rule fires through the engine's event seam — a scheduled job refuses", async () => {
	const events = [];
	let firedJob = null;
	const { engine } = await fakeEngine({
		now: () => NOW,
		emit: (envelope) => events.push(envelope),
		fire: async (job) => {
			firedJob = job;
			return { toolsUsed: [], settled: true };
		},
	});
	const rule = await engine.createJob({
		ownerId: "did:porch:owner",
		title: "Vehicle entered the driveway",
		instructions: "Look at the last recognition and tell me what the vehicle was.",
		kind: "event",
		action: { type: "agent-check", payload: {} },
		trigger: { type: "recognition", cameraRefs: ["cam_driveway"], class: "vehicle" },
	});
	// A scheduled job cannot fire from the event seam.
	const scheduled = await seedJob(engine);
	await assert.rejects(
		() => engine.fireEvent({ jobId: scheduled._id }),
		(error) => error.code === "E_JOB_BODY",
	);
	await engine.fireEvent({ jobId: rule.job._id, event: { class: "vehicle", at: NOW } });
	assert.equal(firedJob._id, rule.job._id);
	const settled = await engine.runs.find({});
	assert.equal(settled.length, 1);
	assert.equal(settled[0].jobId, rule.job._id);
	// The audit names the event fire.
	const audit = await engine.audit.list({});
	assert.ok(audit.rows.some((row) => row.type === "job-event-fired"));
});

test("the delivery law's shape is validated at the engine boundary", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	await assert.rejects(
		() => seedJob(engine, { title: "x", delivery: { notify: { enabled: true, recipients: [] }, channel: { enabled: false, destination: null } } }),
		(error) => error.code === "E_JOB_BODY",
	);
	await assert.rejects(
		() => seedJob(engine, { title: "x", delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: null } } }),
		(error) => error.code === "E_JOB_BODY",
	);
	const ok = await seedJob(engine, { delivery: { notify: { enabled: true, recipients: ["did:porch:brian"] }, channel: { enabled: true, destination: "timeline" } } });
	assert.equal(ok.delivery.channel.destination, "timeline");
});

// PORCH-242: a destination the write path cannot deliver to never saves.
test("ac-2: the channel destination family validates at the boundary — a conversation ref saves, an unsupported family refuses with the reason named", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	// The conversation family saves under its resolved ref.
	const ok = await seedJob(engine, { delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: "conversation:s000001-abcd1234" } } });
	assert.equal(ok.delivery.channel.destination, "conversation:s000001-abcd1234");
	// A scheme-prefixed ref that names no supported family refuses the
	// write — never stored as option text the delivery path can only fail.
	await assert.rejects(
		() => seedJob(engine, { delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: "chat:somewhere" } } }),
		(error) => error.code === "E_JOB_BODY",
	);
	// The prefix without its conversation id is unsupported (the resolved
	// reference the pickers save always carries it).
	await assert.rejects(
		() => seedJob(engine, { delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: "conversation:" } } }),
		(error) => error.code === "E_JOB_BODY",
	);
	// A legacy bare group id keeps the group family (the shipped shape).
	const group = await seedJob(engine, { delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: "grp_9" } } });
	assert.equal(group.delivery.channel.destination, "grp_9");
});

// PORCH-217 (Brian, Dec 16, 2026): the once class's relative timer form —
// {class:"once", delayMs}. The write materializes nextRunAt = write moment
// + delay (timezone-independent); recovery consumes the materialized
// moment and never re-anchors to write + delay.
test("ac-2: a delayMs write materializes nextRunAt = write moment + delay in the stored schedule (timezone-independent)", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	const created = await seedJob(engine, { schedule: { spec: { class: "once", delayMs: 120_000 }, tz: "Asia/Tokyo" } });
	// 17:00:00Z write + 120000ms = 17:02:00Z — the SAME instant is stored
	// at both schedule levels (the schedule of record and the row's due
	// stamp), regardless of the job's timezone.
	assert.deepEqual(created.schedule.spec, { class: "once", delayMs: 120_000 });
	assert.equal(created.schedule.nextRunAt, "2026-12-15T17:02:00.000Z");
	assert.equal(created.nextRunAt, "2026-12-15T17:02:00.000Z");
	// The engine's own readback of record renders duration style.
	// The write's exact moment rides the engine clock, never a wall clock.
	assert.equal(created.schedule.tz, "Asia/Tokyo", "the delay form is timezone-independent — the zone rides, the anchor never shifts");
	// The pre-save preview vertical resolves the same way through the SAME
	// resolution the scheduler rides.
	const preview = engine.previewSchedule({ schedule: { spec: { class: "once", delayMs: 60_000 } }, timezone: "America/New_York" });
	assert.equal(preview.nextRunAt, "2026-12-15T17:01:00.000Z");
	assert.equal(preview.readback, "Fires in ~1 minute");
});

test("ac-3: a hub restart between write and fire consumes the materialized moment — it never re-anchors, never double-fires", async () => {
	const { fakeEngine: freshEngine } = await import("./helpers/fakes.js");
	const first = await freshEngine({ now: () => NOW });
	const created = await seedJob(first.engine, { schedule: { spec: { class: "once", delayMs: 60_000 }, tz: null } });
	const materialized = "2026-12-15T17:01:00.000Z";
	assert.equal(created.nextRunAt, materialized);
	// The restart: a fresh engine over the SAME job and run history — hub
	// recovery's first beat. If recovery re-anchored, the due stamp would
	// move to restart + delay (17:01:30-ish is the beat, so 17:02:30+) and
	// this very next tick would hold instead of firing.
	const fire = async () => ({ toolsUsed: [] });
	const restarted = await freshEngine({ now: () => "2026-12-15T17:01:30.000Z", fire });
	await restarted.engine.jobs.insertOne(await first.engine.jobs.findOne({ _id: created._id }));
	const beat = await restarted.engine.tick("2026-12-15T17:01:30.000Z");
	assert.equal(beat.fired, 1, "the pending timer fires at its materialized moment across the restart");
	assert.equal(beat.skipped, 0);
	const history = await restarted.engine.runs.find({});
	assert.equal(history.filter((run) => run.outcome === "skipped-forward").length, 0, "a pending timer within the beat's grace is never pushed");
	// The consume law carries: the second beat never re-fires (the
	// one-shot's materialized moment is consumed once — nextRunAt gone).
	const again = await restarted.engine.tick("2026-12-15T17:02:00.000Z");
	assert.equal(again.fired, 0);
	const consumed = await restarted.engine.jobs.findOne({ _id: created._id });
	assert.ok(consumed.consumedAt);
	assert.equal(consumed.nextRunAt, null);
	assert.equal(history.length, 1, "exactly one run of record for the timer");
});

test("ac-3: resume and a timezone-only edit consume the stored materialized moment — never a re-anchor", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	const created = await seedJob(engine, { schedule: { spec: { class: "once", delayMs: 3_600_000 }, tz: null } });
	const materialized = "2026-12-15T18:00:00.000Z";
	assert.equal(created.nextRunAt, materialized);

	// Pause then resume: the pending timer is untouched — resume never
	// re-anchors to resume + delay.
	await engine.updateJob({ actorDid: "did:porch:alice", jobId: created._id, active: false });
	await engine.updateJob({ actorDid: "did:porch:alice", jobId: created._id, active: true });
	const resumed = await engine.jobs.findOne({ _id: created._id });
	assert.equal(resumed.nextRunAt, materialized, "resume keeps the materialized moment");
	assert.equal(resumed.schedule.nextRunAt, materialized, "the stored schedule's stamp stays in step");
	assert.equal(resumed.status, "active");

	// A timezone-only edit re-resolves the stored spec: the MATERIALIZED
	// moment carries over — never edit moment + delay.
	await engine.updateJob({ actorDid: "did:porch:alice", jobId: created._id, timezone: "America/New_York" });
	const updated = await engine.jobs.findOne({ _id: created._id });
	assert.equal(updated.nextRunAt, materialized, "a timezone-only edit keeps the materialized moment");
	assert.equal(updated.schedule.tz, "America/New_York");
	assert.deepEqual(updated.schedule.spec, { class: "once", delayMs: 3_600_000 });

	// An explicit re-schedule IS a fresh write: a new anchor (the edit
	// moment + the duration), the ruled re-arm semantics.
	engine.now = () => "2026-12-15T18:30:00.000Z";
	await engine.updateJob({ actorDid: "did:porch:alice", jobId: created._id, schedule: { spec: { class: "once", delayMs: 60_000 } } });
	const edited = await engine.jobs.findOne({ _id: created._id });
	assert.equal(edited.nextRunAt, "2026-12-15T18:31:00.000Z", "a fresh schedule write re-arms the timer from that write's moment");
});

test("ac-3: a delay timer past its fire grace is a missed run — it skips forward (pauses), never fires late", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	await seedJob(engine, { schedule: { spec: { class: "once", delayMs: 60_000 }, tz: null } });
	// The timer's materialized moment (17:01) is beyond the grace when the
	// 17:10 beat lands: skipped forward as a first-class record — never a
	// late fire, never a re-anchor into the future.
	const tick = await engine.tick("2026-12-15T17:10:00.000Z");
	assert.equal(tick.fired, 0);
	assert.equal(tick.skipped, 1);
	const job = await engine.jobs.findOne({ _id: (await engine.jobs.find({}))[0]._id });
	assert.equal(job.status, "paused", "the once-class missed run consumes the job as paused");
	assert.equal((await engine.runs.find({})).filter((run) => run.outcome === "skipped-forward").length, 1);
});

// PORCH-261: the jobs read's delay-timer face derives from the row's
// own materialized truth — a pending timer reads the time still to run
// (recomputed live from the stored nextRunAt), a consumed one-shot
// reads the consumed fact plainly, and no row ever renders a frozen
// "in ~N minutes" countdown to a moment already past (the bug of
// record: the probe timer kept rendering "in ~5 minutes" on Jobs).
test("the jobs read renders the delay timer from its materialized truth — live pending, consumed, and settled faces", async () => {
	const { engine } = await fakeEngine({ now: () => NOW, fire: async () => ({ toolsUsed: [] }) });
	await seedJob(engine, { schedule: { spec: { class: "once", delayMs: 300_000 }, tz: null } });
	// Pending: the face is the spec's duration — the write just
	// materialized, the remainder IS the duration.
	let read = (await engine.listJobs("did:porch:alice"))[0];
	assert.equal(read.scheduleReadback, "Fires in ~5 minutes");
	// The same pending life read later renders the smaller remainder —
	// one source, the stored nextRunAt, recomputed live per read.
	engine.now = () => "2026-12-15T17:02:45.000Z";
	read = (await engine.listJobs("did:porch:alice"))[0];
	assert.equal(read.scheduleReadback, "Fires in ~2 minutes");
	// The fire consumes the one-shot: the row's face reads the consumed
	// fact plainly — never a countdown to a moment already past.
	const due = new Date(read.nextRunAt).getTime() + 10_000;
	const beat = await engine.tick(new Date(due).toISOString());
	assert.deepEqual(beat, { fired: 1, skipped: 0, deferred: 0, held: null });
	read = (await engine.listJobs("did:porch:alice"))[0];
	assert.ok(read.consumedAt);
	assert.equal(read.scheduleReadback, "Ran once");
	assert.equal(read.schedule.readback, "Ran once", "the nested schedule block rides the same consumed face");
});

test("a settled (missed-skip) delay timer never renders a future countdown on the jobs read", async () => {
	const { engine } = await fakeEngine({ now: () => NOW });
	await seedJob(engine, { schedule: { spec: { class: "once", delayMs: 300_000 }, tz: null } });
	const tick = await engine.tick("2026-12-15T17:10:00.000Z");
	assert.equal(tick.skipped, 1);
	const read = (await engine.listJobs("did:porch:alice"))[0];
	assert.equal(read.status, "paused");
	assert.equal(read.consumedAt, null);
	// No materialized moment and no consumption: the readback reads the
	// timer's spec plainly — never "Fires in" with nothing pending.
	assert.equal(read.scheduleReadback, "One-time timer ~5 minutes");
});

// PORCH-241: the in-flight verification-pass law. A job that fired within
// the fire grace and is still settling is handled evidence — the ~60s
// verification pass reads it pending/deferred, never "the moment passed",
// and the phantom skipped-forward family (a second run for one moment, a
// false missedAt stamp) cannot occur.
const settleGapMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("ac-5: a one-shot's in-flight run stays the one run of record across the ~60s verification pass — no phantom, no miss, and the settle writes the verdict (reported repro pinned)", async () => {
	let releaseFire;
	const turnInFlight = new Promise((resolve) => { releaseFire = resolve; });
	const { engine, runs } = await fakeEngine({
		now: () => NOW,
		fire: async () => {
			await turnInFlight; // the web-work turn settles long after the grace passes
			return { toolsUsed: ["web_search", "web_fetch"] };
		},
	});
	// The report's repro: a one-shot reminder ~2 minutes out with a
	// web-search instruction.
	const job = await seedJob(engine, {
		title: "Mystery Box hunt",
		instructions: "Search the web for today's Mystery Box and report back.",
		schedule: { spec: { class: "once", at: "2026-12-15T17:02" }, tz: null },
	});
	// The on-time fire (scheduled + 5s, inside the grace).
	const first = engine.tick("2026-12-15T17:02:05.000Z");
	await settleGapMs(10);
	// The ~60s verification pass while the turn is still in flight.
	const beat = await engine.tick("2026-12-15T17:03:06.000Z");
	assert.equal(beat.fired, 0, "the occurrence is never re-fired");
	assert.equal(beat.skipped, 0, "an in-flight run is never skipped-forward");
	assert.equal(beat.deferred, 1, "the pass reads the in-flight run as deferred handled evidence");
	// Exactly one run record for the occurrence; the verdict is the
	// settling turn's to write.
	let history = await runs.find({ jobId: job._id });
	assert.equal(history.length, 1);
	assert.equal(history[0].outcome, null);
	// No miss stamp on a fired occurrence, mid-flight or after.
	let row = await engine.jobs.findOne({ _id: job._id });
	assert.equal(row.missedAt, null, "a fired-and-settling occurrence is never marked missed");
	assert.equal(row.nextRunAt, "2026-12-15T17:02:00.000Z", "the stamp still names the fired moment while in flight");
	// The turn settles: the real verdict lands on the one run, the
	// once-class is consumed by its own fire, no miss anywhere.
	releaseFire();
	const firstResult = await first;
	assert.equal(firstResult.fired, 1);
	await settleGapMs(5);
	history = await runs.find({ jobId: job._id });
	assert.equal(history.length, 1);
	assert.equal(history[0].outcome, "non-outcome");
	assert.deepEqual(history[0].toolsUsed, ["web_search", "web_fetch"]);
	assert.ok(history[0].settledAt);
	row = await engine.jobs.findOne({ _id: job._id });
	assert.ok(row.consumedAt, "the one-shot is consumed by its fire's own truth");
	assert.equal(row.nextRunAt, null);
	assert.equal(row.missedAt, null, "no miss stamp rides a fired occurrence");
});

test("ac-2: a recurring job's in-flight occurrence never spawns a phantom skipped-forward second run — the settle advances the schedule", async () => {
	let releaseFire;
	const turnInFlight = new Promise((resolve) => { releaseFire = resolve; });
	const { engine, runs } = await fakeEngine({
		now: () => NOW,
		fire: async () => {
			await turnInFlight;
			return { toolsUsed: [] };
		},
	});
	const job = await seedJob(engine, { schedule: { spec: { class: "daily", time: "15:00" }, tz: null } });
	await engine.jobs.updateOne({ _id: job._id }, { $set: { nextRunAt: "2026-12-15T15:00:00.000Z" } });
	const first = engine.tick("2026-12-15T15:00:04.000Z");
	await settleGapMs(10);
	// The ~60s verification pass: the in-flight run is the handled evidence.
	const beat = await engine.tick("2026-12-15T15:01:05.000Z");
	assert.equal(beat.skipped, 0);
	assert.equal(beat.deferred, 1);
	const history = await runs.find({ jobId: job._id });
	assert.equal(history.length, 1, "one run record for one occurrence");
	const row = await engine.jobs.findOne({ _id: job._id });
	assert.equal(row.missedAt, null);
	assert.equal(row.status, "active", "a settling recurring job never pauses");
	// The settle writes the verdict; the post-fire truth advanced the
	// schedule from the fired beat — the next occurrence fires normally,
	// no phantom record of the first ever appears.
	releaseFire();
	await first;
	await settleGapMs(5);
	const advanced = await engine.jobs.findOne({ _id: job._id });
	assert.equal(advanced.nextRunAt, "2026-12-16T15:00:00.000Z");
	const again = await engine.tick("2026-12-16T15:00:22.000Z");
	assert.equal(again.fired, 1);
	const after = await runs.find({ jobId: job._id });
	assert.equal(after.length, 2, "two occurrences, two run records");
	assert.equal(after.filter((run) => run.outcome === "skipped-forward").length, 0, "no skipped-forward record ever entered the history");
});

test("ac-3: missedAt stays reserved for genuinely unfired moments — the recovery settles a crash-orphaned run as its non-outcome, never a miss", async () => {
	// A never-resolving fire seam stands for the process that died holding
	// the turn: the fired run row stays open forever from its side.
	const { engine, runs } = await fakeEngine({
		now: () => NOW,
		fire: () => new Promise(() => {}),
	});
	// A genuine miss first: no run record exists for the occurrence (the
	// hub was down across the moment) — the carried law stamps exactly it.
	const genuineJob = await seedJob(engine, { title: "Nightly sweep", schedule: { spec: { class: "daily", time: "15:00" }, tz: null } });
	await engine.jobs.updateOne({ _id: genuineJob._id }, { $set: { nextRunAt: "2026-12-15T15:00:00.000Z" } });
	const genuine = await engine.tick("2026-12-15T18:00:12.000Z");
	assert.equal(genuine.skipped, 1, "a moment with no run record rides the missed-run policy");
	assert.equal(genuine.deferred, 0);
	const stamped = await engine.jobs.findOne({ _id: genuineJob._id });
	assert.ok(stamped.missedAt, "the genuinely unfired occurrence is stamped missed");
	// The fired-but-interrupted occurrence: a one-shot fired on time; the
	// process crashed before the turn settled.
	const crashJob = await seedJob(engine, { title: "Interrupted timer", schedule: { spec: { class: "once", at: "2026-12-15T19:05" }, tz: null } });
	const _orphaned = engine.tick("2026-12-15T19:05:03.000Z"); // pends forever — the crash
	await settleGapMs(10);
	// The post-restart verification passes read the orphan as pending
	// evidence — deferred, never a phantom skipped-forward, never a miss.
	const preRecovery = await engine.tick("2026-12-15T19:06:05.000Z");
	assert.equal(preRecovery.deferred, 1);
	assert.equal(preRecovery.skipped, 0);
	// The boot recovery settles the orphan honestly (its non-outcome) and
	// re-derives the schedule from the fired truth: the one-shot is
	// consumed by its verdict, no missedAt anywhere.
	const recovered = await engine.settleCrashOrphans("2026-12-15T20:00:00.000Z");
	assert.equal(recovered.recovered, 1);
	const settled = (await runs.find({ jobId: crashJob._id }))[0];
	assert.equal(settled.outcome, "non-outcome");
	assert.match(settled.log, /restarted.*non-outcome/);
	const row = await engine.jobs.findOne({ _id: crashJob._id });
	assert.ok(row.consumedAt);
	assert.equal(row.nextRunAt, null);
	assert.equal(row.missedAt, null);
	// A later beat finds nothing pending — the occurrence resolved once.
	const post = await engine.tick("2026-12-15T20:01:00.000Z");
	assert.equal(post.fired, 0);
	assert.equal(post.skipped, 0);
	assert.equal(post.deferred, 0);
	assert.equal((await runs.find({ jobId: crashJob._id })).length, 1, "exactly one run record, never a phantom second");
	// The genuine miss's stamp survived the recovery untouched.
	const stillStamped = await engine.jobs.findOne({ _id: genuineJob._id });
	assert.ok(stillStamped.missedAt);
});

test("ac-3: the recovery spares this process's own in-flight fires — only runs created before the boot ride the crash line", async () => {
	const { engine, runs } = await fakeEngine({
		now: () => NOW,
		fire: () => new Promise(() => {}),
	});
	const job = await seedJob(engine, { schedule: { spec: { class: "once", at: "2026-12-15T19:05" }, tz: null } });
	void engine.tick("2026-12-15T19:05:03.000Z");
	await settleGapMs(10);
	// A recovery pass whose boot line precedes the run's createdAt is a
	// pass THIS process is holding — the live turn never qualifies.
	const outcome = await engine.settleCrashOrphans("2026-12-15T19:05:00.000Z");
	assert.equal(outcome.recovered, 0);
	const live = (await runs.find({ jobId: job._id }))[0];
	assert.equal(live.outcome, null, "the live in-flight run stays open for its settle");
});
