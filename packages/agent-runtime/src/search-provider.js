// search-provider.js — the web-search provider interface of record
// (PORCH-191, PORCH-I-013 pair 3, the code-home split).
//
// The runtime package DEFINES the provider interface: `search(query, { limit })`
// resolves to bounded results — titles, links, and snippets. The hub module
// implements a concrete free provider behind it. No key, no account, and no
// cost is configured anywhere in V1 (the free-provider pin on the config
// surface): the provider of record is selected at build time by the hub and
// swapped only as an implementation change — never a schema change (the
// tool schemas of record stay in WEB_TOOL_CONTRACT untouched).
//
// Build-time verification record (December 14, 2026, live from egress):
// both candidates were exercised keylessly. Brave's HTML path serves results,
// but its organic-result anchors are JS-cloaked `/go/v1` redirects that do
// not resolve to real links without a browser — failing the results-are-
// links term. DuckDuckGo's HTML endpoint returns real `uddg` links and
// snippets by design; its anomaly interstitials on some cloud egress IPs are
// an IP-reputation artifact, not a design failure. The pick of record lands
// hub-side (modules/agent) behind this interface.

/** The result shape of record: one organic web result. */
export const WEB_SEARCH_RESULT_FIELDS = Object.freeze(["title", "url", "snippet"]);

/** Bounds of record: results are bounded for context, never dumped. */
export const WEB_SEARCH_DEFAULT_LIMIT = 6;
export const WEB_SEARCH_MAX_LIMIT = 10;
export const WEB_SEARCH_QUERY_MAX = 400;

/**
 * A free web-search provider implementation.
 *
 * @typedef {object} WebSearchProvider
 * @property {string} name the provider's identifier (swappable, never a schema field)
 * @property {(query: string, options?: { limit?: number, memberId?: string | null }) => Promise<{
 *   provider: string,
 *   results: Array<{ title: string, url: string, snippet: string }>,
 * }>} search
 *   Resolves bounded results for the query. Every outbound call the
 *   implementation makes rides the hub's single managed egress path (the
 *   ManagedEgressService seam); the interface carries no transport of its own.
 */

/**
 * Validates one provider implementation against the interface of record.
 *
 * @param {WebSearchProvider} provider
 * @returns {WebSearchProvider} the same provider, validated
 */
export function assertSearchProvider(provider) {
	if (!provider || typeof provider !== "object") {
		throw new TypeError("searchProvider must be an object implementing the WebSearchProvider interface");
	}
	if (typeof provider.name !== "string" || provider.name.length === 0) {
		throw new TypeError("searchProvider.name must be a non-empty string");
	}
	if (typeof provider.search !== "function") {
		throw new TypeError("searchProvider.search must be a (query, { limit, memberId }) => bounded results function");
	}
	return provider;
}

/**
 * Validates and bounds one search execution: the query is a bounded string,
 * the limit clamps into the bounds of record.
 *
 * @param {string} query
 * @param {{ limit?: number|string, memberId?: string | null }} [input]
 * @returns {{ query: string, limit: number, memberId: string | null }} the normalized search input
 */
export function normalizeSearchInput(query, { limit, memberId = null } = {}) {
	if (typeof query !== "string" || query.trim().length === 0) {
		throw new TypeError("search: the query is required — the provider searches for text, never for nothing");
	}
	const bounded = query.trim().slice(0, WEB_SEARCH_QUERY_MAX);
	const parsed = typeof limit === "number" && Number.isFinite(limit) ? Math.floor(limit) : Number.parseInt(String(limit ?? ""), 10);
	const normalizedLimit = Number.isFinite(parsed) && parsed > 0
		? Math.min(parsed, WEB_SEARCH_MAX_LIMIT)
		: WEB_SEARCH_DEFAULT_LIMIT;
	return { query: bounded, limit: normalizedLimit, memberId: typeof memberId === "string" ? memberId : null };
}
