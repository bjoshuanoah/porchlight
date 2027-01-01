// loop.test.js — PORCH-147: the agent loop end-to-end over the public
// surface — SOUL injection rendered fresh, memory stream of record, topic
// bookkeeping, tool flow, maxToolTurns guard, and per-session entity
// separation.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, ToolRegistry, SESSION_DEFAULT } from "../src/index.js";

test("runTurn: SOUL injection, provenance, memory, and topics of record", async () => {
	const runtime = new AgentRuntime({
		inference: {
			name: "ollama-glm",
			providerClass: "local-server",
			complete: async ({ messages }) => ({ text: `the ${messages[0].content.includes("Sunny") ? "sunny" : "plain"} answer`, modelId: "glm-5.3" }),
		},
	});
	const entity = runtime.agentFor("alice");
	await entity.setSoul({
		identity: "Sunny, Alice's porch agent",
		voice: "Plainspoken, never fussy.",
		law: ["Never share one member's things with another.", "Plain language over jargon."],
	});

	const result = await entity.runTurn({ text: "what should I know?", topic: "evening" });
	assert.equal(result.text, "the sunny answer");
	assert.match(result.provenance.at, /^\d{4}-\d{2}-\d{2}T/);

	const entries = await entity.memory.all();
	assert.deepEqual(
		entries.map((e) => e.role),
		["user", "agent"],
	);
	assert.equal(entries[0].topic, "evening");
	const topics = await entity.topics.list();
	assert.deepEqual(topics.map((t) => t.name), ["evening"]);
	assert.equal(topics[0].entryCount, 2);
});

test("a SOUL change applies on the next turn with no restart", async () => {
	const runtime = new AgentRuntime({
		inference: {
			name: "ollama-glm",
			providerClass: "local-server",
			complete: async ({ messages }) => ({ text: messages[0].content, modelId: "glm-5.3" }),
		},
	});
	const entity = runtime.agentFor("alice");
	const first = await entity.runTurn({ text: "who are you?" });
	assert.match(first.text, /the member's personal agent/);

	await entity.setSoul({ identity: "Sunny, Alice's porch agent" });
	const second = await entity.runTurn({ text: "who are you now?" });
	assert.match(second.text, /Sunny, Alice's porch agent/);
});

// PORCH-181: the tool-call cap of record (Brian, Dec 13 — "at 50 tool
// calls the turn ends with an honest composed answer, never a throw, never
// a silent truncation"). At the cap the loop composes one final tool-free
// answer naming the cap and settles; the shipped 6-iteration throw is
// retired from the loop.
test("the loop cap composes an honest answer and settles — never a throw", async () => {
	let calls = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages, tools }) => {
				calls++;
				if (Array.isArray(tools) && tools.length === 0) {
					// The capped compose round: the cap law must ride and the
					// answer must close the turn.
					assert.match(messages[0].content, /tool-call cap for this turn \(3\)/);
					return { text: `I hit my tool cap (${calls - 1}) and am stopping there.` };
				}
				return { text: `call ${calls}`, toolCalls: [{ name: "always" }] };
			},
		},
		tools: new ToolRegistry().register({ name: "always", run: async () => ({ ok: true }) }),
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	const result = await runtime.agentFor("alice").runTurn({ text: "go", maxToolTurns: 3 });
	assert.equal(result.capped, true);
	assert.match(result.text, /tool cap/);
	const entries = await runtime.agentFor("alice").memory.all();
	const agentRows = entries.filter((e) => e.role === "agent");
	assert.ok(agentRows.length >= 1, "the capped compose stores its answer");
	assert.match(agentRows.at(-1).text, /tool cap/);
	assert.ok(agentRows.every((row) => row.text.trim().length > 0), "no empty assistant row ever stores");
	// 3 tool rounds + 1 capped compose = 4 inference calls.
	assert.equal(calls, 4);
});

test("the default loop cap is 50 tool-call iterations", async () => {
	let rounds = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				rounds++;
				return { text: "still going", toolCalls: [{ name: "always" }] };
			},
		},
		tools: new ToolRegistry().register({ name: "always", run: async () => ({ ok: true }) }),
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	const result = await runtime.agentFor("bob").runTurn({ text: "go" });
	assert.equal(result.capped, true);
	assert.equal(rounds, 50 + 1, "50 tool rounds then the tool-free compose round");
});

