import React, { useEffect, useRef, useState } from 'react';
import {
  Alert, Avatar, Box, Button, Card, CardContent, Collapse, Dialog, DialogActions,
  DialogContent, DialogTitle, Divider, IconButton, Link, List, ListItem, ListItemAvatar, ListItemIcon,
  ListItemText, Menu, MenuItem, Paper, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography,
} from '@mui/material';
// PORCH-118: the webp loader family — the boot surface doubles as the
// loading state for full-screen flows, LanternLoader serves the small
// blocked-surface marks (Brian's animated webp of record). No spinner
// anywhere on these surfaces.
import { LanternBoot, LanternLoader } from './lantern.jsx';
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import LogoutOutlined from '@mui/icons-material/LogoutOutlined';
import { hubOrigin, joinLinkMismatch, parseDeviceGrant, parseJoinCode, readJoinQuery, splitJoinLink, verifyFailure } from './frontdoor.js';
import { selfGrantArrival } from './front-state.js';
import { addressPanelModel, draftHost, addressConsequences, addressIntro, addressRerunNote, redirectTarget, arrivalBeatCopy, transferPartialLine } from './address-panel.js';
import { joinNameErrors, resumedDetail } from './setup-state.js';
import { currentSetupStep, assistantUnlocked, wantsAssistantPanel } from './setup-model.js';
import { SetupAccessStep, SetupModelStep, SetupPathChooser, SetupProgressList, AssistantSetupPanel } from './setup-paths.jsx';
import { copyLink, viewerRole, roleLabel } from './member-directory.js';
import { updateCardModel } from './update.js';
// PORCH-111: the release notes render formatted — the notes' raw markdown
// (the verbatim payload field, ac-4) parses through the shared constrained
// markdown parser into blocks and runs of pure text data, mapped to MUI
// components below. The parser never emits markup, so any HTML carried
// inside note content stays literal escaped text (ac-2): no raw-node
// rendering, no inner-HTML writes, anywhere on this surface.
import { parseMarkdownBlocks } from '@porchlight/shared/markdown';
// PORCH-159: the standard add-user picker — the one shared identity-picker
// component; the device-link entry (a member choice) rides it here.
import { AddUserPicker } from './picker.jsx';
import { formatStorage, formatStorageMb, ceilingMbToGb, ceilingGbToMb } from './storage-format.js';
import { Lockup, LampMark } from './brand.jsx';
import { cssVars } from './theme.js';
import { NotificationSettings } from './notifications.jsx';
// PORCH-070: the member's photo — every face on every surface renders
// through the one avatar-face code path (authorized fetch + the identity-
// keyed blob cache; the metas-less fallback stays initials).
import { AvatarFace, ownFaceSources, rungOf } from './avatar-face.js';

// Release notes on the Updates card (PORCH-111): the constrained markdown
// blocks map to structured text — headings to Typography subtitles, bullets
// to lists, bold/italic/code/link runs to inline elements. Runs carry text
// data only (the parser never emits markup), so React escapes any raw HTML
// the content carries; nothing here renders nodes.
function ReleaseRuns({ runs }) {
  return runs.map((run, index) =>
    run.code ? <code key={index}>{run.text}</code>
      // Links open away from the console without referrer leakage; the
      // parser guarantees run.text is the literal link label, not markup.
      : run.href ? <Link key={index} href={run.href} target="_blank" rel="noreferrer">{run.text}</Link>
        : run.bold ? <b key={index}>{run.text}</b>
          : run.italic ? <i key={index}>{run.text}</i>
            : <React.Fragment key={index}>{run.text}</React.Fragment>);
}

function ReleaseNotesList({ list, nested = false }) {
  const sx = {
    display: 'block', my: 0, pl: nested ? 2 : 3,
    listStyleType: list.ordered ? 'decimal' : 'disc', listStylePosition: 'outside',
  };
  return (
    <Box component={list.ordered ? 'ol' : 'ul'} start={list.start} sx={sx}>
      {list.items.map((item, index) => (
        <Box component="li" key={index} sx={{ '& + &': { mt: 0.5 } }}>
          <Typography variant="body2" component="span" sx={{ wordBreak: 'break-word' }}>{<ReleaseRuns runs={item.runs} />}</Typography>
          {item.items.length > 0 && <ReleaseNotesList list={{ ...list, items: item.items }} nested />}
        </Box>
      ))}
    </Box>
  );
}

function ReleaseNotesBlocks({ text }) {
  return parseMarkdownBlocks(text).map((block, index) => {
    if (block.kind === 'heading') return <Typography key={index} variant="subtitle2" component="div" sx={{ mt: 1 }}>{<ReleaseRuns runs={block.runs} />}</Typography>;
    if (block.kind === 'rule') return <Divider key={index} sx={{ my: 1 }} />;
    if (block.kind === 'pre') return <Box key={index} component="pre" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', m: 0, fontSize: '0.85em' }}>{block.text}</Box>;
    if (block.kind === 'list') return <ReleaseNotesList key={index} list={block} />;
    return <Typography key={index} variant="body2" component="div" sx={{ wordBreak: 'break-word' }}>{<ReleaseRuns runs={block.runs} />}</Typography>;
  });
}

/** Removal capability on the ladder (PORCH-053): the owner removes anyone
 * (the final-owner invariant guards the last one); a delegate removes
 * plain members — removing an owner is an owner action. */
function canRemoveMember(viewer, target) {
  if (viewer === 'owner') return true;
  if (viewer === 'delegate') return target !== 'owner';
  return false;
}

