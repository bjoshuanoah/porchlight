/**
 * The member memory service (PORCH-173). The honest view of what the
 * member's agent carries — the runtime memory system's own records, read
 * through the ONE runtime the conversation owns (no parallel store, no
 * second memory read path). Full history is read-only (management is
 * topic-level in V1: nothing is ever deleted); remembered topics carry
 * attribution (member-set vs agent-curated); the member's remember and
 * set-down choices are the curation records of record and are protected
 * from agent curation by the runtime's precedence law (the refusal audits
 * here, like a delegation refusal).
 */
import { fail } from "./errors.js";
import { agentProjection } from "./agents.service.js";
import { AgentCurationError } from "@porchlight/agent-runtime";

const STORE_NOT_WIRED =
  "Agent conversation storage is not wired on this hub yet — the hub did not connect its member store. Nothing was stored or sent.";

/**
 * PORCH-173 pagination of record: the honest view serves the full-history
 * window page-bounded (the stream is never compacted; the same page law
 * the conversation history rides).
 */
const MEMORY_PAGE_DEFAULT = 100;
const MEMORY_PAGE_MAX = 200;

/** @returns {number} a page bound: the caller's limit clamped to the record */
function pageLimit(limit) {
  const n = Number(limit ?? MEMORY_PAGE_DEFAULT);
  if (!Number.isInteger(n) || n < 1) {
    return fail("E_VALIDATION", "History serving takes a whole-number page size.");
  }
  return Math.min(n, MEMORY_PAGE_MAX);
}


/**
 * One topic row of the member's memory views: the runtime topic record's
 * real shape (PORCH-178: title and summary from the JIT summarization, the
 * tri-state curation fields of record) plus the curation attribution (who
 * set the remembered state, when). The runtime record is the single store —
 * this is a projection, never a copy.
 *
 * PORCH-270: the row's remembered flag reads the runtime's REAL carried
 * state (TS 7's read path: the remembered set is `keepInMemory` true and
 * `deprecated` false — the reference's TopicDropdown reads the same real
 * flags). The curation-record trail is attribution only (state, setBy, at):
 * the trail's last action never re-renders a state the topic record's
 * flags do not hold — that trail-read was the gray-loop defect (a member
 * reset landed gray, then re-rendered remembered from its own retire/
 * un-retire trail, leaving the member cycling teal ↔ red forever).
 */
// PORCH-284: the projection is shared verbatim — the entries page's
// session topic index renders the same row shape as the memory view's
// topics read (one projection path, never a second one).
export function topicProjection(topicRow, record) {
  const deprecated = Boolean(topicRow.deprecated);
  return {
    id: topicRow.id, // PORCH-235: the topic's id of record — the deep-link addressability identity (the same id the entries route validates)
    topic: topicRow.name,
    title: topicRow.title ?? topicRow.name,
    summary: topicRow.summary ?? null,
    entries: topicRow.entryCount,
    remembered: Boolean(topicRow.keepInMemory) && !deprecated,
    state: record ? record.action : null,
    setBy: record ? record.actor : null,
    at: record ? record.at : null,
    keepInMemoryManuallySet: Boolean(topicRow.keepInMemoryManuallySet),
    deprecated: Boolean(topicRow.deprecated),
    deprecatedManuallySet: Boolean(topicRow.deprecatedManuallySet),
    pendingDeprecation: Boolean(topicRow.pendingDeprecation),
  };
}

export class MemberMemoryService {
  /**
   * @param {{
   *   conversations: import("./conversation.service.js").ConversationService,
   *     The conversation service of record — its one runtime owns the
   *     member entities; the memory view never builds a second runtime.
   *   agents: import("./agents.service.js").MemberAgentService,
   *   audit: import("./audit.service.js").AgentAuditService,
   *   now?: () => string,
   * }} deps
   */
  constructor({ conversations, agents, audit, now = () => new Date().toISOString() }) {
    if (!conversations || typeof conversations.memberEntity !== "function") {
      throw new TypeError("MemberMemoryService: the conversation service is required — the memory view reads the member's one runtime stream");
    }
    if (!agents || typeof agents.forMember !== "function") {
      throw new TypeError("MemberMemoryService: the member agent entity service is required — creation gates the memory view");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("MemberMemoryService: the audit service is required — agent curation refusals audit like delegation refusals");
    }
    this.conversations = conversations;
    this.agents = agents;
    this.audit = audit;
    this.now = now;
  }

