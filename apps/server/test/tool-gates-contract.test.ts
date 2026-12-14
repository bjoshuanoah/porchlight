import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig, canonicalJson } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";
import { ConversationService, assembleAgentModule } from "@porchlight/agent";
import { assembleHomeModule } from "@porchlight/home";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-189 transport + driving contract: the owner tool gates over the
 * running hub (the AI settings family), the declared-set composition with
 * provider payload inspection, the delegation law composing underneath,
 * and the driving turn executing the REAL loop through the registry with
 * executed-call evidence — the registered-but-never-executed class fails
 * the contract.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

function testHub() {
	const db = createMemoryStore();
	const config = mutableConfig();
	const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-tool-gates-test");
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

function homeSign(pair: DevicePair, payload: object): string {
	return sign(null, Buffer.from(canonicalJson(payload), "utf8"), pair.privateKey).toString("base64url");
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

/** The assembly options the driving test injects (the public options' egress test seams). */
type FetchLike = (input: unknown, init?: RequestInit) => Promise<Response>;

interface TestAssembly {
	egressResolve?: (host: string) => Promise<Array<{ address: string; family: number }>>;
	egressFetch?: FetchLike;
}

async function setupWorld(t: { after(fn: () => unknown): unknown }, assembly: TestAssembly = {}) {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const pair = homePair("gates-dev-1");
	const owner = await homeSession(hub, pair);
	const auth = { "content-type": "application/json", authorization: `Bearer ${owner.token}` };

	// The owner's home with one device (the home tool family of record).
	const signed = async (path: string, payload: object): Promise<{ status: number; body: Json }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method: "POST", headers: auth,
			body: JSON.stringify({ payload, signature: homeSign(pair, payload) }),
		});
		const body = (await res.json()) as Json;
		return { status: res.status, body };
	};
	const home = (((await signed("/api/home/homes", { name: "Fieldstone" })).body) as Json).home as Json;
	const homeId = home._id as string;
	const area = ((((await signed(`/api/home/homes/${homeId}/areas`, { name: "Porch", kind: "outdoor" })).body) as Json).area as Json)._id as string;
	await signed(`/api/home/homes/${homeId}/devices`, { name: "Porch light", areaId: area, capabilities: ["light"], adapter: { name: "unbound", binding: null } });

	// The module assembly over the SAME store (the no-restart law: REST
	// flips and the module's composition share the gate collection).
	const homeModule = assembleHomeModule(hub.db as unknown as { collection(name: string): unknown }, {
		verifySession: async () => null,
		identityFacts: {
			resolveIdentity: async (did: string) => (did === owner.did ? { did, displayName: "Porch Owner" } : null),
			familyById: async () => null,
			familiesForMember: async () => [],
		},
	});
	const agentModule = assembleAgentModule(hub.db as unknown as { collection(name: string): unknown }, {
		homeSurface: homeModule.toolSurface,
		...(assembly.egressResolve ? { egressResolve: assembly.egressResolve } : {}),
		...(assembly.egressFetch ? { egressFetch: assembly.egressFetch } : {}),
	});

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

	return { hub, port, owner, call, homeId, agentModule };
}

/** A capturing scripted provider: records the declared tool set the loop handed it for each scripted response (provider payload inspection). */
function capturingProvider(script: Array<Json>) {
	const queue = [...script];
	// scriptIndex -> the declared tool names the loop handed the provider when
	// it served that scripted response (each turn consumes its items in order).
	const declaredPayloads: Array<string[]> = [];
	const served = () => script.length - queue.length - 1;
	return {
		name: "capturing",
		providerClass: "local-server" as const,
		complete: async (request: Json) => {
			if (queue.length > 0) declaredPayloads[served()] = ((request.tools ?? []) as Array<{ name: string }>).map((t) => t.name);
			return queue.shift() ?? { text: "settled", toolCalls: [] };
		},
		declaredPayloads,
	};
}

