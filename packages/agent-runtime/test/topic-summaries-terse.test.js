// topic-summaries-terse.test.js — PORCH-271: topic summaries render as
// full diagnostic narratives, not terse descriptions. Brian's live-use
// example (a multi-paragraph run-on diagnostic narrative — a
// todo-backbone probe story with tool-log flavor, model-switch threads,
// and §-symbol artifacts — riding as one topic's description) is the
// pinned regression fixture. The summary of record is a terse topical
// description: subject, verdict, open threads — and every summary riding
// standing context composes within the configured, builder-tunable bound.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, SESSION_DEFAULT } from "../src/index.js";

/** The engine's default summary bound of record. */
const BOUND = 400;

/** A runtime with the engine's timings made deterministic for tests. */
function buildRuntime({ inference, windowSize = 60, floor = 5, driftBatchSize = 5, summarizeDebounceMs = 0, summaryCarryMaxChars = BOUND } = {}) {
	return new AgentRuntime({
		inference,
		engine: { windowSize, floor, driftBatchSize, summarizeDebounceMs, ...(summaryCarryMaxChars !== BOUND ? { summaryCarryMaxChars } : {}) },
	});
}

/**
 * Brian's example as the pinned regression fixture: the run-on diagnostic
 * narrative the summarizer used to land verbatim as a topic's summary.
 */
const NARRATIVE_RESPONSE =
	"TITLE: Todo Backbone Probe\n" +
	"SUMMARY: § the member opened a probe of the todo backbone this morning. § the first round called job_read — executed — and the jobs list came back with the 41 rows so that thread is closed for now. § " +
	"then the model was switched mid-topic and the narration has carried both threads since, the glm-4 leg and the glm-5 leg, § because the answers kept diverging on the second probe round and the tool log shows todo_add fired twice (executed) before the drift check ran. § " +
	"the remaining rounds walked the backbone again: jobs read, one todo added, the backbone re-read, and the summary of the round kept appending each probe's narration in line so the carry-forward could replay every step later. § " +
	"the open threads are whether the duplicated todo_add rows were the double-submit defect or the retry path, whether the 41-row read should page, and whether the model switch itself was a profile assignment change or a transport fallback — none of the three closed by the end of the transcript.\n" +
	"KEEP: yes";

function narrativeInference() {
	const calls = [];
	const provider = {
		name: "stub",
		providerClass: "local-server",
		complete: async (call) => {
			calls.push(call);
			const system = call.messages?.[0]?.content ?? "";
			if (system.startsWith("You write a topic's title and running summary")) return { text: NARRATIVE_RESPONSE };
			if (system.startsWith("You are a conversation topic drift detector.")) return { text: '{"verdict": "continue"}' };
			return { text: "settled answer" };
		},
	};
	return { calls, provider };
}

test("ac-1: the summarizer lands a terse topical description, never the run-on diagnostic narrative (Brian example pinned)", async () => {
	const inf = narrativeInference();
	const runtime = buildRuntime({ inference: inf.provider });
	const entity = runtime.agentFor("alice");
	for (let i = 0; i < 8; i++) {
		await entity.memory.append({ role: "user", text: `probe turn ${i}`, topic: "todo backbone probe" });
		await entity.memory.append({ role: "agent", text: `probe reply ${i} — § narration flavor`, topic: "todo backbone probe" });
	}
	await entity.engine.scheduleSummarize({ topic: "todo backbone probe", reason: "session-exit" });

	// The pin: the summarizer law of record demands the terse contract.
	const law = inf.calls.find((c) => (c.messages[0]?.content ?? "").startsWith("You write a topic's title")).messages[0].content;
	assert.match(law, /two to four short plain-language sentences/, "the law pins the terse sentence budget");
	assert.match(law, /what the topic is about, where it stands now, and what is still open/, "the law pins subject, verdict, open threads");
	assert.match(law, /never a running narration of the exchanges, never tool-by-tool detail/, "the law retires the tool-log narration flavor");

	// The landed summary of record collapses to bound scale, never the
	// narrative the fixture replays.
	const landed = await entity.topics.byName("todo backbone probe");
	assert.ok(landed.summary.length <= BOUND + 1, `the landed summary collapses to bound scale (got ${landed.summary.length} chars)`);
	assert.ok(landed.summary.length < NARRATIVE_RESPONSE.length, "the stored summary is not the verbatim narrative");
});

