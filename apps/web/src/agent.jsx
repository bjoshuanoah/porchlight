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
import React, { useEffect, useRef, useState } from "react";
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
// PORCH-165: the conversation state machine (event application, idempotent
// settle) and the standing outage bound of record. The state machine is the
// pure module (live.js twin); the transport rides agent-chat.js at app scope.
// PORCH-172: the conversations list helpers and the page-bounded history
// reads ride the same pure module — no parallel state, no second store.
import {
  applyConversationEvent, conversationFromEntriesPage, conversationRowsAfterActivity,
  conversationRowsAfterLabel, conversationsFromList, echoMessage, dropEcho, emptyConversationState, prependConversationPage,
  toolRefusalCopy, upsertConversationRow,
  personalityDraftOf, stripPersonalityDrafts,
} from "./agent-conversation.js";
import { STALE_RECOVERY_MAX_ATTEMPTS } from "./stale-recovery.js";
import { viewerRole } from "./member-directory.js";
import {
  MEMBER_AGENT_TYPE_LABEL, PROVIDER_CLASSES, advancedFormReady, agentTypeLabel,
  assignmentNameRows, assignmentPayload, assignmentPickerCandidates,
  assignmentTargetLabel, candidatePayload, discoveryShape,
  endpointFormReady, endpointSaveCopy, endpointStateCopy, memberStateCopy, modelsFromText,
  narrowingPayload, profileFormReady, providerClassLabel,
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
 * name of record renders at the top of the card) with the member's own
 * label beside it (PORCH-167 identity: names, never DIDs — the label rides
 * the open identity session, never a parallel read), the running model +
 * class, the earned state named (never silent), and the member-selectable
 * list. */
export function MyAgentCard({ agentName, memberLabel = null, model, profiles, busy, error, chooseError, onChoose, onRefresh }) {
  const copy = memberStateCopy(model);
  return (
    <Paper elevation={0} sx={surface}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600, flex: 1 }}>
          {agentName ? `${agentName} — your agent` : "Your agent"}
        </Typography>
        <Typography variant="caption" sx={{ color: "text.secondary" }}>{memberLabel || "You"}</Typography>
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
 * the availability flip whose withholding is the hub's audited ceiling, and
 * the PORCH-169 removal control (the hub's guarded delete — refusals render
 * in place on the list, naming every reference in plain language). */
export function ProfileRow({ profile, busy, onAvailability, onDelete }) {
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
      <Button size="small" color="error" disabled={busy} onClick={() => onDelete(profile)}>Remove</Button>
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
      submit(event, candidatePayload({ name: pick.name.trim(), candidate: pick, modelId: pickModel, endpointRef: endpoint._id, memberSelectable: pick.memberSelectable }));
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
                  {(pick.models ?? []).length === 0 && (
                    <Alert severity="info">
                      <Typography variant="body2">This service lists no models. Open its Edit dialog in the LLM endpoints section and add the model ids it serves — or use the advanced path below.</Typography>
                    </Alert>
                  )}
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

/** PORCH-164: one endpoint row of record in the LLM Settings endpoints
 * section — name, provider class, and live state (the hub's verbatim reason
 * under unreachable rows). The address and its secrets-reference note render
 * here only: this surface is admin-gated hub-side and member surfaces never
 * receive it. */
function EndpointRow({ endpoint, busy, onEdit, onDelete }) {
  const copy = endpointStateCopy(endpoint);
  const native = endpoint.providerClass === "native-mlx";
  return (
    <Stack spacing={0.5} sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }} alignItems={{ sm: "center" }}>
        <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 160 } }}>{endpoint.name}</Typography>
        <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
          {providerClassLabel(endpoint.providerClass)}
          {!native && endpoint.serviceAddress ? ` · ${endpoint.serviceAddress}` : ""}
          {endpoint.credentialSet ? " · credential stored as a secrets ref" : ""}
        </Typography>
        <Stack direction="row" spacing={1} alignItems="center">
          <Alert severity={copy.tone} icon={false} sx={{ py: 0, px: 1, minHeight: 28, "& .MuiAlert-message": { p: 0 } }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{copy.line}</Typography>
          </Alert>
          {!native && (
            <Button size="small" variant="outlined" disabled={busy} onClick={() => onEdit(endpoint)}>Edit</Button>
          )}
          <Button size="small" color="error" disabled={busy} onClick={() => onDelete(endpoint)}>Remove</Button>
        </Stack>
      </Stack>
      {copy.reason && <Typography variant="body2" sx={{ color: "text.secondary" }}>{copy.reason}</Typography>}
    </Stack>
  );
}

/** PORCH-164: the LLM Settings endpoints section of record — every endpoint
 * of record (discovered and manually added) with its live state. The reads
 * refuse non-admins hub-side; the refusal renders verbatim inline. Adds ride
 * the add dialog (discovery-first, manual first-class); removal rides the
 * guarded delete whose refusal names the referencing profiles. */
export function EndpointsAdmin({ endpoints, error, busy, deleteError, onRefresh, onOpenAdd, onEdit, onDelete }) {
  return (
    <Paper elevation={0} sx={surface}>
      <SectionHeader title="LLM endpoints" action={(
        <Stack direction="row" spacing={1}>
          <Button size="small" startIcon={<RefreshOutlined />} disabled={busy} onClick={onRefresh}>Re-check</Button>
          <Button size="small" variant="contained" startIcon={<AddOutlined />} onClick={onOpenAdd}>Add endpoint</Button>
        </Stack>
      )} />
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
        Every LLM endpoint of record — discovered and manually added — with its live state as the hub found it. Addresses and credentials are the hub admin's view; member surfaces never render them.
      </Typography>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {deleteError && <Alert severity="warning" sx={{ mb: 1.5 }}>{deleteError}</Alert>}
      {!error && Array.isArray(endpoints) && endpoints.length === 0 && (
        <EmptyLine>No LLM endpoints of record yet — add one by scan or by hand below.</EmptyLine>
      )}
      {(endpoints ?? []).map((endpoint) => (
        <EndpointRow key={endpoint._id} endpoint={endpoint} busy={busy} onEdit={onEdit} onDelete={onDelete} />
      ))}
    </Paper>
  );
}

/** PORCH-164: the add-endpoint flow — discovery-first (it opens with the
 * SAME scan the profile-creation flow uses) with manual entry as a
 * first-class path: the address is typed here only, by the hub admin. On
 * save the provider-class probe's verdict renders; an unreachable save lands
 * in the named unreachable state (never refused for being down). An optional
 * credential rides once in this form — the hub stores a secret reference,
 * never this text. */
