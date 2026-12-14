// search-provider.test.js — PORCH-191: the runtime package's web-search
// provider interface of record (the code-home split holds: the interface
// lives here, the concrete provider is the hub module's implementation).

import { test } from "node:test";
import assert from "node:assert/strict";

import {
	assertSearchProvider,
	normalizeSearchInput,
	WEB_SEARCH_DEFAULT_LIMIT,
	WEB_SEARCH_MAX_LIMIT,
	WEB_SEARCH_RESULT_FIELDS,
} from "../src/index.js";

test("the interface of record accepts a conforming provider", () => {
	const provider = assertSearchProvider({
		name: "duckduckgo",
		search: async (_query, _options) => ({
			provider: "duckduckgo",
			results: [{ title: "t", url: "https://example.com", snippet: "s" }],
		}),
	});
	assert.equal(provider.name, "duckduckgo");
	assert.deepEqual(WEB_SEARCH_RESULT_FIELDS, ["title", "url", "snippet"]);
});

test("the interface of record refuses a shape that does not conform", () => {
	assert.throws(() => assertSearchProvider(null), /WebSearchProvider/);
	assert.throws(() => assertSearchProvider({ search: async () => ({}) }), /name must be a non-empty string/);
	assert.throws(() => assertSearchProvider({ name: "brave" }), /search must be a/);
});

test("the search input of record bounds the query and clamps the limit", () => {
	const input = normalizeSearchInput("  porchlight inc madison  ", { limit: 3 });
	assert.equal(input.query, "porchlight inc madison");
	assert.equal(input.limit, 3);
	assert.equal(input.memberId, null);

	assert.equal(normalizeSearchInput("test").limit, WEB_SEARCH_DEFAULT_LIMIT);
	assert.equal(normalizeSearchInput("test", { limit: 1000 }).limit, WEB_SEARCH_MAX_LIMIT);
	assert.equal(normalizeSearchInput("test", { limit: "4" }).limit, 4);
	assert.equal(normalizeSearchInput("test", { limit: 0 }).limit, WEB_SEARCH_DEFAULT_LIMIT);

	const bounded = normalizeSearchInput("x".repeat(1000));
	assert.equal(bounded.query.length < 1000, true);
	assert.throws(() => normalizeSearchInput("   "), /query is required/);
	assert.throws(() => normalizeSearchInput(42), /query is required/);
});
