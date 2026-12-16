/**
 * The hub's per-class inference providers (PORCH-165). The conversation
 * turn rides @porchlight/agent-runtime's composition seam 1 with the ONE
 * profile router — these are the per-class implementations the resolved
 * profile's compute class lands on:
 *
 *  - "openai-spec": any OpenAI-compatible /chat/completions endpoint
 *    (streaming via SSE when the runtime forwards onToken).
 *  - "local-server": the Ollama-class /api/chat protocol (streaming via
 *    NDJSON). No "native-mlx" provider is registered hub-side — the native
 *    class is the platform's own runtime's business, and the profile
 *    router names E_PROVIDER_UNCONFIGURED when a profile resolves to it.
 *
 * Never silent: a provider that cannot answer throws a plain,
 * family-facing error — the profile router records the degradation on the
 * provenance trail and rethrows the named E_PROVIDER_DEGRADED state;
 * where an explicitly configured fallback passes the same member gates,
 * the router's own fallback ride takes it. A TRANSIENT connect/status
 * failure retries at most twice, each retry reported through onRetry
 * (the provider_retry activity family) — never a silent re-ride, never a
 * retry after any streamed token.
 *
 * Privacy law of record (TS 2): the endpoint store carries a REFERENCE
 * (credentialRef), never credential text. The hub's credential store of
 * record (assembled as `inference_secrets`) resolves that ref to the text,
 * which rides these calls as `Authorization: Bearer …` and nothing else —
 * never a log line, never a refusal, never a provenance row. Nov 29 user
 * report: with a dead `secref_…` (a ref nothing resolved), the Ollama Cloud
 * endpoint probed "reachable" unauthenticated while every model call itself
 * refused with 401 — the probe and the call now both ride the SAME stored
 * credential. (Secret resolution is no longer future work — see assemble.js.)
 */

const JSON_HEADERS = { "content-type": "application/json" };

/**
 * @param {{
 *   endpoints: import("@porchlight/shared").CollectionLike,
 *     The inference_endpoints collection of record — the SAME store the
 *     discovery/LLM-settings flows write; rows carry `serviceAddress` and
 *     a `credentialRef` reference only (never credential text).
 *   secrets?: import("@porchlight/shared").CollectionLike | null,
 *     The credential store of record — resolves `credentialRef` to the text
 *     that rides the authorization header. Absent → a credentialRef that
 *     cannot be resolved refuses in plain language BEFORE the call (a stored
 *     credential that resolves to nothing must not degrade silently).
 *   fetchImpl?: typeof fetch,
 *   log?: null,
 *     Accepted for signature parity with the profile router's sinks — the
 *     per-class providers themselves stay silent (zero telemetry); logging
 *     rides the router's member-tagged sink.
 *   }}
 * @returns {{ "openai-spec": object, "local-server": object }}
 *   The per-class providers the profile router routes across.
 */
