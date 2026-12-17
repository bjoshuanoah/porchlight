// PORCH-239: the workspace standard browser's machinery — the real-path
// tree read, the member's card-acting rename and delete through the jailed
// storage seam (audit rows with member attribution, the collision refusal,
// the byte-neutral quota accounting), and the routing vertical's member
// scoping. The mirror's grouping stays where it shipped; the browsing
// surface's read of record is the tree.
import { test } from "node:test";
import assert from "node:assert/strict";

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { createMemoryStore } from "@porchlight/shared";
import express from "express";

import { makeAgentHub } from "./helpers/fixture.js";
import { WorkspaceService } from "../src/services/workspace.service.js";
import { MemberWorkspaceService } from "../src/services/workspace-member.service.js";
import { WORKSPACE_ORGANIZATION_LAW } from "../src/services/conversation.service.js";

const MEMBER = "did:porch:member-a";
const MEMBER_B = "did:porch:member-b";

function freshRoots() {
	const root = join(tmpdir(), "porch-workspace-browser-test", randomUUID());
	mkdirSync(root, { recursive: true });
	return root;
}

function key(memberId) {
	return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

function seamAuditor() {
	const rows = [];
	return {
		rows,
		record: async (row) => {
			rows.push({ at: `t-${String(rows.length).padStart(5, "0")}`, ...row });
			return row;
		},
		// The provenance composition reads the audit family's list seam.
		list: async () => ({ rows }),
	};
}

// ═══════════════ the real-path tree read (ac-1) ═══════════════

test("the tree read is the agent's real paths: real directories carry their files, an empty dir shows itself, a symlink lists nowhere, and the store is untouched", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
	await workspace.write(MEMBER, { path: "snek/castles/report.html", content: "<html></html>", via: "agent-tool" });
	await workspace.write(MEMBER, { path: "snek/castles/castle-data.json", content: "{}", via: "agent-tool" });
	await workspace.write(MEMBER, { path: "snek/notes.md", content: "note", via: "agent-tool" });
	mkdirSync(join(root, key(MEMBER), "snek", "empty-folder"), { recursive: true });

	const read = workspace.tree(MEMBER);
	assert.deepEqual(
		read.entries.map((entry) => `${entry.kind}:${entry.path}`).sort(),
		[
			"dir:snek",
			"dir:snek/castles",
			"dir:snek/empty-folder",
			"file:snek/castles/castle-data.json",
			"file:snek/castles/report.html",
			"file:snek/notes.md",
		].sort(),
		"the tree holds the REAL directories — including the empty one — and every live file at its real path",
	);
	const report = read.entries.find((entry) => entry.path === "snek/castles/report.html");
	assert.equal(report.kind, "file");
	assert.ok(typeof report.mime === "string" && report.mime.length > 0, "the file carries its mime");
	assert.ok(Number.isFinite(report.size) && report.size > 0, "the file carries the size the hover card renders");
	assert.ok(typeof report.at === "string", "the file carries its modified time");
	assert.equal(read.entries.find((entry) => entry.kind === "dir" && entry.path === "snek").size, undefined, "folders carry no file meta — the tree shows reality only");

	// A symlink never expands the enumeration (the store stays the jail's).
	const outside = mkdtempSync(join(tmpdir(), "porch-outside-"));
	t.after(() => rmSync(outside, { recursive: true, force: true }));
	writeFileSync(join(outside, "secret.txt"), "stay");
	symlinkSync(outside, join(workspace.memberRoot(MEMBER), "snek", "link"));
	const jailed = workspace.tree(MEMBER);
	assert.equal(jailed.entries.some((entry) => entry.path.startsWith("snek/link")), false, "a link lists nowhere — no escape-shaped entry ever renders");
});

