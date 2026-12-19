// PORCH-190: the member workspace — the agent's jailed, agent-managed file
// store. The red-team jail set, the owner quota, the registry tools (list,
// CRUD, delivery) with their audit provenance, the project mirror (the
// PORCH-213 grouping re-key), member scoping + serving, intake and
// parsing, and the migration landing.

import { test } from "node:test";
import assert from "node:assert/strict";

import { mkdirSync, rmSync, readdirSync, symlinkSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { createMemoryStore } from "@porchlight/shared";
import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { WorkspaceService } from "../src/services/workspace.service.js";
import { createWorkspaceTools } from "../src/tools/workspace-tools.js";

const MEMBER = "did:porch:member-a";
const MEMBER_B = "did:porch:member-b";

/** The member root's on-disk key from the public layout (existence checks only). */
function memberKey(memberId) {
  return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

/** The raw mtime of one path — the byte-identical read a pre-touch refusal must preserve. */
function mtimeMsOf(path) {
  return statSync(path).mtimeMs;
}

function freshRoots() {
  const root = join(tmpdir(), "porch-workspace-test", randomUUID());
  mkdirSync(root, { recursive: true });
  return root;
}

function seamAuditor() {
  const rows = [];
  return {
    rows,
    record: async (row) => {
      // The real service stamps `at` (the mirror's projection sorts by
      // it); the seam stamps a monotonic zero-padded clock so the same
      // ordering holds deterministically in the unit tests.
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
function workspaceHub({ admins = [] } = {}) {
  return makeAgentHub({ workspaceRoot: freshRoots(), homeSurface: homeSurfaceDouble(), admins });
}

// ═════════════════ the jail (ac-1, red team) ═════════════════

test("the jail refuses every escape attempt fail closed with the plain-language refusal — the red-team set", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outside = join(root, "outside");
  mkdirSync(outside, { recursive: true });
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  const escapes = [
    "../outside/steal.txt",
    "sub/../../outside/steal.txt",
    "a/%2e%2e/..%2f..%2foutside/steal.txt",
    "..\\..\\outside\\steal.txt",
    "/etc/passwd",
    "nested\0/steal.txt",
    "....//....//outside/steal.txt",
  ];
  for (const attempt of escapes) {
    await assert.rejects(
      () => workspace.write(MEMBER, { path: attempt, content: "no", via: "agent-tool" }),
      (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
      `escape refused: ${JSON.stringify(attempt)}`,
    );
  }
  // No write path around the storage guarantee exists: nothing landed outside.
  assert.deepEqual(readDirSafe(outside), []);
});

test("the jail holds through symlinks — a link out of the member root refuses on read and on write", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outside = join(root, "outside");
  mkdirSync(outside, { recursive: true });
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  // A symlink inside the member root pointing OUTSIDE — write and read both refuse.
  mkdirSync(join(root, memberKey(MEMBER)), { recursive: true });
  symlinkSync(outside, join(root, memberKey(MEMBER), "outside"));
  await assert.rejects(
    () => workspace.write(MEMBER, { path: "outside/leak.txt", content: "no", via: "agent-tool" }),
    (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
  );
  await assert.rejects(
    async () => workspace.read(MEMBER, "outside/config.json"),
    (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
  );
  assert.deepEqual(readDirSafe(outside), [], "nothing landed through the link");
  // A delete through an escape link refuses too.
  symlinkSync(join(outside, "victim.txt"), join(root, memberKey(MEMBER), "victim.txt"));
  writeFileSync(join(outside, "victim.txt"), "keep");
  await assert.rejects(
    () => workspace.delete(MEMBER, { path: "victim.txt" }),
    (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
  );
  assert.equal(existsSync(join(outside, "victim.txt")), true, "the delete never crossed");
});

test("a benign nested write lands and the enumeration names it; in-root links list as their literal self", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
  const row = await workspace.write(MEMBER, { path: "drafts/packing-list.md", content: "# Packing", via: "agent-tool", session: "conv-a" });
  assert.equal(row.path, "drafts/packing-list.md");
  assert.equal(row.mime, "text/markdown");
  assert.deepEqual(workspace.list(MEMBER).files.map((f) => f.path), ["drafts/packing-list.md"]);
  assert.equal(readFileSync(join(root, memberKey(MEMBER), "drafts", "packing-list.md"), "utf8"), "# Packing");
  symlinkSync("packing-list.md", join(root, memberKey(MEMBER), "alias.md"));
  assert.deepEqual(workspace.list(MEMBER).files.map((f) => f.path), ["drafts/packing-list.md"], "the enumeration never expands links");
});

// ═════════════════ the quota (ac-2) ═════════════════

test("the owner quota refuses an exceeding write in plain language — never a truncation, never a partial write", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = new WorkspaceService({ root, quotas: createMemoryStore().collection("agent_workspace_quotas"), now: () => "t0", audit: seamAuditor() });
  await workspace.setQuota({ memberId: MEMBER, quotaBytes: 100, adminId: "did:porch:admin" });
  await workspace.write(MEMBER, { path: "a.txt", content: "x".repeat(60), via: "agent-tool" });
  const before = readFileSync(join(root, memberKey(MEMBER), "a.txt")).length;
  await assert.rejects(
    () => workspace.write(MEMBER, { path: "b.txt", content: "y".repeat(60), via: "agent-tool" }),
    (error) => error.code === "E_WORKSPACE_QUOTA_EXCEEDED" && /quota/.test(error.message),
  );
  assert.equal(existsSync(join(root, memberKey(MEMBER), "b.txt")), false, "nothing partial landed");
  assert.equal(readFileSync(join(root, memberKey(MEMBER), "a.txt")).length, before, "the existing file never truncated");
  // An update that replaces in place projects the replaced bytes.
  await workspace.write(MEMBER, { path: "a.txt", content: "z".repeat(60), via: "agent-tool" });
  assert.equal(readFileSync(join(root, memberKey(MEMBER), "a.txt")).length, 60);
  assert.deepEqual(await workspace.usageForMany([MEMBER]), [{ memberId: MEMBER, quotaBytes: 100, usedBytes: 60 }]);
  // Clearing the quota frees the store.
  await workspace.setQuota({ memberId: MEMBER, quotaBytes: null, adminId: "did:porch:admin" });
  await workspace.write(MEMBER, { path: "b.txt", content: "y".repeat(60), via: "agent-tool" });
  assert.equal(existsSync(join(root, memberKey(MEMBER), "b.txt")), true);
});

test("every workspace write, delete, and delivery lands an audit row carrying the act's session context — the mirror's provenance of record", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auditor = seamAuditor();
  const workspace = new WorkspaceService({ root, quotas: null, now: () => `t-${auditor.rows.length}`, audit: auditor });
  await workspace.write(MEMBER, { path: "draft.md", content: "hi", via: "agent-tool", session: "conv-a" });
  await workspace.deliver(MEMBER, { path: "draft.md", note: "here you are", session: "conv-a" });
  await workspace.delete(MEMBER, { path: "draft.md" });
  assert.deepEqual(
    auditor.rows.map((row) => ({ type: row.type, via: row.detail.via ?? null, session: row.detail.session ?? null, path: row.detail.path })),
    [
      { type: "workspace-write", via: "agent-tool", session: "conv-a", path: "draft.md" },
      { type: "workspace-deliver", via: null, session: "conv-a", path: "draft.md" },
      { type: "workspace-delete", via: null, session: null, path: "draft.md" },
    ],
  );
});

// ═════════════════ the tools through the registry (CRUD e2e) ═════════════════

test("the workspace family registers through the contract seam with the owner gate composed", async (t) => {
  t.after(() => void 0);
  const hub = workspaceHub();
  const names = (await hub.mod.toolRegistry.list({ memberId: MEMBER })).map((tool) => tool.name).filter((n) => n.startsWith("workspace_"));
  assert.deepEqual(names.sort(), ["workspace_delete", "workspace_deliver", "workspace_list", "workspace_move", "workspace_parse", "workspace_read", "workspace_write"]);
});

test("a disabled gate refuses a direct workspace call with plain language, audited — and undeclares the family", async (t) => {
  t.after(() => void 0);
  const hub = workspaceHub({ admins: ["did:porch:admin"] });
  await hub.mod.toolGateService.set({ actorDid: "did:porch:admin", toolKey: "workspace", enabled: false });
  const declared = (await hub.mod.toolRegistry.list({ memberId: MEMBER })).map((tool) => tool.name);
  assert.equal(declared.some((n) => n.startsWith("workspace_")), false, "a disabled family never declares");
  await assert.rejects(
    () => hub.mod.toolRegistry.execute("workspace_list", {}, { memberId: MEMBER, scopes: [] }),
    (error) => error.code === "E_TOOL_REFUSED" && /switched off by the household's owner/.test(error.message),
  );
  const audited = (await hub.mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "tool-refusal");
  assert.ok(audited.some((row) => row.detail.tool === "workspace_list" && row.detail.gate === "workspace"));
});

test("a driving pass exercises list, create, read, update, deliver, and delete through the registry — audit rows, session attribution, plain refusals", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const authority = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const run = (tool, args) => hub.mod.toolRegistry.execute(tool, args, authority);
  assert.deepEqual((await run("workspace_list", {})).files, []);
  const write = await run("workspace_write", { path: "drafts/todo.md", content: "get swimsuits" });
  assert.equal(write.written, true);
  assert.equal((await run("workspace_read", { path: "drafts/todo.md" })).content, "get swimsuits");
  assert.equal((await run("workspace_write", { path: "drafts/todo.md", content: "get swimsuits and sunscreen" })).created, false);
  const deliver = await run("workspace_deliver", { path: "drafts/todo.md", note: "here" });
  assert.equal(deliver.delivered, true);
  assert.equal((await run("workspace_delete", { path: "drafts/todo.md" })).deleted, true);
  assert.deepEqual((await run("workspace_list", {})).files, [], "the store keeps the workspace as the agent left it");
  // The refusal set — escape and missing file — plain language out of the tools.
  await assert.rejects(() => run("workspace_write", { path: "../outside/x", content: "x" }), (e) => e.code === "E_WORKSPACE_PATH_ESCAPED");
  await assert.rejects(() => run("workspace_read", { path: "never-there.md" }), (e) => e.code === "E_WORKSPACE_FILE_NOT_FOUND");
  // Every operation audited under the acting member with its session context.
  const rows = (await hub.mod.auditService.list({ limit: 200 })).rows.filter((row) => row.type.startsWith("workspace-"));
  assert.ok(rows.length >= 4, `writes, delivery, deletes all audit (${rows.length})`);
  const writeRow = rows.find((row) => row.type === "workspace-write" && row.detail.path === "drafts/todo.md");
  assert.equal(writeRow.detail.session, "conv-a", "the acting turn's session rides the provenance");
  assert.equal(writeRow.detail.via, "agent-tool", "the agent attribution of record");
  assert.equal(writeRow.actorIdentityRef, MEMBER);
});

test("the member's own workspace is the only one that resolves — cross-member touching resolves nothing", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const a = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const b = await hub.mod.delegationService.authorityFor(MEMBER_B, "conv-a");
  await hub.mod.toolRegistry.execute("workspace_write", { path: "secret.md", content: "for a only" }, a);
  // Member B's registry calls resolve ONLY member B's root.
  assert.deepEqual((await hub.mod.toolRegistry.execute("workspace_list", {}, b)).files, []);
  await assert.rejects(() => hub.mod.toolRegistry.execute("workspace_read", { path: "secret.md" }, b), (e) => e.code === "E_WORKSPACE_FILE_NOT_FOUND");
  // Serving resolves the requester's own store; a forged reference refuses and never leaks.
  const served = hub.mod.memberWorkspaceService.fileForServing(MEMBER, "secret.md");
  assert.equal(served.bytes.toString("utf8"), "for a only");
  await assert.rejects(async () => hub.mod.memberWorkspaceService.fileForServing(MEMBER_B, "secret.md"), (e) => e.code === "E_WORKSPACE_FILE_NOT_FOUND");
});

// ═════════════════ PORCH-278: the agent deletes EMPTY directories ═════════════════

test("PORCH-278: the agent's delete removes an empty directory it emptied, refuses a populated one pre-touch with plain language, and dot-files count as content", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const authority = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const run = (tool, args) => hub.mod.toolRegistry.execute(tool, args, authority);
  // The agent empties a scaffolded folder through its own file deletes,
  // then removes the directory itself (the ruling's cleanup workflow).
  const scaffoldRoot = join(hub.mod.workspaceService.root, memberKey(MEMBER));
  await run("workspace_write", { path: "scaffold/notes/plan.md", content: "plan" });
  await run("workspace_write", { path: "scaffold/.keep", content: "keep" });
  await run("workspace_delete", { path: "scaffold/notes/plan.md" });
  assert.equal(existsSync(join(scaffoldRoot, "scaffold", "notes")), true, "the emptied folder stands until its own delete");
  const removed = await run("workspace_delete", { path: "scaffold/notes" });
  assert.equal(removed.deleted, true);
  assert.equal(removed.directory, true, "the empty-directory delete carries its directory class");
  assert.equal(removed.bytes, 0, "an empty directory carries no bytes");
  const row = (await hub.mod.auditService.list({ limit: 200 })).rows
    .filter((candidate) => candidate.type === "workspace-delete")
    .find((candidate) => candidate.detail.path === "scaffold/notes");
  assert.ok(row, "the removal lands its audit row");
  assert.equal(row.detail.directory, true, "the audit row carries the directory fact");
  assert.equal(row.detail.via, "agent-tool", "the agent attribution of record rides the delete");
  assert.equal(row.detail.session, "conv-a", "the acting turn's session rides the provenance");
  // Pre-touch refusal: a populated directory refuses with plain language
  // naming the emptiness requirement, and nothing at all is touched.
  mkdirSync(join(scaffoldRoot, "scaffold", "populated", "sub"), { recursive: true });
  writeFileSync(join(scaffoldRoot, "scaffold", "populated", "sub", "inner.md"), "inner");
  const before = mtimeMsOf(join(scaffoldRoot, "scaffold", "populated"));
  await assert.rejects(
    () => run("workspace_delete", { path: "scaffold/populated" }),
    (error) => error.code === "E_WORKSPACE_DIR_NOT_EMPTY" && /remove the files inside it first/.test(error.message),
    "the plain language names the emptiness requirement",
  );
  assert.equal(existsSync(join(scaffoldRoot, "scaffold", "populated", "sub", "inner.md")), true, "nothing inside was touched");
  assert.equal(existsSync(join(scaffoldRoot, "scaffold", "populated")), true, "the populated directory stands — the store stays byte-identical");
  assert.equal(mtimeMsOf(join(scaffoldRoot, "scaffold", "populated")), before, "the refused directory never opened, never changed");
  // Dot-files count as content: a directory holding only a dotfile refuses.
  mkdirSync(join(scaffoldRoot, "scaffold", "dotdir"), { recursive: true });
  writeFileSync(join(scaffoldRoot, "scaffold", "dotdir", ".hidden"), "h");
  await assert.rejects(
    () => run("workspace_delete", { path: "scaffold/dotdir" }),
    (error) => error.code === "E_WORKSPACE_DIR_NOT_EMPTY",
    "a dot-file is content — the empty-only guard counts it",
  );
  // The agent's cleanup completes: dotfile out, then the directory.
  await run("workspace_delete", { path: "scaffold/dotdir/.hidden" });
  assert.equal(await run("workspace_delete", { path: "scaffold/dotdir" }).then((r) => r.deleted), true, "emptied, the directory removes");
});

test("PORCH-278: a cross-member empty-directory delete resolves nothing — the member's browser keeps its populated-subtree removal", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const a = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const b = await hub.mod.delegationService.authorityFor(MEMBER_B, "conv-a");
  await hub.mod.toolRegistry.execute("workspace_write", { path: "scaffold/bare.md", content: "bare" }, a);
  await hub.mod.toolRegistry.execute("workspace_delete", { path: "scaffold/bare.md" }, a);
  await assert.rejects(
    () => hub.mod.toolRegistry.execute("workspace_delete", { path: "scaffold" }, b),
    (error) => error.code === "E_WORKSPACE_FILE_NOT_FOUND",
    "member B's delete resolves only member B's store — the forged name resolves nothing",
  );
  // The member surface never narrows: deleteTree still removes a
  // POPULATED subtree member-side (the confirm is the guard rail).
  mkdirSync(join(hub.mod.workspaceService.root, memberKey(MEMBER), "scaffold", "deep"), { recursive: true });
  writeFileSync(join(hub.mod.workspaceService.root, memberKey(MEMBER), "scaffold", "deep", "left.md"), "left");
  const memberDelete = await hub.mod.memberWorkspaceService.deleteFile(MEMBER, { path: "scaffold" });
  assert.equal(memberDelete.deleted, true, "the populated subtree still removes behind the member's confirm");
  assert.equal(memberDelete.directory, true);
});

