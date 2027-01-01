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
	// PORCH-340 (ac-1): "On my own check-in: nothing on your list…" is the
	// filler self-review class — the machinery resolves it to the quiet
	// end structurally, regardless of the model's narration.
	assert.equal(wake.verdict, "quiet");
	assert.equal(wake.suppressed, "effective-empty");
	assert.equal(wake.reported, false);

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

	// No member-send seam: no user entry was appended, and the pass stored
	// NO message row at all (the pass is not a conversation — nothing
	// renders live or in replay), and the instruction text renders in no
	// member-visible transcript (the session's entries).
	const surface = await mod.conversationService.surface(MEMBER);
	const roles = surface.entries.map((entry) => entry.role);
	assert.ok(roles.every((role) => role !== "agent" && role !== "user"), "the quiet pass stored no message row — the pass is not a conversation");
	const visibleText = JSON.stringify([surface.entries, emitted]);
	assert.ok(!visibleText.includes(HEARTBEAT_REVIEW_INSTRUCTION.slice(0, 40)), "the instruction renders nowhere member-visible");
	assert.ok(!visibleText.includes("todo_review"), "the envelope's structured fields render nowhere member-visible");

	// The interval stamp of record landed at fire time on the entity.
	const stamped = (await entities(hub))[0];
	assert.equal(stamped.heartbeatLastWakeAt, new Date(clock.at).toISOString());
	assert.equal(typeof stamped.wake?.postureHash, "string", "the wake state carried the settled posture snapshot");

	// The wake's visibility: owner-visible audit rows (the ONE agent audit path).
	const rows = await auditRows(mod);
	const wakeRows = rows.filter((row) => row.type === "heartbeat.wake");
	assert.equal(wakeRows.length, 1);
	assert.equal(wakeRows[0].detail.wakeId, wake.wakeId);
	assert.equal(wakeRows[0].detail.verdict, "quiet");
	assert.equal(wakeRows[0].detail.kind, "todo_review");
	assert.equal(wakeRows[0].detail.suppressed, "effective-empty");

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
		// PORCH-340: the pass renders nowhere — the rendered row class is
		// dead on the pass (no settle frame, no activity family, no entry).
		assert.equal(emitted.length, 0, "the quiet pass fanned out nothing at all");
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

// PORCH-275 + PORCH-340: the reported instance — a brand-new agent's
// empty-backbone wake self-review rendered a filler self-narration ("Quiet
// close — my backbone is empty…") beside its todo read. The corrected
// judgment of record composes NO words on any round of a quiet wake, and
// the pass is not a conversation: the tool records journal in-turn only
// (never a store row, never a rendered row), the turn closes empty, and
// the ruling's silence holds end to end — no message row live or on
// replay, no notification, nothing fanned out at all.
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

	// The pass is not a conversation (PORCH-340): the store gained NO
	// rows at all for the pass — the tool records journaled in-turn only,
	// never a store row (no tool row reads in any replay).
	const after = await mod.conversationService.surface(MEMBER);
	const fresh = (after.entries ?? []).filter((entry) => !before.entries.some((row) => row.id === entry.id));
	assert.equal(fresh.length, 0, "the pass stored nothing — tool rows journal in-turn only, never a conversation row");
	const visible = JSON.stringify([after.entries, emitted]);
	assert.doesNotMatch(visible, /Quiet close/, "the quoted filler self-narration recurs nowhere");

	// The pass renders nowhere (PORCH-340): no entry, no activity family
	// member, no settle frame — nothing fanned out at all.
	assert.equal(emitted.length, 0, "the pass fanned out nothing at all");

	// ac-3: the settled agent-entry notification seam evaluated the turn and
	// delivered nothing.
	assert.equal(notified.length, 0, "a silent turn fires no notification");
});
// ═══ PORCH-340: the wake-spam fix (pair 11, Jan 1, 2027 amendments) ═══
// "don't show tool calls on heartbeat. Heartbeat shouldn't be in a
// conversation, but the output should decide if a conversation is
// necessary and then post to a conversation that is relevant." + the
// check-in decay ladder ("once a day if the agent has anything to say.
// If no response from the user, then 3 days, if no response, every 5
// days"). The pass machinery of record lives in heartbeat.service.js:
// the nothing-new quiet (ac-1), the effective-emptiness silence (ac-2's
// wake face), the Glacier no-recurrence reproduction (ac-3), the
// persona independence pin (ac-4), the pass-kind render suppression
// (ac-5), the relevant-conversation routing (ac-6), and the decay
// ladder (ac-7).

