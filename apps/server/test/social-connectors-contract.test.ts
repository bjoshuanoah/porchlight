import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, normalizeConfig, canonicalJson, createMemoryStore } from "@porchlight/shared";
import type { AgentModuleServices } from "@porchlight/agent";
import { MapBackend, ToolRegistry } from "@porchlight/agent-runtime";
import { ConversationService, assembleAgentModule } from "@porchlight/agent";
import { assembleSocialModule } from "@porchlight/social";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-193 transport + driving contract: the social connector family
 * (read-within-view + draft-and-handoff) over the running hub — the
 * reads ride the social module's OWN service verticals under the acting
 * member's perimeter (a member who cannot see something gets the honest
 * answer, never a peek), audit lands with agent attribution in the social
 * module's audit_events family, the draft handoff opens the member's
 * compose surface from the tool entry's own payload (the member posts;
 * no agent publish path exists anywhere — the registry's no-publish pin
 * and the no-draft-store pin), and the `social` owner gate composes live.
 *
 * The assembly rides the SAME public options the boot wires: the running
 * hub (createServer) drives the transport surfaces, and
 * assembleAgentModule over the same store with the social module's
 * agentConnectorSurface (exactly what the boot passes) drives the tool
 * calls — never a parallel injection path.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function testHub() {
	const db = createMemoryStore();
	const config = normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
	const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-social-test");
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

function devicePair(deviceId: string): DevicePair {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

async function call(port: number, path: string, init?: RequestInit): Promise<{ status: number; body: Json }> {
	const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
	const text = await res.text();
	return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json };
}

function bearerAuth(token: string): Record<string, string> {
	return { "content-type": "application/json", authorization: `Bearer ${token}` };
}

function signPayload(pair: DevicePair, payload: object): string {
	return sign(null, Buffer.from(canonicalJson(payload), "utf8"), pair.privateKey).toString("base64url");
}

async function identitySession(port: number, did: string, pair: DevicePair): Promise<string> {
	const challenge = await call(port, "/api/identity/session/challenge", {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ did }),
	});
	const session = await call(port, "/api/identity/session", {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did, deviceId: pair.deviceId, nonce: challenge.body.nonce, signature: sign(null, Buffer.from(challenge.body.nonce as string, "utf8"), pair.privateKey).toString("base64url") }),
	});
	assert.equal(session.status, 201, `identity session failed: ${JSON.stringify(session.body)}`);
	return session.body.accessToken as string;
}

async function admit(port: number, identityToken: string, pair: DevicePair, code: string): Promise<{ accessToken: string }> {
	const admitted = await call(port, "/api/social/join/admit", {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({
			code,
			identityAccessToken: identityToken,
			deviceId: pair.deviceId,
			devicePublicKeyJwk: pair.publicKeyJwk,
			signature: sign(null, Buffer.from(`porchlight-join:${code}`, "utf8"), pair.privateKey).toString("base64url"),
		}),
	});
	assert.equal(admitted.status, 201, `admission failed: ${admitted.status} ${JSON.stringify(admitted.body)}`);
	return { accessToken: admitted.body.accessToken as string };
}

async function seedIdentity(hub: { db: ReturnType<typeof createMemoryStore> }, did: string, deviceId: string, publicKeyJwk: Json, name: string): Promise<void> {
	await (hub.db as { collection(name: string): { insertOne(row: Json): Promise<unknown> } }).collection("identities").insertOne({
		_id: `ident_${randomUUID()}`, did, actorType: "human", displayName: name, email: null, handle: null,
		profile: {}, homingStatus: "home", migratedToIssuer: null, createdAt: new Date().toISOString(),
	});
	await (hub.db as { collection(name: string): { insertOne(row: Json): Promise<unknown> } }).collection("device_registrations").insertOne({
		_id: `reg_${randomUUID()}`, did, deviceId, label: null, publicKeyJwk, createdBy: "agent", status: "active", revokedAt: null, createdAt: new Date().toISOString(),
	});
}

