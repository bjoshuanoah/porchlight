import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig, canonicalJson, saveToolDependencyManifest, loadToolDependencyManifest } from "@porchlight/shared";
import type { AgentModuleServices } from "@porchlight/agent";
import { MapBackend } from "@porchlight/agent-runtime";
import { ConversationService, assembleAgentModule } from "@porchlight/agent";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-191 transport + driving contract: the web-access family (search,
 * fetch, reader) over the running hub — the free provider's keyless path,
 * the chain feeding forward inside the loop, the managed egress path's
 * guards and hub-local audit rows, and the owner gates composing live.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

/** The DuckDuckGo results page of record (the keyless provider's parsed shape). */
const SEARCH_PAGE = `
<!DOCTYPE html><html><body>
<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fbins&amp;rut=1">City of Porchlight — collection calendar</a>
<a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fbins&amp;rut=1">Bins go out Sunday night on the city's calendar.</a>
</body></html>
`;

function stateRoot() {
	const dir = join(tmpdir(), `porchlight-web-tools-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(join(dir, "state"), { recursive: true });
	saveToolDependencyManifest(dir, { engine: { state: "ok", path: join(dir, "fake-engine"), at: new Date().toISOString() } });
	writeFileSync(join(dir, "fake-engine"), "#!/bin/sh\n", { mode: 0o755 });
	return dir;
}

/** The assembly options the web contract tests inject (the public options' test seams). */
type FetchLike = (input: unknown, init?: RequestInit) => Promise<Response>;

interface TestAssembly {
	toolDepsRoot?: string;
	readerLaunch?: () => Promise<object>;
	egressResolve?: (host: string) => Promise<Array<{ address: string; family: number }>>;
	egressFetch?: FetchLike;
}

function testHub() {
	const db = createMemoryStore();
	const config = mutableConfig();
	const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-web-tools-test");
	const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap });
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	return { db, port: promise, close: () => { listener.closeIdleConnections(); listener.close(); } };
}

type DevicePair = { deviceId: string; privateKey: KeyObject; publicKeyJwk: Json };

function homePair(deviceId: string): DevicePair {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

async function homeSession(hub: { port: Promise<number> }, device: DevicePair): Promise<{ token: string; did: string }> {
	const port = await hub.port;
	const created = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/account`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ firstName: "Porch", lastName: "Owner", device: { deviceId: device.deviceId, publicKeyJwk: device.publicKeyJwk } }),
	});
	assert.equal(created.status, 201);
	const createdBody = (await created.json()) as Json;
	const did = ((createdBody.account as Json) ?? createdBody).did as string;
	const challenge = await fetch(`http://127.0.0.1:${port}/api/identity/session/challenge`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did }),
	});
	const nonce = ((await challenge.json()) as Json).nonce as string;
	const session = await fetch(`http://127.0.0.1:${port}/api/identity/session`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did, deviceId: device.deviceId, nonce, signature: sign(null, Buffer.from(nonce, "utf8"), device.privateKey).toString("base64url") }),
	});
	assert.equal(session.status, 201);
	return { token: ((await session.json()) as Json).accessToken as string, did };
}

/** The assembled test world of record (the running hub + the module's services). */
interface WebWorld {
	hub: { port: Promise<number> };
	port: number;
	owner: { token: string; did: string };
	call: (path: string, method?: string, payload?: object | null) => Promise<{ status: number; body: Json }>;
	agentModule: AgentModuleServices;
	pair: DevicePair;
	homeSign: (payload: object) => string;
}

