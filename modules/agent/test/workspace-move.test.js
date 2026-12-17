// PORCH-246: the move seam — workspace_move over the storage seam (Brian's
// Dec 17 "mv has been a command since 1971" ruling, PORCH-I-013 pair 2
// amendment). Binary byte-identity, atomic collision refusal + no half-land,
// metadata preservation (timestamps, destination-extension MIME), the
// standing laws on both resolved paths (jail before any touch, quota-neutral
// intra-member, audit attribution, cross-member resolves nothing), rename as
// move within a directory, and the whole-directory subtree move.

import { test } from "node:test";
import assert from "node:assert/strict";

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { createMemoryStore } from "@porchlight/shared";

import { makeAgentHub } from "./helpers/fixture.js";
import { WorkspaceService } from "../src/services/workspace.service.js";

const MEMBER = "did:porch:member-a";
const MEMBER_B = "did:porch:member-b";

/** The member root's on-disk key from the public layout (existence checks only). */
function memberKey(memberId) {
  return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

function freshRoots() {
  const root = join(tmpdir(), "porch-workspace-move-test", randomUUID());
  mkdirSync(root, { recursive: true });
  return root;
}

function seamAuditor() {
  const rows = [];
  return {
    rows,
    record: async (row) => {
      rows.push({ at: `t-${String(rows.length).padStart(5, "0")}`, ...row });
      return row;
    },
  };
}

function homeSurfaceDouble() {
  return {
    homes: async () => [{ homeId: "home_1", name: "Main house", accessClass: "owner-membership", scopes: null }],
    status: async ({ homeId }) => ({ home: { _id: homeId } }),
    listDevices: async () => ({ devices: [] }),
    sendCommand: async () => ({ outcome: "confirmed" }),
    runScene: async () => ({ outcome: "confirmed", results: [] }),
    reviewEvents: async () => ({ events: [] }),
  };
}

/** A hub with the workspace root wired and a home surface so the delegation registry lives. */
function workspaceHub() {
  return makeAgentHub({ workspaceRoot: freshRoots(), homeSurface: homeSurfaceDouble() });
}

function readDirSafe(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Every live file path under the member root (the no-temp-artifact sweep). */
function liveFilesUnder(root) {
  const paths = [];
  const walk = (dir, prefix) => {
    for (const name of readDirSafe(dir)) {
      const full = join(dir, name);
      if (existsSync(full) === false) continue;
      if (readdirSafeIsDir(full)) walk(full, prefix ? `${prefix}/${name}` : name);
      else paths.push(prefix ? `${prefix}/${name}` : name);
    }
  };
  walk(root, "");
  return paths.sort();
}

function readdirSafeIsDir(full) {
  try {
    return readdirSync(full, { withFileTypes: true }) !== undefined;
  } catch {
    return false;
  }
}

// ═════════════════ ac-1: binary moves are byte-identical ═════════════════

test("ac-1: a PNG and a PDF move byte-identical — source emptied, no duplicate, no temp artifact anywhere", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const authority = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const run = (tool, args) => hub.mod.toolRegistry.execute(tool, args, authority);
  const memberRoot = join(hub.mod.workspaceService.root, memberKey(MEMBER));
  // Real binary shapes: magic bytes plus interior zero bytes the write tool
  // could never carry as text.
  const png = Buffer.concat([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0), Buffer.from("pixel data")]);
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(32, 0), Buffer.from("%%EOF")]);
  await hub.mod.toolRegistry.execute("workspace_write", { path: "assets/report.png", content: png }, authority);
  await hub.mod.toolRegistry.execute("workspace_write", { path: "brief.pdf", content: pdf }, authority);

  const movedPng = await run("workspace_move", { path: "assets/report.png", destination: "snek/castles/report.png" });
  assert.equal(movedPng.moved, true);
  assert.equal(movedPng.from, "assets/report.png");
  assert.equal(movedPng.to, "snek/castles/report.png");
  const movedPdf = await run("workspace_move", { path: "brief.pdf", destination: "snek/brief.pdf" });
  assert.equal(movedPdf.moved, true);
  assert.equal(existsSync(join(memberRoot, "assets", "report.png")), false, "the source path no longer holds the PNG");
  assert.equal(existsSync(join(memberRoot, "brief.pdf")), false, "the source path no longer holds the PDF");
  const readPng = await run("workspace_read", { path: "snek/castles/report.png" });
  assert.deepEqual(readPng.media[0].imageBase64, png.toString("base64"), "the destination holds byte-identical PNG bytes");
  const readPdf = await hub.mod.workspaceService.read(MEMBER, "snek/brief.pdf");
  assert.ok(readPdf.bytes.equals(pdf), "the destination holds byte-identical PDF bytes");
  const listing = (await run("workspace_list", {})).files.map((f) => f.path).sort();
  assert.deepEqual(listing, ["snek/brief.pdf", "snek/castles/report.png"], "no duplicate and nothing extra");
  assert.deepEqual(
    liveFilesUnder(memberRoot).sort(),
    ["snek/brief.pdf", "snek/castles/report.png"],
    "no temp artifact or leftover copy anywhere in the member root",
  );
  // Audit rows landed per move with the acting attribution.
  const rows = (await hub.mod.auditService.list({ limit: 200 })).rows.filter((row) => row.type === "workspace-move");
  assert.equal(rows.length, 2);
  assert.ok(rows.some((row) => row.detail.from === "assets/report.png" && row.detail.to === "snek/castles/report.png" && row.detail.via === "agent-tool" && row.detail.session === "conv-a" && row.actorIdentityRef === MEMBER));
});

