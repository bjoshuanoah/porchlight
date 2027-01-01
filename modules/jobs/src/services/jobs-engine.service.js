import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { JobsAuditService } from "./audit.service.js";
import { assertScheduleSpec, describeSchedule, nextOccurrence } from "./schedule.js";
import { jobProjection, runProjection } from "./projection.js";
import { JobDeliveryService, destinationFamily } from "./delivery.service.js";

/**
 * PORCH-201: the ONE shared job engine of record — one system across
 * Porchlight (the agent's Jobs drawer and Home → Automations both render
 * from this engine and read this run history; there is no second
 * scheduler — the apps/server contract test asserts it structurally).
 *
 * The engine is IN-PROCESS machinery (runtime-setup provisioned, the
 * `scheduler` consumer of record — never a sidecar, never a separate
 * process). The fire path rides the runtime's trigger envelope: a fire
 * drives the agent's turn machinery as structured, invisible-to-user turn
 * context (job id, kind, instruction, schedule, provenance including the
 * originating conversation id) — never a member message; the reply lands
 * in the originating conversation. Runs claim their id through a unique
 * `run_<uuid>` insert (a fired run id is consumed once), every verdict is
 * audited, missed occurrences skip forward and never burst-fire, and a
 * repeatedly failing job backs off log-silent and conversation-silent.
 */

/** In-process tick cadency: the scheduler wakes this often. */
const TICK_MS = 15_000;
/**
 * The fire grace: an occurrence at most this far in the past still fires
 * at the first tick (bounded real-time precision). Any older occurrence
 * rides the missed-run policy — skip forward, never fire late.
 */
const FIRE_GRACE_MS = 60_000;

/** The failure backoff ladder (log-silent, conversation-silent): never a retry storm. */
const BACKOFF_BASE_MS = 5 * 60_000;
const BACKOFF_CAP_MS = 24 * 3_600_000;

/** The owner gate of record for the whole family. */
export const JOBS_GATE_KEY = "jobs";

/** Plain-language copy for a disabled family. */
export const JOBS_DISABLED_COPY =
	"Scheduled jobs are switched off by the household's owner right now — nothing can be scheduled and nothing fires.";

function defaultNow() {
	return new Date().toISOString();
}

function isoAt(ms) {
	return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
}

export class JobEngineService {
	/**
	 * @param {{
	 *   jobs: import("@porchlight/shared").CollectionLike, the "jobs" collection — the ONE job collection of record
	 *   runs: import("@porchlight/shared").CollectionLike, the "job_runs" collection — the one run history
	 *   audit: import("./audit.service.js").JobsAuditService,
	 *   gates: { enabled: (toolKey: string) => Promise<boolean> } | (() => { enabled: ... }),
	 *     The owner tool gates (family "jobs" decides the whole existence).
	 *     A thunk defers to the agent module's gate service (built later in
	 *     the hub assembly) — resolved live on every check, never cached.
	 *   fire?: ((job: object) => Promise<object>) | null,
	 *     The fire seam: the agent's trigger-envelope turn of record (bound
	 *     once the assembly builds the conversation service — a lazy wire).
	 *     It receives the job row and returns the settled turn (the engine
	 *     writes the run's verdict from it). Absent → the scheduler holds
	 *     honestly (a hold is recorded, never a fake fire).
	 *   emit?: ((envelope: object) => void) | null, the live-events seam:
	 *     job lifecycle and run events ride the hub's socket channel — no
	 *     watching surface is ever told to refresh.
	 *   delivery?: import("./delivery.service.js").JobDeliveryService | null,
	 *     PORCH-204: the delivery layer of record — resolves after every
	 *     run completes its verdict (per-recipient agent/plain routing,
	 *     logged fallback, automation-attributed channel post, the silent
	 *     run's own decision row). Absent → the run's deliveryResults
	 *     stays empty (the delivery layer did not resolve — nothing
	 *     invented); the delivery seams themselves ride the service.
	 *   networkId?: string | null,
	 *   now?: () => string,
	 * }} deps
	 */
	constructor({ jobs, runs, audit, gates, fire = null, emit = null, delivery = null, networkId = null, availability = null, now = defaultNow }) {
		if (!jobs || typeof jobs.insertOne !== "function") {
			throw new TypeError("JobEngineService: the jobs collection is required (the one job collection of record)");
		}
		if (!runs || typeof runs.insertOne !== "function") {
			throw new TypeError("JobEngineService: the job_runs collection is required (the one run history)");
		}
		if (!(audit instanceof JobsAuditService)) {
			throw new TypeError("JobEngineService: the jobs audit service is required (job writes and run verdicts are audited, never silent)");
		}
		if (!gates || (typeof gates !== "function" && typeof gates.enabled !== "function")) {
			throw new TypeError("JobEngineService: the owner tool gates are required — the jobs family's gate decides the whole existence (never schedules, never fires when off)");
		}
		if (fire != null && typeof fire !== "function") {
			throw new TypeError("JobEngineService: fire must be the agent-turn seam (the conversation's scheduled fire) or null");
		}
		if (emit != null && typeof emit !== "function") {
			throw new TypeError("JobEngineService: emit must be the hub's live-events seam or null");
		}
		if (delivery != null && !(delivery instanceof JobDeliveryService)) {
			throw new TypeError("JobEngineService: delivery must be the jobs delivery layer of record (JobDeliveryService) or null");
		}
		if (availability != null && typeof availability !== "function") {
			throw new TypeError("JobEngineService: availability must be the (memberId) => boolean seam of the Lux enablement predicate (PORCH-306) or null");
		}
		this.jobs = jobs;
		this.runs = runs;
		this.audit = audit;
		this.#gates = gates;
		this.fire = fire;
		this.emit = emit;
		this.delivery = delivery;
		this.networkId = networkId ?? null;
		// PORCH-306 (pair 5): the Lux enablement seam of record — the ONE
		// composed availability predicate (owner global toggle → owner
		// per-member toggle → member self-toggle), resolved LIVE per member
		// on every fire and every member-facing write. Absent (a fixture or
		// a hub that never wires it) → the jobs surfaces behave exactly as
		// they did before the enablement contract existed.
		this.#availability = availability;
		this.now = now;
		this.#timer = null;
	}

	#gates;
	/** @type {((memberId: string) => Promise<boolean> | boolean) | null} the Lux enablement predicate (PORCH-306). */
	#availability;
	#timer;

	/** The fire-seam lazy wire (the conversation service builds after this service in the assembly). */
	bindFire(fire) {
		if (typeof fire !== "function") {
			throw new TypeError("JobEngineService.bindFire: the agent-turn seam is required");
		}
		this.fire = fire;
	}

