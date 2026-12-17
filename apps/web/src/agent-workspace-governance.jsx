// PORCH-190: the owner's per-member workspace governance — the numbers
// panel beside the agent roster (the AI settings item renders the roster;
// this rides the SAME item, the ruled settings-shell pattern). Each
// member row: the member's name, their usage against quota, and the
// quota edit (a positive byte number or a clear); PORCH-252 adds the
// per-member local-network access toggle beside the workspace governance
// (the owner-managed grant class of record, default off for every
// member). Numbers and state only — file contents stay member-side; no
// workspace browsing exists owner-side.
import React, { useState } from "react";
import { Alert, Box, Button, Paper, Stack, TextField, Typography } from "@mui/material";
import { quotaUsageLine, quotaByteValue } from "./agent-workspace.js";

const surface = { p: 2, mb: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" };

/** The local-network grant line of record for one member row: plain
 * language naming the state and its attribution (resolved names, never
 * DIDs); an unset grant says the default plainly. */
export function localNetworkStateLine(row) {
  const grant = row?.localNetwork ?? null;
  if (grant?.granted) {
    return grant.updatedByName
      ? `Granted${grant.updatedAt ? ` — by ${grant.updatedByName}${grant.updatedAt ? `, ${new Date(grant.updatedAt).toLocaleString()}` : ""}` : ""}`
      : "Granted";
  }
  return "Off — the default; local addresses refuse for this member's agent until the owner grants access.";
}

/** One member's governance row: usage against quota plus the quota edit —
 * Save commits a positive byte quota, Clear removes it (the hub's null) —
 * and the PORCH-252 local-network access control (grant / revoke, one
 * write each, owner-attributed). */
function QuotaRow({ row, busy, onSetQuota, onSetLocalNetwork }) {
  const [draft, setDraft] = useState("");
  const [rowError, setRowError] = useState("");
  const commit = (value) => {
    const parsed = quotaByteValue(value);
    if (parsed === undefined) {
      setRowError("A storage quota is a positive number of bytes (or clear it).");
      return;
    }
    setRowError("");
    onSetQuota?.(row, parsed);
  };
  const granted = row.localNetwork?.granted === true;
  return (
    <Box key={row.memberId} data-testid="workspace-governance-row" sx={{ py: 1.5, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}>
      <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 1, md: 2 }} alignItems={{ md: "center" }}>
        <Box sx={{ minWidth: { md: 220 }, flex: 1 }}>
          <Typography variant="body1" sx={{ fontWeight: 600 }}>{row.memberName || "Member"}</Typography>
          <Typography variant="body2" color="text.secondary" data-testid="workspace-usage">
            {quotaUsageLine(row)}
          </Typography>
        </Box>
        <TextField size="small" data-testid="workspace-quota-input" label="Storage quota (bytes)"
          placeholder={row.quotaBytes != null ? String(row.quotaBytes) : "No quota"}
          value={draft} onChange={(event) => { setDraft(event.target.value); setRowError(""); }} />
        <Button variant="outlined" data-testid="workspace-quota-save" disabled={busy || draft.trim().length === 0}
          onClick={() => commit(draft)}>Save</Button>
        <Button data-testid="workspace-quota-clear" disabled={busy || row.quotaBytes == null}
          onClick={() => { setDraft(""); onSetQuota?.(row, null); }}>Clear</Button>
      </Stack>
      <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 1, md: 2 }} alignItems={{ md: "center" }} sx={{ mt: 1 }}>
        <Box sx={{ flex: 1 }}>
          <Typography variant="body2" color="text.secondary" data-testid="local-network-state">
            {localNetworkStateLine(row)}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} alignItems="center">
          {!granted && (
            <Button variant="outlined" size="small" data-testid="local-network-grant" disabled={busy}
              onClick={() => { setRowError(""); onSetLocalNetwork?.(row, true); }}>Grant local network access</Button>
          )}
          {granted && (
            <Button size="small" data-testid="local-network-revoke" disabled={busy}
              onClick={() => { setRowError(""); onSetLocalNetwork?.(row, false); }}>Revoke</Button>
          )}
        </Stack>
      </Stack>
      {rowError && <Alert severity="warning" sx={{ mt: 1 }}>{rowError}</Alert>}
    </Box>
  );
}

/** The governance panel of record beside the agent roster. */
export function AgentWorkspaceGovernance({ rows = null, error = "", busy = false, onRefresh = null, onSetQuota = null, onSetLocalNetwork = null }) {
  const list = Array.isArray(rows) ? rows : [];
  return (
    <Paper elevation={0} sx={surface} data-testid="workspace-governance">
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
        <Typography variant="h6" sx={{ flex: 1 }}>Workspace governance</Typography>
        <Button size="small" onClick={onRefresh} disabled={busy}>Refresh</Button>
      </Stack>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1.5 }}>
        Each member's agent workspace storage — usage against the quota you set here. A cleared quota leaves the member's workspace unmetered. Local network access is owner-managed per member: granted members' agents may reach the household's local addresses (including localhost); everyone else's stay refused.
      </Typography>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {!error && list.length === 0 && <Typography color="text.secondary">No family members are available to this owner.</Typography>}
      {list.map((row) => (
        <QuotaRow key={row.memberId} row={row} busy={busy} onSetQuota={onSetQuota} onSetLocalNetwork={onSetLocalNetwork} />
      ))}
    </Paper>
  );
}

export default AgentWorkspaceGovernance;
