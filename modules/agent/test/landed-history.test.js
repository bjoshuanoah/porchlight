// PORCH-263: the landed-history composition (Brian, Dec 18, 2026) — the
// ingestion head's three rulings over the one import:
//   ac-1  source-runtime machinery never lands: consolidation prompts and
//         outputs, system/meta scaffolding, tool-internal meta turns are
//         excluded at the head and counted by class on the migration row's
//         detail (never silent); member-authored exchanges land intact
//         with order preserved.
//   ac-2  a session with no member-authored exchange after the exclusion
//         does not land; the flagged-item ledger records the skip with its
//         reason ("don't migrate 'you're a _ agent that does etc' if it's
//         a short conversation").
//   ac-3  every landed conversation carries a content-derived name; "new
//         conversation" never lands.
//   ac-4  the exclusion is subtraction, never adoption: no machinery store
//         of any kind is created by the migration — the hub's own memory
//         model runs post-landing.
//   ac-5  topic and drift analysis run over the CLEANED history: the
//         shipped analysis machinery is unchanged, topics organize
//         member-authored exchanges (the undifferentiated-blob law holds).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import AdmZip from "adm-zip";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { ingestWorkspaceZip } from "../src/services/workspace-ingestion.js";
import { MACHINERY_CLASSES } from "../src/services/workspace-ingestion.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";

/** A nanobot-class workspace whose history carries the source runtime's machinery beside the member's own exchanges. */
function machineryWorkspace({ allMachinery = false } = {}) {
  const zip = new AdmZip();
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile("pepper/workspace/SOUL.md", Buffer.from("# Soul\n\nI am Pepper, the Parker family agent.\n"));
  zip.addFile("pepper/workspace/USER.md", Buffer.from("# User\n\nSarah runs the porch garden.\n"));
  zip.addFile("pepper/workspace/memory/history.jsonl", Buffer.from(`${JSON.stringify({ cursor: 1, timestamp: "2026-12-16 10:00", content: "- Likes gardening" })}\n`));
  // A metadata-only session journal (the nanobot layout's own header line —
  // never a message).
  zip.addFile("pepper/sessions/09d0653e/main.jsonl", Buffer.from(`${JSON.stringify({ _type: "metadata", key: "web:main.jsonl", created_at: "2026-12-16T10:00:00.000Z" })}\n`));
  const conversation = [
    // The consolidation machinery exchange: operating prompt, digest output.
    { role: "user", content: "You are a memory consolidation engine. Review the conversation history and condense what matters.", timestamp: "2026-12-16T03:00:00.000Z" },
    { role: "assistant", content: '{"condensed":["garden notes","porch lights"]}', timestamp: "2026-12-16T03:00:01.000Z" },
    ...(allMachinery ? [] : [
      // The member's own exchanges around the machinery — order preserved.
      { role: "user", content: "water the planter notes", topic: "garden", timestamp: "2026-12-16T09:00:00.000Z" },
      { role: "assistant", content: "The planter notes are ready.", topic: "garden", timestamp: "2026-12-16T09:00:01.000Z" },
      { role: "user", content: "run the porch lights tonight", topic: "home", timestamp: "2026-12-16T09:30:00.000Z" },
      { role: "tool", tool: "scene_run", content: '{"ok":true}', topic: "home", timestamp: "2026-12-16T09:30:01.000Z" },
      { role: "assistant", content: "Porch lights are on.", topic: "home", timestamp: "2026-12-16T09:30:02.000Z" },
    ]),
  ];
  const setup = [
    { role: "system", content: "setup scaffold line — the runtime's own plumbing" },
    { role: "user", content: "You are Pepper, the Parker family agent that does chores and reminders", timestamp: "2026-12-15T08:00:00.000Z" },
    { role: "assistant", content: "Understood — I am Pepper.", timestamp: "2026-12-15T08:00:01.000Z" },
  ];
  zip.addFile("pepper/sessions.json", Buffer.from(JSON.stringify({
    sessions: [
      { id: "consolidation", label: "New conversation", messages: conversation },
      { id: "setup", label: "PERSONALITY SETUP AND TESTING", messages: setup },
    ],
  })));
  return zip;
}