interface SocialWorld {
	port: Promise<number>;
	db: ReturnType<typeof createMemoryStore>;
	owner: { token: string; did: string; pair: DevicePair };
	june: { token: string; did: string; pair: DevicePair };
	agentModule: AgentModuleServices;
	close: () => void;
}

async function setupSocialWorld(t: { after(fn: () => unknown): unknown }): Promise<SocialWorld> {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;

	// The owner: identity account → session → network bootstrap → admit.
	const ownerPair = devicePair("dev_owner");
	const account = await call(port, "/api/identity/bootstrap/account", {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ firstName: "Susan", lastName: "Bell", device: { deviceId: ownerPair.deviceId, publicKeyJwk: ownerPair.publicKeyJwk } }),
	});
	assert.equal(account.status, 201);
	const ownerDid = (account.body.account as Json).did as string;
	const ownerIdentityToken = await identitySession(port, ownerDid, ownerPair);
	await call(port, "/api/social/bootstrap/network", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Family", ownerDid }) });
	const invite = await call(port, "/api/social/bootstrap/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
	const ownerCode = ((invite.body as Json).joinUrl as string).split("/join/")[1] as string;
	const ownerMember = await admit(port, ownerIdentityToken, ownerPair, ownerCode);

	// June: a second admitted member with her own visibility surface.
	const junePair = devicePair("dev_june");
	const juneDid = `did:porch:${randomBytes(20).toString("hex")}`;
	await seedIdentity(hub, juneDid, junePair.deviceId, junePair.publicKeyJwk, "June");
	const juneIdentityToken = await identitySession(port, juneDid, junePair);
	const juneInvite = await call(port, "/api/social/console/invites", { method: "POST", headers: bearerAuth(ownerMember.accessToken), body: JSON.stringify({}) });
	const juneCode = (((juneInvite.body as Json).invite ?? (juneInvite.body as Json)) as Json).token as string;
	const juneMember = await admit(port, juneIdentityToken, junePair, juneCode);

	// The tool-driving agent assembly: the SAME store and the SAME public
	// assemble options (the social module's agentConnectorSurface exactly
	// what the boot wires into the agent assembly).
	const socialModule = assembleSocialModule(hub.db as unknown as { collection(name: string): unknown }, {});
	const agentModule = assembleAgentModule(hub.db as unknown as { collection(name: string): unknown }, {
		socialSurface: socialModule.agentConnectorSurface as never,
		adminFacts: { isAdmin: async (did: string) => did === ownerDid },
	});
	await agentModule.memberAgentService.create({ actorDid: ownerDid, name: "Rosie" });

	return {
		port: hub.port,
		db: hub.db,
		owner: { token: ownerMember.accessToken, did: ownerDid, pair: ownerPair },
		june: { token: juneMember.accessToken, did: juneDid, pair: junePair },
		agentModule,
		close: hub.close,
	};
}

async function socialRows(world: SocialWorld): Promise<Array<Json>> {
	const rows = (await (world.db as unknown as { collection(name: string): { find(q?: object): Promise<unknown[]> } }).collection("audit_events").find({})) as Array<Json>;
	return rows.filter((row) => typeof row?.action === "string" && String(row.action).startsWith("agent_"));
}

test("PORCH-193 ac-1: the connectors declare through the real assembly and the reads answer exactly what the member can see, with audit attribution", async (t) => {
	const world = await setupSocialWorld(t);
	const port = await world.port;

	// Content: two timeline-visible posts, a private group June holds that
	// Susan (the agent's member in the driving turn below) cannot see...
	const payload1 = { type: "text", text: "Pics from the lake trip." };
	await call(port, "/api/social/posts", { method: "POST", headers: bearerAuth(world.owner.token), body: JSON.stringify({ payload: payload1, signature: signPayload(world.owner.pair, payload1) }) });
	const junePayload = { type: "text", text: "Quiet weekend in town." };
	await call(port, "/api/social/posts", { method: "POST", headers: bearerAuth(world.june.token), body: JSON.stringify({ payload: junePayload, signature: signPayload(world.june.pair, junePayload) }) });
	const group = await call(port, "/api/social/groups", { method: "POST", headers: bearerAuth(world.june.token), body: JSON.stringify({ name: "Book Club" }) });
	assert.equal(group.status, 201, `${JSON.stringify(group.body)}`);
	const groupId = ((group.body as Json).group ?? group.body) as Json;
	const groupTimeline = await call(port, `/api/social/timeline/groups/${groupId._id as string}`, { headers: bearerAuth(world.june.token) });
	assert.equal(groupTimeline.status, 200);
	const secretPayload = { type: "text", text: "Book club reads chapter five.", groupId: groupId._id as string };
	await call(port, "/api/social/posts", { method: "POST", headers: bearerAuth(world.june.token), body: JSON.stringify({ payload: secretPayload, signature: signPayload(world.june.pair, secretPayload) }) });

	const registry = world.agentModule.toolRegistry as ToolRegistry;
	const declared = (await registry.list({ memberId: world.owner.did })).map((tool) => tool.name);
	assert.deepEqual(declared.filter((name) => name.startsWith("social_")).sort(),
		["social_draft_post", "social_read_feed", "social_read_group", "social_read_groups"]);
	// The registry's no-publish pin at the wire: no write-verb tool exists.
	assert.ok(declared.every((name) => !/social_(post|publish|comment|react|write)|post_write|comment_write|reaction_write/.test(name)));

	// The direct reads: exactly what Susan can see — her timeline (both
	// plain posts), the private group she does not hold refused as unknown.
	const timeline = (await registry.execute("social_read_feed", {}, { memberId: world.owner.did, scopes: [] } as never)) as Json;
	const texts = (timeline.posts as Array<Json>).map((row) => row.text);
	assert.deepEqual(texts.sort(), ["Pics from the lake trip.", "Quiet weekend in town."], "the timeline read rides the member's own delivery predicates");
	await assert.rejects(
		() => registry.execute("social_read_group", { groupId: groupId._id }, { memberId: world.owner.did, scopes: [] } as never),
		(error: Error) => {
			assert.match(String(error.message), /doesn't exist in this network/);
			return true;
		},
		"a group the member cannot see answers unknown, never a peek",
	);
	const refusedRows = await socialRows(world);
	assert.ok(!refusedRows.some((row) => String(row.action).startsWith("agent_group_read") && row.detail && (row.detail as Json).agentTool === "social_read_group" && (row.detail as Json).outcome === "refused"), "refused reads land no social read row — the refusal rides the agent family");
	const groups = (await registry.execute("social_read_groups", {}, { memberId: world.owner.did, scopes: [] } as never)) as Json;
	assert.deepEqual((groups.groups as Array<Json>).map((row) => row.name), [], "the member's groups list is her own visibility");

	// The audit attribution of record: one social audit row per network
	// read, the acting member's did riding it, agentTool beside source.
	const rows = (await socialRows(world)).filter((row) => String(row.action) === "agent_feed_read");
	assert.ok(rows.length >= 1);
	for (const row of rows) {
		assert.equal(row.did, world.owner.did);
		assert.equal((row.detail as Json).source, "agent");
		assert.equal((row.detail as Json).agentTool, "social_read_feed");
	}
});

test("PORCH-193 ac-1 + ac-2: the driving turns — the feed read feeds the composed answer and the draft handoff opens the compose surface from the entry's own payload", async (t) => {
	const world = await setupSocialWorld(t);
	const port = await world.port;
	const payload = { type: "text", text: "Pics from the lake trip." };
	await call(port, "/api/social/posts", { method: "POST", headers: bearerAuth(world.owner.token), body: JSON.stringify({ payload, signature: signPayload(world.owner.pair, payload) }) });

	const emits: Array<{ event: Json }> = [];
	const provider = {
		name: "social-plan",
		providerClass: "local-server" as const,
		complete: async (request: Json) => {
			const sawToolRows = ((request.messages ?? []) as Array<Json>).filter((m) => m.role === "tool");
			if (sawToolRows.length === 0) {
				return { text: "", toolCalls: [{ name: "social_read_feed", args: {} }] };
			}
			const settledRow = (JSON.parse(String(sawToolRows.at(-1)?.content)) as Json) ?? {};
			const read = (settledRow.result as Json | undefined) ?? settledRow;
			if (Array.isArray(read.posts)) {
				const firstText = String((read.posts as Array<Json>)[0]?.text ?? "");
				if (!firstText.includes("lake")) {
					return { text: "I could not see the feed contents." };
				}
				return { text: "", toolCalls: [{ name: "social_read_groups", args: {} }] };
			}
			if (Array.isArray(read.groups)) {
				return { text: "Here's what I saw in the feed." };
			}
			return { text: "I could not read the groups." };
		},
	};
	const conversation = new ConversationService({
		inference: provider as never,
		backend: new MapBackend(),
		agents: world.agentModule.memberAgentService,
		resolution: world.agentModule.resolutionService,
		provenance: world.agentModule.provenanceService,
		tools: world.agentModule.toolRegistry as ToolRegistry,
		authority: (memberId: string) => world.agentModule.authorityResolver!(memberId),
		emit: (_did: string, event: object) => emits.push({ event: event as Json }),
	});
	const settled = await conversation.send({ did: world.owner.did, text: "What's new in our family feed this week?" });
	assert.deepEqual(settled.toolsUsed, ["social_read_feed", "social_read_groups"], "executed-call evidence: the connector reads ran inside the real loop");
	const toolRows = (settled.toolEntries as Json[]).map((entry) => JSON.parse(String(entry.text)) as Json);
	assert.equal(((toolRows[0].result as Json)?.posts as Array<Json>)?.[0]?.text, "Pics from the lake trip.", "the feed read's answer rode the tool entry");
	const toolWires = emits.filter((e) => e.event.type === "conversation.tool");
	assert.ok(toolWires.length >= 2, "the executed calls rode the live conversation.tool envelopes");
	const feedRows = (await socialRows(world)).filter((row) => String(row.action) === "agent_feed_read");
	assert.ok(feedRows.length >= 1, "the audited read of the driving turn landed with agent attribution");

	// The draft handoff: the agent composes in conversation, the tool
	// hands the member the share card — the entry's own args payload of
	// record carries the drafted text (the compose surface's pre-populate
	// source). Nothing posts; nothing stores.
	const handoffProvider = {
		name: "draft-plan",
		providerClass: "local-server" as const,
		complete: async (request: Json) => {
			const sawToolRows = ((request.messages ?? []) as Array<Json>).filter((m) => m.role === "tool");
			if (sawToolRows.length === 0) {
				return { text: "", toolCalls: [{ name: "social_draft_post", args: { text: "See you Sunday at noon for the porch brunch!" } }] };
			}
			return { text: "Here's your draft — review it and post it yourself." };
		},
	};
	const draftConversation = new ConversationService({
		inference: handoffProvider as never,
		backend: new MapBackend(),
		agents: world.agentModule.memberAgentService,
		resolution: world.agentModule.resolutionService,
		provenance: world.agentModule.provenanceService,
		tools: world.agentModule.toolRegistry as ToolRegistry,
		authority: (memberId: string) => world.agentModule.authorityResolver!(memberId),
		emit: (_did: string, event: object) => emits.push({ event: event as Json }),
	});
	const draftSettled = await draftConversation.send({ did: world.owner.did, text: "Draft a post for Sunday." });
	assert.deepEqual(draftSettled.toolsUsed, ["social_draft_post"]);
	const handoffWire = emits.filter((e) => e.event.type === "conversation.tool" && (e.event as Json).entry && ((e.event as Json).entry as Json).tool === "social_draft_post");
	assert.equal(handoffWire.length, 1, "the handoff rode the live envelope exactly once");
	const handoffEntry = ((handoffWire[0] as Json).event as Json).entry as Json;
	const handoffArgs = handoffEntry.args as Json;
	assert.equal(handoffArgs.text, "See you Sunday at noon for the porch brunch!", "the compose pre-populate payload of record rides the entry");
	assert.equal(handoffArgs.groupId, undefined);
	const handoffRow = (JSON.parse(String((draftSettled.toolEntries as Json[])[0].text)) as Json).result as Json;
	assert.equal(handoffRow.handed, true);
	assert.equal(handoffRow.posted, false, "the tool never posts — the member's finger does");
});

test("PORCH-193 ac-2: the handoff target carries the compose surface's own rules and the member's timeline post is not the agent's", async (t) => {
	const world = await setupSocialWorld(t);
	const port = await world.port;
	const group = await call(port, "/api/social/groups", { method: "POST", headers: bearerAuth(world.june.token), body: JSON.stringify({ name: "Book Club" }) });
	const groupId = ((group.body as Json).group ?? group.body) as Json;

	// Susan composes into a group she holds no membership in: the compose
	// surface's own non-member refusal (the network owner may open the
	// group's surface — the superuser read — but posting belongs to the
	// group's members; the same rules the composer itself applies).
	await assert.rejects(
		() => (world.agentModule.toolRegistry as ToolRegistry).execute("social_draft_post", { text: "hi", groupId: groupId._id }, { memberId: world.owner.did, scopes: [] } as never),
		(error: Error) => {
			assert.match(String(error.message), /Only members of the group can post into it/);
			return true;
		},
	);
	// A group id that exists nowhere: the unknown shape, never a peek.
	await assert.rejects(
		() => (world.agentModule.toolRegistry as ToolRegistry).execute("social_draft_post", { text: "hi", groupId: "g_missing_entirely" }, { memberId: world.owner.did, scopes: [] } as never),
		(error: Error) => {
			assert.match(String(error.message), /doesn't exist in this network/);
			return true;
		},
	);
	// A general-timeline handoff succeeds and posts nothing anywhere.
	const handed = (await (world.agentModule.toolRegistry as ToolRegistry).execute("social_draft_post", { text: "Fresh tomatoes on the stand." }, { memberId: world.owner.did, scopes: [] } as never)) as Json;
	assert.equal(handed.handed, true);
	const posts = (await (world.db as unknown as { collection(name: string): { find(q?: object): Promise<Array<Json>> } }).collection("posts").find({})) as Array<Json>;
	assert.equal(posts.length, 0, "the draft handoff created no post — no publish path exists at any seam");
	assert.deepEqual((await socialRows(world)).map((row) => row.action), [], "the handoff landed no social read rows and no draft rows — no draft store");
});

test("PORCH-193 ac-3: the `social` owner gate composes live and the family stays hub-side only", async (t) => {
	const world = await setupSocialWorld(t);
	const registry = world.agentModule.toolRegistry as ToolRegistry;
	assert.equal((await world.agentModule.toolGateService!.set({ actorDid: world.owner.did, toolKey: "social", enabled: false })).enabled, false);
	const declared = (await registry.list({ memberId: world.owner.did })).map((tool) => tool.name);
	assert.deepEqual(declared.filter((name) => name.startsWith("social_")), [], "the disabled family never enters the declared set");
	await assert.rejects(
		() => registry.execute("social_read_feed", {}, { memberId: world.owner.did, scopes: [] } as never),
		(error: Error & { code?: string }) => {
			assert.equal(error.code, "E_TOOL_REFUSED");
			assert.match(String(error.message), /switched off by the household's owner/);
			return true;
		},
	);
	assert.equal((await world.agentModule.toolGateService!.set({ actorDid: world.owner.did, toolKey: "social", enabled: true })).enabled, true);
	const again = (await registry.list({ memberId: world.owner.did })).map((tool) => tool.name);
	assert.deepEqual(again.filter((name) => name.startsWith("social_")).sort(),
		["social_draft_post", "social_read_feed", "social_read_group", "social_read_groups"]);
});
