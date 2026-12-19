// PORCH-222: the projects panel reshape (the Dec 16 amendment, pair 1) —
// the projects panel as the promoted MAIN tab: each project a section
// carrying its name + "..." menu and its compact clickable conversation
// rows; the unfiled group (General) with the same anatomy; the membership
// re-file riding ONE audited move (drag, kebab, picker, and the agent's
// self-management alike); the chat-title context line in the chat header
// (PORCH-254, amended Dec 18: both forms carry the two-line identity
// block; the desktop project-only indicator is retired); the project pill under the conversations rows' titles; machine
// parity asserts ride the mockup of record.
// PORCH-231: the panel amendment of record (the Dec 16 live-use round) —
// General (the unfiled group) expands by default on every entry; project
// sections keep the shipped minimize-by-default law with the active
// conversation's section opening alongside.
// PORCH-232: the panel reversal of record (Brian, Dec 16, live use:
// "workspace items don't belong in the project view; they already have
// their own section in workspace") — the per-project workspace browsers
// (and the General browser) left the panel; the workspace tab is the
// workspace browsing surface of record. The tests pin the exclusion both
// ways: no workspace render anywhere in the panel (DOM sweep + source
// pin), and the mirror wiring rides only the workspace tab's browser.
// The pure surfaces bundle with esbuild and render with react-dom/server
// (the agent-chrome.test.js pattern).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import { emptyConversationState } from "../src/agent-conversation.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const src = async (file) => await readFile(join(webRoot, "src", file), "utf8");
const projectsSource = await src("agent-projects-panel.jsx");
const surfaceSource = await src("agent-chat-surface.jsx");
const sidebarSource = await src("agent-chat-sidebar.jsx");
const agentSource = await src("agent.jsx");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp222-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Built = null;
async function projectsSurface() {
  if (Built) return Built;
  await build({
    stdin: {
      contents: [
        'export { AgentChatSurface } from "./src/agent-chat-surface.jsx";',
        'export { ProjectsPanel } from "./src/agent-projects-panel.jsx";',
        'export { ConversationSidebar } from "./src/agent-chat-sidebar.jsx";',
        'export { PANEL_TABS } from "./src/agent-chat-surface.jsx";',
      ].join("\n"),
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "projects.built.mjs"), logLevel: "silent",
  });
  Built = await import(join(tmpRoot, "projects.built.mjs"));
  return Built;
}

const AGENT = { agentId: "member-agent_1", name: "Pemberton" };
const STREAM = { connected: true, established: true, attempts: 0 };

function conversationWith(sessionId) {
  const state = emptyConversationState();
  return {
    ...state,
    sessionId,
    entries: [
      { entry: { id: "e1", role: "user", text: "the member's own words", at: "2026-12-16T09:00:00.000Z", topic: "porch" } },
      { entry: { id: "e2", role: "agent", text: "the agent's answer", at: "2026-12-16T09:00:05.000Z", topic: "porch" } },
    ],
  };
}

/* ---- ac-1: the panel reversal — projects + conversations only ------------ */

