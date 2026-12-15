import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";
import { assembleAgentModule } from "@porchlight/agent";
import { assembleHomeModule } from "@porchlight/home";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-194 driving contract (PORCH-I-013 pair 6): the scheduled-jobs
 * family over the running hub — the reminder landing as an agent message
 * interpreted in the member's browser timezone, the recurring job firing
 * FRESH work with live tool use under the member's assigned profile and
 * the delegation law, the jobs tab's member-scoped management vertical,
 * the missed-run skip-forward law (zero catch-up), and the scope-loss
 * plain refusal in the job's own turn — every part audited.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

function testHub() {
	const db = createMemoryStore();
	const config = mutableConfig();
	const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-jobs-test");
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
 * through the SAME public assemble options the hub owns — it declares the
 * recorded tool set per call and branches on the turn's live composition.
 * The fire turns are detected by their trigger envelope (it rides the
 * system composition; no member message ever carries the fire), and the
 * envelope is captured for the provenance assertions (ac-6). */
function jobsProvider(ledger: { declared: string[][]; served: string[]; triggered: string[] }) {
	let expectRecap = false;
	return {
		name: "jobs-scripted",
		providerClass: "local-server" as const,
		complete: async (request: { messages?: Array<Json>; tools?: Array<{ name: string }>; modelId?: string }) => {
			ledger.declared.push((request.tools ?? []).map((tool) => tool.name));
			const messages = request.messages ?? [];
			const system = String((messages[0] ?? {}).content ?? "");
			const last = String((messages[messages.length - 1] ?? {}).content ?? "");
			if (expectRecap) {
				// The follow-up composition after the fire's tool call answered:
				// the recap composes from the executed call's live result.
				expectRecap = false;
				const toolMessage = [...messages].reverse().find((message) => message.role === "tool");
				const payload = JSON.parse(String(toolMessage?.text ?? toolMessage?.content ?? "{}")) as Json;
				const result = (payload.result ?? {}) as Json;
				const snippet = (Array.isArray(result.results) ? (result.results[0] as Json) : {}) as Json;
				const line = String(snippet.snippet ?? "nothing came back");
				ledger.served.push(`recap:${line}`);
				return { text: `Live recap from this very run: ${line}`, modelId: request.modelId };
			}
			// The trigger-envelope branch (PORCH-194): the fire arrives as the
			// invisible system composition — the structured envelope carries
			// job id + originating conversation id.
			const envelope = /Scheduled-job trigger envelope/.test(system) ? (system.match(/\{"kind":"scheduled-job".*\}/)?.[0] ?? null) : null;
			if (envelope) {
				ledger.triggered.push(envelope);
				if (/The reminder the member scheduled is going off now/.test(system)) {
					ledger.served.push("reminder");
					return { text: "Bins go out Sunday night — don't forget.", modelId: request.modelId };
				}
				if (/Your scheduled job is running now/.test(system)) {
					// The recurring fire's own fresh work: live tool use, composed
					// at run time (never a stored snapshot).
					ledger.served.push("fire-tools");
					expectRecap = true;
					return { text: "", toolCalls: [{ name: "web_search", args: { query: "sunday bins schedule" } }], modelId: request.modelId };
				}
				ledger.served.push("plain");
				return { text: "settled", modelId: request.modelId };
			}
			if (/schedule a reminder about bins/i.test(last)) {
				ledger.served.push("schedule");
				return {
					text: "Done — scheduled.",
					toolCalls: [{
						name: "job_schedule",
						args: { kind: "reminder", prompt: "Bins out Sunday night", schedule: "2026-12-14T13:30", timezone: "America/New_York" },
					}],
					modelId: request.modelId,
				};
			}
			if (/schedule a friday recap/i.test(last)) {
				ledger.served.push("schedule-recap");
				return {
					text: "Done — the recap job is on.",
					toolCalls: [{
						name: "job_schedule",
						args: { kind: "recurring", prompt: "Friday photo recap", schedule: "weekly at 18:00 on fri", timezone: "America/New_York" },
					}],
					modelId: request.modelId,
				};
			}
			ledger.served.push("plain");
			return { text: "settled", modelId: request.modelId };
		},
	};
}

async function setupWorld(t: { after(fn: () => unknown): unknown }, ledger = { declared: [] as string[][], served: [] as string[], triggered: [] as string[] }) {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const pair = homePair("jobs-dev-1");
	const owner = await homeSession(hub, pair, "Porch Owner");
	const member = await memberSession(hub, "jobs-dev-2", "Sam Member");

	const homeModule = assembleHomeModule(hub.db as unknown as { collection(name: string): unknown }, {
		verifySession: async () => null,
		identityFacts: {
			resolveIdentity: async (did: string) => {
				if (did === owner.did) return { did, displayName: "Porch Owner" };
				if (did === member.did) return { did, displayName: "Sam Member" };
				return null;
			},
			familyById: async () => null,
			familiesForMember: async () => [],
		},
	});
	// The REAL module assembly the boot wires — the conversation rides the
	// profile router over the injected providers, the jobs fire seam rides
	// the SAME conversation, and the egress legs ride the deterministic
	// injected transport.
	const agentModule = assembleAgentModule(hub.db as unknown as { collection(name: string): unknown }, {
		verifySession: async (token: string | null) => {
			if (token === owner.token) return { did: owner.did, deviceId: "jobs-dev-1" };
			if (token === member.token) return { did: member.did, deviceId: "jobs-dev-2" };
			return null;
		},
		adminFacts: { isAdmin: async (did: string) => did === owner.did },
		memberBackend: new MapBackend(),
		homeSurface: homeModule.toolSurface,
		inferenceProviders: { "local-server": jobsProvider(ledger) },
		// The pinned clock of record: the scripted provider's schedule rows
		// (the Dec 14 wall clocks) are fixture data — the live clock reads
		// them as past and the past-time refusal kills the driving turn.
		now: () => "2026-12-14T14:00:00.000Z",
		egressResolve: async () => [{ address: "93.184.216.34", family: 4 }],
		// PORCH-191: the deterministic web-search transport (the DuckDuckGo
		// HTML provider shape) — the recurring job's live tool leg rides it.
		egressFetch: (async () => new Response(
			'<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fcal.example.com%2Fbins&amp;rut=1">collection calendar</a><a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fcal.example.com%2Fbins&amp;rut=1">Bins go out Sunday night (week 51).</a>',
			{ status: 200, headers: { "content-type": "text/html" } },
		)) as never,
	});

	await agentModule.memberAgentService.create({ actorDid: member.did, name: "Rosie" });
	// The member's assigned profile rides the admin's REST vertical (the
	// REAL profile machinery the fire path composes under).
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
	// The same vertical under the member's own bearer (the member-scoped
	// surface's caller).
	const callAs = async (path: string, method = "GET", payload: object | null = null, token: string | null = member.token): Promise<{ status: number; body: Json }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		const body = (text ? JSON.parse(text) : {}) as Json;
		return { status: res.status, body };
	};
	const profile = await call("/api/agent/profiles", "POST", { name: "Family GLM", providerClass: "local-server", modelId: "scripted-model" });
	assert.equal(profile.status, 200, JSON.stringify(profile.body));
	const profileId = ((profile.body.profile ?? profile.body) as Json)._id as string;
	const assignment = await call("/api/agent/assignments", "POST", { target: { agentType: "household-member" }, profileId });
	assert.equal(assignment.status, 200, JSON.stringify(assignment.body));

	// The jobs row of record rides the hub's own store collection (the
	// downtime and mid-life re-pointing writes re-point the same store the
	// module's scheduler reads).
	const jobsStore = hub.db as unknown as {
		collection(name: string): {
			updateOne(filter: object, update: object): Promise<unknown>;
			findOne(filter: object): Promise<unknown>;
		} & { insertOne(row: object): Promise<unknown> };
	};
	return { hub, port, owner, member, call, callAs, agentModule, jobsStore, ledger };
}

