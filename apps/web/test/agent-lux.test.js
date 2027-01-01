// PORCH-306: the Lux enablement client surfaces — the AI settings group's
// top placement beside the platform family (the console-tabs IA model of
// record), the roster stream's lux.changed fan-out riding the SAME
// roster:subscribe family (a real socket.io wire proof, no polling), the
// owner surfaces' household and per-member Lux toggles (the merged roster's
// top-level `global` field and each row's `lux` layer facts), and the
// member's own Lux block (the composed /me read, the live self-toggle, the
// explained disabled posture under the owner chain). The JSX surfaces
// bundle with esbuild and render with react-dom/server — no fetch, no MUI
// theme Provider (the agent-owner-context-controls render pattern).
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

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const agentSource = await readFile(join(webRoot, "src", "agent.jsx"), "utf8");
const rosterSource = await readFile(join(webRoot, "src", "agent-roster.jsx"), "utf8");
const settingsSource = await readFile(join(webRoot, "src", "agent-settings-model.js"), "utf8");
const actionsSource = await readFile(join(webRoot, "src", "agent-actions.js"), "utf8");
const streamSource = await readFile(join(webRoot, "src", "agent-roster-stream.js"), "utf8");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp306-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Built = null;
async function luxSurface() {
  if (Built) return Built;
  await build({
    stdin: {
      contents: 'export { HouseholdStrip, MemberRoster, MemberSidePanelBody } from "./src/agent-roster.jsx";\nexport { MemberAgentSettings } from "./src/agent.jsx";',
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry306.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "lux.built.mjs"), logLevel: "silent",
  });
  Built = await import(join(tmpRoot, "lux.built.mjs"));
  return Built;
}

const AGENT = { agentId: "member-agent_306", name: "Rosie", createdAt: "2026-12-20T10:00:00.000Z" };
const MEMBER_ACTIONS = {
  loadMyAgent: async () => ({ agent: AGENT }),
  loadMyModel: async () => null,
  loadSelectableProfiles: async () => [],
  loadProfile: async () => null,
  loadPersonality: async () => ({ personality: { keys: [] } }),
  loadImportantInfo: async () => ({ agent: AGENT, importantInfo: { entries: [] } }),
  // The member's own Lux write of record — present on the actions seam, so
  // the switch's posture renders its live self (not the absence-disabled).
  setMyLux: async (enabled) => ({ enabled, global: true, member: true, self: !enabled }),
};

const unescaped = (html) => html.replaceAll("&#x27;", "'").replaceAll("&quot;", "\"").replaceAll("<!-- -->", "");

/** The switch's own markup slice — the data-testid rides MUI's inner
 * ButtonBase span beside its state classes, so the slice backs up to the
 * enclosing opening tag before checking the checked/disabled posture. */
function switchHtmlOf(html, testid) {
  const at = html.indexOf(`data-testid="${testid}"`);
  assert.ok(at >= 0, `${testid} renders`);
  const tagStart = html.lastIndexOf("<span", at);
  return html.slice(tagStart, html.indexOf("</span>", at));
}

/* ---- ac-1/ac-5: the Lux & AI group rides the top of the settings shell ---- */

test("PORCH-306 ac-5: the AI group sits beside the platform family at the top of the ruled settings order, its capability pins intact", async () => {
  const { settingsGroups, consoleCapabilities } = await import("../src/console-tabs.js");
  assert.deepEqual(settingsGroups.map((group) => group.id), ["platform", "ai", "social", "home"], "the Lux & AI group moved out of the bottom shelf into the core-offering region");
  assert.equal(settingsGroups[1].label, "Lux & AI Settings");
  // The relocation strands no capability: every pin still resolves to a
  // rendered ruled item.
  const ids = new Set(settingsGroups.flatMap((group) => group.items.map((item) => `${group.id}/${item.id}`)));
  ids.add("chrome");
  for (const [capability, target] of Object.entries(consoleCapabilities)) {
    assert.ok(ids.has(target), `${capability} stays reachable at ${target}`);
  }
});

/* ---- ac-1: the owner household toggle (the roster's top-level global) ----- */

