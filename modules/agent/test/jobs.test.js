// PORCH-194 → PORCH-201: the scheduled-jobs family at the module level,
// reimplemented over the ONE shared jobs engine (@porchlight/jobs — the
// assembled engine injected as options.jobs). The engine owns the schedule
// grammar, the member-scoped job documents, the run history, the missed-run
// skip-forward law, and the REST vertical (the jobs module carries its own
// tests + server contract tests). What remains agent-side: the gate-off
// existence decision (a disabled family never declares), the job_schedule +
// job_complete registration through the contract + gate composition and
// their member-scoped runs against the engine, the completion surface's
// open-run law, and the fire seam riding the ONE conversation machine
// (the trigger envelope with the fired job's provenance).

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend } from "@porchlight/agent-runtime";
import { createMemoryStore } from "@porchlight/shared";
import { assembleJobsModule, JOBS_DISABLED_COPY, jobProjection } from "@porchlight/jobs";
import { TOOL_CONTRACT_TOOLS } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { createJobsTools } from "../src/tools/jobs-tools.js";

const NOW = () => "2026-12-14T18:00:00.000Z";
// The pinned-hub clock: the hub-assembled tests create reminders whose
// schedule instants land later in the fixture day (17:30Z and 18:30Z) — the
// live clock would read every pinned schedule as past and trip the engine's
// past-time refusal.
const EARLY_NOW = () => "2026-12-14T14:00:00.000Z";

const ADMIN = "did:porch:admin";
const ALICE = "did:porch:alice";

/** A jobs module over its own store whose owner gate defers to the hub's agent gate service (built after assembly — the engine resolves the thunk live). */
function makeJobsSurface({ now = EARLY_NOW, gatesRef = { current: null } } = {}) {
	return assembleJobsModule(createMemoryStore(), {
		now,
		gates: () => gatesRef.current ?? { enabled: async (key) => key === "jobs" },
	});
}

test("the contract descriptors of record name the family tools under the one jobs gate", () => {
	assert.equal(TOOL_CONTRACT_TOOLS.job_schedule.gateKey, "jobs");
	assert.equal(TOOL_CONTRACT_TOOLS.job_complete.gateKey, "jobs");
	assert.equal(TOOL_CONTRACT_TOOLS.job_read.gateKey, "jobs");
	// The completion schema of record: the outcome is success|failure, the log rides.
	assert.deepEqual(TOOL_CONTRACT_TOOLS.job_complete.parameters.properties.outcome.enum, ["success", "failure"]);
});

test("no jobs surface wired → the family never registers (the gate-off existence decision, fail closed)", async () => {
	// The tools' own existence law: null engine → an empty family, nothing
	// declares; a malformed engine refuses rather than half-registers.
	assert.deepEqual(createJobsTools({ jobs: null }), []);
	assert.throws(() => createJobsTools({ jobs: {} }), /engine is required/);

	// The hub assembled without options.jobs declares neither tool.
	const hub = makeAgentHub({ admins: [ADMIN], now: EARLY_NOW });
	const declared = (await hub.mod.toolRegistry.list({ memberId: ALICE })).map((tool) => tool.name);
	assert.equal(declared.includes("job_schedule"), false);
	assert.equal(declared.includes("job_complete"), false);
	assert.equal(declared.includes("job_read"), false);
	assert.equal(hub.mod.jobsSurface, null);
});

