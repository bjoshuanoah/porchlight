import type { Server as HttpServer } from "node:http";
import { Server as SocketIOServer, type Socket } from "socket.io";

import type { MemberChannelRegistry } from "./agent-channel.js";
import type { JobChannelRegistry } from "./jobs-channel.js";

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
  /**
   * PORCH-181: the member turn's socket plane. `send` opens the turn (or
   * queues a pending-steer when a turn runs) — it NEVER returns a settled
   * turn: the send-transport of record carries the turn on the live
   * envelopes, and the ack carries only acceptance (or the steer fact).
   * `stop` aborts the member's live turn through the conversation's abort
   * seam. Both verify the SAME device-bound identity token.
   */
  send?: (input: { did: string; text: string; session?: string | null; guided?: boolean; attachment?: { path: string } | null; timezone?: string | null }) => Promise<unknown>;
  stop?: (did: string, session?: string | null) => Promise<unknown> | unknown;
}

/**
 * PORCH-201: the jobs surface's socket seam — the conversation seam's
 * verbatim shape (`subscribe` verifies a DEVICE-BOUND identity access
 * token, the REST jobs surface's verifier, to the member's DID;
 * `unsubscribe` drops a channel from the jobs registry; `registry` is THE
 * job channel registry of record — the gateway registers each verified
 * jobs channel into it and the hub's jobs emit closure fans out through
 * it).
 */
export interface JobsChatGatewayOptions {
  subscribe(token: string | null): Promise<{ did: string } | null>;
  unsubscribe(channelId: string): void;
  registry: JobChannelRegistry;
}

/**
 * PORCH-202: the member workspace's socket seam — the conversation/jobs
 * seam's verbatim shape (`subscribe` verifies a DEVICE-BOUND identity
 * access token to the member's DID; `unsubscribe` drops a channel; the
 * registry is the member channel registry the workspace change fan-out
 * rides).
 */
export interface WorkspaceChatGatewayOptions {
  subscribe(token: string | null): Promise<{ did: string } | null>;
  unsubscribe(channelId: string): void;
  registry: MemberChannelRegistry;
}

/**
 * PORCH-264: the migration wizard's socket seam — the jobs/workspace seam's
 * verbatim shape (`subscribe` verifies a DEVICE-BOUND identity access token
 * to the member's DID — here the ACTOR's did, the owner who runs the
 * owner-gated import; `unsubscribe` drops a channel; the registry is the
 * member channel registry the migration stage fan-out rides).
 */
export interface RosterChatGatewayOptions {
  subscribe(token: string | null): Promise<{ did: string } | null>;
  unsubscribe(channelId: string): void;
  registry: MemberChannelRegistry;
}

/**
 * PORCH-303: the Torch chat's socket seam — the conversation seam's
 * verbatim shape (`subscribe` verifies a DEVICE-BOUND identity access
 * token; `unsubscribe` drops a channel; the registry is the member channel
 * registry the Torch turn fan-out rides, keyed by the ACTOR's own DID).
 * The send seam resolves the acting principal's Torch access in the
 * service (owner + owner-granted delegates only, everything else refuses
 * with the audited plain-language denial); the ack carries acceptance or
 * the named refusal, never a settled turn.
 */
export interface TorchChatGatewayOptions {
  subscribe(token: string | null): Promise<{ did: string } | null>;
  unsubscribe(channelId: string): void;
  registry: MemberChannelRegistry;
  send(input: { did: string; text: string; session?: string | null }): Promise<Record<string, unknown>>;
  stop(did: string, session?: string | null): Record<string, unknown>;
}

/**
 * PORCH-304: the setup progress channels — the conversation seam's verbatim
 * shape (`subscribe` verifies a DEVICE-BOUND identity access token to the
 * actor's DID; `unsubscribe` drops a channel; the registry is the member
 * channel registry the setup progress fan-out rides). The fan-out is the
 * one-way event seat: the shared progress record's writes re-row and push —
 * no polling exists.
 */
export interface SetupChatGatewayOptions {
  subscribe(token: string | null): Promise<{ did: string } | null>;
  unsubscribe(channelId: string): void;
  registry: MemberChannelRegistry;
}

