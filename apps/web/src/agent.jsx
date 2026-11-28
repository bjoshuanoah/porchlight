// PORCH-150: the Agent tab — the model-profile surfaces riding PORCH-148's
// one machinery. The member card is the member-facing surface of record the
// PRD names: which model is running and its provider CLASS (never an
// endpoint, never a token — the hub's own member projection refuses them by
// construction), rendered by the never-silent law with every earned state
// (degraded, unassigned, parental-blocked) named in plain language. The
// admin sections are the hub-admin's profile definitions and assignments:
// the create form captures name, provider class, model, and — where the
// class uses one — an endpoint REFERENCE that is explicitly not an address
// (endpointRefs/keys ride the server's existing secrets handling; nothing is
// invented here), a type/member assignment editor that renders the explicit
// unassigned state for a queried agent type, and the availability flip whose
// withholding is audited hub-side. Enforcement is never duplicated here:
// every write rides the agent module's own assignment/definition paths, and
// a non-admin's refusal renders verbatim.
//
// The parent-facing narrowing control does NOT live on this tab — it renders
// exactly inside the family organizer (home.jsx FamilyCard, PRD 2's F9
// resolution), using these same agent actions; no parental profile control
// exists anywhere else.
//
// Pure logic and copy ride agent-model.js; the wire rides agent-actions.js.
import React, { useEffect, useState } from "react";
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, FormControlLabel, IconButton, InputLabel, MenuItem, Paper,
  Select, Stack, Switch, TextField, Typography,
} from "@mui/material";
import AddOutlined from "@mui/icons-material/AddOutlined";
import RefreshOutlined from "@mui/icons-material/RefreshOutlined";
// PORCH-159: the standard add-user picker and the assignment target it
// rides; no agent surface collects a Porchlight DID.
import { AddUserPicker } from "./picker.jsx";
import {
  MEMBER_AGENT_TYPE_LABEL, PROVIDER_CLASSES, advancedFormReady, agentTypeLabel,
  assignmentPayload, assignmentTargetLabel, candidatePayload, memberStateCopy,
  profileFormReady, providerClassLabel,
} from "./agent-model.js";

const messageOf = (error) => error?.message || "That did not work. Please try again.";

function SectionHeader({ title, action }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1.5 }}>
      <Typography variant="h6">{title}</Typography>
      {action}
    </Box>
  );
}

function EmptyLine({ children }) {
  return <Typography variant="body2" sx={{ color: "text.muted" }}>{children}</Typography>;
}

const surface = { p: 2, mb: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" };

/** One selectable-profile row in the member card: name, model, class, and
 * the self-selection action that rides the ONE assignment path. */
function SelectableProfileRow({ profile, busy, onChoose }) {
  return (
    <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }} sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} alignItems={{ sm: "center" }}>
      <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 160 } }}>{profile.name}</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
        {profile.modelId} · {providerClassLabel(profile.providerClass)}
      </Typography>
      <Button size="small" variant="outlined" disabled={busy} onClick={() => onChoose(profile.profileId)}>
        Use this model
      </Button>
    </Stack>
  );
}

/** The member-facing card of record: the member's chosen agent name (the
 * name of record renders at the top of the card), the running model + class,
 * the earned state named (never silent), and the member-selectable list. */
export function MyAgentCard({ agentName, model, profiles, busy, error, chooseError, onChoose, onRefresh }) {
  const copy = memberStateCopy(model);
  return (
    <Paper elevation={0} sx={surface}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600, flex: 1 }}>
          {agentName ? `${agentName} — your agent` : "Your agent"}
        </Typography>
        <IconButton size="small" onClick={onRefresh} aria-label="Refresh agent model"><RefreshOutlined /></IconButton>
      </Stack>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      <Alert severity={copy.tone} sx={{ mb: 1.5 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{copy.line}</Typography>
        {copy.reason && <Typography variant="body2">{copy.reason}</Typography>}
      </Alert>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
        Models your family's hub lets you use — choosing one applies to your agent's next turn.
      </Typography>
      {Array.isArray(profiles) && profiles.length === 0 && (
        <EmptyLine>No model profiles have been made available to members yet.</EmptyLine>
      )}
      {(profiles ?? []).map((profile) => (
        <SelectableProfileRow key={profile.profileId} profile={profile} busy={busy} onChoose={onChoose} />
      ))}
      {chooseError && <Alert severity="warning" sx={{ mt: 1.5 }}>{chooseError}</Alert>}
    </Paper>
  );
}

