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

import { jobsRowsFromRead, jobsIsEmpty, whenCopy, nextRunCopy, jobEditRefusal, parseScheduleCopy, scheduleSpecText, jobsRowsAfterEnvelope, jobRunRow, jobRunsRowsFromRead, jobRunOutcomeCopy, jobRunWorkCopy, jobRunDeliveryCopy } from "../src/agent-jobs.js";
import {
	editorDraftOfSpec, specOfEditorDraft, editScheduleDraft, refusalFieldOf, previewCopy, zoneOptions,
	deliveryDraftOfDelivery, deliveryDraftEmpty, RECURRENCE_CLASSES, WEEKDAY_OPTIONS, ORDINAL_OPTIONS, notifySwitchDraft,
	draftErrorAfterEdit,
} from "../src/jobs-editor-model.js";
import { deliveryBody } from "../src/automations-model.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const readFileOf = async (file) => await readFile(join(webRoot, file), "utf8");
const mainSource = await readFileOf("src/main.jsx");
const agentSource = await readFileOf("src/agent.jsx");
const surfaceSource = await readFileOf("src/agent-chat-surface.jsx");
const panelSource = await readFileOf("src/agent-jobs-panel.jsx");
const actionsSource = await readFileOf("src/agent-actions.js");
const jobsSource = await readFileOf("src/agent-jobs.js"); // eslint-disable-line @typescript-eslint/no-unused-vars
const pickerSourceShared = await readFileOf("src/picker.jsx");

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
        'export { JobsPanel, JobsRow, ScheduleEditor, DeliveryEditor } from "./src/agent-jobs-panel.jsx";',
        'export { AddUserPicker, deliveryRouteNote } from "./src/picker.jsx";',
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

test("pure ac: the edit validation of record — the short display title, the instructions, a structured schedule draft with its kind and class, and the two delivery switches' explicit law, every refusal plain", () => {
	const onceDraft = { kind: "once", at: "2026-12-20T13:30", timezone: "America/Chicago" };
	const dailyDraft = { kind: "recurring", class: "daily", time: "15:00" };
	const weeklyDraft = { kind: "recurring", class: "weekly", weekday: 5, time: "18:00" };
	assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: onceDraft }), null);
	assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: dailyDraft }), null);
	assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: weeklyDraft }), null, "the weekly class carries ONE day of the week — the class controls serialize it");
	assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: null }), "Pick one — One time, or Recurring with its rule (Every N hours, Daily, Weekly, or Monthly).", "the Schedule section's own kind refusal");
	assert.match(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: { kind: "recurring", class: null } }), /Choose a recurrence/, "the recurrence class is its own field — the refusal names it");
	assert.match(jobEditRefusal({ title: "", instructions: "bins", schedule: dailyDraft }), /display title/, "the short, friendly display title is its own field — never instruction text");
	assert.match(jobEditRefusal({ title: "Bins out", instructions: "", schedule: dailyDraft }), /what your agent runs/);
	assert.equal(
		jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: dailyDraft, delivery: { notifyEnabled: true, notifyRecipients: [] } }),
		"A notification switch that is on names who receives the notification — no implicit recipients, ever.",
		"the notify switch refuses without naming its recipients — the engine's own law client-side",
	);
	assert.equal(
		jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: dailyDraft, delivery: { notifyEnabled: false, notifyRecipients: [], channelEnabled: true, channelDestination: "group", channelGroupId: "" } }),
		"A channel switch that is on names its explicit destination — a channel or the Porchlight timeline. No implicit destination, ever.",
		"the channel switch refuses without its explicit destination",
	);
	assert.equal(jobEditRefusal({ title: "Bins out", instructions: "bins", schedule: dailyDraft, delivery: { notifyEnabled: false, notifyRecipients: [], channelEnabled: true, channelDestination: "timeline", channelGroupId: "" } }), null, "the timeline destination is explicit");
	assert.match(jobEditRefusal({}), /display title/, "an empty editor refuses on the title first");
});

/* ---- the schedule editor's pure model -------------------------------------- */

