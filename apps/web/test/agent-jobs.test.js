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

import { jobsRowsFromRead, jobsIsEmpty, whenCopy, nextRunCopy, jobEditRefusal, parseScheduleCopy, scheduleSpecText, jobsRowsAfterEnvelope } from "../src/agent-jobs.js";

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
        'export { JobsPanel, JobsRow } from "./src/agent-jobs-panel.jsx";',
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

// PORCH-201: the jobs engine's own row projection (modules/jobs
// projection.js) — both rows carry the structured spec of record: job_1
// the one-time wall clock ({ class: "once", at: "YYYY-MM-DDTHH:mm" } — the
// wall clock in the job's zone, never an absolute ISO; 13:30 in
// America/New_York is the engine's "Dec 20 at 1:30 PM"), job_2 the weekly
// class with ONE weekday.
const JOB_READ = {
  jobs: [
    { jobId: "job_1", kind: "scheduled", title: "Bins out Sunday night", instructions: "Set the bins out before bedtime Sunday.", action: { type: "reminder", payload: {} }, schedule: { tz: "America/New_York", spec: { class: "once", at: "2026-12-20T13:30" }, nextRunAt: "2026-12-14T18:30:00.000Z" }, scheduleReadback: "Dec 20 at 1:30 PM", timezone: "America/New_York", delivery: null, status: "active", active: true, nextRunAt: "2026-12-14T18:30:00.000Z", lastRunAt: null, missedAt: null, consumedAt: null, createdAt: "2026-12-14T17:00:00.000Z", updatedAt: "2026-12-14T17:00:00.000Z" },
    { jobId: "job_2", kind: "scheduled", title: "Friday photo recap", instructions: "Summarize this week's porch photos.", action: { type: "agent-check", payload: {} }, schedule: { tz: "America/New_York", spec: { class: "weekly", weekday: 5, time: "18:00" }, nextRunAt: "2026-12-18T23:00:00.000Z" }, scheduleReadback: "Weekly at 6:00 PM on Friday", timezone: "America/New_York", delivery: null, status: "paused", active: false, nextRunAt: "2026-12-18T23:00:00.000Z", lastRunAt: null, missedAt: null, consumedAt: null, createdAt: "2026-12-14T16:00:00.000Z", updatedAt: "2026-12-14T16:30:00.000Z" },
  ],
};

/* ---- the pure module ------------------------------------------------------ */

test("pure ac: the rows are the server's projection fields only, dropped never guessed; the empty shape renders honest", () => {
  const rows = jobsRowsFromRead(JOB_READ);
  assert.deepEqual(rows.map((row) => row.jobId), ["job_1", "job_2"], "the server's own order (soonest next run first) rides through");
  assert.equal(rows[0].active, true);
  assert.equal(rows[0].title, "Bins out Sunday night", "line one is the engine's title");
  assert.equal(rows[0].instructions, "Set the bins out before bedtime Sunday.", "the editor's contract rides the row");
  assert.equal(jobsRowsFromRead(null).length, 0);
  assert.equal(jobsRowsFromRead({ jobs: [null, { jobId: "job_9", kind: "scheduled", title: "", schedule: { spec: "x" } }] }).length, 0, "a title-less row is dropped, never guessed into shape");
  assert.equal(jobsRowsFromRead({ jobs: [{ jobId: "job_9", kind: "batch", title: "x", schedule: { spec: "x" } }] }).length, 0, "an unknown kind renders nowhere");
  assert.equal(jobsRowsFromRead({ jobs: [{ jobId: "job_8", kind: "scheduled", title: "x", instructions: null, action: null, schedule: null, scheduleReadback: null, timezone: null, delivery: null, status: "active", active: true, nextRunAt: null, lastRunAt: null, missedAt: null, consumedAt: null }] }).length, 1, "a null-optional projection row still renders (the server's fields only)");
  assert.equal(jobsRowsFromRead({ jobs: null }).length, 0, "no envelope, no rows");
  assert.equal(jobsIsEmpty(rows), false);
  assert.equal(jobsIsEmpty(jobsRowsFromRead(null)), true);
});

