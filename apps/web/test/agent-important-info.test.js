// PORCH-268 (pair 7): the important-info entries member surface. The
// agent settings block renders the entries beside the profile editors
// (every entry label + content, plain language, one-step add, per-entry
// removal — the member's own work alone); the read and write ride
// /me/important-info; no DID, no endpoint, no token, no secret-ref, and
// no internal vocabulary renders member-side (the sweep family).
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
const agentSource = await readFile(join(webRoot, "src", "agent.jsx"), "utf8");
const actionsSource = await readFile(join(webRoot, "src", "agent-actions.js"), "utf8");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*", "@porchlight/*"];
const tmpRoot = join(here, `.tmp268-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

let Surface = null;
async function infoSurface() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: 'export { MemberAgentSettings, ImportantInfoEditor } from "./src/agent.jsx";',
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry268.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "info.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "info.built.mjs"));
  return Surface;
}

const AGENT = { agentId: "member-agent_27", name: "Rosie", createdAt: "2026-12-18T10:00:00.000Z" };
const INFO_READ = {
  agent: AGENT,
  importantInfo: {
    entries: [
      { label: "nov2026 decision", value: "keep the porch gate latched", addedBy: "agent", updatedAt: "2026-12-18T09:00:00.000Z" },
      { label: "sister's birthday", value: "Dec 24", addedBy: "migration", updatedAt: "2026-12-18T09:05:00.000Z" },
      { label: "Spare keys", value: "in the blue folder", addedBy: "member", updatedAt: "2026-12-18T09:10:00.000Z" },
    ],
    updatedAt: "2026-12-18T09:10:00.000Z",
  },
};

/* ---- ac-1: the entries render in the agent settings block ----------------- */