export interface RealtimeGatewayOptions {
  /** The social module's realtime service (assembled by createServerRouter). */
  realtime?: RealtimeEndpointLike | null;
  /** PORCH-165: the member conversation channels (when the hub serves the agent conversation). */
  agentChat?: AgentChatGatewayOptions | null;
  /** PORCH-201: the jobs event channels (when the hub serves the jobs engine). */
  jobsChat?: JobsChatGatewayOptions | null;
  /** PORCH-202: the workspace change channels (when the hub serves the agent workspace). */
  workspaceChat?: WorkspaceChatGatewayOptions | null;
  /** PORCH-264: the migration wizard's roster channels (when the hub serves the agent roster). */
  rosterChat?: RosterChatGatewayOptions | null;
  /** PORCH-303: the Torch chat channels (when the hub wires the Torch entity). */
  torchChat?: TorchChatGatewayOptions | null;
  /** PORCH-304: the setup progress channels (when the hub serves first-run setup). */
  setupChat?: SetupChatGatewayOptions | null;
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
    // PORCH-201: the jobs surface channels — the conversation seam's
    // verbatim shape. The ack is plain language only, and the verification
    // is the device-bound identity plane, exactly the REST jobs surface's
    // verifier. Delivery: verified channels receive `jobs-event` messages
    // carrying the engine's emit envelope.
    socket.on("jobs:subscribe", async (message: { token?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.jobsChat) {
        ack?.({ ok: false, code: "E_JOBS_UNAVAILABLE", message: "The jobs events are not available on this hub." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      try {
        const view = await deps.jobsChat.subscribe(token);
        if (!view?.did) {
          ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to follow your jobs." });
          return;
        }
        deps.jobsChat.registry.subscribe({
          did: view.did,
          id: socket.id,
          emit: (envelope: unknown) => socket.emit("jobs-event", envelope),
        });
        ack?.({ ok: true, did: view.did });
      } catch (error) {
        const code = (error as { code?: string }).code ?? "E_NOT_PERMITTED";
        const message = (error as Error).message;
        if (deps.log) deps.log(`jobs subscribe refused (${code})`);
        ack?.({ ok: false, code, message });
      }
    });
    socket.on("jobs:unsubscribe", () => deps.jobsChat?.unsubscribe(socket.id));
    // PORCH-202: the member workspace channels — the jobs seam's verbatim
    // shape. Delivery: verified channels receive `workspace-event` messages
    // carrying the workspace service's change envelope.
    socket.on("workspace:subscribe", async (message: { token?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.workspaceChat) {
        ack?.({ ok: false, code: "E_WORKSPACE_UNAVAILABLE", message: "The workspace events are not available on this hub." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      try {
        const view = await deps.workspaceChat.subscribe(token);
        if (!view?.did) {
          ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to follow your workspace." });
          return;
        }
        deps.workspaceChat.registry.subscribe({
          did: view.did,
          id: socket.id,
          emit: (envelope: unknown) => socket.emit("workspace-event", envelope),
        });
        ack?.({ ok: true, did: view.did });
      } catch (error) {
        const code = (error as { code?: string }).code ?? "E_NOT_PERMITTED";
        const message = (error as Error).message;
        if (deps.log) deps.log(`workspace subscribe refused (${code})`);
        ack?.({ ok: false, code, message });
      }
    });
    socket.on("workspace:unsubscribe", () => deps.workspaceChat?.unsubscribe(socket.id));
    // PORCH-264: the migration wizard's channels — the jobs seam's
    // verbatim shape. Delivery: verified channels receive `roster-event`
    // messages carrying the migration's own stage envelope (the import's
    // own reporting; the routing key is the ACTOR's did — the owner who
    // runs the owner-gated import — so a non-owner's channel never reads
    // another member's migration states).
    socket.on("roster:subscribe", async (message: { token?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.rosterChat) {
        ack?.({ ok: false, code: "E_ROSTER_UNAVAILABLE", message: "The agent roster events are not available on this hub." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      try {
        const view = await deps.rosterChat.subscribe(token);
        if (!view?.did) {
          ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to follow your agent roster." });
          return;
        }
        deps.rosterChat.registry.subscribe({
          did: view.did,
          id: socket.id,
          emit: (envelope: unknown) => socket.emit("roster-event", envelope),
        });
        ack?.({ ok: true, did: view.did });
      } catch {
        ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to follow your agent roster." });
      }
    });
    socket.on("roster:unsubscribe", () => deps.rosterChat?.unsubscribe(socket.id));
    // PORCH-181: the member turn's send — the socket plane of record (the
    // REST message-send route carries no member sends and returns no
    // settled turn). The handler verifies the SAME device-bound token per
    // send, opens the turn through the send seam, and acks only
    // acceptance (or the steer fact when a turn already runs) — never a
    // settled turn body.
    socket.on("conversation:send", async (message: { token?: unknown; text?: unknown; session?: unknown; guided?: unknown; attachment?: unknown; timezone?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.agentChat?.send) {
        ack?.({ ok: false, code: "E_AGENT_CHAT_UNAVAILABLE", message: "The agent conversation is not available on this hub." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      let view: { did: string } | null = null;
      try {
        view = await deps.agentChat.subscribe(token);
      } catch (error) {
        view = null;
        if (deps.log) deps.log(`agent conversation send refused (identity: ${String((error as { code?: string }).code ?? "E_NOT_PERMITTED")})`);
      }
      if (!view?.did) {
        // PORCH-349: the sign-in gate copy of record retires verbatim —
        // Porchlight carries no sign-in mechanism anywhere (founding identity:
        // server URL + invite code; the device is authenticated or it is not).
        // The refusal that reaches a member chat now names the real state and
        // its one recovery in family language; the retired string's absence is
        // pinned in scripts/boundary-check.mjs.
        ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "This device isn't connected to your family's hub right now — reconnect it to reach your agent." });
        return;
      }
      try {
        const accepted = await deps.agentChat.send({
          did: view.did,
          text: typeof message?.text === "string" ? message.text : "",
          session: typeof message?.session === "string" && message.session.trim().length > 0 ? message.session : null,
          guided: message?.guided === true,
          // PORCH-190: the intake hand-off — the attached file's workspace
          // path rides the send; the conversation's send composes the
          // landed file's parse into the turn's notes (never the text).
          attachment:
            message?.attachment && typeof message.attachment === "object" && "path" in message.attachment && typeof message.attachment.path === "string" && message.attachment.path.trim().length > 0
              ? { path: message.attachment.path }
              : null,
          // PORCH-194: the member's browser timezone rides every send (the
          // client sends its own Intl zone) — the scheduled-job seam
          // interprets job schedules in this zone, never a hub guess.
          timezone: typeof message?.timezone === "string" && message.timezone.trim().length > 0 ? message.timezone.trim() : null,
        });
        // The seam's own ack (acceptance, the steer fact, or the named
        // refusal) rides; anything else is plain acceptance — never a
        // settled turn body, never the turn's answer.
        ack?.(
          accepted && typeof accepted === "object"
            ? (Object.fromEntries(Object.entries(accepted as Record<string, unknown>)) as Record<string, unknown>)
            : { ok: true },
        );
      } catch (error) {
        const code = (error as { code?: string }).code ?? "E_NOT_PERMITTED";
        ack?.({ ok: false, code, message: (error as Error).message });
      }
    });
    // PORCH-181: the member's stop — the abort seam's socket entry; the
    // stop is real (the turn actually stops) and the ack says only that.
    // PORCH-236: the stop names its conversation when the client carries
    // it — parallel conversations stop their own turns, never each
    // other's.
    socket.on("conversation:stop", async (message: { token?: unknown; session?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.agentChat?.stop) {
        ack?.({ ok: false, code: "E_AGENT_CHAT_UNAVAILABLE", message: "The agent conversation is not available on this hub." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      const stopSession = typeof message?.session === "string" && message.session.trim().length > 0 ? message.session : null;
      let view: { did: string } | null = null;
      try {
        view = await deps.agentChat.subscribe(token);
      } catch {
        view = null;
      }
      if (!view?.did) {
        ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to stop your agent's turn." });
        return;
      }
      await deps.agentChat.stop(view.did, stopSession);
      ack?.({ ok: true });
    });
    // PORCH-303: the Torch chat's socket plane — the conversation seam's
    // verbatim shape. The subscribe verifies the same device-bound token;
    // the send opens the turn (acceptance/named-refusal ack only — the
    // settled turn NEVER rides the ack: the envelopes fan on the torch
    // channel); the stop aborts the actor's live turn.
    socket.on("torch:subscribe", async (message: { token?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.torchChat) {
        ack?.({ ok: false, code: "E_TORCH_UNAVAILABLE", message: "Torch is not available on this hub yet." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      try {
        const view = await deps.torchChat.subscribe(token);
        if (!view?.did) {
          ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to open Torch's chat." });
          return;
        }
        deps.torchChat.registry.subscribe({
          did: view.did,
          id: socket.id,
          emit: (envelope: unknown) => socket.emit("torch", envelope),
        });
        ack?.({ ok: true, did: view.did });
      } catch (error) {
        const code = (error as { code?: string }).code ?? "E_NOT_PERMITTED";
        const message2 = (error as Error).message;
        if (deps.log) deps.log(`torch subscribe refused (${code})`);
        ack?.({ ok: false, code, message: message2 });
      }
    });
    socket.on("torch:unsubscribe", () => deps.torchChat?.unsubscribe(socket.id));
    // PORCH-304: the setup progress channels — the roster seam's verbatim
    // shape: subscribe verifies the device-bound identity token; the
    // registry unsubscribes on disconnect. Envelopes fan on the
    // `setup-event` message name from the progress record's own writes.
    socket.on("setup:subscribe", async (message: { token?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.setupChat) {
        ack?.({ ok: false, code: "E_SETUP_UNAVAILABLE", message: "The setup progress surface is not available on this hub yet." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      try {
        const view = await deps.setupChat.subscribe(token);
        if (!view?.did) {
          ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to follow the setup progress list." });
          return;
        }
        deps.setupChat.registry.subscribe({
          did: view.did,
          id: socket.id,
          emit: (envelope: unknown) => socket.emit("setup-event", envelope),
        });
        ack?.({ ok: true, did: view.did });
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "E_NOT_PERMITTED";
        const message2 = error instanceof Error ? error.message : "Subscribe refused.";
        if (deps.log) deps.log(`setup subscribe refused (${code})`);
        ack?.({ ok: false, code, message: message2 });
      }
    });
    socket.on("setup:unsubscribe", () => deps.setupChat?.unsubscribe(socket.id));
    socket.on("torch:send", async (message: { token?: unknown; text?: unknown; session?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.torchChat?.send) {
        ack?.({ ok: false, code: "E_TORCH_UNAVAILABLE", message: "Torch is not available on this hub yet." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      let view: { did: string } | null = null;
      try {
        view = await deps.torchChat.subscribe(token);
      } catch (error) {
        view = null;
        if (deps.log) deps.log(`torch send refused (identity: ${String((error as { code?: string }).code ?? "E_NOT_PERMITTED")})`);
      }
      if (!view?.did) {
        ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to chat with Torch." });
        return;
      }
      try {
        const accepted = await deps.torchChat.send({
          did: view.did,
          text: typeof message?.text === "string" ? message.text : "",
          session: typeof message?.session === "string" && message.session.trim().length > 0 ? message.session : null,
        });
        ack?.(
          accepted && typeof accepted === "object"
            ? (Object.fromEntries(Object.entries(accepted)) as Record<string, unknown>)
            : { ok: true },
        );
      } catch (error) {
        const code = (error as { code?: string }).code ?? "E_NOT_PERMITTED";
        ack?.({ ok: false, code, message: (error as Error).message });
      }
    });
    socket.on("torch:stop", async (message: { token?: unknown; session?: unknown } = {}, ack?: (result: Record<string, unknown>) => void) => {
      if (!deps.torchChat?.stop) {
        ack?.({ ok: false, code: "E_TORCH_UNAVAILABLE", message: "Torch is not available on this hub yet." });
        return;
      }
      const token = typeof message?.token === "string" ? message.token : null;
      const stopSession = typeof message?.session === "string" && message.session.trim().length > 0 ? message.session : null;
      let view: { did: string } | null = null;
      try {
        view = await deps.torchChat.subscribe(token);
      } catch {
        view = null;
      }
      if (!view?.did) {
        ack?.({ ok: false, code: "E_MUST_SIGN_IN", message: "Sign in to stop Torch's turn." });
        return;
      }
      await deps.torchChat.stop(view.did, stopSession);
      ack?.({ ok: true });
    });
    socket.on("disconnect", () => {
      deps.realtime?.unsubscribe(socket.id);
      deps.agentChat?.unsubscribe(socket.id);
      deps.jobsChat?.unsubscribe(socket.id);
      deps.workspaceChat?.unsubscribe(socket.id);
      deps.rosterChat?.unsubscribe(socket.id);
      deps.torchChat?.unsubscribe(socket.id);
      deps.setupChat?.unsubscribe(socket.id);
    });
  });
  io.engine.on("connection_error", (error) => {
    if (deps.log) deps.log(`realtime handshake refused: ${String((error as { message?: string }).message ?? "unknown")}`);
  });
  return io;
}

export default attachRealtimeGateway;