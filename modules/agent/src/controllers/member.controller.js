/**
 * Member controller — the member-facing agent surface of record (TS 2
 * privacy invariants; PORCH-148 ac-6): which model is running and its
 * provider CLASS, the member's selectable profile list (availability
 * enforced by the schema's memberSelectable — a withheld profile renders
 * nowhere and its existence never leaks), and the self-selection attempt
 * that rides the ONE assignment path.
 */
import { delegate } from "./transport.js";

export class MemberController {
  /**
   * @param {{
   *   profiles: import("../services/profiles.service.js").ProfileService,
   *   assignments: import("../services/assignments.service.js").AssignmentService,
   *   resolution: import("../services/resolution.service.js").ResolutionService,
   *   provenance: import("../services/provenance.service.js").ProvenanceService,
   *   verifySession: (token: string | null) => Promise<{ did: string, deviceId?: string } | null>,
   * }} deps
   */
  constructor({ profiles, assignments, resolution, provenance, agents, verifySession }) {
    this.profiles = profiles;
    this.assignments = assignments;
    this.resolution = resolution;
    this.provenance = provenance;
    this.agents = agents;
    this.verifySession = verifySession;
  }

  bearer(req) {
    const header = req.headers?.authorization ?? "";
    return header.startsWith("Bearer ") ? header.slice(7) : null;
  }

  async #memberDid(req) {
    const session = await this.verifySession(this.bearer(req));
    if (!session?.did) {
      const error = new Error("Sign in first.");
      error.code = "E_MUST_SIGN_IN";
      throw error;
    }
    return session.did;
  }

  /** GET /me/model — the member reads their agent's running model + provider class (no endpoint/token strings anywhere), the read carrying the agent's member-chosen name when one exists. */
  myModel = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const agent = await this.agents.forMember(did);
      return {
        ...(await this.resolution.memberModelView({ memberId: did, agentType: req.query?.agentType ?? null, provenance: this.provenance })),
        agent: agent ? { agentId: agent._id, name: agent.name, createdAt: agent.createdAt } : null,
      };
    });
  };

  /** GET /me/agent — the member's agent entity (the member-chosen name top-level surfaces render), or null before it exists. */
  myAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const agent = await this.agents.forMember(did);
      return { agent: agent ? { agentId: agent._id, name: agent.name, createdAt: agent.createdAt } : null };
    });
  };

  /** POST /me/agent {name} — the real creation flow: the member names their agent; one per member, the refusal plain. */
  createMyAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const created = await this.agents.create({ actorDid: did, name: body.name });
      return { agent: { agentId: created._id, name: created.name, createdAt: created.createdAt } };
    });
  };

  /** GET /me/profiles — the profiles a member may select (withheld ones absent, existence never leaked). */
  mySelectableProfiles = async (req, res) => {
    return delegate(res, async () => {
      await this.#memberDid(req);
      return { profiles: await this.profiles.memberList() };
    });
  };

  /** POST /me/model {profileId} — the member self-selects; withheld → plain-language refusal (audited). */
  myModelSet = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.assignments.selfAssign({ actorDid: did, profileId: body.profileId });
    });
  };
}