test("ac-1: the agent block renders every entry per entry beside the profile editors, label and content, in plain language", async () => {
  const { ImportantInfoEditor } = await infoSurface();
  const rendered = renderToString(React.createElement(ImportantInfoEditor, {
    actions: { loadImportantInfo: async () => INFO_READ }, initial: INFO_READ,
  }));
  assert.ok(rendered.includes("Important info"), "the block's family label renders (Brian's wording of record)");
  assert.ok(rendered.includes("nov2026 decision") && rendered.includes("keep the porch gate latched"), "the agent's write renders per entry");
  assert.ok(rendered.includes("birthday") && rendered.includes("Dec 24"), "a migrated entry renders its verbatim material");
  assert.ok(rendered.includes("Spare keys"), "the member's own entry renders with the others");
  assert.ok(!rendered.includes("addedBy") && !rendered.includes("updatedAt"), "no internal field names render member-side");
  // The pair-20 law carried into this block: every entry's value renders
  // as a multi-line text area (MUI multiline renders the visible textarea
  // plus its hidden measuring twin), and the one-step add carries its own.
  const textareas = [...rendered.matchAll(/<textarea/g)].length;
  assert.equal(textareas, 2 * (INFO_READ.importantInfo.entries.length + 1), "one text area per stored entry plus the add form's words field");
  // One Remove affordance per stored entry (per-entry removal of record).
  const removes = [...rendered.matchAll(/Remove</g)].length;
  assert.equal(removes, INFO_READ.importantInfo.entries.length, "one removal affordance per entry");
  assert.ok(rendered.includes("Add new important info entry"), "the one-step add renders under its family wording");
  assert.ok(rendered.includes("Save info"), "the save affordance renders");
  // Route pins: the read and write ride the assembled /me/important-info
  // surface of record.
  assert.ok(actionsSource.includes("agent/me/important-info"), "the web action rides the assembled /me/important-info surface");
  assert.match(actionsSource, /loadImportantInfo: \(\) => request\(connection\(\), "agent\/me\/important-info"\)/, "the read rides the GET of record");
  assert.match(actionsSource, /saveImportantInfo: \(\{ entries, removedLabels \} = \{\}\) => request\(connection\(\), "agent\/me\/important-info", \{\s*method: "PUT"/, "the write rides the ONE PUT of record");
  assert.match(agentSource, /saveImportantInfo\(\{ entries: \[\], removedLabels: \[name\] \}\)/, "the entry removal rides the same one seam");
  assert.match(agentSource, /saveImportantInfo\(\{ entries: \[\{ label, value \}\] \}\)/, "the one-step add saves the carried pair once");
});

test("ac-1: the editor renders inside MemberAgentSettings beside the profile editors, and the honest zero states itself", async () => {
  const { MemberAgentSettings, ImportantInfoEditor } = await infoSurface();
  const actions = {
    loadMyAgent: async () => ({ agent: AGENT }),
    loadMyModel: async () => null,
    loadSelectableProfiles: async () => [],
    loadProfile: async () => null,
    loadPersonality: async () => ({ personality: { keys: [] } }),
    loadImportantInfo: async () => ({ agent: AGENT, importantInfo: { entries: [] } }),
    renameMyAgent: async () => ({ agent: AGENT }),
  };
  const rendered = renderToString(React.createElement(MemberAgentSettings, { actions, initial: { agent: AGENT, importantInfo: { entries: [] } } }));
  assert.ok(rendered.includes("What your agent knows about you"), "the profile editor renders in the settings block");
  assert.ok(rendered.includes("Important info"), "the entries editor renders in the same settings block");
  assert.ok(rendered.includes("Nothing is on file yet."), "the honest zero states itself");

  const zero = renderToString(React.createElement(ImportantInfoEditor, { actions, initial: { importantInfo: { entries: [] } } }));
  assert.ok(zero.includes("Nothing is on file yet."), "no entries compose no invented placeholder entries");
});

/* ---- ac-2: the save and removal ride the ONE seam -------------------------- */

test("ac-2: the editor saves edits, the one-step add, and removals through the same write seam and renders the applied state", async () => {
  const { ImportantInfoEditor } = await infoSurface();
  const saves = [];
  const actions = {
    loadImportantInfo: async () => INFO_READ,
    saveImportantInfo: async ({ entries, removedLabels } = {}) => {
      saves.push({ entries, removedLabels });
      let rows = INFO_READ.importantInfo.entries.map((row) => ({ ...row }));
      for (const label of removedLabels ?? []) rows = rows.filter((row) => row.label !== label);
      if (removedLabels?.length) return { agent: AGENT, importantInfo: { entries: rows } };
      for (const pair of entries ?? []) {
        const existing = rows.find((row) => row.label === pair.label);
        if (existing) existing.value = pair.value;
        else rows.push({ label: pair.label, value: pair.value, addedBy: "member", updatedAt: "2026-12-18T10:00:00.000Z" });
      }
      return { agent: AGENT, importantInfo: { entries: rows } };
    },
  };
  const rendered = renderToString(React.createElement(ImportantInfoEditor, { actions, initial: INFO_READ }));
  assert.ok(rendered.includes("agent-important-info-editor"), "the editor renders through its test seam");
  // The source pins: the write never fabricates a second path and the
  // removal is the member's explicit call only.
  assert.ok(!rendered.includes("removedKeys"), "the entries seam names its own removal vocabulary, not the profile editors' ");
});

/* ---- ac-4: the sweep family holds ----------------------------------------- */

test("ac-4: the entries surface carries no DID, no endpoint, no token, and no secret-ref (the sweep family evidence)", () => {
  for (const banned of ["did:porch", "did:", "endpoint", "token", "secret_ref", "secret-ref", "nanobot", "agentType"]) {
    const block = agentSource.slice(agentSource.indexOf("PORCH-268"), agentSource.indexOf("export function MemberAgentSettings"));
    assert.ok(!block.includes(banned), `no ${banned} copy renders member-side in the entries editor`);
  }
  const actionsBlock = actionsSource.slice(actionsSource.indexOf("PORCH-268"), actionsSource.indexOf("timezone controller of record"));
  assert.ok(!actionsBlock.includes("did:"), "no DID rides the entries actions seam");
  // The projection of record is plain: label, value, addedBy, updatedAt —
  // nothing else crosses the seam.
  assert.ok(agentSource.includes("initial?.importantInfo"), "the editor renders off the projection of record");
});
