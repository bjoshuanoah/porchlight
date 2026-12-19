// PORCH-267: the migration's memory and crons conversions — the
// MEMORY.md-class material converting into the member agent's
// important-info store as verbatim entries (bracket tags and the
// consolidation digest tail stripped), and the member-authored crons
// converting one job each through the ONE shared jobs engine's own
// creation path (PORCH-I-014) with structured schedule specs, the source
// timezone preserved, and nothing firing at landing. Covered here, per
// the spec of record:
//   - ac-1: verbatim entries with residue stripped, no schedule/job/
//     reminder written from content, the honest zero on a memory-free
//     workspace, the ledger recording counts and labels;
//   - ac-2: one job per member-authored cron through the engine's own
//     create path, structured {tz, spec, nextRunAt} matching the source
//     schedule, instruction material verbatim, nothing fired, jobs
//     recorded on the landing;
//   - ac-3: the dream class excluded with its reason of record ("no
//     dream job — no need") and the machinery crons excluded as
//     machinery, neither adopted anywhere;
//   - ac-4: migration-attributed audit rows with resolved names, a
//     conversion refusing rolls the whole import back (nothing half-
//     converted), a retry lands in place exactly once;
//   - ac-5: the landing detail carries both conversions (count + labels,
//     count + titles) with the exclusions on the flagged ledger.

import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";

import { MapBackend } from "@porchlight/agent-runtime";
import { JobEngineService, JobsAuditService } from "@porchlight/jobs";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { ingestWorkspaceZip } from "../src/services/workspace-ingestion.js";
import { composeJobsFromWorkspace } from "../src/services/migration-composition.js";

const roots = [];
function freshRoot() {
  const root = mkdtempSync(join(tmpdir(), "porch-mig-conv-"));
  roots.push(root);
  return root;
}

const MEMBER = "did:porch:alice";
const ADMIN = "did:porch:admin";

const SOUL_MD = `# Soul\n\nI am Pepper, the Parker family agent.\n\n- Never share the family's private information without their permission.\n- Dry one-liners are welcome.\n`;
const USER_MD = `# User\n\nSarah runs the porch garden and keeps night hours.\n`;

const MEMORY_MD = [
  "# Facts",
  "",
  "- [permanent] sister's birthday: Dec 24",
  "- [durable] nov2026 decision: keep the porch gate latched",
  "- [skip] temp note about the planter",
  "",
  "# Todos",
  "",
  "- replace the porch bulb",
  "",
  "# Conversation History",
  "",
  "- [consolidated] the old machinery's digest tail never converts",
].join("\n");

/** The member-authored crons: the dream class, the machinery cron, one clean weekly job, one unmappable shape. */
const CRONS = [
  { name: "Dream", cron: "0 3 * * *", prompt: "the old agent's dream routine" },
  { name: "Memory Consolidation", cron: "0 4 * * *", prompt: "consolidate the journal" },
  { name: "Water the planter", cron: "0 9 * * 1", prompt: "Water the planter and report back.", tz: "America/Chicago" },
  { name: "Digest check", cron: "0 12 15 * *", prompt: "check the 15th" },
];

/** A nanobot-class workspace carrying memory material, member crons, and persona material. */
function conversionWorkspace({ memory = MEMORY_MD, crons = CRONS, crontab = null } = {}) {
  const zip = new AdmZip();
  zip.addFile("pepper/config.json", Buffer.from(JSON.stringify({ agents: { defaults: { model: "local" } } })));
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  if (crons) zip.addFile("pepper/crons.json", Buffer.from(JSON.stringify({ crons })));
  if (memory) zip.addFile("pepper/workspace/MEMORY.md", Buffer.from(memory));
  if (crontab) zip.addFile("pepper/crontab", Buffer.from(crontab));
  zip.addFile("pepper/workspace/SOUL.md", Buffer.from(SOUL_MD));
  zip.addFile("pepper/workspace/USER.md", Buffer.from(USER_MD));
  zip.addFile("pepper/workspace/memory/history.jsonl", Buffer.from(`${JSON.stringify({ content: "- Likes gardening", timestamp: "2026-12-16 10:00" })}\n`));
  zip.addFile("pepper/sessions/09d0653e/main.jsonl", Buffer.from([
    JSON.stringify({ _type: "metadata", key: "web:main.jsonl", created_at: "2026-12-16T10:00:00.000Z" }),
    JSON.stringify({ role: "user", content: "water the planter notes", timestamp: "2026-12-16T10:00:01.000Z" }),
    JSON.stringify({ role: "assistant", content: "The planter notes are ready.", timestamp: "2026-12-16T10:00:02.000Z" }),
  ].join("\n") + "\n"));
  return zip.toBuffer();
}