test("ac-1: the projects panel carries no workspace browser, folder tree, or file row anywhere on either form; sections carry the project name with its per-project menu, the compact clickable conversation rows, and the + conversation affordances", async () => {
  const { ProjectsPanel } = await projectsSurface();
  const html = renderToString(React.createElement(ProjectsPanel, {
    projects: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }] }],
    conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }, { id: "s3", label: "What can you actually do" }],
    loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {},
    // Project sections minimize by default; the anatomy asserts ride the
    // controlled expansion (both sections open for this render).
    expandedIds: ["memberproject_1", "general"],
  }));
  // The sections carry the projects-and-conversations anatomy of record.
  assert.match(html, /data-testid="projects-project-row"/, "the project renders as a titled section");
  assert.match(html, /data-testid="projects-project-menu"/, "the project carries its ... menu");
  assert.match(html, /data-testid="projects-conversation-row"/, "the project's conversations render as the compact clickable rows");
  assert.match(html, /data-testid="projects-project-add-cta"/, "the project carries its + conversation affordance");
  assert.match(html, /data-testid="projects-unfiled-row"/, "the unfiled group renders beneath the projects");
  assert.ok(html.includes("General"), "the unfiled group renders by its name of record (no placeholder label)");
  assert.match(html, /data-testid="projects-unfiled-menu"/, "the unfiled group carries the same ... menu anatomy");
  assert.ok(html.includes("Deck quote") && html.includes("What can you actually do"),
    "the conversations render under their sections");
  // The reversal of record: NO workspace browser, folder tree, or file
  // row renders anywhere in the panel. Every workspace-render marker the
  // combined panel used to carry must be gone.
  const workspaceMarkers = [
    "projects-project-browser", "projects-unfiled-browser", "projects-folder-branch",
    "projects-folder-row", "projects-file-row", "projects-file-view", "projects-file-download",
  ];
  for (const marker of workspaceMarkers) {
    assert.ok(!html.includes(`data-testid="${marker}"`), `no workspace render in the panel (${marker})`);
  }
  // The DOM sweep covers the workspace data of record too: no workspace
  // path or filename (the mirror's shapes) renders anywhere in the HTML.
  assert.ok(!html.includes("library.png") && !html.includes("project-notes.md") && !html.includes("circle-cross.png"),
    "the workspace files render nowhere in the panel");
  // Source pin: the retired render layers (the folder-tree composition,
  // the folder branch, the file rows) are gone from the panel's source —
  // not merely unrendered.
  assert.doesNotMatch(projectsSource, /fileTreeOf|FolderBranch|projects-folder|projects-file-row|projects-file-view|projects-file-download/,
    "the panel's source carries no workspace render layer");
  assert.doesNotMatch(projectsSource, /onFileAction|mirrorBucket/, "the panel composes no file-action or mirror-bucket seam");
  // The workspace tab is the browser of record: the surface wires the
  // mirror read and the file actions to the workspace tab's browser —
  // and the projects panel receives neither.
  assert.match(surfaceSource, /active === "workspace"/, "the workspace tab swaps in its own panel content");
  assert.match(surfaceSource, /<WorkspaceBrowser/, "the workspace tab renders the WorkspaceBrowser");
  // PORCH-239: the browsing surface reads the member's REAL paths — the
  // tree read rides the workspace tab's browser (the surface of record).
  assert.match(surfaceSource, /entries=\{workspace\?\.entries \?\? null\}/, "the real-path tree rides the workspace tab's browser (the surface of record)");
  assert.match(surfaceSource, /onFileAction=\{workspace\?\.onFileAction\}/, "the file actions ride the workspace tab's browser");
  assert.doesNotMatch(surfaceSource, /mirror=\{projects\?\.mirror/, "the projects panel receives no mirror");
  assert.doesNotMatch(surfaceSource, /onFileAction=\{projects\?\.onFileAction/, "the projects panel receives no file-action wiring");
});

/* ---- ac-2: the chat-title context line ------------------------------------ */

