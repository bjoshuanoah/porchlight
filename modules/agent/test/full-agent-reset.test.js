// PORCH-266: the one-time full-agent reset run for the bobby-bones-class
// test member — the verification workflow of record: migrate, inspect,
// reset, migrate again. The corrected ruling (Brian, Dec 18, 2026) supersedes
// the workspace-only reset framing: the run wipes ONE test member's agent
// state end to end (all conversations with their per-topic curation state,
// important-info entries, the agent- and member-profile KVP arrays with the
// versioned persona instances, the skills library, the member-agent's jobs,
// the todo/goal backbone records, all workspace file material, and the
// migration state so the already-migrated refusal clears), persists the
// member account's agent-adjacent surfaces (the agent entity with cleared
// KVP arrays, the audit history), lands ONE summary audit row with
// per-store cleared counts (resolved names, never DIDs), leaves another
// member's stores byte-identical, and is one-time verification tooling only
// — no reusable reset action, no owner-facing affordance anywhere.

import { test } from "node:test";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";

import { createMemoryStore } from "@porchlight/shared";
import { MapBackend, createMemberStores } from "@porchlight/agent-runtime";
import { assembleJobsModule } from "@porchlight/jobs";

import { makeAgentHub } from "./helpers/fixture.js";
import { fullAgentReset } from "./helpers/full-agent-reset.js";

const EARLY_NOW = () => "2026-12-18T10:00:00.000Z";
const ADMIN = "did:porch:owner";
const MEMBER = "did:porch:bobby";
const OTHER = "did:porch:jake";

// The resolved names of record on a live hub for these stand-ins: the reset
// audit row names actor and member by resolved display name, never a DID.
const NAMES = {
	[ADMIN]: "Brian Noah",
	[MEMBER]: "Bobby Bones",
	[OTHER]: "Jake Lammott",
};
const memberNameOf = (memberId) => NAMES[memberId] ?? null;

const roots = [];
function freshRoot() {
	const root = mkdtempSync(join(tmpdir(), "porch-reset-"));
	roots.push(root);
	return root;
}

const SOUL_MD = `# Soul\n\nI am Pepper, the Parker family agent.\n\n- Never share the family's private information without their permission.\n- Answer first, then the details.\n`;
const USER_MD = `# User\n\nBobby keeps night hours and runs a small garden.\n`;

/** A nanobot-class workspace zip for the test member (sessions, memory, persona, one skill). */
function bobbyWorkspace() {
	const zip = new AdmZip();
	zip.addFile("pepper/config.json", Buffer.from(JSON.stringify({ agents: { defaults: { model: "local" } } })));
	zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
	zip.addFile("pepper/workspace/SOUL.md", Buffer.from(SOUL_MD));
	zip.addFile("pepper/workspace/USER.md", Buffer.from(USER_MD));
	zip.addFile("pepper/workspace/memory/history.jsonl", Buffer.from(`${JSON.stringify({ cursor: 1, timestamp: "2026-12-16 10:00", content: "- Likes gardening" })}\n`));
	zip.addFile("pepper/sessions/09d0653ecdf9f1503dd7c1df625b7583/main.jsonl", Buffer.from([
		JSON.stringify({ _type: "metadata", key: "web:main.jsonl", created_at: "2026-12-16T10:00:00.000Z" }),
		JSON.stringify({ role: "user", content: "water the planter notes", timestamp: "2026-12-16T10:00:01.000Z" }),
		JSON.stringify({ role: "assistant", content: "The planter notes are ready.", timestamp: "2026-12-16T10:00:02.000Z" }),
	].join("\n") + "\n"));
	zip.addFile("pepper/skills/cooking.md", Buffer.from("---\nname: cooking\ndescription: Cook a family dinner.\nwhenToUse: When dinner needs planning.\n---\nPick a dish, list the steps.\n"));
	return zip.toBuffer();
}

