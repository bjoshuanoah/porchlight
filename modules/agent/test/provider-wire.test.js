// PORCH-181: the live provider seam — the wire shapes the member agent's
// turn rides. The streamed Ollama-class path parses the model's tool calls
// (the live-path empty-row root cause), the wire projects every advertised
// tool with its real parameter schema from its service vertical (the
// empty-object projection retired), and tool results re-enter the
// provider's context in the provider's exact call/result shape.

import { test } from "node:test";
import assert from "node:assert/strict";

import { createHubInferenceProviders } from "../src/inference/providers.js";

function endpointRow() {
  return { _id: "endpoint_ref", serviceAddress: "http://127.0.0.1:0", credentialRef: null };
}

function store() {
  const rows = [];
  return {
    rows,
    findOne: async (query) => rows.find((row) => (query._id ? row._id === query._id : Object.entries(query).every(([key, value]) => row[key] === value))) ?? null,
    insertOne: async (row) => { rows.push(row); return row; },
  };
}

const HOME_DESCRIPTOR = {
  name: "home_device_command",
  description: "Send one command to one device.",
  parameters: {
    type: "object",
    properties: { deviceId: { type: "string" }, command: { type: "string" } },
    required: ["deviceId", "command"],
  },
};

/** The streamed Ollama-class exchange: the fetch stub serves an NDJSON body. */
function ndjsonFetch(lines) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), body: JSON.parse(init.body) });
    const chunks = [...lines];
    return {
      ok: true,
      body: (async function* () {
        for (const line of chunks) yield line + "\n";
      })(),
      json: async () => JSON.parse(chunks.at(-1) ?? "{}"),
    };
  };
  return { seen, fetchImpl };
}

test("the streamed local-server path parses the model's tool calls — the live-path empty-row fix", async () => {
  const endpoints = store();
  endpoints.insertOne(endpointRow());
  const { fetchImpl, seen } = ndjsonFetch([
    JSON.stringify({ message: { content: "Let me act on that.", role: "assistant" } }),
    JSON.stringify({ message: { role: "assistant", tool_calls: [{ function: { name: "home_device_command", arguments: { deviceId: "dev-1", command: "off" } } }] } }),
    JSON.stringify({ message: { role: "assistant", content: "" }, done: true }),
  ]);
  const providers = createHubInferenceProviders({ endpoints, fetchImpl });
  const deltas = [];
  const response = await providers["local-server"].complete({
    modelId: "glm-5.3",
    endpointRef: "endpoint_ref",
    messages: [{ role: "user", content: "turn off the porch light" }],
    tools: [HOME_DESCRIPTOR],
    onToken: (delta) => deltas.push(delta),
  });
  assert.deepEqual(response.toolCalls, [{ name: "home_device_command", args: { deviceId: "dev-1", command: "off" } }], "the tool call parsed — never a silent drop");
  assert.equal(response.text, "Let me act on that.");
  // The wire carried the tools with their real schema of record.
  assert.deepEqual(seen[0].body.tools, [{
    type: "function",
    function: {
      name: "home_device_command",
      description: "Send one command to one device.",
      parameters: HOME_DESCRIPTOR.parameters,
    },
  }]);
});

test("the tool round re-enters the provider's context in the provider's exact shape", async () => {
  const endpoints = store();
  endpoints.insertOne(endpointRow());
  const { fetchImpl, seen } = ndjsonFetch([JSON.stringify({ message: { content: "The porch light is off.", role: "assistant" }, done: true })]);
  const providers = createHubInferenceProviders({ endpoints, fetchImpl });
  await providers["local-server"].complete({
    modelId: "glm-5.3",
    endpointRef: "endpoint_ref",
    messages: [
      { role: "user", content: "turn off the porch light" },
      { role: "assistant", content: "" },
      { role: "tool", content: JSON.stringify({ ok: true, result: { accepted: true } }), tool: "home_device_command", args: { deviceId: "dev-1", command: "off" } },
    ],
  });
  const projected = seen[0].body.messages;
  const assistant = projected.find((m) => m.role === "assistant");
  assert.ok(Array.isArray(assistant.tool_calls) && assistant.tool_calls.length === 1, "the assistant row carried the round's call");
  assert.equal(assistant.tool_calls[0].function.name, "home_device_command");
  // The Ollama-class carrier carries the round's arguments as the native
  // protocol's PARSED OBJECT (a string arguments field 400s the endpoint —
  // the live-proved defect the projection of record retires, PORCH-182).
  assert.deepEqual(assistant.tool_calls[0].function.arguments, { deviceId: "dev-1", command: "off" });
  const toolMessage = projected.find((m) => m.role === "tool");
  assert.equal(toolMessage.tool_name, "home_device_command", "the ollama-class tool message names its tool");
  assert.equal(typeof toolMessage.tool_call_id, "string");
  assert.equal(toolMessage.content, JSON.stringify({ ok: true, result: { accepted: true } }));
});

test("the openai-spec projection maps the same tool round its own way (tool_call_id, no tool_name)", async () => {
  const endpoints = store();
  endpoints.insertOne(endpointRow());
  const { fetchImpl, seen } = ndjsonFetch(['data: [DONE]']);
  const providers = createHubInferenceProviders({ endpoints, fetchImpl });
  await providers["openai-spec"].complete({
    modelId: "gpt-x",
    endpointRef: "endpoint_ref",
    messages: [
      { role: "user", content: "list" },
      { role: "tool", content: "{}", tool: "home_status", args: { homeId: "home_1" } },
    ],
  });
  const toolMessage = seen[0].body.messages.find((m) => m.role === "tool");
  assert.equal(typeof toolMessage.tool_call_id, "string");
  assert.equal(toolMessage.tool_name, undefined, "the openai-spec shape carries no tool_name field");
});

test("the wire refuses an inert descriptor — no empty-object schema projection, no silent stand-in", async () => {
  const endpoints = store();
  endpoints.insertOne(endpointRow());
  const { fetchImpl } = ndjsonFetch([]);
  const providers = createHubInferenceProviders({ endpoints, fetchImpl });
  await assert.rejects(
    () => providers["local-server"].complete({
      modelId: "glm-5.3",
      endpointRef: "endpoint_ref",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "home_list_devices", description: "no schema of record" }],
    }),
    /parameter schema of record/,
  );
});

test("a provider_retry rides the inference call — the activity family's retry fact, never silent", async () => {
  const endpoints = store();
  endpoints.insertOne(endpointRow());
  const retries = [];
  let attempts = 0;
  const fetchImpl = async () => {
    attempts++;
    if (attempts === 1) return { ok: false, status: 503, statusText: "unavailable" };
    const doc = JSON.stringify({ message: { content: "recovered", role: "assistant" }, done: true });
    return {
      ok: true,
      body: (async function* () {
        yield doc + "\n";
      })(),
      json: async () => JSON.parse(doc),
    };
  };
  const providers = createHubInferenceProviders({ endpoints, fetchImpl });
  const response = await providers["local-server"].complete({
    modelId: "glm-5.3",
    endpointRef: "endpoint_ref",
    messages: [{ role: "user", content: "hi" }],
    onRetry: (fact) => retries.push(fact),
  });
  assert.equal(response.text, "recovered");
  assert.deepEqual(retries, [{ attempt: 1, delayMs: 400, reason: "HTTP 503" }], "the transient retry reported before it re-attempted");
});
