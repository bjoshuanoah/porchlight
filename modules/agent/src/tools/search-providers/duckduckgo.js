// duckduckgo.js — the web-search provider implementation of record (PORCH-191,
// PORCH-I-013 pair 3: the hub implements the concrete free provider behind
// the runtime package's WebSearchProvider interface).
//
// The build-time pick of record: DuckDuckGo's keyless HTML endpoint
// (html.duckduckgo.com/html) — no key, no account, no cost configuration
// anywhere (the V1 free-provider pin). Build-time live verification (Dec 14,
// 2026): Brave's keyless HTML path serves results but cloaks every organic
// link behind JS-resolvable /go/v1 redirects — its keyless path cannot hand
// back links; DuckDuckGo's link-of-record arrives in the page's own uddg
// parameter. The anomaly interstitials some datacenter egress IPs meet are
// the provider's IP-reputation filter, reported honestly, never retried
// sideways.
//
// The provider rides the hub's single managed egress path for every outbound
// call (no direct socket of its own — the CI source pin); a future provider
// swap is an implementation change behind the interface, never a schema
// change.
import { normalizeSearchInput } from "@porchlight/agent-runtime";

const HTML_ENDPOINT = "https://html.duckduckgo.com/html/";

/**
 * The keyless free web-search provider of record (DuckDuckGo, HTML path).
 *
 * @param {{ egress: { request: (input: object) => Promise<object> }, timeoutMs?: number }} deps
 *   The managed egress service of record — every outbound call rides it; the
 *   provider carries no transport of its own.
 */
export function createDuckDuckGoSearchProvider({ egress, timeoutMs = null } = {}) {
	if (!egress || typeof egress.request !== "function") {
		throw new TypeError("createDuckDuckGoSearchProvider: the managed egress service is required — the provider never carries its own transport");
	}
	return {
		name: "duckduckgo",
		/**
		 * @param {string} query
		 * @param {{ limit?: number, memberId?: string | null }} [options]
		 * @returns {Promise<{ provider: string, results: Array<{ title: string, url: string, snippet: string }> }>}
		 */
		async search(query, { limit, memberId } = {}) {
			const input = normalizeSearchInput(query, { limit, memberId });
			const response = await egress.request({
				tool: "web_search",
				memberId: input.memberId,
				url: `${HTML_ENDPOINT}?q=${encodeURIComponent(input.query)}`,
				method: "GET",
				// The provider's plain-web page of record (its interstitials are
				// honest refusals, never credentials).
				headers: {
					Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
					"Accept-Language": "en-US,en;q=0.9",
				},
				...(timeoutMs != null ? { timeoutMs } : {}),
			});
			const page = typeof response?.body === "string" ? response.body : "";
			if (isAnomaly(page)) {
				throw new Error(
					"The free search provider didn't hand back results right now — it challenged this hub's request instead. Try again a little later.",
				);
			}
			const results = parseResults(page, input.limit);
			return { provider: "duckduckgo", results };
		},
	};
}

/**
 * Parses the results page of record into bounded organic results: titles,
 * real links (the uddg parameter is the link of record), and snippets.
 * @param {string} page
 * @param {number} limit
 */
export function parseResults(page, limit) {
	const links = matchLinks(page);
	const snippets = matchSnippets(page);
	const results = [];
	for (let i = 0; i < links.length && results.length < Math.max(1, limit); i++) {
		const link = links[i];
		if (!link.url) continue;
		results.push({
			title: link.title || stripToText(link.rawTitle) || link.url,
			url: link.url,
			snippet: snippets[i] ?? "",
		});
	}
	return results;
}

/** The result anchors of record: real links ride the uddg parameter, in page order. */
function matchLinks(page) {
	const links = [];
	const pattern = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>|<a[^>]+href="([^"]*uddg=[^"]+[^"]*)"[^>]*class="[^"]*result-link[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
	for (const match of page.matchAll(pattern)) {
		const href = match[1] ?? match[3] ?? "";
		const text = match[2] ?? match[4] ?? "";
		const url = extractUddg(href);
		if (url) links.push({ url, rawTitle: text, title: stripToText(text) });
	}
	return links;
}

/** The snippet anchors of record, in page order (same indexing as the links). */
function matchSnippets(page) {
	const pattern = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<td[^>]+class="[^"]*result-snippet[^"]*"[^>]*>([\s\S]*?)<\/td>/g;
	return [...page.matchAll(pattern)].map((m) => stripToText(m[1] ?? m[2] ?? ""));
}

/**
 * The real link of record: DuckDuckGo redirects ride uddg=<urlencoded> (a
 * scheme-relative or absolute query form); decode it, refuse nothing else.
 */
function extractUddg(href) {
	try {
		const url = new URL(href.startsWith("//") ? `https:${href}` : href, "https://duckduckgo.com/");
		const uddg = url.searchParams.get("uddg");
		return uddg && (uddg.startsWith("http://") || uddg.startsWith("https://")) ? uddg : null;
	} catch {
		return null;
	}
}

/** Anomaly interstitials: an honest refusal of record, never a fabricated result. */
function isAnomaly(page) {
	return page.includes("anomaly") || page.includes("challenge-generated");
}

/** Tag-stripped, entity-decoded text (the page's own markup, bounded to readable text). */
function stripToText(markup) {
	return decodeEntities(
		markup
			.replace(/<[^>]*>/g, " ")
			.replace(/\s+/g, " ")
			.trim()
	);
}

function decodeEntities(text) {
	return text
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, "\"")
		.replace(/&#x27;|&#39;|&apos;/g, "'")
		.replace(/&nbsp;/g, " ")
		.replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}
