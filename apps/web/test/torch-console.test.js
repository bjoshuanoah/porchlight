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
export { TorchConsoleScreen, TorchChatPane, loadInto } from "./src/torch-console.jsx";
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

test("ac-1: the standing surface renders THE member agent experience at torch:hub scope, with the admin rows beside it", () => {
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  assert.match(html, /agent-chat-surface/, "the member surface component of record renders");
  // The member chat chrome (the pair-1 header composition) and the stream
  // list + composer (the stream laws) render — the member surface's own
  // components, not a bespoke Torch render class.
  assert.match(html, /chat-conversation-header/, "the member chat chrome renders");
  assert.match(html, /chat-agent-name/, "the identity area (the agent's own name) renders");
  assert.match(html, /message-list-scroll/, "the member stream list renders");
  assert.match(html, /chat-composer/, "the member composer renders");
  assert.match(html, /Torch/, "the surface carries Torch's own name");
  // The combined panel: the member-experience tab row (projects the
  // default-active tab) at torch scope.
  assert.match(html, /panel-tabs/);
  for (const key of ["projects", "conversations", "jobs", "workspace"]) {
    assert.match(html, new RegExp(`panel-tab-${key}`), `the combined panel carries the ${key} tab`);
  }
  assert.match(html, /panel-content-projects/, "projects is the surface's default active panel");
  // The admin rows render beside the experience.
  assert.match(html, /torch-admin-rows/);
  assert.match(html, /Entity state/, "the entity-state row renders");
  assert.match(html, /hub-admin/, "the entity state carries Torch's own authority class");
  assert.match(html, /torch-grant-list/, "the grant list renders beside the experience");
});

test("the model-profile assignment row renders the hub's explicit unassigned copy — never a silent default", () => {
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  assert.match(html, /Unassigned/, "the explicit unassigned state renders (the admin surface's own name)");
  assert.match(html, /No profile is assigned to this agent type\. The admin must assign one/, "the hub's own detail copy renders verbatim — never invented");
});

test("the chat-access grant list renders owner-managed flips with resolved names, never DIDs", () => {
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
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
  const html = render(surfaces.TorchConsoleScreen, {
    data: {}, actions, navigate: () => {},
    initial: { status: { refused: "Torch is the hub owner's admin agent. Only the owner — and the admin delegates the owner grants — can chat with it." } },
  });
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

// ---------------------------------------------------------------------------
// PORCH-318 — the assign affordance on the profile-assignment row
// ---------------------------------------------------------------------------

test("the assign affordance renders the profile store's rows as the only options — no provider, endpoint, or credential re-entry", () => {
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  assert.match(html, /torch-assignment-row-control/, "the shared assign control renders on the row");
  assert.match(html, /Hub GLM/, "the profile store's rows are the first-class options");
  assert.match(html, /Backup GLM/, "both profile rows render");
  assert.match(html, /\(withheld from members\)/, "a withheld-of-record row still renders for the admin's own assignment");
  assert.match(html, /Assign/, "the assign affordance is on the row itself");
  // Zero re-entry, measured: no provider-class select, no endpoint picker,
  // no credential entry anywhere in the rendered flow.
  assert.doesNotMatch(html, /Provider type|Service address|credential|API key/i);
});

test("Setup & Diagnostics renders the SAME shared assign control on its model-assignment row (two renderings, one write)", () => {
  const html = render(surfaces.SetupDiagnosticsScreen, { actions, navigate: () => {}, busy: false, seeds: { profiles: PROFILES, typeState: { state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." } } });
  assert.match(html, /setup-assignment-row/, "the model-assignment row renders");
  assert.match(html, /Hub GLM/, "the same profile store rows are the options");
  assert.match(html, /No profile is assigned to this agent type\. The admin must assign one/, "the explicit unassigned copy renders verbatim on this rendering too");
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
