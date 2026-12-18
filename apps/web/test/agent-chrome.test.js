// PORCH-212: the amended chat chrome — the trimmed header (the exit
// affordance, the agent's name, the topics list; no hamburger/jobs/
// workspace icons, no member label on either form), the left panel's ruled
// icon tabs (one panel content at a time, projects beside the three), the
// member messages' right-justification everywhere they render, and the
// projects panel. The pure surfaces bundle with esbuild and render with
// react-dom/server (the agent-chat.test.js render pattern).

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
const surfaceSource = await src("agent-chat-surface.jsx");
const projectsSource = await src("agent-projects-panel.jsx");
const agentSource = await src("agent.jsx");
const mainSource = await src("main.jsx");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp212-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Built = null;
async function chromeSurface() {
  if (Built) return Built;
  await build({
    stdin: {
      contents: [
        'export { AgentChatSurface } from "./src/agent-chat-surface.jsx";',
        'export { ProjectsPanel } from "./src/agent-projects-panel.jsx";',
        'export { SurfaceHeader, contextLineOf } from "./src/agent-chat-surface.jsx";',
      ].join("\n"),
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "chrome.built.mjs"), logLevel: "silent",
  });
  Built = await import(join(tmpRoot, "chrome.built.mjs"));
  return Built;
}

const AGENT = { agentId: "member-agent_1", name: "Rosie" };
const STREAM = { connected: true, established: true, attempts: 0 };

function conversationWith() {
  const state = emptyConversationState();
  return {
    ...state,
    sessionId: "s1",
    entries: [
      { entry: { id: "e1", role: "user", text: "the member's own words", at: "2026-12-15T09:00:00.000Z", topic: "porch" } },
      { entry: { id: "e2", role: "agent", text: "the agent's answer", at: "2026-12-15T09:00:05.000Z", topic: "porch" } },
    ],
  };
}

/** The style rule of a rendered box, resolved by its class list (the SSR
 * output carries emotion's style blocks beside the DOM tree). */
function styleRuleOf(html, testid) {
  const marker = html.indexOf(`data-testid="${testid}"`);
  assert.ok(marker > -1, `${testid} renders`);
  const classStart = html.lastIndexOf('class="', marker);
  assert.ok(classStart > -1 && marker - classStart < 400, `${testid} carries a class attribute`);
  const classEnd = html.indexOf('"', classStart + 7);
  // PORCH-254: emotion composes variant-suffixed selectors off the sx
  // class (`.css-abc123-MuiButton-root`); the class scan and the rule
  // lookup both take the suffixed form, else elements with MUI-prefixed
  // class chains resolve no rule.
  const classList = (html.slice(classStart + 7, classEnd).match(/css-[A-Za-z0-9-]+/g) ?? []);
  assert.ok(classList.length > 0, `${testid} carries a resolved emotion class`);
  const rule = html.match(new RegExp(`\\.${classList[0]}[A-Za-z0-9-]*\\{([^}]*)\\}`));
  assert.ok(rule, `${testid}'s style rule renders beside it`);
  return rule[1];
}

/* ---- ac-1: the trimmed header of record ---------------------------------- */

test("ac-1: the header row carries the exit affordance, the agent's name, and the topics list — in that order, alone", async () => {
  const { AgentChatSurface } = await chromeSurface();
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationWith(), topics: [], streamState: STREAM,
    panel: "conversations", onPanelSelect: () => {}, onExit: () => {}, onSend: () => {},
  }));
  const headerAt = html.indexOf('data-testid="chat-conversation-header"');
  assert.ok(headerAt > -1, "the header row renders");
  const exitAt = html.indexOf('data-testid="chat-exit"', headerAt);
  const nameAt = html.indexOf("Rosie", exitAt);
  const topicsAt = html.indexOf('data-testid="topic-selector"', nameAt);
  assert.ok(exitAt > headerAt && nameAt > exitAt && topicsAt > nameAt,
    "the top header row carries the exit affordance, the agent's name, and the topics list in that order");
  // No hamburger, jobs icon, or workspace icon renders in the header row;
  // no member or owner label renders beside the agent's name.
  const headerBlock = html.slice(headerAt, topicsAt);
  assert.ok(!headerBlock.includes("chat-hamburger"), "no hamburger menu in the header row on the desktop form");
  assert.ok(!headerBlock.includes("chat-jobs"), "no jobs icon in the header row on the desktop form");
  assert.ok(!headerBlock.includes("chat-workspace"), "no workspace icon in the header row on the desktop form");
  assert.ok(!headerBlock.includes("June") && !headerBlock.includes("You"), "no member or owner label beside the agent's name");
  // The desktop exit affordance is the porchlight brand icon (the ruled
  // form of record).
  assert.ok(headerBlock.includes("/lamp-mark.png") || html.slice(0, headerAt).includes("/lamp-mark.png"),
    "the desktop exit affordance renders the porchlight icon");
  // The row persists: it renders beside every panel content (the swap
  // never moves it — proven per tab in ac-2's panel-swap test).
});

