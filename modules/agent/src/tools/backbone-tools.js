/**
 * PORCH-205 (pair 10): the todo-maintenance tool family of record — the
 * agent's OWN list, agent-owned exclusively. Todos are created, updated,
 * and closed only through these registry tools (the grounded-tool registry
 * of PORCH-149/PORCH-190); goals ride the same registry for the agent's
 * lifecycle half (achieve with an evidence-of-record, abandon on the
 * member's ask). The member's goal-authoring half is NOT a tool: the
 * member sets goals in conversation via the goal directive /goal class
 * (turn-composition parses it, ConversationService), and agent proposals
 * stage for explicit member confirmation.
 *
 * Like the identity tool family, these are always-declared core tooling —
 * the agent's own records, no member scopes beyond the acting member
 * (delegation law: every run resolves through the frozen member-derived
 * authority the registry hands it, so an agent manipulates ONLY its own
 * backbone), never owner-gated, never egress-class. Every mutation lands
 * its audit row through BackboneService (the ONE agent audit path) with
 * the agent attribution underneath the acting member's identity.
 *
 * The tools return plain-language read-backs; the conversation notice is
 * the agent's own composed answer that follows the tool result (the loop
 * re-enters the read-back as context).
 *
 * PORCH-257 (bug, filed Dec 17, 2026): the addressing path was broken —
 * todo_create returned no machine id, no read path exposed ids, and the
 * refusal copy claimed ids "ride the standing context block" when the
 * injected block carried none, so every todo_update was refused and the
 * backbone could only grow. Now the create result carries the machine
 * todoId beside its confirmation, todo_list reads every id of record
 * (title, status, scope), and the todo refusal copy points at that read
 * path honestly; a refused update lands its audit row.
 */

const TODO_SCOPE_ENUM = ["turn", "session", "cross-session"];
const TODO_STATUS_ENUM = ["open", "done", "dropped"];
const GOAL_SCOPE_ENUM = ["session", "cross-session"];

const TODO_CREATE_TOOL = Object.freeze({
  name: "todo_create",
  description:
    "Add a todo to YOUR OWN backbone list — the commitments you are watching and working (" +
    "“I'll be watching xyz and let you know if something has changed”). Choose the scope PER ITEM: " +
    "'cross-session' rides your standing context into every later conversation and survives restarts; " +
    "'session' lives with the conversation it was made in; 'turn'-scoped items never become records — keep those " +
    "in your working notes (the notes tool) instead. The tool result carries the new todo's machine todoId " +
    "(todo_list reads the ids of everything on your backbone). Announce what you are watching in the conversation.",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "The commitment in plain words — what you are watching or working, in your own voice." },
      scope: { type: "string", enum: TODO_SCOPE_ENUM, description: "Cross-session, session, or turn. Turn-scoped items stay in your working notes, never a record." },
      goalRef: { type: "string", description: "Optional: the id of a goal of record this todo serves." },
    },
    required: ["title", "scope"],
  },
});

const TODO_LIST_TOOL = Object.freeze({
  name: "todo_list",
  description:
    "READ your own backbone todos — the addressing truth source. Every todo returns with its machine todoId " +
    "beside its title, status, and scope, whatever its status (open, done, dropped). Call this before any " +
    "todo_update: address only real ids of record, never one you guessed.",
  parameters: {
    type: "object",
    properties: {},
    required: [],
  },
});

const TODO_UPDATE_TOOL = Object.freeze({
  name: "todo_update",
  description:
    "Update or close one of YOUR OWN backbone todos: mark it done or dropped when the work lands or the commitment retires, edit its title, or link it to a goal of record. " +
    "Announce the change in the conversation as you go.",
  parameters: {
    type: "object",
    properties: {
      todoId: { type: "string", description: "The todo's machine id of record — take it from todo_list (or a todo_create result); a guessed id is refused. Your records are the only ones reachable." },
      title: { type: "string", description: "A new title for the todo, when editing one." },
      status: { type: "string", enum: TODO_STATUS_ENUM, description: "Set to done or dropped to close it; open re-opens." },
      goalRef: { type: "string", description: "Link or unlink (empty string) a goal of record." },
    },
    required: ["todoId"],
  },
});

const GOAL_PROPOSE_TOOL = Object.freeze({
  name: "goal_propose",
  description:
    "PROPOSE a goal to the member — it never activates on its own. Stage the objective, the completion condition in plain language, and the scope; your proposal lands in the " +
    "conversation, and only the member's explicit confirmation activates it as a record.",
  parameters: {
    type: "object",
    properties: {
      objective: { type: "string", description: "The goal in plain words — what you are going after." },
      completionCondition: { type: "string", description: "How you will know it is done, in plain language." },
      scope: { type: "string", enum: GOAL_SCOPE_ENUM, description: "This conversation, or cross-session (rides your standing context everywhere)." },
    },
    required: ["objective", "completionCondition", "scope"],
  },
});

const GOAL_ACHIEVE_TOOL = Object.freeze({
  name: "goal_achieve",
  description:
    "Mark one of the goals of record ACHIEVED when its completion condition is met (your judgment of record): the evidence-of-record rides the goal row, and the goal stops " +
    "riding your standing context. Announce it in the conversation with the evidence.",
  parameters: {
    type: "object",
    properties: {
      goalId: { type: "string", description: "The goal's id, as your records returned it." },
      evidenceOfRecord: { type: "string", description: "One line of evidence: what happened that met the condition. Required — an achieved goal keeps its evidence forever." },
    },
    required: ["goalId", "evidenceOfRecord"],
  },
});