test("pure ac: the when caption reads the engine's own readback back with the row's state; the next-run line renders the stored stamp", () => {
  const [reminder, paused] = jobsRowsFromRead(JOB_READ);
  assert.equal(whenCopy(reminder), "Dec 20 at 1:30 PM (America/New_York)", "the engine's own readback rides verbatim with the zone it rides");
  assert.equal(whenCopy(paused), "Weekly at 6:00 PM on Friday (America/New_York) · Paused", "a paused row reads its state on the caption line");
  assert.equal(whenCopy({ ...paused, scheduleReadback: null }), whenCopy(paused), "a row without the engine's readback falls to the grammar copy of record");
  assert.match(whenCopy({ ...paused, missedAt: "2026-12-14T22:30:00.000Z" }), /· Missed /, "a marked row reads its missed fact on the caption line");
  assert.equal(scheduleSpecText(reminder), "2026-12-20T13:30", "the once spec's wall clock prints back as the typed copy of record");
  assert.equal(scheduleSpecText(paused), "weekly at 18:00 on fri", "the weekly spec prints the typed copy of record (ONE day of the week)");
  assert.equal(scheduleSpecText({ schedule: { spec: "daily at 15:00" } }), "daily at 15:00", "a plain spec string rides through verbatim");
  assert.equal(parseScheduleCopy("every 6 hours"), "Every 6 hours");
  assert.equal(parseScheduleCopy("every 30 minutes"), "Every 30 minutes");
  assert.equal(parseScheduleCopy("every 2 days"), "Every 2 days");
  assert.equal(parseScheduleCopy("every 2 weeks"), "Every 14 days", "weeks convert to hours and read back in the interval copy");
  assert.equal(parseScheduleCopy("every 0 hours"), null, "the hub's interval floor rides the mirror");
  assert.equal(parseScheduleCopy("every 4000 weeks"), null, "the hub's interval ceiling rides the mirror");
  assert.equal(parseScheduleCopy("daily at 09:30"), "Daily at 9:30 AM");
  assert.equal(parseScheduleCopy("weekly at 18:00 on fri"), "Weekly at 6:00 PM on Friday", "the engine's own weekday words read back");
  assert.equal(parseScheduleCopy("weekly at 18:00 on tues, fri"), null, "the weekly class carries ONE day of the week — a multi-day copy reads back as nothing");
  assert.equal(parseScheduleCopy("weekly at 18:00 on fun days"), null, "an unknown day reads back as nothing");
  assert.equal(parseScheduleCopy("the fourth Sunday of each month at 11:00"), "The fourth Sunday of each month at 11:00 AM", "the ordinal rule of record reads back in the engine's own phrasing");
  assert.equal(parseScheduleCopy("monthly on the 4th Friday at 23:00"), "The fourth Friday of each month at 11:00 PM", "both ordinal word orders ride the mirror");
  assert.equal(parseScheduleCopy("the ninth Sunday of each month at 11:00"), null, "an ordinal the hub refuses reads back as nothing");
  assert.equal(parseScheduleCopy("the first Funday of each month at 11:00"), null, "an unknown weekday reads back as nothing");
  assert.equal(parseScheduleCopy("2026-12-20T13:30"), "At 1:30 PM Dec 20, 2026", "the one-time wall clock reads back in display phrasing");
  assert.equal(parseScheduleCopy("whenever it suits"), null, "a schedule outside the hub's grammar reads back as nothing");
  const now = Date.UTC(2026, 11, 14, 18, 0);
  assert.equal(nextRunCopy({ ...reminder, nextRunAt: "2026-12-14T18:05:00.000Z" }, now), "Today, " + new Date("2026-12-14T18:05:00.000Z").toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
  assert.equal(nextRunCopy(paused), "", "a paused row reads its state on the caption — never a stale next run");
  assert.equal(nextRunCopy({ ...reminder, nextRunAt: "not a stamp" }), "Dec 20 at 1:30 PM", "without a stamp the engine's own readback is the next line — never a recompute");
  assert.equal(nextRunCopy({ ...reminder, scheduleReadback: null, nextRunAt: null }), "—", "no stamp and no readback renders the honest dash");
  assert.equal(nextRunCopy({ ...reminder, active: true, consumedAt: "2026-12-14T18:00:00.000Z" }, now), "Ran once — Today, " + new Date("2026-12-14T18:00:00.000Z").toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }), "a consumed one-time reads as plainly done");
});

