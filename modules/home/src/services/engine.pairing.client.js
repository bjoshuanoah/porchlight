/**
 * Engine pairing transport client (PORCH-170). The hub's half of the
 * engine↔hub pairing exchange: the pairing surfaces the engine's status
 * server hosts (claim / accept / health-plane secret verification).
 *
 * The engine-side contract of record:
 *   GET  /pairing/status   → {paired, engineId, name, state}
 *   POST /pairing/claim    {code}          → {ok:true,...} | 403 {ok:false, code, ...}
 *   POST /pairing/accept   {code, secret}  → {ok:true, engineId, name, baseUrl, busUrl} | 403 {...}
 *   GET  /health           x-porchlight-engine-secret → 200 (+verifiedSecret) | 403
 *
 * The engine's pairing code is the single-use, expiring credential its own
 * console renders — nothing pairs on announcement presence alone.
 *
 * @param {{ fetchImpl?: typeof fetch, now?: () => Date }} [opts]
 */
export function createEnginePairingClient(opts = {}) {
	const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
	const now = opts.now ?? Date.now;

	const base = (engine) => {
		const host = String(engine?.host ?? "").trim();
		const port = Number(engine?.port);
		if (!host || !Number.isInteger(port) || port <= 0) return null;
		return `http://${host}:${port}`;
	};

	/** One JSON POST, decoded; network/HTTP failures surface as {ok:false, transport:". } states. */
	const post = async (engine, path, body, init = {}) => {
		const root = base(engine);
		if (!root) return { ok: false, code: "transport", state: "unreachable", message: "the engine's address isn't resolvable" };
		try {
			const response = await fetchImpl(root + path, {
				method: "POST",
				headers: { "content-type": "application/json", ...(init.headers ?? {}) },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(init.timeoutMs ?? 5000),
			});
			const json = await response.json().catch(() => ({}));
			return { status: response.status, ...json };
		} catch (error) {
			return { ok: false, code: "transport", state: "unreachable", message: error?.message ?? String(error) };
		}
	};

	return {
		/** The engine's pairing state (informational). */
		async status(engine) {
			const root = base(engine);
			if (!root) return { ok: false, state: "unreachable" };
			try {
				const response = await fetchImpl(root + "/pairing/status", { signal: AbortSignal.timeout(3000) });
				return { ok: response.ok, ...(await response.json().catch(() => ({}))) };
			} catch {
				return { ok: false, state: "unreachable" };
			}
		},

		/**
		 * The claim probe: proves the code is live BEFORE the secret rides
		 * (the CLI fallback walks discovered engines with it). The claim
		 * never consumes the code and never carries a secret.
		 */
		claim: (engine, { code } = {}) => post(engine, "/pairing/claim", { code: String(code ?? "") }),

		/**
		 * THE exchange of record (TS 14): the hub's minted bridge secret
		 * rides the same owner-confirmed call. Success consumes the
		 * engine's one-time code and persists the secret engine-side.
		 */
		accept: (engine, { code, secret } = {}) => post(engine, "/pairing/accept", { code: String(code ?? ""), secret: String(secret ?? "") }),

		/**
		 * The live verification of record: the health plane answering WITH
		 * the issued secret. 200 + verifiedSecret:true is the only passing
		 * state — pairing success is verified, never assumed.
		 */
		async verifyHealth(engine, { secret } = {}) {
			const root = base(engine);
			if (!root) return { verified: false, state: "unreachable" };
			try {
				const response = await fetchImpl(root + "/health", {
					headers: { "x-porchlight-engine-secret": String(secret ?? "") },
					signal: AbortSignal.timeout(3000),
				});
				if (response.status === 403) return { verified: false, state: "secret-refused" };
				if (!response.ok) return { verified: false, state: "unreachable" };
				const health = await response.json().catch(() => ({}));
				return { verified: health?.verifiedSecret === true, state: "reachable", health };
			} catch {
				return { verified: false, state: "unreachable" };
			}
		},

		/** Plain liveness read for the connection state surface (no secret). */
		async liveness(engine) {
			const root = base(engine);
			if (!root) return { state: "unreachable" };
			try {
				const response = await fetchImpl(root + "/health", { signal: AbortSignal.timeout(3000) });
				return { state: response.ok ? "reachable" : "unreachable", ...(await response.json().catch(() => ({}))) };
			} catch {
				return { state: "unreachable" };
			}
		},

		/** Test/inspection hook. */
		nowMs: () => now(),
	};
}

export default createEnginePairingClient;