test("pure ac: the schedule editor's class controls map one-to-one onto the structured spec of record — every class both ways, nothing invented, shared values carry", () => {
	// The stored spec expands into the class controls (the SAME editor
	// populated from the stored schedule on expansion).
	assert.deepEqual(
		editorDraftOfSpec({ class: "once", at: "2026-12-20T13:30" }, "America/New_York"),
		{ kind: "once", class: "daily", at: "2026-12-20T13:30", hours: "", time: "", weekday: "", ordinal: "first", timezone: "America/New_York" },
		"a stored once job populates the one-time fields (the hub's existing YYYY-MM-DDTHH:mm wall clock behind the form)",
	);
	const weekly = editorDraftOfSpec({ class: "weekly", weekday: 5, time: "18:00" }, "America/New_York");
	assert.equal(weekly.kind, "recurring");
	assert.equal(weekly.class, "weekly");
	assert.equal(weekly.weekday, 5, "the weekly class carries ONE day of the week");
	assert.equal(weekly.time, "18:00");
	assert.equal(weekly.timezone, "America/New_York");
	const monthly = editorDraftOfSpec({ class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" });
	assert.equal(monthly.ordinal, "fourth");
	assert.equal(monthly.weekday, 0);
	assert.equal(monthly.at, "");
	assert.equal(editorDraftOfSpec({ class: "interval", hours: 6 }).hours, "6", "the every-N-hours rule's number rides as the field's value");
	assert.equal(editorDraftOfSpec({ class: "daily", time: "09:30" }).time, "09:30");
	const fresh = editorDraftOfSpec(null, "UTC");
	assert.equal(fresh.kind, "recurring", "a fresh editor seeds Recurring");
	assert.equal(fresh.class, "daily");
	assert.equal(fresh.time, "");
	assert.equal(fresh.timezone, "UTC");
	assert.equal(editorDraftOfSpec({ class: "cron", time: "12:00" }, null).class, "daily", "a class outside the spec of record reads the fresh default — nothing invented");

	// Serialization: the draft resolves into the exact spec of record.
	assert.deepEqual(specOfEditorDraft({ kind: "once", at: "2026-12-20T13:30" }), { class: "once", at: "2026-12-20T13:30" });
	assert.deepEqual(specOfEditorDraft({ kind: "recurring", class: "interval", hours: "6" }), { class: "interval", hours: "6" });
	assert.deepEqual(specOfEditorDraft({ kind: "recurring", class: "daily", time: "09:30" }), { class: "daily", time: "09:30" });
	assert.deepEqual(specOfEditorDraft({ kind: "recurring", class: "weekly", weekday: 5, time: "18:00" }), { class: "weekly", weekday: 5, time: "18:00" });
	assert.deepEqual(
		specOfEditorDraft({ kind: "recurring", class: "monthly-ordinal", ordinal: "fourth", weekday: "", time: "23:00" }),
		{ class: "monthly-ordinal", ordinal: "fourth", weekday: null, time: "23:00" },
		"a missing field goes to the hub empty — the hub's refusal names the field and lands at it",
	);
	assert.equal(specOfEditorDraft({ kind: "recurring", class: "cron" }), null, "a class outside the grammar resolves nothing");
	assert.equal(specOfEditorDraft(null), null);

	// Class switching carries the shared values (time, weekday) wherever the
	// classes share them; switching kind seeds the defaults.
	const carried = editScheduleDraft({ kind: "recurring", class: "weekly", weekday: 5, time: "18:00", ordinal: "first", timezone: null }, { class: "monthly-ordinal" });
	assert.deepStrictEqual(
		specOfEditorDraft(carried),
		{ class: "monthly-ordinal", ordinal: "first", weekday: 5, time: "18:00" },
		"weekly → monthly carries the weekday AND the time",
	);
	const toDaily = editScheduleDraft(carried, { class: "daily" });
	assert.equal(toDaily.time, "18:00", "the time carries into Daily");
	assert.equal(toDaily.class, "daily");
	const seeded = editScheduleDraft({ kind: "recurring", class: null }, {});
	assert.equal(seeded.class, "daily", "Recurring without a class seeds Daily");
	const onceSwitch = editScheduleDraft(seeded, { kind: "once" });
	assert.equal(onceSwitch.kind, "once", "the segmented control is the kind's only set of gates");

	// The engine's refusal field paths land at the controls.
	assert.equal(refusalFieldOf("schedule.weekday"), "weekday");
	assert.equal(refusalFieldOf("schedule.at"), "at");
	assert.equal(refusalFieldOf("schedule.hours"), "hours");
	assert.equal(refusalFieldOf("schedule.time"), "time");
	assert.equal(refusalFieldOf("schedule.ordinal"), "ordinal");
	assert.equal(refusalFieldOf("schedule"), null, "a section-level refusal rides the section");
	assert.equal(refusalFieldOf(null), null);

	// The preview copy: the engine's own readback + the concrete next
	// occurrence in the job's zone (read back, never recomputed).
	assert.equal(previewCopy({ spec: { class: "once" }, readback: "Dec 20 at 1:30 PM" }), "Dec 20 at 1:30 PM", "a one-time readback already carries its date");
	const recurring = previewCopy(
		{ spec: { class: "daily" }, readback: "Daily at 9:30 AM", nextRunAt: "2026-12-17T15:30:00.000Z", tz: "America/Chicago" },
		{ timezone: "America/Chicago" },
	);
	assert.match(recurring, /^Daily at 9:30 AM — /, "the recurring preview carries the concrete next occurrence");
	assert.doesNotMatch(recurring, /2026-12-17T15/, "the stamp reads the stored instant in the zone's language, never a raw ISO");
	assert.equal(previewCopy(null), null);
	assert.equal(previewCopy({ readback: null }), null, "a preview without the engine's readback prints nothing");

	// The zone options ride the device's own Intl list (the user-settings
	// controller's seam), with a stored zone the list lacks riding in front.
	const zones = zoneOptions(null, "America/Legacy_Alias_Of_Record");
	assert.equal(zones[0], "America/Legacy_Alias_Of_Record", "a stored zone the Intl list lacks still renders as the editable choice");
	const deviceZones = zoneOptions(null, null);
	assert.ok(deviceZones.includes("America/Chicago"), "the device's zone list is the source of record");
	assert.ok(deviceZones.length > 0, "a device with supported zones offers them — an empty list falls to the honest copy");

	// The controls' enumerations are the engine's own.
	assert.deepStrictEqual(ORDINAL_OPTIONS.map((entry) => entry.value), ["first", "second", "third", "fourth", "fifth", "last"]);
	assert.deepStrictEqual(WEEKDAY_OPTIONS.map((entry) => entry.value), [0, 1, 2, 3, 4, 5, 6]);
	assert.deepStrictEqual(RECURRENCE_CLASSES.map((entry) => entry.value), ["interval", "daily", "weekly", "monthly-ordinal"]);
});

test("pure ac: the two delivery switches edit the config object only — the Automations builder's OWN serialization, recipients named, destination explicit", () => {
	const empty = deliveryDraftEmpty();
	assert.equal(empty.notifyEnabled, false);
	assert.equal(empty.channelEnabled, false);
	assert.deepStrictEqual(
		deliveryBody(empty),
		{ notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } },
		"both switches off = the job runs silently and still logs — the run history is the contract",
	);
	const stored = deliveryDraftOfDelivery({ notify: { enabled: true, recipients: ["did:porchlight:one", "did:porchlight:two"] }, channel: { enabled: true, destination: "grp_1" } });
	assert.equal(stored.notifyEnabled, true);
	assert.deepStrictEqual(stored.notifyRecipients, ["did:porchlight:one", "did:porchlight:two"]);
	assert.deepStrictEqual(stored.notifyNames, [], "a stored job's recipients carry no names client-side — the chips read 'A family member', never a DID");
	assert.equal(stored.channelDestination, "group");
	assert.equal(stored.channelGroupId, "grp_1");
	assert.deepStrictEqual(
		deliveryBody(stored),
		{ notify: { enabled: true, recipients: ["did:porchlight:one", "did:porchlight:two"] }, channel: { enabled: true, destination: "grp_1" } },
		"the stored config round-trips through the builder's ONE serialization",
	);
	const timeline = deliveryDraftOfDelivery({ notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: "timeline" } });
	assert.equal(timeline.channelDestination, "timeline");
	assert.deepStrictEqual(
		deliveryBody({ ...timeline, notifyEnabled: true, notifyRecipients: ["did:porchlight:one"] }),
		{ notify: { enabled: true, recipients: ["did:porchlight:one"] }, channel: { enabled: true, destination: "timeline" } },
		"the timeline is an explicit destination of record",
	);
});