test("PORCH-278: an empty-directory removal emits the removed envelope — the socket drives the pane's animated re-render with no ghost row", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const changes = [];
  const workspace = new WorkspaceService({ root, quotas: null, now: () => `t-${changes.length}`, emit: (did, event) => changes.push({ did, event }), audit: seamAuditor() });
  await workspace.write(MEMBER, { path: "scaffold/x.md", content: "x", via: "agent-tool" });
  await workspace.delete(MEMBER, { path: "scaffold/x.md" });
  const seen = changes.length;
  await workspace.delete(MEMBER, { path: "scaffold", via: "agent-tool" });
  const envelope = changes.at(-1);
  assert.equal(seen, changes.length - 1, "the removal rides exactly one envelope");
  assert.equal(envelope.did, MEMBER, "the member's own did keys the envelope");
  assert.equal(envelope.event.action, "removed", "the closed vocabulary's removal action rides it");
  assert.equal(envelope.event.path, "scaffold");
  assert.equal(envelope.event.bytes, 0);
  assert.equal(existsSync(join(root, memberKey(MEMBER), "scaffold")), false, "the store keeps no ghost");
});

// ═════════════════ PORCH-209 tool-sight: an image read carries its pixels ═════════════════

test("PORCH-209 tool-sight: workspace_read on an image file returns the file's pixels as a media row — never a metadata-only receipt", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const intake = await hub.mod.memberWorkspaceService.intake(MEMBER, { fileName: "sunset.png", mime: "image/png", bytes: TINY_PNG, session: "conv-a" });
  const authority = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const read = await hub.mod.toolRegistry.execute("workspace_read", { path: intake.file.path }, authority);
  assert.deepEqual(read.media, [{ mime: "image/png", imageBase64: TINY_PNG.toString("base64") }], "the pixels ride the result in the loop's media row shape");
  assert.equal(read.content, null);
  assert.match(read.note, /Its pixels ride this turn only when your model accepts images/, "the honest conditional note of record — the claim rides only when the declaration gate delivers the pixels");
  assert.doesNotMatch(read.note, /pixels are attached/, "the note never claims attached pixels unconditionally — on a non-vision profile the gate strips them and the claim would lie");
});

