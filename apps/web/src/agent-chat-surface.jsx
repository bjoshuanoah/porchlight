// PORCH-182: the member agent surface of record — the driftless chat
// experience rendered family-worded on the hub, almost exactly: the
// two-pane anatomy (the collapsible conversation sidebar beside the
// conversation column), the sticky header row pinned and never scrolling
// away (the exit icon — the way out of chat; the hamburger — conversations
// only; the agent's own name; the topics selector), the conversation
// stream, and the pinned composer. Chat mode drops the app's main
// navigation (the main-nav-drop ruling): the chat's own controls are the
// nav while the member is in conversation, and the top icon is the way
// back out. Platform machinery renders nowhere. Voice and the composer's
// model picker are the named exclusions and ride nowhere.
import React, { useEffect, useState } from "react";
import { Alert, Box, Drawer, IconButton, Stack, Typography, useMediaQuery } from "@mui/material";
import ArrowBack from "@mui/icons-material/ArrowBack";
import Close from "@mui/icons-material/Close";
import MenuRounded from "@mui/icons-material/MenuRounded";
// PORCH-190: the workspace panel's swap icon (a folder — the member's own
// agent workspace, always available on the row) and the conversations
// icon (the swap-back affordance whenever the workspace panel holds).
import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import ForumOutlined from "@mui/icons-material/ForumOutlined";
// PORCH-194: the jobs panel's swap icon (the calendar — the build-time
// design call of record from the ruled candidates) in its reserved slot
// beside the conversations hamburger, and the conversations icon as the
// swap-back affordance whenever the jobs panel holds.
import CalendarMonthOutlined from "@mui/icons-material/CalendarMonthOutlined";
import ConversationSidebar from "./agent-chat-sidebar.jsx";
import MessageList from "./agent-chat-list.jsx";
// PORCH-190: the workspace browser panel — the swapped side panel of
// record (the conversations panel's own family, its content swapped).
import WorkspaceBrowser from "./agent-workspace-panel.jsx";
// PORCH-194: the jobs panel — the swapped panel content of record (the
// same panel family; the one-at-a-time rule lives in the entry).
import JobsPanel from "./agent-jobs-panel.jsx";
import ChatComposer from "./agent-chat-composer.jsx";
import TopicSelector from "./agent-chat-topics.jsx";
import { STALE_RECOVERY_MAX_ATTEMPTS } from "./stale-recovery.js";
import { memberStateCopy } from "./agent-model.js";

/** The topic rows this conversation renders: the stream's own topic
 * boundaries joined with the runtime's topic records (title, summary,
 * curation state) from the one store — nothing invented client-side. */
export function topicRowsFor(entries, topicStore) {
  const rows = Array.isArray(entries) ? entries : [];
  const names = [];
  rows.forEach((row) => {
    const name = row.entry?.topic ?? null;
    if (typeof name === "string" && name && !names.includes(name)) names.push(name);
  });
  const store = Array.isArray(topicStore) ? topicStore : [];
  return names.map((name) => {
    const record = store.find((row) => row.topic === name) ?? null;
    return {
      topic: name,
      title: record?.title ?? null,
      summary: record?.summary ?? null,
      remembered: Boolean(record?.remembered),
      deprecated: Boolean(record?.deprecated),
    };
  });
}

/** The sticky header row (the chrome of record — Brian, Dec 14, 2026):
 * back button, hamburger menu, jobs icon, workspace icon, agent's name,
 * topics list, left to right, BOTH the mobile and desktop forms. The
 * hamburger is conversations (the swap-back affordance whenever the jobs
 * or workspace panel holds the slot), the jobs icon is the jobs panel's
 * swap control, and the workspace icon is the workspace panel's. */