test("PORCH-243 ac-1: the notify switch's turn sensibly defaults the configuring member on — their own job can notify its own user", () => {
	const selfRow = { did: "did:porchlight:brian", name: "Brian" };
	// Flipping on over an empty set seeds the member's own row.
	const seeded = notifySwitchDraft(deliveryDraftEmpty(), selfRow);
	assert.equal(seeded.notifyEnabled, true);
	assert.deepStrictEqual(seeded.notifyRecipients, [selfRow.did]);
	assert.deepStrictEqual(seeded.notifyNames, ["Brian"]);
	// The switch off never claims recipients; a named set survives a
	// disable/resume cycle untouched.
	const named = { notifyEnabled: true, notifyRecipients: [selfRow.did], notifyNames: ["Brian"], channelEnabled: false };
	const off = notifySwitchDraft(named, selfRow);
	assert.equal(off.notifyEnabled, false);
	assert.deepStrictEqual(off.notifyRecipients, [selfRow.did], "a disable keeps the named set");
	const resumed = notifySwitchDraft(off, selfRow);
	assert.equal(resumed.notifyEnabled, true);
	assert.deepStrictEqual(resumed.notifyRecipients, [selfRow.did], "a re-enable resumes the set instead of inventing names");
	// A member whose own row never resolved (unwired or failed read): the
	// switch still turns on with no claimed recipients — the picker still
	// offers self; the save-time validation refuses an unnamed set.
	const noSelf = notifySwitchDraft(deliveryDraftEmpty(), null);
	assert.equal(noSelf.notifyEnabled, true);
	assert.deepStrictEqual(noSelf.notifyRecipients, []);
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
  // The Schedule section of record (the reopen, Brian, Dec 2026): the
  // segmented One time / Recurring control, the recurrence class's own
  // fields, the time zone beside them, and the pre-save Next run preview.
  assert.match(panelSource, /data-testid="jobs-editor-kind-once"/, "One time is the segmented control's own segment");
  assert.match(panelSource, /data-testid="jobs-editor-kind-recurring"/, "Recurring is the segmented control's other segment");
  assert.match(panelSource, /data-testid="jobs-editor-class"/, "the recurrence class select (Every N hours / Daily / Weekly / Monthly) rides the schedule section");
  assert.match(panelSource, /data-testid="jobs-editor-ordinal"/, "the monthly rule's ordinal control (Fourth → Sunday → 11:00 PM) rides the editor");
  assert.match(panelSource, /data-testid="jobs-editor-weekday"/, "the day-of-the-week control rides the weekly and monthly classes");
  assert.match(panelSource, /data-testid="jobs-editor-timezone"/, "the schedule's time zone renders beside the fields");
  assert.match(panelSource, /data-testid="jobs-editor-preview"/, "the pre-save Next run preview rides the editor — the engine's own resolution, one source");
  assert.match(panelSource, /data-testid="jobs-editor-notify-switch"/, "Notifications is the delivery config's own independent switch");
  assert.match(panelSource, /data-testid="jobs-editor-channel-switch"/, "Post to channel is its own independent switch");
  assert.match(panelSource, /data-testid="jobs-editor-silent"/, "both off = the job still runs and records its work (Runs are still logged)");
  assert.doesNotMatch(panelSource, /Every N hours \/ daily at HH:MM/, "the interim free-text grammar field is gone from the drawer's editors — the Schedule section is the contract");
  const unwired = renderToString(React.createElement(JobsPanel, {
    jobs: jobsRowsFromRead(JOB_READ),
    onReload: () => {},
    onToggle: () => {},
    onEdit: () => {},
    onDelete: () => {},
  }));
  assert.doesNotMatch(unwired, /data-testid="jobs-new"/, "without the wire half no create affordance renders");
  // Creation is also the conversation's ruled seam: the
  // empty state names both paths — the drawer button and the seam.
  assert.match(panelSource, /No jobs yet — ask your agent to schedule one/, "the empty state names the conversation seam");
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
  // are separate fields by law; expanding a stored job opens the SAME
  // schedule editor populated from ITS stored spec.
  const editing = renderToString(React.createElement(JobsRow, {
    row: jobsRowsFromRead(JOB_READ)[0],
    expanded: true,
    busy: { action: "edit", jobId: "job_1", editing: "job_1" },
    onEdit: () => {},
  }));
  assert.match(editing, /data-testid="jobs-row-editor"/);
  assert.match(editing, /data-testid="jobs-row-edit-title"/, "the display title edits in its own field");
  assert.match(editing, /data-testid="jobs-row-edit-instructions"/, "the full agent instructions stay in the editor, separate from the title");
  assert.match(editing, /data-testid="jobs-editor-schedule"/, "the Schedule section rides the row editor");
  assert.match(editing, /data-testid="jobs-editor-at"/, "a stored one-time job renders its one-time field");
  assert.match(editing, /value="2026-12-20T13:30"/, "the stored once wall clock populates the field — the hub's existing YYYY-MM-DDTHH:mm format behind the form");
  assert.match(editing, /America\/New_York/, "the job's own zone rides beside the schedule fields");
  assert.match(editing, /data-testid="jobs-editor-delivery"/, "the two delivery switches ride the editor");
  assert.match(editing, /Runs are still logged/, "the honest silent-run law states itself under the switches");

  // A stored weekly job populates the recurring class controls.
  const weekRow = jobsRowsFromRead(JOB_READ)[1];
  const weekEditing = renderToString(React.createElement(JobsRow, {
    row: weekRow,
    expanded: true,
    busy: { action: "edit", jobId: weekRow.jobId, editing: weekRow.jobId },
    onEdit: () => {},
  }));
  assert.match(weekEditing, /data-testid="jobs-editor-class"/, "the recurrence class select rides the editor");
  assert.match(weekEditing, /data-testid="jobs-editor-weekday"/, "the day-of-the-week control is the weekly class's field");
  assert.match(weekEditing, /value="18:00"/, "the stored weekly time populates the time field");
  assert.match(weekEditing, /data-testid="jobs-editor-kind-recurring"/, "the segmented control rides Recurring for a stored weekly job");
  assert.doesNotMatch(weekEditing, /Every N hours \/ daily at HH:MM/, "no free-text schedule field exists anywhere in the editor family");
});

/* ---- the editors' sections -------------------------------------------------- */

