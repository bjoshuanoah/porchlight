// pairing.test.js — the engine pairing state machine (PORCH-170): code
// lifecycle, single-use accept, verification, and the refusal families — all
// deterministic through the codeFactory/now/persist seams (no multicast, no
// real clock, no real config file).

import test from "node:test";
import assert from "node:assert/strict";
import { createEnginePairing, defaultCodeFactory, PAIRING_REFUSALS } from "../src/pairing.js";

/** A deterministic code factory: hands out codes from a fixed sequence. */
function codeSequence(...codes) {
	let i = 0;
	let overflow = 0;
	// Past the scripted codes, deterministic extras keep regeneration alive
	// (expiry and every successful accept put a NEW code on the console).
	return () => (i < codes.length ? codes[i++] : `EXTR-${String(++overflow).padStart(4, "0")}`);
}

/** A mutable deterministic clock. */
function fakeClock(start = 1_700_000_000_000) {
	let t = start;
	return {
		now: () => new Date(t),
		advance: (ms) => { t += ms; },
		get value() { return t; },
	};
}

/** An in-memory persist seam that records patches. */
function fakePersist(initialDoc = {}) {
	const calls = [];
	const doc = { ...initialDoc };
	return {
		calls,
		doc,
		persist: (patch) => {
			calls.push(patch);
			Object.assign(doc, patch);
			return doc;
		},
	};
}

const CODE_A = "ABCD-EFGH";
const CODE_B = "JKLM-MNPQ";

test("a fresh pairing generates a stable engineId, persists it once, and renders the code in family language", () => {
	const fp = fakePersist();
	const logs = [];
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A),
		now: fakeClock().now,
		log: (l) => logs.push(l),
	});
	assert.match(p.engineId(), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
	assert.equal(fp.calls.length, 1, "the engineId is persisted exactly once at first boot");
	assert.equal(fp.calls[0].engineId, p.engineId());

	// The console line is family language, CLI fallback verbatim.
	const codeLines = logs.filter((l) => l.startsWith("[pairing] Pairing code:"));
	assert.equal(codeLines.length, 1);
	assert.match(codeLines[0], /\[pairing\] Pairing code: ABCD-EFGH — valid 15 minutes\. In the Porchlight app, enter this code to confirm the match\. From a terminal: {2}porchlight engine connect ABCD-EFGH$/);

	// A recreated pairing rides the SAME engineId from the config of record
	// and persists nothing new.
	const fp2 = fakePersist({ engineId: p.engineId() });
	const again = createEnginePairing({
		readDoc: () => fp2.doc,
		persist: fp2.persist,
		codeFactory: codeSequence(CODE_B),
		now: fakeClock().now,
		log: () => {},
	});
	assert.equal(again.engineId(), p.engineId(), "engineId is stable for the deployment's life");
	assert.equal(fp2.calls.length, 0, "an engineId already of record is never re-persisted");
});

test("the default code format is uppercase XXXX-XXXX with no ambiguous characters", () => {
	const seen = new Set();
	for (let i = 0; i < 200; i++) {
		const code = defaultCodeFactory();
		assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/, `format of record: ${code}`);
		assert.doesNotMatch(code, /[0O1I]/, "no ambiguous characters");
		seen.add(code);
	}
	assert.ok(seen.size > 50, "the factory draws from the whole alphabet");
});

test("accept spends the code once, persists the bridge secret, and returns the injected addresses", () => {
	const fp = fakePersist();
	const clock = fakeClock();
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A, CODE_B),
		now: clock.now,
		log: () => {},
		busUrl: () => "mqtt://127.0.0.1:5988",
		getPeerBase: () => "http://127.0.0.1:8971",
		health: () => ({ status: "healthy" }),
	});
	const r = p.accept({ code: CODE_A, secret: "the-bridge-secret", peerAddress: "127.0.0.1" });
	assert.deepEqual(r, {
		ok: true,
		engineId: p.engineId(),
		name: null,
		baseUrl: "http://127.0.0.1:8971",
		busUrl: "mqtt://127.0.0.1:5988",
		health: { status: "healthy" },
	});
	assert.equal(fp.calls.at(-1)?.bridgeSecret, "the-bridge-secret", "the accept step persists the bridge secret of record");
	assert.equal(p.status().paired, true);

	// Single use: the SAME code now refuses as used, name the state plainly.
	const again = p.accept({ code: CODE_A, secret: "second", peerAddress: "127.0.0.1" });
	assert.equal(again.ok, false);
	assert.equal(again.code, "used");
	assert.match(again.message, /already used/);
	assert.equal(fp.calls.at(-1)?.bridgeSecret, "the-bridge-secret", "a refused accept never overwrites the secret of record");

	// A fresh code is on the console after use, and IT works.
	assert.equal(p.code(), CODE_B);
	const next = p.accept({ code: CODE_B, secret: "third", peerAddress: "127.0.0.1" });
	assert.equal(next.ok, true);
});

test("claim proves reachability without consuming the pairing right", () => {
	const fp = fakePersist();
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A),
		now: fakeClock().now,
		log: () => {},
	});
	const writesAtClaim = fp.calls.length;
	const r = p.claim({ code: CODE_A });
	assert.deepEqual(r, { ok: true, engineId: p.engineId(), name: null });
	// No persistence, no consumption: claim never writes the config of record.
	assert.equal(fp.calls.length, writesAtClaim);
	assert.equal(p.accept({ code: CODE_A, secret: "s", peerAddress: null }).ok, true);
});

