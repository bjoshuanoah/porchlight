// pairing-server.test.js — the pairing HTTP surface over a REAL status server
// (PORCH-170): live routes on an ephemeral port, driven with fetch, with an
// in-memory pairing seam (deterministic codes, injected clocks — no
// multicast, no real config of record).

import test from "node:test";
import assert from "node:assert/strict";
import { createStatusServer } from "../src/status-page.js";
import { createEnginePairing } from "../src/pairing.js";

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
	return { now: () => new Date(t), advance: (ms) => { t += ms; } };
}

// The health plane of this surface is whatever the runtime feeds it; the
// server tests drive it with a small static aggregate.
const fakeAggregate = () => ({ status: "healthy", version: "0.5.3", services: [] });

/**
 * A REAL status server on an ephemeral loopback port, holding a REAL pairing
 * state machine wired to fake address seams.
 * @param {{codes?: string[], clock?: ReturnType<typeof fakeClock>, aggregate?: () => unknown}} [opts]
 */
async function startServer({ codes = ["ABCD-EFGH"], clock = fakeClock(), aggregate = fakeAggregate } = {}) {
	const pairing = createEnginePairing({
		codeFactory: codeSequence(...codes),
		now: clock.now,
		log: () => {},
		busUrl: () => "mqtt://127.0.0.1:5988",
		getPeerBase: () => "http://127.0.0.1:8971",
		health: () => aggregate(),
	});
	const srv = createStatusServer({ aggregate: () => aggregate(), port: 0, host: "127.0.0.1", pairing });
	await srv.listening();
	const port = /** @type {import("node:http").AddressInfo} */ (srv.server.address()).port;
	/** @type {(p: string, o?: {method?: string, body?: unknown, headers?: Record<string, string>}) => Promise<{status: number, data: any}>} */
	const json = async (p, { method = "GET", body, headers } = {}) => {
		const res = await fetch(`http://127.0.0.1:${port}${p}`, {
			method,
			headers: { "content-type": "application/json", ...(headers ?? {}) },
			body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
		});
		return { status: res.status, data: await res.json() };
	};
	return {
		pairing,
		port,
		json,
		close: () => srv.close(),
	};
}

test("GET /pairing/status states the unpaired surface", async () => {
	const srv = await startServer();
	try {
		const { status, data } = await srv.json("/pairing/status");
		assert.equal(status, 200);
		assert.deepEqual(data, { paired: false, engineId: srv.pairing.engineId(), name: null, state: "unpaired" });
	} finally {
		await srv.close();
	}
});

