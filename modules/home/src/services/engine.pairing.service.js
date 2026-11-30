import { requireSignedSession, requireSession } from "../util/writes.js";
import { fail } from "./errors.js";

/**
 * Engine pairing service (PORCH-170). The confirm-once flow of record for
 * the engine↔hub connection, paired with PORCH-I-009 PRD 14 / TS 14:
 *
 *   scan    — the owner-gated listing of announced engines {name, host,
 *             live health}; no address entry anywhere on the path.
 *   pair    — THE confirm-once: the owner picks the engine and enters the
 *             pairing code rendered on the engine's own screen (single-use,
 *             expiring, proves console presence — nothing pairs on
 *             announcement presence alone). The bridge secret is minted
 *             HERE and exchanged with the engine in this same call, and
 *             config.engine {baseUrl, busUrl, secret} writes through the
 *             hub's supported config writer of record (injected; never a
 *             hand edit). Device-signed, owner-only, one audit row.
 *   unpair  — the owner-gated, audited teardown back to all-null
 *             (fail-closed law unchanged: every null = unwired).
 *   status  — the family-facing connection state: unpaired / connected /
 *             degraded, each naming itself in plain language with the one
 *             next action.
 *   connectForMachine — the machine-local CLI fallback path behind the
 *             hub's ops-token boundary (`porchlight engine connect <code>`):
 *             the same mint → exchange → write, resolved by walking the
 *             discovered engines with the code (the owner is already
 *             authenticated by the machine-local token).
 *
 * Transport and config ownership stay OUT of this module: the client
 * (engine.pairing.client.js), the mDNS browse (engine.browse.js), and the
 * config seam are injected by assembly — the hub builds them.
 */

/** Family-language refusal copy of record, keyed by the refusal class. */
export const ENGINE_PAIR_COPY = {
	E_ENGINE_CODE_INVALID: "That code doesn't match what the engine is showing — check the engine's screen and try again.",
	E_ENGINE_CODE_EXPIRED: "That code has expired — the engine shows a fresh one on its screen.",
	E_ENGINE_CODE_USED: "That code was already used — the engine shows a fresh one on its screen.",
	E_ENGINE_NOT_FOUND: "No camera engine answered that pairing code — make sure the engine is on and the code is from its own screen.",
	E_ENGINE_SCAN_UNAVAILABLE: "Engine discovery isn't connected to this hub yet — the pairing-code fallback still works: porchlight engine connect",
	E_ENGINE_UNAVAILABLE: "The engine didn't offer a working connection point — reconnect and try again.",
	E_PAIR_WRITE: "The connection couldn't be written yet — try once more; if it refuses again, restart this hub first.",
};

export class EnginePairingService {
	/**
	 * @param {import("./home.service.js").HomeService} homes
	 * @param {import("./audit.service.js").HomeAuditService} audit
	 * @param {{ scan: () => Promise<{ engines: object[], scans: object[] }> } | null} browse
	 *   The engine announcement browse (injected at the transport layer);
	 *   absent → scan fails closed with the named fallback.
	 * @param {object | null} client — the engine pairing transport client
	 *   (injected; absent → pairing fails closed, status reads unpaired).
	 * @param {{ read: () => object|null, write: (engine: object|null) => Promise<object|null> } | null} engineConfig
	 *   The hub's config.engine seam of record (injected; the writer is the
	 *   hub's supported config write path — saveConfig — never a hand edit).
	 * @param {{ verifySession, registeredDeviceKey }} identity
	 * @param {(() => Promise<{did: string, homeId: string} | null>) | null} machineOwner
	 *   The machine-local CLI actor resolution (hub-side owner + a home of
	 *   theirs); absent → the CLI path refuses closed.
	 * @param {() => string} [now]
	 */
	constructor(homes, audit, { browse = null, client = null, engineConfig = null, machineOwner = null } = {}, identity, now = defaultNow) {
		this.homes = homes;
		this.audit = audit;
		this.browse = browse;
		this.client = client;
		this.engineConfig = engineConfig;
		this.verifySession = identity.verifySession;
		this.registeredDeviceKey = identity.registeredDeviceKey ?? null;
		this.machineOwner = machineOwner;
		this.now = now;
	}

