// PORCH-190, amended PORCH-239: the member workspace — the pure module
// (the standard browser's render tree, the persisted expansion, the
// delivery-row fact, the intake attachment payload), the delivered
// file-row rendering branch in the conversation stream, the composer's
// intake affordances, the rebuilt workspace browser panel, the owner
// governance numbers, and the deep link's route facts (the
// agent.test.js/agent-chat.test.js render pattern: pure modules load
// directly; the JSX surfaces bundle with esbuild and render with
// react-dom/server — no fetch, no MUI theme Provider).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Server as SocketIOServer } from "socket.io";
import { readFile, rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import {
  WORKSPACE_DELIVER_TOOL, fileNameOf, workspaceDeliveryFile,
  renderNameOf, fileIconKindOf, workspaceTreeNodes, treeFileNodes, treeIsEmpty,
  expandedFoldersKeyOf, loadExpandedFolders, saveExpandedFolders,
  attachmentFromIntake, attachmentPayloadOf, parseRefusalCopy, quotaUsageLine, quotaByteValue,
  entriesAfterEnvelope, envelopePulseOf,
  FILE_ROW_DROPPABLE, destinationOf, parentOf,
} from "../src/agent-workspace.js";
import { emptyConversationState, applyConversationEvent, conversationFromEntriesPage } from "../src/agent-conversation.js";
import { closeConversationStreams, openConversationStream } from "../src/agent-chat.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const src = async (file) => await readFile(join(webRoot, file), "utf8");
const mainSource = await src("src/main.jsx");
const chatSource = await src("src/agent-chat.js");
const surfaceSource = await src("src/agent-chat-surface.jsx");
const listSource = await src("src/agent-chat-list.jsx"); // eslint-disable-line @typescript-eslint/no-unused-vars
const composerSource = await src("src/agent-chat-composer.jsx"); // eslint-disable-line @typescript-eslint/no-unused-vars
const actionsSource = await src("src/agent-actions.js");
const agentSource = await src("src/agent.jsx");
const panelSource = await src("src/agent-workspace-panel.jsx");
const rosterSource = await src("src/agent-roster.jsx");
const pureSource = await src("src/agent-workspace.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp190-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function workspaceSurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: [
        'export { MessageList } from "./src/agent-chat-list.jsx";',
        'export { ChatComposer } from "./src/agent-chat-composer.jsx";',
        'export { AgentChatSurface } from "./src/agent-chat-surface.jsx";',
        'export { WorkspaceBrowser } from "./src/agent-workspace-panel.jsx";',
        'export { MemberRoster, MemberSidePanelBody } from "./src/agent-roster.jsx";',
        'export { MemberAgentEntry } from "./src/agent.jsx";',
      ].join("\n"),
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "workspace.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "workspace.built.mjs"));
  return Surface;
}

/* ---- fixtures of record -------------------------------------------------- */

const TREE_READ = [
  { path: "snek", kind: "dir", name: "snek" },
  { path: "snek/castles", kind: "dir", name: "castles" },
  { path: "snek/empty", kind: "dir", name: "empty" },
  { path: "loose/scan.pdf", kind: "file", name: "scan.pdf", at: "2026-12-11T09:00:00.000Z", size: 2048, mime: "application/pdf" },
  { path: "snek/castles/report.html", kind: "file", name: "report.html", at: "2026-12-13T18:00:00.000Z", size: 90, mime: "text/html", provenance: { label: "Snek castle plans", via: "agent-tool", at: "2026-12-13T18:00:00.000Z" } },
  { path: "snek/plan.txt", kind: "file", name: "plan.txt", at: "2026-12-12T10:00:00.000Z", size: 12, mime: "text/plain", provenance: null },
];

const DELIVERY_ENTRY = {
  id: "e_del", role: "tool", tool: WORKSPACE_DELIVER_TOOL,
  args: { path: "porch/report-1.txt", note: "Here is the report from the porch sensors." },
  text: JSON.stringify({ ok: true, result: { delivered: true } }), topic: "porch", at: "2026-12-12T10:00:01.000Z",
};
const OTHER_TOOL_ENTRY = {
  id: "e_tool", role: "tool", tool: "home_list_devices",
  args: {},
  text: JSON.stringify({ ok: true, result: { devices: ["Porch light"] } }), topic: "porch", at: "2026-12-12T10:00:00.000Z",
};

/* ---- the pure module ----------------------------------------------------- */

test("pure ac (PORCH-239): the render tree is the agent's real paths — files inside their real folders, folders first per level, and the bare names carry no extension", () => {
  const nodes = workspaceTreeNodes(TREE_READ);
  assert.deepEqual(nodes.map((node) => node.path), ["loose", "snek"], "the root level carries the real folders first, by their own names — no project grouping, no unfiled bucket, no second hierarchy");
  const snek = nodes.find((node) => node.path === "snek");
  assert.deepEqual(snek.children.map((node) => node.kind), ["dir", "dir", "file"], "the level settles folders first, then files");
  assert.deepEqual(snek.children.map((node) => node.name), ["castles", "empty", "plan"], "a file's display name carries NO extension — the bare row of record");
  const castles = snek.children.find((node) => node.path === "snek/castles");
  assert.deepEqual(castles.children.map((node) => node.rawName), ["report.html"]);
  const report = castles.children[0];
  assert.deepEqual([report.name, report.size, report.mime], ["report", 90, "text/html"], "the row carries exactly what the browser renders — icon plus name, with the meta held for the hover card");
  assert.deepEqual(report.provenance, { label: "Snek castle plans", via: "agent-tool", at: "2026-12-13T18:00:00.000Z" }, "the originating provenance rides the row for the hover card");
  assert.equal(snek.fileCount, 2, "a folder's file count composes its nested files (meta, never a rendered row)");
  assert.equal(nodes.find((node) => node.path === "loose").fileCount, 1);
  // The empty folder shows itself as structure — but the empty-state law
  // reads: a tree of empty folders is not a workspace of files.
  assert.equal(snek.children.find((node) => node.path === "snek/empty").fileCount, 0);
  assert.equal(treeIsEmpty(nodes), false);
  assert.equal(treeIsEmpty(workspaceTreeNodes([])), true);
  assert.equal(treeIsEmpty(workspaceTreeNodes(null)), true);
  // A root-level file renders bare; a nameless row derives from its path;
  // pathless rows drop, never guessed into shape.
  assert.deepEqual(workspaceTreeNodes([{ path: "top.md", kind: "file", name: "top.md", size: 1, mime: "text/markdown" }]).map((node) => node.name), ["top"]);
  const inferred = workspaceTreeNodes([{ path: "a/f.txt", kind: "file" }]);
  assert.deepEqual(inferred.map((node) => node.path), ["a"], "the real parent folder carries the file (the tree composes exactly as the paths hold them)");
  assert.deepEqual(inferred[0].children.map((node) => node.rawName), ["f.txt"]);
  assert.deepEqual(workspaceTreeNodes([{ kind: "file", name: "x" }, { path: "" }]), [], "rows without a renderable path drop — nothing invented");
  // The render-name law: a dotfile renders whole; a multi-suffix stem
  // strips its last suffix only; a trailing dot is not a separator.
  assert.equal(renderNameOf(".gitignore"), ".gitignore");
  assert.equal(renderNameOf("archive.tar.gz"), "archive.tar");
  assert.equal(renderNameOf("readme."), "readme.");
  assert.equal(treeFileNodes(nodes).length, 3, "the sweep counts every file row of the tree");
});

test("pure ac (PORCH-239): one prefix icon family per file type — mime decides, the extension settles, and the unknown rides the generic file icon", () => {
  assert.equal(fileIconKindOf({ mime: "application/pdf", name: "report.pdf" }), "pdf");
  assert.equal(fileIconKindOf({ mime: "image/png", name: "photo.png" }), "image");
  assert.equal(fileIconKindOf({ mime: "video/mp4", name: "clip" }), "video");
  assert.equal(fileIconKindOf({ mime: "", name: "clip.mp4" }), "video", "the extension settles an unknown mime");
  assert.equal(fileIconKindOf({ mime: "audio/mpeg", name: "song.mp3" }), "audio");
  assert.equal(fileIconKindOf({ mime: "", name: "sheet.xlsx" }), "sheet");
  assert.equal(fileIconKindOf({ mime: "text/csv", name: "table.csv" }), "sheet");
  assert.equal(fileIconKindOf({ mime: "application/json", name: "data.json" }), "code");
  assert.equal(fileIconKindOf({ mime: "text/plain", name: "plan.txt" }), "doc");
  assert.equal(fileIconKindOf({ mime: "application/zip", name: "bundle.zip" }), "archive");
  assert.equal(fileIconKindOf({ mime: "", name: "mystery" }), "file", "the unknown renders the generic file icon — never a broken image, never a guess");
  assert.equal(fileIconKindOf({ mime: "application/octet-stream", name: "blob.bin" }), "file");
});

test("pure ac (PORCH-239): the open/closed folders persist client-local, keyed per scope and surface origin — one member's set never leaks into another's", () => {
  const backing = new Map();
  const storage = { getItem: (key) => backing.get(key) ?? null, setItem: (key, value) => backing.set(key, String(value)) };
  assert.equal(expandedFoldersKeyOf("https://hub.family", "did-scope"), "porchlight:https://hub.family:agent-workspace-expanded:did-scope", "the key carries the surface origin AND the member scope");
  assert.equal(expandedFoldersKeyOf("", ""), "porchlight:agent-workspace-expanded:default", "a bare scope keys the default slot");
  const keyA = expandedFoldersKeyOf("https://hub.family", "scope-a");
  const keyB = expandedFoldersKeyOf("https://hub.family", "scope-b");
  saveExpandedFolders(storage, keyA, new Set(["snek", "snek/castles"]));
  assert.equal(loadExpandedFolders(storage, keyA).has("snek/castles"), true, "the open folders survive the round-trip — navigate-away, return, and reload ride the same set");
  assert.deepEqual([...loadExpandedFolders(storage, keyB)], [], "another scope reads its own empty set — one member's tree never leaks into another's");
  assert.deepEqual([...loadExpandedFolders(storage, keyA)], ["snek", "snek/castles"], "the full set is written back — there is no delta");
  // Unreadable storage never throws, and the honest default is the empty set.
  assert.deepEqual([...loadExpandedFolders(null, keyA)], []);
  assert.deepEqual([...loadExpandedFolders({ getItem: () => "not json" }, keyA)], []);
  saveExpandedFolders(null, keyA, new Set(["x"]));
  saveExpandedFolders(storage, expandedFoldersKeyOf("https://hub.family", ""), [3, null, true, "kept"]);
  assert.deepEqual([...loadExpandedFolders(storage, expandedFoldersKeyOf("https://hub.family", ""))], ["kept"], "junk entries never ride the set");
});

