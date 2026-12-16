// PORCH-201: the jobs module's REST vertical — the mounted /api/jobs
// surface, member-scoped throughout: a device-bound token reads and
// manages the member's own jobs; a cross-member reference resolves
// NOTHING (a 404, never 200); the run history is readable per job and
// per day.

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createJobsApiRouter } from "../src/routes.js";
import { JobsController } from "../src/controllers/jobs.controller.js";
import { fakeCollection } from "./helpers/fakes.js";
import { JobsAuditService } from "../src/services/audit.service.js";
import { jobProjection } from "../src/services/projection.js";

const NOW = "2026-12-15T17:00:00.000Z";
const ALICE = "did:porch:alice";

const sessions = new Map([
	["tok-alice", { did: ALICE }],
	["tok-bob", { did: "did:porch:bob" }],
]);

function makeApp(engine) {
	const controllers = { jobs: new JobsController({ engine, verifySession: async (token) => sessions.get(token) ?? null }) };
	const app = express();
	app.use(express.json());
	app.use(createJobsApiRouter(controllers));
	return app;
}

function start(app) {
	const server = app.listen(0);
	return new Promise((resolve) => server.on("listening", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

async function call(base, path, { method = "GET", token = "tok-alice", body = null } = {}) {
	const response = await fetch(`${base}${path}`, {
		method,
		headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
	return { status: response.status, json: await response.json().catch(() => null) };
}

function makeModule({ gates = null } = {}) {
	const jobAudit = fakeCollection();
	const audit = new JobsAuditService(jobAudit, () => NOW);
	const jobs = fakeCollection();
	const runs = fakeCollection();
	return import("../src/services/jobs-engine.service.js").then((mod) => {
		const engine = new mod.JobEngineService({
			jobs, runs, audit,
			gates: gates ?? { enabled: async (key) => key === "jobs" },
			now: () => NOW,
		});
		return { engine, jobs, runs, auditRows: jobAudit.rows };
	});
}

test("ac-1 + ac-6: the REST vertical serves the member's own jobs through the ONE engine", async () => {
	const { engine } = await makeModule();
	const app = makeApp(engine);
	const { server, url } = await start(app);
	try {
		// The creation write (the drawer's new-job affordance).
		const created = await call(url, "/jobs", {
			method: "POST",
			body: { title: "Drink water", instructions: "Remind Alice.", action: "reminder", schedule: { class: "once", at: "2026-12-20T14:38" }, timezone: "America/Chicago" },
		});
		assert.equal(created.status, 200);
		const jobId = created.json.job.jobId;
		assert.equal(created.json.job.title, "Drink water");
		assert.equal(created.json.job.timezone, "America/Chicago");
		assert.equal(created.json.job.scheduleReadback, "Dec 20 at 2:38 PM");

		// The list read: member-scoped.
		const listed = await call(url, "/jobs");
		assert.equal(listed.status, 200);
		assert.equal(listed.json.jobs.length, 1);

		// The management write: pause and resume.
		const paused = await call(url, `/jobs/${jobId}`, { method: "PUT", body: { active: false } });
		assert.equal(paused.status, 200);
		assert.equal(paused.json.job.status, "paused");
		const resumed = await call(url, `/jobs/${jobId}`, { method: "PUT", body: { active: true } });
		assert.equal(resumed.status, 200);
		assert.equal(resumed.json.job.status, "active");

		// The run-history read (empty until a fire) — the one history both surfaces read.
		const runsRead = await call(url, `/jobs/${jobId}/runs`);
		assert.equal(runsRead.status, 200);
		assert.equal(runsRead.json.total, 0);

		// A cross-member reference resolves NOTHING.
		const foreign = await call(url, `/jobs/${jobId}`, { token: "tok-bob" });
		assert.equal(foreign.status, 404);
		const foreignRuns = await call(url, `/jobs/${jobId}/runs`, { token: "tok-bob" });
		assert.equal(foreignRuns.status, 404);

		// Unauthenticated reads resolve nothing (401, plain language).
		const anon = await call(url, "/jobs", { token: null });
		assert.equal(anon.status, 401);

		// The schedule refusals of record render plain-language 400s with
		// the code riding the body (the structured schedule never reads a
		// free-text string, and every missing field names itself).
		const badSchedule = await call(url, "/jobs", {
			method: "POST",
			body: { title: "x", instructions: "y", action: "reminder", schedule: { class: "interval", hours: -3 }, timezone: "America/Chicago" },
		});
		assert.equal(badSchedule.status, 400);
		assert.equal(badSchedule.json.code, "E_JOB_SCHEDULE_INVALID");
		assert.ok(badSchedule.json.error.includes("Choose how many hours"));
		// A plain-language schedule STRING never re-parses: the typed refusal
		// of the structured-schedule ruling, with its field of record.
		const stringSchedule = await call(url, "/jobs", {
			method: "POST",
			body: { title: "x", instructions: "y", action: "reminder", schedule: "daily at 09:30", timezone: "America/Chicago" },
		});
		assert.equal(stringSchedule.status, 400);
		assert.equal(stringSchedule.json.code, "E_JOB_SCHEDULE_INVALID");
		assert.match(stringSchedule.json.error, /never a free-text schedule string/);
		// The weekly class without its weekday refuses the editor's ruled copy.
		const missingWeekday = await call(url, "/jobs", {
			method: "POST",
			body: { title: "x", instructions: "y", action: "reminder", schedule: { class: "weekly", time: "18:00" }, timezone: "America/Chicago" },
		});
		assert.equal(missingWeekday.status, 400);
		assert.equal(missingWeekday.json.code, "E_JOB_SCHEDULE_INVALID");
		assert.equal(missingWeekday.json.error, "Choose a day of the week.");
		// A one-time already in the past refuses the write with the ruled copy.
		const pastOnce = await call(url, "/jobs", {
			method: "POST",
			body: { title: "x", instructions: "y", action: "reminder", schedule: { class: "once", at: "2026-12-10T13:00" }, timezone: "America/Chicago" },
		});
		assert.equal(pastOnce.status, 400);
		assert.equal(pastOnce.json.code, "E_JOB_SCHEDULE_INVALID");
		assert.equal(pastOnce.json.error, "Pick a time in the future.");

		// The delete of record.
		const deleted = await call(url, `/jobs/${jobId}`, { method: "DELETE" });
		assert.equal(deleted.status, 200);
		const after = await call(url, "/jobs");
		assert.equal(after.json.jobs.length, 0);
	} finally {
		server.close();
	}
});

test("PORCH-202: the editor's pre-save preview is the engine's own resolution — the readback + next run of the draft spec, refusals naming their field on the body", async () => {
	const { engine } = await makeModule();
	const app = makeApp(engine);
	const { server, url } = await start(app);
	try {
		// The monthly ordinal path (Fourth → Sunday → 11:00 PM) resolves the
		// engine's canonical readback and the concrete next occurrence in
		// the draft's zone.
		const monthly = await call(url, "/jobs/schedule-preview", {
			method: "POST",
			body: { schedule: { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" }, timezone: "America/Chicago" },
		});
		assert.equal(monthly.status, 200);
		assert.equal(monthly.json.schedule.tz, "America/Chicago");
		assert.deepEqual(monthly.json.schedule.spec, { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" });
		assert.equal(monthly.json.schedule.readback, "The fourth Sunday of each month at 23:00", "the engine's own readback — one source, never a client-side mirror");
		assert.match(monthly.json.schedule.nextRunAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);

		// A refusal names its field on the body so the editor renders the
		// refusal AT the control.
		const missingWeekday = await call(url, "/jobs/schedule-preview", {
			method: "POST",
			body: { schedule: { class: "weekly", time: "18:00" }, timezone: "America/Chicago" },
		});
		assert.equal(missingWeekday.status, 400);
		assert.equal(missingWeekday.json.code, "E_JOB_SCHEDULE_INVALID");
		assert.equal(missingWeekday.json.field, "schedule.weekday");
		assert.equal(missingWeekday.json.error, "Choose a day of the week.");
		const pastOnce = await call(url, "/jobs/schedule-preview", {
			method: "POST",
			body: { schedule: { class: "once", at: "2026-12-10T13:00" }, timezone: "America/Chicago" },
		});
		assert.equal(pastOnce.status, 400);
		assert.equal(pastOnce.json.field, "schedule.at");
		assert.equal(pastOnce.json.error, "Pick a time in the future.");
		const freeText = await call(url, "/jobs/schedule-preview", {
			method: "POST",
			body: { schedule: "daily at 09:30", timezone: "America/Chicago" },
		});
		assert.equal(freeText.status, 400);
		assert.equal(freeText.json.field, "schedule");
		assert.match(freeText.json.error, /never a free-text schedule string/);

		// Unauthenticated nothing resolves — every route rides the same
		// member scope.
		const anon = await call(url, "/jobs/schedule-preview", { method: "POST", token: null, body: { schedule: { class: "daily", time: "09:30" } } });
		assert.equal(anon.status, 401);

		// A valid create still refuses the missing-field shape the same way,
		// at the field (the create write carries the field on the body too).
		const createRefused = await call(url, "/jobs", {
			method: "POST",
			body: { title: "x", instructions: "y", action: "reminder", schedule: { class: "weekly", time: "18:00" }, timezone: "America/Chicago" },
		});
		assert.equal(createRefused.status, 400);
		assert.equal(createRefused.json.field, "schedule.weekday");
	} finally {
		server.close();
	}
});

test("the REST layer owns zero domain logic — the engine answers everything", async () => {
	// Structural fact of the mount: the router wires controller methods only.
	const { engine } = await makeModule();
	const controllers = { jobs: new JobsController({ engine, verifySession: async () => ({ did: ALICE }) }) };
	const router = createJobsApiRouter(controllers);
	assert.ok(router);
	// And the projections the routes return are the engine's own.
	const job = await engine.createJob({
		ownerId: ALICE, title: "t", instructions: "i",
		kind: "scheduled", action: { type: "reminder", payload: { message: "m" } },
		schedule: { spec: { class: "daily", time: "09:30" }, tz: null },
	});
	const projection = jobProjection(job.job);
	assert.equal(projection.scheduleReadback, "Daily at 9:30 AM");
});
