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
   *   conversations?: import("../services/conversation.service.js").ConversationService,
   *     PORCH-165: the member conversation service. Always wired by the
   *     module's assembly.
   *   memory?: import("../services/memory.service.js").MemberMemoryService,
   *     PORCH-173: the member memory service — the honest view and the
   *     member's remember/set-down writes. Always wired by the assembly.
   *   personality?: import("../services/personality.service.js").MemberPersonalityService,
   *     PORCH-174: the member personality service — the read of record
   *     (the plain editor) and the ONE save path (guided confirm + editor).
   *     Always wired by the assembly.
   *   verifySession: (token: string | null) => Promise<{ did: string, deviceId?: string } | null>,
   * }} deps
   */
  constructor({ profiles, assignments, resolution, provenance, agents, conversations, memory, personality, verifySession }) {
    this.profiles = profiles;
    this.assignments = assignments;
    this.resolution = resolution;
    this.provenance = provenance;
    this.agents = agents;
    this.conversations = conversations ?? null;
    this.memory = memory ?? null;
    // PORCH-174: the member personality service — the guided confirm and
    // the plain editor's save ride ONE write path (the versioned member
    // instances; latest applies live). Always wired by the assembly.
    this.personality = personality ?? null;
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

  /** GET /me/conversation (PORCH-165) — the member conversation surface: their agent, the running model read, and the history off the runtime memory stream. */
  conversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      return this.conversations.surface(did);
    });
  };

  /** POST /me/conversation/messages {text, session?, guided?} (PORCH-165/172/174) — one member turn; returns after settle. The typed degradation (E_PROVIDER_DEGRADED et al.) rethrows to the transport map — never a silent fallback. The member's personality ask rides the guided law at the send seam (the tapped entry sets `guided`, the plain-language ask detects itself there). */
  sendMessage = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.conversations.send({ did, text: body.text, session: body.session, guided: body.guided === true });
    });
  };

  /** GET /me/personality (PORCH-174) — the member's agent personality read of record (the current versioned instance, plain language) the plain editor renders. */
  myPersonality = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      return this.personality.view(did);
    });
  };

  /** PUT /me/personality {description, guidance?} (PORCH-174) — the ONE personality write path of record: the guided flow's confirm and the plain editor's save both ride it. The change lands a new versioned instance and applies live (the next turn carries it; nothing restarts) — never a second mechanism, never an admin path. */
  myPersonalitySave = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.personality.save(did, {
        description: body.description,
        guidance: body.guidance,
      });
    });
  };

  /** GET /me/conversations (PORCH-172) — the conversation list of record: a projection over the member's runtime session index, recent-first. */
  listConversations = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      return this.conversations.conversations(did);
    });
  };

  /** GET /me/conversations/:id/entries?before=&limit= (PORCH-172) — one conversation's history, page-bounded (the full-fidelity stream serves windowed). */
  readConversationEntries = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      return this.conversations.conversationEntries(did, req.params?.id, {
        before: req.query?.before ?? null,
        limit: req.query?.limit,
      });
    });
  };

  /** POST /me/conversations {label?} (PORCH-172) — start a fresh conversation. */
  createMemberConversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.conversations.createConversation(did, { label: body.label ?? null });
    });
  };

  /** PUT /me/conversations/:id {label} (PORCH-172) — the member renames the conversation; the label of record is the member's choice. */
  renameMemberConversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.conversations.renameConversation(did, req.params?.id, body.label);
    });
  };

  /** POST /me/conversations/:id/fork (PORCH-176 retirement) — the fork left the product per Brian's Nov 30 ruling ("I don't find forked conversations to be useful or beneficial. That's what topics are for."). The device-bound identity perimeter holds first (unsigned → 401, like every member vertical); a signed call fails closed in plain language, creates nothing, and touches no store: topics and a fresh conversation are the split of record; historical origin rows render in place, never rewritten. */
  retiredFork = async (req, res) => {
    return delegate(res, async () => {
      await this.#memberDid(req);
      const refusal = new Error("Forked conversations are retired — start a fresh conversation, or let your conversation ride its topics. Nothing was created.");
      refusal.code = "E_FORK_RETIRED";
      throw refusal;
    });
  };

  /** GET /me/topics (PORCH-176) — the member-visible topics of record: the runtime library's topic model read through the memberBackend storage seam (the one store; no topic collection invented), each row carrying its remembered state and attribution through the pair-7 curation records. */
  listTopics = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      return this.memory.topics(did);
    });
  };

  /** GET /me/memory?before=&limit= (PORCH-173) — the honest view of what the member's agent carries: the full history (page-bounded, read-only), the remembered topics with attribution, and the essentials. The member's own; administration reads none of this. */
  memoryView = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      return this.memory.view(did, {
        before: req.query?.before ?? null,
        limit: req.query?.limit,
      });
    });
  };

  /** POST /me/memory/topics {topic, action} (PORCH-173/178) — the member curates a topic through the runtime's tri-state: remember (promote), set-down (not remembered), retire (deprecate — the member's own action IS the confirmation the runtime's ask-first rule requires), un-retire (member-only; no agent path exists). Remember carries the topic into later conversations; set-down stops the carry; retired topics render marked while the full history keeps every word. The member's choice of record is protected from agent curation. */
  memoryCurate = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const action = body.action === "set-down" ? "set-down" : body.action === "remember" ? "remember" : body.action === "retire" ? "retire" : body.action === "un-retire" ? "un-retire" : null;
      if (!action) {
        const refusal = new Error("A memory choice remembers a topic, sets it down, retires it, or returns a retired one.");
        refusal.code = "E_VALIDATION";
        throw refusal;
      }
      return this.memory.memberCurate(did, body.topic, action);
    });
  };
}
