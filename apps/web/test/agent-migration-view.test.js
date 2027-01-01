// PORCH-258: the migration view — the roster row's clickable migration
// state opens the full status of record for that member's agent: what
// landed (runtime, session mapping, topics with titles and summaries,
// entries, converted profile keys, skills, the credential honest zero),
// the class-by-class failure handling with its resolution path, the
// rejection checklist diagnostic, and the flagged-item ledger. The DOM
// sweeps are the privacy evidence: the view carries no endpoint, key,
// token, or DID strings, and hub-side classes never render re-zip advice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import { familyVocabularyOk } from "../src/engine-model.js";
import { MIGRATION_RESOLUTION, failureClassFor } from "../src/agent-migration-model.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const viewSource = await readFile(join(webRoot, "src/agent-migration-view.jsx"), "utf8");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp258-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });

let View = null;
async function viewSurface() {
  if (View) return View;
  await build({
    stdin: { contents: 'export { MigrationViewContent, WhatLanded, RejectionChecklist } from "./src/agent-migration-view.jsx";', resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx" },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "view.built.mjs"), logLevel: "silent",
  });
  View = await import(join(tmpRoot, "view.built.mjs"));
  return View;
}
const render = async (props) => {
  const html = renderToString(React.createElement((await viewSurface()).MigrationViewContent, props));
  return html.replaceAll("<!-- -->", "");
};

/* ---- fixtures of record -------------------------------------------------- */

// A completed Pepper-class migration, exactly the shape the view seam
// returns (the detail record rides the row additively).
const MIGRATED_ROW = {
  id: "agmig_one",
  memberId: "did:porchlight:member",
  exportId: "workspace-nanobot-1",
  source: "nanobot-class",
  sourceRuntime: "nanobot",
  state: "imported",
  counts: { sessions: 1, topics: 3, entries: 12, soul: 1, keys: 0, personaKeys: 1, profileKeys: 1, skills: 2 },
  at: "2026-12-18T10:00:00.000Z",
  detail: {
    landing: {
      runtime: "nanobot",
      sessions: 1,
      topics: { count: 3, titled: 3, summarized: 2 },
      entries: 12,
      profileKeys: { agent: ["Persona notes"], member: ["About me", "Interests"] },
      skills: 2,
      credentials: 0,
    },
    flags: [
      { subject: "printer skill header", reason: "no readable when-to-use could be found" },
      { subject: "profile", reason: "no model profile was assigned to this member — the prose landed in its custom key instead" },
    ],
  },
};

const CHECKLIST = [
  { runtime: "nanobot", markers: [
    { name: "a workspace folder named nanobot", path: "(zip root)", found: false },
    { name: "the runtime's name inside a file path", path: null, found: false },
    { name: "a settings record naming the runtime", path: null, found: false },
    { name: "SOUL.md — the agent's persona", path: "pepper/workspace/SOUL.md", found: true },
    { name: "USER.md — notes about the person", path: "pepper/workspace/USER.md", found: true },
    { name: "memory/history.jsonl — the memory journal", path: "pepper/workspace/memory/history.jsonl", found: true },
    { name: "a session journal under sessions/", path: null, found: false },
  ] },
  { runtime: "hermes", markers: [
    { name: "the runtime's name inside a file path", path: null, found: false },
    { name: "a settings record naming the runtime", path: null, found: false },
  ] },
];

const UNATTRIBUTABLE_ROW = {
  id: "agmig_bad",
  memberId: "did:porchlight:member",
  exportId: null, source: null, sourceRuntime: null,
  state: "failed",
  reason: "The workspace structure could not be attributed to nanobot, hermes, or openclaw. Nothing was imported; choose a known runtime workspace and retry.",
  counts: null, retryable: true, at: "2026-12-15T09:00:00.000Z",
  detail: { rejection: { checklist: CHECKLIST } },
};

/* ---- ac-2: the landed detail --------------------------------------------- */

test("ac-2: the migrated view carries the runtime, session mapping, topics, entries, profile keys, skills, and the credential honest zero", async () => {
  const html = await render({ memberName: "Sarah", agentName: "Luna", rows: [MIGRATED_ROW] });
  // The status of record.
  assert.match(html, /Their workspace moved over/);
  // The named runtime and the session-mapping law in family language.
  assert.match(html, /nanobot/);
  assert.match(html, /became their main conversation/);
  // Topics with titles and summaries (the organized-arrival law).
  assert.match(html, /3 topics/);
  assert.match(html, /3 with a title/);
  assert.match(html, /2 with a short summary/);
  assert.match(html, /Messages carried into their memory: 12/);
  // PORCH-285: the loop-grade pass counts ride beside the topic counts —
  // absent detail (a row predating the pass) renders no pass line, and a
  // row that carries the pass renders its counts beside the topic counts.
  assert.doesNotMatch(html, /memory pass/);
  const passedRow = {
    ...MIGRATED_ROW,
    detail: {
      ...MIGRATED_ROW.detail,
      landing: {
        ...MIGRATED_ROW.detail.landing,
        topics: { count: 3, titled: 3, summarized: 2, remembered: 1, pass: { sessions: 1, summariesDerived: 2, topicsRemembered: 1, windowsRun: 3, unavailable: 0, failed: 0 } },
      },
      flags: [...MIGRATED_ROW.detail.flags, { subject: "New conversation", reason: "2 topic summaries derived from the exchanges, 1 topic rides the member's keep-in-memory curation, 3 windowed pass calls ran over the landed topics, 3 topics carry the summary pass's keep-in-memory verdict", class: "topic-memory-pass", disposition: "by-design" }],
    },
  };
  const passedHtml = await render({ memberName: "Sarah", agentName: "Luna", rows: [passedRow] });
  assert.match(passedHtml, /1 carried into their agent(&#x27;|')s keep-in-memory/);
  assert.match(passedHtml, /Their conversations(&#x27;|') memory pass: 2 summaries written from the conversations(&#x27;|') own words, 1 topic marked keep-in-memory, 3 windowed pass calls\./);
  assert.match(passedHtml, /topic summaries derived from the exchanges/);
  // The converted profile keys — key names only.
  assert.match(html, /Persona notes/);
  assert.match(html, /About me, Interests/);
  assert.match(html, /Skills moved into their library: 2/);
  // Credential exclusion as the honest zero, never silence.
  assert.match(html, /brought over: 0/);
  assert.match(html, /excluded by design/);
  assert.equal(html.includes("Nothing was lost on the way over"), false, "a nothing-lost line never renders where flags exist");
});

test("ac-5: the flagged-item ledger renders each item with its reason, reads as hub-side fix work, and the clean import may say nothing was lost", async () => {
  const html = await render({ memberName: "Sarah", rows: [MIGRATED_ROW] });
  assert.match(html, /Flagged during the move/);
  assert.match(html, /printer skill header — no readable when-to-use could be found/);
  assert.match(html, /profile — no model profile was assigned/);
  // The hub-side parse gap reads as the hub's fix work, never re-zip advice.
  assert.match(html, /own fix work/);
  assert.match(html, /no re-zip of this workspace changes them/);
  assert.match(html, /Their old workspace is untouched/);

  // Where no flags exist, the nothing-lost statement is true and renders.
  const clean = { ...MIGRATED_ROW, detail: { ...MIGRATED_ROW.detail, flags: [] } };
  const cleanHtml = await render({ memberName: "Sarah", rows: [clean] });
  assert.match(cleanHtml, /Nothing was lost on the way over/);
});

/* ---- ac-3: failure with resolution --------------------------------------- */

test("ac-3: owner-fixable classes render their concrete guidance beside the plain reason", async () => {
  const html = await render({ memberName: "Sarah", agentName: "Luna", rows: [UNATTRIBUTABLE_ROW], onPickZip: () => {} });
  assert.match(html, /Their last move stopped/);
  // The plain reason renders verbatim (never invented client-side).
  assert.match(html, /could not be attributed to nanobot, hermes, or openclaw/);
  // The class's resolution path beside it — owner-fixable guidance.
  assert.match(html, /Fixable from your side/);
  assert.match(html, /workspace folder itself/i);
  // PORCH-297: the whole-workspace input rules the copy — no prune
  // guidance, the owner zips it as it stands and the hub curates.
  assert.doesNotMatch(html, /leave out the old agent.{0,7}s transient caches/i);
  assert.match(html, /transient caches and everything else included/i);
  assert.match(html, /hub cleans up and only imports what.{0,10}s necessary/i);
  // And the retry affordance rides the view.
  assert.match(html, /Choose a workspace zip and retry/);
});

test("ac-3: hub-side classes say the repair is the hub's work and never render re-zip advice", async () => {
  const provisioningRow = {
    id: "agmig_setup", memberId: "did:porchlight:member", state: "failed", counts: null,
    reason: "This export carries workspace file material, but the hub's workspace storage is not configured yet — nothing was imported, and the migration stays retryable once workspace storage lands.",
    retryable: true, at: "2026-12-17T09:00:00.000Z",
  };
  const html = await render({ memberName: "Sarah", rows: [provisioningRow] });
  assert.match(html, /setup, not the zip/);
  assert.match(html, /workspace storage is not configured/);
  assert.match(html, /No re-zip of this workspace changes it/);
  // No owner re-zip guidance rides a hub-side class (PORCH-297: the
  // oversized class is the hub's cap state — no slimming advice anywhere).
  assert.doesNotMatch(html, /leave out the old agent.{0,7}s transient caches/i);
  assert.doesNotMatch(html, /smaller zip/i);
  // The oversized class resolves hub-side: the cap is the hub's setting.
  assert.equal(failureClassFor("E_MIGRATION_UPLOAD_TOO_LARGE"), "hub-cap");
  assert.equal(failureClassFor("E_MIGRATION_UPLOAD_TOO_LARGE", "This workspace zip is larger than the hub upload limit of 64 MiB — nothing was imported."), "hub-cap");
  assert.equal(failureClassFor("E_MIGRATION_NOT_CONFIGURED"), "hub-setup");
  assert.equal(failureClassFor("E_MIGRATION_FAILED"), "owner-retry");
  assert.equal(failureClassFor("E_MIGRATION_ALREADY_MIGRATED"), "already");
  assert.equal(failureClassFor("E_HUB_UNREACHABLE"), "connection");
});

test("ac-3: the already-migrated refusal is designed behavior and the prior landing renders with its date", async () => {
  const html = await render({
    memberName: "Sarah",
    rows: [MIGRATED_ROW],
    verdict: {
      code: "E_MIGRATION_ALREADY_MIGRATED",
      message: "Member did:porchlight:member already migrated on 2026-12-18T10:00:00.000Z (export workspace-nanobot-1) — imports are one-time per-member actions.",
    },
  });
  assert.match(html, /This member already migrated/);
  assert.match(html, /imports once/);
  assert.match(html, /designed behavior/);
  // The prior landing renders beside it, with its date of record.
  assert.match(html, /What landed/);
  assert.match(html, /2026-12-18/);
});

/* ---- ac-4: the rejection checklist --------------------------------------- */

test("ac-4: the rejection checklist renders per detector with the owner's own marker paths, found or absent", async () => {
  const html = await render({ memberName: "Sarah", rows: [UNATTRIBUTABLE_ROW] });
  assert.match(html, /What the hub looked for before it could recognize this workspace/);
  assert.match(html, /A nanobot workspace would carry/);
  assert.match(html, /Seen — pepper\/workspace\/SOUL\.md/);
  assert.match(html, /Seen — pepper\/workspace\/USER\.md/);
  assert.match(html, /Seen — pepper\/workspace\/memory\/history\.jsonl/);
  assert.match(html, /Not seen — a session journal under sessions\//);
  assert.match(html, /A hermes workspace would carry/);
  // A successful import persists no checklist: nothing to render.
  const cleanHtml = await render({ memberName: "Sarah", rows: [MIGRATED_ROW] });
  assert.equal(cleanHtml.includes("What the hub looked for"), false);
});

/* ---- ac-6: the privacy sweep ---------------------------------------------- */

test("ac-6: the view carries no endpoint, key, token, or DID strings even on leaky fixtures", async () => {
  // Fixture-planted leak classes: the renderer reads the row field-by-field,
  // and the sweep proves no internals print (the agent-chat sweep family).
  const leaky = {
    ...MIGRATED_ROW,
    endpoint: "http://192.168.1.24:11434",
    token: "sk-live-a1b2c3",
    credentialRef: "secret-ref:engine-cred",
    endpointRef: "engine:premium-endpoint",
    detail: { ...MIGRATED_ROW.detail, endpoint: "http://192.168.1.24:11434" },
  };
  const rejected = {
    ...UNATTRIBUTABLE_ROW,
    endpoint: "http://192.168.1.24:11434",
    token: "sk-live-a1b2c3",
  };
  const html = await render({ memberName: "Sarah", agentName: "Luna", rows: [leaky, rejected], verdict: { code: "E_MIGRATION_FAILED", message: "stopped while landing" } });
  for (const internal of ["192.168.1.24", "sk-live-a1b2c3", "secret-ref:engine-cred", "engine:premium-endpoint", "did:porchlight", "11434"]) {
    assert.ok(!html.includes(internal), `an internal (${internal}) never renders on the migration view`);
  }
});

test("ac-6: the resolution copy of record sweeps clean of engine vocabulary (family copy law)", () => {
  for (const [key, copy] of Object.entries(MIGRATION_RESOLUTION)) {
    assert.ok(familyVocabularyOk(copy.heading), `${key}'s heading carries family vocabulary`);
    assert.ok(familyVocabularyOk(copy.body), `${key}'s body carries family vocabulary`);
  }
  assert.equal(familyVocabularyOk("Zip the member's entire nanobot, hermes, or openclaw workspace folder and drop it here. Either zip the folder itself or zip everything inside it; both layouts are accepted. The zip is used once and is not retained."), true);
});

/* ---- source pins ----------------------------------------------------------- */

test("source pins: the view opens per row, reads once on open, and introduces no polling", () => {
  // No polling in any form (the live-path law).
  assert.equal(viewSource.includes("setInterval"), false);
  assert.equal(viewSource.includes("setTimeout"), false);
  assert.equal(viewSource.includes("io("), false, "the view opens no socket of its own; the roster's read-after-write path carries re-renders");
  // The roster state is clickable and opens the view for the row.
  assert.match(viewSource, /loadRows\(row\.memberId/);
  // The view never renders a DID as a name: rows render what the seam carries.
  assert.match(viewSource, /memberName/);
});

/* ---- PORCH-287: the in-flight run renders in the view ---------------------- */

test("porch-287: a run in flight renders the running presentation with its live step, and the retry affordances never render while it works", async () => {
  const running = {
    id: "agmig_live",
    memberId: "did:porchlight:member",
    state: "running",
    at: "2026-12-19T22:10:00.000Z",
    startedAt: "2026-12-19T22:10:00.000Z",
    stage: { type: "migration.stage", memberId: "did:porchlight:member", phase: "analyze-and-land", state: "started", detail: { step: "Summarizing their conversations and marking what their agent keeps in memory — 1 of 2 reviewed" } },
  };
  const html = await render({ rows: [running], busy: false, onPickZip: null });
  assert.ok(html.includes("Their migration is running now"), "the in-flight truth renders");
  assert.ok(html.includes("started 2026-12-19"), "the run's start date renders");
  assert.ok(html.includes("Summarizing their conversations and marking what their agent keeps in memory — 1 of 2 reviewed"), "the run's latest reported step renders from the row of record");
  assert.ok(html.includes('data-testid="migration-running"'), "the running presentation carries its test id");
  assert.ok(!html.includes("migration-retry"), "no zip affordance renders while the run works — one import at a time");
  // A run without a reported step yet still reads as running (never hung-static copy).
  const bare = await render({ rows: [{ ...running, stage: null }], busy: false, onPickZip: null });
  assert.ok(bare.includes("The hub is moving their workspace over"), "the honest no-step copy renders before the first report");
});

/* ---- PORCH-263: the landed-history composition ----------------------------- */

test("porch-263: the excluded-machinery counts render in family language, by class, and the ledger splits its dispositions honestly", async () => {
  const composed = {
    ...MIGRATED_ROW,
    detail: {
      landing: {
        ...MIGRATED_ROW.detail.landing,
        machinery: { "consolidation-prompt": 2, "consolidation-output": 2, "tool-meta": 0, meta: 1 },
      },
      flags: [
        { subject: "main", reason: "only the old agent's own machinery after the exclusion — no conversation of theirs carried in this one, so it was not moved", disposition: "by-design" },
        { subject: "printer skill header", reason: "no readable when-to-use could be found", disposition: "hub-fix" },
      ],
    },
  };
  const html = await render({ memberName: "Sarah", agentName: "Luna", rows: [composed] });
  // The excluded counts by class, never silent, in family language.
  assert.match(html, /setup and machinery messages left out of their history: 5/);
  assert.match(html, /memory-tidying prompts: 2/);
  assert.match(html, /their outputs: 2/);
  assert.match(html, /system and setup messages: 1/);
  // The ledger: per-item reasons ride; the by-design skip never reads as
  // nothing-lost dishonesty, and the hub-fix rows keep their resolution copy.
  assert.match(html, /only the old agent.{0,7}s own machinery after the exclusion/);
  assert.match(html, /nothing of theirs was lost/);
  assert.match(html, /own fix work/);
});

test("porch-263: a machine-free landing states the honest zero and nothing-lost where it is true", async () => {
  const clean = {
    ...MIGRATED_ROW,
    detail: {
      ...MIGRATED_ROW.detail,
      landing: { ...MIGRATED_ROW.detail.landing, machinery: { "consolidation-prompt": 0, "consolidation-output": 0, "tool-meta": 0, meta: 0 } },
      flags: [],
    },
  };
  const html = await render({ memberName: "Sarah", rows: [clean] });
  assert.match(html, /left out of their history: 0 — nothing of theirs was excluded/);
  assert.match(html, /Nothing was lost on the way over/);
});

/* ---- PORCH-266: the one-time full-agent reset run's shape guards -------- */
// The reset of record is ONE one-time verification run for the bobby-bones
// test member — no reusable reset action, no owner-facing affordance, no
// confirmation UI anywhere. The migration view retires any reset action
// with the corrected ruling (Brian, Dec 18, 2026), so no roster/migration/
// wizard surface carries reset affordance copy or a reset action path.

test("porch-266: no reset affordance exists on the roster, migration view, or wizard surfaces", async () => {
	for (const file of [
		"agent-migration-view.jsx",
		"agent-migration-wizard.jsx",
		"agent-migration-wizard-model.js",
		"agent-roster.jsx",
		"agent-actions.js",
		"agent-migration-model.js",
	]) {
		const source = await readFile(join(webRoot, "src", file), "utf8");
		assert.ok(!/full[- ]agent reset|fullAgentReset|reset this agent|reset the agent|wipe/i.test(source), `${file} carries no reset or wipe affordance — the one-time reset run is verification tooling, never a surface action`);
	}
});

/* ---- PORCH-267: both conversions render in the landing detail ----------- */
// The conversion-ledger hook of record: the view's what-landed carries the
// converted important-info entries (count and labels) and the landed jobs
// (count and titles), the dream-class and machinery exclusions render on
// the flagged ledger with their reasons, and a memory-free, cron-free
// landing renders both conversions as the honest zero.

const CONVERSION_ROW = {
	...MIGRATED_ROW,
	detail: {
		...MIGRATED_ROW.detail,
		landing: {
			...MIGRATED_ROW.detail.landing,
			importantInfo: { count: 3, labels: ["sister's birthday", "nov2026 decision", "replace the porch bulb"] },
			jobs: { count: 1, titles: ["Water the planter"] },
		},
		flags: [
			{ subject: "Dream", reason: "their old scheduled item “Dream” is the old agent's dream kind — the hub has no dream job (no driftless equivalent), so nothing of it moved.", disposition: "by-design", class: "dream" },
			{ subject: "Memory Consolidation", reason: "their old scheduled item “Memory Consolidation” was the old agent's own maintenance machinery — its internal plumbing never migrates, so nothing of it moved.", disposition: "by-design", class: "machinery" },
			{ subject: "Digest check (0 12 15 * *)", reason: "their old scheduled item “Digest check” has a schedule this hub's scheduler has no matching form for.", disposition: "source-shape" },
			{ subject: "important info: sister's birthday", reason: "their important info already holds an entry under that label — their own words stand.", disposition: "protected" },
		],
	},
};

test("porch-267: the landing detail renders the converted important-info entries (count and labels) and the landed jobs (count and titles)", async () => {
	const html = await render({ memberName: "Sarah", rows: [CONVERSION_ROW] });
	assert.match(html, /migration-landed-entries/);
	assert.match(html.replaceAll("&#x27;", "'"), /3 entries — sister's birthday, nov2026 decision, replace the porch bulb/);
	assert.match(html, /migration-landed-jobs/);
	assert.match(html.replaceAll("&#x27;", "'"), /Scheduled jobs from their old agent's regulars: 1 — Water the planter/);
});

test("porch-267: the dream-class and machinery exclusions render on the flagged ledger with their reasons, and a memory-free, cron-free landing renders both conversions as the honest zero", async () => {
	const html = await render({ memberName: "Sarah", rows: [CONVERSION_ROW] });
	assert.match(html, /no dream job \(no driftless equivalent\)/);
	assert.match(html, /its internal plumbing never migrates/);
	assert.match(html, /nothing of theirs was lost/);
	// The clean-workspace honest zero: no inventing entries or jobs.
	const cleanRow = {
		...MIGRATED_ROW,
		detail: {
			...MIGRATED_ROW.detail,
			landing: { ...MIGRATED_ROW.detail.landing, importantInfo: { count: 0, labels: [] }, jobs: { count: 0, titles: [] } },
		},
	};
	const cleanHtml = await render({ memberName: "Sarah", rows: [cleanRow] });
	assert.match(cleanHtml, /nothing needed converting — their memory carried none/);
	assert.match(cleanHtml, /none carried in — nothing was invented/);
});