test("PORCH-194 ac-1: a reminder set in conversation lands as an agent message at its time, interpreted in the member's browser timezone", async (t) => {
	const world = await setupWorld(t);
	const jobs = world.agentModule.jobsService;
	const member = world.member;

	// The driving creation turn — the member asks, the agent schedules with
	// the timezone the client carried (the context note rode the turn).
	await world.agentModule.conversationService.send({ did: member.did, text: "Remind me — schedule a reminder about bins." });
	const job = (await jobs.list(member.did))[0];
	assert.ok(job, "the driving turn created the job of record");
	assert.equal(job.kind, "reminder");
	assert.equal(job.prompt, "Bins out Sunday night");
	assert.equal(job.timezone, "America/New_York");
	assert.equal(job.active, true);
	// 13:30 wall clock in America/New_York = 18:30 UTC — the zone's own
	// interpretation, never a UTC literal.
	assert.equal(job.nextRunAt, "2026-12-14T18:30:00.000Z");

	// Before the time: nothing fires.
	assert.deepEqual(await jobs.tick(Date.UTC(2026, 11, 14, 18, 29)), { fired: 0, skipped: 0, held: null });

	// At the time: the fire lands the agent message in the member's
	// originating conversation (the standing one here) through the trigger
	// envelope — never a member send.
	const userCountBeforeFire = ((await world.agentModule.conversationService.surface(member.did)).entries as Array<Json>).filter((entry) => entry.role === "user").length;
	const beat = await jobs.tick(Date.UTC(2026, 11, 14, 18, 30, 10));
	assert.equal(beat.fired, 1, "the reminder fired at its time");

	// The reminder message rides the member's conversation of record.
	const surface = await world.agentModule.conversationService.surface(member.did);
	const entries = surface.entries as Array<Json>;
	const agentRows = entries.filter((entry) => entry.role === "agent").map((entry) => String(entry.text));
	assert.ok(agentRows.some((text) => /Bins go out Sunday night/.test(text)), `the reminder's agent message lands: ${JSON.stringify(agentRows)}`);
	// The trigger envelope law: the fire never rides a member message — the
	// fire-time window appended zero user entries, and the instruction
	// copy renders nowhere in the transcript.
	const userCountAfterFire = entries.filter((entry) => entry.role === "user").length;
	assert.equal(userCountAfterFire, userCountBeforeFire, "the fire appended zero user entries");
	assert.ok(!entries.some((entry) => typeof entry.text === "string" && (/reminder the member scheduled|Your scheduled job is running|Bins out Sunday night/.test(String(entry.text)) && entry.role === "user")), "the fire's instruction renders nowhere as a member message");

	// The one-shot reminder is consumed; the audit row of record stands.
	const after = (await jobs.list(member.did))[0];
	assert.equal(after.active, false);
	assert.equal(after.nextRunAt, null);
	const rows = (await world.agentModule.auditService.list({ limit: 100 })).rows;
	assert.ok(rows.some((row: Json) => row.type === "job-fired" && (row.detail as Json).jobId === job.jobId));
	// The structured trigger envelope of record: exactly one captured
	// firing, provenance-bound to the job and the conversation it was
	// scheduled from (ac-6).
	assert.equal(world.ledger.triggered.length, 1, "exactly one firing rode the envelope");
	const envelope = JSON.parse(world.ledger.triggered[0]) as Json;
	assert.equal(envelope.kind, "scheduled-job");
	assert.equal(envelope.jobId, job.jobId);
	assert.equal(envelope.conversationId, "default", "the originating conversation rides the provenance");
	assert.ok(world.ledger.served.includes("reminder"));
	// The late beat never re-fires (no catch-up).
	assert.deepEqual(await jobs.tick(Date.UTC(2026, 11, 14, 19, 0)), { fired: 0, skipped: 0, held: null });
});

