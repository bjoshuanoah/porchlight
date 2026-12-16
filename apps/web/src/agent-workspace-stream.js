// PORCH-202: the member workspace transport — the workspace twin of the
// jobs drawer live-updates law (Brian, Dec 15, 2026 refresh ruling): the
// hub carries the member workspace's change envelopes (the
// workspace:subscribe family) over the SAME socket.io discipline as the
// conversation transport (agent-chat.js): websocket ONLY, the SAME
// reconnection config, the CURRENT credential re-read at every
// (re)handshake, and the SAME re-arm law — a transient loss re-arms
// silently, so no error element exists at any frame while the transport
// still works its state.
//
// One manager per origin, app-scope and reused across screens: views never
// open sockets (the workspace panel subscribes through the app's seam).
// The envelope's `did` is the member's OWN routing key — read to drop any
// other member's fan-out, never rendered anywhere.
import { io } from "socket.io-client";
import { RECONNECT_CONFIG } from "./realtime.js";

// "origin" → { socket, refs, connected, established, did }. One stream per
// origin: the workspace surface rides the identity session, and the app
// closes the handle it opened when the identity changes (the last ref
// disconnects).
const sockets = new Map();

/**
 * Open (or reuse) the origin's workspace stream. `getAuth()` is read at
 * every (re)handshake AND at every (re)subscription — return `{ token }`
 * from live storage, or null to let the hub refuse (an absent identity
 * session is refused, never guessed; the `identityToken` is the fallback
 * of record only when no live read exists).
 *
 * Returns a handle: `state()` reports the connection fact (the SAME
 * established/attempts semantics as agent-chat.js) and `close()` releases
 * this consumer's reference (the last one disconnects the socket).
 */
export function openWorkspaceStream({ url, identityToken = null, getAuth, onEvent, onState, log = console } = {}) {
  const origin = new URL(url).origin;
  const key = origin;
  const readAuth = () => getAuth?.() ?? (identityToken ? { token: identityToken } : null);
  let entry = sockets.get(key);
  if (!entry) {
    const refs = new Set();
    let attempts = 0;
    let subscribedDid = null;
    // The token rides the subscribe MESSAGE, never the handshake (the
    // conversation stream's own law): a handshake credential would let the
    // social-plane middleware claim the socket and dead-end the whole
    // connection ahead of the workspace:subscribe ever running.
    const socket = io(origin, {
      transports: ["websocket"],
      ...RECONNECT_CONFIG,
      withCredentials: false,
      auth: (done) => done({}),
    });
    const publishState = (state) => {
      for (const ref of refs) ref.onState?.(state);
    };
    // The subscription (re)arms on every connect — the first one and every
    // backoff re-establish, each reading the CURRENT token; the hub's ack
    // names the verified member (`did`), which routes the fan-out only.
    socket.on("connect", () => {
      if (entry) entry.connected = true;
      const auth = readAuth();
      socket.emit("workspace:subscribe", { token: auth?.token ?? null }, (ack) => {
        if (ack?.ok && ack.did) {
          subscribedDid = ack.did;
          if (entry) entry.established = true;
          attempts = 0;
          if (entry) entry.did = ack.did;
          publishState({ connected: true, established: true, attempts: 0 });
        } else {
          // Server-truth refusal (no valid identity session): named in the
          // log, never guessed, never rendered as a transient error — the
          // backoff re-establishes and the next handshake re-presents.
          log?.debug?.(`workspace subscribe refused (${ack?.code ?? "no ack"})`);
        }
      });
    });
    socket.on("workspace-event", (envelope) => {
      // Routing only: another member's fan-out (never sent by the hub's
      // contract, and never trusted client-side either) is dropped here —
      // the did is read but never rendered, never stored on any state.
      if (!subscribedDid || envelope?.did !== subscribedDid) return;
      for (const ref of refs) ref.onEvent?.(envelope);
    });
    socket.on("disconnect", (reason) => {
      if (entry) entry.connected = false;
      subscribedDid = null;
      publishState({ connected: false, established: Boolean(entry?.established), attempts });
      // Parity with realtime.js (PORCH-047): a POLICY close (hub
      // closure/restart) does not re-establish itself — ONE scheduled
      // re-open at the backoff ceiling; the re-subscribe re-presents the
      // current credential, and a dead one is refused server-side.
      if (reason === "io server disconnect") {
        setTimeout(() => {
          const live = sockets.get(key);
          if (live === entry && entry.refs.size > 0) entry.socket.connect();
        }, RECONNECT_CONFIG.reconnectionDelayMax);
      }
    });
    socket.on("connect_error", (error) => {
      // Same earned-error law as realtime.js: each failed attempt is one
      // spent attempt of record; no consumer sees an error while the
      // transport's backoff is still working the state.
      if (log?.debug && error?.message) log.debug(`workspace stream unavailable (${error.message})`);
      attempts += 1;
      publishState({ connected: false, established: Boolean(entry?.established), attempts, error: error?.message ?? null });
    });
    entry = { socket, refs, connected: false, established: false, did: null };
    sockets.set(key, entry);
  }
  const ref = { onEvent, onState };
  entry.refs.add(ref);
  const state = () => entry.connected;
  return {
    state,
    close() {
      entry.refs.delete(ref);
      if (entry.refs.size === 0) {
        sockets.delete(key);
        entry.socket.close();
      }
    },
  };
}

/** Test seam: drop every workspace manager (module teardown; realtime.js parity). */
export function closeWorkspaceStreams() {
  for (const [, entry] of sockets) entry.socket.close();
  sockets.clear();
}
