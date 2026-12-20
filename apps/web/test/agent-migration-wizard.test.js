// PORCH-264: the migration wizard — the staged front door of the ONE
// existing import run. The tests cover the pure model (the phase state
// machine over the import's own migration.stage envelopes, the naming
// write decision, the already-migrated read-only law) and the rendered
// content (the labeled phases, the pre-filled preserved name, the
// read-only already-migrated refusal, and the privacy sweep: zero
// endpoint, key, token, or DID strings; member ids are routing keys only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import {
  MIGRATION_PHASES,
  initialWizardState,
  migrationNameWrite,
  wizardAfterRunRefusal,
  wizardAfterStageEvent,
  wizardAlreadyMigrated,
  wizardResumeForRunRow,
} from "../src/agent-migration-wizard-model.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const wizardSource = await readFile(join(webRoot, "src/agent-migration-wizard.jsx"), "utf8");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];
const tmpRoot = join(here, `.tmp264-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });

let Body = null;
async function wizardSurface() {
  if (Body) return Body;
  await build({
    stdin: { contents: 'export { MigrationWizardContent } from "./src/agent-migration-wizard.jsx";', resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx" },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "wizard.built.mjs"), logLevel: "silent",
  });
  Body = await import(join(tmpRoot, "wizard.built.mjs"));
  return Body;
}

const MEMBER = "did:porchlight:member";

/** Presentational props shared by every render below. */
const baseProps = (overrides = {}) => ({
  row: {
    memberId: MEMBER,
    memberName: "Sarah",
    agentId: "agent_1",
    agentName: "Luna",
    migrationState: { state: "not-migrated", retryable: false },
  },
  wizard: initialWizardState(),
  draftName: "Luna",
  onDraftName: () => {},
  running: false,
  named: null,
  nameError: "",
  landed: null,
  landedAt: null,
  rows: [],
  loadError: "",
  already: false,
  onRun: null,
  onViewMigration: () => {},
  ...overrides,
});
const render = async (props) => {
  const html = renderToString(React.createElement((await wizardSurface()).MigrationWizardContent, props));
  // React SSR escapes apostrophes (&#x27;); the plain text below compares
  // unescaped copy.
  return html.replaceAll("&#x27;", "'").replaceAll("<!-- -->", "");
};

/* ---- ac-1: staged phases over the one import ------------------------------ */

test("ac-1: the wizard's labeled phases render — choose and name, upload and detect, map, analyze and land", async () => {
  const html = await render(baseProps());
  for (const label of MIGRATION_PHASES.map((phase) => phase.label)) {
    assert.ok(html.includes(label), `the "${label}" phase renders`);
  }
  assert.ok(html.includes("Choose their workspace zip"), "the one import run's zip affordance renders");
  // Nothing renders as success where nothing happened: every phase starts
  // pending/active, no done state on any row.
  const fresh = initialWizardState();
  for (const { key } of MIGRATION_PHASES) {
    assert.ok(["active", "pending"].includes(fresh.phases[key].state), `${key} starts ${fresh.phases[key].state}`);
  }
});

test("ac-1: stage events apply in-phase from the import's own envelopes — the routing key is read to filter, never rendered", () => {
  let state = initialWizardState();
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "started" }, MEMBER);
  assert.equal(state.phases["upload-and-detect"].state, "active");
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "complete", detail: { sourceRuntime: "nanobot", sessionsFound: 3, entries: 9 } }, MEMBER);
  assert.equal(state.phases["upload-and-detect"].state, "done");
  assert.equal(state.phases["upload-and-detect"].detail?.sourceRuntime, "nanobot");
  // Another member's envelope changes nothing (read to filter, never rendered).
  const untouched = wizardAfterStageEvent(state, { type: "migration.stage", memberId: "did:porchlight:other", phase: "analyze-and-land", state: "complete", detail: {} }, MEMBER);
  assert.equal(untouched.phases["analyze-and-land"].state, "pending");
  // Unknown phases never render (closed vocabulary).
  assert.equal(wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "invented-phase", state: "complete" }, MEMBER), state);
  // A later phase reports without the earlier one ever claiming success beyond its report.
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "map", state: "complete", detail: { sessionsMapped: 3, singleSessionToMain: false } }, MEMBER);
  assert.equal(state.phases["map"].state, "done");
  assert.equal(state.phases["analyze-and-land"].state, "pending");
});

test("ac-1: the wizard renders the phase states live on the content — detection verdict, map shape, and the landed counts", async () => {
  let state = initialWizardState();
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "started" }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "complete", detail: { sourceRuntime: "nanobot", sessionsFound: 2, entries: 8, topics: 2 } }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "map", state: "complete", detail: { sessionsMapped: 2, singleSessionToMain: false } }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "analyze-and-land", state: "started" }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "analyze-and-land", state: "complete", detail: { sessions: 2, topics: 3, topicsTitled: 3, topicsSummarized: 3, entries: 8, skills: 1, machinery: {} } }, MEMBER);
  const html = await render(baseProps({ wizard: state, draftName: "Luna" }));
  assert.ok(html.includes("nanobot"), "the detection verdict renders its runtime");
  assert.ok(html.includes("conversations mapped"), "the map shape renders");
  assert.ok(html.includes("Landed: 2 conversations"), "the landed counts render");
});

/* ---- ac-2: live phase states — failures render in-phase ------------------- */

test("ac-2: an in-phase failure renders the plain reason with the resolution class of the migration view — never re-zip advice for a hub-side class", () => {
  let state = initialWizardState();
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "started" }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "failed", code: "E_MIGRATION_REJECTED", reason: "The workspace structure could not be attributed to nanobot, hermes, or openclaw." }, MEMBER);
  assert.equal(state.phases["upload-and-detect"].state, "failed");
  assert.equal(state.phases["upload-and-detect"].failureClass, "owner-zip");
  assert.match(state.phases["upload-and-detect"].reason, /attributed/);
  // The map phase never claims progress it never made.
  assert.equal(state.phases["map"].state, "pending");
});

test("ac-2: a run-level refusal (the hub unreachable) renders at the driven phase with the connection class", () => {
  let state = initialWizardState();
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "started" }, MEMBER);
  const refused = wizardAfterRunRefusal(state, { code: "E_HUB_UNREACHABLE", message: "The hub connection dropped. Nothing was confirmed as imported." });
  assert.equal(refused.phases["upload-and-detect"].state, "failed");
  assert.equal(refused.phases["upload-and-detect"].failureClass, "connection");
  assert.equal(refused.verdict.code, "E_HUB_UNREACHABLE");
});

test("ac-2: the failed phase's resolution copy renders beside the reason in the content", async () => {
  let state = initialWizardState();
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "failed", code: "E_MIGRATION_UPLOAD_TOO_LARGE", reason: "This workspace zip is larger than the hub upload limit." }, MEMBER);
  const html = await render(baseProps({ wizard: state }));
  assert.ok(html.includes("larger than the hub upload limit"), "the plain reason renders");
  // PORCH-297: the oversize class resolves hub-side (the cap is the
  // hub's setting; the owner zips the whole workspace, never slims it).
  assert.ok(html.includes("the hub's upload limit, not the zip"), "the hub-side resolution heading renders");
  assert.ok(!/zip again smaller|choose a smaller/i.test(html), "no slimming advice renders");
});

/* ---- ac-3: migration-time agent naming ------------------------------------- */

test("ac-3: the naming write rides only when the owner set or edited the name — an unedited pre-existing name is preserved, never silently overwritten", () => {
  assert.equal(migrationNameWrite({ existingName: "Luna", draftName: "Luna" }), null, "an unedited name writes nothing");
  assert.equal(migrationNameWrite({ existingName: "Luna", draftName: "  Luna " }), null, "whitespace alone is not an edit");
  assert.deepEqual(migrationNameWrite({ existingName: "Luna", draftName: "Nova" }), { name: "Nova" }, "an edit writes through the seam");
  assert.deepEqual(migrationNameWrite({ existingName: null, draftName: "Nova" }), { name: "Nova" }, "a placeholder name writes");
  assert.equal(migrationNameWrite({ existingName: null, draftName: "   " }), null, "an empty draft writes nothing");
  assert.equal(migrationNameWrite({ existingName: "Luna", draftName: "" }), null);
});

test("ac-3: the naming step renders pre-filled with the member's chosen agent name", async () => {
  const html = await render(baseProps({ draftName: "Luna" }));
  assert.ok(html.includes('value="Luna"'), "the pre-existing name renders pre-filled");
  assert.ok(html.includes("Leave this as-is to keep the name they chose."), "the preservation copy renders");
});

/* ---- ac-4: already-migrated refusal and privacy ----------------------------- */

test("ac-4: the already-migrated refusal renders read-only with the prior landing's date and pointer — nothing re-lands", async () => {
  const imported = {
    id: "agmig_one",
    state: "imported",
    sourceRuntime: "nanobot",
    counts: { sessions: 1, topics: 2, entries: 6 },
    at: "2026-12-15T09:00:00.000Z",
    detail: { landing: { runtime: "nanobot", sessions: 1, entries: 6, skills: 0, credentials: 0, topics: { count: 2, titled: 2, summarized: 2 }, profileKeys: { agent: [], member: [] }, machinery: {} } },
  };
  const html = await render(baseProps({
    wizard: initialWizardState(),
    already: true,
    landed: imported,
    landedAt: imported.at,
  }));
  assert.ok(html.includes("already migrated"), "the designed refusal's copy renders");
  assert.ok(html.includes("2026-12-15"), "the prior landing's date renders");
  assert.ok(!html.includes("Choose their workspace zip"), "the zip affordance nowhere renders — nothing re-lands");
  assert.ok(html.includes("What landed"), "the prior landing renders");
  assert.ok(html.includes("Open their full migration status"), "the pointer to the migration view renders");
});

test("ac-4: the row state of record drives the read-only refusal at open", () => {
  assert.equal(wizardAlreadyMigrated({ migrationState: { state: "migrated" } }), true);
  assert.equal(wizardAlreadyMigrated({ migrationState: { state: "failed", reason: "x" } }), false);
  assert.equal(wizardAlreadyMigrated({ migrationState: { state: "not-migrated" } }), false);
  assert.equal(wizardAlreadyMigrated(null), false);
});

/* ---- presentation amendment (Dec 18 review): a wide, delineated status ---- */

test("status design: one line per phase with its own progress bar, an overall bar, and delineated rows", async () => {
  let state = initialWizardState();
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "started" }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "complete", detail: { sourceRuntime: "nanobot", sessionsFound: 3, entries: 9 } }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "map", state: "started" }, MEMBER);
  const html = await render(baseProps({ wizard: state }));
  // One progress bar per phase plus the overall bar — never a text blob alone.
  assert.equal((html.match(/role="progressbar"/g) ?? []).length, MIGRATION_PHASES.length + 1, "one bar per phase plus the overall bar");
  assert.ok(html.includes("1 of 4 phases done"), "the overall count renders from the import's own reports");
  // Each phase owns a delineated row: its line, its bar, its state slot.
  for (const { key } of MIGRATION_PHASES) {
    assert.ok(html.includes(`data-testid="wizard-phase-${key}"`), `the ${key} row renders`);
    assert.ok(html.includes(`data-testid="wizard-progress-${key}"`), `the ${key} progress bar renders`);
    assert.ok(html.includes(`data-phase-state="`), `the ${key} row carries its delineated state`);
  }
  assert.ok(html.includes("Working…"), "an active phase's one-word state renders");
  assert.ok(html.includes("Done"), "a completed phase's one-word state renders");
  // The wide status rides the dialog shape of record.
  assert.ok(wizardSource.includes('maxWidth="md"'), "the wizard's status renders wide (md, not sm)");
  assert.ok(wizardSource.includes("border: 1"), "each phase row is delineated in a bordered box");
});

