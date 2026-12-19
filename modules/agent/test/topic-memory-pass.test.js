// PORCH-285: loop-grade topic summarization + keep-in-memory on migrated
// topics (Brian, Dec 19, 2026: "we need to use the same topic
// summarization and 'keep in memory' logic as the loop") —
//   ac-1  content summaries on every landing path (segmented, direct
//         split, date fallback, clarified retry, carried alike); no
//         summary reads as a message-count or date-only string; titles
//         carry unchanged where the fallback produced them;
//   ac-2  keepInMemory marks under the loop's rules — the loop's own
//   inference judgment (SUMMARIZER_LAW's KEEP verbatim), landed through
//   the runtime's agent curation machinery; a member's manual-set choice
//   is never overwritten afterwards (the guard's refusal trails, never
//   overrides);
//   ac-3  an oversized session runs the passes windowed — each window
//   inside the segment pass's bounded-read class; the single-pass
//   attempt stops, never summarization itself;
//   ac-4  the ledger records per session {summaries derived, topics
//   remembered, windows run} and the landing detail carries the counts
//   beside the topic counts; no pass runs without its ledger row.

import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";

import { MapBackend, TopicsStore, MemoryStream, createMemberStores, SUMMARIZER_LAW, parseTopicSummaryLines, clampSummary } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { ingestWorkspaceZip } from "../src/services/workspace-ingestion.js";
import { topicSummaryWindows, topicMemoryPrompt, composeTopicSummary, composeTopicKeep, TOPIC_SEGMENT_ENTRY_LIMIT, TOPIC_SEGMENT_CHAR_LIMIT } from "../src/services/migration-composition.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";
const MACHINERY_TOPIC = "YOU ARE RUNNING DREAM. CONSOLIDATE THE CONVERSATION HISTORY BELOW INTO CONCISE,";
const EXCHANGES = [
  "how do I fertilize the planter",
  "use the citrus feed, quarter cup, and water it Tuesday.",
  "can you add a reminder for Lily's piano recital",
  "added — Saturday at 3, at the school hall.",
  "what did we decide about the porch gate",
  "you said keep it latched after the November scare.",
  "remind me to call the dentist Monday",
  "Monday at 9, I have it.",
];

/** Member entries riding one session, every one on the machinery topic name (the single-topic blob shape). */
function blobEntries({ count = 4 } = {}) {
  const entries = [];
  for (let day = 0; day < count; day += 1) {
    for (const hour of [10, 15]) {
      entries.push({ role: "user", content: EXCHANGES[entries.length % EXCHANGES.length], topic: MACHINERY_TOPIC, timestamp: new Date(Date.UTC(2026, 9, 4, hour) + day * 6 * 86_400_000 + entries.length * 60_000).toISOString() });
      entries.push({ role: "assistant", content: EXCHANGES[entries.length % EXCHANGES.length], topic: MACHINERY_TOPIC, timestamp: new Date(Date.UTC(2026, 9, 4, hour) + day * 6 * 86_400_000 + entries.length * 60_000).toISOString() });
    }
  }
  return entries;
}

function monthsWorkspace({ messages } = {}) {
  const zip = new AdmZip();
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile("pepper/sessions.json", Buffer.from(JSON.stringify({
    sessions: [{ id: "main", label: "New conversation", messages: messages ?? blobEntries() }],
  })));
  return zip;
}

/** The fake provider of record: records every call, answers from the script. */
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

/** The summary verdict of record for one window. */
const windowVerdict = (summary, keep) => `TITLE: Placeholder Title\nSUMMARY: ${summary}\nKEEP: ${keep}`;

async function hubWithProfile(backend, root, provider) {
  const mod = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: backend,
    // PORCH-285: the SAME storage seam behind the conversation runtime —
    // the curation pass writes into the landed store, never a scratch.
    memberBackend: backend,
    workspaceRoot: root,
    inferenceProviders: { "openai-spec": provider },
  }).mod;
  const p = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "GLM cloud", providerClass: "openai-spec", modelId: "glm-5.3" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: MEMBER }, profileId: p._id });
  return mod;
}

