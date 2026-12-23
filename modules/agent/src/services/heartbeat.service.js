/**
 * PORCH-206 (pair 11): the heartbeat wake — the per-agent cadence that lets
 * the member's agent wake on its own and review its todo/goal posture
 * (PORCH-I-012 PRD 6b21adc8f2d942c3d2fd42ff / TS 6b21adc8f2d942c3d2fd42fe).
 *
 * The wake is the conscience cadence, never a job: no delivery
 * configuration, no recipient selection, no channel posting, no jobs
 * integration, and no use of any job surface (Jobs drawer, Automations,
 * run history) — wake activity is auditable in the agent module's standard
 * audit rows (owner-visible) and nowhere else. Pausing or resuming jobs
 * never touches this cadence: the scheduler reads only the member agent
 * entities, the backbone service, the conversation machine, and the audit.
 *
 * Scheduler of record: one in-process interval (the jobs engine's tick
 * shape) that beats over the member agent entities. Per agent:
 *   - interval: `heartbeatMinutes` on the entity (default 30 [Assumed];
 *     the member's or owner's tuning knob; zeroed (0) means disabled and
 *     never wakes — the same zeroing a disabled or suspended agent carries).
 *   - state: `heartbeatLastWakeAt` on the entity (ordinary Mongo fields —
 *     they survive hub restarts), so recovery applies skip-forward at most
 *     ONE catch-up wake, never burst-fire.
 *   - the live-loop rule: a wake never fires while the agent is mid-turn —
 *     the due beat defers (one audited deferral row per interval) and the
 *     next interval takes it.
 *
 * Execution rides the ONE hub agent loop as conversation turns: the wake
 * turn goes through ConversationService.heartbeatTurn as an invisible
 * structured turn in the Jobs trigger-envelope class and produces the
 * agent's own verdict — act (grounded registry tool calls), report (its
 * own message into the member's most recent conversation, spoken on its
 * own watch), or quiet (nothing renders, nothing delivers; the loop's
 * ordinary stream record is the only trace). Verdicts stay agent judgment;
 * the audit row classifies what the loop actually did.
 */

import { randomUUID } from "node:crypto";

/** In-process tick cadency: the scheduler wakes this often (the jobs engine's shape). */
const TICK_MS = 15_000;

/** The default per-agent interval [Assumed, TS 11], in minutes. */
export const DEFAULT_HEARTBEAT_MINUTES = 30;

/** The interval's bounds: zeroed (0) disables the wake; the top is one day. */
export const MAX_HEARTBEAT_MINUTES = 1440;

/** The wake's envelope kind of record (TS 11 verbatim) — same value the runtime enforces. */
export const WAKE_KIND = "todo_review";

/** The wake's provenance source of record (the envelope's `source` field). */
export const WAKE_SOURCE = "agent-heartbeat";

/**
 * The review instruction of record (TS 11: "review instruction" — one
 * structured field riding the invisible envelope). One interval reviews
 * the WHOLE list — no per-goal cadences. The verdict protocol carries the
 * attribution law: the agent speaks on its own watch, never relaying a
 * job. Quiet closes EMPTY: the loop's contract lands "an empty final
 * composition stores no assistant row", so a quiet wake renders nothing,
 * delivers nothing, and writes only the loop's ordinary stream record.
 */
export const HEARTBEAT_REVIEW_INSTRUCTION = [
	"Your heartbeat wake: run your periodic self-review of your todo and goal posture from the backbone block in your context (the standing list of your open todos and active goals). This is YOUR OWN periodic self-review — never a greeting, never an introduction, never a hello: a wake opens no conversation and speaks only this turn's outcome, or closes in silence.",
	"Your verdict is your own judgment, never scheduled copy:",
	"• act — something on your list needs doing right now: do it through your tools (your todo and goal tools, or any grounded tool the work needs), and close with a short plain-language message addressed to the member only if they should hear the outcome.",
	"• report — the member themselves should hear about their list: close with one short plain-language message addressed to them. You are speaking on your OWN watch — say so plainly in your own words; you are not relaying a job, and this review never appeared as their request.",
	"• quiet — nothing needs doing and nothing needs telling: end the turn WITHOUT words — call the close_quietly tool, alone, and the turn closes with no message (your tool rounds carry their calls and nothing else). Silence is your honest verdict of record — never a failure, never an apology, never a status line, never a self-narration (a “Quiet close — my backbone is empty” reply is exactly the filler this verdict refuses).",
].join("\n");

/**
 * The heartbeat wake scheduler of record — the agent module's own cadence
 * machine (never a jobs-module component; the wake never composes with any
 * job surface).
 */
