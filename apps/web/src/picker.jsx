// PORCH-159: the standard add-user picker — the ONE shared component every
// membership surface rides (the Nov 28 ruling's identity interaction law):
// name-search over the hub's known identities, multi-select, confirm. The
// add path resolves names to identities hub-side — the surface renders and
// collects names; the DID rides the write payload of the adopting surface
// and never renders anywhere in this component.
import React, { useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, FormControl, InputLabel, LinearProgress, List,
  ListItemButton, ListItemText, MenuItem, Select, Stack, TextField, Typography,
} from "@mui/material";

const messageOf = (error) => error?.message || error?.body?.error || "That did not work. Please try again.";

/**
 * PORCH-243: the honest delivery-route hint a recipient candidate row
 * renders beside its name — the eligibility law the delivery routing
 * resolves against, per recipient: the configuring member carries "You";
 * a member with an enabled dedicated agent delivers through their agent;
 * a member without one receives the plain notification; an unread state
 * renders nothing (never a manufactured hint). undefined when nothing
 * applies.
 *
 * @param {object} [row] — { did, name?, role?, self?, agentEnabled? }
 * @returns {string | undefined}
 */
export function deliveryRouteNote(row = null) {
	const parts = [];
	if (row?.self === true) parts.push("You");
	if (row?.agentEnabled === true) parts.push("Delivers through their agent");
	else if (row?.agentEnabled === false) parts.push("Receives a plain notification");
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

/**
 * Shared add-user picker.
 *
 * @param {boolean} open — dialog presence.
 * @param {(q: string) => Promise<{candidates?: Array<{did: string, name?: string|null, role?: string}>}>} loadCandidates
 *   the hub name-search the surface already holds (the add path resolves
 *   names to identities hub-side; this component never invents a route).
 * @param {function} [filter] — surface-local reachability trim (e.g. the
 *   group-add pattern drops members already in the group), applied after
 *   the hub's answer.
 * @param {boolean} [single] — one-target mode (device links, one grantee);
 *   default the ruled multi-select.
 * @param {(rows: Array<{did: string, name?: string|null, role?: string}>) => *} onConfirm
 *   receives the chosen rows by name — DID-bearing payloads stay the
 *   surface's concern.
 */
export function AddUserPicker({
  open, onClose, onConfirm, loadCandidates, filter,
  title, subtitle, confirmLabel = "Add", single = false, busy = false, failure = null,
}) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState(null);
  const [picked, setPicked] = useState(() => new Map());
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const tokenRef = useRef(0);

  useEffect(() => {
    if (!open || typeof loadCandidates !== "function") return undefined;
    let current = true;
    setLoading(true);
    setError("");
    tokenRef.current += 1;
    const token = tokenRef.current;
    Promise.resolve()
      .then(() => loadCandidates(query))
      .then((result) => {
        if (!current || token !== tokenRef.current) return;
        const candidates = (Array.isArray(result?.candidates) ? result.candidates : []).filter((row) => row?.did);
        setRows(typeof filter === "function" ? filter(candidates) : candidates);
        setLoading(false);
      })
      .catch((cause) => {
        if (!current || token !== tokenRef.current) return;
        setRows([]);
        setError(messageOf(cause));
        setLoading(false);
      });
    return () => { current = false; };
  }, [open, loadCandidates, filter, query]); // eslint-disable-line react-hooks/exhaustive-deps — one load per open/query

  useEffect(() => {
    // Each open starts from the picker's own resting draft: an empty search,
    // no picks, a clean error.
    if (open) {
      setQuery("");
      setPicked(new Map());
      setError("");
    }
  }, [open]);

  // The roster rides the typing like the mention composer: every keystroke
  // is one hub search for the name being typed; the token above discards any
  // answer a newer keystroke outran.
  const runSearch = (value) => setQuery(value);

  const toggle = (row) => {
    setPicked((current) => {
      if (single) {
        // One-target mode: picking a face replaces the standing choice.
        return current.get(row.did) === row ? new Map() : new Map([[row.did, row]]);
      }
      const next = new Map(current);
      if (next.has(row.did)) next.delete(row.did);
      else next.set(row.did, row);
      return next;
    });
  };

  const chosen = [...picked.values()];
  const confirm = () => { if (!busy) onConfirm(chosen); };

  return <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" aria-label={typeof title === "string" ? title : "Add members"}>
    <DialogTitle>{title ?? "Add members"}</DialogTitle>
    <DialogContent>
      {subtitle && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{subtitle}</Typography>}
      <TextField
        autoFocus fullWidth size="small" label="Search by name" value={query}
        onChange={(event) => runSearch(event.target.value)} sx={{ mb: 1 }}
      />
      {!rows && !error && loading && <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 1 }}><CircularProgress size={16} /><Typography variant="body2" color="text.secondary">Reading the roster</Typography></Stack>}
      {error && <Alert severity="error">{error}</Alert>}
      {failure && <Alert severity="error">{failure}</Alert>}
      {rows && rows.length > 0 && (
        <List dense disablePadding>
          {rows.map((row) => (
            <ListItemButton key={row.did} onClick={() => toggle(row)} selected={picked.has(row.did)}>
              <Checkbox size="small" edge="start" checked={picked.has(row.did)} tabIndex={-1} disableRipple sx={{ p: 0.75 }} />
              <ListItemText
                primary={row.name || "Unnamed member"}
                // PORCH-243: the delivery-route state note derived from the
                // row itself ("You", the agent/plain-route split) — the
                // delivery candidates carry it; mention rows carry nothing
                // and render exactly as before. Never a DID.
                secondary={[row.role === "owner" ? "Owner" : null, row.note ?? deliveryRouteNote(row)].filter(Boolean).join(" · ") || undefined}
              />
            </ListItemButton>
          ))}
        </List>
      )}
      {rows && rows.length === 0 && !loading && !error && (
        <Alert severity="info">No identities match “{query}”.</Alert>
      )}
      {chosen.length > 0 && (
        <Stack direction="row" spacing={0.75} sx={{ mt: 1.5, flexWrap: "wrap", rowGap: 0.75 }} alignItems="center">
          <Typography variant="body2" color="text.secondary">{single ? "Chosen:" : "Adding:"}</Typography>
          {chosen.map((row) => <Chip key={row.did} size="small" label={row.name || "Unnamed member"} onDelete={busy ? undefined : () => toggle(row)} />)}
        </Stack>
      )}
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="contained" disabled={busy || chosen.length === 0} onClick={confirm}>{confirmLabel}</Button>
    </DialogActions>
  </Dialog>;
}