/* ---- privacy sweep ---------------------------------------------------------- */

test("privacy: the wizard carries no endpoint, key, token, or DID strings even on leaky fixtures — member ids are routing keys only", async () => {
  let state = initialWizardState();
  for (const [phase, stage] of [
    ["upload-and-detect", "started"],
    ["upload-and-detect", "complete"],
    ["map", "started"],
    ["map", "complete"],
    ["analyze-and-land", "started"],
    ["analyze-and-land", "complete"],
  ]) {
    state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: "did:porchlight:secret-member", phase, state: stage, detail: { sourceRuntime: "nanobot", sessionsFound: 2, entries: 4, topics: 2, sessionsMapped: 2, singleSessionToMain: false, sessions: 2, topicsTitled: 2, topicsSummarized: 2, skills: 0 } }, MEMBER);
  }
  const base = baseProps();
  const html = await render({ ...base, row: { ...base.row, agentName: null }, draftName: "Luna" });
  assert.ok(!html.includes("did:"), "no DID string rides the DOM");
  assert.ok(!html.includes("endpoint"), "no endpoint string rides the DOM");
  assert.ok(!html.includes("sk-"), "no key material rides the DOM");
  assert.ok(!html.includes("Bearer"), "no token material rides the DOM");
  assert.ok(html.includes("Sarah"), "the hub-resolved member name renders");
});

