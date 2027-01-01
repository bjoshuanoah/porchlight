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

import { randomUUID, createHash } from "node:crypto";
import { isEffectivelyEmpty } from "@porchlight/agent-runtime";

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

/** PORCH-340: one day in milliseconds — the decay ladder's base rung. */
const DAY_MS = 24 * 3_600_000;

/**
 * PORCH-340 (pair 11, check-in decay): the ladder of record — the member
 * engaged carries a one-day ceiling, a member silence widens it to three
 * days, and a held silence widens it to five. Read as approximate
 * day-boundaries, never a schedule.
 */
const CHECKIN_RUNGS_MS = [DAY_MS, 3 * DAY_MS, 5 * DAY_MS];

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
		// PORCH-340: the pass machinery's exit seams — the qualifying-post
		// delivery, the relevance resolution, and the engagement read all
		// ride the ONE conversation machine.
		for (const seam of ["deliverWakePost", "lastMemberMessageAt"]) {
			if (typeof conversations[seam] !== "function") {
				throw new TypeError(`HeartbeatService: the conversation machine must carry ${seam} — the wake's qualifying exits compose through it`);
			}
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
	 * the conversation machine, then the waking machinery's exit law —
	 * the deterministic quiet (PORCH-340) — and the audit row — the wake's
	 * ONLY visibility surface. A refused or failed wake still consumes its
	 * interval (no retry storm; the next interval takes it fresh).
	 *
	 * The exit law of record (pair 11, Jan 1 amendments): the pass is not
	 * a conversation. Its exit composes BEFORE any family write:
	 *   1. a queued check-in whose decay rung opened delivers first
	 *      (a holding gate, never a dropping gate);
	 *   2. a posture change since the last settled wake is the real
	 *      change — the pass's qualifying copy is the report of record and
	 *      posts to the RELEVANT conversation (routing inside the
	 *      conversation machine);
	 *   3. NOTHING NEW is structural silence: a wake whose review finds
	 *      no posture change composes filler status narration only — the
	 *      machinery suppresses it (zero conversation writes, zero fan
	 *      out, zero rendered rows), and the only surviving exit is a
	 *      qualifying check-in gated by the decay ladder (a held one
	 *      queues on the wake state, never drops, never burst-delivers).
	 * Silence is machinery-decided on the nothing-new shape; model
	 * judgment that reaches only for narration fails (the persona is
	 * never load-bearing for silence — ac-4's law).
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
			const state = await this.#readWakeState(memberId);
			// 1. The held check-in's window opens — the queued copy delivers
			// on this wake's clock, before the fresh review runs (never
			// burst-delivered: one queued slot, taken exactly once).
			const deliveredQueued = await this.#deliverQueuedCheckin(memberId, wakeId, state);
			const pass = await this.conversations.heartbeatTurn({
				did: memberId,
				wakeId,
				instruction: HEARTBEAT_REVIEW_INSTRUCTION,
				firedAt,
			});
			const postureHash = await this.#postureHash(memberId, entity);
			const postureChanged = state.postureHash == null || state.postureHash !== postureHash;
			const exit = await this.#settleExit({ memberId, wakeId, state, pass, postureHash, postureChanged });
			// The state of record persists after the exit: the settled
			// posture snapshot, the per-conversation check-in stamps, and
			// the single held check-in slot (still queued, never dropped).
			const nextCheckinAt = { ...(state.checkinAt ?? {}) };
			if (exit.deliveredCheckinAt) nextCheckinAt[exit.deliveredCheckinAt.sessionId] = exit.deliveredCheckinAt.at;
			const nextPending = exit.heldCheckin ?? null;
			const nextState = { postureHash, postureAt: this.now(), checkinAt: nextCheckinAt, pendingCheckin: nextPending };
			await this.memberAgents.updateOne({ memberId }, { $set: { wake: nextState } });
			const detail = {
				agentId: entity._id ?? null,
				wakeId,
				kind: WAKE_KIND,
				verdict: exit.verdict,
				conversationId: pass.session ?? null,
				routed: exit.routed ?? null,
				routingSignal: exit.signal ?? null,
				reported: exit.verdict === "report",
				toolsUsed: Array.isArray(pass.toolsUsed) ? pass.toolsUsed : [],
				postureChanged,
				suppressed: exit.suppressed ?? null,
				checkin: exit.checkin ?? null,
				...(exit.silenceReason ? { silenceReason: exit.silenceReason } : {}),
				...(deliveredQueued ? { queuedCheckinDelivered: deliveredQueued } : {}),
			};
			await this.audit.record({
				type: "heartbeat.wake",
				actorIdentityRef: memberId,
				detail,
				outcome: "recorded",
			});
			return {
				wakeId,
				verdict: exit.verdict,
				conversationId: pass.session ?? null,
				routed: exit.routed ?? null,
				reported: exit.verdict === "report",
				toolsUsed: Array.isArray(pass.toolsUsed) ? pass.toolsUsed : [],
				suppressed: exit.suppressed ?? null,
				checkin: exit.checkin ?? null,
			};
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

	/** The wake state of record on the member agent entity (graceful on absent rows). */
	async #readWakeState(memberId) {
		const rows = typeof this.memberAgents.findOne === "function"
			? await this.memberAgents.findOne({ memberId })
			: (Array.isArray(await this.memberAgents.find({})) ? await this.memberAgents.find({}) : []);
		const row = Array.isArray(rows) ? (rows.find((entry) => entry?.memberId === memberId) ?? null) : rows;
		const wake = row?.wake ?? null;
		return {
			postureHash: typeof wake?.postureHash === "string" ? wake.postureHash : null,
			postureAt: typeof wake?.postureAt === "string" ? wake.postureAt : null,
			checkinAt: wake?.checkinAt && typeof wake.checkinAt === "object" && !Array.isArray(wake.checkinAt) ? wake.checkinAt : {},
			pendingCheckin: wake?.pendingCheckin && typeof wake.pendingCheckin === "object" && typeof wake.pendingCheckin.text === "string" ? wake.pendingCheckin : null,
		};
	}

	/**
	 * The posture fingerprint of record: the agent's OPEN todos and ACTIVE
	 * goals (the review's whole list, scopes and session binding riding),
	 * hashed deterministically. A change here is a real change of record —
	 * reads compose nothing, so a read-only wake stays on its old
	 * fingerprint and composes as the nothing-new shape.
	 */
	async #postureHash(memberId, entity) {
		const empty = sha256Json({ todos: [], goals: [] });
		if (!this.backbone || typeof this.backbone.todos?.find !== "function" || typeof this.backbone.goals?.find !== "function") {
			return empty;
		}
		const agentId = entity?._id ?? null;
		if (!agentId) return empty;
		const [todoRows, goalRows] = await Promise.all([
			this.backbone.todos.find({ memberId, agentId, status: "open" }),
			this.backbone.goals.find({ memberId, agentId, status: "active" }),
		]);
		const shape = {
			todos: (Array.isArray(todoRows) ? todoRows : [])
				.map((row) => ({ id: row._id, title: row.title, scope: row.scope, status: row.status, ...(row.sessionId ? { sessionId: row.sessionId } : {}), ...(row.goalRef ? { goalRef: row.goalRef } : {}) }))
				.sort((a, b) => String(a.id).localeCompare(String(b.id))),
			goals: (Array.isArray(goalRows) ? goalRows : [])
				.map((row) => ({ id: row._id, objective: row.objective, completionCondition: row.completionCondition, scope: row.scope, status: row.status, ...(row.sessionId ? { sessionId: row.sessionId } : {}) }))
				.sort((a, b) => String(a.id).localeCompare(String(b.id))),
		};
		return sha256Json(shape);
	}

	/**
	 * PORCH-340: the pass's exit law (deterministic; never model judgment).
	 * @returns {Promise<{ verdict: string, routed: string | null, signal: string | null,
	 *   suppressed: string | null, checkin: string | null, silenceReason: string | null,
	 *   deliveredCheckinAt: { sessionId: string, at: string } | null, heldCheckin: object | null }>}
	 */
	async #settleExit({ memberId, wakeId, state, pass, postureChanged }) {
		const passText = typeof pass.passText === "string" ? pass.passText.trim() : "";
		const toolsUsed = Array.isArray(pass.toolsUsed) ? pass.toolsUsed : [];
		const silenceReason = pass.silenceReason ?? null;
		// The content law is the gate: filler compositions (the
		// effectively-empty classes, including "All set, [member]!" and
		// "Everything's on my watch list" one-liners) never pass — the
		// content classes of record are an unsent update, a genuine
		// question, or an urgent flag; idle status narration is the
		// Glacier fill class. The runtime's effective-emptiness gate
		// already filtered byte-emptiness; this is the machinery's own
		// re-read of the surviving text.
		const content = passText.length > 0 && !isEffectivelyEmpty(passText);
		// The suppression record for a non-qualifying composition: a
		// filler-class one-liner the content law filtered, or the
		// runtime-settled silence reason (byte-empty / effective-empty) —
		// "silent" only when the model itself closed without composing.
		const suppression = passText ? "effective-empty" : silenceReason ?? "silent";
		if (postureChanged) {
			// A real change of record: the pass's qualifying copy is the
			// report of record, routed to the relevant conversation at
			// settle. The change itself never delivers (the agent's acts
			// already wrote their records); only its copy rides.
			if (content) {
				const delivered = await this.conversations.deliverWakePost({ did: memberId, text: passText, wakeId, sessionId: pass.session ?? null });
				if (delivered?.delivered) {
					return { verdict: toolsUsed.length > 0 ? "act" : "report", routed: delivered.sessionId, signal: delivered.signal, suppressed: null, checkin: null, silenceReason, deliveredCheckinAt: null, heldCheckin: null };
				}
				// No conversation to ride (the PORCH-215 containment): the
				// silence of record, not an invented session.
				return { verdict: toolsUsed.length > 0 ? "act" : "quiet", routed: null, signal: null, suppressed: "no-relevant-conversation", checkin: null, silenceReason, deliveredCheckinAt: null, heldCheckin: null };
			}
			return { verdict: toolsUsed.length > 0 ? "act" : "quiet", routed: null, signal: null, suppressed: suppression, checkin: null, silenceReason, deliveredCheckinAt: null, heldCheckin: null };
		}
		// NOTHING NEW: the machinery decides silence on this shape — filler
		// self-review narration is an unsent state, regardless of the
		// model's own tendency to narrate status (ac-1's law).
		if (!content) {
			return {
				verdict: toolsUsed.length > 0 ? "act" : "quiet",
				routed: null,
				signal: null,
				suppressed: suppression,
				checkin: null,
				silenceReason,
				deliveredCheckinAt: null,
				heldCheckin: null,
			};
		}
		// A qualifying check-in candidate rides the decay ladder: the
		// routing resolves the relevant conversation first (the held copy
		// remembers its target), then the rung decides deliver vs hold.
		const routed = await this.conversations.resolveWakeRoute
			? await this.conversations.resolveWakeRoute({ did: memberId, text: passText })
			: null;
		if (!routed) {
			return { verdict: toolsUsed.length > 0 ? "act" : "quiet", routed: null, signal: null, suppressed: "no-relevant-conversation", checkin: null, silenceReason, deliveredCheckinAt: null, heldCheckin: null };
		}
		const gate = await this.#ladderGate(memberId, routed.sessionId, state.checkinAt?.[routed.sessionId] ?? null);
		if (gate.due) {
			const delivered = await this.conversations.deliverWakePost({ did: memberId, text: passText, wakeId, sessionId: routed.sessionId });
			if (!delivered?.delivered) {
				return { verdict: toolsUsed.length > 0 ? "act" : "quiet", routed: routed.sessionId, signal: routed.signal, suppressed: "no-relevant-conversation", checkin: null, silenceReason, deliveredCheckinAt: null, heldCheckin: null };
			}
			return {
				verdict: "report",
				routed: delivered.sessionId,
				signal: delivered.signal,
				suppressed: null,
				checkin: "delivered",
				silenceReason,
				deliveredCheckinAt: { sessionId: delivered.sessionId, at: this.now() },
				heldCheckin: null,
			};
		}
		// A held check-in composes as this pass's silence and stays queued
		// (never dropped, never burst-delivered): one slot, the first held
		// copy keeps its seat (a later one exits silence — nothing
		// burst-delivers on top of a held copy).
		if (state.pendingCheckin) {
			return { verdict: toolsUsed.length > 0 ? "act" : "quiet", routed: routed.sessionId, signal: routed.signal, suppressed: "checkin-held", checkin: "held", silenceReason, deliveredCheckinAt: null, heldCheckin: null };
		}
		return {
			verdict: "quiet",
			routed: routed.sessionId,
			signal: routed.signal,
			suppressed: null,
			checkin: "held",
			silenceReason,
			deliveredCheckinAt: null,
			heldCheckin: { sessionId: routed.sessionId, text: passText, wakeId, queuedAt: this.now() },
		};
	}

	/**
	 * The decay ladder's read (the holding gate): the rung widens with the
	 * member's silence in the routed conversation — engaged inside a day
	 * carries the one-day ceiling, a silence past a day carries three, and
	 * a held silence carries five. The check-in is DUE when at least its
	 * rung elapsed since its conversation's last delivered check-in.
	 */
	async #ladderGate(memberId, sessionId, lastCheckinAt = null) {
		const now = Date.parse(this.now());
		const engagedAt = await this.conversations.lastMemberMessageAt(memberId, sessionId);
		const engaged = Number.isFinite(Date.parse(engagedAt ?? "")) ? Date.parse(engagedAt) : null;
		const silenceMs = engaged == null ? Number.POSITIVE_INFINITY : Math.max(0, now - engaged);
		const rungMs = silenceMs < CHECKIN_RUNGS_MS[0] ? CHECKIN_RUNGS_MS[0] : silenceMs < CHECKIN_RUNGS_MS[1] ? CHECKIN_RUNGS_MS[1] : CHECKIN_RUNGS_MS[2];
		const last = Number.isFinite(Date.parse(lastCheckinAt ?? "")) ? Date.parse(lastCheckinAt) : null;
		const elapsedMs = last == null ? Number.POSITIVE_INFINITY : now - last;
		return { due: elapsedMs >= rungMs, rungMs, nextAt: last == null ? null : new Date(last + rungMs).toISOString() };
	}

	/**
	 * The queued check-in's window take: when its conversation's rung
	 * opened, the held copy delivers on its recorded target and its stamp
	 * lands (one delivery, never burst). Still-held copies wait untouched.
	 */
	async #deliverQueuedCheckin(memberId, wakeId, state) {
		const pending = state.pendingCheckin;
		if (!pending || typeof pending.sessionId !== "string" || !pending.sessionId) return null;
		const gate = await this.#ladderGate(memberId, pending.sessionId, state.checkinAt?.[pending.sessionId] ?? null);
		if (!gate.due) return null;
		const delivered = await this.conversations.deliverWakePost({
			did: memberId,
			text: pending.text,
			wakeId,
			sessionId: pending.sessionId,
		});
		if (!delivered?.delivered) return null;
		// The take clears the slot; the check-in stamp lands with the
		// settling state write (the delivered time of record is this wake's).
		state.checkinAt = { ...(state.checkinAt ?? {}) };
		state.pendingCheckin = null;
		state.checkinAt[delivered.sessionId] = this.now();
		await this.audit.record({
			type: "heartbeat.checkin",
			actorIdentityRef: memberId,
			detail: { delivered: true, sessionId: delivered.sessionId, sourceWakeId: pending.wakeId ?? null, deliveryWakeId: wakeId, queuedAt: pending.queuedAt ?? null, rungMs: gate.rungMs },
			outcome: "recorded",
		});
		return delivered.sessionId;
	}
}

/** Deterministic posture snapshot hash. */
function sha256Json(value) {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function defaultNow() {
	return new Date().toISOString();
}

export default HeartbeatService;
