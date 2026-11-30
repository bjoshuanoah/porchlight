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
  "conversation.label",
];

/** The member's standing conversation of record (the pre-172 single pane):
 * the hub's session coalescing id — untagged pre-session history reads here. */
export const CONVERSATION_DEFAULT_ID = "default";

/**
 * PORCH-174: the guided personality draft markers of record (the member
 * surface's copy of the hub's literals — the closed-vocabulary discipline
 * both sides test-pin). The agent lands its plain-language draft between
 * them; the renderers strip them (internals render nowhere) and the pane
 * offers the draft as a confirmable card. Confirmation rides the one
 * personality write path (PUT /agent/me/personality).
 */
export const PERSONALITY_DRAFT_OPEN = "PERSONALITY-DRAFT-BEGINS";
export const PERSONALITY_DRAFT_CLOSE = "PERSONALITY-DRAFT-ENDS";

/** The last complete draft of a reply, plain text (null when none). */
export function personalityDraftOf(text) {
  if (typeof text !== "string") return null;
  const spans = [...text.matchAll(new RegExp(`${PERSONALITY_DRAFT_OPEN}([\\s\\S]*?)${PERSONALITY_DRAFT_CLOSE}`, "g"))];
  const last = spans.at(-1)?.[1];
  return last ? last.trim() : null;
}

/** The reply's rendered text: draft markers and marker runs stripped — internals render nowhere. */
export function stripPersonalityDrafts(text) {
  if (typeof text !== "string") return text;
  return text
    .replace(new RegExp(`${PERSONALITY_DRAFT_OPEN}[\\s\\S]*?${PERSONALITY_DRAFT_CLOSE}`, "g"), "")
    .replace(new RegExp(`${PERSONALITY_DRAFT_OPEN}|${PERSONALITY_DRAFT_CLOSE}`, "g"), "")
    .trim();
}

/**
 * The conversation list of record (GET /agent/me/conversations) as
 * application rows: recent-first, family-facing fields only (a historical
 * origin row renders in place, PORCH-176: the fork left the surface and a
 * branched conversation keeps its provenance as shipped — nothing
 * rewritten).
 */
export function conversationsFromList(read) {
  return sortConversations((Array.isArray(read?.conversations) ? read.conversations : [])
    .filter((row) => typeof row?.id === "string" && row.id)
    .map((row) => ({
      id: row.id,
      label: typeof row.label === "string" ? row.label : null,
      createdAt: row.createdAt ?? null,
      updatedAt: row.updatedAt ?? null,
      origin: row.origin && typeof row.origin.session === "string" ? { session: row.origin.session, entry: row.origin.entry ?? null } : null,
    })));
}

function sortConversations(rows) {
  return [...rows].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""))
    || String(b.id).localeCompare(String(a.id)));
}

/** One create/rename result joins the list (replace-or-prepend), recent-first. */
export function upsertConversationRow(conversations, conversation) {
  if (!conversation?.id) return conversations;
  const row = {
    id: conversation.id,
    label: typeof conversation.label === "string" ? conversation.label : null,
    createdAt: conversation.createdAt ?? null,
    updatedAt: conversation.updatedAt ?? null,
    origin: conversation.origin && typeof conversation.origin.session === "string" ? { session: conversation.origin.session, entry: conversation.origin.entry ?? null } : null,
  };
  return sortConversations([...conversations.filter((c) => c.id !== row.id), row]);
}

/** A label of record (agent naming or member rename) updates the list live. */
export function conversationRowsAfterLabel(conversations, sessionId, label) {
  if (typeof sessionId !== "string" || typeof label !== "string") return conversations;
  let touched = false;
  const next = conversations.map((row) => {
    if (row.id !== sessionId) return row;
    if (row.label === label && String(row.updatedAt ?? "") !== "") return row;
    touched = true;
    return { ...row, label };
  });
  return touched ? sortConversations(next) : conversations;
}

/** Activity in ANY of the member's conversations stamps the list position
 * (the recent-first list is a projection over the session index). */
export function conversationRowsAfterActivity(conversations, sessionId, at) {
  if (typeof sessionId !== "string" || !at) return conversations;
  let touched = false;
  const next = conversations.map((row) => {
    if (row.id !== sessionId) return row;
    if (String(row.updatedAt ?? "").localeCompare(at) >= 0) return row;
    touched = true;
    return { ...row, updatedAt: at };
  });
  return touched ? sortConversations(next) : conversations;
}


/**
 * The conversation state machine (ac: event application, idempotent settle
 * — the live.js applyEvent discipline for this surface). Copy-on-write: an
 * envelope that changes nothing returns the SAME state. Envelope internals
 * are read field-by-field only — the state never carries `did`, endpoint,
 * token, or other envelope fields, so its renderer has nothing to leak.
 */
export function emptyConversationState() {
  return { sessionId: null, label: null, hasMore: false, entries: [], pending: {}, pendingOrder: [], provenanceByTurn: {} };
}

/** The history read (GET /agent/me/conversation) as application state:
 * rows are { entry, provenance } — the renderer prints entry fields only. */
export function conversationFromRead(read) {
  const rows = (Array.isArray(read?.entries) ? read.entries : [])
    .filter((entry) => entry?.id)
    .map((entry) => ({ entry: rowEntry(entry), provenance: null }));
  return { ...emptyConversationState(), sessionId: read?.session?.id ?? null, label: read?.session?.label ?? null, entries: rows };
}

