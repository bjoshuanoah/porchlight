// PORCH-182: the member agent chat's conversation sidebar — the driftless
// reference's ConversationList anatomy rendered family-worded on the hub:
// a collapsible 280px sidebar on the desktop (the collapsed strip keeps the
// member in one click of the conversation list), the floating-icon + Menu
// floor on mobile (the hamburger drawer of record: New conversation first,
// then every conversation), recent-first rows with last-message previews,
// timestamps, unread dots, the background-turn spinner, and the per-row
// Edit-Title affordance (the member rename of record). PORCH-288 adds the
// per-row Delete affordance: the 3-dot menu item opens the pane's
// plain-language confirm dialog (a bare click never deletes — the hub's
// audited delete rides only the explicit confirm act, PORCH-288).
import React, { useState } from "react";
import {
  Box, Button, Divider, Drawer, IconButton, List, ListItem, ListItemButton, ListItemText, Menu, MenuItem,
  Stack, TextField, Tooltip, Typography, CircularProgress, useMediaQuery,
} from "@mui/material";
import AddCommentOutlined from "@mui/icons-material/AddCommentOutlined";
import ChevronLeft from "@mui/icons-material/ChevronLeft";
import ChevronRight from "@mui/icons-material/ChevronRight";
import Close from "@mui/icons-material/Close";
import DeleteOutlined from "@mui/icons-material/DeleteOutlined";
import EditOutlined from "@mui/icons-material/EditOutlined";
import ForumOutlined from "@mui/icons-material/ForumOutlined";
import MenuRounded from "@mui/icons-material/MenuRounded";
import MoreVert from "@mui/icons-material/MoreVert";
import { formatRowStamp, messagePreview } from "./agent-chat-time.js";
// PORCH-215 (TS 6 title laws): the shared machinery/ghost screen — a stored
// conversation label of that class renders the neutral placeholder instead
// (render-only; the stored label stays byte-identical).
import { isMachineryTitle } from "@porchlight/shared/title-hygiene";

const SIDEBAR_WIDTH = 280;
const COLLAPSED_WIDTH = 56;
const MOBILE_MAX = 768;

/** The static unread dot: 8×8, the app's primary, at the row's leading
 * edge — cleared the instant the member opens the conversation. */
function UnreadDot() {
  return <Box data-testid="conversation-unread-indicator"
    sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: "primary.main", flexShrink: 0 }} />;
}

/** The background-turn spinner: the member's OTHER conversation with the
 * agent still working — rendered only where the activity is not the
 * member's current view. */
function RespondingSpinner() {
  return <CircularProgress size={14} color="primary" data-testid="conversation-responding-indicator" aria-label="Agent is responding" sx={{ flexShrink: 0 }} />;
}

function rowTitle(row) {
  // PORCH-215 (TS 6): a stored machinery or ghost label presents the
  // neutral placeholder (the unnamed state of record) until a real title
  // exists — the render-only screen, the store row untouched.
  const label = typeof row?.label === "string" && !isMachineryTitle(row.label) ? row.label : null;
  // The historical branched conversation's family word stays as shipped
  // (PORCH-176: entries render in place, never rewritten).
  return label ?? (row?.origin ? "Branched conversation" : "New conversation");
}

/**
 * One conversation row: title, last-message preview, local-day stamp; the
 * unread dot at its leading edge, the background-turn spinner in its
 * actions, and the hover-gated 3-dot menu (Edit Title — the member rename;
 * Delete — the confirm-gated delete of record, the menu item only OPENS
 * the pane's confirm dialog, never deleting on a bare click). PORCH-222 (pair 1, the Dec 16 reshape):
 * a conversation belonging to a project carries the small project-name
 * pill under the chat title ("conversation tab list should have a project
 * name pill under the chat title"); unfiled rows carry no pill; display
 * only — never a control.
 */
