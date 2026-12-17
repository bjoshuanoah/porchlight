// PORCH-203: the Home tab's Automations surface of record — the ONE jobs
// engine's rules for the selected house (modules/jobs; rules ARE the
// engine's job documents, so every ride mirrors the member jobs drawer
// PORCH-194/202 rebuilt on the compact list contract): two lines per rule
// (line 1 the short, friendly display title; line 2 the engine's own
// schedule readback or the trigger's plain-language descriptor with the
// row's own state — "· Paused"), row select expands the details (schedule /
// trigger, what it does, who hears about it, and the run history with the
// engine's own verdicts), and Pause, Resume, and Delete live in the row's
// overflow menu. The builder is a dialog (the drawer's create editor
// shape): a trigger paired with an action, and the delivery switches.
//
// A visit grant renders the section without any mutation affordance — the
// hub's owner gate refuses a visitor's open and mutation with its own
// plain copy, which renders verbatim.
//
// Live updates ride the jobs:subscribe stream through the app's actions
// seam (the ONE app-scope stream the drawer subscribes — no view opens a
// socket, and no surface duplicates the transport's re-arm law). Rule
// envelopes merge in place; run envelopes land with a live read. Pure
// copies ride automations-model.js; the wire rides home-actions.js.
import React, { useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControl, FormControlLabel, IconButton, InputLabel, ListItemIcon,
  ListItemText, Menu, MenuItem, Select, Stack, Switch, TextField, Typography,
} from "@mui/material";
import AddOutlined from "@mui/icons-material/AddOutlined";
import BoltOutlined from "@mui/icons-material/BoltOutlined";
import ChevronRightOutlined from "@mui/icons-material/ChevronRightOutlined";
import MoreVertOutlined from "@mui/icons-material/MoreVertOutlined";
import PauseOutlined from "@mui/icons-material/PauseOutlined";
import PlayArrowOutlined from "@mui/icons-material/PlayArrowOutlined";
import DeleteOutlineOutlined from "@mui/icons-material/DeleteOutlineOutlined";
// The schedules and rows share the drawer's rendering discipline; the
// browser timezone is the schedule's zone of record (the same creation seam).
import { browserTimezone, nextRunCopy } from "./agent-jobs.js";
import {
  CONDITION_OPS, CONTROL_COMMANDS, RECOGNITION_CLASSES, actionCopy, automationRulesFromRead,
  automationsIsEmpty, buildRuleBody, deliveryCopy, deliveryFailureCopy, ruleDraftRefusal, ruleWhenCopy, runOutcomeCopy,
  runsFromRead, rulesAfterEnvelope, triggerCopy,
} from "./automations-model.js";
import { relativeTime } from "./time.js";
// The notifications switch's recipients ride the shared add-user picker —
// the same picker every other recipient surface on this app collects with
// (no DID field anywhere on the surface).
import { AddUserPicker, ChannelDestinationPicker } from "./picker.jsx";
// PORCH-243: the notify switch's configuring-member default rides the ONE
// seed helper the jobs drawer's DeliveryEditor rides.
import { notifySwitchDraft } from "./jobs-editor-model.js";

const messageOf = (error) => error?.message || "That did not work. Please try again.";

// The drawer's helpers of record, cloned against the section shapes they
// mirror (SectionHeader/EmptyLine stay home.jsx's own — they are file-local).
function SectionHeader({ title, action }) {
  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mt: 4, mb: 1.5 }}>
      <Typography variant="h6">{title}</Typography>
      {action}
    </Stack>
  );
}

function EmptyLine({ children, ...props }) {
  return (
    <Typography variant="body2" sx={{ color: "text.secondary", py: 0.75 }} {...props}>
      {children}
    </Typography>
  );
}

const RESTING_DRAFT = () => ({
  kind: "scheduled",
  title: "",
  instructions: "",
  // The schedule the hub reads, plain-language; the browser's own zone rides
  // the creation (the drawer's timezone seam).
  schedule: "daily at 23:00",
  timezone: browserTimezone(),
  triggerKind: "recognition",
  triggerClass: "vehicle",
  cameraRefs: [],
  stateDeviceId: "",
  stateAttribute: "on",
  stateConditionEnabled: false,
  stateConditionOp: "eq",
  stateConditionValue: "true",
  action: "reminder",
  reminderMessage: "",
  controlDeviceId: "",
  controlCapability: "",
  controlCommand: "turn_on",
  notifyEnabled: false,
  notifyRecipients: [],
  notifyNames: [],
  channelEnabled: false,
  channelDestination: "timeline",
  channelGroupId: "",
  channelConversationId: "",
});

