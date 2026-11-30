// curation.test.js — PORCH-173: member memory management. The curation
// records are stream content (never a separate store): member remember and
// set-down ride the per-member stream with attribution, the remembered set
// is the topic carry-forward of record, an agent-side write against a
// member-protected topic refuses fail closed (trail + typed error), and
// full history keeps every word under every curation.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, AgentCurationError, MapBackend } from "../src/index.js";

const provider = {
	name: "test-glm",
	providerClass: "openai-spec",
	complete: async ({ messages }) => ({
		text: `answered (${messages.length} messages)`,
		modelId: "glm-test",
	}),
};

/** One runtime over one shared backend — restart persistence rides this. */
function runtime() {
	return new AgentRuntime({ inference: provider, backend: new MapBackend() });
}

test("member remember lands a stream record with member attribution; the remembered set carries it", async () => {
	const entity = runtime().agentFor("alice");
	await entity.runTurn({ text: "we are repainting the shed next weekend", topic: "shed" });
	await entity.memberCurate({ action: "remember", topic: "shed" });

	const remembered = await entity.rememberedTopics();
	assert.deepEqual(remembered, [{ topic: "shed", actor: "member", at: remembered[0].at }]);

	// The full-history view includes the curation record (nothing hidden).
	const all = await entity.memory.all();
	const records = all.filter((e) => e.role === "curation");
	assert.equal(records.length, 1);
	assert.equal(records[0].actor, "member");
	assert.equal(records[0].action, "remember");
	assert.equal(records[0].topic, "shed");
	assert.ok(records[0].text.includes("member"));
});

test("set down stops the carry-forward and deletes nothing — the full history keeps every word", async () => {
	const entity = runtime().agentFor("alice");
	await entity.runTurn({ text: "the shed paint is sage green", topic: "shed" });
	await entity.memberCurate({ action: "remember", topic: "shed" });
	const withTopic = await entity.memory.all();

	await entity.memberCurate({ action: "set-down", topic: "shed" });
	assert.deepEqual(await entity.rememberedTopics(), [], "a set-down topic stops carry-forward");

	// Nothing summarized, nothing destroyed: every word still stands.
	const after = await entity.memory.all();
	assert.equal(after.length, withTopic.length + 1, "only the set-down record appended");
	assert.ok(after.some((e) => e.role === "user" && e.text.includes("sage green")));
	assert.ok(after.some((e) => e.role === "curation" && e.action === "remember"), "the earlier remember record is kept");

	// The member may re-remember — the latest record of record wins.
	await entity.memberCurate({ action: "remember", topic: "shed" });
	assert.deepEqual((await entity.rememberedTopics())[0].topic, "shed");
});

test("agent curation refuses against a member-protected topic — both directions, trail + typed error", async () => {
	const rt = runtime();
	const entity = rt.agentFor("alice");
	await entity.memberCurate({ action: "remember", topic: "weekend" });

	await assert.rejects(
		() => entity.agentCurate({ action: "set-down", topic: "weekend" }),
		(err) => err instanceof AgentCurationError && err.code === "AGENT_CURATION_REFUSED",
		"agent curation never sets down a member-remembered topic",
	);

	// The member's set-down is law the other way too.
	await entity.memberCurate({ action: "set-down", topic: "weekend" });
	await assert.rejects(
		() => entity.agentCurate({ action: "remember", topic: "weekend" }),
		(err) => err instanceof AgentCurationError,
		"agent curation never re-remembers a member-set-down topic",
	);

	const refusals = rt.logRefusal ? rt.refusals().filter((r) => r.kind === "curation") : rt.refusals();
	assert.equal(refusals.length, 2, "every curation refusal lands on the trail");
	assert.ok(refusals.every((r) => r.memberId === "alice" && r.topic === "weekend"));

	// No agent record exists against the protected topic.
	const records = await entity.memory.curationRecords();
	assert.ok(records.every((r) => r.actor === "member"));
});

test("agent curation applies with agent attribution where the member has not chosen; member choices survive its passes", async () => {
	const entity = runtime().agentFor("alice");
	await entity.runTurn({ text: "the boiler makes a knocking sound", topic: "boiler" });
	const record = await entity.agentCurate({ action: "remember", topic: "boiler" });
	assert.equal(record.actor, "agent");
	assert.deepEqual([(await entity.rememberedTopics())[0].topic, (await entity.rememberedTopics())[0].actor], ["boiler", "agent"]);

	// The member then chooses: protected forever, across agent passes.
	await entity.memberCurate({ action: "set-down", topic: "boiler" });
	await assert.rejects(() => entity.agentCurate({ action: "remember", topic: "boiler" }), AgentCurationError);
});

test("member-protected curation survives a restart (records ride the member's persistent namespace)", async () => {
	const backend = new MapBackend();
	const first = new AgentRuntime({ inference: provider, backend }).agentFor("alice");
	await first.memberCurate({ action: "remember", topic: "weekend" });

	// A fresh runtime session over the same backend — the state is intact.
	const second = new AgentRuntime({ inference: provider, backend }).agentFor("alice");
	assert.deepEqual((await second.rememberedTopics())[0], { topic: "weekend", actor: "member", at: (await second.rememberedTopics())[0].at });
	await assert.rejects(() => second.agentCurate({ action: "set-down", topic: "weekend" }), AgentCurationError);
});

test("curation records are not conversation turns: session reads coalesce without them", async () => {
	const entity = runtime().agentFor("alice");
	await entity.runTurn({ text: "hello", topic: "garden" }, );
	const before = await entity.memory.bySession("default");
	await entity.memberCurate({ action: "remember", topic: "garden" });
	const after = await entity.memory.bySession("default");
	assert.equal(after.length, before.length, "a curation record never joins the conversation pane");
	const recent = await entity.memory.recent(50);
	assert.equal(recent.length, before.length, "the recent window excludes curation records");
});