test("pure ac: the edit validation of record — the short display title, the instructions, and a schedule the hub reads, every refusal plain", () => {
  assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: "every 6 hours" }), null);
  assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: "the fourth Sunday of each month at 11:00" }), null, "the ordinal rides the validation of record");
  assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: "monthly on the fourth Sunday at 23:00" }), null, "both ordinal word orders ride the validation of record");
  assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: "weekly at 18:00 on tues, fri" }), "That schedule is not one this hub reads — recurring jobs say “every 6 hours”, “daily at 09:30”, “weekly at 18:00 on fri” (one day of the week), or an ordinal rule (“the fourth Sunday of each month at 23:00” — also “monthly on the fourth Sunday at 23:00”); a one-time job carries “YYYY-MM-DDTHH:mm”.", "a multi-day weekly copy refuses — the weekly class carries ONE day of the week");
  assert.match(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: "weekly at 18:00 on tues, fri" }), /one day of the week/, "the refusal copy names the one-weekday rule");
  assert.match(jobEditRefusal({ title: "", instructions: "bins", schedule: "every 6 hours" }), /display title/, "the short, friendly display title is its own field — never instruction text");
  assert.match(jobEditRefusal({ title: "Bins out", instructions: "", schedule: "every 6 hours" }), /what your agent runs/);
  assert.match(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: "whenever" }), /not one this hub reads/);
  assert.match(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: "whenever" }), /fourth Sunday/, "the refusal names the ordinal rules");
  assert.match(jobEditRefusal({}), /display title/, "an empty editor refuses on the title first");
});

/* ---- the jobs panel -------------------------------------------------------- */

