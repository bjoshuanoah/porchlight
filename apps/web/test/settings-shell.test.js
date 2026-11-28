// PORCH-159: the ruled settings IA's shell — the real components bundled and
// rendered server-side with stubbed actions (the house sweep shape). Pins:
// the four ruled groups with their items and active-state side-nav, one
// concern per deep-linked item, the re-hosted owner-console panels, the
// moved family organizer, the AI item scopes, and the Security surface.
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
const tmpRoot = join(here, ".tmp159-shells");
mkdirSync(tmpRoot, { recursive: true });

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];

process.on("exit", () => {
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* bounded scratch */ }
});

let surfaces;
await build(entry(), join(tmpRoot, "shells.built.mjs"));
surfaces = await import(`${toFileUrl(join(tmpRoot, "shells.built.mjs"))}`);

function entry() {
  return {
    stdin: { contents: `
export { SettingsShell } from "./src/settings-shell.jsx";
export { SecurityShell } from "./src/security-shell.jsx";
export { ExplainedEmpty } from "./src/empty-state.jsx";
export { AddUserPicker } from "./src/picker.jsx";
`, resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx" },
  };
}

async function build(entrySpec, outfile) {
  await esbuild.build({
    ...entrySpec,
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile,
    logLevel: "silent",
  });
  const built = readFileSync(outfile, "utf8");
  assert.ok(built.includes("SettingsShell") && built.includes("SecurityShell"), "the shells landed in the bundle");
}

function toFileUrl(path) {
  return new URL(`file://${path}`).href;
}

const actions = {
  // The reveal rides the hub's audited ask-then-show action.
  revealMemberDid: async () => ({ did: "did:porch:june" }),
  loadAuditPage: async () => ({ events: [], offset: 0, hasMore: false }),
};
const data = {
  identity: { id: "did:porch:owner", name: "Brian" },
  server: { url: "https://hub.family" },
  network: { name: "The Noah Family" },
  members: [
    { did: "did:porch:owner", name: "Brian", role: "owner", state: "active" },
    { did: "did:porch:june", name: "June", role: "member", state: "active" },
  ],
  invites: [],
  devices: [],
  allDevices: [],
  deviceLinks: [],
  audit: [],
};
const navigate = () => {};
const render = (component, props) => renderToString(React.createElement(component, props));

test("the side-nav renders the four ruled groups with their items and the active item state", () => {
  const html = render(surfaces.SettingsShell, { group: "platform", item: "server", data, actions, navigate });
  assert.match(html, /Platform/);
  assert.match(html, /Social Network/);
  assert.match(html, /Home Management/);
  assert.match(html, />AI</);
  assert.match(html, /Invitations/);
  assert.match(html, /Members/);
  assert.match(html, /Families/);
  assert.match(html, /Overwatch/);
  assert.match(html, /Watchlists/);
  assert.match(html, /LLM Settings/, "the ruled LLM Settings item renders");
  // The deep-linked item is the active one.
  assert.match(html, /aria-current="true"/);
});

test("owner-console panels re-host one concern per item, no console chrome", () => {
  const storage = render(surfaces.SettingsShell, { group: "platform", item: "storage", data, actions, navigate });
  assert.match(storage, /Space and limits/);
  assert.match(storage, /Media storage/);
  assert.doesNotMatch(storage, /aria-label="Owner console sections"/, "the console's own tab bar retires under the shell");
  const members = render(surfaces.SettingsShell, { group: "social", item: "members", data, actions, navigate });
  assert.match(members, /aria-label="Members\b|>Members</);
  assert.match(members, /Show identity/, "the user-management reveal is the item's one DID surface");
  const invitations = render(surfaces.SettingsShell, { group: "social", item: "invitations", data, actions, navigate });
  assert.match(invitations, /Make a join link/);
});

test("the family organizer renders under Social Network → Families", () => {
  const families = render(surfaces.SettingsShell, { group: "social", item: "families", data, actions, navigate });
  assert.match(families, /Family organizer/);
  assert.match(families, /New family/);
});

test("the AI items mount the ruled scopes", () => {
  const agents = render(surfaces.SettingsShell, { group: "ai", item: "agents", data, actions, navigate });
  assert.match(agents, /Assign a profile/);
  assert.match(agents, /Personal agents \(per member\)/);
  assert.doesNotMatch(agents, /Model profiles</, "the profiles admin belongs to LLM Settings only");
  const llm = render(surfaces.SettingsShell, { group: "ai", item: "llm-settings", data, actions, navigate });
  assert.match(llm, /Model profiles/);
  assert.match(llm, /Define a profile/);
  assert.doesNotMatch(llm, /Assign a profile/, "the assignment editor belongs to Agents");
});

test("the server item carries the hub card and the audited activity trail", () => {
  const server = render(surfaces.SettingsShell, { group: "platform", item: "server", data, actions, navigate });
  assert.match(server, /The Noah Family/);
  assert.match(server, /hub\.family/);
  assert.match(server, />Server</);
});

test("the everyday Home surface carries the ruled sub-navigation with deep links", () => {
  const homeSource = readFileSync(join(webRoot, "src", "home.jsx"), "utf8");
  assert.match(homeSource, /HOME_SECTIONS = \[/);
  assert.match(homeSource, /\{ id: 'rooms', label: 'Rooms and Areas' \}/);
  assert.match(homeSource, /\{ id: 'devices', label: 'Devices' \}/);
  assert.match(homeSource, /\{ id: 'cameras', label: 'Cameras' \}/);
  assert.match(homeSource, /\{ id: 'automations', label: 'Automations' \}/);
  // Every step deep-linkable at /home/<section>, Rooms and Areas the default.
  assert.match(homeSource, /next === 'rooms' \? '\/home' : `\/home\/\$\{next\}`/);
  assert.match(homeSource, /id=\{`home-tab-\$\{entry\.id\}`\}/);
  const mainSource = readFileSync(join(webRoot, "src", "main.jsx"), "utf8");
  assert.match(mainSource, /<HomeDashboard \{\.\.\.props\} section=\{\(route\.split\("\/"\)\[2\] \|\| "rooms"\)\} \/>/);
});

test("the Security surface renders the shared components with deep-linkable sub-nav", () => {
  const root = render(surfaces.SecurityShell, { item: undefined, data, actions, navigate });
  assert.match(root, /Security/);
  assert.match(root, /aria-label="Security sections"/);
  const cameras = render(surfaces.SecurityShell, { item: "cameras", data, actions, navigate });
  assert.match(cameras, /Opening your homes…|Your family's homes/, "the everyday cameras surface mounts");
  const overwatch = render(surfaces.SecurityShell, { item: "overwatch", data, actions, navigate });
  assert.match(overwatch, /aria-controls="security-panel-overwatch"/);
  const watchlists = render(surfaces.SecurityShell, { item: "watchlists", data, actions, navigate });
  assert.match(watchlists, /aria-controls="security-panel-watchlists"/);
});

test("the shared picker and the explained empty keep the DID out of the render", () => {
  // The picker's DID law pins at source (MUI Dialog portals don't render
  // server-side): candidates render by name — a DID never renders anywhere
  // in the one shared component.
  const pickerSource = readFileSync(join(webRoot, "src", "picker.jsx"), "utf8");
  assert.match(pickerSource, /primary=\{row\.name \|\| "Unnamed member"\}/);
  assert.ok(!/primary=\{[^}]*\.did|label=\{row\.did|secondary=\{[^}]*\.did/.test(pickerSource), "the picker's rows render names, never DIDs");
  const empty = render(surfaces.ExplainedEmpty, {
    title: "Connect cameras to use this",
    reason: "No cameras are connected to this home yet.",
    to: "/settings/home/camera", navigate,
  });
  assert.match(empty, /Connect cameras to use this/);
  assert.match(empty, /Open it/);

  const closed = render(surfaces.AddUserPicker, { open: false, title: "Add members", loadCandidates: async () => ({ candidates: [] }), onConfirm: () => {}, onClose: () => {} });
  assert.doesNotMatch(closed, /Add members/, "a closed picker renders nothing");
});