test("PORCH-306 ac-1 / PORCH-333 (household strip): the household Lux switch renders in the household controls strip — the roster payload's global state with its attribution, and one switch", async () => {
  const { HouseholdStrip } = await luxSurface();
  const html = unescaped(renderToString(React.createElement(HouseholdStrip, {
    luxGlobal: { enabled: false, updatedAt: "2026-12-22T18:00:00.000Z", updatedByName: "Sam" },
    memberDefault: { state: "unassigned" },
    adminDefault: { state: "unassigned" },
    profiles: [],
    onSetLuxGlobal: () => {},
  })));
  assert.ok(html.includes('data-testid="household-strip"'), "the household controls strip renders");
  assert.ok(html.includes("Lux is off for the whole household."), "the family-language global state renders");
  assert.ok(html.includes('data-testid="lux-global-switch"'), "the one household switch renders");
  assert.ok(!switchHtmlOf(html, "lux-global-switch").includes("disabled="), "the known state renders the switch live for the owner");
  assert.ok(html.includes('data-testid="lux-global-attribution"'), "the attribution slot renders");
  assert.ok(html.includes("Last changed by Sam on 2026-12-22."), "the acting owner's name and date render in plain language");
  assert.doesNotMatch(html, /did:porch|Bearer |token/i, "no DID, token, or endpoint strings render on the owner surface");
});

test("PORCH-306 ac-1 / PORCH-333 (household strip): the household Lux state renders on and its switch reads enabled when the household toggle is live", async () => {
  const { HouseholdStrip } = await luxSurface();
  const html = unescaped(renderToString(React.createElement(HouseholdStrip, {
    luxGlobal: { enabled: true, updatedAt: "2026-12-22T18:00:00.000Z", updatedByName: "Sam" },
    memberDefault: { state: "unassigned" },
    adminDefault: { state: "unassigned" },
    profiles: [],
    onSetLuxGlobal: () => {},
  })));
  assert.ok(html.includes("Lux is on for the whole household."), "the on state renders in family language");
  const switchHtml = switchHtmlOf(html, "lux-global-switch");
  assert.ok(switchHtml.includes("Mui-checked"), "the household switch renders checked when Lux is on");
  assert.ok(!switchHtml.includes("disabled="), "the live switch stays enabled for the owner");
});

test("PORCH-306 ac-1 / PORCH-333 (household strip): an absent household state states itself honestly and keeps the switch disabled until the roster reports it", async () => {
  const { HouseholdStrip } = await luxSurface();
  const html = unescaped(renderToString(React.createElement(HouseholdStrip, {
    memberDefault: { state: "unassigned" },
    adminDefault: { state: "unassigned" },
    profiles: [],
    onSetLuxGlobal: () => {},
  })));
  assert.ok(html.includes("The household Lux state is not available yet."), "the honest zero renders its own line");
  assert.ok(switchHtmlOf(html, "lux-global-switch").includes("disabled="), "the switch never guesses an owner act without the state of record");
  assert.doesNotMatch(html, /Last changed by/, "no attribution renders without an owner change of record");
});

