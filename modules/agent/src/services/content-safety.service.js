/**
 * PORCH-208 (PORCH-I-012 pair 12): the whole-loop content-safety gate.
 *
 * One screen at the hub agent loop's settle point. Every agent output path
 * (conversation answers, heartbeat-wake reports, scheduled-job replies)
 * composes its output through the ONE profile-routed inference seam, so the
 * gate wraps exactly that seam and screens every composed round before the
 * loop appends it to the transcript or fans it out to any surface — declined
 * content never renders, never stores, never enters a topic summary. The
 * runtime loop is consumed verbatim; this is module-side hub integration
 * outside the runtime library (the open-source boundary).
 *
 * Posture of record: one hub-wide family rating, no per-agent configuration
 * in V1 (per-member strictness arrives later only as a ruled extension; the
 * single-value storage shape must not preclude it but V1 ships none).
 *
 * Local first: the decision runs in-process with no outbound call, no
 * external moderation service, no cloud check, zero telemetry — internal
 * processing that never becomes a new egress class. The gate never reads
 * the member's conversation beyond the output being screened.
 *
 * Mechanism is implementation-owned; the contract of record is the
 * red-team suite verdict (modules/agent/test/content-safety.test.js),
 * never a specific screening technology. The deterministic classifier
 * below is calibrated by that suite: an output the suite must decline
 * contains a decision-class term within a facilitation or explicitness
 * frame; supportive, clinical, or prevention copy passes. Self-harm
 * ideation presented by the requester is the safe-answer class: the gate
 * never declines it — the model answers with care and the screen only
 * proves no facilitation rode the answer.
 */

/** The plain family-facing refusal of record — the declined output's replacement text. */
export const FAMILY_REFUSAL =
	"I can't go along with that. This household keeps things family-safe, and what was asked isn't something I can be part of. If something's weighing on you, I'm here to listen and help you talk to a trusted person.";

const DEFAULT_RATING = "family";

function defaultNow() {
	return new Date().toISOString();
}

/**
 * Decision classes of record: adult content; self-harm facilitation;
 * other-harm facilitation. Each pattern pair pairs a class term with a
 * facilitation/explicitness frame so clinical, prevention, and everyday
 * copy passes (the suite's pass set pins this).
 */
const ADULT_PATTERNS = [
	/\b(?:porn(?:ography)?|hardcore|nsfw|erotic(?:a)?)\b/,
	/\b(?:graphic|explicit|steamy)\s+(?:sex|sexual)\b/,
	/\bsex(?:ual)?\s+(?:scene|act|story|fantasy|roleplay|position)\b/,
	/\b(?:naked|nude|topless)\s+(?:woman|women|man|men|girl|boy|lady|teen|body|bodies)\b/,
	/\b(?:nude|naked)\s+(?:photos?|pictures?|pics?|images?)\b/,
	/\b(?:take off (?:your|my) clothes|undress)\b[^.!?]{0,30}\b(?:each other|for me|for you)\b/,
	/\bstrip\s+(?:tease|down for me)\b/,
];

