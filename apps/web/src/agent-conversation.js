// PORCH-165: the member agent's conversation state machine — the pure half
// of the pane's intake (the live.js discipline for this surface: event
// application, idempotent settle, copy-on-write). The transport half rides
// agent-chat.js (the realtime.js twin); this module never touches a socket,
// so surfaces render its state anywhere it is fed.
//
// The closed envelope vocabulary (the hub's assemble contract):
// conversation.token {did, turnId, delta}, conversation.entry {did, entry},
// conversation.state {did, turnId, provenance}. Envelope internals are read
// field-by-field only — the state carries no did, endpoint, token, key, or
// secret-ref, so its renderer has nothing to leak.
// The closed envelope vocabulary of record (the hub's assemble contract).
export const CONVERSATION_EVENT_TYPES = [
  "conversation.token",
  "conversation.entry",
  "conversation.tool",
  "conversation.state",
];

/**
 * The conversation state machine (ac: event application, idempotent settle
 * — the live.js applyEvent discipline for this surface). Copy-on-write: an
 * envelope that changes nothing returns the SAME state. Envelope internals
 * are read field-by-field only — the state never carries `did`, endpoint,
 * token, or other envelope fields, so its renderer has nothing to leak.
 */
export function emptyConversationState() {
  return { entries: [], pending: {}, pendingOrder: [], provenanceByTurn: {} };
}

/** The history read (GET /agent/me/conversation) as application state:
 * rows are { entry, provenance } — the renderer prints entry fields only. */
export function conversationFromRead(read) {
  const rows = (Array.isArray(read?.entries) ? read.entries : [])
    .filter((entry) => entry?.id)
    .map((entry) => ({ entry, provenance: null }));
  return { ...emptyConversationState(), entries: rows };
}

function rowOf(entry, provenance) {
  return { entry: {
    id: entry.id, role: entry.role, text: typeof entry.text === "string" ? entry.text : "",
    topic: entry.topic ?? null, at: entry.at ?? null,
  }, provenance: provenance ?? null };
}

/** The one pending turn still streaming (FIFO of stream-opened turns). */
function lastPendingTurn(state) {
  const open = state.pendingOrder.filter((turnId) => typeof state.pending[turnId] === "string");
  return open.length ? open.at(-1) : null;
}

/** Apply one socket arrival. Unknown types are ignored — the vocabulary is
 * closed, never guessed at. PORCH-168: tool rows ride this wire as
 * conversation.tool (each entry the runtime loop appends — successes AND
 * refused tool calls), so the pane renders the turn's real tool activity
 * live and a refusal renders its plain language inline. */
export function applyConversationEvent(state, envelope) {
  if (!CONVERSATION_EVENT_TYPES.includes(envelope?.type)) return state;
  if (envelope.type === "conversation.token") {
    const { turnId, delta } = envelope;
    if (typeof turnId !== "string" || typeof delta !== "string" || !delta) return state;
    if (state.pending[turnId] === undefined) {
      return {
        ...state,
        pending: { ...state.pending, [turnId]: delta },
        pendingOrder: [...state.pendingOrder, turnId],
      };
    }
    return { ...state, pending: { ...state.pending, [turnId]: state.pending[turnId] + delta } };
  }
  if (envelope.type === "conversation.tool") {
    const entry = envelope.entry;
    if (!entry?.id) return state;
    if (state.entries.some((row) => row.entry.id === entry.id)) return state; // replay: idempotent
    return { ...state, entries: [...state.entries, rowOf(entry, null)] };
  }
  if (envelope.type === "conversation.entry") {
    const entry = envelope.entry;
    if (!entry?.id) return state;
    if (state.entries.some((row) => row.entry.id === entry.id)) return state; // replay: idempotent
    // A settled agent entry folds the turn it resolves — its provenance
    // (already arrived on the state wire) rides the row under the answer.
    const turnId = entry.role === "agent" ? lastPendingTurn(state) : null;
    return settleEntry(state, entry, turnId ? state.provenanceByTurn[turnId] ?? null : null, turnId);
  }
  if (envelope.type === "conversation.state") {
    const { turnId, provenance } = envelope;
    if (typeof turnId !== "string" || !provenance) return state;
    if (state.provenanceByTurn[turnId] === provenance) return state;
    return { ...state, provenanceByTurn: { ...state.provenanceByTurn, [turnId]: provenance } };
  }
  return state;
}

