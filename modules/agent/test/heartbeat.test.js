// PORCH-206: the heartbeat wake — the per-agent cadence for self-review
// (PORCH-I-012 pair 11, PRD 6b21adc8f2d942c3d2fd42ff / TS
// 6b21adc8f2d942c3d2fd42fe). The module-level machine of record: the
// scheduler reads the agent entities (default 30-minute interval
// [Assumed]; zeroed = disabled), applies skip-forward (at most one
// catch-up wake, never burst-fire), defers a due wake whose agent is
// mid-turn (the live-loop rule), fires the invisible structured wake turn
// through the ONE conversation machine (the wake's own class of the Jobs
// trigger envelope law), classifies the verdict (act / report / quiet),
// and lands its owner-visible audit rows — never any job surface.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { assembleJobsModule } from "@porchlight/jobs";
import { HEARTBEAT_REVIEW_INSTRUCTION, DEFAULT_HEARTBEAT_MINUTES } from "../src/services/heartbeat.service.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const HOUR = 3_600_000;

/** A scripted round-by-round provider: every inference round records its composition. */
function scriptedProvider(script) {
	const calls = [];
	let round = 0;
	return {
		calls,
		provider: {
			name: "hb-scripted",
			providerClass: "local-server",
			complete: async (call) => {
				calls.push(call);
				const step = script[Math.min(round++, script.length - 1)];
				const response = typeof step === "function" ? await step() : step;
				return { modelId: "hb-model", ...response };
			},
		},
	};
}

async function setupHeartbeat({ script = [{ text: "Hello from your agent" }], jobs = null, notified = null } = {}) {
	const clock = { at: Date.parse("2026-12-15T10:00:00.000Z") };
	const emitted = [];
	const hb = scriptedProvider(script);
	const hub = makeAgentHub({
		admins: [ADMIN],
		memberBackend: new MapBackend(),
		conversationEmit: (did, event) => emitted.push({ did, event }),
		inferenceProviders: { "local-server": hb.provider },
		now: () => new Date(clock.at).toISOString(),
		...(jobs ? { jobs } : {}),
		...(notified ? { notifyAgentEntry: (report) => notified.push(report) } : {}),
	});
	const { mod } = hub;
	const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "hb-model", endpointRef: "endpoint_secret_ref" });
	await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
	await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
	return { hub, mod, emitted, clock, providerCalls: hb.calls };
}

const auditRows = (mod) => mod.auditService.list({ limit: 200 }).then((page) => page.rows);
const entities = (hub) => hub.store.collection("member_agents").find({});

test("ac-1: the default 30-minute cadence fires the invisible wake — envelope of record, no member-send seam, instruction renders nowhere, the interval stamps", async () => {
	const { mod, hub, emitted, clock, providerCalls } = await setupHeartbeat({
		script: [{ text: "On my own check-in: nothing on your list needs anything right now." }],
	});

	// PORCH-215 containment: the wake rides the member's live conversation
	// and never mints one — the fixture opens it first (the read mints the
	// standing conversation; no turn runs).
	await mod.conversationService.conversations(MEMBER);

	// The default interval of record is 30 minutes [Assumed].
	const entity = (await entities(hub))[0];
	assert.equal(mod.heartbeatService.intervalMinutesOf(entity), DEFAULT_HEARTBEAT_MINUTES);

	const result = await mod.heartbeatService.beat();
	assert.equal(result.fired, 1);
	const wake = result.firedWakes[0];
	assert.match(wake.wakeId, /^wake_/);
	assert.equal(wake.verdict, "report");

	// The wake rode the ONE hub agent loop: the invisible structured
	// envelope of record — wake id, kind todo_review, source, review
	// instruction, provenance (conversation bound), firedAt.
	const composition = String(providerCalls[0]?.messages?.[0]?.content ?? "");
	assert.match(composition, /Heartbeat wake trigger envelope/);
	assert.ok(composition.includes(`"wakeId":"${wake.wakeId}"`), "the envelope carries the wake id of record");
	assert.match(composition, /"kind":"todo_review"/);
	assert.match(composition, /"source":"agent-heartbeat"/);
	assert.match(composition, /never disown it/);
	assert.match(composition, /Review instruction/);
	assert.ok(composition.includes(HEARTBEAT_REVIEW_INSTRUCTION), "the review instruction rides the invisible composition");
	assert.ok(composition.includes("firedAt"));

	// No member-send seam: no user entry was appended, and the instruction
	// text renders in no member-visible transcript (the session's entries).
	const surface = await mod.conversationService.surface(MEMBER);
	const roles = surface.entries.map((entry) => entry.role);
	assert.ok(roles.every((role) => role === "agent" || role === "curation"), "never a member row for the wake");
	const visibleText = JSON.stringify([surface.entries, emitted]);
	assert.ok(!visibleText.includes(HEARTBEAT_REVIEW_INSTRUCTION.slice(0, 40)), "the instruction renders nowhere member-visible");
	assert.ok(!visibleText.includes("todo_review"), "the envelope's structured fields render nowhere member-visible");

	// The interval stamp of record landed at fire time on the entity.
	const stamped = (await entities(hub))[0];
	assert.equal(stamped.heartbeatLastWakeAt, new Date(clock.at).toISOString());

	// The wake's visibility: owner-visible audit rows (the ONE agent audit path).
	const rows = await auditRows(mod);
	const wakeRows = rows.filter((row) => row.type === "heartbeat.wake");
	assert.equal(wakeRows.length, 1);
	assert.equal(wakeRows[0].detail.wakeId, wake.wakeId);
	assert.equal(wakeRows[0].detail.verdict, "report");
	assert.equal(wakeRows[0].detail.kind, "todo_review");

	// Skip-forward in the healthy cadence: the interval is consumed at fire
	// time — an immediate second beat finds nothing due.
	const second = await mod.heartbeatService.beat();
	assert.equal(second.fired, 0);
});

