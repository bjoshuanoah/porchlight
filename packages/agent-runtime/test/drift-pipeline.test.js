// drift-pipeline.test.js — PORCH-183: the four-way drift verdict pipeline
// over the runtime's public surface. The reference engine's pipeline is
// the parity baseline: windowed batch evaluation over the trailing turn
// pairs, the four-way verdict family (fork | tangent | continue |
// regenerate_label), bounded retries with the DISTINCT failure verdict
// (never a fabricated continue), the silent fork with boundary scan-back
// relocating bleed-over rows, the prior topic's regeneration + the new
// topic's continuity carry and first-exchange title, checkpoint audits at
// message milestones, the forced-fork ceiling, and the exit-audit state
// machine. The single-shot STAY-or-DRIFT prompt is retired — a source pin
// asserts its absence.

import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
	AgentRuntime,
	MapBackend,
	SESSION_DEFAULT,
	DRIFT_VERDICTS,
	DRIFT_EVAL_FAILURE_VERDICT,
	DRIFT_BATCH_SIZE,
	DRIFT_EVAL_WINDOW,
	DRIFT_SCAN_BACK_CAP,
	parseDriftVerdict,
	assembleDriftBatch,
	buildDriftPrompt,
	computeRelocation,
	snapRelocationToTurnBoundary,
	nextCheckpointMilestone,
	isCheckpointDue,
} from "../src/index.js";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

/**
 * A scripted provider: every LLM seam the pipeline touches has its own
 * branch; the windowed evaluation replies through its `verdicts` queue in
 * the four-way verdict pipeline's JSON shape.
 */
function scriptedProvider({ verdicts = [], boundary = 0, forkTitle = "Weekend Away", summaryTitle = "Weekend Away" } = {}) {
	const calls = [];
	let evalCall = 0;
	const provider = {
		name: "stub",
		providerClass: "local-server",
		complete: async (call) => {
			calls.push(call);
			const system = call.messages?.[0]?.content ?? "";
			if (system.startsWith("You are a conversation topic drift detector.")) {
				return { text: `{"verdict": "${verdicts[evalCall++] ?? "continue"}"}` };
			}
			if (system.startsWith("You are a conversation topic boundary detector.")) return { text: `{"boundary": ${boundary}}` };
			if (system.startsWith("You are a conversation topic titler.")) return { text: forkTitle };
			if (system.startsWith("You are a whole-topic conversation auditor.")) return { text: '{"outcome": "continue"}' };
			if (system.startsWith("You write a topic's title and running summary")) return { text: `TITLE: ${summaryTitle}\nSUMMARY: Repairs and errands around the house, decided.\nKEEP: yes` };
			return { text: "settled answer", modelId: "stub-model" };
		},
	};
	return { calls, provider };
}

/** A runtime with the pipeline's timings made deterministic for tests. */
function buildRuntime(inference, { backend, driftBatchSize = 1 } = {}) {
	return new AgentRuntime({
		inference,
		...(backend ? { backend } : {}),
		engine: { driftBatchSize, floor: 5, summarizeDebounceMs: 0 },
	});
}

async function seedTurns(entity, topic, session = SESSION_DEFAULT, count = 6) {
	await entity.sessions.create({ id: session });
	for (let i = 0; i < count; i++) {
		await entity.memory.append({ role: "user", text: `${topic} turn ${i}`, topic, session });
		await entity.memory.append({ role: "agent", text: `${topic} reply ${i}`, topic, session });
	}
}

test("the verdict family parses — JSON, checkpoint outcome shape, and the distinct failure verdict", () => {
	assert.deepEqual(DRIFT_VERDICTS, ["fork", "tangent", "continue", "regenerate_label"]);
	for (const verdict of DRIFT_VERDICTS) {
		assert.equal(parseDriftVerdict(`{"verdict": "${verdict}"}`).verdict, verdict, verdict);
		assert.equal(parseDriftVerdict(`{"outcome": "${verdict}"}`).verdict, verdict, `${verdict} via the checkpoint shape`);
	}
	// Prose around the JSON (a reasoning model's wrapper) still parses.
	assert.equal(parseDriftVerdict('thinking... {"verdict": "fork"} — done').verdict, "fork");
	// Unknown verdict → not evaluated, degraded to continue-with-error.
	assert.deepEqual(parseDriftVerdict('{"verdict": "pivot"}'), { verdict: "continue", evaluated: false, error: "unknown-verdict:pivot" });
	assert.equal(parseDriftVerdict("").evaluated, false);
	// The failure verdict is NOT one of the four — a failed evaluation is
	// never a fabricated continue.
	assert.ok(!DRIFT_VERDICTS.includes(DRIFT_EVAL_FAILURE_VERDICT));
});

