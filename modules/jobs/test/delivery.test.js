// PORCH-204: the delivery law — per-recipient routing (the agent path vs
// the plain notification), the running/delivering agent split the per-
// recipient resolution carries, the logged fallback that never drops a
// result silently, the automation-attributed channel post with its
// explicit destination, and the silent run that stays silent while it
// still logs its outcome and delivery decisions.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDelivery, fakeEngine, seedJob, wiredEngine } from "./helpers/fakes.js";
import { TIMELINE_DESTINATION, destinationFamily, deliveryInstruction } from "../src/services/delivery.service.js";

const NOW = "2026-12-15T17:00:00.000Z";

function notifyLog() {
	const calls = [];
	return { calls, notify: async ({ networkId, targetDids, excerpt }) => { calls.push({ networkId, targetDids, excerpt }); return { sent: targetDids.length, skipped: 0 }; } };
}

function turnLog({ agents = new Set() } = {}) {
	const calls = [];
	return {
		calls,
		deliverTurn: async ({ did }) => {
			calls.push({ did });
			if (!agents.has(did)) {
				const error = new Error("Name your agent first — the conversation opens once it exists.");
				error.code = "E_AGENT_REQUIRED";
				throw error;
			}
			// PORCH-335: the turn machinery resolves the settled verdict of
			// record — `reported` carries the reply truth the resolver
			// verifies before any delivered stamp.
			return { turnId: `turn_${did.replace(/[^a-z]/g, "")}`, verdict: "report", reported: true };
		},
	};
}

function postLog() {
	const calls = [];
	return { calls, post: async ({ job, destination, text }) => { calls.push({ jobId: job._id, destination, text }); return { postId: "post_123" }; } };
}

const runRow = { _id: "run_abc", jobId: "job_1", ownerId: "did:porch:alice", outcome: "success", log: "Lights still on.", firedAt: NOW };
const jobRow = {
	_id: "job_1",
	ownerId: "did:porch:alice",
	title: "Check guest house",
	instructions: "Check the porch lights.",
	kind: "scheduled",
	delivery: {
		notify: { enabled: true, recipients: ["did:porch:bob", "did:porch:carol"] },
		channel: { enabled: false },
	},
};

test("ac-1: a recipient with an enabled agent receives through that agent; a recipient without one receives the plain notification", async () => {
	const turns = turnLog({ agents: new Set(["did:porch:bob"]) });
	const pushes = notifyLog();
	const { delivery } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, resolveNetworkId: async () => "net_1" });
	const results = await delivery.resolveDelivery({ job: jobRow, run: runRow });
	assert.equal(results.length, 2);
	const bob = results.find((row) => row.recipientId === "did:porch:bob");
	const carol = results.find((row) => row.recipientId === "did:porch:carol");
	// Bob's agent exists (presence IS the enablement law) — the agent path.
	assert.equal(bob.route, "agent");
	assert.equal(bob.status, "delivered");
	assert.equal(turns.calls.filter((call) => call.did === "did:porch:bob").length, 1);
	// Carol holds no agent — the normal Porchlight notification, not an error.
	assert.equal(carol.route, "notification");
	assert.equal(carol.status, "delivered");
	assert.equal(carol.fallback, undefined);
	assert.equal(carol.reason, "no enabled agent — the plain notification is the route");
	// The plain route rides the push send pipeline per member (master
	// switch, event toggle, live membership resolve at send time).
	assert.deepEqual(pushes.calls.map((call) => call.targetDids).flat(), ["did:porch:carol"]);
	// The instruction copy composes the job's own words + the result of record.
	assert.match(deliveryInstruction(jobRow, runRow), /Check guest house/);
	assert.match(deliveryInstruction(jobRow, runRow), /Lights still on\./);
});

test("ac-2: the delivering agent resolves per recipient — every recipient's OWN agent drives the delivery, never the job's", async () => {
	// Alice's job runs under her agent; bob AND carol both hold agents.
	const turns = turnLog({ agents: new Set(["did:porch:bob", "did:porch:carol", "did:porch:alice"]) });
	const pushes = notifyLog();
	const { delivery } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, resolveNetworkId: async () => "net_1" });
	const results = await delivery.resolveDelivery({ job: jobRow, run: runRow });
	// The fire's run row never names the delivering agent: routing rides
	// the recipient's did — turn machinery keyed per recipient.
	assert.deepEqual(turns.calls.map((call) => call.did), ["did:porch:bob", "did:porch:carol"]);
	assert.ok(turns.calls.every((call) => call.did !== "did:porch:alice"));
	assert.ok(results.every((row) => row.route === "agent" && row.recipientId !== "did:porch:alice"));
});