function ConversationRow({ row, active, unread, responding, project = null, onOpen, menuOpen, onMenuOpen, onMenuClose, onEditTitle, onDelete }) {
  return (
    <ListItem
      disablePadding
      secondaryAction={
        <Stack direction="row" spacing={0.25} alignItems="center">
          {responding && <RespondingSpinner />}
          <IconButton data-testid="conversation-row-menu" size="small" aria-label="Conversation actions"
            onClick={(event) => { event.stopPropagation(); onMenuOpen(row.id, event.currentTarget); }}>
            <MoreVert fontSize="small" />
          </IconButton>
        </Stack>
      }
    >
      <ListItemButton data-testid="conversation-row" selected={active} onClick={() => onOpen(row.id)}
        sx={{ py: 1, pr: 7, borderLeft: "2px solid", borderLeftColor: active ? "primary.main" : "transparent", borderRadius: 1 }}>
        {unread && <UnreadDot />}
        <ListItemText
          primary={
            <Box component="span" sx={{ display: "block", minWidth: 0 }}>
              <Typography component="span" variant="body2" noWrap sx={{ fontWeight: 500, display: "block" }}>{rowTitle(row)}</Typography>
              {project?.name && (
                <Typography component="span" variant="caption" color="text.secondary"
                  data-testid="conversation-project-pill"
                  noWrap
                  sx={{ mt: "1px", display: "inline-block", px: 0.75, borderRadius: 10, border: "1px solid", borderColor: "divider", bgcolor: "action.hover", lineHeight: 1.5 }}>
                  {project.name}
                </Typography>
              )}
            </Box>
          }
          secondary={
            <>
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {row.preview || "No messages yet"}
              </Typography>
              <Typography component="span" variant="caption" color="text.disabled" sx={{ display: "block" }}>
                {formatRowStamp(row.updatedAt)}
              </Typography>
            </>
          }
          sx={{ my: 0 }}
        />
      </ListItemButton>
      {menuOpen && (
        <ConversationRowMenu row={row} anchorEl={menuOpen} onClose={onMenuClose} onEditTitle={onEditTitle} onDelete={onDelete} />
      )}
    </ListItem>
  );
}

/** The 3-dot menu: Edit Title (the member rename of record) and Delete
 * (PORCH-288: the confirm-gated delete — the item OPENS the pane's
 * confirm dialog; the bare click never deletes, never calls the hub). */
function ConversationRowMenu({ anchorEl, onClose, onEditTitle, onDelete }) {
  return (
    <Menu data-testid="conversation-row-menu-paper" anchorEl={anchorEl} open onClose={onClose} anchorOrigin={{ vertical: "bottom", horizontal: "right" }}>
      <MenuItem data-testid="edit-title-menu-item" onClick={() => { onClose(); onEditTitle?.(); }}
        disableRipple>
        <EditOutlined fontSize="small" sx={{ mr: 1.5, color: "text.secondary" }} /> Edit Title
      </MenuItem>
      <MenuItem data-testid="delete-conversation-menu-item" onClick={() => { onClose(); onDelete?.(); }}
        disableRipple>
        <DeleteOutlined fontSize="small" sx={{ mr: 1.5, color: "text.secondary" }} /> Delete
      </MenuItem>
    </Menu>
  );
}

/** The conversations drawer (the collapsed strip's floating menu and the
 * mobile drawer share it): New Conversation first, then every conversation,
 * recent-first, each with unread dot + preview. */
function ConversationsMenu({ conversations, selectedId, unreadIds, onOpen, onStart, close }) {
  return (
    <Box sx={{ width: SIDEBAR_WIDTH, maxHeight: "70vh" }} role="presentation">
      <Box sx={{ p: 1 }}>
        <Button data-testid="menu-new-conversation" variant="outlined" startIcon={<AddCommentOutlined />} onClick={() => { onStart?.(); close?.(); }}
          sx={{ flex: 1, textTransform: "none", width: "100%" }}>
          New Conversation
        </Button>
      </Box>
      <Divider />
      <List dense>
        {conversations.map((row) => (
          <ListItemButton key={row.id} data-testid="menu-conversation-row" selected={row.id === selectedId}
            onClick={() => { onOpen?.(row.id); close?.(); }}>
            {unreadIds?.has(row.id) && <UnreadDot />}
            <ListItemText
              primary={<Typography component="span" variant="body2" noWrap>{rowTitle(row)}</Typography>}
              secondary={<Typography component="span" variant="caption" color="text.secondary" noWrap>{row.preview || "No messages yet"}</Typography>}
            />
          </ListItemButton>
        ))}
        {!conversations.length && <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>No conversations yet.</Typography>}
      </List>
    </Box>
  );
}

/** The inline title editor (the Edit-Title UX): prefilled with the stored
 * title only, Save/Enter commits, Cancel/Escape aborts; the displayed
 * fallback never carries in. */
