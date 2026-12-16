/**
 * PORCH-229 (pair 9): the skill-authoring tool family of record — the
 * agent's OWN library, agent-authored exclusively through the audited
 * registry seam. The member's in-conversation correction rides the SAME
 * seam (the agent applies it through manage_skills), never a parallel
 * write path. These are always-declared core tooling of the
 * profile-family class (member-scoped, audited, never owner-gated, never
 * egress-class — the backbone exemplar law). Every mutation lands its
 * audit row through SkillsService (the ONE agent audit path) with the
 * agent attribution underneath the acting member's identity; a load
 * carries NO audit row and no egress.
 *
 * Headers only ride the standing context; skill_load is the moment a
 * body rides a turn. The tools return plain-language read-backs with the
 * in-conversation notice riding inside the read-back (the loop re-enters
 * it as context); skills are loaded, never executed.
 */

const MANAGE_SKILLS_TOOL = Object.freeze({
  name: "manage_skills",
  description:
    "Author and manage YOUR OWN skill library — reusable playbooks you write once and reuse: name, description, whenToUse, and the full instructions body. " +
    "Headers (name + description + whenToUse) compose into your standing context; a skill's body rides a turn only when you load it. " +
    "When the member corrects a skill in conversation, apply the correction here through this same audited seam. " +
    "Names are unique in your library: re-creating a name rewrites that skill. Retire is soft — the record stays as the audit trail but stops riding and loading.",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["create", "update", "retire"],
        description: "create writes the skill (or rewrites the one with that name, re-activating it); update edits fields on an existing skill; retire soft-retires it.",
      },
      name: {
        type: "string",
        description: "The skill's unique name — required for create, and for update/retire when no skillId is given.",
      },
      skillId: {
        type: "string",
        description: "Optional: the record id to update or retire, as your own read-backs returned it (it wins over name when both are given).",
      },
      description: {
        type: "string",
        description: "What the skill does, in plain words (create, or update's edit).",
      },
      whenToUse: {
        type: "string",
        description: "When to reach for it — this header line steers your future load decisions (create, or update's edit).",
      },
      instructions: {
        type: "string",
        description: "The full body — the steps a turn reasons over when you load the skill (create, or update's edit).",
      },
    },
    required: ["action"],
  },
});

const SKILL_LOAD_TOOL = Object.freeze({
  name: "skill_load",
  description:
    "Load ONE skill's full instructions into this turn — the header told you when to use it; calling load is the moment its body rides. Loads carry no activity row.",
  parameters: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "The skill's exact name, as your standing header shows it.",
      },
    },
    required: ["name"],
  },
});

/** The registry names of the skills family (the same-turn invalidation seam's trigger set). */
export const SKILLS_TOOL_NAMES = Object.freeze([MANAGE_SKILLS_TOOL.name, SKILL_LOAD_TOOL.name]);

/**
 * Build the skills tool family over the SkillsService.
 * @param {{
 *   skills: import("../services/skills.service.js").SkillsService,
 * }} deps
 * @returns {Array<{ name: string, description: string, parameters: object, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createSkillsTools({ skills }) {
  if (!skills || typeof skills.create !== "function") {
    throw new TypeError("createSkillsTools: the SkillsService is required");
  }
  return [
    {
      ...MANAGE_SKILLS_TOOL,
      run: async ({ action, name, skillId, description, whenToUse, instructions }, authority) => {
        const memberId = authority.memberId;
        const sessionId = typeof authority.sessionId === "string" ? authority.sessionId : null;
        if (action === "create") {
          const record = await skills.create({ memberId, sessionId, name, description, whenToUse, instructions });
          return `Saved the skill “${record.name}” to your library — its header rides the next turn's context.`;
        }
        if (action === "update") {
          const record = await skills.update({
            memberId,
            sessionId,
            skillRef: skillId ?? null,
            name: name ?? null,
            ...(description !== undefined ? { description } : {}),
            ...(whenToUse !== undefined ? { whenToUse } : {}),
            ...(instructions !== undefined ? { instructions } : {}),
          });
          return `Skill updated: “${record.name}” now carries your newest wording — its header refreshes in your standing context, its body loads on demand.`;
        }
        if (action === "retire") {
          const record = await skills.retire({ memberId, sessionId, skillRef: skillId ?? null, name: name ?? null });
          return `Skill retired: “${record.name}” stops riding your standing context and can no longer load — its record stays as the audit trail.`;
        }
        throw new Error("The action is one of: create, update, retire — an unknown action is never taken.");
      },
    },
    {
      ...SKILL_LOAD_TOOL,
      run: async ({ name }, authority) => {
        const record = await skills.load({ memberId: authority.memberId, name });
        if (!record) {
          throw new Error("No such skill is in the member's library — check the exact name against your standing header (an unknown or retired name resolves nothing).");
        }
        return `Skill “${record.name}” — loaded for this turn:\n\n${record.instructions}`;
      },
    },
  ];
}

export default createSkillsTools;
