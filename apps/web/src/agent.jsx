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
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Box, Button, Collapse, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, FormControlLabel, IconButton, InputLabel, Menu, MenuItem, Paper,
  Radio, Select, Stack, Switch, Tab, Tabs, TextField, Typography,
} from "@mui/material";
import AddOutlined from "@mui/icons-material/AddOutlined";
import RefreshOutlined from "@mui/icons-material/RefreshOutlined";
// PORCH-281: the fallback-set control's explicit per-row order affordances.
import ArrowDownwardOutlined from "@mui/icons-material/ArrowDownwardOutlined";
import ArrowUpwardOutlined from "@mui/icons-material/ArrowUpwardOutlined";
// PORCH-332: the composed rows' action menus.
import MoreVertOutlined from "@mui/icons-material/MoreVertOutlined";
// PORCH-165: the conversation state machine (event application, idempotent
// settle) and the standing outage bound of record. The state machine is the
// pure module (live.js twin); the transport rides agent-chat.js at app scope.
// PORCH-172: the conversations list helpers and the page-bounded history
// reads ride the same pure module — no parallel state, no second store.
import {
  applyConversationEvent, conversationFallbackAfterDelete, conversationFromEntriesPage, conversationRowsAfterActivity,
  conversationRowsAfterDelete, conversationRowsAfterLabel, conversationsFromList, echoMessage, dropEcho, emptyConversationState, foldConversationPage, isProviderDegraded, prependConversationPage,
  upsertConversationRow,
} from "./agent-conversation.js";
// PORCH-190: the workspace's pure half — the mirror projection, the
// intake attachment of record, and the delivered-file rows' payload ride
// this module; the surfaces render its projections.
import { attachmentFromIntake, attachmentPayloadOf, envelopePulseOf, entriesAfterEnvelope, fileIconKindOf, fileNameOf, isHtmlFamilyOf, renderNameOf } from "./agent-workspace.js";
// PORCH-234: the left panel tab's own derivation — the deep-link echo and
// the member's own selection choreography (the first click navigates).
import { panelTabOfProps, propsKeyOf, propsKeyOfTab } from "./agent-panel-tabs.js";
// PORCH-194: the jobs tab's pure half — the panel's rows and the browser
// timezone of record (the scheduled-jobs family's creation seam: the
// client sends its own Intl zone with every message). PORCH-202: the pure
// live-envelope application joins it — the drawer applies jobs envelopes
// in place (the no-refresh law).
import { browserTimezone, jobsRowsFromRead, jobsRowsAfterEnvelope } from "./agent-jobs.js";
// PORCH-193: the share-card handoff of record — a social_draft_post tool
// entry renders as a handoff row, and the live arrival opens the member's
// compose surface pre-populated (the same pure derivation both ride).
import { SOCIAL_DRAFT_TOOL, draftHandoff } from "./agent-social.js";
// PORCH-182: the rebuilt member agent chat surface — the driftless parity
// surface and its sidebar/streams/composer/topics components. PORCH-212:
// the ruled panel tabs (the left panel's chrome) ride the surface's own
// module; the entry validates tab keys against their vocabulary.
import { AgentChatSurface, PANEL_TABS } from "./agent-chat-surface.jsx";
// PORCH-319: the conversation delete confirm dialog of record — the shared
// component every chat surface renders (the member pane's own composition
// rides it; Torch's standing interface renders the SAME dialog).
import { ConversationDeleteDialog } from "./agent-delete-dialog.jsx";
import { trackedAgentHref } from "./agent-deeplink.js";
// PORCH-333: the redesigned Agents owner surface — the household strip,
// the searchable member roster, the your-agent row, the change-model
// dialog, and the member side panel (composition over the standing
// verticals; OwnerAgentRoster's per-member inline forms superseded.
import { HouseholdStrip, MemberRoster, YourAgentRow, ChangeModelDialog, MemberSidePanel } from "./agent-roster.jsx";
// PORCH-258: the migration view — the roster row's clickable migration
// state opens the full status of record, the what-landed detail, the
// class-by-class failure handling with its resolution, the rejection
// checklist diagnostic, and the flagged-item ledger.
import MigrationViewDialog from "./agent-migration-view.jsx";
// PORCH-264: the migration wizard — the staged front door of the ONE
// existing import run (choose and name, upload and detect, map, analyze
// and land), with migration-time agent naming and live phase states.
import MigrationWizardDialog from "./agent-migration-wizard.jsx";
import {
  ENDPOINT_CLASSES, PROVIDER_CLASSES, advancedFormReady, agentTypeLabel,
  assignmentPayload, candidatePayload, discoveryShape,
  endpointFormReady, endpointSaveCopy, endpointStateCopy,
  fallbackEntriesPayload, fallbackEntryReady, learnedCapabilities,
  memberModelChoiceVisible, memberStateCopy, modelsFromText,
  moveFallbackRow, narrowingPayload, profileFormReady, providerClassLabel,
  connectionGroup, connectionSubLabel, providerDisplayName, profileMatches, providerDisplayLabel, runtimeLabel,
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

/**
 * PORCH-332's composed profile row of record (the design brief's row
 * anatomy, riding the standing profile/assignment/read projection): the
 * profile name opening its editor, the exact model id beneath it, the
 * provider connection's DISPLAY name (never a provider URL and never an
 * internal credential reference — the row-level privacy law), Members or
 * Owner only (the availability ceiling rendered), Text or Text + images
 * (the declared capability), and the backup count. The row's menu carries
 * edit, manage backups, and remove — each riding its existing write
 * (the update verb, the fallback-set write, the guarded delete).
 */
export function InferenceProfileRow({ profile, endpoints, busy, onEdit, onFallback, onDelete }) {
  const [menuAnchor, setMenuAnchor] = useState(null);
  const provider = providerDisplayName(profile.providerClass, profile.endpointRef, endpoints)
    ?? "The provider connection could not be resolved";
  const menus = [
    { label: "Edit", action: () => onEdit(profile) },
    { label: "Manage backups", action: () => onFallback(profile) },
  ];
  return (
    <Stack direction="row" spacing={1.5} alignItems="center" sx={{ py: 1, borderBottom: "1px solid", borderColor: "var(--porch-border)", minWidth: 0 }}
      data-profile-row={profile.name}>
      <Box sx={{ flex: 2, minWidth: 0 }}>
        <Button variant="text" sx={{ textTransform: "none", p: 0, minWidth: 0, typography: "body1", fontWeight: 600, color: "text.primary" }}
          data-testid="profile-name-button"
          onClick={() => onEdit(profile)}>
          {profile.name}
        </Button>
        <Typography variant="caption" sx={{ color: "text.secondary", display: "block" }} noWrap>{profile.modelId}</Typography>
      </Box>
      <Typography variant="body2" sx={{ flex: 1.2, minWidth: 0, color: "text.secondary" }} noWrap>{provider}</Typography>
      <Typography variant="body2" sx={{ flex: 0.7, minWidth: 0 }} data-test-profile-access={profile.memberSelectable ? "Members" : "Owner only"}>
        {profile.memberSelectable ? "Members" : "Owner only"}
      </Typography>
      <Typography variant="body2" sx={{ flex: 0.8, minWidth: 0 }} data-test-profile-input={profile.visionInput ? "Text + images" : "Text"}>
        {profile.visionInput ? "Text + images" : "Text"}
      </Typography>
      <Typography variant="body2" sx={{ width: 56, minWidth: 56 }} data-test-profile-backups={Array.isArray(profile.fallbackEntries) ? profile.fallbackEntries.length : 0}>
        {Array.isArray(profile.fallbackEntries) ? profile.fallbackEntries.length : 0}
      </Typography>
      <IconButton size="small" aria-label={`Actions for ${profile.name}`}
        onClick={(event) => setMenuAnchor(event.currentTarget)} data-testid="profile-row-menu">
        <MoreVertOutlined fontSize="small" />
      </IconButton>
      <Menu anchorEl={menuAnchor} open={menuAnchor !== null}
        onClose={() => setMenuAnchor(null)} data-testid="profile-row-menu-list">
        {menus.map((item) => (
          <MenuItem key={item.label} disabled={busy}
            onClick={() => { setMenuAnchor(null); item.action(); }}>
            <Typography variant="body2">{item.label}</Typography>
          </MenuItem>
        ))}
        <MenuItem disabled={busy}
          onClick={() => { setMenuAnchor(null); onDelete(profile); }}>
          <Typography variant="body2" sx={{ color: "error.main" }}>Remove</Typography>
        </MenuItem>
      </Menu>
    </Stack>
  );
}

/**
 * PORCH-332's composed Model profiles tab (the design of record): "New
 * profile" leading, a search field over the profile name, model id, and
 * provider connection display name (client-side over the already-read
 * projection — no new read seam), the profile-count line, and the row
 * anatomy above. The conversion-review banner and affordance carry while a
 * stored profile-reference backup set stands. Every refusal renders
 * verbatim in place (the guarded removal names every reference).
 */
export function ProfilesAdmin({ profiles, endpoints = [], error, busy, deleteError, onOpenCreate, onDelete, onEdit, onFallback, onAvailability = null, onVision = null, conversionsPending = false, onOpenConversions = null }) {
  // The tab's local search: plain text over the rendered list.
  const [search, setSearch] = useState("");
  const listed = (Array.isArray(profiles) ? profiles : []).filter((profile) => profileMatches(profile, endpoints, search));
  return (
    <Paper elevation={0} sx={surface}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <TextField size="small" placeholder="Search profiles" value={search}
          data-testid="profile-search"
          onChange={(event) => setSearch(event.target.value)}
          sx={{ flex: 1, maxWidth: 320 }} />
        <Typography variant="body2" sx={{ color: "text.secondary", ml: "auto" }} data-test-profile-count={listed.length}>
          {`${listed.length} profile${listed.length === 1 ? "" : "s"}`}
        </Typography>
        {conversionsPending && (
          <Button size="small" color="warning" onClick={onOpenConversions}>Fallback conversion review</Button>
        )}
        <Button variant="contained" startIcon={<AddOutlined />} onClick={onOpenCreate}
          sx={{ bgcolor: "var(--porch-amber)", color: "var(--porch-amber-ink)", "&:hover": { bgcolor: "var(--porch-amber-hover)" } }}
          data-testid="new-profile-button">
          New profile
        </Button>
      </Stack>
      {conversionsPending && (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          <Typography variant="body2">
            Some profiles still use the retired backup shape. Fallback conversion review converts each stored reference.
          </Typography>
        </Alert>
      )}
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {deleteError && <Alert severity="warning" sx={{ mb: 1.5 }}>{deleteError}</Alert>}
      {!error && listed.length === 0 && (
        <EmptyLine>No profiles yet.</EmptyLine>
      )}
      {listed.length > 0 && (
        <Stack direction="row" spacing={1.5} sx={{ py: 0.5, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}>
          <Typography variant="caption" sx={{ flex: 2, color: "text.secondary", fontWeight: 600 }}>Profile</Typography>
          <Typography variant="caption" sx={{ flex: 1.2, color: "text.secondary", fontWeight: 600 }}>Provider</Typography>
          <Typography variant="caption" sx={{ flex: 0.7, color: "text.secondary", fontWeight: 600 }}>Access</Typography>
          <Typography variant="caption" sx={{ flex: 0.8, color: "text.secondary", fontWeight: 600 }}>Input</Typography>
          <Typography variant="caption" sx={{ width: 56, color: "text.secondary", fontWeight: 600 }}>Backups</Typography>
          <Box sx={{ width: 36 }} />
        </Stack>
      )}
      {listed.map((profile) => (
        <InferenceProfileRow key={profile._id} profile={profile} endpoints={endpoints} busy={busy}
          onEdit={onEdit} onFallback={onFallback} onDelete={onDelete} />
      ))}
    </Paper>
  );
}
/**
 * The discovery scan's candidate presentation (extracted so screens can
 * render exactly what the dialog renders). PORCH-327: the two-step
 * presentation of record — the first list is providers only, and picking a
 * provider reveals ONLY that provider's available models as the second
 * step, with back preserving the pick. PORCH-332's design of record
 * composes the same two steps as the composed Inference surface: the
 * provider list groups Local and Cloud as compact pickable rows (connection
 * display name leading, its runtime as a badge, never a URL), and the
 * model step renders a search field over the selected provider's
 * discovered models, radio rows, and the labeled "Enter model ID manually"
 * hand-entry fallback. Unreachable rows speak their degraded state first
 * (never silent), and the plain nothing-found statement closes an empty
 * scan. Every picker family consumer (define, edit re-entry, backup add)
 * composes this one component — no per-surface fork.
 */
export function DiscoveryCandidateList({ discovery, pick, pickModel, onPick, endpoints = [], manualModel = "", onManualModel = null, search = "", onSearch = null, showBack = true, onBack = null }) {
  // The active step of record. A provider pick is the transition into the
  // model step; a cleared pick (re-scan, an endpoint save) returns to the
  // provider list. A mount that already carries a pick — through render
  // harnesses/tests or the edit re-entry — opens on the model step.
  const [modelStep, setModelStep] = useState(() => Boolean(pick));
  const [localSearch, setLocalSearch] = useState("");
  const [localManual, setLocalManual] = useState("");
  const modelText = search ?? localSearch;
  const manualText = manualModel ?? localManual;
  useEffect(() => {
    if (!pick) {
      setModelStep(false);
      setLocalSearch("");
      setLocalManual("");
    }
  }, [pick]);
  const pickProvider = (candidate) => {
    onPick(candidate);
    setModelStep(true);
  };
  const connectionName = (candidate) =>
    providerDisplayName(candidate.providerClass, candidate.endpointRef, endpoints)
    ?? candidate.serviceIdentity
    ?? providerClassLabel(candidate.providerClass);
  // Local/Cloud presentation grouping over the candidate rows: a candidate
  // whose endpoint record carries an API-key credential renders Cloud, as
  // does every connected account; the hub's own runtime and the
  // household-network servers render Local. Presentation only — the class
  // and endpoint of the WRITE still resolve from the picked row.
  const candidateGroup = (candidate) => connectionGroup({
    providerClass: candidate.providerClass,
    credentialRef: candidate.endpointRef
      ? ((endpoints ?? []).find((endpoint) => endpoint?._id === candidate.endpointRef)?.credentialRef ?? null)
      : null,
  });
  const unreachable = Array.isArray(discovery.unreachable) ? discovery.unreachable : [];
  const candidates = Array.isArray(discovery.candidates) ? discovery.candidates : [];
  const groups = [
    { key: "Local", rows: candidates.filter((candidate) => candidateGroup(candidate) === "Local") },
    { key: "Cloud", rows: candidates.filter((candidate) => candidateGroup(candidate) !== "Local") },
  ];
  return (
    <>
      {unreachable.length > 0 && (
        <Alert severity="warning">
          <Typography variant="body2" sx={{ fontWeight: 600 }}>Degraded — a known inference service is not answering</Typography>
          {unreachable.map((row) => (
            <Typography key={`${row.providerClass}-${row.serviceAddress}`} variant="body2">{row.reason ?? row.serviceAddress}</Typography>
          ))}
        </Alert>
      )}
      {modelStep ? (
        <Stack spacing={1} data-testid="picker-model-step">
          <Typography variant="h6" sx={{ fontWeight: 600 }}>Choose a model</Typography>
          <Typography variant="body2" sx={{ color: "text.secondary" }} data-testid="picker-model-context">
            {connectionName(pick)} · {runtimeLabel(pick.providerClass, pick.serviceIdentity ?? "")}
          </Typography>
          {showBack && (
            <Button size="small" variant="outlined" sx={{ alignSelf: "flex-start" }}
              data-testid="picker-back-to-providers"
              onClick={() => { if (onBack) onBack(); else setModelStep(false); }}>
              ← Back to the provider list
            </Button>
          )}
          <Box sx={{ maxHeight: 300, overflowY: "auto", border: "1px solid", borderColor: "var(--porch-border)", borderRadius: 2, p: 1 }}>
            <TextField size="small" fullWidth placeholder="Search models" value={modelText}
              data-testid="picker-model-search"
              onChange={(event) => { if (onSearch) onSearch(event.target.value); else setLocalSearch(event.target.value); }} />
            <Stack spacing={0.25} sx={{ mt: 1 }}>
              {(pick.models ?? []).filter((modelId) => !modelText || String(modelId).toLowerCase().includes(modelText.trim().toLowerCase()))
                .map((modelId) => (
                  <Stack key={modelId} direction="row" spacing={1} alignItems="center" sx={{ py: 0.5, px: 0.5, borderRadius: 1 }}
                    data-model-row={modelId}>
                    <Radio size="small" checked={pickModel === modelId} sx={{ color: "var(--porch-amber)", "&.Mui-checked": { color: "var(--porch-amber)" } }}
                      inputProps={{ "aria-label": modelId }}
                      onChange={() => onPick(pick, modelId)} />
                    <Typography variant="body2" sx={pickModel === modelId ? { fontWeight: 600, color: "var(--porch-amber)" } : null}>{modelId}</Typography>
                  </Stack>
                ))}
            </Stack>
          </Box>
          {(pick.models ?? []).length === 0 && (
            // The honest empty catalog: the service lists nothing discovered —
            // the named state renders with its next actions (its Edit dialog's
            // manual ids or the manual entry here), never a silent dead end.
            <Alert severity="info">
              <Typography variant="body2">No models listed yet — add them in the provider's Edit dialog, or type one below.</Typography>
            </Alert>
          )}
          <TextField size="small" label="Model ID (manual)" value={manualText}
             data-testid="picker-manual-model"
             onChange={(event) => {
              const value = event.target.value;
              if (onManualModel) onManualModel(value);
              else setLocalManual(value);
              const trimmed = value.trim();
              if (trimmed) onPick(pick, trimmed);
            }} />
          {pick.modelDiscovery?.state === "unreachable" && (
            // PORCH-326: the connected provider's listing never came back —
            // the named state renders on the model step itself (never
            // silent), and its stored model ids ride unchanged beside it.
            <Alert severity="warning">
              <Typography variant="body2">{pick.modelDiscovery.reason ?? "The provider's model listing didn't come back — run discovery from its connection row."}</Typography>
            </Alert>
          )}
        </Stack>
      ) : (
        <Stack spacing={1.5} data-testid="picker-provider-step">
          <Box>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>Choose a provider</Typography>
            <Typography variant="body2" sx={{ color: "text.secondary" }}>
              Where should Porchlight run this model?
            </Typography>
          </Box>
          {groups.filter((group) => group.rows.length > 0).map((group) => (
            <Box key={group.key} data-picker-group={group.key}>
              <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600 }}>{group.key}</Typography>
              <Stack spacing={0.5} sx={{ mt: 0.5 }}>
                {group.rows.map((candidate) => (
                  <Paper key={`${candidate.providerClass}-${candidate.serviceAddress ?? "native"}`} elevation={0}
                    variant="outlined" sx={{ borderRadius: 2 }}>
                    <Button size="small" fullWidth
                      sx={{ justifyContent: "space-between", textTransform: "none", px: 1.5, py: 1 }}
                      variant="text"
                      data-provider-row={`${candidate.providerClass}-${candidate.serviceAddress ?? "native"}`}
                      onClick={() => pickProvider(candidate)}>
                      <span>
                        <b>{connectionName(candidate)}</b>
                      </span>
                      <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}>
                        <Typography component="span" variant="caption" sx={{
                          border: "1px solid", borderColor: "var(--porch-border)", borderRadius: 4, px: 1, color: "text.secondary",
                        }}>{runtimeLabel(candidate.providerClass, candidate.serviceIdentity ?? "")}</Typography>
                        <span aria-hidden="true">›</span>
                      </Box>
                    </Button>
                  </Paper>
                ))}
              </Stack>
            </Box>
          ))}
        </Stack>
      )}
      {candidates.length === 0 && (
        <Alert severity="info">
          <Typography variant="body2" sx={{ fontWeight: 600 }}>Nothing was discovered on this deployment.</Typography>
          <Typography variant="body2">No reachable inference service answered the scan. Add one by hand from the Providers tab — its models follow here after the re-check.</Typography>
        </Alert>
      )}
    </>
  );
}
/**
 * PORCH-338: the four-step wizard of record — 1: Set Provider, 2: Select
 * Model, 3: Choose backups, 4: Name. Backup creation is a first-class step;
 * the name, member access, and image support controls ride the Name step's
 * stage. The render of record pins with the legible numbering: every step
 * renders colon-plus-spacing between the number and its label with "·"
 * between steps — the dense count-like read is the pinned regression and
 * must never render anywhere.
 */
export const PROFILE_WIZARD_STEPS = [
  { id: "provider", label: "Set Provider" },
  { id: "model", label: "Select Model" },
  { id: "backups", label: "Choose backups" },
  { id: "name", label: "Name" },
];

export function ProfileWizardSteps({ step }) {
  const raw = PROFILE_WIZARD_STEPS.findIndex((entry) => entry.id === step);
  const at = raw >= 0 ? raw : 0;
  return (
    <Stack direction="row" spacing={0.5} alignItems="center" data-testid="profile-wizard-steps">
      {PROFILE_WIZARD_STEPS.map((entry, index) => (
        <Typography key={entry.id} variant="body2" data-wizard-step={entry.id}
          sx={index === at ? { fontWeight: 600 } : { color: "text.secondary" }}>
          {`${index < at ? "✓ " : ""}${index + 1}: ${entry.label}${index < PROFILE_WIZARD_STEPS.length - 1 ? " ·" : ""}`}
        </Typography>
      ))}
    </Stack>
  );
}

