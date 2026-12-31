/**
 * PORCH-305, the December 2026 rework of record, Brian — the
 * "connected-oauth" per-class inference provider. The per-authenticated
 * provider rides the SAME settled-response contract the other per-class
 * providers produce ({ text, modelId, toolCalls?, images? } — the shape
 * inference/providers.js settles), so the profile router and the fallback
 * walk treat a connected hop exactly like any other class.
 *
 * Per the connection row's provider:
 *  - "openai" (Codex local-systems class): POST {serviceAddress}/responses
 *    (the ChatGPT Codex backend the Codex client itself calls; verified
 *    against github.com/openai/codex codex-rs/backend-client/src/client.rs
 *    and developers.openai.com, 2026-12-23 — NOT a versioned public API
 *    contract, hence the backend-contract flag on every openai row).
 *    PORCH-326 re-verify 2026-12-31 against the live route (the E_PROVIDER_DEGRADED
 *    HTTP 400 of record on the connected turn): the route refuses a request body
 *    without explicit {"store": false} and {"stream": true} — HTTP 400
 *    {"detail":"Store must be set to false"}, then (once store:false rides)
 *    {"detail":"Stream must be set to true"} — so EVERY call streams and
 *    stores nothing, and a turn without token streaming settles the same SSE
 *    pass (aggregate text via responsesStream; the never-streamed JSON read
 *    of the settled body is gone).
 *  - "anthropic": POST {serviceAddress}/v1/messages with Bearer +
 *    anthropic-version (verified against platform.claude.com Messages API
 *    docs, 2026-12-23; the OAuth access token's inference use is a flag on
 *    the row — see connected-providers.service.js).
 *  - "xai": refuses fail closed — xAI publishes no local-app OAuth (API
 *    keys only; docs.x.ai), so no connected xAI call can ever exist. The
 *    refusal names the flagged state in plain language (ac-5 never silent).
 *
 * Token law: the access token resolves ONLY through
 * connectedService.accessTokenFor(endpointRow) and rides the Authorization
 * header and nothing else — never logged, never projected into an audit or
 * provenance row.
 */

const AUTHNTHROPIC_VERSION_HEADER = "anthropic-version";

/** The hub's max_tokens floor of record for Claude messages (the Messages API requires it; verified against platform.claude.com, 2026-12-23). */
const ANTHROPIC_MAX_TOKENS = 4096;

/**
 * @param {{
 *   connectedService: import("../services/connected-providers.service.js").ConnectedProvidersService,
 *   endpoints: import("@porchlight/shared").CollectionLike,
 *     The inference_endpoints store of record — the call's endpointRef
 *     resolves through it exactly like the other per-class providers.
 *   fetchImpl?: typeof fetch,
 * }} deps
 * @returns {{ name: "connected-oauth", providerClass: "connected-oauth", complete(call) }}
 */