// ═════════════════ ac-2: atomic and collision-safe ═════════════════

test("ac-2: a destination collision refuses in plain language and leaves both paths untouched", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "keep-a.md", content: "alpha", via: "agent-tool" });
  await workspace.write(MEMBER, { path: "keep-b.md", content: "beta", via: "agent-tool" });
  await assert.rejects(
    () => workspace.move(MEMBER, { path: "keep-a.md", destination: "keep-b.md" }),
    (error) =>
      error.code === "E_WORKSPACE_NAME_COLLISION" &&
      error.message.includes("keep-b.md") &&
      error.message.includes("already holds"),
    "the collision refusal names the destination",
  );
  assert.equal(readText(join(root, memberKey(MEMBER), "keep-a.md")), "alpha", "the source is untouched");
  assert.equal(readText(join(root, memberKey(MEMBER), "keep-b.md")), "beta", "nothing was written at the destination");
  // A directory source onto an existing destination collides the same way.
  await workspace.write(MEMBER, { path: "box/inner.md", content: "x", via: "agent-tool" });
  mkdirSync(join(root, memberKey(MEMBER), "other-box"), { recursive: true });
  await assert.rejects(
    () => workspace.move(MEMBER, { path: "box", destination: "other-box" }),
    (error) => error.code === "E_WORKSPACE_NAME_COLLISION",
  );
  assert.ok(existsSync(join(root, memberKey(MEMBER), "box", "inner.md")));
});

test("ac-2: a mid-operation failure leaves the source intact, the store exactly as it was, no half-land", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "photos/shot.png", content: Buffer.from("bytes"), via: "agent-tool" });
  const memberRoot = join(root, memberKey(MEMBER));
  // The destination parent chain pre-creates fine but the rename itself
  // fails (the destination folder takes no writes): the tracked rollback
  // leaves the source standing and the destination holding nothing.
  mkdirSync(join(memberRoot, "vault"), { recursive: true });
  chmodSync(join(memberRoot, "vault"), 0o555);
  t.after(() => {
    try {
      chmodSync(join(memberRoot, "vault"), 0o755);
    } catch {
      // The tree is already gone — nothing to restore.
    }
  });
  if (typeof process.getuid === "function" && process.getuid() === 0) t.skip("root ignores the read-only destination guard");
  await assert.rejects(
    () => workspace.move(MEMBER, { path: "photos/shot.png", destination: "vault/shot.png" }),
    (error) =>
      error.code === "E_WORKSPACE_MOVE_FAILED" &&
      error.message.includes("shot.png") &&
      error.message.includes("nothing moved"),
    "the failure speaks plain language",
  );
  assert.equal(readText(join(memberRoot, "photos", "shot.png")), "bytes", "the source stands where it was");
  assert.deepEqual(readDirSafe(join(memberRoot, "vault")), [], "nothing landed at the destination");
  // A destination whose parent chain crosses a file fails without leaving
  // the chain half-built.
  await workspace.write(MEMBER, { path: "keep-file.md", content: "stay", via: "agent-tool" });
  await assert.rejects(
    () => workspace.move(MEMBER, { path: "photos/shot.png", destination: "keep-file.md/child/shot.png" }),
    (error) => error.code === "E_WORKSPACE_MOVE_FAILED",
  );
  assert.equal(readText(join(memberRoot, "keep-file.md")), "stay", "the file crossing the chain is untouched");
  assert.equal(existsSync(join(memberRoot, "keep-file.md", "child")), false, "no half-built directory chain");
  assert.deepEqual(liveFilesUnder(memberRoot), ["keep-file.md", "photos/shot.png"], "the store is exactly as it was");
});

