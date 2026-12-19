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
// - Row-hover actions (PORCH-278): hovering a row renders exactly the eye
//   (view) and the kebab inline on the row — files and folders alike. The
//   kebab expands the remaining operations IN-ROW, overlaying the name
//   area (files: save, rename, delete; folders: rename, delete), and
//   collapses on outside click, Escape, or a second kebab click. The eye
//   invokes the type-appropriate view law (images open the shared
//   full-screen viewer; html opens the new-tab virtual-directory serving;
//   other types ordinary view; a folder's eye opens the folder). The
//   fly-out hover card is retired entirely; the meta display died with it.
// - Pointer cursor of record: every workspace row renders the pointer
//   (hand) cursor for mouse users, folders included; the text/I-beam
//   cursor never renders on a row.
// - PORCH-245: an IMAGE row's view of record — the row click, the eye,
//   and the row menu's View open the shipped posts full-screen viewer
//   (PhotoViewer) over the workspace surface in its single-image shape,
//   riding the member-scoped serving route for every fetch. The html
//   family keeps its PORCH-240 new-tab law; every other family keeps the
//   blob view/download dispatch; video is outside the ruling.
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  GlobalStyles,
  IconButton,
  Menu,
  MenuItem,
  Stack,
  TextField,
  Typography,
  CircularProgress,
} from "@mui/material";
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
import MoreHorizOutlined from "@mui/icons-material/MoreHorizOutlined";
import {
  FILE_ROW_DROPPABLE,
  destinationOf,
  expandedFoldersKeyOf,
  fileIconKindOf,
  isHtmlFamilyOf,
  loadExpandedFolders,
  parentOf,
  saveExpandedFolders,
  treeIsEmpty,
  workspaceTreeNodes,
} from "./agent-workspace.js";
// PORCH-278: the retired hover card's provenance screen rode
// @porchlight/shared/title-hygiene — the card is gone, so no provenance
// display composes anywhere in the panel (the attribution substrate stays
// machinery-side).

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

function rowIconOf(Icon, testid, state = undefined) {
  // PORCH-277: a folder icon may carry its open/closed state as a data
  // attribute (the state-reactive marker the DOM sweep checks); file-type
  // icons carry no state.
  const stateAttr = state === undefined ? {} : { "data-open": state ? "true" : "false" };
  return <Icon data-testid={testid} {...stateAttr} sx={{ fontSize: "1rem", color: "text.secondary", flexShrink: 0 }} />;
}

/* ────────── PORCH-278: the row-hover affordance — the eye, the kebab, the in-row ops ────────── */


/** The drag payload prefix of record: the workspace tree is the only
 * reader of its own payload — a conversation drag (the projects panel's
 * text/plain row id) never moves a file, and a workspace drag never
 * re-files a conversation. */
const WORKSPACE_DRAG_PREFIX = "workspace-move:";
/** The touch long-press window of record (the same arm window the
 * reactions machine uses): held-and-still opens the row menu; held-and-
 * moved lifts the drag. */
const LONG_PRESS_MS = 450;
const dragPayloadOf = (path) => `${WORKSPACE_DRAG_PREFIX}${path ?? ""}`;

/** The dragged workspace path of a text/plain payload — ours only. */
function draggedPathOf(text) {
  return typeof text === "string" && text.startsWith(WORKSPACE_DRAG_PREFIX)
    ? text.slice(WORKSPACE_DRAG_PREFIX.length) || null
    : null;
}

/** The settle window of record for the row animations (presentation only —
 * the animation adds no data flow and never reorders beyond the real
 * tree). */
const ANIMATION_SETTLE_MS = 700;

/** The eye view of record (PORCH-278): the hover trigger's view action
 * per row class — an IMAGE's eye hands the file entry to the full-screen
 * viewer mount (PORCH-245); the html family keeps its PORCH-240 new-tab
 * dispatch through the ordinary view action; every other family keeps the
 * blob view dispatch. Folders never carry the file-eye law (the folder
 * row resolves its own eye to the open action). */