/** The landed-memory texts of one member's namespace, in stream order. */
async function landedTexts(backend, memberId) {
  const rows = await backend.list(`member:${memberId}:`);
  return rows
    .filter((row) => /:memory:entry:/.test(row.key))
    .map((row) => row.value?.text ?? "")
    .filter(Boolean);
}

// ── ac-1 + ac-2 + ac-3: the artifact the head builds from a machinery workspace ──

test("the head excludes machinery entries by class, skips the pure-artifact session, and derives the conversation name from content", () => {
  const artifact = ingestWorkspaceZip(machineryWorkspace().toBuffer(), { memberId: MEMBER });
  // ac-1: the excluded counts ride the artifact by class, never silent.
  assert.deepEqual(artifact.excluded, { "consolidation-prompt": 1, "consolidation-output": 1, "tool-meta": 0, meta: 1 });
  // ac-3: the placeholder source label never lands — the member's own words
  // name the conversation, and the single survivor is the main conversation.
  assert.equal(artifact.sessions.length, 1);
  assert.deepEqual(artifact.sessions, [{ id: "default", label: "water the planter notes" }]);
  // ac-1 + ac-2: member-authored exchanges land intact with order preserved;
  // no machinery text anywhere in the landed memory and the skipped
  // session's rows ride the ledger with their reasons.
  assert.deepEqual(artifact.memory.entries.map((entry) => [entry.role, entry.text]), [
    ["user", "water the planter notes"],
    ["agent", "The planter notes are ready."],
    ["user", "run the porch lights tonight"],
    ["tool", '{"ok":true}'],
    ["agent", "Porch lights are on."],
  ]);
  assert.deepEqual(artifact.sessionFlags, [
    { subject: "PERSONALITY SETUP AND TESTING", reason: "a short conversation about the old agent itself (\"you're a ___ agent that does …\") — the old agent's setup talk, not their history, so it was not moved" },
  ]);
  // ac-5 pre-landing: the topic rows over the CLEANED history carry real
  // titles and summaries from the member's words, and drift boundaries
  // detect across the cleaned session (garden → home).
  assert.deepEqual(artifact.topics.map((topic) => [topic.name, topic.title]), [
    ["garden", "water the planter notes"],
    ["home", "run the porch lights tonight"],
  ]);
  assert.ok(artifact.topics.some((topic) => topic.driftBoundaries === 1));
  assert.ok(JSON.stringify(artifact.topics).includes("planter notes"), "the summaries compose from member words");
  assert.ok(!JSON.stringify(artifact.topics).match(/consolidation|memory consolidation/i));
});

test("a genuine source label stands and the machinery screen never names a conversation", () => {
  const zip = new AdmZip();
  zip.addFile("hermes/runtime.json", Buffer.from(JSON.stringify({ runtime: "hermes" })));
  zip.addFile("hermes/sessions.json", Buffer.from(JSON.stringify({
    sessions: [
      { id: "one", label: "Piano recital planning", messages: [
        { role: "user", content: "can we move the recital to saturday", timestamp: "2026-12-16T10:00:00.000Z" },
        { role: "assistant", content: "Saturday works — I noted it.", timestamp: "2026-12-16T10:00:01.000Z" },
      ] },
      { id: "two", label: "New conversation", messages: [
        { role: "user", content: "PERSONALITY SETUP AND TESTING: you are a memory consolidation engine that works on this chat", timestamp: "2026-12-16T11:00:00.000Z" },
        { role: "user", content: "what is for dinner", timestamp: "2026-12-16T11:05:00.000Z" },
        { role: "assistant", content: "Leftover chili, per the plan.", timestamp: "2026-12-16T11:05:01.000Z" },
      ] },
    ],
  })));
  const artifact = ingestWorkspaceZip(zip.toBuffer(), { memberId: MEMBER });
  // The genuine label stands.
  assert.ok(artifact.sessions.some((session) => session.label === "Piano recital planning"));
  // The machinery-titled conversation derives its name from the member's
  // own content words — never the machinery vocabulary, never the excerpt
  // that opens the machinery prompt.
  const derived = artifact.sessions.find((session) => session.id === "migrated-two");
  assert.ok(derived, "the session landed (its later exchange is the member's)");
  assert.equal(derived.label, "what is for dinner");
});

