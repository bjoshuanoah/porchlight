// PORCH-344 — device recovery: the one owned family for a device returning
// after its hub's address moved. Two device states, two paths (Brian,
// January 2027):
//  - keyed-but-stranded (the registered device key is intact): RE-HOME — the
//    signature-verified address re-key in place. Registration, sessions, and
//    history survive; nothing is minted.
//  - genuinely lost stored credential: the fresh device link — the
//    lost-key path — a fresh credential bound to the unchanged identity.
// The stranded device's rendered surface is the recovery entry, never the
// join or signup flow; the flow asks the member nothing the hub cannot
// verify (no identity creation, no transcription beyond the delivered
// link), and copy carries zero DID, credential, or token strings.
// Presentational only: the browser-local vault and stored-state re-keys
// ride the main actions (reHomeBindings, rehomeDevice, mintRehomeLink);
// this file owns no storage or transport logic.
import React, { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, List, ListItem, ListItemText,
  Paper, TextField, Typography,
} from '@mui/material';
import { LanternLoader } from './lantern.jsx';
import { rehomeTokenFromInput } from './frontdoor.js';

/** Stranded-device surface: the recovery entry (re-home), never join. */
export function ReHomeScreen({ token, actions, navigate, seedBindings = null }) {
  const [bindings, setBindings] = useState(seedBindings); // null = still reading the device's own vault
  const [pastedToken, setPastedToken] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');
  const linkToken = token || rehomeTokenFromInput(pastedToken);

  useEffect(() => {
    if (typeof actions?.reHomeBindings !== 'function') {
      setBindings([]);
      return undefined;
    }
    let alive = true;
    void (async () => {
      try {
        const rows = await actions.reHomeBindings();
        if (alive) setBindings(rows);
      } catch {
        if (alive) setBindings([]);
      }
    })();
    return () => { alive = false; };
  }, []);

  async function rehome(binding) {
    setBusyId(`${binding.did}:${binding.deviceId}`);
    setError('');
    try {
      await actions.rehomeDevice({ ...binding, token: linkToken });
      // The action owns the completion target: the re-keyed connection row
      // opens its identity (or the front state, when the device is signed
      // out) and navigation follows.
    } catch (cause) {
      setError(cause?.body?.error || cause?.message || 'The family server could not complete the move. No change was made.');
    } finally {
      setBusyId(null);
    }
  }

  return <Box sx={{ maxWidth: 540, mx: 'auto' }}>
    <Box sx={{ mb: 2 }}>
      <Typography variant="h5" gutterBottom>Bring this device home</Typography>
      <Typography color="text.secondary">
        Your family's address changed, or the address this device saved no longer answers.
        Re-home this device with the one-time link your owner or a working device shares —
        everything on your family's server arrives untouched.
      </Typography>
    </Box>
    {!token && (
      <Paper sx={{ p: 3, mb: 2 }}>
        <TextField
          label="The re-home link"
          value={pastedToken}
          onChange={(event) => setPastedToken(event.target.value)}
          autoComplete="off"
          fullWidth
          helperText="Paste the link your family owner or a working device shares."
        />
      </Paper>
    )}
    <Paper sx={{ p: 3 }}>
      {bindings === null && <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
        <LanternLoader size={18} label="Reading saved registrations" />
        <Typography color="text.secondary">Reading this device's saved registrations…</Typography>
      </Box>}
      {bindings !== null && bindings.length === 0 && <Typography color="text.secondary">
        This device holds no saved registration here. If it lost its saved copy, your family
        owner can send you a device link instead.
      </Typography>}
      {linkToken && bindings !== null && bindings.length > 0 && <>
        <Alert severity="info" sx={{ mb: 2 }} icon={false}>This link works once, for the device it was made for.</Alert>
        <List dense disablePadding>
          {bindings.map((binding) => <ListItem
            key={`${binding.origin}:${binding.did}:${binding.deviceId}`}
            divider
            disableGutters
            sx={{ gap: 1, flexWrap: 'wrap' }}>
            <ListItemText
              primary={binding.name || 'Saved device'}
              secondary="Saved on this device · opens here once re-homed"
            />
            <Button
              variant="contained"
              size="small"
              disabled={busyId !== null}
              onClick={() => void rehome(binding)}
            >{busyId !== null ? 'Moving…' : 'Re-home here'}</Button>
          </ListItem>)}
        </List>
      </>}
      {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      {!linkToken && bindings !== null && bindings.length > 0 && <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        Paste the one-time link above — it carries your family's current address.
      </Typography>}
    </Paper>
  </Box>;
}

/**
 * The console's recovery family (owner surface): the re-home list over live
 * registrations — one link per registration, minted on demand, audited at
 * mint — beside the fresh-bind path named as the lost-key path, which is
 * never the default affordance of a healthy keyed device. A hub with no
 * registrations renders the honest zero state. A device whose credential is
 * gone re-pairs through the fresh device link; its old registration stays
 * visible and revocable from the member's own devices view.
 */
export function ReHomeListCard({ data, members = null, actions, onFreshBind = null, sx = null }) {
  const [minted, setMinted] = useState(null); // { registrationId, linkUrl, token }
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');
  const available = typeof actions?.mintRehomeLink === 'function';
  const devices = data?.availability?.allDevices === false
    ? null
    : Array.isArray(data?.allDevices) ? data.allDevices : null;
  const live = (devices ?? []).filter((device) => device.status === 'active');
  const nameOf = (did) => (Array.isArray(members) ? members.find((entry) => entry?.did === did)?.name : null) || 'A family member';

  async function mint(registrationId) {
    setBusyId(registrationId);
    setError('');
    try {
      const result = await actions.mintRehomeLink(registrationId);
      setMinted(result);
    } catch (cause) {
      setError(cause?.body?.error || cause?.message || 'The hub could not make that link. No change was made.');
    } finally {
      setBusyId(null);
    }
  }

  return <Card sx={sx}><CardContent>
    <Typography variant="h6" gutterBottom>Device recovery</Typography>
    <Typography color="text.secondary" sx={{ mb: 1 }}>
      A device that holds its own saved registration re-homes onto this hub's address with
      a one-time link — one per device, made here on demand.
    </Typography>
    {devices === null ? <Typography color="text.secondary">The device list is not available from this hub.</Typography>
      : live.length === 0 ? <Typography color="text.secondary">No devices are registered here yet.</Typography>
        : <List dense disablePadding>{live.map((device) => {
          const id = device._id || device.registrationId;
          return <ListItem key={id} divider disableGutters sx={{ gap: 1, flexWrap: 'wrap' }}>
            <ListItemText
              primary={nameOf(device.did)}
              secondary={[device.label, typeof device.createdAt === 'string' ? `Added ${device.createdAt}` : null].filter(Boolean).join(' · ')}
            />
            {available && <Button
              size="small"
              variant="outlined"
              disabled={busyId !== null}
              onClick={() => void mint(id)}
            >{busyId === id ? 'Making…' : 'Make re-home link'}</Button>}
          </ListItem>;
        })}</List>}
    {minted?.registrationId && <Alert severity="info" sx={{ mt: 2 }}>
      <Typography>Open this link on the stranded device — it carries this hub's current address:</Typography>
      <Typography sx={{ wordBreak: 'break-all' }}>{minted.linkUrl}</Typography>
    </Alert>}
    {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
    {/* The lost-key path renders named, never as the default affordance of a
        healthy keyed device: it serves a device whose registered credential
        is gone (fresh device link, new credential, unchanged identity). */}
    {typeof onFreshBind === 'function' && <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
      A device that lost its saved registration re-pairs instead: send a device link — the
      lost-key path. The stale registration stays on the member's devices list and can be
      removed there.
    </Typography>}
  </CardContent></Card>;
}