const section = { mb: 3 };
const rows = { display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' };
// Front-door panels (design tokens): surface on the warm page, warm border,
// 14px radius, sparse card shadow — the approved join/setup look, both modes.
const frontPanel = { // sx object
  border: `1px solid ${cssVars.border}`,
  borderRadius: '14px',
  boxShadow: cssVars.shadowCard,
  p: { xs: 2, sm: 3 },
};
const pinPrefix = 'porchlight:local-pin:';

// Error codes, not server wording, determine member-facing copy.
function memberError(cause) {
  if (cause instanceof TypeError) return 'The family server could not be reached. Check its address and try again.';
  if (cause?.code === 'E_INVITE_NOT_FOUND') return 'That invitation code was not found. Check it and try again.';
  if (cause?.code === 'E_INVITE_REVOKED') return 'That invitation was withdrawn. Ask your family owner for a new link.';
  if (cause?.code === 'E_INVITE_EXHAUSTED') return 'That invitation was already used. Ask your family owner for another.';
  if (cause?.code === 'E_ADMISSION_UNAVAILABLE') return 'The invitation is valid, but this hub cannot connect a new member yet. Ask your family owner for help.';
  if (cause?.code === 'E_PAIRING_CODE_CONSUMED' || cause?.code === 'E_DEVICE_LINK_CONSUMED') return 'This code or link was already used. Ask for a new one.';
  if (cause?.code === 'E_PAIRING_CODE_EXPIRED' || cause?.code === 'E_DEVICE_LINK_EXPIRED') return 'This code or link has expired. Ask for a new one.';
  if (cause?.code === 'E_PAIRING_CODE_UNKNOWN' || cause?.code === 'E_DEVICE_LINK_UNKNOWN') return 'This code or link was not found. Check it and try again.';
  if (cause?.code === 'E_DEVICE_LINK_REVOKED') return 'This link was withdrawn. Ask your family owner for a new one.';
  if (cause?.code === 'E_SESSION_REQUIRED' || cause?.code === 'E_NO_REGISTRATION') return 'Open this identity on a connected device before continuing.';
  // PORCH-053: the server's admin refusals already speak family language —
  // the final-owner refusal and the typed-name confirmation must render the
  // server's own reason, never a generic stand-in.
  if (cause?.code === 'E_LAST_OWNER' || cause?.code === 'E_CONFIRM_NAME') return cause?.message || 'The hub could not complete this action.';
  if (cause?.code === 'E_FORBIDDEN' && cause?.status === 403 && typeof cause?.message === 'string' && cause.message.length > 0) return cause.message;
  return 'The hub could not complete this action. Check with your family owner if it continues.';
}

function useOperation(actions) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function run(action, args = [], success) {
    setError('');
    setNotice('');
    if (typeof actions?.[action] !== 'function') {
      setError('This action is not available from this hub. No change was made.');
      return false;
    }
    setBusy(true);
    try {
      const result = await actions[action](...args);
      if (result === false) throw new Error('The hub could not complete this action.');
      if (success) setNotice(success);
      return result ?? true;
    } catch (cause) {
      setError(memberError(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, notice, run, setError, setNotice };
}

function Feedback({ operation }) {
  return <Stack spacing={1} sx={{ my: 2 }} aria-live="polite">
    {operation.error && <Alert severity="error">{operation.error}</Alert>}
    {operation.notice && <Alert severity="success">{operation.notice}</Alert>}
  </Stack>;
}

function Heading({ title, subtitle }) {
  return <Box sx={section}>
    <Typography variant="h1" component="h1" gutterBottom>{title}</Typography>
    {subtitle && <Typography variant="body1" color="text.secondary">{subtitle}</Typography>}
  </Box>;
}

function named(item) { return item?.name || item?.label || item?.displayName || 'Member'; }
function idOf(item) { return item?._id || item?.id || ''; }
function displayDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}
function available(data, field) { return data?.availability?.[field] !== false; }
function networkName(data) {
  return data?.settings?.network?.name || data?.connections?.find(item => item.identity?.id === data?.identity?.id)?.name || data?.network?.name || 'this network';
}

// Each browser registration has its own identity and device ID. A PIN is only a
// local screen barrier; it never leaves this browser or substitutes for hub access.
function localRegistration(data, identity) {
  return identity?.id && (data?.connections || []).find(connection => connection?.identity?.id === identity.id && connection.deviceId);
}
function pinStorageId(connection) {
  return `${pinPrefix}${new URL(connection.url).origin}:${connection.identity.id}:${connection.deviceId}`;
}
function storedPin(connection) {
  if (!connection) return null;
  try { return JSON.parse(localStorage.getItem(pinStorageId(connection)) || 'null'); }
  catch { return null; }
}
export function hasLocalPin(connection) { return Boolean(storedPin(connection)); }
async function pinDigest(pin, salt) {
  const bytes = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', bytes.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const digest = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: Uint8Array.from(salt), iterations: 120000, hash: 'SHA-256' }, material, 256);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
function PinField({ label, value, onChange }) {
  return <TextField label={label} value={value} onChange={event => onChange(event.target.value.replace(/\D/g, '').slice(0, 6))}
    required type="text" inputProps={{ inputMode: 'numeric', minLength: 4, maxLength: 6 }} autoComplete="off" />;
}

// Front-door failure copy: the state name maps to a plain-language line the
// member can act on. Server-provided messages win when the hub sent one.
function verifyCopy(state, cause, hub) {
  if (cause?.body?.message && state === 'invalid') return cause.body.message;
  const lines = {
    invalid: 'That invitation code was not found. Check the hub address and the code, then try again.',
    revoked: 'That invitation was withdrawn. Ask your family owner for a new link.',
    used: 'That invitation was already used. Ask your family owner for a new one.',
    unreachable: `We couldn't reach ${hub || 'the family hub'}. Check the server URL, or try again once it is up.`,
    wrongUrl: 'That address is not a Porchlight hub. Check the server URL your family sent you.',
  };
  return lines[state] ?? 'Connect ran into trouble. Check the hub address and code, then try again.';
}

// The member's front door: exactly two fields, one connect action, then the
// visible verification steps. The hub checks in plain sight: invitation,
// device, membership. No signup form, no vendor surface anywhere.
// URL-implied network (Brian, Oct 14, 2026): the hub being joined is the hub
// serving this page. When the invite rides the URL (path or query string),
// entry is skipped entirely — the code is verified automatically against the
// serving hub. Only a mismatch between the visited address and the hub the
// invite names falls back to explicit entry (the mismatch state).
export function Join({ data, actions, navigate }) {
  const visited = window.location.origin;
  const [url, setUrl] = useState(visited);
  const [code, setCode] = useState(() => parseJoinCode(window.location.pathname) || readJoinQuery(window.location.search));
  const [stage, setStage] = useState('fields'); // fields | confirm | naming | busy | done | mismatch
  const [network, setNetwork] = useState(null);
  // Required names (PORCH-024): the join screen captures first and last;
  // each empty field shows its own error at submit.
  const [names, setNames] = useState({ first: '', last: '' });
  const [nameErrors, setNameErrors] = useState({ first: '', last: '' });
  const [chosen, setChosen] = useState(null);
  const [mismatch, setMismatch] = useState(null);
  const operation = useOperation(actions);
  const arrived = useRef(false);

  const localAt = (originValue) => (data?.connections || []).filter((item) => {
    try { return new URL(item.url).origin === originValue && item.deviceId; }
    catch { return false; }
  });
  const local = localAt((() => { try { return hubOrigin(url); } catch { return ''; } })());
  const target = (() => {
    try { return hubOrigin(url); } catch { return ''; }
  })();
  const failure = (state, cause) => {
    setStage('fields');
    operation.setError(verifyCopy(state, cause, target));
  };
  /** Verify the invite against one hub; returns true only when safe to proceed. */
  async function verify(originValue, codeValue) {
    setStage('busy');
    operation.setError(''); operation.setNotice('');
    try {
      const result = await actions.verifyJoin({ url: originValue, code: codeValue.trim() });
      const found = joinLinkMismatch(result.joinUrl, originValue);
      setNetwork(result.network || null);
      if (found) { setMismatch(found); setStage('mismatch'); return false; }
      return true;
    } catch (cause) {
      failure(verifyFailure(cause), cause);
      return false;
    }
  }
  const proceedStage = () => setStage(localAt(visited).length ? 'confirm' : 'naming');
  useEffect(() => {
    // Landing with the invite embedded (path /join/<code> or ?invite=/<code>):
    // skip the entry step and verify against the hub serving the page — no
    // prompt for network URL or invite code (PORCH-023 ac-1).
    if (arrived.current) return;
    arrived.current = true;
    if (!code.trim()) return;
    void (async () => {
      if (await verify(visited, code)) proceedStage();
    })();
    // Landing-only: manual entry resumes through connect(), never re-runs here.
  }, []);
  async function connect(event) {
    event.preventDefault();
    operation.setError(''); operation.setNotice('');
    if (!code.trim()) {
      // A full join link pasted into the URL field fills both fields.
      const split = splitJoinLink(url);
      if (split) { setUrl(split.url); setCode(split.code); }
    }
    let origin;
    try { origin = hubOrigin(url); }
    catch { failure('wrongUrl', null); return; }
    if (await verify(origin, code)) proceedStage();
  }
  async function proceed(existing) {
    const origin = target;
    const codeValue = code.trim();
    setStage('busy');
    operation.setError(''); operation.setNotice('');
    try {
      if (existing) {
        await actions.joinDevice({ url: origin, code: codeValue, did: existing.identity.id, deviceId: existing.deviceId, label: existing.name });
      } else {
        const first = names.first.trim();
        const last = names.last.trim();
        const errors = joinNameErrors(first, last);
        if (errors.first || errors.last) {
          setStage('naming');
          setNameErrors(errors);
          return;
        }
        await actions.joinNew({ url: origin, code: codeValue, firstName: first, lastName: last });
      }
      setStage('done');
    } catch (cause) {
      failure(verifyFailure(cause), cause);
    }
  }
  return <Box sx={{ maxWidth: 540, mx: 'auto' }}>
    <Box component="header" sx={{ mb: 3, textAlign: 'center' }}>
      <Lockup size={32} />
    </Box>
    <Heading title={stage === 'done' ? "You're home." : 'Join your family'}
      subtitle={stage === 'done' ? `Your place on ${network?.name || 'your family network'} is ready.`
        : stage === 'fields' || stage === 'mismatch' ? 'The network URL is the hub you are joining; the invite code is your proof of invitation.'
        : stage === 'busy' ? 'Checking the invitation with the hub…'
        : 'Connect once and this device stays yours.'} />
    {stage === 'done' ? <Paper elevation={0} sx={frontPanel}><Stack spacing={2}>
      <Typography>Your family can see you now. Nothing to import, nothing to set up twice.</Typography>
      {/* PORCH-055: joining from the front state returns to the chooser with
          the new face present; a device with an open turn lands on the
          timeline. */}
      <Button variant="contained" sx={{ height: 48 }} onClick={() => navigate?.(data?.frontState ? '/who-is-here' : '/timeline')}>
        {data?.frontState ? "Back to Who's using Porchlight?" : 'Open Timeline'}
      </Button>
    </Stack></Paper>
    : stage === 'mismatch' ? <Paper elevation={0} sx={frontPanel}><Stack spacing={2}>
      <Alert severity="warning" icon={false}>
        This invitation was made for {mismatch.named}, but you are visiting {mismatch.visited}.
      </Alert>
      <Typography>One join link belongs to one address. Open the invitation's own address to continue, or enter the two details yourself.</Typography>
      <Button component="a" href={mismatch.joinUrl} variant="contained" sx={{ height: 48 }}>Open the invite's own address</Button>
      <Button variant="outlined" sx={{ height: 48 }} onClick={() => setStage('fields')}>Enter the two details yourself</Button>
    </Stack></Paper>
      : stage === 'confirm' || stage === 'naming' || stage === 'busy' ? <Paper elevation={0} sx={frontPanel}><Stack spacing={2}>
        <Alert severity="success" icon={false}>
          {stage === 'busy' ? 'Checking this hub…' : `You're joining ${network?.name || 'your family'}. Connect once and this device stays yours.`}
        </Alert>
        {stage === 'naming' && <>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField label="First name" value={names.first} onChange={(event) => {
              setNames((current) => ({ ...current, first: event.target.value }));
              setNameErrors((current) => ({ ...current, first: '' }));
            }} required autoFocus fullWidth autoComplete="given-name" error={Boolean(nameErrors.first)} helperText={nameErrors.first} />
            <TextField label="Last name" value={names.last} onChange={(event) => {
              setNames((current) => ({ ...current, last: event.target.value }));
              setNameErrors((current) => ({ ...current, last: '' }));
            }} required fullWidth autoComplete="family-name" error={Boolean(nameErrors.last)} helperText={nameErrors.last} />
          </Stack>
          <Button variant="contained" fullWidth sx={{ height: 48 }} disabled={operation.busy} onClick={() => proceed(null)}>Join Porchlight</Button>
          {local.length > 0 && <Typography variant="body2" color="text.secondary">Someone is already connected on this device — pick them instead:</Typography>}
        </>}
        {stage !== 'naming' && local.map((item) => (
          <Button key={`${item.url}:${item.identity?.id}`} variant={chosen?.identity?.id === item.identity?.id ? 'contained' : 'outlined'}
            disabled={operation.busy} onClick={() => setChosen(item)}>
            Continue as {item.identity?.name || 'a family member'}
          </Button>
        ))}
        {stage === 'confirm' && <Button variant="contained" fullWidth sx={{ height: 48 }} disabled={operation.busy} onClick={() => proceed(chosen || local[0])}>
          {local.length ? 'Connect' : 'Next'}
        </Button>}
        <Feedback operation={operation} />
      </Stack></Paper>
        : <Paper elevation={0} sx={frontPanel}><form onSubmit={connect}><Stack spacing={2}>
          <TextField label="Network URL" type="url" value={url} onChange={(event) => setUrl(event.target.value)} required fullWidth
            helperText="The hub you are joining — your family's Porchlight lives at this address." autoComplete="url" />
          <TextField label="Invite code" value={code} onChange={(event) => setCode(event.target.value)} required fullWidth
            helperText="Proof of invitation: the code from the join link your family's owner sent." autoComplete="off" />
          <Feedback operation={operation} />
          <Button type="submit" variant="contained" fullWidth sx={{ height: 48 }} disabled={operation.busy}>Connect</Button>
        </Stack></form></Paper>}
    {stage !== 'done' && <Stack direction="row" spacing={1} sx={{ mt: 2, flexWrap: 'wrap' }}>
      <Button onClick={() => navigate?.('/pair')}>Connect with a code from another device</Button>
      <Button onClick={() => navigate?.('/device-link')}>Use a device link</Button>
    </Stack>}
  </Box>;
}

const setupSteps = ["network", "account"]; // exactly two prompts (PORCH-020)

function StepCircle({ number, state }) {
  const sx = state === 'complete'
    ? { bgcolor: "primary.main", color: cssVars.textInverse }
    : state === 'current' ? { bgcolor: "secondary.main", color: cssVars.amberInk } : { bgcolor: cssVars.subtle, color: "text.secondary" };
  return <Box sx={{ width: 24, height: 24, borderRadius: "50%", display: "grid", placeItems: "center", fontSize: 13, flexShrink: 0, ...sx }}>
    {state === 'complete' ? "✓" : number}
  </Box>;
}

/** Human progress only (PORCH-020): two named steps, never a state dump. */
function SetupProgress({ stageIndex }) {
  return <Box sx={{ display: "flex", gap: 2, mb: 3, flexWrap: "wrap" }}>
    {setupSteps.map((step, index) => {
      const state = index < stageIndex ? 'complete' : index === stageIndex ? 'current' : 'future';
      return <Box key={step} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <StepCircle number={index + 1} state={state} />
        <Typography variant="body2">{step === "network" ? "Name the network" : "Who you are"}</Typography>
      </Box>;
    })}
  </Box>;
}

function SetupShell({ children }) {
  // Owner bootstrap panel (tokens): centered 960px white panel, 18px radius,
  // warm border, sparse shadow; the optional photo slot rides the warm
  // gradient side panel (no external asset — the porch-lamp glow is CSS).
  return <Box sx={{ maxWidth: 960, mx: "auto" }}>
    <Paper elevation={0} sx={{ borderRadius: "18px", border: `1px solid ${cssVars.border}`, boxShadow: cssVars.shadowCard, overflow: "hidden" }}>
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "58% 42%" } }}>
        <Box sx={{ p: { xs: 2.5, sm: 4, md: 5 } }}>
          <Heading title="Set up your porch" subtitle="Two quick questions and you are home: the network's name, and who you are. Everything else waits until you are inside." />
          {children}
        </Box>
        {/* Brand surface (PORCH-032): the lamp mark glows over the porch-side gradient. */}
        <Box aria-hidden="true" sx={{ display: { xs: "none", md: "flex" }, alignItems: "flex-end", justifyContent: "center", minHeight: 480, background: `radial-gradient(circle at 50% 115%, ${cssVars.lampGlowSoft}, transparent 60%), linear-gradient(180deg, ${cssVars.warm}, ${cssVars.amberSoft})` }}>
          <LampMark size={120} sx={{ mb: 6, filter: `drop-shadow(0 0 28px ${cssVars.lampGlow})` }} />
        </Box>
      </Box>
    </Paper>
  </Box>;
}

function NetworkNameStep({ name, onChange, onNext, busy }) {
  return <Box sx={section}>
    <SetupProgress stageIndex={0} />
    <Box component="form" onSubmit={onNext}><Stack spacing={2}>
      <Typography color="text.secondary">What is your family's Porchlight called? You can change it later in the owner console.</Typography>
      <TextField label="Network name" value={name} onChange={(event) => onChange(event.target.value)} required autoFocus fullWidth placeholder="The Noah Family" />
      <Button type="submit" variant="contained" sx={{ height: 48 }} disabled={busy}>Continue</Button>
    </Stack></Box>
  </Box>;
}

function AccountStep({ stageIndex, network, fields, onField, errors, photo, onPhoto, onSubmit, busy, existing }) {
  return <Box sx={section}>
    <SetupProgress stageIndex={stageIndex} />
    <Box component="form" onSubmit={onSubmit}><Stack spacing={2}>
      <Typography color="text.secondary">
        {existing
          ? `Your place already exists on this hub. Now it joins ${network}.`
          : `Say who you are on ${network}. First and last names, and — only if you like — a photo.`}
      </Typography>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
        <TextField label="First name" value={fields.first} onChange={(event) => onField("first", event.target.value)} required autoFocus fullWidth autoComplete="given-name" error={Boolean(errors?.first)} helperText={errors?.first} />
        <TextField label="Last name" value={fields.last} onChange={(event) => onField("last", event.target.value)} required fullWidth autoComplete="family-name" error={Boolean(errors?.last)} helperText={errors?.last} />
      </Stack>
      <Button variant="text" component="label" sx={{ alignSelf: "flex-start" }}>{photo ? "Photo chosen — change it" : "Add a photo (optional)"}
        <input type="file" accept="image/*" hidden onChange={onPhoto} />
      </Button>
      <Button type="submit" variant="contained" sx={{ height: 48 }} disabled={busy}>{existing ? "Open the network" : "Finish setup"}</Button>
    </Stack></Box>
  </Box>;
}

function downscalePhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("This photo could not be opened."));
      image.onload = () => {
        const scale = Math.min(1, 256 / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Owner bootstrap (PORCH-020): a two-prompt wizard — the network's name,
 * then who you are (first and last names plus an optional photo) — and the
 * bound owner lands straight in the network's timeline. Invites and network
 * settings never appear here: joining others and tuning the network are
 * owner-console actions taken from inside. Every step rides the hub's
 * public setup ledger, so a closed browser resumes exactly where setup
 * paused — never a silent half-configured hub.
 */
export function Setup({ data, actions, navigate }) {
  const operation = useOperation(actions);
  const [account, setAccount] = useState(null);
  const [stage, setStage] = useState('network');
  const [networkName, setNetworkName] = useState('');
  const [fields, setFields] = useState({ first: '', last: '' });
  const [fieldErrors, setFieldErrors] = useState({ first: '', last: '' });
  const [photo, setPhoto] = useState('');
  // PORCH-304: the two front doors over ONE shared progress record. The
  // path is a presentation choice — both doors read and write the same
  // store, so switching at any point resumes at the current step and a
  // completed step never re-runs.
  const [path, setPath] = useState('wizard');
  const [ledger, setLedger] = useState(null);
  const [progress, setProgress] = useState(null);
  const network = networkName;

  // A ledger that already finished every step lands straight in the
  // network; a ledger part of the way through resumes at the first
  // incomplete step — never a re-run, on either front door.
  useEffect(() => {
    void (async () => {
      try {
        const hubState = await actions.setupState();
        setAccount(await actions.accountState());
        setLedger(hubState);
        void actions.loadSetupProgress?.().then(setProgress, () => {});
        const initial = currentSetupStep(hubState);
        if (initial === "landed") { navigate?.("/timeline"); return; }
        setStage(initial);
        if (hubState?.lastError) operation.setError(resumedDetail(hubState.lastError));
      } catch {
        setStage("network");
        operation.setError("The hub could not be reached just now. It may still be starting — try again in a moment.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Who the network will belong to: an owner identity this device or the
  // hub already holds (resumed setup), else the account created on finish.
  const ownerDid = data?.identity?.id || account?.account?.did || null;
  const existingOwner = Boolean(ownerDid || account?.exists);

  // The path choice rides the shared record when an owner session exists
  // (best-effort — pre-account choices stay local; the shared progress
  // read drives the same steps either way).
  const choosePath = (next) => {
    setPath(next);
    void actions?.setSetupPath?.(next === 'assisted' ? 'assisted' : 'wizard').catch(() => {});
  };

  /** The shared record's rows re-read after every step write; the live seat arrives over the setup stream when a session exists. */
  const refreshProgress = () => {
    void actions?.loadSetupProgress?.().then(setProgress, () => {});
    void actions?.setupState?.().then(setLedger, () => {});
  };

  /** The step after the gating steps complete: the optional steps, then landing. */
  const advance = () => {
    const next = currentSetupStep(ledger ? { ...ledger, steps: { ...ledger.steps } } : null);
    setStage(next === 'landed' ? 'landed' : next);
    if (next === 'landed') navigate?.('/timeline');
  };

  async function continueNetwork(event) {
    event.preventDefault();
    if (!networkName.trim()) { operation.setError("Every network needs a name — even just your family's."); return; }
    if (existingOwner) {
      // Resumed setup: the who-you-are step is already done; creating the
      // network binds the existing owner, then the shared flow carries on
      // with the optional steps (a completed step never re-runs).
      if (await operation.run("startNetwork", [{ name: networkName.trim(), ownerDid }])) {
        const hubState = await actions.setupState().catch(() => null);
        if (hubState) setLedger(hubState);
        const next = currentSetupStep(hubState ?? { steps: { network: { status: 'complete' }, account: { status: 'complete' } } });
        if (next === 'landed') navigate?.('/timeline');
        else setStage(next);
      }
      return;
    }
    operation.setError("");
    setStage("account");
  }

  async function finishSetup(event) {
    event.preventDefault();
    const errors = joinNameErrors(fields.first, fields.last);
    if (errors.first || errors.last) { setFieldErrors(errors); return; }
    setFieldErrors({ first: '', last: '' });
    const owner = await operation.run("createOwnerAccount", [{
      firstName: fields.first.trim(), lastName: fields.last.trim(), avatar: photo || undefined,
    }]);
    if (!owner) return;
    const founded = await operation.run("startNetwork", [{ name: networkName.trim(), ownerDid: owner.registration.did }]);
    if (!founded) return;
    const hubState = await actions.setupState().catch(() => null);
    if (hubState) setLedger(hubState);
    // The bound owner is home; the shared flow's optional steps (model,
    // remote access — both skippable, re-enterable later) render before the
    // landing step, and the assistant panel unlocks on the assisted door.
    const next = currentSetupStep(hubState ?? { steps: { network: { status: 'complete' }, account: { status: 'complete' } } });
    if (next === 'landed') navigate?.('/timeline');
    else setStage(next);
  }

  return <SetupShell>
    {stage === "network" && <Box>
      <Feedback operation={operation} />
      <SetupPathChooser path={path} onChoose={choosePath} />
      <NetworkNameStep name={networkName} onChange={setNetworkName} onNext={continueNetwork} busy={operation.busy} />
      {account?.exists && <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>An account exists on this hub already. Continuing keeps it untouched.</Typography>}
      <SetupProgressList view={progress} dense />
    </Box>}
    {stage === "account" && <Box>
      <Feedback operation={operation} />
      <AccountStep stageIndex={1} network={networkName || "your network"}
        fields={fields} onField={(field, value) => setFields((current) => ({ ...current, [field]: value }))}
        errors={fieldErrors}
        photo={photo} onPhoto={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          downscalePhoto(file).then((dataUrl) => { setPhoto(dataUrl); operation.setError(""); }).catch(() => operation.setError("This photo could not be read. Try another one."));
        }}
        onSubmit={finishSetup}
        busy={operation.busy} />
      <SetupProgressList view={progress} dense />
    </Box>}
    {stage === "model" && <Box>
      <Feedback operation={operation} />
      <SetupPathChooser path={path} onChoose={choosePath} />
      <SetupModelStep
        path={path}
        actions={actions}
        busy={operation.busy}
        onRecorded={() => { refreshProgress(); setStage("remote-access"); }}
        onContinueStandard={() => { if (path === 'assisted') choosePath('wizard'); refreshProgress(); setStage('remote-access'); }}
      />
      {wantsAssistantPanel(path, ledger) && assistantUnlocked(ledger) && (
        <Box sx={{ mt: 3 }}>
          <AssistantSetupPanel url={actions?.setupOrigin?.() ?? window.location.origin} getAuth={() => actions?.setupAuth?.() ?? null} approvalActions={actions} onExit={() => navigate?.('/')} />
        </Box>
      )}
      <SetupProgressList view={progress} dense />
    </Box>}
    {stage === "remote-access" && <Box>
      <Feedback operation={operation} />
      <SetupAccessStep
        path={path}
        busy={operation.busy}
        // PORCH-324: the recorded decision renders on re-entry — the step
        // shows what the record already carries and frames a re-record as
        // re-choosing.
        recorded={progress?.access ?? null}
        onDecision={async (input) => {
          if (!input?.decision) return;
          await actionDeclare(input);
        }}
      />
      <SetupProgressList view={progress} dense />
    </Box>}
  </SetupShell>;

  async function actionDeclare(input) {
    const decided = await operation.run("declareSetupAccess", [input]);
    if (decided) {
      const hubState = await actions.setupState().catch(() => null);
      if (hubState) setLedger(hubState);
      void actions.loadSetupProgress?.().then(setProgress, () => {});
      navigate?.("/timeline");
    }
  }
}

/**
 * The pairing-code consumer (PORCH-074): one code entry for every surface
 * that consumes a pairing code — the /pair route and the installed-app
 * front state's lead panel. The mechanics are the existing self-serve
 * pairing flow (a one-time, short-lived code consumed through the `pair`
 * action; bindDevice owns the completion target: a signed-out device
 * returns to the WhoIsHere front state with the refreshed face present,
 * PORCH-055, and a device with no open turn lands on the timeline),
 * the success copy reads "This device is now yours.", and the origin
 * device still shows its binding confirmation. No new endpoint, no new
 * grant class, no new machinery anywhere.
 */
export function PairingCodeEntry({ data, actions, navigate, autoFocus = false, showLinkFallback = true }) {
  const [code, setCode] = useState('');
  const operation = useOperation(actions);
  async function submit(event) {
    event.preventDefault();
    await operation.run('pair', [code.trim()], 'This device is now yours.');
  }
  return <form onSubmit={submit}><Stack spacing={2}>
    <TextField label="Pairing code" value={code} onChange={event => setCode(event.target.value)}
      required autoFocus={autoFocus} autoComplete="off" fullWidth />
    <Typography variant="body2" color="text.secondary">The code works once and for ten minutes. If anything unexpected connects, your other device shows it right away so it can be removed in one tap.</Typography>
    <Feedback operation={operation} />
    <Button variant="contained" type="submit" disabled={operation.busy}>Connect this device</Button>
    {showLinkFallback && <Button onClick={() => navigate?.('/device-link')}>Use a device link instead</Button>}
  </Stack></form>;
}

export function Pair({ data, actions, navigate }) {
  return <Box sx={{ maxWidth: 540, mx: 'auto' }}>
    <Heading title="Add this device" subtitle={`You're already part of ${networkName(data)}. Enter the code shown on your other device once, and this device joins your place.`} />
    <Paper sx={{ p: 3 }}><PairingCodeEntry data={data} actions={actions} navigate={navigate} /></Paper>
  </Box>;
}

export function DeviceLink({ data, actions, navigate }) {
  const [grant, setGrant] = useState(() => parseDeviceGrant(window.location.pathname));
  const operation = useOperation(actions);
  const network = networkName(data);
  // The self-grant redirect's arrival (PORCH-066): the console path lands
  // here at the new origin carrying ?reauth=1 — the owner's authenticated
  // console action already was the confirmation, so the consume runs with
  // no additional owner input, under the brief arrival beat. A link arriving
  // by any other channel keeps the normal consume screen.
  const arrive = selfGrantArrival(window.location.search);
  useEffect(() => {
    if (!arrive || !grant) return undefined;
    let stale = false;
    void (async () => {
      try {
        await actions.linkDevice(grant.trim());
      } catch (cause) {
        // The refused arrival renders the server's plain language and the
        // normal consume screen with the link prefilled — the owner can act.
        if (!stale) operation.setError(cause?.body?.error || memberError(cause));
      }
    })();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const beat = arrive && Boolean(grant) && !operation.error;
  const consume = async (event) => {
    event.preventDefault();
    // bindDevice owns the completion target (PORCH-055): the front state
    // gets the refreshed face on the chooser, an open turn lands back on
    // the timeline.
    await operation.run('linkDevice', [grant.trim()], 'This device is now yours.');
  };
  if (beat) {
    // PORCH-095: the consume beat is a full-screen long-operation surface,
    // so it rides the boot surface itself — the boot doubles as the loading
    // state for flows that hold a page, with the beat's own copy as the
    // status line. The parent unmounts it the moment the consume resolves
    // or refuses; the loader never outlives its context.
    return <LanternBoot variant="surface" status={arrivalBeatCopy} />;
  }
  return <Box sx={{ maxWidth: 540, mx: 'auto' }}>
    <Heading title="Welcome back" subtitle={`Welcome back. This link adds this device to your place in ${network}. Your moments, groups, and profile arrive untouched — nothing to bring over.`} />
    <Paper sx={{ p: 3 }}><form onSubmit={consume}><Stack spacing={2}>
      {grant && <Alert severity="info" icon={false}>Your family owner sent this link. It works once, for the person it was made for.</Alert>}
      <TextField label="Device link" value={grant} onChange={event => setGrant(event.target.value)} required autoComplete="off" fullWidth
        helperText="The long code inside the link your family owner sent." />
      <Typography variant="body2" color="text.secondary">Connect once and this device stays yours. If the link stops working, ask your family owner for a fresh one.</Typography>
      <Feedback operation={operation} />
      <Button type="submit" variant="contained" disabled={operation.busy}>Add this device</Button>
      <Button onClick={() => navigate?.('/pair')}>Use a code from a signed-in device instead</Button>
    </Stack></form></Paper>
  </Box>;
}

function DeviceList({ devices, operation, actions, currentDeviceId }) {
  const [removing, setRemoving] = useState(null);
  return <>
    {devices === null ? <Typography color="text.secondary">Device status is not available from this hub.</Typography>
      : devices.length === 0 ? <Typography color="text.secondary">No registered devices to show.</Typography>
        : <List disablePadding>{devices.map(device => {
          const id = idOf(device);
          const revoked = device.status === 'revoked';
          return <ListItem key={id} divider disableGutters sx={{ gap: 1, flexWrap: 'wrap' }}>
            <ListItemText primary={named(device)} secondary={[
              device.deviceId === currentDeviceId && 'This device', revoked ? 'Revoked' : device.status === 'active' ? 'Active' : 'Status unavailable',
              device.createdBy && `Connected by ${device.createdBy}`, device.createdAt && `Connected ${displayDate(device.createdAt)}`,
              device.revokedAt && `Removed ${displayDate(device.revokedAt)}`,
            ].filter(Boolean).join(' · ')} />
            {!revoked && typeof actions?.removeDevice === 'function' && <Button size="small" color="error" disabled={!id || operation.busy} onClick={() => setRemoving(device)}>Remove</Button>}
          </ListItem>;
        })}</List>}
    <Dialog open={Boolean(removing)} onClose={() => setRemoving(null)} fullWidth maxWidth="xs">
      <DialogTitle>Remove this device?</DialogTitle>
      <DialogContent><Typography>{named(removing)} will no longer be connected. Its existing posts and identity stay in place.</Typography>{removing?.deviceId === currentDeviceId && <Typography sx={{ display: 'block', mt: 1 }}>You are using this device right now. Removing it means a fresh device link or pairing code is needed before Porchlight opens here again.</Typography>}</DialogContent>
      <DialogActions><Button onClick={() => setRemoving(null)}>Keep device</Button><Button color="error" disabled={operation.busy} onClick={async () => {
        if (await operation.run('removeDevice', [idOf(removing)], 'Device removed.')) setRemoving(null);
      }}>Remove device</Button></DialogActions>
    </Dialog>
  </>;
}

/**
 * PORCH-070: the member's photo block inside the Profile identity card. One
 * flow, no cropping step — the member picks a file, the hub ingests the raw
 * bytes and replaces any older pending set, the squared chooser rung comes
 * back for a look, and the commit flips the face everywhere the family sees
 * this member — right away, without a re-login. Refusals render the hub's
 * own plain copy verbatim (the 5 MB limit and the type refusal say what
 * they mean); a refusal leaves no part of the state changed.
 */
function AvatarPanel({ account, actions, origin, name }) {
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(null); // { token, preview }
  const previewUrl = useRef(null);
  const face = ownFaceSources(account);
  const hasFace = face.kind !== 'initials';
  const ready = typeof actions?.loadAvatarRendition === 'function'
    && typeof actions?.uploadAvatar === 'function'
    && typeof actions?.commitAvatar === 'function'
    && typeof actions?.clearAvatar === 'function';
  const control = { minHeight: 48 };

  function releasePreview() {
    if (previewUrl.current) {
      try { URL.revokeObjectURL(previewUrl.current); } catch { /* the preview was already gone */ }
      previewUrl.current = null;
    }
  }
  function refuse(cause) {
    setBusy(false);
    // The hub's typed refusals already speak family language — the copy
    // renders verbatim, never a generic stand-in when the hub named one.
    // The unreachability copy is reserved for the fetch-rejection class
    // api.js names E_HUB_UNREACHABLE (PORCH-073): a client-side error must
    // never be dressed as the hub being unreachable.
    setError(cause?.code === 'E_HUB_UNREACHABLE'
      ? 'The family server could not be reached. Check its address and try again.'
      : (cause?.message || 'The hub could not complete this action. No change was made.'));
  }
  async function choose(file) {
    if (!file) return;
    setBusy(true); setError(''); setNotice('');
    releasePreview();
    try {
      const result = await actions.uploadAvatar(file);
      // PORCH-073: the hub's ingest response carries the rendition metas as
      // the { kind: rung } map avatarMetas builds. The bare `.find` this
      // line once ran on that map threw a TypeError on every successful
      // ingest, and the panel dressed the client-side logic error as "the
      // family server could not be reached." The one dual-shape lookup
      // avatar-face owns reads both shapes without ever throwing.
      const rung = rungOf(result?.pending?.renditions ?? null, 'chooser');
      const bytes = rung?.sha256
        ? await actions.loadAvatarRendition({ did: face.did, kind: 'chooser', version: rung.sha256, pendingToken: result.pending.token })
        : null;
      setBusy(false);
      const preview = bytes instanceof Blob ? URL.createObjectURL(bytes) : null;
      previewUrl.current = preview;
      setPending({ token: result?.pending?.token ?? null, preview });
    } catch (cause) { refuse(cause); }
  }
  async function confirm() {
    if (!pending?.token) return;
    setBusy(true); setError('');
    try {
      await actions.commitAvatar(pending.token);
      releasePreview();
      setPending(null);
      setBusy(false);
      setNotice('Your photo is updated — it shows everywhere the family sees you.');
    } catch (cause) { refuse(cause); }
  }
  function retake() {
    releasePreview();
    setPending(null);
    setError('');
    inputRef.current?.click();
  }
  function cancel() {
    releasePreview();
    setPending(null);
    setError('');
  }
  async function remove() {
    setBusy(true); setError(''); setNotice('');
    try {
      await actions.clearAvatar();
      setBusy(false);
      setNotice('Your photo was removed.');
    } catch (cause) { refuse(cause); }
  }
  return <Box sx={{ ...rows, mt: 2, gap: 2 }}>
    {pending
      ? <Avatar alt="The squared result from the family hub" sx={{ width: 96, height: 96, fontSize: 34, flexShrink: 0 }} src={pending.preview ?? undefined}>{pending.preview ? null : initialOf(name)}</Avatar>
      : <AvatarFace origin={origin} did={face.did} metas={face.metas} kind="chooser" load={actions?.loadAvatarRendition} src={face.legacy}
          alt="Your photo" sx={{ width: 96, height: 96, fontSize: 34, flexShrink: 0 }}>{initialOf(name)}</AvatarFace>}
    {ready ? <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
      <Typography variant="body2" color="text.secondary">
        {pending ? 'This is your photo, squared and ready by the hub. Use it or take another.' : 'Optional. Your photo shows everywhere the family sees you.'}
      </Typography>
      {pending
        ? <>
          <Button variant="contained" sx={control} disabled={busy || !pending.token} onClick={() => void confirm()}>Use this photo</Button>
          <Button sx={control} disabled={busy} onClick={retake}>Try another</Button>
          <Button variant="text" sx={control} disabled={busy} onClick={cancel}>Cancel</Button>
        </>
        : <>
          <Button variant={hasFace ? 'outlined' : 'contained'} sx={control} disabled={busy} onClick={() => inputRef.current?.click()}>
            {hasFace ? 'Change photo' : 'Add photo'}
          </Button>
          {hasFace && <Button variant="text" color="error" sx={control} disabled={busy} onClick={() => void remove()}>Remove photo</Button>}
        </>}
      {busy && <LanternLoader size={22} label="Working on your photo" />}
      {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mt: 1 }}>{notice}</Alert>}
    </Stack> : null}
    <input ref={inputRef} type="file" accept="image/*" hidden onChange={(event) => {
      const file = event.target.files?.[0] ?? null;
      event.target.value = '';
      void choose(file);
    }} />
  </Box>;
}

function initialOf(name) {
  return String(name ?? '').trim().charAt(0).toUpperCase() || '·';
}

/** The member's Settings surface (PORCH-076: the Profile destination renders
 * as Settings now; the label and route sweep lives on this task). Identity,
 * account, devices, pairing, hidden items, notifications. */
export function Settings({ data, actions, navigate }) {
  const operation = useOperation(actions);
  const [pairing, setPairing] = useState(null);
  const [pairOpen, setPairOpen] = useState(false);
  const [membershipOpen, setMembershipOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const [, setPinRevision] = useState(0);
  const [hiddenList, setHiddenList] = useState(() => (typeof actions?.hiddenItems === 'function' ? actions.hiddenItems() : []));
  const identity = data?.identity;
  const connection = localRegistration(data, identity);
  const hasPin = hasLocalPin(connection);
  const memberships = identity?.memberships || data?.memberships || [];
  // PORCH-159: the user-management entry above gates on the viewer's own
  // ladder role (owner + delegate reach the Members item); the avatar menu
  // carries the settings entries everywhere else.
  async function makeCode() {
    const result = await operation.run('createPairingCode');
    if (!result) return;
    if (!result.code) { operation.setError('The hub returned no pairing code.'); return; }
    setPairing({ code: result.code, expiresAt: result.expiresAt });
    setPairOpen(false);
  }
  async function savePin(event) {
    event.preventDefault();
    if (!connection) { operation.setError('This identity is not registered on this device.'); return; }
    if (!/^\d{4,6}$/.test(pin)) { operation.setError('Use 4 to 6 digits.'); return; }
    if (pin !== repeat) { operation.setError('The two entries do not match. Try again.'); return; }
    try {
      const salt = Array.from(crypto.getRandomValues(new Uint8Array(16)));
      localStorage.setItem(pinStorageId(connection), JSON.stringify({ salt, digest: await pinDigest(pin, salt) }));
      setPin(''); setRepeat(''); setPinOpen(false); setPinRevision(value => value + 1);
      operation.setError(''); operation.setNotice('Local PIN is on for this identity on this device.');
    } catch { operation.setError('This browser could not save the local PIN. No change was made.'); }
  }
  function removePin() {
    try {
      localStorage.removeItem(pinStorageId(connection));
      setPinRevision(value => value + 1);
      operation.setNotice('Local PIN is off on this device.'); operation.setError('');
    } catch { operation.setError('This browser could not remove the local PIN.'); }
  }
  return <Box sx={{ maxWidth: 800, mx: 'auto' }}>
    <Heading title="Settings" subtitle={`Your place on ${networkName(data)} and the devices you use.`} />
    <Card sx={section}><CardContent><Typography variant="h5">{named(identity)}</Typography>
      <Typography color="text.secondary">{data?.server?.url || networkName(data)}</Typography>
      {/* PORCH-070: the photo block rides the identity card — add, change,
          confirm the hub-squared result, or remove; refusals carry the hub's
          own plain copy verbatim. */}
      <AvatarPanel account={data?.identityAccount ?? null} actions={actions} name={named(identity)}
        origin={(() => { try { return new URL(data?.server?.url || window.location.origin).origin; } catch { return null; } })()} />
      <Box sx={{ ...rows, mt: 2 }}><Button onClick={() => setMembershipOpen(value => !value)} aria-expanded={membershipOpen}>Memberships</Button>
        {/* PORCH-159: the ruled IA — user management (owner + delegate) lives
            inside the settings shell; the standalone console surface retires,
            and the avatar menu carries the owner-settings entry. */}
        {['owner', 'delegate'].includes(viewerRole(data)) && <Button onClick={() => navigate?.('/settings/social/members')}>Members</Button>}
        {typeof actions?.signOut === 'function' && <Button variant="text" disabled={operation.busy} onClick={() => actions.signOut()}>Sign out</Button>}</Box>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Signing out ends this device's open turn. The device stays connected: the next open shows the family greeting — Who's using Porchlight? — and one tap reopens your place.</Typography>
      <Collapse in={membershipOpen}><Divider sx={{ my: 2 }} /><Typography variant="h6">Your memberships</Typography>
        {memberships.length ? <List dense>{memberships.map((entry, index) => <ListItem key={idOf(entry) || index}><ListItemText primary={named(entry)} secondary={entry.role || entry.server} /></ListItem>)}</List> : <Typography color="text.secondary">No additional memberships are available here.</Typography>}
      </Collapse>
    </CardContent></Card>
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Devices</Typography>
      <DeviceList devices={available(data, 'devices') ? data?.devices || [] : null} operation={operation} actions={actions} currentDeviceId={connection?.deviceId} />
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>New connections become active when their code is used. This hub does not offer a separate confirmation step on the original device. Check this list and remove unfamiliar devices.</Typography>
      <Box sx={{ ...rows, mt: 2 }}><Button variant="contained" disabled={!connection || operation.busy || typeof actions?.createPairingCode !== 'function'} onClick={() => setPairOpen(true)}>Make pairing code</Button><Button onClick={() => navigate?.('/pair')}>Connect another device</Button></Box>
      {pairing && <Alert severity="info" sx={{ mt: 2 }}><Typography fontWeight="bold">Pairing code: {pairing.code}</Typography><Typography variant="body2">Enter this once on your new device{pairing.expiresAt ? ` before ${displayDate(pairing.expiresAt)}` : ''}.</Typography></Alert>}
    </CardContent></Card>
    <Card sx={section}><CardContent><Typography variant="h6">Local PIN</Typography>
      <Typography color="text.secondary">Optional on this device, for this identity only. It does not change access on the hub. If you do not use one, opening your identity takes one tap.</Typography>
      {connection ? <Box sx={{ ...rows, mt: 2 }}>{hasPin
        ? <><Typography variant="body2">On for this device.</Typography><Button onClick={removePin}>Turn off local PIN</Button><Button onClick={() => setPinOpen(true)}>Change local PIN</Button></>
        : <><Typography variant="body2">Off on this device.</Typography><Button onClick={() => setPinOpen(true)}>Turn on local PIN</Button></>}</Box>
        : <Typography color="text.secondary" sx={{ mt: 2 }}>Open an identity registered on this device before setting a local PIN.</Typography>}
    </CardContent></Card>
    <Card sx={section}><CardContent><Typography variant="h6">Hidden items</Typography>
      <Typography color="text.secondary" sx={{ mt: 1 }}>Posts you hide stay hidden for you on this device, in the timeline and the highlighted section. Showing one here brings it back for you only; your family was never affected.</Typography>
      {hiddenList.length ? <List dense>{hiddenList.map((item) => <ListItem key={item} divider sx={{ gap: 1, flexWrap: 'wrap' }} secondaryAction={typeof actions?.showPost === 'function'
        ? <Button size="small" disabled={operation.busy} onClick={() => { actions.showPost(item); setHiddenList(actions.hiddenItems()); }}>Show again</Button>
        : undefined}><ListItemText primary={item.replace(/^https?:\/\//, '')} secondary="Hidden on this device" /></ListItem>)}</List>
        : <Typography color="text.secondary" sx={{ mt: 1 }}>Nothing is hidden on this device.</Typography>}
    </CardContent></Card>
    {/* PORCH-060: the Notifications control room — master switch, per-event
        toggles, per-network mutes, the explicit-tap permission flow, and the
        truthful capability states. Rendered for an opened identity with a
        live session; the wiring rides the actions set. */}
    {typeof actions?.loadNotificationSettings === 'function' && typeof actions?.saveNotificationSettings === 'function'
      && <NotificationSettings data={data} actions={actions} />}
    <Feedback operation={operation} />
    <Button onClick={() => navigate?.('/who-is-here')}>Choose another person</Button>
    <Dialog open={pairOpen} onClose={() => setPairOpen(false)} fullWidth maxWidth="xs">
      <DialogTitle>Allow another device?</DialogTitle>
      <DialogContent><Typography>Only make a pairing code on this original device if you are connecting another device for {named(identity)} on {networkName(data)}. The code can be used once. The hub connects the new device when it is entered, without a second approval here.</Typography></DialogContent>
      <DialogActions><Button onClick={() => setPairOpen(false)}>Cancel</Button><Button variant="contained" disabled={operation.busy} onClick={makeCode}>Yes, make code</Button></DialogActions>
    </Dialog>
    <Dialog open={pinOpen} onClose={() => { setPinOpen(false); setPin(''); setRepeat(''); }} fullWidth maxWidth="xs">
      <DialogTitle>{hasPin ? 'Change local PIN' : 'Turn on local PIN'}</DialogTitle>
      <Box component="form" onSubmit={savePin}><DialogContent><Stack spacing={2}>
        <Typography>Enter 4 to 6 digits twice. The PIN stays on this device.</Typography>
        <PinField label="Local PIN" value={pin} onChange={setPin} />
        <PinField label="Repeat local PIN" value={repeat} onChange={setRepeat} />
      </Stack></DialogContent><DialogActions><Button onClick={() => { setPinOpen(false); setPin(''); setRepeat(''); }}>Cancel</Button><Button type="submit" variant="contained">Save on this device</Button></DialogActions></Box>
    </Dialog>
  </Box>;
}

// The device front state (PORCH-055): a full-screen identity selection over
// this device's registrations, in family vocabulary only. The shell renders
// it bare — no tab bar, no compose, no profile, no device management behind
// an opened identity — and "Add someone" carries the front state's two
// doors: pairing-code entry ("Already in …") and the join surface ("New
// here"). Both consume owner-routed grants only; this device never mints
// or authorizes credentials.
export function WhoIsHere({ data, actions, navigate }) {
  const faces = (data?.connections || []).filter(connection => connection?.identity?.id && connection.deviceId);
  const [pinFor, setPinFor] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const operation = useOperation(actions);
  // PORCH-070: each face's own rungs are read with that connection's OWN
  // identity token — the chooser never rides the open identity's session
  // for someone else's photo. A face the read could not return (the token
  // is stale, the hub holds no avatar) keeps the initials fallback.
  const faceSignature = faces.map((item) => `${item.url}:${item.identity.id}`).join('|');
  const [faceFaces, setFaceFaces] = useState({});
  useEffect(() => {
    if (typeof actions?.readAccount !== 'function') return undefined;
    let stale = false;
    faces.forEach((face) => {
      void actions.readAccount(face).then((account) => {
        if (stale || !account) return;
        setFaceFaces((current) => ({ ...current, [face.identity.id]: ownFaceSources(account) }));
      }).catch(() => { /* initials fallback for this face */ });
    });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the chooser reads its faces once per device registration
  }, [faceSignature]);
  const chosen = faces.find(item => item.identity.id === pinFor);
  // PORCH-095: the session open behind the chooser is a long-operation
  // flow that holds a full screen — the boot surface doubles as its
  // loading state, under the flow's own copy. The parent unmounts it the
  // moment the open resolves (navigate) or refuses.
  const [opening, setOpening] = useState(false);
  async function openFace(face) {
    if (storedPin(face)) { setPinFor(face.identity.id); return; }
    setOpening(true);
    const result = await operation.run('switchIdentity', [face.identity.id]);
    if (result) navigate?.('/timeline');
    setOpening(false);
  }
  return <Box sx={{ maxWidth: 560, mx: 'auto', textAlign: 'center', pt: { xs: 2, sm: 6 } }}>
    {opening && <LanternBoot variant="surface" status="Opening your place…" />}
    <Box component="header" sx={{ mb: 4 }}>
      <Lockup size={30} sx={{ mb: 3 }} />
      {faces.length > 0 && <>
        <Typography variant="h1" component="h1">Who's using Porchlight?</Typography>
        <Typography variant="body1" color="text.secondary" sx={{ mt: 1 }}>
          Tap a face to open. A local PIN is optional; without one, one tap opens.
        </Typography>
      </>}
    </Box>
    {/* PORCH-074: the installed app's own browser context opens holding zero
        registrations. Its front state leads with the pairing prompt (Brian's
        verbatim ask) and the code input right on the surface — the confused
        member gets the path named before anything else. Beside the prompt
        sits the "New here" door for a member with no working device (join
        link, device link, plain-text code), so admission stays owner-routed
        on both paths and this device never mints or authorizes credentials. */}
    {faces.length === 0 && <Box sx={{ textAlign: 'left', mb: 5 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: 'stretch' }}>
        <Paper elevation={0} sx={{ ...frontPanel, flex: { sm: 5 } }} component="section">
          <Stack spacing={1.5}>
            <Typography variant="h6" component="h2">Coming here from another device or browser?</Typography>
            <Typography>Get your pairing code from the settings section, and enter it here.</Typography>
            <Typography variant="body2" color="text.secondary">
              On the device where you are already connected: open Settings, tap “Make pairing code”, and enter that code below.
            </Typography>
            <Box component="section" sx={{ pt: 1 }}>
              <PairingCodeEntry data={data} actions={actions} navigate={navigate} autoFocus showLinkFallback={false} />
            </Box>
          </Stack>
        </Paper>
        <Paper elevation={0} sx={{ ...frontPanel, flex: { sm: 2 }, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center' }} component="section">
          <Typography variant="h6" component="h2">New here</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ my: 1 }}>
            Use the link or code your family owner sent you.
          </Typography>
          <Button variant="outlined" onClick={() => navigate?.('/join')}>Join with your link or code</Button>
        </Paper>
      </Stack>
    </Box>}
    {faces.length > 0 && <Stack direction="row" spacing={4} justifyContent="center" sx={{ flexWrap: 'wrap', rowGap: 3 }}>
      {faces.map(item => {
        const faceSource = faceFaces[item.identity.id] ?? null;
        return <Stack key={`${item.url}:${item.identity.id}:${item.deviceId}`} spacing={1} alignItems="center" sx={{ width: 108 }}>
          <IconButton onClick={() => void openFace(item)} sx={{ p: 0 }} aria-label={`Open ${named(item.identity)}`}>
            {/* PORCH-070: a 72px face rides the connection's own chooser rung
                through the avatar-face loader; initials stay the fallback. */}
            <AvatarFace
              origin={(() => { try { return new URL(item.url).origin; } catch { return null; } })()}
              did={faceSource?.did ?? item.identity.id}
              metas={faceSource?.metas ?? null}
              kind="chooser"
              load={(args) => actions.loadAvatarRendition({ ...args, connection: item })}
              src={faceSource?.legacy ?? null}
              sx={{ width: 72, height: 72, fontSize: 26 }}>
              {named(item.identity).trim().charAt(0) || '·'}
            </AvatarFace>
          </IconButton>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{named(item.identity)}</Typography>
        </Stack>;
      })}
    </Stack>}
    <Feedback operation={operation} />
    <IdentityPinEntry face={chosen} actions={actions} sx={{ mt: 2 }}
      onOpened={() => { setPinFor(null); navigate?.('/timeline'); }} />
    {/* The Add someone sheet serves the chosen-state chooser; the
        zero-registration lead already shows both doors inline (PORCH-074). */}
    {faces.length > 0 && <Button variant="outlined" onClick={() => setAddOpen(true)} sx={{ mt: 5 }}>Add someone</Button>}
    <Dialog open={addOpen} onClose={() => setAddOpen(false)} fullWidth maxWidth="xs">
      <DialogTitle>Add someone</DialogTitle>
      <DialogContent><Stack spacing={2}>
        <Button fullWidth variant="outlined" onClick={() => { setAddOpen(false); navigate?.('/pair'); }}>Already in {networkName(data)}</Button>
        <Button fullWidth variant="outlined" onClick={() => { setAddOpen(false); navigate?.('/join'); }}>New here</Button>
      </Stack></DialogContent>
    </Dialog>
  </Box>;
}

/**
 * IdentityPinEntry (PORCH-076): the optional per-identity PIN gate before an
 * identity opens. The tapped face carries a local PIN (client-only, per
 * identity, per device) when set — the digest check runs here and the open
 * itself rides the existing switch flow (switchIdentity), never a second
 * code path. Rendered by the WhoIsHere chooser and the header user
 * switcher; household wording only. The PIN never leaves this browser and
 * never substitutes for hub access.
 */
export function IdentityPinEntry({ face, actions, onOpened, sx = {} }) {
  const operation = useOperation(actions);
  const [pin, setPin] = useState('');
  const record = storedPin(face);
  async function submit(event) {
    event.preventDefault();
    if (!record || !Array.isArray(record.salt) || !record.digest) { operation.setError('The local PIN is not available for this identity.'); return; }
    try {
      if (await pinDigest(pin, record.salt) !== record.digest) {
        setPin(''); operation.setError('That PIN does not match. Try again, or ask the member to change it from their settings.'); return;
      }
      const result = await operation.run('switchIdentity', [face.identity.id]);
      if (result) onOpened?.(face);
    } catch { operation.setError('This browser cannot check the local PIN right now.'); }
  }
  if (!face || !record) return null;
  return <Paper sx={{ p: 3, textAlign: 'left', ...sx }}>
    <Typography variant="h6" gutterBottom>{named(face.identity)}</Typography>
    <form onSubmit={submit}><Stack spacing={2}>
      <PinField label="Local PIN" value={pin} onChange={setPin} />
      <Button variant="contained" type="submit" disabled={operation.busy}>Continue as {named(face.identity)}</Button>
    </Stack></form>
    <Feedback operation={operation} />
  </Paper>;
}

/**
 * Header user switcher (PORCH-076, Brian Oct 14): the trigger shows the open
 * identity's avatar at the shell header's top right — desktop right edge of
 * the 64px top nav, mobile right of the 56px header — and the menu carries
 * exactly the identities registered on this device (avatar + name; the open
 * one marked and non-interactive) plus one action, Sign out.
 *
 * Tapping another face runs the existing shared-device law — the
 * PORCH-075-verified switch sequence through actions.switchIdentity, with
 * the optional per-identity PIN gated by IdentityPinEntry — and never
 * leaves the first identity's session visible or reusable (one open session
 * at a time, per the switch law of record). Sign out is the existing
 * sign-out contract (session clear only, the device stays registered, the
 * next open lands the WhoIsHere front state). Single-identity devices still
 * render the switcher (one face + Sign out). It never renders without an
 * opened identity: the shell mounts this control only behind a session, so
 * the zero-open-session front state and the full-screen WhoIsHere chooser
 * carry no switcher anywhere. Family vocabulary only — the banned-vocabulary
 * copy audit applies to this file as the standing gate.
 */
export function UserSwitcher({ data, actions, navigate, mode }) {
  // No open identity, no switcher: the sole guard the front-state surfaces
  // rely on (the shell additionally never mounts while a front state shows).
  if (!data?.identity?.id) return null;
  const faces = (data?.connections || []).filter(connection => connection?.identity?.id && connection.deviceId);
  const openId = data.identity.id;
  const anchor = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pinFor, setPinFor] = useState(null);
  const operation = useOperation(actions);
  // The trigger rides the open identity's own face — the same one read the
  // shell already holds (data.identityAccount); a face it could not return
  // keeps the initials fallback.
  const triggerFace = ownFaceSources(data?.identityAccount ?? null);
  // Menu faces are read lazily, when the menu first opens, each with that
  // connection's OWN identity token (the WhoIsHere privacy law): the header
  // never rides the open session for someone else's photo on every page
  // load. A face the read could not return keeps the initials fallback.
  const faceSignature = faces.map((item) => `${item.url}:${item.identity.id}`).join('|');
  const [faceFaces, setFaceFaces] = useState({});
  useEffect(() => {
    if (!menuOpen || typeof actions?.readAccount !== 'function') return undefined;
    let stale = false;
    faces.forEach((face) => {
      void actions.readAccount(face).then((account) => {
        if (stale || !account) return;
        setFaceFaces((current) => ({ ...current, [face.identity.id]: ownFaceSources(account) }));
      }).catch(() => { /* initials fallback for this face */ });
    });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the menu reads its faces once per open and device registration set
  }, [menuOpen, faceSignature]);
  const chosen = faces.find(item => item.identity.id === pinFor);
  // Owner-class visibility (Brian, Nov 29, 2026): the Settings shell and the
  // Owner settings entry show only to the ladder roles the hub's console
  // capability itself admits (viewerRole over the directory rows the open
  // session reads — owner and delegate; a plain member reads no directory,
  // so the gate resolves shut for them hub-faithfully).
  const consoleReader = ['owner', 'delegate'].includes(viewerRole(data));
  async function openFace(face) {
    setPinFor(null);
    operation.setError('');
    // The optional per-identity PIN gates the open (IdentityPinEntry); the
    // switch itself is the existing shared-device law, unchanged.
    if (storedPin(face)) { setPinFor(face.identity.id); return; }
    const result = await operation.run('switchIdentity', [face.identity.id]);
    // Success closes the menu. A failure keeps it open with the plain error
    // row: the member sees what happened instead of a menu that vanished.
    if (result) setMenuOpen(false);
  }
  function signOut() {
    setMenuOpen(false);
    if (typeof actions?.signOut === 'function') actions.signOut();
    else navigate?.('/who-is-here'); // same contract, same destination
  }
  return <>
    <IconButton ref={anchor} onClick={() => setMenuOpen(true)} aria-label="Who is here"
      aria-haspopup="menu" aria-expanded={menuOpen}
      sx={{ width: 44, height: 44, p: 0 }}>
      <AvatarFace
        origin={(() => { try { return new URL(data?.server?.url || window.location.origin).origin; } catch { return null; } })()}
        did={triggerFace?.did ?? openId}
        metas={triggerFace?.metas ?? null}
        kind="chooser"
        load={(args) => actions.loadAvatarRendition({ ...args })}
        src={triggerFace?.legacy ?? null}
        // The 36px trigger class (shell contract) inside the 44px touch target.
        sx={{ width: 36, height: 36, fontSize: 15 }}>
        {named(data.identity).trim().charAt(0) || '·'}
      </AvatarFace>
    </IconButton>
    <Menu anchorEl={anchor.current} open={menuOpen} onClose={() => setMenuOpen(false)}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      MenuListProps={{ 'aria-label': 'People on this device' }}>
      {faces.map((face) => {
        const isOpen = face.identity.id === openId;
        const source = faceFaces[face.identity.id] ?? null;
        return <MenuItem key={`${face.url}:${face.identity.id}:${face.deviceId}`}
          disabled={isOpen || operation.busy} aria-current={isOpen ? 'true' : undefined}
          onClick={() => void openFace(face)} sx={{ py: 1 }}>
          <ListItemIcon sx={{ minWidth: 48 }}>
            <AvatarFace
              origin={(() => { try { return new URL(face.url).origin; } catch { return null; } })()}
              did={source?.did ?? face.identity.id}
              metas={source?.metas ?? null}
              kind="chooser"
              load={(args) => actions.loadAvatarRendition({ ...args, connection: face })}
              src={source?.legacy ?? null}
              sx={{ width: 32, height: 32, fontSize: 14 }}>
              {named(face.identity).trim().charAt(0) || '·'}
            </AvatarFace>
          </ListItemIcon>
          <ListItemText primary={named(face.identity)} secondary={isOpen ? 'You are here' : undefined} />
          {isOpen && <CheckOutlined fontSize="small" aria-hidden="true" />}
        </MenuItem>;
      })}
      {operation.error && <MenuItem disabled aria-live="polite">
        <Typography variant="body2" color="error">{operation.error}</Typography>
      </MenuItem>}
      {/* One member destination for personal settings. Governance remains a
          distinct owner/delegate destination and is never offered to members. */}
      {/* PORCH-337: the display-mode appearance segment — the three-way
          Light / Dark / System control (the shipped PORCH-042 copy) bound to
          the stored *preference*, never the resolved theme (the PR #62
          regression pin). Client-local per origin, no server write, one
          paint-frame switch riding the existing wiring. It sits above the
          ruled items for reach; the Profile Appearance card is retired and
          the segment is the one mode surface of record. The switcher's own
          guard carries the never-render law: with no open identity this
          whole menu (segment included) renders nowhere. */}
      <Divider />
      {typeof mode === 'string' && typeof actions?.chooseMode === 'function' && <Box px={2} pt={1.5} pb={1}>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>Light, dark, or follow this device. The choice stays on this device for everyone using it.</Typography>
        <ToggleButtonGroup exclusive size="small" aria-label="Display mode" value={mode} onChange={(event, next) => next && actions.chooseMode(next)} sx={{ width: '100%' }}>
          <ToggleButton value="light" aria-label="Light mode" sx={{ flex: 1 }}>Light</ToggleButton>
          <ToggleButton value="dark" aria-label="Dark mode" sx={{ flex: 1 }}>Dark</ToggleButton>
          <ToggleButton value="system" aria-label="Follow this device's theme" sx={{ flex: 1 }}>System</ToggleButton>
        </ToggleButtonGroup>
      </Box>}
      <Divider />
      <MenuItem onClick={() => { setMenuOpen(false); navigate?.('/settings/me'); }} aria-label="Settings">
        <ListItemText primary="Settings" />
      </MenuItem>
      {consoleReader && <MenuItem onClick={() => { setMenuOpen(false); navigate?.('/settings/platform/server'); }} aria-label="Owner settings">
        <ListItemText primary="Owner settings" />
      </MenuItem>}
      <Divider />
      <MenuItem onClick={signOut} aria-label="Sign out">
        <ListItemIcon><LogoutOutlined fontSize="small" /></ListItemIcon>
        <ListItemText primary="Sign out" />
      </MenuItem>
    </Menu>
    {/* The PIN gate prompts over the menu before the pinned identity opens. */}
    <Dialog open={Boolean(chosen)} onClose={() => setPinFor(null)} fullWidth maxWidth="xs">
      <DialogContent>
        <IdentityPinEntry face={chosen} actions={actions} sx={{ mt: 0 }}
          onOpened={() => { setPinFor(null); setMenuOpen(false); }} />
      </DialogContent>
    </Dialog>
  </>;
}

function invitationUrl(invite, data) {
  if (!invite?.joinUrl) return '';
  try { return new URL(invite.joinUrl, data?.server?.url || window.location.origin).href; }
  catch { return invite.joinUrl; }
}

export const AUDIT_PAGE = 50;

/**
 * Recent activity (PORCH-058 ac-3): the console's audit log renders newest
 * first, with forward/back paging controls riding the hub's paginated read
 * — later pages load without reloading the console. The boot-loaded page is
 * page one; paging re-fetches through `actions.loadAuditPage(offset)` on
 * the same console surface.
 * PORCH-159 (DID visibility law): audit rows render actors and subjects by
 * NAME, never a raw DID — the name resolves against the directory rows the
 * owner surface holds; a name the directory cannot resolve renders as "A
 * member", never the identifier.
 */
// The audit vocabulary in family language; unknown actions render verbatim.
const ACTIVITY_LABELS = {
  identity_reveal: 'Identity revealed',
  invite_issue: 'Invite issued',
  invite_revoke: 'Invite revoked',
  media_root_change: 'Media storage moved',
  group_create: 'Group created',
};
const activityLabel = (action) => ACTIVITY_LABELS[action] || action || 'Activity';

function RecentActivity({ audit, actions, members = null }) {
  // `paged` holds the fetched page once the owner turns past page one;
  // while it stays null the card renders the boot-loaded first page.
  const [paged, setPaged] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const entries = paged && Array.isArray(paged.events) ? paged.events : audit;
  const offset = paged?.offset ?? 0;
  const more = paged ? Boolean(paged.hasMore) : typeof actions?.loadAuditPage === 'function';
  // Actor names ride the directory rows (owner + delegate read); the reveal
  // row's subject name resolvable too — never a DID on this surface.
  const nameOf = (did) => (Array.isArray(members) ? members.find((entry) => entry?.did === did)?.name : null) || 'A member';

  async function page(next) {
    if (busy || typeof actions?.loadAuditPage !== 'function' || next < 0) return;
    setBusy(true);
    setError('');
    try {
      const result = await actions.loadAuditPage(next);
      if (Array.isArray(result?.events)) {
        setPaged({ events: result.events, offset: result.offset ?? next, hasMore: Boolean(result.hasMore) });
      }
    } catch (cause) {
      setError(cause?.body?.error || cause?.message || 'The activity page is not available right now.');
    } finally {
      setBusy(false);
    }
  }

  return <Card><CardContent><Typography variant="h6" gutterBottom>Recent activity</Typography>
    {entries === null ? <Typography color="text.secondary">Activity status is not available from this hub.</Typography>
      : entries.length ? <>
        <List dense>{entries.map((entry, index) => {
          const subjectDid = entry.detail?.memberDid ?? entry.detail?.did ?? null;
          const subjectLine = subjectDid && subjectDid !== entry.did ? ` · for ${nameOf(subjectDid)}` : '';
          return <ListItem key={idOf(entry) || index} divider><ListItemText primary={activityLabel(entry.action)} secondary={[nameOf(entry.did), displayDate(entry.createdAt)].filter(Boolean).join(' · ') + subjectLine} /></ListItem>;
        })}</List>
        {typeof actions?.loadAuditPage === 'function' && <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end', alignItems: 'center', mt: 1 }}>
          {error && <Typography variant="body2" color="error">{error}</Typography>}
          <Button size="small" disabled={busy || offset <= 0} onClick={() => void page(offset - AUDIT_PAGE)}>Newer</Button>
          <Button size="small" disabled={busy || more === false} onClick={() => void page(offset + AUDIT_PAGE)}>Older</Button>
        </Box>}
      </>
      : <Typography color="text.secondary">No activity is recorded here yet.</Typography>}
  </CardContent></Card>;
}

export function OwnerConsole({ data, actions, navigate, initialTab = 'invitations' }) {
  const operation = useOperation(actions);
  const [issued, setIssued] = useState('');
  const [removing, setRemoving] = useState(null);
  const [purging, setPurging] = useState(null);
  const [purgeName, setPurgeName] = useState('');
  const [linking, setLinking] = useState(null);
  const [issuedDeviceLink, setIssuedDeviceLink] = useState('');
  const [draftLimits, setLimits] = useState(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateFeedback, setUpdateFeedback] = useState(null);
  // PORCH-159: the ruled IA re-hosts the console's panels inside the
  // settings shell — one concern per item, zero rebuild. The item mounts
  // the console with the initialTab it owns; the console renders exactly
  // that item's panels and no chrome of its own (PORCH-057's tab grouping
  // and its chrome retire with the IA of record).
  const tab = initialTab; // the item's single concern; every other panel stays hidden
  const [draftRoot, setDraftRoot] = useState(null);
  const [hostDraft, setHostDraft] = useState('');
  const [moving, setMoving] = useState(false);
  // PORCH-159 identity reveal (the DID visibility law): the explicit
  // ask-to-see flow — the actor chooses the action, the reveal is recorded
  // hub-side, and the DID renders only inside this dialog. The device-link
  // entry rides the standard add-user picker instead of per-row buttons.
  const [revealed, setRevealed] = useState(null);
  const [revealError, setRevealError] = useState('');
  const [linkPickOpen, setLinkPickOpen] = useState(false);
  const members = available(data, 'members') ? data?.members || [] : null;
  const invites = available(data, 'invites') ? data?.invites || [] : null;
  const disk = available(data, 'disk') ? data?.disk : null;
  const settings = available(data, 'settings') ? data?.settings : null;
  const availability = data?.availability || {};
  // PORCH-056: the wire carries the ceiling in MB, the console shows and
  // edits GB — the draft state holds the human figure, the save converts.
  const limits = draftLimits || {
    storageCeilingGb: ceilingMbToGb(settings?.quota?.storageCeilingMb),
    retentionDays: settings?.quota?.retentionDays ?? '',
  };
  // The one owner action (PORCH-040): apply through the hub's shared update
  // service. The server speaks its own plain language on failure (the prior
  // release keeps serving, nothing half-changed), so its message surfaces
  // verbatim instead of the generic member fallback.
  async function applyNewRelease() {
    setUpdating(true);
    setUpdateFeedback(null);
    operation.setError('');
    operation.setNotice('');
    try {
      const result = await actions.applyUpdate();
      setUpdateFeedback(result?.status === 'latest'
        ? { severity: 'info', message: 'This is already the latest release — nothing changed.' }
        : { severity: 'success', message: 'Update applied — the hub restarted and serves the new release at the same address.' });
    } catch (cause) {
      operation.setError(cause?.body?.error || memberError(cause));
    } finally {
      setUpdating(false);
    }
  }
  async function makeJoinLink() {
    const result = await operation.run('issueInvite');
    if (!result) return;
    const link = invitationUrl(result.invite, data);
    if (!link) { operation.setError('The hub returned no shareable invitation.'); return; }
    setIssued(link);
  }
  async function saveLimits(event) {
    event.preventDefault();
    if (await operation.run('updateSettings', [{
      storageCeilingMb: ceilingGbToMb(limits.storageCeilingGb),
      retentionDays: limits.retentionDays === '' ? null : Number(limits.retentionDays),
    }], 'Storage settings saved.')) setLimits(null);
  }
  // Media-root edit (PORCH-054 / PORCH-057): a failing path is refused with
  // the check's reason, surfaced verbatim — no generic stand-in, never a move
  // of existing media.
  async function saveMediaRoot(event) {
    event.preventDefault();
    const root = (draftRoot ?? '').trim();
    if (!root) return;
    operation.setError('');
    operation.setNotice('');
    try {
      await actions.editMediaRoot(root);
      setDraftRoot(null);
      operation.setNotice('Media root saved. Existing media never moved — move the archive and repoint, in that order.');
    } catch (cause) {
      operation.setError(cause?.body?.error || memberError(cause));
    }
  }
  // Register the new domain (PORCH-066): one field, one submit. The server
  // owns everything — pre-commit verification, the idempotent re-point, the
  // self-grant mint, and the redirect the browser then follows. Any refusal
  // is zero mutation, and its plain-language reason surfaces verbatim.
  async function submitAddress(event) {
    event.preventDefault();
    const draft = draftHost(hostDraft);
    if (draft.error) { operation.setError(draft.error); return; }
    operation.setError('');
    operation.setNotice('');
    setMoving(true);
    try {
      const result = await actions.changeAddress(draft.host);
      const target = redirectTarget(result);
      if (!target) {
        operation.setError('The hub accepted the change but never named the new address. Nothing left this screen — check the hub from its own machine.');
        return;
      }
      window.location.assign(target);
    } catch (cause) {
      // The refusal names what failed, verbatim from the hub — never a
      // generic stand-in, and zero mutation happened.
      operation.setError(cause?.body?.error || memberError(cause));
    } finally {
      setMoving(false);
    }
  }
  // PORCH-159: the audited identity reveal — the ask-to-see write records
  // the reveal hub-side first; only then does the DID render, inside this
  // dialog. Refusals (a non-owner/delegate actor, an unknown member) render
  // the hub's own plain language.
  const revealDid = async (person) => {
    setRevealError('');
    try {
      const result = await actions.revealMemberDid(person);
      setRevealed({ name: person.name || 'Member', did: result?.did ?? person.did });
    } catch (cause) {
      setRevealError(cause?.body?.error || cause?.message || 'The identity could not be revealed right now.');
    }
  };
  return <Box sx={{ maxWidth: 950, mx: 'auto' }}>
    {/* PORCH-159: the panels re-host inside the settings shell — the shell's
        side-nav owns navigation, this mount owns ZERO chrome of its own. */}
    <Feedback operation={operation} />
    <div role="tabpanel" id="owner-tabpanel-invitations" aria-labelledby="owner-tab-invitations" hidden={tab !== 'invitations'}>
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Invitations</Typography>
      <Button variant="contained" disabled={operation.busy || typeof actions?.issueInvite !== 'function'} onClick={() => setInviteOpen(true)}>Make a join link</Button>
      {issued && <Alert severity="info" sx={{ mt: 2 }}>Share this invitation: {issued}</Alert>}
      {invites === null ? <Typography color="text.secondary" sx={{ mt: 2 }}>Invitation status is not available from this hub.</Typography>
        : invites.length ? <List dense>{invites.map(item => <ListItem key={idOf(item)} divider sx={{ gap: 1, flexWrap: 'wrap' }}>
          <ListItemText primary={invitationUrl(item, data) || 'Invitation'} secondary={`Status: ${item.status || 'Unavailable'}`} />
          {item.status === 'unused' && typeof actions?.revokeInvite === 'function' && <Button color="error" size="small" disabled={operation.busy} onClick={() => operation.run('revokeInvite', [idOf(item)], 'Invitation revoked.')}>Revoke</Button>}
        </ListItem>)}</List> : <Typography color="text.secondary" sx={{ mt: 2 }}>No invitations have been issued.</Typography>}
    </CardContent></Card>
    </div>
    <div role="tabpanel" id="owner-tabpanel-members" aria-labelledby="owner-tab-members" hidden={tab !== 'members'}>
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Members</Typography>
      {/* PORCH-159: the device-link entry rides the standard add-user picker
          (one shared component; the surface's per-row buttons retire). */}
      {typeof actions?.sendDeviceLink === 'function' && members?.length > 0 && (
        <Box sx={{ mb: 1 }}><Button size="small" variant="outlined" onClick={() => setLinkPickOpen(true)}>Send device link</Button></Box>
      )}
      {/* PORCH-159 DID visibility law: roster rows render names — the DID
          appears only through the per-member "Show identity" reveal below. */}
      {members === null ? <Typography color="text.secondary">Member status is not available from this hub.</Typography>
        : members.length ? <List dense>{members.map(person => {
          const activeDevices = (data.allDevices || []).filter(device => device.did === person.did && device.status === 'active').length;
          return <ListItem key={idOf(person)} divider sx={{ gap: 1, flexWrap: 'wrap' }}>
            <ListItemText primary={person.name || 'Member'} secondary={[roleLabel(person.role), person.state, `${activeDevices} device${activeDevices === 1 ? '' : 's'}`, person.admittedAt && `Joined ${displayDate(person.admittedAt)}`, person.revokedAt && `Removed ${displayDate(person.revokedAt)}`].filter(Boolean).join(' · ')} />
            {/* PORCH-159: the one ask-to-see identity surface of record — the
                explicit per-member reveal; the reveal is audited hub-side and
                the DID renders only inside the confirm dialog. */}
            {person.state === 'active' && typeof actions?.revealMemberDid === 'function' && person.did !== data?.identity?.id && (
              <Button size="small" disabled={operation.busy} onClick={() => void revealDid(person)}>Show identity</Button>
            )}
            {/* Role ladder (PORCH-053): promote/demote is owner-only; the
                row renders the action the viewing member's own capability
                grants and never for the owner row itself. */}
            {person.state === 'active' && !person.isSelf && person.role !== 'owner' && viewerRole(data) === 'owner' && typeof actions?.setMemberRole === 'function' && <Button size="small" disabled={operation.busy} onClick={() => void operation.run('setMemberRole', [person, person.role === 'delegate' ? 'member' : 'delegate'], person.role === 'delegate' ? 'Returned to member.' : 'Delegate added.')}>{person.role === 'delegate' ? 'Return to member' : 'Make delegate'}</Button>}
            {person.state === 'active' && person.did !== data?.identity?.id && canRemoveMember(viewerRole(data), person.role) && typeof actions?.revokeMember === 'function' && <Button color="error" size="small" onClick={() => setRemoving(person)}>Remove access</Button>}
            {person.state !== 'revoked' && viewerRole(data) === 'owner' && person.did !== data?.identity?.id && typeof actions?.purgeMember === 'function' && <Button color="error" size="small" onClick={() => { setPurgeName(''); setPurging(person); }}>Delete member and posts…</Button>}
          </ListItem>;
        })}</List> : <Typography color="text.secondary">No members to show.</Typography>}
    </CardContent></Card>
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Your devices</Typography>
      <Typography color="text.secondary" sx={{ mb: 1 }}>This list only shows registrations for your identity. Member devices live just below.</Typography>
      <DeviceList devices={available(data, 'devices') ? data?.devices || [] : null} operation={operation} actions={actions} currentDeviceId={localRegistration(data, data?.identity)?.deviceId} />
    </CardContent></Card>
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Member devices</Typography>
      {availability?.allDevices === false || !Array.isArray(data?.allDevices) ? <Typography color="text.secondary">The member device list is not available from this hub.</Typography>
        : data.allDevices.length === 0 ? <Typography color="text.secondary">No member devices are registered here yet.</Typography>
          : <List dense>{data.allDevices.map(device => {
            const member = members?.find(entry => entry.did === device.did);
            const revoked = device.status === 'revoked';
            return <ListItem key={idOf(device)} divider sx={{ gap: 1, flexWrap: 'wrap' }}>
              <ListItemText primary={named(device)} secondary={[
                // PORCH-159 DID visibility law: an un-resolvable member renders
                // as "A member", never the identifier.
                member ? member.name || 'A member' : 'A member', revoked ? 'Removed' : device.status === 'active' ? 'Connected' : 'Status unavailable',
                device.createdAt && `Added ${displayDate(device.createdAt)}`,
              ].filter(Boolean).join(' · ')} />
              {!revoked && typeof actions?.revokeAnyDevice === 'function' && <Button color="error" size="small" disabled={operation.busy} onClick={() => void operation.run('revokeAnyDevice', [idOf(device)], 'Device removed.')}>Remove</Button>}
            </ListItem>;
          })}</List>}
    </CardContent></Card>
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Device links sent</Typography>
      <Typography color="text.secondary" sx={{ mb: 1 }}>Device links work once, for the member they were made for. They die the moment they are revoked or used.</Typography>
      {availability?.deviceLinks === false || !Array.isArray(data?.deviceLinks) ? <Typography color="text.secondary">Device-link status is not available from this hub.</Typography>
        : data.deviceLinks.length === 0 ? <Typography color="text.secondary">No device links have been sent yet.</Typography>
          : <List dense>{data.deviceLinks.map(row => <ListItem key={idOf(row)} divider sx={{ gap: 1, flexWrap: 'wrap' }}>
            {/* PORCH-159: the recipient renders by name; an un-resolvable
                member renders as "A member", never the identifier. */}
            <ListItemText primary={`Link for ${members?.find(entry => entry.did === row.did)?.name || 'A member'}`} secondary={`Status: ${row.status || 'Unavailable'} · Made ${displayDate(row.createdAt)} · Stops working ${displayDate(row.expiresAt)}`} />
            {row.status === 'unused' && typeof actions?.revokeDeviceGrant === 'function' && <Button color="error" size="small" disabled={operation.busy} onClick={() => void operation.run('revokeDeviceGrant', [idOf(row)], 'Device link withdrawn.')}>Withdraw</Button>}
          </ListItem>)}</List>}
    </CardContent></Card>
    </div>
    <div role="tabpanel" id="owner-tabpanel-storage" aria-labelledby="owner-tab-storage" hidden={tab !== 'storage'}>
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Space and limits</Typography>
      {disk?.available === true ? <Alert severity={disk.uploadsHalted ? 'error' : disk.warning ? 'warning' : 'success'} sx={{ mb: 2 }}>
        {disk.uploadsHalted ? 'New uploads are paused by the disk guard. Existing content is still available.' : disk.warning ? 'Disk space is getting low. Uploads are still available.' : 'Disk space is within the hub thresholds.'}
        {' '}Free: {formatStorage(disk.freeBytes) ?? 'unavailable'} of {formatStorage(disk.totalBytes) ?? 'unavailable'}.
      </Alert> : <Alert severity="info" sx={{ mb: 2 }}>Live disk status is not available from this hub.</Alert>}
      {settings ? <><Typography>Stored media: {formatStorage(settings.usedBytes) ?? 'Unavailable'}.</Typography>
        <Typography color="text.secondary">Storage ceiling: {settings.quota?.storageCeilingMb == null ? 'Unset' : formatStorageMb(settings.quota.storageCeilingMb) ?? 'Unset'} · Retention: {settings.quota?.retentionDays == null ? 'Unset' : `${settings.quota.retentionDays} days`}</Typography>
        <Box component="form" onSubmit={saveLimits} sx={{ ...rows, mt: 2 }}>
          <TextField size="small" label="Storage ceiling (GB)" type="number" inputProps={{ min: 0.1, step: 0.1 }} value={limits.storageCeilingGb} onChange={event => setLimits(value => ({ ...(value || limits), storageCeilingGb: event.target.value }))} />
          <TextField size="small" label="Retention (days)" type="number" inputProps={{ min: 1, step: 1 }} value={limits.retentionDays} onChange={event => setLimits(value => ({ ...(value || limits), retentionDays: event.target.value }))} />
          <Button type="submit" variant="contained" disabled={operation.busy || typeof actions?.updateSettings !== 'function'}>Save limits</Button>
        </Box></> : <Typography color="text.secondary">Storage settings are not available from this hub.</Typography>}
      <Box sx={{ mt: 2 }}><Button disabled={!data?.identity || !data?.connections?.some(item => item.identity?.id === data.identity.id && item.token) || operation.busy || typeof actions?.exportData !== 'function'} onClick={() => operation.run('exportData', [], 'Archive download started.')}>Download archive</Button></Box>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>The archive includes your authored posts, comments, reactions, and original media. Backup status is not exposed by this hub.</Typography>
    </CardContent></Card>
    {/* Media-root setting (PORCH-054's hub surface, rendered by PORCH-057):
        current root with its readiness state, and the edit whose refused
        path names its check; the no-migration sentence rides the hub's note
        verbatim. */}
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Media storage</Typography>
      {(availability?.mediaRoot === false || data?.mediaRoot == null) ? <Typography color="text.secondary">Media-root status is not available from this hub.</Typography>
        : <>
          <Typography sx={{ wordBreak: 'break-all' }}>Media root: {data.mediaRoot.root == null ? "The hub's default location" : data.mediaRoot.root}</Typography>
          <Typography color="text.secondary">{data.mediaRoot.state === 'ready' ? 'The volume is ready; media is stored there.' : `The volume is not ready${data.mediaRoot.check ? ` — check: ${data.mediaRoot.check}` : ''}${data.mediaRoot.reason ? `: ${data.mediaRoot.reason}` : '.'}`}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{data.mediaRoot.note}</Typography>
          <Box component="form" onSubmit={saveMediaRoot} sx={{ ...rows, mt: 2 }}>
            <TextField size="small" label="Media root path" autoComplete="off" sx={{ minWidth: 260, '& input': { wordBreak: 'break-all' } }} value={draftRoot ?? ''} onChange={event => setDraftRoot(event.target.value)} />
            <Button type="submit" variant="contained" disabled={operation.busy || typeof actions?.editMediaRoot !== 'function'}>Save media root</Button>
          </Box>
        </>}
    </CardContent></Card>
    </div>
    <div role="tabpanel" id="owner-tabpanel-updates" aria-labelledby="owner-tab-updates" hidden={tab !== 'updates'}>
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Updates</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Updates are owner-initiated only — this hub never fetches, downloads, or applies a release on its own.</Typography>
      {!available(data, 'update') || !data.update ? <Typography color="text.secondary">Release status is not available from this hub.</Typography>
        : (() => {
          const card = updateCardModel(data.update);
          return <>
            {card.lines.map((line, index) => <Typography key={index}>{line}</Typography>)}
            {card.note && <Typography color="text.secondary" sx={{ mt: 1 }}>{card.note}</Typography>}
            {card.state === 'newer' && <Box sx={{ mt: 2 }}>
              {card.notes && <Box data-testid="release-notes" sx={{ mb: 2 }}>
                {card.notes.source !== 'unavailable' && <Typography variant="subtitle2" gutterBottom>What v{card.applyTo} changes</Typography>}
                {/* PORCH-111: available notes render as structured markdown
                    (parsed never emitted as markup — ac-2); the
                    named-unavailable line stays plain prose. */}
                {card.notes.source === 'unavailable'
                  ? <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{card.notes.text}</Typography>
                  : <ReleaseNotesBlocks text={card.notes.text} />}
              </Box>}
              <Button variant="contained" disabled={updating || typeof actions?.applyUpdate !== 'function'} onClick={applyNewRelease}>Update now</Button>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>One owner action: the hub installs the release through npm and restarts itself, serving at the same address.</Typography>
            </Box>}
          </>;
        })()}
      {updateFeedback && <Alert severity={updateFeedback.severity} sx={{ mt: 2 }}>{updateFeedback.message}</Alert>}
    </CardContent></Card>
    </div>
    <div role="tabpanel" id="owner-tabpanel-address" aria-labelledby="owner-tab-address" hidden={tab !== 'address'}>
    {/* The register-the-new-domain panel (PORCH-066): the hub's address as
        name + URL, one field, one submit; the refusal, re-run, and the
        re-pointed state all render from the reauth status surface. */}
    <Card sx={section}><CardContent><Typography variant="h6" gutterBottom>Your hub's address</Typography>
      {(() => {
        const panel = addressPanelModel({
          reauth: available(data, 'reauth') ? data?.reauth : null,
          server: data.server, networkName: networkName(data),
        });
        return <>
          <Typography sx={{ wordBreak: 'break-all' }}>{panel.name} is reached at {panel.url || 'an address this hub has not named yet'}.</Typography>
          {panel.lastRepoint && <Typography color="text.secondary" sx={{ mt: 1 }}>
            The last address change was saved {displayDate(panel.lastRepoint.at)}; the hub now answers at {panel.lastRepoint.origin}.
          </Typography>}
          {panel.residue.length > 0 && <Typography color="text.secondary" sx={{ mt: 1 }}>
            {panel.residue.length === 1 ? 'One hub record' : `${panel.residue.length} hub records`} still name{panel.residue.length === 1 ? 's' : ''} an older address ({panel.residue.map(row => row.kind).join(', ')}). Serving is unaffected — submitting the address again clears it.
          </Typography>}
          {transferPartialLine(panel.lastTransfer) && <Alert severity="warning" sx={{ mt: 2 }}>{transferPartialLine(panel.lastTransfer)}</Alert>}
        </>;
      })()}
      <Typography color="text.secondary" sx={{ mt: 2 }}>{addressIntro}</Typography>
      <List dense sx={{ listStyleType: 'disc', pl: 3 }} disablePadding>
        {addressConsequences.map((item) => <ListItem key={item.kind} disableGutters sx={{ display: 'list-item' }}>
          <Typography variant="body2" color="text.secondary">{item.line}</Typography>
        </ListItem>)}
      </List>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{addressRerunNote}</Typography>
      <Box component="form" onSubmit={submitAddress} sx={{ ...rows, mt: 2 }}>
        <TextField size="small" label="New address" autoComplete="off" placeholder="like porch.love" sx={{ minWidth: 260 }} value={hostDraft} onChange={event => setHostDraft(event.target.value)} />
        <Button type="submit" variant="contained" disabled={moving || operation.busy || typeof actions?.changeAddress !== 'function'}>Register this address</Button>
      </Box>
      {moving && <Box sx={{ ...rows, mt: 2 }}>
        <LanternLoader size={20} label="Checking the new address" />
        <Typography color="text.secondary">Checking the new address, then redirecting your browser there…</Typography>
      </Box>}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>The hub checks the new address first. If it cannot be reached, or belongs to some other hub, nothing changes and the refusal says which.</Typography>
    </CardContent></Card>
    </div>
    <div role="tabpanel" id="owner-tabpanel-activity" aria-labelledby="owner-tab-activity" hidden={tab !== 'activity'}>
    <RecentActivity audit={available(data, 'audit') ? data?.audit || [] : null} actions={actions} members={members} />
    </div>
    {/* PORCH-159: the device-link member choice rides the standard add-user
        picker (single); the confirm lands in the same link dialog as before. */}
    <AddUserPicker
      open={linkPickOpen}
      onClose={() => setLinkPickOpen(false)}
      title="Send device link to…"
      subtitle="Device links work once, for the member they were made for. Pick the member by name."
      confirmLabel="Continue"
      single
      loadCandidates={(q) => {
        // The picker searches the same directory the members card renders;
        // a hub the actor cannot read degrades to the roster rows in hand.
        if (typeof actions?.mentionCandidates !== 'function') return Promise.resolve({ candidates: (members || []).filter((person) => person.state === 'active') });
        return actions.mentionCandidates(q).then((result) => ({
          candidates: (Array.isArray(result?.candidates) ? result.candidates : []),
        }));
      }}
      onConfirm={(rows) => {
        const chosenRow = rows[0];
        const linkTarget = chosenRow?.did ? (members || []).find((person) => person.did === chosenRow.did) : null;
        setLinkPickOpen(false);
        if (linkTarget) setLinking(linkTarget);
      }}
    />
    {/* PORCH-159: the identity reveal dialog — the DID renders here and
        nowhere else on any member-facing surface. */}
    <Dialog open={Boolean(revealed)} onClose={() => { setRevealed(null); setRevealError(''); }} fullWidth maxWidth="xs">
      <DialogTitle>{revealed?.name || 'This member'}'s identity</DialogTitle>
      <DialogContent>
        <Typography sx={{ wordBreak: 'break-all' }}>{revealed?.did}</Typography>
        {revealError && <Alert severity="warning" sx={{ mt: 2 }}>{revealError}</Alert>}
        {!revealError && <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>Revealed to you just now — this ask is recorded in the hub's activity log.</Typography>}
      </DialogContent>
      <DialogActions><Button variant="contained" onClick={() => { setRevealed(null); setRevealError(''); }}>Done</Button></DialogActions>
    </Dialog>
    <Dialog open={Boolean(linking)} onClose={() => { setLinking(null); setIssuedDeviceLink(''); }} fullWidth maxWidth="xs">
      <DialogTitle>Send a device link to {linking?.name || 'this member'}?</DialogTitle>
      <DialogContent><Typography>The link works once, for 24 hours, and only for this member's place on {networkName(data)} — it never creates a new identity. Share it in a family chat like any other link.</Typography>
        {issuedDeviceLink && <Alert severity="info" sx={{ mt: 2 }}><Typography>Send this link:</Typography><Typography sx={{ wordBreak: 'break-all' }}>{issuedDeviceLink}</Typography></Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => { setLinking(null); setIssuedDeviceLink(''); }}>Close</Button>
        {!issuedDeviceLink && <Button variant="contained" disabled={operation.busy || !linking?.did} onClick={async () => {
          const result = await operation.run('sendDeviceLink', [linking.did]);
          if (result?.linkUrl) setIssuedDeviceLink(result.linkUrl);
        }}>Make the link</Button>}
      </DialogActions>
    </Dialog>
    <Dialog open={Boolean(removing)} onClose={() => setRemoving(null)} fullWidth maxWidth="xs"><DialogTitle>Remove member access?</DialogTitle>
      {/* PORCH-159: conversations address the member by name, never a DID. */}
      <DialogContent><Typography>This ends {removing?.name || 'this member'}'s membership on {networkName(data)}. It does not remove their identity or their posts.</Typography></DialogContent>
      <DialogActions><Button onClick={() => setRemoving(null)}>Keep member</Button><Button color="error" disabled={operation.busy} onClick={async () => {
        if (await operation.run('revokeMember', [removing], 'Membership removed.')) setRemoving(null);
      }}>Remove access</Button></DialogActions>
    </Dialog>
    {/* Permanent deletion (PORCH-053 ac-4): owner-only, the consequence
        named in plain family language, and the typed member name as the
        second factor — the button stays dead until the name matches. */}
    <Dialog open={Boolean(purging)} onClose={() => { setPurging(null); setPurgeName(''); }} fullWidth maxWidth="xs">
      <DialogTitle>Delete {purging?.name || 'this member'} and their posts?</DialogTitle>
      <DialogContent>
        <Typography>This cannot be undone. Everything {purging?.name || 'this member'} put on {networkName(data)} is deleted for good — their posts, their photos and videos, and every comment they wrote, on every post in the network. Their membership and their devices are removed too.</Typography>
        {/* PORCH-159 DID visibility law: the confirmation shows the name to
            type, never the identifier; when the roster row carries no name
            the surface degrades to the generic member copy. */}
        <Typography sx={{ mt: 1 }}>Type their name to confirm: {purging?.name || ''}</Typography>
        <TextField size="small" fullWidth sx={{ mt: 2 }} autoComplete="off" label="Member's name" value={purgeName} onChange={event => setPurgeName(event.target.value)} />
        <Feedback operation={operation} />
      </DialogContent>
      <DialogActions>
        <Button onClick={() => { setPurging(null); setPurgeName(''); }}>Keep member</Button>
        <Button color="error" variant="contained" disabled={operation.busy || !purging?.name || purgeName.trim().toLowerCase() !== String(purging.name).trim().toLowerCase()} onClick={async () => {
          if (await operation.run('purgeMember', [purging, purgeName], 'Member and posts deleted.')) { setPurging(null); setPurgeName(''); }
        }}>Delete for good</Button>
      </DialogActions>
    </Dialog>
    <Dialog open={inviteOpen} onClose={() => { setInviteOpen(false); setIssued(''); }} fullWidth maxWidth="xs">
      <DialogTitle>Make a join link</DialogTitle>
      <DialogContent>{!issued ? <Typography>
          One link, one new member of {networkName(data)}. You send it to the family member joining — it is never for you: you became a member when you created the network. Anyone holding the link becomes a member; you can withdraw it at any time.
      </Typography>
      : <>
          <Typography gutterBottom>Send this link to the family member joining {networkName(data)}:</Typography>
          <Typography sx={{ wordBreak: 'break-all' }}>{issued}</Typography>
      </>}</DialogContent>
      <DialogActions>
        <Button onClick={() => { setInviteOpen(false); setIssued(''); }}>{issued ? 'Done' : 'Cancel'}</Button>
        {!issued && <Button variant="contained" disabled={operation.busy} onClick={makeJoinLink}>Make the link</Button>}
      </DialogActions>
    </Dialog>
  </Box>;
}