test("pane ac: the Schedule section's refusals land AT the field (the engine's own paths), the section-level refusal rides the section, and the pre-save preview reads the engine's own resolution", async () => {
  const { ScheduleEditor } = await jobsSurface();
  // The weekly class missing its weekday — the hub's ruled copy lands at
  // the weekday control ("Choose a day of the week").
  const weekdayRefused = renderToString(React.createElement(ScheduleEditor, {
    draft: { kind: "recurring", class: "weekly", weekday: "", time: "18:00" },
    onDraft: () => {},
    error: { name: "weekday", message: "Choose a day of the week." },
  }));
  assert.match(weekdayRefused, /data-testid="jobs-editor-weekday"/, "the weekday control is the refusal's field");
  assert.ok(weekdayRefused.includes("Choose a day of the week."), "the engine's ruled copy renders AT the field where the member fixes it");
  // A past one-time moment refuses at the time field ("Pick a time in the
  // future" — the pre-save preview carries it before saving even fires).
  const atRefused = renderToString(React.createElement(ScheduleEditor, {
    draft: { kind: "once", at: "2026-12-10T13:00" },
    onDraft: () => {},
    error: { name: "at", message: "Pick a time in the future." },
  }));
  assert.ok(atRefused.includes("Pick a time in the future."), "the past-moment refusal lands at the one-time field");
  // A section-level refusal (the spec's class) rides the section alert.
  const sectionRefused = renderToString(React.createElement(ScheduleEditor, {
    draft: { kind: "recurring", class: "daily", time: "15:00" },
    onDraft: () => {},
    error: { name: null, message: "A scheduled job carries its schedule as the structured recurrence spec of record." },
  }));
  assert.match(sectionRefused, /data-testid="jobs-editor-schedule-error"/, "a section-level refusal rides the Schedule section, never a field");
  // The pre-save Next run preview: the engine's readback + the concrete
  // next occurrence in the draft's zone.
  const previewing = renderToString(React.createElement(ScheduleEditor, {
    draft: { kind: "recurring", class: "daily", time: "15:00", timezone: "America/Chicago" },
    onDraft: () => {},
    preview: { tz: "America/Chicago", spec: { class: "daily", time: "15:00" }, readback: "Daily at 3:00 PM", nextRunAt: "2026-12-17T21:00:00.000Z" },
  }));
  assert.match(previewing, /data-testid="jobs-editor-preview"/, "the Next run preview renders before saving");
  assert.ok(previewing.includes("Next run: Daily at 3:00 PM — "), "the preview reads the engine's readback verbatim and carries the concrete occurrence");
  // The time zone renders beside the schedule fields (the Select of
  // record; a device without the zone list falls to the honest copy).
  assert.match(previewing, /data-testid="jobs-editor-timezone"/, "the zone select rides beside the fields");
  assert.ok(previewing.includes("Time zone"), "the zone is labeled where the member can fix it");
});

test("PORCH-260 ac-1: the field refusals reserve their caption slot — an appearing or disappearing refusal never displaces the sibling the member is typing into, and a refusal naming a field the class does not render rides the section (never invisible)", async () => {
  const { ScheduleEditor } = await jobsSurface();
  // The clean weekly editor reserves the weekday caption's line: when the
  // refusal lands there (or leaves), the time control's position cannot shift.
  const clean = renderToString(React.createElement(ScheduleEditor, {
    draft: { kind: "recurring", class: "weekly", weekday: 5, time: "18:00" },
    onDraft: () => {},
  }));
  assert.match(clean, /data-testid="jobs-editor-field-error-slot"/, "the clean editor reserves the refusal's caption slot");
  assert.ok(!clean.includes("data-testid=\"jobs-editor-field-error\" "), "no refusal copy renders while the draft is clean");
  const weekdayRefused = renderToString(React.createElement(ScheduleEditor, {
    draft: { kind: "recurring", class: "weekly", weekday: "", time: "18:00" },
    onDraft: () => {},
    error: { name: "weekday", message: "Choose a day of the week." },
  }));
  assert.match(weekdayRefused, /data-testid="jobs-editor-field-error"/, "the refusal renders in the reserved slot at the weekday control");
  assert.ok(weekdayRefused.includes("Choose a day of the week."), "the hub's ruled copy renders at the field where the member fixes it");
  assert.doesNotMatch(weekdayRefused, /data-testid="jobs-editor-field-error-slot"/, "the refusal and its reserved seat never render side by side");
  // The monthly ordinal's refusal rides the same reserved-seat law.
  const ordinalRefused = renderToString(React.createElement(ScheduleEditor, {
    draft: { kind: "recurring", class: "monthly-ordinal", ordinal: "fourth", weekday: "", time: "23:00" },
    onDraft: () => {},
    error: { name: "ordinal", message: "Choose the ordinal — first, second, third, fourth, fifth, or last." },
  }));
  assert.ok(ordinalRefused.includes("first, second, third, fourth, fifth, or last"), "the ordinal refusal renders at the ordinal control in its reserved slot");
  // A refusal naming a field the rendered class does not show (the hub
  // refused schedule.at while the editor renders the daily class) falls
  // back to the Schedule section — never an invisible refusal.
  const invisibleRefused = renderToString(React.createElement(ScheduleEditor, {
    draft: { kind: "recurring", class: "daily", time: "15:00" },
    onDraft: () => {},
    error: { name: "at", message: "Pick a time in the future." },
  }));
  assert.match(invisibleRefused, /data-testid="jobs-editor-schedule-error"/, "a refusal naming an unrendered field rides the section, never disappears");
  assert.ok(invisibleRefused.includes("Pick a time in the future."), "the section copy carries the hub's refusal verbatim");
});

test("PORCH-260 ac-2: the live revalidation law — draftErrorAfterEdit folds every editor activity so no refusal outlives its fix, and a field-named schedule refusal survives only edits that cannot fix it", async () => {
  // Schedule edits clear every refusal state — the preview re-refuses
  // within a beat when the draft still genuinely fails.
  assert.equal(draftErrorAfterEdit({ name: "at", message: "Pick a time in the future." }, "schedule"), null, "a schedule edit clears the field refusal — the preview re-refuses within a beat if it still fails");
  assert.equal(draftErrorAfterEdit({ name: null, message: "Every job carries its short, friendly display title" }, "schedule"), null, "a schedule edit clears the section refusal");
  assert.equal(draftErrorAfterEdit({ name: null, message: "A notification switch that is on names who receives the notification" }, "delivery"), null, "a delivery edit clears the section refusal the delivery guidance raised");
  const keptThroughDelivery = draftErrorAfterEdit({ name: "weekday", message: "Choose a day of the week." }, "delivery");
  assert.deepEqual(keptThroughDelivery, { name: "weekday", message: "Choose a day of the week." }, "a delivery toggle never hides a field-named schedule refusal");
  // Copy/delivery edits can never fix a field-named schedule refusal: it
  // survives so the member still sees what the hub named.
  const kept = draftErrorAfterEdit({ name: "at", message: "Pick a time in the future." }, "copy");
  assert.deepEqual(kept, { name: "at", message: "Pick a time in the future." }, "a title keystroke never hides the schedule refusal the hub named");
  assert.deepEqual(draftErrorAfterEdit({ name: "weekday", message: "Choose a day of the week." }, "copy"), { name: "weekday", message: "Choose a day of the week." }, "copy edits can never fix the weekday refusal — it stays visible");
  assert.equal(draftErrorAfterEdit(null, "schedule"), null, "no refusal state folds to no refusal state");
});

