// PORCH-312: Torch's standing interface — the owner-settings Torch item is
// the interface home. The standing chat is the SAME streaming conversation
// seam the setup chat renders (one surface at two lifecycle states, never a
// second chat — the setup pane and this screen render one component), and
// the combined panel is the member-experience panel machinery (the ruled
// Projects | Conversations | Jobs | Workspace tab row, one panel at a time)
// reading Torch's own stores only (`member:torch:hub:…` / Torch's own id).
// The admin rows (chat-access grant list, model-profile assignment, entity
// state) render beside it. Owner and owner-granted delegates only, enforced
// hub-side on every read; the client renders the hub's plain language
// verbatim, never invented copy. Names resolve hub-side (never DIDs); zero
// key, token, or URL strings render anywhere.
import React, { useEffect, useRef, useState } from 'react';
import {
  Alert, Box, Button, Chip, Divider, IconButton, Paper, Stack,
  TextField, Typography,
} from '@mui/material';
import { cssVars } from './theme.js';
import { openTorchStream } from './torch-stream.js';
import { providerRefused } from './setup-model.js';
import { PANEL_TABS } from './agent-chat-surface.jsx';
import { ConversationSidebar } from './agent-chat-sidebar.jsx';
import { ProjectsPanel } from './agent-projects-panel.jsx';
import { WorkspaceBrowser } from './agent-workspace-panel.jsx';
import { JobsPanel } from './agent-jobs-panel.jsx';
import { TypeAssignmentState } from './agent.jsx';

const ASSISTANT_NAME = 'Torch';

/** The hub tool families' family language — the pane's phrase bank of
 *  record for the hub tool families (the runtime contract bank never lists
 *  hub-side tools, so the pane carries the hub families verbatim). */
const TORCH_TOOL_PHRASES = Object.freeze({
  hub_status: 'Checked the hub\'s services and boot state',
  setup_progress: 'Read the setup progress list',
  tunnel_status: 'Read the remote-access status',
  model_connections: 'Tested the connected model endpoints',
  propose_admin_action: 'Proposed a setup change for your approval',
  apply_admin_action: 'Applied the change you approved',
});

function phraseFor(name) {
  return TORCH_TOOL_PHRASES[name] ?? `Used ${String(name ?? 'a tool')}`;
}

/** The standing chat surface of record — THE Torch chat component. The
 *  setup-mode pane (AssistantSetupPanel) and the owner-settings standing
 *  screen render THIS component: same entries box anatomy, same send/stop
 *  seam over the torch socket transport, same refusal rendering (the hub's
 *  named message verbatim; the provider verdict's code hangs the
 *  Continue-with-standard-setup affordance beside it when a caller passes
 *  one). No turn composes until the hub's connect-and-test gate passes. */
