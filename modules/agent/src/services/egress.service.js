/**
 * The single managed egress path (PORCH-189, PORCH-I-013 pair 1): the ONLY
 * outbound path for egress-class tools (search, fetch, the reader, and any
 * future external call). Every request rides this service; a direct-socket
 * path from a tool does not exist (the CI source pin holds in the tools
 * layer) and the per-tool owner gate is the owner's egress sanction — this
 * service invents no global toggle.
 *
 * Guards at the service, before any byte leaves the hub: loopback,
 * link-local, private/internal-range, and hub-origin targets refuse with
 * plain language (DNS resolved before the call, so a hostname that resolves
 * internal refuses exactly as the literal address does). Ceilings: a
 * request timeout and a response-size bound (an over-bound body truncates
 * at the bound and says so — a ceiling binds, it does not fail the
 * transport). Zero telemetry is untouched: every call lands a HUB-LOCAL
 * audit row (the agent audit family: tool, member, target host, host
 * class, outcome) and nothing about the call ever leaves the hub.
 */
export class ManagedEgressService {
	/**
	 * @param {{
	 *   audit: import("./audit.service.js").AgentAuditService,
	 *   selfOrigins?: string[],
	 *     The hub's own origins of record (the local serving origin and the
	 *     tunnel URL): requests back to them refuse as hub-origin targets.
	 *   timeoutMs?: number,
	 *   maxBytes?: number,
	 *   fetch?: typeof globalThis.fetch,
	 *   resolve?: (host: string) => Promise<{ address: string, family: number }[]>,
	 *     The DNS seam (defaults to node:dns/promises lookup all, in the hub
	 *     wiring — never imported here, the service keeps no direct socket
	 *     machinery of its own).
	 *   now?: () => string,
	 * }}
	 */
	constructor({ audit, selfOrigins = null, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, fetch = null, resolve = null, now = defaultNow } = {}) {
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("ManagedEgressService: the agent audit service is required (egress is audited, hub-local, never silent)");
		}
		this.audit = audit;
		this.selfOrigins = Array.isArray(selfOrigins) ? selfOrigins.filter(Boolean).map(String) : [];
		this.timeoutMs = timeoutMs;
		this.maxBytes = maxBytes;
		this.requestImpl = fetch ?? globalThis.fetch;
		this.resolveImpl = resolve ?? null;
		this.now = now;
	}

	/**
	 * One managed outbound call. The tool's per-family owner gate is
	 * composed BEFORE this call (gates decide existence); this layer owns
	 * the path law: one route, guards, ceilings, one hub-local audit row.
	 *
	 * @param {{
	 *   tool: string, memberId: string,
	 *   url: string, method?: string, headers?: object, body?: string | null,
	 *   timeoutMs?: number, maxBytes?: number,
	 * }} input
	 */
	async request(input) {
		const started = Date.now();
		const { tool, memberId } = input ?? {};
		const urlRefusal = await this.#guard(input?.url);
		if (urlRefusal) {
			await this.#auditDenied(tool, memberId, input?.url, urlRefusal.hostClass, urlRefusal.reason, started);
			throw egressError("E_EGRESS_REFUSED", urlRefusal.reason);
		}
		const url = new URL(input.url);
		const host = url.hostname;
		try {
			const response = await this.requestImpl(input.url, {
				method: input.method ?? "GET",
				headers: sanitizeHeaders(input.headers),
				body: input.body ?? undefined,
				signal: AbortSignal.timeout(input.timeoutMs ?? this.timeoutMs),
				redirect: "follow",
			});
			const read = await boundedRead(response.body, input.maxBytes ?? this.maxBytes);
			const outcome = {
				ok: true,
				status: response.status,
				headers: Object.fromEntries(response.headers ?? []),
				body: read.text,
				bytes: read.bytes,
				truncated: read.truncated,
				contentType: response.headers?.get("content-type") ?? null,
			};
			await this.audit.record({
				type: "tool-egress",
				actorIdentityRef: memberId ?? null,
				detail: {
					tool: tool ?? null,
					method: input.method ?? "GET",
					targetHost: host,
					hostClass: "external",
					status: response.status,
					bytes: read.bytes,
					truncated: read.truncated,
					durationMs: Date.now() - started,
				},
				outcome: "recorded",
			});
			return outcome;
		} catch (cause) {
			if (cause?.code === "E_EGRESS_REFUSED") throw cause;
			const reason = cause?.name === "TimeoutError" || cause?.code === "ABORT_ERR"
				? "The site stopped answering within its time ceiling — the request was cut, never hung."
				: `The request did not answer: ${cause?.message ?? "unknown transport failure"}.`;
			await this.audit.record({
				type: "tool-egress",
				actorIdentityRef: memberId ?? null,
				detail: { tool: tool ?? null, method: input.method ?? "GET", targetHost: host, hostClass: "external", outcome: "failed", reason, durationMs: Date.now() - started },
				outcome: "recorded",
			});
			throw egressError("E_EGRESS_FAILED", reason);
		}
	}

	/**
	 * The reader-class leg of the single managed path (PORCH-191, PORCH-I-013
	 * pair 3): the page reader's byte transport is the provisioned headless
	 * browser engine (runtime setup installs it — the npm-only law), so this
	 * service cannot carry the engine's own fetch. The SANCTION carries the
	 * path law instead: the same guard set (scheme, hostname, every resolved
	 * address, the hub's own origins) runs before the engine touches the
	 * page, and the hub-local tool-egress audit row lands here — refusals and
	 * sanctioned reads alike. A refused target never reaches the engine.
	 *
	 * @param {{
	 *   tool: string, memberId: string,
	 *   url: string,
	 * }} input
	 * @returns {Promise<{ host: string }>} the sanctioned target host of record
	 */
	async sanction(input) {
		const started = Date.now();
		const { tool, memberId } = input ?? {};
		const urlRefusal = await this.#guard(input?.url);
		if (urlRefusal) {
			await this.#auditDenied(tool, memberId, input?.url, urlRefusal.hostClass, urlRefusal.reason, started);
			throw egressError("E_EGRESS_REFUSED", urlRefusal.reason);
		}
		const host = new URL(input.url).hostname;
		await this.audit.record({
			type: "tool-egress",
			actorIdentityRef: memberId ?? null,
			detail: { tool: tool ?? null, method: "RENDER", targetHost: host, hostClass: "external", outcome: "sanctioned", durationMs: Date.now() - started },
			outcome: "recorded",
		});
		return { host };
	}

	/** The guard set: scheme, hostname, and every resolved address, against the internal ranges and the hub's own origins. */
	async #guard(rawUrl) {
		if (typeof rawUrl !== "string" || rawUrl.length === 0) {
			return { hostClass: "invalid", reason: "The tool needs the full http(s) address to reach — nothing was given to route." };
		}
		let url;
		try {
			url = new URL(rawUrl);
		} catch {
			return { hostClass: "invalid", reason: "That is not a well-formed http(s) address — give the full URL including its scheme." };
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") {
			return { hostClass: "invalid", reason: `Only http and https reach the internet through the managed path — ${url.protocol} does not.` };
		}
		if (/\.local$/i.test(url.hostname) || /^localhost$/i.test(url.hostname)) {
			return { hostClass: "loopback", reason: loopbackReason(url.hostname) };
		}
		if (this.selfOrigins.some((origin) => origin.replace(/\/$/, "") === `${url.protocol}//${url.host}`)) {
			return { hostClass: "hub-origin", reason: hubOriginReason(url.host) };
		}
		const addresses = await this.#resolvedAddresses(url.hostname);
		for (const address of addresses) {
			const internal = classifyInternal(address);
			if (internal) {
				return { hostClass: internal, reason: address.startsWith(":") ? `${internalReason(internal, url.hostname)} The host name resolved to the internal address ${address}.` : `${internalReason(internal, url.hostname)} The host name resolved to the internal address ${address}.` };
			}
		}
		return null;
	}

	async #resolvedAddresses(host) {
		if (isLiteralIp(host)) return normalizeIp(host);
		if (!this.resolveImpl) return [];
		try {
			return (await this.resolveImpl(host)).map((entry) => (typeof entry === "string" ? entry : entry.address));
		} catch {
			// A name that fails to resolve is the transport's failure, not a guard
			// verdict: the call proceeds and the transport surfaces the failure.
			return [];
		}
	}

	async #auditDenied(tool, memberId, rawUrl, hostClass, reason, started) {
		let host = rawUrl ?? null;
		try {
			host = rawUrl ? new URL(rawUrl).host : null;
		} catch { /* the invalid URL's text rides the row */ }
		await this.audit.record({
			type: "tool-egress",
			actorIdentityRef: memberId ?? null,
			detail: { tool: tool ?? null, targetHost: host, hostClass, outcome: "refused", reason, durationMs: Date.now() - started },
			outcome: "recorded",
		});
	}
}

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_BYTES = 2_000_000;

