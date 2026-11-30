// PORCH-170: the engine-connect dialog — the family face of pairing the
// camera engine. Modeled on AddCameraDiscoveryDialog (PORCH-160): discovery
// first, one confirm, refusals as earned plain-language states. The dialog
// scans the home for engines (step 1), the owner picks one and types the
// pairing code shown on the engine's own screen (step 2), and the owner's
// disconnect affordance lives in the same panel when the engine is already
// connected. Every copy line comes from engine-model.js — family-read, no
// wire vocabulary.
import React, { useEffect, useState } from "react";
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, Paper, Stack, TextField, Typography,
} from "@mui/material";
import { RefreshOutlined } from "@mui/icons-material";

import { ExplainedEmpty } from "./empty-state.jsx";
import { pairErrorModel, scanListModel } from "./engine-model.js";

const messageOf = (error) => error?.message || "That did not work. Please try again.";

function ScanRow({ row, picked, onPick }) {
  return (
    <Paper
      elevation={0}
      onClick={onPick}
      sx={{
        p: 1.5, mb: 1, borderRadius: 3, cursor: "pointer",
        border: "1px solid",
        borderColor: picked ? "primary.main" : "var(--porch-border)",
        bgcolor: "var(--porch-surface)",
      }}
    >
      <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>{row.label}</Typography>
      {row.detail && (
        <Typography variant="caption" sx={{ color: "text.secondary" }}>{row.detail}</Typography>
      )}
    </Paper>
  );
}

/**
 * The engine-connect dialog: step 1 scans and lists what it found near you
 * (the empty result carries the hub's fallback copy), step 2 confirms once —
 * pick the engine, type the pairing code the engine shows on its own screen,
 * and pair. Refusals render through pairErrorModel's earned copy and stay
 * until answered. When the engine is already connected, the dialog is the
 * owner's disconnect panel instead, with its own confirm step.
 */