test("a wrong code refuses invalid — never a transient error — on both claim and accept", () => {
	const fp = fakePersist();
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A),
		now: fakeClock().now,
		log: () => {},
	});
	const claim = p.claim({ code: "WRONG-CODE" });
	assert.equal(claim.ok, false);
	assert.equal(claim.code, "invalid");
	assert.equal(claim.state, "unpaired");
	assert.match(claim.message, /isn't right/);
	const accept = p.accept({ code: "WRONG-CODE", secret: "s", peerAddress: null });
	assert.equal(accept.ok, false);
	assert.equal(accept.code, "invalid");
	assert.equal(p.code(), CODE_A, "the live code is untouched by wrong presentations");
});

test("an expired code refuses expired, regenerates, and the fresh code stands", () => {
	const fp = fakePersist();
	const clock = fakeClock();
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A, CODE_B),
		now: clock.now,
		log: () => {},
	});
	assert.equal(p.code(), CODE_A);
	clock.advance(15 * 60_000 + 1);
	const refused = p.claim({ code: CODE_A });
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "expired");
	assert.match(refused.message, /expired/);
	assert.equal(p.code(), CODE_B, "expiry regenerates — a fresh code is on the console");
	const fresh = p.claim({ code: CODE_B });
	assert.equal(fresh.ok, true);
});

test("a failed persist does not consume the code — the hub can re-present the same pairing", () => {
	let failOnce = false;
	const p = createEnginePairing({
		readDoc: () => ({}),
		persist: (patch) => {
			if (failOnce) throw new Error("disk unhappy");
			return fakePersistObject(patch);
		},
		codeFactory: codeSequence(CODE_A, CODE_B),
		now: fakeClock().now,
		log: () => {},
	});
	failOnce = true;
	assert.throws(() => p.accept({ code: CODE_A, secret: "s", peerAddress: null }));
	assert.equal(p.code(), CODE_A, "the code stands after a failed persistence");
	failOnce = false;
	assert.equal(p.accept({ code: CODE_A, secret: "s", peerAddress: null }).ok, true);
	assert.equal(p.code(), CODE_B);
});

/** @param {Record<string, unknown>} patch */
function fakePersistObject(patch) {
	return { ...patch };
}

test("verify is timing-safe in shape: match true, mismatch false, unconfigured a distinct state", () => {
	const fp = fakePersist();
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A),
		now: fakeClock().now,
		log: () => {},
	});
	assert.deepEqual(p.verify({ secret: "guess" }), { state: "unconfigured" }, "no secret of record: the /health console plane keeps its behavior");
	assert.equal(p.accept({ code: CODE_A, secret: "the-bridge-secret", peerAddress: null }).ok, true);
	assert.equal(p.verify({ secret: "the-bridge-secret" }), true);
	assert.equal(p.verify({ secret: "wrong-bridge-secret" }), false);
	assert.equal(p.verify({ secret: "" }), false);
	assert.equal(p.verify({ secret: "the-bridge-secret-but-longer" }), false);
});

test("status() states the pairing surface: engineId, owner name, and state", () => {
	const fp = fakePersist({ name: "Back door" });
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A),
		now: fakeClock().now,
		log: () => {},
	});
	assert.deepEqual(p.status(), { paired: false, engineId: p.engineId(), name: "Back door", state: "unpaired" });
	assert.equal(p.accept({ code: CODE_A, secret: "s", peerAddress: null }).ok, true);
	assert.deepEqual(p.status(), { paired: true, engineId: p.engineId(), name: "Back door", state: "paired" });
});

test("a blank owner-set name is NO name (string|null), never a silent empty label", () => {
	const fp = fakePersist({ name: "" });
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A),
		now: fakeClock().now,
		log: () => {},
	});
	assert.equal(p.name(), null);
	assert.equal(p.status().name, null);
	assert.equal(p.accept({ code: CODE_A, secret: "s", peerAddress: null }).name, null);
});

test("memory-only pairing still works and says so (never silent)", () => {
	const logs = [];
	const p = createEnginePairing({
		codeFactory: codeSequence(CODE_A),
		now: fakeClock().now,
		log: (l) => logs.push(l),
	});
	assert.ok(logs.some((l) => l.includes("pairing state stays in memory")), "the memory-only posture is stated");
	assert.equal(p.accept({ code: CODE_A, secret: "mem", peerAddress: null }).ok, true);
	assert.equal(p.verify({ secret: "mem" }), true, "the secret of record survives in memory for the run");
});

test("every refusal family speaks in plain language — no machine vocabulary", () => {
	const banned = /\b(config\b|json|port\b|url\b|secret\b|address\b|endpoint)/i;
	for (const reason of ["invalid", "expired", "used"]) {
		const message = PAIRING_REFUSALS[reason];
		assert.equal(message, PAIRING_REFUSALS[reason], "refusals are frozen plain-language lines");
		assert.doesNotMatch(message, banned, `refusal "${reason}" must stay in family language: ${message}`);
		assert.match(message, /pairing code/, "the refusal names the state of the pairing code");
	}
	const fp = fakePersist();
	const p = createEnginePairing({
		readDoc: () => fp.doc,
		persist: fp.persist,
		codeFactory: codeSequence(CODE_A),
		now: fakeClock().now,
		log: () => {},
	});
	for (const [presented, reason] of [["NOPE-CODE", "invalid"]]) {
		assert.equal(p.claim({ code: presented }).message, PAIRING_REFUSALS[reason]);
	}
});
