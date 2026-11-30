// PORCH-171: the camera bring-up wizard — the family path from the
// unpaired banner to working cameras (PORCH-I-008 PRD 2 / TS 2). Three
// steps of record, each CONSUMING machinery that already ships and
// reimplementing none of it:
//
//   1. Connect the camera engine — the PORCH-170 pairing flow's own
//      endpoints via the shared actions (status, scan, pair; the earned
//      refusal copy rides pairErrorModel of record).
//   2. Choose where recordings are saved — the PORCH-136 validated setup
//      question with its engine-side write-test, relayed by the hub
//      (engineStorageStatus/Test/Configure); the refusal passes back
//      verbatim.
//   3. Add your first camera — discovery-first onboarding (discover +
//      confirm, credentials once at confirm, live-video verification in
//      the confirm outcome); manual entry is the named fallback.
//
// Resumability: the wizard derives its stage from the hub's state of
// record on every open (camera-wizard-model's wizardStageModel), so the
// deep link /home/cameras/wizard and the banner both resume at the same
// step with the state explained. Loading is never failure: every wait
// renders its own row and every failure class renders an earned state
// with its one next action.
import React, { useEffect, useState } from "react";
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, Divider, FormControl, InputLabel, MenuItem, Paper, Select,
  Stack, Step, StepLabel, Stepper, TextField, Typography,
} from "@mui/material";
import { RefreshOutlined } from "@mui/icons-material";

import { ExplainedEmpty } from "./empty-state.jsx";
import {
  WIZARD_STEPS, STEP_TITLES, wizardStageModel, stepIntroModel,
  storageStatusLine, storageTestResultModel, storageSaveResultModel,
  engineScanModel, enginePairRefusalCopy, cameraScanFailureModel,
  cameraConfirmFailureModel, wizardCompleteModel, wizardRefusalCopy,
} from "./camera-wizard-model.js";

const messageOf = (error) => error?.message || "That did not work. Please try again.";

/* ---- shared step furniture ------------------------------------------------ */

function StepRail({ current }) {
  return (
    <Stepper activeStep={WIZARD_STEPS.indexOf(current)} alternativeLabel sx={{ mt: 1 }}>
      {WIZARD_STEPS.map((step) => (
        <Step key={step}><StepLabel>{STEP_TITLES[step]}</StepLabel></Step>
      ))}
    </Stepper>
  );
}

function WaitingRow({ copy }) {
  return (
    <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 2 }}>
      <CircularProgress size={18} />
      <Typography variant="body2" sx={{ color: "text.secondary" }}>{copy}</Typography>
    </Stack>
  );
}

function EarnedAlert({ copy, retryLabel, onRetry }) {
  return (
    <Box sx={{ mt: 2 }}>
      <Alert severity="warning">{copy}</Alert>
      {onRetry && (
        <Button size="small" startIcon={<RefreshOutlined />} onClick={onRetry} sx={{ mt: 1 }}>{retryLabel}</Button>
      )}
    </Box>
  );
}

function RetryRow({ label = "Look again", onRetry }) {
  return (
    <Box sx={{ mt: 1.5 }}>
      <Button size="small" startIcon={<RefreshOutlined />} onClick={onRetry}>{label}</Button>
    </Box>
  );
}

/* ---- step 1: connect the camera engine (consumes PORCH-170) --------------- */

