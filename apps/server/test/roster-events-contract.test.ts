import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore, DEFAULT_CONFIG, normalizeConfig } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";
import { io as ioClient, type Socket } from "socket.io-client";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import { attachRealtimeGateway } from "../src/realtime-gateway.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-264 driving contract: the migration wizard's roster socket family
 * (the jobs/workspace seam's verbatim shape) — the roster:subscribe family
 * carries the migration's own stage envelopes (`roster-event`), the fan-out
 * keys on the ACTOR's did (the owner who runs the owner-gated import), and
 * another member's channels never read another member's run.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function testHub() {
	const db = createMemoryStore();
	const config = normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
	const workspaceRoot = mkdtempSync(join(tmpdir(), "porch-roster-events-"));
	config.workspace.root = workspaceRoot;
	const app = createServer({
		store: db,
		readiness: OK_PROBES,
		config,
		bootstrap: new BootstrapService(db, config, config.workspace.root),
		memberKvBackend: new MapBackend(),
	});
	const listener = app.listen(0);
	const { promise, resolve } = Promise.withResolvers<number>();
	listener.on("listening", () => {
		const address = listener.address();
		resolve(typeof address === "object" && address ? address.port : 0);
	});
	const io = app.realtime || app.agentChat || app.jobsChat || app.workspaceChat || app.rosterChat
		? attachRealtimeGateway(listener, { realtime: app.realtime ?? null, agentChat: app.agentChat ?? null, jobsChat: app.jobsChat ?? null, workspaceChat: app.workspaceChat ?? null, rosterChat: app.rosterChat ?? null })
		: null;
	return { db, app, port: promise, close: () => { io?.close(); listener.close(); rmSync(workspaceRoot, { recursive: true, force: true }); } };
}

/** A member on the hub: the identity + device rows ride the store, then
 * the SAME device-bound session (nonce challenge → signature proof →
 * token) the REST agent surface's verifier reads. */
async function memberSession(hub: { db: { collection: (name: string) => { insertOne(row: object): Promise<unknown> } }; port: Promise<number> }, deviceId: string, displayName: string): Promise<{ token: string; did: string }> {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	const did = `did:porchlight:${deviceId}`;
	await hub.db.collection("identities").insertOne({
		_id: `ident_${deviceId}`, did, actorType: "human", displayName, email: null, handle: null,
		profile: {}, homingStatus: "home", migratedToIssuer: null, createdAt: new Date().toISOString(),
	});
	await hub.db.collection("device_registrations").insertOne({
		_id: `reg_${deviceId}`, did, deviceId, label: null, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json,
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
		body: JSON.stringify({ did, deviceId, nonce, signature: sign(null, Buffer.from(nonce, "utf8"), privateKey).toString("base64url") }),
	});
	assert.equal(session.status, 201);
	return { token: ((await session.json()) as Json).accessToken as string, did };
}

function connectSocket(port: number): Promise<Socket> {
	const { promise, resolve, reject } = Promise.withResolvers<Socket>();
	const socket = ioClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
	socket.on("connect", () => resolve(socket));
	socket.on("connect_error", (error) => reject(error));
	return promise;
}

function subscribe(socket: Socket, family: string, token: string | null): Promise<Json> {
	const { promise, resolve } = Promise.withResolvers<Json>();
	socket.emit(`${family}:subscribe`, { token }, (ack: Json) => resolve(ack));
	return promise;
}

test("PORCH-264: the roster:subscribe family — the migration's stage envelopes fan out to the actor's channels and never cross", async (t) => {
	const hub = testHub();
	t.after(() => hub.close());
	assert.ok(hub.app.rosterChat, "the hub carries the migration wizard's socket seam");
	const owner = await memberSession(hub, "wiz-dev-1", "Ollie Owner");
	const other = await memberSession(hub, "wiz-dev-2", "June Elsewhere");

	// The unauthenticated perimeter: no valid token, no channel.
	const refusedSocket = await connectSocket(await hub.port);
	t.after(() => refusedSocket.close());
	const refused = await subscribe(refusedSocket, "roster", "not-a-real-token");
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "E_MUST_SIGN_IN");

	// The owner's wizard channel subscribes with the device-bound identity
	// token; the ack names the verified did (the routing key of record).
	const ownerSocket = await connectSocket(await hub.port);
	t.after(() => ownerSocket.close());
	const ownerSub = await subscribe(ownerSocket, "roster", owner.token);
	assert.equal(ownerSub.ok, true);
	assert.equal(ownerSub.did, owner.did);
	const otherSocket = await connectSocket(await hub.port);
	t.after(() => otherSocket.close());
	const otherSub = await subscribe(otherSocket, "roster", other.token);
	assert.equal(otherSub.ok, true);

	// The migration's own stage envelope fans to the ACTOR's channel only —
	// another member's roster channel reads nothing of the run.
	// The timeout bound is a failure bound, never a fixed wait — the
	// promise resolves the instant the socket delivers (socket.io has no
	// deterministic settlement handle over wire order, matching the
	// conversation contract test's documented socket-arrival exception).
	const wait = Promise.withResolvers<void>();
	const timer = setTimeout(() => wait.reject(new Error("no roster-event arrived")), 4000);
	const { promise: delivered, resolve: gotEnvelope } = Promise.withResolvers<Json>();
	ownerSocket.once("roster-event", (envelope: Json) => { clearTimeout(timer); gotEnvelope(envelope); wait.resolve(); });
	const crossed: Json[] = [];
	otherSocket.on("roster-event", (envelope: Json) => crossed.push(envelope));
	hub.app.rosterChat!.registry.fanout(owner.did, {
		type: "migration.stage", memberId: "did:porchlight:moved-member",
		phase: "upload-and-detect", state: "complete", at: new Date().toISOString(),
		detail: { sourceRuntime: "nanobot", sessionsFound: 2, entries: 4 },
	});
	const envelope = await delivered;
	assert.equal(envelope.type, "migration.stage");
	assert.equal(envelope.phase, "upload-and-detect");
	assert.equal(envelope.state, "complete");
	assert.equal(envelope.memberId, "did:porchlight:moved-member");
	// The registry never double-delivers and never crosses: one channel,
	// the owner's own. The settle below is the documented socket-arrival
	// exception (no deterministic handle over socket.io message order on
	// the wire); it only proves the assertions below read after the run
	// settled.
	await wait.promise;
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.deepEqual(crossed, [], "another member's roster channel received nothing of the run");

	// Unsubscribe drops the channel; the run's later stages reach nothing.
	ownerSocket.emit("roster:unsubscribe");
	// Same documented socket-arrival exception: the unsubscribe processes
	// ahead of the registry count assertion.
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(hub.app.rosterChat!.registry.count(owner.did), 0, "unsubscribe dropped exactly that channel");
});