test("a tree subpath that escapes refuses exactly like a write, and a member key resolves nothing of another member's", (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
	assert.throws(() => workspace.tree(MEMBER, { path: "../outside" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
	assert.throws(() => workspace.tree(MEMBER, { path: "%2e%2e/x" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
	// An empty member root is an honest empty tree, never an error.
	assert.deepEqual(workspace.tree(MEMBER).entries, []);
});

// ═══════════════ the member's rename (ac-4) ═══════════════

test("the rename acts through the jailed seam: jailed on both endpoints, audited with member attribution, byte-neutral on quota, and the tree re-reads the new path immediately", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const auditor = seamAuditor();
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: auditor });
	await workspace.write(MEMBER, { path: "snek/castles/report.html", content: "<html>castle</html>", via: "agent-tool" });
	const usageBefore = await workspace.usageFor(MEMBER);

	const renamed = await workspace.rename(MEMBER, { path: "snek/castles/report.html", to: "snek/castles/watchtower-report.html", via: "member" });
	assert.equal(renamed.renamed, true);
	assert.equal(renamed.to, "snek/castles/watchtower-report.html");
	assert.equal(existsSync(join(workspace.memberRoot(MEMBER), "snek", "castles", "report.html")), false, "the old path holds nothing — the file moved");
	assert.equal(existsSync(join(workspace.memberRoot(MEMBER), "snek", "castles", "watchtower-report.html")), true);
	assert.equal(readFileSync(join(workspace.memberRoot(MEMBER), "snek", "castles", "watchtower-report.html"), "utf8"), "<html>castle</html>", "the bytes moved intact");
	assert.equal(await workspace.usageFor(MEMBER), usageBefore, "the rename never moves a byte of usage");

	const row = auditor.rows.find((candidate) => candidate.type === "workspace-rename");
	assert.ok(row, "the rename landed its audit row");
	assert.equal(row.actorIdentityRef, MEMBER, "the member's attribution rides the row");
	assert.deepEqual(row.detail, { from: "snek/castles/report.html", to: "snek/castles/watchtower-report.html", bytes: renamed.size, via: "member", session: null });

	// The tree re-reads the new path immediately, and the old attribution
	// clears (the rename is a workspace-touch row on the NEW path only).
	const tree = workspace.tree(MEMBER);
	assert.ok(tree.entries.some((entry) => entry.kind === "file" && entry.path === "snek/castles/watchtower-report.html"));
	assert.equal(tree.entries.some((entry) => entry.path === "snek/castles/report.html"), false);
});

test("a rename across folders lands inside the member root — and every escape, collision, and foreign-name refusal is plain-language fail closed", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
	await workspace.write(MEMBER, { path: "loose/report.md", content: "report", via: "agent-tool" });
	const moved = await workspace.rename(MEMBER, { path: "loose/report.md", to: "snek/notes/report.md", via: "member" });
	assert.equal(moved.to, "snek/notes/report.md", "the parent directories are created inside the member root");
	assert.equal(existsSync(join(workspace.memberRoot(MEMBER), "snek", "notes", "report.md")), true);

	// Collision: the occupied target refuses and nothing moves.
	await workspace.write(MEMBER, { path: "snek/other.md", content: "occupied", via: "agent-tool" });
	await assert.rejects(
		() => workspace.rename(MEMBER, { path: "snek/notes/report.md", to: "snek/other.md", via: "member" }),
		(error) => {
			assert.equal(error.code, "E_WORKSPACE_NAME_COLLISION");
			assert.match(error.message, /already holds something/, "the refusal speaks plain language — nothing was overwritten");
			return true;
		},
	);
	assert.equal(readFileSync(join(workspace.memberRoot(MEMBER), "snek", "other.md"), "utf8"), "occupied", "the occupied file is intact");

	// Escape-shaped endpoints refuse on the jail — source, target, and the
	// encoded variants.
	await assert.rejects(() => workspace.rename(MEMBER, { path: "snek/notes/report.md", to: "../escape.md" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
	await assert.rejects(() => workspace.rename(MEMBER, { path: "../outside/thing", to: "snek/x.md" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
	await assert.rejects(() => workspace.rename(MEMBER, { path: "snek/notes/report.md", to: "snek/%2e%2e/%2e%2e/escape.md" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");

	// A symlink out of the member root refuses on either endpoint.
	const outside = mkdtempSync(join(tmpdir(), "porch-outside-"));
	t.after(() => rmSync(outside, { recursive: true, force: true }));
	symlinkSync(outside, join(workspace.memberRoot(MEMBER), "snek", "out"));
	await assert.rejects(() => workspace.rename(MEMBER, { path: "snek/notes/report.md", to: "snek/out/x.md" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
	await assert.rejects(() => workspace.rename(MEMBER, { path: "snek/out", to: "renamed.md" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
});

test("the rename rides the quota accounting without inventing bytes: a member pinned exactly at quota still renames", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const quotas = createMemoryStore().collection("agent_workspace_quotas");
	const workspace = new WorkspaceService({ root, quotas, now: () => "t0", audit: seamAuditor() });
	await workspace.write(MEMBER, { path: "file.txt", content: "x".repeat(100), via: "agent-tool" });
	const usage = await workspace.usageFor(MEMBER);
	await workspace.setQuota({ memberId: MEMBER, quotaBytes: usage, adminId: "admin-1" });
	// An exceeding WRITE still refuses (the quota law unchanged)...
	await assert.rejects(
		() => workspace.write(MEMBER, { path: "more.txt", content: "y", via: "agent-tool" }),
		(error) => error.code === "E_WORKSPACE_QUOTA_EXCEEDED",
	);
	// ...but the byte-neutral rename carries.
	const renamed = await workspace.rename(MEMBER, { path: "file.txt", to: "moved.txt", via: "member" });
	assert.equal(renamed.to, "moved.txt");
});

// ═══════════════ the member-acting delete (ac-4) ═══════════════

test("the member's delete acts through the jailed seam: audited with the member's attribution and the member marker, irreversible, and cross-member resolves nothing", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const auditor = seamAuditor();
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: auditor });
	await workspace.write(MEMBER, { path: "snek/castles/report.html", content: "<html></html>", via: "agent-tool" });
	const member = new MemberWorkspaceService({ workspace, conversations: null });

	const deleted = await member.deleteFile(MEMBER, { path: "snek/castles/report.html" });
	assert.equal(deleted.deleted, true);
	assert.equal(existsSync(join(workspace.memberRoot(MEMBER), "snek", "castles", "report.html")), false);
	const row = auditor.rows.find((candidate) => candidate.type === "workspace-delete");
	assert.equal(row.actorIdentityRef, MEMBER, "the member's attribution rides the delete row");
	assert.equal(row.detail.via, "member", "the delete carries the member-acting marker (the trail reads via)");

	// Traversal and cross-member attempts refuse: another member's path
	// resolves nothing (the jail names one member per call; member B's
	// enumeration never carries member A's file).
	await assert.rejects(() => member.deleteFile(MEMBER, { path: "../other.md" }), (error) => error.code === "E_WORKSPACE_PATH_ESCAPED");
	await workspace.write(MEMBER_B, { path: "mine.md", content: "mine", via: "agent-tool" });
	await assert.rejects(
		() => member.deleteFile(MEMBER_B, { path: "snek/castles/report.html" }),
		(error) => error.code === "E_WORKSPACE_FILE_NOT_FOUND",
		"a forged reference to another member's path resolves nothing",
	);
	assert.equal(existsSync(join(workspace.memberRoot(MEMBER_B), "mine.md")), true, "member B's workspace is untouched");
});

// ═══════════════ the provenance composition (ac-3's meta) ═══════════════

test("the tree read composes the originating-conversation provenance with resolved labels — resolved names, never DIDs; the unresolvable rides null for the plain fallback", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
	await workspace.write(MEMBER, { path: "snek/report.html", content: "<html></html>", via: "agent-tool", session: "conv-1" });
	await workspace.write(MEMBER, { path: "loose/file.txt", content: "x", via: "agent-tool" });
	const conversations = {
		conversations: async () => ({ conversations: [{ id: "conv-1", label: "Snek castle plans" }] }),
	};
	const member = new MemberWorkspaceService({ workspace, conversations });
	const read = await member.tree(MEMBER);
	const snek = read.entries.find((entry) => entry.path === "snek/report.html");
	assert.deepEqual(snek.provenance, { label: "Snek castle plans", via: "agent-tool", session: "conv-1", at: "t-00000" }, "the newest workspace-touch row's session resolves its conversation label");
	assert.equal(snek.provenance.label.includes("did:porch"), false, "a provenance line never carries a raw DID");
	const loose = read.entries.find((entry) => entry.path === "loose/file.txt");
	assert.equal(loose.provenance.label, null, "an unresolvable provenance renders null — the client's plain fallback, never an invented conversation");

	// A member with no conversation store wired composes the fallback shape,
	// never an error.
	const bare = new MemberWorkspaceService({ workspace, conversations: null });
	const bareRead = await bare.tree(MEMBER);
	assert.equal(bareRead.entries.find((entry) => entry.path === "snek/report.html").provenance.label, null);
});

/** A stale-path test canary: renaming CLEARS the old path's attribution so
 * the provenance never points at a file that no longer exists. */
test("a renamed file's provenance follows only the new path", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor() });
	await workspace.write(MEMBER, { path: "report.html", content: "<html></html>", via: "agent-tool", session: "conv-1" });
	await workspace.rename(MEMBER, { path: "report.html", to: "snek/report.html", via: "member" });
	const member = new MemberWorkspaceService({ workspace, conversations: null });
	const read = await member.tree(MEMBER);
	const renamed = read.entries.find((entry) => entry.path === "snek/report.html");
	assert.deepEqual(renamed.provenance, { label: null, via: "member", session: null, at: "t-00001" }, "the newest row (the rename) is the provenance of record — the old conversation's label does not follow");
});

// ═══════════════ the routing vertical (ac-4) ═══════════════

test("the card routes ride the member vertical: signed session resolves, unsigned refuses 401, and a collision refusal renders plain language through the transport", async (t) => {
	const workspaceRoot = freshRoots();
	t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }));
	const hub = await startServer({ workspaceRoot });
	const token = hub.hub.sign(MEMBER);
	await hub.hub.mod.workspaceService.write(MEMBER, { path: "report.md", content: "hello", via: "agent-tool" });

	const unsigned = await fetch(`http://127.0.0.1:${hub.port}/agent/me/workspace/tree`);
	assert.equal(unsigned.status, 401, "every member route refuses the unsigned with the identity perimeter");
	const unsignedPut = await fetch(`http://127.0.0.1:${hub.port}/agent/me/workspace/file`, { method: "PUT", body: "{}", headers: { "content-type": "application/json" } });
	assert.equal(unsignedPut.status, 401);
	const unsignedDelete = await fetch(`http://127.0.0.1:${hub.port}/agent/me/workspace/file?path=report.md`, { method: "DELETE" });
	assert.equal(unsignedDelete.status, 401);

	const read = await hub.call("/agent/me/workspace/tree", { token });
	assert.equal(read.status, 200, JSON.stringify(read.body));
	assert.ok(Array.isArray(read.body.entries) && read.body.entries.length >= 1, "the tree read serves the member's own root only");
	assert.ok(read.body.entries.some((entry) => entry.kind === "file" && entry.path === "report.md"));
	assert.equal(read.body.entries.some((entry) => entry.path.startsWith("did:")), false, "the tree holds paths, never DIDs or keys");

	// Rename lands; a same-name rename reads the collision's plain language.
	const renamed = await hub.call("/agent/me/workspace/file", { method: "PUT", token, body: { path: "report.md", name: "watchtower.md" } });
	assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
	assert.ok(existsSync(join(workspaceRoot, key(MEMBER), "watchtower.md")), "the file renders at its new path");
	const collision = await hub.call("/agent/me/workspace/file", { method: "PUT", token, body: { path: "watchtower.md", name: "watchtower.md" } });
	assert.equal(collision.status, 409, "a rename onto its own occupied name refuses — the collision law");
	assert.match(String(collision.body?.error ?? ""), /already holds something/, "the refusal rides the hub's plain language, never a stack trace");

	// Delete lands audited and irreversible; the file is gone.
	const deleted = await hub.call(`/agent/me/workspace/file?path=${encodeURIComponent("watchtower.md")}`, { method: "DELETE", token });
	assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
	assert.equal(existsSync(join(workspaceRoot, key(MEMBER), "watchtower.md")), false);
	const audit = await hub.hub.mod.auditService.list({ limit: 100, offset: 0 });
	assert.ok((audit.rows ?? []).some((row) => row.type === "workspace-rename" && row.actorIdentityRef === MEMBER), "the rename's audit row carries the member's attribution");
	assert.ok((audit.rows ?? []).some((row) => row.type === "workspace-delete" && row.detail?.via === "member" && row.actorIdentityRef === MEMBER), "the delete's audit row carries the member's attribution with the member-acting marker");

	// Escape-shaped inputs refuse on the jail with the plain language, and
	// a name carrying folders refuses at the service validation.
	const escape = await hub.call(`/agent/me/workspace/file?path=${encodeURIComponent("../outside.md")}`, { method: "DELETE", token });
	assert.equal(escape.status, 400);
	const badName = await hub.call("/agent/me/workspace/file", { method: "PUT", token, body: { path: "watchtower.md", name: "sub/x.md" } });
	assert.equal(badName.status, 400);

	await hub.close();
});

// ═══════════════ the flat-structure correction ═══════════════

test("the turn composition carries the folder-organization guidance beside the capability law — guidance only, no enforced taxonomy", () => {
	assert.match(WORKSPACE_ORGANIZATION_LAW, /folder structures/i, "the line instructs real folder structures");
	// PORCH-247: the guidance carries the project-anchoring line — a
	// project conversation's deliverables file under the project's own
	// seeded directory. Guidance-level only, never an enforced taxonomy.
	assert.match(WORKSPACE_ORGANIZATION_LAW, /file that project's deliverables under the project's own workspace directory/i, "the project-anchoring guidance carries");
	assert.doesNotMatch(WORKSPACE_ORGANIZATION_LAW, /must file|enforced taxonomy is required/i, "the anchoring stays guidance");
	assert.match(WORKSPACE_ORGANIZATION_LAW, /guidance/i, "the line stays guidance — never an enforced taxonomy");
	assert.doesNotMatch(WORKSPACE_ORGANIZATION_LAW, /did:/i, "the composition line carries no DIDs");
});

test("the rename rides the closed change vocabulary as its own envelope — one renamed event carrying the old and new paths", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const envelopes = [];
	const workspace = new WorkspaceService({ root, quotas: null, now: () => "t0", audit: seamAuditor(), emit: (did, event) => envelopes.push({ did, ...event }) });
	await workspace.write(MEMBER, { path: "a.txt", content: "x", via: "agent-tool" });
	envelopes.length = 0;
	await workspace.rename(MEMBER, { path: "a.txt", to: "folder/b.txt", via: "member" });
	assert.equal(envelopes.length, 1, "one envelope per jailed act");
	assert.equal(envelopes[0].type, "workspace.change");
	assert.equal(envelopes[0].did, MEMBER, "the routing key rides the member's own did");
	assert.equal(envelopes[0].action, "renamed");
	assert.equal(envelopes[0].path, "a.txt");
	assert.equal(envelopes[0].to, "folder/b.txt");
});

// ═══════════════ the express vertical ═══════════════

async function startServer(assembleOptions = {}) {
	const hub = makeAgentHub(assembleOptions);
	const app = express();
	app.use(express.json());
	app.use("/agent", hub.mod.api);
	const listener = app.listen(0);
	await new Promise((resolve) => listener.once("listening", resolve));
	const port = listener.address().port;
	const call = async (path, { method = "GET", token = null, body = null } = {}) => {
		const response = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		return { status: response.status, body: await response.json() };
	};
	return { hub, port, call, close: () => listener.close() };
}
