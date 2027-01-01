// PORCH-211 (pair 9, the KVP conversion carrier): the user-profile member
// surface. The settings agent block's per-key editor renders and saves the
// KVP set (plain language only; the system keys render read-only); the
// timezone controller seeds from the browser at first view and saves to
// the member record; the agent's audited write announces itself in the
// pane the turn it happens (the brief conversation.notice); no DID, no
// internal vocabulary, and no word of record renders member-side (the
// sweep-family pins).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const src = async (file) => await readFile(join(webRoot, "src", file), "utf8");
const agentSource = await src("agent.jsx");
const listSource = await src("agent-chat-list.jsx");
const actionsSource = await src("agent-actions.js");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*", "@porchlight/*"];
const tmpRoot = join(here, `.tmp211-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function profileSurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: [
        'export { MemberAgentSettings, UserProfileEditor, TimezoneController } from "./src/agent.jsx";',
        'export { MessageList } from "./src/agent-chat-list.jsx";',
      ].join("\n"),
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "profile.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "profile.built.mjs"));
  return Surface;
}

const { applyConversationEvent, emptyConversationState, CONVERSATION_EVENT_TYPES } = await import("../src/agent-conversation.js");

const AGENT = { agentId: "member-agent_9", name: "Rosie", createdAt: "2026-12-01T10:00:00.000Z" };
const PROFILE_READ = {
  agent: AGENT,
  profile: {
    keys: [
      { key: "Interests", value: "Night walks and porch radios.", addedBy: "member", updatedAt: "2026-12-14T09:15:00.000Z" },
      { key: "Hobbies", value: "", addedBy: "member", updatedAt: "2026-12-14T09:15:00.000Z" },
      { key: "About me", value: "June Parker. Plain talk.", addedBy: "member", updatedAt: "2026-12-14T09:15:00.000Z" },
    ],
    updatedAt: "2026-12-14T09:15:00.000Z",
    system: [
      { key: "Name", value: "June Parker" },
      { key: "Timezone", value: "America/New_York" },
    ],
  },
};

/* ---- ac-2/ac-4: the settings agent block's per-key editor ----------------- */

test("ac-4: the agent block renders the profile per key with the system keys read-only, and saves through the ONE write of record", async () => {
  const { UserProfileEditor } = await profileSurface();
  const saves = [];
  const actions = {
    loadProfile: async () => PROFILE_READ,
    saveProfile: async ({ keys }) => {
      saves.push(keys);
      return { agent: { ...PROFILE_READ, profile: { ...PROFILE_READ.profile, updatedAt: "2026-12-14T10:00:00.000Z" } } };
    },
  };
  const rendered = renderToString(React.createElement(UserProfileEditor, {
    actions, agent: AGENT, busy: false, initial: PROFILE_READ, onSaved: () => {}, setError: () => {}, setBusy: () => {},
  }));
  assert.ok(rendered.includes("What your agent knows about you"), "the editor renders in the agent block");
  assert.ok(rendered.includes("Night walks and porch radios."), "the member's own words render verbatim");
  // The system keys render read-only from the settings of record.
  assert.ok(rendered.includes("Name — from your settings"), "the name system key renders from the settings of record");
  assert.ok(rendered.includes("Timezone — from your settings"), "the timezone system key renders from the settings of record");
  assert.ok(rendered.includes("June Parker"), "the settings-resolved name renders beside the stored keys");
  assert.ok(rendered.includes("Last saved"), "the profile's freshness renders");
  assert.ok(!rendered.includes("profileKeys") && !rendered.includes("profileUpdatedAt"), "no internal field names render member-side");
  // PORCH-221 (rulings 18–20): every editable value field renders as a
  // multi-line text area; the one-step add renders under the family
  // wording; the per-key removal affordance rides per editable key and
  // renders NOWHERE on the read-only system rows (the source pin — exactly
  // one Remove per stored key, none for Name/Timezone). MUI's multiline
  // field renders the visible textarea plus its hidden measuring twin.
  const textareas = [...rendered.matchAll(/<textarea/g)].length;
  // The read-only system rows (Name, Timezone) render as text areas too,
  // though nothing stores them in the profile.
  assert.equal(
    textareas,
    2 * (PROFILE_READ.profile.keys.length + 1 + PROFILE_READ.profile.system.length),
    "one text area per profile value display plus the add form's value field",
  );
  const removes = [...rendered.matchAll(/Remove</g)].length;
  assert.equal(removes, PROFILE_READ.profile.keys.length, "one remove affordance per editable key — the system keys render nowhere removable");
  assert.ok(rendered.includes("Add new profile detail"), "the one-step add affordance renders in family wording");
  assert.ok(!rendered.includes("Add a key") && !rendered.includes(">Add key<"), "the retired two-step add renders nowhere");
  // Source pins: the add saves the whole carried pair once and the removal
  // rides the same one seam via removedKeys (member-only hub-side).
  assert.ok(agentSource.includes("keys: [{ key: name, value }]"), "the one-step add saves the carried pair once");
  assert.match(agentSource, /saveProfile\(\{\s*keys:\s*\[\],\s*removedKeys:\s*\[name\]\s*\}\)/, "removal rides the one profile seam");
  assert.match(actionsSource, /removedKeys/, "the actions seam carries the member's removal");
  // Route pins: the save and read ride the assembled surfaces of record.
  assert.ok(actionsSource.includes("agent/me/profile"), "the web action rides the assembled /me/profile surface");
  assert.ok(!actionsSource.includes("agent/me/agent/description"), "the retired prose route carries nowhere");
  assert.ok(agentSource.includes("loadProfile"), "the editor rides the profile seam");
});