test("pure ac: the delivery-row fact comes from the entry's own args — file rows only for workspace_deliver, the generic tool row stays for every other tool", () => {
  const delivery = workspaceDeliveryFile(DELIVERY_ENTRY);
  assert.deepEqual(delivery, { path: "porch/report-1.txt", name: "report-1.txt", note: "Here is the report from the porch sensors." });
  assert.equal(workspaceDeliveryFile(OTHER_TOOL_ENTRY), null, "another tool's row never renders as a file row");
  assert.equal(workspaceDeliveryFile({ role: "user", tool: WORKSPACE_DELIVER_TOOL, args: { path: "x" } }), null, "only role: tool rows render the delivery window");
  assert.equal(workspaceDeliveryFile({ role: "tool", text: "not deliver" }), null);
  assert.equal(workspaceDeliveryFile({ role: "tool", tool: WORKSPACE_DELIVER_TOOL, args: { note: "no path" } }), null, "a delivery without a nameable path stays the generic row");
  // A string args body (an old projection) parses; a broken one never throws.
  assert.deepEqual(workspaceDeliveryFile({ role: "tool", tool: WORKSPACE_DELIVER_TOOL, args: '{"path":"a/b.txt"}' }), { path: "a/b.txt", name: "b.txt", note: null });
  assert.equal(workspaceDeliveryFile({ role: "tool", tool: WORKSPACE_DELIVER_TOOL, args: "not json" }), null);
});

test("pure ac: the intake attachment of record — the answer's landed path rides the NEXT send and nothing else", () => {
  const answer = { file: { path: "porch/scan.pdf", name: "scan.pdf", size: 3, at: "2026-12-13T20:00:00.000Z", mime: "application/pdf", created: true }, parse: null };
  const pending = attachmentFromIntake(answer);
  assert.deepEqual(pending, { name: "scan.pdf", path: "porch/scan.pdf" });
  assert.deepEqual(attachmentPayloadOf(pending), { path: "porch/scan.pdf" }, "the send payload carries the path only");
  assert.equal(attachmentPayloadOf({ name: "x" }), null, "a pending attachment without a path sends nothing");
  assert.equal(attachmentPayloadOf(null), null);
  assert.equal(attachmentFromIntake({}), null, "a refused intake builds no attachment");
  assert.equal(attachmentFromIntake({ file: { name: "only name" } }), null);
  assert.equal(parseRefusalCopy({ parseRefused: { code: "E_PARSE_UNSUPPORTED", message: "That format has no parser here." } }), "That format has no parser here.", "the refusal copy is the server's own message verbatim");
  assert.equal(parseRefusalCopy({}), null);
});

test("pure ac: the governance numbers — usage against quota renders plainly, and the quota edit commits a positive byte value or a clear", () => {
  assert.equal(quotaUsageLine({ memberId: "m1", memberName: "Ada", usedBytes: 2048, quotaBytes: 10240 }), "2 KB of 10 KB used");
  assert.equal(quotaUsageLine({ memberId: "m1", usedBytes: 500, quotaBytes: null }), "500 B used — no quota set");
  assert.equal(quotaUsageLine({ memberId: "m1", usedBytes: 0, quotaBytes: 5 }), "0 B of 5 B used");
  assert.equal(quotaByteValue(" 1024 "), 1024, "a positive byte quota commits");
  assert.equal(quotaByteValue("1024.9"), 1024, "a byte quota floors to whole bytes");
  assert.equal(quotaByteValue(""), null, "a cleared field commits the clear (null)");
  assert.equal(quotaByteValue("-5"), undefined, "a negative number is not an edit");
  assert.equal(quotaByteValue("0"), undefined, "zero is not a positive quota");
  assert.equal(quotaByteValue("peanuts"), undefined, "non-numbers commit nothing");
  assert.equal(fileNameOf("/a/b/report-1.txt"), "report-1.txt");
  assert.equal(fileNameOf("report-1.txt"), "report-1.txt");
  assert.equal(fileNameOf(""), null);
});

test("pure ac: the delivery row's facts ride the conversation state machine — the envelope entry carries its tool name and args to the renderer", () => {
  const page = conversationFromEntriesPage({ entries: [
    { id: "e_user", role: "user", text: "Send me the report", topic: "porch", at: "2026-12-12T09:00:00.000Z" },
    DELIVERY_ENTRY,
  ], hasMore: false, session: { id: "s2", label: "Porch lights" } }, "s2");
  const row = page.entries.find((entry) => entry.entry.id === "e_del");
  assert.equal(row.entry.tool, WORKSPACE_DELIVER_TOOL);
  assert.deepEqual(row.entry.args, { path: "porch/report-1.txt", note: "Here is the report from the porch sensors." });
  assert.ok(workspaceDeliveryFile(row.entry), "the rendered row derivable from the pane's own entries");
  // The live wire path: the conversation.tool envelope rides the same facts.
  let state = emptyConversationState();
  state = applyConversationEvent(state, { type: "conversation.tool", did: "d", session: "s2", entry: OTHER_TOOL_ENTRY });
  state = applyConversationEvent(state, { type: "conversation.tool", did: "d", session: "s2", entry: DELIVERY_ENTRY });
  assert.equal(state.entries.length, 2);
  assert.equal(state.entries.find((entry) => entry.entry.tool === WORKSPACE_DELIVER_TOOL) !== undefined, true);
});

/* ---- the conversation stream's file-row branch ---------------------------- */

test("pane ac: a workspace_deliver tool entry renders as a FILE ROW with view + download riding the row; every other tool row stays the compact muted line", async () => {
  const { MessageList } = await workspaceSurface();
  const state = conversationFromEntriesPage({ entries: [OTHER_TOOL_ENTRY, DELIVERY_ENTRY], hasMore: false, session: { id: "s2", label: "Porch lights" } }, "s2");
  let download = null;
  const html = renderToString(React.createElement(MessageList, {
    agent: { agentId: "a", name: "Rosie" },
    conversation: state,
    onFileAction: (path, mode) => { download = `${path}|${mode}`; },
  }));
  assert.match(html, /data-testid="workspace-file-row"/, "the delivery window renders as a file row, not a generic tool row");
  assert.ok(html.includes("report-1.txt"), "the file's name renders (the args path's last segment)");
  assert.ok(html.includes("Here is the report from the porch sensors."), "the note renders");
  assert.match(html, /data-testid="workspace-file-row-view"/, "view rides the row");
  assert.match(html, /data-testid="workspace-file-row-download"/, "download rides the row");
  assert.ok(!html.includes("workspacerow") && html.includes('data-testid="tool-row"'), "the pane's ToolRow branch stays for every other tool");
  assert.equal((html.match(/data-testid="workspace-file-row-view"/g) ?? []).length, 1, "exactly the deliver tool's row swapped — no second copy of the links anywhere");
  assert.equal(download, null, "the row's actions dispatch through onFileAction only on click (the capture is the render-side seam)");
});

/* ---- the workspace browser panel ------------------------------------------ */

test("pane ac (PORCH-239): the browser renders the real folder tree with bare rows — type icon plus the name only, zero icon-fetch, no size, no date, no label, no row buttons, no extension", async () => {
  const { WorkspaceBrowser } = await workspaceSurface();
  let actions = [];
  // The expansion set rides the storage-like of record — SSR renders with
  // the preloaded open folders (the browser's own first paint after the
  // member opened their tree).
  const storage = {
    getItem: (key) => (key === "porchlight:agent-workspace-expanded:default" ? JSON.stringify(["snek", "snek/castles", "loose"]) : null),
    setItem: () => {},
  };
  const html = renderToString(React.createElement(WorkspaceBrowser, {
    entries: TREE_READ,
    storage,
    onFileAction: (path, mode) => actions.push(`${mode}:${path}`),
  }));
  assert.match(html, /data-testid="workspace-panel"/);
  assert.match(html, /data-testid="workspace-refresh"/);
  assert.match(html, /data-testid="workspace-folder"/, "the real folders render as folder rows over the real structure");
  assert.ok(html.includes(">snek<") && html.includes(">castles<"), "the real folder names render");
  assert.equal((html.match(/data-testid="workspace-file"/g) ?? []).length, 3, "every file renders inside its real folder");
  assert.equal((html.match(/data-testid="workspace-file-name"/g) ?? []).length, 3);
  assert.ok(html.includes(">report<"), "the bare name renders WITHOUT its extension");
  assert.doesNotMatch(html, />[a-z0-9-]+\.[a-z0-9]+</, "no extension renders as visible text anywhere in the tree (the bare-row law)");
  assert.equal((html.match(/data-testid="workspace-file-icon"/g) ?? []).length, 3, "the type prefix icon rides every file row");
  // Bare rows: nothing else renders — no size, no modified date, no
  // conversation label, no action buttons, no project grouping, no
  // unfiled bucket.
  for (const marker of ["workspace-project", "workspace-unfiled", "workspace-row-eye", "workspace-row-kebab", "workspace-row-triggers", "workspace-hover-card"]) {
    assert.ok(!html.includes(`data-testid="${marker}"`), `no meta, project grouping, or action rides the row at rest (${marker} is hover-time or retired)`);
  }
  assert.ok(!html.includes("90 B") && !html.includes("Modified"), "no size or date renders on the rows");
  assert.equal(actions.length, 0, "the row dispatches nothing itself (SSR runs no handlers; the triggers are hover-time)");
  // Zero icon-fetch: the icons are the app's own bundled assets — no <img>
  // with a remote src anywhere in the panel's source, and no per-file
  // byte-count fetch surface.
  assert.doesNotMatch(panelSource, /<img|src=https?:|"https?:[^"]*\.(png|svg|gif)/i, "zero icon-fetch — the icons ride the bundle, nothing is fetched at runtime");
  const empty = renderToString(React.createElement(WorkspaceBrowser, { entries: [] }));
  assert.match(empty, /No workspace files yet/, "the empty browser speaks its own state — never silent");
  const broken = renderToString(React.createElement(WorkspaceBrowser, { entries: null, error: "The hub refused the read." }));
  assert.match(broken, /The hub refused the read\./, "a refused read renders the hub's plain language");
  // The panel never renders file contents or a share affordance in V1.
  assert.doesNotMatch(panelSource, /\bshare\b|\bgrant\b|\binvite\b/i, "no share affordance exists in V1 — no route grants another member access");
});

