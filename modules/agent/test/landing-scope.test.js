// PORCH-265: the migration workspace's landing scope (Brian, Dec 18,
// 2026): "everything from the file is being injected into workspace
// including .ds store, sessions, triggers, .git, llm_usage. all the
// .files shouldn't be moved. only move supported media types. this isn't
// a back-up... SKILLS should be migrated to skill tool." — the workspace
// arm's deterministic admission filter (layer 1), the conversion-only
// classes that never land as files, the atomic landing with its ledger
// evidence, and the two-layer machinery filter's inference pass (the
// 1-2 punch).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import AdmZip from "adm-zip";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { ingestWorkspaceZip, FILE_EXCLUSION_CLASSES } from "../src/services/workspace-ingestion.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";

const GARDEN_SKILL = `---\nname: Garden care\ndescription: Watering the porch garden without drowning it.\nwhenToUse: When the planters look dry.\n---\nCheck the soil first, then water the planters slowly.`;

// Paths in the artifact's own layout (the zip's folder-root prefix is
// normalized away by the ingestion head's two-layout handling).
const DOT_PATHS = [
  "workspace/.DS_Store",
  "workspace/.git/hooks/pre-commit",
  "workspace/projects/notes/.hidden/idea.txt",
];
const RUNTIME_PATHS = [
  "sessions/09d0653e/summary.txt",
  "triggers/nightly.md",
  "config/theme.txt",
  "llm_usage/runs.txt",
];
const CONVERSION_PATHS = [
  "workspace/SOUL.md",
  "workspace/USER.md",
  "workspace/MEMORY.md",
  "workspace/memory/notes.txt",
  "workspace/skills/cooking.md",
  "workspace/keyset.yaml",
  "workspace/secrets.txt",
];
const FORMAT_PATHS = ["workspace/setup.exe", "workspace/bin/blob.bin", "workspace/README"];
const ADMITTED_PATHS = [
  "workspace/photos/trip.png",
  "workspace/docs/report.pdf",
  "workspace/notes/todo.txt",
  "workspace/code/analyze.py",
  "workspace/data/receipts.csv",
  "workspace/pages/index.html",
];

/**
 * A nanobot-class workspace carrying every landing-scope class: the
 * excluded classes (dot-files/dot-directories, the runtime's machinery
 * paths, conversion-only material, unsupported formats) beside the
 * admitted media, documents, and agent-authored scripts.
 */