test("pane ac: the compact drawer rows — two lines per job, the overflow menu carrying pause/resume/edit/delete, row select expanding the details; creation is not the panel's affordance", async () => {
  const { JobsPanel, JobsRow } = await jobsSurface();
  const html = renderToString(React.createElement(JobsPanel, {
    jobs: jobsRowsFromRead(JOB_READ),
    onReload: () => {},
    onToggle: () => {},
    onEdit: () => {},
    onDelete: () => {},
  }));
  assert.match(html, /data-testid="jobs-panel"/);
  assert.equal((html.match(/data-testid="jobs-row"/g) ?? []).length, 2, "both jobs render");
  assert.ok(html.includes("Bins out Sunday night"));
  assert.ok(html.includes("Friday photo recap"));
  // Two lines per row: line 1 the title, line 2 the when line (schedule +
  // state). The next run lives in the row's EXPANDED details, not the
  // compact line — a closed drawer renders no Next: and no editor.
  assert.equal((html.match(/data-testid="jobs-row-title"/g) ?? []).length, 2, "line one is the engine's display title");
  assert.equal((html.match(/data-testid="jobs-row-when"/g) ?? []).length, 2, "line two is the engine's plain-language schedule readback with the row's state");
  assert.equal((html.match(/data-testid="jobs-row-select"/g) ?? []).length, 2, "row select is the expansion affordance");
  assert.equal((html.match(/data-testid="jobs-row-menu"/g) ?? []).length, 2, "the overflow trigger rides every row");
  assert.equal((html.match(/data-testid="jobs-row-chevron"/g) ?? []).length, 2, "the row's chevron rides every row (the screenshot's trailing affordance)");
  assert.doesNotMatch(html, /data-testid="jobs-row-pause"/, "a closed overflow menu renders no action items");
  assert.doesNotMatch(html, /Next:/, "the next run renders in the details, not the compact line");
  assert.doesNotMatch(html, /data-testid="jobs-row-editor"/, "no editor is open on a landing");
  // The screenshot's "+ New job" affordance rides the header once the
  // wire half carries it; the editor opens from the member's own tap and
  // rides the SAME field contract as the row editor (title, instructions,
  // schedule — never one field conflating with the other).
  const wired = renderToString(React.createElement(JobsPanel, {
    jobs: jobsRowsFromRead(JOB_READ),
    onReload: () => {},
    onToggle: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onCreate: () => {},
  }));
  assert.match(wired, /data-testid="jobs-new"/, "the New job affordance rides the header when the wire half carries it");
  assert.match(panelSource, /data-testid="jobs-create-editor"/, "the create editor rides the drawer's own editor contract");
  assert.match(panelSource, /data-testid="jobs-new-title"/, "the create's title field is its own field");
  assert.match(panelSource, /data-testid="jobs-new-instructions"/, "the create's instructions field is its own field");
  const unwired = renderToString(React.createElement(JobsPanel, {
    jobs: jobsRowsFromRead(JOB_READ),
    onReload: () => {},
    onToggle: () => {},
    onEdit: () => {},
    onDelete: () => {},
  }));
  assert.doesNotMatch(unwired, /data-testid="jobs-new"/, "without the wire half no create affordance renders");
  // Creation is also the conversation's ruled seam (job_schedule): the
  // empty state names both paths — the drawer button and the seam.
  assert.match(panelSource, /job_schedule/, "the empty state names the conversation seam");
  // The paused row's honest state renders on the when line (the engine's
  // own state suffix).
  assert.match(html, /Paused/, "the paused row reads its state");
  // The drawer's source law: pause, resume, edit, and delete all live in
  // the row's overflow menu; the menu opens per row.
  assert.match(panelSource, /data-testid="jobs-row-pause"/, "pause rides the overflow menu");
  assert.match(panelSource, /data-testid="jobs-row-resume"/, "resume is the menu's face for a paused row");
  assert.match(panelSource, /data-testid="jobs-row-edit"/, "edit rides the overflow menu");
  assert.match(panelSource, /data-testid="jobs-row-delete"/, "delete rides the overflow menu");
  const loading = renderToString(React.createElement(JobsPanel, { jobs: [], loading: true }));
  assert.match(loading, /data-testid="jobs-loading"/);
  const refused = renderToString(React.createElement(JobsPanel, { jobs: [], error: "There is no such job on your jobs list." }));
  assert.ok(refused.includes("There is no such job on your jobs list."), "the hub's refusal renders verbatim");
  const empty = renderToString(React.createElement(JobsPanel, { jobs: [], onCreate: () => {} }));
  assert.match(empty, /data-testid="jobs-empty"/);
  assert.match(empty, /ask your agent/, "the empty panel speaks its own state — never silent");

  // The expanded row: the details render the stored next run and the
  // row's instruction contract (never the title, never conflated).
  const expanded = renderToString(React.createElement(JobsRow, {
    row: jobsRowsFromRead(JOB_READ)[0],
    expanded: true,
  }));
  assert.match(expanded, /data-testid="jobs-row-details"/, "selecting a row expands its details");
  assert.match(expanded, /Next:/, "the next run renders in the expanded details");
  assert.ok(expanded.includes("Set the bins out before bedtime Sunday."), "the full agent instructions render in the details");
  assert.ok(!expanded.includes("data-testid=\"jobs-row-title\">Set the bins out"), "the title never renders instruction text");

  // The editor of record: the title field and the full instructions field
  // are separate fields by law.
  const editing = renderToString(React.createElement(JobsRow, {
    row: jobsRowsFromRead(JOB_READ)[0],
    expanded: true,
    busy: { action: "edit", jobId: "job_1", editing: "job_1" },
    onEdit: () => {},
  }));
  assert.match(editing, /data-testid="jobs-row-editor"/);
  assert.match(editing, /data-testid="jobs-row-edit-title"/, "the display title edits in its own field");
  assert.match(editing, /data-testid="jobs-row-edit-instructions"/, "the full agent instructions stay in the editor, separate from the title");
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

test("actions ac: the jobs tab's wire seam — the list read and the three management writes ride the engine's routes; the typed copy resolves into the spec of record before the wire; the edit carries its own display title", () => {
  assert.match(actionsSource, /loadJobs: \(\) => request\(connection\(\), "jobs"\)/, "the list read is the engine's own vertical");
  assert.match(actionsSource, /`jobs\/\$\{enc\(jobId\)\}`/, "the three management writes ride /jobs/:jobId");
  assert.match(actionsSource, /editJob: \(jobId, \{ title, instructions, schedule, timezone \} = \{\}\) => \{/, "the edit carries the engine's editor body — the display title rides its own field");
  assert.match(actionsSource, /\.\.\.\(typeof title === "string" \? \{ title \} : \{\}\)/, "the title never conflates with the instructions body");
  assert.match(actionsSource, /createJob: \(\{ title, instructions, schedule, timezone \} = \{\}\) => \{/, "the create affordance rides the engine's own POST /jobs write");
  assert.match(actionsSource, /request\(connection\(\), "jobs", \{\s*method: "POST"/, "the create write is the engine's own POST /jobs route");
  assert.ok((actionsSource.match(/const spec = scheduleSpecOfCopy\(schedule\)/g) ?? []).length === 2, "the typed copy resolves into the structured recurrence spec of record before the wire — on both the create and the edit");
  assert.ok((actionsSource.match(/schedule: spec \?\? schedule/g) ?? []).length === 2, "the resolved spec rides the body (the raw copy rides only as the backstop the hub refuses authoritatively)");
  assert.match(actionsSource, /action: "agent-check"/, "the member-created job asks its assigned agent to run the instructions, the engine's own action type");
  assert.match(agentSource, /createJob\(\{ title, instructions, schedule, timezone: browserTimezone\(\) \}\)/, "the create re-sends the browser timezone — the new job's zone of record");
  assert.match(actionsSource, /active: false/, "pause rides the active flag");
  assert.match(actionsSource, /active: true, \.\.\.\(timezone \? \{ timezone \} : \{\}\)/, "resume re-sends the browser timezone (the member's browser is the zone of record)");
});

/* ---- the pure live-envelope application ------------------------------------ */

test("pure ac: the drawer applies jobs envelopes in place — created/updated merge the projection, removed drops, runs leave the merge to the list read", () => {
  const rows = jobsRowsFromRead(JOB_READ);
  // A job created elsewhere lands in the list with its own projection, never
  // re-sorted, never recomputed client-side.
  const created = jobsRowsFromRead({ jobs: [{ jobId: "job_live", kind: "scheduled", title: "Drink water", instructions: "Fill a glass.", action: { type: "reminder", payload: {} }, schedule: { tz: "America/New_York", spec: { class: "daily", time: "15:00" }, nextRunAt: null }, scheduleReadback: "Daily at 3:00 PM", timezone: "America/New_York", delivery: null, status: "active", active: true, nextRunAt: null, lastRunAt: null, missedAt: null, consumedAt: null, createdAt: "2026-12-15T10:00:00.000Z", updatedAt: "2026-12-15T10:00:00.000Z" }] });
  const afterCreate = jobsRowsAfterEnvelope(rows, { type: "jobs.job.created", jobId: "job_live", ownerId: "did:porchlight:member", job: created[0] });
  assert.deepEqual(afterCreate.map((row) => row.jobId), ["job_1", "job_2", "job_live"], "a live-created job appends — the server's order is the list read's law");
  // An edit merges in place, keyed by the jobId.
  const afterUpdate = jobsRowsAfterEnvelope(rows, { type: "jobs.job.updated", jobId: "job_2", ownerId: "did:porchlight:member", job: { ...created[0], jobId: "job_2", title: "Renamed in place" } });
  assert.equal(afterUpdate[1].title, "Renamed in place");
  assert.equal(afterUpdate[0].title, "Bins out Sunday night", "the sibling row never moves");
  // A removed job drops by id.
  const afterRemove = jobsRowsAfterEnvelope(rows, { type: "jobs.job.removed", jobId: "job_1", ownerId: "did:porchlight:member" });
  assert.deepEqual(afterRemove.map((row) => row.jobId), ["job_2"]);
  // The run envelopes carry no job projection — the merge declines; the wire
  // half answers them with the list read.
  assert.equal(jobsRowsAfterEnvelope(rows, { type: "jobs.run.settled", jobId: "job_1", ownerId: "did:porchlight:member" }), rows, "a run envelope leaves the rows untouched");
  assert.equal(jobsRowsAfterEnvelope(rows, null), rows, "a shapeless envelope never invents a change");
});

/* ---- the jobs live transport -------------------------------------------------- */

test("wire ac: the jobs stream — the subscribe ack sets the routing key, engine envelopes ride jobs-event by owner, and another owner's fan-out drops", async () => {
  const http = createServer();
  const io = new SocketIOServer(http, { serveClient: false });
  let client = null;
  let subscribePayload = null;
  io.on("connection", (socket) => {
    socket.on("jobs:subscribe", (payload, ack) => {
      client = socket;
      subscribePayload = payload;
      ack({ ok: true, did: "did:porchlight:member" });
    });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { openJobsStream, closeJobsStreams } = await import("../src/agent-jobs-stream.js");
  const events = [];
  openJobsStream({
    url: `http://127.0.0.1:${http.address().port}`,
    getAuth: () => ({ token: "t1" }),
    onEvent: (envelope) => events.push(envelope),
    log: { debug: () => {} },
  });
  await new Promise((resolve) => setTimeout(() => { assert.ok(client, "the client subscribed with the current credential"); resolve(); }, 300));
  assert.deepEqual(subscribePayload, { token: "t1" }, "the token rides the subscribe message, never the handshake");
  // The member's OWN envelope rides through — the engine fan-out only ever
  // reaches its owner's channel, and the direct emit exercises the client's
  // own routing law (the envelope carries the owner did as ownerId).
  client.emit("jobs-event", { type: "jobs.job.created", jobId: "job_live", ownerId: "did:porchlight:member" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(events.length, 1, "the member's own envelope rides through");
  assert.equal(events[0].type, "jobs.job.created");
  io.emit("jobs-event", { type: "jobs.job.created", jobId: "job_foreign", ownerId: "did:porchlight:other" });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(events.length, 1, "a cross-owner envelope never reaches the drawer");
  io.emit("jobs-event", { type: "jobs.job.created", jobId: "job_shapeless" });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(events.length, 1, "an envelope with no owner key is dropped — routing only");
  closeJobsStreams();
  await new Promise((resolve) => { io.close(); http.closeAllConnections?.(); http.close(resolve); });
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
