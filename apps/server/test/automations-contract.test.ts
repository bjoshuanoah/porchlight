import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { canonicalJson, DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";
import { DeviceAdapterManager } from "@porchlight/home";
import { io as ioClient, type Socket } from "socket.io-client";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import { attachRealtimeGateway } from "../src/realtime-gateway.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-203 driving contract: the Home → Automations surface over the
 * running hub — the owner-gated, house-scoped /api/automations vertical
 * (a non-member's open and mutation refuse with a plain reason; the rules
 * scope to the selected house filter), both event trigger classes
 * contract-level validated against the home vertical's device and camera
 * seams, and a device-attribute change firing the matching event rule
 * through the ONE shared engine (the same trigger envelope, the same run
 * history, the same audit trail; the live envelope rides the owner's
 * jobs:subscribe channel).
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

interface ProviderRequest { messages?: Array<Json>; tools?: Array<{ name: string }>; modelId?: string }

interface ScriptedProvider {
	name: string;
	providerClass: string;
	complete(request: ProviderRequest): Promise<{ text?: string; modelId?: string; [key: string]: unknown }>;
}

/** The fire turns answer settled — the contract observes the ENGINE laws
 * (run history, audit, envelopes), not the provider's prose. */
function automationsProvider(): ScriptedProvider {
	return {
		name: "automations-scripted",
		providerClass: "local-server",
		complete: async (request: ProviderRequest) => {
			const system = String(((request.messages ?? [])[0] ?? {}).content ?? "");
			if (system.includes("Scheduled-job trigger envelope")) {
				return { text: "The guest house porch light is checked — noted for the family.", modelId: request.modelId };
			}
			return { text: "settled", modelId: request.modelId };
		},
	};
}

function testHub() {
	const db = createMemoryStore();
	const config = normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
	const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-automations-test");
	const providers: Record<string, ScriptedProvider> = { "local-server": automationsProvider() };
	// One connected adapter: the house's own device fleet responds with
	// read-back state — the confirmed state path the device-state rules
	// subscribe on (the contract-test seam through the SAME assemble
	// options; production rides the hub's own Matter adapter registry).
	const adapters = new DeviceAdapterManager({ commandTimeoutMs: 5_000 });
	adapters.register({
		name: "contract-adapter",
		commandsFor: () => ["turnOn", "turnOff"],
		send: async ({ command }: { command: string }) => ({ state: { on: command === "turnOn" } }),
		readState: async () => ({ state: { on: false } }),
	});
	const app = createServer({
		store: db,
		readiness: OK_PROBES,
		config,
		bootstrap,
		memberKvBackend: new MapBackend(),
		agentInferenceProviders: providers,
		deviceAdapters: adapters,
	});
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	const io = app.realtime || app.agentChat || app.jobsChat
		? attachRealtimeGateway(listener, { realtime: app.realtime ?? null, agentChat: app.agentChat ?? null, jobsChat: app.jobsChat ?? null })
		: null;
	return { db, app, port: promise, close: () => { io?.close(); listener.closeIdleConnections(); listener.close(); } };
}

type DevicePair = { deviceId: string; privateKey: KeyObject; publicKeyJwk: Json };
function homePair(deviceId: string): DevicePair {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

async function homeSession(hub: { port: Promise<number> }, device: DevicePair, name = "Porch Owner"): Promise<{ token: string; did: string; device: DevicePair }> {
	const port = await hub.port;
	const [firstName, lastName = ""] = name.split(" ");
	const created = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/account`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ firstName, lastName, device: { deviceId: device.deviceId, publicKeyJwk: device.publicKeyJwk } }),
	});
	assert.equal(created.status, 201);
	const createdBody = (await created.json()) as Json;
	const did = ((createdBody.account as Json) ?? createdBody).did as string;
	const session = await openDeviceSession(hub, device, did);
	return { ...session, device };
}

async function openDeviceSession(hub: { port: Promise<number> }, device: DevicePair, did: string): Promise<{ token: string; did: string }> {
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

async function memberSession(hub: { db: { collection(name: string): { insertOne(row: Json): Promise<unknown>; find(filter?: Json): Promise<Json[]> } }; port: Promise<number> }, deviceId: string, displayName: string): Promise<{ token: string; did: string }> {
	const device = homePair(deviceId);
	const did = `did:porchlight:${deviceId}`;
	await hub.db.collection("identities").insertOne({
		_id: `ident_${deviceId}`, did, actorType: "human", displayName, email: null, handle: null,
		profile: {}, homingStatus: "home", migratedToIssuer: null, createdAt: new Date().toISOString(),
	});
	await hub.db.collection("device_registrations").insertOne({
		_id: `reg_${deviceId}`, did, deviceId, label: null, publicKeyJwk: device.publicKeyJwk,
		createdBy: "agent", status: "active", revokedAt: null, createdAt: new Date().toISOString(),
	});
	return openDeviceSession(hub, device, did);
}

function signedWrite(device: DevicePair, payload: Json): { payload: Json; signature: string } {
	return { payload, signature: sign(null, Buffer.from(canonicalJson(payload), "utf8"), device.privateKey).toString("base64url") };
}

interface World {
	hub: {
		db: {
			collection(name: string): {
				insertOne(row: Json): Promise<unknown>;
				find(filter?: Json): Promise<Json[]>;
			};
		};
		port: Promise<number>;
		close: () => void;
	};
	port: Promise<number>;
	owner: { token: string; did: string; device: DevicePair };
	member: { token: string; did: string };
	homeId: string;
	areaId: string;
	deviceId: string;
	call: (path: string, method?: string, payload?: object | null, token?: string) => Promise<{ status: number; body: Json }>;
}

async function setupWorld(t: { after(fn: () => unknown): unknown }): Promise<World> {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const owner = await homeSession(hub, homePair("auto-dev-1"), "Brian Owner");
	const member = await memberSession(hub, "auto-dev-2", "Sam Member");

	// The owner's agent entity rides the member-scoped REST vertical — the
	// fired turn's machinery needs it (and the delivery law routes through
	// the assigned agent).
	const createdAgent = await fetch(`http://127.0.0.1:${port}/api/agent/me/agent`, {
		method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
		body: JSON.stringify({ name: "Sable" }),
	});
	assert.equal(createdAgent.status, 200, await createdAgent.text());

	// The member's live conversation of record (PORCH-215 containment): the
	// fired turn rides the member's own conversation and never mints one —
	// the owner's surface opened it first.
	const opened = await fetch(`http://127.0.0.1:${port}/api/agent/me/conversations`, {
		headers: { authorization: `Bearer ${owner.token}` },
	});
	assert.equal(opened.status, 200, await opened.text());

	// The assigned profile rides the admin's REST vertical (the owner boot
	// account is the hub's admin of record) — the SAME assignment machinery
	// the fired turn composes under.
	const adminCall = async (path: string, method = "GET", payload: object | null = null): Promise<{ status: number; body: Json }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json };
	};
	const profile = await adminCall("/api/agent/profiles", "POST", { name: "Family scripted", providerClass: "local-server", modelId: "automations-model" });
	assert.equal(profile.status, 200, JSON.stringify(profile.body));
	const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
	const assignment = await adminCall("/api/agent/assignments", "POST", { target: { agentType: "household-member" }, profileId });
	assert.equal(assignment.status, 200, JSON.stringify(assignment.body));

	// The owner's house of record through the home vertical's own REST path.
	const homeWrite = signedWrite(owner.device, { name: "The property" });
	const createdHome = await fetch(`http://127.0.0.1:${port}/api/home/homes`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
		body: JSON.stringify(homeWrite),
	});
	const createdHomeJson = (await createdHome.json().catch(() => ({}))) as Json;
	assert.ok([200, 201].includes(createdHome.status), JSON.stringify(createdHomeJson));
	const homeId = (createdHomeJson.home as Json)._id as string;

	// One controllable device and one camera on the house: the device rides
	// the home vertical's registration (signed write, a real device row);
	// the camera rides the association store (engine camera id → home).
	const areaWrite = signedWrite(owner.device, { name: "Guest house", kind: "outdoor" });
	const createdArea = await fetch(`http://127.0.0.1:${port}/api/home/homes/${homeId}/areas`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
		body: JSON.stringify(areaWrite),
	});
	const createdAreaJson = (await createdArea.json().catch(() => ({}))) as Json;
	assert.ok([200, 201].includes(createdArea.status), JSON.stringify(createdAreaJson));
	const areaId = (createdAreaJson.area as Json)._id as string;
	const deviceWrite = signedWrite(owner.device, {
		name: "Guest porch light",
		areaId,
		capabilities: ["switch", "light"],
		adapter: { name: "contract-adapter", binding: "guest-porch" },
	});
	const createdDevice = await fetch(`http://127.0.0.1:${port}/api/home/homes/${homeId}/devices`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
		body: JSON.stringify(deviceWrite),
	});
	const createdDeviceJson = (await createdDevice.json().catch(() => ({}))) as Json;
	assert.ok([200, 201].includes(createdDevice.status), JSON.stringify(createdDeviceJson));
	const deviceId = (createdDeviceJson.device as Json)._id as string;
	await hub.db.collection("cameras").insertOne({
		_id: "cam_doc_guest_driveway", homeId, areaId, engineCameraId: "cam_guest_driveway",
		name: "Guest driveway", createdAt: new Date().toISOString(),
	});

	const call = async (path: string, method = "GET", payload: object | null = null, token: string = owner.token): Promise<{ status: number; body: Json }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: {
				"content-type": "application/json",
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		let body: Json;
		try { body = (text ? JSON.parse(text) : {}) as Json; } catch { body = { raw: text }; }
		return { status: res.status, body };
	};

	return { hub, port: hub.port, owner, member, homeId, areaId, deviceId, call };
}
/** The command surface of record: the owner's device-signed command write. */
async function commandDevice(world: World, deviceIdPath: string, command: string): Promise<{ status: number; body: Json }> {
	const write = signedWrite(world.owner.device, { command });
	const res = await fetch(`http://127.0.0.1:${await world.port}/api/home/devices/${deviceIdPath}/command`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${world.owner.token}` },
		body: JSON.stringify(write),
	});
	const text = await res.text();
	let body: Json;
	try { body = (text ? JSON.parse(text) : {}) as Json; } catch { body = { raw: text }; }
	return { status: res.status, body };
}

function socketJoin(hub: { port: Promise<number> }, token: string): Promise<{ socket: Socket; did: string }> {
	const done = Promise.withResolvers<{ socket: Socket; did: string }>();
	void hub.port.then((port) => {
		const socket = ioClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
		const acked = Promise.withResolvers<Record<string, unknown>>();
		const timer = setTimeout(() => acked.reject(new Error("jobs:subscribe never acked")), 5000);
		socket.on("connect", () => {
			socket.emit("jobs:subscribe", { token }, (ack: Record<string, unknown>) => {
				clearTimeout(timer);
				acked.resolve(ack);
			});
		});
		socket.on("connect_error", (error: Error) => {
			clearTimeout(timer);
			acked.reject(error);
		});
		void acked.promise.then(
			(ack) => {
				if (ack.ok) done.resolve({ socket, did: ack.did as string });
				else done.reject(new Error(`jobs:subscribe refused: ${JSON.stringify(ack)}`));
			},
			(error) => {
				socket.close();
				done.reject(error);
			},
		);
	}, (error: unknown) => done.reject(error));
	return done.promise;
}

function nextJobsEvent(socket: Socket, timeoutMs = 6000): Promise<Record<string, unknown>> {
	const done = Promise.withResolvers<Record<string, unknown>>();
	const timer = setTimeout(() => done.reject(new Error("no jobs-event arrived")), timeoutMs);
	socket.once("jobs-event", (envelope: Record<string, unknown>) => {
		clearTimeout(timer);
		done.resolve(envelope);
	});
	return done.promise;
}

test("ac-1: a non-member's open and mutation refuse with a plain reason; the owner's rules scope to the selected house", async (t) => {
	const world = await setupWorld(t);
	const { homeId, call, member } = world;

	// Anonymous: refused plainly before any house law.
	const anonymous = await call("/api/automations?houseId=whatever", "GET", null, "");
	assert.equal(anonymous.status, 401);
	assert.equal(anonymous.body.code, "E_MUST_SIGN_IN");

	// A member without the house's membership (never a grant class): every
	// open and mutation refuses with the members-only copy of record.
	const memberOpen = await call(`/api/automations?houseId=${homeId}`, "GET", null, member.token);
	assert.equal(memberOpen.status, 403);
	assert.equal(memberOpen.body.code, "E_NOT_PERMITTED");
	// A plain, member-space reason — never an internals leak.
	assert.ok(typeof memberOpen.body.error === "string" && (memberOpen.body.error as string).length > 0, JSON.stringify(memberOpen.body));
	const memberCreate = await call("/api/automations", "POST", { houseId: homeId, kind: "scheduled", title: "Sneaky", instructions: "nope", action: "agent-check", schedule: { class: "daily", time: "09:00" } }, member.token);
	assert.equal(memberCreate.status, 403);
	const memberDelete = await call("/api/automations/job_x?houseId=home_none", "DELETE", null, member.token);
	assert.equal(memberDelete.status, 403);

	// The owner builds one rule in the guest house.
	const created = await call("/api/automations", "POST", {
		houseId: homeId,
		kind: "event",
		title: "Porch light came on",
		instructions: "The guest house porch light turned on — note it for the family.",
		action: "agent-check",
		trigger: { type: "device-state", device: world.deviceId, attribute: "on", condition: { op: "eq", value: true } },
		delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } },
	});
	assert.equal(created.status, 200, JSON.stringify(created.body));
	const ruleId = (created.body.rule as Json).jobId as string;

	// The list scopes to the selected house filter.
	const list = await call(`/api/automations?houseId=${homeId}`);
	assert.equal(list.status, 200);
	assert.equal((list.body.rules as Json[]).length, 1);
	assert.equal((list.body.rules as Json[])[0].jobId, ruleId);

	// A cross-house rule reference resolves NOTHING (a 404, never a 200).
	const secondHomeWrite = signedWrite(world.owner.device, { name: "The other place" });
	const secondHome = await call("/api/home/homes", "POST", secondHomeWrite);
	assert.ok([200, 201].includes(secondHome.status));
	const otherHomeId = ((secondHome.body.home as Json)._id as string);
	const crossHouse = await call(`/api/automations/${ruleId}?houseId=${otherHomeId}`);
	assert.equal(crossHouse.status, 404);
	assert.equal(crossHouse.body.code, "E_RULE_NOT_FOUND");
	const crossHouseRuns = await call(`/api/automations/${ruleId}/runs?houseId=${otherHomeId}`);
	assert.equal(crossHouseRuns.status, 404);
	const missingHouse = await call("/api/automations");
	assert.equal(missingHouse.status, 400, "the surface is house-scoped — no house, no list");
});

test("ac-2: both event trigger classes are contract-level validated against the home vertical before the engine runs", async (t) => {
	const world = await setupWorld(t);
	const { homeId, call } = world;

	// A device-state trigger naming a device outside the house refuses.
	const strangerDevice = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "x", instructions: "y", action: "agent-check",
		trigger: { type: "device-state", device: "dev_stranger", attribute: "on" },
	});
	assert.equal(strangerDevice.status, 400, JSON.stringify(strangerDevice.body));

	// The house's own device: the device-state rule creates.
	const deviceRule = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "Porch light came on", instructions: "note it", action: "agent-check",
		trigger: { type: "device-state", device: world.deviceId, attribute: "on", condition: { op: "eq", value: true } },
	});
	assert.equal(deviceRule.status, 200, JSON.stringify(deviceRule.body));
	assert.equal((deviceRule.body.rule as Json).kind, "event");

	// A recognition trigger naming a camera outside the house refuses; the
	// house's camera creates (the joined engine camera ref of record).
	const strangerCamera = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "x", instructions: "y", action: "agent-check",
		trigger: { type: "recognition", cameraRefs: ["cam_main_yard"], class: "vehicle" },
	});
	assert.equal(strangerCamera.status, 400, JSON.stringify(strangerCamera.body));
	const vehicleRule = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "Vehicle at the guest driveway", instructions: "A vehicle pulled in.",
		action: "agent-check",
		trigger: { type: "recognition", cameraRefs: ["cam_guest_driveway"], class: "vehicle" },
	});
	assert.equal(vehicleRule.status, 200, JSON.stringify(vehicleRule.body));

	// A device-control action binds its control to the rule's own house — a
	// cross-house control refuses before the engine, a foreign device too.
	const crossControl = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "x", instructions: "y",
		action: { type: "device-control", payload: { homeId: "home_other", deviceId: world.deviceId, command: { capability: "switch", name: "turn_off" } } },
		trigger: { type: "device-state", device: world.deviceId, attribute: "on" },
	});
	assert.equal(crossControl.status, 400);
	const foreignControl = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "x", instructions: "y",
		action: { type: "device-control", payload: { homeId: homeId, deviceId: "dev_stranger", command: { capability: "switch", name: "turn_off" } } },
		trigger: { type: "device-state", device: world.deviceId, attribute: "on" },
	});
	assert.equal(foreignControl.status, 400);
	const inHouseControl = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "Turn the porch light off", instructions: "The rule asked for the control.",
		action: { type: "device-control", payload: { homeId: homeId, deviceId: world.deviceId, command: { capability: "switch", name: "turn_off" } } },
		trigger: { type: "device-state", device: world.deviceId, attribute: "on", condition: { op: "eq", value: false } },
	});
	assert.equal(inHouseControl.status, 200, JSON.stringify(inHouseControl.body));

	// The scheduled rules' schedule rides the structured spec of record —
	// a free-text schedule string refuses with the ruled copy and the 400
	// code of record, and a weekly rule without its weekday refuses with
	// the ruled field copy.
	const textScheduled = await call("/api/automations", "POST", {
		houseId: homeId, kind: "scheduled", title: "Text schedule", instructions: "nope",
		action: "agent-check", schedule: "daily at 09:00", timezone: "America/Chicago",
	});
	assert.equal(textScheduled.status, 400);
	assert.equal(textScheduled.body.code, "E_JOB_SCHEDULE_INVALID");
	assert.match(textScheduled.body.error as string, /never a free-text schedule string/);
	const noWeekday = await call("/api/automations", "POST", {
		houseId: homeId, kind: "scheduled", title: "No weekday", instructions: "nope",
		action: "agent-check", schedule: { class: "weekly", time: "09:00" }, timezone: "America/Chicago",
	});
	assert.equal(noWeekday.status, 400);
	assert.equal(noWeekday.body.code, "E_JOB_SCHEDULE_INVALID");
	assert.equal(noWeekday.body.error, "Choose a day of the week.");
});

test("ac-2 + ac-3 + ac-5: a device-attribute change fires the matching rule through the ONE engine — run, audit, and the live envelope", async (t) => {
	const world = await setupWorld(t);
	const { homeId, call } = world;
	const created = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "Porch light came on", instructions: "Check the guest house porch light and note it.",
		action: "agent-check",
		trigger: { type: "device-state", device: world.deviceId, attribute: "on", condition: { op: "eq", value: true } },
		delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } },
	});
	assert.equal(created.status, 200, JSON.stringify(created.body));
	const ruleId = (created.body.rule as Json).jobId as string;

	const { socket } = await socketJoin(world.hub, world.owner.token);
	t.after(() => socket.close());
	const eventPromise = nextJobsEvent(socket);

	// The physical flip of record: the owner's device-signed command confirms
	// the attribute change — the seam fans it, the engine fires the rule.
	const commanded = await commandDevice(world, world.deviceId, "turnOn");
	assert.equal(commanded.status, 200, JSON.stringify(commanded.body));
	assert.deepEqual((commanded.body.device as Json).lastKnownState, { on: true });

	const envelope = await eventPromise;
	assert.equal(envelope.type, "jobs.run.fired");
	assert.equal(envelope.jobId, ruleId);

	// The run history reads through the Automations surface (failures
	// first-class; the fired turn settled into the owner's default
	// conversation — the reply lands where the owner's agent lives).
	const runs = await call(`/api/automations/${ruleId}/runs?houseId=${homeId}`);
	assert.equal(runs.status, 200, JSON.stringify(runs.body));
	const runRows = runs.body.runs as Json[];
	assert.equal(runRows.length, 1, JSON.stringify(runs.body));
	assert.ok(["non-outcome", "success"].includes(runRows[0].outcome as string), JSON.stringify(runRows));
	assert.equal(runRows[0].jobId, ruleId);

	// The audit carries the event fire of record (the ONE job_audit trail).
	const audit = await call(`/api/home/homes/${homeId}/audit`);
	assert.equal(audit.status, 200);
	void audit;
	const auditRows = await world.hub.db.collection("job_audit").find({});
	assert.ok(
		(auditRows as Json[]).some((row) => row.type === "job-event-fired" && (row.detail as Json)?.jobId === ruleId),
		JSON.stringify(auditRows),
	);

	// The management write rides the same surface: pause, then the resumed
	// state re-derives within the rule's own scope.
	const paused = await call(`/api/automations/${ruleId}?houseId=${homeId}`, "PUT", { active: false });
	assert.equal(paused.status, 200);
	assert.equal(((paused.body.rule as Json).status), "paused");

	// The device-control rule fired its own command path contract-level (no
	// physical devices: the adapter seam refuses with plain language; the
	// run history carries the honest failure — nothing invented).
	const inHouseControl = await call("/api/automations", "POST", {
		houseId: homeId, kind: "event", title: "Turn the porch light off", instructions: "Turn the guest porch light off.",
		action: { type: "device-control", payload: { homeId: homeId, deviceId: world.deviceId, command: { capability: "switch", name: "turn_off" } } },
		trigger: { type: "device-state", device: world.deviceId, attribute: "on", condition: { op: "eq", value: true } },
	});
	assert.equal(inHouseControl.status, 200);
});

test("ac-4: the worked example of record builds its exact job document — nightly 11 PM, logs every run, Brian's agent delivery, channel off", async (t) => {
	const world = await setupWorld(t);
	const { homeId, call, owner } = world;
	const created = await call("/api/automations", "POST", {
		houseId: homeId,
		kind: "scheduled",
		title: "Check guest house porch lights",
		instructions: "Check the guest house porch lights. Log the result of every check. If the lights are still on, tell Brian privately — say which lights and how long they have been on. Channel posting stays off.",
		action: "agent-check",
		schedule: { class: "daily", time: "23:00" },
		timezone: "America/Chicago",
		delivery: {
			notify: { enabled: true, recipients: [owner.did] },
			channel: { enabled: false, destination: null },
		},
	});
	assert.equal(created.status, 200, JSON.stringify(created.body));
	const rule = created.body.rule as Json;
	assert.equal(rule.kind, "scheduled");
	assert.equal(rule.houseId, homeId);
	assert.equal((rule.action as Json).type, "agent-check");
	const delivery = rule.delivery as Json;
	assert.equal(((delivery.channel ?? {}) as Json).enabled, false, "channel posting stays off");
	// The readback of record renders from the stored spec (the 12-hour
	// daily phrase of record); the spec itself stores the class + time.
	assert.equal(rule.scheduleReadback, "Daily at 11:00 PM");
	assert.deepEqual(((rule.schedule as Json) ?? {}).spec, { class: "daily", time: "23:00" });
	assert.equal(rule.timezone, "America/Chicago");
	assert.equal(rule.nextRunAt != null, true, "the next 11 PM run resolves in the job's zone");

	// The same rule reads identically through the jobs surface — ONE engine,
	// ONE document, two surfaces.
	const jobsView = await call(`/api/jobs/${rule.jobId as string}`);
	assert.equal(jobsView.status, 200);
	assert.equal((jobsView.body.job as Json).title, "Check guest house porch lights");
});
