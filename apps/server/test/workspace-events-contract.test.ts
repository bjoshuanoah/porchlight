import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";
import { io as ioClient, type Socket } from "socket.io-client";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import { attachRealtimeGateway } from "../src/realtime-gateway.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-202 driving contract: the workspace live twin — the ONE jailed
 * workspace seam emits one change envelope per write/delete, the hub
 * carries them through the workspace:subscribe socket family (the jobs
 * family's verbatim shape), fan-out keyed by the member's own DID, and
 * another member's changes never cross.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function testHub() {
	const db = createMemoryStore();
	const config = normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
	const workspaceRoot = mkdtempSync(join(tmpdir(), "porch-workspace-events-"));
	config.workspace.root = workspaceRoot;
	const bootstrap = new BootstrapService(db, config, workspaceRoot);
	const app = createServer({
		store: db,
		readiness: OK_PROBES,
		config,
		bootstrap,
		memberKvBackend: new MapBackend(),
	});
	const listener = app.listen(0);
	const { promise, resolve } = Promise.withResolvers<number>();
	listener.on("listening", () => {
		const address = listener.address();
		resolve(typeof address === "object" && address ? address.port : 0);
	});
	const io = app.realtime || app.agentChat || app.jobsChat || app.workspaceChat
		? attachRealtimeGateway(listener, { realtime: app.realtime ?? null, agentChat: app.agentChat ?? null, jobsChat: app.jobsChat ?? null, workspaceChat: app.workspaceChat ?? null })
		: null;
	return { db, app, port: promise, close: () => { io?.close(); listener.close(); rmSync(workspaceRoot, { recursive: true, force: true }); } };
}

/** A second member on the same hub: the identity + device rows ride the
 * store (the owner-console bootMember pattern), then the SAME
 * device-bound session (nonce challenge → signature proof → token). */
async function memberSession(hub: { db: { collection: (name: string) => { insertOne(row: object): Promise<unknown> } }; port: Promise<number> }, deviceId: string, displayName: string): Promise<{ token: string; did: string }> {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	const device = { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
	const did = `did:porchlight:${deviceId}`;
	await hub.db.collection("identities").insertOne({
		_id: `ident_${deviceId}`, did, actorType: "human", displayName, email: null, handle: null,
		profile: {}, homingStatus: "home", migratedToIssuer: null, createdAt: new Date().toISOString(),
	});
	await hub.db.collection("device_registrations").insertOne({
		_id: `reg_${deviceId}`, did, deviceId, label: null, publicKeyJwk: device.publicKeyJwk,
		createdBy: "agent", status: "active", revokedAt: null, createdAt: new Date().toISOString(),
	});
	const port = await hub.port;
	const challenge = await fetch(`http://127.0.0.1:${port}/api/identity/session/challenge`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did }),
	});
	assert.equal(challenge.status, 200);
	const nonce = ((await challenge.json()) as Json).nonce as string;
	const session = await fetch(`http://127.0.0.1:${port}/api/identity/session`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did, deviceId: device.deviceId, nonce, signature: sign(null, Buffer.from(nonce, "utf8"), device.privateKey).toString("base64url") }),
	});
	assert.equal(session.status, 201);
	return { token: ((await session.json()) as Json).accessToken as string, did };
}

/** One next workspace-event envelope on a subscribed socket. The timeout
 * bound is a failure bound, never a fixed wait — the event resolves the
 * instant the socket delivers it. */
function nextWorkspaceEvent(socket: Socket, timeoutMs = 4000): Promise<Json> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("no workspace-event arrived")), timeoutMs);
		socket.once("workspace-event", (envelope: Json) => { clearTimeout(timer); resolve(envelope); });
	});
}

function connectSocket(port: number): Promise<Socket> {
	return new Promise((resolve, reject) => {
		const socket = ioClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
		socket.on("connect", () => resolve(socket));
		socket.on("connect_error", (error) => reject(error));
	});
}

test("PORCH-202: the workspace:subscribe family — the ONE jailed seam's change envelopes fan out to the member's own channels and never cross", async (t) => {
	const hub = testHub();
	t.after(() => hub.close());
	const mine = await memberSession(hub, "ws-dev-1", "Ada Workspace");
	const other = await memberSession(hub, "ws-dev-2", "June Elsewhere");

	// The unauthenticated perimeter: no valid token, no channel.
	const refusedSocket = await connectSocket(await hub.port);
	t.after(() => refusedSocket.close());
	const refused = await new Promise<Json>((resolve) => {
		refusedSocket.emit("workspace:subscribe", { token: "not-a-real-token" }, (ack: Json) => resolve(ack));
	});
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "E_MUST_SIGN_IN");

	const mineSocket = await connectSocket(await hub.port);
	t.after(() => mineSocket.close());
	const mineSub = await new Promise<Json>((resolve) => {
		mineSocket.emit("workspace:subscribe", { token: mine.token }, (ack: Json) => resolve(ack));
	});
	assert.equal(mineSub.ok, true);
	const otherSocket = await connectSocket(await hub.port);
	t.after(() => otherSocket.close());
	const otherSub = await new Promise<Json>((resolve) => {
		otherSocket.emit("workspace:subscribe", { token: other.token }, (ack: Json) => resolve(ack));
	});
	assert.equal(otherSub.ok, true);

	// A workspace write (the member's intake) lands ONE change envelope on
	// the member's channel...
	const expected = nextWorkspaceEvent(mineSocket);
	const crossed: Json[] = [];
	otherSocket.on("workspace-event", (envelope: Json) => crossed.push(envelope));
	const landed = await fetch(`http://127.0.0.1:${await hub.port}/api/agent/me/workspace/files`, {
		method: "POST",
		headers: {
			"content-type": "application/octet-stream",
			authorization: `Bearer ${mine.token}`,
			"x-workspace-file-name": "plan.txt",
			"x-workspace-file-mime": "text/plain",
			"x-workspace-session": "conv-a",
		},
		body: Buffer.from("the plan", "utf8"),
	});
	assert.ok(landed.ok, `the intake landed: ${landed.status}`);
	const envelope = await expected;
	assert.equal(envelope.type, "workspace.change");
	assert.equal(envelope.action, "added");
	assert.equal(envelope.did, mine.did);
	assert.equal(envelope.via, "intake");
	assert.ok(String(envelope.path as string).endsWith("plan.txt"));

	// ...and never crosses to another member's channel (bounded-wait
	// negative: an arrival inside the window would fail loudly).
	await new Promise((resolve) => setTimeout(resolve, 400));
	assert.equal(crossed.length, 0, "a cross-member channel receives nothing");

	// The member's panel subscription is the read's twin: the mirror read
	// after the event carries the file in place — no refresh step exists.
	const mirror = await fetch(`http://127.0.0.1:${await hub.port}/api/agent/me/workspace/mirror`, {
		headers: { authorization: `Bearer ${mine.token}` },
	});
	assert.ok(mirror.ok);
	const mirrorBody = (await mirror.json()) as Json;
	assert.ok(JSON.stringify(mirrorBody).includes("plan.txt"), "the live change renders in the ONE mirror-of-record projection");
});
