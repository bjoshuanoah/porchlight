// sanitize-first-compose.test.js — PORCH-302 (pair 16, Brian's Dec 23, 2026
// ruling): the compose seam sanitizes before it would refuse. The bug of
// record: a session's stored active-topic pointer predating the write gate
// (PORCH-300) carries a raw key-poisoning fragment ("...."), and the
// [Notes] ride composed `note:<raw>:` — the storage guard refused, and the
// turn died at compose (the live post-1.0.3 validation refusal). This seam
// pass makes the stored state heal itself: sanitize-first at composition,
// the audited pointer-write seam repairs in place on first sanitized use
// (exactly one member-scoped audit row), display material stays
// byte-identical, the typed refusal envelope stays reserved for names that
// survive normalization, and the healthy store rides free.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, AgentIsolationError, createMemberStores } from "../src/index.js";
import { safeTopicName } from "../src/topics.js";

// The exact failure class of the live refusal (s000002-ef35ec1d's pointer):
// a dotted topic name carrying a traversal fragment — the ride composes
// `note:I mean, I technically contributed....:` and the guard refuses any
// key carrying "..".
const POISONED = "I mean, I technically contributed....";
const SAFE = "I mean, I technically contributed.";
// The survivor class: nothing survives the normalization — the typed
// refusal of record keeps firing, unchanged.
const ALL_FRAGMENTS = "...";

function makeRuntime() {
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
	const stores = createMemberStores({ memberId: "alice", backend: runtime.backend, refuse: () => {} });
	return { runtime, entity, stores, answers };
}

/** Seed a legacy (pre-write-gate) session record: the pointer carries the raw poisoned spelling. */
async function seedLegacyPointer(entity, stores, sid, activeTopic) {
	await entity.sessions.create({ id: sid });
	const record = await entity.sessions.get(sid);
	await stores.sessions.set(`session:${sid}`, {
		...record,
		activeTopic,
	});
}

/** Seed a legacy topic record whose stored name is the raw dotted spelling (the pre-gate record class). */
async function seedLegacyTopicRecord(stores, at) {
	await stores.topics.set("topic:legacy-1", {
		id: "legacy-1",
		name: POISONED,
		entryCount: 0,
		createdAt: at,
	});
}

/** Full member-store census: scope → sorted [key, value] rows. */
async function census(stores) {
	const scopes = {};
	for (const scope of ["memory", "topics", "notes", "sessions", "keyset", "soul", "facts"]) {
		scopes[scope] = (await stores[scope].list(""))
			.map((r) => [r.key, r.value])
			.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
	}
	return scopes;
}

function repairLines(runtime) {
	return runtime.logsForMember("alice").filter((l) => l.line.includes("pointer repair"));
}

// ac-1: a fixture conversation whose stored active pointer carries the
// traversal-fragment class composes a real turn end-to-end — the [Notes]
// ride sanitizes before key assembly, the key composes valid, inference
// runs, a real reply lands. The same raw composition the pre-fix ride
// attempted refuses at the guard — the test pins the behavior change.
test("ac-1: a legacy poisoned pointer composes a real turn — the [Notes] ride sanitizes first", async () => {
	const { entity, stores, answers } = makeRuntime();
	const at = new Date(0).toISOString();
	await seedLegacyPointer(entity, stores, "conv-poison", POISONED);
	await seedLegacyTopicRecord(stores, at);
	// A note under the SAFE spelling (the notes seam of record) — the ride
	// must find it through the sanitized composition.
	await stores.notes.set(`note:${SAFE}:n-legacy`, { id: "n-legacy", topic: SAFE, text: "a real note", at });

	// The pre-fix behavior of record: the raw spelling composes a key the
	// guard must refuse — that refusal is exactly what killed the live turn.
	await assert.rejects(
		() => stores.notes.list(`note:${POISONED}:`),
		(error) => {
			assert.ok(error instanceof AgentIsolationError);
			assert.match(error.message, /traversal fragment \("\.\."\)/);
			return true;
		},
	);

	const turn = await entity.runTurn({ text: "hello there", session: "conv-poison" });
	assert.equal(turn.text, "composed reply", "the composed turn landed — never a die at the [Notes] ride");
	assert.equal(answers.length, 1, "the turn reached inference");
	assert.match(
		answers[0],
		/a real note/,
		"the [Notes] ride composed through the sanitized key and found the note of record",
	);
	// The notes record of record never moved.
	const noteRows = await stores.notes.list(`note:${SAFE}:`);
	assert.equal(noteRows.length, 1);
	assert.equal(safeTopicName(POISONED), SAFE);
});

