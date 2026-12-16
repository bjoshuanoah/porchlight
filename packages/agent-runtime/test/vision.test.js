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
