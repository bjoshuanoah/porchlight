import React, { useState } from "react";
import { Alert, Box, Button, FormControl, FormControlLabel, InputLabel, MenuItem, Paper, Select, Stack, Switch, TextField, Typography } from "@mui/material";
import { quotaUsageLine, quotaByteValue, localNetworkStateLine } from "./agent-workspace.js";

/**
 * PORCH-274 (the merged per-member governance roster): the row's
 * governance columns ride the merged projection — workspace quota and
 * usage against it, and the local-network access state — beside the
 * member, agent, profile, and migration columns. Governance is
 * per-member regardless of agent state: the columns render real values
 * for agentless members while the agent columns keep the explained
 * empty-state law. The quota edit and the grant flip write through the
 * workspace quota path and the grant-document path — the roster is the
 * rendering home, never a second control path. Numbers and state only:
 * no member file contents or context content render anywhere here.
 */

const surface = { p: 2, mb: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" };

/**
 * PORCH-283: the owner context-controls of record. The per-part
 * projection renders the platform's caps table of record (the module's
 * single source — same ids, same labels, same platform defaults); the
 * writes carry the caps-table numbers only and land audited, owner-
 * scoped, and live from the profile's next turn.
 */
export const DEFAULT_CONTEXT_BUDGET = 32000;
export const CONTEXT_PARTS = [
  { id: "identity", label: "Identity & standing context", defaultValue: 1500 },
  { id: "soul", label: "Agent personality", defaultValue: 500 },
  { id: "profile", label: "User profile", defaultValue: 500 },
  { id: "importantInfo", label: "Important info", defaultValue: 500 },
  { id: "summaries", label: "Topic summaries", defaultValue: 5000 },
  { id: "backbone", label: "Todos & goals", defaultValue: 400 },
  { id: "skills", label: "Skills & tools", defaultValue: 400 },
  { id: "window", label: "Active conversation window", defaultValue: null },
  { id: "activeMessage", label: "Active message", defaultValue: null },
];

function migrationStateCopy(state) {
  if (state?.state === "migrated") {
    // PORCH-282: the row's one-line family-language state of record — the
    // what-landed composition and the flagged ledger render only inside
    // the migration view behind the "Migration info" affordance.
    return `Migrated${state.sourceRuntime ? ` from ${state.sourceRuntime}` : ""}`;
  }
  if (state?.state === "running") {
    // PORCH-287: the in-flight truth of record — the row of record is a
    // run in progress, and it never reads as landed while it works.
    return state.startedAt ? `Migration in progress — started ${String(state.startedAt).slice(0, 10)}` : "Migration in progress";
  }
  if (state?.state === "failed") return `Migration failed: ${state.reason}`;
  return "Not migrated yet";
}

/**
 * PORCH-283: the owner's context controls of record — simple mode carries
 * the per-profile budget field alone (default 32,000, Brian-pinned);
 * advanced mode renders the per-part allotments editor over the nine
 * assembled parts, every field pre-filled with the profile's stored
 * allotment or the platform default of record. The writes land audited,
 * owner-scoped, and apply from this profile's next turn with no restart;
 * they carry the caps-table numbers ONLY (the numbers the owner sets —
 * never a member's context content).
 */
export function ContextControls({ row, busy = false, onSetContextBudget, onSetContextAllotments, initialMode = "simple" }) {
  const [mode, setMode] = useState(initialMode);
  const [budgetDraft, setBudgetDraft] = useState("");
  const [budgetError, setBudgetError] = useState("");
  const [allotmentDrafts, setAllotmentDrafts] = useState({});
  const [allotmentError, setAllotmentError] = useState({});
  const storedAllotments = row.contextAllotments ?? {};
  // Brian's live correction of record (Dec 19, 2026): the control reads the
  // PROFILE's own stored state. The budget field renders the member agent
  // entity of record's ACTUAL budget (the write-only draft that displayed
  // only the default retires); 32,000 is the default of record, never a
  // cap on the field.
  const storedBudget = typeof row.contextBudget === "number" && Number.isFinite(row.contextBudget) && row.contextBudget >= 1 ? row.contextBudget : null;
  const budgetShown = budgetDraft !== "" ? budgetDraft : storedBudget != null ? String(storedBudget) : "";
  const budgetUnchanged = budgetDraft.trim().length > 0 && Number(budgetDraft) === storedBudget;
  const allotmentDraftOf = (part) => {
    if (allotmentDrafts[part.id] !== undefined) return allotmentDrafts[part.id];
    return storedAllotments[part.id] ?? (part.defaultValue == null ? "" : String(part.defaultValue));
  };
  const setAllotmentDraft = (partId, value) => {
    setAllotmentDrafts((current) => ({ ...current, [partId]: value }));
    setAllotmentError((current) => ({ ...current, [partId]: "" }));
  };
  const commitBudget = (value) => {
    const trimmed = String(value ?? "").trim();
    if (trimmed.length === 0 || !/^\d+$/.test(trimmed) || Number(trimmed) < 1) {
      setBudgetError("The context budget is a whole number of tokens (1 or more).");
      return;
    }
    setBudgetError("");
    setBudgetDraft("");
    onSetContextBudget?.(row, Number(trimmed));
  };
  const commitAllotments = () => {
    const table = {};
    for (const part of CONTEXT_PARTS) {
      const raw = String(allotmentDraftOf(part) ?? "").trim();
      if (raw.length === 0) {
        table[part.id] = null;
        continue;
      }
      if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        setAllotmentError((current) => ({ ...current, [part.id]: `The “${part.label}” allotment is a whole number of tokens, or empty to ride the platform default.` }));
        return;
      }
      table[part.id] = Number(raw);
    }
    setAllotmentError({});
    setAllotmentDrafts({});
    onSetContextAllotments?.(row, table);
  };
  return (
    <Box data-testid="context-controls" sx={{ mt: 0.75 }}>
      <Stack direction={{ xs: "column", md: "row" }} spacing={1} alignItems={{ md: "center" }}>
        <Typography variant="body2" color="text.secondary" sx={{ minWidth: { md: 220 }, flex: 1 }}>
          Context controls: set how much context this profile's agent composes per turn. Simple carries one budget; advanced sets an allotment per part.
        </Typography>
        <Button size="small" data-testid="context-mode-toggle" disabled={busy}
          onClick={() => setMode((current) => (current === "simple" ? "advanced" : "simple"))}>
          {mode === "simple" ? "Advanced mode" : "Simple mode"}
        </Button>
      </Stack>
      {mode === "simple" ? (
        <Stack direction={{ xs: "column", md: "row" }} spacing={1} alignItems={{ md: "center" }} sx={{ mt: 0.75 }}>
          <Typography variant="body2" color="text.secondary" data-testid="context-budget-current" sx={{ minWidth: { md: 220 }, flex: 1 }}>
            Budget: {storedBudget != null ? `${storedBudget.toLocaleString("en")} tokens` : "32,000 tokens (the platform default — unset)"}
          </Typography>
          <TextField size="small" data-testid="context-budget-input" label="Context budget (tokens)"
            placeholder="32,000 (default)"
            value={budgetShown}
            onChange={(event) => setBudgetDraft(event.target.value)} />
          <Button variant="outlined" size="small" data-testid="context-budget-save" disabled={busy || typeof onSetContextBudget !== "function" || budgetDraft.trim().length === 0 || budgetUnchanged}
            onClick={() => commitBudget(budgetDraft)}>Save budget</Button>
          <Button size="small" data-testid="context-budget-reset" disabled={busy || typeof onSetContextBudget !== "function" || row.contextBudget == null || row.contextBudget === DEFAULT_CONTEXT_BUDGET}
            onClick={() => { setBudgetDraft(""); onSetContextBudget?.(row, DEFAULT_CONTEXT_BUDGET); }}>Reset to 32,000</Button>
        </Stack>
      ) : (
        <Box data-testid="context-allotments-editor" sx={{ mt: 0.75 }}>
          <Stack spacing={0.75}>
            {CONTEXT_PARTS.map((part) => (
              <Stack key={part.id} direction={{ xs: "column", md: "row" }} spacing={1} alignItems={{ md: "center" }}>
                <Typography variant="body2" color="text.secondary" sx={{ minWidth: { md: 220 }, flex: 1 }}>{part.label}</Typography>
                <TextField size="small" data-testid={`context-allotment-${part.id}`}
                  label={`${part.label} (tokens)`}
                  placeholder={part.defaultValue == null ? "No limit" : `${part.defaultValue.toLocaleString("en")} (default)`}
                  value={allotmentDraftOf(part)}
                  onChange={(event) => setAllotmentDraft(part.id, event.target.value)}
                  sx={{ minWidth: 240 }} />
              </Stack>
            ))}
          </Stack>
          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
            <Button variant="outlined" size="small" data-testid="context-allotments-save" disabled={busy || typeof onSetContextAllotments !== "function"}
              onClick={commitAllotments}>Save allotments</Button>
            <Typography variant="body2" color="text.secondary" sx={{ alignSelf: "center" }}>
              An empty field rides the platform default; the allotments govern composition only — stored material is never cut to fit.
            </Typography>
          </Stack>
        </Box>
      )}
      {budgetError && <Alert severity="warning" sx={{ mt: 1 }}>{budgetError}</Alert>}
      {Object.entries(allotmentError).filter(([, message]) => message).map(([partId, message]) => (
        <Alert key={partId} severity="warning" sx={{ mt: 1 }}>{message}</Alert>
      ))}
    </Box>
  );
}