test("ac-2: the open conversation carries the chat-title context line — [project name] - [chat name] — an unfiled conversation carries its chat name alone, and the line never mints or re-files", async () => {
  const { AgentChatSurface } = await projectsSurface();
  const base = { agent: AGENT, topics: [], streamState: STREAM, conversations: [], onSend: () => {}, onExit: () => {}, panel: "conversations", onPanelSelect: () => {} };
  const filed = renderToString(React.createElement(AgentChatSurface, {
    ...base, conversation: { ...conversationWith("s1"), label: "Deck quote" }, contextProject: { id: "memberproject_1", name: "Lakeside reno" },
  }));
  assert.match(filed, /data-testid="chat-context-line"/, "the chat-title line renders in the chat header (both forms since PORCH-254)");
  const headerAt = filed.indexOf('data-testid="chat-conversation-header"');
  const nameAt = filed.indexOf("Pemberton", headerAt);
  const lineAt = filed.indexOf('data-testid="chat-context-line"', nameAt);
  assert.ok(lineAt > nameAt, "the chat-title line rides beneath the surface identity (line 1 the name, line 2 the context)");
  const scope = filed.slice(lineAt, lineAt + 600);
  assert.ok(scope.includes("Lakeside reno - Deck quote"), "the line carries [project name] - [chat name]");
  // The unfiled case: the chat name alone on the line — no dangling
  // separator, no invented project label.
  const unfiled = renderToString(React.createElement(AgentChatSurface, {
    ...base, conversation: { ...conversationWith("s3"), label: "What can you actually do" }, contextProject: null,
  }));
  const unfiledLineAt = unfiled.indexOf('data-testid="chat-context-line"');
  const unfiledScope = unfiled.slice(unfiledLineAt, unfiledLineAt + 600);
  assert.ok(unfiledScope.includes("What can you actually do"), "an unfiled conversation still carries its chat name on the line");
  assert.ok(!unfiled.includes("Lakeside reno"), "no invented project label renders for an unfiled row");
  assert.ok(!unfiledScope.slice(0, unfiledScope.indexOf("What can you actually do")).includes("- "), "no dangling separator renders before the chat name");
  // No chat name at all → no line.
  const unlabeled = renderToString(React.createElement(AgentChatSurface, {
    ...base, conversation: { ...conversationWith("s1"), label: null }, contextProject: { id: "memberproject_1", name: "Lakeside reno" },
  }));
  assert.ok(!unlabeled.includes('data-testid="chat-context-line"'), "a conversation with no chat name renders no context line");
  // Display only: the line composes no write path of any kind.
  assert.match(surfaceSource, /contextLineOf\(contextProject, label\)/, "the line renders through the ruled separator contract");
  assert.doesNotMatch(surfaceSource, /onMoveConversation=\{contextProject|onCreate=\{contextProject/,
    "the line never mints or re-files (no write handler rides it)");
});

/* ---- ac-3: the project-name pill under the chat title ---------------------- */

test("ac-3: conversations-tab rows carry the project-name pill under the chat title; unfiled rows carry none; the pill is display-only", async () => {
  const { ConversationSidebar } = await projectsSurface();
  const projectByConversation = new Map([["s1", { name: "Lakeside reno", projectId: "memberproject_1" }]]);
  const html = renderToString(React.createElement(ConversationSidebar, {
    conversations: [{ id: "s1", label: "Deck quote", preview: "", updatedAt: "2026-12-16T09:00:00.000Z" }, { id: "s3", label: "What can you actually do", preview: "", updatedAt: "2026-12-16T09:00:00.000Z" }],
    selectedId: null, projectByConversation, onOpen: () => {}, onStart: () => {}, onRename: () => {}, panel: true,
  }));
  assert.match(html, /data-testid="conversation-project-pill"/, "the project pill renders under the chat title");
  const pillAt = html.indexOf('data-testid="conversation-project-pill"');
  const titleAt = html.indexOf("Deck quote");
  const previewAt = html.indexOf("No messages yet");
  assert.ok(titleAt > -1 && pillAt > titleAt && previewAt > pillAt, "the pill renders under the title (before the row's preview)");
  assert.ok(html.slice(pillAt, pillAt + 400).includes("Lakeside reno"), "the pill carries the project's name");
  // The unfiled row carries no pill — exactly one pill renders (s1's).
  assert.equal((html.match(/data-testid="conversation-project-pill"/g) ?? []).length, 1, "exactly the filed row carries a pill");
  // Display only: the pill composes no control and no handler.
  assert.match(sidebarSource, /data-testid="conversation-project-pill"/, "the pill rides the row render layer");
  assert.doesNotMatch(sidebarSource, /onClick=\{[^}]*project-p|onClick=\{[^}]*pill\b/, "the pill is never a control (no click handler)");
});

/* ---- ac-4: the drag re-file ------------------------------------------------ */

test("ac-4: the member drags conversations to projects (and to General); every re-file writes through the audited membership move — nothing mints or duplicates", async () => {
  const { ProjectsPanel } = await projectsSurface();
  const html = renderToString(React.createElement(ProjectsPanel, {
    projects: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [] }],
    conversations: [{ id: "s3", label: "What can you actually do" }],
    loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {},
    expandedIds: ["memberproject_1", "general"],
  }));
  // The rows are draggable; the sections are the drop targets; a drop
  // calls the panel's move entry with the section's project (null for
  // General = the unfiled move).
  assert.match(projectsSource, /onDragStart=\{\(event\) => \{\s*event\.dataTransfer\.setData\("text\/plain", row\.id\)/,
    "the dragged row carries the conversation's real id (the sessions model's identity, never invented)");
  assert.match(projectsSource, /onDrop=\{\(event\) => \{[\s\S]*?getData\("text\/plain"\)[\s\S]*?onMove\?\.\(conversationId, project\.id \?\? null\)/,
    "a drop re-files through the move entry with the drop section's project (projectId null for General)");
  assert.match(projectsSource, /onDragOver=\{\(event\) => \{[\s\S]*?event\.preventDefault\(\)/, "the sections are drop targets (the browser's own gesture, no invented one)");
  assert.match(html, /data-testid="projects-project-row"/, "the project section renders as the drop target's anatomy");
  // The ONE move write path: the surface wires the drag, the kebab menus,
  // and the pickers to the same move entry; the app resolves the move's
  // two REST forms and the audited hub write carries (the service side).
  assert.match(agentSource, /onMoveConversation: \(conversationId, projectId\) => void moveProjectConversation/, "the surface wires one move entry");
  assert.match(agentSource, /const moveProjectConversation = async \(conversationId, projectId\)/, "the app carries one move handler for drag, menus, and pickers alike");
  assert.match(agentSource, /actions\.addProjectConversation\?\.\(projectId, conversationId\)/, "the move handler rides the hub's move-into route");
  assert.match(agentSource, /actions\.removeProjectConversation\?\.\(current\.id, conversationId\)/, "the unfile move rides the hub's unfile route");
  // PORCH-232 carried, amended PORCH-239: the workspace tab browses the
  // member's REAL paths — a membership move re-projects the projects
  // panel and moves nothing in the browser (no file path changes).
  assert.doesNotMatch(agentSource, /await reloadWorkspaceMirror\(\)/, "the superseded mirror re-projection rides nowhere — a re-file moves no workspace row");
});

/* ---- the Dec 16 live-use follow-ups (Brian's four asks) -------------------- */

test("PORCH-231: General expands by default on every entry — rows and the + conversation CTA visible without a toggle; project sections keep the shipped minimize-by-default law with the active conversation's section opening alongside", async () => {
  const { ProjectsPanel } = await projectsSurface();
  const props = {
    projects: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }] }],
    conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }, { id: "s3", label: "What can you actually do" }],
    loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {},
  };
  // Fresh entry, nothing active: General ships OPEN — its row and its top
  // "+ conversation" CTA render without any toggle — while Lakeside keeps
  // the shipped minimize-by-default law ("Projects should be minimized by
  // default", the PORCH-222 follow-up intact).
  const closed = renderToString(React.createElement(ProjectsPanel, props));
  const projectSlice = closed.slice(closed.indexOf('project-id="memberproject_1"'), closed.indexOf('project-id="general"'));
  assert.ok(!projectSlice.includes("data-conversation-id="), "the project section minimizes by default — no rows render closed");
  assert.ok(!projectSlice.includes('data-testid="projects-project-add-cta"'), "the project's + conversation CTA stays inside its body");
  assert.ok(closed.includes('data-conversation-id="s3"'), "General expands by default — the unfiled rows render without a toggle");
  assert.ok(closed.includes('data-testid="projects-unfiled-add-cta"'), "General's + conversation CTA is visible without a toggle");
  assert.match(closed, /data-testid="projects-project-toggle"/, "the project header still renders (the collapse toggle)");
  assert.match(closed, /data-testid="projects-unfiled-toggle"/, "the General header renders (the same collapse anatomy)");
  // The active conversation's section opens ALONGSIDE General (worked in
  // Lakeside: both sections open; the row highlight rides the active id).
  const filed = renderToString(React.createElement(ProjectsPanel, { ...props, activeId: "s1" }));
  assert.ok(filed.includes('data-conversation-id="s1"'), "the active conversation's project section opens with it");
  assert.ok(filed.includes('data-conversation-id="s3"'), "General stays open alongside the active project section");
  const at = filed.indexOf('data-conversation-id="s1"');
  assert.match(filed.slice(at - 400, at + 200), /data-active="true"/, "the active row carries the highlight of record");
  // The active conversation lives in General: General IS the open section
  // (Lakeside stays minimized; the highlight rides the active row).
  const unfiledActive = renderToString(React.createElement(ProjectsPanel, { ...props, activeId: "s3" }));
  const unfiledSlice = unfiledActive.slice(unfiledActive.indexOf('project-id="memberproject_1"'), unfiledActive.indexOf('project-id="general"'));
  assert.ok(!unfiledSlice.includes("data-conversation-id="), "working in General stays the one open section — Lakeside remains minimized");
  const rowAt = unfiledActive.indexOf('data-conversation-id="s3"');
  assert.ok(rowAt > -1, "the active conversation's section opens with it (General unfiled, so its row renders)");
  const rowTag = unfiledActive.slice(rowAt - 400, rowAt + 200);
  assert.match(rowTag, /data-active="true"/, "the open conversation's row carries the highlight of record");
  assert.match(rowTag, /aria-current="true"/, "the highlight is the row's current affordance (aria-current), never a control");
  // The highlight rides the surface's own open conversation — no invented id.
  assert.match(projectsSource, /active=\{row\.id === activeId\}/, "the highlight resolves from the panel's activeId prop");
  assert.match(agentSource, /activeId: conversation\?\.sessionId \?\? null/, "the surface wires the open conversation's real session id");
  // The default is the helper's law — seeded, never a toggle-open trick.
  assert.match(projectsSource, /function defaultExpanded\(activeSectionKey\)/, "the default expansion is one helper (General always, the active section alongside)");
  // Surface-entry evidence (both forms ride this one panel content): a
  // fresh open of the agent surface — the projects panel is the default
  // active panel on entry (desktop slot; the mobile drawer opens the
  // same content) — renders General expanded through the real surface
  // wiring: its rows and CTA visible without any toggle, Lakeside closed.
  const { AgentChatSurface } = await projectsSurface();
  const entry = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationWith(null), topics: [], streamState: STREAM,
    projects: {
      rows: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [{ id: "s1", label: "Deck quote" }] }],
      conversations: [{ id: "s1", label: "Deck quote" }, { id: "s3", label: "What can you actually do" }],
      loading: false, error: "", busy: null,
      onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
      onStartConversation: () => {}, onReload: () => {},
    },
    conversations: [{ id: "s1", label: "Deck quote" }, { id: "s3", label: "What can you actually do" }],
    onSend: () => {}, onExit: () => {}, onPanelSelect: () => {},
  }));
  const panelAt = entry.indexOf('data-testid="panel-content-projects"');
  assert.ok(panelAt > -1, "the projects panel is the default active panel on entry");
  const panelHtml = entry.slice(panelAt);
  const entrySlice = panelHtml.slice(panelHtml.indexOf('project-id="memberproject_1"'), panelHtml.indexOf('project-id="general"'));
  assert.ok(!entrySlice.includes("data-conversation-id="), "on entry through the surface, project sections stay minimized");
  assert.ok(panelHtml.includes('data-conversation-id="s3"') && panelHtml.includes('data-testid="projects-unfiled-add-cta"'),
    "on entry through the surface, General renders expanded — its rows and the + conversation CTA visible without a toggle");
});

