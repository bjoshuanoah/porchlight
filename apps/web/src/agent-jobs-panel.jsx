// PORCH-194/202: the member's jobs drawer — the swapped side panel of
// record (the conversations panel's own family), rebuilt on the compact
// list contract: two lines per job (line 1 the short, friendly, editable
// display title; line 2 the engine's plain-language schedule readback with
// the row's own state — "Daily at 11:00 PM · Paused"), row select expands
// the details, and Pause, Resume, and Delete live in the row's overflow
// menu. The full agent instructions stay in the editor, separate from the
// display title — the title never renders instruction text.
//
// The panel manages the member's own jobs only (jobs assigned to their
// agent, from the ONE engine — modules/jobs); the server scopes every
// route, and a cross-member reference resolves NOTHING.
//
// Creation is not this panel's affordance (the ruled management list is
// pause, edit, delete): a job is scheduled in conversation — the member
// asks their agent, and the job_schedule seam captures the member's
// browser timezone at creation (the client sends it with its messages).
// Live updates ride the jobs:subscribe stream (agent-jobs-stream.js) — the
// panel also keeps its explicit refresh as an affordance, never an
// instruction.
import React, { useState } from "react";
import { Alert, Box, Button, CircularProgress, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Stack, TextField, Typography } from "@mui/material";
import AddTaskOutlined from "@mui/icons-material/AddTaskOutlined";
import AddOutlined from "@mui/icons-material/AddOutlined";
import ChevronRightOutlined from "@mui/icons-material/ChevronRightOutlined";
import MoreVertOutlined from "@mui/icons-material/MoreVertOutlined";
import PauseOutlined from "@mui/icons-material/PauseOutlined";
import PlayArrowOutlined from "@mui/icons-material/PlayArrowOutlined";
import EditOutlined from "@mui/icons-material/EditOutlined";
import DeleteOutlineOutlined from "@mui/icons-material/DeleteOutlineOutlined";
import { jobsIsEmpty, nextRunCopy, whenCopy, jobEditRefusal, scheduleSpecText } from "./agent-jobs.js";

/** One job row: the compact two lines (the title, the when line), row
 * select expanding the details (the next run and the row's instruction
 * contract), the overflow menu carrying pause/resume, edit, and delete,
 * and the editor surface — the title field and the full instructions are
 * separate fields by law. */