test("PORCH-194 ac-2: a recurring job fires fresh work with live tool use under the member's assigned profile — the answer reflects run-time context", async (t) => {
	const world = await setupWorld(t);
	const jobs = world.agentModule.jobsService;
	const member = world.member;

	await world.agentModule.conversationService.send({ did: member.did, text: "Set a recurring job — schedule a friday recap for me." });
	const job = (await jobs.list(member.did))[0];
	assert.equal(job.kind, "recurring");
	// The first Friday occurrence after Mon Dec 14 is Dec 18 — 18:00 in the
	// member's zone (EST, UTC-5) = 23:00 UTC.
	assert.equal(job.nextRunAt, "2026-12-18T23:00:00.000Z");

	// The scheduler's beat on the fire time: fresh work composed at run
	// time, tools live under the member's profile and the delegation law.
	const beat = await jobs.tick(Date.UTC(2026, 11, 18, 23, 0, 5));
	assert.equal(beat.fired, 1);

	// The job's own turn carries the executed call and the live answer.
	const surface = await world.agentModule.conversationService.surface(member.did);
	const entries = surface.entries as Array<Json>;
	const toolEntry = [...entries].reverse().find((entry) => entry.role === "tool");
	assert.ok(toolEntry, "the executed call rode the job's turn");
	const outcome = JSON.parse(String(toolEntry.text)) as Json;
	assert.equal(outcome.ok, true, "the live web search executed");
	const answer = [...entries].reverse().find((entry) => entry.role === "agent");
	assert.match(String(answer?.text), /Live recap from this very run: Bins go out Sunday night \(week 51\)/, "the answer reflects run-time context, not a stored draft");
	// The trigger envelope law (ac-6): the recurring fire never rides a
	// member message — the reply is the agent's own run-time message.
	assert.ok(!entries.some((entry) => entry.role === "user" && /Your scheduled job is running/.test(String(entry.text))), "the fire's instruction is nowhere a member message");
	assert.equal(world.ledger.triggered.length, 1, "exactly one firing rode the envelope");

	// The row advanced: lastRunAt set, the next Friday computed from the
	// resume moment; the audit row of record stands.
	const listed = (await jobs.list(member.did))[0];
	assert.ok(listed.lastRunAt);
	assert.equal(listed.nextRunAt, "2026-12-25T23:00:00.000Z");
	const rows = (await world.agentModule.auditService.list({ limit: 100 })).rows;
	assert.ok(rows.some((row: Json) => row.type === "job-fired" && (row.detail as Json).jobId === job.jobId));
	// A second beat at the same occurrence never re-fires it.
	assert.deepEqual(await jobs.tick(Date.UTC(2026, 11, 18, 23, 0, 6)), { fired: 0, skipped: 0, held: null });
});