test("PORCH-209 tool-sight: a text file read is unchanged and a non-image binary keeps the parse note", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const authority = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  const run = (tool, args) => hub.mod.toolRegistry.execute(tool, args, authority);
  const write = await run("workspace_write", { path: "drafts/todo.md", content: "get swimsuits" });
  assert.equal(write.written, true);
  const textRead = await run("workspace_read", { path: "drafts/todo.md" });
  assert.equal(textRead.content, "get swimsuits");
  assert.equal("media" in textRead, false, "a text file carries no media rows");

  await run("workspace_write", { path: "blob.bin", content: "a\u0000b" });
  const binaryRead = await run("workspace_read", { path: "blob.bin" });
  assert.equal(binaryRead.content, null);
  assert.equal("media" in binaryRead, false, "a non-image binary never carries media rows");
  assert.match(binaryRead.note, /binary content/);
});

// ═════════════════ the project mirror (PORCH-213 ac-1..ac-3) ═════════════════

test("the project mirror keeps every file visible with no store to attribute into — the unfiled bucket, the never-hidden law", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const workspace = hub.mod.workspaceService;
  await workspace.write(MEMBER, { path: "packing.md", content: "list", via: "agent-tool", session: "conv-newest" });
  await workspace.write(MEMBER, { path: "older.md", content: "list", via: "agent-tool", session: "conv-older" });
  await workspace.write(MEMBER, { path: "unattributed.md", content: "x", via: "migration", session: null });
  await workspace.deliver(MEMBER, { path: "packing.md", note: null, session: "conv-newest" });
  const mirror = await hub.mod.memberWorkspaceService.mirror(MEMBER);
  // This test hub carries no member conversation store, so nothing
  // attributes yet — every file renders unfiled (the never-hidden law,
  // never an invented project). The dedicated projection tests below
  // cover the grouped mirror over real project memberships.
  assert.deepEqual(
    [...mirror.unfiled].map((f) => f.path).sort(),
    ["older.md", "packing.md", "unattributed.md"],
  );
  assert.deepEqual(mirror.projects, []);
  // Sessions stay the provenance substrate, never the rendered grouping:
  // the payload carries projects and the ONE unfiled bucket only.
  assert.ok(!("sessions" in mirror), "the session grouping is superseded — the payload renders projects only");
  // The store itself never reorganized: the jailed layout unchanged.
  assert.ok(existsSync(join(workspace.root, memberKey(MEMBER), "packing.md")));
});

