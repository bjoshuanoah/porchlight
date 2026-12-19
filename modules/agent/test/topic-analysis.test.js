// PORCH-276: the migration's topic and drift analysis at landing — the
// shape-aware pass over the cleaned landed history (the exclusion already
// ran at the ingestion head, the ruled composition order) and the
// shape-aware fallback of record (Brian, Dec 18, 2026):
//   ac-2  analysis and naming run over the CLEANED history; no topic name,
//         title, summary, or conversation name carries machinery text;
//   ac-3  a months-long session splits into multiple topics with real
//         titles and summaries and drift boundaries; no landed session is
//         an undifferentiated blob;
//   ac-5  the fallback resolution is shape-aware in the ruled order: a
//         multi-day session splits via date directly (no LLM retry); a
//         one-date session receives exactly ONE clarified retry before
//         the date-driven fallback end-state; fallback titles and
//         summaries derive from dates; every path walked rides the
//         ledger with its failure class and the affected session; a
//         session whose analysis succeeds keeps content-derived topics.

import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { ingestWorkspaceZip } from "../src/services/workspace-ingestion.js";
import { parseTopicSegments, dateTopicSegments, topicAnalysisRead, TOPIC_SEGMENT_ENTRY_LIMIT } from "../src/services/migration-composition.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";

/** The exhibit of record: the source runtime's machinery prompt as the main session's sole topic name. */
const MACHINERY_TOPIC = "YOU ARE RUNNING DREAM. CONSOLIDATE THE CONVERSATION HISTORY BELOW INTO CONCISE,";

/** A plain member-authored exchange line (never machinery vocabulary). */
const EXCHANGES = [
  "how do I fertilize the planter",
  "use the citrus feed, quarter cup, and water it Tuesday.",
  "can you add a reminder for Lily's piano recital",
  "added — Saturday at 3, at the school hall.",
  "what did we decide about the porch gate",
  "you said keep it latched after the November scare.",
  "remind me to call the dentist Monday",
  "Monday at 9, I have it.",
  "the recital ran long, can you move dinner",
  "moved dinner to 7 — you are back by then.",
  "order more mulch for the flower bed",
  "ordered — it arrives Thursday.",
  "what movies did we queue for the weekend",
  "two: the detective one and the garden series finale.",
];

/** Months-spanning member entries, all riding the machinery topic name (the exhibit's single-topic blob shape). */
function monthEntries({ count = 16, hoursOfDay = [10, 15], dayStep = 9 } = {}) {
  const entries = [];
  for (let day = 0; day < count; day += 1) {
    for (const hour of hoursOfDay) {
      entries.push({ role: "user", content: EXCHANGES[(entries.length) % EXCHANGES.length], topic: MACHINERY_TOPIC, timestamp: new Date(Date.UTC(2026, 9, 4, hour) + day * dayStep * 86_400_000 + entries.length * 60_000).toISOString() });
      entries.push({ role: "assistant", content: EXCHANGES[(entries.length) % EXCHANGES.length], topic: MACHINERY_TOPIC, timestamp: new Date(Date.UTC(2026, 9, 4, hour) + day * dayStep * 86_400_000 + entries.length * 60_000).toISOString() });
    }
  }
  return entries;
}

/** The nanobot-class workspace whose history carries the exhibit's machinery-titled, single-topic main session. */
function monthsWorkspace({ messages } = {}) {
  const zip = new AdmZip();
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile("pepper/sessions.json", Buffer.from(JSON.stringify({
    sessions: [{ id: "main", label: "New conversation", messages: messages ?? monthEntries() }],
  })));
  return zip;
}

/** The fake openai-spec provider of record: records every call, answers from the script. */
function scriptedProvider(script) {
  const calls = [];
  return {
    calls,
    name: "stub",
    providerClass: "openai-spec",
    async complete(request) {
      const index = calls.length;
      calls.push(request);
      return { text: script[index] ?? "" };
    },
  };
}

/** The hub with the member's assigned profile over the scripted provider — the ONE resolution chain the pass rides. */
async function hubWithProfile(backend, root, provider) {
  const mod = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: backend,
    workspaceRoot: root,
    inferenceProviders: { "openai-spec": provider },
  }).mod;
  const p = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "GLM cloud", providerClass: "openai-spec", modelId: "glm-5.3" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: MEMBER }, profileId: p._id });
  return mod;
}

const landedTopicRows = async (backend, memberId) =>
  (await backend.list(`member:${memberId}:topics:`)).map((row) => row.value).filter((row) => row && typeof row === "object");

