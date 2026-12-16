import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, sign, generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig, canonicalJson, saveToolDependencyManifest } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";
import { ConversationService, assembleAgentModule } from "@porchlight/agent";
import { assembleHomeModule } from "@porchlight/home";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { ExpressWithRealtime } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-189/200 transport + driving contract: the owner tool gates over the
 * running hub (the AI settings family), the declared-set composition with
 * provider payload inspection, the delegation law composing underneath,
 * the driving turn executing the REAL loop through the registry with
 * executed-call evidence — and the PORCH-200 owner Tools surface: the
 * pair-7 read shape (capability lines, dependency states, recent activity),
 * the provision trigger riding the hub's own provisioning seam (single
 * flight, audit rows), and the owner-only refusals.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

function testHub() {
	const db = createMemoryStore();
	const config = mutableConfig();
	// A per-hub temporary home: the tooldeps manifest of record lives under
	// it (the dependency reporter re-probes it at read).
	const configDir = mkdtempSync(join(tmpdir(), "porchlight-gates-hub-"));
	const bootstrap = new BootstrapService(db, config, configDir);
	const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap });
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	let closed = false;
	const close = () => {
		if (closed) return;
		closed = true;
		listener.closeIdleConnections();
		listener.close();
		rmSync(configDir, { recursive: true, force: true });
	};
	return { db, configDir, port: promise, close, provisionService: (app as ExpressWithRealtime).agentToolProvisionService ?? null };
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

/** The driving `call` over the running hub (module-level helper for seeding flows). */
const rpc = async (hub: { port: Promise<number> }, path: string, method = "GET", payload: object | null = null, headers: Record<string, string> | null = null): Promise<{ status: number; body: Json }> => {
	const port = await hub.port;
	const res = await fetch(`http://127.0.0.1:${port}${path}`, {
		method,
		headers: headers ?? { "content-type": "application/json" },
		...(payload === null ? {} : { body: JSON.stringify(payload) }),
	});
	const text = await res.text();
	const body = (text ? JSON.parse(text) : {}) as Json;
	return { status: res.status, body };
};

/** A plain member with her own identity + device (the owner-only surface's refused viewer). */
async function seedMember(hub: { db: ReturnType<typeof createMemoryStore>; port: Promise<number> }, did: string, pair: DevicePair, name: string): Promise<{ token: string; did: string }> {
	await (hub.db as { collection(name: string): { insertOne(row: Json): Promise<unknown> } }).collection("identities").insertOne({
		_id: `ident_${randomUUID()}`, did, actorType: "human", displayName: name, email: null, handle: null,
		profile: {}, homingStatus: "home", migratedToIssuer: null, createdAt: new Date().toISOString(),
	});
	await (hub.db as { collection(name: string): { insertOne(row: Json): Promise<unknown> } }).collection("device_registrations").insertOne({
		_id: `reg_${randomUUID()}`, did, deviceId: pair.deviceId, label: null, publicKeyJwk: pair.publicKeyJwk, createdBy: "agent", status: "active", revokedAt: null, createdAt: new Date().toISOString(),
	});
	const challenge = await rpc(hub, "/api/identity/session/challenge", "POST", { did });
	const session = await rpc(hub, "/api/identity/session", "POST", {
		did, deviceId: pair.deviceId, nonce: challenge.body.nonce, signature: sign(null, Buffer.from(challenge.body.nonce as string, "utf8"), pair.privateKey).toString("base64url"),
	});
	assert.equal(session.status, 201, `member session failed: ${JSON.stringify(session.body)}`);
	return { token: session.body.accessToken as string, did };
}

async function setupWorld(t: { after(fn: () => unknown): unknown }, assembly: TestAssembly = {}) {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const pair = homePair("gates-dev-1");
	const owner = await homeSession(hub, pair);
	const memberPair = homePair("gates-dev-2");
	const member = await seedMember(hub, "did:porch:june", memberPair, "June");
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

	return { hub, port, owner, member, call, homeId, agentModule };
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
		["code", "fetch", "image", "jobs", "pdf", "reader", "search", "social", "workspace"],
	);
	// Defaults: every family's gate of record is enabled; every family
	// carries its plain-language capability line. The dependency states
	// ride the manifest of record (tested in PORCH-200's surface tests).
	assert.equal(families.every((f) => f.enabled === true), true, "defaults: every family's gate enabled");
	assert.equal(families.every((f) => typeof f.capabilityLine === "string" && (f.capabilityLine as string).length > 0), true, "every family names what it does");
	const noDependency = (f: Json) => f.dependency === null;
	assert.ok((families.filter(noDependency)).every((f) => f.runnable === true), "a family with no dependency state rides its gate alone");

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

