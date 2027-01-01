import React, { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Drawer,
  FormControlLabel,
  InputLabel,
  LinearProgress,
  MenuItem,
  Menu,
  Paper,
  Radio,
  RadioGroup,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import { memberStateCopy, providerClassLabel } from "./agent-model.js";
import { quotaUsageLine, quotaBytesFromUnits, effectiveProfileCopy } from "./agent-workspace.js";
import { collectPanelOperations, HOUSEHOLD_SENTINEL, yourAgentLine } from "./agent-settings-model.js";

/**
 * PORCH-333 (the Agents owner-settings redesign): one compact owner surface
 * of record — the household controls strip, the searchable member roster,
 * the your-agent row, and the member side panel. Zero new stores and zero
 * new write paths: every control below composes the standing verticals (the
 * profile-assignments vertical, the lux family, the workspace quota and
 * grant-document seams, the context-budget routes, the rename seam, and the
 * migration wizard + view) — the roster is the rendering home, never a
 * second control path.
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
        setAllotmentError((current) => ({ ...current, [part.id]: `The “${part.label}” allotment is a whole number of tokens, or leave empty for the default.` }));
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
          How much context this agent composes per turn.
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
              An empty field uses the platform default.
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

/** The type-default label of record: wire keys stay hub-side. Pure. */
function defaultTitle(agentType) {
  return agentType === "hub-admin" ? "Hub admin profile" : "Personal agent default";
}

/** The type-default testid stem: wire keys stay hub-side; the DOM names
 * the control family-friendly (schema keys never render, even as ids). */
function defaultTestId(agentType) {
  return agentType === "hub-admin" ? "admin" : "member";
}

/**
 * PORCH-333: one assignment-change control — the profile display name
 * beside a Change affordance whose menu lists the profile store's rows
 * (owners change or clear the assignment through the same control). The
 * write rides the ONE profile-assignments vertical (assign with replace
 * semantics; clear is the standing revoke). Never a D-ID, never a model id
 * alone: the display name is the row's name of record.
 */
function AssignmentControl({ agentType, typeState, profiles, busy, onChange, onClear }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [anchor, setAnchor] = useState(null);
  const assigned = typeState?.state === "assigned";
  const name = assigned ? typeState.profile?.name ?? null : null;
  const reading = typeState == null;
  return (
    <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 0.25, md: 1 }} alignItems={{ xs: "flex-start", md: "center" }}>
      <Typography variant="body2" color="text.secondary" data-testid={`default-${defaultTestId(agentType)}-label`} sx={{ minWidth: { md: 168 } }}>
        {defaultTitle(agentType)}
      </Typography>
      <Typography variant="body1" data-testid={`default-${defaultTestId(agentType)}-name`} sx={{ fontWeight: 600, minWidth: { md: 148 }, flex: 1 }}>
        {reading ? "Reading…" : name ?? "Unassigned"}
      </Typography>
      <Button size="small" data-testid={`default-${defaultTestId(agentType)}-change`} disabled={busy || reading || typeof onChange !== "function"}
        aria-haspopup="menu" aria-expanded={menuOpen}
        onClick={(event) => { setAnchor(event.currentTarget); setMenuOpen(true); }}>
        Change
      </Button>
      <Menu anchorEl={anchor} open={menuOpen} onClose={() => setMenuOpen(false)}
        data-testid={`default-${defaultTestId(agentType)}-menu`}>
        {(profiles ?? []).length === 0 && (
          <MenuItem disabled>No model profiles exist yet — create one in LLM Settings.</MenuItem>
        )}
        {(profiles ?? []).map((profile) => (
          <MenuItem key={profile._id} data-testid={`default-${defaultTestId(agentType)}-option`}
            onClick={() => { setMenuOpen(false); onChange(profile._id); }}>
            {profile.name} · {profile.modelId}
            {!profile.memberSelectable ? " (withheld from members)" : ""}
          </MenuItem>
        ))}
        {assigned && typeof onClear === "function" && [
          <Divider key="divider" />,
          <MenuItem key="clear" data-testid={`default-${defaultTestId(agentType)}-clear`}
            onClick={() => { setMenuOpen(false); onClear(); }}>
            Clear — no default
          </MenuItem>,
        ]}
      </Menu>
    </Stack>
  );
}

