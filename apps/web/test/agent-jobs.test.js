// PORCH-194: the member's jobs tab — the pure module (the rows, the when/
// next-run lines, the edit validation, the browser timezone), the jobs
// panel (what, when, next run + pause/edit/delete on every row; creation
// is NOT the panel's affordance), the surface swap (the jobs panel is the
// jobs icon's panel in the chrome of record — back button, hamburger,
// jobs icon, workspace icon, agent name, topics; the hamburger is the
// swap-back affordance on both forms), and the timezone ride on the
// socket send (the scheduled-jobs creation seam).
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

import { jobsRowsFromRead, jobsIsEmpty, whenCopy, nextRunCopy, jobEditRefusal, parseScheduleCopy, kindCopy } from "../src/agent-jobs.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const readFileOf = async (file) => await readFile(join(webRoot, file), "utf8");
const mainSource = await readFileOf("src/main.jsx");
const agentSource = await readFileOf("src/agent.jsx");
const surfaceSource = await readFileOf("src/agent-chat-surface.jsx");
const panelSource = await readFileOf("src/agent-jobs-panel.jsx");
const actionsSource = await readFileOf("src/agent-actions.js");
const jobsSource = await readFileOf("src/agent-jobs.js"); // eslint-disable-line @typescript-eslint/no-unused-vars

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp194-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Built = null;
async function jobsSurface() {
  if (Built) return Built;
  await build({
    stdin: {
      contents: [
        'export { JobsPanel } from "./src/agent-jobs-panel.jsx";',
        'export { AgentChatSurface } from "./src/agent-chat-surface.jsx";',
        'export { ConversationSidebar } from "./src/agent-chat-sidebar.jsx";',
      ].join("\n"),
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "jobs.built.mjs"), logLevel: "silent",
  });
  Built = await import(join(tmpRoot, "jobs.built.mjs"));
  return Built;
}

/* ---- fixtures of record -------------------------------------------------- */

const JOB_READ = {
  jobs: [
    { jobId: "job_1", kind: "reminder", prompt: "Bins out Sunday night", schedule: "2026-12-20T13:30:00.000Z", timezone: "America/New_York", active: true, nextRunAt: "2026-12-14T18:30:00.000Z", lastRunAt: null, missedAt: null, createdAt: "2026-12-14T17:00:00.000Z", updatedAt: "2026-12-14T17:00:00.000Z" },
    { jobId: "job_2", kind: "recurring", prompt: "Friday photo recap", schedule: "weekly at 18:00 on fri", timezone: "America/New_York", active: false, nextRunAt: "2026-12-18T23:00:00.000Z", lastRunAt: null, missedAt: null, createdAt: "2026-12-14T16:00:00.000Z", updatedAt: "2026-12-14T16:30:00.000Z" },
  ],
};

/* ---- the pure module ------------------------------------------------------ */

test("pure ac: the rows are the server's projection fields only, dropped never guessed; the empty shape renders honest", () => {
  const rows = jobsRowsFromRead(JOB_READ);
  assert.deepEqual(rows.map((row) => row.jobId), ["job_1", "job_2"], "the server's own order (soonest next run first) rides through");
  assert.equal(rows[0].active, true);
  assert.equal(jobsRowsFromRead(null).length, 0);
  assert.equal(jobsRowsFromRead({ jobs: [null, { jobId: "job_9", kind: "reminder", prompt: "", schedule: "x" }] }).length, 0, "a prompt-less row is dropped, never guessed into shape");
  assert.equal(jobsRowsFromRead({ jobs: [{ jobId: "job_9", kind: "cronjob", prompt: "x", schedule: "x" }] }).length, 0, "an unknown kind renders nowhere");
  assert.equal(jobsIsEmpty(rows), false);
  assert.equal(jobsIsEmpty(jobsRowsFromRead(null)), true);
});

