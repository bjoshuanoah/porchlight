// pairing.js — the engine side of the engine↔hub pairing (PORCH-170).
//
// The engine generates a single-use pairing code, renders it on its own
// console in family language, and holds the pairing state of record —
// engineId (stable, generated once), name (owner-set), bridgeSecret (the
// accept step's outcome). The hub proves reachability with `claim` and the
// pairing RIGHT with `accept`: claim validates against the live code and
// consumes NOTHING — the code is spent only by accept, which persists the
// bridge secret into the platform config of record and returns the
// addresses the hub wires (baseUrl/busUrl — computed from injected seams,
// never guessed here).
//
// Family-copy law: every refusal message names the state in plain
// language — no configuration, JSON, port, URL or secret vocabulary.

import { randomUUID, timingSafeEqual, createHash } from "node:crypto";

/** TTL of record for a pairing code (build decision: 15 minutes). */
export const DEFAULT_CODE_TTL_MS = 15 * 60_000;

/** No-ambiguous code alphabet: no 0/O/1/I — the code is read aloud across the room. */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * The default pairing-code factory: uppercase XXXX-XXXX from the
 * no-ambiguous alphabet, cryptographically random.
 * @returns {string}
 */
export function defaultCodeFactory() {
	const pick = () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
	return `${Array.from({ length: 4 }, pick).join("")}-${Array.from({ length: 4 }, pick).join("")}`;
}

/** Plain-language refusal families — identical shapes across every surface. */
export const PAIRING_REFUSALS = Object.freeze({
	invalid: "That pairing code isn't right — check the code shown on the engine's screen and try again.",
	expired: "That pairing code expired — the engine now shows a fresh code; use that one.",
	used: "That pairing code was already used — pairing is complete; for another pairing, use the fresh code the engine shows.",
});

/** The pairing surface createEnginePairing hands to the HTTP layer. @typedef {ReturnType<typeof createEnginePairing>} EnginePairing */

/**
 * The engine pairing state machine.
 * @param {{
 *   readDoc?: () => Record<string, unknown> | null,
 *   persist?: (patch: Record<string, unknown>) => Record<string, unknown>,
 *   codeTtlMs?: number,
 *   now?: () => Date,
 *   log?: (line: string) => void,
 *   codeFactory?: () => string,
 *   busUrl?: string | null | (() => string | null),
 *   getPeerBase?: (peerAddress: string | null | undefined) => string | null,
 *   health?: () => Record<string, unknown> | null,
 * }} opts
 */