/**
 * PORCH-333: the household controls strip — the ONE compact owner strip
 * for the household's defaults: the Household Lux switch with its quiet
 * last-changed line, the Personal agent default, and the Hub admin
 * profile, each its display name + Change through the same control. It
 * replaces the repeated assignment cards.
 */
export function HouseholdStrip({ luxGlobal = null, memberDefault = null, adminDefault = null, profiles = [], busy = false, error = "", onSetLuxGlobal, onChangeType, onClearType }) {
  return (
    <Paper elevation={0} sx={{ ...surface, bgcolor: "var(--porch-warm)" }} data-testid="household-strip">
      <Typography variant="h6" sx={{ mb: 1 }}>Household</Typography>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      <Stack spacing={1.25}>
        {/* PORCH-306: the household Lux toggle of record — the roster
            payload's top-level `global` state with its attribution line. */}
        <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 0.5, md: 2 }} alignItems={{ md: "center" }}>
          <Typography variant="body2" color="text.secondary" sx={{ minWidth: { md: 168 } }} data-testid="household-lux-label">
            Household Lux
          </Typography>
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
          <Typography variant="body2" color="text.secondary" data-testid="lux-global-attribution" sx={{ mt: -0.75 }}>
            {luxAttribution(luxGlobal)}
          </Typography>
        )}
        <AssignmentControl agentType="household-member" typeState={memberDefault} profiles={profiles} busy={busy}
          onChange={(profileId) => onChangeType?.("household-member", profileId)}
          onClear={() => onClearType?.("household-member")} />
        <AssignmentControl agentType="hub-admin" typeState={adminDefault} profiles={profiles} busy={busy}
          onChange={(profileId) => onChangeType?.("hub-admin", profileId)}
          onClear={() => onClearType?.("hub-admin")} />
      </Stack>
    </Paper>
  );
}

/**
 * PORCH-333: the searchable member roster — one compact row per member
 * (member name, agent name, the effective profile with its Assigned or
 * Household default beneath it, Lux status, storage used, local-network
 * access; quota beside usage when one exists). Clicking the member name
 * or Edit opens the member's side panel. Search is a client-side filter
 * over the already-read projection — member and agent names both — no
 * new read seam. Row fields are labeled on narrow screens (one compact
 * item per member); every action is a real button.
 */
