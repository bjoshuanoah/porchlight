// PORCH-297: the archive tolerance (Brian, December 2026 migration
// shake-out): "the server cleans up and only imports what's necessary,
// then deletes the zip." The ingestion is the sole curator of the
// whole-workspace input — unparseable and foreign records skip-and-flag
// with per-file reasons (never an import refusal), JSONL-class files land
// their parseable lines and flag bad lines, all-fail files flag whole,
// and every curated-out file (caches, OS junk, binaries, non-agent
// material) rides the flagged-item ledger as itself. The pre-fix
// reader's one-unparseable-file refusal renders as the pinned regression
// that now fails (never refuses), and the family's real staged archives
// (read-only) prove the tolerant path end to end where the evidence
// lives.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { ingestWorkspaceZip } from "../src/services/workspace-ingestion.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:glacier";

/**
 * The AppleDouble resource fork of record: the real "Ma…" class from the
 * family's archives (the leading bytes render as "Ma…" once the control
 * bytes strip — "Mac OS X" rides inside), carried at a JSON-class path.
 */
const APPLEDOUBLE = Buffer.concat([
  Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0xa9, 0x00, 0x00, 0x02]),
  Buffer.from("Mac OS X        "),
  Buffer.from([0x00, 0x02, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x32, 0x00, 0x00]),
  Buffer.alloc(24),
]);

const SOUL = "# Soul\n\nI am Pepper, the Parker family agent.\n";
const USER = "# User\n\nThe porch garden is theirs to keep alive.\n";
const HISTORY_LINE = JSON.stringify({ cursor: 3, timestamp: "2026-12-16 10:00", content: "- Likes gardening" });

/**
 * A Glacier-class whole-workspace archive: parseable marker material and
 * session JSONLs beside the real defect classes — binary AppleDouble
 * forks parked at JSON-class paths, runtime caches, OS junk, and a
 * partial-bad JSONL (good lines around bad ones).
 */