test("the trigger envelope rides invisibly — no member entry, provenance bound, the reply is the agent's own (PORCH-194 ac-6)", async () => {
	let sawSystem = null;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages }) => {
				sawSystem = String(messages[0]?.content ?? "");
				return { text: "the bins reminder, delivered" };
			},
		},
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({
		trigger: {
			source: "member-jobs-scheduler",
			jobId: "job_test-1",
			conversationId: "cv_evening",
			instruction: "Deliver the member's scheduled bins reminder plainly",
			jobKind: "scheduled",
			schedule: { tz: "America/New_York", spec: { class: "once", at: "2026-12-14T13:30" }, nextRunAt: "2026-12-14T18:30:00.000Z" },
			action: { type: "reminder", payload: { message: "bins out" } },
		},
		session: "cv_evening",
	});
	assert.equal(result.text, "the bins reminder, delivered");
	const entries = await entity.memory.bySession("cv_evening");
	// Never a member message: no user entry exists for the trigger, and the
	// instruction renders nowhere in the transcript — the only row is the
	// agent's own reply.
	assert.deepEqual(
		entries.map((e) => e.role),
		["agent"],
	);
	assert.ok(!entries.some((e) => String(e.text).includes("Deliver the member's scheduled bins reminder")), "the instruction renders nowhere");
	// The structured envelope rode the invisible system composition with
	// its provenance of record (job id + originating conversation id). The
	// fired job's kind and structured schedule ride the envelope too
	// (PORCH-201: provenance readable in-turn, so the agent never disowns).
	assert.match(sawSystem, /Scheduled-job trigger envelope/);
	assert.match(sawSystem, /job_test-1/);
	assert.match(sawSystem, /cv_evening/);
	assert.match(sawSystem, /"jobKind":"scheduled"/);
	assert.match(sawSystem, /America\/New_York/);
	assert.match(sawSystem, /"class":"once"/);
	assert.match(sawSystem, /"at":"2026-12-14T13:30"/);
	// text and trigger never ride one turn; one of them is required.
	await assert.rejects(() => entity.runTurn({ text: "hi", trigger: { jobId: "j", instruction: "x" }, session: "cv_evening" }), /mutually exclusive/);
	await assert.rejects(() => entity.runTurn({ session: "cv_evening" }), /text required/);
	await assert.rejects(() => entity.runTurn({ trigger: { instruction: "without a job id" }, session: "cv_evening" }), /jobId/);
	// A carried provenance field rides its own shape — a schedule blob or a
	// kindless action refuses rather than smuggling a fake string.
	await assert.rejects(() => entity.runTurn({ trigger: { jobId: "j", instruction: "x", schedule: "every hour" }, session: "cv_evening" }), /schedule/);
	await assert.rejects(() => entity.runTurn({ trigger: { jobId: "j", instruction: "x", action: "bins" }, session: "cv_evening" }), /action/);
	await assert.rejects(() => entity.runTurn({ trigger: { jobId: "j", instruction: "x", jobKind: "   " }, session: "cv_evening" }), /jobKind/);
});

// PORCH-334: the trigger turn's wire anchor — the hollow-run exhibit's
// mechanism from the live hub records (job_runs + the member stream: zero
// tools, an empty final compose, non-outcome, the mechanical near-empty
// copy stamped delivered). The wire conversation a trigger turn composed
// had no user row, so the provider held no live turn to answer: the model
// emitted an empty continuation or answered the conversation's standing
// threads, never the envelope's work. The anchor rides the inference
// request's messages only — a wire-only user row naming the system
// context's work as this turn's work of record — and never touches the
// stream (the invisibility law holds).
test("a trigger turn's wire anchor rides the inference request's last row — never the stream (PORCH-334)", async () => {
	const seen = [];
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages }) => {
				seen.push(messages);
				return { text: "the work, carried through" };
			},
		},
	});
	const entity = runtime.agentFor("alice");
	// Seed the conversation's standing rows first: the trigger rides a
	// conversation whose window ends on the agent's own past work (the
	// exhibit's composition), so the anchor must land AFTER any window row
	// — the provider's final row is the live turn, never the old reply.
	await entity.memory.append({ role: "user", text: "the earlier exchange", topic: "general", session: "cv_fire" });
	await entity.memory.append({ role: "agent", text: "the earlier standing reply", topic: "general", session: "cv_fire" });
	const result = await entity.runTurn({
		trigger: { jobId: "job_hollow", conversationId: "cv_fire", instruction: "Compose a digest of the record" },
		session: "cv_fire",
	});
	assert.equal(result.text, "the work, carried through");
	const last = seen[seen.length - 1];
	const anchorRow = last.at(-1);
	assert.equal(anchorRow.role, "user", "the anchor gives the provider a live turn to answer");
	assert.match(anchorRow.content, /Turn anchor/);
	assert.match(anchorRow.content, /job job_hollow is asking you to act now/);
	assert.match(anchorRow.content, /Execute the work described in the system context above/);
	// A text turn composes NO anchor row — the anchor is the trigger class's.
	await entity.runTurn({ text: "a member turn of record" });
	const textTurnMessages = seen.at(-1);
	assert.equal(textTurnMessages.at(-1).role, "user");
	assert.equal(textTurnMessages.at(-1).content, "a member turn of record");
	// Transcript stays clean: the anchor renders nowhere in the stream.
	const entries = await entity.memory.bySession("cv_fire");
	assert.ok(entries.every((row) => !/Turn anchor/.test(String(row.text))), "the anchor never stores");
	assert.deepEqual(entries.map((row) => row.role).slice(-2), ["agent", "agent"]);
});