export function MemberRoster({ rows = [], error = "", busy = false, onRefresh, onOpenMember }) {
  const [query, setQuery] = useState("");
  const text = query.trim().toLowerCase();
  const filtered = text.length === 0
    ? rows
    : rows.filter((row) =>
        String(row.memberName ?? "").toLowerCase().includes(text)
        || String(row.agentName ?? "").toLowerCase().includes(text));
  const rosterCopy = (row) => effectiveProfileCopy(row);
  return (
    <Paper elevation={0} sx={surface}>
      <Stack direction={{ xs: "column", md: "row" }} spacing={1} alignItems={{ md: "center" }} sx={{ mb: 1 }}>
        <Typography variant="h6" sx={{ flex: 1 }}>Members · {rows.length}</Typography>
        <TextField size="small" data-testid="member-search" label="Search members"
          placeholder="Search members"
          value={query}
          onChange={(event) => setQuery(event.target.value)} />
        <Button size="small" data-testid="roster-refresh" onClick={onRefresh} disabled={busy}>Refresh</Button>
      </Stack>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {!error && rows.length === 0 && <Typography color="text.secondary">No family members are available to this owner.</Typography>}
      {!error && rows.length > 0 && filtered.length === 0 && (
        <Typography color="text.secondary" data-testid="member-search-empty">
          No members match “{query.trim()}”.
        </Typography>
      )}
      {filtered.map((row) => {
        const profile = rosterCopy(row);
        const luxRow = row.lux ?? null;
        return (
          <Stack
            key={row.memberId}
            id={`member-row-${row.memberId}`}
            tabIndex={-1}
            direction={{ xs: "column", md: "row" }}
            spacing={{ xs: 0.25, md: 1.5 }}
            sx={{ py: 1.25, borderBottom: "1px solid", borderColor: "var(--porch-border)", alignItems: { md: "center" }, outline: "none", minWidth: 0 }}
            data-testid="member-row"
          >
            {/* Brian's live-hub report (Jan 1, 2027): the Edit button pushed
                past the screen edge — the rows' fixed minWidths summed past
                the content width. The fit law of record: the flexible field
                boxes carry minWidth: 0 (they shrink with the row), the badge
                fields and the Edit affordance carry flexShrink: 0, and every
                long line renders one line with an ellipsis — the row always
                fits, the Edit button stays on screen. */}
            <Box sx={{ minWidth: 0, flex: 1.2 }}>
              <Button variant="text" data-testid="member-row-name"
                sx={{ textTransform: "none", p: 0, minWidth: 0, typography: "body1", fontWeight: 600, color: "text.primary", justifyContent: "flex-start" }}
                onClick={() => onOpenMember?.(row)}>
                {row.memberName}
              </Button>
              <Typography variant="body2" color="text.secondary" data-testid="member-row-agent" sx={{ textAlign: "left", noWrap: true }}>
                {row.agentName ?? "No agent yet"}
              </Typography>
            </Box>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="body2" data-testid="member-row-profile" sx={{ textAlign: { md: "left" }, noWrap: true }}>
                {profile.name}
              </Typography>
              <Typography variant="caption" color="text.secondary" data-testid="member-row-profile-source" sx={{ noWrap: true, display: "block" }}>
                {profile.source}
              </Typography>
            </Box>
            <Typography variant="body2" color="text.secondary" data-testid="member-row-lux" sx={{ minWidth: { md: 72 }, flexShrink: 0 }}>
              {luxRow == null ? "—" : luxRow.composed === true ? "Lux: On" : "Lux: Off"}
            </Typography>
            <Typography variant="body2" color="text.secondary" data-testid="member-row-storage" sx={{ minWidth: 0, flex: 1, noWrap: true }}>
              {row.workspaceUsage == null ? "—" : quotaUsageLine({ usedBytes: row.workspaceUsage, quotaBytes: row.workspaceQuota })}
              {row.workspaceQuota != null && row.workspaceUsage == null ? "quota set" : ""}
            </Typography>
            <Typography variant="body2" color="text.secondary" data-testid="member-row-network" sx={{ minWidth: { md: 100 }, flexShrink: 0 }}>
              {row.localNetwork?.granted === true ? "Local network: Allowed" : "Local network: Off"}
            </Typography>
            <Button size="small" variant="outlined" data-testid="member-row-edit"
              disabled={busy}
              sx={{ flexShrink: 0 }}
              onClick={() => onOpenMember?.(row)}>
              Edit
            </Button>
          </Stack>
        );
      })}
    </Paper>
  );
}

/**
 * PORCH-336: the your-agent row of record — the acting owner's own member
 * agent (already on the roster projection). Jan 1, 2027 flip of record:
 * the owner ALSO renders as one Members row like every other member
 * (same projection, same side panel, same write family — no second
 * owner-only seam); this row keeps its brief role (running model, Change
 * model, next-turn line).
 */
export function YourAgentRow({ agentName = null, model = null, pendingModelName = null, busy = false, onChangeModel }) {
  const stateLine = yourAgentLine(model, pendingModelName, memberStateCopy);
  return (
    <Paper elevation={0} sx={surface}>
      <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 0.5, md: 2 }} alignItems={{ md: "center" }} data-testid="your-agent-row">
        <Typography variant="subtitle1" sx={{ fontWeight: 600, minWidth: { md: 260 } }} data-testid="your-agent-name">
          {agentName ? `Your agent · ${agentName}` : "Your agent"}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }} data-testid="your-agent-model">
          {stateLine}
        </Typography>
        {memberStateCopy(model).reason && (
          <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }} data-testid="your-agent-state-reason">
            {memberStateCopy(model).reason}
          </Typography>
        )}
        <Button size="small" variant="outlined" data-testid="your-agent-change" disabled={busy} onClick={onChangeModel}>
          Change model
        </Button>
      </Stack>
    </Paper>
  );
}

