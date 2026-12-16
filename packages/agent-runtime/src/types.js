// types.js — contract types for the agent runtime library (PORCH-147).
//
// JSDoc typedefs of record. This file carries no executable code; the
// runtime's seams are documented here and mirrored in README.md.

/**
 * The engine's three compute classes (PORCH-I-009 TS 1): the same family the
 * engine's InferenceProvider pattern rides. A profile-selected model rides
 * an InferenceProvider implementation the runtime's inference seam consumes
 * (PORCH-147 composition seam 1 — profiles machinery, PORCH-148, plugs
 * profile resolution into exactly this seam; no parallel inference path).
 *
 * @typedef {"native-mlx" | "openai-spec" | "local-server"} ProviderClass
 */

/**
 * The inference seam of record (PORCH-147 composition seam 1).
 *
 * A provider is a plain object — the detection package's InferenceProvider
 * pattern (PORCH-I-009 TS 5) carried into the chat domain:
 *   - `name: string` — provider id (e.g. "ollama-glm", "mlx-native")
 *   - `providerClass: ProviderClass` — one of the engine's three compute
 *     classes
 *   - `complete(request): Promise<InferenceResponse>` — one inference call
 *
 * The profile router (PORCH-148) presents itself as this same provider: a
 * router declares `providerClasses` — the engine's compute classes it routes
 * across — instead of a single `providerClass`, and every response carries
 * the `providerClass` that actually answered (recorded on the provenance
 * line). There is no parallel inference path.
 *
 * @typedef {object} InferenceProvider
 * @property {string} name
 * @property {ProviderClass} [providerClass]
 * @property {ProviderClass[]} [providerClasses]
 * @property {(request: {
 *   memberId: string,
 *   sessionId: string,
 *   messages: { role: string, content: string }[],
 *   tools: { name: string, description?: string }[],
 *   media?: { mime?: string, imageBase64: string, note?: string }[],
 *   onToken?: (delta: string) => void,
 * }) => Promise<InferenceResponse>} complete
 *   When `onToken` is present the provider MAY stream: call it with each
 *   partial text delta as it arrives, and still settle the full response
 *   here — the settled response is the record of record, the stream only
 *   renders live. Absent (or when the provider does not stream), the
 *   settled response is the whole answer with no streaming.
 *   `media` (PORCH-209) is the turn's optional vision payload — the images
 *   the acting member brought into the conversation via a referenced post,
 *   a composer attachment, or a mid-turn tool result the loop promoted
 *   (tool-sight: a successful tool result may carry `media` image rows,
 *   most notably workspace_read on an image file; promotions ride the same
 *   turn cap discipline and are stored stripped). The loop carries it to
 *   the seam on every round and NEVER stores it: media exists only
 *   inside the turn being processed, so it rides the request only, never a
 *   memory entry, never a context document. The provider decides how (or
 *   whether) the resolved model consumes it.
 */

/**
 * The response the inference seam returns:
 *   - `text: string` — this turn's answer
 *   - `toolCalls?: {name, args?}[]` — when present, the loop executes each
 *     named tool through the tool-execution seam with the member-derived
 *     authority, appends the outcomes as tool turns, and calls the seam
 *     again (up to the runTurn maxToolTurns guard)
 *   - `modelId?: string` — which model answered; recorded on the entity's
 *     provenance line (which model answered, under which provider/class,
 *     at which time)
 *   - `providerClass?: ProviderClass` — a profile router's response carries
 *     the compute class that actually answered (PORCH-148)
 *
 * @typedef {object} InferenceResponse
 * @property {string} [text]
 * @property {{ name: string, args?: object }[]} [toolCalls]
 * @property {string} [modelId]
 */

/**
 * The tool-execution seam of record (PORCH-147 ac-4). Registry-registered
 * tools; the registry passes exactly member-derived authority to `run` — a
 * frozen `{ memberId, scopes }` resolved per call by the runtime's injected
 * authority resolver (the hub's delegation enforcement, PORCH-149, plugs the
 * home module's authorization service in as that resolver). A missing or
 * mismatched authority refuses fail closed.
 *
 * @typedef {object} AgentTool
 * @property {string} name
 * @property {string} [description]
 * @property {(args: object, authority: { memberId: string, scopes: string[] }) => Promise<unknown>} run
 */

/**
 * Member-derived authority: what the acting member is, no more. Never
 * fabricated inside the library — always resolved through the injected
 * authority resolver and passed verbatim to the tool.
 *
 * @typedef {object} MemberAuthority
 * @property {string} memberId
 * @property {string[]} scopes
 */

/**
 * The storage seam (PORCH-147 isolation contract). Backend-agnostic: the
 * library reads/writes only through these namespaced operations; the hub
 * module injects a Mongo-backed implementation. Every key the runtime emits
 * is already namespaced `member:<memberId>:<scope>:<key>` — one query
 * touches one member's records.
 *
 * @typedef {object} KeyValueBackend
 * @property {(key: string) => Promise<unknown>} get
 * @property {(key: string, value: unknown) => Promise<unknown>} set
 * @property {(key: string) => Promise<unknown>} delete
 * @property {(prefix: string) => Promise<{ key: string, value: unknown }[]>} list
 */

/**
 * A member's SOUL document (the per-member system-injection of record):
 * `identity` is the one required field; `voice` and `law` carry the member's
 * own discipline lines.
 *
 * @typedef {object} Soul
 * @property {string} identity
 * @property {string} [voice]
 * @property {string[]} [law]
 */

export {};