// ═════════════════ ac-3: metadata preserved ═════════════════

test("ac-3: the modified timestamp carries through unchanged and the MIME derives from the destination extension", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "shot.png", content: Buffer.from("pixels"), via: "agent-tool" });
  const movedAtMs = 1600000000000;
  utimesSync(join(root, memberKey(MEMBER), "shot.png"), movedAtMs / 1000, movedAtMs / 1000);
  await workspace.move(MEMBER, { path: "shot.png", destination: "gallery/shot.png" });
  const stat = workspace.stat(MEMBER, "gallery/shot.png");
  assert.equal(stat.mime, "image/png", "unchanged extension, unchanged type");
  assert.equal(new Date(stat.at).getTime(), movedAtMs, "the modified timestamp carries unchanged");
  assert.equal(existsSync(join(root, memberKey(MEMBER), "shot.png")), false);
  // The destination extension derives the type: an extension change re-derives.
  await workspace.write(MEMBER, { path: "plainfile", content: "text", via: "agent-tool" });
  await workspace.move(MEMBER, { path: "plainfile", destination: "docs/plainfile.txt" });
  assert.equal(workspace.stat(MEMBER, "docs/plainfile.txt").mime, "text/plain", "MIME derives from the destination extension");
});

// ═════════════════ ac-4: the standing laws hold ═════════════════

test("ac-4: the jail holds on BOTH resolved paths before any filesystem touch — traversal, encoded-path, and symlink escape refuse", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outside = join(root, "outside");
  mkdirSync(outside, { recursive: true });
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "victim.png", content: "bytes", via: "agent-tool" });
  const memberRoot = join(root, memberKey(MEMBER));
  const before = readText(join(memberRoot, "victim.png"));
  // An encoded traversal that escapes (two dot-segments after decode),
  // resolved against the member root, refuses — one dot-segment pair
  // resolves INSIDE the root and is a legal move (the jail refuses only
  // what leaves).
  const escapes = [
    { path: "victim.png", destination: "../outside/stolen.png" },
    { path: "../outside/victim.png", destination: "safe/victim.png" },
    { path: "victim.png", destination: "notes/%2e%2e/%2e%2e/outside/stolen.png" },
    { path: "victim.png", destination: "..\\..\\outside\\stolen.png" },
  ];
  for (const attempt of escapes) {
    await assert.rejects(
      () => workspace.move(MEMBER, attempt),
      (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
      `escape refused: ${JSON.stringify(attempt)}`,
    );
  }
  // A symlink source that leaves the member root refuses fail-closed too.
  symlinkSync(join(outside, "leak-target.txt"), join(memberRoot, "leak.png"));
  writeFileSync(join(outside, "leak-target.txt"), "secret");
  await assert.rejects(
    () => workspace.move(MEMBER, { path: "leak.png", destination: "safe/leak.png" }),
    (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
  );
  assert.equal(readText(join(memberRoot, "victim.png")), before, "every refusal left the source exactly where it was");
  assert.deepEqual(readDirSafe(outside), ["leak-target.txt"], "nothing crossed into the outside world");
});

