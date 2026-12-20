import React, { useEffect, useState } from "react";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItem, Paper, Stack, Typography } from "@mui/material";

// The failure-class model (and its copy of record) rides the pure module.
import { MIGRATION_RESOLUTION, failureClassFor } from "./agent-migration-model.js";
// PORCH-287: the in-flight run renders the same family phases the wizard
// carries — the view reads the run's row of record (state "running" with
// its latest reported stage), never an invented progress line.
import { MIGRATION_PHASES, runStepDetail } from "./agent-migration-wizard-model.js";

const messageOf = (error) => error?.message || "That did not work. Please try again.";


const zipCopy = "Zip the member's entire nanobot, hermes, or openclaw workspace folder and drop it here. Either zip the folder itself or zip everything inside it; both layouts are accepted. The zip is used once and is not retained.";

/** The single-session-to-main-session law, in family language. */
function conversationsLine(landing, counts) {
  const sessions = landing?.sessions ?? counts?.sessions ?? 0;
  if (sessions === 1) return "Their one earlier conversation became their main conversation here.";
  return `Earlier conversations carried over: ${sessions} — each opens as its own conversation.`;
}

/** The machinery classes' family-language names of record (PORCH-263). */
const MACHINERY_CLASS_LINES = {
  "consolidation-prompt": "the old agent's memory-tidying prompts",
  "consolidation-output": "their outputs",
  "tool-meta": "internal tool notes",
  meta: "system and setup messages",
};

/** One plain-language sum of the excluded-machinery counts by class (the honest zero included). */
export function machineryLine(landing) {
  const machinery = landing?.machinery ?? null;
  if (!machinery) return null;
  const total = Object.values(machinery).reduce((sum, count) => sum + (Number.isInteger(count) && count > 0 ? count : 0), 0);
  const parts = Object.entries(MACHINERY_CLASS_LINES)
    .filter(([name]) => (machinery[name] ?? 0) > 0)
    .map(([name, wording]) => `${wording}: ${machinery[name]}`);
  if (!total) return "The old agent's own setup and machinery messages left out of their history: 0 — nothing of theirs was excluded.";
  return `The old agent's own setup and machinery messages left out of their history: ${total} (${parts.join(", ")}).`;
}

function topicsLine(landing, counts) {
  const count = landing?.topics?.count ?? counts?.topics ?? 0;
  if (!count) return "Conversations arrived without topic organization.";
  const titled = landing?.topics?.titled;
  const summarized = landing?.topics?.summarized;
  if (titled === undefined) return `Organized into topics: ${count}.`;
  // PORCH-285: the landed remembered set rides beside the titles and
  // summaries — the counts of record the curation pass set at landing.
  const remembered = landing?.topics?.remembered;
  const rememberedPart = typeof remembered === "number" ? `, ${remembered} carried into their agent's keep-in-memory` : "";
  return `Organized into ${count} topic${count === 1 ? "" : "s"} — ${titled} with a title, ${summarized} with a short summary${rememberedPart}.`;
}

/** PORCH-285: the loop-grade memory pass counts — rendered beside the topic counts (never silent: the state renders even at its honest zero or unavailability). */
export function topicMemoryPassLine(landing) {
  const pass = landing?.topics?.pass ?? null;
  if (!pass) return null;
  if (pass.unavailable > 0 && !pass.windowsRun) {
    return `Their conversations' memory pass could not run — no model profile was available at migration, so the topics keep their landed summaries. (${pass.unavailable} conversation${pass.unavailable === 1 ? "" : "s"} skipped; the move can be retried.)`;
  }
  const parts = [
    `${pass.summariesDerived ?? 0} ${(pass.summariesDerived ?? 0) === 1 ? "summary" : "summaries"} written from the conversations' own words`,
    `${pass.topicsRemembered ?? 0} topic${(pass.topicsRemembered ?? 0) === 1 ? "" : "s"} marked keep-in-memory`,
    `${pass.windowsRun ?? 0} windowed pass call${(pass.windowsRun ?? 0) === 1 ? "" : "s"}`,
  ];
  return `Their conversations' memory pass: ${parts.join(", ")}${pass.failed ? `; ${pass.failed} window${pass.failed === 1 ? "" : "s"} could not ride the assigned profile` : ""}.`;
}

/** LandedLine — one "what landed" row of the view. */
function LandedLine({ children, ...props }) {
  return (
    <ListItem dense disableGutters sx={{ alignItems: "flex-start" }} {...props}>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>{children}</Typography>
    </ListItem>
  );
}