export function CreateProfileDialog({ open, busy, error, onClose, onSubmit, onUpdate = null, editingProfile = null, loadDiscovery, confirmDiscoveryEndpoint, endpoints = [] }) {
  const [step, setStep] = useState("provider");
  const [pick, setPick] = useState(null);
  const [pickModel, setPickModel] = useState("");
  const [manualModel, setManualModel] = useState("");
  const [form, setForm] = useState({ name: "", memberSelectable: true, visionInput: false, capabilitySource: "hand" });
  const [modelSearch, setModelSearch] = useState("");
  const [fallbackRows, setFallbackRows] = useState([]);
  const [confirmError, setConfirmError] = useState("");
  const [scanError, setScanError] = useState("");
  const [discovery, setDiscovery] = useState(null);
  const [reopenNote, setReopenNote] = useState("");

  const runScan = async () => {
    setDiscovery(null);
    setScanError("");
    try {
      const shape = discoveryShape(await loadDiscovery());
      setDiscovery(shape);
      return shape;
    } catch (failure) {
      setScanError(messageOf(failure));
      const empty = { candidates: [], unreachable: [], at: null };
      setDiscovery(empty);
      return empty;
    }
  };

  useEffect(() => {
    if (!open) return;
    setStep("provider");
    setPick(null);
    setPickModel("");
    setManualModel("");
    setModelSearch("");
    setForm({ name: "", memberSelectable: true, visionInput: false, capabilitySource: "hand" });
    setFallbackRows([]);
    setConfirmError("");
    setReopenNote("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
    void (async () => {
      if (editingProfile) {
        // The edit law: the define flow re-entered. The stored settings
        // populate before any pick (never overwritten by learning), and the
        // flow re-enters on the model step when the stored endpoint resolves
        // among the discovered candidates; otherwise the provider step
        // re-picks with the honest note (never silent).
        setForm({
          name: editingProfile.name ?? "",
          memberSelectable: editingProfile.memberSelectable !== false,
          visionInput: Boolean(editingProfile.visionInput),
          capabilitySource: editingProfile.capabilitySource === "discovered" ? "discovered" : "hand",
        });
        setFallbackRows(Array.isArray(editingProfile.fallbackEntries) ? [...editingProfile.fallbackEntries] : []);
      }
      const shape = await runScan();
      if (!editingProfile) return;
      const stored = editingProfile.endpointRef
        ? shape.candidates.find((candidate) => candidate.endpointRef === editingProfile.endpointRef)
        : shape.candidates.find((candidate) => candidate.providerClass === "native-mlx");
      if (stored) {
        setPick(stored);
        setPickModel(editingProfile.modelId ?? "");
        setStep("model");
      } else {
        setReopenNote(`The provider for this profile isn't answering discovery — re-pick it below to save.`);
      }
    })();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // A provider pick advances to the model step and resets only the model
  // context (the model list belongs to the provider — the picked model,
  // its search, and the manual entry). The in-progress edits elsewhere in
  // the flow — name, availability, vision, backup entries — stay: the back
  // affordance's preservation law (PORCH-338) has returning to Set Provider
  // and re-picking a different provider never lose work.
  const chooseProvider = (candidate) => {
    setPick(candidate);
    setStep("model");
    setPickModel("");
    setModelSearch("");
    setManualModel("");
  };

  // PORCH-251: a model choice pre-fills the declarations from what the
  // probe learned over the provider's own protocol — the admin reviews and
  // keeps or flips down; a model whose protocol revealed nothing learns
  // nothing (the provenance falls to "hand", never guessed).
  const chooseModel = (candidate, modelId) => {
    setPickModel(modelId ?? "");
    if (!modelId) return;
    const learned = learnedCapabilities(candidate, modelId);
    setForm((value) => ({
      ...value,
      visionInput: learned.includes("vision"),
      capabilitySource: learned.length > 0 ? "discovered" : "hand",
    }));
    // PORCH-338 reopened round: the advance is automatic — a model pick
    // continues the wizard itself (Brian's live report: "let's make it so
    // continue is more automatic"). The learned-capability review rides
    // the Name step, where the controls already render.
    setStep("backups");
  };

  const addFallbackRow = (entry) => setFallbackRows((current) => [...current, entry]);
  const updateFallbackRow = (index, entry) =>
    setFallbackRows((current) => current.map((row, i) => (i === index ? entry : row)));
  const removeFallbackRow = (index) =>
    setFallbackRows((current) => current.filter((_, i) => (i !== index)));
  const moveFallbackRowAt = (index, delta) =>
    setFallbackRows((current) => moveFallbackRow(current, index, delta));

  // The name the create flow fills in from the picked model (the design
  // law: selecting a model fills in the profile name); a hand-set name
  // never overwrites.
  const nameValue = form.name || (pickModel ? pickModel.split("/").pop() : "");
  const ready = Boolean(pick) && Boolean(pickModel.trim()) && Boolean(nameValue.trim());
  const stepIndex = Math.max(0, PROFILE_WIZARD_STEPS.findIndex((entry) => entry.id === step));

  const submit = async (event) => {
    event.preventDefault();
    setConfirmError("");
    if (editingProfile) {
      if (typeof onUpdate !== "function" || !pick) {
        setConfirmError("The profile's provider no longer resolves in the flow — re-pick the provider before saving.");
        return;
      }
      const ok = await onUpdate({
        profileId: editingProfile._id,
        name: nameValue.trim(),
        providerClass: pick.providerClass,
        modelId: pickModel.trim(),
        endpointRef: pick.providerClass === "native-mlx" ? null : pick.endpointRef ?? null,
        memberSelectable: form.memberSelectable,
        visionInput: form.visionInput,
        capabilitySource: form.capabilitySource,
        fallbackEntries: fallbackRows,
      });
      if (ok) onClose();
      return;
    }
    try {
      let endpointRef = pick?.endpointRef ?? null;
      if (pick && pick.providerClass !== "native-mlx" && !endpointRef) {
        const endpoint = await confirmDiscoveryEndpoint({ ...pick, source: "discovery" });
        if (!endpoint?._id) {
          setConfirmError("The picked service could not be confirmed as the endpoint of record.");
          return;
        }
        endpointRef = endpoint._id;
      }
      const payload = candidatePayload({
        name: nameValue.trim(),
        candidate: pick ?? {},
        modelId: pickModel,
        endpointRef,
        memberSelectable: form.memberSelectable,
        visionInput: form.visionInput,
        capabilitySource: form.capabilitySource,
        fallbackEntries: fallbackRows,
      });
      const ok = await onSubmit(payload);
      if (ok) onClose();
    } catch (failure) {
      setConfirmError(messageOf(failure));
    }
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ display: "flex", alignItems: "center" }}>
        <Typography variant="h6" sx={{ flex: 1, fontWeight: 600 }}>
          {editingProfile ? "Edit model profile" : "New model profile"}
        </Typography>
        <IconButton size="small" aria-label="Close the profile flow" onClick={onClose}>✕</IconButton>
      </DialogTitle>
      <DialogContent>
        {/* PORCH-338: the legible render of record — colon-plus-spacing
            numbering with "·" between steps; never the dense read. */}
        <ProfileWizardSteps step={step} />
        {discovery === null && (
          <Typography variant="body2" sx={{ color: "text.secondary" }}>
            Scanning the deployment for inference services — local model servers, OpenAI-spec endpoints, and this hub's own runtime…
          </Typography>
        )}
        {discovery !== null && !scanError && (
          <>
            {reopenNote && <Alert severity="warning" sx={{ mb: 1.5 }}>{reopenNote}</Alert>}
            {/* PORCH-338: the wizard drives the stages — step 1 re-renders
                the provider list, step 2 the picked provider's model list
                with the wizard-owned back affordance (returning to Set
                Provider preserves every in-progress edit). The list is
                remounted per step so its internal step state always matches
                the wizard's step of record. */}
            {step === "provider" && (
              <DiscoveryCandidateList
                key="wizard-provider-step"
                discovery={discovery}
                pick={null}
                pickModel=""
                onPick={(candidate) => { chooseProvider(candidate); }}
                endpoints={endpoints}
                search={modelSearch}
                onSearch={setModelSearch}
              />
            )}
            {step === "model" && pick && (
              <>
                <DiscoveryCandidateList
                  key="wizard-model-step"
                  discovery={discovery}
                  pick={pick}
                  pickModel={pickModel}
                  onPick={(candidate, modelId) => { chooseModel(candidate, modelId); }}
                  endpoints={endpoints}
                  manualModel={manualModel}
                  onManualModel={setManualModel}
                  search={modelSearch}
                  onSearch={setModelSearch}
                  onBack={() => setStep("provider")}
                />
                {Boolean(pickModel) && typeof learnedCapabilities(pick, pickModel) !== "undefined" && (
                  (learnedCapabilities(pick, pickModel) ?? []).length > 0 ? (
                    <Alert severity="info" sx={{ mt: 1.5 }}>
                      <Typography variant="body2">
                        Discovery learned from {pickModel}'s protocol: {learnedCapabilities(pick, pickModel).join(", ")} —
                        review it on the Name step.
                      </Typography>
                    </Alert>
                  ) : (
                    <Alert severity="info" sx={{ mt: 1.5 }}>
                      <Typography variant="body2">
                        Discovery reports no known capabilities for {pickModel}.
                      </Typography>
                    </Alert>
                  )
                )}
              </>
            )}
            {/* Step 3: Choose backups — a first-class step of record, the
                affordance reading "Create a backup" with no dashed framing
                and no interface-narrating copy. */}
            {step === "backups" && (
              <FallbackSetControl
                endpoints={endpoints}
                rows={fallbackRows}
                busy={busy}
                loadDiscovery={loadDiscovery}
                confirmDiscoveryEndpoint={confirmDiscoveryEndpoint}
                addLabel="Create a backup"
                onAdd={addFallbackRow}
                onUpdate={updateFallbackRow}
                onRemove={removeFallbackRow}
                onMove={moveFallbackRowAt}
              />
            )}
            {/* Step 4: the Name step's stage — the profile name, member
                access, and image support render and edit here. */}
            {step === "name" && (
              <Stack spacing={1.5}>
                <TextField size="small" label="Profile name" value={nameValue}
                  onChange={(event) => setForm((value) => ({ ...value, name: event.target.value }))} />
                <FormControlLabel
                  control={<Switch checked={Boolean(form.visionInput)}
                    onChange={(event) => setForm((value) => ({ ...value, visionInput: event.target.checked }))} />}
                  label={<Typography variant="body2">Takes images (vision){form.capabilitySource === "discovered" ? " · discovered from the provider's own protocol" : ""}</Typography>}
                />
                <Select size="small" value={form.memberSelectable ? "members" : "owner"}
                  inputProps={{ "aria-label": "Member availability", "data-testid": "editor-availability" }}
                  sx={{ minWidth: 180 }}
                  onChange={(event) => setForm((value) => ({ ...value, memberSelectable: event.target.value === "members" }))}>
                  <MenuItem value="members">Available to members</MenuItem>
                  <MenuItem value="owner">Owner only</MenuItem>
                </Select>
              </Stack>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        {step === "provider" ? (
          <Button onClick={onClose}>Cancel</Button>
        ) : (
          <Button onClick={() => setStep(PROFILE_WIZARD_STEPS[Math.max(0, stepIndex - 1)].id)}>Back</Button>
        )}
        {step === "model" && (
          <Button disabled={busy || !pickModel.trim()} onClick={() => setStep("backups")}>Continue</Button>
        )}
        {step === "backups" && <Button onClick={() => setStep("name")}>Continue</Button>}
        {/* The submit renders once the name step opens (PORCH-338 reopened
            round) — the mis-click of record never renders again. */}
        {step === "name" && (
          <Button variant="contained" disabled={busy || !ready}
            sx={{ bgcolor: "var(--porch-amber)", color: "var(--porch-amber-ink)", "&:hover": { bgcolor: "var(--porch-amber-hover)" } }}
            onClick={submit}>
            {editingProfile ? "Save changes" : "Create profile"}
          </Button>
        )}
      </DialogActions>
      {error && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{error}</Alert>}
      {confirmError && !error && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{confirmError}</Alert>}
      {scanError && !error && !confirmError && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{scanError}</Alert>}
    </Dialog>
  );
}

/**
 * PORCH-313's backup entry chooser — the SAME selection interface the
 * profile's primary renders (the parity law, PORCH-332's design of record
 * composed): the grouped provider list (Local/Cloud, connection display
 * name + runtime badge, no class-first stepper, no endpoint picker) through
 * DiscoveryCandidateList, then the searched model list of the picked
 * provider with the labeled "Enter model ID manually" hand-entry fallback.
 * The class and the endpoint resolve from the selected provider row: a
 * saved row's pick carries its endpointRef, and a freshly discovered
 * service confirms as the endpoint of record through the SAME confirm
 * write the define flow uses (zero new write path). Every deeper law is
 * the hub's, and its refusal renders verbatim.
 */
export function FallbackEntryChooser({ endpoints = [], busy = false, loadDiscovery, confirmDiscoveryEndpoint, onComplete, onCancel }) {
  const [pick, setPick] = useState(null);
  const [pickModel, setPickModel] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [scanError, setScanError] = useState("");
  const [discovery, setDiscovery] = useState(null);

  // Opening the chooser runs the SAME scan the define flow runs on open.
  useEffect(() => {
    let stale = false;
    void (async () => {
      try {
        const shape = discoveryShape(await loadDiscovery());
        if (!stale) setDiscovery(shape);
      } catch (failure) {
        if (!stale) {
          setScanError(messageOf(failure));
          setDiscovery({ candidates: [], unreachable: [], at: null });
        }
      }
    })();
    return () => { stale = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The entry completes from the picked provider row: the class rides the
  // row, the model rides its enumerated list (or the labeled manual entry),
  // and the endpoint is the row's own record — confirmed through the define
  // flow's one confirm write when the pick is a freshly discovered service
  // (never a second path).
  const complete = async () => {
    setConfirmError("");
    try {
      let endpointRef = pick.endpointRef ?? null;
      if (pick.providerClass !== "native-mlx" && !endpointRef) {
        const endpoint = await confirmDiscoveryEndpoint({ ...pick, source: "discovery" });
        if (!endpoint?._id) {
          setConfirmError("The picked service could not be confirmed as the endpoint of record.");
          return;
        }
        endpointRef = endpoint._id;
      }
      onComplete({
        providerClass: pick.providerClass,
        modelId: pickModel,
        endpointRef: pick.providerClass === "native-mlx" ? null : endpointRef,
      });
    } catch (failure) {
      setConfirmError(messageOf(failure));
    }
  };

  return (
    // PORCH-338: the first-class framing of record — a solid box in the
    // same presentation family as the list it adds to, titled by the action
    // itself; the dashed-box framing and the interface-narrating copy class
    // retired verbatim.
    <Box sx={{ mt: 1, p: 1.5, border: "1px solid", borderColor: "var(--porch-border)", borderRadius: 2 }} data-fallback-chooser>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>Create a backup</Typography>
      {discovery === null && (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          Scanning the deployment for inference services — local model servers, OpenAI-spec endpoints, and this hub's own runtime…
        </Typography>
      )}
      {discovery !== null && !scanError && (
        <Stack spacing={1} sx={{ mt: 0.5 }}>
          <DiscoveryCandidateList discovery={discovery} pick={pick} pickModel={pickModel}
            endpoints={endpoints}
            onPick={(candidate, modelId) => {
              // The two-step chooser contract over DiscoveryCandidateList's
              // own call shape: a pick without a model id is the provider-row
              // pick and advances to that provider's models; a pick with one
              // completes the model selection. (PORCH-338: the live-hub
              // refusal of record — the retired undefined-helper reference
              // threw before any pick could advance.)
              if (!modelId) {
                setPick({ ...candidate });
                setPickModel("");
                return;
              }
              setPickModel(modelId);
            }} />
          <Stack direction="row" spacing={1} justifyContent="flex-end">
            <Button size="small" disabled={busy} onClick={onCancel}>Cancel</Button>
            <Button size="small" variant="contained" disabled={busy || !pick || !pickModel}
              onClick={() => void complete()}>
              Use this backup
            </Button>
          </Stack>
        </Stack>
      )}
      {scanError && <Alert severity="warning" sx={{ mt: 1 }}>{scanError}</Alert>}
      {confirmError && <Alert severity="warning" sx={{ mt: 1 }}>{confirmError}</Alert>}
    </Box>
  );
}

/** PORCH-281 → PORCH-305 → PORCH-313: the ordered "Backup models (fallback
 * set)" control of record — shared by the define flow and the per-profile
 * editor. Adding or editing an entry opens FallbackEntryChooser — the SAME
 * discovery-led selection interface the primary model's define flow renders
 * (the provider list, then that provider's models); the type-then-provider
 * presentation retired of record renders nowhere (no class-first select, no
 * endpoint picker, no typed model id in the selection flow). Each stored row
 * renders as its ordered summary — the model and the provider class the
 * entry rides — with remove plus explicit up/down reorder; the entry's shape
 * {providerClass, modelId, endpointRef} and the fallback-set write family
 * ride unchanged (PORCH-305). Every deeper law is the hub's, and its
 * refusal renders verbatim. */
export function FallbackSetControl({ endpoints = [], rows, busy, disabled = false, loadDiscovery, confirmDiscoveryEndpoint, onAdd, onUpdate, onRemove, onMove, addLabel = "Add a backup" }) {
  const ordered = Array.isArray(rows) ? rows : [];
  const endpointRows = Array.isArray(endpoints) ? endpoints : [];
  // The chooser of record: null keeps it closed; { index } opens it on a
  // stored row (change) or on a fresh add (index null).
  const [chooser, setChooser] = useState(null);
  const chooserBusy = Boolean(busy || disabled);
  return (
    <Box sx={{ mt: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>Backup models (fallback set)</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 0.5 }}>
        When the model can't answer, it falls back to these in order.
      </Typography>
      {ordered.length === 0 && (
        <EmptyLine>No backups — an outage shows the degraded state.</EmptyLine>
      )}
      {ordered.map((row, index) => {
        const entry = row ?? {};
        const upLabel = `Move backup ${index + 1} up`;
        const downLabel = `Move backup ${index + 1} down`;
        return (
          <Stack key={index} spacing={1} sx={{ py: 1, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} data-fallback-row={index}>
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography variant="body2" sx={{ fontWeight: 600, flex: 1 }} data-fallback-order={index}>
                {`${index + 1}. ${entry.modelId || "unspecified model"} · ${providerClassLabel(entry.providerClass)}`}
              </Typography>
              <IconButton size="small" aria-label={upLabel} disabled={chooserBusy || index === 0}
                onClick={() => onMove(index, -1)}>
                <ArrowUpwardOutlined fontSize="small" />
              </IconButton>
              <IconButton size="small" aria-label={downLabel} disabled={chooserBusy || index === ordered.length - 1}
                onClick={() => onMove(index, 1)}>
                <ArrowDownwardOutlined fontSize="small" />
              </IconButton>
              <Button size="small" disabled={chooserBusy}
                aria-label={`Change backup ${index + 1}`}
                onClick={() => setChooser({ index })}>
                Change
              </Button>
              <Button size="small" color="error" disabled={chooserBusy}
                aria-label={`Remove backup ${index + 1} from the fallback set`}
                onClick={() => onRemove(index)}>
                Remove
              </Button>
            </Stack>
          </Stack>
        );
      })}
      <Button size="small" variant="outlined" disabled={chooserBusy} sx={{ mt: 1 }}
        aria-label="Add a backup model entry to the fallback set"
        onClick={() => setChooser({ index: null })}>
        {addLabel}
      </Button>
      {chooser && (
        <FallbackEntryChooser
          endpoints={endpointRows}
          busy={chooserBusy}
          loadDiscovery={loadDiscovery}
          confirmDiscoveryEndpoint={confirmDiscoveryEndpoint}
          onCancel={() => setChooser(null)}
          onComplete={(entry) => {
            const at = chooser.index;
            setChooser(null);
            if (at == null) onAdd?.(entry);
            else onUpdate?.(at, entry);
          }}
        />
      )}
    </Box>
  );
}

/** PORCH-281 → PORCH-305: the per-profile fallback-set editor — opened from
 * the profile row's "Fallback set" affordance, pre-filled from the profile's
 * stored ordered ENTRIES, saving through the fallback-set write. The hub's
 * refusal renders verbatim in place (fail closed — nothing closes on a
 * refused save, and nothing is invented client-side). */
export function FallbackSetDialog({ open, profile, endpoints = [], busy, error, onClose, onSave, loadDiscovery, confirmDiscoveryEndpoint }) {
  // The pre-fill of record: the profile's stored ordered entries, reset
  // every open so a refused save's in-progress rows never leak into another
  // profile's edit.
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (open) setRows(Array.isArray(profile?.fallbackEntries) ? profile.fallbackEntries : []);
  }, [open, profile]); // eslint-disable-line react-hooks/exhaustive-deps
  // A refused save keeps the dialog open and the hub's refusal renders
  // verbatim below; a clean save closes through the parent.
  const save = async (event) => {
    event.preventDefault();
    const ok = await onSave(fallbackEntriesPayload(rows));
    if (ok) onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Backup models (fallback set){profile?.name ? ` — ${profile.name}` : ""}</DialogTitle>
      <DialogContent>
        <Box component="form" onSubmit={save}>
          <FallbackSetControl
            endpoints={endpoints}
            rows={rows}
            busy={busy}
            loadDiscovery={loadDiscovery}
            confirmDiscoveryEndpoint={confirmDiscoveryEndpoint}
            onAdd={(entry) => setRows((current) => [...current, entry])}
            onUpdate={(index, entry) => setRows((current) => current.map((row, i) => (i === index ? entry : row)))}
            onRemove={(index) => setRows((current) => current.filter((_, i) => i !== index))}
            onMove={(index, delta) => setRows((current) => moveFallbackRow(current, index, delta))}
          />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy} onClick={save}>Save fallback set</Button>
      </DialogActions>
      {error && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{error}</Alert>}
    </Dialog>
  );
}

/**
 * One providers-tab row of record: the connection display name (never a
 * URL, never a credential reference), its family sub-label (On this hub /
 * On your network / API key / Connected account), the runtime, the hub's
 * live status (named, never silent — an unreachable row carries the hub's
 * own reason), the discovered model count, and the row menu's details
 * affordances (edit endpoint, run discovery, connect, guarded remove —
 * every act riding its existing write family).
 */
function ProviderRow({ endpoint, connection, busy, onEdit, onDelete, onConnect, onRemoveConnected, onRediscoverConnected }) {
  const [menuAnchor, setMenuAnchor] = useState(null);
  const copy = endpointStateCopy(endpoint);
  const oauth = endpoint.providerClass === "connected-oauth";
  const native = endpoint.providerClass === "native-mlx";
  const connectedOk = Boolean(connection && connection.state === "connected");
  const detail = (endpoint.modelDiscovery && typeof endpoint.modelDiscovery === "object") ? endpoint.modelDiscovery : null;
  const modelCount = Array.isArray(endpoint.models) ? endpoint.models.length : 0;
  const statusLine = connection ? connectedStateLabel(connection.state) : copy.line;
  const clauses = Array.isArray(connection?.flagClauses) ? connection.flagClauses : [];
  const items = [];
  if (!native) {
    items.push({ label: "Edit endpoint", action: () => onEdit(endpoint) });
  }
  if (connectedOk && typeof onRediscoverConnected === "function") {
    items.push({ label: "Run discovery", action: () => onRediscoverConnected(connection) });
  }
  items.push({
    label: "Remove",
    color: "error.main",
    action: () => (connection && typeof onRemoveConnected === "function" ? onRemoveConnected(connection) : onDelete(endpoint)),
  });
  return (
    <Stack spacing={0.5} sx={{ py: 1, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}
      data-provider-row={providerDisplayLabel(connection?.provider) ?? endpoint.name}>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }} alignItems={{ sm: "center" }}>
        <Box sx={{ minWidth: { sm: 180 }, flex: 2 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{providerDisplayLabel(connection?.provider) ?? endpoint.name}</Typography>
          <Typography variant="caption" sx={{ color: "text.secondary" }}>{connectionSubLabel(endpoint)}</Typography>
        </Box>
        <Typography variant="body2" sx={{ flex: 1, color: "text.secondary" }}
          data-test-provider-runtime={runtimeLabel(endpoint.providerClass, providerDisplayLabel(connection?.provider) ?? endpoint.serviceIdentity ?? "")}>
          {runtimeLabel(endpoint.providerClass, providerDisplayLabel(connection?.provider) ?? endpoint.serviceIdentity ?? "")}
        </Typography>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ flex: 1 }}>
          <Alert severity={connectedOk ? "success" : copy.tone} icon={false}
            sx={{ py: 0, px: 1, minHeight: 24, "& .MuiAlert-message": { p: 0 } }}
            data-test-provider-status={statusLine}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{statusLine}</Typography>
          </Alert>
        </Stack>
        <Typography variant="body2" sx={{ width: 48, minWidth: 48 }} data-test-provider-models={modelCount}>
          {modelCount}
        </Typography>
        <IconButton size="small" aria-label={`Actions for ${providerDisplayLabel(connection?.provider) ?? endpoint.name}`}
          data-testid="provider-row-menu"
          disabled={busy}
          onClick={(event) => setMenuAnchor(event.currentTarget)}>
          <MoreVertOutlined fontSize="small" />
        </IconButton>
        <Menu anchorEl={menuAnchor} open={menuAnchor !== null} onClose={() => setMenuAnchor(null)}
          data-testid="provider-row-menu-list">
          {items.map((item) => (
            <MenuItem key={item.label} disabled={busy}
              onClick={() => { setMenuAnchor(null); item.action(); }}>
              <Typography variant="body2" sx={item.color ? { color: item.color } : null}>{item.label}</Typography>
            </MenuItem>
          ))}
        </Menu>
      </Stack>
      {copy.reason && !connectedOk && <Typography variant="body2" sx={{ color: "text.secondary" }}>{copy.reason}</Typography>}
      {oauth && !detail && (Boolean(!connection) || connectedOk) && (
        // The connected account whose model list was never pulled names the
        // run-discovery path (never silent) with the manual path beside it.
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          The model list was not pulled yet — Run discovery from this row's actions.
        </Typography>
      )}
      {detail?.state === "listed" && (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          {modelCount} model{modelCount === 1 ? "" : "s"} discovered{detail.at ? ` · ${detail.at}` : ""}
        </Typography>
      )}
      {detail?.state === "unreachable" && (
        <Alert severity="warning">
          <Typography variant="body2">
            The connection's model listing didn't come back: {detail.reason ?? "the listing was refused"}. The stored model ids are untouched.
          </Typography>
        </Alert>
      )}
      {/* PORCH-328: the row speaks one plain-language clause per flag; the
          raw evidence fields render only behind this details affordance. */}
      {clauses.map((clause, index) => (
        <Typography key={index} variant="body2" sx={{ color: "text.secondary", pl: 1 }}>
          {clause?.plain}
        </Typography>
      ))}
      {Boolean(connection) && Array.isArray(connection?.flags) && connection.flags.length > 0 && (
        <ProviderFlagsDetails connection={connection} />
      )}
    </Stack>
  );
}

/** The connected account's raw-evidence details affordance (collapsed by
 * default; unmountOnExit keeps the engineering prose out of the DOM until
 * the owner opens it — the sweep law's mechanism). */
function ProviderFlagsDetails({ connection }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  return (
    <Box sx={{ pl: 1 }}>
      <Button size="small" data-testid="provider-review-details" aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen((current) => !current)}>
        {detailsOpen ? "Hide details" : "Details"}
      </Button>
      <Collapse in={detailsOpen} unmountOnExit>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          What the hub checked, exactly as recorded:
        </Typography>
        {(connection.flags ?? []).map((flag, index) => (
          <Typography key={index} variant="body2" sx={{ color: "text.secondary" }}>
            {`${flag?.term}: ${flag?.detail}`}
          </Typography>
        ))}
      </Collapse>
    </Box>
  );
}

/**
 * PORCH-332's composed Providers tab (the design of record): one tab
 * grouping the discovered runtimes, manually added endpoints, and connected
 * accounts as Local and Cloud. "Add provider" opens the standing
 * discovery-first/manual add flow; "Re-check connections" re-runs the
 * standing discovery pass and the connected read. The connect options
 * carry their Connect affordance and plain-language constraint beside one
 * family sentence per idea (the hidden providers render nowhere). Removal
 * is guarded and audited; every refusal renders verbatim in place.
 */
export function EndpointsAdmin({
  endpoints, error, busy, deleteError, onRefresh, onOpenAdd, onEdit, onDelete,
  connected = null, connectedError = "", connectError = "", removeError = "",
  connectOptions = null, connectConstraints = null,
  onConnect = null, onRemoveConnected = null, onRecheckConnected = null,
  onRediscoverConnected = null,
}) {
  const rows = Array.isArray(connected) ? connected : [];
  const options = Array.isArray(connectOptions) ? connectOptions : [];
  const constraints = connectConstraints && typeof connectConstraints === "object" ? connectConstraints : {};
  const endpointRows = Array.isArray(endpoints) ? endpoints : [];
  // One row per endpoint record, merged with its connection row of record
  // (matched by the connection's endpointRef) so the connection's state and
  // review notes render on the same row. A connected account whose endpoint
  // row is not on the read renders its honest row alone rather than
  // silently dropping.
  const merged = endpointRows.map((endpoint) => ({
    endpoint,
    connection: rows.find((row) => row?.endpointRef === endpoint._id) ?? null,
  }));
  const orphanRows = rows.filter((row) => !endpointRows.some((endpoint) => endpoint?._id === row?.endpointRef));
  // The connect options without a row — the only place the Connect
  // affordance renders (the hidden providers render nowhere; the hub's own
  // options of record list them).
  const connecting = options.filter((provider) => !rows.some((row) => row?.provider === provider));
  const groups = [
    { key: "Local", rows: merged.filter(({ endpoint }) => connectionGroup(endpoint) === "Local") },
    { key: "Cloud", rows: merged.filter(({ endpoint }) => connectionGroup(endpoint) !== "Local") },
  ];
  // Connect of record: the hub opens the flow and returns its authorize URL;
  // the surface opens it in a new tab and names the family-language
  // "finish the sign-in in your browser" state — completion re-reads through
  // the re-check, so the list speaks the state the hub resolved, never a
  // guessed "connected".
  const [pendingSignIn, setPendingSignIn] = useState(null);
  const connect = async (params) => {
    if (typeof onConnect !== "function") return null;
    const result = await onConnect(params);
    if (result?.authorizeUrl) {
      window.open(result.authorizeUrl, "_blank", "noopener,noreferrer");
      setPendingSignIn(result.provider ?? params?.provider ?? "the provider");
    }
    void (typeof onRecheckConnected === "function" && onRecheckConnected());
    return result;
  };
  return (
    <Paper elevation={0} sx={surface}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Button variant="contained" startIcon={<AddOutlined />} onClick={onOpenAdd}
          sx={{ bgcolor: "var(--porch-amber)", color: "var(--porch-amber-ink)", "&:hover": { bgcolor: "var(--porch-amber-hover)" } }}
          data-testid="add-provider-button">
          Add provider
        </Button>
        <Button size="small" startIcon={<RefreshOutlined />} disabled={busy}
          data-testid="recheck-connections-button"
          onClick={() => { void onRefresh(); void (typeof onRecheckConnected === "function" && onRecheckConnected()); }}>
          Re-check connections
        </Button>
      </Stack>
      {/* PORCH-328: the intro copy of record — one plain sentence per idea,
          and the hidden-provider notice as its own family-language line. */}
      <Stack spacing={0.25} sx={{ mb: 1 }}>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          Your tokens stay hidden inside the hub — they never render here.
        </Typography>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          Anthropic and xAI connect options aren't offered on this hub right now.
        </Typography>
      </Stack>
      {error && <Alert severity="warning" sx={{ mb: 1.5 }}>{error}</Alert>}
      {deleteError && <Alert severity="warning" sx={{ mb: 1.5 }}>{deleteError}</Alert>}
      {connectedError && <Alert severity="warning" sx={{ mb: 1.5 }}>{connectedError}</Alert>}
      {connectError && <Alert severity="warning" sx={{ mb: 1.5 }}>{connectError}</Alert>}
      {removeError && <Alert severity="warning" sx={{ mb: 1.5 }}>{removeError}</Alert>}
      {pendingSignIn && (
        <Alert severity="info" sx={{ mb: 1.5 }}>
          <Typography variant="body2">
            Sign-in started — finish it in the browser tab that just opened, then come back.
          </Typography>
        </Alert>
      )}
      {!error && endpointRows.length === 0 && orphanRows.length === 0 && connecting.length === 0 && (
        <EmptyLine>No providers yet.</EmptyLine>
      )}
      {groups.filter((group) => group.rows.length > 0).map((group) => (
        <Box key={group.key} sx={{ mt: 1.5 }} data-providers-group={group.key}>
          <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600 }}>{group.key}</Typography>
          {group.rows.map(({ endpoint, connection }) => (
            <ProviderRow
              key={endpoint._id}
              endpoint={endpoint}
              connection={connection}
              busy={busy}
              onEdit={onEdit}
              onDelete={onDelete}
              onConnect={typeof onConnect === "function" ? onConnect : null}
              onRemoveConnected={typeof onRemoveConnected === "function" ? onRemoveConnected : null}
              onRediscoverConnected={typeof onRediscoverConnected === "function" ? onRediscoverConnected : null}
            />
          ))}
        </Box>
      ))}
      {orphanRows.map((row) => (
        <Stack key={`orphan-${row?._id ?? row?.provider}`} spacing={0.5} sx={{ py: 1, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}
          data-provider-row={providerDisplayLabel(row?.provider)}>
          <Stack direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }} alignItems={{ sm: "center" }}>
            <Typography variant="body2" sx={{ fontWeight: 600, flex: 2 }}>{providerDisplayLabel(row?.provider)}</Typography>
            <Typography variant="body2" sx={{ flex: 1 }}
              data-test-provider-runtime={runtimeLabel("connected-oauth", row?.provider ?? "")}>
              {runtimeLabel("connected-oauth", row?.provider ?? "")}
            </Typography>
            <Typography variant="body2" sx={{ flex: 1 }}
              data-test-provider-status={connectedStateLabel(row?.state)}>
              {connectedStateLabel(row?.state)}
            </Typography>
            <Typography variant="body2" sx={{ width: 48 }} data-test-provider-models={Array.isArray(row?.models) ? row.models.length : 0}>
              {Array.isArray(row?.models) ? row.models.length : 0}
            </Typography>
          </Stack>
          {row?.reason && <Typography variant="body2" sx={{ color: "text.secondary" }}>{row.reason}</Typography>}
          {Array.isArray(row?.flagClauses) && row.flagClauses.map((clause, index) => (
            <Typography key={index} variant="body2" sx={{ color: "text.secondary", pl: 1 }}>{clause?.plain}</Typography>
          ))}
          {Array.isArray(row?.flags) && row.flags.length > 0 && (
            <Box sx={{ pl: 1 }}>
              <Button size="small" data-testid="provider-review-details" aria-label={`Flag details for ${providerDisplayLabel(row?.provider)}`}>
                Details
              </Button>
            </Box>
          )}
          {typeof onRemoveConnected === "function" && (
            <Box sx={{ pl: 1 }}>
              <Button size="small" color="error" disabled={busy}
                aria-label={`Remove ${providerDisplayLabel(row?.provider)}`}
                onClick={() => onRemoveConnected(row)}>
                Remove
              </Button>
            </Box>
          )}
        </Stack>
      ))}
      {connecting.length > 0 && (
        <Box sx={{ mt: 1.5 }} data-providers-group="connect">
          <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600 }}>Available to connect</Typography>
          <Stack spacing={0.5}>
            {connecting.map((provider) => (
              <Stack key={provider} direction="row" spacing={1.5} alignItems="center" sx={{ py: 1 }}>
                <Typography variant="body2" sx={{ fontWeight: 600, flex: 2 }}>{provider}</Typography>
                <Typography variant="body2" sx={{ flex: 1, color: "text.secondary" }}
                  data-test-provider-runtime={runtimeLabel("connected-oauth", provider)}>
                  {runtimeLabel("connected-oauth", provider)}
                </Typography>
                <Button size="small" variant="outlined" disabled={busy} aria-label={`Connect ${providerDisplayLabel(provider)}`}
                  data-test-connect-option={provider}
                  onClick={() => void connect({ provider })}>
                  Connect {providerDisplayLabel(provider)}
                </Button>
              </Stack>
            ))}
            {connecting.map((provider) => (
              constraints[provider] ? (
                <Typography key={`constraint-${provider}`} variant="body2" sx={{ color: "text.secondary", pl: 1 }}>
                  {constraints[provider]}
                </Typography>
              ) : null
            ))}
          </Stack>
        </Box>
      )}
    </Paper>
  );
}