/** One rule row: the compact two lines, row select expanding the details
 * (schedule/trigger, what it does, delivery, and the run history), and the
 * overflow menu carrying pause/resume/delete — the menu never renders for a
 * visit grant (the hub refuses the writes; the affordance hides to match). */
export function RuleRow({ row, busy = null, resolvers = {}, expanded = false, runs = null, onExpand = null, onToggle = null, onDelete = null }) {
  const [menuAnchor, setMenuAnchor] = useState(null);
  const actionBusy = busy === row.jobId;
  return (
    <Box data-testid="automations-row" sx={{ py: "8px", borderBottom: "1px solid", borderColor: "divider", minWidth: 0 }}>
      <Stack direction="row" spacing={0.5} alignItems="flex-start" sx={{ minWidth: 0 }}>
        <Box
          data-testid="automations-row-select"
          role="button"
          tabIndex={0}
          aria-label={(expanded ? "Hide" : "Show") + " details for " + (row.title || "this rule")}
          sx={{ flex: 1, minWidth: 0, cursor: "pointer", py: "2px", "&:hover": { bgcolor: "action.hover" }, borderRadius: 1 }}
          onClick={() => onExpand?.()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onExpand?.();
            }
          }}
        >
          <Typography variant="body2" sx={{ fontWeight: 600, color: row.active ? "text.primary" : "text.secondary" }} data-testid="automations-row-title">
            {row.title}
          </Typography>
          <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="automations-row-when">
            {ruleWhenCopy(row, resolvers)}
          </Typography>
        </Box>
        {typeof onToggle === "function" && (
          <IconButton
            size="small"
            data-testid="automations-row-menu"
            aria-label="Automation actions"
            sx={{ flexShrink: 0 }}
            disabled={actionBusy}
            onClick={(event) => setMenuAnchor(event.currentTarget)}
          >
            <MoreVertOutlined fontSize="small" />
          </IconButton>
        )}
        <ChevronRightOutlined
          data-testid="automations-row-chevron"
          fontSize="small"
          sx={{ flexShrink: 0, mt: "6px", color: "text.disabled", transform: expanded ? "rotate(90deg)" : "none", transition: "transform 150ms" }}
        />
        <Menu
          anchorEl={menuAnchor}
          open={Boolean(menuAnchor)}
          onClose={() => setMenuAnchor(null)}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
          transformOrigin={{ vertical: "top", horizontal: "right" }}
        >
          {row.active ? (
            <MenuItem
              data-testid="automations-row-pause"
              disabled={actionBusy}
              onClick={() => { setMenuAnchor(null); onToggle?.(row); }}
            >
              <ListItemIcon><PauseOutlined fontSize="small" /></ListItemIcon>
              <ListItemText>Pause</ListItemText>
            </MenuItem>
          ) : (
            <MenuItem
              data-testid="automations-row-resume"
              disabled={actionBusy}
              onClick={() => { setMenuAnchor(null); onToggle?.(row); }}
            >
              <ListItemIcon><PlayArrowOutlined fontSize="small" /></ListItemIcon>
              <ListItemText>Resume</ListItemText>
            </MenuItem>
          )}
          <MenuItem
            data-testid="automations-row-delete"
            disabled={actionBusy}
            onClick={() => { setMenuAnchor(null); if (window.confirm("Delete this automation rule? This cannot be undone.")) onDelete?.(row.jobId); }}
          >
            <ListItemIcon><DeleteOutlineOutlined fontSize="small" /></ListItemIcon>
            <ListItemText>Delete</ListItemText>
          </MenuItem>
        </Menu>
      </Stack>
      {expanded && (
        <Stack spacing={0.5} sx={{ mt: 1, pl: 1, borderLeft: "2px solid", borderColor: "divider" }} data-testid="automations-row-details">
          {row.kind === "scheduled" ? (
            <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="automations-row-next">
              {row.active && !row.consumedAt ? "Next: " : ""}{nextRunCopy(row)}
            </Typography>
          ) : (
            <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="automations-row-trigger">
              {triggerCopy(row.trigger, resolvers)}
            </Typography>
          )}
          <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="automations-row-action">
            {actionCopy(row, resolvers)}
          </Typography>
          {deliveryCopy(row) && (
            <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="automations-row-delivery">
              {deliveryCopy(row)}
            </Typography>
          )}
          <Box data-testid="automations-row-runs" sx={{ mt: 0.5 }}>
            <Typography variant="caption" sx={{ display: "block", color: "text.secondary", fontWeight: 600 }}>Run history</Typography>
            {runs?.loading && (
              <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 0.5 }} data-testid="automations-run-loading">
                <CircularProgress size={14} />
                <Typography variant="caption" sx={{ color: "text.secondary" }}>Reading the run history…</Typography>
              </Stack>
            )}
            {!runs?.loading && runs?.error && <Alert severity="warning" sx={{ borderRadius: 0 }} data-testid="automations-run-error">{runs.error}</Alert>}
            {!runs?.loading && !runs?.error && (runs?.rows ?? []).length === 0 && (
              <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="automations-run-empty">
                It has not run yet.
              </Typography>
            )}
            {(runs?.rows ?? []).map((run) => (
              <Stack key={run.runId} direction="row" spacing={1} alignItems="baseline" sx={{ py: "2px", minWidth: 0 }} data-testid="automations-run">
                <Typography variant="caption" sx={{ fontWeight: 600, minWidth: 92, flexShrink: 0 }} data-testid="automations-run-outcome">
                  {runOutcomeCopy(run.outcome) ?? "Not settled yet"}
                </Typography>
                <Typography variant="caption" sx={{ color: "text.secondary", flexShrink: 0 }} data-testid="automations-run-fired">
                  {run.firedAt ? relativeTime(run.firedAt) : "—"}
                </Typography>
                <Typography variant="caption" sx={{ color: "text.muted", whiteSpace: "pre-wrap", wordBreak: "break-word" }} data-testid="automations-run-log">
                  {run.log || "No note from this run."}
                </Typography>
                {/* PORCH-242 (ac-3): a failed delivery renders its refusal
                    honestly beside the run — never a silent miss, never a
                    faked success while the post never appeared. */}
                {(run.deliveryResults ?? []).map((row, index) => {
                  const copy = deliveryFailureCopy(row);
                  return copy ? (
                    <Typography key={index} variant="caption" sx={{ display: "block", color: "error.main", whiteSpace: "pre-wrap", wordBreak: "break-word" }} data-testid="automations-run-delivery-failure">
                      {copy}
                    </Typography>
                  ) : null;
                })}
              </Stack>
            ))}
          </Box>
        </Stack>
      )}
    </Box>
  );
}

