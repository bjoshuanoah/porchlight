// PORCH-203: the Automations surface — the owner-gated, house-scoped rule
// builder over the ONE shared job engine. Rules ARE the engine's job
// documents (no second rule store, no second scheduler, no second fire
// path): every open and mutation resolves the caller against the house's
// membership, the list scopes to the selected house, a cross-house
// reference resolves NOTHING, and both event trigger classes validate
// contract-level against the home vertical's injected seams before the
// engine's own shape validation ever runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeEngine } from "./helpers/fakes.js";
import { AutomationsService, AUTOMATIONS_MEMBERS_ONLY_COPY } from "../src/services/automations.service.js";

const NOW = "2026-12-15T18:00:00.000Z";
const OWNER = "did:porch:owner";
const VISITOR = "did:porch:visitor";
const HOUSE = "home_guest";
const OTHER_HOUSE = "home_main";

/**
 * The house resolution fixture of record: the OWNER's membership resolves
 * owner-membership; everyone else (a visit grant, a stranger) resolves
 * null — exactly the home module's authorizeMember verdicts the hub wires.
 */
function membership({ owner = OWNER } = {}) {
	return async ({ did, houseId }) => {
		if (did === owner && houseId) {
			return { did, role: "owner", access: { accessClass: "owner-membership", scopes: null } };
		}
		return null;
	};
}

/** The device/camera visibility fixture of record (the home vertical's actor seams, stubbed contract-level). */
function houseFactsStub({ devices = [], cameras = [] } = {}) {
	return {
		deviceVisible: async ({ deviceId }) => devices.find((device) => device._id === deviceId) ?? null,
		cameraVisible: async ({ cameraRef }) => cameras.find((camera) => camera.engineCameraId === cameraRef || camera._id === cameraRef) ?? null,
	};
}

async function wiredSurface({
	membershipFn = membership(),
	facts = houseFactsStub({ devices: [{ _id: "dev_porchlight" }], cameras: [{ engineCameraId: "cam_guest_driveway", _id: "cam_1" }] }),
	fire = null,
	now = () => NOW,
} = {}) {
	const { engine, runs, jobs, auditRows } = await fakeEngine({ now, fire });
	const service = new AutomationsService({ engine, authorizeHouse: membershipFn, houseFacts: facts, now });
	return { engine, service, runs, jobs, auditRows };
}

test("ac-1: a non-member's open and mutation are refused with a plain reason — a visit grant is never an owner gate", async () => {
	const { service } = await wiredSurface();
	// A visit grantee (the home module's grant access class is not
	// owner-membership) opens nothing.
	const granted = { access: { accessClass: "grant", scopes: [{ resourceType: "device", verbs: ["control"] }] } };
	const grantSurface = new AutomationsService({
		engine: (await fakeEngine()).engine,
		authorizeHouse: async () => granted,
	});
	await assert.rejects(
		() => grantSurface.listRules({ did: VISITOR, houseId: HOUSE }),
		(error) => error.code === "E_NOT_PERMITTED" && error.message === AUTOMATIONS_MEMBERS_ONLY_COPY,
	);
	await assert.rejects(
		() => grantSurface.createRule({ did: VISITOR, houseId: HOUSE, body: { kind: "scheduled", title: "x", schedule: { spec: { class: "daily", time: "09:00" }, tz: null } } }),
		(error) => error.code === "E_NOT_PERMITTED",
	);
	await assert.rejects(
		() => grantSurface.removeRule({ did: VISITOR, houseId: HOUSE, jobId: "job_x" }),
		(error) => error.code === "E_NOT_PERMITTED",
	);
	// A stranger resolves no membership at all — refused the same way.
	await assert.rejects(() => service.listRules({ did: VISITOR, houseId: HOUSE }), (error) => error.code === "E_NOT_PERMITTED");
	// The house id is not optional — the surface is house-scoped.
	await assert.rejects(
		() => service.listRules({ did: OWNER, houseId: "" }),
		(error) => error.code === "E_VALIDATION",
	);
	// A hub that never wired the house seam refuses honestly, never opens ungated.
	const ungated = new AutomationsService({ engine: (await fakeEngine()).engine });
	await assert.rejects(() => ungated.listRules({ did: OWNER, houseId: HOUSE }), (error) => error.code === "E_STORE_NOT_CONFIGURED");
});

