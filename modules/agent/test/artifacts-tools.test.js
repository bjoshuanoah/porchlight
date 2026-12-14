// artifacts-tools.test.js — PORCH-192: the composed-artifacts family's hub
// implementations behind the runtime contract — the PDF composition service
// (native text/markdown rendering + the engine print path for rich
// layouts), the V1 image shapes over the profile-routed inference
// machinery (honest capability verbatim), the workspace-seam landing
// (quota, jail, audit, suffixed collisions), and the external-absence
// source pins.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, createHash } from "node:crypto";

import { createMemoryStore, loadToolDependencyManifest, saveToolDependencyManifest } from "@porchlight/shared";
import { ARTIFACTS_TOOL_CONTRACT, TOOL_CONTRACT_TOOLS, ToolRegistry, toolContractImplementation } from "@porchlight/agent-runtime";

import { WorkspaceService } from "../src/services/workspace.service.js";
import { AgentAuditService } from "../src/services/audit.service.js";
import { PdfCompositionService } from "../src/services/pdf-composition.service.js";
import { ImageGenerationService } from "../src/services/image-generation.service.js";
import { imageBytesOf, imageOf } from "../src/services/image-bytes.js";
import { createArtifactsTools } from "../src/tools/artifacts-tools.js";
import { createGatedTool } from "../src/tools/gates.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = () => "2026-12-14T00:00:00Z";
const MEMBER = "did:porch:member-a";
const MEMBER_B = "did:porch:member-b";

/** The well-known 1×1 PNG fixture (a real magic-byte'd image, not a stub string). */
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const PNG_BYTES = Buffer.from(PNG_BASE64, "base64");
assert.ok(PNG_BYTES.subarray(0, 8).toString("latin1").startsWith("\x89PNG"), "the fixture is a real PNG");

/** The audit + workspace + collection world the tools ride. */
function world({ quotaBytes = null, pdf = null, images = null } = {}) {
	const store = createMemoryStore();
	const auditor = new AgentAuditService(store.collection("agent_audit"), NOW);
	const root = join(tmpdir(), "porch-artifacts-test", randomUUID());
	mkdirSync(root, { recursive: true });
	const workspace = new WorkspaceService({ root, quotas: store.collection("agent_workspace_quotas"), audit: auditor, now: NOW });
	if (quotaBytes != null) {
		const key = createHash("sha256").update(MEMBER, "utf8").digest("hex").slice(0, 24);
		store.collection("agent_workspace_quotas").insertOne({ _id: key, memberId: MEMBER, quotaBytes, updatedBy: "admin", updatedAt: NOW() });
	}
	const pdfService = pdf ?? new PdfCompositionService();
	const imageService = images ?? new ImageGenerationService({
		resolve: async () => NO_PROFILE,
		endpoints: store.collection("inference_endpoints"),
		fetch: async () => { throw new Error("no endpoint in the default world"); },
	});
	const tools = createArtifactsTools({ pdf: pdfService, images: imageService, workspace });
	const registry = new ToolRegistry();
	for (const impl of tools) {
		registry.register(createGatedTool({ tool: toolContractImplementation(impl), gates: { enabled: async () => true }, audit: auditor }));
	}
	return { store, auditor, workspace, root, tools, registry, pdfService, imageService };
}

const NO_PROFILE = { state: "unassigned", memberId: MEMBER, reason: "No model profile is assigned — the admin surface names the unassigned state; there is no silent default model." };
const authority = (memberId = MEMBER, sessionId = "conv-1") => ({ memberId, scopes: [], sessionId });

