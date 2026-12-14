// web-tools.test.js — PORCH-191: the web-access family's hub implementations
// (search / fetch / reader) over their seams — the managed egress path, the
// free search provider, and the provisioned reader engine.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { WEB_TOOL_CONTRACT, toolContractImplementation } from "@porchlight/agent-runtime";

import { ManagedEgressService } from "../src/services/egress.service.js";
import { ReaderService } from "../src/services/reader.service.js";
import { AgentAuditService } from "../src/services/audit.service.js";
import { createWebTools } from "../src/tools/web-tools.js";
import { createDuckDuckGoSearchProvider, parseResults } from "../src/tools/search-providers/duckduckgo.js";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The agent audit service of record over a plain store. */
function audit(store) {
	return new AgentAuditService(store, () => "2026-12-14T00:00:00Z");
}

/** The managed egress path with the test's injected fetch/resolve seams. */
function egress({ audit: theAudit, fetch: fetchImpl = null, resolve = null, maxBytes = null, selfOrigins = [] } = {}) {
	return new ManagedEgressService({
		audit: theAudit,
		selfOrigins,
		...(maxBytes != null ? { maxBytes } : {}),
		...(fetchImpl ? { fetch: fetchImpl } : {}),
		...(resolve ? { resolve } : {}),
	});
}

const DDG_RESULT_PAGE = `
<!DOCTYPE html><html><body>
<div class="links_main deep">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.porchlightinc.org%2F&amp;rut=1">Porchlight, Inc. | Reducing Homelessness</a></h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.porchlightinc.org%2F&amp;rut=1">Porchlight provides &amp; manages shelter &amp; housing in Dane County &#x27;with care&#x27;.</a>
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://html.duckduckgo.com/html/?uddg=https%3A%2F%2Fexample.com%2Fporch&amp;rut=2">Second result — the <b>porch</b> page</a></h2>
  <a class="result__snippet" href="https://html.duckduckgo.com/html/?uddg=https%3A%2F%2Fexample.com%2Fporch&amp;rut=2">The second snippet.</a>
</div>
</body></html>
`;

const DDG_ANOMALY_PAGE = `<!DOCTYPE html><html><head><title>anomaly generated</title></head><body>anomaly</body></html>`;

/** A fake egress whose `request` returns the given body and records the calls. */
function fakeEgress({ body = "", contentType = "text/html", status = 200, refused = null } = {}) {
	const calls = [];
	const service = {
		calls,
		async request(input) {
			calls.push(input);
			if (refused) {
				throw Object.assign(new Error(refused), { code: "E_EGRESS_REFUSED" });
			}
			return {
				ok: true,
				status,
				headers: { "content-type": contentType },
				body,
				bytes: body.length,
				truncated: false,
				contentType,
			};
		},
		async sanction(input) {
			calls.push({ sanctioned: true, ...input });
			return { host: new URL(input.url).hostname };
		},
	};
	return service;
}

function provider(fixtureBody, { name = "duckduckgo", fail = null } = {}) {
	const calls = [];
	return {
		calls,
		name,
		async search(query, { limit, memberId } = {}) {
			calls.push({ query, limit, memberId });
			if (fail) throw Object.assign(new Error(fail), {});
			if (typeof fixtureBody === "function") return fixtureBody({ query, limit, memberId });
			return { provider: name, results: parseResults(fixtureBody, limit) };
		},
	};
}

test("createWebTools requires every seam of record", () => {
	const okEgress = fakeEgress({});
	const okReader = new ReaderService({ egress: okEgress, toolDepsRoot: null });
	assert.throws(() => createWebTools({}), /managed egress service is required/);
	assert.throws(() => createWebTools({ egress: okEgress }), /reader service is required/);
	assert.throws(() => createWebTools({ egress: okEgress, reader: okReader }), /searchProvider/);
	const tools = createWebTools({ egress: okEgress, reader: okReader, searchProvider: provider("") });
	assert.deepEqual(tools.map((t) => t.name), ["web_search", "web_fetch", "web_read"]);
});