	/**
	 * POST /homes/:homeId/engine/scan — the owner-gated listing of
	 * announced engines. Never ambient: scanning runs only on this call.
	 */
	async scan({ accessToken, homeId } = {}) {
		const { did } = await requireSession({ accessToken, verifySession: this.verifySession });
		await this.#requireOwner(did, homeId);
		const engines = await this.#engines();
		await this.audit.record({
			type: "discovery",
			homeId,
			actorIdentityRef: did,
			deviceSignature: null,
			detail: { kind: "engine", action: "scan", count: engines.length },
			outcome: "found",
		});
		return {
			engines: engines.map((engine) => this.viewEngine(engine)),
			scannedAt: this.now(),
			// The documented fallback for an owner who cannot see the
			// announcements: the pairing code, no address. Family language.
			fallback: {
				copy: "If your engine isn't listed, connect it with the pairing code shown on the engine's own screen:  porchlight engine connect <the pairing code>",
			},
		};
	}

	/**
	 * POST /homes/:homeId/engine/pair — THE confirm-once. Owner-gated,
	 * device-signed, audited; mint → exchange → write in this single call.
	 */
	async pair({ accessToken, homeId, payload, signature } = {}) {
		const { did, deviceSignature } = await requireSignedSession({
			accessToken, payload, signature,
			verifySession: this.verifySession,
			registeredDeviceKey: this.registeredDeviceKey,
		});
		await this.#requireOwner(did, homeId);
		const engineId = typeof payload?.engineId === "string" ? payload.engineId.trim() : "";
		const code = typeof payload?.code === "string" ? payload.code.trim() : "";
		if (!engineId || !code) {
			return fail("E_VALIDATION", "Confirm the match: pick the engine from the list and enter the pairing code shown on its screen.");
		}
		const engines = await this.#engines();
		const engine = engines.find((row) => row.id === engineId);
		if (!engine) {
			return fail("E_ENGINE_NOT_FOUND", "That engine isn't advertising on your network right now — scan again and confirm from the fresh list.");
		}
		return this.#exchange({
			engine, code,
			actor: { did, homeId },
			deviceSignature,
			surface: "app",
		});
	}

	/**
	 * POST /homes/:homeId/engine/unpair — the owner-gated teardown. The
	 * connection of record clears to all-null (fail-closed law unchanged)
	 * and one audit row records the owner action.
	 */
	async unpair({ accessToken, homeId, payload, signature } = {}) {
		const { did, deviceSignature } = await requireSignedSession({
			accessToken, payload: payload ?? {}, signature,
			verifySession: this.verifySession,
			registeredDeviceKey: this.registeredDeviceKey,
		});
		await this.#requireOwner(did, homeId);
		if (!this.engineConfig?.write) {
			return fail("E_ENGINE_SCAN_UNAVAILABLE", ENGINE_PAIR_COPY.E_ENGINE_SCAN_UNAVAILABLE);
		}
		await this.engineConfig.write(null);
		await this.audit.record({
			type: "discovery",
			homeId,
			actorIdentityRef: did,
			deviceSignature,
			detail: { kind: "engine", action: "unpair", surface: "app" },
			outcome: "unpaired",
		});
		return { state: "unpaired" };
	}

	/**
	 * GET /homes/:homeId/engine/status — the family-facing connection
	 * state. Any member may read it (the banner renders for everyone);
	 * changing it is owner-only.
	 */
	async status({ accessToken, homeId } = {}) {
		const { did } = await requireSession({ accessToken, verifySession: this.verifySession });
		await this.homes.authorizeMember({ did, homeId });
		return this.#connectionState();
	}

	/**
	 * The machine-local CLI path (hub ops-token already authenticated the
	 * caller): the same mint → exchange → write as the UI path, the engine
	 * resolved by walking the discovered announcements with the code.
	 */
	async connectForMachine({ code } = {}) {
		const trimmed = typeof code === "string" ? code.trim() : "";
		if (!trimmed) {
			return fail("E_VALIDATION", "Give the pairing code from the engine's own screen.");
		}
		if (!this.machineOwner) {
			return fail("E_NOT_PERMITTED", "The engine connect command needs the hub's machine-local permission — run it on the hub's own machine.");
		}
		const owner = await this.machineOwner();
		if (!owner?.did || !owner?.homeId) {
			return fail("E_NOT_PERMITTED", "This hub has no home set up yet — finish setup first, then connect the engine.");
		}
		const engines = await this.#engines();
		if (engines.length === 0) {
			return fail("E_ENGINE_NOT_FOUND", ENGINE_PAIR_COPY.E_ENGINE_NOT_FOUND);
		}
		// The claim probe resolves WHICH engine the code belongs to without
		// consuming it and before any secret rides. Refusals accumulate so
		// the final refusal names the true state.
		let target = null;
		let refused = null;
		for (const engine of engines) {
			const claim = this.client
				? await this.client.claim(engine, { code: trimmed })
				: { ok: false, code: "transport" };
			if (claim?.ok) {
				target = engine;
				break;
			}
			refused = refused ?? claimStateOf(claim);
			if (claimStateOf(claim) === "used") refused = "used";
		}
		if (!target) {
			return fail(refusedCodeOf(refused), ENGINE_PAIR_COPY[refusedCodeOf(refused)]);
		}
		const result = await this.#exchange({
			engine: target, code: trimmed,
			actor: { did: owner.did, homeId: owner.homeId },
			deviceSignature: null,
			surface: "cli",
		});
		return { ...result, engine: { id: result.engine.id, name: result.engine.name } };
	}

	// --- internals -------------------------------------------------------------

	/** The owner-only verdict (the same one the camera discovery confirm applies). */
	async #requireOwner(did, homeId) {
		const authorized = await this.homes.authorizeMember({ did, homeId });
		if (authorized.access?.accessClass !== "owner-membership" || authorized.role !== "owner") {
			return fail("E_NOT_PERMITTED", "Connecting the camera engine is the home owner's surface — ask them to do it.");
		}
		return authorized;
	}

	/** The announcement browse of record; absent/paused → the named fallback. */
	async #engines() {
		if (!this.browse?.scan) {
			return fail("E_ENGINE_SCAN_UNAVAILABLE", ENGINE_PAIR_COPY.E_ENGINE_SCAN_UNAVAILABLE);
		}
		try {
			const { engines } = await this.browse.scan();
			return engines ?? [];
		} catch (error) {
			return fail("E_ENGINE_SCAN_UNAVAILABLE", `The engine announcement browse couldn't run — ${error?.message ?? error}. ${ENGINE_PAIR_COPY.E_ENGINE_SCAN_UNAVAILABLE}`);
		}
	}

	/**
	 * The mint → exchange → write → verify corridor shared by the UI path
	 * and the CLI fallback. The bridge secret is minted HERE (fresh per
	 * pairing; re-running the flow replaces the connection of record
	 * cleanly), exchanged in THIS call (single-use code consumes it), and
	 * written through the hub's config writer via the injected seam.
	 */
	async #exchange({ engine, code, actor, deviceSignature, surface }) {
		if (!this.client) {
			return fail("E_ENGINE_SCAN_UNAVAILABLE", ENGINE_PAIR_COPY.E_ENGINE_SCAN_UNAVAILABLE);
		}
		const secret = mintSecret();
		const accepted = await this.client.accept(engine, { code, secret });
		if (!accepted?.ok && accepted?.code && ["invalid", "expired", "used"].includes(String(accepted.code))) {
			const refusalCode = refusalOf(accepted);
			return fail(refusalCode, ENGINE_PAIR_COPY[refusalCode]);
		}
		if (!accepted?.ok) {
			return fail("E_ENGINE_UNAVAILABLE", "The camera engine couldn't be reached to pair — check it's running and try again.");
		}
		if (!accepted.baseUrl) {
			return fail("E_ENGINE_UNAVAILABLE", ENGINE_PAIR_COPY.E_ENGINE_UNAVAILABLE);
		}
		if (!this.engineConfig?.write) {
			return fail("E_PAIR_WRITE", ENGINE_PAIR_COPY.E_PAIR_WRITE);
		}
		let written = null;
		try {
			written = await this.engineConfig.write({
				baseUrl: accepted.baseUrl,
				busUrl: accepted.busUrl ?? null,
				secret,
				statusUrl: `http://${engine.host}:${Number(engine.port)}`,
			});
		} catch (error) {
			return fail("E_PAIR_WRITE", `${ENGINE_PAIR_COPY.E_PAIR_WRITE} (${error?.message ?? error})`);
		}
		if (!written?.baseUrl || !written?.secret) {
			return fail("E_PAIR_WRITE", ENGINE_PAIR_COPY.E_PAIR_WRITE);
		}
		// Verification of record: the health plane answering WITH the issued
		// secret is the only connected state. Pairing success is verified,
		// never assumed.
		const verify = await this.client.verifyHealth(engine, { secret });
		const verified = verify?.verified === true;
		const reason = verified
			? null
			: verify?.state === "secret-refused"
				? "The engine refused the new connection — reconnect to pair it fresh."
				: "The engine isn't answering after pairing — check that it's running, then reconnect.";
		await this.audit.record({
			type: "discovery",
			homeId: actor.homeId,
			actorIdentityRef: actor.did,
			deviceSignature,
			detail: {
				kind: "engine", action: "pair", surface,
				engineId: engine.id ?? null, name: accepted.name ?? engine.name ?? null,
				verified,
			},
			outcome: "paired",
		});
		return {
			state: verified ? "connected" : "degraded",
			engine: { id: engine.id ?? null, name: accepted.name ?? engine.name ?? null, host: engine.host },
			verified,
			reason,
		};
	}

	/** The family-facing connection state, live-read (never a stale copy). */
	async #connectionState() {
		const engine = this.engineConfig?.read?.() ?? null;
		if (!engine || (!engine.baseUrl && !engine.secret)) {
			return { state: "unpaired", engine: null, reason: null };
		}
		if (!engine.statusUrl) {
			return {
				state: "degraded",
				engine: { name: null, host: null },
				reason: "This connection predates the pairing flow — reconnect the engine to refresh it.",
			};
		}
		if (!this.client) {
			return { state: "degraded", engine: { name: null, host: null }, reason: "The engine isn't answering this hub right now — reconnect to re-pair." };
		}
		const hostPort = engine.statusUrl.replace(/^https?:\/\//, "");
		const [host, portRaw] = hostPort.split(":");
		const live = await this.client.liveness({ host, port: Number(portRaw) });
		if (live?.state !== "reachable") {
			return {
				state: "degraded",
				engine: { name: null, host: host ?? null },
				reason: "The camera engine isn't answering — make sure it's running, or reconnect it.",
			};
		}
		return { state: "connected", engine: { name: live?.name ?? null, host: host ?? null }, reason: null };
	}

	/** The scan view the engine-connect surface renders — no address vocabulary. */
	viewEngine(engine) {
		return {
			id: engine.id,
			name: engine.name ?? null,
			health: {
				reachable: engine.health?.reachable === true,
				state: engine.health?.state ?? "unreachable",
				summary: engine.health?.summary ?? null,
			},
		};
	}
}

function refusalOf(accepted) {
	switch (String(accepted?.code ?? "")) {
		case "expired": return "E_ENGINE_CODE_EXPIRED";
		case "used": return "E_ENGINE_CODE_USED";
		default: return "E_ENGINE_CODE_INVALID";
	}
}

function claimStateOf(claim) {
	if (claim?.ok === true) return "claimed";
	if (["invalid", "expired", "used", "transport"].includes(String(claim?.code ?? ""))) return String(claim.code);
	return "invalid";
}

function refusedCodeOf(state) {
	switch (state) {
		case "expired": return "E_ENGINE_CODE_EXPIRED";
		case "used": return "E_ENGINE_CODE_USED";
		case "transport": return "E_ENGINE_UNAVAILABLE";
		default: return "E_ENGINE_CODE_INVALID";
	}
}

/** The bridge secret mint of record: 32 random bytes, hex — fresh per pairing. */
function mintSecret() {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function defaultNow() {
	return new Date().toISOString();
}

export default EnginePairingService;
