import { requireAdmin } from "./profiles.service.js";

/**
 * Owner roster projection. Identity stays behind the injected memberRoster
 * callback; the agent module joins services, never another module's models.
 */
export class RosterService {
  constructor({ memberRoster, agents, resolution, migration, audit }) {
    this.memberRoster = typeof memberRoster === "function" ? memberRoster : async () => [];
    this.agents = agents;
    this.resolution = resolution;
    this.migration = migration;
    this.audit = audit;
  }

  async list({ actorDid, isAdmin } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "agent-roster-read" });
    const members = await this.memberRoster();
    const rows = await Promise.all((members ?? []).map(async (member) => {
      const memberId = member?.memberId ?? member?.did ?? null;
      if (!memberId) return null;
      const agent = await this.agents.forMember(memberId);
      const model = await this.resolution.memberModelView({ memberId, agentType: "household-member" });
      const migration = await this.migration.stateFor(memberId);
      return {
        memberId,
        memberName: member?.memberName ?? member?.displayName ?? member?.name ?? "Family member",
        agentId: agent?._id ?? null,
        agentName: agent?.name ?? null,
        profileName: model?.model?.name ?? null,
        modelId: model?.model?.modelId ?? null,
        providerClass: model?.model?.providerClass ?? null,
        profileState: model?.state === "running" || model?.state === "degraded" ? "assigned" : "unassigned",
        migrationState: migration,
      };
    }));
    return { rows: rows.filter(Boolean) };
  }
}

export default RosterService;
