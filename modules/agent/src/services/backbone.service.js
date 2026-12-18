/**
 * PORCH-205 (pair 10): the agent's todo and goal backbone — the storage
 * family of record. Two record shapes on the member agent, Porchlight-side
 * (this agent module), never runtime forks (the runtime memory spec of
 * record, MC-I-064, carries no todo/goal primitive and none is invented
 * runtime-side):
 *
 *  - Todo record: { memberId, agentId, title, scope: turn | session |
 *    cross-session, status: open | done | dropped, goalRef?, createdAt,
 *    updatedAt }. Session-scoped records carry sessionId and expire
 *    silently when the session closes (expireSession). Turn-scoped items
 *    NEVER enter the collection: intra-turn todos ride the member's
 *    in-turn working notes exactly as the driftless agent uses them
 *    today — the createTodo seam refuses the "turn" scope with that
 *    plain-language instruction, so no stored record can exist for it.
 *  - Goal record: { memberId, agentId, objective, completionCondition,
 *    scope: session | cross-session, status: active | achieved |
 *    abandoned, evidenceOfRecord?, createdAt, updatedAt }. Session-scoped
 *    goals carry sessionId. Achieved goals keep their record (the audit
 *    trail); abandoned goals keep theirs. Nothing in V1 deletes or
 *    re-homes either record shape.
 *
 * One collection family owned by the agent module (agent_todos +
 * agent_goals); no new indexes beyond memberId+agentId+status — the reads
 * below always lead with { memberId, agentId, status } and scope/session
 * narrowing happens on the (tiny) result set in code. Cross-session
 * records survive hub restarts by being ordinary documents on the store.
 *
 * Agent-propose goals: proposals land in conversation for explicit member
 * confirmation and NOTHING activates unconfirmed — a staged proposal is
 * service-instance state (keyed member:session, the same pattern
 * ConversationService's guided flows ride), never a stored record; the
 * member's own activation is what writes the goal. Propose/confirm is
 * conversation-shaped by design: a fresh service instance over the same
 * store simply re-proposes — history still carries the exchange.
 */

import { randomUUID } from "node:crypto";

/** The one todo scope vocabulary of record (TS 10 verbatim). */
export const TODO_SCOPES = ["turn", "session", "cross-session"];
/** The one goal scope vocabulary of record (TS 10 verbatim). */
export const GOAL_SCOPES = ["session", "cross-session"];
/** The one todo status vocabulary of record (TS 10 verbatim). */
export const TODO_STATUSES = ["open", "done", "dropped"];
/** The one goal status vocabulary of record (TS 10 verbatim). */
export const GOAL_STATUSES = ["active", "achieved", "abandoned"];

const AGENT_REQUIRED =
  "There is no agent of yours on record yet — create your agent first, then the backbone has somewhere to live.";

