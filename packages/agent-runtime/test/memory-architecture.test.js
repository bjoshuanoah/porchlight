// memory-architecture.test.js — PORCH-178: the driftless memory
// architecture over the runtime's public surface, one driving test per
// acceptance criterion — topic records with the tri-state curation model
// and its guards, JIT summarization on the runtime's triggers (debounced,
// idempotent, 5-entry floor), remembered topics riding the standing
// context cross-session, the named retrieval tool family with real
// parameter schemas driven by turns, manage_topic_memory with the guards
// live, notes and important_info as the agent's own stream operations,
// bounded active-window assembly with summary carry, and carry-cache
// invalidation on curation change.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, MapBackend, SESSION_DEFAULT, memoryToolDescriptors } from "../src/index.js";

/**
 * The inference double: distinguishes the four seams the loop runs — the
 * conversational turn, the summarizer, the drift evaluation/boundary
 * machinery, and the titler — and records every call for driving
 * assertions. The drift seam replies in the four-way verdict pipeline's
 * JSON shape (PORCH-183).
 */
function inferenceDouble({ script = null } = {}) {
	const calls = [];
	const state = { driftVerdict: "continue", keepVerdicts: {} };
	const provider = {
		name: "stub",
		providerClass: "local-server",
		complete: async (call) => {
			calls.push(call);
			const system = call.messages?.[0]?.content ?? "";
			if (system.startsWith("You write a topic's title and running summary")) {
				const refreshed = /the fresh summary content/.test(call.messages.at(-1).content) ? " (refreshed)" : "";
				const topic = /Topic name: "([^"]+)"/.exec(call.messages.at(-1).content)?.[1];
				const keep = state.keepVerdicts[topic] ?? "yes";
				return { text: `TITLE: Weekend Plans${refreshed}\nSUMMARY: The member plans to repaint the shed this weekend.${refreshed}\nKEEP: ${keep}` };
			}
			if (system.startsWith("You are a conversation topic drift detector.")) return { text: `{"verdict": "${state.driftVerdict}"}` };
			if (system.startsWith("You are a conversation topic titler.")) return { text: "Thermostat Plans" };
			if (system.startsWith("You are a conversation topic boundary detector.")) return { text: '{"boundary": 8}' };
			if (typeof script === "function") return { ...(script(call) ?? {}), modelId: "glm-5.3" };
			return { text: "settled answer", modelId: "glm-5.3" };
		},
	};
	return { calls, state, provider };
}

/** A runtime with the engine's timings made deterministic for tests. */
function buildRuntime({ inference, backend, windowSize = 60, floor = 5, driftBatchSize = 5, summarizeDebounceMs = 0, carryBudgetChars = null, notesRideBudgetChars = null } = {}) {
	return new AgentRuntime({
		inference,
		...(backend ? { backend } : {}),
		engine: { windowSize, floor, driftBatchSize, summarizeDebounceMs, ...(carryBudgetChars !== null ? { carryBudgetChars } : {}), ...(notesRideBudgetChars !== null ? { notesRideBudgetChars } : {}) },
	});
}

const summarizerCalls = (calls, extra = "") => calls.filter((c) => (c.messages[0]?.content ?? "").startsWith("You write a topic's title" + extra)).length;

// PORCH-242: the delivered automation post's write carries its attribution
// of record on the appended entry — validated, passed through, present
// only when the writer carried it.
test("PORCH-242: the delivered automation post's append carries its automationAttribution — validated passthrough, absent otherwise", async () => {
	const runtime = buildRuntime({ inference: inferenceDouble().provider });
	const entity = runtime.agentFor("alice");

	const delivered = await entity.memory.append({ role: "agent", text: "the delivered post", session: "s000001-abcd", automationAttribution: { source: "jobs-engine", ref: "job_242" } });
	assert.deepEqual(delivered.automationAttribution, { source: "jobs-engine", ref: "job_242" });

	// A write the delivery layer never carried stays clean — no invented
	// attribution, and no session tag change (the delivered entry rides
	// its named conversation by session).
	const readBack = (await entity.memory.bySession("s000001-abcd")).at(-1);
	assert.equal(readBack.id, delivered.id);
	assert.deepEqual(readBack.automationAttribution, { source: "jobs-engine", ref: "job_242" });

	const plain = await entity.memory.append({ role: "agent", text: "the agent's own reply" });
	assert.equal(plain.automationAttribution, undefined);

	// A malformed attribution (no ref) refuses the write.
	await assert.rejects(
		() => entity.memory.append({ role: "agent", text: "x", automationAttribution: { source: "jobs-engine" } }),
		TypeError,
	);
});

test("ac-1: topic records carry the tri-state curation model — the guards hold in both directions", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider });
	const entity = runtime.agentFor("alice");

	const topic = await entity.topics.ensure("weekend");
	// The runtime's curation fields of record live on the topic record.
	for (const field of ["title", "summary", "keepInMemory", "keepInMemoryManuallySet", "deprecated", "deprecatedManuallySet"]) {
		assert.ok(Object.hasOwn(topic, field), `the topic record carries ${field}`);
	}
	assert.equal(topic.keepInMemory, false);
	assert.equal(topic.deprecated, false);

	// Member promote: keepInMemory + manual flag; agent curation refused.
	await entity.memberCurate({ action: "remember", topic: "weekend" });
	const remembered = await entity.topics.byName("weekend");
	assert.deepEqual([remembered.keepInMemory, remembered.keepInMemoryManuallySet], [true, true]);
	await assert.rejects(() => entity.agentCurate({ action: "remember", topic: "weekend" }), /member's own choice of record/, "agent promote refused against the member's choice");
	assert.ok(runtime.refusals().some((r) => r.kind === "curation" && r.topic === "weekend"), "the refusal lands on the trail");

	// Member demote: the member's law holds both directions.
	await entity.memberCurate({ action: "set-down", topic: "weekend" });
	const demoted = await entity.topics.byName("weekend");
	assert.deepEqual([demoted.keepInMemory, demoted.keepInMemoryManuallySet], [false, true]);
	await assert.rejects(() => entity.agentCurate({ action: "set-down", topic: "weekend" }), /member's own/, "agent demote refused against the member's demote");

	// Member retire (their own action IS the confirmation), then the agent
	// has no path onto it — and no un-retirement path anywhere.
	await entity.memberCurate({ action: "retire", topic: "weekend" });
	const retired = await entity.topics.byName("weekend");
	assert.deepEqual([retired.deprecated, retired.deprecatedManuallySet], [true, true]);
	await assert.rejects(() => entity.engine.agentDeprecate({ topic: "weekend" }), /already retired/, "agent deprecate refused while deprecatedManuallySet holds");

	// un-retire rides the member write only — the tool family refuses it too.
	await entity.memberUnRetire({ topic: "weekend" });
	const returned = await entity.topics.byName("weekend");
	assert.deepEqual([returned.deprecated, returned.deprecatedManuallySet], [false, false]);

	const refusal = await entity.engine
		.executeMemoryTool("manage_topic_memory", { action: "un-retire", topic: "weekend" }, { session: SESSION_DEFAULT })
		.catch((e) => e.message);
	assert.match(String(refusal), /Only the member can return a retired topic/, "the agent has no un-retire path");

	// Agent curation applies where the member has not chosen.
	const record = await entity.agentCurate({ action: "remember", topic: "general" });
	assert.ok(record.actor === "agent");
	assert.equal((await entity.topics.byName("general")).keepInMemory, true);
});