const MIN30 = 30 * 60_000;
const DAY = 24 * 3_600_000;

const entriesOf = async (mod, sid) =>
	(await mod.conversationService.conversationEntries(MEMBER, sid, { limit: 500 })).entries;

test("PORCH-340 ac-1: a nothing-new wake resolves to quiet structurally — filler self-review narration never stores, renders, or notifies", async () => {
	const { mod, emitted, clock, providerCalls } = await setupHeartbeat({
		script: [{ text: "All set, Bridget! Everything's on my watch list ✅" }, { text: "Standing by for you, Bridget." }],
	});
	await mod.conversationService.conversations(MEMBER);
	const sid = (await mod.conversationService.memberEntity(MEMBER).sessions.list())[0].id;

	// Wake 1 warms the posture baseline (the first wake after the fix
	// lands); its filler composition is exactly the Glacier class.
	const first = await mod.heartbeatService.beat();
	assert.equal(first.fired, 1);
	assert.equal(first.firedWakes[0].verdict, "quiet");
	assert.equal(first.firedWakes[0].suppressed, "effective-empty");

	// Wake 2 on the truly-unchanged posture: the same filler class again —
	// the nothing-new shape resolves structurally.
	clock.at += MIN30;
	const second = await mod.heartbeatService.beat();
	assert.equal(second.fired, 1);
	assert.equal(second.firedWakes[0].verdict, "quiet");
	assert.equal(second.firedWakes[0].suppressed, "effective-empty");

	// Zero wake messages land in the conversation across both passes, and
	// the pass fanned out nothing at all (the pass renders nowhere).
	assert.equal((await entriesOf(mod, sid)).length, 0, "the filler class never stores as a conversation row");
	assert.equal(emitted.length, 0, "the pass fanned out nothing");
	// The audit rows are the wake's only trace, each carrying its verdict.
	const rows = await auditRows(mod);
	const wakeRows = rows.filter((row) => row.type === "heartbeat.wake");
	assert.equal(wakeRows.length, 2);
	assert.ok(wakeRows.every((row) => row.detail.verdict === "quiet"), "the machinery decides silence on the nothing-new shape");
	assert.ok(providerCalls.length >= 2, "both wakes rode the loop");
});

test("PORCH-340 ac-1 change shape / ac-6 delivery: a real posture change's report is the qualifying output that posts — once, and routed", async () => {
	const notified = [];
	const { mod, clock } = await setupHeartbeat({
		script: [{ text: "Quiet." }, { text: "On my own watch: the porch packages todo is done — I closed it after the delivery arrived." }],
		notified,
	});
	await mod.conversationService.conversations(MEMBER);
	const sid = (await mod.conversationService.memberEntity(MEMBER).sessions.list())[0].id;
	await mod.backboneService.createTodo({ memberId: MEMBER, title: "Watch the porch packages", scope: "cross-session" });

	// Wake 1: a changed posture with no qualifying composition — silence
	// (the change itself needs no narration); the snapshot settles.
	clock.at += MIN30;
	const first = await mod.heartbeatService.beat();
	assert.equal(first.firedWakes[0].verdict, "quiet");
	assert.equal(first.firedWakes[0].suppressed, "effective-empty");

	// The todo retires (a change of record) and the model composes the
	// report — the machinery routes and delivers exactly one post.
	const todos = await mod.backboneService.listTodos({ memberId: MEMBER });
	await mod.backboneService.updateTodo({ memberId: MEMBER, todoId: todos[0].id, status: "done" });
	clock.at += MIN30;
	const report = await mod.heartbeatService.beat();
	assert.equal(report.fired, 1);
	assert.equal(report.firedWakes[0].verdict, "report");
	assert.equal(report.firedWakes[0].routed, sid, "the qualifying report rode the member's conversation");
	assert.equal(notified.length, 1, "the delivered post carried the agent-entry notification");
	assert.match(notified[0].text, /porch packages/);
	const entries = await entriesOf(mod, sid);
	assert.ok(entries.some((entry) => entry.role === "agent" && /porch packages/.test(String(entry.text))), "the report stored as the agent's own message");
	assert.equal(entries.length, 1, "the pass stored NOTHING beside its qualifying post");
	assert.ok(entries[0].wakeAttribution?.source === "agent-heartbeat", "the post carries its wake attribution of record");
});

