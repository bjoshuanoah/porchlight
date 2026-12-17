import type { MigrationContext, MigrationOutcome, MigrationStep } from "../migration.service.js";

/**
 * The phantom-run remediation's data passenger (PORCH-241): jobs marked
 * "missed" despite firing on time. The pre-fix engine's scheduler beat
 * mishandled in-flight runs — the first beat whose fire grace had passed
 * while a fired turn was still settling wrote a phantom skipped-forward
 * run (its firedAt landing between the real run's fire and settle) and
 * stamped the job missedAt for the moment the job had, in fact, fired.
 * The corrected engine (the in-flight grace in the scheduler tick) can
 * never produce these again; this step retires the artifacts the old
 * beats already wrote.
 *
 * Phantom signature of record: a skipped-forward run S whose firedAt
 * falls inside a settled sibling run X's fire-to-settle window (same
 * jobId, X not skipped-forward, X.firedAt <= S.firedAt <= X.settledAt).
 * While X was settling, the only beat that could write a skip was the
 * bug's verification pass (a genuine "hub could not fire" skip lands
 * after X's verdict advanced nextRunAt — outside the window — or with no
 * sibling at all), so the signature is exactly the phantom family; a
 * genuinely missed occurrence keeps its honest skip-forward record and
 * stamp.
 *
 * Remediation of record, two passes:
 * 1. the phantom run rows delete, and the job's missedAt clears only
 *    where it was stamped by that phantom write (they carry the same
 *    instant — #skipMissed stamps both from the same beat); a genuinely
 *    missed occurrence's stamp (a different instant) never clears.
 * 2. a consumed one-shot whose stale nextRunAt still names a past moment
 *    (the report's 10 PM delivery-test extra: a next run for a job whose
 *    moment passed) normalizes to null — a consumed one-shot carries no
 *    next run. A future nextRunAt is a live reschedule the engine owns
 *    and stays. A recurring job's already-advanced nextRunAt is the
 *    corrected law's own truth and stays.
 *
 * Idempotency: each pass's workset is the condition it corrects; a re-run
 * (or the settle pass after the update window) finds only what the still-
 * serving prior release wrote in the meantime — never a double-apply.
 *
 * Evidence trail: the ledger record carries the run's outcome counts;
 * each correction prints its job id, cleared field, and retired run id
 * to the migration log.
 */

export const JOBS_PHANTOM_REMEDIATION_VERSION = 4;

const SKIPPED_FILTER = { outcome: "skipped-forward" } as const;

/** An ISO instant of record as milliseconds, or null (an unreadable stamp). */
function instantMs(value: unknown): number | null {
	if (typeof value !== "string" || value.length === 0) return null;
	const ms = new Date(value).getTime();
	return Number.isFinite(ms) ? ms : null;
}

/**
 * The phantom signature of record for one candidate run: a settled
 * sibling run of the same job whose fire-to-settle window spans the
 * candidate's firedAt (the in-flight verification-pass beat's artifact).
 */
async function phantomOfRecord(store: MigrationContext["store"], candidate: Record<string, unknown>): Promise<boolean> {
	const candidateMs = instantMs(candidate.firedAt);
	if (candidateMs == null || typeof candidate.jobId !== "string") return false;
	const runs = store.collection("job_runs");
	const siblings = await runs.find({ jobId: candidate.jobId });
	return siblings.some((sibling) => {
		if (sibling._id === candidate._id) return false;
		if (sibling.outcome == null || sibling.outcome === "skipped-forward") return false;
		const firedMs = instantMs(sibling.firedAt);
		const settledMs = instantMs(sibling.settledAt);
		if (firedMs == null || settledMs == null) return false;
		return firedMs <= candidateMs && candidateMs <= settledMs;
	});
}