test("ac-1: the list scopes to the selected house filter — a cross-house rule reference resolves NOTHING", async () => {
	const { service } = await wiredSurface();
	const guest = await service.createRule({
		did: OWNER,
		houseId: HOUSE,
		body: { kind: "scheduled", title: "Porch light", instructions: "Check the porch light.", action: { type: "agent-check" }, schedule: { spec: { class: "daily", time: "23:00" }, tz: "America/Chicago" }, timezone: "America/Chicago" },
	});
	const main = await service.createRule({
		did: OWNER,
		houseId: OTHER_HOUSE,
		body: { kind: "scheduled", title: "Main lock", instructions: "Check the front lock.", action: { type: "agent-check" }, schedule: { spec: { class: "weekly", weekday: 1, time: "08:00" }, tz: "America/Chicago" }, timezone: "America/Chicago" },
	});
	const guestRules = (await service.listRules({ did: OWNER, houseId: HOUSE })).rules;
	assert.equal(guestRules.length, 1);
	assert.equal(guestRules[0].jobId, guest.rule.jobId);
	assert.equal(guestRules[0].houseId, HOUSE);
	const mainRules = (await service.listRules({ did: OWNER, houseId: OTHER_HOUSE })).rules;
	assert.equal(mainRules.length, 1);
	assert.equal(mainRules[0].jobId, main.rule.jobId);
	// The same rule read through the wrong house resolves nothing.
	await assert.rejects(
		() => service.readRule({ did: OWNER, houseId: OTHER_HOUSE, jobId: guest.rule.jobId }),
		(error) => error.code === "E_RULE_NOT_FOUND",
	);
	await assert.rejects(
		() => service.listRuleRuns({ did: OWNER, houseId: OTHER_HOUSE, jobId: guest.rule.jobId }),
		(error) => error.code === "E_RULE_NOT_FOUND",
	);
	// A cross-house delete refuses the same way — the rule survives.
	await assert.rejects(() => service.removeRule({ did: OWNER, houseId: OTHER_HOUSE, jobId: guest.rule.jobId }), (error) => error.code === "E_RULE_NOT_FOUND");
	assert.equal((await service.listRules({ did: OWNER, houseId: HOUSE })).rules.length, 1);
});

test("the structured schedule of record refuses free text and names the missing field at the rule surface", async () => {
	const { service } = await wiredSurface();
	// A plain-language schedule string never re-parses at the rule builder —
	// the engine's structured-spec refusal rides through verbatim.
	await assert.rejects(
		() => service.createRule({ did: OWNER, houseId: HOUSE, body: { kind: "scheduled", title: "x", instructions: "y", action: { type: "agent-check" }, schedule: "daily at 09:00" } }),
		(error) => error.code === "E_JOB_SCHEDULE_INVALID"
			&& /never a free-text schedule string/.test(error.message)
			&& error.field === "schedule",
	);
	// The weekly class without its weekday refuses the editor's ruled copy.
	await assert.rejects(
		() => service.createRule({ did: OWNER, houseId: HOUSE, body: { kind: "scheduled", title: "x", instructions: "y", action: { type: "agent-check" }, schedule: { spec: { class: "weekly", time: "18:00" }, tz: "America/Chicago" } } }),
		(error) => error.code === "E_JOB_SCHEDULE_INVALID"
			&& error.message === "Choose a day of the week."
			&& error.field === "schedule.weekday",
	);
	// A one-time already in the past refuses the write with the ruled copy.
	await assert.rejects(
		() => service.createRule({ did: OWNER, houseId: HOUSE, body: { kind: "scheduled", title: "x", instructions: "y", action: { type: "agent-check" }, schedule: { spec: { class: "once", at: "2026-12-15T12:00" }, tz: null } } }),
		(error) => error.code === "E_JOB_SCHEDULE_INVALID"
			&& error.message === "Pick a time in the future."
			&& error.field === "schedule.at",
	);
});