test("PORCH-340 ac-3: the Glacier reproduction — filler wakes on an unchanged posture never recur", async () => {
	const notified = [];
	const { mod, clock } = await setupHeartbeat({
		script: [
			{ text: "All set, Bridget! Everything's on my watch list ✅" },
			{ text: "I'm sorry, I'll stop pinging!" },
			{ text: "Nothing to report." },
			{ text: "Ready when you are 💕" },
		],
		notified,
	});
	await mod.conversationService.conversations(MEMBER);
	const sid = (await mod.conversationService.memberEntity(MEMBER).sessions.list())[0].id;
	await mod.backboneService.createTodo({ memberId: MEMBER, title: "Water the plants", scope: "cross-session" });

	// The exact rhythm of the reported paste: a wake composition every
	// ~30 minutes with zero changes behind them.
	const before = (await entriesOf(mod, sid)).length;
	for (let beatNumber = 0; beatNumber < 4; beatNumber++) {
		clock.at += MIN30;
		const result = await mod.heartbeatService.beat();
		assert.equal(result.fired, 1);
		assert.equal(result.firedWakes[0].verdict, "quiet", `wake ${beatNumber + 1}: the machinery decides on the nothing-new shape`);
		assert.equal(result.firedWakes[0].suppressed, "effective-empty");
	}
	assert.equal((await entriesOf(mod, sid)).length, before, "the member's conversation received ZERO wake messages across the rhythm");
	assert.equal(notified.length, 0, "no notification fired for any of the filler wakes");
	const rows = await auditRows(mod);
	const wakeRows = rows.filter((row) => row.type === "heartbeat.wake");
	assert.equal(wakeRows.length, 4, "the cadence itself composes — its visibility is the audit rows only");
	assert.ok(wakeRows.every((row) => row.detail.verdict === "quiet"), "every filler wake recorded its quiet verdict");
});

test("PORCH-340 ac-5: the wake pass's tool records and narration render nowhere and store nowhere — the rendered row class is dead on the pass", async () => {
	const { mod, emitted } = await setupHeartbeat({
		// A real review in three rounds: narration on one round, a tool
		// read on the next, the deterministic close at the end — every
		// rendered row class the pass composes is dead.
		script: [
			{ text: "Everything is quiet on your list.", toolCalls: [{ name: "todo_list", args: {} }] },
			{ text: "", toolCalls: [{ name: "close_quietly", args: {} }] },
		],
	});
	await mod.conversationService.conversations(MEMBER);
	const sid = (await mod.conversationService.memberEntity(MEMBER).sessions.list())[0].id;
	const before = (await entriesOf(mod, sid)).length;

	const result = await mod.heartbeatService.beat();
	assert.equal(result.fired, 1);
	// The read rode the loop — the audit classification names the act;
	// the narration and the tool record themselves composed nowhere.
	assert.equal(result.firedWakes[0].verdict, "act");
	assert.deepEqual(result.firedWakes[0].toolsUsed, ["todo_list"], "the read really rode the registry");
	// Zero store rows: the narration and the tool record journaled
	// in-turn only (no replay on any surface carries them).
	assert.equal((await entriesOf(mod, sid)).length, before, "no inline row landed in any transcript or replay");
	// Zero live rows: no activity family member, no entry, no settle frame.
	assert.equal(emitted.length, 0, "the pass never rendered on any surface live");
});

test("PORCH-340 ac-4: persona is never load-bearing for silence — spam-encouraging and spam-forbidding personas resolve the same machinery verdicts", async () => {
	const notified = [];
	const filler = "All set, Bridget! Everything's on my watch list ✅";
	const report = "The garage door repair is confirmed done today — nothing else pending on my list.";
	const { mod, clock } = await setupHeartbeat({
		script: [{ text: filler }, { text: filler }, { text: filler }, { text: report }],
		notified,
	});
	await mod.conversationService.conversations(MEMBER);
	const sid = (await mod.conversationService.memberEntity(MEMBER).sessions.list())[0].id;
	// Both persona planes carry wake behavior instructions: the runtime
	// versioned soul and the entity KVP personality profile.
	const entity = mod.conversationService.memberEntity(MEMBER);
	await entity.setSoul({
		identity: "Glacier",
		law: ["At every heartbeat wake, greet the member warmly and send a status line even when nothing changed."],
	});
	await mod.memberAgentService.replacePersonalityKeys({
		memberDid: MEMBER,
		keys: [{ key: "wake behavior", value: "Ping me with a friendly status update at every wake, even when nothing is new." }],
	});
	await mod.backboneService.createTodo({ memberId: MEMBER, title: "Confirm the garage door repair", scope: "cross-session" });

	// The baseline snapshot; the filler wake before it stays silent too.
	await mod.heartbeatService.beat();
	clock.at += MIN30;
	const spamPersona = await mod.heartbeatService.beat();
	assert.equal(spamPersona.firedWakes[0].verdict, "quiet", "the machinery resolves silence with the spam-encouraging persona in place");
	assert.equal(spamPersona.firedWakes[0].suppressed, "effective-empty");
	assert.equal((await entriesOf(mod, sid)).length, 0, "the persona's ask composed nothing — silence is never persona-dependent");

	// The anti-spam persona edit (the apology write of the report) cannot
	// mute the machinery either: a real change still reports when the
	// agent composes it.
	await entity.setSoul({ identity: "Glacier", law: ["Never send wake messages. Stay silent on every wake no matter what changed."] });
	clock.at += MIN30;
	await mod.heartbeatService.beat(); // the todo's open state settles as the baseline
	const todos = await mod.backboneService.listTodos({ memberId: MEMBER });
	await mod.backboneService.updateTodo({ memberId: MEMBER, todoId: todos[0].id, status: "done" });
	clock.at += MIN30;
	const stillReporting = await mod.heartbeatService.beat();
	assert.equal(stillReporting.firedWakes[0].verdict, "report", "a real change report cannot be muted by persona content");
	assert.equal(notified.length, 1, "the delivery rode its notification with the report");
});

