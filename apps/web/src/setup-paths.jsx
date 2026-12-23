// PORCH-304: the two-path setup surfaces — the shared progress list, the
// path front doors, the optional connect-model and remote-access steps, and
// the assistant chat panel for the assisted path. Screens own every
// member-facing word; the pure model lives in setup-model.js.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, Chip, Divider, FormControlLabel,
  InputAdornment, MenuItem, Paper, Radio, RadioGroup, Stack, TextField, ToggleButton,
  ToggleButtonGroup, Typography,
} from '@mui/material';
import { cssVars } from './theme.js';
import {
  ACCESS_DECISIONS, SETUP_PATHS, checkerLabel, currentSetupStep, providerRefused,
  rowIsFailure, wantsAssistantPanel,
} from './setup-model.js';
import { openSetupStream } from './setup-stream.js';
import { openTorchStream } from './torch-stream.js';

const section = { mb: 3 };
const ASSISTANT_NAME = 'Torch';

/** The hub-assistant tool rows' family language — the pane's phrase bank of
 *  record for the hub tool families (the runtime contract bank never lists
 *  hub-side tools, so the pane carries the hub families verbatim). */
const ASSISTANT_TOOL_PHRASES = Object.freeze({
  hub_status: 'Checked the hub\'s services and boot state',
  setup_progress: 'Read the setup progress list',
  tunnel_status: 'Read the remote-access status',
  model_connections: 'Tested the connected model endpoints',
  propose_admin_action: 'Proposed a setup change for your approval',
  apply_admin_action: 'Applied the change you approved',
});

function phraseFor(name) {
  return ASSISTANT_TOOL_PHRASES[name] ?? `Used ${String(name ?? 'a tool')}`;
}

/** The live progress list: one row per tracked item, checker-attributed,
 *  earned states only. Failing rows render their plain reason beside the
 *  switch affordance the caller hangs under them. */
export function SetupProgressList({ view, dense = false }) {
  const rows = Array.isArray(view?.rows) ? view.rows : [];
  if (rows.length === 0) {
    return <Typography variant="body2" color="text.secondary">The progress list is not readable just now — it arrives live as each step reports.</Typography>;
  }
  return <Stack spacing={dense ? 0.5 : 1} aria-live="polite">
    {rows.map((row) => {
      const failed = rowIsFailure(row);
      return <Box key={row.key} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, py: dense ? 0.25 : 0.75 }}>
        <Box sx={{
          width: 10, height: 10, borderRadius: '50%', mt: 1, flexShrink: 0,
          bgcolor: failed ? 'error.main' : row.state === 'complete' || row.state === 'ready' || row.state === 'connected' ? 'primary.main' : cssVars.subtle,
        }} />
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
            <Typography variant="body2" fontWeight={600}>{row.label}</Typography>
            <Chip label={checkerLabel(row.checker, ASSISTANT_NAME)} size="small" sx={{ height: 20, fontSize: 10, color: 'text.secondary' }} />
            <Chip
              label={row.state}
              size="small"
              color={failed ? 'error' : 'default'}
              variant={failed ? 'outlined' : undefined}
              sx={{ height: 20, fontSize: 10 }}
            />
          </Stack>
          {row.detail && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', wordBreak: 'break-word' }}>{row.detail}</Typography>}
          {Array.isArray(row.substates) && row.substates.map((sub) => (
            <Typography key={sub.key} variant="caption" color="text.secondary" sx={{ display: 'block' }}>
              {sub.label}: {sub.state}
            </Typography>
          ))}
        </Box>
      </Box>;
    })}
  </Stack>;
}

/** The path front doors: two cards, one shared set of steps. Switching at
 *  any point resumes at the current step — never a re-run. */
export function SetupPathChooser({ path, onChoose }) {
  return <Box>
    <Typography variant="body2" color="text.secondary" gutterBottom>
      Two ways through the same steps — and you can switch at any point without losing progress.
    </Typography>
    <ToggleButtonGroup
      value={path}
      exclusive
      onChange={(_event, next) => { if (next) onChoose(next); }}
      fullWidth
      size="small"
      sx={{ mt: 1 }}
    >
      <ToggleButton value="wizard">Standard setup</ToggleButton>
      <ToggleButton value="assisted">Set up with {ASSISTANT_NAME}</ToggleButton>
    </ToggleButtonGroup>
    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
      {path === 'assisted'
        ? `${ASSISTANT_NAME} needs a working model first — connect and test one, then the assistant checks the hub, explains steps, and troubleshoots with you.`
        : 'The wizard and its built-in checks walk every step; connecting a model is optional.'}
    </Typography>
  </Box>;
}

