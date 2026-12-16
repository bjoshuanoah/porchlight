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
				const prompt = args.prompt.trim();
				// The title of record: the first sentence of the prompt, trimmed to
				// a label the jobs panel can render (max ~40 chars, never empty).
				const title = (prompt.split(/[.!?;\n]/)[0] || prompt).trim().slice(0, 40) || prompt.slice(0, 40);
				const created = await jobs.createJob({
					ownerId: authority?.memberId,
					title,
					// What the agent runs when the job fires — verbatim, the prompt
					// is the work of record (the action payload carries it).
					instructions: prompt,
					kind: "scheduled",
					action:
						args.kind === "recurring"
							? { type: "agent-check", payload: { instruction: prompt } }
							: { type: "reminder", payload: { message: prompt } },
					// The schedule string + timezone of record — the engine owns the
					// grammar (parse, tz validation, the first nextRunAt). The tz is
					// the member's own browser zone, client-sent through the turn.
					schedule: args.schedule,
					timezone: args.timezone ?? null,
					// The job's provenance of record (PORCH-194 ac-7): the
					// conversation the schedule call was made in — the tool
					// authority carries the acting turn's session — so the fire
					// lands its reply in the originating conversation.
					conversationId: authority?.sessionId ?? null,
					via: "schedule-job",
					createdAgentRefs: authority?.memberId ? [authority.memberId] : [],
				});
				return { job: jobProjection(created.job) };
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
