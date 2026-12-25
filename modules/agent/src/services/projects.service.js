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
 * conversationIds[], workspaceDir?, createdAt, updatedAt }. The
 * workspaceDir (PORCH-247) is the project's seeded workspace directory
 * (the slug-normalized name it was ensured under) — the context anchor's
 * stable source; absent before the machinery has seeded. Conversation membership rides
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

/**
 * PORCH-247: the seeded directory name of record — a slug-normalized form
 * of the project's name of record: every run of characters outside
 * [A-Za-z0-9_-] collapses to a single dash, edge dashes strip, and the
 * readable name carries with its own letter case (the directory is named
 * FOR the project — same name, no guessing). An over-long name clips at
 * the project-name bound; a name with nothing slug-safe left falls back
 * to "project" rather than an unnamed directory.
 */
export function projectDirName(name) {
	const slug = String(name ?? "")
		.trim()
		.replace(/[^A-Za-z0-9_-]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, PROJECT_NAME_MAX);
	return slug.length > 0 ? slug : "project";
}

/** The panel projection of record: the member's fields only — the stale
 * conversation ids stay stored but render absent (never invented). */
export function projectProjection(row, conversationRows = []) {
  if (!row) return null;
  const ids = Array.isArray(row.conversationIds) ? row.conversationIds : [];
  const byId = new Map((conversationRows ?? []).map((r) => [r.id, r]));
  return {
    id: row._id,
    name: row.name,
    // PORCH-247: the project's seeded workspace directory (the slug-
    // normalized name it was ensured under). null before the machinery
    // has seeded (an unconfigured workspace seeds nothing).
    workspaceDir: row.workspaceDir ?? null,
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
   *   emit?: ((did: string, envelope: object) => void) | null,
   *     PORCH-238: the live fan-out seam for membership changes — a real
   *     move reports one envelope to the member's conversation channels
   *     (the projects panel re-reads the hub's one projection on arrival).
   *     Unreachable fan-out never errors the settled move.
   *   workspace?: import("./workspace.service.js").WorkspaceService | null,
   *     PORCH-247: the workspace storage seam — project creation ensures
   *     the member's workspace holds the project's directory (the
   *     seeding of record: idempotent, machinery-attributed, never a
   *     mover). Absent (an unconfigured hub) → creation settles with no
   *     seeded directory and the retroactive pass composes nothing.
   * }} deps
   */
  constructor({ projects, conversations, agents, audit, now = defaultNow, emit = null, workspace = null }) {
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
    this.emit = typeof emit === "function" ? emit : null;
    this.workspace =
      workspace && typeof workspace.ensureDir === "function" ? workspace : null;
  }

  /** Every record carries the agentId of the member agent of record. */
  async #agentOf(memberId) {
    const agent = await this.agents.forMember(memberId);
    if (!agent || !agent._id) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the projects open once it exists.");
    }
    return agent;
  }

  /**
   * The audited attribution of record (PORCH-238, the resolved-display
   * names law): who acted — the member agent's own name beside the owning
   * member's display name, resolved from the identity plane's member-name
   * seam. The names resolve gracefully: an unreachable seam carries nulls,
   * never an error on the settled mutation, and never an invented name.
   */
  async #attribution(memberId, agent) {
    let memberName = null;
    const resolver = this.agents?.identity?.memberNames;
    if (typeof resolver === "function") {
      try {
        const rows = await resolver([memberId]);
        const mine = Array.isArray(rows) ? rows.find((row) => row?.did === memberId) : null;
        if (typeof mine?.displayName === "string" && mine.displayName.trim()) memberName = mine.displayName.trim();
      } catch {
        memberName = null; // the audit row carries the ids alone
      }
    }
    return {
      agentName: typeof agent?.name === "string" && agent.name.trim() ? agent.name.trim() : null,
      memberName,
    };
  }

  /** The fan-out point for membership changes: one envelope per real move,
   * member-keyed; an unreachable fan-out never errors the settled move. */
  #emitMove(memberId, detail) {
    if (!this.emit) return;
    try {
      this.emit(memberId, { type: "projects.change", did: memberId, at: this.now(), ...detail });
    } catch {
      // The write of record already settled; the panel re-reads on its
      // next landing even when the live envelope never fires.
    }
  }

  /**
   * The conversation reference resolution of record (PORCH-238): the
   * member's real session ids of record resolve — exact match first, then
   * a decorated reference carrying exactly one real id of record (the
   * live field report's "session &lt;id&gt;" shape). The resolution only ever
   * lands on a real id of the member's own stream — a foreign reference,
   * an idless decoration, or a reference naming several conversations
   * refuses plainly. With no conversation surface wired there is no
   * ownership identity to resolve against: the trimmed reference passes
   * through (the pre-existing permissive wiring).
   * @returns {{ empty: boolean, ok: boolean, id: string | null, ambiguous: boolean }}
   */
  #resolveConversationReference(reference, byId, hasSource) {
    const cleaned = typeof reference === "string" ? reference.trim() : "";
    if (!cleaned) return { empty: true, ok: false, id: null, ambiguous: false };
    if (byId.has(cleaned)) return { empty: false, ok: true, id: cleaned, ambiguous: false };
    if (!hasSource) return { empty: false, ok: true, id: cleaned, ambiguous: false };
    const hits = new Set();
    for (const id of byId.keys()) {
      let at = cleaned.indexOf(id);
      while (at !== -1) {
        const before = at > 0 ? cleaned[at - 1] : "";
        const after = cleaned[at + id.length] ?? "";
        if (!/[A-Za-z0-9_-]/.test(before) && !/[A-Za-z0-9_-]/.test(after)) hits.add(id);
        at = cleaned.indexOf(id, at + id.length);
      }
    }
    if (hits.size === 1) return { empty: false, ok: true, id: hits.values().next().value, ambiguous: false };
    return { empty: false, ok: false, id: null, ambiguous: hits.size > 1 };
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
      // The audited attribution of record: the acting agent's and the
      // owning member's resolved display names beside the ids (PORCH-238).
      detail: { agentId: agent._id, ...(await this.#attribution(memberId, agent)), projectId: record._id, name: clean },
      outcome: "recorded",
    });
    // PORCH-247: the seeding of record rides the END of creation — the
    // member's workspace gains the project's directory (slug-normalized
    // name) whether creation ran through the member's panel or the
    // agent's registry tool (both funnel through THIS method). The
    // settled creation never fails on the seeding: an unconfigured or
    // refusing workspace leaves the project without a directory claim
    // and the retroactive pass retries at the next boot (machinery,
    // exactly the same seam).
    return projectProjection(await this.#seedWorkspaceDir(memberId, record));
  }

  /**
   * PORCH-247: one project's workspace-directory seeding. Idempotent: a
   * directory already present at the project's slug name no-ops (the
   * repeat or re-run lands no second row); the workspace already holds a
   * FILE at the name → a plain skip (never an overwrite, never a mover);
   * an unconfigured workspace seeds nothing (honest absence, never an
   * error on the settled creation). A landed seeding records the
   * project's workspaceDir on the record of record — the context
   * anchor's stable source.
   * @returns {Promise<object>} the record of record (workspaceDir set when seeded)
   */
  async #seedWorkspaceDir(memberId, record) {
    if (!this.workspace) return record;
    const dir = projectDirName(record.name);
    try {
      await this.workspace.ensureDir(memberId, { path: dir, via: "project-seed", project: record._id, session: null });
    } catch {
      // An unconfigured workspace (the hub has no store yet), a file
      // already squatting at the name, or any unexpected failure: the
      // settled creation never fails on the seeding, the record carries
      // no directory claim it cannot back, and the retroactive pass
      // retries at the next boot through the exact same seam.
      return record;
    }
    await this.projects.updateOne({ _id: record._id }, { $set: { workspaceDir: dir } });
    return { ...record, workspaceDir: dir };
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
   * The membership rides the sessions model by its real id — the member's
   * own conversation (INCLUDING the one the agent is working in, the
   * PORCH-238 self-management law) re-files; a genuinely foreign reference
   * refuses plainly, never a leak, never an invented row; the move never
   * mints a conversation. A decorated reference resolves to exactly one
   * real id of record (the live field report's "session <id>" shape);
   * a reference matching several of the member's conversations refuses
   * rather than guessing. The move carries the resolved
   * attribution into its audit row and reports the change live (ac-4).
   */
  async moveConversation({ memberId, conversationId, projectId = null }) {
    const agent = await this.#agentOf(memberId);
    // The sessions model's real ids are the only conversations that
    // re-file — a foreign id refuses plainly (never a leak). The member's
    // own conversation, INCLUDING the one the agent is working in, is
    // movable (PORCH-238, the self-management law of record): the acting
    // session is one of the member's own conversations.
    let known = [];
    if (this.conversations) {
      known = (await this.conversations.conversations(memberId)).conversations ?? [];
    }
    const byId = new Map(known.filter((entry) => entry?.id).map((entry) => [entry.id, entry]));
    const resolved = this.#resolveConversationReference(conversationId, byId, Boolean(this.conversations));
    if (resolved.empty) {
      return fail("E_VALIDATION", "Name the conversation you're filing.");
    }
    if (!resolved.ok) {
      return fail(
        "E_VALIDATION",
        resolved.ambiguous
          ? "Name one conversation — that reference matches several of yours, and the move won't guess."
          : "That conversation is not one of yours — projects hold the conversations of your own stream.",
      );
    }
    const conversation = resolved.id;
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
        // The audited attribution of record: the acting agent's and the
        // owning member's resolved display names beside the ids (PORCH-238);
        // the containment laws ride the write itself — nothing minted, no
        // conversation titled, exactly one project carries the membership.
        detail: {
          agentId: agent._id,
          ...(await this.#attribution(memberId, agent)),
          conversationId: conversation,
          fromProjectIds: from.map((row) => row._id),
          toProjectId: target?._id ?? null,
        },
        outcome: "recorded",
      });
      // The live fan-out of record (PORCH-238, ac-4): the membership
      // change reaches every connected surface of the member — the
      // projects panel re-reads the hub's one projection on arrival.
      this.#emitMove(memberId, { conversationId: conversation, projectId: target?._id ?? null });
    }
    return { moved: !already, conversationId: conversation, projectId: target?._id ?? null };
  }

  /**
   * PORCH-288 (pair 6, Dec 20, 2026): a deleted conversation leaves every
   * project's membership — the projects panel vanishes the row live through
   * the conversation.delete fan-out, and the stored membership ids hold no
   * dangling reference (nothing orphaned: the deleted session's ids strip
   * from every project row that carries them; every other id never moves).
   * Idempotent: ids already absent write nothing. The carrying delete lands
   * its own audited row; this strip's row is the family's own law (every
   * projects mutation is audited).
   * @returns {Promise<{ projects: number }>}
   */
  async retireConversation({ memberId, conversationId, agent = null }) {
    if (typeof conversationId !== "string" || !conversationId.trim()) {
      throw new TypeError("MemberProjectsService.retireConversation: the deleted conversation must be named");
    }
    // PORCH-319: a standing caller may pass the agent row of record directly
    // (Torch's hub entity rides a different identity family); the member
    // path resolves its own.
    const agentRow = agent ?? (await this.#agentOf(memberId));
    const rows = (await this.projects.find({ memberId, agentId: agentRow._id }) ?? []);
    const retired = [];
    for (const row of rows) {
      const ids = Array.isArray(row.conversationIds) ? row.conversationIds : [];
      if (!ids.includes(conversationId)) continue;
      await this.projects.updateOne(
        { _id: row._id },
        { $set: { conversationIds: ids.filter((id) => id !== conversationId), updatedAt: this.now() } },
      );
      retired.push(row.name);
    }
    await this.audit.record({
      type: "member-project.conversation.retired",
      actorIdentityRef: memberId,
      // The audited attribution of record: the owning member's resolved
      // display name beside the ids (PORCH-238) — names, never DIDs.
      detail: {
        agentId: agentRow._id,
        ...(await this.#attribution(memberId, agentRow)),
        conversationId,
        projects: retired,
      },
      outcome: "recorded",
    });
    return { projects: retired.length };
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
    return hit
      ? { id: hit._id, name: hit.name, conversationIds: [...(hit.conversationIds ?? [])], workspaceDir: hit.workspaceDir ?? null }
      : null;
  }

  /**
   * PORCH-247: the retroactive machinery pass of record — projects that
   * predate the seeding machinery gain their directories through the
   * SAME jailed seam, idempotently and exactly once: a directory already
   * at the project's slug name no-ops (no second row, no second write);
   * a record already carrying its workspaceDir composes nothing new.
   * Creates ONLY — no existing file ever moves (a file squatting at the
   * name is a plain skip, never an overwrite); an unconfigured workspace
   * seeds nothing. Every actual creation lands its machinery audit row
   * through the workspace seam (actorIdentityRef null — "the hub"); a
   * no-op row lands nothing (the boot-ensure law). The record gains its
   * workspaceDir claim only when the directory actually stands.
   * @returns {Promise<{ seeded: string[], present: string[] }>}
   */
  async ensureWorkspaceDirs() {
    if (!this.workspace) return { seeded: [], present: [] };
    const rows = (await this.projects.find({}) ?? []);
    const summary = { seeded: [], present: [] };
    for (const row of rows) {
      if (!row?._id || !row?.memberId || !row?.name) continue;
      const dir = projectDirName(row.name);
      try {
        const result = await this.workspace.ensureDir(row.memberId, { path: dir, via: "project-seed", project: row._id, session: null });
        if (row.workspaceDir !== dir) {
          await this.projects.updateOne({ _id: row._id }, { $set: { workspaceDir: dir } });
        }
        (result.created ? summary.seeded : summary.present).push(row._id);
      } catch {
        // Unconfigured workspace, a file at the name, an unexpected
        // failure: the pass never errors the boot — the honest skip,
        // retried by the next boot's pass (machinery, never a mover).
      }
    }
    return summary;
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
