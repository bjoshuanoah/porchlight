// index.js — the public surface of the agent runtime library (PORCH-147).
//
// The library's exported contract: the agent loop, the per-member memory
// stream, SOUL injection, topics, sessions, keysets, and the MCP client.
// Hub-specific
// integrations (profile routing, tool registry wiring, delegation
// enforcement) stay OUT of the library — this package imports nothing
// hub-specific, keeping the open-source boundary clean from day one.

export { AgentRuntime } from "./runtime.js";
export { AgentEntity, DEFAULT_MAX_TOOL_TURNS, TOOL_RECORD_TEXT_CAP, capToolRecord, triggerEnvelopeNote, WAKE_TRIGGER_KIND, APPROVAL_TRIGGER_KIND, QUIET_CLOSE_TOOL, QUIET_CLOSE_DESCRIPTOR } from "./agent.js";
export { PROVIDER_CLASSES } from "./constants.js";
export { ToolRegistry, assertMemberAuthority } from "./tools.js";
export {
	TOOL_GATE_FAMILIES,
	TOOL_CONTRACTS,
	TOOL_CONTRACT_TOOLS,
	WORKSPACE_TOOL_CONTRACT,
	WEB_TOOL_CONTRACT,
	ARTIFACTS_TOOL_CONTRACT,
	JOBS_TOOL_CONTRACT,
	toolContractImplementation,
} from "./tool-contracts.js";
export {
	assertSearchProvider,
	normalizeSearchInput,
	WEB_SEARCH_DEFAULT_LIMIT,
	WEB_SEARCH_MAX_LIMIT,
	WEB_SEARCH_RESULT_FIELDS,
} from "./search-provider.js";
export { MemoryStream, SESSION_DEFAULT } from "./memory.js";
export { isEffectivelyEmpty } from "./silence.js";
export { TopicsStore } from "./topics.js";
export { SessionsStore } from "./sessions.js";
export { KeysetStore } from "./keyset.js";
export { MemberStore, MapBackend, createMemberStores, STORE_SCOPES } from "./store.js";
export { MemoryEngine, ENGINE_DEFAULTS, SUMMARIZER_LAW, clampSummary, parseTopicSummaryLines } from "./engine.js";
export {
	// PORCH-183: the four-way drift verdict pipeline's public constants —
	// the verdict family (fork | tangent | continue | regenerate_label),
	// the distinct failure verdict, the windowed cadence, the
	// no-LLM boundary caps, and the shared parser.
	DRIFT_VERDICTS,
	DRIFT_EVAL_FAILURE_VERDICT,
	DRIFT_BATCH_SIZE,
	DRIFT_EVAL_WINDOW,
	DRIFT_EVAL_MAX_ATTEMPTS,
	DRIFT_SCAN_BACK_CAP,
	DRIFT_FORCE_FORK_CEILING,
	CHECKPOINT_FIRST_MESSAGES,
	CHECKPOINT_INTERVAL_MESSAGES,
	parseDriftVerdict,
	assembleDriftBatch,
	buildDriftPrompt,
	computeRelocation,
	snapRelocationToTurnBoundary,
	detectBoundary,
	nextCheckpointMilestone,
	isCheckpointDue,
} from "./drift.js";
export { MEMORY_TOOLS, memoryToolDescriptors, MEMORY_TOOL_NAMES } from "./memory-tools.js";
export { renderSoulInjection, normalizeSoul, DEFAULT_SOUL } from "./soul.js";
export { McpClient, StdioTransport, MCP_PROTOCOL_VERSION } from "./mcp/client.js";
export { AgentIsolationError } from "./errors.js";
export { AgentCurationError } from "./errors.js";