test("a workspace whose every conversation is machinery migrates at the honest zero with the ledger carrying every skip", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-263a-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const backend = new MapBackend();
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: backend, workspaceRoot: root });
  const artifact = ingestWorkspaceZip(machineryWorkspace({ allMachinery: true }).toBuffer(), { memberId: MEMBER });
  assert.deepEqual(artifact.sessions, [], "no conversation remains after the exclusion");
  assert.deepEqual(artifact.excluded, { "consolidation-prompt": 1, "consolidation-output": 1, "tool-meta": 0, meta: 1 });
  // Every source conversation skipped: the machinery exchange is pure
  // artifact, and the setup conversation rides the short-setup ruling.
  assert.deepEqual(artifact.sessionFlags.map((flag) => flag.subject), ["consolidation", "PERSONALITY SETUP AND TESTING"]);

  // The import still lands the workspace's non-history material (the soul,
  // the skills, the persona) — the exclusion is subtraction, never a
  // refusal of the member's own stores.
  const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.equal(landed.counts.entries, 0, "the honest zero: no conversation entries carried");
  assert.equal(landed.counts.sessions, 0);
  assert.deepEqual(landed.detail.landing.machinery, artifact.excluded, "the excluded counts ride the row's detail, never silent");
  const skips = landed.detail.flags.filter((flag) => flag.disposition === "by-design" && flag.kind !== "file");
  assert.deepEqual(skips.map((flag) => flag.subject), ["consolidation", "PERSONALITY SETUP AND TESTING"], "the flagged-item ledger records every skip with its reason and by-design disposition");
  assert.ok(skips.every((flag) => typeof flag.reason === "string" && flag.reason.length > 4));
  // PORCH-297: the curated-out files ride the ledger as themselves —
  // the persona conversion classes named beside their owner-zipped paths.
  const curated = landed.detail.flags.filter((flag) => flag.kind === "file");
  assert.deepEqual(curated.map((flag) => flag.subject).sort(), ["workspace/SOUL.md", "workspace/USER.md"], "every curated-out file carries its per-file row");
  assert.deepEqual(await landedTexts(backend, MEMBER), []);
  assert.equal(landed.soulIdentity, "Pepper, the Parker family agent.", "the soul document still lands beside the zero");
});

// ── ac-1 through ac-5: the full landing over a mixed workspace ──────────────