test("ac-2: JIT summarization — debounced, idempotent, the 5-entry floor, all four triggers", async () => {
	// The floor + idempotency.
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider, driftBatchSize: 1 });
	const entity = runtime.agentFor("alice");
	for (let i = 0; i < 4; i++) {
		await entity.memory.append({ role: "user", text: `turn ${i}`, topic: "weekend" });
		await entity.memory.append({ role: "agent", text: `reply ${i}`, topic: "weekend" });
	}

	// Trigger below the floor → skipped, never a partial summary.
	await entity.engine.scheduleSummarize({ topic: "weekend", reason: "session-exit" });
	assert.equal((await entity.topics.byName("weekend")).summary == null, true, "the floor holds: no summary below 5 entries");

	// Cross the floor with fresh growth, then the trigger lands the summary
	// of the topic's final state.
	for (let i = 4; i < 8; i++) {
		await entity.memory.append({ role: "user", text: `turn ${i} — the fresh summary content`, topic: "weekend" });
		await entity.memory.append({ role: "agent", text: `reply ${i}`, topic: "weekend" });
	}
	await entity.engine.scheduleSummarize({ topic: "weekend", reason: "session-exit" });
	const summarized = await entity.topics.byName("weekend");
	assert.match(summarized.summary, /repaint the shed this weekend/);
	assert.match(summarized.title, /Weekend Plans/);
	assert.ok(summarized.summarizedSeq?.startsWith("e"), "the summary carries its own freshness marker");

	// Idempotent: a re-trigger with nothing new is a no-op (no seam call).
	const afterFirst = summarizerCalls(inf.calls);
	await entity.engine.scheduleSummarize({ topic: "weekend", reason: "session-exit" });
	assert.equal(summarizerCalls(inf.calls), afterFirst, "idempotent: a fresh topic never re-summarizes");

	// Debounced coalescing: two rapid triggers inside one window → one job.
	const inf2 = inferenceDouble();
	const runtime2 = buildRuntime({ inference: inf2.provider, driftBatchSize: 1, summarizeDebounceMs: 25 });
	const entity2 = runtime2.agentFor("alice");
	for (let i = 0; i < 8; i++) {
		await entity2.memory.append({ role: "user", text: `turn ${i}`, topic: "weekend" });
		await entity2.memory.append({ role: "agent", text: `reply ${i}`, topic: "weekend" });
	}
	entity2.engine.scheduleSummarize({ topic: "weekend", reason: "trig-a" });
	entity2.engine.scheduleSummarize({ topic: "weekend", reason: "trig-b" });
	await new Promise((r) => setTimeout(r, 60));
	assert.equal(summarizerCalls(inf2.calls), 1, "two triggers inside the debounce window coalesce into one job");

	// Trigger 1, the drift fork: a fork verdict → the silent fork — the
	// boundary moves (PORCH-183: boundary scan-back relocates the
	// bleed-over rows), the new topic is the active pointer, and the
	// outgoing topic enters the summarization pipeline.
	const inf3 = inferenceDouble();
	inf3.state.driftVerdict = "fork";
	const runtime3 = buildRuntime({ inference: inf3.provider, driftBatchSize: 1 });
	const entity3 = runtime3.agentFor("alice");
	await entity3.sessions.create({ id: SESSION_DEFAULT });
	for (let i = 0; i < 8; i++) {
		await entity3.memory.append({ role: "user", text: `turn ${i}`, topic: "weekend", session: SESSION_DEFAULT });
		await entity3.memory.append({ role: "agent", text: `reply ${i}`, topic: "weekend", session: SESSION_DEFAULT });
	}
	await entity3.engine.driftCycle({ session: SESSION_DEFAULT });
	assert.equal((await entity3.sessions.get(SESSION_DEFAULT)).activeTopic, "Thermostat Plans", "the drift fork moves the boundary silently");
	const weekendAfterFork = await entity3.topics.byName("weekend");
	assert.ok(weekendAfterFork.summary, "the drift fork's outgoing topic carries its regenerated final state");
	assert.ok(weekendAfterFork.entryCount < 16, "the boundary relocation left the bleed-over rows out of the prior topic");

	// Trigger 3, the always-on cycle's refresh: the active topic grows
	// beyond the floor since its last summary → re-summarized in place.
	inf3.state.driftVerdict = "continue";
	for (let i = 0; i < 6; i++) {
		await entity3.memory.append({ role: "user", text: `thermostat turn ${i} — the fresh summary content`, topic: "Thermostat Plans", session: SESSION_DEFAULT });
		await entity3.memory.append({ role: "agent", text: `thermo reply ${i}`, topic: "Thermostat Plans", session: SESSION_DEFAULT });
	}
	const before = summarizerCalls(inf3.calls);
	await entity3.engine.driftCycle({ session: SESSION_DEFAULT });
	assert.ok((await entity3.topics.byName("Thermostat Plans")).summary, "the always-on cycle refreshes the grown active topic");
	assert.ok(summarizerCalls(inf3.calls) > before, "the refresh rode the summarizer");

	// Trigger 2, the manual new topic: an explicit boundary summarizes the
	// outgoing topic.
	const inf4 = inferenceDouble();
	const runtime4 = buildRuntime({ inference: inf4.provider });
	const entity4 = runtime4.agentFor("alice");
	for (let i = 0; i < 8; i++) {
		await entity4.memory.append({ role: "user", text: `turn ${i}`, topic: "weekend" });
		await entity4.memory.append({ role: "agent", text: `reply ${i}`, topic: "weekend" });
	}
	await entity4.sessions.create({ id: SESSION_DEFAULT });
	const resolved = await entity4.engine.resolveTopic({ session: SESSION_DEFAULT, explicitTopic: "pumpkin patch" });
	assert.equal(resolved.boundary, true);
	assert.ok((await entity4.topics.byName("weekend")).summary, "the manual new topic's outgoing topic is summarized");

	// Trigger 4, session-exit, plus guard-persistence across cycles AND a
	// restart, all over one shared store.
	const backend = new MapBackend();
	const inf5 = inferenceDouble();
	const runtime5 = buildRuntime({ inference: inf5.provider, backend });
	const entity5 = runtime5.agentFor("alice");
	await entity5.memory.append({ role: "user", text: "the member chose", topic: "weekend" });
	await entity5.memberCurate({ action: "remember", topic: "weekend" });
	await entity5.memberCurate({ action: "set-down", topic: "weekend" });
	for (let i = 0; i < 9; i++) {
		await entity5.memory.append({ role: "user", text: `turn ${i} — the fresh summary content`, topic: "weekend" });
		await entity5.memory.append({ role: "agent", text: `reply ${i}`, topic: "weekend" });
	}
	await entity5.engine.exitSession(SESSION_DEFAULT);
	const afterCycle = await entity5.topics.byName("weekend");
	assert.ok(afterCycle.summary, "the session-exit trigger landed the summarization");
	assert.deepEqual([afterCycle.keepInMemory, afterCycle.keepInMemoryManuallySet], [false, true], "the member's demote persists across the summarization cycle");

	const revived = buildRuntime({ inference: inferenceDouble().provider, backend }).agentFor("alice");
	const revivedRecord = await revived.topics.byName("weekend");
	assert.deepEqual([revivedRecord.keepInMemory, revivedRecord.keepInMemoryManuallySet], [false, true], "the member's protected state survives the restart");
	await assert.rejects(() => revived.agentCurate({ action: "remember", topic: "weekend" }), /member's own choice/, "the guard holds after restart");
});