/** A minimal deterministic CollectionLike (the jobs engine's contract) — one collection per use. */
function fakeCollection() {
  const rows = [];
  return {
    rows,
    async insertOne(row) { rows.push(structuredClone(row)); return { acknowledged: true }; },
    async find(filter = {}) {
      const entries = Object.entries(filter);
      return rows.filter((row) => entries.every(([key, value]) => row[key] === value)).map((row) => structuredClone(row));
    },
    async findOne(filter = {}) {
      const found = await this.find(filter);
      return found[0] ?? null;
    },
    async updateOne(_filter, _update) { return { matchedCount: 1, modifiedCount: 1 }; },
    async updateMany() { return { matchedCount: 0, modifiedCount: 0 }; },
    async deleteOne(filter) {
      const entries = Object.entries(filter);
      const index = rows.findIndex((row) => entries.every(([key, value]) => row[key] === value));
      if (index === -1) return { deletedCount: 0 };
      rows.splice(index, 1);
      return { deletedCount: 1 };
    },
    async countDocuments() { return rows.length; },
  };
}

/** The REAL jobs engine of record over fresh fakes — the creation path the conversion must ride. */
function realJobsEngine({ gates = null } = {}) {
  const jobs = fakeCollection();
  const runs = fakeCollection();
  const audit = new JobsAuditService(fakeCollection());
  const engine = new JobEngineService({
    jobs,
    runs,
    audit,
    gates: gates ?? { enabled: async (key) => key === "jobs" },
    fire: null,
    emit: null,
    delivery: null,
  });
  return { engine, jobs, runs, audit };
}

const factRowsOf = async (migrationBackend, memberId) =>
  (await migrationBackend.list(`member:${memberId}:facts:fact:`)).map((row) => row.value);

/** The migration backend is the facts store's own seam (the hub injects the one member kv plane). */
function conversionHub({ factsBackend, jobsResult, memberName = null } = {}) {
  return makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    workspaceRoot: freshRoot(),
    migrationBackend: factsBackend,
    ...(memberName ? { memberNames: async (dids) => ((dids ?? []).includes(MEMBER) ? [{ did: MEMBER, displayName: memberName }] : []) } : {}),
    conversationEmit: () => {},
    jobs: jobsResult ? { engine: jobsResult.engine } : null,
  });
}