/** Member stores over the hub's ONE member_kv plane (the production shape). */
function memberStores(hub, memberId) {
	return createMemberStores({ memberId, backend: hub.backend, refuse: () => {} });
}

/** A hub assembled exactly as the production hub composes: one member_kv plane behind the conversation runtime, the migration, and the reset. */
function resetHub() {
	const backend = new MapBackend();
	const jobsSurface = assembleJobsModule(createMemoryStore(), {
		now: EARLY_NOW,
		gates: () => ({ enabled: async (key) => key === "jobs" }),
	});
	const stageEvents = [];
	const hub = makeAgentHub({
		admins: [ADMIN],
		memberBackend: backend,
		migrationBackend: backend,
		jobs: jobsSurface,
		workspaceRoot: freshRoot(),
		migrationEmit: (did, event) => stageEvents.push({ did, ...event }),
		memberNames: async (dids) => (dids ?? []).filter((did) => NAMES[did]).map((did) => ({ did, displayName: NAMES[did] })),
		conversationEmit: () => {},
	});
	hub.backend = backend;
	hub.jobsSurface = jobsSurface;
	hub.stageEvents = stageEvents;
	return hub;
}

const resetCollections = (hub) => ({
	todos: hub.store.collection("agent_todos"),
	goals: hub.store.collection("agent_goals"),
	skills: hub.store.collection("agent_skills"),
	projects: hub.store.collection("member_projects"),
	migrations: hub.store.collection("agent_migrations"),
});

/** Run the one-time full-agent reset against a hub. */
function runReset(hub, memberId, agentName) {
	return fullAgentReset({
		memberId,
		actorDid: ADMIN,
		actorName: NAMES[ADMIN],
		memberName: memberNameOf(memberId),
		agentName,
		backend: hub.backend,
		collections: resetCollections(hub),
		agents: hub.mod.memberAgentService,
		jobsEngine: hub.mod.jobsSurface.engine,
		workspace: hub.mod.workspaceService,
		audit: hub.mod.auditService,
	});
}

/** Per-scope key counts of one member's runtime namespace (sorted, JSON-stable). */
async function keyCounts(hub, memberId) {
	const prefix = `member:${memberId}:`;
	const rows = await hub.backend.list(prefix);
	const counts = {};
	for (const row of rows) {
		const scope = row.key.slice(prefix.length).split(":")[0] ?? "unknown";
		counts[scope] = (counts[scope] ?? 0) + 1;
	}
	return counts;
}

/** JSON round-trip so memory-store rows and live-store rows compare structurally. */
const jsonStable = (value) => JSON.parse(JSON.stringify(value));

/** One member's full agent-state snapshot: runtime keys, hub rows, jobs, workspace bytes. */
async function captureMemberState(hub, memberId) {
	const kv = jsonStable((await hub.backend.list(`member:${memberId}:`)).sort((a, b) => (a.key < b.key ? -1 : 1)));
	const rows = {};
	for (const [name, collection] of Object.entries(resetCollections(hub))) {
		rows[name] = jsonStable((await collection.find({ memberId })).sort((a, b) => (a._id < b._id ? -1 : 1)));
	}
	rows.memberAgents = jsonStable(await hub.store.collection("member_agents").find({ memberId }));
	rows.jobs = jsonStable(await hub.jobsSurface.engine.listJobs(memberId));
	const workspaceRoot = hub.mod.workspaceService.memberRoot(memberId);
	const files = {};
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else files[relative(workspaceRoot, full).split("\\").join("/")] = readFileSync(full).toString("base64");
		}
	};
	if (statSync(workspaceRoot, { throwIfNoEntry: false })?.isDirectory()) walk(workspaceRoot);
	return { kv, rows, workspace: files };
}

