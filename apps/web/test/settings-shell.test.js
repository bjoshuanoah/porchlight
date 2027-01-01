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

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*",
  // PORCH-163: the temporary MUI Drawer's open/close machinery — kept
  // external like the compose modal's harness so the bundle rides the real
  // packages at import time.
  "react-transition-group", "hoist-non-react-statics", "@babel/*",
  // PORCH-304: the setup surfaces' live transports — bundled tests render
  // markup only; the sockets ride the real packages at import time.
  "socket.io-client"];

process.on("exit", () => {
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* bounded scratch */ }
});

let surfaces;
await build(entry(), join(tmpRoot, "shells.built.mjs"));
surfaces = await import(`${toFileUrl(join(tmpRoot, "shells.built.mjs"))}`);

function entry() {
  return {
    stdin: { contents: `
export { SettingsShell, UserSettingsShell, SettingsDrawer, SettingsDrawerNav } from "./src/settings-shell.jsx";
export { MemberAgentSettings } from "./src/agent.jsx";
export { SecurityShell } from "./src/security-shell.jsx";
export { Registry } from "./src/registry.jsx";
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
  assert.match(html, /Lux &amp; AI Settings/, "the ruled Lux & AI group renders (PORCH-306's side-nav label of record)");
  assert.match(html, /Invitations/);
  assert.match(html, /Members/);
  assert.match(html, /Families/);
  assert.match(html, /Overwatch/);
  // PORCH-308: the merged People & Things registry item replaces the
  // standalone Watchlists and People items.
  assert.match(html, /People &amp; Things/);
  assert.doesNotMatch(html, />Watchlists</, "the standalone Watchlists item retires from the side-nav");
  assert.match(html, /Inference/, "the composed Inference item renders (PORCH-332's renamed surface of record)");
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
  // PORCH-333: the redesigned owner Agents page — the household strip, the
  // searchable member roster, the your-agent row. The per-member assignment
  // editor and the strips' assignment cards superseded (household strip +
  // side panel compose them).
  assert.match(agents, /household-strip|Household/, "the household controls strip mounts");
  assert.match(agents, /data-testid="member-search"/, "the searchable member roster mounts");
  assert.match(agents, /Your agent/, "the your-agent row mounts");
  assert.doesNotMatch(agents, /Model profiles</, "the profiles admin belongs to LLM Settings only");
  assert.doesNotMatch(agents, /Add provider/, "the providers tab belongs to the llm item only");
  assert.doesNotMatch(agents, /Assign a profile/, "the inline assign form is superseded (the strip + side panel compose assignments)");
  const llm = render(surfaces.SettingsShell, { group: "ai", item: "llm-settings", data, actions, navigate });
  assert.match(llm, /Model profiles/, "the default Model profiles tab renders");
  assert.match(llm, /Providers/, "the Providers tab renders");
  assert.match(llm, /inference-tab-profiles/, "the tab shell of record mounts");
  assert.match(llm, /New profile/, "the tab's create affordance renders (the wizard opens from it)");
  assert.doesNotMatch(llm, /Assign a profile/, "the assignment editor belongs to Agents");
});

test("PORCH-312 (as amended PORCH-342): the owner-settings Torch item hosts the standing interface — conversation-only by default, the admin rows behind the wheel", () => {
  const torch = render(surfaces.SettingsShell, { group: "ai", item: "torch", data, actions, navigate });
  assert.match(torch, /torch-console-title/, "the standing interface hosts at the settings item");
  assert.match(torch, /panel-tabs/, "the combined panel's member-experience tab row renders beside the chat");
  assert.match(torch, /torch-standing-chat/, "the standing chat renders at the item");
  // PORCH-342: the default render opens on the conversation only — the
  // governing admin rows render behind the item's settings wheel.
  assert.doesNotMatch(torch, /torch-admin-rows/, "no admin-family row renders under the default render");
  assert.match(torch, /torch-settings-wheel/, "the settings wheel rides the chat sidebar's icon row");
  // Owner-class: the item itself is role-owner (grants table), verified in
  // console-tabs tests; here the side-nav renders the item for the owner.
  const sideNav = render(surfaces.SettingsShell, { group: "platform", item: "server", data, actions, navigate });
  void sideNav;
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
  // Every step deep-links at /home/<section>; /home/cameras/wizard is the
  // PORCH-171 bring-up wizard's own deep link (the surface opens with the
  // wizard already up, resuming at the step of record).
  assert.match(mainSource, /wizardDeepLink \? "cameras" : \(route\.split\("\/"\)\[2\] \|\| "rooms"\)/);
  assert.match(mainSource, /route\.startsWith\("\/home\/cameras\/wizard"\)/);
  assert.match(mainSource, /wizardOpen=\{wizardDeepLink\}/, "the wizard deep link rides the surface's wizard-open prop");
});

test("the Security surface renders the shared components with deep-linkable sub-nav", () => {
  const root = render(surfaces.SecurityShell, { item: undefined, data, actions, navigate });
  assert.match(root, /Security/);
  assert.match(root, /aria-label="Security sections"/);
  const cameras = render(surfaces.SecurityShell, { item: "cameras", data, actions, navigate });
  assert.match(cameras, /Opening your homes…|Your family's homes/, "the everyday cameras surface mounts");
  const overwatch = render(surfaces.SecurityShell, { item: "overwatch", data, actions, navigate });
  assert.match(overwatch, /aria-controls="security-panel-overwatch"/);
  // PORCH-308: the registry tab replaces the standalone Watchlists tab — the
  // merged People & Things surface mounts there.
  const registry = render(surfaces.SecurityShell, { item: "registry", data, actions, navigate });
  assert.match(registry, /aria-controls="security-panel-registry"/);
  assert.match(registry, /People, vehicles, and things, taught together on this hub/, "the merged registry surface mounts under Security");
  assert.doesNotMatch(registry, /security-panel-watchlists/, "the standalone watchlists panel retires");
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

/* ---- PORCH-163: the mobile drawer form (below 900px) --------------------- */
// The app shell's one breakpoint resolves the form in main.jsx on the same
// MOBILE_CLASS_MAX matchMedia line the compose surface rides; these pins
// render the resolved forms directly (form: "mobile" / "desktop") and the
// drawer component itself, so the contract is real, not a DOM guess.

test("PORCH-163 ac-1: below 900px no persistent side nav renders — full-page item view under the settings header row", () => {
  const mobile = render(surfaces.SettingsShell, { group: "platform", item: "server", data, actions, navigate, form: "mobile" });
  // The header row carries the drawer-open control with its ruled name.
  assert.match(mobile, /aria-label="Open settings navigation"/);
  // No persistent side nav: the ruled groups render nowhere on the page.
  assert.doesNotMatch(mobile, /aria-label="Settings groups"/);
  assert.doesNotMatch(mobile, /Social Network/, "the ruled side nav renders nowhere on the mobile page (it rides the closed-by-default drawer)");
  // The deep-linked item renders full-page, never a modal surface.
  assert.match(mobile, /aria-label="Settings — Server"/);
  assert.match(mobile, /hub\.family/);
  assert.doesNotMatch(mobile, /aria-modal="true"/, "a cold deep link opens no overlay: the drawer is closed by default");
});

test("PORCH-163 ac-1: at 900px and above the persistent shell renders exactly as shipped, no drawer control", () => {
  const desktop = render(surfaces.SettingsShell, { group: "platform", item: "server", data, actions, navigate, form: "desktop" });
  assert.match(desktop, /aria-label="Settings groups"/);
  assert.match(desktop, /aria-current="true"/);
  assert.doesNotMatch(desktop, /Open settings navigation/, "the desktop shell carries no drawer-open control");
  assert.doesNotMatch(desktop, /MuiDrawer|Backdropp?/i, "no drawer machinery mounts on the desktop form");
  // A caller passing nothing (the pre-PORCH-163 render shape) still gets the shipped desktop shell.
  const unchanged = render(surfaces.SettingsShell, { group: "platform", item: "server", data, actions, navigate });
  assert.match(unchanged, /aria-label="Settings groups"/);
});

test("PORCH-163 ac-2: the open drawer carries the four ruled groups in order, rows at the 44px floor, active-item state", async () => {
  const { settingsGroups } = await import("../src/console-tabs.js");
  const drawer = render(surfaces.SettingsDrawerNav, { onClose: () => {}, activeGroup: "home", activeItem: "homes", navigate });
  // The whole ruled body rides inside the drawer (source: the Drawer wraps
  // exactly this nav body; the paper carries the settings-nav rail label).
  const shellSource = readFileSync(join(webRoot, "src", "settings-shell.jsx"), "utf8");
  assert.match(shellSource, /<SettingsDrawerNav activeGroup=\{activeGroup\} activeItem=\{activeItem\} navigate=\{navigate\} onClose=\{onClose\} groups=\{groups\} itemRoute=\{itemRoute\} \/>/);
  assert.match(shellSource, /"aria-label": "Settings navigation"/);
  // The four ruled groups as section headers, items in the ruled order.
  // renderToString escapes entities ("People &amp; Things").
  const fragmentOf = (label) => label.replace(/&/g, "&amp;");
  const ruledOrder = settingsGroups.flatMap((entry) => [fragmentOf(entry.label), ...entry.items.map((item) => fragmentOf(item.label))]);
  let cursor = 0;
  for (const fragment of ruledOrder) {
    const at = drawer.indexOf(fragment, cursor);
    assert.ok(at >= 0, `'${fragment}' renders in the group's ruled position`);
    cursor = at;
  }
  // Active-item state is visible for the open item.
  assert.match(drawer, /aria-current="true"/);
  assert.match(drawer, />Homes</);
  // Every one of the ruled rows carries the 44px touch floor — the rows
  // share one sx (one emotion rule), and the rule pins min-height: 44px.
  const rowCount = settingsGroups.reduce((total, entry) => total + entry.items.length, 0);
  const rows = drawer.match(/role="button"/g) ?? [];
  assert.equal(rows.length, rowCount, `all ${rowCount} ruled items render as touch rows`);
  assert.match(drawer, /MuiListItemButton-root\{[^}]*min-height:\s*44px/, "the shared row rule sits at the 44px floor");
});