  /** Fail closed when the hub never wired its storage seam — never a fake view. */
  #requireStore() {
    if (!this.conversations.backend) {
      return fail("E_STORE_NOT_CONFIGURED", STORE_NOT_WIRED);
    }
  }

  /** The member's agent-gated runtime entity (E_AGENT_REQUIRED before creation). */
  async #entity(did) {
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — its memory opens once it exists.");
    }
    return this.conversations.memberEntity(did);
  }

  /**
   * The member-visible view of record: full history (page-bounded,
   * read-only), topics with their curation data, and agent identity.
   * Agent-internal context stores are not projected here; administration
   * reads none of this (no admin surface exists).
   * @returns {Promise<{agent: object, topics: object[], history: {entries: object[], hasMore: boolean}}>}
   */
  async view(did, { before = null, limit } = {}) {
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — its memory opens once it exists.");
    }
    const entity = this.conversations.memberEntity(did);
    const [topicRows, curation, all] = await Promise.all([
      entity.topics.list(),
      entity.memory.curationState(),
      entity.memory.all(),
    ]);
    const cap = pageLimit(limit);
    const cursor = typeof before === "string" && before ? before : null;
    const eligible = cursor ? all.filter((e) => String(e.id).localeCompare(cursor) < 0) : all;
    const windowStart = Math.max(0, eligible.length - cap);
    return {
      agent: agentProjection(agent),
      topics: topicRows.map((t) => topicProjection(t, curation.get(t.name) ?? null)),
      history: { entries: eligible.slice(windowStart), hasMore: windowStart > 0 },
    };
  }

  /**
   * The member-visible topics of record (PORCH-176 ac-1): the runtime
   * library's topic model read through the memberBackend storage seam —
   * the same single store the conversation and the honest view read (no
   * topic collection invented, no parallel read path); each row carries its
   * remembered state and attribution through the pair-7 curation records.
   * @returns {Promise<{agent: object, topics: object[]}>}
   */
  async topics(did) {
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — its topics open once it exists.");
    }
    const entity = this.conversations.memberEntity(did);
    const [topicRows, curation] = await Promise.all([
      entity.topics.list(),
      entity.memory.curationState(),
    ]);
    return {
      agent: agentProjection(agent),
      topics: topicRows.map((t) => topicProjection(t, curation.get(t.name) ?? null)),
    };
  }

  /**
   * The member remembers a topic (ac-1): always allowed — the member's
   * memory is the member's own. The record rides the per-member stream and
   * protects the topic from agent curation from the moment it lands.
   * @returns {Promise<{agent: object, topic: object}>}
   */
  async remember(did, topic) {
    return this.#memberCurate(did, topic, "remember");
  }

  /**
   * The member sets a topic down (ac-2): later conversations stop carrying
   * it while the full history keeps every word (management never deletes).
   * @returns {Promise<{agent: object, topic: object}>}
   */
  async setDown(did, topic) {
    return this.#memberCurate(did, topic, "set-down");
  }

  /**
   * The member's tri-state curation write of record (PORCH-178): remember
   * / set-down / retire / un-retire — all four ride the runtime's memory
   * state path (the guards live runtime-side); the runtime's topic record
   * is the state of record and the stream record is the attribution trail.
   * @returns {Promise<{agent: object, topic: object}>}
   */
  async memberCurate(did, topic, action) {
    return this.#memberCurate(did, topic, action);
  }

  async #memberCurate(did, topic, action) {
    this.#requireStore();
    const entity = await this.#entity(did);
    if (typeof topic !== "string" || topic.trim().length === 0) {
      return fail("E_VALIDATION", "Pick one of the conversation's topics to manage — a memory choice names a real topic.");
    }
    const name = topic.trim();
    // PORCH-183 (Dec 13, 2026 ruling): topic drift is LLM-determined only —
    // no member-initiated topic-creation path exists on any member surface.
    // A curation write is a choice over a REAL topic of record; an unknown
    // topic name refuses instead of silently creating one (the API vertical
    // is a reachable member path, so the fail-closed guard lives here — the
    // runtime's manual-new-topic trigger stays internal machinery).
    const known = await entity.topics.byName(name);
    if (!known) {
      return fail("E_VALIDATION", "That topic is not on your agent's record — memory choices manage the conversation's topics; new topics gather by drift, never by member ask.");
    }
    await entity.memberCurate({ action, topic: name });
    // PORCH-176: the topic's curation state changed — the topic event rides
    // the member-scoped fan-out so the member's other devices re-read the
    // topics of record live (the one store; nothing invented client-side).
    this.conversations.emitTopic(did, { topic: name });
    const record = (await entity.memory.curationState()).get(name) ?? null;
    const row = await entity.topics.byName(name);
    return { agent: agentProjection(await this.agents.forMember(did)), topic: topicProjection(row, record) };
  }

  /**
   * The agent's own curation as it works (the conversation's post-turn
   * call): an agent-side write against a member-protected topic refuses
   * fail closed at the runtime seam and the refusal audits here (ac-4) —
   * it never errors the settled turn and it never silently passes.
   * @returns {Promise<{refused?: boolean}>}
   */
  async agentCuratedTopic({ did, topic }) {
    if (typeof topic !== "string" || topic.trim().length === 0) return {};
    const entity = this.conversations.memberEntity(did);
    try {
      await entity.agentCurate({ action: "remember", topic });
      // PORCH-176: the agent's own curation changed the topic's remembered
      // state — the member-scoped fan-out learns it live (a refused write
      // changed nothing, so it emits nothing).
      this.conversations.emitTopic(did, { topic });
      return { refused: false };
    } catch (failure) {
      if (!(failure instanceof AgentCurationError)) throw failure;
      // The refusal of record: audited with agent attribution inside the
      // member's identity (the agent acts as the member — one authority
      // class), plain language, never a silent drop.
      await this.audit.record({
        type: "agent-curation-refused",
        actorIdentityRef: did,
        detail: { topic, action: "remember", reason: "a member choice of record protects this topic" },
        outcome: "refused",
      });
      return { refused: true };
    }
  }
}