export function AddEngineDialog({
  open, home, ownerHere, engine, onEngineChanged, closeDialog,
}) {
  const [checking, setChecking] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [scan, setScan] = useState({ ready: false, loading: false, error: "", rows: [], emptyCopy: "" });
  const [pickedId, setPickedId] = useState(null);
  const [code, setCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [beat, setBeat] = useState(null);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState("");

  const picked = scan.rows.find((row) => row.id === pickedId) ?? null;
  const busy = checking || scan.loading || pairing || disconnecting;

  const readScan = async () => {
    setScan({ ready: true, loading: true, error: "", rows: [], emptyCopy: "" });
    setPickedId(null);
    setCode("");
    setRefusal(null);
    try {
      const result = await engine.scan(home._id);
      const model = scanListModel({ scan: result });
      setScan({ ready: true, loading: false, error: "", rows: model.rows, emptyCopy: model.emptyCopy });
    } catch (cause) {
      setScan({ ready: true, loading: false, error: messageOf(cause), rows: [], emptyCopy: "" });
    }
  };

  const readStatus = async () => {
    setChecking(true);
    setStatusError("");
    setBeat(null);
    try {
      const status = await engine.status(home._id);
      setChecking(false);
      if (status?.state === "connected") {
        setBeat({ kind: "already-connected", name: status?.engine?.name ?? "" });
      } else {
        await readScan();
      }
    } catch (cause) {
      setChecking(false);
      setStatusError(messageOf(cause));
    }
  };

  useEffect(() => {
    // Every open starts fresh: the engine's state first — a connected engine
    // opens the disconnect panel, everything else opens the scan.
    setChecking(false);
    setStatusError("");
    setScan({ ready: false, loading: false, error: "", rows: [], emptyCopy: "" });
    setPickedId(null);
    setCode("");
    setPairing(false);
    setRefusal(null);
    setBeat(null);
    setDisconnectOpen(false);
    setDisconnecting(false);
    setDisconnectError("");
    if (open && home?._id && typeof engine?.status === "function") void readStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps — reset on open only
  }, [open, home?._id]);

  if (!ownerHere) return null;

  const pick = (row) => {
    setPickedId((_current) => (_current === row.id ? null : row.id));
    setCode("");
    setRefusal(null);
  };

  const submitPair = async () => {
    if (!picked) return;
    setPairing(true);
    setRefusal(null);
    try {
      const result = await engine.pair(home._id, { engineId: picked.id, code: code.trim() });
      setBeat({
        kind: result?.state === "degraded" ? "connected-degraded" : "connected",
        name: result?.engine?.name ?? picked.label,
        verified: result?.verified === true,
      });
      setPickedId(null);
      setCode("");
      await onEngineChanged?.();
    } catch (cause) {
      setRefusal(cause?.code ?? null);
    } finally {
      setPairing(false);
    }
  };

  const submitDisconnect = async () => {
    setDisconnecting(true);
    setDisconnectError("");
    try {
      const result = await engine.unpair(home._id);
      setBeat({
        kind: "disconnected",
        name: result?.engine?.name ?? beat?.name ?? "",
      });
      setDisconnectOpen(false);
      await onEngineChanged?.();
    } catch (cause) {
      setDisconnectError(messageOf(cause));
    } finally {
      setDisconnecting(false);
    }
  };

  const engineName = beat?.name || "the engine";

  return (
    <Dialog open={open} onClose={closeDialog} fullWidth maxWidth="sm">
      <DialogTitle>Camera engine</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
          The camera engine gathers your cameras — the live view, the recordings, the activity. Connect it to this home from here.
        </Typography>
        {checking && (
          <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 2 }}>
            <CircularProgress size={18} />
            <Typography variant="body2" sx={{ color: "text.secondary" }}>Checking the engine for this home…</Typography>
          </Stack>
        )}
        {statusError && (
          <Box sx={{ mt: 2 }}>
            <Alert severity="warning">{statusError}</Alert>
            <Button size="small" startIcon={<RefreshOutlined />} onClick={readStatus} sx={{ mt: 1 }}>Try again</Button>
          </Box>
        )}
        {beat?.kind === "already-connected" && (
          <>
            <Paper elevation={0} sx={{ p: 2, mt: 2, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>The camera engine is connected</Typography>
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                {beat.name ? `Connected: ${beat.name}` : "Your cameras gather through it right now."}
              </Typography>
              <Button size="small" sx={{ mt: 1 }} onClick={() => setDisconnectOpen(true)}>Disconnect the engine</Button>
            </Paper>
            {disconnectOpen && (
              <Paper elevation={0} sx={{ p: 2, mt: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Disconnect the engine?</Typography>
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  Cameras stop appearing here until the engine is connected again.
                </Typography>
                {disconnectError && <Alert severity="warning" sx={{ mt: 1.5 }}>{disconnectError}</Alert>}
                <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
                  <Button size="small" onClick={() => setDisconnectOpen(false)}>Keep it</Button>
                  <Button variant="contained" disabled={busy} onClick={submitDisconnect}>
                    {disconnecting ? <CircularProgress size={18} /> : "Disconnect"}
                  </Button>
                </Stack>
              </Paper>
            )}
          </>
        )}
        {beat?.kind === "disconnected" && (
          <Box sx={{ mt: 2 }}>
            <Alert severity="success">Disconnected — your cameras stop appearing until the engine is connected again.</Alert>
            <Button size="small" startIcon={<RefreshOutlined />} onClick={readScan} sx={{ mt: 1 }}>Connect it again</Button>
          </Box>
        )}
        {!checking && !statusError && !beat?.kind && scan.ready && (
          <>
            {scan.loading && (
              <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 2 }}>
                <CircularProgress size={18} />
                <Typography variant="body2" sx={{ color: "text.secondary" }}>Looking for the engine in this home…</Typography>
              </Stack>
            )}
            {scan.error && (
              <Box sx={{ mt: 2 }}>
                <Alert severity="warning">{scan.error}</Alert>
                <Button size="small" startIcon={<RefreshOutlined />} onClick={readScan} sx={{ mt: 1 }}>Look again</Button>
              </Box>
            )}
            {!scan.loading && !scan.error && scan.rows.length === 0 && (
              <Box sx={{ mt: 2 }}>
                <ExplainedEmpty
                  title="No engine showed up yet"
                  reason={scan.emptyCopy}
                />
                <Button size="small" startIcon={<RefreshOutlined />} onClick={readScan} sx={{ mt: 1.5 }}>Look again</Button>
              </Box>
            )}
            {!scan.loading && scan.rows.map((row) => (
              <ScanRow key={row.id ?? row.label} row={row} picked={row.id === pickedId} onPick={() => pick(row)} />
            ))}
            {picked && !beat?.kind && (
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
                {refusal !== null && <Alert severity="warning" sx={{ mt: 1.5 }}>{pairErrorModel(refusal).copy}</Alert>}
                <Button
                  variant="contained" fullWidth sx={{ mt: 1.5 }}
                  disabled={busy || !code.trim() || !picked.id}
                  onClick={submitPair}
                >
                  {pairing ? <CircularProgress size={18} /> : "Pair"}
                </Button>
              </Paper>
            )}
          </>
        )}
        {beat?.kind === "connected" && (
          <Alert severity="success" sx={{ mt: 2 }}>
            {`Connected — ${engineName} is gathering your cameras now. Everything appears on this page as it comes in.`}
            {!beat.verified && " The engine hasn't finished confirming yet, so cameras may take a moment to appear."}
          </Alert>
        )}
        {beat?.kind === "connected-degraded" && (
          <Alert severity="info" sx={{ mt: 2 }}>
            {`Connected — ${engineName} answered, but it's degraded right now, so some cameras may be missing or late until it's healthy again.`}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={closeDialog}>{beat ? "Done" : "Cancel"}</Button>
      </DialogActions>
    </Dialog>
  );
}

export default AddEngineDialog;
