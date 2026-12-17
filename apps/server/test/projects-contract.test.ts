import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync, randomUUID, createHash } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";
import type { KeyValueBackend } from "@porchlight/agent-runtime";

/**
 * PORCH-213 transport contract (the user-testing 404 defect): the member
 * projects vertical rides the RUNNING hub under /api/agent/me/projects —
 * the route family is registered at boot like every agent vertical, and a
 * hub whose process predates the routes is the exact surface that 404s
 * the member's Projects tab while every older /api/agent surface keeps
 * working. The contract pins the full family over the mounted hub so a
 * broken or missing mount can never ship unnoticed again: the perimeter
 * (unsigned 401), the member law (no agent yet → the typed 409, never a
 * guessed row), and the create/list/membership vocabulary over the real
 * hub store.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

function testHub() {
	const db = createMemoryStore();
	const config = mutableConfig();
	const bootstrap = new BootstrapService(db, config, `/tmp/porchlight-projects-test-${randomUUID()}`);
	const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap, memberKvBackend: memoryKvBackend() });
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	return { db, configDir: bootstrap.configDir, port: promise, close: () => { listener.closeIdleConnections(); listener.close(); } };
}

/** An in-memory KeyValueBackend injected through the SAME public option the boot wires over Mongo (memberKvBackend(deps.db)). */
function memoryKvBackend(): KeyValueBackend {
	const map = new Map<string, unknown>();
	return {
		async get(key: string) {
			return map.get(key);
		},
		async set(key: string, value: unknown) {
			map.set(key, value);
			return value;
		},
		async delete(key: string) {
			map.delete(key);
			return true;
		},
		async list(prefix: string) {
			return [...map].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value }));
		},
	};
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
	configDir: string
	did: string
	call: (path: string, method?: string, payload?: Json) => Promise<{ status: number; body: Json }>
}

async function setupWorld(t: { after(fn: () => unknown): unknown }): Promise<World> {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const owner = await homeSession(hub, homePair("projects-dev-owner"));
	const call = async (path: string, method = "GET", payload: Json | null = null): Promise<{ status: number; body: Json }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		const body = (text ? JSON.parse(text) : {}) as Json;
		return { status: res.status, body };
	};
	return { port, configDir: hub.configDir, did: owner.did, call };
}

/** The member's on-disk workspace key of record (the sha256-slice layout the storage seam carries). */
function memberKey(memberId: string): string {
	return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

test("the projects vertical rides the hub: the perimeter, the member law, and the full route family never 404", async (t) => {
	const world = await setupWorld(t);
	// Unsigned → the device-bound identity perimeter holds (401, like every member vertical) — never a route-table 404.
	const unsigned = await fetch(`http://127.0.0.1:${world.port}/api/agent/me/projects`);
	assert.equal(unsigned.status, 401);

	// Signed, no member agent yet → the typed member law (409 E_AGENT_REQUIRED), the route exists and composes it.
	const preAgent = await world.call("/api/agent/me/projects");
	assert.equal(preAgent.status, 409);
	assert.equal((preAgent.body as Json).code, "E_AGENT_REQUIRED");

	// The member agent of record opens the vertical: list renders empty, create lands a projection.
	const named = await world.call("/api/agent/me/agent", "POST", { name: "Jarvis" });
	assert.equal(named.status, 200, JSON.stringify(named.body));
	const empty = await world.call("/api/agent/me/projects");
	assert.equal(empty.status, 200);
	assert.deepEqual(empty.body, { projects: [] });

	const created = await world.call("/api/agent/me/projects", "POST", { name: "House" });
	assert.equal(created.status, 200, JSON.stringify(created.body));
	const project = (created.body.project ?? {}) as Json;
	assert.equal(project.name, "House");
	assert.ok(typeof project.id === "string" && (project.id as string).startsWith("memberproject_"), JSON.stringify(project));
	assert.deepEqual(project.conversationIds, []);
	// PORCH-247: creation seeded the project's workspace directory — the
	// projection carries the claim and the DIRECTORY stands on disk under
	// the hub's own workspace root (the running hub's default: configDir/
	// workspace), reachable as a plain real folder through the browser's
	// tree read.
	assert.equal(project.workspaceDir, "House", "the projection carries the seeded directory claim");
	const seededDir = join(world.configDir, "workspace", memberKey(world.did), "House");
	assert.equal(existsSync(seededDir), true, "the project's directory stands in the member's workspace on the running hub");
	const tree = await world.call("/api/agent/me/workspace/tree");
	assert.equal(tree.status, 200, JSON.stringify(tree.body));
	const treeRows = ((tree.body.entries ?? []) as Json[]).filter((entry) => entry.path === "House");
	assert.deepEqual(treeRows.map((entry) => ({ path: entry.path, kind: entry.kind, name: entry.name })), [{ path: "House", kind: "dir", name: "House" }], "the seeded directory renders as a plain real folder — no project grouping, no special casing");

	// The list carries the project; a duplicate name refuses plainly (400, never a second project of one name).
	const list = await world.call("/api/agent/me/projects");
	assert.equal(list.status, 200);
	assert.equal(((list.body.projects as Json[])[0] as Json).name, "House");
	const duplicate = await world.call("/api/agent/me/projects", "POST", { name: "House" });
	assert.equal(duplicate.status, 400);
	assert.equal((duplicate.body as Json).code, "E_VALIDATION");

	// Membership rides the sessions model by the member's own conversation id: a minted member conversation files, a foreign one refuses plainly (400), and removal clears the id.
	const conversation = await world.call("/api/agent/me/conversations", "POST", {});
	assert.equal(conversation.status, 200, JSON.stringify(conversation.body));
	const conversationId = ((conversation.body.conversation ?? {}) as Json).id as string;
	assert.ok(typeof conversationId === "string" && conversationId.length > 0, JSON.stringify(conversation.body));
	const added = await world.call(`/api/agent/me/projects/${project.id as string}/conversations`, "POST", { conversationId });
	assert.equal(added.status, 200, JSON.stringify(added.body));
	// PORCH-222: the membership write rides the ONE audited move — the re-file
	// response carries the move's verdict (the list read re-joins the rows).
	assert.deepEqual((added.body.moved ?? {}) as Json, { moved: true, conversationId, projectId: project.id });
	const foreignConversation = await world.call(`/api/agent/me/projects/${project.id as string}/conversations`, "POST", { conversationId: "conv_not_the_members" });
	assert.equal(foreignConversation.status, 400);
	const foreignProject = await world.call("/api/agent/me/projects/memberproject_none/conversations", "POST", { conversationId });
	assert.equal(foreignProject.status, 400);
	const removed = await world.call(`/api/agent/me/projects/${project.id as string}/conversations/${conversationId}`, "DELETE");
	assert.equal(removed.status, 200);
	assert.deepEqual((removed.body.moved ?? {}) as Json, { moved: true, conversationId, projectId: null });
});
