// PORCH-222: the combined projects + workspace panel of record — the
// projects tab's reshaped content (Brian, Dec 16: "let's actually combine
// projects and workspace", "project conversations need to be clickable.
// also a lot smaller in the UI", "conversations automatically go into
// general"). Each project renders as a section carrying: the project's
// name with its small hover-gated "..." menu (the shipped kebab posture,
// PORCH-213 — the add-conversation affordance lives inside it); the
// project's conversations as compact clickable rows (a lot smaller than
// the conversations-tab rows — mockup-confirmed density) that open the
// conversation directly through the member-scoped deep-link family; and
// the project's workspace browser: the PORCH-I-013 pair-2 mirror's
// read-time projection for that project as a folder structure of open and
// closed folders (presentation only — the projection, path jail, serving,
// and store laws carry unchanged; no store reorganization).
//
// The unfiled group ("General" — the proposed name of record carried
// verbatim from the directive; no placeholder label ships) renders
// beneath the projects with the same section anatomy: the member's
// conversations belonging to no project plus the mirror's unfiled bucket.
//
// Membership: the member drags conversations to a project section or to
// General; a drop re-files through the ONE audited membership move (the
// same write path as the panel menus and the agent's self-management
// moves — nothing mints or duplicates). Kebab menus carry the same moves
// for keyboard use. One project per conversation at a time: the move
// service unfiles the conversation from every other project.
// View + download ride every workspace row (the private-eyes sweep law).

import React, { useEffect, useState } from "react";
import { Alert, Box, Button, CircularProgress, IconButton, Menu, MenuItem, Stack, TextField, Typography } from "@mui/material";
import AddOutlined from "@mui/icons-material/AddOutlined";
import MoreVert from "@mui/icons-material/MoreVert";
import WorkspacesOutlined from "@mui/icons-material/WorkspacesOutlined";
import DescriptionOutlined from "@mui/icons-material/DescriptionOutlined";
import ExpandMoreOutlined from "@mui/icons-material/ExpandMoreOutlined";
import ChevronRightOutlined from "@mui/icons-material/ChevronRightOutlined";
import VisibilityOutlined from "@mui/icons-material/VisibilityOutlined";
import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import { isMachineryTitle } from "@porchlight/shared/title-hygiene";

const PROJECT_NAME_MAX = 80;

function rowTitle(row) {
  const label = typeof row?.label === "string" && !isMachineryTitle(row.label) ? row.label : null;
  return label ?? (row?.origin ? "Branched conversation" : "New conversation");
}

/** The hover-gated kebab posture (the shipped chrome law, PORCH-213): no
 * always-visible control anywhere; each row carries a small "..." trigger
 * that renders on hover only, the actions living inside the menus. */
const KEBAB_REVEAL = {
	"& .projects-kebab": { opacity: 0 },
	"&:hover .projects-kebab": { opacity: 1 },
};

/** The compact row class of record for the projects panel (mockup-
 * confirmed density — "a lot smaller in the UI"): tighter padding, a
 * smaller label than the conversations-tab rows. */
const COMPACT_ROW = { py: "3px", minHeight: 0 };

/* ─────── the workspace folder tree (the pair-2 mirror's projection) ────── */

/** The file-to-tree composition of record: the mirror's per-project file
 * rows grouped by their real workspace paths into folder nodes. A file
 * at path "a/b/c.png" nests under a > b; the leaf carries the row's own
 * fields (path, name, size, at — the projection's shape, untouched).
 * Read-time presentation only: nothing reorganizes, nothing stores. */
function fileTreeOf(files = []) {
  const root = { name: "", folders: new Map(), files: [] };
  for (const file of files ?? []) {
    if (!file || typeof file.path !== "string" || !file.path) continue;
    const segments = file.path.split("/").filter(Boolean);
    if (segments.length <= 1) {
      root.files.push(file);
      continue;
    }
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      let child = node.folders.get(segment);
      if (!child) {
        child = { name: segment, folders: new Map(), files: [] };
        node.folders.set(segment, child);
      }
      node = child;
    }
    node.files.push(file);
  }
  return root;
}

/** One folder branch: open/closed (the ruled affordance), its nested
 * folders and files beneath it when open. Defaults open (the mockup's
 * open-folder presentation); toggling never re-files anything. */