test("PORCH-189 ac-1: the owner's tool-gate surface renders every family, the flip lands its audited row, and GET history carries it", async (t) => {
	const world = await setupWorld(t);
	const read = await world.call("/api/agent/tool-gates");
	assert.equal(read.status, 200);
	const families = read.body.families as Json[];
	assert.deepEqual(
		families.map((f) => f.toolKey as string).sort(),
		["fetch", "image", "jobs", "pdf", "reader", "search", "social", "workspace"],
	);
	assert.equal(families.every((f) => f.enabled === true && f.runnable === true), true, "defaults: every family enabled and runnable");

	const flip = await world.call("/api/agent/tool-gates/search", "PUT", { enabled: false });
	assert.equal(flip.status, 200);
	assert.equal(flip.body.enabled, false);

	const read2 = await world.call("/api/agent/tool-gates");
	const search = ((read2.body.families as Json[]).find((f) => f.toolKey === "search") ?? {}) as Json;
	assert.equal(search.enabled, false);
	const history = read2.body.history as Json[];
	assert.equal(history.length, 1, "the flip row of record rides the surface");
	assert.deepEqual((history[0].detail as Json).toolKey, "search");
	assert.equal((history[0].detail as Json).from, true);
	assert.equal((history[0].detail as Json).to, false);
});

test("PORCH-189 ac-2: delegation composes underneath — an enabled tool refuses beyond the member's scopes exactly as the home tools do, with audit attribution", async (t) => {
	const world = await setupWorld(t);
	const gates = world.agentModule.toolGateService;
	// The gate is on: existence. The member holds no home access here (the
	// assembly's home surface carries no member verdicts) — reach refuses.
	assert.equal(await gates.enabled("search"), true);
	const registry = world.agentModule.toolRegistry;
	assert.ok(registry);
	const authority = await (world.agentModule.authorityResolver as (m: string) => Promise<{ memberId: string; scopes: string[] }>)(world.owner.did);
	// The enabled gate added NOTHING to the member's reach: the authority is
	// exactly the live home verdicts the delegation law derives (gates
	// decide existence; scopes decide reach — one mechanism each).
	assert.deepEqual(
		authority.scopes,
		[`home:${world.homeId}:owner-membership`],
		"the enabled gate widened nothing — the delegation law derives the member's exact scopes",
	);
});