const landedTopicRows = async (backend, memberId) =>
  (await backend.list(`member:${memberId}:topics:`)).map((row) => row.value).filter((row) => row && typeof row === "object");

const passFlags = (landed) => (landed.detail.flags ?? []).filter((flag) => flag.class === "topic-memory-pass");

// ── the pure helpers ────────────────────────────────────────────────────────

test("the windowing splits at the bounded-read caps, never empties a window, and keeps every entry", () => {
  const entries = Array.from({ length: 10 }, (v, i) => ({ text: `line ${i}`, at: "2026-10-04T10:00:00.000Z", role: i % 2 ? "assistant" : "user" }));
  const small = topicSummaryWindows(entries, { entryLimit: 4, charLimit: 10_000 });
  assert.deepEqual(small.map((window) => window.length), [4, 4, 2]);
  // The char cap splits mid-stream on the raw-text accounting of record.
  const heavy = Array.from({ length: 5 }, () => ({ text: "x".repeat(15_000), at: "2026-10-04T10:00:00.000Z", role: "user" }));
  const split = topicSummaryWindows(heavy, { entryLimit: TOPIC_SEGMENT_ENTRY_LIMIT, charLimit: TOPIC_SEGMENT_CHAR_LIMIT });
  assert.deepEqual(split.map((window) => window.length), [4, 1]);
  // A single entry over the char cap still rides (excerpted) — the window never empties.
  const single = topicSummaryWindows([{ text: "x".repeat(70_000), at: "2026-10-04T10:00:00.000Z", role: "user" }]);
  assert.equal(single.length, 1);
  assert.equal(single[0][0].text.length, 240);
});

test("the prompt composes the loop's own transcript shape — the member said / a tool answered / you answered", () => {
  const prompt = topicMemoryPrompt("Planter care", [
    { role: "user", text: "how do I fertilize the planter" },
    { role: "tool", text: "quarter cup citrus feed" },
    { role: "assistant", text: "water it Tuesday." },
  ]);
  assert.match(prompt, /^Topic name: "Planter care"\n\nTranscript:\n/);
  assert.match(prompt, /the member said: how do I fertilize the planter/);
  assert.match(prompt, /a tool answered: quarter cup citrus feed/);
  assert.match(prompt, /you answered: water it Tuesday\./);
  // One parse of record: the same three-line verdict the loop reads.
  assert.deepEqual(parseTopicSummaryLines(windowVerdict("citrus feed Tuesdays.", "yes")), { title: "Placeholder Title", summary: "citrus feed Tuesdays.", keep: true });
  assert.equal(parseTopicSummaryLines("nothing parseable"), null);
  assert.deepEqual(parseTopicSummaryLines("TITLE: only"), null);
  // The runtime's clamp law is the composition clamp: word boundary, marker.
  assert.ok(clampSummary("a".repeat(500) + " b c", 20).endsWith("…"));
});

test("the windowed verdicts compose per topic — any window's yes carries the topic, no verdict is none at all", () => {
  assert.deepEqual(composeTopicKeep([false, true, null]), { verdict: true, verdicts: 2 });
  assert.deepEqual(composeTopicKeep([false, false, null]), { verdict: false, verdicts: 2 });
  assert.deepEqual(composeTopicKeep([null, null]), { verdict: null, verdicts: 0 });
  assert.equal(composeTopicSummary(["one two.", "three four."]), "one two. three four.");
  const joined = composeTopicSummary(["a ".repeat(300).trim(), "climax"]);
  assert.ok(joined.length <= 400 && joined.endsWith("…"));
});

// ── ac-1 + ac-2 + ac-4: the segmented path ──────────────────────────────────

