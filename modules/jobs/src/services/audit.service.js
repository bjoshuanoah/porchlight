import { randomUUID } from "node:crypto";

/**
 * The jobs audit trail of record (the agent and home modules' audit
 * pattern): one trail per job/rule — create, edit, pause/resume, delete,
 * every run verdict, every delivery result including fallbacks. Actor
 * attribution: `type` + `actorIdentityRef` + `detail` + `outcome`.
 */
const PAGE_LIMIT = 50;
const PAGE_MAX = 200;

export class JobsAuditService {
	/**
	 * @param {{jobAudit: import("@porchlight/shared").CollectionLike, now?: () => string}} deps
	 */
	constructor(jobAudit, now = defaultNow) {
		if (!jobAudit || typeof jobAudit.insertOne !== "function") {
			throw new TypeError("JobsAuditService: the job_audit collection is required (job writes and run verdicts are audited, never silent)");
		}
		this.jobAudit = jobAudit;
		this.now = now;
	}

	/**
	 * @param {{ type: string, actorIdentityRef?: string | null, detail?: object, outcome?: string }} input
	 */
	async record({ type, actorIdentityRef = null, detail = {}, outcome = "recorded" } = {}) {
		if (typeof type !== "string" || !type) {
			throw new TypeError("JobsAuditService: every audit row names its type of record");
		}
		const row = { _id: `jaudit_${randomUUID()}`, type, actorIdentityRef, detail, outcome, at: this.now() };
		await this.jobAudit.insertOne(row);
		return row;
	}

	/** The audit trail, newest first, page-bounded (the home audit's contract). */
	async list({ limit = PAGE_LIMIT, offset = 0 } = {}) {
		const boundedLimit = Math.min(Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : PAGE_LIMIT, PAGE_MAX);
		const boundedOffset = Number.isFinite(Number(offset)) && Number(offset) > 0 ? Number(offset) : 0;
		const rows = await this.jobAudit.find({});
		const sorted = [...rows].sort((a, b) => (a.at < b.at ? 1 : -1));
		return {
			rows: sorted.slice(boundedOffset, boundedOffset + boundedLimit),
			total: sorted.length,
			limit: boundedLimit,
			offset: boundedOffset,
		};
	}
}

function defaultNow() {
	return new Date().toISOString();
}
