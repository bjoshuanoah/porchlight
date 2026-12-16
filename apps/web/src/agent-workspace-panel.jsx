// PORCH-190/213: the member workspace browser — the side panel of record
// that swaps with the conversations sidebar (the surface's panel family):
// the project mirror rendered as the server groups it — files under the
// member's projects (the grouped by the projects their originating
// conversations belong to, resolved at read time), the Unfiled bucket
// below, and view + download riding EVERY row. The panel browses names
// and numbers only; the bytes always ride the authorized serving route
// through the surface's own file actions.
import React from "react";
import { Alert, Box, Button, Stack, Typography, CircularProgress } from "@mui/material";
import DescriptionOutlined from "@mui/icons-material/DescriptionOutlined";
import VisibilityOutlined from "@mui/icons-material/VisibilityOutlined";
import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import FolderOffOutlined from "@mui/icons-material/FolderOffOutlined";
import { bytesCopy, mirrorIsEmpty } from "./agent-workspace.js";
// PORCH-215 (TS 6 title laws): the shared machinery/ghost screen — the
// workspace grouping's session label presents the neutral fallback when
// the stored label carries the defect class (render-only).
import { isMachineryTitle } from "@porchlight/shared/title-hygiene";

function stampOf(at) {
  if (typeof at !== "string" || !at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** One file row: the name (the path's last segment, the server's own
 * projection), its size, the attributed conversation where the row
 * carries it, and view + download riding the row — every row carries
 * both, projects and Unfiled alike. */
function WorkspaceFileRow({ file, onFileAction }) {
  const conversation = typeof file.sessionLabel === "string" && !isMachineryTitle(file.sessionLabel) ? file.sessionLabel : null;
  return (
    <Stack data-testid="workspace-file" direction="row" spacing={0.5} alignItems="center"
      sx={{ py: "5px", borderBottom: "1px solid", borderColor: "divider", minWidth: 0 }}>
      <DescriptionOutlined sx={{ fontSize: "1rem", color: "text.secondary", flexShrink: 0 }} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" noWrap sx={{ fontWeight: 500 }}>{file.name}</Typography>
        <Typography variant="caption" color="text.secondary">
          {[bytesCopy(file.size), stampOf(file.at), conversation].filter(Boolean).join(" · ")}
        </Typography>
      </Box>
      <Button size="small" data-testid="workspace-file-view" startIcon={<VisibilityOutlined />} disabled={!onFileAction}
        onClick={() => onFileAction?.(file.path, "view", file.name)} sx={{ textTransform: "none", minWidth: 0, px: 0.75 }}>
        View
      </Button>
      <Button size="small" data-testid="workspace-file-download" startIcon={<DownloadOutlined />} disabled={!onFileAction}
        onClick={() => onFileAction?.(file.path, "download", file.name)} sx={{ textTransform: "none", minWidth: 0, px: 0.75 }}>
        Save
      </Button>
    </Stack>
  );
}

/**
 * The workspace browser panel: the swapped panel content (the same panel
 * family the conversation sidebar rides — the chat's header row and
 * conversation stream stay where they are). Desktop it renders in the
 * sidebar slot; mobile it renders inside the surface's workspace drawer. */
export function WorkspaceBrowser({ mirror = null, loading = false, error = "", onReload = null, onFileAction = null }) {
  const empty = !mirror || mirrorIsEmpty(mirror);
  return (
    <Box data-testid="workspace-panel" sx={{ width: "100%", display: "flex", flexDirection: "column", bgcolor: "background.paper", overflowY: "auto" }}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ p: 1.5, pb: 1, borderBottom: "1px solid", borderColor: "divider" }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600, flex: 1 }}>Workspace</Typography>
        <Button size="small" data-testid="workspace-refresh" onClick={onReload} disabled={loading} sx={{ textTransform: "none" }}>
          Refresh
        </Button>
      </Stack>
      {loading && <Stack direction="row" spacing={1} alignItems="center" sx={{ px: 1.5, py: 1 }}>
        <CircularProgress size={14} color="primary" />
        <Typography variant="caption" color="text.secondary">Reading your workspace…</Typography>
      </Stack>}
      {error && <Alert severity="warning" data-testid="workspace-error" sx={{ borderRadius: 0 }}>{error}</Alert>}
      {!loading && !error && empty && (
        <Box data-testid="workspace-empty" sx={{ p: 2 }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ color: "text.secondary", mb: 0.5 }}>
            <FolderOffOutlined sx={{ fontSize: "1rem" }} />
            <Typography variant="body2">No workspace files yet.</Typography>
          </Stack>
          <Typography variant="caption" color="text.secondary">
            Hand a file over in conversation with the paperclip, or ask your agent for one — what your agent writes and delivers lands here.
          </Typography>
        </Box>
      )}
      {(mirror?.projects ?? []).map((project) => (
        <Box key={project.id} data-testid="workspace-project" sx={{ px: 1.5, py: 1 }}>
          <Typography variant="overline" color="text.secondary" sx={{ display: "block", lineHeight: 1.4 }}>
            {typeof project.name === "string" && !isMachineryTitle(project.name) ? project.name : "Project"}
          </Typography>
          {project.files.map((file) => (
            <WorkspaceFileRow key={file.path} file={file} onFileAction={onFileAction} />
          ))}
        </Box>
      ))}
      {!loading && !error && (mirror?.unfiled ?? []).length > 0 && (
        <Box data-testid="workspace-unfiled" sx={{ px: 1.5, py: 1 }}>
          <Typography variant="overline" color="text.secondary" sx={{ display: "block", lineHeight: 1.4 }}>Unfiled</Typography>
          {mirror.unfiled.map((file) => (
            <WorkspaceFileRow key={file.path} file={file} onFileAction={onFileAction} />
          ))}
        </Box>
      )}
    </Box>
  );
}

export default WorkspaceBrowser;
