// record-cap.test.js — PORCH-314: the tool-record cap and the retrieval
// family's anti-self-amplification — the fix for the s000008-87867819
// ERR_OUT_OF_RANGE compose wedge bound 17825792 / received 17825794.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, ToolRegistry, capToolRecord, TOOL_RECORD_TEXT_CAP, SESSION_DEFAULT } from "../src/index.js";

const cap = TOOL_RECORD_TEXT_CAP;

/** A provider stub: round one calls the named tool, round two composes from the tool row it receives. */
function recallingProvider(tool, toolArgs) {
	let calls = 0;
	return {
		calls,
		provider: {
			name: "cap-test",
			providerClass: "local-server",
			complete: async ({ messages }) => {
				calls++;
				if (calls === 1) return { text: "", toolCalls: [{ name: tool, args: toolArgs ?? {} }] };
				const toolRow = (messages ?? []).find((m) => m.role === "tool");
				return { text: toolRow ? `saw ${String(toolRow.tool)}:${String(toolRow.content ?? "").length}` : "no tool row received", modelId: "cap-test" };
			},
		},
	};
}

test("capToolRecord: an outcome that fits the cap rides unchanged", () => {
	const outcome = { ok: true, result: { session: SESSION_DEFAULT, topics: [] } };
	assert.equal(capToolRecord(outcome, cap), null);
});

test("capToolRecord: an oversized string result keeps a bounded head excerpt and the notice — valid JSON under the cap", () => {
	const head = "alpha start|" + "b".repeat(cap);
	const outcome = { ok: true, result: head };
	const sliced = capToolRecord(outcome, cap);
	assert.ok(sliced, "an oversized outcome is capped, never passed through");
	const text = JSON.stringify(sliced);
	assert.ok(text.length <= cap, `capped serialization ${text.length} rides under the ${cap} bound`);
	const parsed = JSON.parse(text);
	assert.equal(parsed.ok, true);
	assert.match(parsed.result, /alpha start\|/, "the head excerpt leads the record");
	assert.match(parsed.result, /too large to keep in full/, "the never-silent notice rides the record");
	assert.match(parsed.result, /smaller slices/, "the notice names the smaller-slices direction");
});

test("capToolRecord: an oversized nested transcript collapses to the notice — the structured shape cannot be truncated honestly", () => {
	const outcome = { ok: true, result: { session: SESSION_DEFAULT, topics: [{ topic: "general", messages: [{ role: "agent", text: "b".repeat(cap) }] }] } };
	const sliced = capToolRecord(outcome, cap);
	assert.ok(sliced);
	const text = JSON.stringify(sliced);
	assert.ok(text.length <= cap, `capped serialization ${text.length} rides under the ${cap} bound`);
	const parsed = JSON.parse(text);
	assert.equal(parsed.ok, true);
	assert.match(parsed.result, /too large to keep in full/, "the never-silent notice rides the record");
	assert.match(parsed.result, /4,19[45],\d{3}/, "the notice names the overshooting serialized size of record");
});

test("capToolRecord: an oversized structured result shrinks to the notice — its serialized shape cannot be truncated honestly", () => {
	const outcome = { ok: true, result: { session: SESSION_DEFAULT, giant: "z".repeat(cap + 10) } };
	const shaped = capToolRecord(outcome, 64_000);
	assert.ok(shaped);
	const text = JSON.stringify(shaped);
	assert.ok(text.length <= 64_000, `capped serialization ${text.length} rides under the 64000 bound`);
	assert.equal(typeof JSON.parse(text).result, "string");
	assert.match(JSON.parse(text).result, /too large to keep in full/);
});

test("capToolRecord: a tiny cap converges deterministically", () => {
	const shaped = capToolRecord({ ok: true, result: "b".repeat(10_000) }, 500);
	assert.ok(shaped);
	const text = JSON.stringify(shaped);
	assert.ok(text.length <= 500);
	assert.match(JSON.parse(text).result, /too large to keep in full/);
});

test("PORCH-314 regression: a whole-conversation recall no longer self-amplifies — the family's own prior rows never ride the next recall", async () => {
	const stub = recallingProvider("get_session_messages", {});
	const runtime = new AgentRuntime({ inference: stub.provider });
	const entity = runtime.agentFor("alice");
	// The recorded wedge's seed: an earlier successful reread whose own
	// output (10 MB of recalled transcript) sits on the record.
	const priorRecall = {
		ok: true,
		result: { session: SESSION_DEFAULT, topics: [{ topicId: "t1", topic: "general", title: "general", summary: null, messages: [{ role: "agent", text: "w".repeat(9_000_000) }] }] },
	};
	await entity.memory.append({ role: "user", text: "walk me through the old thread again" });
	await entity.memory.append({ role: "agent", text: "the thread stays on the record" });
	await entity.memory.append({ role: "tool", text: JSON.stringify(priorRecall), tool: "get_session_messages" });

	const result = await entity.runTurn({ text: "recall the whole conversation" });
	assert.match(result.text, /saw get_session_messages:\d+/);

	// The fresh recall's record text carries ONLY the member/agent rows —
	// the prior reread's 9 MB of transcript never re-enters it.
	const entries = await entity.memory.all();
	const fresh = entries.filter((e) => e.role === "tool" && e.tool === "get_session_messages");
	assert.equal(fresh.length, 2, "the prior reread and the fresh reread both live on the record");
	assert.ok(fresh[0].text.length > cap, "the seeded prior reread keeps its full (uncapped) record — the record is untouched");
	const body = JSON.parse(fresh[1].text);
	assert.ok(body.ok === true);
	assert.ok(body.result.topics[0].messages.length >= 2, "the member and agent rows ride the fresh recall");
	assert.equal(
		body.result.topics[0].messages.some((m) => m.text.includes("wwww")),
		false,
		"the prior reread's own transcript never re-enters the next recall",
	);
	// The fresh recall composes unscaled — the amplifying cargo is gone.
	assert.ok(fresh[1].text.length < cap, "the fresh recall rides under the record cap without a cap application");
});

