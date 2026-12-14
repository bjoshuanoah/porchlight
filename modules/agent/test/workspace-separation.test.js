// PORCH-190 (ac-6): the storage-separation law carried to the workspace —
// the workspace is its OWN storage configuration, independent of the social
// media root and the NVR/engine storage; nothing crosses. Same sweep
// pattern (and the same vocabulary boundaries) as the social module's
// storage-separation test of record, extended for the workspace plane.

import { test } from "node:test";
import assert from "node:assert/strict";

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import { WorkspaceService } from "../src/services/workspace.service.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");

/* ---- source-sweep helpers -------------------------------------------------- */

/** The media plane's sources (the social module's root + its volume service). */
const MEDIA_SOURCE_ROOTS = [join(REPO, "modules", "social", "src")];

/** The engine/NVR plane's sources (the same packages the social test sweeps). */
const ENGINE_SOURCE_ROOTS = ["recorder", "config"].map((pkg) => join(REPO, "packages", pkg, "src"));

/** The workspace plane's sources (the agent module's workspace files). */
const WORKSPACE_SOURCE_ROOTS = [
  join(REPO, "modules", "agent", "src", "services", "workspace.service.js"),
  join(REPO, "modules", "agent", "src", "services", "workspace-member.service.js"),
  join(REPO, "modules", "agent", "src", "services", "workspace-parse.js"),
  join(REPO, "modules", "agent", "src", "tools", "workspace-tools.js"),
].filter((path) => { try { statSync(path); return true; } catch { return false; } });

function collectSources(paths) {
  const files = [];
  const visit = (entry) => {
    let stat = null;
    try {
      stat = statSync(entry);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      for (const child of readdirSync(entry)) visit(join(entry, child));
    } else files.push(entry);
  };
  const seen = new Set();
  for (const entry of paths) {
    visit(entry);
  }
  void seen;
  return files;
}

function sweep(files, forbidden, plane) {
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const word of forbidden) {
      if (word.test(text)) return `${file.slice(REPO.length + 1)} names the ${plane} plane's storage vocabulary (${word})`;
    }
  }
  return null;
}

/* ---- ac-6: the plane boundaries ---- */

const MEDIA_VOCAB = [/\bmediaRoot\b/, /\bmedia_root\b/, /\bMEDIA_ROOT\b/, /\bchangeRoot\b/, /\brenditions\b/];
const ENGINE_VOCAB = [/\bstorageRoot\b/, /\bfailoverRoot\b/, /\brecorderBase\b/, /\bengineConfigDir\b/, /\bhighWaterFraction\b/];
const WORKSPACE_VOCAB = [/\bworkspaceRoot\b/, /\bworkspace\.root\b/, /\bE_WORKSPACE_/];

test("the workspace sources never name the media or engine storage planes", () => {
  assert.equal(sweep(collectSources(WORKSPACE_SOURCE_ROOTS), MEDIA_VOCAB, "media"), null, "no media-plane vocabulary crosses into the workspace");
  assert.equal(sweep(collectSources(WORKSPACE_SOURCE_ROOTS), ENGINE_VOCAB, "engine"), null, "no engine-plane vocabulary crosses into the workspace");
});

test("the media plane never names the workspace's storage configuration", () => {
  const sources = collectSources(MEDIA_SOURCE_ROOTS);
  assert.ok(sources.length > 40, `expected the social module's sources (${sources.length})`);
  assert.equal(sweep(sources, WORKSPACE_VOCAB, "workspace"), null, "no workspace vocabulary crosses into the media plane");
});

test("the engine/NVR plane never names the workspace's storage configuration", () => {
  const sources = collectSources(ENGINE_SOURCE_ROOTS);
  assert.ok(sources.length > 10, `expected the engine packages' sources (${sources.length})`);
  assert.equal(sweep(sources, WORKSPACE_VOCAB, "workspace"), null, "no workspace vocabulary crosses into the engine plane");
});

test("the workspace root is its own config section — neither the media nor the engine section derives from it", () => {
  const configPath = join(REPO, "packages", "shared", "src", "index.js");
  const text = readFileSync(configPath, "utf8");
  const start = text.indexOf("workspace: {");
  assert.ok(start >= 0, "the workspace section of record exists");
  const workspaceSection = text.slice(start, text.indexOf("},", start));
  assert.match(workspaceSection, /root: null/);
  assert.doesNotMatch(workspaceSection, /media|engine|storageRoot/);
});

