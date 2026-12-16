import { jobProjection } from "@porchlight/jobs";

/**
 * The scheduled-jobs family's tool surface (PORCH-194 → PORCH-201): the
 * hub-side implementation behind the runtime package's JOBS_TOOL_CONTRACT —
 * the contract of record carries the name, the description, and the ONE
 * parameter schema; this module implements `job_schedule` + `job_complete`
 * over the injected jobs module's engine (the assembled @porchlight/jobs
 * surface). No engine wired → the family never registers (a disabled or
 * absent jobs surface declares nothing and refuses plainly on a direct call).
 *
 * Every creation is an agent-era operation under the standing laws: the
 * owner tool gate ("jobs" — a disabled family never declares and a direct
 * call refuses plainly), member scoping (the job carries ONLY its acting
 * member as ownerId), and the audit row (the jobs module's own family).
 * The browser timezone rides the turn's context note ("the member's browser
 * timezone is …"), so the agent fills the model-facing `timezone` field from
 * the member's own browser — the client sent it, never a hub guess.
 *
 * The job's provenance of record (PORCH-194 ac-7, carried): the conversation
 * the schedule call was made in — the tool authority carries the acting
 * turn's session — so the fire lands its reply in the originating
 * conversation. `via` names the scheduling seam; the acting member rides
 * `createdAgentRefs` (this assembly created the job for them).
 *
 * Management (pause, edit, delete, listing) is the member's ruled surface:
 * the jobs tab over the jobs module's member routes — never agent tools
 * (the member's finger manages their jobs). Completion IS agent work: the
 * fired turn's only closure is job_complete (success or failure, with a
 * short log — the engine records the run row of record).
 *
 * @param {{ jobs: import("@porchlight/jobs").JobEngineService | null }} deps
 * @returns {Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createJobsTools({ jobs }) {
	if (jobs == null) {
		// The jobs surface isn't wired (not assembled or the module disabled
		// at the hub): the family never registers — nothing declares, so the
		// tool-contract gate never even composes.
		return [];
	}
	if (typeof jobs.createJob !== "function" || typeof jobs.recordCompletion !== "function") {
		throw new TypeError("createJobsTools: the jobs engine is required — the @porchlight/jobs engine implements the contract");
	}
	return [
		{
			name: "job_schedule",
			run: async (args, authority) => {
				if (!args || typeof args !== "object" || typeof args.prompt !== "string" || !args.prompt.trim()) {
					return { refused: true, message: "A scheduled job carries what the agent runs when it fires — a job_schedule needs its prompt." };
				}
				if (!args.schedule || typeof args.schedule !== "object" || Array.isArray(args.schedule)) {
					// The schedule of record is the structured recurrence spec
					// (the grammar's fields ride the schema); a free-text schedule
					// is never accepted — nothing is re-parsed anywhere. The
					// refusal names the missing piece; the agent asks the member.
					return { refused: true, message: "Schedule it with the structured recurrence spec the schema describes — class (once, interval, daily, weekly, or monthly-ordinal) plus that class's fields. If the member's words do not name every field (a time, a day of the week, an ordinal), ask for the missing piece.", field: "schedule.class" };
				}
				if (args.kind === "reminder" && args.schedule.class !== "once") {
					return { refused: true, message: "A reminder fires once — give it a one-time schedule (class \"once\" with the moment it delivers).", field: "schedule.class" };
				}
				if (args.kind === "recurring" && args.schedule.class === "once") {
					return { refused: true, message: "A recurring job needs a recurrence (interval, daily, weekly, or monthly-ordinal) — a one-time moment schedules a reminder instead.", field: "schedule.class" };
				}
				const prompt = args.prompt.trim();
				// The resolution of record: the engine validates the spec field
				// by field in the job's timezone and refuses unresolvable input
				// with the missing field named — the tool never invents a time.
				const title = typeof args.title === "string" && args.title.trim()
					? args.title.trim().slice(0, 40)
					: ((prompt.split(/[.!?;\n]/)[0] || prompt).trim().slice(0, 40) || prompt.slice(0, 40));
				try {
					const created = await jobs.createJob({
						ownerId: authority?.memberId,
						title,
						// What the agent runs when the job fires — verbatim, the
						// prompt is the work of record (the action payload carries it).
						instructions: prompt,
						kind: "scheduled",
						action:
							args.kind === "recurring"
								? { type: "agent-check", payload: { instruction: prompt } }
								: { type: "reminder", payload: { message: prompt } },
						// The structured spec of record + timezone of record — the
						// engine owns the recurrence computation (tz validation, the
						// first nextRunAt). The tz is the member's own browser zone,
						// client-sent through the turn.
						schedule: { spec: args.schedule, tz: typeof args.timezone === "string" ? args.timezone : null },
						timezone: args.timezone ?? null,
						// The job's provenance of record (PORCH-194 ac-7, carried):
						// the conversation the schedule call was made in — the tool
						// authority carries the acting turn's session — so the fire
						// lands its reply in the originating conversation.
						conversationId: authority?.sessionId ?? null,
						via: "schedule-job",
						createdAgentRefs: authority?.memberId ? [authority.memberId] : [],
					});
					return { job: jobProjection(created.job) };
				} catch (error) {
					// An unresolvable schedule (a missing field, a past one-time
					// moment) refuses the write with the missing field named — the
					// agent relays it and asks the member for the missing piece;
					// nothing is invented, nothing scheduled half-formed.
					if (error?.code === "E_JOB_SCHEDULE_INVALID") {
						return { refused: true, message: error.message, ...(error.field ? { field: error.field } : {}) };
					}
					throw error;
				}
			},
		},
		{
			name: "job_complete",
			run: async (args, authority) => {
				if (!args || typeof args !== "object" || typeof args.jobId !== "string" || !args.jobId.trim()) {
					return { refused: true, message: "job_complete names the scheduled job it is completing — no open run was named." };
				}
				const outcome = args.outcome ?? null;
				if (outcome !== "success" && outcome !== "failure") {
					return { refused: true, message: "The run's outcome is success or failure — neither was given, so nothing was recorded." };
				}
				const completed = await jobs.recordCompletion({
					memberId: authority?.memberId,
					jobId: args.jobId.trim(),
					outcome,
					log: typeof args.log === "string" && args.log.trim() ? args.log.trim() : null,
				});
				return { run: { jobId: completed.run.jobId, outcome: completed.run.outcome, log: completed.run.log ?? null } };
			},
		},
	];
}
