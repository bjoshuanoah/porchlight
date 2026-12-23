// PORCH-137: the Porchlight Home tab. One screen, one hub's homes — the
// home switcher swaps EVERYTHING below it (areas, devices, scenes,
// automations, recent activity); rooms and outdoor areas group separately;
// device controls render the hub's confirmed last-known state only (the
// anti-optimism rule is home-model.js's `renderedControlValue` — a tap never
// flips a switch visually; loading/confirmed/failed are three distinct
// states); recent activity walks the audit window with Load more. Pure
// logic and copy ride home-model.js; the wire rides home-actions.js through
// the shared actions object.
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, Divider, FormControl, FormControlLabel, IconButton, InputLabel, MenuItem, Paper,
  Select, Stack, Switch, Tab, Tabs, TextField, Tooltip, Typography,
} from "@mui/material";
import AddOutlined from "@mui/icons-material/AddOutlined";
import CheckCircleOutlined from "@mui/icons-material/CheckCircleOutlined";
import PlayArrowOutlined from "@mui/icons-material/PlayArrowOutlined";
import RefreshOutlined from "@mui/icons-material/RefreshOutlined";
import { dateOf, relativeTime } from "./time.js";
import {
  alertCopy, eventEvidence, feedPlayState, gapCopy, healthNotes,
  inlineAspectRatio, mediaUrl, viewerAspectRatio,
} from "./camera-model.js";
import {
  automationTriggerLabel, commandReasonOf, commandStatusOf, groupDevicesByArea,
  grantStatusLabel, isVisitorAccess, nextCommandState, readActiveHomeId,
  renderedControlValue, summarizeScopes, writeActiveHomeId,
} from "./home-model.js";
// PORCH-141: recognized identities decorate the camera-activity events — the
// by-reference annotation join is people-model.js's of record.
import { annotationsForEvent, annotationLines, namesByEntryId } from "./people-model.js";
// PORCH-142: a flagged event feeds its detection back as a watchlist
// correction — the target join is the watchlists model's, reused.
import { correctionTargetOf } from "./watchlists-model.js";
// PORCH-150: the family organizer's parental narrowing control rides the
// agent actions' ONE assignment path; the payload shaping is the agent
// model's, and every rule stays hub-side (no parallel enforcement).
import { narrowingPayload, providerClassLabel } from "./agent-model.js";

// PORCH-159: the standard add-user picker, the explained empty state, and
// the shared did→name resolver — the DID visibility law's client half.
import { AddUserPicker } from "./picker.jsx";
// PORCH-185: the hub's commissioning progress carrier (the add-device dialog
// renders each phase in family language as the hub's own operation runs).
import { matterPhaseLabel, subscribeMatterProgress } from "./matter-progress.js";
import { ExplainedEmpty } from "./empty-state.jsx";
// PORCH-203: the jobs-engine Automations surface of record — the ONE
// engine's rules for the selected house, riding the automations panel's
// own compact rows, the builder dialog, and the app-scope jobs stream
// (rules ARE the engine's jobs; views never open sockets).
import { AutomationsSurface } from "./automations-panel.jsx";
// PORCH-170: the camera engine's family pairing surface — the banner model
// reads the engine's state in family language, and connect/reconnect plus
// the owner's disconnect ride one self-contained dialog.
import { AddEngineDialog } from "./engine-dialog.jsx";
import { engineStateModel, pairErrorModel } from "./engine-model.js";
// PORCH-171: the bring-up wizard — the unpaired banner's action affords the
// family path to working cameras (the three-step wizard in
// camera-wizard.jsx); the empty-camera surface points into it too.
import { CameraBringUpWizard } from "./camera-wizard.jsx";
import { wizardEntryModel } from "./camera-wizard-model.js";
import { memberNameOf, memberNamesByDid } from "./member-directory.js";

const messageOf = (error) => error?.message || "That did not work. Please try again.";

function originOf(serverUrl) {
  try {
    return serverUrl ? new URL(serverUrl).origin : null;
  } catch {
    return null;
  }
}

// Per-capability controls: a device carrying switch/light renders on/off.
const CONTROL_CAPABILITIES = ["switch", "light"];
const hasControl = (device) => device.capabilities.some((capability) => CONTROL_CAPABILITIES.includes(capability));
const controllableOf = (devices) => devices.filter(hasControl);

const COMMAND_LABELS = { turnOn: "Turn on", turnOff: "Turn off" };
const commandLabel = (command) => COMMAND_LABELS[command] ?? command;

// PORCH-161: discovery-first onboarding copy — the scan presents candidates
// by name and vendor; the owner never types an address in this flow.
const PROTOCOL_LABELS = { matter: "Matter", mdns: "mDNS", ssdp: "SSDP/UPnP", onvif: "ONVIF", rtsp: "RTSP" };
const protocolLabel = (protocol) => PROTOCOL_LABELS[protocol] ?? String(protocol ?? "").replace(/^./, (c) => c.toUpperCase());
const CAPABILITY_LABELS = {
  switch: "Switch", light: "Light", thermostat: "Thermostat", lock: "Lock",
};
const capabilityLabel = (capability) => CAPABILITY_LABELS[capability] ?? capability;
const DEVICE_CAPABILITIES = ["switch", "light", "thermostat", "lock"];

const EVENT_CLASSES = ["vehicle", "person", "animal", "button", "door"];

// Membership is the first access class of record (PORCH-138); the home row
// and the detail both carry it — read through the access block, falling back
// to the PORCH-137 role field both keep.
const ownerOf = (home) => home?.access?.role === "owner" || home?.role === "owner";

const AUDIT_LABELS = {
  "home.created": "Home created",
  "home.renamed": "Home renamed",
  "area.created": "Area added",
  "area.renamed": "Area renamed",
  "device.registered": "Device added",
  "device.updated": "Device updated",
  "device.read": "Device status read",
  "device.command": "Device command",
  "scene.created": "Scene created",
  "scene.run": "Scene run",
  "automation.created": "Automation created",
  "automation.updated": "Automation updated",
  // PORCH-138 access events
  "grant": "Visit granted",
  "family-distribute": "Family share set",
  "revoke": "Visit ended",
  // PORCH-161 discovery events
  "discovery": "Device discovery",
};
const auditLabel = (type) => AUDIT_LABELS[type] ?? String(type || "Event").replace(/[._-]+/g, " ").replace(/^./, (c) => c.toUpperCase());

// PORCH-310: the family organizer's designation-history rows read in family
// language — the act, the subject by resolved name, never a DID.
const FAMILY_AUDIT_LABELS = {
  "family-create": "Family created",
  "family-designate": "Parent designated",
  "family-undesignate": "Parent designation removed",
  "family-rename": "Family renamed",
};
const familyAuditLine = (event) => {
  const label = FAMILY_AUDIT_LABELS[event.action] ?? "Family change";
  if (event.action === "family-designate" || event.action === "family-undesignate") {
    return `${label} · ${event.subjectName || "A family member"}`;
  }
  if (event.action === "family-rename") {
    return `${label} · ${event.detail?.from || "—"} → ${event.detail?.to || "—"}`;
  }
  if (event.action === "family-create") {
    return `${label}${event.detail?.name ? ` · ${event.detail.name}` : ""}`;
  }
  return label;
};

const AUDIT_LIMIT = 10;
const CONFIRMED_HOLD_MS = 2200;

function SectionHeader({ title, action }) {
  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mt: 4, mb: 1.5 }}>
      <Typography variant="h6">{title}</Typography>
      {action}
    </Stack>
  );
}

function EmptyLine({ children }) {
  return (
    <Typography variant="body2" sx={{ color: "text.secondary", py: 0.75 }}>
      {children}
    </Typography>
  );
}

/** One action-row editor shared by the scene and automation dialogs: a
 * device pick plus what that device should do, one row per step. */
function ActionRows({ devices, rows, setRows }) {
  const setRow = (index, patch) =>
    setRows(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  return (
    <Stack spacing={1.5}>
      {rows.length === 0 && <EmptyLine>No actions picked yet — add one below.</EmptyLine>}
      {rows.map((row, index) => (
        <Stack key={index} direction={{ xs: "column", sm: "row" }} spacing={1.5} alignItems={{ sm: "center" }}>
          <Select
            size="small"
            value={row.deviceId}
            displayEmpty
            onChange={(event) => setRow(index, { deviceId: event.target.value, command: "turnOn" })}
            sx={{ minWidth: { xs: "100%", sm: 200 } }}
          >
            <MenuItem value="" disabled><em>Pick a device</em></MenuItem>
            {devices.map((device) => (
              <MenuItem key={device._id} value={device._id}>{device.name}</MenuItem>
            ))}
          </Select>
          <Select
            size="small"
            value={row.command}
            displayEmpty
            onChange={(event) => setRow(index, { command: event.target.value })}
            sx={{ minWidth: { xs: "100%", sm: 160 } }}
          >
            <MenuItem value="" disabled><em>What it does</em></MenuItem>
            <MenuItem value="turnOn">Turn on</MenuItem>
            <MenuItem value="turnOff">Turn off</MenuItem>
          </Select>
          <Button size="small" onClick={() => setRows(rows.filter((_row, at) => at !== index))}>Remove</Button>
        </Stack>
      ))}
      <Box>
        <Button
          size="small"
          startIcon={<AddOutlined />}
          disabled={!devices.length}
          onClick={() => setRows([...rows, { deviceId: "", command: "" }])}
        >
          Add action
        </Button>
      </Box>
    </Stack>
  );
}

/** One device card: identity chips, the hub's confirmed last-known state and
 * its read time, the stale label with its reason, and the on/off controls
 * bound to the command machine. */
function DeviceRow({ view, command, onCommand, onRefresh }) {
  const loading = command.status === "loading";
  const confirmed = command.status === "confirmed";
  const failed = command.status === "failed";
  // The rendered on/off value: the device row's confirmed last-known state,
  // NEVER the clicked intent (the model refuses to consult it, so an
  // optimistic flip is impossible by construction).
  const rendered = renderedControlValue(view.raw, command.pendingCommand);
  const controls = view.capabilities.some((capability) => CONTROL_CAPABILITIES.includes(capability));
  return (
    <Paper
      elevation={0}
      sx={{
        p: 2, borderRadius: 3, bgcolor: "var(--porch-surface)",
        border: "1px solid",
        borderColor: failed || view.stale ? "error.main" : "var(--porch-border)",
      }}
    >
      <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={1}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{view.name}</Typography>
          <Stack direction="row" spacing={0.75} sx={{ mt: 0.75, flexWrap: "wrap", rowGap: 0.75 }}>
            {view.capabilities.map((capability) => (
              <Chip key={capability} label={capability} size="small" variant="outlined" sx={{ height: 22, fontSize: 12 }} />
            ))}
            {!view.capabilities.length && (
              <Chip label="No capabilities" size="small" variant="outlined" sx={{ height: 22, fontSize: 12, color: "text.muted" }} />
            )}
          </Stack>
        </Box>
        <Tooltip title="Read this device's current status">
          <IconButton size="small" onClick={onRefresh} aria-label={`Refresh ${view.name}`}>
            <RefreshOutlined fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>
      <Typography variant="body2" sx={{ mt: 1.5, color: view.stateText === "Unknown" ? "text.muted" : "text.primary" }}>
        {view.stateText === "Unknown"
          ? "No status yet — refresh to ask the device."
          : `${view.stateText} · read ${view.asOf || dateOf(view.stateConfirmedAt) || "recently"}`}
      </Typography>
      {view.stale && (
        <Typography variant="body2" sx={{ mt: 0.5, color: "error.main" }}>
          {view.staleLabel}
        </Typography>
      )}
      {failed && (
        <Typography variant="body2" sx={{ mt: 0.5, color: "error.main" }}>
          {command.reason || "The device did not respond."}
        </Typography>
      )}
      {(controls || loading || confirmed) && (
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 1.5, flexWrap: "wrap", rowGap: 1 }}>
          {controls && (
            <>
              <Button size="small" variant={rendered === true ? "contained" : "outlined"} disabled={loading} onClick={() => onCommand("turnOn")}>
                Turn on
              </Button>
              <Button size="small" variant={rendered === false ? "contained" : "outlined"} disabled={loading} onClick={() => onCommand("turnOff")}>
                Turn off
              </Button>
            </>
          )}
          {loading && (
            <Stack direction="row" spacing={1} alignItems="center" sx={{ color: "text.secondary" }}>
              <CircularProgress size={16} color="inherit" />
              <Typography variant="body2" sx={{ color: "text.secondary" }}>Sending to the device…</Typography>
            </Stack>
          )}
          {confirmed && (
            <Stack direction="row" spacing={0.75} alignItems="center">
              <CheckCircleOutlined fontSize="small" sx={{ color: "var(--porch-vote-up)" }} />
              <Typography variant="body2" sx={{ color: "var(--porch-vote-up)" }}>Done</Typography>
            </Stack>
          )}
        </Stack>
      )}
    </Paper>
  );
}

function AreaSection({ groups, empty, renderCard }) {
  return (
    <Box>
      {groups.length === 0 && <EmptyLine>{empty}</EmptyLine>}
      {groups.map(({ area, devices }) => (
        <Box key={area._id ?? area.name} sx={{ mb: 2.5 }}>
          <Typography variant="subtitle2" sx={{ color: "text.secondary", mb: 1 }}>
            {area.name}
          </Typography>
          {devices.length === 0
            ? <EmptyLine>No devices here yet.</EmptyLine>
            : (
              <Box sx={{ display: "grid", gap: 1.5, gridTemplateColumns: { xs: "1fr", sm: "repeat(auto-fill, minmax(300px, 1fr))" } }}>
                {devices.map((view) => renderCard(view))}
              </Box>
            )}
        </Box>
      ))}
    </Box>
  );
}

// --- access (PORCH-138) -----------------------------------------------------

/** One checkbox row per surface of the home in the grant dialog: tick a
 * resource, then say how far the verbs go — see only, or see and control. */
function ScopePickRows({ title, noneText, rows, picks, setPicks }) {
  const setPick = (resourceRef, picked) =>
    setPicks((current) => {
      const next = { ...current };
      if (picked) next[resourceRef] = "view";
      else delete next[resourceRef];
      return next;
    });
  return (
    <Box sx={{ mt: 1.5 }}>
      <Typography variant="subtitle2">{title}</Typography>
      {rows.length === 0 ? (
        <Typography variant="body2" sx={{ color: "text.muted", py: 0.5 }}>{noneText}</Typography>
      ) : (
        <Stack spacing={0.5} sx={{ mt: 0.5 }}>
          {rows.map((row) => (
            <Stack key={row._id} direction="row" spacing={1.5} alignItems="center" sx={{ flexWrap: "wrap", rowGap: 0.5 }}>
              <FormControlLabel
                control={<Checkbox checked={Boolean(picks[row._id])} onChange={(event) => setPick(row._id, event.target.checked)} />}
                label={row.name}
                sx={{ "& .MuiTypography-body1": { fontSize: 14 } }}
              />
              {Boolean(picks[row._id]) && (
                <Select size="small" value={picks[row._id]} sx={{ minWidth: 170 }} aria-label={`How much for ${row.name}`}
                  onChange={(event) => setPicks((current) => ({ ...current, [row._id]: event.target.value }))}
                >
                  <MenuItem value="view">Can see</MenuItem>
                  <MenuItem value="both">Can see and control</MenuItem>
                </Select>
              )}
            </Stack>
          ))}
        </Stack>
      )}
    </Box>
  );
}

/** The visit card on the owner's Access surface: who, what reach, until when,
 * and the state chip. A family visit also carries the acting parent's
 * per-member distribution editor — the server refuses any hand-out that
 * escapes the envelope, and its refusal renders inline, verbatim. */