export function AddEndpointDialog({ open, busy, error, onClose, onSave, loadDiscovery }) {
  // No preselected class — the class fixes the wire protocol (/api/chat vs
  // /chat/completions), and a silent default picked Ollama-class for every
  // manually typed address (Brian's Nov 29 report: a typed cloud URL landed
  // as "Local server"). The admin names the class; the hub verifies the
  // address shape; the probe verifies the verdict.
  const emptyManual = { name: "", providerClass: "", serviceAddress: "", models: "", credential: "" };
  const [mode, setMode] = useState("scan");
  const [discovery, setDiscovery] = useState(null);
  const [pick, setPick] = useState(null);
  const [draft, setDraft] = useState(emptyManual);
  const [scanError, setScanError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [verdict, setVerdict] = useState(null);

  const scan = async () => {
    setDiscovery(null);
    setPick(null);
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
      setMode("scan"); // eslint-disable-line react-hooks/exhaustive-deps
      setDraft(emptyManual); // eslint-disable-line react-hooks/exhaustive-deps
      setVerdict(null); // eslint-disable-line react-hooks/exhaustive-deps
      setSaveError(""); // eslint-disable-line react-hooks/exhaustive-deps
      void scan();
    } // eslint-disable-line react-hooks/exhaustive-deps
  }, [open]);

  const save = async (payload) => {
    setSaveError("");
    try {
      setVerdict(endpointSaveCopy(await onSave(payload)));
      return true;
    } catch (failure) {
      setSaveError(messageOf(failure));
      return false;
    }
  };

  const savePick = async (event) => {
    event.preventDefault();
    await save({ ...pick, name: pick.name ?? "", models: pick.models ?? [], source: "discovery", credential: "" });
  };

  const submitManual = async (event) => {
    event.preventDefault();
    await save({ ...draft, models: modelsFromText(draft.models), source: "manual" });
  };

  const native = draft.providerClass === "native-mlx";
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Add an LLM endpoint</DialogTitle>
      <DialogContent>
        {verdict ? (
          <Stack spacing={1.5} sx={{ mt: 0.5 }}>
            <Alert severity={verdict.tone}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{verdict.line}</Typography>
              {verdict.reason && <Typography variant="body2">{verdict.reason}</Typography>}
            </Alert>
            <Typography variant="body2" sx={{ color: "text.muted" }}>
              The endpoint of record carries this state hub-side; the LLM Settings section renders it until the hub finds it answering again.
            </Typography>
            <Stack direction="row" spacing={1}>
              <Button variant="outlined" onClick={() => { setVerdict(null); setPick(null); void scan(); }}>
                Add another
              </Button>
              <Button variant="contained" onClick={onClose}>Done</Button>
            </Stack>
          </Stack>
        ) : (
          <Stack spacing={1.5} sx={{ mt: 0.5 }}>
            <Stack direction="row" spacing={1}>
              <Button size="small" variant={mode === "scan" ? "contained" : "outlined"}
                onClick={() => { setMode("scan"); setDraft(emptyManual); }}>
                Scan the deployment
              </Button>
              <Button size="small" variant={mode === "manual" ? "contained" : "outlined"}
                onClick={() => { setMode("manual"); setPick(null); }}>
                Add manually
              </Button>
            </Stack>
            {mode === "scan" && (
              <>
                {discovery === null && (
                  <Typography variant="body2" sx={{ color: "text.secondary" }}>
                    Scanning the deployment for inference services — local model servers, OpenAI-spec endpoints, and this hub's own runtime…
                  </Typography>
                )}
                {discovery !== null && (
                  <DiscoveryCandidateList
                    discovery={discovery}
                    pick={pick}
                    pickModel={null}
                    onPick={(candidate) => setPick(candidate)}
                  />
                )}
                {scanError && <Alert severity="warning">{scanError}</Alert>}
                {pick && (
                  <Box component="form" onSubmit={savePick}>
                    <Stack spacing={1.5}>
                      <TextField size="small" label="Name (defaults to what the hub found)"
                        value={pick.name ?? ""}
                        onChange={(event) => setPick((value) => ({ ...value, name: event.target.value }))} />
                      <Button type="submit" variant="contained" disabled={busy}>Save endpoint</Button>
                    </Stack>
                  </Box>
                )}
              </>
            )}
            {mode === "manual" && (
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                A first-class path for services discovery cannot see — the service address is typed here, by the hub admin, and nowhere else.
              </Typography>
            )}
            {mode === "manual" && (
              <Box component="form" onSubmit={submitManual}>
                <Stack spacing={2}>
                  <TextField size="small" label="Name (defaults to the address)" value={draft.name}
                    onChange={(event) => setDraft((value) => ({ ...value, name: event.target.value }))} />
                  <FormControl size="small" fullWidth disabled={mode !== "manual"} error={mode === "manual" && draft.providerClass === ""}
                    helperText="Names the wire protocol the hub speaks to this endpoint. Ollama-class covers a local Ollama (e.g. http://192.168.1.18:11434) AND Ollama Cloud (https://ollama.com); OpenAI-spec covers any /v1/chat/completions service. The save probe then verifies the choice."
                  >
                    <InputLabel id="agent-endpoint-class-label">Provider class</InputLabel>
                    <Select labelId="agent-endpoint-class-label" label="Provider class" value={draft.providerClass}
                      onChange={(event) => setDraft((value) => ({ ...value, providerClass: event.target.value }))}>
                      {PROVIDER_CLASSES.map((cls) => (
                        <MenuItem key={cls} value={cls}>{providerClassLabel(cls)}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                  {!native && (
                    <TextField size="small" label="Service address" placeholder="e.g. http://127.0.0.1:11434"
                      value={draft.serviceAddress}
                      onChange={(event) => setDraft((value) => ({ ...value, serviceAddress: event.target.value }))} />
                  )}
                  {!native && (
                    <TextField size="small" label="Models (comma-separated)" value={draft.models}
                      onChange={(event) => setDraft((value) => ({ ...value, models: event.target.value }))} />
                  )}
                  {!native && (
                    <TextField size="small" label="Credential (optional)" value={draft.credential}
                      helperText="Stored as a secrets reference — the credential text is never kept on the endpoint record. Endpoints that gate their calls (Ollama Cloud's API key, an OpenAI-spec service's key) need it here; the probe verifies the credential itself."
                      onChange={(event) => setDraft((value) => ({ ...value, credential: event.target.value }))} />
                  )}
                  <Button type="submit" variant="contained" disabled={busy || !endpointFormReady(draft)}>
                    Save endpoint
                  </Button>
                </Stack>
              </Box>
            )}
          </Stack>
        )}
      </DialogContent>
      {!verdict && (
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      )}
      {error && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{error}</Alert>}
    </Dialog>
  );
}

/** PORCH-164: the edit surface of record for an endpoint — the same fields
 * the manual path captures, prefilled; the save re-probes and the verdict
 * renders. Native endpoints carry no address (this hub's own runtime). */
export function EditEndpointDialog({ open, endpoint, busy, error, onClose, onSave }) {
  const toText = (models) => (Array.isArray(models) ? models.join(", ") : "");
  const [draft, setDraft] = useState({ name: "", serviceAddress: "", models: "", credential: "" });
  const [saveError, setSaveError] = useState("");
  const [verdict, setVerdict] = useState(null);

  useEffect(() => {
    if (open && endpoint) {
      setDraft({ name: endpoint.name ?? "", serviceAddress: endpoint.serviceAddress ?? "", models: toText(endpoint.models), credential: "" }); // eslint-disable-line react-hooks/exhaustive-deps
      setVerdict(null); // eslint-disable-line react-hooks/exhaustive-deps
      setSaveError(""); // eslint-disable-line react-hooks/exhaustive-deps
    } // eslint-disable-line react-hooks/exhaustive-deps
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!endpoint) return null;
  const native = endpoint.providerClass === "native-mlx";
  const submit = async (event) => {
    event.preventDefault();
    setSaveError("");
    try {
      setVerdict(endpointSaveCopy(await onSave(endpoint._id, { ...draft, models: modelsFromText(draft.models) })));
    } catch (failure) {
      setSaveError(messageOf(failure));
    }
  };
  const ready = endpointFormReady({ ...draft, providerClass: endpoint.providerClass });
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Edit “{endpoint.name}”</DialogTitle>
      <DialogContent>
        {verdict ? (
          <Stack spacing={1.5} sx={{ mt: 0.5 }}>
            <Alert severity={verdict.tone}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{verdict.line}</Typography>
              {verdict.reason && <Typography variant="body2">{verdict.reason}</Typography>}
            </Alert>
            <Button variant="contained" onClick={onClose}>Done</Button>
          </Stack>
        ) : (
          <Box component="form" onSubmit={submit}>
            <Stack spacing={2} sx={{ mt: 0.5 }}>
              <TextField size="small" label="Name" value={draft.name}
                onChange={(event) => setDraft((value) => ({ ...value, name: event.target.value }))} />
              {!native && (
                <TextField size="small" label="Service address" value={draft.serviceAddress}
                  onChange={(event) => setDraft((value) => ({ ...value, serviceAddress: event.target.value }))} />
              )}
              {!native && (
                <TextField size="small" label="Models (comma-separated)" value={draft.models}
                  onChange={(event) => setDraft((value) => ({ ...value, models: event.target.value }))} />
              )}
              {!native && (
                <TextField size="small" label="Credential (optional)" value={draft.credential}
                  helperText="Leave empty to keep the stored secrets reference. A new credential again lands as a reference — never record text."
                  onChange={(event) => setDraft((value) => ({ ...value, credential: event.target.value }))} />
              )}
              <Button type="submit" variant="contained" disabled={busy || !ready}>Save changes</Button>
              {saveError && <Alert severity="warning">{saveError}</Alert>}
            </Stack>
          </Box>
        )}
      </DialogContent>
      {!verdict && (
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      )}
      {error && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{error}</Alert>}
    </Dialog>
  );
}

/** The hub-admin profiles card: every defined profile (including withheld
 * ones — availability is the admin's ruling to make, not hide) and the
 * define action. A non-admin's read refuses hub-side; the refusal renders. */
export function ProfilesAdmin({ profiles, error, busy, deleteError, onAvailability, onOpenCreate, onDelete }) {
  return (
    <Paper elevation={0} sx={surface}>
      <SectionHeader title="Model profiles" action={(
        <Button size="small" startIcon={<AddOutlined />} onClick={onOpenCreate}>Define a profile</Button>
      )} />
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
        Each profile names where an agent thinks — model and provider class. Endpoint references resolve in the hub's existing secrets handling; members never see addresses or keys.
      </Typography>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {deleteError && <Alert severity="warning" sx={{ mb: 1.5 }}>{deleteError}</Alert>}
      {!error && Array.isArray(profiles) && profiles.length === 0 && (
        <EmptyLine>No profiles defined yet — define one to assign it to an agent type or member.</EmptyLine>
      )}
      {(profiles ?? []).map((profile) => (
        <ProfileRow key={profile._id} profile={profile} busy={busy} onAvailability={onAvailability} onDelete={onDelete} />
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
/** PORCH-172: the member's conversations of record — the list (a
 * projection over the runtime session index, recent-first), switching, and
 * starting a fresh conversation. Pure surface. */
export function ConversationList({ conversations, selectedId = null, onSelect, onStart }) {
  const rows = Array.isArray(conversations) ? conversations : [];
  return (
    <Box sx={{ mt: 2 }}>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: "center", flexWrap: "wrap", rowGap: 0.5 }}>
        {rows.map((row) => (
          <Button key={row.id} size="small" variant={row.id === selectedId ? "contained" : "outlined"}
            onClick={() => onSelect?.(row.id)} sx={{ textTransform: "none" }}>
            {row.label ?? (row.origin ? "Branched conversation" : "Conversation")}
          </Button>
        ))}
        {onStart && (
          <Button size="small" startIcon={<AddOutlined />} onClick={onStart} sx={{ textTransform: "none" }}>
            New conversation
          </Button>
        )}
      </Stack>
    </Box>
  );
}

/**
 * PORCH-174: the guided flow's confirmable draft card — the plain-language
 * personality the agent composed in conversation, rendered as a card the
 * member reads and confirms. Confirmation rides the ONE personality write
 * path (PUT /agent/me/personality); the card never renders template syntax
 * and never carries anything but the member's own words back.
 */
export function PersonalityDraftCard({ draft, saved = false, busy = false, agentName = "Your agent", onConfirm }) {
  return (
    <Paper elevation={0} sx={{ p: 1.5, mt: 0.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>Here&apos;s the personality {agentName} heard from you</Typography>
      <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", mt: 0.5 }}>{draft}</Typography>
      {saved ? (
        <Typography variant="caption" sx={{ color: "text.muted", display: "block", mt: 1 }}>
          Saved — live from your next exchange, everywhere your agent talks.
        </Typography>
      ) : (
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", mt: 1 }}>
          <Button size="small" variant="contained" disabled={busy} onClick={onConfirm}>Confirm this</Button>
          <Typography variant="caption" sx={{ color: "text.muted" }}>Confirming applies it live — nothing restarts.</Typography>
        </Stack>
      )}
    </Paper>
  );
}

/** PORCH-165: the member agent's conversation pane — the member's runtime
 * memory stream rendered. PORCH-167 (identity + privacy posture): the pane
 * renders the agent's name and member labels — names, never DIDs. History
 * rows render chronologically (user +
 * agent); a successful tool row is one compact muted line with its text
 * omitted (tool activity is named, never narrated), while a REFUSED tool
 * call (PORCH-168) renders its plain-language refusal inline in the
 * conversation — never a silent drop. The live turn streams into a pending
 * bubble keyed by its turnId and folds into the settled answer at settle —
 * idempotent (agent-chat.js owns the state machine). The typed degradation
 * (E_PROVIDER_DEGRADED) renders NAMED via the memberStateCopy law; the
 * socket's re-arm (realtime.js discipline) re-renders no error while the
 * attempts gate is unspent — only an established-then-lost outage past the
 * bound earns the warning, and a mid-flap renders the muted reconnecting
 * status. Nothing renders a DID, endpoint address, token, key, or
 * secret-ref — the state machine reads the envelope field-by-field, so the
 * renderer has no internals to print. Pure surface: state in props, actions
 * via callbacks; the app-scope stream (main.jsx) feeds the events. */
export function ConversationPane({ agent, model, conversation, streamState, degraded, sendBusy = false, onSend, onLoadEarlier, onRename, topicRemembered = null, onRemember = null, onSetDown = null, memoryBusy = false, personalitySaved = null, onConfirmPersonality = null, personalityConfirmBusy = false }) {
  const [draft, setDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [labelDraft, setLabelDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const rows = conversation?.entries ?? [];
  const pendings = (conversation?.pendingOrder ?? [])
    .filter((turnId) => typeof conversation?.pending?.[turnId] === "string" && conversation.pending[turnId] !== "")
    .map((turnId) => ({ turnId, text: conversation.pending[turnId] }));
  // PORCH-181: the activity family — the composing state and the provider
  // retry count of the open turn.
  const thinkingOf = (turnId) => Boolean(conversation?.thinking?.[turnId]);
  const retriesOf = (turnId) => Number(conversation?.retries?.[turnId] ?? 0);
  // The earn bound is the standing bounded backoff of record (PORCH-102/117):
  // attempts spent ⇒ the named outage render; before that, loading copy.
  const outaged = Boolean(streamState?.established === true && streamState?.connected === false
    && Number(streamState?.attempts ?? 0) >= STALE_RECOVERY_MAX_ATTEMPTS);
  const rearming = Boolean(streamState?.connected === false && !outaged);
  const degradedCopy = degraded
    ? memberStateCopy({ state: "degraded", reason: degraded.message || "Your agent's provider could not answer this time." })
    : null;
  // The provenance line of record: per-row when settled with provenance
  // (chat.state / the POST settle), else the running model's view.
  const provenanceOf = (row) => {
    if (row?.provenance?.modelId) return `${row.provenance.modelId} · ${providerClassLabel(row.provenance.providerClass)}`;
    const modelView = model?.model;
    if (!modelView) return null;
    return `${[modelView.name, modelView.modelId].filter(Boolean).join(" ")} · ${providerClassLabel(modelView.providerClass)}`;
  };
  const submit = (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend?.(text);
    setDraft("");
  };
  const startRename = () => {
    setLabelDraft(conversation?.label ?? "");
    setRenaming(true);
  };
  const saveRename = async () => {
    if (!labelDraft.trim()) return;
    setRenameBusy(true);
    try {
      await onRename?.(labelDraft.trim());
      setRenaming(false);
    } finally {
      setRenameBusy(false);
    }
  };
  // PORCH-174: the guided flow's plain-language draft of record — the last
  // agent row that carries one. The card renders it (saved state included);
  // the markers themselves render nowhere (the renderers strip them).
  const draftRow = [...rows].reverse().find((row) => row.entry.role === "agent" && personalityDraftOf(row.entry.text)) ?? null;
  const openDraft = draftRow ? draftRow.entry.text : null;
  const openDraftText = openDraft ? personalityDraftOf(openDraft) : null;
  return (
    <Box sx={{ mt: 2 }}>
      {/* PORCH-172: the conversation of record heads the pane — the agent
          named it from the first exchange; the member may rename it inline. */}
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>{conversation?.label ?? "Conversation"}</Typography>
        {renaming ? (
          <>
            <TextField size="small" label="Name this conversation" value={labelDraft} autoFocus
              onChange={(event) => setLabelDraft(event.target.value)} sx={{ minWidth: 220 }} />
            <Button size="small" variant="outlined" onClick={() => void saveRename()} disabled={renameBusy || !labelDraft.trim()}>Save name</Button>
            <Button size="small" onClick={() => setRenaming(false)} disabled={renameBusy}>Cancel</Button>
          </>
        ) : (
          <Button size="small" onClick={startRename} sx={{ minWidth: 0 }}>Rename</Button>
        )}
        {/* PORCH-173: the member's own "agent remembers this topic" — the
            topic of record of this conversation, remembered or set down by
            the member; the choice of record is protected from agent
            curation hub-side. */}
        {(() => {
          const turns = conversation?.entries ?? [];
          const topic = turns.length ? (turns[turns.length - 1]?.entry?.topic ?? "general") : null;
          if (!topic || !onRemember) return null;
          if (topicRemembered && !onSetDown) return null;
          return (
            <Button size="small" sx={{ minWidth: 0 }} disabled={memoryBusy}
              onClick={() => (topicRemembered ? onSetDown?.(topic) : onRemember?.(topic))}>
              {topicRemembered ? `Set “${topic}” down` : `Remember “${topic}”`}
            </Button>
          );
        })()}
      </Stack>
      {rearming && (
        <Typography variant="body2" sx={{ color: "text.muted", mt: 0.5 }}>Reconnecting…</Typography>
      )}
      {outaged && (
        <Alert severity="warning" sx={{ mt: 0.5 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>The conversation stream is unreachable right now</Typography>
          <Typography variant="body2">The hub cannot be re-reached from this device yet — the stream re-arms on its own; sending still works and lands in the record.</Typography>
        </Alert>
      )}
      {degradedCopy && (
        <Alert severity={degradedCopy.tone} sx={{ mt: 0.5 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{degradedCopy.line}</Typography>
          {degradedCopy.reason && <Typography variant="body2">{degradedCopy.reason}</Typography>}
        </Alert>
      )}
      <Stack spacing={1} sx={{ mt: 1 }}>
        {conversation?.hasMore && (
          <Button size="small" onClick={() => void onLoadEarlier?.()} sx={{ alignSelf: "center" }}>
            Load earlier messages
          </Button>
        )}
        {rows.map((row) => (row.entry.role === "tool" ? (() => {
          // PORCH-168: a refused tool call renders the hub's plain-language
          // refusal INLINE in the conversation — never a silent drop, never
          // a fabricated success. A successful call stays the compact muted
          // line of record (tool activity is named, never narrated).
          const refusal = toolRefusalCopy(row.entry);
          return refusal ? (
            <Box key={row.entry.id} sx={{ alignSelf: "flex-start" }}>
              <Typography variant="caption" sx={{ color: "text.muted" }}>{agent?.name ?? "Your agent"}</Typography>
              <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", color: "text.secondary" }}>{refusal}</Typography>
            </Box>
          ) : (
            <Typography key={row.entry.id} variant="caption" sx={{ color: "text.muted" }}>Tool used</Typography>
          );
        })() : (
          <Box key={row.entry.id} sx={{ maxWidth: "85%", alignSelf: row.entry.role === "user" ? "flex-end" : "flex-start" }}>
            <Typography variant="caption" sx={{ color: "text.muted" }}>{row.entry.role === "user" ? "You" : (agent?.name ?? "Your agent")}</Typography>
            <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>{row.entry.role === "agent" ? stripPersonalityDrafts(row.entry.text) : row.entry.text}</Typography>
            {row.entry.role === "agent" && provenanceOf(row) && (
              <Typography variant="caption" sx={{ color: "text.muted" }}>via {provenanceOf(row)}</Typography>
            )}
            {row.entry.id === draftRow?.entry?.id && openDraftText && (
              <PersonalityDraftCard
                draft={openDraftText}
                saved={personalitySaved === openDraftText}
                busy={personalityConfirmBusy}
                agentName={agent?.name ?? "Your agent"}
                onConfirm={() => onConfirmPersonality?.(openDraftText)}
              />
            )}
          </Box>
        )))}
        {pendings.map((turn) => (
          <Box key={turn.turnId} role="status" sx={{ maxWidth: "85%", alignSelf: "flex-start" }}>
            <Typography variant="caption" sx={{ color: "text.muted" }}>{agent?.name ?? "Your agent"}</Typography>
            {/* PORCH-181: the activity family renders as it happens — the composing state before any token, the provider's retry count; the tool rows ride their own entries. */}
            {thinkingOf(turn.turnId) && !turn.text && retriesOf(turn.turnId) === 0 && (
              <Typography variant="body2" sx={{ color: "text.muted" }}>Thinking…</Typography>
            )}
            {turn.text && (
              <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>{stripPersonalityDrafts(turn.text)}</Typography>
            )}
            {retriesOf(turn.turnId) > 0 && (
              <Typography variant="caption" sx={{ color: "text.muted" }}>The provider hiccupped — retrying ({retriesOf(turn.turnId)}).</Typography>
            )}
          </Box>
        ))}
        {!rows.length && !pendings.length && (
          <Typography variant="body2" sx={{ color: "text.muted" }}>
            Your conversation with {agent?.name ?? "your agent"} opens here — the history is your agent's own memory of record.
          </Typography>
        )}
      </Stack>
      <Box component="form" onSubmit={submit} sx={{ mt: 1.5 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <TextField size="small" fullWidth label={`Message ${agent?.name ?? "your agent"}`} value={draft}
            onChange={(event) => setDraft(event.target.value)} />
          <Button type="submit" variant="contained" disabled={sendBusy || !draft.trim()}>Send</Button>
        </Stack>
      </Box>
    </Box>
  );
}

/**
 * PORCH-173: the member memory surface — "one honest view" of what the
 * member's agent carries. The three phases of record in family words: the
 * full history (everything ever said, kept full-fidelity, read-only in V1
 * — management is topic-level, nothing is ever deleted), the remembered
 * topics (each row carries its attribution: marked by the member or the
 * agent's own curation) with the remember/set-down controls, and the
 * essentials (the standing facts the agent always carries, plain language).
 * Nothing the agent carries is hidden; nothing renders a DID, an endpoint,
 * a token, or system internals.
 */
export function MemoryPanel({ agent, memory, busy = false, error = "", onLoadEarlier = null, onRemember = null, onSetDown = null }) {
  const rows = memory?.history?.entries ?? [];
  const topics = memory?.topics ?? [];
  const essentials = memory?.essentials ?? null;
  const rememberedRowCopy = (row) => {
    if (row.setBy === "member") return "Marked by you";
    if (row.setBy === "agent") return `Carried by ${agent?.name ?? "your agent"}`;
    return "Not carried";
  };
  return (
    <Box sx={{ mt: 2 }}>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        Everything you and {agent?.name ?? "your agent"} have ever said stays here in full — nothing is summarized, nothing is removed. Remembering a topic carries it into every conversation; setting one down stops the carrying (the words stay).
      </Typography>
      {error && <Alert severity="warning" sx={{ mt: 1 }}>{error}</Alert>}
      <SectionHeader title="Always carried" />
      <Paper elevation={0} sx={{ p: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
        {essentials?.identity ? (
          <>
            <Typography variant="body2">{essentials.identity}</Typography>
            {essentials.voice && <Typography variant="body2" sx={{ mt: 1, color: "text.secondary" }}>{essentials.voice}</Typography>}
            {Array.isArray(essentials.law) && essentials.law.length > 0 && (
              <Stack spacing={0.5} sx={{ mt: 1 }}>
                {essentials.law.map((line, index) => (
                  <Typography key={index} variant="body2" sx={{ color: "text.secondary" }}>{line}</Typography>
                ))}
              </Stack>
            )}
          </>
        ) : (
          <Typography variant="body2" sx={{ color: "text.muted" }}>
            The standing facts {agent?.name ?? "your agent"} always carries will appear here as you shape your agent.
          </Typography>
        )}
      </Paper>
      <SectionHeader title="Remembered topics" />
      <Stack spacing={1}>
        {topics.map((row) => (
          <Paper key={row.topic} elevation={0} sx={{ p: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: "baseline", justifyContent: "space-between" }}>
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>{row.topic}</Typography>
                <Typography variant="caption" sx={{ color: "text.muted" }}>
                  {rememberedRowCopy(row)} · {row.entries} {row.entries === 1 ? "entry" : "entries"}
                </Typography>
              </Box>
              {row.remembered ? (
                <Button size="small" onClick={() => void onSetDown?.(row.topic)} disabled={busy}>Set down</Button>
              ) : (
                <Button size="small" variant="outlined" onClick={() => void onRemember?.(row.topic)} disabled={busy}>Remember</Button>
              )}
            </Stack>
          </Paper>
        ))}
        {!topics.length && (
          <Typography variant="body2" sx={{ color: "text.muted" }}>Topics appear as conversations happen.</Typography>
        )}
      </Stack>
      <SectionHeader title="Full history" />
      <Stack spacing={1}>
        {memory?.history?.hasMore && (
          <Button size="small" sx={{ alignSelf: "center" }} onClick={() => void onLoadEarlier?.()}>Load earlier</Button>
        )}
        {rows.map((row) => (
          <Box key={row.id}>
            <Typography variant="caption" sx={{ color: "text.muted" }}>
              {row.role === "user" ? "You" : row.role === "tool" ? "Home tool" : row.role === "curation" ? "Memory" : (agent?.name ?? "Your agent")}
              {row.action ? ` · ${row.actor === "member" ? "you" : "your agent"} ${row.action === "remember" ? "remembered" : "set down"}` : ""}
            </Typography>
            <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>{row.text}</Typography>
          </Box>
        ))}
        {!rows.length && (
          <Typography variant="body2" sx={{ color: "text.muted" }}>The conversation record opens here — everything kept, in order.</Typography>
        )}
      </Stack>
    </Box>
  );
}

/**
 * PORCH-176: the member-visible topics of record — the runtime library's
 * topic model rendered named on the member's agent surface, read from the
 * ONE store (the member's memory stream; no topic collection is invented
 * client-side — a topic arriving or changing re-reads the topics vertical
 * live). Each row carries its remembered state and attribution through the
 * pair-7 curation records; per-topic remember/set-down rides the same
 * protected-curation controls the memory surface carries (the member's
 * choice of record is protected from agent curation hub-side).
 */
export function TopicsPanel({ agent, topics, busy = false, onRemember = null, onSetDown = null }) {
  const rows = Array.isArray(topics) ? topics : [];
  const rememberedRowCopy = (row) => {
    if (row.setBy === "member") return "Marked by you";
    if (row.setBy === "agent") return `Carried by ${agent?.name ?? "your agent"}`;
    return "Not carried";
  };
  return (
    <Box sx={{ mt: 1.5 }}>
      <SectionHeader title="Conversation topics" />
      <Stack spacing={1}>
        {rows.map((row) => (
          <Paper key={row.topic} elevation={0} sx={{ p: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: "baseline", justifyContent: "space-between" }}>
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>{row.topic}</Typography>
                <Typography variant="caption" sx={{ color: "text.muted" }}>
                  {`${rememberedRowCopy(row)} · ${row.entries} ${row.entries === 1 ? "entry" : "entries"}`}
                </Typography>
              </Box>
              {row.remembered ? (
                <Button size="small" onClick={() => void onSetDown?.(row.topic)} disabled={busy}>Set down</Button>
              ) : (
                <Button size="small" variant="outlined" onClick={() => void onRemember?.(row.topic)} disabled={busy}>Remember</Button>
              )}
            </Stack>
          </Paper>
        ))}
        {!rows.length && (
          <Typography variant="body2" sx={{ color: "text.muted" }}>Topics appear as conversations happen.</Typography>
        )}
      </Stack>
    </Box>
  );
}

/** The top-level member-agent surface (PORCH-162, the IA pair + naming law):
 * the member's OWN agent entity is the surface's subject. With an agent, the
 * member-chosen name renders at the top level with the member's own label
 * beside it (PORCH-167 identity: names never DIDs — the label rides the open
 * identity session, never a parallel member read) next to the agent's
 * running
 * model state; the conversation pane (PORCH-165) renders once the agent
 * exists — the member's runtime memory stream, streamed live. Without one, the surface explains the state and
 * offers the REAL creation path — naming the agent here; it persists, is
 * audited hub-side, and appears on every assignment and member surface.
 * Running-model and provenance copy never render for an agent that does not
 * exist. `initial` seeds the entity/model the surface renders at first paint
 * (the mount read then refreshes both). */
export function MemberAgentEntry({ actions, navigate, memberLabel = null, initial = null }) {
  const [agent, setAgent] = useState(initial ? initial.agent : undefined); // undefined = still reading; null = none exists yet
  const [model, setModel] = useState(initial ? initial.model : null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  // PORCH-165: the conversation pane's state — the runtime memory stream's
  // rows, the app-scope socket's stream fact, the typed degradation, and the
  // pane's own read refusal (named inline, never silent).
  // PORCH-172: the full conversation model rides the same state family —
  // the conversations list (recent-first), the selected conversation's
  // page-bounded history, forks, and the member rename. No parallel store:
  // every read and event is the member's one runtime memory stream.
  const [conversation, setConversation] = useState(() => emptyConversationState());
  const [conversations, setConversations] = useState(null); // null = still reading; [] = none yet
  const [selectedId, setSelectedId] = useState(null);
  const selectedIdRef = useRef(null);
  selectedIdRef.current = selectedId;
  const [streamState, setStreamState] = useState(null);
  const [degraded, setDegraded] = useState(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [paneError, setPaneError] = useState("");
  // PORCH-173: the honest view of the member's memory — the memory panel's
  // read of record (no parallel store; GET /me/memory is the runtime
  // stream's own projection), the view toggle, and the member's protected
  // remember/set-down writes.
  const [memoryView, setMemoryView] = useState(null); // null = not read yet
  const [showMemory, setShowMemory] = useState(false);
  const [memoryError, setMemoryError] = useState("");
  const [memoryBusy, setMemoryBusy] = useState(false);
  // PORCH-174: the guided personality flow — the draft the member confirmed
  // (the pane's saved state), the confirm write (the ONE seam), and the
  // not-yet-shaped hint's read.
  const [savedPersonality, setSavedPersonality] = useState(null);
  const [personalityConfirmBusy, setPersonalityConfirmBusy] = useState(false);

  const reload = async () => {
    try {
      const [agentRead, modelRead] = await Promise.all([actions.loadMyAgent(), actions.loadMyModel()]);
      setAgent(agentRead?.agent ?? null);
      setModel(modelRead);
      setReadError("");
      // The member-chosen name is the nav label of record (the app's state
      // pattern; no new socket, no parallel read).
      actions.onAgentNamed?.(agentRead?.agent?.name ?? null);
    } catch (failure) {
      setReadError(messageOf(failure));
    }
  };

  useEffect(() => {
    if (typeof actions?.loadMyAgent === "function") void reload();
    else setAgent(null); // eslint-disable-line react-hooks/exhaustive-deps
  }, [actions?.loadMyAgent]); // eslint-disable-line react-hooks/exhaustive-deps

  // The history read rides the conversation surfaces of record: the
  // conversations list (GET /agent/me/conversations, recent-first) and the
  // selected conversation's page-bounded history (GET entries — the member's
  // one runtime memory stream, served windowed; PORCH-172). Selection picks
  // the most recent conversation the stream carries.
  const reloadConversations = async () => {
    const read = await actions.loadConversations();
    const rows = conversationsFromList(read);
    setConversations(rows);
    setSelectedId((current) => current ?? rows[0]?.id ?? null);
    return rows;
  };
  const reloadEntries = async (conversationId) => {
    const page = await actions.loadConversationEntries(conversationId);
    setConversation(conversationFromEntriesPage(page, conversationId));
  };

  // The honest memory read (PORCH-173): panel refresh on open and after
  // the member's own writes (earlier pages ride loadMemoryEarlier).
  const reloadMemory = async () => {
    const view = await actions.loadMemory();
    setMemoryView(view);
    setMemoryError("");
    return view;
  };

  useEffect(() => {
    if (!agent || typeof actions?.loadMemory !== "function") return undefined;
    void reloadMemory().catch((failure) => setMemoryError(messageOf(failure)));
    return undefined;
  }, [agent?.agentId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The conversation's topic curation state of record (the pane's own
  // remember/set-down control reads this; null until the honest view loads).
  const turns = conversation?.entries ?? [];
  const conversationTopic = turns.length ? (turns[turns.length - 1]?.entry?.topic ?? "general") : null;
  const topicState = memoryView?.topics?.find((t) => t.topic === conversationTopic) ?? null;

  const writeMemoryTopic = async (topic, action) => {
    setMemoryBusy(true);
    try {
      const result = action === "remember" ? await actions.rememberTopic(topic) : await actions.setDownTopic(topic);
      if (result?.topic) {
        setMemoryView((current) => current ? {
          ...current,
          topics: current.topics.map((row) => (row.topic === result.topic.topic ? result.topic : row)),
        } : current);
      }
      setMemoryError("");
    } catch (failure) {
      setMemoryError(messageOf(failure));
    } finally {
      setMemoryBusy(false);
    }
  };

  const loadMemoryEarlier = async () => {
    const oldest = memoryView?.history?.entries?.[0]?.id ?? null;
    if (!oldest) return;
    try {
      const page = await actions.loadMemory({ before: oldest });
      setMemoryView((current) => current ? {
        ...page,
        history: { ...page.history, entries: [...current.history.entries, ...page.history.entries] },
      } : page);
    } catch (failure) {
      setMemoryError(messageOf(failure));
    }
  };

  // PORCH-176: the member-visible topics of record re-read from the one
  // store (the light topics vertical) — a topic arriving or changing
  // refreshes the layer live; the rows are the store's own projection, never
  // invented client-side. A transient keeps the honest rows on screen (the
  // re-arm family: the next arrival re-reads; no error copy for a refresh).
  const refreshTopics = async () => {
    try {
      const read = await actions.loadTopics();
      setMemoryView((current) => (current ? { ...current, topics: read?.topics ?? [] } : current));
    } catch {
      // The live refresh re-arms — nothing renders as an error.
    }
  };

  useEffect(() => {
    if (!agent || typeof actions?.loadConversations !== "function") return undefined;
    void reloadConversations().catch((failure) => setPaneError(messageOf(failure)));
    return undefined;
  }, [agent?.agentId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectedId || typeof actions?.loadConversationEntries !== "function") return undefined;
    setConversation(emptyConversationState());
    setDegraded(null);
    void reloadEntries(selectedId).catch((failure) => setPaneError(messageOf(failure)));
    return undefined;
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The app-scope conversation stream (main.jsx opens it once): the pane
  // subscribes here, it never opens a socket. Transient losses re-arm via
  // the stream's own discipline; events ride the agent-chat state machine.
  // PORCH-172: every envelope names its conversation — the open pane applies
  // only its own (the state machine's routing law), and the member's OTHER
  // conversations stamp the list live (labels rename rows, activity keeps
  // the recent-first order honest). The fan-out is member-scoped: the member
  // receives everything the hub emits for their did, each conversation
  // renders only its own.
  useEffect(() => {
    if (!agent || typeof actions?.subscribeConversation !== "function") return undefined;
    return actions.subscribeConversation({
      onEvent: (envelope) => {
        // PORCH-176: a topic appearing or changing arrives live — the
        // member's topics of record re-read from the one store (session
        // identity rides the envelope when a turn carries the topic;
        // curation changes ride a topic event with no session).
        if (envelope?.type === "conversation.topic") {
          void refreshTopics();
          return;
        }
        setConversation((state) => applyConversationEvent(state, envelope));
        const sid = typeof envelope?.session === "string" && envelope.session
          ? envelope.session
          : envelope?.entry?.session ?? null;
        if (!sid) return;
        if (envelope?.type === "conversation.label") {
          setConversations((rows) => conversationRowsAfterLabel(rows ?? [], sid, envelope.label));
          return;
        }
        if (sid !== selectedIdRef.current) {
          setConversations((rows) => conversationRowsAfterActivity(rows ?? [], sid,
            envelope?.entry?.at ?? new Date().toISOString()));
        }
      },
      onState: (state) => setStreamState(state),
    });
  }, [agent?.agentId, typeof actions?.subscribeConversation]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      // PORCH-166: the ruled landing — creation completes into conversation
      // in the SAME interaction: the POST returns the new agent entity and
      // the surface resolves to the pane immediately (no dashboard detour,
      // no settings tour). The follow-up read lands the running-model view
      // and the nav name of record; the entity already decides the branch.
      const result = await actions.createMyAgent(name);
      const created = result?.agent ?? null;
      if (created) setAgent(created);
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  // The socket-plane send of record (PORCH-181): the echo lands FIRST (the
  // member's words render at send, never waiting on the agent's response, a
  // store emission, or a socket arrival), then the send rides the one
  // app-scope stream; the ack settles the busy state and either confirms
  // (or names the send as a pending-steer for the live turn) or refuses —
  // a refused send drops its echo (the member's words never hang as a
  // ghost row). The turn's content arrives on the live envelopes only.
  const sendConversation = async (text, guided = false) => {
    setSendBusy(true);
    setConversation((state) => (state.sessionId === null || state.sessionId === selectedId ? echoMessage(state, text) : state));
    try {
      const ack = await actions.conversationSend?.({ text, session: selectedId ?? null, guided: guided === true });
      if (ack && ack.ok === false) {
        // A named refusal acks the send: the typed degradation renders
        // NAMED (the never-silent law), other refusals render their plain
        // message, and the refused echo drops (the member's words never
        // hang as a ghost row).
        setDegraded(isProviderDegraded(ack) ? { code: ack.code, message: ack.message } : null);
        setPaneError(isProviderDegraded(ack) ? "" : (ack.message || "The hub refused to open the turn."));
        setConversation((state) => dropEcho(state, text));
      } else if (ack?.steered) {
        // The turn was live: the message queued as pending-steer and will
        // drain at the loop's boundary (its entry confirms live); nothing
        // else to fold here.
      }
      void reloadConversations().catch(() => {});
    } catch (failure) {
      setDegraded(failure?.code ? failure : { code: failure?.code, message: messageOf(failure) });
      setConversation((state) => dropEcho(state, text));
      if (selectedId) {
        void reloadEntries(selectedId).catch(() => {});
        void reloadConversations().catch(() => {});
      }
    } finally {
      setSendBusy(false);
    }
  };

  // PORCH-174: the member reads the conversation's plain-language draft and
  // confirms it — the ONE write path (PUT /me/personality), live from the
  // next exchange; the honest view re-reads so the always-carried tier
  // stays in step.
  const confirmPersonality = async (draftText) => {
    setPersonalityConfirmBusy(true);
    try {
      await actions.savePersonality({ description: draftText });
      setSavedPersonality(draftText);
      setPaneError("");
      if (typeof actions?.loadMemory === "function") {
        setMemoryBusy(true);
        void reloadMemory().finally(() => setMemoryBusy(false));
      }
    } catch (failure) {
      setPaneError(messageOf(failure));
    } finally {
      setPersonalityConfirmBusy(false);
    }
  };

  // The entry of record (ac-1): one tap sends the plain-language ask into
  // the open conversation — the guided exchange runs on the pair-1 surface.
  const definePersonality = async () => {
    setShowMemory(false);
    await sendConversation("Help me define my agent's personality", true);
  };

  // The member renames the conversation of record (PORCH-172): the label is
  // the member's choice; the list re-renders from the returned record.
  const renameSelected = async (label) => {
    const result = await actions.renameConversation(selectedId, label);
    const renamed = result?.conversation;
    setConversations((rows) => upsertConversationRow(rows ?? [], renamed));
    if (renamed?.label !== undefined) {
      setConversation((state) => state.sessionId === renamed?.id ? { ...state, label: renamed.label ?? null } : state);
    }
  };

  // A fresh conversation: a new runtime session on the member's memory
  // stream — no history, named by the agent at its first exchange.
  const startConversation = async () => {
    try {
      const result = await actions.startConversation();
      setConversations((rows) => upsertConversationRow(rows ?? [], result?.conversation));
      if (result?.conversation?.id) setSelectedId(result.conversation.id);
      setPaneError("");
    } catch (failure) {
      setPaneError(messageOf(failure));
    }
  };

  // The load-earlier boundary: the page of record before the oldest row
  // shown (the full-fidelity stream, served windowed — PORCH-172).
  const loadEarlier = async () => {
    const oldest = conversation?.entries?.[0]?.entry?.id ?? null;
    if (!oldest || !selectedId) return;
    try {
      const page = await actions.loadConversationEntries(selectedId, { before: oldest });
      setConversation((state) => prependConversationPage(state, page, selectedId));
    } catch (failure) {
      setPaneError(messageOf(failure));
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
          {/* PORCH-167 identity of record: the agent's name with the
              member's own label beside it — names, never DIDs. */}
          <Stack direction="row" spacing={1} sx={{ alignItems: "baseline" }}>
            <Typography variant="h5" sx={{ fontWeight: 600 }}>{agent.name}</Typography>
            <Typography variant="body2" sx={{ color: "text.secondary" }}>· {memberLabel || "You"}</Typography>
          </Stack>
          <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>Your agent</Typography>
          <Alert severity={copy.tone}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{copy.line}</Typography>
            {copy.reason && <Typography variant="body2">{copy.reason}</Typography>}
          </Alert>
          <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
            {navigate && (
              <Button size="small" variant="outlined" onClick={() => navigate("/settings/ai/personality")}>Agent personality</Button>
            )}
            {navigate && (
              <Button size="small" variant="outlined" onClick={() => navigate("/settings/ai/agents")}>Model settings</Button>
            )}
            {navigate && (
              <Button size="small" variant="outlined" onClick={() => navigate("/settings/ai/llm-settings")}>LLM Settings</Button>
            )}
          </Stack>
          {/* PORCH-173: the honest view toggle — the conversation pane and
              the memory view are two renderings of the same one store. */}
          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
            <Button size="small" variant={showMemory ? "outlined" : "contained"}
              onClick={() => setShowMemory(false)}>Conversations</Button>
            <Button size="small" variant={showMemory ? "contained" : "outlined"}
              onClick={() => {
                setShowMemory(true);
                if (typeof actions?.loadMemory === "function") {
                  setMemoryBusy(true);
                  void reloadMemory().finally(() => setMemoryBusy(false));
                }
              }}>
              What your agent remembers
            </Button>
          </Stack>
          {showMemory ? (
            <MemoryPanel
              agent={agent}
              memory={memoryView}
              busy={memoryBusy}
              error={memoryError}
              onLoadEarlier={() => void loadMemoryEarlier()}
              onRemember={(topic) => void writeMemoryTopic(topic, "remember")}
              onSetDown={(topic) => void writeMemoryTopic(topic, "set-down")}
            />
          ) : (
            <>
              {/* PORCH-172: the member's conversations — switch, restart
                  fresh, rename inline. PORCH-176: the fork left the surface;
                  the topics layer below is the conversation organization of
                  record. */}
              <ConversationList
                conversations={conversations}
                selectedId={selectedId}
                onSelect={(conversationId) => setSelectedId(conversationId)}
                onStart={() => void startConversation()}
              />
              <ConversationPane
                agent={agent}
                model={model}
                conversation={conversation}
                streamState={streamState}
                degraded={degraded}
                sendBusy={sendBusy}
                onSend={sendConversation}
                onLoadEarlier={() => void loadEarlier()}
                onRename={renameSelected}
                topicRemembered={topicState?.remembered ?? null}
                onRemember={(topic) => void writeMemoryTopic(topic, "remember")}
                onSetDown={(topic) => void writeMemoryTopic(topic, "set-down")}
                memoryBusy={memoryBusy}
                personalitySaved={savedPersonality}
                onConfirmPersonality={(draftText) => void confirmPersonality(draftText)}
                personalityConfirmBusy={personalityConfirmBusy}
              />
              {/* PORCH-176: the runtime's topics render named and live on the
                  member's surface — the conversation partitions of record,
                  read from the one store; per-topic remember/set-down rides
                  the pair-7 protected-curation controls. */}
              {memoryView && (
                <TopicsPanel
                  agent={agent}
                  topics={memoryView.topics ?? []}
                  busy={memoryBusy}
                  onRemember={(topic) => void writeMemoryTopic(topic, "remember")}
                  onSetDown={(topic) => void writeMemoryTopic(topic, "set-down")}
                />
              )}
              {/* PORCH-174: the entry of record — one tap sends the ask into
                  the open conversation; the guided exchange runs in the pane. */}
              <Button size="small" onClick={() => void definePersonality()} disabled={sendBusy} sx={{ mt: 1, textTransform: "none" }}>
                Help me define my agent&apos;s personality
              </Button>
              {paneError && <Alert severity="warning" sx={{ mt: 1 }}>{paneError}</Alert>}
            </>
          )}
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

/**
 * PORCH-174: the plain editor of record — Settings shows the member's
 * agent's current personality in plain language, editable by the member;
 * the save rides the ONE write path and applies live (nothing restarts).
 * No system internals render here: plain text fields, family-facing copy,
 * and the guided flow's entry beside it. Creating-admin edit rights after
 * creation stay an open ruling — the editor carries no admin path.
 * `initial` seeds the read for first paint (the mount read then refreshes;
 * the same pattern MemberAgentEntry rides).
 */
export function PersonalityEditor({ actions, navigate, initial = null }) {
  const [view, setView] = useState(initial ? initial : undefined); // undefined = still reading
  const [description, setDescription] = useState(initial?.personality?.description ?? "");
  const [guidance, setGuidance] = useState((initial?.personality?.guidance ?? []).join("\n"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedVersion, setSavedVersion] = useState(null);
  const [readError, setReadError] = useState("");

  useEffect(() => {
    if (typeof actions?.loadPersonality !== "function") {
      setView({ personality: { description: null, guidance: [], version: 0, updatedAt: null } });
      return undefined;
    }
    let stale = false;
    void (async () => {
      try {
        const read = await actions.loadPersonality();
        if (stale) return;
        setView(read);
        setDescription(read?.personality?.description ?? "");
        setGuidance((read?.personality?.guidance ?? []).join("\n"));
      } catch (failure) {
        if (stale) return;
        setView({ personality: { description: null, guidance: [], version: 0, updatedAt: null } });
        setReadError(messageOf(failure));
      }
    })();
    return () => { stale = true; };
  }, [actions?.loadPersonality]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await actions.savePersonality({
        description,
        guidance: guidance.split("\n").map((line) => line.trim()).filter(Boolean),
      });
      setView(result);
      setSavedVersion(result?.personality?.version ?? null);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  if (view === undefined) {
    return (
      <Paper elevation={0} sx={surface}>
        <Typography variant="h6" gutterBottom>Agent personality</Typography>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>Reading your agent&apos;s personality…</Typography>
      </Paper>
    );
  }
  const notShaped = !view?.personality?.description;
  return (
    <Paper elevation={0} sx={surface}>
      <Typography variant="h6" gutterBottom>Agent personality</Typography>
      {notShaped && (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          Not shaped yet — {navigate ? "open your agent and ask for help, or write it here in plain words." : "write it here in plain words."}
        </Typography>
      )}
      {readError && <Alert severity="warning" sx={{ mt: 1 }}>{readError}</Alert>}
      <Box component="form" onSubmit={save} sx={{ mt: 1.5 }}>
        <TextField fullWidth multiline minRows={4} label="How your agent talks — the plain description"
          value={description} onChange={(event) => setDescription(event.target.value)} />
        <TextField fullWidth multiline minRows={2} label="Standing wishes — one per line" sx={{ mt: 1.5 }}
          value={guidance} onChange={(event) => setGuidance(event.target.value)} />
        <Stack direction="row" spacing={1} sx={{ mt: 1.5, alignItems: "center" }}>
          <Button type="submit" variant="contained" disabled={busy || !String(description).trim()}>Save personality</Button>
          {navigate && typeof navigate === "function" && (
            <Button variant="outlined" onClick={() => navigate("/agent")}>Help me define my agent&apos;s personality</Button>
          )}
        </Stack>
        {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
        <Typography variant="caption" sx={{ color: "text.muted", display: "block", mt: 1.5 }}>
          {savedVersion
            ? `Saved — live from your next exchange, everywhere your agent talks (instance ${savedVersion}).`
            : "Saving applies it live from your agent's next exchange — nothing restarts."}
        </Typography>
      </Box>
    </Paper>
  );
}

export function Agent({ data = null, actions, scope = "all" }) {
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
  // PORCH-164: LLM Settings endpoint management state — the endpoints of
  // record with their live state, the add/edit/delete acts riding the SAME
  // endpoint vertical hub-side.
  const [adminEndpoints, setAdminEndpoints] = useState(null);
  const [endpointsError, setEndpointsError] = useState("");
  const [deleteEndpointError, setDeleteEndpointError] = useState("");
  const [addEndpointOpen, setAddEndpointOpen] = useState(false);
  const [editEndpointTarget, setEditEndpointTarget] = useState(null);
  // PORCH-169: guarded profile removal — the hub's refusal (naming every
  // referencing assignment or family setting) renders in place on the list.
  const [deleteProfileError, setDeleteProfileError] = useState("");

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
      // PORCH-164: the endpoints of record ride their own admin read; the
      // non-admin refusal lands in the section's inline error slot.
      setEndpointsError("");
      try {
        const listed = await actions.loadEndpoints();
        if (stale) return;
        setAdminEndpoints(Array.isArray(listed?.endpoints) ? listed.endpoints : []);
      } catch (failure) {
        if (!stale) {
          setAdminEndpoints(null);
          setEndpointsError(messageOf(failure));
        }
      }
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

  // PORCH-164: the endpoints acts — re-check, add (scan or manual), edit,
  // guarded removal. Every refusal is the hub's own plain language, rendered
  // verbatim in the section's error slot.
  const reloadEndpoints = async () => {
    setAdminBusy(true);
    try {
      const listed = await actions.loadEndpoints();
      setAdminEndpoints(Array.isArray(listed?.endpoints) ? listed.endpoints : []);
      setEndpointsError("");
    } catch (failure) {
      setAdminEndpoints(null);
      setEndpointsError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  const saveEndpoint = async (draft) => {
    setAdminBusy(true);
    try {
      const saved = await actions.addEndpoint(draft);
      const listed = await actions.loadEndpoints();
      setAdminEndpoints(Array.isArray(listed?.endpoints) ? listed.endpoints : []);
      setEndpointsError("");
      return saved;
    } catch (failure) {
      // The dialog renders the hub's refusal inline around its form.
      throw failure;
    } finally {
      setAdminBusy(false);
    }
  };

  const updateEndpointRow = async (endpointId, draft) => {
    setAdminBusy(true);
    try {
      const saved = await actions.updateEndpoint(endpointId, draft);
      await reloadEndpoints();
      return saved;
    } catch (failure) {
      await reloadEndpoints();
      throw failure;
    } finally {
      setAdminBusy(false);
    }
  };

  const deleteEndpointRow = async (row) => {
    setAdminBusy(true);
    setDeleteEndpointError("");
    try {
      await actions.removeEndpoint(row._id);
      await reloadEndpoints();
      setDeleteEndpointError("");
      return true;
    } catch (failure) {
      setDeleteEndpointError(messageOf(failure));
      return false;
    } finally {
      setAdminBusy(false);
    }
  };

  // PORCH-169: guarded profile removal — a refused delete leaves the profile
  // untouched and renders the hub's plain-language refusal (every named
  // reference) in place; a clean delete reloads and disappears everywhere.
  const deleteProfileRow = async (profile) => {
    setAdminBusy(true);
    setDeleteProfileError("");
    try {
      await actions.deleteProfile(profile._id);
      await reloadAdmin();
      setDeleteProfileError("");
      return true;
    } catch (failure) {
      setDeleteProfileError(messageOf(failure));
      return false;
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

  // The assignment target picker's roster: the hub's member name-search
  // (the ONE shared picker roster) plus the acting member's own row. The
  // name-search of record excludes self by design (the mention-composer
  // law, PORCH-014: you never mention yourself), but a profile assignment
  // to the admin's own member is the admin's own assignment power — the
  // availability ruling explicitly keeps it ungated — so the picker must
  // offer it. The assignment payload resolves the did hub-side; nothing
  // here renders the DID.
  const myDid = data?.identity?.id ?? "";
  const selfRow = myDid
    ? { did: myDid, name: data?.identity?.name ?? null, role: viewerRole(data) }
    : null;
  const loadCandidates = (q) => {
    if (typeof actions?.loadMemberNames !== "function") return Promise.resolve({ candidates: [] });
    return Promise.resolve().then(() => actions.loadMemberNames(typeof q === "string" ? q : ""))
      .then((result) => ({ candidates: assignmentPickerCandidates(result?.members, selfRow) }));
  };
  const loadMemberNamesRows = async () => {
    try {
      const result = await actions?.loadMemberNames?.();
      setMemberNames(assignmentNameRows(result?.members, selfRow));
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
            memberLabel={data?.identity?.name ?? null}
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
        <>
          <EndpointsAdmin
            endpoints={adminEndpoints ?? []}
            error={endpointsError}
            busy={adminBusy}
            deleteError={deleteEndpointError}
            onRefresh={reloadEndpoints}
            onOpenAdd={() => { setDeleteEndpointError(""); setAddEndpointOpen(true); }}
            onEdit={(endpoint) => setEditEndpointTarget(endpoint)}
            onDelete={deleteEndpointRow}
          />
          <ProfilesAdmin
            profiles={adminProfiles ?? []}
            error={adminError}
            busy={adminBusy}
            deleteError={deleteProfileError}
            onAvailability={flipAvailability}
            onOpenCreate={() => { setCreateError(""); setDeleteProfileError(""); setCreateOpen(true); }}
            onDelete={deleteProfileRow}
          />
        </>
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
      <AddEndpointDialog
        open={addEndpointOpen}
        busy={adminBusy}
        error={null}
        onClose={() => setAddEndpointOpen(false)}
        onSave={saveEndpoint}
        loadDiscovery={actions?.loadDiscovery ?? (() => Promise.resolve({ candidates: [], unreachable: [], at: null }))}
      />
      <EditEndpointDialog
        open={editEndpointTarget !== null}
        endpoint={editEndpointTarget}
        busy={adminBusy}
        error={null}
        onClose={() => setEditEndpointTarget(null)}
        onSave={updateEndpointRow}
      />
    </Box>
  );
}

export default Agent;
