import React, { useState } from "react";
import { Alert, Box, Button, FormControl, InputLabel, MenuItem, Paper, Select, Stack, TextField, Typography } from "@mui/material";

const surface = { p: 2, mb: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" };

function migrationCopy(state) {
  if (state?.state === "migrated") {
    const counts = state.counts ?? {};
    // PORCH-249: what landed renders with what migrated — the composition
    // counts (persona keys, profile keys, skills) and any unparseable
    // skill flags render plainly on the row, never silently dropped.
    const composition = [
      ...(counts.personaKeys !== undefined ? [`${counts.personaKeys} persona keys`] : []),
      ...(counts.profileKeys !== undefined ? [`${counts.profileKeys} profile keys`] : []),
      ...(counts.skills !== undefined ? [`${counts.skills} skills`] : []),
    ].join(", ");
    const flags = (state.flags ?? []).map((flag) => flag.reason).join(" ");
    return `Migrated${state.sourceRuntime ? ` from ${state.sourceRuntime}` : ""} · ${counts.sessions ?? 0} sessions · ${counts.topics ?? 0} topics · ${counts.entries ?? 0} entries${composition ? ` · ${composition}` : ""}${flags ? ` · ${flags}` : ""}`;
  }
  if (state?.state === "failed") return `Migration failed: ${state.reason} Retry with this member's workspace zip.`;
  return "Not migrated yet";
}

/** Owner-only roster projection and its per-agent actions. IDs stay in state and request paths; family copy renders names only. */
export function OwnerAgentRoster({ rows = [], profiles = [], error = "", migrationErrors = {}, busy = false, onRefresh, onCreate, onAssign, onRename, onMigrate, onViewMigration }) {
  const [names, setNames] = useState({});
  const [selected, setSelected] = useState({});
  return (
    <Paper elevation={0} sx={surface}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
        <Typography variant="h6" sx={{ flex: 1 }}>Personal agents</Typography>
        <Button size="small" onClick={onRefresh} disabled={busy}>Refresh</Button>
      </Stack>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1.5 }}>
        Zip the member's entire nanobot, hermes, or openclaw workspace folder and drop it here. Either zip the folder itself or zip everything inside it; both layouts are accepted. The zip is used once and is not retained.
      </Typography>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {!error && rows.length === 0 && <Typography color="text.secondary">No family members are available to this owner.</Typography>}
      {(rows ?? []).map((row) => {
        const draftName = names[row.memberId] ?? row.agentName ?? "";
        const profileId = selected[row.memberId] ?? "";
        return (
          <Box key={row.memberId} sx={{ py: 1.5, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} data-testid="owner-agent-row">
            <Stack direction={{ xs: "column", md: "row" }} spacing={1.5} alignItems={{ md: "center" }}>
              <Box sx={{ minWidth: { md: 220 }, flex: 1 }}>
                <Typography variant="body1" sx={{ fontWeight: 600 }}>{row.memberName}</Typography>
                {row.agentName
                  ? <Typography variant="body2" color="text.secondary">Agent: {row.agentName}</Typography>
                  : <Alert severity="info" sx={{ mt: 0.75 }}>This member has no agent yet. Create one here so the member can use it.</Alert>}
              </Box>
              <Typography variant="body2" color="text.secondary" sx={{ minWidth: { md: 190 } }}>
                Profile: {row.profileName ?? "Unassigned"}
              </Typography>
              <Box sx={{ minWidth: { md: 230 } }}>
                <Button
                  color="inherit"
                  size="small"
                  disabled={busy || typeof onViewMigration !== "function"}
                  data-testid="migration-state-open"
                  onClick={() => onViewMigration(row)}
                  sx={{
                    p: 0, minWidth: 0, textTransform: "none", fontWeight: 400, fontSize: "0.875rem",
                    lineHeight: 1.43, textAlign: "left", justifyContent: "flex-start", color: "text.secondary",
                    "&:hover": { bgcolor: "transparent", textDecoration: "underline" },
                  }}
                >
                  {migrationCopy(row.migrationState)}
                </Button>
              </Box>
            </Stack>
            {migrationErrors[row.memberId] && (
              <Alert severity="warning" sx={{ mt: 1 }}>
                {migrationErrors[row.memberId]} Choose the zip again with Retry migration.
              </Alert>
            )}
            <Stack direction={{ xs: "column", md: "row" }} spacing={1} sx={{ mt: 1.25 }}>
              <TextField size="small" label={row.agentName ? "Agent name" : "New agent name"} value={draftName}
                onChange={(event) => setNames((current) => ({ ...current, [row.memberId]: event.target.value }))} />
              <Button variant="outlined" disabled={busy || !draftName.trim() || draftName.trim() === row.agentName}
                onClick={() => (row.agentName ? onRename(row, draftName) : onCreate(row, draftName))}>
                {row.agentName ? "Rename agent" : "Create agent"}
              </Button>
              <FormControl size="small" sx={{ minWidth: 220 }}>
                <InputLabel>Running profile</InputLabel>
                <Select label="Running profile" value={profileId} onChange={(event) => setSelected((current) => ({ ...current, [row.memberId]: event.target.value }))}>
                  <MenuItem value=""><em>Choose a profile</em></MenuItem>
                  {(profiles ?? []).map((profile) => <MenuItem key={profile._id} value={profile._id}>{profile.name} · {profile.modelId}</MenuItem>)}
                </Select>
              </FormControl>
              <Button variant="contained" disabled={busy || !profileId || !row.agentId} onClick={() => onAssign(row, profileId)}>Assign profile</Button>
              <Button variant="outlined" disabled={busy || !row.agentId || typeof onMigrate !== "function"} onClick={() => onMigrate(row)} data-testid="migrate-open">
                {/* PORCH-264: the wizard is the migrate action's front door —
                    the staged walk of the ONE existing import run. The
                    direct zip pick still rides the migration view's retry
                    affordance, and the row's migration state still opens
                    the view. */}
                {row.migrationState?.state === "failed" ? "Retry migration" : "Migrate workspace"}
              </Button>
            </Stack>
          </Box>
        );
      })}
    </Paper>
  );
}

export default OwnerAgentRoster;
