// PORCH-304: the two-path setup model — pure helpers for the first-run
// wizard's shared flow. One store, two front doors: every helper here
// reads the single bootstrap progress record's status shape ({ steps,
// access, pathOfRecord }) and never invents a second source of truth.
// Pure module discipline: no socket, no DOM, no React import — node --test
// loads it without a loader.

/** The two front doors of record. `assisted` is the setup-with-assistant
 *  path (needs a tested provider before it assists); `wizard` is the
 *  shipped standard flow. Switching is a presentation transition: both
 *  read and write the same steps. */
export const SETUP_PATHS = ["wizard", "assisted"];

/** The gating steps every completion carries (Porchlight Server). */
export const GATING_STEPS = ["network", "account"];

/** The optional recorded steps: connecting a model, the remote-access
 *  decision. Neither gates completion — a zero-model, tunnel-free hub is
 *  a valid, earned setup. */
export const OPTIONAL_STEPS = ["model", "remote-access"];

/** The refusal codes beside which the Continue-with-standard-setup
 *  affordance renders. The assistant path refuses plainly when its
 *  connect-and-test gate fails or when no model profile stands behind the
 *  assistant's turn; the affordance always renders beside these, never
 *  against a successful turn. */
export const PROVIDER_REFUSAL_CODES = [
  "E_TORCH_PROVIDER_NOT_READY",
  "E_PROFILE_UNASSIGNED",
  "E_PROFILE_UNAVAILABLE",
  "E_PROVIDER_UNCONFIGURED",
  "E_TORCH_UNAVAILABLE",
];

/** True when the renderer hangs "Continue with standard setup" beside this refusal. */
export function providerRefused(code) {
  return PROVIDER_REFUSAL_CODES.includes(String(code ?? ""));
}

/**
 * The current step of the shared flow. Both paths read the same record,
 * so a mid-setup switch resumes at the first incomplete step and a
 * completed step never re-runs. Returns one of
 * "network" | "account" | "model" | "remote-access" | "landed".
 */
export function currentSetupStep(status) {
  const stepState = (step) => status?.steps?.[step]?.status;
  if (stepState("network") !== "complete") return "network";
  if (stepState("account") !== "complete") return "account";
  for (const step of OPTIONAL_STEPS) {
    if (stepState(step) !== "complete") return step;
  }
  return "landed";
}

/**
 * Resume decision: true when the owner is already past the named step —
 * a re-run never happens on either front door.
 */
export function stepCompleted(status, step) {
  return status?.steps?.[step]?.status === "complete";
}

/**
 * Whether the assisted path's conversation unlocks: a connected model —
 * the recorded model step or a live connected-model row — rides before the
 * assistant composes anything; until then the wizard shows the connect
 * step and the standard-setup affordance.
 */
export function assistantUnlocked(status, rows = null) {
  if (stepCompleted(status, "model")) return true;
  const modelRow = (rows ?? []).find((row) => row?.key === "connected-model");
  if (modelRow) return modelRow.state === "connected" || modelRow.state === "connected-unreachable";
  return false;
}

/** The earned-state rule of record: which row states render as failure. */
export const FAILED_ROW_STATES = ["failed", "down", "reachable-no", "connected-unreachable", "unreachable"];

/** A transient or optional state never renders as failure. */
export function rowIsFailure(row) {
  return FAILED_ROW_STATES.includes(row?.state);
}

/**
 * PORCH-322: the row-mark families of record. Every distinct row state the
 * read seam can carry resolves to its own mark family — the renderer maps
 * each family to its readable mark, and a state outside the map resolves to
 * "unread" so no known-good mark ever renders for an unknown state. The
 * done-class check mark renders HERE ONLY, for the literal "complete" —
 * never for a merely-ready or awaiting-owner state.
 */
export const ROW_MARK_FAMILIES = {
  complete: "done",
  ready: "ready",
  connected: "connected",
  "tunnel-enabled": "tunnel",
  "member-choice": "member-choice",
  "lan-enabled": "lan-serving",
  "declared-alternative": "declared",
  "not-configured": "earned-neutral",
  "in-progress": "underway",
  "not-connected": "underway",
  "not-created": "underway",
  "awaiting-tunnel": "underway",
  unverified: "underway",
};