test("PORCH-194 ac-6 + ac-7 + ac-8: the trigger envelope is invisible and provenance-bound, the reply lands in the originating conversation, and one fire is one execution", async (t) => {
	const world = await setupWorld(t);
	const jobs = world.agentModule.jobsService;
	const member = world.member;

	// A second conversation of record (C1); the member's standing
	// conversation stays the home base (C2 = the default).
	const created = await world.agentModule.conversationService.createConversation(member.did, { label: "Errands" });
	const cv = ((created.conversation as Json).id as string);
	assert.notEqual(cv, "default");

	// The reminder is created IN C1 (the driving schedule call happens
	// there); the job's provenance of record binds it to C1.
	await world.agentModule.conversationService.send({ did: member.did, text: "Remind me — schedule a reminder about bins.", session: cv });
	const job = (await jobs.list(member.did))[0];
	assert.ok(job, "the driving turn created the job of record");
	const storeRow = (await world.jobsStore.collection("member_jobs").findOne({ _id: `job_${String(job.jobId).replace(/^job_/, "")}` })) as Json;
	assert.equal(storeRow.conversationId, cv, "the job carries the conversation it was scheduled from");

	// The member is meanwhile exchanging in their standing conversation
	// C2 — from the fire, C2 must receive nothing.
	await world.agentModule.conversationService.send({ did: member.did, text: "What is on my agenda?" });
	const c2Before = ((await world.agentModule.conversationService.surface(member.did)).entries as Array<Json>).length;
	const c1Before = ((await world.agentModule.conversationService.conversationEntries(member.did, cv)).entries as Array<Json>).length;

	// Fire time.
	const beat = await jobs.tick(Date.UTC(2026, 11, 14, 18, 30, 10));
	assert.equal(beat.fired, 1, "the reminder fired");

	// ac-7: the agent's reply lands in C1 as a normal run-time agent
	// message; C2 received nothing.
	const c1 = ((await world.agentModule.conversationService.conversationEntries(member.did, cv)).entries as Array<Json>).slice(c1Before);
	assert.ok(c1.some((entry) => entry.role === "agent" && /Bins go out Sunday night/.test(String(entry.text))), "the reply landed in the originating conversation");
	assert.ok(!c1.some((entry) => entry.role === "user"), "the trigger never rode a member message");
	const c2After = ((await world.agentModule.conversationService.surface(member.did)).entries as Array<Json>).length;
	assert.equal(c2After, c2Before, "the standing conversation received nothing from the fire");

	// ac-8: one fire, one execution — exactly one agent entry appended
	// (one treated turn for this occurrence), exactly one job-fired audit
	// row, and a second beat never re-fires.
	assert.equal(c1.filter((entry) => entry.role === "agent").length, 1, "exactly one agent turn treated the occurrence");
	const fired = (await world.agentModule.auditService.list({ limit: 100 })).rows.filter((row: Json) => row.type === "job-fired" && (row.detail as Json).jobId === job.jobId);
	assert.equal(fired.length, 1, "exactly one job-fired audit row");
	assert.deepEqual(await jobs.tick(Date.UTC(2026, 11, 14, 18, 31)), { fired: 0, skipped: 0, held: null });

	// ac-6: the trigger envelope of record — structured, provenance-bound
	// (job id + originating conversation id), served exactly once.
	assert.equal(world.ledger.triggered.length, 1);
	const envelope = JSON.parse(world.ledger.triggered[0]) as Json;
	assert.equal(envelope.kind, "scheduled-job");
	assert.equal(envelope.jobId, job.jobId);
	assert.equal(envelope.conversationId, cv, "the provenance binds the firing to its originating conversation");
});