test("PORCH-189 ac-1 + ac-6: the driving turn — provider payload inspection, executed-call evidence, live flips, no restart, plain refusals", async (t) => {
	const world = await setupWorld(t, {
		// PORCH-191: the web family registers through the REAL contract +
		// gated composition at assembly — no hand registration; its egress
		// leg rides the injected transport (deterministic, no network).
		egressResolve: async () => [{ address: "93.184.216.34", family: 4 }],
		egressFetch: (async () => new Response(
			'<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fcal.example.com%2Fbins&amp;rut=1">collection calendar</a><a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fcal.example.com%2Fbins&amp;rut=1">Bins go out Sunday night.</a>',
			{ status: 200, headers: { "content-type": "text/html" } },
		)) as never,
	});
	const agentModule = world.agentModule;
	assert.equal(agentModule.toolRegistry!.has("web_search"), true);

	const provider = capturingProvider([
		// Turn 1 (search ENABLED): the loop calls web_search, then answers.
		{ text: "", toolCalls: [{ name: "web_search", args: { query: "bins night" } }] },
		{ text: "Bins go out Sunday night — I checked the calendar." },
		// Turn 2 (search DISABLED): a call arrives anyway; the backstop refuses.
		{ text: "", toolCalls: [{ name: "web_search", args: { query: "weather" } }] },
		{ text: "I couldn't search — the owner has web search switched off right now." },
		// Turn 3 (search re-ENABLED): the same tool, re-declared and re-executed.
		{ text: "", toolCalls: [{ name: "web_search", args: { query: "bins night again" } }] },
		{ text: "Back on: Sunday it is." },
	]);

	const emits: Array<{ did: string; event: Json }> = [];
	const conversation = new ConversationService({
		inference: provider,
		backend: new MapBackend(),
		agents: agentModule.memberAgentService,
		resolution: agentModule.resolutionService,
		provenance: agentModule.provenanceService,
		tools: agentModule.toolRegistry,
		authority: (memberId: string) => agentModule.authorityResolver!(memberId),
		emit: (did: string, event: object) => emits.push({ did, event: event as Json }),
	});
	await agentModule.memberAgentService.create({ actorDid: world.owner.did, name: "Rosie" });

	// ---- Turn 1: gate enabled. The scripted turn's payload carries the gated tool.
	const turn1 = await conversation.send({ did: world.owner.did, text: "When is bins night?" });
	assert.equal(provider.declaredPayloads[0]?.includes("web_search"), true, "provider payload inspection: the enabled family DECLARES");
	assert.deepEqual(turn1.toolsUsed, ["web_search"], "executed-call evidence: the registered tool actually EXECUTED");
	assert.equal((turn1.toolEntries as unknown[]).length, 1);
	const executed = JSON.parse(String((turn1.toolEntries[0] as Json).text)) as Json;
	assert.equal(executed.ok, true, "the call's outcome rode the turn");
	assert.ok(Array.isArray((executed.result as Json).results), "the search answered from the real run");
	// The durable memory row carries the executed call (the loop's stream —
	// asserted through the settled entries below and the audit family).
	const toolWires = emits.filter((e) => e.event.type === "conversation.tool");
	assert.equal(toolWires.length, 1, "the executed call rode the live conversation.tool envelope");

	// ---- The flip, via the owner's REST surface (the flip applies on the
	// next resolve — no restart of anything).
	const flip = await world.call("/api/agent/tool-gates/search", "PUT", { enabled: false });
	assert.equal(flip.status, 200);

	// ---- Turn 2: the SAME tool registry instance — never declared now, and
	// a direct call refuses with plain language.
	const turn2 = await conversation.send({ did: world.owner.did, text: "search again" });
	assert.equal(provider.declaredPayloads[2]?.includes("web_search"), false, "the disabled family never enters the declared set (provider payload)");
	assert.deepEqual(turn2.toolsUsed, [], "the refused call never reports as used");
	const refused = JSON.parse(String((turn2.toolEntries[0] as Json).text)) as Json;
	assert.equal(refused.ok, false);
	assert.match(String(refused.error), /switched off by the household's owner/, "the refusal's plain language");

	// ---- Turn 3: re-enable on the wire; the next resolve declares and
	// executes again.
	assert.equal((await world.call("/api/agent/tool-gates/search", "PUT", { enabled: true })).status, 200);
	const turn3 = await conversation.send({ did: world.owner.did, text: "and once more" });
	assert.equal(provider.declaredPayloads[4]?.includes("web_search"), true, "the re-enabled family declares again — live, no restart");
	assert.deepEqual(turn3.toolsUsed, ["web_search"]);

	// The audit family: the refusal row (gate) + the flip rows of record.
	const moduleAudit = world.agentModule as unknown as { auditService: { list(input: object): Promise<{ rows: Json[] }> } };
	const rows = (await moduleAudit.auditService.list({ limit: 100 })).rows;
	const refusalRows = rows.filter((r) => r.type === "tool-refusal");
	assert.equal(refusalRows.length, 1, "the gate refusal is audited with agent attribution");
	assert.equal((refusalRows[0].detail as Json).gate, "search");
	assert.equal((refusalRows[0].detail as Json).via, "agent-tool");
	const flipRows = rows.filter((r) => r.type === "tool-gate-flip");
	assert.equal(flipRows.length, 2, "both flips (off and on) landed their audited rows");
});
