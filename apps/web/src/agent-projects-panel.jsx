// PORCH-212: the member's projects panel — the projects tab's content of
// record in the left panel. The member creates projects here and adds
// their conversations to them (the membership rides the sessions model's
// real ids; removing the membership never removes the conversation or its
// history). The agent's filed workspace material rides the mirror's
// project buckets (the browser family's re-key is PORCH-213's carrier).
// No delete renders anywhere: a project keeps its record (the V1 law the
// conversation list carries — nothing here deletes member material).

import React, { useState } from "react";
import { Alert, Box, Button, CircularProgress, IconButton, Menu, MenuItem, Stack, TextField, Typography } from "@mui/material";
import AddOutlined from "@mui/icons-material/AddOutlined";
import MoreVert from "@mui/icons-material/MoreVert";
import WorkspacesOutlined from "@mui/icons-material/WorkspacesOutlined";
// PORCH-215 (TS 6 title laws): a stored machinery/ghost label presents the
// neutral placeholder (the named conversation rows carry the same screen).
import { isMachineryTitle } from "@porchlight/shared/title-hygiene";

const PROJECT_NAME_MAX = 80;

function rowTitle(row) {
  const label = typeof row?.label === "string" && !isMachineryTitle(row.label) ? row.label : null;
  return label ?? (row?.origin ? "Branched conversation" : "New conversation");
}

/** The hover-gated kebab posture (Brian's Dec 16 chrome call — "Let's just
 * add a ... menu that allows removing. and only on hover. make it small.
 * ... menu for the project as well."): no always-visible X or
 * Add-conversation button anywhere; each row carries a small "..." trigger
 * that renders on hover only (the conversations sidebar's same hover-gated
 * 3-dot posture), the actions living inside the menus. */
const KEBAB_REVEAL = {
	"& .projects-kebab": { opacity: 0 },
	"&:hover .projects-kebab": { opacity: 1 },
};

/** The project row: its name (hover kebab → the add affordance), its
 * member-added conversations (each with its hover kebab → the remove
 * affordance), and the Add-conversation picker over the member's
 * conversations not yet in the project. Removing a membership never
 * removes the conversation or its history. */