export function JobsRow({ row, busy, expanded = false, onExpand = null, onToggle = null, onEdit = null, onDelete = null }) {
  const editing = busy?.editing === row.jobId;
  const [draft, setDraft] = useState(null);
  const [draftError, setDraftError] = useState("");
  const [menuAnchor, setMenuAnchor] = useState(null);
  // The editor's prefill: the row's own current text (the engine's server
  // projection), never an invented stand-in. The explicit draft (a member
  // who already typed) wins; the derivation keeps the editor deterministic
  // whenever the row is in its editing state.
  const activeDraft = draft ?? (editing
    ? { title: row.title ?? "", instructions: row.instructions ?? "", schedule: scheduleSpecText(row) }
    : null);
  const startEdit = () => {
    setDraft({ title: row.title ?? "", instructions: row.instructions ?? "", schedule: scheduleSpecText(row) });
    setDraftError("");
    setMenuAnchor(null);
    onEdit?.(row.jobId, null);
  };
  const commitEdit = async () => {
    const refusal = jobEditRefusal(activeDraft ?? {});
    if (refusal) {
      setDraftError(refusal);
      return;
    }
    if (!activeDraft) return;
    try {
      await onEdit?.(row.jobId, { title: activeDraft.title, instructions: activeDraft.instructions, schedule: activeDraft.schedule });
      setDraft(null);
      setDraftError("");
    } catch (failure) {
      setDraftError(failure?.message || "The edit was refused.");
    }
  };
  const missed = Boolean(row.missedAt);
  const actionBusy = Boolean(busy?.action);
  return (
    <Box data-testid="jobs-row" sx={{ py: "8px", borderBottom: "1px solid", borderColor: "divider", minWidth: 0 }}>
      <Stack direction="row" spacing={0.5} alignItems="flex-start" sx={{ minWidth: 0 }}>
        <Box
          data-testid="jobs-row-select"
          role="button"
          tabIndex={0}
          aria-label={(expanded ? "Hide" : "Show") + " details for " + (row.title || "this job")}
          sx={{ flex: 1, minWidth: 0, cursor: "pointer", py: "2px", "&:hover": { bgcolor: "action.hover" }, borderRadius: 1 }}
          onClick={() => onExpand?.()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onExpand?.();
            }
          }}
        >
          <Typography variant="body2" sx={{ fontWeight: 600, color: row.active ? "text.primary" : "text.secondary" }} data-testid="jobs-row-title">
            {row.title}
          </Typography>
          <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="jobs-row-when">
            {whenCopy(row)}
          </Typography>
        </Box>
        <IconButton
          size="small"
          data-testid="jobs-row-menu"
          aria-label="Job actions"
          sx={{ flexShrink: 0 }}
          disabled={actionBusy}
          onClick={(event) => setMenuAnchor(event.currentTarget)}
        >
          <MoreVertOutlined fontSize="small" />
        </IconButton>
        <ChevronRightOutlined
          data-testid="jobs-row-chevron"
          fontSize="small"
          sx={{ flexShrink: 0, mt: "6px", color: "text.disabled", transform: expanded ? "rotate(90deg)" : "none", transition: "transform 150ms" }}
        />
        <Menu
          anchorEl={menuAnchor}
          open={Boolean(menuAnchor)}
          onClose={() => setMenuAnchor(null)}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
          transformOrigin={{ vertical: "top", horizontal: "right" }}
        >
          {row.active ? (
            <MenuItem
              data-testid="jobs-row-pause"
              disabled={actionBusy || missed}
              onClick={() => { setMenuAnchor(null); onToggle?.(row); }}
            >
              <ListItemIcon><PauseOutlined fontSize="small" /></ListItemIcon>
              <ListItemText>Pause</ListItemText>
            </MenuItem>
          ) : (
            <MenuItem
              data-testid="jobs-row-resume"
              disabled={actionBusy || missed}
              onClick={() => { setMenuAnchor(null); onToggle?.(row); }}
            >
              <ListItemIcon><PlayArrowOutlined fontSize="small" /></ListItemIcon>
              <ListItemText>Resume</ListItemText>
            </MenuItem>
          )}
          <MenuItem data-testid="jobs-row-edit" disabled={actionBusy} onClick={startEdit}>
            <ListItemIcon><EditOutlined fontSize="small" /></ListItemIcon>
            <ListItemText>Edit</ListItemText>
          </MenuItem>
          <MenuItem
            data-testid="jobs-row-delete"
            disabled={actionBusy}
            onClick={() => { setMenuAnchor(null); if (window.confirm("Delete this scheduled job? This cannot be undone.")) onDelete?.(row.jobId); }}
          >
            <ListItemIcon><DeleteOutlineOutlined fontSize="small" /></ListItemIcon>
            <ListItemText>Delete</ListItemText>
          </MenuItem>
        </Menu>
      </Stack>
      {expanded && !editing && (
        <Stack spacing={0.5} sx={{ mt: 1, pl: 1, borderLeft: "2px solid", borderColor: "divider" }} data-testid="jobs-row-details">
          <Typography variant="caption" sx={{ display: "block", color: row.active ? "text.secondary" : "text.disabled" }} data-testid="jobs-row-next">
            {row.active && !row.consumedAt ? "Next: " : ""}{nextRunCopy(row)}
          </Typography>
          <Typography variant="caption" sx={{ display: "block", color: "text.secondary", whiteSpace: "pre-wrap", wordBreak: "break-word" }} data-testid="jobs-row-instructions">
            {row.instructions}
          </Typography>
        </Stack>
      )}
      {editing && activeDraft != null && (
        <Stack spacing={1} sx={{ mt: 1 }} data-testid="jobs-row-editor">
          <TextField
            size="small"
            label="Title"
            data-testid="jobs-row-edit-title"
            value={activeDraft.title}
            onChange={(event) => setDraft({ ...activeDraft, title: event.target.value })}
          />
          <TextField
            size="small"
            label="What your agent runs"
            data-testid="jobs-row-edit-instructions"
            value={activeDraft.instructions}
            multiline
            onChange={(event) => setDraft({ ...activeDraft, instructions: event.target.value })}
          />
          <TextField
            size="small"
            label="Every N hours / daily at HH:MM / weekly at HH:MM on day / the 4th Fri of each month at HH:MM / YYYY-MM-DDTHH:mm"
            value={activeDraft.schedule}
            onChange={(event) => setDraft({ ...activeDraft, schedule: event.target.value })}
          />
          {draftError && <Alert severity="warning" data-testid="jobs-row-editor-error" sx={{ borderRadius: 0 }}>{draftError}</Alert>}
          <Stack direction="row" spacing={1}>
            <Button size="small" variant="contained" data-testid="jobs-row-save" disabled={actionBusy} onClick={() => void commitEdit()}>Save job</Button>
            <Button size="small" onClick={() => setDraft(null)}>Cancel</Button>
          </Stack>
        </Stack>
      )}
    </Box>
  );
}