async function seedMemberState(hub, memberId, { withZip = false } = {}) {
	const mod = hub.mod;
	const stores = memberStores(hub, memberId);
	const agentName = memberNameOf(memberId).split(" ")[0];
	await mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: memberId, name: agentName });
	let landed = null;
	let countsAfterImport = null;
	if (withZip) {
		landed = await mod.migrationService.importWorkspace({
			actorDid: ADMIN, isAdmin: true, memberId, workspaceZip: bobbyWorkspace(),
		});
		assert.equal(landed.state, "imported");
		countsAfterImport = await keyCounts(hub, memberId);
	} else {
		await mod.memberAgentService.saveMyProfile({
			actorDid: memberId,
			keys: [{ key: "Interests", value: "Drums and late-night radio." }],
			via: "settings",
		});
	}
	// Per-topic curation state rides the topic record (PORCH-178) and the
	// curation-role entries ride the memory stream — seeded through the
	// runtime stores directly (the topics gather by drift, never member ask,
	// so a curation state needs a topic of record to exist first).
	await stores.topics.set("topic:t-curation", {
		id: "t-curation",
		title: "Weekend plans",
		summary: "A curated topic of record.",
		keepInMemory: true,
		keepInMemoryManuallySet: true,
		at: EARLY_NOW(),
	});
	await stores.memory.set("entry:m-curation", { role: "curation", text: "member remembered weekend plans", topic: "t-curation", at: EARLY_NOW() });
	await stores.facts.set("fact:sister-birthday", { key: "sister-birthday", value: "December 22", at: EARLY_NOW() });
	await stores.facts.set("fact:alarm-code", { key: "alarm-code", value: "1873", at: EARLY_NOW() });
	await stores.notes.set("note:weekend:n-1", { id: "n-1", topic: "weekend", text: "Sleep in on Sundays.", at: EARLY_NOW() });
	await stores.keyset.set("key:home-token", { name: "home-token", value: "s3cr3t", at: EARLY_NOW() });
	await stores.memory.set("entry:m-seed", { role: "user", text: "A seeded conversation turn of record.", topic: "weekend", at: EARLY_NOW() });
	await stores.sessions.set("session:s-live", { id: "s-live", label: "A live session", createdAt: EARLY_NOW(), updatedAt: EARLY_NOW(), activeTopic: "weekend" });
	await mod.backboneService.createTodo({ memberId, title: "Water the planters", scope: "cross-session" });
	await mod.backboneService.createGoal({ memberId, objective: "Keep the garden alive", completionCondition: "Planters watered daily", scope: "cross-session" });
	await mod.skillsService.create({ memberId, name: "cooking", description: "Cook a family dinner.", whenToUse: "When dinner needs planning.", instructions: "Pick a dish, list the steps." });
	await mod.memberProjectsService.create({ memberId, name: "Garden log" });
	await mod.jobsSurface.engine.createJob({
		ownerId: memberId,
		title: "Trash night",
		instructions: "Remind the household to take out the trash.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "Take out the trash." } },
		schedule: { class: "weekly", weekday: 4, time: "18:00" },
	});
	await mod.jobsSurface.engine.createJob({
		ownerId: memberId,
		title: "Weekly garden check",
		instructions: "Ask about the planters.",
		kind: "scheduled",
		action: { type: "reminder", payload: { message: "How are the planters?" } },
		schedule: { class: "weekly", weekday: 6, time: "09:00" },
	});
	if (!withZip) {
		await mod.workspaceService.write(memberId, { path: "jake/journal.txt", content: "A journal entry of record.", via: "seed" });
	} else {
		await mod.workspaceService.write(memberId, { path: "pepper-notes/plan.txt", content: "The garden plan of record.", via: "seed" });
		await mod.workspaceService.write(memberId, { path: "readme.md", content: "A top-level workspace file.", via: "seed" });
	}
	return { agentName, landed, countsAfterImport };
}

