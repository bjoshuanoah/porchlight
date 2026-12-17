// PORCH-165: the member agent's conversation transport. The hub streams the
// member's runtime-memory conversation (the CLOSED three-envelope vocabulary:
// conversation.token, conversation.entry, conversation.state) over the SAME
// socket.io discipline as the realtime event plane (realtime.js): websocket
// ONLY, the SAME reconnection config, the CURRENT credential re-read at every
// (re)handshake, and the SAME re-arm law — a transient loss re-arms silently
// (the `established`/`attempts` gate per PORCH-102/117), so no error element
// exists at any frame while the transport still works its state. Inference
// degradation, by contrast, is a NAMED rendered state — it never arrives on
// this wire (the hub's own pane render owns it).
//
// One manager per origin, app-scope and reused across screens: views never
// open sockets (the pane subscribes through the app's seam). The envelope's
// `did` is the member's OWN routing key — read to drop any other member's
// fan-out, never rendered anywhere.
import { io } from "socket.io-client";
import { RECONNECT_CONFIG } from "./realtime.js";

// "origin" → { socket, refs, connected, established, did }. One stream per
// origin: the conversation rides the identity session, and the app closes
// the handle it opened when the identity changes (the last ref disconnects).
const sockets = new Map();

/**
 * Open (or reuse) the origin's conversation stream. `getAuth()` is read at
 * every (re)handshake AND at every (re)subscription — return `{ token }`
 * from live storage, or null to let the hub refuse (an absent identity
 * session is refused, never guessed; the `identityToken` is the fallback of
 * record only when no live read exists).
 *
 * Returns a handle: `state()` reports the connection fact, `close()`
 * releases this consumer's reference (the last one disconnects the socket).
 * Every `onState` callback carries `established` and `attempts` with the
 * SAME semantics as realtime.js (PORCH-117): established only after a
 * completed subscription handshake, attempts the spent re-establishment
 * count since the last completed one — an earned outage render waits for
 * the attempts gate, transients render loading only, never errors.
 */
export function openConversationStream({ url, identityToken = null, getAuth, onEvent, onState, log = console } = {}) {
  const origin = new URL(url).origin;
  const key = origin;
  // The current identity credential of this handshake and every send —
  // live storage first, the opening token as the fallback of record, never
  // a guess.
  const readAuth = () => getAuth?.() ?? (identityToken ? { token: identityToken } : null);
  let entry = sockets.get(key);
  if (!entry) {
    const refs = new Set();
    let attempts = 0;
    let subscribedDid = null;
    const socket = io(origin, {
      transports: ["websocket"],
      ...RECONNECT_CONFIG,
      withCredentials: false,
      // PORCH-181 (ac-2 server-plane fix): the conversation stream's token
      // rides the subscribe, not the handshake. A token in the handshake
      // auth made the gateway's social-plane middleware claim the socket —
      // any refusal there (no membership row, an identity-plane hiccup)
      // dead-ended the WHOLE conversation socket before
      // conversation:subscribe could ever run: the never-holding
      // "Reconnecting…" from the first frame. The connection opens and the
      // subscription carries the credential itself, re-read on every
      // (re)connect.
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
      socket.emit("conversation:subscribe", { token: auth?.token ?? null }, (ack) => {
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
          log?.debug?.(`conversation subscribe refused (${ack?.code ?? "no ack"})`);
        }
      });
    });
    socket.on("conversation", (envelope) => {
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
      if (log?.debug && error?.message) log.debug(`conversation stream unavailable (${error.message})`);
      attempts += 1;
      publishState({ connected: false, established: Boolean(entry?.established), attempts, error: error?.message ?? null });
    });
    entry = { socket, refs, connected: false, established: false, did: null };
    sockets.set(key, entry);
  }
  const ref = { onEvent, onState };
  entry.refs.add(ref);
  const state = () => entry.connected;
  // PORCH-181: the member turn's socket plane — the send (steer-aware: a
  // send while a turn runs acks the steer fact), and the stop. The token
  // rides every send/stop (the SAME current-credential read the subscribe
  // uses), never a closure.
  const withAck = (event, payload) =>
    entry.socket?.connected
      ? new Promise((resolve) => entry.socket.emit(event, payload, (ack) => resolve(ack ?? null)))
      : Promise.resolve(null);
  return {
    state,
    /** The socket plane's send of record: { text, session?, guided?,
     * attachment? }. PORCH-190: the workspace intake's landed file rides
     * the NEXT send as attachment: { path } — passed through unchanged
     * (the gateway's own projection validates the shape; nothing is
     * expanded or rewritten here). */
    sendConversation: (message = {}) => withAck(
      "conversation:send",
      {
        token: readAuth()?.token ?? null,
        text: typeof message.text === "string" ? message.text : "",
        ...(message.session ? { session: String(message.session) } : {}),
        ...(message.guided === true ? { guided: true } : {}),
        // PORCH-194: the member's browser timezone rides the send — the
        // scheduled-jobs creation seam interprets the job's schedule in
        // this zone (the hub never guesses).
        ...(typeof message.timezone === "string" && message.timezone ? { timezone: message.timezone } : {}),
        ...(message.attachment && typeof (message.attachment) === "object" && typeof message.attachment.path === "string" && message.attachment.path
          ? { attachment: { path: message.attachment.path } } : {}),
      },
    ),
    /** The member's stop (the abort seam's socket entry). PORCH-236: the
     * conversation of record rides the stop ({ session }) — parallel
     * conversations stop their own turns, never each other's. */
    stopTurn: (message = {}) => withAck("conversation:stop", {
      token: readAuth()?.token ?? null,
      ...(message?.session ? { session: String(message.session) } : {}),
    }),
    close() {
      entry.refs.delete(ref);
      if (entry.refs.size === 0) {
        sockets.delete(key);
        entry.socket.close();
      }
    },
  };
}

/** Test seam: drop every conversation manager (module teardown; realtime.js parity). */
export function closeConversationStreams() {
  for (const [, entry] of sockets) entry.socket.close();
  sockets.clear();
}