function SurfaceHeader({ agent, memberLabel, topicRows, busy, onPickTopic, onCurate, onExit, onOpenConversations, workspace = null, jobs = null }) {
  return (
    <Box data-testid="chat-conversation-header" sx={{
      position: "sticky", top: 0, zIndex: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1,
      px: { xs: "8px", sm: "12px" }, py: "8px", pl: { xs: "44px", sm: "12px" }, overflow: "hidden", minWidth: 0,
      borderBottom: "1px solid", borderColor: "divider", bgcolor: "background.paper",
    }}>
      <Stack direction="row" spacing={0.5} alignItems="center" sx={{ minWidth: 0, flex: 1 }}>
        <IconButton size="small" data-testid="chat-exit" aria-label="Leave the conversation" onClick={onExit}
          sx={{ flexShrink: 0 }}>
          <ArrowBack fontSize="small" />
        </IconButton>
        <IconButton size="small" data-testid="chat-hamburger" aria-label="Conversations" onClick={onOpenConversations}>
          <MenuRounded fontSize="small" />
        </IconButton>
        <IconButton
          size="small"
          data-testid="chat-jobs"
          aria-label={jobs?.open ? "Back to the conversation stream" : "Jobs"}
          onClick={jobs?.onToggle}
          sx={{ flexShrink: 0 }}
        >
          {jobs?.open ? <ForumOutlined fontSize="small" /> : <CalendarMonthOutlined fontSize="small" />}
        </IconButton>
        {/* PORCH-190: the workspace icon — the panel swap control. */}
        <IconButton
          size="small"
          data-testid="chat-workspace"
          aria-label={workspace?.open ? "Back to the conversation stream" : "Workspace"}
          onClick={workspace?.onToggle}
          sx={{ flexShrink: 0 }}
        >
          {workspace?.open ? <ForumOutlined fontSize="small" /> : <FolderOpenOutlined fontSize="small" />}
        </IconButton>
        <Typography variant="subtitle1" noWrap sx={{ fontWeight: 600, flexShrink: 0 }}>
          {agent?.name ?? "Agent"}
        </Typography>
        <Typography variant="caption" noWrap sx={{ color: "text.secondary", display: { xs: "none", sm: "block" } }}>
          · {memberLabel || "You"}
        </Typography>
      </Stack>
      <TopicSelector topics={topicRows} busy={busy} onPick={onPickTopic} onCurate={onCurate} />
    </Box>
  );
}

/**
 * The two-pane chat surface of record. Desktop: the collapsible sidebar
 * (280px) plus the conversation column. Mobile: the ruled mobile floor —
 * the header row (hamburger drawer, the agent's name, the topics
 * selector), the message stream, and the composer pinned to the pane's
 * bottom edge; the floating conversations icon rides the sidebar
 * component. The whole height is the real viewport (dvh): the composer is
 * never scrolled out of view.
 */