export class HeartbeatService {
	/**
	 * @param {{
	 *   memberAgents: import("@porchlight/shared").CollectionLike,
	 *     the member agent entities of record (the interval is stored per agent on its entity row).
	 *   conversations: import("./conversation.service.js").ConversationService,
	 *     the ONE conversation machine — the wake's execution seam (heartbeatTurn) and the
	 *     live-loop rule's read (isMidTurn).
	 *   backbone: import("./backbone.service.js").BackboneService | null,
	 *     the todo/goal backbone (the injected posture the wake reviews). The wake runs
	 *     uniformly with or without records — an empty list reviews quiet.
	 *   audit: import("./audit.service.js").AgentAuditService,
	 *     the ONE agent audit path — the wake's only visibility surface (owner-visible rows).
	 *   now?: () => string,
	 *   tickMs?: number,
	 *     the beat interval behind start(); tests may pass a small value or never start
	 *     and call beat() directly.
	 *   setTimer?: (fn: () => void, ms: number) => unknown,
	 *   clearTimer?: (handle: unknown) => void,
	 *     the timer injection (defaults to the process timers).
	 * }} deps
	 */
	constructor({ memberAgents, conversations, audit, backbone = null, availability = null, now = defaultNow, tickMs = TICK_MS, setTimer = null, clearTimer = null }) {
		if (!memberAgents || typeof memberAgents.find !== "function") {
			throw new TypeError("HeartbeatService: the member agent entities collection is required — the interval is stored per agent on its entity row");
		}
		if (!conversations || typeof conversations.heartbeatTurn !== "function") {
			throw new TypeError("HeartbeatService: the conversation machine is required — the wake executes through the ONE hub agent loop, never a parallel path");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("HeartbeatService: the audit service is required — the wake's only visibility is owner-visible audit rows");
		}
		this.memberAgents = memberAgents;
		this.conversations = conversations;
		this.backbone = backbone;
		this.audit = audit;
		// PORCH-306 (pair 5): the Lux availability seam of record — a
		// disabled member's wake review skips while disabled, recording its
		// skip on the audit trail (never silent) and never consuming its
		// interval (the wake stays due and fires on the first enablement's
		// beat). Absent → the wake cadence carries unchanged.
		this.availability = typeof availability === "function" ? availability : null;
		this.now = now;
		this.tickMs = tickMs;
		this.#setTimer = setTimer ?? ((fn, ms) => setInterval(fn, ms));
		this.#clearTimer = clearTimer ?? ((handle) => clearInterval(handle));
		/** @type {Map<string, boolean>} one wake in flight per member — never a second. */
		this.#firing = new Map();
		/** @type {Map<string, boolean>} a due wake deferred by the live-loop rule — one deferral row per interval. */
		this.#deferred = new Map();
		/** @type {Map<string, boolean>} a due wake skipped by the enablement predicate — one skip row per interval (PORCH-306). */
		this.#luxSkipped = new Map();
		/** @type {unknown | null} */
		this.#timer = null;
	}

	#setTimer;
	#clearTimer;
	/** @type {Map<string, boolean>} */
	#firing;
	/** @type {Map<string, boolean>} */
	#deferred;
	/** @type {Map<string, boolean>} */
	#luxSkipped;
	#timer;