test("ac-1/ac-2/ac-5: memory converts to verbatim important-info entries and member crons land one job each through the engine's own creation path, with the dream and machinery exclusions on the flagged ledger", async () => {
  const jobsResult = realJobsEngine();
  const factsBackend = new MapBackend();
  const hub = conversionHub({ factsBackend, jobsResult, memberName: "Alice Parker" });
  const { engine, jobs, runs } = jobsResult;
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });

  const artifact = ingestWorkspaceZip(conversionWorkspace(), { memberId: MEMBER });
  // The ingestion head's own conversion of record: four memory entries,
  // two clean member crons converted, two exclusions, one unmappable flag.
  assert.deepEqual(artifact.importantInfo.map((row) => [row.label, row.value]), [
    ["sister's birthday", "Dec 24"],
    ["nov2026 decision", "keep the porch gate latched"],
    ["temp note about the planter", "temp note about the planter"],
    ["replace the porch bulb", "replace the porch bulb"],
  ], "the memory material lands as verbatim entries with the bracket tags stripped");
  assert.equal(artifact.cronJobs?.length, 1, "the one clean member cron converts (dream and machinery excluded, the calendar-day shape flagged)");
  assert.ok(artifact.importantInfo.every((row) => !/\[(?:permanent|durable|skip)\]/.test(row.value + row.label)), "no bracket tag rides an entry");
  assert.equal(artifact.cronExclusions?.length, 2, "the dream and machinery exclusions carry");

  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");

  // ac-1: the important-info entries in the member agent's facts store,
  // verbatim, no schedule/job/reminder written from content.
  const facts = await factRowsOf(factsBackend, MEMBER);
  assert.deepEqual(facts.map((row) => row.key).sort(), [
    "nov2026 decision", "replace the porch bulb", "sister's birthday", "temp note about the planter",
  ]);
  assert.equal(facts.find((row) => row.key === "sister's birthday")?.value, "Dec 24", "the entry's own material rides verbatim");
  assert.ok(facts.every((row) => row.addedBy === "migration"), "every converted entry carries the migration's attribution of record (PORCH-268)");
  assert.equal(landed.counts.importantInfo, 4, "the conversion's count rides");
  assert.deepEqual(landed.detail.landing.importantInfo.labels, [
    "sister's birthday", "nov2026 decision", "temp note about the planter", "replace the porch bulb",
  ], "the ledger carries the labels of record");

  // ac-2: one job per member-authored cron through the engine's own
  // creation path — structured spec, tz preserved, nextRunAt by the
  // engine's own rules, instruction material verbatim, nothing fired.
  const jobRows = jobs.rows.filter((row) => row.ownerId === MEMBER);
  assert.equal(jobRows.length, 1, "one job landed for the one clean cron");
  const [job] = jobRows;
  assert.equal(job.title, "Water the planter", "the source title becomes the job title");
  assert.equal(job.instructions, "Water the planter and report back.", "the instruction material rides verbatim");
  assert.equal(job.schedule.tz, "America/Chicago", "the source timezone is preserved");
  assert.deepEqual({ class: job.schedule.spec.class, weekday: job.schedule.spec.weekday, time: job.schedule.spec.time }, { class: "weekly", weekday: 1, time: "09:00" }, "the structured spec matches the source cron");
  assert.ok(typeof job.schedule.nextRunAt === "string" && !Number.isNaN(Date.parse(job.schedule.nextRunAt)), "nextRunAt materialized by the engine's own rules");
  assert.equal(jobs.rows.length, 1, "no job rides for the dream class or the machinery cron");
  assert.equal(runs.rows.length, 0, "nothing fired at landing");
  assert.equal(landed.counts.jobs, 1, "the landed jobs count rides");
  assert.deepEqual(landed.detail.landing.jobs, { count: 1, titles: ["Water the planter"] }, "the ledger carries the landed jobs");

  // ac-3: the exclusions ride the flagged ledger with their reasons.
  const flags = landed.detail.flags ?? [];
  assert.deepEqual(flags.filter((row) => row.class === "dream").length, 1, "the dream exclusion rides the ledger");
  assert.ok(flags.some((row) => row.class === "dream" && row.reason.includes("no dream job")), "the dream exclusion's reason of record renders");
  assert.deepEqual(flags.filter((row) => row.class === "machinery").length, 1, "the machinery cron rides the ledger as machinery");
  assert.ok(flags.some((row) => row.subject === "Digest check (0 12 15 * *)" && row.disposition === "source-shape"), "the never-guessed shape flags with its own class");
  assert.ok(!facts.some((row) => row.key === "Dream" || row.key === "Memory Consolidation"), "no excluded cron became a memory entry");

  // ac-4: the composition audit row carries migration attribution with
  // resolved names (never DIDs as rendered names) beside both conversions.
  const trail = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "member-migration-composed");
  assert.equal(trail.length, 1);
  assert.equal(trail[0].detail.memberName, "Alice Parker", "the member name resolves hub-side");
  assert.equal(trail[0].detail.agentName, "Pepper", "the agent name resolves hub-side");
  assert.deepEqual(trail[0].detail.jobs, ["Water the planter"], "the audit row names the landed jobs");
  assert.equal(trail[0].detail.jobsConverted, 1);
  const engineAudit = (await engine.audit.list({ limit: 100 })).rows.filter((row) => row.type === "job-created");
  assert.equal(engineAudit.length, 1, "the engine's own family carries the job-created row");
  assert.equal(engineAudit[0].detail.via, "migration", "the conversion's provenance rides the engine's audit");
});

test("ac-1/ac-5: a memory-free, cron-free workspace lands both conversions at the honest zero — no entries, no jobs, no invented placeholders", async () => {
  const jobsResult = realJobsEngine();
  const hub = conversionHub({ factsBackend: new MapBackend(), jobsResult });
  const { jobs } = jobsResult;
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  const artifact = ingestWorkspaceZip(conversionWorkspace({ memory: null, crons: null }), { memberId: MEMBER });
  assert.equal(artifact.importantInfo, undefined, "no memory material carries no entries — nothing invented");
  assert.equal(artifact.cronJobs, undefined, "no member crons carry no job rows");

  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.equal(landed.counts.importantInfo, 0, "the honest zero rides the counts");
  assert.equal(landed.counts.jobs, 0, "the honest zero rides the counts");
  assert.deepEqual(landed.detail.landing.importantInfo, { count: 0, labels: [] }, "the detail names the zero explicitly");
  assert.deepEqual(landed.detail.landing.jobs, { count: 0, titles: [] }, "the detail names the zero explicitly");
  assert.equal(jobs.rows.length, 0, "no job exists anywhere");
});

