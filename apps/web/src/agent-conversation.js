// PORCH-165: the member agent's conversation state machine — the pure half
// of the pane's intake (the live.js discipline for this surface: event
// application, idempotent settle, copy-on-write). The transport half rides
// agent-chat.js (the realtime.js twin); this module never touches a socket,
// so surfaces render its state anywhere it is fed.
//
// The closed envelope vocabulary (the hub's assemble contract):
// conversation.token {did, turnId, delta}, conversation.entry {did, entry},
// conversation.state {did, turnId, provenance}, and — PORCH-181 — the
// activity family of record: conversation.thinking, conversation.
// tool_call_start/end (durations + status), conversation.provider_retry,
// conversation.turn_end. Envelope internals are read field-by-field only —
// the state carries no did, endpoint, token, key, or secret-ref, so its
// renderer has nothing to leak.
// The closed envelope vocabulary of record (the hub's assemble contract).
export const CONVERSATION_EVENT_TYPES = [
  "conversation.token",
  "conversation.entry",
  "conversation.tool",
  "conversation.state",
  "conversation.label",
  "conversation.thinking",
  "conversation.tool_call_start",
  "conversation.tool_call_end",
  "conversation.provider_retry",
  "conversation.turn_end",
  // PORCH-199 (pair 9): the brief in-conversation notice of record — the
  // agent's audited description write announces itself in the pane the
  // turn it happens.
  "conversation.notice",
  // PORCH-300: the never-silent compose degradation of record — the
  // agent could not compose the turn; the failure class and plain reason
  // render in the scroll (a degradation row, never a store entry: a
  // reload renders the history's own records).
  "conversation.degradation",
  // PORCH-288: the member's delete of record announces itself on the SAME
  // fan-out channel (both subscribed sessions' handlers receive it). It is
  // a lifecycle fact — rows, projects panel, the open pane's entry law —
  // so the state machine composes nothing from it (no branch below).
  "conversation.delete",
  // PORCH-330: the approval family's live re-render — a proposal's
  // decision (or its consumed mark) fans the control's CURRENT state on
  // the torch chat's own channel. The approval state is did-scoped, not
  // session-scoped: every conversation model of the actor composes it.
  "conversation.approval",
];

/** The closed family of activity events the hub relays live (PORCH-181). */
export const CONVERSATION_ACTIVITY_TYPES = new Set([
  "conversation.thinking",
  "conversation.tool_call_start",
  "conversation.tool_call_end",
  "conversation.provider_retry",
  "conversation.turn_end",
]);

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
      // PORCH-182: the sidebar's last-message preview (the server's own
      // projection over the one store; no parallel read, nothing invented).
      preview: typeof row.preview === "string" ? row.preview : null,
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
    preview: typeof conversation.preview === "string" ? conversation.preview : null,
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

/** PORCH-288: a member delete of record removes the row — copy-on-write,
 * idempotent (a row already gone returns the SAME list; the actor's own
 * application and the fan-out envelope of the same delete compose). */
export function conversationRowsAfterDelete(conversations, sessionId) {
  if (!Array.isArray(conversations) || typeof sessionId !== "string" || !sessionId) return conversations;
  const next = conversations.filter((row) => row.id !== sessionId);
  return next.length === conversations.length ? conversations : next;
}

/** PORCH-288: the entry law when the deleted conversation was the open
 * one — the member lands on their most-recent remaining conversation (the
 * list is recent-first), never a blank pane, never detached. */
export function conversationFallbackAfterDelete(conversations, sessionId) {
  return (Array.isArray(conversations) ? conversations : []).find((row) => row?.id && row.id !== sessionId)?.id ?? null;
}


/**
 * The conversation state machine (ac: event application, idempotent settle
 * — the live.js applyEvent discipline for this surface). Copy-on-write: an
 * envelope that changes nothing returns the SAME state. Envelope internals
 * are read field-by-field only — the state never carries `did`, endpoint,
 * token, or other envelope fields, so its renderer has nothing to leak.
 */
// The member's echo rows of record: the sent message renders immediately
// (the echo of record); the live user entry reconciles them by text+role.
let echoCounter = 0;
function echoId() {
  echoCounter += 1;
  return `echo-${echoCounter}`;
}