// The wake class rides the same anchor with its own class line.
test("a heartbeat wake's wire anchor names the wake as the live turn (PORCH-334)", async () => {
	const seen = [];
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages }) => {
				seen.push(messages);
				return { text: "the review ran" };
			},
		},
	});
	await runtime.agentFor("bob").runTurn({
		trigger: { wakeId: "wake_1", kind: "todo_review", instruction: "Review the todo posture", conversationId: "cv_default" },
	});
	assert.match(seen.at(-1).at(-1).content, /your heartbeat wake is asking you to act now/);
});

test("a tool error lands as the refused tool outcome, and the loop settles", async () => {
	const registry = new ToolRegistry();
	registry.register({
		name: "boom",
		run: async () => {
			throw new Error("device unreachable");
		},
	});
	let phase = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				phase++;
				return phase === 1
					? { text: "let me check", toolCalls: [{ name: "boom" }] }
					: { text: "it failed and I will not hide it" };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	const result = await runtime.agentFor("alice").runTurn({ text: "check it" });
	assert.deepEqual(result.toolsUsed, []);
	const refusal = runtime.refusals().at(-1);
	assert.match(refusal.reason, /device unreachable/);
	const entries = await runtime.agentFor("alice").memory.all();
	const toolEntry = entries.find((e) => e.role === "tool");
	assert.deepEqual(JSON.parse(toolEntry.text), { ok: false, error: "device unreachable" });
	assert.ok(entries.at(-1).role === "agent");
});

test("two members keep wholly separate turns over one runtime", async () => {
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "local-server",
			complete: async ({ memberId, messages }) => ({
				text: `for ${memberId}: ${messages.at(-1).content}`,
				modelId: "x",
			}),
		},
	});
	const a = runtime.agentFor("alice");
	const b = runtime.agentFor("bob");
	await a.runTurn({ text: "my question", topic: "shared-name" });
	await b.runTurn({ text: "bob's question", topic: "shared-name" });

	// same topic name, two members: nothing mixes
	const aTopic = await a.topics.list();
	const bTopic = await b.topics.list();
	assert.equal(aTopic[0].entryCount, 2);
	assert.equal(bTopic[0].entryCount, 2);
	for (const e of await a.memory.all()) {
		assert.ok(!e.text.includes("bob"), "alice's stream is clean of bob");
	}
});

test("runTurn input validation refuses before any inference", async () => {
	const runtime = new AgentRuntime({
		inference: { name: "t", providerClass: "openai-spec", complete: async () => ({ text: "x" }) },
	});
	const entity = runtime.agentFor("alice");
	await assert.rejects(() => entity.runTurn({ text: "" }), TypeError);
	await assert.rejects(() => entity.runTurn({ text: 7 }), TypeError);
	await assert.rejects(() => entity.runTurn({}), TypeError);
	assert.deepEqual(runtime.logsForMember("alice").filter((l) => l.line.startsWith("inference:")), []);
});

// PORCH-168: the onTool + notes seams — the observational tool report (the
// record first, the report second) and the caller-carried standing laws on
// the system message. The loop invents neither a write path nor a law.
test("runTurn reports every tool entry through onTool — successes and refusals, record first", async () => {
	const registry = new ToolRegistry();
	registry.register({ name: "reach_home", run: async () => ({ devices: 2 }) });
	const flaky = new ToolRegistry();
	flaky.register({ name: "reach_home", run: async () => { throw new Error("no access for this member in that home."); } });
	let phase = 0;
	const reports = [];
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				phase++;
				return phase === 1
					? { text: "checking", toolCalls: [{ name: "reach_home" }] }
					: { text: "settled" };
			},
		},
		tools: phase === 99 ? flaky : registry,
		authority: async (memberId) => ({ memberId, scopes: ["home:home_1:owner-membership"] }),
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({
		text: "look at the porch",
		onTool: (event) => reports.push(event),
	});
	const entries = await entity.memory.all();
	assert.deepEqual(reports, [{
		tool: "reach_home",
		ok: true,
		error: null,
		entry: entries.find((e) => e.role === "tool"),
	}], "one report, carrying the settled stream entry of record");
	assert.deepEqual(result.toolsUsed, ["reach_home"]);

	// Refusals report too — ok:false with the plain-language error, still
	// after the stream landed the refusal entry.
	const reports2 = [];
	let failingPhase = 0;
	const failingRuntime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				failingPhase++;
				return failingPhase === 1
					? { text: "checking", toolCalls: [{ name: "reach_home" }] }
					: { text: "settled honestly" };
			},
		},
		tools: flaky,
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	const entity2 = failingRuntime.agentFor("bob");
	const entries2Pre = (await entity2.memory.all()).length;
	await failingRuntime.agentFor("bob").runTurn({ text: "look there", onTool: (event) => reports2.push(event) });
	const entries2 = (await entity2.memory.all()).slice(entries2Pre);
	const refusedReport = reports2.at(-1);
	assert.equal(refusedReport.ok, false);
	assert.match(refusedReport.error, /no access for this member/);
	assert.deepEqual(refusedReport.entry, entries2.find((e) => e.role === "tool"));
	assert.equal(JSON.parse(refusedReport.entry.text).ok, false, "the stream of record carries the refusal");
});