test("ac-3: remembered topics ride the standing context — cross-session, title + summary + id; retired ride title-only; demoted ride nothing", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider });
	const entity = runtime.agentFor("alice");

	const remembered = await entity.topics.ensure("weekend");
	await entity.topics.setFields(remembered.id, { title: "Weekend Plans", summary: "Shed repainting this weekend." });
	await entity.memory.curate({ action: "remember", topic: "weekend", actor: "member" });
	const retired = await entity.topics.ensure("boiler fight");
	await entity.topics.setFields(retired.id, { title: "The Boiler Fight", summary: "Long resolved.", deprecated: true });
	await entity.memory.curate({ action: "retire", topic: "boiler fight", actor: "member" });
	const demoted = await entity.topics.ensure("quiet topic");
	await entity.topics.setFields(demoted.id, { title: "Quiet Topic", summary: "Not carried." });

	// A FRESH conversation's turn (cross-session) rides the [Memory] section.
	await entity.sessions.create({ id: "fresh-one" });
	await entity.sessions.setActiveTopic("fresh-one", "the new chat");
	const turn = await entity.runTurn({ text: "hello from a new conversation", session: "fresh-one" });
	const system = inf.calls.at(-1).messages[0].content;
	assert.ok(turn.provenance, "the composing turn ran");
	assert.ok(system.includes("[Memory]"), "the ride is the [Memory] section");
	const rideLines = system.split("\n").filter((l) => l.startsWith("- ["));
	assert.ok(
		rideLines.some((l) => l.includes(`[${remembered.id}]`) && l.includes("Weekend Plans") && l.includes("Shed repainting this weekend.")),
		"the remembered topic rides title + summary + topicId",
	);
	assert.ok(
		rideLines.some((l) => l.includes("[DEPRECATED]") && l.includes("The Boiler Fight") && !l.includes("Long resolved.")),
		"a retired topic rides title-only flagged, never its summary",
	);
	assert.equal(rideLines.some((l) => l.includes("Quiet Topic")), false, "a demoted topic rides nothing");
});

test("ac-4: the retrieval family registers with real schemas and a driving turn's tool result feeds the composed answer", async () => {
	// Seed the store first so the driving script can use the real topic id.
	const seedRuntime = buildRuntime({ inference: inferenceDouble().provider });
	const seedEntity = seedRuntime.agentFor("alice");
	const topic = await seedEntity.topics.ensure("weekend");
	const sharedBackend = seedRuntime.backend;
	await seedEntity.memory.append({ role: "user", text: "we picked sage green paint", topic: "weekend" });

	const seenToolCalls = [];
	let stage = 0;
	const inf = inferenceDouble({
		script: () => {
			if (stage === 0) {
				stage = 1;
				return { text: "let me look it up", toolCalls: [{ name: "get_topic_messages", args: { topicId: topic.id } }] };
			}
			return { text: "Per the memory: we are repainting the shed — sage green it is." };
		},
	});
	// The shared backend hands the driving entity the SAME store.
	const runtime = buildRuntime({ inference: inf.provider, backend: sharedBackend });
	const entity = runtime.agentFor("alice");
	const turn = await entity.runTurn({ text: "what paint did we pick again?", onTool: (event) => seenToolCalls.push(event) });

	// The declared set carried the named family with real parameter schemas.
	const declared = inf.calls[0].tools.find((t) => t.name === "get_topic_messages");
	assert.ok(declared, "the named retrieval tool of record declares in the loop");
	assert.equal(declared.parameters.required[0], "topicId", "the loop's declaration is executable — get_topic_messages carries its real parameter schema");
	assert.ok(inf.calls[0].tools.find((t) => t.name === "search_session_messages")?.parameters.properties.query, "search_session_messages carries its real parameter schema");
	assert.ok(inf.calls[0].tools.find((t) => t.name === "get_session_messages"), "get_session_messages carries its real parameter schema");

	// The driving turn executed the tool against the agent's own stream.
	assert.deepEqual(seenToolCalls.map((e) => e.tool), ["get_topic_messages"]);
	assert.equal(seenToolCalls[0].ok, true);
	const outcome = JSON.parse(seenToolCalls[0].entry.text);
	assert.equal(outcome.result.topic.id, topic.id, "the tool resolved the topic by its [id]");
	assert.ok(outcome.result.messages.some((m) => m.text.includes("sage green paint")), "the tool pulled the topic's full messages from the store");
	assert.ok(inf.calls.some((c) => c.messages.some((m) => m.role === "tool" && m.content.includes("sage green paint"))), "the tool result re-entered the turn's context");
	// The composed answer reflects the pulled data chain — the answer's
	// words ride the tool's result, never a single-inference guess.
	assert.match(turn.text, /sage green/, "the loop continued to a composed answer carrying the pulled fact");

	// The family executes with NO registry, NO authority resolver, NO audit.
	assert.equal(runtime.tools, null, "the runtime carries no tool registry here");
	assert.equal(runtime.authority, null, "no authority resolver — memory tools never resolve member-derived authority");
	assert.deepEqual(runtime.refusals().filter((r) => r.kind === "tool"), [], "no registry-tool traffic for the memory family");
});