test("windowed batch evaluation — cadence ≠ window, turn pairs assemble in turn order", () => {
	const rows = [];
	for (let i = 0; i < 25; i++) {
		rows.push({ role: "user", text: `u${i}`, id: `a${i}` });
		rows.push({ role: "agent", text: `a${i}`, id: `b${i}` });
	}
	rows.push({ role: "user", text: "u-unreplied", id: "c1" });
	const turns = assembleDriftBatch({ rows });
	// 25 full pairs + the pending tail = 26 pairs; the trailing window only.
	assert.equal(turns.length, DRIFT_EVAL_WINDOW, `assembleDriftBatch keeps the trailing ${DRIFT_EVAL_WINDOW}`);
	assert.deepEqual(turns[0], { user: "u6", assistant: "a6", incomplete: false });
	// The unreplied tail pair is marked incomplete, never dropped.
	const last = turns[turns.length - 1];
	assert.deepEqual(last, { user: "u-unreplied", assistant: null, incomplete: true });
	// Tool rows are not turn content.
	assert.equal(assembleDriftBatch({ rows: [{ role: "user", text: "q", id: "x" }, { role: "tool", text: "{}", id: "y" }] })[0].assistant, null);
	// The prompt carries the topic title, prior topics, and the last verdict.
	const prompt = buildDriftPrompt({ turns: [{ user: "u", assistant: "a", incomplete: false }], topicTitle: "Baseball", priorTopics: [{ title: "Pumpkin Patch", summary: "Weekend plans" }], lastVerdict: "tangent" });
	assert.match(prompt, /Current topic: Baseball/);
	assert.match(prompt, /Previous topics:\n1\. Pumpkin Patch — Weekend plans/);
	assert.match(prompt, /Previous evaluation verdict \(same topic\): tangent/);
	// The no-empty-topic guards hold.
	assert.deepEqual(computeRelocation({ totalMessages: 4, windowStart: 0, boundary: 4 }), { relocateFromIdx: 3, moveCount: 1 });
	assert.deepEqual(computeRelocation({ totalMessages: 2, windowStart: 0, boundary: 0 }), { relocateFromIdx: 1, moveCount: 1 });
	// The turn-pair snap: the boundary at 2 keeps rows[0..1) — the complete
	// first pair — so no pair splits.
	assert.equal(snapRelocationToTurnBoundary([{ role: "user", text: "a" }, { role: "agent", text: "b" }, { role: "user", text: "c" }], 2), 2);
	// A boundary slicing a user→agent pair walks back so the pair relocates
	// together into the new topic (a user turn whose agent reply is still to
	// come stays whole).
	assert.equal(
		snapRelocationToTurnBoundary(
			[
				{ role: "user", text: "a" },
				{ role: "user", text: "b" },
				{ role: "agent", text: "c" },
				{ role: "user", text: "d" },
			],
			2,
		),
		1,
		"a split pair relocates together",
	);
});