/**
 * The jobs drawer: the swapped panel content (the same panel family the
 * conversation sidebar rides — the chat's header row and conversation
 * stream stay where they are). Desktop it renders in the sidebar slot;
 * mobile it renders inside the surface's jobs drawer. New jobs, edits, and
 * run events land live in the list (the jobs:subscribe stream) — the
 * explicit refresh stays an affordance, never an instruction.
 */
export function JobsPanel({ jobs = [], loading = false, error = "", busy = null, onReload = null, onToggle = null, onEdit = null, onDelete = null, onCreate = null }) {
  const empty = jobsIsEmpty(jobs);
  const [expandedId, setExpandedId] = useState(null);
  // PORCH-202: the drawer's creation affordance (Brian's screenshot — the
  // "+ New job" button; the ownership law: members create and manage their
  // own agent jobs from their agent's Jobs drawer). The create editor rides
  // the SAME field contract the row editor does: the short, friendly title,
  // the full agent instructions, and a schedule the hub reads — the browser
  // timezone rides the create (the job's zone of record).
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState(null);
  const [draftError, setDraftError] = useState("");
  const startCreate = () => {
    setCreating(true);
    setDraft({ title: "", instructions: "", schedule: "daily at 09:00" });
    setDraftError("");
  };
  const commitCreate = async () => {
    const refusal = jobEditRefusal(draft ?? {});
    if (refusal) {
      setDraftError(refusal);
      return;
    }
    try {
      await onCreate?.({ title: draft.title, instructions: draft.instructions, schedule: draft.schedule });
      setCreating(false);
      setDraft(null);
      setDraftError("");
    } catch (failure) {
      setDraftError(failure?.message || "The create was refused.");
    }
  };
  return (
    <Box data-testid="jobs-panel" sx={{ width: "100%", display: "flex", flexDirection: "column", bgcolor: "background.paper", overflowY: "auto" }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1.5, py: 1, borderBottom: "1px solid", borderColor: "divider" }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 0.5 }}>
          <AddTaskOutlined sx={{ fontSize: "1.1rem" }} /> Jobs
        </Typography>
        <Stack direction="row" spacing={0.5}>
          {typeof onCreate === "function" && (
            <Button size="small" startIcon={<AddOutlined />} data-testid="jobs-new" disabled={Boolean(busy?.action)} onClick={startCreate}>New job</Button>
          )}
          <Button size="small" data-testid="jobs-reload" onClick={onReload}>Refresh</Button>
        </Stack>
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
          {creating && draft != null && (
            <Stack spacing={1} sx={{ mb: 1 }} data-testid="jobs-create-editor">
              <Typography variant="caption" sx={{ color: "text.secondary" }}>New agent job</Typography>
              <TextField
                size="small"
                label="Title"
                data-testid="jobs-new-title"
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
              <TextField
                size="small"
                label="What your agent runs"
                data-testid="jobs-new-instructions"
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
              {draftError && <Alert severity="warning" data-testid="jobs-create-error" sx={{ borderRadius: 0 }}>{draftError}</Alert>}
              <Stack direction="row" spacing={1}>
                <Button size="small" variant="contained" data-testid="jobs-create-save" disabled={Boolean(busy?.action)} onClick={() => void commitCreate()}>Save job</Button>
                <Button size="small" onClick={() => { setCreating(false); setDraft(null); }}>Cancel</Button>
              </Stack>
            </Stack>
          )}
          {empty ? (
            <Typography variant="body2" sx={{ color: "text.secondary" }} data-testid="jobs-empty">
              You have no jobs yet. Create one with the New job button — or ask your agent in conversation (“remind me to…”, the job_schedule seam) and its jobs land here to pause, edit, or delete.
            </Typography>
          ) : (
            <Stack>{(Array.isArray(jobs) ? jobs : []).map((row) => (
              <JobsRow
                key={row.jobId}
                row={row}
                busy={busy}
                expanded={expandedId === row.jobId}
                onExpand={() => setExpandedId((current) => (current === row.jobId ? null : row.jobId))}
                onToggle={onToggle}
                onEdit={onEdit}
                onDelete={onDelete}
              />
            ))}</Stack>
          )}
        </Box>
      )}
    </Box>
  );
}

export default JobsPanel;