// PORCH-242: the shared channel-destination picker — the ONE enumeration
// surface both delivery editors ride (the jobs drawer's Post-to-channel
// and the Automations builder's "Post where the family can see it").
// Offered options are exactly the destinations the write path can deliver
// to live: the timeline catch-all, the conversations the member is part
// of, and the groups the member holds — nothing else renders as an
// option, ever.

/** @param {object} destinations — { conversations: Array<{id, label}> | null, groups: Array<{id, label}> | null, loading?, error? } — each enumeration is what the member is part of; an empty family offers nothing. */
export function ChannelDestinationPicker({
  destinations = null,
  family = "timeline",
  conversationId = "",
  groupId = "",
  onPick,
  testPrefix = "destination",
}) {
  const conversations = Array.isArray(destinations?.conversations) ? destinations.conversations : [];
  const groups = Array.isArray(destinations?.groups) ? destinations.groups : [];
  const loading = Boolean(destinations?.loading);
  return (
    <Box sx={{ display: "block" }}>
      {loading && <LinearProgress data-testid={`${testPrefix}-destinations-loading`} sx={{ mb: 1 }} />}
      {!loading && destinations?.error && (
        <Alert severity="warning" data-testid={`${testPrefix}-destinations-error`}>
          {destinations.error}
        </Alert>
      )}
      <FormControl fullWidth size="small" sx={{ mt: 0.5 }}>
        <InputLabel id={`${testPrefix}-family-label`}>Where it posts</InputLabel>
        <Select
          labelId={`${testPrefix}-family-label`} data-testid={`${testPrefix}-destination`} label="Where it posts"
          value={family}
          onChange={(event) => onPick({
            family: event.target.value,
            conversationId,
            groupId,
          })}
        >
          <MenuItem value="timeline">The Porchlight timeline</MenuItem>
          {conversations.length > 0 && <MenuItem value="conversation">One conversation</MenuItem>}
          {groups.length > 0 && <MenuItem value="group">One group</MenuItem>}
        </Select>
      </FormControl>
      {family === "conversation" && (
        <FormControl fullWidth size="small" sx={{ mt: 1, display: "block" }} error={conversations.length === 0}>
          <InputLabel id={`${testPrefix}-conversation-label`}>Which conversation</InputLabel>
          <Select
            labelId={`${testPrefix}-conversation-label`} data-testid={`${testPrefix}-conversation`} label="Which conversation"
            value={conversationId}
            onChange={(event) => onPick({ family, conversationId: event.target.value, groupId })}
          >
            {conversations.map((row) => (
              <MenuItem key={row.id} value={row.id}>{row.label || row.id}</MenuItem>
            ))}
          </Select>
          {!conversationId && conversations.length > 0 && (
            <Typography variant="caption" color="text.secondary" data-testid={`${testPrefix}-conversation-hint`}>
              Pick the conversation the job posts into.
            </Typography>
          )}
        </FormControl>
      )}
      {family === "group" && (
        <FormControl fullWidth size="small" sx={{ mt: 1, display: "block" }} error={groups.length === 0}>
          <InputLabel id={`${testPrefix}-group-label`}>Which group</InputLabel>
          <Select
            labelId={`${testPrefix}-group-label`} data-testid={`${testPrefix}-group`} label="Which group"
            value={groupId}
            onChange={(event) => onPick({ family, conversationId, groupId: event.target.value })}
          >
            {groups.map((row) => (
              <MenuItem key={row.id} value={row.id}>{row.label || row.id}</MenuItem>
            ))}
          </Select>
          {!groupId && groups.length > 0 && (
            <Typography variant="caption" color="text.secondary" data-testid={`${testPrefix}-group-hint`}>
              Pick the group the job posts into.
            </Typography>
          )}
        </FormControl>
      )}
    </Box>
  );
}

export default AddUserPicker;