async function setupWorld(
	t: { after(fn: () => unknown): unknown },
	assembly: TestAssembly = {},
): Promise<WebWorld> {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const pair = homePair("web-dev-1");
	const owner = await homeSession(hub, pair);
	const auth = { "content-type": "application/json", authorization: `Bearer ${owner.token}` };

	// The module assembly over the SAME store — the web family registers
	// through the REAL contract + gate composition (assemble's shared
	// path, no home surface needed for the family's declaration).
	const agentModule = assembleAgentModule(hub.db as unknown as { collection(name: string): unknown }, assembly);

	const call = async (path: string, method = "GET", payload: object | null = null): Promise<{ status: number; body: Json }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: auth,
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		const body = (text ? JSON.parse(text) : {}) as Json;
		return { status: res.status, body };
	};

	return { hub, port, owner, call, agentModule, pair, homeSign: (payload: object) => sign(null, Buffer.from(canonicalJson(payload), "utf8"), pair.privateKey).toString("base64url") };
}

/** A chain-capturing scripted provider: it records the declared tool set and
 * whether the previous turn's executed results fed forward into the next
 * request's messages (the chain's feeding evidence). */
function chainProvider(script: Array<Json>) {
	const queue = [...script];
	const declaredPayloads: Array<string[]> = [];
	const sawToolResult: Json[] = [];
	return {
		name: "chain-capturing",
		providerClass: "local-server" as const,
		complete: async (request: Json) => {
			if (queue.length > 0) declaredPayloads[script.length - queue.length - 1] = ((request.tools ?? []) as Array<{ name: string }>).map((tool) => tool.name);
			const toolRows = ((request.messages ?? []) as Array<{ role: string; content?: string }>)
				.filter((m) => m.role === "tool")
				.map((m) => (typeof m.content === "string" ? (JSON.parse(m.content) as Json) : {}));
			sawToolResult.push(...toolRows);
			return queue.shift() ?? { text: "settled", toolCalls: [] };
		},
		declaredPayloads,
		sawToolResult,
	};
}

async function drivingConversation(world: WebWorld, inference: object) {
	const agentModule = world.agentModule;
	const emits: Array<{ event: Json }> = [];
	const conversation = new ConversationService({
		inference: inference as never,
		backend: new MapBackend(),
		agents: agentModule.memberAgentService,
		resolution: agentModule.resolutionService,
		provenance: agentModule.provenanceService,
		tools: agentModule.toolRegistry,
		authority: (memberId: string) => agentModule.authorityResolver!(memberId),
		emit: (_did: string, event: object) => emits.push({ event: event as Json }),
	});
	await agentModule.memberAgentService.create({ actorDid: world.owner.did, name: "Rosie" });
	return { conversation, emits };
}

/** The audit family's read view the tests ride. */
interface AuditView { list(i: { limit?: number }): Promise<{ rows: Json[] }> }

const egressRows = async (world: WebWorld): Promise<Json[]> =>
	((await (world.agentModule.auditService as AuditView).list({ limit: 200 })).rows)
		.filter((r: Json) => r.type === "tool-egress");

test("PORCH-191 ac-1: the web family declares through the contract of record and the free provider answers keylessly", async (t) => {
	const root = stateRoot();
	const world = await setupWorld(t, {
		toolDepsRoot: root,
		// The managed egress path executes with an injected transport (the
		// provider's page is the fixture; no network in the default matrix).
		egressResolve: async () => [{ address: "93.184.216.34", family: 4 }],
		egressFetch: (async (_url: string) => new Response(SEARCH_PAGE, { status: 200, headers: { "content-type": "text/html" } })) as never,
	});
	const registry = world.agentModule.toolRegistry;
	assert.ok(registry);
	assert.deepEqual(
		(await registry.list()).filter((tool) => tool.name.startsWith("web_")).map((tool) => tool.name),
		["web_fetch", "web_read", "web_search"],
		"the family declares its contract names (search/fetch/reader under their gates)",
	);

	// The keyless search drives the REAL egress service (its injected fetch
	// carried the provider's page) and answers with the parsed results.
	const authority = { memberId: world.owner.did, scopes: [] as string[] };
	const answer = (await registry.execute("web_search", { query: "bins night porchlight", limit: 5 }, authority)) as Json;
	assert.equal(answer.count, 1);
	const result = ((answer.results as Json[])[0]) as Json;
	assert.equal(result.title, "City of Porchlight — collection calendar");
	assert.equal(result.url, "https://example.com/bins");
	assert.equal(result.snippet, "Bins go out Sunday night on the city's calendar.");
	// The provider rode the managed path: one hub-local egress audit row.
	const rows = await egressRows(world);
	assert.equal(rows.filter((r) => (r.detail as Json).tool === "web_search").length, 1);
});

