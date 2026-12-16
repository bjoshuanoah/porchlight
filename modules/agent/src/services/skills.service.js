/**
 * PORCH-229 (pair 9): the skill library — the storage family of record for
 * the agent's own authored skills. One record shape on the member agent,
 * member-keyed documents on the agent_skills collection: the storage law
 * (no parallel chat store, no memory-stream entries — a skill lives HERE
 * or nowhere). Skills are loaded, never executed.
 *
 *  - Skill record: { memberId, agentId, name, description, whenToUse,
 *    instructions, status: active | retired, updatedBy, createdAt,
 *    updatedAt }. Names are unique within the member's library; a
 *    re-created name UPDATES the existing record in place (idempotent
 *    create) and re-activates it. Retire is soft: a retired skill stops
 *    riding the header and can no longer load, but the record stays as
 *    the audit trail. Nothing deletes a skill record.
 *
 * Composition is header-only ({ name, description, whenToUse } via
 * header()): NO skill body ever rides the standing context. The full
 * instructions enter the acting turn only on demand (load()) — the load
 * carries no audit row and no egress, and the body never persists into
 * the standing carry.
 *
 * The member's own read path is the family read-back: the owner has NO
 * skill-content read surface anywhere. Writes are member-scoped and
 * audited (agent attribution, resolved names, never DIDs beyond the
 * actorIdentityRef house law); cross-member resolution is nothing.
 */

import { randomUUID } from "node:crypto";

/** The one skill status vocabulary of record (pair 9 spec verbatim). */
export const STATUS = ["active", "retired"];
/** The one manage_skills action vocabulary of record (pair 9 spec verbatim). */
export const ACTIONS = ["create", "update", "retire"];
/** The skill record id prefix (the family-prefix + randomUUID idiom). */
export const SKILL_ID_PREFIX = "skill_";

/**
 * The standing-context header hard bound: at most the first 48 active
 * skills compose the header. 48 is the build-time pin — large enough for
 * a real member library, small enough that the header block stays a
 * directory of pointers (name/description/whenToUse) and never becomes a
 * body carrier.
 */
export const HEADER_LIMIT = 48;

const AGENT_REQUIRED =
  "There is no agent of yours on record yet — create your agent first, then your skill library has somewhere to live.";

/** The named length caps of record: {field: cap} (plain-language refusals name them). */
const CAPS = { name: 80, description: 400, whenToUse: 400, instructions: 20000 };