test("job_schedule + job_complete register through the contract + gate composition, and job_schedule creates member-scoped jobs on the engine", async () => {
	const gatesRef = { current: null };
	const jobsSurface = makeJobsSurface({ gatesRef });
	const hub = makeAgentHub({ admins: [ADMIN], now: EARLY_NOW, jobs: jobsSurface });
	gatesRef.current = hub.mod.toolGateService;

	// The assembly injected the surface and bound the fire seam to the ONE
	// conversation machine.
	assert.equal(hub.mod.jobsSurface.engine, jobsSurface.engine);
	assert.equal(typeof jobsSurface.engine.start, "function");
	assert.equal(typeof jobsSurface.engine.bindFire, "function");

	const declared = (await hub.mod.toolRegistry.list({ memberId: ALICE })).map((tool) => tool.name);
	assert.equal(declared.includes("job_schedule"), true);
	assert.equal(declared.includes("job_complete"), true);
	assert.equal(declared.includes("job_read"), true);
	const impls = createJobsTools({ jobs: jobsSurface.engine });
	assert.deepEqual(impls.map((impl) => impl.name), ["job_schedule", "job_complete", "job_read"]);

	// A direct call through the gate seam creates an engine job of record,
	// its provenance of record the conversation it was scheduled from
	// (PORCH-194 ac-7 — the tool authority's session). The schedule rides
	// the STRUCTURED recurrence spec of record (PORCH-201).
	const answer = await hub.mod.toolRegistry.execute("job_schedule", {
		kind: "reminder",
		prompt: "Call mom and wish her a happy birthday.",
		schedule: { class: "once", at: "2026-12-14T13:30" },
		timezone: "America/New_York",
	}, { memberId: ALICE, scopes: [], sessionId: "cv_evening" });
	assert.equal(answer?.job?.ownerId, ALICE, "the projection carries the member scope");
	// The engine owns the grammar: wall clock resolved in the member's zone
	// (Dec 14 13:30 EST = 18:30Z).
	assert.equal(answer.job.schedule.tz, "America/New_York");
	assert.equal(answer.job.schedule.spec.class, "once", "the spec of record rides normalized");
	assert.equal(answer.job.schedule.spec.at, "2026-12-14T13:30", "once's at is the wall clock in the job's zone, never an absolute ISO");
	assert.equal(answer.job.nextRunAt, "2026-12-14T18:30:00.000Z");
	assert.equal(answer.job.kind, "scheduled");
	assert.equal(answer.job.action.type, "reminder");
	assert.equal(answer.job.action.payload.message, "Call mom and wish her a happy birthday.");
	// The title of record: the first sentence, trimmed to a panel label.
	assert.equal(answer.job.title, "Call mom and wish her a happy birthday");
	assert.equal(answer.job.instructions, "Call mom and wish her a happy birthday.");
	// The provenance of record rides the tool authority's session.
	assert.equal(answer.job.origin.conversationId, "cv_evening");
	assert.equal(answer.job.origin.via, "schedule-job");
	assert.deepEqual(answer.job.createdAgentRefs, [ALICE]);

	// A recurring ask rides the agent-check action (the engine's kind law).
	const recurring = await hub.mod.toolRegistry.execute("job_schedule", {
		kind: "recurring",
		prompt: "The Friday photo recap runs fresh from the live camera context.",
		schedule: { class: "weekly", weekday: 5, time: "18:00" },
		timezone: "America/New_York",
	}, { memberId: ALICE, scopes: [], sessionId: "cv_evening" });
	assert.equal(recurring.job.action.type, "agent-check");
	assert.equal(recurring.job.schedule.spec.class, "weekly");
	assert.equal(recurring.job.schedule.spec.weekday, 5, "the spec of record carries ONE weekday (multi-day is retired)");
	assert.equal(recurring.job.schedule.spec.time, "18:00");

	// A free-text schedule string is never accepted anywhere (PORCH-201:
	// nothing re-parses at runtime) — the tool refuses naming the structured
	// spec, and schedules nothing.
	const freeText = await hub.mod.toolRegistry.execute("job_schedule", {
		kind: "reminder",
		prompt: "Call mom and wish her a happy birthday.",
		schedule: "2026-12-14T13:30",
		timezone: "America/New_York",
	}, { memberId: ALICE, scopes: [], sessionId: "cv_evening" });
	assert.equal(freeText.refused, true);
	assert.match(freeText.message, /structured recurrence spec/);
	assert.equal(freeText.field, "schedule.class");

	// A reminder fires once — a recurring class refuses at the tool seam.
	const reminderWeekly = await hub.mod.toolRegistry.execute("job_schedule", {
		kind: "reminder",
		prompt: "Call mom.",
		schedule: { class: "weekly", weekday: 5, time: "18:00" },
		timezone: "America/New_York",
	}, { memberId: ALICE, scopes: [], sessionId: "cv_evening" });
	assert.equal(reminderWeekly.refused, true);
	assert.match(reminderWeekly.message, /fires once/);
	assert.equal(reminderWeekly.field, "schedule.class");

	// A recurring job needs a recurrence — a one-time moment schedules a
	// reminder instead (the tool's class law refuses before the engine).
	const recurringOnce = await hub.mod.toolRegistry.execute("job_schedule", {
		kind: "recurring",
		prompt: "Call mom.",
		schedule: { class: "once", at: "2026-12-14T13:30" },
		timezone: "America/New_York",
	}, { memberId: ALICE, scopes: [], sessionId: "cv_evening" });
	assert.equal(recurringOnce.refused, true);
	assert.match(recurringOnce.message, /needs a recurrence/);
	assert.equal(recurringOnce.field, "schedule.class");

	// A past one-time moment refuses with the engine's ruled copy, field
	// named — the agent relays it and asks for a future moment.
	const pastOnce = await hub.mod.toolRegistry.execute("job_schedule", {
		kind: "reminder",
		prompt: "Call mom.",
		schedule: { class: "once", at: "2026-12-13T13:30" },
		timezone: "America/New_York",
	}, { memberId: ALICE, scopes: [], sessionId: "cv_evening" });
	assert.equal(pastOnce.refused, true);
	assert.equal(pastOnce.message, "Pick a time in the future.");
	assert.equal(pastOnce.field, "schedule.at");

	// PORCH-217: "set a timer for 2 minutes" resolves to the delayMs form
	// through the SAME structured-schema seam — the relative timer rides no
	// clock time (the agent never needs to know what time it is), and the
	// write's materialized nextRunAt is write + delay (a timezone question
	// never enters).
	const timer = await hub.mod.toolRegistry.execute("job_schedule", {
		kind: "reminder",
		prompt: "Set a timer for 2 minutes.",
		schedule: { class: "once", delayMs: 120_000 },
		timezone: "America/New_York",
	}, { memberId: ALICE, scopes: [], sessionId: "cv_evening" });
	assert.equal(timer.refused, undefined, "the timer resolves through the schema's delayMs field");
	assert.deepEqual(timer.job.schedule.spec, { class: "once", delayMs: 120_000 });
	assert.equal(timer.job.nextRunAt, "2026-12-14T14:02:00.000Z", "the materialized moment of record (pinned write 14:00:00Z + 120000ms)");
	assert.match(timer.job.scheduleReadback, /Fires in ~2 minutes/, "the readback of record renders duration style, never a fabricated clock time");

	// A timer ask with no duration refuses the write naming the field —
	// the ruled copy ("Give a duration for the timer"); nothing invented.
	const noDuration = await hub.mod.toolRegistry.execute("job_schedule", {
		kind: "reminder",
		prompt: "Set a timer.",
		schedule: { class: "once" },
		timezone: "America/New_York",
	}, { memberId: ALICE, scopes: [], sessionId: "cv_evening" });
	assert.equal(noDuration.refused, true);
	assert.match(noDuration.message, /Give a duration for the timer/);
	assert.equal(noDuration.field, "schedule.delayMs");

	// Member scoping on the engine: a cross-member reference resolves NOTHING.
	await assert.rejects(
		() => jobsSurface.engine.getJob({ actorDid: "did:porch:bob", jobId: answer.job.jobId }),
		(error) => error?.code === "E_JOB_NOT_FOUND",
	);
	assert.equal((await jobsSurface.engine.listJobs("did:porch:bob")).length, 0);

	// The gate-off existence decision, live: the family stops declaring and a
	// direct call refuses plainly (the gate composition refuses at the
	// registry; the engine's own gate law carries the named disabled state).
	await hub.mod.toolGateService.set({ actorDid: ADMIN, toolKey: "jobs", enabled: false });
	const declaredAfter = (await hub.mod.toolRegistry.list({ memberId: ALICE })).map((tool) => tool.name);
	assert.equal(declaredAfter.includes("job_schedule"), false, "the disabled family never advertises");
	await assert.rejects(
		() => hub.mod.toolRegistry.execute("job_schedule", { kind: "reminder", prompt: "x", schedule: { class: "once", at: "2026-12-14T13:30" } }, { memberId: ALICE, scopes: [] }),
		(error) => {
			assert.match(error?.message, /switched off/, "the refusal is in plain language");
			return true;
		},
	);
	await assert.rejects(
		() => jobsSurface.engine.createJob({ ownerId: ALICE, title: "x", instructions: "x", kind: "scheduled", action: { type: "reminder", payload: { message: "x" } }, schedule: { class: "weekly", weekday: 1, time: "09:00" } }),
		(error) => {
			assert.equal(error?.code, "E_JOBS_DISABLED");
			return /switched off/.test(error.message);
		},
	);
	// The refusal stored nothing more (the member's own jobs of record stay:
	// the at-form reminder, the weekly recurrence, and the delayMs timer).
	assert.equal((await jobsSurface.engine.listJobs(ALICE)).length, 3);
	assert.ok(JSON.stringify(JOBS_DISABLED_COPY).includes("owner"));
});