test("ac-1: a fork verdict births the new topic with boundary scan-back relocating the bleed-over rows; the prior topic regenerates from its remaining rows", async () => {
	const script = scriptedProvider({ verdicts: ["fork"], boundary: 0, forkTitle: "Thermostat Plans", summaryTitle: "Weekend Away" });
	const events = [];
	const runtime = buildRuntime(script.provider);
	runtime.onTopicEvent = (event) => events.push(event);
	const entity = runtime.agentFor("m1");
	// A drifted subject bleeding over the prior topic's tail.
	await seedTurns(entity, "weekend", SESSION_DEFAULT, 12);
	await entity.memory.append({ role: "user", text: "also, the thermostat keeps dropping to 60", topic: "weekend", session: SESSION_DEFAULT });
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });

	assert.equal((await entity.sessions.get(SESSION_DEFAULT)).activeTopic, "Thermostat Plans", "the forked topic is the active pointer");
	const weekend = await entity.topics.byName("weekend");
	const thermostat = await entity.topics.byName("Thermostat Plans");
	// The window carried DRIFT_SCAN_BACK_CAP rows; the boundary said 0, and
	// the turn-pair snap keeps the prior topic's kept tail whole — the
	// last complete pair on the boundary side stays with the prior topic.
	assert.equal(weekend.entryCount, 25 - DRIFT_SCAN_BACK_CAP - 1, "the prior topic keeps only its pre-boundary rows");
	assert.equal(thermostat.entryCount, DRIFT_SCAN_BACK_CAP + 1, "the bleed-over rows relocated into the new topic");
	const thermostatRows = (await entity.memory.byTopic("Thermostat Plans")).filter((r) => r.role !== "curation");
	assert.equal(thermostatRows[0].text, "weekend turn 7", "the relocation starts at the snapped scan-back boundary (oldest bleed-over row first)");
	// The kept tail never splits a member→agent pair: it ends with a
	// completed turn.
	const weekendRows = (await entity.memory.byTopic("weekend")).filter((r) => r.role !== "curation");
	assert.equal(weekendRows[weekendRows.length - 1].role, "agent", "the kept tail ends with a completed turn");
	// The prior topic's title + summary regenerated from its remaining rows.
	assert.equal(weekend.title, "Weekend Away", "the prior topic's title regenerated from its remaining rows");
	assert.match(weekend.summary, /Repairs and errands/, "the prior topic's summary regenerated");
	// The verdict and the cadence stamp landed durably on the record.
	assert.equal(weekend.lastDriftVerdict, "fork");
	assert.ok(Number.isInteger(weekend.lastDriftEvalAtTurns), "the cadence stamp recorded the evaluation point");
	// The fork event rode the runtime's topic seam live, first of the trail.
	assert.deepEqual(events[0], { memberId: "m1", type: "fork", session: SESSION_DEFAULT, from: "weekend", to: "Thermostat Plans" });
	assert.ok(events.some((e) => e.type === "label-refresh"), "the regeneration announced live too");
});

test("ac-1: a tangent verdict stays in the topic and is recorded — a known digression is not re-litigated", async () => {
	const script = scriptedProvider({ verdicts: ["tangent"], forkTitle: "Pumpkin Patch", summaryTitle: "Pumpkin Patch" });
	const runtime = buildRuntime(script.provider);
	const entity = runtime.agentFor("m2");
	await seedTurns(entity, "pumpkin patch");
	await entity.memory.append({ role: "user", text: "off on a tangent about tractors (still the pumpkin trip)", topic: "pumpkin patch", session: SESSION_DEFAULT });
	await entity.memory.append({ role: "agent", text: "a fair digression", topic: "pumpkin patch", session: SESSION_DEFAULT });
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });
	const topic = await entity.topics.byName("pumpkin patch");
	assert.equal(topic.lastDriftVerdict, "tangent", "the tangent verdict landed");
	assert.equal(await entity.engine.activeTopicName(SESSION_DEFAULT), "pumpkin patch", "a tangent never forks");
	// The NEXT evaluation's prompt carries the recorded verdict, so the
	// known digression is not re-litigated.
	const before = script.calls.length;
	await entity.memory.append({ role: "user", text: "another turn on the same subject", topic: "pumpkin patch", session: SESSION_DEFAULT });
	await entity.memory.append({ role: "agent", text: "settled answer", topic: "pumpkin patch", session: SESSION_DEFAULT });
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });
	const next = script.calls.slice(before).find((c) => c.messages?.[0]?.content?.startsWith("You are a conversation topic drift detector."));
	assert.ok(next, "the cadence fired a fresh evaluation");
	assert.match(next.messages[1].content, /Previous evaluation verdict \(same topic\): tangent/, "the recorded verdict rides the next prompt");
});

test("ac-1: regenerate_label refreshes the label in place — no fork, live event", async () => {
	const script = scriptedProvider({ verdicts: ["regenerate_label"], summaryTitle: "Shed Repaint Decision" });
	const events = [];
	const runtime = buildRuntime(script.provider);
	runtime.onTopicEvent = (event) => events.push(event);
	const entity = runtime.agentFor("m3");
	await seedTurns(entity, "the shed", SESSION_DEFAULT, 8);
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });
	const topic = await entity.topics.byName("the shed");
	assert.equal(topic.title, "Shed Repaint Decision", "the stale label regenerated in place");
	assert.equal(await entity.engine.activeTopicName(SESSION_DEFAULT), "the shed", "a label refresh never forks");
	assert.equal(topic.lastDriftVerdict, "regenerate_label");
	assert.ok(events.some((e) => e.type === "label-refresh" && e.topic === "the shed"), "the refresh announced live on the topic seam");
});