test("the project mirror: a file written in a conversation of project A never renders under project B; a deleted path holds no row; the unfiled bucket widens to unresolvable attribution", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auditor = seamAuditor();
  const workspace = new WorkspaceService({ root, quotas: null, now: () => `t-${auditor.rows.length}`, audit: auditor });
  await workspace.write(MEMBER, { path: "a-file.md", content: "x", via: "agent-tool", session: "conv-a" });
  await workspace.write(MEMBER, { path: "b-file.md", content: "x", via: "agent-tool", session: "conv-b" });
  await workspace.write(MEMBER, { path: "ghost.md", content: "x", via: "agent-tool", session: "ghost-conv" });
  await workspace.write(MEMBER, { path: "stale-file.md", content: "x", via: "agent-tool", session: "conv-a", project: "memberproject_gone" });
  const sessionRows = [
    { id: "conv-a", label: "Porch lights", updatedAt: "2026-01-01T00:00:00Z" },
    { id: "conv-b", label: null, updatedAt: "2026-02-01T00:00:00Z" },
  ];
  const projectRows = [
    { id: "memberproject_a", name: "Porch", conversationIds: ["conv-a"], updatedAt: "2026-01-01T00:00:00Z" },
    { id: "memberproject_b", name: "Garden", conversationIds: ["conv-b"], updatedAt: "2026-02-01T00:00:00Z" },
  ];
  const mirror = () => workspace.mirror(workspace.list(MEMBER).files, sessionRows, auditor.rows, projectRows);
  const now = mirror();
  const byProject = new Map(now.projects.map((group) => [group.id, group]));
  // Conversation-membership attribution: each file renders under its
  // conversation's project, never under the other's project.
  assert.deepEqual(byProject.get("memberproject_a").files.map((f) => f.path), ["stale-file.md", "a-file.md"], "files within a project settle newest first");
  assert.deepEqual(byProject.get("memberproject_b").files.map((f) => f.path), ["b-file.md"]);
  // The row-level conversation label rides the row [assumed, confirmed at
  // build: the label resolves from the ONE conversation list].
  const aRow = byProject.get("memberproject_a").files.find((f) => f.path === "a-file.md");
  assert.equal(aRow.session, "conv-a");
  assert.equal(aRow.sessionLabel, "Porch lights");
  assert.equal(byProject.get("memberproject_b").files[0].sessionLabel, null, "an unlabeled conversation carries no label");
  // The unfiled bucket: unresolvable attribution — the stale project key
  // falls through to the conversation's membership, the unknown
  // conversation lands in the ONE unfiled bucket (never hidden, never
  // invented into a project).
  assert.deepEqual(now.unfiled.map((f) => f.path), ["ghost.md"]);
  // Groups render newest-activity-first; files newest first.
  await workspace.write(MEMBER, { path: "newer.md", content: "x", via: "agent-tool", session: "conv-b" });
  const after = mirror();
  assert.deepEqual(after.projects.map((g) => g.id), ["memberproject_b", "memberproject_a"], "newest activity leads");
  const bGroup = after.projects.find((g) => g.id === "memberproject_b");
  assert.deepEqual(bGroup.files.map((f) => f.path), ["newer.md", "b-file.md"], "files within a project settle newest first");
  await workspace.delete(MEMBER, { path: "b-file.md" });
  await workspace.delete(MEMBER, { path: "newer.md" });
  const final = mirror();
  assert.ok(!final.projects.some((g) => g.id === "memberproject_b"), "only non-empty projects render — a deleted path holds no row and an emptied project carries no group");
  assert.ok(final.projects.some((g) => g.id === "memberproject_a" && g.files.length > 0), "the surviving project keeps its files");
});