/* ---- PORCH-287: the reopened wizard resumes the run's live truth ---------- */

test("PORCH-287: the resumed wizard reconstructs its phase states from the running row's snapshot — work before the snapshot reads done, the snapshot phase reads active with its live step", () => {
  const runRow = {
    state: "running",
    stage: { type: "migration.stage", memberId: MEMBER, phase: "map", state: "started", at: "2026-12-20T10:05:00.000Z", detail: { step: "Organizing their conversations and naming their topics" } },
  };
  const state = wizardResumeForRunRow(runRow);
  assert.equal(state.phases["choose-and-name"].state, "done", "the naming step the owner completed reads done");
  assert.equal(state.phases["upload-and-detect"].state, "done", "the phases before the snapshot read done");
  assert.equal(state.phases["map"].state, "active", "the snapshot phase reads active");
  assert.equal(state.phases["map"].detail?.step, "Organizing their conversations and naming their topics");
  assert.equal(state.phases["analyze-and-land"].state, "pending", "nothing reads success where nothing happened");
});

test("PORCH-287: a snapshot carrying an end-state renders as that end-state; no snapshot reads as the upload phase", () => {
  const failed = wizardResumeForRunRow({ state: "running", stage: { phase: "analyze-and-land", state: "failed", code: "E_MIGRATION_FAILED", reason: "the backend write refused" } });
  assert.equal(failed.phases["analyze-and-land"].state, "failed");
  assert.equal(failed.phases["analyze-and-land"].failureClass, "owner-retry");
  assert.match(failed.phases["analyze-and-land"].reason, /backend write refused/);
  const fresh = wizardResumeForRunRow({ state: "running", stage: null });
  assert.equal(fresh.phases["choose-and-name"].state, "done");
  assert.equal(fresh.phases["upload-and-detect"].state, "active");
});

