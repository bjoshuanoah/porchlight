// Fixture tests for the migration runner's fourth versioned step — the
// phantom-run remediation (PORCH-241, the in-flight verification-pass
// bug's data passenger). Pinned against a fixture hub carrying the
// report's evidence: the phantom skipped-forward runs whose firedAt
// landed inside the real run's fire-to-settle window (retired), the
// false missedAt stamps those phantoms produced (cleared), the genuinely
// missed occurrence's honest skip-forward record and stamp (kept), the
// consumed one-shot's stale past nextRunAt (normalized, beside the
// rescheduled future one that stays), and the idempotent re-run (reads
// the settled state, writes nothing).
import { test } from "node:test";
import assert from "node:assert/strict";
import { MigrationRunner, type MigrationStore } from "../src/services/migration.service.js";
import { JOBS_PHANTOM_REMEDIATION_V4, JOBS_PHANTOM_REMEDIATION_VERSION } from "../src/services/migrations/jobs-phantom-remediation.migration.js";
import { fakeMigrationStore, type Row } from "./helpers/migration-store.js";

/** One run record of the report's evidence shape. */
function run(overrides: Row & { _id: string; jobId: string; firedAt: string }): Row {
	return {
		ownerId: "did:porchlight:member-1",
		outcome: null,
		dayKey: "2026-12-17",
		log: null,
		toolsUsed: [],
		deliveryResults: [],
		...overrides,
	};
}

/** One job row of the report's evidence shape. */
function job(overrides: Row & { _id: string }): Row {
	return {
		ownerId: "did:porchlight:member-1",
		kind: "scheduled",
		status: "active",
		title: "A job of record",
		schedule: { tz: "America/Chicago", spec: { class: "daily", time: "09:00" }, nextRunAt: "2026-12-18T15:00:00.000Z" },
		nextRunAt: "2026-12-18T15:00:00.000Z",
		missedAt: null,
		consumedAt: null,
		lastRunAt: null,
		createdAt: "2026-12-14T10:00:00.000Z",
		updatedAt: "2026-12-14T10:00:00.000Z",
		...overrides,
	};
}

/** The fixture hub: every artifact class the report recorded, beside the
 * honest records the corrected law must preserve. */
function phantomFixtureHub(): Record<string, Row[]> {
	return {
		jobs: [
			// The 9 AM morning report: real run settled 15:01:25; the phantom's
			// firedAt (15:01:04) lands inside the window; missedAt stamped
			// with the phantom's own instant.
			job({
				_id: "job_morning-report",
				title: "9 AM morning report",
				missedAt: "2026-12-17T15:01:04.618Z",
				lastRunAt: "2026-12-17T15:00:04.616Z",
			}),
			// The 2 PM Mystery Box: real web-work run (toolsUsed nonempty),
			// settled 20:01:50; phantom at 20:01:05; missedAt stamped.
			job({
				_id: "job_mystery-box",
				title: "2 PM Mystery Box",
				missedAt: "2026-12-16T20:01:05.622Z",
				lastRunAt: "2026-12-16T20:00:05.617Z",
			}),
			// A genuinely missed occurrence: the hub was truly down across
			// the moment; the skip-forward record lands with no settled
			// sibling spanning it, and the stamp is the honest one of record.
			job({
				_id: "job_genuine-miss",
				title: "The nightly sweep",
				missedAt: "2026-12-16T12:30:00.000Z",
			}),
			// A consumed one-shot whose stale next run still names a past
			// moment (and whose phantom — like its window — already sits
			// outside any settled sibling: the stamp is its own skip's).
			job({
				_id: "job_stale-once",
				title: "The delivery test",
				status: "paused",
				schedule: { tz: "America/Chicago", spec: { class: "once", at: "2026-12-16T22:00" }, nextRunAt: null },
				nextRunAt: "2026-12-17T04:00:00.000Z",
				missedAt: "2026-12-17T04:01:00.337Z",
				consumedAt: "2026-12-17T04:00:00.329Z",
			}),
			// A consumed one-shot RESCHEDULED to the future: the engine owns
			// that next run — the normalization never touches it.
			job({
				_id: "job_rescheduled-once",
				title: "The rescheduled timer",
				status: "active",
				schedule: { tz: null, spec: { class: "once", at: "2027-01-05T09:00" }, nextRunAt: "2027-01-05T15:00:00.000Z" },
				nextRunAt: "2027-01-05T15:00:00.000Z",
				consumedAt: "2026-12-17T04:00:00.329Z",
			}),
		],
		job_runs: [
			run({ _id: "run_morning-real", jobId: "job_morning-report", firedAt: "2026-12-17T15:00:04.616Z", outcome: "non-outcome", settledAt: "2026-12-17T15:01:25.433Z", createdAt: "2026-12-17T15:00:04.616Z" }),
			run({ _id: "run_morning-phantom", jobId: "job_morning-report", firedAt: "2026-12-17T15:01:04.618Z", outcome: "skipped-forward" }),
			run({ _id: "run_mystery-real", jobId: "job_mystery-box", firedAt: "2026-12-16T20:00:05.617Z", outcome: "non-outcome", settledAt: "2026-12-16T20:01:50.604Z", createdAt: "2026-12-16T20:00:05.617Z", toolsUsed: ["web_search", "web_fetch"] }),
			run({ _id: "run_mystery-phantom", jobId: "job_mystery-box", firedAt: "2026-12-16T20:01:05.622Z", outcome: "skipped-forward" }),
			// The genuine miss's family: the sibling settled LONG before the
			// skipped moment — the window spans nothing, the record stays.
			run({ _id: "run_genuine-sibling", jobId: "job_genuine-miss", firedAt: "2026-12-16T11:00:00.000Z", outcome: "non-outcome", settledAt: "2026-12-16T11:01:12.000Z", createdAt: "2026-12-16T11:00:00.000Z" }),
			run({ _id: "run_genuine-skip", jobId: "job_genuine-miss", firedAt: "2026-12-16T12:30:00.000Z", outcome: "skipped-forward" }),
			// A settled non-skipped run with no sibling at all: nothing in
			// its family matches the signature (the settled-clean shape).
			run({ _id: "run_settled-clean", jobId: "job_clean", firedAt: "2026-12-16T15:00:03.000Z", outcome: "non-outcome", settledAt: "2026-12-16T15:00:30.000Z", createdAt: "2026-12-16T15:00:03.000Z" }),
		],
	};
}

