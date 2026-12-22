// topic-name-gate.test.js — PORCH-300: the topic-name charset gate at the
// write seam (seam encoding), the guard's refusal-copy split, and the
// regression pin on poisoned topic names. The bug of record: a topic name
// carrying a traversal fragment ("...." reads to the storage guard exactly
// as a traversal attempt) composed a `note:` key the guard must refuse, and
// the [Notes] ride killed every compose of the conversation whose active
// pointer named it — the turn settled silently as an empty turn_end (the
// dead sends of s000002-ef35ec1d, PORCH-299's review of record).

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, MapBackend, AgentIsolationError, createMemberStores, TopicsStore, SessionsStore } from "../src/index.js";
import { ensureSafeTopicName, safeTopicName } from "../src/topics.js";

test("safeTopicName encodes the key-poisoning fragments at the seam boundary", () => {
	// The name of record (s000002-ef35ec1d's active topic): four ASCII dots
	// compose `note:I mean, I technically contributed....:` — the guard
	// refuses any key carrying "..".
	assert.equal(safeTopicName("I mean, I technically contributed...."), "I mean, I technically contributed.");
	assert.equal(safeTopicName("a..b"), "a.b");
	assert.equal(safeTopicName("no/separators:allowed?"), "no separators:allowed?");
	assert.equal(safeTopicName("a member:fan:of colons"), "a memberfan:of colons");
	assert.equal(safeTopicName(":leading separator"), "leading separator");
	// Already-safe names ride through verbatim (idempotent).
	const plain = "Just a normal topic";
	assert.equal(safeTopicName(plain), plain);
});

test("ensureSafeTopicName refuses in plain family language when no words survive", () => {
	// Every fragment reduced away leaves nothing to name a topic with.
	assert.throws(
		() => ensureSafeTopicName("///"),
		/Topic names stay readable/,
	);
	assert.throws(
		() => ensureSafeTopicName(". . ."),
		/Topic names stay readable/,
	);
	// A dot-only name was never words — no fragment survives → refuse
	// (the family language of the gate).
	assert.throws(
		() => ensureSafeTopicName("..."),
		/Topic names stay readable/,
	);
	// Words with punctuation survive: the gate changes only the
	// key-poisoning fragments.
	assert.equal(ensureSafeTopicName("Wait — really?"), "Wait — really?");
});

test("TopicsStore.ensure normalizes the name at the write seam and keeps lookups idempotent", async () => {
	const backend = new MapBackend();
	const stores = createMemberStores({ memberId: "alice", backend, refuse: () => {} });
	const topics = new TopicsStore({ store: stores.topics });
	const created = await topics.ensure("I mean, I technically contributed....");
	assert.equal(created.name, "I mean, I technically contributed.");
	// idempotent: the same raw name resolves to the SAME record
	const again = await topics.ensure("I mean, I technically contributed....");
	assert.equal(again.id, created.id);
	assert.equal(again.name, "I mean, I technically contributed.");
	const list = await topics.list();
	assert.deepEqual(list.map((t) => t.name), ["I mean, I technically contributed."]);
});

test("SessionsStore.setActiveTopic never takes a raw form the storage guard must refuse", async () => {
	const backend = new MapBackend();
	const stores = createMemberStores({ memberId: "alice", backend, refuse: () => {} });
	const sessions = new SessionsStore({ store: stores.sessions });
	await sessions.create({ id: "s1" });
	const record = await sessions.setActiveTopic("s1", "I mean, I technically contributed....");
	assert.equal(record.activeTopic, "I mean, I technically contributed.");
	// An all-fragments name refuses at the write seam — the pointer stays
	// on its safe prior name.
	await assert.rejects(() => sessions.setActiveTopic("s1", ".."), /Topic names stay readable/);
	const reread = await sessions.get("s1");
	assert.equal(reread.activeTopic, "I mean, I technically contributed.");
});