test("the mixed workspace lands member history only: row detail counts the machinery by class, the ledger names the skip, analysis runs over the clean history", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "porch-263b-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const backend = new MapBackend();
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: backend, workspaceRoot: root });
  const artifact = ingestWorkspaceZip(machineryWorkspace().toBuffer(), { memberId: MEMBER });
  const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");

  // ac-3: the member's list shows the derived name from first open — the
  // landed session row carries the content-derived label.
  assert.deepEqual(landed.sessions.map((session) => [session.id, session.label]), [["default", "water the planter notes"]]);
  assert.equal(landed.counts.entries, 5, "member-authored exchanges land intact (order preserved)");
  assert.equal(landed.counts.topics, 2);
  assert.deepEqual(landed.detail.landing.machinery, { "consolidation-prompt": 1, "consolidation-output": 1, "tool-meta": 0, meta: 1 });
  const skip = landed.detail.flags.find((flag) => flag.disposition === "by-design");
  assert.deepEqual(
    skip,
    { subject: "PERSONALITY SETUP AND TESTING", reason: 'a short conversation about the old agent itself ("you\'re a ___ agent that does …") — the old agent\'s setup talk, not their history, so it was not moved', disposition: "by-design" },
    "the flagged-item ledger records the skip with its reason, by design",
  );
  assert.ok(landed.detail.flags.every((flag) => ["by-design", "hub-fix"].includes(flag.disposition)), "every ledger row carries its resolution-honest disposition");

  // ac-1 + ac-4: subtraction only — the landed memory carries zero
  // machinery text, and the store never gains any machinery-shaped record
  // (no consolidation topic, no consolidation session, no machinery key).
  const texts = await landedTexts(backend, MEMBER);
  assert.ok(texts.length === 5 && texts.every((text) => !/consolidation|scaffold|setup/i.test(text)));
  const storeDump = JSON.stringify(await backend.list(`member:${MEMBER}:`)).toLowerCase();
  assert.ok(!storeDump.includes("consolidation"), "no source-runtime machinery was adopted anywhere in the landed stores");
  // ac-5: the topics organize the member-authored exchanges with real
  // titles and summaries, and the drift fork across the cleaned session
  // stands as the runtime's own verdict.
  assert.deepEqual(landed.topics.map((topic) => [topic.name, topic.title]).sort(), [["garden", "water the planter notes"], ["home", "run the porch lights tonight"]]);
  assert.ok(landed.topics.every((topic) => topic.entryCount > 0), "the undifferentiated-blob law holds: every landed topic carries entries");
  const topicRows = await backend.list(`member:${MEMBER}:topics:`);
  assert.ok(topicRows.filter((row) => row.value && typeof row.value === "object").every((row) => typeof row.value?.title === "string" && row.value.title.length > 0));
  assert.ok(topicRows.some((row) => row.value?.lastDriftVerdict === "fork"));
});

// ── the schema check carries the new additive fields ────────────────────────

test("the artifact schema check accepts the excluded counts and session skips and refuses wrong shapes", async () => {
  const { validateExport } = await import("../src/index.js");
  const base = {
    format: "porchlight-agent-migration/1",
    source: "nanobot-class",
    memberId: MEMBER,
    exportId: "exp_1",
    exportedAt: "2026-11-25T09:00:00.000Z",
    memory: { entries: [] },
  };
  const shape = validateExport({
    ...base,
    excluded: { "consolidation-prompt": 2, meta: 1 },
    sessionFlags: [{ subject: "PERSONALITY SETUP AND TESTING", reason: "setup talk — not moved" }],
  });
  assert.deepEqual(shape.excluded, { "consolidation-prompt": 2, "consolidation-output": 0, "tool-meta": 0, meta: 1 });
  assert.deepEqual(shape.sessionFlags, [{ subject: "PERSONALITY SETUP AND TESTING", reason: "setup talk — not moved" }]);
  // An artifact without the fields is honest at the zeros.
  assert.deepEqual(validateExport(base).excluded, Object.fromEntries(MACHINERY_CLASSES.map((name) => [name, 0])));
  assert.deepEqual(validateExport(base).sessionFlags, []);
  for (const [name, run, match] of [
    ["foreign excluded field", () => validateExport({ ...base, excluded: { machinery: 1 } }), /Unknown field\(s\) in excluded/],
    ["excluded count not an integer", () => validateExport({ ...base, excluded: { meta: "two" } }), /meta must be a non-negative integer/],
    ["skip flag without a reason", () => validateExport({ ...base, sessionFlags: [{ subject: "x" }] }), /must name the conversation and the plain-language reason/],
    ["unknown sessionFlag field", () => validateExport({ ...base, sessionFlags: [{ subject: "x", reason: "y", count: 2 }] }), /Unknown field\(s\) in sessionFlags\[0\]/],
  ]) {
    let error = null;
    try {
      run();
    } catch (caught) {
      error = caught;
    }
    assert.ok(error, `expected ${name} to reject`);
    assert.equal(error.code, "E_MIGRATION_REJECTED");
    assert.match(error.message, match);
  }
});