test("job_complete records the open run's verdict; a completion with no open run refuses plainly (E_RUN_NOT_FOUND)", async () => {
	const jobsSurface = makeJobsSurface();
	const engine = jobsSurface.engine;
	const created = await engine.createJob({
		ownerId: ALICE,
		title: "Water the plants",
		instructions: "Check the plants and water the dry ones.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "Water the plants" } },
		schedule: { class: "once", at: "2026-12-14T13:30" },
		timezone: "America/New_York",
	});
	const jobId = created.job._id;

	// No fired turn: nothing carries an open run, the completion refuses.
	await assert.rejects(
		() => engine.recordCompletion({ memberId: ALICE, jobId, outcome: "success", log: "nothing happened" }),
		(error) => {
			assert.equal(error?.code, "E_RUN_NOT_FOUND");
			return /no open verdict/.test(error.message);
		},
	);

	// A fired run claims its row (the engine's own fire path) and leaves the
	// verdict open for the running turn's completion tool.
	await engine.runs.insertOne({
		_id: "run_open-1",
		jobId,
		ownerId: ALICE,
		firedAt: "2026-12-14T18:30:00.000Z",
		outcome: null,
		dayKey: "2026-12-14",
		log: null,
		actorAgentRef: null,
		toolsUsed: [],
		deliveryResults: [],
		createdAt: "2026-12-14T18:30:00.000Z",
	});
	const tool = createJobsTools({ jobs: engine }).find((impl) => impl.name === "job_complete");
	const answer = await tool.run({ jobId, outcome: "success", log: "The dry ones are watered." }, { memberId: ALICE });
	assert.equal(answer.run.jobId, jobId);
	assert.equal(answer.run.outcome, "success");
	assert.equal(answer.run.log, "The dry ones are watered.");
	// The run row of record settled: outcome, log, day.
	const rows = await engine.runs.find({});
	assert.equal(rows.length, 1);
	assert.equal(rows[0].outcome, "success");
	assert.equal(rows[0].dayKey, "2026-12-14");

	// A second verdict has no open run to ride — resolved nothing.
	await assert.rejects(
		() => tool.run({ jobId, outcome: "failure" }, { memberId: ALICE }),
		(error) => error?.code === "E_RUN_NOT_FOUND",
	);
	// And a foreign member's completion resolves NOTHING.
	await assert.rejects(() => tool.run({ jobId, outcome: "success" }, { memberId: "did:porch:bob" }), (error) => error?.code === "E_JOB_NOT_FOUND");
});

