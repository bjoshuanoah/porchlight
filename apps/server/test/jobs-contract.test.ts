import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";
import { io as ioClient, type Socket } from "socket.io-client";
import { instantToWallClock } from "@porchlight/jobs";
import type { JobEngineServiceLike, JobsEventEnvelope } from "@porchlight/jobs";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import { attachRealtimeGateway } from "../src/realtime-gateway.js";
import { createJobChannelRegistry } from "../src/jobs-channel.js";
import { JOBS_ENGINE_CUTOVER_V2 } from "../src/services/migrations/jobs-engine-cutover.migration.js";
import { fakeMigrationStore, type Row } from "./helpers/migration-store.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-201 driving contract: the hub's ONE jobs engine over the running
 * hub — the member-scoped /api/jobs vertical (the drawer + Automations'
 * shared REST surface), the ONE scheduler of record (the engine assembled
 * into the agent IS app.agentJobsScheduler; the old member_jobs collection
 * and scheduler shape are gone), and the fired job's trigger riding the
 * scheduled turn (the reply lands in the originating conversation with NO
 * member input, the run verdict read back through the REST run history).
 * The live jobs:subscribe socket family carries the engine's emit envelopes.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };
const THREE_HOURS_MS = 3 * 3_600_000;

/** An absolute ISO stamp the RETIRED legacy member_jobs scheduler stored
 * on its rows — the v2 cutover's INPUT fixture form (the retired ISO
 * grammar carried second precision), never a schedule the engine accepts. */