test("re-filing is live: moving a conversation between projects re-projects its files on the next read — nothing moves in storage, no rebuild, and moving back re-projects again", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auditor = seamAuditor();
  const workspace = new WorkspaceService({ root, quotas: null, now: () => `t-${auditor.rows.length}`, audit: auditor });
  await workspace.write(MEMBER, { path: "report.md", content: "# Report", via: "agent-tool", session: "conv-a" });
  const sessionRows = [{ id: "conv-a", label: "Trip", updatedAt: "2026-01-01T00:00:00Z" }];
  const provenance = auditor.rows;
  const projectOf = (projectRows) =>
    workspace.mirror(workspace.list(MEMBER).files, sessionRows, provenance, projectRows).projects
      .find((g) => g.files.some((f) => f.path === "report.md"))?.name ?? "unfiled";
  const membership = (conversationIds, updatedAt, id) => [{ id: id ?? "memberproject_x", name: "Pinned", conversationIds, updatedAt }];

  assert.equal(projectOf(membership(["conv-a"], "2026-05-01T00:00:00Z", "memberproject_b")), "Pinned", "the conversation's membership edit re-projects on the next read");
  assert.equal(projectOf(membership([], "2026-05-01T00:00:00Z", "memberproject_b")), "unfiled", "removing the membership lands the file in the unfiled bucket");
  assert.equal(projectOf(membership(["conv-a"], "2026-05-01T00:00:00Z", "memberproject_c")), "Pinned", "moving back re-projects again");
  // One project per conversation at a time resolves at build: the
  // member's newest-updated project holding the conversation claims it.
  assert.equal(
    projectOf([...membership(["conv-a"], "2026-05-01T00:00:00Z", "memberproject_b"), { id: "memberproject_a", name: "Old", conversationIds: ["conv-a"], updatedAt: "2026-01-01T00:00:00Z" }]),
    "Pinned",
    "the newest-updated membership wins",
  );
  // The on-disk store never reorganized: the mirror is read-time only.
  assert.equal(readFileSync(join(root, memberKey(MEMBER), "report.md"), "utf8"), "# Report");
  assert.deepEqual(workspace.list(MEMBER).files.map((f) => f.path), ["report.md"]);
});

// ═════════════════ the migration landing (ac-5) ═════════════════

function migrationHub({ root } = {}) {
  const hub = makeAgentHub({
    workspaceRoot: root,
    memberBackend: new MapBackend(),
    migrationBackend: new MapBackend(),
    homeSurface: homeSurfaceDouble(),
  });
  return hub;
}

test("the migration's file material lands through the SAME jailed seam, quota-accounted, per-member isolated, and mirrors under the main session", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = migrationHub({ root });
  const workspace = new WorkspaceService({ root, quotas: createMemoryStore().collection("agent_workspace_quotas"), now: () => "t0", audit: seamAuditor() });
  const artifact = {
    format: "porchlight-agent-migration/1",
    source: "nanobot",
    sourceRuntime: "nanobot",
    memberId: MEMBER,
    exportId: "x1",
    exportedAt: "2026-12-14T00:00:00Z",
    config: { soul: { identity: "Sunny" } },
    memory: { entries: [{ role: "user", text: "hello", topic: "general", at: "2026-01-01T00:00:00Z" }] },
    sessions: [{ id: "default", label: "Main conversation" }],
    topics: [],
    files: [{ path: "migrated/photos/album.txt", bytes: Buffer.from("photo list"), at: "2026-01-01T00:00:00Z" }],
  };
  const answer = await hub.mod.migrationService.importOne({ actorDid: "did:porch:admin", isAdmin: true, export: artifact });
  assert.equal(answer.state, "imported");
  // The file landed through the jailed seam: on disk at the member root.
  assert.deepEqual(hub.mod.workspaceService.list(MEMBER).files.map((f) => f.path), ["migrated/photos/album.txt"]);
  assert.equal(readFileSync(join(root, memberKey(MEMBER), "migrated", "photos", "album.txt"), "utf8"), "photo list");
  // Its audit row carries the main session's context — the mirror's proof.
  const landingRow = (await hub.mod.auditService.list({ limit: 200 })).rows.find(
    (row) => row.type === "workspace-write" && row.detail.via === "migration",
  );
  assert.equal(landingRow.detail.session, "default", "the landing attributes to the member's main session");
  const mirror = hub.mod.workspaceService.mirror(
    hub.mod.workspaceService.list(MEMBER).files,
    [{ id: "default", label: "Main conversation", updatedAt: "2026-01-01T00:00:00Z" }],
    await hub.mod.workspaceService.provenanceFor(MEMBER),
    [{ id: "memberproject_move", name: "Move house", conversationIds: ["default"], updatedAt: "2026-01-01T00:00:00Z" }],
  );
  // PORCH-213: the landed files mirror under the project of the
  // conversation the migration landed in (or the unfiled bucket when
  // that conversation carries no project) — the row-level label rides.
  const group = mirror.projects.find((g) => g.files.some((f) => f.path === "migrated/photos/album.txt"));
  assert.equal(group?.name, "Move house");
  assert.equal(group?.files[0].session, "default");
  assert.equal(group?.files[0].sessionLabel, "Main conversation");
  const unprojected = hub.mod.workspaceService.mirror(
    hub.mod.workspaceService.list(MEMBER).files,
    [{ id: "default", label: "Main conversation", updatedAt: "2026-01-01T00:00:00Z" }],
    await hub.mod.workspaceService.provenanceFor(MEMBER),
  );
  assert.deepEqual(unprojected.projects, [], "a project-less landing conversation mirrors unfiled");
  assert.ok(unprojected.unfiled.some((f) => f.path === "migrated/photos/album.txt"));
  // Member B's workspace shows nothing of it (isolation is structural).
  assert.deepEqual(hub.mod.workspaceService.list(MEMBER_B).files, []);
  void workspace;
});

