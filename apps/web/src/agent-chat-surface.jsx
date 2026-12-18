// PORCH-212: the member agent surface of record — the driftless chat
// experience rendered family-worded on the hub, carrying the Dec 15 chrome
// amendment as amended Dec 16: the top header row is EXIT AFFORDANCE,
// (MOBILE) PANEL OPENER, AGENT'S NAME, TOPICS LIST right-justified, in
// that order, on BOTH forms (the exit affordance is the porchlight icon —
// a home icon is the acceptable alternate form — on both forms; the mobile
// back arrow was replaced with the app logo; it is a form change, never a
// function change: the icon exits to the app and restores the main nav
// exactly as the back button did). On mobile the hamburger rides IN the
// header row, right next to the logo — never floating — and is the opener
// for the left panel's drawer. No jobs icon or workspace icon renders in
// the header row on either form, and no member or owner label renders
// beside the agent's name (the conversation header carries the agent name
// alone; ownership labels stay on roster, settings, and assignment
// surfaces). The left panel carries the three surface tabs — conversations,
// jobs/todos, workspace — as ICON TABS at the top of the panel, swapping
// the panel content one at a time; the projects tab (the Dec 15 projects
// of record) renders beside the three as the ruled panel placement. The
// conversations tab is home base and returns the stream; on mobile the
// header hamburger opens the left panel as the drawer and carries no
// content of its own; the drawer's conversation list runs full width with
// no minimize/show-hide chrome (the tabs are the panel's only nav).
// The header row persists through panel swaps and message scroll.
// The two-pane anatomy, the conversation stream, and the pinned composer
// ride unchanged. Chat mode drops the app's main navigation (the
// main-nav-drop ruling). Platform machinery renders nowhere (projects are
// the ruled family-side addition). Voice and the composer's model picker
// are the named exclusions and ride nowhere.
import React, { useEffect, useState } from "react";
import { Alert, Box, Drawer, IconButton, Snackbar, Stack, Typography, useMediaQuery } from "@mui/material";
import MenuRounded from "@mui/icons-material/MenuRounded";
// PORCH-190/194 (their glyphs carry): the ruled panel tabs — conversations,
// the jobs/todos calendar (the build-time design call of record), the
// workspace folder.
import ForumOutlined from "@mui/icons-material/ForumOutlined";
import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import CalendarMonthOutlined from "@mui/icons-material/CalendarMonthOutlined";
// PORCH-212: the left panel's tab family — the ruled panel tabs of the Dec
// 15 amendment, one panel content at a time, home base conversations, and
// the projects tab beside the three ([Assumed, confirm at build]: the
// projects placement resolves with the build mockups — the fourth-tab form
// ships; the organizational-layer form remains a ruling away. The glyph is
// a build-time mockup call riding PORCH-190/194's trail; the workspaces
// glyph ships as the standing candidate).
import WorkspacesOutlined from "@mui/icons-material/WorkspacesOutlined";
// PORCH-212: the exit affordance — the porchlight brand icon on BOTH
// forms (the mobile back arrow was replaced with the app logo, Dec 16;
// a home icon would be the alternate). Same exit function everywhere.
import { LampMark } from "./brand.jsx";
import ConversationSidebar from "./agent-chat-sidebar.jsx";
import MessageList from "./agent-chat-list.jsx";
// PORCH-190: the workspace browser panel — the swapped panel content of
// record (the conversations panel's own family, its content swapped).
import WorkspaceBrowser from "./agent-workspace-panel.jsx";
// PORCH-245: the workspace image viewer — the SHARED posts full-screen
// viewer mounted in its single-image shape over the workspace surface; no
// second viewer exists anywhere.
import { PhotoViewer } from "./photo-viewer.jsx";
// PORCH-194: the jobs panel — the same panel family; the one-at-a-time
// rule lives in the tab state.
import JobsPanel from "./agent-jobs-panel.jsx";
// PORCH-212: the projects panel — the ruled projects tab's content.
import ProjectsPanel from "./agent-projects-panel.jsx";
import ChatComposer from "./agent-chat-composer.jsx";
import TopicSelector from "./agent-chat-topics.jsx";
import { STALE_RECOVERY_MAX_ATTEMPTS } from "./stale-recovery.js";
// PORCH-228 (pair 1's "Conversation status surfaces of record"): the
// reconnecting affordance's grace window of record — 20 seconds of
// unresolved failure before the toast earns its render.
import { RECONNECT_GRACE_MS, reconnectToastDue } from "./agent-chat-reconnect.js";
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

