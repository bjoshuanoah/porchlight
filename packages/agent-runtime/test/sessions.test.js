// sessions.test.js — PORCH-172: the runtime's conversation session model.
// A conversation IS a runtime session on the member's memory stream: the
// SessionsStore is the session index of record (scope "sessions" inside the
// member's own namespace), entries carry the session they belong to (the
// pre-session single-pane history coalesces into SESSION_DEFAULT — the same
// one store, nothing rewritten), and runTurn assembles its context from the
// session's own entries only.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
	AgentEntity,
	AgentRuntime,
	MemoryStream,
	MemberStore,
	SessionsStore,
	TopicsStore,
	SESSION_DEFAULT,
	MapBackend,
	createMemberStores,
	STORE_SCOPES,
} from "../src/index.js";

const storesOf = (memberId) => createMemberStores({
	memberId,
	backend: new MapBackend(),
	refuse: () => { throw new Error("refused"); },
});

test("the sessions scope rides the member namespace of record — one more inner scope, same isolation", () => {
	assert.ok(STORE_SCOPES.includes("sessions"), "the sessions scope joins the member-scoped scopes");
	const stores = storesOf("alice");
	assert.ok(stores.sessions instanceof MemberStore, "the session index lives on a MemberStore view");
});

test("SessionsStore: create/get/list rename and touch record the conversation of record — recent-first, fork provenance carried verbatim", async () => {
	const sessions = new SessionsStore({ store: storesOf("alice").sessions });
	const first = await sessions.create({ label: "Weekend plans", at: "2026-11-28T10:00:00.000Z" });
	assert.match(first.id, /^s\d{6}-/, "a minted session id");
	assert.equal(first.label, "Weekend plans");
	assert.ok(!("origin" in first), "a started session carries no fork provenance");
	const forked = await sessions.create({ origin: { session: first.id, entry: "e000000003" }, at: "2026-11-28T11:00:00.000Z" });
	assert.deepEqual(forked.origin, { session: first.id, entry: "e000000003" }, "the fork point rides the record");
	const explicit = await sessions.create({ id: SESSION_DEFAULT, at: "2026-11-28T12:00:00.000Z" });
	assert.equal(explicit.id, SESSION_DEFAULT, "the standing conversation is minted explicitly");

	const second = await sessions.create({ label: "Thermostat", at: "2026-11-28T13:00:00.000Z" });
	const touched = await sessions.touch(second.id);
	assert.ok(touched.updatedAt >= second.createdAt, "activity stamps the list position");
	await sessions.rename(second.id, "Dad's coffee");
	assert.equal((await sessions.get(second.id)).label, "Dad's coffee");
	await assert.rejects(() => sessions.rename(second.id, "   "), TypeError, "an empty label is never stored");

	const rows = await sessions.list();
	assert.equal(rows[0].id, second.id, "the most recently active conversation heads the list");
	assert.deepEqual(rows.map((row) => row.id).slice(1), [explicit.id, forked.id, first.id], "older activity sorts later");
	assert.ok(rows.some((row) => row.id === SESSION_DEFAULT), "the standing conversation renders on the member's list");
	await assert.rejects(() => sessions.rename(second.id, ""), TypeError, "an empty rename refuses");
	assert.equal(await sessions.get("s000999-nope"), null, "a foreign id is simply not there");
});

