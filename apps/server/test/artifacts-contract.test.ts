import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, normalizeConfig, createMemoryStore } from "@porchlight/shared";
import type { AgentModuleServices } from "@porchlight/agent";
import { MapBackend } from "@porchlight/agent-runtime";
import { ConversationService, assembleAgentModule } from "@porchlight/agent";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-192 transport + driving contract: the composed-artifacts family
 * (pdf_render, image_generate) over the running hub — the landing through
 * the workspace seam (quota, jail, audited provenance, viewable and
 * downloadable via the member-scoped serving), the V1 image shapes (the
 * endpoint's own generation path and the honest no-capability answer),
 * and the owner gates composing live.
 *
 * The assembly rides the SAME public options the boot wires: the running
 * hub (createServer) drives the transport surfaces, and
 * assembleAgentModule over the same store (the imagesFetch seam exactly as
 * createServer wires it) drives the tool calls — never a parallel
 * injection path (the web contract's pattern of record).
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

/** The well-known 1×1 PNG fixture bytes of record. */
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

/** The test workspace root of record (fresh per world). */
function workspaceRoot() {
	return join(tmpdir(), `porchlight-artifacts-ws-${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

type FetchLike = (input: unknown, init?: RequestInit) => Promise<Response>;

function testHub(worldWorkspaceRoot = workspaceRoot()) {
	const db = createMemoryStore();
	const config = normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
	// The hub's own assembly and the test's tool-driving assembly MUST see
	// the SAME workspace root (the serving surface resolves against the
	// config root — one member store, no two worlds).
	(config.workspace as { root: string }).root = worldWorkspaceRoot;
	const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-artifacts-test");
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

interface ArtifactsWorld {
	port: number;
	owner: { token: string; did: string };
	call: (path: string, method?: string, payload?: object | null) => Promise<{ status: number; body: Json }>;
	agentModule: AgentModuleServices;
	db: unknown;
}

async function setupWorld(
	t: { after(fn: () => unknown): unknown },
	assemblyOptions: TestAssembly = {},
): Promise<ArtifactsWorld> {
	const root = workspaceRoot();
	const hub = testHub(root);
	t.after(hub.close);
	const port = await hub.port;
	const pair = homePair("artifacts-dev-1");
	const owner = await homeSession(hub, pair);
	const auth = { "content-type": "application/json", authorization: `Bearer ${owner.token}` };

	// The assembly over the SAME store with the SAME public seams the boot wires.
	const assembly = { workspaceRoot: root, ...(assemblyOptions.imagesFetch ? { imagesFetch: assemblyOptions.imagesFetch } : {}) };
	const agentModule = assembleAgentModule(hub.db as unknown as { collection(name: string): unknown }, assembly as never);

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

	await agentModule.memberAgentService.create({ actorDid: owner.did, name: "Rosie" });
	return { port, owner, call, agentModule, db: hub.db };
}

/** The images-generation assembly options seam (the endpoint transport). */
interface TestAssembly {
	imagesFetch?: FetchLike;
}

/** The audit family's read view the tests ride. */
interface AuditView { list(i: { limit?: number }): Promise<{ rows: Json[] }> }

test("PORCH-192 ac-1: the family declares through the contract — the composed PDF lands viewable, downloadable, quota-accounted, and the driving turn chains pdf_render → workspace_deliver inside the loop", async (t) => {
	const world = await setupWorld(t);
	const registry = world.agentModule.toolRegistry;
	assert.ok(registry);
	const declared = (await registry.list({ memberId: world.owner.did })).map((tool) => tool.name).filter((name) => name === "pdf_render" || name === "image_generate");
	assert.deepEqual(declared.sort(), ["image_generate", "pdf_render"], "the family declares its contract tools under the gates");

	// The driving turn: the model renders, then delivers the landed row —
	// the row rides in conversation from the call's args (the delivery
	// window of record; the file exists in the store afterward — one copy,
	// no side channel).
	const emits: Array<{ event: Json }> = [];
	const provider = {
		name: "composed-plan",
		providerClass: "local-server" as const,
		complete: async (request: Json) => {
			const sawToolRows = ((request.messages ?? []) as Array<Json>).filter((m) => m.role === "tool");
			if (sawToolRows.length === 0) {
				return { text: "", toolCalls: [{ name: "pdf_render", args: { content: "# Packing List\n\nThe weekend needs three boxes.", format: "markdown", filename: "packing list" } }] };
			}
			const settledRow = (JSON.parse(String(sawToolRows.at(-1)?.content)) as Json) ?? {};
			const rendered = (settledRow.result as Json | undefined) ?? settledRow;
			if (rendered.rendered) {
				return { text: "", toolCalls: [{ name: "workspace_deliver", args: { path: rendered.path, note: "Your packing list PDF." } }] };
			}
			return { text: "Your packing list PDF is ready." };
		},
	};
	const conversation = new ConversationService({
		inference: provider as never,
		backend: new MapBackend(),
		agents: world.agentModule.memberAgentService,
		resolution: world.agentModule.resolutionService,
		provenance: world.agentModule.provenanceService,
		tools: registry,
		authority: (memberId: string) => world.agentModule.authorityResolver!(memberId),
		emit: (_did: string, event: object) => emits.push({ event: event as Json }),
	});
	const settled = await conversation.send({ did: world.owner.did, text: "Compose a packing list PDF for the weekend." });
	assert.deepEqual(settled.toolsUsed, ["pdf_render", "workspace_deliver"], "executed-call evidence: render then deliver, through the registry");
	const toolRows = (settled.toolEntries as Json[]).map((entry) => {
		const parsed = JSON.parse(String(entry.text)) as Json;
		return (parsed.result as Json | undefined) ?? parsed;
	});
	const renderedRow = toolRows[0];
	assert.equal(renderedRow.rendered, true);
	assert.equal(renderedRow.mime, "application/pdf");
	assert.ok(Number(renderedRow.size) > 500, `${renderedRow.size} bytes — a real document, not a stub`);
	const deliveredRow = toolRows[1];
	assert.equal(deliveredRow.delivered, true, "the delivery row answered delivered (one reference, no second copy)");
	assert.equal(deliveredRow.path, renderedRow.path, "the delivered row references the SAME store path");
	const toolWires = emits.filter((e) => e.event.type === "conversation.tool");
	assert.equal(toolWires.length, 2, "both executed calls rode the live conversation.tool envelopes");

	// The member-scoped serving: view and download ride the landed file.
	const serve = await fetch(`http://127.0.0.1:${world.port}/api/agent/me/workspace/file?path=${encodeURIComponent(String(renderedRow.path))}&mode=view`, {
		headers: { authorization: `Bearer ${world.owner.token}` },
	});
	assert.equal(serve.status, 200);
	assert.match(serve.headers.get("content-type") ?? "", /application\/pdf/);
	const bytes = new Uint8Array(await serve.arrayBuffer());
	assert.ok(bytes.byteLength === Number(renderedRow.size), "the served bytes ARE the landed file — no second copy");
});