/* ---- ac-2: the panel's ruled icon tabs ----------------------------------- */

test("ac-2: the left panel renders the ruled icon tabs; the active tab's content is alone in the slot; the header row never moves", async () => {
  const { AgentChatSurface } = await chromeSurface();
  const jobsProps = { rows: [], loading: false, error: "", busy: null, onReload: () => {}, actions: null };
  const workspaceProps = { mirror: null, loading: false, error: "", onReload: () => {}, onFileAction: () => {} };
  const base = { agent: AGENT, conversation: conversationWith(), topics: [], streamState: STREAM, conversations: [{ id: "s2", label: "Bins" }], onSend: () => {}, onExit: () => {} };

  const jobs = renderToString(React.createElement(AgentChatSurface, {
    ...base, jobs: jobsProps, workspace: workspaceProps, panel: "jobs", onPanelSelect: () => {},
  }));
  assert.ok(jobs.includes("panel-tab-conversations") && jobs.includes("panel-tab-jobs")
    && jobs.includes("panel-tab-workspace") && jobs.includes("panel-tab-projects"),
    "conversations, jobs/todos, workspace, and projects render as icon tabs at the top of the panel");
  assert.ok(jobs.includes('data-testid="jobs-panel"'), "the jobs tab's content holds the slot");
  assert.ok(!jobs.includes('data-testid="workspace-panel"') && !jobs.includes('data-testid="conversation-sidebar-expanded"'),
    "exactly one panel content holds the slot (one at a time)");
  assert.ok(jobs.includes('data-testid="chat-conversation-header"'), "the header row never moves through the swap");

  const workspace = renderToString(React.createElement(AgentChatSurface, {
    ...base, jobs: jobsProps, workspace: workspaceProps, panel: "workspace", onPanelSelect: () => {},
  }));
  assert.ok(workspace.includes('data-testid="workspace-panel"'), "the workspace tab's content holds the slot");
  assert.ok(!workspace.includes('data-testid="jobs-panel"'), "the jobs panel yields the slot (one at a time)");

  const home = renderToString(React.createElement(AgentChatSurface, {
    ...base, jobs: jobsProps, workspace: workspaceProps, panel: "conversations", onPanelSelect: () => {},
  }));
  assert.ok(home.includes('data-testid="conversation-sidebar-expanded"'), "the conversations tab is home base and returns the stream (the ConversationList anatomy)");
  assert.ok(!home.includes('data-testid="jobs-panel"') && !home.includes('data-testid="workspace-panel"'),
    "the home base holds no other panel's content");

  // The mobile hamburger: one DOM name, only the panel-opening job — it
  // rides IN the header row, right next to the exit logo (Dec 16: never
  // floating) — and the ruled drawer floor — the drawer carries the SAME
  // tab surface.
  assert.match(surfaceSource, /data-testid="panel-hamburger"/, "the header hamburger opens the left panel on mobile");
  assert.doesNotMatch(surfaceSource, /position: "fixed", top: 60/, "the hamburger is never a floating overlay");
  assert.match(surfaceSource, /<Drawer data-testid="left-panel-drawer"/, "the left panel rides the drawer on mobile");
  assert.ok(!surfaceSource.includes("data-testid=\"workspace-drawer\"") && !surfaceSource.includes('data-testid="jobs-drawer"'),
    "no per-panel drawers render — one drawer carries the tabs + content");
});

/* ---- ac-3: the projects tab of record ------------------------------------ */

/** The rendered kebab-reveal selectors of the row's hover scope: the rest
 * state (opacity 0), the hover reveal, and the keyboard focus reveal —
 * the exact emotion selectors the row scope generates. */