export function AgentChatSurface({ agent, memberLabel = null, conversation, conversations, topics = [], streamState, degraded = null, paneError = "", profilesCount = null, sendBusy = false, pendingSteers = [], unreadIds = null, respondingIds = null, curateBusy = false, workspace = null, jobs = null, onDraftAction = null, onSelect, onStart, onRename, onSend, onStop, onLoadEarlier, onManageTopic, onExit }) {
  const mobile = useMediaQuery("(max-width:768px)");
  const [replyTo, setReplyTo] = useState(null);
  const [scrollToTopicId, setScrollToTopicId] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // The live-open turn: any streaming, composing, or sending activity in
  // this conversation — the Send-to-Stop morph's gate.
  const pendings = (conversation?.pendingOrder ?? [])
    .filter((turnId) => typeof conversation?.pending?.[turnId] === "string" && conversation.pending[turnId] !== "");
  const thinking = Object.keys(conversation?.thinking ?? {}).some((turnId) => (conversation.pending?.[turnId] ?? "") === "");
  const responding = sendBusy || pendings.length > 0 || thinking;

  // The earn bound is the standing bounded backoff of record (PORCH-102/
  // 117): attempts spent ⇒ the named outage render; anything before it
  // renders nothing — a transient socket state never renders as an error,
  // and no false "Reconnecting…" ever persists.
  const outaged = Boolean(streamState?.established === true && streamState?.connected === false
    && Number(streamState?.attempts ?? 0) >= STALE_RECOVERY_MAX_ATTEMPTS);
  // A transient loss renders the muted loading status while the gate is
  // unspent (never an error, never a false "Reconnecting…" when the
  // stream never held); only an established-then-lost outage past the
  // bound earns the named render.
  const rearming = Boolean(streamState?.established === true && streamState?.connected === false && !outaged);

  // The running-model line rides the multiple-options law: exactly one
  // available option renders nothing; multiple options render the line.
  const showModelLine = Number(profilesCount ?? 0) > 1;
  // The typed degradation renders NAMED via the memberStateCopy law (the
  // never-silent law) — never silent, never a transient transport error.
  const degradedCopy = degraded
    ? memberStateCopy({ state: "degraded", reason: degraded.message || "Your agent's provider could not answer this time." })
    : null;

  const topicRows = topicRowsFor(conversation?.entries ?? [], topics);
  const pickTopic = (topicId) => setScrollToTopicId(topicId);

  // The reply affordance rides a row's double-tap: the quote chip shows
  // the snippet; the sent row carries the quote (its association is
  // presentational — the wire's reply field is a named future ruling).
  const onReply = (row) => {
    const text = row?.entry?.role === "agent" ? stripOf(row.entry.text) : row?.entry?.text ?? "";
    setReplyTo(text ? text.slice(0, 200) : null);
  };

  const sidebarProps = {
    conversations,
    selectedId: conversation?.sessionId ?? null,
    unreadIds,
    respondingIds,
    onOpen: (conversationId) => { onSelect?.(conversationId); setDrawerOpen(false); },
    onStart,
    onRename,
    // Controlled mobile drawer: the header's own hamburger opens it (the
    // ruled mobile floor — the hamburger is the conversations drawer, not
    // an exit).
    mobileOpen: mobile ? drawerOpen : undefined,
    onMobileClose: () => setDrawerOpen(false),
  };

  // PORCH-190/194: the panel family of record — the same panel slot the
  // conversation sidebar owns, its CONTENT swapped between the three ruled
  // panels (conversations, jobs, workspace), one at a time, the
  // conversation stream the home base. The chat's header row never moves
  // — the swap changes nothing above the stream. The hamburger is the
  // swap-back affordance (conversations) on both forms.
  const workspaceOpen = Boolean(workspace?.open);
  const jobsOpen = Boolean(jobs?.open);

  // The hamburger: conversations on both forms — on a mobile floor it
  // opens the conversations drawer; when the jobs or workspace panel
  // holds the slot it swaps back to conversations first.
  const openConversations = () => {
    if (jobsOpen) jobs?.onClose?.();
    if (workspaceOpen) workspace?.onToggle?.();
    if (!jobsOpen && !workspaceOpen && mobile) setDrawerOpen(true);
  };

  return (
    <Box data-testid="agent-chat-surface" sx={{
      display: "flex", flexDirection: "column", gap: 0, height: "100vh",
      "@supports (height: 100dvh)": { height: "100dvh" },
      backgroundColor: "var(--porch-appbar-bg, var(--porch-surface))",
    }}>
      {outaged && (
        <Alert severity="warning" data-testid="stream-outage" sx={{ borderRadius: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>The conversation stream is unreachable right now</Typography>
          <Typography variant="body2">The hub cannot be re-reached from this device yet — the stream re-arms on its own; sending still works and lands in the record.</Typography>
        </Alert>
      )}
      {rearming && (
        <Typography variant="body2" sx={{ color: "text.secondary", px: "12px", pt: "4px" }}>Reconnecting…</Typography>
      )}
      {degraded && (
        <Alert severity={degradedCopy.tone} data-testid="provider-degraded" sx={{ borderRadius: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{degradedCopy.line}</Typography>
          {degradedCopy.reason && <Typography variant="body2">{degradedCopy.reason}</Typography>}
        </Alert>
      )}
      {paneError && <Alert severity="warning" data-testid="pane-error" sx={{ borderRadius: 0 }}>{paneError}</Alert>}
      <Stack direction="row" sx={{ flex: 1, minHeight: 0 }}>
        {workspaceOpen && !mobile ? (
          <Box data-testid="workspace-panel-slot" sx={{ width: 280, flexShrink: 0, borderRight: "1px solid", borderColor: "divider", overflowY: "auto" }}>
            <WorkspaceBrowser
              mirror={workspace?.mirror ?? null}
              loading={Boolean(workspace?.loading)}
              error={workspace?.error ?? ""}
              onReload={workspace?.onReload}
              onFileAction={workspace?.onFileAction}
            />
          </Box>
        ) : jobsOpen && !mobile ? (
          <Box data-testid="jobs-panel-slot" sx={{ width: 280, flexShrink: 0, borderRight: "1px solid", borderColor: "divider", overflowY: "auto" }}>
            <JobsPanel
              jobs={jobs?.rows ?? null}
              loading={Boolean(jobs?.loading)}
              error={jobs?.error ?? ""}
              busy={jobs?.busy ?? null}
              onReload={jobs?.onReload}
              onToggle={jobs?.onToggleJob}
              onEdit={jobs?.onEdit}
              onDelete={jobs?.onDelete}
              onCreate={jobs?.onCreate}
              actions={jobs?.actions ?? null}
              onPreviewSchedule={jobs?.onPreviewSchedule ?? null}
            />
          </Box>
        ) : (
          <ConversationSidebar {...sidebarProps} />
        )}
        {mobile && (
          <Drawer data-testid="workspace-drawer" anchor="left" open={workspaceOpen} onClose={() => workspace?.onToggle?.()}
            PaperProps={{ sx: { width: 300, maxWidth: "92vw" } }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", p: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Workspace</Typography>
              <IconButton size="small" aria-label="Close workspace panel" onClick={() => workspace?.onToggle?.()}>
                <Close fontSize="small" />
              </IconButton>
            </Box>
            <WorkspaceBrowser
              mirror={workspace?.mirror ?? null}
              loading={Boolean(workspace?.loading)}
              error={workspace?.error ?? ""}
              onReload={workspace?.onReload}
              onFileAction={workspace?.onFileAction}
            />
          </Drawer>
        )}
        {mobile && (
          <Drawer data-testid="jobs-drawer" anchor="left" open={jobsOpen} onClose={() => jobs?.onClose?.()}
            PaperProps={{ sx: { width: 300, maxWidth: "92vw" } }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", p: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Jobs</Typography>
              <IconButton size="small" aria-label="Close jobs panel" onClick={() => jobs?.onClose?.()}>
                <Close fontSize="small" />
              </IconButton>
            </Box>
            <JobsPanel
              jobs={jobs?.rows ?? null}
              loading={Boolean(jobs?.loading)}
              error={jobs?.error ?? ""}
              busy={jobs?.busy ?? null}
              onReload={jobs?.onReload}
              onToggle={jobs?.onToggleJob}
              onEdit={jobs?.onEdit}
              onDelete={jobs?.onDelete}
              onCreate={jobs?.onCreate}
              actions={jobs?.actions ?? null}
              onPreviewSchedule={jobs?.onPreviewSchedule ?? null}
            />
          </Drawer>
        )}
        <Box data-testid="conversation-column" sx={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, overflowX: "hidden", bgcolor: "background.paper", position: "relative" }}>
          <SurfaceHeader agent={agent} memberLabel={memberLabel} topicRows={topicRows} busy={curateBusy}
            onPickTopic={pickTopic} onCurate={(row) => onManageTopic?.(row)} onExit={onExit}
            onOpenConversations={openConversations} workspace={workspace} jobs={jobs} />
          <MessageList agent={agent} conversation={conversation} topics={topics} showModelLine={showModelLine}
            onLoadEarlier={onLoadEarlier} onReply={onReply} onFileAction={workspace?.onFileAction ?? null} onDraftAction={onDraftAction} scrollToTopicId={scrollToTopicId} />
          <ChatComposer
            agent={agent}
            responding={responding}
            sendBusy={sendBusy}
            pendingSteers={pendingSteers}
            replyTo={replyTo}
            attachment={workspace?.attachment ?? null}
            intakeBusy={Boolean(workspace?.intakeBusy)}
            intakeError={workspace?.intakeError ?? ""}
            onSend={(text) => { onSend?.(text, Boolean(replyTo), { snippet: replyTo, attachment: workspace?.attachment ?? null }); setReplyTo(null); }}
            onStop={onStop}
            onClearReply={() => setReplyTo(null)}
            onAttach={(file) => workspace?.onAttach?.(file)}
            onClearAttachment={() => workspace?.onClearAttachment?.()}
          />
        </Box>
      </Stack>
    </Box>
  );
}

function stripOf(text) {
  return typeof text === "string" ? text.replace(/PERSONALITY-DRAFT-BEGINS[\s\S]*?PERSONALITY-DRAFT-ENDS/g, "").trim() : "";
}

export default AgentChatSurface;