function scopeZip({ machinery = [], scratch = false } = {}) {
  const zip = new AdmZip();
  // Everything rides under the owner's workspace folder (the layout the
  // normalizer strips to the artifact's own paths).
  const at = (path) => `pepper/${path}`;
  zip.addFile(at("runtime.json"), Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile(at("workspace/memory/history.jsonl"), Buffer.from(`${JSON.stringify({ cursor: 1, timestamp: "2026-12-16 10:00", content: "- Likes gardening" })}\n`));
  zip.addFile(at("sessions/09d0653e/main.jsonl"), Buffer.from(`${JSON.stringify({ _type: "metadata", key: "web:main.jsonl", created_at: "2026-12-16T10:00:00.000Z" })}\n${JSON.stringify({ role: "user", content: "water the planter notes", timestamp: "2026-12-16T10:00:01.000Z" })}\n`));
  // The detection markers' conversion-only persona files.
  zip.addFile(at("workspace/SOUL.md"), Buffer.from("# Soul\n\nI am Pepper, the Parker family agent.\n"));
  zip.addFile(at("workspace/USER.md"), Buffer.from("# User\n\nSarah runs the porch garden.\n"));
  for (const path of DOT_PATHS) zip.addFile(at(path), Buffer.from("hidden"));
  for (const path of RUNTIME_PATHS) zip.addFile(at(path), Buffer.from("runtime plumbing"));
  for (const path of CONVERSION_PATHS) {
    if (path.endsWith("SOUL.md") || path.endsWith("USER.md")) continue;
    zip.addFile(at(path), Buffer.from(path.endsWith("cooking.md") ? GARDEN_SKILL : "convert me through my ruled seam"));
  }
  for (const path of FORMAT_PATHS) zip.addFile(at(path), Buffer.from("MZ stub"));
  zip.addFile(at("workspace/photos/trip.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  zip.addFile(at("workspace/docs/report.pdf"), Buffer.from("%PDF-1.4 stub"));
  zip.addFile(at("workspace/notes/todo.txt"), Buffer.from("sweep the porch before the weekend"));
  zip.addFile(at("workspace/code/analyze.py"), Buffer.from("import pandas\ndf = pandas.read_csv('data/receipts.csv')\n"));
  zip.addFile(at("workspace/data/receipts.csv"), Buffer.from("item,total\nlatte,4.50"));
  zip.addFile(at("workspace/pages/index.html"), Buffer.from("<!doctype html><html><body>garden plan</body></html>"));
  for (const [path, text] of machinery) zip.addFile(at(path), Buffer.from(text));
  if (scratch) zip.addFile(at("workspace/scratch.txt"), Buffer.from("maybe member words, maybe residue"));
  return zip;
}

function landedPaths(hub) {
  return hub.mod.workspaceService.list(MEMBER).files.map((file) => file.path).sort();
}

function freshRoot(tag) {
  return mkdtempSync(join(tmpdir(), `porch-265-${tag}-`));
}

// ── ac-1: the deterministic admission filter ────────────────────────────────

test("ac-1: only admitted material is a landing candidate; every dot-file and dot-directory is absent at any depth, and every exclusion class records its count", () => {
  const artifact = ingestWorkspaceZip(scopeZip().toBuffer(), { memberId: MEMBER });
  assert.deepEqual(
    artifact.files.map((file) => file.path).sort(),
    [...ADMITTED_PATHS].sort(),
    "only supported media, documents, and agent-authored plain-text/script artifacts remain candidates",
  );
  // Every excluded class counted, never silent — honest zeros included.
  assert.deepEqual(artifact.fileExclusions, { dot: DOT_PATHS.length, runtime: RUNTIME_PATHS.length, conversion: CONVERSION_PATHS.length, format: FORMAT_PATHS.length });
  // The runtime's machinery paths and every hidden file vanished at any
  // nesting depth, including .git with a committed hook.
  const landed = artifact.files.map((file) => file.path);
  for (const path of [...DOT_PATHS, ...RUNTIME_PATHS, ...CONVERSION_PATHS, ...FORMAT_PATHS]) {
    assert.ok(!landed.includes(path), `${path} never landed`);
  }
});

test("ac-1: the filter is deterministic — a re-run of the same workspace re-lands under the same filter (never a judgment call)", () => {
  const first = ingestWorkspaceZip(scopeZip().toBuffer(), { memberId: MEMBER });
  const second = ingestWorkspaceZip(scopeZip().toBuffer(), { memberId: MEMBER });
  assert.deepEqual(first.files, second.files);
  assert.deepEqual(first.fileExclusions, second.fileExclusions);
});

test("ac-1: the schema check validates the exclusion counts and defaults the honest zeros", async () => {
  const { validateExport } = await import("../src/index.js");
  const base = {
    format: "porchlight-agent-migration/1",
    source: "nanobot-class",
    memberId: MEMBER,
    exportId: "exp_1",
    exportedAt: "2026-11-25T09:00:00.000Z",
    memory: { entries: [] },
  };
  assert.deepEqual(validateExport(base).fileExclusions, { dot: 0, runtime: 0, conversion: 0, format: 0 });
  assert.deepEqual(validateExport({ ...base, fileExclusions: { dot: 4, format: 1 } }).fileExclusions, { dot: 4, runtime: 0, conversion: 0, format: 1 });
  for (const [name, run, match] of [
    ["a foreign class", () => validateExport({ ...base, fileExclusions: { machinery: 1 } }), /Unknown field\(s\) in fileExclusions/],
    ["a non-integer count", () => validateExport({ ...base, fileExclusions: { dot: "three" } }), /dot must be a non-negative integer/],
    ["a non-object", () => validateExport({ ...base, fileExclusions: [3] }), /must be an object of exclusion class/],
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

// ── ac-2: conversion-only classes never land as files ───────────────────────

test("ac-2: skills material converts to the library rather than landing, memory/persona material converts through the composition, and every class stays out of the files", () => {
  const artifact = ingestWorkspaceZip(scopeZip().toBuffer(), { memberId: MEMBER });
  // The skill material is absent from the file candidates but converted
  // through PORCH-249's detection (the library's record, not a file).
  assert.ok(!artifact.files.some((file) => file.path.endsWith("cooking.md")));
  assert.equal(artifact.skills.length, 1);
  assert.equal(artifact.skills[0].name, "Garden care");
  // The persona files never landed as files (they convert through the
  // profile mapping composition) — yet their material still rides.
  assert.ok(!artifact.files.some((file) => /SOUL\.md$/i.test(file.path)));
  assert.ok(artifact.config?.soul, "the SOUL material is still attributable for its conversion");
  assert.ok(artifact.userDescription?.text, "the USER.md material is still attributable for its conversion");
  // Credential/keyset-adjacent files: the shipped keyset path only.
  for (const path of ["workspace/keyset.yaml", "workspace/secrets.txt"]) {
    assert.ok(!artifact.files.some((file) => file.path === path));
  }
});

test("ac-2: a workspace with no admitted material lands the honest zero — nothing invented", async (t) => {
  const root = freshRoot("zero");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const zip = new AdmZip();
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  zip.addFile("pepper/workspace/SOUL.md", Buffer.from("# Soul\n\nI am Pepper.\n"));
  zip.addFile("pepper/workspace/USER.md", Buffer.from("# User\n\nSarah.\n"));
  zip.addFile("pepper/workspace/memory/history.jsonl", Buffer.from(`${JSON.stringify({ cursor: 1, timestamp: "2026-12-16 10:00", content: "- hi" })}\n`));
  zip.addFile("pepper/sessions/09d0653e/main.jsonl", Buffer.from(`${JSON.stringify({ _type: "metadata", key: "web:main.jsonl" })}\n${JSON.stringify({ role: "user", content: "hi", timestamp: "2026-12-16T10:00:01.000Z" })}\n`));
  zip.addFile("pepper/workspace/.DS_Store", Buffer.from("os junk"));
  zip.addFile("pepper/workspace/.git/config", Buffer.from("git junk"));
  zip.addFile("pepper/triggers/nightly.md", Buffer.from("runtime plumbing"));
  zip.addFile("pepper/workspace/skills/cooking.md", Buffer.from(GARDEN_SKILL));
  zip.addFile("pepper/workspace/keyset.yaml", Buffer.from("credentials"));
  const artifact = ingestWorkspaceZip(zip.toBuffer(), { memberId: MEMBER });
  assert.deepEqual(artifact.files, [], "the honest zero: no candidate, no placeholder invented");
  assert.deepEqual(artifact.fileExclusions, { dot: 2, runtime: 1, conversion: 4, format: 0 });

  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), workspaceRoot: root });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEMBER, name: "Luna" });
  const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.deepEqual(landed.detail.landing.files, { landed: 0, excluded: { dot: 2, runtime: 1, conversion: 4, format: 0 }, unreadable: 0, machineryInference: 0, uncertain: 0 });
  assert.deepEqual(landedPaths(hub), []);
});

// ── ac-3: atomic landing with ledger evidence ───────────────────────────────

test("ac-3: the landing writes only admitted material with landed beside excluded counts on the row detail, and the tree carries no dot-file at any depth", async (t) => {
  const root = freshRoot("atomic");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), workspaceRoot: root });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEMBER, name: "Luna" });
  const artifact = ingestWorkspaceZip(scopeZip().toBuffer(), { memberId: MEMBER });
  const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  // The row's detail: landed beside excluded, by class, never silent.
  assert.deepEqual(landed.detail.landing.files, { landed: ADMITTED_PATHS.length, excluded: { dot: 3, runtime: 4, conversion: 7, format: 3 }, unreadable: 0, machineryInference: 0, uncertain: 0 });
  assert.deepEqual(landedPaths(hub), [...ADMITTED_PATHS].sort(), "the tree carries exactly the admitted candidates");
  assert.equal(landedPaths(hub).some((path) => path.split("/").some((segment) => segment.startsWith("."))), false, "no dot-file or dot-directory rode the tree");
});

