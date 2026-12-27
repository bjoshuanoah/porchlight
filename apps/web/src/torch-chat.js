// PORCH-319: the Torch standing chat's wiring — the member conversation
// state machine CONSUMED verbatim. This module never re-implements a
// member-surface law: the conversation model, the echo, the event
// application, the projections, and the page folds are agent-conversation.js's
// own exports; the transport is the torch socket seam (torch-stream.js — the
// SAME send/stop/subscription shape, keyed to the ACTOR's DID); the wire
// vocabulary is the member conversation fan-out's (TorchService now fans
// conversation.*). Every surface (the standing interface's AgentChatSurface
// and the setup-mode chat pane) composes this one hook — one chat, one seam,
// two lifecycle states.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CONVERSATION_DEFAULT_ID,
  applyConversationEvent,
  conversationFallbackAfterDelete,
  conversationFromEntriesPage,
  conversationRowsAfterDelete,
  conversationRowsAfterLabel,
  conversationsFromList,
  dropEcho,
  echoMessage,
  emptyConversationState,
  foldConversationPage,
  upsertConversationRow,
} from "./agent-conversation.js";
import { openTorchStream } from "./torch-stream.js";

/** Torch's entity key of record (the hub's admin agent, hub-scoped). */
export const TORCH_ENTITY_KEY = "torch:hub";

/**
 * PORCH-320: the pane's land law — when nothing is selected yet, the pane
 * lands on the most recent conversation (the member surface's own entry
 * law, `setSelectedId(current ?? rows[0]?.id ?? null)`); a landed
 * selection holds. @param {Array<object>|null} rows @param {string|null} current
 * @returns {string|null} the conversation id of record to land, or null
 *   when the store is empty too (the session-less pane renders its live
 *   model instead).
 */
export function landedConversationId(rows, current = null) {
  if (typeof current === "string" && current) return current;
  return (Array.isArray(rows) ? rows : []).find((row) => typeof row?.id === "string" && row.id)?.id ?? null;
}

/**
 * The torch conversation wiring of record: the selected conversation's
 * model, the conversation list, the stream fact, and the send/stop seams —
 * fed to the member chat components verbatim.
 *
 * @param {{
 *   actions: object,
 *   url: string | null,
 *   getAuth: () => { token: string } | null,
 *   onRefusal?: (refusal: { code: string | null, message: string } | null) => void,
 *   onEventAppend?: (envelope: object) => void,
 * }} input
 */
