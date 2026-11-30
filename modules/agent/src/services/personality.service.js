/**
 * MemberPersonalityService (PORCH-174: task 7 — agent personality,
 * member-shaped). The member shapes their agent's character two ways, both
 * writing the SAME seam: the guided definition flow (a conversation on the
 * pair-1 surface, whose confirmed draft lands here) and the plain editor in
 * Settings. Engine-side the character of record is the runtime's per-member
 * injection document: every save lands a NEW versioned instance and the
 * latest applies at context assembly — live from the next turn, nothing
 * restarts. The member-facing projection is plain language; the runtime's
 * internal word of record never renders member-side (the copy-discipline
 * law, source-pinned in CI).
 *
 * Custody of record: the member shapes after creation; the creating path
 * leaves the neutral starting shape (the runtime's minimal document) in
 * place until the member defines one. No admin edit path exists — whether
 * an admin retains edit rights after creation stays an open ruling (the
 * directive's confirm flag), never a second write path.
 */
import { fail } from "./errors.js";
import { agentProjection } from "./agents.service.js";

const STORE_NOT_WIRED =
  "Agent conversation storage is not wired on this hub yet — the hub did not connect its member store. Nothing was stored or sent.";

/** The member-facing bounds of record: plain prose, bounded, nothing synthesized. */
const DESCRIPTION_MAX = 4000;
const GUIDANCE_MAX = 40;
const GUIDANCE_LINE_MAX = 500;

/**
 * The member-facing personality projection: the current instance in plain
 * language — the description (how the agent talks) and the guidance lines
 * (standing wishes), plus which instance is live. Field names are family
 * words; the runtime's internal vocabulary renders nowhere.
 * @returns {object}
 */
function personalityProjection(instances) {
  const doc = instances.at(-1)?.doc ?? null;
  return {
    ...(doc
      ? {
          description: typeof doc.voice === "string" ? doc.voice : "",
          guidance: Array.isArray(doc.law) ? doc.law.filter((l) => typeof l === "string" && l.trim()) : [],
        }
      : { description: null, guidance: [] }),
    version: instances.length,
    updatedAt: instances.at(-1)?.at ?? null,
  };
}

/** Plain-text discipline for the editor's inputs: no empties, no bounds broken, nothing structured. */
function normalizeInputs({ description, guidance } = {}) {
  if (typeof description !== "string" || description.trim().length === 0) {
    return fail("E_VALIDATION", "Write the personality in plain words — an empty description is not a change.");
  }
  if (description.trim().length > DESCRIPTION_MAX) {
    return fail("E_VALIDATION", `Keep the description plain and brief — the editor takes up to ${DESCRIPTION_MAX} characters.`);
  }
  let lines = undefined;
  if (guidance !== undefined && guidance !== null) {
    if (!Array.isArray(guidance) || guidance.some((l) => typeof l !== "string")) {
      return fail("E_VALIDATION", "Standing guidance is plain one-line wishes, written one per line.");
    }
    lines = guidance.map((l) => l.trim()).filter((l) => l.length > 0);
    if (lines.length > GUIDANCE_MAX) {
      return fail("E_VALIDATION", `Standing guidance stays short — up to ${GUIDANCE_MAX} lines.`);
    }
    if (lines.some((l) => l.length > GUIDANCE_LINE_MAX)) {
      return fail("E_VALIDATION", "Each standing-wish line stays short — 500 characters a line.");
    }
  }
  return { description: description.trim(), guidance: lines };
}

export class MemberPersonalityService {
  /**
   * @param {{
   *   conversations: import("./conversation.service.js").ConversationService,
   *     The conversation service of record — its one runtime owns the
   *     member entities; personality reads and writes ride exactly that
   *     runtime's store (no parallel personality store anywhere).
   *   agents: import("./agents.service.js").MemberAgentService,
   *   audit: import("./audit.service.js").AgentAuditService,
   *   now?: () => string,
   * }} deps
   */
  constructor({ conversations, agents, audit, now = () => new Date().toISOString() }) {
    if (!conversations || typeof conversations.memberEntity !== "function") {
      throw new TypeError("MemberPersonalityService: the conversation service is required — personality rides the member's one runtime store");
    }
    if (!agents || typeof agents.forMember !== "function") {
      throw new TypeError("MemberPersonalityService: the member agent entity service is required — creation gates the personality");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("MemberPersonalityService: the audit service is required — every shape lands its audit row");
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
      return fail("E_AGENT_REQUIRED", "Name your agent first — its personality opens once it exists.");
    }
    return this.conversations.memberEntity(did);
  }

  /**
   * The member's personality read of record (the editor's render): the
   * current instance in plain language, or the not-yet-shaped state.
   * @returns {Promise<{agent: object, personality: object}>}
   */
  async view(did) {
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — its personality opens once it exists.");
    }
    const entity = this.conversations.memberEntity(did);
    return {
      agent: agentProjection(agent),
      personality: personalityProjection(await entity.soulInstances()),
    };
  }

  /**
   * The ONE personality write path of record (ac-3): the guided flow's
   * confirm and the plain editor's save both ride this. Validates plain
   * language only, lands a NEW versioned instance (latest applies live),
   * and records the member's audit row. The agent's identity of record is
   * never touched: personality shapes character only, never names.
   * @returns {Promise<{agent: object, personality: object}>}
   */
  async save(did, { description, guidance } = {}) {
    this.#requireStore();
    const entity = await this.#entity(did);
    const input = normalizeInputs({ description, guidance });
    const current = await entity.essentials();
    const doc = {
      identity: typeof current.identity === "string" && current.identity.trim() ? current.identity : undefined,
      voice: input.description,
      ...(input.guidance !== undefined ? { law: input.guidance } : (Array.isArray(current.law) ? { law: [...current.law] } : {})),
    };
    const landed = await entity.setSoul(doc, { at: this.now() });
    await this.audit.record({
      type: "agent-personality-updated",
      actorIdentityRef: did,
      detail: { version: landed.version },
      outcome: "recorded",
    });
    return {
      agent: agentProjection(await this.agents.forMember(did)),
      personality: personalityProjection(await entity.soulInstances()),
    };
  }
}
