// PORCH-170: the engine pairing surface's pure view model — the banner the
// Cameras surface renders for the camera engine's state, the scan rows, and
// the pairwise refusal copy. All copy lives here and stays family-read:
// the familyVocabularyOk rule is the sweep's of record (the same discipline
// as camera-model.js HEALTH_COPY, with the engine flow's own banned word
// set). No DOM, no React — the tests run these functions directly.

// The engine flow's family-copy law: no surface in this flow renders
// config, JSON, secret, port, URL, http(s), mqtt, or token vocabulary — and
// never a raw address (an engine row is "the engine found near you", not a
// wire endpoint).
const FORBIDDEN_ENGINE_VOCABULARY = /config|json|secret|token|mqtt|https?|\bport\b|\burl\b/i;

/** The raw-address class: an IPv4 address, with or without a trailing port number. */
const RAW_ADDRESS = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/;

/**
 * True when the text carries none of the engine flow's banned vocabulary.
 * Non-string inputs (absent fields) pass — nothing to read is nothing to ban.
 */
export function familyVocabularyOk(text) {
  if (typeof text !== "string") return true;
  return !FORBIDDEN_ENGINE_VOCABULARY.test(text) && !RAW_ADDRESS.test(text);
}

/** The hub's reason surfaces only in family-read language; anything else renders the model's own copy. */
function familyReason(text, fallback) {
  return (typeof text === "string" && text.trim() && familyVocabularyOk(text)) ? text : fallback;
}

const DEFAULT_EMPTY_COPY = "If your engine isn't listed, connect it with the pairing code shown on the engine's own screen.";

/**
 * The banner model for the Cameras surface from the hub's engine status
 * ({ state, engine, reason }).
 *  - unpaired → the banner explains the engine and offers "Connect it";
 *  - connected → null (no banner — the surface simply shows cameras);
 *  - degraded → the banner names the state and the repair path ("Reconnect it");
 *  - an unread status (nothing loaded, unknown shape) → null: the surface
 *    keeps its existing explained empty until the engine state is known.
 */
export function engineStateModel({ status } = {}) {
  const state = status?.state;
  if (state === "unpaired") {
    return {
      state: "unpaired",
      title: "The camera engine isn't connected yet",
      reason: "Every camera on this page — the live view, the recordings, the activity — gathers through the camera engine. Connect it to this home and everything appears here.",
      action: "Connect it",
    };
  }
  if (state === "degraded") {
    return {
      state: "degraded",
      title: "The camera engine is connected but degraded",
      reason: familyReason(
        status?.reason,
        "The engine isn't doing everything it should right now, so some cameras may be missing or late. Reconnect it to bring everything back.",
      ),
      action: "Reconnect it",
    };
  }
  return null;
}

/**
 * The scan's rows in family-read shape: each engine is "the engine found
 * near you" with its health in plain language. The row never carries the
 * wire vocabulary — name or "Unnamed engine", a health summary only when it
 * reads as family language — plus the fallback line for the empty scan.
 */
export function scanListModel({ scan } = {}) {
  const engines = Array.isArray(scan?.engines) ? scan.engines : [];
  const rows = engines.map((row) => ({
    id: row?.id ?? null,
    label: (typeof row?.name === "string" && row.name.trim()) || "Unnamed engine",
    detail: familyReason(row?.health?.summary, null),
  }));
  return {
    rows,
    emptyCopy: familyReason(scan?.fallback?.copy, DEFAULT_EMPTY_COPY),
  };
}

/** The refusal copy, per code class — identical in meaning across every surface. */
const PAIR_REFUSALS = {
  E_ENGINE_NOT_FOUND: "No engine answered that pairing code — find the code on the engine's own screen.",
  E_ENGINE_CODE_INVALID: "That code doesn't match what the engine is showing — check the engine's screen and try again.",
  E_ENGINE_CODE_EXPIRED: "That code has expired — the engine shows a fresh one on its screen.",
  E_ENGINE_CODE_USED: "That code was already used — the engine shows a fresh one on its screen.",
  E_NOT_PERMITTED: "Connecting the engine is the home owner's surface — ask them to do it.",
};

const PAIR_REFUSAL_FALLBACK = "That didn't work — check the engine's screen for a fresh pairing code and try again.";

/** Pairing refusals read as earned, plain-language states — never the wire's error JSON. */
export function pairErrorModel(code) {
  return {
    code: typeof code === "string" && code ? code : null,
    copy: PAIR_REFUSALS[code] ?? PAIR_REFUSAL_FALLBACK,
  };
}