/**
 * The Automations section's list of record (the drawer's presentational
 * half): the header, the hub's refusal copy verbatim, the rows, and the
 * honest empty state. The "+ New rule" affordance rides the builder's wire
 * and hides for a visit grant; the row overflow menu rides onToggle the
 * same way.
 */
export function AutomationsList({ rules = [], loading = false, error = "", visitorAccess = false, resolvers = {}, busyRuleId = null, expandedId = null, runs = {}, onExpand = null, onToggle = null, onDelete = null, onCreate = null }) {
  const rowToggle = visitorAccess ? null : (typeof onToggle === "function" ? (row) => onToggle(row) : null);
  const rowDelete = visitorAccess ? null : (typeof onDelete === "function" ? (jobId) => onDelete(jobId) : null);
  return (
    <Box>
      <SectionHeader
        title="Automations"
        action={(
          !visitorAccess && typeof onCreate === "function" && (
            <Button size="small" startIcon={<AddOutlined />} data-testid="automations-new-rule" disabled={busyRuleId != null} onClick={onCreate}>
              New rule
            </Button>
          )
        )}
      />
      {loading && (
        <Stack direction="row" alignItems="center" spacing={1} sx={{ py: 1 }} data-testid="automations-loading">
          <CircularProgress size={18} />
          <Typography variant="body2" sx={{ color: "text.secondary" }}>Reading the house's rules…</Typography>
        </Stack>
      )}
      {!loading && error && <Alert severity="warning" sx={{ borderRadius: 0 }} data-testid="automations-error">{error}</Alert>}
      {!loading && !error && (
        <Box>
          {automationsIsEmpty(rules) ? (
            <EmptyLine data-testid="automations-empty">
              No rules yet — the New rule button builds one: what it watches, what it does, and who hears about it.
            </EmptyLine>
          ) : (
            <Stack>
              {(Array.isArray(rules) ? rules : []).map((row) => (
                <RuleRow
                  key={row.jobId}
                  row={row}
                  busy={busyRuleId}
                  resolvers={resolvers}
                  expanded={expandedId === row.jobId}
                  runs={runs[row.jobId] ?? { rows: [], loading: false, error: "" }}
                  onExpand={() => onExpand?.(row.jobId)}
                  onToggle={rowToggle}
                  onDelete={rowDelete}
                />
              ))}
            </Stack>
          )}
        </Box>
      )}
    </Box>
  );
}