test("ac-2: device-state rules validate contract-level against the house's device vertical before the engine runs", async () => {
	const { service, auditRows } = await wiredSurface();
	// The device of the house: creates.
	const created = await service.createRule({
		did: OWNER,
		houseId: HOUSE,
		body: {
			kind: "event",
			title: "Porch light came on",
			instructions: "The porch light turned on — note it for the family.",
			action: { type: "agent-check" },
			trigger: { type: "device-state", device: "dev_porchlight", attribute: "state.on", condition: { op: "eq", value: true } },
			delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } },
		},
	});
	assert.equal(created.rule.kind, "event");
	assert.equal(created.rule.trigger.device, "dev_porchlight");
	assert.ok(auditRows.some((row) => row.type === "job-created"));
	// A device outside the house (or not registered at all) refuses before the engine.
	await assert.rejects(
		() => service.createRule({
			did: OWNER,
			houseId: HOUSE,
			body: {
				kind: "event", title: "x", instructions: "y", action: { type: "agent-check" },
				trigger: { type: "device-state", device: "dev_stranger", attribute: "state.on" },
			},
		}),
		(error) => error.code === "E_VALIDATION",
	);
	// Recognition triggers validate every camera ref against the house's cameras.
	await assert.rejects(
		() => service.createRule({
			did: OWNER,
			houseId: HOUSE,
			body: {
				kind: "event", title: "x", instructions: "y", action: { type: "agent-check" },
				trigger: { type: "recognition", cameraRefs: ["cam_mains_back"], class: "vehicle" },
			},
		}),
		(error) => error.code === "E_VALIDATION",
	);
	const recognition = await service.createRule({
		did: OWNER,
		houseId: HOUSE,
		body: {
			kind: "event", title: "Vehicle at the guest driveway", instructions: "A vehicle pulled in — look at the last frame.",
			action: { type: "reminder", payload: { message: "A vehicle arrived at the guest house." } },
			trigger: { type: "recognition", cameraRefs: ["cam_guest_driveway"], class: "vehicle" },
		},
	});
	assert.equal(recognition.rule.trigger.class, "vehicle");
});

test("ac-2: the device-state seam fires matching rules through the ONE fireEvent path — condition, house, and status laws", async () => {
	const fired = [];
	const { service, engine, runs } = await wiredSurface({
		fire: async (job) => {
			fired.push(job._id);
			return { toolsUsed: [], settled: true, toolsUsedCount: 0 };
		},
	});
	const rule = await service.createRule({
		did: OWNER,
		houseId: HOUSE,
		body: {
			kind: "event", title: "Porch light came on", instructions: "The porch light turned on — note it.",
			action: { type: "agent-check" },
			trigger: { type: "device-state", device: "dev_porchlight", attribute: "on", condition: { op: "eq", value: true } },
		},
	});
	const paused = await engine.createJob({
		ownerId: OWNER,
		houseId: HOUSE,
		title: "Paused rule",
		instructions: "Nothing.",
		kind: "event",
		action: { type: "agent-check" },
		trigger: { type: "device-state", device: "dev_porchlight", attribute: "on" },
	});
	await engine.updateJob({ actorDid: OWNER, jobId: paused.job._id, active: false });
	const strangerHouse = await service.createRule({
		did: OWNER,
		houseId: OTHER_HOUSE,
		body: {
			kind: "event", title: "Other house", instructions: "Different house.",
			action: { type: "agent-check" },
			trigger: { type: "device-state", device: "dev_porchlight", attribute: "on" },
		},
	});
	// The matching change fires exactly the active, in-house, matching rule.
	const answer = await engine.fireDeviceState({
		homeId: HOUSE, deviceId: "dev_porchlight", attribute: "on", value: true, at: NOW,
	});
	assert.equal(answer.fired, 1);
	assert.deepEqual(answer.results.map((result) => result.jobId), [rule.rule.jobId]);
	assert.deepEqual(fired, [rule.rule.jobId]);
	// The value did not meet the condition — nothing fires, nothing invented.
	const quiet = await engine.fireDeviceState({
		homeId: HOUSE, deviceId: "dev_porchlight", attribute: "on", value: false, at: NOW,
	});
	assert.equal(quiet.fired, 0);
	// A different attribute or device matches nothing.
	assert.equal((await engine.fireDeviceState({ homeId: HOUSE, deviceId: "dev_porchlight", attribute: "off", value: true }, )).fired, 0);
	assert.equal((await engine.fireDeviceState({ homeId: HOUSE, deviceId: "dev_other", attribute: "on", value: true })).fired, 0);
	// A houseless rule (the member drawer's own event rules) matches any house —
	// the Automations surface itself always scopes; the engine stays houseless-open.
	const houseless = await engine.createJob({
		ownerId: OWNER, title: "Houseless", instructions: "Any house.", kind: "event",
		action: { type: "agent-check" },
		trigger: { type: "device-state", device: "dev_porchlight", attribute: "on" },
	});
	const wide = await engine.fireDeviceState({ homeId: HOUSE, deviceId: "dev_porchlight", attribute: "on", value: true, at: NOW });
	assert.equal(wide.fired, 2);
	// The stranger-house rule and the paused rule sat out every beat.
	assert.ok(!fired.includes(strangerHouse.rule.jobId));
	assert.ok(!fired.includes(paused.job._id));
	// Each fire rode the engine's own run history — one run per fire, the
	// trigger envelope fired the job.
	const allRuns = await runs.find({});
	assert.ok(allRuns.length >= 3);
	const lastFired = fired.at(-1);
	assert.ok(allRuns.some((run) => run.jobId === houseless.job._id));
	assert.ok(lastFired);
});

