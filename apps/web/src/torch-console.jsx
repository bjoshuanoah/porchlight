// PORCH-319: Torch's standing interface — the member agent experience
// CONSUMED verbatim (the interface-parity pair). The owner-settings Torch
// item is the interface home: the standing surface renders THE member
// surface of record (agent-chat-surface.jsx's AgentChatSurface — the pair-1
// chrome and stream laws, the pair-6 conversation and topics machinery,
// pair-14 rendering, pair-15 gauge) keyed to torch:hub stores; the setup-mode
// chat pane (AssistantSetupPanel) renders the SAME chat column components
// over the SAME torch wiring hook in its compact embed (one surface at two
// lifecycle states, never a second chat). PORCH-342: the standing render
// opens on the CONVERSATION ONLY — the governing admin rows (entity state,
// the compact profile-assignment row, the grant list) render behind the
// chat sidebar's settings wheel, swapped into the chat window area on
// demand (never both rendered; panel and scroll state preserved) and their
// admin-family reads fire only with the view open. Admin wording, the
// admin rows, the settings-wheel split, the setup lifecycle state, and
// owner-class access are the closed sanctioned divergences; nothing else
// diverges and nothing is reimplemented Torch-side. Names resolve hub-side
// (never DIDs); zero key, token, or URL strings render anywhere.
import React, { useEffect, useState } from "react";
import { useMediaQuery } from "@mui/material";
import {
  Alert, Box, Button, Chip, IconButton, Paper, Stack, Typography,
} from "@mui/material";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import { cssVars } from "./theme.js";
import { providerRefused } from "./setup-model.js";
import AgentChatSurface, { SurfaceHeader, topicRowsFor } from "./agent-chat-surface.jsx";
// PORCH-319: the consumed member chat machinery — the stream laws, the
// composer toolbar with the gauge — ride the member modules directly (the
// setup embed's chat column renders the same components the standing
// surface's AgentChatSurface composes), never a Torch-side re-render.
import { ChatComposer } from "./agent-chat-composer.jsx";
import MessageList from "./agent-chat-list.jsx";
// PORCH-318: the profile-assignment admin row renders the ONE shared
// assign control (the same component Setup & Diagnostics renders) — two
// renderings of one write, never a parallel affordance.
import { HubAdminAssignRow } from "./agent.jsx";
// PORCH-319: the shared conversation delete confirm dialog (the member
// pane's own dialog component; the bare click never deletes).
import { ConversationDeleteDialog } from "./agent-delete-dialog.jsx";
// PORCH-319: the torch conversation wiring — the member conversation state
// machine over the torch socket seam, one hook for BOTH lifecycle states.
import { TORCH_ENTITY_KEY, useTorchConversation } from "./torch-chat.js";

const ASSISTANT_NAME = "Torch";

/** The refusal alert classes the setup affordances hang beside (the never-
 *  silent law; a failed provider test renders the hub's named state — the
 *  warning class rides beside the Continue-with-standard-setup affordance
 *  the connect step carries). */
function refusalSeverity(code) {
  return providerRefused(code) ? "warning" : "error";
}

// PORCH-321: the panel read of record. The settled state carries `loaded`
// EXPLICITLY — an honest empty (`rows: []`, 200 from the hub) is a settled
// read, never still-loading: the pre-fix loading formula (`rows.length === 0
// && !error`) conflated the hub's honest zeros with an in-flight read and
// held the projects tab (and the jobs tab, same formula) on its indefinite
// loader forever — Torch's reads return zeros that are real states, not
// pending fetches. A refusal settles the same way with its error copy (
// the never-silent law). Exported for the regression test.
export async function loadInto(setState, loader, pick) {
  try {
    const result = await loader();
    setState({ rows: pick(result) ?? [], error: "", loaded: true });
  } catch (cause) {
    setState({ rows: [], error: cause?.message || "The hub refused that read.", loaded: true });
  }
}

/** Grant rows' flip control — owner-managed, one row per member, the name
 *  carried from the hub's own projection (never a DID). */
function TorchGrantRow({ row, onFlip, busy }) {
  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 0.5 }} data-testid="torch-grant-row">
      <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>{row.name}</Typography>
      <Button
        size="small" variant={row.granted === true ? "contained" : "outlined"} disabled={Boolean(busy)}
        data-testid="torch-grant-flip"
        onClick={() => onFlip?.(row.memberId, row.granted !== true)}
      >
        {row.granted === true ? "Chat granted" : "Chat refused"}
      </Button>
    </Stack>
  );
}