/**
 * PORCH-333: the member-facing model picker — the dialog the your-agent
 * row's Change model opens, listing ONLY the profiles the signed-in
 * member can use (the hub's member-facing projection; withheld profiles
 * render nowhere). Cancel + Use model; the write rides the owner's
 * existing profile-assignment seam (the member self-assignment POST).
 */
export function ChangeModelDialog({ open = false, profiles = [], busy = false, error = "", onClose, onUse }) {
  const [selected, setSelected] = useState(null);
  if (!open) return null;
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-label="Change your model" data-testid="change-model-dialog">
      <DialogTitle>Change your model</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Choose an available model for your agent's next turn.
        </Typography>
        {error && <Alert severity="warning" sx={{ mb: 1 }}>{error}</Alert>}
        {(profiles ?? []).length === 0 && (
          <Typography variant="body2" color="text.secondary">No model profiles have been made available to you yet.</Typography>
        )}
        <RadioGroup value={selected ?? ""} onChange={(event) => setSelected(event.target.value)}>
          {(profiles ?? []).map((profile) => (
            <Stack key={profile.profileId} direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.25, sm: 1.5 }}
              sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}
              data-testid="change-model-option" alignItems={{ sm: "center" }}>
              <FormControlLabel value={profile.profileId} control={<Radio />} label={profile.name} sx={{ minWidth: { sm: 180 } }} />
              <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
                {profile.modelId} · {providerClassLabel(profile.providerClass)}
              </Typography>
            </Stack>
          ))}
        </RadioGroup>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" data-testid="change-model-use" disabled={busy || !selected} onClick={() => onUse(selected)}>
          Use model
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * PORCH-333: the member side panel — the per-member edit surface the
 * roster row opens. The body of the panel (the scrollable column the
 * settings shell's nav precedent splits from its drawer chrome): the
 * common agent fields render visible (the name
 * edit, the eligible owner-managed profile assignment with Use household
 * default, the member's Lux switch beside the composed-state +
 * member-preference explanation); the Storage, Local network access,
 * Context budget, and Workspace migration sections render collapsed.
 * Footer: Cancel + Save changes. Every changed setting writes through the
 * hub's existing operation — the per-operation loop runs the drafts
 * sequentially, groups the results in the footer, names any failed
 * operation with its reason, and leaves the failed value in its field for
 * retry (the saved changes stay saved). Zero new write paths.
 */
export function MemberSidePanelBody({
  member = null,
  profiles = [],
  ownAssignment = null,
  householdDefaultName = null,
  busy = false,
  onClose,
  onSave,
  onRename,
  onCreate,
  onAssign,
  onClearOverride,
  onSetLux,
  onSetQuota,
  onSetLocalNetwork,
  onSetContextBudget,
  onSetContextAllotments,
  onOpenWizard,
  onOpenMigrationView,
}) {
  const [nameDraft, setNameDraft] = useState(undefined);
  const [profileDraft, setProfileDraft] = useState(undefined);
  const [luxDraft, setLuxDraft] = useState(undefined);
  const [quotaDraft, setQuotaDraft] = useState(undefined);
  const [quotaClear, setQuotaClear] = useState(false);
  const [networkDraft, setNetworkDraft] = useState(undefined);
  const [results, setResults] = useState([]);
  const [saving, setSaving] = useState(false);
  const [validation, setValidation] = useState("");
  const [expanded, setExpanded] = useState({ storage: false, network: false, context: false, migration: false });
  const toggle = (key) => setExpanded((current) => ({ ...current, [key]: !current[key] }));
  const open = member != null;
  if (!open) return null;

  const currentQuota = member.workspaceQuota ?? null;
  const currentGranted = member.localNetwork?.granted === true;
  const currentLux = member.lux?.enabled ?? true;
  const ownProfileId = ownAssignment?.profile?.profileId ?? null;

  const nameValue = nameDraft !== undefined ? nameDraft : member.agentName ?? "";
  const profileValue = profileDraft !== undefined ? profileDraft : (ownProfileId ?? HOUSEHOLD_SENTINEL);
  const luxValue = luxDraft !== undefined ? luxDraft : currentLux;
  const networkValue = networkDraft !== undefined ? networkDraft : currentGranted;

  const save = async () => {
    if (typeof onSave !== "function") return;
    setValidation("");
    const { ops, validation: quotaValidation } = collectPanelOperations({
      member,
      ownAssignment,
      profiles,
      drafts: { name: nameDraft, profileId: profileDraft, lux: luxDraft, quota: quotaDraft, quotaClear, network: networkDraft },
      handlers: {
        onRename,
        onCreate,
        onAssign,
        onClearOverride,
        onSetLux,
        onSetQuota,
        onSetLocalNetwork,
      },
      quotaBytesFromUnits,
    });
    if (quotaValidation) {
      setValidation(quotaValidation);
      return;
    }
    if (ops.length === 0) {
      setResults([{ id: "none", label: "no changes", status: "saved" }]);
      return;
    }
    setSaving(true);
    try {
      const landed = await onSave(ops);
      const list = Array.isArray(landed) ? landed : [];
      setResults(list);
      // The saved changes stay saved: their drafts retire (the fields
      // re-render from the re-read roster row); a failed op keeps its
      // draft so the failed value stays available for retry.
      for (const result of list) {
        if (result?.status !== "saved") continue;
        if (result.id === "name") setNameDraft(undefined);
        if (result.id === "profile") setProfileDraft(undefined);
        if (result.id === "lux") setLuxDraft(undefined);
        if (result.id === "quota") { setQuotaDraft(undefined); setQuotaClear(false); }
        if (result.id === "network") setNetworkDraft(undefined);
      }
    } finally {
      setSaving(false);
    }
  };

  const savedLabels = results.filter((row) => row.id !== "none" && row.status === "saved").map((row) => row.label);
  const failed = results.filter((row) => row.status === "failed");
  const section = (title, testId, content, opts = {}) => (
    <Box sx={{ py: 1, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} data-testid={`panel-section-${testId}`}>
      <Button fullWidth variant="text" sx={{ textTransform: "none", px: 0, justifyContent: "space-between", color: "text.primary", fontWeight: 600 }}
        aria-expanded={opts.expanded ?? false}
        onClick={opts.onToggle}>
        <Box component="span" sx={{ typography: "subtitle2" }}>{title}</Box>
        <Box component="span" sx={{ typography: "body2", color: "text.secondary", fontWeight: 400 }}>{opts.summary}</Box>
      </Button>
      <Collapse in={opts.expanded ?? false} unmountOnExit>{content}</Collapse>
    </Box>
  );

  // The body's scrollable column of record: the drawer chrome carries the
  // surface chrome (the paper's width, role, and close routine); the body
  // is one full-height scrollable column — the long form never pushes the
  // footer out of the drawer.
  return (
    <Box data-testid="member-side-panel" sx={{ p: 2, bgcolor: "var(--porch-surface)", height: "100%", overflowY: "auto", flex: 1, minHeight: 0 }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600, flex: 1 }}>{member.memberName}</Typography>
        <Button size="small" data-testid="panel-close" onClick={() => onClose?.()}>Cancel</Button>
        <Button size="small" variant="contained" data-testid="panel-save" disabled={saving || busy} onClick={() => void save()}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </Stack>
      {member.agentName && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Agent: {member.agentName}</Typography>
      )}
      {(saving || busy) && <LinearProgress sx={{ mb: 1 }} aria-label="Saving member changes" />}
      {/* The common agent fields — visible on open. */}
      <Stack spacing={1.25} sx={{ py: 1, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} data-testid="panel-section-agent">
        <TextField size="small" label="Agent name" value={nameValue}
          placeholder={member.agentName ? member.agentName : "New agent name"}
          onChange={(event) => setNameDraft(event.target.value)}
          helperText={member.agentName ? "The member's chosen name for their agent." : "Name the agent; saving creates it."} />
        <Box>
          <InputLabel id="panel-profile-label" size="small">Model profile</InputLabel>
          <Select size="small" fullWidth labelId="panel-profile-label" data-testid="panel-profile-select"
            value={profileValue}
            onChange={(event) => setProfileDraft(event.target.value)}>
            <MenuItem value={HOUSEHOLD_SENTINEL} disabled={householdDefaultName == null && !ownAssignment}>
              {householdDefaultName
                ? `Use household default — ${householdDefaultName}`
                : "Use household default"}
            </MenuItem>
            {(profiles ?? []).map((profile) => (
              <MenuItem key={profile._id} value={profile._id}>
                {profile.name} · {profile.modelId}
                {!profile.memberSelectable ? " (withheld from members)" : ""}
              </MenuItem>
            ))}
          </Select>
        </Box>
        <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 0.5, md: 2 }} alignItems={{ md: "center" }}>
          <Typography variant="body2" sx={{ minWidth: { md: 200 }, flex: 1 }} data-testid="panel-lux-state">
            Lux for this member: {currentLux ? "on" : "off"}. What {member.memberName} sees right now: {member.lux?.composed === true ? "Lux is on for them." : "Lux is off for them right now."} Their own switch: {member.lux?.self === true ? "on" : "off"}.
          </Typography>
          <FormControlLabel
            control={<Switch data-testid="panel-lux-switch"
              checked={luxValue}
              onChange={(_event, checked) => setLuxDraft(checked)} />}
            label={luxValue ? "Allow Lux" : "Lux off"} />
        </Stack>
      </Stack>
      {/* The collapsed sections. */}
      {section("Storage", "storage",
        <Stack spacing={1} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary" data-testid="panel-storage-usage">
            {member.workspaceUsage == null
              ? "Workspace storage is not set up on this hub yet."
              : quotaUsageLine({ usedBytes: member.workspaceUsage, quotaBytes: member.workspaceQuota })}
          </Typography>
          <Stack direction={{ xs: "column", md: "row" }} spacing={1} alignItems={{ md: "center" }}>
            <TextField size="small" data-testid="panel-quota-input" label="Storage quota"
              placeholder={currentQuota != null ? `Current: ${member.workspaceQuota} bytes` : "No quota"}
              disabled={quotaClear}
              value={quotaDraft ?? ""}
              onChange={(event) => { setQuotaDraft(event.target.value); setValidation(""); }}
              helperText="Set or clear in MB or GB (for example 500 MB or 2 GB)."
              sx={{ minWidth: 220, flex: 1 }} />
            <Button size="small" data-testid="panel-quota-clear" disabled={currentQuota == null}
              onClick={() => { setQuotaClear(true); setQuotaDraft(undefined); setValidation(""); }}>
              Clear quota
            </Button>
          </Stack>
        </Stack>,
        { summary: quotaUsageLine({ usedBytes: member.workspaceUsage, quotaBytes: member.workspaceQuota }), expanded: expanded.storage, onToggle: () => toggle("storage") })}
      {section("Local network access", "network",
        <Stack spacing={1} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary" data-testid="panel-network-state">
            {currentGranted
              ? `Allowed${member.localNetwork?.updatedByName ? ` — last changed by ${member.localNetwork.updatedByName}${member.localNetwork?.updatedAt ? ` on ${String(member.localNetwork.updatedAt).slice(0, 10)}` : ""}` : ""}`
              : "Off — the default; local addresses refuse for this member's agent until you grant access."}
          </Typography>
          <Button size="small" variant="outlined" data-testid="panel-network-toggle" disabled={busy}
            onClick={() => setNetworkDraft(!networkValue)}>
            {networkValue ? "Revoke access" : "Grant local network access"}
          </Button>
        </Stack>,
        { summary: currentGranted ? "Allowed" : "Off", expanded: expanded.network, onToggle: () => toggle("network") })}
      {section("Context budget", "context",
        <ContextControls row={member} busy={busy} onSetContextBudget={onSetContextBudget} onSetContextAllotments={onSetContextAllotments} />,
        { summary: member.contextBudget != null ? `${member.contextBudget.toLocaleString("en")} tokens` : `${DEFAULT_CONTEXT_BUDGET.toLocaleString("en")} tokens (default)`, expanded: expanded.context, onToggle: () => toggle("context") })}
      {section("Workspace migration", "migration",
        <Stack spacing={1} sx={{ pt: 1 }}>
          {/* PORCH-336: the agentless front door of record — migration
              requires an agent target, so the section renders the creation
              path (the Agent section's name + save) and the migrate
              affordance waits behind the created agent. */}
          {!member.agentName && (
            <Typography variant="body2" color="text.secondary" data-testid="panel-migration-front-door">
              Their agent doesn&apos;t exist yet — name and save it in the Agent section above; migration follows.
            </Typography>
          )}
          <Typography variant="body2" color="text.secondary" data-testid="panel-migration-state">
            {migrationStateCopy(member.migrationState)}
          </Typography>
          <Stack direction={{ xs: "column", md: "row" }} spacing={1}>
            {typeof onOpenWizard === "function" && (
              <Button size="small" variant="outlined" data-testid="panel-migration-open" disabled={busy || !member.agentName} onClick={() => onOpenWizard(member)}>
                {member.migrationState?.state === "running" ? "View the running migration" : member.migrationState?.state === "failed" ? "Retry migration" : "Migrate workspace"}
              </Button>
            )}
            {["migrated", "failed", "running"].includes(member.migrationState?.state) && typeof onOpenMigrationView === "function" && (
              <Button size="small" data-testid="panel-migration-info" disabled={busy} onClick={() => onOpenMigrationView(member)}>
                Migration info
              </Button>
            )}
          </Stack>
        </Stack>,
        { summary: migrationStateCopy(member.migrationState), expanded: expanded.migration, onToggle: () => toggle("migration") })}
      {validation && <Alert severity="warning" sx={{ mt: 1.5 }}>{validation}</Alert>}
      {/* The per-operation results of record, grouped in the footer. */}
      {failed.length > 0 && (
        <Box data-testid="panel-save-failed" sx={{ mt: 1.5 }}>
          <Alert severity="warning">
            {failed.map((row) => (
              <Typography key={row.id} variant="body2">{row.label} failed — {row.reason}</Typography>
            ))}
            {savedLabels.length > 0 && (
              <Typography variant="body2">The other{savedLabels.length === 1 ? " change" : " changes"} saved{savedLabels.length === 1 ? "" : ` (${savedLabels.length})`} and stay saved.</Typography>
            )}
          </Alert>
        </Box>
      )}
      {failed.length === 0 && savedLabels.length > 0 && (
        <Typography variant="body2" color="text.secondary" data-testid="panel-save-saved" sx={{ mt: 1.5 }}>
          Saved: {savedLabels.join(", ")}
        </Typography>
      )}
    </Box>
  );
}