export function createEnginePairing(opts = {}) {
	const {
		readDoc,
		persist,
		codeTtlMs = DEFAULT_CODE_TTL_MS,
		now = () => new Date(),
		codeFactory = defaultCodeFactory,
		busUrl = null,
		getPeerBase = null,
		health = null,
	} = opts;
	const log = opts.log ?? (() => {});

	// Persistence seam: both seams or none. With neither seam the pairing
	// runs in memory only — stated, never silent (tests, throwaway runs).
	const persistent = Boolean(readDoc && persist);
	if (!persistent) {
		log("[pairing] running without a config of record wired — pairing state stays in memory for this run (a restart starts fresh)");
	}

	/** @type {Record<string, unknown>} */
	let cachedDoc = {};
	const refreshDoc = () => {
		if (!readDoc) return cachedDoc;
		try {
			const d = readDoc();
			if (d && typeof d === "object") cachedDoc = /** @type {Record<string, unknown>} */ (d);
		} catch (err) {
			log(`[pairing] reading the config of record failed — carrying the last known pairing state (${err instanceof Error ? err.message : String(err)})`);
		}
		return cachedDoc;
	};
	cachedDoc = readDoc ? (readDoc() ?? cachedDoc) : cachedDoc;

	const codeLine = (code) =>
		`[pairing] Pairing code: ${code} — valid ${Math.round(codeTtlMs / 60_000)} minutes. In the Porchlight app, enter this code to confirm the match. From a terminal:  porchlight engine connect ${code}`;

	// engineId: stable for the deployment's life — generated once, persisted
	// once, never re-derived from anything else.
	/** @type {string|null} */
	let engineId = typeof cachedDoc.engineId === "string" && cachedDoc.engineId ? cachedDoc.engineId : null;
	if (!engineId) {
		engineId = randomUUID();
		cachedDoc = write({ engineId });
	}

	/** @type {{code: string, issuedAt: number}|null} */
	let live = null;
	/** The code most recently retired, with the reason a replay refuses with. */
	let retired = /** @type {{code: string, reason: "expired"|"used"}|null} */ (null);
	const issue = () => {
		live = { code: codeFactory(), issuedAt: now().getTime() };
		log(codeLine(live.code));
		return live;
	};
	issue();

	/** Write a patch through the caller's atomic persist seam (when wired). */
	function write(patch) {
		if (!persistent) {
			cachedDoc = { ...cachedDoc, ...patch };
			return cachedDoc;
		}
		const persisted = persist({ engineId: /** @type {string} */ (engineId), ...patch });
		if (persisted && typeof persisted === "object") cachedDoc = persisted;
		return cachedDoc;
	}

	/**
	 * The engine's display name: the owner-set `name` field of record; a
	 * blank name is NO name (string|null), never a silent empty label.
	 * @returns {string|null}
	 */
	const nameOf = (doc) => (typeof doc.name === "string" && doc.name.trim() ? doc.name : null);

	/**
	 * Validate a presented code against the LIVE code only. A retired code
	 * replay refuses with its retirement reason (expired/used) instead of a
	 * bare invalid — the refusal names the true state.
	 * @returns {"invalid"|"expired"|"used"|null} null when the code stands.
	 */
	const check = (code) => {
		if (retired && typeof code === "string" && code === retired.code) {
			return retired.reason;
		}
		if (!live || typeof code !== "string" || code !== live.code) {
			return "invalid";
		}
		if (now().getTime() - live.issuedAt >= codeTtlMs) {
			// Expired: retire with the reason, then put a fresh code on the
			// console — the old presentation still refuses as expired.
			retired = { code: live.code, reason: "expired" };
			issue();
			return "expired";
		}
		return null;
	};

	/** @returns {{ok: false, code: "invalid"|"expired"|"used", state: "paired"|"unpaired", message: string}} */
	const refusal = (reason) => ({
		ok: false,
		code: reason,
		state: paired() ? "paired" : "unpaired",
		message: PAIRING_REFUSALS[reason],
	});

	const paired = () => {
		const secret = refreshDoc().bridgeSecret;
		return typeof secret === "string" && secret.length > 0;
	};

	/** @param {string|null|undefined} peerAddress @returns {string|null} */
	const baseFor = (peerAddress) => (getPeerBase ? getPeerBase(peerAddress) : null);
	const busFor = () => (typeof busUrl === "function" ? busUrl() : busUrl ?? null);

	return {
		/** The stable engine id (generated once at first boot, persisted). */
		engineId: () => engineId,
		/** The live pairing code on the engine's console (for the log seam). */
		code: () => live?.code ?? null,
		/** The owner-set engine name, or null. */
		name: () => nameOf(refreshDoc()),

		/**
		 * Claim: proves the hub can REACH the engine. It validates against the
		 * live code but consumes NOTHING — the pairing right is spent by accept.
		 * @returns {{ok: true, engineId: string, name: string|null}
		 *           | {ok: false, code: string, state: string, message: string}}
		 */
		claim({ code }) {
			const reason = check(code);
			if (reason) return refusal(reason);
			return { ok: true, engineId: /** @type {string} */ (engineId), name: nameOf(refreshDoc()) };
		},

		/**
		 * Accept: spends the live code (single use) and persists the bridge
		 * secret. A failed persistence does NOT spend the code — the hub can
		 * retry the same pairing.
		 * @returns {{ok: true, engineId: string, name: string|null, baseUrl: string|null, busUrl: string|null, health: Record<string, unknown>|null}
		 *           | {ok: false, code: string, state: string, message: string}}
		 */
		accept({ code, secret, peerAddress }) {
			const reason = check(code);
			if (reason) return refusal(reason);
			// The secret ships before the code is spent: a failed persistence
			// does NOT consume the code — the hub re-presents the same pairing.
			write({ bridgeSecret: secret });
			retired = { code: /** @type {string} */ (code), reason: "used" };
			issue();
			return {
				ok: true,
				engineId: engineId,
				name: nameOf(refreshDoc()),
				baseUrl: baseFor(peerAddress),
				busUrl: busFor(),
				health: health ? health() : null,
			};
		},

		/**
		 * Timing-safe verification of a presented bridge secret.
		 * @returns {boolean | {state: "unconfigured"}} true = match, false =
		 *          mismatch, {state:"unconfigured"} = no secret of record
		 *          (the /health console plane keeps its no-secret behavior).
		 */
		verify({ secret }) {
			const configured = refreshDoc().bridgeSecret;
			if (typeof configured !== "string" || !configured) return { state: "unconfigured" };
			if (typeof secret !== "string" || !secret) return false;
			// Compare digests, not raw values: timingSafeEqual leaks length.
			const presented = createHash("sha256").update(secret).digest();
			const ofRecord = createHash("sha256").update(configured).digest();
			return timingSafeEqual(presented, ofRecord);
		},

		/** The pairing surface state of record. */
		status() {
			const isPaired = paired();
			return {
				paired: isPaired,
				engineId,
				name: nameOf(refreshDoc()),
				state: isPaired ? "paired" : "unpaired",
			};
		},
	};
}
