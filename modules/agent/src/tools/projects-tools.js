/**
 * PORCH-222 (pair 1, the Dec 16 reshape): the agent self-management tool
 * family of record — the agent creates projects and files/moves the
 * member's conversations between projects on the member's behalf. The
 * ruled set [Assumed, confirm at build]: create a project; move a
 * conversation into a project; move a conversation to the unfiled group
 * (the member-facing name General). Two tools, one audited write path:
 * every mutation lands through MemberProjectsService.moveConversation or
 * its create vertical — the member's panel menu and the drag ride the
 * SAME write path, and the service side audit row carries the
 * attribution (names, never DIDs).
 *
 * Like the backbone family, these are always-declared core tooling: the
 * agent organizes its own member's world, no member scopes beyond the
 * acting member (delegation law — the frozen member-derived authority the
 * registry hands it; another member's projects and conversations resolve
 * nothing), never owner-gated, never egress-class.
 *
 * The working-turn containment law carries verbatim: this family never
 * mints a conversation — a conversation that is not already the member's
 * own stream refuses plainly, and no write here creates a session. The
 * agent-created project is an ordinary member project: the member renames
 * it, re-files its conversations, and manages it exactly like their own.
 */

const PROJECT_CREATE_TOOL = Object.freeze({
  name: "project_create",
  description:
    "Create a project on the member's behalf — a named section their conversations and files organize under. " +
    "Use it when you are working for the member on a distinctly named effort (their words for the name), or when organizing means a new project is clearly wanted. " +
    "You may also file one of their conversations into it right after with your move tool. Duplicates and empty names refuse plainly.",
  uiRoute: "POST /me/projects",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "The project's plain-language name of record — the words the member uses for it (for example Lakeside reno)." },
    },
    required: ["name"],
  },
});

const PROJECT_MOVE_TOOL = Object.freeze({
  name: "project_move_conversation",
  description:
    "File or re-file one of the member's conversations between projects on their behalf — the same audited membership move their own panel uses (one project per conversation at a time: " +
    "the conversation leaves every other project it was in). With a project named, the conversation files under that project; with none, it unfiles to the member's General group " +
    "(belonging to no project). The conversation you are working in right now IS one of the member's own conversations — you may file it, and a reference like \"session s000014-ab12cd34\" resolves to the conversation it names. Use it when organizing for the member clearly wants it — never to create a conversation (you cannot; members own conversation creation).",
  uiRoute: "POST /me/projects/:projectId/conversations",
  parameters: {
    type: "object",
    properties: {
      conversation: { type: "string", description: "The conversation's id from the member's own stream (the sessions model's real ids). A foreign id refuses." },
      project: { type: "string", description: "The destination project's name of record. Omit (or empty) to unfile the conversation to General — belonging to no project." },
    },
    required: ["conversation"],
  },
});

/** The registry names of the projects family (the composition seams' trigger set). */
export const PROJECTS_TOOL_NAMES = Object.freeze([PROJECT_CREATE_TOOL.name, PROJECT_MOVE_TOOL.name]);

/**
 * Build the projects tool family over the MemberProjectsService (lazily
 * wired — the service composes below the conversation machinery; a turn's
 * execution resolves it through the getter).
 * @param {{
 *   projects: () => import("../services/projects.service.js").MemberProjectsService | null,
 * }} deps
 * @returns {Array<{ name: string, description: string, uiRoute: string, parameters: object, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createProjectsTools({ projects }) {
  if (typeof projects !== "function") {
    throw new TypeError("createProjectsTools: the projects getter is required — the service composes lazily");
  }
  const unwired = () => new Error("This hub carries no projects surface yet — nothing was changed.");
  return [
    {
      ...PROJECT_CREATE_TOOL,
      run: async ({ name }, authority) => {
        const service = projects();
        if (!service) throw unwired();
        await service.create({ memberId: authority.memberId, name });
        return `Project “${String(name ?? "").trim()}” is created of record — file conversations into it with your move tool when organizing wants it.`;
      },
    },
    {
      ...PROJECT_MOVE_TOOL,
      run: async ({ conversation, project }, authority) => {
        const service = projects();
        if (!service) throw unwired();
        let projectId = null;
        const wanted = typeof project === "string" ? project.trim() : "";
        if (wanted) {
          // The agent names the project by its name of record — the same
          // resolution the workspace filing seam rides; an unknown name
          // refuses plainly, never a silent misfiling.
          const found = await service.resolveForFiling(authority.memberId, wanted);
          if (!found) {
            throw new Error(`The member has no project named “${wanted}” — move the conversation under one of their project names of record, or leave it unfiled.`);
          }
          projectId = found.id;
        }
        const moved = await service.moveConversation({ memberId: authority.memberId, conversationId: conversation, projectId });
        const filed = moved.conversationId;
        return moved.moved
          ? `Moved: “${filed}” now belongs to ${wanted ? `the project “${wanted}”` : "the member's General group (no project)"}.`
          : `Nothing moved: “${filed}” already belongs exactly there (${wanted ? `the project “${wanted}”` : "no project"}).`;
      },
    },
  ];
}

export default createProjectsTools;
