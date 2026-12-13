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
 * the router's own fallback ride takes it. No retry, no swallow.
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

  /** OpenAI-spec class: POST {serviceAddress}/chat/completions. */
  const completeOpenAISpec = async (call) => {
    const row = await resolveServiceAddress(call?.endpointRef);
    const auth = await resolveAuthHeaders(row);
    const streaming = typeof call?.onToken === "function";
    const body = {
      model: call?.modelId,
      messages: chatMessages(call),
      stream: streaming,
    };
    if (Array.isArray(call?.tools) && call.tools.length > 0) body.tools = wireTools(call.tools);
    let response;
    try {
      response = await fetchImpl(new URL("/chat/completions", row.serviceAddress), {
        method: "POST",
        headers: { ...JSON_HEADERS, ...auth },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new Error(`The model endpoint could not be reached (${String(error?.cause?.code ?? error?.message ?? "unreachable")}).`);
    }
    refuse(response);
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
      messages: chatMessages(call),
      stream: streaming,
    };
    if (Array.isArray(call?.tools) && call.tools.length > 0) body.tools = wireTools(call.tools);
    let response;
    try {
      response = await fetchImpl(new URL("/api/chat", row.serviceAddress), {
        method: "POST",
        headers: { ...JSON_HEADERS, ...auth },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new Error(`The model endpoint could not be reached (${String(error?.cause?.code ?? error?.message ?? "unreachable")}).`);
    }
    refuse(response);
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
 * The registry hands over its own descriptors ({name, description, uiRoute,
 * homeScope?, run}) — never wire-shaped tool declarations. THE WIRE needs
 * the OpenAI/Ollama common shape {type: "function", function: {name,
 * description, parameters}} and BOTH protocols refuse anything else
 * (Ollama: HTTP 500 "Unsupported tool type" — the Nov 30 member-agent
 * "Degraded — provider could not answer" wave). A descriptor carries its
 * own parameter schema of record when it declares one (PORCH-178's memory
 * family does — executability at declaration time); descriptors without a
 * schema project the empty-object schema, and the runtime's settled-answer
 * law (arguments parse or the turn refuses) already guards interpretation.
 */
function wireTools(tools) {
	return tools
		.filter((tool) => typeof tool?.name === "string" && tool.name.length > 0)
		.map((tool) => ({
			type: "function",
			function: {
				name: tool.name,
				description: typeof tool.description === "string" ? tool.description : "",
				// A descriptor's own parameter schema of record rides verbatim
				// (PORCH-178's memory family carries real parameter schemas —
				// executability at declaration time); the empty-object schema
				// stays the fallback for descriptors that declare none.
				parameters: tool.parameters && typeof tool.parameters === "object"
					? tool.parameters
					: { type: "object", properties: {}, required: [] },
			},
		}));
}

/** The chat message projection both wire protocols share. */
function chatMessages(call) {
  return (Array.isArray(call?.messages) ? call.messages : []).map((message) => ({
    role: String(message?.role ?? "user"),
    content: String(message?.content ?? ""),
  }));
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
  return {
    text: typeof message.content === "string" ? message.content : "",
    modelId: typeof doc?.model === "string" && doc.model.length > 0 ? doc.model : call?.modelId,
    ...(toolCalls ? { toolCalls } : {}),
  };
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

/** The settled non-stream Ollama-class response of record. */
function localServerResponse(doc, call) {
  const message = doc?.message ?? {};
  const toolCalls = toolCallsFromOpenAI(message.tool_calls ?? doc?.tool_calls);
  return {
    text: typeof message.content === "string" ? message.content : "",
    modelId: call?.modelId,
    ...(toolCalls ? { toolCalls } : {}),
  };
}

/**
 * The streamed Ollama-class exchange: NDJSON lines, each `{message:
 * {content}}` rides onToken, the final `done: true` line ends.
 */
async function localServerStream(response, call) {
  const onToken = call.onToken;
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  let done = false;
  const forward = (delta) => {
    full += delta;
    onToken(delta);
  };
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
      if (doc?.done === true) {
        done = true;
        break;
      }
      const content = doc?.message?.content;
      if (typeof content === "string" && content.length > 0) forward(content);
    }
  }
  return { text: full, modelId: call?.modelId };
}