/* ---- live guard tests: the two layouts the deployment may take ---- */

function memberKey(memberId) {
  return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

const MEMBER = "did:porch:member-a";
const MEMBER_B = "did:porch:member-b";

function seamAuditor() {
  const rows = [];
  return { rows, record: async (row) => (rows.push(row), row) };
}

/** Two services, one physical volume (the legal same-volume deployment). */
test("same-volume deployment is legal: workspace and media-like stores live side by side and never touch", async (t) => {
  const sharedVolume = mkdtempSync(join(tmpdir(), "porch-sep-same-"));
  t.after(() => rmSync(sharedVolume, { recursive: true, force: true }));
  const workspaceRoot = join(sharedVolume, "workspace");
  const mediaRoot = join(sharedVolume, "media");
  mkdirSync(mediaRoot, { recursive: true });
  const workspace = new WorkspaceService({ root: workspaceRoot, quotas: null, now: () => "t0", audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "drafts/plan.txt", content: "separate by directory, never by vocabulary", via: "agent-tool" });
  // The media plane's file is a plain file the application writes through ITS own seam.
  writeFileSync(join(mediaRoot, "index"), "media index");
  // Nothing crossed: the workspace enumeration knows only its member root.
  assert.deepEqual(workspace.list(MEMBER).files.map((file) => file.path), ["drafts/plan.txt"]);
  // And the write with an out-of-root path refuses (traversal + absolute).
  await assert.rejects(async () => workspace.write(MEMBER, { path: "../media/index", content: "cross", via: "agent-tool" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
  await assert.rejects(async () => workspace.write(MEMBER, { path: mediaRoot, content: "cross", via: "agent-tool" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
});

/** Separate volumes, one workspace each — the separation holds and member roots stay isolated. */
test("separate volumes: the workspace store only ever resolves its own member roots, never another plane's volume", async (t) => {
  const volumeA = mkdtempSync(join(tmpdir(), "porch-sep-a-"));
  const volumeB = mkdtempSync(join(tmpdir(), "porch-sep-b-"));
  t.after(() => {
    rmSync(volumeA, { recursive: true, force: true });
    rmSync(volumeB, { recursive: true, force: true });
  });
  const workspace = new WorkspaceService({ root: join(volumeA, "workspace"), quotas: null, now: () => "t0", audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "only-on-a.txt", content: "A", via: "agent-tool" });
  await workspace.write(MEMBER_B, { path: "only-b.txt", content: "B", via: "agent-tool" });
  // The NVR-like volume's directory tree stays outside the jail's reach.
  for (const attempt of [join(volumeB, "workspace", "crossed.txt"), "../..", ".."]) {
    await assert.rejects(
      async () => workspace.write(MEMBER, { path: attempt, content: "cross", via: "agent-tool" }),
      (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
      `refused out-of-volume path: ${attempt}`,
    );
  }
  // Member B's root shows nothing of member A's file (per-member isolation).
  assert.deepEqual(workspace.list(MEMBER_B).files.map((file) => file.path), ["only-b.txt"]);
});

test("a symlinked member root on another volume refuses closed — same-volume or not, nothing crosses", async (t) => {
  const volumeA = mkdtempSync(join(tmpdir(), "porch-sep-link-a-"));
  const volumeB = mkdtempSync(join(tmpdir(), "porch-sep-link-b-"));
  t.after(() => {
    rmSync(volumeA, { recursive: true, force: true });
    rmSync(volumeB, { recursive: true, force: true });
  });
  const root = join(volumeA, "workspace");
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  mkdirSync(join(root, memberKey(MEMBER)), { recursive: true });
  symlinkSync(join(volumeB, "stolen"), join(root, memberKey(MEMBER), "elsewhere"));
  await assert.rejects(
    async () => workspace.write(MEMBER, { path: "elsewhere/cross.txt", content: "cross", via: "agent-tool" }),
    (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
  );
  assert.equal(exists(join(volumeB, "stolen", "cross.txt")), false);
});

function exists(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