test("ac-5: manage_topic_memory driven with the guards live — rejection, persistence across cycles and restarts, no agent un-retire", async () => {
	const backend = new MapBackend();
	const runtime = buildRuntime({ inference: inferenceDouble().provider, backend });
	const entity = runtime.agentFor("alice");
	const topic = await entity.topics.ensure("weekend");

	// Driving promote: lands the carried state.
	const promote = await entity.engine.executeMemoryTool("manage_topic_memory", { action: "promote", topicId: topic.id }, { session: SESSION_DEFAULT });
	assert.deepEqual((await entity.topics.byName("weekend")).keepInMemory, true);
	assert.equal(promote.actor, "agent", "the promote lands an attributed record");

	// The member then takes BOTH manual positions; agent curation refuses.
	await entity.memberCurate({ action: "set-down", topic: "weekend" });
	const demote = await entity.engine
		.executeMemoryTool("manage_topic_memory", { action: "demote", topic: "weekend" }, { session: SESSION_DEFAULT })
		.catch((e) => e.message);
	assert.match(String(demote), /member's own choice of record/, "agent demote refuses against the member's set-down");

	await entity.memberCurate({ action: "remember", topic: "weekend" });
	// A summarization cycle against the manual-set state leaves it intact.
	for (let i = 0; i < 10; i++) {
		await entity.memory.append({ role: "user", text: `turn ${i}`, topic: "weekend" });
		await entity.memory.append({ role: "agent", text: `reply ${i}`, topic: "weekend" });
	}
	await entity.engine.scheduleSummarize({ topic: "weekend", reason: "session-exit" });
	const carried = await entity.topics.byName("weekend");
	assert.deepEqual([carried.keepInMemory, carried.keepInMemoryManuallySet], [true, true], "the member's choice persists across the summarization cycle");

	// Restart over the same store: the guards still hold.
	const revived = buildRuntime({ inference: inferenceDouble().provider, backend }).agentFor("alice");
	await assert.rejects(() => revived.agentCurate({ action: "set-down", topic: "weekend" }), /member's own choice/, "the guard survives restart");

	// The ask-first deprecation: the agent can only record the ASK; only the
	// member's retire lands it. No agent path un-retires.
	const ask = await revived.engine.executeMemoryTool("manage_topic_memory", { action: "deprecate", topic: "weekend" }, { session: SESSION_DEFAULT });
	assert.equal(ask.pending, true, "the agent's deprecate records the pending ask");
	const again = buildRuntime({ inference: inferenceDouble().provider, backend }).agentFor("alice");
	const unRetire = await again.engine
		.executeMemoryTool("manage_topic_memory", { action: "un-retire", topic: "weekend" }, { session: SESSION_DEFAULT })
		.catch((e) => e.message);
	assert.match(String(unRetire), /Only the member can return a retired topic/, "no agent un-retirement path exists");
	await again.memberRetire({ topic: "weekend" });
	const retiredNow = await again.topics.byName("weekend");
	assert.deepEqual([retiredNow.deprecated, retiredNow.deprecatedManuallySet, retiredNow.pendingDeprecation], [true, true, false], "the member's confirm lands the retirement and clears the pending ask");
});

test("ac-6: notes and important_info stay agent-side stream operations — never registry, delegation, or audit traffic", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider });
	const entity = runtime.agentFor("alice");
	await entity.sessions.create({ id: SESSION_DEFAULT });
	await entity.sessions.setActiveTopic(SESSION_DEFAULT, "weekend");
	const topic = await entity.topics.ensure("weekend");

	// The family executes with no registry and no authority resolver wired.
	assert.equal(runtime.tools, null);
	assert.equal(runtime.authority, null);

	const setNote = await entity.engine.executeMemoryTool("notes", { mode: "set", topicId: topic.id, text: "check the paint shade Saturday" }, { session: SESSION_DEFAULT });
	const readNotes = await entity.engine.executeMemoryTool("notes", { mode: "read", topicId: topic.id }, { session: SESSION_DEFAULT });
	assert.deepEqual(readNotes.notes.map((n) => n.text), ["check the paint shade Saturday"], "topic-scoped working context reads back");
	const updated = await entity.engine.executeMemoryTool("notes", { mode: "update", topicId: topic.id, noteId: setNote.set.id, text: "sage green confirmed" }, { session: SESSION_DEFAULT });
	assert.equal(updated.updated.text, "sage green confirmed", "update rewrites one note");

	await entity.engine.executeMemoryTool("important_info", { mode: "set", key: "dad-coffee", value: "two sugars, oat milk" }, { session: SESSION_DEFAULT });
	const gotFact = await entity.engine.executeMemoryTool("important_info", { mode: "get", key: "dad-coffee" }, { session: SESSION_DEFAULT });
	assert.equal(gotFact.fact.value, "two sugars, oat milk", "durable key-value reads");
	const listFacts = await entity.engine.executeMemoryTool("important_info", { mode: "list" }, { session: SESSION_DEFAULT });
	assert.deepEqual(listFacts.facts.map((f) => f.key), ["dad-coffee"], "list shows what the agent holds");

	// The driving turn's memory-tool calls never touch the registry,
	// delegation checks, or audit machinery.
	const seen = [];
	await entity.runTurn({ text: "recall the paint note", onTool: (e) => seen.push(e) });
	assert.deepEqual(seen, [], "a plain turn drives no tools here");
	assert.deepEqual(runtime.refusals().filter((r) => r.kind === "tool"), [], "no registry-tool traffic anywhere");
	assert.ok(runtime.refusals().every((r) => r.kind !== "delegation"), "no delegation machinery engaged");
});