/**
 * What landed — the migrated row's full legibility (PORCH-258): the named
 * runtime, the session mapping, topics with titles and summaries, entries,
 * the agent's and the member's converted profile keys (names only),
 * converted skills, credential exclusion as the honest zero, and the
 * flagged-item ledger with per-item reasons.
 */
export function WhatLanded({ row }) {
  const counts = row.counts ?? {};
  const landing = row.detail?.landing ?? null;
  const flags = row.detail?.flags ?? [];
  const agentKeys = landing?.profileKeys?.agent ?? [];
  const memberKeys = landing?.profileKeys?.member ?? [];
  // PORCH-267: the conversions of record the detail carries (absent →
  // the lines do not render; a row without them predates the pair).
  const importantInfo = landing?.importantInfo ?? null;
  const jobs = landing?.jobs ?? null;
  return (
    <Box data-testid="migration-what-landed" sx={{ mt: 1 }}>
      <Typography variant="subtitle2">What landed</Typography>
      <List dense>
        <LandedLine>From their old agent{landing?.runtime || row.sourceRuntime ? ` (${landing?.runtime ?? row.sourceRuntime})` : ""}:</LandedLine>
        <LandedLine>{conversationsLine(landing, counts)}</LandedLine>
        <LandedLine>{topicsLine(landing, counts)}</LandedLine>
        {/* PORCH-285: the loop-grade summarization + keep-in-memory pass
            counts, beside the topic counts — the honest zero and the
            unavailable state render as such, never silence. */}
        {topicMemoryPassLine(landing) ? <LandedLine data-testid="migration-topic-memory-pass">{topicMemoryPassLine(landing)}</LandedLine> : null}
        <LandedLine>Messages carried into their memory: {landing?.entries ?? counts?.entries ?? 0}.</LandedLine>
        {machineryLine(landing) ? <LandedLine>{machineryLine(landing)}</LandedLine> : null}
        <LandedLine>Their agent's profile keys now carry: {agentKeys.length ? agentKeys.join(", ") : "nothing needed converting"}.</LandedLine>
        <LandedLine>Their own profile keys now carry: {memberKeys.length ? memberKeys.join(", ") : "nothing needed converting"}.</LandedLine>
        <LandedLine>Skills moved into their library: {landing?.skills ?? counts?.skills ?? 0}.</LandedLine>
        {/* PORCH-267: both conversions render in the what-landed detail —
            the important-info entries (count and labels) and the landed
            jobs (count and titles); the honest zero renders as explicit
            wording, never silence, never an invented placeholder. */}
        {importantInfo && (
          <LandedLine data-testid="migration-landed-entries">
            {importantInfo.count
              ? `Important info their old agent kept, saved into their agent's settings: ${importantInfo.count} entr${importantInfo.count === 1 ? "y" : "ies"} — ${importantInfo.labels.join(", ")}.`
              : "Important info their old agent kept saved into their agent's settings: nothing needed converting — their memory carried none."}
          </LandedLine>
        )}
        {jobs && (
          <LandedLine data-testid="migration-landed-jobs">
            {jobs.count
              ? `Scheduled jobs from their old agent's regulars: ${jobs.count} — ${jobs.titles.join(", ")}.`
              : "Scheduled jobs from their old agent's regulars: none carried in — nothing was invented."}
          </LandedLine>
        )}
        <LandedLine data-testid="migration-honest-zero">
          Keys, passwords, or sign-in details brought over: {landing?.credentials ?? 0} — credential material is excluded by design, never silently.
        </LandedLine>
      </List>
      {flags.length > 0 ? (
        <Box data-testid="migration-flag-ledger" sx={{ mt: 0.5 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>Flagged during the move — each with the reason it was skipped:</Typography>
          <List dense>
            {flags.map((flag, index) => (
              <ListItem key={`${flag.subject}-${index}`} dense disableGutters>
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  {flag.subject} — {flag.reason}
                </Typography>
              </ListItem>
            ))}
          </List>
          <Typography variant="body2" sx={{ color: "text.secondary" }}>
            {flags.some((flag) => flag.disposition === "by-design" && flag.kind !== "file")
              ? "The conversations listed here were skipped by design: they carried only the old agent's own machinery, never the member's history (the old agent's dream kind and machine-maintenance jobs included — nothing of theirs was lost)."
              : ""}
            {flags.some((flag) => flag.kind === "file")
              ? "The workspace files listed here were curated out by design: the hub imports what the move needs — the member's persona, memory, conversations, skills, and media — and leaves the old runtime's caches, OS junk, and hidden working files behind."
              : ""}
            {flags.some((flag) => flag.disposition === "protected")
              ? "The entries listed here were not overwritten: their important info already holds something under the same name, and their own words stand."
              : ""}
            {flags.some((flag) => flag.disposition === "source-shape")
              ? "The schedules listed here were not guessed into a different shape: the old agent's schedule carried a form this hub's job scheduler has no matching form for, so the item was left out rather than turned into something different."
              : ""}
            {flags.some((flag) => flag.disposition === "unreadable")
              ? "The records listed here could not be read: the hub refuses to guess at unreadable content, so each was left out with its reason and nothing was invented from what it could not read."
              : ""}
            {flags.some((flag) => flag.disposition === "landed")
              ? "The items listed here landed whole with their flag: the hub carried their material as written — any later tidying is theirs (or their agent's) to do on the agent's settings, never a migration prune."
              : ""}
            {flags.some((flag) => flag.disposition !== "by-design" && flag.disposition !== "protected" && flag.disposition !== "source-shape" && flag.disposition !== "unreadable" && flag.disposition !== "landed")
              ? "These are the hub's own fix work: the items were seen and skipped by the hub's moving machinery, and no re-zip of this workspace changes them. The fix happens on the hub's side, then a retry brings them over."
              : ""}
          </Typography>
        </Box>
      ) : (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>Nothing was lost on the way over.</Typography>
      )}
      <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
        Their old workspace is untouched, and the zip was used once and is not kept.
      </Typography>
    </Box>
  );
}

/**
 * The rejection diagnostic rendered in family language (PORCH-258): per
 * detector, every marker the hub evaluated — found paths ride the owner's
 * own zip names, absent markers show what could not be seen.
 */
export function RejectionChecklist({ checklist = [] }) {
  if (!checklist.length) return null;
  return (
    <Box data-testid="migration-rejection-checklist" sx={{ mt: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        What the hub looked for before it could recognize this workspace:
      </Typography>
      {checklist.map(({ runtime, markers }) => (
        <Box key={runtime} sx={{ mt: 0.5 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>A {runtime} workspace would carry:</Typography>
          <List dense>
            {markers.map((marker, index) => (
              <ListItem key={`${marker.name}-${index}`} dense disableGutters>
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  {marker.found ? `Seen — ${marker.path}` : `Not seen — ${marker.name}`}
                </Typography>
              </ListItem>
            ))}
          </List>
        </Box>
      ))}
    </Box>
  );
}

/** One failed attempt's class-by-class rendering: the plain reason beside its resolution. */
function FailureRow({ row, verdict }) {
  const code = verdict?.code ?? null;
  const reason = row?.reason ?? verdict?.message ?? "";
  const resolution = MIGRATION_RESOLUTION[failureClassFor(code, reason)];
  return (
    <Box data-testid="migration-failure" sx={{ mt: 1 }}>
      <Alert severity="warning" icon={false} sx={{ borderRadius: 2 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{resolution.heading}</Typography>
        <Typography variant="body2">{String(reason ?? "")}</Typography>
        <Typography variant="body2" sx={{ mt: 0.5 }}>{resolution.body}</Typography>
      </Alert>
      <RejectionChecklist checklist={row?.detail?.rejection?.checklist ?? []} />
    </Box>
  );
}

/**
 * The migration view's content of record (PORCH-258). Exported separately
 * from the dialog so the DOM-sweep tests render it portal-free.
 */
export function MigrationViewContent({ memberName = null, agentName = null, rows = [], verdict = null, loadError = "", busy = false, onPickZip = null }) {
  const imported = rows.filter((row) => row.state === "imported");
  const attempts = rows.filter((row) => row.state === "failed");
  const migrated = imported[0] ?? null;
  // PORCH-287: the in-flight run of record — the view renders it plainly
  // (never landed while it runs, never hidden behind the states it
  // cannot yet carry).
  const running = rows.find((row) => row.state === "running") ?? null;
  const runningStep = running ? runStepDetail(running.stage) : null;
  const runningPhaseIndex = running ? MIGRATION_PHASES.findIndex((phase) => phase.key === running.stage?.phase) : -1;
  const runningPhaseLabel = runningPhaseIndex >= 0 ? MIGRATION_PHASES[runningPhaseIndex].label : null;
  const statusCopy = running
    ? "Their workspace is moving over right now."
    : migrated ? "Their workspace moved over." : attempts.length ? "Their last move stopped." : "Their workspace has not moved yet.";
  return (
    <Box data-testid="migration-view">
      <Stack direction="row" alignItems="baseline" spacing={1}>
        <Typography variant="h6" sx={{ flex: 1 }}>{agentName ? `${agentName}'s move` : "Their move"}</Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        {memberName ? `Migration status for ${memberName}.` : "Migration status."} {statusCopy}
      </Typography>
      {loadError && <Alert severity="warning" sx={{ mt: 1.5 }}>{loadError}</Alert>}
      {running && (
        <Box data-testid="migration-running" sx={{ mt: 1.5 }}>
          <Alert severity="info" icon={false} sx={{ borderRadius: 2 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              Their migration is running now{running.startedAt ? ` — started ${String(running.startedAt).slice(0, 10)}` : ""}.
            </Typography>
            <Typography variant="body2">
              {runningStep ?? (runningPhaseLabel ? `Working on it — phase: ${runningPhaseLabel}.` : "The hub is moving their workspace over, and this view shows what is happening as it happens.")}
            </Typography>
          </Alert>
        </Box>
      )}
      {verdict && (
        <Box data-testid="migration-verdict" sx={{ mt: 1.5 }}>
          <FailureRow row={null} verdict={verdict} />
        </Box>
      )}
      {migrated && <WhatLanded row={migrated} />}
      {attempts.map((row, index) => (
        <FailureRow key={row.id ?? index} row={row} verdict={null} />
      ))}
      {!migrated && !running && attempts.length === 0 && (
        <Box sx={{ mt: 1.5 }}>
          <Typography variant="body2" sx={{ color: "text.secondary" }}>{zipCopy}</Typography>
          {onPickZip && (
            <Button component="label" variant="outlined" size="small" sx={{ mt: 1 }} disabled={busy} data-testid="migration-retry">
              {busy ? "Working…" : "Choose their workspace zip"}
              <input hidden type="file" accept=".zip,application/zip" onChange={(event) => { const file = event.target.files?.[0]; if (file) void onPickZip(file); event.target.value = ""; }} />
            </Button>
          )}
        </Box>
      )}
      {!running && (migrated || attempts.length > 0) && onPickZip && (
        <Button component="label" variant="outlined" size="small" sx={{ mt: 1.5 }} disabled={busy} data-testid="migration-retry">
          {busy ? "Working…" : migrated ? "Choose a workspace zip — each member imports once" : "Choose a workspace zip and retry"}
          <input hidden type="file" accept=".zip,application/zip" onChange={(event) => { const file = event.target.files?.[0]; if (file) void onPickZip(file); event.target.value = ""; }} />
        </Button>
      )}
    </Box>
  );
}

/**
 * The migration view dialog: the roster row's clickable migration state
 * opens it; the seam read rides the view. The retry affordance and the
 * what-to-zip instructions ride it too. No polling: the read happens on
 * open and after each retry resolves; the roster re-renders through its
 * own read-after-write path.
 */
export default function MigrationViewDialog({ row = null, loadRows = null, busy = false, onClose, onRetry = null }) {
  const [seam, setSeam] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [verdict, setVerdict] = useState(null);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (!row || typeof loadRows !== "function") return undefined;
    let stale = false;
    setSeam(null);
    setLoadError("");
    setVerdict(null);
    loadRows(row.memberId, row.migrationState?.id || "all")
      .then((result) => { if (!stale) setSeam(result ?? null); })
      .catch((failure) => { if (!stale) setLoadError(messageOf(failure)); });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row, typeof loadRows]);

  const reload = async () => {
    if (!row || typeof loadRows !== "function") return;
    try {
      setSeam(await loadRows(row.memberId, row.migrationState?.id || "all"));
    } catch (failure) {
      setLoadError(messageOf(failure));
    }
  };

  const retry = async (file) => {
    if (!row || typeof onRetry !== "function") return;
    setVerdict(null);
    setRetrying(true);
    try {
      await onRetry(row, file);
      await reload();
    } catch (failure) {
      setVerdict({ code: failure?.code ?? null, message: messageOf(failure) });
      await reload();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <Dialog open={Boolean(row)} onClose={onClose} fullWidth maxWidth="sm" aria-label="Migration status">
      <DialogTitle>Migration status</DialogTitle>
      <DialogContent>
        <Paper elevation={0} sx={{ p: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)" }}>
          {seam ? (
            <MigrationViewContent
              memberName={seam.memberName ?? row?.memberName ?? null}
              agentName={row?.agentName ?? null}
              rows={seam.rows ?? []}
              verdict={verdict}
              busy={busy || retrying}
              onPickZip={typeof onRetry === "function" ? (file) => void retry(file) : null}
            />
          ) : loadError ? (
            <Alert severity="warning">{loadError}</Alert>
          ) : (
            <Typography variant="body2" sx={{ color: "text.secondary" }}>Reading their migration of record…</Typography>
          )}
        </Paper>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
