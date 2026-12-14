// agent-web.test.js — PORCH-191: the web family's pure row of record — the
// pane names the web call (query/url/result count/status/size), never
// narrates; refusals stay the hub's plain language in the refusal path.

import { test } from "node:test";
import assert from "node:assert/strict";

import { webActivityLine, WEB_TOOLS } from "../src/agent-web.js";

test("web tool rows name their own call", () => {
	assert.deepEqual(WEB_TOOLS, ["web_search", "web_fetch", "web_read"]);
	assert.equal(
		webActivityLine({ role: "tool", tool: "web_search", args: { query: "porchlight inc madison" }, text: JSON.stringify({ ok: true, result: { query: "porchlight inc madison", count: 3 } }) }),
		"Searched the web for “porchlight inc madison” — 3 results",
	);
	assert.equal(
		webActivityLine({ role: "tool", tool: "web_search", args: { query: "porchlight inc madison" }, text: JSON.stringify({ ok: true, result: { count: 1 } }) }),
		"Searched the web for “porchlight inc madison” — 1 result",
	);
	assert.equal(
		webActivityLine({ role: "tool", tool: "web_fetch", args: { url: "https://example.com/x", method: "POST" }, text: JSON.stringify({ ok: true, result: { status: 200 } }) }),
		"Fetched https://example.com/x — status 200",
	);
	assert.equal(
		webActivityLine({ role: "tool", tool: "web_read", args: { url: "https://example.com/js" }, text: JSON.stringify({ ok: true, result: { chars: 4500, text: "..." } }) }),
		"Read https://example.com/js — 4500 readable characters",
	);
	// the outcome payload is optional: the call's own answer names enough
	assert.equal(webActivityLine({ role: "tool", tool: "web_read", args: { url: "https://example.com/js" }, text: "not json" }), "Read https://example.com/js");
});

test("every other entry — or a web entry with no nameable argument — stays the pane's generic row", () => {
	assert.equal(webActivityLine(null), null);
	assert.equal(webActivityLine({ role: "tool", tool: "home_turn_on", args: {} }), null);
	assert.equal(webActivityLine({ role: "tool", tool: "web_search", args: {} }), null);
	assert.equal(webActivityLine({ role: "tool", tool: "web_fetch", args: { url: "  " }, text: "{}" }), null);
	assert.equal(webActivityLine({ role: "user", tool: "web_read", args: { url: "https://example.com" } }), null);
});