test("ac-7: bounded active-window assembly — FIFO window in full, prior topics as summaries, the prefix never raw history", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider, windowSize: 6 });
	const entity = runtime.agentFor("alice");
	await entity.sessions.create({ id: SESSION_DEFAULT });

	for (let i = 0; i < 5; i++) await entity.memory.append({ role: "user", text: `old chore message ${i}`, topic: "old chores", session: SESSION_DEFAULT });
	for (let i = 0; i < 3; i++) await entity.memory.append({ role: "user", text: `weekend exchange ${i}`, topic: "weekend", session: SESSION_DEFAULT });
	const priorTopic = await entity.topics.ensure("old chores");
	await entity.topics.ensure("weekend");
	await entity.sessions.setActiveTopic(SESSION_DEFAULT, "weekend");

	const turn = await entity.runTurn({ text: "carry on", session: SESSION_DEFAULT });
	const call = inf.calls.find((c) => c.messages.some((m) => m.content === "carry on"));
	const system = call.messages[0].content;
	const chatRows = call.messages.slice(1).map((m) => m.content);
	assert.ok(turn.text, "the turn settles");

	// The trailing window rides in full; the FIFO truncation dropped the
	// earliest rows (8 seeded + 1 new user = 9 at assembly; window 6).
	for (const mustRide of ["old chore message 4", "old chore message 3", "weekend exchange 2"]) {
		assert.ok(chatRows.includes(mustRide), `the trailing window carries ${JSON.stringify(mustRide)} in full`);
	}
	assert.equal(chatRows.includes("old chore message 0"), false, "the earliest prefix row is truncated — raw full history never rides");
	assert.ok(system.includes(`[${priorTopic.id}]`), "the prior topic's id stays in the assembly for lookup");
	assert.ok(system.includes("[Memory]"), "the assembly carries the [Memory] section");

	// The one store keeps every word full-fidelity and retrievable.
	const everything = await entity.memory.bySession(SESSION_DEFAULT);
	assert.equal(everything.length, 10, "append-only store: the 8 seeded rows plus the turn's user and settled answer — the truncated prefix is never deleted");
	const pulled = await entity.engine.executeMemoryTool("get_topic_messages", { topicId: priorTopic.id }, { session: SESSION_DEFAULT });
	assert.ok(pulled.messages.some((m) => m.text === "old chore message 0"), "the truncated prefix stays retrievable by the topic's id");
});

test("ac-8: curation change invalidates the carry cache — the next turn re-fetches fresh, a stale-cache turn is a failed contract", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider });
	const entity = runtime.agentFor("alice");
	await entity.sessions.create({ id: "first" });
	await entity.sessions.setActiveTopic("first", "weekend");

	const topic = await entity.topics.ensure("weekend");
	await entity.topics.setFields(topic.id, { title: "Weekend Plans", summary: "Shed repainting." });
	await entity.memberCurate({ action: "remember", topic: "weekend" });
	const cached = await entity.engine.carryRide();
	assert.ok(cached.lines.some((l) => l.includes("Weekend Plans")), "the promoted topic rides while cached");
	assert.equal(cached.scope.split(":").length, 3, "the cache scope of record is agentId:userId:orgId");

	// Turn 1 rides the section; the cache stays warm with unchanged curation
	// (the same computed object, never recomputed).
	await entity.runTurn({ text: "hello", session: "first" });
	const sameCache = await entity.engine.carryRide();
	assert.equal(sameCache, cached, "unchanged curation keeps the cache warm — the same computed ride");

	// THE STATE CHANGE: the member retires the topic — the cache invalidates
	// and the next read re-fetches fresh carry-forward.
	await entity.memberCurate({ action: "retire", topic: "weekend" });
	const refreshed = await entity.engine.carryRide();
	assert.notEqual(refreshed, cached, "the curation write invalidated the cache — the ride recomputed");
	assert.ok(refreshed.lines.some((l) => l.includes("[DEPRECATED]") && l.includes("Weekend Plans")), "the retired topic's new state rides");
	assert.equal(refreshed.lines.some((l) => l.includes("Shed repainting.")), false, "no stale summary riding after the state change");

	// And the NEXT TURN renders the fresh state, never a stale one.
	await entity.sessions.create({ id: "second" });
	await entity.sessions.setActiveTopic("second", "everyday");
	await entity.runTurn({ text: "new turn after the change", session: "second" });
	const laterCall = inf.calls.find((c) => c.messages.some((m) => m.content === "new turn after the change"));
	const ride = laterCall.messages[0].content.split("\n").filter((l) => l.startsWith("- ["));
	assert.ok(ride.some((l) => l.includes("[DEPRECATED]") && l.includes("Weekend Plans") && !l.includes("Shed repainting.")), "the fresh carry-forward rides the new state — no stale-cache turn");
});