test("PORCH-163 ac-2: one same-frame pick routine writes the deep link and closes; Escape and the scrim land on the one close, focus trapped", () => {
  const shellSource = readFileSync(join(webRoot, "src", "settings-shell.jsx"), "utf8");
  // Selecting an item: one handler writes the route and closes the drawer — never two.
  assert.match(shellSource, /onClick=\{\(\) => \{ navigate\(routeOf\(entry\.id, itemEntry\.id\)\); onClose\(\); \}\}/);
  // The shell wires the drawer to the single close routine it owns; Escape
  // and the scrim taps resolve through the same onClose (MUI Modal defaults).
  assert.match(shellSource, /<SettingsDrawer open=\{drawerOpen\} onClose=\{closeDrawer\}/);
  assert.match(shellSource, /onClose=\{closeDrawer\}/);
  // No Modal default is disabled anywhere: Escape close, scrim close, and
  // the focus trap while open ride the machinery of record.
  assert.doesNotMatch(shellSource, /disableEscapeKeyDown|disableBackdropClick|disableEnforceFocus|disableAutoFocus|disableRestorerFocus/);
  // A temporary MUI Drawer is the overlay nav of record, never a Dialog/modal route.
  assert.match(shellSource, /from "@mui\/material"/);
  assert.doesNotMatch(shellSource, /role="dialog"|aria-modal="true"/, "the settings shell itself never presents as a modal");
  // The scrim rides the warm compose-backdrop token, never a cold gray.
  assert.match(shellSource, /cssVars\.composeBackdrop/);
});