export function createHubInferenceProviders({ endpoints, secrets = null, fetchImpl = fetch, log: _log = null } = {}) {
  if (!endpoints || typeof endpoints.findOne !== "function") {
    throw new TypeError("createHubInferenceProviders: the inference_endpoints collection of record is required");
  }
  if (typeof fetchImpl !== "function") {
    throw new TypeError("createHubInferenceProviders: fetchImpl must be a fetch implementation");
  }
  // The endpoint REFERENCE resolves against the store of record; a missing
  // or unresolvable ref refuses in plain language (the router wraps the
  // refusal into the named degradation — the member sees why, never an
  // internal id, address, or reference).
  const REFUSAL_SUFFIX = " — the hub admin needs to re-save the credential in LLM Settings.";
  const resolveServiceAddress = async (endpointRef) => {
    if (typeof endpointRef !== "string" || endpointRef.length === 0) {
      throw new Error("This profile's model has no endpoint behind it yet — the hub admin needs to finish setting it up in LLM Settings.");
    }
    const row = await endpoints.findOne({ _id: endpointRef });
    if (!row || typeof row.serviceAddress !== "string" || row.serviceAddress.length === 0) {
      throw new Error("The endpoint behind this profile's model is no longer configured — the hub admin needs to re-point it in LLM Settings.");
    }
    return row;
  };
  // The credential REFERENCE resolves against the credential store of record;
  // the returned text rides the authorization header and nothing else. A
  // stored credential that resolves to nothing refuses BEFORE the call rather
  // than degrading into a guaranteed 401 at the endpoint.
  const resolveAuthHeaders = async (row) => {
    if (!row.credentialRef) return {};
    if (!secrets || typeof secrets.findOne !== "function") {
      throw new Error(`The endpoint behind this profile has a stored credential the hub cannot resolve${REFUSAL_SUFFIX}`);
    }
    const secretRow = await secrets.findOne({ _id: row.credentialRef });
    if (!secretRow || typeof secretRow.credential !== "string" || secretRow.credential.length === 0) {
      throw new Error(`The endpoint behind this profile has a stored credential the hub cannot resolve${REFUSAL_SUFFIX}`);
    }
    return { authorization: `Bearer ${secretRow.credential}` };
  };
  // Status-only refusals: an endpoint's error body could quote endpoint-
  // side internals — the refusal never says what was withheld.
  const refuse = (response) => {
    if (response.ok) return;
    throw new Error(`The model endpoint refused the request (HTTP ${String(response.status)}).`);
  };

  // The bounded transient retry seam (PORCH-181's provider_retry family):
  // the CALL's connect/status phase retries at most twice on transient
  // failures (network resets/timeouts, HTTP 429/502/503/504), each retry
  // reported through the caller's onRetry BEFORE it happens — never
  // silent. A failure after any streamed token never retries (the deltas
  // already rode the wire; a retry would duplicate the member's stream).
  const TRANSIENT_STATUS = new Set([429, 502, 503, 504]);
  const TRANSIENT_CODES = ["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "UND_ERR_SOCKET"];
  const RETRY_DELAYS_MS = [400, 1200];
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const reportRetry = (call, attempt, reason) => {
    if (typeof call?.onRetry === "function") {
      call.onRetry({ attempt: attempt + 1, delayMs: RETRY_DELAYS_MS[attempt], reason });
    }
  };
  const postForAnswer = async ({ serviceAddress, path, auth, body, call }) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetchImpl(new URL(path, serviceAddress), {
          method: "POST",
          headers: { ...JSON_HEADERS, ...auth },
          body: JSON.stringify(body),
          ...(call?.signal ? { signal: call.signal } : {}),
        });
        if (!response.ok && attempt < RETRY_DELAYS_MS.length && TRANSIENT_STATUS.has(response.status) && !call?.signal?.aborted) {
          reportRetry(call, attempt, `HTTP ${String(response.status)}`);
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        refuse(response);
        return response;
      } catch (error) {
        if (call?.signal?.aborted) return { aborted: true };
        const code = error?.cause?.code ?? error?.code;
        if (attempt < RETRY_DELAYS_MS.length && TRANSIENT_CODES.includes(code)) {
          reportRetry(call, attempt, code);
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw new Error(`The model endpoint could not be reached (${String(code ?? error?.message ?? "unreachable")}).`);
      }
    }
  };

  /** OpenAI-spec class: POST {serviceAddress}/chat/completions. */
  const completeOpenAISpec = async (call) => {
    const row = await resolveServiceAddress(call?.endpointRef);
    const auth = await resolveAuthHeaders(row);
    const streaming = typeof call?.onToken === "function";
    const body = {
      model: call?.modelId,
      messages: chatMessages(call, "openai-spec"),
      stream: streaming,
    };
    if (Array.isArray(call?.tools) && call.tools.length > 0) body.tools = wireTools(call.tools);
    const response = await postForAnswer({ serviceAddress: row.serviceAddress, path: "/chat/completions", auth, body, call });
    if (response.aborted) return { text: "", modelId: call?.modelId ?? null, aborted: true };
    if (!streaming) {
      const doc = await response.json().catch(() => null);
      return openAIResponse(doc, call);
    }
    return openAIStream(response, call);
  };

  /** Ollama-class: POST {serviceAddress}/api/chat. */
  const completeLocalServer = async (call) => {
    const row = await resolveServiceAddress(call?.endpointRef);
    const auth = await resolveAuthHeaders(row);
    const streaming = typeof call?.onToken === "function";
    const body = {
      model: call?.modelId,
      messages: chatMessages(call, "local-server"),
      stream: streaming,
    };
    if (Array.isArray(call?.tools) && call.tools.length > 0) body.tools = wireTools(call.tools);
    const response = await postForAnswer({ serviceAddress: row.serviceAddress, path: "/api/chat", auth, body, call });
    if (response.aborted) return { text: "", modelId: call?.modelId ?? null, aborted: true };
    if (!streaming) {
      const doc = await response.json().catch(() => null);
      return localServerResponse(doc, call);
    }
    return localServerStream(response, call);
  };

  return {
    "openai-spec": { name: "openai-spec", providerClass: "openai-spec", complete: completeOpenAISpec },
    "local-server": { name: "local-server", providerClass: "local-server", complete: completeLocalServer },
  };
}