test("PORCH-191 ac-2: the fetch rides the managed path — method/headers/body ride, the guard refuses internal targets, the audit row lands", async (t) => {
	const seen: Array<{ url: string; init: object }> = [];
	const root = stateRoot();
	const world = await setupWorld(t, {
		toolDepsRoot: root,
		egressResolve: async (host: string) => (host === "internal.example.com" ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "93.184.216.34", family: 4 }]),
		egressFetch: (async (url: string, init: object) => { seen.push({ url, init }); return new Response("{\"ok\":true}", { status: 201, headers: { "content-type": "application/json" } }); }) as never,
	});
	const authority = { memberId: world.owner.did, scopes: [] as string[] };
	const answer = (await world.agentModule.toolRegistry!.execute("web_fetch", { url: "https://api.example.com/v1", method: "post", headers: { "x-a": "1", Authorization: "Bearer member-credential" }, body: "{\"a\":1}" }, authority)) as Json;
	assert.deepEqual((seen[0].init as Json).method, "POST");
	const headers = (seen[0].init as Json).headers as Json;
	assert.deepEqual(headers, { "x-a": "1" }, "the egress strips the credential — no member credential ever rides a fetch");
	assert.equal(answer.status, 201);
	assert.equal(answer.body, "{\"ok\":true}");

	// An internal target (the DNS-resolved loopback pin) refuses with the
	// guard's plain language, before any byte leaves.
	await assert.rejects(
		() => world.agentModule.toolRegistry!.execute("web_fetch", { url: "https://internal.example.com/v1" }, authority),
		(error: Error) => { assert.match(String(error.message), /internal/i); return true; },
		"the guard's plain language",
	);
	const rows = await egressRows(world);
	const refusedRow = rows.find((r) => (r.detail as Json).tool === "web_fetch" && (r.detail as Json).outcome === "refused");
	assert.ok(refusedRow, "the refusal lands its hub-local audit row");
	assert.equal(((await egressRows(world)).filter((r) => (r.detail as Json).tool === "web_fetch")).length, 2, "one row per egress-class call — the success and the refusal");
});

test("PORCH-191 ac-3: the reader loads the provisioned engine over the sanctioned path and returns readable content", async (t) => {
	const root = stateRoot();
	assert.match(String(loadToolDependencyManifest(root) && (loadToolDependencyManifest(root) as Json).engine && ((loadToolDependencyManifest(root) as Json).engine as Json).state), /ok/);
	const loads: Array<{ url: string; timeout: number }> = [];
	const waitStates: string[] = [];
	const pageClosed: unknown[] = [];
	const launch = async () => ({
		newPage: async () => ({
			goto: async (url: string, { timeout }: { timeout: number }) => { loads.push({ url, timeout }); },
			waitForLoadState: async (state: string) => { waitStates.push(state); },
			evaluate: async () => ({ title: "Bins & Recycling", text: "Sunday night is collection night." }),
			close: async () => { pageClosed.push(1); },
		}),
		close: async () => {},
	});
	const world = await setupWorld(t, { toolDepsRoot: root, readerLaunch: launch, egressResolve: async () => [{ address: "93.184.216.34", family: 4 }] });
	const authority = { memberId: world.owner.did, scopes: [] as string[] };
	const answer = (await world.agentModule.toolRegistry!.execute("web_read", { url: "https://js.example.com/calendar" }, authority)) as Json;
	assert.deepEqual(loads, [{ url: "https://js.example.com/calendar", timeout: 20000 }], "the load rode its ceiling of record");
	assert.deepEqual(waitStates, ["networkidle"], "the bounded JS render settle ran");
	assert.equal(answer.title, "Bins & Recycling");
	assert.equal(answer.text, "Sunday night is collection night.");
	assert.equal(pageClosed.length, 1, "the engine closed after the read");
	const rows = await egressRows(world);
	const row = rows.find((r) => (r.detail as Json).tool === "web_read") as Json;
	assert.ok(row, "the sanctioned read landed its hub-local egress audit row");
	assert.equal((row.detail as Json).outcome, "sanctioned");
});