/** The set-up wizard's assistant embed — the SAME chat column the standing
 *  surface renders (SurfaceHeader + MessageList + ChatComposer over ONE
 *  torch wiring hook; torch-stream.js is the ONE transport): the setup
 *  lifecycle state of the one surface, never a second chat. No turn
 *  composes until the hub's connect-and-test gate passes — the refused
 *  send's named code classes the alert severity (warning beside the
 *  Continue affordance the connect step carries). The embed reads live (its
 *  surface is the conversation under the wizard's seat — a history re-read
 *  rides the standing home's open seam, the same hub reads every time the
 *  owner opens it). */
export function TorchChatPane({ url, getAuth, approvalActions = null, onEventAppend = null, onRefusal = null, onExit = null, height = { xs: 420, sm: 480 } }) {
  // PORCH-330: the ONE approval-control family rides the same hook in BOTH
  // lifecycle states — the embed's actions carry only the approval seam
  // subset (the ledger read seeds the controls' statuses of record; the
  // decision write rides the ONE audited route), and the embed's chat
  // read law is unchanged (the surface reads live; the history re-read
  // rides the standing home's open seam).
  const actions = approvalActions
    ? { decideTorchApproval: approvalActions?.decideTorchApproval, loadTorchApprovals: approvalActions?.loadTorchApprovals }
    : null;
  const torch = useTorchConversation({ actions, url, getAuth, onRefusal, onEventAppend });
  const mobile = useMediaQuery("(max-width:768px)");
  const [scrollToTopicId, setScrollToTopicId] = useState(null);
  const topicRows = topicRowsFor(torch.conversation?.entries ?? [], [], torch.conversation?.topicIndex ?? null);
  const selectedSid = torch.selectedId ?? null;
  const agentRow = { name: ASSISTANT_NAME, agentId: TORCH_ENTITY_KEY };

  return (
    <Box data-testid="torch-setup-chat" sx={{
      border: `1px solid ${cssVars.border}`, borderRadius: 14, bgcolor: "background.paper",
      display: "flex", flexDirection: "column", overflow: "hidden", height,
    }}>
      <SurfaceHeader
        agent={agentRow}
        topicRows={topicRows}
        busy={false}
        onPickTopic={(topicId) => setScrollToTopicId(topicId)}
        onExit={onExit ?? undefined}
        mobile={mobile}
      />
      <MessageList
        agent={agentRow}
        conversation={torch.conversation}
        topics={topicRows}
        onLoadEarlier={!torch.conversation?.hasMore ? null : undefined}
        scrollToTopicId={scrollToTopicId}
        // PORCH-330: the proposal rows' Approve/Decline write rides the
        // ONE decision route the gate's ledger evaluates (audited) in BOTH
        // lifecycle states — the setup-mode pane and the standing surface
        // are the same surface.
        onApprovalDecision={(approvalId, approved) => torch.decideApproval(approvalId, approved)}
      />
      <ChatComposer
        agent={agentRow}
        contextSummary={torch.conversation?.contextSummary ?? null}
        responding={Boolean(torch.sendBusyFor?.has(selectedSid))}
        sendBusy={Boolean(torch.sendBusyFor?.has(selectedSid))}
        onSend={(text) => void torch.send(text)}
        onStop={torch.stop}
      />
      {torch.refusal && (
        <Alert severity={refusalSeverity(torch.refusal.code)} sx={{ m: 1 }} data-testid="torch-send-refusal">{torch.refusal.message}</Alert>
      )}
      {torch.paneError && <Alert severity="warning" sx={{ m: 1 }} data-testid="torch-pane-error">{torch.paneError}</Alert>}
    </Box>
  );
}

/** The settings view the wheel swaps into the chat window area (PORCH-342).
 *  The admin rows of record — entity state, the compact model-profile
 *  assignment row (option list only with the picker open), the chat-access
 *  grant list — ride the same components and the SAME reads the standing
 *  rows always used, moved wholesale out of the standing render. Admin
 *  reads (status, grants, the assignment family) fire only when THIS view
 *  is open; the default render fires none. Scope fences: admin rows of
 *  record only — no member roster, no LLM Settings profile-store browser;
 *  names resolve hub-side (never DIDs), zero key/token/URL strings. */
