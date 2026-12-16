import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync, randomUUID } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-190/213 transport contract: the member workspace over the running hub
 * — the project-mirror browser and intake (owner-scoped in this hub, the
 * only account a fresh hub carries), view + download serving with the
 * own-workspace-only resolution (a path outside the requesting member's
 * root resolves nothing), and the owner's per-member quota governance.
 * The cross-member isolation and forged-reference refusals are pinned at
 * the module level (modules/agent/test/workspace.test.js); here the
 * transport vocabulary (401/404/413 typed refusals, dispositions, the
 * governance REST shape) is what is on trial.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

function testHub() {
	const db = createMemoryStore();
	const config = mutableConfig();
	const bootstrap = new BootstrapService(db, config, `/tmp/porchlight-workspace-test-${randomUUID()}`);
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

async function homeSession(hub: { port: Promise<number> | number }, device: DevicePair): Promise<{ token: string; did: string }> {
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
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did, deviceId: device.deviceId, nonce, signature: sign(null, Buffer.from(nonce, "utf8"), device.privateKey).toString("base64url") }),
	});
	assert.equal(session.status, 201);
	return { token: ((await session.json()) as Json).accessToken as string, did };
}

interface World {
	port: number
	owner: { token: string; did: string }
	callAsJson: (path: string, method?: string, payload?: unknown) => Promise<{ status: number; body: Json; text: string }>
	/** The intake lane of record (PORCH-218): raw file bytes + headers — the exact shape the member chat composer sends. */
	callIntake: (file: { name: string; mime?: string | null; session?: string | null; bytes: Buffer }) => Promise<{ status: number; body: Json; text: string }>
	getBytes: (path: string) => Promise<{ status: number; bytes: Buffer; disposition: string }>
}

async function setupWorld(t: { after(fn: () => unknown): unknown }): Promise<World> {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const ownerPair = homePair("workspace-dev-owner");
	const owner = await homeSession(hub, ownerPair);
	const auth = { "content-type": "application/json", authorization: `Bearer ${owner.token}` };

	const callAsJson = async (path: string, method = "GET", payload: unknown = null): Promise<{ status: number; body: Json; text: string }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: auth,
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		const body = (text ? JSON.parse(text) : {}) as Json;
		return { status: res.status, body, text };
	};

	const callIntake = async (file: { name: string; mime?: string | null; session?: string | null; bytes: Buffer }): Promise<{ status: number; body: Json; text: string }> => {
		const res = await fetch(`http://127.0.0.1:${port}/api/agent/me/workspace/files`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${owner.token}`,
				"content-type": "application/octet-stream",
				"x-workspace-file-name": encodeURIComponent(file.name),
				...(file.mime ? { "x-workspace-file-mime": file.mime } : {}),
				...(file.session ? { "x-workspace-session": file.session } : {}),
			},
			body: file.bytes,
		});
		const text = await res.text();
		const body = (text ? JSON.parse(text) : {}) as Json;
		return { status: res.status, body, text };
	};

	const getBytes = async (path: string): Promise<{ status: number; bytes: Buffer; disposition: string }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${owner.token}` } });
		return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()), disposition: res.headers.get("content-disposition") ?? "" };
	};

	return { port, owner, callAsJson, callIntake, getBytes };
}