// ── ac-4: the two-layer machinery filter's inference pass ───────────────────

const MACHINERY_TXT = "workspace/consolidation-digest.txt";
const MACHINERY_BODY = [
  "You are a memory consolidation engine. Review the conversation history and condense what matters.",
  '{"condensed":["garden notes","porch lights"]}',
].join("\n");
const TEXT_VERDICTS = {
  [MACHINERY_TXT]: "machinery",
  "workspace/notes/todo.txt": "content",
  "workspace/code/analyze.py": "content",
  "workspace/pages/index.html": "content",
  "workspace/data/receipts.csv": "content",
  "workspace/scratch.txt": "uncertain",
};

/** A verdict-classification provider stub that answers per batch from a mapping. */
function classificationProvider(mapping) {
  const seen = [];
  return {
    seen,
    provider: {
      name: "stub-machinery-local",
      providerClass: "local-server",
      complete: async (request) => {
        seen.push(request.messages[0].content);
        const paths = [...request.messages[0].content.matchAll(/^--- FILE: (.+) ---$/gm)].map((match) => match[1]);
        const verdictRows = paths.map((path) => ({ file: path, verdict: mapping[path] ?? "uncertain", reason: `stub verdict for ${path}` }));
        return { text: JSON.stringify(verdictRows) };
      },
    },
  };
}