// PORCH-165 reopen (Brian, Dec 15, 2026 — the turn rendering of record):
// onAgentEntry reports EVERY agent entry as the loop appends it — the
// per-round narration and the final answer alike — so the live surface
// renders the turn's real sequence (message / tool rows / message / tool
// rows / final message) and nothing evaporates on settle. Observational
// only: record first, report second, no write path.
test("runTurn reports every agent entry through onAgentEntry — narration per round and the final answer, record first", async () => {
	const registry = new ToolRegistry();
	registry.register({ name: "reach_home", run: async () => ({ devices: 2 }) });
	let phase = 0;
	const reports = [];
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				phase++;
				return phase === 1
					? { text: "checking the porch for you", toolCalls: [{ name: "reach_home" }] }
					: { text: "the porch reads two devices, both reachable." };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: ["home:home_1:owner-membership"] }),
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({
		text: "look out",
		onAgentEntry: (entry) => reports.push(entry),
	});
	const entries = await entity.memory.all();
	assert.deepEqual(
		entries.map((entry) => entry.role),
		["user", "agent", "tool", "agent"],
		"the turn's stored sequence is message / tool / message",
	);
	assert.deepEqual(reports, [entries[1], entries[3]], "each agent entry reported exactly once, in append order");
	assert.ok(reports[0].text === "checking the porch for you", "the in-turn narration reports as the loop appends it");
	assert.ok(reports[1].text === result.text, "the final answer reports too");
	assert.ok(typeof reports[1].id === "string" && typeof reports[1].at === "string", "the reports carry the settled rows of record");
});

test("runTurn rides the caller's standing laws on the system message — the loop invents none", async () => {
	const seen = [];
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages }) => {
				seen.push(messages[0]);
				return { text: "settled" };
			},
		},
	});
	await runtime.agentFor("alice").runTurn({ text: "hello", notes: ["ONLY claim a reach a tool actually answered."] });
	assert.match(seen[0].content, /You are the member's personal agent/, "the SOUL injection still heads the system message");
	assert.match(seen[0].content, /ONLY claim a reach a tool actually answered\./u, "the note rides AFTER the injection");
	await runtime.agentFor("alice").runTurn({ text: "again" });
	assert.doesNotMatch(seen[1].content, /ONLY claim a reach/, "notes are per-turn, never sticky");
});

// ——— PORCH-181: the live-loop contract of record ———

test("a tool-call turn never stores an empty assistant row", async () => {
	let round = 0;
	const registry = new ToolRegistry();
	registry.register({ name: "list_devices", run: async () => ({ porch: "on" }) });
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				round++;
				return round === 1
					? { text: "", toolCalls: [{ name: "list_devices", args: { homeId: "home_1" } }] }
					: { text: "the porch light is on." };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: ["home:home_1:owner-membership"] }),
	});
	const entity = runtime.agentFor("carol");
	await entity.runTurn({ text: "is the porch light on?" });
	const entries = await entity.memory.all();
	assert.deepEqual(entries.map((e) => e.role), ["user", "tool", "agent"], "the silent tool round carries no empty agent row");
	assert.deepEqual(entries[1].args, { homeId: "home_1" }, "the call's argument payload rides the tool entry");
});

