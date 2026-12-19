// PORCH-264 (the migration wizard): the pure model half. No DOM, no
// React — node --test loads it without a loader; the JSX surfaces render
// these projections anywhere they are fed.
//
// The wizard's law of record (Brian, Dec 18, 2026): "I think we need a
// wizard. that shows what's happening at what time." The wizard is
// presentation and stage-reporting over the ONE existing import run —
// the phases below map 1:1 onto the ingestion head's real stages, the
// live states apply from the import's own migration.stage envelopes on
// the roster socket family (never polling, never a second path), and a
// failure renders in-phase with the migration view's resolution classes
// (agent-migration-model.js, verbatim reuse).
import { failureClassFor } from "./agent-migration-model.js";

/**
 * The labeled phases of record — choose and name, upload and detect, map,
 * analyze and land. Family labels; the keys are the import's own stage
 * keys (the migration.stage envelopes name these same keys).
 */
export const MIGRATION_PHASES = [
  { key: "choose-and-name", label: "Choose and name" },
  { key: "upload-and-detect", label: "Upload and detect" },
  { key: "map", label: "Map" },
  { key: "analyze-and-land", label: "Analyze and land" },
];

/** The wizard's initial phase state: the first phase active, the rest pending (nothing renders as done before it happened). */
export function initialWizardState() {
  const phases = {};
  MIGRATION_PHASES.forEach(({ key }, index) => {
    phases[key] = {
      state: index === 0 ? "active" : "pending",
      detail: null,
      reason: null,
      failureClass: null,
    };
  });
  return { phases, verdict: null };
}

/**
 * Apply ONE migration.stage envelope (the import's own reporting) to the
 * wizard state. The envelope's memberId is a ROUTING key: an envelope for
 * another member's import changes nothing here, and the key itself never
 * renders. Unknown phases never render (the vocabulary is closed) and a
 * failure renders at its phase with the plain reason and the migration
 * view's resolution class; the phases after it stay exactly as they were
 * (never success where nothing happened).
 */
export function wizardAfterStageEvent(state, envelope, memberId) {
  if (!envelope || envelope.type !== "migration.stage" || envelope.memberId !== memberId) return state;
  const phase = typeof envelope.phase === "string" ? envelope.phase : "";
  const row = state.phases[phase];
  if (!row) return state;
  if (envelope.state === "started") {
    return {
      ...state,
      phases: {
        ...state.phases,
        [phase]: { ...row, state: "active", ...(envelope.detail ? { detail: envelope.detail } : {}) },
      },
    };
  }
  if (envelope.state === "complete") {
    return {
      ...state,
      phases: {
        ...state.phases,
        [phase]: { ...row, state: "done", detail: envelope.detail ?? row.detail },
      },
    };
  }
  if (envelope.state === "failed") {
    const reason = typeof envelope.reason === "string" ? envelope.reason : "The migration stopped.";
    const failureClass = failureClassFor(envelope.code ?? null, reason);
    return {
      ...state,
      phases: {
        ...state.phases,
        [phase]: { ...row, state: "failed", reason, failureClass, detail: null },
      },
    };
  }
  return state;
}

/**
 * A run-level refusal the import's own reporting never covered (the hub
 * unreachable, the request dropped): the run failed at the phase the
 * wizard drove it from — the current phase of record, never a phaseless
 * error and never a success line.
 */
export function wizardAfterRunRefusal(state, error) {
  const code = typeof error?.code === "string" ? error.code : null;
  const message = typeof error?.message === "string" && error.message ? error.message : "The hub connection dropped. Nothing was confirmed as imported.";
  let currentPhase = "upload-and-detect";
  for (const { key } of MIGRATION_PHASES) {
    if (state.phases[key]?.state === "active") currentPhase = key;
  }
  const row = state.phases[currentPhase];
  return {
    ...state,
    verdict: { code, message },
    phases: {
      ...state.phases,
      [currentPhase]: { ...row, state: "failed", reason: message, failureClass: failureClassFor(code, message) },
    },
  };
}

/**
 * The naming step's write decision (PORCH-264 ac-3): the write rides the
 * shipped rename seam ONLY when the owner actually set or edited the name;
 * a pre-existing chosen name renders pre-filled and stays untouched when
 * unedited — never silently discarded, never a no-op write.
 * @returns {{ name: string } | null} the write, or null when nothing changes
 */
export function migrationNameWrite({ existingName = null, draftName = "" }) {
  const existing = typeof existingName === "string" ? existingName.trim() : null;
  const draft = String(draftName ?? "").trim();
  if (!draft) return null;
  if (existing !== null && draft === existing) return null;
  return { name: draft };
}

/** The already-migrated law at the wizard's front door: the designed refusal renders read-only and nothing re-lands. */
export function wizardAlreadyMigrated(row) {
  return row?.migrationState?.state === "migrated";
}

/**
 * PORCH-287: the reopened wizard's resume state from the run's row of
 * record. A run in flight carries its persisted "running" migration row
 * with the latest reported stage snapshot; the wizard reconstructs its
 * phase states from it — the phases before the snapshot's phase are the
 * work that really happened before it (done), the snapshot's phase rides
 * as the row carries it (active, or its complete/failed end-state), and
 * nothing renders as success where nothing happened. No row snapshot
 * (or an unknown phase) reads as the run at its upload-and-detect phase.
 * The choose-and-name phase is the naming step the owner already
 * completed to start this run.
 * @param {object} runRow the migration row with state "running"
 * @returns {object} the wizard state
 */
export function wizardResumeForRunRow(runRow) {
  const state = initialWizardState();
  state.phases["choose-and-name"] = { ...state.phases["choose-and-name"], state: "done" };
  const stage = runRow?.stage ?? null;
  const phase = typeof stage?.phase === "string" ? stage.phase : null;
  if (!phase || !state.phases[phase]) {
    return {
      ...state,
      phases: {
        ...state.phases,
        "upload-and-detect": { ...state.phases["upload-and-detect"], state: "active", ...(stage?.detail ? { detail: stage.detail } : {}) },
      },
    };
  }
  const order = MIGRATION_PHASES.map(({ key }) => key);
  const snapshotIndex = order.indexOf(phase);
  const phases = { ...state.phases };
  for (let index = 1; index < snapshotIndex; index += 1) {
    phases[order[index]] = { ...phases[order[index]], state: "done" };
  }
  if (stage.state === "failed") {
    const reason = typeof stage.reason === "string" ? stage.reason : "The migration stopped.";
    phases[phase] = { ...phases[phase], state: "failed", reason, failureClass: failureClassFor(stage.code ?? null, reason), detail: null };
  } else if (stage.state === "complete") {
    phases[phase] = { ...phases[phase], state: "done", detail: stage.detail ?? null };
  } else {
    phases[phase] = { ...phases[phase], state: "active", ...(stage.detail ? { detail: stage.detail } : {}) };
  }
  return { ...state, phases };
}

/** The family-language copy of one reported live step (PORCH-287): the step string renders verbatim, nothing invented. */
export function runStepDetail(phase) {
  const step = phase?.detail?.step;
  return typeof step === "string" && step.trim() ? step : null;
}