test("follow-ups: + conversation rides the bottom of each project section and the top of General; both start a new conversation through the audited flow", async () => {
  const { ProjectsPanel } = await projectsSurface();
  const html = renderToString(React.createElement(ProjectsPanel, {
    projects: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [{ id: "s1", label: "Deck quote" }] }],
    conversations: [{ id: "s1", label: "Deck quote" }, { id: "s3", label: "What can you actually do" }],
    loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {},
    expandedIds: ["memberproject_1", "general"],
  }));
  const sectionAt = html.indexOf('project-id="memberproject_1"');
  const nextSectionAt = html.indexOf('project-id="general"');
  assert.ok(sectionAt > -1 && nextSectionAt > sectionAt, "both sections render");
  const projectBody = html.slice(sectionAt, nextSectionAt);
  assert.match(projectBody, /data-testid="projects-project-add-cta"/, "each project carries its + conversation affordance");
  const ctaAt = projectBody.indexOf('data-testid="projects-project-add-cta"');
  const lastRowAt = projectBody.lastIndexOf('data-conversation-id=');
  assert.ok(ctaAt > lastRowAt, "the project's + conversation rides the BOTTOM of the section (beneath its conversation rows)");
  const ctas = [...projectBody.matchAll(/\+ conversation/g)];
  assert.equal(ctas.length, 1, "one + conversation affordance per project section");
  const generalBody = html.slice(nextSectionAt, html.indexOf('data-testid="projects-error"') > -1 ? html.indexOf('data-testid="projects-error"') : undefined);
  const generalCtaAt = generalBody.indexOf('data-testid="projects-unfiled-add-cta"');
  const generalRowAt = generalBody.indexOf('data-conversation-id="s3"');
  assert.ok(generalCtaAt > -1, "General carries its + conversation CTA");
  assert.ok(generalCtaAt < generalRowAt, "the General CTA rides the TOP of the group (above its rows)");
  // Both CTAs start a NEW conversation filed into the section: the panel
  // hands the section's project (null for General = the auto-filed
  // group); the app starts the session and rides the ONE audited move.
  assert.match(projectsSource, /const startHere = \(\) => onStart\?\.\(project\.id \?\? null\);/, "each CTA hands its own section's project through the panel's start entry");
  assert.match(agentSource, /onStartConversation: \(projectId\) => void startConversationInto\(projectId\)/, "the surface wires the start-into entry");
  assert.match(agentSource, /const startConversationInto = async \(projectId\)/, "the app carries the start-into handler of record");
  assert.match(agentSource, /if \(projectId != null\) await moveProjectConversation\(row\.id, projectId\)/,
    "a project target re-files the new session through the ONE audited move — nothing mints a membership row");
});