test("ac-3: an agent-path failure falls back to the plain notification — the failure and the fallback are logged on the run record", async () => {
	const turns = { deliverTurn: async () => { throw new Error("the inference provider is unreachable"); } };
	const pushes = notifyLog();
	const { delivery, auditRows } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, resolveNetworkId: async () => "net_1" });
	const results = await delivery.resolveDelivery({ job: jobRow, run: runRow });
	assert.equal(results.length, 2);
	for (const row of results) {
		assert.equal(row.status, "delivered");
		assert.equal(row.route, "notification");
		assert.equal(row.fallback, true);
		assert.match(row.error, /inference provider is unreachable/);
	}
	assert.equal(pushes.calls.length, 2);
	assert.deepEqual(pushes.calls.map((call) => call.excerpt), ["Check guest house — the job succeeded. Result: Lights still on.", "Check guest house — the job succeeded. Result: Lights still on."]);
	// Every delivery result is audited — the fallback lands on the trail.
	assert.equal(auditRows.filter((row) => row.type === "job-delivery").length, 2);
	assert.ok(auditRows.every((row) => row.type === "job-delivery" ? row.outcome === "recorded" : true));
});

test("ac-3: the fallback's own failure stays a failed delivery — logged, never silent", async () => {
	const turns = { deliverTurn: async () => { throw new Error("provider down"); } };
	const notify = async () => { throw new Error("the push pipeline refused"); };
	const { delivery, auditRows } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify, resolveNetworkId: async () => "net_1" });
	const results = await delivery.resolveDelivery({ job: jobRow, run: runRow });
	assert.ok(results.every((row) => row.status === "failed" && row.fallback === true && /push pipeline refused/.test(row.error)));
	assert.equal(auditRows.filter((row) => row.type === "job-delivery" && row.outcome === "failed").length, 2);
});

test("ac-3 (PORCH-335): delivered means delivered — a settled turn without a visible reply is an undelivered agent path taking the fallback", async () => {
	// The Dec 20 live exhibit: the delivery turn settled hollow (no agent
	// message ever landed), yet the row stamped delivered, route agent.
	// The stamp now rides the turn's reported artifact of record.
	const turns = { deliverTurn: async () => ({ turnId: "turn_hollow", verdict: "quiet", reported: false }) };
	const pushes = notifyLog();
	const { delivery } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, resolveNetworkId: async () => "net_1" });
	const results = await delivery.resolveDelivery({ job: jobRow, run: runRow });
	assert.equal(results.length, 2);
	for (const row of results) {
		assert.equal(row.status, "delivered", "the fallback DID deliver — the plain notification is the artifact");
		assert.equal(row.route, "notification");
		assert.equal(row.fallback, true);
		assert.match(row.error, /settled without a visible agent reply/);
	}
	assert.equal(pushes.calls.length, 2, "the plain notification fired for every recipient, never dropped silently");
});

test("ac-3 (PORCH-335): a delivery turn resolving no verdict is unverifiable — no delivered stamp is claimed, the fallback carries it", async () => {
	const turns = { deliverTurn: async () => undefined };
	const pushes = notifyLog();
	const { delivery, auditRows } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, resolveNetworkId: async () => "net_1" });
	const results = await delivery.resolveDelivery({ job: jobRow, run: runRow });
	assert.equal(results.length, 2);
	assert.ok(results.every((row) => row.status === "delivered" && row.route === "notification" && row.fallback === true), JSON.stringify(results));
	assert.ok(results.every((row) => /without a verifiable verdict/.test(row.error)), JSON.stringify(results));
	// The dead stamp never lands on the run record: the resolution rows
	// name the fallback, never a route agent + delivered claim.
	assert.ok(auditRows.filter((row) => row.type === "job-delivery").every((row) => row.detail.route === "notification" && row.detail.status === "delivered"), JSON.stringify(auditRows));
});