test("ac-2: every carry-forward summary composes within the short bound — copies only, the store byte-identical", async () => {
	const inf = narrativeInference();
	const runtime = buildRuntime({ inference: inf.provider });
	const entity = runtime.agentFor("alice");

	const longSummary = `${"The member has been walking the household todo backbone across several probe rounds. ".repeat(14)}`; // ~1000 chars
	const remembered = await entity.topics.ensure("weekend");
	await entity.topics.setFields(remembered.id, { title: "Weekend Plans", summary: longSummary });
	await entity.memory.curate({ action: "remember", topic: "weekend", actor: "member" });

	// The carry-forward path (cross-session remembered topics).
	const carryAssembled = await entity.engine.assemble({ session: "fresh-one" });
	const carryLine = carryAssembled.system.split("\n").find((l) => l.startsWith("- [") && l.includes("Weekend Plans"));
	assert.ok(carryLine, "the remembered topic rides the [Memory] section");
	const carrySegment = carryLine.split(" — ").slice(1).join(" — ");
	assert.ok(carrySegment.length <= BOUND + 1, `the carry-forward summary composes within the bound (got ${carrySegment.length} chars)`);
	assert.ok(carrySegment.endsWith("…"), "an over-bound summary truncates at the marker, never spills the whole narrative");

	// The session-prior path rides the same bound.
	await entity.sessions.create({ id: SESSION_DEFAULT });
	await entity.sessions.setActiveTopic(SESSION_DEFAULT, "the new chat");
	await entity.memory.append({ role: "user", text: "earlier chat row", topic: "weekend", session: SESSION_DEFAULT });
	await entity.sessions.setActiveTopic(SESSION_DEFAULT, "the current chat");
	await entity.memory.append({ role: "user", text: "current chat row", topic: "the current chat", session: SESSION_DEFAULT });
	const priorAssembled = await entity.engine.assemble({ session: SESSION_DEFAULT });
	const priorLine = priorAssembled.system.split("\n").find((l) => l.startsWith("- [") && l.includes("Weekend Plans"));
	assert.ok(priorLine, "the prior topic's summary line rides");
	const priorSegment = priorLine.split(" — ").slice(1).join(" — ");
	assert.ok(priorSegment.length <= BOUND + 1, `the session-prior summary composes within the bound (got ${priorSegment.length} chars)`);

	// The clamp is a composition copy: the stored record stays byte-identical.
	const stored = await entity.topics.byName("weekend");
	assert.equal(stored.summary, longSummary, "the store's summary record is never rewritten by the compose-side clamp");
});

test("ac-2: the bound is builder-tunable — an overridden bound governs generation and composition alike", async () => {
	const inf = narrativeInference();
	const runtime = buildRuntime({ inference: inf.provider, summaryCarryMaxChars: 80 });
	const entity = runtime.agentFor("alice");

	// Generation: the over-bound narrative response lands within the
	// overridden bound, not the default.
	for (let i = 0; i < 8; i++) {
		await entity.memory.append({ role: "user", text: `probe turn ${i}`, topic: "todo backbone probe" });
		await entity.memory.append({ role: "agent", text: `probe reply ${i} — § narration flavor`, topic: "todo backbone probe" });
	}
	await entity.engine.scheduleSummarize({ topic: "todo backbone probe", reason: "session-exit" });
	const landed = await entity.topics.byName("todo backbone probe");
	assert.ok(landed.summary.length <= 81, `the generated summary honors the overridden bound (got ${landed.summary.length} chars)`);

	// Composition: the same bound governs the carry-forward ride.
	const remembered = await entity.topics.ensure("weekend");
	await entity.topics.setFields(remembered.id, { title: "Weekend Plans", summary: "x".repeat(300) });
	await entity.memory.curate({ action: "remember", topic: "weekend", actor: "member" });
	const assembled = await entity.engine.assemble({ session: "fresh-one" });
	const line = assembled.system.split("\n").find((l) => l.startsWith("- [") && l.includes("Weekend Plans"));
	const segment = line.split(" — ").slice(1).join(" — ");
	assert.ok(segment.length <= 81, `the composed summary honors the overridden bound (got ${segment.length} chars)`);
});
