import { fail } from "./errors.js";

function defaultNow() {
	return new Date().toISOString();
}

/**
 * PORCH-204: the jobs delivery layer of record — delivery is a
 * first-class, per-job layer that resolves after every run completes a
 * verdict (the delivery resolver runs on every settled run). Two
 * independent switches, each its own decision:
 *
 *   - notify: the job names its recipients. Each recipient resolves PER
 *     RECIPIENT, never per job: a recipient with a dedicated enabled
 *     Porchlight agent receives the result through that agent's own turn
 *     machinery as structured invisible context (the agent uses its
 *     memory to phrase the message — the fire is invisible, the message
 *     is the delivery); a recipient without one receives a normal
 *     Porchlight notification respecting their notification settings. A
 *     recipient's agent path that FAILS (disabled, errored, provider
 *     down) falls back to the plain notification — the failure and the
 *     fallback are logged on the run record, never dropped silently.
 *   - channel: an explicit destination is REQUIRED at edit time (the
 *     engine's delivery validation — no implicit destination, ever). The
 *     delivered post carries automation attribution so no agent output
 *     ever reads as a human member's post.
 *
 * PORCH-334: a run with no result payload never stamps delivered — the
 * dead-run resolution fires no seam and writes the honest failed rows
 * naming the run's own verdict (below, resolveDelivery).
 *
 * Both switches off: the run resolves silently — no member-visible
 * artifact exists, and the run still carries its delivery decision (the
 * run's deliveryResults row of record).
 *
 * Hub seams (all optional; an unwired seam resolves honestly, never a
 * fake delivery):
 *
 *   - deliverTurn?: ({ did, job, run, instruction }) => Promise<object>
 *       The recipient agent's structured-context delivery turn of record
 *       (the conversation service's scheduled-fire/trigger-envelope
 *       machinery keyed to the recipient's own agent). The instruction
 *       composes the delivery request; the agent's reply IS the delivery.
 *       PORCH-335: the resolver verifies the turn's reply truth before any
 *       delivered stamp — the verdict family's `reported` or the raw
 *       settled entry's visible `answer.text`; a turn that settles
 *       without its visible reply is an undelivered agent path (the
 *       fallback carries it, the failure is logged).
 *   - notify?: ({ networkId, targetDids, excerpt }) => Promise<{sent, skipped, failed?}>
 *       The plain-notification seam (the social module's push send
 *       pipeline — master switch, per-event toggle, mutes and live
 *       membership resolve per member at send time).
 *   - post?: ({ networkId, job, run, destination, text }) => Promise<{ postId }>
 *       The automation-attributed channel post write (the social module's
 *       post pipeline with the automation attribution of record).
 *   - resolveNetworkId?: () => Promise<string | null>
 *       The origin network of record for notification/post delivery (the
 *       social plane's network row is the only source — the identity
 *       plane carries no hub network id).
 */

/** The destination sentinel of record: the Porchlight timeline (a group
 * id names a channel/group container; "timeline" names the origin
 * network's timeline, groupId null on the post write). */
export const TIMELINE_DESTINATION = "timeline";

/** The conversation destination family prefix of record (PORCH-242):
 * "conversation:<sessionId>" names a conversation the member is part of —
 * the delivered post writes into that conversation's transcript. */
export const CONVERSATION_DESTINATION_PREFIX = "conversation:";

/**
 * The destination family of record for a stored channel destination:
 * "timeline" | "conversation" | "group". A destination that names no
 * supported family (a scheme-prefixed ref the write path cannot deliver
 * to, the defect of PORCH-242's picker) resolves null — unsupported — and
 * the engine refuses it at write, never stores it as undiscriminated
 * option text.
 * @returns {string | null} the family, or null when unsupported
 */
export function destinationFamily(destination) {
	const ref = typeof destination === "string" ? destination.trim() : "";
	if (!ref) return null;
	if (ref === TIMELINE_DESTINATION) return "timeline";
	if (ref.startsWith(CONVERSATION_DESTINATION_PREFIX)) {
		return ref.slice(CONVERSATION_DESTINATION_PREFIX.length).trim().length > 0 ? "conversation" : null;
	}
	// A bare group id is the group family (the shipped shape of record);
	// a scheme-prefixed ref that names no supported family is unsupported.
	if (ref.includes(":")) return null;
	return "group";
}