test("the workspace rides the member perimeter: unsigned refuses, intake lands with its parse, serving resolves own-workspace only", async (t) => {
	const world = await setupWorld(t);
	// Unsigned → the device-bound identity perimeter holds (401, like every member vertical).
	const unsigned = await fetch(`http://127.0.0.1:${world.port}/api/agent/me/workspace/mirror`);
	assert.equal(unsigned.status, 401);
	// A supported intake lands and shows in the member's mirror (the binary
	// lane of record — raw bytes + headers, PORCH-218).
	const csv = "item,packed\ntowel,yes";
	const landed = await world.callIntake({ name: "todo.csv", mime: "text/csv", session: "default", bytes: Buffer.from(csv, "utf8") });
	assert.equal(landed.status, 200, landed.text);
	const read = await world.callAsJson("/api/agent/me/workspace/mirror");
	assert.equal(read.status, 200);
	assert.deepEqual((read.body.unfiled as Json[]).map((file) => file.path), ["todo.csv"], "no conversation store wired: the file renders unfiled, never hidden");
	// Serving resolves for the file's own member (view mode, inline).
	const serve = await world.getBytes("/api/agent/me/workspace/file?path=todo.csv&mode=view");
	assert.equal(serve.status, 200);
	assert.equal(serve.bytes.toString("utf8"), csv);
	// A path outside the requesting member's own root resolves nothing (404, never a 200 of someone else's bytes).
	const foreign = await world.getBytes("/api/agent/me/workspace/file?path=seeded%2Fnotes.txt");
	assert.equal(foreign.status, 404);
});

test("intake lands a supported file with its parse and refuses oversized or unsupported in plain language", async (t) => {
	const world = await setupWorld(t);
	const csv = "item,packed\ntowel,yes";
	const landed = await world.callIntake({ name: "todo.csv", mime: "text/csv", session: "default", bytes: Buffer.from(csv, "utf8") });
	assert.equal(landed.status, 200, landed.text);
	const file = landed.body.file as Json;
	assert.equal(file.mime, "text/csv");
	assert.deepEqual(((landed.body.parse as Json).rows) as string[][], [["item", "packed"], ["towel", "yes"]]);
	// The landed file serves right back member-scoped (download disposition).
	const download = await world.getBytes(`/api/agent/me/workspace/file?path=${encodeURIComponent(file.path as string)}&mode=download`);
	assert.equal(download.status, 200);
	assert.equal(download.bytes.toString("utf8"), csv);
	assert.match(download.disposition, /^attachment;/);
	// An unsupported format refuses plainly (400), storing nothing.
	const unsupported = await world.callIntake({ name: "app.exe", mime: "application/octet-stream", session: "default", bytes: Buffer.from("MZ stub", "utf8") });
	assert.equal(unsupported.status, 400);
	assert.equal(unsupported.body.code, "E_PARSE_UNSUPPORTED");
	assert.match(unsupported.body.error as string, /format/);
	// A name collision never overwrites: the intake lands a suffixed variant.
	const again = await world.callIntake({ name: "todo.csv", mime: "text/csv", session: "default", bytes: Buffer.from("b\n2", "utf8") });
	assert.equal(again.status, 200);
	assert.equal((again.body.file as Json).path, "todo-2.csv");
});

test("the owner sets per-member quotas and usage renders against them on the governance surface", async (t) => {
	const world = await setupWorld(t);
	const set = await world.callAsJson(
		`/api/agent/workspace-governance/${encodeURIComponent(world.owner.did)}/quota`,
		"PUT",
		{ quotaBytes: 200 },
	);
	assert.equal(set.status, 200, set.text);
	assert.equal(set.body.quotaBytes, 200);
	// A within-quota intake lands; the exceeding one refuses with 413.
	const within = await world.callIntake({ name: "small.csv", mime: "text/csv", session: "default", bytes: Buffer.from("a,b\n1,2", "utf8") });
	assert.equal(within.status, 200, within.text);
	const refused = await world.callIntake({ name: "big.csv", mime: "text/csv", session: "default", bytes: Buffer.alloc(300, 0x61) });
	assert.equal(refused.status, 413);
	assert.equal(refused.body.code, "E_WORKSPACE_QUOTA_EXCEEDED");
	assert.match(refused.body.error as string, /quota/);
	// The owner's governance surface renders the usage against the quota.
	const govern = await world.callAsJson("/api/agent/workspace-governance");
	assert.equal(govern.status, 200);
	const rows = (govern.body.members ?? []) as Json[];
	const ownRow = (rows.find((row) => row.memberId === world.owner.did) ?? {}) as Json;
	assert.equal(ownRow.quotaBytes, 200);
	assert.ok((ownRow.usedBytes as number) >= 7, "usage renders from the jailed store");
	// Clearing works (null = unrestricted of record) — the next big intake lands.
	const clear = await world.callAsJson(
		`/api/agent/workspace-governance/${encodeURIComponent(world.owner.did)}/quota`,
		"PUT",
		{ quotaBytes: null },
	);
	assert.equal(clear.status, 200);
	assert.equal(clear.body.quotaBytes, null);
	const freed = await world.callIntake({ name: "big2.csv", mime: "text/csv", session: "default", bytes: Buffer.alloc(300, 0x62) });
	assert.equal(freed.status, 200, freed.text);
});