function ProjectRow({ project, conversations, busy, onAddConversation, onRemoveConversation }) {
	const [picking, setPicking] = useState(false);
	const [projectMenu, setProjectMenu] = useState(null); // anchorEl
	const [rowMenu, setRowMenu] = useState(null); // { id, anchorEl }
	const rows = Array.isArray(project?.conversations) ? project.conversations : [];
	const ids = new Set(rows.map((row) => row.id));
	const candidates = (Array.isArray(conversations) ? conversations : []).filter((row) => row?.id && !ids.has(row.id));
	const disabled = Boolean(busy?.projectId === project.id);
	return (
		<Box data-testid="projects-project-row" sx={{ borderBottom: "1px solid", borderColor: "divider", pb: 1.5, mb: 1.5 }}>
			<Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ ...KEBAB_REVEAL, minWidth: 0 }}>
				<Typography variant="subtitle2" sx={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
					<WorkspacesOutlined sx={{ fontSize: "1rem", color: "text.secondary" }} /> {project.name}
				</Typography>
				<IconButton
					className="projects-kebab"
					size="small"
					data-testid="projects-project-menu"
					aria-label={`${project.name} actions`}
					disabled={disabled}
					sx={{ ml: 0.5, mr: -0.5 }}
					onClick={(event) => setProjectMenu(event.currentTarget)}
				>
					<MoreVert sx={{ fontSize: "1rem" }} />
				</IconButton>
				<Menu data-testid="projects-project-menu-paper" anchorEl={projectMenu} open={Boolean(projectMenu)}
					onClose={() => setProjectMenu(null)} anchorOrigin={{ vertical: "bottom", horizontal: "right" }}>
					<MenuItem
						data-testid="projects-add-conversation"
						disabled={disabled}
						disableRipple
						onClick={() => { setProjectMenu(null); setPicking(true); }}
					>
						<AddOutlined fontSize="small" sx={{ mr: 1.5, color: "text.secondary" }} /> Add a conversation
					</MenuItem>
				</Menu>
			</Stack>
			{rows.length === 0 ? (
				<Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }} data-testid="projects-project-empty">
					No conversations in this project yet.
				</Typography>
			) : (
				<Stack sx={{ mt: 0.5 }}>
					{rows.map((row) => (
						<Stack key={row.id} direction="row" alignItems="center" justifyContent="space-between" data-testid="projects-conversation-row" sx={KEBAB_REVEAL}>
							<Typography variant="body2" sx={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{rowTitle(row)}</Typography>
							<IconButton
								className="projects-kebab"
								size="small"
								data-testid="projects-conversation-menu"
								aria-label={`${rowTitle(row)} actions`}
								disabled={disabled}
								onClick={(event) => setRowMenu({ id: row.id, anchorEl: event.currentTarget })}
							>
								<MoreVert sx={{ fontSize: "1rem" }} />
							</IconButton>
							{rowMenu?.id === row.id && (
								<Menu data-testid="projects-conversation-menu-paper" anchorEl={rowMenu.anchorEl} open
									onClose={() => setRowMenu(null)} anchorOrigin={{ vertical: "bottom", horizontal: "right" }}>
									<MenuItem
										data-testid="projects-conversation-remove"
										disabled={disabled}
										disableRipple
										onClick={() => { setRowMenu(null); onRemoveConversation?.(project.id, row.id); }}
									>
										Remove from {project.name}
									</MenuItem>
								</Menu>
							)}
						</Stack>
					))}
				</Stack>
			)}
      {picking && (
        <Stack spacing={0.5} sx={{ mt: 1 }} data-testid="projects-add-picker">
          <Typography variant="caption" sx={{ color: "text.secondary" }}>Add a conversation to {project.name}</Typography>
          {(candidates.length === 0) && (
            <Typography variant="body2" sx={{ color: "text.secondary" }} data-testid="projects-add-empty">
              Every conversation of yours is already in this project.
            </Typography>
          )}
          {candidates.map((row) => (
            <MenuItem
              key={row.id}
              data-testid="projects-add-candidate"
              dense
              disabled={disabled}
              onClick={() => { setPicking(false); onAddConversation?.(project.id, row.id); }}
            >
              <Typography variant="body2" noWrap>{rowTitle(row)}</Typography>
            </MenuItem>
          ))}
          <Button size="small" onClick={() => setPicking(false)}>Done adding</Button>
        </Stack>
      )}
    </Box>
  );
}

/**
 * The projects panel of record: the member's projects with their
 * member-added conversations, the create affordance, and the membership
 * management. Member-scoped throughout; refusals render verbatim.
 */
export function ProjectsPanel({ projects = null, conversations = [], loading = false, error = "", busy = null, onCreate = null, onAddConversation = null, onRemoveConversation = null, onReload = null }) {
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState("");
  const rows = Array.isArray(projects) ? projects : [];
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
          {rows.length === 0 ? (
            <Typography variant="body2" sx={{ color: "text.secondary" }} data-testid="projects-empty">
              You have no projects yet. Create one with the New project button, then add conversations to it — your agent files its workspace material into your projects too.
            </Typography>
          ) : (
            <Box sx={{ mb: 1.5 }}>
              {rows.map((project) => (
                <ProjectRow key={project.id} project={project} conversations={conversations} busy={busy}
                  onAddConversation={onAddConversation} onRemoveConversation={onRemoveConversation} />
              ))}
            </Box>
          )}
        </Box>
      )}
      {!loading && error && <Alert severity="warning" data-testid="projects-error" sx={{ borderRadius: 0 }}>{error}</Alert>}
    </Box>
  );
}

export default ProjectsPanel;