// PORCH-272: the bounded-prefix law of record — the remembered set's
// promoted summaries compose under a budget, FIFO truncation with the
// topicIds retained for lookup.
test("PORCH-272 ac-1: the remembered set's carried rows truncate FIFO under the carry budget — ids retained, the all-topics ride cannot occur", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider, carryBudgetChars: 400 });
	const entity = runtime.agentFor("alice");

	// Six promoted topics, each carrying a real summary of uniform ~190-char
	// size: several rows together cost more than the 400-char budget, so the
	// fill-from-newest pass must leave the oldest topics' summaries out of
	// the prefix.
	const names = [];
	for (let i = 0; i < 6; i++) {
		const topic = await entity.topics.ensure(`carry budget topic ${i}`);
		await entity.topics.setFields(topic.id, { summary: `Stored summary of carry budget topic ${i}. ` + "This stored summary paragraph exists to cost real characters in the prefix. ".repeat(2) });
		names.push(topic.name);
	}
	for (const name of names) await entity.memory.curate({ action: "remember", topic: name, actor: "member" });

	// The direct ride: FIFO truncation, ids retained.
	const ride = await entity.engine.carryRide();
	const fullRows = ride.lines.filter((l) => l.startsWith("- [") && l.includes(" — ") && !l.includes("(no summary yet)") && !l.includes("[DEPRECATED]"));
	const idOnlyRows = ride.lines.filter((l) => l.startsWith("- [") && !l.includes(" — "));
	assert.ok(ride.lines.some((l) => l.includes("sit beyond the summary carry budget")), "the honest beyond-budget line composes");
	assert.ok(idOnlyRows.length > 0, "the truncated topics ride by id");
	assert.ok(fullRows.length > 0, "the newest summaries still ride in full");
	// FIFO: only the OLDEST topics truncate. Every id-only (truncated)
	// topic must be older than every carried (full-row) topic.
	const oldestKeptSeq = Math.min(...fullRows.map((l) => Number(l.match(/\[t(\d+)-/)[1])));
	for (const idRow of idOnlyRows) {
		const seq = Number(idRow.match(/\[t(\d+)-/)[1]);
		assert.ok(seq < oldestKeptSeq, `truncated topic t${seq} is older than every carried topic (FIFO, never an arbitrary drop)`);
	}
	// The driving turn composes the bounded prefix: the newest summary rides,
	// the OLDEST promoted summary rides NOWHERE — the all-topics-unbounded
	// composition cannot occur.
	const topics = await entity.topics.list();
	const oldest = topics.find((t) => t.name === names[0]);
	const newest = topics.find((t) => t.name === names[5]);
	await entity.sessions.create({ id: "budget-turn" });
	await entity.sessions.setActiveTopic("budget-turn", "the active topic");
	await entity.memory.append({ role: "user", text: "what do you remember?", topic: "the active topic", session: "budget-turn" });
	const assembly = await entity.engine.assemble({ session: "budget-turn" });
	const system = assembly.system;
	assert.ok(system.includes(newest.summary.slice(0, 40)), "the newest promoted summary still rides the composed prefix");
	assert.equal(system.includes(oldest.summary.slice(0, 40)), false, "the oldest promoted summary truncates FIFO out of the composed prefix");
	assert.ok(system.includes(`[${oldest.id}]`), "the truncated topic's id stays in the prefix for lookup");
});

test("PORCH-272 ac-2: the truncation is assembly-side — the store keeps every word, the ids stay retrievable, the summaries change nowhere", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider, carryBudgetChars: 300 });
	const entity = runtime.agentFor("alice");

	// Four promoted topics, each with stored entries a retrieval may pull.
	const topics = [];
	for (let i = 0; i < 4; i++) {
		const topic = await entity.topics.ensure(`assembly side topic ${i}`);
		await entity.topics.setFields(topic.id, { summary: `Stored summary of assembly side topic ${i}. ` + "This paragraph gives the row real cost. ".repeat(2) });
		for (let j = 0; j < 3; j++) await entity.memory.append({ role: "user", text: `${topic.name}: stored word ${j}`, topic: topic.name, session: SESSION_DEFAULT });
		topics.push(topic);
	}
	for (const topic of topics) await entity.memory.curate({ action: "remember", topic: topic.name, actor: "member" });

	// The pre-composition snapshot of record: every topic record and the
	// whole memory stream, exact JSON.
	const storeBefore = JSON.stringify(await entity.topics.list());
	const streamBefore = JSON.stringify(await entity.memory.bySession(SESSION_DEFAULT));

	const assembly = await entity.engine.assemble({ session: SESSION_DEFAULT });
	const system = assembly.system;

	// The store is untouched: identical JSON, word for word.
	assert.equal(JSON.stringify(await entity.topics.list()), storeBefore, "the topic records — summaries included — are byte-identical through the truncated composition");
	assert.equal(JSON.stringify(await entity.memory.bySession(SESSION_DEFAULT)), streamBefore, "the memory stream is byte-identical through the truncated composition");

	// Every truncated topic keeps its id in the prefix, and the id resolves
	// the topic's stored words on demand.
	const truncated = topics.filter((t) => !system.includes(t.summary.slice(0, 40)));
	assert.ok(truncated.length > 0, "the small budget truncates the older summaries");
	for (const topic of truncated) {
		assert.ok(system.includes(`[${topic.id}]`), `the truncated topic ${topic.id} keeps its id in the prefix`);
		const pulled = await entity.engine.executeMemoryTool("get_topic_messages", { topicId: topic.id }, { session: SESSION_DEFAULT });
		assert.ok(pulled.messages.some((m) => m.text === `${topic.name}: stored word 0`), `the truncated summary's topic stays retrievable by id (get_topic_messages)`);
	}
});