test("ac-1: each tool projects the runtime contract's descriptor of record — the provider swap never touches the schema", () => {
	const seams = { egress: fakeEgress({}), reader: new ReaderService({ egress: fakeEgress({}), toolDepsRoot: null }) };
	const descriptorOf = (tools, name) => toolContractImplementation({ ...(tools.find((t) => t.name === name)) });
	const first = createWebTools({ ...seams, searchProvider: provider(DDG_RESULT_PAGE) });
	const swapped = createWebTools({ ...seams, searchProvider: { name: "brave", search: async () => ({ provider: "brave", results: [] }) } });
	for (const name of ["web_search", "web_fetch", "web_read"]) {
		assert.deepEqual(
			{ p: descriptorOf(first, name).parameters, g: descriptorOf(first, name).gateKey },
			{ p: descriptorOf(swapped, name).parameters, g: descriptorOf(swapped, name).gateKey },
		);
		assert.deepEqual(descriptorOf(first, name).parameters, WEB_TOOL_CONTRACT.tools[name].parameters);
	}
});

test("ac-1: web_search returns bounded results (titles, links, snippets) from the keyless provider", async () => {
	const egressFake = fakeEgress({ body: DDG_RESULT_PAGE });
	const providerOfRecord = createDuckDuckGoSearchProvider({ egress: egressFake });
	const tools = createWebTools({ egress: egressFake, reader: new ReaderService({ egress: egressFake, toolDepsRoot: null }), searchProvider: providerOfRecord });
	const result = await tools[0].run({ query: "porchlight inc madison", limit: 99 }, { memberId: "m1" });
	assert.equal(egressFake.calls.length, 1);
	assert.equal(egressFake.calls[0].tool, "web_search");
	assert.match(egressFake.calls[0].url, /^https:\/\/html\.duckduckgo\.com\/html\/\?q=porchlight%20inc/);
	assert.equal(result.count, 2);
	assert.equal(result.results[0].title, "Porchlight, Inc. | Reducing Homelessness");
	assert.equal(result.results[0].url, "https://www.porchlightinc.org/");
	assert.equal(result.results[0].snippet, "Porchlight provides & manages shelter & housing in Dane County 'with care'.");
	assert.equal(result.results[1].url, "https://example.com/porch");
	assert.equal(result.results[1].snippet, "The second snippet.");
});

test("web_search bounds its query and clamps its limit through the runtime interface of record", async () => {
	const seam = provider("");
	const tools = createWebTools({ egress: fakeEgress({}), reader: new ReaderService({ egress: fakeEgress({}), toolDepsRoot: null }), searchProvider: seam });
	await tools[0].run({ query: "  web test  ", limit: 1000 }, { memberId: "m2" });
	assert.deepEqual(seam.calls, [{ query: "web test", limit: 10, memberId: "m2" }]);
	await assert.rejects(() => tools[0].run({ query: "   " }, { memberId: "m2" }), /query is required/);
});

test("ac-1 (source pin): no key, account, or cost configuration exists on the web search surface", () => {
	const source = readFileSync(join(HERE, "..", "src", "tools", "search-providers", "duckduckgo.js"), "utf8");
	for (const banned of [/api[-_]?key/i, /process\.env/, /Authorization/i, /Cookie/i, /account\s*[:=]|cost\s*[:=]/]) {
		assert.equal(banned.test(source), false, `the keyless pin bans ${banned} in the search provider`);
	}
});

test("anomaly interstitials refuse with plain language, never a fabricated result", async () => {
	const egressFake = fakeEgress({ body: DDG_ANOMALY_PAGE });
	const tools = createWebTools({ egress: egressFake, reader: new ReaderService({ egress: egressFake, toolDepsRoot: null }), searchProvider: createDuckDuckGoSearchProvider({ egress: egressFake }) });
	await assert.rejects(
		() => tools[0].run({ query: "porchlight" }, { memberId: "m1" }),
		/free search provider didn't hand back results/,
	);
});

test("guard refusals ride through the tool unchanged (the tool carries no permission logic)", async () => {
	const egressFake = fakeEgress({ refused: "The agent's web tools reach the internet, not this hub's own machine — localhost is the loopback and refuses, always." });
	const tools = createWebTools({ egress: egressFake, reader: new ReaderService({ egress: egressFake, toolDepsRoot: null }), searchProvider: createDuckDuckGoSearchProvider({ egress: egressFake }) });
	await assert.rejects(
		() => tools[0].run({ query: "loopback" }, { memberId: "m1" }),
		(error) => { assert.equal(error.code, "E_EGRESS_REFUSED"); return true; },
	);
});