/** One admin profile row: name, model, class, endpointRef reference (admin
 * projection only — the member-facing surfaces never receive this field),
 * and the availability flip whose withholding is the hub's audited ceiling. */
export function ProfileRow({ profile, busy, onAvailability }) {
  return (
    <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }} sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} alignItems={{ sm: "center" }}>
      <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 160 } }}>{profile.name}</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
        {profile.modelId} · {providerClassLabel(profile.providerClass)}
        {profile.endpointRef ? ` · secrets ref ${profile.endpointRef}` : ""}
      </Typography>
      <FormControlLabel
        control={<Switch size="small" checked={Boolean(profile.memberSelectable)} disabled={busy}
          onChange={(event) => onAvailability(profile, event.target.checked)} />}
        label={<Typography variant="body2" sx={{ color: "text.secondary" }}>
          {profile.memberSelectable ? "Members can use" : "Withheld from members"}
        </Typography>}
      />
    </Stack>
  );
}

/** The discovery scan's candidate presentation (extracted so screens can
 * render exactly what the dialog renders): unreachable rows speak their
 * degraded state first (never silent), then the picked service list with the
 * enumerated model buttons, then the plain nothing-found statement. */
export function DiscoveryCandidateList({ discovery, pick, pickModel, onPick }) {
  return (
    <>
      {discovery.unreachable.length > 0 && (
        <Alert severity="warning">
          <Typography variant="body2" sx={{ fontWeight: 600 }}>Degraded — a known inference service is not answering</Typography>
          {discovery.unreachable.map((row) => (
            <Typography key={`${row.providerClass}-${row.serviceAddress}`} variant="body2">{row.reason ?? row.serviceAddress}</Typography>
          ))}
        </Alert>
      )}
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        Pick the service from what the hub found, then the model from its list — nothing to type unless you open Advanced.
      </Typography>
      {discovery.candidates.map((candidate) => (
        <Paper key={`${candidate.providerClass}-${candidate.serviceAddress ?? "native"}`} elevation={0}
          variant="outlined" sx={{ p: 1.5, borderRadius: 2, ...(pick?.serviceAddress === candidate.serviceAddress && pick?.providerClass === candidate.providerClass ? { borderColor: "primary.main" } : {}) }}>
          <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 0.75 }}>
            <Typography variant="body2" sx={{ fontWeight: 600, flex: 1 }}>
              {providerClassLabel(candidate.providerClass)}
              {candidate.serviceIdentity ? ` · ${candidate.serviceIdentity}` : ""}
            </Typography>
            <Button size="small" variant={pick?.serviceAddress === candidate.serviceAddress && pick?.providerClass === candidate.providerClass ? "contained" : "outlined"}
              onClick={() => onPick(candidate)}>
              {pick?.serviceAddress === candidate.serviceAddress && pick?.providerClass === candidate.providerClass ? "Picked" : "Pick"}
            </Button>
          </Stack>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            {(candidate.models ?? []).map((modelId) => (
              <Button key={modelId} size="small"
                disabled={pick?.serviceAddress !== candidate.serviceAddress || pick?.providerClass !== candidate.providerClass}
                variant={pickModel === modelId ? "contained" : "outlined"}
                onClick={() => onPick(candidate, modelId)}>
                {modelId}
              </Button>
            ))}
          </Stack>
        </Paper>
      ))}
      {discovery.candidates.length === 0 && (
        <Alert severity="info">
          <Typography variant="body2" sx={{ fontWeight: 600 }}>Nothing was discovered on this deployment.</Typography>
          <Typography variant="body2">No reachable inference service answered the scan. Use the advanced hand-entry path below.</Typography>
        </Alert>
      )}
    </>
  );
}

