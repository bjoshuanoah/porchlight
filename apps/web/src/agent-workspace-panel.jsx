// PORCH-239: the member workspace browser — the side panel of record that
// swaps with the conversations sidebar (the surface's panel family), rebuilt
// from the Dec 15 project-mirror presentation to the standard file browser of
// record (Brian, Dec 17: "I think we should have a standard 'file browser'
// look and feel. folder structure."):
//
// - Real folder tree: the folder rows carry the files' REAL workspace paths —
//   the directories the agent's writes created, rooted at the member root;
//   files render inside their real folders; no project grouping, no unfiled
//   bucket, and no second hierarchy renders anywhere (the tree IS the agent's
//   real paths; the store itself never reorganizes).
// - Bare rows: the type prefix icon (one per file-type family — bundled app
//   assets, zero runtime icon fetch, never a broken image) and the file name
//   without its extension. No size, no modified date, no conversation label,
//   and no action buttons render on the row.
// - Persisted expansion: the open/closed folder state survives navigate-away,
//   return, and reload — client-local, keyed per member scope and surface
//   origin (never server state).
// - Hover card, NOT a tooltip: hovering a row renders the meta as a card —
//   size, modified date, originating-conversation provenance with resolved
//   names (never a DID; unresolvable provenance renders the plain fallback) —
//   with the actions as ICONS only: view, save, delete, rename. No
//   text-labeled button rides the row or the card.
// - Member rename and delete: the card's actions call the member-acting
//   routes that ride the jailed storage seam (the pane renders the hub's
//   plain-language refusals verbatim; delete keeps its plain-language
//   confirm and its irreversible-in-V1 shape).
import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  TextField,
  Typography,
  CircularProgress,
} from "@mui/material";
import ChevronRightOutlined from "@mui/icons-material/ChevronRightOutlined";
import ExpandMoreOutlined from "@mui/icons-material/ExpandMoreOutlined";
import FolderOutlined from "@mui/icons-material/FolderOutlined";
import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import DescriptionOutlined from "@mui/icons-material/DescriptionOutlined";
import InsertDriveFileOutlined from "@mui/icons-material/InsertDriveFileOutlined";
import ImageOutlined from "@mui/icons-material/ImageOutlined";
import MovieOutlined from "@mui/icons-material/MovieOutlined";
import MusicNoteOutlined from "@mui/icons-material/MusicNoteOutlined";
import PictureAsPdfOutlined from "@mui/icons-material/PictureAsPdfOutlined";
import TableChartOutlined from "@mui/icons-material/TableChartOutlined";
import CodeOutlined from "@mui/icons-material/CodeOutlined";
import FolderZipOutlined from "@mui/icons-material/FolderZipOutlined";
import VisibilityOutlined from "@mui/icons-material/VisibilityOutlined";
import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import DriveFileRenameOutlineOutlined from "@mui/icons-material/DriveFileRenameOutlineOutlined";
import DeleteOutlineOutlined from "@mui/icons-material/DeleteOutlineOutlined";
import FolderOffOutlined from "@mui/icons-material/FolderOffOutlined";
import {
  bytesCopy,
  expandedFoldersKeyOf,
  fileIconKindOf,
  isHtmlFamilyOf,
  loadExpandedFolders,
  saveExpandedFolders,
  treeIsEmpty,
  workspaceTreeNodes,
} from "./agent-workspace.js";
// PORCH-215 (TS 6 title laws): the shared machinery/ghost screen — the
// provenance's conversation label presents the neutral fallback when the
// stored label carries the defect class (render-only).
import { isMachineryTitle } from "@porchlight/shared/title-hygiene";

/** The one prefix icon per file-type family (bundled app assets — the member's
 * browser never fetches an icon at runtime, and nothing renders broken). */
const ICON_BY_KIND = {
  image: ImageOutlined,
  video: MovieOutlined,
  audio: MusicNoteOutlined,
  pdf: PictureAsPdfOutlined,
  sheet: TableChartOutlined,
  code: CodeOutlined,
  archive: FolderZipOutlined,
  doc: DescriptionOutlined,
  file: InsertDriveFileOutlined,
};

function rowIconOf(Icon, testid) {
  return <Icon data-testid={testid} sx={{ fontSize: "1rem", color: "text.secondary", flexShrink: 0 }} />;
}

/** The plain-language stamp helpers the hover card renders (meta lives on
 * the card ONLY — never on the row). */
function stampOf(at) {
  if (typeof at !== "string" || !at) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric" });
}

/**
 * The hover card of record (exported for the render tests): a CARD, never a
 * tooltip — size, modified date, and the originating-conversation provenance
 * with resolved names (never a DID; unresolvable provenance renders the plain
 * fallback), and the actions as ICONS only: view, save, delete, rename. Run
 * script and any further action renders nowhere in V1 (open scope, not
 * specced).
 */
