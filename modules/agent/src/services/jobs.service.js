import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

/**
 * The scheduled-jobs family (PORCH-194, PORCH-I-013 pair 6): the hub
 * scheduler and the member's jobs of record. Jobs are member-scoped
 * documents in the agent module's store; the scheduler is IN-PROCESS
 * machinery (runtime-setup provisioned, `scheduler` consumer of record —
 * never a sidecar, never a separate process).
 *
 * The fire path: a job fires an agent-initiated turn under the member's
 * assigned profile — the prompt composes the turn, the loop runs with
 * tools under the same delegation law and owner gates, and the result
 * arrives as a live agent message in the member's standing conversation
 * (the SAME send seam and fan-out family every member turn rides). A
 * reminder is the simple kind: the message lands at the time. A recurring
 * job runs fresh work composed at run time — never a stored snapshot. A
 * job whose tools fall out of scope mid-life produces the plain refusal
 * in its own turn (the delegation refusal, audited), never a silent skip.
 *
 * The missed-run law (Brian's rules, confirmed at build): a hub down or
 * asleep across a fire time NEVER burst-fires. An occurrence older than
 * the fire grace never fires late: a recurring job skips forward to its
 * next future occurrence (computed from the resume moment), a one-shot
 * reminder is consumed as missed (marked so, audited, never invented into
 * a catch-up message). Within the grace window a due occurrence fires at
 * the first tick — real-time precision bounded only by the tick cadence.
 *
 * Timezone from the member's browser: the client sends it at creation
 * (the conversation send carries it; the jobs surface stores it on the
 * job) and the schedule interprets in that timezone.
 */

/** In-process tick cadency: the scheduler wakes this often. */
const TICK_MS = 15_000;
/**
 * The fire grace: an occurrence at most this far in the past still fires
 * at the first tick (bounded real-time precision). Any older occurrence
 * rides the missed-run policy — skip forward, never fire late.
 */
const FIRE_GRACE_MS = 60_000;

const DAY_ALIASES = Object.freeze(Object.fromEntries([
	["sun", 0], ["sunday", 0],
	["mon", 1], ["monday", 1],
	["tue", 2], ["tues", 2], ["tuesday", 2],
	["wed", 3], ["weds", 3], ["wednesday", 3],
	["thu", 4], ["thur", 4], ["thurs", 4], ["thursday", 4],
	["fri", 5], ["friday", 5],
	["sat", 6], ["saturday", 6],
]));

/** The owner gate of record for this family. */
export const JOBS_GATE_KEY = "jobs";

/**
 * The one failure shape is the module's `fail`. The jobs vocabulary rides
 * the transport's STATUS_BY_CODE (E_JOBS_DISABLED 503, E_JOB_NOT_FOUND
 * 404, E_JOB_SCHEDULE_INVALID / E_JOB_TIMEZONE_INVALID / E_JOB_BODY 400).
 */

/** Plain-language copy of record for a disabled family. */
export const JOBS_DISABLED_COPY =
	"Scheduled jobs are switched off by the household's owner right now — nothing can be scheduled and nothing fires.";

/**
 * The fire-path composition of record (superseded shape, Dec 15, 2026 —
 * the trigger-envelope law): the prompt composes the job INSTRUCTION that
 * rides the runtime's trigger envelope — invisible turn context, never a
 * member message, rendered nowhere in the transcript. A reminder
 * delivers its message at the time; a recurring job runs fresh work
 * composed at run time — live context and the member's tools, never a
 * stored snapshot.
 */
export function fireComposition(job) {
	if (!job || typeof job !== "object") {
		fail("E_JOB_BODY", "A job fire composes its turn from the job of record — nothing else fires an agent turn.");
	}
	if (job.kind === "reminder") {
		return `The reminder the member scheduled is going off now. Deliver it to the member plainly, as your own message in this conversation: “${job.prompt}”.`;
	}
	return `Your scheduled job is running now. Do its work fresh from the live context and your tools — never a stored copy — then deliver the result to the member as your own message in this conversation. The job's instruction: “${job.prompt}”.`;
}

