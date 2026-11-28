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

export class MemberAgentService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} memberAgents
   * @param {import("./audit.service.js").AgentAuditService} audit
   * @param {() => string} [now]
   */
  constructor(memberAgents, audit, now = defaultNow) {
    if (!memberAgents || typeof memberAgents.findOne !== "function" || typeof memberAgents.insertOne !== "function") {
      throw new TypeError("MemberAgentService: memberAgents collection required");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("MemberAgentService: audit service required — creations are audited");
    }
    this.memberAgents = memberAgents;
    this.audit = audit;
    this.now = now;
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

  /** The agent entities for a set of members (assignment rows name the member's chosen agent, never the schema key). */
  async forMembers(memberIds) {
    const wanted = (memberIds ?? []).filter((id) => typeof id === "string" && id.length > 0);
    return Promise.all(wanted.map((id) => this.forMember(id)));
  }
}

/** The member-facing projection of a MemberAgent — no member identity strings beyond the name's owner. */
export function agentProjection(row) {
  if (!row) return null;
  return { agentId: row._id, name: row.name, createdAt: row.createdAt };
}

function defaultNow() {
  return new Date().toISOString();
}

export default MemberAgentService;