test("the abort seam stops a running turn and preserves the honest partial", async () => {
	const registry = new ToolRegistry();
	registry.register({ name: "slow_tool", run: async () => ({ ok: true }) });
	const controller = new AbortController();
	// Round 1: tool call executes, then the caller aborts at the boundary.
	// Round 2 never runs; the stop carries the recorded partial (none) and
	// settles stopped — the loop never throws.
	let rounds = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				rounds++;
				if (rounds === 1) return { text: "checking the porch", toolCalls: [{ name: "slow_tool" }] };
				return { text: "never reached" };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	const events = [];
	const result = await runtime.agentFor("dave").runTurn({
		text: "turn it off",
		signal: controller.signal,
		onEvent: (event) => {
			events.push(event);
			if (event.type === "tool_call_end") controller.abort();
		},
	});
	assert.equal(result.stopped, true);
	assert.equal(result.stopReason, "member");
	assert.equal(rounds, 1, "the aborted turn never opens another inference round");
	const entries = await runtime.agentFor("dave").memory.all();
	assert.ok(!entries.some((e) => e.role === "agent" && e.text === "never reached"), "no post-abort answer rides the stream");
	assert.ok(events.some((e) => e.type === "turn_end" && e.reason === "member"));
});

test("a mid-stream abort preserves the partial content and stops honestly", async () => {
	const controller = new AbortController();
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ signal }) => {
				// The provider's abort behavior: a mid-stream abort returns
				// what it streamed so far, shaped like a settled response.
				if (signal) controller.abort();
				return { text: "the porch light" };
			},
		},
	});
	const result = await runtime.agentFor("erin").runTurn({ text: "read me the porch", signal: controller.signal });
	assert.equal(result.stopped, true);
	const entries = await runtime.agentFor("erin").memory.all();
	assert.equal(entries.at(-1).text, "the porch light", "the partial content carries into the stream");
});

test("pending-steer drains at the iteration boundary into the loop's context", async () => {
	let round = 0;
	const seen = [];
	const registry = new ToolRegistry();
	registry.register({ name: "noop", run: async () => ({}) });
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages }) => {
				round++;
				seen.push(messages.map((m) => ({ role: m.role, content: m.content })));
				if (round === 1) return { text: "calling a tool first", toolCalls: [{ name: "noop" }] };
				return { text: "answered with the steer in context" };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	const drainedEntries = [];
	let steered = false;
	const result = await runtime.agentFor("frank").runTurn({
		text: "start the turn",
		onSteer: async () => {
			if (steered) return [];
			steered = true;
			return ["actually use the garage scene instead"];
		},
		onSteered: (entry) => drainedEntries.push(entry),
	});
	assert.equal(result.stopped, undefined);
	assert.equal(drainedEntries.length, 1, "the drained note observes its appended entry");
	assert.equal(drainedEntries[0].role, "user");
	const round2 = seen.at(-1);
	assert.ok(
		round2.some((m) => m.content === "actually use the garage scene instead"),
		"the steered message rides the second round's assembly",
	);
	const entries = await runtime.agentFor("frank").memory.all();
	assert.ok(entries.some((e) => e.role === "user" && e.text === "actually use the garage scene instead"));
});

test("the activity family emits live and persists on the turn's final agent entry", async () => {
	const registry = new ToolRegistry();
	registry.register({ name: "probe", run: async () => ({ fine: true }) });
	let round = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				round++;
				if (round === 1) {
					// The provider's retry seam: transient refused, then retry
					// reported; the retry event rides onRetry.
					return { text: "", toolCalls: [{ name: "probe" }] };
				}
				return { text: "done, and honest" };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	const events = [];
	await runtime.agentFor("gina").runTurn({
		text: "check it",
		onRetry: null,
		onEvent: (event) => events.push(event),
	});
	const kinds = events.map((e) => e.type);
	assert.deepEqual(kinds, ["thinking", "tool_call_start", "tool_call_end", "thinking", "turn_end"]);
	assert.ok(events[2].durationMs >= 0 && events[2].ok === true, "tool_call_end carries duration and status");
	const entries = await runtime.agentFor("gina").memory.all();
	const finalRow = entries.filter((e) => e.role === "agent").at(-1);
	assert.ok(Array.isArray(finalRow.events) && finalRow.events.length >= 4, "the events persist on the assistant message");
	assert.deepEqual(finalRow.events.map((e) => e.type), kinds);
});

test("allowed-only declaration: beyond-scope tools never ride the provider payload", async () => {
	let declared = null;
	const registry = new ToolRegistry();
	registry.register({
		name: "home_device_command",
		run: async () => ({}),
		allowed: async (context) => context?.memberId === "admin",
	});
	registry.register({ name: "always_allowed", run: async () => ({}) });
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ tools }) => {
				declared = [...tools];
				return { text: "honest capability answer" };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	await runtime.agentFor("viewer").runTurn({ text: "what can you do?" });
	assert.ok(declared.every((tool) => tool.name !== "home_device_command"), "the withheld tool is never declared");
	assert.ok(declared.some((tool) => tool.name === "always_allowed"), "the allowed tool still declares");
	declared = null;
	await runtime.agentFor("admin").runTurn({ text: "what can you do?" });
	assert.ok(declared.some((tool) => tool.name === "home_device_command"), "the allowed member sees the tool");
});