test("ac-3 (PORCH-335): the raw settled entry's visible reply IS the artifact — scheduledTurn's settled result stamps delivered", async () => {
	// The hub's real seam resolves scheduledTurn's raw settled result:
	// { turnId, session, answer: {id, text}, ... } — no verdict wrapper.
	const turns = { deliverTurn: async () => ({ turnId: "turn_raw", session: "s1", answer: { id: "e1", text: "Bins go out Sunday night — don't forget." } }) };
	const pushes = notifyLog();
	const { delivery } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, resolveNetworkId: async () => "net_1" });
	const results = await delivery.resolveDelivery({ job: jobRow, run: runRow });
	assert.equal(results.filter((row) => row.kind === "notify").length, 2);
	assert.ok(results.every((row) => row.kind === "notify" && row.route === "agent" && row.status === "delivered"), JSON.stringify(results));
	assert.equal(pushes.calls.length, 0, "no plain notification rode — the agent reply was the delivery");
	// An empty settled entry composes nothing visible — no artifact.
	const empty = { deliverTurn: async () => ({ turnId: "turn_empty", answer: { id: "e2", text: "   " } }) };
	const pushes2 = notifyLog();
	const { delivery: gate } = await fakeDelivery({ now: () => NOW, deliverTurn: empty.deliverTurn, notify: pushes2.notify, resolveNetworkId: async () => "net_1" });
	const rows = await gate.resolveDelivery({ job: jobRow, run: runRow });
	assert.ok(rows.every((row) => row.route === "notification" && row.fallback === true), JSON.stringify(rows));
});

test("ac-3: unwired seams resolve failed deliveries, never fake successes", async () => {
	// A turn-only wiring: deliverTurn resolves (and here the recipient holds
	// no agent), but the plain-notification seam is absent — the plain
	// route can't complete, and that is a FAILED delivery on the record.
	const turns = turnLog({ agents: new Set() });
	const turnOnly = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn });
	const plain = await turnOnly.delivery.resolveDelivery({ job: { ...jobRow, delivery: { notify: { enabled: true, recipients: ["did:porch:bob"] }, channel: { enabled: false } } }, run: runRow });
	assert.equal(plain[0].status, "failed");
	assert.match(plain[0].reason, /notification seam is not wired/);
	// A bare wiring — nothing at all: the resolution states the turn seam's
	// absence honestly.
	const bare = await fakeDelivery({ now: () => NOW });
	const bareRows = await bare.delivery.resolveDelivery({ job: { ...jobRow, delivery: { notify: { enabled: true, recipients: ["did:porch:bob"] }, channel: { enabled: false } } }, run: runRow });
	assert.equal(bareRows[0].status, "failed");
	assert.equal(bareRows[0].route, "agent");
	assert.match(bareRows[0].reason, /turn seam is not wired/);
});

test("ac-4: the channel switch posts to its explicit destination through the automation-attributed write", async () => {
	const posts = postLog();
	const { delivery } = await fakeDelivery({ now: () => NOW, post: posts.post, resolveNetworkId: async () => "net_1" });
	// The timeline destination as authored at edit time.
	const timelineJob = { ...jobRow, delivery: { notify: { enabled: false }, channel: { enabled: true, destination: TIMELINE_DESTINATION } } };
	const results = await delivery.resolveDelivery({ job: timelineJob, run: runRow });
	assert.equal(results.length, 1);
	assert.equal(results[0].kind, "channel");
	assert.equal(results[0].destination, TIMELINE_DESTINATION);
	assert.equal(results[0].postId, "post_123");
	assert.deepEqual(posts.calls[0], { jobId: "job_1", destination: TIMELINE_DESTINATION, text: "Check guest house — the job succeeded. Result: Lights still on." });
	// A group destination rides as authored (the hub's post seam maps it).
	await delivery.resolveDelivery({ job: { ...jobRow, delivery: { channel: { enabled: true, destination: "grp_9" } } }, run: runRow });
	assert.equal(posts.calls[1].destination, "grp_9");
	// A failed post write is a failed delivery — audited, never silent.
	const failingPost = async () => { throw new Error("the group refuses automations"); };
	const failed = await fakeDelivery({ now: () => NOW, post: failingPost });
	const rows = await failed.delivery.resolveDelivery({ job: { ...jobRow, delivery: { channel: { enabled: true, destination: "grp_9" } } }, run: runRow });
	assert.equal(rows[0].status, "failed");
	assert.match(rows[0].error, /group refuses automations/);
});