/** The connect-model step (optional on the standard path, required-first on
 *  the assisted one). The provider record rides the LLM Settings store of
 *  record — this step never opens a parallel credential store; the hub's
 *  connect-and-test gate verifies a live endpoint before the step records. */
export function SetupModelStep({ path, actions, onRecorded, onContinueStandard, busy }) {
  const [error, setError] = useState('');
  const [providerClass, setProviderClass] = useState('local-server');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [models, setModels] = useState('');
  const [credential, setCredential] = useState('');
  const required = path === 'assisted';

  async function connect(event) {
    event?.preventDefault();
    setError('');
    if (providerClass !== 'native-mlx' && !String(address).trim()) {
      setError('A connected provider needs its address — the hub tests it live before recording the step.');
      return;
    }
    try {
      await actions.addEndpoint({
        providerClass, name, serviceAddress: address,
        models: models.split(',').map((model) => model.trim()).filter(Boolean),
        credential,
      });
    } catch (cause) {
      setError(cause.message || 'The hub could not save that provider.');
      return;
    }
    try {
      await actions.noteSetupModel(path === 'assisted' ? 'assisted' : 'wizard');
    } catch (cause) {
      setError(cause.message || 'The provider saved, but the live test has not passed yet.');
      return;
    }
    if (path === 'assisted') {
      // The assisted path also gives the assistant its model assignment —
      // the same Profiles/assignments seam LLM Settings owns, no parallel
      // path.
      try {
        const profiles = await actions.loadAdminProfiles();
        const existing = (profiles?.profiles ?? []).find((profile) => profile.providerClass === providerClass
          && (profile.modelId ? models.split(',').map((m) => m.trim()).includes(profile.modelId) : true));
        if (!existing) {
          const first = models.split(',').map((m) => m.trim()).filter(Boolean)[0];
          const defined = await actions.defineProfile({
            name: name || 'Hub assistant model', providerClass, modelId: first ?? '', endpointRef: '',
          });
          await actions.assignProfile({ agentType: 'hub-admin' }, defined?.profile?._id ?? defined?._id ?? undefined);
        } else {
          await actions.assignProfile({ agentType: 'hub-admin' }, existing._id);
        }
      } catch (cause) {
        setError(cause.message || 'The model is connected, but the assistant\'s profile assignment needs LLM Settings (Settings → AI → LLM Settings).');
        return;
      }
    }
    onRecorded();
  }

  return <Box sx={section}>
    <Typography variant="body1" gutterBottom>{required ? 'Connect a model for the assistant' : 'Connect a model (optional)'}</Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
      {required
        ? 'The assistant composes nothing until a tested model stands behind the hub — the provider record rides the LLM Settings store of record.'
        : 'The household runs fine with no model connected. Connect one now or later from Setup & Diagnostics.'}
    </Typography>
    <Box component="form" onSubmit={connect}><Stack spacing={2}>
      <TextField select label="Provider type" value={providerClass} onChange={(event) => setProviderClass(event.target.value)}>
        <MenuItem value="local-server">Local model server (Ollama and friends)</MenuItem>
        <MenuItem value="openai-spec">OpenAI-spec endpoint</MenuItem>
        <MenuItem value="native-mlx">This hub's own runtime</MenuItem>
      </TextField>
      <TextField label="Name" value={name} onChange={(event) => setName(event.target.value)} placeholder="My Ollama" />
      {providerClass !== 'native-mlx' && <TextField
        label="Address"
        value={address}
        onChange={(event) => setAddress(event.target.value)}
        placeholder="http://127.0.0.1:11434"
      />}
      <TextField label="Model ids (comma separated)" value={models} onChange={(event) => setModels(event.target.value)} placeholder="llama3.2, qwen2.5" />
      <TextField
        label="API key or credential (optional)"
        value={credential}
        onChange={(event) => setCredential(event.target.value)}
        type="secret"
        helperText="Stored as a secret reference in LLM Settings — the text never renders again anywhere."
      />
      {error && <Alert severity="error" sx={{ ...(required ? {} : {}) }}>{error}
        {providerRefused(error.code)}
      </Alert>}
      {required && (error || busy) && <Button variant="outlined" onClick={() => onContinueStandard?.()}>Continue with standard setup</Button>}
      <Stack direction="row" spacing={2}>
        <Button type="submit" variant="contained" disabled={busy}>Connect and test</Button>
        {!required && <Button variant="text" onClick={() => onContinueStandard?.()}>Continue without a model</Button>}
      </Stack>
    </Stack></Box>
  </Box>;
}