export function emptyConversationState() {
  // PORCH-280 (pair 15): the last-turn context measurement summary's
  // cache (`contextSummary`) — the gauge's data of record: the settle's
  // additive `conversation.state` frame updates it, and the most recent
  // cached summary composes the donut. Counts, labels, shares only.
  return { sessionId: null, label: null, hasMore: false, entries: [], topicIndex: [], pending: {}, pendingOrder: [], provenanceByTurn: {}, thinking: {}, retries: {}, contextSummary: null, approvals: {} };
}

/**
 * The echo of record (Brian, Dec 13, 2026 — "show user's message on send.
 * don't wait for response from agent to show the sent message."): the
 * sent message renders IMMEDIATELY as a local echo row — never waiting on
 * the agent's response, a store emission, or a socket arrival. The live
 * user entry reconciles it in place (same text, same role), without
 * duplication. `quote` (when quoted) rides the echo row for the reply
 * rendering — the association is presentational; the wire's reply field
 * is a named future ruling.
 */
export function echoMessage(state, text, at = null, quote = null) {
  if (typeof text !== "string" || text.trim().length === 0) return state;
  const carried = quote && typeof quote === "object" && typeof quote.snippet === "string" && quote.snippet
    ? { snippet: quote.snippet } : null;
  return {
    ...state,
    entries: [...state.entries, { entry: { id: echoId(), role: "user", text, at, echo: true, ...(carried ? { quote: carried } : {}) }, provenance: null }],
  };
}