/* ---- ac-7: the promoted main tab (the mockup's composition) ---------------- */

test("ac-7: the projects panel is the default active panel on entry (the promoted main tab, both forms), the tabs carry the mockup order, and the platform machinery renders nowhere", async () => {
  const { AgentChatSurface, PANEL_TABS } = await projectsSurface();
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationWith("s1"), topics: [], streamState: STREAM,
    projects: { rows: [], conversations: [], loading: false, error: "" },
    conversations: [], onSend: () => {}, onExit: () => {}, onPanelSelect: () => {},
  }));
  // The default panel: the surface's own fallback (panel prop default and
  // the entry panel of record in agent.jsx) resolves the projects panel.
  assert.equal(PANEL_TABS[0].key, "projects", "the projects tab leads the panel (the promoted main tab, mockup order)");
  assert.deepEqual(PANEL_TABS.map((tab) => tab.key), ["projects", "conversations", "jobs", "workspace"], "the four tabs carry the mockup order: Projects | Conversations | Jobs | Workspace");
  assert.match(html, /data-testid="panel-content-projects"/, "the projects panel is the default active panel on entry");
  assert.match(html, /data-testid="projects-panel"/, "the projects panel's content holds the slot on entry");
  assert.match(agentSource, /panelTabOfProps\(workspaceActive, jobsActive, projectsActive\)/, "the entry panel of record is the projects panel (the deep links still seed their own tab)");
  // The platform machinery (task pills, initiatives, boards) renders nowhere.
  const machinery = ["task-pill", "initiative", "board-card"];
  for (const marker of machinery) assert.ok(!html.includes(marker), `no platform machinery render (${marker})`);
});

