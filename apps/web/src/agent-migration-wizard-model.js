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