/**
 * PORCH-306: the Lux attribution line of record — the acting owner's name
 * and the change date in plain family language (the roster's own date-slice
 * convention; no DID, no token, no owner-chain vocabulary renders).
 */
function luxAttribution(entry) {
  if (!entry?.updatedByName) return null;
  return `Last changed by ${entry.updatedByName}${entry.updatedAt ? ` on ${String(entry.updatedAt).slice(0, 10)}` : ""}.`;
}

/** Owner-only roster projection and its per-agent actions. IDs stay in state and request paths; family copy renders names only. */
export function OwnerAgentRoster({ rows = [], profiles = [], error = "", migrationErrors = {}, busy = false, luxGlobal = null, onRefresh, onCreate, onAssign, onRename, onMigrate, onViewMigration, onSetQuota, onSetLocalNetwork, onSetContextBudget, onSetContextAllotments, onSetLuxGlobal, onSetLuxMember }) {
  const [names, setNames] = useState({});
  const [selected, setSelected] = useState({});
  const [quotas, setQuotas] = useState({});
  const [quotaErrors, setQuotaErrors] = useState({});
  return (
    <Paper elevation={0} sx={surface}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
        <Typography variant="h6" sx={{ flex: 1 }}>Personal agents</Typography>
        <Button size="small" onClick={onRefresh} disabled={busy}>Refresh</Button>
      </Stack>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1.5 }}>
        Every member rides one row here: their agent (name, running profile, migration state) and their governance — the storage quota and usage against it, their local-network access state, and their Lux switch. Governance writes ride the hub's own paths directly from the row.
      </Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1.5 }}>
        Zip the member's entire nanobot, hermes, or openclaw workspace folder and drop it here. Either zip the folder itself or zip everything inside it; both layouts are accepted. The zip is used once and is not retained.
      </Typography>
      {/* PORCH-306: the household Lux toggle of record — the roster payload's
          top-level `global` state, the one owner act for the whole
          household, with its attribution line. It rides the top of the item
          (the Lux & AI settings' first family). */}
      <Box data-testid="lux-global" sx={{ p: 1.5, mb: 1.5, border: "1px solid", borderColor: "var(--porch-border)", borderRadius: 2, bgcolor: "var(--porch-surface)" }}>
        <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 1, md: 2 }} alignItems={{ md: "center" }}>
          <Typography variant="body1" sx={{ fontWeight: 600 }}>Lux</Typography>
          <Typography variant="body2" color="text.secondary" data-testid="lux-global-state" sx={{ minWidth: { md: 260 }, flex: 1 }}>
            {luxGlobal == null
              ? "The household Lux state is not available yet."
              : luxGlobal.enabled === true
                ? "Lux is on for the whole household."
                : "Lux is off for the whole household."}
          </Typography>
          <FormControlLabel
            control={<Switch data-testid="lux-global-switch"
              checked={luxGlobal?.enabled === true}
              disabled={busy || luxGlobal == null || typeof onSetLuxGlobal !== "function"}
              onChange={(_event, checked) => onSetLuxGlobal?.(checked)} />}
            label={luxGlobal?.enabled === true ? "On" : "Off"} />
        </Stack>
        {luxGlobal?.updatedByName && (
          <Typography variant="body2" color="text.secondary" data-testid="lux-global-attribution" sx={{ mt: 0.5 }}>
            {luxAttribution(luxGlobal)}
          </Typography>
        )}
      </Box>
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
                <Stack direction="row" spacing={1} alignItems="baseline" sx={{ flexWrap: "wrap", rowGap: 0.5 }}>
                  <Typography variant="body2" color="text.secondary">
                    {migrationStateCopy(row.migrationState)}
                  </Typography>
                  {(["migrated", "failed", "running"].includes(row.migrationState?.state)) && (
                    <Button
                      color="inherit"
                      size="small"
                      disabled={busy || typeof onViewMigration !== "function"}
                      data-testid="migration-info-open"
                      onClick={() => onViewMigration(row)}
                      sx={{ p: 0, minWidth: 0, textTransform: "none", fontWeight: 600, fontSize: "0.875rem", lineHeight: 1.43, color: "primary.main" }}
                    >
                      Migration info
                    </Button>
                  )}
                </Stack>
              </Box>
            </Stack>
            {migrationErrors[row.memberId] && (
              <Alert severity="warning" sx={{ mt: 1 }}>
                {migrationErrors[row.memberId]} Choose the zip again with Retry migration.
              </Alert>
            )}
            {(() => {
              // The merged governance columns (PORCH-274): quota + usage
              // numbers and the grant state render for every member —
              // agentless members included — beside the agent columns.
              const usageRow = { usedBytes: row.workspaceUsage, quotaBytes: row.workspaceQuota };
              const grant = row.localNetwork ?? { granted: false };
              const granted = grant.granted === true;
              const commit = (value) => {
                const parsed = quotaByteValue(value);
                if (parsed === undefined) {
                  setQuotaErrors((current) => ({ ...current, [row.memberId]: "A storage quota is a positive number of bytes (or clear it)." }));
                  return;
                }
                setQuotaErrors((current) => ({ ...current, [row.memberId]: "" }));
                setQuotas((current) => ({ ...current, [row.memberId]: "" }));
                onSetQuota?.(row, parsed);
              };
              const draftQuota = quotas[row.memberId] ?? "";
              const quotaError = quotaErrors[row.memberId] ?? "";
              return (
                <Box data-testid="governance-columns" sx={{ mt: 1 }}>
                  <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 1, md: 2 }} alignItems={{ md: "center" }}>
                    <Typography variant="body2" color="text.secondary" data-testid="governance-usage" sx={{ minWidth: { md: 220 }, flex: 1 }}>
                      {row.workspaceUsage == null
                        ? "Workspace storage is not set up on this hub yet."
                        : quotaUsageLine(usageRow)}
                    </Typography>
                    <TextField size="small" data-testid="workspace-quota-input" label="Storage quota (bytes)"
                      placeholder={row.workspaceQuota != null ? String(row.workspaceQuota) : "No quota"}
                      value={draftQuota}
                      onChange={(event) => {
                        setQuotas((current) => ({ ...current, [row.memberId]: event.target.value }));
                        setQuotaErrors((current) => ({ ...current, [row.memberId]: "" }));
                      }} />
                    <Button variant="outlined" size="small" data-testid="workspace-quota-save" disabled={busy || typeof onSetQuota !== "function" || draftQuota.trim().length === 0}
                      onClick={() => commit(draftQuota)}>Save</Button>
                    <Button size="small" data-testid="workspace-quota-clear" disabled={busy || typeof onSetQuota !== "function" || row.workspaceQuota == null}
                      onClick={() => { setQuotas((current) => ({ ...current, [row.memberId]: "" })); onSetQuota?.(row, null); }}>Clear</Button>
                  </Stack>
                  <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 1, md: 2 }} alignItems={{ md: "center" }} sx={{ mt: 0.75 }}>
                    <Typography variant="body2" color="text.secondary" data-testid="local-network-state" sx={{ minWidth: { md: 220 }, flex: 1 }}>
                      {localNetworkStateLine(row)}
                    </Typography>
                    {!granted && (
                      <Button variant="outlined" size="small" data-testid="local-network-grant" disabled={busy || typeof onSetLocalNetwork !== "function"}
                        onClick={() => onSetLocalNetwork?.(row, true)}>Grant local network access</Button>
                    )}
                    {granted && (
                      <Button size="small" data-testid="local-network-revoke" disabled={busy || typeof onSetLocalNetwork !== "function"}
                        onClick={() => onSetLocalNetwork?.(row, false)}>Revoke</Button>
                    )}
                  </Stack>
                  {quotaError && <Alert severity="warning" sx={{ mt: 1 }}>{quotaError}</Alert>}
                </Box>
              );
            })()}
            {/* PORCH-306: the row's Lux enablement column — the owner's
                per-member state (`row.lux.enabled`) with its attribution,
                the composed/self layer facts rendered as the secondary
                plain facts. The toggle rides the ONE member lux write. */}
            <Box data-testid="row-lux" sx={{ mt: 0.75 }}>
              <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 1, md: 2 }} alignItems={{ md: "center" }}>
                <Typography variant="body2" color="text.secondary" data-testid="row-lux-state" sx={{ minWidth: { md: 220 }, flex: 1 }}>
                  {!row.lux
                    ? `${row.memberName ?? "This member"}'s Lux state is not available yet.`
                    : `Lux for this member: ${row.lux.enabled === true ? "on" : "off"}`}
                </Typography>
                {row.lux && (
                  <Button variant="outlined" size="small" data-testid="lux-member-toggle"
                    disabled={busy || typeof onSetLuxMember !== "function"}
                    onClick={() => onSetLuxMember?.(row, row.lux.enabled !== true)}>
                    {row.lux.enabled === true ? "Turn Lux off" : "Turn Lux on"}
                  </Button>
                )}
              </Stack>
              {row.lux && (
                <Typography variant="body2" color="text.secondary" data-testid="row-lux-layers" sx={{ mt: 0.5 }}>
                  What {row.memberName ?? "the member"} sees right now: {row.lux.composed === true ? "Lux is on for them." : "Lux is off for them right now."} Their own switch: {row.lux.self === true ? "on" : "off"}.
                </Typography>
              )}
              {row.lux && luxAttribution(row.lux) && (
                <Typography variant="body2" color="text.secondary" data-testid="row-lux-attribution" sx={{ mt: 0.25 }}>
                  {luxAttribution(row.lux)}
                </Typography>
              )}
            </Box>
            {row.agentId && (
              <ContextControls row={row} busy={busy} onSetContextBudget={onSetContextBudget} onSetContextAllotments={onSetContextAllotments} />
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
                    the view. PORCH-287: a run in flight reads as one —
                    the button opens the wizard watching the live run,
                    never a second import over it. */}
                {row.migrationState?.state === "running" ? "View the running migration" : row.migrationState?.state === "failed" ? "Retry migration" : "Migrate workspace"}
              </Button>
            </Stack>
          </Box>
        );
      })}
    </Paper>
  );
}

export default OwnerAgentRoster;