export function createConnectedOauthProvider({ connectedService, endpoints, fetchImpl = fetch }) {
  if (!connectedService || typeof connectedService.accessTokenFor !== "function" || typeof connectedService.connectionForEndpoint !== "function") {
    throw new TypeError("createConnectedOauthProvider: connectedService (the ConnectedProvidersService of record) is required");
  }
  if (!endpoints || typeof endpoints.findOne !== "function") {
    throw new TypeError("createConnectedOauthProvider: the inference_endpoints collection of record is required");
  }
  if (typeof fetchImpl !== "function") {
    throw new TypeError("createConnectedOauthProvider: fetchImpl must be a fetch implementation");
  }

  // The endpoint REFERENCE resolves against the store of record — same
  // refusal shape the other providers throw (the router wraps it into the
  // named degradation: the member sees why, never an internal id/address).
  const resolveEndpointRow = async (endpointRef) => {
    if (typeof endpointRef !== "string" || endpointRef.length === 0) {
      throw new Error("This profile's model has no endpoint behind it yet — the hub admin needs to finish setting it up in LLM Settings.");
    }
    const row = await endpoints.findOne({ _id: endpointRef });
    if (!row || row.providerClass !== "connected-oauth" || typeof row.serviceAddress !== "string" || row.serviceAddress.length === 0) {
      throw new Error("The endpoint behind this profile's model is no longer configured — the hub admin needs to re-point it in LLM Settings.");
    }
    return row;
  };

  // The fail-closed connect-state guard, named once: flagged/revoked states
  // refuse in plain language, never a silent attempt with dead credentials.
  const connectionFor = async (row) => {
    const connection = await connectedService.connectionForEndpoint(row);
    if (!connection) {
      throw new Error("This endpoint has no connected provider record behind it — the hub admin needs to reconnect the provider.");
    }
    if (connection.state === "flagged" && connection.reason) {
      throw new Error(`This provider's connection is flagged and cannot answer: ${connection.reason}`);
    }
    if (connection.state === "revoked" && connection.reason) {
      throw new Error(`The connected provider's connection was revoked: ${connection.reason}`);
    }
    if (connection.state !== "connected") {
      throw new Error("This connected provider is not in a connected state — the hub admin needs to reconnect the provider.");
    }
    if (connection.provider === "xai") {
      // Belt-and-braces on top of the flagged-state refusal: xAI publishes
      // no local-app OAuth (docs.x.ai), so no connected xAI call can exist.
      throw new Error("xAI publishes no local-application OAuth flow — API keys only (docs.x.ai). No connected xAI provider can answer; use an API-key endpoint instead.");
    }
    return connection;
  };

  /** The base-relative path join the connected backends need (the Codex base carries the /backend-api/codex segment — new URL(path, base) would drop it). */
  const pathOn = (serviceAddress, path) => `${String(serviceAddress).replace(/\/+$/, "")}${path}`;

  const postJson = async ({ url, headers, body, call }) => {
    return fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      ...(call?.signal ? { signal: call.signal } : {}),
    });
  };

  /** Tool-argument parse of record — mirrors providers.js parseArguments: malformed tool calls refuse the turn, never guessed. */
  const parseToolArguments = (raw) => {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== "string") return raw;
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error("The model endpoint returned a malformed tool call — the turn is refused, never guessed.");
    }
  };

  /** The Responses wire tools of record: flat {type:"function", name, description, parameters} (verified against developers.openai.com Responses docs, 2026-12-23). */
  const responsesTools = (tools) =>
    (Array.isArray(tools) ? tools : [])
      .filter((tool) => typeof tool?.name === "string" && tool.name.length > 0)
      .map((tool) => {
        const parameters = tool.parameters && typeof tool.parameters === "object" ? tool.parameters : null;
        if (!parameters) {
          throw new Error(`Tool ${JSON.stringify(tool.name)} was declared without a parameter schema of record — the wire refuses inert declarations (PORCH-181).`);
        }
        return { type: "function", name: tool.name, description: typeof tool.description === "string" ? tool.description : "", parameters };
      });

  /**
   * Codex Responses wire (openai): system rows → top-level instructions;
   * user/assistant rows → input message items (user content input_text,
   * assistant content output_text); tool-result runs carry synthesized
   * function_call items followed by function_call_output items (the
   * Responses tool re-entry shape, verified against developers.openai.com
   * tools docs, 2026-12-23). Media projects input_image items exactly when
   * the call actually carried them — never invented content.
   */
  const responsesBody = (call) => {
    const rows = Array.isArray(call?.messages) ? call.messages : [];
    const instructions = rows
      .filter((row) => String(row?.role ?? "user") === "system")
      .map((row) => String(row?.content ?? ""))
      .join("\n\n");
    const media = Array.isArray(call?.media) ? call.media.filter((m) => m && typeof m.imageBase64 === "string" && m.imageBase64.length > 0) : [];
    const input = [];
    let pendingToolResults = [];
    let nextCallId = 0;
    const flushToolResults = () => {
      if (pendingToolResults.length === 0) return;
      for (const entry of pendingToolResults) {
        nextCallId += 1;
        const callId = `call_${String(nextCallId).padStart(3, "0")}`;
        input.push({
          type: "function_call",
          name: String(entry.row?.tool ?? "unknown"),
          arguments: JSON.stringify(entry.row?.args ?? {}),
          call_id: callId,
        });
        input.push({ type: "function_call_output", call_id: callId, output: String(entry.row?.content ?? "") });
      }
      pendingToolResults = [];
    };
    for (const row of rows) {
      const role = String(row?.role ?? "user");
      if (role === "system") continue;
      if (role === "tool") {
        pendingToolResults.push({ row });
        continue;
      }
      flushToolResults();
      const projectedRole = role === "agent" || role === "assistant" ? "assistant" : role === "system" ? "system" : "user";
      const contentType = projectedRole === "assistant" ? "output_text" : "input_text";
      input.push({ type: "message", role: projectedRole, content: [{ type: contentType, text: String(row?.content ?? "") }] });
    }
    flushToolResults();
    // Media rides the turn's last user message (assembled context carries
    // media beside the member's own turn), as input_url-carried pixels.
    if (media.length > 0) {
      for (let i = input.length - 1; i >= 0; i -= 1) {
        if (input[i]?.role === "user") {
          input[i].content = [
            ...input[i].content,
            ...media.map((m) => ({ type: "input_image", image_url: `data:${typeof m.mime === "string" && m.mime ? m.mime : "image/jpeg"};base64,${m.imageBase64}` })),
          ];
          break;
        }
      }
    }
    const body = {
      ...(instructions ? { instructions } : {}),
      input,
      model: call?.modelId,
      // Live-verified against the ChatGPT Codex Responses route, 2026-12-31:
      // the route refuses a body without them — {"detail":"Store must be set
      // to false"}, then {"detail":"Stream must be set to true"} — so every
      // call stores nothing and streams; the settled shape rides the same
      // SSE pass whatever the turn's token streaming asked for.
      store: false,
      stream: true,
    };
    const tools = responsesTools(call?.tools);
    if (tools.length > 0) body.tools = tools;
    return body;
  };

  /** The Codex Responses SSE exchange: response.output_text.delta → onToken (when the turn streams tokens); function-call items accumulate into the settled toolCalls of record. */
  const responsesStream = async (response, call) => {
    const onToken = typeof call?.onToken === "function" ? call.onToken : null;
    const decoder = new TextDecoder();
    let buffer = "";
    let full = "";
    let modelId = call?.modelId ?? null;
    let completed = null;
    const toolSlots = new Map();
    const slotFor = (key) => {
      if (!toolSlots.has(key)) toolSlots.set(key, { name: "", args: "" });
      return toolSlots.get(key);
    };
    const forward = (delta) => {
      full += delta;
      if (onToken) onToken(delta);
    };
    let aborted = false;
    try {
      for await (const chunk of response.body) {
        buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === "[DONE]") continue;
          let doc;
          try {
            doc = JSON.parse(payload);
          } catch {
            continue; // keep-alive padding, never an answer fragment
          }
          if (typeof doc?.model === "string" && doc.model.length > 0) modelId = doc.model;
          if (doc?.type === "response.output_text.delta" && typeof doc.delta === "string" && doc.delta.length > 0) forward(doc.delta);
          if ((doc?.type === "response.output_item.added" || doc?.type === "response.output_item.done") && doc?.item?.type === "function_call") {
            const slot = slotFor(doc?.item?.id ?? doc?.item?.call_id ?? "item");
            if (typeof doc.item.name === "string" && doc.item.name.length > 0) slot.name = doc.item.name;
            if (typeof doc.item.arguments === "string") slot.args = doc.item.arguments;
          }
          if (doc?.type === "response.function_call_arguments.delta" && typeof doc.delta === "string") slotFor(doc?.item_id ?? "item").args += doc.delta;
          if (doc?.type === "response.function_call_arguments.done" && typeof doc.arguments === "string") {
            const slot = slotFor(doc?.item_id ?? "item");
            slot.args = doc.arguments;
          }
          if (doc?.type === "response.completed" && doc?.response) completed = doc.response;
        }
      }
    } catch {
      aborted = call?.signal?.aborted ?? false;
      if (!aborted) throw new Error("The model endpoint's answer ended prematurely.");
    }
    if (aborted) {
      // Mid-stream abort: the partial answer carries as-is; a partial
      // tool-call payload is dropped (a half-call is never parsed).
      return { text: full, modelId, aborted: true };
    }
    if (toolSlots.size === 0 && completed) {
      // Fall back to the completed response's own output items (some
      // backends settle tool calls without streaming item events).
      for (const item of Array.isArray(completed.output) ? completed.output : []) {
        if (item?.type === "function_call") {
          const slot = slotFor(item?.call_id ?? item?.id ?? "item");
          if (typeof item.name === "string" && slot.name.length === 0) slot.name = item.name;
          if (typeof item.arguments === "string" && slot.args.length === 0) slot.args = item.arguments;
        }
        if (item?.type === "message" && full.length === 0) {
          for (const part of Array.isArray(item.content) ? item.content : []) {
            if (part?.type === "output_text" && typeof part.text === "string") full += part.text;
          }
        }
      }
    }
    const toolCalls = [...toolSlots.values()].filter((slot) => slot.name.length > 0);
    if (toolCalls.length > 0) {
      return {
        text: full,
        modelId,
        toolCalls: toolCalls.map((slot) => ({ name: slot.name, args: parseToolArguments(slot.args) })),
      };
    }
    return { text: full, modelId };
  };

  const completeOpenai = async (call, row, token) => {
    const response = await postJson({
      // Verified route: the ChatGPT backend responses path the Codex client calls (mechanics of record carry the /responses suffix), 2026-12-23.
      url: pathOn(row.serviceAddress, "/responses"),
      // Live-verified 2026-12-31: the route answers only the SSE stream
      // (store:false + stream:true are not negotiable — see responsesBody),
      // so the wire announces the stream the responsesStream settles.
      headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
      body: responsesBody(call),
      call,
    });
    if (!response.ok) throw new Error(`The OpenAI (Codex) model endpoint refused the request (HTTP ${String(response.status)}).`);
    if (response.aborted) return { text: "", modelId: call?.modelId ?? null, aborted: true };
    // Every call settles the same SSE pass — a turn without token streaming
    // aggregates the full text through the identical parser (the settled
    // JSON body read of record is gone; the live route never serves one).
    return responsesStream(response, call);
  };

  /**
   * Claude Messages wire (anthropic): system rows → top-level system;
   * user/assistant rows → messages with text content blocks; tool-result
   * runs carry tool_use blocks on the assistant carrier and tool_result
   * blocks in the following user row (the Messages wire shape, verified
   * against platform.claude.com, 2026-12-23). Media projects base64 image
   * source blocks exactly when the call carried them.
   */
  const messagesBody = (call) => {
    const rows = Array.isArray(call?.messages) ? call.messages : [];
    const system = rows
      .filter((row) => String(row?.role ?? "user") === "system")
      .map((row) => String(row?.content ?? ""))
      .join("\n\n");
    const media = Array.isArray(call?.media) ? call.media.filter((m) => m && typeof m.imageBase64 === "string" && m.imageBase64.length > 0) : [];
    const messages = [];
    let nextUseId = 0;
    let assistantIndex = -1;
    const carry = []; // tool result rows awaiting their assistant carrier
    const flushRun = () => {
      if (carry.length === 0) return;
      const useBlocks = carry.map((entry) => {
        nextUseId += 1;
        return { type: "tool_use", id: `toolu_${String(nextUseId).padStart(3, "0")}`, name: String(entry.row?.tool ?? "unknown"), input: entry.row?.args ?? {} };
      });
      if (assistantIndex >= 0) {
        messages[assistantIndex].content.push(...useBlocks);
      } else {
        messages.push({ role: "assistant", content: [...useBlocks] });
        assistantIndex = messages.length - 1;
      }
      messages.push({
        role: "user",
        content: carry.map((entry, at) => ({ type: "tool_result", tool_use_id: useBlocks[at].id, content: String(entry.row?.content ?? "") })),
      });
      carry.length = 0;
    };
    for (const row of rows) {
      const role = String(row?.role ?? "user");
      if (role === "system") continue;
      if (role === "tool") {
        carry.push({ row });
        continue;
      }
      flushRun();
      const projectedRole = role === "agent" || role === "assistant" ? "assistant" : "user";
      const content = [{ type: "text", text: String(row?.content ?? "") }];
      messages.push({ role: projectedRole, content });
      if (projectedRole === "assistant") assistantIndex = messages.length - 1;
    }
    flushRun();
    if (media.length > 0) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === "user") {
          messages[i].content.push(
            ...media.map((m) => ({ type: "image", source: { type: "base64", media_type: typeof m.mime === "string" && m.mime ? m.mime : "image/jpeg", data: m.imageBase64 } })),
          );
          break;
        }
      }
    }
    const body = {
      model: call?.modelId,
      max_tokens: ANTHROPIC_MAX_TOKENS,
      messages,
      stream: typeof call?.onToken === "function",
    };
    if (system) body.system = system;
    const tools = (Array.isArray(call?.tools) ? call.tools : [])
      .filter((tool) => typeof tool?.name === "string" && tool.name.length > 0)
      .map((tool) => {
        const parameters = tool.parameters && typeof tool.parameters === "object" ? tool.parameters : null;
        if (!parameters) {
          throw new Error(`Tool ${JSON.stringify(tool.name)} was declared without a parameter schema of record — the wire refuses inert declarations (PORCH-181).`);
        }
        return { name: tool.name, description: typeof tool.description === "string" ? tool.description : "", input_schema: parameters };
      });
    if (tools.length > 0) body.tools = tools;
    return body;
  };

  /** The Claude Messages SSE exchange: content_block_delta text_delta → onToken; tool_use blocks accumulate into the settled toolCalls of record. */
  const messagesStream = async (response, call) => {
    const onToken = call.onToken;
    const decoder = new TextDecoder();
    let buffer = "";
    let full = "";
    let modelId = call?.modelId ?? null;
    const toolSlots = new Map();
    let nextSlot = 0;
    const forward = (delta) => {
      full += delta;
      onToken(delta);
    };
    let aborted = false;
    try {
      for await (const chunk of response.body) {
        buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === "[DONE]") continue;
          let doc;
          try {
            doc = JSON.parse(payload);
          } catch {
            continue;
          }
          const index = typeof doc?.index === "number" ? doc.index : nextSlot;
          if (doc?.type === "content_block_start" && doc?.content_block?.type === "tool_use") {
            toolSlots.set(index, { name: doc.content_block.name ?? "", args: "" });
          }
          if (doc?.type === "content_block_delta") {
            if (doc?.delta?.type === "text_delta" && typeof doc.delta.text === "string" && doc.delta.text.length > 0) forward(doc.delta.text);
            if (doc?.delta?.type === "input_json_delta" && typeof doc.delta.partial_json === "string") {
              const slot = toolSlots.get(index) ?? { name: "", args: "" };
              slot.args += doc.delta.partial_json;
              toolSlots.set(index, slot);
            }
          }
        }
      }
    } catch {
      aborted = call?.signal?.aborted ?? false;
      if (!aborted) throw new Error("The model endpoint's answer ended prematurely.");
    }
    if (aborted) {
      return { text: full, modelId, aborted: true };
    }
    const toolCalls = [...toolSlots.values()].filter((slot) => slot.name.length > 0);
    if (toolCalls.length > 0) {
      return {
        text: full,
        modelId,
        toolCalls: toolCalls.map((slot) => ({ name: slot.name, args: parseToolArguments(slot.args) })),
      };
    }
    return { text: full, modelId };
  };

  /** The settled non-stream Claude Messages response of record (content[].text; tool_use blocks → toolCalls). */
  const messagesResponse = (doc, call) => {
    let text = "";
    const toolCalls = [];
    for (const block of Array.isArray(doc?.content) ? doc.content : []) {
      if (block?.type === "text" && typeof block.text === "string") text += block.text;
      if (block?.type === "tool_use") {
        toolCalls.push({ name: typeof block.name === "string" ? block.name : "", args: block.input ?? {} });
      }
    }
    const calls = toolCalls.filter((callRow) => callRow.name.length > 0);
    return {
      text,
      modelId: typeof doc?.model === "string" && doc.model.length > 0 ? doc.model : call?.modelId ?? null,
      ...(calls.length > 0 ? { toolCalls: calls.map((callRow) => ({ name: callRow.name, args: callRow.args })) } : {}),
    };
  };

  const completeAnthropic = async (call, row, token) => {
    const streaming = typeof call?.onToken === "function";
    const response = await postJson({
      // Verified route: POST {base}/v1/messages with anthropic-version (platform.claude.com Messages API docs, 2026-12-23).
      url: pathOn(row.serviceAddress, "/v1/messages"),
      headers: { authorization: `Bearer ${token}`, [AUTHNTHROPIC_VERSION_HEADER]: "2023-06-01" },
      body: messagesBody(call),
      call,
    });
    if (!response.ok) throw new Error(`The Anthropic (Claude) model endpoint refused the request (HTTP ${String(response.status)}).`);
    if (response.aborted) return { text: "", modelId: call?.modelId ?? null, aborted: true };
    if (!streaming) {
      const doc = await response.json().catch(() => null);
      return messagesResponse(doc, call);
    }
    return messagesStream(response, call);
  };

  const complete = async (call) => {
    const row = await resolveEndpointRow(call?.endpointRef);
    const connection = await connectionFor(row);
    // Token law: resolve through the service seam only — the text rides the
    // Authorization header and nothing else, and an expired token refreshes
    // inside the seam (never inline here).
    const token = await connectedService.accessTokenFor(row);
    if (connection.provider === "anthropic") return completeAnthropic(call, row, token);
    return completeOpenai(call, row, token);
  };

  return { name: "connected-oauth", providerClass: "connected-oauth", complete };
}