test("the missed-run skip-forward law holds on the injected engine — overdue recurring skips forward, an overdue reminder is consumed, a within-grace occurrence fires once", async () => {
	const fires = [];
	const gatesRef = { current: null };
	const jobsSurface = makeJobsSurface({ gatesRef });
	const engine = jobsSurface.engine;
	const hub = makeAgentHub({ admins: [ADMIN], now: EARLY_NOW, jobs: jobsSurface });
	gatesRef.current = hub.mod.toolGateService;
	// The test fire seam of record: the assembly bound the conversation
	// machine; this test rebinds a recorder (the seam is one lazy wire).
	engine.bindFire(async (job) => {
		fires.push(job);
		return {};
	});

	// Seed the same rows the old PORCH-194 laws pinned: a recurring job whose
	// fire time is hours past (the hub was down across it), a one-shot
	// reminder past its time, and a recurring due within the grace.
	await engine.jobs.insertOne({
		_id: "job_down", ownerId: ALICE, title: "recap", instructions: "recap", kind: "scheduled",
		action: { type: "agent-check", payload: { instruction: "recap" } },
		schedule: { tz: "America/New_York", spec: { class: "interval", hours: 1 } },
		trigger: null, delivery: null, origin: { conversationId: null, via: null }, createdAgentRefs: [],
		status: "active", nextRunAt: "2026-12-14T15:00:00.000Z", lastRunAt: "2026-12-14T14:00:00.000Z",
		missedAt: null, consumedAt: null, backoff: { consecutiveFailures: 0, until: null },
		createdAt: NOW(), updatedAt: NOW(),
	});
	await engine.jobs.insertOne({
		_id: "job_late", ownerId: ALICE, title: "call", instructions: "call", kind: "scheduled",
		action: { type: "reminder", payload: { message: "call" } },
		schedule: { tz: "America/New_York", spec: { class: "once", at: "2026-12-14T13:45" } },
		trigger: null, delivery: null, origin: { conversationId: null, via: null }, createdAgentRefs: [],
		status: "active", nextRunAt: "2026-12-14T18:45:00.000Z", lastRunAt: null,
		missedAt: null, consumedAt: null, backoff: { consecutiveFailures: 0, until: null },
		createdAt: NOW(), updatedAt: NOW(),
	});
	await engine.jobs.insertOne({
		_id: "job_soon", ownerId: ALICE, title: "soon", instructions: "soon", kind: "scheduled",
		action: { type: "reminder", payload: { message: "soon" } },
		schedule: { tz: null, spec: { class: "interval", hours: 6 } },
		trigger: null, delivery: null, origin: { conversationId: null, via: null }, createdAgentRefs: [],
		status: "active", nextRunAt: "2026-12-14T17:59:59.000Z", lastRunAt: null,
		missedAt: null, consumedAt: null, backoff: { consecutiveFailures: 0, until: null },
		createdAt: NOW(), updatedAt: NOW(),
	});

	// Zero catch-up fires: the hours-past occurrence rides the missed-run
	// policy; the within-grace one fires at the first tick. The 18:45
	// reminder is still in the future at this beat — it rides the next tick.
	const beat = await engine.tick("2026-12-14T18:00:00.000Z");
	assert.equal(beat.fired, 1);
	assert.equal(beat.skipped, 1);
	assert.deepEqual(fires.map((job) => job._id), ["job_soon"], "exactly one fire, never a burst");

	const postFirst = Object.fromEntries((await engine.jobs.find({})).map((row) => [row._id, row]));
	// The skipped recurring job advances from the resume moment, stamped.
	assert.equal(postFirst.job_down.nextRunAt, "2026-12-14T19:00:00.000Z");
	assert.ok(postFirst.job_down.missedAt, "the skip is stamped on the row");
	assert.equal(postFirst.job_down.status, "active", "a recurring skip never pauses the job");

	// The next beat (inside the grace): the recomputed recurrence fires; the
	// overdue one-shot is consumed as missed — never fired.
	const settled = await engine.tick("2026-12-14T19:00:30.000Z");
	assert.equal(settled.fired, 1, "only job_down's recomputed recurrence fires");
	assert.equal(settled.skipped, 1);
	assert.deepEqual(fires[1]._id, "job_down", "the late beat never burst-fires the skipped occurrences");
	const postSecond = Object.fromEntries((await engine.jobs.find({})).map((row) => [row._id, row]));
	assert.equal(postSecond.job_late.status, "paused", "an overdue one-shot is consumed as missed");
	assert.ok(postSecond.job_late.missedAt);
	assert.equal(fires.some((job) => job._id === "job_late"), false);
});