/**
 * The Automations section: the list, the builder dialog (the drawer's
 * create editor shape), and the live transports. The rules ARE the engine's
 * jobs, so the section subscribes through the SAME app-scope jobs stream
 * the drawer rides — the actions seam; no view opens a socket. Rule
 * envelopes merge in place (the envelope's own houseId filters — another
 * house's rule never touches this list); run envelopes land with a live
 * read; a re-established stream re-reads once (the drawer's re-arm law).
 */
export function AutomationsSurface({ home, actions, devices = [], visitorAccess = false }) {
  const homeId = home?._id ?? null;
  // The stream callbacks and the writes read the CURRENT house through the
  // ref (never a closure over a swapped-away home).
  const homeIdRef = useRef(null);
  homeIdRef.current = homeId;
  const expandedIdRef = useRef(null);

  const [rules, setRules] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busyRuleId, setBusyRuleId] = useState(null);
  const [expandedId, setExpandedId] = useState(null);
  // PORCH-242 (ac-1): the destination candidates load once per surface —
  // the builder's options are the destination families the write path can
  // deliver to live, never an offered option that cannot deliver.
  const [destinations, setDestinations] = useState({ loading: true, error: null, conversations: [], groups: [] });
  useEffect(() => {
    let alive = true;
    if (typeof actions?.loadDestinations !== "function") {
      setDestinations({ loading: false, error: null, conversations: [], groups: [] });
      return undefined;
    }
    actions.loadDestinations()
      .then((read) => { if (alive) setDestinations({ loading: false, error: null, conversations: read?.conversations ?? [], groups: read?.groups ?? [] }); })
      .catch((failure) => { if (alive) setDestinations({ loading: false, error: failure?.message ?? "The destinations could not be read.", conversations: [], groups: [] }); });
    return () => { alive = false; };
  }, []);
  const [runs, setRuns] = useState({});
  const [builderOpen, setBuilderOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [draftError, setDraftError] = useState("");
  const [saving, setSaving] = useState(false);
  const [cameras, setCameras] = useState([]);
  const [recipientsOpen, setRecipientsOpen] = useState(false);
  // PORCH-243: the configuring member's own row (the delivery-mode
  // candidate read, once per surface) — the notify switch turned on over
  // an empty recipient set sensibly defaults them on; a failed or
  // unwired read claims nothing (the picker still carries self).
  const [selfRow, setSelfRow] = useState(null);
  useEffect(() => {
    if (typeof actions?.loadMemberNames !== "function") return undefined;
    let alive = true;
    actions.loadMemberNames("", { delivery: true })
      .then((result) => {
        if (!alive) return;
        const self = (Array.isArray(result?.members) ? result.members : []).find((row) => row?.self === true) ?? null;
        setSelfRow(self?.did ? { did: self.did, name: self.name ?? null } : null);
      })
      .catch(() => { /* no default is claimed — the picker remains self-complete */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps — one read per surface mount
  }, []);

  const deviceNameOf = (deviceId) => (Array.isArray(devices) ? devices : []).find((device) => device?._id === deviceId)?.name ?? null;
  const resolvers = { deviceNameOf, cameraNameOf: null };

  const reload = async () => {
    const id = homeIdRef.current;
    if (!id || typeof actions?.loadAutomations !== "function") return;
    setError("");
    setLoading(true);
    try {
      const read = await actions.loadAutomations(id);
      setRules(automationRulesFromRead(read));
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setLoading(false);
    }
  };

  const reloadRuns = async (jobId) => {
    if (!jobId || !homeIdRef.current || typeof actions?.loadAutomationRuns !== "function") return;
    setRuns((current) => ({ ...current, [jobId]: { ...(current[jobId] ?? { rows: [] }), loading: true, error: "" } }));
    try {
      const read = await actions.loadAutomationRuns(jobId, homeIdRef.current, { limit: 20 });
      setRuns((current) => ({ ...current, [jobId]: { rows: runsFromRead(read), loading: false, error: "" } }));
    } catch (failure) {
      setRuns((current) => ({ ...current, [jobId]: { rows: [], loading: false, error: messageOf(failure) } }));
    }
  };

  // The house swap resets everything the surface holds — the rules, the
  // run histories, and any open details travel with the house they rode.
  useEffect(() => {
    setRules([]);
    setRuns({});
    setExpandedId(null);
    setError("");
    setBuilderOpen(false);
    setDraft(null);
    if (homeId) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps — the house swap resets the surface
  }, [homeId]);

  // PORCH-203: the live updates of record — the rules ARE the engine's
  // jobs, so this rides the ONE app-scope jobs stream through the actions
  // seam (the drawer subscribes the same way; no view opens a socket; no
  // surface re-implements the transport's re-arm law).
  useEffect(() => {
    if (typeof actions?.subscribeJobs !== "function") return undefined;
    return actions.subscribeJobs({
      onEvent: (envelope) => {
        const type = typeof envelope?.type === "string" ? envelope.type : "";
        if (type === "jobs.job.created" || type === "jobs.job.updated" || type === "jobs.job.removed") {
          setRules((rows) => rulesAfterEnvelope(rows ?? [], envelope, homeIdRef.current));
          return;
        }
        if (type === "jobs.run.fired" || type === "jobs.run.settled" || type === "jobs.run.delivered") {
          // The run envelopes ride no rule projection — the live event lands
          // with a list read (the hub's ONE order of record), never a poll.
          if (homeIdRef.current && envelope?.houseId === homeIdRef.current) {
            void reload();
            if (envelope?.jobId && envelope.jobId === expandedIdRef.current) void reloadRuns(envelope.jobId);
          }
        }
      },
      onState: (state) => {
        if (state?.connected && state?.established && Number(state?.attempts ?? 0) > 0) void reload();
      },
    });
  }, [homeId, typeof actions?.subscribeJobs]); // eslint-disable-line react-hooks/exhaustive-deps

  expandedIdRef.current = expandedId;

  const expand = (jobId) => {
    setExpandedId((current) => {
      const next = current === jobId ? null : jobId;
      if (next && next !== current) void reloadRuns(jobId);
      return next;
    });
  };

  const toggleRule = async (row) => {
    setBusyRuleId(row.jobId);
    setError("");
    try {
      await actions.updateAutomationRule?.(row.jobId, homeIdRef.current, { active: !row.active });
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusyRuleId(null);
    }
  };

  const deleteRule = async (jobId) => {
    setBusyRuleId(jobId);
    setError("");
    try {
      await actions.deleteAutomationRule?.(jobId, homeIdRef.current);
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusyRuleId(null);
    }
  };

  const startCreate = () => {
    setBuilderOpen(true);
    setDraft(RESTING_DRAFT());
    setDraftError("");
    setCameras([]);
  };

  // The builder's event rows watch the house's cameras by their engine ref
  // (the camera association's field of record) — a read on the dialog's own
  // need, never a standing poll.
  useEffect(() => {
    if (!builderOpen || typeof actions?.loadCameras !== "function") return;
    let stale = false;
    void (async () => {
      try {
        const read = await actions.loadCameras(homeIdRef.current);
        if (!stale) setCameras(Array.isArray(read?.cameras) ? read.cameras : []);
      } catch {
        if (!stale) setCameras([]); // the camera pick renders its own none-yet state
      }
    })();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps — the builder reads the cameras when it opens
  }, [builderOpen]);

  const commitCreate = async () => {
    const refusal = ruleDraftRefusal(draft ?? {});
    if (refusal) {
      setDraftError(refusal);
      return;
    }
    setSaving(true);
    setDraftError("");
    try {
      await actions.createAutomationRule?.(homeIdRef.current, buildRuleBody(draft, homeIdRef.current));
      setBuilderOpen(false);
      setDraft(null);
    } catch (failure) {
      // The hub's own refusal copy renders verbatim in the dialog.
      setDraftError(failure?.message || "The create was refused.");
    } finally {
      setSaving(false);
    }
  };

  // The picked recipients' names stay beside the dids the picker returned;
  // the write carries the dids, the surface shows the names — never a DID.
  const pickedNames = (draft?.notifyNames ?? []).map((name) => name || "A family member");
  const capabilitiesFor = (deviceId) => (Array.isArray(devices) ? devices : []).find((device) => device?._id === deviceId)?.capabilities ?? [];
  const setDraftField = (patch) => setDraft((current) => (current ? { ...current, ...patch } : current));

  return (
    <Box data-testid="automations-surface" sx={{ mb: 1 }}>
      {typeof actions?.loadAutomations !== "function" ? (
        <Box>
          <SectionHeader title="Automations" />
          <EmptyLine>The automations surface is not wired on this hub yet.</EmptyLine>
        </Box>
      ) : (
        <AutomationsList
          rules={rules}
          loading={loading}
          error={error}
          visitorAccess={visitorAccess}
          resolvers={resolvers}
          busyRuleId={busyRuleId}
          expandedId={expandedId}
          runs={runs}
          onExpand={expand}
          onToggle={visitorAccess ? null : (row) => void toggleRule(row)}
          onDelete={visitorAccess ? null : (jobId) => void deleteRule(jobId)}
          onCreate={startCreate}
        />
      )}

      {/* The rule builder: the drawer's create editor shape, dialog-based —
          a trigger paired with an action, and the delivery switches. The
          builder's validation refuses before a round trip; a hub refusal
          renders verbatim in the dialog. */}
      <Dialog open={Boolean(builderOpen)} onClose={() => { setBuilderOpen(false); setDraft(null); }} fullWidth maxWidth="sm">
        <DialogTitle>
          <Stack direction="row" spacing={0.5} alignItems="center">
            <BoltOutlined fontSize="small" /> New automation rule
          </Stack>
        </DialogTitle>
        <DialogContent>
          {draft && (
            <>
              <TextField
                autoFocus
                margin="dense"
                label="Rule name"
                fullWidth
                data-testid="automations-builder-title"
                value={draft.title}
                onChange={(event) => setDraftField({ title: event.target.value })}
              />
              <TextField
                margin="dense"
                label="What it does when it fires"
                fullWidth
                multiline
                data-testid="automations-builder-instructions"
                value={draft.instructions}
                onChange={(event) => setDraftField({ instructions: event.target.value })}
              />
              <FormControl fullWidth margin="dense">
                <InputLabel>When</InputLabel>
                <Select
                  value={draft.kind}
                  label="When"
                  data-testid="automations-builder-kind"
                  onChange={(event) => setDraftField({ kind: event.target.value })}
                >
                  <MenuItem value="scheduled">On a schedule</MenuItem>
                  <MenuItem value="event">When something happens</MenuItem>
                </Select>
              </FormControl>

              {draft.kind === "scheduled" && (
                <TextField
                  margin="dense"
                  label="Every 6 hours / daily at 23:00 / the fourth Sunday of each month at 11:00 / 2026-12-20T13:30"
                  fullWidth
                  data-testid="automations-builder-schedule"
                  helperText={draft.timezone ? `Read in your device's timezone (${draft.timezone}).` : undefined}
                  value={draft.schedule}
                  onChange={(event) => setDraftField({ schedule: event.target.value })}
                />
              )}

              {draft.kind === "event" && (
                <>
                  <FormControl fullWidth margin="dense">
                    <InputLabel>Watches for</InputLabel>
                    <Select
                      value={draft.triggerKind}
                      label="Watches for"
                      data-testid="automations-builder-trigger-kind"
                      onChange={(event) => setDraftField({ triggerKind: event.target.value })}
                    >
                      <MenuItem value="recognition">A camera sees something</MenuItem>
                      <MenuItem value="device-state">A device attribute changes</MenuItem>
                    </Select>
                  </FormControl>
                  {draft.triggerKind === "recognition" && (
                    <>
                      <FormControl fullWidth margin="dense">
                        <InputLabel>What it watches for</InputLabel>
                        <Select
                          value={draft.triggerClass}
                          label="What it watches for"
                          data-testid="automations-builder-class"
                          onChange={(event) => setDraftField({ triggerClass: event.target.value })}
                        >
                          {RECOGNITION_CLASSES.map((entry) => (
                            <MenuItem key={entry.value} value={entry.value}>{entry.label}</MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Typography variant="caption" sx={{ display: "block", color: "text.secondary", mt: 1 }} data-testid="automations-builder-cameras-label">
                        {cameras.length
                          ? "On the house's cameras:"
                          : "No cameras registered to this house yet — a camera trigger waits for its cameras."}
                      </Typography>
                      {cameras.map((camera) => (
                        <FormControlLabel
                          key={camera.engineCameraId}
                          data-testid="automations-builder-camera"
                          control={(
                            <Checkbox
                              checked={(draft.cameraRefs ?? []).includes(camera.engineCameraId)}
                              onChange={(event) => {
                                const taken = (draft.cameraRefs ?? []).filter((ref) => ref !== camera.engineCameraId);
                                setDraftField({ cameraRefs: event.target.checked ? [...taken, camera.engineCameraId] : taken });
                              }}
                            />
                          )}
                          label={camera.name || "A camera"}
                        />
                      ))}
                    </>
                  )}
                  {draft.triggerKind === "device-state" && (
                    <>
                      <FormControl fullWidth margin="dense">
                        <InputLabel>Device</InputLabel>
                        <Select
                          value={draft.stateDeviceId}
                          label="Device"
                          data-testid="automations-builder-state-device"
                          onChange={(event) => setDraftField({ stateDeviceId: event.target.value })}
                        >
                          {(Array.isArray(devices) ? devices : []).map((device) => (
                            <MenuItem key={device._id} value={device._id}>{device.name || "A device"}</MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <TextField
                        margin="dense"
                        label='Attribute it reports (a switch reports "on")'
                        fullWidth
                        data-testid="automations-builder-state-attribute"
                        value={draft.stateAttribute}
                        onChange={(event) => setDraftField({ stateAttribute: event.target.value })}
                      />
                      <FormControlLabel
                        control={(
                          <Checkbox
                            data-testid="automations-builder-condition-switch"
                            checked={draft.stateConditionEnabled}
                            onChange={(event) => setDraftField({ stateConditionEnabled: event.target.checked })}
                          />
                        )}
                        label="Only when the attribute reaches a value"
                      />
                      {draft.stateConditionEnabled && (
                        <Stack direction="row" spacing={1.5} sx={{ mt: 0.5 }}>
                          <FormControl sx={{ flex: 1 }}>
                            <InputLabel>Is</InputLabel>
                            <Select
                              value={draft.stateConditionOp}
                              label="Is"
                              data-testid="automations-builder-condition-op"
                              onChange={(event) => setDraftField({ stateConditionOp: event.target.value })}
                            >
                              {CONDITION_OPS.map((entry) => (
                                <MenuItem key={entry.value} value={entry.value}>{entry.label}</MenuItem>
                              ))}
                            </Select>
                          </FormControl>
                          <TextField
                            label="Value"
                            sx={{ flex: 1 }}
                            data-testid="automations-builder-condition-value"
                            helperText="true / false / a number / one word"
                            value={draft.stateConditionValue}
                            onChange={(event) => setDraftField({ stateConditionValue: event.target.value })}
                          />
                        </Stack>
                      )}
                    </>
                  )}
                </>
              )}

              <FormControl fullWidth margin="dense">
                <InputLabel>What it does</InputLabel>
                <Select
                  value={draft.action}
                  label="What it does"
                  data-testid="automations-builder-action"
                  onChange={(event) => setDraftField({ action: event.target.value })}
                >
                  <MenuItem value="reminder">Sends a reminder</MenuItem>
                  <MenuItem value="agent-check">Asks your agent to check</MenuItem>
                  <MenuItem value="device-control">Controls a device</MenuItem>
                </Select>
              </FormControl>
              {draft.action === "reminder" && (
                <TextField
                  margin="dense"
                  label="The reminder's message (the instructions stand in when left empty)"
                  fullWidth
                  data-testid="automations-builder-reminder-message"
                  value={draft.reminderMessage}
                  onChange={(event) => setDraftField({ reminderMessage: event.target.value })}
                />
              )}
              {draft.action === "agent-check" && (
                <Typography variant="caption" sx={{ display: "block", color: "text.muted" }}>
                  Your assigned agent runs the instructions above when the rule fires.
                </Typography>
              )}
              {draft.action === "device-control" && (
                <>
                  <FormControl fullWidth margin="dense">
                    <InputLabel>Device</InputLabel>
                    <Select
                      value={draft.controlDeviceId}
                      label="Device"
                      data-testid="automations-builder-control-device"
                      onChange={(event) => {
                        const next = (Array.isArray(devices) ? devices : []).find((device) => device?._id === event.target.value);
                        const caps = next?.capabilities ?? [];
                        setDraftField({
                          controlDeviceId: event.target.value,
                          controlCapability: caps.includes(draft.controlCapability) ? draft.controlCapability : (caps[0] ?? ""),
                        });
                      }}
                    >
                      {(Array.isArray(devices) ? devices : []).map((device) => (
                        <MenuItem key={device._id} value={device._id}>{device.name || "A device"}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                  <Stack direction="row" spacing={1.5}>
                    <FormControl fullWidth margin="dense">
                      <InputLabel>Capability</InputLabel>
                      <Select
                        value={draft.controlCapability}
                        label="Capability"
                        data-testid="automations-builder-control-capability"
                        onChange={(event) => setDraftField({ controlCapability: event.target.value })}
                      >
                        {capabilitiesFor(draft.controlDeviceId).map((capability) => (
                          <MenuItem key={capability} value={capability}>{capability}</MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                    <FormControl fullWidth margin="dense">
                      <InputLabel>Command</InputLabel>
                      <Select
                        value={draft.controlCommand}
                        label="Command"
                        data-testid="automations-builder-control-command"
                        onChange={(event) => setDraftField({ controlCommand: event.target.value })}
                      >
                        {CONTROL_COMMANDS.map((entry) => (
                          <MenuItem key={entry.value} value={entry.value}>{entry.label}</MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                  </Stack>
                </>
              )}

              <Box sx={{ mt: 1.5 }} data-testid="automations-builder-delivery">
                <Typography variant="subtitle2" sx={{ mb: 0.5 }}>Who hears about it</Typography>
                <FormControlLabel
                  control={(
                    <Switch
                      data-testid="automations-builder-notify-switch"
                      checked={draft.notifyEnabled}
                      onChange={() => setDraftField(notifySwitchDraft(draft, selfRow))}
                    />
                  )}
                  label="Notify family members"
                  labelPlacement="start"
                />
                {draft.notifyEnabled && (
                  <Stack spacing={0.5}>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: "wrap", rowGap: 1 }}>
                      <Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }} data-testid="automations-builder-notify-summary">
                        {draft.notifyRecipients.length
                          ? `Notifying ${pickedNames.join(", ")}.`
                          : "Choose who receives the notification."}
                      </Typography>
                      <Button size="small" variant="outlined" data-testid="automations-builder-notify-pick" onClick={() => setRecipientsOpen(true)}>
                        {draft.notifyRecipients.length ? "Choose again" : "Choose members…"}
                      </Button>
                    </Stack>
                    <Stack direction="row" spacing={0.5} sx={{ flexWrap: "wrap", rowGap: 1 }}>
                      {draft.notifyRecipients.map((did, index) => (
                        <Chip
                          key={`${did}-${index}`}
                          size="small"
                          variant="outlined"
                          label={pickedNames[index] || "A family member"}
                          onDelete={() => setDraftField({
                            notifyRecipients: draft.notifyRecipients.filter((_, i) => i !== index),
                            notifyNames: draft.notifyNames.filter((_, i) => i !== index),
                          })}
                        />
                      ))}
                    </Stack>
                  </Stack>
                )}
                <FormControlLabel
                  control={(
                    <Switch
                      data-testid="automations-builder-channel-switch"
                      checked={draft.channelEnabled}
                      onChange={(event) => setDraftField({ channelEnabled: event.target.checked })}
                    />
                  )}
                  label="Post where the family can see it"
                  labelPlacement="start"
                />
                {draft.channelEnabled && (
                  <ChannelDestinationPicker
                    destinations={destinations}
                    family={draft.channelDestination}
                    conversationId={draft.channelConversationId}
                    groupId={draft.channelGroupId}
                    onPick={({ family, conversationId, groupId }) => setDraftField({
                      channelDestination: family,
                      channelConversationId: conversationId ?? draft.channelConversationId ?? "",
                      channelGroupId: groupId ?? draft.channelGroupId ?? "",
                    })}
                    testPrefix="automations-builder-channel"
                  />
                )}
              </Box>
              {draftError && <Alert severity="warning" data-testid="automations-builder-error" sx={{ borderRadius: 0, mt: 2 }}>{draftError}</Alert>}
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setBuilderOpen(false); setDraft(null); }}>Cancel</Button>
          <Button variant="contained" data-testid="automations-builder-save" disabled={saving || !draft} onClick={() => void commitCreate()}>
            {saving ? <CircularProgress size={18} /> : "Save rule"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* The recipients pick rides the shared add-user picker — the same
          picker every other recipient surface uses. */}
      {typeof actions?.loadMemberNames === "function" && (
        <AddUserPicker
          open={recipientsOpen}
          onClose={() => setRecipientsOpen(false)}
          title="Who receives the notification"
          subtitle="Search the hub's identities by name."
          confirmLabel="Notify these members"
          loadCandidates={async (q) => {
            // PORCH-243: the delivery-target option mode — self rides the
            // candidates (never omitted again) with its honest route state.
            const result = await actions.loadMemberNames(typeof q === "string" ? q : "", { delivery: true });
            return { candidates: (Array.isArray(result?.members) ? result.members : []).map((row) => ({ did: row.did, name: row.name, role: row.role })) };
          }}
          onConfirm={(rows) => {
            setDraftField({
              notifyRecipients: rows.map((row) => row.did),
              notifyNames: rows.map((row) => row.name ?? ""),
            });
            setRecipientsOpen(false);
          }}
          busy={saving}
        />
      )}
    </Box>
  );
}

export default AutomationsSurface;