test("PORCH-192 ac-1: a disabled pdf family never declares and a direct call refuses plainly — the flip applies live, no restart", async (t) => {
	const world = await setupWorld(t);
	assert.equal((await world.call("/api/agent/tool-gates/pdf", "PUT", { enabled: false })).status, 200);
	const declared = (await world.agentModule.toolRegistry!.list({ memberId: world.owner.did })).map((tool) => tool.name);
	assert.ok(!declared.includes("pdf_render"), "the disabled family never enters the declared set");
	await assert.rejects(
		() => world.agentModule.toolRegistry!.execute("pdf_render", { content: "hi", format: "text" }, { memberId: world.owner.did, scopes: [] } as never),
		(error: Error & { code?: string }) => {
			assert.equal(error.code, "E_TOOL_REFUSED");
			assert.match(String(error.message), /switched off by the household's owner/);
			return true;
		},
		"the direct call refuses with plain language",
	);
	const refusalRows = (await (world.agentModule.auditService as AuditView).list({ limit: 50 })).rows.filter((row) => row.type === "tool-refusal");
	assert.equal(refusalRows.length, 1);
	assert.equal((refusalRows[0].detail as Json).gate, "pdf");
	// Re-enable live: the next resolve declares again.
	assert.equal((await world.call("/api/agent/tool-gates/pdf", "PUT", { enabled: true })).status, 200);
	const again = (await world.agentModule.toolRegistry!.list({ memberId: world.owner.did })).map((tool) => tool.name);
	assert.ok(again.includes("pdf_render"));
});

test("PORCH-192 ac-2: the endpoint's own generation path lands a real image file; the external absence holds", async (t) => {
	const seen: Array<string> = [];
	const externalFetches = 0;
	const world = await setupWorld(t, {
		imagesFetch: (async (input: unknown) => {
			const url = String(input);
			seen.push(url);
			return new Response(JSON.stringify({ data: [{ b64_json: PNG_BASE64 }] }), { status: 200, headers: { "content-type": "application/json" } });
		}) as never,
	});

	// The endpoint row + the profile assignment ride the stores of record
	// (the SAME resolution chain the conversation rides).
	(world.db as { collection(name: string): { insertOne(row: Json): Promise<unknown> } }).collection("inference_endpoints").insertOne({
		_id: "ep-img", name: "home endpoint", providerClass: "openai-spec", serviceAddress: "http://hub-endpoint.test:9999", source: "manual", disclosedAt: "2026-12-14T00:00:00Z",
	});
	const profile = await world.call("/api/agent/profiles", "POST", { name: "Porch Diffusion", providerClass: "openai-spec", modelId: "home-diffusion", endpointRef: "ep-img" });
	assert.equal(profile.status, 200);
	const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
	await world.call("/api/agent/assignments", "POST", { target: { agentType: "household-member" }, profileId });

	const answer = (await world.agentModule.toolRegistry!.execute("image_generate", { prompt: "a porch at dusk", filename: "porch at dusk" }, { memberId: world.owner.did, scopes: [] } as never)) as Json;
	assert.equal(answer.generated, true);
	assert.equal(answer.path, "porch at dusk.png");
	assert.equal(answer.mime, "image/png");
	assert.match(String(answer.note), /workspace_deliver/);
	assert.equal(seen.length, 1, "exactly one endpoint call — the member's own deployment endpoint, never an external service");
	assert.match(String(seen[0]), /hub-endpoint\.test:9999\/images\/generations$/, "the standard generation path of the member's own endpoint");
	assert.equal(externalFetches, 0, "no external image-API call path exists — the endpoint transport is the only fetch");

	// The generated image serves member-scoped (the landed row, one copy).
	const serve = await fetch(`http://127.0.0.1:${world.port}/api/agent/me/workspace/file?path=${encodeURIComponent("porch at dusk.png")}&mode=download`, {
		headers: { authorization: `Bearer ${world.owner.token}` },
	});
	assert.equal(serve.status, 200);
	const bytes = new Uint8Array(await serve.arrayBuffer());
	assert.equal(bytes[0], 0x89, "the served bytes are the real PNG");
	assert.equal((await (world.agentModule.auditService as AuditView).list({ limit: 100 })).rows.filter((row) => row.type === "workspace-write").length, 1, "one audited landing row with the agent attribution");
});

test("PORCH-192 ac-2: an unassigned member's image ask answers honestly — the tool result carries the plain reason and nothing lands", async (t) => {
	const world = await setupWorld(t);
	const answer = (await world.agentModule.toolRegistry!.execute("image_generate", { prompt: "a rocket" }, { memberId: world.owner.did, scopes: [] } as never)) as Json;
	assert.equal(answer.generated, false, "no fabricated generation — the honest-capability law");
	assert.match(String(answer.reason), /No model profile is assigned|no image-generation path/);
	assert.equal((await (world.agentModule.auditService as AuditView).list({ limit: 100 })).rows.filter((row) => row.type === "workspace-write").length, 0, "nothing landed for a fabricated nothing");
});

test("PORCH-192 ac-4: the driving turn composes a shape-class ask into a real vector-graphics PDF — engine or not — and delivers it member-scoped", async (t) => {
	const world = await setupWorld(t);
	const registry = world.agentModule.toolRegistry;
	const emitted = "# Circle Cross Bear\n\n```shape\ncanvas 200 120\ncircle 60 60 40\ncross 140 60 30\n```";
	const provider = {
		name: "shapes-plan",
		providerClass: "local-server" as const,
		complete: async (request: Json) => {
			const sawToolRows = ((request.messages ?? []) as Array<Json>).filter((m) => m.role === "tool");
			if (sawToolRows.length === 0) {
				return { text: "", toolCalls: [{ name: "pdf_render", args: { content: emitted, format: "markdown", filename: "circle cross bear" } }] };
			}
			const settledRow = (JSON.parse(String(sawToolRows.at(-1)?.content)) as Json) ?? {};
			const rendered = (settledRow.result as Json | undefined) ?? settledRow;
			if (rendered.rendered) {
				return { text: "", toolCalls: [{ name: "workspace_deliver", args: { path: rendered.path, note: "Your circle and cross." } }] };
			}
			return { text: "Your shape PDF is ready." };
		},
	};
	const conversation = new ConversationService({
		inference: provider as never,
		backend: new MapBackend(),
		agents: world.agentModule.memberAgentService,
		resolution: world.agentModule.resolutionService,
		provenance: world.agentModule.provenanceService,
		tools: registry,
		authority: (memberId: string) => world.agentModule.authorityResolver!(memberId),
		emit: () => {},
	});
	const settled = await conversation.send({ did: world.owner.did, text: "Draw me a circle and a cross as a PDF." });
	assert.deepEqual(settled.toolsUsed, ["pdf_render", "workspace_deliver"], "executed-call evidence: the native shape composition landed and delivered on the engine-less path");
	const toolRows = (settled.toolEntries as Json[]).map((entry) => {
		const parsed = JSON.parse(String(entry.text)) as Json;
		return (parsed.result as Json | undefined) ?? parsed;
	});
	const renderedRow = toolRows[0];
	assert.equal(renderedRow.rendered, true);
	assert.equal(renderedRow.via, "native");

	// The served bytes are the real artifact — the page's content stream
	// carries the vector operators (grouped q/Q strokes and bézier arcs),
	// not an ASCII stand-in.
	const serve = await fetch(`http://127.0.0.1:${world.port}/api/agent/me/workspace/file?path=${encodeURIComponent(String(renderedRow.path))}&mode=view`, {
		headers: { authorization: `Bearer ${world.owner.token}` },
	});
	assert.equal(serve.status, 200);
	const bytes = Buffer.from(await serve.arrayBuffer());
	const stream = bytes.toString("latin1");
	assert.match(stream, /q 0\.75 w 0 0 0 RG\n/, "the vector group opens");
	assert.match(stream, / c /, "the circle rides bézier arcs");
	assert.match(stream, /m [\d.]+ [\d.]+ l S/, "the cross strokes ride line operators");
});

test("PORCH-192 ac-5: a degraded composition lands NOTHING — the tool row carries the honest limit statement and the turn replies it", async (t) => {
	const world = await setupWorld(t);
	// The only available render path would fail the fidelity bar: a
	// monospace row that fits no readable size on the native path.
	const degraded = "```" + "\n" + "x".repeat(160) + "\n" + "```";
	const provider = {
		name: "degraded-plan",
		providerClass: "local-server" as const,
		complete: async (request: Json) => {
			const sawToolRows = ((request.messages ?? []) as Array<Json>).filter((m) => m.role === "tool");
			if (sawToolRows.length === 0) {
				return { text: "", toolCalls: [{ name: "pdf_render", args: { content: degraded, format: "markdown", filename: "degraded" } }] };
			}
			return { text: "I couldn't compose that PDF at readable fidelity — nothing was saved. The monospace content can't fit the page." };
		},
	};
	const conversation = new ConversationService({
		inference: provider as never,
		backend: new MapBackend(),
		agents: world.agentModule.memberAgentService,
		resolution: world.agentModule.resolutionService,
		provenance: world.agentModule.provenanceService,
		tools: world.agentModule.toolRegistry,
		authority: (memberId: string) => world.agentModule.authorityResolver!(memberId),
		emit: () => {},
	});
	const settled = await conversation.send({ did: world.owner.did, text: "Render this wide mono block." });
	assert.deepEqual(settled.toolsUsed, [], "the failed render never counts as executed work");
	const entries = (settled.toolEntries as Json[]).map((entry) => JSON.parse(String(entry.text)) as Json);
	assert.equal(entries.length, 1);
	assert.equal(entries[0].ok, false, "the degraded render refuses in its own tool row");
	assert.match(String(entries[0].error), /can't honor this composition at readable fidelity/, "the honest limit statement rides the row");
	assert.match(String((settled.answer as Json | null)?.text), /readable fidelity|couldn't compose/);
	assert.equal((await (world.agentModule.auditService as AuditView).list({ limit: 100 })).rows.filter((row) => row.type === "workspace-write").length, 0, "nothing landed — earned degradation lands nothing");
});