test("the scheduled fire rides the ONE conversation machine — the trigger envelope carries the job's provenance, and a completion after the turn settles resolves nothing", async () => {
	const jobsSurface = makeJobsSurface();
	const engine = jobsSurface.engine;
	const sawSystem = [];
	const hub = makeAgentHub({
		admins: [ADMIN],
		now: EARLY_NOW,
		jobs: jobsSurface,
		memberBackend: new MapBackend(),
		inferenceProviders: {
			"local-server": {
				name: "stub-local",
				providerClass: "local-server",
				complete: async (call) => {
					sawSystem.push(String(call.messages?.find?.((m) => m.role === "system")?.content ?? ""));
					return { text: "Reminding you: the bins go out tonight.", modelId: call?.modelId };
				},
			},
		},
	});
	const { mod } = hub;
	const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
	await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
	await mod.memberAgentService.create({ actorDid: ALICE, name: "Jarvis" });

	// The conversation the job was scheduled FROM exists on the member's
	// stream (the ac-7 fire lands its reply there — a fire whose originating
	// conversation is gone refuses closed).
	const opening = await mod.conversationService.createConversation(ALICE, {});
	const sid = opening.conversation.id;

	// Job provenance of record: scheduled FROM that conversation —
	// created through the engine exactly as job_schedule creates it.
	const created = await engine.createJob({
		ownerId: ALICE,
		title: "Bins reminder",
		instructions: "Remind Alice the bins go out tonight.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "the bins go out tonight" } },
		schedule: { class: "once", at: "2026-12-14T13:30" },
		timezone: "America/New_York",
		conversationId: sid,
		via: "schedule-job",
		createdAgentRefs: [ALICE],
	});

	// First tick BEFORE the reminder's time: nothing fires.
	const early = await engine.tick("2026-12-14T18:29:00.000Z");
	assert.equal(early.fired, 0);

	// At its time (within the grace): the fire lands the agent turn through
	// the assembly-bound seam, in the job's own timezone instant.
	sawSystem.length = 0;
	const beat = await engine.tick("2026-12-14T18:30:30.000Z");
	assert.equal(beat.fired, 1);
	assert.equal(sawSystem.length, 1, "exactly one composed trigger turn");
	// The envelope of record (PORCH-194 ac-6 + PORCH-201): structured,
	// invisible system context carrying the fired job's provenance — job id,
	// kind, schedule, source — and the engine's fireInstruction of record.
	assert.match(sawSystem[0], /Scheduled-job trigger envelope/);
	assert.match(sawSystem[0], new RegExp(created.job._id));
	assert.match(sawSystem[0], /"jobKind":"scheduled"/);
	assert.match(sawSystem[0], /America\/New_York/);
	assert.match(sawSystem[0], /"class":"once"/, "the fired job's structured spec of record rides the envelope");
	assert.match(sawSystem[0], /"kind":"scheduled-job"/);
	assert.match(sawSystem[0], /The reminder the member scheduled is going off now/);
	assert.match(sawSystem[0], /the bins go out tonight/);

	// The reply landed as the agent's own message in the originating
	// conversation (ac-7), never as a member entry carrying the instruction.
	const page = await mod.conversationService.conversationEntries(ALICE, sid, {});
	assert.deepEqual(
		page.entries.map((entry) => entry.role),
		["agent"],
		"no member entry ever carries the trigger",
	);
	assert.match(String(page.entries[0]?.text ?? ""), /bins go out tonight/, "the agent's own reply is in the conversation it was scheduled from");

	const runRows = await engine.runs.find({});
	assert.equal(runRows.length, 1, "the fire claimed its run row");
	assert.equal(runRows[0].outcome, "non-outcome", "the settled turn logs its honest non-outcome (the stub agent never completed)");
	assert.equal(runRows[0].dayKey, "2026-12-14", "the run's day rides the job's timezone");

	// After the fired turn settles, there is NO open run to record: a late
	// completion resolves nothing (E_RUN_NOT_FOUND) — the completion surface
	// rides only the fired turn itself.
	const tool = createJobsTools({ jobs: engine }).find((impl) => impl.name === "job_complete");
	await assert.rejects(
		() => tool.run({ jobId: created.job._id, outcome: "success", log: "Reminder delivered." }, { memberId: ALICE }),
		(error) => {
			assert.equal(error?.code, "E_RUN_NOT_FOUND");
			return /no open verdict/.test(error.message);
		},
	);
});