/** A consumed one-shot whose next run still names a past moment. */
function staleNextRunOf(job: Record<string, unknown>, nowMs: number): boolean {
	return typeof job.consumedAt === "string"
		&& job.consumedAt.length > 0
		&& typeof job.nextRunAt === "string"
		&& job.nextRunAt.length > 0
		&& instantMs(job.nextRunAt) != null
		&& (instantMs(job.nextRunAt) as number) < nowMs;
}

export const JOBS_PHANTOM_REMEDIATION_V4: MigrationStep = {
	version: JOBS_PHANTOM_REMEDIATION_VERSION,
	name: "jobs-phantom-remediation",
	// The pending jobs-family cut (the cutover v2 and structured-schedule
	// v3 declared the same one): the release-ledger call stays Brian's —
	// until then the step is declared and exercised in tests, and the
	// owner-initiated migration CLI applies it explicitly.
	activatesIn: "0.5.4",
	destructive: false,

	async workRemaining({ store }: Pick<MigrationContext, "store" | "log">): Promise<number> {
		const runs = store.collection("job_runs");
		const jobs = store.collection("jobs");
		let remaining = 0;
		const skipped = await runs.find(SKIPPED_FILTER);
		for (const candidate of skipped) {
			if (await phantomOfRecord(store, candidate)) remaining += 1;
		}
		const jobRows = await jobs.find({});
		const nowMs = Date.now();
		remaining += jobRows.filter((job) => staleNextRunOf(job, nowMs)).length;
		return remaining;
	},

	async apply({ store, log }: MigrationContext): Promise<MigrationOutcome> {
		const runs = store.collection("job_runs");
		const jobs = store.collection("jobs");
		const skipped: Array<Record<string, unknown>> = await runs.find(SKIPPED_FILTER);
		const jobRows: Array<Record<string, unknown>> = await jobs.find({});
		const nowMs = Date.now();
		const read = skipped.length + jobRows.length;
		let written = 0;
		let collisions = 0;
		log(`migration v4 (jobs-phantom-remediation): ${skipped.length} skipped-forward run(s) and ${jobRows.length} job(s) scanned`);
		// Pass 1 — the phantom family retires, the false stamps clear.
		for (const candidate of skipped) {
			if (!(await phantomOfRecord(store, candidate))) continue;
			const firedAt = typeof candidate.firedAt === "string" ? candidate.firedAt : null;
			const jobId = typeof candidate.jobId === "string" ? candidate.jobId : null;
			const deleted = await runs.deleteMany({ _id: candidate._id });
			if (deleted.deletedCount > 0) written += deleted.deletedCount;
			if (jobId == null || firedAt == null) {
				collisions += 1;
				log(`migration v4 (jobs-phantom-remediation): phantom run ${String(candidate._id)} carried an unreadable jobId/firedAt — the run retired, no job correction applied`);
				continue;
			}
			const jobRow = (await jobs.find({ _id: jobId }))[0];
			if (!jobRow) continue;
			const $set: Record<string, unknown> = { updatedAt: new Date().toISOString() };
			// The stamp this phantom write produced carries the phantom's
			// own firedAt — a genuinely missed occurrence's stamp (a
			// different instant) never clears here.
			if (jobRow.missedAt === firedAt) $set.missedAt = null;
			await jobs.updateOne({ _id: jobId }, { $set });
			written += 1;
			log(`migration v4 (jobs-phantom-remediation): job ${jobId} corrected (missedAt=${$set.missedAt === null ? "cleared" : "kept"}) — phantom run ${String(candidate._id)} retired`);
		}
		// Pass 2 — the consumed one-shot's stale next run normalizes.
		for (const job of jobRows) {
			if (!staleNextRunOf(job, nowMs)) continue;
			const _id = job._id as string | number | undefined;
			if (_id == null) {
				collisions += 1;
				continue;
			}
			await jobs.updateOne({ _id }, { $set: { nextRunAt: null, updatedAt: new Date().toISOString() } });
			written += 1;
			log(`migration v4 (jobs-phantom-remediation): consumed one-shot ${String(_id)} normalized (stale past nextRunAt → none)`);
		}
		return { read, written, collisions };
	},
};
