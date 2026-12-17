// PORCH-222: the combined projects + workspace reshape (the Dec 16
// amendment, pair 1) — the projects panel as the promoted MAIN tab: each
// project a section carrying its name + "..." menu, compact clickable
// conversation rows, and its workspace folder-tree browser; the unfiled
// group (General) with the same anatomy; the membership re-file riding
// ONE audited move (drag, kebab, picker, and the agent's self-management
// alike); the current-context indicator in the chat header; the project
// pill under the conversations rows' titles; machine parity asserts ride
// the mockup of record. The pure surfaces bundle with esbuild and render
// with react-dom/server (the agent-chrome.test.js pattern).
// PORCH-231: the panel amendment of record (the Dec 16 live-use round) —
// General (the unfiled group) expands by default on every entry; project
// sections keep the shipped minimize-by-default law with the active
// conversation's section opening alongside.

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

/** The mirror shape of record (GET /agent/me/workspace/mirror): files
 * grouped under their projects with their real workspace paths, the ONE
 * unfiled bucket beneath. */
const MIRROR = {
  projects: [
    { id: "memberproject_1", name: "Lakeside reno", files: [
      { path: "notes/project-notes.md", name: "project-notes.md", size: 100, at: "2026-12-16T10:00:00.000Z", sessionLabel: "Deck quote" },
      { path: "notes/images/circle-cross.png", name: "circle-cross.png", size: 240, at: "2026-12-16T10:05:00.000Z", sessionLabel: "Deck quote" },
    ] },
  ],
  unfiled: [
    { path: "library.png", name: "library.png", size: 40, at: "2026-12-16T09:00:00.000Z", sessionLabel: "What can you actually do" },
  ],
};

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

/* ---- ac-1: the combined projects + workspace panel ------------------------ */

test("ac-1: each project renders as a section with its ... menu, compact clickable conversation rows, and its workspace folder-tree browser; the unfiled group (General) carries the same anatomy", async () => {
  const { ProjectsPanel } = await projectsSurface();
  const html = renderToString(React.createElement(ProjectsPanel, {
    projects: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }] }],
    conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }, { id: "s3", label: "What can you actually do" }],
    mirror: MIRROR,
    loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {}, onFileAction: () => {},
    // Project sections minimize by default; the anatomy asserts ride the
    // controlled expansion (both sections open for this render).
    expandedIds: ["memberproject_1", "general"],
  }));
  // The project section: name + kebab menu (the add affordance inside),
  // its compact clickable conversation rows, and its workspace browser.
  assert.match(html, /data-testid="projects-project-row"/, "the project renders as a titled section");
  assert.match(html, /data-testid="projects-project-browser"/, "the project section carries its workspace browser");
  assert.match(html, /data-testid="projects-folder-row"/, "the browser renders folder rows (the open/closed structure)");
  assert.match(html, /data-testid="projects-file-row"/, "the browser renders file rows over the mirror's real paths");
  // The tree composes from the file paths: notes > images > circle-cross.
  const branch = html.match(/data-testid="projects-folder-row"/);
  assert.ok(branch, "the folder branch renders");
  assert.ok(html.includes("notes") && html.includes("images") && html.includes("circle-cross.png"),
    "the nested folder structure composes from the files' real workspace paths");
  // The private-eyes law: view + download ride EVERY workspace row.
  assert.match(html, /data-testid="projects-file-view"/, "view rides the browser's file rows");
  assert.match(html, /data-testid="projects-file-download"/, "download rides the browser's file rows");
  const fileRow = html.slice(html.indexOf('data-testid="projects-file-row"'));
  assert.ok(fileRow.includes("projects-file-view") && fileRow.includes("projects-file-download"),
    "both affordances ride each file row (projects and General alike)");
  // The compact conversation rows carry the open affordance (the deep-link
  // family's entry) — clickable, smaller than the conversations-tab rows.
  assert.match(projectsSource, /onOpen\?\.\(row\.id\)/, "the rows open the conversation (the surface wires the open entry)");
  assert.match(projectsSource, /draggable={!disabled}/, "the rows carry the drag re-file affordance too");
  assert.match(html, /data-testid="projects-unfiled-row"/, "the unfiled group renders beneath the projects");
  assert.ok(html.includes("General"), "the unfiled group renders by its name of record (no placeholder label)");
  assert.match(html, /data-testid="projects-unfiled-browser"/, "the unfiled group carries its own workspace browser");
  assert.ok(html.includes("library.png"), "the mirror's unfiled bucket rides the General browser");
  // The General section carries the same anatomy: name + "..." menu +
  // compact rows + browser (asserted above) — its kebab's picker files a
  // conversation into General (the move with no project).
  assert.match(html, /data-testid="projects-unfiled-menu"/, "the unfiled group's ... menu renders (the same anatomy)");
  assert.match(projectsSource, /"General"/, "the unfiled group's member-facing name of record is General");
});

/* ---- ac-2: the current-context indicator ---------------------------------- */