test("the engine carries the family's fire-structure laws the old module owns (fireComposition superseded by fireInstruction)", async () => {
	// The fire path of record: per-action-kind work instructions (the carried
	// old laws), importable from the shared engine — the agent module never
	// re-implements composition.
	const { fireInstruction } = await import("@porchlight/jobs");
	const reminder = fireInstruction({ action: { type: "reminder", payload: { message: "bins" } } });
	assert.match(reminder, /Deliver it to the member plainly/);
	assert.match(reminder, /bins/);
	const agentCheck = fireInstruction({ action: { type: "agent-check", payload: { instruction: "recap" } }, instructions: "recap" });
	assert.match(agentCheck, /Your scheduled job is running now/);
	// The projection of record rides the shared module too (one projection
	// for every watching surface — never a second shape).
	const projection = jobProjection({ _id: "job_x", ownerId: ALICE, kind: "scheduled", status: "active", createdAt: NOW() });
	assert.equal(projection.jobId, "job_x");
	assert.equal(projection.active, true);
});

// PORCH-216: the read half of the family — job_read over the engine's own
// GET verticals (the same reads the Jobs drawer serves), member-scoped
// exactly, one audited row per executed read, live engine truth never memory.
test("job_read lists ONLY the acting member's jobs with title, readback, status, and next run (PORCH-216 ac-1)", async () => {
	const jobsSurface = makeJobsSurface();
	const engine = jobsSurface.engine;
	const bob = "did:porch:bob";
	const aliceJob = await engine.createJob({
		ownerId: ALICE,
		title: "Drink water",
		instructions: "Remind Alice to drink water.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "Drink water." } },
		schedule: { spec: { class: "daily", time: "15:00" }, tz: "America/New_York" },
		via: "schedule-job",
	});
	const bobJob = await engine.createJob({
		ownerId: bob,
		title: "Bob's walk",
		instructions: "Walk the dog.",
		kind: "scheduled",
		action: { type: "agent-check", payload: { instruction: "Walk the dog." } },
		schedule: { spec: { class: "weekly", weekday: 0, time: "09:00" }, tz: "America/New_York" },
		via: "schedule-job",
	});

	const tool = createJobsTools({ jobs: engine }).find((impl) => impl.name === "job_read");
	const listed = await tool.run({}, { memberId: ALICE });
	// Member-scoped exactly: one job, the member's own — a foreign job never
	// resolves on another member's list.
	assert.deepEqual(listed.jobs.map((job) => job.jobId), [aliceJob.job._id]);
	assert.equal(listed.jobs[0].title, "Drink water");
	assert.equal(listed.jobs[0].status, "active");
	assert.equal(listed.jobs[0].nextRunAt, "2026-12-14T20:00:00.000Z", "the next run resolves in the job's own timezone");
	assert.match(listed.jobs[0].scheduleReadback, /Daily at 3:00 PM/, "the plain-language readback rides the entry");
	// The same reads the Jobs drawer serves: the read mirrors the engine's
	// own GET vertical byte for byte — the wrapper adds no projection of its
	// own (no second shape anywhere).
	assert.deepEqual(listed.jobs, await engine.listJobs(ALICE));

	const bobListed = await tool.run({}, { memberId: bob });
	assert.deepEqual(bobListed.jobs.map((job) => job.jobId), [bobJob.job._id], "a second member's list carries their own job only");
	assert.equal(bobListed.jobs[0].ownerId, bob);

	// The refusal edge in the list direction: a member whose engine carries
	// none of their jobs reads an honest empty list (nothing invented).
	const strangerListed = await tool.run({}, { memberId: "did:porch:stranger" });
	assert.deepEqual(strangerListed.jobs, []);
});

