// announce.test.js — the engine's mDNS presence (PORCH-170): TXT mapping of
// record, resilient start (a failed publish is a stated line, never a crash),
// and dynamic re-announce on rename. A fake bonjour instance keeps every test
// multicast-free.

import test from "node:test";
import assert from "node:assert/strict";
import { createEngineAnnouncer } from "../src/announce.js";

/** A fake bonjour: records publish/unpublish, no sockets. */
function fakeBonjour() {
	const published = [];
	const stopped = [];
	let destroyed = 0;
	return {
		published,
		stopped,
		get destroyed() { return destroyed; },
		publish(config) {
			const svc = { ...config, stop: (onDone) => { stopped.push(config.name); (onDone ?? (() => {}))(); } };
			published.push(svc);
			return svc;
		},
		destroy(onDone) {
			destroyed += 1;
			(onDone ?? (() => {}))();
		},
	};
}

const baseOpts = () => ({
	name: "Porchlight engine Back door",
	port: 8970,
	txt: () => ({ id: "engine-1", name: "Back door", v: "0.5.3" }),
	logger: () => {},
});

test("the announcer publishes the engine as _porchlight-engine._tcp with the TXT mapping of record", () => {
	const bonjour = fakeBonjour();
	const logs = [];
	const announcer = createEngineAnnouncer({
		...baseOpts(),
		bonjour,
		logger: (l) => logs.push(l),
	});
	announcer.start();
	assert.equal(bonjour.published.length, 1);
	const svc = bonjour.published[0];
	assert.equal(svc.type, "porchlight-engine");
	assert.equal(svc.protocol, "tcp");
	assert.equal(svc.port, 8970);
	// TXT carries the engine identity — NEVER engine code, NEVER a credential.
	assert.deepEqual(svc.txt, { id: "engine-1", name: "Back door", v: "0.5.3" });
	assert.ok(logs.some((l) => l.startsWith("[announce]") && l.includes("discoverable")), "the publish state is stated");
});

test("the announcer is resilient: a publish failure never throws and is stated", () => {
	const logs = [];
	const announcer = createEngineAnnouncer({
		...baseOpts(),
		publish: () => { throw new Error("no multicast sockets here"); },
		logger: (l) => logs.push(l),
	});
	assert.doesNotThrow(() => announcer.start(), "discovery failure never takes the engine down");
	assert.ok(logs.some((l) => l.startsWith("[announce]") && l.includes("failed")), "the failure is stated on the log");
	assert.ok(logs.some((l) => l.includes("the engine stays up and the status page still answers")), "the posture names the consequence");
});

test("a refresh re-announces under the CURRENT name when the engine renames — and not when unchanged", () => {
	const bonjour = fakeBonjour();
	let engineName = "Back door";
	const announcer = createEngineAnnouncer({
		...baseOpts(),
		bonjour,
		txt: () => ({ id: "engine-1", name: engineName, v: "0.5.3" }),
	});
	announcer.start();
	announcer.refresh();
	assert.equal(bonjour.published.length, 1, "an unchanged announcement is not re-published");
	engineName = "Deck";
	announcer.refresh();
	assert.equal(bonjour.published.length, 2, "a renamed engine re-announces");
	assert.deepEqual(bonjour.published[1].txt, { id: "engine-1", name: "Deck", v: "0.5.3" });
	assert.equal(bonjour.stopped.length, 1, "the stale announcement is withdrawn");
});

test("stop withdraws the announcement and never destroys an injected bonjour instance", async () => {
	const bonjour = fakeBonjour();
	const announcer = createEngineAnnouncer({ ...baseOpts(), bonjour });
	announcer.start();
	await assert.doesNotReject(announcer.stop());
	assert.equal(bonjour.stopped.length, 1, "the service got its goodbye");
	assert.equal(bonjour.destroyed, 0, "an injected instance belongs to its owner");
	await assert.doesNotReject(announcer.stop(), "stop is idempotent");
});

test("stop is safe when nothing was ever published", async () => {
	const announcer = createEngineAnnouncer({
		...baseOpts(),
		publish: () => { throw new Error("never on the network"); },
	});
	announcer.start();
	await assert.doesNotReject(announcer.stop());
});

test("the publisher surface of record exposes the live TXT without the announcer internals", () => {
	const bonjour = fakeBonjour();
	const announcer = createEngineAnnouncer({ ...baseOpts(), bonjour });
	announcer.start();
	assert.equal(announcer.publisher.name, "Porchlight engine Back door");
	assert.equal(announcer.publisher.type, "porchlight-engine");
	assert.equal(announcer.publisher.port, 8970);
	assert.deepEqual(announcer.publisher.txt(), { id: "engine-1", name: "Back door", v: "0.5.3" });
	announcer.stop();
});

// The default (non-injected) path regression pin (live defect of record,
// PORCH-170): the engine never announced because announce.js's default import
// of bonjour-service binds the package NAMESPACE — `new Bonjour()` died with
// "Bonjour is not a constructor", the state rode only the daemon log, and the
// hub's scan found nothing. The class of record is the named export; this pin
// keeps the default path constructible without ever touching real multicast.
import { bonjourOfRecord } from "../src/announce.js";

test("the default bonjour path builds a constructor — the package namespace never leaks in", () => {
	assert.equal(typeof bonjourOfRecord, "function", "bonjourOfRecord must be the constructible named export, not the package namespace");
});