test("the workflow of record: migrate → inspect → reset → migrate again (ac-1, ac-2, ac-3)", async () => {
	const hub = resetHub();
	const mod = hub.mod;

	// The second member's state exists BEFORE the import — the isolation
	// proof compares it byte-for-byte through the whole run.
	await seedMemberState(hub, OTHER);
	const otherBefore = await captureMemberState(hub, OTHER);

	const seeded = await seedMemberState(hub, MEMBER, { withZip: true });
	const memberAgentBefore = await mod.memberAgentService.forMember(MEMBER);
	assert.ok(memberAgentBefore, "the member agent entity of record exists");

	// inspect: every store of the clear list holds member-owned state.
	const zipKeyCounts = await keyCounts(hub, MEMBER);
	assert.ok(zipKeyCounts.sessions > 0, "the landing produced sessions");
	assert.ok(zipKeyCounts.topics > 0, "the landing produced topics with curation state");
	assert.ok(zipKeyCounts.memory > 0, "the landing produced memory entries");
	assert.ok(zipKeyCounts.soul > 0, "the persona conversion landed the soul doc and versioned instances");
	const migrated = (await resetCollections(hub).migrations.find({ memberId: MEMBER }));
	assert.equal(migrated.length, 1, "the migration row of record exists");
	const skillsBefore = (await resetCollections(hub).skills.find({ memberId: MEMBER })).length;
	assert.ok(skillsBefore > 0, "the skill library holds the converted skill");
	const jobsBefore = await mod.jobsSurface.engine.listJobs(MEMBER);
	assert.equal(jobsBefore.length, 2, "the member-agent's jobs exist (converted-cron stand-ins included)");
	const workspaceBefore = await mod.workspaceService.list(MEMBER);
	assert.ok(workspaceBefore.files.length >= 2, "workspace file material exists");
	const preScope = await keyCounts(hub, MEMBER);
	const kvBefore = (await hub.backend.list(`member:${MEMBER}:`)).length;
	assert.ok(kvBefore > 0, "the runtime namespace holds pre-run keys");
	const todosBefore = (await resetCollections(hub).todos.find({ memberId: MEMBER })).length;
	const goalsBefore = (await resetCollections(hub).goals.find({ memberId: MEMBER })).length;
	const projectsBefore = (await resetCollections(hub).projects.find({ memberId: MEMBER })).length;
	const auditBefore = jsonStable(await hub.store.collection("agent_audit").find({}));
	assert.ok(auditBefore.length > 0, "the audit history holds pre-run rows");

	// reset: the one-time run.
	const run = await runReset(hub, MEMBER, memberAgentBefore.name);
	console.error("DBG-ws before=[" + workspaceBefore.files.map((f) => f.path).join(", ") + "] cleared=" + run.cleared.workspaceFiles);

	// ac-1: the per-store cleared counts ride the result AND the audit row.
	assert.equal(run.cleared.skills, skillsBefore);
	assert.equal(run.cleared.todos, todosBefore);
	assert.equal(run.cleared.goals, goalsBefore);
	assert.equal(run.cleared.projects, projectsBefore);
	assert.equal(run.cleared.migrations, migrated.length);
	assert.equal(run.cleared.jobs, jobsBefore.length);
	assert.equal(run.cleared.workspaceFiles, workspaceBefore.files.length);
	assert.equal(run.cleared.kvpKeys, true);
	assert.ok(run.cleared.importantInfo >= 2, "the important-info entries cleared (facts scope)");
	assert.ok(run.cleared.personaInstances >= 1, "the versioned persona instances cleared (soul scope)");
	assert.equal(run.cleared.conversations, (preScope.sessions ?? 0) + (preScope.topics ?? 0) + (preScope.memory ?? 0), "sessions, topics, messages, and the curation material all cleared");

	// Post-reset reads prove zero on every store.
	assert.equal((await hub.backend.list(`member:${MEMBER}:`)).length, 0, "the runtime namespace is empty");
	for (const [name, collection] of Object.entries(resetCollections(hub))) {
		assert.equal((await collection.find({ memberId: MEMBER })).length, 0, `${name} holds zero rows for the member`);
	}
	assert.deepEqual(await mod.jobsSurface.engine.listJobs(MEMBER), [], "the member-agent's jobs are gone");
	assert.deepEqual((await mod.workspaceService.list(MEMBER)).files, [], "the workspace holds no file material");
	assert.deepEqual(await keyCounts(hub, MEMBER), {}, "every scope cleared");
	assert.equal(Object.values(run.cleared.runtimeStores).reduce((sum, count) => sum + count, 0), kvBefore, "every runtime key cleared, counted per store");

	// The one summary audit row: actor, member, per-store counts — resolved
	// names, never DIDs, and the pre-run audit history intact.
	const auditAfter = jsonStable(await hub.store.collection("agent_audit").find({}));
	for (const row of auditBefore) {
		assert.ok(auditAfter.some((candidate) => candidate._id === row._id && JSON.stringify(candidate.detail) === JSON.stringify(row.detail)), "every pre-run audit row persists intact");
	}
	const resetRows = auditAfter.filter((row) => row.type === "member-agent-full-reset");
	assert.equal(resetRows.length, 1, "the run lands exactly ONE summary audit row");
	const detail = JSON.stringify(resetRows[0].detail);
	assert.ok(detail.includes("Bobby Bones"), "the row names the member");
	assert.ok(detail.includes("Brian Noah"), "the row names the actor");
	assert.ok(detail.includes("Bobby"), "the row names the member's agent");
	assert.ok(!detail.includes("did:porch"), "resolved names, never DIDs");
	assert.equal(resetRows[0].detail.counts.skills, skillsBefore, "the per-store counts carry the skills count");
	assert.equal(resetRows[0].detail.counts.migrations, migrated.length, "the per-store counts carry the migration count");
	// New rows this run produced are member-scoped only (workspace-delete
	// attribution, the profile restore, the summary row) — never OTHER.
	for (const row of auditAfter.filter((candidate) => !auditBefore.some((row2) => row2._id === candidate._id))) {
		assert.notEqual(row.actorIdentityRef, OTHER, "no new audit row attributes the second member");
		if (row.type === "workspace-delete") {
			assert.equal(row.actorIdentityRef, MEMBER, "workspace deletions attribute to the wiped member only");
		}
	}

	// ac-2: what persists — the agent entity (with cleared KVP arrays), the
	// second member's stores byte-identical.
	const entityAfter = await mod.memberAgentService.forMember(MEMBER);
	assert.ok(entityAfter, "the agent entity persists");
	assert.equal(entityAfter.name, memberAgentBefore.name, "the entity's name persists");
	assert.deepEqual(entityAfter.personalityKeys, [], "the agent-profile KVP array cleared");
	assert.deepEqual(entityAfter.profileKeys, [], "the member-profile KVP array cleared");
	const otherAfter = await captureMemberState(hub, OTHER);
	assert.deepEqual(otherAfter, otherBefore, "the second member's stores are byte-identical through the run");

	// ac-3: the SAME zip re-imports fresh from zero — the wizard's one run,
	// stage-reported, no already-migrated refusal, no duplicates.
	const reimported = await mod.migrationService.importWorkspace({
		actorDid: ADMIN, isAdmin: true, memberId: MEMBER, workspaceZip: bobbyWorkspace(),
	});
	assert.equal(reimported.state, "imported", "the same zip lands fresh — the refusal does not fire");
	const stages = hub.stageEvents.filter((event) => event.type === "migration.stage");
	// The stage envelopes above also carry the FIRST import; the re-import
	// rides the same one-run reporting from zero — its envelopes, from its
	// own upload start to its landing completion (PORCH-287: the
	// analyze-and-land phase reports its live sub-steps between start and
	// completion).
	const rerunStart = stages.map((event) => `${event.phase}:${event.state}`).lastIndexOf("upload-and-detect:started");
	const rerun = stages.slice(rerunStart);
	assert.equal(rerun[0].phase, "upload-and-detect");
	assert.equal(rerun[0].state, "started");
	console.error("DBG-rerun", rerun.map((e) => `${e.phase}:${e.state}:${e.detail?.step ?? ""}`).join(" | "));
	assert.equal(rerun[1].phase, "upload-and-detect");
	assert.equal(rerun[1].state, "complete");
	assert.equal(rerun[2].phase, "map");
	assert.equal(rerun[2].state, "started", JSON.stringify(rerun.map((e) => `${e.phase}:${e.state}:${e.detail?.step ?? ""}`)));
	assert.equal(rerun[3].phase, "map");
	assert.equal(rerun[3].state, "complete");
	assert.equal(rerun[rerun.length - 1].phase, "analyze-and-land");
	assert.equal(rerun[rerun.length - 1].state, "complete", "the wizard's stage reporting rides the same one run on empty stores");
	assert.ok(rerun.slice(4, -1).every((event) => event.phase === "analyze-and-land" && event.state === "started"), "the landing works through its reported sub-steps");
	// The re-landing's counts equal the FIRST landing's counts — same
	// admission filters, conversion laws, and one-time-artifact laws, from
	// zero, nothing duplicated.
	const firstCounts = seeded.landed.counts;
	assert.deepEqual(
		{
			sessions: reimported.counts.sessions,
			topics: reimported.counts.topics,
			entries: reimported.counts.entries,
			skills: reimported.counts.skills,
			personaKeys: reimported.counts.personaKeys,
			profileKeys: reimported.counts.profileKeys,
		},
		{
			sessions: firstCounts.sessions,
			topics: firstCounts.topics,
			entries: firstCounts.entries,
			skills: firstCounts.skills,
			personaKeys: firstCounts.personaKeys,
			profileKeys: firstCounts.profileKeys,
		},
		"the re-landing holds exactly a first landing's counts",
	);
	assert.deepEqual(await keyCounts(hub, MEMBER), seeded.countsAfterImport, "the re-landing holds exactly the first landing's per-scope counts — nothing duplicated");
	const skillsAfter = (await resetCollections(hub).skills.find({ memberId: MEMBER })).length;
	assert.equal(skillsAfter, skillsBefore, "the skills library re-lands, never duplicates");
	const entityReimported = await mod.memberAgentService.forMember(MEMBER);
	assert.ok((entityReimported.profileKeys ?? []).length > 0, "the persona conversion lands onto the cleared empty arrays");
	assert.deepEqual(await captureMemberState(hub, OTHER), otherBefore, "the second member stays byte-identical through the re-import too");
});

