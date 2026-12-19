import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, sign, generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import { assembleAgentModule } from "@porchlight/agent";
import type { AgentModuleServices } from "@porchlight/agent";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-252 (PORCH-I-013 PRD 1 + TS 1, the member grant class) over the
 * running hub: the owner settings surface's per-member local-network
 * grant/revoke (the governance pair beside the workspace governance), the
 * owner-only write perimeter, the owner-attributed audited flips with
 * resolved display names at the surface seam — and, through the REAL
 * assembled module sharing the same store, the guard's admission step:
 * an ungranted member's private-range call refuses with the owner fix
 * path, the granted member's call rides the ONE managed path with its
 * local-target audit class, and the flip applies live with no restart.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

function testHub() {
	const db = createMemoryStore();
	const config = mutableConfig();
	const bootstrap = new BootstrapService(db, config, `/tmp/porchlight-network-grants-${randomUUID()}`);
	const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap });
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	return { db, port: promise, close: () => { listener.closeIdleConnections(); listener.close(); } };
}

type DevicePair = { deviceId: string; privateKey: KeyObject; publicKeyJwk: Json };

function homePair(deviceId: string): DevicePair {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

async function homeSession(hub: { port: Promise<number> }, device: DevicePair): Promise<{ token: string; did: string }> {
	const port = await hub.port;
	const created = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/account`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ firstName: "Porch", lastName: "Owner", device: { deviceId: device.deviceId, publicKeyJwk: device.publicKeyJwk } }),
	});
	assert.equal(created.status, 201);
	const createdBody = (await created.json()) as Json;
	const did = ((createdBody.account as Json) ?? createdBody).did as string;
	const challenge = await fetch(`http://127.0.0.1:${port}/api/identity/session/challenge`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did }),
	});
	const nonce = ((await challenge.json()) as Json).nonce as string;
	const session = await fetch(`http://127.0.0.1:${port}/api/identity/session`, {
		method: "POST", headers: { "content-type": "application/json", },
		body: JSON.stringify({ did, deviceId: device.deviceId, nonce, signature: sign(null, Buffer.from(nonce, "utf8"), device.privateKey).toString("base64url") }),
	});
	assert.equal(session.status, 201);
	return { token: ((await session.json()) as Json).accessToken as string, did };
}

/** The minimal store shape the identity/device seeding writes through. */
interface CollectionStore { collection(name: string): { insertOne(row: Json): Promise<unknown> } }

/** A plain member with her own identity + device (the owner-only surface's refused writer). */
async function seedMember(hub: { db: CollectionStore; port: Promise<number> }, did: string, pair: DevicePair, name: string): Promise<{ token: string; did: string }> {
	hub.db.collection("identities").insertOne({
		_id: `ident_${randomUUID()}`, did, actorType: "human", displayName: name, email: null, handle: null,
		profile: {}, homingStatus: "home", migratedToIssuer: null, createdAt: new Date().toISOString(),
	});
	hub.db.collection("device_registrations").insertOne({
		_id: `reg_${randomUUID()}`, did, deviceId: pair.deviceId, label: null, publicKeyJwk: pair.publicKeyJwk, createdBy: "agent", status: "active", revokedAt: null, createdAt: new Date().toISOString(),
	});
	const rpc = async (path: string, payload: object | null, method = "GET"): Promise<{ status: number; body: Json }> => {
		const port = await hub.port;
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			...(payload === null ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }),
		});
		return { status: res.status, body: (await res.json()) as Json };
	};
	const challenge = await rpc("/api/identity/session/challenge", { did }, "POST");
	const session = await rpc("/api/identity/session", {
		did, deviceId: pair.deviceId, nonce: challenge.body.nonce, signature: sign(null, Buffer.from(challenge.body.nonce as string, "utf8"), pair.privateKey).toString("base64url"),
	}, "POST");
	assert.equal(session.status, 201, `member session failed: ${JSON.stringify(session.body)}`);
	return { token: session.body.accessToken as string, did };
}