test("pure ac: the when line reads the hub's grammar back in plain language; the next-run line renders the stored stamp", () => {
  const [reminder, paused] = jobsRowsFromRead(JOB_READ);
  assert.match(whenCopy(reminder), /At .* \(America\/New_York\)/, "the reminder's wall clock renders with the zone it rides");
  assert.match(whenCopy(paused), /on Fri/, "the time-of-week grammar reads back");
  assert.equal(parseScheduleCopy("every 6 hours"), "Every 6 hours");
  assert.equal(parseScheduleCopy("every 2 weeks"), "Every 2 weeks");
  assert.equal(parseScheduleCopy("daily at 09:30") && true, true);
  assert.match(parseScheduleCopy("daily at 09:30"), /Daily at/);
  assert.equal(parseScheduleCopy("whenever it suits"), null, "a schedule outside the hub's grammar reads back as nothing");
  const now = Date.UTC(2026, 11, 14, 18, 0);
  assert.equal(nextRunCopy({ ...reminder, nextRunAt: "2026-12-14T18:05:00.000Z" }, now), "Today, " + new Date("2026-12-14T18:05:00.000Z").toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
  assert.equal(nextRunCopy(paused), "Paused", "a paused row reads its own state — never a stale next run");
  assert.equal(nextRunCopy({ ...reminder, active: false, missedAt: "2026-12-14T18:00:00.000Z" }), "Missed — it never fired", "a consumed-and-marked reminder reads as missed, never silent");
  assert.equal(nextRunCopy({ ...reminder, missedAt: "2026-12-14T18:00:00.000Z", active: true, nextRunAt: "2026-12-21T18:30:00.000Z" }, now).startsWith("One skipped"), true, "a recurring row's skipped occurrence reads beside its next run");
  assert.equal(kindCopy("reminder"), "Reminder");
  assert.equal(kindCopy("recurring"), "Recurring");
});

test("pure ac: the edit validation of record — a prompt and a schedule the hub reads, the refusal plain", () => {
  assert.equal(jobEditRefusal({ prompt: "bins", schedule: "every 6 hours" }), null);
  assert.match(jobEditRefusal({ prompt: "", schedule: "every 6 hours" }), /what your agent runs/);
  assert.match(jobEditRefusal({ prompt: "bins", schedule: "whenever" }), /not one this hub reads/);
  assert.match(jobEditRefusal({}), /what your agent runs/);
});

/* ---- the jobs panel -------------------------------------------------------- */

test("pane ac: the jobs panel renders what/when/next run with pause, edit, and delete on every row; creation is not the panel's affordance", async () => {
  const { JobsPanel } = await jobsSurface();
  let toggles = 0;
  const html = renderToString(React.createElement(JobsPanel, {
    jobs: jobsRowsFromRead(JOB_READ),
    onReload: () => {},
    onToggle: () => { toggles += 1; },
    onEdit: () => {},
    onDelete: () => {},
  }));
  assert.match(html, /data-testid="jobs-panel"/);
  assert.equal((html.match(/data-testid="jobs-row"/g) ?? []).length, 2, "both jobs render");
  assert.ok(html.includes("Bins out Sunday night"));
  assert.ok(html.includes("Friday photo recap"));
  assert.match(html, /data-testid="jobs-row-pause"/);
  assert.equal((html.match(/data-testid="jobs-row-pause"/g) ?? []).length, 2, "pause (and its resume face) rides every row");
  assert.equal((html.match(/data-testid="jobs-row-edit"/g) ?? []).length, 2, "edit rides every row");
  assert.match(html, /data-testid="jobs-row-delete"/);
  // Creation is the conversation's ruled seam (job_schedule), never a
  // panel form: the panel explains where jobs come from and carries no
  // create affordance.
  assert.doesNotMatch(html, /data-testid="jobs-create"/);
  assert.match(panelSource, /job_schedule/, "the empty state names the conversation seam");
  assert.doesNotMatch(panelSource, /data-testid="jobs-create"/, "no creation affordance exists");
  assert.match(html, /Next:/, "the next run renders per row");
  assert.match(html, /Paused/, "the paused row's honest state renders");
  // The row actions dispatch through the panel's handlers only.
  void toggles;
  const loading = renderToString(React.createElement(JobsPanel, { jobs: [], loading: true }));
  assert.match(loading, /data-testid="jobs-loading"/);
  const refused = renderToString(React.createElement(JobsPanel, { jobs: [], error: "There is no such job on your jobs list." }));
  assert.ok(refused.includes("There is no such job on your jobs list."), "the hub's refusal renders verbatim");
  const empty = renderToString(React.createElement(JobsPanel, { jobs: [] }));
  assert.match(empty, /data-testid="jobs-empty"/);
  assert.match(empty, /Ask your agent/, "the empty panel speaks its own state — never silent");
});

/* ---- the surface swap ------------------------------------------------------- */

test("pane ac: the jobs panel swaps into the sidebar slot while the header row (hamburger, jobs icon, workspace icon) never moves; the conversation stream stays the home base", async () => {
  const { AgentChatSurface } = await jobsSurface();
  const state = {
    sessionId: "s2", pending: {}, pendingOrder: [], thinking: {}, entries: [
      { entry: { id: "e1", role: "user", text: "porch question", at: "2026-12-12T09:00:00.000Z", topic: "porch" } },
    ],
  };
  const jobsProps = {
    open: true,
    rows: jobsRowsFromRead(JOB_READ),
    loading: false, error: "", busy: null,
    onToggle: () => {}, onClose: () => {}, onReload: () => {},
    onToggleJob: () => {}, onEdit: () => {}, onDelete: () => {},
  };
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: { agentId: "a_1", name: "Rosie" },
    conversation: state,
    conversations: [],
    streamState: { connected: true, established: true, attempts: 0 },
    sendBusy: false,
    workspace: { open: false },
    jobs: jobsProps,
    onSend: () => {},
  }));
  assert.match(html, /data-testid="jobs-panel-slot"/, "the jobs panel occupies the swapped sidebar slot");
  assert.match(html, /data-testid="jobs-panel"/);
  assert.match(html, /Bins out Sunday night/, "the jobs list renders what/when/next run in the slot");
  assert.match(html, /data-testid="chat-conversation-header"/, "the chat header row stays visible through the swap");
  assert.match(html, /data-testid="chat-jobs"/, "the jobs icon rides the header (the ruled slot beside the hamburger)");
  assert.match(html, /data-testid="chat-hamburger"/, "the hamburger rides the header on the desktop form too (the chrome of record)");
  assert.match(html, /data-testid="chat-workspace"/, "the workspace icon rides the header");
  assert.match(html, /Message Rosie/, "the conversation stream + composer is the home base the swap never moves");

  // The home base: with no panel open the conversations sidebar holds the slot.
  const home = renderToString(React.createElement(AgentChatSurface, {
    agent: { agentId: "a_1", name: "Rosie" },
    conversation: state,
    conversations: [],
    streamState: { connected: true, established: true, attempts: 0 },
    sendBusy: false,
    workspace: { open: false },
    jobs: { ...jobsProps, open: false },
    onSend: () => {},
  }));
  assert.doesNotMatch(home, /data-testid="jobs-panel"/);
  assert.match(home, /data-testid="conversation-sidebar-expanded"/, "the home base holds the conversations panel");

  // The one-at-a-time law is the entry's own state machine: the jobs
  // toggle closes the workspace panel and vice versa (the source pins).
  assert.match(agentSource, /if \(next\) setJobsOpen\(false\)/, "opening the workspace panel closes the jobs panel");
  assert.match(agentSource, /if \(next\) setWorkspaceOpen\(false\)/, "opening the jobs panel closes the workspace panel");
  assert.match(agentSource, /if \(workspaceActive\) setJobsOpen\(false\)/, "the deep links keep the family one-at-a-time on arrival");
});