// PORCH-190: the acting turn's conversation rides the member-derived
// authority as CONTEXT (never as reach) — a workspace tool's provenance
// audit carries the session; the resolver may name it and the loop fills
// the gap when it does not.
test("the acting turn's session rides the resolved authority to the tool", async () => {
	const seen = [];
	const registry = new ToolRegistry();
	registry.register({
		name: "workspace_list",
		run: async (_args, authority) => {
			seen.push({ ...authority });
			return {};
		},
	});
	let round = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				round += 1;
				return round % 2 === 1 ? { text: "", toolCalls: [{ name: "workspace_list" }] } : { text: "settled", toolCalls: [] };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	await runtime.agentFor("alice").runTurn({ text: "list my files", session: "conv-a" });
	assert.equal(seen.length, 1);
	assert.equal(seen[0].sessionId, "conv-a", "the loop's acting session reaches the tool through the authority");
	await runtime.agentFor("alice").runTurn({ text: "again" });
	assert.equal(seen[1].sessionId, SESSION_DEFAULT, "the standing conversation rides by default");
});

test("the resolver-named session wins when it matches the acting turn", async () => {
	const seen = [];
	const registry = new ToolRegistry();
	registry.register({ name: "workspace_list", run: async (_args, authority) => { seen.push({ ...authority }); return {}; } });
	let round = 0;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async () => {
				round += 1;
				return round % 2 === 1 ? { text: "", toolCalls: [{ name: "workspace_list" }] } : { text: "settled" };
			},
		},
		tools: registry,
		authority: async (memberId, sessionId) => ({ memberId, scopes: [], sessionId }),
	});
	await runtime.agentFor("alice").runTurn({ text: "list", session: "conv-b" });
	assert.equal(seen[0].sessionId, "conv-b");
});

// PORCH-206: the heartbeat wake rides the SAME trigger envelope machinery
// in its own class of record — structured fields (wake id, kind
// todo_review, review instruction, provenance), never a member message,
// the instruction rendering nowhere member-visible, provenance bound so
// the agent never disowns its wake activity.
test("the heartbeat wake envelope rides invisibly — no member entry, wake provenance bound, never a job shape", async () => {
	let sawSystem = null;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages }) => {
				sawSystem = String(messages[0]?.content ?? "");
				return { text: "" };
			},
		},
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({
		trigger: {
			source: "agent-heartbeat",
			wakeId: "wake_test-1",
			kind: "todo_review",
			conversationId: "cv_default",
			instruction: "Review your todo and goal posture from the backbone block.",
			firedAt: "2026-12-15T12:00:00.000Z",
		},
		session: "cv_default",
	});
	// The quiet close: an empty final composition stores no row — the wake
	// wrote only its ordinary stream machinery.
	assert.equal(result.text, "");
	const entries = await entity.memory.bySession("cv_default");
	assert.deepEqual(entries.map((e) => e.role), [], "a quiet wake appends nothing — no user row, no agent row");
	// The wake envelope rode the invisible system composition (never the
	// transcript) with its structured fields and provenance of record.
	assert.match(sawSystem, /Heartbeat wake trigger envelope/);
	assert.match(sawSystem, /"wakeId":"wake_test-1"/);
	assert.match(sawSystem, /"kind":"todo_review"/);
	assert.match(sawSystem, /"source":"agent-heartbeat"/);
	assert.match(sawSystem, /cv_default/);
	assert.match(sawSystem, /2026-12-15T12:00:00\.000Z/);
	assert.match(sawSystem, /never disown it/);
	assert.match(sawSystem, /Review your todo and goal posture/);
	// One firing of record per envelope; the wake's own shapes refuse.
	await assert.rejects(
		() => entity.runTurn({ trigger: { jobId: "j", wakeId: "w", kind: "todo_review", instruction: "x" }, session: "cv_default" }),
		/one firing of record/,
	);
	await assert.rejects(() => entity.runTurn({ trigger: { wakeId: "w", instruction: "x" }, session: "cv_default" }), /kind of record/);
	await assert.rejects(() => entity.runTurn({ trigger: { wakeId: "", kind: "todo_review", instruction: "x" }, session: "cv_default" }), /non-empty string/);
	await assert.rejects(
		() => entity.runTurn({ trigger: { wakeId: "w", kind: "todo_review", instruction: "x", schedule: { ms: 1 } }, session: "cv_default" }),
		/never a job/,
	);
});