export class BackboneService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} todos the agent_todos collection
   * @param {import("@porchlight/shared").CollectionLike} goals the agent_goals collection
   * @param {import("./audit.service.js").AgentAuditService} audit the ONE agent audit path (every mutation is audited)
   * @param {import("./agents.service.js").MemberAgentService} agents the member agent entity of record (agentId resolution)
   * @param {() => string} [now]
   */
  constructor(todos, goals, audit, agents, now = defaultNow) {
    if (!todos || typeof todos.insertOne !== "function") throw new TypeError("BackboneService: the agent_todos collection is required");
    if (!goals || typeof goals.insertOne !== "function") throw new TypeError("BackboneService: the agent_goals collection is required");
    if (!audit || typeof audit.record !== "function") throw new TypeError("BackboneService: the audit service is required — every backbone mutation is audited");
    if (!agents || typeof agents.forMember !== "function") throw new TypeError("BackboneService: the member agent service is required — records ride the member agent of record");
    this.todos = todos;
    this.goals = goals;
    this.audit = audit;
    this.agents = agents;
    this.now = now;
    /** Agent-propose staging (member:session keys) — never a stored record. */
    this.#proposals = new Map();
  }

  /** @type {Map<string, {objective: string, completionCondition: string, scope: string, sessionId: string | null, stagedAt: string}>} */
  #proposals;

  /** Resolve the member's agent entity — the agentId every record carries. */
  async #agentOf(memberId) {
    const agent = await this.agents.forMember(memberId);
    if (!agent || !agent._id) throw new Error("E_AGENT_REQUIRED: " + AGENT_REQUIRED);
    return agent;
  }

  /** Plain-language record validation — never a guessed default. */
  #text(value, what) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`Porchlight needs the ${what} in plain words — an empty one is not a record.`);
    }
    return value.trim().replace(/\s+/g, " ").slice(0, 500);
  }

  #scope(value, allowed) {
    if (typeof value !== "string" || !allowed.includes(value)) {
      throw new Error(`The scope is one of: ${allowed.join(", ")} — an unknown scope is never stored (got ${JSON.stringify(value ?? null)}).`);
    }
    return value;
  }

  /**
   * Create a todo item (the agent's own list). A `turn` scope never
   * enters the collection — the refusal tells the agent where the item
   * actually lives (the in-turn working notes it already uses).
   * @returns {Promise<object>} the stored record read-back
   */
  async createTodo({ memberId, sessionId = null, title, scope, goalRef = null }) {
    if (scope === "turn") {
      throw new Error(
        "Turn-scoped todos stay off the backbone: they ride your in-turn working notes (the notes tool) exactly as you use them today — record this one there.",
      );
    }
    const agent = await this.#agentOf(memberId);
    const clean = this.#text(title, "todo");
    const scopeOfRecord = this.#scope(scope, TODO_SCOPES);
    if (scopeOfRecord === "session" && typeof sessionId !== "string") {
      throw new Error("A session-scoped todo carries the conversation it lives in — none was given.");
    }
    const at = this.now();
    const record = {
      _id: `bbtodo_${randomUUID()}`,
      memberId,
      agentId: agent._id,
      title: clean,
      scope: scopeOfRecord,
      status: "open",
      ...(scopeOfRecord === "session" ? { sessionId } : {}),
      ...(goalRef ? { goalRef } : {}),
      createdAt: at,
      updatedAt: at,
    };
    await this.todos.insertOne(record);
    await this.audit.record({
      type: "backbone.todo.create",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, todoId: record._id, title: clean, scope: scopeOfRecord, ...(goalRef ? { goalRef } : {}) },
      outcome: "recorded",
    });
    return projectionOf(record);
  }

  /**
   * Update / close a todo item (open | done | dropped, title edits, the
   * optional goal link). The acting member's own records are the only ones
   * reachable — the delegation law applied to the backbone.
   * @returns {Promise<object>} the updated record read-back (null: not found)
   */
  async updateTodo({ memberId, todoId, title = null, status = null, goalRef = undefined }) {
    const agent = await this.#agentOf(memberId);
    const existing = await this.todos.findOne({ memberId, agentId: agent._id, _id: String(todoId ?? "") });
    if (!existing) {
      // PORCH-257 (ac-4): a refused update is an action on the backbone and
      // lands its audit row like every mutation — who, what id was probed,
      // refused. The lookup leads with memberId+agentId (the delegation
      // law): a foreign member's record is simply never reachable.
      await this.audit.record({
        type: "backbone.todo.update-refused",
        actorIdentityRef: memberId,
        detail: { agentId: agent._id, todoId: String(todoId ?? "") },
        outcome: "refused",
      });
      return null;
    }
    const $set = { updatedAt: this.now() };
    if (typeof title === "string" && title.trim()) $set.title = this.#text(title, "todo title");
    if (status !== null && status !== undefined) {
      this.#scope(status, TODO_STATUSES);
      $set.status = status;
    }
    if (goalRef !== undefined) {
      $set.goalRef = goalRef ? String(goalRef) : null;
    }
    const updated = { ...existing, ...$set };
    await this.todos.updateOne({ _id: existing._id }, { $set });
    await this.audit.record({
      type: "backbone.todo.update",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, todoId: existing._id, ...(status ? { status } : {}), ...(typeof $set.title === "string" ? { title: $set.title } : {}), ...(goalRef !== undefined ? { goalRef: $set.goalRef } : {}) },
      outcome: "recorded",
    });
    return projectionOf(updated);
  }

  /**
   * PORCH-257 (ac-2): the todo read path of record — every stored todo of
   * the acting member's agent, any status, each carrying its machine id.
   * The addressing truth source: an agent never needs a guessed id while
   * this exists (todo_create echoes its id too). Nothing is invented:
   * only the member's own stored records return, projections like the
   * other read-backs.
   * @returns {Promise<object[]>} the stored record projections, oldest first
   */
  async listTodos({ memberId }) {
    const agent = await this.#agentOf(memberId);
    const rows = await this.todos.find({ memberId, agentId: agent._id });
    return rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)).map(projectionOf);
  }

  /**
   * Create a goal record — the member's own words (the send-path goal
   * directive) or an explicitly confirmed agent proposal. Created ACTIVE
   * in one of the two goal scopes; a proposal never lands here.
   * @returns {Promise<object>} the stored record read-back
   */
  async createGoal({ memberId, sessionId = null, objective, completionCondition, scope }) {
    const agent = await this.#agentOf(memberId);
    const cleanObjective = this.#text(objective, "goal objective");
    const cleanCondition = this.#text(completionCondition, "goal completion condition");
    const scopeOfRecord = this.#scope(scope, GOAL_SCOPES);
    if (scopeOfRecord === "session" && typeof sessionId !== "string") {
      throw new Error("A session-scoped goal carries the conversation it lives in — none was given.");
    }
    const at = this.now();
    const record = {
      _id: `bbgoal_${randomUUID()}`,
      memberId,
      agentId: agent._id,
      objective: cleanObjective,
      completionCondition: cleanCondition,
      scope: scopeOfRecord,
      status: "active",
      ...(scopeOfRecord === "session" ? { sessionId } : {}),
      createdAt: at,
      updatedAt: at,
    };
    await this.goals.insertOne(record);
    await this.audit.record({
      type: "backbone.goal.create",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, goalId: record._id, objective: cleanObjective, scope: scopeOfRecord },
      outcome: "recorded",
    });
    return projectionOf(record);
  }

  /**
   * Stage an agent-authored goal proposal. Proposals never activate and
   * never store — the member's explicit confirmation is the activation
   * (confirmProposal). One pending proposal per member:session; a new
   * proposal supersedes the previous staged one in the same conversation.
   * @returns {Promise<{proposalId: string}>}
   */
  async stageProposal({ memberId, sessionId = null, objective, completionCondition, scope }) {
    await this.#agentOf(memberId);
    this.#scope(scope, GOAL_SCOPES);
    const proposalId = `bbprop_${randomUUID()}`;
    this.#proposals.set(proposalKey(memberId, sessionId), {
      proposalId,
      objective: this.#text(objective, "goal objective"),
      completionCondition: this.#text(completionCondition, "goal completion condition"),
      scope: this.#scope(scope, GOAL_SCOPES),
      sessionId: sessionId ?? null,
      stagedAt: this.now(),
    });
    return { proposalId };
  }

  /**
   * The member's own confirmation activates the staged proposal — the ONLY
   * way an agent proposal becomes a goal record ("nothing activates
   * unconfirmed"). Absent or already-used proposal → null (nothing is
   * invented twice; the member simply confirms again in conversation).
   * @returns {Promise<object | null>} the created goal record read-back
   */
  async confirmProposal({ memberId, sessionId = null }) {
    const staged = this.#proposals.get(proposalKey(memberId, sessionId));
    if (!staged) return null;
    this.#proposals.delete(proposalKey(memberId, sessionId));
    return this.createGoal({ memberId, sessionId, objective: staged.objective, completionCondition: staged.completionCondition, scope: staged.scope });
  }

  /** The staged proposal that awaits this conversation's confirmation. */
  pendingProposal({ memberId, sessionId = null }) {
    const staged = this.#proposals.get(proposalKey(memberId, sessionId));
    return staged ? { ...staged } : null;
  }

  /**
   * Mark a goal achieved (the agent's own judgment of record): the
   * evidence-of-record rides the row and stays on the record forever (the
   * audit trail). Achieved goals stop injecting; they never disappear.
   * @returns {Promise<object | null>} the updated record read-back
   */
  async achieveGoal({ memberId, goalId, evidenceOfRecord }) {
    return this.#setGoal({ memberId, goalId, status: "achieved", evidenceOfRecord });
  }

  /**
   * Retire a goal by the member's ask (the agent applies it in
   * conversation) or the agent's own abandonment. Abandoned goals keep
   * their record (the audit trail) and stop injecting.
   * @returns {Promise<object | null>} the updated record read-back
   */
  async abandonGoal({ memberId, goalId }) {
    return this.#setGoal({ memberId, goalId, status: "abandoned" });
  }

  async #setGoal({ memberId, goalId, status, evidenceOfRecord = null }) {
    const agent = await this.#agentOf(memberId);
    const existing = await this.goals.findOne({ memberId, agentId: agent._id, _id: String(goalId ?? "") });
    if (!existing) return null;
    const $set = { status, updatedAt: this.now() };
    if (status === "achieved") {
      const evidence = this.#text(evidenceOfRecord, "goal evidence-of-record");
      $set.evidenceOfRecord = evidence;
    }
    if (status === "abandoned" && typeof evidenceOfRecord === "string" && evidenceOfRecord.trim()) {
      $set.evidenceOfRecord = this.#text(evidenceOfRecord, "goal evidence-of-record");
    }
    const updated = { ...existing, ...$set };
    await this.goals.updateOne({ _id: existing._id }, { $set });
    await this.audit.record({
      type: status === "achieved" ? "backbone.goal.achieve" : "backbone.goal.abandon",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, goalId: existing._id, status, ...(evidenceOfRecord ? { evidenceOfRecord: $set.evidenceOfRecord } : {}) },
      outcome: "recorded",
    });
    return projectionOf(updated);
  }

  /**
   * THE per-turn injection read of record: open cross-session todos and
   * active cross-session goals, plus session-scoped ones while their
   * session is active. Read straight from the stored records every call —
   * never a cached copy, never a summary substitution. Composes the
   * plain-language standing notes with title plus one-line status.
   * @returns {Promise<string[]>}
   */
  async standingNotes({ memberId, sessionId = null }) {
    const agent = await this.#agentOf(memberId);
    const [todoRows, goalRows] = await Promise.all([
      this.todos.find({ memberId, agentId: agent._id, status: "open" }),
      this.goals.find({ memberId, agentId: agent._id, status: "active" }),
    ]);
    const injectable = (row) => row.scope === "cross-session" || (row.scope === "session" && row.sessionId === sessionId);
    const todos = todoRows.filter(injectable);
    const goals = goalRows.filter(injectable);
    if (todos.length === 0 && goals.length === 0) return [];
    const lines = [
      "Your todo and goal backbone — the items below inject straight from your own stored records, current as of this turn (keep them current through your todo and goal tools):",
    ];
    for (const t of todos) {
      lines.push(
        `• Todo “${t.title}” — open, ${scopeLabel(t.scope)}.` + (t.goalRef ? ` (Rides a goal of record: ${t.goalRef}.)` : ""),
      );
    }
    for (const g of goals) {
      lines.push(`• Goal “${g.objective}” — active, ${scopeLabel(g.scope)}. Completion condition: ${g.completionCondition}`);
    }
    return lines;
  }

  /**
   * Session-scoped records expire silently when the session closes — the
   * delete of record for the session's todos and goals (the session-exit
   * trigger rides it). Cross-session records are never touched here.
   * @returns {Promise<{todos: number, goals: number}>} the expired counts
   */
  async expireSession({ memberId, sessionId }) {
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      throw new Error("expireSession: the closing conversation must be named");
    }
    const agent = await this.#agentOf(memberId);
    const [todos, goals] = await Promise.all([
      this.todos.deleteMany({ memberId, agentId: agent._id, scope: "session", sessionId }),
      this.goals.deleteMany({ memberId, agentId: agent._id, scope: "session", sessionId }),
    ]);
    await this.audit.record({
      type: "backbone.session.expire",
      actorIdentityRef: memberId,
      detail: { agentId: agent._id, sessionId, todos: todos.deletedCount, goals: goals.deletedCount },
      outcome: "recorded",
    });
    return { todos: todos.deletedCount, goals: goals.deletedCount };
  }
}

/** The family-facing record projection (the read-back the loop re-enters). */
function projectionOf(record) {
  const { _id, memberId, agentId, scope, status, createdAt, updatedAt } = record;
  if (record.title !== undefined) {
    return { id: _id, memberId, agentId, title: record.title, scope, status, ...(record.sessionId ? { sessionId: record.sessionId } : {}), ...(record.goalRef ? { goalRef: record.goalRef } : {}), createdAt, updatedAt };
  }
  return {
    id: _id,
    memberId,
    agentId,
    objective: record.objective,
    completionCondition: record.completionCondition,
    scope,
    status,
    ...(record.sessionId ? { sessionId: record.sessionId } : {}),
    ...(record.evidenceOfRecord ? { evidenceOfRecord: record.evidenceOfRecord } : {}),
    createdAt,
    updatedAt,
  };
}

function scopeLabel(scope) {
  return scope === "session" ? "this conversation" : "cross-session";
}

function proposalKey(memberId, sessionId) {
  return `${memberId}:${sessionId ?? ":"}`;
}

function defaultNow() {
  return new Date().toISOString();
}