	/** Start the in-process scheduler (the hub's boot starts it; graceful shutdown stops it). */
	start() {
		if (this.#timer) return;
		this.#timer = this.#setTimer(() => {
			this.beat().catch(() => {
				// A beat failure never dies the scheduler: the next beat reads the
				// store of record fresh (the same never-silent shape the engine ticks).
			});
		}, this.tickMs);
	}

	/** Stop the in-process scheduler (the hub's graceful shutdown). */
	stop() {
		if (!this.#timer) return;
		this.#clearTimer(this.#timer);
		this.#timer = null;
	}

	/** The interval of record for one entity row (default 30 [Assumed]; zeroed = disabled). */
	intervalMinutesOf(entity) {
		const n = Number(entity?.heartbeatMinutes);
		if (!Number.isFinite(n)) return DEFAULT_HEARTBEAT_MINUTES;
		if (n <= 0) return 0;
		return Math.min(Math.floor(n), MAX_HEARTBEAT_MINUTES);
	}

	/**
	 * One scheduler beat: enumerate the agent entities of record and fire
	 * every due wake (skip-forward; the live-loop rule defers a due wake
	 * whose agent is mid-turn). A beat failure on one entity never blocks
	 * the others — each fire audits its own outcome.
	 * @returns {Promise<{fired: number, deferred: number, firedWakes: object[]}>}
	 */
	async beat() {
		const entities = await this.memberAgents.find({});
		const rows = Array.isArray(entities) ? entities : [];
		let fired = 0;
		let deferred = 0;
		const firedWakes = [];
		for (const entity of rows) {
			const memberId = entity?.memberId;
			if (typeof memberId !== "string" || memberId.length === 0) continue;
			const minutes = this.intervalMinutesOf(entity);
			// Zeroed (0) — the disabled/suspended posture: no wakes, ever.
			if (minutes <= 0) continue;
			if (this.#firing.has(memberId)) continue;
			const last = typeof entity.heartbeatLastWakeAt === "string" ? Date.parse(entity.heartbeatLastWakeAt) : NaN;
			const at = Date.parse(this.now());
			// Skip-forward: the interval is due when it has fully elapsed since
			// the last wake. Every interval missed while overdue CONSUMES with
			// the single fire below (the stamp lands at fire time), so recovery
			// never burst-fires — at most one catch-up wake after any gap.
			const due = !Number.isFinite(last) || at - last >= minutes * 60_000;
			if (!due) continue;
			// The live-loop rule: a wake never fires while the agent is
			// mid-turn — the due beat defers and the next interval takes it.
			if (this.conversations.isMidTurn(memberId)) {
				deferred += 1;
				if (!this.#deferred.has(memberId)) {
					// One deferral row per due interval (not per beat): the wake
					// activity stays auditable without per-tick noise.
					this.#deferred.set(memberId, true);
					await this.audit.record({
						type: "heartbeat.wake.deferred",
						actorIdentityRef: memberId,
						detail: { agentId: entity._id ?? null, reason: "mid-turn" },
						outcome: "deferred",
					});
				}
				continue;
			}
			this.#deferred.delete(memberId);
			// PORCH-306 (pair 5): the enablement predicate composes BEFORE the
			// wake fires — a disabled member's wake review skips, the skip
			// records (one row per due interval, the deferral map's rate), and
			// the interval NEVER consumes on a skip: the wake stays due and
			// fires on the first enablement's beat (re-enabling resumes the
			// same cadence, nothing recreated).
			if (this.availability && !(await this.availability(memberId))) {
				this.#deferred.delete(memberId);
				if (!this.#luxSkipped.has(memberId)) {
					this.#luxSkipped.set(memberId, true);
					await this.audit.record({
						type: "heartbeat.wake.skipped",
						actorIdentityRef: memberId,
						detail: { agentId: entity._id ?? null, reason: "lux-disabled" },
						outcome: "skipped",
					});
				}
				continue;
			}
			this.#luxSkipped.delete(memberId);
			this.#firing.set(memberId, true);
			try {
				const wake = await this.#fire(entity, memberId);
				fired += 1;
				firedWakes.push(wake);
			} finally {
				this.#firing.delete(memberId);
			}
		}
		return { fired, deferred, firedWakes };
	}

	/**
	 * Fire ONE wake for one member: the invisible structured turn through
	 * the conversation machine, the verdict classification, the interval
	 * stamp (skip-forward consumption), and the audit row — the wake's
	 * ONLY visibility surface. A refused or failed wake still consumes its
	 * interval (no retry storm; the next interval takes it fresh).
	 * @returns {Promise<object>}
	 */
	async #fire(entity, memberId) {
		const wakeId = `wake_${randomUUID()}`;
		const firedAt = this.now();
		// The interval stamp of record lands at fire time: every interval
		// missed while the hub was offline, the agent mid-turn, or suspended
		// consumes with this one catch-up wake.
		await this.memberAgents.updateOne({ memberId }, { $set: { heartbeatLastWakeAt: firedAt } });
		try {
			const result = await this.conversations.heartbeatTurn({
				did: memberId,
				wakeId,
				instruction: HEARTBEAT_REVIEW_INSTRUCTION,
				firedAt,
			});
			await this.audit.record({
				type: "heartbeat.wake",
				actorIdentityRef: memberId,
				detail: {
					agentId: entity._id ?? null,
					wakeId,
					kind: WAKE_KIND,
					verdict: result?.verdict ?? "quiet",
					conversationId: result?.session ?? null,
					reported: Boolean(result?.reported),
					toolsUsed: Array.isArray(result?.toolsUsed) ? result.toolsUsed : [],
				},
				outcome: "recorded",
			});
			return { wakeId, verdict: result?.verdict ?? "quiet", conversationId: result?.session ?? null, reported: Boolean(result?.reported), toolsUsed: Array.isArray(result?.toolsUsed) ? result.toolsUsed : [] };
		} catch (failure) {
			// A refused/failed wake (no store wired, an execution failure) is
			// honest on the audit trail, never silent — and never a retry
			// storm: the interval was consumed above.
			await this.audit.record({
				type: "heartbeat.wake",
				actorIdentityRef: memberId,
				detail: {
					agentId: entity._id ?? null,
					wakeId,
					kind: WAKE_KIND,
					verdict: null,
					error: failure?.message ?? "unknown failure",
					code: failure?.code ?? null,
				},
				outcome: "failed",
			});
			return { wakeId, verdict: null, error: failure?.message ?? "unknown failure" };
		}
	}
}

function defaultNow() {
	return new Date().toISOString();
}

export default HeartbeatService;