test("ac-2: web_fetch rides the managed path with method, headers, and body; the bounded response returns to the turn", async () => {
	const egressFake = fakeEgress({ body: "{\"ok\":true}", contentType: "application/json" });
	const tools = createWebTools({ egress: egressFake, reader: new ReaderService({ egress: egressFake, toolDepsRoot: null }), searchProvider: provider("") });
	const result = await tools[1].run({ url: "https://api.example.com/v1/things", method: "post", headers: { "x-test": "1", Authorization: "Bearer member-credential" }, body: "{\"a\":1}" }, { memberId: "m3" });
	assert.deepEqual(egressFake.calls[0], {
		tool: "web_fetch",
		memberId: "m3",
		url: "https://api.example.com/v1/things",
		method: "POST",
		headers: { "x-test": "1", Authorization: "Bearer member-credential" },
		body: "{\"a\":1}",
	});
	assert.equal(result.status, 200);
	assert.equal(result.body, "{\"ok\":true}");
	assert.equal(result.truncated, false);
	assert.equal(result.bodyNote, null);
});

const noopCollection = {
	async insertOne() {},
	findOne() { return null; },
	updateOne() { return {}; },
	async list() { return { rows: [] }; },
};

test("ac-2 (source pin): no member credential rides a fetch — the egress sanitizes the headers", async () => {
	const service = egress({ audit: audit(noopCollection) });
	const seen = [];
	service.requestImpl = async (url, init) => { seen.push(init.headers); return new Response("hi", { status: 200, headers: { "content-type": "text/plain" } }); };
	await service.request({ tool: "web_fetch", memberId: "m3", url: "https://example.com/", headers: { Authorization: "Bearer member-credential", Cookie: "sid=secret", "x-ok": "1" } });
	assert.deepEqual(seen[0], { "x-ok": "1" });
});

test("ac-2: a large response binds at the ceiling and chunks on demand, never dumps", async () => {
	const big = "x".repeat(3_000);
	const service = egress({ audit: audit(noopCollection), maxBytes: 1500, fetch: async () => new Response(big, { headers: { "content-type": "text/plain" } }) });
	const tools = createWebTools({ egress: { request: (i) => service.request(i) }, reader: new ReaderService({ egress: { sanction: async () => ({ host: "a" }) }, toolDepsRoot: null }), searchProvider: provider("") });
	const result = await tools[1].run({ url: "https://big.example.com/log" }, { memberId: "m5" });
	assert.equal(result.truncated, true);
	assert.equal(result.bytes, 1500);
	assert.match(result.bodyNote, /bounded to its first 1500 bytes/);
	assert.match(result.bodyNote, /Range.*bytes=1500-/);
});

test("ac-2: a binary response carries its metadata only, never a dumped blob", async () => {
	const egressFake = fakeEgress({ body: "\x00\x01\x02", contentType: "application/octet-stream" });
	const tools = createWebTools({ egress: egressFake, reader: new ReaderService({ egress: egressFake, toolDepsRoot: null }), searchProvider: provider("") });
	const result = await tools[1].run({ url: "https://files.example.com/pic.png" }, { memberId: "m6" });
	assert.equal(result.body, null);
	assert.match(result.bodyNote, /binary content/);
});

test("ac-3: the read sanctions through the managed egress path BEFORE the engine loads, and returns bounded readable text", async () => {
	const sanctionCalls = [];
	const reader = new ReaderService({
		egress: { sanction: async (input) => { sanctionCalls.push(input); return { host: "js.example.com" }; } },
		toolDepsRoot: HERE,
		loadToolDeps: () => ({ engine: { state: "ok", path: join(HERE, "fixtures", "fake-chrome-headless-shell") } }),
		launch: async () => ({
			newPage: async () => ({
				goto: async () => {},
				waitForLoadState: async () => {},
				evaluate: async () => ({ title: "The JS page", text: "Rendered ".repeat(40) }),
				close: async () => {},
			}),
			close: async () => {},
		}),
	});
	const result = await reader.read({ memberId: "m7", url: "https://js.example.com/app" });
	assert.deepEqual(sanctionCalls, [{ tool: "web_read", memberId: "m7", url: "https://js.example.com/app" }]);
	assert.equal(result.title, "The JS page");
	assert.equal(result.truncated, false);
	assert.equal(result.text.startsWith("Rendered Rendered "), true);
});