test("POST /pairing/claim: correct code 200 (nothing spent), wrong code 403 invalid", async () => {
	const srv = await startServer();
	try {
		const ok = await srv.json("/pairing/claim", { method: "POST", body: { code: "ABCD-EFGH" } });
		assert.equal(ok.status, 200);
		assert.deepEqual(ok.data, { ok: true, engineId: srv.pairing.engineId(), name: null });

		const bad = await srv.json("/pairing/claim", { method: "POST", body: { code: "WRON-GONE" } });
		assert.equal(bad.status, 403);
		assert.equal(bad.data.code, "invalid");
		assert.equal(bad.data.state, "unpaired");
		assert.match(bad.data.message, /isn't right/);
	} finally {
		await srv.close();
	}
});

test("POST /pairing/claim: an expired code refuses 403 expired", async () => {
	const clock = fakeClock();
	const srv = await startServer({ clock });
	try {
		clock.advance(15 * 60_000 + 1);
		const res = await srv.json("/pairing/claim", { method: "POST", body: { code: "ABCD-EFGH" } });
		assert.equal(res.status, 403);
		assert.equal(res.data.code, "expired");
		assert.match(res.data.message, /expired/);
	} finally {
		await srv.close();
	}
});

test("POST /pairing/accept: correct code 200 with the injected addresses + health; a second use refuses used", async () => {
	const srv = await startServer({ codes: ["ABCD-EFGH", "JKLM-MNPQ"] });
	try {
		const res = await srv.json("/pairing/accept", { method: "POST", body: { code: "ABCD-EFGH", secret: "bridge-secret-1" } });
		assert.equal(res.status, 200);
		assert.equal(res.data.ok, true);
		assert.equal(res.data.engineId, srv.pairing.engineId());
		assert.equal(res.data.baseUrl, "http://127.0.0.1:8971", "baseUrl comes from the injected peer seam");
		assert.equal(res.data.busUrl, "mqtt://127.0.0.1:5988", "busUrl comes from the injected bus seam");
		assert.ok(res.data.health, "the accept response carries the engine's health aggregate");
		assert.equal(res.data.health.status, "healthy");

		const replay = await srv.json("/pairing/accept", { method: "POST", body: { code: "ABCD-EFGH", secret: "bridge-secret-2" } });
		assert.equal(replay.status, 403);
		assert.equal(replay.data.code, "used");
		assert.match(replay.data.message, /already used/);
		assert.equal(srv.pairing.verify({ secret: "bridge-secret-2" }), false, "a replayed accept never rewrites the secret");

		// The regenerated code is live on the console — pairing round two works.
		const roundTwo = await srv.json("/pairing/accept", { method: "POST", body: { code: "JKLM-MNPQ", secret: "bridge-secret-2" } });
		assert.equal(roundTwo.status, 200);
		assert.equal(srv.pairing.verify({ secret: "bridge-secret-2" }), true);
	} finally {
		await srv.close();
	}
});

test("POST /pairing/accept: wrong and expired codes refuse with refused states", async () => {
	const clock = fakeClock();
	const srv = await startServer({ clock });
	try {
		const wrong = await srv.json("/pairing/accept", { method: "POST", body: { code: "NOPE-GONE", secret: "s" } });
		assert.equal(wrong.status, 403);
		assert.equal(wrong.data.code, "invalid");

		clock.advance(15 * 60_000 + 1);
		const expired = await srv.json("/pairing/accept", { method: "POST", body: { code: "ABCD-EFGH", secret: "s" } });
		assert.equal(expired.status, 403);
		assert.equal(expired.data.code, "expired");
	} finally {
		await srv.close();
	}
});

test("GET /health without credentials is the unchanged console aggregate", async () => {
	const srv = await startServer();
	try {
		const plain = await srv.json("/health");
		assert.equal(plain.status, 200);
		assert.equal(plain.data.status, "healthy");
		assert.equal("verifiedSecret" in plain.data, false);
	} finally {
		await srv.close();
	}
});

test("GET /health with the right secret header states verifiedSecret; a wrong one is refused", async () => {
	const srv = await startServer({ codes: ["ABCD-EFGH"] });
	try {
		// With no secret configured yet, even a presented header keeps the
		// console behavior (no secret of record = nothing to verify).
		const unconfigured = await srv.json("/health", { headers: { "x-porchlight-engine-secret": "bridge-secret-1" } });
		assert.equal(unconfigured.status, 200);
		assert.equal("verifiedSecret" in unconfigured.data, false);

		assert.equal(srv.pairing.accept({ code: "ABCD-EFGH", secret: "bridge-secret-1", peerAddress: null }).ok, true);

		const good = await srv.json("/health", { headers: { "x-porchlight-engine-secret": "bridge-secret-1" } });
		assert.equal(good.status, 200);
		assert.equal(good.data.status, "healthy");
		assert.equal(good.data.verifiedSecret, true);

		const wrong = await srv.json("/health", { headers: { "x-porchlight-engine-secret": "not-the-secret" } });
		assert.equal(wrong.status, 403);
		assert.equal(wrong.data.state, "secret-refused");
		assert.ok(wrong.data.message, "the refusal carries a plain-language line");
	} finally {
		await srv.close();
	}
});

test("a malformed pairing body answers 400 plain and an oversized one is rejected", async () => {
	const srv = await startServer();
	try {
		const bad = await srv.json("/pairing/accept", { method: "POST", body: "{not json" });
		assert.equal(bad.status, 400);
		assert.ok(bad.data.message, "the refusal stays plain language");

		const oversized = await fetch(`http://127.0.0.1:${srv.port}/pairing/claim`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: "X".repeat(9 * 1024) }),
		});
		assert.equal(oversized.status, 413);
	} finally {
		await srv.close();
	}
});

test("without a pairing seam the pairing routes answer 404 — the console plane is unchanged", async () => {
	const bare = createStatusServer({ aggregate: () => fakeAggregate(), port: 0, host: "127.0.0.1" });
	await bare.listening();
	const port = /** @type {import("node:http").AddressInfo} */ (bare.server.address()).port;
	try {
		for (const p of ["/pairing/status", "/pairing/claim", "/pairing/accept"]) {
			const res = await fetch(`http://127.0.0.1:${port}${p}`, { method: p === "/pairing/status" ? "GET" : "POST", body: p === "/pairing/status" ? undefined : "{}" });
			assert.equal(res.status, 404);
		}
	} finally {
		await bare.close();
	}
});