test("PORCH-314 ac-2 replica: the recorded conversation's state composes and saves a reply — member messages intact, the reread rides bounded", async () => {
	// The recorded shape of s000008-87867819 (PORCH-316's live read-back):
	// a member/agent transcript plus two prior successful rereads of
	// 4,771,871 and 10,201,861 chars — the self-amplifying cargo that grew
	// every next recall until one serialized ≈22.38 MB and the member_kv
	// write died (ERR_OUT_OF_RANGE, bound 17825792, received 17825794).
	const stub = recallingProvider("get_session_messages", {});
	const runtime = new AgentRuntime({ inference: stub.provider });
	const entity = runtime.agentFor("alice");
	const transcriptRows = [];
	for (let i = 0; i < 60; i++) {
		transcriptRows.push({ role: i % 2 ? "agent" : "user", text: `row ${i}: ${"m".repeat(73_000)}` });
	}
	for (const row of transcriptRows) {
		await entity.memory.append({ role: row.role, text: row.text });
	}
	await entity.memory.append({ role: "tool", text: JSON.stringify({ ok: true, result: { session: SESSION_DEFAULT, topics: [{ topic: "general", messages: transcriptRows.map((r) => ({ role: r.role, text: r.text, at: new Date().toISOString() })) }] } }), tool: "get_session_messages" });
	await entity.memory.append({ role: "tool", text: JSON.stringify({ ok: true, result: { session: SESSION_DEFAULT, topics: [{ topic: "general", messages: [{ role: "agent", text: "r".repeat(4_771_871) }, { role: "agent", text: "s".repeat(10_201_861) }] }] } }), tool: "get_session_messages" });
	const before = (await entity.memory.all()).map((e) => `${e.id}:${e.role}:${e.text.length}`);

	const result = await entity.runTurn({ text: "try again" });
	assert.match(result.text, /saw get_session_messages:\d+/);

	// Every member/agent/tool row recorded BEFORE the turn rides intact.
	const after = (await entity.memory.all()).map((e) => `${e.id}:${e.role}:${e.text.length}`);
	for (let i = 0; i < before.length; i++) assert.equal(after[i], before[i], `prior record row [${i}] unchanged`);

	// The fresh reread's row (the last tool row the turn appended): the
	// amplifying cargo excluded, the oversized transcript residue capped
	// with the never-silent notice — the record stores it, nothing wedges.
	const toolEntries = (await entity.memory.all()).filter((e) => e.role === "tool");
	const freshEntry = toolEntries.at(-1);
	assert.ok(freshEntry, "the fresh reread recorded");
	assert.equal(freshEntry.tool, "get_session_messages");
	const parsedFresh = JSON.parse(freshEntry.text);
	assert.ok(freshEntry.text.length <= TOOL_RECORD_TEXT_CAP, `the fresh reread rides at ${freshEntry.text.length} under the ${TOOL_RECORD_TEXT_CAP} cap`);
	assert.match(parsedFresh.result, /too large to keep in full/, "the capped residue carries the never-silent notice");
	assert.match(parsedFresh.result, /smaller slices/, "the notice names the smaller-slices direction");
	assert.match(parsedFresh.result, /4,384,\d{3}/, "the notice names the residue's serialized size above the cap");

	// The turn settled: reply AND tool row both saved — no burned id, no
	// reply-less wedge, the recorded failure's trail shape gone.
	const tail = after.slice(-2).map((row) => row.split(":")[1]);
	assert.deepEqual(tail, ["tool", "agent"], "the turn saved its tool row AND the settled reply");
});

test("PORCH-314 regression: an oversized tool outcome records its bounded excerpt — the turn composes and saves the reply", async () => {
	const calls = [];
	const runtime = new AgentRuntime({
		authority: async (memberId) => ({ memberId, scopes: [] }),
		inference: {
			name: "cap-test",
			providerClass: "local-server",
			complete: async ({ messages }) => {
				calls.push(messages);
				if (calls.length === 1) return { text: "", toolCalls: [{ name: "loud", args: {} }] };
				return { text: "the loud tool answered and the turn settled", modelId: "cap-test" };
			},
		},
		tools: new ToolRegistry().register({
			name: "loud",
			description: "returns an oversized result",
			run: async () => ({ ok: true, result: { giant: "z".repeat(12_000_000) } }),
		}),
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({ text: "run the loud tool" });
	assert.match(result.text, /the loud tool answered and the turn settled/);
	const entries = await entity.memory.all();
	const roles = entries.map((e) => e.role);
	assert.deepEqual(roles, ["user", "tool", "agent"]);
	const toolEntry = entries.find((e) => e.role === "tool");
	assert.equal(toolEntry.tool, "loud");
	assert.ok(toolEntry.text.length <= cap, `the capped record ${toolEntry.text.length} rides under the ${cap} bound`);
	const parsed = JSON.parse(toolEntry.text);
	assert.match(parsed.result, /too large to keep in full/);
	assert.doesNotMatch(result.text, /ERR_OUT_OF_RANGE/);
});