const OUTCOME_PHRASES = Object.freeze({
	success: "succeeded",
	failure: "failed",
	"non-outcome": "settled without a completion verdict",
});

/** The platform-voiced result copy of record (channel post + notification
 * excerpt share the composer; push truncates the excerpt itself). */
export function jobResultCopy(job, run) {
	const title = typeof job?.title === "string" && job.title.trim() ? job.title.trim() : "A scheduled job";
	const outcome = OUTCOME_PHRASES[run?.outcome] ?? "recorded a result";
	const log = typeof run?.log === "string" && run.log.trim() ? run.log.trim() : null;
	const resultLine = log ? ` Result: ${log}` : "";
	return `${title} — the job ${outcome}.${resultLine}`;
}

/** The delivery instruction of record: what the recipient agent's
 * structured turn carries (invisible — the trigger envelope renders
 * nowhere; the agent's reply is the delivery). */
export function deliveryInstruction(job, run) {
	const title = typeof job?.title === "string" && job.title.trim() ? job.title.trim() : "a scheduled job";
	const outcome = OUTCOME_PHRASES[run?.outcome] ?? "recorded a result";
	const log = typeof run?.log === "string" && run.log.trim() ? run.log.trim() : null;
	const resultLine = log ?? "no result text (the run recorded no result)";
	return [
		`A scheduled job assigned to you has run and its result is being delivered to you.`,
		`Job: "${title}". The run of record ${outcome}. Result: ${resultLine}.`,
		`Deliver this result now: reply with a short message that phrases the result in your own words — what you remember of this job and of our conversations may shape the phrasing.`,
		`Your reply to this turn is the delivery of the job's result.`,
	].join(" ");
}

/** One settled run's delivery result rows of record (the run doc's
 * deliveryResults). Shape: { kind, status, ..., at } where kind is
 * "notify" | "channel" | "none"; status is "delivered" | "failed" |
 * "silent" (silent = both switches off — no member-visible artifact). */
export class JobDeliveryService {
	constructor({ deliverTurn = null, notify = null, post = null, resolveNetworkId = null, audit, now = defaultNow } = {}) {
		if (deliverTurn != null && typeof deliverTurn !== "function") {
			fail("E_VALIDATION", "JobDeliveryService: deliverTurn must be the recipient agent's delivery turn seam or null");
		}
		if (notify != null && typeof notify !== "function") {
			fail("E_VALIDATION", "JobDeliveryService: notify must be the plain-notification seam or null");
		}
		if (post != null && typeof post !== "function") {
			fail("E_VALIDATION", "JobDeliveryService: post must be the automation-attributed post seam or null");
		}
		if (resolveNetworkId != null && typeof resolveNetworkId !== "function") {
			fail("E_VALIDATION", "JobDeliveryService: resolveNetworkId must be the origin-network resolver or null");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("JobDeliveryService: the jobs audit service is required (every delivery result is audited, never silent)");
		}
		this.deliverTurn = deliverTurn;
		this.notify = notify;
		this.post = post;
		this.resolveNetworkId = resolveNetworkId;
		this.audit = audit;
		this.now = now;
	}