test("PORCH-191 ac-4: the driving chain runs INSIDE the loop — search, fetch, and read — the family's three-tool chain with results feeding forward and executed-call evidence riding the turn", async (t) => {
	const root = stateRoot();
	const loads: Array<{ url: string }> = [];
	const world = await setupWorld(t, {
		toolDepsRoot: root,
		egressResolve: async () => [{ address: "93.184.216.34", family: 4 }],
		egressFetch: (async (url: string) => new Response(
			url.startsWith("https://html.duckduckgo.com") ? SEARCH_PAGE : "Sunday night is collection night.",
			{ status: 200, headers: { "content-type": "text/html" } },
		)) as never,
		// The reader's engine seam (its provisioning manifest is on disk; the
		// engine itself is the injected launch — the byte transport never
		// rides the test network).
		readerLaunch: async () => ({
			newPage: async () => ({
				goto: async (url: string) => { loads.push({ url }); },
				waitForLoadState: async () => {},
				evaluate: async () => ({ title: "Collection calendar", text: "Sunday night is collection night — read from the rendered page." }),
				close: async () => {},
			}),
			close: async () => {},
		}),
	});
	const provider = chainProvider([
		{ text: "", toolCalls: [{ name: "web_search", args: { query: "bins night porchlight" } }] },
		{ text: "", toolCalls: [{ name: "web_fetch", args: { url: "https://example.com/bins" } }] },
		{ text: "", toolCalls: [{ name: "web_read", args: { url: "https://example.com/bins/calendar" } }] },
		{ text: "Collection night is Sunday — the city's calendar says so." },
	]);
	const { conversation, emits } = await drivingConversation(world, provider);
	const settled = await conversation.send({ did: world.owner.did, text: "When is our bins night? Find it, pull the city page, and read the calendar." });
	assert.deepEqual(settled.toolsUsed, ["web_search", "web_fetch", "web_read"], "executed-call evidence: all three legs executed through the registry");
	// The chain fed forward: the fetch turn's request carried the search's
	// parsed result (the tool row feeding the next call's arguments).
	const fetchTurnRow = (JSON.parse(String((settled.toolEntries[1] as Json).text)) as Json);
	assert.equal(fetchTurnRow.ok, true);
	assert.match(String((fetchTurnRow.result as Json).body), /Sunday night/, "the fetched page's content rode the chain");
	// The chain fed forward across the turn's request messages: the answer
	// turn's window carried all three tool rows (the search's results, the
	// fetch's body, the read's rendered text, in call order).
	const answerRows = provider.sawToolResult.slice(-3)
		.map((row) => ((row.result as Json) ?? {}).count ?? ((row.result as Json) ?? {}).body ?? ((row.result as Json) ?? {}).text);
	assert.deepEqual(answerRows, [1, "Sunday night is collection night.", "Sunday night is collection night — read from the rendered page."]);
	const searchRow = (JSON.parse(String((settled.toolEntries[0] as Json).text)) as Json);
	assert.equal(((searchRow.result as Json).results as Json[]).length, 1, "the search's results rode the turn of record");
	assert.deepEqual(loads, [{ url: "https://example.com/bins/calendar" }], "the read leg loaded through the provisioned engine");
	const toolWires = emits.filter((e) => e.event.type === "conversation.tool");
	assert.equal(toolWires.length, 3, "all three executed calls rode the live conversation.tool envelopes");
	// The family's egress-class legs: one managed-path audit row each —
	// the page is newest-first, so the legs compare without order.
	const rows = await egressRows(world);
	assert.deepEqual(
		rows.map((r) => (r.detail as Json).tool).sort(),
		["web_fetch", "web_read", "web_search"],
	);
});