function viewOf({ file, kind, onFileAction, onImageView }) {
  if (onImageView && kind === "image") onImageView(file);
  else onFileAction?.(file.path, "view", file.rawName);
}

/** One row's in-line hover triggers of record (PORCH-278): exactly the eye
 * (view) and the kebab ("...") render, no text labels, no tooltips, no
 * fly-out panel anywhere. The kebab click expands the remaining operations
 * IN-ROW (the ops overlay the name area) and a second kebab click
 * collapses; the browser collapses on outside click and Escape too. Every
 * trigger carries the pointer cursor the panel's cursor law requires. */
function RowHoverTriggers({ file, onEye, onKebab }) {
  const stop = (event) => event.stopPropagation();
  // PORCH-277: the triggers carry NO bounding box of their own — a fixed
  // 20×20 transparent button (no MUI hover circle, no theme padding) so
  // hovering a row never changes the browser's size by a pixel.
  const boxSx = {
    width: 20, height: 20, p: 0, borderRadius: 1,
    color: "text.secondary", bgcolor: "transparent",
    "&:hover": { bgcolor: "transparent", color: "text.primary" },
    "@media (hover: none)": { "&:hover": { bgcolor: "transparent" } },
  };
  return (
    <>
      <IconButton size="small" disableRipple data-testid="workspace-row-eye" aria-label="View" onPointerDown={stop} onClick={onEye}
        sx={boxSx}><VisibilityOutlined sx={{ fontSize: "1rem" }} /></IconButton>
      <IconButton size="small" disableRipple data-testid="workspace-row-kebab" aria-label="More actions" onPointerDown={stop}
        onClick={(event) => { stop(event); onKebab?.(file.path); }}
        sx={boxSx}><MoreHorizOutlined sx={{ fontSize: "1rem" }} /></IconButton>
    </>
  );
}

/** One row's expanded kebab ops of record (PORCH-278): the remaining
 * operations expand IN-ROW, overlaying the name area (the type icon stays
 * put). Files carry save, rename, delete; folders carry rename, delete —
 * through the SAME member-acting handlers the context menu runs (one
 * operation set, three triggers: the eye, the kebab, the context menu).
 * Invoking an operation closes the expansion. */
function RowKebabOps({ file, controls }) {
  const run = (invocation) => {
    if (invocation) invocation();
    controls?.closeKebab?.();
  };
  const iconSx = { fontSize: "1.05rem" };
  return (
    <Stack direction="row" spacing={0.25} alignItems="center" onPointerDown={(event) => event.stopPropagation()}
      sx={{ position: "absolute", inset: 0, zIndex: 13, justifyContent: "flex-end", bgcolor: "background.paper", pr: 0.5 }}>
      {file.kind !== "dir" && (
        <IconButton size="small" data-testid="workspace-file-download" aria-label="Save" disabled={!controls?.onFileAction}
          onClick={() => run(() => controls?.onFileAction?.(file.path, "download", file.rawName))}>
          <DownloadOutlined sx={iconSx} />
        </IconButton>
      )}
      <IconButton size="small" data-testid="workspace-file-rename" aria-label="Rename" disabled={!controls?.onRename}
        onClick={() => run(() => controls?.onRename?.(file))}>
        <DriveFileRenameOutlineOutlined sx={iconSx} />
      </IconButton>
      <IconButton size="small" data-testid="workspace-file-delete" aria-label="Delete" disabled={!controls?.onDelete}
        onClick={() => run(() => controls?.onDelete?.(file))}>
        <DeleteOutlineOutlined sx={iconSx} />
      </IconButton>
    </Stack>
  );
}