test("pane ac (PORCH-277): no chevron anywhere, the folder icon stays as the open/close indicator, and the folder row is the one-click affordance", async () => {
  // The ruling of record (Brian, Dec 18: "let's get rid of the carrot, but
  // make sure the folder still opens with one click"; the same-day
  // correction: "I still want the folder icon. that's important. that shows
  // open and close."). The DOM sweep is two-sided: chevrons fail it, and a
  // folder row missing its state-reactive folder icon fails it too.
  const { WorkspaceBrowser } = await workspaceSurface();
  const storage = {
    getItem: (key) => (key === "porchlight:agent-workspace-expanded:default" ? JSON.stringify(["snek", "snek/castles", "loose"]) : null),
    setItem: () => {},
  };
  const html = renderToString(React.createElement(WorkspaceBrowser, { entries: TREE_READ, storage }));
  // Side one of the sweep: no chevron/caret glyph and no chevron affordance
  // chrome (the old control's Expand/Collapse labels included) on any row.
  assert.doesNotMatch(html, /chevron|caret/i, "no chevron/caret renders on any row");
  assert.doesNotMatch(html, /aria-label="(Expand|Collapse) folder"/, "the chevron's own affordance chrome left with it");
  // Side two of the sweep: every folder row carries its state-reactive
  // folder icon — the open-folder variant expanded, the closed variant
  // collapsed (4 folders in TREE_READ: 3 open, snek/empty collapsed).
  assert.equal((html.match(/data-testid="workspace-folder-icon"/g) ?? []).length, 4, "the folder icon rides every folder row");
  assert.equal((html.match(/data-testid="workspace-folder-icon" data-open="true"/g) ?? []).length, 3, "the open-folder variant renders on the expanded folders");
  assert.equal((html.match(/data-testid="workspace-folder-icon" data-open="false"/g) ?? []).length, 1, "the closed-folder variant renders on the collapsed folder");
  assert.equal((html.match(/data-testid="workspace-folder"/g) ?? []).length, 4, "every folder row renders its real path");
  // File rows keep their type-prefix icons untouched (the folder icon
  // governs folder rows; the type icons govern files).
  assert.equal((html.match(/data-testid="workspace-file-icon"/g) ?? []).length, 3, "the file rows keep their type prefix icons");
  // The source of record: no chevron material anywhere in the panel, the
  // folder icon is state-reactive, and the row itself is the single toggle
  // affordance — one click expands, the next click collapses.
  assert.doesNotMatch(panelSource, /Chevron|ExpandMore/, "no chevron icon exists in the panel's source");
  assert.match(panelSource, /data-testid="workspace-folder"[\s\S]{0,400}?onClick=\{\(\) => \{ if \(!ghost\) onToggle\(node\.path\); \}\}/, "one click on the folder row toggles it — the row is the affordance");
  assert.doesNotMatch(panelSource, /aria-label=\{open \? "Collapse folder" : "Expand folder"\}/, "no second toggle control renders beside the row");
});