function futureIso(seconds: number): string {
	return new Date(Date.now() + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The one-time schedule of record ("YYYY-MM-DDTHH:mm") — a wall clock
 * minutes ahead in the given zone, the `at` the engine's once class reads
 * (never an absolute ISO, and the job's nextRunAt rides the engine's ISO
 * stamp as before). */
function futureAt(minutes: number, timezone: string | null = null): string {
	return instantToWallClock(Date.now() + minutes * 60_000, timezone) as string;
}

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

interface ProviderRequest { messages?: Array<Json>; tools?: Array<{ name: string }>; modelId?: string }

interface ScriptedProvider {
	name: string;
	providerClass: string;
	complete(request: ProviderRequest): Promise<{ text?: string; modelId?: string; [key: string]: unknown }>;
}

interface Ledger {
	declared: string[][];
	served: string[];
	triggered: Array<Record<string, unknown>>;
}

function testHub(ledger: Ledger) {
	const db = createMemoryStore();
	const config = mutableConfig();
	const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-jobs-test");
	const providers: Record<string, ScriptedProvider> = { "local-server": jobsProvider(ledger) };
	const app = createServer({
		store: db,
		readiness: OK_PROBES,
		config,
		bootstrap,
		memberKvBackend: new MapBackend(),
		agentInferenceProviders: providers,
	});
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	// The gateway attaches to the test hub's own HTTP server exactly as the
	// boot does — the same socket endpoint carries the conversation and the
	// jobs families.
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

async function homeSession(hub: { port: Promise<number> }, device: DevicePair, name = "Porch Owner"): Promise<{ token: string; did: string }> {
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
	return openDeviceSession(hub, device, did);
}

/** The device-bound session half of the identity flow: nonce challenge →
 * signature proof → token. */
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

/** A second member on the same hub: the identity + device rows ride the
 * store (the owner-console bootMember pattern), then the SAME
 * device-bound session. */
async function memberSession(hub: { db: { collection: (name: string) => { insertOne(row: object): Promise<unknown> } }; port: Promise<number> }, deviceId: string, displayName: string): Promise<{ token: string; did: string }> {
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

/** The jobs conversation provider of record: the scripted provider injected
 * through the SAME public assemble options the hub owns. The member's
 * driving turn schedules through the real job_schedule tool (the engine's
 * tool seam), and the fire turns are detected by their trigger envelope —
 * the system composition carrying {source:"jobs-engine",...} — captured in
 * the ledger for the provenance assertions. */
function jobsProvider(ledger: Ledger): ScriptedProvider {
	// The agent-check fire's live-tool leg composes in rounds: the tool call
	// (fresh work), then the completion verdict, then the settled recall.
	let recapRound = 0;
	return {
		name: "jobs-scripted",
		providerClass: "local-server",
		complete: async (request: ProviderRequest) => {
			ledger.declared.push((request.tools ?? []).map((tool) => tool.name));
			const messages = request.messages ?? [];
			const system = String((messages[0] ?? {}).content ?? "");
			const envelopeLine = system.split("\n").find((line: string) => line.includes("Scheduled-job trigger envelope"));
			const envelope = envelopeLine
				? (JSON.parse(envelopeLine.slice(envelopeLine.indexOf("{"))) as Record<string, unknown>)
				: null;
			if (envelope && recapRound === 1) {
				// The fire turn's tool call answered: the completion surface rides
				// the fired turn (job_complete names the run's verdict of record).
				recapRound = 2;
				return { text: "", modelId: request.modelId, toolCalls: [{ name: "job_complete", args: { jobId: envelope.jobId, outcome: "success", log: "Checked the calendar with the live tool." } }] };
			}
			if (envelope && recapRound === 2) {
				recapRound = 0;
				return { text: "Collection is Sunday night — I noted it.", modelId: request.modelId };
			}
			if (envelope) {
				ledger.triggered.push(envelope);
				// The action of record rides the instruction the engine composed
				// (the runtime's trigger envelope note carries the engine's own
				// fire-instruction copy, not the action object).
				if (/The reminder the member scheduled is going off now/.test(system)) {
					// The reminder delivers its message (no completion verdict —
					// the run's non-outcome is the honest record).
					ledger.served.push("reminder");
					return { text: "Bins go out Sunday night — don't forget.", modelId: request.modelId };
				}
				if (/Your scheduled job is running now/.test(system)) {
					// The recurring fire's own fresh work: live tool use, composed
					// at run time, the completion verdict riding the same turn.
					ledger.served.push("fire-tools");
					recapRound = 1;
					return { text: "", toolCalls: [{ name: "web_search", args: { query: "sunday bins schedule" } }], modelId: request.modelId };
				}
				ledger.served.push("plain-fire");
				return { text: "settled", modelId: request.modelId };
			}
			const last = String((messages[messages.length - 1] ?? {}).content ?? "");
			if (/schedule a reminder about bins/i.test(last)) {
				ledger.served.push("schedule");
				return {
					text: "Done — scheduled.",
					toolCalls: [{
						name: "job_schedule",
						args: { kind: "reminder", prompt: "Bins out Sunday night", schedule: { class: "once", at: futureAt(60, "America/New_York") }, timezone: "America/New_York" },
					}],
					modelId: request.modelId,
				};
			}
			if (/schedule a recurring recap/i.test(last)) {
				ledger.served.push("schedule-recap");
				return {
					text: "Done — the recap job is on.",
					toolCalls: [{
						name: "job_schedule",
						args: { kind: "recurring", prompt: "Friday photo recap of the bins calendar", schedule: { class: "interval", hours: 6 }, timezone: "America/New_York" },
					}],
					modelId: request.modelId,
				};
			}
			ledger.served.push("plain");
			return { text: "settled", modelId: request.modelId };
		},
	};
}

async function setupWorld(t: { after(fn: () => unknown): unknown }, ledger: Ledger = { declared: [], served: [], triggered: [] }) {
	const hub = testHub(ledger);
	t.after(hub.close);
	const port = await hub.port;
	const pair = homePair("jobs-dev-1");
	const owner = await homeSession(hub, pair, "Porch Owner");
	const member = await memberSession(hub, "jobs-dev-2", "Sam Member");
	const other = await memberSession(hub, "jobs-dev-3", "Pat Other");

	// The member's agent entity rides the member-scoped REST vertical (the
	// conversation opens once it exists).
	const createdAgent = await fetch(`http://127.0.0.1:${port}/api/agent/me/agent`, {
		method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${member.token}` },
		body: JSON.stringify({ name: "Rosie" }),
	});
	assert.equal(createdAgent.status, 200, await createdAgent.text());

	const call = async (path: string, method = "GET", payload: object | null = null): Promise<{ status: number; body: Json }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		const body = (text ? JSON.parse(text) : {}) as Json;
		return { status: res.status, body };
	};
	// The same vertical under a member's own bearer (the member-scoped
	// surface's caller; token null sends no header at all).
	const callAs = async (path: string, method = "GET", payload: object | null = null, token: string | null = member.token): Promise<{ status: number; body: Json }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		// Retired routes 404 with the framework's HTML page — the body parse
		// carries the raw text so those reads assert by status, not shape.
		let body: Json;
		try { body = (text ? JSON.parse(text) : {}) as Json; } catch { body = { raw: text }; }
		return { status: res.status, body };
	};

	// The assigned profile rides the admin's REST vertical (the REAL profile
	// machinery the fire path composes under).
	const profile = await call("/api/agent/profiles", "POST", { name: "Family GLM", providerClass: "local-server", modelId: "scripted-model" });
	assert.equal(profile.status, 200, JSON.stringify(profile.body));
	const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
	const assignment = await call("/api/agent/assignments", "POST", { target: { agentType: "household-member" }, profileId });
	assert.equal(assignment.status, 200, JSON.stringify(assignment.body));

	return { hub, port, owner, member, other, call, callAs, ledger, jobs: hub.app.agentJobsScheduler as unknown as JobEngineServiceLike };
}

type World = Awaited<ReturnType<typeof setupWorld>>;

/** One member's connected socket with the jobs family open. */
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

/** The next jobs-event envelope on a subscribed socket. The timeout guard
 * is a failure bound, never a fixed wait — the event resolves the instant
 * the socket delivers it. */
function nextJobsEvent(socket: Socket, timeoutMs = 4000): Promise<Record<string, unknown>> {
	const done = Promise.withResolvers<Record<string, unknown>>();
	const timer = setTimeout(() => done.reject(new Error("no jobs-event arrived")), timeoutMs);
	socket.once("jobs-event", (envelope: Record<string, unknown>) => {
		clearTimeout(timer);
		done.resolve(envelope);
	});
	return done.promise;
}

/** The member-input entry count across the member's conversations (the
 * trigger-invisibility law probes the whole stream, any session). */
async function conversationUserCount(world: World, token: string): Promise<number> {
	const conversations = (await world.callAs("/api/agent/me/conversations", "GET", null, token)).body.conversations as Array<Json>;
	let count = 0;
	for (const conversation of conversations) {
		const entries = (await world.callAs(`/api/agent/me/conversations/${conversation.id as string}/entries`, "GET", null, token)).body.entries as Json[];
		count += entries.filter((entry) => entry.role === "user").length;
	}
	return count;
}

/** The socket plane's send of record (PORCH-181). The ack arrives only
 * after the settled turn — the guard is a failure bound, never a wait. */
function socketSend(socket: Socket, token: string, text: string): Promise<Record<string, unknown>> {
	const done = Promise.withResolvers<Record<string, unknown>>();
	const timer = setTimeout(() => done.reject(new Error("conversation:send never acked")), 20_000);
	socket.emit("conversation:send", { token, text, timezone: "America/New_York" }, (ack: Record<string, unknown>) => {
		clearTimeout(timer);
		done.resolve(ack);
	});
	return done.promise;
}

/** A jobs:subscribe attempt under a token (its ack — acceptance or refusal). */
async function socketSubscribe(hub: { port: Promise<number> }, token: string): Promise<Record<string, unknown>> {
	const done = Promise.withResolvers<Record<string, unknown>>();
	void hub.port.then((port) => {
		const socket = ioClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
		socket.on("connect", () => {
			socket.emit("jobs:subscribe", { token }, (ack: Record<string, unknown>) => {
				socket.close();
				done.resolve(ack);
			});
		});
		socket.on("connect_error", (error: Error) => {
			socket.close();
			done.reject(error);
		});
	}, done.reject);
	return done.promise;
}

test("PORCH-201 ac-1: the hub's /api/jobs vertical — member-scoped reads and writes, cross-members resolve nothing", async (t) => {
	const world = await setupWorld(t);

	// The member's creation write (the drawer's new-job affordance): the
	// schedule rides the structured spec of record — a bare once spec with
	// its wall clock in the job's own zone.
	const reminderAt = futureAt(45, "America/New_York");
	const created = await world.callAs("/api/jobs", "POST", {
		title: "Drink water",
		instructions: "Nudge me to drink a glass of water",
		action: "reminder",
		schedule: { class: "once", at: reminderAt },
		timezone: "America/New_York",
	});
	assert.equal(created.status, 200, JSON.stringify(created.body));
	const job = created.body.job as Json;
	const jobId = job.jobId as string;
	assert.equal(job.title, "Drink water");
	assert.equal((job.action as Json).type, "reminder");
	assert.equal(job.ownerId, world.member.did);
	assert.equal(job.status, "active");
	assert.deepEqual((job.schedule as Json).spec, { class: "once", at: reminderAt }, "the once spec of record stores its wall clock, never an absolute ISO");
	assert.equal((job.schedule as Json).tz, "America/New_York");
	assert.equal(typeof (job.schedule as Json).nextRunAt, "string");
	assert.match(job.nextRunAt as string, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, "the row's nextRunAt stays the resolved absolute ISO the engine beats");
	assert.match((job.schedule as Json).readback as string, /^(Today|[A-Z][a-z]{2} \d{1,2}) at \d{1,2}:\d{2} (AM|PM)$/, JSON.stringify(job.schedule));
	assert.equal(job.consumedAt, null);

	// A free-text schedule string is never a schedule: the write refuses
	// with the ruled copy and the 400 code of record.
	const textScheduled = await world.callAs("/api/jobs", "POST", {
		title: "Text schedule", instructions: "nope", action: "reminder",
		schedule: "daily at 09:00", timezone: "America/New_York",
	});
	assert.equal(textScheduled.status, 400);
	assert.equal(textScheduled.body.code, "E_JOB_SCHEDULE_INVALID");
	assert.match(textScheduled.body.error as string, /never a free-text schedule string/);

	// The ruled field refusals ride the plain copies: a weekly rule without
	// its weekday, and a one-time moment already in the past.
	const noWeekday = await world.callAs("/api/jobs", "POST", {
		title: "No weekday", instructions: "nope", action: "agent-check",
		schedule: { class: "weekly", time: "09:00" }, timezone: "America/New_York",
	});
	assert.equal(noWeekday.status, 400);
	assert.equal(noWeekday.body.code, "E_JOB_SCHEDULE_INVALID");
	assert.equal(noWeekday.body.error, "Choose a day of the week.");
	assert.equal(noWeekday.body.field, "schedule.weekday", "the refusal names its field on the body — the editor renders it AT the control");
	const pastOnce = await world.callAs("/api/jobs", "POST", {
		title: "Past once", instructions: "nope", action: "reminder",
		schedule: { class: "once", at: "2020-01-01T09:00" }, timezone: "America/New_York",
	});
	assert.equal(pastOnce.status, 400);
	assert.equal(pastOnce.body.code, "E_JOB_SCHEDULE_INVALID");
	assert.equal(pastOnce.body.error, "Pick a time in the future.");
	assert.equal(pastOnce.body.field, "schedule.at");

	// The member's list of record.
	const listed = await world.callAs("/api/jobs");
	assert.equal(listed.status, 200);
	assert.equal(((listed.body.jobs as Json[])[0] ?? {}).jobId, jobId);
	assert.equal(typeof listed.body.serverNow, "string");

	// One owner-scoped read; a cross-member reference resolves NOTHING.
	const read = await world.callAs(`/api/jobs/${jobId}`);
	assert.equal(read.status, 200);
	const others = await world.callAs(`/api/jobs/${jobId}`, "GET", null, world.other.token);
	assert.equal(others.status, 404);
	assert.equal(others.body.code, "E_JOB_NOT_FOUND");

	// The management writes: pause, edit, resume.
	const paused = await world.callAs(`/api/jobs/${jobId}`, "PUT", { active: false });
	assert.equal(paused.status, 200);
	assert.equal((paused.body.job as Json).status, "paused");
	const edited = await world.callAs(`/api/jobs/${jobId}`, "PUT", { title: "Drink more water" });
	assert.equal((edited.body.job as Json).title, "Drink more water");

	// The schedule-edit writes ride the spec of record too, and each class's
	// plain-language readback renders from the spec (the monthly phrase on
	// the 24-hour clock — the canonical readback of record).
	const scheduleEdits: Array<[Json, string]> = [
		[{ class: "interval", hours: 6 }, "Every 6 hours"],
		[{ class: "daily", time: "15:00" }, "Daily at 3:00 PM"],
		[{ class: "weekly", weekday: 5, time: "23:00" }, "Weekly at 11:00 PM on Friday"],
		[{ class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" }, "The fourth Sunday of each month at 23:00"],
	];
	for (const [spec, readback] of scheduleEdits) {
		const rescheduled = await world.callAs(`/api/jobs/${jobId}`, "PUT", { schedule: spec });
		assert.equal(rescheduled.status, 200, JSON.stringify(rescheduled.body));
		const editedJob = rescheduled.body.job as Json;
		assert.deepEqual((editedJob.schedule as Json).spec, spec, JSON.stringify(spec));
		assert.equal((editedJob.schedule as Json).readback, readback, `the ${String((spec as Json).class)} readback of record`);
		assert.notEqual(editedJob.nextRunAt, null, "the reschedule re-resolves the row's absolute occurrence");
	}
	const resumed = await world.callAs(`/api/jobs/${jobId}`, "PUT", { active: true });
	assert.equal((resumed.body.job as Json).status, "active");

	// The run history of record starts empty and page-bounded.
	const runs = await world.callAs(`/api/jobs/${jobId}/runs`);
	assert.equal(runs.status, 200);
	assert.equal(runs.body.total, 0);
	assert.deepEqual(runs.body.runs as Json[], []);

	// The unauthenticated perimeter: no token, no jobs surface.
	const anonymous = await world.callAs("/api/jobs", "GET", null, null);
	assert.equal(anonymous.status, 401);

	// The delete of record.
	const removed = await world.callAs(`/api/jobs/${jobId}`, "DELETE");
	assert.equal(removed.status, 200);
	assert.equal(removed.body.deleted, true);
	assert.deepEqual((await world.callAs("/api/jobs")).body.jobs as Json[], []);
});

test("PORCH-202: the editor's pre-save preview — POST /api/jobs/schedule-preview resolves through the scheduler's ONE resolution; refusals name their field", async (t) => {
	const world = await setupWorld(t);

	// The monthly ordinal path the editor's ruled example rides (Fourth →
	// Sunday → 11:00 PM): the engine's canonical readback + the concrete
	// next occurrence in the draft's zone.
	const monthly = await world.callAs("/api/jobs/schedule-preview", "POST", {
		schedule: { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" },
		timezone: "America/Chicago",
	});
	assert.equal(monthly.status, 200, JSON.stringify(monthly.body));
	const preview = monthly.body.schedule as Json;
	assert.equal(preview.tz, "America/Chicago");
	assert.deepEqual(preview.spec, { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" });
	assert.equal(preview.readback, "The fourth Sunday of each month at 23:00", "the engine's own readback of record");
	assert.match(preview.nextRunAt as string, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, "the resolved absolute occurrence of record");

	// The refusal of record names the field on the body — the editor
	// renders the refusal AT the control.
	const missingWeekday = await world.callAs("/api/jobs/schedule-preview", "POST", {
		schedule: { class: "weekly", time: "18:00" },
		timezone: "America/Chicago",
	});
	assert.equal(missingWeekday.status, 400);
	assert.equal(missingWeekday.body.field, "schedule.weekday");
	assert.equal(missingWeekday.body.error, "Choose a day of the week.");
	const pastOnce = await world.callAs("/api/jobs/schedule-preview", "POST", {
		schedule: { class: "once", at: "2020-01-01T09:00" },
		timezone: "America/Chicago",
	});
	assert.equal(pastOnce.status, 400);
	assert.equal(pastOnce.body.field, "schedule.at");
	assert.equal(pastOnce.body.error, "Pick a time in the future.");

	// Free text never resolves — not here either.
	const freeText = await world.callAs("/api/jobs/schedule-preview", "POST", { schedule: "daily at 09:30", timezone: "America/Chicago" });
	assert.equal(freeText.status, 400);
	assert.equal(freeText.body.field, "schedule");
	assert.match(freeText.body.error as string, /never a free-text schedule string/);

	// Unauthenticated nothing resolves.
	const anonymous = await world.callAs("/api/jobs/schedule-preview", "POST", { schedule: { class: "daily", time: "09:30" } }, null);
	assert.equal(anonymous.status, 401);
});

test("PORCH-201 ac-2: ONE scheduler — app.agentJobsScheduler IS the assembled jobs engine the agent consumed, and no second job vertical survives", async (t) => {
	const world = await setupWorld(t);
	const app = world.hub.app;

	// The engine of record: start/stop AND the engine's own contract — never
	// the retired member_jobs scheduler shape.
	const engine = app.agentJobsScheduler as unknown as JobEngineServiceLike; // the hub's ONE scheduler holder, typed at the jobs boundary
	assert.ok(engine, "the hub carries its jobs engine after assembly");
	assert.equal(typeof engine.start, "function");
	assert.equal(typeof engine.tick, "function", "the scheduler beat is the engine's tick");
	assert.equal(typeof engine.fireEvent, "function");
	assert.equal(typeof engine.createJob, "function");
	// The fire seam is BOUND: only the agent assembly ever calls
	// options.jobs.engine.bindFire — the hub wiring itself never does. A
	// bound fire on THIS instance proves the agent consumed this engine.
	assert.equal(typeof engine.fire, "function");
	// The old member jobs REST vertical is gone from the agent surface.
	const legacyVertical = await world.callAs("/api/agent/me/jobs");
	assert.equal(legacyVertical.status, 404, "the /me/jobs vertical retired with the cutover");

	// The ONE job collection: the migration exercise on an in-memory
	// migration store retires member_jobs into the engine's "jobs"
	// collection — no second job collection exists (no rows on the hub's
	// own store either).
	// The legacy row keeps the retired shapes (an absolute ISO stamp on the
	// reminder row — the v2 input of record); only the OUTPUT assert reads
	// the spec of record.
	const structNextRunAt = futureIso(3600);
	const store = fakeMigrationStore({
		member_jobs: [{
			_id: "job_struct-1", memberId: world.member.did, kind: "reminder", prompt: "Structural passenger",
			schedule: futureIso(3600), timezone: null, conversationId: null,
			active: true, nextRunAt: structNextRunAt, lastRunAt: null, missedAt: null,
			createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
		} as unknown as Row],
	});
	const outcome = await JOBS_ENGINE_CUTOVER_V2.apply({ store: store.store, log: () => {} });
	assert.deepEqual(outcome, { read: 1, written: 1, collisions: 0 });
	assert.equal(store.rows("member_jobs").length, 0);
	const structRow = store.rows("jobs")[0] as Row;
	// The reminder's occurrence converts to the once class's wall clock in
	// the row's own zone (tz null → UTC here), the top-level occurrence
	// staying the resolved ISO the engine beats.
	assert.deepEqual((structRow.schedule as Json).spec, {
		class: "once",
		at: instantToWallClock(new Date(structNextRunAt).getTime(), null),
	}, JSON.stringify(structRow.schedule));
	assert.equal(structRow.nextRunAt, structNextRunAt, "the engine beats the resolved ISO the row already carried");
	assert.equal((structRow.schedule as Json).nextRunAt, structNextRunAt);
	assert.equal(store.rows("jobs").length, 1);
	const sharedStore = world.hub.db as unknown as { collection(name: string): { find(filter?: Json): Promise<Json[]> } };
	assert.equal((await sharedStore.collection("member_jobs").find({})).length, 0, "member_jobs never exists as a second job collection");
	const engineJobs = await sharedStore.collection("jobs").find({});
	assert.ok(engineJobs.every((row) => typeof row.ownerId === "string"), "the jobs collection is the ONE job collection of record");
});

test("PORCH-201 ac-3: a fired reminder's trigger rides the scheduled turn — the reply lands in the originating conversation with NO member input, and the run's non-outcome reads through /api/jobs runs", async (t) => {
	const ledger: Ledger = { declared: [], served: [], triggered: [] };
	const world = await setupWorld(t, ledger);
	const { socket, did } = await socketJoin(world.hub, world.member.token);
	t.after(() => socket.close());
	assert.equal(did, world.member.did);

	// The driving creation turn — the member send rides the SOCKET plane of
	// record; the job_schedule tool seam creates the job inside the turn.
	const acked = await socketSend(socket, world.member.token, "Schedule a reminder about bins for me.");
	assert.equal(acked.ok, true);
	// The member-input baseline rides after the DRIVING turn (its own user
	// entry is the member's real send) — the fire-time window must append
	// zero more.
	const userCountBefore = await conversationUserCount(world, world.member.token);
	const jobsListed = (await world.callAs("/api/jobs")).body.jobs as Json[];
	const job = jobsListed.find((row) => row.title === "Bins out Sunday night") as Json;
	assert.ok(job, `the driving turn created the job of record: ${JSON.stringify(jobsListed)}`);
	const jobId = job.jobId as string;
	assert.equal((job.action as Json).type, "reminder");
	assert.ok(((job.schedule as Json).spec as Json).class === "once");
	assert.equal((job.schedule as Json).tz, "America/New_York", "the job's own zone of record");
	assert.match(
		((job.schedule as Json).spec as Json).at as string,
		/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/,
		`the tool's once spec carries the wall-clock format of record: ${JSON.stringify(job.schedule)}`,
	);
	assert.ok(((job as Json).origin as Json).via === "schedule-job", "the conversation-created job carries the tool's provenance");

	// The fire beat: the engine fires the due job; the reply lands in the
	// originating conversation through the trigger envelope — never a
	// member send.
	const due = new Date(job.nextRunAt as string).getTime() + 10_000;
	const beat = await world.jobs.tick(new Date(due).toISOString());
	assert.deepEqual(beat, { fired: 1, skipped: 0, deferred: 0, held: null });

	// The envelope of record: the structured trigger rode the system
	// composition, bound to the job and ITS conversation.
	assert.equal(ledger.triggered.length, 1, "exactly one firing rode the envelope");
	const envelope = ledger.triggered[0];
	assert.equal(envelope.source, "jobs-engine");
	assert.equal(envelope.jobId, jobId);
	const originSession = envelope.conversationId as string;

	// The reply lands in the originating conversation, and the fire
	// appended zero member-input entries.
	const entries = (await world.callAs(`/api/agent/me/conversations/${originSession}/entries`)).body.entries as Json[];
	const agentRows = entries.filter((entry) => entry.role === "agent").map((entry) => String(entry.text));
	assert.ok(agentRows.some((text) => /Bins go out Sunday night/.test(text)), `the reminder's agent reply lands: ${JSON.stringify(agentRows)} | served=${JSON.stringify(ledger.served)} | env=${JSON.stringify(ledger.triggered)}`);
	assert.equal(await conversationUserCount(world, world.member.token), userCountBefore, "the fire appended zero user entries");
	assert.ok(!entries.some((entry) => typeof entry.text === "string" && /Bins out Sunday night/.test(String(entry.text)) && entry.role === "user"), "the reminder copy renders nowhere as a member message");

	// The one-shot is consumed: the engine's own post-fire law.
	const after = await world.callAs(`/api/jobs/${jobId}`);
	const afterJob = after.body.job as Json; // the REST body is the untyped Json bag
	assert.equal(typeof afterJob.consumedAt, "string");

	// The run history rides the REST vertical: one run, the honest
	// non-outcome (the fired turn settled without a completion verdict).
	const runs = await world.callAs(`/api/jobs/${jobId}/runs`);
	assert.equal(runs.body.total, 1);
	const run = (runs.body.runs as Json[])[0];
	assert.equal(run.jobId, jobId);
	assert.equal(run.ownerId, world.member.did);
	assert.equal(run.outcome, "non-outcome");
	assert.equal(typeof run.firedAt, "string");
	assert.equal(typeof run.log, "string");
	// The late beat never re-fires (no catch-up, zero catch-up messages).
	const late = await world.jobs.tick(new Date(due + THREE_HOURS_MS).toISOString());
	assert.equal(late.fired, 0);
});

test("PORCH-201 ac-4: a recurring agent-check fires fresh work with live tool use and its completion verdict settles the run", async (t) => {
	const ledger: Ledger = { declared: [], served: [], triggered: [] };
	const world = await setupWorld(t, ledger);
	const { socket } = await socketJoin(world.hub, world.member.token);
	t.after(() => socket.close());

	const acked = await socketSend(socket, world.member.token, "Set a recurring job — schedule a recurring recap of the bins calendar.");
	assert.equal(acked.ok, true);
	const jobsListed = (await world.callAs("/api/jobs")).body.jobs as Json[];
	const job = jobsListed.find((row) => String(row.title).startsWith("Friday photo recap")) as Json;
	assert.ok(job, `the driving turn created the recurring job: ${JSON.stringify(jobsListed)}`);
	assert.deepEqual((job.schedule as Json).spec, { class: "interval", hours: 6 }, "the recurring spec of record carries hours, never the plain copy");
	assert.equal((job.schedule as Json).readback, "Every 6 hours");
	const jobId = job.jobId as string;
	const due = new Date(job.nextRunAt as string).getTime() + 10_000;
	const beat = await world.jobs.tick(new Date(due).toISOString());
	assert.equal(beat.fired, 1);
	assert.ok(ledger.served.includes("fire-tools"), "the fire ran fresh work with a live tool call");

	// The completion verdict the fired turn recorded (job_complete rode the
	// same turn) and the next occurrence computed from the resume moment.
	const jobAfter = (await world.callAs(`/api/jobs/${jobId}`)).body.job as Json;
	assert.equal(typeof jobAfter.lastRunAt, "string");
	const runs = await world.callAs(`/api/jobs/${jobId}/runs`);
	const run = (runs.body.runs as Json[])[0];
	assert.equal(run.outcome, "success");
	assert.equal(run.log, "Checked the calendar with the live tool.");
	assert.equal(typeof run.settledAt, "string");
	const next = new Date(jobAfter.nextRunAt as string).getTime();
	assert.ok(next >= due, "the next occurrence resumes from the tick beat, never the stored snapshot");

	// A paused recurring job never fires; resume stays off until the member
	// resumes it (the engine recomputes skip-forward on resume).
	await world.callAs(`/api/jobs/${jobId}`, "PUT", { active: false });
	const pausedBeat = await world.jobs.tick(new Date(next + THREE_HOURS_MS).toISOString());
	assert.equal(pausedBeat.fired, 0);
});

test("PORCH-201 ac-5: the cutover migration maps every legacy member_jobs shape and retires the second collection", async (_t) => {
	const store = fakeMigrationStore({
		member_jobs: [
			{ _id: "job_cut-1", memberId: "did:porchlight:cut-2", kind: "recurring", prompt: "Check the bins calendar", schedule: "daily at 09:30", timezone: "America/New_York", conversationId: "default", active: true, nextRunAt: "2026-12-14T14:30:00.000Z", lastRunAt: null, missedAt: null, createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" },
			{ _id: "job_cut-2", memberId: "did:porchlight:cut-2", kind: "reminder", prompt: "Call the dentist", schedule: "2026-12-12T09:00", timezone: "America/New_York", conversationId: "default", active: false, nextRunAt: null, lastRunAt: "2026-12-12T14:00:00.000Z", missedAt: null, createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-12T14:00:01.000Z" },
		] as unknown as Row[],
	});
	const outcome = await JOBS_ENGINE_CUTOVER_V2.apply({ store: store.store, log: () => {} });
	assert.deepEqual(outcome, { read: 2, written: 2, collisions: 0 });
	const byId = new Map((store.rows("jobs") as Row[]).map((row) => [String(row._id), row]));
	const recurring = byId.get("job_cut-1") as Row;
	assert.equal(recurring.ownerId, "did:porchlight:cut-2");
	assert.equal(recurring.kind, "scheduled");
	assert.deepEqual(recurring.action, { type: "agent-check", payload: { instruction: "Check the bins calendar" } });
	assert.deepEqual((recurring.schedule as Json).spec, { class: "daily", time: "09:30" }, "the recurring spec of record carries the time, never the hour/minute/label build shape");
	assert.deepEqual(recurring.origin, { conversationId: "default", via: "member-jobs-surface" });
	assert.equal(recurring.status, "active");
	const fired = byId.get("job_cut-2") as Row;
	assert.deepEqual(fired.action, { type: "reminder", payload: { message: "Call the dentist" } });
	// The engine's own post-fire truth: a consumed one-shot stays "active"
	// with its consumedAt — "paused" is a user pause, never a consumed job.
	assert.equal(fired.status, "active");
	assert.equal(fired.consumedAt, "2026-12-12T14:00:01.000Z");
	assert.equal(store.rows("member_jobs").length, 0, "the member_jobs collection retired in the same pass");
});

test("PORCH-201 ac-6: the jobs:subscribe family — verified channels ride jobs-event, scoped to the owner, and the registry never double-delivers", async (t) => {
	const world = await setupWorld(t);
	const mine = await socketJoin(world.hub, world.member.token);
	t.after(() => mine.socket.close());
	// The unauthenticated perimeter: no valid token, no channel.
	const refused = await socketSubscribe(world.hub, "not-a-real-token");
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "E_MUST_SIGN_IN");

	// The member's own job event lands on their channel (the engine's emit
	// closure fans out keyed by the envelope's ownerId)... The creation
	// write rides the {spec, tz} envelope form of the schedule body.
	const expected = nextJobsEvent(mine.socket);
	const created = await world.callAs("/api/jobs", "POST", {
		title: "Live event", instructions: "Deliver the live event", action: "reminder",
		schedule: { spec: { class: "once", at: futureAt(3600, "America/New_York") }, tz: "America/New_York" },
	});
	assert.equal(created.status, 200);
	const envelope = (await expected) as unknown as JobsEventEnvelope;
	assert.equal(envelope.type, "jobs.job.created");
	assert.equal(envelope.ownerId, world.member.did);

	// ...and never crosses to another member's channel. (The negative is
	// asserted against a bounded wait — socket.io offers no deterministic
	// "no event ever" signal, so an event arriving inside the window fails
	// loudly instead of a timeout masking it.)
	const others = await socketJoin(world.hub, world.other.token);
	t.after(() => others.socket.close());
	const crossed = Promise.withResolvers<Record<string, unknown>>();
	others.socket.once("jobs-event", (e: Record<string, unknown>) => crossed.resolve(e));
	const outcome = await Promise.race([
		crossed.promise.then(() => "event"),
		new Promise<null>((resolve) => setTimeout(() => resolve(null), 400)),
	]);
	assert.equal(outcome, null, "a cross-member channel receives nothing");

	// The registry of record: the all-jobs scope (the Automations surface)
	// rides fanoutAll only — the owner channels never double-receive.
	const registry = createJobChannelRegistry();
	const seen: string[] = [];
	registry.subscribe({ did: "did:porchlight:one", id: "c1", emit: (e) => seen.push(`member:${(e as Json).type as string}`) });
	registry.subscribe({ did: "did:porchlight:one", id: "c2", emit: (e) => seen.push(`all:${(e as Json).type as string}`), scope: "all-jobs" });
	registry.fanout("did:porchlight:one", { type: "jobs.run.settled" });
	assert.deepEqual(seen, ["member:jobs.run.settled"], "the all-jobs channel never receives its own owner's fanout twice");
	seen.length = 0;
	registry.fanoutAll({ type: "jobs.run.settled" });
	assert.deepEqual(seen, ["all:jobs.run.settled"], "fanoutAll reaches the cross-owner scope everywhere");
});

test("PORCH-207: the fired job's settled reply notifies through the agent-message class with the member's conversation channel live — the job/delivery exception never suppresses", async (t) => {
	const world = await setupWorld(t);
	const port = await world.hub.port;

	// The origin network of record — the delivery/notification surface's
	// per-origin containment resolves against it (the real hub's single
	// social network; the jobs world skips the owner's social bootstrap).
	await world.hub.db.collection("networks").insertOne({
		_id: "net_207", name: "Family", ownerDid: "did:porchlight:jobs-dev-1",
		ownerAccountId: null, quota: { storageCeilingMb: null, retentionDays: null }, createdAt: new Date().toISOString(),
	});

	// The member's live CONVERSATION channel (the active-use fact in the
	// ac-6 sense): a conversational reply suppresses under this signal;
	// job traffic never does.
	const conv = ioClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
	t.after(() => conv.disconnect());
	await new Promise<void>((resolve) => conv.on("connect", resolve));
	const subAck = await new Promise<Record<string, unknown>>((resolve) => {
		conv.emit("conversation:subscribe", { token: world.member.token }, (ack: Record<string, unknown>) => resolve(ack));
	});
	assert.equal(subAck.ok, true, JSON.stringify(subAck));

	// PORCH-215 containment: the fire rides the member's live conversation
	// and never mints one — the member's surface opened it first.
	const opened = await world.callAs("/api/agent/me/conversations");
	assert.equal(opened.status, 200);

	// The one-shot reminder of record through the drawer's own write path.
	const created = await world.callAs("/api/jobs", "POST", {
		title: "Porch light check",
		instructions: "Remind me about the porch light",
		action: "reminder",
		schedule: { class: "once", at: futureAt(60) },
	});
	assert.equal(created.status, 200, JSON.stringify(created.body));
	const listed = (await world.callAs("/api/jobs")).body.jobs as Json[];
	const job = listed.find((row) => row.title === "Porch light check") as Json;
	assert.ok(job, JSON.stringify(listed));
	const due = new Date(job.nextRunAt as string).getTime() + 10_000;

	// The fire: the scheduled turn settles, and the settled reply rides the
	// agent-message emission seam — with the conversation channel LIVE, the
	// job provenance (source "jobs-engine") bypasses the active-view guard.
	const beat = await world.jobs.tick(new Date(due).toISOString());
	assert.deepEqual(beat, { fired: 1, skipped: 0, deferred: 0, held: null });
	await new Promise((wait) => setTimeout(wait, 50));

	const claims = await (world.hub.db as unknown as { collection(name: string): { find(filter?: Json): Promise<Json[]> } }).collection("push_notice_keys").find({});
	assert.equal(claims.length, 1, `exactly one agent-message evaluation rode the fire: ${JSON.stringify(String(Object.keys(claims)))}`);
	assert.equal(String(((claims[0] ?? {}) as Json)._id).startsWith("agentMessage:"), true, "the claim keys the settled entry id — idempotency at the emission seam");
});

// PORCH-242: the channel path's conversation destination — end to end
// over the running hub. The save takes the resolved "conversation:<id>"
// ref, the fire writes the automation-attributed post into that
// conversation's transcript, the run record carries the honest delivery
// row, and a destination no family supports refuses the save.
test("PORCH-242: a job with a conversation destination delivers into that conversation on its fired run — an unsupported family refuses the save", async (t) => {
	const world = await setupWorld(t);

	// The member opens their conversation of record (the delivery lands
	// there; the entry read rides the same vertical the drawer serves).
	const opened = await world.callAs("/api/agent/me/conversations");
	assert.equal(opened.status, 200, JSON.stringify(opened.body));
	const conversations = opened.body.conversations as Array<{ id: string }>;
	assert.ok(conversations.length > 0, JSON.stringify(opened.body));
	const sessionId = conversations[0].id;

	// A destination no supported family names refuses the save with the
	// reason named — never stored as option text the write path cannot
	// deliver to.
	const refused = await world.callAs("/api/jobs", "POST", {
		title: "Unsupported destination",
		instructions: "never delivered",
		action: "agent-check",
		schedule: { spec: { class: "daily", time: "15:00" }, tz: null },
		delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: "chat:somewhere" } },
	});
	assert.equal(refused.status, 400, JSON.stringify(refused.body));
	assert.match(String(refused.body.error), /not one this hub can deliver/i, JSON.stringify(refused.body));

	// The conversation destination saves under its resolved ref.
	const created = await world.callAs("/api/jobs", "POST", {
		title: "Transcript post",
		instructions: "Post the run's result into my conversation",
		action: "agent-check",
		schedule: { class: "once", at: futureAt(60) },
		delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: `conversation:${sessionId}` } },
	});
	assert.equal(created.status, 200, JSON.stringify(created.body));
	const listed = (await world.callAs("/api/jobs")).body.jobs as Json[];
	const job = listed.find((row) => row.title === "Transcript post") as Json;
	assert.ok(job, JSON.stringify(listed));

	// The fire: the run settles, the delivery resolver writes the post —
	// awaited on the engine's own jobs.run.delivered envelope (the real
	// event, never a guessed wall-clock wait). ONE persistent listener —
	// the settled and delivered envelopes can flush to the socket back to
	// back, so the per-envelope once() re-arm race must never drop one.
	const joined = await socketJoin(world.hub, world.member.token);
	t.after(() => joined.socket.disconnect());
	const deliver = Promise.withResolvers<Record<string, unknown>>();
	const onEnvelope = (envelope: Record<string, unknown>) => {
		if (envelope.type === "jobs.run.delivered") deliver.resolve(envelope);
	};
	joined.socket.on("jobs-event", onEnvelope);
	t.after(() => joined.socket.off("jobs-event", onEnvelope));
	const due = new Date(job.nextRunAt as string).getTime() + 10_000;
	const beat = await world.jobs.tick(new Date(due).toISOString());
	assert.deepEqual(beat, { fired: 1, skipped: 0, deferred: 0, held: null });
	const deliveredEnvelope = await deliver.promise;
	const jobId = job.jobId as string;
	const envelopeRows = deliveredEnvelope.deliveryResults as Array<Record<string, unknown>> | undefined;
	assert.ok(Array.isArray(envelopeRows), JSON.stringify(deliveredEnvelope));

	// The transcript carries the delivered post: the automation-attributed
	// entry, never a human member's message, never the agent's own voice.
	const page = await world.callAs(`/api/agent/me/conversations/${encodeURIComponent(sessionId)}/entries`);
	assert.equal(page.status, 200, JSON.stringify(page.body));
	const entries = page.body.entries as Array<Json>;
	const deliveredPost = entries.filter((entry) => (
		entry.automationAttribution as Json | undefined
	)?.ref === jobId);
	assert.ok(deliveredPost.length >= 1, `the delivered post landed: ${JSON.stringify(entries.at(-1))}`);
	assert.equal(String(deliveredPost.at(-1)?.role), "agent");
	assert.deepEqual(deliveredPost.at(-1)?.automationAttribution, { source: "jobs-engine", ref: jobId }, JSON.stringify(entries.at(-1)));

	// The run record's delivery result is honest: delivered, the resolved
	// destination ref of record on the row.
	const runs = (await world.callAs(`/api/jobs/${encodeURIComponent(jobId)}/runs`)).body.runs as Array<Json>;
	const settled = runs.find((row) => row.outcome === "success") ?? runs[0];
	const channelRow = (settled?.deliveryResults as Array<Json> | undefined)?.find((row) => row.kind === "channel");
	assert.ok(channelRow, JSON.stringify(settled));
	assert.equal(channelRow?.status, "delivered", JSON.stringify(channelRow));
	assert.equal(channelRow?.destination, `conversation:${sessionId}`, JSON.stringify(channelRow));
});

// PORCH-243: the configuring member is a first-class recipient of their
// own job's notifications — the picker defect of record never leaked into
// the delivery law, and this proves the delivery layer resolves SELF per
// recipient on the live hub: the member's own agent takes the delivery
// turn (agent-delivered), a member without an agent rides the plain
// notification with the reason stated, and the fired trigger copy stays
// invisible (the reply is the delivery).
test("PORCH-243: own-job delivery — the configuring member's agent takes the run's result, a recipient without an agent rides the plain notification, and the trigger copy never renders", async (t) => {
	const world = await setupWorld(t);

	// The origin network of record (the plain-notification seam's
	// per-origin containment — same shape the PORCH-207 contract rides).
	await world.hub.db.collection("networks").insertOne({
		_id: "net_243", name: "Family", ownerDid: "did:porchlight:jobs-dev-1",
		ownerAccountId: null, quota: { storageCeilingMb: null, retentionDays: null }, createdAt: new Date().toISOString(),
	});

	// The member's live conversation (the delivery reply lands there).
	const opened = await world.callAs("/api/agent/me/conversations");
	assert.equal(opened.status, 200);

	// The member's own job: self FIRST in the recipient set, beside a
	// member with no dedicated agent (the eligibility split the law
	// resolves per recipient, never per job).
	const memberDid = world.member.did as string;
	const otherDid = world.other.did as string;
	const created = await world.callAs("/api/jobs", "POST", {
		title: "Bins reminder",
		instructions: "Remind me about the bins",
		action: "reminder",
		schedule: { class: "once", at: futureAt(60) },
		delivery: { notify: { enabled: true, recipients: [memberDid, otherDid] }, channel: { enabled: false, destination: null } },
	});
	assert.equal(created.status, 200, JSON.stringify(created.body));
	const listed = (await world.callAs("/api/jobs")).body.jobs as Json[];
	const job = listed.find((row) => row.title === "Bins reminder") as Json;
	assert.ok(job, JSON.stringify(listed));
	const jobId = job.jobId as string;

	const joined = await socketJoin(world.hub, world.member.token);
	t.after(() => joined.socket.disconnect());
	const deliver = Promise.withResolvers<Record<string, unknown>>();
	const onEnvelope = (envelope: Record<string, unknown>) => {
		if (envelope.type === "jobs.run.delivered") deliver.resolve(envelope);
	};
	joined.socket.on("jobs-event", onEnvelope);
	t.after(() => joined.socket.off("jobs-event", onEnvelope));

	const due = new Date(job.nextRunAt as string).getTime() + 10_000;
	const beat = await world.jobs.tick(new Date(due).toISOString());
	assert.deepEqual(beat, { fired: 1, skipped: 0, deferred: 0, held: null });
	const deliveredEnvelope = await deliver.promise;
	const envelopeRows = deliveredEnvelope.deliveryResults as Array<Record<string, unknown>> | undefined;
	assert.ok(Array.isArray(envelopeRows) && envelopeRows.length === 2, JSON.stringify(deliveredEnvelope));

	// SELF: the member's own agent took the delivery turn (the running
	// agent was the fire's; the delivering agent is the recipient's own).
	const selfRow = envelopeRows.find((row) => row.recipientId === memberDid) as Json;
	assert.ok(selfRow, JSON.stringify(envelopeRows));
	assert.equal(selfRow.kind, "notify");
	assert.equal(selfRow.route, "agent", JSON.stringify(selfRow));
	assert.equal(selfRow.status, "delivered", JSON.stringify(selfRow));

	// No enabled agent → the plain notification route with its reason.
	const plainRow = envelopeRows.find((row) => row.recipientId === otherDid) as Json;
	assert.ok(plainRow, JSON.stringify(envelopeRows));
	assert.equal(plainRow.route, "notification", JSON.stringify(plainRow));
	assert.equal(plainRow.status, "delivered", JSON.stringify(plainRow));
	assert.match(String(plainRow.reason ?? ""), /no enabled agent/, JSON.stringify(plainRow));

	// The run record's delivery rows mirror the envelope, exactly.
	const runs = (await world.callAs(`/api/jobs/${encodeURIComponent(jobId)}/runs`)).body.runs as Array<Json>;
	const settled = runs[0];
	const deliveredRows = (settled?.deliveryResults as Array<Json> | undefined) ?? [];
	assert.deepEqual(deliveredRows.map((row) => ({ recipientId: row.recipientId, route: row.route, status: row.status })), [
		{ recipientId: memberDid, route: "agent", status: "delivered" },
		{ recipientId: otherDid, route: "notification", status: "delivered" },
	], JSON.stringify(settled));

	// The trigger envelope law holds on the delivery turn too: the fired
	// work's instruction copy renders in NO transcript entry — the reply
	// is the delivery.
	const page = await world.callAs("/api/agent/me/conversations");
	const sessions = page.body.conversations as Array<{ id: string }>;
	const transcript = await world.callAs(`/api/agent/me/conversations/${encodeURIComponent(sessions[0].id)}/entries`);
	assert.equal(transcript.status, 200, JSON.stringify(transcript.body));
	const serialized = JSON.stringify(transcript.body);
	assert.equal(serialized.includes("Scheduled-job trigger envelope"), false, "the trigger copy renders nowhere");
	assert.equal(serialized.includes("Remind me about the bins"), false, "the run's instruction copy renders nowhere on the delivery surface");
});