function TitleEditor({ initial, busy, onCommit, onCancel }) {
  const [draft, setDraft] = useState(initial ?? "");
  const commit = () => { const value = draft.trim(); if (value) onCommit?.(value); };
  return (
    <Box data-testid="conversation-title-editor" sx={{ p: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
      <Stack direction="row" spacing={1} alignItems="center">
        <TextField autoFocus fullWidth size="small" data-testid="conversation-title-input" label="Name this conversation"
          value={draft} onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } if (event.key === "Escape") onCancel?.(); }}
          disabled={busy} />
        <Button size="small" data-testid="save-title-edit" variant="outlined" disabled={busy || !draft.trim()} onClick={commit}>Save</Button>
        <Button size="small" data-testid="cancel-title-edit" onClick={onCancel} disabled={busy}>Cancel</Button>
      </Stack>
    </Box>
  );
}

/**
 * The conversation sidebar of record. Desktop: the collapsible 280px pane
 * (collapsed → the 56px strip with its floating menu — the list is never
 * more than one click away). Mobile: the floating conversations icon plus
 * the shared drawer conversation floor. All mobile gates live here.
 * PORCH-212: in `panel` mode the sidebar renders as the left panel's
 * home-base content inside the ruled tab surface (the tabs are the panel's
 * chrome; the sidebar carries no drawer or floating icon of its own there)
 * — and, the Dec 16 amendment, NO minimize/show-hide chrome: the list
 * maximizes to the full width of the opened panel/drawer, the tabs are the
 * panel's only nav.
 */