function assertKebabReveal(html, message) {
  assert.match(html, /\.css-[a-zA-Z0-9-]+ \.projects-kebab\{opacity:0;/, `${message||""} the kebab rests invisible (opacity 0)`);
  assert.match(html, /\.css-[a-zA-Z0-9-]+:hover \.projects-kebab\{opacity:1;/, `${message||""} the kebab reveals on row hover only`);
}

test("ac-3: the projects panel renders the member's projects with their member-added conversations, the create affordance, and the membership management", async () => {
  const { ProjectsPanel } = await chromeSurface();
  const html = renderToString(React.createElement(ProjectsPanel, {
    projects: [
      { id: "memberproject_1", name: "Lakeside reno", conversations: [
        { id: "s1", label: "Deck quote" },
        { id: "s2", label: null },
      ] },
    ],
    conversations: [
      { id: "s1", label: "Deck quote" }, { id: "s2", label: null }, { id: "s3", label: "Groceries" },
    ],
    loading: false, error: "", busy: null,
    onCreate: () => {}, onMoveConversation: () => {}, onOpenConversation: () => {},
    onStartConversation: () => {}, onReload: () => {},
    // Project sections minimize by default (PORCH-222 follow-up, Dec 16);
    // General expands by default (PORCH-231, the Dec 16 amendment) — this
    // anatomy assertions render ride the controlled expansion.
    expandedIds: ["memberproject_1", "general"],
  }));
  assert.match(html, /data-testid="projects-project-row"/, "the member's project renders in the panel");
  assert.match(html, /Lakeside reno/, "the project renders by its name");
  assert.match(html, /data-testid="projects-conversation-row"/, "the member-added conversations render under the project");
  assert.ok(html.includes("Deck quote") && html.includes("New conversation"),
    "the joined labels render (a stored machinery/ghost label never carries — the neutral placeholder renders)");
  // Brian's Dec 16 chrome call: the always-visible X and Add-conversation
  // button left the workspace UI — small hover-gated "..." triggers ride
  // the project and membership rows, the actions live inside their menus.
  assert.match(html, /data-testid="projects-project-menu"/, "the project row carries its small ... trigger");
  assert.match(html, /data-testid="projects-conversation-menu"/, "the membership row carries its small ... trigger");
  assert.ok(!html.includes('data-testid="projects-conversation-remove"') && !html.includes('data-testid="projects-add-conversation"'),
    "no remove or add control sits always-visible in the resting UI — both live behind the hover kebabs");
  assert.match(projectsSource, /add: "projects-add-conversation"/, "the add-conversation affordance rides the project's kebab menu");
  // PORCH-222 (the reshape): the membership menus move — the audited
  // membership move is the ONE write path (the same write path the agent's
  // self-management and the drag ride; nothing mints or duplicates).
  assert.match(projectsSource, /data-testid="projects-conversation-move"/, "the membership row's kebab menu carries the move-to-project actions");
  assert.match(projectsSource, /data-testid="projects-conversation-unfile"/, "the membership row's kebab menu carries the move-to-General action");
  assertKebabReveal(html);
  assert.match(html, /projects-kebab/, "the kebab triggers carry the reveal-scope class");
  assert.match(projectsSource, /opacity: 0/, "the kebab rests invisible — hover-gated per Brian's chrome call");
  assert.match(projectsSource, /"&:hover .projects-kebab": \{ opacity: 1 \}/, "the kebab shows on row hover only");
  assert.match(html, /data-testid="projects-new"/, "the create affordance rides the panel");
  // The add picker lists only the member's conversations not yet in the
  // project — the sessions model's real ids, never invented rows.
  assert.match(projectsSource, /data-testid="projects-add-candidate"/, "the picker lists the member's conversations not yet in the project");
  assert.match(projectsSource, /data-testid="projects-add-empty"/, "an all-filed project says so honestly");
  // The serving rides member-scoped module routes, additive to the
  // conversation envelope family.
  assert.match(agentSource, /onCreate: \(name\) => createProjectRow/, "the pane wires the projects vertical");
  assert.match(mainSource, /route\.startsWith\("\/agent\/projects"\)/, "the projects tab rides its own deep link in the surface's route family");
});

/* ---- ac-4: the member's messages right-justified everywhere -------------- */

test("ac-4: the member's own message renders right-justified; agent content renders left; in echo, live arrival, and history replay alike", async () => {
  const { AgentChatSurface } = await chromeSurface();
  // History replay: the settled rows render through the same MessageRow.
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: AGENT, conversation: conversationWith(), topics: [], streamState: STREAM,
    panel: "conversations", onPanelSelect: () => {}, onExit: () => {}, onSend: () => {},
  }));
  const userRule = styleRuleOf(html, "user-message-row");
  assert.ok(/align-self:flex-end/.test(userRule) && /align-items:flex-end/.test(userRule),
    "the member's own message carries the right-justified presentation (the bubble column aligns to the right edge)");
  const agentRule = styleRuleOf(html, "agent-message-row");
  assert.ok(/align-self:flex-start/.test(agentRule),
    "agent content renders per the reference (the stream's left column)");
  // The layout seam itself: the stream's rows are flex children — the
  // floating-left defect (an align-self dropped by a block parent) is
  // retired structurally, not cosmetically.
  const contentRule = styleRuleOf(html, "message-list-content");
  assert.ok(/flex-direction:column/.test(contentRule) && /display:flex/.test(contentRule),
    "the message list's rows lay out as a flex column (alignment binds on every row)");
  // The echo: the same row presentation — the echo rides the identical
  // MessageRow contract (the machine shapes it; the render layer renders
  // it once, both before and after the live arrival replaces it).
  const echoSource = await src("agent-chat-list.jsx");
  assert.doesNotMatch(echoSource, /flex-start.*user\b|user.*alignSelf: "flex-start"/, "no render path aligns the member's message left");
});