function glacierClassZip() {
  const zip = new AdmZip();
  const at = (path) => `glacier/${path}`;
  zip.addFile(at("config.json"), Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile(at("workspace/SOUL.md"), Buffer.from(SOUL));
  zip.addFile(at("workspace/USER.md"), Buffer.from(USER));
  zip.addFile(at("workspace/memory/history.jsonl"), Buffer.from(`${HISTORY_LINE}\n`));
  zip.addFile(at("sessions/9c7ff10a/main.jsonl"), Buffer.from([
    JSON.stringify({ _type: "metadata", key: "web:main.jsonl", created_at: "2026-12-16T10:00:00.000Z" }),
    JSON.stringify({ role: "user", content: "the porch lights timed out again", timestamp: "2026-12-16T10:01:00.000Z" }),
    JSON.stringify({ role: "assistant", content: "I reset the breaker and scheduled a check.", timestamp: "2026-12-16T10:01:05.000Z" }),
    "",
  ].join("\n")));
  // The partial-bad JSONL of record: parseable member lines around bad
  // ones (the ac-2 line-level class).
  zip.addFile(at("sessions/9c7ff10a/c2xhY2s.jsonl"), Buffer.from([
    JSON.stringify({ role: "user", content: "did the roses survive the frost", timestamp: "2026-12-17T09:00:00.000Z" }),
    "\x00\x05\x16\x07\x00\x02\x00\x00Mac OS X garbage fork bytes\x00\x01",
    JSON.stringify({ role: "assistant", content: "They did — the covers helped.", timestamp: "2026-12-17T09:00:05.000Z" }),
    "{ not json",
  ].join("\n")));
  // The "Ma…" defect class of record: binary AppleDouble forks at
  // JSON-class paths (the files whose leading bytes rendered as "Ma…").
  zip.addFile("__MACOSX/glacier/._config.json", APPLEDOUBLE);
  zip.addFile("__MACOSX/glacier/._c2xhY2s.jsonl", APPLEDOUBLE);
  // The curation classes beside them: OS junk, runtime caches, binaries.
  zip.addFile("__MACOSX/glacier/workspace/._SOUL.md", APPLEDOUBLE);
  zip.addFile(at("workspace/.DS_Store"), Buffer.from("\x00\x01Bud1"));
  zip.addFile(at("llm_usage.sqlite3"), Buffer.from("SQLite format 3\x00junk"));
  zip.addFile(at("llm_usage.sqlite3-wal"), Buffer.from("\x00\x01junk"));
  zip.addFile(at("run/gateway.deadbeef.json.lock"), Buffer.from(""));
  return zip;
}

function freshRoot(tag) {
  return mkdtempSync(join(tmpdir(), `porch-297-${tag}-`));
}

// ── ac-1: the unparseable file skips-and-flags; the import completes ────────

test("ac-1: a binary AppleDouble fork at a JSON-class path skips-and-flags and the member's import completes — the pre-fix one-file refusal never happens", () => {
  // The pinned regression of record: under the pre-fix reader this call
  // refused the whole import (a JSON-parse error aborting everything);
  // under the tolerant reader it lands every parseable file and flags
  // the unreadable ones.
  const artifact = ingestWorkspaceZip(glacierClassZip().toBuffer(), { memberId: MEMBER });
  assert.equal(artifact.sourceRuntime, "nanobot");
  assert.ok(artifact.sessions.length >= 2, "every parseable file landed beside the unreadable ones");
  const unreadable = artifact.parseFlags.map((flag) => flag.subject);
  assert.ok(unreadable.includes("__MACOSX/glacier/._config.json"), "the binary JSON-path file flags as itself");
  assert.ok(unreadable.some((subject) => subject.endsWith("._c2xhY2s.jsonl")), "the all-fail JSONL fork flags whole");
  const binaryRow = artifact.parseFlags.find((flag) => flag.subject === "__MACOSX/glacier/._config.json");
  assert.match(binaryRow.reason, /binary material/, "the honest content class names the material");
  assert.match(binaryRow.reason, /nothing was invented from it/, "the refusal is a recorded refusal to read, never an invented reading");
  // The unparseable class is never import-fatal and never a rejection
  // class: no throw, no checklist, the artifact lands.
});

test("ac-1: the tolerant artifact rides the flagged-item ledger through the schema check and the landing — rows render with their per-file reasons", async () => {
  const { validateExport } = await import("../src/index.js");
  const root = freshRoot("landing");
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), workspaceRoot: root });
  try {
    const artifact = ingestWorkspaceZip(glacierClassZip().toBuffer(), { memberId: MEMBER });
    const shape = validateExport(artifact);
    assert.ok(shape.parseFlags.length >= 2 && shape.fileSkipFlags.length >= 4, "the tolerance rows validate as first-class artifact fields");
    const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
    assert.equal(landed.state, "imported");
    assert.equal(landed.detail.landing.files.unreadable, shape.parseFlags.length, "the unreadable accounting rides the row's detail");
    const ledgerSubjects = landed.detail.flags.map((flag) => flag.subject);
    for (const subject of ["__MACOSX/glacier/._config.json", "__MACOSX/glacier/._c2xhY2s.jsonl", "glacier/workspace/.DS_Store", "glacier/llm_usage.sqlite3"]) {
      assert.ok(ledgerSubjects.includes(subject), `${subject} rides the ledger with its reason`);
    }
    const unreadableRow = landed.detail.flags.find((flag) => flag.disposition === "unreadable");
    assert.ok(unreadableRow, "the unreadable rows carry their own disposition");
    const curatedRow = landed.detail.flags.find((flag) => flag.kind === "file");
    assert.equal(curatedRow.disposition, "by-design", "the curated-out files ride the by-design class of the ledger");
    assert.ok(landed.detail.landing.sessions > 0, "the member's conversations landed despite the unreadable files");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── ac-2: JSONL line-level tolerance ───────────────────────────────────────

test("ac-2: a JSONL-class file lands its parseable lines in member-authored order and flags each bad line with its reason", () => {
  const artifact = ingestWorkspaceZip(glacierClassZip().toBuffer(), { memberId: MEMBER });
  const slackSession = artifact.sessions.find((session) => session.id.includes("c2xhY2s"));
  assert.ok(slackSession, "the partial-bad session still forms from its parseable lines");
  const slackEntries = artifact.memory.entries.filter((entry) => entry.session === slackSession.id);
  if (slackEntries.length < 2) assert.fail(`the partial-bad session's good lines did not land: ${JSON.stringify(artifact.sessions)}`);
  assert.match(slackEntries[0].text, /roses survive the frost/, "the first member line landed");
  assert.match(slackEntries[1].text, /covers helped/, "the third member line landed after the skipped bad line — order preserved");
  const lineRows = artifact.parseFlags.filter((flag) => /^glacier\/sessions\/9c7ff10a\/c2xhY2s\.jsonl line \d$/.test(flag.subject));
  assert.deepEqual(lineRows.map((flag) => Number(flag.subject.match(/(\d)$/)[1])), [2, 4], "each bad line flags individually with its line position");
  assert.ok(lineRows.every((flag) => flag.reason.includes("left out rather than read as something else")));
});

test("ac-2: a JSONL whose lines all fail flags whole — one recorded refusal to read, never per-line noise, never an invented reading", () => {
  const artifact = ingestWorkspaceZip(glacierClassZip().toBuffer(), { memberId: MEMBER });
  const whole = artifact.parseFlags.find((flag) => flag.subject === "__MACOSX/glacier/._c2xhY2s.jsonl");
  assert.ok(whole, "the all-fail file flags whole");
  assert.ok(!artifact.parseFlags.some((flag) => flag.subject.startsWith("__MACOSX/glacier/._c2xhY2s.jsonl line")), "no per-line rows for an all-fail file");
  // The never-a-lossy-guess law: no entry, session, or topic composed
  // from the unreadable file's bytes.
  const dump = JSON.stringify(artifact.memory).toLowerCase();
  assert.ok(!dump.includes("mac os x"), "nothing was invented from the unreadable content");
});

// ── ac-3: the hub curates the whole-workspace input ─────────────────────────

test("ac-3: runtime caches, OS zip junk, binary non-agent material, and non-agent files skip with per-file reasons and never land in chat history, memory, important-info, or jobs", async () => {
  const { validateExport } = await import("../src/index.js");
  const artifact = ingestWorkspaceZip(glacierClassZip().toBuffer(), { memberId: MEMBER });
  // The class counts ride beside the per-file rows (never silent,
  // honest zeros included): the dot class carries the .DS_Store and the
  // AppleDouble .md fork; the runtime class the sqlite ledgers.
  assert.equal(artifact.fileExclusions.dot, 2);
  assert.equal(artifact.fileExclusions.runtime, 2);
  // The curated rows exist for every excluded file.
  const curated = artifact.fileSkipFlags;
  assert.ok(curated.some((row) => row.subject === "glacier/workspace/.DS_Store" && /OS or hidden working file/.test(row.reason)));
  assert.ok(curated.some((row) => row.subject === "__MACOSX/glacier/workspace/._SOUL.md" && /OS or hidden working file/.test(row.reason)), "the AppleDouble fork at a document path rides its own dot-class row");
  assert.ok(curated.some((row) => /llm_usage\.sqlite3(-wal|-shm)?$/.test(row.subject) && /machinery path/.test(row.reason)));
  const shape = validateExport(artifact);
  // The landing carries the chat-history/memory/jobs exclusions: the
  // junk classes appear ONLY as ledger rows and file material never
  // includes them.
  const landedPaths = artifact.files.map((file) => file.path);
  for (const junk of ["glacier/workspace/.DS_Store", "glacier/llm_usage.sqlite3", "glacier/run/gateway.deadbeef.json.lock"]) {
    assert.ok(!landedPaths.includes(junk), `${junk} never lands in the member's workspace`);
    assert.ok(!artifact.memory.entries.some((entry) => entry.text.toLowerCase().includes("sqlite format")), "no cache bytes enter chat history");
  }
  assert.deepEqual(shape.fileExclusions, artifact.fileExclusions);
});

// (The ac-3 copy-curation pins — no prune guidance, the curator ruling,
// the hub-side cap class — live beside the surface that renders them in
// apps/web/test/agent-migration-view.test.js.)

// ── the brevity-gates-retired ruling (over-length user description) ─────────

test("an over-length user description lands whole into the profile keys, flagged on the ledger — never a refusal, never a cut", async () => {
  const longUser = `# User\n\n${"Their porch notes run long. ".repeat(300)}`;
  const zip = glacierClassZip();
  zip.updateFile("glacier/workspace/USER.md", Buffer.from(longUser));
  const artifact = ingestWorkspaceZip(zip.toBuffer(), { memberId: MEMBER });
  assert.ok(artifact.userDescription, "the over-length description lands whole");
  assert.equal(artifact.userDescription.text, longUser.trim(), "verbatim, uncut");
  assert.ok(artifact.userDescription.text.length > 4000, "no per-document brevity gate at ingestion");
  const flagged = artifact.fileSkipFlags.find((row) => row.landed && /USER\.md$/.test(row.subject));
  assert.ok(flagged, "the ledger flags the over-length document");
  assert.match(flagged.reason, /landed whole/);
  assert.doesNotMatch(flagged.reason, /not carried at all/, "the retired refusal class rides out of the copy");
  // The validator accepts it (the gate retired) and the landing renders
  // the landed flag on the migration row.
  const { validateExport } = await import("../src/index.js");
  const shape = validateExport(artifact);
  assert.equal(shape.userDescription.text.length, longUser.trim().length, "the schema check carries the whole document");
  const root = freshRoot("long-desc");
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), workspaceRoot: root });
  try {
    const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
    assert.equal(landed.state, "imported", "an over-length description never refuses the import");
    const landedFlag = landed.detail.flags.find((flag) => flag.disposition === "landed");
    assert.ok(landedFlag && /USER\.md$/.test(landedFlag.subject), "the landed flag renders on the row");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── the refusal copies name the files they examined ─────────────────────────

test("an unattributable rejection and a no-sessions refusal carry the examined file names in the copy", () => {
  const junk = new AdmZip();
  junk.addFile("random/notes.txt", Buffer.from("not an agent workspace"));
  junk.addFile("random/other.txt", Buffer.from("still not one"));
  try {
    ingestWorkspaceZip(junk.toBuffer(), { memberId: MEMBER });
    assert.fail("the unattributable workspace must refuse");
  } catch (error) {
    assert.match(error.message, /examined the zip's layout under "random\/"/);
    assert.match(error.message, /notes\.txt, other\.txt/, "the examined file names ride the refusal copy");
  }
  const sessionless = new AdmZip();
  sessionless.addFile("nanobot-workspace/config.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  sessionless.addFile("nanobot-workspace/README.txt", Buffer.from("no conversations in here"));
  try {
    ingestWorkspaceZip(sessionless.toBuffer(), { memberId: MEMBER });
    assert.fail("a session-less workspace must refuse");
  } catch (error) {
    assert.match(error.message, /no recognizable conversation sessions across 2 files/);
    assert.match(error.message, /examined: config\.json, README\.txt/, "the examined file names ride the no-sessions refusal copy");
  }
});



test("a genuinely unattributable workspace and a zip of nothing still refuse plainly — tolerance never invents an import", () => {
  const junk = new AdmZip();
  junk.addFile("random/notes.txt", Buffer.from("not an agent workspace"));
  assert.throws(() => ingestWorkspaceZip(junk.toBuffer(), { memberId: MEMBER }), /could not be attributed/,
    "an unattributable workspace still refuses: nothing landable, nothing guessed");
  assert.throws(() => ingestWorkspaceZip(Buffer.alloc(0), { memberId: MEMBER }), /empty/,
    "an empty upload still refuses");
});

// ── the real-family archives (read-only, on the build machine) ──────────────

const ARCHIVE_ROOT = join(homedir(), "Dev", "nanobot archives");
const GLACIER = join(ARCHIVE_ROOT, "glacier.zip");
const MOONLARK = join(ARCHIVE_ROOT, "moonlark.zip");
const REAL_ARCHIVES_STAGED = existsSync(GLACIER) && existsSync(MOONLARK);

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test("ac-4 + ac-5: the real Glacier and Moonlark archives ingest end to end with the sources byte-identical", { skip: REAL_ARCHIVES_STAGED ? false : "the family's real archives are not staged on this machine" }, async () => {
  const { validateExport } = await import("../src/index.js");
  const before = new Map([[GLACIER, sha256(GLACIER)], [MOONLARK, sha256(MOONLARK)]]);
  for (const [name, path] of [["glacier", GLACIER], ["moonlark", MOONLARK]]) {
    const zipBytes = readFileSync(path);
    const artifact = ingestWorkspaceZip(zipBytes, { memberId: `did:porch:${name}` });
    assert.equal(artifact.source, "nanobot-class", `${name}: the artifact of record rides the umbrella class`);
    assert.equal(artifact.sourceRuntime, "nanobot", `${name}: the real runtime detection names the row`);
    assert.ok(artifact.sessions.length >= 3, `${name}: the real sessions map (${artifact.sessions.length} found)`);
    assert.ok(artifact.memory.entries.length > 0, `${name}: real member exchanges land`);
    const shape = validateExport(artifact);
    assert.ok(shape.fileSkipFlags.length > 0, `${name}: the real archive's junk classes ride per-file rows`);
    assert.ok(shape.fileSkipFlags.some((flag) => /sqlite3|DS_Store|\.git\//.test(flag.subject)), `${name}: caches and OS junk are named`);
    // ac-4: the source archive is read-only — byte-identical after use.
    assert.equal(sha256(path), before.get(path), `${name}: the staged archive is byte-identical after ingestion`);
  }
});

test("ac-4 + ac-5: the real Glacier archive lands end to end through the landing write with its ledger of curated rows", { skip: existsSync(GLACIER) ? false : "the family's real archives are not staged on this machine" }, async () => {
  const root = freshRoot("glacier-real");
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), workspaceRoot: root });
  try {
    const before = sha256(GLACIER);
    const artifact = ingestWorkspaceZip(readFileSync(GLACIER), { memberId: MEMBER });
    const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
    assert.equal(landed.state, "imported");
    assert.equal(landed.counts.sessions, artifact.sessions.length, "every mapped session landed");
    assert.ok(landed.detail.landing.entries > 0, "real member exchanges landed");
    assert.ok(landed.detail.flags.filter((flag) => flag.kind === "file").length > 0, "the real junk classes render as curated-by-design rows");
    assert.equal(sha256(GLACIER), before, "the source archive is byte-identical after the landing (read-only use verified)");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