test("ac-1: unparseable evaluations retry bounded, then land the distinct failure verdict — never a fabricated continue and never a fork", async () => {
	let driftCalls = 0;
	const script = scriptedProvider({});
	script.provider.complete = async (call) => {
		const system = call.messages?.[0]?.content ?? "";
		script.calls.push(call);
		if (system.startsWith("You are a conversation topic drift detector.")) {
			driftCalls += 1;
			return { text: "the model rambled: DRIFT: a thing" };
		}
		return { text: "answer" };
	};
	const runtime = buildRuntime(script.provider);
	const entity = runtime.agentFor("m4");
	await seedTurns(entity, "weekend", SESSION_DEFAULT, 6);
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });
	assert.equal(driftCalls, DRIFT_BATCH_SIZE - DRIFT_BATCH_SIZE + 3, "the evaluation retried to its bound (3 attempts)");
	const topic = await entity.topics.byName("weekend");
	assert.match(String(topic.lastDriftEvalError), /unparseable/, "the machine-readable failure reason landed on the record");
	assert.notEqual(String(topic.lastDriftVerdict), "fork", "a failed evaluation never fabricates a fork");
	assert.equal(await entity.engine.activeTopicName(SESSION_DEFAULT), "weekend", "a failed evaluation never moves the boundary either");
});

test("ac-1: checkpoint audits fire at their milestones and reuse the fork machinery on a fork outcome", async () => {
	const script = scriptedProvider({ forkTitle: "Later Subject", summaryTitle: "Long Topic Final State" });
	const events = [];
	const runtime = buildRuntime(script.provider);
	runtime.onTopicEvent = (event) => events.push(event);
	const entity = runtime.agentFor("m5");
	// The 20-entry milestone (10 user turns x 2 rows).
	await seedTurns(entity, "long-topic", SESSION_DEFAULT, 10);
	assert.equal(isCheckpointDue({ entryCount: 19, checkpointAuditedAt: 0 }), false);
	assert.deepEqual([nextCheckpointMilestone(0), nextCheckpointMilestone(20), nextCheckpointMilestone(60)], [20, 50, 100]);
	assert.equal(isCheckpointDue({ entryCount: 20, checkpointAuditedAt: 0 }), true);
	script.provider.complete = async (call) => {
		const system = call.messages?.[0]?.content ?? "";
		script.calls.push(call);
		if (system.startsWith("You are a whole-topic conversation auditor.")) return { text: '{"outcome": "fork"}' };
		if (system.startsWith("You are a conversation topic titler.")) return { text: "Later Subject" };
		if (system.startsWith("You write a topic's title and running summary")) return { text: "TITLE: Long Topic Final State\nSUMMARY: the arc closed.\nKEEP: yes" };
		return { text: "answer" };
	};
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });
	const topic = await entity.topics.byName("long-topic");
	assert.equal(topic.checkpointAuditedAt, 20, "the milestone recorded under the fork outcome too");
	assert.equal((await entity.sessions.get(SESSION_DEFAULT)).activeTopic, "Later Subject", "the checkpoint fork reused the fork machinery");
});

test("the forced-fork ceiling partitions a runaway topic with zero LLM in the move", async () => {
	let driftCalls = 0;
	const script = scriptedProvider({});
	script.provider.complete = async (call) => {
		const system = call.messages?.[0]?.content ?? "";
		script.calls.push(call);
		if (system.startsWith("You are a conversation topic drift detector.")) {
			driftCalls += 1;
			return { text: '{"verdict": "continue"}' };
		}
		return { text: "answer" };
	};
	const runtime = buildRuntime(script.provider);
	const events = [];
	runtime.onTopicEvent = (event) => events.push(event);
	const entity = runtime.agentFor("m6");
	await seedTurns(entity, "runaway", SESSION_DEFAULT, 55); // 110 entries, above the 100 ceiling
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });
	const active = (await entity.sessions.get(SESSION_DEFAULT)).activeTopic;
	assert.notEqual(active, "runaway", "the ceiling partitioned the topic");
	const activeRows = (await entity.memory.byTopic(active)).filter((r) => r.role !== "curation");
	assert.equal(activeRows.length, 6, "the recent tail relocated as the new topic's context (the turn-pair snap keeps the last pair whole)");
	assert.ok(events.some((e) => e.type === "fork" && e.from === "runaway"), "the forced fork announced live too");
	assert.equal(driftCalls, 0, "no LLM in the forced-fork move");
	// PORCH-215: the forced fork's topic name derives from the topic's own
	// content — the positional-ghost "later in this conversation" fallback
	// is retired and can never name a topic again.
	assert.match(active, /^runaway turn \d+$/, "the topic name derives from the trailing member line (content, never machinery)");
	assert.equal(await entity.topics.byName("Later in this conversation"), null, "the positional-ghost exemplar names no topic");
});

