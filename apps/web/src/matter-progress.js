// PORCH-185: the app's Matter commissioning progress carrier. The hub is the
// network actor — every commissioning exchange runs on the home LAN — and the
// client only learns each phase through the live event channel (main.jsx
// forwards the envelopes here). The hub's phase names are machine vocabulary;
// the dialog maps them to family language before rendering, so PASE, CASE,
// attestation, and certificate words never reach an owner-facing surface.
const listeners = new Set();

/** Forward one hub control-plane envelope (`content`) to the subscribed view. */
export function publishMatterProgress(content) {
  const event = content && typeof content === "object" && typeof content.candidateId === "string"
    ? content
    : null;
  if (!event) return;
  for (const listener of [...listeners]) {
    try { listener(event); } catch { /* a broken listener never blocks the stream */ }
  }
}

/** Subscribe to progress; returns the unsubscribe function. */
export function subscribeMatterProgress(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The hub's phases in family language — loading, never a failure verdict. */
const PHASE_LABELS = {
  "pairing": "Found the device — pairing…",
  "setting-up": "Paired — setting it up…",
  "confirming": "Confirming the device's controls…",
};

export function matterPhaseLabel(phase) {
  return PHASE_LABELS[phase] ?? null;
}