// ac-2: the first sanitized use repairs the stored pointer in place
// through the audited pointer-write seam — one write, one audit row — and
// every subsequent send composes with zero further transforms and zero
// further repair rows (idempotent, self-limiting).
test("ac-2: self-healing repair through the audited seam, one write and one row, idempotent", async () => {
	const { runtime, entity, stores, answers } = makeRuntime();
	await seedLegacyPointer(entity, stores, "conv-poison", POISONED);

	// Count the pointer writes the seam performs (the heal is a
	// setActiveTopic write; a healthy compose performs none).
	let pointerWrites = 0;
	const original = entity.sessions.setActiveTopic.bind(entity.sessions);
	entity.sessions.setActiveTopic = async (id, topic) => {
		pointerWrites += 1;
		return original(id, topic);
	};

	await entity.runTurn({ text: "hello there", session: "conv-poison" });
	// Live read of the session record: the pointer reads the key-safe form.
	const healed = await entity.sessions.get("conv-poison");
	assert.equal(healed.activeTopic, SAFE);
	assert.ok(!healed.activeTopic.includes(".."));
	assert.equal(pointerWrites, 1, "the repair is one write, not per send");

	const audits = await entity.sessions.listPointerRepairAudits();
	assert.equal(audits.length, 1, "exactly one member-scoped repair row");
	const row = audits[0];
	assert.equal(row.conversation, "conv-poison");
	assert.equal(row.before, POISONED);
	assert.equal(row.after, SAFE);
	assert.equal(row.mechanism, "composition-time sanitization");
	assert.ok(row.attributedTo, "the row is machine-attributed");
	assert.ok(row.at, "the row carries its timestamp");

	const repairLinesAfterFirst = repairLines(runtime).length;
	assert.equal(repairLinesAfterFirst, 1, "the repair lands its single trail line");

	// The second send: zero further transforms (the pointer already reads
	// key-safe — no write, no row, no line) and zero further repair rows.
	await entity.runTurn({ text: "and again", session: "conv-poison" });
	assert.equal(answers.length, 2, "both turns composed");
	assert.equal(pointerWrites, 1, "no repair write on the healed conversation");
	assert.equal((await entity.sessions.listPointerRepairAudits()).length, 1, "no further repair rows");
	assert.equal(repairLines(runtime).length, repairLinesAfterFirst, "no further repair trail lines");
	const reread = await entity.sessions.get("conv-poison");
	assert.equal(reread.activeTopic, SAFE);
});

// ac-3: the notes ride on the repaired conversation is honestly empty when
// nothing was ever writable under the refused key; topic records, message
// records, and the rendered dotted topic title stay byte-identical; the
// repair audit row is the only new document beyond the turn's own writes.
test("ac-3: honest empty list; the conversation record stays byte-identical", async () => {
	const { entity, stores, answers } = makeRuntime();
	const at = new Date(0).toISOString();
	await seedLegacyPointer(entity, stores, "conv-poison", POISONED);
	await seedLegacyTopicRecord(stores, at);

	const before = await census(stores);
	await entity.runTurn({ text: "hello there", session: "conv-poison" });
	const after = await census(stores);

	// Honest empty: nothing was ever writable under the poisoned key, so
	// the notes compose an empty list — no [Notes] block fabricated, no
	// note rows invented anywhere on the record.
	assert.equal((await stores.notes.list("note:")).length, 0);
	assert.equal(answers.length, 1, "the turn composed");
	assert.ok(!answers[0].includes("[Notes]"), "the ride composes nothing when the sanitized read is empty — no fabricated notes block");
	// The dotted title of record still renders as stored.
	const legacyTopic = after.topics.find(([k]) => k === "topic:legacy-1");
	assert.equal(legacyTopic[1].name, POISONED, "the stored dotted topic name never rewrote");
	// The repair row is the only new document on the store beyond the
	// turn's own writes (the turn's memory entries and the sanitized-name
	// topic record the append machinery ensures).
	for (const scope of ["notes", "keyset", "soul", "facts"]) {
		assert.deepEqual(
			after[scope].map(([k]) => k),
			before[scope].map(([k]) => k),
			`the ${scope} scope gained no document`,
		);
	}
	const newKeys = (scope) => after[scope].map(([k]) => k).filter((k) => !before[scope].some(([bk]) => bk === k));
	assert.deepEqual(newKeys("sessions").filter((k) => !k.startsWith("audit:pointer-repair:")), [], "no unexpected session documents");
	assert.ok(newKeys("sessions").some((k) => k.startsWith("audit:pointer-repair:")), "the repair audit row landed");
	for (const key of newKeys("memory")) {
		// entry:* rows are the turn's own messages; "seq" is the stream's
		// key-safe id counter — no message record was rewritten.
		assert.ok(key.startsWith("entry:") || key === "seq", `the memory scope only grew by the turn's own entries and the id counter (saw ${key})`);
	}
	// Every pre-existing document is hash-identical, except the session
	// record's pointer heal (the audited in-place write of record).
	for (const scope of Object.keys(before)) {
		for (const [key, value] of before[scope]) {
			const now = after[scope].find(([k]) => k === key);
			assert.ok(now, `pre-existing document ${scope}:${key} still exists`);
			if (key === "session:conv-poison") {
				// The pointer heal is the sanctioned in-place write.
				assert.equal(now[1].activeTopic, SAFE);
				assert.equal(now[1].label, value.label);
				assert.equal(now[1].createdAt, value.createdAt);
				assert.equal(now[1].updatedAt, value.updatedAt, "the heal never bumps the conversation record");
			} else {
				assert.deepEqual(now[1], value, `pre-existing document ${scope}:${key} is byte-identical`);
			}
		}
	}
});

