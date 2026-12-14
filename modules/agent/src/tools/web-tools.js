// web-tools.js — the web-access family's hub implementations (PORCH-191,
// PORCH-I-013 pair 3, the code-home split): the runtime package declares the
// contract (WEB_TOOL_CONTRACT — search, fetch, read); the agent module
// implements behind it over the single managed egress path.
//
// The path law carries in the seams, never in the tools: web_fetch and
// web_search ride the ManagedEgressService request seam (guards, ceilings,
// hub-local audit rows, credential-free headers — the tools carry no member
// credential and never send auth material), and web_read sanctions through
// the same service before the provisioned engine loads the page. The owner
// gate (`search` / `fetch` / `reader`) composes at registration
// (registerGatedTool) — gates decide existence; the tools carry no gate or
// permission logic of their own.
import {
	assertSearchProvider,
	normalizeSearchInput,
} from "@porchlight/agent-runtime";

/**
 * @param {{
 *   egress: import("../services/egress.service.js").ManagedEgressService,
 *   reader: import("../services/reader.service.js").ReaderService,
 *   searchProvider: import("@porchlight/agent-runtime").WebSearchProvider,
 * }} deps
 * @returns {Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createWebTools({ egress, reader, searchProvider }) {
	if (!egress || typeof egress.request !== "function") {
		throw new TypeError("createWebTools: the managed egress service is required — every egress-class call rides the one managed path; no tool carries its own transport");
	}
	if (!reader || typeof reader.read !== "function") {
		throw new TypeError("createWebTools: the reader service is required — the browser is a reader, never an actor");
	}
	assertSearchProvider(searchProvider);

	return [
		{
			name: "web_search",
			run: (args, authority) => search(searchProvider, args, authority),
		},
		{
			name: "web_fetch",
			run: (args, authority) => fetchUrl(egress, args, authority),
		},
		{
			name: "web_read",
			run: (args, authority) => readUrl(reader, args, authority),
		},
	];
}

/**
 * Search: bounded results (titles, links, snippets) from the free provider
 * of record, with zero key, account, or cost configuration. The provider
 * swap is an implementation change behind the runtime interface — the tool
 * call and its schema never change.
 */
async function search(provider, args, authority) {
	const input = args && typeof args === "object" ? args : {};
	const memberId = authority?.memberId ?? null;
	const normalized = normalizeSearchInput(input.query ?? "", { limit: input.limit, memberId });
	try {
		const { results } = await provider.search(normalized.query, { limit: normalized.limit, memberId });
		return {
			query: normalized.query,
			count: results.length,
			results,
			note: results.length === 0
				? "The search returned no results for that query."
				: `Read a result with web_read, or request it directly with web_fetch.`,
		};
	} catch (cause) {
		if (cause?.code === "E_EGRESS_REFUSED" || cause?.code === "E_EGRESS_FAILED") throw cause;
		if (cause instanceof TypeError) throw cause;
		throw Object.assign(new Error(`The web search didn't complete: ${plainCause(cause)}`), { code: "E_WEB_SEARCH_FAILED" });
	}
}

/**
 * Fetch: one full HTTP request (method, headers, body) riding the managed
 * egress path; the response returns to the turn bounded for context — a
 * large response binds at the ceiling and says so, and the further chunks
 * are the agent's demand (a Range header rides the next fetch's headers).
 */
async function fetchUrl(egress, args, authority) {
	const input = args && typeof args === "object" ? args : {};
	if (typeof input.url !== "string" || input.url.trim().length === 0) {
		throw Object.assign(new Error("The fetch needs the full http(s) address to request — the URL is the one required field."), { code: "E_WEB_FETCH_INPUT" });
	}
	const response = await egress.request({
		tool: "web_fetch",
		memberId: authority?.memberId ?? null,
		url: input.url.trim(),
		method: typeof input.method === "string" && input.method.trim().length > 0 ? input.method.trim().toUpperCase() : "GET",
		headers: input.headers,
		body: typeof input.body === "string" ? input.body : undefined,
	});
	const contentType = response.contentType ?? "";
	const textual = /^(text\/|application\/(json|xml|javascript|rss|atom|xhtml))/i.test(contentType) || contentType === "";
	return {
		ok: true,
		url: input.url.trim(),
		status: response.status,
		headers: response.headers ?? {},
		contentType,
		bytes: response.bytes,
		truncated: !!response.truncated,
		// Content-type-aware handling: readable bodies carry their text; a
		// binary body carries its metadata only (never a dumped blob).
		body: textual ? response.body : null,
		bodyNote: response.truncated
			? `The response was bounded to its first ${response.bytes} bytes. Fetch the further chunks on demand: ride headers { "Range": "bytes=${response.bytes}-" } on the next fetch if the server honors ranges.`
			: (textual ? null : `The response is binary content (${contentType || "unknown type"}); its size is ${response.bytes} bytes — the body text is not carried.`),
	};
}

/**
 * Read: the provisioned engine loads the page (render ceilings hold) and
 * returns its readable content — strictly a reader, never an actor.
 */
async function readUrl(reader, args, authority) {
	const input = args && typeof args === "object" ? args : {};
	if (typeof input.url !== "string" || input.url.trim().length === 0) {
		throw Object.assign(new Error("The reader needs the full http(s) address to load — the URL is the one required field."), { code: "E_WEB_READ_INPUT" });
	}
	const content = await reader.read({ memberId: authority?.memberId ?? null, url: input.url.trim() });
	return {
		ok: true,
		url: input.url.trim(),
		...content,
		note: content.text.trim().length === 0
			? "The page rendered but carried no readable text."
			: `Loaded and rendered (${content.chars} readable characters${content.truncated ? `, bounded at the reader's ceiling` : ""}).`,
	};
}

function plainCause(cause) {
	return typeof cause?.message === "string" && cause.message.length > 0 ? cause.message : "unknown failure";
}