test("ac-2: the open project conversation carries the current-context indicator; an unfiled conversation carries none; the indicator never mints or re-files", async () => {
  const { AgentChatSurface } = await projectsSurface();
  const base = { agent: AGENT, topics: [], streamState: STREAM, conversations: [], onSend: () => {}, onExit: () => {}, panel: "conversations", onPanelSelect: () => {} };
  const filed = renderToString(React.createElement(AgentChatSurface, {
    ...base, conversation: conversationWith("s1"), contextProject: { id: "memberproject_1", name: "Lakeside reno" },
  }));
  assert.match(filed, /data-testid="chat-context-indicator"/, "the indicator renders in the chat panel");
  const headerAt = filed.indexOf('data-testid="chat-conversation-header"');
  const nameAt = filed.indexOf("Pemberton", headerAt);
  const indicatorAt = filed.indexOf('data-testid="chat-context-indicator"', nameAt);
  assert.ok(indicatorAt > nameAt, "the indicator rides beside the surface identity (the mockup: agent name + project)");
  const scope = filed.slice(indicatorAt, indicatorAt + 600);
  assert.ok(scope.includes("Lakeside reno"), "the indicator names the project by its name of record");
  const unfiled = renderToString(React.createElement(AgentChatSurface, {
    ...base, conversation: conversationWith("s3"), contextProject: null,
  }));
  assert.ok(!unfiled.includes('data-testid="chat-context-indicator"'), "an unfiled conversation renders no indicator");
  // Display only: the indicator composes no write path of any kind.
  assert.match(surfaceSource, /contextProject\?\.name && \(/, "the indicator renders conditionally on the resolved project");
  assert.doesNotMatch(surfaceSource, /onMoveConversation=\{contextProject|onCreate=\{contextProject/,
    "the indicator never mints or re-files (no write handler rides it)");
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
    mirror: MIRROR, loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {}, onFileAction: () => {},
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
  // PORCH-223 (ac-3): the move re-reads the ONE mirror read of record —
  // the per-project browsers re-project the re-filed files on the move's
  // own read (the same read the workspace tab's browser renders from).
  assert.match(agentSource, /await reloadProjects\(\);\s*\/\/ PORCH-223[\s\S]*?await reloadWorkspaceMirror\(\);/,
    "a re-file re-reads the mirror — the per-project browsers re-project on the move's own read");
});

/* ---- the Dec 16 live-use follow-ups (Brian's four asks) -------------------- */

test("PORCH-231: General expands by default on every entry — rows, browser, and the + conversation CTA visible without a toggle; project sections keep the shipped minimize-by-default law with the active conversation's section opening alongside", async () => {
  const { ProjectsPanel } = await projectsSurface();
  const props = {
    projects: [{ id: "memberproject_1", name: "Lakeside reno", conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }] }],
    conversations: [{ id: "s1", label: "Deck quote" }, { id: "s2", label: null }, { id: "s3", label: "What can you actually do" }],
    mirror: MIRROR, loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {}, onFileAction: () => {},
  };
  // Fresh entry, nothing active: General ships OPEN — its row, its
  // browser, and its top "+ conversation" CTA render without any toggle —
  // while Lakeside keeps the shipped minimize-by-default law ("Projects
  // should be minimized by default", the PORCH-222 follow-up intact).
  const closed = renderToString(React.createElement(ProjectsPanel, props));
  const projectSlice = closed.slice(closed.indexOf('project-id="memberproject_1"'), closed.indexOf('project-id="general"'));
  assert.ok(!projectSlice.includes("data-conversation-id="), "the project section minimizes by default — no rows render closed");
  assert.ok(!projectSlice.includes('data-testid="projects-project-add-cta"'), "the project's + conversation CTA stays inside its body");
  assert.ok(!projectSlice.includes('data-testid="projects-project-browser"'), "the project's browser stays inside its body");
  assert.ok(closed.includes('data-conversation-id="s3"'), "General expands by default — the unfiled rows render without a toggle");
  assert.ok(closed.includes('data-testid="projects-unfiled-add-cta"'), "General's + conversation CTA is visible without a toggle");
  assert.ok(closed.includes('data-testid="projects-unfiled-browser"'), "General's browser renders open beneath its rows");
  assert.ok(closed.includes("library.png"), "the unfiled mirror bucket rides the open General browser");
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
      mirror: MIRROR, loading: false, error: "", busy: null,
      onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
      onStartConversation: () => {}, onReload: () => {}, onFileAction: () => {},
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
    mirror: MIRROR, loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {}, onFileAction: () => {},
    expandedIds: ["memberproject_1", "general"],
  }));
  const sectionAt = html.indexOf('project-id="memberproject_1"');
  const nextSectionAt = html.indexOf('project-id="general"');
  assert.ok(sectionAt > -1 && nextSectionAt > sectionAt, "both sections render");
  const projectBody = html.slice(sectionAt, nextSectionAt);
  assert.match(projectBody, /data-testid="projects-project-add-cta"/, "each project carries its + conversation affordance");
  const browserAt = projectBody.indexOf('data-testid="projects-project-browser"');
  const ctaAt = projectBody.indexOf('data-testid="projects-project-add-cta"');
  assert.ok(browserAt > -1 && ctaAt > browserAt, "the project's + conversation rides the BOTTOM of the section (beneath rows and browser)");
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
  assert.match(agentSource, /workspaceActive \? "workspace" : jobsActive \? "jobs" : projectsActive \? "projects" : "projects"/, "the entry panel of record is the projects panel (the deep links still seed their own tab)");
  // The platform machinery (task pills, initiatives, boards) renders nowhere.
  const machinery = ["task-pill", "initiative", "board-card"];
  for (const marker of machinery) assert.ok(!html.includes(marker), `no platform machinery render (${marker})`);
});
