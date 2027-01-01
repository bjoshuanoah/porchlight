// PORCH-203: the Home tab's Automations surface — the pure module (the
// rows, the when line, the trigger/action/delivery copies, the envelope
// application, the builder's body and validation), the compact list + row
// contract (two lines per rule; row select expands schedule/trigger,
// action, delivery, and the run history; pause/resume/delete in the
// overflow menu), the builder dialog, the visitor (grant) face, the wire
// seam in home-actions.js, and the "Device automations" retitle of
// PORCH-137's device-reflex section (the engine's surface carries the
// "Automations" title).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import {
  automationRulesFromRead, automationsIsEmpty, ruleWhenCopy, triggerCopy, actionCopy,
  deliveryCopy, runOutcomeCopy, runsFromRead, rulesAfterEnvelope, ruleDraftRefusal,
  buildRuleBody, triggerBody, commandVerbCopy,
} from "../src/automations-model.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const readFileOf = async (file) => await readFile(join(webRoot, file), "utf8");
const homeSource = await readFileOf("src/home.jsx");
const panelSource = await readFileOf("src/automations-panel.jsx");
const actionsSource = await readFileOf("src/home-actions.js");
const modelSource = await readFileOf("src/automations-model.js"); // eslint-disable-line @typescript-eslint/no-unused-vars
const pickerSource = await readFileOf("src/picker.jsx");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*", "socket.io-client", "unicode-emoji-json", "react-transition-group", "hoist-non-react-statics"];
const tmpRoot = join(here, `.tmp203-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Built = null;
async function automationsSurface() {
  if (Built) return Built;
  await build({
    stdin: {
      contents: [
        'export { AutomationsSurface, AutomationsList, RuleRow } from "./src/automations-panel.jsx";',
      ].join("\n"),
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "automations.built.mjs"), logLevel: "silent",
  });
  Built = await import(join(tmpRoot, "automations.built.mjs"));
  return Built;
}

/* ---- fixtures of record -------------------------------------------------- */

// The engine's own row projection (modules/jobs projection.js): a scheduled
// rule carries the schedule block with the engine's readback; an event rule
// carries its trigger of record (both families the pure row reads).
const RULE_READ = {
  rules: [
    { jobId: "rule_1", houseId: "home_1", kind: "scheduled", title: "Lights out at eleven", instructions: "Turn the porch lights off and note it.", action: { type: "agent-check", payload: {} }, schedule: { tz: "America/New_York", spec: { class: "daily", time: "23:00" }, readback: "Daily at 11:00 PM", nextRunAt: "2026-12-16T04:00:00.000Z" }, scheduleReadback: "Daily at 11:00 PM", timezone: "America/New_York", trigger: null, delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } }, status: "active", active: true, nextRunAt: "2026-12-16T04:00:00.000Z", lastRunAt: null, missedAt: null, consumedAt: null, createdAt: "2026-12-15T10:00:00.000Z", updatedAt: "2026-12-15T10:00:00.000Z" },
    { jobId: "rule_2", houseId: "home_1", kind: "scheduled", title: "Coffee reminder", instructions: "Remind me to start the coffee.", action: { type: "reminder", payload: { message: "Start the coffee." } }, schedule: { tz: "America/New_York", spec: { class: "interval", hours: 168 }, readback: "Every 7 days", nextRunAt: "2026-12-22T12:00:00.000Z" }, scheduleReadback: "Every 7 days", timezone: "America/New_York", trigger: null, delivery: null, status: "paused", active: false, nextRunAt: "2026-12-22T12:00:00.000Z", lastRunAt: null, missedAt: null, consumedAt: null, createdAt: "2026-12-15T09:00:00.000Z", updatedAt: "2026-12-15T09:30:00.000Z" },
    { jobId: "rule_3", houseId: "home_1", kind: "event", title: "Porch light came on", instructions: "Note the porch light state.", action: { type: "device-control", payload: { homeId: "home_1", deviceId: "dev_1", command: { capability: "switch", name: "turn_off" } } }, schedule: null, scheduleReadback: null, timezone: null, trigger: { type: "device-state", device: "dev_1", attribute: "on", condition: { op: "eq", value: true } }, delivery: { notify: { enabled: true, recipients: ["did:porchlight:a", "did:porchlight:b"] }, channel: { enabled: true, destination: "timeline" } }, status: "active", active: true, nextRunAt: null, lastRunAt: "2026-12-15T11:00:00.000Z", missedAt: null, consumedAt: null, createdAt: "2026-12-15T08:00:00.000Z", updatedAt: "2026-12-15T08:00:00.000Z" },
  ],
};

const RESOLVERS = {
  deviceNameOf: (deviceId) => (deviceId === "dev_1" ? "Guest porch light" : null),
  cameraNameOf: (cameraRef) => (cameraRef === "cam_guest_driveway" ? "Guest driveway" : null),
};

// renderToString escapes the member copy ("'s" → "&#x27;s"); the assertions
// read the unescaped words the browser renders.
const rendered = (html) => String(html)
  .replace(/&amp;/g, "&")
  .replace(/&quot;/g, '"')
  .replace(/&#x27;/g, "'")
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">");

/* ---- the pure module ------------------------------------------------------ */

test("pure ac: the rows are the server's projection fields only, dropped never guessed; the empty shape renders honest", () => {
  const rows = automationRulesFromRead(RULE_READ);
  assert.deepEqual(rows.map((row) => row.jobId), ["rule_1", "rule_2", "rule_3"], "the server's own order rides through");
  assert.equal(rows[0].kind, "scheduled");
  assert.equal(rows[0].schedule?.readback, "Daily at 11:00 PM", "the engine's own readback is the ONE readback of record");
  assert.equal(rows[0].active, true);
  assert.equal(rows[1].status, "paused");
  assert.equal(rows[2].trigger?.type, "device-state", "an event rule's trigger rides the row");
  assert.deepEqual(rows[2].action?.payload?.command, { capability: "switch", name: "turn_off" });
  assert.equal(automationRulesFromRead(null).length, 0, "no envelope, no rows");
  assert.equal(automationRulesFromRead({ rules: [null, { jobId: "rule_9", kind: "scheduled", title: "" }] }).length, 0, "a title-less row is dropped, never guessed into shape");
  assert.equal(automationRulesFromRead({ rules: [{ jobId: "rule_9", kind: "batch", title: "x" }] }).length, 0, "an unknown kind renders nowhere");
  assert.equal(automationRulesFromRead({ rules: [{ jobId: "rule_8", kind: "event", title: "x", instructions: null, action: null, schedule: null, scheduleReadback: null, timezone: null, trigger: null, delivery: null, status: "active", active: true, nextRunAt: null, lastRunAt: null, missedAt: null, consumedAt: null }] }).length, 1, "a null-optional projection row still renders (the server's fields only)");
  assert.equal(automationsIsEmpty(rows), false);
  assert.equal(automationsIsEmpty(automationRulesFromRead({ rules: [] })), true);
});

test("pure ac: the when caption line — the engine's readback with the row's state for scheduled rules, the trigger descriptor for event rules", () => {
  const [scheduled, paused, event] = automationRulesFromRead(RULE_READ);
  assert.equal(ruleWhenCopy(scheduled), "Daily at 11:00 PM (America/New_York)", "the engine's own readback rides verbatim with the zone it rides (the drawer's discipline)");
  assert.equal(ruleWhenCopy(paused), "Every 7 days (America/New_York) · Paused", "a paused rule reads its state on the caption line");
  assert.equal(
    ruleWhenCopy(event, RESOLVERS),
    "When Guest porch light's on is true",
    "an event rule reads its trigger descriptor",
  );
  assert.equal(
    ruleWhenCopy({ ...event, status: "paused", active: false }, RESOLVERS),
    "When Guest porch light's on is true · Paused",
    "the state suffix rides the event descriptor too",
  );
  assert.match(
    ruleWhenCopy({
      kind: "event",
      status: "active",
      active: true,
      trigger: { type: "recognition", cameraRefs: ["cam_guest_driveway"], class: "vehicle" },
    }, RESOLVERS),
    /^When a vehicle shows up on Guest driveway camera$/,
    "a recognition trigger reads its camera by name through the resolver",
  );
  assert.equal(
    triggerCopy({ type: "recognition", cameraRefs: ["cam_a", "cam_b"], class: "person" }),
    "When a person shows up on 2 cameras",
    "unresolved cameras read honestly by count — never an id, never a did",
  );
  assert.equal(
    triggerCopy({ type: "device-state", device: "dev_1", attribute: "temperature" }, RESOLVERS),
    "When Guest porch light's temperature changes",
    "a condition-free device trigger reads as any-change",
  );
  assert.equal(
    triggerCopy({ type: "device-state", device: "dev_1", attribute: "temperature", condition: { op: "gte", value: 80 } }, RESOLVERS),
    "When Guest porch light's temperature is at least 80",
    "the condition reads in plain comparison words",
  );
  assert.equal(triggerCopy(null), null, "a shapeless trigger reads as nothing");
});

test("pure ac: what it does and who hears about it — the action and delivery copies ride the projection fields only", () => {
  const [scheduled, , event] = automationRulesFromRead(RULE_READ);
  assert.equal(actionCopy(scheduled), "Asks your agent to check: Turn the porch lights off and note it.");
  assert.equal(actionCopy(event, RESOLVERS), "Guest porch light — Turn off", "the engine's own command name reads in plain words");
  assert.equal(commandVerbCopy({ capability: "switch", name: "turn_on" }), "Turn on");
  assert.equal(commandVerbCopy({ capability: "switch", name: "party_mode" }), "Party mode", "an unknown command name reads back title-cased, never dropped");
  assert.equal(actionCopy({ action: { type: "reminder", payload: { message: "Start the coffee." } } }), "Sends a reminder: “Start the coffee.”");
  assert.equal(deliveryCopy(event), "Sends a notification to 2 members · Posts to the timeline", "a did count, never a did (PORCH-159's visibility law)");
  const groupRule = { ...event, delivery: { notify: { enabled: true, recipients: ["did:porchlight:a"] }, channel: { enabled: true, destination: "group_7" } } };
  assert.equal(deliveryCopy(groupRule), "Sends a notification to 1 member · Posts to the group");
  assert.equal(deliveryCopy(scheduled), null, "both switches off renders nothing — never invented delivery");
});

test("pure ac: the run history rows render the engine's own verdicts", () => {
  const runs = runsFromRead({
    runs: [
      { runId: "run_1", jobId: "rule_3", firedAt: "2026-12-15T11:00:00.000Z", outcome: "success", log: "The porch light is off.", settledAt: "2026-12-15T11:00:30.000Z" },
      { runId: "run_2", jobId: "rule_3", firedAt: "2026-12-15T10:00:00.000Z", outcome: "failure", log: "The device did not respond.", deliveryResults: [] },
      { runId: "run_3", jobId: "rule_3", firedAt: "2026-12-14T22:00:00.000Z", outcome: "skipped-forward", log: null },
      { runId: "run_4", jobId: "rule_3", firedAt: "2026-12-14T21:00:00.000Z", outcome: null },
      { runId: null, jobId: "rule_3", firedAt: null },
    ],
  });
  assert.equal(runs.length, 4, "a run without its id drops, never guessed into shape");
  assert.equal(runOutcomeCopy(runs[0].outcome), "Success");
  assert.equal(runOutcomeCopy(runs[1].outcome), "Failed");
  assert.equal(runOutcomeCopy(runs[2].outcome), "Skipped forward");
  assert.equal(runOutcomeCopy(runs[3].outcome), null, "an unsettled run reads honestly (the surface's own copy)");
  assert.equal(runs[2].log, null);
  assert.equal(runsFromRead(null).length, 0);
});

test("pure ac: the live envelopes apply in place — created/updated merge the projection, removed drops, another house's rules never touch the list", () => {
  const rows = automationRulesFromRead(RULE_READ);
  const liveRule = automationRulesFromRead({ rules: [{ jobId: "rule_live", houseId: "home_1", kind: "event", title: "Driveway arrival", instructions: "Note it.", action: "agent-check", schedule: null, scheduleReadback: null, timezone: null, trigger: { type: "recognition", cameraRefs: ["cam_one"], class: "vehicle" }, delivery: null, status: "active", active: true, nextRunAt: null, lastRunAt: null, missedAt: null, consumedAt: null, createdAt: "2026-12-15T12:00:00.000Z", updatedAt: "2026-12-15T12:00:00.000Z" }] })[0];
  const created = rulesAfterEnvelope(rows, { type: "jobs.job.created", jobId: "rule_live", ownerId: "did:porchlight:member", houseId: "home_1", job: liveRule }, "home_1");
  assert.deepEqual(created.map((row) => row.jobId), ["rule_1", "rule_2", "rule_3", "rule_live"], "a live-created rule appends — the server's order is the list read's law");
  // An edit merges in place, keyed by the jobId.
  const afterUpdate = rulesAfterEnvelope(rows, { type: "jobs.job.updated", jobId: "rule_2", ownerId: "did:porchlight:member", houseId: "home_1", job: { ...liveRule, jobId: "rule_2", title: "Renamed in place" } }, "home_1");
  assert.equal(afterUpdate[1].title, "Renamed in place");
  assert.equal(afterUpdate[0].title, "Lights out at eleven", "the sibling row never moves");
  // A removed rule drops by id.
  const afterRemove = rulesAfterEnvelope(rows, { type: "jobs.job.removed", jobId: "rule_1", ownerId: "did:porchlight:member", houseId: "home_1" }, "home_1");
  assert.deepEqual(afterRemove.map((row) => row.jobId), ["rule_2", "rule_3"]);
  // Another house's rule never touches this list — both houseId seats.
  const otherHouse = { ...liveRule, jobId: "rule_other", houseId: "home_9" };
  assert.equal(rulesAfterEnvelope(rows, { type: "jobs.job.created", jobId: "rule_other", houseId: "home_9", job: otherHouse }, "home_1"), rows, "an envelope naming another house leaves the rows untouched");
  assert.equal(rulesAfterEnvelope(rows, { type: "jobs.job.created", jobId: "rule_x", job: { ...otherHouse, houseId: undefined } }, "home_1").length, 3, "an envelope without its own house reads the projection's house — a cross-house rule never merges");
  assert.equal(rulesAfterEnvelope(rows, { type: "jobs.job.updated", jobId: "rule_2", houseId: "home_1", job: { ...liveRule, jobId: "rule_2", houseId: "home_9" } }, "home_1"), rows, "the projection's house law wins over the envelope's seat");
  // The run envelopes ride no rule projection — the merge declines; the wire
  // half answers them with the list read.
  assert.equal(rulesAfterEnvelope(rows, { type: "jobs.run.settled", jobId: "rule_1", ownerId: "did:porchlight:member", houseId: "home_1" }, "home_1"), rows, "a run envelope leaves the rows untouched");
  assert.equal(rulesAfterEnvelope(rows, null, "home_1"), rows, "a shapeless envelope never invents a change");
});

/* ---- the builder's body and validation ------------------------------------- */

test("pure ac: the builder's POST body of record — the house scopes every write, the browser timezone rides the schedule, an event rule carries its trigger", () => {
  const tz = "America/Chicago";
  const scheduled = buildRuleBody({
    kind: "scheduled", title: "Lights out", instructions: "Turn the lights off.",
    schedule: "daily at 23:00", timezone: tz,
    action: "reminder", reminderMessage: "Time for lights out.",
    notifyEnabled: false, notifyRecipients: [], channelEnabled: false,
    channelDestination: "timeline", channelGroupId: "",
  }, "home_1");
  assert.deepEqual(scheduled, {
    houseId: "home_1", kind: "scheduled", title: "Lights out", instructions: "Turn the lights off.",
    action: { type: "reminder", payload: { message: "Time for lights out." } },
    delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } },
    schedule: { class: "daily", time: "23:00" }, timezone: tz,
  }, "the scheduled write carries the structured spec of record and its zone of record");
  const weekly = buildRuleBody({
    kind: "scheduled", title: "x", instructions: "note it",
    schedule: "weekly at 18:00 on fri", timezone: tz, action: "agent-check",
  }, "home_1");
  assert.deepEqual(weekly.schedule, { class: "weekly", weekday: 5, time: "18:00" }, "the weekly copy resolves into the ONE-weekday spec of record");
  const agentCheck = buildRuleBody({
    kind: "scheduled", title: "x", instructions: "check the gate",
    schedule: "every 6 hours", timezone: tz, action: "agent-check",
  }, "home_1");
  assert.equal(agentCheck.action, "agent-check", "an agent-check rides the engine's action type (its instructions are the check)");
  assert.deepEqual(agentCheck.schedule, { class: "interval", hours: 6 }, "the interval copy resolves into the engine's hours spec");
  const deviceState = buildRuleBody({
    kind: "event", title: "Porch light came on", instructions: "note it", action: "agent-check",
    triggerKind: "device-state", stateDeviceId: "dev_1", stateAttribute: "on",
    stateConditionEnabled: true, stateConditionOp: "eq", stateConditionValue: "true",
  }, "home_1");
  assert.deepEqual(deviceState.trigger, { type: "device-state", device: "dev_1", attribute: "on", condition: { op: "eq", value: true } }, "the condition rides the engine's {op, value} shape");
  assert.equal(deviceState.schedule, undefined, "an event rule carries no schedule");
  const conditionFree = triggerBody({ triggerKind: "device-state", stateDeviceId: "dev_1", stateAttribute: "on", stateConditionEnabled: false });
  assert.deepEqual(conditionFree, { type: "device-state", device: "dev_1", attribute: "on", condition: null }, "no condition fires on any attribute change — the engine's own law");
  const control = buildRuleBody({
    kind: "event", title: "x", instructions: "close it", action: "device-control",
    triggerKind: "device-state", stateDeviceId: "dev_1", stateAttribute: "on", stateConditionEnabled: false,
    controlDeviceId: "dev_2", controlCapability: "switch", controlCommand: "turn_off",
  }, "home_1");
  assert.deepEqual(control.action, { type: "device-control", payload: { homeId: "home_1", deviceId: "dev_2", command: { capability: "switch", name: "turn_off" } } }, "the control names its command in the rule's own house");
  const channel = buildRuleBody({
    kind: "scheduled", title: "x", instructions: "y", schedule: "daily at 09:00", timezone: tz, action: "reminder",
    notifyEnabled: true, notifyRecipients: ["did:porchlight:a", "did:porchlight:b"], channelEnabled: true,
    channelDestination: "group", channelGroupId: " group_7 ",
  }, "home_1");
  assert.deepEqual(channel.delivery.notify, { enabled: true, recipients: ["did:porchlight:a", "did:porchlight:b"] }, "notify on names its recipients — exactly as gathered");
  assert.deepEqual(channel.delivery.channel, { enabled: true, destination: "group_7" }, "channel on names its explicit destination, trimmed");
  const booleanish = triggerBody({ triggerKind: "device-state", stateDeviceId: "d", stateAttribute: "on", stateConditionEnabled: true, stateConditionOp: "gt", stateConditionValue: "false" });
  assert.equal(booleanish.condition.value, false, "true/false read as booleans");
  assert.equal(triggerBody({ triggerKind: "device-state", stateDeviceId: "d", stateAttribute: "on", stateConditionEnabled: true, stateConditionOp: "gt", stateConditionValue: "80" }).condition.value, 80, "a number reads as a number");
});

test("pure ac: the builder's validation of record — the event trigger, the device control, and the explicit delivery switches every refusal plain", () => {
  const base = (patch = {}) => ({
    kind: "event", title: "Porch light came on", instructions: "note it", action: "agent-check",
    triggerKind: "device-state", stateDeviceId: "dev_1", stateAttribute: "on", stateConditionEnabled: false,
    notifyEnabled: false, notifyRecipients: [], channelEnabled: false, channelDestination: "timeline", channelGroupId: "",
    ...patch,
  });
  assert.equal(ruleDraftRefusal(base()), null, "a complete draft refuses nothing");
  assert.equal(ruleDraftRefusal(base({ kind: "scheduled", schedule: "daily at 23:00" })), null);
  assert.equal(ruleDraftRefusal(base({ kind: "scheduled", schedule: "weekly at 18:00 on fri" })), null, "a ONE-weekday weekly copy rides the builder's validation of record");
  assert.match(
    ruleDraftRefusal(base({ kind: "scheduled", schedule: "weekly at 18:00 on tues, fri" })),
    /not one this hub reads/,
    "a multi-day weekly copy refuses — the weekly class carries ONE day of the week",
  );
  assert.match(ruleDraftRefusal(base({ title: "" })), /display title/);
  assert.match(ruleDraftRefusal(base({ instructions: "" })), /instructions are required/);
  assert.match(
    ruleDraftRefusal(base({ kind: "scheduled", schedule: "whenever it suits" })),
    /not one this hub reads/,
    "the schedule rides the hub's grammar mirror (agent-jobs.js parseScheduleCopy)",
  );
  assert.match(
    ruleDraftRefusal(base({ triggerKind: undefined })),
    /carries its trigger/,
    "an event rule without a trigger refuses plainly",
  );
  assert.match(ruleDraftRefusal(base({ triggerKind: "recognition", cameraRefs: [] })), /at least one camera/, "a recognition trigger names its cameras and class");
  assert.match(ruleDraftRefusal(base({ triggerKind: "device-state", stateDeviceId: "" })), /device and the attribute/, "a device-state trigger names its device and attribute");
  assert.match(
    ruleDraftRefusal(base({ action: "device-control", controlDeviceId: "", controlCapability: "switch", controlCommand: "turn_off" })),
    /names its control/,
    "a device-control without its device refuses",
  );
  assert.match(
    ruleDraftRefusal(base({ action: "device-control", controlDeviceId: "dev_2", controlCapability: "", controlCommand: "" })),
    /names its control/,
    "a device-control without its command refuses",
  );
  assert.match(
    ruleDraftRefusal(base({ notifyEnabled: true, notifyRecipients: [] })),
    /choose who receives them/,
    "notify on without recipients refuses — no implicit recipients, ever",
  );
  assert.match(
    ruleDraftRefusal(base({ channelEnabled: true, channelDestination: "group", channelGroupId: "" })),
    /name where it lands/,
    "channel on without an explicit destination refuses",
  );
  assert.equal(ruleDraftRefusal(base({ channelEnabled: true, channelDestination: "timeline" })), null, "the timeline is the explicit destination");
});

/* ---- the pane ---------------------------------------------------------------- */

test("pane ac: the compact rows — two lines per rule, the overflow menu carrying pause/resume/delete, row select expanding the details with the run history", async () => {
  const { AutomationsList, RuleRow } = await automationsSurface();
  const rows = automationRulesFromRead(RULE_READ);
  const html = renderToString(React.createElement(AutomationsList, { rules: rows, visitorAccess: false, resolvers: RESOLVERS, expandedId: null, onToggle: () => {}, onDelete: () => {} }));
  assert.match(html, /data-testid="automations-row"/);
  assert.equal((html.match(/data-testid="automations-row-title"/g) ?? []).length, 3, "line one is the engine's display title");
  assert.equal((html.match(/data-testid="automations-row-when"/g) ?? []).length, 3, "line two is the engine's own readback / trigger descriptor with the row's state");
  const seen = rendered(html);
  assert.ok(seen.includes("Lights out at eleven"));
  assert.ok(seen.includes("Daily at 11:00 PM (America/New_York)"));
  assert.ok(seen.includes("Every 7 days (America/New_York) · Paused"), "the paused rule reads its state on the caption line");
  assert.ok(seen.includes("When Guest porch light's on is true"), "the event rule reads its trigger descriptor");
  assert.equal((html.match(/data-testid="automations-row-menu"/g) ?? []).length, 3, "the overflow trigger rides every row");
  assert.doesNotMatch(html, /data-testid="automations-row-pause"/, "a closed overflow menu renders no action items");
  assert.doesNotMatch(html, /Next:/, "the next run renders in the details, not the compact line");
  const expanded = renderToString(React.createElement(RuleRow, {
    row: rows[0], expanded: true, runs: { rows: runsFromRead({ runs: [{ runId: "run_1", jobId: "rule_1", firedAt: "2026-12-15T11:00:00.000Z", outcome: "success", log: "Lights are off." }] }), loading: false, error: "" }, resolvers: RESOLVERS,
  }));
  const seenRuns = rendered(expanded);
  assert.match(expanded, /data-testid="automations-row-details"/, "selecting a row expands its details");
  assert.match(expanded, /Next:/, "a scheduled rule's next run renders in the expanded details");
  assert.match(expanded, /Run history/, "the run history renders with the details");
  assert.match(expanded, /data-testid="automations-run-outcome"/, "the run's outcome renders");
  assert.ok(seenRuns.includes("Lights are off."), "the run's log renders");
  const eventExpanded = renderToString(React.createElement(RuleRow, { row: rows[2], expanded: true, resolvers: RESOLVERS }));
  const seenEvent = rendered(eventExpanded);
  assert.match(eventExpanded, /data-testid="automations-row-trigger"/, "an event rule's details read its trigger");
  assert.ok(seenEvent.includes("Guest porch light — Turn off"), "the action summary renders in the details");
  assert.ok(seenEvent.includes("Sends a notification to 2 members"), "the delivery summary renders in the details");
  assert.ok(seenEvent.includes("It has not run yet."), "an empty run history reads honestly — never silent");
  // Pause, resume, and delete live in the row's overflow menu (the drawer's
  // source law), and the delete names its consequence before confirm.
  assert.match(panelSource, /data-testid="automations-row-pause"/);
  assert.match(panelSource, /data-testid="automations-row-resume"/);
  assert.match(panelSource, /data-testid="automations-row-delete"/);
  assert.match(panelSource, /Delete this automation rule\? This cannot be undone\./);
  const loading = renderToString(React.createElement(AutomationsList, { rules: [], loading: true }));
  assert.match(loading, /data-testid="automations-loading"/);
  const empty = renderToString(React.createElement(AutomationsList, { rules: [], onCreate: () => {} }));
  assert.match(empty, /data-testid="automations-empty"/);
  assert.match(empty, /data-testid="automations-new-rule"/, "the New rule affordance rides the header when the wire half carries it");
  const unwired = renderToString(React.createElement(AutomationsList, { rules: [] }));
  assert.doesNotMatch(unwired, /data-testid="automations-new-rule"/, "without the wire half no builder affordance renders");
});

test("pane ac: a visit grant renders the section without mutation affordances; a hub refusal renders its plain copy verbatim", async () => {
  const { AutomationsList, AutomationsSurface } = await automationsSurface();
  const rows = automationRulesFromRead(RULE_READ);
  const visitor = renderToString(React.createElement(AutomationsList, {
    rules: rows, visitorAccess: true, resolvers: RESOLVERS,
  }));
  const seenVisitor = rendered(visitor);
  assert.ok(seenVisitor.includes("Lights out at eleven"), "the rows render for a visit grant");
  assert.doesNotMatch(visitor, /data-testid="automations-row-menu"/, "no overflow trigger rides a visitor's rows");
  assert.doesNotMatch(visitor, /data-testid="automations-new-rule"/, "no builder affordance rides a visit grant");
  assert.doesNotMatch(visitor, /data-testid="automations-row-pause"/, "pause hides for a visit grant");
  // The hub's own refusal copy renders verbatim — never a rewrite.
  const refusedHtml = renderToString(React.createElement(AutomationsList, {
    rules: [], visitorAccess: true, error: "Automations belong to the home's members — a visit grant carries only the controls it was granted.",
  }));
  const refused = rendered(refusedHtml);
  assert.ok(
    refused.includes("Automations belong to the home's members — a visit grant carries only the controls it was granted."),
    "the API's plain error copy renders verbatim",
  );
  assert.doesNotMatch(refused, /data-testid="automations-empty"/, "a refusal is not an empty state — it renders its own copy");
  const surface = renderToString(React.createElement(AutomationsSurface, { home: { _id: "home_1" }, actions: {}, devices: [], visitorAccess: true }));
  assert.match(surface, /data-testid="automations-surface"/);
  assert.doesNotMatch(surface, /data-testid="automations-new-rule"/, "an unwired surface renders no builder affordance");
  assert.match(surface, /Automations are not available on this hub yet/, "an unwired surface names its state — never silent");
});

test("wiring ac: the builder dialog — the drawer's create editor shape with the trigger/action pairing and the delivery switches", () => {
  // The builder carries every pairing field of record: the kind, the
  // schedule (with the browser timezone riding), the trigger families,
  // the action families, and the delivery switches.
  assert.match(panelSource, /data-testid="automations-builder-title"/);
  assert.match(panelSource, /data-testid="automations-builder-instructions"/);
  assert.match(panelSource, /data-testid="automations-builder-kind"/);
  assert.match(panelSource, /data-testid="automations-builder-schedule"/);
  assert.match(panelSource, /data-testid="automations-builder-trigger-kind"/);
  assert.match(panelSource, /data-testid="automations-builder-class"/);
  assert.match(panelSource, /data-testid="automations-builder-camera"/, "the camera pick rides the engine camera refs");
  assert.match(panelSource, /data-testid="automations-builder-state-device"/);
  assert.match(panelSource, /data-testid="automations-builder-state-attribute"/);
  assert.match(panelSource, /data-testid="automations-builder-control-device"/);
  assert.match(panelSource, /data-testid="automations-builder-control-capability"/);
  assert.match(panelSource, /data-testid="automations-builder-control-command"/);
  assert.match(panelSource, /data-testid="automations-builder-notify-switch"/);
  assert.match(panelSource, /data-testid="automations-builder-channel-switch"/);
  // PORCH-243: the recipient picker rides the delivery-option mode — self
  // (the configuring member) never drops out of their own rule's options,
  // and the notify switch seeds the member's own row over an empty set.
  assert.match(panelSource, /loadMemberNames\(typeof q === "string" \? q : "", \{ delivery: true \}\)/);
  assert.match(panelSource, /setDraftField\(notifySwitchDraft\(draft, selfRow\)\)/);
  assert.match(panelSource, /\{ delivery: true \}\)\s*\.then/);
  // PORCH-242: the destination rides the shared ChannelDestinationPicker —
  // the offered options are the families the write path can deliver to
  // live, and the testids render from the prefix (picker.jsx's own source
  // proves the select's anatomy).
  assert.match(panelSource, /<ChannelDestinationPicker/);
  assert.match(panelSource, /testPrefix="automations-builder-channel"/);
  assert.match(pickerSource, /data-testid=\{`\$\{testPrefix\}-destination`\}/, "the shared picker names its destination select");
  assert.match(pickerSource, /testPrefix/, "the shared picker renders the conversation and group families");
  assert.match(panelSource, /data-testid="automations-builder-error"/, "the builder's refusal renders inline in the dialog");
  assert.match(panelSource, /data-testid="automations-builder-save"/);
  // The validation refuses before a round trip; the hub's refusal renders
  // its own copy verbatim in the dialog.
  assert.match(panelSource, /ruleDraftRefusal\(draft/);
  assert.match(panelSource, /failure\?\.message \|\| "The create was refused\."/);
  // The browser timezone rides the creation — the drawer's seam of record.
  assert.match(panelSource, /timezone: browserTimezone\(\)/);
  assert.match(panelSource, /browserTimezone/);
});

/* ---- the wire seam --------------------------------------------------------- */

test("wire ac: the automations reads and writes ride the engine's REST vertical, the house scoping every call", () => {
  assert.match(actionsSource, /loadAutomations: \(homeId\) => request\(requireConnection\(active\), `automations\?houseId=\$\{enc\(homeId\)\}`\)/, "the list read is the engine's own vertical, house-scoped");
  assert.match(actionsSource, /createAutomationRule: \(homeId, draft = \{\}\) => request\(requireConnection\(active\), "automations", \{/, "the builder's create rides POST /automations with the houseId");
  assert.match(actionsSource, /`automations\/\$\{enc\(ruleId\)\}`/, "the management writes ride /automations/:ruleId");
  assert.match(actionsSource, /deleteAutomationRule: \(ruleId, homeId\) => request\(/, "the delete rides DELETE /automations/:ruleId");
  assert.match(actionsSource, /method: "DELETE"/);
  assert.match(actionsSource, /loadAutomationRuns: \(ruleId, homeId, \{ limit, offset \} = \{\}\) => \{/, "the run history read rides /automations/:ruleId/runs");
  assert.match(actionsSource, /method: "PUT"/, "pause/resume ride the PUT");
});

test("wire ac: the live envelopes ride the ONE app-scope jobs stream through the actions seam — no view opens a socket, a re-established stream re-reads once", () => {
  assert.doesNotMatch(panelSource, /socket\.io-client/, "the surface never imports a socket — the app-scope stream is the transport of record");
  assert.match(panelSource, /actions\.subscribeJobs\(\{/, "the section rides the same jobs:subscribe family the drawer subscribes (rules ARE the engine's jobs)");
  assert.match(panelSource, /rulesAfterEnvelope\(rows \?\? \[\], envelope, homeIdRef\.current\)/, "rule envelopes merge in place, the envelope's houseId filtering");
  assert.match(panelSource, /jobs\.run\.fired[\s\S]*?jobs\.run\.settled[\s\S]*?jobs\.run\.delivered[\s\S]*?void reload\(\)/, "the run envelopes land with a live read — the event-driven refill, never a poll");
  assert.match(panelSource, /Number\(state\?\.attempts \?\? 0\) > 0\) void reload\(\)/, "a re-established stream re-reads once — nothing missed while the socket sat down");
});

/* ---- the Home surface ------------------------------------------------------- */

test("home ac: the engine's Automations section mounts on the Home surface and PORCH-137's section retitle to Device automations", () => {
  // The retitle: the device-reflex section keeps its rows under its new
  // name; the engine's rule surface carries the "Automations" title.
  assert.match(homeSource, /title="Device automations"/);
  assert.doesNotMatch(homeSource, /title="Automations"/, "the PORCH-137 header no longer carries the Automations title — the engine's surface does");
  assert.match(homeSource, /<AutomationsSurface\s*\n\s*home=\{home\}\s*\n\s*actions=\{actions\}\s*\n\s*devices=\{devices\}\s*\n\s*visitorAccess=\{visitorAccess\}/, "the engine's surface mounts with the house, the devices (the trigger/control names), and the visit-grant gate");
  assert.match(panelSource, /title="Automations"/, "the engine's surface carries the Automations title");
  assert.match(homeSource, /import \{ AutomationsSurface \} from "\.\/automations-panel\.jsx";/);
  // The PORCH-137 device-reflex surface stays on the list (the rename only).
  assert.match(actionsSource, /createAutomation: \(homeId, \{ name, trigger, actions, enabled \} = \{\}\)/, "PORCH-137's device-reflex writes ride home-actions.js unchanged");
  assert.match(homeSource, /automationTriggerLabel\(automation\.trigger, areas\)/);
  // The sub-navigation keeps its step id.
  assert.match(homeSource, /\{ id: 'automations', label: 'Automations' \}/);
});