export function TorchChatPane({ url, getAuth, onEventAppend = null, maxHeight = 320, emptyNote = null }) {
  const [entries, setEntries] = useState([]);
  const [state, setState] = useState({ connected: false, established: false, attempts: 0 });
  const [text, setText] = useState('');
  const [refusal, setRefusal] = useState(null);
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef(null);

  useEffect(() => {
    const stream = openTorchStream({
      url,
      getAuth,
      onEvent: (envelope) => {
        const entry = envelope?.entry;
        if (entry && typeof entry === 'object') {
          setEntries((current) => current.some((row) => row.id && row.id === entry.id) ? current : [...current, entry]);
          onEventAppend?.(envelope);
        }
      },
      onState: setState,
    });
    return () => stream.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [entries.length]);

  async function send(event) {
    event?.preventDefault();
    const message = String(text ?? '').trim();
    if (!message || busy) return;
    setBusy(true);
    setRefusal(null);
    setEntries((current) => [...current, { id: `local-${Date.now()}`, role: 'user', text: message, local: true }]);
    setText('');
    const stream = openTorchStream({ url, getAuth });
    const ack = await stream.send(message).catch(() => null);
    setBusy(false);
    if (ack && ack.ok === false) {
      setRefusal({ code: ack.code, message: ack.message ?? `The assistant refused that turn.` });
    }
  }

  async function stop() {
    const stream = openTorchStream({ url, getAuth });
    await stream.stop().catch(() => null);
  }

  return <Box>
    <Stack direction="row" spacing={2} alignItems="center" sx={{ mb: 1 }}>
      <Typography variant="subtitle2">{ASSISTANT_NAME}</Typography>
      <Chip size="small" sx={{ height: 20, fontSize: 10 }} label={state.established ? 'live' : state.connected ? 'connecting' : 'offline'} />
    </Stack>
    <Box ref={scrollRef} sx={{
      maxHeight, overflow: 'auto', border: `1px solid ${cssVars.border}`,
      borderRadius: 12, p: 1.5, display: 'flex', flexDirection: 'column', gap: 1, bgcolor: 'background.paper',
    }} data-testid="torch-entries">
      {entries.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          {emptyNote ?? `Ask ${ASSISTANT_NAME} to check the hub, explain a step, or troubleshoot access — it proposes changes and applies them only with your approval.`}
        </Typography>
      )}
      {entries.map((entry) => {
        if (entry.role === 'tool') {
          return <Typography key={entry.id ?? `${entry.at}-${entry.tool}`} variant="caption" color="text.secondary" sx={{ pl: 1 }}>
            {phraseFor(entry.tool)}
          </Typography>;
        }
        const mine = entry.role === 'user' || entry.local;
        return (
          <Paper key={entry.id ?? `${entry.at}-${mine}`} elevation={0} sx={{
            alignSelf: mine ? 'flex-end' : 'flex-start',
            bgcolor: mine ? cssVars.warm : 'background.default',
            border: `1px solid ${cssVars.border}`,
            borderRadius: 12, px: 1.5, py: 1, maxWidth: '92%',
          }}>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{entry.text}</Typography>
          </Paper>
        );
      })}
      {busy && <Typography variant="caption" color="text.secondary">{ASSISTANT_NAME} is working…</Typography>}
    </Box>
    {refusal && (
      <Alert severity={providerRefused(refusal.code) ? 'warning' : 'error'} sx={{ mt: 1 }}>{refusal.message}</Alert>
    )}
    <Stack component="form" direction="row" spacing={1} onSubmit={send} sx={{ mt: 1 }}>
      <TextField fullWidth size="small" value={text} onChange={(event) => setText(event.target.value)} placeholder={`Ask ${ASSISTANT_NAME}…`} />
      <Button type="submit" variant="contained" disabled={busy || !text.trim()}>Send</Button>
      <Button variant="text" onClick={stop}>Stop</Button>
    </Stack>
  </Box>;
}

const PANEL_WIDTH = 300;

/** The standing interface's own reads are page-loaded once and reloaded on
 *  demand — reads, never sockets (the only socket seam is the chat's own
 *  torch transport above). A refused read renders the hub's message
 *  verbatim in the panel's error slot. */
async function loadInto(setState, loader, pick) {
  try {
    const result = await loader();
    setState({ rows: pick(result) ?? [], error: '' });
  } catch (cause) {
    setState({ rows: [], error: cause?.message || 'The hub refused that read.' });
  }
}

/** Grant rows' flip control — owner-managed, one row per member, the name
 *  carried from the hub's own projection (never a DID). */
function TorchGrantRow({ row, onFlip, busy }) {
  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 0.5 }} data-testid="torch-grant-row">
      <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>{row.name}</Typography>
      <Button
        size="small" variant={row.granted === true ? 'contained' : 'outlined'} disabled={Boolean(busy)}
        data-testid="torch-grant-flip"
        onClick={() => onFlip?.(row.memberId, row.granted !== true)}
      >
        {row.granted === true ? 'Chat granted' : 'Chat refused'}
      </Button>
    </Stack>
  );
}

/** The owner-settings Torch item's standing interface: the standing chat,
 *  the combined panel beside it (member-experience tab laws, torch-scoped
 *  reads), and the governing admin rows. The acting principal is verified
 *  hub-side on every read and send — the client never decides beyond what
 *  the hub's verdicts and refusals render. */