export function TorchSettingsView({ status = null, grants = null, grantBusy = false, grantedNotice = "", onDiscardNotice = null, onFlipGrant = null, onBack = null, actions = null, initial = null, model = null }) {
  const rows = grants ?? { rows: [], error: "" };
  const hubUnwired = status !== null && !status?.entity;

  async function flipGrant(memberId, granted) {
    if (!onFlipGrant) return;
    await onFlipGrant(memberId, granted);
  }

  return (
    <Box data-testid="torch-settings-view" sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
      <Stack direction="row" spacing={1} alignItems="center">
        <Button size="small" startIcon={<span aria-hidden="true">‹</span>} data-testid="torch-settings-back"
          onClick={() => onBack?.()}>
          Back to the conversation
        </Button>
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }} data-testid="torch-settings-title">Torch settings</Typography>
      </Stack>

      {/* A refused surface read renders the hub's plain language verbatim
          (the audited denial of record; never a guessed state). */}
      {status?.refused && <Alert severity="error" data-testid="torch-settings-refused">{status.refused}</Alert>}

      {hubUnwired && (
        <Alert severity="info" data-testid="torch-entity-absent">
          Torch is not set up on this hub yet.
        </Alert>
      )}

      {/* The entity state row (carried verbatim out of the standing render). */}
      <Box>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: "wrap" }}>
          <Typography variant="subtitle2">Entity state</Typography>
          <Chip size="small" sx={{ height: 20, fontSize: 10 }}
            label={status?.entity ? `${status.entity.name ?? ASSISTANT_NAME} — ${status.entity.authority ?? "hub-admin"}` : "not created yet"} />
          {status?.access?.role && <Typography variant="body2" color="text.secondary">Reading as {status.access.role}.</Typography>}
        </Stack>
      </Box>

      {/* The compact profile-assignment row: the ONE shared assign control
          in its picker presentation — the profile-store option list mounts
          only with the picker open (the always-visible profile dump is the
          pinned regression); a selection writes through the one
          profile-assignments vertical (audited, live apply, names never DIDs). */}
      <HubAdminAssignRow
        actions={actions}
        presentation="picker"
        seeds={{ typeState: initial?.assignments ?? undefined, profiles: initial?.profiles ?? undefined }}
        model={model}
      />

      {/* The chat-access grant list (carried verbatim out of the standing render). */}
      <Box>
        <Typography variant="subtitle2" sx={{ mb: 0.5 }} data-testid="torch-grant-list">Chat access (owner-managed)</Typography>
        {grantedNotice && <Alert severity="success" onClose={() => onDiscardNotice?.()} sx={{ mb: 1 }}>{grantedNotice}</Alert>}
        {rows.error && <Alert severity="error">{rows.error}</Alert>}
        {!rows.error && rows.rows.length === 0 && (
          <Typography variant="body2" color="text.secondary">
            No delegate grants yet.
          </Typography>
        )}
        {rows.rows.map((row) => (
          <TorchGrantRow key={row.memberId} row={row} busy={grantBusy} onFlip={(memberId, granted) => void flipGrant(memberId, granted)} />
        ))}
      </Box>
    </Box>
  );
}

/** The owner-settings Torch item's standing interface: the member agent
 *  experience CONSUMED (AgentChatSurface keyed to torch:hub) with the
 *  governing admin rows beneath. The acting principal is verified hub-side
 *  on every read and send — the client renders the hub's verdicts and
 *  refusals verbatim, never invented copy. */