// PORCH-334: the dead-payload resolution — a verdict that is not a
// success carries no result the job exists to deliver, every enabled
// switch resolves its honest failed row naming the run's own verdict,
// and no seam fires (no post, no agent turn, no plain notification).
test("ac-3: a run with no result payload resolves honest failed rows — no green light on a dead payload", async () => {
	const turns = turnLog({ agents: new Set(["did:porch:bob"]) });
	const pushes = notifyLog();
	const posts = postLog();
	const { delivery, auditRows } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, post: posts.post });
	const deadJob = { ...jobRow, delivery: { notify: { enabled: true, recipients: ["did:porch:bob", "did:porch:carol"] }, channel: { enabled: true, destination: "conversation:s000022-8dec5b33" } } };
	for (const outcome of ["non-outcome", "failure"]) {
		const rows = await delivery.resolveDelivery({ job: deadJob, run: { ...runRow, outcome, log: null } });
		assert.equal(rows.length, 3, `three dead rows for ${outcome}`);
		assert.ok(rows.every((row) => row.status === "failed"), `every dead row is a failed decision for ${outcome}`);
		assert.ok(rows.every((row) => /no result of the job exists to deliver/.test(row.reason)), `the reason names the dead payload for ${outcome}`);
		assert.ok(rows.find((row) => row.kind === "channel" && row.destination === "conversation:s000022-8dec5b33"));
		assert.ok(rows.find((row) => row.kind === "notify" && row.recipientId === "did:porch:bob"));
	}
	// No member-visible artifact was produced for the dead run.
	assert.equal(turns.calls.length, 0);
	assert.equal(pushes.calls.length, 0);
	assert.equal(posts.calls.length, 0);
	// The audit names every dead row failed, never recorded.
	assert.equal(auditRows.filter((row) => row.type === "job-delivery" && row.outcome === "failed").length, 6);
	// The discriminator is the payload itself: the SAME non-success verdict
	// with the fired turn's reply riding the run (the reminder class — the
	// message IS the work) delivers exactly as before.
	const withReply = await delivery.resolveDelivery({ job: { ...jobRow, delivery: { notify: { enabled: true, recipients: ["did:porch:bob"] }, channel: { enabled: false } } }, run: { ...runRow, outcome: "non-outcome", hasReply: true } });
	assert.equal(withReply[0].status, "delivered");
	assert.equal(withReply[0].route, "agent");
});

test("ac-5: both switches off resolves silently — no member-visible artifact exists, the run still records its delivery decision", async () => {
	const turns = turnLog({ agents: new Set() });
	const pushes = notifyLog();
	const posts = postLog();
	const { delivery } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, post: posts.post });
	const silentJob = { ...jobRow, delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } } };
	const results = await delivery.resolveDelivery({ job: silentJob, run: runRow });
	assert.deepEqual(results.map((row) => ({ kind: row.kind, status: row.status })), [{ kind: "none", status: "silent" }]);
	assert.equal(turns.calls.length, 0);
	assert.equal(pushes.calls.length, 0);
	assert.equal(posts.calls.length, 0);
});

test("the delivery resolution is idempotent — a run whose rows exist never re-resolves", async () => {
	const turns = turnLog({ agents: new Set(["did:porch:bob"]) });
	const pushes = notifyLog();
	const { delivery } = await fakeDelivery({ now: () => NOW, deliverTurn: turns.deliverTurn, notify: pushes.notify, resolveNetworkId: async () => "net_1" });
	const first = await delivery.resolveDelivery({ job: jobRow, run: runRow });
	const turnsAfterFirst = turns.calls.length;
	const pushesAfterFirst = pushes.calls.length;
	const second = await delivery.resolveDelivery({ job: jobRow, run: { ...runRow, deliveryResults: first } });
	assert.deepEqual(second, first);
	assert.equal(turns.calls.length, turnsAfterFirst);
	assert.equal(pushes.calls.length, pushesAfterFirst);
});