export class SkillsService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} skills the agent_skills collection
   * @param {import("./audit.service.js").AgentAuditService} audit the ONE agent audit path (every write is audited)
   * @param {import("./agents.service.js").MemberAgentService} agents the member agent entity of record (agentId resolution)
   * @param {() => string} [now]
   */
  constructor(skills, audit, agents, now = defaultNow) {
    if (!skills || typeof skills.findOne !== "function" || typeof skills.insertOne !== "function" || typeof skills.updateOne !== "function") {
      throw new TypeError("SkillsService: the agent_skills collection is required");
    }
    if (!audit || typeof audit.record !== "function") throw new TypeError("SkillsService: the audit service is required — every skill write is audited");
    if (!agents || typeof agents.forMember !== "function") throw new TypeError("SkillsService: the member agent service is required — records ride the member agent of record");
    this.skills = skills;
    this.audit = audit;
    this.agents = agents;
    this.now = now;
  }

  /** Resolve the member's agent entity — the agentId every record carries. */
  async #agentOf(memberId) {
    const agent = await this.agents.forMember(memberId);
    if (!agent || !agent._id) throw new Error("E_AGENT_REQUIRED: " + AGENT_REQUIRED);
    return agent;
  }

  /** Plain-language record validation — never a guessed default, never a silent truncation. */
  #validatedString(value, label) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`Porchlight needs the skill ${label} in plain words — an empty one is not a skill.`);
    }
    const clean = value.trim();
    const cap = CAPS[label];
    if (clean.length > cap) {
      throw new Error(`The skill ${label} is over its ${cap}-character cap — trim it before it is recorded.`);
    }
    return clean;
  }

  /** Resolve the target record the acting member named: member-scoped by id or exact name, ALWAYS narrowed by { memberId }. */
  async #resolve({ memberId, agentId, skillRef = null, name = null }) {
    if (skillRef !== null && skillRef !== undefined) {
      const byRef = await this.skills.findOne({ memberId, agentId, _id: String(skillRef) });
      if (byRef) return byRef;
    }
    if (typeof name === "string" && name.trim().length > 0) {
      const byName = await this.skills.findOne({ memberId, agentId, name: name.trim() });
      if (byName) return byName;
    }
    return null;
  }

  /** The family plain refusal for an unknown target — every refusal is audited (never silent). */
  async #refuseUnknown({ memberId, agentId, skillRef = null, name = null }) {
    await this.audit.record({
      type: "skill.refusal",
      actorIdentityRef: memberId,
      detail: { agentId, reason: "unknown skill", skillRef: skillRef ?? null, name: name ?? null },
      outcome: "denied",
    });
    throw new Error(
      "No such skill is in your library — check the name against your standing header, or the record id against your own read-backs (a foreign member's skill resolves nothing).",
    );
  }

  /**
   * Author a skill (or rewrite the existing one of the same name — the
   * idempotent create law: names are unique in the member's library, and
   * a re-created name updates that record in place, re-activating it).
   * @returns {Promise<object>} the record read-back (never the raw doc)
   */
  async create({ memberId, sessionId: _sessionId = null, name, description, whenToUse, instructions }) {
    const agent = await this.#agentOf(memberId);
    const cleanName = this.#validatedString(name, "name");
    const cleanDescription = this.#validatedString(description, "description");
    const cleanWhenToUse = this.#validatedString(whenToUse, "whenToUse");
    const cleanInstructions = this.#validatedString(instructions, "instructions");
    const at = this.now();
    const existing = await this.skills.findOne({ memberId, agentId: agent._id, name: cleanName });
    if (existing) {
      const $set = { name: cleanName, description: cleanDescription, whenToUse: cleanWhenToUse, instructions: cleanInstructions, status: "active", updatedAt: at, updatedBy: agent._id };
      const updated = { ...existing, ...$set };
      await this.skills.updateOne({ _id: existing._id }, { $set });
      await this.audit.record({
        type: "skill.update",
        actorIdentityRef: memberId,
        detail: { agentId: agent._id, skillId: existing._id, name: cleanName, via: "manage_skills" },
        outcome: "recorded",
      });
      return projectionOf(updated);
    }
    const record = {
      _id: `${SKILL_ID_PREFIX}${randomUUID()}`,
      memberId,
      agentId: agent._id,
      name: cleanName,
      description: cleanDescription,
      whenToUse: cleanWhenToUse,
      instructions: cleanInstructions,
      status: "active",
      updatedAt: at,
      updatedBy: agent._id,
      createdAt: at,
    };
    await this.skills.insertOne(record);
    await this.audit.record({
      type: "skill.create",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, skillId: record._id, name: cleanName },
      outcome: "recorded",
    });
    return projectionOf(record);
  }

  /**
   * Update the acting member's own skill by record id (skillRef) or exact
   * name — active OR retired within THIS member; a foreign skillRef/name
   * resolves NOTHING. Only the provided fields change.
   * @returns {Promise<object>} the updated record read-back
   */
  async update({ memberId, sessionId: _sessionId = null, skillRef = null, name = null, description = null, whenToUse = null, instructions = null }) {
    const agent = await this.#agentOf(memberId);
    const existing = await this.#resolve({ memberId, agentId: agent._id, skillRef, name });
    if (!existing) return this.#refuseUnknown({ memberId, agentId: agent._id, skillRef, name });
    const $set = { updatedAt: this.now(), updatedBy: agent._id };
    if (description !== null && description !== undefined) $set.description = this.#validatedString(description, "description");
    if (whenToUse !== null && whenToUse !== undefined) $set.whenToUse = this.#validatedString(whenToUse, "whenToUse");
    if (instructions !== null && instructions !== undefined) $set.instructions = this.#validatedString(instructions, "instructions");
    const updated = { ...existing, ...$set };
    await this.skills.updateOne({ _id: existing._id }, { $set });
    await this.audit.record({
      type: "skill.update",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, skillId: existing._id, name: existing.name },
      outcome: "recorded",
    });
    return projectionOf(updated);
  }

  /**
   * Soft-retire: the record stays as the audit trail, but it stops riding
   * the header, stops being loadable, and stops resolving by name for
   * composition. Idempotent: an already-retired skill re-retires with NO
   * new audit row.
   * @returns {Promise<object>} the retired record read-back
   */
  async retire({ memberId, sessionId: _sessionId = null, skillRef = null, name = null }) {
    const agent = await this.#agentOf(memberId);
    const existing = await this.#resolve({ memberId, agentId: agent._id, skillRef, name });
    if (!existing) return this.#refuseUnknown({ memberId, agentId: agent._id, skillRef, name });
    if (existing.status === "retired") return projectionOf(existing);
    const $set = { status: "retired", updatedAt: this.now(), updatedBy: agent._id };
    const updated = { ...existing, ...$set };
    await this.skills.updateOne({ _id: existing._id }, { $set });
    await this.audit.record({
      type: "skill.retire",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, skillId: existing._id, name: existing.name },
      outcome: "recorded",
    });
    return projectionOf(updated);
  }

  /**
   * The on-demand load step: the ACTIVE record's full read-back including
   * instructions — the body rides THIS turn only. No audit row (loads
   * carry no row), no egress, nothing persists into the standing carry.
   * @returns {Promise<object | null>} null when nothing active resolves
   */
  async load({ memberId, name }) {
    const agent = await this.#agentOf(memberId);
    const existing = await this.skills.findOne({ memberId, agentId: agent._id, name: String(name ?? "").trim() });
    if (!existing || existing.status !== "active") return null;
    return projectionOf(existing);
  }

  /**
   * The standing-context composition source: active records ONLY, headers
   * only ({ name, description, whenToUse }) — NEVER instructions (source
   * pin), hard-bounded to the first HEADER_LIMIT records.
   * @returns {Promise<Array<{ name: string, description: string, whenToUse: string }>>}
   */
  async header({ memberId }) {
    const agent = await this.#agentOf(memberId);
    const rows = await this.skills.find({ memberId, agentId: agent._id, status: "active" });
    return rows.slice(0, HEADER_LIMIT).map((row) => ({ name: row.name, description: row.description, whenToUse: row.whenToUse }));
  }
}

/** The family-facing record projection (the read-back the loop re-enters): { name, description, whenToUse, instructions, status, updatedAt } — ids omitted (no DIDs, no member keys). */
function projectionOf(record) {
  return { name: record.name, description: record.description, whenToUse: record.whenToUse, instructions: record.instructions, status: record.status, updatedAt: record.updatedAt };
}

function defaultNow() {
  return new Date().toISOString();
}