/** The ruled panel tabs of record (the Dec 15 amendment, as reshaped Dec
 * 16 — projects promoted to the MAIN tab, mockup order: Projects |
 * Conversations | Jobs | Workspace): icon tabs at the top of the left
 * panel, swapping the panel content one at a time. The projects tab is
 * the default active panel on entry; the conversations tab remains home
 * base (the stream). */
export const PANEL_TABS = [
  { key: "projects", label: "Projects", Icon: WorkspacesOutlined },
  { key: "conversations", label: "Conversations", Icon: ForumOutlined },
  { key: "jobs", label: "Jobs", Icon: CalendarMonthOutlined },
  { key: "workspace", label: "Workspace", Icon: FolderOpenOutlined },
];

/** The panel tab row: the four icon tabs, the active tab highlighted. */
function PanelTabs({ active, onPanelSelect, vertical = false }) {
  return (
    <Stack
      data-testid="panel-tabs"
      direction={vertical ? "column" : "row"}
      spacing={0.5}
      alignItems={vertical ? "center" : "center"}
      sx={{ flexShrink: 0, borderBottom: vertical ? "none" : "1px solid", borderColor: "divider", p: vertical ? 0 : 0.5, bgcolor: "background.paper" }}
    >
      {PANEL_TABS.map(({ key, label, Icon }) => (
        <IconButton
          key={key}
          size="small"
          data-testid={`panel-tab-${key}`}
          aria-label={label}
          aria-pressed={active === key}
          onClick={() => onPanelSelect?.(key)}
          sx={{ color: active === key ? "primary.main" : "text.secondary", bgcolor: active === key ? "action.selected" : "transparent" }}
        >
          <Icon fontSize="small" />
        </IconButton>
      ))}
    </Stack>
  );
}

/** The left panel's content of record: the active tab's panel, one at a
 * time (the tab state decides; home base conversations). */
function PanelContent({ active, conversationsProps, workspace, jobs, projects }) {
  if (active === "workspace") {
    return <WorkspaceBrowser
      entries={workspace?.entries ?? null}
      loading={Boolean(workspace?.loading)}
      error={workspace?.error ?? ""}
      onReload={workspace?.onReload}
      onFileAction={workspace?.onFileAction}
      onRename={workspace?.onRename}
      onMove={workspace?.onMove}
      onDelete={workspace?.onDelete}
      persistScope={workspace?.persistScope ?? ""}
      pulse={workspace?.pulse ?? null}
    />;
  }
  if (active === "jobs") {
    return <JobsPanel
      jobs={jobs?.rows ?? null}
      loading={Boolean(jobs?.loading)}
      error={jobs?.error ?? ""}
      busy={jobs?.busy ?? null}
      onReload={jobs?.onReload}
      onToggle={jobs?.onToggleJob}
      onEdit={jobs?.onEdit}
      onCloseEdit={jobs?.onCloseEdit ?? null}
      onDelete={jobs?.onDelete}
      onCreate={jobs?.onCreate}
      actions={jobs?.actions ?? null}
      onPreviewSchedule={jobs?.onPreviewSchedule ?? null}
    />;
  }
  if (active === "projects") {
    return <ProjectsPanel
      projects={projects?.rows ?? null}
      conversations={projects?.conversations ?? []}
      loading={Boolean(projects?.loading)}
      error={projects?.error ?? ""}
      busy={projects?.busy ?? null}
      onCreate={projects?.onCreate}
      onMoveConversation={projects?.onMoveConversation}
      onOpenConversation={projects?.onOpenConversation}
      onStartConversation={projects?.onStartConversation}
      onReload={projects?.onReload}
      activeId={projects?.activeId ?? null}
    />;
  }
  // Home base: the conversations tab returns the stream (the Conversation
  // List anatomy rendered inside the panel).
  return <ConversationSidebar {...conversationsProps} panel />;
}

/** The sticky header row (the chrome of record — the Dec 15 amendment,
 * amended again Dec 16): the exit affordance, the (mobile) panel opener,
 * the agent's name, and the topics list right-justified, in that order,
 * BOTH forms. The exit affordance is the porchlight brand icon on BOTH
 * forms (the mobile back arrow was replaced with the app logo; a home
 * icon is the acceptable alternate) — the form ruling, never a function
 * change: it exits to the app restoring the main nav on both forms. On
 * mobile the hamburger rides IN the header row, right next to the logo —
 * never floating — and is the opener for the left panel (no content of
 * its own). No jobs icon, no workspace icon, and no member or owner label
 * render beside the agent's name: the header carries the agent name
 * alone. The row persists through panel swaps and message scroll. */