/**
 * The registry hands over its own descriptors ({name, description,
 * parameters}) — never wire-shaped tool declarations. THE WIRE needs
 * the OpenAI/Ollama common shape {type: "function", function: {name,
 * description, parameters}} and BOTH protocols refuse anything else
 * (Ollama: HTTP 500 "Unsupported tool type").
 *
 * PORCH-181 (ac-6, the empty-object wire projection retired): every
 * advertised tool declares a real parameter schema of record derived from
 * its service vertical. A descriptor without one fails closed — the wire
 * never projects an inert empty-schema declaration, and no advertised
 * tool is ever one the model cannot bind arguments to.
 */
function wireTools(tools) {
	return tools
		.filter((tool) => typeof tool?.name === "string" && tool.name.length > 0)
		.map((tool) => {
			const parameters = tool.parameters && typeof tool.parameters === "object" ? tool.parameters : null;
			if (!parameters) {
				throw new Error(`Tool ${JSON.stringify(tool.name)} was declared without a parameter schema of record — the wire refuses inert declarations (PORCH-181).`);
			}
			return {
				type: "function",
				function: {
					name: tool.name,
					description: typeof tool.description === "string" ? tool.description : "",
					parameters,
				},
			};
		});
}

/**
 * The chat message projection both wire protocols share, with the
 * tool-round re-entry of record (PORCH-181): a run of tool result rows
 * attaches to the nearest preceding assistant row as `tool_calls` (the
 * round's carrier — synthesized, carrying the call's stored argument
 * payload, when the round stored no narration row) and each tool row
 * becomes a tool message naming its call (openai-spec: `tool_call_id`;
 * local-server: `tool_name`). Never a bare role:"tool" string the
 * provider cannot bind.
 */
function chatMessages(call, flavor = "openai-spec") {
  const rows = Array.isArray(call?.messages) ? call.messages : [];
  const out = [];
  let assistantIndex = -1;
  let nextToolCallId = 0;
  let pending = []; // tool result rows awaiting their assistant carrier
  // The arguments projection of record: OpenAI-spec carries them as the
  // protocol's JSON-string arguments; the Ollama-class native /api/chat
  // requires them as a parsed OBJECT (a string arguments field 400s the
  // endpoint — live-proven on the stage-2 hub, PORCH-182: the tool round
  // re-entry must ride each provider's own protocol shape).
  const projectedToolCallArguments = (args) => {
    if (flavor !== "local-server") return JSON.stringify(args ?? {});
    if (args && typeof args === "object") return args;
    if (typeof args === "string" && args) {
      try { const parsed = JSON.parse(args); return parsed && typeof parsed === "object" ? parsed : {}; }
      catch { return {}; }
    }
    return {};
  };
  const attach = () => {
    if (pending.length === 0) return;
    const carriers = pending.map((e) => ({
      id: e.call.id,
      type: "function",
      function: { name: e.call.function.name, arguments: projectedToolCallArguments(e.call.function.args) },
    }));
    if (assistantIndex >= 0) {
      out[assistantIndex].tool_calls = [...(out[assistantIndex].tool_calls ?? []), ...carriers];
    } else {
      out.push({ role: "assistant", content: "", tool_calls: carriers });
      assistantIndex = out.length - 1;
    }
    for (const entry of pending) {
      out.push({
        role: "tool",
        tool_call_id: entry.call.id,
        ...(flavor === "local-server" ? { tool_name: entry.call.function.name } : {}),
        content: entry.content,
      });
    }
    pending = [];
  };
  for (const row of rows) {
    const role = String(row?.role ?? "user");
    if (role === "tool") {
      nextToolCallId += 1;
      pending.push({
        call: {
          id: `call_${String(nextToolCallId).padStart(3, "0")}`,
          type: "function",
          function: {
            name: String(row?.tool ?? "unknown"),
            args: row?.args ?? {},
          },
        },
        content: String(row?.content ?? ""),
      });
      continue;
    }
    // A non-tool row closes any open tool run: the carrier must precede
    // its results, so they attach to the last assistant row (synthesized
    // when none exists), then the row rides itself.
    attach();
    const projectedRole = role === "agent" || role === "assistant" ? "assistant" : role === "system" ? "system" : "user";
    out.push({ role: projectedRole, content: String(row?.content ?? "") });
    if (projectedRole === "assistant") assistantIndex = out.length - 1;
  }
  attach();
  attachTurnMedia(out, mediaOf(call), flavor);
  return out;
}