/** Drop an unresolved echo row — a refused send never shows the member's words. */
export function dropEcho(state, text) {
  const index = state.entries.findIndex((row) => row.entry?.echo === true && row.entry.role === "user" && row.entry.text === text);
  return index === -1 ? state : { ...state, entries: state.entries.filter((_, at) => at !== index) };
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
    // PORCH-284: the page's complete session topic index of record — the
    // selector renders every topic of the session from it, never bounded
    // by the served messages window.
    topicIndex: (Array.isArray(page?.topics) ? page.topics : []).filter((row) => typeof row?.topic === "string" && row.topic),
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

/**
 * PORCH-236 ac-5: the reconnect fold — the re-attached wire resolves the
 * one store's current state, never a "resume" (nothing stopped, so nothing
 * resumes). The fresh page's rows and the pane's live rows merge deduped
 * by entry id (a row the page already carries stays once; a live row the
 * read raced arrives once), the order stays the store's own id order, and
 * the IN-FLIGHT turn state carries untouched — the pending streams, the
 * thinking markers, the provenance associations, and the retry counts all
 * ride, so the turn's live composition continues on the folded view. A
 * page for another conversation returns the state unchanged (the routing
 * law the envelopes carry).
 */
export function foldConversationPage(state, page, sessionId) {
  if (state.sessionId !== (sessionId ?? null)) return state;
  const loaded = conversationFromEntriesPage(page, sessionId);
  const pageIds = new Set(loaded.entries.map((row) => row.entry.id));
  const stateIds = new Set(state.entries.map((row) => row.entry.id).filter((id) => typeof id === "string"));
  const carried = [];
  for (const row of state.entries) {
    const id = row.entry?.id;
    if (typeof id === "string" && pageIds.has(id)) continue;
    if (typeof id === "string") stateIds.add(id);
    carried.push(row);
  }
  const entries = [...carried, ...loaded.entries].sort((a, b) => String(a.entry.id).localeCompare(String(b.entry.id)));
  // Idempotent: an identical re-resolution folds nothing (the fold is
  // copy-on-write, like every intake here).
  const same = entries.length === state.entries.length
    && entries.every((row, index) => JSON.stringify(row) === JSON.stringify(state.entries[index]))
    && Boolean(page?.hasMore) === state.hasMore
    && (loaded.label ?? null) === (state.label ?? null)
    && JSON.stringify(loaded.topicIndex) === JSON.stringify(state.topicIndex ?? []);
  if (same) return state;
  return {
    ...state,
    entries,
    ...(loaded.label ?? null) !== null ? { label: loaded.label } : {},
    hasMore: Boolean(page?.hasMore),
    // PORCH-284: the fold's page carries the complete session topic index
    // — the fold keeps it current like the label and the window.
    topicIndex: loaded.topicIndex,
    // The in-flight live turn state rides untouched: the fold is the store
    // resolving, never a reset of the composing turn.
    pending: state.pending,
    pendingOrder: state.pendingOrder,
    provenanceByTurn: state.provenanceByTurn,
    thinking: state.thinking,
    retries: state.retries,
  };
}

function rowEntry(entry, extras = null) {
  return {
    id: entry.id, role: entry.role, text: typeof entry.text === "string" ? entry.text : "",
    topic: entry.topic ?? null, at: entry.at ?? null,
    // PORCH-190: the tool entry's own tool name and call args ride the row
    // — the workspace_deliver delivery window renders the file row from
    // these (the wire projection re-enters the call's argument payload of
    // record); every other tool row is unchanged.
    ...(entry.tool ? { tool: entry.tool, ...(entry.args && typeof entry.args === "object" ? { args: entry.args } : {}) } : {}),
    // The steered flag (the steering seam's arrival confirmation, riding
    // the envelope) and the reply quote ride the row for presentational
    // rendering only.
    ...(extras && extras.steered === true ? { steered: true } : {}),
    ...(entry.steered === true ? { steered: true } : {}),
    ...(entry.quote && typeof entry.quote === "object" ? { quote: entry.quote } : {}),
  };
}

function rowOf(entry, provenance, streamId = null, turnId = null, extras = null) {
  return {
    entry: rowEntry(entry, extras), provenance: provenance ?? null,
    ...(streamId ? { streamId } : {}),
    ...(turnId ? { turnId } : {}),
  };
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

/** PORCH-280 (pair 15): the settle context summary's shape guard —
 * counts, labels, and shares only; a frame that does not validate
 * composes nothing (never a guess). */
function isContextSummary(summary) {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return false;
  if (typeof summary.budget !== "number" || summary.budget < 1) return false;
  if (typeof summary.total !== "number" || summary.total < 0) return false;
  if (typeof summary.percent !== "number" || summary.percent < 0) return false;
  if (!["green", "yellow", "red"].includes(summary.band)) return false;
  if (!Array.isArray(summary.rows) || summary.rows.length === 0) return false;
  return summary.rows.every((row) => row && typeof row.label === "string" && typeof row.tokens === "number");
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
    return {
      ...state,
      pending: { ...state.pending, [turnId]: (state.pending[turnId] ?? "") + delta },
      pendingOrder: state.pending[turnId] !== undefined ? state.pendingOrder : [...state.pendingOrder, turnId],
      ...clearThinking(state, turnId),
    };
  }
  if (envelope.type === "conversation.tool") {
    const entry = envelope.entry;
    if (!entry?.id) return state;
    if (state.entries.some((row) => row.entry.id === entry.id)) return state; // replay: idempotent
    return { ...state, entries: [...state.entries, rowOf(entry, null, target)] };
  }
  // PORCH-330: the approval family's decision state (or consumed mark) —
  // an approval is did-scoped, not session-scoped: the envelope carries no
  // session, so the session routing passes it through and EVERY
  // conversation model of the actor composes the same control state.
  if (envelope.type === "conversation.approval") {
    const approval = approvalStateOf(envelope.approval);
    if (!approval) return state;
    const current = state.approvals?.[approval.id];
    if (current && JSON.stringify(current) === JSON.stringify(approval)) return state; // idempotent
    return { ...state, approvals: { ...(state.approvals ?? {}), [approval.id]: approval } };
  }
  // PORCH-199 (pair 9): the brief in-conversation notice — the agent's
  // audited description write announces itself in the pane the turn it
  // happens (a notice row in the scroll, never a store entry: a reload
  // renders the history's own records, the write's tool row among them).
  if (envelope.type === "conversation.notice") {
    const text = typeof envelope.text === "string" && envelope.text.trim() ? envelope.text.trim() : null;
    const noticeId = envelope.turnId ?? `notice-${envelope.notice ?? "updated"}`;
    if (!text || state.entries.some((row) => row.noticeId === noticeId)) return state; // replay: idempotent
    return {
      ...state,
      entries: [...state.entries, { noticeId, entry: { id: noticeId, notice: true, noticeKind: envelope.notice ?? "updated", text, at: envelope.at ?? null } }],
    };
  }
  // PORCH-300: the never-silent compose degradation — a compose-stage
  // failure renders NAMED in the scroll (the failure class + the hub's
  // own plain-language line), never a silent empty settle: the row lands
  // before the turn_end folds the composing state, and a replay appends
  // nothing (idempotent on the turn).
  if (envelope.type === "conversation.degradation") {
    const turnId = typeof envelope.turnId === "string" ? envelope.turnId : null;
    const text = typeof envelope.message === "string" ? envelope.message.trim() : "";
    const degradationId = turnId ? `degradation-${turnId}` : `degradation-${envelope.at ?? "unknown"}`;
    if (!text || state.entries.some((row) => row.degradationId === degradationId)) return state; // replay: idempotent
    return {
      ...state,
      entries: [...state.entries, { degradationId, entry: { id: degradationId, degradation: true, code: typeof envelope.code === "string" ? envelope.code : null, text, at: envelope.at ?? null } }],
    };
  }
  if (envelope.type === "conversation.entry") {
    const entry = envelope.entry;
    if (!entry?.id) return state;
    // The steering seam's arrival confirmation rides the ENVELOPE (the
    // fan-out emits the steered fact beside the entry) — the row carries
    // it for the added-context rendering.
    const carried = envelope.steered === true || entry.steered === true ? { steered: true } : {};
    // The echo of record reconciles: the sent message already rendered
    // locally, so the live user entry replaces its echo row IN PLACE —
    // the member's words never sit twice on the pane.
    const echoIndex = entry.role === "user"
      ? state.entries.findIndex((row) => row.entry?.echo === true && row.entry.text === entry.text)
      : -1;
    if (entry.role === "user" && echoIndex !== -1) {
      return { ...state, entries: state.entries.map((row, at) => (at === echoIndex ? rowOf(entry, null, target, null, carried) : row)) };
    }
    if (state.entries.some((row) => row.entry.id === entry.id)) {
      // Replay: a row already carries this id — the steered fact backfills
      // for the added-context rendering, nothing else changes.
      const needsSteered = Object.keys(carried).length > 0;
      if (!needsSteered) return state;
      return { ...state, entries: state.entries.map((row) => (row.entry.id === entry.id ? rowOf(entry, null, target, row.turnId ?? null, carried) : row)) };
    }
    // A settled agent entry folds the turn it resolves — its provenance
    // (already arrived on the state wire) rides the row under the answer.
    const turnId = entry.role === "agent" ? lastPendingTurn(state) : null;
    return settleEntry(state, entry, turnId ? state.provenanceByTurn[turnId] ?? null : null, turnId, target, carried);
  }
  if (envelope.type === "conversation.state") {
    const { turnId, provenance, context } = envelope;
    if (typeof turnId !== "string" || !provenance) return state;
    // PORCH-182: the state wire may land after the entry it settles (the
    // fan-out emits the agent entry first) — the association backfills the
    // turn's settled row in place (idempotent, the row already carrying
    // the association unchanged). The surface's model line reads the row.
    // The carried provenance compares BY VALUE (an equal replay is the
    // same state, never a mutation).
    const carried = state.provenanceByTurn[turnId];
    const sameAs = carried ? JSON.stringify(carried) === JSON.stringify(provenance) : carried === provenance;
    const needsBackfill = !sameAs
      || state.entries.some((row) => row.turnId === turnId && !row.provenance);
    if (!needsBackfill) return state;
    // PORCH-280 (pair 15): the settle's additive measurement summary
    // updates the gauge's cached last-turn summary (counts, labels, and
    // shares only; a shape that does not validate composes nothing).
    const contextSummary = isContextSummary(context) ? context : state.contextSummary ?? null;
    return {
      ...state,
      contextSummary,
      provenanceByTurn: { ...state.provenanceByTurn, [turnId]: provenance },
      entries: state.entries.map((row) => (row.turnId === turnId && !row.provenance ? { ...row, provenance } : row)),
    };
  }
  // PORCH-181: the activity family. Thinking marks the turn's round so the
  // pane renders "the agent is composing" before any token; the streamed
  // tokens supersede it. A provider retry renders its count per turn. The
  // turn_end folds a stopped turn's still-empty pending bubble (its
  // partial content, when there was any, arrived as the agent entry).
  if (CONVERSATION_ACTIVITY_TYPES.has(envelope.type)) {
    if (envelope.type === "conversation.thinking") {
      const turnId = envelope.turnId;
      if (typeof turnId !== "string") return state;
      if (state.thinking[turnId] === true) return state;
      return { ...state, thinking: { ...state.thinking, [turnId]: true } };
    }
    if (envelope.type === "conversation.tool_call_start" || envelope.type === "conversation.tool_call_end") {
      // The tool activity renders from its stream entry (conversation.tool)
      // — the start/end family carries durations and status for the
      // surface that rides them; the state changes nothing it already holds.
      return state;
    }
    if (envelope.type === "conversation.provider_retry") {
      const turnId = typeof envelope.turnId === "string" ? envelope.turnId : null;
      if (!turnId) return state;
      const count = (state.retries[turnId] ?? 0) + 1;
      return { ...state, retries: { ...state.retries, [turnId]: count } };
    }
    if (envelope.type === "conversation.turn_end") {
      const turnId = typeof envelope.turnId === "string" ? envelope.turnId : null;
      if (!turnId) return state;
      if (envelope.reason !== "member" && envelope.reason !== "cap") {
        // PORCH-182: the failed turn's settle — the hub folds a refused
        // turn with the settled+empty shape (nothing further rides that
        // turnId), so its composing state and streaming bubble settle too.
        if (envelope.reason !== "settled" || envelope.empty !== true) return state;
        if (state.thinking[turnId] !== true && state.pending[turnId] === undefined
          && !state.pendingOrder.includes(turnId)) return state;
      } else if (envelope.reason === "member" && state.pending[turnId] === undefined && !state.thinking[turnId]) return state;
      const pending = { ...state.pending };
      let pendingOrder = state.pendingOrder;
      if (pending[turnId] !== undefined) {
        delete pending[turnId];
        pendingOrder = pendingOrder.filter((id) => id !== turnId);
      }
      const thinking = { ...state.thinking };
      delete thinking[turnId];
      const retries = { ...state.retries };
      delete retries[turnId];
      return { ...state, pending, pendingOrder, thinking, retries };
    }
    return state;
  }
  return state;
}

function clearThinking(state, turnId) {
  if (!state.thinking?.[turnId]) return {};
  const thinking = { ...state.thinking };
  delete thinking[turnId];
  return { thinking };
}

function settleEntry(state, entry, provenance, turnId = null, streamId = null, extras = null) {
  const pending = { ...state.pending };
  let pendingOrder = state.pendingOrder;
  if (turnId && pending[turnId] !== undefined) {
    delete pending[turnId];
    pendingOrder = pendingOrder.filter((id) => id !== turnId);
  }
  const thinking = { ...state.thinking };
  if (turnId) delete thinking[turnId];
  const retries = { ...state.retries };
  if (turnId) delete retries[turnId];
  return {
    ...state,
    entries: [...state.entries, rowOf(entry, provenance, streamId, turnId ?? null, extras)],
    pending,
    pendingOrder,
    thinking,
    retries,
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

// ---------------------------------------------------------------------------
// PORCH-330: the approval-control family. One normalized approval state
// per proposal id — the ledger, the live fan-out, and the settle response
// all compose into it (one approval state per id), and the chat's tool
// rows resolve the interactive control from it. The DID fields of the
// ledger rows (`proposedBy`, `decidedBy` raw refs) NEVER compose in: the
// state carries the actor's resolved name only, nothing a row could leak.
// ---------------------------------------------------------------------------

const APPROVAL_STATUSES = Object.freeze(["pending", "approved", "refused", "consumed"]);

/** The normalized approval-state row of record. Unknown shapes compose nothing. */
export function approvalStateOf(raw) {
  if (!raw || typeof raw.id !== "string" || !raw.id) return null;
  if (!APPROVAL_STATUSES.includes(raw.status)) return null;
  return {
    id: raw.id,
    status: raw.status,
    action: typeof raw.action === "string" ? raw.action : null,
    rendered: typeof raw.rendered === "string" ? raw.rendered : null,
    agent: typeof raw.agent === "string" ? raw.agent : null,
    proposedAt: raw.proposedAt ?? null,
    decidedAt: raw.decidedAt ?? null,
    appliedAt: raw.appliedAt ?? null,
    decidedBy: typeof raw.decidedBy === "string" && !raw.decidedBy.includes(":") ? raw.decidedBy : null,
    // PORCH-341: the decision report's named fallback state — the
    // silent-decision posture renders honestly on the control when the
    // proposing agent's report could not compose (never a synthetic
    // reply; the decision stands as recorded).
    report: raw.report?.state === "uncomposed" ? { state: "uncomposed", reason: typeof raw.report.reason === "string" ? raw.report.reason : null } : null,
  };
}

/** The approvals ledger read (GET /agent/me/torch/approvals) as the
 *  control's status map, keyed by proposal id (the ledger's did fields
 *  never compose in — `decidedBy` carries the resolved name only). */
export function approvalStatesFromLedger(read) {
  const rows = Array.isArray(read?.approvals) ? read.approvals : Array.isArray(read) ? read : [];
  const states = {};
  for (const row of rows) {
    const state = approvalStateOf({
      ...row,
      id: row._id ?? row.id,
      decidedBy: typeof row?.decidedBy === "string" && !row.decidedBy.includes(":") ? row.decidedBy : null,
    });
    if (state) states[state.id] = state;
  }
  return states;
}

/** The proposal a propose_admin_action tool row carried (the runtime's
 *  settled JSON outcome: { ok, result: { approvalId, status, rendered, action } }). */
export function approvalProposalOf(entry) {
  if (entry?.role !== "tool" || entry?.tool !== "propose_admin_action" || typeof entry?.text !== "string") return null;
  try {
    const outcome = JSON.parse(entry.text);
    const result = outcome?.ok === true ? outcome.result : null;
    if (!result || typeof result.approvalId !== "string" || !result.approvalId) return null;
    return approvalStateOf({
      id: result.approvalId,
      status: typeof result.status === "string" ? result.status : "pending",
      action: result.action,
      rendered: result.rendered,
    });
  } catch { return null; }
}

/**
 * The interactive control's resolved approval for one tool row:
 *  - propose_admin_action: the proposal the row carried, its status
 *    composed with the family's current state (the fan-out after it);
 *  - apply_admin_action on a refusal (the shipped plain-language copy):
 *    the pending control renders inline beside the refusal — the state
 *    map first, then the proposal the conversation itself carried (the
 *    gate only refuses an apply whose proposal the conversation holds);
 *    an unresolvable proposal composes nothing.
 * @returns {object | null} { proposal, machine, status, decidedBy }
 */
export function approvalRowFor(entry, { state, entries = [] } = {}) {
  if (entry?.role !== "tool") return null;
  const approvalStates = state?.approvals && typeof state.approvals === "object" ? state.approvals : {};
  const resolveFromState = (id, proposal, machineFields) => {
    const current = approvalStates[id];
    if (current && APPROVAL_STATUSES.includes(current.status) && current.id === id) {
      return {
        proposal: { id, rendered: current.rendered ?? proposal?.rendered ?? null, action: current.action ?? proposal?.action ?? null },
        machine: machineFields,
        status: current.status,
        decidedBy: current.decidedBy ?? null,
        // PORCH-341: the silent-decision posture's named fallback state
        // rides through to the control row.
        ...(current.report ? { report: current.report } : {}),
      };
    }
    return proposal
      ? { proposal: { id, rendered: proposal.rendered ?? null, action: proposal.action ?? null }, machine: machineFields, status: proposal.status, decidedBy: null }
      : null;
  };
  if (entry.tool === "propose_admin_action") {
    const proposal = approvalProposalOf(entry);
    if (!proposal) return null;
    const machine = {
      proposalId: proposal.id,
      action: (entry.args && typeof entry.args === "object" && typeof entry.args.action === "string" ? entry.args.action : null) ?? proposal.action,
      fields: entry.args && typeof entry.args === "object" && entry.args.detail && typeof entry.args.detail === "object" ? Object.keys(entry.args.detail) : [],
    };
    return resolveFromState(proposal.id, proposal, machine);
  }
  if (entry.tool === "apply_admin_action") {
    if (!toolRefusalCopy(entry)) return null; // the refusal renders the pending control beside it
    const id = entry.args && typeof entry.args === "object" && typeof entry.args.approvalId === "string" ? entry.args.approvalId : null;
    if (!id) return null;
    const machine = {
      proposalId: id,
      action: typeof entry.args.action === "string" ? entry.args.action : (approvalStates[id]?.action ?? null),
      fields: entry.args && typeof entry.args === "object" && entry.args.detail && typeof entry.args.detail === "object" ? Object.keys(entry.args.detail) : [],
    };
    const current = approvalStates[id];
    if (current && APPROVAL_STATUSES.includes(current.status) && current.id === id) {
      return { proposal: { id, rendered: current.rendered ?? null, action: current.action ?? machine.action }, machine, status: current.status, decidedBy: current.decidedBy ?? null, ...(current.report ? { report: current.report } : {}) };
    }
    // The proposal the conversation itself carried (the gate refuses the
    // apply of a proposal the conversation holds): the newest matching
    // propose row that is still pending renders inline.
    const carried = entries
      .filter((row) => row.entry?.role === "tool" && row.entry.tool === "propose_admin_action")
      .map((row) => approvalProposalOf(row.entry))
      .filter((proposal) => proposal && proposal.id === id).at(-1);
    if (carried && carried.status === "pending") {
      return { proposal: { id, rendered: carried.rendered ?? null, action: carried.action ?? machine.action }, machine, status: "pending", decidedBy: null };
    }
    return null;
  }
  return null;
}
