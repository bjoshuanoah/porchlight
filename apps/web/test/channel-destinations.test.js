// PORCH-242: the channel-destination families — the pure client half. The
// family resolver, the resolved-ref save, the stored-config prefill (a
// legacy bare group id reads as the group family exactly as it delivers;
// "conversation:<id>" reads as the conversation family), the destination
// enumeration from the two hub reads, and the honest delivery-failure line
// the run-history surface renders.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
	TIMELINE_DESTINATION,
	destinationCandidates, destinationFamily, deliveryDraftOfDelivery, destinationRef,
} from "../src/jobs-editor-model.js";
import { deliveryBody, deliveryFailureCopy, runRow } from "../src/automations-model.js";
import { jobEditRefusal } from "../src/agent-jobs.js";

test("ac-1: the family resolver names exactly the deliverable families — and nothing else", () => {
	assert.equal(destinationFamily(TIMELINE_DESTINATION), "timeline");
	assert.equal(destinationFamily("conversation:s000001-abcd"), "conversation");
	assert.equal(destinationFamily("grp_9"), "group");
	assert.equal(destinationFamily(" conversation:s000001 "), "conversation");
	assert.equal(destinationFamily("conversation:"), null, "the prefix without its id names no deliverable family");
	assert.equal(destinationFamily("chat:somewhere"), null, "a foreign scheme ref names no deliverable family");
	assert.equal(destinationFamily(""), null);
	assert.equal(destinationFamily(null), null);
});

test("ac-2: the resolved ref of record round-trips — family + id → save → prefill", () => {
	assert.equal(destinationRef("timeline"), "timeline");
	assert.equal(destinationRef("conversation", "s000001-abcd"), `conversation:s000001-abcd`);
	assert.equal(destinationRef("group", "grp_9"), "grp_9");
	assert.equal(destinationRef("group", " grp_9 "), "grp_9");
	assert.equal(destinationRef("conversation", "   "), null, "selection saving requires the resolved destination reference");

	const saved = deliveryBody({
		notifyEnabled: false,
		channelEnabled: true,
		channelDestination: "conversation",
		channelConversationId: " s000001-abcd ",
		channelGroupId: "",
	});
	assert.deepEqual(saved.channel, { enabled: true, destination: `conversation:s000001-abcd` });

	// The stored config prefills the editor: the conversation family reads
	// back with its id; a legacy bare group id reads as the group family
	// exactly as it will deliver.
	const prefill = deliveryDraftOfDelivery({ notify: { enabled: false }, channel: { enabled: true, destination: `conversation:s000001-abcd` } });
	assert.equal(prefill.channelDestination, "conversation");
	assert.equal(prefill.channelConversationId, "s000001-abcd");
	assert.equal(prefill.channelGroupId, "");
	const legacy = deliveryDraftOfDelivery({ channel: { enabled: true, destination: "grp_9" } });
	assert.equal(legacy.channelDestination, "group");
	assert.equal(legacy.channelGroupId, "grp_9");
});

test("ac-2: the enumeration of record offers exactly what the member is part of", () => {
	const rows = destinationCandidates(
		{ conversations: [{ id: "s1", label: "Weekly plans" }, { id: "s2", preview: "the fallback preview line" }, { label: "no id" }] },
		{ groups: [{ _id: "grp_a", name: "Family", isMember: true }, { _id: "grp_b", name: "Foreign", isMember: false }, { name: "no id", isMember: true }] },
	);
	assert.deepEqual(rows.conversations, [
		{ id: "s1", label: "Weekly plans" },
		{ id: "s2", label: "the fallback preview line" },
	]);
	assert.deepEqual(rows.groups, [{ id: "grp_a", label: "Family" }], "a group the member does not hold never offers");
	// A failed read resolves its family empty — never an option the picker
	// cannot back.
	assert.deepEqual(destinationCandidates(null, null), { conversations: [], groups: null });
});

test("ac-3: the editor's refusal names the missing destination at the field", () => {
	const base = { title: "Drink water", instructions: "Drink water on schedule.", schedule: { kind: "recurring", class: "daily", time: "15:00" } };
	assert.equal(
		jobEditRefusal({ ...base, delivery: { channelEnabled: true, channelDestination: "conversation", channelConversationId: " " } }),
		"A channel switch that is on names its explicit destination — pick the conversation it posts into. No implicit destination, ever.",
	);
	assert.equal(jobEditRefusal({ ...base, delivery: { channelEnabled: true, channelDestination: "conversation", channelConversationId: "s1" } }), null);
	assert.equal(jobEditRefusal({ ...base, delivery: { channelEnabled: true, channelDestination: "group", channelGroupId: "" } }), "A channel switch that is on names its explicit destination — a channel or the Porchlight timeline. No implicit destination, ever.");
});

test("ac-3: the honest delivery-failure line renders the refusal — nothing fakes success", () => {
	const run = runRow({
		runId: "run_1", outcome: "success", log: "done",
		deliveryResults: [{ kind: "channel", status: "failed", destination: "conversation:s9", error: "That conversation is not on your agent's stream." }],
	});
	assert.ok(Array.isArray(run.deliveryResults));
	assert.equal(
		deliveryFailureCopy(run.deliveryResults[0]),
		"Channel post to conversation:s9 failed: That conversation is not on your agent's stream.",
	);
	// The reason field (no error text) and foreign/family rows render too.
	assert.equal(deliveryFailureCopy({ kind: "channel", status: "failed", reason: "no explicit destination on the job's channel switch" }), "Channel post failed: no explicit destination on the job's channel switch");
	assert.equal(deliveryFailureCopy({ kind: "notify", status: "failed", reason: "the plain notification failed" }), "Notification failed: the plain notification failed");
	// Non-failures render nothing (a delivered row is not a failure line).
	assert.equal(deliveryFailureCopy({ kind: "channel", status: "delivered" }), null);
	// A run row without a run id never renders at all.
	assert.equal(runRow({ outcome: "failure" }), null);
});