/**
 * PORCH-333 (the Jan 1, 2027 sidebar fix of record): the panel IS a
 * sidebar — the app's standing temporary-Drawer pattern (the PORCH-163
 * settings shell; the chat surfaces). It overlays from the right instead
 * of appending below the roster in page flow, so the member settings are
 * visible regardless of roster length or screen width; narrow screens
 * carry the full-width drawer (the brief's narrow-screen law). Escape and
 * the scrim tap land on the ONE close routine the Cancel button rides —
 * close, then restore focus to the owner's member row (the ac-8 law);
 * while open the focus trap is Modal's default behavior, released to the
 * page on close.
 */
export function MemberSidePanel(props) {
  const { member, onClose, ...rest } = props;
  if (member == null) return null;
  const close = () => {
    if (typeof document !== "undefined") {
      const row = document.getElementById(`member-row-${member.memberId}`);
      if (row) row.focus();
    }
    onClose?.();
  };
  return (
    <Drawer
      anchor="right"
      open
      onClose={close}
      ModalProps={{ keepMounted: false }}
      slotProps={{
        paper: {
          role: "dialog",
          "aria-label": `Member settings — ${member.memberName}`,
          sx: {
            bgcolor: "var(--porch-surface)",
            width: { xs: "100%", sm: 440 },
            maxWidth: "100vw",
            display: "flex",
            flexDirection: "column",
          },
        },
      }}
    >
      <MemberSidePanelBody member={member} onClose={onClose} {...rest} />
    </Drawer>
  );
}

export default HouseholdStrip;