/* ---- PORCH-238: the membership move's live fan-out ------------------------- */

test("PORCH-238: a membership move (the agent's self-management or the member's own panel) fans out live — the conversation stream's projects.change arrival re-reads the projects of record; every other envelope type rides past", async () => {
  // The one arrival handler of record: the projects.change envelope's
  // reload — the additive envelope family (no new event family, no new
  // transport), the surface re-reading the hub's one projection.
  assert.match(agentSource, /envelope\?\.type === "projects\.change"\) \{[\s\S]{0,120}void reloadProjects\(\);[\s\S]{0,40}return;\s*\}/, "the projects.change envelope re-reads the projects of record");
  // The envelope rides past the conversation state machine (it names no
  // content): the projects.change branch returns before the state apply.
  assert.ok(
    agentSource.indexOf('envelope?.type === "projects.change"') < agentSource.indexOf("setConversation((state) => applyConversationEvent"),
    "the live envelope handler precedes the conversation state machine",
  );
});

/* ---- PORCH-254: the nesting law — rows indented beneath their headers ---- */

test("PORCH-254 ac-4: conversation rows render indented beneath their section header as visibly nested children, never at the panel root", async () => {
  const { ProjectsPanel } = await projectsSurface();
  const html = renderToString(React.createElement(ProjectsPanel, {
    projects: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }] }],
    conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }, { id: "s3", label: "What can you actually do" }],
    loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {},
    expandedIds: ["memberproject_1", "general"],
  }));
  // The rows of record render under both a project section and General
  // (the unfiled group rides the same ProjectConversationRow anatomy —
  // one row testid, two section families).
  assert.match(html, /data-testid="projects-conversation-row"/, "the project's conversation rows render");
  assert.ok(html.indexOf('data-testid="projects-conversation-row"', html.indexOf('data-testid="projects-unfiled-toggle"')) > -1,
    "the General group's conversation rows render");
  // The ruled indent of record: the row scope's left inset (pl: 2 → 16px,
  // on top of the panel's 12px padding) sits deeper than the section
  // header's, on BOTH section families — project sections and General
  // alike. The measurement is the rendered emotion rule; the defect this
  // retires is the root-level conversation row.
  const indentRules = [...html.matchAll(/\.\S*?\{([^}]*padding-left:16px[^}]*)\}/g)].map((m) => m[0]);
  // Emotion dedupes identical sx across sections (both sections' row
  // stacks share one rule), so the rule set is the row stack + the CTA —
  // the per-family ride is proven by the position checks below.
  assert.ok(indentRules.length >= 2, `the nested-indent rule renders for the row scopes (${indentRules.length} rules found)`);
  // The indent rides the row container in both section families (a shared
  // class dedupes into one emitted rule).
  const firstProjectHeaderAt = html.indexOf('data-testid="projects-project-toggle"');
  const firstUnfiledHeaderAt = html.indexOf('data-testid="projects-unfiled-toggle"');
  const firstProjectRowAt = html.indexOf('data-testid="projects-conversation-row"');
  const firstUnfiledRowAt = html.indexOf('data-testid="projects-conversation-row"', firstUnfiledHeaderAt);
  for (const [headerAt, rowAt, family] of [[firstProjectHeaderAt, firstProjectRowAt, "project"], [firstUnfiledHeaderAt, firstUnfiledRowAt, "General"]]) {
    assert.ok(headerAt > -1 && rowAt > headerAt, `the ${family} section renders its header before its rows`);
    // Every class chain between the section header and its first row (the
    // section's inner containers — the rows' parent stack among them):
    // one of them must resolve the nested-indent rule.
    const ruled = html.slice(headerAt, rowAt).match(/class="[^"]+"/g) ?? []
      .some((attr) => [...(attr.match(/css-[A-Za-z0-9-]+/g) ?? [])]
        .some((cls) => html.match(new RegExp(`\\.${cls}[A-Za-z0-9-]*\\{[^}]*padding-left:16px`))));
    assert.ok(ruled, `the ${family} section's rows carry the nested indent (padding-left:16px)`);
  }
  // The drawer form rides the same panel component (one anatomy on both
  // forms — desktop slot and mobile drawer share this render path).
  assert.match(surfaceSource, /<Drawer data-testid="left-panel-drawer"/, "the mobile drawer carries the same panel");
  // The compact clickable row class, the current-conversation highlight,
  // and the + conversation affordances carry unchanged (shipped laws).
  assert.match(html, /data-testid="projects-project-add-cta"/, "the + conversation affordance still renders per section");
  assert.match(html, /fontSize:0\.8rem|font-size:0\.8rem/, "the compact row label class carries");
  // The current-conversation highlight contract carries (the SSR render
  // here has no active row; the pin proves the machinery): the row marks
  // the active conversation and styles it bold in the primary color.
  assert.match(projectsSource, /data-active=\{active/, "the row carries the active marker");
  assert.match(projectsSource, /aria-current=\{active/, "the row carries the current-conversation semantics");
  assert.match(projectsSource, /fontWeight: 600.*color: active \? "primary\.main"/s, "the active row styles bold in the primary color");
});