	/**
	 * The member-acting availability check of record: a disabled member's
	 * job scheduling and surface writes refuse with the plain family
	 * language, the refusal records on the jobs audit trail (never
	 * silent). Unwired seam → open (the pre-enablement behavior).
	 *
	 * The bare availability compose (no refusal, no audit) is #luxClosed —
	 * the fire path's pre-claim check uses it and records its OWN skip row
	 * (the run history row of record — never a duplicated refusal row).
	 */
	async #luxClosed(memberId) {
		if (typeof this.#availability !== "function") return false;
		if (typeof memberId !== "string" || memberId.length === 0) return false;
		return !((await this.#availability(memberId)) === true);
	}

	async #memberAvailable(memberId, { action = null, audit = true } = {}) {
		if (typeof this.#availability !== "function") return true;
		if (typeof memberId !== "string" || memberId.length === 0) return true;
		if (await this.#availability(memberId) === true) return true;
		if (audit) {
			await this.audit.record({
				type: "lux-gate-refused",
				actorIdentityRef: memberId,
				detail: { memberId, action: action ?? null, source: "jobs" },
				outcome: "denied",
			});
		}
		fail("E_LUX_DISABLED", "Lux is off for you right now — the enablement toggle decides this surface.");
		return false;
	}

	/** The gates of record resolve live on every check — a thunk never goes stale. */
	async #gateEnabled() {
		const gates = typeof this.#gates === "function" ? this.#gates() : this.#gates;
		if (!gates || typeof gates.enabled !== "function") {
			fail("E_STORE_NOT_CONFIGURED", "The jobs owner gate is not wired on this hub.");
		}
		return gates.enabled(JOBS_GATE_KEY);
	}

	/** The timezone validation of record; null carries (UTC). */
	#assertTimezone(timezone) {
		if (timezone == null || (typeof timezone === "string" && timezone.trim() === "")) return null;
		if (typeof timezone !== "string") {
			fail("E_JOB_TIMEZONE_INVALID", "The timezone must be the zone's own name (for example America/Chicago).");
		}
		try {
			new Intl.DateTimeFormat("en-US", { timeZone: timezone.trim() });
		} catch {
			fail("E_JOB_TIMEZONE_INVALID", `The timezone "${timezone.trim()}" is not a zone this hub knows — send the zone's own name.`);
		}
		return timezone.trim();
	}

	/** The delivery validation of record: two independent switches, each its own decision. */
	#assertDelivery(delivery) {
		if (delivery == null) return null;
		if (typeof delivery !== "object") {
			fail("E_JOB_BODY", "A job's delivery config is the two switches object (notify, channel) — nothing else.");
		}
		const notify = delivery.notify ?? { enabled: false, recipients: [] };
		const channel = delivery.channel ?? { enabled: false, destination: null };
		if (typeof notify.enabled !== "boolean" || !Array.isArray(notify.recipients ?? [])) {
			fail("E_JOB_BODY", "The notification switch is its on/off fact and the members who receive the private notification.");
		}
		const recipients = (notify.recipients ?? []).map((did) => String(did ?? "").trim()).filter(Boolean);
		if (notify.enabled && recipients.length === 0) {
			fail("E_JOB_BODY", "A notification switch that is on names who receives the notification — no implicit recipients, ever.");
		}
		if (typeof channel.enabled !== "boolean") {
			fail("E_JOB_BODY", "The post-to-channel switch carries its own on/off fact.");
		}
		if (channel.enabled && !(typeof channel.destination === "string" && channel.destination.trim())) {
			fail("E_JOB_BODY", "A channel switch that is on names its explicit destination — a channel or the Porchlight timeline. No implicit destination, ever.");
		}
		// PORCH-242: an offered destination is one the write path can
		// deliver to live. A destination naming no supported family —
		// timeline, "conversation:<sessionId>", or a group id — refuses the
		// write with the reason named; it never stores as option text the
		// delivery path can only fail.
		if (channel.enabled && destinationFamily(channel.destination?.trim()) == null) {
			fail("E_JOB_BODY", 'That destination is not one this hub can deliver to — name the timeline (the catch-all), "conversation:<conversation id>", or a group you belong to.');
		}
		return {
			notify: { enabled: notify.enabled, recipients },
			channel: { enabled: channel.enabled, destination: channel.destination?.trim() ?? null },
		};
	}

