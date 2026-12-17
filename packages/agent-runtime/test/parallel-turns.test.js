// parallel-turns.test.js — PORCH-236: the runtime's guarantees under a
// member's PARALLEL turns. Per-conversation connections run two turns of
// one member concurrently, so the member's ONE memory stream appends on an
// exclusive chain (unique ids, no lost entries), and the loop reports the
// user's own entry through the observational onUserEntry seam — the entry
// surfaces exactly as appended, per its turn.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, MapBackend, createMemberStores, MemoryStream, TopicsStore, SESSION_DEFAULT } from "../src/index.js";

test("concurrent appends across parallel turns mint unique ids and lose nothing", async () => {
	const backend = new MapBackend();
	const stores = createMemberStores({ memberId: "alice", backend, refuse: () => {} });
	const topics = new TopicsStore({ store: stores.topics });
	const memory = new MemoryStream({ store: stores.memory, topics });

	// Two conversations of the member appending concurrently: 40 sends and
	// 40 replies land through one call site each (the loop shape), plus the
	// curation rows riding the same chain.
	const sends = [];
	const replies = [];
	for (let i = 0; i < 40; i++) {
		sends.push(memory.append({ role: "user", text: `porch A turn ${i}`, topic: "general", session: "default" }));
		replies.push(memory.append({ role: "agent", text: `porch B turn ${i}`, topic: "general", session: `second-${i}` }));
	}
	await Promise.all([...sends, ...replies, memory.curate({ action: "remember", topic: "general", actor: "member" })]);

	const rows = await memory.all();
	assert.equal(rows.length, 81, "every concurrently racing append landed — nothing lost");
	const ids = new Set(rows.map((row) => row.id));
	assert.equal(ids.size, rows.length, "every entry minted a unique id — no seq-collision overwrites");

	// Each conversation's records stay in append order (the chain is
	// per-member, ordering rides the appends' own).
	for (const name of [SESSION_DEFAULT, "second-17"]) {
		const sessionRows = rows.filter((row) => row.session === name);
		const seqs = sessionRows.map((row) => Number(row.id.slice(1)));
		const sorted = [...seqs].sort((a, b) => a - b);
		assert.deepEqual(seqs, sorted, `session ${name}'s records kept their append order`);
	}
});

test("runTurn reports the member's own entry through onUserEntry — once, exactly as appended (trigger turns ride none)", async () => {
	const userEntries = [];
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "local-server",
			complete: async () => ({ text: "the sunny answer", modelId: "glm-5.3" }),
		},
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({
		text: "hello porch",
		session: "default",
		onUserEntry: (entry) => userEntries.push(entry),
	});
	assert.ok(result.text === "the sunny answer");
	assert.equal(userEntries.length, 1, "one observational report, one appended entry");
	const [reported] = userEntries;
	const rows = await entity.memory.all();
	const stored = rows.find((row) => row.role === "user" && row.text === "hello porch");
	assert.ok(stored, "the entry is in the stream");
	assert.equal(reported.id, stored.id, "the reported entry IS the appended entry (id of record)");
	assert.equal(reported.text, "hello porch");
	assert.equal(reported.session, "default");

	// A trigger turn appends no member entry — the seam reports nothing.
	const triggerReports = [];
	await entity.runTurn({
		trigger: { source: "jobs-engine", jobId: "job_1", conversationId: "default", instruction: "the review run" },
		session: "default",
		onUserEntry: (entry) => triggerReports.push(entry),
	});
	assert.equal(triggerReports.length, 0, "a trigger turn carries no member entry (the invisible-envelope law)");
});

test("parallel runTurns of one member settle both turns — conversations run concurrently, never interleaved ids", async () => {
	let calls = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "local-server",
			complete: async () => {
				calls++;
				await new Promise((resolve) => setTimeout(resolve, 10));
				return { text: `round ${calls} answer`, modelId: "glm-5.3" };
			},
		},
	});
	const entity = runtime.agentFor("alice");
	const [first, second] = await Promise.all([
		entity.runTurn({ text: "parallel porch A", session: "default" }),
		entity.runTurn({ text: "parallel porch B", session: "second-room" }),
	]);
	assert.ok(first.text && second.text, "both parallel turns settled");
	const rows = await entity.memory.all();
	const ids = [...rows.filter((row) => row.role === "user" || row.role === "agent")].map((row) => row.id);
	assert.equal(new Set(ids).size, ids.length, "no ids collided under parallel turns");
	const defaultRows = rows.filter((row) => row.session === "default").map((row) => [row.role, row.text]);
	assert.deepEqual(defaultRows, [["user", "parallel porch A"], ["agent", first.text]], "conversation A's records are wholly its own");
	const secondRows = rows.filter((row) => row.session === "second-room").map((row) => [row.role, row.text]);
	assert.deepEqual(secondRows, [["user", "parallel porch B"], ["agent", second.text]], "conversation B's records are wholly its own");
});