function EngineStep({ home, flow, onConnected }) {
  const [scan, setScan] = useState({ ready: false, loading: false, error: "", rows: [], emptyCopy: "" });
  const [pickedId, setPickedId] = useState(null);
  const [code, setCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const intro = stepIntroModel("engine");
  const picked = scan.rows.find((row) => row.id === pickedId) ?? null;
  const busy = scan.loading || pairing;

  const readScan = async () => {
    setScan({ ready: true, loading: true, error: "", rows: [], emptyCopy: "" });
    setPickedId(null);
    setCode("");
    setRefusal(null);
    try {
      const answer = await flow.engineScan(home._id);
      const model = engineScanModel({ scan: answer });
      setScan({ ready: true, loading: false, error: "", rows: model.rows, emptyCopy: model.emptyCopy });
    } catch (cause) {
      setScan({ ready: true, loading: false, error: messageOf(cause), rows: [], emptyCopy: "" });
    }
  };

  useEffect(() => {
    setScan({ ready: false, loading: false, error: "", rows: [], emptyCopy: "" });
    void readScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps — one scan per mount
  }, []);

  const pick = (row) => {
    setPickedId((current) => (current === row.id ? null : row.id));
    setCode("");
    setRefusal(null);
  };

  const submitPair = async () => {
    if (!picked) return;
    setPairing(true);
    setRefusal(null);
    try {
      const result = await flow.pairEngine(home._id, { engineId: picked.id, code: code.trim() });
      await onConnected(result);
    } catch (cause) {
      setRefusal(cause?.code ?? null);
    } finally {
      setPairing(false);
    }
  };

  return (
    <Box>
      <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>{intro.body}</Typography>
      {scan.loading && <WaitingRow copy="Looking for the engine in this home…" />}
      {scan.error && <EarnedAlert copy={scan.error} retryLabel="Look again" onRetry={readScan} />}
      {!scan.loading && !scan.error && scan.ready && scan.rows.length === 0 && (
        <Box sx={{ mt: 2 }}>
          <ExplainedEmpty title="No engine showed up yet" reason={scan.emptyCopy} />
          <RetryRow onRetry={readScan} />
        </Box>
      )}
      {!scan.loading && scan.rows.map((row) => (
        <Paper
          key={row.id ?? row.label}
          elevation={0}
          onClick={() => pick(row)}
          sx={{
            p: 1.5, mt: 1, borderRadius: 3, cursor: "pointer",
            border: "1px solid",
            borderColor: pickedId === row.id ? "primary.main" : "var(--porch-border)",
            bgcolor: "var(--porch-surface)",
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>{row.label}</Typography>
          {row.detail && <Typography variant="caption" sx={{ color: "text.secondary" }}>{row.detail}</Typography>}
        </Paper>
      ))}
      {picked && (
        <Paper elevation={0} sx={{ p: 2, mt: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "primary.main" }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Connect {picked.label}</Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
            Porchlight shows a pairing code on the engine's own screen. Type it here — one code joins one engine.
          </Typography>
          <TextField
            autoFocus margin="dense" size="small" label="Pairing code" fullWidth
            value={code}
            onChange={(event) => { setCode(event.target.value); setRefusal(null); }}
            helperText="The code refreshes on its own — a fresh one always works."
          />
          {refusal !== null && <Alert severity="warning" sx={{ mt: 1.5 }}>{enginePairRefusalCopy(refusal)}</Alert>}
          <Button
            variant="contained" fullWidth sx={{ mt: 1.5 }}
            disabled={busy || !code.trim() || !picked.id}
            onClick={submitPair}
          >
            {pairing ? <CircularProgress size={18} /> : "Pair"}
          </Button>
        </Paper>
      )}
    </Box>
  );
}

/* ---- step 2: the storage question (consumes PORCH-136, relayed) ----------- */

const RETENTION_CHOICES = ["", "3", "7", "14", "30", "90"];

function StorageStep({ home, flow, storage, onSaved }) {
  const [primary, setPrimary] = useState("");
  const [failoverOpen, setFailoverOpen] = useState(false);
  const [failover, setFailover] = useState("");
  const [days, setDays] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState(null);
  const intro = stepIntroModel("storage");
  const busy = testing || saving;

  useEffect(() => {
    setPrimary("");
    setFailoverOpen(false);
    setFailover("");
    setDays("");
    setTestResult(null);
    setSaveResult(null);
  }, []);

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const answer = await flow.storageTest(home._id, primary.trim());
      setTestResult(storageTestResultModel(answer));
    } catch (cause) {
      setTestResult({ ok: false, copy: wizardRefusalCopy(cause?.message, "The test couldn't run — try again in a moment.") });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setSaveResult(null);
    try {
      await flow.storageConfigure(home._id, {
        primary: primary.trim(),
        ...(failoverOpen && failover.trim() ? { failover: failover.trim() } : {}),
        ...(days ? { eventRetentionDays: Number(days) } : {}),
      });
      setSaveResult(storageSaveResultModel({ ok: true }));
      await onSaved();
    } catch (cause) {
      setSaveResult(storageSaveResultModel({ ok: false, message: messageOf(cause) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box>
      <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>{intro.body}</Typography>
      {storage != null && (
        <Typography variant="caption" sx={{ display: "block", mt: 0.5, color: "text.secondary" }}>
          {storageStatusLine(storage)}
        </Typography>
      )}
      <TextField
        margin="dense" size="small" fullWidth sx={{ mt: 1.5 }}
        label="Where should your recordings be saved?"
        value={primary}
        onChange={(event) => { setPrimary(event.target.value); setTestResult(null); setSaveResult(null); }}
        placeholder="A folder on this hub or a connected drive"
      />
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 1 }}>
        <Button size="small" onClick={() => setFailoverOpen(!failoverOpen)}>
          {failoverOpen ? "Remove the backup spot" : "Add a backup spot"}
        </Button>
        <Button size="small" variant="outlined" onClick={runTest} disabled={!primary.trim() || busy}>
          {testing ? <CircularProgress size={16} /> : "Test this spot"}
        </Button>
      </Stack>
      {failoverOpen && (
        <TextField
          margin="dense" size="small" fullWidth sx={{ mt: 1 }}
          label="If that one is down, save where instead?"
          value={failover}
          onChange={(event) => { setFailover(event.target.value); setSaveResult(null); }}
          placeholder="A second folder on a different drive"
        />
      )}
      <TextField
        select size="small" sx={{ mt: 1.5, width: 220 }}
        label="Keep event recordings for"
        value={days}
        onChange={(event) => setDays(event.target.value)}
        helperText="Optional — how long event clips stay before the rolling cleanup."
      >
        {RETENTION_CHOICES.map((choice) => (
          <MenuItem key={choice || "default"} value={choice}>{choice ? `${choice} days` : "Default"}</MenuItem>
        ))}
      </TextField>
      {testResult && (
        <Typography variant="body2" sx={{ mt: 1 }} color={testResult.ok ? "text.secondary" : "error"}>
          {testResult.copy}
        </Typography>
      )}
      {saveResult && (
        <Typography variant="body2" sx={{ mt: 1 }} color={saveResult.ok ? "text.secondary" : "error"}>
          {saveResult.copy}
        </Typography>
      )}
      <Button
        variant="contained" fullWidth sx={{ mt: 1.5 }}
        disabled={!primary.trim() || busy}
        onClick={save}
      >
        {saving ? <CircularProgress size={18} /> : "Save this answer"}
      </Button>
    </Box>
  );
}

/* ---- step 3: add your first camera (consumes discovery-first onboarding) -- */

function CameraStep({ home, areas, flow, onCameraLanded }) {
  const [scan, setScan] = useState({ loading: false, error: "", candidates: [] });
  const [pickedId, setPickedId] = useState(null);
  const [draft, setDraft] = useState({ name: "", areaId: "", streamUrl: "", credentials: {} });
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [manualDone, setManualDone] = useState(false);
  const [manualDraft, setManualDraft] = useState({ name: "", areaId: "", rtsp: "" });
  const intro = stepIntroModel("cameras");
  const candidate = scan.candidates.find((row) => row._id === pickedId) ?? null;
  const busy = scan.loading || confirming;

  const runScan = async () => {
    setScan({ loading: true, error: "", candidates: [] });
    setPickedId(null);
    setOutcome(null);
    setError("");
    try {
      const answer = await flow.discoverCameras(home._id);
      setScan({ loading: false, error: "", candidates: Array.isArray(answer?.candidates) ? answer.candidates : [] });
    } catch (cause) {
      setScan({ loading: false, error: cameraScanFailureModel(messageOf(cause)).copy, candidates: [] });
    }
  };

  useEffect(() => {
    setScan({ loading: false, error: "", candidates: [] });
    void runScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps — one scan per mount
  }, []);

  const pick = (row) => {
    setPickedId((current) => (current === row._id ? null : row._id));
    setOutcome(null);
    setError("");
    setDraft({ name: row.name ?? "", areaId: "", streamUrl: "", credentials: {} });
  };

  const submitConfirm = async () => {
    if (!candidate) return;
    setConfirming(true);
    setError("");
    try {
      const answer = await flow.confirmDiscoveredCamera(home._id, {
        candidateId: candidate._id,
        areaId: draft.areaId || null,
        name: draft.name.trim() || undefined,
        streamUrl: draft.streamUrl || undefined,
        credentials: Object.keys(draft.credentials).length ? draft.credentials : undefined,
      });
      setOutcome(answer?.video ?? null);
      await onCameraLanded();
    } catch (cause) {
      setError(cameraConfirmFailureModel(messageOf(cause)).copy);
    } finally {
      setConfirming(false);
    }
  };

  const submitManual = async () => {
    setError("");
    try {
      await flow.addCamera({ homeId: home._id, name: manualDraft.name.trim(), areaId: manualDraft.areaId || null, rtsp: manualDraft.rtsp.trim() });
      setManualDone(true);
      await onCameraLanded();
    } catch (cause) {
      setError(cameraConfirmFailureModel(messageOf(cause)).copy);
    }
  };

  return (
    <Box>
      <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>{intro.body}</Typography>
      {!manual && (
        <>
          {scan.loading && <WaitingRow copy="Scanning the home network for cameras…" />}
          {scan.error && (
            <Box sx={{ mt: 2 }}>
              <Alert severity="warning">{scan.error}</Alert>
              <RetryRow onRetry={runScan} />
            </Box>
          )}
          {!scan.loading && !scan.error && scan.candidates.length === 0 && (
            <Box sx={{ mt: 2 }}>
              <ExplainedEmpty
                title="The scan didn't see any cameras yet"
                reason="Make sure the camera is powered on and joined to this home's network, then scan again — or add it with manual entry below."
              />
              <RetryRow onRetry={runScan} />
            </Box>
          )}
          {scan.candidates.map((row) => (
            <Paper
              key={row._id}
              elevation={0}
              onClick={() => pick(row)}
              sx={{
                p: 1.5, mt: 1, borderRadius: 3, cursor: "pointer",
                border: "1px solid",
                borderColor: row._id === pickedId ? "primary.main" : "var(--porch-border)",
                bgcolor: "var(--porch-surface)",
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                {row.name || row.vendor || "Found camera"}
              </Typography>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                {[row.vendor, row.deviceClass].filter(Boolean).join(" · ")}
              </Typography>
            </Paper>
          ))}
          {candidate && (
            <Paper elevation={0} sx={{ p: 2, mt: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Confirm {candidate.name || candidate.vendor || "this camera"}</Typography>
              <TextField
                margin="dense" size="small" label="Camera name" fullWidth
                value={draft.name}
                onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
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
                    value={draft.streamUrl || (candidate.streamUrls ?? [])[0]} label="Stream path"
                    onChange={(event) => setDraft((current) => ({ ...current, streamUrl: event.target.value }))}
                  >
                    {(candidate.streamUrls ?? []).map((option) => (
                      <MenuItem key={option} value={option}>{option}</MenuItem>
                    ))}
                  </Select>
                </FormControl>
              )}
              {candidate.requiresCredentials && !(candidate.credentialsKnown) &&
                (candidate.credentialFields ?? []).map((field) => (
                  <TextField
                    key={field.name}
                    margin="dense" size="small" fullWidth
                    label={field.label ?? field.name}
                    value={draft.credentials[field.name] ?? ""}
                    onChange={(event) => setDraft((current) => ({ ...current, credentials: { ...current.credentials, [field.name]: event.target.value } }))}
                    helperText="Asked once — stored on this hub alone."
                  />
                ))}
              {candidate.requiresCredentials && candidate.credentialsKnown && (
                <Typography variant="caption" sx={{ display: "block", mt: 0.5, color: "text.secondary" }}>
                  Using the details Porchlight already remembers for this camera.
                </Typography>
              )}
              {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
              {outcome && (
                <Alert severity={outcome.outcome === "verified" ? "success" : "info"} sx={{ mt: 1.5 }}>
                  {outcome.outcome === "verified"
                    ? "Added — the camera checked out and its live feed answered."
                    : `Added — the live feed hasn't been verified yet (${outcome.reason ?? "unreachable"}). The feed explains its state on the cameras page.`}
                </Alert>
              )}
              <Button
                variant="contained" fullWidth sx={{ mt: 1.5 }}
                disabled={busy || Boolean(outcome)}
                onClick={submitConfirm}
              >
                {confirming ? <CircularProgress size={18} /> : "Confirm camera"}
              </Button>
            </Paper>
          )}
          <Divider sx={{ mt: 2.5 }} />
          <Typography variant="caption" sx={{ display: "block", mt: 1.5, color: "text.secondary" }}>
            The scan can't see your camera? Manual entry is the fallback — for cameras the scan cannot find.
          </Typography>
          <Button size="small" onClick={() => { setManual(true); setError(""); }}>Add manually instead</Button>
        </>
      )}
      {manual && (
        <>
          <Typography variant="caption" sx={{ display: "block", mb: 1, color: "text.secondary" }}>
            Manual entry — the fallback for cameras the scan cannot see.
          </Typography>
          <TextField
            autoFocus margin="dense" size="small" label="Camera name" fullWidth
            value={manualDraft.name}
            onChange={(event) => setManualDraft((current) => ({ ...current, name: event.target.value }))}
          />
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
            margin="dense" size="small" label="Stream path (RTSP)" fullWidth
            value={manualDraft.rtsp}
            onChange={(event) => setManualDraft((current) => ({ ...current, rtsp: event.target.value }))}
            helperText="The engine checks this before the camera joins the home."
          />
          {error && <Alert severity="warning" sx={{ mt: 1.5 }}>{error}</Alert>}
          {manualDone && !error && (
            <Alert severity="success" sx={{ mt: 1.5 }}>Added — the camera joins and its live feed starts on the cameras page.</Alert>
          )}
          <Button size="small" sx={{ mt: 1 }} onClick={() => { setManual(false); setError(""); }}>Back to the scan</Button>
        </>
      )}
    </Box>
  );
}

/* ---- the wizard shell ------------------------------------------------------ */

/**
 * The bring-up wizard dialog. The stage derives from the hub's reads on
 * every open — the banner, the Add camera flows, and the deep link all
 * resume at the same step with the state explained. `closeWizard` returns
 * to the surface; `onChanged` reloads the surface's facts after each
 * confirmed step (never losing confirmed work).
 */
export function CameraBringUpWizard({
  open, home, areas, ownerHere, flow, cameraCount = 0, closeWizard, onChanged,
}) {
  const [stage, setStage] = useState({ loading: false, step: null, storage: null, error: "" });
  const [complete, setComplete] = useState(false);

  const derive = async () => {
    setStage({ loading: true, step: null, storage: null, error: "" });
    setComplete(false);
    try {
      const engine = await flow.engineStatus(home._id);
      let storage = null;
      if (engine?.state === "connected") {
        storage = await flow.storageStatus(home._id).catch(() => null);
      }
      const model = wizardStageModel({ engine, storage, cameras: cameraCount });
      if (model.step === "done") setComplete(true);
      setStage({ loading: false, step: model.step, storage, error: "" });
    } catch (cause) {
      setStage({ loading: false, step: "engine", storage: null, error: messageOf(cause) });
    }
  };

  useEffect(() => {
    setStage({ loading: false, step: null, storage: null, error: "" });
    setComplete(false);
    if (open && home?._id && flow) void derive();
    // eslint-disable-next-line react-hooks/exhaustive-deps — derive on open only
  }, [open, home?._id, cameraCount]);

  if (!ownerHere) return null;
  const current = stage.step;
  const finished = complete ? wizardCompleteModel() : null;

  const refreshAndDerive = async () => {
    await onChanged?.();
    await derive();
  };

  return (
    <Dialog open={open} onClose={closeWizard} fullWidth maxWidth="sm">
      <DialogTitle>Set up your cameras</DialogTitle>
      <DialogContent>
        {stage.loading && <WaitingRow copy="Checking where you left off…" />}
        {stage.error && !stage.loading && (
          <EarnedAlert copy={stage.error} retryLabel="Try again" onRetry={derive} />
        )}
        {!stage.loading && !stage.error && finished && (
          <Box sx={{ mt: 2 }}>
            <Alert severity="success">{finished.title}</Alert>
            <Typography variant="body2" sx={{ color: "text.secondary", mt: 1 }}>{finished.body}</Typography>
          </Box>
        )}
        {!stage.loading && !stage.error && !finished && current && (
          <>
            <StepRail current={current} />
            {current === "engine" && (
              <EngineStep
                home={home} flow={flow}
                onConnected={() => refreshAndDerive()}
              />
            )}
            {current === "storage" && (
              <StorageStep
                home={home} flow={flow} storage={stage.storage}
                onSaved={() => refreshAndDerive()}
              />
            )}
            {current === "cameras" && (
              <CameraStep
                home={home} areas={areas} flow={flow}
                onCameraLanded={() => refreshAndDerive()}
              />
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={finished ? () => { closeWizard(); onChanged?.(); } : closeWizard}>
          {finished ? finished.actionLabel : "Pause — you can finish later"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default CameraBringUpWizard;