function GrantRow({
  grant, devices, areas, scenes, myDid, families, names,
  onRevoke, onDistribute, busy, distributionError,
}) {
  const summary = summarizeScopes(grant.scopes, devices, areas, scenes).join(" · ") || "Nothing named.";
  const status = grantStatusLabel(grant, null);
  const family = families.find((row) => row._id === grant.familyRef) ?? null;
  const isParent = Boolean(family?.parentIdentityRefs?.includes(myDid));
  const distribution = grant.parentDistributions ?? [];
  const ended = status !== "Live";

  return (
    <Paper elevation={0} sx={{ p: 2, mb: 1.25, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
      <Stack direction={{ xs: "column", sm: "row" }} alignItems={{ xs: "flex-start", sm: "center" }} justifyContent="space-between" spacing={1}>
        <Box sx={{ minWidth: 0 }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: "wrap", rowGap: 0.75 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              {grant.createdFor || (grant.familyRef ? "A family visit" : "A visit")}
            </Typography>
            <Chip
              label={grant.familyRef ? "Family visit" : "Visit"}
              size="small"
              variant="outlined"
              sx={{ height: 22, fontSize: 12 }}
            />
            <Chip
              label={status}
              size="small"
              sx={{
                height: 22, fontSize: 12,
                color: status === "Revoked" ? "error.main" : status === "Expired" ? "text.secondary" : "var(--porch-vote-up)",
                borderColor: "currentColor",
              }}
            />
          </Stack>
          <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
            This visit reaches: {summary}
          </Typography>
          <Typography variant="body2" sx={{ color: "text.muted", mt: 0.25 }}>
            {grant.revokedAt
              ? `The visit ended early ${relativeTime(grant.revokedAt)}.`
              : status === "Expired"
                ? "The visit's checkout has passed."
                : `Runs until ${dateOf(grant.expiresAt)} (${relativeTime(grant.expiresAt)}).`}
          </Typography>
        </Box>
        <Button size="small" color="error" disabled={busy || ended} onClick={() => onRevoke(grant)}>
          End the visit
        </Button>
      </Stack>

      {grant.familyRef && isParent && !ended && (
        <DistributionEditor grant={grant} family={family} devices={devices} areas={areas} scenes={scenes} myDid={myDid} names={names}
          busy={busy} error={distributionError} onDistribute={onDistribute} />
      )}
      {grant.familyRef && isParent && ended && distribution.length > 0 && (
        <Typography variant="body2" sx={{ color: "text.muted", mt: 1 }}>
          Handed out during the visit: {distribution.map((row) => `${row.memberIdentityRef === myDid ? "You" : memberNameOf(names, row.memberIdentityRef)} (${summarizeScopes(row.scopes, devices, areas, scenes).join(", ")})`).join(" · ")}
        </Typography>
      )}
    </Paper>
  );
}

/** One family visit's per-member distribution editor: pick a member of the
 * family, tick what part of the visit envelope they reach (the options ARE
 * the envelope — nothing outside it can be offered), save it. Existing shares
 * arrive pre-ticked for their member. */
function DistributionEditor({ grant, family, devices, areas, scenes, myDid, busy, error, onDistribute, names = null }) {
  const members = Array.isArray(family?.memberIdentityRefs) ? family.memberIdentityRefs : [];
  const options = grant.scopes.map((scope) => ({ scope, key: `${scope.resourceType}:${scope.resourceRef}` }));
  const labels = summarizeScopes(grant.scopes, devices, areas, scenes);
  const distributionOf = (did) => {
    const row = (grant.parentDistributions ?? []).find((entry) => entry.memberIdentityRef === did);
    return new Set((row?.scopes ?? []).map((scope) => `${scope.resourceType}:${scope.resourceRef}`));
  };

  const [memberDid, setMemberDid] = useState(members[0] ?? "");
  const [picked, setPicked] = useState(() => distributionOf(members[0] ?? ""));
  // Switching the member swaps the draft to that member's own share — one
  // editor always edits exactly one member's hand-out.
  const changeMember = (did) => {
    setMemberDid(did);
    setPicked(distributionOf(did));
  };
  const toggle = (key) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <Box sx={{ mt: 2, pt: 2, borderTop: "1px solid", borderColor: "var(--porch-border)" }}>
      <Typography variant="subtitle2">What this family's members reach in the visit</Typography>
      <Typography variant="body2" sx={{ color: "text.muted", mt: 0.5 }}>
        You parent this family — hand each of its members their own share of the host's envelope, never more than it holds.
      </Typography>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ mt: 1 }} alignItems={{ sm: "center" }}>
        <FormControl size="small" sx={{ minWidth: { xs: "100%", sm: 220 } }}>
          <InputLabel>Family member</InputLabel>
          <Select value={memberDid} label="Family member" onChange={(event) => changeMember(event.target.value)}>
            {members.length === 0 && <MenuItem value=""><em>No members yet</em></MenuItem>}
            {/* PORCH-159 DID visibility law: the member picker names people —
                the viewer rides "You", everyone else their family-facing
                name, never the identity reference. */}
            {members.map((did) => (
              <MenuItem key={did} value={did}>{did === myDid ? "You" : memberNameOf(names, did)}</MenuItem>
            ))}
          </Select>
        </FormControl>
        <Button
          size="small"
          variant="contained"
          disabled={busy || !memberDid || picked.size === 0}
          onClick={() =>
            onDistribute({
              memberDid,
              scopes: options.filter((option) => picked.has(option.key)).map((option) => ({
                resourceType: option.scope.resourceType,
                resourceRef: option.scope.resourceRef,
                verbs: [...(option.scope.verbs ?? [])],
              })),
            })}
        >
          {busy ? <CircularProgress size={16} /> : "Save their share"}
        </Button>
        {memberDid && picked.size === 0 && (
          <Typography variant="body2" sx={{ color: "text.muted" }}>Tick at least one thing — a member reaches nothing until a share is saved.</Typography>
        )}
      </Stack>
      <Stack spacing={0.5} sx={{ mt: 1 }}>
        {options.map((option, index) => (
          <FormControlLabel
            key={option.key}
            control={<Checkbox checked={picked.has(option.key)} onChange={() => toggle(option.key)} size="small" />}
            label={labels[index]}
            sx={{ "& .MuiTypography-body1": { fontSize: 14 } }}
          />
        ))}
      </Stack>
      {Boolean(error) && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
    </Box>
  );
}

/** One member's narrowing editor inside the family organizer (PORCH-150):
 * the options ARE the parent's available set — the profiles the hub's
 * member-facing list serves (memberSelectable enforced server-side, so a
 * withheld profile is not an option here and can never be re-enabled by a
 * parent). The save rides the ONE assignment path hub-side; its refusal
 * renders verbatim. Narrowing never grants: anything unticked is outside
 * the member's set. */
export function NarrowingDialog({ family, memberId, memberLabel, open, profiles, picks, busy, error, setPicks, onClose, onSave, onClear }) {
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Model profiles this member may run</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
          {/* PORCH-159 DID visibility law: the member renders by name. */}
          These are the profiles the hub admin made available. Tick what {memberLabel || "this member"} may run; anything unticked is outside their set. A profile the hub admin withheld never appears here — a parent can narrow, never widen.
        </Typography>
        {Array.isArray(profiles) && profiles.length === 0 && (
          <Typography variant="body2" sx={{ color: "text.muted" }}>
            No model profiles have been made available to members yet.
          </Typography>
        )}
        {(profiles ?? []).map((profile) => (
          <FormControlLabel
            key={profile.profileId}
            control={<Checkbox size="small" checked={picks.includes(profile.profileId)}
              onChange={(event) => setPicks((current) => current.includes(profile.profileId)
                ? current.filter((id) => id !== profile.profileId)
                : [...current, profile.profileId])} />}
            label={<Typography variant="body2">{profile.name} · {profile.modelId} · {providerClassLabel(profile.providerClass)}</Typography>}
          />
        ))}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClear} disabled={busy}>No narrowing — any available profile</Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy} onClick={() => onSave(narrowingPayload(profiles, picks))}>
          {busy ? <CircularProgress size={18} /> : "Save"}
        </Button>
      </DialogActions>
      {Boolean(error) && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{error}</Alert>}
    </Dialog>
  );
}

/** One family card in the organizer: who governs, who is governed, and the
 * parent-only controls to grow or trim the family. Refusals render inline.
 * Parents also narrow each member's usable model profiles here — the ONE
 * parental narrowing surface of record (PORCH-150; enforcement is hub-side
 * in the agent module's assignment path). */