test("pane ac: the two delivery switches are independent — notify names its recipients, channel names its explicit destination, both off state the silent-run law", async () => {
  const { DeliveryEditor } = await jobsSurface();
  const switched = renderToString(React.createElement(DeliveryEditor, {
    delivery: { notifyEnabled: true, notifyRecipients: ["did:porchlight:one", "did:porchlight:two"], notifyNames: ["Brian"], channelEnabled: true, channelDestination: "timeline", channelGroupId: "" },
    onDelivery: () => {},
    actions: { loadMemberNames: () => {} },
  }));
  assert.match(switched, /data-testid="jobs-editor-notify-switch"/, "Notifications rides as its own switch");
  assert.match(switched, /data-testid="jobs-editor-channel-switch"/, "Post to channel rides as its own independent switch");
  assert.ok(switched.includes("Notifying 2 members."), "the recipients summary reads the member count — never a DID");
  assert.ok(switched.includes("Brian"), "a named recipient renders its name — the identity law's client half");
  assert.match(switched, /data-testid="jobs-editor-channel-destination"/, "the channel switch names its explicit destination when on");
  assert.ok(switched.includes("Runs are still logged"), "both-off law states the job still runs and records its work");
  const silent = renderToString(React.createElement(DeliveryEditor, { delivery: deliveryDraftEmpty(), onDelivery: () => {}, actions: { loadMemberNames: () => {} } }));
  assert.doesNotMatch(silent, /data-testid="jobs-editor-notify-summary"/, "an off switch never opens its recipients family");
  assert.doesNotMatch(silent, /data-testid="jobs-editor-notify-pick"/, "no recipients picker rides an off switch");
  assert.doesNotMatch(silent, /data-testid="jobs-editor-channel-destination"/, "the destination select only rides a channel switch that is on");
});

test("PORCH-243: the delivery pickers ride the recipient-option mode — self rides the candidates, the eligibility note derives from the row, and the switch seeds the configuring member", async () => {
  // The jobs drawer's editor: the picker loads the delivery-option
  // candidates and the notify switch rides the shared seed helper.
  assert.match(panelSource, /loadMemberNames\(typeof q === "string" \? q : "", \{ delivery: true \}\)/,
    "the jobs drawer's picker requests the delivery-option mode");
  assert.match(panelSource, /\{ delivery: true \}\)\s*\.then/,
    "the editor's own pre-read resolves the configuring member through the same mode");
  assert.match(panelSource, /onDelivery\(notifySwitchDraft\(delivery, selfRow\)\)/,
    "the notify switch rides the configuring-member seed");
  // The shared picker derives the honest hint from the row itself.
  assert.match(pickerSourceShared, /row\.note \?\? deliveryRouteNote\(row\)/,
    "the eligibility note renders from the candidate's own state");
  const built = await jobsSurface();
  // The row-level hint is a pure derivation from the candidate's own
  // state (the picker rides it at render; SSR can't run the load
  // effect, so the derivation is pinned directly).
  assert.equal(built.deliveryRouteNote({ self: true, agentEnabled: true }), "You · Delivers through their agent");
  assert.equal(built.deliveryRouteNote({ self: true, agentEnabled: false }), "You · Receives a plain notification");
  assert.equal(built.deliveryRouteNote({ agentEnabled: false }), "Receives a plain notification");
  assert.equal(built.deliveryRouteNote({ agentEnabled: null }), undefined, "an unread state claims nothing");
  assert.equal(built.deliveryRouteNote(null), undefined);
});

/* ---- the surface swap ------------------------------------------------------- */