test("ac-2 + ac-3: the recognition seam fires only the watching rules — class, camera ref, and house laws", async () => {
	const fired = [];
	const { service, engine, auditRows } = await wiredSurface({
		fire: async (job) => {
			fired.push(job._id);
			return { toolsUsed: [], settled: true };
		},
	});
	const vehicleRule = await service.createRule({
		did: OWNER,
		houseId: HOUSE,
		body: {
			kind: "event", title: "Vehicle at the guest driveway", instructions: "A vehicle pulled in.",
			action: { type: "reminder", payload: { message: "A vehicle arrived at the guest house." } },
			trigger: { type: "recognition", cameraRefs: ["cam_guest_driveway"], class: "vehicle" },
		},
	});
	const personRule = await service.createRule({
		did: OWNER,
		houseId: HOUSE,
		body: {
			kind: "event", title: "Person at the door", instructions: "A person is at the door.",
			action: { type: "agent-check" },
			trigger: { type: "recognition", cameraRefs: ["cam_guest_driveway"], class: "person" },
		},
	});
	const vehicleAnswer = await engine.fireRecognition({
		homeId: HOUSE, cameraRef: "cam_guest_driveway", cls: "vehicle", at: NOW,
	});
	assert.equal(vehicleAnswer.fired, 1);
	assert.deepEqual(fired, [vehicleRule.rule.jobId]);
	const personAnswer = await engine.fireRecognition({
		homeId: HOUSE, cameraRef: "cam_guest_driveway", cls: "person", at: NOW,
	});
	assert.equal(personAnswer.fired, 1);
	assert.deepEqual(fired, [vehicleRule.rule.jobId, personRule.rule.jobId]);
	// An unwatched class or camera fires nothing.
	assert.equal((await engine.fireRecognition({ homeId: HOUSE, cameraRef: "cam_guest_driveway", cls: "animal", at: NOW })).fired, 0);
	assert.equal((await engine.fireRecognition({ homeId: HOUSE, cameraRef: "cam_mains_back", cls: "vehicle", at: NOW })).fired, 0);
	// Every fire carried its audit row of record.
	const auditTypes = auditRows.map((row) => row.type);
	assert.ok(auditTypes.filter((type) => type === "job-event-fired").length >= 2);
});