test("job_read reads the full contract and the run history of a member's own job; a foreign jobId resolves nothing (PORCH-216 ac-2)", async () => {
	const jobsSurface = makeJobsSurface();
	const engine = jobsSurface.engine;
	const bob = "did:porch:bob";
	const created = await engine.createJob({
		ownerId: ALICE,
		title: "Photo recap",
		instructions: "Compose the Friday photo recap.",
		kind: "scheduled",
		action: { type: "agent-check", payload: { instruction: "Compose the Friday photo recap." } },
		schedule: { spec: { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" }, tz: "America/New_York" },
		delivery: { notify: { enabled: true, recipients: [ALICE] }, channel: { enabled: false, destination: null } },
		conversationId: "cv_evening",
		via: "schedule-job",
	});
	const bobJob = (await engine.createJob({
		ownerId: bob,
		title: "Bob's check",
		instructions: "Check the porch light.",
		kind: "scheduled",
		action: { type: "agent-check", payload: { instruction: "Check the porch light." } },
		schedule: { spec: { class: "daily", time: "23:00" }, tz: null },
		via: "schedule-job",
	})).job;
	// The run history of record: every outcome class renders, failures
	// first-class alongside the plain verdicts and the non-outcome.
	await engine.runs.insertOne({ _id: "run_seed_success", jobId: created.job._id, ownerId: ALICE, firedAt: NOW(), outcome: "success", dayKey: "2026-12-14", log: "Recap composed.", toolsUsed: ["job_complete"], actorAgentRef: ALICE, deliveryResults: [], createdAt: NOW() });
	await engine.runs.insertOne({ _id: "run_seed_failure", jobId: created.job._id, ownerId: ALICE, firedAt: NOW(), outcome: "failure", dayKey: "2026-12-14", log: "The camera was down.", toolsUsed: [], actorAgentRef: ALICE, deliveryResults: [], createdAt: NOW() });
	await engine.runs.insertOne({ _id: "run_seed_skipped", jobId: created.job._id, ownerId: ALICE, firedAt: NOW(), outcome: "skipped-forward", dayKey: "2026-12-14", log: null, toolsUsed: [], actorAgentRef: ALICE, deliveryResults: [], createdAt: NOW() });
	await engine.runs.insertOne({ _id: "run_seed_nonout", jobId: created.job._id, ownerId: ALICE, firedAt: NOW(), outcome: "non-outcome", dayKey: "2026-12-14", log: null, toolsUsed: [], actorAgentRef: ALICE, deliveryResults: [], createdAt: NOW() });

	const tool = createJobsTools({ jobs: engine }).find((impl) => impl.name === "job_read");
	const read = await tool.run({ jobId: created.job._id }, { memberId: ALICE });
	// The full contract of record: title, instructions, the STRUCTURED spec,
	// the action, the delivery config, the status, and the provenance.
	assert.equal(read.job.jobId, created.job._id);
	assert.equal(read.job.title, "Photo recap");
	assert.equal(read.job.instructions, "Compose the Friday photo recap.");
	assert.deepEqual(read.job.schedule.spec, { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" });
	assert.equal(read.job.schedule.tz, "America/New_York");
	assert.equal(read.job.action.type, "agent-check");
	assert.equal(read.job.status, "active");
	assert.equal(read.job.origin.via, "schedule-job");
	assert.equal(read.job.origin.conversationId, "cv_evening");
	assert.ok(read.job.delivery != null && read.job.delivery.notify?.enabled === true, "the delivery config rides the contract");
	// The run history: the fired runs with their outcomes.
	assert.equal(read.runCount, 4);
	assert.deepEqual(read.runs.map((run) => run.outcome).sort(), ["failure", "non-outcome", "skipped-forward", "success"], "every outcome class of record reads, failures first-class");
	assert.equal(read.runs.find((run) => run.runId === "run_seed_success").log, "Recap composed.");

	// A foreign jobId (another member's real job) resolves NOTHING, never
	// another member's job — the refusal is plain and invents no contract.
	const foreign = await tool.run({ jobId: bobJob._id }, { memberId: ALICE });
	assert.equal(foreign.refused, true);
	assert.match(foreign.message, /not on your jobs list/);
	assert.equal(foreign.job, undefined, "no contract shape rides a refused read");
	assert.equal(JSON.stringify(foreign).includes("porch light"), false, "nothing of the other member's job leaks");
});

test("job_read rides the engine's own reads — one audited row per executed read, never a parallel path (PORCH-216 ac-3)", async () => {
	const jobsSurface = makeJobsSurface();
	const engine = jobsSurface.engine;
	const created = await engine.createJob({
		ownerId: ALICE,
		title: "Drink water",
		instructions: "Remind Alice to drink water.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "Drink water." } },
		schedule: { spec: { class: "daily", time: "15:00" }, tz: "America/New_York" },
		via: "schedule-job",
	});
	const tool = createJobsTools({ jobs: engine }).find((impl) => impl.name === "job_read");

	// Three executed reads: the list vertical, the contract+runs vertical,
	// and a refused foreign read — each lands EXACTLY ONE audited row, and
	// nothing else on the trail invents one.
	await tool.run({}, { memberId: ALICE });
	await tool.run({ jobId: created.job._id }, { memberId: ALICE });
	await tool.run({ jobId: "job_nope" }, { memberId: ALICE });
	let readRows = (await jobsSurface.audit.list()).rows.filter((row) => row.type === "job-read");
	assert.equal(readRows.length, 3, "exactly one audit row per executed read");
	assert.ok(readRows.every((row) => row.actorIdentityRef === ALICE), "every read carries the acting member's attribution");
	assert.deepEqual(readRows.map((row) => row.detail.vertical).sort(), ["contract+runs", "contract+runs", "list"]);
	assert.equal(readRows.find((row) => row.detail.vertical === "contract+runs" && row.detail.jobId === created.job._id) != null, true, "the contract read logs the job it served");
	assert.equal(readRows.find((row) => row.detail.vertical === "list").detail.jobs >= 1, true, "the list read logs what it served");

	// The wrapper adds no second shape: the tool's list is byte-for-byte the
	// engine's own GET vertical the Jobs drawer serves.
	const listed = await tool.run({}, { memberId: ALICE });
	assert.deepEqual(listed.jobs, await engine.listJobs(ALICE));

	// The engine's GET verticals themselves carry no read rows — the audited
	// row belongs to the agent-side read seam, not the drawer's own reads.
	const direct = await engine.listJobs(ALICE);
	readRows = (await jobsSurface.audit.list()).rows.filter((row) => row.type === "job-read");
	assert.equal(readRows.length, 4, "only the tool reads audit (the fourth read is this verification read)");
	assert.equal(direct.length, 1);
});

test("job_read composes the jobs owner gate at the seam — a disabled family never declares and a direct call refuses (PORCH-216 ac-3)", async () => {
	const gatesRef = { current: null };
	const jobsSurface = makeJobsSurface({ gatesRef });
	const hub = makeAgentHub({ admins: [ADMIN], now: EARLY_NOW, jobs: jobsSurface });
	gatesRef.current = hub.mod.toolGateService;

	assert.equal((await hub.mod.toolRegistry.list({ memberId: ALICE })).map((tool) => tool.name).includes("job_read"), true, "the family declares under the gate");

	// The owner's gate flips off: the family stops declaring, and a direct
	// call at the registry seam refuses in plain language (the gate seam is
	// family-agnostic — job_read composes exactly like job_schedule).
	await hub.mod.toolGateService.set({ actorDid: ADMIN, toolKey: "jobs", enabled: false });
	const declaredAfter = (await hub.mod.toolRegistry.list({ memberId: ALICE })).map((tool) => tool.name);
	assert.equal(declaredAfter.includes("job_read"), false, "the disabled family never advertises the read");
	await assert.rejects(
		() => hub.mod.toolRegistry.execute("job_read", {}, { memberId: ALICE, scopes: [] }),
		(error) => {
			assert.match(error?.message, /switched off/, "the refusal is in plain language");
			return true;
		},
	);
});

test("job_read returns the engine's live truth — a job edited mid-life reads its current contract (PORCH-216 ac-4)", async () => {
	const jobsSurface = makeJobsSurface();
	const engine = jobsSurface.engine;
	const created = await engine.createJob({
		ownerId: ALICE,
		title: "Drink water",
		instructions: "Remind Alice to drink water.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "Drink water." } },
		schedule: { spec: { class: "daily", time: "15:00" }, tz: "America/New_York" },
		via: "schedule-job",
	});
	const tool = createJobsTools({ jobs: engine }).find((impl) => impl.name === "job_read");

	const before = await tool.run({ jobId: created.job._id }, { memberId: ALICE });
	assert.equal(before.job.title, "Drink water");

	// The member edits their job mid-life through their ruled surface; the
	// next read serves the CURRENT contract, never a stale copy.
	await engine.updateJob({ actorDid: ALICE, jobId: created.job._id, title: "Drink water hourly", schedule: { spec: { class: "interval", hours: 1 }, tz: "America/New_York" } });
	const after = await tool.run({ jobId: created.job._id }, { memberId: ALICE });
	assert.equal(after.job.title, "Drink water hourly");
	assert.deepEqual(after.job.schedule.spec, { class: "interval", hours: 1 });
	assert.match(after.job.scheduleReadback, /Every 1 hours/);
});