test("ac-1: the exit-audit state machine — pending claim, settled done, re-arm on the next turn, backstop consumption", async () => {
	const script = scriptedProvider({});
	const runtime = buildRuntime(script.provider);
	const entity = runtime.agentFor("m7");
	await seedTurns(entity, "settling", SESSION_DEFAULT, 6);
	// The exit trigger: the member switched away. The claim lands pending
	// and the same call funnels through to a settled verdict.
	await entity.engine.exitSession(SESSION_DEFAULT);
	const claimed = await entity.topics.byName("settling");
	assert.equal(claimed.exitAuditState, "done", "the claim settled done when the evaluation ran");
	assert.ok(claimed.lastExitAuditedAt, "the settle stamp carried its time");
	// A below-floor topic is never due.
	const small = runtime.agentFor("m7b");
	await seedTurns(small, "tiny", SESSION_DEFAULT, 1);
	await small.engine.exitSession(SESSION_DEFAULT);
	assert.equal(String((await small.topics.byName("tiny")).exitAuditState ?? "none"), "none", "below the exit floor the topic never claims an audit");
	// The next fresh turn re-arms a settled topic.
	await entity.memory.append({ role: "user", text: "back again", topic: "settling", session: SESSION_DEFAULT });
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });
	assert.equal((await entity.topics.byName("settling")).exitAuditState, "none", "done re-arms per idle period, never forever");
	// A pending claim left by a lost exit trigger is consumed by the next
	// turn's backstop through the same funnel, over a real backend (the
	// claim survives a restart of the process).
	const backend = new MapBackend();
	const runtime2 = new AgentRuntime({
		inference: scriptedProvider({}).provider,
		backend,
		engine: { driftBatchSize: 1, floor: 5, summarizeDebounceMs: 0 },
	});
	const entity2 = runtime2.agentFor("m8");
	await seedTurns(entity2, "owed", SESSION_DEFAULT, 6);
	await entity2.topics.setFields((await entity2.topics.byName("owed")).id, { exitAuditState: "pending" });
	await entity2.engine.driftCycle({ session: SESSION_DEFAULT });
	assert.equal((await entity2.topics.byName("owed")).exitAuditState, "done", "the backstop consumed the owed claim");
});

test("ac-3: the pipeline never overrides a member's curation — the fork's regeneration hits the manual-set guard, the member's choice holds", async () => {
	const script = scriptedProvider({ verdicts: ["fork"], summaryTitle: "Weekend Away" });
	const runtime = buildRuntime(script.provider);
	const entity = runtime.agentFor("m9");
	await seedTurns(entity, "weekend", SESSION_DEFAULT, 12);
	await entity.memberCurate({ action: "set-down", topic: "weekend" });
	const before = (await entity.topics.byName("weekend")).keepInMemory;
	await entity.engine.driftCycle({ session: SESSION_DEFAULT });
	assert.equal((await entity.sessions.get(SESSION_DEFAULT)).activeTopic, "Weekend Away", "the fork ran");
	const after = await entity.topics.byName("weekend");
	assert.deepEqual([after.keepInMemory, after.keepInMemoryManuallySet], [before, true], "the member's protected demote survived the fork's regeneration");
	assert.equal(after.lastDriftVerdict, "fork", "the member's guard never blocks the pipeline's own topic machinery");
});

test("the port's single-shot drift prompt is retired — source pin", () => {
	for (const file of readdirSync(srcDir)) {
		if (!file.endsWith(".js")) continue;
		const text = readFileSync(join(srcDir, file), "utf8");
		// The retired single-shot machinery's markers, exact.
		assert.ok(!text.includes("You watch a family conversation for topic drift"), `${file} carries the retired single-shot drift law`);
		assert.ok(!text.includes("reply exactly: STAY"), `${file} carries the retired single-shot STAY reply`);
		assert.ok(!/reply exactly: DRIFT:/.test(text), `${file} carries the retired single-shot DRIFT-name reply`);
		assert.ok(!text.includes("DRIFT_LAW"), `${file} carries the retired drift-law constant`);
		assert.ok(!text.includes("driftAfterTurns"), `${file} carries the retired wall-clock drift debounce`);
	}
	assert.ok(readFileSync(join(srcDir, "drift.js"), "utf8").includes("You are a conversation topic drift detector."), "the four-way evaluation prompt is the engine of record");
});
