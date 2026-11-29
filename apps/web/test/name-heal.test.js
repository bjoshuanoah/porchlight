import test from "node:test";
import assert from "node:assert/strict";
import { resolveStoredNames } from "../src/name-heal.js";

const connections = (names) => names.map(([id, name]) => ({
	url: "http://hub.test",
	deviceId: "dev_1",
	identity: { id, name },
	token: `stored_${id}`,
	refreshToken: `stored-refresh_${id}`,
	identityToken: `stored-id_${id}`,
	identityRefreshToken: `stored-id-refresh_${id}`,
}));

/** Fake device-session + hub IO recording what the heal actually sent. */
function io(responses, { restoreFails = false, restoreFailsStatus = 403 } = {}) {
	const calls = [];
	return {
		calls,
		openDeviceSession: async (connection, registration) => {
			calls.push({ kind: "session", did: registration.did });
			return { accessToken: `tok_${registration.did}`, refreshToken: `fresh-refresh_${registration.did}` };
		},
		renew: async (args) => { calls.push({ kind: "renew", did: args.did, force: args.force }); },
		request: async (connection, route, options) => {
			calls.push({ kind: "route", route, body: JSON.parse(options.body), token: connection.token });
			if (restoreFails) throw Object.assign(new Error("refused"), { status: restoreFailsStatus });
			return responses;
		},
	};
}

test("the heal never mints when the stored token verifies: restore answers name + membership, identity plane untouched", async () => {
	const record = io({ sessions: [{ name: "June River", accessToken: "member-2", refreshToken: "member-refresh-2", networkId: "net_1" }] });
	const updates = await resolveStoredNames(connections([["did_june", "Browser"]]), record);
	assert.deepEqual(updates, [{
		id: "did_june",
		name: "June River",
		token: "member-2",
		refreshToken: "member-refresh-2",
		networkId: "net_1",
	}]);
	// No identity session opened: the identity plane's one-live-session law
	// is never even brushed by a heal that the stored token could serve.
	assert.equal(record.calls.filter((call) => call.kind === "session").length, 0);
	const restore = record.calls.find((call) => call.route === "social/session/restore");
	assert.equal(restore.body.deviceId, "dev_1");
	assert.equal(restore.body.identityAccessToken, "stored-id_did_june");
	assert.equal(restore.token, "stored-id_did_june");
});

test("a dead stored token heals through ONE custody-serialized renewal, never a direct mint", async () => {
	const record = io({ sessions: [{ name: "June River", accessToken: "member-2" }] }, { restoreFails: true, restoreFailsStatus: 401 });
	const updates = await resolveStoredNames(connections([["did_june", "Browser"]]), record);
	// The custody renewal owns the publishing: no update row rides back and
	// no openDeviceSession fires outside the lease.
	assert.deepEqual(updates, []);
	assert.deepEqual(record.calls.filter((call) => call.kind === "session"), []);
	assert.deepEqual(record.calls.filter((call) => call.kind === "renew"), [{ kind: "renew", did: "did_june", force: true }]);
});

test("a refused restore (non-401) also rides the custody renewal, not a parallel mint", async () => {
	const record = io({}, { restoreFails: true, restoreFailsStatus: 403 });
	await resolveStoredNames(connections([["did_june", "Browser"]]), record);
	assert.deepEqual(record.calls.filter((call) => call.kind === "session"), []);
	assert.ok(record.calls.some((call) => call.kind === "renew"));
});

test("resolveStoredNames changes nothing when the hub is unreachable and no custody is wired", async () => {
	const record = { openDeviceSession: async () => { throw new Error("offline"); }, request: async () => { throw new Error("offline"); } };
	const updates = await resolveStoredNames(connections([["did_june", "Browser"]]), record);
	assert.deepEqual(updates, []);
});

test("resolveStoredNames skips rows that cannot heal (non-device rows)", async () => {
	const calls = [];
	const rows = [
		{ url: "http://hub.test", identity: { id: "did_memberless", name: "Browser" } },
		{ deviceId: "dev_1", identity: { id: "did_nohub", name: "Browser" } },
		...connections([["did_linked", "Browser"]]),
	];
	const updates = await resolveStoredNames(rows, {
		openDeviceSession: async (connection, registration) => { calls.push(registration.did); return { accessToken: "tok", refreshToken: "refresh-tok" }; },
		request: async () => ({ sessions: [{ name: "Brian Noah", accessToken: "member-2", refreshToken: "member-refresh-2", networkId: "net_1" }] }),
	});
	assert.deepEqual(calls, []);
	assert.deepEqual(updates, [{
		id: "did_linked",
		name: "Brian Noah",
		token: "member-2",
		refreshToken: "member-refresh-2",
		networkId: "net_1",
	}]);
});

test("resolveStoredNames handles empty storage and memberless restore answers", async () => {
	assert.deepEqual(await resolveStoredNames([], io({})), []);
	// A restore that answers with no membership rows and no name: nothing to
	// adopt and nothing to heal — the identity plane stays untouched.
	const record = io({ sessions: [] });
	assert.deepEqual(await resolveStoredNames(connections([["did_june", "Browser"]]), record), []);
	assert.equal(record.calls.filter((call) => call.kind === "session").length, 0);
});

test("the legacy direct-mint path survives only for custody-less callers", async () => {
	// Without `renew`, a dead stored token falls back to the direct mint and
	// adopts what it mints (identity + membership when restore answers).
	const record = io({ sessions: [{ name: "June River", accessToken: "member-2", refreshToken: "member-refresh-2", networkId: "net_1" }] }, { restoreFails: true, restoreFailsStatus: 401 });
	const updates = await resolveStoredNames(connections([["did_june", "Browser"]]), {
		...record, renew: undefined,
	});
	// With restore also refused (the IO refuses every request), the mint is
	// adopted alone: identity plane carries the fresh session, the stored
	// membership tokens stand untouched.
	assert.deepEqual(updates, [{
		id: "did_june",
		name: "Browser",
		identityToken: "tok_did_june",
		identityRefreshToken: "fresh-refresh_did_june",
	}]);
});