/** The assembled grants-test world of record: the running hub + the REAL module over the same store. */
interface GrantsWorld {
	port: number;
	owner: { token: string; did: string };
	member: { token: string; did: string };
	call: (path: string, method?: string, payload?: object | null, token?: string) => Promise<{ status: number; body: Json; text: string }>;
	agentModule: AgentModuleServices;
	hub: { port: Promise<number>; close: () => void };
}

async function setupWorld(
	t: { after(fn: () => unknown): unknown },
	assembly: { egressResolve?: (host: string) => Promise<Array<{ address: string; family: number }>>; egressFetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response> } = {},
): Promise<GrantsWorld> {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const pair = homePair("grants-dev-owner");
	const owner = await homeSession(hub, pair);
	const memberPair = homePair("grants-dev-member");
	const member = await seedMember(hub, "did:porch:june", memberPair, "June");

	// The REAL module assembly over the SAME store (the toolRegistry + audit
	// family of record — the guard's admission step rides the hub's own
	// wiring, and the flip routes write the same collection it reads).
	const agentModule = assembleAgentModule(hub.db as unknown as { collection(name: string): unknown }, {
		...(assembly.egressResolve ? { egressResolve: assembly.egressResolve } : {}),
		...(assembly.egressFetch ? { egressFetch: assembly.egressFetch } : {}),
	});

	const call = async (path: string, method = "GET", payload: object | null = null, token = owner.token): Promise<{ status: number; body: Json; text: string }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json, text };
	};

	return { hub, port, owner, member, call, agentModule };
}

/** The audit family's read view the tests ride. */
interface AuditView { list(i: { limit: number }): Promise<{ rows: Json[] }> }

const auditRows = async (world: GrantsWorld, type: string): Promise<Json[]> => {
	const rows = ((await (world.agentModule.auditService as AuditView).list({ limit: 200 })).rows) as Json[];
	return rows.filter((row) => row.type === type);
};

const LOCAL_HOST = "http://127.0.0.1:11434/api/generate";

test("PORCH-252 ac-5 / PORCH-274: the merged roster projection renders the per-member local-network control, default off, and only the owner writes it", async (t) => {
	const world = await setupWorld(t);
	// The governance read: the roster projection's rows carry the
	// localNetwork state of record — default off for every member.
	const govern = await world.call("/api/agent/roster");
	assert.equal(govern.status, 200);
	const rows = (govern.body.rows ?? []) as Json[];
	assert.ok(rows.length >= 2, "the roster projection carries every member");
	for (const row of rows) {
		const grant = (row.localNetwork ?? {}) as Json;
		assert.equal(grant.granted, false, `${String(row.memberName)} starts ungranted — the default of every member`);
		assert.equal(grant.updatedByName, null);
	}

	// The owner flips the member's grant; the member-authenticated attempt
	// refuses — only the owner sees and writes this seam.
	const memberPut = await world.call(`/api/agent/workspace-governance/${encodeURIComponent(world.member.did)}/local-network`, "PUT", { granted: true }, world.member.token);
	assert.equal(memberPut.status, 403, memberPut.text);
	assert.equal((memberPut.body as Json).code, "E_NOT_PERMITTED");
	const flip = await world.call(`/api/agent/workspace-governance/${encodeURIComponent(world.member.did)}/local-network`, "PUT", { granted: true });
	assert.equal(flip.status, 200, flip.text);
	assert.equal((flip.body as Json).granted, true);
	assert.equal((await world.call(`/api/agent/workspace-governance/${encodeURIComponent(world.member.did)}/local-network`, "PUT", { granted: "yes" })).status, 400, "a malformed body refuses");

	// The read again: the grant stands, attribution resolved to the acting
	// owner's display name (never a DID).
	const afterRows = ((await world.call("/api/agent/roster")).body.rows ?? []) as Json[];
	const june = (afterRows.find((row) => row.memberId === world.member.did) ?? {}) as Json;
	const grant = (june.localNetwork ?? {}) as Json;
	assert.equal(grant.granted, true);
	assert.equal(grant.updatedByName, "Porch Owner", "the flip's attribution renders resolved names, never a DID");
	assert.ok(typeof grant.updatedAt === "string" && grant.updatedAt.length > 0);
	assert.equal((june as Json).localNetworkAccess, "granted", "the merged column renders the state of record");
	const displayStrings = afterRows
		.map((row) => `${JSON.stringify(row.memberName ?? "")}${JSON.stringify(row.localNetwork ?? "")}`)
		.join("");
	assert.equal(displayStrings.includes(world.owner.did), false, "no DID renders through the surface's display strings");

	// The flip's audited row: owner-attributed, from/to carried.
	const flips = await auditRows(world, "network-grant-flip");
	assert.equal(flips.length, 1);
	assert.equal(flips[0].actorIdentityRef, world.owner.did);
	assert.deepEqual(flips[0].detail as Json, { memberId: world.member.did, from: false, to: true });

	// An equal flip is a no-op (no write, no second row — a no-op is not a flip).
	await world.call(`/api/agent/workspace-governance/${encodeURIComponent(world.member.did)}/local-network`, "PUT", { granted: true });
	assert.equal((await auditRows(world, "network-grant-flip")).length, 1);
});