test("ac-4: the machinery verdict excludes pre-write with its ledger row, content lands byte-identical, uncertain lands flagged, and binary media skips the pass", async (t) => {
  const root = freshRoot("punch");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = classificationProvider(TEXT_VERDICTS);
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: new MapBackend(),
    workspaceRoot: root,
    inferenceProviders: { "local-server": stub.provider },
  });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEMBER, name: "Luna" });
  const profile = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family local model", providerClass: "local-server", modelId: "family-local" });
  await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: MEMBER }, profileId: profile._id });

  const artifact = ingestWorkspaceZip(scopeZip({
    machinery: [[MACHINERY_TXT, MACHINERY_BODY]],
    scratch: true,
  }).toBuffer(), { memberId: MEMBER });
  const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");

  // Verdicts resolved before any write: the machinery file never exists,
  // the member's own file and the uncertain file do.
  assert.deepEqual(
    landedPaths(hub),
    [...ADMITTED_PATHS, "workspace/scratch.txt"].sort(),
  );
  // Content lands byte-identical (the pass classifies, never rewrites).
  assert.equal(hub.mod.workspaceService.read(MEMBER, "workspace/notes/todo.txt").bytes.toString(), "sweep the porch before the weekend");

  // The ledger rows carry subject, reason, and the verdict source.
  const machineryRow = landed.detail.flags.find((flag) => flag.subject === MACHINERY_TXT);
  assert.deepEqual(machineryRow, { subject: MACHINERY_TXT, reason: "stub verdict for workspace/consolidation-digest.txt", disposition: "by-design", verdict: "inference" });
  const uncertainRow = landed.detail.flags.find((flag) => flag.subject === "workspace/scratch.txt");
  assert.deepEqual(uncertainRow, { subject: "workspace/scratch.txt", reason: "stub verdict for workspace/scratch.txt", verdict: "uncertain" });
  assert.equal(landed.detail.flags.find((flag) => flag.subject?.includes("trip.png")), undefined, "the admitted binary rides neither flag nor inference row");
  assert.ok(!stub.seen.join("\n\n").includes("trip.png"), "binary supported media never rode the inference pass");
  assert.ok(stub.seen.join("\n\n").includes("You are a memory consolidation engine"), "the pass read the machinery-hiding candidate's own text");
  // The detail counts both layers' outcomes.
  assert.equal(landed.detail.landing.files.landed, ADMITTED_PATHS.length + 1);
  assert.equal(landed.detail.landing.files.machineryInference, 1);
  assert.equal(landed.detail.landing.files.uncertain, 1);
});

