/**
 * PORCH-201: the jobs module's models of record — JSON-schema-shaped
 * documentation/validation shapes over the engine's documents (the repo's
 * model convention: plain objects over the hand-rolled CollectionLike, no
 * mongoose anywhere).
 *
 * One engine, two surfaces (PRD section 1): the SAME job document serves
 * the agent's Jobs drawer and the Home → Automations surface; the one run
 * history is this engine's `job_runs` collection — a structural check
 * (apps/server contract test) asserts no second job collection or
 * scheduler exists in the hub.
 */

/** One job of record: the shared engine's atom (scheduled or event). */
export const jobModel = {
	type: "object",
	required: ["_id", "ownerId", "kind", "action", "status", "createdAt"],
	properties: {
		_id: { type: "string", description: "`job_<uuid>` — the engine's id of record" },
		networkId: { type: ["string", "null"], description: "the hub network this job belongs to (null on legacy rows)" },
		houseId: { type: ["string", "null"], description: "the selected house this job is scoped to (Automations surfaces); null for member-scoped agent jobs" },
		ownerId: { type: "string", description: "the scope owner of record — the member did whose job this is" },
		title: { type: ["string", "null"], description: "the short, friendly, member-editable display title (\"Drink water\") — never the full agent instructions" },
		instructions: { type: ["string", "null"], description: "the full agent instructions (the editor's contract), separate from the display title" },
		kind: { type: "string", enum: ["scheduled", "event"] },
		action: {
			type: "object",
			required: ["type"],
			properties: {
				type: { type: "string", enum: ["reminder", "agent-check", "device-control"] },
				payload: { type: "object", description: "action-shaped payload ({message} for a reminder, {instruction} for an agent-check, the device control's contract payload)" },
			},
		},
		schedule: {
			type: ["object", "null"],
			description: "the schedule of record for scheduled jobs: { tz, spec, nextRunAt }; spec is the structured recurrence spec the scheduler reads field by field — { class: \"once\"|\"interval\"|\"daily\"|\"weekly\"|\"monthly-ordinal\", ... } — never free text, never a cron string, never re-parsed at runtime",
			properties: {
				tz: { type: ["string", "null"], description: "the job's own timezone (the timezone-per-job law); null carries UTC" },
				spec: {
					type: "object",
					required: ["class"],
					description: "the structured recurrence spec: once {at: \"YYYY-MM-DDTHH:mm\"} — the hub's existing one-time wall-clock format in the job's zone — or once {delayMs} — the relative timer (PORCH-217), exactly one of at / delayMs — interval {hours}, daily {time: \"HH:mm\"}, weekly {weekday: 0-6, time}, monthly-ordinal {ordinal: \"first\"…\"fifth\"|\"last\", weekday, time}",
					properties: {
						class: { type: "string", enum: ["once", "interval", "daily", "weekly", "monthly-ordinal"] },
						at: { type: "string" },
						delayMs: { type: "integer", description: "once only (exactly one of at / delayMs): the relative timer's duration — the write materializes nextRunAt = write moment + delayMs" },
						hours: { type: "number" },
						time: { type: "string" },
						weekday: { type: "integer" },
						ordinal: { type: ["string", "integer"] },
					},
				},
				nextRunAt: { type: ["string", "null"] },
			},
		},
		trigger: {
			type: ["object", "null"],
			description: "event-kind jobs only: the trigger descriptor ({ type: \"recognition\", cameraRefs, class, ... } or { type: \"device-state\", device, attribute, condition })",
		},
		delivery: {
			type: ["object", "null"],
			description: "the delivery layer of record: notify and channel switches, each its own decision",
			properties: {
				notify: {
					type: ["object", "null"],
					properties: {
						enabled: { type: "boolean" },
						recipients: { type: "array", items: { type: "string" }, description: "the member dids — the agent that runs a job and the agent that delivers can differ (resolved per recipient by the delivery law, PORCH-204)" },
					},
				},
				channel: {
					type: ["object", "null"],
					properties: {
						enabled: { type: "boolean" },
						destination: { type: ["string", "null"], description: "REQUIRED when enabled — a channel/group id or \"timeline\" (the Porchlight timeline); no implicit destination, ever" },
					},
				},
			},
		},
		origin: {
			type: "object",
			properties: {
				conversationId: { type: ["string", "null"], description: "the originating conversation — the fired reply lands here (the trigger-envelope provenance law)" },
				via: { type: ["string", "null"], description: "the creation surface of record (\"schedule-job\" tool, \"jobs-surface\", \"automations-surface\")" },
			},
		},
		createdAgentRefs: { type: "array", items: { type: "string" } },
		status: { type: "string", enum: ["active", "paused"] },
		nextRunAt: { type: ["string", "null"] },
		lastRunAt: { type: ["string", "null"] },
		missedAt: { type: ["string", "null"] },
		consumedAt: { type: ["string", "null"], description: "a one-shot job is consumed on fire — run once, never again" },
		backoff: {
			type: ["object", "null"],
			description: "the failing-job backoff state — a repeatedly failing job backs off log-silent and conversation-silent",
			properties: {
				consecutiveFailures: { type: "number" },
				until: { type: ["string", "null"] },
			},
		},
		createdAt: { type: "string" },
		updatedAt: { type: ["string", "null"] },
	},
};

/** One run of record: every fire is recorded, failures first-class. */
export const runModel = {
	type: "object",
	required: ["_id", "jobId", "ownerId", "firedAt"],
	properties: {
		_id: { type: "string", description: "`run_<uuid>` — the idempotent fire claim of record (a fired run id is consumed once)" },
		jobId: { type: "string" },
		ownerId: { type: "string" },
		firedAt: { type: "string" },
		outcome: { type: ["string", "null"], enum: ["success", "failure", "skipped-forward", "non-outcome", null], description: "the verdict of record; null while the fired turn is in flight" },
		dayKey: { type: ["string", "null"], description: "the local day (YYYY-MM-DD) the run fired in, in the job's own timezone — the recurring day view's key" },
		log: { type: ["string", "null"] },
		toolsUsed: { type: "array", items: { type: "string" } },
		actorAgentRef: { type: ["string", "null"], description: "the agent attribution of record (the running agent)" },
		deliveryResults: { type: "array", description: "the delivery law's per-recipient results (PORCH-204)" },
		settledAt: { type: ["string", "null"] },
		createdAt: { type: "string" },
	},
};

export const jobModels = Object.freeze({ jobModel, runModel });

// PORCH-201 (structured-schedule ruling): the schedule engine's pure
// functions of record.
export { assertScheduleSpec, nextOccurrence, describeSchedule, fireInstruction, wallClockToInstant, instantToWallClock, SPEC_CLASSES, SPEC_ORDINALS, MAX_ONCE_DELAY_MS } from "./services/schedule.js";