test("ac-2: both honest source shapes convert — a crontab-format file with its TZ line, and a structured spec object", () => {
  const { jobRows } = composeJobsFromWorkspace([], [
    { name: "pepper/crontab", text: "# the family's own crontab\nTZ=America/Chicago\n0 7 * * * open the porch shades\n30 18 * * 5 lock the gate\n" },
  ]);
  assert.equal(jobRows.length, 2, "each crontab line carries one job");
  const shades = jobRows.find((row) => row.instructions === "open the porch shades");
  assert.deepEqual(shades.spec, { class: "daily", time: "07:00" }, "the cron's time maps structurally");
  assert.equal(shades.tz, "America/Chicago", "the TZ line's zone carries to the lines below it");

  const structured = composeJobsFromWorkspace([
    { name: "agent.json", value: { scheduled: [{ title: "Garden check", prompt: "Walk the garden and report.", schedule: { spec: { class: "interval", hours: 6 } } }] } },
  ], []);
  assert.deepEqual(structured.jobRows.map((row) => ({ title: row.title, spec: row.spec })), [
    { title: "Garden check", spec: { class: "interval", hours: 6 } },
  ], "an already-structured spec passes through to the engine's grammar");
});

test("ac-3: a dream-class cron and the machinery cron become no job anywhere and are never adopted as hub machinery", () => {
  const { jobRows, exclusions } = composeJobsFromWorkspace([
    { name: "agent.json", value: { crons: [
      { name: "nightDream", cron: "30 2 * * *", prompt: "the nightmare engine" },
      { name: "memory compaction pass", cron: "0 5 * * *", prompt: "compact the memory store" },
      { name: "Front porch sweep", cron: "0 * * * *", prompt: "hourly porch check" },
    ] } },
  ], []);
  assert.equal(jobRows.filter((row) => /dream/i.test(row.title) || /compaction/i.test(row.title)).length, 0, "neither excluded class converted");
  assert.equal(jobRows.length, 1, "the member's own cron rides");
  assert.equal(exclusions.filter((row) => row.class === "dream").length, 1, "the dream class is ledger-recorded as dream");
  assert.equal(exclusions.filter((row) => row.class === "machinery").length, 1, "the machinery cron is ledger-recorded as machinery");
  assert.ok(exclusions.every((row) => row.reason && row.reason.length > 10), "every exclusion carries its reason");
});

test("ac-4: a conversion the engine refuses fails the whole import — nothing half-converted, nothing half-landed — and a retry lands cleanly exactly once", async () => {
  // The owner gate's mutable posture: the family off for the first
  // attempt, on for the retry — one hub, one member, one import at a time.
  let familyOn = true;
  const jobsResult = realJobsEngine({ gates: { enabled: async () => familyOn } });
  familyOn = false;
  const factsBackend = new MapBackend();
  const hub = conversionHub({ factsBackend, jobsResult });
  const { jobs } = jobsResult;
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });
  const first = ingestWorkspaceZip(conversionWorkspace(), { memberId: MEMBER });
  await assertDenied(
    await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: first }).catch((error) => error),
    "E_MIGRATION_FAILED",
    /jobs/,
  );
  assert.equal((await factRowsOf(factsBackend, MEMBER)).length, 0, "the important-info facts rolled back with the whole import");
  assert.equal(jobs.rows.length, 0, "no job half-landed");

  // The retry rides with the family enabled: the same workspace lands
  // cleanly, exactly once, nothing duplicated.
  familyOn = true;
  const retryArtifact = ingestWorkspaceZip(conversionWorkspace(), { memberId: MEMBER });
  const retried = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: retryArtifact });
  assert.equal(retried.state, "imported");
  const facts = await factRowsOf(factsBackend, MEMBER);
  assert.equal(facts.filter((row) => row.key === "sister's birthday").length, 1, "the retry updates the entry in place rather than duplicating");
  assert.equal(facts.length, 4, "exactly one entry per memory fact");
  assert.equal(jobs.rows.filter((row) => row.ownerId === MEMBER).length, 1, "one job, never a duplicate");

  // The one-time law: a truly already-migrated import refuses (nothing re-lands).
  await assertDenied(
    await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: ingestWorkspaceZip(conversionWorkspace(), { memberId: MEMBER }) }).catch((error) => error),
    "E_MIGRATION_ALREADY_MIGRATED",
  );
  assert.equal(jobs.rows.length, 1, "a refused re-migration creates no second job");
});