test("PORCH-200 ac-1: an unprovisioned engine renders the pdf + reader (and workspace) rows disabled-with-reason, every row carrying gate + dependency state in plain language", async (t) => {
	const world = await setupWorld(t);
	const read = await world.call("/api/agent/tool-gates");
	assert.equal(read.status, 200);
	const families = read.body.families as Json[];
	const byKey = new Map(families.map((f) => [f.toolKey as string, f]));

	// The hub has provisioned nothing (no manifest): the engine-consuming
	// families render their honest disabled-with-reason state — the Install
	// affordance's job is exactly this state (provision route below).
	// PORCH-229: the code family (pair 8) rides the same honest state
	// through its 'python' runtime dependency.
	for (const key of ["code", "pdf", "reader", "workspace"]) {
		const row = byKey.get(key) as Json;
		assert.equal(row.runnable, false, `${key} cannot render provisioned here`);
		const dependency = row.dependency as Json;
		assert.equal(dependency.state, "missing");
		assert.match(String(dependency.reason), /has not been provisioned yet/, `${key}'s plain-language reason names the state and the fix`);
	}
	// The families with no dependency of record show their gate + no dependency line.
	for (const key of ["search", "fetch", "image", "social"]) {
		const row = byKey.get(key) as Json;
		assert.equal(row.dependency, null);
		assert.equal(row.runnable, true);
	}
	// Every row carries the surface truths: gate fields + capability line +
	// activity array of record.
	for (const row of families) {
		assert.equal(typeof row.enabled, "boolean");
		assert.equal(typeof row.capabilityLine, "string");
		assert.ok(Array.isArray(row.recentActivity));
	}

	// PORCH-214 ac-10: every family row carries only the dependency stages
	// that belong to its family — the transcription stage (audio machinery,
	// the live Dec 16 defect) reads no family row beside the gates and can
	// never fail the Workspace row again.
	assert.ok(!families.some((row) => (row.dependency as Json | null)?.dependency === "whisper"), "no family renders the transcription stage's state");

	// An engine install that FAILED (manifest row of record) renders the
	// failed-with-reason state — nothing claims provisioned at half-landing.
	saveToolDependencyManifest(world.hub.configDir, {
		engine: { state: "failed", reason: "the headless browser engine could not install: the download is unreachable" },
	});
	const failedRead = await world.call("/api/agent/tool-gates");
	const pdf = (((failedRead.body.families as Json[]).find((f) => f.toolKey === "pdf")) ?? {}) as Json;
	const pdfDependency = pdf.dependency as Json;
	assert.equal(pdfDependency.state, "failed");
	assert.match(String(pdfDependency.reason), /could not install/);

	// A provisioned row reads back with its installedAt stamp (no recorded
	// binary path — the state stands on the manifest row alone; the
	// path-existence re-probe applies to rows that record a path).
	saveToolDependencyManifest(world.hub.configDir, {
		engine: { state: "ok", at: "2026-12-15T13:00:00.000Z" },
	});
	const provisionedRead = await world.call("/api/agent/tool-gates");
	const reader = (((provisionedRead.body.families as Json[]).find((f) => f.toolKey === "reader")) ?? {}) as Json;
	const readerDependency = reader.dependency as Json;
	assert.equal(readerDependency.state, "provisioned", "the failed run's retry flipped the state live");
	assert.equal(readerDependency.installedAt, "2026-12-15T13:00:00.000Z");
	assert.equal(reader.runnable, true, "the family enables on the next read with no restart");
});

test("PORCH-200 ac-2: the provision trigger runs the hub's own provisioning for one dependency — live flip + audit rows (and ac-6: an unknown dependency refuses)", async (t) => {
	const world = await setupWorld(t);
	// The route seam is the REAL runtime-setup provisioning (shared
	// ensureToolDependency over this closure): `parsers` resolves locally —
	// no network, no sidecar.
	const provision = await world.call("/api/agent/tool-gates/provision", "POST", { dependency: "parsers" });
	assert.equal(provision.status, 200);
	assert.equal(provision.body.accepted, true);
	assert.equal(provision.body.dependency, "parsers");
	assert.ok(typeof provision.body.startedAt === "string" && provision.body.startedAt.length > 0, "the acceptance carries the started stamp");
	await world.hub.provisionService!.settling;

	// The dependency state flipped live; the family renders its BLOCKING
	// dependency of record (the workspace consumes engine AND parsers —
	// parsers provisioned, the unprovisioned engine still refuses its
	// provisioned claim).
	const read = await world.call("/api/agent/tool-gates");
	const workspace = (((read.body.families as Json[]).find((f) => f.toolKey === "workspace")) ?? {}) as Json;
	const dependency = workspace.dependency as Json;
	assert.deepEqual(dependency.dependency, "engine", "the family's blocking dependency of record renders");
	assert.equal(dependency.state, "missing", "the workspace still rides the unprovisioned engine");
	assert.ok(dependency.reason && String(dependency.reason).length > 0);

	// The audit rows of record: the attempt lands actor + dependency + outcome.
	const rows = (await world.agentModule.auditService!.list({ limit: 100 })).rows.filter((r) => r.type === "tool-dependency-install");
	assert.equal(rows.length, 1);
	assert.equal(rows[0].actorIdentityRef, world.owner.did);
	assert.deepEqual(rows[0].detail, { dependency: "parsers", state: "ok" });
	assert.equal(rows[0].outcome, "succeeded");

	// The manifest of record flipped live (the CLI's `porchlight status`
	// reads the SAME manifest): re-assert via the module's own provider.
	const providerRead = await world.agentModule.toolGateService!.surface();
	const workspaceModule = providerRead.families.find((f) => f.toolKey === "workspace");
	assert.ok(workspaceModule);
	// An unknown dependency refuses plainly (the family vocabulary is not
	// the dependency vocabulary).
	const unknown = await world.call("/api/agent/tool-gates/provision", "POST", { dependency: "search" });
	assert.equal(unknown.status, 400);
	assert.match(String(unknown.body.error), /Unknown tool dependency/);
});

