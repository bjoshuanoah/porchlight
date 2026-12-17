// vision.test.js — PORCH-209: the runtime's turn-scoped vision pass-through.
// The loop carries the turn's resolved media (base64 rows) to the inference
// seam's optional `media` field on every inference round of the turn, and
// NEVER stores it: media exists only inside the turn being processed — no
// memory entry, no context document, never a summary. A turn without media
// carries none, and a malformed payload refuses the turn (never a silent
// drop).

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime } from "../src/index.js";

const FRAME = { mime: "image/jpeg", imageBase64: "aGk=" };

test("runTurn passes the turn's media to the inference seam verbatim, on the tool round and the capped round alike", async () => {
	const seen = [];
	// Round one emits one tool call; with maxToolTurns 1 the loop composes
	// the capped final answer next — the payload asserts on BOTH paths.
	let calls = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "ollama-glm",
			providerClass: "local-server",
			complete: async (request) => {
				seen.push(request);
				calls += 1;
				if (calls === 1) {
					return { text: "", toolCalls: [{ name: "the_tool", args: {} }], modelId: "glm-5.3" };
				}
				return { text: "the framed answer", modelId: "glm-5.3" };
			},
		},
		tools: {
			list: async () => [],
			execute: async () => ({ ok: true }),
		},
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({ text: "what's in this photo?", media: [FRAME], maxToolTurns: 1 });
	assert.equal(result.capped, true);
	assert.equal(seen.length, 2);
	assert.deepEqual(seen[0].media, [FRAME], "the main round carried the payload");
	assert.deepEqual(seen[1].media, [FRAME], "the capped round carried the payload");
});

test("the media payload never persists: the stream carries text only", async () => {
	const runtime = new AgentRuntime({
		inference: { name: "ollama-glm", providerClass: "local-server", complete: async () => ({ text: "a lake, mostly", modelId: "glm-5.3" }) },
	});
	const entity = runtime.agentFor("alice");
	await entity.runTurn({ text: "what's in this photo?", media: [FRAME, { imageBase64: "eWVw" }] });
	const entries = await entity.memory.all();
	assert.deepEqual(entries.map((e) => e.role), ["user", "agent"]);
	for (const entry of entries) {
		assert.equal(typeof entry.text, "string");
		assert.ok(!entry.text.includes("imageBase64"));
		assert.ok(!("media" in entry));
	}
});

test("a malformed media payload refuses the turn", async () => {
	const runtime = new AgentRuntime({
		inference: { name: "ollama-glm", providerClass: "local-server", complete: async () => ({ text: "no" }) },
	});
	const entity = runtime.agentFor("alice");
	await assert.rejects(() => entity.runTurn({ text: "look", media: "not-an-array" }), TypeError);
	await assert.rejects(() => entity.runTurn({ text: "look", media: [{ mime: "image/jpeg" }] }), TypeError);
	const entries = await entity.memory.all();
	assert.ok(entries.length === 0, "a refused turn stores nothing");
});

/* ---- PORCH-209 tool-sight: a tool result's image rows promote into the turn -- */

const TOOL_FRAME = { mime: "image/png", imageBase64: "cGluZw==" };

/** A member-derived authority resolver stub (delegation law seam) for loop tests. */
const memberAuthority = async (memberId) => ({ memberId });

test("a successful tool result's media rows promote into the turn's media for the remaining rounds — and the stream stores the pixels stripped", async () => {
	const seen = [];
	let calls = 0;
	const runtime = new AgentRuntime({
		authority: memberAuthority,
		inference: {
			name: "ollama-glm",
			providerClass: "local-server",
			complete: async (request) => {
				seen.push(request);
				calls += 1;
				if (calls === 1) return { text: "", toolCalls: [{ name: "workspace_read", args: {} }] };
				return { text: "the picture shows a dock", modelId: "glm-5.3" };
			},
		},
		tools: {
			list: async () => [],
			execute: async () => ({ name: "dock.png", mime: "image/png", content: null, note: "the pixels ride this turn", media: [TOOL_FRAME] }),
		},
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({ text: "what does dock.png show?" });
	assert.equal(result.text, "the picture shows a dock");
	assert.equal("media" in seen[0], false, "no initial payload — the pre-round carries no media");
	assert.deepEqual(seen[1].media, [TOOL_FRAME], "the promoted row rides the post-tool round");
	const toolRow = (await entity.memory.all()).find((e) => e.role === "tool");
	assert.ok(toolRow);
	assert.ok(!toolRow.text.includes("cGluZw=="), "the stream of record stores the outcome with the pixel payload stripped");
	assert.ok(toolRow.text.includes("the pixels ride this turn"), "the outcome's honest note is stored");
});

test("tool-result media accumulates with the turn's initial payload on the post-tool round", async () => {
	const seen = [];
	let calls = 0;
	const runtime = new AgentRuntime({
		authority: memberAuthority,
		inference: {
			name: "ollama-glm",
			providerClass: "local-server",
			complete: async (request) => {
				seen.push(request);
				calls += 1;
				if (calls === 1) return { text: "", toolCalls: [{ name: "workspace_read", args: {} }] };
				return { text: "both pictures seen", modelId: "glm-5.3" };
			},
		},
		tools: {
			list: async () => [],
			execute: async () => ({ media: [TOOL_FRAME] }),
		},
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({ text: "compare them", media: [FRAME] });
	assert.equal(result.text, "both pictures seen");
	assert.deepEqual(seen[0].media, [FRAME]);
	assert.deepEqual(seen[1].media, [FRAME, TOOL_FRAME], "initial + promoted ride one payload");
});

test("a tool result's malformed media rows never promote; the promotion cap truncates the excess; the store stays pixel-free either way", async () => {
	const seen = [];
	let calls = 0;
	const runtime = new AgentRuntime({
		authority: memberAuthority,
		inference: {
			name: "ollama-glm",
			providerClass: "local-server",
			complete: async (request) => {
				seen.push(request);
				calls += 1;
				if (calls === 1) return { text: "", toolCalls: [{ name: "weird_tool", args: {} }] };
				return { text: "seen what arrived", modelId: "glm-5.3" };
			},
		},
		tools: {
			list: async () => [],
			execute: async () => ({
				note: "some rows bad, thirteen conforming total",
				media: [null, {}, { mime: "image/png", imageBase64: "" }, TOOL_FRAME, ...Array.from({ length: 12 }, (_, i) => ({ mime: "image/png", imageBase64: `cm93${i}` }))],
			}),
		},
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({ text: "look" });
	assert.equal(result.text, "seen what arrived");
	// The malformed rows (null, objectless-shape, empty payload) promote
	// nothing; the remaining thirteen conforming rows promote up to the cap.
	assert.equal(seen[1].media.length, 12, "the promotion cap truncates at twelve rows");
	assert.deepEqual(seen[1].media[0], TOOL_FRAME, "the one conforming row among the malformed set promotes in order");
	// The store carries the outcome text without any pixel payload.
	const toolRow = (await entity.memory.all()).find((e) => e.role === "tool");
	assert.ok(!toolRow.text.includes("cGluZw=="));
});
