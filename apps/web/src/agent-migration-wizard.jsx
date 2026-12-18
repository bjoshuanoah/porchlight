import React, { useEffect, useRef, useState } from "react";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from "@mui/material";

// The failure-class model and the landed-detail rendering ride the
// migration view's shipped seams, verbatim — the wizard is presentation
// over the ONE import run and its read seam, never a second surface.
import { MIGRATION_RESOLUTION, failureClassFor } from "./agent-migration-model.js";
import { RejectionChecklist, WhatLanded } from "./agent-migration-view.jsx";
import {
  MIGRATION_PHASES,
  initialWizardState,
  migrationNameWrite,
  wizardAfterRunRefusal,
  wizardAfterStageEvent,
  wizardAlreadyMigrated,
} from "./agent-migration-wizard-model.js";

const messageOf = (error) => error?.message || "That did not work. Please try again.";

const zipCopy = "Zip the member's entire nanobot, hermes, or openclaw workspace folder. Either zip the folder itself or zip everything inside it; both layouts are accepted. The zip is used once and is not retained.";

/** Phase 1's live detail copy — what detection actually found (never an invented total). */
function detectDetail(detail) {
  if (!detail) return null;
  const runtime = detail.sourceRuntime ? `their old agent's workspace: ${detail.sourceRuntime}` : null;
  const found = `Sessions found: ${detail.sessionsFound ?? 0} · messages: ${detail.entries ?? 0}.`;
  return [runtime, found].filter(Boolean).join(" — ");
}

/** The map phase's live detail copy — the single-session law in family language. */
function mapDetail(detail) {
  if (!detail) return null;
  return detail.singleSessionToMain
    ? `1 conversation mapped — it became their main conversation here.`
    : `${detail.sessionsMapped ?? 0} conversations mapped — each opens as its own conversation.`;
}

/** The analyze-and-land phase's completion copy — the landed counts of record. */
function landingDetail(detail) {
  if (!detail) return null;
  const topics = `topics: ${detail.topics ?? 0}${(detail.topicsTitled ?? 0) > 0 ? ` (${detail.topicsTitled} with a title)` : ""}`;
  return `Landed: ${detail.sessions ?? 0} conversation${(detail.sessions ?? 0) === 1 ? "" : "s"}, ${topics}, ${detail.entries ?? 0} messages in their memory, ${detail.skills ?? 0} skills.`;
}

/** One wizard phase row: its label with its live state — active, done, failed (the resolution class beside it), or pending. */
function PhaseRow({ phaseKey, label, phase, children }) {
  const doneLine = phase?.state === "done" ? children : null;
  const active = phase?.state === "active";
  const failed = phase?.state === "failed";
  const resolution = MIGRATION_RESOLUTION[failed ? phase.failureClass ?? "hub-other" : "hub-other"];
  return (
    <Box
      data-testid={`wizard-phase-${phaseKey}`}
      data-phase-state={phase?.state ?? "pending"}
      sx={{ py: 0.75 }}
    >
      <Stack direction="row" spacing={1} alignItems="baseline">
        <Typography variant="body2" sx={{ fontWeight: 600, minWidth: 150 }}>{label}</Typography>
        <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
          {active ? "Working…" : ""}
        </Typography>
      </Stack>
      {doneLine && <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.25 }}>{doneLine}</Typography>}
      {failed && (
        <Alert severity="warning" icon={false} sx={{ mt: 0.5, borderRadius: 2 }} data-testid="wizard-phase-failure">
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{resolution?.heading}</Typography>
          <Typography variant="body2">{String(phase.reason ?? "")}</Typography>
          <Typography variant="body2" sx={{ mt: 0.5 }}>{resolution?.body}</Typography>
        </Alert>
      )}
    </Box>
  );
}

/**
 * The migration wizard (PORCH-264): the staged front door of the ONE
 * existing import run. Runs from the same actions the roster and the
 * migration view ride — the naming step writes through the shipped owner
 * rename seam, the upload rides POST /agent/roster/:memberId/migrate, the
 * live phase states apply from the import's own migration.stage envelopes
 * on the roster socket family (never polling), and the landed detail
 * reads back through the migration view's read seam. The already-migrated
 * refusal renders read-only with the prior landing — nothing re-lands.
 */