const GOAL_ABANDON_TOOL = Object.freeze({
  name: "goal_abandon",
  description:
    "Retire one of the goals of record — when the member asks you to leave it, or the goal no longer serves. Abandoned goals keep their row (the audit trail) and stop riding " +
    "your standing context. Acknowledge it in the conversation.",
  parameters: {
    type: "object",
    properties: {
      goalId: { type: "string", description: "The goal's id, as your records returned it." },
    },
    required: ["goalId"],
  },
});

/** The registry names of the backbone family (the same-turn invalidation seam's trigger set). */
export const BACKBONE_TOOL_NAMES = Object.freeze([
  TODO_CREATE_TOOL.name,
  TODO_UPDATE_TOOL.name,
  GOAL_PROPOSE_TOOL.name,
  GOAL_ACHIEVE_TOOL.name,
  GOAL_ABANDON_TOOL.name,
]);

/**
 * Build the backbone tool family over the BackboneService.
 * @param {{
 *   backbone: import("../services/backbone.service.js").BackboneService,
 * }} deps
 * @returns {Array<{ name: string, description: string, parameters: object, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createBackboneTools({ backbone }) {
  if (!backbone || typeof backbone.createTodo !== "function") {
    throw new TypeError("createBackboneTools: the BackboneService is required");
  }
  // PORCH-257 (ac-4): the todo refusal names the real read path —
  // todo_list returns the ids of record (todo_create echoes each new one),
  // so the copy claims nothing it does not back.
  const todoNotFound = () => new Error("No todo of that id is on your backbone — call todo_list for the real ids of record (todo_create echoes each new id too); never guess an id.");
  const goalNotFound = (what) => new Error(`No ${what} of that id is on your backbone — the ids ride the standing context block and your own records.`);
  return [
    {
      ...TODO_CREATE_TOOL,
      run: async ({ title, scope, goalRef }, authority) => {
        const record = await backbone.createTodo({
          memberId: authority.memberId,
          sessionId: typeof authority.sessionId === "string" ? authority.sessionId : null,
          title,
          scope,
          ...(goalRef ? { goalRef: String(goalRef) } : {}),
        });
        // PORCH-257 (ac-1): the machine todoId rides the result beside the
        // human-readable confirmation — the agent can address this exact
        // todo by id in the same session.
        return {
          ok: true,
          todoId: record.id,
          confirmation:
            `Todo recorded: “${record.title}” (${record.scope}, open). It rides your standing context from this turn and every later one its scope covers.` +
            " Address it by its todoId when you update or close it; todo_list reads the ids of everything on your backbone.",
        };
      },
    },
    {
      ...TODO_LIST_TOOL,
      run: async (_args, authority) => {
        const todos = await backbone.listTodos({ memberId: authority.memberId });
        // PORCH-257 (ac-2): the read path exposes each real todoId beside
        // its title, status, and scope — addressing never depends on a
        // guessed id. No inventable rows: the empty backbone says so.
        if (todos.length === 0) {
          return { ok: true, count: 0, todoId: null, summary: "Your backbone has no todos on record — todo_create adds one when you start watching something." };
        }
        return {
          ok: true,
          count: todos.length,
          todos: todos.map((t) => ({ todoId: t.id, title: t.title, status: t.status, scope: t.scope, ...(t.goalRef ? { goalRef: t.goalRef } : {}) })),
        };
      },
    },
    {
      ...TODO_UPDATE_TOOL,
      run: async ({ todoId, title, status, goalRef }, authority) => {
        const record = await backbone.updateTodo({
          memberId: authority.memberId,
          todoId,
          ...(title !== undefined ? { title } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(goalRef !== undefined ? { goalRef } : {}),
        });
        if (!record) throw todoNotFound();
        return `Todo updated: “${record.title}” is now ${record.status}${record.status === "open" ? " and rides your standing context again" : " and stopped riding it"}.`;
      },
    },
    {
      ...GOAL_PROPOSE_TOOL,
      run: async ({ objective, completionCondition, scope }, authority) => {
        const staged = await backbone.stageProposal({
          memberId: authority.memberId,
          sessionId: typeof authority.sessionId === "string" ? authority.sessionId : null,
          objective,
          completionCondition,
          scope,
        });
        return `Proposal ${staged.proposalId} staged — nothing activated. Present the goal to the member in the conversation exactly as staged and ask for their explicit confirmation; ` +
          `only a confirmed member answer activates it as a record.`;
      },
    },
    {
      ...GOAL_ACHIEVE_TOOL,
      run: async ({ goalId, evidenceOfRecord }, authority) => {
        const record = await backbone.achieveGoal({ memberId: authority.memberId, goalId, evidenceOfRecord });
        if (!record) throw goalNotFound("goal");
        return `Goal “${record.objective}” is achieved of record. It stopped riding your standing context; its evidence stays with the record. Announce this in the conversation.`;
      },
    },
    {
      ...GOAL_ABANDON_TOOL,
      run: async ({ goalId }, authority) => {
        const record = await backbone.abandonGoal({ memberId: authority.memberId, goalId });
        if (!record) throw goalNotFound("goal");
        return `Goal “${record.objective}” is abandoned and no longer rides your standing context; its record stands in the audit trail. Acknowledge this in the conversation.`;
      },
    },
  ];
}

export default createBackboneTools;
