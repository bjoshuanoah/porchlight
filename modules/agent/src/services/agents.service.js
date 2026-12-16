/**
 * Member agent entities (PORCH-162, PRD 2 "Agent-type naming and the member
 * agent experience"): creating a member's agent is a REAL flow — the member
 * (or the hub admin, on the member's behalf) chooses the name; the entity
 * persists per member, one per member per hub. Surfaces render the
 * member-chosen name at the top level; the internal agentType keys stay
 * stable ('household-member') and never render as user-facing vocabulary.
 */
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { DEFAULT_PROFILE_KEYS } from "./personality-defaults.js";

export class MemberAgentService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} memberAgents
   * @param {import("./audit.service.js").AgentAuditService} audit
   * @param {() => string} [now]
   * @param {(memberId: string, projection: object) => void} [onRenamed]
   *   PORCH-184: the rename fan-out seam — a successful rename fans the
   *   member-scoped `agent.renamed` envelope (the member's OWN routing key)
   *   so every subscribed session re-renders the name live from the entity
   *   of record.
   */
  constructor(memberAgents, audit, now = defaultNow, onRenamed = null) {
    if (!memberAgents || typeof memberAgents.findOne !== "function" || typeof memberAgents.insertOne !== "function") {
      throw new TypeError("MemberAgentService: memberAgents collection required");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("MemberAgentService: audit service required — creations are audited");
    }
    this.memberAgents = memberAgents;
    this.audit = audit;
    this.now = now;
    this.onRenamed = typeof onRenamed === "function" ? onRenamed : null;
  }

  /**
   * Create the agent entity for the acting member (or, admin-only, for a
   * named member: forMemberId). One entity per member — a repeat creation
   * refuses with the agent's existing name, plainly.
   */
  async create({ actorDid, isAdmin = false, name, forMemberId = null } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    if (typeof forMemberId === "string" && forMemberId.trim() && !isAdmin) {
      return fail("E_NOT_PERMITTED", "Only the hub admin can create an agent for another member.");
    }
    const memberId = forMemberId?.trim() ? forMemberId.trim() : actorDid;
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      return fail("E_NAME_REQUIRED", "Give your agent a name — that is what every surface will call it.");
    }
    if (trimmed.length > 64) {
      return fail("E_VALIDATION", "Agent names stay under 64 characters.");
    }
    const existing = await this.memberAgents.findOne({ memberId });
    if (existing) {
      return fail("E_AGENT_EXISTS", `You already have an agent — it is named “${existing.name}”.`);
    }
    const row = {
      _id: `magent_${randomUUID()}`,
      memberId,
      name: trimmed,
      createdAt: this.now(),
      createdBy: actorDid,
      // PORCH-210 (pair 8): the personality profile seeds at creation — the
      // seven Lux-persona defaults, the platform's creation write (never an
      // agent write), through BOTH creation paths. Start of record, never a
      // lock: the member overwrites any key through the per-key editor and
      // the guided flow. Agents created before the ruling keep their
      // carried personas (this field is simply absent on those rows).
      personalityKeys: DEFAULT_PROFILE_KEYS.map((seed) => ({
        key: seed.key,
        value: seed.value,
        addedBy: seed.addedBy,
        updatedAt: this.now(),
      })),
    };
    await this.memberAgents.insertOne(row);
    await this.audit.record({
      type: "agent-created",
      actorIdentityRef: actorDid,
      detail: { agentId: row._id, memberId, name: trimmed, forMember: memberId !== actorDid },
    });
    return row;
  }

  /** The member's agent entity, or null when the member has not created one. */
  async forMember(memberId) {
    if (typeof memberId !== "string" || memberId.length === 0) return null;
    return this.memberAgents.findOne({ memberId });
  }

  /**
   * PORCH-184: the member renames their own agent (pair 3's write path).
   * The name of record lives on the member agent entity — ONE source for
   * every rendering surface and the agent's own self-knowledge — and the
   * rename never writes a personality version and never rewrites history:
   * only this entity row moves. A successful rename lands its audit row and
   * fans the member-scoped `agent.renamed` envelope (live propagation).
   * @returns {Promise<object|null>} the updated projection
   */
  async rename({ actorDid, name } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      return fail("E_VALIDATION", "Type a name before saving — an empty name is not a rename.");
    }
    if (trimmed.length > 64) {
      return fail("E_VALIDATION", "Agent names stay under 64 characters.");
    }
    const existing = await this.memberAgents.findOne({ memberId: actorDid });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — a rename happens once an agent exists.");
    }
    if (trimmed === existing.name) {
      return agentProjection(existing);
    }
    // Capture the previous name up front: the store row is a live object
    // (the memory store mutates in place), so the audit's from/to must be
    // resolved before the write lands.
    const previousName = existing.name;
    const update = { name: trimmed };
    const result = await this.memberAgents.updateOne({ memberId: actorDid }, { $set: update });
    const renamed = result?.matchedCount > 0
      ? { ...existing, ...update }
      : await this.memberAgents.findOne({ memberId: actorDid });
    if (!renamed || renamed.name !== trimmed) {
      return fail("E_INTERNAL", "The rename could not be written. Nothing was changed.");
    }
    await this.audit.record({
      type: "agent-renamed",
      actorIdentityRef: actorDid,
      detail: { agentId: renamed._id, from: previousName, to: trimmed },
    });
    // Live propagation: every subscribed session of THIS member learns the
    // name in the same frame (the entity of record is the source).
    if (this.onRenamed) {
      try {
        this.onRenamed(actorDid, agentProjection(renamed));
      } catch {
        // A fan-out failure never rolls back the entity write; the surfaces
        // re-read the entity of record on their next open.
      }
    }
    return agentProjection(renamed);
  }
  /** Owner rename for a member's agent; the same entity and event path as member rename. */
  async renameForMember({ actorDid, isAdmin = false, memberId, name } = {}) {
    if (!actorDid) return fail("E_MUST_SIGN_IN", "Sign in first.");
    if (!isAdmin) return fail("E_NOT_PERMITTED", "Only the hub owner can rename a member's agent.");
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) return fail("E_VALIDATION", "Type a name before saving — an empty name is not a rename.");
    if (trimmed.length > 64) return fail("E_VALIDATION", "Agent names stay under 64 characters.");
    const existing = await this.memberAgents.findOne({ memberId });
    if (!existing) return fail("E_AGENT_REQUIRED", "Create this member's agent before renaming it.");
    if (existing.name === trimmed) return agentProjection(existing);
    const previousName = existing.name;
    const result = await this.memberAgents.updateOne({ memberId }, { $set: { name: trimmed } });
    const renamed = result?.matchedCount > 0 ? { ...existing, name: trimmed } : await this.memberAgents.findOne({ memberId });
    if (!renamed || renamed.name !== trimmed) return fail("E_INTERNAL", "The rename could not be written. Nothing was changed.");
    await this.audit.record({
      type: "agent-renamed",
      actorIdentityRef: actorDid,
      detail: { agentId: renamed._id, memberId, from: previousName, to: trimmed, ownerAction: true },
    });
    try {
      this.onRenamed?.(memberId, agentProjection(renamed));
    } catch {
      // The entity and audit row remain authoritative if fan-out is unavailable.
    }
    return agentProjection(renamed);
  }


  /**
   * PORCH-206: the heartbeat interval's tuning knob of record — the
   * member's or owner's per-agent cadence ("configurable per agent in
   * existing agent settings"; stored per agent on the entity row). A
   * zeroed interval (0) disables the wake — the same zeroing a disabled
   * or suspended agent carries ("zeroed for disabled or suspended
   * agents"). The write lands on the entity of record, is audited, and
   * takes effect on the scheduler's next beat (live, never a restart).
   * @param {{ actorDid: string, isAdmin?: boolean, memberId?: string | null, minutes: number }} input
   * @returns {Promise<object>} the updated projection
   */
  async setHeartbeatInterval({ actorDid, isAdmin = false, memberId = null, minutes } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    const target = typeof memberId === "string" && memberId.length > 0 ? memberId : actorDid;
    if (target !== actorDid && !isAdmin) {
      return fail("E_NOT_PERMITTED", "Only the hub owner tunes another member's agent cadence.");
    }
    const value = Number(minutes);
    if (!Number.isInteger(value) || value < 0 || value > HEARTBEAT_MINUTES_MAX) {
      return fail("E_VALIDATION", `The wake cadence is a whole number of minutes between 0 and ${HEARTBEAT_MINUTES_MAX} — 0 switches the wake off.`);
    }
    const existing = await this.memberAgents.findOne({ memberId: target });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the heartbeat cadence rides the agent of record.");
    }
    const previous = typeof existing.heartbeatMinutes === "number" ? existing.heartbeatMinutes : null;
    if (previous === value) {
      return agentProjection(existing);
    }
    await this.memberAgents.updateOne({ memberId: target }, { $set: { heartbeatMinutes: value } });
    await this.audit.record({
      type: "agent-heartbeat-interval",
      actorIdentityRef: actorDid,
      detail: { agentId: existing._id, memberId: target, from: previous, to: value, ownerAction: target !== actorDid },
    });
    return agentProjection({ ...existing, heartbeatMinutes: value });
  }

  /** The agent entities for a set of members (assignment rows name the member's chosen agent, never the schema key). */
  async forMembers(memberIds) {
    const wanted = (memberIds ?? []).filter((id) => typeof id === "string" && id.length > 0);
    return Promise.all(wanted.map((id) => this.forMember(id)));
  }

  /**
   * PORCH-199 (pair 9): the member's description write of record — the
   * settings surface's plain editor (via="settings") and the agent's
   * update_my_description registry tool (via="agent-tool") both ride it.
   * The write lands on the member agent entity of record
   * ({description, descriptionUpdatedAt}), applies from the next turn (the
   * turn-composition seam re-reads the entity every turn — never a cached
   * copy), never rewrites history, and never writes a personality version.
   * The member's own edit always wins: a later member write simply replaces
   * whatever rode before, and the next turn composes the new document.
   * @returns {Promise<object|null>} the updated member view (or a failure)
   */
  async saveMyDescription({ actorDid, description, via = "settings" } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    const text = typeof description === "string" ? description.trim() : "";
    if (!text) {
      return fail("E_VALIDATION", "Write the description in plain words — an empty one is not an edit.");
    }
    if (text.length > DESCRIPTION_MAX) {
      return fail("E_VALIDATION", `Keep the description plain and brief — it takes up to ${DESCRIPTION_MAX} characters.`);
    }
    if (!["settings", "agent-tool"].includes(via)) {
      return fail("E_VALIDATION", "A description write rides the member's editor or the agent's tool — nothing else.");
    }
    const existing = await this.memberAgents.findOne({ memberId: actorDid });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the description rides its standing context.");
    }
    if (text === (existing.description ?? "").trim()) {
      return memberAgentView(existing);
    }
    const update = { description: text, descriptionUpdatedAt: this.now() };
    const result = await this.memberAgents.updateOne({ memberId: actorDid }, { $set: update });
    const saved = result?.matchedCount > 0
      ? { ...existing, ...update }
      : await this.memberAgents.findOne({ memberId: actorDid });
    if (!saved || saved.description !== text) {
      return fail("E_INTERNAL", "The description could not be written. Nothing was changed.");
    }
    await this.audit.record({
      type: "agent-description-updated",
      actorIdentityRef: actorDid,
      detail: { agentId: saved._id, memberId: actorDid, via, source: via === "agent-tool" ? "agent" : "member" },
      outcome: "recorded",
    });
    return memberAgentView(saved);
  }

  /**
   * PORCH-210 (pair 8): the KVP profile's entity-row write — called ONLY by
   * the MemberPersonalityService's one save seam. The write replaces the
   * personalityKeys array on the member agent entity of record; it never
   * touches identity (the name), history, rename, or any other machinery,
   * and it lands no audit row of its own — the ONE seam's audit row (with
   * the agent-or-member attribution and the changed keys) is the write's
   * row of record.
   * @returns {Promise<object>} the updated entity row
   */
  async replacePersonalityKeys({ memberDid, keys } = {}) {
    if (!memberDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    if (!Array.isArray(keys) || keys.length === 0) {
      return fail("E_VALIDATION", "The profile is a key-value set — an empty set is not a state.");
    }
    const existing = await this.memberAgents.findOne({ memberId: memberDid });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the personality profile rides the agent of record.");
    }
    const update = { personalityKeys: keys };
    const result = await this.memberAgents.updateOne({ memberId: memberDid }, { $set: update });
    const saved = result?.matchedCount > 0
      ? { ...existing, ...update }
      : await this.memberAgents.findOne({ memberId: memberDid });
    if (!saved || saved.personalityKeys !== keys) {
      return fail("E_INTERNAL", "The personality profile could not be written. Nothing was changed.");
    }
    return saved;
  }

  /**
   * PORCH-199 (pair 9): the migration seeding path — the ingestion head's

   * user-description material lands as the member's starting description.
   * Unattributable (or over-long) material blocks nothing: it simply does
   * not land. A populated description is never overwritten — the seed only
   * fills an empty document (the member's own words always win).
   * @returns {Promise<{ seeded: boolean, existing?: boolean }>}
   */
  async seedDescription({ memberId, description, at = null } = {}) {
    const text = typeof description === "string" ? description.trim() : "";
    if (!text || text.length > DESCRIPTION_MAX) return { seeded: false };
    const existing = await this.memberAgents.findOne({ memberId });
    if (!existing) return { seeded: false };
    if (typeof existing.description === "string" && existing.description.trim()) return { seeded: false, existing: true };
    const update = { description: text, descriptionUpdatedAt: at ?? this.now() };
    await this.memberAgents.updateOne({ memberId }, { $set: update });
    await this.audit.record({
      type: "agent-description-seeded",
      actorIdentityRef: memberId,
      detail: { agentId: existing._id, memberId, origin: "migration" },
      outcome: "recorded",
    });
    return { seeded: true };
  }

  /**
   * PORCH-199 (pair 9, privacy): the owner-invisibility refusal of record —
   * there is no owner read path for the description, and an owner read
   * attempt through an owner surface refuses plainly. Member-scoped, hub-local.
   * @returns {object} the refusal
   */
  ownerDescriptionRefusal() {
    return fail(
      "E_NOT_PERMITTED",
      "An agent's description of their member is the member's own store — the hub owner never reads it.",
    );
  }

  /**
   * PORCH-210 (pair 8, privacy): the owner-invisibility refusal of record —
   * there is no owner read path for the member's agent personality profile,
   * and an owner read attempt through an owner surface refuses plainly.
   * Member-scoped, hub-local: the one profile per member renders only on
   * its member's own surfaces, identically from any device.
   * @returns {object} the refusal
   */
  ownerPersonalityRefusal() {
    return fail(
      "E_NOT_PERMITTED",
      "An agent's personality profile is the member's own store — the hub owner never reads it.",
    );
  }
}

/** The member-facing projection of a MemberAgent — no member identity strings beyond the name's owner. */
export function agentProjection(row) {
  if (!row) return null;
  return { agentId: row._id, name: row.name, createdAt: row.createdAt };
}

/** The member-facing view on the member's OWN surface: the entity
 * projection plus the description document ({description,
 * descriptionUpdatedAt}). Owner surfaces carry the plain projection only —
 * the description never rides it (the privacy posture). */
export function memberAgentView(row) {
  if (!row) return null;
  return {
    ...agentProjection(row),
    description: typeof row.description === "string" ? row.description : null,
    descriptionUpdatedAt: row.descriptionUpdatedAt ?? null,
  };
}

/**
 * PORCH-199 (pair 9): the member-facing bounds of record — plain prose,
 * bounded, nothing structured.
 */
const DESCRIPTION_MAX = 4000;

/** PORCH-206: the heartbeat interval's top bound (one day), in minutes. Zero disables. */
const HEARTBEAT_MINUTES_MAX = 1440;

function defaultNow() {
  return new Date().toISOString();
}

export default MemberAgentService;