test("ac-1/ac-2: content summaries and keep-in-memory marks land on every derived topic, the titles carry unchanged, and the ledger records the per-session counts", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-285-seg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider([
    '[{"start": 0, "end": 7, "title": "Planter care", "summary": "Fertilizing and watering."}, {"start": 8, "end": 11, "title": "Porch gate", "summary": "Latch after dark."}, {"start": 12, "end": 15, "title": "Dentist plan", "summary": "Monday nine."}]',
    windowVerdict("They chose citrus feed and a Tuesday watering plan for the planter.", "yes"),
    windowVerdict("The gate stays latched after the November scare.", "no"),
    windowVerdict("Monday nine stands, and the dentist has the window.", "yes"),
  ]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: ingestWorkspaceZip(monthsWorkspace().toBuffer(), { memberId: MEMBER }) });
  assert.equal(landed.state, "imported");
  // One segment call + one windowed summary call per topic, every window
  // riding the loop's own law verbatim.
  assert.equal(provider.calls.length, 4);
  for (const call of provider.calls.slice(1)) {
    assert.equal(call.messages[0].role, "system");
    assert.equal(call.messages[0].content, SUMMARIZER_LAW);
    assert.match(call.messages[1].content, /^Topic name: "/);
  }
  // ac-1: every landed topic carries a CONTENT summary naming the actual
  // exchanges — never a message-count or date-only string.
  const rows = await landedTopicRows(backend, MEMBER);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => typeof row.summary === "string" && !/^\d+ messages/.test(row.summary) && !/^(January|February|March|April|May|June|July|August|September|October|November|December) \d/.test(row.summary)), rows.map((row) => row.summary).join("|"));
  // Titles carry unchanged (the pass never applies the loop's TITLE line).
  assert.deepEqual(rows.map((row) => row.title).sort(), ["Dentist plan", "Planter care", "Porch gate"]);
  assert.ok(rows.every((row) => typeof row.summarizedAt === "string"), "the summarization write rides the loop's record shape");
  // ac-2: keepInMemory set by the loop's rules, through the runtime's
  // curation machinery — the attributed record rides the member's stream.
  const byTitle = new Map(rows.map((row) => [row.title, row]));
  assert.equal(byTitle.get("Planter care").keepInMemory, true);
  assert.equal(byTitle.get("Dentist plan").keepInMemory, true);
  assert.equal(byTitle.get("Porch gate").keepInMemory, false);
  const curationRows = (await backend.list(`member:${MEMBER}:memory:`)).map((row) => row.value).filter((row) => row?.role === "curation");
  assert.ok(curationRows.some((row) => row.topic === "Planter care" && row.actor === "agent" && row.action === "remember"));
  assert.ok(curationRows.some((row) => row.topic === "Porch gate" && row.actor === "agent" && row.action === "set-down"));
  // ac-4: the per-session ledger row carries {summaries, remembered,
  // windows}; no pass ran without its ledger row.
  const passes = passFlags(landed);
  assert.equal(passes.length, 1);
  assert.equal(passes[0].summaries, 3);
  assert.equal(passes[0].remembered, 2);
  assert.equal(passes[0].windows, 3);
  // The landing detail carries the counts beside the topic counts.
  assert.equal(landed.detail.landing.topics.remembered, 2);
  assert.equal(landed.detail.landing.topics.pass.summariesDerived, 3);
  assert.equal(landed.detail.landing.topics.pass.topicsRemembered, 2);
  assert.equal(landed.detail.landing.topics.pass.windowsRun, 3);
  assert.equal(landed.detail.landing.topics.pass.summariesDerived, landed.detail.landing.topics.pass.summariesDerived);
  assert.equal(landed.detail.landing.analysis.segmented, 1, "the boundary pass still accounts its own paths");
});

// ── ac-3: the oversized session runs windowed, never skipped ────────────────