/**
 * Parse a `HH:mm` wall clock (24h). Returns {hour, minute} or null.
 * @returns {{hour: number, minute: number} | null}
 */
export function parseWallClock(text) {
	const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text ?? "").trim());
	if (!match) return null;
	return { hour: Number(match[1]), minute: Number(match[2]) };
}

/**
 * Parse the recurring schedule grammar of record (build-confirmed):
 *   - interval:            "every 6 hours" / "every 30 minutes" / "every 2 days" / "weeks"
 *   - daily wall clock:    "daily at 09:30"
 *   - time-of-week:        "weekly at 18:00 on fri" (day names or three-letter, comma-separated)
 * Returns a normalized descriptor or null (refusal is the caller's).
 * @returns {{class: "interval", ms: number} | {class: "daily", hour: number, minute: number} | {class: "weekly", hour: number, minute: number, days: number[]} | null}
 */
export function parseRecurringSchedule(text) {
	const raw = String(text ?? "").trim().toLowerCase();
	const interval = /^every\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)$/.exec(raw);
	if (interval) {
		const count = Number(interval[1]);
		if (!(count >= 1) || !(count <= 3650)) return null;
		const unit = interval[2];
		const ms =
			unit.startsWith("minute") || unit === "mins" ? count * 60_000
			: unit.startsWith("hour") || unit === "hrs" ? count * 3_600_000
			: unit.startsWith("day") ? count * 86_400_000
			: count * 7 * 86_400_000;
		return { class: "interval", ms };
	}
	const daily = /^daily\s+at\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
	if (daily) {
		return { class: "daily", hour: Number(daily[1]), minute: Number(daily[2]) };
	}
	const weekly = /^weekly\s+at\s+([01]\d|2[0-3]):([0-5]\d)\s+on\s+([a-z, ]+)$/.exec(raw);
	if (weekly) {
		const time = parseWallClock(`${weekly[1]}:${weekly[2]}`);
		const days = weekly[3].split(",").map((part) => DAY_ALIASES[part.trim()]).map((v) => (v == null ? -1 : v));
		if (!time || days.some((day) => !Number.isInteger(day) || day < 0)) return null;
		return { class: "weekly", hour: time.hour, minute: time.minute, days: [...new Set(days)] };
	}
	return null;
}

/**
 * The minute offset (from UTC) one real instant carries in a timezone —
 * the wall clock it renders as. DST edges resolve by iteration.
 * @param {Date} instant
 * @param {string} timeZone
 * @returns {number} offset minutes (local = UTC + offset)
 */
function tzOffsetMinutes(instant, timeZone) {
	const formatter = new Intl.DateTimeFormat("en-US", {
		timeZone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
		hour: "2-digit", minute: "2-digit", second: "2-digit",
	});
	const parts = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
	const asUTC = Date.UTC(
		Number(parts.year), Number(parts.month) - 1, Number(parts.day),
		Number(parts.hour) % 24, Number(parts.minute), Number(parts.second),
	);
	return (asUTC - instant.getTime()) / 60_000;
}

/**
 * The UTC instant whose wall clock in `timeZone` is the given local
 * fields. DST edges resolve by iteration: a stable instant only returns
 * when the clock exists on that calendar day (a spring-forward gap
 * returns NaN; a fall-back double-clock resolves to one of its two
 * instants).
 */
function wallClockInstant(year, month, day, hour, minute, timeZone) {
	const naive = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
	let resolved = naive - tzOffsetMinutes(new Date(naive), timeZone) * 60_000;
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const next = naive - tzOffsetMinutes(new Date(resolved), timeZone) * 60_000;
		if (next === resolved) break;
		resolved = next;
	}
	if (naive - tzOffsetMinutes(new Date(resolved), timeZone) * 60_000 !== resolved) return NaN;
	return resolved;
}

/** The weekday index of one instant in a timezone (0=Sunday), or -1. */
function weekdayIndexOf(timeZone, millis) {
	const label = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" })
		.formatToParts(new Date(millis)).find((part) => part.type === "weekday")?.value?.toLowerCase() ?? "";
	return DAY_ALIASES[label] ?? -1;
}