export function FamilyCard({ family, myDid, mutate, agent, names = null, loadCandidates = null, loadAudit = null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parents = family.parentIdentityRefs ?? [];
  const members = (family.memberIdentityRefs ?? []).filter((did) => !parents.includes(did));
  const isParent = parents.includes(myDid);
  // PORCH-310: administration is distinct from parenting. The creator of
  // record administers the family — they render as Administrator whenever
  // they are not also a designated parent, and structure management (parent
  // designation, rename) is theirs without ever holding membership
  // governance.
  const creatorDid = family.createdBy ?? null;
  const creatorIsParent = creatorDid != null && parents.includes(creatorDid);
  const isAdmin = creatorDid === myDid;
  const managesStructure = isParent || isAdmin;
  // The picker entries (PORCH-159): add members, add parents, and the
  // narrowing member choice all ride the ONE shared add-user picker — no
  // surface here ever collects a Porchlight DID.
  const [pickerFor, setPickerFor] = useState(null); // 'members' | 'parents' | 'narrowing' | null

  // The narrowing control's state: which member's dialog is open, the
  // available profile set (the hub's member-facing list), the member's
  // current picks, and the write's inline refusal.
  const narrowingWired = typeof agent?.setNarrowing === "function" && typeof agent?.loadNarrowing === "function";

  // The family's appended designation history (PORCH-310): the family's
  // parents and its administrator read the audit rows; every row renders
  // the acting role and resolved names, never a DID.
  const [audit, setAudit] = useState({ events: [], error: "", loading: false });
  useEffect(() => {
    if (!managesStructure || typeof loadAudit !== "function") return;
    let alive = true;
    setAudit((row) => ({ ...row, loading: true }));
    loadAudit(family._id)
      .then((result) => {
        if (alive) setAudit({ events: Array.isArray(result?.events) ? result.events : [], error: "", loading: false });
      })
      .catch((failure) => {
        if (alive) setAudit({ events: [], error: failure?.message || "The family history would not load. Please try again.", loading: false });
      });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps — one load per family card mount
  }, [family._id, managesStructure]);
  const [narrowFor, setNarrowFor] = useState(null);
  const [narrowPicks, setNarrowPicks] = useState([]);
  const [narrowProfiles, setNarrowProfiles] = useState(null);
  const [narrowBusy, setNarrowBusy] = useState(false);
  const [narrowError, setNarrowError] = useState("");

  const loadNarrowState = async (did) => {
    try {
      if (!Array.isArray(narrowProfiles)) {
        const listed = await agent.loadMySelectableProfiles();
        setNarrowProfiles(Array.isArray(listed?.profiles) ? listed.profiles : []);
      }
      const view = await agent.loadNarrowing(family._id, did);
      setNarrowPicks((view?.profiles ?? []).map((profile) => profile.profileId));
    } catch (failure) {
      setNarrowError(messageOf(failure));
    }
  };

  const openNarrowing = async (did) => {
    setNarrowFor(did);
    setNarrowPicks([]);
    setNarrowProfiles(null);
    setNarrowError("");
    await loadNarrowState(did);
  };

  const saveNarrowing = async (profileIds) => {
    setNarrowBusy(true);
    setNarrowError("");
    try {
      await agent.setNarrowing(family._id, narrowFor, profileIds);
      setNarrowFor(null);
    } catch (failure) {
      setNarrowError(messageOf(failure));
    } finally {
      setNarrowBusy(false);
    }
  };

  const run = (kind, did) => {
    setBusy(true);
    setError("");
    mutate(kind, family._id, did)
      .catch((failure) => setError(failure?.message || "That did not work. Please try again."))
      .finally(() => setBusy(false));
  };

  // The rename write (PORCH-310): an administration right — the family's
  // designated parents and its administrator; the hub refuses everyone else.
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const saveRename = async () => {
    const name = renameValue.trim();
    if (!name || busy) return;
    setBusy(true);
    setError("");
    try {
      await mutate("rename", family._id, name);
      setRenameOpen(false);
    } catch (failure) {
      setError(failure?.message || "That did not work. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  // One picker confirm can add several identities; each write rides the
  // family service's own path, and a refusal stops the loop with its
  // verbatim copy inline.
  const runEach = async (kind, rows) => {
    setBusy(true);
    setError("");
    try {
      for (const row of rows) {
        await mutate(kind, family._id, row.did);
      }
    } catch (failure) {
      setError(failure?.message || "That did not work. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  // PORCH-159 DID visibility law: chips render the family-facing name — the
  // viewer rides "You", everyone else their resolved name, never the
  // identity reference.
  const labelOf = (did) => (did === myDid ? "You" : memberNameOf(names, did));

  const chip = (did, role) => (
    <Chip
      key={`${role}-${did}`}
      size="small"
      variant="outlined"
      label={`${role} · ${labelOf(did)}`}
      sx={{ height: 24, fontSize: 12, maxWidth: 280 }}
      onDelete={
        role === "parent"
          // Parent designation is editable structure: the family's
          // administrator or a designated parent corrects it (PORCH-310).
          ? managesStructure ? () => run("removeParent", did) : undefined
          // Member removal is governance: designated parents only.
          : isParent ? () => run("removeMember", did) : undefined
      }
    />
  );

  // The picker's reach: the hub's known identities, minus everyone the
  // family already carries (for narrowing, exactly the family's members).
  const familyRefSet = new Set([...parents, ...members]);
  const addableFilter = (rows) => rows.filter((row) => !familyRefSet.has(row.did));
  const memberRows = members.map((did) => ({ did, name: labelOf(did) }));
  const pickerFilter = pickerFor === "narrowing"
    ? (rows) => rows.filter((row) => members.includes(row.did))
    : pickerFor === "parents"
      // Parents of record: the family's existing members first, then hub
      // identities the family does not carry yet.
      ? (rows) => {
          const seen = new Set([...familyRefSet, ...memberRows.map((row) => row.did)]);
          return [...memberRows, ...rows.filter((row) => !seen.has(row.did))];
        }
      : addableFilter;

  const confirmPicker = (rows) => {
    if (pickerFor === "members") void runEach("addMember", rows);
    if (pickerFor === "parents") void runEach("addParent", rows);
    if (pickerFor === "narrowing") {
      setPickerFor(null);
      if (rows[0]?.did) void openNarrowing(rows[0].did);
      return;
    }
    setPickerFor(null);
  };

  return (
    <Paper elevation={0} sx={{ p: 2, mb: 1.25, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
      <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{family.name || "Unnamed family"}</Typography>
      <Stack direction="row" spacing={0.75} sx={{ mt: 1, flexWrap: "wrap", rowGap: 0.75 }}>
        {parents.map((did) => chip(did, "parent"))}
        {members.map((did) => chip(did, "member"))}
        {/* PORCH-310: a creator who is not a designated parent renders as
            Administrator — never a parent chip. The administrator is the
            fact of record and carries no removal affordance. */}
        {creatorDid && !creatorIsParent && chip(creatorDid, "administrator")}
        {(parents.length + members.length) === 0 && (
          <Typography variant="body2" sx={{ color: "text.muted" }}>
            No parents designated yet — the family's administrator can designate its parents, and designated parents add its members.
          </Typography>
        )}
      </Stack>
      {managesStructure && (
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ mt: 1.5 }} alignItems={{ sm: "center" }}>
          {isParent && (
            <Button size="small" variant="outlined" disabled={busy || typeof loadCandidates !== "function"} onClick={() => setPickerFor("members")}>Add members</Button>
          )}
          <Button size="small" disabled={busy || typeof loadCandidates !== "function"} onClick={() => setPickerFor("parents")}>Add parents</Button>
          <Button size="small" disabled={busy} onClick={() => { setRenameValue(family.name ?? ""); setRenameOpen(true); }}>Rename</Button>
        </Stack>
      )}
      {isParent && narrowingWired && members.length > 0 && (
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1} sx={{ mt: 1.5, flexWrap: "wrap", rowGap: 1 }} alignItems={{ sm: "center" }}>
          <Typography variant="body2" sx={{ color: "text.secondary" }}>Model profiles:</Typography>
          <Button size="small" disabled={narrowBusy} onClick={() => setPickerFor("narrowing")}>
            Narrow a member's profiles…
          </Button>
        </Stack>
      )}
      {/* The family's appended designation history (PORCH-310): parents and
          the administrator only — the hub refuses every other reader. */}
      {managesStructure && (
        <Box sx={{ mt: 2 }}>
          <Typography variant="body2" sx={{ color: "text.secondary", fontWeight: 600 }}>Designation history</Typography>
          {audit.error && <Typography variant="body2" sx={{ color: "text.muted", mt: 0.5 }}>{audit.error}</Typography>}
          {!audit.error && audit.events.length === 0 && (
            <Typography variant="body2" sx={{ color: "text.muted", mt: 0.5 }}>
              {audit.loading ? "Loading the family's history…" : "No family changes recorded yet."}
            </Typography>
          )}
          {audit.events.map((event) => (
            <Typography key={event._id} variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
              {familyAuditLine(event)} — {event.actorRole === "administrator" ? "Administrator" : "Designated parent"} {event.actorName || "A family member"}, {relativeTime(event.at)}
            </Typography>
          ))}
        </Box>
      )}
      {Boolean(error) && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
      {narrowingWired && (
        <NarrowingDialog
          family={family}
          memberId={narrowFor ?? ""}
          memberLabel={narrowFor ? labelOf(narrowFor) : ""}
          open={Boolean(narrowFor)}
          profiles={narrowProfiles ?? []}
          picks={narrowPicks}
          busy={narrowBusy}
          error={narrowError}
          setPicks={setNarrowPicks}
          onClose={() => setNarrowFor(null)}
          onSave={saveNarrowing}
          onClear={() => void saveNarrowing([])}
        />
      )}
      <Dialog open={renameOpen} onClose={() => { if (!busy) setRenameOpen(false); }} fullWidth maxWidth="xs">
        <DialogTitle>Rename this family</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            label="Family name"
            fullWidth
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void saveRename(); } }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenameOpen(false)}>Cancel</Button>
          <Button variant="contained" disabled={busy || !renameValue.trim()} onClick={() => void saveRename()}>Save name</Button>
        </DialogActions>
      </Dialog>
      {managesStructure && typeof loadCandidates === "function" && (
        <AddUserPicker
          open={pickerFor === "members" || pickerFor === "parents" || pickerFor === "narrowing"}
          onClose={() => setPickerFor(null)}
          title={pickerFor === "parents" ? "Add parents to this family" : pickerFor === "narrowing" ? "Whose profiles?" : "Add members to this family"}
          subtitle={pickerFor === "narrowing"
            ? "Pick the family member whose model profiles you want to narrow."
            : "Search the hub's identities by name — the family's roster stays in sync with the membership you choose."}
          confirmLabel={pickerFor === "narrowing" ? "Continue" : pickerFor === "parents" ? "Add as parents" : "Add members"}
          single={pickerFor === "narrowing"}
          filter={pickerFilter}
          loadCandidates={loadCandidates}
          busy={busy || narrowBusy}
          onConfirm={confirmPicker}
        />
      )}
    </Paper>
  );
}

// --- dialogs ----------------------------------------------------------------

/**
 * The discovery-first add-device dialog (PORCH-161, PRD 1: discovery first,
 * never address entry). On open it scans; candidates present by name,
 * vendor, and device class (capabilities chips where readable); confirming
 * one collects ONLY what it needs — the area, and its credentials once when
 * the device demands them — then the hub onboards with a live state
 * read-back whose outcome renders (confirmed, or the stale reason). Manual
 * entry is the named fallback reached from the bottom of this dialog, never
 * the front door, and no flow screen takes an address as owner input.
 */
function AddDeviceDialog({
  open, home, areas, discovery, onManual, onAdded, closeDialog,
}) {
  const [scan, setScan] = useState({ loading: false, error: "", candidates: [], scans: [] });
  const [pickedId, setPickedId] = useState(null);
  const [draft, setDraft] = useState({ name: "", areaId: "", capabilities: [], credentials: {} });
  const [confirming, setConfirming] = useState(false);
  // PORCH-185: the hub's live commissioning phase for the confirmed candidate —
  // family language mapped from the hub's machine phases; loading, never a
  // verdict (the confirm call's own outcome answers confirmed / failed).
  const [phase, setPhase] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [manualDraft, setManualDraft] = useState({
    name: "", areaId: "", capabilities: ["switch"], extraCapabilities: "", adapter: "", binding: "",
  });

  const candidate = (scan.candidates ?? []).find((row) => row._id === pickedId) ?? null;

  // The subscription rides the open dialog + picked candidate; a phase for
  // another home or candidate is never this dialog's business.
  useEffect(() => {
    if (!open || !pickedId) {
      setPhase(null);
      return undefined;
    }
    return subscribeMatterProgress((event) => {
      if (event.homeId !== home?._id || event.candidateId !== pickedId) return;
      if (event.phase === "confirmed") {
        // The hub finished the exchange — the confirm call's read-back
        // outcome lands right after; the row stays loading until then.
        setPhase(null);
        return;
      }
      setPhase(matterPhaseLabel(event.phase));
    });
  }, [open, pickedId, home?._id]);

  const runScan = async () => {
    setScan({ loading: true, error: "", candidates: [], scans: [] });
    setPickedId(null);
    setPhase(null);
    setOutcome(null);
    setError("");
    try {
      const result = await discovery.discover(home._id);
      const rows = Array.isArray(result?.candidates) ? result.candidates : [];
      setScan({ loading: false, error: "", candidates: rows, scans: result?.scans ?? [] });
    } catch (cause) {
      setScan({ loading: false, error: messageOf(cause), candidates: [], scans: [] });
    }
  };

  useEffect(() => {
    // Every open starts fresh: a new scan first — discovery is the front door.
    setScan({ loading: false, error: "", candidates: [], scans: [] });
    setPickedId(null);
    setDraft({ name: "", areaId: "", capabilities: [], credentials: {} });
    setPhase(null);
    setOutcome(null);
    setError("");
    setManual(false);
    setManualDraft({ name: "", areaId: "", capabilities: ["switch"], extraCapabilities: "", adapter: "", binding: "" });
    if (open && home?._id && typeof discovery?.discover === "function") void runScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps — reset on open only
  }, [open, home?._id]);

  const pick = (row) => {
    setPickedId((_current) => (_current === row._id ? null : row._id));
    setPhase(null);
    setOutcome(null);
    setError("");
    setDraft({
      name: row.name ?? "",
      areaId: "",
      capabilities: Array.isArray(row.capabilities) ? [...row.capabilities] : [],
      credentials: {},
    });
  };

  const toggleCapability = (capability) => setDraft((current) => ({
    ...current,
    capabilities: current.capabilities.includes(capability)
      ? current.capabilities.filter((item) => item !== capability)
      : [...current.capabilities, capability],
  }));

  const submitConfirm = async () => {
    if (!candidate || !draft.areaId) return;
    setConfirming(true);
    setError("");
    try {
      const result = await discovery.confirm(home._id, {
        candidateId: candidate._id,
        areaId: draft.areaId,
        name: draft.name.trim() || undefined,
        capabilities: draft.capabilities,
        credentials: Object.keys(draft.credentials).length ? draft.credentials : undefined,
      });
      setOutcome(result?.read ?? { outcome: "failed", reason: "The device didn't report its state." });
      await onAdded?.();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setConfirming(false);
    }
  };

  const submitManual = async () => {
    const capabilities = [
      ...manualDraft.capabilities,
      ...manualDraft.extraCapabilities.split(",").map((item) => item.trim()).filter(Boolean),
    ];
    await onManual({
      name: manualDraft.name.trim(),
      areaId: manualDraft.areaId,
      capabilities,
      adapter: { name: manualDraft.adapter.trim(), binding: manualDraft.binding.trim() || manualDraft.name.trim() },
    });
    closeDialog();
  };

  const busy = scan.loading || confirming;

  return (
    <Dialog open={open} onClose={closeDialog} fullWidth maxWidth="sm">
      <DialogTitle>Add a device</DialogTitle>
      <DialogContent>
        {!manual && (
          <>
            <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
              Porchlight scans the home network and proposes the devices it finds — you confirm what joins. Nothing joins without your confirmation.
            </Typography>
            {scan.loading && (
              <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 2 }}>
                <CircularProgress size={18} />
                <Typography variant="body2" sx={{ color: "text.secondary" }}>Scanning the home network…</Typography>
              </Stack>
            )}
            {scan.error && <Alert severity="warning" sx={{ mt: 2 }}>{scan.error}</Alert>}
            {!scan.loading && !scan.error && (scan.candidates?.length ?? 0) === 0 && (
              <Box sx={{ mt: 2 }}>
                <ExplainedEmpty
                  title="Discovery didn't see any devices yet"
                  reason="Make sure the device is powered on and connected to this home's network, then scan again — or add it with manual entry below."
                />
                <Box sx={{ mt: 1.5 }}>
                  <Button size="small" startIcon={<RefreshOutlined />} onClick={runScan}>Scan again</Button>
                </Box>
              </Box>
            )}
            {(scan.candidates ?? []).map((row) => (
              <Paper
                key={row._id}
                elevation={0}
                onClick={() => pick(row)}
                sx={{
                  p: 1.5, mb: 1, borderRadius: 3, cursor: "pointer",
                  border: "1px solid",
                  borderColor: row._id === pickedId ? "primary.main" : "var(--porch-border)",
                  bgcolor: "var(--porch-surface)",
                }}
              >
                <Stack direction="row" alignItems="center" justifyContent="space-between">
                  <Box>
                    <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                      {row.name || row.vendor || row.deviceClass || "Found device"}
                    </Typography>
                    <Typography variant="caption" sx={{ color: "text.secondary" }}>
                      {[row.vendor, row.deviceClass, protocolLabel(row.protocol)].filter(Boolean).join(" · ")}
                    </Typography>
                  </Box>
                  <Stack direction="row" spacing={0.75}>
                    {(row.capabilities ?? []).slice(0, 4).map((capability) => (
                      <Chip key={capability} size="small" variant="outlined" label={capabilityLabel(capability)} />
                    ))}
                  </Stack>
                </Stack>
              </Paper>
            ))}
            {candidate && (
              <Paper elevation={0} sx={{ p: 2, mt: 1.5, borderRadius: 3, border: "1px solid", borderColor: "var(--porch-border)", bgcolor: "var(--porch-surface)" }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Confirm {candidate.name || candidate.vendor || "this device"}</Typography>
                <TextField
                  margin="dense" size="small" label="Device name" fullWidth
                  value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                  placeholder="Any household label works"
                />
                <FormControl fullWidth margin="dense" size="small">
                  <InputLabel>Area</InputLabel>
                  <Select value={draft.areaId} label="Area" onChange={(event) => setDraft((current) => ({ ...current, areaId: event.target.value }))}>
                    {areas.map((area) => <MenuItem key={area._id} value={area._id}>{area.name}</MenuItem>)}
                  </Select>
                </FormControl>
                <Stack direction="row" spacing={0.75} sx={{ mt: 1, flexWrap: "wrap", rowGap: 0.75 }}>
                  {DEVICE_CAPABILITIES.map((capability) => (
                    <Chip
                      key={capability}
                      size="small"
                      variant="outlined"
                      label={capabilityLabel(capability)}
                      clickable
                      color={draft.capabilities.includes(capability) ? "primary" : "default"}
                      onClick={() => toggleCapability(capability)}
                    />
                  ))}
                </Stack>
                {(!candidate.capabilities?.length) && (
                  <Typography variant="caption" sx={{ color: "text.secondary", display: "block", mt: 0.5 }}>
                    The device didn't report what it can do — pick its abilities here.
                  </Typography>
                )}
                {candidate.requiresCredentials && (
                  (candidate.credentialFields ?? []).filter((field) => !candidate.credentialsKnown || candidate.credentialTransient).map((field) => (
                    <TextField
                      key={field.name}
                      margin="dense" size="small" fullWidth
                      label={field.label ?? field.name}
                      value={draft.credentials[field.name] ?? ""}
                      onChange={(event) => setDraft((current) => ({ ...current, credentials: { ...current.credentials, [field.name]: event.target.value } }))}
                      helperText="Asked once — stored on this hub alone."
                    />
                  ))
                )}
                {candidate.requiresCredentials && candidate.credentialsKnown && !candidate.credentialTransient && (
                  <Typography variant="caption" sx={{ color: "text.secondary", display: "block", mt: 0.5 }}>
                    Using the credentials Porchlight already remembers for this device.
                  </Typography>
                )}
                {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
                {outcome && (
                  <Alert severity={outcome.outcome === "confirmed" ? "success" : "info"} sx={{ mt: 1.5 }}>
                    {outcome.outcome === "confirmed"
                      ? "Added — the device reported its current state."
                      : `Added — it hasn't reported its state yet (${outcome.reason ?? "unreachable"}), so it shows as stale until it answers.`}
                  </Alert>
                )}
                {confirming && (
                  // The hub's own phase, in family language — loading until the
                  // confirm call answers; never a verdict by itself.
                  <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mt: 1.5 }}>
                    <CircularProgress size={16} />
                    <Typography variant="body2" sx={{ color: "text.secondary" }}>
                      {phase ?? "Confirming with the device…"}
                    </Typography>
                  </Stack>
                )}
                <Button
                  variant="contained" fullWidth sx={{ mt: confirming ? 1 : 1.5 }}
                  disabled={busy || !draft.areaId}
                  onClick={submitConfirm}
                >
                  {confirming ? "Confirming…" : outcome?.outcome === "confirmed" ? "Closed — Add another" : "Confirm device"}
                </Button>
              </Paper>
            )}
            <Divider sx={{ mt: 2.5 }} />
            <Typography variant="caption" sx={{ color: "text.secondary", display: "block", mt: 1.5 }}>
              Discovery can't see your device? Manual entry is the fallback — you name what it is and how it connects.
            </Typography>
            <Button size="small" onClick={() => setManual(true)}>Add manually instead</Button>
          </>
        )}
        {manual && (
          <>
            <TextField autoFocus margin="dense" label="Device name" fullWidth value={manualDraft.name} onChange={(event) => setManualDraft((current) => ({ ...current, name: event.target.value }))} />
            <FormControl fullWidth margin="dense">
              <InputLabel>Area</InputLabel>
              <Select value={manualDraft.areaId} label="Area" onChange={(event) => setManualDraft((current) => ({ ...current, areaId: event.target.value }))}>
                {areas.map((area) => <MenuItem key={area._id} value={area._id}>{area.name}</MenuItem>)}
              </Select>
            </FormControl>
            <FormControlLabel
              control={<Checkbox checked={manualDraft.capabilities.includes("switch")} onChange={(event) => setManualDraft((current) => ({ ...current, capabilities: event.target.checked ? [...current.capabilities, "switch"] : current.capabilities.filter((item) => item !== "switch") }))} />}
              label="Can switch on and off"
            />
            <FormControlLabel
              control={<Checkbox checked={manualDraft.capabilities.includes("light")} onChange={(event) => setManualDraft((current) => ({ ...current, capabilities: event.target.checked ? [...current.capabilities, "light"] : current.capabilities.filter((item) => item !== "light") }))} />}
              label="Is a light"
            />
            <TextField
              margin="dense" label="Other capabilities (comma-separated)" fullWidth value={manualDraft.extraCapabilities}
              onChange={(event) => setManualDraft((current) => ({ ...current, extraCapabilities: event.target.value }))} placeholder="motion, temperature"
            />
            <TextField margin="dense" label="Adapter" fullWidth value={manualDraft.adapter} onChange={(event) => setManualDraft((current) => ({ ...current, adapter: event.target.value }))} placeholder="matter" />
            <TextField margin="dense" label="Adapter binding" fullWidth value={manualDraft.binding} onChange={(event) => setManualDraft((current) => ({ ...current, binding: event.target.value }))} placeholder="matter-node-1" />
            {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
            <Button size="small" sx={{ mt: 1 }} onClick={() => { setManual(false); setError(""); }}>Back to the scan</Button>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={closeDialog}>{outcome?.outcome === "confirmed" ? "Done" : "Cancel"}</Button>
        {manual && (
          <Button
            variant="contained"
            disabled={busy || !manualDraft.name.trim() || !manualDraft.areaId || !manualDraft.adapter.trim()}
            onClick={submitManual}
          >
            {busy ? <CircularProgress size={18} /> : "Register"}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

/**
 * The discovery-first add-camera dialog (PORCH-160, PRD 2: discovery first,
 * never URL entry). On open it scans the home network for camera-class
 * services (ONVIF first-class, camera-class mDNS/SSDP, RTSP probing of the
 * discovered hosts) and proposes candidates by name, vendor, and the stream
 * paths the scan actually observed; confirming one collects ONLY what it
 * needs — the covering area, and the camera's credentials once when it
 * demands them — then the hub onboards through engine RTSP validation, a
 * live-video verify, recording enable, and the area association, exactly
 * like a manual add. Manual stream-URL entry is the named fallback reached
 * from the bottom of this dialog, never the front door, and no flow screen
 * takes a stream URL as owner input until the fallback is chosen.
 */
function AddCameraDiscoveryDialog({
  open, home, areas, cameraDiscovery, onManual, onAdded, closeDialog,
}) {
  const [scan, setScan] = useState({ loading: false, error: "", candidates: [], scans: [] });
  const [pickedId, setPickedId] = useState(null);
  const [draft, setDraft] = useState({ name: "", areaId: "", streamUrl: "", credentials: {} });
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [manualDraft, setManualDraft] = useState({ name: "", areaId: "", rtsp: "" });

  const candidate = (scan.candidates ?? []).find((row) => row._id === pickedId) ?? null;

  const runScan = async () => {
    setScan({ loading: true, error: "", candidates: [], scans: [] });
    setPickedId(null);
    setOutcome(null);
    setError("");
    try {
      const result = await cameraDiscovery.discover(home._id);
      const rows = Array.isArray(result?.candidates) ? result.candidates : [];
      setScan({ loading: false, error: "", candidates: rows, scans: result?.scans ?? [] });
    } catch (cause) {
      setScan({ loading: false, error: messageOf(cause), candidates: [], scans: [] });
    }
  };

  useEffect(() => {
    // Every open starts fresh: a new scan first — discovery is the front door.
    setScan({ loading: false, error: "", candidates: [], scans: [] });
    setPickedId(null);
    setDraft({ name: "", areaId: "", streamUrl: "", credentials: {} });
    setOutcome(null);
    setError("");
    setManual(false);
    setManualDraft({ name: "", areaId: "", rtsp: "" });
    if (open && home?._id && typeof cameraDiscovery?.discover === "function") void runScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps — reset on open only
  }, [open, home?._id]);

  const pick = (row) => {
    setPickedId((_current) => (_current === row._id ? null : row._id));
    setOutcome(null);
    setError("");
    setDraft({ name: row.name ?? "", areaId: "", streamUrl: "", credentials: {} });
  };

  const submitConfirm = async () => {
    if (!candidate) return;
    setConfirming(true);
    setError("");
    try {
      const result = await cameraDiscovery.confirm(home._id, {
        candidateId: candidate._id,
        areaId: draft.areaId || null,
        name: draft.name.trim() || undefined,
        streamUrl: draft.streamUrl || undefined,
        credentials: Object.keys(draft.credentials).length ? draft.credentials : undefined,
      });
      setOutcome(result?.video ?? { outcome: "unavailable", reason: "the live feed didn't answer yet" });
      await onAdded?.();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setConfirming(false);
    }
  };

  const submitManual = async () => {
    setError("");
    try {
      await onManual({ name: manualDraft.name.trim(), areaId: manualDraft.areaId || null, rtsp: manualDraft.rtsp.trim() });
      await onAdded?.();
      closeDialog();
    } catch (cause) {
      setError(messageOf(cause));
    }
  };

  const busy = scan.loading || confirming;

  return (
    <Dialog open={open} onClose={closeDialog} fullWidth maxWidth="sm">
      <DialogTitle>Add a camera</DialogTitle>
      <DialogContent>
        {!manual && (
          <>
            <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
              Porchlight scans the home network for cameras and proposes what it finds — you confirm what joins. Nothing joins without your confirmation.
            </Typography>
            {scan.loading && (
              <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 2 }}>
                <CircularProgress size={18} />
                <Typography variant="body2" sx={{ color: "text.secondary" }}>Scanning the home network for cameras…</Typography>
              </Stack>
            )}
            {scan.error && <Alert severity="warning" sx={{ mt: 2 }}>{scan.error}</Alert>}
            {!scan.loading && !scan.error && (scan.candidates?.length ?? 0) === 0 && (
              <Box sx={{ mt: 2 }}>
                <ExplainedEmpty
                  title="Discovery didn't see any cameras yet"
                  reason="Make sure the camera is powered on and connected to this home's network, then scan again — or add it with manual entry below."
                />
                <Box sx={{ mt: 1.5 }}>
                  <Button size="small" startIcon={<RefreshOutlined />} onClick={runScan}>Scan again</Button>
                </Box>
              </Box>
            )}
            {(scan.candidates ?? []).map((row) => (
              <Paper
                key={row._id}
                elevation={0}
                onClick={() => pick(row)}
                sx={{
                  p: 1.5, mb: 1, borderRadius: 3, cursor: "pointer",
                  border: "1px solid",
                  borderColor: row._id === pickedId ? "primary.main" : "var(--porch-border)",
                  bgcolor: "var(--porch-surface)",
                }}
              >
                <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                  {row.name || row.vendor || row.address || "Found camera"}
                </Typography>
                <Typography variant="caption" sx={{ color: "text.secondary" }}>
                  {[row.vendor, row.deviceClass, protocolLabel(row.protocol)].filter(Boolean).join(" · ")}
                </Typography>
                {(row.streamUrls ?? []).slice(0, 2).map((url) => (
                  <Typography key={url} variant="caption" sx={{ display: "block", color: "text.secondary" }}>
                    Stream path found: {url}
                  </Typography>
                ))}
              </Paper>
            ))}
            {candidate && (
              <Paper elevation={0} sx={{ p: 2, mt: 1.5, borderRadius: 3, border: "1px solid", borderColor: "var(--porch-border)", bgcolor: "var(--porch-surface)" }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Confirm {candidate.name || candidate.vendor || "this camera"}</Typography>
                <TextField
                  margin="dense" size="small" label="Camera name" fullWidth
                  value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                  placeholder="Any household label works"
                />
                <FormControl fullWidth margin="dense" size="small">
                  <InputLabel>Covering area</InputLabel>
                  <Select
                    value={draft.areaId} label="Covering area"
                    onChange={(event) => setDraft((current) => ({ ...current, areaId: event.target.value }))}
                  >
                    <MenuItem value=""><em>None</em></MenuItem>
                    {areas.map((area) => <MenuItem key={area._id} value={area._id}>{area.name}</MenuItem>)}
                  </Select>
                </FormControl>
                {(candidate.streamUrls ?? []).length > 1 && (
                  <FormControl fullWidth margin="dense" size="small">
                    <InputLabel>Stream path</InputLabel>
                    <Select
                      value={draft.streamUrl || candidate.streamUrls[0]} label="Stream path"
                      onChange={(event) => setDraft((current) => ({ ...current, streamUrl: event.target.value }))}
                    >
                      {candidate.streamUrls.map((url) => <MenuItem key={url} value={url}>{url}</MenuItem>)}
                    </Select>
                  </FormControl>
                )}
                {candidate.requiresCredentials && (
                  (candidate.credentialFields ?? []).filter((field) => !candidate.credentialsKnown).map((field) => (
                    <TextField
                      key={field.name}
                      margin="dense" size="small" fullWidth
                      label={field.label ?? field.name}
                      value={draft.credentials[field.name] ?? ""}
                      onChange={(event) => setDraft((current) => ({ ...current, credentials: { ...current.credentials, [field.name]: event.target.value } }))}
                      helperText="Asked once — stored on this hub alone."
                    />
                  ))
                )}
                {candidate.requiresCredentials && candidate.credentialsKnown && (
                  <Typography variant="caption" sx={{ color: "text.secondary", display: "block", mt: 0.5 }}>
                    Using the credentials Porchlight already remembers for this camera.
                  </Typography>
                )}
                {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
                {outcome && (
                  <Alert severity={outcome.outcome === "verified" ? "success" : "info"} sx={{ mt: 1.5 }}>
                    {outcome.outcome === "verified"
                      ? "Added — the camera validated and its live feed answered."
                      : `Added — the live feed hasn't been verified yet (${outcome.reason ?? "unreachable"}). The feed will explain its state on the cameras surface.`}
                  </Alert>
                )}
                <Button
                  variant="contained" fullWidth sx={{ mt: 1.5 }}
                  disabled={busy || Boolean(outcome)}
                  onClick={submitConfirm}
                >
                  {busy ? <CircularProgress size={18} /> : "Confirm camera"}
                </Button>
              </Paper>
            )}
            <Divider sx={{ mt: 2.5 }} />
            <Typography variant="caption" sx={{ color: "text.secondary", display: "block", mt: 1.5 }}>
              Discovery can't see your camera? Manual stream-URL entry is the fallback — for cameras the scan cannot find.
            </Typography>
            <Button size="small" onClick={() => setManual(true)}>Add manually instead</Button>
          </>
        )}
        {manual && (
          <>
            <Typography variant="caption" sx={{ color: "text.secondary", display: "block", mb: 1 }}>
              Manual entry — the fallback for cameras discovery cannot see.
            </Typography>
            <TextField autoFocus margin="dense" size="small" label="Camera name" fullWidth value={manualDraft.name} onChange={(event) => setManualDraft((current) => ({ ...current, name: event.target.value }))} />
            <FormControl fullWidth margin="dense" size="small">
              <InputLabel>Covering area</InputLabel>
              <Select
                value={manualDraft.areaId} label="Covering area"
                onChange={(event) => setManualDraft((current) => ({ ...current, areaId: event.target.value }))}
              >
                <MenuItem value=""><em>None</em></MenuItem>
                {areas.map((area) => <MenuItem key={area._id} value={area._id}>{area.name}</MenuItem>)}
              </Select>
            </FormControl>
            <TextField
              margin="dense" size="small" label="Stream URL (RTSP)" fullWidth value={manualDraft.rtsp}
              onChange={(event) => setManualDraft((current) => ({ ...current, rtsp: event.target.value }))}
              helperText="The camera engine validates this before the camera joins the home."
            />
            {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
            <Button size="small" sx={{ mt: 1 }} onClick={() => { setManual(false); setError(""); }}>Back to the scan</Button>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={closeDialog}>{outcome ? "Done" : "Cancel"}</Button>
        {manual && (
          <Button
            variant="contained"
            disabled={busy || !manualDraft.name.trim() || !manualDraft.rtsp.trim()}
            onClick={submitManual}
          >
            {busy ? <CircularProgress size={18} /> : "Add camera"}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function HomeDialogs({
  dialog, busy, dialogError, closeDialog,
  home, areas, controllableDevices, devices, scenes, families,
  memberNames = null, loadCandidates = null,
  deviceDiscovery = null, onDiscovered = null,
  onCreateHome, onRenameHome, onAddArea, onAddDevice, onAddScene, onAddAutomation,
  onCreateGrant,
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("room");
  const [areaId, setAreaId] = useState("");
  const [actionRows, setActionRows] = useState([{ deviceId: "", command: "" }]);
  const [eventClass, setEventClass] = useState("vehicle");
  const [afterDark, setAfterDark] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  // PORCH-138 drafts: the visit grant (person or family, scope picks,
  // checkout) and the family organizer's create form.
  const [visitKind, setVisitKind] = useState("person");
  const [granteeDid, setGranteeDid] = useState("");
  const [visitFamilyId, setVisitFamilyId] = useState("");
  const [devicePicks, setDevicePicks] = useState({});
  const [scenePicks, setScenePicks] = useState({});
  const [areaPicks, setAreaPicks] = useState({});
  const [checkout, setCheckout] = useState("");
  // PORCH-159: the visit's person entry rides the shared add-user picker —
  // no grant surface collects a Porchlight DID. The picked grantee's
  // family-facing name rides beside the DID the write needs; the surface
  // shows the name, never the identity reference.
  const [granteeName, setGranteeName] = useState("");
  const [granteePickOpen, setGranteePickOpen] = useState(false);

  useEffect(() => {
    // Each open starts from the dialog's own resting draft.
    setName("");
    setKind("room");
    setAreaId("");
    if (controllableDevices.length) {
      setActionRows([{ deviceId: controllableDevices[0]._id, command: "turnOn" }]);
    } else {
      setActionRows([{ deviceId: "", command: "" }]);
    }
    setEventClass("vehicle");
    setAfterDark(false);
    setFrom("");
    setTo("");
    setVisitKind("person");
    setGranteeDid("");
    setGranteeName("");
    setGranteePickOpen(false);
    setVisitFamilyId("");
    setDevicePicks({});
    setScenePicks({});
    setAreaPicks({});
    setCheckout("");
  }, [dialog]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickedScopes = (picks, rows, resourceType) =>
    rows.filter((row) => picks[row._id]).map((row) => ({
      resourceType,
      resourceRef: row._id,
      verbs: picks[row._id] === "both" ? ["view", "control"] : ["view"],
    }));
  const grantScopeCount =
    pickedScopes(devicePicks, devices ?? [], "device").length
    + pickedScopes(scenePicks, scenes ?? [], "scene").length
    + pickedScopes(areaPicks, areas ?? [], "area").length;
  const grantTargetReady =
    (visitKind === "person" ? granteeDid.trim().length > 0 : Boolean(visitFamilyId)) && checkout.length > 0;

  const errorLine = dialogError && <Alert severity="warning" sx={{ mt: 2 }}>{dialogError}</Alert>;
  const open = (key) => dialog === key;

  return (
    <>
      {/* Create home */}
      <Dialog open={open("create-home")} onClose={closeDialog} fullWidth maxWidth="xs">
        <DialogTitle>Create a home</DialogTitle>
        <DialogContent>
          <TextField autoFocus margin="dense" label="Home name" fullWidth value={name} onChange={(event) => setName(event.target.value)} />
          {errorLine}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>Cancel</Button>
          <Button variant="contained" disabled={busy || !name.trim()} onClick={() => onCreateHome({ name })}>
            {busy ? <CircularProgress size={18} /> : "Create"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Rename home (owner only — the button that opens it is owner-gated) */}
      <Dialog open={open("rename-home")} onClose={closeDialog} fullWidth maxWidth="xs">
        <DialogTitle>Rename {home?.name || "this home"}</DialogTitle>
        <DialogContent>
          <TextField autoFocus margin="dense" label="New name" fullWidth value={name} onChange={(event) => setName(event.target.value)} />
          {errorLine}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>Cancel</Button>
          <Button variant="contained" disabled={busy || !name.trim()} onClick={() => onRenameHome({ name })}>
            {busy ? <CircularProgress size={18} /> : "Rename"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Add area */}
      <Dialog open={open("add-area")} onClose={closeDialog} fullWidth maxWidth="xs">
        <DialogTitle>Add an area</DialogTitle>
        <DialogContent>
          <TextField autoFocus margin="dense" label="Area name" fullWidth value={name} onChange={(event) => setName(event.target.value)} />
          <FormControl fullWidth margin="dense">
            <InputLabel>Kind</InputLabel>
            <Select value={kind} label="Kind" onChange={(event) => setKind(event.target.value)}>
              <MenuItem value="room">Room</MenuItem>
              <MenuItem value="outdoor">Outdoor area</MenuItem>
            </Select>
          </FormControl>
          {errorLine}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>Cancel</Button>
          <Button variant="contained" disabled={busy || !name.trim()} onClick={() => onAddArea({ name, kind })}>
            {busy ? <CircularProgress size={18} /> : "Add area"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Add device — discovery first (PORCH-161): the scan proposes
          candidates; manual entry lives inside it as the named fallback. */}
      <AddDeviceDialog
        open={open("add-device")}
        home={home}
        areas={areas}
        discovery={deviceDiscovery}
        onManual={onAddDevice}
        onAdded={onDiscovered}
        closeDialog={closeDialog}
      />

      {/* New scene */}
      <Dialog open={open("add-scene")} onClose={closeDialog} fullWidth maxWidth="sm">
        <DialogTitle>New scene</DialogTitle>
        <DialogContent>
          <TextField autoFocus margin="dense" label="Scene name" fullWidth value={name} onChange={(event) => setName(event.target.value)} />
          <Box sx={{ mt: 2 }}>
            <ActionRows devices={controllableDevices} rows={actionRows} setRows={setActionRows} />
          </Box>
          {errorLine}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>Cancel</Button>
          <Button
            variant="contained"
            disabled={busy || !name.trim() || !actionRows.some((row) => row.deviceId && row.command)}
            onClick={() => onAddScene({ name, rows: actionRows })}
          >
            {busy ? <CircularProgress size={18} /> : "Save scene"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* New automation */}
      <Dialog open={open("add-automation")} onClose={closeDialog} fullWidth maxWidth="sm">
        <DialogTitle>New automation</DialogTitle>
        <DialogContent>
          <TextField autoFocus margin="dense" label="Automation name" fullWidth value={name} onChange={(event) => setName(event.target.value)} />
          <FormControl fullWidth margin="dense">
            <InputLabel>When this happens</InputLabel>
            <Select value={eventClass} label="When this happens" onChange={(event) => setEventClass(event.target.value)}>
              {EVENT_CLASSES.map((value) => <MenuItem key={value} value={value}>{EVENT_CLASS_LABELS[value]}</MenuItem>)}
            </Select>
          </FormControl>
          <FormControl fullWidth margin="dense">
            <InputLabel>In an area (optional)</InputLabel>
            <Select value={areaId} label="In an area (optional)" onChange={(event) => setAreaId(event.target.value)}>
              <MenuItem value=""><em>Anywhere</em></MenuItem>
              {areas.map((area) => <MenuItem key={area._id} value={area._id}>{area.name}</MenuItem>)}
            </Select>
          </FormControl>
          <FormControlLabel
            control={<Checkbox checked={afterDark} onChange={(event) => setAfterDark(event.target.checked)} />}
            label="Only after dark"
          />
          {!afterDark && (
            <Stack direction="row" spacing={1.5} sx={{ mt: 0.5 }}>
              <TextField label="From (optional)" type="time" fullWidth value={from} onChange={(event) => setFrom(event.target.value)} />
              <TextField label="Until (optional)" type="time" fullWidth value={to} onChange={(event) => setTo(event.target.value)} />
            </Stack>
          )}
          <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>What it does</Typography>
            <ActionRows devices={controllableDevices} rows={actionRows} setRows={setActionRows} />
          </Box>
          {errorLine}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>Cancel</Button>
          <Button
            variant="contained"
            disabled={busy || !name.trim() || !actionRows.some((row) => row.deviceId && row.command)}
            onClick={() => onAddAutomation({ name, eventClass, areaId, afterDark, from, to, rows: actionRows })}
          >
            {busy ? <CircularProgress size={18} /> : "Save automation"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Grant a visit (owner only — the button that opens it is owner-gated).
          The checkout is required; the scope picks carry what the visit may reach. */}
      <Dialog open={open("add-grant")} onClose={closeDialog} fullWidth maxWidth="sm">
        <DialogTitle>Grant a visit</DialogTitle>
        <DialogContent>
          <FormControl fullWidth margin="dense">
            <InputLabel>For whom</InputLabel>
            <Select value={visitKind} label="For whom" onChange={(event) => setVisitKind(event.target.value)}>
              <MenuItem value="person">One person</MenuItem>
              <MenuItem value="family">One family</MenuItem>
            </Select>
          </FormControl>
          {visitKind === "person" ? (
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 1, flexWrap: "wrap", rowGap: 1 }}>
              <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
                {granteeDid
                  ? `Visit for ${granteeName || memberNameOf(memberNames, granteeDid, "A family member")}`
                  : "Grant the visit to one person by name."}
              </Typography>
              <Button size="small" variant="outlined" onClick={() => setGranteePickOpen(true)} autoFocus={visitKind === "person"}>
                {granteeDid ? "Choose someone else" : "Choose a person…"}
              </Button>
            </Stack>
          ) : (
            <>
              <FormControl fullWidth margin="dense">
                <InputLabel>Family</InputLabel>
                <Select value={visitFamilyId} label="Family" onChange={(event) => setVisitFamilyId(event.target.value)}>
                  {(families ?? []).map((family) => (
                    <MenuItem key={family._id} value={family._id}>{family.name}</MenuItem>
                  ))}
                </Select>
              </FormControl>
              {(families ?? []).length === 0 && (
                <Typography variant="body2" sx={{ color: "text.muted" }}>
                  No families yet — create one in Settings → Social Network → Families, then grant its visit here.
                </Typography>
              )}
            </>
          )}
          <ScopePickRows title="Devices" noneText="No devices yet." rows={devices ?? []} picks={devicePicks} setPicks={setDevicePicks} />
          <ScopePickRows title="Scenes" noneText="No scenes yet." rows={scenes ?? []} picks={scenePicks} setPicks={setScenePicks} />
          <ScopePickRows title="Areas" noneText="No areas yet." rows={areas ?? []} picks={areaPicks} setPicks={setAreaPicks} />
          <TextField
            margin="dense" label="Checkout" type="datetime-local" fullWidth value={checkout}
            onChange={(event) => setCheckout(event.target.value)}
            helperText="The visit ends at this moment — everything it reaches stops working then."
            InputLabelProps={{ shrink: true }}
          />
          {errorLine}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>Cancel</Button>
          <Button
            variant="contained"
            disabled={busy || !grantTargetReady || grantScopeCount === 0}
            onClick={() => onCreateGrant({
              granteeDid: visitKind === "person" ? granteeDid.trim() : undefined,
              familyId: visitKind === "family" ? visitFamilyId : undefined,
              scopes: [
                ...pickedScopes(devicePicks, devices ?? [], "device"),
                ...pickedScopes(scenePicks, scenes ?? [], "scene"),
                ...pickedScopes(areaPicks, areas ?? [], "area"),
              ],
              expiresAt: checkout ? new Date(checkout).toISOString() : null,
            })}
          >
            {busy ? <CircularProgress size={18} /> : "Grant the visit"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* PORCH-159: the visit's person choice rides the shared add-user
          picker; the grant write resolves names to identities hub-side. */}
      {loadCandidates && <AddUserPicker
        open={granteePickOpen}
        onClose={() => setGranteePickOpen(false)}
        title="Grant the visit to…"
        subtitle="Search the hub's identities by name."
        confirmLabel="Grant to this person"
        single
        loadCandidates={loadCandidates}
        onConfirm={(rows) => {
          const row = rows[0];
          setGranteeDid(row?.did ?? "");
          setGranteeName(row?.name ?? "");
          setGranteePickOpen(false);
        }}
      />}
    </>
  );
}

const EVENT_CLASS_LABELS = { vehicle: "A vehicle", person: "A person", animal: "An animal", button: "A button press", door: "A door" };

/** The Home tab's whole surface, for any signed-in connection — the module
 * never gates on social bootstrap; homes and the active home ride this
 * screen's own fetch state plus the origin-scoped active-home memory. */
// PORCH-139 (below): the cameras surface's dialogs and the surface itself.
// Pure logic and copy ride camera-model.js; the wire rides home-actions.js
// through the shared actions object.

const CAMERAS_LIMIT = 20;

function FeedTile({ feed, origin, token, homeId, onOpen, audioOn, toggleAudio }) {
  const playState = feedPlayState(feed);
  const sx = { aspectRatio: inlineAspectRatio(feed), width: "100%", bgcolor: "var(--porch-subtle)" };
  return (
    <Paper elevation={0} sx={{ p: 1, borderRadius: 3, border: "1px solid", borderColor: "var(--porch-border)" }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.5 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{feed.name || "Camera"}</Typography>
        {playState.kind === "live" && (
          <Stack direction="row" spacing={0.5} alignItems="center">
            <IconButton size="small" onClick={() => toggleAudio(feed._id)} aria-label={audioOn ? "Mute feed" : "Unmute feed"}>
              {audioOn ? "🔊" : "🔇"}
            </IconButton>
            <IconButton size="small" onClick={() => onOpen(feed)} aria-label="Open full-screen viewer">⤢</IconButton>
          </Stack>
        )}
      </Stack>
      {playState.kind === "live" ? (
        <Box
          component="video"
          src={mediaUrl({ origin, homeId, cameraId: feed._id, path: feed.live?.path, token })}
          autoPlay
          loop
          playsInline
          muted={!audioOn}
          sx={sx}
          onClick={() => onOpen(feed)}
        />
      ) : (
        <Box sx={{ ...sx, display: "grid", placeItems: "center", textAlign: "center", p: 2 }}>
          <Typography variant="body2" sx={{ color: "text.secondary" }}>{playState.copy}</Typography>
        </Box>
      )}
      {playState.kind === "live" && playState.note && (
        <Typography variant="caption" sx={{ display: "block", mt: 0.5, color: "text.secondary" }}>{playState.note}</Typography>
      )}
      <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }}>
        {healthNotes(feed).find((row) => row.plane === "detection" && row.state === "unhealthy")?.note ?? ""}
      </Typography>
    </Paper>
  );
}

function CameraViewer({ feed, origin, token, homeId, onClose }) {
  const sx = {
    aspectRatio: viewerAspectRatio(feed),
    maxWidth: "100%",
    maxHeight: { xs: "70vh", md: "80vh" },
    width: "100%",
    bgcolor: "black",
    borderRadius: 2,
  };
  return (
    <Dialog open onClose={onClose} maxWidth="lg">
      <DialogTitle>{feed.name || "Camera"}</DialogTitle>
      <DialogContent>
        <Box
          component="video"
          src={mediaUrl({ origin, homeId, cameraId: feed._id, path: feed.live?.path, token })}
          autoPlay
          loop
          playsInline
          controls
          sx={sx}
        />
      </DialogContent>
    </Dialog>
  );
}

function CameraAccessPanel({ home, actions, origin, ownerHere, navigate = null }) {
  const [rows, setRows] = useState([]);
  const [names, setNames] = useState(null);
  const [pickOpen, setPickOpen] = useState(false);
  const [pendingDid, setPendingDid] = useState("");
  const [error, setError] = useState("");
  const load = async () => {
    try {
      const result = await actions.loadCameraAccess(home._id);
      setRows(Array.isArray(result?.access) ? result.access : []);
    } catch (failure) {
      setRows([]);
      setError(messageOf(failure));
    }
  };
  const loadNames = async () => {
    if (typeof actions.loadMemberNames !== "function") return;
    try {
      const result = await actions.loadMemberNames();
      setNames(Array.isArray(result?.members) ? result.members : []);
    } catch { /* the chips degrade to the family-language fallback */ }
  };
  useEffect(() => {
    if (ownerHere) { load(); loadNames(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home._id, ownerHere]);
  if (!ownerHere) return null;
  const grant = async (did) => {
    setError("");
    try {
      await actions.grantCameraAccess({ homeId: home._id, did });
      setPendingDid("");
      await load();
    } catch (failure) {
      setError(messageOf(failure));
    }
  };
  const revoke = async (accessId) => {
    setError("");
    try {
      await actions.revokeCameraAccess(accessId);
      await load();
    } catch (failure) {
      setError(messageOf(failure));
    }
  };
  return (
    <Box sx={{ mt: 2 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>Camera access — separate from visit grants</Typography>
      <Typography variant="caption" sx={{ color: "text.secondary" }}>
        Home members reach cameras only with this authorization; visit grants never carry cameras.
      </Typography>
      {error && <Alert severity="warning" sx={{ mt: 1 }}>{error}</Alert>}
      {rows.map((row) => (
        // PORCH-159 DID visibility law: an access row renders the member's
        // family-facing name — never the identity reference.
        <Stack key={row._id} direction="row" spacing={1} alignItems="center" sx={{ mt: 0.75 }}>
          <Chip size="small" label={row.revokedAt ? `Ended · ${memberNameOf(names, row.did, "A member")}` : memberNameOf(names, row.did, "A member")} />
          {!row.revokedAt && <Button size="small" onClick={() => revoke(row._id)}>End camera access</Button>}
        </Stack>
      ))}
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 1 }}>
        <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
          {pendingDid ? `Camera access for ${memberNameOf(names, pendingDid, "A member")}` : "Grant a home member camera access by name."}
        </Typography>
        {pendingDid && <Button size="small" variant="outlined" onClick={() => grant(pendingDid)}>Confirm camera access</Button>}
        <Button size="small" startIcon={<AddOutlined />} onClick={() => setPickOpen(true)}>
          {pendingDid ? "Choose someone else" : "Choose a member…"}
        </Button>
      </Stack>
      {typeof actions.loadMemberNames === "function" && <AddUserPicker
        open={pickOpen}
        onClose={() => setPickOpen(false)}
        title="Grant camera access to…"
        subtitle="Camera access is its own grant class — separate from visit grants. Pick the member by name."
        confirmLabel="Choose this member"
        single
        filter={(candidates) => candidates.filter((row) => !rows.some((entry) => entry.did === row.did && !entry.revokedAt))}
        loadCandidates={(q) => actions.loadMemberNames(q).then((result) => ({ candidates: (Array.isArray(result?.members) ? result.members : []).map((member) => ({ did: member.did, name: member.name, role: member.role })) }))}
        onConfirm={(picked) => {
          const row = picked[0];
          setPendingDid(row?.did ?? "");
          setPickOpen(false);
        }}
      />}
    </Box>
  );
}

function CamerasSurface({ home, areas, actions, ownerHere, origin, navigate = null, initialWizardOpen = false }) {
  const [cameras, setCameras] = useState([]);
  const [token, setToken] = useState(null);
  const [error, setError] = useState("");
  const [events, setEvents] = useState([]);
  const [eventsError, setEventsError] = useState("");
  const [viewer, setViewer] = useState(null);
  const [audio, setAudio] = useState({});
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState("");
  const [seekCameraId, setSeekCameraId] = useState("");
  const [seekAt, setSeekAt] = useState("");
  const [seekResult, setSeekResult] = useState(null);
  // PORCH-141: the recognition annotation join — names by entry id plus the
  // annotation rows themselves. Absent plane or switch off: the decoration
  // degrades quietly to nothing while the events' factual copy stands.
  const [recognitions, setRecognitions] = useState({ names: {}, annotations: [] });

  const homeId = home?._id;
  const reload = async () => {
    if (!homeId) return;
    setError("");
    try {
      const session = await actions.openViewSession(homeId);
      setToken(session?.token ?? null);
      setCameras(Array.isArray(session?.cameras) ? session.cameras : []);
    } catch (failure) {
      setToken(null);
      setCameras([]);
      setError(messageOf(failure));
    }
    try {
      const result = await actions.loadCameraEvents(homeId, { limit: CAMERAS_LIMIT });
      setEvents(Array.isArray(result?.events) ? result.events : []);
      setEventsError("");
    } catch (failure) {
      setEvents([]);
      setEventsError(messageOf(failure));
    }
    // Reading is not recognition (ac-6): the annotation join works while the
    // switch is off, and a plane-less older hub leaves it empty.
    try {
      const [notes, registry] = await Promise.all([actions.loadAnnotations(homeId), actions.loadEntries(homeId)]);
      setRecognitions({ names: namesByEntryId(registry?.entries), annotations: notes?.annotations ?? [] });
    } catch {
      setRecognitions({ names: {}, annotations: [] });
    }
  };

  useEffect(() => {
    setCameras([]);
    setEvents([]);
    setToken(null);
    setSeekResult(null);
    reload();
    return () => {};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeId]);

  const toggleAudio = (cameraId) => setAudio((current) => ({ ...current, [cameraId]: !current[cameraId] }));

  // PORCH-160: manual entry is the add-camera dialog's named fallback —
  // the owner's stream-URL input reaches the hub only after the fallback
  // was chosen; the engine validates it before the camera joins the home.
  const addManualCamera = ({ name, areaId, rtsp } = {}) => {
    setAddError("");
    return actions.addCamera({ homeId, name, areaId: areaId || null, rtsp }).catch((failure) => {
      setAddError(messageOf(failure));
      throw failure;
    });
  };
  const cameraDiscovery = ownerHere && actions?.discoverCameras && actions?.confirmDiscoveredCamera
    ? { discover: actions.discoverCameras, confirm: actions.confirmDiscoveredCamera }
    : null;

  // PORCH-170: the camera engine's pairing surface — the engine gathers the
  // cameras, so its state is the surface's own banner. The banner comes from
  // engine-model.js; connect and the owner's disconnect ride one dialog.
  // Members carry no engine actions, so their banner explains whose surface
  // connecting is (pairErrorModel's E_NOT_PERMITTED copy) — never a control.
  const [engineStatus, setEngineStatus] = useState({ ready: false, status: null });
  const [engineOpen, setEngineOpen] = useState(false);
  const engineFlow = ownerHere && actions?.engineStatus && actions?.engineScan && actions?.pairEngine && actions?.unpairEngine
    ? { status: actions.engineStatus, scan: actions.engineScan, pair: actions.pairEngine, unpair: actions.unpairEngine }
    : null;

  const loadEngineStatus = async () => {
    if (!homeId || !engineFlow) return;
    try {
      const status = await engineFlow.status(homeId);
      setEngineStatus({ ready: true, status: status ?? null });
    } catch {
      // An unreadable engine answer keeps the surface family-read: the
      // connect entry is the repair path, and the dialog itself surfaces an
      // earned state if the connect fails there.
      setEngineStatus({ ready: true, status: { state: "unpaired", engine: null, reason: null } });
    }
  };

  useEffect(() => {
    setEngineStatus({ ready: false, status: null });
    loadEngineStatus();
    return () => {};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeId, ownerHere]);

  const engineBanner = engineStateModel({ status: engineStatus.status });

  // PORCH-171: the bring-up wizard — the banner's action affords the family
  // path to working cameras, and the surface's empty state points into the
  // same wizard. It derives its own stage on open (engine status → storage
  // answer → first camera), so the banner, the header entry, and the deep
  // link /home/cameras/wizard all resume at the same step. Members carry no
  // wizard (it is the owner's surface), so their banner keeps its plain
  // who-this-belongs-to copy without the action.
  const [wizardOpen, setWizardOpen] = useState(initialWizardOpen);
  const wizardFlow = ownerHere && actions?.engineStatus && actions?.engineScan && actions?.pairEngine
    && actions?.engineStorageStatus && actions?.engineStorageTest && actions?.engineStorageConfigure
    && actions?.discoverCameras && actions?.confirmDiscoveredCamera && actions?.addCamera
    ? {
      engineStatus: actions.engineStatus,
      engineScan: actions.engineScan,
      pairEngine: actions.pairEngine,
      storageStatus: actions.engineStorageStatus,
      storageTest: actions.engineStorageTest,
      storageConfigure: actions.engineStorageConfigure,
      discoverCameras: actions.discoverCameras,
      confirmDiscoveredCamera: actions.confirmDiscoveredCamera,
      addCamera: actions.addCamera,
    }
    : null;
  const wizardEntry = wizardEntryModel();

  const setRecording = async (feed, enabled) => {
    try {
      await actions.setCameraRecording(feed._id, enabled);
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  const bulkRecording = async (enabled) => {
    try {
      await actions.bulkCameraRecording({ homeId, enabled });
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  const seek = async () => {
    setSeekResult(null);
    try {
      if (!seekCameraId || !seekAt) return;
      const at = new Date(seekAt).toISOString();
      const answer = await actions.seekCamera(homeId, { cameraId: seekCameraId, at });
      if (answer?.gap) {
        setSeekResult({ gap: true, copy: gapCopy(answer.gap) });
      } else if (answer?.evidence?.path) {
        setSeekResult({ gap: false, url: mediaUrl({ origin, homeId, cameraId: seekCameraId, path: answer.evidence.path, token }) });
      }
    } catch (failure) {
      setSeekResult({ gap: true, copy: messageOf(failure) });
    }
  };

  const flagEvent = async (event) => {
    try {
      const answer = await actions.flagCameraEvent(event._id);
      setEvents((current) => current.map((row) => (row._id === answer?.event?._id ? answer.event : row)));
      // PORCH-142: a flag is also a correction opportunity — when the event
      // names a camera+track ground, feed its last detection back best-effort
      // (the hub 404s "no recorded detection to feed back" when the detection
      // isn't watchlist-trained, and a failed correction never breaks the
      // flag itself).
      const target = correctionTargetOf(answer?.event ?? event);
      if (target) {
        try {
          await actions.correctFromFlaggedEvent?.({
            homeId,
            cameraId: target.cameraId,
            trackId: target.trackId,
            eventId: (answer?.event ?? event)?._id,
          });
        } catch {}
      }
    } catch (failure) {
      setEventsError(messageOf(failure));
    }
  };

  const anyCameras = cameras.length > 0;

  return (
    <>
      <SectionHeader
        title="Cameras"
        action={(
          ownerHere && (
            <Stack direction="row" spacing={1}>
              <Button size="small" startIcon={<AddOutlined />} onClick={() => setAddOpen(true)}>
                Add camera
              </Button>
              {engineFlow && (
                // PORCH-170: the owner's engine entry. PORCH-171: while the
                // engine isn't connected, that entry IS the wizard door (the
                // banner's action too — one path, never two); connected, it
                // stays the disconnect panel dialog.
                <Button size="small" onClick={() => (engineStatus.status?.state === "connected" ? setEngineOpen(true) : setWizardOpen(true))}>
                  {engineStatus.status?.state === "connected" ? "Camera engine" : "Connect engine"}
                </Button>
              )}
            </Stack>
          )
        )}
      />
      {error && <Alert severity="warning">{error}</Alert>}
      {ownerHere && anyCameras && (
        <Stack direction="row" spacing={1} sx={{ mb: 1 }}>
          <Button size="small" onClick={() => bulkRecording(true)}>All recording on</Button>
          <Button size="small" onClick={() => bulkRecording(false)}>All recording off</Button>
        </Stack>
      )}
      {anyCameras && (
        <Box sx={{ display: "grid", gap: 1.5, gridTemplateColumns: { xs: "1fr", sm: "repeat(2, 1fr)" } }}>
          {cameras.map((feed) => (
            <FeedTile
              key={feed._id} feed={feed} origin={origin} token={token} homeId={homeId}
              onOpen={setViewer} audioOn={audio[feed._id] === true} toggleAudio={toggleAudio}
            />
          ))}
        </Box>
      )}
      {!anyCameras && !error && (
        // PORCH-159: the explained empty — never a blank panel. PORCH-170:
        // when the camera engine itself is unpaired or degraded, its banner
        // IS the surface's connect path (the owner's action opens the engine
        // dialog); a member reads whose surface connecting is. While the
        // engine is connected (or its state hasn't landed yet), the camera
        // empty stands as before.
        engineBanner ? (
          <ExplainedEmpty
            title={engineBanner.title}
            reason={ownerHere
              ? `${engineBanner.reason} ${wizardEntry.reasonSuffix}`
              : pairErrorModel("E_NOT_PERMITTED").copy}
            onAction={ownerHere && wizardFlow ? () => setWizardOpen(true) : null}
            actionLabel={wizardEntry.actionLabel}
          />
        ) : (
          // PORCH-159: for the owner the Add camera control above IS the
          // connect path, so the link points at the settings shelf where
          // camera management lives. PORCH-171: the empty camera surface now
          // POINTS INTO the wizard too — the owner's one family path to
          // working cameras — while members keep the settings link.
          <ExplainedEmpty
            title="Connect cameras to use this"
            reason={ownerHere
              ? "No cameras are connected to this home yet — the live grid, playback, and camera activity all ride connected cameras. The bring-up wizard finishes whatever's left in plain language."
              : "No cameras are connected to this home yet. The family's owner connects them in Settings → Home Management → Camera."}
            onAction={ownerHere && wizardFlow ? () => setWizardOpen(true) : null}
            actionLabel={ownerHere && wizardFlow ? wizardEntry.actionLabel : null}
            to={ownerHere ? null : '/settings/home/camera'}
            navigate={navigate}
          />
        )
      )}
      {ownerHere && anyCameras && (
        <Box sx={{ mt: 1 }}>
          {cameras.map((feed) => (
            <Stack key={feed._id} direction="row" spacing={1} alignItems="center" sx={{ mt: 0.5 }}>
              <Typography variant="caption" sx={{ minWidth: 120 }}>{feed.name || "Camera"}</Typography>
              <Switch
                size="small"
                checked={feed.recordingEnabled === true}
                onChange={(e) => setRecording(feed, e.target.checked)}
                inputProps={{ "aria-label": `Recording for ${feed.name}` }}
              />
              <Typography variant="caption" sx={{ color: "text.secondary" }}>recording {feed.recordingEnabled ? "on" : "off"}</Typography>
            </Stack>
          ))}
        </Box>
      )}

      {/* Owner's camera-authorization panel — the separate grant scope class. */}
      <CameraAccessPanel home={home} actions={actions} origin={origin} ownerHere={ownerHere} navigate={navigate} />

      {/* Playback: seek to a known time on any recorded camera. */}
      {anyCameras && (
        <Box sx={{ mt: 3 }}>
          <Typography variant="h6">Playback</Typography>
          <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }} sx={{ mt: 1 }}>
            <TextField
              select size="small" label="Camera" value={seekCameraId}
              onChange={(e) => setSeekCameraId(e.target.value)} sx={{ minWidth: 200 }}
            >
              {cameras.map((feed) => <MenuItem key={feed._id} value={feed._id}>{feed.name || "Camera"}</MenuItem>)}
            </TextField>
            <TextField
              size="small" type="datetime-local" label="Watch at" value={seekAt}
              onChange={(e) => setSeekAt(e.target.value)} slotProps={{ htmlInput: { step: 60 } }} sx={{ minWidth: 220 }}
            />
            <Button variant="contained" startIcon={<PlayArrowOutlined />} onClick={seek}>Watch</Button>
          </Stack>
          {seekResult?.gap && <Alert severity="info" sx={{ mt: 1.5 }}>{seekResult.copy}</Alert>}
          {seekResult?.url && (
            <Box component="video" src={seekResult.url} controls autoPlay sx={{ mt: 1.5, width: "100%", borderRadius: 2, bgcolor: "black" }} />
          )}
        </Box>
      )}

      {/* Camera activity: the event/alert surface — factual copy, conditional
          interpretive copy, evidence or the explained gap, and the flag. */}
      {anyCameras && (
        <Box sx={{ mt: 3 }}>
          <SectionHeader title="Camera activity" />
          {eventsError && <Alert severity="warning">{eventsError}</Alert>}
          {events.length === 0 && !eventsError && (
            <Typography variant="body2" sx={{ color: "text.secondary" }}>No camera activity yet.</Typography>
          )}
          {events.map((event) => {
            const copy = alertCopy(event);
            const evidence = eventEvidence(event);
            const thumbUrl = evidence.path && evidence.cameraId
              ? mediaUrl({ origin, homeId, cameraId: evidence.cameraId, path: evidence.path, token })
              : null;
            // PORCH-141: the annotated identities — the name plainly for an
            // asserted match, "looks like name (pct%)" otherwise. Unknown
            // sightings have no annotation rows at all.
            const identities = annotationLines(recognitions.names, annotationsForEvent(recognitions.annotations, event)) ?? [];
            return (
              <Paper key={event._id} elevation={0} sx={{ p: 2, mb: 1, borderRadius: 3, border: "1px solid", borderColor: "var(--porch-border)" }}>
                <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={1}>
                  <Box>
                    <Typography variant="body1">{copy.factual}</Typography>
                    {identities.length > 0 && (
                      <Stack direction="row" spacing={0.5} sx={{ mt: 0.5, flexWrap: "wrap", rowGap: 0.5 }}>
                        {identities.map((line, noteIndex) => (
                          <Chip key={noteIndex} size="small" label={line} />
                        ))}
                      </Stack>
                    )}
                    {copy.interpretive && (
                      <Typography variant="body2" sx={{ mt: 0.5, color: "text.secondary" }}>
                        <Chip size="small" label={copy.conditional} sx={{ mr: 0.5 }} />
                        {copy.interpretive}
                      </Typography>
                    )}
                    <Stack direction="row" spacing={0.5} sx={{ mt: 1, flexWrap: "wrap", rowGap: 0.5 }}>
                      <Chip size="small" variant="outlined" label={relativeTime(String(event.startedAt ?? ""))} />
                      {(event.observations ?? []).slice(0, 3).map((obs, index) => (
                        <Chip key={index} size="small" label={`${obs.label} @ ${obs.cameraName ?? "camera"}`} />
                      ))}
                    </Stack>
                  </Box>
                  {!event.flag && <Button size="small" onClick={() => flagEvent(event)}>Not right</Button>}
                  {event.flag && <Chip size="small" label="Flagged" />}
                </Stack>
                {thumbUrl ? (
                  <Box component="img" src={thumbUrl} alt="Event evidence" sx={{ mt: 1, width: "100%", borderRadius: 2 }} />
                ) : (
                  evidence.kind === "gap" && (
                    <Typography variant="caption" sx={{ display: "block", mt: 1, color: "text.secondary" }}>{evidence.copy}</Typography>
                  )
                )}
              </Paper>
            );
          })}
        </Box>
      )}

      {/* Add-camera dialog: discovery first (PORCH-160) — the scan proposes,
          the owner confirms; manual stream-URL entry is the fallback. */}
      {addOpen && (
        <AddCameraDiscoveryDialog
          open={addOpen} home={home} areas={areas}
          cameraDiscovery={cameraDiscovery}
          onManual={addManualCamera}
          onAdded={reload}
          closeDialog={() => setAddOpen(false)}
        />
      )}

      {/* PORCH-170: the engine dialog — scan, pick, confirm with the code the
          engine shows on its own screen; the owner's disconnect affordance
          rides the same panel once the engine is connected. */}
      {engineOpen && (
        <AddEngineDialog
          open={engineOpen} home={home} ownerHere={ownerHere}
          engine={engineFlow}
          onEngineChanged={async () => { await reload(); await loadEngineStatus(); }}
          closeDialog={() => setEngineOpen(false)}
        />
      )}

      {/* PORCH-171: the bring-up wizard — the banner's door. Stage derives
          from the hub's state of record on open (engine → storage → first
          camera), so quitting and returning resumes at the same step. */}
      {wizardOpen && wizardFlow && (
        <CameraBringUpWizard
          open={wizardOpen} home={home} areas={areas} ownerHere={ownerHere}
          flow={wizardFlow} cameraCount={cameras.length}
          closeWizard={() => setWizardOpen(false)}
          onChanged={async () => { await reload(); await loadEngineStatus(); }}
        />
      )}

      {viewer && (
        <CameraViewer feed={viewer} origin={origin} token={token} homeId={homeId} onClose={() => setViewer(null)} />
      )}
    </>
  );
}

// `section` scopes the everyday surface to one ruled sub-nav concern
// (rooms | devices | cameras | automations); `subNav={false}` renders that
// section chrome-less inside the settings/Security shells, where the side-nav
// owns navigation. Access and recent activity stay inside the everyday
// overview (rooms) — they are member-structure and audit, not ruled sub-nav
// items.
const HOME_SECTIONS = [
  { id: 'rooms', label: 'Rooms and Areas' },
  { id: 'devices', label: 'Devices' },
  { id: 'cameras', label: 'Cameras' },
  { id: 'automations', label: 'Automations' },
];

export function HomeDashboard({ data, actions, section = null, subNav = true, navigate = null, wizardOpen = false }) {
  const myDidOuter = data?.identity?.id ?? "";
  // PORCH-159 DID visibility law: the did→name table every family member
  // surface on this screen renders from — self from the open identity, the
  // rest resolved through the hub's identity name-search.
  const [names, setNames] = useState(() => new Map(
    myDidOuter && data?.identity?.name ? [[myDidOuter, data.identity.name]] : [],
  ));
  const resolveNames = async () => {
    if (typeof actions?.loadMemberNames !== "function") return;
    try {
      const result = await actions.loadMemberNames();
      setNames((current) => {
        const next = new Map(current);
        for (const row of Array.isArray(result?.members) ? result.members : []) {
          if (row?.did && row.name) next.set(row.did, row.name);
        }
        return next;
      });
    } catch { /* family-language fallbacks stand in */ }
  };
  useEffect(() => { void resolveNames(); /* eslint-disable-line react-hooks/exhaustive-deps — one mount pass */ }, []); // eslint-disable-line
  const origin = originOf(data?.server?.url) || (typeof window !== "undefined" ? window.location.origin : null);
  const storage = typeof window !== "undefined" ? window.localStorage : null;

  const [homes, setHomes] = useState([]);
  const [homesError, setHomesError] = useState("");
  const [homesLoading, setHomesLoading] = useState(true);

  // The active home and everything the switcher swaps in one place.
  const [home, setHome] = useState(null);
  const [areas, setAreas] = useState([]);
  const [devices, setDevices] = useState([]);
  const [scenes, setScenes] = useState([]);
  const [automations, setAutomations] = useState([]);
  const [homeLoading, setHomeLoading] = useState(false);
  const [homeError, setHomeError] = useState("");

  // Per-device command lifecycles (device id → state entry).
  const [commandStates, setCommandStates] = useState({});
  const timers = useRef(new Map());

  const [sceneResults, setSceneResults] = useState({});
  const [audit, setAudit] = useState({ events: [], hasMore: false, offset: 0 });
  const [auditError, setAuditError] = useState("");
  const [auditLoading, setAuditLoading] = useState(false);

  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [snack, setSnack] = useState("");

  // PORCH-138 Access surface: the owner's grants, the organizer's families,
  // the revoke-confirm flow, and the inline distribution refusal.
  const [grants, setGrants] = useState([]);
  const [grantsError, setGrantsError] = useState("");
  const [grantsLoading, setGrantsLoading] = useState(false);
  const [families, setFamilies] = useState([]);
  const [revoking, setRevoking] = useState(null);
  const [revokeError, setRevokeError] = useState("");
  const [distributionError, setDistributionError] = useState("");

  const applyDetail = (detail) => {
    setHome(detail?.home ?? null);
    setAreas(Array.isArray(detail?.areas) ? detail.areas : []);
    setDevices(Array.isArray(detail?.devices) ? detail.devices : []);
    setScenes(Array.isArray(detail?.scenes) ? detail.scenes : []);
    setAutomations(Array.isArray(detail?.automations) ? detail.automations : []);
    setCommandStates({}); // the switcher swaps everything, command states included
    setSceneResults({});
  };

  const loadHome = async (homeId) => {
    setHomeError("");
    setHomeLoading(true);
    try {
      const detail = await actions.loadHome(homeId);
      applyDetail(detail);
      setAudit({ events: [], hasMore: false, offset: 0 });
      if (ownerOf(detail?.home)) loadGrants(homeId); // owner-only, and the server refuses anyone else anyway
      if (!isVisitorAccess(detail?.home?.access)) loadAudit(homeId, 0); // the hub refuses a visitor's audit read
    } catch (error) {
      setHomeError(messageOf(error));
    } finally {
      setHomeLoading(false);
    }
  };

  // The owner's Access surface of record — reset with everything else when
  // the home swaps.
  const loadGrants = async (homeId) => {
    setGrantsError("");
    setGrantsLoading(true);
    try {
      const result = await actions.loadGrants(homeId);
      setGrants(Array.isArray(result?.grants) ? result.grants : []);
    } catch (error) {
      setGrants([]);
      setGrantsError(messageOf(error));
    } finally {
      setGrantsLoading(false);
    }
  };

  // The family roster rides the grant rows (a family visit's distribution
  // editor needs the family's member set); the organizer surface itself is
  // FamiliesOrganizer (Settings → Social Network → Families).
  const loadFamilies = async () => {
    try {
      const result = await actions.loadFamilies();
      setFamilies(Array.isArray(result?.families) ? result.families : []);
    } catch {
      setFamilies([]); // the grant surfaces name the refused read themselves
    }
  };

  const loadAudit = async (homeId, offset) => {
    setAuditError("");
    setAuditLoading(true);
    try {
      const result = await actions.loadAudit(homeId, { limit: AUDIT_LIMIT, offset });
      const events = Array.isArray(result?.events) ? result.events : [];
      setAudit((current) => ({
        events: offset > 0 ? [...(current.events ?? []), ...events] : events,
        hasMore: result?.hasMore === true,
        offset: (offset ?? 0) + events.length,
      }));
    } catch (error) {
      setAuditError(messageOf(error));
    } finally {
      setAuditLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setHomesError("");
      setHomesLoading(true);
      try {
        const result = await actions.loadHomes();
        if (cancelled) return;
        const rows = Array.isArray(result?.homes) ? result.homes : [];
        setHomes(rows);
        if (rows.length) {
          // The active home persists per hub origin; fall back to the first.
          const stored = readActiveHomeId(storage, origin);
          const target = rows.find((row) => row._id === stored) ?? rows[0];
          writeActiveHomeId(storage, origin, target._id);
          const detail = await actions.loadHome(target._id);
          if (cancelled) return;
          applyDetail(detail);
          if (!isVisitorAccess(detail?.home?.access)) loadAudit(target._id, 0);
          if (ownerOf(detail?.home)) loadGrants(target._id);
        }
      } catch (error) {
        if (!cancelled) setHomesError(messageOf(error));
      } finally {
        if (!cancelled) setHomesLoading(false);
      }
    })();
    loadFamilies(); // the organizer belongs to the signed-in identity, not to any home
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
  }, []);

  const switchHome = async (homeId) => {
    if (!homeId || homeId === home?._id) return;
    writeActiveHomeId(storage, origin, homeId);
    await loadHome(homeId);
  };

  const ownerHere = ownerOf(home);
  const visitorAccess = isVisitorAccess(home?.access);
  const myDid = data?.identity?.id ?? "";
  const grouped = useMemo(() => groupDevicesByArea(devices, areas), [devices, areas]);

  const runCommand = async (view, command) => {
    const deviceId = view.id;
    setCommandStates((current) => ({ ...current, [deviceId]: nextCommandState(current[deviceId], "start") }));
    try {
      const result = await actions.sendDeviceCommand(deviceId, command);
      // Confirmed ONLY from the server's own response; the returned device
      // row replaces the old one, and the rendered switch moves now — from
      // the confirmed row's lastKnownState, never from the tap.
      const row = result?.device;
      if (row?._id) setDevices((current) => current.map((item) => (item._id === row._id ? row : item)));
      setCommandStates((current) => ({ ...current, [deviceId]: nextCommandState(current[deviceId], "confirmed") }));
      timers.current.set(deviceId, setTimeout(() => {
        setCommandStates((current) => ({ ...current, [deviceId]: nextCommandState(current[deviceId], "clear") }));
        timers.current.delete(deviceId);
      }, CONFIRMED_HOLD_MS));
    } catch (failure) {
      const unreachable = failure?.code === "E_DEVICE_UNREACHABLE";
      const denied = failure?.code === "E_NOT_PERMITTED";
      const reason = unreachable
        ? `${view.name} did not respond just now. Its status may be out of date.`
        : messageOf(failure);
      setCommandStates((current) => ({ ...current, [deviceId]: nextCommandState(current[deviceId], "failed", reason) }));
      if (denied || unreachable) {
        const row = failure?.body?.device;
        if (row?._id) setDevices((current) => current.map((item) => (item._id === row._id ? row : item)));
      }
    }
  };

  const refreshDevice = async (view) => {
    try {
      const result = await actions.refreshDeviceState(home?._id, view.id);
      const row = result?.device;
      if (row?._id) setDevices((current) => current.map((item) => (item._id === row._id ? row : item)));
    } catch (error) {
      setSnack(messageOf(error));
    }
  };

  const runScene = async (scene) => {
    try {
      const result = await actions.runScene(scene._id);
      await loadHome(home._id); // the run moves devices; reload the confirmed rows
      // The outcome chips land AFTER the reload (the reload resets scene
      // results with everything else) so they survive to be read.
      setSceneResults((current) => ({
        ...current,
        [scene._id]: Array.isArray(result?.results) ? result.results : [],
      }));
    } catch (error) {
      setSnack(messageOf(error));
    }
  };

  const toggleAutomation = async (automation) => {
    try {
      const result = await actions.updateAutomation(automation._id, { enabled: !automation.enabled });
      const row = result?.automation;
      if (row?._id) setAutomations((current) => current.map((item) => (item._id === row._id ? row : item)));
    } catch (error) {
      setSnack(messageOf(error));
    }
  };

  // Renders-scoped submit wrapper (busy state + verbatim inline error),
  // declared BEFORE its first use: the Access block's consts call it during
  // the same render pass, and this const's TDZ killed the whole Home tab
  // on first render ("Cannot access ... before initialization").
  const submitWith = (action) => async (draft) => {
    setBusy(true);
    setDialogError("");
    try {
      await action(draft);
      closeDialog();
    } catch (error) {
      reportDialogError(error);
    }
  };

  // --- Access (PORCH-138) ----------------------------------------------------

  const submitCreateGrant = submitWith(async (draft) => {
    await actions.createGrant({ homeId: home._id, ...draft });
    await loadGrants(home._id); // the new visit lands on the surface of record
  });

  // The confirm-reject flow mirrors the app's other destructive dialogs: the
  // consequence named plainly, reject keeps things as they are, confirm runs.
  const confirmRevoke = async () => {
    if (!revoking) return;
    setBusy(true);
    setRevokeError("");
    try {
      await actions.revokeGrant({ grantId: revoking._id });
      setRevoking(null);
      const result = await actions.loadGrants(home._id);
      setGrants(Array.isArray(result?.grants) ? result.grants : []);
      loadAudit(home._id, 0); // the revocation rides the audit window too
    } catch (error) {
      setRevokeError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  // A family's acting parent saves one member's share. The typed refusal —
  // E_ENVELOPE_EXCEEDED among them — renders inline in the editor, verbatim.
  const distribute = (grant) => ({ memberDid, scopes }) => {
    setDistributionError("");
    return actions.distributeGrant({ grantId: grant._id, memberIdentityRef: memberDid, scopes })
      .then((result) => {
        const row = result?.grant;
        if (row?._id) setGrants((current) => current.map((item) => (item._id === row._id ? row : item)));
      })
      .catch((failure) => setDistributionError(failure?.message || "That did not work. Please try again."));
  };

  const openDialog = (name_) => {
    setDialogError("");
    setDialog(name_);
  };

  const closeDialog = () => {
    setDialog(null);
    setDialogError("");
    setBusy(false);
  };

  const reportDialogError = (error) => {
    setDialogError(messageOf(error));
    setBusy(false);
  };

  // PORCH-159: the name-search the grant dialog's add-user picker rides —
  // the hub resolves names to identities; the surface never types one.
  const loadMemberCandidates = async (q) => {
    if (typeof actions?.loadMemberNames !== 'function') return { candidates: [] };
    const result = await actions.loadMemberNames(typeof q === 'string' ? q : '');
    return { candidates: (Array.isArray(result?.members) ? result.members : []).map((row) => ({ did: row.did, name: row.name, role: row.role })) };
  };

  const submitCreateHome = submitWith(async ({ name: name_ }) => {
    await actions.createHome(name_);
    const result = await actions.loadHomes();
    const rows = Array.isArray(result?.homes) ? result.homes : [];
    setHomes(rows);
    const created = rows.find((row) => row.name === (name_ ?? "").trim()) ?? rows[rows.length - 1];
    if (created) {
      writeActiveHomeId(storage, origin, created._id);
      await loadHome(created._id);
    }
  });

  const submitRenameHome = submitWith(async ({ name: name_ }) => {
    const result = await actions.renameHome(home._id, name_);
    const row = result?.home;
    if (row?._id) {
      setHome((current) => ({ ...current, ...row }));
      setHomes((current) => current.map((item) => (item._id === row._id ? { ...item, name: row.name } : item)));
    } else {
      await loadHome(home._id);
    }
  });

  const submitAddArea = submitWith(async (draft) => {
    await actions.createArea(home._id, { name: draft.name, kind: draft.kind });
    await loadHome(home._id);
  });

  const submitAddDevice = submitWith(async (draft) => {
    await actions.registerDevice(home._id, draft);
    await loadHome(home._id);
  });

  // PORCH-161: a confirmed candidate reloads the device list (the hub read
  // the candidate's live state at onboarding) — the dialog stays open so the
  // read-back outcome and the next confirm render in place.
  const onDiscovered = async () => {
    await loadHome(home._id);
  };

  const submitAddScene = submitWith(async ({ name: name_, rows }) => {
    await actions.createScene(home._id, { name: name_, actions: rows.filter((row) => row.deviceId && row.command) });
    await loadHome(home._id);
  });

  const submitAddAutomation = submitWith(async ({ name: name_, eventClass, areaId, afterDark, from, to, rows }) => {
    const timeWindow = afterDark
      ? { afterDark: true }
      : (from || to
        ? { ...(from ? { from } : {}), ...(to ? { to } : {}) }
        : undefined);
    const trigger = { eventClass, ...(areaId ? { areaId } : {}), ...(timeWindow ? { timeWindow } : {}) };
    await actions.createAutomation(home._id, {
      name: name_,
      trigger,
      actions: rows.filter((row) => row.deviceId && row.command),
      enabled: true,
    });
    await loadHome(home._id);
  });

  const controllableDevices = controllableOf(devices);
  const deviceName = (deviceId) => devices.find((device) => device._id === deviceId)?.name;
  const actorName = (event) => (event?.actorIdentityRef && event.actorIdentityRef === data?.identity?.id ? "You" : "A family member");
  const commandEntry = (deviceId) => ({
    status: commandStatusOf(commandStates, deviceId),
    reason: commandReasonOf(commandStates, deviceId),
  });

  const renderCard = (view) => (
    <DeviceRow
      key={view.id}
      view={view}
      command={commandEntry(view.id)}
      onCommand={(command) => runCommand(view, command)}
      onRefresh={() => refreshDevice(view)}
    />
  );

  // --- render ----------------------------------------------------------------
  if (homesLoading && !homes.length) {
    return (
      <Stack direction="row" spacing={2} alignItems="center" justifyContent="center" sx={{ py: 6 }}>
        <CircularProgress size={22} />
        <Typography color="text.secondary">Opening your homes…</Typography>
      </Stack>
    );
  }

  if (homesError && !homes.length) {
    return <Alert severity="warning" sx={{ mt: 2 }}>{homesError}</Alert>;
  }

  if (!homes.length) {
    return (
      <Box sx={{ py: 8, textAlign: "center" }}>
        <Typography variant="h5" sx={{ mb: 1 }}>Your family's homes</Typography>
        <Typography color="text.secondary" sx={{ mb: 3 }}>
          No homes yet — create your first home.
        </Typography>
        <Button variant="contained" startIcon={<AddOutlined />} onClick={() => openDialog("create-home")}>
          Create a home
        </Button>
        <HomeDialogs
          dialog={dialog} busy={busy} dialogError={dialogError} closeDialog={closeDialog}
          homes={homes} areas={[]} controllableDevices={[]}
          onCreateHome={submitCreateHome}
        />
      </Box>
    );
  }

  const anyDevices = devices.length > 0;
  // The ruled sub-nav — Rooms and Areas, Devices, Cameras, Automations.
  // With `subNav` (the everyday /home surface) the section rides the route
  // and no section at all shows everything; the settings/Security shells
  // mount one section chrome-less (subNav={false}).
  const activeSection = (HOME_SECTIONS.find((entry) => entry.id === section) ?? HOME_SECTIONS[0]).id;
  const shows = (id) => (subNav ? (!section || section === id) : section === id);

  return (
    <Box sx={{ pb: 4 }}>
      {/* Home switcher bar: switching swaps every section below. */}
      <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: "wrap", rowGap: 1 }}>
        {homes.map((item) => (
          <Chip
            key={item._id}
            label={item.name}
            onClick={() => switchHome(item._id)}
            color={item._id === home?._id ? "primary" : "default"}
            variant={item._id === home?._id ? "filled" : "outlined"}
          />
        ))}
        <Chip label="New home" onClick={() => openDialog("create-home")} sx={{ borderStyle: "dashed" }} />
      </Stack>

      <Stack direction="row" alignItems="center" spacing={1.5} sx={{ mt: 1.5 }}>
        <Typography variant="h4">{home?.name || "Your home"}</Typography>
        {ownerHere && <Button size="small" onClick={() => openDialog("rename-home")}>Rename</Button>}
      </Stack>
      {subNav && (
        // PORCH-159: the everyday surface's own sub-navigation — every step
        // deep-linkable at /home/<section>, Rooms and Areas the default.
        <Tabs value={activeSection}
          onChange={(_event, next) => navigate?.(next === 'rooms' ? '/home' : `/home/${next}`)}
          aria-label="Home sections" sx={{ borderBottom: 1, borderColor: 'divider', mt: 1, mb: 2 }}>
          {HOME_SECTIONS.map((entry) => <Tab key={entry.id} value={entry.id} label={entry.label}
            id={`home-tab-${entry.id}`} aria-controls={`home-panel-${entry.id}`} />)}
        </Tabs>
      )}
      {home && (
        <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
          {ownerHere
            ? "You look after this home."
            : visitorAccess
            ? "You hold a visit here, granted for now — everything below was shared with you."
            : "You belong to this home."}
        </Typography>
      )}
      {home && visitorAccess && (
        <Chip
          label="Visiting — the controls granted for this visit"
          variant="outlined"
          size="small"
          sx={{ mt: 1 }}
        />
      )}
      {homeError && <Alert severity="warning" sx={{ mt: 2 }}>{homeError}</Alert>}
      {homeLoading && (
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 2 }}>
          <CircularProgress size={18} />
          <Typography variant="body2" sx={{ color: "text.secondary" }}>Loading this home…</Typography>
        </Stack>
      )}

      {shows('rooms') && (<>
        {/* Rooms */}
        <SectionHeader
          title="Rooms"
          action={(
            !visitorAccess && (
              <Button size="small" startIcon={<AddOutlined />} onClick={() => openDialog("add-area")}>
                Add area
              </Button>
            )
          )}
        />
        <AreaSection groups={grouped.rooms} empty="No rooms yet — add an area to place devices in." renderCard={renderCard} />

        {/* Outdoor areas always render as their own section, never mixed in. */}
        <SectionHeader title="Outdoor areas" />
        <AreaSection groups={grouped.outdoor} empty="No outdoor areas yet." renderCard={renderCard} />
        <Divider sx={{ mt: 3 }} />
      </>)}

      {/* Cameras (PORCH-139): the family surface rides the engine bridge —
          live grid with per-feed audio, playback with explained gaps, and
          the event/alert surface. Owner controls are in the owner's panel.
          PORCH-171: /home/cameras/wizard deep-links the bring-up wizard —
          the surface opens with the wizard already up, resuming at the step
          of record. */}
      {home && !visitorAccess && shows('cameras') && (
        <CamerasSurface home={home} areas={areas} actions={actions} ownerHere={ownerHere} origin={origin} navigate={navigate} initialWizardOpen={wizardOpen} />
      )}

      {shows('devices') && (
        <>
          {/* PORCH-161: the home is unusable without devices — the
              empty state renders the discovery surface as the explained
              path forward, never a blank panel. */}
          {!anyDevices && !visitorAccess && (
            <ExplainedEmpty
              title="Your home needs devices before it can act"
              reason="Porchlight scans the home network and proposes the devices it finds — you confirm what joins, and nothing auto-joins. Manual entry stays as the fallback."
              sx={{ mt: 1 }}
            />
          )}
          <Box sx={{ mt: 2 }}>
            {!visitorAccess && (
              <Button
                size="small"
                startIcon={<AddOutlined />}
                onClick={() => openDialog("add-device")}
                disabled={!areas.length}
              >
                {anyDevices ? "Add another device" : "Find devices to add"}
              </Button>
            )}
          </Box>
        </>
      )}
      <Divider sx={{ mt: 4 }} />

      {/* Scenes */}
      {shows('automations') && (
        <>
          <SectionHeader
            title="Scenes"
            action={(
              !visitorAccess && (
                <Button
                  size="small"
                  startIcon={<AddOutlined />}
                  onClick={() => openDialog("add-scene")}
                  disabled={!controllableDevices.length}
                >
                  New scene
                </Button>
              )
            )}
          />
          {scenes.length === 0 && <EmptyLine>No scenes yet — group a few device actions into one tap.</EmptyLine>}
          {scenes.map((scene) => (
            <Paper key={scene._id} elevation={0} sx={{ p: 2, mb: 1.25, borderRadius: 3, border: "1px solid", borderColor: "var(--porch-border)", bgcolor: "var(--porch-surface)" }}>
              <Stack direction="row" alignItems="center" justifyContent="space-between">
                <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{scene.name}</Typography>
                <Button size="small" startIcon={<PlayArrowOutlined />} onClick={() => runScene(scene)}>Run</Button>
              </Stack>
              <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
                {(scene.actions ?? []).map((action) => `${deviceName(action.deviceId) ?? "A device"} — ${commandLabel(action.command)}`).join(" · ") || "No actions in this scene yet."}
              </Typography>
              {sceneResults[scene._id] && (
                <Stack direction="row" spacing={1} sx={{ mt: 1.5, flexWrap: "wrap", rowGap: 1 }}>
                  {sceneResults[scene._id].length === 0
                    ? <Typography variant="body2" sx={{ color: "text.secondary" }}>Nothing to run.</Typography>
                    : sceneResults[scene._id].map((result, index) => (
                      <Chip
                        key={index}
                        size="small"
                        variant="outlined"
                        icon={result.outcome === "confirmed" ? <CheckCircleOutlined sx={{ color: "var(--porch-vote-up)" }} /> : undefined}
                        label={result.outcome === "confirmed"
                          ? `${deviceName(result.deviceId) ?? "A device"}: ${commandLabel(result.command).toLowerCase()} — done`
                          : `${deviceName(result.deviceId) ?? "A device"}: ${result.reason || "did not respond"}`}
                        sx={result.outcome === "confirmed" ? {} : { color: "error.main", borderColor: "error.main" }}
                      />
                    ))}
                </Stack>
              )}
            </Paper>
          ))}
        </>
      )}
      <Divider sx={{ mt: 4 }} />

      {/* Automations (PORCH-203): the jobs-engine surface of record — the
          ONE engine's rules for the selected house. The builder, the run
          histories, and the live envelopes ride the app-scope jobs stream
          family through the actions seam; a visit grant renders the section
          without any mutation affordance. */}
      {shows('automations') && (
        <AutomationsSurface
          home={home}
          actions={actions}
          devices={devices}
          visitorAccess={visitorAccess}
        />
      )}
      <Divider sx={{ mt: 4 }} />

      {/* Device automations (PORCH-137): the house's device-reflex triggers.
          PORCH-203 retitle — the engine's rule surface carries the
          "Automations" title above; this section keeps its rows. */}
      {shows('automations') && (<>
        <SectionHeader
          title="Device automations"
          action={(
            !visitorAccess && (
              <Button
                size="small"
                startIcon={<AddOutlined />}
                onClick={() => openDialog("add-automation")}
                disabled={!controllableDevices.length}
              >
                New automation
              </Button>
            )
          )}
        />
        {automations.length === 0 && <EmptyLine>No automations yet — let the house act on its own.</EmptyLine>}
        {automations.map((automation) => (
          <Paper key={automation._id} elevation={0} sx={{ p: 2, mb: 1.25, borderRadius: 3, border: "1px solid", borderColor: "var(--porch-border)", bgcolor: "var(--porch-surface)" }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{automation.name}</Typography>
              {!visitorAccess && (
                <FormControlLabel
                  control={<Switch checked={automation.enabled === true} onChange={() => toggleAutomation(automation)} />}
                  label={automation.enabled === true ? "On" : "Off"}
                  labelPlacement="start"
                />
              )}
            </Stack>
            <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
              {automationTriggerLabel(automation.trigger, areas)}
            </Typography>
            <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.25 }}>
              {(automation.actions ?? []).map((action) => `${deviceName(action.deviceId) ?? "A device"} — ${commandLabel(action.command)}`).join(" · ") || "No actions in this automation yet."}
            </Typography>
            <Typography variant="body2" sx={{ color: "text.muted", mt: 0.5 }}>
              {automation.lastFiredAt ? `Last fired ${relativeTime(automation.lastFiredAt)}.` : "It has not fired yet."}
            </Typography>
          </Paper>
        ))}
      </>)}
      <Divider sx={{ mt: 4 }} />

      {/* Access (PORCH-138): the owner's grant surface of record. A visitor
          never sees this — they hold the visit, they don't grant it. Access
          is member-structure and rides the everyday overview. */}
      {ownerHere && shows('rooms') && (
        <>
          <SectionHeader
            title="Access"
            action={(
              <Button size="small" startIcon={<AddOutlined />} onClick={() => openDialog("add-grant")}>
                Grant a visit
              </Button>
            )}
          />
          <Typography variant="body2" sx={{ color: "text.secondary", mb: 1.5 }}>
            Share what the house can do — to one person or one family — only until the checkout you set. A family visit's parents hand each of their members what part of that envelope they reach.
          </Typography>
          {grantsError && <Alert severity="warning" sx={{ mb: 1.5 }}>{grantsError}</Alert>}
          {grantsLoading && (
            <Typography variant="body2" sx={{ color: "text.secondary" }}>Loading visits…</Typography>
          )}
          {!grantsLoading && grants.length === 0 && !grantsError && (
            <EmptyLine>No visits granted yet — grant one to let someone in for a while.</EmptyLine>
          )}
          {grants.map((grant) => (
            <GrantRow
              key={grant._id}
              grant={grant}
              devices={devices}
              areas={areas}
              scenes={scenes}
              myDid={myDid}
              families={families}
              names={names}
              busy={busy}
              onRevoke={setRevoking}
              onDistribute={distribute(grant)}
              distributionError={distributionError}
            />
          ))}
          <Divider sx={{ mt: 4 }} />
        </>
      )}

      {/* Recent activity (audit): a member's window. A visitor's read is
          refused hub-side (E_NOT_PERMITTED), so the whole section stays in
          the members' half of the screen. */}
      {!visitorAccess && shows('rooms') && (
        <>
          <SectionHeader title="Recent activity" />
          {auditError && <Alert severity="warning" sx={{ mb: 1.5 }}>{auditError}</Alert>}
          {!auditError && (audit.events ?? []).length === 0 && (
            <EmptyLine>{auditLoading ? "Loading recent activity…" : "Nothing has happened in this home yet."}</EmptyLine>
          )}
          {(audit.events ?? []).map((event) => (
        <Stack
          key={event._id}
          direction={{ xs: "column", sm: "row" }}
          spacing={{ xs: 0.25, sm: 1.5 }}
          sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}
        >
          <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 150 }, maxWidth: { sm: 280 } }}>
            {auditLabel(event.type)}
          </Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
            {actorName(event)}
            {event.deviceId && deviceName(event.deviceId) ? ` · ${deviceName(event.deviceId)}` : ""}
            {event.outcome && event.outcome !== "confirmed" ? ` · ${event.outcome === "failed" ? "it did not go through" : event.outcome}` : ""}
          </Typography>
          <Typography variant="body2" sx={{ color: "text.muted" }} title={dateOf(event.at)}>
            {relativeTime(event.at)}
          </Typography>
        </Stack>
      ))}
      {audit.hasMore && !auditLoading && (
        <Box sx={{ mt: 1.5 }}>
          <Button size="small" onClick={() => loadAudit(home._id, audit.offset)}>Load more</Button>
        </Box>
      )}
        </>
      )}

      <HomeDialogs
        dialog={dialog} busy={busy} dialogError={dialogError} closeDialog={closeDialog}
        home={home} homes={homes} areas={areas} controllableDevices={controllableDevices}
        devices={devices} scenes={scenes} families={families}
        deviceDiscovery={ownerHere && actions?.discoverDevices && actions?.confirmDiscoveredDevice ? { discover: actions.discoverDevices, confirm: actions.confirmDiscoveredDevice } : null}
        onDiscovered={onDiscovered}
        onCreateHome={submitCreateHome}
        onRenameHome={submitRenameHome}
        onAddArea={submitAddArea}
        onAddDevice={submitAddDevice}
        onAddScene={submitAddScene}
        onAddAutomation={submitAddAutomation}
        onCreateGrant={submitCreateGrant}
        memberNames={names}
        loadCandidates={loadMemberCandidates}
      />

      {/* Grant revocation: the app's confirm-reject shape — the consequence
          named in plain language, "keep" rejects, the error-colored button
          confirms, and a refusal renders inside the dialog. */}
      <Dialog open={Boolean(revoking)} onClose={() => { setRevoking(null); setRevokeError(""); }} fullWidth maxWidth="xs">
        <DialogTitle>End this visit early?</DialogTitle>
        <DialogContent>
          <Typography>
            Revoking takes everything {revoking?.createdFor || "this visit"} can reach away the moment you confirm — even if the visit hasn't reached its checkout yet.
          </Typography>
          {revokeError && <Alert severity="warning" sx={{ mt: 2 }}>{revokeError}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setRevoking(null); setRevokeError(""); }}>Keep the visit</Button>
          <Button color="error" variant="contained" disabled={busy} onClick={confirmRevoke}>
            {busy ? <CircularProgress size={18} /> : "Revoke the visit"}
          </Button>
        </DialogActions>
      </Dialog>

      {snack && (
        <Alert severity="warning" onClose={() => setSnack("")} sx={{ position: "fixed", bottom: 96, left: 24, zIndex: 30, maxWidth: 420 }}>
          {snack}
        </Alert>
      )}
    </Box>
  );
}

// --- organizer --------------------------------------------------------------

// PORCH-159: the family organizer's Settings home — Social Network →
// Families. The organizer moved here beside Members (the Nov 28 ruling:
// "members are members wherever they sit; the organizer is member-structure,
// not home settings"), with PORCH-150's parental narrowing riding along
// inside each FamilyCard. Any signed-in member may start a family;
// creation and the member/parent entries ride the shared add-user picker,
// never a DID field.
export function FamiliesOrganizer({ data, actions, navigate = null }) {
  const myDid = data?.identity?.id ?? "";
  const [families, setFamilies] = useState([]);
  const [names, setNames] = useState(() => new Map(
    myDid && data?.identity?.name ? [[myDid, data.identity.name]] : [],
  ));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [pickerKind, setPickerKind] = useState(null); // 'parents' | 'members' | null
  const [name, setName] = useState("");
  const [parents, setParents] = useState([]);
  const [members, setMembers] = useState([]);

  const loadFamilies = async () => {
    try {
      const result = await actions.loadFamilies();
      setFamilies(Array.isArray(result?.families) ? result.families : []);
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  // The add path resolves names to identities hub-side; the resolver rides
  // the same identity name-search the picker uses, and the viewer's own
  // display name covers the self row the search excludes.
  const absorbNames = (result) => {
    setNames((current) => {
      const next = new Map(current);
      for (const row of Array.isArray(result?.members) ? result.members : []) {
        if (row?.did && row.name) next.set(row.did, row.name);
      }
      return next;
    });
  };
  const resolveNames = async () => {
    if (typeof actions.loadMemberNames !== "function") return;
    try { absorbNames(await actions.loadMemberNames()); } catch { /* family-language fallbacks stand in */ }
  };

  useEffect(() => {
    void loadFamilies(); // eslint-disable-line react-hooks/exhaustive-deps — one mount pass
    void resolveNames();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One organizer mutation, then the family rows reload — they are the
  // organizer's own state of record. `rename` carries the new name in place
  // of a DID.
  const mutateFamily = async (kind, familyId, value) => {
    const route = {
      addMember: (id, target) => actions.addFamilyMember(id, target),
      removeMember: (id, target) => actions.removeFamilyMember(id, target),
      addParent: (id, target) => actions.addFamilyParent(id, target),
      removeParent: (id, target) => actions.removeFamilyParent(id, target),
      rename: (id, name) => actions.renameFamily(id, name),
    }[kind];
    const result = await route(familyId, value);
    await loadFamilies();
    return result;
  };

  const loadCandidates = async (q) => {
    if (typeof actions.loadMemberNames !== "function") return { candidates: [] };
    const result = await actions.loadMemberNames(q);
    return { candidates: (Array.isArray(result?.members) ? result.members : []).map((row) => ({ did: row.did, name: row.name, role: row.role })) };
  };

  const create = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      // PORCH-310: creation carries no implicit parent — the designated
      // parents are exactly the picker's selections, self-designation
      // included when you choose it.
      await actions.createFamily({
        name: name.trim(),
        parentIdentityRefs: parents.map((row) => row.did),
        memberIdentityRefs: members.map((row) => row.did),
      });
      setCreateOpen(false);
      setName("");
      setParents([]);
      setMembers([]);
      await loadFamilies();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  return <Box sx={{ pb: 4 }}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1.5 }}>
      <Typography variant="h6">Family organizer</Typography>
      <Button size="small" variant="contained" startIcon={<AddOutlined />} onClick={() => setCreateOpen(true)}>
        New family
      </Button>
    </Stack>
    <Typography variant="body2" sx={{ color: "text.secondary", mb: 1.5 }}>
      Families ride the identity this device already holds. A host's family grant gives its parents an envelope to hand out to their members — the organizer keeps the roles straight, and the parental narrowing control lives on each family card.
    </Typography>
    {Boolean(error) && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
    {!error && families.length === 0 && (
      <Typography variant="body2" sx={{ color: "text.muted", py: 1 }}>No families yet — start one so a visit can be granted to it.</Typography>
    )}
    {families.map((family) => (
      <FamilyCard
        key={family._id}
        family={family}
        myDid={myDid}
        mutate={mutateFamily}
        names={names}
        loadCandidates={loadCandidates}
        loadAudit={typeof actions.loadFamilyAudit === "function" ? actions.loadFamilyAudit : null}
        agent={{
          loadMySelectableProfiles: actions.loadMySelectableProfiles,
          loadNarrowing: actions.loadNarrowing,
          setNarrowing: actions.setNarrowing,
        }}
      />
    ))}
    <Dialog open={createOpen} onClose={() => { if (!busy) setCreateOpen(false); }} fullWidth maxWidth="xs">
      <DialogTitle>Create a family</DialogTitle>
      <DialogContent>
        <TextField autoFocus margin="dense" label="Family name" fullWidth value={name} onChange={(event) => setName(event.target.value)} />
        <Stack direction="row" spacing={1} sx={{ mt: 2, flexWrap: "wrap", rowGap: 1 }} alignItems="center">
          <Typography variant="body2" sx={{ color: "text.secondary" }}>Parents:</Typography>
          {parents.map((row) => (
            <Chip key={row.did} size="small" variant="outlined" label={row.name || "A family member"} onDelete={() => setParents((current) => current.filter((entry) => entry.did !== row.did))} />
          ))}
          <Button size="small" variant="outlined" onClick={() => setPickerKind("parents")}>Add parents…</Button>
        </Stack>
        <Stack direction="row" spacing={1} sx={{ mt: 1.5, flexWrap: "wrap", rowGap: 1 }} alignItems="center">
          <Typography variant="body2" sx={{ color: "text.secondary" }}>Members:</Typography>
          {members.map((row) => (
            <Chip key={row.did} size="small" variant="outlined" label={row.name || "A family member"} onDelete={() => setMembers((current) => current.filter((entry) => entry.did !== row.did))} />
          ))}
          <Button size="small" variant="outlined" onClick={() => setPickerKind("members")}>Add members…</Button>
        </Stack>
        <Typography variant="body2" sx={{ color: "text.muted", mt: 1.5 }}>
          Creation never designs a parent for you — designate this family's parents explicitly (you may name yourself), and their authority begins only at designation. You administer the family either way.
        </Typography>
        {Boolean(error) && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setCreateOpen(false)}>Cancel</Button>
        <Button variant="contained" disabled={busy || !name.trim()} onClick={() => void create()}>
          {busy ? <CircularProgress size={18} /> : "Create family"}
        </Button>
      </DialogActions>
    </Dialog>
    {typeof actions.loadMemberNames === "function" && <AddUserPicker
      open={pickerKind !== null}
      title={pickerKind === "parents" ? "Add parents to this family" : "Add members to this family"}
      subtitle="Search the hub's identities by name — creation resolves names to identities on the hub."
      confirmLabel="Mark them"
      loadCandidates={loadCandidates}
      filter={(rows) => {
        const taken = pickerKind === "parents" ? parents.map((row) => row.did) : members.map((row) => row.did);
        // Porchlight law (PORCH-310): self-designation is a real write —
        // yourself is offerable as a parent, never as a governed member.
        const selfAllowed = pickerKind === "parents";
        return rows.filter((row) => !taken.includes(row.did) && (row.did !== myDid || selfAllowed));
      }}
      onClose={() => setPickerKind(null)}
      onConfirm={(rows) => {
        if (pickerKind === "parents") setParents(rows);
        else setMembers(rows);
        setPickerKind(null);
      }}
      busy={busy}
    />}
  </Box>;
}

export default HomeDashboard;