test("ac-4: an intra-member move re-accounts no quota bytes and lands one audit row with the acting attribution", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auditor = seamAuditor();
  const workspace = new WorkspaceService({
    root,
    quotas: createMemoryStore().collection("agent_workspace_quotas"),
    now: () => `t-${auditor.rows.length}`,
    audit: auditor,
  });
  await workspace.setQuota({ memberId: MEMBER, quotaBytes: 100, adminId: "did:porch:admin" });
  await workspace.write(MEMBER, { path: "notes/ideas.md", content: "x".repeat(60), via: "agent-tool", session: "conv-a" });
  const usedBefore = await workspace.usageFor(MEMBER);
  const row = await workspace.move(MEMBER, { path: "notes/ideas.md", destination: "archive/ideas.md", via: "agent-tool", session: "conv-a" });
  assert.equal(row.moved, true);
  const usedAfter = await workspace.usageFor(MEMBER);
  assert.equal(usedAfter, usedBefore, "the move re-accounted nothing — quota usage is unchanged");
  const auditRows = auditor.rows.filter((r) => r.type === "workspace-move");
  assert.equal(auditRows.length, 1, "one audit row for the operation");
  assert.equal(auditRows[0].actorIdentityRef, MEMBER);
  assert.deepEqual(auditRows[0].detail, { from: "notes/ideas.md", to: "archive/ideas.md", bytes: 60, directory: false, via: "agent-tool", session: "conv-a" });
});

test("ac-4: a cross-member path resolves nothing — the store stays member-scoped", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "mine.md", content: "a's file", via: "agent-tool" });
  await workspace.write(MEMBER_B, { path: "mine.md", content: "b's file", via: "agent-tool" });
  // Member A's move only ever resolves member A's root: B's file stands untouched.
  await workspace.move(MEMBER, { path: "mine.md", destination: "archive/mine.md" });
  assert.equal(existsSync(join(root, memberKey(MEMBER_B), "mine.md")), true, "member B's file never moved");
  assert.equal(readText(join(root, memberKey(MEMBER_B), "mine.md")), "b's file");
  // The cross-member probe through a link refuses at the jail (fail closed).
  mkdirSync(join(root, memberKey(MEMBER), "peek"), { recursive: true });
  symlinkSync(join(root, memberKey(MEMBER_B)), join(root, memberKey(MEMBER), "peek", "b"));
  await assert.rejects(
    () => workspace.move(MEMBER, { path: "peek/b/mine.md", destination: "stolen.md" }),
    (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
  );
  assert.equal(readText(join(root, memberKey(MEMBER_B), "mine.md")), "b's file", "cross-member resolved nothing");
});

test("ac-4: the move rides the live change channel inside the closed envelope vocabulary", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const changes = [];
  const workspace = new WorkspaceService({ root, quotas: null, now: () => `t-${changes.length}`, emit: (did, event) => changes.push({ did, event }), audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "old/plan.md", content: "one", via: "agent-tool" });
  await workspace.move(MEMBER, { path: "old/plan.md", destination: "new/plan.md" });
  const envelope = changes[changes.length - 1];
  assert.equal(envelope.did, MEMBER);
  assert.deepEqual(envelope.event, { action: "renamed", path: "old/plan.md", to: "new/plan.md", name: "plan.md", directory: false, bytes: 3, session: null, via: "move", type: "workspace.change", did: MEMBER, at: "t-1" });
  // The attribution composition carries through the move: the destination
  // renders the move row's context, the old path clears.
  const files = workspace.list(MEMBER).files;
  const attributed = workspace.attributionOf(files, [{ type: "workspace-move", at: "t-1", detail: { from: "old/plan.md", to: "new/plan.md", via: "agent-tool", session: "conv-a" } }]);
  assert.deepEqual(attributed.get("new/plan.md"), { session: "conv-a", project: null, via: "agent-tool", at: "t-1" });
  assert.equal(attributed.has("old/plan.md"), false);
});

// ═════════════════ ac-5: rename is move within a directory ═════════════════

test("ac-5: a same-directory rename completes under the same guarantees; a name collision refuses plainly", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const authority = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const run = (tool, args) => hub.mod.toolRegistry.execute(tool, args, authority);
  const memberRoot = join(hub.mod.workspaceService.root, memberKey(MEMBER));
  await run("workspace_write", { path: "drafts/report.md", content: "final draft", via: "agent-tool" });
  const renamed = await run("workspace_move", { path: "drafts/report.md", destination: "drafts/final-report.md" });
  assert.equal(renamed.moved, true);
  assert.equal(readText(join(memberRoot, "drafts", "final-report.md")), "final draft", "byte-identical at the new name");
  assert.equal(existsSync(join(memberRoot, "drafts", "report.md")), false, "the old name holds nothing");
  await run("workspace_write", { path: "drafts/dup.md", content: "taken", via: "agent-tool" });
  await assert.rejects(
    () => run("workspace_move", { path: "drafts/final-report.md", destination: "drafts/dup.md" }),
    (error) => error.code === "E_WORKSPACE_NAME_COLLISION" && error.message.includes("drafts/dup.md"),
    "the rename collision refuses with plain language naming the name",
  );
  assert.equal(readText(join(memberRoot, "drafts", "dup.md")), "taken");
});

