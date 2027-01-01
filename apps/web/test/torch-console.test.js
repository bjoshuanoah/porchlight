// PORCH-319: the standing interface parity tests — the owner-settings Torch
// item renders THE member agent experience consumed directly (AgentChatSurface
// and its family at torch:hub scope — the member chrome, stream laws, panel
// machinery, and composer gauge; never a reimplementation class), the
// setup-mode pane renders the SAME chat column over the SAME torch wiring,
// and the governing admin rows ride the shared controls. Privacy: names
// never DIDs, zero key/token/URL strings anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import esbuild from "esbuild";
import { readFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const tmpRoot = join(here, ".tmp312-torch");
mkdirSync(tmpRoot, { recursive: true });

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*",
  "react-transition-group", "hoist-non-react-statics", "@babel/*",
  // The transports stay external: bundled tests render markup only; the
  // sockets ride the real packages at import time.
  "socket.io-client"];

process.on("exit", () => {
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* bounded scratch */ }
});

let surfaces;
{
  await esbuild.build({
    stdin: {
      contents: `
export { TorchConsoleScreen, TorchChatPane, TorchSettingsView, loadInto } from "./src/torch-console.jsx";
export { AgentChatSurface } from "./src/agent-chat-surface.jsx";
export { HubAdminAssignRow } from "./src/agent.jsx";
export { MessageList } from "./src/agent-chat-list.jsx";
export { AssistantSetupPanel, SetupDiagnosticsScreen } from "./src/setup-paths.jsx";
export { landedConversationId, TORCH_ENTITY_KEY, useTorchConversation } from "./src/torch-chat.js";
`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS, outfile: join(tmpRoot, "torch.built.mjs"), logLevel: "silent",
  });
  surfaces = await import(`file://${join(tmpRoot, "torch.built.mjs")}`);
}

const render = (component, props) => renderToString(React.createElement(component, props));

// The profile store's rows of record (what loadAdminProfiles reads back —
// the same family every assignment control uses; one profile store).
const PROFILES = [
  { _id: "pA", name: "Hub GLM", modelId: "hub-model", providerClass: "local-server", memberSelectable: true },
  { _id: "pB", name: "Backup GLM", modelId: "hub-model-2", providerClass: "local-server", memberSelectable: false },
];

const actions = {
  setupAuth: () => ({ token: "identity-token" }),
  setupOrigin: () => "https://hub.family",
  loadTorchStatus: async () => ({ entity: { _id: "hub", name: "Torch", authority: "hub-admin" }, access: { role: "owner" } }),
  loadTorchGrants: async () => ({ grants: [{ memberId: "m_june", granted: true, grantedAt: "2026-12-23T10:00:00.000Z", name: "June" }] }),
  setTorchGrant: async () => ({ ok: true }),
  loadTorchConversations: async () => ({ conversations: [{ id: "s1", label: "Setup notes", createdAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T01:00:00.000Z" }] }),
  // PORCH-319: the torch entries read rides the SHARED page shape (the
  // member history page family: session + entries + hasMore + topics).
  loadTorchEntries: async () => ({ session: { id: "s1", label: "Setup notes" }, entries: [{ id: "e1", role: "user", text: "How is the hub?", at: "2026-12-23T00:00:00.000Z" }], hasMore: false, topics: [] }),
  loadTorchTopics: async () => ({ topics: [] }),
  loadTorchProjects: async () => ({ projects: [] }),
  loadTorchWorkspaceTree: async () => ({ entries: [] }),
  loadTorchJobs: async () => ({ jobs: [], serverNow: "2026-12-23T12:00:00.000Z" }),
  loadAssignments: async () => ({ state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." }),
  loadAdminProfiles: async () => ({ profiles: PROFILES }),
  assignProfile: async () => ({ ok: true }),
  loadSetupProgress: async () => ({ rows: [{ key: "model", label: "Connected model", state: "connected", checker: "wizard" }], pathOfRecord: "wizard" }),
};

const initial = {
  status: { entity: { _id: "hub", name: "Torch", authority: "hub-admin" }, access: { role: "owner" } },
  grants: { rows: [{ memberId: "m_june", granted: true, grantedAt: null, name: "June" }], error: "" },
  assignments: { state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." },
  profiles: PROFILES,
};

// PORCH-342 (Brian, Jan 1, 2027 — "the torch page has too much"): the
// standing render opens on the CONVERSATION ONLY — zero admin-family rows
// render beside it and the admin-family reads fire only when the settings
// view opens. The always-rendered admin block of the pre-wheel round is
// the pinned regression.
const OPEN = { ...initial, settingsOpen: true };

test("porch-342 ac-1: the standing render opens on the conversation only — zero admin-family rows, the member parity composition unchanged", () => {
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  // The member chat chrome (the pair-1 header composition) and the stream
  // list + composer (the stream laws) render — the member surface's own
  // components, not a bespoke Torch render class.
  assert.match(html, /agent-chat-surface/, "the member surface component of record renders");
  assert.match(html, /chat-conversation-header/, "the member chat chrome renders");
  assert.match(html, /chat-agent-name/, "the identity area (the agent's own name) renders");
  assert.match(html, /message-list-scroll/, "the member stream list renders");
  assert.match(html, /chat-composer/, "the member composer renders");
  assert.match(html, /Torch/, "the surface carries Torch's own name");
  assert.match(html, /panel-tabs/);
  for (const key of ["projects", "conversations", "jobs", "workspace"]) {
    assert.match(html, new RegExp(`panel-tab-${key}`), `the combined panel carries the ${key} tab`);
  }
  assert.match(html, /panel-content-projects/, "projects is the surface's default active panel");
  // The wheel rides the chat sidebar's icon row; the settings view does
  // not exist under the default render.
  assert.match(html, /torch-settings-wheel/, "the settings wheel rides the icon row");
  assert.doesNotMatch(html, /chat-window-swap/, "no settings view mounts under the default render");
  // The pinned regression — the always-rendered admin block — is gone:
  // zero admin-family rows render anywhere on the standing render.
  assert.doesNotMatch(html, /torch-admin-rows/);
  assert.doesNotMatch(html, /torch-settings-view/, "the settings view mounts only through the wheel");
  assert.doesNotMatch(html, /Entity state/, "the entity-state row renders only behind the wheel");
  assert.doesNotMatch(html, /torch-assignment-row/, "no profile-assignment row renders under the default render");
  assert.doesNotMatch(html, /torch-grant-list/, "the grant list renders only behind the wheel");
  assert.doesNotMatch(html, /Model profile assignment/, "the assignment block renders only behind the wheel");
  // Option rows and grant rows render nowhere.
  assert.doesNotMatch(html, /Hub GLM|Backup GLM/, "no profile options render under the default render");
  assert.doesNotMatch(html, /June/, "no grant rows render under the default render");
});

test("porch-342 ac-1: no admin-family read fires under the default render — the reads fire only when the settings view opens", async () => {
  const calls = { status: 0, grants: 0 };
  const spyActions = {
    ...actions,
    loadTorchStatus: async () => { calls.status += 1; return actions.loadTorchStatus(); },
    loadTorchGrants: async () => { calls.grants += 1; return actions.loadTorchGrants(); },
  };
  // The default render mounts no admin-family machinery: renderToString
  // runs the component body synchronously — the admin loaders are not
  // reachable, because the view components that call them do not exist.
  render(surfaces.TorchConsoleScreen, { data: {}, actions: spyActions, navigate: () => {}, initial });
  assert.equal(calls.status, 0, "the entity-state read did not fire");
  assert.equal(calls.grants, 0, "the grant-list read did not fire");
  // Source law: the mount effect carries only the chat/panel reads; the
  // admin-family reads ride the settings-open effect and nowhere else.
  const standing = readFileSync(join(webRoot, "src", "torch-console.jsx"), "utf8");
  const mount = standing.slice(standing.indexOf("PORCH-342 (default state = conversation only)"), standing.indexOf("the admin-family reads fire ONLY with the settings view"));
  assert.match(mount, /loadTorchTopics/, "the chat/panel topics read rides the mount");
  assert.doesNotMatch(mount, /loadTorchStatus|loadTorchGrants/, "no admin-family read rides the mount effect");
  // Every admin loader's mounted call rides the settings-open effect; the
  // panel effect (bounded to its own body) carries none.
  const settingsSlice = standing.slice(standing.indexOf("the admin-family reads fire ONLY"), standing.indexOf("useEffect(() => {\n    if (panel"));
  assert.match(settingsSlice, /loadTorchStatus[\s\S]*loadTorchGrants/, "the admin-family reads fire only with the settings view open");
  const panelStart = standing.indexOf("useEffect(() => {\n    if (panel");
  const panelSlice = standing.slice(panelStart, standing.indexOf("}, [panel]);", panelStart) + 12);
  assert.doesNotMatch(panelSlice, /loadTorchStatus|loadTorchGrants/, "no admin read rides the panel effect");
  // The grants re-read after a grant flip is the flip's own follow-up read
  // (write-then-read, never a standing-render read): it lives in flipGrant.
  const flipSlice = standing.slice(standing.indexOf("async function flipGrant"), standing.indexOf("async function confirmDelete"));
  assert.match(flipSlice, /loadTorchGrants/, "the flip's follow-up read rides the one grants read");
  assert.equal((standing.match(/actions\?\.loadTorchStatus/g) ?? []).length, 1, "exactly one status read call site — the settings view's");
  assert.equal((standing.match(/actions\?\.loadTorchGrants\b/g) ?? []).length, 2, "exactly two grants read call sites — the settings view's open and the flip's follow-up");
});

test("porch-342 ac-2: activating the wheel swaps the chat window area to the settings view — never both rendered, panel and scroll state preserved", () => {
  // The DOM of record: one React tree carries BOTH render states (the
  // conversation column is never unmounted — hidden with visibility — so
  // panel and scroll state survive both transitions).
  const surface = readFileSync(join(webRoot, "src", "agent-chat-surface.jsx"), "utf8");
  // The chat window swap of record: the conversation column is hidden and
  // the settings view overlays the window area; never both rendered.
  assert.match(surface, /data-testid="chat-window-conversation"/, "the conversation column carries its marker");
  assert.match(surface, /\.\.\.\(swapping \? \{ visibility: "hidden", pointerEvents: "none" \} : \{\}\)/,
    "the conversation is hidden, never unmounted — panel and scroll state preserved across both transitions");
  assert.match(surface, /swapping && \(/, "the swap view mounts only while the wheel is open");
  // The wheel is the one toggle in the icon row; the back affordance is
  // the one close inside the view — both flip the same state.
  const standing = readFileSync(join(webRoot, "src", "torch-console.jsx"), "utf8");
  assert.match(standing, /data-testid="torch-settings-wheel"/, "the wheel renders in the chat sidebar's icon row");
  assert.match(standing, /setSettingsOpen\(\(open\) => !open\)/, "the wheel toggles the swap state");
  assert.match(standing, /data-testid="torch-settings-back"/, "the view's back affordance renders");
  assert.match(standing, /onBack=\{\(\) => setSettingsOpen\(false\)\}/, "the back affordance restores the conversation");
  // The swap DOM: closed ⇒ no settings view; open ⇒ the settings view in
  // the chat window area over the hidden conversation.
  const closed = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  assert.doesNotMatch(closed, /chat-window-swap/, "the swap view exists only while the wheel is open");
  assert.doesNotMatch(closed, /visibility:hidden;pointer-events:none/, "the conversation is visible when the wheel is closed");
  const open = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: OPEN });
  assert.match(open, /chat-window-conversation/, "the conversation column stays mounted through the swap (scroll state preserved)");
  assert.match(open, /chat-window-swap/, "the settings view occupies the chat window area");
  assert.match(open, /torch-settings-view/, "the admin rows render in the swap view");
  assert.match(open, /visibility:hidden;pointer-events:none/, "the conversation is hidden while the settings view renders — never both");
});

test("porch-342 ac-3: the compact assignment row renders the current assignment or the explicit unassigned copy; the option list mounts only with the picker open", () => {
  // The settings view's default render carries ZERO option rows.
  const open = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: OPEN });
  assert.match(open, /torch-assignment-row-compact/, "the compact assignment row renders in the settings view");
  assert.match(open, /Unassigned/, "the explicit unassigned copy renders verbatim");
  assert.match(open, /No profile is assigned to this agent type\. The admin must assign one/, "the hub's own detail copy renders verbatim");
  assert.doesNotMatch(open, /torch-assignment-row-option-/, "the profile-store option list mounts only with the picker open — the always-visible profile dump is the pinned regression");
  assert.doesNotMatch(open, /data-testid="torch-assignment-row-picker"/, "the picker is closed under the view's default render");
  assert.match(open, /data-testid="torch-assignment-row-picker-toggle"/, "the picker toggle renders on the compact row");
  // Picker open: the profile rows render as the only options.
  const row = render(surfaces.HubAdminAssignRow, { actions, presentation: "picker", pickerSeed: true,
    seeds: { typeState: initial.assignments, profiles: PROFILES } });
  assert.match(row, /data-testid="torch-assignment-row-picker"/, "the picker opens");
  assert.match(row, /option-pA[\s\S]*Hub GLM[\s\S]*option-pB[\s\S]*Backup GLM/s, "the profile rows render as the only options");
  assert.match(row, /withheld from members/, "the withheld-of-record row still renders for the admin's own assignment");
  assert.doesNotMatch(row, /Provider type|Service address|credential|API key/i, "zero provider, endpoint, or credential re-entry anywhere in the flow");
  // A selection writes through the ONE profile-assignments vertical and
  // closes the picker (the write settled).
  const rowSource = readFileSync(join(webRoot, "src", "agent.jsx"), "utf8");
  const assignBody = rowSource.slice(rowSource.indexOf('async function assign(selectedProfileId)'), rowSource.indexOf('const stateCopy = model'));
  assert.match(assignBody, /await actions\.assignProfile\(\{ agentType: "hub-admin" \}, selectedProfileId\)/, "the selection writes the assignment through the one profile-assignments write");
  assert.match(assignBody, /if \(picker\) setPickerOpen\(false\)/, "the settled selection closes the picker");
  assert.ok(rowSource.includes('presentation === "picker"'), "the picker presentation is explicit");
  // PORCH-343 (TS 5 amendment of record): Setup & Diagnostics carries the
  // compact law too — the option list mounts only with the picker open,
  // never an always-visible dump.
  const setup = render(surfaces.SetupDiagnosticsScreen, { actions, navigate: () => {}, busy: false, seeds: { profiles: PROFILES, typeState: { state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." } } });
  assert.match(setup, /data-testid="setup-assignment-row-compact"/, "Setup & Diagnostics renders the compact assignment row");
  assert.match(setup, /data-testid="setup-assignment-row-picker-toggle"/, "the picker toggle renders on the compact row");
  assert.doesNotMatch(setup, /setup-assignment-row-option-/, "no profile-store option rows render with the picker closed");
  assert.match(setup, /No profile is assigned to this agent type\. The admin must assign one/, "the explicit unassigned copy renders verbatim on this rendering too");
});

test("porch-342 ac-4: the settings view carries only the admin rows of record — the fence and privacy sweeps", () => {
  const view = render(surfaces.TorchSettingsView, {
    status: initial.status,
    grants: initial.grants,
    actions,
    initial,
    onBack: () => {},
  });
  // The admin rows of record, and nothing else.
  assert.match(view, /Entity state/, "the entity-state row renders");
  assert.match(view, /hub-admin/, "the entity state carries Torch's own authority class");
  assert.match(view, /torch-assignment-row-compact/, "the compact assignment row renders");
  assert.match(view, /torch-grant-list/, "the grant list renders");
  assert.match(view, /June/, "the grant row renders the hub's resolved member name");
  assert.doesNotMatch(view, /m_june/, "the grant row's member id never renders (names never DIDs)");
  // The scope fences: no member-roster surface, no LLM Settings
  // profile-store browser anywhere in the view's source.
  const standing = readFileSync(join(webRoot, "src", "torch-console.jsx"), "utf8");
  assert.doesNotMatch(standing, /AgentsPage|MemberRoster|member-roster|agentsPage/i, "no member-roster surface is reachable through the settings view");
  assert.doesNotMatch(standing, /CreateProfileDialog|LlmSettings|llm_settings|ToolSettings/i, "no LLM Settings profile-store browser is reachable through the settings view");
  // The privacy sweep on the view's DOM: zero DID, key, token, or URL
  // strings; names resolve hub-side.
  assert.doesNotMatch(view, /did:/, "no DID renders anywhere in the settings view");
  assert.doesNotMatch(view, /Bearer|identity-token|sk-/, "no token or key material renders");
  assert.doesNotMatch(view, /hub\.family/, "no hub URL string renders in the settings view");
});

test("porch-342 ac-5: the consumed member surface is untouched — the wheel rides only the torch surface", () => {
  // The member surface of record without the torch props renders the
  // ruled four-tab chrome with no wheel and no swap DOM.
  const member = render(surfaces.AgentChatSurface, {
    agent: { name: "Lux" }, conversation: { id: "s1", entries: [] }, conversations: [], topics: [],
  });
  assert.match(member, /panel-tabs/, "the member icon row renders");
  for (const key of ["projects", "conversations", "jobs", "workspace"]) {
    assert.match(member, new RegExp(`panel-tab-${key}`), `the member tab set is untouched (${key})`);
  }
  assert.doesNotMatch(member, /torch-settings-wheel/, "no settings wheel renders on the member surface");
  assert.doesNotMatch(member, /chat-window-swap/, "no swap DOM exists on the member surface");
  assert.doesNotMatch(member, /visibility:hidden;pointer-events:none/, "the member conversation visibility is untouched");
  // The source pin: the ruled tab set of record is unchanged; both torch
  // affordances ride null-defaulted props the member surface never passes.
  const surface = readFileSync(join(webRoot, "src", "agent-chat-surface.jsx"), "utf8");
  const tabs = surface.slice(surface.indexOf("export const PANEL_TABS"), surface.indexOf("];", surface.indexOf("export const PANEL_TABS")));
  const ruled = [...tabs.matchAll(/key: "(projects|conversations|jobs|workspace)"/g)].map((m) => m[1]);
  assert.deepEqual(ruled, ["projects", "conversations", "jobs", "workspace"], "PANEL_TABS is exactly the ruled four-tab set of record");
  assert.match(surface, /sidebarAddon = null, windowSwap = null/, "both affordances ride null-defaulted props — the member surface's default is byte-identical");
  assert.equal((member.match(/panel-tab-/g) ?? []).length, 4, "the member icon row carries exactly four tabs");
});


test("the chat-access grant list renders owner-managed flips with resolved names, never DIDs", () => {
  // The grant list now renders behind the settings wheel (PORCH-342).
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: OPEN });
  assert.match(html, /torch-grant-row/);
  assert.match(html, /June/, "the grant row renders the hub's resolved member name");
  assert.match(html, /Chat granted/, "the grant row renders the owner-managed flip state");
  assert.doesNotMatch(html, /m_june/, "the grant row's member id never renders (names never DIDs)");
});

test("ac-4: the setup-mode chat and the standing surface are ONE surface at two lifecycle states (the member chat column, same wiring, same transport)", () => {
  const setup = render(surfaces.AssistantSetupPanel, { url: "https://hub.family", getAuth: () => null });
  const standing = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  // BOTH lifecycles render the member chat column (header + stream + composer).
  assert.match(setup, /chat-conversation-header/, "the setup pane renders the member chat column");
  assert.match(setup, /chat-composer/, "the setup pane renders the member composer");
  assert.match(standing, /chat-composer/, "the standing surface renders the member composer");
  // The one empty state is the chat's owned member copy on both lifecycles.
  assert.match(setup, /Message Torch/, "the member empty state (consumed machinery) renders in the setup pane");
  assert.match(standing, /Message Torch/, "the member empty state renders on the standing surface");
  // The standing surface carries no setup directive copy of its own.
  assert.doesNotMatch(standing, /help this user set everything up/);
});

test("privacy: zero DIDs, keys, tokens, or URL strings render anywhere on the surface", () => {
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  assert.doesNotMatch(html, /did:/, "no DID renders anywhere");
  assert.doesNotMatch(html, /Bearer|identity-token|sk-/, "no token or key material renders");
  assert.doesNotMatch(html, /hub\.family/, "no hub URL string renders on the surface");
});

test("a hub whose Torch surface refuses the caller renders the hub's plain language — never a guessed state", () => {
  // The status read now rides the settings view (PORCH-342); the refusal
  // renders verbatim in that view.
  const html = render(surfaces.TorchConsoleScreen, {
    data: {}, actions, navigate: () => {},
    initial: { status: { refused: "Torch is the hub owner's admin agent. Only the owner — and the admin delegates the owner grants — can chat with it." }, settingsOpen: true },
  });
  assert.match(html, /torch-settings-refused/, "the refusal renders in the settings view");
  assert.match(html, /Only the owner/, "the audited plain-language denial renders verbatim");
});

// ---------------------------------------------------------------------------
// ac-2 — consumed, never reimplemented: the one chat seam, the member
// components, and the closed divergence set (source assertions)
// ---------------------------------------------------------------------------

// The surface consumes the member chat machinery through ONE torch wiring
// module; the transport count is one. The forbidden reimplementation class:
// any Torch-side message/bubble/panel rendering, a second transport, or a
// parallel member-surface law (panels, gauge, topics) built bespoke.
test("ac-2 source audit: no Torch-side reimplementation class exists for any member-surface law", () => {
  const standing = readFileSync(join(webRoot, "src", "torch-console.jsx"), "utf8");
  const wiring = readFileSync(join(webRoot, "src", "torch-chat.js"), "utf8");
  // ONE wiring module feeds BOTH lifecycle states; its transport is the
  // shipped torch socket seam — no new transport, no socket.io import.
  assert.match(standing, /from "\.\/torch-chat\.js"/, "the standing surface rides the ONE torch wiring module");
  assert.match(standing, /from "\.\/agent-chat-surface\.jsx"/, "the standing surface consumes the member surface component of record");
  assert.match(wiring, /from "\.\/torch-stream\.js"/, "the chat rides the shipped torch transport module — no new one");
  assert.match(wiring, /from "\.\/agent-conversation\.js"/, "the wiring consumes the member conversation state machine");
  assert.doesNotMatch(standing, /socket\.io|openConversationStream|openJobsStream|openWorkspaceStream/,
    "no member transport is re-opened Torch-side");
  // No bespoke render class: no Torch-side message/bubble rendering loop,
  // no bespoke entries box, no reinvented topic selector, gauge, or panel
  // tab set — every member surface law arrives by shared component.
  assert.doesNotMatch(standing, /whiteSpace: 'pre-wrap'|whiteSpace: "pre-wrap"/,
    "no bespoke bubble rendering exists (the member list renders the stream)");
  assert.doesNotMatch(standing, /TORCH_TOOL_PHRASES|phraseFor\(/,
    "no Torch-side tool-row phrase bank exists (the member list's own family language renders)");
  assert.doesNotMatch(standing, /data-testid="torch-entries"/,
    "the bespoke entries box is superseded (the member stream list renders)");
  assert.doesNotMatch(wiring, /data-testid="torch-entries"/,
    "the wiring composes no bespoke chat DOM class");
});

// The delete confirm is the shared dialog the member pane renders; the
// bare click never deletes.
test("ac-1/ac-3: conversation deletion rides the SHARED confirm dialog component (the member pane's own dialog)", () => {
  const standing = readFileSync(join(webRoot, "src", "torch-console.jsx"), "utf8");
  const dialog = readFileSync(join(webRoot, "src", "agent-delete-dialog.jsx"), "utf8");
  assert.match(standing, /from "\.\/agent-delete-dialog\.jsx"/, "the surface renders the shared dialog of record");
  assert.match(standing, /<ConversationDeleteDialog/, "the dialog mounts beside the surface");
  assert.match(dialog, /data-testid="conversation-delete-confirm"/, "the confirm button of record exists — the sole delete arm");
  assert.match(standing, /deleteTorchConversation\(intent\.id, true\)|deleteConversation\(intent\.id, true\)/,
    "the confirm composes the audited delete with its confirm law");
});

// PORCH-318 — the assign affordance on the profile-assignment row
// (superseded PORCH-342; PORCH-343 TS 5: BOTH placements — the standing
// interface and Setup & Diagnostics — ride the compact picker presentation)
// ---------------------------------------------------------------------------

test("the assign affordance renders the profile store's rows as the only options — no provider, endpoint, or credential re-entry", () => {
  // The standing interface's default render carries zero option rows —
  // the option dump behind the closed picker is the pinned regression
  // (covered exhaustively in the porch-342 ac-3 test).
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: OPEN });
  assert.doesNotMatch(html, /torch-assignment-row-control/, "the rows-presentation control box does not render on the torch placement");
  assert.doesNotMatch(html, /torch-assignment-row-option-/, "the profile-store option list mounts only with the picker open");
  // Zero re-entry, measured on the shared control's source: no
  // provider-class select, no endpoint picker, no credential entry
  // anywhere in the rendered flow.
  const row = readFileSync(join(webRoot, "src", "agent.jsx"), "utf8");
  const control = row.slice(row.indexOf("export function HubAdminAssignRow"), row.indexOf("/** The whole Agent tab"));
  assert.doesNotMatch(control, /Provider type|Service address|API key/i, "no re-entry field exists in the control");
});

test("Setup & Diagnostics renders the SAME shared assign control on its model-assignment row (two renderings, one write)", () => {
  const html = render(surfaces.SetupDiagnosticsScreen, { actions, navigate: () => {}, busy: false, seeds: { profiles: PROFILES, typeState: { state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." } } });
  assert.match(html, /data-testid="setup-assignment-row"/, "the model-assignment row renders");
  assert.match(html, /data-testid="setup-assignment-row-unassigned"/, "the compact row carries the assignment state");
  assert.match(html, /No profile is assigned to this agent type\. The admin must assign one/, "the explicit unassigned copy renders verbatim on this rendering too");
  assert.doesNotMatch(html, /setup-assignment-row-option-/, "the profile-store option list mounts only with the picker open (PORCH-343 TS 5)");
});

test("source audit: both renderings ride the ONE shared control; the wire carries the ONE assignments write", () => {
  const standing = readFileSync(join(webRoot, "src", "torch-console.jsx"), "utf8");
  const setup = readFileSync(join(webRoot, "src", "setup-paths.jsx"), "utf8");
  const row = readFileSync(join(webRoot, "src", "agent.jsx"), "utf8");
  for (const [name, source] of [["standing interface", standing], ["Setup & Diagnostics", setup]]) {
    assert.match(source, /HubAdminAssignRow/, `${name} renders the shared control of record`);
    assert.doesNotMatch(source, /agent\/assignments/, `${name} never wires its own assignment write`);
  }
  // The write lives once: the shared row calls actions.assignProfile — the
  // existing POST /agent/assignments path — with the hub-admin target.
  assert.match(row, /actions\.assignProfile\(\{ agentType: "hub-admin" \}, selectedProfileId\)/, "the shared control's write is the one assignment write");
  const wire = readFileSync(join(webRoot, "src", "agent-actions.js"), "utf8");
  assert.equal((wire.match(/agent\/assignments", \{\s*method: "POST"/g) ?? []).length, 1, "exactly ONE assignments POST exists on the wire");
});

// PORCH-320: the standing pane's land law — the member surface's own entry
// law over the torch model map. The unlanded pane lands on the most recent
// row (the live turn's conversation), a landed selection holds, and an
// empty store lands nowhere (the session-less live model renders: the
// first message's echo, thinking status, and streamed tokens render live
// and the "dead until reload" class retires).
test("ac-1 land law: the pane lands on the most recent conversation when nothing is selected, a landed selection holds, an empty store lands nowhere", () => {
  const land = surfaces.landedConversationId;
  assert.deepEqual([land([{ id: "s2" }, { id: "s1" }], null), land([{ id: "s3", label: "Newer" }], null), land([], null)], ["s2", "s3", null],
    "the unlanded pane lands on the most recent row; an empty store lands nowhere");
  assert.equal(land([{ id: "s2" }], "s9"), "s9", "a landed selection holds");
  assert.equal(land(null, null), null, "a refused read lands nowhere honestly");
});

// ---------------------------------------------------------------------------
// PORCH-321 — the projects tab resolves past the loader and the +
// conversation CTA of record rides the ONE create write
// ---------------------------------------------------------------------------

// ac-3's probe settled the mechanism: the GET /agent/me/torch/projects read
// returns 200 { projects: [] } on the live shape (Torch's rows are honest
// zeros — the machinery-filed family is empty, never pending), and the
// pre-fix loading formula (rows.length === 0 && !error) conflated that
// settled zero with an in-flight read — the indefinite loader. The settled
// state carries `loaded` explicitly; a refusal settles the same way with
// its error copy.
test("ac-1 loader law: the panel read settles past an honest empty and past a refusal alike — the indefinite-loader state is retired", async () => {
  const settled = [];
  await surfaces.loadInto((s) => settled.push(s), async () => ({ projects: [] }), (r) => r?.projects);
  assert.deepEqual(settled[0], { rows: [], error: "", loaded: true },
    "a 200 honest zero is a settled read, never still-loading");

  const refused = [];
  await surfaces.loadInto((s) => refused.push(s), async () => { throw new Error("The hub refused that read."); }, (r) => r?.projects);
  assert.deepEqual(refused[0], { rows: [], error: "The hub refused that read.", loaded: true },
    "a refused read settles with its earned copy, never a loader");
});

// The surface render past settle: the projects tab (the default panel)
// renders its real content — the honest empty copy on a zero store, the
// machinery-filed section on a filed one — and the loading row never holds.
test("ac-1: the settled projects tab renders real content — a genuine zero renders the honest copy, a filed row renders its section; no loader holds", () => {
  const settled = { ...initial, projects: { rows: [], error: "", loaded: true }, jobs: { rows: [], error: "", loaded: true } };
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: settled });
  assert.match(html, /projects-empty/, "the genuine zero renders its honest copy");
  assert.doesNotMatch(html, /projects-loading/, "no indefinite loader holds on a settled empty");

  const filed = { ...initial, projects: { rows: [{ id: "proj_torch", name: "Setup notes", conversationIds: [], conversations: [] }], error: "", loaded: true } };
  const filedHtml = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: filed });
  assert.match(filedHtml, /projects-project-row/, "a machinery-filed project renders its section");
  assert.match(filedHtml, /Setup notes/, "the filed row renders with its name");
  assert.doesNotMatch(filedHtml, /projects-loading/);
});

// ac-2: the + conversation CTA of record (top of General, per-project
// sections) renders from the surface's projects wiring since it now passes
// onStartConversation — the wiring renders only for a function, so the CTA
// on the panel proves the affordance of record is carried from torch:hub.
// (The section-body render is one wiring for both placements: the
// per-project CTA renders when its section opens — the shipped
// minimize-by-default law keeps it absent from this entry render.)
// PORCH-319 user-testing failure (Dec 31): the standing Torch page crashed
// with "r.find is not a function" inside the consumed member stream — the
// torch topics read rode the panel family's settled { rows, error, loaded }
// wrapper straight into MessageList's `topics` prop, whose group-header
// title resolver called topics.find(...) behind a bare truthiness guard.
// This renders the exact consumed component at the exact crash shape; the
// array keyset of record resolves the hub-side title.
test("the standing interface's topic store reaches the member stream as the topic-row array — a non-array keyset never crashes the render", () => {
  const entries = [{ entry: { id: "e1", role: "user", text: "How is the hub?", at: "2026-12-23T00:00:00.000Z", topic: "Setup notes" } }];
  const conversation = { id: "s1", entries, hasMore: false };
  const props = { agent: { name: "Torch" }, conversation };
  const settled = { rows: [{ id: "t1", topic: "Setup notes", title: "Setup notes" }], error: "", loaded: true };
  // The pre-fix leak shape: the panel wrapper where the row array belongs.
  const wrapperHtml = render(surfaces.MessageList, { ...props, topics: settled });
  assert.match(wrapperHtml, /message-list-content/, "the stream renders — a non-array keyset resolves to nothing, never a crash");
  assert.doesNotMatch(wrapperHtml, /r\.find/, "no machinery text leaks into the DOM");
  // The keyset of record: the array resolves the group's hub-side title.
  const html = render(surfaces.MessageList, { ...props, topics: settled.rows });
  assert.match(html, /Setup notes/, "the group header resolves its topic title from the topics store");
});

test("ac-2: the + conversation affordance of record renders on the torch projects panel", () => {
  const seated = { ...initial, projects: { rows: [{ id: "proj_torch", name: "Setup notes", conversationIds: [], conversations: [] }], error: "", loaded: true } };
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: seated });
  assert.match(html, /projects-unfiled-add-cta/, "the General + conversation CTA renders at the top of General");
  assert.match(html, /projects-project-toggle/, "the machinery-filed project section renders beside it");
});

// ac-2: the CTA's write path — the torch hook's create rides the ONE
// conversation create write (actions.startTorchConversation, the POST
// /agent/me/torch/conversations family), never a parallel path. The probe
// component composes the real hook and fires the exact wiring the + CTA
// calls; the fake actions record the ride.
test("ac-2: the CTA wiring rides the ONE create write and opens the landed conversation", async () => {
  const calls = { create: [], entries: [] };
  const fakeActions = {
    startTorchConversation: async (label) => {
      calls.create.push(label);
      return { agent: { name: "Torch" }, conversation: { id: "s-new", label: null, createdAt: "2026-12-27T00:00:00.000Z", updatedAt: "2026-12-27T00:00:00.000Z" } };
    },
    loadTorchEntries: async (sid) => { calls.entries.push(sid); return { session: { id: sid, label: null }, entries: [], hasMore: false, topics: [] }; },
  };
  let torch = null;
  function Probe() {
    torch = surfaces.useTorchConversation({ actions: fakeActions, url: "https://hub.family", getAuth: () => ({}) });
    return null;
  }
  renderToString(React.createElement(Probe));
  assert.ok(torch, "the real torch hook composes");
  const row = await torch.startConversation(null);
  assert.deepEqual(calls.create, [null], "the create write fired once with no label");
  assert.equal(row?.id, "s-new", "the landed row rides back");
  assert.deepEqual(calls.entries, ["s-new"], "the fresh conversation opens into its context per the entry law");
  assert.equal(torch.paneError, "", "a landed creation is silent of errors");
});
