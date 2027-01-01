// PORCH-304: the two-path setup surfaces — the shared progress list, the
// path front doors, the optional connect-model and remote-access steps, and
// the assistant chat panel for the assisted path. Screens own every
// member-facing word; the pure model lives in setup-model.js.
import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, Chip, Divider, FormControlLabel,
  InputAdornment, MenuItem, Paper, Radio, RadioGroup, Stack, TextField, ToggleButton,
  ToggleButtonGroup, Typography,
} from '@mui/material';
import { cssVars } from './theme.js';
// PORCH-323: the profile rows render their model/provider labels with the
// SAME pure label family every other assignment control reads.
import { providerClassLabel } from './agent-model.js';
import {
  ACCESS_DECISIONS, SETUP_PATHS, checkerLabel, currentSetupStep, providerRefused,
  rowIsFailure, rowMarkFamilyOf, rowTunnelHeld, wantsAssistantPanel,
} from './setup-model.js';
import { openSetupStream } from './setup-stream.js';
// PORCH-312: the torch chat pane is ONE surface at two lifecycle states —
// the setup pane and the owner-settings standing screen render the SAME
// component from the standing interface's module.
import { TorchChatPane } from './torch-console.jsx';
// PORCH-318: the model-assignment row renders the SAME shared assign
// control the standing interface's profile-assignment row renders — two
// renderings of one write (one profile store, one assignment family).
import { HubAdminAssignRow } from './agent.jsx';

// PORCH-322: the per-state mark map of record — the pure model resolves
// every row state to its own mark family (ROW_MARK_FAMILIES); this map is
// the family's readable mark. Each row carries a distinct mark: the
// done-class check renders ONLY on the "done" family, and every waiting,
// member-owned, and earned-neutral family renders its own glyph.
import CheckCircleRounded from "@mui/icons-material/CheckCircleRounded";
import RadioButtonCheckedRounded from "@mui/icons-material/RadioButtonCheckedRounded";
import LinkRounded from "@mui/icons-material/LinkRounded";
import CloudRounded from "@mui/icons-material/CloudRounded";
import GroupsRounded from "@mui/icons-material/GroupsRounded";
import LanRounded from "@mui/icons-material/LanRounded";
import AltRouteRounded from "@mui/icons-material/AltRouteRounded";
import RemoveRounded from "@mui/icons-material/RemoveRounded";
import MoreHorizRounded from "@mui/icons-material/MoreHorizRounded";
import ErrorRounded from "@mui/icons-material/ErrorRounded";
import HelpOutlineRounded from "@mui/icons-material/HelpOutlineRounded";

const ROW_MARKS = {
  "done": { icon: CheckCircleRounded, color: "success.main" },
  "ready": { icon: RadioButtonCheckedRounded, color: "info.main" },
  "connected": { icon: LinkRounded, color: "primary.main" },
  "tunnel": { icon: CloudRounded, color: "success.main" },
  "member-choice": { icon: GroupsRounded, color: "text.secondary" },
  "lan-serving": { icon: LanRounded, color: "primary.main" },
  "declared": { icon: AltRouteRounded, color: "primary.main" },
  "earned-neutral": { icon: RemoveRounded, color: "text.disabled" },
  "underway": { icon: MoreHorizRounded, color: "text.disabled" },
  "not-working": { icon: ErrorRounded, color: "error.main" },
  "unread": { icon: HelpOutlineRounded, color: "text.disabled" },
};

