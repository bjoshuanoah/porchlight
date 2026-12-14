/**
 * Member controller — the member-facing agent surface of record (TS 2
 * privacy invariants; PORCH-148 ac-6): which model is running and its
 * provider CLASS, the member's selectable profile list (availability
 * enforced by the schema's memberSelectable — a withheld profile renders
 * nowhere and its existence never leaks), and the self-selection attempt
 * that rides the ONE assignment path.
 */
import { delegate, memberError } from "./transport.js";
import { jobProjection } from "../services/jobs.service.js";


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
   *   workspace?: import("../services/workspace-member.service.js").MemberWorkspaceService,
   *     PORCH-190: the member workspace vertical — intake, the session
   *     mirror, and member-scoped serving. Always wired by the assembly.
   *   jobs?: import("../services/jobs.service.js").JobsService,
   *     PORCH-194: the scheduled-jobs machinery — the member's jobs tab
   *     (list, pause, edit, delete) rides it; member-scoped throughout.
   *     Always wired by the assembly.
   *   verifySession: (token: string | null) => Promise<{ did: string, deviceId?: string } | null>,
   * }} deps
   */
  constructor({ profiles, assignments, resolution, provenance, agents, conversations, memory, personality, workspace, jobs, verifySession }) {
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
    // PORCH-190: the member workspace vertical (intake, mirror, serving).
    this.workspace = workspace ?? null;
    // PORCH-194: the scheduled-jobs machinery (the member's jobs tab).
    this.jobs = jobs ?? null;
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

  /** GET /me/agent — the member's agent entity (the member-chosen name top-level surfaces render), or null before it exists. PORCH-199: the member's OWN read carries the description document ({description, descriptionUpdatedAt}) — the settings editor renders it. */
  myAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const agent = await this.agents.forMember(did);
      return {
        agent: agent
          ? {
              agentId: agent._id,
              name: agent.name,
              createdAt: agent.createdAt,
              ...(typeof agent.description === "string" ? { description: agent.description, descriptionUpdatedAt: agent.descriptionUpdatedAt ?? null } : { description: null, descriptionUpdatedAt: null }),
            }
          : null,
      };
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

  /** PUT /me/agent {name} (PORCH-184, pair 3) — the member renames their own agent: the write rides the entity of record (a member-scoped fail-closed surface — another member's agent is simply not theirs), lives into every rendering surface through the fan-out, and never touches the personality instances or history. */
  renameMyAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const renamed = await this.agents.rename({ actorDid: did, name: body.name });
      return { agent: renamed };
    });
  };

  /** PUT /me/agent/description {description} (PORCH-199, pair 9) — the member's description write of record: the settings agent block's plain editor saves prose onto the member agent entity ({description, descriptionUpdatedAt}), the edit applies from the agent's next turn, and it never rewrites history or writes a personality version. Member-scoped throughout. */
  myDescriptionSave = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const saved = await this.agents.saveMyDescription({ actorDid: did, description: body.description, via: "settings" });
      return { agent: saved };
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

  /** GET /me/memory?before=&limit= (PORCH-173) — the member-visible history (page-bounded, read-only) and topics with curation data. Agent-internal context is not projected; administration reads none of this. */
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

  // ─────────────────────── PORCH-190: the workspace ───────────────────────

  /** GET /me/workspace/mirror — the session mirror of record: the member's files grouped under the conversations their writes and deliveries belong to (the conversation list's order, newest-first), view and download riding every file. Read-time over the audit provenance — never a storage change. */
  workspaceMirror = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      return this.workspace.mirror(did);
    });
  };

  /** POST /me/workspace/files — intake of record: the member hands a file over in conversation (base64 bytes, name, mime, session). A supported file lands through the jailed seam (quota-accounted, audited with the session provenance) and returns its parse; oversized or unsupported refuses in plain language, storing nothing. */
  workspaceIntake = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      let bytes = null;
      if (typeof body.content === "string" && body.content.length > 0) {
        bytes = Buffer.from(body.content, "base64");
      } else if (Buffer.isBuffer(req.body)) {
        bytes = req.body;
      }
      const intake = await this.workspace.intake(did, {
        fileName: typeof body.name === "string" ? body.name : null,
        mime: typeof body.mime === "string" ? body.mime : null,
        bytes,
        session: typeof body.session === "string" ? body.session : null,
      });
      return { file: intake.file, parse: intake.parse, ...(intake.parseRefused ? { parseRefused: intake.parseRefused } : {}) };
    });
  };

  /** GET /me/workspace/file?path=&mode=view|download — the member-scoped serving both browser windows ride (the file row's view/download and the mirror's). Re-resolves through the jail against the requesting member's own root; a forged or cross-member reference resolves nothing. */
  workspaceFile = async (req, res) => {
    let bytes = null;
    let mime = null;
    let name = null;
    try {
      const did = await this.#memberDid(req);
      const path = typeof req.query?.path === "string" ? req.query.path : null;
      if (this.workspace == null) {
        const error = new Error("The workspace surface is not wired on this hub.");
        error.code = "E_STORE_NOT_CONFIGURED";
        throw error;
      }
      const served = this.workspace.fileForServing(did, path);
      bytes = served.bytes;
      mime = served.mime;
      name = (served.row?.path ?? "").split("/").pop();
    } catch (error) {
      return memberError(res, error);
    }
    const view = req.query?.mode === "view" && typeof mime === "string" && (mime.startsWith("text/") || mime === "application/pdf" || mime.startsWith("image/"));
    res.status(200);
    res.setHeader("Content-Type", mime || "application/octet-stream");
    res.setHeader("Content-Length", String(bytes.byteLength));
    res.setHeader("Content-Disposition", `${view ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name ?? "file")}`);
    res.setHeader("Cache-Control", "no-store");
    res.send(bytes);
  };

  /** GET /me/jobs — the member's jobs of record (what, when, next run), the jobs tab's list. Member-scoped throughout. */
  listMyJobs = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      this.#requireJobs();
      return { jobs: await this.jobs.list(did), serverNow: this.jobs.now() };
    });
  };

  /** PUT /me/jobs/:jobId — the management write of record: pause/resume (active) and edit (prompt, schedule, timezone). A cross-member reference resolves nothing. */
  editMyJob = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      this.#requireJobs();
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const updated = await this.jobs.update({
        actorDid: did,
        jobId: req.params?.jobId,
        active: typeof body.active === "boolean" ? body.active : null,
        prompt: typeof body.prompt === "string" ? body.prompt : null,
        schedule: typeof body.schedule === "string" ? body.schedule : null,
        timezone: typeof body.timezone === "string" ? body.timezone : null,
      });
      return { job: jobProjection(updated.job) };
    });
  };

  /** DELETE /me/jobs/:jobId — the delete of record: audited, gone for good; a cross-member reference resolves nothing. */
  deleteMyJob = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      this.#requireJobs();
      await this.jobs.remove({ actorDid: did, jobId: req.params?.jobId });
      return { deleted: true };
    });
  };

  #requireJobs() {
    if (!this.jobs) {
      const error = new Error("The jobs surface is not wired on this hub.");
      error.code = "E_STORE_NOT_CONFIGURED";
      throw error;
    }
  }
}