test("ac-3: an oversized single-day session still lands a content summary and a remembered mark — the passes ran windowed inside the bounded-read class", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-285-big-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // 40 heavy entries on one day: over the char cap for the segment pass's
  // single read, and over it again once windowed — two bounded windows.
  const messages = Array.from({ length: 40 }, (v, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: EXCHANGES[i % EXCHANGES.length] + " " + "x".repeat(2000),
    topic: MACHINERY_TOPIC,
    timestamp: new Date(Date.UTC(2026, 9, 4, 10, i)).toISOString(),
  }));
  const provider = scriptedProvider([windowVerdict("The whole day's exchanges condensed in window one.", "yes"), windowVerdict("The tail of the day condensed in window two.", "yes")]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);

  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: ingestWorkspaceZip(monthsWorkspace({ messages }).toBuffer(), { memberId: MEMBER }) });
  assert.equal(landed.state, "imported");
  // The oversized boundary stops the single-pass attempt (the date
  // fallback organizes), never summarization: no segment call ran.
  assert.equal(provider.calls.length, 2, "the passes ran windowed — two calls, no segment attempt");
  for (const call of provider.calls) {
    const transcript = call.messages[1].content.split("Transcript:\n")[1] ?? "";
    assert.ok(transcript.length <= TOPIC_SEGMENT_CHAR_LIMIT, "each window rode inside the bounded-read class");
  }
  const passes = passFlags(landed);
  assert.equal(passes.length, 1);
  assert.equal(passes[0].windows, 2);
  assert.equal(passes[0].summaries, 1);
  assert.equal(passes[0].remembered, 1);
  const rows = await landedTopicRows(backend, MEMBER);
  assert.equal(rows.length, 1);
  assert.match(rows[0].title, /^October 4, 2026$/, "the fallback's date title carries unchanged");
  assert.ok(rows[0].summary.includes("window one") && rows[0].summary.includes("window two"), rows[0].summary);
  assert.ok(!/^\d+ messages/.test(rows[0].summary), "the date-derived summary was superseded");
  assert.equal(rows[0].keepInMemory, true, "the oversized main session still carries a remembered state");
  assert.equal(landed.detail.landing.topics.pass.windowsRun, 2);
  assert.equal(landed.detail.landing.topics.pass.summariesDerived, 1);
});

// ── ac-2: the manual-set guard carries verbatim ─────────────────────────────

test("ac-2: the member's own manual-set choice is never overwritten by the pass — the refusal trails on the ledger as the guard working", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-285-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider([
    windowVerdict("They keep citrus feed on Tuesdays.", "yes"),
    windowVerdict("The latch question stays settled.", "no"),
  ]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);
  // A member's earlier position rides the same store: a manual keep-plus-
  // manual-set topic and a legacy member curation record both protect.
  const stores = createMemberStores({ memberId: MEMBER, backend });
  const topicsStore = new TopicsStore({ store: stores.topics });
  const memoryStore = new MemoryStream({ store: stores.memory, topics: topicsStore });
  const manual = await topicsStore.ensure("Planter care");
  await topicsStore.setFields(manual.id, { keepInMemory: true, keepInMemoryManuallySet: true });
  await memoryStore.curate({ action: "set-down", topic: "Porch gate", actor: "member", at: "2026-12-01T00:00:00.000Z" });

  const zip = new AdmZip();
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile("pepper/sessions.json", Buffer.from(JSON.stringify({
    // The entries carry the two CLEAN topic names the member already took
    // positions on — so the landed topics are exactly those the pass would
    // curate, and the guard's refusal fires on the real marks (the carry
    // law lands them unchanged; the boundary pass never renames them).
    sessions: [{ id: "main", label: "New conversation", messages: blobEntries().map((entry, index) => ({ ...entry, topic: index % 2 ? "Porch gate" : "Planter care" })) }],
  })));
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: ingestWorkspaceZip(zip.toBuffer(), { memberId: MEMBER }) });
  assert.equal(landed.state, "imported");
  const refusals = (landed.detail.flags ?? []).filter((flag) => flag.class === "curation-refused");
  assert.ok(refusals.some((flag) => flag.subject === "Planter care" && /member's own choice of record/.test(flag.reason)), JSON.stringify(refusals));
  assert.ok(refusals.some((flag) => flag.subject === "Porch gate" && /member's own curation record/.test(flag.reason)));
  // The member's choice of record holds: the manual keep stands, and the
  // legacy-protected topic keeps its member-set-down state.
  const rows = await landedTopicRows(backend, MEMBER);
  const manualRow = rows.find((row) => row.name === "Planter care");
  assert.equal(manualRow.keepInMemory, true);
  assert.equal(manualRow.keepInMemoryManuallySet, true);
  const legacyRow = rows.find((row) => row.name === "Porch gate");
  assert.equal(legacyRow.keepInMemory, false);
  assert.equal(legacyRow.keepInMemoryManuallySet, false, "the agent's write never landed — the legacy record protected it");
});

// ── ac-4: the pass is never silent — unavailable rides its ledger row ───────

test("ac-4: with no assigned profile the passes skip honestly — the ledger names it per session and the counts stay honest zeros", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-285-none-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const provider = scriptedProvider([]);
  const backend = new MapBackend();
  const mod = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: backend,
    memberBackend: backend,
    workspaceRoot: root,
    inferenceProviders: { "openai-spec": provider },
  }).mod;

  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: ingestWorkspaceZip(monthsWorkspace().toBuffer(), { memberId: MEMBER }) });
  assert.equal(landed.state, "imported");
  assert.equal(provider.calls.length, 0);
  const unavailable = (landed.detail.flags ?? []).filter((flag) => flag.class === "topic-memory-unavailable");
  assert.ok(unavailable.some((flag) => /no model profile was assigned/.test(flag.reason)), JSON.stringify(unavailable));
  assert.deepEqual([landed.detail.landing.topics.pass.summariesDerived, landed.detail.landing.topics.pass.topicsRemembered, landed.detail.landing.topics.pass.windowsRun], [0, 0, 0]);
  assert.equal(landed.detail.landing.topics.pass.unavailable, landed.detail.landing.topics.pass.sessions);
  // The landed topics keep their landed (date-derived) summaries and
  // unset marks — nothing was invented, and nothing was hidden.
  const rows = await landedTopicRows(backend, MEMBER);
  assert.ok(rows.every((row) => !row.keepInMemory && !row.keepInMemoryManuallySet), "no keep-in-memory mark landed without the pass riding");
  assert.equal(landed.detail.landing.topics.remembered, 0);
});