const section = { mb: 3 };
const ASSISTANT_NAME = 'Torch';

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
      const family = rowMarkFamilyOf(row);
      const mark = ROW_MARKS[family];
      const MarkIcon = mark.icon;
      // ac-4: the tunnel row's mark reflects its own state — the held
      // re-bind renders the held tone, never the done-class presentation.
      const tone = family === "tunnel" && rowTunnelHeld(row) ? "warning.main" : mark.color;
      return <Box key={row.key} data-setup-row={row.key} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, py: dense ? 0.25 : 0.75 }}>
        <MarkIcon
          data-setup-mark={`${family}:${tone}`}
          sx={{ fontSize: 18, mt: '2px', flexShrink: 0, color: tone }}
        />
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
 *  the assisted one). PORCH-323 (the profiles-first block, PRD 2 / TS 2):
 *  the owner's existing profiles of record render as the FIRST-CLASS
 *  options read from the one LLM Settings profile store
 *  (actions.loadAdminProfiles — the same read family every assignment
 *  control uses); selecting one fulfils the step with zero endpoint,
 *  credential, or OAuth re-entry and writes the owner-side hub-admin
 *  profile assignment row through the ONE assignment family (the shared
 *  write every agent's assignment rides, via actions.assignProfile) on
 *  both paths — one
 *  profile store, one assignment family, no parallel Torch path. The
 *  new-profile/new-connection form stays as the secondary affordance
 *  (first-class only for an owner arriving with none). The provider record
 *  rides the LLM Settings store of record — this step never opens a
 *  parallel credential store; the hub's connect-and-test gate verifies a
 *  live endpoint before the step records. */
export function SetupModelStep({ path, actions, onRecorded, onContinueStandard, busy, seeds = null }) {
  const [error, setError] = useState('');
  const [providerClass, setProviderClass] = useState('local-server');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [models, setModels] = useState('');
  const [credential, setCredential] = useState('');
  // PORCH-323: the stored profiles (null = still reading) and the
  // new-connection branch's collapsed state (null = resolve from the
  // store: open when no profile exists, collapsed when they do).
  const [profiles, setProfiles] = useState(seeds?.profiles ?? null);
  const [readError, setReadError] = useState('');
  const [showNewConnection, setShowNewConnection] = useState(null);
  const required = path === 'assisted';

  useEffect(() => {
    if (profiles !== null) return undefined;
    let stale = false;
    void (async () => {
      try {
        const next = await actions?.loadAdminProfiles?.();
        if (!stale) setProfiles(next?.profiles ?? []);
      } catch (cause) {
        if (!stale) {
          setProfiles([]);
          setReadError(cause?.message || 'The hub refused the profile store read.');
        }
      }
    })();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles === null]);

  const stored = Array.isArray(profiles) ? profiles : [];
  const openNewConnection = profiles === null ? true : stored.length === 0 || showNewConnection === true;

  /** The existing-profile selection path of record (PORCH-323 ac-3): the
   *  hub's connect-and-test gate records the step first, then the
   *  assignment lands through the ONE profile-assignments vertical — the
   *  same write every member agent's assignment rides (replace
   *  semantics hub-side; no endpoint, credential, or OAuth re-entry). */
  async function connectExistingProfile(profile) {
    setError('');
    try {
      await actions.noteSetupModel(path === 'assisted' ? 'assisted' : 'wizard');
    } catch (cause) {
      setError(cause.message || 'The stored profile is not verified yet — the hub tests it live before recording the step.');
      return;
    }
    try {
      await actions.assignProfile({ agentType: 'hub-admin' }, profile._id);
    } catch (cause) {
      setError(cause.message || 'The model is connected, but the profile assignment needs LLM Settings (Settings → AI → LLM Settings).');
      return;
    }
    onRecorded();
  }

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
    {profiles === null && !readError && (
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Reading the hub's stored model profiles…</Typography>
    )}
    {readError && <Alert severity="error" sx={{ mb: 2 }}>{readError}</Alert>}
    {stored.length > 0 && (
      <Box data-testid="setup-existing-profiles" sx={{ mb: 3 }}>
        <Typography variant="subtitle2" gutterBottom data-testid="setup-existing-profiles-heading">
          A model profile you already have
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
          Picking one records the step and assigns it — no addresses, keys, or sign-ins to retype.
        </Typography>
        <Stack>
          {stored.map((profile) => (
            <Stack
              key={profile._id}
              direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 1.5 }}
              sx={{ py: 0.75, borderBottom: '1px solid', borderColor: 'var(--porch-border)' }}
              alignItems={{ sm: 'center' }}
              data-testid={`setup-model-option-${profile._id}`}
            >
              <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 160 } }}>{profile.name}</Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary', flex: 1 }}>
                {profile.modelId} · {providerClassLabel(profile.providerClass)}
                {!profile.memberSelectable ? ' (withheld from members)' : ''}
              </Typography>
              <Button size="small" variant="outlined" disabled={busy}
                data-testid={`setup-model-select-${profile._id}`}
                onClick={() => void connectExistingProfile(profile)}>
                Use this profile
              </Button>
            </Stack>
          ))}
        </Stack>
      </Box>
    )}
    {stored.length > 0 && !openNewConnection && (
      <Button variant="text" data-testid="setup-new-connection-toggle" onClick={() => setShowNewConnection(true)}>
        Use a new connection instead
      </Button>
    )}
    {openNewConnection && (
      <>
        {stored.length > 0 && (
          <Typography variant="subtitle2" gutterBottom sx={{ mt: 2 }} data-testid="setup-new-connection-heading">
            Connect a new profile or connection
          </Typography>
        )}
        <Box component="form" onSubmit={connect} data-testid="setup-new-connection-form"><Stack spacing={2}>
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
      <Button type="submit" variant="contained" disabled={busy}>Connect and test</Button>
    </Stack></Box>
      </>
    )}
    {error && <Alert severity="error" sx={{ mt: 2 }}>{error}
      {providerRefused(error.code)}
    </Alert>}
    {required && (error || busy) && <Button variant="outlined" onClick={() => onContinueStandard?.()}>Continue with standard setup</Button>}
    {!required && <Box sx={{ mt: 2 }}><Button variant="text" data-testid="setup-skip-model" onClick={() => onContinueStandard?.()}>Continue without a model</Button></Box>}
  </Box>;
}