/**
 * The turn's vision payload (PORCH-209) projects onto the turn's member
 * message row: the images the member brought into the conversation through
 * referenced posts ride AS prompt content beside the message text. Both
 * wire protocols take base64 pixel payloads, each in its own shape:
 *
 * - openai-spec: the row's content becomes a text part plus image_url
 *   parts (data URIs); the protocol's multimodal content-parts array.
 * - local-server (Ollama-class /api/chat): the row gains `images`, its
 *   array of base64 strings per message.
 *
 * No media row is ever emitted for a system/assistant row: media attaches
 * to the member's own turn. When the assembled context carries no user row
 * (a trigger turn never carries media), the payload drops without error.
 */
function mediaOf(call) {
  return Array.isArray(call?.media) ? call.media.filter((m) => m && typeof m.imageBase64 === "string" && m.imageBase64.length > 0) : [];
}

function attachTurnMedia(rows, media, flavor) {
  if (!Array.isArray(media) || media.length === 0) return;
  let userIndex = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i]?.role === "user") {
      userIndex = i;
      break;
    }
  }
  if (userIndex === -1) return;
  if (flavor === "local-server") {
    rows[userIndex].images = [...(rows[userIndex].images ?? []), ...media.map((m) => m.imageBase64)];
    return;
  }
  rows[userIndex].content = [
    { type: "text", text: rows[userIndex].content },
    ...media.map((m) => ({ type: "image_url", image_url: { url: `data:${typeof m.mime === "string" && m.mime ? m.mime : "image/jpeg"};base64,${m.imageBase64}` } })),
  ];
}

/** OpenAI tool call → the runtime's {name, args} shape (arguments parse or the turn refuses — never a silent drop). */
function toolCallsFromOpenAI(rawToolCalls) {
  const raw = Array.isArray(rawToolCalls) ? rawToolCalls : [];
  const mapped = raw
    .map((call) => ({
      name: typeof call?.function?.name === "string" ? call.function.name : "",
      rawArgs: call?.function?.arguments,
    }))
    .filter((call) => call.name.length > 0);
  if (mapped.length === 0) return null;
  return mapped.map((call) => ({ name: call.name, args: parseArguments(call.rawArgs) }));
}

function parseArguments(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("The model endpoint returned a malformed tool call — the turn is refused, never guessed.");
  }
}

/** The settled non-stream OpenAI-spec response of record. */
function openAIResponse(doc, call) {
  const message = doc?.choices?.[0]?.message ?? {};
  const toolCalls = toolCallsFromOpenAI(message.tool_calls);
  const images = imagePayloadsOf(message);
  return {
    text: typeof message.content === "string" ? message.content : "",
    modelId: typeof doc?.model === "string" && doc.model.length > 0 ? doc.model : call?.modelId,
    ...(toolCalls ? { toolCalls } : {}),
    ...(images ? { images } : {}),
  };
}

/**
 * A multimodal model's own emitted-file carrier, as the wire carried it
 * (PORCH-192 shape 2): the response's `images` array surfaces RAW — the
 * decode point is the image family's sole seam (image-bytes.js). Never
 * fetched, never a screenshot proxy: bytes only.
 */
function imagePayloadsOf(message) {
  const raw = Array.isArray(message?.images) ? message.images : null;
  return raw && raw.length > 0 ? raw : null;
}

/**
 * The streamed OpenAI-spec exchange: SSE lines `data: {...}`, the choice's
 * `delta.content` rides onToken per delta, tool-call deltas accumulate,
 * `data: [DONE]` ends — the settled response still carries the full text
 * (the stream only renders live; the record is the settled answer).
 */
async function openAIStream(response, call) {
  const onToken = call.onToken;
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  let modelId = call?.modelId;
  const toolSlots = new Map();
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
          continue; // keep-alive padding, never an answer fragment
        }
        if (typeof doc?.model === "string" && doc.model.length > 0) modelId = doc.model;
        const delta = doc?.choices?.[0]?.delta ?? {};
        if (typeof delta.content === "string" && delta.content.length > 0) forward(delta.content);
        const toolDeltas = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        for (const toolDelta of toolDeltas) {
          const index = typeof toolDelta?.index === "number" ? toolDelta.index : 0;
          const slot = toolSlots.get(index) ?? { name: "", args: "" };
          if (typeof toolDelta?.function?.name === "string" && toolDelta.function.name.length > 0) slot.name += toolDelta.function.name;
          if (typeof toolDelta?.function?.arguments === "string" && toolDelta.function.arguments.length > 0) slot.args += toolDelta.function.arguments;
          toolSlots.set(index, slot);
        }
      }
    }
  } catch {
    aborted = call?.signal?.aborted ?? false;
    if (!aborted) throw errorReframed();
  }
  if (aborted) {
    // Mid-stream abort: the partial answer carries as-is — the loop's
    // abort seam preserves it and stops the turn honestly. A partial
    // tool-call payload is dropped (a half-call is never parsed).
    return { text: full, modelId, aborted: true };
  }
  const toolCalls = [...toolSlots.values()];
  if (toolCalls.length > 0) {
    return {
      text: full,
      modelId,
      toolCalls: toolCalls.map((slot) => ({ name: slot.name, args: parseArguments(slot.args) })),
    };
  }
  return { text: full, modelId };
}