function runnerFor(store: MigrationStore, release = "0.5.4") {
	return new MigrationRunner([JOBS_PHANTOM_REMEDIATION_V4], store, { release });
}

test("ac-4: the phantom family retires and the false stamps clear — the honest records stay", async () => {
	const { store } = fakeMigrationStore(phantomFixtureHub());
	const applied = await runnerFor(store).runPending();
	assert.equal(applied.applied.length, 1, "the step applied once");
	const record = applied.applied[0];
	assert.equal(record.version, JOBS_PHANTOM_REMEDIATION_VERSION);
	assert.equal(record.name, "jobs-phantom-remediation");

	const jobs = store.collection("jobs");
	const runs = store.collection("job_runs");

	// The phantom run rows are gone; the real runs of record remain.
	const remaining = await runs.find({});
	const ids = remaining.map((row) => row._id);
	assert.ok(!ids.includes("run_morning-phantom"));
	assert.ok(!ids.includes("run_mystery-phantom"));
	assert.ok(ids.includes("run_morning-real"));
	assert.ok(ids.includes("run_mystery-real"));
	assert.ok(ids.includes("run_genuine-skip"));

	// The false stamps cleared; the jobs read as fired.
	const morning = (await jobs.find({ _id: "job_morning-report" }))[0];
	assert.equal(morning?.missedAt, null);
	const mystery = (await jobs.find({ _id: "job_mystery-box" }))[0];
	assert.equal(mystery?.missedAt, null);

	// The genuine miss's stamp and its skipped-forward record stay.
	const genuine = (await jobs.find({ _id: "job_genuine-miss" }))[0];
	assert.equal(genuine?.missedAt, "2026-12-16T12:30:00.000Z");

	// The consumed one-shot's stale past next run normalized; its own
	// stamp (its own skip's instant, outside any settled window) stays.
	const stale = (await jobs.find({ _id: "job_stale-once" }))[0];
	assert.equal(stale?.nextRunAt, null);
	assert.equal(stale?.missedAt, "2026-12-17T04:01:00.337Z");
	// The rescheduled future next run stays the engine's own.
	const rescheduled = (await jobs.find({ _id: "job_rescheduled-once" }))[0];
	assert.equal(rescheduled?.nextRunAt, "2027-01-05T15:00:00.000Z");
});

test("ac-4: the step is idempotent — a re-run reads the settled state and writes nothing", async () => {
	const { store } = fakeMigrationStore(phantomFixtureHub());
	const runner = runnerFor(store);
	const first = await runner.runPending();
	assert.equal(first.applied.length, 1);
	assert.ok((first.applied[0]?.outcome.written ?? 0) > 0);
	const second = await runner.runPending();
	assert.equal(second.applied.length, 0, "the settle pass found no remaining work");
	const stillThere = await store.collection("job_runs").find({});
	assert.equal(stillThere.filter((row) => row.outcome === "skipped-forward" && row.jobId === "job_morning-report").length, 0);
});

test("ac-4: workRemaining counts the phantom family and the stale consumed one-shots", async () => {
	const { store } = fakeMigrationStore(phantomFixtureHub());
	const context = { store, log: () => {} };
	const before = await JOBS_PHANTOM_REMEDIATION_V4.workRemaining?.(context);
	assert.equal(before, 3, "two phantom runs + one stale consumed one-shot");
	// After the apply, the workset drains to zero.
	await JOBS_PHANTOM_REMEDIATION_V4.apply({ store, log: () => {} });
	const after = await JOBS_PHANTOM_REMEDIATION_V4.workRemaining?.(context);
	assert.equal(after, 0, "the settle pass finds the step complete");
});