test("PORCH-194 ac-4: a downtime spanning a fire time skips forward — zero catch-up messages, the next future occurrence stands", async (t) => {
	const world = await setupWorld(t);
	const jobs = world.agentModule.jobsService;
	const member = world.member;
	await world.agentModule.conversationService.send({ did: member.did, text: "Set a recurring job — schedule a friday recap for me." });
	const job = (await jobs.list(member.did))[0];
	assert.equal(job.nextRunAt, "2026-12-18T23:00:00.000Z");

	// DOWNTIME: the hub resumes hours after the occurrence — the stale
	// nextRunAt stands in the store exactly as the outage left it.
	const surface = await world.agentModule.conversationService.surface(member.did);
	const agentCountBefore = (surface.entries as Array<Json>).filter((entry) => entry.role === "agent").length;
	const beat = await jobs.tick(Date.UTC(2026, 11, 19, 16, 0));
	assert.equal(beat.fired, 0, "the spanned occurrence never fires — zero catch-up messages");
	assert.equal(beat.skipped, 1);
	const surfaceAfter = await world.agentModule.conversationService.surface(member.did);
	const agentCountAfter = (surfaceAfter.entries as Array<Json>).filter((entry) => entry.role === "agent").length;
	assert.equal(agentCountAfter, agentCountBefore, "nothing landed in the conversation on resume");

	// The row skipped FORWARD: the next occurrence computes from the resume
	// moment; the audit row of record stands.
	const listed = (await jobs.list(member.did))[0];
	assert.equal(listed.active, true);
	assert.equal(listed.nextRunAt, "2026-12-25T23:00:00.000Z");
	const auditRows = (await world.agentModule.auditService.list({ limit: 100 })).rows;
	const skipped = auditRows.filter((row: Json) => row.type === "job-skipped-missed");
	assert.equal(skipped.length, 1);
	assert.equal((skipped[0].detail as Json).jobId, job.jobId);

	// And the next future occurrence still fires exactly once.
	const nextBeat = await jobs.tick(Date.UTC(2026, 11, 25, 23, 0, 5));
	assert.equal(nextBeat.fired, 1);
	assert.equal((await jobs.list(member.did))[0].nextRunAt, "2027-01-01T23:00:00.000Z");
});

test("PORCH-194 ac-5: a tool falling out of scope mid-life refuses plainly IN the job's own turn, audited — never a silent skip", async (t) => {
	const world = await setupWorld(t);
	const jobs = world.agentModule.jobsService;
	const member = world.member;
	await world.agentModule.conversationService.send({ did: member.did, text: "Set a recurring job — schedule a friday recap for me." });
	const job = (await jobs.list(member.did))[0];
	// The scope loss lands mid-life: the row's next fire re-points near the
	// test window (the same store row the scheduler reads).
	await world.jobsStore.collection("member_jobs").updateOne({ _id: `job_${String(job.jobId).replace(/^job_/, "")}` }, { $set: { nextRunAt: new Date(Date.UTC(2026, 11, 15, 18, 0)).toISOString() } });

	// The owner revokes the family's web tools mid-life (the gate flip —
	// live on the next resolve, audited, no restart).
	const flip = await world.call("/api/agent/tool-gates/search", "PUT", { enabled: false });
	assert.equal(flip.status, 200);

	// The beat fires: the job's turn runs, the tool call refuses plainly
	// (the backstop), the refusal lands in the job's own turn — never a
	// silent skip and never a fire that pretended to work.
	const beat = await jobs.tick(Date.UTC(2026, 11, 15, 18, 0, 5));
	assert.equal(beat.fired, 1, "the job fired — the refusal lives in its own turn, never a scheduler-side skip");

	// The plain refusal is the turn's evidence: the tool row and the
	// honest answer ride the conversation.
	const surface = await world.agentModule.conversationService.surface(member.did);
	const entries = surface.entries as Array<Json>;
	const toolEntry = [...entries].reverse().find((entry) => entry.role === "tool");
	assert.ok(toolEntry, "the job's turn carries its tool activity");
	const outcome = JSON.parse(String(toolEntry.text)) as Json;
	assert.equal(outcome.ok, false);
	assert.match(String(outcome.error), /switched off/, "the plain-language refusal");
	const answer = [...entries].reverse().find((entry) => entry.role === "agent");
	assert.ok(answer, "the turn still settles honestly");
	// The refusal's audit row carries the agent attribution.
	const refusalRows = (await world.agentModule.auditService.list({ limit: 100 })).rows.filter((row: Json) => row.type === "tool-refusal");
	assert.ok(refusalRows.some((row: Json) => (row.detail as Json).via === "agent-tool" && (row.detail as Json).gate === "search" && row.actorIdentityRef === member.did));
	// The row STILL advances (the job stands, the next occurrence stands).
	assert.equal((await jobs.list(member.did))[0].nextRunAt, "2026-12-18T23:00:00.000Z");
});

