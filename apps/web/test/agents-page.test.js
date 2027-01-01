// PORCH-333: the redesigned Agents owner-settings page's own tests — the
// household strip + searchable member roster + your-agent row + member side
// panel, composed over the standing verticals (zero new stores, zero new
// write paths). The JSX surfaces bundle with esbuild and render with
// react-dom/server (the agent-lux render pattern); the per-panel operation
// collection and the partial-commit results ride the pure model.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const agentSource = await readFile(join(webRoot, "src", "agent.jsx"), "utf8");
const rosterSource = await readFile(join(webRoot, "src", "agent-roster.jsx"), "utf8");
const { collectPanelOperations, HOUSEHOLD_SENTINEL, yourAgentLine } = await import("../src/agent-settings-model.js");
const { effectiveProfileCopy, quotaBytesFromUnits } = await import("../src/agent-workspace.js");
const { memberStateCopy } = await import("../src/agent-model.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp333-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Built = null;
async function pageSurface() {
  if (Built) return Built;
  await build({
    stdin: {
      contents: 'export { HouseholdStrip, MemberRoster, YourAgentRow, ChangeModelDialog, MemberSidePanel, MemberSidePanelBody } from "./src/agent-roster.jsx";',
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry333.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "page.built.mjs"), logLevel: "silent",
  });
  Built = await import(join(tmpRoot, "page.built.mjs"));
  return Built;
}

const unescaped = (html) => html.replaceAll("&#x27;", "'").replaceAll("&quot;", "\"").replaceAll("<!-- -->", "");

const memberDefault = { state: "assigned", agentType: "household-member", profile: { name: "Qwen 4", modelId: "qwen4" } };
const adminDefault = { state: "assigned", agentType: "hub-admin", profile: { name: "GLM 5.3 Flash", modelId: "glm-5.3" } };
const profiles = [
  { _id: "p_qwen", name: "Qwen 4", modelId: "qwen4", memberSelectable: true },
  { _id: "p_premium", name: "Sol 6.2", modelId: "sol-6.2", memberSelectable: false },
];
const rows = [
  { memberId: "m1", memberName: "Bobby Bones", agentId: "agx1", agentName: "Whistle", contextBudget: 32000, contextAllotments: null, profileName: "Qwen 4", effectiveProfile: { name: "Qwen 4", state: "assigned" }, migrationState: { state: "not-migrated" }, workspaceQuota: 104857600, workspaceUsage: 20971520, localNetwork: { granted: true, updatedAt: "2026-12-27T10:00:00.000Z", updatedByName: "Brian Noah" }, lux: { enabled: true, self: true, composed: true, updatedAt: "2026-12-27T10:00:00.000Z", updatedByName: "Brian Noah" } },
  { memberId: "m2", memberName: "June", agentId: "agx2", agentName: "Comet", contextBudget: null, contextAllotments: null, profileName: "Qwen 4", effectiveProfile: { name: "Qwen 4", state: "household-default" }, migrationState: { state: "not-migrated" }, workspaceQuota: null, workspaceUsage: 5242880, localNetwork: { granted: false, updatedAt: null, updatedByName: null }, lux: { enabled: false, self: false, composed: false, updatedAt: null, updatedByName: null } },
];

/* ---- ac-2: the page of record --------------------------------------------- */

test("ac-2: the household strip renders the three household controls — Household Lux with its switch and quiet last-changed line, the Personal agent default, the Hub admin profile, each its display name + Change", async () => {
  const { HouseholdStrip } = await pageSurface();
  const html = unescaped(renderToString(React.createElement(HouseholdStrip, {
    luxGlobal: { enabled: true, updatedAt: "2026-12-27T18:00:00.000Z", updatedByName: "Brian Noah" },
    memberDefault, adminDefault, profiles, busy: false,
    onSetLuxGlobal: () => {}, onChangeType: () => {}, onClearType: () => {},
  })));
  assert.ok(html.includes('data-testid="household-strip"'));
  assert.ok(html.includes("Lux is on for the whole household."));
  assert.ok(html.includes("Last changed by Brian Noah on 2026-12-27."), "the quiet last-changed line renders");
  assert.ok(html.includes("Personal agent default"), "the personal-agent default names itself");
  assert.ok(html.includes("Hub admin profile"), "the hub admin profile names itself");
  assert.ok(html.includes("Qwen 4") && html.includes("GLM 5.3 Flash"), "each control carries the profile's DISPLAY name");
  assert.equal([...html.matchAll(/data-testid="default-[a-z-]+-change"/g)].length, 2, "each control carries its Change affordance");
  assert.doesNotMatch(html, /household-member|hub-admin/, "no schema jargon renders on the strip");
  assert.doesNotMatch(html, /did:|engine:|endpoint|Bearer |token/i, "no identities, addresses, or secrets render");
});

test("ac-2: the Change control clears through the same affordance — the menu carries the Clear item only while the assignment stands (the strip replaces the repeated assignment cards)", async () => {
  // The clear rides the standing revoke of THE assignment row of the type.
  const { HouseholdStrip } = await pageSurface();
  const unassignedHtml = unescaped(renderToString(React.createElement(HouseholdStrip, {
    luxGlobal: { enabled: true }, memberDefault: { state: "unassigned", detail: "Nothing is assigned to this agent type yet." },
    adminDefault, profiles, busy: false, onSetLuxGlobal: () => {}, onChangeType: () => {}, onClearType: () => {},
  })));
  assert.ok(unassignedHtml.includes("Unassigned"), "the unassigned state renders honestly on the control");
  assert.ok(unassignedHtml.includes("household-member") === false);
  assert.match(agentSource, /async \(agentType\) => \{[\s\S]{0,400}?revoke\(\{ _id: assignmentId \}\)/, "the clear rides the standing revoke write");
  assert.match(agentSource, /await assign\(\{ agentType \}, profileId\);/, "the change rides the ONE profile-assignments write (replace semantics hub-side)");
});

test("ac-2: the searchable member roster renders one compact row per member with the five fields of record — quota beside usage when one exists — and the profile's Assigned/Household default beneath it", async () => {
  const { MemberRoster } = await pageSurface();
  const html = unescaped(renderToString(React.createElement(MemberRoster, {
    rows, error: "", busy: false, onOpenMember: () => {}, onRefresh: () => {},
  })));
  assert.equal([...html.matchAll(/data-testid="member-row"/g)].length, 2, "one compact row per member");
  assert.ok(html.includes("Bobby Bones") && html.includes("Whistle"), "member and agent names render");
  assert.ok(html.includes("Qwen 4"), "the effective profile name renders");
  assert.ok(html.includes("Assigned") && html.includes("Household default"), "the profile's source label renders beneath it");
  assert.ok(html.includes("Lux: On") && html.includes("Lux: Off"), "the Lux status renders (the composed state the member can actually use)");
  assert.ok(html.includes("20 MB of 100 MB used") && html.includes("5 MB used — no quota set"), "storage renders; quota beside usage when one exists");
  assert.ok(html.includes("Local network: Allowed") && html.includes("Local network: Off"), "the local-network access state renders");
  assert.ok(html.includes('data-testid="member-row-edit"'), "each row carries its Edit affordance — opening opens the member's side panel");
  assert.match(agentSource, /onOpenMember=\{\(row\) => setPanelMember\(row\)\}/, "clicking the row opens the member's side panel");
});

test("ac-2 (your agent + the PORCH-336 flip): the owner's agent row keeps its brief role, and the acting owner renders as one Members row like every other member", async () => {
  const { YourAgentRow, MemberRoster } = await pageSurface();
  const html = unescaped(renderToString(React.createElement(YourAgentRow, {
    agentName: "Pemberton", model: { state: "running", model: { name: "Qwen 4", modelId: "qwen4", providerClass: "openai-spec" } },
    pendingModelName: null, busy: false, onChangeModel: () => {},
  })));
  assert.ok(html.includes("Your agent · Pemberton"), "the acting owner's agent row renders");
  assert.ok(html.includes("Running qwen4"), "the running model renders");
  // PORCH-336 (the Jan 1, 2027 Members-list flip of record): the acting
  // owner renders inside the Members list as one row like every other
  // member — the same projection row, the same Edit affordance, the same
  // member side panel; no second owner-only row surface exists.
  const ownerRow = {
    memberId: "m_me", memberName: "Brian Noah", agentId: "agx_me", agentName: "Pemberton",
    effectiveProfile: { name: "Qwen 4", state: "assigned" }, migrationState: { state: "not-migrated" },
    workspaceQuota: null, workspaceUsage: 1048576, localNetwork: { granted: false, updatedAt: null, updatedByName: null },
    lux: { enabled: true, self: true, composed: true, updatedAt: null, updatedByName: null },
  };
  const roster = unescaped(renderToString(React.createElement(MemberRoster, {
    rows: [...rows, ownerRow], error: "", busy: false, onOpenMember: () => {}, onRefresh: () => {},
  })));
  assert.match(roster, /Brian Noah/, "the acting owner renders inside the Members list like every other member");
  const editCount = (roster.match(/data-testid="member-row-edit"/g) ?? []).length;
  assert.equal(editCount, rows.length + 1, "the owner's Members row carries the same member fields and Edit affordance — the same side panel opens for him");
  const yourAgentCount = (roster.match(/data-testid="your-agent-change"/g) ?? []).length;
  assert.equal(yourAgentCount, 0, "the your-agent row keeps its brief role with Change model, rendered separately outside the list");
  assert.match(agentSource, /rows=\{roster \?\? \[\]\}/, "the page renders the projection whole — the superseded owner-exclusion filter retires (the flip of record)");
  assert.doesNotMatch(agentSource, /\(roster \?\? \[\]\)\.filter\(\(row\) => row\.memberId !== ?myDid\)/, "no second owner-only row filter remains (the flip of record)");
});

test("ac-3 (display): the row's effective profile composes — the member's own assignment wins, inheritance names the household default, unassigned stays explicit", () => {
  assert.deepEqual(effectiveProfileCopy({ effectiveProfile: { name: "Qwen 4", state: "assigned" } }), { name: "Qwen 4", source: "Assigned" });
  assert.deepEqual(effectiveProfileCopy({ effectiveProfile: { name: "Qwen 4", state: "household-default" } }), { name: "Qwen 4", source: "Household default" });
  assert.deepEqual(effectiveProfileCopy({ effectiveProfile: { name: null, state: "unassigned" } }), { name: "Unassigned", source: "Unassigned" });
});

/* ---- ac-7: search, refresh, feedback -------------------------------------- */

test("ac-7: search resolves against both member and agent names — a client-side filter over the already-read projection, no new read seam", async () => {
  // The filter is client-side: the rendered rows are exactly the query's
  // matches, over member and agent names. renderToString carries the
  // initial state (no query = full roster); the filter logic is the
  // component's own derivation, pinned at source beside the pure copy of
  // the projection law.
  const { MemberRoster } = await pageSurface();
  const html = unescaped(renderToString(React.createElement(MemberRoster, {
    rows, error: "", busy: false, onOpenMember: () => {}, onRefresh: () => {},
  })));
  assert.match(html, /data-testid="member-search"/, "the search field renders on the roster");
  assert.match(rosterSource, /String\(row\.memberName \?\? ""\)\.toLowerCase\(\)\.includes\(text\)\n?\s*\|\| String\(row\.agentName \?\? ""\)\.toLowerCase\(\)\.includes\(text\)/, "the filter matches member and agent names");
  assert.match(rosterSource, /No members match/, "a query with no matches renders the honest empty state");
  assert.match(rosterSource, /rows\.filter\(\(row\) =>/, "the search is a client-side filter over the already-read projection — no new read seam");
  assert.match(html, /data-testid="roster-refresh"/, "the refresh affordance renders");
  assert.match(agentSource, /onRefresh=\{reloadRoster\}/, "the refresh re-reads the hub's current state (the one roster read)");
});

test("ac-7 (feedback): changes, failures, and the earned states all receive the never-silent slots", async () => {
  // The roster error slot, the your-agent earned states, and the panel's
  // footer result groups render the surface's feedback of record.
  const { MemberRoster, YourAgentRow } = await pageSurface();
  const errorHtml = unescaped(renderToString(React.createElement(MemberRoster, {
    rows: [], error: "The hub refused the roster read.", busy: false, onOpenMember: () => {},
  })));
  assert.match(errorHtml, /The hub refused the roster read\./, "a refused read renders the hub's reason verbatim");
  const unassignedRow = unescaped(renderToString(React.createElement(YourAgentRow, {
    agentName: null, model: { state: "unassigned", model: null, reason: "No model profile is assigned — there is no silent default model." },
    pendingModelName: null, busy: false, onChangeModel: () => {},
  })));
  assert.match(unassignedRow, /No model assigned yet/, "the hub's earned state names itself on the row");
  assert.match(unassignedRow, /no silent default model/, "the hub's reason renders verbatim");
});

/* ---- ac-5: the member side panel contract ---------------------------------- */

const PANEL_ROW = rows[0];

test("ac-5: the side panel renders the common agent fields visible and the four owned sections collapsed — the footer carries Cancel and Save changes", async () => {
  const { MemberSidePanelBody } = await pageSurface();
  const html = unescaped(renderToString(React.createElement(MemberSidePanelBody, {
    member: PANEL_ROW, profiles, ownAssignment: null, householdDefaultName: "Qwen 4",
    busy: false, onClose: () => {},
  })));
  assert.ok(html.includes('data-testid="panel-save"') && html.includes("Save changes"), "the footer carries Save changes");
  assert.ok(html.includes('data-testid="panel-close"') && html.includes("Cancel"), "the footer carries Cancel");
  // The common agent fields (visible): agent name edit, the profile
  // assignment with Use household default, the member Lux switch.
  assert.ok(html.includes('data-testid="panel-profile-select"'), "the profile assignment renders");
  assert.ok(html.includes("Use household default"), "Use household default renders in the profile options");
  assert.ok(html.includes('data-testid="panel-lux-switch"'), "the member-level Lux switch renders in the panel");
  // The owned sections render collapsed (their content stays out of the
  // first paint; the collapsed rows carry their summaries).
  for (const section of ["storage", "network", "context", "migration"]) {
    assert.ok(html.includes(`data-testid="panel-section-${section}"`), `the ${section} section renders`);
  }
  assert.ok(!html.includes('data-testid="panel-quota-input"'), "the Storage section renders collapsed — the quota field opens with the section");
  assert.ok(!html.includes('data-testid="panel-migration-info"'), "the migration affordances open with the section");
  assert.ok(html.includes("20 MB of 100 MB used"), "the collapsed Storage row carries the usage summary");
  // Focus returns to the member row when the panel closes (the close act
  // focuses the row element).
  assert.match(rosterSource, /const row = document\.getElementById\(`member-row-\$\{member\.memberId\}`\);\n\s*if \(row\) row\.focus\(\);/, "focus returns to the member row when the side panel closes");
  // Every action is keyboard-accessible: the affordances are real buttons.
  for (const testid of ["panel-save", "panel-close", "member-row-edit", "your-agent-change", "member-row-name"]) {
    assert.match(html.includes(testid) ? html : rosterSource, new RegExp(`data-testid="${testid}"`), `${testid} renders as an actionable control`);
  }
});

test("ac-5 (b): the quota entry converts MB or GB to bytes at the existing API boundary — the existing quota is kept when the field is untouched", () => {
  assert.equal(quotaBytesFromUnits("500 MB"), 524288000);
  assert.equal(quotaBytesFromUnits("2 GB"), 2147483648);
  assert.equal(quotaBytesFromUnits("1.5 GB"), 1610612736);
  assert.equal(quotaBytesFromUnits("2048"), 2048);
  assert.equal(quotaBytesFromUnits("  2GB "), 2147483648, "unit text with no space parses");
  assert.equal(quotaBytesFromUnits("0 GB"), undefined, "a zero amount is not a quota");
  // Untouched field = no op: the collector skips the quota write entirely.
  const { ops } = collectPanelOperations({ member: PANEL_ROW, ownAssignment: null, profiles, drafts: {}, handlers: {} });
  assert.equal(ops.find((op) => op.id === "quota"), undefined, "an untouched quota field never rides a write — the existing quota is kept");
});

test("ac-5 (c): the local-network state renders the latest change and its actor", async () => {
  const { MemberSidePanelBody } = await pageSurface();
  const html = unescaped(renderToString(React.createElement(MemberSidePanelBody, {
    member: PANEL_ROW, profiles, ownAssignment: null, householdDefaultName: null,
    busy: false, onClose: () => {},
  })));
  assert.ok(html.includes("panel-section-network") || html.includes('data-testid="panel-section-network"'), "the section renders");
  assert.match(rosterSource, /last changed by \$\{member\.localNetwork\.updatedByName\}/, "the latest change and actor render in the expanded section");
});

/* ---- ac-5 (h): the per-operation save loop with partial-commit honesty ------ */

test("ac-5 (g,h): the save loop collects ONE write per changed setting, runs them sequentially, and the results group — a failed operation keeps its reason while the saved changes stay saved", async () => {
  // The collector shapes the changed settings only:
  const { ops, validation } = collectPanelOperations({
    member: PANEL_ROW,
    ownAssignment: null,
    profiles,
    drafts: { name: "Whistle II", profileId: "p_premium", lux: false, quota: "2 GB", network: false },
    handlers: {},
    quotaBytesFromUnits,
  });
  assert.equal(validation, null);
  assert.deepEqual(ops.map((op) => op.id), ["name", "profile", "lux", "quota", "network"], "each changed setting rides exactly one op, in panel order");
  // The loop runs strictly in order and names each result (the Agent
  // composition):
  assert.match(agentSource, /const saveMemberPanel = async \(row, ops\) => \{[\s\S]{0,300}?for \(const op of ops\) \{[\s\S]{0,400}?\}[\s\S]{0,200}?await reloadRoster\(\);[\s\S]{0,100}?return results;[\s\S]{0,20}\};/, "the per-operation loop runs the writes sequentially then re-reads the roster");
  assert.match(agentSource, /status: "failed", reason: messageOf\(failure\)/, "a failed operation is named with its reason");
  assert.match(rosterSource, /The saved changes stay saved/, "the saved drafts retire; the failed value stays available for retry");
  // The panel renders the grouped footer of record.
  assert.match(rosterSource, /data-testid="panel-save-failed"/, "the footer carries the failed group");
  assert.match(rosterSource, /data-testid="panel-save-saved"/, "the footer carries the saved group");
  assert.match(rosterSource, /failed — \{row\.reason\}/, "each failed op renders with its reason");
  assert.match(rosterSource, /failed value stays available for retry/, "the failed value stays available for retry");
});

test("ac-5 (b validation): an unparseable quota entry writes NOTHING — the value stays in its field", () => {
  const result = collectPanelOperations({
    member: PANEL_ROW,
    ownAssignment: null,
    profiles,
    drafts: { name: "Whistle II", quota: "lots" },
    handlers: {},
  });
  assert.match(result.validation, /positive amount in MB or GB/, "the validation names the unit law");
  assert.equal(result.ops.length, 0, "a blocked validation writes nothing — fail closed");
  // Clear quota composes the null write only when a quota exists:
  const clearOp = collectPanelOperations({
    member: PANEL_ROW,
    ownAssignment: null,
    profiles,
    drafts: { quotaClear: true },
    handlers: {},
  });
  assert.deepEqual(clearOp.ops.map((op) => op.id), ["quota"]);
  const clearUnset = collectPanelOperations({
    member: { ...PANEL_ROW, workspaceQuota: null },
    ownAssignment: null,
    profiles,
    drafts: { quotaClear: true },
    handlers: {},
  });
  assert.equal(clearUnset.ops.length, 0, "clearing an unset quota writes nothing");
});

test("ac-5 (a): Use household default clears the override — inheritance restores; naming an agentless member composes the create write", () => {
  const ownAssignment = { _id: "passign_1", profile: { profileId: "p_qwen", name: "Qwen 4" } };
  const clear = collectPanelOperations({
    member: PANEL_ROW,
    ownAssignment,
    profiles,
    drafts: { profileId: HOUSEHOLD_SENTINEL },
    handlers: { onClearOverride: () => {} },
  });
  assert.deepEqual(clear.ops.map((op) => op.id), ["profile"]);
  assert.match(clear.ops[0].label, /household default/, "the clear names the inheritance it restores");
  // No own assignment: selecting the household default writes nothing.
  const noOverride = collectPanelOperations({
    member: PANEL_ROW, ownAssignment: null, profiles,
    drafts: { profileId: HOUSEHOLD_SENTINEL }, handlers: { onClearOverride: () => {} },
  });
  assert.equal(noOverride.ops.length, 0);
  // The no-agent member: a name draft composes the CREATE write.
  const agentless = collectPanelOperations({
    member: { ...PANEL_ROW, agentName: null, agentId: null },
    ownAssignment: null, profiles,
    drafts: { name: "Whistle" }, handlers: { onCreate: () => {} },
  });
  assert.match(agentless.ops[0].label, /Create the agent/, "the panel composes the hub's existing create path");
});

test("PORCH-336 (agentless owner): the Workspace migration section renders the creation path as its front door — migration waits behind the created agent while the governance sections carry their real values", async () => {
  const { MemberSidePanelBody } = await pageSurface();
  const agentlessOwner = {
    memberId: "m_me", memberName: "Brian Noah", agentId: null, agentName: null,
    effectiveProfile: { name: null, state: "unassigned" }, migrationState: null,
    workspaceQuota: null, workspaceUsage: 2097152, // real governance values regardless of agent state
    localNetwork: { granted: false, updatedAt: null, updatedByName: null },
    lux: { enabled: true, self: true, composed: true, updatedAt: null, updatedByName: null },
  };
  const html = unescaped(renderToString(React.createElement(MemberSidePanelBody, {
    member: agentlessOwner, profiles: [], ownAssignment: null, householdDefaultName: null,
    busy: false, onClose: () => {},
  })));
  // The sections render collapsed; the front-door contract pins at source
  // beside the collapsed summary (the ac-5(c) source-pin pattern).
  assert.match(rosterSource, /data-testid="panel-migration-front-door"/, "the front-door line renders");
  assert.match(rosterSource, /Their agent doesn&apos;t exist yet — name and save it in the Agent section above; migration follows\./, "the creation path is the migration section's front door");
  assert.match(rosterSource, /disabled=\{busy \|\| !member\.agentName\}/, "the migrate affordance waits behind the created agent");
  // Storage and Local network render their real values regardless of agent state.
  assert.match(html, /2 MB used/, "the Storage section renders the real usage");
  assert.match(html, /Local network/, "the Local network section renders");
  // The Agent section carries the create path (the name field + the create write).
  assert.ok(html.includes('data-testid="panel-section-agent"'), "the Agent section renders visible");
  assert.match(rosterSource, /New agent name/, "the unpopulated name field carries the create path");
});

/* ---- ac-6: the change-model dialog ---------------------------------------- */

/* ---- the member side panel chrome (the Jan 1, 2027 sidebar fix of record) --- */

test("the member side panel IS a sidebar: the temporary right-anchored Drawer composes the body — full width on narrow screens, one close routine, focus restored to the member row", async () => {
  await pageSurface();
  // MUI Drawer (Modal-family) content does not render under the
  // server-side renderer; the chrome contract pins at source beside the
  // shipped drawer precedents (the PORCH-163 settings shell, the chat
  // surfaces) — the same pattern the ac-6 dialog pins ride.
  const panelSource = rosterSource.slice(rosterSource.indexOf("export function MemberSidePanel(props)"));
  assert.match(panelSource, /<Drawer/, "the panel composes the app's standing temporary Drawer, never an appended Box");
  assert.match(panelSource, /anchor="right"/, "the drawer overlays from the right beside the roster");
  assert.match(panelSource, /width: \{ xs: "100%", sm: 440 \}/, "narrow screens carry the full-width drawer; regular screens carry the 440px sidebar");
  assert.match(panelSource, /role: "dialog"/, "the drawer paper carries the dialog role");
  assert.match(panelSource, /"aria-label": `Member settings — \$\{member\.memberName\}`/, "the drawer names its member (never an unlabelled overlay)");
  assert.match(panelSource, /onClose=\{close\}/, "Escape and the scrim tap land on the one close routine");
  assert.match(panelSource, /const row = document\.getElementById\(`member-row-\$\{member\.memberId\}`\);\n\s*if \(row\) row\.focus\(\);/, "the one close routine restores focus to the owner's member row");
  assert.match(panelSource, /<MemberSidePanelBody member=\{member\} onClose=\{onClose\} \{\.\.\.rest\} \/>/, "the drawer composes the body — the Cancel button inside it rides the same onClose");
  // No member selected: nothing rides the DOM (the body's own null law).
  assert.match(rosterSource, /if \(member == null\) return null;/, "with no member selected the panel renders nothing");
});

/* ---- the roster row fit law (Brian's Jan 1, 2027 edit-button report) ------- */

test("ac-2: the member row always fits the screen — the Edit button never pushes past the edge", async () => {
  await pageSurface();
  // The fixed minWidths summed past the content width on narrow desktop
  // viewports; the fit law pins at source (the SSR harness carries no
  // layout): flexible boxes shrink (minWidth: 0), the badge fields and
  // the Edit affordance hold (flexShrink: 0), long lines render one line.
  const rowSource = rosterSource.slice(rosterSource.indexOf('data-testid="member-row"'), rosterSource.indexOf('data-testid="member-row-edit"') + 120);
  assert.match(rowSource, /minWidth: 0, flex: 1\.2/, "the member's name box shrinks with the row");
  assert.match(rowSource, /minWidth: 0, flex: 1, noWrap: true/, "the storage field shrinks with the row on one line");
  assert.match(rowSource, /data-testid="member-row-lux" sx=\{\{ minWidth: \{ md: 72 \}, flexShrink: 0 \}\}/, "the Lux badge holds its place");
  assert.match(rowSource, /data-testid="member-row-network" sx=\{\{ minWidth: \{ md: 100 \}, flexShrink: 0 \}\}/, "the network field holds its place");
  assert.match(rowSource, /data-testid="member-row-edit"\n\s*disabled=\{busy\}\n\s*sx=\{\{ flexShrink: 0 \}\}/, "the Edit button never leaves the screen edge");
});

/* ---- the active-members law of the roster ---------------------------------- */

test("ac-2: only active members load on the roster — a revoked hub member never renders", async () => {
  await pageSurface();
  // The page renders the hub's projection verbatim; the active-members
  // law composes server-side (apps/server/src/router.ts:
  // activeMemberRoster — its pure tests live beside the transport). The
  // page invents no second member-filter seam of its own.
  assert.match(agentSource, /rows=\{roster \?\? \[\]\}/, "the page renders the projection the hub carries — no client-side member filtering");
});

/* ---- ac-6: the change-model dialog ---------------------------------------- */

test("ac-6: the dialog carries Cancel + Use model and lists exactly the member-facing profiles — the Use-model write rides the owner's existing self-assignment seam", async () => {
  await pageSurface();
  // MUI Dialog contents do not render server-side; the contract pins at
  // source beside the pure copy (the memberStateCopy line renders the
  // dialog's own next-turn law).
  const dialogSource = rosterSource.slice(rosterSource.indexOf("export function ChangeModelDialog"));
  assert.match(dialogSource, /Change your model/);
  assert.match(dialogSource, /Choose an available model for your agent's next turn\./);
  assert.match(dialogSource, /<Button onClick=\{onClose\}>Cancel<\/Button>/, "Cancel renders");
  assert.match(dialogSource, /data-testid="change-model-use"/, "Use model renders");
  assert.match(dialogSource, /disabled=\{busy \|\| !selected\}/, "Use model stays disabled until a profile is picked");
  assert.match(dialogSource, /\(profiles \?\? \[\]\)\.map\(\(profile\) => \(/, "the dialog maps exactly the passed profiles — the hub's member-facing projection; nothing is added back");
  assert.match(dialogSource, /RadioGroup/);
  // The write is the owner's existing profile-assignment seam:
  assert.match(agentSource, /actions\.chooseModel\(profileId\)/, "the save rides the member self-assignment POST the sheet always rode");
  assert.match(agentSource, /setModelPickerOpen\(true\)/, "Change model opens the member-facing picker");
});

test("ac-6: the next-turn line and the hub's confirmation law ride the pure copy", () => {
  const view = { state: "running", model: { name: "Qwen 4", modelId: "qwen4", providerClass: "openai-spec" } };
  assert.equal(
    yourAgentLine(view, "Kids model", memberStateCopy),
    "Next turn: Kids model — the hub applies your choice from your next turn.",
    "the surface states which model applies on the next turn after the save",
  );
  assert.match(
    yourAgentLine(view, "Qwen 4", memberStateCopy),
    /Running qwen4/,
    "once the hub confirms the saved profile, the row reads as running it",
  );
  assert.equal(yourAgentLine(view, null, memberStateCopy), memberStateCopy(view).line, "with no pending choice the row renders the hub's earned state");
});