test("pane ac: the jobs tab swaps the panel content while the header row never moves; the conversation stream stays the home base", async () => {
  const { AgentChatSurface } = await jobsSurface();
  const state = {
    sessionId: "s2", pending: {}, pendingOrder: [], thinking: {}, entries: [
      { entry: { id: "e1", role: "user", text: "porch question", at: "2026-12-12T09:00:00.000Z", topic: "porch" } },
    ],
  };
  const jobsProps = {
    rows: jobsRowsFromRead(JOB_READ),
    loading: false, error: "", busy: null,
    onReload: () => {},
    onToggleJob: () => {}, onEdit: () => {}, onDelete: () => {},
  };
  const html = renderToString(React.createElement(AgentChatSurface, {
    agent: { agentId: "a_1", name: "Rosie" },
    conversation: state,
    conversations: [],
    streamState: { connected: true, established: true, attempts: 0 },
    sendBusy: false,
    workspace: {},
    jobs: jobsProps,
    panel: "jobs",
    onPanelSelect: () => {},
    onSend: () => {},
  }));
  // The left panel of record (PORCH-212): the icon tabs at the panel's
  // top, the ACTIVE tab's content below — the jobs tab swaps the panel's
  // content, one at a time, and the header row never moves.
  assert.match(html, /data-testid="jobs-panel"/, "the jobs panel occupies the ruled left panel");
  assert.match(html, /Bins out Sunday night/, "the jobs list renders what/when/next run in the panel");
  assert.match(html, /data-testid="chat-conversation-header"/, "the chat header row stays visible through the swap");
  assert.doesNotMatch(html, /data-testid="chat-jobs"/, "no jobs icon renders in the header row (the Dec 15 amendment)");
  assert.doesNotMatch(html, /data-testid="chat-hamburger"/, "no hamburger renders in the header row (the Dec 15 amendment)");
  assert.doesNotMatch(html, /data-testid="chat-workspace"/, "no workspace icon renders in the header row (the Dec 15 amendment)");
  assert.match(html, /data-testid="panel-tab-jobs"/, "the jobs tab rides the panel (the ruled icon tabs)");
  assert.match(html, /data-testid="panel-tab-conversations"/, "the conversations tab rides the panel (home base)");
  assert.match(html, /data-testid="panel-tab-workspace"/, "the workspace tab rides the panel");
  assert.match(html, /data-testid="panel-tab-projects"/, "the projects tab rides the panel (the ruled projects concept)");
  assert.match(html, /aria-pressed="true"/, "the active tab carries its pressed state");
  assert.match(html, /Message Rosie/, "the conversation stream + composer is the home base the swap never moves");

  // The home base: with the conversations tab active the conversations
  // sidebar holds the panel content.
  const home = renderToString(React.createElement(AgentChatSurface, {
    agent: { agentId: "a_1", name: "Rosie" },
    conversation: state,
    conversations: [],
    streamState: { connected: true, established: true, attempts: 0 },
    sendBusy: false,
    workspace: {},
    jobs: { ...jobsProps },
    panel: "conversations",
    onPanelSelect: () => {},
    onSend: () => {},
  }));
  assert.doesNotMatch(home, /data-testid="jobs-panel"/);
  assert.match(home, /data-testid="conversation-sidebar-expanded"/, "the home base holds the conversations panel");

  // The one-at-a-time law is the tab model's own shape (PORCH-212): one
  // tab active, the URL per tab, the deep links keeping it consistent.
  assert.match(agentSource, /const \[panel, setPanel\] = useState\(/, "the panel rides ONE tab state (the one-at-a-time law by construction)");
  assert.match(agentSource, /if \(typeof navigate === "function"\) \{\s*\n\s*navigate\(trackedAgentHref\(tab === "conversations" \? "\/agent" : `\/agent\/\$\{tab\}`, selectedIdRef\.current, topicFocus\?\.id \?\? null\)\);\s*\n\s*\}/, "one URL per tab (URL + the carried position, PORCH-235: the URL is the tab's state of record)");
  assert.match(agentSource, /setPanel\(panelTabOfProps\(workspaceActive, jobsActive, projectsActive\)\)/, "the deep links keep the family one-at-a-time on arrival through the ONE derivation (the entry default: projects, the Dec 16 reshape; the member's own echo yields, PORCH-234)");
});

/* ---- the header glyph of record --------------------------------------------- */

test("chrome ac: the amended header composition of record — exit affordance, (mobile) panel opener, agent's name, topics; no jobs or workspace icon rides the header row", () => {
  const icons = surfaceSource.match(/import \w+ from "@mui\/icons-material\/[^"]+"/g) ?? [];
  assert.ok(icons.some((line) => line.includes("CalendarMonthOutlined")), "the jobs glyph is the calendar (the build-time design call of record from the ruled candidates)");
  const headerIndex = surfaceSource.indexOf('data-testid="chat-conversation-header"');
  const exit = surfaceSource.indexOf('data-testid="chat-exit"');
  const hamburger = surfaceSource.indexOf('data-testid="panel-hamburger"');
  const name = surfaceSource.indexOf('{agent?.name ?? "Agent"}');
  const topics = surfaceSource.indexOf("<TopicSelector");
  assert.ok(headerIndex > -1 && exit > -1 && exit > headerIndex && hamburger > exit && name > hamburger && topics > name,
    "left to right: the exit affordance, the (mobile) panel opener, the agent's name, the topics list — both forms");
  // The exit affordance's form of record: the porchlight brand icon on
  // BOTH forms — the mobile back arrow was replaced with the app logo
  // (Dec 16; a home icon is the acceptable alternate) — a form change,
  // never a function change: it exits to the app restoring the main nav.
  assert.match(surfaceSource, /<LampMark size=\{30\} sx=\{\{ display: "block" \}\} \/>/,
    "the exit affordance is the porchlight icon on both forms (PORCH-254: the size of record is the app's standard 30px, never scaled down)");
  assert.doesNotMatch(surfaceSource, /ArrowBack/,
    "the mobile back arrow is retired — the app logo is the exit affordance");
  // The hamburger rides IN the header row, right next to the logo — mobile-
  // rendered ({mobile && () and never floating (the fixed-position opener
  // overlay is retired; the awkward pre-arrow left gap with it). The block
  // runs from the header box to the topics control (the real anchors —
  // TopicSelector is self-closing).
  const headerBlock = surfaceSource.slice(headerIndex, topics);
  assert.ok(hamburger > exit && hamburger < topics && headerBlock.includes("{mobile && (") && headerBlock.includes('data-testid="panel-hamburger"'),
    "the mobile hamburger rides in the header row, right next to the exit logo ({mobile && gated)");
  assert.doesNotMatch(surfaceSource, /position: "fixed", top: 60/,
    "no floating panel hamburger remains — the opener lives in the header row");
  assert.ok(!surfaceSource.includes('pl: { xs: "44px"'), "no awkward leading gap before the header's first control (the floating-opener offset is retired)");
  // The header row carries NO jobs icon or workspace icon — the Dec 15
  // amendment moved them into the ruled panel tabs.
  assert.ok(!headerBlock.includes('data-testid="chat-jobs"'), "no jobs icon in the header row");
  assert.ok(!headerBlock.includes('data-testid="chat-workspace"'), "no workspace icon in the header row");
  assert.ok(!headerBlock.includes("memberLabel"), "no member or owner label beside the agent's name (the Dec 15 identity law)");
});

/* ---- the actions seam --------------------------------------------------------- */

test("actions ac: the jobs tab's wire seam — the list read and the three management writes ride the engine's routes; the editor's structured spec rides the wire as-is; the preview resolves through the engine's own vertical; the two delivery switches ride the write body", () => {
  assert.match(actionsSource, /loadJobs: \(\) => request\(connection\(\), "jobs"\)/, "the list read is the engine's own vertical");
  assert.match(actionsSource, /`jobs\/\$\{enc\(jobId\)\}`/, "the three management writes ride /jobs/:jobId");
  assert.match(actionsSource, /editJob: \(jobId, \{ title, instructions, schedule, timezone, delivery \} = \{\}\) => \{/, "the edit carries the engine's editor body — the display title rides its own field");
  assert.match(actionsSource, /\.\.\.\(typeof title === "string" \? \{ title \} : \{\}\)/, "the title never conflates with the instructions body");
  assert.match(actionsSource, /createJob: \(\{ title, instructions, schedule, timezone, delivery \} = \{\}\) => \{/, "the create affordance rides the engine's own POST /jobs write");
  assert.match(actionsSource, /request\(connection\(\), "jobs", \{\s*method: "POST"/, "the create write is the engine's own POST /jobs route");
  assert.match(actionsSource, /schedule: schedule \?\? null/, "the editor's spec of record rides the wire as-is — no free-text schedule exists on the jobs surface");
  assert.equal(actionsSource.includes("scheduleSpecOfCopy"), false, "no copy⇄spec grammar rides the jobs wire — the schedule of record is the structured spec, the class controls resolve it");
  assert.match(actionsSource, /request\(connection\(\), "jobs\/schedule-preview"/, "the pre-save preview is the engine's own preview vertical (one source, never a client-side reimplementation)");
  assert.match(actionsSource, /action: "agent-check"/, "the member-created job asks its assigned agent to run the instructions, the engine's own action type");
  assert.ok((actionsSource.match(/\.\.\.\(delivery \? \{ delivery \} : \{\}\)/g) ?? []).length === 2, "the two delivery switches ride both the create and the edit body (the config object only — execution is PORCH-204's carrier)");
  assert.match(agentSource, /timezone: timezone \|\| browserTimezone\(\)/, "the create falls to the browser timezone — the new job's zone of record — when the draft carries none");
  assert.match(agentSource, /timezone: draft\.timezone, delivery: draft\.delivery/, "the edit rides the editor's zone and the delivery config object only");
  assert.match(agentSource, /previewJobSchedule\(draft\)/, "the pre-save preview flows through the jobs wiring");
  assert.match(agentSource, /onPreviewSchedule: \(draft\) => \(typeof actions\?\.previewJobSchedule === "function"/, "the engines' preview rides the jobs object's own seam");
  assert.match(actionsSource, /active: false/, "pause rides the active flag");
  assert.match(actionsSource, /active: true, \.\.\.\(timezone \? \{ timezone \} : \{\}\)/, "resume re-sends the browser timezone (the member's browser is the zone of record)");
  // The surface carries the picker's identity read and the preview through
  // the ONE ruled panel content (the tabs swap it; no second slot exists).
  assert.equal((surfaceSource.match(/actions=\{jobs\?\.actions \?\? null\}/g) ?? []).length, 1, "the recipients picker rides the hub's identity read through the ruled panel content");
  assert.equal((surfaceSource.match(/onPreviewSchedule=\{jobs\?\.onPreviewSchedule \?\? null\}/g) ?? []).length, 1, "the pre-save preview rides the ruled panel content");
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

test("wire ac: the deep link of record — /agent/jobs seeds the jobs panel and every refresh keeps it; the tab swaps ride the history", () => {
  assert.match(mainSource, /jobsActive=\{route\.startsWith\("\/agent\/jobs"\)\}/,
    "the deep link seeds the jobs panel (the URL is the panel's state of record)");
  assert.match(mainSource, /projectsActive=\{route\.startsWith\("\/agent\/projects"\)\}/,
    "the projects deep link seeds the projects tab (the same route family, PORCH-212)");
  assert.match(agentSource, /setPanel\(panelTabOfProps\(workspaceActive, jobsActive, projectsActive\)\)/, "the deep links seed the ONE tab state on arrival through the ONE derivation (the reshaped default panel: projects)");
  assert.match(agentSource, /navigate\(trackedAgentHref\(tab === "conversations" \? "\/agent" : `\/agent\/\$\{tab\}`, selectedIdRef\.current, topicFocus\?\.id \?\? null\)\)/,
    "the tab swaps ride the surface's own history (PORCH-235: the carried position composes)");
  // The browser timezone rides every send (the creation seam).
  assert.match(agentSource, /timezone: browserTimezone\(\)/,
    "the send carries the member's browser timezone — the hub interprets the job's schedule in this zone");
});

/* ---- the run history (PORCH-244: silent runs are member-visible) ---------- */

test("PORCH-244 pure ac: the run rows are the engine's projection fields only — outcome, work, log, fired-when, delivery rows; junk drops never guesses", () => {
  assert.equal(jobRunRow(null), null);
  assert.equal(jobRunRow({ runId: "" }), null, "a run without its id renders nowhere");
  const run = jobRunRow({
    runId: "run_1", jobId: "job_1", firedAt: "2026-12-15T18:00:00.000Z", outcome: "success",
    log: "Checked; off.", toolsUsed: ["web_search", "web_fetch", 7], deliveryResults: [{ kind: "none", status: "silent" }, null],
    settledAt: "2026-12-15T18:00:05.000Z", extra: "junk",
  });
  assert.equal(run.toolsUsed.join(","), "web_search,web_fetch", "the work rides as the tool names of record only");
  assert.equal(run.deliveryResults.length, 1, "the resolver's decision rows ride as recorded");
  assert.equal("extra" in run, false, "the engine's projection fields only — nothing invented client-side");
  assert.equal(jobRunsRowsFromRead(null).length, 0);
  assert.equal(jobRunsRowsFromRead({ runs: [run, null, { firedAt: "no-run-id" }] }).length, 1);
});

test("PORCH-244 pure ac: the plain words of record — the engine's outcome vocabulary, the work line, the delivery line", () => {
  assert.equal(jobRunOutcomeCopy("success"), "Success");
  assert.equal(jobRunOutcomeCopy("failure"), "Failed");
  assert.equal(jobRunOutcomeCopy("skipped-forward"), "Skipped forward");
  assert.equal(jobRunOutcomeCopy("non-outcome"), "No outcome", "the non-outcome reads honestly — never dressed up as success or failure");
  assert.equal(jobRunOutcomeCopy(null), null, "an unsettled run reads as not settled yet at render");
  assert.equal(jobRunWorkCopy({ toolsUsed: ["web_search", "web_fetch"] }), "Work done: web_search, web_fetch.", "a run that did its work is represented, never omitted");
  assert.equal(jobRunWorkCopy({ toolsUsed: [] }), null, "no tool work reads as nothing — the run's log carries what it did instead");
  assert.equal(jobRunWorkCopy(null), null);
  assert.equal(jobRunDeliveryCopy([{ kind: "none", status: "silent" }]), "Silent run — no delivery configured, the run's outcome is recorded above.", "the silent decision reads as the run's configuration, never as loss");
  assert.equal(jobRunDeliveryCopy([{ kind: "notify", status: "delivered", recipientId: "d1" }]), "Delivered: notified 1 member.");
  assert.equal(jobRunDeliveryCopy([{ kind: "notify", status: "delivered" }, { kind: "channel", status: "delivered", destination: "timeline" }]), "Delivered: notified 1 member and posted to the channel it names.");
  assert.equal(jobRunDeliveryCopy([{ kind: "channel", status: "delivered" }, { kind: "channel", status: "delivered" }]), "Delivered: posted to the 2 channels it names.");
  assert.equal(jobRunDeliveryCopy([]), null);
  assert.equal(jobRunDeliveryCopy(null), null);
  assert.equal(jobRunDeliveryCopy([{ kind: "notify", status: "failed" }]), null, "a refused delivery says nothing here — the refusal renders verbatim beside the run (the honesty law)");
});

test("PORCH-244 drawer ac: the expanded details render the run history — the outcome, when it fired, the run's own words, the work, and the honest silent-run line", async () => {
  const { JobsRow } = await jobsSurface();
  const runRows = jobRunsRowsFromRead({
    runs: [
      { runId: "run_2", jobId: "job_1", firedAt: "2026-12-15T18:00:00.000Z", outcome: "success", log: "Checked the porch lights; still on.", toolsUsed: ["web_search", "web_fetch"], deliveryResults: [{ kind: "none", status: "silent" }], settledAt: "2026-12-15T18:00:05.000Z" },
      { runId: "run_1", jobId: "job_1", firedAt: null, outcome: null },
    ],
  });
  const html = renderToString(React.createElement(JobsRow, {
    row: jobsRowsFromRead(JOB_READ)[0],
    expanded: true,
    runs: { rows: runRows, loading: false, error: "" },
  }));
  assert.match(html, /data-testid="jobs-row-runs"/, "the run history rides the expanded details");
  assert.match(html, /Run history/);
  assert.match(html, /Success/, "the engine's verdict renders in plain words");
  assert.match(html, /Checked the porch lights; still on\./, "the run's own words render — the result of record, no engine access needed");
  assert.match(html, /Work done: web_search, web_fetch\./, "the work performed renders");
  assert.match(html, /Silent run — no delivery configured/, "the silent run's delivery decision reads as configuration, never as loss");
  assert.match(html, /Not settled yet/, "a fired-but-unsettled run reads honestly");
  const beforeAnyRun = renderToString(React.createElement(JobsRow, {
    row: jobsRowsFromRead(JOB_READ)[0], expanded: true, runs: { rows: [], loading: false, error: "" },
  }));
  assert.match(beforeAnyRun, /It has not run yet\./, "a job that has not run says so");
  const reading = renderToString(React.createElement(JobsRow, {
    row: jobsRowsFromRead(JOB_READ)[0], expanded: true, runs: { rows: [], loading: true, error: "" },
  }));
  assert.match(reading, /data-testid="jobs-run-loading"/);
});

test("PORCH-244 wire ac: the runs read rides the engine's own vertical and the refill rides the ONE app-scope stream — expand reads once, run envelopes refill the expanded job, never a poll", () => {
  assert.match(actionsSource, /loadJobRuns: \(jobId\) => request\(connection\(\), `jobs\/\$\{enc\(jobId\)\}\/runs\?limit=20`\)/, "the run history read is the engine's own GET vertical (the same read the Automations surface serves — no parallel store)");
  assert.match(panelSource, /data-testid="jobs-row-runs"/, "the run history block is the drawer's expanded-details section");
  assert.match(panelSource, /void reloadRuns\(jobId\);/, "the expansion reads the run history once");
  assert.match(panelSource, /jobs\.run\.fired[\s\S]*?jobs\.run\.settled[\s\S]*?jobs\.run\.delivered[\s\S]*?void reloadRuns\(envelope\.jobId\)/, "a run envelope naming the expanded job refills its history live — the event-driven refill, never a poll");
  assert.match(panelSource, /Number\(state\?\.attempts \?\? 0\) > 0[\s\S]*?void reloadRuns\(expandedIdRef\.current\)/, "a re-established stream re-reads the expanded job's history once — nothing missed while the socket sat down");
});

/* ---- PORCH-259: the delivery save's own affordances ------------------------- */

/** The Save button's opening tag from rendered HTML — attribute order is
 * not a contract; the whole open tag is the disabled-state of record. */
function saveButtonTag(html, testid) {
  const match = html.match(new RegExp(`<button[^>]*data-testid="${testid}"[^>]*>`));
  assert.ok(match, `the ${testid} button renders`);
  return match[0];
}

test("PORCH-259 ac-1/ac-2: the delivery editors' Save is never grayed without a stated reason — the open editor leaves Save live, an in-flight save reads Saving…, a refusal re-arms Save with its reason rendered, and Cancel closes cleanly", async () => {
  const { JobsRow } = await jobsSurface();
  const row = jobsRowsFromRead(JOB_READ)[0];

  // The editor-open fact rides alone: enabling notifications and picking
  // recipients happens while Save is PRESSABLE — the reported defect had
  // action:"edit" riding the open state, which the Save button read as
  // busy, so Save sat grayed the whole time and no press reached the hub.
  const open = renderToString(React.createElement(JobsRow, {
    row, expanded: true,
    busy: { action: null, jobId: row.jobId, editing: row.jobId },
    onEdit: () => {}, onCloseEdit: () => {},
  }));
  assert.ok(!saveButtonTag(open, "jobs-row-save").includes("disabled"), "the open editor's Save is pressable from the first render");
  assert.match(open, />Save changes</, "the open editor's Save states itself plainly");

  // An in-flight save IS busy — and it says so.
  const flying = renderToString(React.createElement(JobsRow, {
    row, expanded: true,
    busy: { action: "edit", jobId: row.jobId, editing: row.jobId },
    onEdit: () => {},
  }));
  assert.ok(saveButtonTag(flying, "jobs-row-save").includes("disabled"), "the in-flight save disables its button");
  assert.match(flying, />Saving…</, "the in-flight save states its reason — never a silent gray button");

  // A refused save: the hub's refusal renders verbatim in the open editor
  // and Save re-arms for the corrected retry — never a locked dead-end.
  const refused = renderToString(React.createElement(JobsRow, {
    row, expanded: true,
    busy: { action: null, jobId: row.jobId, editing: row.jobId, refused: "A notification switch that is on names who receives the notification — no implicit recipients, ever." },
    onEdit: () => {},
  }));
  assert.match(refused, /data-testid="jobs-row-editor-refused"/, "the refusal rides the open editor");
  assert.ok(refused.includes("no implicit recipients, ever."), "the hub's refusal copy renders verbatim");
  assert.ok(!saveButtonTag(refused, "jobs-row-save").includes("disabled"), "the refused save re-arms Save — a refusal is never a lockout");

  // The wiring of record: open rides action null, the refusal folds the
  // action but keeps the editing fact, Cancel closes cleanly.
  assert.match(agentSource, /setJobsBusy\(\{ action: null, jobId, editing: jobId \}\)/, "opening the editor is not an in-flight action");
  assert.match(agentSource, /setJobsBusy\(\{ action: null, jobId, editing: jobId, refused: messageOf\(failure\) \}\)/, "the refusal folds the action and keeps the editor honest");
  assert.match(agentSource, /closeJobEdit = \(\) => setJobsBusy\(null\)/, "the close-edit affordance clears the busy fact");
  assert.match(agentSource, /onCloseEdit: \(\) => closeJobEdit\(\)/, "the jobs wiring carries the close seam");
  assert.equal((surfaceSource.match(/onCloseEdit=\{jobs\?\.onCloseEdit \?\? null\}/g) ?? []).length, 1, "the ruled panel content passes the close seam once");
  assert.match(panelSource, /onCloseEdit\?\.\(\)/, "the row editor's Cancel closes cleanly");

  // The create editor's Save states its own in-flight fact and never
  // double-submits: its write is real during flight, the finally re-arms.
  assert.match(panelSource, /disabled=\{saving \|\| busy != null\}/, "the create Save guards its own flight and the jobs busy state");
  assert.match(panelSource, /\{saving \? "Saving…" : "Save job"\}/, "the create's in-flight Save reads Saving…");
  assert.match(panelSource, /\} finally \{\s*\n\s*setSaving\(false\);\s*\n\s*\}/, "the create save re-arms in the finally");
});