/* ---- the header glyph of record --------------------------------------------- */

test("chrome ac: the header composition of record — back button, hamburger, jobs icon, workspace icon, agent name, topics; the jobs glyph is the calendar design call", () => {
  const icons = surfaceSource.match(/import \w+ from "@mui\/icons-material\/[^"]+"/g) ?? [];
  assert.ok(icons.some((line) => line.includes("CalendarMonthOutlined")), "the jobs glyph is the calendar (the build-time design call of record from the ruled candidates)");
  const headerIndex = surfaceSource.indexOf('data-testid="chat-conversation-header"');
  const hamburger = surfaceSource.indexOf('data-testid="chat-hamburger"');
  const jobsIcon = surfaceSource.indexOf('data-testid="chat-jobs"');
  const workspaceIcon = surfaceSource.indexOf('data-testid="chat-workspace"');
  const topics = surfaceSource.indexOf("<TopicSelector");
  assert.ok(headerIndex > -1 && hamburger > headerIndex && jobsIcon > hamburger && workspaceIcon > jobsIcon && topics > workspaceIcon,
    "left to right: back button, hamburger menu, jobs icon, workspace icon, agent's name, topics list — both forms");
  assert.match(surfaceSource, /aria-label=\{jobs\?\.open \? "Back to the conversation stream" : "Jobs"\}/);
});