test("a quota-exceeding migration landing stops with a plain reason and lands nothing — the failed state stays retryable", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = migrationHub({ root });
  await hub.mod.workspaceService.setQuota({ memberId: MEMBER, quotaBytes: 10, adminId: "did:porch:admin" });
  const artifact = {
    format: "porchlight-agent-migration/1",
    source: "nanobot",
    sourceRuntime: "nanobot",
    memberId: MEMBER,
    exportId: "x3",
    exportedAt: "2026-12-14T00:00:00Z",
    config: {},
    memory: { entries: [{ role: "user", text: "hello", topic: "general", at: "2026-01-01T00:00:00Z" }] },
    sessions: [{ id: "default", label: "Main conversation" }],
    topics: [],
    files: [{ path: "migrated/too-big.txt", bytes: Buffer.alloc(1024, 0x61) }],
  };
  await assert.rejects(
    () => hub.mod.migrationService.importOne({ actorDid: "did:porch:admin", isAdmin: true, export: artifact }),
    (error) => error.code === "E_MIGRATION_FAILED" && /quota|migrat/i.test(error.message),
  );
  await assert.rejects(
    async () => hub.mod.workspaceService.stat(MEMBER, "migrated/too-big.txt"),
    (e) => e.code === "E_WORKSPACE_FILE_NOT_FOUND",
    "nothing half-landed — the landing rolled back through the seam",
  );
  const state = await hub.mod.migrationService.stateFor(MEMBER);
  assert.equal(state.state, "failed");
  assert.equal(state.retryable, true);
});

// ═════════════════ intake + parsing (ac-4) ═════════════════

test("intake lands a supported file through the seam, returns its parse, and composes the turn's note", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const memberWorkspace = hub.mod.memberWorkspaceService;
  const intake = await memberWorkspace.intake(MEMBER, {
    fileName: "todo.csv",
    mime: "text/csv",
    bytes: Buffer.from("item,packed\ntowel,yes"),
    session: "conv-a",
  });
  assert.equal(intake.file.path, "todo.csv");
  assert.deepEqual(intake.parse.rows, [
    ["item", "packed"],
    ["towel", "yes"],
  ]);
  const handoff = await memberWorkspace.attachmentNote(MEMBER, { path: "todo.csv" });
  assert.equal(handoff.media.length, 0, "a text file carries no media rows");
  assert.match(handoff.notes.join("\n"), /attached the file “todo.csv”/);
  assert.match(handoff.notes.join("\n"), /item.*packed/s);
  // The landing rode the jail: the file is exactly where the seam resolves it.
  assert.ok(existsSync(join(hub.mod.workspaceService.root, memberKey(MEMBER), "todo.csv")));
});

// ═════════════════ PORCH-218: the wide intake over the member's own hub ═════════════════

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("PORCH-218 an image attachment lands and its hand-off carries the pixels as one vision media row", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const memberWorkspace = hub.mod.memberWorkspaceService;
  const intake = await memberWorkspace.intake(MEMBER, {
    fileName: "sunset.png",
    mime: "image/png",
    bytes: TINY_PNG,
    session: "conv-a",
  });
  assert.equal(intake.file.path, "sunset.png");
  assert.equal(intake.parse.kind, "image", "the media kind descriptor is the parse of record for a picture");
  const handoff = await memberWorkspace.attachmentNote(MEMBER, { path: "sunset.png" });
  assert.deepEqual(handoff.media, [{ mime: "image/png", imageBase64: TINY_PNG.toString("base64") }], "the file's own bytes ride the turn as the vision payload, untransformed");
  assert.match(handoff.notes.join("\n"), /attached the file “sunset.png”/);
  assert.match(handoff.notes.join("\n"), /pixels ride this turn/);
});

test("PORCH-218 an audio attachment lands; the transcription stage's transcript rides the turn's note, and an unprovisioned stage keeps its plain-language refusal", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const memberWorkspace = hub.mod.memberWorkspaceService;
  // A real WAV of record: PCM mono sine payload the decode consumes.
  const sampleRate = 8000;
  const samples = 8000;
  const pcm = Buffer.alloc(44 + samples * 2);
  pcm.write("RIFF", 0);
  pcm.writeUInt32LE(36 + samples * 2, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(sampleRate, 24);
  pcm.writeUInt32LE(sampleRate * 2, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 20) * 12000), 44 + i * 2);
  const intake = await memberWorkspace.intake(MEMBER, { fileName: "voice-memo.wav", mime: "audio/wav", bytes: pcm, session: "conv-a" });
  assert.equal(intake.parse.kind, "audio");

  // The fixture's stage is composed with no tooldeps root → the honest
  // unprovisioned posture; its note names what happened, never silent.
  const bare = await memberWorkspace.attachmentNote(MEMBER, { path: "voice-memo.wav" });
  assert.equal(bare.media.length, 0);
  assert.match(bare.notes.join("\n"), /transcription/i);
  assert.match(bare.notes.join("\n"), /lives in their workspace/, "the file's fate is stated, never a silent skip");

  // With the stage wired and a transcript of record, the transcript is the turn's read.
  memberWorkspace.transcription = { transcribe: async () => ({ text: "Pick up the milk please", refused: null }) };
  const wired = await memberWorkspace.attachmentNote(MEMBER, { path: "voice-memo.wav" });
  assert.match(wired.notes.join("\n"), /Pick up the milk please/);
  assert.match(wired.notes.join("\n"), /transcript of record/);
});