test("memory session tagging: a tagged append stamps its session; the untagged pre-session history coalesces into SESSION_DEFAULT", async () => {
	const stores = storesOf("alice");
	const topics = new TopicsStore({ store: stores.topics });
	const memory = new MemoryStream({ store: stores.memory, topics });
	// The pre-172 single-pane rows: no session tag at all (seeded exactly as
	// the single-pane era wrote them — the append of record gains its tag).
	await stores.memory.set("entry:e000000009", {
		id: "e000000009", role: "user", text: "the porch light flickers", topic: "porch", at: "2026-11-01T10:00:00.000Z",
	});
	await stores.memory.set("seq", 9); // the pre-172 counter of record: the appended rows continue past it
	const legacy = await memory.bySession(SESSION_DEFAULT);
	assert.deepEqual(legacy.map((e) => e.id), ["e000000009"], "the untagged history reads as the standing conversation");
	const tagless = await memory.append({ role: "user", text: "untagged", topic: "porch" });
	assert.equal(tagless.session, SESSION_DEFAULT, "append stamps its conversation (default when untagged)");
	await memory.append({ role: "user", text: "second thread", topic: "general", session: "s000001-abc" });

	assert.deepEqual((await memory.bySession(SESSION_DEFAULT)).map((e) => e.id), ["e000000009", tagless.id],
		"the standing conversation holds the pre-session history AND the explicitly default rows");
	assert.equal((await memory.bySession("s000001-abc")).length, 1, "the other conversation holds only its own rows");
	const copy = await memory.append({
		role: "user", text: "the porch light flickers", topic: "porch", at: "2026-11-01T10:00:00.000Z",
		session: "s000002-def", origin: { session: SESSION_DEFAULT, entry: "e000000009" }, count: false,
	});
	assert.deepEqual(copy.origin, { session: SESSION_DEFAULT, entry: "e000000009" }, "the copy carries parent provenance");
	assert.equal(copy.at, "2026-11-01T10:00:00.000Z", "the copy keeps the exchange's own time");
	const porchCountBefore = (await topics.list()).find((t) => t.name === "porch").entryCount;
	assert.equal((await memory.bySession("s000002-def")).length, 1);
	assert.equal((await topics.list()).find((t) => t.name === "porch").entryCount, porchCountBefore,
		"fork copies never recount the parent topic (count: false)");
	await assert.rejects(() => memory.append({ role: "user", text: "x", session: "  " }), TypeError, "an empty session tag is never stored");
	await assert.rejects(() => memory.bySession(42), TypeError, "a session read names a conversation by its id string");
});

test("runTurn session context: a conversation's turn rides exactly its own entries — the other conversations never leak into the assembly", async () => {
	let seen = null;
	const runtime = new AgentRuntime({
		inference: {
			name: "test",
			providerClass: "local-server",
			complete: async (request) => {
				seen = request.messages.filter((m) => m.role !== "system").map((m) => m.content);
				return { text: "the answer", modelId: "glm-5.3" };
			},
		},
	});
	const entity = runtime.agentFor("alice");
	// The standing conversation (legacy whole-read posture, no session arg).
	await entity.runTurn({ text: "standing conversation turn" });
	assert.deepEqual(seen, ["standing conversation turn"], "the legacy turn reads the default conversation");
	await entity.runTurn({ text: "second conversation opening", session: "s000001-abc" });
	assert.deepEqual(seen, ["second conversation opening"], "the new conversation's context starts empty of the standing history");
	await entity.runTurn({ text: "second conversation again", session: "s000001-abc" });
	assert.deepEqual(seen, ["second conversation opening", "the answer", "second conversation again"],
		"the conversation's later turn carries its own history — and never the standing conversation's");
	const entries = await entity.memory.all();
	assert.equal(entries.filter((e) => (e.session ?? SESSION_DEFAULT) === SESSION_DEFAULT).length, 2,
		"the standing conversation's rows stay on the default conversation");
	assert.equal(entries.filter((e) => e.session === "s000001-abc").length, 4, "the second conversation's rows stay its own");
	await entity.runTurn({ text: "standing again" });
	assert.deepEqual(seen, ["standing conversation turn", "the answer", "standing again"],
		"one store, session-scoped assembly: the standing conversation never saw the second thread");
	await assert.rejects(() => entity.runTurn({ text: "x", session: "" }), TypeError, "a turn names a real conversation");
});

test("sessions live on the entity of record — the runtime owns the full conversation model, the hub composes it", async () => {
	const runtime = new AgentRuntime({
		inference: { name: "test", providerClass: "local-server", complete: async () => ({ text: "ok" }) },
	});
	const entity = runtime.agentFor("alice");
	assert.ok(entity.sessions instanceof SessionsStore, "the entity carries its member's session index");
	const created = await entity.sessions.create({ label: "Porch" });
	assert.equal((await entity.sessions.get(created.id)).label, "Porch");
	assert.ok(entity instanceof AgentEntity);
});