function connectedStateLabel(state) {
  return state === "connected" ? "Connected" : state === "revoked" ? "Revoked" : state === "flagged" ? "Flagged" : "Unknown state";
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
              Shown here until this endpoint answers again.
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
                For services discovery cannot see — the address is typed here by the hub admin, and nowhere else.
              </Typography>
            )}
            {mode === "manual" && (
              <Box component="form" onSubmit={submitManual}>
                <Stack spacing={2}>
                  <TextField size="small" label="Name (defaults to the address)" value={draft.name}
                    onChange={(event) => setDraft((value) => ({ ...value, name: event.target.value }))} />
                  <FormControl size="small" fullWidth disabled={mode !== "manual"} error={mode === "manual" && draft.providerClass === ""}
                    helperText="Ollama-class covers a local Ollama and Ollama Cloud; OpenAI-spec covers /v1/chat/completions services."
                  >
                    <InputLabel id="agent-endpoint-class-label">Provider class</InputLabel>
                    <Select labelId="agent-endpoint-class-label" label="Provider class" value={draft.providerClass}
                      onChange={(event) => setDraft((value) => ({ ...value, providerClass: event.target.value }))}>
                      {ENDPOINT_CLASSES.map((cls) => (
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
                      helperText="Stored as a secrets reference — the text itself is never kept."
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
                  helperText="Leave empty to keep the stored reference."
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

/** PORCH-305: the fallback-conversion review dialog — the read proposes one
 * concrete provider/model/endpoint entry per stored backup reference; rows
 * with a flag (a referenced profile that no longer exists, a self-reference)
 * render the flag and are never appliable; the admin reviews, drops any row
 * (flagged rows cannot carry their ref), and applies ONLY the reviewed rows.
 * The write is audited hub-side and every named profile's backup set is
 * replaced by its reviewed entries — nothing converts silently. */
export function FallbackConversionDialog({ open, rows = [], busy, error, onClose, onApply }) {
  // The reviewed table of record: a local working copy of the hub's proposal,
  // reset every open so a refused apply's edits never leak into another
  // review. Flagged proposals ride along unappliable (they render their
  // flag; they never enter the apply).
  const [table, setTable] = useState([]);
  const [reviewError, setReviewError] = useState("");
  useEffect(() => {
    if (open) {
      setTable((Array.isArray(rows) ? rows : []).map((row) => ({
        profileId: row?.profileId,
        profileName: row?.profileName,
        storedRefs: Array.isArray(row?.storedRefs) ? row.storedRefs : [],
        items: (Array.isArray(row?.converted) ? row.converted : []).map((item) => ({
          flag: item?.flag ?? null,
          targetName: item?.targetName ?? null,
          entry: item?.flag ? null : (item?.convertedEntry ?? null),
        })),
      })));
      setReviewError("");
    }
  }, [open, rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const drop = (profileIndex, itemIndex) =>
    setTable((current) => current.map((row, i) => (i === profileIndex
      ? { ...row, items: row.items.filter((_, j) => j !== itemIndex) }
      : row)));
  // ONLY the reviewed rows ride the apply: each named profile's kept entries
  // (unflagged proposals the admin did not drop). Every profile in the table
  // converts — its set is replaced by its reviewed entries, empty when the
  // admin dropped all of them; the write is audited per profile hub-side.
  const apply = async (event) => {
    event.preventDefault();
    setReviewError("");
    const ok = await onApply(table);
    if (ok) onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle>Fallback conversion review</DialogTitle>
      <DialogContent>
        <Box component="form" onSubmit={apply}>
          <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
            Each stored backup reference is proposed below as its concrete provider, model, and endpoint. Drop rows before applying.
          </Typography>
          {table.length === 0 && (
            <EmptyLine>Nothing pending — every profile's backup set already carries concrete entries.</EmptyLine>
          )}
          {table.map((row, profileIndex) => (
            <Box key={row.profileId} sx={{ py: 1, borderBottom: "1px solid", borderColor: "var(--porch-border)" }} data-conversion-row={row.profileId}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {row.profileName} — stored backup references: {row.storedRefs.length}
              </Typography>
              {row.items.length === 0 && (
                <EmptyLine>No appliable proposals.</EmptyLine>
              )}
              {row.items.map((item, itemIndex) => (
                <Stack key={itemIndex} direction="row" spacing={1} alignItems="center" sx={{ py: 0.5 }} data-conversion-entry={itemIndex}>
                  <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
                    {`${itemIndex + 1}. ${item.flag
                      ? `${item.flag}`
                      : `${item.targetName ?? "Unknown target"} → ${item.entry?.providerClass ?? "?"} · ${item.entry?.modelId ?? "?"} · ${item.entry?.endpointRef ?? "rides this hub's own runtime"}`}`}
                  </Typography>
                  <Button size="small" color={item.flag ? "warning" : "error"} disabled={busy}
                    aria-label={`Drop ${row.profileName} backup ${itemIndex + 1} from the conversion`}
                    onClick={() => drop(profileIndex, itemIndex)}>
                    Drop
                  </Button>
                </Stack>
              ))}
            </Box>
          ))}
          <Alert severity="warning" sx={{ mt: 1.5 }}>
            <Typography variant="body2">
              Flagged rows never convert.
            </Typography>
          </Alert>
          {reviewError && <Alert severity="warning" sx={{ mt: 1 }}>{reviewError}</Alert>}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy} onClick={apply}>Apply reviewed conversions</Button>
      </DialogActions>
      {error && <Alert severity="warning" sx={{ m: 2, mt: 0 }}>{error}</Alert>}
    </Dialog>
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

/** PORCH-318: the Torch profile-assignment row of record — the assign
 * affordance on the profile-assignment admin row, rendered at BOTH ruling
 * placements (the standing interface's admin row and Setup & Diagnostics's
 * model-assignment row — two renderings of ONE control). ZERO new
 * machinery: an existing-profiles client presentation over the ONE
 * profile-assignments vertical (actions.assignProfile → POST
 * /agent/assignments, the write family every member agent's assignment
 * rides). The options ARE the profile store's rows of record
 * (actions.loadAdminProfiles — the same read family the connect step and
 * the other assignment controls use; one profile store): no provider-class
 * select, no endpoint picker, no credential entry — picking a profile
 * assigns it, and reassignment replaces hub-side (live apply from the next
 * turn, no restart). The explicit unassigned copy renders verbatim from the
 * hub's own assignment read (TypeAssignmentState); a degraded model view
 * renders the hub's named state (never-silent). Every refusal renders
 * verbatim — the client never re-enforces. */
export function HubAdminAssignRow({ actions, seeds = null, model = null, testId = "torch-assignment-row", presentation = "rows", pickerSeed = false }) {
  const picker = presentation === "picker";
  // PORCH-342 (picker presentation): the profile-store option list mounts
  // ONLY with the picker open — the always-visible option dump is the
  // pinned regression. The compact row renders the current assignment (or
  // the hub's explicit unassigned copy verbatim); the toggle is the one
  // open/close affordance. PORCH-343 (TS 5 amendment of record): BOTH
  // placements — the standing interface and Setup & Diagnostics — ride
  // this compact form; the earlier "rows form stays" clause is superseded.
  const [pickerOpen, setPickerOpen] = useState(Boolean(pickerSeed));
  const [profiles, setProfiles] = useState(seeds?.profiles ?? null);
  const [typeState, setTypeState] = useState(seeds?.typeState ?? undefined); // undefined = still reading
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const reading = profiles === null || typeState === undefined;

  useEffect(() => {
    if (!reading) return undefined;
    void (async () => {
      try {
        const next = await actions?.loadAdminProfiles?.();
        setProfiles(next?.profiles ?? []);
      } catch (cause) {
        setError(cause?.message || "The hub refused the profile store read.");
        setProfiles([]);
      }
      try {
        const next = await actions?.loadAssignments?.({ agentType: "hub-admin" });
        setTypeState(next ?? null);
      } catch (cause) {
        setError(cause?.message || "The hub refused the assignment read.");
        setTypeState(null);
      }
    })();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading]);

  async function assign(selectedProfileId) {
    if (!selectedProfileId) return;
    setBusy(true);
    setError("");
    try {
      // The ONE profile-assignments write path (replace semantics hub-side:
      // the swap is the write; history rides the audit trail).
      await actions.assignProfile({ agentType: "hub-admin" }, selectedProfileId);
      const next = await actions.loadAssignments?.({ agentType: "hub-admin" });
      setTypeState(next ?? null);
      setNotice("Profile assigned.");
      // PORCH-342: the picker's selection closes it — the option list
      // mounts only with the picker open, and the write settled.
      if (picker) setPickerOpen(false);
    } catch (cause) {
      setError(cause?.message || "The hub refused the assignment.");
    } finally {
      setBusy(false);
    }
  }

  // The never-silent state line: the hub's named model state (degraded and
  // running compose; the unassigned state keeps its single explicit copy in
  // TypeAssignmentState — never a duplicated or invented line).
  const stateCopy = model && model.state !== "unassigned" ? memberStateCopy(model) : null;
  // The control's options ARE the profile store's rows (measured in the DOM,
  // "the options are profile rows"): picking one assigns it. The member
  // card's own selection pattern (SelectableProfileRow) is the presentation
  // of record — no provider-class select, no endpoint picker, no credential
  // entry anywhere in the flow.
  const assignedLabel = typeState?.state === "assigned" ? "Reassign" : "Assign";

  // PORCH-342: the compact picker presentation — the standing interface's
  // settings view renders THIS form (compact row, option list only with
  // the picker open); Setup & Diagnostics carries the same compact law
  // per PORCH-343's TS 5 amendment.
  if (picker) {
    return (
      <Stack spacing={1} data-testid={testId}>
        {stateCopy && (
          <Alert severity={stateCopy.tone} data-testid={`${testId}-state`}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{stateCopy.line}</Typography>
            {stateCopy.reason && <Typography variant="body2">{stateCopy.reason}</Typography>}
          </Alert>
        )}
        {error && <Alert severity="error">{error}</Alert>}
        <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: "wrap" }} data-testid={`${testId}-compact`}>
          <Typography variant="subtitle2">Model profile assignment</Typography>
          {typeState?.state === "assigned" && (
            <Typography variant="body2" color="text.secondary" data-testid={`${testId}-current`}>
              {typeState.profile ? `${typeState.profile.name} · ${typeState.profile.modelId}` : "The assigned profile no longer exists"}
            </Typography>
          )}
          {typeState?.state === "unassigned" && (
            <Box sx={{ flexBasis: "100%" }} data-testid={`${testId}-unassigned`}>
              {/* The explicit unassigned copy, verbatim (TypeAssignmentState's
                  own lines — never a silent default, never invented copy). */}
              <Typography variant="body2" sx={{ fontWeight: 600 }}>Unassigned</Typography>
              <Typography variant="body2" color="text.secondary">{typeState.detail}</Typography>
            </Box>
          )}
          {typeState == null && <Typography variant="body2" color="text.secondary">Reading the agent type's assignment…</Typography>}
          {!reading && (profiles ?? []).length > 0 && (
            <Button size="small" variant="outlined"
              data-testid={`${testId}-picker-toggle`}
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((open) => !open)}>
              {typeState?.state === "assigned" ? "Change profile" : "Assign profile"}
            </Button>
          )}
        </Stack>
        {!reading && (profiles ?? []).length === 0 && (
          <Typography variant="body2" color="text.secondary">No model profiles yet — create one in Settings → AI → LLM Settings.</Typography>
        )}
        {/* The profile-store option list mounts ONLY with the picker open. */}
        {pickerOpen && !reading && (
          <Box data-testid={`${testId}-picker`}>
            {(profiles ?? []).map((profile) => (
              <Stack
                key={profile._id}
                direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }}
                sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}
                alignItems={{ sm: "center" }}
                data-testid={`${testId}-option-${profile._id}`}
              >
                <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 160 } }}>{profile.name}</Typography>
                <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
                  {profile.modelId} · {providerClassLabel(profile.providerClass)}
                  {!profile.memberSelectable ? " (withheld from members)" : ""}
                </Typography>
                <Button size="small" variant="outlined" disabled={busy} data-testid={`${testId}-select-${profile._id}`} onClick={() => void assign(profile._id)}>
                  {assignedLabel}
                </Button>
              </Stack>
            ))}
          </Box>
        )}
        {notice && <Alert severity="success" onClose={() => setNotice("")}>{notice}</Alert>}
      </Stack>
    );
  }

  return (
    <Stack spacing={1} data-testid={testId}>
      {stateCopy && (
        <Alert severity={stateCopy.tone} data-testid={`${testId}-state`}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{stateCopy.line}</Typography>
          {stateCopy.reason && <Typography variant="body2">{stateCopy.reason}</Typography>}
        </Alert>
      )}
      <TypeAssignmentState typeState={typeState ?? null} error={error} />
      {!reading && (
        <Box data-testid={`${testId}-control`}>
          {(profiles ?? []).length === 0 && (
            <EmptyLine>No model profiles yet — create one in Settings → AI → LLM Settings.</EmptyLine>
          )}
          {(profiles ?? []).map((profile) => (
            <Stack
              key={profile._id}
              direction={{ xs: "column", sm: "row" }} spacing={{ xs: 0.5, sm: 1.5 }}
              sx={{ py: 0.75, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}
              alignItems={{ sm: "center" }}
              data-testid={`${testId}-option-${profile._id}`}
            >
              <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 160 } }}>{profile.name}</Typography>
              <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }}>
                {profile.modelId} · {providerClassLabel(profile.providerClass)}
                {!profile.memberSelectable ? " (withheld from members)" : ""}
              </Typography>
              <Button size="small" variant="outlined" disabled={busy} data-testid={`${testId}-select-${profile._id}`} onClick={() => void assign(profile._id)}>
                {assignedLabel}
              </Button>
            </Stack>
          ))}
        </Box>
      )}
      {notice && <Alert severity="success" onClose={() => setNotice("")}>{notice}</Alert>}
    </Stack>
  );
}