test("pane ac (PORCH-277 follow-up): directory rows carry their 5px left padding, the browser rows have no bottom borders, and the hover triggers carry no bounding box", async () => {
  // Brian's user-testing notes (Dec 19): "Padding is now off. Let's make
  // sure there's a 5px left padding on directories. Also get rid of all
  // bottom borders — they're unnecessary for file browsing. Also when
  // hovering over items that have ... and [eye] they jump in size because
  // the bounding boxes for those images are too big — get rid of the
  // hovering bounding boxes so the size of the file browser doesn't jump."
  const { WorkspaceBrowser } = await workspaceSurface();
  const storage = { getItem: () => null, setItem: () => {} };
  const html = renderToString(React.createElement(WorkspaceBrowser, { entries: TREE_READ, storage }));
  assert.match(html, /data-testid="workspace-folder"/, "the browser renders (SSR holds no styles; the row laws are asserted on the source of record)");
  // The 5px left padding on directories: the folder row's pl composes the
  // 5px base plus the 14px-per-depth indent; file rows keep their own base.
  assert.match(panelSource, /pl: `\$\{depth \* 14 \+ 5\}px`/, "directory rows carry the 5px left padding");
  assert.match(panelSource, /pl: `\$\{8 \+ depth \* 14\}px`/, "file rows carry their own left padding");
  // No bottom borders on the browser rows: the row sx composes py/pr/pl
  // WITHOUT any borderBottom/borderColor divider material.
  assert.match(panelSource, /pl: `\$\{depth \* 14 \+ 5\}px`, minWidth: 0, cursor: "pointer"/, "the folder row's spacing lands borderless");
  assert.match(panelSource, /pl: `\$\{8 \+ depth \* 14\}px`, minWidth: 0, cursor: "pointer"/, "the file row's spacing lands borderless");
  assert.doesNotMatch(panelSource, /.{0,80}pl: `\$\{(8 \+ )?depth \* 14\+? ?5?\}px`, borderBottom/s, "no row spacing line carries a bottom border");
  // The hover triggers carry NO bounding box: fixed 20x20, zero padding,
  // transparent at rest AND on hover, ripple disabled (no MUI hover circle).
  assert.match(panelSource, /const boxSx = \{\s*\n\s*width: 20, height: 20, p: 0, borderRadius: 1,\s*\n\s*color: "text\.secondary", bgcolor: "transparent",\s*\n\s*"&:hover": \{ bgcolor: "transparent", color: "text\.primary" \}/, "the trigger box is the fixed transparent one");
  assert.equal((panelSource.match(/disableRipple data-testid="workspace-row-(eye|kebab)"/g) ?? []).length, 2, "both triggers kill the ripple circle");
  assert.doesNotMatch(panelSource, /sx=\{\{ p: 0\.25 \}\}/, "the old unpinned paddings are gone — no theme-sized button box can reappear");
});

test("pane ac (PORCH-278): the row-hover affordance of record — exactly the eye + kebab inline on files and folders, the kebab expands the ops IN-ROW overlaying the name, collapse on outside click/Escape/second kebab click, the retired hover card renders nowhere, and the pointer cursor law holds", async () => {
  const { WorkspaceBrowser } = await workspaceSurface();
  const storage = { getItem: () => null, setItem: () => {} };
  const html = renderToString(React.createElement(WorkspaceBrowser, { entries: TREE_READ, storage }));
  assert.match(html, /data-testid="workspace-panel"/, "the browser renders with the triggers at hover-time — SSR holds no hover state");
  // The hover card is RETIRED of record (Brian, Dec 18: "let's get rid of
  // the hover card"): the card component and its DOM never render anywhere
  // in the panel — no card component, no card testid, no meta display.
  assert.doesNotMatch(panelSource, /WorkspaceHoverCard|workspace-hover-card/, "the retired hover card renders nowhere — the class is gone from the panel");
  // Exactly two triggers on hover, files and folders alike: the eye + the
  // kebab — no text labels, no tooltips, no fly-out panel.
  assert.match(panelSource, /function RowHoverTriggers/, "the inline trigger pair is the panel's own component");
  assert.equal((panelSource.match(/data-testid="workspace-row-eye"/g) ?? []).length, 1, "one eye of record on the file-and-folder trigger set");
  assert.equal((panelSource.match(/data-testid="workspace-row-kebab"/g) ?? []).length, 1, "one kebab of record");
  assert.doesNotMatch(panelSource, /<Tooltip|Tooltip\b.*@mui|MuiTooltip/, "no tooltip chrome rides the panel — icons only");
  // The kebab expands IN-ROW: the ops overlay the name area (the name's own
  // layout slot carries the overlay) — never a fly-out card.
  assert.match(panelSource, /function RowKebabOps/, "the in-row ops overlay is the expansion of record");
  assert.match(panelSource, /position: "absolute", inset: 0/, "the ops overlay the name area in the SAME row");
  assert.match(panelSource, /kebabOpen && <RowKebabOps file=\{file\} controls=\{controls\} \/>/, "files expand their ops in the name slot");
  assert.match(panelSource, /kebabOpen && <RowKebabOps file=\{node\} controls=\{ctl\} \/>/, "folders expand their ops in the name slot");
  // The remaining ops per row class: files carry save, rename, delete —
  // folders carry rename, delete ONLY (no save/download on the folder set).
  assert.match(panelSource, /file\.kind !== "dir" && \(\s*\n\s*<IconButton size="small" data-testid="workspace-file-download"/, "the save rides files only");
  assert.equal((panelSource.match(/data-testid="workspace-file-rename"/g) ?? []).length, 1, "one rename op in the expansion set");
  assert.equal((panelSource.match(/data-testid="workspace-file-delete"/g) ?? []).length, 1, "one delete op in the expansion set");
  // Collapse of record: outside click, Escape, or a second kebab click.
  assert.match(panelSource, /"pointerdown", onPointerDown, true/, "outside click collapses the expansion");
  assert.match(panelSource, /if \(event\.key === "Escape"\) setKebab\(null\)/, "Escape collapses the expansion");
  assert.match(panelSource, /current === path \? null : path/, "a second kebab click collapses (the toggle) — the same click also arms another row");
  // The eye per row class: images to the viewer, html to the new-tab law,
  // others to the ordinary view; the folder's eye IS the open action.
  assert.match(panelSource, /function viewOf\(/, "the hover trigger's view composes the type-appropriate law");
  assert.match(panelSource, /if \(onImageView && kind === "image"\) onImageView\(file\)/, "an image's view rides the full-screen viewer mount");
  assert.match(panelSource, /if \(!open\) onToggle\(node\.path\)/, "the folder's eye resolves to the folder's native open action");
  // The operations ride the SAME member-acting handlers the context menu
  // runs — one operation set, three triggers (eye, kebab expansion,
  // context menu), never parallel mechanisms.
  assert.match(panelSource, /controls\?\.onRename\?\.\(file\)/, "the expansion's rename rides the member-acting rename handler");
  assert.match(panelSource, /controls\?\.onDelete\?\.\(file\)/, "the expansion's delete rides the member-acting delete handler");
  assert.match(panelSource, /controls\?\.onFileAction\?\.\(file\.path, "download", file\.rawName\)/, "the expansion's save rides the member-scoped serving route");
});

test("pane ac (PORCH-278): the pointer cursor law — every workspace row renders the pointer for mouse users, folders included, and the text/I-beam cursor never renders on a row", async () => {
  // The ruling of record (Brian, Dec 18: "we need a cursor icon for the
  // mouse, not text."). Both row families carry `cursor: "pointer"`; no
  // text-selection cursor composes anywhere on the rows.
  const pointerSites = (panelSource.match(/cursor: "pointer"/g) ?? []).length;
  assert.ok(pointerSites >= 2, `every workspace row family carries the pointer cursor (${pointerSites} sites: files and folders)`);
  assert.doesNotMatch(panelSource, /cursor: "text"/, "the text/I-beam cursor never renders on any workspace row");
});

test("pane ac (PORCH-239, carried through 278): the row-hover affordance's rename and delete ride their dialogs — delete carries its plain confirm and the irreversible-in-V1 copy, and a refusal renders the hub's own words", () => {
  assert.match(panelSource, /data-testid="workspace-rename-dialog"/);
  assert.match(panelSource, /data-testid="workspace-rename-input"/, "the rename dialog carries the member's edit field");
  assert.match(panelSource, /data-testid="workspace-rename-submit"/);
  assert.match(panelSource, /data-testid="workspace-delete-dialog"/);
  assert.match(panelSource, /data-testid="workspace-delete-confirm"/);
  assert.match(panelSource, /This cannot be undone/, "the confirm names the irreversible-in-V1 shape plainly");
  assert.match(panelSource, /dialog\.error/, "the dialog renders the hub's own refusal verbatim — no invented stand-in copy");
});

/* ---- the composer's intake ------------------------------------------------ */

test("pane ac: the composer carries the attach affordance, the pending attachment chip, and a refusal's plain language inline near the composer", async () => {
  const { ChatComposer } = await workspaceSurface();
  const html = renderToString(React.createElement(ChatComposer, {
    agent: { name: "Rosie" },
    attachment: { name: "scan.pdf", path: "porch/scan.pdf" },
    onSend: () => {}, onAttach: () => {},
  }));
  assert.match(html, /data-testid="workspace-intake"/, "the attach affordance rides the composer");
  assert.match(html, /data-testid="workspace-intake-input"/, "the hidden file input rides the affordance");
  assert.match(html, /scan\.pdf/, "the landed file's name rides the chip");
  assert.match(html, /data-testid="chat-attachment-chip"/);
  const refused = renderToString(React.createElement(ChatComposer, {
    agent: { name: "Rosie" },
    intakeError: "That file is over the workspace's 50 MiB per-file ceiling.",
    onSend: () => {}, onAttach: () => {},
  }));
  assert.match(refused, /data-testid="chat-intake-error"/);
  assert.ok(refused.includes("50 MiB"), "the hub's plain-language refusal renders verbatim and nothing sends");
  const bare = renderToString(React.createElement(ChatComposer, { agent: { name: "Rosie" }, onSend: () => {} }));
  assert.doesNotMatch(bare, /data-testid="chat-attachment-chip"/, "no pending attachment, no chip");
});

/* ---- the wire pass-through ------------------------------------------------- */

test("wire ac: the conversation:send pass-through — the attachment rides the NEXT send exactly as { path }", async () => {
  assert.match(chatSource, /attachment: \{ path: message\.attachment\.path \}/,
    "the socket seam passes the attachment through unchanged");
  assert.match(agentSource, /attachmentPayloadOf\s*\(\s*payload\?\.\s*attachment/);

  // Functional: the emit carries exactly { token, text, session, attachment }.
  const http = createServer();
  const io = new SocketIOServer(http, { serveClient: false });
  const sends = [];
  io.on("connection", (socket) => {
    socket.on("conversation:subscribe", (_payload, ack) => ack({ ok: true, did: "did:porchlight:member" }));
    socket.on("conversation:send", async (payload, ack) => { sends.push(payload); ack({ ok: true }); });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const stream = openConversationStream({
    url: `http://127.0.0.1:${http.address().port}`,
    getAuth: () => ({ token: "t1" }),
    onEvent: () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await stream.sendConversation({ text: "here is the file", session: "s2", attachment: { path: "porch/scan.pdf" } });
  assert.deepEqual(sends.at(-1), { token: "t1", text: "here is the file", session: "s2", attachment: { path: "porch/scan.pdf" } });
  await stream.sendConversation({ text: "plain send", session: "s2" });
  assert.equal("attachment" in sends.at(-1), false, "a send without a pending attachment rides no attachment field");
  await stream.sendConversation({ text: "nameless", session: "s2", attachment: {} });
  assert.equal("attachment" in sends.at(-1), false, "an attachment without a path is never emitted");
  closeConversationStreams();
  await new Promise((resolve) => { io.close(); http.closeAllConnections?.(); http.close(resolve); });
});

/* ---- the actions seam ------------------------------------------------------ */

test("actions ac: the intake upload rides the binary lane — the file's raw bytes and the name/mime/session headers", async () => {
  // The real agent-actions.js bundled with api.js's request replaced by an
  // inline recorder (the agent.test.js bundledActions pattern).
  const STUB = [
    "const record = [];",
    "export function recordOut() { return record; }",
    "async function request(connection, path, init = {}) {",
    "  const target = new URL(`/api/${String(path).replace(/^\\/+/, \"\")}`, connection.url);",
    "  record.push({ url: target.toString(), method: init.method ?? \"GET\", headers: init.headers ?? {}, body: init.body ?? null });",
    "  return { ok: true, file: { path: \"porch/scan.pdf\", name: \"scan.pdf\", size: 4, at: \"2026-12-13T20:00:00.000Z\", mime: \"application/pdf\", created: true } };",
    "}",
  ].join("\n");
  const real = await readFile(join(webRoot, "src", "agent-actions.js"), "utf8");
  // The seams are the module's relative import lines: api.js's request
  // replaced by the inline recorder (the agent.test.js bundledActions
  // pattern), and — since the PORCH-201 structured-schedule cutover — the
  // jobs-schedule.js copy⇄spec seam (this intake test never exercises the
  // job actions, so the resolver stubs honest nothing).
  const seeded = real
    .replace(/import \{[^}]*\} from "\.\/api\.js";/, `${STUB}\nconst markUnreachable = (cause) => cause;`)
    .replace(/import \{[^}]*\} from "\.\/jobs-schedule\.js";/, "const scheduleSpecOfCopy = () => null;")
    // PORCH-242: the destination-candidate mapping is jobs-editor-model's
    // pure half — this intake test never exercises it; honest empty rows.
    .replace(/import \{[^}]*\} from "\.\/jobs-editor-model\.js";/, 'const destinationCandidates = (conversationsRead, groupsRead) => ({ conversations: [], groups: [] });')
    // PORCH-281: the fallback payload helper rides the REAL pure model half
    // — the in-source relative path re-points at src/agent-model.js, and the
    // stdin bundle carries the web-root resolveDir (the agent.test.js
    // bundledActions pattern).
    .replace(/import \{ fallbackEntriesPayload \} from "\.\/agent-model\.js";/, 'import { fallbackEntriesPayload } from "./src/agent-model.js";');
  assert.notEqual(seeded, real, "the api.js import is the stub seam");
  const outfile = join(tmpRoot, "ws-actions.built.mjs");
  await build({
    stdin: { contents: seeded, resolveDir: webRoot, sourcefile: "agent-actions.js", loader: "js" },
    bundle: true, format: "esm", platform: "neutral", external: EXTERNALS, outfile, logLevel: "silent",
  });
  const mod = await import(join(tmpRoot, "ws-actions.built.mjs"));
  const active = { url: "https://hub.family", identityToken: "identity-session", identity: { id: "did:porchlight:member" } };
  const actions = mod.createAgentActions({ active });
  const file = { name: "scan.pdf", type: "application/pdf", arrayBuffer: async () => new Uint8Array([104, 105, 33, 33]).buffer };
  await actions.intakeWorkspaceFile(file, "s2");
  const record = mod.recordOut();
  const call = record.at(-1);
  assert.equal(call.method, "POST");
  assert.equal(call.url, "https://hub.family/api/agent/me/workspace/files");
  assert.deepEqual(call.headers, {
    "content-type": "application/octet-stream",
    "x-workspace-file-name": encodeURIComponent("scan.pdf"),
    "x-workspace-file-mime": "application/pdf",
    "x-workspace-session": "s2",
  }, "one call: the raw bytes body with the file's name, mime, and the CURRENT conversation's session in headers (PORCH-218: never the base64-in-JSON body that 413'd real files)");
  assert.ok(call.body instanceof ArrayBuffer || ArrayBuffer.isView(call.body), "the body is the file's raw bytes, not an encoding of them");
  assert.equal(new Uint8Array(call.body).length, 4);
  // The answer's landed file becomes the pending attachment of record.
  assert.deepEqual(attachmentFromIntake({ file: { path: "porch/scan.pdf", name: "scan.pdf" } }), { path: "porch/scan.pdf", name: "scan.pdf" });
});

test("wire ac: the actions seam rides the hub's JSON prefix with the identity bearer — the serving route is fetched, never an anchor href", () => {
  // PORCH-239: the browsing surface reads the member's REAL paths (the
  // tree read), and the card's rename/delete ride the member-acting
  // routes through the jailed seam.
  assert.match(actionsSource, /"agent\/me\/workspace\/tree"/, "the tree read rides the agent module's mount");
  assert.match(actionsSource, /"agent\/me\/workspace\/files"/);
  assert.match(actionsSource, /method: "PUT", body: JSON\.stringify\(\{ path, name \}\)/, "the rename rides the member-acting PUT through the jailed seam");
  assert.match(actionsSource, /method: "DELETE"/, "the delete rides the member-acting DELETE through the jailed seam");
  assert.doesNotMatch(actionsSource, /workspace\/mirror/, "the browsing surface reads the real paths, not the superseded mirror presentation");
  assert.match(actionsSource, /`agent\/me\/workspace\/file\?path=\$\{enc\(path\)\}&mode=/,
    "the view/download bytes ride the authorized rest route");
  assert.match(actionsSource, /authorization: `Bearer \$\{connection\.token\}`/,
    "the serving route fetch carries the identity bearer in its header");
  assert.match(actionsSource, /loadAgentRoster: \(\) => request\(connection\(\), "agent\/roster"\)/,
    "the merged per-member governance read rides the roster projection (GET agent/roster; no second per-member governance list)");
  assert.doesNotMatch(actionsSource, /loadWorkspaceGovernance/,
    "the retired per-member governance read renders nowhere");
  assert.match(actionsSource, /`agent\/workspace-governance\/\$\{enc\(memberId\)\}\/quota`/
    , "the quota write rides its own route with { quotaBytes }");
  // The intake upload rides the one-connection raw-bytes lane (the name/
  // mime/session in headers — PORCH-218); no multipart encoding anywhere.
  assert.doesNotMatch(actionsSource, /FormData/);
});

/* ---- the file-bytes lane (executed, PORCH-225) ------------------------------ */

test("wire ac (executed, PORCH-225): the workspace file-bytes fetch joins the /api mount — view and download compose the serving route the hub actually serves, and a refusal lands named", async () => {
  // The real agent-actions.js bundled whole (its only import, api.js, is
  // dependency-free). The earlier defect: authorizedBlob fetched the bare
  // module path (api.js's attempt() joins /api/; the blob lane did not),
  // so the hub's static/SPA fallback answered index.html with a 200 and
  // the workspace's open/download faces landed the app's boot lantern.
  await build({
    stdin: { contents: 'export { createAgentActions } from "./src/agent-actions.js";', resolveDir: webRoot, sourcefile: "entry.mjs", loader: "js" },
    bundle: true, format: "esm", platform: "neutral",
    outfile: join(tmpRoot, "actions.built.mjs"), logLevel: "silent",
  });
  const { createAgentActions } = await import(join(tmpRoot, "actions.built.mjs"));
  const actions = createAgentActions({ active: { url: "https://hub.family", identityToken: "tok-225", identity: { id: "did:porch:member" } } });
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), headers: init?.headers ?? {} });
    return { ok: true, blob: async () => new Blob(["the file's real bytes"], { type: "text/plain" }) };
  };
  try {
    const viewBlob = await actions.workspaceFileBytes("porch/report-1.txt", "view");
    const downloadBlob = await actions.workspaceFileBytes("porch/report-1.txt", "download");
    assert.equal(seen[0].url, "https://hub.family/api/agent/me/workspace/file?path=porch%2Freport-1.txt&mode=view",
      "the view fetch rides the /api mount (the bare path lands the SPA shell instead of the file)");
    assert.equal(seen[1].url, "https://hub.family/api/agent/me/workspace/file?path=porch%2Freport-1.txt&mode=download",
      "the download fetch rides the same mount with its own mode");
    assert.equal(seen[0].headers.authorization, "Bearer tok-225", "the identity bearer rides the header (an anchor href cannot)");
    assert.equal(await viewBlob.text(), "the file's real bytes", "the view face handles the served bytes");
    assert.equal(await downloadBlob.text(), "the file's real bytes", "the download face handles the served bytes");
  } finally {
    globalThis.fetch = realFetch;
  }
  // The refusal face (never-silent): a non-ok answer throws named —
  // the pane renders it in place, the loading presentation never persists.
  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: "That file is not yours to open.", code: "E_WORKSPACE_CROSS_MEMBER" }) });
  try {
    await assert.rejects(actions.workspaceFileBytes("other/secret.txt", "view"), (failure) =>
      failure.message === "That file is not yours to open." && failure.code === "E_WORKSPACE_CROSS_MEMBER" && failure.status === 403);
  } finally {
    globalThis.fetch = realFetch;
  }
});

/* ---- the pane wiring -------------------------------------------------------- */

test("wire ac: the pane wires the workspace to the surface — the ruled panel tab, the intake, and the file actions", () => {
  // PORCH-212: the workspace rides the ruled left panel's tab (no header
  // icon; the tab row is the panel's chrome). The ruled tab vocabulary is
  // the surface's own contract data: conversations home base first, then
  // jobs, workspace, and the projects tab beside the three.
  assert.match(surfaceSource, /key: "conversations", label: "Conversations", Icon: ForumOutlined/, "the conversations tab is home base");
  assert.match(surfaceSource, /key: "jobs", label: "Jobs", Icon: CalendarMonthOutlined/, "the jobs tab carries the ruled glyph");
  assert.match(surfaceSource, /key: "workspace", label: "Workspace", Icon: FolderOpenOutlined/, "the workspace tab carries the ruled glyph");
  assert.match(surfaceSource, /key: "projects", label: "Projects", Icon: WorkspacesOutlined/, "the projects tab rides beside the three");
  assert.doesNotMatch(surfaceSource, /data-testid="chat-workspace"/, "no workspace icon renders in the header row (the Dec 15 amendment)");
  assert.match(panelSource, /data-testid="workspace-panel"/, "the swapped panel carries its DOM name");
  assert.match(surfaceSource, /data-testid="left-panel-slot"/, "the desktop form carries the ruled left panel slot");
  assert.match(surfaceSource, /<PanelContent active=\{panel \?\? "projects"\}/, "the tabs swap the panel's content inside one slot (the Dec 16 reshape: the projects panel holds the slot on entry)");
  assert.match(surfaceSource, /data-testid="left-panel-drawer"/, "the mobile form rides the ruled drawer floor (the hamburger's opener)");
  // The header row stays visible through the swap: the swap changes only
  // the side panel, never the header or the stream.
  assert.match(agentSource, /actions\.intakeWorkspaceFile\(file, selectedIdRef\.current \?\? null\)/,
    "the intake POST carries the CURRENT conversation's session id — the provenance of record lands under the right conversation");
  assert.match(agentSource, /setWorkspaceAttachment\(null\)/, "the pending attachment clears after a successful send");
  assert.match(agentSource, /URL\.createObjectURL\(blob\)/,
    "the view opens the fetched bytes as a blob URL (an anchor href cannot carry the bearer)");
});

/* ---- the deep link ---------------------------------------------------------- */

test("wire ac: the /agent/workspace deep link enters the chat surface with the panel active; refresh preserves the panel; the exit affordance still exits", () => {
  assert.match(mainSource, /route\.startsWith\("\/agent\/workspace"\)/,
    "the /agent workspace prefix matches the existing /agent surface");
  assert.match(mainSource, /workspaceActive=\{route\.startsWith\("\/agent\/workspace"\)\}/,
    "the deep link seeds the panel (refresh preserves it)");
  // PORCH-194's jobs deep link and PORCH-212's projects deep link joined
  // the same route family — the chatSurface predicate carries the whole
  // family (/agent, the workspace, jobs, and projects deep links).
  assert.match(mainSource, /route === "\/agent" \|\| route\.startsWith\("\/agent\/workspace"\) \|\| route\.startsWith\("\/agent\/jobs"\) \|\| route\.startsWith\("\/agent\/projects"\)/,
    "the chat's own chrome carries every deep link of the family");
  // The exit affordance is the surface's own exit, not a workspace control.
  assert.match(surfaceSource, /data-testid="chat-exit"/);
  assert.match(agentSource, /onExit=\{\(\) => navigate\?\.\("\/timeline"\)\}/);
});

/* ---- the surfaced swap ------------------------------------------------------ */

test("pane ac: the surface swaps the panel — the workspace browser under its ruled tab while the stream, composer, and header row never move", async () => {
  const { AgentChatSurface } = await workspaceSurface();
  const state = conversationFromEntriesPage({ entries: [
    { id: "e_user", role: "user", text: "Send me the report", at: "2026-12-12T09:00:00.000Z" },
    DELIVERY_ENTRY,
  ], hasMore: false, session: { id: "s2", label: "Porch lights" } }, "s2");
  const workspaceProps = {
    entries: TREE_READ,
    attachment: null, intakeBusy: false, intakeError: "",
    onReload: () => {}, onFileAction: () => {},
    onRename: () => {}, onDelete: () => {},
    onAttach: () => {}, onClearAttachment: () => {},
  };
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: { agentId: "a_1", name: "Rosie" },
    conversation: state,
    conversations: [],
    streamState: { connected: true, established: true, attempts: 0 },
    sendBusy: false,
    workspace: workspaceProps,
    panel: "workspace",
    onPanelSelect: () => {},
    onSend: () => {},
  }));
  assert.match(html, /data-testid="workspace-panel"/, "the workspace browser occupies the ruled panel");
  assert.match(html, /data-testid="chat-conversation-header"/, "the header row stays visible through the swap");
  assert.match(html, /data-testid="panel-tab-workspace"/, "the workspace tab rides the panel");
  assert.match(html, /Message Rosie/, "the conversation stream is the panel home base — the composer stays pinned below the stream");
  assert.match(html, /data-testid="workspace-folder"/, "the REAL folder tree renders in the panel (the standard browser of record)");
  assert.match(html, />snek</, "the real folder names render inside the panel");
  const home = renderToString(React.createElement(AgentChatSurface, {
    agent: { agentId: "a_1", name: "Rosie" },
    conversation: state,
    conversations: [],
    streamState: { connected: true, established: true, attempts: 0 },
    sendBusy: false,
    workspace: { ...workspaceProps },
    panel: "conversations",
    onPanelSelect: () => {},
    onSend: () => {},
  }));
  assert.match(home, /data-testid="conversation-sidebar-expanded"/, "the home base holds the conversations panel — the conversations tab is the swap-back");
  assert.doesNotMatch(home, /data-testid="workspace-panel"/);
});

/* ---- the merged per-member governance (PORCH-274 → PORCH-333) ---------------- */

test("pane ac (PORCH-274 / PORCH-333): the redesigned roster rows carry the governance summary fields for every member — usage against quota, Lux, local-network; the quota edit moves into the side panel's Storage section, set or clear in MB or GB", async () => {
  const { MemberRoster, MemberSidePanelBody } = await workspaceSurface();
  const roster = renderToString(React.createElement(MemberRoster, {
    rows: [
      { memberId: "m1", memberName: "Ada", agentId: "agx", agentName: "Nova", migrationState: { state: "not-migrated" }, effectiveProfile: { name: "Family model", state: "assigned" }, lux: { composed: true }, workspaceUsage: 2048, workspaceQuota: 10240, localNetwork: { granted: false } },
      { memberId: "m2", memberName: "Grace", agentId: null, agentName: null, migrationState: { state: "not-migrated" }, effectiveProfile: { name: "Family model", state: "household-default" }, lux: { composed: false }, workspaceUsage: 512, workspaceQuota: null, localNetwork: { granted: false } },
    ],
    profiles: [],
    onOpenMember: () => {},
    onRefresh: () => {},
  }));
  assert.ok(roster.includes("Ada") && roster.includes("Grace"), "every member's row renders, agentless or not");
  assert.ok(roster.includes("2 KB of 10 KB used") && roster.includes("512 B used — no quota set"), "usage against quota renders as the numbers on both rows");
  assert.match(roster, /data-testid="member-row-storage"/, "the storage summary rides the compact row");
  assert.match(roster, /data-testid="member-row-lux"/, "the Lux badge rides the compact row");
  assert.match(roster, /data-testid="member-row-network"/, "the local-network state rides the compact row");
  // Governance is numbers only — no file names, no browsing, no downloads.
  assert.doesNotMatch(roster, /report\.html|plan\.txt|scan\.pdf|download/i, "no file material renders on the roster rows");
  assert.doesNotMatch(rosterSource, /workspaceFileBytes|workspace-file-row|mirror/i, "no file browsing exists owner-side on the roster");
  // The quota edit of record lives in the side panel's Storage section:
  // MB or GB (or bare bytes) in — BYTES out, converted at the existing
  // API boundary (the ONE workspace quota write). The section renders
  // collapsed: the collapsed row's summary carries the usage line; the
  // field and the clear affordance render when the owner expands it
  // (source-pinned — no interaction harness renders them).
  const panel = renderToString(React.createElement(MemberSidePanelBody, {
    member: { memberId: "m1", memberName: "Ada", agentName: "Nova", agentId: "agx", migrationState: { state: "not-migrated" }, workspaceUsage: 2048, workspaceQuota: 10240, localNetwork: { granted: false }, lux: { enabled: true, composed: true, self: false } },
    profiles: [],
    ownAssignment: null,
    householdDefaultName: null,
    busy: false,
    onClose: () => {},
  }));
  assert.match(panel, /data-testid="panel-section-storage"/, "the collapsed Storage section renders");
  assert.match(panel, /2 KB of 10 KB used/, "the collapsed row's summary carries the current usage against quota");
  assert.match(rosterSource, /data-testid="panel-quota-input"/, "the quota field renders in the expanded Storage section");
  assert.match(rosterSource, /data-testid="panel-quota-clear"/, "the quota clear affordance renders beside the field");
  assert.match(rosterSource, /Set or clear in MB or GB/, "the field labels the unit law in family language");
  assert.match(rosterSource, /helperText="Set or clear in MB or GB \(for example 500 MB or 2 GB\)\."/);
  const pure = await import("../src/agent-workspace.js");
  assert.equal(pure.quotaBytesFromUnits("500 MB"), 500 * 1024 * 1024, "MB converts to bytes at the API boundary");
  assert.equal(pure.quotaBytesFromUnits("2 GB"), 2 * 1024 * 1024 * 1024, "GB converts to bytes at the API boundary");
  assert.equal(pure.quotaBytesFromUnits("2048"), 2048, "bare byte numbers carry unchanged");
  assert.equal(pure.quotaBytesFromUnits(""), undefined, "an empty entry is not an edit");
  assert.equal(pure.quotaBytesFromUnits("-5"), undefined, "a negative entry is not a quota");
});

/* ---- the roster migration state (PORCH-282 → PORCH-333) --------------------- */

test("pane ac (PORCH-282 / PORCH-333): the migration state supersedes to the side panel's Workspace migration section — the one-line state of record plus a single \"Migration info\" affordance, the wizard as the open front door; the giant summary renders only behind it", async () => {
  const { MemberRoster, MemberSidePanelBody } = await workspaceSurface();
  const html = renderToString(React.createElement(MemberSidePanelBody, {
    member: { memberId: "m1", memberName: "Ada", agentId: "agx", agentName: "Nova", migrationState: { state: "migrated", sourceRuntime: "nanobot", counts: { sessions: 12, topics: 45, entries: 201, personaKeys: 2, profileKeys: 3, skills: 5 }, flags: [{ subject: "old session", reason: "carried only the old agent's machinery" }] }, workspaceUsage: 0, workspaceQuota: null, localNetwork: { granted: false }, lux: { enabled: true, composed: true, self: true } },
    profiles: [],
    ownAssignment: null,
    householdDefaultName: null,
    busy: false,
    onClose: () => {},
    onOpenWizard: () => {},
    onOpenMigrationView: () => {},
  }));
  assert.match(html, /Migrated from nanobot/, "the collapsed section's summary renders the one-line family-language state");
  assert.match(html, /data-testid="panel-section-migration"/, "the Workspace migration section renders (collapsed; the summary names the state of record)");
  assert.match(rosterSource, /data-testid="panel-migration-info"/, "the 'Migration info' affordance opens the view from the panel's expanded section");
  assert.match(rosterSource, /data-testid="panel-migration-open"/, "the section carries the wizard front door (Migrate workspace / View the running migration / Retry migration)");
  assert.ok(html.includes("Not migrated yet") || html.includes("Migrated"), "the section's summary names the migration state in plain language");
  assert.doesNotMatch(html, /12 sessions|45 topics|201 entries|persona keys|profile keys|5 skills/, "no migration detail list renders in the section itself");
  // The summary lives in the migration view of record (MigrationViewDialog),
  // unchanged by the redesign.
  const roster = renderToString(React.createElement(MemberRoster, {
    rows: [{ memberId: "m1", memberName: "Ada", agentId: "agx", agentName: "Nova", migrationState: { state: "migrated", sourceRuntime: "nanobot" }, effectiveProfile: { name: "Family model", state: "assigned" }, lux: { composed: true }, workspaceUsage: 0, workspaceQuota: null, localNetwork: { granted: false } }],
    profiles: [],
    onOpenMember: () => {},
    onRefresh: () => {},
  }));
  assert.doesNotMatch(roster, /Migrated from nanobot/, "the roster body no longer renders the migration line — it rides the panel's section");
  assert.doesNotMatch(html, /carried only the old agent's machinery/, "the flagged-item ledger renders only inside the view");
  // The privacy sweep posture carries on the section: zero endpoint, key,
  // auth-token, or DID strings — the context controls' plain unit word
  // ("(tokens)") is a count unit, never a secret of any class.
  assert.doesNotMatch(html, /did:|Bearer |sk-|endpoint|token(?!s)|apiKey/i, "no endpoint, key, auth-token, or DID strings render in the panel section");
});

/* ---- the workspace live transport (PORCH-202) ----------------------------- */

test("wire ac: the workspace stream — the workspace:subscribe family carries the change envelopes to the member's own channels; another member's fan-out drops", async () => {
  const http = createServer();
  const io = new SocketIOServer(http, { serveClient: false });
  let client = null;
  let subscribePayload = null;
  io.on("connection", (socket) => {
    socket.on("workspace:subscribe", (payload, ack) => {
      client = socket;
      subscribePayload = payload;
      ack({ ok: true, did: "did:porchlight:member" });
    });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { openWorkspaceStream, closeWorkspaceStreams } = await import("../src/agent-workspace-stream.js");
  const events = [];
  openWorkspaceStream({
    url: `http://127.0.0.1:${http.address().port}`,
    getAuth: () => ({ token: "w1" }),
    onEvent: (envelope) => events.push(envelope),
    log: { debug: () => {} },
  });
  await new Promise((resolve) => setTimeout(() => { assert.ok(client, "the client subscribed with the current credential"); resolve(); }, 300));
  assert.deepEqual(subscribePayload, { token: "w1" }, "the token rides the subscribe message, never the handshake");
  client.emit("workspace-event", { type: "workspace.change", action: "added", path: "notes/plan.md", name: "plan.md", did: "did:porchlight:member" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(events.length, 1, "the member's own change envelope rides through");
  assert.equal(events[0].action, "added");
  io.emit("workspace-event", { type: "workspace.change", action: "removed", path: "secret.md", did: "did:porchlight:other" });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(events.length, 1, "another member's change never reaches this member's panel");
  closeWorkspaceStreams();
  await new Promise((resolve) => { io.close(); http.closeAllConnections?.(); http.close(resolve); });
});

test("wire ac: the live seams ride the app-scope registries — no view opens a socket, no member is ever instructed to refresh", () => {
  // The application source opens each family's stream exactly once at app
  // scope and hands events through the actions seam.
  const mainSrc = mainSource;
  assert.match(mainSrc, /import \{ openJobsStream \} from "\.\/agent-jobs-stream\.js"/);
  assert.match(mainSrc, /import \{ openWorkspaceStream \} from "\.\/agent-workspace-stream\.js"/);
  assert.match(mainSrc, /const jobsRegistryRef = useRef\(\{ listeners: new Set\(\), state: null \}\)/);
  assert.match(mainSrc, /const workspaceRegistryRef = useRef\(\{ listeners: new Set\(\), state: null \}\)/);
  assert.match(mainSrc, /subscribeJobs: \(listener\)/, "the drawer subscribes through the actions seam");
  assert.match(mainSrc, /subscribeWorkspace: \(listener\)/, "the workspace panel subscribes through the actions seam");
  assert.equal((mainSrc.match(/openJobsStream\(/g) ?? []).length, 1, "ONE jobs stream per app");
  assert.equal((mainSrc.match(/openConversationStream\(/g) ?? []).length, 1, "ONE conversation stream per app (the discipline the seams share)");
  // The entry applies the envelopes live: created/updated/removed land in
  // place for both families; the run envelopes re-read their list of
  // record (the ONE hub order — event-triggered, never a poll cadence,
  // never a refresh instruction). PORCH-248: the workspace tree applies
  // its change envelopes IN PLACE too — never a refetch.
  assert.match(agentSource, /jobsRowsAfterEnvelope\(rows \?\? \[\], envelope\)/, "the drawer applies jobs envelopes in place");
  assert.match(agentSource, /type === "jobs\.run\.fired" \|\| type === "jobs\.run\.settled"/, "the run envelopes re-read the list of record");
  assert.match(agentSource, /entriesAfterEnvelope\(current, envelope\)/, "the workspace tree applies its change envelopes in place");
  assert.doesNotMatch(agentSource, /onEvent: \(envelope\) => \{[\s\S]{0,200}reloadWorkspaceTree\(\)/, "the workspace listener never refetches on the event — the animated tree law");
  assert.match(agentSource, /envelope\?\.type !== "workspace\.change"/, "the workspace listener filters the workspace envelope vocabulary");
  assert.match(agentSource, /subscribeWorkspace\(\{/, "the entry subscribes the workspace panel live");
  assert.doesNotMatch(agentSource, /refresh the page|hit refresh|pull to refresh/i, "no refresh instruction exists anywhere in the family");
});

/* ---- PORCH-248: the drag-and-drop, the second trigger, the animated tree ---- */

test("pure ac (PORCH-248): the change envelope applies the tree IN PLACE — an added file rides with its meta, an added dir shows itself, edited refreshes, removed drops — and the input is never mutated", () => {
  const read = structuredClone(TREE_READ);
  const added = entriesAfterEnvelope(read, { action: "added", kind: "file", path: "snek/castles/tower.png", name: "tower.png", bytes: 4096, mime: "image/png", at: "2026-12-17T10:00:00.000Z" });
  assert.equal(added.changed, true);
  assert.equal(added.arrived.length === 1 && added.arrived[0] === "snek/castles/tower.png", true);
  assert.deepEqual(added.left, []);
  const row = added.entries.find((entry) => entry.path === "snek/castles/tower.png");
  assert.ok(row, "the added file lands in place");
  assert.equal(row.kind, "file");
  assert.equal(row.size, 4096);
  assert.equal(row.mime, "image/png");
  assert.equal(row.name, "tower", "the render name carries no extension");
  assert.deepEqual(read, TREE_READ, "the input array is never mutated — the projection is pure");

  const dir = entriesAfterEnvelope(read, { action: "added", kind: "dir", path: "snek/moat" });
  assert.ok(dir.entries.find((entry) => entry.path === "snek/moat").kind === "dir", "an added directory shows itself in the tree");

  const edited = entriesAfterEnvelope(read, { action: "edited", kind: "file", path: "snek/plan.txt", name: "plan.txt", bytes: 24, mime: "text/plain", at: "2026-12-17T11:00:00.000Z" });
  const plan = edited.entries.find((entry) => entry.path === "snek/plan.txt");
  assert.equal(plan.size, 24, "the edited row takes the envelope's size");
  assert.equal(plan.at, "2026-12-17T11:00:00.000Z");
  assert.ok(edited.entries.find((entry) => entry.path === "snek/castles/report.html").provenance, "the untouched rows carry their provenance");

  const removed = entriesAfterEnvelope(read, { action: "removed", path: "snek/plan.txt", name: "plan.txt", bytes: 12 });
  assert.equal(removed.changed, true);
  assert.equal(removed.left[0], "snek/plan.txt");
  assert.equal(removed.entries.some((entry) => entry.path === "snek/plan.txt"), false, "the row drops on the event");

  // The never-guess law: an envelope without a kind lands nothing — the
  // store's real tree read stays the truth.
  const unknown = entriesAfterEnvelope(read, { action: "added", path: "mystery.bin", name: "mystery.bin", bytes: 1 });
  assert.equal(unknown.changed, false, "a kind-less added envelope never invents a row");
});

test("pure ac (PORCH-248): a file move re-homes its row in place carrying the file's own meta, and a directory move re-homes the WHOLE subtree on the one event", () => {
  const renamed = entriesAfterEnvelope(TREE_READ, { action: "renamed", path: "snek/plan.txt", to: "notes/plan.txt", name: "plan.txt", directory: false, bytes: 12, via: "member" });
  assert.equal(renamed.changed, true);
  assert.deepEqual(renamed.arrived, ["notes/plan.txt"]);
  assert.deepEqual(renamed.left, ["snek/plan.txt"], "the moved row's old path is the departure the panel fades");
  const row = renamed.entries.find((entry) => entry.path === "notes/plan.txt");
  assert.ok(row, "the row stands at its destination on the event");
  assert.equal(row.name, "plan");
  assert.ok(row.rawName === "plan.txt");
  assert.equal(row.size, 12, "the file's own meta carries — bytes never ride the event");
  assert.equal(row.mime, "text/plain");
  assert.equal(renamed.entries.some((entry) => entry.path === "snek/plan.txt"), false, "the old path resolves nothing");

  const subtree = structuredClone(TREE_READ.concat([
    { path: "snek/castles/deep/dungeon.md", kind: "file", name: "dungeon.md", size: 5, mime: "text/markdown", at: "2026-12-01T00:00:00.000Z" },
  ]));
  const dirMove = entriesAfterEnvelope(subtree, { action: "renamed", path: "snek/castles", to: "forts", name: "forts", directory: true, bytes: 95, via: "member" });
  const movedDir = dirMove.entries.find((entry) => entry.path === "forts");
  assert.ok(movedDir && movedDir.kind === "dir", "the moved directory's row re-derives at its new path");
  assert.equal(movedDir.name, "forts");
  const report = dirMove.entries.find((entry) => entry.path === "forts/report.html");
  assert.ok(report, "every child re-homes under the new subtree on the ONE event");
  assert.equal(report.name, "report.html", "the child's own name never changes — only the prefix carried");
  const dungeon = dirMove.entries.find((entry) => entry.path === "forts/deep/dungeon.md");
  assert.ok(dungeon && dungeon.size === 5, "the nested file carries its meta through the re-home");
  assert.equal(dirMove.entries.some((entry) => entry.path.startsWith("snek/castles")), false, "the old subtree resolves nowhere");
  // The tree re-renders the re-homed folder inside its real parent.
  const nodes = workspaceTreeNodes(dirMove.entries);
  assert.ok(nodes.some((node) => node.path === "forts"), "the moved folder renders at its destination in the render tree");
  const snek = nodes.find((node) => node.path === "snek");
  assert.equal((snek.children ?? []).some((child) => child.path === "snek/castles"), false, "the old folder renders nowhere");
});

test("pure ac (PORCH-248): the pulse derives purely from the envelope — the affected node's arrive/depart pair, no data flow added", () => {
  assert.deepEqual(envelopePulseOf({ action: "renamed", path: "a/old.txt", to: "b/new.txt" }), { arrived: ["b/new.txt"], left: ["a/old.txt"] });
  assert.deepEqual(envelopePulseOf({ action: "added", path: "x.txt" }), { arrived: ["x.txt"], left: [] });
  assert.deepEqual(envelopePulseOf({ action: "removed", path: "y.txt" }), { arrived: [], left: ["y.txt"] });
  assert.deepEqual(envelopePulseOf({ action: "nonsense", path: "" }), { arrived: [], left: [] });
});

test("pure ac (PORCH-248, Dec 18): the enclosing-folder drop is the honest no-op — dropping memory.md onto its own memory folder never moves it up a level", () => {
  // The ruling of record (Brian, Dec 18: "I drag memory.md to memory, but it
  // moves it to root. This is not desired."): root > memory > memory.md
  // dragged onto the memory folder row composes nothing — no call, no move,
  // never a one-level-up.
  assert.equal(destinationOf("memory/memory.md", "memory"), null);
  assert.equal(destinationOf("snek/castles/tower.md", "snek/castles"), null);
  // Every other drop keeps composing: into another folder and out to the
  // root (the drag-out's drop of record).
  assert.equal(destinationOf("memory/memory.md", "snek"), "snek/memory.md");
  assert.equal(destinationOf("memory/memory.md", ""), "memory.md");
  // The standing guards hold: a row already at the root, a row dropped
  // where it already lives, onto itself, into its own subtree, the
  // file-to-file sentinel, and a foreign drag.
  assert.equal(destinationOf("memory.md", ""), null);
  assert.equal(destinationOf("snek/x.md", "snek"), null);
  assert.equal(destinationOf("a/b.md", "a/b.md"), null);
  assert.equal(destinationOf("a", "a/b"), null);
  assert.equal(destinationOf("memory.md", FILE_ROW_DROPPABLE), null);
  assert.equal(destinationOf(null, "snek"), null);
  assert.equal(destinationOf("memory.md", null), null);
  // parentOf: the parent of record the guards ride (a bare name parents at
  // the root).
  assert.equal(parentOf("memory/memory.md"), "memory");
  assert.equal(parentOf("memory.md"), "");
});

test("pane ac (PORCH-248): the browser carries the drag-and-drop of record — rows drag, folders are the drop targets, the root zone composes the drag-out, and the file-to-file drop is the deliberate no-op", async () => {
  const { WorkspaceBrowser } = await workspaceSurface();
  const storage = {
    getItem: (key) => (key === "porchlight:agent-workspace-expanded:default" ? JSON.stringify(["snek", "snek/castles"]) : null),
    setItem: () => {},
  };
  const html = renderToString(React.createElement(WorkspaceBrowser, { entries: TREE_READ, storage }));
  // The rows carry the drag affordance and the drop-zone facts the gesture
  // composes from (the SSR anatomy; the handlers ride the source of record).
  assert.match(html, /data-drop-zone="snek\/castles"/, "a real folder row IS the drop target");
  assert.match(html, /data-drop-zone="__file-row-noop__"/, "a file row composes nothing on a drop — the no-op affordance");
  assert.match(html, /data-row-kind="folder"/, "the folder rows mark their kind for the touch machine");
  assert.match(html, /data-testid="workspace-tree"/, "the tree's root zone renders");
  assert.match(html, /data-drop-zone=""/, "the tree's root zone is the drag-out's drop of record");
  assert.doesNotMatch(html, /data-testid="workspace-ghost-row"/, "nothing ghosts on a quiet tree");

  // The source of record: one drag payload family, the destination
  // composition, and the never-false-move guards.
  assert.match(panelSource, /event\.dataTransfer\.setData\("text\/plain", dragPayloadOf\(/, "the row drags its own path");
  assert.match(panelSource, /const destination = destinationOf\(from, node\.path\)/, "a folder drop composes the folder destination");
  assert.match(panelSource, /destinationOf\(from, ""\)/, "the root zone composes the drag-out");
  // The never-false-move guards ride the pure composition now: the guards'
  // comments live in the pure module of record (agent-workspace.js).
  assert.match(pureSource, /already at the root — nothing moves/, "a row already at the root composes nothing");
  assert.match(pureSource, /already there — nothing moves/, "a row dropped where it already lives composes nothing (no false move)");
  assert.match(pureSource, /never into its own subtree/, "a folder never composes a move into its own subtree");
  assert.match(pureSource, /— dropping memory\.md\n \* onto its own memory folder stays put/, "the enclosing-folder drop is the honest no-op (the Dec 18 ruling: never a one-level-up)");
  assert.match(panelSource, /moveWorkspaceFile|onMove\(from, destination\)/, "the composed destination rides the member-acting move");

  // The refusals render in place: the drop's inline alert carries the hub's
  // plain language, never a toast over everything.
  assert.match(panelSource, /data-testid="workspace-drop-error"/, "a refused drop renders its plain language in place");
  assert.doesNotMatch(panelSource, /optimistic/i, "the move is never optimistic — the tree re-renders from the route's own envelope");
});

test("pane ac (PORCH-248, carried through 278): the row menu is the third trigger over the SAME operation set — right-click and long-press open view/save/rename/delete on files, rename/delete on folders", async () => {
  const { WorkspaceBrowser } = await workspaceSurface();
  const storage = { getItem: () => null, setItem: () => {} };
  const html = renderToString(React.createElement(WorkspaceBrowser, { entries: TREE_READ, storage }));
  assert.match(html, /data-testid="workspace-panel"/, "the browser renders while the menu stays closed — the trigger opens it live");
  assert.match(panelSource, /data-testid="workspace-row-menu"/, "the row menu renders its anchor of record");
  assert.match(panelSource, /onContextMenu=\{\(event\) => \{ event\.preventDefault\(\);/, "right-click opens the row menu");
  assert.match(panelSource, /LONG_PRESS_MS/, "the touch long-press arms the same menu");
  // The menu's items ARE the row-hover affordance's operation set, through the same handlers.
  for (const marker of ["workspace-menu-view", "workspace-menu-save", "workspace-menu-rename", "workspace-menu-delete"]) {
    assert.match(panelSource, new RegExp(`data-testid="${marker}"`), `${marker.replace("workspace-menu-", "")} rides the same handlers as the eye and kebab expansion`);
  }
  assert.match(panelSource, /openRename\(row\)[\s\S]{0,80}openDelete\(row\)|setMenu\(null\); openRename\(row\)/, "the menu invokes the same dialogs the kebab expansion opens — one trigger family, one mechanism");
});

test("pane ac (PORCH-248): the animated tree law — sockets drive the changes, the rows settle and fade, no skeleton or spinner ever renders for a change, and reduced motion renders instantly", async () => {
  const { WorkspaceBrowser } = await workspaceSurface();
  const storage = { getItem: () => null, setItem: () => {} };
  const html = renderToString(React.createElement(WorkspaceBrowser, {
    entries: TREE_READ.concat([{ path: "just-landed.md", kind: "file", name: "just-landed.md", size: 3, mime: "text/plain", at: "2026-12-17T12:00:00.000Z" }]),
    storage,
    pulse: { key: "evt-1", arrived: ["just-landed.md"], left: [] },
  }));
  assert.match(html, /workspace-file-name/, "the row renders at its destination");
  // The keyframes exist once and the rows carry the settle animation.
  assert.match(panelSource, /@keyframes wsWorkspaceArrive/, "the arrival settles in place");
  assert.match(panelSource, /@keyframes wsWorkspaceLeave/, "the departure fades out briefly");
  assert.match(panelSource, /animation: "wsWorkspaceArrive 260ms ease"/);
  assert.match(panelSource, /animation: "wsWorkspaceLeave 420ms ease forwards"/);
  // Reduced motion renders instantly — the media query kills the animation
  // on every animated row (beside the theme's global kill-switch).
  const reducedCount = (panelSource.match(/"@media \(prefers-reduced-motion: reduce\)": \{ animation: "none" \}/g) ?? []).length;
  assert.ok(reducedCount >= 3, `every animated surface renders instantly under reduced motion (${reducedCount} sites)`);
  // No skeleton, no spinner, no fake progress for a live change: the only
  // spinner is the landing read's own (and the ghost is the fade of
  // record).
  assert.doesNotMatch(panelSource, /Skeleton|LinearProgress|fake.?progress/i);
  assert.doesNotMatch(panelSource, /setInterval|setTimeout\(\(\) => \{ onReload/, "no poll cadence exists — the socket drives the tree");
  const ghostHtml = renderToString(React.createElement(WorkspaceBrowser, {
    entries: TREE_READ,
    storage,
    pulse: { key: "evt-2", arrived: [], left: [] },
    // The ghosts ride the pulse's own facts; here the pulse is already
    // cleared (SSR) — the source carries the ghost machinery.
  }));
  assert.match(ghostHtml, /data-testid="workspace-panel"/);
  assert.match(panelSource, /workspace-ghost-row/, "a departure renders its fading row — the fade-out is the ghost");
  assert.match(panelSource, /pointerEvents: "none"/, "a ghost row takes no interaction — it is presentation only");
});

test("wire ac (PORCH-248): the drop rides the member-acting move route over the storage seam — PUT agent/me/workspace/move carries {path, destination}", () => {
  assert.match(actionsSource, /moveWorkspaceFile: \(path, destination\) => request\(connection\(\), "agent\/me\/workspace\/move"/, "the drop's route is the member-acting move");
  assert.match(actionsSource, /"agent\/me\/workspace\/move"[\s\S]{0,80}method: "PUT"/, "the move rides PUT — the mutation verb the family's write routes carry");
});

/* ---- the PORCH-252 local-network state on the redesigned surface ---------- */

test("pane ac (PORCH-252 / PORCH-333): the local-network state rides the compact row's summary and the side panel's section — the grant/revoke write through the existing owner action, the resolved attribution, never a DID", async () => {
  const { MemberRoster, MemberSidePanelBody } = await workspaceSurface();
  const roster = renderToString(React.createElement(MemberRoster, {
    rows: [
      { memberId: "m1", memberName: "Ada", agentName: null, migrationState: { state: "not-migrated" }, workspaceUsage: 0, workspaceQuota: null, lux: { composed: true }, localNetwork: { granted: false, updatedAt: null, updatedByName: null } },
      { memberId: "m2", memberName: "Grace", agentName: null, migrationState: { state: "not-migrated" }, workspaceUsage: 0, workspaceQuota: null, lux: { composed: false }, localNetwork: { granted: true, updatedAt: "2026-12-17T12:00:00.000Z", updatedByName: "Brian H." } },
    ],
    profiles: [],
    onOpenMember: () => {},
    onRefresh: () => {},
  }));
  assert.match(roster, /data-testid="member-row-network"/, "each member's local-network summary renders on its row");
  assert.match(roster, /Local network: Off/, "the ungranted member renders the off summary — agentless members included");
  assert.match(roster, /Local network: Allowed/, "the granted member renders the allowed summary");
  const ungranted = renderToString(React.createElement(MemberSidePanelBody, {
    member: { memberId: "m1", memberName: "Ada", agentName: null, migrationState: { state: "not-migrated" }, workspaceUsage: 0, workspaceQuota: null, lux: { enabled: true, composed: true, self: true }, localNetwork: { granted: false, updatedAt: null, updatedByName: null } },
    profiles: [],
    ownAssignment: null,
    householdDefaultName: null,
    busy: false,
    onClose: () => {},
  }));
  assert.match(ungranted, /data-testid="panel-section-network"/, "the collapsed local-network section renders with its summary");
  assert.match(rosterSource, /until you grant access/, "the default-off state names the owner as the fix path (expanded section content)");
  assert.match(rosterSource, /data-testid="panel-network-toggle"/, "the grant/revoke affordance renders in the section");
  const granted = renderToString(React.createElement(MemberSidePanelBody, {
    member: { memberId: "m2", memberName: "Grace", agentName: null, migrationState: { state: "not-migrated" }, workspaceUsage: 0, workspaceQuota: null, lux: { enabled: true, composed: true, self: true }, localNetwork: { granted: true, updatedAt: "2026-12-17T12:00:00.000Z", updatedByName: "Brian H." } },
    profiles: [],
    ownAssignment: null,
    householdDefaultName: null,
    busy: false,
    onClose: () => {},
  }));
  // The granted member: the collapsed summary reads Allowed; the resolved
  // attribution and the revoke affordance render in the expanded section
  // (source-pinned — no interaction harness renders them).
  assert.match(granted, />Allowed</, "the granted member's collapsed summary reads Allowed");
  assert.match(granted, /data-testid="panel-section-network"/);
  assert.match(rosterSource, /Allowed\$\{member\.localNetwork\?\.updatedByName/, "the grant state carries the owner's resolved name");
  assert.match(rosterSource, /on \$\{String\(member\.localNetwork\.updatedAt\)\.slice\(0, 10\)\}/, "the latest change's date renders beside the acting owner");
  assert.match(rosterSource, /\{networkValue \? "Revoke access" : "Grant local network access"\}/, "the granted member's expanded section reads revoke");
});

test("pure ac (PORCH-252): the local-network state line — plain default-off copy, grant attribution with timestamp, no DID fallbacks", async () => {
	// The roster row renders names, never raw DIDs or DID-bearing fields.
	assert.match(pureSource, /localNetworkStateLine/);
	assert.doesNotMatch(rosterSource, /row\.updatedBy(?!Name)|did:porch/);
});

/* ---- the workspace image viewer (PORCH-245) ------------------------------- */

test("pane ac (PORCH-245, amended PORCH-278): the image view of record is the full-screen viewer — row click, the eye, and the row menu's View hand the file entry to onImageView; every other family keeps its dispatch", async () => {
	const { WorkspaceBrowser } = await workspaceSurface();
	const storage = { getItem: () => null, setItem: () => {} };
	const html = renderToString(React.createElement(WorkspaceBrowser, { entries: TREE_READ, storage, onImageView: () => {}, onFileAction: () => {} }));
	assert.match(html, /data-testid="workspace-panel"/, "the single-image mount renders live on the surface (the composed payload is the agent seam's)");
	// The branches of record: an image's row click, the eye,
	// and the menu's View route through onImageView with the file entry;
	// the html family's row click keeps its PORCH-240 new-tab dispatch and
	// non-image views keep the blob dispatch.
	assert.match(panelSource, /else if \(kind === "image" && onImageView\) onImageView\(file\)/, "the image row click IS the viewer open");
	assert.match(panelSource, /if \(onImageView && kind === "image"\) onImageView\(file\);/, "the eye dispatches the image class into the viewer mount");
	assert.match(panelSource, /else onFileAction\?\.\(file\.path, "view", file\.rawName\);/, "every other class keeps the ordinary view dispatch");
	assert.match(panelSource, /if \(row && onImageView && fileIconKindOf\(row\) === "image"\) onImageView\(row\)/, "the row menu composes the same view of record");
	assert.match(panelSource, /if \(isHtmlFamilyOf\(file\)\) onFileAction\?\.\(file\.path, "view", file\.rawName\)/, "the html family's row click keeps the new-tab law");
	// The download/save and the dialogs ride the SAME onFileAction/onRename/
	// onDelete seams they always rode — nothing else moved.
	assert.match(panelSource, /controls\?\.onFileAction\?\.\(file\.path, "download", file\.rawName\)/, "the save keeps the member-scoped serving route");
});

test("wire ac (PORCH-245): the pane composes the single-image viewer over the surface and every viewer fetch rides the member-scoped serving route — no parallel path, no new egress", () => {
	// The pane's actions seam: ONE getMedia into the SAME authorized
	// serving route the hover card's view and save ride (GET
	// /agent/me/workspace/file through workspaceFileBytes) — the viewer's
	// slide load, its zoom-original, and its overlay save all ride it.
	assert.match(agentSource, /getMedia: \(mediaId\) => actions\.workspaceFileBytes\(mediaId, "view"\)/,
		"every viewer fetch rides the member-scoped workspace serving route");
	assert.match(actionsSource, /workspaceFileBytes: \(path, mode = "view"\) => authorizedBlob\(/,
		"the route of record is the shipped authorized serving lane");
	// The open seam and the bag: the browser's image triggers hand the
	// entry in; the bag carries the composed payload; the mount renders
	// the shared viewer in its single-image shape over the surface.
	assert.match(agentSource, /onImageView: \(file\) => \{ if \(file\?\.path\) setWorkspaceImageFile\(file\); \}/);
	assert.match(agentSource, /imageViewer: workspaceViewer/);
	assert.match(agentSource, /mediaMeta: \{ \[file\.path\]: \{ contentType: typeof file\.mime === "string" \? file\.mime : "application\/octet-stream" \} \}/,
		"the entry's own mime stamps the mount's media meta — nothing invented");
	assert.match(surfaceSource, /workspace\?\.imageViewer && \(\s*\n\s*<PhotoViewer/);
	assert.match(surfaceSource, /singleImage\s*\n\s*onClose=/, "the workspace mount renders the single-image shape");
	// The dispatch of record for non-image families is untouched — the
	// workspaceFileAction branch set is exactly as PORCH-240 shipped it
	// (html new-tab, blob view/download).
	assert.match(surfaceSource, /onFileAction=\{workspace\?\.onFileAction\}/);
});

test("pane ac (PORCH-245, the Dec 18 user-testing return): the delivery row's image view is the same single-image viewer — the conversation stream's View joins the browser's image view of record; every other family keeps its dispatch", () => {
	// The whole workspace view dispatch is image-aware: the delivered
	// image's View (the chat stream's most-traveled trigger) hands the file
	// entry to the mount state exactly as the browser's triggers do — one
	// classification through the panel's family classifier (the tree's own
	// mime when the entry is known, the path's own extension otherwise),
	// not a second classifier.
	assert.match(agentSource, /const workspaceViewAction = \(path, mode, name\) => \{/,
		"one image-aware view dispatch exists on the pane's wiring of record");
	assert.match(agentSource, /const entry = workspaceEntries\.find\(\(candidate\) => candidate\?\.path === path\)/,
		"the tree's own entry is the mime source of record — nothing invented");
	assert.match(agentSource, /if \(fileIconKindOf\(\{ name: rawName, mime \}\) === "image"\) \{\s*\n\s*setWorkspaceImageFile\(\{ path, rawName, name: renderNameOf\(rawName\), mime \}\);\s*\n\s*return undefined;/,
		"an image's View hands the file entry to the single-image viewer mount");
	assert.match(agentSource, /return workspaceFileAction\(path, mode, name\);\s*\n\s*\};/,
		"every other family keeps the exact dispatch it always rode (html new-tab, blob view)");
	// The chat stream and the browser ride the SAME wire: the MessageList's
	// file action is the workspace wiring's onFileAction (one surface, one
	// dispatch), and the delivery row's View is wired through it.
	assert.match(surfaceSource, /MessageList[\s\S]{0,200}onFileAction=\{workspace\?\.onFileAction \?\? null\}/,
		"the conversation stream rides the same image-aware dispatch");
	assert.match(actionsSource, /workspaceFileBytes: \(path, mode = "view"\) => authorizedBlob\(/,
		"the serving seam stays untouched — the viewer's own seams carry the fetches");
});
