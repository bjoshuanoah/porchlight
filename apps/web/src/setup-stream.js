// PORCH-304: the setup progress transport. The hub fans each shared-record
// write live (the setup:subscribe family) on the SAME socket.io discipline
// as the jobs transport: websocket ONLY, the SAME reconnection config, the
// CURRENT credential re-read at every (re)handshake, and the SAME re-arm
// law — a transient loss re-arms silently, so no error element exists at
// any frame while the transport still works its state. No polling exists.
import { io } from "socket.io-client";
import { RECONNECT_CONFIG } from "./realtime.js";

// "origin" → { socket, refs, connected, established, did }. One stream per
// origin; the setup surfaces close the handle they opened when unmounted
// (the last ref disconnects).
const sockets = new Map();

/**
 * Open (or reuse) the origin's setup progress stream. `getAuth()` is read
 * at every (re)handshake AND at every (re)subscription — return `{ token }`
 * from live storage, or null to let the hub refuse (an absent identity
 * session is refused, never guessed).
 *
 * Returns a handle: `state()` reports the connection fact and `close()`
 * releases this consumer's reference (the last one disconnects).
 */
export function openSetupStream({ url, identityToken = null, getAuth, onEvent, onState, log = console } = {}) {
  const origin = new URL(url).origin;
  const key = origin;
  const readAuth = () => getAuth?.() ?? (identityToken ? { token: identityToken } : null);
  let entry = sockets.get(key);
  let attempts = 0;
  if (!entry) {
    const refs = new Set();
    // The token rides the subscribe MESSAGE, never the handshake (the
    // conversation stream's own law): a handshake credential would let the
    // social-plane middleware claim the socket and dead-end the whole
    // connection ahead of the setup:subscribe ever running.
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
      socket.emit("setup:subscribe", { token: auth?.token ?? null }, (ack) => {
        if (ack?.ok && ack.did) {
          if (entry) {
            entry.established = true;
            entry.did = ack.did;
          }
          publishState({ connected: true, established: true, attempts: 0 });
        } else {
          // Server-truth refusal (no valid identity session): named in the
          // log, never rendered as a transient error — the backoff
          // re-establishes and the next handshake re-presents.
          log?.debug?.(`setup subscribe refused (${ack?.code ?? "no ack"})`);
        }
      });
    });
    socket.on("setup-event", (envelope) => {
      // The setup progress fan-out is a hub-wide surface (one progress
      // record, both front doors) — every subscribed session receives it;
      // no member routing key exists to filter on.
      for (const ref of refs) ref.onEvent?.(envelope);
    });
    socket.on("disconnect", (reason) => {
      if (entry) entry.connected = false;
      publishState({ connected: false, established: Boolean(entry?.established), attempts });
      // Parity with realtime.js (PORCH-047): a POLICY close does not
      // re-establish itself — ONE scheduled re-open at the backoff
      // ceiling; the re-subscribe re-presents the current credential.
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
  const state = () => entry.connected
    ? { connected: true, established: Boolean(entry.established), attempts: 0 }
    : { connected: false, established: Boolean(entry?.established), attempts };
  return { state, close: () => ref.close() };
}

/** Every open setup stream closes (the sign-out sweep family). */
export function closeAllSetupStreams() {
  for (const [, entry] of sockets) entry.socket.close();
  sockets.clear();
}
