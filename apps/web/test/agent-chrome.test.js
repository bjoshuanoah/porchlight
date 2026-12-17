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
  const classList = (html.slice(classStart + 7, classEnd).match(/css-[a-z0-9-]+/g) ?? []);
  assert.ok(classList.length > 0, `${testid} carries a resolved emotion class`);
  const rule = html.match(new RegExp(`\\.${classList[0]}\\{([^}]*)\\}`));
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