export function TorchConsoleScreen({ data, actions, navigate = null, initial = null, onExit = null }) {
  const [status, setStatus] = useState(() => initial?.status ?? null);
  const [grants, setGrants] = useState(() => initial?.grants ?? { rows: [], error: "" });
  const [grantBusy, setGrantBusy] = useState(false);
  const [grantedNotice, setGrantedNotice] = useState("");
  // PORCH-342: the admin rows live behind the settings wheel; the wheel's
  // open state is this boolean — false (the seeded default), and the
  // standing render carries ZERO admin-family rows.
  const [settingsOpen, setSettingsOpen] = useState(() => Boolean(initial?.settingsOpen));
  // PORCH-321's settled-read shape { rows, error, loaded } — the topics read
  // rides the same loadInto panel family. Only `rows` (the topic-projection
  // array the hub returns) enters the member surface's `topics` prop: the
  // consumed MessageList resolves group titles with topics.find(...) after a
  // bare truthiness guard, so passing the settled wrapper here crashed the
  // standing surface with "r.find is not a function" as soon as a rendered
  // message group asked for its topic title.
  const [torchTopics, setTorchTopics] = useState(() => initial?.torchTopics ?? { rows: [], error: "", loaded: false });
  // PORCH-222's reshape carries: projects is the default active panel on
  // entry (the promoted main tab — the member surface's own law).
  const [panel, setPanel] = useState("projects");
  // PORCH-321: the panel states seed from `initial` (test entry renders a
  // settled read directly) and carry the explicit `loaded` fact.
  const [projects, setProjects] = useState(() => initial?.projects ?? { rows: [], error: "", loaded: false });
  const [workspace, setWorkspace] = useState(() => initial?.workspace ?? { entries: null, error: "", loaded: false });
  const [jobs, setJobs] = useState(() => initial?.jobs ?? { rows: [], error: "", loaded: false });
  const [deleteIntent, setDeleteIntent] = useState(null);

  const origin = actions?.setupOrigin?.() ?? (typeof window !== "undefined" ? window.location.origin : null);
  const getAuth = () => actions?.setupAuth?.() ?? null;
  const torch = useTorchConversation({ actions, url: origin, getAuth });

  useEffect(() => {
    // PORCH-342 (default state = conversation only): the standing render
    // fires ZERO admin-family reads. The topics read rides (chat/panel
    // machinery — the header topics list), and the panel reads below ride
    // with `panel`; the admin-family reads (entity status, grants, the
    // assignment family the assignment row itself mounts) fire only when
    // the settings view is open (the effect keyed to settingsOpen).
    void loadInto(setTorchTopics, actions?.loadTorchTopics, (r) => r?.topics);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // PORCH-342: the admin-family reads fire ONLY with the settings view —
  // every opening re-reads (the hub's live state, never a stale cache).
  useEffect(() => {
    if (!settingsOpen) return undefined;
    void (async () => {
      try {
        const next = await actions?.loadTorchStatus?.();
        setStatus(next ?? null);
      } catch (cause) {
        setStatus({ refused: cause?.message || "The hub refused the Torch surface." });
      }
    })();
    void loadInto(setGrants, actions?.loadTorchGrants, (r) => r?.grants);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsOpen]);

  useEffect(() => {
    if (panel === "projects") void loadInto(setProjects, actions?.loadTorchProjects, (r) => r?.projects);
    if (panel === "workspace") void (async () => {
      try {
        const tree = await actions?.loadTorchWorkspaceTree?.();
        setWorkspace({ entries: tree?.entries ?? tree ?? null, error: "", loaded: true });
      } catch (cause) {
        setWorkspace({ entries: null, error: cause?.message || "The hub refused that read.", loaded: true });
      }
    })();
    if (panel === "jobs") void loadInto(setJobs, actions?.loadTorchJobs, (r) => r?.jobs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);

  const selectedSid = torch.selectedId ?? null;
  const selectedBusy = Boolean(torch.sendBusyFor?.has(selectedSid));

  async function flipGrant(memberId, granted) {
    setGrantBusy(true);
    try {
      await actions?.setTorchGrant?.(memberId, granted);
      await loadInto(setGrants, actions?.loadTorchGrants, (r) => r?.grants);
      setGrantedNotice(granted ? "Chat access granted." : "Chat access revoked.");
    } catch (cause) {
      setGrantedNotice(cause?.message || "The hub refused that flip.");
    } finally {
      setGrantBusy(false);
    }
  }

  async function confirmDelete() {
    const intent = deleteIntent;
    if (!intent?.id) return;
    setDeleteIntent({ ...intent, busy: true, error: "" });
    const landed = await torch.deleteConversation(intent.id, true);
    if (landed?.ok) setDeleteIntent(null);
    else setDeleteIntent({ ...intent, busy: false, error: landed?.error || "The hub refused that delete." });
  }

  const hubUnwired = status !== null && !status?.entity;
  const agentRow = { name: status?.entity?.name ?? ASSISTANT_NAME, agentId: TORCH_ENTITY_KEY };

  // The settings wheel — the chat sidebar icon row's trailing control
  // (Torch-side only; the member surface passes nothing). Toggling
  // renders/closes the settings view in the chat window area; the back
  // affordance (inside the view) restores the conversation the same way.
  const settingsWheel = (
    <IconButton size="small" data-testid="torch-settings-wheel" aria-label="Torch settings"
      aria-pressed={settingsOpen}
      onClick={() => setSettingsOpen((open) => !open)}
      sx={{ color: settingsOpen ? "primary.main" : "text.secondary", bgcolor: settingsOpen ? "action.selected" : "transparent" }}>
      <SettingsOutlined fontSize="small" />
    </IconButton>
  );
  const settingsView = (
    <TorchSettingsView
      status={status}
      grants={grants}
      grantBusy={grantBusy}
      grantedNotice={grantedNotice}
      onDiscardNotice={() => setGrantedNotice("")}
      onFlipGrant={flipGrant}
      onBack={() => setSettingsOpen(false)}
      actions={actions}
      initial={initial}
      model={status?.model ?? null}
    />
  );

  return <Stack spacing={2}>
    <Box>
      <Typography variant="h6" gutterBottom data-testid="torch-console-title">{ASSISTANT_NAME}</Typography>
      <Typography variant="body2" color="text.secondary">
        The hub's admin agent.
      </Typography>
    </Box>

    {/* PORCH-319: the consumed member surface — the pair-1 chrome and
        stream laws, the combined panel (projects default tab, the topics
        selector, the topic landing, parallel conversations with turn
        continuity, conversation deletion at the owner-class confirm), and
        the composer toolbar with the gauge — at torch:hub scope.
        PORCH-342: the standing render opens on the CONVERSATION ONLY —
        zero admin-family rows beside it; the admin rows ride the settings
        wheel's view. */}
    <Box data-testid="torch-standing-chat" sx={{
      border: `1px solid ${cssVars.border}`, borderRadius: "14px", overflow: "hidden", bgcolor: "background.paper",
    }}>
      <AgentChatSurface
        height={{ xs: "72vh", md: "80vh" }}
        agent={agentRow}
        conversation={torch.conversation}
        conversations={torch.conversationsList}
        topics={torchTopics.rows}
        streamState={torch.streamState}
        paneError={torch.paneError}
        sendBusy={selectedBusy}
        pendingSteers={[]}
        unreadIds={torch.unreadIds}
        respondingIds={torch.respondingIds}
        workspace={{
          entries: workspace.entries,
          loading: !workspace.loaded,
          error: workspace.error,
          onReload: () => { setPanel("workspace"); },
          persistScope: "torch",
        }}
        jobs={{
          rows: jobs.rows,
          loading: !jobs.loaded,
          error: jobs.error,
          onReload: () => { setPanel("jobs"); },
        }}
        projects={{
          rows: projects.rows,
          conversations: torch.conversationsList,
          loading: !projects.loaded,
          error: projects.error,
          onOpenConversation: (conversationId) => { setPanel("conversations"); void torch.selectConversation(conversationId); },
          onReload: () => { setPanel("projects"); },
          // PORCH-321: the new-conversation affordance of record — the +
          // CTA at the top of General (and per-project sections) rides the
          // ONE torch create family (nothing was wired before, so the
          // affordance never rendered and creation had no path). Torch's
          // project rows render machinery-filed memberships only (the
          // surface holds no filing write and invents none), so a fresh
          // conversation auto-files under General — the standing default
          // membership; the row renders in the panel's General group.
          onStartConversation: (projectId) => void torch.startConversation(),
          activeId: selectedSid,
        }}
        panel={panel}
        onPanelSelect={setPanel}
        onSelect={(conversationId) => void torch.selectConversation(conversationId)}
        onStart={() => { void torch.startConversation(); }}
        onRename={(conversationId, label) => void torch.renameConversation(conversationId, label)}
        onDelete={(conversationId) => {
          const row = (torch.conversationsList ?? []).find((candidate) => candidate.id === conversationId) ?? null;
          setDeleteIntent({ id: conversationId, label: row?.label ?? "this conversation", busy: false, error: "" });
        }}
        onSend={(text) => void torch.send(text)}
        onStop={torch.stop}
        onLoadEarlier={() => void torch.loadEarlier()}
        onExit={onExit ?? undefined}
        topicFocus={torch.topicFocus}
        onTopicFocus={torch.setTopicFocus}
        // PORCH-330: the proposal rows' Approve/Decline write — the ONE
        // decision route the gate's ledger evaluates (audited).
        onApprovalDecision={(approvalId, approved) => torch.decideApproval(approvalId, approved)}
        // PORCH-342: the settings wheel rides the chat sidebar's icon row
        // (Torch-side machinery inside the sanctioned-divergence set; the
        // member surface passes nothing) and the admin rows swap into the
        // chat window area only while the wheel is open — the conversation
        // hidden, never both.
        sidebarAddon={settingsWheel}
        windowSwap={settingsOpen ? { active: true, view: settingsView } : { active: false, view: null }}
      />
    </Box>

    {/* A refused send's hub verdict renders beside the surface (the
        composer owns its stream laws; the refusal is the never-silent slot). */}
    {torch.refusal && (
      <Alert severity={refusalSeverity(torch.refusal.code)} data-testid="torch-send-refusal">
        {torch.refusal.message}
      </Alert>
    )}

    {/* The delete of record: the shared confirm dialog the member pane
        renders — the bare click never deletes; the hub's refusal renders
        verbatim in the dialog's error slot. */}
    <ConversationDeleteDialog
      intent={deleteIntent}
      onClose={() => setDeleteIntent(null)}
      onConfirm={() => void confirmDelete()}
    />
  </Stack>;
}

export default TorchConsoleScreen;
