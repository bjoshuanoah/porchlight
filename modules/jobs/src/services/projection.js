import { describeSchedule } from "./schedule.js";

/**
 * The family-facing projections of record: what a job row or run row
 * renders as on any watching surface (the drawer, the Automations list,
 * the REST reads). Plain-language schedule readback renders from the
 * structured spec — never a stored copy.
 */

/** One job row's projection (what, when, delivery, status). */
export function jobProjection(row, { now = Date.now() } = {}) {
	if (!row || typeof row !== "object") return null;
	const spec = row.schedule?.spec ?? null;
	return {
		jobId: row._id,
		networkId: row.networkId ?? null,
		houseId: row.houseId ?? null,
		ownerId: row.ownerId,
		kind: row.kind,
		title: row.title ?? null,
		instructions: row.instructions ?? null,
		action: row.action ?? null,
		schedule: row.schedule
			? {
				tz: row.schedule.tz ?? null,
				spec,
				readback: describeSchedule(row.schedule.spec, { timezone: row.schedule.tz, now }),
				nextRunAt: row.schedule.nextRunAt ?? null,
			}
			: null,
		scheduleReadback: row.schedule ? describeSchedule(row.schedule.spec, { timezone: row.schedule.tz, now }) : null,
		timezone: row.schedule?.tz ?? null,
		delivery: row.delivery ?? null,
		trigger: row.trigger ?? null,
		origin: row.origin ?? null,
		createdAgentRefs: Array.isArray(row.createdAgentRefs) ? row.createdAgentRefs : [],
		status: row.status,
		active: row.status === "active",
		nextRunAt: row.nextRunAt ?? row.schedule?.nextRunAt ?? null,
		lastRunAt: row.lastRunAt ?? null,
		missedAt: row.missedAt ?? null,
		consumedAt: row.consumedAt ?? null,
		backoff: row.backoff ?? null,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt ?? null,
	};
}

/** One run row's family-facing projection (when, outcome, log). */
export function runProjection(row) {
	if (!row || typeof row !== "object") return null;
	return {
		runId: row._id,
		jobId: row.jobId,
		ownerId: row.ownerId,
		firedAt: row.firedAt,
		outcome: row.outcome ?? null,
		dayKey: row.dayKey ?? null,
		log: row.log ?? null,
		toolsUsed: Array.isArray(row.toolsUsed) ? row.toolsUsed : [],
		actorAgentRef: row.actorAgentRef ?? null,
		deliveryResults: Array.isArray(row.deliveryResults) ? row.deliveryResults : [],
		settledAt: row.settledAt ?? null,
		createdAt: row.createdAt,
	};
}