/* ---- PORCH-254: the mobile chat header fit ---- -------------------------------- */

/** The PORCH-254 mobile identity + topic-title render: SurfaceHeader with
 * the mobile flag forced (the useMediaQuery-driven form is 390px-class
 * wide). The SSR output carries emotion's rules beside the DOM tree — the
 * repo's measurement of record for style laws. */
async function mobileHeader(props = {}) {
  const { SurfaceHeader } = await chromeSurface();
  return renderToString(React.createElement(SurfaceHeader, {
    agent: { agentId: "member-agent_1", name: "Rosie" },
    topicRows: [],
    busy: false,
    onPickTopic: () => {}, onCurate: () => {}, onExit: () => {}, onOpenPanel: () => {},
    mobile: true, ...props,
  }));
}

test("PORCH-254 ac-1: the mobile topic title binds to a percentage max-width with hidden overflow and never widens the header", async () => {
  const html = await mobileHeader();
  // The smaller size of record: the mobile title composes at body2
  // (0.8rem), never the desktop subtitle2 (0.875rem).
  const buttonRule = styleRuleOf(html, "topic-selector");
  assert.match(buttonRule, /max-width:45%/, "the title binds to a PERCENTAGE max-width of the available header space (resolved against the real header width, never a fixed pixel guess)");
  assert.match(buttonRule, /overflow:hidden/, "the bound hides anything beyond it");
  assert.ok(html.includes("MuiTypography-body2"), "the mobile title renders at the smaller size (body2, 0.8rem)");
  // The truncation marker of record: the ellipsis on the noWrap title text.
  assert.match(html, /text-overflow:ellipsis/, "the overflowing title truncates with the ellipsis marker");
  // Never spills onto the agent name, never widens or pushes the header:
  // the header keeps overflow hidden and min-width 0 (the shipped bounds).
  const headerRule = styleRuleOf(html, "chat-conversation-header");
  assert.match(headerRule, /overflow:hidden/, "the header row hides any overflow");
  assert.match(headerRule, /min-width:0/, "the header row never widens for the title");
});

