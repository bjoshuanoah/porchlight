// soul-instances.test.js — PORCH-174: the member's personality lands as
// versioned instances — one write, one new instance; the latest applies at
// context assembly (the same live-apply law as ever); every earlier
// instance persists, nothing rewrites; members stay wholly separate.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, createMemberStores, MapBackend } from "../src/index.js";

const provider = {
	name: "capture",
	providerClass: "local-server",
	complete: async ({ messages }) => ({ text: messages[0].content, modelId: "glm-5.3" }),
};

function runtime() {
	return new AgentRuntime({ inference: provider });
}

test("each setSoul lands a new versioned instance; the latest applies, every instance persists", async () => {
	const entity = runtime().agentFor("alice");
	const landed1 = await entity.setSoul({ identity: "Sunny, Alice's porch agent", voice: "Plainspoken." }, { at: "2026-11-29T10:00:00.000Z" });
	assert.deepEqual(landed1, { version: 1, doc: { identity: "Sunny, Alice's porch agent", voice: "Plainspoken." }, at: "2026-11-29T10:00:00.000Z" });

	const landed2 = await entity.setSoul({ identity: "Sunny, Alice's porch agent", voice: "A little quieter, same warmth." }, { at: "2026-11-29T11:00:00.000Z" });
	assert.equal(landed2.version, 2);

	// Latest applies at context assembly — the same live-apply law as ever.
	const turn = await entity.runTurn({ text: "who are you?" });
	assert.match(turn.text, /A little quieter, same warmth/);

	// Every instance persists, oldest first, docs never rewritten.
	const instances = await entity.soulInstances();
	assert.deepEqual(instances.map((i) => i.version), [1, 2]);
	assert.deepEqual(instances.map((i) => i.doc.voice), ["Plainspoken.", "A little quieter, same warmth."]);
	assert.ok(instances.every((i) => i.at === "2026-11-29T10:00:00.000Z" || i.at === "2026-11-29T11:00:00.000Z"));

	// The rendered injection and the read seam both carry the latest.
	assert.match(await entity.soulInjection(), /A little quieter/);
	assert.equal((await entity.essentials()).voice, "A little quieter, same warmth.");
});

test("soul instances stay per-member: one member's write never lands in another's store", async () => {
	const backend = new MapBackend();
	const runtime2 = new AgentRuntime({ inference: provider, backend });
	await runtime2.agentFor("alice").setSoul({ identity: "Alice's agent" });
	await runtime2.agentFor("bob").setSoul({ identity: "Bob's agent" });
	assert.equal((await runtime2.agentFor("alice").soulInstances()).at(-1).doc.identity, "Alice's agent");
	assert.equal((await runtime2.agentFor("bob").soulInstances()).at(-1).doc.identity, "Bob's agent");

	// The store keys stay inside each member's namespace (the isolation
	// contract unchanged): two scopes, four keys, no cross-member writes.
	const keys = (await backend.list("member:")).map((r) => r.key);
	assert.equal(keys.filter((k) => k.includes("alice")).length, 2);
	assert.equal(keys.filter((k) => k.includes("bob")).length, 2);
});

test("createMemberStores keeps the soul scope a first-class member scope", async () => {
	const built = createMemberStores({ memberId: "alice", backend: new MapBackend(), refuse: () => {} });
	assert.ok(built.soul, "the soul scope opens with the member's stores");
	await built.soul.set("doc", { identity: "x" });
	assert.deepEqual((await built.soul.list("")).map((r) => r.key), ["doc"]);
});