export function ConversationSidebar({ conversations, selectedId = null, unreadIds = null, respondingIds = null, projectByConversation = null, onOpen, onStart, onRename, onDelete, mobileOpen = undefined, onMobileClose = null, panel = false }) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileAnchor, setMobileAnchor] = useState(null); // {id, anchorEl}
  const [menuAnchor, setMenuAnchor] = useState(null); // collapsed strip's floating menu
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState(null); // conversation id under title edit
  const [busy, setBusy] = useState(false);
  const mobile = useMediaQuery("(max-width:768px)", { defaultMatches: false });
  const rows = Array.isArray(conversations) ? conversations : [];
  const unread = (id) => (unreadIds?.has?.(id) ?? false);
  const responding = (id) => (respondingIds?.has?.(id) ?? false);

  const commitTitle = async (value) => {
    const id = editing;
    setBusy(true);
    try {
      await onRename?.(id, value);
      setEditing(null);
    } finally {
      setBusy(false);
    }
  };

  // PORCH-212: the panel mode is the ruled tab surface's home-base
  // content — the tabs are the panel's chrome on both forms, so this
  // component carries no drawer and no floating icon of its own there.
  if (mobile && !panel) {
    const controlled = typeof mobileOpen === "boolean";
    const open = controlled ? mobileOpen : drawerOpen;
    return (
      <>
        {!controlled && (
           <IconButton data-testid="conversation-sidebar-mobile" aria-label="Conversations" onClick={() => setDrawerOpen(true)}
            sx={{ position: "fixed", top: 76, left: 12, zIndex: 1200, bgcolor: "background.paper", border: 1, borderColor: "divider", boxShadow: 1 }}>
            <ForumOutlined />
          </IconButton>
        )}
        <Drawer data-testid="conversation-drawer" anchor="left" open={open} onClose={() => (controlled ? onMobileClose?.() : setDrawerOpen(false))}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", p: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Conversations</Typography>
            <IconButton size="small" aria-label="Close conversations drawer"
              onClick={() => (controlled ? onMobileClose?.() : setDrawerOpen(false))}><Close fontSize="small" /></IconButton>
          </Box>
          <ConversationsMenu
            conversations={rows} selectedId={selectedId} unreadIds={unreadIds}
            onOpen={(id) => { onOpen?.(id); controlled ? onMobileClose?.() : setDrawerOpen(false); }}
            onStart={() => { onStart?.(); controlled ? onMobileClose?.() : setDrawerOpen(false); }}
            close={() => (controlled ? onMobileClose?.() : setDrawerOpen(false))} />
        </Drawer>
        {editing && <TitleEditorHolder conversationId={editing} conversations={rows} busy={busy}
          onCommit={commitTitle} onCancel={() => setEditing(null)} />}
      </>
    );
  }

  if (collapsed) {
    return (
      <>
        <Box data-testid="conversation-sidebar-collapsed" sx={{ width: COLLAPSED_WIDTH, flexShrink: 0, borderRight: "1px solid", borderColor: "divider", display: "flex", flexDirection: "column", alignItems: "center", gap: 0.5, py: 1, bgcolor: "background.paper" }}>
          <IconButton size="small" aria-label="Open conversation list" onClick={(event) => setMenuAnchor(event.currentTarget)}><MenuRounded fontSize="small" /></IconButton>
          <IconButton data-testid="conversation-sidebar-expand" size="small" aria-label="Expand conversation sidebar" onClick={() => setCollapsed(false)}><ChevronRight fontSize="small" /></IconButton>
        </Box>
        <Menu data-testid="conversation-sidebar-menu" anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={() => setMenuAnchor(null)}
          PaperProps={{ sx: { width: SIDEBAR_WIDTH, maxHeight: "70vh" } }} MenuListProps={{ dense: true }}>
          <MenuItem data-testid="menu-new-conversation" onClick={() => { setMenuAnchor(null); onStart?.(); }} disableRipple>
            <AddCommentOutlined fontSize="small" sx={{ mr: 1.5 }} /> New Conversation
          </MenuItem>
          <Divider />
          {rows.map((row) => (
            <MenuItem key={row.id} data-testid="menu-conversation-row" selected={row.id === selectedId}
              onClick={() => { setMenuAnchor(null); onOpen?.(row.id); }} disableRipple>
              {unread(row.id) && <UnreadDot />}
              <Box sx={{ minWidth: 0, ml: unread(row.id) ? 0.75 : 0 }}>
                <Typography component="span" variant="body2" noWrap sx={{ display: "block" }}>{rowTitle(row)}</Typography>
                <Typography component="span" variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>{row.preview || "No messages yet"}</Typography>
              </Box>
            </MenuItem>
          ))}
        </Menu>
        {editing && <TitleEditorHolder conversationId={editing} conversations={rows} busy={busy}
          onCommit={commitTitle} onCancel={() => setEditing(null)} />}
      </>
    );
  }

  return (
    <>
      <Box data-testid="conversation-sidebar-expanded" sx={{ width: panel ? "100%" : SIDEBAR_WIDTH, flexShrink: 0, borderRight: panel ? "none" : "1px solid", borderColor: "divider", display: "flex", flexDirection: "column", bgcolor: "background.paper" }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ p: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
          <Button data-testid="conversation-new" variant="outlined" startIcon={<AddCommentOutlined />} onClick={onStart}
            sx={{ flex: 1, textTransform: "none" }}>
            New Conversation
          </Button>
          {/* The minimize/show-hide chrome is the standalone two-pane
              sidebar's own affordance; the ruled panel surface (the tab
              chrome of record) carries none — the list maximizes to the
              panel's full width and the tabs are its only nav. */}
          {!panel && (
            <Tooltip title="Collapse conversation sidebar">
              <IconButton size="small" data-testid="conversation-sidebar-collapse" aria-label="Collapse conversation sidebar" onClick={() => setCollapsed(true)}>
                <ChevronLeft fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
        </Stack>
        <Divider />
        {editing && <TitleEditorHolder conversationId={editing} conversations={rows} busy={busy} onCommit={commitTitle} onCancel={() => setEditing(null)} />}
        <Box sx={{ flex: 1, overflowY: "auto" }}>
          {!rows.length ? (
            <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>No conversations yet.</Typography>
          ) : (
            <List dense>
              {rows.map((row) => (
                <ConversationRow key={row.id} row={row} active={row.id === selectedId} unread={unread(row.id)}
                  responding={responding(row.id)} project={projectByConversation?.get?.(row.id) ?? null}
                  onOpen={onOpen}
                  menuOpen={mobileAnchor?.id === row.id ? mobileAnchor.anchorEl : null}
                  onMenuOpen={(id, anchorEl) => setMobileAnchor({ id, anchorEl })}
                  onMenuClose={() => setMobileAnchor(null)}
                  onEditTitle={() => setEditing(row.id)}
                  onDelete={() => onDelete?.(row.id)} />
              ))}
            </List>
          )}
        </Box>
      </Box>
      {editing && <TitleEditorHolder conversationId={editing} conversations={rows} busy={busy} onCommit={commitTitle} onCancel={() => setEditing(null)} />}
    </>
  );
}

/** The editor binds the conversation it edits; the stored label only —
 * unless it carries the machinery/ghost class (PORCH-215): then the editor
 * opens empty, so the member names the conversation rather than re-saving
 * the defect-class string. */
function TitleEditorHolder({ conversationId, conversations, busy, onCommit, onCancel }) {
  const row = conversations?.find((candidate) => candidate.id === conversationId) ?? null;
  const initial = typeof row?.label === "string" && !isMachineryTitle(row.label) ? row.label : "";
  return <TitleEditor initial={initial} busy={busy} onCommit={onCommit} onCancel={onCancel} />;
}

export default ConversationSidebar;