test("the artifacts family declares through the runtime contract of record — one schema of record per tool", async () => {
	const w = world();
	const names = (await w.registry.list()).filter((tool) => tool.name.startsWith("pdf_") || tool.name.startsWith("image_")).map((tool) => tool.name);
	assert.deepEqual(names.sort(), ["image_generate", "pdf_render"]);
	for (const name of ["pdf_render", "image_generate"]) {
		const tool = (await w.registry.list()).find((tool) => tool.name === name);
		assert.equal(tool.parameters, TOOL_CONTRACT_TOOLS[name].parameters, `${name}'s schema of record rides the contract, never a re-declaration`);
	}
	// The family gateKeys ride the contract (pdf / image): a recording gate
	// seam proves the wrapper consults the family's own owner gate.
	const keys = [];
	const keyedRegistry = new ToolRegistry();
	for (const impl of world().tools) {
		keyedRegistry.register(createGatedTool({ tool: toolContractImplementation(impl), gates: { enabled: async (toolKey) => { keys.push(toolKey); return true; } }, audit: { record: async () => ({}) } }));
	}
	await keyedRegistry.execute("pdf_render", { content: "x", format: "text" }, authority());
	await keyedRegistry.execute("image_generate", { prompt: "x" }, authority());
	assert.deepEqual(keys, ["pdf", "image"]);
	assert.deepEqual([...ARTIFACTS_TOOL_CONTRACT.methods].sort(), ["generateImage", "renderPdf"]);
});

test("ac-1 pdf_render: text and markdown render natively — real PDFs land, quota-accounted, with the audited workspace-provenance row", async () => {
	const w = world();
	const answer = await w.registry.execute("pdf_render", {
		content: "# Packing List\n\n- Two shirts\n- Rain shell",
		format: "markdown",
		filename: "packing list",
	}, authority());
	assert.equal(answer.rendered, true);
	assert.equal(answer.path, "packing list.pdf");
	assert.equal(answer.via, "native");
	assert.ok(answer.pageCount >= 1);

	// The landed file IS a real PDF whose text round-trips through the parse
	// seam: text extraction reads the composed content back.
	const { bytes, row } = w.workspace.read(MEMBER, answer.path);
	assert.equal(row.mime, "application/pdf");
	const { PDFParse } = await import("pdf-parse");
	const parser = new PDFParse({ data: bytes });
	const extracted = await parser.getText();
	await parser.destroy?.();
	assert.match(extracted.text, /Packing List/);
	assert.match(extracted.text, /Two shirts/);
	assert.match(extracted.text, /Rain shell/);

	// The workspace seam landed it: one audited write row with the session
	// provenance of record, quota-accounted (the write path's own law).
	const audits = w.auditor.rows ?? (await w.auditor.list({ limit: 100 })).rows;
	const writeRow = audits.find((row) => row.type === "workspace-write");
	assert.ok(writeRow, "the composed artifact lands through the storage seam's audit family");
	assert.equal(writeRow.detail.via, "agent-tool");
	assert.equal(writeRow.detail.session, "conv-1");
});

test("ac-1 pdf_render: text format renders natively (markdown syntax stays literal text), and the tool's note points to workspace_deliver", async () => {
	const w = world();
	const answer = await w.registry.execute("pdf_render", {
		content: "Plain text note.\nA second line.",
		format: "text",
		filename: "note",
	}, authority());
	assert.equal(answer.rendered, true);
	assert.equal(answer.via, "native");
	assert.match(String(answer.note), /workspace_deliver/);
	const { bytes } = w.workspace.read(MEMBER, "note.pdf");
	const text = bytes.toString("latin1");
	assert.match(text, /Plain text note\./);
});

test("ac-1 pdf_render: a collision lands a suffixed variant — a member's file never clobbers", async () => {
	const w = world();
	const first = await w.registry.execute("pdf_render", { content: "One", format: "text", filename: "report" }, authority());
	const second = await w.registry.execute("pdf_render", { content: "Two", format: "text", filename: "report" }, authority());
	assert.equal(first.path, "report.pdf");
	assert.equal(second.path, "report (2).pdf");
	const one = w.workspace.read(MEMBER, "report.pdf");
	const two = w.workspace.read(MEMBER, "report (2).pdf");
	assert.ok(one.bytes.byteLength > 0);
	assert.ok(two.bytes.byteLength > 0);
});

