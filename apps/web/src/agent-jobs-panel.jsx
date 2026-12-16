// PORCH-194: the member's jobs panel — the swapped side panel of record
// (the conversations panel's own family): the member's jobs rendered as
// the hub lists them (what, when, next run), pause/edit/delete riding
// EVERY active row. The panel manages the member's own jobs only — the
// server scopes every route; a cross-member reference resolves NOTHING.
//
// Creation is not this panel's affordance (the ruled management list is
// pause, edit, delete): a job is scheduled in conversation — the member
// asks their agent, and the job_schedule seam captures the member's
// browser timezone at creation (the client sends it with its messages).
import React, { useState } from "react";
import { Alert, Box, Button, CircularProgress, IconButton, Stack, TextField, Typography } from "@mui/material";
import AddTaskOutlined from "@mui/icons-material/AddTaskOutlined";
import PauseOutlined from "@mui/icons-material/PauseOutlined";
import PlayArrowOutlined from "@mui/icons-material/PlayArrowOutlined";
import EditOutlined from "@mui/icons-material/EditOutlined";
import DeleteOutlineOutlined from "@mui/icons-material/DeleteOutlineOutlined";
import { jobsIsEmpty, nextRunCopy, whenCopy, jobEditRefusal, scheduleSpecText } from "./agent-jobs.js";

/** One job row: what (the title), when (the engine's plain-language
 * schedule readback and the row's own status), next run (the stored
 * stamp), and the three management affordances — pause/resume, edit,
 * delete. */
function JobsRow({ row, busy, onToggle, onEdit, onDelete }) {
  const editing = busy?.editing === row.jobId;
  const [draft, setDraft] = useState(null);
  const [draftError, setDraftError] = useState("");
  const startEdit = () => {
    setDraft({ instructions: row.instructions ?? "", schedule: scheduleSpecText(row) });
    setDraftError("");
    onEdit?.(row.jobId, null);
  };
  const commitEdit = async () => {
    const refusal = jobEditRefusal(draft ?? {});
    if (refusal) {
      setDraftError(refusal);
      return;
    }
    try {
      await onEdit?.(row.jobId, { instructions: draft.instructions, schedule: draft.schedule });
      setDraft(null);
      setDraftError("");
    } catch (failure) {
      setDraftError(failure?.message || "The edit was refused.");
    }
  };
  const missed = Boolean(row.missedAt);
  return (
    <Box data-testid="jobs-row" sx={{ py: "8px", borderBottom: "1px solid", borderColor: "divider", minWidth: 0 }}>
      <Stack direction="row" spacing={1} alignItems="flex-start" sx={{ minWidth: 0 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600, color: row.active ? "text.primary" : "text.secondary" }}>
            {row.title}
          </Typography>
          <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }}>
            {whenCopy(row)}
          </Typography>
          <Typography variant="caption" sx={{ display: "block", color: row.active ? "text.secondary" : "text.disabled" }} data-testid="jobs-row-next">
            {row.active && !row.consumedAt ? "Next: " : ""}{nextRunCopy(row)}
          </Typography>
        </Box>
        <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
          <IconButton
            size="small"
            data-testid="jobs-row-pause"
            aria-label={row.active ? "Pause this job" : "Resume this job"}
            disabled={Boolean(busy?.action) || missed}
            onClick={() => onToggle?.(row)}
          >
            {row.active ? <PauseOutlined fontSize="small" /> : <PlayArrowOutlined fontSize="small" />}
          </IconButton>
          <IconButton size="small" data-testid="jobs-row-edit" aria-label="Edit this job" disabled={Boolean(busy?.action)} onClick={startEdit}>
            <EditOutlined fontSize="small" />
          </IconButton>
          <IconButton
            size="small"
            data-testid="jobs-row-delete"
            aria-label="Delete this job"
            disabled={Boolean(busy?.action)}
            onClick={() => { if (window.confirm("Delete this scheduled job? This cannot be undone.")) onDelete?.(row.jobId); }}
          >
            <DeleteOutlineOutlined fontSize="small" />
          </IconButton>
        </Stack>
      </Stack>
      {editing && draft != null && (
        <Stack spacing={1} sx={{ mt: 1 }} data-testid="jobs-row-editor">
          <TextField
            size="small"
            label="What your agent runs"
            value={draft.instructions}
            multiline
            onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
          />
          <TextField
            size="small"
            label="Every N hours / daily at HH:MM / weekly at HH:MM on day / the 4th Fri of each month at HH:MM / YYYY-MM-DDTHH:mm"
            value={draft.schedule}
            onChange={(event) => setDraft({ ...draft, schedule: event.target.value })}
          />
          {draftError && <Alert severity="warning" data-testid="jobs-row-editor-error" sx={{ borderRadius: 0 }}>{draftError}</Alert>}
          <Stack direction="row" spacing={1}>
            <Button size="small" variant="contained" data-testid="jobs-row-save" disabled={Boolean(busy?.action)} onClick={() => void commitEdit()}>Save job</Button>
            <Button size="small" onClick={() => setDraft(null)}>Cancel</Button>
          </Stack>
        </Stack>
      )}
    </Box>
  );
}

/**
 * The jobs panel: the swapped panel content (the same panel family the
 * conversation sidebar rides — the chat's header row and conversation
 * stream stay where they are). Desktop it renders in the sidebar slot;
 * mobile it renders inside the surface's jobs drawer.
 */
export function JobsPanel({ jobs = [], loading = false, error = "", busy = null, onReload = null, onToggle = null, onEdit = null, onDelete = null }) {
  const empty = jobsIsEmpty(jobs);
  return (
    <Box data-testid="jobs-panel" sx={{ width: "100%", display: "flex", flexDirection: "column", bgcolor: "background.paper", overflowY: "auto" }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1.5, py: 1, borderBottom: "1px solid", borderColor: "divider" }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 0.5 }}>
          <AddTaskOutlined sx={{ fontSize: "1.1rem" }} /> Jobs
        </Typography>
        <Button size="small" data-testid="jobs-reload" onClick={onReload}>Refresh</Button>
      </Stack>
      {loading && (
        <Stack direction="row" alignItems="center" spacing={1} sx={{ p: 2 }} data-testid="jobs-loading">
          <CircularProgress size={18} />
          <Typography variant="body2" sx={{ color: "text.secondary" }}>Reading your jobs…</Typography>
        </Stack>
      )}
      {!loading && error && <Alert severity="warning" data-testid="jobs-error" sx={{ borderRadius: 0 }}>{error}</Alert>}
      {!loading && !error && (
        <Box sx={{ px: 1.5, py: 1 }}>
          {empty ? (
            <Typography variant="body2" sx={{ color: "text.secondary" }} data-testid="jobs-empty">
              You have no scheduled jobs yet. Ask your agent in conversation — “remind me to…” — and its jobs land here to pause, edit, or delete.
            </Typography>
          ) : (
            <Stack>{(Array.isArray(jobs) ? jobs : []).map((row) => (
              <JobsRow key={row.jobId} row={row} busy={busy} onToggle={onToggle} onEdit={onEdit} onDelete={onDelete} />
            ))}</Stack>
          )}
        </Box>
      )}
    </Box>
  );
}

export default JobsPanel;