/** The mark family for one rendered row: failure first (the earned-state
 *  failure law), then the state's own family, then the honest unread state. */
export function rowMarkFamilyOf(row) {
  if (rowIsFailure(row)) return "not-working";
  return ROW_MARK_FAMILIES[row?.state] ?? "unread";
}

/**
 * The tunnel-mark refinement (ac-4): a tunnel-enabled row whose Persistent
 * re-bind substate is "held" renders the held tone — the mark reflects the
 * tunnel's own state and never renders as fully complete.
 */
export function rowTunnelHeld(row) {
  const rebind = (row?.substates ?? []).find((sub) => sub?.key === "re-bind");
  return rebind?.state === "held";
}

/** The checker of record beside every verdict — the row names what produced it. */
export function checkerLabel(checker, assistantName = "the assistant") {
  if (checker === "assisted") return assistantName;
  if (checker === "wizard") return "Built-in check";
  return "Hub system";
}

/** The remote-access decisions the owner can declare (reachability of record). */
export const ACCESS_DECISIONS = [
  { decision: "tunnel", label: "Cloudflare tunnel", detail: "Runs by owner choice from the hub machine." },
  { decision: "alternative", label: "My own remote access", detail: "Your tool, for example Tailscale." },
  { decision: "not-configured", label: "No remote access", detail: "A LAN-only household is a valid, complete setup — nothing is missing." },
];

/** The access row of record for a status: the declared family or the earned not-configured state. */
export function accessStateOf(status) {
  return status?.access?.decision ?? "not-configured";
}

/** The declared remote-access label of record (the readout renders it). */
export function accessDecisionLabel(decision) {
  return ACCESS_DECISIONS.find((option) => option.decision === decision)?.label ?? null;
}

/**
 * PORCH-343 (PRD 3 / TS 3): the Remaining derivation of record — a derived
 * view over the ONE progress read the rows render (never a parallel calc,
 * never a second read). Genuinely undecided or incomplete steps only; a
 * decided optional step is decided, never remaining (the recorded
 * remote-access declaration and the recorded live model row both sit out),
 * and a fully decided record derives ZERO rows. An unread view (no rows of
 * record yet) derives zero too — nothing renders from a state the page
 * cannot read. Returns [{ key, label, kind }] with kind "incomplete"
 * (gating bootstrap steps) or "undecided" (optional steps still open).
 */
export function remainingStepsOf(view) {
  const rows = Array.isArray(view?.rows) ? view.rows : [];
  if (rows.length === 0) return [];
  const rowState = (key) => rows.find((row) => row?.key === key)?.state ?? null;
  const rowLabel = (key, fallback) => rows.find((row) => row?.key === key)?.label ?? fallback;
  const remaining = [];
  for (const gatingKey of ["hub-network", "owner-account"]) {
    if (rowState(gatingKey) && rowState(gatingKey) !== "complete") {
      remaining.push({ key: gatingKey, label: rowLabel(gatingKey, gatingKey === "hub-network" ? "Hub name & network" : "Owner account"), kind: "incomplete" });
    }
  }
  if (rowState("connected-model") === "not-connected") {
    remaining.push({ key: "connected-model", label: rowLabel("connected-model", "Connected model"), kind: "undecided" });
  }
  const decidedAccess = view?.access != null || rowState("remote-access") === "tunnel-enabled";
  if (!decidedAccess) {
    remaining.push({ key: "remote-access", label: rowLabel("remote-access", "Remote access"), kind: "undecided" });
  }
  return remaining;
}

/**
 * PORCH-343 ac-3: the connected-model row's LIVE state from the same view
 * the rows render — never a static derivation. Returns the row's own
 * state string ("connected" | "connected-unreachable" | "not-connected")
 * or null when the view carries no readable row (unknown, never guessed).
 */
export function connectedModelState(view) {
  return (Array.isArray(view?.rows) ? view.rows : [])
    .find((row) => row?.key === "connected-model")?.state ?? null;
}

/** The assisted path's own note action — only when the assistant path is on record or chosen. */
export function wantsAssistantPanel(path, status) {
  if (path === "assisted") return true;
  return status?.pathOfRecord === "assisted";
}