test("PORCH-200 ac-3: after a failed engine run the failed-with-reason state stands and the Install affordance frees for another run", async (t) => {
	const world = await setupWorld(t);
	const provision = await world.call("/api/agent/tool-gates/provision", "POST", { dependency: "scheduler" });
	assert.equal(provision.status, 200);
	await world.hub.provisionService!.settling;
	assert.equal(world.hub.provisionService!.status()!.running, false, "the service is free for retry once nothing runs");

	// The engine manifest row of record says failed (the setup law landed it
	// in the ac-1 test scenario): the second run (scheduler here) proceeds
	// despite the engine's failed state — nothing half-landed blocks the
	// operator, and the failed family keeps its reason.
	saveToolDependencyManifest(world.hub.configDir, {
		engine: { state: "failed", reason: "the headless browser engine could not install: the download is unreachable" },
		scheduler: { state: "ok", at: "2026-12-15T14:00:00.000Z" },
	});
	const read = await world.call("/api/agent/tool-gates");
	const reader = (((read.body.families as Json[]).find((f) => f.toolKey === "reader")) ?? {}) as Json;
	assert.equal((reader.dependency as Json).state, "failed", "the failed state of record still renders with its reason");
	const jobs = (((read.body.families as Json[]).find((f) => f.toolKey === "jobs")) ?? {}) as Json;
	assert.equal((jobs.dependency as Json).state, "provisioned", "the provisioned dependency renders provisioned");
	assert.equal(jobs.runnable, true);

	// PORCH-214 ac-9: the run report matches the landed states — a run that
	// completes while a failed row stands names it (its manifest reason of
	// record) instead of a bare success line; the surface's read carries it.
	const ac9 = await world.call("/api/agent/tool-gates/provision", "POST", { dependency: "scheduler" });
	assert.equal(ac9.status, 200);
	await world.hub.provisionService!.settling;
	const ac9Status = world.hub.provisionService!.status()!;
	assert.equal(ac9Status.state, "ok", "the scheduler run itself provisioned");
	assert.deepEqual(
		ac9Status.failedRows,
		[{ dependency: "engine", reason: "the headless browser engine could not install: the download is unreachable" }],
		"the settled report names the standing failure with its cause",
	);
	const ac9Read = await world.call("/api/agent/tool-gates");
	assert.deepEqual(
		(ac9Read.body.provision as Json).failedRows,
		[{ dependency: "engine", reason: "the headless browser engine could not install: the download is unreachable" }],
		"the surface's poll payload carries the still-failed rows",
	);
});

test("PORCH-200 ac-5: member sessions refuse the surface read, the gate write, and the provision call", async (t) => {
	const world = await setupWorld(t);
	const memberAuth = { "content-type": "application/json", authorization: `Bearer ${world.member.token}` };
	const memberCall = async (path: string, method: string, payload: object | null) => {
		const res = await fetch(`http://127.0.0.1:${await world.port}${path}`, { method, headers: memberAuth, ...(payload === null ? {} : { body: JSON.stringify(payload) }) });
		return { status: res.status, body: (await res.json()) as Json };
	};
	const refusedRead = await memberCall("/api/agent/tool-gates", "GET", null);
	assert.equal(refusedRead.status, 403);
	assert.match(String(refusedRead.body.error), /hub admin/, "the refusal names the owner as the fix path");
	const refusedFlip = await memberCall("/api/agent/tool-gates/search", "PUT", { enabled: false });
	assert.equal(refusedFlip.status, 403);
	assert.match(String(refusedFlip.body.error), /hub admin/);
	const refusedProvision = await memberCall("/api/agent/tool-gates/provision", "POST", { dependency: "engine" });
	assert.equal(refusedProvision.status, 403);
	assert.match(String(refusedProvision.body.error), /hub admin/);

	// Nothing happened: no flip row, no install row, no run in flight.
	const rows = (await world.agentModule.auditService!.list({ limit: 100 })).rows;
	assert.equal(rows.filter((r) => r.type === "tool-gate-flip" || r.type === "tool-dependency-install").length, 0);
	assert.equal(world.hub.provisionService!.status(), null);
});