/** The one prompt text of a recorded pass call — the seam composes the member's message into a content-parts array. */
/**
 * PORCH-285: the memory pass rides the same seam beside these tests' own
 * boundary calls — the two are told apart by their first message (the
 * boundary calls open with the segment prompt; the memory pass opens with
 * the runtime's SUMMARIZER_LAW system message).
 */
const segmentCallsOf = (calls) => calls.filter((call) => /You organize a family member's/.test(promptTextOf(call)));

const promptTextOf = (call) => {
  const content = call?.messages?.[0]?.content;
  return Array.isArray(content) ? content.join("\n") : String(content ?? "");
};

// ── the pure helpers ────────────────────────────────────────────────────────

test("the verdict parser salvages the JSON segments, drops machinery-titled rows, and repairs full contiguous coverage", () => {
  const segments = parseTopicSegments(
    '```json\n[{"start": 0, "end": 3, "title": "Planter care", "summary": "Fertilizer and watering."}, {"start": 4, "end": 7, "title": "Porch lights", "summary": "Lights at night."}]\n```',
    8,
    () => false,
  );
  assert.deepEqual(segments, [
    { start: 0, end: 3, title: "Planter care", summary: "Fertilizer and watering." },
    { start: 4, end: 7, title: "Porch lights", summary: "Lights at night." },
  ]);
  // A machinery-titled row drops (no machinery text names a topic) and the
  // surviving row folds the orphaned range so coverage stays full.
  const repaired = parseTopicSegments(
    '[{"start": 0, "end": 3, "title": "YOU ARE RUNNING DREAM. CONSOLIDATE THE CONVERSATION HISTORY BELOW INTO CONCISE,", "summary": "m"}, {"start": 4, "end": 7, "title": "Porch lights", "summary": "s"}]',
    8,
    (title) => /running dream|consolidate/i.test(title),
  );
  assert.deepEqual(repaired, [{ start: 0, end: 7, title: "Porch lights", summary: "s" }]);
  assert.deepEqual(parseTopicSegments("no json here at all", 8), []);
  assert.deepEqual(parseTopicSegments("[{broken", 8), []);
  // The pass derived nothing usable → [] (the shape-aware fallback decides next).
  assert.deepEqual(parseTopicSegments('[{"start": 0, "end": 99, "title": "", "summary": "empty"}]', 8), []);
});

test("the date-driven fallback groups consecutive-day runs into date ranges and splits at gaps, with date-derived titles and summaries", () => {
  const entries = [
    { at: "2026-10-04T10:00:00.000Z" },
    { at: "2026-10-05T10:00:00.000Z" },
    { at: "2026-10-06T10:00:00.000Z" },
    { at: "2026-10-20T10:00:00.000Z" },
  ];
  assert.deepEqual(dateTopicSegments(entries), [
    { start: 0, end: 2, title: "October 4–6, 2026", summary: "3 messages from October 4–6, 2026" },
    { start: 3, end: 3, title: "October 20, 2026", summary: "1 message on October 20, 2026" },
  ]);
  const singleDate = [{ at: "2026-11-02T10:00:00.000Z" }, { at: "2026-11-02T12:00:00.000Z" }];
  assert.deepEqual(dateTopicSegments(singleDate), [
    { start: 0, end: 1, title: "November 2, 2026", summary: "2 messages on November 2, 2026" },
  ]);
});

test("the pass's bounded read returns null past the caps — the oversized class rides the date fallback", () => {
  const small = Array.from({ length: 10 }, () => ({ text: "x", at: "2026-10-04T10:00:00.000Z" }));
  assert.equal(topicAnalysisRead(small).length, 10);
  const tooMany = Array.from({ length: TOPIC_SEGMENT_ENTRY_LIMIT + 1 }, () => ({ text: "x", at: "2026-10-04T10:00:00.000Z" }));
  assert.equal(topicAnalysisRead(tooMany), null);
  const huge = Array.from({ length: 10 }, () => ({ text: "x".repeat(7000), at: "2026-10-04T10:00:00.000Z" }));
  assert.equal(topicAnalysisRead(huge), null);
});

// ── the ingestion head's topic-name hygiene ─────────────────────────────────

test("the artifact's topic rows never carry the machinery topic name — the group's own member content names it", () => {
  const artifact = ingestWorkspaceZip(monthsWorkspace().toBuffer(), { memberId: MEMBER });
  assert.ok(artifact.topics.length >= 1);
  for (const topic of artifact.topics) {
    assert.ok(!/running|dream|consolidate/i.test(topic.name), topic.name);
    assert.ok(!/new conversation/i.test(topic.name), topic.name);
  }
  assert.ok(artifact.memory.entries.every((entry) => !/RUNNING|CONSOLIDATE/i.test(entry.topic)));
});

// ── ac-3: the months-long session splits into content-derived topics ────────

test("ac-3/ac-2: the single machinery-titled months session lands multiple content-derived topics, and no machinery text rides any landed state", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-276-seg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider([
    '[{"start": 0, "end": 15, "title": "Planter care", "summary": "Fertilizing and watering the planter."}, {"start": 16, "end": 20, "title": "Porch gate", "summary": "Keeping the porch gate latched."}, {"start": 21, "end": 27, "title": "Piano recital plans", "summary": "Reminder for the recital and dinner timing."}]',
  ]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const artifact = ingestWorkspaceZip(monthsWorkspace().toBuffer(), { memberId: MEMBER });
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");

  // The main session carries multiple topics with real titles and
  // summaries and drift boundaries — never one blob.
  assert.equal(segmentCallsOf(provider.calls).length, 1, "the segment pass rode the assigned profile exactly once for the session");
  assert.ok(landed.counts.topics >= 3, `expected multiple topics, got ${landed.counts.topics}`);
  const rows = await landedTopicRows(backend, MEMBER);
  assert.deepEqual(rows.filter((row) => row.title).map((row) => row.title).sort(), ["Piano recital plans", "Planter care", "Porch gate"]);
  assert.ok(rows.every((row) => typeof row.summary === "string" && row.summary.length > 0), "every segment carries a real summary");
  assert.ok(rows.some((row) => row.lastDriftVerdict === "fork"), "drift boundaries detected across the imported history");
  // ac-2: nothing machinery-titled or machinery-texted renders anywhere.
  const dump = JSON.stringify(await backend.list(`member:${MEMBER}:`)).toLowerCase();
  assert.ok(!dump.includes("running dream"), "the machinery topic recursion never lands");
  // The ledger records the path walked per session.
  const analysisFlags = (landed.detail.flags ?? []).filter((flag) => flag.class === "topics-derived");
  assert.equal(analysisFlags.length, 1);
  assert.equal(analysisFlags[0].path, "segmented");
  assert.equal(landed.detail.landing.analysis.segmented, 1);
  assert.equal(landed.detail.landing.analysis.sessions, 1);
});

// ── ac-5: the shape-aware fallback order ────────────────────────────────────

test("ac-5: a multi-day session the pass derives nothing for splits via date directly — one call, no retry, ledger records the direct split", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-276-direct-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider(["[]"]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const artifact = ingestWorkspaceZip(monthsWorkspace().toBuffer(), { memberId: MEMBER });
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.equal(segmentCallsOf(provider.calls).length, 1, "the direct split spends no clarified retry on the multi-day shape");
  // The session lands organized by date ranges: plain date titles, multiple topics, never a blob.
  assert.ok(landed.counts.topics > 3, `expected date-split topics, got ${landed.counts.topics}`);
  const rows = await landedTopicRows(backend, MEMBER);
  assert.ok(rows.every((row) => /^(?:\w+ \d+)(?:–\d+)?, \d{4}$/.test(row.title ?? "")), rows.map((row) => row.title).join("|"));
  const split = (landed.detail.flags ?? []).find((flag) => flag.path === "direct-split");
  assert.equal(split.class, "no-topics-derived");
  assert.ok(split.turns >= 30, "the ledger names the affected session's shape");
  assert.equal(landed.detail.landing.analysis.directSplit, 1);
});

test("ac-5: a one-date session the pass derives nothing for receives exactly ONE clarified retry, then lands the single date-range end-state", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-276-retry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider(["no topics", "still nothing"]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const artifact = ingestWorkspaceZip(monthsWorkspace({ messages: monthEntries({ count: 2, hoursOfDay: [9, 11, 13], dayStep: 0 }) }).toBuffer(), { memberId: MEMBER });
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  const boundaryCalls = segmentCallsOf(provider.calls);
  assert.equal(boundaryCalls.length, 2, "exactly one clarified retry (two boundary calls total)");
  assert.match(promptTextOf(boundaryCalls[1]), /A TOPIC is a stretch/, "the retry carries the clarified instructions");
  // The end-state: one date-range group with a date title, ordered and readable — never a blob.
  const rows = await landedTopicRows(backend, MEMBER);
  assert.equal(rows.length, 1);
  assert.match(rows[0].title, /^October \d+, \d{4}$/);
  const fallback = (landed.detail.flags ?? []).find((flag) => flag.path === "date-fallback");
  assert.equal(fallback.class, "no-topics-derived");
  assert.match(fallback.reason, /one clarified retry/);
  assert.equal(landed.detail.landing.analysis.dateFallback, 1);
});

test("ac-5: the clarified retry's success lands content-derived topics and the ledger records the retry path", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-276-retry-ok-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider(["", '[{"start": 0, "end": 0, "title": "Dentist reminder", "summary": "Monday nine."}]']);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const artifact = ingestWorkspaceZip(monthsWorkspace({ messages: monthEntries({ count: 2, hoursOfDay: [9, 11, 13], dayStep: 0 }) }).toBuffer(), { memberId: MEMBER });
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  const rows = await landedTopicRows(backend, MEMBER);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, "Dentist reminder");
  const retry = (landed.detail.flags ?? []).find((flag) => flag.path === "clarified-retry");
  assert.ok(retry, "the ledger records the retry path walked");
  assert.equal(retry.class, "no-topics-derived");
});