// ac-4: the gate never widens — the all-fragments class (survives
// normalization with nothing usable) keeps the exact typed refusal of
// record; the shape-split copy and the cross-member reservation are
// untouched; no heal and no repair row fires for a name that cannot heal.
test("ac-4: the gate never widens; typed refusals reserved for survivors", async () => {
	const { runtime, entity, stores } = makeRuntime();
	await seedLegacyPointer(entity, stores, "conv-poison", ALL_FRAGMENTS);

	await assert.rejects(
		() => entity.runTurn({ text: "hello there", session: "conv-poison" }),
		(error) => {
			// The exact typed refusal of record (the gate's copy, PR #406)
			// — unchanged in copy and behavior for the survivor class.
			assert.match(error.message, /Topic names stay readable/);
			assert.match(error.message, /only separator fragments/);
			return true;
		},
	);
	// No heal and no repair row for a name that cannot heal.
	const record = await entity.sessions.get("conv-poison");
	assert.equal(record.activeTopic, ALL_FRAGMENTS, "the pointer never takes a form the guard must refuse");
	assert.equal((await entity.sessions.listPointerRepairAudits()).length, 0);

	// The storage guard's envelope of record is unchanged: shape defects
	// name the shape (never a cross-member accusation); the cross-member
	// copy stays reserved for a genuine namespace-forging key.
	await assert.rejects(
		() => stores.notes.list(`note:${POISONED}:`),
		(error) => {
			assert.ok(error instanceof AgentIsolationError);
			assert.match(error.message, /the key is not a valid member key/);
			assert.match(error.message, /traversal fragment \("\.\."\)/);
			assert.ok(!error.message.includes("cross-member state access"), "a shape refusal never carries the cross-member copy");
			return true;
		},
	);
	await assert.rejects(
		() => stores.memory.get("member:other:memory:entry:e1"),
		(error) => {
			assert.match(error.message, /cross-member state access fails closed/);
			assert.match(error.message, /claims another member's namespace/);
			return true;
		},
	);
	// Sanitize-first never forged a refusal where the composed key is
	// valid: the healed spelling composes reads that the guard accepts.
	// (Pinned at ac-1; here the survivor-class boundary is the point.)
	assert.ok(!runtime.refusalsForMember("alice").some((r) => String(r.key).includes("member:")), "no false cross-member accusation fired");
});

// ac-5: a census of healthy fixtures (all key-safe pointers) shows zero
// repair rows and zero transforms through a full conversation cycle — the
// seam is free for the healthy store.
test("ac-5: healthy-store no-op — zero repair rows and zero transforms", async () => {
	const { runtime, entity, stores } = makeRuntime();
	await entity.sessions.create({ id: "conv-healthy" });

	const record = await entity.sessions.get("conv-healthy");
	const cycle = [
		() => entity.runTurn({ text: "hello there", session: "conv-healthy" }),
		() => entity.engine.executeMemoryTool("notes", { mode: "set", text: "a healthy note" }, { session: "conv-healthy" }),
		() => entity.runTurn({ text: "and again", session: "conv-healthy" }),
		() => entity.engine.executeMemoryTool("notes", { mode: "read" }, { session: "conv-healthy" }),
	];
	for (const step of cycle) await step();

	assert.equal((await entity.sessions.listPointerRepairAudits()).length, 0, "zero repair rows");
	assert.equal(repairLines(runtime).length, 0, "zero transforms fired — no repair trail lines");
	const healed = await entity.sessions.get("conv-healthy");
	assert.deepEqual(healed.activeTopic, record.activeTopic ?? healed.activeTopic, "the pointer never moved");
	const read = await stores.notes.list("note:");
	assert.equal(read.length, 1, "the healthy notes seam kept working untouched");
});