/** One file row: bare of record — the type prefix icon and the file name
 * without its extension, and NOTHING else at rest. PORCH-278: hovering
 * renders exactly the eye (view) and the kebab inline on the row; the
 * kebab expands the remaining operations IN-ROW overlaying the name area,
 * collapsing on outside click, Escape, or a second kebab click. The row
 * carries the pointer cursor of record (never the text/I-beam). No hover
 * card renders anywhere (the fly-out card is retired of record). The html
 * family's row click (PORCH-240) IS the view action: the page opens live
 * in a new browser tab at its member-scoped URL. PORCH-245: an image's
 * row click IS the view action of record — it opens the shipped
 * full-screen viewer over the workspace surface. PORCH-248: the row
 * drags (the native gesture) onto a folder to move in; right-click and
 * long-press open the row menu (the third trigger over the SAME member
 * operation set). A ghost row (the presentation of a change that just
 * left) renders dim and fades out — no pointer, no data of its own. */
function WorkspaceFileRow({ file, depth = 0, hovered, onHover, onFileAction, onImageView, onRename, onDelete, controls }) {
  const kind = fileIconKindOf(file);
  const Icon = ICON_BY_KIND[kind] ?? ICON_BY_KIND.file;
  const show = !file.ghost && hovered === file.path;
  const kebabOpen = !file.ghost && controls?.kebab === file.path;
  const click = () => {
    if (file.ghost) return;
    // PORCH-240: the html family's row click IS the view action — the page
    // opens live in a new browser tab at its member-scoped URL.
    // PORCH-245: an image's row click IS the view action of record — it
    // opens the shipped full-screen viewer over the workspace surface.
    // Every other family's view rides the eye and the row menu.
    if (isHtmlFamilyOf(file)) onFileAction?.(file.path, "view", file.rawName);
    else if (kind === "image" && onImageView) onImageView(file);
  };
  return (
    <Box position="relative" data-kebab-scope={kebabOpen ? "row" : undefined}
      onMouseEnter={() => onHover(file.path)} onMouseLeave={() => onHover(null)}
      sx={file.ghost ? { pointerEvents: "none" } : undefined}>
      <Stack data-testid={file.ghost ? "workspace-ghost-row" : "workspace-file"} data-path={file.path}
        data-drop-zone={FILE_ROW_DROPPABLE} data-row-kind="file"
        direction="row" spacing={0.75} alignItems="center"
        onClick={click}
        draggable={!file.ghost}
        onDragStart={(event) => {
          event.dataTransfer.setData("text/plain", dragPayloadOf(file.path));
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(event) => {
          // A file row is not a drop target of record: the drop is refused
          // here and never composes a root move (the deliberate no-op of
          // the file-to-file gesture).
          if (!event.dataTransfer.types.includes("text/plain")) return;
          event.stopPropagation();
        }}
        onContextMenu={(event) => { event.preventDefault(); controls?.onRowMenu?.(file.path, event.clientX, event.clientY); }}
        onTouchStart={controls?.onTouchRowStart ? (event) => controls.onTouchRowStart(file.path)(event) : undefined}
        sx={{
          // PORCH-277: file rows drop the bottom border — the separator
          // lines are unnecessary noise in a file browser.
          py: "5px", pr: 0.5, pl: `${8 + depth * 14}px`, minWidth: 0, cursor: "pointer",
          ...(file.ghost ? { opacity: 0.4, pointerEvents: "none", animation: "wsWorkspaceLeave 420ms ease forwards"
            , "@media (prefers-reduced-motion: reduce)": { animation: "none" } }
            : controls?.arrived?.has(file.path) ? { animation: "wsWorkspaceArrive 260ms ease"
              , "@media (prefers-reduced-motion: reduce)": { animation: "none" } } : {}),
        }}>
        {rowIconOf(Icon, file.ghost ? "workspace-ghost-icon" : "workspace-file-icon")}
        <Box sx={{ position: "relative", flex: 1, minWidth: 0 }}>
          <Typography variant="body2" noWrap data-testid="workspace-file-name" sx={file.ghost ? { fontStyle: "italic", color: "text.disabled" } : undefined}>
            {file.name}
          </Typography>
          {kebabOpen && <RowKebabOps file={file} controls={controls} />}
        </Box>
        {show && (
          <Stack direction="row" alignItems="center" sx={{ flexShrink: 0 }} data-testid="workspace-row-triggers">
            <RowHoverTriggers
              file={file}
              onEye={() => viewOf({ file, kind, onFileAction, onImageView })}
              onKebab={(path) => controls?.onKebab?.(path)}
            />
          </Stack>
        )}
      </Stack>
    </Box>
  );
}

/** One folder row: the real directory — expand/collapse rides the row (the
 * bare row IS the affordance; PORCH-277: the folder icon is the open/close
 * indicator of record — the open-folder variant when expanded, the
 * closed-folder variant when collapsed — and no chevron/caret exists on
 * any row); the open/closed state persists. PORCH-278: hovering renders
 * exactly the eye and the kebab inline — the folder's eye resolves to the
 * folder's native open action (a closed folder opens; the one-click-open
 * law carries through the eye), the kebab expands rename and delete
 * IN-ROW overlaying the name area, collapsing on outside click, Escape,
 * or a second kebab click; the pointer cursor carries (never the
 * text/I-beam); no hover card renders anywhere. PORCH-248: the row IS the
 * drop target of record — a dragged file (or a dragged folder) released
 * here moves into this folder through the member-acting move route;
 * right-click/long-press open the row menu, the third trigger over the
 * same operation set. A ghosted folder (one whose subtree just re-homed
 * or was removed) renders fading, with no data of its own. */
function WorkspaceFolderRow({ node, depth = 0, expanded, onToggle, controls, rest }) {
  const open = expanded.has(node.path);
  const ctl = controls ?? rest;
  const ghost = node.ghost === true;
  const hovered = !ghost && ctl?.hovered === node.path;
  const kebabOpen = !ghost && ctl?.kebab === node.path;
  const dropTarget = !ghost && ctl?.dragOver === node.path;
  return (
    <Box>
      <Box position="relative" data-kebab-scope={kebabOpen ? "row" : undefined} sx={ghost ? { pointerEvents: "none" } : undefined}>
        <Stack data-testid="workspace-folder" data-path={node.path} data-drop-zone={node.path} data-row-kind="folder"
          direction="row" spacing={0.25} alignItems="center"
          onClick={() => { if (!ghost) onToggle(node.path); }}
          draggable={!ghost}
          onDragStart={(event) => {
            event.dataTransfer.setData("text/plain", dragPayloadOf(node.path));
            event.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={(event) => {
            if (ghost || !event.dataTransfer.types.includes("text/plain")) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = "move";
            ctl?.setDragOver?.(node.path);
          }}
          onDragLeave={() => { if (ctl?.dragOver === node.path) ctl?.setDragOver?.(null); }}
          onDrop={(event) => {
            if (ghost) return;
            event.preventDefault();
            event.stopPropagation();
            ctl?.setDragOver?.(null);
            if (!ctl?.onMove) return;
            const from = draggedPathOf(event.dataTransfer.getData("text/plain"));
            if (!from) return; // a foreign drag never moves a file
            const destination = destinationOf(from, node.path);
            if (destination === null) return; // the honest no-op — nothing moved, nothing called
            void ctl.onMove(from, destination);
          }}
          onContextMenu={(event) => { if (ghost) return; event.preventDefault(); ctl?.onRowMenu?.(node.path, event.clientX, event.clientY); }}
          onTouchStart={ctl?.onTouchRowStart ? (event) => ctl.onTouchRowStart(node.path)(event) : undefined}
          sx={{
            // PORCH-277: directory rows carry a 5px left padding so the
            // folder's name never sits flush; the row border is gone
            // (separators read as noise in a file browser).
            py: "5px", pr: 0.5, pl: `${depth * 14 + 5}px`, minWidth: 0, cursor: "pointer",
            ...(ghost ? { opacity: 0.4, pointerEvents: "none", animation: "wsWorkspaceLeave 420ms ease forwards"
              , "@media (prefers-reduced-motion: reduce)": { animation: "none" } }
              : dropTarget ? { outline: "1px dashed", outlineColor: "primary.main", outlineOffset: "-4px" } : {}),
            ...(ctl?.arrived?.has(node.path) && !ghost ? { outline: "1px solid", outlineColor: "primary.main", outlineOffset: "-4px", animation: "wsWorkspaceArrive 260ms ease"
              , "@media (prefers-reduced-motion: reduce)": { animation: "none" } } : {}),
          }}>
          {rowIconOf(open ? FolderOpenOutlined : FolderOutlined, "workspace-folder-icon", open)}
          <Box sx={{ position: "relative", flex: 1, minWidth: 0 }}>
            <Typography variant="body2" noWrap data-testid="workspace-folder-name" sx={ghost ? { fontStyle: "italic", color: "text.disabled" } : undefined}>
              {node.name}
            </Typography>
            {kebabOpen && <RowKebabOps file={node} controls={ctl} />}
          </Box>
          {hovered && (
            <Stack direction="row" alignItems="center" sx={{ flexShrink: 0 }} data-testid="workspace-row-triggers">
              <RowHoverTriggers
                file={node}
                // The folder's eye is the folder's native open action: a
                // closed folder opens (the one-click-open law through the
                // eye); an already-open folder stays open.
                onEye={() => { if (!open) onToggle(node.path); }}
                onKebab={(path) => ctl?.onKebab?.(path)}
              />
            </Stack>
          )}
        </Stack>
      </Box>
      {open && (node.children ?? []).map((child) => (
        child.kind === "dir"
          ? <WorkspaceFolderRow key={child.path} node={child} depth={depth + 1} expanded={expanded} onToggle={onToggle} controls={ctl} />
          : <WorkspaceFileRow key={child.path} file={child} depth={depth + 1} hovered={ctl?.hovered} onHover={ctl?.onHover}
              onFileAction={ctl?.onFileAction} onImageView={ctl?.onImageView} onRename={ctl?.onRename} onDelete={ctl?.onDelete} controls={ctl} />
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
 *
 * PORCH-248 (the member drag-and-drop, the second trigger, and the
 * animated live tree):
 * - Drag-and-drop: a row drops onto a folder to move into it; onto the
 *   row's own containing folder (or the tree's root zone) to move up;
 *   released on a file row it is the deliberate no-op (no reorder — the
 *   store carries real paths, no per-folder ordering exists). Every drop
 *   composes ONE destination and moves through the member-acting move
 *   route (PUT /me/workspace/move) over the same jailed storage-seam move
 *   the agent's tool uses — the tree re-renders
 *   from the route's change envelope, and a refusal renders the hub's
 *   plain language in place with nothing half-landed.
 * - The row menu: right-click (long-press on touch) opens the SAME
 *   operation set the row-hover affordance carries (view/save/rename/delete on
 *   files; rename/delete on folders) through the same handlers — a second
 *   trigger, never a parallel mechanism.
 * - The live tree: the socket envelope applies in place (the pure
 *   entriesAfterEnvelope projection — never a poll, never a refetch) and
 *   the affected rows animate (arrivals settle in, departures fade out);
 *   reduced motion renders instantly.
 */
export function WorkspaceBrowser({
  entries = null,
  loading = false,
  error = "",
  onReload = null,
  onFileAction = null,
  onImageView = null,
  onRename = null,
  onDelete = null,
  onMove = null,
  persistScope = "",
  storage = null,
  pulse = null,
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
  // PORCH-278: the kebab expansion of record — the one row whose remaining
  // operations overlay its name area in-row. Collapse of record: outside
  // click, Escape, or a second kebab click (the onKebab toggle).
  const [kebab, setKebab] = useState(null);
  const onKebab = (path) => setKebab((current) => (current === path ? null : path));
  const closeKebab = () => setKebab(null);
  useEffect(() => {
    if (kebab == null || typeof document === "undefined") return undefined;
    const onKey = (event) => { if (event.key === "Escape") setKebab(null); };
    const onPointerDown = (event) => {
      const target = event?.target;
      if (!target || typeof target.closest !== "function" || !target.closest("[data-kebab-scope]")) setKebab(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [kebab]);

  // ── PORCH-248: the drop, the menu, and the row animations ──
  const [arrived, setArrived] = useState(() => new Set());
  const [ghosts, setGhosts] = useState([]); // the fading presentation of rows that just left
  const [dragOver, setDragOver] = useState(null); // null | "" (root) | folder path
  const [dropError, setDropError] = useState("");
  const [busyMove, setBusyMove] = useState(null);
  const [menu, setMenu] = useState(null); // { row, x, y } — the row menu's virtual anchor
  const [touchDrag, setTouchDrag] = useState(null);
  const touchRef = useRef(null);
  const pulseKeyRef = useRef(null);
  const moveTimerRef = useRef(null);

  // The row facts the menu and the drag target compose from (the render
  // tree's own rows — nothing invented; every path resolves to a real row
  // or the menu/entry simply never opens).
  const rowsByPath = useMemo(() => {
    const byPath = new Map();
    const walk = (level) => {
      for (const node of level ?? []) {
        byPath.set(node.path, node);
        if (node.kind === "dir") walk(node.children);
      }
    };
    walk(nodes);
    return byPath;
  }, [nodes]);

  // The pulse of record: the socket-driven change's row animation targets.
  // The ghost rows render beside the real read as presentation only — a
  // ghost whose folder no longer exists in the real tree renders nowhere
  // (never a false folder).
  useEffect(() => {
    if (!pulse || typeof pulse.key !== "string" || pulseKeyRef.current === pulse.key) return undefined;
    pulseKeyRef.current = pulse.key;
    setArrived(new Set(pulse.arrived ?? []));
    setGhosts((pulse.ghosts ?? []).filter((row) => row && typeof row.path === "string" && row.path));
    return undefined;
  }, [pulse]);
  // The animation is presentation-layer: after the settle window everything
  // renders as the real tree stands — no lingering state, no extra data.
  useEffect(() => {
    if (arrived.size === 0 && ghosts.length === 0) return undefined;
    const at = setTimeout(() => { setArrived(new Set()); setGhosts([]); }, ANIMATION_SETTLE_MS);
    return () => clearTimeout(at);
  }, [arrived, ghosts]);
  // A ghost file renders only where its tree still stands (its parent
  // folder row exists, or it lived at the root).
  const ghostRows = useMemo(() => (
    ghosts.filter((row) => {
      const parent = parentOf(row.path);
      return !parent || rowsByPath.has(parent);
    })
  ), [ghosts, rowsByPath]);
  const renderEntries = useMemo(() => (
    ghostRows.length === 0 || !Array.isArray(entries) ? entries : entries.concat(ghostRows.map((row) => ({ ...row, ghost: true })))
  ), [entries, ghostRows]);
  const renderNodes = useMemo(() => workspaceTreeNodes(renderEntries), [renderEntries]);

  // One member-acting move per moment: the drop composes the destination,
  // the route executes, and a refusal renders its plain language in place
  // (the tree never moved — the update rides the envelope, not the hope).
  const runMove = async (from, destination) => {
    if (!onMove) {
      setDropError("The hub has no workspace move surface wired yet — the drop moved nothing.");
      return;
    }
    setDropError("");
    setBusyMove(from);
    try {
      await onMove(from, destination);
    } catch (failure) {
      setDropError(String(failure?.message ?? failure ?? "The move did not go through — nothing moved."));
    } finally {
      setBusyMove(null);
    }
  };

  // ── the desktop drag (HTML5) + the touch drag (long-press machine) ──
  const targetAt = (x, y) => {
    const el = typeof document !== "undefined" ? document.elementFromPoint(x, y) : null;
    const zone = el?.closest?.("[data-drop-zone]");
    if (!zone) return null;
    return {
      zone: zone.getAttribute("data-drop-zone"),
      folder: zone.getAttribute("data-row-kind") === "folder",
    };
  };
  const clearTouch = () => {
    const state = touchRef.current;
    if (state?.timer) clearTimeout(state.timer);
    if (state) {
      document.removeEventListener("touchmove", state.move);
      document.removeEventListener("touchend", state.end);
      document.removeEventListener("touchcancel", state.cancel);
    }
    touchRef.current = null;
    setTouchDrag(null);
  };
  useEffect(() => () => clearTouch(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const onTouchRowStart = (path) => (event) => {
    if (typeof document === "undefined" || touchRef.current) return;
    const touch = event.touches?.[0];
    if (!touch) return;
    const startX = touch.clientX;
    const startY = touch.clientY;
    const state = {
      path,
      stage: "pressing",
      over: null,
      move: () => {},
      end: () => {},
      cancel: () => {},
      timer: setTimeout(() => { state.stage = "held"; }, LONG_PRESS_MS),
    };
    state.move = (moveEvent) => {
      const t = moveEvent.touches?.[0];
      if (!t) return;
      if (state.stage === "pressing") {
        // A press that slides before the arm window is a scroll — never a
        // gesture of record; the tree never fights the member's scroll.
        if (Math.hypot(t.clientX - startX, t.clientY - startY) > 10) clearTouch();
        return;
      }
      moveEvent.preventDefault();
      if (state.stage === "held" && Math.hypot(t.clientX - startX, t.clientY - startY) > 6) {
        state.stage = "dragging";
        setTouchDrag({ path });
      }
      if (state.stage === "dragging") {
        const target = targetAt(t.clientX, t.clientY);
        state.over = target;
        setDragOver(target && target.folder ? target.zone : target && target.zone === "" ? "" : null);
      }
    };
    state.end = (endEvent) => {
      const t = endEvent.changedTouches?.[0];
      const stage = state.stage;
      const over = state.over ?? (t ? targetAt(t.clientX, t.clientY) : null);
      clearTouch();
      if (!t) return;
      if (stage === "pressing") return; // released early: a tap, not a gesture of record
      if (stage === "held") {
        // The long-press of record without movement IS the row menu (the
        // touch form of the right-click; one trigger family, one operation
        // set).
        const row = rowsByPath.get(path);
        if (row) setMenu({ row, x: t.clientX, y: t.clientY });
        return;
      }
      if (!over) return;
      const destination = destinationOf(path, over.zone);
      if (destination === null) return; // the deliberate no-op: nothing moved
      void runMove(path, destination);
    };
    state.cancel = () => clearTouch();
    touchRef.current = state;
    document.addEventListener("touchmove", state.move, { passive: false });
    document.addEventListener("touchend", state.end);
    document.addEventListener("touchcancel", state.cancel);
  };
  const openRowMenu = (path, x, y) => {
    const row = rowsByPath.get(path);
    if (row) setMenu({ row, x, y });
  };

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
  const controls = {
    hovered,
    onHover: setHovered,
    onFileAction,
    onImageView,
    onRename: openRename,
    onDelete: openDelete,
    onMove: busyMove == null ? runMove : null,
    onRowMenu: openRowMenu,
    onTouchRowStart: touchDrag == null ? onTouchRowStart : null,
    setDragOver,
    dragOver,
    arrived,
    kebab,
    onKebab,
    closeKebab,
  };
  const empty = treeIsEmpty(renderNodes);
  return (
    <Box data-testid="workspace-panel" sx={{ width: "100%", display: "flex", flexDirection: "column", bgcolor: "background.paper", overflowY: "auto" }}>
      <GlobalStyles styles={{
        "@keyframes wsWorkspaceArrive": { from: { opacity: 0, transform: "translateY(-5px)" }, to: { opacity: 1, transform: "none" } },
        "@keyframes wsWorkspaceLeave": { from: { opacity: 0.4 }, to: { opacity: 0 } },
      }} />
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
      {dropError && (
        <Alert severity="warning" data-testid="workspace-drop-error" onClose={() => setDropError("")} sx={{ borderRadius: 0 }}>
          {dropError}
        </Alert>
      )}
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
      {/* The tree's root zone (PORCH-248): the drop of record for "drag it
          out" — a row released on the tree's own surface moves up to the
          workspace root through the same route. Folder rows carry the drop
          to themselves; file rows refuse the drop (the browser shows the
          not-allowed cursor — the deliberate no-op affordance). */}
      <Box
        data-testid="workspace-tree"
        data-drop-zone=""
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("text/plain") || busyMove != null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (dragOver !== "") setDragOver("");
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(null);
          if (busyMove != null) return;
          const from = draggedPathOf(event.dataTransfer.getData("text/plain"));
          if (!from) return; // a foreign drag never moves a file
          const destination = destinationOf(from, "");
          if (destination === null) return; // the honest no-op — nothing moved
          void runMove(from, destination);
        }}
        sx={{
          flex: 1,
          ...(dragOver === "" && touchDrag == null ? { outline: "1px dashed", outlineColor: "primary.main", outlineOffset: "-4px" } : {}),
        }}
      >
        {!loading && !error && renderNodes.map((node) => (
          node.kind === "dir"
            ? <WorkspaceFolderRow key={node.path} node={node} expanded={expanded} onToggle={toggleFolder} controls={controls} />
            : <WorkspaceFileRow key={node.path} file={node} hovered={hovered} onHover={setHovered}
                onFileAction={onFileAction} onImageView={onImageView} onRename={openRename} onDelete={openDelete} controls={controls} />
        ))}
      </Box>
      {/* The row menu of record (PORCH-248): right-click and touch
          long-press open the SAME operation set the row-hover affordance carries,
          through the same handlers — a second trigger, never a parallel
          mechanism. */}
      <Menu
        data-testid="workspace-row-menu"
        open={menu != null}
        onClose={() => setMenu(null)}
        anchorReference="anchorPosition"
        anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
        anchorOrigin={{ vertical: "top", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        disableAutoFocusItem
      >
        {menu?.row?.kind === "file" && (
          <>
            <MenuItem data-testid="workspace-menu-view" disabled={!onFileAction && !onImageView} disableRipple
              onClick={() => {
                const row = menu?.row;
                setMenu(null);
                // PORCH-245: an image's View rides the same viewer open the
                // row click and the eye carry — one view of
                // record per trigger, never a parallel mechanism.
                if (row && onImageView && fileIconKindOf(row) === "image") onImageView(row);
                else onFileAction?.(row?.path, "view", row?.rawName);
              }}>
              View
            </MenuItem>
            <MenuItem data-testid="workspace-menu-save" disabled={!onFileAction} disableRipple
              onClick={() => { setMenu(null); onFileAction?.(menu.row.path, "download", menu.row.rawName); }}>
              Save
            </MenuItem>
          </>
        )}
        <MenuItem data-testid="workspace-menu-rename" disabled={!onRename} disableRipple
          onClick={() => { const row = menu?.row; setMenu(null); openRename(row); }}>
          Rename
        </MenuItem>
        <MenuItem data-testid="workspace-menu-delete" disabled={!onDelete} disableRipple
          onClick={() => { const row = menu?.row; setMenu(null); openDelete(row); }}>
          Delete
        </MenuItem>
      </Menu>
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
            {dialog?.mode === "delete" && dialog?.file?.path
              ? (dialog.file.kind === "dir"
                ? `This removes “${dialog.file.path}” and every file inside it from your workspace.`
                : `This removes “${dialog.file.path}” from your workspace.`)
              : ""}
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