// ── ac-1 + ac-2 across the carried path ─────────────────────────────────────

test("ac-1/ac-2: a carried source organization gets the passes too — its topic titles and member-authored names stand while content summaries and marks land", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-285-carried-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entries = [
    ...blobEntries({ count: 2 }).slice(0, 4).map((entry) => ({ ...entry, topic: "Planter care" })),
    ...blobEntries({ count: 2 }).slice(4, 8).map((entry) => ({ ...entry, topic: "Porch gate" })),
  ];
  const provider = scriptedProvider([
    windowVerdict("They set the citrus feeding plan.", "yes"),
    windowVerdict("The latch question stays settled.", "no"),
  ]);
  const backend = new MapBackend();
  const mod = await hubWithProfile(backend, root, provider);
  const zip = new AdmZip();
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile("pepper/sessions.json", Buffer.from(JSON.stringify({
    sessions: [{ id: "main", label: "Home planning", messages: entries }],
  })));
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: ingestWorkspaceZip(zip.toBuffer(), { memberId: MEMBER }) });
  assert.equal(landed.state, "imported");
  assert.equal(landed.detail.landing.analysis, null, "the carried organization needed no boundary pass");
  const rows = await landedTopicRows(backend, MEMBER);
  assert.equal(rows.length, 2);
  // The carried topic names stand unchanged (the carried organization's
  // own names), and the pass never renamed or retitled them: the topics
  // keep the landed history's content-derived titles, never a date, a
  // message count, or "new conversation".
  assert.deepEqual(rows.map((row) => row.name).sort(), ["Planter care", "Porch gate"], "the carried names stand unchanged");
  assert.ok(rows.every((row) => !/^(?:January|February|March|April|May|June|July|August|September|October|November|December) \d/.test(row.title ?? "") && !/new conversation/i.test(row.title ?? "") && !/^\d+ messages/.test(row.title ?? "")), rows.map((row) => row.title).join("|"));
  assert.ok(rows.every((row) => typeof row.summary === "string" && !/^\d+ messages/.test(row.summary)), "the summaries were re-derived from the exchanges");
  assert.ok(rows.some((row) => row.summary.includes("citrus feeding plan")), "the first topic's windowed summary stands");
  assert.ok(rows.some((row) => row.summary.includes("latch question")), "the second topic's windowed summary stands");
  assert.equal(provider.calls.length, 2, "the summarization pass ran per landed topic");
  const passes = passFlags(landed);
  assert.equal(passes.length, 1);
  assert.deepEqual([passes[0].summaries, passes[0].remembered, passes[0].windows], [2, 1, 2]);
  assert.equal(landed.detail.landing.topics.remembered, 1);
});