/** The remote-access decision step: three earned states, re-enterable any
 *  time from Setup & Diagnostics. The mechanics of record (PORCH-324):
 *  the record button writes the declared choice to the shared setup
 *  progress record and NOTHING else — the tunnel machinery never runs
 *  from this step (it runs by owner choice from the hub machine's CLI),
 *  the reachability machinery verifies on later reads, and the step
 *  renders the already-recorded decision on re-entry (`recorded`) so the
 *  re-record path is visibly a re-choose. */
export function SetupAccessStep({ onDecision, busy, path, recorded = null }) {
  const recordedDecision = ACCESS_DECISIONS.some((option) => option.decision === recorded?.decision)
    ? recorded.decision
    : null;
  const [choice, setChoice] = useState(recordedDecision ?? '');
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

  const recordedLabel = recordedDecision
    ? ACCESS_DECISIONS.find((option) => option.decision === recordedDecision)?.label ?? recordedDecision
    : null;

  return <Box sx={section} component="form" onSubmit={decide}>
    <Typography variant="body1" gutterBottom>Remote access (optional)</Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
      How does the household reach the hub from away? A LAN-only household is a complete, valid setup.
    </Typography>
    {recordedDecision && (
      <Box data-testid="setup-access-recorded" sx={{ mb: 1 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          Recorded: {recordedLabel}
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          Recorded here means the choice itself is stored on the hub's setup progress record — changed below and recorded again whenever you like. Nothing runs from this step either way.
        </Typography>
      </Box>
    )}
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
        What recording does: stores this choice on the shared setup progress record and starts nothing — the tunnel machinery does not run from this step, and nothing here probes reachability. The tunnel runs by your choice, from the hub machine's own terminal: sign in once with cloudflared tunnel login, then bind a persistent address with porchlight tunnel mint --hostname {'<your-host>'} — the hub service re-binds that identity on every boot. Until then the Remote access row reads awaiting-tunnel; once bound, the progress list renders the tunnel's persistent re-bind state and public reachability.
      </Typography>
    )}
    {choice === 'alternative' && (
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        What recording does: stores this choice (and the address, carried in the record and never rendered in the list) and starts nothing — the hub runs no machinery for your tool; you front it yourself. The reachability machinery verifies the address on later reads and the row renders the declared state with its verdict.
      </Typography>
    )}
    {choice === 'not-configured' && (
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        What recording does: stores this choice as the earned not-configured state — a valid, completed setup. No machinery runs and nothing re-runs when you record it.
      </Typography>
    )}
    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
      Recording writes your declared choice to the hub's setup progress record — the same list rendered below and in Setup &amp; Diagnostics, attributed to the path you work from — and executes nothing else. The row renders the recorded state, and you can record again to change it.
    </Typography>
    {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
    <Button type="submit" variant="contained" sx={{ mt: 2 }} disabled={busy}>Record the decision</Button>
  </Box>;
}

/** The assisted path's chat panel: the SAME torch chat components the
 *  owner-settings standing interface renders (PORCH-319 — the member chat
 *  column over the ONE torch wiring hook and transport; the setup-mode chat
 *  and the standing chat are one surface at two lifecycle states, never a
 *  second chat). No turn composes until the hub's connect-and-test gate
 *  passes — the refusal's named code classes the alert severity beside the
 *  Continue affordance the connect step hangs. */
export function AssistantSetupPanel({ url, getAuth, approvalActions = null, onEventAppend = null, onExit = null }) {
  return <TorchChatPane url={url} getAuth={getAuth} approvalActions={approvalActions} onEventAppend={onEventAppend} onExit={onExit} />;
}

/** Setup & Diagnostics (owner settings): the shared progress list, the
 *  remaining steps with a resume affordance, the model hand-off, the
 *  assistant reopen, and the access decision re-entry. Available any time
 *  after landing; carries no setup state of its own. */
export function SetupDiagnosticsScreen({ actions, navigate, busy, seeds = null }) {
  const [view, setView] = useState(null);
  const [path, setPath] = useState(null);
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
          <SetupModelStep path={path ?? 'wizard'} actions={actions} seeds={seeds} busy={busy} onRecorded={refresh} onContinueStandard={refresh} />
        </Box>
      )}
      {/* PORCH-324: the access decision re-entry renders ANY time (the
          screen's own contract: available any time after landing) — the
          step renders the recorded decision from the same progress read
          that renders the rows, and a re-record replaces the row of
          record. The pre-fix dead `currentSetupStep(view)` gate never
          rendered this box: the rows-shaped progress view carries no
          `steps` map, so the step derivation never resolved here. */}
      <Box sx={{ mt: 2, maxWidth: 560 }}>
        <SetupAccessStep busy={busy} path={path ?? 'wizard'} recorded={view?.access ?? null} onDecision={decideAccess} />
      </Box>
    </Box>
    <Box sx={section}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1, flexWrap: 'wrap' }}>
        <Typography variant="subtitle2">{ASSISTANT_NAME} (hub assistant)</Typography>
        {/* PORCH-312: the reopen affordance of record lands on the standing
            interface home (the owner-settings Torch item) — the standing
            chat and the setup chat are one surface at two lifecycle states,
            and the settings item is that surface's ruled home. */}
        <Button size="small" variant="outlined" data-testid="torch-reopen"
          onClick={() => navigate?.('/settings/ai/torch')}>Reopen</Button>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Reconnecting a model or reopening the assistant here never touches any member's choice — each member enables their own agent.
      </Typography>
      {/* PORCH-318: the model-assignment row — the SAME shared control the
          standing interface's profile-assignment row renders (one profile
          store, one assignment write; the existing profiles are the
          first-class options; the explicit unassigned copy renders verbatim
          and the hub's named degraded state renders when it exists). */}
      <Box sx={{ mt: 1, maxWidth: 560 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }} data-testid="setup-assignment-heading">
          {ASSISTANT_NAME}'s model profile assignment
        </Typography>
        <HubAdminAssignRow actions={actions} testId="setup-assignment-row" seeds={seeds} />
      </Box>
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