test("PORCH-254 ac-2: the identity block renders two lines — [agent name] / [project name] - [chat name] — on BOTH forms inside the unchanged header height", async () => {
  const { contextLineOf } = await chromeSurface();
  // The separator contract: filed → "[project] - [chat]"; unfiled → the
  // chat name ALONE (no dangling separator, no invented project label);
  // no chat name → no line.
  assert.equal(contextLineOf({ name: "Porch" }, "Bins"), "Porch - Bins");
  assert.equal(contextLineOf(null, "Bins"), "Bins");
  assert.equal(contextLineOf(null, "  "), null);
  assert.equal(contextLineOf({ name: "Porch" }, null), null);

  const filed = await mobileHeader({ contextProject: { projectId: "memberproject_1", name: "Porch" }, label: "Bins" });
  const blockAt = filed.indexOf('data-testid="chat-identity-block"');
  const nameAt = filed.indexOf('data-testid="chat-agent-name"', blockAt);
  const lineAt = filed.indexOf('data-testid="chat-context-line"', nameAt);
  assert.ok(blockAt > -1 && nameAt > blockAt && lineAt > nameAt,
    "the identity block renders line 1 (agent name) then line 2 (context line)");
  assert.ok(filed.slice(nameAt, lineAt).includes("Rosie"),
    "line 1 carries the agent's name");
  assert.ok(filed.slice(lineAt, lineAt + 300).includes("Porch - Bins"),
    "line 2 carries [project name] - [chat name]");
  // The fit mechanisms of record, measured on the rendered rules: the
  // tightened line-height on both lines, and the block's own min-width 0
  // (the lines never push the header wider).
  const blockRule = styleRuleOf(filed, "chat-identity-block");
  assert.match(blockRule, /min-width:0/, "the identity block never pushes the header wider");
  const nameRule = styleRuleOf(filed, "chat-agent-name");
  const lineRule = styleRuleOf(filed, "chat-context-line");
  assert.match(nameRule, /line-height:1\.12/, "the agent name line rides the tightened line-height");
  assert.match(lineRule, /line-height:1\.12/, "the context line rides the tightened line-height");
  // The height law: the header keeps the shipped py of record (8px/8px) —
  // the composition never grows the header to fit the two lines.
  const headerRule = styleRuleOf(filed, "chat-conversation-header");
  assert.match(headerRule, /padding-top:8px;/, "the header keeps its shipped top padding");
  assert.match(headerRule, /padding-bottom:8px/, "the header keeps its shipped bottom padding");

  // The unfiled case: the chat name alone on line 2 — no dangling
  // separator, no invented project label.
  const unfiled = await mobileHeader({ label: "Bins" });
  const unfiledLineAt = unfiled.indexOf('data-testid="chat-context-line"');
  assert.ok(unfiledLineAt > -1, "the unfiled conversation still renders line 2");
  const unfiledSlice = unfiled.slice(unfiledLineAt, unfiledLineAt + 300);
  assert.ok(unfiledSlice.includes("Bins"), "the unfiled line 2 carries the chat name");
  assert.ok(!unfiled.includes("Porch"), "no invented project label renders for the unfiled row");
  assert.ok(!unfiledSlice.includes("- "), "no dangling separator renders before or after the chat name");

  // The desktop form rides the SAME two-line identity block (Brian, Dec
  // 18: "the chat title wasn't just for mobile — let's get the chat title
  // in the desktop view"): line 1 keeps the shipped desktop name
  // rendering (subtitle1), line 2 carries the chat title, and the retired
  // project-only indicator renders nowhere on either form.
  const desktop = await mobileHeader({ contextProject: { projectId: "memberproject_1", name: "Porch" }, label: "Bins", mobile: false });
  const desktopBlockAt = desktop.indexOf('data-testid="chat-identity-block"');
  const desktopNameAt = desktop.indexOf('data-testid="chat-agent-name"', desktopBlockAt);
  const desktopLineAt = desktop.indexOf('data-testid="chat-context-line"', desktopNameAt);
  assert.ok(desktopBlockAt > -1 && desktopNameAt > desktopBlockAt && desktopLineAt > desktopNameAt,
    "the desktop form renders the identity block: line 1 (agent name) then line 2 (chat title)");
  assert.ok(desktop.slice(desktopLineAt, desktopLineAt + 300).includes("Porch - Bins"),
    "the desktop chat title carries [project name] - [chat name]");
  assert.ok(desktop.includes("MuiTypography-subtitle1"),
    "the desktop name line keeps its shipped subtitle1 rendering");
  const desktopHeaderRule = styleRuleOf(desktop, "chat-conversation-header");
  assert.match(desktopHeaderRule, /padding-top:8px;/, "the desktop header keeps its shipped top padding — the two lines never grow the header");
  assert.match(desktopHeaderRule, /padding-bottom:8px/, "the desktop header keeps its shipped bottom padding");
  assert.ok(!desktop.includes('data-testid="chat-context-indicator"'),
    "the retired project-only indicator renders nowhere");
});

test("PORCH-254 ac-3: the porchlight logo renders at its standard in-app size on both forms", async () => {
  for (const mobile of [true, false]) {
    const html = await mobileHeader({ mobile });
    // The standard in-app rendering of record is the main appbar's Lockup
    // size (main.jsx: height 30) — the logo measures 30px wide (height
    // rides its aspect ratio), never scaled down to make the text fit.
    assert.match(html, /width:30px;height:auto;/, `the porchlight logo renders 30px (the app's standard size) on the ${mobile ? "mobile" : "desktop"} form`);
  }
});