test("PORCH-269: the keep-in-memory analysis decides per topic — durable promotes, transient lands not-remembered, the member's guards win", async () => {
	const inf = inferenceDouble();
	inf.state.keepVerdicts = { "family trip": "yes", "printer reset": "no", chores: "yes", "chat log": "" };
	const runtime = buildRuntime({ inference: inf.provider });
	const entity = runtime.agentFor("alice");

	// A mixed-topic store: one durable topic, one one-off topic, and one
	// the member already demoted by hand.
	for (let i = 0; i < 5; i++) await entity.memory.append({ role: "user", text: `trip planning note ${i}`, topic: "family trip", session: SESSION_DEFAULT });
	for (let i = 0; i < 5; i++) await entity.memory.append({ role: "user", text: `printer reset step ${i}`, topic: "printer reset", session: SESSION_DEFAULT });
	for (let i = 0; i < 5; i++) await entity.memory.append({ role: "user", text: `chore number ${i}`, topic: "chores", session: SESSION_DEFAULT });
	for (let i = 0; i < 5; i++) await entity.memory.append({ role: "user", text: `chat line ${i}`, topic: "chat log", session: SESSION_DEFAULT });
	await entity.memberCurate({ action: "set-down", topic: "chores" });
	const before = (await entity.memory.all()).filter((e) => e.role !== "curation").map((e) => [e.id, e.role, e.text]);

	// The summarization pass runs the analysis per topic and lands each verdict.
	await entity.engine.scheduleSummarize({ topic: "family trip", reason: "session-exit" });
	await entity.engine.scheduleSummarize({ topic: "printer reset", reason: "session-exit" });
	await entity.engine.scheduleSummarize({ topic: "chores", reason: "session-exit" });
	await entity.engine.scheduleSummarize({ topic: "chat log", reason: "session-exit" });

	const durable = await entity.topics.byName("family trip");
	assert.deepEqual([durable.keepInMemory, durable.keepInMemoryManuallySet], [true, false], "the durably-useful topic promoted");
	const transient = await entity.topics.byName("printer reset");
	assert.deepEqual([transient.keepInMemory, transient.keepInMemoryManuallySet], [false, false], "the one-off topic landed not-remembered");
	const unanswered = await entity.topics.byName("chat log");
	assert.deepEqual([unanswered.keepInMemory, unanswered.keepInMemoryManuallySet], [false, false], "a no-verdict response never moves the flag of record");
	assert.ok(unanswered.title, "the no-verdict topic's summarization still landed its title");
	const guarded = await entity.topics.byName("chores");
	assert.deepEqual([guarded.keepInMemory, guarded.keepInMemoryManuallySet], [false, true], "the member's demote held through the analysis write");
	assert.ok(runtime.refusals().some((r) => r.kind === "curation" && r.topic === "chores"), "the guard trailed its refusal on the touched topic");

	// ac-2 regression: the all-topics-promoted state fails.
	const topics = await Promise.all(["family trip", "printer reset", "chores", "chat log"].map((t) => entity.topics.byName(t)));
	assert.ok(topics.some((t) => t.keepInMemory === false), "not every topic lands keepInMemory=true");

	// Store byte-identity: every pre-existing row untouched — the store
	// carries only the appended curation records and the topics' own
	// summarization fields.
	const after = await entity.memory.all();
	assert.ok(
		before.every(([id, role, text]) => {
			const row = after.find((e) => e.id === id);
			return row && row.role === role && row.text === text;
		}),
		"the store is byte-identical apart from the appended curation records",
	);
	assert.ok(after.some((e) => e.role === "curation" && e.actor === "agent" && e.action === "remember" && e.topic === "family trip"), "the promote landing carries its attributed record");
	assert.ok(after.some((e) => e.role === "curation" && e.actor === "agent" && e.action === "set-down" && e.topic === "printer reset"), "the not-remembered landing carries its attributed record");
	assert.ok(!after.some((e) => e.role === "curation" && e.actor === "agent" && e.topic === "chores"), "the guarded topic carries no agent curation record — nothing wrote");
});

// ——— PORCH-279 (pair 13, the image-memory law): the notes seam ———

test("PORCH-279: the active topic's notes ride the standing context as the [Notes] block — later turns recall from the notes record", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider });
	const entity = runtime.agentFor("alice");

	await entity.engine.executeMemoryTool("notes", { mode: "set", text: "Image library.png (photos/library.png): two people on a couch holding a prince-of-peace embroidery hoop." }, { session: SESSION_DEFAULT });
	await entity.engine.executeMemoryTool("notes", { mode: "set", text: "Image Studio.png: the family dog asleep on the rug." }, { session: SESSION_DEFAULT });

	const assembly = await entity.engine.assemble({ session: SESSION_DEFAULT });
	assert.match(assembly.system, /\[Notes\]/, "the notes ride composes its own block");
	assert.match(assembly.system, /Image library\.png \(photos\/library\.png\): two people on a couch holding a prince-of-peace embroidery hoop\./);
	assert.match(assembly.system, /Image Studio\.png: the family dog asleep on the rug\./);
	assert.doesNotMatch(assembly.system, /cGhvdG8=/, "no base64 pixel payload rides the prefix — the notes are text only");

	// Copy-only: the store's note records never change to fit.
	const rows = (await entity.engine.executeMemoryTool("notes", { mode: "read" }, { session: SESSION_DEFAULT })).notes;
	assert.equal(rows.length, 2);
	assert.equal(rows.at(-1).text, "Image Studio.png: the family dog asleep on the rug.");
});

test("PORCH-279: the notes ride sits inside its budget — the oldest notes truncate FIFO out of the prefix with the honest line, a single note always rides", async () => {
	const inf = inferenceDouble();
	const runtime = buildRuntime({ inference: inf.provider, notesRideBudgetChars: 120 });
	const entity = runtime.agentFor("alice");

	for (const text of ["early note about the paint shade", "middle note about the shed", "the newest image note — the couch photo showed two people sitting on the couch holding a prince-of-peace embroidery hoop with a small manger scene stitched in gold thread"]) {
		await entity.engine.executeMemoryTool("notes", { mode: "set", text }, { session: SESSION_DEFAULT });
	}

	const assembly = await entity.engine.assemble({ session: SESSION_DEFAULT });
	assert.match(assembly.system, /stitched in gold thread/, "the newest note always rides, however big it is");
	assert.match(assembly.system, /Older notes \(2\) sit beyond the notes ride budget/, "the overflow lands the honest line");
	assert.doesNotMatch(assembly.system, /early note about the paint shade/, "the oldest note truncates FIFO out of the prefix");
	assert.doesNotMatch(assembly.system, /middle note about the shed/, "the pushed-out middle note truncates too");

	// The truncation is assembly-side only: the notes tool still reads them all in full.
	const rows = (await entity.engine.executeMemoryTool("notes", { mode: "read" }, { session: SESSION_DEFAULT })).notes;
	assert.equal(rows.length, 3);

	// A single note rides even when it alone exceeds the budget.
	const solo = buildRuntime({ inference: inferenceDouble().provider, notesRideBudgetChars: 10 });
	const soloEntity = solo.agentFor("alice");
	await soloEntity.engine.executeMemoryTool("notes", { mode: "set", text: "one very long image note that alone exceeds a tiny budget" }, { session: SESSION_DEFAULT });
	const soloAssembly = await soloEntity.engine.assemble({ session: SESSION_DEFAULT });
	assert.match(soloAssembly.system, /one very long image note that alone exceeds a tiny budget/, "a single note never empties the notes ride to zero");
});