test("a member without an agent resets clean (the one-time run never requires a re-created entity)", async () => {
	const hub = resetHub();
	await seedMemberState(hub, OTHER);
	const otherBefore = await captureMemberState(hub, OTHER);
	const entity = await hub.mod.memberAgentService.forMember(MEMBER);
	assert.equal(entity, null, "no agent entity exists for the member");
	const run = await runReset(hub, MEMBER, null);
	assert.equal(run.cleared.kvpKeys, false, "the KVP clear skips — there is no entity of record");
	assert.equal((await hub.backend.list(`member:${MEMBER}:`)).length, 0);
	assert.deepEqual(await captureMemberState(hub, OTHER), otherBefore, "the second member's stores stay byte-identical");
});

test("the one-time shape: no reset affordance exists in the product paths (ac-4, module-side source pins)", async () => {
	// The agent module's routes carry no reset path; the run's only home is
	// the verification helper under test/.
	const here = dirname(fileURLToPath(import.meta.url));
	const routesSource = readFileSync(join(here, "../src/routes.js"), "utf8");
	assert.ok(!/reset/i.test(routesSource), "no reset route exists anywhere in the agent module's REST surface");
	const srcRoot = join(here, "../src");
	const offenders = [];
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (/\.(js|ts)$/.test(entry.name)) {
				const source = readFileSync(full, "utf8");
				if (source.includes("fullAgentReset") || source.includes("member-agent-full-reset")) offenders.push(relative(srcRoot, full));
			}
		}
	};
	walk(srcRoot);
	assert.deepEqual(offenders, [], "no module source owns or references the reset action — the run is verification tooling only");
});