export function WorkspaceHoverCard({ file, onFileAction = null, onRename = null, onDelete = null }) {
  const label = typeof file?.provenance?.label === "string" && file.provenance.label && !isMachineryTitle(file.provenance.label)
    ? file.provenance.label
    : null;
  const modified = stampOf(file?.at);
  return (
    <Box data-testid="workspace-hover-card" sx={{
      position: "absolute", top: "100%", right: 0, zIndex: 12, minWidth: 190,
      bgcolor: "background.paper", border: "1px solid", borderColor: "divider",
      borderRadius: 1, boxShadow: 3, p: 1.25, textAlign: "left",
    }}>
      <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
        {[bytesCopy(file?.size), modified ? `Modified ${modified}` : ""].filter(Boolean).join(" · ")}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontStyle: label ? "normal" : "italic" }}>
        {label ? `From “${label}”` : "In your workspace"}
      </Typography>
      <Stack direction="row" spacing={0.5} alignItems="center" sx={{ mt: 0.75 }}>
        <IconButton size="small" data-testid="workspace-file-view" disabled={!onFileAction} aria-label="View"
          onClick={() => onFileAction?.(file.path, "view", file.rawName)}>
          <VisibilityOutlined sx={{ fontSize: "1.05rem" }} />
        </IconButton>
        <IconButton size="small" data-testid="workspace-file-download" disabled={!onFileAction} aria-label="Save"
          onClick={() => onFileAction?.(file.path, "download", file.rawName)}>
          <DownloadOutlined sx={{ fontSize: "1.05rem" }} />
        </IconButton>
        <IconButton size="small" data-testid="workspace-file-rename" disabled={!onRename} aria-label="Rename"
          onClick={() => onRename?.(file)}>
          <DriveFileRenameOutlineOutlined sx={{ fontSize: "1.05rem" }} />
        </IconButton>
        <IconButton size="small" data-testid="workspace-file-delete" disabled={!onDelete} aria-label="Delete"
          onClick={() => onDelete?.(file)}>
          <DeleteOutlineOutlined sx={{ fontSize: "1.05rem" }} />
        </IconButton>
      </Stack>
    </Box>
  );
}

/** One file row: bare of record — the type prefix icon and the file name
 * without its extension, and NOTHING else. Hovering renders the meta card
 * (the card holds every action); the row itself carries no buttons. The
 * html family's row click (PORCH-240) IS the view action: the page opens
 * live in a new browser tab at its member-scoped URL. */
function WorkspaceFileRow({ file, depth = 0, hovered, onHover, onFileAction, onRename, onDelete }) {
  const kind = fileIconKindOf(file);
  const Icon = ICON_BY_KIND[kind] ?? ICON_BY_KIND.file;
  const show = hovered === file.path;
  const click = () => {
    onHover(file.path);
    if (isHtmlFamilyOf(file)) onFileAction?.(file.path, "view", file.rawName);
  };
  return (
    <Box position="relative" onMouseEnter={() => onHover(file.path)} onMouseLeave={() => onHover(null)}>
      <Stack data-testid="workspace-file" data-path={file.path} direction="row" spacing={0.75} alignItems="center"
        onClick={click}
        sx={{ py: "5px", pr: 0.5, pl: `${8 + depth * 14}px`, borderBottom: "1px solid", borderColor: "divider", minWidth: 0 }}>
        {rowIconOf(Icon, "workspace-file-icon")}
        <Typography variant="body2" noWrap data-testid="workspace-file-name">{file.name}</Typography>
      </Stack>
      {show && (
        <WorkspaceHoverCard file={file} onFileAction={onFileAction} onRename={onRename} onDelete={onDelete} />
      )}
    </Box>
  );
}

/** One folder row: the real directory — expand/collapse rides the row (the
 * chevron is the row's own affordance); the open/closed state persists. */
function WorkspaceFolderRow({ node, depth = 0, expanded, onToggle, rest }) {
  const open = expanded.has(node.path);
  return (
    <Box>
      <Stack data-testid="workspace-folder" data-path={node.path} direction="row" spacing={0.25} alignItems="center"
        onClick={() => onToggle(node.path)}
        sx={{ py: "5px", pr: 0.5, pl: `${depth * 14}px`, borderBottom: "1px solid", borderColor: "divider", minWidth: 0, cursor: "pointer" }}>
        <IconButton size="small" sx={{ p: 0, mr: -0.5 }} aria-label={open ? "Collapse folder" : "Expand folder"}
          onClick={(event) => { event.stopPropagation(); onToggle(node.path); }}>
          {open ? <ExpandMoreOutlined sx={{ fontSize: "1.05rem", color: "text.secondary" }} />
            : <ChevronRightOutlined sx={{ fontSize: "1.05rem", color: "text.secondary" }} />}
        </IconButton>
        {rowIconOf(open ? FolderOpenOutlined : FolderOutlined, "workspace-folder-icon")}
        <Typography variant="body2" noWrap data-testid="workspace-folder-name">{node.name}</Typography>
      </Stack>
      {open && (node.children ?? []).map((child) => (
        child.kind === "dir"
          ? <WorkspaceFolderRow key={child.path} node={child} depth={depth + 1} expanded={expanded} onToggle={onToggle} rest={rest} />
          : <WorkspaceFileRow key={child.path} file={child} depth={depth + 1} hovered={rest.hovered} onHover={rest.onHover}
              onFileAction={rest.onFileAction} onRename={rest.onRename} onDelete={rest.onDelete} />
      ))}
    </Box>
  );
}