test("PORCH-218 a video attachment lands; its hand-off carries the sampled frames and states the frame plan honestly", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const memberWorkspace = hub.mod.memberWorkspaceService;
  const intake = await memberWorkspace.intake(MEMBER, { fileName: "clip.mp4", mime: "video/mp4", bytes: Buffer.from("ftypmp4-realish-bytes"), session: "conv-a" });
  assert.equal(intake.parse.kind, "video");

  // The fixture's media lane carries a real sampler; the unit test injects
  // its frame plan (the same seam discipline the wire tests ride).
  memberWorkspace.media = { videoFrameRows: async () => ({ frames: ["QUJD", "REVG"], durationSeconds: 12.5, truncated: false }) };
  const handoff = await memberWorkspace.attachmentNote(MEMBER, { path: "clip.mp4" });
  assert.deepEqual(handoff.media, [
    { mime: "image/jpeg", imageBase64: "QUJD" },
    { mime: "image/jpeg", imageBase64: "REVG" },
  ]);
  assert.match(handoff.notes.join("\n"), /2 frames sampled/);
  assert.match(handoff.notes.join("\n"), /12\.5s/);

  // The lane absent: the note states the absence plainly, media stays empty.
  memberWorkspace.media = null;
  const bare = await memberWorkspace.attachmentNote(MEMBER, { path: "clip.mp4" });
  assert.equal(bare.media.length, 0);
  assert.match(bare.notes.join("\n"), /frame sampling is not available|not available on this hub yet/i);
});

test("PORCH-218 a zip attachment lands; the hand-off's turn read is the bounded entry manifest", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const memberWorkspace = hub.mod.memberWorkspaceService;
  const AdmZip = (await import("adm-zip")).default;
  const zip = new AdmZip();
  zip.addFile("receipts/cafe.csv", Buffer.from("item,total\nlatte,4.50"));
  const intake = await memberWorkspace.intake(MEMBER, { fileName: "receipts.zip", mime: "application/zip", bytes: zip.toBuffer(), session: "conv-a" });
  assert.equal(intake.parse.kind, "archive");
  const handoff = await memberWorkspace.attachmentNote(MEMBER, { path: "receipts.zip" });
  assert.match(handoff.notes.join("\n"), /entry manifest/);
  assert.match(handoff.notes.join("\n"), /receipts\/cafe\.csv/);
});

test("PORCH-218 an unknown format still refuses with the wide format line named", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const memberWorkspace = hub.mod.memberWorkspaceService;
  await assert.rejects(
    () => memberWorkspace.intake(MEMBER, { fileName: "setup.exe", mime: "application/octet-stream", bytes: Buffer.from("MZ stub"), session: "conv-a" }),
    (e) => e.code === "E_PARSE_UNSUPPORTED" && /images, video, audio/.test(e.message),
  );
});

test("an oversized and an unsupported intake refuse with plain language — nothing stores, and a collision never overwrites", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const memberWorkspace = hub.mod.memberWorkspaceService;
  await assert.rejects(
    () => memberWorkspace.intake(MEMBER, { fileName: "big.bin", mime: "application/octet-stream", bytes: Buffer.alloc(100, 1), session: "conv-a" }),
    (e) => e.code === "E_PARSE_UNSUPPORTED",
  );
  await assert.rejects(
    () => memberWorkspace.intake(MEMBER, { fileName: "huge.csv", mime: "text/csv", bytes: Buffer.alloc(60 * 1024 * 1024, 1), session: "conv-a" }),
    (e) => e.code === "E_WORKSPACE_FILE_TOO_LARGE" && /limit/.test(e.message),
  );
  assert.deepEqual(memberWorkspace.workspace.list(MEMBER).files, [], "refused files store nothing");
  await memberWorkspace.intake(MEMBER, { fileName: "todo.csv", mime: "text/csv", bytes: Buffer.from("a\n1"), session: "conv-a" });
  const second = await memberWorkspace.intake(MEMBER, { fileName: "todo.csv", mime: "text/csv", bytes: Buffer.from("b\n2"), session: "conv-b" });
  assert.equal(second.file.path, "todo-2.csv", "a name collision lands a suffixed variant, never an overwrite");
});

test("the workspace tools' parse returns the structured content under the ceilings — never execution", async (t) => {
  const hub = workspaceHub();
  t.after(() => rmSync(hub.mod.workspaceService.root, { recursive: true, force: true }));
  const authority = await hub.mod.delegationService.authorityFor(MEMBER, "conv-a");
  await hub.mod.toolRegistry.execute("workspace_write", { path: "table.csv", content: "a,b\n1,2" }, authority);
  const parsed = await hub.mod.toolRegistry.execute("workspace_parse", { path: "table.csv" }, authority);
  assert.deepEqual(parsed.parsed.rows, [["a", "b"], ["1", "2"]]);
  const tools = createWorkspaceTools({ workspace: hub.mod.workspaceService });
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    ["workspace_delete", "workspace_deliver", "workspace_list", "workspace_move", "workspace_parse", "workspace_read", "workspace_write"],
  );
});