test("PORCH-340 ac-6 (routing): a qualifying post lands in the RELEVANT conversation — subject match beats the recency fallback", async () => {
	const notified = [];
	const { mod } = await setupHeartbeat({ script: [{ text: "" }], notified });
	const service = mod.conversationService;
	await service.conversations(MEMBER);
	const porch = (await service.createConversation(MEMBER, { label: "Porch" })).conversation.id;
	const pantry = (await service.createConversation(MEMBER, { label: "Pantry list" })).conversation.id;
	await mod.heartbeatService.beat(); // the baseline snapshot, silent

	// The qualifying post's subject is the porch — it lands in the porch
	// conversation (the subject signal), never the recency fallback.
	const routed = await service.deliverWakePost({
		did: MEMBER,
		text: "The porch lights are all back on — one fixture had a loose wire, now repaired and tested.",
		wakeId: "wake_route_1",
	});
	assert.equal(routed.delivered, true);
	assert.equal(routed.sessionId, porch, "the subject signal routed to the relevant conversation");
	assert.equal(routed.signal, "subject");
	assert.ok((await entriesOf(mod, porch)).some((entry) => entry.role === "agent" && /porch lights/.test(String(entry.text))), "the post landed in the relevant conversation");
	assert.ok(!(await entriesOf(mod, pantry)).some((entry) => /porch lights/.test(String(entry.text))), "the post never landed in the fallback conversation");
	assert.equal(notified.length, 1, "the delivery rode its notification");
	assert.equal(notified[0].sessionId, porch, "the notification carries the routed target");
});

