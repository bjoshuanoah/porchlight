/**
 * Member controller — the member-facing agent surface of record (TS 2
 * privacy invariants; PORCH-148 ac-6): which model is running and its
 * provider CLASS, the member's selectable profile list (availability
 * enforced by the schema's memberSelectable — a withheld profile renders
 * nowhere and its existence never leaks), and the self-selection attempt
 * that rides the ONE assignment path.
 */
import { delegate, memberError } from "./transport.js";
import { WORKSPACE_SERVING_COOKIE } from "../services/workspace-member.service.js";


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
  personality?: import("../services/personality.service.js").MemberPersonalityService,
    PORCH-174: the member personality service — the read of record
    (the plain editor) and the ONE save path (guided confirm + editor).
    Always wired by the assembly.
   *   importantInfo?: import("../services/important-info.service.js").MemberImportantInfoService,
   *     PORCH-268: the member important-info entries service — the
   *     settings block's read of record and the ONE member write path
   *     (edit + member-only removal, audited). Always wired by the
   *     assembly.
   *   workspace?: import("../services/workspace-member.service.js").MemberWorkspaceService,
   *     PORCH-190: the member workspace vertical — intake, the session
   *     mirror, and member-scoped serving. Always wired by the assembly.
   *   projects?: import("../services/projects.service.js").MemberProjectsService,
   *     PORCH-212: the member projects vertical — create, the member-added
   *     conversations, the panel's read of record. Additive, member-scoped.
   *   verifySession: (token: string | null) => Promise<{ did: string, deviceId?: string } | null>,
   * }} deps
   */
  constructor({ profiles, assignments, resolution, provenance, agents, conversations, memory, personality, importantInfo, workspace, projects, verifySession, lux = null }) {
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
    // PORCH-268: the member important-info entries service — the settings
    // block's read + the ONE member write path (removal member-only,
    // audited). Always wired by the assembly.
    this.importantInfo = importantInfo ?? null;
    // PORCH-190: the member workspace vertical (intake, mirror, serving).
    this.workspace = workspace ?? null;
    // PORCH-212: the member projects vertical (create, list, membership).
    this.projects = projects ?? null;
    // PORCH-306 (pair 5): the Lux enablement service of record — every
    // member agent-surface handler composes the availability predicate
    // through #requireLux (the ONE member-side gate; the write seams and
    // the Lux family view stay open). Null seams the gates open only in
    // the sense of the enabled default (no toggle document = on) — a
    // closed state still requires the service, so absence of the dep is
    // the pre-Lux hub posture, never a silent bypass of a flipped state.
    this.lux = lux ?? null;
    this.verifySession = verifySession;
  }

  /**
   * The member agent surfaces' gate of record (PORCH-306): the composed
   * availability predicate evaluated live at every member agent-surface
   * handler — a closed member's surface refuses with the layer's plain
   * family language and lands its audited row (LuxService.requireEnabled).
   * Open members proceed untouched; the Lux family view/write handlers do
   * NOT cross here (the toggle is how a member resumes; the view renders
   * the disabled state).
   */
  async #requireLux(did, action) {
    if (!this.lux) return;
    await this.lux.requireEnabled(did, { action });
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
      await this.#requireLux(did, "model-read");
      const agent = await this.agents.forMember(did);
      return {
        ...(await this.resolution.memberModelView({ memberId: did, agentType: req.query?.agentType ?? null, provenance: this.provenance })),
        agent: agent ? { agentId: agent._id, name: agent.name, createdAt: agent.createdAt } : null,
      };
    });
  };

  /** GET /me/agent — the member's agent entity (the member-chosen name top-level surfaces render), or null before it exists. PORCH-211: the profile rides its own /me/profile read; this surface carries the name and creation only. PORCH-280: the most recent settled turn's measurement summary rides it too (counts, labels, shares — the gauge's cached last-turn summary on the member's mid-conversation arrival read). */
  myAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "agent-read");
      const agent = await this.agents.forMember(did);
      return {
        agent: agent
          ? {
              agentId: agent._id,
              name: agent.name,
              createdAt: agent.createdAt,
              contextSummary: agent.contextSummary ?? null,
            }
          : null,
      };
    });
  };

  /** POST /me/agent {name} — the real creation flow: the member names their agent; one per member, the refusal plain. */
  createMyAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "agent-create");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const created = await this.agents.create({ actorDid: did, name: body.name });
      return { agent: { agentId: created._id, name: created.name, createdAt: created.createdAt } };
    });
  };

  /** PUT /me/agent {name} (PORCH-184, pair 3) — the member renames their own agent: the write rides the entity of record (a member-scoped fail-closed surface — another member's agent is simply not theirs), lives into every rendering surface through the fan-out, and never touches the personality instances or history. */
  renameMyAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "agent-rename");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const renamed = await this.agents.rename({ actorDid: did, name: body.name });
      return { agent: renamed };
    });
  };

  /** GET /me/profile (PORCH-211, pair 9) — the member's user-profile read of record: the KVP set on the member agent entity plus the system keys resolved read-only from the user's settings. Member-scoped throughout. */
  myProfile = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "profile-read");
      return this.agents.profileView({ actorDid: did });
    });
  };

  /** PUT /me/profile {keys, removedKeys} (PORCH-211, pair 9; amended PORCH-221) — the ONE user-profile write path of record: the settings per-key editor's save (and, via the audited tool, the guided flow's confirm) ride it. The write merges per key onto the entity of record (the member's own edit always wins), drops the member's explicitly removed keys (removedKeys — member-only; the agent's audited tool cannot remove), refuses the settings-resolved system keys, and applies from the agent's next turn — never a history or personality-version write. Member-scoped throughout. */
  myProfileSave = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "profile-write");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const saved = await this.agents.saveMyProfile({ actorDid: did, keys: body.keys, removedKeys: body.removedKeys, via: "settings" });
      return { agent: saved };
    });
  };

  /** GET /me/profiles — the profiles a member may select (withheld ones absent, existence never leaked). */
  mySelectableProfiles = async (req, res) => {
    return delegate(res, async () => {
      await this.#memberDid(req);
      await this.#requireLux(await this.#memberDid(req), "model-list");
      return { profiles: await this.profiles.memberList() };
    });
  };

  /** POST /me/model {profileId} — the member self-selects; withheld → plain-language refusal (audited). */
  myModelSet = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "model-select");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.assignments.selfAssign({ actorDid: did, profileId: body.profileId });
    });
  };

  /** GET /me/conversation (PORCH-165) — the member conversation surface: their agent, the running model read, and the history off the runtime memory stream. */
  conversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "chat-read");
      return this.conversations.surface(did);
    });
  };

  /** GET /me/personality (PORCH-174 → PORCH-210) — the member's agent personality read of record (the KVP set on the entity of record plus the live instance version) the per-key editor renders. */
  myPersonality = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "personality-read");
      return this.personality.view(did);
    });
  };

  /** PUT /me/personality {keys, removedKeys} (PORCH-174 → PORCH-210; amended PORCH-221) — the ONE personality write path of record: the per-key editor's save (and, via the audited tool, the guided flow's confirm) ride it. The write merges per key onto the entity of record, drops the member's explicitly removed keys (removedKeys — member-only; the agent's audited tool cannot remove), and lands a new versioned instance (the next turn carries it; nothing restarts) — never a second mechanism, never an admin path. */
  myPersonalitySave = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "personality-write");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.personality.save(did, {
        keys: body.keys,
        removedKeys: body.removedKeys,
        via: "settings",
      });
    });
  };

  /** GET /me/important-info (PORCH-268, pair 7) — the member agent's important-info entries read of record (the settings block's render beside the profile editors): every entry, label and content, current state only. Member-scoped throughout. */
  myImportantInfo = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "important-info-read");
      return this.importantInfo.view(did);
    });
  };

  /** PUT /me/important-info {entries, removedLabels} (PORCH-268, pair 7) — the ONE member write path of record: the settings block's save (edit or new entry per label) and the member's explicit removals ride it. Removal is member-only and lands its audit row; the agent's important-info tool family adds and updates only over its own seam and the migration writes only (no agent or migration path removes an entry), the write applies from the next turn's recomposition, and it never rewrites conversation history or writes a personality version. Member-scoped throughout. */
  myImportantInfoSave = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "important-info-write");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.importantInfo.save(did, { entries: body.entries, removedLabels: body.removedLabels, via: "member" });
    });
  };

  /** GET /me/conversations (PORCH-172) — the conversation list of record: a projection over the member's runtime session index, recent-first. */
  listConversations = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "chat-list");
      return this.conversations.conversations(did);
    });
  };

  /** GET /me/conversations/:id/entries?before=&limit= (PORCH-172) — one conversation's history, page-bounded (the full-fidelity stream serves windowed). */
  readConversationEntries = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "chat-read");
      // PORCH-235: the deep link's topic pointer rides the entries route's
      // own query (the conversation id stays the path param of record); a
      // present-but-junk topic resolves as an unresolvable pointer.
      const topicQuery = typeof req.query?.topic === "string" && req.query.topic.trim().length
        ? req.query.topic
        : null;
      return this.conversations.conversationEntries(did, req.params?.id, {
        before: req.query?.before ?? null,
        limit: req.query?.limit,
        topic: topicQuery,
      });
    });
  };

  /** POST /me/conversations {label?} (PORCH-172) — start a fresh conversation. */
  createMemberConversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "chat-open");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.conversations.createConversation(did, { label: body.label ?? null });
    });
  };

  /** PUT /me/conversations/:id {label} (PORCH-172) — the member renames the conversation; the label of record is the member's choice. */
  renameMemberConversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "chat-rename");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.conversations.renameConversation(did, req.params?.id, body.label);
    });
  };

  /** DELETE /me/conversations/:id {confirm:true} (PORCH-288, pair 6, Dec 20, 2026) — the member deletes their own conversation, permanently: confirm-then-delete (the {confirm:true} act is the only path that lands the write — a bare call never deletes), member-only over the member's own store (a foreign id resolves nothing, never deletes, never leaks — the audited plain denial), audited with resolved names, live fan-out, idempotent. Transport only: the acting member's identity and the confirm act translate here; every rule lives in the service. */
  deleteMemberConversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "chat-delete");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.conversations.deleteConversation(did, req.params?.id, { confirm: body.confirm === true });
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
      await this.#requireLux(did, "memory-read");
      return this.memory.topics(did);
    });
  };

  /** GET /me/memory?before=&limit= (PORCH-173) — the member-visible history (page-bounded, read-only) and topics with curation data. Agent-internal context is not projected; administration reads none of this. */
  memoryView = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "memory-read");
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
      await this.#requireLux(did, "memory-write");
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

  // ─────────────── PORCH-239: the standard file browser ───────────────

  /** GET /me/workspace/tree — the standard browser's tree read of record (PORCH-239): the member's REAL workspace structure — the directories the agent's writes actually created and every live file inside them, rooted at the member root. Bare facts per entry (path, kind, the file meta the hover card renders); the originating-conversation provenance resolves through the audit attribution and ONE conversation list (resolved names, never DIDs; unresolvable renders the client's plain fallback). Read-time — the store never reorganizes, no second hierarchy is invented anywhere. */
  workspaceTree = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "workspace-read");
      return this.workspace.tree(did);
    });
  };

  /** PUT /me/workspace/file — the member's rename (PORCH-239, the card action): a member-acting operation through the SAME jailed storage seam the agent CRUD rides (the path jail on both endpoints, member scoping, quota accounting), landing its audit row with the member's attribution; a collision refuses in plain language and the renamed file re-renders at its new path on the next read. */
  workspaceRename = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "workspace-write");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.workspace.renameFile(did, { path: body.path, name: body.name });
    });
  };

  /** PUT /me/workspace/move — the member-acting move route of record (PORCH-248, the drag-and-drop trigger): the drop composes {path, destination} (a folder path moves the row into it; the root composes "") and the ONE jailed storage-seam move the agent's workspace_move tool rides executes it — the path jail on both endpoints (normalization, traversal and symlink refusal, member scoping), the collision refusal in plain language before any touch, quota neutrality, whole-directory carries, and the member's attribution on the audit row and the closed change envelope. The member-acting consumer beside the agent-facing tool: one operation, never two mechanisms. */
  workspaceMove = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "workspace-write");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.workspace.moveFile(did, { path: body.path, destination: body.destination });
    });
  };

  /** DELETE /me/workspace/file?path= — the member's delete (PORCH-239, the card action): a member-acting operation through the SAME jailed storage seam (path jail, member scoping), audited with the member's attribution and irreversible in V1 (no trash is invented); a forged or out-of-root reference refuses at the jail. */
  workspaceDelete = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "workspace-write");
      const path = typeof req.query?.path === "string" ? req.query.path : null;
      return this.workspace.deleteFile(did, { path });
    });
  };

  /** GET /me/workspace/mirror — the project mirror of record (PORCH-213): the member's files grouped under the member's projects, resolved at read time from the audit provenance's project keys and acting-session context composed with the conversation-membership records; the unresolvable renders in the ONE unfiled bucket, view and download riding every file. Read-time — never a storage change, never a second hierarchy. Amended PORCH-239: superseded as the BROWSER's presentation (the standard file browser over real paths is the browsing surface of record); the read stays served for its other consumers and the attribution composition stays shared. */
  workspaceMirror = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "workspace-read");
      return this.workspace.mirror(did);
    });
  };

  /** POST /me/workspace/files — intake of record: the member hands a file over in conversation as raw file bytes on the binary lane (the app-level parser of record, apps/server router — the PORCH-218 fix: never base64-in-JSON, whose expansion met the app-wide JSON limit and 413'd real files). The name, mime, and session ride headers. A supported file lands through the jailed seam (quota-accounted, audited with the session provenance) and returns its parse; oversized or unsupported refuses in plain language, storing nothing. */
  workspaceIntake = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "workspace-write");
      const bytes = Buffer.isBuffer(req.body) && req.body.length > 0 ? req.body : null;
      const header = (name) => {
        const raw = req.get?.(name);
        if (typeof raw !== "string" || raw.length === 0) return null;
        try {
          return decodeURIComponent(raw);
        } catch {
          return raw;
        }
      };
      const intake = await this.workspace.intake(did, {
        fileName: header("x-workspace-file-name")?.slice(0, 255) ?? null,
        mime: header("x-workspace-file-mime"),
        bytes,
        session: header("x-workspace-session"),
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
      await this.#requireLux(did, "workspace-read");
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
    const view = req.query?.mode === "view" && typeof mime === "string"
      && (mime.startsWith("text/") || mime === "application/pdf" || mime.startsWith("image/") || mime.startsWith("audio/") || mime.startsWith("video/"));
    res.status(200);
    res.setHeader("Content-Type", mime || "application/octet-stream");
    res.setHeader("Content-Length", String(bytes.byteLength));
    res.setHeader("Content-Disposition", `${view ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name ?? "file")}`);
    res.setHeader("Cache-Control", "no-store");
    res.send(bytes);
  };

  /** POST /me/workspace/html-link {path} — the html view-click of record (PORCH-240): the bearer session resolves the member, the page resolves through the SAME jailed serving seam, the html family alone composes a link, and ONE member-bound serving grant mints. The reply carries the member-scoped URL the member's own browser opens in a new tab plus the HttpOnly serving-scope cookie (the ambient credential the session-authenticated same-origin family rides). The grant binds the verified member only — no caller-supplied identity, no audience field, no share-grant surface exists (the V1 law). */
  workspaceHtmlLink = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "workspace-write");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      if (!this.workspace || typeof this.workspace.htmlLink !== "function") {
        const error = new Error("The workspace surface is not wired on this hub.");
        error.code = "E_STORE_NOT_CONFIGURED";
        throw error;
      }
      const link = this.workspace.htmlLink(did, body.path);
      res.setHeader(
        "Set-Cookie",
        `${link.cookie.name}=${link.cookie.value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${link.cookie.maxAgeSeconds}`,
      );
      return { url: link.url };
    });
  };

  /**
   * GET * — the virtual-directory serving family (PORCH-240, origin-root
   * mount, module-owned router, amended of record Dec 18/19 per Brian's
   * correction "needs to have userid in the URL"): the served page rides
   * `/<member id>/<workspace path>` under the member-scoped serving family,
   * so the browser resolves the page's sibling, parent-directory,
   * child-directory, and from-root references natively against the
   * document's URL base — the browser's own resolution, no resolver built.
   * The grant cookie is the family's session credential: no grant, unknown,
   * or expired is the anonymous refusal (401, never a serve); the grant
   * resolves to ONE member and every fetch must name THAT member at the
   * URL's first segment — a URL naming another member's id refuses the
   * serving member outright (401, the cross-member refusal class, the other
   * member's bytes never ride), and the path re-resolves through the jail
   * against the grant member's own root every fetch. An escape refuses at
   * the jail (400), a missing reference answers the family's not-found
   * (404). Claim rules ride the router transport: the hub-reserved
   * prefixes, extension-less paths, and member-less paths are never
   * claimed (the SPA's surface lives there).
   */
  workspaceVirtualFile = async (req, res) => {
    const cookieHeader = typeof req.headers?.cookie === "string" ? req.headers.cookie : "";
    const tokenPair = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${WORKSPACE_SERVING_COOKIE}=`));
    let grantToken = null;
    if (tokenPair) {
      const raw = tokenPair.slice(WORKSPACE_SERVING_COOKIE.length + 1);
      try {
        grantToken = decodeURIComponent(raw);
      } catch {
        grantToken = raw;
      }
    }
    const grant = this.workspace?.resolveServingGrant?.(grantToken);
    if (!grant) {
      const error = new Error("Your workspace pages open only for you — sign in and open the page from your workspace.");
      error.code = "E_MUST_SIGN_IN";
      return memberError(res, error);
    }
    // req.path rides percent-encoded; the browser's own resolution decoded
    // each reference against the document's URL base. One segment decode
    // recovers the member id and the workspace path — anything still
    // carrying encoded dot-segment material refuses exactly as the raw
    // shape would (the jail re-checks both variants).
    const decoded = req.path.split("/").map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
    while (decoded.length > 0 && decoded[0].length === 0) decoded.shift();
    const urlMember = decoded.length > 0 ? decoded[0] : null;
    if (urlMember !== grant) {
      const error = new Error("That page belongs to another member's workspace — it opens only for its own member.");
      error.code = "E_MUST_SIGN_IN";
      return memberError(res, error);
    }
    await this.#requireLux(grant, "workspace-serving");
    const path = decoded.slice(1).join("/");
    try {
      const served = this.workspace.fileForServing(grant, path);
      const mime = served.mime || "application/octet-stream";
      const name = (served.row?.path ?? "").split("/").pop() ?? "file";
      res.status(200);
      res.setHeader("Content-Type", mime.startsWith("text/") ? `${mime}; charset=utf-8` : mime);
      res.setHeader("Content-Length", String(served.bytes.byteLength));
      res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(name)}`);
      res.setHeader("Cache-Control", "no-store");
      return res.send(served.bytes);
    } catch (error) {
      return memberError(res, error);
    }
  };

  // ─────────────────────── PORCH-212: the member projects ───────────────────────

  /** GET /me/projects — the member's projects of record: recent-first, each row carrying its member-added conversations through the conversation list's own projections. Additive, member-scoped, never a rewrite of conversation serving. */
  listMemberProjects = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "projects-read");
      return this.projects.list(did);
    });
  };

  /** POST /me/projects {name} — the member creates a project (the ruled projects concept: the member creates, the left panel renders). */
  createMemberProject = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "projects-write");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const created = await this.projects.create({ memberId: did, name: body.name });
      return { project: created };
    });
  };

  /** POST /me/projects/:projectId/conversations {conversationId} — the member re-files one of their own conversations into the project; the audited membership move is the same write path the agent's self-management moves ride (one project per conversation at a time). */
  addProjectConversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "projects-write");
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const moved = await this.projects.moveConversation({ memberId: did, projectId: req.params?.projectId, conversationId: body.conversationId });
      return { moved };
    });
  };

  /** DELETE /me/projects/:projectId/conversations/:conversationId — the member unfiles the conversation (to the unfiled group: the conversation and its history stay, the membership row is what moves). */
  removeProjectConversation = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      await this.#requireLux(did, "projects-write");
      const moved = await this.projects.moveConversation({ memberId: did, projectId: null, conversationId: req.params?.conversationId });
      return { moved };
    });
  };

  // ─────────────────────── PORCH-306: the Lux family ───────────────────────

  /** GET /me/lux — the member's Lux family view of record: the composed availability state plus each layer (the self-toggle's own boolean beside the owner layers). The view stays open while the member's agent surfaces close: it renders the explained disabled state with the plain family explanation, and the deciding owner layer never renders member-side. No identity refs ride the view. */
  myLux = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      if (!this.lux) {
        const error = new Error("The Lux settings surface is not wired on this hub yet.");
        error.code = "E_STORE_NOT_CONFIGURED";
        throw error;
      }
      return this.lux.memberView(did);
    });
  };

  /** PUT /me/lux {enabled} — the member's own self-toggle of record (member settings, Lux family): a member-attributed write that applies its own layer live. The composed verdict still follows the owner chain — the toggle never self-enables above an owner-off state, because every surface read composes the chain fail-closed. Toggling back on resumes exactly what was there (the no-purge law: the toggle writes the boolean and its audit row, never anything else). */
  setMyLux = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#memberDid(req);
      if (!this.lux) {
        const error = new Error("The Lux settings surface is not wired on this hub yet.");
        error.code = "E_STORE_NOT_CONFIGURED";
        throw error;
      }
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      return this.lux.setSelf({ actorDid: did, enabled: body.enabled });
    });
  };
}
