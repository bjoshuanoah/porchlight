import { jobProjection } from "../services/jobs.service.js";

/**
 * The scheduled-jobs family's tool surface (PORCH-194): the hub-side
 * implementation behind the runtime package's JOBS_TOOL_CONTRACT — the
 * contract of record carries the name, the description, and the ONE
 * parameter schema; this module implements `job_schedule` over the hub
 * scheduler (JobsService) behind it.
 *
 * Every creation is an agent file-era operation under the standing laws:
 * the owner tool gate ("jobs" — a disabled family never declares and a
 * direct call refuses plainly), member scoping (the job carries ONLY its
 * acting member), and the audit row (the service's own family). The
 * browser timezone rides the turn's context note ("the member's browser
 * timezone is …"), so the agent fills the model-facing `timezone` field
 * from the member's own browser — the client sent it, never a hub guess.
 *
 * Management (pause, edit, delete, listing) is the member's ruled
 * surface: the jobs tab in the chat header over the member-scoped REST
 * routes — never agent tools (the member's finger manages their jobs).
 *
 * @param {{ jobs: import("../services/jobs.service.js").JobsService }} deps
 * @returns {Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createJobsTools({ jobs }) {
	if (!jobs || typeof jobs.create !== "function") {
		throw new TypeError("createJobsTools: the JobsService is required — the hub scheduler implements the contract");
	}
	return [
		{
			name: "job_schedule",
			run: async (args, authority) => {
				if (!args || typeof args !== "object") {
					return { refused: true, message: "A scheduled job carries its prompt, its kind, and its schedule — nothing was scheduled." };
				}
				const created = await jobs.create({
					actorDid: authority?.memberId,
					kind: args.kind,
					prompt: args.prompt,
					schedule: args.schedule,
					timezone: args.timezone ?? null,
					// The job's provenance of record (PORCH-194 ac-7): the
					// conversation the schedule call was made in — the tool
					// authority carries the acting turn's session — so the fire
					// lands its reply in the originating conversation.
					conversationId: authority?.sessionId ?? null,
				});
				return { job: jobProjection(created.job) };
			},
		},
	];
}