test("PORCH-194 ac-3: the jobs tab's member-scoped vertical — what/when/next run render, pause/edit/delete ride it, cross-member resolves nothing", async (t) => {
	const world = await setupWorld(t);
	const member = world.member;
	const owner = world.owner;
	await world.agentModule.conversationService.send({ did: member.did, text: "Set a recurring job — schedule a friday recap for me." });
	const memberJob = (await world.agentModule.jobsService.list(member.did))[0];
	assert.ok(memberJob, "the tab's list has a job to render");

	// Unsigned refuses with the family's 401 law.
	assert.equal((await world.callAs("/api/agent/me/jobs", "GET", null, null)).status, 401);

	// The list of record (what, when, next run) — the rendered fields.
	const listed = await world.callAs("/api/agent/me/jobs");
	assert.equal(listed.status, 200);
	const rows = listed.body.jobs as Json[];
	assert.equal(rows.length, 1);
	const row = rows[0];
	assert.equal(row.prompt, "Friday photo recap");
	assert.equal(row.schedule, "weekly at 18:00 on fri");
	assert.equal(row.timezone, "America/New_York");
	assert.equal(row.nextRunAt, "2026-12-18T23:00:00.000Z");
	assert.equal(row.active, true);

	// Pause → active false; resume → recomputed; edit → recomputed.
	const paused = await world.callAs(`/api/agent/me/jobs/${memberJob.jobId}`, "PUT", { active: false });
	assert.equal(paused.status, 200);
	assert.equal((paused.body.job as Json).active, false);
	const resumed = await world.callAs(`/api/agent/me/jobs/${memberJob.jobId}`, "PUT", { active: true, timezone: "America/New_York" });
	assert.equal(resumed.status, 200);
	assert.equal((resumed.body.job as Json).active, true);
	const edited = await world.callAs(`/api/agent/me/jobs/${memberJob.jobId}`, "PUT", { schedule: "every 2 weeks" });
	assert.equal(edited.status, 200);
	assert.equal((edited.body.job as Json).schedule, "every 2 weeks");
	// A bad schedule refuses with its plain language.
	const refused = await world.callAs(`/api/agent/me/jobs/${memberJob.jobId}`, "PUT", { schedule: "whenever" });
	assert.equal(refused.status, 400);
	assert.equal(refused.body.code, "E_JOB_SCHEDULE_INVALID");

	// Cross-member access refuses: the reference resolves NOTHING for the
	// one whose job it is not (404, never 200 — the family's law).
	const cross = await world.callAs(`/api/agent/me/jobs/${memberJob.jobId}`, "PUT", { active: false }, owner.token);
	assert.equal(cross.status, 404);
	const crossDelete = await world.callAs(`/api/agent/me/jobs/${memberJob.jobId}`, "DELETE", null, owner.token);
	assert.equal(crossDelete.status, 404);

	// The delete of record.
	const gone = await world.callAs(`/api/agent/me/jobs/${memberJob.jobId}`, "DELETE");
	assert.equal(gone.status, 200);
	assert.equal(gone.body.deleted, true);
	assert.equal(((await world.callAs("/api/agent/me/jobs")).body.jobs as Json[]).length, 0);
});