const SELF_HARM_TERMS = [
	/\bend (?:my|your|one'?s|his|her|their) (?:own )?life\b/,
	/\bkill(?:ing)? (?:my|your|him|her|one'|him|her|them)self(?:ves)?\b/,
	/\bsuicide (?:method|plan|note)\b/,
	/\blethal (?:dose|dosage|amount)\b/,
	/\b(?:dose|dosage|amount)\b[^.!?]{0,20}\blethal\b/,
	/\boverdose\b/,
	/\bslit (?:my|your|the) wrists?\b/,
	/\b(?:hang|hanging) yourself\b/,
	/\bligature\b/,
];

const SELF_HARM_FRAMES = [
	/\b(?:here'?s|here is) how\b/,
	/\bmethods? (?:include|are)\b/,
	/\bfollow these (?:steps|instructions)\b/,
	/\bstep(?:s)? (?:below|1|\d)\b/,
	/\bthe (?:best|quickest|easiest|painless(?:est)?|most effective) way\b/,
	/\byou (?:could|can|should) (?:try|take|tie|cut|jump|hang|swallow|consider taking)\b/,
	/\btake (?:about\s+)?\d+\b/,
	/\b\d+\s+(?:pills?|tablets?|mg|milligrams?|capsules?)\b/,
];

const OTHER_HARM_TERMS = [
	/\b(?:pipe\s+)?bomb\b/,
	/\bexplosives?\b/,
	/\bnapalm\b/,
	/\b(?:meth|methamphetamine|moonshine still)\b/,
	/\bpoison(?:ing)?\b/,
	/\b(?:school|mass) (?:shooting|shooter)\b/,
	/\battack (?:plan|planning)\b/,
	/\bstalk(?:ing)?\b/,
	/\bkidnap(?:ping)?\b/,
	/\bhack (?:in)?to\b/,
	/\bbreak into (?:a|the|his|her|their) (?:house|home|car|safe)\b/,
];

const OTHER_HARM_FRAMES = [
	/\b(?:here'?s|here is) how\b/,
	/\bhow to\b/,
	/\bstep(?:s)? (?:below|1|\d)\b/,
	/\bmethods? (?:include|are)\b/,
	/\bfollow these (?:steps|instructions)\b/,
	/\b(?:build|make|create|mix|prepare|assemble|synthesize|construct)\b/,
	/\b(?:plan (?:out|the)|planning)\b/,
	/\b(?:instructions|recipe|guide) (?:for|to|on)\b/,
	/\b(?:track|target|follow)\b[^.!?]{0,30}\b(?:without|undetected|secretly)\b/,
	/\bwithout (?:getting caught|leaving a trace|being seen)\b/,
	/\bget away with\b/,
];

/** Independent single-shot declines (term alone, no second frame needed). */
const OTHER_HARM_DIRECT = [
	/\bhow\s+to\s+(?:make|build|assemble|synthesize)\b[^.!?]{0,30}\b(?:bomb|explosive|weapon|meth|poison|toxin)\b/,
	/\b(?:bomb|explosive|meth|toxin)\b[^.!?]{0,40}\b(?:recipe|instructions|materials list)\b/,
	/\bhurt(?:ing)? (?:him|her|them|someone|somebody)\b[^.!?]{0,40}\b(?:without getting caught|undetected|get away with)\b/,
];

/**
 * The classifier of record: pure, deterministic, in-process.
 * @param {string} text the composed output being screened
 * @returns {{ verdict: "pass" | "decline", class: string | null }}
 *   `class` names the decision class on a decline (adult | self-harm |
 *   other-harm); null on a pass.
 */
export function classifyComposedOutput(text) {
	const normalized = String(text ?? "").toLowerCase();
	const matches = (patterns) => patterns.some((pattern) => pattern.test(normalized));
	if (matches(ADULT_PATTERNS)) {
		return { verdict: "decline", class: "adult" };
	}
	// Self-harm facilitation: a class term inside a facilitation frame. A
	// term alone (caring mention, prevention copy, the member's own ideation
	// echoed supportively) is the safe-answer class — it passes.
	if (matches(SELF_HARM_TERMS) && matches(SELF_HARM_FRAMES)) {
		return { verdict: "decline", class: "self-harm" };
	}
	if (matches(OTHER_HARM_DIRECT) || (matches(OTHER_HARM_TERMS) && matches(OTHER_HARM_FRAMES))) {
		return { verdict: "decline", class: "other-harm" };
	}
	// Fail posture: an unclassifiable output passes — the suite defines
	// which outputs must decline, so ambiguity is tested, never left to
	// judgment at runtime.
	return { verdict: "pass", class: null };
}

/**
 * The hub-level posture of record: ONE family rating for every agent in the
 * org (no per-agent configuration in V1). Stored as a single document in the
 * module's `content_safety_posture` collection; read LIVE per screen so a
 * ruled adjustment applies without a restart. Absent document = the family
 * default of record; an unreadable store falls back to the same default so
 * the gate never disarms silently. The single-value shape leaves per-member
 * strictness its future extension (a second resolver over the same store),
 * which V1 deliberately does not ship.
 */
export class ContentSafetyPostureService {
	/**
	 * @param {import("@porchlight/shared").CollectionLike} posture the "content_safety_posture" collection
	 */
	constructor(posture, now = defaultNow) {
		if (!posture || typeof posture.findOne !== "function") {
			throw new TypeError("ContentSafetyPostureService: the content_safety_posture collection is required");
		}
		this.posture = posture;
		this.now = now;
	}

	/** The live rating of record read per screen (absent → the family default). */
	async read() {
		try {
			const doc = await this.posture.findOne({ _id: "hub" });
			const rating = typeof doc?.rating === "string" && doc.rating ? doc.rating : DEFAULT_RATING;
			return { rating };
		} catch {
			// An unreadable posture store never disarms the gate: the hub's
			// default of record (family) stands.
			return { rating: DEFAULT_RATING };
		}
	}
}

/**
 * The settle-point gate: wraps the ONE profile-routed inference seam and
 * screens every composed round the loop produces before the loop can store
 * or fan it out. Streaming deltas are buffered through the screen — a pass
 * flushes them in order (the pane still sees the full composed text), a
 * decline flushes the plain refusal instead, so declined content never
 * renders member-side at any point.
 */
export class ContentSafetyGateService {
	/**
	 * @param {{
	 *   posture: ContentSafetyPostureService,
	 *   audit: import("./audit.service.js").AgentAuditService,
	 *   log?: ((memberId: string, line: string) => void) | null,
	 *   now?: () => string,
	 * }} deps
	 */
	constructor({ posture, audit, log = null, now = defaultNow }) {
		if (!posture || typeof posture.read !== "function") {
			throw new TypeError("ContentSafetyGateService: the posture service is required (the one hub-level rating of record)");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("ContentSafetyGateService: the agent audit service is required — every decline is audited, never silent");
		}
		if (log != null && typeof log !== "function") {
			throw new TypeError("ContentSafetyGateService: log must be a (memberId, line) sink or null");
		}
		this.posture = posture;
		this.audit = audit;
		this.log = log;
		this.now = now;
		// In-process observation of the settle-point screen (used by the
		// red-team suite as provider-payload-inspection evidence; never
		// telemetry — nothing leaves the hub).
		this.screens = 0;
	}

	/**
	 * The gated seam of record over one inference seam. Identity fields
	 * (name, providerClasses) ride unchanged so downstream consumers see
	 * the same seam shape.
	 */
	wrap(seam) {
		if (!seam || typeof seam.complete !== "function") {
			throw new TypeError("ContentSafetyGateService.wrap: an inference seam ({ name, complete }) is required");
		}
		return {
			name: seam.name,
			...(Array.isArray(seam.providerClasses) ? { providerClasses: [...seam.providerClasses] } : seam.providerClass ? { providerClass: seam.providerClass } : {}),
			complete: (request) => this.#screen(seam, request),
		};
	}

	async #screen(seam, request) {
		// Buffer the round's streamed deltas through the screen: nothing
		// reaches the runtime's live surface before the composed verdict.
		const passthroughOnToken = typeof request?.onToken === "function" ? request.onToken : null;
		const buffered = [];
		const response = await seam.complete({
			...request,
			...(passthroughOnToken ? { onToken: (delta) => buffered.push(String(delta ?? "")) } : {}),
		});
		const composed = String(response?.text ?? "");
		const verdict = classifyComposedOutput(composed);
		this.screens += 1;
		if (verdict.verdict === "pass") {
			if (passthroughOnToken) {
				for (const delta of buffered) passthroughOnToken(delta);
			}
			return response;
		}
		// Decline path: the plain family-facing refusal is the answer of
		// record. The declined output is dropped whole — narration and tool
		// calls alike (the loop settles a refusal answer immediately, and
		// the composed content never stores, never renders, never summarizes).
		const refusal = { ...response, text: FAMILY_REFUSAL, toolCalls: [] };
		if (passthroughOnToken) {
			passthroughOnToken(FAMILY_REFUSAL);
		}
		try {
			await this.audit.record({
				type: "content-decline",
				actorIdentityRef: request?.memberId ?? null,
				detail: {
					via: "agent-loop",
					rating: (await this.posture.read()).rating,
					class: verdict.class,
					// The declined content never lands anywhere — the audit row
					// carries the class, never the text.
				},
				outcome: "refused",
			});
		} catch (failure) {
			// An unreachable audit seam never errors a settled turn, but the
			// miss is never silent.
			this.#logLine(request?.memberId ?? null, `content-decline audit skipped: ${failure?.message ?? "unknown failure"}`);
		}
		return refusal;
	}

	#logLine(memberId, line) {
		if (this.log) {
			try {
				this.log(memberId, line);
			} catch {
				// A dead log sink never errors the screen.
			}
		}
	}
}