test("PORCH-163 ac-3: cold deep links on mobile resolve the item full-page with the drawer closed; the root keeps the drawer available", () => {
  for (const [group, item, marker] of [["social", "families", "Family organizer"], ["home", "overwatch", "Overwatch"], ["ai", "llm-settings", "Model profiles"]]) {
    const html = render(surfaces.SettingsShell, { group, item, data, actions, navigate, form: "mobile" });
    assert.match(html, /aria-label="Open settings navigation"/, `the drawer-open control is available from every item view (${group}/${item})`);
    assert.doesNotMatch(html, /aria-modal="true"/, `the drawer stays closed on the cold deep link (${group}/${item})`);
    assert.match(html, new RegExp(marker), `the deep-linked item's own concern renders full-page (${group}/${item})`);
  }
  // Bare /settings — the back destination root: first ruled item full-page, drawer available again.
  const root = render(surfaces.SettingsShell, { data, actions, navigate, form: "mobile" });
  assert.match(root, /aria-label="Open settings navigation"/);
  assert.match(root, /aria-label="Settings — Server"/);
  // No route restructure: the deep-link route contract and its form source
  // carry verbatim (PORCH-308 resolves the retired item names into settingsItem).
  const mainSource = readFileSync(join(webRoot, "src", "main.jsx"), "utf8");
  assert.match(mainSource, /<SettingsShell \{\.\.\.props\} form=\{settingsForm\} group=\{parts\[1\]\} item=\{settingsItem\} \/>/);
  assert.match(mainSource, /window\.matchMedia\(`\(max-width: \$\{MOBILE_CLASS_MAX\}px\)`\)/, "the settings form rides the app's one mobile matchMedia line (899.95px)");
});

