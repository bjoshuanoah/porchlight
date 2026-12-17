// PORCH-252: the per-member local-network grants of record (PORCH-I-013
// TS 1, the member grant class) — the owner-governance document family the
// guard and the code family's confinement read at call time. The tests of
// record: the ungranted default of every member, the admin-gated flip
// (owner-attributed, audited, equal flips no-op), the LIVE read (a flip
// applies from the next read with no restart), and the owner surface rows
// with attribution resolved to display names — never a DID.

import { test } from "node:test";
import assert from "node:assert/strict";

import { NetworkGrantsService } from "../src/services/network-grants.service.js";
import { AgentAuditService } from "../src/services/audit.service.js";

function grantsWorld({ names = null, isAdmin = null } = {}) {
	const store = { rows: [] };
	const audit = new AgentAuditService({
		async insertOne(row) { store.auditRows.push(row); },
		async find() { return [...store.auditRows]; },
	}, () => "2026-12-17T00:00:00Z");
	store.auditRows = [];
	const grants = new NetworkGrantsService({
		async findOne(query) { return store.rows.find((row) => row._id === query._id) ?? null; },
		async find() { return [...store.rows]; },
		async insertOne(row) { store.rows.push({ ...row }); },
		async updateOne(query, update) {
			const row = store.rows.find((r) => r._id === query._id);
			if (row) Object.assign(row, update.$set);
		},
	}, audit, {
		isAdmin: isAdmin ?? (async (did) => did === "owner"),
		names,
	}, () => "2026-12-17T00:00:00Z");
	return { grants, store, audit };
}

test("network grants: every member's default is ungranted, read live", async () => {
	const { grants } = grantsWorld();
	assert.equal(await grants.grantedFor("did:porch:unknown"), false, "no document = the ungranted default");
	const { grants: grantedWorld } = grantsWorld();
	await grantedWorld.set({ actorDid: "owner", memberId: "did:porch:m1", granted: true });
	assert.equal(await grantedWorld.grantedFor("did:porch:m1"), true);
	assert.equal(await grantedWorld.grantedFor("did:porch:other"), false, "the grant is member-keyed");
});

test("network grants: the owner flips grant and revoke — the write lands and each flip lands its owner-attributed audit row, live with no restart", async () => {
	const { grants, store } = grantsWorld();
	const granted = await grants.set({ actorDid: "owner", memberId: "did:porch:m1", granted: true });
	assert.equal(granted.granted, true);
	assert.equal(await grants.grantedFor("did:porch:m1"), true, "applies live — the guard reads at call time");
	const revoked = await grants.set({ actorDid: "owner", memberId: "did:porch:m1", granted: false });
	assert.equal(revoked.granted, false);
	assert.equal(await grants.grantedFor("did:porch:m1"), false, "the revoke applies live too");
	const flips = store.auditRows.filter((row) => row.type === "network-grant-flip");
	assert.equal(flips.length, 2, "one audited row per flip (grant + revoke)");
	assert.equal(flips[0].actorIdentityRef, "owner");
	assert.deepEqual(flips[0].detail, { memberId: "did:porch:m1", from: false, to: true });
	assert.deepEqual(flips[1].detail, { memberId: "did:porch:m1", from: true, to: false });
});

test("network grants: an equal flip is a no-op — no write, no flip row", async () => {
	const { grants, store } = grantsWorld();
	await grants.set({ actorDid: "owner", memberId: "did:porch:m1", granted: true });
	const again = await grants.set({ actorDid: "owner", memberId: "did:porch:m1", granted: true });
	assert.equal(again.granted, true);
	assert.equal(again.updatedAt, "2026-12-17T00:00:00Z");
	const flips = store.auditRows.filter((row) => row.type === "network-grant-flip");
	assert.equal(flips.length, 1, "a no-op is not a flip");
});

test("network grants: only the owner writes — a member's flip refuses", async () => {
	const { grants, store } = grantsWorld();
	await assert.rejects(
		() => grants.set({ actorDid: "did:porch:member", memberId: "did:porch:m1", granted: true }),
		(cause) => cause.code === "E_NOT_PERMITTED" && /owner/.test(cause.message),
	);
	assert.equal(store.auditRows.length, 0, "a refused flip lands nothing");
});

test("network grants: a malformed flip body refuses", async () => {
	const { grants, store } = grantsWorld();
	await assert.rejects(() => grants.set({ actorDid: "owner", memberId: "did:porch:m1", granted: "yes" }), (cause) => cause.code === "E_GRANT_BODY");
	await assert.rejects(() => grants.set({ actorDid: "owner", memberId: "", granted: true }), (cause) => cause.code === "E_GRANT_BODY");
	assert.equal(store.auditRows.length, 0);
});

test("network grants: the owner surface rows carry resolved display names and timestamps — never a DID; an unresolvable identity renders the fallback", async () => {
	const { grants } = grantsWorld({
		isAdmin: async () => true,
		names: async (dids) => dids.map((did) => ({ did, displayName: did === "owner" ? "Brian H." : null })),
	});
	await grants.set({ actorDid: "owner", memberId: "did:porch:m1", granted: true });
	await grants.set({ actorDid: "did:porch:ghost", memberId: "did:porch:m2", granted: true });
	const rows = await grants.rowsFor(["did:porch:m1", "did:porch:m2", "did:porch:m3"]);
	const m1 = rows.find((row) => row.memberId === "did:porch:m1");
	const m2 = rows.find((row) => row.memberId === "did:porch:m2");
	const m3 = rows.find((row) => row.memberId === "did:porch:m3");
	assert.equal(m1.granted, true);
	assert.equal(m1.updatedByName, "Brian H.");
	assert.equal(m1.updatedAt, "2026-12-17T00:00:00Z");
	assert.equal(m2.granted, true);
	assert.equal(m2.updatedByName, "Unknown member", "the unresolvable identity's fallback — never the raw DID");
	assert.ok(!JSON.stringify(rows).includes("did:porch:ghost"), "no DID ever renders through the surface rows");
	assert.equal(m3.granted, false, "the default state rides the row too");
	assert.equal(m3.updatedByName, null);
});