test("ac-3: the render ceilings hold under a slow page — the load ceiling refuses with plain language, never hangs", async () => {
	let waited = null;
	const reader = new ReaderService({
		egress: { sanction: async () => ({ host: "slow.example.com" }) },
		toolDepsRoot: HERE,
		loadToolDeps: () => ({ engine: { state: "ok", path: join(HERE, "fixtures", "fake-chrome-headless-shell") } }),
		launch: async () => ({
			newPage: async () => ({
				goto: async (url, { timeout }) => {
					waited = timeout;
					const e = new Error("navigation timed out");
					e.name = "TimeoutError";
					throw e;
				},
				waitForLoadState: async () => {},
				evaluate: async () => ({ text: "" }),
				close: async () => {},
			}),
			close: async () => {},
		}),
		loadTimeoutMs: 7500,
	});
	await assert.rejects(
		() => reader.read({ memberId: "m8", url: "https://slow.example.com/" }),
		(error) => { assert.match(error.message, /load ceiling/); return true; },
	);
	assert.equal(waited, 7500);
});

test("ac-3: an always-streaming page binds at the render wait and still returns what rendered", async () => {
	const reader = new ReaderService({
		egress: { sanction: async () => ({ host: "stream.example.com" }) },
		toolDepsRoot: HERE,
		loadToolDeps: () => ({ engine: { state: "ok", path: join(HERE, "fixtures", "fake-chrome-headless-shell") } }),
		launch: async () => ({
			newPage: async () => ({
				goto: async () => {},
				waitForLoadState: async () => { throw new Error("networkidle never settles"); },
				evaluate: async () => ({ title: "Streamed", text: "partial render" }),
				close: async () => {},
			}),
			close: async () => {},
		}),
	});
	const result = await reader.read({ memberId: "m9", url: "https://stream.example.com/" });
	assert.equal(result.text, "partial render");
});

test("ac-3: a missing engine refuses with plain language and the setup word of record", async () => {
	const reader = new ReaderService({
		egress: { sanction: async () => ({ host: "a.example.com" }) },
		toolDepsRoot: HERE,
		loadToolDeps: () => ({ engine: { state: "missing", reason: "not provisioned" } }),
	});
	await assert.rejects(() => reader.read({ memberId: "m1", url: "https://a.example.com/" }), /headless browser engine is not provisioned/);
});

test("ac-3 (source pin): the reader is strictly a reader — the load-and-read interface carries no acting capability", () => {
	const source = readFileSync(join(HERE, "..", "src", "services", "reader.service.js"), "utf8");
	for (const banned of [/click\(/, /\.type\(/, /keyboard\./, /fill\(/, /press\(/, /selectOption\(/, /check\(/, /uncheck\(/]) {
		assert.equal(banned.test(source), false, `the reader pin bans ${banned} in the reader service`);
	}
	const webToolsSource = readFileSync(join(HERE, "..", "src", "tools", "web-tools.js"), "utf8");
	for (const banned of [/click\(/, /\.type\(/, /keyboard\./, /fill\(/, /press\(/]) {
		assert.equal(banned.test(webToolsSource), false, `the reader pin bans ${banned} in the web tools`);
	}
});

test("the tool refusal of record rides the registry's gate wrapper, not the tools (ac-5's seam)", () => {
	// The web family registers through toolContractImplementation + its
	// contract gateKeys — asserted on the descriptors, the family's own gate
	// logic is none (the createGatedTool composition names every gate).
	const egressFake = fakeEgress({});
	const tools = createWebTools({ egress: egressFake, reader: new ReaderService({ egress: egressFake, toolDepsRoot: null }), searchProvider: provider("") });
	const gateKeys = tools.map((t) => toolContractImplementation(t).gateKey);
	assert.deepEqual(gateKeys, ["search", "fetch", "reader"]);
});