test("ac-5: no assigned profile lands no analysis calls — the date fallback keeps every session organized and the ledger names the state", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-276-unavail-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), workspaceRoot: root });

  const artifact = ingestWorkspaceZip(monthsWorkspace().toBuffer(), { memberId: MEMBER });
  const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.ok(landed.counts.topics > 3, "the months session still lands organized by date, never a blob");
  const unavailable = (landed.detail.flags ?? []).find((flag) => flag.class === "analysis-unavailable");
  assert.equal(unavailable.path, "direct-split");
  assert.match(unavailable.reason, /no model profile was assigned/);
  assert.equal(landed.detail.landing.analysis.unavailable, 1);
});

test("ac-5: an oversized session skips the pass entirely (zero calls) and lands the direct date split", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-276-oversize-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider([]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const artifact = ingestWorkspaceZip(monthsWorkspace({ messages: monthEntries({ count: 90, hoursOfDay: [10, 15] }) }).toBuffer(), { memberId: MEMBER });
  assert.ok(artifact.memory.entries.length > TOPIC_SEGMENT_ENTRY_LIMIT);
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.equal(segmentCallsOf(provider.calls).length, 0, "the oversized class never reads a dump — the single-pass attempt stops (the loop-grade memory pass still rides the date topics, windowed)");
  assert.ok(landed.counts.topics > 3, "the date split organized it");
  const oversized = (landed.detail.flags ?? []).find((flag) => flag.class === "oversized-history");
  assert.equal(oversized.path, "direct-split");
  assert.equal(landed.detail.landing.analysis.directSplit, 1);
});