// ═════════════════ ac-6: directory move carries the subtree ═════════════════

test("ac-6: a whole-directory move carries the subtree intact — bytes, timestamps, one audit row — and a move into itself refuses", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const authority = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const run = (tool, args) => hub.mod.toolRegistry.execute(tool, args, authority);
  const memberRoot = join(hub.mod.workspaceService.root, memberKey(MEMBER));
  const html = Buffer.from("<html><body>castle report</body></html>");
  const css = Buffer.from(".castle { color: midnightblue }");
  const json = Buffer.from('{"castle": "pandy"}');
  await run("workspace_write", { path: "snek/castles/report.html", content: html, via: "agent-tool", session: "conv-a" });
  await run("workspace_write", { path: "snek/castles/report.css", content: css, via: "agent-tool", session: "conv-a" });
  await run("workspace_write", { path: "snek/data.json", content: json, via: "agent-tool", session: "conv-a" });
  utimesSync(join(memberRoot, "snek", "castles", "report.html"), 1600000000, 1600000000);

  const moved = await run("workspace_move", { path: "snek", destination: "projects/snek" });
  assert.equal(moved.moved, true);
  assert.equal(moved.directory, true);
  assert.equal(existsSync(join(memberRoot, "snek")), false, "the source directory no longer holds anything");
  assert.ok(readFileSyncAt(memberRoot, "projects/snek/castles/report.html").equals(html), "the subtree landed byte-identical");
  assert.ok(readFileSyncAt(memberRoot, "projects/snek/castles/report.css").equals(css));
  assert.ok(readFileSyncAt(memberRoot, "projects/snek/data.json").equals(json));
  assert.equal(new Date((await run("workspace_read", { path: "projects/snek/castles/report.html" })).at).getTime(), 1600000000000, "the subtree's timestamps carry through");
  assert.deepEqual(
    liveFilesUnder(memberRoot),
    ["projects/snek/castles/report.css", "projects/snek/castles/report.html", "projects/snek/data.json"],
    "exactly the subtree, no duplicates or temp artifacts",
  );
  const rows = (await hub.mod.auditService.list({ limit: 200 })).rows.filter((row) => row.type === "workspace-move");
  assert.equal(rows.length, 1, "one audit row for the whole-directory move");
  assert.equal(rows[0].detail.directory, true);
  // The subtree's provenance carries through the move (one row re-keys the tree).
  const tree = hub.mod.workspaceService.tree(MEMBER);
  const files = tree.entries.filter((entry) => entry.kind === "file");
  const attributed = hub.mod.workspaceService.attributionOf(files, [{ type: "workspace-move", at: "t9", detail: { from: "snek", to: "projects/snek", directory: true, via: "agent-tool", session: "conv-a" } }]);
  for (const path of ["projects/snek/castles/report.html", "projects/snek/castles/report.css", "projects/snek/data.json"]) {
    assert.deepEqual(attributed.get(path), { session: "conv-a", project: null, via: "agent-tool", at: "t9" }, `subtree provenance carried for ${path}`);
  }
  assert.equal(attributed.has("snek/data.json"), false, "the old subtree attribution is gone");
  // A directory never moves into its own subtree.
  await assert.rejects(
    () => run("workspace_move", { path: "projects/snek", destination: "projects/snek/inner/snek" }),
    (error) => error.code === "E_WORKSPACE_MOVE_INTO_SELF",
  );
  assert.ok(existsSync(join(memberRoot, "projects", "snek", "castles", "report.html")), "the refused self-move left the subtree untouched");
});

function readText(path) {
  return readFileSync(path, "utf8");
}

function readFileSyncAt(root, rel) {
  return readFileSync(join(root, ...rel.split("/")));
}