// PORCH-276 (the real-world shape the Pepper workspace's memory exposed):
// a bold-headed bullet ("- **Label** (anything): the rest…") derives its
// entry label from the bold head alone (the head is the fact's own
// naming), and a label carrying the facts store's namespace-hostile
// characters lands under a sanitized key — the entry never drops, the
// value rides verbatim, and the substitution ledger-records (never
// silent).
test("ac-1: bold-headed memory bullets label from the bold head and path-like labels land under sanitized keys with the ledger naming them", async () => {
  const hub = conversionHub({ factsBackend: new MapBackend(), jobsResult: realJobsEngine() });
  const mod = hub.mod;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });
  const memory = [
    "# Long-term Memory",
    "",
    "### Family Household Systems (active)",
    "- **Decorating Government**: Decorating Constitution delivered — five lottery zones filled in pen at a family meeting.",
    "- **Décor Draft Night Protocol** (docs/decor-draft-protocol.html/.md/.rtf/.png — delivered via WhatsApp Nov 2026): the annual draft event stands on the calendar.",
    "- plain headed item: water the planter Tuesday",
    "- Milk/eggs plan: twice a week, Tuesday run.",
    "",
    "*This file is automatically updated by nanobot when important information should be remembered.*",
  ].join("\n");
  const zip = new AdmZip();
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile("pepper/workspace/memory/memory.md", Buffer.from(memory));
  zip.addFile("pepper/workspace/SOUL.md", Buffer.from(SOUL_MD));
  zip.addFile("pepper/sessions/09d0653e/main.jsonl", Buffer.from([
    JSON.stringify({ _type: "metadata", key: "web:main.jsonl", created_at: "2026-12-16T10:00:00.000Z" }),
    JSON.stringify({ role: "user", content: "water the planter notes", timestamp: "2026-12-16T10:00:01.000Z" }),
    JSON.stringify({ role: "assistant", content: "The planter notes are ready.", timestamp: "2026-12-16T10:00:02.000Z" }),
  ].join("\n") + "\n"));
  const artifact = ingestWorkspaceZip(zip.toBuffer(), { memberId: MEMBER });
  // The bold heads name the entries; the source's bold markers and their
  // trailing detail text ride the VALUE verbatim, never the label.
  assert.deepEqual(artifact.importantInfo.map((row) => row.label), [
    "Decorating Government",
    "Décor Draft Night Protocol",
    "plain headed item",
    "Milk/eggs plan",
    // The prose tail under the section heading prose-flushes with the
    // heading as its label and the line as its own value (the parser's
    // prose law, unchanged).
    "Family Household Systems (active)",
  ]);
  assert.ok(artifact.importantInfo.find((row) => row.label === "Décor Draft Night Protocol")?.value.includes("(docs/decor-draft-protocol.html/.md/.rtf/.png"), "the bullet's own detail rides the value verbatim");

  const factsBackend = new MapBackend();
  const hub2 = conversionHub({ factsBackend, jobsResult: realJobsEngine() });
  await mod2Create(hub2.mod);
  const landed = await hub2.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  const facts = (await factsBackend.list(`member:${MEMBER}:facts:fact:`)).map((row) => row.value);
  // Path-like characters never ride a facts key; the entry landed whole.
  const decorated = facts.find((row) => row.key === "Décor Draft Night Protocol");
  assert.ok(decorated?.value.includes("(docs/decor-draft-protocol.html/.md/.rtf/.png — delivered via WhatsApp Nov 2026)"), "the entry's value rides verbatim under the head's own clean label");
  // A member label that itself carries the path-like class ("Milk/eggs
  // plan") lands under the sanitized key, its words kept.
  const grocery = facts.find((row) => row.key === "Milk·eggs plan");
  assert.ok(grocery?.key, JSON.stringify(facts.map((row) => row.key)));
  assert.ok(grocery.value.includes("twice a week, Tuesday run"), "the sanitized entry's own value rides verbatim");
  const substituted = (landed.detail.flags ?? []).filter((flag) => String(flag.subject ?? "").includes("Milk/eggs plan"));
  assert.equal(substituted.length, 1, "the sanitized-key substitution ledger-records (never silent)");
  assert.match(substituted[0].reason, /path-like characters/);
});

async function mod2Create(mod) {
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });
}