/* ---- ac-2: the timezone controller ---------------------------------------- */

test("ac-2: the timezone controller renders in user settings and rides the account record of record", async () => {
  const { TimezoneController } = await profileSurface();
  const saves = [];
  const actions = {
    loadMyAccount: async () => ({ did: "did:porch:alice", timezone: "America/New_York" }),
    saveTimezone: async (timezone) => {
      saves.push(timezone);
      return { did: "did:porch:alice", timezone };
    },
  };
  const rendered = renderToString(React.createElement(TimezoneController, {
    actions, busy: false, initial: { timezone: "America/New_York" }, setError: () => {}, setBusy: () => {},
  }));
  assert.ok(rendered.includes("Timezone"), "the timezone controller renders in the settings block");
  assert.ok(rendered.includes('value="America/New_York"'), "the saved timezone of record renders in the select");
  assert.ok(rendered.includes("Save timezone"), "the member's save affordance renders");
  assert.ok(rendered.includes("Your agent reads times in this zone."), "the copy names the zone the agent reads times in");
  assert.match(agentSource, /const seed = browserTimezone\(\)/, "the copy names the browser seed of record (the seed rides the source law)");
  assert.ok(actionsSource.includes("identity/account/timezone"), "the timezone save rides the member-record write of record");
  assert.ok(agentSource.includes("browserTimezone"), "the browser seed rides the detection of record");
});

/* ---- sweep: no DID, no internal vocabulary, no word of record ------------- */

test("the profile surface carries no DID, no internal vocabulary, and no word of record (source pins)", () => {
  for (const banned of ["user.md", "nanobot", "profileUpdatedAt"]) {
    assert.ok(!agentSource.split("PORCH-211")[0].includes(banned), `no ${banned} copy renders member-side`);
  }
  // The notice copy of record carries no identity strings — plain family copy.
  assert.ok(!JSON.stringify(listSource).match(/did:/), "no DID rides the pane renderer");
});

/* ---- the notice in the pane ------------------------------------------------ */

test("the conversation.notice vocabulary renders the brief in-conversation notice row the turn it happens", async () => {
  assert.ok(CONVERSATION_EVENT_TYPES.includes("conversation.notice"), "the notice rides the closed vocabulary");
  let state = emptyConversationState();
  state = { ...state, sessionId: "default", entries: [
    { entry: { id: "e1", role: "user", text: "I actually prefer plain talk.", topic: "general", at: "2026-12-14T10:00:00.000Z" } },
  ] };
  state = applyConversationEvent(state, { type: "conversation.notice", did: "did:porch:alice", session: null, notice: "profile-updated", text: "Your agent updated its profile of you — you can read and edit every key in Settings." });
  const noticeRow = state.entries.at(-1);
  assert.equal(noticeRow.entry.notice, true, "the notice is a pane row, never a store entry");
  assert.ok(noticeRow.entry.text.includes("profile of you"), "the brief notice copy renders");
  // Replays are idempotent (one notice, not two).
  const replayed = applyConversationEvent(state, { type: "conversation.notice", did: "did:porch:alice", session: null, notice: "profile-updated", text: "Your agent updated its profile of you — you can read and edit every key in Settings." });
  assert.equal(replayed.entries.length, state.entries.length, "a replayed notice never duplicates");

  const { MessageList } = await profileSurface();
  const conversation = { sessionId: "default", label: null, hasMore: false, pending: {}, pendingOrder: [], provenanceByTurn: {}, entries: state.entries };
  const pane = renderToString(React.createElement(MessageList, { agent: { name: "Rosie" }, conversation }));
  assert.ok(pane.includes("Your agent updated its profile of you"), "the notice renders in the conversation pane");
  assert.ok(pane.includes('data-testid="profile-notice"'), "the notice row carries its test seam");
});