test("PORCH-306 ac-1: the household toggle's act rides the ONE global lux write — the switch wires onSetLuxGlobal and the Agent handler composes the write with the roster reload", () => {
  assert.match(rosterSource, /data-testid="lux-global-switch"[\s\S]{0,400}?onChange=\{\(_event, checked\) => onSetLuxGlobal\?\.\(checked\)\}/, "the household switch flips through the one handler");
  assert.match(agentSource, /const setHouseholdLuxToggle = async \(enabled\) => \{[\s\S]{0,200}?await actions\.setLuxGlobal\(enabled\);[\s\S]{0,80}?await reloadRoster\(\);/, "the global write rides actions.setLuxGlobal and re-renders from the one roster read");
  assert.match(actionsSource, /setLuxGlobal: \(enabled\) => request\(connection\(\), "agent\/lux", \{[\s\S]{0,120}?method: "PUT", body: JSON\.stringify\(\{ enabled: Boolean\(enabled\) \}\)/, "the global toggle rides PUT /agent/lux");
});

/* ---- ac-2 / PORCH-333: the member rows + side panel's Lux composition ------ */

const PANEL_ROW = {
  memberId: "m1",
  memberName: "Ada",
  agentId: "agx",
  agentName: "Rosie",
  migrationState: { state: "not-migrated" },
  lux: { enabled: true, composed: true, self: false, updatedAt: "2026-12-22T18:00:00.000Z", updatedByName: "Sam" },
};

test("PORCH-306 ac-2 / PORCH-333: the roster badge reflects what the member can actually use, and the side panel carries the composed and self facts beside the owner's toggle", async () => {
  const { MemberRoster, MemberSidePanelBody } = await luxSurface();
  const on = unescaped(renderToString(React.createElement(MemberRoster, {
    rows: [{ ...PANEL_ROW, lux: { ...PANEL_ROW.lux, composed: true } }, { memberId: "m2", memberName: "Grace", agentName: null, migrationState: { state: "not-migrated" }, lux: { enabled: false, composed: false, self: true, updatedAt: null, updatedByName: "Sam" } }],
    error: "", busy: false, onOpenMember: () => {},
  })));
  assert.equal([...on.matchAll(/data-testid="member-row-lux"/g)].length, 2, "the Lux badge renders on every member row");
  assert.ok(on.includes("Lux: On") && on.includes("Lux: Off"), "the badge reflects the composed state the member can actually use — on and off");
  const panel = unescaped(renderToString(React.createElement(MemberSidePanelBody, {
    member: PANEL_ROW,
    profiles: [],
    ownAssignment: null,
    householdDefaultName: null,
    busy: false,
    onClose: () => {},
  })));
  assert.ok(panel.includes("Lux for this member: on"), "the owner per-member state renders");
  assert.ok(panel.includes("What Ada sees right now: Lux is on for them."), "the composed fact renders as the plain line");
  assert.ok(panel.includes("Their own switch: off."), "the member's own preference fact renders beside it");
  assert.ok(panel.includes("Last changed by Sam on 2026-12-22.") === false, "the panel's Lux line carries the state, the attribution stays roster-side");
  assert.ok(panel.includes('data-testid="panel-lux-switch"'), "the owner's member-level Lux switch renders in the panel");
});

test("PORCH-306 ac-2 / PORCH-333: the panel's Lux toggle wires the ONE member lux write through the per-operation save loop — the write rides actions.setLuxMember and the loop re-renders from the one roster read", () => {
  // The panel composes the member's Lux flip in its save-loop draft (the
  // pure operation collector), and the loop runs it strictly in order.
  assert.match(settingsSource, /id: "lux",[\s\S]{0,300}?run: \(\) => handlers\.onSetLux\?\.\(member, drafts\.lux\)/, "the panel's lux op rides the ONE member lux handler");
  assert.match(agentSource, /onSetLux=\{\(row, enabled\) => actions\.setLuxMember\(row\.memberId, enabled\)\}/, "the panel carries the member lux write handler");
  assert.match(agentSource, /for \(const op of ops\) \{[\s\S]{0,500}?\}[\s\S]{0,200}?await reloadRoster\(\);/, "the per-operation loop runs each write then re-renders from the one roster read");
  assert.match(actionsSource, /setLuxMember: \(memberId, enabled\) => request\(connection\(\), `agent\/lux\/\$\{enc\(memberId\)\}`, \{[\s\S]{0,120}?method: "PUT"/, "the member toggle rides PUT /agent/lux/:memberId");
});

/* ---- the live re-render: the roster stream's lux.changed fan-out ----------- */

test("wire ac (PORCH-306): the roster stream forwards lux.changed on the SAME roster:subscribe family — the migration envelopes keep riding, every other type drops", async () => {
  const http = createServer();
  const io = new SocketIOServer(http, { serveClient: false });
  let client = null;
  io.on("connection", (socket) => {
    socket.on("roster:subscribe", (_payload, ack) => {
      client = socket;
      ack({ ok: true, did: "did:porchlight:member" });
    });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { openRosterStream, closeRosterStreams } = await import("../src/agent-roster-stream.js");
  const events = [];
  openRosterStream({
    url: `http://127.0.0.1:${http.address().port}`,
    getAuth: () => ({ token: "lux1" }),
    onEvent: (envelope) => events.push(envelope),
    log: { debug: () => {} },
  });
  await new Promise((resolve) => setTimeout(() => { assert.ok(client, "the roster stream subscribed before the fan-out rides"); resolve(); }, 300));
  client.emit("roster-event", { type: "lux.changed", memberId: "did:porchlight:member", scope: "member" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(events.length, 1, "the subscriber's own lux fan-out rides through");
  assert.equal(events[0].type, "lux.changed");
  client.emit("roster-event", { type: "migration.stage", memberId: "did:porchlight:member", stage: "analyze" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(events.length, 2, "the migration envelopes keep riding the same subscription");
  client.emit("roster-event", { type: "roster.pulse" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(events.length, 2, "an unknown envelope type never reaches the surfaces");
  closeRosterStreams();
  await new Promise((resolve) => { io.close(); http.closeAllConnections?.(); http.close(resolve); });
});

test("wire ac (PORCH-306): the roster surface reloads its rows on lux.changed — the Agent subscriber rides the actions seam (no polling, no refresh instruction), the stream filter names the two-envelope family", () => {
  assert.match(agentSource, /return actions\.subscribeRoster\(\{[\s\S]{0,200}?envelope\?\.type === "lux\.changed"[\s\S]{0,80}?void reloadRoster\(\);/, "the roster subscriber reloads the rows of record on the lux fan-out");
  assert.match(streamSource, /envelope\?\.type !== "migration\.stage" && envelope\?\.type !== "lux\.changed"/, "the stream filter passes both envelope types and nothing else");
  assert.doesNotMatch(agentSource, /refresh the page|hit refresh|pull to refresh/i, "no refresh instruction exists anywhere in the family");
});

/* ---- ac-3: the member's own Lux family block ------------------------------- */

const renderMember = async (lux) => unescaped(renderToString(React.createElement((await luxSurface()).MemberAgentSettings, {
  actions: MEMBER_ACTIONS,
  initial: { agent: AGENT, ...(lux ? { lux } : {}) },
})));

test("PORCH-306 ac-3: the member's own block renders the composed state on — the switch is live for the member's own act", async () => {
  const html = await renderMember({ enabled: true, global: true, member: true, self: false });
  assert.ok(html.includes('data-testid="member-lux"'), "the Lux family block renders in the member settings");
  assert.ok(html.includes('data-testid="lux-me-state"') && html.includes("Lux is on for you."), "the composed state renders in plain family language");
  assert.ok(html.includes("pick up where you left off"), "the self-act's own wording names the resume promise");
  const switchHtml = switchHtmlOf(html, "lux-me-switch");
  assert.ok(switchHtml.includes("Mui-checked"), "the switch shows the composed on state");
  assert.ok(!switchHtml.includes("disabled="), "the live switch stays enabled — the member turns their own Lux off");
  assert.match(actionsSource, /loadMyLux: \(\) => request\(connection\(\), "agent\/me\/lux"\)/, "the read rides GET /agent/me/lux");
  assert.match(actionsSource, /setMyLux: \(enabled\) => request\(connection\(\), "agent\/me\/lux", \{[\s\S]{0,120}?method: "PUT"/, "the self-toggle rides the ONE PUT /agent/me/lux");
});

test("PORCH-306 ac-3: a Lux that the member closed themself offers the switch as the way back on — never an explained disabled state", async () => {
  const html = await renderMember({ enabled: false, global: true, member: true, self: false });
  assert.ok(html.includes("You turned Lux off. Switch it back on and pick up where you left off."), "the resume wording renders for the member's own closure");
  const switchHtml = switchHtmlOf(html, "lux-me-switch");
  assert.ok(!switchHtml.includes("Mui-checked"), "the switch shows off");
  assert.ok(!switchHtml.includes("disabled="), "the member's own closure never disables the member's own switch — it is the way back on");
  assert.doesNotMatch(html, /the household owner manages this/, "no owner-chain wording renders where no owner holds the closure");
});

test("PORCH-306 ac-3: a Lux closed by the owner chain renders the explained disabled state — the switch shows off, stays disabled, and offers no self-enable that would pretend to exceed the owner chain", async () => {
  const household = await renderMember({ enabled: false, global: false, member: true, self: true });
  assert.ok(household.includes("Lux is off for the household right now."), "the household-off wording renders");
  const member = await renderMember({ enabled: false, global: true, member: false, self: true });
  assert.ok(member.includes("Lux is off for you right now — the household owner manages this."), "the member-layer wording names the owner chain in plain language");
  for (const html of [household, member]) {
    const switchHtml = switchHtmlOf(html, "lux-me-switch");
    assert.ok(switchHtml.includes("Mui-checked") === false, "the switch shows off under the owner chain");
    assert.ok(switchHtml.includes("disabled="), "the switch stays disabled — no control pretends to exceed the owner chain");
    assert.doesNotMatch(html, /pick up where you left off/, "no resume promise renders under the owner chain");
  }
});

test("PORCH-306 ac-3: an unknown Lux state states itself honestly, and the self-toggle applies live through the composed response", async () => {
  const html = await renderMember(null);
  assert.ok(html.includes("The Lux state for your agent is not available right now."), "the honest zero states itself");
  assert.match(agentSource, /const toggleMyLux = async \(enabled\) => \{[\s\S]{0,160}?setLux\(await actions\.setMyLux\(enabled\)\);/, "the self-toggle applies live from the PUT's composed response");
  assert.match(agentSource, /if \(typeof actions\?\.loadMyLux === "function"\) \{[\s\S]{0,200}?setLux\(await actions\.loadMyLux\(\)\);/, "the composed read feeds the block of record");
});

/* ---- PORCH-306 (follow-up): the member nav's /agent entry rides the composed Lux ---- */

test("PORCH-306 follow-up: the nav reads the composed /me/lux at boot and hides the /agent entry only on a closed verdict — an unread or unavailable fact never guesses the close", async () => {
  const mainSource = await readFile(join(webRoot, "src", "main.jsx"), "utf8");
  const visSource = await readFile(join(webRoot, "src", "surface-visibility.js"), "utf8");
  // The boot pass: one identity-scoped composed read beside the agent-name read.
  assert.match(mainSource, /actions\.loadMyAgent\(\);[\s\S]{0,600}?actions\.loadMyLux\(\);/, "the composed Lux read rides the same boot pass as the nav name");
  // The failed or absent read keeps the entry (an older hub without the route).
  assert.match(mainSource, /catch \{\s*\n\s*if \(!stale\) setAgentNavLux\(undefined\);/, "a failed composed read never guesses the close");
  // The derivation: only a READ closed verdict drops the entry.
  assert.match(mainSource, /const luxNavOpen = agentNavLux === undefined \|\| agentNavLux\?\.enabled === true;/, "the open verdict is composed from the read state of record");
  assert.match(mainSource, /const navEntries = visiblePrimaryEntries\(primary, visibility, luxNavOpen\);/, "the nav derivation rides the composed verdict");
  assert.match(visSource, /index !== AGENT_INDEX \|\| agentVisible !== false/, "the pure nav model drops the /agent entry exactly when the verdict is closed");
});

test("PORCH-306 follow-up: every lux.changed fan-out re-reads the composed verdict for the nav — the SAME roster stream the app already opens, never a poll", async () => {
  const mainSource = await readFile(join(webRoot, "src", "main.jsx"), "utf8");
  assert.match(mainSource, /return actions\.subscribeRoster\(\{\s*\n\s*onEvent: \(envelope\) => \{\s*\n\s*if \(envelope\?\.type !== "lux\.changed"\) return;/, "the nav's live seam subscribes the ONE roster stream family");
  assert.match(mainSource, /void actions\.loadMyLux\(\)\s*\n\s*\.then\(\(lux\) => setAgentNavLux\(lux \?\? null\)\)\s*\n\s*\.catch\(\(\) => setAgentNavLux\(undefined\)\);/, "every flip re-reads the composed verdict from the record of record");
});

test("PORCH-306 follow-up: the Lux options never leave the settings shells — the owner settings family and the member's own Lux block render unaffected by the nav close", async () => {
  const shellSource = await readFile(join(webRoot, "src", "console-tabs.js"), "utf8");
  // Owner settings: the Lux & AI Settings family stays pinned in the core-offering region.
  assert.match(shellSource, /id: 'ai',\s*\n\s*label: 'Lux & AI Settings',/, "the owner options stay in the settings shell's core-offering region");
  // Member settings: the 'Your agent' item (the Lux family's ruled home) stays.
  assert.match(shellSource, /\{ id: 'agent', label: 'Your agent' \}/, "the member's own Lux family stays in member settings");
  const html = await renderMember({ enabled: false, global: true, member: false, self: true });
  assert.ok(html.includes("Lux is off for you right now — the household owner manages this."), "the member's own Lux state still renders member-side while the nav entry is closed");
});