function readDirSafe(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

// ═════════════════ the live change channel (PORCH-202) ═════════════════

test("one change envelope per jailed write/delete rides the emit seam — added/edited/removed, keyed by the member's own did; deliveries emit nowhere", async (t) => {
  const root = freshRoots();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const changes = [];
  const workspace = new WorkspaceService({ root, quotas: null, now: () => `t-${changes.length}`, emit: (did, event) => changes.push({ did, event }), audit: seamAuditor() });
  // A first landing reads "added".
  await workspace.write(MEMBER, { path: "drafts/plan.md", content: "one", via: "agent-tool", session: "conv-a" });
  // An in-place update of the same file reads "edited".
  await workspace.write(MEMBER, { path: "drafts/plan.md", content: "two", via: "intake" });
  // A delete reads "removed".
  await workspace.delete(MEMBER, { path: "drafts/plan.md" });
  assert.deepEqual(changes.map((row) => row.event.action), ["added", "edited", "removed"], "the closed change vocabulary rides one envelope per storage change");
  // A delivery writes nothing — it emits nothing.
  await workspace.write(MEMBER, { path: "letter.md", content: "hi", via: "agent-tool" });
  await workspace.deliver(MEMBER, { path: "letter.md", note: "here", session: "conv-a" });
  assert.equal(changes.length, 4, "a delivery emits nowhere — the letter write is the last envelope");
  assert.ok(changes.every((row) => row.did === MEMBER), "the envelope's routing key is the member's own did — nothing else ever resolves");
  const [added, edited, removed] = changes.map((row) => row.event);
  assert.equal(added.type, "workspace.change");
  assert.equal(added.path, "drafts/plan.md");
  assert.equal(added.name, "plan.md");
  assert.equal(added.session, "conv-a");
  assert.equal(added.via, "agent-tool");
  assert.equal(added.at, "t-0");
  assert.equal(edited.via, "intake");
  assert.equal(removed.type, "workspace.change");
  assert.equal(removed.bytes, 3, "the removed envelope carries the deleted size");
  assert.ok(!changes.some((row) => row.event.via === "deliver"), "a delivery writes nothing and emits nothing");
  // An emit that throws never disturbs the operation (the audit row is the
  // record; the socket is the courtesy).
  const broken = new WorkspaceService({ root, quotas: null, now: () => "t0", emit: () => { throw new Error("socket down"); }, audit: seamAuditor() });
  const row = await broken.write(MEMBER, { path: "ok.md", content: "fine", via: "agent-tool" });
  assert.equal(row.name, "ok.md", "a dead channel never blocks the jailed write");
});

// ═══════════════ the project directory seeding seam (PORCH-247) ═══════════════

test("ensureDir seeds a real directory through the jail — machinery-attributed audit, one added envelope, quota untouched", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const envelopes = [];
	const auditor = seamAuditor();
	const workspace = new WorkspaceService({ root, quotas: createMemoryStore().collection("agent_workspace_quotas"), now: () => "t0", audit: auditor, emit: (did, event) => envelopes.push({ did, ...event }) });
	const result = await workspace.ensureDir(MEMBER, { path: "Snek-Castles", via: "project-seed", project: "memberproject_1" });
	assert.equal(result.created, true, "the first ensure creates the directory");
	assert.deepEqual(readDirSafe(join(root, memberKey(MEMBER))), ["Snek-Castles"], "the directory exists under the member root");
	const row = auditor.rows.find((entry) => entry.type === "workspace-dir-seed");
	assert.ok(row, "the seeding landed its audit row");
	assert.equal(row.actorIdentityRef, null, "machinery attribution — never a member or agent identity, never a DID");
	assert.equal(row.detail.project, "memberproject_1", "the row names the project it seeded for");
	assert.equal(row.detail.path, "Snek-Castles", "the row carries the seeded path");
	assert.equal(envelopes.length, 1, "one live workspace.change envelope rode the creation");
	assert.equal(envelopes[0].action, "added");
	assert.equal(envelopes[0].path, "Snek-Castles");

	// Idempotent repeat: no second row, no second envelope, directory untouched.
	envelopes.length = 0;
	const repeat = await workspace.ensureDir(MEMBER, { path: "Snek-Castles", via: "project-seed", project: "memberproject_1" });
	assert.equal(repeat.created, false, "the repeat no-ops");
	assert.equal(auditor.rows.filter((entry) => entry.type === "workspace-dir-seed").length, 1, "a no-op repeat lands no audit row");
	assert.equal(envelopes.length, 0, "a no-op repeat emits nothing");
});

test("ensureDir refuses the jail's escapes and a file squatting at the path — never an overwrite, never a mover", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const outside = join(root, "outside");
	mkdirSync(outside, { recursive: true });
	const auditor = seamAuditor();
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: auditor });
	await assert.rejects(
		() => workspace.ensureDir(MEMBER, { path: "../outside/steal-dir", via: "project-seed" }),
		(error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
		"the traversal escape refuses fail closed",
	);
	await assert.rejects(
		() => workspace.ensureDir(MEMBER, { path: "nested\0/dir", via: "project-seed" }),
		(error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
		"the null-byte path refuses fail closed",
	);
	assert.deepEqual(readDirSafe(outside), [], "nothing landed outside the member root");

	// A symlink at the created spot pointing OUT of the member root refuses.
	mkdirSync(join(root, memberKey(MEMBER)), { recursive: true });
	symlinkSync(outside, join(root, memberKey(MEMBER), "linked"));
	await assert.rejects(
		() => workspace.ensureDir(MEMBER, { path: "linked/sub", via: "project-seed" }),
		(error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
		"a symlinked escape refuses before any filesystem touch",
	);

	// A FILE at the project's directory name: a plain refusal — the store
	// keeps reality as written; the file never moves or converts.
	writeFileSync(join(root, memberKey(MEMBER), "Ghost-Town"), "squatting file");
	await assert.rejects(
		() => workspace.ensureDir(MEMBER, { path: "Ghost-Town", via: "project-seed" }),
		(error) => error.code === "E_WORKSPACE_NAME_COLLISION" && /file/i.test(error.message),
		"a file at the path refuses with plain language",
	);
	assert.equal(readFileSync(join(root, memberKey(MEMBER), "Ghost-Town"), "utf8"), "squatting file", "the file was never overwritten");
	assert.equal(auditor.rows.filter((entry) => entry.type === "workspace-dir-seed").length, 0, "no audit row rode any refusal");
});

test("ensureDir fails closed with the unconfigured refusal when no workspace root exists", async () => {
	const auditor = seamAuditor();
	const workspace = new WorkspaceService({ root: null, quotas: null, now: () => "t0", audit: auditor });
	await assert.rejects(
		() => workspace.ensureDir(MEMBER, { path: "Snek", via: "project-seed" }),
		(error) => error.code === "E_WORKSPACE_UNCONFIGURED",
		"the unconfigured refusal is the honest absence",
	);
	assert.equal(auditor.rows.length, 0, "nothing lands where nothing stores");
});
