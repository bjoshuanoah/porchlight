/**
 * Member projects (PORCH-212, the Dec 15 projects of record): the member
 * creates projects and adds their conversations to them — the left panel's
 * projects tab renders what the member built. The agent keeps free rein
 * over workspace organization and files its material into the member's
 * projects through resolveForFiling (the workspace filing seam).
 *
 * Storage shape of record ([Assumed, confirm at build — mockup call]):
 * one MongoDB collection family owned by the agent module
 * (member_projects), one document per project: { memberId, agentId, name,
 * conversationIds[], createdAt, updatedAt }. Conversation membership rides
 * the sessions model by id (the runtime's real session identities, never
 * invented ids); the panel projection joins the conversation list's own
 * projections and never re-invents a row (a stale id renders absent, the
 * stored ids stay untouched). Panel placement: a fourth icon tab beside
 * the three ruled panel tabs ([Assumed, confirm at build]: the projects
 * concept renders "in the left panel beside the three tabs" — the build
 * mockups were not available at implementation, so the fourth-tab form
 * ships; the organizational-layer form remains a ruling away).
 *
 * No delete in V1: like the conversation list (nothing here deletes member
 * history) and the backbone records, projects keep their record. Serving
 * is member-scoped module routes, additive to the conversation envelope
 * family — a rewrite of nothing.
 */

import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

const PROJECT_NAME_MAX = 80;

/** The panel projection of record: the member's fields only — the stale
 * conversation ids stay stored but render absent (never invented). */
export function projectProjection(row, conversationRows = []) {
  if (!row) return null;
  const ids = Array.isArray(row.conversationIds) ? row.conversationIds : [];
  const byId = new Map((conversationRows ?? []).map((r) => [r.id, r]));
  return {
    id: row._id,
    name: row.name,
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
    // PORCH-213: the raw membership rides the projection — the mirror
    // composes the workspace audit provenance's session context with
    // these membership records at read time (the grouping key of
    // record). Stale ids stay stored; the mirror resolves against the
    // sessions model and never invents a group from an unknown id.
    conversationIds: ids,
    conversations: ids.map((id) => byId.get(id) ?? null).filter(Boolean),
  };
}

export class MemberProjectsService {
  /**
   * @param {{
   *   projects: import("@porchlight/shared").CollectionLike,
   *     the member_projects collection (the module's own record family).
   *   conversations?: import("./conversation.service.js").ConversationService,
   *     the member conversation service — the sessions model the
   *     membership rides and the projection the panel renders.
   *   agents: import("./agents.service.js").MemberAgentService,
   *   audit: import("./audit.service.js").AgentAuditService,
   *   now?: () => string,
   * }} deps
   */
  constructor({ projects, conversations, agents, audit, now = defaultNow }) {
    if (!projects || typeof projects.insertOne !== "function") {
      throw new TypeError("MemberProjectsService: the member_projects collection is required");
    }
    if (!agents || typeof agents.forMember !== "function") {
      throw new TypeError("MemberProjectsService: the member agent entity service is required — projects ride the member agent of record");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("MemberProjectsService: the audit service is required — every projects mutation is audited");
    }
    this.projects = projects;
    this.conversations = conversations ?? null;
    this.agents = agents;
    this.audit = audit;
    this.now = now;
  }