// PORCH-275 (Brian, Dec 18: "the agent MUST be able to not send a response"):
// the quiet close — the loop's deterministic no-reply terminal state. The
// control is declared on EVERY turn's descriptor surface; calling it ALONE
// ends the turn silently (no narration stores, no tool row lands, the
// settle returns with no text), while beside real calls it refuses plainly.
test("the quiet close declares on the wire and ends a turn silently — the round's narration stores nothing", async () => {
	let sawTools = null;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async (call) => {
				sawTools = call.tools;
				// The reported filler class rides the close round as narration —
				// it must never store: a sole close means the member hears
				// nothing.
				return { text: "Quiet close — my backbone is empty: nothing needs telling.", toolCalls: [{ name: "close_quietly", args: {} }] };
			},
		},
	});
	const entity = runtime.agentFor("quiet");
	const result = await entity.runTurn({ text: "hello there" });
	assert.ok(Array.isArray(sawTools) && sawTools.some((tool) => tool?.name === "close_quietly"), "the control rides every turn's declared surface");
	assert.deepEqual(sawTools.at(-1).parameters, { type: "object", properties: {}, required: [], additionalProperties: false }, "the control declares its real (no-parameter) contract");
	assert.equal(result.text, "", "the no-reply terminal state settles with no composed message");
	assert.equal(result.silentClose, true, "the settle names the deterministic close");
	const entries = await entity.memory.all();
	assert.deepEqual(entries.map((entry) => entry.role), ["user"], "no user-facing message stored — the filler narration of a sole quiet close never records");
});

// ——— PORCH-340 (pair 11): the wake pass is not a conversation + effective
// emptiness is silence ———

test("a heartbeat wake pass journal stores nothing — multi-round continuity rides the in-turn journal, the stream stays clean", async () => {
	const registry = new ToolRegistry();
	registry.register({ name: "todo_list", run: async () => ({ todos: [] }) });
	let round = 0;
	let sawWindow = null;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages }) => {
				round += 1;
				if (round === 1) {
					// Round 2 must re-enter the journal's tool record — the
					// wire carries the outcome exactly as it executed.
					sawWindow = null;
					return { text: "running your review now", toolCalls: [{ name: "todo_list", args: {} }] };
				}
				sawWindow = messages;
				return { text: "" };
			},
		},
		tools: registry,
		authority: async (memberId) => ({ memberId, scopes: [] }),
	});
	const entity = runtime.agentFor("alice");
	const result = await entity.runTurn({
		trigger: { source: "agent-heartbeat", wakeId: "wake_journal_1", kind: "todo_review", conversationId: "cv_j", instruction: "Review your posture.", },
		session: "cv_j",
	});
	// Nothing stored — the narration and the tool record journal in-turn.
	const entries = await entity.memory.bySession("cv_j");
	assert.deepEqual(entries.map((e) => e.role), [], "the pass wrote no conversation rows");
	assert.equal(result.text, "", "the deterministic quiet close settled silently");
	assert.ok(result.journal.length === 2, "the journal carries the pass's narration and tool record");
	// Multi-round continuity: the second round's wire re-entered the
	// journaled rows (assistant + tool shapes) after the stored window.
	const wire = JSON.stringify(sawWindow ?? []);
	assert.ok(wire.includes("running your review now"), "the journal's narration re-entered the next round's context");
	assert.ok(wire.includes("todos"), "the journal's tool outcome re-entered the next round's context");
	assert.ok(sawWindow.at(-1).content.includes("Turn anchor"), "the wire anchor stays the final message");
});

test("a member-initiated reply that is effectively empty stores no row and renders nothing — the emoji and filler classes", async () => {
	const cases = [
		{ reply: "   ", note: "whitespace-only" },
		{ reply: "💕✨", note: "emoji-only" },
		{ reply: "Ready when you are 💕", note: "the placeholder class of the report" },
		{ reply: "Sorry — no more pings, promise!", note: "the apology/promise class" },
	];
	for (const { reply } of cases) {
		const runtime = new AgentRuntime({
			inference: { name: "test", providerClass: "openai-spec", complete: async () => ({ text: reply }) },
		});
		{
			const entity = runtime.agentFor("silence");
			const reports = [];
			const result = await entity.runTurn({ text: "hello", onAgentEntry: (entry) => reports.push(entry) });
			const entries = await entity.memory.all();
			assert.deepEqual(entries.map((e) => e.role), ["user"], `${reply}: no row stored for the effectively-empty composition`);
			assert.deepEqual(reports, [], `${reply}: nothing rendered live`);
			assert.equal(result.text, "", `${reply}: the settle is silence`);
		}
	}
	// A genuine short reply is NOT effectively empty.
	{
		const runtime = new AgentRuntime({
			inference: { name: "test", providerClass: "openai-spec", complete: async () => ({ text: "I moved the porch camera to the garage today." }) },
		});
		const entity = runtime.agentFor("content");
		const result = await entity.runTurn({ text: "hello" });
		const entries = await entity.memory.all();
		assert.deepEqual(entries.map((e) => e.role), ["user", "agent"], "content stores as always");
		assert.equal(result.text, "I moved the porch camera to the garage today.");
	}
});

