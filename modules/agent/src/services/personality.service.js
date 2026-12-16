/**
 * MemberPersonalityService (PORCH-174 → PORCH-210: pair 8 — agent
 * personality, member-shaped, as key-value pairs). The member shapes their
 * agent's character two ways, both writing the SAME seam: the guided
 * definition flow (a conversation on the pair-1 surface whose confirmed
 * per-key draft the agent saves through the audited profile tool) and the
 * per-key editor in Settings. The profile of record is a KVP array on the
 * member agent entity of record — {key, value, addedBy: member|agent,
 * updatedAt} — one profile per member; no free-prose authoring field
 * exists. Every save serializes the confirmed KVP set into plain-language
 * text and lands it as a NEW versioned instance through the ONE write
 * seam; the latest applies at context assembly — live from the next turn,
 * nothing restarts. The member-facing projection is plain language; the
 * runtime's internal word of record never renders member-side (the
 * copy-discipline law, source-pinned in CI).
 *
 * Custody of record: the member shapes after creation; the creating path
 * seeds the seven defaults (the Lux persona of record, the platform's
 * creation write). No admin edit path exists — whether an admin retains
 * edit rights after creation stays an open ruling (the directive's confirm
 * flag), never a second write path.
 */
import { fail } from "./errors.js";
import { agentProjection } from "./agents.service.js";

const STORE_NOT_WIRED =
  "Agent conversation storage is not wired on this hub yet — the hub did not connect its member store. Nothing was stored or sent.";

/** The KVP bounds of record: plain language, bounded, nothing synthesized. */
const KEY_MAX = 60;
const VALUE_MAX = 2000;
const KEYS_MAX = 64;
const SERIALIZED_MAX = 12000;

/** The agent-authored additions of record ride Non-negotiables only as audited, visible additions — never a silent overwrite. */
const NON_NEGOTIABLES_KEY = "Non-negotiables";

/**
 * The plain-language discipline of record: no template syntax, no draft
 * markers, no system internals in keys or values. Member-typed prose stays
 * theirs — the refusal names only what can never ride the profile.
 * @returns {boolean}
 */