/** The discovery-led create flow (PORCH-162, the profile-creation UX law):
 * opening it scans the deployment for inference services; the admin picks
 * the provider from the discovered list, then the model from the service's
 * enumerated list — a URL or a model id is never typed. Hand-entry remains
 * the explicit, labeled "Advanced" fallback capturing the same fields, and
 * with nothing discoverable the scan says so plainly before offering it.
 * Discovery-degraded candidates render their unreachable state (never
 * silent) but are not selectable. The confirm write turns the picked
 * candidate into the endpoint of record; the profile carries its REFERENCE,
 * never the address. */
export function CreateProfileDialog({ open, busy, error, onClose, onSubmit, loadDiscovery, confirmDiscoveryEndpoint }) {
  const emptyAdvanced = { name: "", providerClass: "local-server", modelId: "", endpointRef: "", memberSelectable: true };
  const [draft, setDraft] = useState(emptyAdvanced);
  const [pick, setPick] = useState(null);
  const [pickModel, setPickModel] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [scanError, setScanError] = useState("");
  const [discovery, setDiscovery] = useState(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const scan = async () => {
    setDiscovery(null);
    setPick(null);
    setPickModel("");
    setAdvancedOpen(false);
    setScanError("");
    try {
      setDiscovery(discoveryShape(await loadDiscovery()));
    } catch (failure) {
      setScanError(messageOf(failure));
      setDiscovery({ candidates: [], unreachable: [], at: null });
    }
  };

  useEffect(() => {
    if (open) {
      setDraft(emptyAdvanced); // eslint-disable-line react-hooks/exhaustive-deps
      void scan();
    } // eslint-disable-line react-hooks/exhaustive-deps
  }, [open]);

  const native = pick?.providerClass === "native-mlx" || draft.providerClass === "native-mlx";
  const submit = (event, payload) => {
    event.preventDefault();
    onSubmit(payload ?? draft).then((ok) => { if (ok) onClose(); });
  };

  const defineFromPick = async (event) => {
    event.preventDefault();
    setConfirmError("");
    try {
      const endpoint = pick.endpointRef
        ? { _id: pick.endpointRef }
        : await confirmDiscoveryEndpoint({ ...pick, source: "discovery" });
      if (!endpoint?._id) {
        setConfirmError("The picked service could not be confirmed as the endpoint of record.");
        return;
      }
      submit(event, candidatePayload({ name: pick.name.trim(), candidate: pick, endpointRef: endpoint._id, memberSelectable: pick.memberSelectable }));
    } catch (failure) {
      setConfirmError(messageOf(failure));
    }
  };

  const pickCandidate = (candidate) => {
    setPick({ ...candidate, name: "", memberSelectable: true });
    setPickModel("");
    setAdvancedOpen(false);
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Define a model profile</DialogTitle>
      <DialogContent>
        {discovery === null && (
          <Typography variant="body2" sx={{ color: "text.secondary" }}>
            Scanning the deployment for inference services — local model servers, OpenAI-spec endpoints, and this hub's own runtime…
          </Typography>
        )}
        {discovery !== null && !scanError && (
          <Stack spacing={1.5} sx={{ mt: 0.5 }}>
            <DiscoveryCandidateList discovery={discovery} pick={pick} pickModel={pickModel}
              onPick={(candidate, modelId) => { pickCandidate(candidate); if (modelId) setPickModel(modelId); }} />
            {!!pick && (
              <Box component="form" onSubmit={defineFromPick}>
                <Stack spacing={1.5}>
                  <TextField size="small" label="Profile name" value={pick.name}
                    onChange={(event) => setPick((value) => ({ ...value, name: event.target.value }))} />
                  <FormControlLabel
                    control={<Switch checked={Boolean(pick.memberSelectable)}
                      onChange={(event) => setPick((value) => ({ ...value, memberSelectable: event.target.checked }))} />}
                    label={<Typography variant="body2">Available to members — members can select this profile for their own agents (the flip is audited).</Typography>}
                  />
                  <Button type="submit" variant="contained" disabled={busy || !pick.name.trim() || !pickModel}>
                    Define profile{pickModel ? ` · ${pickModel}` : ""}
                  </Button>
                  {confirmError && <Alert severity="warning">{confirmError}</Alert>}
                </Stack>
              </Box>
            )}
            <Button size="small" variant={advancedOpen ? "text" : "outlined"} color="secondary"
              onClick={() => { setAdvancedOpen((value) => !value); setPick(null); }}>
              Advanced — hand-entry fallback
            </Button>
            <Typography variant="body2" sx={{ color: "text.muted" }}>
              The advanced path is for services discovery cannot see — the service address is typed by hand as an endpoint reference, plainly labeled advanced.
            </Typography>
            {advancedOpen && (
              <Box component="form" onSubmit={submit}>
                <Stack spacing={2}>
                  <TextField size="small" label="Profile name" value={draft.name}
                    onChange={(event) => setDraft((value) => ({ ...value, name: event.target.value }))} />
                  <FormControl size="small" fullWidth>
                    <InputLabel id="agent-profile-class-label">Provider class</InputLabel>
                    <Select labelId="agent-profile-class-label" label="Provider class" value={draft.providerClass}
                      onChange={(event) => setDraft((value) => ({ ...value, providerClass: event.target.value }))}>
                      {PROVIDER_CLASSES.map((cls) => (
                        <MenuItem key={cls} value={cls}>{providerClassLabel(cls)}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                  <TextField size="small" label="Model" placeholder="e.g. glm-5.3 or gemma4:e2b-mlx" value={draft.modelId}
                    onChange={(event) => setDraft((value) => ({ ...value, modelId: event.target.value }))} />
                  {!native && (
                    <TextField size="small" label="Endpoint reference (secrets)" value={draft.endpointRef}
                      helperText="A reference into the hub's existing secrets handling — never an address. Native classes use this hub's own runtime and carry none."
                      onChange={(event) => setDraft((value) => ({ ...value, endpointRef: event.target.value }))} />
                  )}
                  <FormControlLabel
                    control={<Switch checked={Boolean(draft.memberSelectable)}
                      onChange={(event) => setDraft((value) => ({ ...value, memberSelectable: event.target.checked }))} />}
                    label={<Typography variant="body2">Available to members — members can select this profile for their own agents (the flip is audited).</Typography>}
                  />
                </Stack>
              </Box>
            )}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{advancedOpen ? "Cancel" : "Close"}</Button>
        {advancedOpen && (
          <Button variant="contained" disabled={busy || !advancedFormReady(draft)}
            onClick={(event) => submit(event)}>
            Define profile
          </Button>
        )}
      </DialogActions>
      {error && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{error}</Alert>}
      {scanError && !error && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{scanError}</Alert>}
    </Dialog>
  );
}

/** The hub-admin profiles card: every defined profile (including withheld
 * ones — availability is the admin's ruling to make, not hide) and the
 * define action. A non-admin's read refuses hub-side; the refusal renders. */
export function ProfilesAdmin({ profiles, error, busy, onAvailability, onOpenCreate }) {
  return (
    <Paper elevation={0} sx={surface}>
      <SectionHeader title="Model profiles" action={(
        <Button size="small" startIcon={<AddOutlined />} onClick={onOpenCreate}>Define a profile</Button>
      )} />
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
        Each profile names where an agent thinks — model and provider class. Endpoint references resolve in the hub's existing secrets handling; members never see addresses or keys.
      </Typography>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {!error && Array.isArray(profiles) && profiles.length === 0 && (
        <EmptyLine>No profiles defined yet — define one to assign it to an agent type or member.</EmptyLine>
      )}
      {(profiles ?? []).map((profile) => (
        <ProfileRow key={profile._id} profile={profile} busy={busy} onAvailability={onAvailability} />
      ))}
    </Paper>
  );
}

/** One assignment row: target, profile, who/when, and the revoke act that
 * renders the target explicitly unassigned again. */
export function AssignmentRow({ row, busy, onRevoke, names = null }) {
  return (
    <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }} sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} alignItems={{ sm: "center" }}>
      <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 200 } }}>{assignmentTargetLabel(row.target, names, undefined, row.agentName ?? null)}</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
        {row.profile?.name ? `${row.profile.name} · ${row.profile.modelId} · ${providerClassLabel(row.profile.providerClass)}` : "The assigned profile no longer exists"}
        {` · assigned ${row.assignedAt}`}
      </Typography>
      <Button size="small" color="error" disabled={busy} onClick={() => onRevoke(row)}>Revoke</Button>
    </Stack>
  );
}