test("ac-4: an inference failure fails the phase with its named cause — the workspace stays byte-identical and the state stays retryable", async (t) => {
  const root = freshRoot("outage");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: new MapBackend(),
    workspaceRoot: root,
    inferenceProviders: {
      "local-server": { name: "down-local", providerClass: "local-server", complete: async () => { throw new Error("the local model host did not answer"); } },
    },
  });
  const profile = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family local model", providerClass: "local-server", modelId: "family-local" });
  await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: MEMBER }, profileId: profile._id });

  const artifact = ingestWorkspaceZip(scopeZip().toBuffer(), { memberId: MEMBER });
  const failure = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact }).catch((error) => error);
  assert.match(String(failure?.message ?? failure), /machinery-classification pass could not ride the member's assigned profile/, "the named cause rides the failure");
  assert.deepEqual(landedPaths(hub), [], "nothing was written — the workspace is byte-identical");
  const state = await hub.mod.migrationService.stateFor(MEMBER);
  assert.equal(state.state, "failed");
  assert.match(state.reason, /machinery-classification pass/);
  assert.equal(state.retryable, true);
});

test("ac-4: with no assigned profile the pass does not run — the files land unclassified with the ledger note naming it, never silently", async (t) => {
  const root = freshRoot("noprofile");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let providerRode = false;
  const stub = classificationProvider(TEXT_VERDICTS);
  stub.provider.complete = async (_request) => {
    providerRode = true;
    return { text: "[]" };
  };
  const hub = makeAgentHub({
    admins: [ADMIN],
    migrationBackend: new MapBackend(),
    workspaceRoot: root,
    inferenceProviders: { "local-server": stub.provider },
  });
  await hub.mod.memberAgentService.create({ actorDid: ADMIN, isAdmin: true, forMemberId: MEMBER, name: "Luna" });
  const artifact = ingestWorkspaceZip(scopeZip({ machinery: [[MACHINERY_TXT, MACHINERY_BODY]] }).toBuffer(), { memberId: MEMBER });
  const landed = await hub.mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported", "the landing proceeds — the pass sits behind its assigned-profile precondition, not behind the landing");
  assert.equal(providerRode, false, "the pass never rode the seam");
  const note = landed.detail.flags.find((flag) => /machinery-classification pass did not run/.test(flag.reason ?? ""));
  assert.ok(note, "the precondition miss renders its ledger note");
  assert.equal(note.verdict, "uncertain");
  assert.match(note.subject, /workspace file/, "the note names the unclassified candidates");
  assert.deepEqual(landedPaths(hub), [...ADMITTED_PATHS, MACHINERY_TXT].sort(), "the content-protective lean: nothing is dropped");
});

test("the exclusion classes carry their plain-language labels (never silent at the render layer)", () => {
  assert.deepEqual(Object.keys(FILE_EXCLUSION_CLASSES), ["dot", "runtime", "conversion", "format"]);
  assert.ok(Object.values(FILE_EXCLUSION_CLASSES).every((label) => typeof label === "string" && label.length > 10));
});