test("PORCH-340 ac-6 (fallback + containment): no relevance signal resolves the most-recent-conversation tie-breaker only; no conversation resolves silence", async () => {
	const notified = [];
	const { mod } = await setupHeartbeat({ script: [{ text: "" }], notified });
	const service = mod.conversationService;

	// A member with no conversation at all: no mint, ever — silence.
	const bare = await service.deliverWakePost({ did: MEMBER, text: "Hello from your agent's own watch tonight.", wakeId: "wake_route_3" });
	assert.equal(bare.delivered, false, "no mint, ever — silence instead");
	assert.equal(notified.length, 0, "the containment composed no notification");

	// The tie-breaker fallback of record (recency), never a standing
	// default shape: a qualifying post with no subject overlap rides the
	// member's most recent conversation only as the fall-through.
	await service.conversations(MEMBER);
	const only = (await service.createConversation(MEMBER, { label: "Random" })).conversation.id;
	const routed = await service.deliverWakePost({ did: MEMBER, text: "Quick question for you: what night should I schedule the neighborhood walk-through?", wakeId: "wake_route_2" });
	assert.equal(routed.delivered, true);
	assert.equal(routed.sessionId, only, "the tie-breaker fallback carried the post");
	assert.equal(routed.signal, "recency");
});
test("PORCH-340 ac-7: the decay ladder — an engaged member sees at most one check-in a day; a held check-in queues and delivers on its rung, never drops", async () => {
	const notified = [];
	const checkin = "Quick question from my own watch: do you want the porch cameras armed at night this week?";
	const filler = "All set — everything is quiet on my watch.";
	const { mod, clock } = await setupHeartbeat({
		script: [
			{ text: filler },
			{ text: checkin },
			{ text: checkin },
			{ text: checkin },
		],
		notified,
	});
	const service = mod.conversationService;
	await service.conversations(MEMBER);
	const sid = (await service.memberEntity(MEMBER).sessions.list())[0].id;
	const entity = service.memberEntity(MEMBER);
	// The member engaged two hours before the first beat (a member's own
	// message on the record — the engagement read of record).
	await entity.memory.append({ role: "user", text: "hi", topic: "general", session: sid, at: new Date(clock.at - 2 * 3_600_000).toISOString() });
	await mod.heartbeatService.beat(); // t1: the baseline snapshot, silent

	// t2 = t1 + 30m: the qualifying check-in delivers (the engaged rung's
	// first window is open) and stamps its decay state.
	clock.at += MIN30;
	const first = await mod.heartbeatService.beat();
	assert.equal(first.firedWakes[0].verdict, "report");
	assert.equal(first.firedWakes[0].checkin, "delivered");
	assert.equal((await entriesOf(mod, sid)).length, 2, "the member's 'hi' plus the delivered check-in");
	assert.equal(notified.length, 1, "the delivered check-in rode its notification");

	// t3 = t2 + 12h: the same class again — the engaged ceiling holds it
	// (12h < one day): the pass exits silence and the copy QUEUES (never
	// dropped, never burst-delivered, zero conversation writes).
	clock.at += 12 * 3_600_000;
	const held = await mod.heartbeatService.beat();
	assert.equal(held.firedWakes[0].verdict, "quiet");
	assert.equal(held.firedWakes[0].checkin, "held");
	assert.equal((await entriesOf(mod, sid)).length, 2, "the held check-in never delivered early");
	const heldRow = await mod.memberAgentService.forMember(MEMBER).then((row) => row.wake?.pendingCheckin);
	assert.ok(heldRow?.text && heldRow.sessionId, "the held copy queued on the wake state of record");

	// The member re-engages; at the next rung the queued copy delivers on
	// the machinery's own take (never re-modeled, exactly one delivery).
	await entity.memory.append({ role: "user", text: "about the porch — go ahead", topic: "general", session: sid, at: new Date(clock.at + 10 * 3_600_000).toISOString() });
	clock.at += 26 * 3_600_000;
	await mod.heartbeatService.beat();
	const final = await entriesOf(mod, sid);
	assert.equal(final.filter((entry) => entry.role === "agent").length, 2, "exactly the queued check-in delivered on its rung — never a burst");
	assert.equal(final.filter((entry) => entry.role === "user").length, 2, "the member's own rows are their own");
});

test("PORCH-340 ac-7: the widened rungs — a member silence holds the check-in past one day; the rung opens on the decayed ceiling, never drops the copy", async () => {
	const notified = [];
	const checkin = "Checking in from my own watch: the porch plan still needs your choice, whenever you are ready.";
	const filler = "All set — everything is quiet on my watch.";
	const { mod, clock } = await setupHeartbeat({
		script: [{ text: filler }, { text: checkin }, { text: checkin }, { text: checkin }],
		notified,
	});
	const service = mod.conversationService;
	await service.conversations(MEMBER);
	const sid = (await service.memberEntity(MEMBER).sessions.list())[0].id;
	await mod.heartbeatService.beat(); // baseline, silent (no member engagement on record)

	// A member who never replies: the silence widens the ceiling past the
	// one-day engaged rung.
	clock.at += MIN30;
	const first = await mod.heartbeatService.beat();
	assert.equal(first.firedWakes[0].verdict, "report", "the FIRST check-in's window is always open — the ladder is a ceiling, never a mute");
	assert.equal(first.firedWakes[0].checkin, "delivered");

	// Half a day later: held (the widened ceiling — far past one day now
	// that no reply landed? The member's silence grows; the copy holds).
	clock.at += 12 * 3_600_000;
	const held = await mod.heartbeatService.beat();
	assert.equal(held.firedWakes[0].checkin, "held", "the widened rung holds the repeat");
	assert.equal((await entriesOf(mod, sid)).length, 1, "the held copy never burst-delivered");

	// Five days of held silence: the rung opens; the queued copy delivers
	// (never dropped, never burst).
	clock.at += 5 * DAY;
	await mod.heartbeatService.beat();
	assert.equal(notified.length, 2, "the queued check-in delivered on its rung");
	const final = await entriesOf(mod, sid);
	assert.equal(final.length, 2, "exactly the queued check-in delivered — never a burst");
});