/** The whole Agent tab: the member card first (every signed-in member),
 * then the admin surfaces — whose reads refuse non-admins hub-side, with the
 * plain-language refusal rendered inline. PORCH-159: the settings shell
 * mounts `scope` parts — "agents" (member card + assignments) and "llm"
 * (the model profiles). The top-level nav item does NOT render this tab — it
 * renders MemberAgentEntry, the member's own named agent surface. */
/** The top-level member-agent surface (PORCH-182, the driftless parity
 * rebuild): the member's agent is the chat. With an agent, the surface IS
 * the member agent chat (AgentChatSurface — the two-pane driftless anatomy,
 * family-worded); without one, the real creation path renders — naming the
 * agent here, the POST's returned entity deciding the branch in the SAME
 * interaction so the conversation is the next surface (the ruled landing).
 * No dashboard detour, no settings tour; the conversation surface carries
 * conversation controls only (name, personality, and model settings home
 * in user settings per the settings ruling). Running-model and provenance
 * copy never render for an agent that does not exist. `initial` seeds the
 * entity/model the surface renders at first paint (the mount read then
 * refreshes both). */
export function MemberAgentEntry({ actions, navigate, initial = null, workspaceActive = false, jobsActive = false, projectsActive = false, onSurfaceMode = null, onDraftHandoff = null, openSession = null, onOpenSessionConsumed = null, openTopic = null, onTopicConsumed = null, scopeKey = "" }) {
  const [agent, setAgent] = useState(initial ? initial.agent : undefined); // undefined = still reading; null = none exists yet
  // PORCH-239: the persisted folder-expansion scope — the open identity's
  // own scope seam (one member's expanded folders never leak into
  // another's). No identity data rides the entry itself: only the scope
  // string.
  const persistScope = typeof scopeKey === "string" ? scopeKey : "";
  const [model, setModel] = useState(initial ? initial.model : null);
  // ac-7's gate source: the member's selectable profiles (the availability
  // projection — withheld profiles never leak). Exactly one option renders
  // nothing; multiple render the running-model line.
  const [profilesCount, setProfilesCount] = useState(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  // The conversation state machine (PORCH-165/172/181 — unchanged): the
  // one runtime memory stream's rows, the stream fact, the typed
  // degradation, the page-bounded history, and the echo of record.
  const [conversation, setConversation] = useState(() => emptyConversationState());
  const [conversations, setConversations] = useState(null); // null = still reading; [] = none yet
  const [selectedId, setSelectedId] = useState(null);
  const selectedIdRef = useRef(null);
  selectedIdRef.current = selectedId;
  // PORCH-288: the member delete of record. The confirm dialog's own state
  // ({ id, label, busy, error }) lives in the pane's home base beside the
  // conversation stream — the hub's refusal renders verbatim in the
  // dialog, and the in-flight refusal's ONE retry arms here (consumed by
  // the session's next conversation.state arrival; never a loop). The
  // rows list rides a ref so the live entry law (landing the pane on the
  // most-recent remaining conversation) reads the member's current list.
  const [deleteIntent, setDeleteIntent] = useState(null);
  const deleteIntentRef = useRef(null);
  deleteIntentRef.current = deleteIntent;
  const deleteRetryRef = useRef(null);
  const conversationRowsRef = useRef(null);
  useEffect(() => { conversationRowsRef.current = conversations; }, [conversations]);
  // PORCH-235: the deep link's topic pointer pending its scoped read (set
  // by the seed consumption; consumed exactly once by the entries read —
  // later member navigations are the member's own). The landed topic of
  // record ({ id, name }) is the tracked reading position and the surface's
  // anchor target.
  const deepLinkTopicRef = useRef(null);
  const [topicFocus, setTopicFocus] = useState(null);
  const [streamState, setStreamState] = useState(null);
  // The stream connection fact of record, tracked by key (the reconnect
  // fold below reacts to the false→true edge only — ac-5: reconnect
  // resolves the store's current state, never a "resume").
  const streamLiveRef = useRef(false);
  const [degraded, setDegraded] = useState(null);
  // PORCH-236: the busy fact is PER CONVERSATION (the session ids with a
  // send in flight) — conversation A's send-in-flight never shows
  // conversation B's composer as responding, and every conversation's
  // Stop addresses its own turn.
  const [sendBusyFor, setSendBusyFor] = useState(() => new Set());
  const [paneError, setPaneError] = useState("");
  // The topics layer of record (PORCH-176, unchanged): the runtime's
  // topics re-read from the one store on arrival; the surface derives each
  // conversation's topic rows from the stream's boundaries joined with
  // these records.
  const [topics, setTopics] = useState([]);
  const [curateBusy, setCurateBusy] = useState(false);
  // PORCH-182: the live affordances' cross-conversation state — the
  // member's unread rows and the other-conversation background turns. Live
  // state riding the same member-scoped fan-out (never a store, never a
  // parallel read: a device switch starts fresh and the store's own truth
  // re-reads on open).
  const [unreadIds, setUnreadIds] = useState(() => new Set());
  const [respondingIds, setRespondingIds] = useState(() => new Set());
  // The steered context rows pending their live confirmation (the steer
  // ack queued them; the steered entry clears them).
  const [pendingSteers, setPendingSteers] = useState([]);
  const steerSeq = useRef(0);
  // PORCH-193: the share-card handoff's once-per-entry guard — the live
  // arrival of a social_draft_post entry pulls the compose surface up
  // exactly once; the row's affordance stays for anything re-opened
  // (history, refresh) and the member's own tap.
  const handedOffEntryIds = useRef(new Set());
  // PORCH-239: the member workspace — the standard file browser's tree
  // read of record (the member's REAL paths: the directories the agent's
  // writes created, files inside their real folders — no project grouping
  // and no unfiled bucket render anywhere) and the intake state (the
  // pending attachment the NEXT send composes, its upload's busy fact, and
  // a refusal's plain language near the composer).
  const [workspaceEntries, setWorkspaceEntries] = useState(null);
  // PORCH-248: the socket-driven live tree applies its envelopes IN PLACE —
  // the ref is the authoritative read the apply composes from (never a
  // poll, never a full refetch), the pulse carries the affected rows to
  // the panel's animation, and the stream-live fact gates the fallback
  // full read (only when no stream ever delivered the change).
  const workspaceEntriesRef = useRef(null);
  const [workspacePulse, setWorkspacePulse] = useState(null);
  const workspacePulseSeqRef = useRef(0);
  const workspaceStreamLiveRef = useRef(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  const [workspaceAttachment, setWorkspaceAttachment] = useState(null);
  const [intakeBusy, setIntakeBusy] = useState(false);
  const [intakeError, setIntakeError] = useState("");
  // PORCH-212: the left panel's tab of record — conversations, jobs, or
  // workspace (the ruled one-at-a-time tab state). PORCH-222 (the Dec 16
  // reshape): the projects panel is the default active panel on ENTRY
  // (the promoted main tab, both forms); the member still lands in the
  // conversation's live context (the entry law unchanged). The deep links
  // seed it (/agent/workspace, /agent/jobs, /agent/projects open the
  // surface with that tab active and every refresh keeps it; the URL is
  // the tab's state of record).
  const [panel, setPanel] = useState(() => panelTabOfProps(workspaceActive, jobsActive, projectsActive));
  // PORCH-234: the member's own tab selection in flight — { tab, landing }
  // the moment its navigate flips the route props, and the deep-link echo
  // below yields to it (the first click navigates; it never reverts).
  const panelNavRef = useRef(null);
  // PORCH-194: the member jobs — the jobs list of record and the
  // management state (one action at a time; the row editor's busy fact).
  const [jobsRows, setJobsRows] = useState(null);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsError, setJobsError] = useState("");
  const [jobsBusy, setJobsBusy] = useState(null); // { action: "toggle"|"edit"|"delete", jobId, editing? }
  // PORCH-212: the member projects — the panel's list of record and the
  // membership management state (one write at a time).
  const [projectsRows, setProjectsRows] = useState(null);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState("");
  const [projectsBusy, setProjectsBusy] = useState(null); // { projectId }

  const refreshTopics = async () => {
    try {
      const read = await actions.loadTopics();
      setTopics(Array.isArray(read?.topics) ? read.topics : []);
    } catch {
      // The live refresh re-arms — nothing renders as an error.
    }
  };

  // ─────────────── PORCH-190: the member workspace ───────────────

  // The standard browser's tree read of record: the browser re-reads on the
  // surface's landing (and on the panel's explicit refresh); the pure
  // projection shapes the folder tree the browser renders.
  const reloadWorkspaceTree = async () => {
    if (typeof actions?.loadWorkspaceTree !== "function") return;
    setWorkspaceError("");
    setWorkspaceLoading(true);
    try {
      const read = await actions.loadWorkspaceTree();
      const entries = Array.isArray(read?.entries) ? read.entries : [];
      workspaceEntriesRef.current = entries;
      setWorkspaceEntries(entries);
    } catch (failure) {
      setWorkspaceError(messageOf(failure));
    } finally {
      setWorkspaceLoading(false);
    }
  };

  // The deep links of record: /agent/workspace, /agent/jobs, and
  // /agent/projects open the surface with that tab active and every
  // refresh preserves it. The URL rides the surface's own history, and the
  // tab model keeps the one-at-a-time law by construction — exactly one
  // tab is active, the conversation stream is home base. PORCH-234: the
  // echo derives from the landed route props, and YIELDS when that landed
  // class is the landing of the member's own tab selection — the first
  // click navigates and the echo never reverts it (the reported repro: the
  // conversations click from the projects tab flashed and reverted, the
  // all-false /agent landing re-derived as projects). A re-selection arms
  // over the in-flight fact on every click, so nothing stale ever yields.
  useEffect(() => {
    const armed = panelNavRef.current;
    panelNavRef.current = null;
    if (armed !== null && armed.landing === propsKeyOf(workspaceActive, jobsActive, projectsActive)) return;
    setPanel(panelTabOfProps(workspaceActive, jobsActive, projectsActive));
  }, [workspaceActive, jobsActive, projectsActive]);

  // The tab select of record: one URL per tab (the URL is the tab's state
  // of record); the tab's content swaps inside the same panel — the header
  // row never moves. PORCH-235: the carried reading position (session and
  // topic pointers) rides every panel navigation, so a refresh from any
  // panel lands in the same conversation and topic.
  const selectPanel = (tab) => {
    if (!PANEL_TABS.some((row) => row.key === tab)) return;
    const landing = propsKeyOfTab(tab);
    panelNavRef.current = propsKeyOf(workspaceActive, jobsActive, projectsActive) !== landing ? { tab, landing } : null;
    setPanel(tab); // PORCH-234: the click's own fact — the echo yields to it below.
    // PORCH-235: the carried reading position (session and topic pointers)
    // rides every panel navigation, so a refresh from any panel lands in
    // the same conversation and topic.
    if (typeof navigate === "function") {
      navigate(trackedAgentHref(tab === "conversations" ? "/agent" : `/agent/${tab}`, selectedIdRef.current, topicFocus?.id ?? null));
    }
  };

  // ─────────────── PORCH-194: the member jobs ───────────────

  // The jobs list of record: the tab re-reads on the surface's landing
  // (and on the panel's explicit refresh); the pure projection shapes
  // what the browser renders.
  const reloadJobs = async () => {
    if (typeof actions?.loadJobs !== "function") return;
    setJobsError("");
    setJobsLoading(true);
    try {
      const read = await actions.loadJobs();
      setJobsRows(jobsRowsFromRead(read));
    } catch (failure) {
      setJobsError(messageOf(failure));
    } finally {
      setJobsLoading(false);
    }
  };

  useEffect(() => {
    if (typeof actions?.loadJobs === "function") void reloadJobs();
  }, [actions?.loadJobs]); // eslint-disable-line react-hooks/exhaustive-deps

  // PORCH-202: the drawer's live updates of record — the jobs stream's
  // envelopes apply in place (created/updated merge their job projection;
  // removed drops the row; the member's editor draft survives the same-key
  // re-render) with NO refresh step. The run envelopes ride no job
  // projection — they re-read the list (the hub's ONE order of record), a
  // live event-triggered read, never a poll cadence. A re-established
  // stream (after a lost connection) re-reads once, so no envelope missed
  // while the socket was down can sit unseen.
  useEffect(() => {
    if (typeof actions?.subscribeJobs !== "function") return undefined;
    return actions.subscribeJobs({
      onEvent: (envelope) => {
        const type = typeof envelope?.type === "string" ? envelope.type : "";
        if (type === "jobs.run.fired" || type === "jobs.run.settled") {
          void reloadJobs();
          return;
        }
        setJobsRows((rows) => jobsRowsAfterEnvelope(rows ?? [], envelope));
      },
      onState: (state) => {
        if (state?.connected && state?.established && Number(state?.attempts ?? 0) > 0) void reloadJobs();
      },
    });
  }, [agent?.agentId, typeof actions?.subscribeJobs]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─────────────── PORCH-202 → PORCH-248: the workspace panel's live updates ───────────────
  // The animated-tree ruling of record (Brian, Dec 17, 2026: "animate file
  // addition/removal/moving. that way it's not jerky."): the workspace
  // stream's change envelopes apply IN PLACE through the pure projection —
  // the tree updates at the affected node on the event, never a poll,
  // never a full refetch — and the pulse carries the affected rows to the
  // browser, which settles arrivals and fades departures (reduced motion
  // renders instantly; a re-established stream re-reads once so nothing
  // missed while the socket was down sits unseen).
  useEffect(() => {
    if (typeof actions?.subscribeWorkspace !== "function") return undefined;
    return actions.subscribeWorkspace({
      onEvent: (envelope) => {
        if (envelope?.type !== "workspace.change") return;
        const current = workspaceEntriesRef.current;
        if (!Array.isArray(current)) return; // the landing read composes the first tree
        const applied = entriesAfterEnvelope(current, envelope);
        if (!applied.changed) return;
        workspaceEntriesRef.current = applied.entries;
        setWorkspaceEntries(applied.entries);
        const pulse = envelopePulseOf(envelope);
        setWorkspacePulse({
          key: `evt-${++workspacePulseSeqRef.current}`,
          arrived: pulse.arrived ?? [],
          left: pulse.left ?? [],
          // The ghost rows carry the pre-change row facts (the fading
          // presentation renders the real thing that left, nothing guessed).
          ghosts: (pulse.left ?? []).map((path) => {
            const row = current.find((entry) => entry?.path === path);
            return row ? { ...row } : null;
          }).filter(Boolean),
        });
      },
      onState: (state) => {
        if (state?.connected && state?.established) {
          workspaceStreamLiveRef.current = true;
          if (Number(state?.attempts ?? 0) > 0) void reloadWorkspaceTree().catch(() => {});
        }
      },
    });
  }, [agent?.agentId, typeof actions?.subscribeWorkspace]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─────────────── PORCH-212: the member projects ───────────────

  // The projects list of record: the tab re-reads on the surface's landing
  // (and on the panel's explicit refresh); the member's membership writes
  // ride the additive serving routes, each refusal rendered verbatim.
  const reloadProjects = async () => {
    if (typeof actions?.loadProjects !== "function") return;
    setProjectsError("");
    setProjectsLoading(true);
    try {
      const read = await actions.loadProjects();
      setProjectsRows(Array.isArray(read?.projects) ? read.projects : []);
    } catch (failure) {
      setProjectsError(messageOf(failure));
    } finally {
      setProjectsLoading(false);
    }
  };

  useEffect(() => {
    if (!agent || typeof actions?.loadProjects !== "function") return undefined;
    void reloadProjects();
    return undefined;
  }, [agent?.agentId, typeof actions?.loadProjects]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Create a project: the member names it; the refusal renders verbatim
   * beside the pane and the editor stays put (the draft preserved). */
  const createProjectRow = async (name) => {
    setProjectsError("");
    try {
      await actions.createProject?.(name);
      await reloadProjects();
    } catch (failure) {
      setProjectsError(messageOf(failure));
    }
  };

  // PORCH-222: the membership move of record — ONE handler for every
  // re-file (the drag, the kebab menus, the add pickers). A target
  // project re-files into it; no target unfiles to General. The write
  // rides the audited membership move on the hub (the same write path the
  // agent's self-management moves ride); the conversation's CURRENT
  // project resolves from the member's own rows so the DELETE-unfile
  // carries its old section (the hub ignores the stale id — the unfile is
  // the move's own semantics).
  const moveProjectConversation = async (conversationId, projectId) => {
    if (!conversationId) return;
    const current = (projectsRows ?? []).find(
      (row) => (Array.isArray(row?.conversations) ? row.conversations : [])
        .some((member) => member?.id === conversationId),
    );
    if (projectId != null) {
      setProjectsBusy({ projectId });
    } else if (current?.id) {
      setProjectsBusy({ projectId: current.id });
    } else {
      setProjectsBusy({ projectId: null });
    }
    try {
      if (projectId != null) {
        await actions.addProjectConversation?.(projectId, conversationId);
      } else if (current?.id) {
        await actions.removeProjectConversation?.(current.id, conversationId);
      } else {
        // Already unfiled: nothing moves, the rows re-read unchanged.
      }
      await reloadProjects();
      // PORCH-232 (the panel reversal) carried, amended PORCH-239: the
      // workspace tab browses the member's REAL paths (a re-file changes
      // no file path and moves nothing in storage), so a membership move
      // re-projects the projects panel and nothing else.
    } catch (failure) {
      setProjectsError(messageOf(failure));
    } finally {
      setProjectsBusy(null);
    }
  };

  // The management writes of record: create, pause/resume (one toggle),
  // edit, and delete — each member-scoped, each refusal rendered verbatim
  // beside the pane (never silently, never invented). PORCH-202 (the
  // reopened schedule editor): the editors serialize their class controls
  // into the structured spec of record client-side, the draft's zone rides
  // the create/edit (the create seeds the browser timezone — the job's
  // zone of record — and stores it on the draft before the write), and the
  // two delivery switches send the config object only (execution is
  // PORCH-204's). Resume of record still re-sends the browser timezone
  // (the member's browser is the zone of record) because resume
  // re-derives the next run from now.
  const createJobRow = async ({ title, instructions, schedule, timezone, delivery }) => {
    if (!actions?.createJob) return;
    try {
      await actions.createJob({ title, instructions, schedule, timezone: timezone || browserTimezone(), delivery });
      await reloadJobs();
    } catch (failure) {
      throw failure; // the create editor renders the refusal verbatim
    }
  };

  const toggleJob = async (row) => {
    if (!row?.jobId) return;
    setJobsBusy({ action: "toggle", jobId: row.jobId });
    try {
      if (row.active) await actions.pauseJob?.(row.jobId);
      else await actions.resumeJob?.(row.jobId, browserTimezone());
      await reloadJobs();
    } catch (failure) {
      setJobsError(messageOf(failure));
    } finally {
      setJobsBusy(null);
    }
  };

  const saveJobEdit = async (jobId, draft) => {
    if (!jobId) return;
    // PORCH-259: opening the editor is NOT an in-flight action — the
    // editing fact rides alone (action null) so the Save affordance is
    // live from the first render and the overflow stays guarded while an
    // editor is open. A grayed Save that never unlocks was the reported
    // defect: the open state rode action:"edit", which the Save button
    // reads as busy, so Save was grayed the whole time the member
    // configured notifications — no press ever reached the hub.
    if (draft == null) {
      setJobsBusy({ action: null, jobId, editing: jobId });
      return;
    }
    setJobsBusy({ action: "edit", jobId, editing: jobId });
    try {
      await actions.editJob?.(jobId, { title: draft.title, instructions: draft.instructions, schedule: draft.schedule, timezone: draft.timezone, delivery: draft.delivery });
      await reloadJobs();
      setJobsBusy(null);
    } catch (failure) {
      // PORCH-259: a refused save is never a lockout. The refusal folds the
      // in-flight action (the row's Save re-arms) but keeps the editing
      // fact and renders the hub's refusal verbatim in the open editor
      // (busy.refused → jobs-row-editor-refused) — the member's draft
      // survives and a corrected retry is one press away; Cancel closes
      // the editor cleanly.
      setJobsBusy({ action: null, jobId, editing: jobId, refused: messageOf(failure) });
    }
  };

  // PORCH-259: the row editor's Cancel closes cleanly — the editing fact
  // clears with the editor so no grayed dead-end survives a refused save.
  const closeJobEdit = () => setJobsBusy(null);
  // PORCH-260: the refused save's banner rides jobsBusy, so the member
  // fixing the field clears it the same way the editor clears its own
  // refusal state (the live revalidation law — no refusal outlives the
  // fix; the corrected retry re-renders refused verbatim if the write
  // still fails). The editing fact itself stays.
  const clearJobEditRefused = () => setJobsBusy((prev) => (prev?.refused != null ? { action: null, jobId: prev.jobId, editing: prev.editing } : prev));

  const deleteJobRow = async (jobId) => {
    if (!jobId) return;
    setJobsBusy({ action: "delete", jobId });
    try {
      await actions.deleteJob?.(jobId);
      await reloadJobs();
    } catch (failure) {
      setJobsError(messageOf(failure));
    } finally {
      setJobsBusy(null);
    }
  };

  // The intake of record: the chosen file POSTs to the intake route (the
  // CURRENT conversation's session id rides it — the mirror attribution
  // lands under the right conversation); the answer's landed path becomes
  // the pending attachment the NEXT send composes. A refusal (any 4xx
  // envelope) renders its plain language near the composer and sends
  // nothing.
  const intakeWorkspaceFile = async (file) => {
    if (!file) return;
    setIntakeBusy(true);
    setIntakeError("");
    try {
      const answer = await actions.intakeWorkspaceFile(file, selectedIdRef.current ?? null);
      const landed = attachmentFromIntake(answer);
      if (!landed) setIntakeError("The hub accepted the file but could not place it in your workspace — nothing was attached, nothing was sent.");
      else {
        setWorkspaceAttachment(landed);
        void reloadWorkspaceTree().catch(() => {});
      }
    } catch (failure) {
      setIntakeError(messageOf(failure));
    } finally {
      setIntakeBusy(false);
    }
  };

  // PORCH-245: the workspace image viewer's wiring of record. The open
  // path hands the file ENTRY in (the row click, the eye, the row menu's
  // View); the mount state holds that entry — the
  // mime and the real name ride it — and every fetch the viewer makes
  // (slide load, zoom-original, the overlay's save) rides ONE actions seam
  // into the SAME member-scoped serving route the eye and
  // save ride (GET /agent/me/workspace/file — the jailed seam, no parallel
  // serving path, no new egress; the asset is hub-local).
  const [workspaceImageFile, setWorkspaceImageFile] = useState(null); // the open image's file entry
  const workspaceViewerActions = useMemo(() => ({
    getMedia: (mediaId) => actions.workspaceFileBytes(mediaId, "view"),
  }), [actions]);
  const workspaceViewer = useMemo(() => {
    const file = workspaceImageFile ?? null;
    if (!file?.path) return null;
    return {
      post: {
        text: file.name || file.rawName || "Workspace image",
        mediaMeta: { [file.path]: { contentType: typeof file.mime === "string" ? file.mime : "application/octet-stream" } },
      },
      ids: [file.path],
      actions: workspaceViewerActions,
      onClose: () => setWorkspaceImageFile(null),
    };
  }, [workspaceImageFile, workspaceViewerActions]);

  // The view + download of record: both ride the authorized serving route
  // (the identity bearer — an anchor href cannot carry it), the bytes open
  // as a blob URL (view opens a tab; download triggers the browser's own
  // save with the file's name). PORCH-240: the html family is the
  // exception the law names — its view opens the member-scoped URL (the
  // html-link's grant rides the cookie lane) in a new browser tab, where
  // the page renders live and its references resolve natively through the
  // same member-scoped serving family; never a blob source dump.
  const workspaceFileAction = async (path, mode, name) => {
    if (!path) return;
    if (mode !== "download" && isHtmlFamilyOf({ path })) {
      try {
        const link = await actions.workspaceHtmlLink(path);
        const url = typeof link?.url === "string" && link.url.startsWith("/") ? link.url : null;
        if (!url) throw new Error("The hub returned no page link.");
        window.open(url, "_blank", "noopener");
      } catch (failure) {
        setPaneError(messageOf(failure));
      }
      return;
    }
    try {
      const blob = await actions.workspaceFileBytes(path, mode === "download" ? "download" : "view");
      const url = URL.createObjectURL(blob);
      if (mode === "download") {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name || "file";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } else {
        window.open(url, "_blank", "noopener");
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (failure) {
      setPaneError(messageOf(failure));
    }
  };

  // PORCH-245 (the Dec 18 user-testing return): the workspace image's view
  // is ONE dispatch on every surface that renders a workspace file's View —
  // the conversation stream's delivery row joins the workspace browser's
  // image triggers. The file classifies through the panel's one family
  // classifier (the tree's own mime when the entry is known, the path's
  // own extension otherwise), an image hands its entry to the viewer mount
  // state, and every other family keeps the workspaceFileAction dispatch
  // it always rode (the html new-tab law in its own branch, the blob view
  // for the rest — scope: images only).
  const workspaceViewAction = (path, mode, name) => {
    if (mode === "view") {
      const entry = workspaceEntries.find((candidate) => candidate?.path === path);
      const rawName = (typeof entry?.rawName === "string" && entry.rawName) || fileNameOf(path) || name || "";
      const mime = typeof entry?.mime === "string" && entry.mime ? entry.mime : null;
      if (fileIconKindOf({ name: rawName, mime }) === "image") {
        setWorkspaceImageFile({ path, rawName, name: renderNameOf(rawName), mime });
        return undefined;
      }
    }
    return workspaceFileAction(path, mode, name);
  };

  const reload = async () => {
    try {
      const [agentRead, modelRead, profilesRead] = await Promise.all([
        actions.loadMyAgent(),
        actions.loadMyModel(),
        typeof actions?.loadSelectableProfiles === "function" ? actions.loadSelectableProfiles() : Promise.resolve(null),
      ]);
      setAgent(agentRead?.agent ?? null);
      setModel(modelRead);
      setProfilesCount(Array.isArray(profilesRead?.profiles) ? profilesRead.profiles.length : null);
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

  // Chat mode reporting: with an agent, this device is IN the member
  // agent chat — the main nav drops (the main-nav-drop ruling); leaving
  // the surface restores it. The create branch and the reading state stay
  // app-nav'd.
  useEffect(() => {
    onSurfaceMode?.(Boolean(agent));
    return () => onSurfaceMode?.(false);
  }, [agent?.agentId, typeof onSurfaceMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // The history read rides the conversation surfaces of record: the
  // conversations list (GET /agent/me/conversations, recent-first) and the
  // selected conversation's page-bounded history (GET entries — the
  // member's one runtime memory stream).
  const reloadConversations = async () => {
    const read = await actions.loadConversations();
    const rows = conversationsFromList(read);
    setConversations(rows);
    setSelectedId((current) => current ?? rows[0]?.id ?? null);
    return rows;
  };
  const reloadEntries = async (conversationId, { topic = null } = {}) => {
    const page = await actions.loadConversationEntries(conversationId, topic ? { topic } : {});
    setConversation(conversationFromEntriesPage(page, conversationId));
    // The resolved scope of record: the scoped read names its topic; a
    // plain read carries none.
    return page?.topic ?? null;
  };

  // PORCH-235: the scoped landing of record — the conversation's current
  // state anchored at the deep-linked topic (the same anchor the topics
  // selector jumps to: the landed view is the session's store state
  // ending at that topic). A pointer that does not resolve (foreign,
  // stale, or a topic contradicting its session — the scoped read refuses
  // 404) falls through to the entry law: the conversation re-reads
  // plainly. Never a blank pane, never an error state for a stale
  // pointer. The URL tracks the landed position.
  const scopeInto = (conversationId, topicId) => {
    setTopicFocus(null);
    setConversation(emptyConversationState());
    setDegraded(null);
    void (async () => {
      let scopedName = null;
      if (topicId) {
        if (typeof onTopicConsumed === "function") onTopicConsumed();
        try {
          scopedName = await reloadEntries(conversationId, { topic: topicId });
        } catch {
          // The unresolvable pointer's fall-through — the plain read below
          // is the entry law; nothing renders as an error state.
          scopedName = null;
        }
      }
      if (scopedName) {
        setTopicFocus({ id: topicId, name: scopedName });
        return;
      }
      try {
        await reloadEntries(conversationId);
      } catch (failure) {
        // PORCH-288: a deep link to a DELETED session reads the hub's own
        // refusal (E_CONVERSATION_NOT_FOUND — the same code the foreign-id
        // perimeter returns) and falls through to the no-position entry
        // surface: the member's pane re-lands without a reading position,
        // never a blank pane, never an error state.
        if (failure?.code === "E_CONVERSATION_NOT_FOUND") {
          setSelectedId(null);
          setConversation(emptyConversationState());
          setPaneError("");
        } else {
          setPaneError(messageOf(failure));
        }
      }
    })();
  };

  useEffect(() => {
    if (!agent || typeof actions?.loadConversations !== "function") return undefined;
    void reloadConversations().catch((failure) => setPaneError(messageOf(failure)));
    void refreshTopics();
    if (typeof actions?.loadWorkspaceTree === "function") void reloadWorkspaceTree();
    return undefined;
  }, [agent?.agentId]); // eslint-disable-line react-hooks/exhaustive-deps

  // PORCH-207/235: the deep link's member-scoped resolution — the seeded
  // session id selects the conversation holding the message, ONLY when it
  // is on this identity's own conversations of record (the ids confer
  // nothing: the list read and the entries route ride the open identity).
  // A foreign or stale id falls through to the entry law — the standing
  // default conversation, never a leak, never a blank pane. The topic
  // pointer rides its session into the scoped read (the second depth of
  // the same law); a topic present WITHOUT its session is not a valid
  // pointer and is consumed as nothing. Consumption clears both seeds
  // (once — later member navigations are the member's own).
  useEffect(() => {
    if (conversations === null) return undefined;
    if (openSession === null && openTopic === null) return undefined;
    const row = openSession ? (conversations ?? []).find((item) => item?.id === openSession) : null;
    if (openSession && row) {
      setUnreadIds((set) => (set.has(openSession) ? new Set([...set].filter((id) => id !== openSession)) : set));
      if (selectedIdRef.current !== openSession) {
        // The topic pointer rides this selection into the entries read.
        deepLinkTopicRef.current = openTopic ?? deepLinkTopicRef.current;
        setSelectedId(openSession);
      } else {
        // Already the landed conversation: the scoped read rides directly.
        const scoped = openTopic ?? deepLinkTopicRef.current;
        deepLinkTopicRef.current = null;
        if (scoped && typeof actions?.loadConversationEntries === "function") scopeInto(openSession, scoped);
      }
    }
    if (typeof onOpenSessionConsumed === "function") onOpenSessionConsumed();
    if (openTopic !== null && typeof onTopicConsumed === "function") onTopicConsumed();
    return undefined;
  }, [openSession, openTopic, conversations, onOpenSessionConsumed, onTopicConsumed]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectedId || typeof actions?.loadConversationEntries !== "function") return undefined;
    const scopedTopic = deepLinkTopicRef.current ?? null;
    deepLinkTopicRef.current = null;
    scopeInto(selectedId, scopedTopic);
    return undefined;
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  // PORCH-235: the tracked address of record — the URL carries the
  // member's current reading position (the session pointer, and the topic
  // pointer of record when one is scoped). replaceState only: the tracked
  // position updates in place, never a history entry per step. No
  // position: the plain path (the no-parameter entry's exact shape). The
  // carried values are the records' own ids — never a member key, never a
  // DID — and junk never writes (trackedAgentHref omits nulls).
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") return undefined;
    const href = trackedAgentHref(window.location.pathname, selectedId, topicFocus?.id ?? null);
    const here = `${window.location.pathname}${window.location.search}`;
    if (here !== href) window.history.replaceState(window.history.state, "", href);
    return undefined;
  }, [selectedId, topicFocus]); // eslint-disable-line react-hooks/exhaustive-deps

  // The app-scope conversation stream (main.jsx opens it once): the pane
  // subscribes here, it never opens a socket. The open conversation
  // applies its envelopes through the state machine; the member's OTHER
  // conversations ride the same fan-out as live affordances (a label
  // renames the list row, activity stamps the recent-first order, a final
  // agent answer raises the unread dot and the background turn lands its
  // responding spinner — cleared the instant the member opens it).
  useEffect(() => {
    if (!agent || typeof actions?.subscribeConversation !== "function") return undefined;
    return actions.subscribeConversation({
      onEvent: (envelope) => {
        if (envelope?.type === "conversation.topic") {
          void refreshTopics();
          return;
        }
        // PORCH-238: a membership move (the agent's self-management or the
        // member's own panel, on this or another surface) reports live —
        // the panel re-reads the hub's one projection of record on
        // arrival; the envelope names no content, so it rides past the
        // conversation state machine untouched.
        if (envelope?.type === "projects.change") {
          void reloadProjects();
          return;
        }
        setConversation((state) => applyConversationEvent(state, envelope));
        // The steering seam's arrival confirmation: a queued context row
        // clears the moment its words LAND (the steered entry riding the
        // envelope, or the leftover note landing as its own turn — either
        // arrival means the member's note is in the record; no
        // duplication).
        if (envelope?.type === "conversation.entry" && envelope?.entry?.role === "user") {
          setPendingSteers((rows) => rows.filter((row) => row.text !== envelope.entry.text));
        }
        // PORCH-193: the share-card handoff's live arrival — the agent's
        // social_draft_post call pulls the member's compose surface up
        // pre-populated (once per entry; the dedup set keeps history and
        // refresh from re-popping it). Only the open conversation's own
        // arrival: a background conversation's handoff waits behind its
        // row's affordance.
        const arrivalSession = envelope?.session ?? envelope?.entry?.session ?? null;
        if (envelope?.type === "conversation.tool" && arrivalSession && arrivalSession === selectedIdRef.current) {
          const arrival = envelope.entry ?? null;
          if (arrival?.id && !handedOffEntryIds.current.has(arrival.id)) {
            handedOffEntryIds.current.add(arrival.id);
            const handoff = draftHandoff(arrival);
            if (handoff && typeof onDraftHandoff === "function") {
              onDraftHandoff(handoff);
            }
          }
        }
        const sid = typeof envelope?.session === "string" && envelope.session
          ? envelope.session
          : envelope?.entry?.session ?? null;
        if (!sid) return;
        if (envelope?.type === "conversation.label") {
          setConversations((rows) => conversationRowsAfterLabel(rows ?? [], sid, envelope.label));
          return;
        }
        // PORCH-288: the delete of record fans out live — the row leaves
        // the conversations list and the projects panel re-renders without
        // it from the SAME envelope (no reload needed); if the deleted
        // conversation was open, the entry law lands this surface on the
        // member's most-recent remaining conversation. (The state machine
        // composes nothing: a delete is a lifecycle fact, not pane state.)
        if (envelope?.type === "conversation.delete") {
          dropConversationEverywhere(sid);
          landAfterDelete(sid);
          return;
        }
        // PORCH-288: the in-flight refusal's armed retry re-fires once on
        // THIS session's next settle (conversation.state) — the ref is
        // spent here, so a further refusal never re-arms (no loop).
        if (envelope?.type === "conversation.state" && deleteRetryRef.current?.id === sid) {
          const retryingId = deleteRetryRef.current.id;
          deleteRetryRef.current = null;
          void retryDeleteAfterSettle(retryingId);
          // The settle itself proceeds normally below.
        }
        setConversations((rows) => conversationRowsAfterActivity(rows ?? [], sid,
          envelope?.entry?.at ?? new Date().toISOString()));
        if (sid === selectedIdRef.current) {
          // The open conversation's settle ends its own turn's indicators
          // (the machine folded them); nothing crosses to unread here —
          // the member is on this surface and reads its arrivals live.
          // A live agent arrival is the conversation's recovery of record:
          // a stale earned error (the typed degradation, the pane's read
          // refusal) clears the moment the conversation answers again.
          if (envelope?.type === "conversation.entry" && envelope.entry?.role === "agent") {
            setRespondingIds((set) => (set.has(sid) ? new Set([...set].filter((id) => id !== sid)) : set));
            setDegraded(null);
            setPaneError("");
          }
          return;
        }
        const live = envelope?.type === "conversation.thinking"
          || envelope?.type === "conversation.token"
          || envelope?.type === "conversation.tool"
          || (envelope?.type === "conversation.entry" && envelope.entry?.role === "agent");
        if (live) setRespondingIds((set) => (set.has(sid) ? set : new Set([...set, sid])));
        if ((envelope?.type === "conversation.entry" && envelope.entry?.role === "agent")
          || (envelope?.type === "conversation.turn_end")) {
          setRespondingIds((set) => new Set([...set].filter((id) => id !== sid)));
          setUnreadIds((set) => (set.has(sid) ? set : new Set([...set, sid])));
        }
      },
      onState: (state) => {
        // PORCH-236 ac-5: the transport reconnecting is the store resolving,
        // never a "resume" — work that settled while the socket was down
        // folds in from the one store (deduped by id, the pending live turn
        // preserved), so the landed view renders the store's current state
        // and the live fan-out re-attaches to it. The fold reacts to the
        // false→true connection edge only.
        const wasLive = streamLiveRef.current;
        streamLiveRef.current = Boolean(state?.established === true && state?.connected === true);
        setStreamState(state);
        if (streamLiveRef.current && !wasLive && selectedIdRef.current && typeof actions?.loadConversationEntries === "function") {
          const reconnectedId = selectedIdRef.current;
          void actions.loadConversationEntries(reconnectedId, {})
            .then((page) => {
              setConversation((st) => (st.sessionId === reconnectedId ? foldConversationPage(st, page, reconnectedId) : st));
            })
            .catch(() => {
              // The fold never becomes an error surface: the stream's own
              // arrivals keep composing and the next open re-reads.
            });
        }
      },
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

  // The socket-plane send of record (PORCH-181, unchanged): the echo lands
  // FIRST (the member's words render at send, never waiting on the
  // agent's response, a store emission, or a socket arrival), then the
  // send rides the one app-scope stream; the ack settles the busy state
  // and either confirms (or names the send as a pending-steer for the
  // live turn) or refuses — a refused send drops its echo (the member's
  // words never hang as a ghost row). PORCH-190: the pending workspace
  // attachment (the intake's landed file) composes into THIS turn as
  // attachment: { path } — passed through unchanged — and the successful
  // send consumes it (a refused send keeps it for the next one).
  const sendConversation = async (text, quote = null, payload = null) => {
    const attachment = attachmentPayloadOf(payload?.attachment ?? null);
    // PORCH-236: the busy fact rides the SENT conversation (captured — the
    // member may switch while the turn runs; the flag stays on the sent
    // conversation until its ack), never the surface globally.
    const sentSession = selectedIdRef.current ?? null;
    setSendBusyFor((set) => (sentSession !== null && set.has(sentSession) ? set : new Set([...set, sentSession])));
    setConversation((state) => (state.sessionId === null || state.sessionId === selectedId ? echoMessage(state, text, null, quote) : state));
    try {
      // PORCH-194: the member's browser timezone rides every send (the
      // scheduled-jobs creation seam — the hub composes the job's
      // schedule in this zone, never a guess).
      const ack = await actions.conversationSend?.({ text, session: selectedId ?? null, timezone: browserTimezone(), ...(attachment ? { attachment } : {}) });
      if (ack && ack.ok === false) {
        setDegraded(isProviderDegraded(ack) ? { code: ack.code, message: ack.message } : null);
        setPaneError(isProviderDegraded(ack) ? "" : (ack.message || "The hub refused to open the turn."));
        setConversation((state) => dropEcho(state, text));
        // PORCH-349: the refusal outcome rides back to the composer — the
        // member's draft survives at the gate (never dropped, never retyped).
        void reloadConversations().catch(() => {});
        return { ok: false };
      } else {
        // The send of record consumed the attachment (steer lane's note
        // included — the turn's parse composes from the workspace hub-side).
        setWorkspaceAttachment(null);
        setIntakeError("");
        if (ack?.steered) {
          steerSeq.current += 1;
          setPendingSteers((rows) => (rows.some((row) => row.text === text) ? rows : [...rows, { id: `steer-${steerSeq.current}`, text }]));
        }
        if (attachment && !workspaceStreamLiveRef.current) void reloadWorkspaceTree().catch(() => {}); // the envelope carries the arrival when the stream is live
      }
      void reloadConversations().catch(() => {});
      return { ok: true };
    } catch (failure) {
      setDegraded(failure?.code ? failure : { code: failure?.code, message: messageOf(failure) });
      setConversation((state) => dropEcho(state, text));
      if (selectedId) {
        void reloadEntries(selectedId).catch(() => {});
        void reloadConversations().catch(() => {});
      }
      // PORCH-349: a thrown send never landed — the refusal outcome rides
      // back and the composer keeps the member's words.
      return { ok: false };
    } finally {
      setSendBusyFor((set) => new Set([...set].filter((id) => id !== sentSession || sentSession === null)));
    }
  };

  // The stop control (PORCH-181's abort seam; PORCH-236): a real stop — the
  // loop aborts, the partial content is preserved and rendered honestly,
  // and the stop's turn_end (reason "member") folds the still-empty
  // bubble. The stop names the OPEN conversation's session: parallel
  // conversations stop their own turns, never each other's.
  const stopConversation = () => {
    void actions.conversationStop?.({ session: selectedIdRef.current ?? null });
  };

  // The member renames the conversation of record (PORCH-172): the label
  // is the member's choice; the list re-renders from the returned record.
  const renameSelected = async (conversationId, label) => {
    const result = await actions.renameConversation(conversationId, label);
    const renamed = result?.conversation;
    setConversations((rows) => upsertConversationRow(rows ?? [], renamed));
    if (renamed?.label !== undefined) {
      setConversation((state) => state.sessionId === renamed?.id ? { ...state, label: renamed.label ?? null } : state);
    }
  };

  // ─────────────── PORCH-288: the member delete of record ───────────────
  // The act of record: a bare click never deletes. The row menu's Delete
  // item only OPENS the confirm dialog; the DELETE rides the hub's audited
  // route ({ confirm: true }) through the confirm button alone, and the
  // hub's refusal (the family copy) renders verbatim in the dialog. The
  // landed delete removes the row everywhere from the same fact and — the
  // entry law — lands the open pane on the member's most-recent remaining
  // conversation, never a blank pane, never detached.

  // The list/panel removal of a deleted conversation: the actor applies
  // its own act, and the same delete's fan-out envelope re-applies it
  // (the row helper is idempotent; member_projects rides the hub's strip).
  const dropConversationEverywhere = (deletedId) => {
    setConversations((rows) => conversationRowsAfterDelete(rows ?? [], deletedId));
    setProjectsRows((rows) => (rows ?? []).map((row) => ({
      ...row,
      conversations: (Array.isArray(row?.conversations) ? row.conversations : []).filter((member) => member?.id !== deletedId),
    })));
    // The one re-read reconciles the hub's own projection of record (the
    // same law the projects.change arrival rides).
    void reloadProjects().catch(() => {});
  };

  // Never detached: the deleted row's open pane picks the member's other
  // live conversation (most-recent remaining); none remain → the
  // no-position entry surface, the plain read cleared.
  const landAfterDelete = (deletedId) => {
    if (selectedIdRef.current !== deletedId) return;
    const remaining = conversationFallbackAfterDelete(conversationRowsRef.current ?? [], deletedId);
    if (remaining) {
      selectConversation(remaining);
      return;
    }
    setSelectedId(null);
    setConversation(emptyConversationState());
    setPaneError("");
  };

  const openDeleteIntent = (conversationId) => {
    if (!conversationId) return;
    deleteRetryRef.current = null;
    const row = (conversationRowsRef.current ?? []).find((candidate) => candidate?.id === conversationId) ?? null;
    setDeleteIntent({ id: conversationId, label: row?.label ?? null, busy: false, error: "" });
  };

  const closeDeleteIntent = () => {
    deleteRetryRef.current = null; // the member withdrew: nothing retries
    setDeleteIntent(null);
  };

  const submitConversationDelete = async () => {
    const intent = deleteIntentRef.current;
    if (!intent?.id || intent.busy) return;
    setDeleteIntent((current) => current && { ...current, busy: true, error: "" });
    try {
      await actions.deleteConversation(intent.id);
      dropConversationEverywhere(intent.id);
      landAfterDelete(intent.id);
      deleteRetryRef.current = null;
      setDeleteIntent(null);
      setPaneError("");
    } catch (failure) {
      if (failure?.code === "E_CONVERSATION_TURN_IN_FLIGHT") {
        // ONE retry, armed for the settle — the session's next
        // conversation.state re-fires it once; never a loop, never a poll.
        deleteRetryRef.current = { id: intent.id };
      }
      setDeleteIntent((current) => current && { ...current, busy: false, error: messageOf(failure) });
    }
  };

  const retryDeleteAfterSettle = async (conversationId) => {
    try {
      await actions.deleteConversation(conversationId);
      dropConversationEverywhere(conversationId);
      landAfterDelete(conversationId);
      setDeleteIntent(null);
      setPaneError("");
    } catch (failure) {
      // The single retry is spent: the dialog keeps the hub's family copy.
      setDeleteIntent((current) => current && { ...current, busy: false, error: messageOf(failure) });
    }
  };

  // A fresh conversation: a new runtime session on the member's memory
  // stream — no history, named by the agent at its first exchange.
  const startConversation = async () => {
    try {
      const result = await actions.startConversation();
      setConversations((rows) => upsertConversationRow(rows ?? [], result?.conversation));
      if (result?.conversation?.id) {
        setUnreadIds((set) => new Set([...set].filter((id) => id !== result.conversation.id)));
        setSelectedId(result.conversation.id);
      }
      setPaneError("");
    } catch (failure) {
      setPaneError(messageOf(failure));
    }
  };

  // PORCH-222 (Brian, Dec 16, live use: "+ conversation" CTAs): a fresh
  // conversation started FROM a projects-panel section. With a project
  // target the new session re-files into it through the ONE audited
  // membership move (the same write path drag, menus, pickers, and the
  // agent's self-management ride — nothing mints a membership row); with
  // no target (the General CTA) nothing moves — the session auto-files
  // under General (the standing default membership).
  const startConversationInto = async (projectId) => {
    try {
      const result = await actions.startConversation();
      const row = result?.conversation;
      if (!row?.id) return;
      setConversations((rows) => upsertConversationRow(rows ?? [], row));
      setUnreadIds((set) => new Set([...set].filter((id) => id !== row.id)));
      setSelectedId(row.id);
      setPaneError("");
      if (projectId != null) await moveProjectConversation(row.id, projectId);
    } catch (failure) {
      setPaneError(messageOf(failure));
    }
  };

  // The sidebar's open clears the conversation's unread row (the dot is
  // the unread gate of the open device; the store still re-reads on open).
  const selectConversation = (conversationId) => {
    if (!conversationId) return;
    setUnreadIds((set) => new Set([...set].filter((id) => id !== conversationId)));
    if (conversationId !== selectedIdRef.current) setRespondingIds((set) => new Set([...set].filter((id) => id !== conversationId)));
    setSelectedId(conversationId);
  };

  // The load-earlier boundary: the page of record before the oldest row
  // shown (the stream, served windowed — PORCH-172).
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

  // The tri-state curation cycle of record (one click advances one
  // state): not remembered → remembered (remember), remembered → retired
  // (retire), retired → not remembered (un-retire — member-only). PORCH-270:
  // the demote path of record rides beside the cycle — the member's demote
  // on a REMEMBERED topic lands the protected gray (the runtime's set-down
  // write: the manual-set guard holds with the write) straight from teal,
  // never through retirement. Every write rides the one runtime curation
  // path with its manual-set guards.
  const manageTopic = async (row, demote = false) => {
    if (!row?.topic) return;
    const action = demote ? "set-down" : row.deprecated ? "un-retire" : row.remembered ? "retire" : "remember";
    setCurateBusy(true);
    try {
      await actions.curateTopic(row.topic, action);
      await refreshTopics();
    } catch (failure) {
      setPaneError(messageOf(failure));
    } finally {
      setCurateBusy(false);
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
  // The workspace panel's wiring of record: the real-path tree, the intake
  // state, and the actions the panel rides (the refresh, the file
  // view/download, the card rename/delete through the member-acting
  // routes, the attach/clear). persistScope keys the persisted folder
  // expansion per member scope and surface origin. PORCH-248: the drop's
  // member-acting move rides the same routes; every landed change updates
  // the tree from its closed change envelope on the event (a full read is
  // only the fallback when no stream ever delivered the change), and the
  // pulse carries the affected rows to the browser's animation.
  const workspace = {
    entries: workspaceEntries,
    loading: workspaceLoading,
    error: workspaceError,
    attachment: workspaceAttachment,
    intakeBusy,
    intakeError,
    persistScope,
    onReload: () => void reloadWorkspaceTree(),
    // PORCH-245 (the Dec 18 user-testing return): the whole workspace view
    // dispatch is image-aware — the browser's non-image families and the
    // conversation stream's delivery row both ride workspaceViewAction, so
    // an image's View (any trigger, any surface) opens the viewer mount.
    onFileAction: (path, mode, name) => void workspaceViewAction(path, mode, name),
    // PORCH-245: the image open of record — the browser's image triggers
    // hand the file entry in; the mount state above composes the viewer
    // payload over the served-single-image shape.
    onImageView: (file) => { if (file?.path) setWorkspaceImageFile(file); },
    imageViewer: workspaceViewer,
    onRename: async (path, name) => {
      if (!actions?.renameWorkspaceFile) throw new Error("Nothing was renamed.");
      await actions.renameWorkspaceFile(path, name);
      if (!workspaceStreamLiveRef.current) await reloadWorkspaceTree();
    },
    onMove: async (path, destination) => {
      if (!actions?.moveWorkspaceFile) throw new Error("The drop moved nothing.");
      await actions.moveWorkspaceFile(path, destination);
      if (!workspaceStreamLiveRef.current) await reloadWorkspaceTree();
    },
    onDelete: async (path) => {
      if (!actions?.deleteWorkspaceFile) throw new Error("Nothing was deleted.");
      await actions.deleteWorkspaceFile(path);
      if (!workspaceStreamLiveRef.current) await reloadWorkspaceTree();
    },
    onAttach: (file) => void intakeWorkspaceFile(file),
    onClearAttachment: () => { setWorkspaceAttachment(null); setIntakeError(""); },
    pulse: workspacePulse,
  };

  // PORCH-194: the jobs panel's wiring of record — the list and the three
  // management affordances the rows ride (the jobs TAB in the ruled panel
  // carries the swap; the panel object carries the content's actions).
  const jobs = {
    rows: jobsRows,
    loading: jobsLoading,
    error: jobsError,
    busy: jobsBusy,
    onReload: () => void reloadJobs(),
    onCreate: (draft) => createJobRow(draft),
    onToggleJob: (row) => void toggleJob(row),
    onEdit: (jobId, draft) => void saveJobEdit(jobId, draft),
    onCloseEdit: () => closeJobEdit(),
    onEditDraftChange: () => clearJobEditRefused(),
    onDelete: (jobId) => void deleteJobRow(jobId),
    // PORCH-202: the editors' pre-save preview rides the engine's own
    // preview vertical, and the recipients picker reads the hub's
    // identities through the same actions the every other recipient
    // surface uses.
    onPreviewSchedule: (draft) => (typeof actions?.previewJobSchedule === "function" ? actions.previewJobSchedule(draft) : null),
    actions,
  };

  // PORCH-212: the projects panel's wiring of record — the list, the
  // member's conversations (the add picker's candidates), and the create +
  // membership affordances. PORCH-222 (the Dec 16 reshape): the re-file
  // write of record is ONE audited membership move — the drag, the kebab
  // menus, and the add pickers all call moveProjectConversation (the same
  // write path the agent's self-management rides); conversation opens ride
  // the deep-link family. PORCH-232 (the panel reversal of record): no
  // workspace mirror rides the panel — the workspace tab is the browsing
  // surface of record.
  const projects = {
    rows: projectsRows,
    conversations: conversations ?? [],
    loading: projectsLoading,
    error: projectsError,
    busy: projectsBusy,
    // PORCH-222 (Brian, Dec 16, live use): the open conversation's id —
    // the projects tab highlights its row wherever it lives in the panel,
    // and its section opens alongside it (project sections minimize by
    // default, the shipped law). PORCH-231 (the Dec 16 amendment, live
    // use: "On the projects tab, 'General' should not be minimized by
    // default"): the unfiled group opens unconditionally on every entry.
    activeId: conversation?.sessionId ?? null,
    onCreate: (name) => createProjectRow(name),
    onMoveConversation: (conversationId, projectId) => void moveProjectConversation(conversationId, projectId),
    onOpenConversation: (conversationId) => selectConversation(conversationId),
    onStartConversation: (projectId) => void startConversationInto(projectId),
    onReload: () => void reloadProjects(),
  };

  // PORCH-222: the current-context resolution — the open conversation's
  // project of record, resolved client-side from the member's own projects
  // rows (the read-time membership projection; nothing mints, nothing
  // re-files). The indicator rides the chat header (an unfiled conversation
  // renders nothing); the map rides the conversations rows' project-name
  // pills (unfiled rows carry none), display-only both.
  const contextProject = (projectsRows ?? []).find(
    (row) => (Array.isArray(row?.conversations) ? row.conversations : [])
      .some((member) => member?.id === (conversation?.sessionId ?? null)),
  ) ?? null;
  const projectByConversation = new Map(
    (projectsRows ?? []).flatMap((row) => (Array.isArray(row?.conversations) ? row.conversations : [])
      .filter((member) => member?.id)
      .map((member) => [member.id, { name: row.name, projectId: row.id }])),
  );

  return agent ? (
    <>
    <AgentChatSurface
      agent={agent}
      conversation={conversation}
      conversations={conversations ?? []}
      topics={topics}
      streamState={streamState}
      degraded={degraded}
      paneError={paneError}
      profilesCount={profilesCount}
      sendBusy={selectedId !== null && sendBusyFor.has(selectedId)}
      pendingSteers={pendingSteers}
      unreadIds={unreadIds}
      respondingIds={respondingIds}
      curateBusy={curateBusy}
      contextProject={contextProject}
      projectByConversation={projectByConversation}
      workspace={workspace}
      jobs={jobs}
      projects={projects}
      panel={panel}
      onPanelSelect={selectPanel}
      onDraftAction={onDraftHandoff}
      onSelect={selectConversation}
      onStart={() => void startConversation()}
      onRename={(conversationId, label) => renameSelected(conversationId, label)}
      onDelete={(conversationId) => openDeleteIntent(conversationId)}
      // PORCH-349: the send promise rides back through the surface so the
      // composer can re-arm the exact draft when the send refuses.
      onSend={(text, quote, payload) => sendConversation(text, quote, payload)}
      onStop={stopConversation}
      onLoadEarlier={() => void loadEarlier()}
      onManageTopic={(row) => void manageTopic(row)}
      onTopicFocus={(topicName) => {
        // PORCH-235: the picked topic's id of record (the topics read
        // carries it) becomes the tracked reading position; a topic with
        // no store record carries no addressable id and the tracker omits
        // it (never an invented identifier in the address bar).
        const record = (Array.isArray(topics) ? topics : []).find((row) => row?.topic === topicName) ?? null;
        setTopicFocus(record?.id ? { id: record.id, name: topicName } : null);
        // PORCH-284: a pick of a topic outside the pane's loaded window
        // loads that topic's messages on demand — the topic-scoped entries
        // read of record (the PORCH-235 scoped landing) navigates the pane
        // to the chosen topic's reading position, and a pointer that does
        // not resolve falls through to the plain read (never a blank
        // pane). The load state is the pane's own rendering state only:
        // no topic record and no store write rides a selection. A pick
        // inside the loaded window keeps the scroll anchor, and a
        // record-less topic (no id of record yet) keeps it too.
        const alreadyLoaded = (Array.isArray(conversation?.entries) ? conversation.entries : [])
          .some((row) => row?.entry?.topic === topicName);
        if (!alreadyLoaded && record?.id && selectedIdRef.current) scopeInto(selectedIdRef.current, record.id);
      }}
      topicFocus={topicFocus}
      onExit={() => navigate?.("/timeline")}
    />
    {/* PORCH-288: the delete of record's plain-language confirm dialog —
        the row menu's Delete item only opens it; the confirm button here is
        the sole path to the hub's audited DELETE ({ confirm: true }). The
        hub's refusal (the in-flight family copy among them) renders
        verbatim in the error slot. */}
    <ConversationDeleteDialog
      intent={deleteIntent}
      onClose={closeDeleteIntent}
      onConfirm={submitConversationDelete}
    />
    </>
  ) : (
    <Paper elevation={0} sx={surface}>
      <Typography variant="h5" sx={{ fontWeight: 600 }}>Create your agent</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
        No agent of yours yet — name it to begin.
      </Typography>
      <Box component="form" onSubmit={create}>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ alignItems: { sm: "center" } }}>
          <TextField size="small" label="Your agent's name" value={name}
            onChange={(event) => setName(event.target.value)} autoFocus />
          <Button type="submit" variant="contained" disabled={busy || !name.trim()}>Create agent</Button>
        </Stack>
        {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
      </Box>
      <Typography variant="body2" sx={{ color: "text.muted", mt: 1.5 }}>
        
      </Typography>
    </Paper>
  );
}


/**
 * PORCH-210: the per-key editor of record — Settings shows the member's
 * agent's personality as a key-value set (the seven seeded keys plus any
 * customs), editable per key (PORCH-221: every value field a multi-line
 * text area, explicit per-key removal member-side, and the one-step add
 * labeled "Add new personality trait"); the save rides the ONE write path
 * and applies live (nothing restarts). Plain language only: plain text
 * fields, family-facing copy — keys and values carry no template syntax or
 * system internals, and the internal word of record renders nowhere (the
 * copy-discipline pins). No free-prose authoring field exists (ac-1).
 * `initial` seeds the read for first paint (the mount read then refreshes;
 * the same pattern MemberAgentEntry rides).
 */
export function PersonalityEditor({ actions, navigate, initial = null }) {
  const [view, setView] = useState(initial ? initial : undefined); // undefined = still reading
  const [keys, setKeys] = useState(initial?.personality?.keys ?? null); // null = still reading
  // PORCH-221 (pairs 8+9): the one-step add of record — the form carries
  // the trait's name and its description together and saves once (the
  // pair writes together or refuses together, atomic). The two-step
  // "add a key" flow retired (source pin: it renders nowhere).
  const [add, setAdd] = useState({ key: "", value: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedVersion, setSavedVersion] = useState(null);
  const [readError, setReadError] = useState("");

  useEffect(() => {
    if (typeof actions?.loadPersonality !== "function") {
      setView({ personality: { keys: [], version: 0, updatedAt: null } });
      setKeys([]);
      return undefined;
    }
    let stale = false;
    void (async () => {
      try {
        const read = await actions.loadPersonality();
        if (stale) return;
        setView(read);
        setKeys((read?.personality?.keys ?? []).map((row) => ({ ...row })));
      } catch (failure) {
        if (stale) return;
        setView({ personality: { keys: [], version: 0, updatedAt: null } });
        setKeys([]);
        setReadError(messageOf(failure));
      }
    })();
    return () => { stale = true; };
  }, [actions?.loadPersonality]); // eslint-disable-line react-hooks/exhaustive-deps

  const setValue = (name, value) => {
    setKeys((rows) => rows.map((row) => (row.key === name ? { ...row, value } : row)));
  };

  // The one-step add saves once: one request carrying the whole pair, the
  // editor's existing write seam, live from the next turn (the merge appends
  // the pair or refuses the pair — never a partial write).
  const addTrait = async () => {
    const name = add.key.trim();
    const value = add.value.trim();
    if (!name || !value || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await actions.savePersonality({ keys: [{ key: name, value }] });
      setView(result);
      setKeys((result?.personality?.keys ?? []).map((row) => ({ ...row })));
      setSavedVersion(result?.personality?.version ?? null);
      setAdd({ key: "", value: "" });
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  // PORCH-221 (ruling 18): explicit per-key removal — the member's editor
  // alone removes keys (the agent's audited tool adds and updates only; the
  // server refuses any agent-tool removal). One request carrying the key's
  // name; the stored set drops it and applies live; the audit row rides the
  // existing write seam.
  const removeKey = async (name) => {
    if (!name || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await actions.savePersonality({ keys: [], removedKeys: [name] });
      setView(result);
      setKeys((result?.personality?.keys ?? []).map((row) => ({ ...row })));
      setSavedVersion(result?.personality?.version ?? null);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await actions.savePersonality({
        keys: (keys ?? []).map(({ key, value }) => ({ key, value })),
      });
      setView(result);
      setKeys((result?.personality?.keys ?? []).map((row) => ({ ...row })));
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
  const notShaped = !keys?.length;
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
        {(keys ?? []).map((row) => (
          <Stack
            key={row.key}
            direction="row"
            spacing={1}
            sx={{ mt: row.key === (keys?.[0]?.key ?? "") ? 0 : 1.5, alignItems: "flex-start" }}
          >
            <TextField
              fullWidth
              multiline
              minRows={2}
              label={row.key}
              value={row.value}
              onChange={(event) => setValue(row.key, event.target.value)}
            />
            <Button
              variant="outlined"
              onClick={() => removeKey(row.key)}
              disabled={busy}
              sx={{ mt: 1, flexShrink: 0 }}
            >
              Remove
            </Button>
          </Stack>
        ))}
        {/* PORCH-221 (ruling 19): the one-step add of record — key and value
            carried together, saved once; the label of record is "Add new
            personality trait". */}
        <Typography variant="subtitle2" sx={{ mt: 2 }}>Add new personality trait</Typography>
        <TextField
          size="small"
          fullWidth
          label="Trait name"
          value={add.key}
          onChange={(event) => setAdd((form) => ({ ...form, key: event.target.value }))}
          sx={{ mt: 1 }}
        />
        <TextField
          fullWidth
          multiline
          minRows={2}
          label="Describe this trait"
          value={add.value}
          onChange={(event) => setAdd((form) => ({ ...form, value: event.target.value }))}
          sx={{ mt: 1 }}
        />
        <Stack direction="row" spacing={1} sx={{ mt: 1.5, alignItems: "center" }}>
          <Button
            variant="outlined"
            onClick={addTrait}
            disabled={busy || !add.key.trim() || !add.value.trim()}
          >
            Add new personality trait
          </Button>
          <Button type="submit" variant="contained" disabled={busy}>Save personality</Button>
          {navigate && typeof navigate === "function" && (
            <Button variant="outlined" onClick={() => navigate("/agent")}>Help me define my agent&apos;s personality</Button>
          )}
        </Stack>
        {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
        <Typography variant="caption" sx={{ color: "text.muted", display: "block", mt: 1.5 }}>
          {savedVersion
            ? `Saved — live from your next exchange.`
            : "Saved — live from your next exchange."}
        </Typography>
      </Box>
    </Paper>
  );
}
/**
 * PORCH-211 (pair 9, the KVP conversion carrier): the user-profile editor
 * of record — the agent block's per-key editor for the member's own
 * profile (the KVP set on the member agent entity: the seeded default keys
 * Interests/Hobbies plus custom keys, editable per key; PORCH-221: every
 * value field a multi-line text area, explicit per-key removal member-side,
 * and the one-step add carrying key and value together). The system keys
 * (Name, Timezone) render READ-ONLY — they resolve from the user's
 * settings of record and profile edits cannot contradict them; they render
 * nowhere removable (the source pin). Plain language only: plain text fields, family-facing
 * copy — keys and values carry no template syntax or system internals.
 * The save rides the ONE entity write of record (PUT agent/me/profile),
 * applies from the agent's next turn, never rewrites history, and never
 * writes a personality version. No free-prose authoring field exists.
 */
export function UserProfileEditor({ agent, busy, setBusy, onSaved, setError, actions, initial = null }) {
  const [profile, setProfile] = useState(initial || null);
  const [keys, setKeys] = useState(initial ? (initial?.profile?.keys ?? []).map((row) => ({ ...row })) : null);
  // PORCH-221 (pairs 8+9): the one-step add of record — the form carries
  // the key and its value together and saves once (the pair writes together
  // or refuses together, atomic). The two-step "add a key" flow retired
  // (source pin: it renders nowhere). The add label confirms at
  // user-testing (ac-4); this family wording rides pair 8's law.
  const [add, setAdd] = useState({ key: "", value: "" });
  const [localError, setLocalError] = useState("");
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    if (typeof actions?.loadProfile !== "function" || !agent) return undefined;
    let stale = false;
    void (async () => {
      try {
        const read = await actions.loadProfile();
        if (stale) return;
        setProfile(read);
        setKeys((read?.profile?.keys ?? []).map((row) => ({ ...row })));
      } catch (failure) {
        if (stale) return;
        setProfile({ profile: { keys: [], updatedAt: null, system: [] } });
        setKeys([]);
        setLocalError(messageOf(failure));
      }
    })();
    return () => { stale = true; };
  }, [actions?.loadProfile, agent?.agentId]); // eslint-disable-line react-hooks/exhaustive-deps

  const setValue = (name, value) => {
    setKeys((rows) => (rows ?? []).map((row) => (row.key === name ? { ...row, value } : row)));
  };

  // The one-step add saves once: one request carrying the whole pair, the
  // editor's existing write seam, applied from the agent's next turn (the
  // merge appends the pair or refuses the pair — never a partial write).
  const addDetail = async () => {
    const name = add.key.trim();
    const value = add.value.trim();
    if (!name || !value || busy) return;
    setBusy(true);
    setLocalError("");
    setError("");
    try {
      const result = await actions?.saveProfile({ keys: [{ key: name, value }] });
      const saved = result?.agent ?? result;
      onSaved?.(saved);
      setKeys(saved?.profile?.keys ?? []);
      setAdd({ key: "", value: "" });
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2500);
    } catch (failure) {
      setLocalError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  // PORCH-221 (ruling 18): explicit per-key removal — the member's editor
  // alone removes keys (the agent's audited tool adds and updates only; the
  // server refuses any agent-tool removal). One request carrying the key's
  // name; the stored set drops it and applies live; the audit row rides the
  // existing write seam. The system keys (Name, Timezone) render in their
  // own read-only stack and never carry a remove affordance (the source
  // pin: they resolve from settings and store in the profile nowhere).
  const removeKey = async (name) => {
    if (!name || busy) return;
    setBusy(true);
    setLocalError("");
    setError("");
    try {
      const result = await actions?.saveProfile({ keys: [], removedKeys: [name] });
      const saved = result?.agent ?? result;
      onSaved?.(saved);
      setKeys(saved?.profile?.keys ?? []);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2500);
    } catch (failure) {
      setLocalError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setLocalError("");
    setError("");
    try {
      const result = await actions?.saveProfile({
        keys: (keys ?? []).map(({ key, value }) => ({ key, value })),
      });
      const saved = result?.agent ?? result;
      onSaved?.(saved);
      setKeys(saved?.profile?.keys ?? []);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2500);
    } catch (failure) {
      setLocalError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const system = Array.isArray(profile?.profile?.system) ? profile.profile.system : [];
  const updatedAt = profile?.profile?.updatedAt ?? null;
  return (
    <Box component="form" onSubmit={save} sx={{ mt: 2, borderTop: "1px solid", borderColor: "divider", pt: 2 }} data-testid="agent-profile-editor">
      <Typography variant="subtitle2" gutterBottom>What your agent knows about you</Typography>
      {system.length > 0 && (
        <Stack direction="row" spacing={1} sx={{ mb: 1, flexWrap: "wrap" }} data-testid="agent-profile-system-keys">
          {system.map((row) => (
            <TextField
              key={row.key}
              fullWidth
              multiline
              minRows={2}
              disabled
              label={`${row.key} — from your settings`}
              value={row.value}
            />
          ))}
        </Stack>
      )}
      {system.length === 0 && (
        <Typography variant="caption" sx={{ color: "text.muted", display: "block", mb: 1 }}>
          Name and timezone come from your account settings.
        </Typography>
      )}
      {(keys ?? []).map((row) => (
        <Stack key={row.key} direction="row" spacing={1} sx={{ mt: 1, alignItems: "flex-start" }}>
          <TextField
            fullWidth
            multiline
            minRows={2}
            label={row.key}
            value={row.value}
            onChange={(event) => setValue(row.key, event.target.value)}
          />
          <Button
            variant="outlined"
            onClick={() => removeKey(row.key)}
            disabled={busy}
            sx={{ mt: 1, flexShrink: 0 }}
          >
            Remove
          </Button>
        </Stack>
      ))}
      {/* PORCH-221 (rulings 19+20): the one-step add of record — key and
          value carried together, saved once, both value-sized fields
          multi-line. The add label confirms at user-testing (ac-4). */}
      <TextField
        size="small"
        fullWidth
        label="Detail"
        value={add.key}
        onChange={(event) => setAdd((form) => ({ ...form, key: event.target.value }))}
        sx={{ mt: 1.5 }}
      />
      <TextField
        fullWidth
        multiline
        minRows={2}
        label="Tell your agent more"
        value={add.value}
        onChange={(event) => setAdd((form) => ({ ...form, value: event.target.value }))}
        sx={{ mt: 1 }}
      />
      <Button
        variant="outlined"
        disabled={busy || !add.key.trim() || !add.value.trim()}
        onClick={addDetail}
        sx={{ mt: 1 }}
      >
        Add new profile detail
      </Button>
      {updatedAt && <Typography variant="caption" sx={{ color: "text.muted", display: "block", mt: 0.5 }}>
        {`Last saved · ${new Date(updatedAt).toLocaleString()}`}
      </Typography>}
      <Button type="submit" variant="contained" disabled={busy || !keys} sx={{ mt: 1 }}>Save profile</Button>
      {savedFlash && <Typography variant="body2" data-testid="profile-saved" sx={{ color: "text.secondary", mt: 0.5 }}>
        Saved — your agent reads it from their very next exchange.
      </Typography>}
      {localError && <Alert severity="warning" sx={{ mt: 1 }}>{localError}</Alert>}
    </Box>
  );
}

/**
 * PORCH-211 (pair 9, ac-2): the timezone controller of record in user
 * settings — a plain select seeded from the member's browser timezone at
 * first view (the account record empty + the browser's Intl zone → the
 * seed save), member-editable anytime. The save writes the member record
 * of record (identity/account/timezone); the profile's timezone system
 * key and every per-turn composition read this single value live from the
 * next turn — no second timezone store anywhere.
 */
export function TimezoneController({ busy, setBusy, setError, actions, initial = null }) {
  const [zones, setZones] = useState(() => {
    try {
      return Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : [];
    } catch {
      return [];
    }
  });
  const [value, setValue] = useState(initial?.timezone ?? "");
  const [saved, setSaved] = useState(initial?.timezone ?? null);
  const [read, setRead] = useState(Boolean(initial?.timezone));
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    if (typeof actions?.loadMyAccount !== "function") return undefined;
    let stale = false;
    void (async () => {
      try {
        const account = await actions.loadMyAccount();
        if (stale) return;
        setSaved(account?.timezone ?? null);
        setValue(account?.timezone ?? "");
      } catch {
        // An unreachable read leaves the controller empty — the member
        // picks from the list and saves; nothing renders as an error.
      }
    })();
    return () => { stale = true; };
  }, [actions?.loadMyAccount]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // The browser seed of record: at first view with no saved timezone,
    // the browser's own Intl zone lands on the account record (the seed,
    // never a lock — the member edits the select and saves their choice).
    if (read || typeof actions?.saveTimezone !== "function") return;
    const seed = browserTimezone();
    if (!seed) {
      setRead(true);
      return;
    }
    setRead(true);
    void (async () => {
      try {
        const written = await actions.saveTimezone(seed);
        if (written?.timezone) {
          setSaved(written.timezone);
          setValue(written.timezone);
        }
      } catch {
        // A refused seed leaves the select open — the member saves their
        // own choice; nothing renders as an error.
      }
    })();
  }, [read, actions?.saveTimezone]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setLocalError("");
    setError("");
    try {
      const written = await actions.saveTimezone(value);
      setSaved(written?.timezone ?? value);
    } catch (failure) {
      setLocalError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const dirty = Boolean(value) && value !== (saved ?? "");
  return (
    <Box component="form" onSubmit={save} sx={{ mt: 2, borderTop: "1px solid", borderColor: "divider", pt: 2 }} data-testid="timezone-controller">
      <Typography variant="subtitle2" gutterBottom>Timezone</Typography>
      <Typography color="text.secondary" variant="body2">
        Your agent reads times in this zone.
      </Typography>
      {zones.length > 0 ? (
        <FormControl size="small" fullWidth sx={{ mt: 1.5 }}>
          <InputLabel id="member-timezone-label">Timezone</InputLabel>
          <Select
            labelId="member-timezone-label"
            label="Timezone"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          >
            {zones.map((zone) => <MenuItem key={zone} value={zone}>{zone}</MenuItem>)}
          </Select>
        </FormControl>
      ) : (
        <Typography color="text.secondary" sx={{ mt: 1 }}>
          Open your connected identity in this browser first — the timezone list reads your device's settings.
        </Typography>
      )}
      <Button type="submit" variant="contained" disabled={busy || !value || !dirty} sx={{ mt: 1 }}>Save timezone</Button>
      {saved && <Typography variant="caption" sx={{ color: "text.muted", display: "block", mt: 0.5 }} data-testid="timezone-saved">
        {`Saved · ${saved} — live from your next exchange.`}
      </Typography>}
      {localError && <Alert severity="warning" sx={{ mt: 1 }}>{localError}</Alert>}
    </Box>
  );
}

/**
 * PORCH-268 (pair 7): the important-info entries editor of record in the
 * agent's settings block, beside the profile editors — every entry
 * renders per entry (its label and content in plain language, the whole
 * shape at a glance like the profile editors); the member edits any
 * entry, adds one with its label and words in one step, and removes any
 * entry (removal is the member's own work — the agent's tool family adds
 * and updates only, audited on its own seam). The save applies from the
 * agent's next turn and never touches history or personality.
 */
export function ImportantInfoEditor({ actions, initial = null }) {
  const [entries, setEntries] = useState(initial?.importantInfo?.entries ?? (initial ? [] : null)); // null = still reading
  // The one-step add of record: the label and its words carry together and
  // save once (the pair-19 law, carried into this block).
  const [add, setAdd] = useState({ label: "", value: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedFlash, setSavedFlash] = useState(false);
  const [readError, setReadError] = useState("");

  useEffect(() => {
    if (typeof actions?.loadImportantInfo !== "function") {
      setEntries([]);
      return undefined;
    }
    let stale = false;
    void (async () => {
      try {
        const read = await actions.loadImportantInfo();
        if (stale) return;
        setEntries((read?.importantInfo?.entries ?? []).map((row) => ({ ...row })));
      } catch (failure) {
        if (stale) return;
        setEntries([]);
        setReadError(messageOf(failure));
      }
    })();
    return () => { stale = true; };
  }, [actions?.loadImportantInfo]); // eslint-disable-line react-hooks/exhaustive-deps

  const setValue = (name, value) => {
    setEntries((rows) => (rows ?? []).map((row) => (row.label === name ? { ...row, value } : row)));
  };

  const flashSaved = () => {
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 2500);
  };

  // The one-step add saves once: one request carrying the whole entry, the
  // editor's existing write seam, applied from the agent's next turn.
  const addEntry = async () => {
    const label = add.label.trim();
    const value = add.value.trim();
    if (!label || !value || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await actions.saveImportantInfo({ entries: [{ label, value }] });
      setEntries((result?.importantInfo?.entries ?? []).map((row) => ({ ...row })));
      setAdd({ label: "", value: "" });
      flashSaved();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  // Explicit per-entry removal — the member's editor alone removes entries
  // (the agent's audited tool adds and updates only; the server refuses
  // any other removal and lands its audit row). One request carrying the
  // label's name; the store drops it and applies live.
  const removeEntry = async (name) => {
    if (!name || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await actions.saveImportantInfo({ entries: [], removedLabels: [name] });
      setEntries((result?.importantInfo?.entries ?? []).map((row) => ({ ...row })));
      flashSaved();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await actions.saveImportantInfo({
        entries: (entries ?? []).map(({ label, value }) => ({ label, value })),
      });
      setEntries((result?.importantInfo?.entries ?? []).map((row) => ({ ...row })));
      flashSaved();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Paper elevation={0} sx={surface}>
      <Typography variant="h6" gutterBottom>Important info</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        What your agent keeps on file.
      </Typography>
      {readError && <Alert severity="warning" sx={{ mt: 1 }}>{readError}</Alert>}
      {(entries ?? []).length === 0 && !readError && (
        <Typography variant="body2" sx={{ color: "text.secondary", mt: 1 }}>
          Nothing is on file yet.
        </Typography>
      )}
      <Box component="form" onSubmit={save} data-testid="agent-important-info-editor">
        {(entries ?? []).map((row) => (
          <Stack key={row.label} direction="row" spacing={1} sx={{ mt: 1, alignItems: "flex-start" }}>
            <TextField
              fullWidth
              multiline
              minRows={2}
              label={row.label}
              value={row.value}
              onChange={(event) => setValue(row.label, event.target.value)}
            />
            <Button
              variant="outlined"
              onClick={() => removeEntry(row.label)}
              disabled={busy}
              sx={{ mt: 1, flexShrink: 0 }}
            >
              Remove
            </Button>
          </Stack>
        ))}
        <TextField
          size="small"
          fullWidth
          label="Label"
          value={add.label}
          onChange={(event) => setAdd((form) => ({ ...form, label: event.target.value }))}
          sx={{ mt: 1.5 }}
        />
        <TextField
          fullWidth
          multiline
          minRows={2}
          label="What to remember"
          value={add.value}
          onChange={(event) => setAdd((form) => ({ ...form, value: event.target.value }))}
          sx={{ mt: 1 }}
        />
        <Button
          variant="outlined"
          disabled={busy || !add.label.trim() || !add.value.trim()}
          onClick={addEntry}
          sx={{ mt: 1 }}
        >
          Add new important info entry
        </Button>
        <Button type="submit" variant="contained" disabled={busy} sx={{ mt: 1, ml: 1 }}>Save info</Button>
        {savedFlash && <Typography variant="body2" data-testid="important-info-saved" sx={{ color: "text.secondary", mt: 0.5 }}>
          Saved — your agent reads it from their very next exchange.
        </Typography>}
        {error && <Alert severity="warning" sx={{ mt: 1 }}>{error}</Alert>}
      </Box>
    </Paper>
  );
}

export function MemberAgentSettings({ actions, initial = null }) {
  const [agent, setAgent] = useState(initial?.agent ?? null);
  const [model, setModel] = useState(initial?.model ?? null);
  const [profiles, setProfiles] = useState(initial?.profiles ?? []);
  // PORCH-306: the member's own Lux state of record — the composed read of
  // record (GET /agent/me/lux) with its layer facts (`global`, `member`,
  // `self`), never an owner attribution (the member surface renders no
  // DID/name of the acting owner).
  const [lux, setLux] = useState(initial?.lux ?? null);
  const [luxBusy, setLuxBusy] = useState(false);
  const [luxError, setLuxError] = useState("");
  const [name, setName] = useState(initial?.agent?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const reload = async () => {
    try {
      const [agentRead, modelRead, profileRead] = await Promise.all([
        actions.loadMyAgent(),
        actions.loadMyModel(),
        actions.loadSelectableProfiles(),
      ]);
      const nextAgent = agentRead?.agent ?? null;
      setAgent(nextAgent);
      setName(nextAgent?.name ?? "");
      setModel(modelRead);
      setProfiles(Array.isArray(profileRead?.profiles) ? profileRead.profiles : []);
      // The Lux read carries its own inline slot — a hub that has not landed
      // the route refuses and renders its plain refusal there, never against
      // the rest of the member settings block.
      if (typeof actions?.loadMyLux === "function") {
        try {
          setLux(await actions.loadMyLux());
          setLuxError("");
        } catch (luxFailure) {
          setLuxError(messageOf(luxFailure));
        }
      }
      setError("");
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  useEffect(() => {
    if (typeof actions?.loadMyAgent === "function") void reload();
  }, [actions?.loadMyAgent]); // eslint-disable-line react-hooks/exhaustive-deps

  const rename = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await actions.renameMyAgent(name);
      const renamed = result?.agent ?? result;
      setAgent(renamed);
      setName(renamed?.name ?? name.trim());
      actions.onAgentNamed?.(renamed?.name ?? name.trim());
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };
  const choose = async (profileId) => {
    setBusy(true);
    setError("");
    try {
      await actions.chooseModel(profileId);
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  // PORCH-306: the member's own Lux write — the ONE /me/lux PUT; the
  // response's composed shape applies live (the layers re-render from it).
  const toggleMyLux = async (enabled) => {
    setLuxBusy(true);
    setLuxError("");
    try {
      setLux(await actions.setMyLux(enabled));
    } catch (failure) {
      setLuxError(messageOf(failure));
    } finally {
      setLuxBusy(false);
    }
  };

  // The composed state and its layer facts decide the block's wording and
  // the switch's posture: composed on → the switch is on and live; composed
  // off and closed ONLY by the member's own switch (self:false with both
  // owner layers on) → the switch is the way back on ("resume where you
  // left off"); composed off and closed by the owner chain (household off
  // or the member layer off) → the explained disabled state, the switch
  // shows off and stays disabled — never a control that pretends to exceed
  // the owner chain.
  const luxComposed = lux?.enabled === true;
  const luxOwnerClosed = Boolean(lux) && (lux.global === false || lux.member === false);
  const luxSelfClosed = Boolean(lux) && !luxComposed && !luxOwnerClosed;
  const luxSwitchReady = Boolean(lux) && !luxOwnerClosed && typeof actions?.setMyLux === "function";

  const modelCopy = model ? memberStateCopy(model) : null;
  return <Stack spacing={2}>
    {/* PORCH-306 (ac-3): the member's own Lux family block — the composed
        state in plain family language, the one self-toggle live from the
        /me/lux PUT, and the explained disabled posture when the owner chain
        holds the closure. */}
    <Paper elevation={0} sx={surface} data-testid="member-lux">
      <Typography variant="h6" gutterBottom>Lux</Typography>
      {luxError && <Alert severity="warning">{luxError}</Alert>}
      {!lux && !luxError && (
        <Typography color="text.secondary">The Lux state for your agent is not available right now.</Typography>
      )}
      {lux && (
        <Stack spacing={1}>
          <Typography variant="body2" color="text.secondary" data-testid="lux-me-state">
            {!luxComposed && lux.global === false
              ? "Lux is off for the household right now."
              : !luxComposed && lux.member === false
                ? "Lux is off for you right now — the household owner manages this."
                : luxComposed
                  ? "Lux is on for you."
                  : "Lux is off for you."}
          </Typography>
          {luxComposed && <Typography variant="body2" color="text.secondary" data-testid="lux-me-hint">
            Turning Lux off holds your agent's Lux for you alone — switch it back on and pick up where you left off.
          </Typography>}
          {luxSelfClosed && <Typography variant="body2" color="text.secondary" data-testid="lux-me-resume">
            You turned Lux off. Switch it back on and pick up where you left off.
          </Typography>}
          <FormControlLabel
            control={<Switch data-testid="lux-me-switch"
              checked={luxComposed}
              disabled={luxBusy || !luxSwitchReady}
              onChange={(_event, checked) => void toggleMyLux(checked)} />}
            label={luxComposed ? "On" : "Off"} />
        </Stack>
      )}
    </Paper>
    <Paper elevation={0} sx={surface}>
      <Typography variant="h6" gutterBottom>Agent</Typography>
      {modelCopy && <Alert severity={modelCopy.tone}>
        <Typography variant="body2">{modelCopy.line}</Typography>
        {modelCopy.reason && <Typography variant="body2">{modelCopy.reason}</Typography>}
      </Alert>}
      {error && <Alert severity="warning">{error}</Alert>}
      {agent
        ? <Box component="form" onSubmit={rename}>
          <TextField fullWidth label="Agent name" value={name} onChange={(event) => setName(event.target.value)} />
          <Button type="submit" variant="contained" disabled={busy || !name.trim() || name.trim() === agent.name} sx={{ mt: 1 }}>Save name</Button>
        </Box>
        : <Typography color="text.secondary">Name your agent in the conversation to make it yours.</Typography>}
      {agent && <UserProfileEditor agent={agent} busy={busy} setBusy={setBusy} error={error} setError={setError} onSaved={setAgent} actions={actions} />}
      {agent && <TimezoneController busy={busy} setBusy={setBusy} error={error} setError={setError} actions={actions} />}
      {memberModelChoiceVisible(profiles)
        ? <Box sx={{ mt: 2 }}>
          <Typography variant="subtitle2" gutterBottom>Model</Typography>
          {profiles.map((profile) => (
            <SelectableProfileRow key={profile.profileId}
              profile={profile}
              busy={busy}
              onChoose={choose} />
          ))}
        </Box>
        : profiles.length === 1
          ? <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            One model option is available: {profiles[0].name} — {providerClassLabel(profiles[0].providerClass)}.
          </Typography>
          : null}
    </Paper>
    {agent && <PersonalityEditor actions={actions} initial={initial?.personality} />}
    {agent && <ImportantInfoEditor actions={actions} initial={initial?.importantInfo} />}
  </Stack>;
}


/** PORCH-332's composed Inference page of record: the tab shell carrying
 * "Model profiles" (default) and "Providers" beneath the Inference header,
 * composing the new profile row anatomy and the providers tab over the
 * standing verticals — zero new stores, zero new write paths; every write
 * below rides its named existing family. */
export function AgentLLMScope({
  adminProfiles, adminEndpoints, connected, connectedOptions, connectConstraints,
  adminError, endpointsError, deleteEndpointError, deleteProfileError,
  connectedError, connectError, removeConnectedError, busy, conversionsPending,
  onOpenCreate, onEdit, onDeleteProfile, onFallback, onOpenConversions,
  onRefreshEndpoints, onOpenAdd, onEditEndpoint, onDeleteEndpoint,
  onConnect, onRemoveConnected, onRecheckConnected, onRediscoverConnected,
}) {
  const [tab, setTab] = useState("profiles");
  return (
    <>
      <Typography variant="h5" sx={{ fontWeight: 600 }}>Inference</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 1 }}>
        Connect providers and choose the models your hub can use.
      </Typography>
      <Tabs value={tab} onChange={(_, next) => setTab(next)} sx={{ mb: 1 }} data-testid="inference-tabs">
        <Tab value="profiles" label="Model profiles" data-testid="inference-tab-profiles" />
        <Tab value="providers" label="Providers" data-testid="inference-tab-providers" />
      </Tabs>
      {tab === "profiles" ? (
        <ProfilesAdmin
          profiles={adminProfiles ?? []}
          endpoints={adminEndpoints ?? []}
          error={adminError}
          busy={busy}
          deleteError={deleteProfileError}
          onOpenCreate={onOpenCreate}
          onDelete={onDeleteProfile}
          onEdit={onEdit}
          onFallback={onFallback}
          conversionsPending={conversionsPending}
          onOpenConversions={onOpenConversions}
        />
      ) : (
        <EndpointsAdmin
          endpoints={adminEndpoints ?? []}
          error={endpointsError}
          busy={busy}
          deleteError={deleteEndpointError}
          onRefresh={onRefreshEndpoints}
          onOpenAdd={onOpenAdd}
          onEdit={onEditEndpoint}
          onDelete={onDeleteEndpoint}
          connected={connected}
          connectOptions={connectedOptions}
          connectConstraints={connectConstraints}
          connectedError={connectedError}
          connectError={connectError}
          removeError={removeConnectedError}
          onConnect={onConnect}
          onRemoveConnected={onRemoveConnected}
          onRecheckConnected={onRecheckConnected}
          onRediscoverConnected={onRediscoverConnected}
        />
      )}
    </>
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
  // PORCH-332: the edit law's re-entry — the profile whose editor is open
  // (null = create); the wizard composes both from ONE flow.
  const [editingProfile, setEditingProfile] = useState(null);
  const [createError, setCreateError] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [assignError, setAssignError] = useState("");
  const [roster, setRoster] = useState(null);
  const [rosterError, setRosterError] = useState("");
  // PORCH-306: the roster payload's top-level `global` field — the owner's
  // whole-household Lux toggle state the settings item renders at the top.
  const [householdLux, setHouseholdLux] = useState(null);
  // PORCH-333: the redesign's owned state — the household strip's two
  // type-default reads (the personal-agent default and the hub admin
  // profile, both riding the ONE assignment read), the open member side
  // panel, and the your-agent row's change-model picker.
  const [hubAdminTypeState, setHubAdminTypeState] = useState(null);
  const [panelMember, setPanelMember] = useState(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [pendingModelName, setPendingModelName] = useState(null);
  const [migrationErrors, setMigrationErrors] = useState({});
  // PORCH-258: the open migration view — the roster row whose full status
  // of record is on screen.
  const [viewRow, setViewRow] = useState(null);
  // PORCH-264: the migration wizard — the roster row whose staged import
  // walk (choose and name, upload and detect, map, analyze and land) is on
  // screen. The wizard drives the ONE existing import run.
  const [wizardRow, setWizardRow] = useState(null);
  // PORCH-274: the workspace governance columns ride the merged roster
  // projection (GET /agent/roster); the quotas and grant states below ride
  // the ONE quota write and the ONE grant flip, their errors landing in
  // the roster's inline error slot.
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
  // PORCH-281: the per-profile fallback-set editor — one open target at a
  // time; the hub's refusal (existence, duplicate, self-reference, loop)
  // renders verbatim inside the editor, fail closed.
  const [fallbackTarget, setFallbackTarget] = useState(null);
  const [fallbackError, setFallbackError] = useState("");
  // PORCH-305: the fallback-conversion review — the pending proposal read
  // (the review affordance appears only while a stored backup set still
  // carries the retired profile-reference shape) and the applied review;
  // the hub's refusal renders verbatim inside the dialog.
  const [conversionsPending, setConversionsPending] = useState(false);
  const [conversionRows, setConversionRows] = useState([]);
  const [conversionOpen, setConversionOpen] = useState(false);
  const [conversionError, setConversionError] = useState("");
  // PORCH-305: the connected providers — the honest rows with the hub's
  // verbatim reasons and contract flags, the connect (the hub's authorize
  // URL opens in a new tab and completion re-reads), and the guarded
  // removal. Each refusal lands in its own slot and renders verbatim.
  // PORCH-311: the hub's read also carries the connect OPTIONS of record
  // and each option's plain-language redirect constraint — the rendered
  // surface invents nothing (the hidden-sweep passes hub-side).
  const [connected, setConnected] = useState(null);
  const [connectedOptions, setConnectedOptions] = useState([]);
  const [connectConstraints, setConnectConstraints] = useState({});
  const [connectedError, setConnectedError] = useState("");
  const [connectError, setConnectError] = useState("");
  const [removeConnectedError, setRemoveConnectedError] = useState("");

  const reloadMember = async () => {
    setMemberError("");
    try {
      setModel(await actions.loadMyModel());
    } catch (failure) {
      setModel(null);
      setMemberError(messageOf(failure));
    }
  };
  const reloadRoster = async () => {
    if (typeof actions?.loadAgentRoster !== "function") return;
    setRosterError("");
    try {
      const listed = await actions.loadAgentRoster();
      setRoster(Array.isArray(listed?.rows) ? listed.rows : []);
      // PORCH-306: the payload's top-level family Lux state rides the one
      // read of record (the merged roster projection's `global` field).
      setHouseholdLux(listed?.global ?? null);
    } catch (failure) {
      setRoster(null);
      setHouseholdLux(null);
      setRosterError(messageOf(failure));
    }
  };

  // PORCH-333: the per-member quota, grant, and lux writes moved to the
  // member side panel's per-operation save loop (below) — the same ONE
  // wire paths, composed once with the loop's single re-read.

  // PORCH-306: the Lux writes of record, riding their own verticals from
  // the settings item — the owner's whole-household toggle; the roster
  // read re-renders the landed state (the attribution line names the
  // acting owner).
  const setHouseholdLuxToggle = async (enabled) => {
    setAdminBusy(true);
    setRosterError("");
    try {
      await actions.setLuxGlobal(enabled);
      await reloadRoster();
    } catch (failure) {
      setRosterError(messageOf(failure));
      await reloadRoster();
    } finally {
      setAdminBusy(false);
    }
  };

  // PORCH-306: the roster surface's live seam — the hub's `lux.changed`
  // fan-out (the owner toggled the household or a member's Lux) rides the
  // SAME app-scope roster stream as the migration envelopes; this
  // subscriber reloads the rows of record on it, event-triggered — never
  // a poll cadence, never a refresh instruction. The migration envelopes
  // keep riding the wizard's own subscription.
  // PORCH-329: the SAME stream carries the connect completion's
  // `connected-provider.completed` fan-out — the open connect surface
  // re-renders the connection row and the model candidacy from live hub
  // state (the reload reads the list of record), no manual refresh, no
  // navigation, no page load, no polling; the authorize tab is never the
  // state's only observer.
  useEffect(() => {
    if (typeof actions?.subscribeRoster !== "function") return undefined;
    return actions.subscribeRoster({
      onEvent: (envelope) => {
        if (envelope?.type === "lux.changed") void reloadRoster();
        // The completion's re-read covers BOTH surfaces: the connection row
        // (the connected list) and the provider's model candidacy (the
        // endpoint read that fills the Edit dialog and the profile picker).
        else if (envelope?.type === "connected-provider.completed") { void reloadConnected(); void reloadEndpoints(); }
      },
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps — one mount pass

  // PORCH-329 ac-3: the restored-from-cache re-compose — a bfcache restore
  // (back navigation, tab restore) resumes the page with its in-memory
  // row state, which can predate hub facts that changed while the page
  // slept; the resume re-reads the live list of record BEFORE the surface
  // presents any row as truth. The standing subscriptions were torn down
  // while parked, so this re-read is the restore's one truth pass (never
  // presenting a stale row until the next event).
  useEffect(() => {
    const onShow = (event) => {
      if (!event?.persisted) return;
      void reloadConnected();
      void reloadEndpoints();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps — one mount pass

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
        const [all, typed, adminTyped] = await Promise.all([
          actions.loadAssignments(),
          actions.loadAssignments({ agentType: "household-member" }),
          actions.loadAssignments({ agentType: "hub-admin" }),
        ]);
        if (stale) return;
        setAssignments(Array.isArray(all?.rows) ? all.rows : []);
        setTypeState(typed ?? null);
        // PORCH-333: the strip's hub-admin control rides the same read.
        setHubAdminTypeState(adminTyped ?? null);
      } catch (failure) {
        if (!stale) {
          setAssignments(null);
          setTypeState(null);
          setHubAdminTypeState(null);
          setAssignmentsError(messageOf(failure));
        }
      }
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
      if (!stale) void reloadRoster();
      // PORCH-305: the connected providers read — a hub that has not landed
      // the route refuses; the refusal renders in the section's error slot
      // and the section ships regardless (the honest state, never a guess).
      if (typeof actions?.loadConnectedProviders === "function") {
        setConnectedError("");
        try {
          const listed = await actions.loadConnectedProviders();
          if (stale) return;
          setConnected(Array.isArray(listed?.providers) ? listed.providers : Array.isArray(listed?.rows) ? listed.rows : []);
          setConnectedOptions(Array.isArray(listed?.options) ? listed.options : []);
          setConnectConstraints(listed?.constraints && typeof listed.constraints === "object" ? listed.constraints : {});
        } catch (failure) {
          if (!stale) {
            setConnected(null);
            setConnectedError(messageOf(failure));
          }
        }
      }
      // PORCH-305: the conversion proposal read — the review affordance
      // appears only while a stored backup set still carries the retired
      // profile-reference shape; a refused read simply shows nothing pending.
      if (typeof actions?.loadFallbackConversions === "function") {
        try {
          const preview = await actions.loadFallbackConversions();
          if (stale) return;
          setConversionRows(Array.isArray(preview?.rows) ? preview.rows : []);
          setConversionsPending(Boolean(preview?.pending));
        } catch {
          if (!stale) setConversionsPending(false);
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
      // PORCH-333: the your-agent row states what applies on the next turn
      // the moment the write lands; the "running" verdict waits for the
      // hub's own confirming report (never rendered before).
      setPendingModelName((Array.isArray(profiles) ? profiles : []).find((profile) => profile.profileId === profileId)?.name ?? null);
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
      const [all, typed, adminTyped] = await Promise.all([
        actions.loadAssignments(),
        actions.loadAssignments({ agentType: "household-member" }),
        actions.loadAssignments({ agentType: "hub-admin" }),
      ]);
      setAssignments(Array.isArray(all?.rows) ? all.rows : []);
      setTypeState(typed ?? null);
      setHubAdminTypeState(adminTyped ?? null);
      // PORCH-333: a strip assignment change re-renders the roster's
      // effective-profile columns from the one roster read.
      await reloadRoster();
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

  // PORCH-332: the edit law's save — the profile's stored editable fields
  // ride the update verb inside the define/edit write family (audited
  // from→to hub-side, published live); the hub's refusal renders verbatim
  // in the editor, which stays open.
  const update = async (draft) => {
    setCreateError("");
    setAdminBusy(true);
    try {
      await actions.updateProfile(draft.profileId, draft);
      await reloadAdmin();
      return true;
    } catch (failure) {
      setCreateError(messageOf(failure));
      await reloadAdmin();
      return false;
    } finally {
      setAdminBusy(false);
    }
  };

  // PORCH-209's vision declaration flip and the availability flip now ride
  // the composed editor's single update write (the edit law); their audited
  // server verbs stay standing write-family API.

  // PORCH-281: the per-profile fallback-set save — the ordered backup set of
  // record through the fallback-set write. The list refreshes after the
  // write so the define dialog's candidates (and the row's stored count)
  // stay current; the hub's refusal (profile existence, duplicate entries,
  // self-reference, a cross-profile loop) renders verbatim in the editor,
  // which stays open on a refused save.
  const saveFallbackSet = async (profile, entries) => {
    setAdminBusy(true);
    try {
      await actions.setProfileFallback(profile._id, entries);
      await reloadAdmin();
      return true;
    } catch (failure) {
      setFallbackError(messageOf(failure));
      return false;
    } finally {
      setAdminBusy(false);
    }
  };

  // PORCH-305: the connected-provider acts — connect (returns the hub's
  // authorize URL; the surface opens the new tab and names the
  // finish-in-your-browser state; the list re-reads the state the hub
  // resolved), the guarded removal (the refusal names the referencing
  // profiles verbatim, fail closed), and the honest re-read. Every refusal
  // lands in its own slot and renders verbatim.
  const reloadConnected = async () => {
    if (typeof actions?.loadConnectedProviders !== "function") return;
    setAdminBusy(true);
    try {
      const listed = await actions.loadConnectedProviders();
      setConnected(Array.isArray(listed?.providers) ? listed.providers : Array.isArray(listed?.rows) ? listed.rows : []);
      setConnectedOptions(Array.isArray(listed?.options) ? listed.options : []);
      setConnectConstraints(listed?.constraints && typeof listed.constraints === "object" ? listed.constraints : {});
      setConnectedError("");
    } catch (failure) {
      setConnected(null);
      setConnectedError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  const connectProviderRow = async (params) => {
    setConnectError("");
    try {
      const result = await actions.connectProvider(params?.provider ?? params, params?.clientId ?? undefined);
      await reloadConnected();
      return result;
    } catch (failure) {
      setConnectError(messageOf(failure));
      await reloadConnected();
      return null;
    }
  };

  // PORCH-326: the connected provider's model-discovery re-run — the retry
  // affordance behind the endpoint row's named state. The row re-reads
  // endpoint + connected state after the run, so exactly what the provider's
  // listing answered renders (models, listed stamp, or the verbatim refusal
  // in the section's error slot); the stored ids the run refused to replace
  // stay visible.
  const rediscoverConnectedRow = async (row) => {
    setAdminBusy(true);
    try {
      if (typeof actions?.rediscoverProviderModels === "function") {
        await actions.rediscoverProviderModels(row?.provider);
      }
    } catch (failure) {
      // The hub's plain-language refusal renders verbatim in the endpoint
      // section's error slot, beside the state row it names.
      setEndpointsError(messageOf(failure));
    }
    await reloadEndpoints();
    await reloadConnected();
  };

  const removeConnectedRow = async (row) => {
    setAdminBusy(true);
    setRemoveConnectedError("");
    try {
      await actions.removeConnectedProvider(row?.provider);
      await reloadConnected();
      return true;
    } catch (failure) {
      setRemoveConnectedError(messageOf(failure));
      return false;
    } finally {
      setAdminBusy(false);
    }
  };

  // PORCH-305: the conversion apply — ONLY the admin-reviewed rows land
  // (each audited hub-side); the proposal re-reads so the rows, the pending
  // affordance, and the profile rows' stored counts stay current; a refused
  // apply keeps the dialog open and the hub's verbatim refusal renders.
  const applyConversions = async (table) => {
    setConversionError("");
    setAdminBusy(true);
    try {
      await actions.applyFallbackConversions(table);
      await reloadAdmin();
      const preview = await actions.loadFallbackConversions();
      setConversionRows(Array.isArray(preview?.rows) ? preview.rows : []);
      setConversionsPending(Boolean(preview?.pending));
      return true;
    } catch (failure) {
      setConversionError(messageOf(failure));
      return false;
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
  const createRosterAgent = async (row, name) => {
    setAdminBusy(true);
    setRosterError("");
    try {
      await actions.createRosterAgent(row.memberId, name);
      await reloadRoster();
    } catch (failure) {
      setRosterError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  const renameRosterAgent = async (row, name) => {
    setAdminBusy(true);
    setRosterError("");
    try {
      await actions.renameRosterAgent(row.memberId, name);
      await reloadRoster();
    } catch (failure) {
      setRosterError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  // PORCH-283: the owner context-control writes — the budget number and
  // the per-part caps-table numbers only (no member context content ever
  // rides these paths); each write lands audited owner-scoped and applies
  // from the profile's next turn.
  const setRosterContextBudget = async (row, budget) => {
    setAdminBusy(true);
    setRosterError("");
    try {
      await actions.setRosterContextBudget(row.memberId, budget);
      await reloadRoster();
    } catch (failure) {
      setRosterError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  const setRosterContextAllotments = async (row, allotments) => {
    setAdminBusy(true);
    setRosterError("");
    try {
      await actions.setRosterContextAllotments(row.memberId, allotments);
      await reloadRoster();
    } catch (failure) {
      setRosterError(messageOf(failure));
    } finally {
      setAdminBusy(false);
    }
  };

  // PORCH-333: the household strip's type-default controls — Change
  // assigns through the ONE profile-assignments write (replace semantics
  // hub-side); Clear rides the standing revoke. Both reload the strip's
  // reads and the roster (reloadAdmin re-reads everything of record).
  const changeTypeAssignment = async (agentType, profileId) => {
    await assign({ agentType }, profileId);
  };
  const clearTypeAssignment = async (agentType) => {
    const state = agentType === "hub-admin" ? hubAdminTypeState : typeState;
    const assignmentId = state?.assignment?._id
      ?? (Array.isArray(assignments) ? assignments.find((row) => row.target?.agentType === agentType)?._id : null);
    if (!assignmentId) return;
    await revoke({ _id: assignmentId });
  };

  // PORCH-333: the member side panel's per-operation save loop — the
  // panel's drafts ride this ONE composition: each changed setting writes
  // through the hub's existing operation, sequentially; results come back
  // grouped, each failure named with its reason. One roster re-read lands
  // all of the saved writes.
  const saveMemberPanel = async (row, ops) => {
    const results = [];
    setAdminBusy(true);
    setRosterError("");
    try {
      for (const op of ops) {
        try {
          await op.run();
          results.push({ id: op.id, label: op.label, status: "saved" });
        } catch (failure) {
          results.push({ id: op.id, label: op.label, status: "failed", reason: messageOf(failure) });
        }
      }
      await reloadRoster();
    } finally {
      setAdminBusy(false);
    }
    return results;
  };

  const migrateRosterAgent = async (row, file, { rethrow = false } = {}) => {
    setAdminBusy(true);
    setRosterError("");
    setMigrationErrors((current) => ({ ...current, [row.memberId]: null }));
    try {
      await actions.migrateRosterAgent(row.memberId, file);
      await reloadRoster();
    } catch (failure) {
      const message = failure?.code === "E_HUB_UNREACHABLE"
        ? "The hub connection dropped during migration. Nothing was confirmed as imported."
        : failure?.status === 413 || failure?.code === "E_MIGRATION_UPLOAD_TOO_LARGE"
          // PORCH-298: the hub's earned over-cap refusal IS the copy of record
          // (the cap's number named, nothing was imported, hub-side
          // configurable) — it renders verbatim. The terse line only covers a
          // hub that answered without its earned body, and it never carries
          // owner-slimming advice.
          ? typeof failure?.message === "string" && failure.message
            ? failure.message
            : "This workspace zip is over the hub's upload limit. Nothing was imported."
          : messageOf(failure);
      setMigrationErrors((current) => ({ ...current, [row.memberId]: message }));
      await reloadRoster();
      // PORCH-258: the migration view rethrows the refusal it caught so the
      // verdict renders beside its resolution path inside the view.
      if (rethrow) throw failure;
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
  // PORCH-336: PORCH-333's myDid filter retires with the Members-list
  // flip; the projection's rows (the owner's row included) render whole.
  // PORCH-333: the open side panel re-reads its row on every roster
  // reload, so the panel's landed values (and the footer's results)
  // render from the hub's current state.
  useEffect(() => {
    if (!panelMember) return;
    const fresh = (roster ?? []).find((row) => row.memberId === panelMember.memberId);
    if (fresh && fresh !== panelMember) setPanelMember(fresh);
  }, [roster]); // eslint-disable-line react-hooks/exhaustive-deps
  const agentsScope = scope === "all" || scope === "agents";
  const llmScope = scope === "all" || scope === "llm";
  return (
    <Box sx={{ pb: 4 }}>
      {agentsScope && (
        <>
          {/* PORCH-333: the redesigned owner Agents page — the household
              strip, the searchable member roster, and the your-agent row;
              per-member edits live in the side panel. Zero new stores,
              writes, or parallel control paths: every control below is a
              rendering of the standing verticals. */}
          <HouseholdStrip
            luxGlobal={householdLux}
            memberDefault={typeState}
            adminDefault={hubAdminTypeState}
            profiles={adminProfiles ?? []}
            busy={adminBusy}
            error={assignError}
            onSetLuxGlobal={(enabled) => void setHouseholdLuxToggle(enabled)}
            onChangeType={(agentType, profileId) => void changeTypeAssignment(agentType, profileId)}
            onClearType={(agentType) => void clearTypeAssignment(agentType)}
          />
          {memberError && <Alert severity="warning" sx={{ mb: 1.5 }}>{memberError}</Alert>}
          {/* PORCH-336 (the Jan 1, 2027 Members-list flip of record): the
              acting owner renders as one Members row like every other
              member — the same projection row, the same side panel, the
              same per-member write family keyed to his own identity; no
              second owner-only seam exists. The superseded exclusion
              (PORCH-333's "never duplicated" reading) stands as shipped
              history on the shipped page. */}
          <MemberRoster
            rows={roster ?? []}
            error={rosterError}
            busy={adminBusy}
            onRefresh={reloadRoster}
            onOpenMember={(row) => setPanelMember(row)}
          />
          <YourAgentRow
            agentName={model?.agent?.name ?? null}
            model={model}
            pendingModelName={pendingModelName}
            busy={chooseBusy}
            onChangeModel={() => setModelPickerOpen(true)}
          />
          {/* PORCH-258: the migration view — opened from the side panel's
              Workspace migration section; the retry affordance and the
              class-by-class resolution ride the view. */}
          <MigrationViewDialog
            row={viewRow}
            loadRows={typeof actions?.loadMigrationRows === "function" ? actions.loadMigrationRows : null}
            busy={adminBusy}
            onClose={() => setViewRow(null)}
            onRetry={migrateRosterAgent}
          />
          {/* PORCH-264: the migration wizard — the side panel's migration
              section opens the staged walk of the ONE existing import run;
              the naming step rides the shipped owner rename seam, the live
              phase states apply from the import's own stage envelopes
              through the roster stream subscription (no polling), and the
              already-migrated refusal renders read-only with the prior
              landing. */}
          <MigrationWizardDialog
            row={wizardRow}
            busy={adminBusy}
            onClose={() => setWizardRow(null)}
            onRename={renameRosterAgent}
            onPickZip={(row, file) => migrateRosterAgent(row, file, { rethrow: true })}
            loadRows={typeof actions?.loadMigrationRows === "function" ? actions.loadMigrationRows : null}
            subscribeRoster={typeof actions?.subscribeRoster === "function" ? actions.subscribeRoster : null}
            onViewMigration={(row) => setViewRow(row)}
          />
          {/* PORCH-333: the member side panel — one per-open-member mount
              (the key keeps the draft state per member); the save loop
              rides saveMemberPanel. */}
          {panelMember && (
            <MemberSidePanel
              key={panelMember.memberId}
              member={panelMember}
              profiles={adminProfiles ?? []}
              ownAssignment={(assignments ?? []).find((row) => row.target?.memberId === panelMember.memberId) ?? null}
              householdDefaultName={typeState?.state === "assigned" ? typeState.profile?.name ?? null : null}
              busy={adminBusy}
              onClose={() => setPanelMember(null)}
              onSave={(ops) => saveMemberPanel(panelMember, ops)}
              onRename={renameRosterAgent}
              onCreate={createRosterAgent}
              onAssign={(row, profileId) => actions.assignProfile({ memberId: row.memberId }, profileId)}
              onClearOverride={(row) => {
                const own = (assignments ?? []).find((assignment) => assignment.target?.memberId === row.memberId);
                if (!own) return Promise.resolve();
                return actions.revokeAssignment(own._id);
              }}
              onSetLux={(row, enabled) => actions.setLuxMember(row.memberId, enabled)}
              onSetQuota={(row, quotaBytes) => actions.setWorkspaceQuota(row.memberId, quotaBytes)}
              onSetLocalNetwork={(row, granted) => actions.setLocalNetworkGrant(row.memberId, granted)}
              onSetContextBudget={(row, budget) => void setRosterContextBudget(row, budget)}
              onSetContextAllotments={(row, allotments) => void setRosterContextAllotments(row, allotments)}
              onOpenWizard={(row) => setWizardRow(row)}
              onOpenMigrationView={(row) => setViewRow(row)}
            />
          )}
          {/* PORCH-333: the member-facing change-model dialog — the only
              profiles listed are those the hub's projection lets the
              signed-in owner use; the save rides the owner's existing
              profile-assignment seam (the self-assignment POST). */}
          <ChangeModelDialog
            open={modelPickerOpen}
            profiles={profiles ?? []}
            busy={chooseBusy}
            error={chooseError}
            onClose={() => setModelPickerOpen(false)}
            onUse={async (profileId) => {
              const ok = await choose(profileId);
              if (ok) setModelPickerOpen(false);
            }}
          />
        </>
      )}
      {llmScope && (
        <AgentLLMScope
          adminProfiles={adminProfiles}
          adminEndpoints={adminEndpoints}
          connected={connected}
          connectedOptions={connectedOptions}
          connectConstraints={connectConstraints}
          adminError={adminError}
          endpointsError={endpointsError}
          deleteEndpointError={deleteEndpointError}
          deleteProfileError={deleteProfileError}
          connectedError={connectedError}
          connectError={connectError}
          removeConnectedError={removeConnectedError}
          busy={adminBusy}
          conversionsPending={conversionsPending}
          onOpenCreate={() => { setCreateError(""); setDeleteProfileError(""); setEditingProfile(null); setCreateOpen(true); }}
          onEdit={(profile) => { setCreateError(""); setDeleteProfileError(""); setEditingProfile(profile); setCreateOpen(true); }}
          onDeleteProfile={deleteProfileRow}
          onFallback={(profile) => { setFallbackError(""); setFallbackTarget(profile); }}
          onOpenConversions={() => { setConversionError(""); setConversionOpen(true); }}
          onRefreshEndpoints={reloadEndpoints}
          onOpenAdd={() => { setDeleteEndpointError(""); setAddEndpointOpen(true); }}
          onEditEndpoint={(endpoint) => setEditEndpointTarget(endpoint)}
          onDeleteEndpoint={deleteEndpointRow}
          onConnect={connectProviderRow}
          onRemoveConnected={removeConnectedRow}
          onRecheckConnected={reloadConnected}
          onRediscoverConnected={rediscoverConnectedRow}
        />
      )}
      <CreateProfileDialog
        open={createOpen}
        busy={adminBusy}
        error={createError}
        onClose={() => { setCreateOpen(false); setEditingProfile(null); }}
        onSubmit={define}
        onUpdate={typeof actions?.updateProfile === "function" ? update : null}
        editingProfile={editingProfile}
        endpoints={adminEndpoints ?? []}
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
      <FallbackSetDialog
        open={fallbackTarget !== null}
        profile={fallbackTarget}
        endpoints={adminEndpoints ?? []}
        busy={adminBusy}
        error={fallbackError}
        loadDiscovery={actions?.loadDiscovery ?? (() => Promise.resolve({ candidates: [], unreachable: [], at: null }))}
        confirmDiscoveryEndpoint={actions?.confirmDiscoveryEndpoint ?? (async () => null)}
        onClose={() => { setFallbackTarget(null); setFallbackError(""); }}
        onSave={(entries) => saveFallbackSet(fallbackTarget, entries)}
      />
      {/* PORCH-305: the fallback-conversion review — opened from the
          profiles card's affordance while the retired profile-reference
          shape is still stored; the apply lands ONLY the reviewed rows. */}
      <FallbackConversionDialog
        open={conversionOpen}
        rows={conversionRows}
        busy={adminBusy}
        error={conversionError}
        onClose={() => { setConversionOpen(false); setConversionError(""); }}
        onApply={applyConversions}
      />
    </Box>
  );
}

export default Agent;