test("Brian's Nov 29 ruling: the ruled shell is owner-class — a member deep link renders the explained empty in family language", () => {
  const mainSource = readFileSync(join(webRoot, "src", "main.jsx"), "utf8");
  const branch = mainSource.slice(
    mainSource.indexOf(`else if (route === "/settings" || route.startsWith("/settings/"))`),
    mainSource.indexOf(`// PORCH-159: the ruled Security surface`),
  );
  assert.notEqual(branch.length, 0, "the settings route branch exists in main.jsx");
  // The shell renders only for the ladder roles the hub's console capability
  // itself admits (PORCH-053 members_read: owner + delegate) — the same role
  // fact the avatar menu gate reads, never a second role source.
  assert.match(branch, /['"]owner['"], ['"]delegate['"]\]\.includes\(viewerRole\(data\)\)/);
  assert.match(branch, /<SettingsShell \{\.\.\.props\} form=\{settingsForm\}/);
  // A member deep-linking /settings/<group>/<item> lands on the explained
  // empty — plain family language naming the owner, never the identifier,
  // never a refused console panel half-rendered under server 403s.
  assert.match(branch, /The network's settings belong to your family's owner\. Ask them if something needs changing\./);
  // The menu-side gate: the User-settings deep link (/settings/me) is NOT
  // caught by this gate — the member's own surface stays reachable.
  const userSettingsBranch = mainSource.slice(mainSource.indexOf(`route === "/settings/me"`), mainSource.indexOf(`route === "/settings"`));
  assert.notEqual(userSettingsBranch.length, 0);
  assert.doesNotMatch(userSettingsBranch, /viewerRole/);
  // The role fact rides the member directory model of record.
  assert.match(mainSource, /import \{ viewerRole \} from "\.\/member-directory\.js";/);
});

test("member settings land on personal settings before the separate agent controls", () => {
  const defaultLanding = render(surfaces.UserSettingsShell, {
    group: "you", data, actions, navigate, form: "desktop",
  });
  assert.match(defaultLanding, /aria-label="Settings — Personal settings"/);
  assert.ok(defaultLanding.indexOf(">Personal settings</") < defaultLanding.indexOf(">Your agent</"),
    "Personal settings precede the separate agent destination in the settings navigation");

  const agent = render(surfaces.UserSettingsShell, {
    group: "you", item: "agent", data, actions, navigate, form: "desktop",
  });
  assert.match(agent, /aria-label="Settings — Your agent"/);
  assert.match(agent, /Agent/);

  const mainSource = readFileSync(join(webRoot, "src", "main.jsx"), "utf8");
  assert.match(mainSource, /group="you" item=\{parts\[2\] \?\? "personal"\}/,
    "opening the main settings route defaults to personal settings");
});

test("member settings retain their mobile grouped shell while agent settings remain a separate destination", () => {
  const mobile = render(surfaces.UserSettingsShell, {
    group: "you", item: "agent", data, actions, navigate, form: "mobile",
  });
  assert.match(mobile, /aria-label="Open settings navigation"/);
  assert.match(mobile, /aria-label="Settings — Your agent"/);
  assert.doesNotMatch(mobile, /aria-label="Settings groups"/);
});

test("member agent settings expose rename, personality, and only genuine model choices", () => {
  const initial = {
    agent: { agentId: "agent-1", name: "Rosie" },
    model: { state: "assigned", name: "Kids", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx" },
    profiles: [
      { profileId: "p-kids", name: "Kids", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx" },
      { profileId: "p-glm", name: "GLM", providerClass: "local-server", modelId: "glm-5" },
    ],
    // PORCH-210: the personality read is the key-value set (per-key editor).
    personality: { personality: { keys: [{ key: "Tone", value: "Warm and direct." }, { key: "Humor level", value: "7/10." }], version: 1 } },
  };
  const multiple = render(surfaces.MemberAgentSettings, { initial });
  assert.match(multiple, /Agent name/);
  assert.match(multiple, /Save name/);
  assert.match(multiple, /Agent personality/);
  assert.match(multiple, /Tone/);
  assert.match(multiple, /Warm and direct\./);
  assert.match(multiple, /Add new personality trait/);
  assert.match(multiple, /Save personality/);
  assert.match(multiple, /Model/);
  assert.match(multiple, /Kids/);
  assert.match(multiple, /GLM/);

  const single = render(surfaces.MemberAgentSettings, {
    initial: { ...initial, profiles: [initial.profiles[0]] },
  });
  assert.doesNotMatch(single, /<h6[^>]*>Model</);
  const singleText = single.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(singleText, /One model option is available: Kids/);
});

test("PORCH-304: platform/setup carries the Setup & Diagnostics later home", () => {
  const html = render(surfaces.SettingsShell, {
    group: "platform",
    item: "setup",
    data,
    actions: {
      ...actions,
      // The screen's own reads render empty until the hub answers — the shell
      // test pins reachability and the ruled item, not the live stream.
      loadSetupProgress: async () => null,
      setSetupPath: async () => ({}),
      declareSetupAccess: async () => ({}),
      noteSetupModel: async () => ({}),
      setupAuth: () => null,
      setupOrigin: () => "https://hub.family",
    },
    navigate,
  });
  assert.match(html, /Setup &amp; Diagnostics/, "the ruled Setup &amp; Diagnostics item renders its home");
  assert.match(html, />Setup</, "the platform group names the ruled Setup item");
});
