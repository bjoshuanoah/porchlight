// announce.js — the engine's mDNS presence on the local network (PORCH-170).
//
// The engine announces itself as `_porchlight-engine._tcp` so the hub on the
// same network can list it — no engine code rides the TXT, and no credential
// either: the pairing code on the engine's console proves console presence,
// not LAN presence. Every mDNS failure is stated on the log and swallowed:
// discovery degrades, the engine never stops.

// The class of record is the NAMED export: bonjour-service's default export
// resolves to the package namespace, not a constructor, so `new Bonjour()`
// dies with "Bonjour is not a constructor" — announced nowhere, and the hub's
// scan finds nothing. bonjourOfRecord is exported so the default (non-injected)
// path has a regression pin (the tests never touch real multicast).
import { Bonjour } from "bonjour-service";

/** The real, constructible bonjour class the default path builds. */
export const bonjourOfRecord = Bonjour;

/**
 * Create the engine announcer. The bonjour instance (and its publish/unpublish
 * seams) are injectable so tests run with zero multicast; the default builds a
 * real `Bonjour` from bonjour-service.
 * @param {{
 *   type?: string,
 *   proto?: "tcp" | "udp",
 *   name: string,
 *   port: number,
 *   txt: () => Record<string, string>,
 *   logger?: (line: string) => void,
 *   bonjour?: import("bonjour-service").Bonjour | null,
 *   publish?: (serviceConfig: import("bonjour-service").ServiceConfig) => import("bonjour-service").Service,
 *   unpublish?: (service: import("bonjour-service").Service, onDone?: () => void) => void,
 * }} opts
 */
export function createEngineAnnouncer(opts) {
	const {
		type = "porchlight-engine",
		proto = "tcp",
		name,
		port,
		txt,
		logger = () => {},
		unpublish = null,
	} = opts;

	// The default bonjour instance is built lazily — the error callback keeps
	// a broken mDNS stack a stated, non-fatal line (never-silent law).
	/** @type {import("bonjour-service").Bonjour|null} */
	let bonjourInstance = opts.bonjour ?? null;
	const ensureBonjour = () => {
		if (bonjourInstance) return bonjourInstance;
		bonjourInstance = new Bonjour({}, (err) => {
			logger(`[announce] discovery error — the engine stays up and the status page still answers (${err?.message ?? String(err)})`);
		});
		return bonjourInstance;
	};

	/** @type {import("bonjour-service").Service|null} */
	let service = null;
	let stopped = false;

	const announceLine = () => `[announce] discoverable on the local network as "${name}" (${type}.${proto})`;

	/** Publish (or re-publish) with the CURRENT name/txt. Never throws. */
	const publishNow = () => {
		if (stopped) return;
		try {
			const config = { name, type, protocol: proto, port, txt: txt(), probe: false };
			if (opts.publish) {
				service = opts.publish(config);
			} else {
				service = ensureBonjour().publish(config);
			}
			logger(announceLine());
		} catch (err) {
			service = null;
			logger(`[announce] publishing the engine's discovery failed — the engine stays up and the status page still answers (${err instanceof Error ? err.message : String(err)})`);
		}
	};

	const start = publishNow;

	/**
	 * Re-resolve the TXT (and instance identity) and re-publish when anything
	 * changed — a later-renamed engine announces its CURRENT name (TXT is
	 * fixed at publish time, so a change rides a quiet re-publish).
	 */
	const refresh = () => {
		if (stopped || !service) return;
		const current = JSON.stringify({ name, txt: txt() });
		const announced = JSON.stringify({ name: service.name, txt: service.txt ?? {} });
		if (current === announced) return;
		unpublishService(() => {
			publishNow();
		});
	};

	const unpublishService = (onDone) => {
		const svc = service;
		service = null;
		if (!svc) return onDone?.();
		try {
			if (unpublish) unpublish(svc, onDone);
			else if (typeof svc.stop === "function") svc.stop(onDone);
			else onDone?.();
		} catch (err) {
			logger(`[announce] unpublishing the engine's discovery failed (${err instanceof Error ? err.message : String(err)})`);
			onDone?.();
		}
	};

	/**
	 * Stop announcing (goodbye packets, then the socket teardown). Resolves
	 * on a bounded wait — a wedged responder never holds the runtime's stop.
	 * @returns {Promise<void>}
	 */
	const stop = () => new Promise((resolve) => {
		stopped = true;
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			if (!bonjourInstance || opts.publish || opts.bonjour) {
				// An injected instance belongs to its owner — never destroyed here.
				resolve();
				return;
			}
			try {
				bonjourInstance.destroy(() => resolve());
			} catch {
				resolve();
			}
		};
		const timer = setTimeout(finish, 1_500);
		timer.unref?.();
		unpublishService(() => {
			clearTimeout(timer);
			finish();
		});
	});

	return {
		start,
		refresh,
		stop,
		/** The publisher surface of record: current TXT + re-publish seam. */
		publisher: {
			get name() { return name; },
			get type() { return type; },
			get port() { return port; },
			txt: () => txt(),
			refresh,
		},
	};
}