test("ac-2: verdicts of record — act through the grounded registry, report into the most recent conversation, quiet writes only the loop's ordinary record", async () => {
	// act: a grounded tool round then an empty close (no message needed).
	{
		const { mod, providerCalls } = await setupHeartbeat({
			script: [{ text: "", toolCalls: [{ name: "todo_create", args: { title: "Watch the porch packages", scope: "cross-session" } }] }, { text: "" }],
		});
		// PORCH-215 containment: the wake rides the member's live conversation
		// and never mints one — the fixture opens it first (no turn runs).
		await mod.conversationService.conversations(MEMBER);
		const result = await mod.heartbeatService.beat();
		assert.equal(result.fired, 1);
		assert.equal(result.firedWakes[0].verdict, "act");
		assert.deepEqual(result.firedWakes[0].toolsUsed, ["todo_create"]);
		// The tool call really executed through the registry — the backbone
		// record of the agent's own list now carries it.
		const notes = await mod.backboneService.standingNotes({ memberId: MEMBER });
		assert.ok(notes.some((line) => line.includes("Watch the porch packages")), "the act verdict acted on the real backbone");
		const rows = await auditRows(mod);
		const wakeRow = rows.find((row) => row.type === "heartbeat.wake");
		assert.equal(wakeRow.detail.verdict, "act");
		assert.ok(providerCalls.length >= 2, "the act wake rode the loop to settle");
	}

	// report: the agent's own message lands in the MOST RECENT conversation.
	{
		const { mod, emitted, clock } = await setupHeartbeat({
			script: [{ text: "hello back one" }, { text: "hello back two" }, { text: "On my own check-in: the porch lights goal actually met its condition last week — here is what you should know." }],
		});
		const first = await mod.conversationService.createConversation(MEMBER, { label: null });
		await mod.conversationService.send({ did: MEMBER, text: "hi" });
		const second = await mod.conversationService.createConversation(MEMBER, { label: null });
		await mod.conversationService.send({ did: MEMBER, text: "hello again" });
		clock.at += HOUR; // the wake's own cadence beat
		const result = await mod.heartbeatService.beat();
		assert.equal(result.fired, 1);
		assert.equal(result.firedWakes[0].verdict, "report");
		assert.equal(result.firedWakes[0].reported, true);
		// Most-recent-conversation target of record: NOT the first conversation.
		assert.notEqual(result.firedWakes[0].conversationId, first.conversation.id);
		assert.equal(result.firedWakes[0].conversationId, second.conversation.id);
		const page = await mod.conversationService.conversationEntries(MEMBER, second.conversation.id, { limit: 50 });
		assert.ok(page.entries.some((entry) => entry.role === "agent" && /its condition last week/.test(String(entry.text))), "the report landed as the agent's own message");
		const otherPage = await mod.conversationService.conversationEntries(MEMBER, first.conversation.id, { limit: 50 });
		assert.ok(!otherPage.entries.some((entry) => /its condition last week/.test(String(entry.text))), "the report landed ONLY in the most recent conversation");
		// Live fan-out carried the report to the member's channel.
		assert.ok(emitted.some((row) => row.event?.type === "conversation.entry" && /its condition last week/.test(String(row.event?.entry?.text ?? ""))), "the report rode the live fan-out");
	}

	// quiet: nothing renders, nothing delivers, only the loop's ordinary stream record.
	{
		const { mod, emitted } = await setupHeartbeat({
			script: [{ text: "" }],
		});
		// PORCH-215 containment: the wake rides the member's live conversation
		// and never mints one — the fixture opens it first (no turn runs), so
		// the quiet verdict below is the loop's own empty close.
		await mod.conversationService.conversations(MEMBER);
		const before = await mod.conversationService.surface(MEMBER);
		const beforeCount = before.entries.length;
		const result = await mod.heartbeatService.beat();
		assert.equal(result.fired, 1);
		assert.equal(result.firedWakes[0].verdict, "quiet");
		assert.equal(result.firedWakes[0].reported, false);
		assert.deepEqual(result.firedWakes[0].toolsUsed, []);
		// Nothing rendered into the conversation and nothing fanned out as an entry.
		const after = await mod.conversationService.surface(MEMBER);
		assert.equal(after.entries.length, beforeCount, "the quiet wake appended no message");
		assert.equal(emitted.some((row) => row.event?.type === "conversation.entry"), false, "the quiet wake delivered nothing");
		// The ordinary stream record: the loop's settle machinery ran (state +
		// turn_end envelopes), and the audit row carries the quiet verdict.
		assert.ok(emitted.some((row) => row.event?.type === "conversation.state"), "the loop's ordinary settle record rode the fan-out");
		const rows = await auditRows(mod);
		const wakeRow = rows.find((row) => row.type === "heartbeat.wake");
		assert.equal(wakeRow.detail.verdict, "quiet");
	}
});