function egressError(code, message) {
	const e = new Error(message);
	e.code = code;
	return e;
}

/** Request headers of record: never carry member credentials (the family-safety law); only well-formed string headers ride. */
function sanitizeHeaders(headers) {
	if (!headers || typeof headers !== "object") return undefined;
	const clean = {};
	for (const [name, value] of Object.entries(headers)) {
		if (typeof name === "string" && name && typeof value === "string" && value && !/^authorization$|^cookie$|^proxy-authorization$/i.test(name)) {
			clean[name] = value;
		}
	}
	return Object.keys(clean).length > 0 ? clean : undefined;
}

function loopbackReason(host) {
	return `The agent's web tools reach the internet, not this hub's own machine — ${host} is the loopback and refuses, always.`;
}
function hubOriginReason(host) {
	return `${host} is the hub's own origin — the managed egress path refuses the hub, never the member's agent reaching in.`;
}
function internalReason(hostClass, host) {
	if (hostClass === "link-local") return `${host} is a link-local address on the local network segment — outside the managed path.`;
	return `${host} sits on an internal, non-routed range — the managed egress path carries internet traffic only.`;
}

/** The internal-range classification of record: loopback, link-local, and every private/non-routed range refuse (IPv4 + IPv6). */
export function classifyInternal(address) {
	const [v4, v6] = address.includes(":") ? [null, address.toLowerCase()] : [address, null];
	if (v4) {
		if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return null; // not an IP literal of ours
		const parts = v4.split(".").map(Number);
		if (parts.some((p) => p < 0 || p > 255)) return "invalid";
		if (parts[0] === 127) return "loopback";
		if (parts[0] === 10) return "internal";
		if (parts[0] === 169 && parts[1] === 254) return "link-local";
		if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return "internal";
		if (parts[0] === 192 && parts[1] === 168) return "internal";
		if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return "internal";
		if (parts[0] === 0) return "internal";
		return null;
	}
	if (v6) {
		const bare = v6.replace(/^\[|\]$/g, "");
		if (bare === "::1" || bare === "::") return "loopback";
		if (/^fe[89ab]/.test(bare)) return "link-local";
		if (/^f[cd][0-9a-f]{2}:|^fc:|^fd:/.test(bare)) return "internal";
		if (bare.startsWith("::ffff:")) return classifyInternal(bare.slice(7));
		if (bare.startsWith("::ffff:0:")) return "internal";
		return null;
	}
	return "invalid";
}

function isLiteralIp(host) {
	return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

function normalizeIp(host) {
	return [host.replace(/^\[|\]$/g, "")];
}

/** Read a response body at the ceiling: bind at maxBytes, mark the bound, never fail the transport for size. */
async function boundedRead(body, maxBytes) {
	if (!body) return { text: "", bytes: 0, truncated: false };
	const reader = body.getReader?.();
	if (!reader) {
		const text = String(body).slice(0, maxBytes);
		return { text, bytes: text.length, truncated: String(body).length > maxBytes };
	}
	let bytes = 0;
	let truncated = false;
	const out = [];
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (bytes + value.length > maxBytes) {
			out.push(value.subarray(0, Math.max(0, maxBytes - bytes)));
			bytes = maxBytes;
			truncated = true;
			await reader.cancel().catch(() => {});
			break;
		}
		out.push(value);
		bytes += value.length;
	}
	return { text: Buffer.concat(out).toString("utf8"), bytes, truncated };
}

function defaultNow() {
	return new Date().toISOString();
}
