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
export { AssistantSetupPanel } from "./src/setup-paths.jsx";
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
  loadTorchConversations: async () => ({ conversations: [{ id: "s1", label: "Setup notes", createdAt: "2026-12-23T00:00:00.000Z", updatedAt: "2026-12-23T01:00:00.000Z" }] }),
  loadTorchEntries: async () => ({ entries: [{ id: "e1", role: "user", text: "How is the hub?", at: "2026-12-23T00:00:00.000Z" }] }),
  loadTorchProjects: async () => ({ projects: [] }),
  loadTorchWorkspaceTree: async () => ({ entries: [] }),
  loadTorchJobs: async () => ({ jobs: [], serverNow: "2026-12-23T12:00:00.000Z" }),
};

const initial = {
  status: { entity: { _id: "hub", name: "Torch", authority: "hub-admin" }, access: { role: "owner" } },
  grants: { rows: [{ memberId: "m_june", granted: true, grantedAt: null, name: "June" }], error: "" },
  assignments: { state: "unassigned", agentType: "hub-admin", detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default." },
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