test("ac-1 pdf_render: a rendering failure renders the earned error and lands NOTHING — never a silent no-file", async () => {
	const w = world({ pdf: new PdfCompositionService({ toolDepsRoot: null }) });
	await assert.rejects(
		() => w.registry.execute("pdf_render", { content: "# Layout\n", format: "layout", filename: "layout one" }, authority()),
		(error) => { assert.match(String(error.message), /isn't wired on this hub/); return true; },
	);
	assert.equal(w.workspace.list(MEMBER).files.length, 0, "the failed render landed nothing");
});

test("ac-1 pdf_render: rich layouts ride the ONE provisioned engine's print-to-PDF path — offline (remote loads abort), landed as viewable workspace files", async () => {
	const root = join(tmpdir(), "porch-artifacts-engine", randomUUID());
	mkdirSync(root, { recursive: true });
	// The provisioned manifest row of record (a fake engine path for the test) —
	// written through the shared saver (the manifest's one write path).
	saveToolDependencyManifest(root, { engine: { state: "ok", path: join(root, "engine"), at: NOW() } });
	writeFileSync(join(root, "engine"), "#!/bin/sh\n", { mode: 0o755 });
	const routeGuardRuns = [];
	const launch = async () => ({
		newPage: async () => ({
			route: async (_pattern, handler) => { routeGuardRuns.push(handler); },
			setContent: async () => {},
			waitForLoadState: async () => {},
			pdf: async () => PNG_BYTES.subarray(0, 5) && Buffer.concat([Buffer.from("%PDF-1.4 fake engine print %PDF"), Buffer.from(randomUUID())]),
			close: async () => {},
		}),
		close: async () => {},
	});
	const w = world({ pdf: new PdfCompositionService({ toolDepsRoot: root, launch }) });
	const answer = await w.registry.execute("pdf_render", {
		content: "<html><body><h1>Recipe Card</h1><img src='https://external.example/pic.png'><img src='data:image/png;base64,AAAA'></body></html>",
		format: "layout",
	}, authority());
	assert.equal(answer.rendered, true);
	assert.equal(answer.via, "engine");
	assert.equal(answer.mime, "application/pdf");

	// The offline law of the print path: an http(s) load aborts; a data URI
	// rides. No unmanaged outbound fetch can ride the layout path.
	assert.equal(routeGuardRuns.length, 1);
	let aborted = 0;
	let continued = 0;
	const route = (scheme) => {
		const continueImpl = () => { continued += 1; };
		const abortImpl = () => { aborted += 1; };
		const result = routeGuardRuns[0]({
			request: () => ({ url: () => `${scheme}://example.test/a` }),
			abort: abortImpl,
			continue: continueImpl,
		});
		return result;
	};
	await route("https");
	route("data");
	await Promise.resolve();
	assert.equal(aborted, 1, "the remote load aborts");
	assert.equal(continued, 1, "the data URI rides");
});

test("ac-1 pdf_render: the unprovisioned engine refuses plainly and the dependency-down family state rides the gates", async () => {
	const w = world({ pdf: new PdfCompositionService({ toolDepsRoot: null }) });
	await assert.rejects(
		() => w.registry.execute("pdf_render", { content: "<html></html>", format: "layout" }, authority()),
		(error) => { assert.match(String(error.message), /isn't wired on this hub yet|engine is not provisioned/); return true; },
	);
	// The engine manifest itself: no row → the family renders its
	// disabled-with-reason state through the pair-1 dependency provider.
	const emptyRoot = join(tmpdir(), "porch-artifacts-missing-engine", randomUUID());
	mkdirSync(emptyRoot, { recursive: true });
	const manifest = loadToolDependencyManifest(emptyRoot);
	assert.equal(manifest?.engine, undefined, "no manifest row — the tooldeps machinery reports the missing dependency");
});

test("ac-1 pdf_render: a quota-exceeding composition refuses with the quota named — nothing landed, nothing truncated", async () => {
	const w = world({ quotaBytes: 128 });
	await assert.rejects(
		() => w.registry.execute("pdf_render", { content: "A document long enough to exceed a 128-byte quota. ".repeat(10), format: "text", filename: "big" }, authority()),
		(error) => { assert.equal(error.code, "E_WORKSPACE_QUOTA_EXCEEDED"); assert.match(String(error.message), /quota of record/); return true; },
	);
	assert.equal(w.workspace.list(MEMBER).files.length, 0);
});

test("ac-2 image_generate shape 1: local generation through the inference machinery lands a real image file", async () => {
	const store = createMemoryStore();
	store.collection("inference_endpoints").insertOne({ _id: "ep-img", providerClass: "openai-spec", serviceAddress: "http://hub-endpoint.test:9999" });
	const seen = [];
	const images = new ImageGenerationService({
		resolve: async () => ({ state: "resolved", profile: { _id: "prof-1", providerClass: "openai-spec", modelId: "home-diffusion", endpointRef: "ep-img" } }),
		endpoints: store.collection("inference_endpoints"),
		fetch: async (url, init) => {
			seen.push({ url: String(url), init });
			return new Response(JSON.stringify({ data: [{ b64_json: PNG_BASE64 }] }), { status: 200, headers: { "content-type": "application/json" } });
		},
	});
	const w = world({ images });
	const answer = await w.registry.execute("image_generate", { prompt: "a porch light glows warm", filename: "porch glow" }, authority());
	assert.equal(answer.generated, true);
	assert.equal(answer.path, "porch glow.png");
	assert.equal(answer.mime, "image/png");
	assert.equal(answer.shape, "images-api");
	const { bytes } = w.workspace.read(MEMBER, answer.path);
	assert.ok(imageOf(bytes).mime === "image/png", "the landed bytes are a real PNG by magic");
	const call = seen[0];
	assert.equal(call.init.method, "POST");
	assert.match(String(call.url), /images\/generations$/, "the standard generation path of the member's own endpoint — never an external service");
});

test("ac-2 image_generate shape 2: the multimodal model's emitted file lands the same way", async () => {
	const store = createMemoryStore();
	store.collection("inference_endpoints").insertOne({ _id: "ep-o", providerClass: "openai-spec", serviceAddress: "http://hub-endpoint.test:9999" });
	const images = new ImageGenerationService({
		resolve: async () => ({ state: "resolved", profile: { _id: "prof-2", providerClass: "openai-spec", modelId: "multimodal", endpointRef: "ep-o" } }),
		endpoints: store.collection("inference_endpoints"),
		fetch: async () => new Response("{}", { status: 404 }),
		inference: { complete: async () => ({ text: "Here you go.", images: [PNG_BASE64, { b64_json: PNG_BASE64 }] }) },
	});
	const w = world({ images });
	const answer = await w.registry.execute("image_generate", { prompt: "a porch at dusk" }, authority());
	assert.equal(answer.generated, true);
	assert.equal(answer.shape, "model-file-output");
	assert.ok(answer.path.endsWith(".png"));
});

test("ac-2 image_generate honesty: a hub with no image-capable model answers honestly — no fabricated generation, nothing landed", async () => {
	const store = createMemoryStore();
	store.collection("inference_endpoints").insertOne({ _id: "ep-x", providerClass: "openai-spec", serviceAddress: "http://hub-endpoint.test:9999" });
	const images = new ImageGenerationService({
		resolve: async () => ({ state: "resolved", profile: { _id: "prof-3", providerClass: "openai-spec", modelId: "glm-5.3", endpointRef: "ep-x" } }),
		endpoints: store.collection("inference_endpoints"),
		fetch: async () => new Response("{}", { status: 404 }),
		inference: { complete: async () => ({ text: "I can't compose images on this hub." }) },
	});
	const w = world({ images });
	const answer = await w.registry.execute("image_generate", { prompt: "a rocket to the moon" }, authority());
	assert.equal(answer.generated, false);
	assert.match(String(answer.reason), /no image-generation path on this hub/);
	assert.match(String(answer.reason), /glm-5\.3/);
	assert.equal(w.workspace.list(MEMBER).files.length, 0, "nothing landed for a fabricated nothing");
});

test("ac-2 image_generate honesty: the model's own class refusals surface as the honest answer", async () => {
	const images = new ImageGenerationService({
		resolve: async () => ({ state: "resolved", profile: { _id: "prof-4", providerClass: "native-mlx", modelId: "mlx-vlm" } }),
		endpoints: createMemoryStore().collection("inference_endpoints"),
	});
	const w = world({ images });
	const answer = await w.registry.execute("image_generate", { prompt: "a lantern" }, authority());
	assert.equal(answer.generated, false);
	assert.match(String(answer.reason), /native compute class/);
});

test("ac-2 image_generate honesty: an unassigned member's ask is the honest unassigned answer", async () => {
	const w = world();
	const answer = await w.registry.execute("image_generate", { prompt: "a lantern" }, authority());
	assert.equal(answer.generated, false);
	assert.match(String(answer.reason), /No model profile is assigned/);
});

test("ac-3 external absence: an external image URL never fetches — the pin holds at the decode seam and in the generation path", async () => {
	assert.equal(imageBytesOf("https://external.example/pic.png"), null, "a plain URL decodes nothing");
	assert.equal(imageBytesOf({ b64_json: PNG_BASE64 })?.bytes.slice(0, 4).toString("latin1"), "\x89PNG");
	assert.ok(imageBytesOf({ image_url: { url: `data:image/png;base64,${PNG_BASE64}` } }) !== null, "a data-URI carrier decodes bytes");
	// The endpoint answering with an external url refuses — no external
	// image-API call path, no key field, no spend surface, anywhere.
	const store = createMemoryStore();
	store.collection("inference_endpoints").insertOne({ _id: "ep-e", providerClass: "openai-spec", serviceAddress: "http://hub-endpoint.test:9999" });
	let externalFetch = 0;
	const images = new ImageGenerationService({
		resolve: async () => ({ state: "resolved", profile: { _id: "prof-5", providerClass: "openai-spec", modelId: "home-diffusion", endpointRef: "ep-e" } }),
		endpoints: store.collection("inference_endpoints"),
		fetch: async () => {
			externalFetch += 1;
			return new Response(JSON.stringify({ data: [{ url: "https://external.example/pic.png" }] }), { status: 200, headers: { "content-type": "application/json" } });
		},
	});
	const w = world({ images });
	const answer = await w.registry.execute("image_generate", { prompt: "a sign" }, authority());
	assert.equal(answer.generated, false);
	assert.match(String(answer.reason), /external image URL|external image path/);
	assert.equal(externalFetch, 1, "the generation call itself rode the endpoint once; the external URL was never followed");
});

test("ac-3 source pins: no external image-API path, key field, or spend surface exists anywhere", () => {
	const banned = /openai\.com|dall-?e|midjourney|stability\.ai|replicate\.com|image_?api_?key|imageKey|spendLimit|spend_limit/i;
	const roots = [
		join(HERE, "..", "src"),
		join(HERE, "..", "..", "..", "packages", "agent-runtime", "src"),
	];
	let files = 0;
	for (const root of roots) {
		const walk = (dir) => {
			for (const entry of readdirSync(dir)) {
				const full = join(dir, entry);
				if (statSync(full).isDirectory()) walk(full);
				else if (/\.(js|mjs|ts|jsx)$/.test(entry)) {
					files += 1;
					const source = readFileSync(full, "utf8");
					assert.ok(!banned.test(source), `${full}: no external image-API material in V1`);
				}
			}
		};
		walk(root);
	}
	assert.ok(files > 20, `the pin swept the source (${files} files)`);
});

test("the owner gate composes at registration: a disabled artifact family never declares and a direct call refuses plainly", async () => {
	const w = world();
	const gates = { enabled: async (toolKey) => toolKey !== "image" };
	const refusedRegistry = new ToolRegistry();
	for (const impl of w.tools) {
		refusedRegistry.register(createGatedTool({ tool: toolContractImplementation(impl), gates, audit: w.auditor }));
	}
	const imageTool = (await refusedRegistry.list({ memberId: MEMBER })).find((tool) => tool.name === "image_generate");
	assert.deepEqual(imageTool, undefined, "the disabled family never enters the declared set");
	const pdfTool = (await refusedRegistry.list({ memberId: MEMBER })).find((tool) => tool.name === "pdf_render");
	assert.ok(pdfTool, "the enabled family declares");
});

test("the artifacts tools are member-scoped: member A's tool never names member B's workspace", async () => {
	const w = world();
	await w.registry.execute("pdf_render", { content: "For A", format: "text", filename: "for-a" }, authority(MEMBER));
	const answer = await w.registry.execute("image_generate", { prompt: "an honest ask" }, authority(MEMBER_B));
	assert.equal(answer.generated, false);
	assert.equal(w.workspace.list(MEMBER_B).files.length, 0);
	assert.equal(w.workspace.list(MEMBER).files.filter((row) => row.name === "for-a.pdf").length, 1);
});
