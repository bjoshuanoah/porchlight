/**
 * PORCH-307 — the device half of the hub address change: the
 * /.well-known/porchlight-hub-state read + the stored-address re-key.
 * Pure model tests, no DOM.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fetchHubState, rekeyConnectionFromHubState } from "../src/hub-state.js";

const STATE = {
	service: "porchlight-hub-state",
	hubUrl: "https://new.porch.love",
	issuer: "https://new.porch.love",
	instanceId: "iid-1",
	transfer: { transferId: "xfer_1", from: "https://porch.love", to: "https://new.porch.love", status: "complete" },
	generatedAt: "2026-12-23T00:00:00.000Z",
};

function okFetch(body, status = 200) {
	return async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function failingFetch() {
	return async () => { throw new Error("transport down"); };
}

test("fetchHubState reads the record from the hub a device just contacted", async () => {
	const state = await fetchHubState("https://new.porch.love/", okFetch(STATE));
	assert.equal(state.instanceId, "iid-1");
	assert.equal(state.hubUrl, "https://new.porch.love");
	assert.equal(state.transfer.transferId, "xfer_1");
});

test("fetchHubState resolves null on transport failure, non-ok status, and a wrong body — never throws", async () => {
	assert.equal(await fetchHubState("https://old.porch.love", failingFetch()), null);
	assert.equal(await fetchHubState("https://old.porch.love", okFetch(STATE, 503)), null);
	assert.equal(await fetchHubState("https://old.porch.love", okFetch({ service: "something-else" })), null);
	assert.equal(await fetchHubState(null, okFetch(STATE)), null);
});

test("a reachable device re-keys its stored address on contact and keeps its session (ac-2)", () => {
	const row = { url: "https://porch.love", identity: { id: "did:porch:aa11" }, deviceId: "dev-1", instanceId: "iid-1", token: "tok" };
	const { row: rekeyed, rekeyed: changed, adopted } = rekeyConnectionFromHubState(row, STATE);
	assert.equal(changed, true);
	assert.equal(adopted, false);
	// Only the stored address moves — sessions, keys, and identity are untouched.
	assert.equal(rekeyed.url, "https://new.porch.love");
	assert.ok(rekeyed.addressRekeyedAt);
	assert.equal(rekeyed.identity.id, "did:porch:aa11");
	assert.equal(rekeyed.token, "tok");
	assert.equal(rekeyed.deviceId, "dev-1");
});

test("a device holds nothing back at restart: the same address writes nothing (ac-4)", () => {
	const row = { url: "https://new.porch.love", identity: { id: "did:porch:aa11" }, deviceId: "dev-1", instanceId: "iid-1" };
	const { row: result, rekeyed: changed, adopted } = rekeyConnectionFromHubState(row, STATE);
	assert.equal(changed, false);
	assert.equal(adopted, false);
	assert.equal(result.addressRekeyedAt, undefined);
	assert.equal(result.url, "https://new.porch.love");
});

test("the instance identity is the same-hub proof: a different hub is never re-keyed", () => {
	const row = { url: "https://porch.love", identity: { id: "did:porch:aa11" }, deviceId: "dev-1", instanceId: "iid-other" };
	const { row: result, rekeyed: changed } = rekeyConnectionFromHubState(row, STATE);
	assert.equal(changed, false);
	assert.equal(result.url, "https://porch.love");
});

test("a first-contact connection adopts the instance identity and re-keys when the record is ahead of it", () => {
	// The device reached this hub through the old address; the record's
	// address of record has already moved — the stored address follows it.
	const row = { url: "https://porch.love", identity: { id: "did:porch:aa11" }, deviceId: "dev-1" };
	const { row: result, rekeyed: changed, adopted } = rekeyConnectionFromHubState(row, STATE);
	assert.equal(changed, true);
	assert.equal(adopted, true);
	assert.equal(result.instanceId, "iid-1");
	assert.equal(result.url, "https://new.porch.love");
});

test("a record with no address of record re-keys nothing (pre-tunnel hub)", () => {
	const row = { url: "http://192.168.1.20:8080", identity: { id: "did:porch:aa11" }, deviceId: "dev-1", instanceId: "iid-1" };
	const { row: result, rekeyed: changed } = rekeyConnectionFromHubState(row, { ...STATE, hubUrl: null });
	assert.equal(changed, false);
	assert.equal(result.url, "http://192.168.1.20:8080");
});

// Source pins (pinned-source test pattern): the re-key runs on the app's
// successful-contact path, and a failed hub-state read never fails the
// renewal that carried it.
const mainSource = await readFile(new URL("../src/main.jsx", import.meta.url), "utf8");

test("the renewal's successful contact reads the hub-state record and re-keys the stored address (ac-2)", () => {
	assert.match(mainSource, /const hubStateDoc = await fetchHubState\(next\.url\);/);
	assert.match(mainSource, /const rekey = rekeyConnectionFromHubState\(next, hubStateDoc\);/);
	assert.match(mainSource, /if \(rekey\.rekeyed \|\| rekey\.adopted\) Object\.assign\(next, rekey\.row\);/);
});