	/** The action validation of record: what the job runs. */
	#assertAction(action, instructions) {
		if (!action || typeof action !== "object" || !["reminder", "agent-check", "device-control"].includes(action.type)) {
			fail("E_JOB_BODY", "A job's action defines what runs: send a reminder, ask an assigned agent to check something, or control a device in a selected house.");
		}
		if (action.type === "reminder") {
			const message = action.payload?.message ?? instructions;
			if (!(typeof message === "string" && message.trim())) {
				fail("E_JOB_BODY", "A reminder carries its message — the text the agent delivers at the time.");
			}
			return { type: action.type, payload: { ...action.payload, message: message.trim() } };
		}
		if (action.type === "device-control") {
			if (!action.payload || typeof action.payload !== "object" || !action.payload.homeId) {
				fail("E_JOB_BODY", "A device-control action names its selected house and the control itself.");
			}
			return { type: action.type, payload: action.payload };
		}
		// agent-check: the work instruction rides the job's instructions.
		if (!(typeof instructions === "string" && instructions.trim())) {
			fail("E_JOB_BODY", "An agent-check carries its full instructions — what the assigned agent checks and delivers.");
		}
		return { type: action.type, payload: action.payload ?? {} };
	}

	/** The event-trigger validation of record (recognition + device-state shapes). */
	#assertTrigger(trigger) {
		if (!trigger || typeof trigger !== "object") {
			fail("E_JOB_BODY", "An event rule carries its trigger of record — a recognition event or a device-state event.");
		}
		if (trigger.type === "recognition") {
			if (!Array.isArray(trigger.cameraRefs) || trigger.cameraRefs.length === 0 || !(typeof trigger.class === "string" && trigger.class.trim())) {
				fail("E_JOB_BODY", "A recognition trigger names its camera refs and the tracked-object class it watches.");
			}
			return { ...trigger, cameraRefs: [...trigger.cameraRefs], class: trigger.class.trim() };
		}
		if (trigger.type === "device-state") {
			if (!(typeof trigger.device === "string" && trigger.device.trim()) || !(typeof trigger.attribute === "string" && trigger.attribute.trim())) {
				fail("E_JOB_BODY", "A device-state trigger names its device, the attribute, and the condition that fires the rule.");
			}
			// The condition of record (PORCH-203): null/absent fires on any
			// attribute change; otherwise a plain {op, value} comparison
			// against the observed attribute value — never a cron string, never
			// an invented grammar.
			const condition = trigger.condition ?? null;
			if (condition != null) {
				const op = typeof condition?.op === "string" ? condition.op.trim() : null;
				if (!["eq", "ne", "gt", "gte", "lt", "lte"].includes(op) || condition?.value === undefined || condition?.value === null) {
					fail("E_JOB_BODY", "A device-state condition carries its comparison: an operation (eq, ne, gt, gte, lt, lte) and the value it compares against — or no condition, to fire on any change.");
				}
			}
			return { ...trigger, device: trigger.device.trim(), attribute: trigger.attribute.trim(), condition: trigger.condition ?? null };
		}
		fail("E_JOB_BODY", "An event trigger is a recognition event or a device-state event — nothing else fires a rule here.");
	}

	/**
	 * The schedule resolution of record (the structured-schedule ruling):
	 * the STRUCTURED recurrence spec validates field by field (the refusal
	 * names the missing field — "Choose a day of the week", "Pick a time
	 * in the future"), tz-validates, and computes the first nextRunAt. A
	 * free-text schedule string is never accepted: nothing is re-parsed at
	 * runtime, no free-text schedule is stored.
	 */
	#resolveSchedule({ schedule = null, timezone, existingSpec = null, existingTz = null, existingNextRunAt = null }, after) {
		const input = schedule == null
			? existingSpec
			: typeof schedule === "object" && !Array.isArray(schedule) && schedule.spec != null ? schedule.spec : schedule;
		if (input != null && typeof input === "string") {
			fail(
				"E_JOB_SCHEDULE_INVALID",
				"A scheduled job carries its schedule as the structured recurrence spec (class once, interval, daily, weekly, or monthly-ordinal with that class's fields) — never a free-text schedule string.",
				{ field: "schedule" },
			);
		}
		const tz = this.#assertTimezone(timezone ?? schedule?.tz ?? existingTz);
		const spec = assertScheduleSpec(input ?? null, { timezone: tz, after });
		// The delay form's materialization of record (PORCH-217): the WRITE
		// moment is the anchor — nextRunAt = write moment + delayMs, stored
		// in the schedule of record. Every reuse of a stored delay spec
		// (a timezone-only edit re-resolving it) consumes the MATERIALIZED
		// moment that rides the row — never a re-anchor to this+delay.
		let next;
		if (spec.class === "once" && spec.delayMs != null) {
			if (input === existingSpec) {
				next = new Date(existingNextRunAt ?? "").getTime();
				if (!Number.isFinite(next) || next <= after) {
					fail("E_JOB_SCHEDULE_INVALID", "That timer's moment has already passed — edit the timer to a new duration.", { field: "schedule.delayMs" });
				}
			} else {
				next = after + spec.delayMs;
			}
		} else {
			next = nextOccurrence({ spec, tz }, after);
		}
		if (next == null) {
			fail(
				"E_JOB_SCHEDULE_INVALID",
				spec.class === "once" ? "Pick a time in the future." : "That schedule resolves to no upcoming moment — give it a future one.",
				{ field: "schedule.at" },
			);
		}
		return { tz, spec, nextRunAt: isoAt(next) };
	}

	/**
	 * The drawer pair 2's pre-save preview (PORCH-202's schedule editor):
	 * the draft spec resolves through the SAME resolution the scheduler
	 * and every write ride (#resolveSchedule — the validate-field-by-field
	 * refusal naming the field, the tz check, the occurrence compute), and
	 * the readback is the engine's own describeSchedule. No client-side
	 * reimplementation exists anywhere (one source, never a parallel
	 * half); a draft the engine refuses carries the refusal to the
	 * editor's field with its path.
	 * @returns {{tz: string, spec: object, readback: string | null, nextRunAt: string}}
	 */
	previewSchedule({ schedule = null, timezone = null } = {}) {
		const nowMs = new Date(this.now()).getTime();
		const resolved = this.#resolveSchedule({ schedule, timezone }, nowMs);
		const readback = describeSchedule(resolved.spec, { timezone: resolved.tz, now: nowMs, nextRunAt: resolved.nextRunAt });
		return { tz: resolved.tz, spec: resolved.spec, readback, nextRunAt: resolved.nextRunAt };
	}

	/**
	 * The creation path of record — the agent's job_schedule tool, the
	 * member's Jobs drawer, and the Automations rule builder all ride it.
	 * Owner-scoped: the job carries ONLY its owner's member id.
	 */
	async createJob({
		ownerId,
		networkId = null,
		houseId = null,
		title,
		instructions,
		kind = "scheduled",
		action,
		schedule = null,
		timezone = null,
		trigger = null,
		delivery = null,
		conversationId = null,
		via = null,
		createdAgentRefs = [],
	}) {
		if (typeof ownerId !== "string" || !ownerId) {
			fail("E_VALIDATION", "Every job names its scope owner.");
		}
		// PORCH-306 (pair 5): the member agent surfaces compose the
		// enablement predicate live — a disabled member schedules nothing
		// (the agent's own job_schedule tool and the member jobs tab ride
		// this ONE creation path), audited in the refusal helper.
		await this.#memberAvailable(ownerId, { action: "jobs-create" });
		if (!(await this.#gateEnabled())) {
			fail("E_JOBS_DISABLED", JOBS_DISABLED_COPY);
		}
		if (kind !== "scheduled" && kind !== "event") {
			fail("E_JOB_BODY", "A job is a scheduled job or an event rule — nothing else exists in this engine.");
		}
		const resolvedTitle = typeof title === "string" && title.trim() ? title.trim() : null;
		const resolvedInstructions = typeof instructions === "string" && instructions.trim() ? instructions.trim() : null;
		if (!resolvedTitle) {
			fail("E_JOB_BODY", "Every job carries its short, friendly display title (\"Drink water\") — separate from the full agent instructions, which live in the editor.");
		}
		if (kind === "scheduled" && !schedule) {
			fail("E_JOB_SCHEDULE_INVALID", "A scheduled job carries its schedule — a one-time moment or a recurring rule.");
		}
		if (kind === "event" && !trigger) {
			fail("E_JOB_BODY", "An event rule carries its trigger — a recognition event or a device-state event.");
		}
		const resolvedAction = this.#assertAction(typeof action === "string" ? { type: action } : action, resolvedInstructions);
		const resolvedDelivery = this.#assertDelivery(delivery);
		const nowMs = new Date(this.now()).getTime();
		const resolvedSchedule = kind === "scheduled" ? this.#resolveSchedule({ schedule, timezone }, nowMs) : null;
		const at = this.now();
		const row = {
			_id: `job_${randomUUID()}`,
			networkId: networkId ?? this.networkId ?? null,
			houseId: typeof houseId === "string" && houseId.trim() ? houseId.trim() : null,
			ownerId,
			title: resolvedTitle,
			instructions: resolvedInstructions,
			kind,
			action: resolvedAction,
			schedule: resolvedSchedule
				? { tz: resolvedSchedule.tz, spec: resolvedSchedule.spec, nextRunAt: resolvedSchedule.nextRunAt }
				: null,
			trigger: kind === "event" ? this.#assertTrigger(trigger) : null,
			delivery: resolvedDelivery,
			origin: { conversationId, via },
			createdAgentRefs: Array.isArray(createdAgentRefs) ? createdAgentRefs.filter((ref) => typeof ref === "string" && ref) : [],
			status: "active",
			nextRunAt: resolvedSchedule?.nextRunAt ?? null,
			lastRunAt: null,
			missedAt: null,
			consumedAt: null,
			backoff: { consecutiveFailures: 0, until: null },
			createdAt: at,
			updatedAt: at,
		};
		await this.jobs.insertOne(row);
		await this.audit.record({
			type: "job-created",
			actorIdentityRef: ownerId,
			detail: { jobId: row._id, kind, title: row.title, action: row.action.type, via, houseId: row.houseId, conversationId },
			outcome: "recorded",
		});
		this.#emitted({ type: "jobs.job.created", jobId: row._id, ownerId: row.ownerId, houseId: row.houseId, job: jobProjection(row, { now: nowMs }) });
		// The created readback of record rides the engine's own clock
		// (PORCH-261): a pending delay timer's "Fires in ..." face is
		// computed against the write moment, never a re-projection on a
		// stray clock — the tool and any consumer read `projection`.
		return { job: row, projection: jobProjection(row, { now: nowMs }) };
	}

	/** One member-scoped job of record; a cross-member reference resolves NOTHING. */
	async #ownJob(actorDid, jobId) {
		const row = await this.jobs.findOne({ _id: `job_${rawId(jobId)}` });
		if (!row || row.ownerId !== actorDid) {
			fail("E_JOB_NOT_FOUND", "There is no such job on your jobs list.");
		}
		return row;
	}

	/**
	 * One management write: pause/resume (active), edit (title, instructions,
	 * schedule, timezone, delivery). Resume recomputes the next occurrence
	 * from now — a skipped occurrence never burst-fires.
	 */
	async updateJob({ actorDid, jobId, title = null, instructions = null, schedule = null, timezone = null, delivery = null, active = null }) {
		await this.#memberAvailable(actorDid, { action: "jobs-edit" });
		const row = await this.#ownJob(actorDid, jobId);
		const at = this.now();
		const nowMs = new Date(at).getTime();
		const $set = { updatedAt: at };
		const actions = [];
		if (title != null) {
			if (!(typeof title === "string" && title.trim())) {
				fail("E_JOB_BODY", "A job's display title cannot be empty — give it a short, friendly name.");
			}
			$set.title = title.trim();
			actions.push("title");
		}
		if (instructions != null) {
			if (!(typeof instructions === "string" && instructions.trim())) {
				fail("E_JOB_BODY", "A job's instructions cannot be empty — say what the agent runs when it fires.");
			}
			$set.instructions = instructions.trim();
			actions.push("instructions");
		}
		if (delivery != null) {
			$set.delivery = this.#assertDelivery(delivery);
			actions.push("delivery");
		}
		if (schedule != null || timezone != null) {
			const resolved = this.#resolveSchedule(
				{
					schedule,
					timezone: timezone ?? row.schedule?.tz,
					existingSpec: row.schedule?.spec ?? null,
					existingTz: row.schedule?.tz ?? null,
					existingNextRunAt: row.schedule?.nextRunAt ?? row.nextRunAt ?? null,
				},
				nowMs,
			);
			$set.schedule = { tz: resolved.tz, spec: resolved.spec, nextRunAt: resolved.nextRunAt };
			$set.nextRunAt = resolved.nextRunAt;
			$set.missedAt = null;
			actions.push("schedule");
		}
		if (active != null) {
			if (typeof active !== "boolean") {
				fail("E_JOB_BODY", "A job's pause and resume carry the status as a real true or false.");
			}
			if (!active) {
				$set.status = "paused";
				actions.push("paused");
			} else {
				$set.status = "active";
				// Resume recomputes skip-forward from now — a paused occurrence
				// that has already passed never burst-fires. The delay form
				// (PORCH-217) consumes the MATERIALIZED moment that rides the
				// stored schedule — a resume never re-anchors a pending timer
				// to resume + delay.
				if (row.kind === "scheduled") {
					const specOfRecord = row.schedule?.spec ?? null;
					if (specOfRecord?.class === "once" && specOfRecord.delayMs != null) {
						const materialized = new Date(row.schedule?.nextRunAt ?? "").getTime();
						if (!Number.isFinite(materialized) || materialized <= nowMs) {
							fail("E_JOB_SCHEDULE_INVALID", "That timer's moment has already passed — edit the timer to a new duration, then resume.", { field: "schedule.delayMs" });
						}
						$set.nextRunAt = isoAt(materialized);
						$set.schedule = { ...row.schedule, nextRunAt: isoAt(materialized) };
					} else {
						const next = nextOccurrence({ spec: row.schedule?.spec, tz: row.schedule?.tz }, nowMs);
						if (next == null) {
							fail("E_JOB_SCHEDULE_INVALID", row.schedule?.spec?.class === "once"
								? "That one-time moment has already passed — edit the schedule to a future one, then resume."
								: "That schedule resolves to no upcoming moment — edit it, then resume.");
						}
						$set.nextRunAt = isoAt(next);
						$set.schedule = { ...row.schedule, nextRunAt: isoAt(next) };
					}
				}
				$set.missedAt = null;
				actions.push("resumed");
			}
		}
		if (actions.length === 0) {
			fail("E_JOB_BODY", "A job edit carries at least one change — title, instructions, schedule, timezone, delivery, or the pause/resume switch.");
		}
		await this.jobs.updateOne({ _id: row._id }, { $set });
		const updated = await this.jobs.findOne({ _id: row._id });
		await this.audit.record({
			type: "job-updated",
			actorIdentityRef: actorDid,
			detail: { jobId: row._id, actions, via: "jobs-surface" },
			outcome: "recorded",
		});
		this.#emitted({ type: "jobs.job.updated", jobId: row._id, ownerId: row.ownerId, houseId: row.houseId, job: jobProjection(updated, { now: nowMs }) });
		return { job: updated, projection: jobProjection(updated, { now: nowMs }) };
	}

	/** The delete of record: one owner-scoped row, audited, gone for good. */
	async removeJob({ actorDid, jobId }) {
		await this.#memberAvailable(actorDid, { action: "jobs-remove" });
		const row = await this.#ownJob(actorDid, jobId);
		await this.jobs.deleteOne({ _id: row._id });
		await this.audit.record({
			type: "job-deleted",
			actorIdentityRef: actorDid,
			detail: { jobId: row._id, kind: row.kind, title: row.title, via: "jobs-surface" },
			outcome: "recorded",
		});
		this.#emitted({ type: "jobs.job.removed", jobId: row._id, ownerId: row.ownerId, houseId: row.houseId });
		return { deleted: true };
	}

	/** The owner's jobs of record (what, when, next run), soonest first. */
	async listJobs(actorDid) {
		await this.#memberAvailable(actorDid, { action: "jobs-read" });
		const rows = await this.jobs.find({});
		const nowMs = new Date(this.now()).getTime();
		return rows
			.filter((row) => row.ownerId === actorDid)
			.sort((a, b) =>
				(a.nextRunAt ?? "9999").localeCompare(b.nextRunAt ?? "9999") || (a.createdAt < b.createdAt ? 1 : -1),
			)
			.map((row) => jobProjection(row, { now: nowMs }));
	}

	/** One owner-scoped job of record with its projection. */
	async getJob({ actorDid, jobId }) {
		await this.#memberAvailable(actorDid, { action: "jobs-read" });
		const row = await this.#ownJob(actorDid, jobId);
		return { job: row, projection: jobProjection(row, { now: new Date(this.now()).getTime() }) };
	}

	/**
	 * The run history of record: queryable per job (and per surface through
	 * the job itself), failures first-class. `day` renders the recurring
	 * day view (the local day in the job's own timezone).
	 */
	async listRuns({ actorDid, jobId, limit = 50, offset = 0, day = null }) {
		await this.#memberAvailable(actorDid, { action: "jobs-read" });
		const row = await this.#ownJob(actorDid, jobId);
		const boundedLimit = Math.min(Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 50, 200);
		const boundedOffset = Number.isFinite(Number(offset)) && Number(offset) > 0 ? Number(offset) : 0;
		const all = await this.runs.find({});
		const matched = all
			.filter((run) => run.jobId === row._id && run.ownerId === actorDid)
			.filter((run) => (day ? run.dayKey === String(day) : true))
			.sort((a, b) => (a.firedAt < b.firedAt ? 1 : -1));
		return {
			runs: matched.slice(boundedOffset, boundedOffset + boundedLimit).map((run) => runProjection(run)),
			total: matched.length,
			limit: boundedLimit,
			offset: boundedOffset,
		};
	}

	/**
	 * The agent-side read's audited row of record (the job_read tool): ONE
	 * row per executed read over the GET verticals (the list, the contract,
	 * the runs) — the jobs module's own family audit stays the writer
	 * (no new collection, no second store), the row carries the acting
	 * member's attribution and the verticals the read touched.
	 */
	async auditRead({ actorDid, jobId = null, detail = {} }) {
		await this.audit.record({
			type: "job-read",
			actorIdentityRef: actorDid,
			detail: jobId != null ? { jobId: `job_${rawId(jobId)}`, ...detail } : detail,
			outcome: "recorded",
		});
	}

	/**
	 * The agent's completion surface of record: the running agent marks the
	 * run complete through its dedicated tool (job_complete). The run
	 * record gains its outcome; the recurring day view renders from these
	 * verdicts.
	 */
	async recordCompletion({ memberId, jobId, outcome, log = null, actorAgentRef = null }) {
		if (typeof memberId !== "string" || !memberId) {
			fail("E_VALIDATION", "Every completion names its member.");
		}
		await this.#memberAvailable(memberId, { action: "jobs-complete" });
		if (!["success", "failure"].includes(outcome)) {
			fail("E_JOB_BODY", "A completion carries its outcome: success or failure.");
		}
		const row = await this.#ownJob(memberId, jobId);
		const open = await this.#openRunFor(row._id, memberId);
		if (!open) {
			fail("E_RUN_NOT_FOUND", "This run has no open verdict to record — the completion surface rides the job's own fired turn.");
		}
		const at = this.now();
		await this.runs.updateOne(
			{ _id: open._id },
			{ $set: { outcome, log: typeof log === "string" && log.trim() ? log.trim() : null, actorAgentRef, settledAt: at } },
		);
		const settled = await this.runs.findOne({ _id: open._id });
		await this.audit.record({
			type: "job-run-completed",
			actorIdentityRef: memberId,
			detail: { jobId: row._id, runId: open._id, outcome, log: settled.log, dayKey: settled.dayKey, actorAgentRef },
			outcome: "recorded",
		});
		this.#emitted({ type: "jobs.run.settled", jobId: row._id, ownerId: row.ownerId, houseId: row.houseId, runId: open._id, outcome });
		return { run: await this.#deliverRun(row, settled) };
	}

	/** The newest open run (outcome null) for this job and member. */
	async #openRunFor(jobId, ownerId) {
		const rows = await this.runs.find({});
		const open = rows
			.filter((run) => run.jobId === jobId && run.ownerId === ownerId && run.outcome == null)
			.sort((a, b) => (a.firedAt < b.firedAt ? 1 : -1));
		return open[0] ?? null;
	}

	/**
	 * One scheduler tick (the in-process machine's whole beat — also the
	 * test seam: time rides in as data through `now`, the interval never
	 * runs in any test). Every due job within the fire grace fires its
	 * agent turn; every older occurrence with nothing to show for it rides
	 * the missed-run policy (skip forward — a recurring job advances, a
	 * one-shot is consumed as missed — and ZERO catch-up fires exist);
	 * an older occurrence whose run is still settling is handled evidence,
	 * not a miss (PORCH-241: the in-flight grace). A disabled family gate
	 * holds the whole beat: nothing fires, nothing advances.
	 */
	async tick(nowInput = null) {
		const nowMs = nowInput != null ? new Date(nowInput).getTime() : new Date(this.now()).getTime();
		if (!(await this.#gateEnabled())) {
			return { fired: 0, skipped: 0, deferred: 0, held: "gate-off" };
		}
		const rows = await this.jobs.find({});
		const due = rows
			.filter((row) => row.kind === "scheduled")
			.filter((row) => row.status === "active" && typeof row.nextRunAt === "string" && row.nextRunAt
				&& (!row.backoff?.until || new Date(row.backoff.until).getTime() <= nowMs)
				&& new Date(row.nextRunAt).getTime() <= nowMs)
			.sort((a, b) => (a.nextRunAt < b.nextRunAt ? -1 : 1));
		let fired = 0;
		let skipped = 0;
		let deferred = 0;
		for (const row of due) {
			const overdue = nowMs - new Date(row.nextRunAt).getTime();
			if (overdue > FIRE_GRACE_MS) {
				// PORCH-241: an open run covering the due moment is the
				// pending evidence of record — the occurrence fired and its
				// turn is still settling (the post-fire truth has not
				// advanced the stamp yet). The moment is handled: no
				// skipped-forward second run, no miss. The first run's
				// eventual settlement is the verdict of record.
				if (await this.#openRunOfOccurrence(row)) {
					deferred += 1;
					continue;
				}
				skipped += 1;
				await this.#skipMissed(row, nowMs);
				continue;
			}
			if (await this.#luxClosed(row.ownerId)) {
				// PORCH-306 (pair 5): the enablement predicate composes BEFORE
				// any claim — the disabled occurrence skips with its recorded
				// run row (never a fired count, never a miss).
				skipped += 1;
				await this.#skipLuxFire(row, nowMs);
				continue;
			}
			const claimed = await this.#fireRow(row, nowMs, `${row._id}|${row.nextRunAt}`);
			if (claimed) fired += 1;
		}
		return { fired, skipped, deferred, held: null };
	}

	/**
	 * The in-flight run of one due occurrence (PORCH-241): while a fired
	 * turn settles, the post-fire truth has not advanced the stamp —
	 * nextRunAt still names the fired moment, and the claim that fired it
	 * rides the same nextRunAt. A run of record whose verdict has not
	 * settled and whose firedAt sits inside the due moment's fire grace is
	 * that occurrence's pending evidence: the verification pass reads the
	 * moment as handled, never as passed while the hub could not fire.
	 * An older open run (a turn lost across a crash — its firedAt outside
	 * the window) is NOT this occurrence's evidence, so a genuinely
	 * unfired moment still rides the missed-run policy.
	 */
	async #openRunOfOccurrence(row) {
		const dueMs = new Date(row.nextRunAt).getTime();
		const windowStartMs = dueMs - FIRE_GRACE_MS;
		const windowEndMs = dueMs + FIRE_GRACE_MS;
		const open = await this.runs.find({ jobId: row._id, outcome: null });
		return open.find((run) => {
			const firedMs = new Date(run.firedAt).getTime();
			return Number.isFinite(firedMs) && firedMs >= windowStartMs && firedMs <= windowEndMs;
		}) ?? null;
	}

	/**
	 * PORCH-306 (pair 5): the lux skip write of record — the disabled
	 * occurrence's own run row (outcome "skipped", the family-language
	 * line), one audited row, the settle event, and the post-fire truth
	 * advancing the schedule WITHOUT a failure verdict (no backoff
	 * climb). The occurrence's skip row is idempotent (the claim-hash id —
	 * a resumed beat re-attempting the same moment writes nothing twice).
	 * The tick's due loop calls this directly with its own skipped count;
	 * the event fire paths ride it through #fireRow's pre-claim compose.
	 */
	async #skipLuxFire(row, nowMs) {
		const skippedAt = isoAt(nowMs);
		const skipKey = row.kind === "scheduled" && row.nextRunAt != null
			? claimHash(`${row._id}|${row.nextRunAt}|lux-skip`)
			: claimHash(`${row._id}|event:lux-skip:${randomUUID()}`);
		const skippedRow = {
			_id: `run_${skipKey}`,
			jobId: row._id,
			ownerId: row.ownerId,
			firedAt: skippedAt,
			outcome: "skipped",
			dayKey: dayKeyOf(nowMs, row.schedule?.tz),
			log: "Lux is off for this member right now — the run skipped and the skip is recorded; the schedule resumes on re-enable.",
			toolsUsed: [],
			actorAgentRef: null,
			deliveryResults: [],
			createdAt: skippedAt,
		};
		try {
			await this.runs.insertOne(skippedRow);
		} catch {
			// The occurrence's skip row already exists (a resumed beat) —
			// the moment is handled, nothing re-lands.
			return false;
		}
		await this.audit.record({
			type: "job-skipped-lux",
			actorIdentityRef: row.ownerId,
			detail: { jobId: row._id, kind: row.kind, outcome: "skipped" },
			outcome: "recorded",
		});
		this.#emitted({ type: "jobs.run.settled", jobId: row._id, ownerId: row.ownerId, houseId: row.houseId, runId: skippedRow._id, outcome: "skipped" });
		await this.#postFireTruth(row, skippedRow._id, "skipped", nowMs);
		return true;
	}

	/** The skip-forward write of record (missed occurrence, no fire). */
	async #skipMissed(row, nowMs) {
		const at = isoAt(nowMs);
		if (row.schedule?.spec?.class !== "once") {
			const next = nextOccurrence({ spec: row.schedule?.spec, tz: row.schedule?.tz }, nowMs);
			await this.jobs.updateOne({ _id: row._id }, {
				$set: { nextRunAt: next != null ? new Date(next).toISOString() : null, missedAt: at, updatedAt: at },
			});
		} else {
			// The schedule of record's copy stays in step with the row's
			// settled truth (PORCH-261): a stamped copy there would read
			// a future moment the engine settled — a stale countdown
			// never re-materializes.
			await this.jobs.updateOne({ _id: row._id }, {
				$set: {
					status: "paused",
					nextRunAt: null,
					schedule: { ...(row.schedule ?? {}), nextRunAt: null },
					missedAt: at,
					updatedAt: at,
				},
			});
		}
		await this.runs.insertOne({
			_id: `run_${claimHash(`${row._id}|${row.nextRunAt}|skipped`)}`,
			jobId: row._id,
			ownerId: row.ownerId,
			firedAt: at,
			outcome: "skipped-forward",
			dayKey: dayKeyOf(nowMs, row.schedule?.tz),
			log: "The run's moment passed while the hub could not fire — skipped forward, never burst-fired.",
			toolsUsed: [],
			actorAgentRef: null,
			deliveryResults: [],
			createdAt: at,
		});
		await this.audit.record({
			type: "job-skipped-missed",
			actorIdentityRef: row.ownerId,
			detail: { jobId: row._id, kind: row.kind, outcome: "skipped-forward" },
			outcome: "recorded",
		});
		this.#emitted({ type: "jobs.run.settled", jobId: row._id, ownerId: row.ownerId, houseId: row.houseId, outcome: "skipped-forward" });
	}

	/**
	 * One fire: the run claim (idempotent — a fired run id is consumed
	 * once; the claim id derives from the job and its due stamp, so a
	 * resumed beat re-attempting the same fire loses the unique-id race to
	 * the fire that already claimed it), the agent's trigger-envelope
	 * turn, then the post-fire truth.
	 * Returns whether this tick owned the fire.
	 */
	async #fireRow(row, nowMs, claimKey = null) {
		const at = isoAt(nowMs);
		// PORCH-306 (pair 5): the enablement predicate composes BEFORE the
		// claim — a disabled owner's fire never opens a run: the skip lands
		// its own run-history row (the honest skip, never a failure verdict
		// and never a backoff climb), the audit names it, and the next
		// occurrence advances (#postFireTruth over the skip). Re-enabling
		// never restores the skipped moment — it restores the schedule.
		if (await this.#luxClosed(row.ownerId)) {
			await this.#skipLuxFire(row, nowMs);
			return true;
		}
		const runRow = {
			_id: `run_${claimHash(claimKey ?? `${row._id}|event:${randomUUID()}`)}`,
			jobId: row._id,
			ownerId: row.ownerId,
			firedAt: at,
			outcome: null,
			dayKey: dayKeyOf(nowMs, row.schedule?.tz),
			log: null,
			toolsUsed: [],
			actorAgentRef: row.createdAgentRefs?.[row.createdAgentRefs.length - 1] ?? null,
			deliveryResults: [],
			createdAt: at,
		};
		try {
			await this.runs.insertOne(runRow);
		} catch (cause) {
			// The claim exists — a second scheduler or a resumed beat already
			// owns this fire. Never double-fire.
			if (cause?.code === 11000 || /duplicate/i.test(String(cause?.message ?? ""))) return false;
			throw cause;
		}
		await this.jobs.updateOne({ _id: row._id }, { $set: { lastRunAt: at, updatedAt: at } });
		this.#emitted({ type: "jobs.run.fired", jobId: row._id, ownerId: row.ownerId, houseId: row.houseId, runId: runRow._id, firedAt: at });

		if (typeof this.fire !== "function") {
			// The seam is not wired on this hub: the hold is recorded honestly
			// — the run logs its non-outcome, the audit names it, never a fake
			// fire.
			await this.#settleRun(runRow._id, {
				outcome: "failure",
				log: "The agent-turn fire seam is not wired on this hub — the engine held the fire and recorded it.",
			});
			await this.audit.record({
				type: "job-fire-failed",
				actorIdentityRef: row.ownerId,
				detail: { jobId: row._id, reason: "the agent-turn fire seam is not wired on this hub" },
				outcome: "failed",
			});
			await this.#postFireTruth(row, runRow._id, "failure", nowMs);
			return true;
		}
		try {
			const turn = await this.fire(row);
			await this.#finalizeRun(runRow._id, turn);
			await this.audit.record({
				type: "job-fired",
				actorIdentityRef: row.ownerId,
				detail: { jobId: row._id, kind: row.kind, runId: runRow._id, at },
				outcome: "recorded",
			});
			await this.#postFireTruth(row, runRow._id, runOutcomeOf(await this.runs.findOne({ _id: runRow._id })), nowMs);
		} catch (cause) {
			await this.#settleRun(runRow._id, {
				outcome: "failure",
				log: `The fired turn failed: ${cause?.message ?? "unknown failure"}`,
			});
			await this.audit.record({
				type: "job-fire-failed",
				actorIdentityRef: row.ownerId,
				detail: { jobId: row._id, runId: runRow._id, reason: cause?.message ?? "unknown failure" },
				outcome: "failed",
			});
			await this.#postFireTruth(row, runRow._id, "failure", nowMs);
		}
		return true;
	}

	/**
	 * The finalize of record: the fired turn settled. The agent's
	 * completion surface (job_complete) may have already written the
	 * verdict; a settled turn that never reached a completion verdict logs
	 * its non-outcome — the run history never invents one.
	 */
	async #finalizeRun(runId, turn) {
		const runRow = await this.runs.findOne({ _id: runId });
		if (!runRow || runRow.outcome != null) return;
		const toolsUsed = Array.isArray(turn?.toolsUsed) ? turn.toolsUsed : [];
		// PORCH-334: the result-payload truth of record — did the fired turn
		// land a reply? A non-outcome run with a reply (the reminder class:
		// the message IS the work) is deliverable; a hollow settle with no
		// reply is the dead payload the delivery layer must never stamp
		// delivered.
		const hasReply = Boolean(turn?.answer && typeof turn.answer.text === "string" && turn.answer.text.trim().length > 0);
		await this.runs.updateOne(
			{ _id: runId },
			{
				$set: {
					outcome: "non-outcome",
					log: "The fired turn settled without reaching a completion verdict — the run's non-outcome is the honest record.",
					toolsUsed,
					...(hasReply ? { hasReply } : {}),
					settledAt: this.now(),
				},
			},
		);
		await this.audit.record({
			type: "job-run-completed",
			actorIdentityRef: runRow.ownerId,
			detail: { jobId: runRow.jobId, runId, outcome: "non-outcome" },
			outcome: "recorded",
		});
		this.#emitted({ type: "jobs.run.settled", jobId: runRow.jobId, ownerId: runRow.ownerId, runId, outcome: "non-outcome" });
		await this.#deliverRun(await this.jobs.findOne({ _id: runRow.jobId }), await this.runs.findOne({ _id: runId }));
	}

	/** The settle write shared by completion, finalize, and failure paths. */
	async #settleRun(runId, { outcome, log = null, toolsUsed = null, settledAt = null, actorAgentRef = null }) {
		const runRow = await this.runs.findOne({ _id: runId });
		if (!runRow) return;
		const $set = { outcome, settledAt: settledAt ?? this.now() };
		if (log != null) $set.log = log;
		if (toolsUsed != null) $set.toolsUsed = toolsUsed;
		if (actorAgentRef != null) $set.actorAgentRef = actorAgentRef;
		await this.runs.updateOne({ _id: runId }, { $set });
		const updated = await this.runs.findOne({ _id: runId });
		this.#emitted({ type: "jobs.run.settled", jobId: runRow.jobId, ownerId: runRow.ownerId, runId, outcome });
		await this.#deliverRun(await this.jobs.findOne({ _id: runRow.jobId }), updated);
		return updated;
	}

	/**
	 * The delivery resolution of record (PORCH-204): after every run
	 * completes its verdict, the delivery layer resolves — per-recipient
	 * agent/plain routing, the logged fallback, the automation-attributed
	 * channel post, and the silent run's own decision row land on the run
	 * document (deliveryResults, one resolution — a run whose rows exist
	 * never re-resolves). No delivery layer wired on this hub → the
	 * deliveryResults stay empty (nothing invented, nothing silenced).
	 * A missing job row (removed between verdict and resolution) skips the
	 * resolution the same honest way.
	 */
	async #deliverRun(row, run) {
		if (!run || run.outcome == null) return run;
		if (Array.isArray(run.deliveryResults) && run.deliveryResults.length) return run;
		if (!this.delivery || !row) return run;
		const results = await this.delivery.resolveDelivery({ job: row, run });
		const at = this.now();
		await this.runs.updateOne({ _id: run._id }, { $set: { deliveryResults: Array.isArray(results) ? results : [], deliveredAt: at } });
		this.#emitted({ type: "jobs.run.delivered", jobId: row._id, ownerId: row.ownerId, houseId: row.houseId ?? null, runId: run._id, deliveryResults: Array.isArray(results) ? results : [] });
		return this.runs.findOne({ _id: run._id });
	}

	/**
	 * The post-fire truth: a one-shot job is consumed on fire (run once,
	 * never again); a recurring job's next occurrence computes from the
	 * resume moment (the tick's own beat — never this.now(): a hub that
	 * resumed across downtime skips forward). A failing verdict advances
	 * the backoff ladder — the next fire waits, log-silent and
	 * conversation-silent; a success clears it.
	 */
	async #postFireTruth(row, runId, outcome, nowMs) {
		const at = isoAt(nowMs);
		if (row.schedule?.spec?.class === "once") {
			// The schedule of record's copy stays in step with the row's
			// settled truth (PORCH-261): the consumed one-shot carries no
			// occurrence at either level.
			await this.jobs.updateOne({ _id: row._id }, {
				$set: {
					nextRunAt: null,
					schedule: { ...(row.schedule ?? {}), nextRunAt: null },
					consumedAt: at,
					updatedAt: at,
				},
			});
			return;
		}
		const failures = outcome === "failure" ? (row.backoff?.consecutiveFailures ?? 0) + 1 : 0;
		let nextMs = nextOccurrence({ spec: row.schedule?.spec, tz: row.schedule?.tz }, nowMs);
		let until = null;
		if (failures > 0) {
			const delay = Math.min(BACKOFF_BASE_MS * 2 ** (failures - 1), BACKOFF_CAP_MS);
			until = isoAt(nowMs + delay);
			if (nextMs != null && nextMs < nowMs + delay) nextMs = nowMs + delay;
			if (nextMs == null) nextMs = nowMs + delay;
		}
		await this.jobs.updateOne({ _id: row._id }, {
			$set: {
				nextRunAt: nextMs != null ? new Date(nextMs).toISOString() : null,
				backoff: { consecutiveFailures: failures, until },
				updatedAt: at,
			},
		});
	}

	/**
	 * The event-rule fire entry of record (the recognition plane and the
	 * home module's device-attribute events both arrive here — PORCH-203
	 * wires the live subscriptions over the engine's public surface):
	 * the same trigger envelope, the same run record, the same audit.
	 */
	async fireEvent({ jobId, event = null }) {
		if (!(await this.#gateEnabled())) {
			fail("E_JOBS_DISABLED", JOBS_DISABLED_COPY);
		}
		const row = await this.jobs.findOne({ _id: `job_${rawId(jobId)}` });
		if (!row) {
			fail("E_JOB_NOT_FOUND", "There is no such job of record in this engine.");
		}
		if (row.kind !== "event") {
			fail("E_JOB_BODY", "Only an event rule fires from its trigger — a scheduled job fires from its schedule.");
		}
		const nowMs = new Date(this.now()).getTime();
		const fired = await this.#fireRow(row, nowMs);
		if (!fired) {
			fail("E_RUN_NOT_FOUND", "The run's claim already belongs to a fire in flight — the engine never double-fires.");
		}
		await this.audit.record({
			type: "job-event-fired",
			actorIdentityRef: row.ownerId,
			detail: { jobId: row._id, trigger: row.trigger?.type ?? null, event: event ?? null },
			outcome: "recorded",
		});
		return { fired: true };
	}

	/**
	 * The device-state seam of record (PORCH-203): the home module's
	 * confirmed device-attribute changes arrive here — every active event
	 * rule whose trigger matches the device, the attribute, the stored
	 * condition, and the house filter fires through the ONE fireEvent path
	 * (the same trigger envelope, the same run record, the same audit, the
	 * same owner-gate check per fire). A matching rule's own failure (a
	 * lost claim race, a gate flip between match and fire) never aborts
	 * the batch: other rules belong to other houses' owners. Nothing
	 * matched → nothing fired, nothing invented.
	 */
	async fireDeviceState({ homeId = null, deviceId = null, attribute = null, value = null, at = null } = {}) {
		return this.#fireMatching({
			type: "device-state",
			homeId,
			event: { deviceId, attribute, value, homeId, at },
			matches: (trigger) => trigger.device === deviceId && trigger.attribute === attribute
				&& this.#conditionMet(trigger.condition, value),
		});
	}

	/**
	 * The recognition seam of record (PORCH-203): the engine detection
	 * bus's tracked-object facts arrive here — every active event rule
	 * watching that camera ref and class (in the event's house) fires
	 * through the ONE fireEvent path. The caller resolves the camera's
	 * house of record; an unknown house matches houseless rules only.
	 */
	async fireRecognition({ homeId = null, cameraRef = null, cls = null, at = null } = {}) {
		return this.#fireMatching({
			type: "recognition",
			homeId,
			event: { cameraRef, cls, homeId, at },
			matches: (trigger) => Array.isArray(trigger.cameraRefs) && trigger.cameraRefs.includes(cameraRef)
				&& trigger.class === cls,
		});
	}

	/** The shared event-rule matcher: one fireEvent per matching active rule. */
	async #fireMatching({ type, homeId, event, matches }) {
		if (!(await this.#gateEnabled())) {
			fail("E_JOBS_DISABLED", JOBS_DISABLED_COPY);
		}
		const rows = await this.jobs.find({});
		const matched = rows
			.filter((row) => row.kind === "event" && row.status === "active")
			.filter((row) => row.trigger?.type === type)
			.filter((row) => row.houseId == null || homeId == null || row.houseId === homeId)
			.filter((row) => {
				try {
					return Boolean(matches(row.trigger ?? {}));
				} catch {
					return false;
				}
			});
		const results = [];
		for (const row of matched) {
			try {
				await this.fireEvent({ jobId: row._id, event });
				results.push({ jobId: row._id, fired: true });
			} catch (cause) {
				// The engine never invents a fire: a lost claim race, a gate
				// flip between match and fire, or a refused event shape names
				// itself here and the rest of the batch still runs.
				results.push({ jobId: row._id, fired: false, error: cause?.code ?? "E_JOB_BODY" });
			}
		}
		return { fired: results.filter((result) => result.fired).length, results };
	}

	/**
	 * The condition comparison of record: no condition fires on any change;
	 * otherwise a numeric comparison when both sides are numeric, a string
	 * comparison otherwise. eq/ne/gt/gte/lt/lte per the trigger's own
	 * validation.
	 */
	#conditionMet(condition, value) {
		if (condition == null) return true;
		const numeric = Number.isFinite(Number(value)) && Number.isFinite(Number(condition.value));
		const left = numeric ? Number(value) : String(value ?? "");
		const right = numeric ? Number(condition.value) : String(condition.value ?? "");
		switch (condition.op) {
			case "eq": return left === right;
			case "ne": return left !== right;
			case "gt": return left > right;
			case "gte": return left >= right;
			case "lt": return left < right;
			case "lte": return left <= right;
			default: return false;
		}
	}

	/**
	 * The in-process machine of record: settles the crash-orphaned open
	 * runs first (a hub resuming across downtime re-derives nextRunAt from
	 * the recurrence spec on its first beat — the restart-recovery law,
	 * never a double fire), starts the interval, then ticks the first
	 * beat. One async tick error never kills the machine.
	 */
	start() {
		if (this.#timer) return;
		void this.settleCrashOrphans().then(() => {
			void this.tick().catch(() => {});
		});
		this.#timer = setInterval(() => {
			this.tick().catch(() => {});
		}, TICK_MS);
	}

	/**
	 * The restart-recovery write of record (PORCH-241): a fired turn that
	 * was in flight when a hub process died never settles — its open run
	 * is the crash's evidence, not a pending promise, and the boot's
	 * subsequent beats would read that open run as in-flight evidence
	 * forever (the deferral without a verdict). The boot settles every
	 * orphaned open run honestly — the run's non-outcome, the fired turn's
	 * interrupted fact — then re-derives the schedule from the FIRED truth
	 * (#postFireTruth: a one-shot is consumed, a recurring occurrence is
	 * consumed by its verdict and the next occurrence computes across the
	 * downtime). A moment that fired is never a miss: no skipped-forward
	 * run, no missedAt stamp from the recovery. Called by start() before
	 * the first beat; idempotent (an already-settled run matches nothing),
	 * and this process's own fires never qualify (only runs created before
	 * this boot ride the crash line).
	 */
	async settleCrashOrphans(nowInput = null) {
		const bootMs = nowInput != null ? new Date(nowInput).getTime() : Date.now();
		const open = await this.runs.find({ outcome: null });
		const orphans = open.filter((run) => {
			const createdAtMs = new Date(run.createdAt).getTime();
			return Number.isFinite(createdAtMs) && createdAtMs < bootMs;
		});
		for (const run of orphans) {
			await this.#settleRun(run._id, {
				outcome: "non-outcome",
				log: "The hub restarted before this fired turn settled — the run's non-outcome is the record of record.",
			});
			const row = await this.jobs.findOne({ _id: run.jobId });
			if (row && row.kind === "scheduled") {
				await this.#postFireTruth(row, run._id, "non-outcome", bootMs);
			}
			await this.audit.record({
				type: "job-restart-recovered",
				actorIdentityRef: run.ownerId,
				detail: { jobId: run.jobId, runId: run._id, outcome: "non-outcome" },
				outcome: "recorded",
			});
		}
		return { recovered: orphans.length };
	}

	stop() {
		if (this.#timer) {
			clearInterval(this.#timer);
			this.#timer = null;
		}
	}

	#emitted(envelope) {
		if (typeof this.emit === "function") {
			try {
				this.emit(envelope);
			} catch {
				/* the live fan-out never errors the domain write */
			}
		}
	}
}

/** The local day key (YYYY-MM-DD) of one instant in a timezone. */
function dayKeyOf(ms, timeZone) {
	const zone = typeof timeZone === "string" && timeZone.trim() ? timeZone.trim() : "UTC";
	return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/** The run's verdict of record as stored. */
function runOutcomeOf(runRow) {
	return runRow?.outcome ?? "non-outcome";
}

/** A surface job id passes bare ("job_..." carries it too). */
function rawId(jobId) {
	return String(jobId ?? "").trim().replace(/^job_/, "");
}

/** The deterministic claim id of one due occurrence (idempotent fire). */
function claimHash(key) {
	return createHash("sha256").update(key).digest("hex").slice(0, 32);
}