  /** Every record carries the agentId of the member agent of record. */
  async #agentOf(memberId) {
    const agent = await this.agents.forMember(memberId);
    if (!agent || !agent._id) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the projects open once it exists.");
    }
    return agent;
  }

  /** Plain-language name validation — never a guessed default. */
  #name(value) {
    if (typeof value !== "string" || value.trim().length === 0) {
      return fail("E_VALIDATION", "Name your project in plain words — an empty one is not a project.");
    }
    return value.trim().replace(/\s+/g, " ").slice(0, PROJECT_NAME_MAX);
  }

  /**
   * Create a project ([Assumed]: 80 plain words is a name; duplicates
   * refuse plainly — no second project of one name muddies filing).
   * @returns {Promise<object>} the projection of record
   */
  async create({ memberId, name }) {
    const agent = await this.#agentOf(memberId);
    const clean = this.#name(name);
    const existing = await this.projects.findOne({ memberId, agentId: agent._id, name: clean });
    if (existing) {
      return fail("E_VALIDATION", `You already have a project named “${clean}” — each name is its own project.`);
    }
    const at = this.now();
    const record = {
      _id: `memberproject_${randomUUID()}`,
      memberId,
      agentId: agent._id,
      name: clean,
      conversationIds: [],
      createdAt: at,
      updatedAt: at,
    };
    await this.projects.insertOne(record);
    await this.audit.record({
      type: "member-project.create",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, projectId: record._id, name: clean },
      outcome: "recorded",
    });
    return projectProjection(record);
  }

  /**
   * The member's projects of record: recent-first, each row carrying its
   * member-added conversations through the ONE conversation list's own
   * projections. A member with no store on the hub renders their projects
   * with plain ids — never an error, never an invented row.
   * @returns {Promise<{ projects: object[] }>}
   */
  async list(memberId) {
    const agent = await this.#agentOf(memberId);
    const rows = (await this.projects.find({ memberId, agentId: agent._id }) ?? []);
    let conversationRows = [];
    if (this.conversations) {
      try {
        conversationRows = (await this.conversations.conversations(memberId)).conversations ?? [];
      } catch (cause) {
        if (!["E_AGENT_REQUIRED", "E_STORE_NOT_CONFIGURED"].includes(cause?.code)) throw cause;
      }
    }
    const ordered = [...rows].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
    return { projects: ordered.map((row) => projectProjection(row, conversationRows)) };
  }

  /**
   * The membership move of record (PORCH-222, the Dec 16 reshape): ONE
   * audited write path for every re-file — the member's panel menu, the
   * drag onto a project section, and the agent's self-management moves
   * all re-file through this method, nothing else. Moving onto a project
   * unfiles the conversation from every other project (one project per
   * conversation at a time carries); moving with no target project
   * unfiles it to the unfiled group (the conversations belonging to no
   * project). Idempotent: a conversation already exactly where the move
   * puts it reads back unchanged, no duplicate write, no extra audit row.
   * The membership rides the sessions model by its real id — a
   * conversation that is not the member's own refuses plainly, never a
   * leak, never an invented row; the move never mints a conversation.
   */
  async moveConversation({ memberId, conversationId, projectId = null }) {
    const agent = await this.#agentOf(memberId);
    const conversation = String(conversationId ?? "").trim();
    if (!conversation) {
      return fail("E_VALIDATION", "Name the conversation you're filing.");
    }
    // The sessions model's real ids are the only conversations that
    // re-file — a foreign id refuses plainly (never a leak).
    let known = [];
    if (this.conversations) {
      known = (await this.conversations.conversations(memberId)).conversations ?? [];
      if (!known.some((entry) => entry?.id === conversation)) {
        return fail("E_VALIDATION", "That conversation is not one of yours — projects hold the conversations of your own stream.");
      }
    }
    const rows = (await this.projects.find({ memberId, agentId: agent._id }) ?? []);
    const from = rows.filter((row) => (row.conversationIds ?? []).includes(conversation));
    const wanted = String(projectId ?? "").trim();
    const target = wanted ? rows.find((row) => row._id === wanted) ?? null : null;
    if (wanted && !target) {
      return fail("E_VALIDATION", "That project is not one of yours — nothing was changed.");
    }
    // Idempotent move: already exactly where the move puts it (in the
    // target and nowhere else, or unfiled and in no project) reads back
    // unchanged — no duplicate write, no extra audit row.
    const already = from.length === (target ? 1 : 0) && (!target || from[0]._id === target._id);
    if (!already) {
      const at = this.now();
      for (const row of rows) {
        const had = (row.conversationIds ?? []).includes(conversation);
        const gains = target && row._id === target._id && !had;
        const loses = had && (!target || row._id !== target._id);
        if (!gains && !loses) continue;
        const ids = had
          ? (row.conversationIds ?? []).filter((id) => id !== conversation)
          : [...(row.conversationIds ?? []), conversation];
        await this.projects.updateOne({ _id: row._id }, { $set: { conversationIds: ids, updatedAt: at } });
      }
      await this.audit.record({
        type: "member-project.conversation.move",
        actorIdentityRef: memberId,
        detail: {
          agentId: agent._id,
          conversationId: conversation,
          fromProjectIds: from.map((row) => row._id),
          toProjectId: target?._id ?? null,
        },
        outcome: "recorded",
      });
    }
    return { moved: !already, conversationId: conversation, projectId: target?._id ?? null };
  }

  /**
   * Open a conversation's project of record: one project per conversation
   * at a time, so the resolution is a read; the unfiled group (no
   * membership anywhere) resolves null. Reads the projects records ONLY —
   * never the conversation list join, so a turn-composition read never
   * mints the standing conversation (the pair-1 containment law rides the
   * read path too). The project-context block consumes the returned
   * conversationIds; a foreign id resolves null the same way (the
   * member's own world is the only one that resolves).
   * @returns {Promise<{ id: string, name: string, conversationIds: string[] } | null>}
   */
  async projectForConversation(memberId, conversationId) {
    const agent = await this.#agentOf(memberId);
    const rows = (await this.projects.find({ memberId, agentId: agent._id }) ?? []);
    const conversation = String(conversationId ?? "").trim();
    const hit = rows.find((row) => (row.conversationIds ?? []).includes(conversation));
    return hit ? { id: hit._id, name: hit.name, conversationIds: [...(hit.conversationIds ?? [])] } : null;
  }

  /**
   * The agent's filing seam of record: resolve one project by its name of
   * record for the workspace filing (workspace_deliver / workspace_write
   * with a project argument). Unknown name → null — the tool adapter
   * composes the plain-language refusal, never a silent misfiling.
   * @returns {Promise<{ id: string, name: string } | null>}
   */
  async resolveForFiling(memberId, name) {
    const agent = await this.#agentOf(memberId);
    const clean = typeof name === "string" ? name.trim() : "";
    if (!clean) return null;
    const row = await this.projects.findOne({ memberId, agentId: agent._id, name: clean });
    return row ? { id: row._id, name: row.name } : null;
  }
}

function defaultNow() {
  return new Date().toISOString();
}