/**
 * Parse the reminder schedule of record: an ISO datetime. A wall-clock
 * form (`YYYY-MM-DDTHH:mm`, no offset) interprets in the member's
 * timezone; a full ISO form (offset or Z) is an absolute instant.
 * @returns {number} UTC millis or NaN
 */
function reminderInstant(text, timeZone) {
	const raw = String(text ?? "").trim();
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(raw)) {
		const absolute = new Date(raw);
		if (!Number.isNaN(absolute.getTime()) && /(Z|[+-]\d{2}:?\d{2})$/.test(raw)) return absolute.getTime();
		return NaN;
	}
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(raw);
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	if (timeZone) return wallClockInstant(year, month, day, hour, minute, timeZone);
	return Date.UTC(year, month - 1, day, hour, minute);
}

/**
 * The next occurrence strictly after `after` (UTC millis), computed from
 * the job's kind, schedule, and timezone — the ONE recurrence-computing
 * seam, pure and testable. Null when no next occurrence exists (a
 * schedule in the past), which callers map to plain language.
 * @param {{kind: string, schedule: string, timezone: string|null}} job
 * @param {number} after UTC millis boundary (exclusive)
 * @returns {number | null}
 */
export function nextOccurrence({ kind, schedule, timezone }, after) {
	const tz = typeof timezone === "string" && timezone.trim() ? timezone.trim() : null;
	if (kind === "reminder") {
		const instant = reminderInstant(schedule, tz);
		if (Number.isNaN(instant)) return null;
		return instant > after ? instant : null;
	}
	const parsed = parseRecurringSchedule(schedule);
	if (!parsed) return null;
	if (parsed.class === "interval") {
		return after + parsed.ms;
	}
	// Wall-clock classes ride the timezone (absent → UTC).
	const localYMD = (millis) => {
		const parts = Object.fromEntries(
			new Intl.DateTimeFormat("en-US", {
				timeZone: tz ?? "UTC", hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
			}).formatToParts(new Date(millis)).map((part) => [part.type, part.value]),
		);
		return [Number(parts.year), Number(parts.month), Number(parts.day)];
	};
	const zone = tz ?? "UTC";
	const [year, month, day] = localYMD(after + 60_000);
	if (parsed.class === "daily") {
		const candidates = [];
		for (let offset = 0; offset <= 1; offset += 1) {
			const inst = wallClockInstant(year, month, day + offset, parsed.hour, parsed.minute, zone);
			if (Number.isFinite(inst) && inst > after) candidates.push(inst);
		}
		return candidates.sort((a, b) => a - b)[0] ?? null;
	}
	// Time-of-week: scan the next ten calendar days anchored on the local
	// date, keep only the days of record whose wall-clock resolves beyond
	// `after`, and take the soonest.
	const wanted = new Set(parsed.days);
	const candidates = [];
	for (let offset = 0; offset < 10; offset += 1) {
		const [y, mo, d] = localYMD(after + 60_000 + offset * 86_400_000);
		const inst = wallClockInstant(y, mo, d, parsed.hour, parsed.minute, zone);
		if (!Number.isFinite(inst) || inst <= after) continue;
		if (!wanted.has(weekdayIndexOf(zone, inst))) continue;
		candidates.push(inst);
	}
	return candidates.sort((a, b) => a - b)[0] ?? null;
}

/** One job row's family-facing projection (what, when, next run). */
export function jobProjection(row) {
	if (!row) return null;
	return {
		jobId: row._id,
		kind: row.kind,
		prompt: row.prompt,
		schedule: row.schedule,
		timezone: row.timezone ?? null,
		active: !!row.active,
		nextRunAt: row.nextRunAt ?? null,
		lastRunAt: row.lastRunAt ?? null,
		missedAt: row.missedAt ?? null,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt ?? null,
	};
}

/**
 * The hub scheduler and the member's jobs service of record.
 */