export default function MigrationWizardDialog({ row = null, busy = false, onClose, onRename = null, onPickZip = null, loadRows = null, subscribeRoster = null, onViewMigration = null }) {
  const [wizard, setWizard] = useState(initialWizardState());
  const [draftName, setDraftName] = useState("");
  const [running, setRunning] = useState(false);
  const [named, setNamed] = useState(null);
  const [nameError, setNameError] = useState("");
  const [landed, setLanded] = useState(null);
  const [landedAt, setLandedAt] = useState(null);
  const [rows, setRows] = useState([]);
  const [loadError, setLoadError] = useState("");
  const [already, setAlready] = useState(false);
  const stale = useRef(false);

  useEffect(() => {
    if (!row) return undefined;
    stale.current = false;
    setWizard(initialWizardState());
    setDraftName(row.agentName ?? "");
    setRunning(false);
    setNamed(null);
    setNameError("");
    setLanded(null);
    setLandedAt(null);
    setRows([]);
    setLoadError("");
    setAlready(wizardAlreadyMigrated(row));
    // The wizard reads the migration view's seam at open: the already-
    // migrated refusal's prior landing and any failed attempt's rows ride
    // it — never a second read surface.
    if (typeof loadRows === "function") {
      loadRows(row.memberId, row.migrationState?.id || "all")
        .then((read) => {
          if (stale.current) return;
          const readRows = read?.rows ?? [];
          setRows(readRows);
          const imported = readRows.find((r) => r.state === "imported");
          if (imported) {
            setAlready(true);
            setLanded(imported);
            setLandedAt(imported.at ?? null);
          }
        })
        .catch((failure) => { if (!stale.current) setLoadError(messageOf(failure)); });
    }
    return () => { stale.current = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row, typeof loadRows, typeof subscribeRoster]);

  if (!row) return null;

  const applyStageEvent = (envelope) => {
    if (stale.current) return;
    setWizard((state) => wizardAfterStageEvent(state, envelope, row.memberId));
  };

  const run = async (file) => {
    if (!file || running || typeof onPickZip !== "function") return;
    setRunning(true);
    setNamed(null);
    setNameError("");
    try {
      // The naming step rides the shipped owner rename seam — one write,
      // one audit row, live propagation. An unedited pre-existing name is
      // preserved (no write at all), never silently overwritten.
      const write = migrationNameWrite({ existingName: row.agentName, draftName });
      if (write && typeof onRename === "function") {
        await onRename(row, write.name);
        setNamed(write.name);
      }
    } catch (failure) {
      // A naming refusal renders at the naming step itself — the run has
      // not begun, nothing failed at any import phase.
      setNameError(messageOf(failure));
      setNamed(null);
      setRunning(false);
      return;
    }
    // The run has begun: the choose-and-name phase is what the owner just
    // completed — a done state, never invented beyond it.
    setWizard((state) => ({
      ...state,
      phases: {
        ...state.phases,
        "choose-and-name": { ...state.phases["choose-and-name"], state: "done" },
      },
    }));
    // The subscription arms BEFORE the run so the import's own stage
    // reports race nothing; the memberId is read to filter and never
    // rendered. No polling anywhere.
    const unsubscribe = typeof subscribeRoster === "function"
      ? subscribeRoster({ onEvent: applyStageEvent }) : null;
    try {
      await onPickZip(row, file);
      // Landing done: the wizard reuses the migration view's read seam for
      // the landed detail — the row of record renders what actually landed.
      if (typeof loadRows === "function") {
        const read = await loadRows(row.memberId, row.migrationState?.id || "all");
        if (!stale.current) {
          const readRows = read?.rows ?? [];
          setRows(readRows);
          const imported = readRows.find((r) => r.state === "imported");
          if (imported) {
            setLanded(imported);
            setLandedAt(imported.at ?? null);
          }
        }
      }
    } catch (failure) {
      if (!stale.current) setWizard((state) => wizardAfterRunRefusal(state, failure));
    } finally {
      if (typeof unsubscribe === "function") unsubscribe();
      if (!stale.current) setRunning(false);
    }
  };

  const rejectedRow = rows.find((r) => r.state === "failed" && r.detail?.rejection?.checklist?.length) ?? null;
  const closing = Boolean(landed || already);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-label="Migration wizard">
      <DialogTitle>Migrate {row.agentName ? `${row.agentName}'s` : `${row.memberName}'s`} workspace</DialogTitle>
      <DialogContent>
        <MigrationWizardContent
          row={row}
          busy={busy}
          wizard={wizard}
          draftName={draftName}
          onDraftName={setDraftName}
          running={running}
          named={named}
          nameError={nameError}
          landed={landed}
          landedAt={landedAt}
          rows={rows}
          loadError={loadError}
          already={already}
          onRun={run}
          onViewMigration={onViewMigration}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{closing ? "Done" : "Close"}</Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * The wizard's content of record, exported separately from the dialog so
 * the DOM-sweep tests render it portal-free (the migration view's own
 * pattern). All props are presentation-only — the state and handlers ride
 * the dialog above.
 */
export function MigrationWizardContent({ row, busy = false, wizard, draftName, onDraftName, running = false, named = null, nameError = "", landed = null, landedAt = null, rows = [], loadError = "", already = false, onRun = null, onViewMigration = null }) {
  const rejectedRow = rows.find((r) => r.state === "failed" && r.detail?.rejection?.checklist?.length) ?? null;
  if (already) {
    return (
      <Box data-testid="wizard-already" sx={{ mt: 1 }}>
        <Alert severity="info" icon={false} sx={{ borderRadius: 2 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{MIGRATION_RESOLUTION.already.heading}</Typography>
          <Typography variant="body2">{MIGRATION_RESOLUTION.already.body}</Typography>
          {landedAt ? <Typography variant="body2" sx={{ mt: 0.5 }}>Their earlier migration landed on {String(landedAt).slice(0, 10)}.</Typography> : null}
        </Alert>
        {landed && <WhatLanded row={landed} />}
        {typeof onViewMigration === "function" && (
          <Button size="small" sx={{ mt: 1 }} onClick={() => onViewMigration(row)} data-testid="wizard-open-migration-view">
            Open their full migration status
          </Button>
        )}
      </Box>
    );
  }
  return (
    <Box data-testid="migration-wizard" sx={{ mt: 0.5 }}>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        Moving {row.agentName ? `${row.agentName}'s` : `${row.memberName}'s`} workspace over, phase by phase.
      </Typography>
      {loadError && <Alert severity="warning" sx={{ mb: 1 }}>{loadError}</Alert>}
      {nameError && <Alert severity="warning" sx={{ mb: 1 }} data-testid="wizard-name-error">{nameError}</Alert>}
      {named && (
        <Alert severity="success" icon={false} sx={{ mb: 1 }}>
          Their agent is named {named} — every surface shows it from here forward.
        </Alert>
      )}
      <Stack spacing={0}>
        {MIGRATION_PHASES.map(({ key, label }) => (
          <PhaseRow
            key={key}
            phaseKey={key}
            label={label}
            phase={wizard.phases[key]}
          >
            {key === "upload-and-detect" ? detectDetail(wizard.phases[key]?.detail)
              : key === "map" ? mapDetail(wizard.phases[key]?.detail)
              : key === "analyze-and-land" ? landingDetail(wizard.phases[key]?.detail)
              : null}
          </PhaseRow>
        ))}
      </Stack>
      {!landed && (
        <Box sx={{ mt: 1.5 }}>
          <TextField
            size="small"
            fullWidth
            label="Agent name"
            value={draftName}
            onChange={(event) => onDraftName?.(event.target.value)}
            helperText={row.agentName ? "Leave this as-is to keep the name they chose." : "Give their agent the name they'll see."}
            data-testid="wizard-name"
            disabled={running || busy}
          />
          <Typography variant="body2" sx={{ color: "text.secondary", mt: 1.5 }}>{zipCopy}</Typography>
          <Button component="label" variant="contained" sx={{ mt: 1 }} disabled={running || busy || typeof onRun !== "function"} data-testid="wizard-run">
            {running ? "Working…" : "Choose their workspace zip"}
            <input hidden type="file" accept=".zip,application/zip" onChange={(event) => { const file = event.target.files?.[0]; if (file) void onRun?.(file); event.target.value = ""; }} />
          </Button>
          {wizard.verdict && (
            <Alert severity="warning" icon={false} sx={{ mt: 1.5, borderRadius: 2 }} data-testid="wizard-verdict">
              <Typography variant="body2">{wizard.verdict.message}</Typography>
            </Alert>
          )}
          <RejectionChecklist checklist={rejectedRow?.detail?.rejection?.checklist ?? []} />
          {!running && landed === null && wizard.phases["analyze-and-land"]?.state === "pending" && (
            <Typography variant="body2" sx={{ color: "text.secondary", mt: 1 }}>
              Each phase reports as the import runs it, live — nothing moves until you choose the zip.
            </Typography>
          )}
        </Box>
      )}
      {landed && (
        <Box data-testid="wizard-landed" sx={{ mt: 1.5 }}>
          <Typography variant="body2" sx={{ color: "text.secondary" }}>
            Their workspace moved over{landedAt ? ` on ${String(landedAt).slice(0, 10)}` : ""}.
          </Typography>
          <WhatLanded row={landed} />
          {typeof onViewMigration === "function" && (
            <Button size="small" sx={{ mt: 1 }} onClick={() => onViewMigration(row)} data-testid="wizard-open-migration-view">
              Open their full migration status
            </Button>
          )}
        </Box>
      )}
    </Box>
  );
}