function settleEntry(state, entry, provenance, turnId = null) {
  const pending = { ...state.pending };
  let pendingOrder = state.pendingOrder;
  if (turnId && pending[turnId] !== undefined) {
    delete pending[turnId];
    pendingOrder = pendingOrder.filter((id) => id !== turnId);
  }
  return {
    ...state,
    entries: [...state.entries, rowOf(entry, provenance)],
    pending,
    pendingOrder,
  };
}

/**
 * The POST settle (the sending session's own response of record):
 * { turnId, user, answer, provenance, toolsUsed, toolEntries }. The pending
 * bubble folds into the settled answer; the turn's tool rows (PORCH-168 —
 * refusals included, so a send-only session still renders the refusal
 * inline) land idempotently beside them; a replay (the socket events
 * already landed the rows) dedupes by id and changes nothing — idempotent
 * at every order the wire can produce.
 */
export function settleTurn(state, result) {
  if (!result?.turnId) return state;
  const { turnId, user, answer, provenance, toolEntries } = result;
  // Provenance of the turn rides both rows' association and the map (a
  // socket-settled answer without it gains the line at the state event).
  let next = state.provenanceByTurn[turnId] === provenance || !provenance ? state : {
    ...state, provenanceByTurn: { ...state.provenanceByTurn, [turnId]: provenance },
  };
  for (const entry of Array.isArray(toolEntries) ? toolEntries : []) {
    next = appendTurnRow(next, entry, null, null);
  }
  next = appendTurnRow(next, user, null, turnId);
  next = appendTurnRow(next, answer, provenance ?? state.provenanceByTurn[turnId] ?? null, turnId);
  return next;
}

function appendTurnRow(state, entry, provenance, turnId) {
  if (!entry?.id) return state;
  const existing = state.entries.find((row) => row.entry.id === entry.id);
  if (existing) {
    // Replay dedupe: fill a missing provenance association, fold the turn
    // the response settles, and otherwise change nothing.
    const settled = provenance && !existing.provenance
      ? state.entries.map((row) => row === existing ? { ...row, provenance } : row)
      : state.entries;
    const pending = { ...state.pending };
    let pendingOrder = state.pendingOrder;
    if (turnId && pending[turnId] !== undefined) {
      delete pending[turnId];
      pendingOrder = pendingOrder.filter((id) => id !== turnId);
    }
    if (settled === state.entries && pendingOrder === state.pendingOrder && Object.keys(pending).length === Object.keys(state.pending).length) return state;
    return { ...state, entries: settled, pending, pendingOrder };
  }
  const pending = { ...state.pending };
  let pendingOrder = state.pendingOrder;
  if (turnId && pending[turnId] !== undefined) {
    delete pending[turnId];
    pendingOrder = pendingOrder.filter((id) => id !== turnId);
  }
  return { ...state, entries: [...state.entries, rowOf(entry, provenance)], pending, pendingOrder };
}

/** The typed degradation of record (an E_* code, the 503 classes): the pane
 * renders it NAMED via the memberStateCopy law — never silent, and never
 * confused with a transient transport loss. */
export function isProviderDegraded(error) {
  return error?.code === "E_PROVIDER_DEGRADED";
}

/**
 * PORCH-168: the inline refusal copy of a tool row. The tool entry's text is
 * the runtime loop's settled JSON outcome ({ok, result} or {ok, error}); a
 * refused call renders the hub's plain-language refusal verbatim inline —
 * never raw JSON, never an invented stand-in, never a fabricated success.
 * A successful (or unparseable) row returns null: tool activity is named,
 * not narrated.
 * @returns {string | null}
 */
export function toolRefusalCopy(entry) {
  if (entry?.role !== "tool" || typeof entry?.text !== "string") return null;
  try {
    const outcome = JSON.parse(entry.text);
    if (outcome?.ok === false && typeof outcome.error === "string" && outcome.error.length > 0) return outcome.error;
  } catch { /* unparseable — no copy invented */ }
  return null;
}