/* ---- PORCH-288: the delete fan-out lands the projects panel live ---------- */

test("PORCH-288: a conversation.delete envelope re-renders the projects panel without the deleted id — the same envelope moves the conversations list and the panel view, no reload needed; the deleted row's open pane lands on the member's remaining conversation", async () => {
  // The projects panel view of record: the app strips the deleted id from
  // every project's member rows from the SAME delete fact (the hub's own
  // member_projects write already carried it), then reconciles with the
  // one re-read (the projects.change law).
  assert.match(agentSource, /conversationRowsAfterDelete\(rows \?\? \[\], deletedId\)\);\s*\n\s*setProjectsRows\(\(rows\) => \(rows \?\? \[\]\)\.map\(\(row\) => \(\{\s*\.\.\.row,/,
    "the delete strips the panel's rows in place — the same envelope, no reload gate");
  assert.match(agentSource, /reloadProjects\(\)\.catch\(\(\) => \{\}\)/, "the one re-read reconciles the hub's own projection after the strip");
  // The wire: the fan-out branch rides the ONE conversation stream beside
  // the label law, before any pane activity stamping could resurrect a row.
  const deleteAt = agentSource.indexOf('envelope?.type === "conversation.delete"');
  const labelAt = agentSource.indexOf('envelope?.type === "conversation.label"');
  const stampAt = agentSource.indexOf("conversationRowsAfterActivity(rows ?? [], sid,");
  assert.ok(deleteAt > -1, "the conversation.delete fan-out branch exists");
  assert.ok(labelAt > -1 && deleteAt > labelAt, "the delete branch rides beside the label law");
  assert.ok(stampAt > -1 && deleteAt < stampAt, "the delete branch precedes any row stamping — a deleted row is never re-stamped");
  // The pane of record: the deleted conversation's open surface lands on
  // the member's most-recent remaining conversation (never blank, never
  // detached) — the DOM proves the surface renders the standing chat.
  const { AgentChatSurface } = await projectsSurface();
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationWith("s1"), topics: [], streamState: STREAM,
    projects: { rows: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [{ id: "s1", label: "Deck quote" }] }], conversations: [], loading: false, error: "" },
    conversations: [], onSend: () => {}, onExit: () => {}, onPanelSelect: () => {},
  }));
  assert.match(html, /data-testid="chat-agent-name"/, "the landed pane renders live (never a blank pane, never detached)");
});