test("PORCH-252 ac-1/ac-2/ac-3: the guard refuses ungranted, the owner's REST flip admits live on the SAME hub process, and every verdict lands its local audit row", async (t) => {
	const seen: string[] = [];
	const world = await setupWorld(t, {
		egressResolve: async () => [{ address: "93.184.216.34", family: 4 }],
		egressFetch: (async (url: string) => { seen.push(String(url)); return new Response("{\"ok\":true}", { status: 200, headers: { "content-type": "application/json" } }); }) as never,
	});
	const authority = { memberId: world.member.did, scopes: [] as string[] };
	const registry = world.agentModule.toolRegistry!;

	// The default posture: the member's agent reaching the loopback refuses
	// exactly as the standing internal-range refusal — plain language
	// naming the owner as the fix path, audited, before any byte leaves.
	await assert.rejects(
		() => registry.execute("web_fetch", { url: LOCAL_HOST }, authority),
		(error: Error) => { assert.match(String(error.message), /owner/); assert.match(String(error.message), /local network access/); return true; },
		"the ungranted refusal names the owner as the fix path",
	);
	assert.deepEqual(seen, [], "the transport never ran");
	const refusedRows = (await auditRows(world, "tool-egress")) as Json[];
	const refused = refusedRows.find((row) => (row.detail as Json).outcome === "refused") as Json;
	assert.ok(refused);
	assert.equal((refused.detail as Json).hostClass, "loopback");
	assert.equal((refused.detail as Json).tool, "web_fetch");
	assert.equal(refused.actorIdentityRef, world.member.did);

	// The owner's flip through the running hub's REST surface (the member
	// is the roster-visible member) — the SAME process, no restart.
	const flip = await world.call(`/api/agent/workspace-governance/${encodeURIComponent(world.member.did)}/local-network`, "PUT", { granted: true });
	assert.equal(flip.status, 200, flip.text);

	// The member's next call admits through the single managed path: the
	// same registry, the same service instance, the injected transport ran.
	const outcome = (await registry.execute("web_fetch", { url: LOCAL_HOST }, authority)) as Json;
	assert.equal(outcome.ok, true);
	assert.deepEqual(seen, [LOCAL_HOST], "one managed path — the admitted call rode the transport");
	const admittedRows = (await auditRows(world, "tool-egress")) as Json[];
	const admitted = admittedRows.find((row) => (row.detail as Json).outcome !== "refused") as Json;
	assert.ok(admitted);
	assert.equal((admitted.detail as Json).hostClass, "loopback", "the admitted audit row carries the local-target class");
	assert.equal((admitted.detail as Json).targetHost, "127.0.0.1");

	// The revoke flips live too: the next call refuses again, no restart.
	const revoke = await world.call(`/api/agent/workspace-governance/${encodeURIComponent(world.member.did)}/local-network`, "PUT", { granted: false });
	assert.equal(revoke.status, 200);
	await assert.rejects(() => registry.execute("web_fetch", { url: LOCAL_HOST }, authority), (error: Error) => /owner/.test(String(error.message)));
	const flips = await auditRows(world, "network-grant-flip");
	assert.equal(flips.length, 2, "grant + revoke each landed their owner-attributed row");
});