test("PORCH-218 the intake rides the binary lane at real family-file sizes: a multi-MiB document lands intact, never 413", async (t) => {
	const world = await setupWorld(t);
	// A real-sized document (2 MiB) — far above the old defect's ceiling
	// (a file above ~73 KB base64-expanded met the app-wide ~100 kb JSON
	// limit and 413'd). The parse may refuse its output ceiling in plain
	// language; the file itself must land through the lane, never at the
	// parse layer.
	const bytes = Buffer.alloc(2 * 1024 * 1024, 0x61);
	for (let i = 0; i < bytes.length; i += 4096) bytes[i] = 0x21 + (i & 0x1f);
	const landed = await world.callIntake({ name: "family-visit.log", mime: "text/plain", session: "default", bytes });
	assert.equal(landed.status, 200, landed.text.slice(0, 200));
	const file = landed.body.file as Json;
	assert.equal(file.size, bytes.byteLength);
	// Serving returns every byte — the payload reached storage intact.
	const serve = await world.getBytes(`/api/agent/me/workspace/file?path=${encodeURIComponent(file.path as string)}&mode=download`);
	assert.equal(serve.status, 200);
	assert.ok(serve.bytes.equals(bytes), "the served bytes are the uploaded bytes, untruncated, untransformed");
});

test("PORCH-218 over the hub upload limit the intake refuses in plain language — a raw status code is never the trace", async (t) => {
	const db = createMemoryStore();
	const config = mutableConfig();
	config.workspace.uploadLimitBytes = 4096;
	const bootstrap = new BootstrapService(db, config, `/tmp/porchlight-workspace-test-${randomUUID()}`);
	const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap });
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	t.after(() => { listener.closeIdleConnections(); listener.close(); });
	const port = await promise;
	const ownerPair = homePair("workspace-limit-owner");
	const owner = await homeSession({ port }, ownerPair);
	// An 8 KB body against a 4 KiB lane cap: the parse-layer refusal answers
	// as plain-language JSON with the limit named — never body-parser's HTML.
	const res = await fetch(`http://127.0.0.1:${port}/api/agent/me/workspace/files`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${owner.token}`,
			"content-type": "application/octet-stream",
			"x-workspace-file-name": "big.log",
		},
		body: Buffer.alloc(8 * 1024, 0x61),
	});
	const body = (await res.json()) as Json;
	assert.equal(res.status, 413);
	assert.equal(body.code, "E_WORKSPACE_UPLOAD_TOO_LARGE");
	assert.match(body.error as string, /larger than the hub upload limit of 0 MiB|hub upload limit/);
	assert.match(body.error as string, /Send a smaller file/);
	// And the composer stays usable: a small file lands right after the refusal.
	const small = await fetch(`http://127.0.0.1:${port}/api/agent/me/workspace/files`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${owner.token}`,
			"content-type": "application/octet-stream",
			"x-workspace-file-name": "small.txt",
			"x-workspace-file-mime": "text/plain",
			"x-workspace-session": "default",
		},
		body: Buffer.from("a small hand-over", "utf8"),
	});
	assert.equal(small.status, 200);
});