test("integration: the run's verdict lands its deliveryResults — the agent's completion surface settles, then the delivery resolves", async () => {
	// Fire -> the agent turns (its job_complete tool call rides INSIDE the
	// turn, exactly the hub order) -> the completion settles the run and
	// the delivery layer resolves the verdict (bob has an agent; carol does
	// not).
	const turns = turnLog({ agents: new Set(["did:porch:bob"]) });
	let notifyCalls = 0;
	const notify = async ({ targetDids }) => { notifyCalls += 1; return { sent: targetDids.length, skipped: 0 }; };
	let engineRef = null;
	const { engine, runs } = await wiredEngine({
		now: () => NOW,
		fire: async ({ ownerId, _id }) => {
			await engineRef.recordCompletion({ memberId: ownerId, jobId: _id, outcome: "success", log: "Lights still on." });
			return { toolsUsed: ["job_complete"] };
		},
		deliverTurn: turns.deliverTurn,
		notify,
		resolveNetworkId: async () => "net_1",
	});
	engineRef = engine;
	await seedJob(engine, { ownerId: "did:porch:alice", schedule: { spec: { class: "daily", time: "18:00" }, tz: null }, delivery: { notify: { enabled: true, recipients: ["did:porch:bob", "did:porch:carol"] } } });
	await engine.tick("2026-12-15T18:00:00.000Z");
	const settled = await runs.find({});
	assert.equal(settled.length, 1);
	assert.equal(settled[0].outcome, "success");
	assert.equal(settled[0].deliveryResults.length, 2);
	const bob = settled[0].deliveryResults.find((row) => row.recipientId === "did:porch:bob");
	const carol = settled[0].deliveryResults.find((row) => row.recipientId === "did:porch:carol");
	assert.equal(bob.route, "agent");
	assert.equal(carol.route, "notification");
	assert.equal(carol.reason, "no enabled agent — the plain notification is the route");
	assert.equal(notifyCalls, 1);
	// The agent path is ATTEMPTED per recipient; a member without an agent
	// refuses at the presence gate (scheduledTurn's E_AGENT_REQUIRED — no
	// turn ever runs for them) and the plain route takes over. The turn
	// machinery keyed per recipient is exactly the delivering-agent law.
	assert.deepEqual(turns.calls.map((call) => call.did), ["did:porch:bob", "did:porch:carol"]);
	// The finalize that follows NEVER re-delivers — the rows exist once.
	const stored = await runs.findOne({ _id: settled[0]._id });
	assert.ok(stored.deliveredAt);
});

test("integration: a failed verdict resolves honest failed delivery rows — no green light posts for a run with no result", async () => {
	let engineRef = null;
	const { engine, runs } = await wiredEngine({
		now: () => NOW,
		fire: async ({ ownerId, _id }) => {
			await engineRef.recordCompletion({ memberId: ownerId, jobId: _id, outcome: "failure", log: null });
			return { toolsUsed: ["job_complete"] };
		},
		deliverTurn: async () => { throw new Error("no seam should fire for a dead payload"); },
		notify: async () => { throw new Error("no notification should fire for a dead payload"); },
		post: async () => { throw new Error("no post should write for a dead payload"); },
		resolveNetworkId: async () => "net_1",
	});
	engineRef = engine;
	await seedJob(engine, { ownerId: "did:porch:alice", schedule: { spec: { class: "daily", time: "18:00" }, tz: null }, delivery: { notify: { enabled: true, recipients: ["did:porch:carol"] } } });
	await engine.tick("2026-12-15T18:00:00.000Z");
	const settled = await runs.find({});
	assert.equal(settled[0].outcome, "failure");
	// The dead payload never stamps delivered: the row is the honest
	// failed decision naming the run's own verdict.
	assert.equal(settled[0].deliveryResults.length, 1);
	assert.equal(settled[0].deliveryResults[0].status, "failed");
	assert.equal(settled[0].deliveryResults[0].outcome, "failure");
	assert.match(settled[0].deliveryResults[0].reason, /the run failed — no result of the job exists to deliver/);
});