// PORCH-254 (Dec 17 ruling), the separator contract of record — line 2 is
// "[project name] - [chat name]"; the chat name alone when the conversation
// is filed under no project (no dangling separator, no invented project
// label); nothing renders when no chat name exists. Exported beside
// SurfaceHeader so the render tests pin the exact composition.
export function contextLineOf(contextProject, label) {
  const chatName = typeof label === "string" && label.trim() !== "" ? label.trim() : null;
  if (!chatName) return null;
  const projectName = typeof contextProject?.name === "string" && contextProject.name.trim() !== ""
    ? contextProject.name.trim()
    : null;
  return projectName ? `${projectName} - ${chatName}` : chatName;
}

// PORCH-254 (Dec 17 ruling): the mobile identity area renders TWO LINES —
// line 1 the agent's name, line 2 the conversation context "[project name]
// - [chat name]" — fitting the EXISTING header height (tightened
// line-height is the fit mechanism; a taller header is the defect the
// ruling retires). Desktop keeps its shipped composition (the name + the
// project indicator beside it).
export function SurfaceHeader({ agent, topicRows, busy, contextProject = null, label = null, onPickTopic, onCurate, onExit, onOpenPanel, mobile }) {
  const contextLine = mobile ? contextLineOf(contextProject, label) : null;
  return (
    <Box data-testid="chat-conversation-header" sx={{
      position: "sticky", top: 0, zIndex: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1,
      px: { xs: "8px", sm: "12px" }, py: "8px", overflow: "hidden", minWidth: 0,
      borderBottom: "1px solid", borderColor: "divider", bgcolor: "background.paper",
    }}>
      <Stack direction="row" spacing={0.5} alignItems="center" sx={{ minWidth: 0, flex: 1 }}>
        {/* PORCH-254: the logo renders at its standard in-app size — the
            main appbar's Lockup size of record (main.jsx, height 30) —
            never scaled down to make the header text fit. The text
            adapts; the chrome keeps its standard size. */}
        <IconButton size="small" data-testid="chat-exit" aria-label="Leave the conversation" onClick={onExit}
          sx={{ flexShrink: 0 }}>
          <LampMark size={30} sx={{ display: "block" }} />
        </IconButton>
        {mobile && (
          <IconButton size="small" data-testid="panel-hamburger" aria-label="Open the left panel" onClick={onOpenPanel}
            sx={{ flexShrink: 0 }}>
            <MenuRounded fontSize="small" />
          </IconButton>
        )}
        {mobile ? (
          /* PORCH-254: the ruled two-line identity area of record. Line 1
             the agent's name; line 2 the context "[project name] - [chat
             name]" (the chat name alone when unfiled — no dangling
             separator, no invented project label). The lines ride the
             tightened line-height to fit the EXISTING header height; the
             composition never grows the header to fit. */
          <Stack data-testid="chat-identity-block" sx={{ minWidth: 0, flex: 1, overflow: "hidden", justifyContent: "center" }}>
            <Typography data-testid="chat-agent-name" noWrap sx={{ fontWeight: 600, fontSize: "0.85rem", lineHeight: 1.12 }}>
              {agent?.name ?? "Agent"}
            </Typography>
            {contextLine && (
              <Typography data-testid="chat-context-line" noWrap sx={{ fontSize: "0.7rem", color: "text.secondary", lineHeight: 1.12 }}>
                {contextLine}
              </Typography>
            )}
          </Stack>
        ) : (
          <>
            <Typography variant="subtitle1" noWrap sx={{ fontWeight: 600, flexShrink: 0 }}>
              {agent?.name ?? "Agent"}
            </Typography>
            {/* The current-context indicator (PORCH-222, Dec 16 reshape): the
                open conversation's project named small beside the surface
                identity, so the member always knows what context they work in
                (mockup: the agent name with the project beside it). An unfiled
                conversation renders nothing. Display only — it never mints or
                re-files anything. DESKTOP ONLY since PORCH-254: the mobile
                identity area is the two-line block above. */}
            {contextProject?.name && (
              <Typography variant="caption" data-testid="chat-context-indicator" noWrap
                sx={{ color: "text.secondary", flexShrink: 1, mt: "2px" }}>
                {contextProject.name}
              </Typography>
            )}
          </>
        )}
      </Stack>
      <TopicSelector topics={topicRows} busy={busy} onPick={onPickTopic} onCurate={onCurate} mobile={mobile} />
    </Box>
  );
}