/**
 * One page of one conversation's history (GET /agent/me/conversations/:id/entries,
 * PORCH-172) as application state: the newest window first, `hasMore` from
 * the read, the conversation's own id so the live envelope routing holds.
 */
export function conversationFromEntriesPage(page, sessionId) {
  const rows = (Array.isArray(page?.entries) ? page.entries : [])
    .filter((entry) => entry?.id)
    .map((entry) => ({ entry: rowEntry(entry), provenance: null, streamId: entry.session ?? sessionId ?? null }));
  return {
    ...emptyConversationState(),
    sessionId: sessionId ?? null,
    label: page?.session?.label ?? null,
    hasMore: Boolean(page?.hasMore),
    entries: rows,
  };
}

/**
 * An older page folds in front (the "load earlier" boundary): deduped by
 * id, ordering kept chronological, `hasMore` rides the page of record —
 * copy-on-write, nothing guessed.
 */
export function prependConversationPage(state, page, sessionId) {
  if (state.sessionId !== (sessionId ?? null)) return state;
  const older = (Array.isArray(page?.entries) ? page.entries : [])
    .filter((entry) => entry?.id && !state.entries.some((row) => row.entry.id === entry.id))
    .map((entry) => ({ entry: rowEntry(entry), provenance: null, streamId: entry.session ?? sessionId ?? null }));
  if (!older.length && Boolean(page?.hasMore) === state.hasMore) return state;
  return {
    ...state,
    entries: [...older.slice().reverse().concat(state.entries).sort((a, b) => String(a.entry.id).localeCompare(String(b.entry.id)))],
    hasMore: Boolean(page?.hasMore),
  };
}

function rowEntry(entry) {
  return {
    id: entry.id, role: entry.role, text: typeof entry.text === "string" ? entry.text : "",
    topic: entry.topic ?? null, at: entry.at ?? null,
  };
}

function rowOf(entry, provenance, streamId = null) {
  return { entry: rowEntry(entry), provenance: provenance ?? null, ...(streamId ? { streamId } : {}) };
}

/** The conversation this envelope belongs to (routing only; never state). */
function envelopeSession(envelope, entry = null) {
  return envelope?.session ?? entry?.session ?? null;
}

/** The one pending turn still streaming (FIFO of stream-opened turns). */
function lastPendingTurn(state) {
  const open = state.pendingOrder.filter((turnId) => typeof state.pending[turnId] === "string");
  return open.length ? open.at(-1) : null;
}

/** Apply one socket arrival. Unknown types are ignored — the vocabulary is
 * closed, never guessed at. PORCH-172: every envelope names its conversation
 * (`session`); an envelope for ANOTHER conversation of the member's changes
 * nothing here — the pane renders its own conversation, the member's list
 * rides its own activity seam (the fan-out is member-scoped: the member
 * receives everything, each conversation renders its own). PORCH-168: tool
 * rows ride this wire as conversation.tool (each entry the runtime loop
 * appends — successes AND refused tool calls), so the pane renders the
 * turn's real tool activity live and a refusal renders its plain language
 * inline. */
export function applyConversationEvent(state, envelope) {
  if (!CONVERSATION_EVENT_TYPES.includes(envelope?.type)) return state;
  const sid = state.sessionId;
  const target = envelope.type === "conversation.label"
    ? envelope.session
    : envelopeSession(envelope, envelope.entry);
  if (sid !== null && target !== null && target !== sid) return state;
  if (envelope.type === "conversation.label") {
    if (typeof envelope.label !== "string" || !envelope.label) return state;
    if (state.label === envelope.label) return state;
    return { ...state, label: envelope.label };
  }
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
    return { ...state, entries: [...state.entries, rowOf(entry, null, target)] };
  }
  if (envelope.type === "conversation.entry") {
    const entry = envelope.entry;
    if (!entry?.id) return state;
    if (state.entries.some((row) => row.entry.id === entry.id)) return state; // replay: idempotent
    // A settled agent entry folds the turn it resolves — its provenance
    // (already arrived on the state wire) rides the row under the answer.
    const turnId = entry.role === "agent" ? lastPendingTurn(state) : null;
    return settleEntry(state, entry, turnId ? state.provenanceByTurn[turnId] ?? null : null, turnId, target);
  }
  if (envelope.type === "conversation.state") {
    const { turnId, provenance } = envelope;
    if (typeof turnId !== "string" || !provenance) return state;
    if (state.provenanceByTurn[turnId] === provenance) return state;
    return { ...state, provenanceByTurn: { ...state.provenanceByTurn, [turnId]: provenance } };
  }
  return state;
}

function settleEntry(state, entry, provenance, turnId = null, streamId = null) {
  const pending = { ...state.pending };
  let pendingOrder = state.pendingOrder;
  if (turnId && pending[turnId] !== undefined) {
    delete pending[turnId];
    pendingOrder = pendingOrder.filter((id) => id !== turnId);
  }
  return {
    ...state,
    entries: [...state.entries, rowOf(entry, provenance, streamId)],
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
  // The sending session's own response of record: a settle for ANOTHER
  // conversation of the member's never touches this pane's state (the
  // routing law the envelopes carry).
  if (state.sessionId !== null && result.session !== undefined && result.session !== null && result.session !== state.sessionId) return state;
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