// PORCH-341: the approval-decision wake — its own class of record in the
// same trigger-envelope machinery: structured, invisible turn context
// carrying the proposal reference, the decision, and the real outcome;
// exactly one report turn lands in the originating conversation, and the
// report is the agent's own (never a re-execution, never a member send).
test("an approval-decision wake composes one invisible-context report turn (PORCH-341)", async () => {
	let sawSystem = null;
	let seenMessages = null;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "openai-spec",
			complete: async ({ messages }) => {
				const isAnchor = messages.at(-1)?.content?.includes("Turn anchor");
				if (isAnchor) seenMessages = messages;
				sawSystem = String(messages[0]?.content ?? "");
				return { text: "the decision report, landed" };
			},
		},
	});
	const entity = runtime.agentFor("torch");
	const result = await entity.runTurn({
		trigger: {
			approvalId: "agapr_test-1",
			decision: "approved",
			outcome: { state: "applied", approvalId: "agapr_test-1", action: "set_lux_global", applied: true },
			conversationId: "cv_torch",
			instruction: "Report the real outcome of the decision.",
		},
		session: "cv_torch",
	});
	assert.equal(result.text, "the decision report, landed");
	const entries = await entity.memory.bySession("cv_torch");
	// Exactly one report turn: the agent's own reply, never a user entry.
	assert.deepEqual(entries.map((e) => e.role), ["agent"]);
	// The structured envelope rode the invisible system composition with
	// its provenance of record — and nothing of it stores.
	assert.match(sawSystem, /Approval-decision trigger envelope/);
	assert.match(sawSystem, /agapr_test-1/);
	assert.match(sawSystem, /"decision":"approved"/);
	assert.match(sawSystem, /"state":"applied"/);
	assert.match(sawSystem, /cv_torch/);
	assert.match(sawSystem, /never the executor/);
	assert.ok(entries.every((e) => !String(e.text).includes("Approval-decision trigger envelope")), "the trigger context renders nowhere in the transcript");
	// The wire anchor names the approval wake as the live turn.
	assert.match(seenMessages.at(-1).content, /the approval decision on proposal agapr_test-1 is asking you to report now/);
	assert.deepEqual(seenMessages.at(-1).role, "user");
	// The refused decision carries the honest declined-nothing-done outcome.
	const refused = await entity.runTurn({
		trigger: {
			approvalId: "agapr_test-2",
			decision: "refused",
			outcome: { state: "declined", approvalId: "agapr_test-2", action: "set_lux_global", applied: false },
			conversationId: "cv_torch",
			instruction: "Report the declined nothing-done.",
		},
		session: "cv_torch",
	});
	assert.equal(refused.text, "the decision report, landed");
	const afterEntries = await entity.memory.bySession("cv_torch");
	assert.equal(afterEntries.length, 2, "exactly one report turn per wake, no further composition");
});

test("an approval wake's shape is pinned — one firing, a real decision, a structured outcome, no job machinery (PORCH-341)", async () => {
	const runtime = new AgentRuntime({ inference: { name: "test", providerClass: "openai-spec", complete: async () => ({ text: "ok" }) } });
	const entity = runtime.agentFor("torch");
	// One firing of record: an approval wake never rides a jobId or wakeId.
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", jobId: "j", instruction: "x" } }), /never more than one/);
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", wakeId: "w", instruction: "x" } }), /never more than one/);
	// The decision of record: approved | refused, nothing else.
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", instruction: "x" } }), /decision of record/);
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", decision: "maybe", instruction: "x" } }), /decision of record/);
	// The outcome: a structured object or null — never a fake string blob.
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", decision: "approved", instruction: "x", outcome: "applied" } }), /outcome/);
	// No job machinery: an approval wake is a report, never a job.
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", decision: "approved", instruction: "x", jobKind: "scheduled" } }), /never a job/);
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", decision: "approved", instruction: "x", schedule: {} } }), /never a job/);
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", decision: "approved", instruction: "x", action: {} } }), /never a job/);
	// The report instruction and the approvalId are required shapes.
	await assert.rejects(() => entity.runTurn({ trigger: { approvalId: "a", decision: "approved" } }), /instruction/);
});