/** The explicit unassigned state (ac-3): a queried agent type with no
 * assignment renders the hub's own detail — never a silent default model. */
export function TypeAssignmentState({ typeState, error }) {
  const unassigned = typeState?.state === "unassigned";
  return (
    <Paper elevation={0} sx={surface}>
      <SectionHeader title="Personal agents (per member)" />
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
        Each member's personal agent runs this assigned profile unless they have their own.
      </Typography>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {!error && unassigned && (
        <Alert severity="info">
          <Typography variant="body2" sx={{ fontWeight: 600 }}>Unassigned</Typography>
          <Typography variant="body2">{typeState.detail}</Typography>
        </Alert>
      )}
      {!error && typeState?.state === "assigned" && (
        <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }} sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} alignItems={{ sm: "center" }}>
          <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 200 } }}>{agentTypeLabel(typeState.agentType)}</Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
            {typeState.profile ? `${typeState.profile.name} · ${typeState.profile.modelId}` : "The assigned profile no longer exists"}
          </Typography>
        </Stack>
      )}
      {!error && typeState == null && <EmptyLine>Reading the agent type's assignment…</EmptyLine>}
    </Paper>
  );
}

/** The assign form: exactly one target — the household-member agent type or
 * a member (picked by name through the shared add-user picker; PORCH-159:
 * no surface accepts or expects a DID) — and the profile to ride. The hub
 * refuses anything else. */