export class JobsService {
	/**
	 * @param {{
	 *   jobs: import("@porchlight/shared").CollectionLike, the "member_jobs" collection
	 *   audit: import("./audit.service.js").AgentAuditService,
	 *   gates: { enabled: (toolKey: string) => Promise<boolean> }, the owner tool gates (family "jobs")
	 *   fire?: ((job: object) => Promise<object>) | null,
	 *     The fire seam: the agent-initiated turn of record (bound once the
	 *     assembly finishes building the conversation service — a lazy wire,
	 *     never a parallel path). The job row carries its provenance of
	 *     record (jobId, conversationId — the conversation it was scheduled
	 *     from, PORCH-194 ac-7); the seam rides the conversation's
	 *     scheduled-fire path (the trigger envelope), never a member send.
	 *     Absent → the scheduler holds (a hub that
	 *     never wires the seam records the hold, never a fake fire).
	 *   now?: () => string,
	 * }} deps
	 */
	constructor({ jobs, audit, gates, fire = null, now = defaultNow }) {
		if (!jobs || typeof jobs.insertOne !== "function") {
			throw new TypeError("JobsService: the member_jobs collection is required (member-scoped documents in the agent store)");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("JobsService: the agent audit service is required (job writes and fires are audited, never silent)");
		}
		if (!gates || typeof gates.enabled !== "function") {
			throw new TypeError("JobsService: the owner tool gates are required — the jobs family's gate decides the whole existence (never fires, never advertises when off)");
		}
		if (fire != null && typeof fire !== "function") {
			throw new TypeError("JobsService: fire must be the agent-turn seam (the member conversation's send) or null");
		}
		this.jobs = jobs;
		this.audit = audit;
		this.gates = gates;
		this.fire = fire;
		this.now = now;
		this.#timer = null;
	}

	#timer;

	/**
	 * The lazy fire-seam wire (the conversation service builds after this
	 * service in the assembly — the thunk resolves it, never a parallel path).
	 */
	bindFire(fire) {
		if (typeof fire !== "function") {
			throw new TypeError("JobsService.bindFire: the agent-turn seam is required");
		}
		this.fire = fire;
	}