/**
 * The two-pane chat surface of record, carrying the Dec 15 chrome
 * amendment as amended Dec 16. Desktop: the left panel (the ruled icon
 * tabs at its top, the active tab's content below — conversations home
 * base) beside the conversation column. Mobile: the ruled mobile floor —
 * the header row ([logo exit affordance, hamburger,] agent name,
 * topics), the header hamburger opening the drawer that carries the same
 * panel (tabs + content, the conversation list full width, no minimize
 * chrome), the message stream, and the composer pinned to the pane's
 * bottom edge. The whole height is the real viewport (dvh): the composer
 * is never scrolled out of view.
 */
export function AgentChatSurface({ agent, conversation, conversations, topics = [], streamState, degraded = null, paneError = "", profilesCount = null, sendBusy = false, pendingSteers = [], unreadIds = null, respondingIds = null, curateBusy = false, contextProject = null, projectByConversation = null, workspace = null, jobs = null, projects = null, panel = "projects", onPanelSelect = null, onDraftAction = null, onSelect, onStart, onRename, onSend, onStop, onLoadEarlier, onManageTopic, onExit, topicFocus = null, onTopicFocus = null }) {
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
  // PORCH-228 (pair 1's "Conversation status surfaces of record," Dec 16,
  // 2026): reconnecting is a toast, never a layout shift. The re-arming
  // window renders NOTHING for the first 20 seconds of the failure (the
  // grace window of record — a blip that self-heals inside it renders
  // nothing at all); past the window the affordance renders as a floating
  // toast over the surface — it never occupies layout space, never pushes
  // the page down, and dismisses on recovery with zero reflow (the
  // Snackbar portal's fixed positioning carries the floating layer). The
  // earned failure state (below) is never the toast's substitute: the
  // toast only spans the re-arming window.
  const rearming = Boolean(streamState?.established === true && streamState?.connected === false && !outaged);
  const [reconnectToast, setReconnectToast] = useState(false);
  useEffect(() => {
    if (!rearming) {
      setReconnectToast(false);
      return undefined;
    }
    const failingSince = Date.now();
    const timer = setTimeout(() => {
      if (reconnectToastDue({ failingSince, now: Date.now() })) setReconnectToast(true);
    }, RECONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [rearming]);

  // The running-model line rides the multiple-options law: exactly one
  // available option renders nothing; multiple options render the line.
  const showModelLine = Number(profilesCount ?? 0) > 1;
  // The typed degradation renders NAMED via the memberStateCopy law (the
  // never-silent law) — never silent, never a transient transport error.
  const degradedCopy = degraded
    ? memberStateCopy({ state: "degraded", reason: degraded.message || "Your agent's provider could not answer this time." })
    : null;

  const topicRows = topicRowsFor(conversation?.entries ?? [], topics);
  // PORCH-235: the member's topic jump tracks the address bar beside its
  // anchor (the same affordance the deep link lands through); the picked
  // row's id of record rides via the entry layer's hook — a topic with no
  // store record yet carries no id of record and the tracker omits it.
  const pickTopic = (topicId) => {
    setScrollToTopicId(topicId);
    onTopicFocus?.(topicId);
  };

  // The deep-linked topic landing (PORCH-235): the scoped view anchors at
  // the topic of record exactly like the topics selector's own jump —
  // applied once the landed view actually renders the topic's group.
  useEffect(() => {
    if (!topicFocus?.name) return undefined;
    const entries = Array.isArray(conversation?.entries) ? conversation.entries : [];
    if (!entries.some((row) => row?.entry?.topic === topicFocus.name)) return undefined;
    setScrollToTopicId(topicFocus.name);
    return undefined;
  }, [topicFocus?.name, conversation?.entries?.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // The reply affordance rides a row's double-tap: the quote chip shows
  // the snippet; the sent row carries the quote (its association is
  // presentational — the wire's reply field is a named future ruling).
  const onReply = (row) => {
    const text = row?.entry?.role === "agent" ? stripOf(row.entry.text) : row?.entry?.text ?? "";
    setReplyTo(text ? text.slice(0, 200) : null);
  };

  // The conversations sidebar is the panel's home-base content in BOTH
  // forms: opening a conversation clears the drawer; the member's own
  // rename rides unchanged.
  const conversationsProps = {
    conversations,
    selectedId: conversation?.sessionId ?? null,
    unreadIds,
    respondingIds,
    projectByConversation,
    onOpen: (conversationId) => { onSelect?.(conversationId); setDrawerOpen(false); },
    onStart,
    onRename,
  };

  // The hamburger of record: opens the left panel as the drawer on mobile
  // (the ruled mobile floor). It carries no content of its own.
  const openPanel = () => setDrawerOpen(true);
  const closePanel = () => setDrawerOpen(false);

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
      {/* PORCH-228: the reconnecting affordance of record — the floating
          toast, earned only past the 20-second grace window while the
          stream re-arms. It floats over the surface (the Snackbar portal's
          fixed positioning): it never occupies layout space, never pushes
          the page down, never shifts content on appear or dismiss, and
          disappears on the first recovered frame. */}
      <Snackbar
        open={rearming && reconnectToast}
        data-testid="reconnect-toast"
        message="Reconnecting…"
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      />
      {degraded && (
        <Alert severity={degradedCopy.tone} data-testid="provider-degraded" sx={{ borderRadius: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{degradedCopy.line}</Typography>
          {degradedCopy.reason && <Typography variant="body2">{degradedCopy.reason}</Typography>}
        </Alert>
      )}
      {paneError && <Alert severity="warning" data-testid="pane-error" sx={{ borderRadius: 0 }}>{paneError}</Alert>}
      <Stack direction="row" sx={{ flex: 1, minHeight: 0 }}>
        {/* The left panel of record on desktop: the ruled icon tabs at the
            panel's top, one panel content at a time below. The chat's
            header row is unaffected by any swap. */}
        {!mobile && (
          <Box data-testid="left-panel-slot" sx={{ width: 280, flexShrink: 0, borderRight: "1px solid", borderColor: "divider", display: "flex", flexDirection: "column", bgcolor: "background.paper" }}>
            <PanelTabs active={panel ?? "projects"} onPanelSelect={onPanelSelect} />
            <Box data-testid={`panel-content-${panel ?? "projects"}`} sx={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column" }}>
              <PanelContent active={panel ?? "projects"} conversationsProps={conversationsProps} workspace={workspace} jobs={jobs} projects={projects} />
            </Box>
          </Box>
        )}
        <Box data-testid="conversation-column" sx={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, overflowX: "hidden", bgcolor: "background.paper", position: "relative" }}>
          <SurfaceHeader agent={agent} topicRows={topicRows} busy={curateBusy} contextProject={contextProject}
            label={conversation?.label ?? null} onOpenPanel={openPanel}
            onPickTopic={pickTopic} onCurate={(row) => onManageTopic?.(row)} onExit={onExit} mobile={mobile} />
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
        {/* On mobile the same panel rides the drawer — the header
            hamburger's opener; one drawer, the tabs + the active content.
            The drawer (the opened side nav of record) carries the panel
            full width: the conversation list maximizes into it, no
            minimize/show-hide chrome, the tabs are the panel's only nav. */}
        {mobile && (
          <Drawer data-testid="left-panel-drawer" anchor="left" open={drawerOpen} onClose={closePanel}
            PaperProps={{ sx: { width: 300, maxWidth: "92vw" } }}>
            <Box sx={{ width: "100%", height: "100%", display: "flex", flexDirection: "column" }}>
              <PanelTabs active={panel ?? "projects"} onPanelSelect={onPanelSelect} />
              <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
                <PanelContent active={panel ?? "projects"} conversationsProps={conversationsProps} workspace={workspace} jobs={jobs} projects={projects} />
              </Box>
            </Box>
          </Drawer>
        )}
      </Stack>
      {/* PORCH-245: the workspace image viewer of record — the shipped
          full-screen viewer (the posts PhotoViewer, single-image shape)
          opened by the workspace browser's image triggers. It overlays
          above the workspace tab on BOTH forms (fixed full-viewport with
          the viewer's own z-1300 chrome) and never changes the panel's
          layout: the panel swap mechanics are untouched. The mount rides
          the member-scoped workspace serving routes alone — every fetch
          (load, zoom-original, save) goes through the one actions seam the
          pane wires; posts surfaces mount the same component unchanged
          with their own sets. */}
      {workspace?.imageViewer && (
        <PhotoViewer
          post={workspace.imageViewer.post}
          ids={workspace.imageViewer.ids}
          actions={workspace.imageViewer.actions}
          startIndex={0}
          singleImage
          onClose={() => workspace.imageViewer.onClose()}
        />
      )}
    </Box>
  );
}

function stripOf(text) {
  return typeof text === "string" ? text.replace(/PERSONALITY-DRAFT-BEGINS[\s\S]*?PERSONALITY-DRAFT-ENDS/g, "").trim() : "";
}

export default AgentChatSurface;