/** The stream reader's failure reframed plainly (never an endpoint body). */
function errorReframed() {
  return new Error("The model endpoint's answer ended prematurely.");
}

/** The settled non-stream Ollama-class response of record. */
function localServerResponse(doc, call) {
  const message = doc?.message ?? {};
  const toolCalls = toolCallsFromOpenAI(message.tool_calls ?? doc?.tool_calls);
  const images = imagePayloadsOf(message);
  return {
    text: typeof message.content === "string" ? message.content : "",
    modelId: call?.modelId,
    ...(toolCalls ? { toolCalls } : {}),
    ...(images ? { images } : {}),
  };
}

/**
 * The streamed Ollama-class exchange: NDJSON lines, each `{message:
 * {content}}` rides onToken, the final `done: true` line ends.
 *
 * PORCH-181 (ac-1, the live provider tool-call shape): the Ollama-class
 * stream carries the model's tool calls in `message.tool_calls` — one or
 * more NDJSON chunks before (or beside) `done`. The reader accumulates
 * them by index (complete objects per chunk; argument fragments merged
 * when a provider streams the payload in pieces) and the settled response
 * carries every parsed call — the live path's calls were silently dropped
 * here before, which is exactly how tool-intent turns settled with empty
 * compositions and no execution.
 */
async function localServerStream(response, call) {
  const onToken = call.onToken;
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  let done = false;
  let nextSlotIndex = 0;
  let emittedImages = null;
  const toolSlots = new Map();
  const forward = (delta) => {
    full += delta;
    onToken(delta);
  };
  const collectToolCalls = (doc) => {
    const message = doc?.message ?? {};
    const rawCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0
      ? message.tool_calls
      : Array.isArray(doc?.tool_calls) && doc.tool_calls.length > 0
        ? doc.tool_calls
        : null;
    if (!rawCalls) return;
    for (const raw of rawCalls) {
      const index = typeof raw?.index === "number" ? raw.index : nextSlotIndex++;
      const slot = toolSlots.get(index) ?? { name: "", args: "", rawArgs: undefined };
      const name = raw?.function?.name ?? raw?.name;
      if (typeof name === "string" && name.length > 0 && slot.name.length === 0) slot.name = name;
      const rawArgs = raw?.function?.arguments ?? raw?.arguments;
      if (rawArgs !== undefined && rawArgs !== null) {
        if (typeof rawArgs === "string") slot.args += rawArgs;
        else slot.rawArgs = rawArgs; // a complete argument object
      }
      toolSlots.set(index, slot);
    }
  };
  let aborted = false;
  try {
    for await (const chunk of response.body) {
      if (done) break;
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let doc;
        try {
          doc = JSON.parse(trimmed);
        } catch {
          continue;
        }
        const content = doc?.message?.content;
        if (typeof content === "string" && content.length > 0) forward(content);
        collectToolCalls(doc);
        const chunkImages = imagePayloadsOf(doc?.message ?? {});
        if (chunkImages) emittedImages = chunkImages; // the latest chunk's carrier wins
        if (doc?.done === true) {
          done = true;
          break;
        }
      }
    }
  } catch {
    aborted = call?.signal?.aborted ?? false;
    if (!aborted) throw errorReframed();
  }
  if (aborted) {
    // Mid-stream abort: the partial answer carries as-is — the loop's
    // abort seam preserves it and stops the turn honestly. A partial
    // tool-call payload is dropped (a half-call is never parsed).
    return { text: full, modelId: call?.modelId, aborted: true };
  }
  const slots = [...toolSlots.values()].filter((slot) => slot.name.length > 0);
  if (slots.length > 0) {
    return {
      text: full,
      modelId: call?.modelId,
      toolCalls: slots.map((slot) => ({
        name: slot.name,
        args: slot.rawArgs !== undefined ? slot.rawArgs : parseArguments(slot.args.length > 0 ? slot.args : "{}"),
      })),
      ...(emittedImages ? { images: emittedImages } : {}),
    };
  }
  return { text: full, modelId: call?.modelId, ...(emittedImages ? { images: emittedImages } : {}) };
}