test("PORCH-279: the notes seam refuses pixel payloads — zero base64 bytes ride any note record (set and update)", async () => {
	const runtime = buildRuntime({ inference: inferenceDouble().provider });
	const entity = runtime.agentFor("alice");
	const blob = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=".replace("=", "").repeat(30);

	await assert.rejects(
		() => entity.engine.executeMemoryTool("notes", { mode: "set", text: `saw this: ${blob}` }, { session: SESSION_DEFAULT }),
		/notes: a note records text, never pixel bytes/,
	);

	const ok = await entity.engine.executeMemoryTool("notes", { mode: "set", text: "Image IMG_1609.jpeg: two people on a couch with an embroidery hoop." }, { session: SESSION_DEFAULT });
	await assert.rejects(
		() => entity.engine.executeMemoryTool("notes", { mode: "update", noteId: ok.set.id, text: blob }, { session: SESSION_DEFAULT }),
		TypeError,
		"the update write is guarded the same way",
	);

	const rows = (await entity.engine.executeMemoryTool("notes", { mode: "read" }, { session: SESSION_DEFAULT })).notes;
	assert.equal(rows.length, 1, "only the honest text note is on record");
	assert.doesNotMatch(rows[0].text, /QUJDREVGRw==/);
});

// PORCH-315 (pair of record: Brian's live request — "the agent needs to be
// able to search messages from another session"): the cross-conversation
// recall search. One substring pass over the member's own ENTIRE stream —
// every conversation, not just the acting one — each matched conversation
// carrying its id of record and label, each topic group its [topicId], so a
// follow-up session-scope read pulls the thread in full.
test("PORCH-315: search_conversations recalls across every conversation the agent holds — conversation and topic identity, member-own-store-only, the honest empty, and the audit row", async () => {
	const backend = new MapBackend();
	const runtime = buildRuntime({ inference: inferenceDouble().provider, backend });
	const entity = runtime.agentFor("alice");

	// Two conversations, two members: the doorknob thread in an older
	// conversation and a live turn in the acting one.
	const older = await entity.sessions.create({ id: "s000008-87867819", label: "The doorknob hunt" });
	await entity.memory.append({ role: "user", text: "can you figure out the doorknob lock?", topic: "doorknob", session: older.id });
	await entity.memory.append({ role: "agent", text: "the doorknob spindle needs a screwdriver and a new spring", topic: "doorknob", session: older.id });
	await entity.memory.append({ role: "user", text: "unrelated chatter in the same thread", topic: "doorknob", session: older.id });
	const active = await entity.sessions.create({ id: "s000009-11111111", label: "Today" });
	await entity.memory.append({ role: "user", text: "what was that doorknob finding again?", topic: "recall", session: active.id });

	// The declared set carries the tool with its real parameter schema.
	const descriptors = memoryToolDescriptors();
	const declared = descriptors.find((t) => t.name === "search_conversations");
	assert.ok(declared, "the cross-conversation search declares in the loop's named memory family");
	assert.deepEqual(declared.parameters.required, ["query"], "the declaration is executable — a real parameter schema");
	assert.ok(descriptors.some((t) => t.name === "search_session_messages"), "the session-scoped primitive stays beside it");

	const search = await entity.engine.executeMemoryTool("search_conversations", { query: "doorknob" }, { session: active.id });

	// Both conversations surface, recent-first, each carrying its identity,
	// including the label the member gave the other conversation.
	assert.equal(search.total, 3, "a curation-exempt, exact-substring count across BOTH conversations");
	assert.deepEqual(search.conversations.map((c) => [c.sessionId, c.label, c.current]), [
		["s000009-11111111", "Today", true],
		["s000008-87867819", "The doorknob hunt", false],
	], "each match cites its source conversation and the member's label for it");
	const olderGroup = search.conversations[1];
	assert.equal(olderGroup.topics[0].topic, "doorknob", "the topic identity rides");
	assert.ok(olderGroup.topics[0].topicId, "the topic group carries its [topicId] for a follow-up topic read");
	assert.ok(olderGroup.topics[0].matches.some((m) => m.text === "the doorknob spindle needs a screwdriver and a new spring"), "the recalled finding surfaces verbatim");

	// The actor's label lands beside the recall: the acting conversation is
	// marked, so the member knows where the turn is happening.
	assert.equal(search.conversations[0].current, true);

	// The member can open the real source: the returned session id drives
	// the existing session-scope read, full thread, and the returned
	// topicId drives the topic-family read.
	const thread = await entity.engine.executeMemoryTool("get_session_messages", { sessionId: search.conversations[1].sessionId }, { session: active.id });
	assert.ok(thread.topics.some((t) => t.messages.some((m) => m.text.includes("screwdriver"))), "the follow-up session-scope recall opens the matched conversation");
	const topicPull = await entity.engine.executeMemoryTool("get_topic_messages", { topicId: olderGroup.topics[0].topicId }, { session: active.id });
	assert.ok(topicPull.messages.length >= 3, "the follow-up topic read opens the matched thread");

	// The audit row of record: exactly one member-scoped row per call, with
	// agent attribution inside the member's own store — zero egress.
	await entity.engine.executeMemoryTool("search_conversations", { query: "doorknob" }, { session: active.id });
	const rows = await entity.sessions.auditSearches();
	assert.equal(rows.length, 2, "one audit row per call, nothing invented on repeat");
	for (const row of rows) {
		assert.equal(row.attributedTo, "agent-runtime", "the row carries agent attribution");
		assert.equal(row.conversation, "s000009-11111111", "the row names the acting conversation");
		assert.equal(row.query, "doorknob");
		assert.equal(row.matched, 3, "the row records the recall's yield");
		assert.ok(typeof row.at === "string" && row.id.startsWith("search-"), "the row is a structured, timestamped record");
	}

	// Another member's conversation never appears on ANY path: bob's own
	// store carries nothing of alice's — his search reads his own stream.
	const bob = runtime.agentFor("bob");
	await bob.memory.append({ role: "user", text: "my own unrelated line", topic: "private", session: "s-own" });
	const bobSearch = await bob.engine.executeMemoryTool("search_conversations", { query: "doorknob" }, { session: "s-own" });
	assert.equal(bobSearch.total, 0, "another member's conversations never surface on any path");
	assert.deepEqual(bobSearch.conversations, []);

	// The honest empty: nothing on record matches, nothing is composed —
	// and the audit row still lands.
	const empty = await entity.engine.executeMemoryTool("search_conversations", { query: "quantum entanglement" }, { session: active.id });
	assert.deepEqual(empty.conversations, [], "an honest empty result");
	assert.equal(empty.total, 0);
	assert.equal((await entity.sessions.auditSearches()).length, 3, "the empty search lands its own audit row");
});