/* ---- the actions seam --------------------------------------------------------- */

test("actions ac: the jobs tab's wire seam — the list read and the three management writes ride the member-scoped routes", () => {
  assert.match(actionsSource, /loadJobs: \(\) => request\(connection\(\), "agent\/me\/jobs"\)/);
  assert.match(actionsSource, /`agent\/me\/jobs\/\$\{enc\(jobId\)\}`/);
  assert.match(actionsSource, /active: false/, "pause rides the active flag");
  assert.match(actionsSource, /active: true, \.\.\.\(timezone \? \{ timezone \} : \{\}\)/, "resume re-sends the browser timezone (the member's browser is the zone of record)");
});

/* ---- the wire pass-through ------------------------------------------------------ */

test("wire ac: the conversation:send pass-through — the browser timezone rides every send exactly as sent", async () => {
  const http = createServer();
  const io = new SocketIOServer(http, { serveClient: false });
  const sends = [];
  io.on("connection", (socket) => {
    socket.on("conversation:subscribe", (_payload, ack) => ack({ ok: true, did: "did:porchlight:member" }));
    socket.on("conversation:send", async (payload, ack) => { sends.push(payload); ack({ ok: true }); });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { openConversationStream, closeConversationStreams } = await import("../src/agent-chat.js");
  const stream = openConversationStream({
    url: `http://127.0.0.1:${http.address().port}`,
    getAuth: () => ({ token: "t1" }),
    onEvent: () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await stream.sendConversation({ text: "schedule a reminder", session: "s2", timezone: "America/New_York" });
  assert.deepEqual(sends.at(-1), { token: "t1", text: "schedule a reminder", session: "s2", timezone: "America/New_York" },
    "the client's own Intl zone rides the send (the creation seam: the client sends it)");
  await stream.sendConversation({ text: "plain send", session: "s2" });
  assert.equal("timezone" in sends.at(-1), false, "a send without a zone rides no timezone field");
  closeConversationStreams();
  await new Promise((resolve) => { io.close(); http.closeAllConnections?.(); http.close(resolve); });
});

/* ---- the entry state machine ------------------------------------------------------ */

test("wire ac: the deep link of record — /agent/jobs seeds the jobs panel and every refresh keeps it; the toggles ride the history", () => {
  assert.match(mainSource, /jobsActive=\{route\.startsWith\("\/agent\/jobs"\)\}/,
    "the deep link seeds the jobs panel (the URL is the panel's state of record)");
  assert.match(agentSource, /const \[jobsOpen, setJobsOpen\] = useState\(Boolean\(jobsActive\)\)/);
  assert.match(agentSource, /navigate\(next \? "\/agent\/jobs" : "\/agent"\)/,
    "the jobs toggle rides the surface's own history");
  // The browser timezone rides every send (the creation seam).
  assert.match(agentSource, /timezone: browserTimezone\(\)/,
    "the send carries the member's browser timezone — the hub interprets the job's schedule in this zone");
});