function FolderBranch({ node, depth = 0, openByDefault = true, onFileAction }) {
  const [open, setOpen] = useState(openByDefault);
  // Folder names sort before files; each level alphabetical.
  const folders = [...node.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
  const files = [...node.files].sort((a, b) => String(a.path).localeCompare(String(b.path)));
  return (
    <Box sx={{ pl: depth === 0 ? 0 : 1.5 }} data-testid="projects-folder-branch">
      {folders.length + files.length === 0 ? null : (
        <Stack direction="row" alignItems="center" spacing={0.25}
          data-testid="projects-folder-row"
          onClick={() => setOpen((state) => !state)}
          sx={{ ...COMPACT_ROW, cursor: "pointer", userSelect: "none", minWidth: 0 }}>
          {open
            ? <ExpandMoreOutlined sx={{ fontSize: "0.95rem", color: "text.secondary" }} />
            : <ChevronRightOutlined sx={{ fontSize: "0.95rem", color: "text.secondary" }} />}
          <Typography variant="body2" sx={{ fontSize: "0.78rem", fontWeight: 500, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {node.name}
          </Typography>
        </Stack>
      )}
      {open && (
        <>
          {folders.map((child) => (
            <FolderBranch key={child.name} node={child} depth={depth + 1} openByDefault={openByDefault} onFileAction={onFileAction} />
          ))}
          {files.map((file) => (
            <Stack key={file.path} direction="row" alignItems="center" spacing={0.25}
              data-testid="projects-file-row" sx={{ ...COMPACT_ROW, pl: depth === 0 ? 2.5 : 2.9, minWidth: 0 }}>
              <DescriptionOutlined sx={{ fontSize: "0.9rem", color: "text.secondary", flexShrink: 0 }} />
              <Typography variant="body2" sx={{ fontSize: "0.78rem", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {file.name ?? String(file.path).split("/").pop()}
              </Typography>
              <Box sx={{ flex: 1 }} />
              <Button size="small" data-testid="projects-file-view" startIcon={<VisibilityOutlined sx={{ fontSize: "0.8rem" }} />}
                disabled={!onFileAction} onClick={() => onFileAction?.(file.path, "view", file.name)}
                sx={{ textTransform: "none", minWidth: 0, px: 0.5, py: 0, fontSize: "0.72rem" }}>View</Button>
              <Button size="small" data-testid="projects-file-download" startIcon={<DownloadOutlined sx={{ fontSize: "0.8rem" }} />}
                disabled={!onFileAction} onClick={() => onFileAction?.(file.path, "download", file.name)}
                sx={{ textTransform: "none", minWidth: 0, px: 0.5, py: 0, fontSize: "0.72rem" }}>Save</Button>
            </Stack>
          ))}
        </>
      )}
    </Box>
  );
}

/* ─────────────────── the membership sections (projects) ─────────────────── */

/** One compact membership row: clickable (opens the conversation through
 * the deep-link family), draggable (the re-file affordance), its small
 * hover kebab carrying the move actions. The row the member is viewing
 * right now (the surface's open conversation) carries the highlight of
 * record — the active row renders visually distinct wherever it lives
 * in the panel (Brian, Dec 16, live use: "make sure that the current
 * conversation is highlighted when viewing it from the projects tab"). */
function ProjectConversationRow({ row, projects, currentId, active = false, busy, onOpen, onMove }) {
  const [rowMenu, setRowMenu] = useState(null);
  const disabled = Boolean(busy);
  return (
    <Stack
      key={row.id}
      direction="row"
      alignItems="center"
      justifyContent="space-between"
      data-testid="projects-conversation-row"
      data-conversation-id={row.id}
      data-active={active ? "true" : undefined}
      aria-current={active ? "true" : undefined}
      draggable={!disabled}
      onDragStart={(event) => {
        event.dataTransfer.setData("text/plain", row.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onClick={(event) => {
        if (event.defaultPrevented) return;
        onOpen?.(row.id);
      }}
      sx={KEBAB_REVEAL}
    >
      <Typography variant="body2"
        sx={{ fontSize: "0.8rem",
          ...(active ? { fontWeight: 600 } : {}),
          color: active ? "primary.main" : "inherit",
          minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "pointer" }}>
        {rowTitle(row)}
      </Typography>
      <IconButton
        className="projects-kebab"
        size="small"
        data-testid="projects-conversation-menu"
        aria-label={`${rowTitle(row)} actions`}
        disabled={disabled}
        onClick={(event) => { event.stopPropagation(); setRowMenu(event.currentTarget); }}
      >
        <MoreVert sx={{ fontSize: "0.95rem" }} />
      </IconButton>
      {rowMenu && (
        <Menu
          data-testid="projects-conversation-menu-paper"
          anchorEl={rowMenu} open onClose={() => setRowMenu(null)}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
          onClick={(event) => event.stopPropagation()}
        >
          {projects.filter((project) => project.id !== currentId).map((project) => (
            <MenuItem
              key={project.id}
              data-testid="projects-conversation-move"
              disabled={disabled}
              disableRipple
              onClick={() => { setRowMenu(null); onMove?.(row.id, project.id); }}
            >
              Move to {project.name}
            </MenuItem>
          ))}
          {currentId != null && (
            <MenuItem
              data-testid="projects-conversation-unfile"
              disabled={disabled}
              disableRipple
              onClick={() => { setRowMenu(null); onMove?.(row.id, null); }}
            >
              Move to General
            </MenuItem>
          )}
        </Menu>
      )}
    </Stack>
  );
}

/** The add-conversation picker (inside the section's "..." menu): the
 * member's conversations not currently belonging to this section.
 * Choosing one re-files through the membership move. */
function AddConversationPicker({ conversations, membersOf, busy, onPick }) {
  const ids = new Set(membersOf.map((row) => row?.id));
  const candidates = (Array.isArray(conversations) ? conversations : []).filter((row) => row?.id && !ids.has(row.id));
  if (candidates.length === 0) {
    return (
      <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }} data-testid="projects-add-empty">
        Every conversation of yours is already filed here.
      </Typography>
    );
  }
  return (
    <Stack spacing={0.25} sx={{ mt: 0.75 }} data-testid="projects-add-picker">
      {candidates.map((row) => (
        <MenuItem
          key={row.id}
          data-testid="projects-add-candidate"
          dense
          disabled={Boolean(busy)}
          onClick={() => onPick?.(row.id)}
        >
          <Typography variant="body2" sx={{ fontSize: "0.8rem" }} noWrap>{rowTitle(row)}</Typography>
        </MenuItem>
      ))}
    </Stack>
  );
}

/**
 * One membership section — a project, or the unfiled group (the ruled
 * "General"). Carries the name with its hover "..." menu, the compact
 * clickable conversation rows, and the section's workspace browser. A
 * drop target: dragging a conversation here re-files it through the ONE
 * audited membership move (projectId null for General = the unfiled
 * group). Project sections minimize by default (Brian, Dec 16, live
 * use: "Projects should be minimized by default") while General — the
 * member's standing home for fresh conversations — expands by default
 * (Brian, Dec 16, live use: "On the projects tab, 'General' should not
 * be minimized by default"): the chevron-titled header
 * toggles the body — rows, "+ conversation" affordance, browser — open
 * or closed; the expansion is the panel's controlled state so the
 * section the member is working in opens with it. The "+ conversation"
 * affordance (Brian, Dec 16, live use) starts a NEW conversation filed
 * into this section through the audited move — bottom of each project;
 * the top of General (the "at the top of the general project" CTA).
 */
function ProjectSection({ project, conversations, mirrorBucket, busy, onPick, onMove, onOpen, onStart, onFileAction, open = false, onToggle = null, addCtaPosition = "bottom", activeId = null, testids }) {
  const [projectMenu, setProjectMenu] = useState(null);
  const [picking, setPicking] = useState(false);
  const [draggedOver, setDraggedOver] = useState(false);
  const membersOf = Array.isArray(project.members) ? project.members : [];
  const disabled = Boolean(busy);
  const startHere = () => onStart?.(project.id ?? null);
  const addCta = typeof onStart === "function" ? (
    <Button size="small" disabled={disabled} data-testid={testids.addCta}
      onClick={startHere}
      sx={{ textTransform: "none", fontSize: "0.78rem", color: "text.secondary", justifyContent: "flex-start", px: 0.75, minWidth: 0, bgcolor: "transparent", boxShadow: "none" }}>
      + conversation
    </Button>
  ) : null;
  return (
    <Box
      data-testid={testids.section}
      project-id={project.id ?? "general"}
      onDragOver={(event) => {
        if (disabled) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDragEnter={(event) => {
        if (disabled || !event.dataTransfer.types.includes("text/plain")) return;
        event.preventDefault();
        event.stopPropagation();
        setDraggedOver(true);
      }}
      onDragLeave={(event) => {
        if (!draggedOver) return;
        event.stopPropagation();
        setDraggedOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDraggedOver(false);
        const conversationId = event.dataTransfer.getData("text/plain");
        if (conversationId) onMove?.(conversationId, project.id ?? null);
      }}
      sx={{
        borderBottom: "1px solid", borderColor: "divider", pb: 1, mb: 1,
        ...(draggedOver ? { outline: "1px dashed", outlineColor: "primary.main", outlineOffset: "-4px" } : {}),
      }}
    >
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ ...KEBAB_REVEAL, minWidth: 0 }}>
        <Stack direction="row" alignItems="center" spacing={0.25} data-testid={testids.toggle}
          onClick={(event) => { event.stopPropagation(); onToggle?.(); }}
          sx={{ cursor: "pointer", userSelect: "none", minWidth: 0, py: "2px" }}>
          {open
            ? <ExpandMoreOutlined sx={{ fontSize: "1rem", color: "text.secondary" }} />
            : <ChevronRightOutlined sx={{ fontSize: "1rem", color: "text.secondary" }} />}
          <Typography variant="subtitle2" sx={{ fontWeight: 600, fontSize: "0.85rem", display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
            <WorkspacesOutlined sx={{ fontSize: "1rem", color: "text.secondary" }} /> {project.name}
          </Typography>
        </Stack>
        <IconButton
          className="projects-kebab"
          size="small"
          data-testid={testids.menu}
          aria-label={`${project.name} actions`}
          disabled={disabled}
          sx={{ ml: 0.5, mr: -0.5 }}
          onClick={(event) => setProjectMenu(event.currentTarget)}
        >
          <MoreVert sx={{ fontSize: "1rem" }} />
        </IconButton>
        <Menu
          data-testid={testids.menuPaper}
          anchorEl={projectMenu} open={Boolean(projectMenu)}
          onClose={() => setProjectMenu(null)}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        >
          <MenuItem
            data-testid={testids.add}
            disabled={disabled}
            disableRipple
            onClick={() => { setProjectMenu(null); setPicking((state) => !state); }}
          >
            <AddOutlined fontSize="small" sx={{ mr: 1.5, color: "text.secondary" }} /> Add a conversation
          </MenuItem>
        </Menu>
      </Stack>
      {open && (
        <>
          {addCtaPosition === "top" && addCta}
          {membersOf.length === 0 ? (
            <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.25, fontSize: "0.8rem" }} data-testid={testids.empty}>
              No conversations here yet — drag one onto {project.name}, or ask your agent to file one.
            </Typography>
          ) : (
            <Stack sx={{ mt: 0.25 }}>
              {membersOf.map((row) => (
                <ProjectConversationRow key={row.id} row={row} projects={project.others ?? []} currentId={project.id ?? null}
                  active={row.id === activeId}
                  busy={busy} onOpen={onOpen} onMove={onMove} />
              ))}
            </Stack>
          )}
          {picking && (
            <Box sx={{ pl: 1.5 }} data-testid={testids.addPicker}>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>Add a conversation to {project.name}</Typography>
              <AddConversationPicker conversations={conversations} membersOf={membersOf} busy={busy}
                onPick={(conversationId) => { setPicking(false); onPick?.(conversationId); }} />
            </Box>
          )}
          {mirrorBucket.length > 0 && (
            <Box sx={{ mt: 0.75, pl: 0.5 }} data-testid={testids.browser}>
              <FolderBranch node={fileTreeOf(mirrorBucket)} onFileAction={onFileAction} />
            </Box>
          )}
          {addCtaPosition === "bottom" && addCta}
        </>
      )}
    </Box>
  );
}

/** The section the member is currently working in: the open
 * conversation's owning project ("memberproject_1"), "general" for an
 * unfiled conversation, null when nothing is open (or the id matches no
 * row the panel carries). Read-time resolution over the member's own
 * panels — nothing mints, nothing re-files. */
function activeSectionOf(activeId, rows, conversationRows) {
  if (!activeId) return null;
  for (const project of rows) {
    const members = Array.isArray(project.conversations) ? project.conversations : [];
    if (members.some((member) => member?.id === activeId)) return String(project.id);
  }
  return conversationRows.some((row) => row?.id === activeId) ? "general" : null;
}

/** The default expansion of record (the Dec 16 amendment, live use:
 * "On the projects tab, 'General' should not be minimized by default"):
 * the unfiled group (General) is open on every entry — it is the
 * member's standing home for fresh conversations, so its rows,
 * browser, and "+ conversation" CTA are visible without a toggle — and
 * the ACTIVE conversation's project section opens alongside it (a
 * "general" active section needs no companion entry; General is the
 * open section when the member works there). A project section with no
 * active conversation inside stays minimized — the shipped law. */
function defaultExpanded(activeSectionKey) {
  return activeSectionKey && activeSectionKey !== "general"
    ? new Set(["general", activeSectionKey])
    : new Set(["general"]);
}

/**
 * The combined projects + workspace panel of record. Refusals render
 * verbatim in the panel's error row; every write rides the section
 * callbacks the surface wires (all of them the audited membership move
 * or the create vertical). Project sections minimize by default (Brian,
 * Dec 16, live use: "Projects should be minimized by default") with the
 * active conversation's section opening alongside; General expands by
 * default on every entry (Brian, Dec 16, live use: "On the projects
 * tab, 'General' should not be minimized by default" — the member's
 * standing home for fresh conversations never ships collapsed) — the
 * expansion is uncontrolled state seeded by that law (General always,
 * with the section the member is working in opening alongside it; the
 * highlight of record is visible without hunting), resynced when the
 * active conversation changes; `expandedIds` overrides it (controlled,
 * for deep-link and render consumers). "+ conversation" starts a NEW
 * conversation filed into the section through the audited move — bottom
 * of each project, top of General.
 */
export function ProjectsPanel({ projects = null, conversations = [], mirror = null, loading = false, error = "", busy = null, onCreate = null, onMoveConversation = null, onOpenConversation = null, onStartConversation = null, onReload = null, onFileAction = null, activeId = null, expandedIds = null }) {
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState("");
  const rows = Array.isArray(projects) ? projects : [];
  const conversationRows = Array.isArray(conversations) ? conversations : [];

  // The expansion state of record (the Dec 16 amendment, live use: "On
  // the projects tab, 'General' should not be minimized by default"):
  // keyed by section (String(project.id), or "general" for the unfiled
  // group). General is seeded OPEN on every entry (rows and the "
  // conversation" CTA visible without a toggle); the ACTIVE
  // conversation's project section opens alongside it (project sections
  // keep the shipped minimize-by-default law); toggling is local; a
  // controlled `expandedIds` carries its Set verbatim when provided.
  const activeSectionKey = activeSectionOf(activeId, rows, conversationRows);
  const [expandedState, setExpandedState] = useState(() => defaultExpanded(activeSectionKey));
  useEffect(() => {
    setExpandedState(defaultExpanded(activeSectionKey));
  }, [activeSectionKey]);
  const expanded = Array.isArray(expandedIds) ? new Set(expandedIds.map(String)) : expandedState;
  const toggleSection = (key) => setExpandedState((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  // The unfiled group of record: the member's conversations belonging to
  // no project ("conversations automatically go into general" — the
  // default membership is implicit; no invented row, the conversation
  // list's own projections joined).
  const filedIds = new Set(rows.flatMap((project) => (Array.isArray(project.conversations) ? project.conversations : [])
    .filter(Boolean)
    .map((row) => row.id)));
  const unfiled = conversationRows.filter((row) => row?.id && !filedIds.has(row.id));

  const mirrorProjects = Array.isArray(mirror?.projects) ? mirror.projects : [];
  const bucketFor = (projectId, name) => {
    if (projectId) {
      return (mirrorProjects.find((row) => row.id === projectId)?.files) ?? [];
    }
    return Array.isArray(mirror?.unfiled) ? mirror.unfiled : [];
  };

  const commit = async () => {
    const name = draft.trim();
    if (!name) return;
    try {
      await onCreate?.(name);
      setDraft("");
      setCreating(false);
    } catch {
      // The refusal renders verbatim in the panel's error row (the
      // member's draft preserved — the edit never carries it away).
    }
  };

  return (
    <Box data-testid="projects-panel" sx={{ width: "100%", display: "flex", flexDirection: "column", bgcolor: "background.paper", overflowY: "auto" }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1.5, py: 1, borderBottom: "1px solid", borderColor: "divider" }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 0.5 }}>
          <WorkspacesOutlined sx={{ fontSize: "1.1rem" }} /> Projects
        </Typography>
        <Stack direction="row" spacing={0.5}>
          {typeof onCreate === "function" && (
            <Button size="small" startIcon={<AddOutlined />} data-testid="projects-new" onClick={() => { setCreating(true); setDraft(""); }}>New project</Button>
          )}
          <Button size="small" data-testid="projects-reload" onClick={onReload}>Refresh</Button>
        </Stack>
      </Stack>
      {loading && (
        <Stack direction="row" alignItems="center" spacing={1} sx={{ p: 2 }} data-testid="projects-loading">
          <CircularProgress size={18} />
          <Typography variant="body2" sx={{ color: "text.secondary" }}>Reading your projects…</Typography>
        </Stack>
      )}
      {!loading && (
        <Box sx={{ px: 1.5, py: 1 }}>
          {creating && (
            <Stack spacing={1} sx={{ mb: 1.5 }} data-testid="projects-create-editor">
              <TextField
                autoFocus
                size="small"
                label="Name this project"
                data-testid="projects-new-name"
                inputProps={{ maxLength: PROJECT_NAME_MAX }}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void commit(); } if (event.key === "Escape") setCreating(false); }}
              />
              <Stack direction="row" spacing={1}>
                <Button size="small" variant="contained" data-testid="projects-create-save" disabled={!draft.trim()} onClick={() => void commit()}>Save project</Button>
                <Button size="small" data-testid="projects-create-cancel" onClick={() => setCreating(false)}>Cancel</Button>
              </Stack>
            </Stack>
          )}
          {rows.length === 0 && unfiled.length === 0 ? (
            <Typography variant="body2" sx={{ color: "text.secondary" }} data-testid="projects-empty">
              No projects yet. Create one with the New project button — conversations file themselves under General until they're moved, and the agent keeps its filed workspace material under each project too.
            </Typography>
          ) : (
            <>
              {rows.map((project) => {
                const members = (Array.isArray(project.conversations) ? project.conversations : []).filter(Boolean);
                return (
                  <ProjectSection
                    key={project.id}
                    project={{
                      id: project.id,
                      name: typeof project.name === "string" && project.name ? project.name : "Project",
                      members,
                      others: rows
                        .filter((row) => row.id !== project.id)
                        .map((row) => ({ id: row.id, name: row.name })),
                    }}
                    conversations={conversationRows}
                    mirrorBucket={bucketFor(project.id)}
                    busy={busy}
                    onPick={(conversationId) => onMoveConversation?.(conversationId, project.id)}
                    onMove={onMoveConversation}
                    onOpen={onOpenConversation}
                    onStart={onStartConversation}
                    onFileAction={onFileAction}
                    open={expanded.has(String(project.id))}
                    onToggle={() => toggleSection(String(project.id))}
                    addCtaPosition="bottom"
                    activeId={activeId}
                    testids={{
                      section: "projects-project-row",
                      menu: "projects-project-menu",
                      menuPaper: "projects-project-menu-paper",
                      add: "projects-add-conversation",
                      addPicker: "projects-add-picker",
                      empty: "projects-project-empty",
                      browser: "projects-project-browser",
                      toggle: "projects-project-toggle",
                      addCta: "projects-project-add-cta",
                    }}
                  />
                );
              })}
              {/* The unfiled group: same anatomy, project id null (the
                  drop target General); its kebab's picker files a
                  conversation OUT of its project into General (the move
                  with no project). */}
              <ProjectSection
                project={{
                  id: null,
                  name: "General",
                  members: unfiled,
                  others: rows
                    .filter((row) => row.id !== null)
                    .map((row) => ({ id: row.id, name: row.name })),
                }}
                conversations={conversationRows}
                mirrorBucket={bucketFor(null)}
                busy={busy}
                onPick={(conversationId) => onMoveConversation?.(conversationId, null)}
                onMove={onMoveConversation}
                onOpen={onOpenConversation}
                onStart={onStartConversation}
                onFileAction={onFileAction}
                open={expanded.has("general")}
                onToggle={() => toggleSection("general")}
                addCtaPosition="top"
                activeId={activeId}
                testids={{
                  section: "projects-unfiled-row",
                  menu: "projects-unfiled-menu",
                  menuPaper: "projects-unfiled-menu-paper",
                  add: "projects-unfiled-add",
                  addPicker: "projects-unfiled-add-picker",
                  empty: "projects-unfiled-empty",
                  browser: "projects-unfiled-browser",
                  toggle: "projects-unfiled-toggle",
                  addCta: "projects-unfiled-add-cta",
                }}
              />
            </>
          )}
        </Box>
      )}
      {!loading && error && <Alert severity="warning" data-testid="projects-error" sx={{ borderRadius: 0 }}>{error}</Alert>}
    </Box>
  );
}

export default ProjectsPanel;