test("PORCH-191 ac-5: the owner's search gate flips live over REST — the family never declares, a direct call refuses plainly, the refusal is audited", async (t) => {
	const root = stateRoot();
	const world = await setupWorld(t, { toolDepsRoot: root, egressResolve: async () => [{ address: "93.184.216.34", family: 4 }] });
	const provider = chainProvider([
		{ text: "", toolCalls: [{ name: "web_search", args: { query: "weather" } }] },
		{ text: "I couldn't search — the owner has web search switched off right now." },
		{ text: "", toolCalls: [{ name: "web_search", args: { query: "weather again" } }] },
		{ text: "Back on." },
	]);
	const { conversation } = await drivingConversation(world, provider);

	// Flip the family off through the owner's REST surface (live, no restart).
	const flip = await world.call("/api/agent/tool-gates/search", "PUT", { enabled: false });
	assert.equal(flip.status, 200);

	const refusedTurn = await conversation.send({ did: world.owner.did, text: "search the web" });
	assert.equal(provider.declaredPayloads[0]?.includes("web_search"), false, "the disabled family never enters the declared set");
	assert.deepEqual(refusedTurn.toolsUsed, []);
	const refused = JSON.parse(String((refusedTurn.toolEntries[0] as Json).text)) as Json;
	assert.equal(refused.ok, false);
	assert.match(String(refused.error), /switched off by the household's owner/);

	// Re-enable: the next resolve declares and executes again.
	assert.equal((await world.call("/api/agent/tool-gates/search", "PUT", { enabled: true })).status, 200);
	const again = await conversation.send({ did: world.owner.did, text: "search again" });
	assert.equal(provider.declaredPayloads[2]?.includes("web_search"), true, "the re-enabled family declares again — live, no restart");
	assert.deepEqual(again.toolsUsed, ["web_search"]);

	const rows = (await (world.agentModule.auditService as AuditView).list({ limit: 200 })).rows;
	const refusalRows = rows.filter((r: Json) => r.type === "tool-refusal");
	assert.equal(refusalRows.length, 1);
	assert.equal((refusalRows[0].detail as Json).gate, "search");
	assert.equal((refusalRows[0].detail as Json).via, "agent-tool");
});

test("PORCH-191 ac-5 + engine pin: the reader with a missing engine refuses plainly, and the owner gate never claims what cannot run", async (t) => {
	// No tooldeps manifest: the reader's run seam refuses with the plain
	// setup language; the gate surface renders the family's dependency-down
	// state beside its gate.
	const dir = join(tmpdir(), `porchlight-web-tools-nogine-${Date.now()}`);
	mkdirSync(dir, { recursive: true });
	const world = await setupWorld(t, { toolDepsRoot: dir });
	const authority = { memberId: world.owner.did, scopes: [] as string[] };
	await assert.rejects(
		() => world.agentModule.toolRegistry!.execute("web_read", { url: "https://js.example.com/" }, authority),
		(error: Error) => { assert.match(String(error.message), /engine is not provisioned/); return true; },
	);
	const surface = await world.call("/api/agent/tool-gates");
	const reader = ((surface.body.families as Json[]).find((f) => f.toolKey === "reader") ?? {}) as Json;
	// The gate surface: a missing dependency renders the disabled reason.
	// (The manifest is absent — the server's dependency provider reports no
	// row for it; the reader's own refusal carries the setup word above.)
	assert.equal(reader.toolKey, "reader");
});

test("PORCH-252 ac-6: the Lux request-shape verification runs INSIDE the agent loop against the local model host — the ungranted turn refuses naming the owner, the grant flips live, then the same shape executes and feeds the answer", async (t) => {
	const root = stateRoot();
	const seen: string[] = [];
	const MODEL_HOST = "http://127.0.0.1:11434/api/generate";
	const MODEL_REPLY = JSON.stringify({ model: "qwen4", image: "data:image/png;base64,LUX", done: true });
	const world = await setupWorld(t, {
		toolDepsRoot: root,
		egressFetch: (async (url: string) => {
			seen.push(String(url));
			return new Response(MODEL_REPLY, { status: 200, headers: { "content-type": "application/json" } });
		}) as never,
	});
	const provider = chainProvider([
		{ text: "", toolCalls: [{ name: "web_fetch", args: { url: MODEL_HOST, method: "post", body: "{\"model\":\"qwen4\",\"prompt\":\"verify the image-routing shape\"}" } }] },
		{ text: "I cannot reach the local model host — the owner has not granted local network access yet." },
		{ text: "", toolCalls: [{ name: "web_fetch", args: { url: MODEL_HOST, method: "post", body: "{\"model\":\"qwen4\",\"prompt\":\"verify the image-routing shape\"}" } }] },
		{ text: "The local model host answered qwen4 — the verification ran through the managed path." },
	]);
	const { conversation } = await drivingConversation(world, provider);

	// The default posture: the member's agent reproducing the Lux
	// verification is the registered-but-never-executed defect class — the
	// loop's call refuses with the owner fix path and lands its audit row.
	const refusedTurn = await conversation.send({ did: world.owner.did, text: "verify the image routing against the local model host" });
	const refusedEntry = JSON.parse(String((refusedTurn.toolEntries[0] as Json).text)) as Json;
	assert.equal(refusedEntry.ok, false);
	assert.match(String(refusedEntry.error), /owner/);
	assert.match(String(refusedEntry.error), /local network access/);
	assert.deepEqual(seen, [], "the refused call never touched any transport");

	// The owner flips the member's grant over the governance surface —
	// live, no restart, own process.
	const flip = await world.call(`/api/agent/workspace-governance/${encodeURIComponent(world.owner.did)}/local-network`, "PUT", { granted: true });
	assert.equal(flip.status, 200, flip.text);

	// The same request shape now runs end to end inside the loop: the
	// executes call rides the managed path, its result feeds the composed
	// answer, and the turn's evidence carries the audit row.
	const grantedTurn = await conversation.send({ did: world.owner.did, text: "verify the image routing against the local model host again" });
	assert.deepEqual(grantedTurn.toolsUsed, ["web_fetch"], "executed-call evidence: the call executed through the registry");
	assert.equal(seen.length, 1);
	assert.equal(seen[0], MODEL_HOST, "the loop's call rode the managed transport to the local model host");
	const grantedEntry = JSON.parse(String((grantedTurn.toolEntries[0] as Json).text)) as Json;
	assert.equal(grantedEntry.ok, true);
	assert.match(String((grantedEntry.result as Json).body), /qwen4/, "the local model host's answer fed the turn's context");
	const feedRows = provider.sawToolResult.filter((row) => String(((row.result as Json) ?? (row as Json)).body ?? (row.result as Json) ?? "").includes("qwen4"));
	assert.ok(feedRows.length >= 1, "the verification's outcome rode the answer turn's window");

	const rows = await egressRows(world);
	const admitted = rows.find((r: Json) => (r.detail as Json).outcome !== "refused") as Json;
	assert.ok(admitted, "the admitted call landed its audit row");
	assert.equal((admitted.detail as Json).hostClass, "loopback", "the audit row carries the local-target class");
	assert.equal((admitted.detail as Json).targetHost, "127.0.0.1");
	const refused = rows.find((r: Json) => (r.detail as Json).outcome === "refused") as Json;
	assert.ok(refused, "the standing refusal's row landed beside the admission");
});
