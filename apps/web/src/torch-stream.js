// PORCH-304: the hub assistant's chat transport for the setup context —
// the torch:send/stop seams PORCH-303 shipped, consumed here for the
// assisted setup path. The same socket.io discipline as the conversation
// transport: websocket ONLY, the SAME reconnection config, the CURRENT
// credential re-read at every (re)handshake and (re)subscription, the ack
// carries acceptance or the named refusal (never a settled turn — the
// envelopes fan on the `torch` message name, keyed to the ACTOR's own DID).
import { io } from "socket.io-client";
import { RECONNECT_CONFIG } from "./realtime.js";

const sockets = new Map();

/**
 * Open (or reuse) the origin's assistant-chat stream. Same handle shape as
 * the other transports: `state()`, `close()`, plus the send/stop seams.
 */
export function openTorchStream({ url, identityToken = null, getAuth, onEvent, onState, log = console } = {}) {
  const origin = new URL(url).origin;
  const key = origin;
  const readAuth = () => getAuth?.() ?? (identityToken ? { token: identityToken } : null);
  let entry = sockets.get(key);
  let attempts = 0;
  if (!entry) {
    const refs = new Set();
    // The subscription's own actor key of record — the fan-out filter reads it.
    let subscribedDid = null;
    // The token rides the subscribe MESSAGE, never the handshake (the
    // conversation stream's own law — see agent-chat.js).
    const socket = io(origin, {
      transports: ["websocket"],
      ...RECONNECT_CONFIG,
      withCredentials: false,
      auth: (done) => done({}),
    });
    const publishState = (state) => {
      for (const ref of refs) ref.onState?.(state);
    };
    socket.on("connect", () => {
      if (entry) entry.connected = true;
      const auth = readAuth();
      socket.emit("torch:subscribe", { token: auth?.token ?? null }, (ack) => {
        if (ack?.ok && ack.did) {
          subscribedDid = ack.did;
          attempts = 0;
          if (entry) {
            entry.established = true;
            entry.did = ack.did;
          }
          publishState({ connected: true, established: true, attempts: 0 });
        } else {
          log?.debug?.(`assistant subscribe refused (${ack?.code ?? "no ack"})`);
        }
      });
    });
    // The fan-out key is the ACTOR's own DID — another actor's envelopes
    // are dropped here; the key is read, never rendered, never stored on
    // any state.
    socket.on("torch", (envelope) => {
      if (!subscribedDid || envelope?.did !== subscribedDid) return;
      for (const ref of refs) ref.onEvent?.(envelope);
    });
    socket.on("disconnect", (reason) => {
      if (entry) entry.connected = false;
      subscribedDid = null;
      publishState({ connected: false, established: Boolean(entry?.established), attempts });
      if (reason === "io server disconnect") {
        setTimeout(() => {
          const live = sockets.get(key);
          if (live === entry && entry.refs.size > 0) entry.socket.connect();
        }, RECONNECT_CONFIG.reconnectionDelayMax);
      }
    });
    entry = { socket, refs, connected: false, established: false, did: null };
    sockets.set(key, entry);
  }
  const ref = { onEvent, onState, close() {
    entry.refs.delete(ref);
    if (entry.refs.size === 0) {
      const live = sockets.get(key);
      if (live === entry) {
        sockets.delete(key);
        entry.socket.close();
      }
    }
  } };
  entry.refs.add(ref);
  const emit = (event, payload) =>
    entry.socket?.connected ? new Promise((resolve) => entry.socket.emit(event, payload, (ack) => resolve(ack ?? null))) : Promise.resolve(null);
  const state = () => entry.connected
    ? { connected: true, established: Boolean(entry.established), attempts: 0 }
    : { connected: false, established: Boolean(entry?.established), attempts };
  return {
    state,
    close: () => ref.close(),
    /** The turn-opening seam: acceptance or the named refusal — never a settled turn. */
    send: (text, session = null) => emit("torch:send", { token: readAuth()?.token ?? null, text, session }),
    /** The abort seam: stops the actor's live turn. */
    stop: (session = null) => emit("torch:stop", { token: readAuth()?.token ?? null, session }),
  };
}

/** Every open assistant stream closes (the sign-out sweep family). */
export function closeAllTorchStreams() {
  for (const [, entry] of sockets) entry.socket.close();
  sockets.clear();
}