test("integration: a non-outcome run resolves honest failed delivery rows — the no-verdict truth names itself, nothing delivers", async () => {
	const { engine, runs } = await wiredEngine({
		now: () => NOW,
		fire: async () => ({ toolsUsed: ["job_schedule"] }),
		deliverTurn: async () => { throw new Error("no seam should fire for a dead payload"); },
		notify: async () => { throw new Error("no notification should fire for a dead payload"); },
		resolveNetworkId: async () => "net_1",
	});
	await seedJob(engine, { ownerId: "did:porch:alice", schedule: { spec: { class: "daily", time: "18:00" }, tz: null }, delivery: { notify: { enabled: true, recipients: ["did:porch:bob"] } } });
	await engine.tick("2026-12-15T18:00:00.000Z");
	// No completion verdict ever landed — the settled turn logs its
	// non-outcome and the delivery resolves the honest dead row against it.
	const settled = await runs.find({});
	assert.equal(settled[0].outcome, "non-outcome");
	assert.equal(settled[0].deliveryResults[0].status, "failed");
	assert.equal(settled[0].deliveryResults[0].outcome, "non-outcome");
	assert.match(settled[0].deliveryResults[0].reason, /settled without a completion verdict — no result of the job exists to deliver/);
});

test("integration: a skipped-forward run resolves no delivery — no verdict exists to deliver", async () => {
	let notifyCalls = 0;
	const { engine, runs } = await wiredEngine({
		now: () => NOW,
		fire: async () => { throw new Error("never reached"); },
		notify: async () => { notifyCalls += 1; return { sent: 1, skipped: 0 }; },
		resolveNetworkId: async () => "net_1",
	});
	await seedJob(engine, { ownerId: "did:porch:alice", delivery: { notify: { enabled: true, recipients: ["did:porch:bob"] } }, schedule: { spec: { class: "daily", time: "15:00" }, tz: null } });
	await engine.tick("2026-12-17T18:00:00.000Z");
	const skipped = await runs.find({});
	assert.ok(skipped.every((row) => row.outcome === "skipped-forward" ? row.deliveryResults.length === 0 : true));
	assert.equal(notifyCalls, 0);
});

test("an engine assembled without a delivery layer records nothing invented — the run's deliveryResults stay empty", async () => {
	let engineRef = null;
	const { engine, runs } = await fakeEngine({ now: () => NOW, fire: async ({ ownerId, _id }) => {
		await engineRef.recordCompletion({ memberId: ownerId, jobId: _id, outcome: "success", log: "done" });
		return { toolsUsed: ["job_complete"] };
	} });
	engineRef = engine;
	await seedJob(engine, { ownerId: "did:porch:alice", schedule: { spec: { class: "daily", time: "18:00" }, tz: null }, delivery: { notify: { enabled: true, recipients: ["did:porch:bob"] } } });
	await engine.tick("2026-12-15T18:00:00.000Z");
	const stored = await runs.findOne({});
	assert.equal(stored.outcome, "success");
	assert.deepEqual(stored.deliveryResults, []);
	assert.equal(stored.deliveredAt, undefined);
});

// PORCH-242: the destination family of record — the timeline catch-all, the
// "conversation:<id>" conversation family, a bare group id, and nothing
// else; a family the write path cannot deliver to resolves null.
test("ac-1: destinationFamily resolves exactly the families the write path can deliver to", () => {
	assert.equal(destinationFamily(TIMELINE_DESTINATION), "timeline");
	assert.equal(destinationFamily("conversation:s000001-abcd1234"), "conversation");
	assert.equal(destinationFamily("grp_9"), "group");
	assert.equal(destinationFamily(" conversation:s000001 "), "conversation");
	assert.equal(destinationFamily("conversation:"), null);
	assert.equal(destinationFamily("chat:somewhere"), null);
	assert.equal(destinationFamily(""), null);
	assert.equal(destinationFamily(null), null);
});

// The channel path carries the resolved ref of record verbatim — the
// conversation destination reaches the post seam as its own family ref
// (the hub's seam resolves the family; the engine never rewrites it).
test("ac-2: a conversation destination rides the channel post seam as its resolved ref", async () => {
	const posts = postLog();
	const { delivery } = await fakeDelivery({ now: () => NOW, post: posts.post });
	const conversationJob = { ...jobRow, delivery: { notify: { enabled: false }, channel: { enabled: true, destination: "conversation:s000001-abcd1234" } } };
	const results = await delivery.resolveDelivery({ job: conversationJob, run: runRow });
	assert.equal(results.length, 1);
	assert.equal(results[0].kind, "channel");
	assert.equal(results[0].status, "delivered");
	assert.equal(posts.calls[0].destination, "conversation:s000001-abcd1234");
	assert.equal(posts.calls[0].text, "Check guest house — the job succeeded. Result: Lights still on.");
});