export function AssignForm({ profiles, busy, error, onAssign, loadCandidates = null }) {
  const empty = { kind: "agentType", memberId: "", memberName: "" };
  const [draft, setDraft] = useState(empty);
  const [pickOpen, setPickOpen] = useState(false);
  const ready = Boolean(draft.profileId) && (draft.kind === "agentType" || draft.memberId.trim().length > 0);
  const submit = async (event) => {
    event.preventDefault();
    const target = draft.kind === "agentType" ? { agentType: "household-member" } : { memberId: draft.memberId.trim() };
    const ok = await onAssign(target, draft.profileId);
    if (ok) setDraft(empty);
  };
  return (
    <Paper elevation={0} sx={surface}>
      <SectionHeader title="Assign a profile" />
      <Box component="form" onSubmit={submit}>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ alignItems: { sm: "center" } }}>
          <Select size="small" value={draft.kind} sx={{ minWidth: 170 }}
            onChange={(event) => setDraft((value) => ({ ...value, kind: event.target.value }))}
            aria-label="Assignment target class">
            <MenuItem value="agentType">{MEMBER_AGENT_TYPE_LABEL}</MenuItem>
            <MenuItem value="memberId">One member</MenuItem>
          </Select>
          {draft.kind === "memberId" && (typeof loadCandidates === "function" ? (
            <>
              <Button size="small" variant="outlined" onClick={() => setPickOpen(true)}>
                {draft.memberId ? `Agent for ${draft.memberName || "this member"}` : "Pick a member…"}
              </Button>
              <AddUserPicker
                open={pickOpen}
                onClose={() => setPickOpen(false)}
                title="Assign the profile to…"
                subtitle="Search the hub's identities by name — the write resolves the name hub-side."
                confirmLabel="Assign to this member"
                single
                loadCandidates={loadCandidates}
                onConfirm={(rows) => {
                  const row = rows[0];
                  setDraft((current) => ({ ...current, memberId: row?.did ?? "", memberName: row?.name ?? "" }));
                  setPickOpen(false);
                }}
              />
            </>
          ) : (
            <Typography variant="body2" sx={{ color: "text.muted" }}>
              The member picker rides the hub's identity search, which is not wired on this deployment.
            </Typography>
          ))}
          <Select size="small" value={draft.profileId} sx={{ minWidth: 220 }} displayEmpty
            onChange={(event) => setDraft((value) => ({ ...value, profileId: event.target.value }))}
            aria-label="Profile to assign">
            <MenuItem value="" disabled><Typography variant="body2">Profile to assign</Typography></MenuItem>
            {(profiles ?? []).map((profile) => (
              <MenuItem key={profile._id} value={profile._id}>
                {profile.name} · {profile.modelId}
                {!profile.memberSelectable ? " (withheld from members)" : ""}
              </MenuItem>
            ))}
          </Select>
          <Button type="submit" variant="contained" disabled={busy || !ready}>Assign</Button>
        </Stack>
        <Typography variant="body2" sx={{ color: "text.secondary", mt: 1 }}>
          A member-specific assignment wins over the type default. Withheld profiles still run here — the admin's own assignment power is never gated on member availability.
        </Typography>
        {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
      </Box>
    </Paper>
  );
}

