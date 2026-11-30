/**
 * Live engine-seam facade (PORCH-170). The hub's camera bridge consumes
 * the engine through a transport adapter built from `config.engine`; the
 * pairing flow re-points that connection of record AFTER boot (the
 * confirm-once write, TS 14: no restart is ever required to become
 * healthy). The hub therefore hands the module a PROVIDER that resolves
 * the live connection per call, and this facade gives that provider the
 * exact adapter surface `createHttpEngineAdapter` documents. Unwired
 * (the provider resolves null) answers the same fail-closed gap shapes
 * the adapters answer when the engine can't be reached — the family copy
 * stays in the camera service, which reads `connectivity()`.
 *
 * The facade never caches: each call re-resolves, so a pairing write is
 * visible on the very next surface call.
 *
 * @param {() => object | null} engineProvider — resolves the live adapter
 *   of record or null (all-null engine config = unwired, fail closed).
 */
export function createLiveEngineAdapter(engineProvider) {
	const resolve = () => {
		try {
			return engineProvider?.() ?? null;
		} catch {
			return null;
		}
	};

	/**
	 * The connectivity read the camera service's fail-closed guards call:
	 * { connected: boolean } — true only when an adapter of record exists.
	 */
	const connectivity = () => ({ connected: Boolean(resolve()) });

	return {
		/** Camera onboarding validation (add-camera flow). */
		async validateCamera({ url }) {
			const engine = resolve();
			if (!engine) return { ok: false, reason: "the camera engine isn't connected yet" };
			return engine.validateCamera({ url });
		},
		/** The standing one-upstream re-stream descriptor per camera. */
		async liveFeed(engineCameraId) {
			const engine = resolve();
			if (!engine) return { upstreamId: null, path: "", audio: false };
			return engine.liveFeed(engineCameraId);
		},
		/** The standing media path, streamed through the bridge on demand. */
		async openMedia(path) {
			const engine = resolve();
			if (!engine) return { gap: "unavailable" };
			return engine.openMedia(path);
		},
		/** The engine's segment index (UTC epoch seconds). */
		async segments(params) {
			const engine = resolve();
			if (!engine) return [];
			return engine.segments(params);
		},
		async segmentAt(params) {
			const engine = resolve();
			if (!engine) return { gap: "unavailable" };
			return engine.segmentAt(params);
		},
		/** Event-time evidence resolution (stills/clip refs). */
		async evidenceAt(params) {
			const engine = resolve();
			if (!engine) return { gap: "unavailable" };
			return engine.evidenceAt(params);
		},
		/** The per-camera health planes. */
		async health(engineCameraId) {
			const engine = resolve();
			if (!engine) {
				return { recording: { state: "unavailable" }, playback: { state: "unavailable" }, detection: { state: "unavailable" }, audio: { state: "unavailable" } };
			}
			return engine.health(engineCameraId);
		},
		async serviceHealth() {
			const engine = resolve();
			if (!engine) return { state: "unavailable" };
			return engine.serviceHealth();
		},
		async storage() {
			const engine = resolve();
			if (!engine) return { state: "unavailable" };
			return engine.storage();
		},
		/** PORCH-171: the storage question's relay to the engine console's
		 * REST surface of record; unwired answers the transport-failed state. */
		async storageConsole(input) {
			const engine = resolve();
			if (!engine?.storageConsole) return { status: 0, body: null };
			return engine.storageConsole(input);
		},
		/** The pairing state read (PORCH-170): the camera service's
		 * fail-closed guard distinguishes "no connection of record" from
		 * "configured but unreachable". A static injected adapter (tests)
		 * carries no connectivity read and stays always-connected. */
		connectivity,
	};
}

export default createLiveEngineAdapter;
