import { requireAdmin } from "./profiles.service.js";

/**
 * Owner roster projection. Identity stays behind the injected memberRoster
 * callback; the agent module joins services, never another module's models.
 */
export class RosterService {
  constructor({ memberRoster, agents, resolution, migration, audit, workspace, networkGrants, lux = null, assignments = null }) {
    this.memberRoster = typeof memberRoster === "function" ? memberRoster : async () => [];
    this.agents = agents;
    this.resolution = resolution;
    this.migration = migration;
    this.audit = audit;
    // PORCH-333: the effective-profile composition reads the ONE
    // assignments vertical (the same store the resolution chain queries) —
    // the roster row renders which profile the member's agent runs and
    // WHERE it came from (their own assignment or the personal-agent
    // type default), never a parallel assignment read.
    this.assignments = assignments;
    // PORCH-274: the merged per-member governance columns — the workspace
    // storage seam's owner quota/usage read and the grant documents' state
    // read ride THIS projection; the roster is the governance surface of
    // record (one per-member list, no second list in the AI settings
    // family). Counts and state only, never file or context contents.
    this.workspace = workspace ?? null;
    this.networkGrants = networkGrants ?? null;
    // PORCH-306 (pair 5): the Lux enablement facts ride THIS projection —
    // the one per-member list of record renders each member's Lux state
    // beside the governance columns (never a second list), and the owner
    // global state rides the same roster read (the Lux & AI Settings
    // toggle's data of record).
    this.lux = lux ?? null;
  }

  async list({ actorDid, isAdmin } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "agent-roster-read" });
    const members = await this.memberRoster();
    const memberIds = (members ?? [])
      .map((member) => member?.memberId ?? member?.did ?? null)
      .filter((id) => typeof id === "string" && id.length > 0);
    // The governance joins ride the verticals' own owner reads — the
    // workspace seam's quota+usage read and the grant documents' state
    // read, batched per member of the roster (agentless members included:
    // governance is per-member regardless of agent state).
    const governanceRows = this.workspace ? await this.workspace.usageForMany(memberIds) : [];
    const usageByMember = new Map(governanceRows.map((row) => [row.memberId, row]));
    const grantRows = this.networkGrants ? await this.networkGrants.rowsFor(memberIds) : [];
    const grantByMember = new Map(grantRows.map((row) => [row.memberId, row]));
    // PORCH-306 (pair 5): the per-member Lux enablement facts compose on
    // the same rows — owner state, the member's own self state, and the
    // composed verdict, attribution resolved to display names.
    const luxRows = this.lux ? await this.lux.rowsFor(memberIds) : [];
    const luxByMember = new Map(luxRows.map((row) => [row.memberId, row]));
    // PORCH-333: the effective-profile composition — one admin read of the
    // ONE profile-assignments vertical yields the personal-agent type
    // default and every member-specific override, so each row renders its
    // effective profile name with its source (Assigned — the member's own
    // override wins — or Household default, the type-level inheritance).
    // Names ride the vertical's own projection; no endpoint, no token.
    const assignmentRows = this.assignments ? ((await this.assignments.list({})).rows ?? []) : [];
    const typeDefault = assignmentRows.find((row) => row.target?.agentType === "household-member") ?? null;
    const overrideByMember = new Map(
      assignmentRows.filter((row) => typeof row.target?.memberId === "string").map((row) => [row.target.memberId, row]),
    );
    const rows = await Promise.all((members ?? []).map(async (member) => {
      const memberId = member?.memberId ?? member?.did ?? null;
      if (!memberId) return null;
      const agent = await this.agents.forMember(memberId);
      const model = await this.resolution.memberModelView({ memberId, agentType: "household-member" });
      const migration = await this.migration.stateFor(memberId);
      const usage = usageByMember.get(memberId) ?? null;
      const grant = grantByMember.get(memberId) ?? null;
      return {
        memberId,
        memberName: member?.memberName ?? member?.displayName ?? member?.name ?? "Family member",
        agentId: agent?._id ?? null,
        agentName: agent?.name ?? null,
        // PORCH-283: the owner context-control prefill reads the
        // profile's own settings of record — the budget and caps-table
        // numbers only (the owner path carries no member context content
        // anywhere; the read refusal law is ownerContextContentRefusal's).
        contextBudget: typeof agent?.contextBudget === "number" ? agent.contextBudget : null,
        contextAllotments: agent?.contextAllotments && typeof agent.contextAllotments === "object" && !Array.isArray(agent.contextAllotments) ? agent.contextAllotments : null,
        profileName: model?.model?.name ?? null,
        modelId: model?.model?.modelId ?? null,
        providerClass: model?.model?.providerClass ?? null,
        profileState: model?.state === "running" || model?.state === "degraded" ? "assigned" : "unassigned",
        // PORCH-333: the assignment-composed effective profile of record —
        // the member's own assignment wins; the personal-agent type
        // default names what an inheriting member runs; an unassigned
        // member renders the explicit unassigned state (never a silent
        // default). Additive beside the running-model fields above.
        effectiveProfile: overrideByMember.get(memberId)
          ? { name: overrideByMember.get(memberId).profile?.name ?? null, state: "assigned" }
          : typeDefault
            ? { name: typeDefault.profile?.name ?? null, state: "household-default" }
            : { name: null, state: "unassigned" },
        migrationState: migration,
        workspaceQuota: usage?.quotaBytes ?? null,
        workspaceUsage: usage?.usedBytes ?? null,
        localNetworkAccess: grant?.granted === true ? "granted" : "not granted",
        localNetwork: {
          granted: grant?.granted === true,
          updatedAt: grant?.updatedAt ?? null,
          updatedByName: grant?.updatedByName ?? null,
        },
        lux: {
          enabled: luxByMember.get(memberId)?.enabled ?? true,
          self: luxByMember.get(memberId)?.self ?? true,
          composed: luxByMember.get(memberId)?.composed ?? true,
          updatedAt: luxByMember.get(memberId)?.updatedAt ?? null,
          updatedByName: luxByMember.get(memberId)?.updatedByName ?? null,
        },
      };
    }));

    // PORCH-306 (pair 5): the owner global Lux state rides the same
    // roster read — the Lux & AI Settings toggle renders it without a
    // second read (the family carries no parallel owner list).
    const globalState = this.lux ? await this.lux.globalState() : { enabled: true, updatedAt: null, updatedByName: null };
    return { rows: rows.filter(Boolean), global: globalState };
  }

  /**
   * PORCH-258: hub-side member-name resolution for the migration view's
   * member label — the same projection law as list(): names resolved from
   * the identity seam, never DIDs rendered as names.
   */
  async memberNameFor({ memberId } = {}) {
    if (typeof memberId !== "string" || !memberId) return null;
    const members = await this.memberRoster();
    const row = (members ?? []).find((member) => (member?.memberId ?? member?.did) === memberId);
    return row?.memberName ?? row?.displayName ?? row?.name ?? "Family member";
  }
}

export default RosterService;