/** The whole Agent tab: the member card first (every signed-in member),
 * then the admin surfaces — whose reads refuse non-admins hub-side, with the
 * plain-language refusal rendered inline. PORCH-159: the settings shell
 * mounts `scope` parts — "agents" (member card + assignments) and "llm"
 * (the model profiles). The top-level nav item does NOT render this tab — it
 * renders MemberAgentEntry, the member's own named agent surface. */
/** The top-level member-agent surface (PORCH-162, the IA pair + naming law):
 * the member's OWN agent entity is the surface's subject. With an agent, the
 * member-chosen name renders at the top level next to the agent's running
 * model state (read-only chat shaping rides the member-agent experience
 * work, on Brian's word). Without one, the surface explains the state and
 * offers the REAL creation path — naming the agent here; it persists, is
 * audited hub-side, and appears on every assignment and member surface.
 * Running-model and provenance copy never render for an agent that does not
 * exist. `initial` seeds the entity/model the surface renders at first paint
 * (the mount read then refreshes both). */
export function MemberAgentEntry({ actions, navigate, initial = null }) {
  const [agent, setAgent] = useState(initial ? initial.agent : undefined); // undefined = still reading; null = none exists yet
  const [model, setModel] = useState(initial ? initial.model : null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");

  const reload = async () => {
    try {
      const [agentRead, modelRead] = await Promise.all([actions.loadMyAgent(), actions.loadMyModel()]);
      setAgent(agentRead?.agent ?? null);
      setModel(modelRead);
      setReadError("");
    } catch (failure) {
      setReadError(messageOf(failure));
    }
  };

  useEffect(() => {
    if (typeof actions?.loadMyAgent === "function") void reload();
    else setAgent(null); // eslint-disable-line react-hooks/exhaustive-deps
  }, [actions?.loadMyAgent]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await actions.createMyAgent(name);
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  if (agent === undefined) {
    return <Paper elevation={0} sx={surface}>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>Reading your agent…</Typography>
    </Paper>;
  }
  if (readError) {
    return <Paper elevation={0} sx={surface}>
      <Alert severity="warning">{readError}</Alert>
    </Paper>;
  }
  const copy = memberStateCopy(model);
  return (
    <Paper elevation={0} sx={surface}>
      {agent ? (
        <>
          <Typography variant="h5" sx={{ fontWeight: 600 }}>{agent.name}</Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>Your agent</Typography>
          <Alert severity={copy.tone}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{copy.line}</Typography>
            {copy.reason && <Typography variant="body2">{copy.reason}</Typography>}
          </Alert>
          <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
            {navigate && (
              <Button size="small" variant="outlined" onClick={() => navigate("/settings/ai/agents")}>Model settings</Button>
            )}
            {navigate && (
              <Button size="small" variant="outlined" onClick={() => navigate("/settings/ai/llm-settings")}>LLM Settings</Button>
            )}
          </Stack>
        </>
      ) : (
        <>
          <Typography variant="h5" sx={{ fontWeight: 600 }}>Create your agent</Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
            The hub has no agent of yours yet — name it here and it becomes the agent everywhere the hub shows agents.
          </Typography>
          <Box component="form" onSubmit={create}>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ alignItems: { sm: "center" } }}>
              <TextField size="small" label="Your agent's name" value={name}
                onChange={(event) => setName(event.target.value)} />
              <Button type="submit" variant="contained" disabled={busy || !name.trim()}>Create agent</Button>
            </Stack>
            {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
          </Box>
          <Typography variant="body2" sx={{ color: "text.muted", mt: 1.5 }}>
            The running model, profile assignments, and provenance appear once the agent exists — never before.
          </Typography>
        </>
      )}
    </Paper>
  );
}

export function Agent({ actions, scope = "all" }) {
  const [model, setModel] = useState(null);
  const [profiles, setProfiles] = useState(null);
  const [adminProfiles, setAdminProfiles] = useState(null);
  const [adminError, setAdminError] = useState("");
  const [assignments, setAssignments] = useState(null);
  const [typeState, setTypeState] = useState(null);
  const [assignmentsError, setAssignmentsError] = useState("");
  const [memberError, setMemberError] = useState("");
  const [chooseBusy, setChooseBusy] = useState(false);
  const [chooseError, setChooseError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [assignError, setAssignError] = useState("");
  const [memberNames, setMemberNames] = useState(null);

  const reloadMember = async () => {
    setMemberError("");
    try {
      setModel(await actions.loadMyModel());
    } catch (failure) {
      setModel(null);
      setMemberError(messageOf(failure));
    }
  };

  useEffect(() => {
    let stale = false;
    void (async () => {
      setMemberError("");
      try {
        const [mine, selectable] = await Promise.all([actions.loadMyModel(), actions.loadSelectableProfiles()]);
        if (stale) return;
        setModel(mine);
        setProfiles(Array.isArray(selectable?.profiles) ? selectable.profiles : []);
      } catch (failure) {
        if (!stale) {
          setMemberError(messageOf(failure));
          setProfiles(null);
        }
      }
      setAdminError("");
      try {
        const listed = await actions.loadAdminProfiles();
        if (stale) return;
        setAdminProfiles(Array.isArray(listed?.profiles) ? listed.profiles : []);
      } catch (failure) {
        if (!stale) {
          setAdminProfiles(null);
          setAdminError(messageOf(failure));
        }
      }
      setAssignmentsError("");
      try {
        const [all, typed] = await Promise.all([actions.loadAssignments(), actions.loadAssignments({ agentType: "household-member" })]);
        if (stale) return;
        setAssignments(Array.isArray(all?.rows) ? all.rows : []);
        setTypeState(typed ?? null);
      } catch (failure) {
        if (!stale) {
          setAssignments(null);
          setTypeState(null);
          setAssignmentsError(messageOf(failure));
        }
      }
      if (!stale) void loadMemberNamesRows();
    })();
    return () => { stale = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps — one mount pass

  const choose = async (profileId) => {
    setChooseBusy(true);
    setChooseError("");
    try {
      await actions.chooseModel(profileId);
      await reloadMember();
      return true;
    } catch (failure) {
      setChooseError(messageOf(failure));
      return false;
    } finally {
      setChooseBusy(false);
    }
  };

  const reloadAdmin = async () => {
    setAdminBusy(true);
    try {
      const listed = await actions.loadAdminProfiles();
      setAdminProfiles(Array.isArray(listed?.profiles) ? listed.profiles : []);
      const [all, typed] = await Promise.all([actions.loadAssignments(), actions.loadAssignments({ agentType: "household-member" })]);
      setAssignments(Array.isArray(all?.rows) ? all.rows : []);
      setTypeState(typed ?? null);
    } catch (failure) {
      setAdminError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  const define = async (draft) => {
    setCreateError("");
    setAdminBusy(true);
    try {
      await actions.defineProfile(draft);
      await reloadAdmin();
      return true;
    } catch (failure) {
      setCreateError(messageOf(failure));
      return false;
    } finally {
      setAdminBusy(false);
    }
  };

  const flipAvailability = async (profile, memberSelectable) => {
    setAdminBusy(true);
    try {
      await actions.setProfileAvailability(profile._id, memberSelectable);
      await reloadAdmin();
    } catch (failure) {
      setAdminError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  const assign = async (target, profileId) => {
    setAssignError("");
    setAdminBusy(true);
    try {
      await actions.assignProfile(assignmentPayload(target, profileId).target, profileId);
      await reloadAdmin();
      return true;
    } catch (failure) {
      setAssignError(messageOf(failure));
      return false;
    } finally {
      setAdminBusy(false);
    }
  };

  const revoke = async (row) => {
    setAdminBusy(true);
    try {
      await actions.revokeAssignment(row._id);
      await reloadAdmin();
    } catch (failure) {
      setAdminError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  const loadCandidates = (q) => {
    if (typeof actions?.loadMemberNames !== "function") return Promise.resolve({ candidates: [] });
    return Promise.resolve().then(() => actions.loadMemberNames(typeof q === "string" ? q : ""))
      .then((result) => ({ candidates: (Array.isArray(result?.members) ? result.members : []).map((row) => ({ did: row.did, name: row.name, role: row.role })) }));
  };
  const loadMemberNamesRows = async () => {
    try {
      const result = await actions?.loadMemberNames?.();
      setMemberNames(Array.isArray(result?.members) ? result.members : []);
    } catch { /* rows render the family-language fallback */ }
  };
  const agentsScope = scope === "all" || scope === "agents";
  const llmScope = scope === "all" || scope === "llm";
  return (
    <Box sx={{ pb: 4 }}>
      {agentsScope && (
        <>
          <Typography variant="body2" sx={{ color: "text.secondary", mb: 1.5 }}>
            Model profiles decide where your household's agents think. The hub admin defines them and keeps them available or withheld; parents narrow what their members' agents may use, inside the family organizer.
          </Typography>
          <MyAgentCard
            agentName={model?.agent?.name ?? null}
            model={model}
            profiles={profiles ?? []}
            busy={chooseBusy}
            error={memberError}
            chooseError={chooseError}
            onChoose={choose}
            onRefresh={reloadMember}
          />
          <TypeAssignmentState typeState={typeState} error={assignmentsError} />
          <AssignForm profiles={adminProfiles ?? []} busy={adminBusy} error={assignError} onAssign={assign} loadCandidates={loadCandidates} />
          <Paper elevation={0} sx={surface}>
            <SectionHeader title="Current assignments" />
            {!assignmentsError && Array.isArray(assignments) && assignments.length === 0 && (
              <EmptyLine>Nothing assigned yet — personal agents (per member) above name the unassigned state.</EmptyLine>
            )}
            {(assignments ?? []).map((row) => (
              <AssignmentRow key={row._id} row={row} busy={adminBusy} onRevoke={revoke} names={memberNames} />
            ))}
          </Paper>
        </>
      )}
      {llmScope && (
        <ProfilesAdmin
          profiles={adminProfiles ?? []}
          error={adminError}
          busy={adminBusy}
          onAvailability={flipAvailability}
          onOpenCreate={() => { setCreateError(""); setCreateOpen(true); }}
        />
      )}
      <CreateProfileDialog
        open={createOpen}
        busy={adminBusy}
        error={createError}
        onClose={() => setCreateOpen(false)}
        onSubmit={define}
        loadDiscovery={actions?.loadDiscovery ?? (() => Promise.resolve({ candidates: [], unreachable: [], at: null }))}
        confirmDiscoveryEndpoint={actions?.confirmDiscoveryEndpoint ?? (async () => null)}
      />
    </Box>
  );
}

export default Agent;