	/** The member's browser timezone validation of record; null carries (UTC). */
	#assertTimezone(timezone) {
		if (timezone == null || (typeof timezone === "string" && timezone.trim() === "")) return null;
		if (typeof timezone !== "string") {
			fail("E_JOB_TIMEZONE_INVALID", "The timezone must be the browser's own zone name (for example America/New_York).");
		}
		try {
			new Intl.DateTimeFormat("en-US", { timeZone: timezone.trim() });
		} catch {
			fail("E_JOB_TIMEZONE_INVALID", `The timezone "${timezone.trim()}" is not a zone this hub knows — send the browser's own zone name.`);
		}
		return timezone.trim();
	}

	/** The schedule resolution of record; returns the computed first nextRunAt. */
	#assertSchedule({ kind, schedule, timezone }, after) {
		if (kind !== "reminder" && kind !== "recurring") {
			fail("E_JOB_BODY", "A job is a one-shot reminder or a recurring job — nothing else is scheduled here.");
		}
		if (typeof schedule !== "string" || !schedule.trim()) {
			fail("E_JOB_SCHEDULE_INVALID", "A job carries a schedule: a reminder names its time, a recurring job names its interval or time-of-week.");
		}
		const next = nextOccurrence({ kind, schedule, timezone }, after);
		if (next == null) {
			fail(
				"E_JOB_SCHEDULE_INVALID",
				kind === "reminder"
					? "That reminder time is not an upcoming moment (formats: “YYYY-MM-DDTHH:mm” in your timezone, or a full date-time with offset) — set a time in the future."
					: "That schedule is not one this hub reads — recurring jobs say “every 6 hours”, “daily at 09:30”, or “weekly at 18:00 on fri” (interval or time-of-week).",
			);
		}
		return next;
	}

	/**
	 * The creation path of record — the agent tool surface and the member
	 * surface both ride it. Member-scoped: the job carries ONLY its actor's
	 * member id, and the conversation it was scheduled from (its fire's
	 * provenance of record, PORCH-194 ac-7 — the tool authority's session;
	 * null only where no session context ever existed). A disabled family
	 * refuses plainly and stores nothing.
	 */
	async create({ actorDid, kind, prompt, schedule, timezone = null, conversationId = null }) {
		if (typeof actorDid !== "string" || !actorDid) {
			fail("E_VALIDATION", "Every job names its member.");
		}
		if (!(await this.gates.enabled(JOBS_GATE_KEY))) {
			fail("E_JOBS_DISABLED", JOBS_DISABLED_COPY);
		}
		if (typeof prompt !== "string" || !prompt.trim()) {
			fail("E_JOB_BODY", "A job carries what the agent runs when it fires — the prompt is required.");
		}
		const tz = this.#assertTimezone(timezone);
		if (conversationId != null && (typeof conversationId !== "string" || !conversationId.trim())) {
			fail("E_JOB_BODY", "A job's originating conversation names a real conversation id (or carries none).");
		}
		const nowMs = new Date(this.now()).getTime();
		const first = this.#assertSchedule({ kind, schedule, timezone: tz }, nowMs);
		const at = this.now();
		const row = {
			_id: `job_${randomUUID()}`,
			memberId: actorDid,
			kind,
			prompt: prompt.trim(),
			schedule: schedule.trim(),
			timezone: tz,
			conversationId: conversationId != null ? conversationId.trim() : null,
			active: true,
			nextRunAt: new Date(first).toISOString(),
			lastRunAt: null,
			missedAt: null,
			createdAt: at,
			updatedAt: at,
		};
		await this.jobs.insertOne(row);
		await this.audit.record({
			type: "job-created",
			actorIdentityRef: actorDid,
			detail: { jobId: row._id, kind, schedule: row.schedule, timezone: tz, conversationId: row.conversationId, via: "schedule-job" },
			outcome: "recorded",
		});
		return { job: row };
	}

	/** The member's jobs of record (what, when, next run), soonest first. */
	async list(actorDid) {
		const rows = await this.jobs.find({});
		return rows
			.filter((row) => row.memberId === actorDid)
			.sort((a, b) =>
				(a.nextRunAt ?? "9999").localeCompare(b.nextRunAt ?? "9999") || (a.createdAt < b.createdAt ? 1 : -1),
			)
			.map((row) => jobProjection(row));
	}

	/** One member-scoped job of record; a cross-member reference resolves NOTHING. */
	async #ownJob(actorDid, jobId) {
		const row = await this.jobs.findOne({ _id: `job_${rawJobId(jobId)}` });
		if (!row || row.memberId !== actorDid) {
			fail("E_JOB_NOT_FOUND", "There is no such job on your jobs list.");
		}
		return row;
	}

	/**
	 * One management write: pause/resume (active), edit (prompt/schedule/
	 * timezone). Resume recomputes the next occurrence from now (an old
	 * reminder refuses plainly — never fires late, per the missed-run law).
	 */
	async update({ actorDid, jobId, active = null, prompt = null, schedule = null, timezone = null }) {
		if (!(await this.gates.enabled(JOBS_GATE_KEY))) {
			fail("E_JOBS_DISABLED", JOBS_DISABLED_COPY);
		}
		const row = await this.#ownJob(actorDid, jobId);
		const at = this.now();
		const $set = { updatedAt: at };
		const actions = [];
		if (prompt != null) {
			if (typeof prompt !== "string" || !prompt.trim()) {
				fail("E_JOB_BODY", "A job's prompt cannot be empty — say what the agent runs when it fires.");
			}
			$set.prompt = prompt.trim();
			actions.push("prompt");
		}
		if (schedule != null || timezone != null) {
			const tz = timezone != null ? this.#assertTimezone(timezone) : (row.timezone ?? null);
			const kindSchedule = schedule != null ? schedule : row.schedule;
			const nowMs = new Date(this.now()).getTime();
			const next = nextOccurrence({ kind: row.kind, schedule: String(kindSchedule), timezone: tz }, nowMs);
			if (next == null) {
				fail("E_JOB_SCHEDULE_INVALID", "That updated schedule resolves to no upcoming moment — give it a future one.");
			}
			$set.schedule = String(kindSchedule).trim();
			$set.timezone = tz;
			$set.nextRunAt = new Date(next).toISOString();
			$set.missedAt = null;
			actions.push("schedule");
		}
		if (active != null) {
			if (typeof active !== "boolean") {
				fail("E_JOB_BODY", "A job's pause and resume carry the active flag as a real true or false.");
			}
			if (!active) {
				$set.active = false;
				actions.push("paused");
			} else {
				$set.active = true;
				// Resume recomputes skip-forward from now — a paused occurrence
				// that has already passed never burst-fires.
				const nowMs = new Date(this.now()).getTime();
				const next = nextOccurrence({ kind: row.kind, schedule: row.schedule, timezone: row.timezone ?? null }, nowMs);
				if (next == null) {
					fail(
						"E_JOB_SCHEDULE_INVALID",
						row.kind === "reminder"
							? "That reminder's time has already passed — edit it to a future time, then resume."
							: "That schedule resolves to no upcoming moment — edit it, then resume.",
					);
				}
				$set.nextRunAt = new Date(next).toISOString();
				$set.missedAt = null;
				actions.push("resumed");
			}
		}
		if (actions.length === 0) {
			fail("E_JOB_BODY", "A job edit carries at least one change — prompt, schedule, timezone, or the pause/resume flag.");
		}
		await this.jobs.updateOne({ _id: row._id }, { $set });
		const updated = await this.jobs.findOne({ _id: row._id });
		await this.audit.record({
			type: "job-updated",
			actorIdentityRef: actorDid,
			detail: { jobId: row._id, actions, via: "jobs-surface" },
			outcome: "recorded",
		});
		return { job: updated };
	}

	/** The delete of record: one member-scoped row, audited, gone for good. */
	async remove({ actorDid, jobId }) {
		const row = await this.#ownJob(actorDid, jobId);
		await this.jobs.deleteOne({ _id: row._id });
		await this.audit.record({
			type: "job-deleted",
			actorIdentityRef: actorDid,
			detail: { jobId: row._id, kind: row.kind, via: "jobs-surface" },
			outcome: "recorded",
		});
		return { deleted: true };
	}

	/**
	 * One scheduler tick (the in-process machine's whole beat — also the
	 * test seam: time rides in as data through `now`, the interval never
	 * runs in any test). Every due job within the fire grace fires its
	 * agent-initiated turn; every older occurrence rides the missed-run
	 * policy (skip forward — a recurring job advances, a reminder is
	 * consumed as missed — and ZERO catch-up messages exist). A disabled
	 * family gate holds the whole beat: nothing fires, nothing advances.
	 */
	async tick(nowInput = null) {
		const nowMs = nowInput != null ? new Date(nowInput).getTime() : new Date(this.now()).getTime();
		if (!(await this.gates.enabled(JOBS_GATE_KEY))) {
			return { fired: 0, skipped: 0, held: "gate-off" };
		}
		const rows = await this.jobs.find({});
		const due = rows
			.filter((row) => row.active && typeof row.nextRunAt === "string" && row.nextRunAt && new Date(row.nextRunAt).getTime() <= nowMs)
			.sort((a, b) => (a.nextRunAt < b.nextRunAt ? -1 : 1));
		let fired = 0;
		let skipped = 0;
		for (const row of due) {
			const overdue = nowMs - new Date(row.nextRunAt).getTime();
			if (overdue > FIRE_GRACE_MS) {
				// The missed-run law: the occurrence never fires late. A
				// recurring job skips to its next future occurrence from the
				// resume moment; a one-shot reminder is consumed as missed.
				skipped += 1;
				await this.#skipMissed(row, nowMs);
				continue;
			}
			fired += 1;
			await this.#fireRow(row, nowMs);
		}
		return { fired, skipped, held: null };
	}

	/** The skip-forward write of record (missed occurrence, no fire). */
	async #skipMissed(row, nowMs) {
		if (row.kind === "recurring") {
			const next = nextOccurrence({ kind: row.kind, schedule: row.schedule, timezone: row.timezone ?? null }, nowMs);
			await this.jobs.updateOne({ _id: row._id }, {
				$set: { nextRunAt: next != null ? new Date(next).toISOString() : null, lastRunAt: row.lastRunAt ?? null, missedAt: this.#isoAt(nowMs), updatedAt: this.#isoAt(nowMs) },
			});
		} else {
			await this.jobs.updateOne({ _id: row._id }, {
				$set: { active: false, nextRunAt: null, missedAt: this.#isoAt(nowMs), updatedAt: this.#isoAt(nowMs) },
			});
		}
		await this.audit.record({
			type: "job-skipped-missed",
			actorIdentityRef: row.memberId,
			detail: { jobId: row._id, kind: row.kind, nextRunAt: row.nextRunAt, outcome: "skipped-forward" },
			outcome: "recorded",
		});
	}

	/** One fire: the agent-initiated turn of record + the row's post-fire truth. */
	async #fireRow(row, nowMs) {
		const at = this.#isoAt(nowMs);
		await this.jobs.updateOne({ _id: row._id }, { $set: { lastRunAt: at + "", updatedAt: at } });
		if (typeof this.fire !== "function") {
			// The seam is not wired (a test hub without the conversation):
			// the hold is recorded honestly — the row keeps its due stamp and
			// the audit names it, never a fake fire.
			await this.audit.record({
				type: "job-fire-failed",
				actorIdentityRef: row.memberId,
				detail: { jobId: row._id, reason: "the agent-turn fire seam is not wired on this hub" },
				outcome: "failed",
			});
			return;
		}
		try {
			await this.fire(row);
			await this.audit.record({
				type: "job-fired",
				actorIdentityRef: row.memberId,
				detail: { jobId: row._id, kind: row.kind, at },
				outcome: "recorded",
			});
		} catch (cause) {
			await this.audit.record({
				type: "job-fire-failed",
				actorIdentityRef: row.memberId,
				detail: { jobId: row._id, reason: cause?.message ?? "unknown failure" },
				outcome: "failed",
			});
		}
		// Post-fire truth: a reminder is spent (one-shot, consumed); a
		// recurring job's next occurrence computes from the RESUME moment —
		// the tick's own beat (never this.now(): a hub that resumed across
		// downtime skips forward from its resume instant, the missed-run
		// law), never a stored snapshot's clock.
		if (row.kind === "reminder") {
			await this.jobs.updateOne({ _id: row._id }, { $set: { active: false, nextRunAt: null, updatedAt: at + "" } });
		} else {
			const next = nextOccurrence({ kind: row.kind, schedule: row.schedule, timezone: row.timezone ?? null }, nowMs);
			await this.jobs.updateOne({ _id: row._id }, {
				$set: { nextRunAt: next != null ? new Date(next).toISOString() : null, updatedAt: at + "" },
			});
		}
	}

	#isoAt(ms) {
		return new Date(Number.isFinite(ms) ? ms : new Date(this.now()).getTime()).toISOString();
	}

	/**
	 * The in-process machine of record (the hub's runtime-setup provisioned
	 * scheduler): starts the interval, ticks immediately on boot (a hub
	 * resuming across downtime applies the skip-forward law on its first
	 * beat), and never lets one async tick error the machine.
	 */
	start() {
		if (this.#timer) return;
		this.#timer = setInterval(() => {
			this.tick().catch(() => {});
		}, TICK_MS);
		void this.tick().catch(() => {});
	}

	stop() {
		if (this.#timer) {
			clearInterval(this.#timer);
			this.#timer = null;
		}
	}
}

/** A member-surface job id passes bare ("job_..." carries it too). */
function rawJobId(jobId) {
	return String(jobId ?? "").trim().replace(/^job_/, "");
}

function defaultNow() {
	return new Date().toISOString();
}
