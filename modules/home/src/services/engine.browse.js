/**
 * Engine discovery of record (PORCH-170, TS 14 Announce/Discover). The
 * engine supervisor mDNS/Bonjour-announces itself on the deployment LAN
 * while it runs — service type `_porchlight-engine._tcp` (the build
 * decision of record), TXT {id, name, v}. The announcement is
 * informational only: nothing pairs on announcement presence alone.
 *
 * The hub's scan (owner-gated, never ambient) browses the announcement
 * and probes each engine's health plane live, so the scan lists
 * {name, host, live health}. It runs while the engine is already running;
 * no engine restart is ever required to become pairable.
 */
import Bonjour from "bonjour-service";

/** The announcement service type of record (PORCH-170 build decision). */
export const ENGINE_ANNOUNCE_TYPE = "porchlight-engine";

/**
 * @param {{
 *   bonjour?: object | null,
 *   browseTimeMs?: number,
 *   healthTimeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 *   log?: ((line: string) => void) | null,
 * }} [opts] — bonjour injectable (tests); a null bonjour (or any browse
 *   failure) degrades the scan to an empty-but-stated result, never a
 *   silent empty network.
 */
export function createEngineBrowse(opts = {}) {
	const browseTimeMs = Math.max(200, opts.browseTimeMs ?? 1500);
	const healthTimeoutMs = opts.healthTimeoutMs ?? 2500;
	const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
	const log = opts.log ?? ((line) => console.log(line));

	/** One live health probe per discovered engine; a dead plane states itself. */
	const probeHealth = async (host, port) => {
		try {
			const response = await fetchImpl(`http://${host}:${Number(port)}/health`, {
				signal: AbortSignal.timeout(healthTimeoutMs),
			});
			if (!response.ok) return { reachable: false, state: "unreachable", summary: null };
			const health = await response.json().catch(() => ({}));
			const state = typeof health?.status === "string" ? health.status : "unknown";
			const summary = health?.awaitingConfiguration === true ? "running — no cameras set up yet" : "running";
			return { reachable: true, state, summary };
		} catch {
			return { reachable: false, state: "unreachable", summary: null };
		}
	};

	return {
		/** The discovery seam's family surface (one source registered). */
		get size() {
			return 1;
		},

		/**
		 * One browse of record: engines carrying the announcement, each
		 * resolved to {id, name, host, port, health:{reachable, state,
		 * summary}}. Never throws — a browse failure answers zero engines
		 * with the failure stated in `scans` (earned states, never silent).
		 */
		async scan() {
			const scans = [];
			let bonjour = opts.bonjour ?? null;
			let owning = false;
			if (!bonjour) {
				try {
					bonjour = new Bonjour();
					owning = true;
				} catch (error) {
					scans.push({ source: ENGINE_ANNOUNCE_TYPE, ok: false, detail: `the discovery responder couldn't start: ${error?.message ?? error}` });
					return { engines: [], scans };
				}
			}
			try {
				const found = await new Promise((resolve) => {
					const engines = new Map();
					const browser = bonjour.find({ type: ENGINE_ANNOUNCE_TYPE, protocol: "tcp" }, (service) => {
						const id = service?.txt?.id ?? `${service?.name ?? "engine"}`;
						if (!service?.host) return;
						const engine = {
							id: String(id),
							name: String(service?.txt?.name || service?.name || "Camera engine"),
							host: String(service.host).replace(/\.$/, ""),
							port: Number(service.port) || 8970,
							version: service?.txt?.v ?? null,
						};
						engines.set(`${engine.id}`, engine);
					});
					setTimeout(() => {
						try {
							browser?.stop?.();
						} catch {
							/* the browse window closed; the stated result stands */
						}
						resolve([...engines.values()]);
					}, browseTimeMs);
				});
				scans.push({ source: ENGINE_ANNOUNCE_TYPE, ok: true, detail: `${found.length} engine announcement(s) answered` });
				const engines = [];
				for (const engine of found) {
					const health = await probeHealth(engine.host, engine.port);
					engines.push({
						id: engine.id,
						name: engine.name,
						host: engine.host,
						port: engine.port,
						health: { reachable: health.reachable, state: health.state, summary: health.summary },
					});
				}
				return { engines, scans };
			} catch (error) {
				log(`[engine-browse] the engine announcement browse failed: ${error?.message ?? error}`);
				scans.push({ source: ENGINE_ANNOUNCE_TYPE, ok: false, detail: `the announcement browse failed: ${error?.message ?? error}` });
				return { engines: [], scans };
			} finally {
				if (owning && bonjour?.destroy) {
					try {
						bonjour.destroy();
					} catch {
						/* teardown races never sink the scan */
					}
				}
			}
		},
	};
}

export default createEngineBrowse;