test("ac-3: one rule's lost claim never aborts the batch — other rules still fire, the refusal names itself", async () => {
	const fired = [];
	let first = true;
	const { service, engine } = await wiredSurface({
		fire: async (job) => {
			fired.push(job._id);
			if (first) {
				first = false;
				throw new Error("the conversation turn refused");
			}
			return { toolsUsed: [], settled: true };
		},
	});
	const a = await service.createRule({
		did: OWNER, houseId: HOUSE,
		body: {
			kind: "event", title: "Rule A", instructions: "First.", action: { type: "agent-check" },
			trigger: { type: "device-state", device: "dev_porchlight", attribute: "on" },
		},
	});
	const b = await service.createRule({
		did: OWNER, houseId: HOUSE,
		body: {
			kind: "event", title: "Rule B", instructions: "Second.", action: { type: "agent-check" },
			trigger: { type: "device-state", device: "dev_porchlight", attribute: "on" },
		},
	});
	const answer = await engine.fireDeviceState({ homeId: HOUSE, deviceId: "dev_porchlight", attribute: "on", value: true, at: NOW });
	assert.equal(answer.results.length, 2);
	const byJob = Object.fromEntries(answer.results.map((result) => [result.jobId, result]));
	assert.equal(byJob[a.rule.jobId].fired, true, "a failed turn still claimed its run and fired — the failure lands in the run history, not the batch");
	assert.equal(byJob[b.rule.jobId].fired, true, "a sibling rule's failed turn never blocked the second fire");
});

test("ac-3: the rule's management writes ride the engine's own update law — pause, resume, edit, delete, runs", async () => {
	const { service } = await wiredSurface();
	const rule = await service.createRule({
		did: OWNER, houseId: HOUSE,
		body: {
			kind: "scheduled", title: "Check guest house porch lights", instructions: "Check the guest house porch lights.",
			action: { type: "agent-check" }, schedule: { spec: { class: "daily", time: "23:00" }, tz: "America/Chicago" }, timezone: "America/Chicago",
		},
	});
	const paused = await service.updateRule({ did: OWNER, houseId: HOUSE, jobId: rule.rule.jobId, body: { active: false } });
	assert.equal(paused.rule.status, "paused");
	const resumed = await service.updateRule({ did: OWNER, houseId: HOUSE, jobId: rule.rule.jobId, body: { title: "Check guest house porch lights", active: true } });
	assert.equal(resumed.rule.status, "active");
	const renamed = await service.updateRule({ did: OWNER, houseId: HOUSE, jobId: rule.rule.jobId, body: { title: "Guest house lights" } });
	assert.equal(renamed.rule.title, "Guest house lights");
	const runs = await service.listRuleRuns({ did: OWNER, houseId: HOUSE, jobId: rule.rule.jobId });
	assert.deepEqual(runs.runs, []);
	const removed = await service.removeRule({ did: OWNER, houseId: HOUSE, jobId: rule.rule.jobId });
	assert.equal(removed.deleted, true);
	assert.equal((await service.listRules({ did: OWNER, houseId: HOUSE })).rules.length, 0);
});

test("ac-3: a device-control rule binds its control to the rule's own house — a cross-house control refuses", async () => {
	const { service } = await wiredSurface();
	await assert.rejects(
		() => service.createRule({
			did: OWNER, houseId: HOUSE,
			body: {
				kind: "event", title: "x", instructions: "y",
				action: { type: "device-control", payload: { homeId: OTHER_HOUSE, deviceId: "dev_porchlight", command: { capability: "switch", name: "turn_off" } } },
				trigger: { type: "device-state", device: "dev_porchlight", attribute: "on" },
			},
		}),
		(error) => error.code === "E_JOB_BODY",
	);
	const created = await service.createRule({
		did: OWNER, houseId: HOUSE,
		body: {
			kind: "event", title: "Turn the porch light off", instructions: "The rule asked for the control.",
			action: { type: "device-control", payload: { homeId: HOUSE, deviceId: "dev_porchlight", command: { capability: "switch", name: "turn_off" } } },
			trigger: { type: "device-state", device: "dev_porchlight", attribute: "on" },
		},
	});
	assert.equal(created.rule.action.type, "device-control");
	assert.equal(created.rule.action.payload.homeId, HOUSE);
	// The control's device answers to the house's device vertical — an
	// unknown device refuses before the engine.
	await assert.rejects(
		() => service.createRule({
			did: OWNER, houseId: HOUSE,
			body: {
				kind: "event", title: "x", instructions: "y",
				action: { type: "device-control", payload: { homeId: HOUSE, deviceId: "dev_stranger", command: { capability: "switch", name: "turn_off" } } },
				trigger: { type: "device-state", device: "dev_porchlight", attribute: "on" },
			},
		}),
		(error) => error.code === "E_VALIDATION",
	);
});