// ac-3: the refusal copy splits the defect classes. A shape defect names
// the shape (never a false cross-member accusation); the cross-member copy
// is reserved for a genuine namespace-forging attempt. Fixtures are
// member-scoped only — no other member's store is ever touched.
test("guard refusal copy: shape defects name the shape; cross-member copy only for a forging attempt", async () => {
	const backend = new MapBackend();
	const stores = createMemberStores({ memberId: "alice", backend, refuse: () => {} });

	// The shape refusal of record — the exact key the [Notes] ride
	// composed on the live hub before the gate.
	await assert.rejects(
		() => stores.notes.list("note:I mean, I technically contributed....:"),
		(error) => {
			assert.ok(error instanceof AgentIsolationError);
			assert.match(error.message, /the key is not a valid member key/);
			assert.match(error.message, /traversal fragment \("\.\."\)/);
			assert.ok(!error.message.includes("cross-member state access"), "a shape refusal never carries the cross-member copy");
			return true;
		},
	);
	await assert.rejects(
		() => stores.memory.get("a/../b"),
		(error) => {
			assert.match(error.message, /path separator \("\/"\)/);
			assert.match(error.message, /traversal fragment \("\.\."\)/);
			return true;
		},
	);
	await assert.rejects(
		() => stores.memory.get(":leading"),
		(error) => {
			assert.match(error.message, /leading namespace separator/);
			return true;
		},
	);
	// A "member:" fragment riding mid-key is refused (fail closed,
	// unchanged) but honestly — a shape defect, not a cross-member
	// accusation against the acting member.
	await assert.rejects(
		() => stores.memory.get("topic:member:cool:mid"),
		(error) => {
			assert.match(error.message, /namespace fragment \("member:"\)/);
			assert.ok(!error.message.includes("claims another member's namespace"));
			return true;
		},
	);
	// The genuine cross-member attempt keeps the cross-member copy.
	await assert.rejects(
		() => stores.memory.get("member:other:memory:entry:e1"),
		(error) => {
			assert.match(error.message, /cross-member state access fails closed/);
			assert.match(error.message, /claims another member's namespace/);
			return true;
		},
	);
});

// ac-6 regression pin: a conversation whose topic name carries ".."
// composes a turn cleanly — the name normalized at the write leaves the
// pointer on a safe name and the [Notes] ride composes a key the storage
// guard accepts. This test fails on any compose that dies at the [Notes]
// ride (the [Notes] ride reads note:<activeTopic>: before the inference
// call, so a poisoned pointer kills the turn before any answer).
test("a turn in a conversation whose topic name carries '..' composes cleanly", async () => {
	const answers = [];
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "local-server",
			complete: async ({ messages }) => {
				answers.push(messages[0].content);
				return { text: "composed reply", modelId: "glm-5.3" };
			},
		},
	});
	const entity = runtime.agentFor("alice");
	// The conversation record precedes its boundary move (the runtime's
	// session registry; the hub's #resolveSession mints it on the member's
	// own send surface).
	await entity.sessions.create({ id: "conv-poison" });
	// The manual boundary move of record: the poisoned topic name is the
	// conversation's new active topic.
	const first = await entity.runTurn({ text: "hello there", topic: "I mean, I technically contributed....", session: "conv-poison" });
	assert.equal(first.text, "composed reply", "the first turn composed — never a silent die at the [Notes] ride");

	// The pointer of record carries the key-safe name.
	const sessions = await entity.sessions.get("conv-poison");
	assert.equal(sessions.activeTopic, "I mean, I technically contributed.");
	assert.ok(!sessions.activeTopic.includes(".."), "the pointer never takes a raw form the storage guard must refuse");

	// The second turn rides the pointer — the [Notes] ride composes clean.
	const second = await entity.runTurn({ text: "and again", session: "conv-poison" });
	assert.equal(second.text, "composed reply");
	assert.equal(answers.length, 2, "both turns reached the inference call");

	// The user rows group under the normalized name (the entries' topic of
	// record is the pointer's own key-safe form).
	const rows = await entity.memory.bySession("conv-poison");
	assert.deepEqual(
		rows.filter((e) => e.role === "user").map((e) => e.topic),
		["I mean, I technically contributed.", "I mean, I technically contributed."],
	);
});

test("the notes tool composes keys from the record's normalized name — a poisoned spelling still lands", async () => {
	const backend = new MapBackend();
	const stores = createMemberStores({ memberId: "alice", backend, refuse: () => {} });
	const topics = new TopicsStore({ store: stores.topics });
	// Direct notes-store proof at the seam: the guard accepts the keys the
	// normalized name composes.
	const ensured = await topics.ensure("sneaky..topic");
	const note = { id: "n-x", topic: ensured.name, text: "a real note", at: new Date().toISOString() };
	await stores.notes.set(`note:${ensured.name}:${note.id}`, note);
	const rows = await stores.notes.list(`note:${ensured.name}:`);
	assert.deepEqual(rows.map((r) => r.value), [note]);
	assert.equal(rows.length, 1);
});