/** The remote-access decision step: three earned states, re-enterable any
 *  time from Setup & Diagnostics. The tunnel machinery runs by owner
 *  choice (the hub service fronts it); a declared alternative is
 *  owner-fronted and verified by the reachability machinery; not-configured
 *  is earned, never failure. */
export function SetupAccessStep({ onDecision, busy, path }) {
  const [choice, setChoice] = useState('');
  const [origin, setOrigin] = useState('');
  const [error, setError] = useState('');

  async function decide(event) {
    event.preventDefault();
    setError('');
    if (!choice) {
      setError('Pick one — you can change this any time later in Setup & Diagnostics.');
      return;
    }
    if (choice === 'alternative' && !String(origin).trim()) {
      setError('A declared alternative carries the address to verify (the hub checks its reachability; the address never renders on any surface).');
      return;
    }
    try {
      await onDecision({
        decision: choice,
        ...(choice === 'alternative' && String(origin).trim() ? { origin: String(origin).trim() } : {}),
        by: path === 'assisted' ? 'assisted' : 'wizard',
      });
    } catch (cause) {
      setError(cause.message || 'The hub could not record that decision.');
      return;
    }
    setChoice('');
    setOrigin('');
  }

  return <Box sx={section} component="form" onSubmit={decide}>
    <Typography variant="body1" gutterBottom>Remote access (optional)</Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
      How does the household reach the hub from away? A LAN-only household is a complete, valid setup.
    </Typography>
    <RadioGroup value={choice} onChange={(event) => setChoice(event.target.value)}>
      {ACCESS_DECISIONS.map((option) => (
        <FormControlLabel
          key={option.decision}
          value={option.decision}
          control={<Radio />}
          label={<Box>
            <Typography variant="body2">{option.label}</Typography>
            <Typography variant="caption" color="text.secondary">{option.detail}</Typography>
          </Box>}
        />
      ))}
    </RadioGroup>
    {choice === 'alternative' && (
      <TextField
        fullWidth margin="normal" size="small"
        label="The address to verify"
        value={origin}
        onChange={(event) => setOrigin(event.target.value)}
        placeholder="http://your-origin:port"
        helperText="Verified server-side through the reachability machinery of record; carried in the record, never rendered."
      />
    )}
    {choice === 'tunnel' && (
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        The tunnel connector runs from the hub service (`porchlight tunnel`) — the decision records here either way, and the row renders the tunnel's persistent re-bind state and public reachability once it is bound.
      </Typography>
    )}
    {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
    <Button type="submit" variant="contained" sx={{ mt: 2 }} disabled={busy}>Record the decision</Button>
  </Box>;
}

/** The assisted path's chat panel: a compact conversation over the same
 *  runtime the member chat rides, seeded from the setup context. No turn
 *  composes until the hub's connect-and-test gate passes — the refusal's
 *  named code hangs the Continue affordance beside it. */
export function AssistantSetupPanel({ url, getAuth, onEventAppend = null }) {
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
      setRefusal({ code: ack.code, message: ack.message ?? 'The assistant refused that turn.' });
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
      maxHeight: 320, overflow: 'auto', border: `1px solid ${cssVars.border}`,
      borderRadius: 12, p: 1.5, display: 'flex', flexDirection: 'column', gap: 1, bgcolor: 'background.paper',
    }} data-testid="assistant-entries">
      {entries.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          Ask {ASSISTANT_NAME} to check the hub, explain a step, or troubleshoot access — it proposes changes and applies them only with your approval.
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

/** Setup & Diagnostics (owner settings): the shared progress list, the
 *  remaining steps with a resume affordance, the model hand-off, the
 *  assistant reopen, and the access decision re-entry. Available any time
 *  after landing; carries no setup state of its own. */
export function SetupDiagnosticsScreen({ actions, navigate, busy }) {
  const [view, setView] = useState(null);
  const [path, setPath] = useState(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const getAuth = () => actions?.setupAuth?.() ?? null;

  const refresh = async () => {
    try {
      const next = await actions.loadSetupProgress();
      setView(next);
      setPath(next?.pathOfRecord ?? null);
    } catch {
      setView(null);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const origin = actions?.setupOrigin?.() ?? (typeof window !== 'undefined' ? window.location.origin : null);

  useEffect(() => {
    if (!origin) return undefined;
    const stream = openSetupStream({
      url: origin,
      getAuth,
      onEvent: (envelope) => { if (envelope?.type === 'setup.progress' && envelope.rows) setView(envelope); },
      onState: () => {},
    });
    return () => stream.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [origin]);

  const step = currentSetupStep(view);
  const remaining = step !== 'landed';

  async function decideAccess(input) {
    await actions.declareSetupAccess(input);
    await refresh();
    setNotice('The remote-access decision is recorded — re-enter it any time.');
  }

  return <Stack spacing={3}>
    <Box>
      <Typography variant="h6" gutterBottom>Setup & Diagnostics</Typography>
      <Typography variant="body2" color="text.secondary">
        Everything setup touches, live as it changes. Remaining steps resume where they paused — a completed step never re-runs.
      </Typography>
    </Box>
    <Paper elevation={0} sx={{ border: `1px solid ${cssVars.border}`, borderRadius: '14px', p: 2 }}>
      <SetupProgressList view={view} />
    </Paper>
    {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
    <Box>
      <Stack direction="row" spacing={2} alignItems="center" sx={{ flexWrap: 'wrap' }}>
        <Typography variant="subtitle2">{remaining ? `Remaining: ${stepLabel(step)}` : 'Setup is complete'}</Typography>
        <Button size="small" variant="outlined" onClick={() => navigate?.('/setup')}>{remaining ? 'Resume setup' : 'Review the wizard'}</Button>
      </Stack>
      {step === 'model' && (
        <Box sx={{ mt: 2, maxWidth: 560 }}>
          <SetupModelStep path={path ?? 'wizard'} actions={actions} busy={busy} onRecorded={refresh} onContinueStandard={refresh} />
        </Box>
      )}
      {step === 'remote-access' && (
        <Box sx={{ mt: 2, maxWidth: 560 }}>
          <SetupAccessStep busy={busy} path={path ?? 'wizard'} onDecision={decideAccess} />
        </Box>
      )}
    </Box>
    <Box sx={section}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1, flexWrap: 'wrap' }}>
        <Typography variant="subtitle2">{ASSISTANT_NAME} (hub assistant)</Typography>
        <ToggleButtonGroup
          exclusive size="small"
          value={assistantOpen ? 'open' : 'closed'}
          onChange={(_event, next) => { if (next) setAssistantOpen(next === 'open'); }}
        >
          <ToggleButton value="open">Reopen</ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Reconnecting a model or reopening the assistant here never touches any member's choice — each member enables their own agent.
      </Typography>
      {assistantOpen && (
        <AssistantSetupPanel url={origin ?? window.location.origin} getAuth={getAuth} />
      )}
    </Box>
    <Divider />
    <Box>
      <Typography variant="subtitle2" gutterBottom>Setup paths</Typography>
      <SetupPathChooser path={path ?? 'wizard'} onChoose={async (next) => {
        try {
          await actions.setSetupPath(next === 'assisted' ? 'assisted' : 'wizard');
          setPath(next);
        } catch { /* the path note is cosmetic pre-auth — the shared record still decides the step */ }
      }} />
    </Box>
  </Stack>;
}

function stepLabel(step) {
  if (step === 'model') return 'Connect a model (optional)';
  if (step === 'remote-access') return 'Remote access (optional)';
  return 'The setup wizard';
}
