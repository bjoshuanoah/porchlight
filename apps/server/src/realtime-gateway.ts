import type { Server as HttpServer } from "node:http";
import { Server as SocketIOServer, type Socket } from "socket.io";

import type { MemberChannelRegistry } from "./agent-channel.js";

/**
 * The real-time transport surface injected from the social module's
 * realtime service (PORCH-047). Structural types only — apps/server
 * performs no domain logic: it maps socket.io lifecycle events onto the
 * service's subscribe/unsubscribe/kill surface and hands each verified
 * channel its emit + close handles back.
 */
export interface RealtimeEndpointLike {
  subscribe(input: {
    token: string | null;
    networkId: unknown;
    channel: { id: string; emit: (envelope: unknown) => void; close: () => void };
  }): Promise<{ did: string; membershipId: string; networkId: string }>;
  unsubscribe(channelId: string): void;
  close(): void;
}

/**
 * PORCH-165: the member agent conversation's socket seam. `subscribe`
 * verifies a DEVICE-BOUND identity access token (the REST agent surface's
 * verifier — never the social membership one) to the member's DID;
 * `unsubscribe` drops a channel from the member registry; `registry` is
 * THE member channel registry of record — the gateway registers each
 * verified conversation channel into it and the hub's conversationEmit
 * closure fans out through it.
 */
export interface AgentChatGatewayOptions {
  subscribe(token: string | null): Promise<{ did: string } | null>;
  unsubscribe(channelId: string): void;
  registry: MemberChannelRegistry;
}

export interface RealtimeGatewayOptions {
  /** The social module's realtime service (assembled by createServerRouter). */
  realtime?: RealtimeEndpointLike | null;
  /** PORCH-165: the member conversation channels (when the hub serves the agent conversation). */
  agentChat?: AgentChatGatewayOptions | null;
  /** Auth-failure capture sink (PORCH-019 shape); defaults to console.log. */
  log?: ((line: string) => void) | null;
}

/**
 * Attach the hub's real-time event delivery to the hub's own HTTP server
 * (PORCH-047, TS 8 "WebSocket over the hub's existing Express origin"):
 * socket.io intercepts its own path before the Express pipeline, so the
 * SPA fallback stays untouched and the SPA static surface never sees a
 * socket request.
 *
 * Subscribe protocol:
 *   - handshake auth `{ networkId, token }` → the connection IS the
 *     subscription (verified server-side before the socket opens), or
 *   - `events:subscribe` message `{ networkId, token }` → verified at
 *     subscribe time; the ack carries { ok } or { ok: false, code, message }
 *     with the plain-language refusal (no token material, no internals).
 *
 * Delivery: verified channels receive `event` messages carrying the
 * origin envelope (seq-cursor + content-only payload).
 */
export function attachRealtimeGateway(httpServer: HttpServer, deps: RealtimeGatewayOptions): SocketIOServer {
  const io = new SocketIOServer(httpServer, { serveClient: false });
  const subscribeSocket = async (socket: Socket, message: { networkId?: unknown; token?: unknown } = {}) => {
    if (!deps.realtime) throw new Error("Real-time events are not available on this hub.");
    const token = typeof message.token === "string" ? message.token : null;
    const view = await deps.realtime.subscribe({
      token,
      networkId: message.networkId ?? null,
      channel: {
        id: socket.id,
        emit: (envelope: unknown) => socket.emit("event", envelope),
        close: () => socket.disconnect(true),
      },
    });
    socket.data.realtimeNetworkId = view.networkId;
    return view;
  };
  // Handshake auth `{ networkId, token }`: the connection IS the
  // subscription, verified server-side BEFORE the socket ever opens — a
  // refusal is a refused handshake (client: connect_error), never an open
  // room that closes late.
  io.use(async (socket, next) => {
    const auth = socket.handshake.auth as { networkId?: unknown; token?: unknown } | undefined;
    if (!auth?.token) return next();
    try {
      await subscribeSocket(socket, { networkId: auth.networkId, token: auth.token });
      return next();
    } catch (error) {
      const code = (error as { code?: string }).code ?? "E_NOT_PERMITTED";
      if (deps.log) deps.log(`realtime handshake refused (${code})`);
      return next(new Error((error as Error).message));
    }
  });
  io.on("connection", (socket) => {
    socket.on("events:subscribe", async (message: { networkId?: unknown; token?: unknown }, ack?: (result: Record<string, unknown>) => void) => {
      try {
        const view = await subscribeSocket(socket, message);
        ack?.({ ok: true, networkId: view.networkId, did: view.did });
      } catch (error) {
        const code = (error as { code?: string }).code ?? "E_NOT_PERMITTED";
        ack?.({ ok: false, code, message: (error as Error).message });
      }
    });
    socket.on("events:unsubscribe", () => deps.realtime?.unsubscribe(socket.id));
    // PORCH-165: the member conversation channels. The ack is plain
    // language only — no token material, no internal wiring details — and
    // the verification is the device-bound identity plane, exactly the
    // REST agent surface's verifier.
    socket.on("conversation:subscribe", async (message: { token?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.agentChat) {
        ack?.({ ok: false, code: "E_AGENT_CHAT_UNAVAILABLE", message: "The agent conversation is not available on this hub." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      try {
        const view = await deps.agentChat.subscribe(token);
        if (!view?.did) {
          ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to open your agent's conversation." });
          return;
        }
        deps.agentChat.registry.subscribe({
          did: view.did,
          id: socket.id,
          emit: (envelope: unknown) => socket.emit("conversation", envelope),
        });
        ack?.({ ok: true, did: view.did });
      } catch (error) {
        const code = (error as { code?: string }).code ?? "E_NOT_PERMITTED";
        const message = (error as Error).message;
        if (deps.log) deps.log(`agent conversation subscribe refused (${code})`);
        ack?.({ ok: false, code, message });
      }
    });
    socket.on("conversation:unsubscribe", () => deps.agentChat?.unsubscribe(socket.id));
    socket.on("disconnect", () => {
      deps.realtime?.unsubscribe(socket.id);
      deps.agentChat?.unsubscribe(socket.id);
    });
  });
  io.engine.on("connection_error", (error) => {
    if (deps.log) deps.log(`realtime handshake refused: ${String((error as { message?: string }).message ?? "unknown")}`);
  });
  return io;
}

export default attachRealtimeGateway;