function carriesTemplateSyntax(text) {
  return /\{\{|\}\}|\$\{|<%|%>/u.test(text) || text.includes("PERSONALITY-DRAFT");
}

/**
 * The KVP merge of record: overwrite by key, later write wins (the
 * member's own later edit beats an agent write — the agent always re-reads
 * the entity of record every turn, never a cached copy). Agent additions to
 * Non-negotiables append to the standing value (audited and visible — the
 * agent may propose entries there only, never silently replace the
 * member's words). New keys append; the seed and customs render in stored
 * order.
 * @returns {Array<{key: string, value: string, addedBy: string, updatedAt: string}>}
 */
export function mergeProfileKeys(current, updates, { addedBy, now }) {
  const merged = current.map((row) => ({ ...row }));
  for (const update of updates) {
    const existing = merged.find((row) => row.key === update.key);
    if (existing) {
      existing.value =
        addedBy === "agent" && update.key === NON_NEGOTIABLES_KEY
          ? `${existing.value}\n${update.value}`
          : update.value;
      existing.addedBy = addedBy;
      existing.updatedAt = now;
    } else {
      merged.push({ key: update.key, value: update.value, addedBy, updatedAt: now });
    }
  }
  return merged;
}

/**
 * The deterministic serialization of record (audit-visible): one
 * `Key: value` line per key, in stored order, into the instance's plain
 * text. The runtime's injection renders it; nothing else invents phrasing.
 * @returns {string}
 */
export function serializeProfileKeys(keys) {
  const text = (keys ?? []).map((row) => `${row.key}: ${row.value}`).join("\n");
  if (text.length > SERIALIZED_MAX) {
    throw fail("E_VALIDATION", "The profile stays plainly brief — trim the longest values.");
  }
  return text;
}

/**
 * The member-facing KVP projection: {key, value, addedBy, updatedAt} rows
 * exactly as stored (no internal field names, no machinery).
 * @returns {Array<object>}
 */
function profileKeyProjection(keys) {
  return (keys ?? []).map((row) => ({
    key: row.key,
    value: row.value,
    addedBy: row.addedBy === "agent" ? "agent" : "member",
    updatedAt: row.updatedAt ?? null,
  }));
}

/**
 * Plain-text discipline for the editor's and the tool's inputs: whole set
 * or per-key updates, each a plain key/value pair, bounded, nothing
 * structured. addedBy follows the write path of record (the member's
 * editor or the agent's audited tool).
 * @returns {{ pairs: Array<{key: string, value: string}> }}
 */
function normalizeKeyInputs({ keys, via } = {}) {
  if (!Array.isArray(keys) || keys.length === 0) {
    return fail("E_VALIDATION", "Write the profile as key-value pairs — an empty set is not a change.");
  }
  if (keys.length > KEYS_MAX) {
    return fail("E_VALIDATION", `The profile stays a readable set — up to ${KEYS_MAX} keys.`);
  }
  const pairs = [];
  for (const entry of keys) {
    const key = typeof entry?.key === "string" ? entry.key.trim() : "";
    const value = typeof entry?.value === "string" ? entry.value.trim() : "";
    if (!key || !value) {
      return fail("E_VALIDATION", "Every profile key needs a plain key and a plain value — neither may be empty.");
    }
    if (key.length > KEY_MAX) {
      return fail("E_VALIDATION", `Keys stay short — up to ${KEY_MAX} characters.`);
    }
    if (value.length > VALUE_MAX) {
      return fail("E_VALIDATION", `Values stay plain and brief — up to ${VALUE_MAX} characters.`);
    }
    if (carriesTemplateSyntax(key) || carriesTemplateSyntax(value)) {
      return fail("E_VALIDATION", "Plain words only — template syntax and system internals never ride the profile.");
    }
    pairs.push({ key, value });
  }
  return { pairs, addedBy: via === "agent-tool" ? "agent" : "member" };
}

export class MemberPersonalityService {
  /**
   * @param {{
   *   conversations: import("./conversation.service.js").ConversationService,
   *     The conversation service of record — its one runtime owns the
   *     member entities; personality reads and writes ride exactly that
   *     runtime's store (no parallel profile store anywhere).
   *   agents: import("./agents.service.js").MemberAgentService,
   *   audit: import("./audit.service.js").AgentAuditService,
   *   now?: () => string,
   * }} deps
   */
  constructor({ conversations, agents, audit, now = () => new Date().toISOString() }) {
    if (!conversations || typeof conversations.memberEntity !== "function") {
      throw new TypeError("MemberPersonalityService: the conversation service is required — personality rides the member's one runtime store");
    }
    if (!agents || typeof agents.forMember !== "function" || typeof agents.replacePersonalityKeys !== "function") {
      throw new TypeError("MemberPersonalityService: the member agent entity service is required — the KVP profile rides its entity of record");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("MemberPersonalityService: the audit service is required — every write lands its audit row");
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

  /**
   * The member's personality read of record (the per-key editor's render):
   * the KVP set exactly as stored on the entity of record, plus which
   * versioned instance is live. Plain language only; the runtime's
   * internal word renders nowhere.
   * @returns {Promise<{agent: object, personality: object}>}
   */
  async view(did) {
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — its personality opens once it exists.");
    }
    const entity = this.conversations.memberEntity(did);
    const instances = await entity.soulInstances();
    return {
      agent: agentProjection(agent),
      personality: {
        keys: profileKeyProjection(agent.personalityKeys),
        version: instances.length,
        updatedAt: instances.at(-1)?.at ?? null,
      },
    };
  }

  /**
   * The ONE personality write path of record (PORCH-210 ac-2/ac-3): the
   * per-key editor's save (via="settings") and the agent's audited profile
   * tool (via="agent-tool") both ride it. Validates plain language only,
   * merges per key onto the entity of record (later write wins; the
   * member's own edit always stands until they change it — the agent
   * works from the live entity every turn, never a cached copy), lands
   * ONE audit row with agent-or-member attribution, and serializes the
   * confirmed KVP set into a NEW versioned instance through the runtime
   * seam — live from the next turn, no restart. The instance's identity
   * of record and any carried pre-KVP standing guidance are never touched:
   * personality shapes character only, never names, never history.
   * @returns {Promise<{agent: object, personality: object}>}
   */
  async save(did, { keys, via = "settings" } = {}) {
    if (via !== "settings" && via !== "agent-tool") {
      return fail("E_VALIDATION", "A profile write rides the member's editor or the agent's audited tool — nothing else.");
    }
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — its personality opens once it exists.");
    }
    const entity = this.conversations.memberEntity(did);
    const input = normalizeKeyInputs({ keys, via });
    const merged = mergeProfileKeys(Array.isArray(agent.personalityKeys) ? agent.personalityKeys : [], input.pairs, {
      addedBy: input.addedBy,
      now: this.now(),
    });
    await this.agents.replacePersonalityKeys({ memberDid: did, keys: merged });
    // The instance of record: the serialized KVP set carries the confirmed
    // values verbatim; the agent's identity and any pre-KVP standing
    // guidance carry through untouched (the seed ruling never rewrites
    // the runtime's own injection identity).
    const current = await entity.essentials();
    const carriedLaw = Array.isArray(current.law) ? current.law.filter((l) => typeof l === "string" && l.trim()) : [];
    const doc = {
      identity: typeof current.identity === "string" && current.identity.trim() ? current.identity : undefined,
      voice: serializeProfileKeys(merged),
      ...(carriedLaw.length ? { law: [...carriedLaw] } : {}),
    };
    const landed = await entity.setSoul(doc, { at: this.now() });
    await this.audit.record({
      type: "agent-personality-updated",
      actorIdentityRef: did,
      detail: { version: landed.version, via, source: input.addedBy, keys: input.pairs.map((pair) => pair.key) },
      outcome: "recorded",
    });
    return {
      agent: agentProjection(agent),
      personality: {
        keys: profileKeyProjection(merged),
        version: landed.version,
        updatedAt: landed.at,
      },
    };
  }
}