// ── carried organization: the analysis-success law ──────────────────────────

test("a session whose source carried two or more topic names keeps its content-derived topics unchanged — the pass spends nothing", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-276-carried-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider([]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const messages = monthEntries({ count: 12, hoursOfDay: [10, 15] }).map((entry, index) => ({
    ...entry,
    topic: index < 8 ? "planter" : index < 16 ? "porch lights" : "gate",
  }));
  const artifact = ingestWorkspaceZip(monthsWorkspace({ messages }).toBuffer(), { memberId: MEMBER });
  const carriedNames = [...new Set(artifact.memory.entries.map((entry) => entry.topic))].sort();
  assert.deepEqual(carriedNames, ["gate", "planter", "porch lights"]);
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.equal(segmentCallsOf(provider.calls).length, 0, "a carried-organized session is already organized — no boundary pass, no retry");
  assert.deepEqual(landed.detail.landing.analysis, null, "no session needed the pass — the accounting rides the honest zero");
  assert.deepEqual([...new Set(artifact.memory.entries.map((entry) => entry.topic))].sort(), ["gate", "planter", "porch lights"]);
});

// ── the machinery screen on derived topics ──────────────────────────────────

test("a derived segment whose title carries machinery text is dropped and the coverage folds — machinery text titles no landed topic", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-276-screen-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider([
    '[{"start": 0, "end": 15, "title": "YOU are running dream consolidate", "summary": "m"}, {"start": 16, "end": 27, "title": "Porch gate", "summary": "Gate latching after the scare."}]',
  ]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const artifact = ingestWorkspaceZip(monthsWorkspace().toBuffer(), { memberId: MEMBER });
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  const dump = JSON.stringify(await backend.list(`member:${MEMBER}:`)).toLowerCase();
  assert.ok(!dump.includes("running dream"), "no machinery text rides any landed topic");
  const rows = await landedTopicRows(backend, MEMBER);
  assert.deepEqual(rows.map((row) => row.title).sort(), ["Porch gate"], "the surviving segment's fold covers the whole conversation");
});