	/**
	 * The delivery resolution of record for one settled run. Idempotent: a
	 * run whose deliveryResults already carries rows never re-resolves
	 * (one delivery resolution per verdict).
	 * @returns {Promise<Array<object>>} the deliveryResults rows
	 */
	async resolveDelivery({ job, run }) {
		if (!job || typeof job !== "object") fail("E_JOB_NOT_FOUND", "A delivery resolves for its job of record.");
		if (!run || typeof run !== "object" || run.outcome == null) {
			fail("E_RUN_NOT_FOUND", "A delivery resolves after the run completes its verdict.");
		}
		if (Array.isArray(run.deliveryResults) && run.deliveryResults.length) {
			return run.deliveryResults;
		}
		const delivery = job.delivery ?? {};
		const notify = delivery.notify ?? { enabled: false };
		const channel = delivery.channel ?? { enabled: false };
		const at = this.now();
		const results = [];
		const base = { jobId: job._id, runId: run._id, outcome: run.outcome };

		// PORCH-334 (ac-3): a run that carries no result payload never
		// stamps a green delivered light on a dead payload. The
		// discriminator is the payload itself: a non-success verdict whose
		// fired turn landed NO reply (the hollow exhibit's empty final
		// compose) is a dead payload — the honesty rows resolve here and
		// no seam fires (no post write, no agent delivery turn, no plain
		// notification narrating a result that was never produced). A
		// non-outcome run WITH a reply (the reminder class — the message
		// IS the work) still delivers exactly as before.
		if (run.outcome !== "success" && run.hasReply !== true) {
			const outcomePhrase = OUTCOME_PHRASES[run.outcome] ?? "recorded a result";
			const deadReason = `the run ${outcomePhrase} — no result of the job exists to deliver`;
			if (channel?.enabled === true) {
				results.push({
					...base,
					kind: "channel",
					status: "failed",
					destination: typeof channel.destination === "string" && channel.destination.trim() ? channel.destination.trim() : null,
					reason: deadReason,
					at,
				});
			}
			if (notify?.enabled === true) {
				const recipients = [...new Set((Array.isArray(notify.recipients) ? notify.recipients : []).map((did) => String(did ?? "").trim()).filter(Boolean))];
				for (const recipientId of recipients) {
					results.push({ ...base, kind: "notify", recipientId, status: "failed", reason: deadReason, at });
				}
			}
			if (results.length === 0) {
				results.push({ ...base, kind: "none", status: "silent", reason: "both delivery switches off — the run logged silently", at });
			}
			for (const result of results) {
				await this.audit.record({
					type: "job-delivery",
					actorIdentityRef: job.ownerId,
					detail: { ...result },
					outcome: result.status === "failed" ? "failed" : "recorded",
				});
			}
			return results;
		}

		// THE CHANNEL PATH (independent switch; the copy + attribution ride
		// the post write — never a human member's post).
		if (channel?.enabled === true) {
			results.push(await this.#resolveChannel({ job, run, destination: channel.destination, base, at }));
		}

		// THE NOTIFICATION PATH (per-recipient resolution — never per job).
		if (notify?.enabled === true) {
			const recipients = [...new Set((Array.isArray(notify.recipients) ? notify.recipients : []).map((did) => String(did ?? "").trim()).filter(Boolean))];
			for (const recipientId of recipients) {
				results.push(await this.#resolveNotify({ job, run, recipientId, base, at }));
			}
		}

		// BOTH SWITCHES OFF: the run resolves silently — its delivery
		// decision is the record, no member-visible artifact exists.
		if (results.length === 0) {
			results.push({ ...base, kind: "none", status: "silent", reason: "both delivery switches off — the run logged silently", at });
		}
		for (const result of results) {
			await this.audit.record({
				type: "job-delivery",
				actorIdentityRef: job.ownerId,
				detail: { ...result },
				outcome: result.status === "failed" ? "failed" : "recorded",
			});
		}
		return results;
	}

	async #resolveChannel({ job, run, destination, base, at }) {
		const destinationRef = typeof destination === "string" ? destination.trim() : "";
		if (!destinationRef) {
			// The engine's edit-time validation never stores a channel-on job
			// without its destination; a legacy row that did is a delivery
			// failure, never an implicit destination.
			return { ...base, kind: "channel", status: "failed", reason: "no explicit destination on the job's channel switch", at };
		}
		if (this.post == null) {
			return {
				...base,
				kind: "channel",
				status: "failed",
				destination: destinationRef,
				reason: "the post seam is not wired on this hub — no implicit destination resolves it",
				at,
			};
		}
		try {
			const text = jobResultCopy(job, run);
			const posted = await this.post({ job, run, destination: destinationRef, text });
			return { ...base, kind: "channel", status: "delivered", destination: destinationRef, postId: posted?.postId ?? null, at };
		} catch (error) {
			return {
				...base,
				kind: "channel",
				status: "failed",
				destination: destinationRef,
				reason: "the channel post write failed",
				error: error?.message ?? String(error),
				at,
			};
		}
	}

	async #resolveNotify({ job, run, recipientId, base, at }) {
		// THE AGENT PATH: the recipient's own agent phrased through its turn
		// machinery (per-recipient resolution — the delivering agent is the
		// recipient's, the running agent was the fire's, they differ).
		// PORCH-335 (ac-3): DELIVERED MEANS DELIVERED. The stamp rides the
		// turn's own artifact of record — the settled agent reply the turn
		// machinery reports: the verdict family's `reported` (the delivery
		// turn's settled reply), or the raw settled entry's visible text
		// (`answer.text`, scheduledTurn's settled result). A turn that
		// settles without a visible reply (the hollow compose the live probe
		// proved in the Dec 20 exhibit: the row stamped delivered, route
		// agent, while no agent message and no push ever landed) delivered
		// NOTHING — the agent path fails and takes the delivery-law
		// fallback; a claim of delivered without its artifact fails this
		// criterion.
		let agentError = null;
		if (this.deliverTurn != null) {
			try {
				const turn = await this.deliverTurn({ did: recipientId, job, run, instruction: deliveryInstruction(job, run) });
				if (turn?.reported === true || (typeof turn?.answer?.text === "string" && turn.answer.text.trim())) {
					return { ...base, kind: "notify", recipientId, route: "agent", status: "delivered", at };
				}
				agentError = new Error(turn == null
					? "the delivery turn settled without a verifiable verdict of record"
					: "the delivery turn settled without a visible agent reply — nothing was delivered");
				agentError.code = "E_DELIVERY_TURN_HOLLOW";
			} catch (error) {
				agentError = error;
			}
		}
		// THE PLAIN-ROUTE RESOLUTION: no enabled agent (presence IS the
		// enablement law — no agent row means no enabled agent) or the agent
		// path failed → the normal Porchlight notification, respecting the
		// member's notification settings. A failed agent path logs the
		// failure and the fallback — never silent.
		const noAgent = agentError?.code === "E_AGENT_REQUIRED";
		const fallback = agentError != null && !noAgent;
		if (this.notify == null) {
			return {
				...base,
				kind: "notify",
				recipientId,
				route: noAgent ? "notification" : "agent",
				status: "failed",
				reason: noAgent ? "the notification seam is not wired on this hub" : "the delivery turn seam is not wired on this hub",
				...(fallback ? { fallback: true } : {}),
				...(agentError ? { error: agentError.message ?? String(agentError) } : {}),
				at,
			};
		}
		try {
			const networkId = this.resolveNetworkId ? await this.resolveNetworkId() : null;
			if (!networkId) {
				return {
					...base,
					kind: "notify",
					recipientId,
					route: "notification",
					status: "failed",
					reason: "no origin network of record resolves the plain notification",
					...(fallback ? { fallback: true } : {}),
					...(agentError ? { error: agentError.message ?? String(agentError) } : {}),
					at,
				};
			}
			const sent = await this.notify({ networkId, targetDids: [recipientId], excerpt: jobResultCopy(job, run) });
			return {
				...base,
				kind: "notify",
				recipientId,
				route: "notification",
				status: sent?.failed === true ? "failed" : "delivered",
				reason: noAgent ? "no enabled agent — the plain notification is the route" : undefined,
				...(fallback ? { fallback: true } : {}),
				...(agentError ? { error: agentError.message ?? String(agentError) } : {}),
				detail: { sent: sent?.sent ?? 0, skipped: sent?.skipped ?? 0 },
				at,
			};
		} catch (error) {
			// The plain route itself failing is a failed delivery (the fallback
			// of a fallback resolves nothing) — logged, never silent.
			return {
				...base,
				kind: "notify",
				recipientId,
				route: "notification",
				status: "failed",
				reason: "the plain notification failed",
				...(fallback ? { fallback: true } : {}),
				...(agentError ? { error: agentError.message ?? String(agentError) } : {}),
				error: error?.message ?? String(error),
				at,
			};
		}
	}
}