/**
 * The workspace browser panel: the swapped panel content over the member's
 * REAL paths. Desktop it renders in the sidebar slot; mobile it renders
 * inside the surface's workspace drawer. The card dialogs ride the same
 * panel: rename's dialog refusals render verbatim; delete carries its
 * plain-language confirm and its irreversible-in-V1 shape.
 */
export function WorkspaceBrowser({
  entries = null,
  loading = false,
  error = "",
  onReload = null,
  onFileAction = null,
  onRename = null,
  onDelete = null,
  persistScope = "",
  storage = null,
}) {
  const nodes = useMemo(() => workspaceTreeNodes(entries), [entries]);
  const storageLike = () => storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const key = expandedFoldersKeyOf(origin, persistScope);
  const [expanded, setExpanded] = useState(() => loadExpandedFolders(storageLike(), key));
  // The scope lands through props (the surface's identity seam): a changing
  // scope re-keys the state — one member's open folders never leak into
  // another's.
  useEffect(() => {
    setExpanded(loadExpandedFolders(storageLike(), key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persistScope]);
  const toggleFolder = (path) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      saveExpandedFolders(storageLike(), key, next);
      return next;
    });
  };
  const [hovered, setHovered] = useState(null);
  // The card dialogs of record: rename (the dialog carries the hub's refusal
  // verbatim) and delete (the plain-language confirm; the act is audited and
  // irreversible in V1 — no trash is invented).
  const [dialog, setDialog] = useState(null); // { mode: "rename"|"delete", file, name, busy, error }
  const closeDialog = () => setDialog(null);
  const openRename = (file) => setDialog({ mode: "rename", file, name: file.rawName ?? file.name, busy: false, error: "" });
  const openDelete = (file) => setDialog({ mode: "delete", file, busy: false, error: "" });
  const submitRename = async () => {
    setDialog((current) => ({ ...current, busy: true, error: "" }));
    try {
      await onRename?.(dialog.file.path, dialog.name);
      closeDialog();
    } catch (failure) {
      setDialog((current) => current && { ...current, busy: false, error: String(failure?.message ?? failure) });
    }
  };
  const submitDelete = async () => {
    setDialog((current) => ({ ...current, busy: true, error: "" }));
    try {
      await onDelete?.(dialog.file.path);
      closeDialog();
    } catch (failure) {
      setDialog((current) => current && { ...current, busy: false, error: String(failure?.message ?? failure) });
    }
  };
  const rest = { hovered, onHover: setHovered, onFileAction, onRename: openRename, onDelete: openDelete };
  const empty = treeIsEmpty(nodes);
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
      {!loading && !error && nodes.map((node) => (
        node.kind === "dir"
          ? <WorkspaceFolderRow key={node.path} node={node} expanded={expanded} onToggle={toggleFolder} rest={rest} />
          : <WorkspaceFileRow key={node.path} file={node} hovered={hovered} onHover={setHovered}
              onFileAction={onFileAction} onRename={openRename} onDelete={openDelete} />
      ))}
      <Dialog data-testid="workspace-rename-dialog" open={dialog?.mode === "rename"} onClose={closeDialog}>
        <DialogTitle>Rename “{dialog?.file?.name ?? ""}”</DialogTitle>
        <DialogContent>
          <TextField
            data-testid="workspace-rename-input"
            autoFocus
            fullWidth
            size="small"
            label="New name"
            value={dialog?.name ?? ""}
            onChange={(event) => setDialog((current) => current && { ...current, name: event.target.value })}
            sx={{ mt: 0.5 }}
          />
          {dialog?.error && (
            <Typography data-testid="workspace-rename-error" variant="caption" color="error" sx={{ display: "block", mt: 1 }}>
              {dialog.error}
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button size="small" onClick={closeDialog} sx={{ textTransform: "none" }}>Cancel</Button>
          <Button size="small" data-testid="workspace-rename-submit" onClick={submitRename} disabled={dialog?.busy} sx={{ textTransform: "none" }}>
            Rename
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog data-testid="workspace-delete-dialog" open={dialog?.mode === "delete"} onClose={closeDialog}>
        <DialogTitle>Delete “{dialog?.file?.name ?? ""}”?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            {dialog?.mode === "delete" && dialog?.file?.path ? `This removes “${dialog.file.path}” from your workspace.` : ""}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            This cannot be undone — deleted files do not come back.
          </Typography>
          {dialog?.error && (
            <Typography data-testid="workspace-delete-error" variant="caption" color="error" sx={{ display: "block", mt: 1 }}>
              {dialog.error}
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button size="small" onClick={closeDialog} sx={{ textTransform: "none" }}>Cancel</Button>
          <Button size="small" color="error" data-testid="workspace-delete-confirm" onClick={submitDelete} disabled={dialog?.busy} sx={{ textTransform: "none" }}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default WorkspaceBrowser;