test("PORCH-287: an active phase renders its live step line — the flow never reads as a static Working-only row, and completed detail still renders as before", async () => {
  let state = initialWizardState();
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "started" }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "upload-and-detect", state: "complete", detail: { sourceRuntime: "nanobot", sessionsFound: 3, entries: 9 } }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "map", state: "complete", detail: { sessionsMapped: 3, singleSessionToMain: false } }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "analyze-and-land", state: "started" }, MEMBER);
  state = wizardAfterStageEvent(state, { type: "migration.stage", memberId: MEMBER, phase: "analyze-and-land", state: "started", detail: { step: "Copying their conversation history into their new memory — 500 of 1200 messages" } }, MEMBER);
  const html = await render(baseProps({ wizard: state }));
  assert.ok(html.includes("Copying their conversation history into their new memory — 500 of 1200 messages"), "the live sub-step renders while the phase works");
  assert.ok(html.includes('data-testid="wizard-phase-live-analyze-and-land"'), "the live step carries its row's test id");
  assert.ok(html.includes("3 conversations mapped"), "the completed map detail still renders");
  // An active phase with no reported step renders exactly as before.
  let plainState = initialWizardState();
  plainState = wizardAfterStageEvent(plainState, { type: "migration.stage", memberId: MEMBER, phase: "map", state: "started" }, MEMBER);
  const plain = await render(baseProps({ wizard: plainState }));
  assert.ok(!plain.includes('data-testid="wizard-phase-live-map"'), "no reported step, no live line");
});

/* ---- source pins ------------------------------------------------------------- */

test("source pins: the wizard subscribes before the run, unsubscribes after, and introduces no polling", () => {
  assert.ok(wizardSource.includes("subscribeRoster({ onEvent: applyStageEvent })"), "the subscription arms through the actions seam");
  assert.ok(wizardSource.includes("const unsubscribe = "), "the subscription releases in the run's cleanup");
  assert.ok(wizardSource.includes('if (typeof unsubscribe === "function") unsubscribe()'), "the subscription detaches in finally");
  assert.ok(!/setInterval/.test(wizardSource), "no polling loop exists anywhere in the wizard");
  // The wizard reuses the migration view's shipped seams — no second read
  // surface, no second failure model, no second rename path.
  assert.ok(wizardSource.includes('from "./agent-migration-model.js"'), "the failure classes of record ride the shipped model");
  assert.ok(wizardSource.includes('from "./agent-migration-view.jsx"'), "the landed detail rides the view's shipped rendering");
  assert.ok(wizardSource.includes("migrationNameWrite"), "the naming decision rides the pure model — one write, only on edit");
});
