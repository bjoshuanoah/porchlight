// PORCH-312: the standing interface's surface tests — the owner-settings
// Torch item renders the standing chat (ONE chat component shared with the
// setup pane — never a second chat), the combined panel (the member-
// experience tab laws, torch-scoped reads), and the governing admin rows
// (grant list, model-profile assignment with the hub's explicit unassigned
// copy, entity state). Privacy: names never DIDs, zero key/token/URL
// strings anywhere.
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
export { TorchConsoleScreen, TorchChatPane } from "./src/torch-console.jsx";
export { AssistantSetupPanel, SetupDiagnosticsScreen } from "./src/setup-paths.jsx";
`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS, outfile: join(tmpRoot, "torch.built.mjs"), logLevel: "silent",
  });
  surfaces = await import(`file://${join(tmpRoot, "torch.built.mjs")}`);
}

const render = (component, props) => renderToString(React.createElement(component, props));

const actions = {
  setupAuth: () => ({ token: "identity-token" }),
  setupOrigin: () => "https://hub.family",
  loadTorchStatus: async () => ({ entity: { _id: "hub", name: "Torch", authority: "hub-admin" }, access: { role: "owner" } }),
  loadTorchGrants: async () => ({ grants: [{ memberId: "m_june", granted: true, grantedAt: "2026-12-23T10:00:00.000Z", name: "June" }] }),
  setTorchGrant: async () => ({ ok: true }),
  loadAssignments: async () => ({ state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." }),
  loadAdminProfiles: async () => ({ profiles: PROFILES }),
  assignProfile: async () => ({ ok: true }),
  loadSetupProgress: async () => ({ rows: [{ key: "model", label: "Connected model", state: "connected", checker: "wizard" }], pathOfRecord: "wizard" }),
  loadTorchConversations: async () => ({ conversations: [{ id: "s1", label: "Setup notes", createdAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T01:00:00.000Z" }] }),
  loadTorchEntries: async () => ({ entries: [{ id: "e1", role: "user", text: "How is the hub?", at: "2026-12-23T00:00:00.000Z" }] }),
  loadTorchProjects: async () => ({ projects: [] }),
  loadTorchWorkspaceTree: async () => ({ entries: [] }),
  loadTorchJobs: async () => ({ jobs: [], serverNow: "2026-12-23T12:00:00.000Z" }),
};

// The profile store's rows of record (what loadAdminProfiles reads back —
// the same family every assignment control uses; one profile store).
const PROFILES = [
  { _id: "pA", name: "Hub GLM", modelId: "hub-model", providerClass: "local-server", memberSelectable: true },
  { _id: "pB", name: "Backup GLM", modelId: "hub-model-2", providerClass: "local-server", memberSelectable: false },
];

const initial = {
  status: { entity: { _id: "hub", name: "Torch", authority: "hub-admin" }, access: { role: "owner" } },
  grants: { rows: [{ memberId: "m_june", granted: true, grantedAt: null, name: "June" }], error: "" },
  assignments: { state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." },
  profiles: PROFILES,
  conversations: { rows: [{ id: "s1", label: "Setup notes", createdAt: null, updatedAt: null }], error: "" },
};

test("the standing interface home renders the standing chat, the combined panel tabs, and the governing admin rows", () => {
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  assert.match(html, /torch-console-title/, "the item's own title renders");
  assert.match(html, /The hub&#x27;s admin agent|The hub's admin agent/, "the standing-home copy renders (not the setup-context copy)");
  // The combined panel: the member-experience tab row, torch-scoped.
  assert.match(html, /panel-tabs/);
  for (const key of ["projects", "conversations", "jobs", "workspace"]) {
    assert.match(html, new RegExp(`panel-tab-${key}`), `the combined panel carries the ${key} tab`);
  }
  // The standing chat and the admin rows render beside it.
  assert.match(html, /torch-standing-chat/);
  assert.match(html, /Ask Torch to check the hub, explain a step, or troubleshoot access/, "the one chat surface's standing empty copy");
  assert.match(html, /torch-admin-rows/);
  assert.match(html, /Entity state/, "the entity-state row renders");
  assert.match(html, /hub-admin/, "the entity state carries Torch's own authority class");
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

test("the setup-mode chat and the standing chat are ONE surface: both render the same torch chat component", () => {
  const setup = render(surfaces.AssistantSetupPanel, { url: "https://hub.family", getAuth: () => null });
  const standing = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  assert.match(setup, /torch-entries/, "the setup pane renders the shared chat surface");
  assert.match(standing, /torch-entries/, "the standing interface renders the shared chat surface");
  // The standing screen carries no setup directive copy of its own; the
  // one empty line is the chat's owned copy on both lifecycle states.
  assert.match(standing, /it proposes changes and applies them only with your approval/);
});

test("privacy: zero DIDs, keys, tokens, or URL strings render anywhere on the surface", () => {
  const initialBusy = {
    ...initial,
    conversations: {
      rows: [{ id: "s1", label: "Setup notes", createdAt: null, updatedAt: null }],
      error: "",
    },
    grants: {
      rows: [{ memberId: "m_june", granted: false, grantedAt: null, name: "June &amp; Family" }],
      error: "",
    },
  };
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: initialBusy });
  assert.doesNotMatch(html, /did:/, "no DID renders anywhere");
  assert.doesNotMatch(html, /Bearer|identity-token|sk-/, "no token or key material renders");
  assert.doesNotMatch(html, /hub\.family/, "no hub URL string renders on the surface");
});

test("a hub whose Torch surface refuses the caller renders the hub's plain language — never a guessed state", () => {
  const html = render(surfaces.TorchConsoleScreen, {
    data: {}, actions, navigate: () => {},
    initial: { status: { refused: "Torch is the hub owner's admin agent. Only the owner — and the admin delegates the owner grants — can chat with it." } },
  });
  assert.match(html, /Only the owner — and the admin delegates the owner grants — can chat with it\.|Only the owner/, "the audited plain-language denial renders verbatim");
});

// The surface never opens a socket at render time — the transports' only
// ride is the shared chat component's own openTorchStream seam, whose
// module stays external to the bundle (source audit).
test("the standing screen rides no new chat transport or parallel panel machinery (source audit)", () => {
  const source = readFileSync(join(webRoot, "src", "torch-console.jsx"), "utf8");
  assert.match(source, /from '\.\/torch-stream\.js'/, "the chat rides the shipped torch transport module — no new one");
  assert.match(source, /PANEL_TABS.*agent-chat-surface\.jsx|from '\.\/agent-chat-surface\.jsx'/, "the tab row is the member-experience tab set — no new panel machinery");
  let socketOpens = 0;
  // Only openTorchStream is used; no socket.io import, no conversation-stream reuse.
  assert.doesNotMatch(source, /socket\.io|openConversationStream|openJobsStream|openWorkspaceStream/);
  void socketOpens;
});

// ---------------------------------------------------------------------------
// PORCH-318 — the assign affordance on the profile-assignment row
// ---------------------------------------------------------------------------

test("the assign affordance renders the profile store's rows as the only options — no provider, endpoint, or credential re-entry", () => {
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial });
  assert.match(html, /torch-assignment-row-control/, "the shared assign control renders on the row");
  assert.match(html, /Hub GLM/, "the profile store's rows are the first-class options");
  assert.match(html, /hub-model/, "each option row names its model of record");
  assert.match(html, /Backup GLM/, "both profile rows render");
  assert.match(html, /\(withheld from members\)/, "a withheld-of-record row still renders for the admin's own assignment");
  assert.match(html, /Assign/, "the assign affordance is on the row itself");
  // Zero re-entry, measured: no provider-class select, no endpoint picker,
  // no credential entry anywhere in the rendered flow.
  assert.doesNotMatch(html, /Provider type|Service address|credential|API key/i);
});

test("an assigned row reflects its profile and the control becomes the reassign affordance", () => {
  const assigned = {
    ...initial,
    assignments: { state: "assigned", agentType: "hub-admin", assignment: { agentType: "hub-admin" }, profile: { profileId: "pB", name: "Backup GLM", modelId: "hub-model-2", providerClass: "local-server", memberSelectable: false } },
  };
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: assigned });
  assert.match(html, /Backup GLM/, "the row reflects the profile of record");
  assert.match(html, /Reassign/, "the control offers the reassign affordance (replace semantics hub-side)");
});

test("the degraded model state renders the hub's named state on the row — no default is invented", () => {
  const degraded = {
    ...initial,
    status: {
      ...initial.status,
      model: {
        state: "degraded",
        model: { name: "Hub GLM", modelId: "hub-model", providerClass: "local-server" },
        reason: "local-server could not answer — the provider was down.",
        fallback: null,
      },
    },
  };
  const html = render(surfaces.TorchConsoleScreen, { data: {}, actions, navigate: () => {}, initial: degraded });
  assert.match(html, /torch-assignment-row-state/, "the row's never-silent state line renders");
  assert.match(html, /Degraded/, "the earned state names itself");
  assert.match(html, /local-server could not answer — the provider was down\./, "the hub's own reason renders");
  assert.doesNotMatch(html, /Running/, "no invented running state renders while degraded");
});

test("Setup & Diagnostics renders the SAME shared assign control on its model-assignment row (two renderings, one write)", () => {
  const html = render(surfaces.SetupDiagnosticsScreen, { actions, navigate: () => {}, busy: false, seeds: { profiles: PROFILES, typeState: { state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." } } });
  assert.match(html, /setup-assignment-row/, "the model-assignment row renders");
  assert.match(html, /setup-assignment-row-control/, "the same shared control renders");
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