test("ac-3: skip-forward — one catch-up wake after a long gap, never burst-fire; mid-turn defers; a zeroed interval never wakes", async () => {
	// Hub offline / suspended: every missed interval consumes with ONE wake.
	{
		const { mod, hub, clock } = await setupHeartbeat({ script: [{ text: "" }] });
		const missed = 30 * 60_000 * 10; // ten full intervals ago
		await hub.store.collection("member_agents").updateOne({ memberId: MEMBER }, { $set: { heartbeatLastWakeAt: new Date(clock.at - missed).toISOString() } });
		const first = await mod.heartbeatService.beat();
		assert.equal(first.fired, 1, "the catch-up wake fired once");
		const second = await mod.heartbeatService.beat();
		assert.equal(second.fired, 0, "the recovery never burst-fires: the next interval takes its own beat");
		const rows = await auditRows(mod);
		assert.equal(rows.filter((row) => row.type === "heartbeat.wake").length, 1);
	}

	// Agent mid-turn: the live-loop rule defers the due beat (one audited
	// deferral per interval), and the catch-up fires once the turn settles.
	{
		let release;
		const gate = new Promise((resolve) => (release = resolve));
		const { mod, clock } = await setupHeartbeat({
			script: [async () => {
				await gate;
				return { text: "hello back" };
			}],
		});
		clock.at -= 30 * 60_000; // the interval elapsed while the hub was away
		const memberTurn = mod.conversationService.send({ did: MEMBER, text: "hello there" });
		for (let waited = 0; waited < 200 && !mod.conversationService.isMidTurn(MEMBER); waited++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.equal(mod.conversationService.isMidTurn(MEMBER), true, "the member is mid-turn");
		const due = await mod.heartbeatService.beat();
		assert.equal(due.fired, 0, "a wake never fires while the agent is mid-turn");
		assert.equal(due.deferred, 1);
		const later = await mod.heartbeatService.beat();
		assert.equal(later.fired, 0);
		assert.equal(later.deferred, 1);
		// One deferral row per interval — not per beat (no audit noise).
		let rows = await auditRows(mod);
		assert.equal(rows.filter((row) => row.type === "heartbeat.wake.deferred").length, 1);
		release();
		await memberTurn;
		const caught = await mod.heartbeatService.beat();
		assert.equal(caught.fired, 1, "the catch-up wake takes the next interval-slot once the agent is free");
		rows = await auditRows(mod);
		assert.equal(rows.filter((row) => row.type === "heartbeat.wake").length, 1);
	}

	// Zeroed (disabled/suspended posture) and validating the knob.
	{
		const { mod, hub } = await setupHeartbeat({ script: [{ text: "" }] });
		await mod.memberAgentService.setHeartbeatInterval({ actorDid: MEMBER, minutes: 0 });
		const quiet1 = await mod.heartbeatService.beat();
		assert.equal(quiet1.fired, 0, "a zeroed interval never wakes a disabled agent");
		const quiet2 = await mod.heartbeatService.beat();
		assert.equal(quiet2.fired, 0);
		assert.ok(await entities(hub).then((rows) => rows.every((row) => !row.heartbeatLastWakeAt)), "no wake was ever stamped");
		// The knob of record: interval bounds, whole minutes, ownership.
		const refuses = (call, code) => assert.rejects(() => mod.memberAgentService.setHeartbeatInterval(call), (error) => error?.code === code, code);
		await refuses({ actorDid: MEMBER, minutes: -5 }, "E_VALIDATION");
		await refuses({ actorDid: MEMBER, minutes: 30.5 }, "E_VALIDATION");
		await refuses({ actorDid: MEMBER, minutes: 1441 }, "E_VALIDATION");
		await refuses({ actorDid: MEMBER, memberId: OTHER, minutes: 45 }, "E_NOT_PERMITTED");
		await mod.memberAgentService.create({ actorDid: ADMIN, name: "Alfred" });
		await refuses({ actorDid: MEMBER, memberId: ADMIN, minutes: 45 }, "E_NOT_PERMITTED");
		const ownerSet = await mod.memberAgentService.setHeartbeatInterval({ actorDid: ADMIN, isAdmin: true, memberId: MEMBER, minutes: 45 });
		assert.ok(ownerSet, "the owner tunes another member's agent cadence");
		const knob = (await entities(hub)).find((row) => row.memberId === MEMBER);
		assert.equal(knob.heartbeatMinutes, 45);
		const rows = await auditRows(mod);
		assert.ok(rows.some((row) => row.type === "agent-heartbeat-interval" && row.detail.to === 45), "the knob write is audited");
	}
});

test("ac-4: not a job surface — the wake's visibility is the agent audit rows only; jobs pause/resume never touches the cadence", async () => {
	// The REAL jobs module assembled over the SAME store — exactly the hub's
	// shape (one engine, one jobs collection family). The wake composes
	// with none of it.
	const { mod, hub, emitted, clock } = await setupHeartbeat({
		script: [{ text: "On my own check-in: nothing open on your list." }],
	});
	// The REAL jobs module of record rides the SAME store — the hub's one
	// jobs collection family (jobs / job_runs / job_audit) exists and answers
	// reads. The wake composes with none of it.
	let gateService = null;
	const jobsModule = assembleJobsModule(hub.store, {
		now: () => new Date(clock.at).toISOString(),
		gates: () => (gateService ? { enabled: (key) => gateService.enabled(key) } : { enabled: async () => true }),
	});
	clock.at -= 30 * 60_000; // an interval elapsed
	const first = await mod.heartbeatService.beat();
	assert.equal(first.fired, 1, "the cadence needs no jobs machinery");

	// No job surface holds any trace: no job rows, no run history, no jobs
	// audit rows, no jobs-side fan-out.
	const jobFamilies = [jobsModule.engine.jobs, jobsModule.engine.runs, hub.store.collection("job_audit")];
	for (const family of jobFamilies) {
		const rows = await family.find({});
		assert.equal((rows ?? []).length, 0, "the jobs family of record carries no wake trace");
	}
	const jobsEvents = emitted.filter((row) => row.event?.type?.startsWith?.("jobs."));
	assert.equal(jobsEvents.length, 0, "the wake emitted nothing onto any jobs channel");

	// The owner pauses AND resumes the jobs family — the wake cadence is
	// untouched, and the next interval fires on its own clock.
	gateService = mod.toolGateService;
	await gateService.set({ actorDid: ADMIN, toolKey: "jobs", enabled: false });
	await gateService.set({ actorDid: ADMIN, toolKey: "jobs", enabled: true });
	clock.at += 30 * 60_000;
	const second = await mod.heartbeatService.beat();
	assert.equal(second.fired, 1, "pausing and resuming jobs never affects the wake cadence");

	// The wake's ONLY visibility remains the owner-visible agent audit rows.
	const rows = await auditRows(mod);
	assert.equal(rows.filter((row) => row.type === "heartbeat.wake").length, 2);
});

test("PORCH-215 containment: a wake with no live conversation falls quiet — nothing runs, nothing mints", async () => {
	const { mod, emitted, providerCalls } = await setupHeartbeat({
		script: [{ text: "On my own check-in: nothing on your list needs anything right now." }],
	});
	// No conversation of any kind exists (no read that mints the standing
	// default): a hub turn with none to ride falls quiet rather than minting
	// a session — the "PERSONALITY SETUP AND TESTING" mint class is retired.
	const result = await mod.heartbeatService.beat();
	assert.equal(result.fired, 1);
	const wake = result.firedWakes[0];
	assert.equal(wake.verdict, "quiet", "the wake found no live conversation and fell quiet");
	assert.equal(wake.conversationId, null, "no conversation was invented to ride");
	assert.equal(wake.reported, false);
	assert.equal(providerCalls.length, 0, "no turn composed — the quiet is the containment, not an empty composition");
	assert.equal(emitted.length, 0, "nothing fanned out");

	// The store of record holds no session — the wake minted nothing.
	const service = mod.conversationService;
	const rows = await service.memberEntity(MEMBER).sessions.list();
	assert.equal(rows.length, 0, "the wake minted no session");
});

// PORCH-275: the reported instance — a brand-new agent's empty-backbone wake
// self-review rendered a filler self-narration ("Quiet close — my backbone is
// empty…") beside its todo read. The corrected judgment of record (the review
// instruction above) composes NO words on any round of a quiet wake: the
// tool read carries its call and nothing else, the turn closes empty, and
// the ruling's silence holds end to end — no message row live or on replay,
// no notification via the settled agent-entry seam.
	test("PORCH-275 ac-4: the empty-backbone wake self-review resolves silently — a quiet read carries no narration and no message, notification included", async () => {
	const notified = [];
	const { mod, emitted, providerCalls } = await setupHeartbeat({
		// The reported trail's shape, corrected: the todo read (the tool row
		// "Used your agent's todo list") rides a NO-narration round, and the
		// wake ends through the loop's deterministic quiet close — nothing
		// to tell on an empty backbone.
		script: [{ text: "", toolCalls: [{ name: "todo_list", args: {} }] }, { text: "", toolCalls: [{ name: "close_quietly", args: {} }] }],
		notified,
	});
	await mod.conversationService.conversations(MEMBER);
	const before = await mod.conversationService.surface(MEMBER);

	const result = await mod.heartbeatService.beat();
	assert.equal(result.fired, 1);
	const wake = result.firedWakes[0];
	assert.equal(wake.reported, false, "nothing reported — nothing needed telling");
	// The read really rode the loop (the tool row of the reported trail).
	assert.deepEqual(wake.toolsUsed, ["todo_list"]);
	const composition = String(providerCalls[0]?.messages?.[0]?.content ?? "");
	assert.ok(composition.includes("call the close_quietly tool, alone"), "the quiet-close law rides the envelope");
	// The control tool is on the wire (the deterministic close is reachable).
	const declared = [].concat(...providerCalls.map((call) => (Array.isArray(call.tools) ? call.tools : [])));
	assert.ok(declared.some((tool) => tool?.name === "close_quietly"), "the quiet close is declared on the wake's wire");

	// ac-2: nothing renders — the store gained only ordinary non-message
	// activity (the tool entry; at most an async curation row); no agent
	// message joined the stream, live or on replay.
	const after = await mod.conversationService.surface(MEMBER);
	const fresh = (after.entries ?? []).filter((entry) => !before.entries.some((row) => row.id === entry.id));
	assert.ok(fresh.every((entry) => entry.role === "tool" || entry.role === "curation"), "no message row joined the stream — the tool row is the only turn trace");
	const visible = JSON.stringify([after.entries, emitted]);
	assert.doesNotMatch(visible, /Quiet close/, "the quoted filler self-narration recurs nowhere");

	// ac-2 (live): no conversation.entry fanned out for the silent turn.
	const entryEvents = emitted.filter((row) => row.event?.type === "conversation.entry");
	assert.equal(entryEvents.length, 0, "the silent turn delivered nothing live");
	assert.ok(emitted.some((row) => row.event?.type === "conversation.turn_end" && row.event?.empty === true), "the turn settled in the no-reply terminal state");

	// ac-3: the settled agent-entry notification seam evaluated the turn and
	// delivered nothing.
	assert.equal(notified.length, 0, "a silent turn fires no notification");
});
