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
 * plain language — and, PORCH-252 (Brian's Dec 17, 2026 ruling with the
 * loopback correction), the internal-range guard gains the member grant
 * admission step: the guard consults the acting member's local-network
 * grant (read LIVE at call time, no restart). Without a grant (every
 * member's default) a private-range target refuses exactly as the standing
 * internal-range refusal does, with plain language naming the owner as the
 * fix path. With a member-keyed grant, private/LAN targets INCLUDING
 * loopback and the hub's own origins admit — the engine's local model host
 * (127.0.0.1 Ollama-class) is the named motivating target, and no separate
 * hub-origin refusal is invented (the internal-range guard never doubles
 * as the hub-surface boundary; the delegation law and the member's own
 * scopes bound hub-surface reach). Link-local targets refuse for every
 * member, granted or not — the build call of record: link-local is a
 * segment-scoped address class (the SSRF dodge class), not the LAN the
 * ruling admits, and a stricter link-local posture is free to a later
 * ruling. Admitted calls ride the SAME single managed path unchanged: one
 * path, ceilings, guards, and the hub-local audit row, which carries the
 * local-target class. Zero telemetry is untouched: nothing about the call
 * ever leaves the hub.
 *
 * Ceilings: a request timeout and a response-size bound (an over-bound body
 * truncates at the bound and says so — a ceiling binds, it does not fail
 * the transport). Every call lands a HUB-LOCAL audit row (the agent audit
 * family: tool, member, target host, host class, outcome).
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
	 *   grants?: (memberId: string) => Promise<boolean>,
	 *     The per-member local-network grant seam of record (PORCH-252, the
	 *     owner-governance grant class): consulted at call time for every
	 *     internal-range verdict — absent seam = no member is granted (the
	 *     ungranted default of every member), never the admission.
	 *   now?: () => string,
	 * }}
	 */
	constructor({ audit, selfOrigins = null, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, fetch = null, resolve = null, grants = null, now = defaultNow } = {}) {
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("ManagedEgressService: the agent audit service is required (egress is audited, hub-local, never silent)");
		}
		if (grants != null && typeof grants !== "function") {
			throw new TypeError("ManagedEgressService: grants must be a (memberId) => Promise<boolean> seam (the per-member local-network grant, read live at call time)");
		}
		this.audit = audit;
		this.selfOrigins = Array.isArray(selfOrigins) ? selfOrigins.filter(Boolean).map(String) : [];
		this.timeoutMs = timeoutMs;
		this.maxBytes = maxBytes;
		this.requestImpl = fetch ?? globalThis.fetch;
		this.resolveImpl = resolve ?? null;
		this.grantsImpl = grants;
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
		const verdict = await this.#guard(input?.url, memberId);
		if (verdict.refused) {
			await this.#auditDenied(tool, memberId, input?.url, verdict.refused.hostClass, verdict.refused.reason, started);
			throw egressError("E_EGRESS_REFUSED", verdict.refused.reason);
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
					hostClass: verdict.hostClass,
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
				detail: { tool: tool ?? null, method: input.method ?? "GET", targetHost: host, hostClass: verdict.hostClass === "local" ? "local" : "external", outcome: "failed", reason, durationMs: Date.now() - started },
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
		const verdict = await this.#guard(input?.url, memberId);
		if (verdict.refused) {
			await this.#auditDenied(tool, memberId, input?.url, verdict.refused.hostClass, verdict.refused.reason, started);
			throw egressError("E_EGRESS_REFUSED", verdict.refused.reason);
		}
		const host = new URL(input.url).hostname;
		await this.audit.record({
			type: "tool-egress",
			actorIdentityRef: memberId ?? null,
			detail: { tool: tool ?? null, method: "RENDER", targetHost: host, hostClass: verdict.hostClass, outcome: "sanctioned", durationMs: Date.now() - started },
			outcome: "recorded",
		});
		return { host };
	}

	/**
	 * The guard set: scheme, hostname, and every resolved address, against
	 * the internal ranges and the hub's own origins — composed with the
	 * per-member local-network grant (PORCH-252): a granted member's
	 * private/loopback/hub-origin targets admit through this same path and
	 * the verdict carries their local-target class for the audit row.
	 *
	 * @returns {Promise<{ refused: { hostClass: string, reason: string } | null, hostClass: string }>}
	 */
	async #guard(rawUrl, memberId) {
		if (typeof rawUrl !== "string" || rawUrl.length === 0) {
			return { refused: { hostClass: "invalid", reason: "The tool needs the full http(s) address to reach — nothing was given to route." }, hostClass: "invalid" };
		}
		let url;
		try {
			url = new URL(rawUrl);
		} catch {
			return { refused: { hostClass: "invalid", reason: "That is not a well-formed http(s) address — give the full URL including its scheme." }, hostClass: "invalid" };
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") {
			return { refused: { hostClass: "invalid", reason: `Only http and https reach the internet through the managed path — ${url.protocol} does not.` }, hostClass: "invalid" };
		}
		if (/\.local$/i.test(url.hostname) || /^localhost$/i.test(url.hostname)) {
			return await this.#internalVerdict(memberId, "loopback", url.hostname);
		}
		if (this.selfOrigins.some((origin) => origin.replace(/\/$/, "") === `${url.protocol}//${url.host}`)) {
			return await this.#internalVerdict(memberId, "hub-origin", url.host);
		}
		const addresses = await this.#resolvedAddresses(url.hostname);
		for (const address of addresses) {
			const internal = classifyInternal(address);
			if (internal) {
				return await this.#internalVerdict(memberId, internal, url.hostname, address);
			}
		}
		return { refused: null, hostClass: "external" };
	}

	/**
	 * One internal-range verdict composed with the acting member's grant
	 * (read LIVE at call time — a flip applies from the member's next call
	 * with no restart): the grant admits private/LAN ranges INCLUDING
	 * loopback and the hub's own origins (no separate hub-origin refusal is
	 * invented); link-local refuses for every member (the build call of
	 * record); an ungranted member refuses exactly as the standing
	 * internal-range refusal does, with the plain language naming the owner
	 * as the fix path.
	 */
	async #internalVerdict(memberId, hostClass, host, resolvedAddress = null) {
		const granted = await this.#memberGranted(memberId);
		if (granted && hostClass !== "link-local") {
			return { refused: null, hostClass: hostClass === "internal" ? "local" : hostClass };
		}
		const base = internalReason(hostClass, host);
		const reason = resolvedAddress
			? `${base} The host name resolved to the internal address ${resolvedAddress}.`
			: base;
		return { refused: { hostClass, reason }, hostClass };
	}

	/** The grant read: an absent seam means no member is granted (the ungranted default), never the admission. */
	async #memberGranted(memberId) {
		if (typeof this.grantsImpl !== "function") return false;
		try {
			return (await this.grantsImpl(String(memberId ?? ""))) === true;
		} catch {
			// A failed grant read refuses fail-closed: the standing refusal of
			// record — never an admission the seam could not support.
			return false;
		}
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

/**
 * The ungranted-members' internal-range refusal copy of record (PORCH-252,
 * the ruling's fix-path law — the [Assumed] refusal copy confirmed at
 * build): plain language that names the owner as the fix path. A granted
 * member never sees this copy — loopback, private/LAN, and the hub's own
 * origins admit for them; link-local refuses for every member.
 */
function internalReason(hostClass, host) {
	const subject = hostClass === "loopback"
		? "a loopback / local-machine address"
		: hostClass === "hub-origin"
			? "the hub's own origin"
			: hostClass === "link-local"
				? "a link-local address on the local network segment"
				: "an internal, non-routed local address";
	if (hostClass === "link-local") {
		return `${host} is ${subject} — link-local targets refuse along the managed path for every member, grant or not.`;
	}
	return `${host} is ${subject} — local addresses stay out of the managed egress path unless the hub's owner grants the member local network access (per member, in the owner settings). Ask the owner to turn it on, and then this target becomes reachable.`;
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