export function TorchConsoleScreen({ data, actions, navigate = null, initial = null }) {
  const [status, setStatus] = useState(() => initial?.status ?? null);
  const [grants, setGrants] = useState(() => initial?.grants ?? { rows: [], error: '' });
  const [grantBusy, setGrantBusy] = useState(false);
  const [assignments, setAssignments] = useState(() => initial?.assignments ?? null);
  const [assignError, setAssignError] = useState('');
  const [grantedNotice, setGrantedNotice] = useState('');
  const [panel, setPanel] = useState('conversations');
  const [conversations, setConversations] = useState(() => initial?.conversations ?? { rows: [], error: '' });
  const [activeConversation, setActiveConversation] = useState(null);
  const [entries, setEntries] = useState({ rows: [], error: '' });
  const [projects, setProjects] = useState({ rows: [], error: '' });
  const [workspace, setWorkspace] = useState({ entries: null, error: '' });
  const [jobs, setJobs] = useState({ rows: [], error: '' });

  const origin = actions?.setupOrigin?.() ?? (typeof window !== 'undefined' ? window.location.origin : null);
  const getAuth = () => actions?.setupAuth?.() ?? null;

  useEffect(() => {
    void (async () => {
      try {
        const next = await actions?.loadTorchStatus?.();
        setStatus(next ?? null);
      } catch (cause) {
        setStatus({ refused: cause?.message || 'The hub refused the Torch surface.' });
      }
    })();
    void loadInto(setGrants, actions?.loadTorchGrants, (r) => r?.grants);
    void (async () => {
      try {
        const next = await actions?.loadAssignments?.({ agentType: 'hub-admin' });
        setAssignments(next ?? null);
      } catch (cause) {
        setAssignError(cause?.message || '');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadInto(setConversations, actions?.loadTorchConversations, (r) => r?.conversations);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (panel === 'projects') void loadInto(setProjects, actions?.loadTorchProjects, (r) => r?.projects);
    if (panel === 'workspace') void (async () => {
      try {
        const tree = await actions?.loadTorchWorkspaceTree?.();
        setWorkspace({ entries: tree?.entries ?? tree ?? null, error: '' });
      } catch (cause) {
        setWorkspace({ entries: null, error: cause?.message || 'The hub refused that read.' });
      }
    })();
    if (panel === 'jobs') void loadInto(setJobs, actions?.loadTorchJobs, (r) => r?.jobs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);

  async function openConversation(id) {
    setActiveConversation(id);
    try {
      const next = await actions?.loadTorchEntries?.(id);
      setEntries({ rows: next?.entries ?? [], error: '' });
    } catch (cause) {
      setEntries({ rows: [], error: cause?.message || 'The hub refused that read.' });
    }
  }

  async function flipGrant(memberId, granted) {
    setGrantBusy(true);
    try {
      await actions?.setTorchGrant?.(memberId, granted);
      await loadInto(setGrants, actions?.loadTorchGrants, (r) => r?.grants);
      setGrantedNotice(granted ? 'Chat access granted — the member chats with Torch.' : 'Chat access revoked — the member\'s attempts refuse.');
    } catch (cause) {
      setGrantedNotice(cause?.message || 'The hub refused that flip.');
    } finally {
      setGrantBusy(false);
    }
  }

  if (status?.refused) {
    return <Paper elevation={0} sx={{ p: 3, border: `1px solid ${cssVars.border}`, borderRadius: '14px' }}>
      <Typography variant="h6" gutterBottom>{ASSISTANT_NAME}</Typography>
      <Typography color="error">{status.refused}</Typography>
    </Paper>;
  }

  const hubUnwired = status !== null && !status?.entity;
  const assignmentState = assignments && typeof assignments === 'object' && ('state' in assignments) ? assignments : null;
  const conversationsProps = {
    conversations: conversations.rows,
    selectedId: activeConversation,
    // Panel mode: the list is the tab's home-base content; no drawer, no
    // floating icon. Torch's conversations carry no member-side mutation
    // seams — open reads history; nothing renames or deletes through this
    // surface (the hub carries no such route for one).
    onOpen: openConversation,
    panel: true,
  };

  return <Stack spacing={2}>
    <Box>
      <Typography variant="h6" gutterBottom data-testid="torch-console-title">{ASSISTANT_NAME}</Typography>
      <Typography variant="body2" color="text.secondary">
        The hub's admin agent. The standing chat, its own sessions, topics, projects, workspace, and jobs — and the rows that govern it. Only the owner and the delegates the owner grants reach this surface.
      </Typography>
    </Box>

    {hubUnwired && (
      <Alert severity="info" data-testid="torch-entity-absent">
        Torch is not set up on this hub yet — the entity of record appears once the assisted path or Setup &amp; Diagnostics brings it up.
      </Alert>
    )}

    <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ alignItems: 'stretch' }}>
      {/* The combined panel: the member-experience tab row and panels,
          reading Torch's own stores only. */}
      <Box data-testid="torch-panel" sx={{
        width: { xs: '100%', md: PANEL_WIDTH }, flexShrink: 0,
        border: `1px solid ${cssVars.border}`, borderRadius: '14px', bgcolor: 'background.paper', overflow: 'hidden',
      }}>
        <Stack data-testid="panel-tabs" direction="row" spacing={0.5} sx={{ p: 0.5, borderBottom: '1px solid', borderColor: 'divider', bgcolor: 'background.paper' }}>
          {PANEL_TABS.map(({ key, label, Icon }) => (
            <IconButton
              key={key} size="small" data-testid={`panel-tab-${key}`} aria-label={label}
              aria-pressed={panel === key}
              onClick={() => setPanel(key)}
              sx={{ color: panel === key ? 'primary.main' : 'text.secondary', bgcolor: panel === key ? 'action.selected' : 'transparent' }}
            >
              <Icon fontSize="small" />
            </IconButton>
          ))}
        </Stack>
        <Box sx={{ maxHeight: 480, overflow: 'auto' }}>
          {panel === 'projects' && (
            <ProjectsPanel
              projects={projects.rows}
              conversations={conversations.rows}
              loading={projects.rows.length === 0 && !projects.error}
              error={projects.error}
              onOpenConversation={(id) => { setPanel('conversations'); void openConversation(id); }}
            />
          )}
          {panel === 'workspace' && (
            <WorkspaceBrowser
              entries={workspace.entries}
              loading={workspace.entries === null && !workspace.error}
              error={workspace.error}
              onReload={() => { setPanel('workspace'); }}
              persistScope="torch"
            />
          )}
          {panel === 'jobs' && (
            <JobsPanel jobs={jobs.rows} loading={jobs.rows.length === 0 && !jobs.error} error={jobs.error} onReload={() => { setPanel('jobs'); }} />
          )}
          {(panel === 'conversations' || panel === undefined) && (
            <Stack>
              <ConversationSidebar {...conversationsProps} />
              {activeConversation && (
                <Box sx={{ p: 1.5, borderTop: '1px solid', borderColor: 'divider' }} data-testid="torch-conversation-entries">
                  <Typography variant="caption" color="text.secondary">History</Typography>
                  {entries.error && <Alert severity="error" sx={{ mt: 1 }}>{entries.error}</Alert>}
                  {entries.rows.map((entry) => (
                    <Typography key={entry.id ?? `${entry.at}`} variant="caption" sx={{ display: 'block', mt: 0.5, whiteSpace: 'pre-wrap' }}>
                      {entry.role === 'tool' ? phraseFor(entry.tool) : `${entry.role === 'user' ? 'You' : ASSISTANT_NAME}: ${entry.text}`}
                    </Typography>
                  ))}
                </Box>
              )}
            </Stack>
          )}
        </Box>
      </Box>

      {/* The standing chat: the SAME chat component the setup pane renders. */}
      <Box sx={{ flex: 1, minWidth: 0 }} data-testid="torch-standing-chat">
        <TorchChatPane url={origin} getAuth={getAuth} maxHeight={420} />
        {activeConversation && (
          <Typography variant="caption" color="text.secondary" sx={{ mt: 1, display: 'block' }}>
            Reading “{conversations.rows.find((row) => row.id === activeConversation)?.label ?? 'a conversation'}” — new turns continue the standing conversation.
          </Typography>
        )}
      </Box>
    </Stack>

    <Divider />

    {/* The governing admin rows. */}
    <Stack spacing={1.5} data-testid="torch-admin-rows">
      <Box>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
          <Typography variant="subtitle2">Entity state</Typography>
          <Chip size="small" sx={{ height: 20, fontSize: 10 }}
            label={status?.entity ? `${status.entity.name ?? ASSISTANT_NAME} — ${status.entity.authority ?? 'hub-admin'}` : 'not created yet'} />
          {status?.access?.role && <Typography variant="body2" color="text.secondary">Reading as {status.access.role}.</Typography>}
        </Stack>
      </Box>

      <Box>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap', mb: 0.5 }}>
          <Typography variant="subtitle2">Model profile assignment</Typography>
          {navigate && <Button size="small" onClick={() => navigate('/settings/ai/agents')}>Assign in Lux &amp; AI Settings</Button>}
        </Stack>
        {assignError && <Alert severity="error">{assignError}</Alert>}
        {assignmentState && <TypeAssignmentState typeState={assignmentState} error={assignError} />}
        {assignments === null && !assignError && (
          <Typography variant="body2" color="text.secondary">The assignment state of record opens from the agent surface's own read.</Typography>
        )}
      </Box>

      <Box>
        <Typography variant="subtitle2" sx={{ mb: 0.5 }} data-testid="torch-grant-list">Chat access (owner-managed)</Typography>
        {grantedNotice && <Alert severity="success" onClose={() => setGrantedNotice('')} sx={{ mb: 1 }}>{grantedNotice}</Alert>}
        {grants.error && <Alert severity="error">{grants.error}</Alert>}
        {!grants.error && grants.rows.length === 0 && (
          <Typography variant="body2" color="text.secondary">
            No delegate grant rows yet — grant chat access beside a member below, or ask {ASSISTANT_NAME} to propose the flip.
          </Typography>
        )}
        {grants.rows.map((row) => (
          <TorchGrantRow key={row.memberId} row={row} busy={grantBusy} onFlip={flipGrant} />
        ))}
      </Box>
    </Stack>
  </Stack>;
}