export function useTorchConversation({ actions, url, getAuth, onRefusal = null, onEventAppend = null }) {
  const [conversations, setConversations] = useState(null); // null = still reading; [] = none yet
  const conversationsRef = useRef(null);
  useEffect(() => { conversationsRef.current = conversations; }, [conversations]);
  const [conversationsError, setConversationsError] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const selectedIdRef = useRef(null);
  selectedIdRef.current = selectedId;
  // One conversation model per session id (copy-on-write updates only).
  const modelsRef = useRef(new Map());
  const [modelsVersion, setModelsVersion] = useState(0);
  // PORCH-236's law carries: the busy fact is PER CONVERSATION.
  const [sendBusyFor, setSendBusyFor] = useState(() => new Set());
  const [unreadIds, setUnreadIds] = useState(() => new Set());
  const [streamState, setStreamState] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [topicFocus, setTopicFocus] = useState(null);
  const [paneError, setPaneError] = useState("");
  const setPaneBusyRef = useRef(null);
  setPaneBusyRef.current = {
    clearBusy: (sid) => {
      setSendBusyFor((current) => {
        if (!current.has(sid)) return current;
        const next = new Set(current);
        next.delete(sid);
        return next;
      });
    },
  };

  const modelOf = useCallback((sid) => modelsRef.current.get(sid) ?? null, []);

  const updateModel = useCallback((sid, update) => {
    const current = modelsRef.current.get(sid) ?? emptyConversationState();
    modelsRef.current.set(sid, update(current));
    setModelsVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    if (!url) {
      setPaneError("Torch's chat stream is not reachable from this surface yet.");
      return undefined;
    }
    const stream = openTorchStream({
      url,
      getAuth,
      onEvent: (envelope) => {
        const type = typeof envelope?.type === "string" ? envelope.type : "";
        if (!type) return;
        onEventAppend?.(envelope);
        if (type === "conversation.delete") {
          const sid = envelope?.session ?? null;
          const nextRows = conversationRowsAfterDelete(conversationsRef.current ?? [], sid);
          setConversations(nextRows);
          modelsRef.current.delete(sid);
          setModelsVersion((version) => version + 1);
          if (selectedIdRef.current === sid) {
            setSelectedId(conversationFallbackAfterDelete(nextRows, sid));
          }
          return;
        }
        if (type === "conversation.label") {
          setConversations((rows) => conversationRowsAfterLabel(rows ?? [], envelope?.session ?? null, envelope?.label ?? ""));
        }
        const sid = envelope?.session ?? CONVERSATION_DEFAULT_ID;
        const current = modelsRef.current.get(sid);
        const applied = applyConversationEvent(current ?? emptyConversationState(), envelope);
        if (applied !== current) {
          modelsRef.current.set(sid, applied);
          setModelsVersion((version) => version + 1);
        }
        // A landed row in ANOTHER conversation marks it unread — the
        // member-surface law carries (never a store, never a parallel read).
        if (type === "conversation.entry" && envelope?.entry?.role === "agent" && selectedIdRef.current !== sid) {
          setUnreadIds((currentRows) => {
            if (currentRows.has(sid)) return currentRows;
            const next = new Set(currentRows);
            next.add(sid);
            return next;
          });
        }
        // The activity family folds the send's busy fact (the turn_end is
        // the member pane's own settle point — the same law).
        if (type === "conversation.turn_end") {
          setPaneBusyRef.current?.clearBusy?.(sid);
        }
      },
      onState: setStreamState,
    });
    return () => stream.close();
    // The stream subscribes by origin; the auth re-reads live at every
    // (re)handshake (the transport's own law), so only the url keys the seam.
  }, [url]);

  /** Open (or re-open) one conversation: the entries page of record loads
   *  fresh from the one store (a device switch starts fresh; the store's
   *  truth re-reads on open). */
  const openConversation = useCallback(async (conversationId, { topic = null } = {}) => {
    setSelectedId(conversationId);
    setUnreadIds((current) => {
      if (!current.has(conversationId)) return current;
      const next = new Set(current);
      next.delete(conversationId);
      return next;
    });
    if (!conversationId || typeof actions?.loadTorchEntries !== "function") return;
    try {
      const page = await actions.loadTorchEntries(conversationId, { topic });
      updateModel(conversationId, () => conversationFromEntriesPage(page, conversationId));
    } catch (cause) {
      setPaneError(cause?.message || "The hub refused that read.");
    }
  }, [actions?.loadTorchEntries, updateModel]);

  // The conversation list of record: one read; a refusal renders the hub's
  // own plain language verbatim in the panel's slots. PORCH-320: the landed
  // pane follows the member surface's own entry law — the list read lands
  // the pane on the most recent conversation when nothing is selected yet
  // (the landed view reads the store page here), so a turn that settled
  // while the pane was closed renders at entry, and a landed pane binds its
  // sends and its live stream to the conversation it renders.
  useEffect(() => {
    if (typeof actions?.loadTorchConversations !== "function") return;
    void (async () => {
      try {
        const read = await actions.loadTorchConversations();
        const rows = conversationsFromList(read);
        setConversations(rows);
        const land = landedConversationId(rows, selectedIdRef.current);
        if (land && land !== selectedIdRef.current) {
          await openConversation(land);
        }
      } catch (cause) {
        setConversationsError(cause?.message || "The hub refused that read.");
      }
    })();
  }, [actions?.loadTorchConversations, openConversation]);

  const send = useCallback(async (text) => {
    const message = typeof text === "string" ? text.trim() : "";
    if (!message) return false;
    const sid = selectedIdRef.current ?? CONVERSATION_DEFAULT_ID;
    setRefusal(null);
    updateModel(sid, (state) => echoMessage(state, message));
    setSendBusyFor((current) => new Set(current).add(sid));
    const stream = openTorchStream({ url, getAuth });
    const ack = await stream.send(message, sid).catch(() => null);
    if (!ack || ack.ok === false) {
      // A refused (or unreachable) send never leaves the member's words
      // hanging: the echo drops, the busy fact clears, the hub's named
      // refusal renders (the never-silent law, the member pane's own class).
      updateModel(sid, (state) => dropEcho(state, message));
      setPaneBusyRef.current?.clearBusy?.(sid);
      const message2 = ack?.message ?? "Torch's chat stream is not reachable right now — try again once it re-arms.";
      setRefusal({ code: ack?.code ?? null, message: message2 });
      onRefusal?.({ code: ack?.code ?? null, message: message2 });
      return false;
    }
    return true;
  }, [getAuth, updateModel, url]);

  const stop = useCallback(() => {
    const stream = openTorchStream({ url, getAuth });
    void stream.stop(selectedIdRef.current ?? null).catch(() => {});
  }, [getAuth, url]);

  /** Start a fresh conversation: the hub's one create family; the fresh row
   *  joins the list (replace-or-prepend) and opens. */
  const startConversation = useCallback(async (label = null) => {
    if (typeof actions?.startTorchConversation !== "function") return null;
    try {
      const read = await actions.startTorchConversation(label);
      const row = read?.conversation ?? read;
      if (!row?.id) return null;
      setConversations((rows) => (Array.isArray(rows) ? upsertConversationRow(rows, row) : conversationsFromList({ conversations: [row] })));
      await openConversation(row.id);
      return row;
    } catch (cause) {
      setPaneError(cause?.message || "The hub refused that write.");
      return null;
    }
  }, [actions?.startTorchConversation, openConversation]);

  /** Rename: the ONE label write family keyed to torch:hub; the write's own
   *  projection stamps the list and the open model (the label fan-out never
   *  keys this actor's channel — the acting surface stamps from the write
   *  of record). */
  const renameConversation = useCallback(async (conversationId, label) => {
    if (typeof actions?.renameTorchConversation !== "function") return null;
    try {
      const read = await actions.renameTorchConversation(conversationId, label);
      const row = read?.conversation ?? read;
      if (row?.id) {
        setConversations((rows) => (Array.isArray(rows) ? conversationRowsAfterLabel(rows, conversationId, row.label ?? label) : rows));
        updateModel(conversationId, (state) => ({ ...state, label: row.label ?? label }));
      }
      return row ?? null;
    } catch (cause) {
      setPaneError(cause?.message || "The hub refused that write.");
      return null;
    }
  }, [actions?.renameTorchConversation, updateModel]);

  /** The delete of record: a bare call never deletes (`confirm === true` is
   *  the only arm — the confirm dialog's own class); the landed delete
   *  removes the row everywhere and lands the surface on the most-recent
   *  remaining conversation (the member pane's own entry law). A refusal
   *  returns the hub's plain language for the dialog's error slot. */
  const deleteConversation = useCallback(async (conversationId, confirm) => {
    if (typeof actions?.deleteTorchConversation !== "function" || confirm !== true) {
      return { ok: false, error: "Deleting a conversation takes the surface's explicit confirmation." };
    }
    try {
      await actions.deleteTorchConversation(conversationId, true);
    } catch (cause) {
      return { ok: false, error: cause?.message || "The hub refused that delete." };
    }
    const nextRows = conversationRowsAfterDelete(conversationsRef.current ?? [], conversationId);
    setConversations(nextRows);
    modelsRef.current.delete(conversationId);
    setModelsVersion((version) => version + 1);
    if (selectedIdRef.current === conversationId) {
      await openConversation(conversationFallbackAfterDelete(nextRows, conversationId) ?? null);
    }
    return { ok: true, error: "" };
  }, [actions?.deleteTorchConversation, openConversation]);

  /** The older page folds in front (the same boundary law the member pane
   *  rides; the fold helper is the member model's own export). */
  const loadEarlier = useCallback(async () => {
    const sid = selectedIdRef.current;
    if (!sid || typeof actions?.loadTorchEntries !== "function") return;
    const state = modelsRef.current.get(sid);
    const oldest = Array.isArray(state?.entries) ? state.entries[0]?.entry?.id ?? null : null;
    if (!oldest) return;
    try {
      const page = await actions.loadTorchEntries(sid, { before: oldest });
      updateModel(sid, (current) => foldConversationPage(current, page, sid));
    } catch (cause) {
      setPaneError(cause?.message || "The hub refused that read.");
    }
  }, [actions?.loadTorchEntries, updateModel]);

  // The activity seam of record: another conversation's live turn marks the
  // row responding; its landed turns mark it unread (never a store, never a
  // parallel read — the member-surface law carries verbatim).
  const respondingIds = (() => {
    const rows = new Set(sendBusyFor ?? []);
    if (selectedIdRef.current) rows.delete(selectedIdRef.current);
    return rows;
  })();

  return {
    // PORCH-320: the session-less pane renders its LIVE model (the member
    // pane's own no-selection law — the state renders whatever the fan-out
    // applied, the member's echo beside it). The standing surface opens
    // unlanded and a fresh agent has no conversation row yet: a first
    // message's echo, thinking status, and streamed tokens render there
    // live; null only reads while the store is empty too.
    conversation: selectedId ? modelOf(selectedId) : modelOf(CONVERSATION_DEFAULT_ID) ?? null,
    conversations,
    conversationsError,
    conversationsList: conversations ?? [],
    selectedId,
    selectConversation: openConversation,
    startConversation,
    renameConversation,
    deleteConversation,
    send,
    stop,
    loadEarlier,
    sendBusyFor,
    unreadIds,
    respondingIds,
    streamState,
    refusal,
    paneError,
    topicFocus,
    setTopicFocus,
    modelsRevision: modelsVersion,
  };
}

export default useTorchConversation;
