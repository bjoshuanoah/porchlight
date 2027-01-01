/**
 * Governance controller (admin + parental paths). Transport only: resolve
 * the actor through the injected identity plane, delegate to the services.
 * The hub-admin fact comes from the injected seam (the identity plane is the
 * only identity source; never imported); the parental check resolves family
 * facts inside the assignment service.
 */
import { delegate } from "./transport.js";
import { connectedProviderCallbackPage } from "../services/connected-callback-page.js";
import { connectedProviderLabel } from "../services/connected-providers.service.js";

export class GovernanceController {
  /**
   * @param {{
   *   profiles: import("../services/profiles.service.js").ProfileService,
   *   assignments: import("../services/assignments.service.js").AssignmentService,
   *   provenance: import("../services/provenance.service.js").ProvenanceService,
   *   roster: import("../services/roster.service.js").RosterService,
   *   toolGates: import("../services/tool-gates.service.js").ToolGateService,
   *   workspace: import("../services/workspace.service.js").WorkspaceService,
   *     PORCH-190: the owner-side workspace governance numbers of record —
   *     per-member quotas and usage, set and read from the AI settings
   *     family. Governance is settings-side: the owner sees numbers, never
   *     member file contents.
   *   networkGrants?: import("../services/network-grants.service.js").NetworkGrantsService | null,
   *     PORCH-252: the per-member local-network grants of record — the
   *     owner surface's grant/revoke writes (owner-attributed audited
   *     flips) and the governance read's grant rows.
   *   verifySession: (token: string | null) => Promise<{ did: string, deviceId?: string } | null>,
   * }} deps
   */
  constructor({ profiles, assignments, provenance, migration, discovery, agents, roster, toolGates, toolProvision, workspace, networkGrants, connectedProviders, verifySession, lux = null }) {
    this.profiles = profiles;
    this.assignments = assignments;
    this.provenance = provenance;
    this.migration = migration;
    this.discovery = discovery;
    this.agents = agents;
    this.roster = roster;
    this.toolGates = toolGates ?? null;
    // PORCH-200: the owner Tools surface's provisioning trigger (the ONE
    // wiring surface over the hub's runtime-setup provisioning functions).
    this.toolProvision = toolProvision ?? null;
    // PORCH-190: the owner-side workspace governance seam (quotas + usage).
    this.workspace = workspace ?? null;
    // PORCH-252: the per-member local-network grants of record (the owner
    // surface's grant/revoke writes + the governance read's grant rows).
    this.networkGrants = networkGrants ?? null;
    // PORCH-305: the Big-3 connected-providers service of record (thin
    // transport over the connect/list/remove seams; the services carry the
    // gates, the flows, and the audit rows).
    this.connectedProviders = connectedProviders ?? null;
    // PORCH-306 (pair 5): the Lux enablement service of record — the
    // owner's global and per-member toggle writes (admin-gated, audited).
    // Null → the write seams refuse with the named unwired state.
    this.lux = lux ?? null;
    this.verifySession = verifySession;
  }

  bearer(req) {
    const header = req.headers?.authorization ?? "";
    return header.startsWith("Bearer ") ? header.slice(7) : null;
  }

  async #actor(req) {
    const session = await this.verifySession(this.bearer(req));
    if (!session?.did) {
      const error = new Error("Sign in first.");
      error.code = "E_MUST_SIGN_IN";
      throw error;
    }
    return session.did;
  }

  async #requireAdmin(req, refusals = "Only the hub admin can manage model profiles.") {
    const did = await this.#actor(req);
    if (!(await this.assignments.resolvesAdmin(did))) {
      const error = new Error(refusals);
      error.code = "E_NOT_PERMITTED";
      throw error;
    }
    return did;
  }

  /** POST /profiles — the admin defines a profile. */
  createProfile = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.profiles.define({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        name: body.name,
        providerClass: body.providerClass,
        modelId: body.modelId,
        endpointRef: body.endpointRef ?? null,
        memberSelectable: body.memberSelectable,
        safetyFields: body.safetyFields,
        fallbackEntries: body.fallbackEntries,
        visionInput: body.visionInput,
        capabilitySource: body.capabilitySource,
      });
    });
  };

  /** PUT /profiles/:profileId — the edit law's update verb (same family). */
  updateProfile = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.profiles.updateProfile({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        profileId: req.params.profileId,
        name: body.name,
        providerClass: body.providerClass,
        modelId: body.modelId,
        endpointRef: body.endpointRef,
        memberSelectable: body.memberSelectable,
        visionInput: body.visionInput,
        capabilitySource: body.capabilitySource,
        fallbackEntries: body.fallbackEntries,
      });
    });
  };

  /** GET /profiles — the admin list (including withheld profiles). */
  listProfiles = async (_req, res) => {
    return delegate(res, async () => {
      await this.#requireAdmin(_req);
      return { profiles: await this.profiles.adminList() };
    });
  };

  /** PUT /profiles/:profileId/availability — the admin availability flip. */
  setAvailability = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.profiles.updateAvailability({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        profileId: req.params?.profileId,
        memberSelectable: this.#body(req).memberSelectable,
      });
    });
  };

  /** PUT /profiles/:profileId/vision-input — the admin vision declaration flip (PORCH-209). */
  setVisionInput = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.profiles.updateVisionInput({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        profileId: req.params?.profileId,
        visionInput: this.#body(req).visionInput,
      });
    });
  };

  /** PUT /profiles/:profileId/fallback-set — the admin ordered backup-entry write (PORCH-305). */
  updateFallbackSet = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.profiles.updateFallbackSet({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        profileId: req.params?.profileId,
        fallbackEntries: this.#body(req).fallbackEntries,
      });
    });
  };

  /** GET /profiles/fallback-conversions — the PORCH-305 conversion review read: every stored profile-reference backup set, each ref proposed as the concrete provider/model/endpoint entry its target profile records. Nothing writes. */
  fallbackConversionPreview = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.profiles.fallbackConversionPreview({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
      });
    });
  };

  /** PUT /profiles/fallback-conversions — the PORCH-305 conversion write: ONLY the reviewed table rows land; each audited per profile; cycle/self-reference machinery retired (nothing references anything). */
  applyFallbackConversions = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.profiles.applyFallbackConversions({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        conversions: this.#body(req).conversions,
      });
    });
  };

  /** DELETE /profiles/:profileId — PORCH-169's removal guardrail: refuses while any assignment or parental narrowing references the profile (naming every reference in plain language), otherwise deletes clean, audited, never a cascade. */
  deleteProfile = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.profiles.deleteProfile({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        profileId: req.params?.profileId,
      });
    });
  };

  /** POST /assignments — the admin assigns to an agent type or member. */
  assign = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.assignments.assign({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        target: body.target,
        profileId: body.profileId,
      });
    });
  };

  /** DELETE /assignments/:assignmentId — the admin revokes; the target renders unassigned. */
  revokeAssignment = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.assignments.revoke({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        assignmentId: req.params?.assignmentId,
      });
    });
  };

  /** GET /assignments?agentType= — the list; for a queried type with none, the explicit unassigned state. Members' rows carry the member's agent name (the member-chosen one), never a schema string. */
  listAssignments = async (req, res) => {
    return delegate(res, async () => {
      await this.#requireAdmin(req);
      const result = await this.assignments.list({ agentType: req.query?.agentType ?? null });
      const rows = Array.isArray(result?.rows) ? result.rows : [];
      const memberIds = [...new Set(rows.filter((row) => row.target?.memberId).map((row) => row.target.memberId))];
      const agentRows = await this.agents.forMembers(memberIds);
      const nameByMember = new Map(agentRows.filter(Boolean).map((agent) => [agent.memberId, agent.name]));
      return {
        ...result,
        rows: rows.map((row) => ({ ...row, agentName: nameByMember.get(row.target?.memberId) ?? null })),
      };
    });
  };

  /** GET /discovery/inference — one scan of the deployment's inference services (Ollama-class, OpenAI-spec, native runtime); every scan lands an audit row. */
  discoverInferenceServices = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.discovery.scan({ actorDid: did, isAdmin: await this.assignments.resolvesAdmin(did) });
    });
  };

  /** POST /discovery/endpoints — the admin confirms a discovered candidate (or the labeled advanced hand-entry) into the endpoint fields of record; profiles reference it, never carry it. */
  saveDiscoveryEndpoint = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.discovery.saveCandidate({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        providerClass: body.providerClass,
        serviceAddress: body.serviceAddress,
        serviceIdentity: body.serviceIdentity,
        models: body.models,
        source: body.source,
      });
    });
  };

  // PORCH-164: LLM Settings endpoint management — thin transport over the
  // same endpoint vertical (the confirm write path of record for adds; the
  // service carries the probe verdicts, the unreachable save, the secret-ref
  // law, and the removal guardrail).
  /** GET /endpoints — every endpoint of record with its live state (admin projection; addresses never render past this surface). */
  listEndpoints = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.discovery.listEndpointsLive({ actorDid: did, isAdmin: await this.assignments.resolvesAdmin(did) });
    });
  };

  /** POST /endpoints — the admin adds an endpoint: the discovery-confirmed or manually typed address; the save re-probes and the verdict rides the row; an optional credential lands as a secret ref. */
  addEndpoint = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.discovery.saveCandidate({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        providerClass: body.providerClass,
        serviceAddress: body.serviceAddress,
        serviceIdentity: body.serviceIdentity,
        models: body.models,
        source: body.source,
        credential: body.credential,
      });
    });
  };

  /** PUT /endpoints/:endpointId — the admin edits an endpoint of record; the edit re-probes and lands an audit row. */
  updateEndpoint = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.discovery.updateEndpoint({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        endpointId: req.params?.endpointId,
        name: body.name,
        serviceAddress: body.serviceAddress,
        models: body.models,
        credential: body.credential,
      });
    });
  };

  /** DELETE /endpoints/:endpointId — the removal guardrail: refuses while profiles reference the endpoint (naming them), otherwise deletes clean, audited. */
  removeEndpoint = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.discovery.removeEndpoint({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        endpointId: req.params?.endpointId,
      });
    });
  };

  /** POST /agents — the hub admin creates a member's agent with the member-chosen name (one per member). */
  createMemberAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.agents.create({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        name: body.name,
        forMemberId: body.memberId ?? null,
      });
    });
  };

  /** GET /provenance?memberId= — the admin-visible provenance trail. */
  provenanceList = async (req, res) => {
    return delegate(res, async () => {
      await this.#requireAdmin(req);
      const memberId = req.query?.memberId;
      if (typeof memberId !== "string" || !memberId) {
        return { rows: [], total: 0 };
      }
      return this.provenance.forMember({ memberId, limit: Number(req.query?.limit ?? 50), offset: Number(req.query?.offset ?? 0) });
    });
  };

  /** GET /roster — owner projection: member names, agent names, profile state, migration state. */
  rosterList = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      // PORCH-211 (pair 9, privacy): no owner read path exists for a
      // member's own user profile — an owner read attempt through the
      // roster surface refuses plainly (the MemberAgentService's refusal
      // of record); the roster projection carries no profile field of its
      // own either way.
      const requested = typeof req.query?.include === "string" ? req.query.include : (typeof req.query?.fields === "string" ? req.query.fields : null);
      // PORCH-210 (pair 8, privacy): no owner read path exists for a
      // member's agent personality profile either — an owner read attempt
      // through the roster surface refuses plainly (the refusal of record).
      const fields = new Set((requested ?? "").split(",").map((field) => field.trim().toLowerCase()));
      if (fields.has("profile")) {
        throw this.agents.ownerProfileRefusal();
      }
      if (fields.has("personality")) {
        throw this.agents.ownerPersonalityRefusal();
      }
      // PORCH-280 (pair 15, privacy): no owner read path exists for a
      // member's context content either — an owner read attempt through
      // the roster surface refuses plainly (the refusal of record).
      if (fields.has("context") || fields.has("conversations")) {
        throw this.agents.ownerContextContentRefusal();
      }
      return this.roster.list({ actorDid: did, isAdmin: await this.assignments.resolvesAdmin(did) });
    });
  };

  /** PUT /roster/:memberId/name — owner rename over the MemberAgent entity. */
  renameRosterAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.agents.renameForMember({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        memberId: req.params?.memberId,
        name: this.#body(req).name,
      });
    });
  };

  /**
   * PORCH-280 (pair 15): PUT /roster/:memberId/context-budget — the
   * owner's per-member context budget write. The route accepts and
   * writes the budget number ONLY: no read of the member's assembled
   * prompt, conversation, or any context content ever exists on any
   * owner path (the read refusal is ownerContextContentRefusal's, and
   * the roster's include=context demand rides it too). The write
   * applies from the member's next turn with no restart (the
   * composition reads the entity of record live per turn).
   */
  setMemberContextBudget = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.agents.setContextBudget({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        memberId: req.params?.memberId,
        budget: this.#body(req).budget,
      });
    });
  };

  /**
   * PORCH-283 (pair 15, December 2026): PUT
   * /roster/:memberId/context-allotments — the owner's per-part caps
   * table write. Same owner-scoped class as the budget write: the route
   * accepts and writes allotment numbers ONLY — no read of the member's
   * assembled prompt, conversation, or any context content ever exists
   * on any owner path. The write applies from the profile's next turn
   * with no restart.
   */
  setMemberContextAllotments = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.agents.setContextAllotments({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        memberId: req.params?.memberId,
        allotments: this.#body(req).allotments,
      });
    });
  };

  /** GET /roster/:memberId/migrations/:id — PORCH-258: the migration view's owner-scoped read seam. */
  migrationView = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const memberId = req.params?.memberId;
      const read = await this.migration.rowsForMember({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        memberId,
        id: req.params?.id,
      });
      // The member label resolves hub-side (the roster read law: names,
      // never DIDs rendered as names).
      return { ...read, memberName: await this.roster.memberNameFor({ memberId }) };
    });
  };

  /** POST /roster/:memberId/migrate — owner binary zip upload into the existing migration service. */
  migrateRosterAgent = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      const binaryUpload = Buffer.isBuffer(req.body) ? req.body : null;
      const fileName = String(req.get?.("x-workspace-file-name") ?? body.fileName ?? "workspace.zip").slice(0, 255);
      return this.migration.importWorkspace({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        memberId: req.params?.memberId,
        workspaceZip: binaryUpload ?? body.workspaceZip ?? body.zip ?? null,
        fileName,
      });
    });
  };

  /** POST /migrations — the admin's explicit per-member import of the one-time export artifact (PORCH-151). */
  importMember = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const artifact = this.#body(req).export ?? (this.#body(req).format ? this.#body(req) : null);
      return this.migration.importOne({ actorDid: did, isAdmin: await this.assignments.resolvesAdmin(did), export: artifact });
    });
  };

  /** GET /migrations?memberId= — the per-member migration state; without memberId, the full migration list. */
  migrationStatus = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const isAdmin = await this.assignments.resolvesAdmin(did);
      const memberId = req.query?.memberId;
      if (typeof memberId === "string" && memberId) {
        return this.migration.statusFor({ actorDid: did, isAdmin, memberId });
      }
      return this.migration.list({
        actorDid: did,
        isAdmin,
        limit: Number(req.query?.limit ?? 50),
        offset: Number(req.query?.offset ?? 0),
      });
    });
  };

  /** POST /families/:familyId/members/:memberId/permitted-profiles — the parent narrows (the family organizer's one write surface of record). */
  parentalSet = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.assignments.parentalSet({
        actorDid: did,
        familyId: req.params?.familyId,
        memberId: req.params?.memberId,
        profileIds: body.profileIds,
      });
    });
  };

  /** GET /families/:familyId/members/:memberId/permitted-profiles — the narrowing as the organizer renders it. */
  parentalGet = async (req, res) => {
    return delegate(res, async () => {
      await this.#actor(req);
      return this.assignments.narrowingView(req.params?.memberId);
    });
  };

  /** GET /tool-gates — the owner's tool surface: every family's gate of record with its capability line, dependency state, recent activity, and the provisioning-run status (PORCH-189 + PORCH-200). */
  listToolGates = async (req, res) => {
    return delegate(res, async () => {
      await this.#requireAdmin(req, "Only the hub admin can see the owner tool surface.");
      return { ...(await this.toolGates.surface()), provision: this.toolProvision?.status() ?? null };
    });
  };

  /** PUT /tool-gates/:toolKey — the owner flips one tool family's gate; the flip applies on the next resolve (no restart) and lands its audited row. */
  setToolGate = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.toolGates.set({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        toolKey: req.params?.toolKey,
        enabled: this.#body(req).enabled,
      });
    });
  };

  /** POST /tool-gates/provision — the owner provisions one tool dependency: the hub's own runtime-setup provisioning functions, one run per hub, audited, live manifest flip (PORCH-200). Returns the acceptance; the run settles in the background (the surface's poll reads family states + run status). */
  provisionToolDependency = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#requireAdmin(req, "Only the hub admin can provision tool dependencies.");
      const accepted = this.toolProvision.run({ actorDid: did, dependency: this.#body(req).dependency });
      return { accepted: true, ...accepted };
    });
  };

  // ─────────────── PORCH-190/252 → PORCH-274: the owner's workspace governance ───────────────

  // PORCH-274 (the merged per-member governance roster): the workspace
  // governance READ retires here — the roster projection (RosterService)
  // carries the merged governance columns and is the one per-member
  // governance surface of record. The WRITE seams stay: the quota write
  // rides the workspace storage seam's owner quota path and the grant
  // flip rides the grant-document path, both unchanged below — the
  // roster's row controls call exactly these, no second control path.

  /** PUT /workspace-governance/:memberId/local-network {granted} — PORCH-252: the owner grants (or revokes) one member's local network access; the flip writes the member-keyed grant document, lands an owner-attributed audit row (resolved display names, never a DID), and applies live from the member's next agent call with no restart. Admin-gated, audited. */
  setLocalNetworkGrant = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      if (!this.networkGrants) {
        const error = new Error("Local network access governance is not wired on this hub yet.");
        error.code = "E_GRANT_UNCONFIGURED";
        throw error;
      }
      if (!(await this.assignments.resolvesAdmin(did))) {
        const error = new Error("Only the hub's owner manages member local network access.");
        error.code = "E_NOT_PERMITTED";
        throw error;
      }
      return this.networkGrants.set({
        actorDid: did,
        memberId: req.params?.memberId,
        granted: this.#body(req).granted,
      });
    });
  };

  /** PUT /workspace-governance/:memberId/quota {quotaBytes} — the owner sets (or clears, with null) one member's storage quota. Exceeding writes refuse with the quota's plain language at write time, never at sweep time. Admin-gated, audited. */
  setWorkspaceQuota = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      if (!this.workspace) {
        const error = new Error("Workspace governance is not wired on this hub yet.");
        error.code = "E_WORKSPACE_UNCONFIGURED";
        throw error;
      }
      if (!(await this.assignments.resolvesAdmin(did))) {
        const error = new Error("Only the hub's owner administers member workspace quotas.");
        error.code = "E_NOT_PERMITTED";
        throw error;
      }
      return this.workspace.setQuota({
        memberId: req.params?.memberId,
        quotaBytes: this.#body(req).quotaBytes,
        adminId: did,
      });
    });
  };

  /** PUT /lux {enabled} — PORCH-306: the owner's global Lux & AI Settings flip; admin-gated, audited, live from the next composed read. */
  setLuxGlobal = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      if (!this.lux) {
        const error = new Error("Lux enablement is not wired on this hub yet.");
        error.code = "E_STORE_NOT_CONFIGURED";
        throw error;
      }
      return this.lux.setGlobal({ actorDid: did, enabled: this.#body(req).enabled });
    });
  };

  /** PUT /lux/:memberId {enabled} — PORCH-306: the owner's per-members Lux flip from the merged governance roster row; admin-gated, audited, exactly that member's surfaces open or close live. */
  setLuxMember = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      if (!this.lux) {
        const error = new Error("Lux enablement is not wired on this hub yet.");
        error.code = "E_STORE_NOT_CONFIGURED";
        throw error;
      }
      return this.lux.setForMember({ actorDid: did, memberId: req.params?.memberId, enabled: this.#body(req).enabled });
    });
  };

  // ─────────────── PORCH-305: the Big-3 connected providers ───────────────
  // Thin transport only: the service carries the admin gate, the flows, the
  // flags, the removal guardrail, and every audit row.

  /** GET /connected-providers — the admin's honest connection list (state, reason, flags, endpoint name/models; zero token strings). */
  connectedProviderList = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.connectedProviders.list({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
      });
    });
  };

  /** POST /connected-providers/:provider/connect — the connect write: {authorizeUrl} back (plus the plain-language redirect constraint of record), the callback completes through the resolved origin. Anthropic and xAI start no flow — hidden per ruling (PORCH-311), the write refuses audited. */
  connectedProviderConnect = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      const body = this.#body(req);
      return this.connectedProviders.connect({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        provider: req.params?.provider,
        clientId: body.clientId ?? null,
      });
    });
  };

  /** DELETE /connected-providers/:provider — the guarded removal: refuses while any profile's primary or backup entries reference the endpoint (naming them), otherwise deletes clean, audited. */
  connectedProviderRemove = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.connectedProviders.remove({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        provider: req.params?.provider,
      });
    });
  };

  /** POST /connected-providers/:provider/rediscover — PORCH-326: the explicit re-run of the connected provider's model discovery (the retry affordance behind the endpoint row's named state). Thin transport: the service owns the listing call, the endpoint stamp, and the audit row; the refusals render verbatim. */
  connectedProviderRediscover = async (req, res) => {
    return delegate(res, async () => {
      const did = await this.#actor(req);
      return this.connectedProviders.rediscoverModels({
        actorDid: did,
        isAdmin: await this.assignments.resolvesAdmin(did),
        provider: req.params?.provider,
      });
    });
  };

  /** GET /connected-providers/:provider/callback — PORCH-311: the hosted-origin callback of record. The owner's browser lands the provider's redirect at the hub's own served origin; the state token matches the pending flow and complete() validates the presented origin against the one the flow minted. No session gate: the flow carries its own actor. The browser gets the hub's branded completion page (PORCH-325) in plain family language — never transport JSON, never a hub-internal detail. */
  connectedProviderCallback = async (req, res) => {
    const query = req.query ?? {};
    // The presented origin of record, resolved the way a front-tunnel proxy
    // presents it (forwarded headers first, the direct request otherwise).
    const host = req.get?.("x-forwarded-host") ?? req.get?.("host") ?? null;
    const proto = req.get?.("x-forwarded-proto") ?? req.protocol ?? "http";
    const origin = typeof host === "string" && host.length > 0 ? `${proto}://${host}` : null;
    let page;
    try {
      const outcome = await this.connectedProviders.complete({
        code: typeof query.code === "string" ? query.code : null,
        error: typeof query.error === "string" ? query.error : null,
        state: typeof query.state === "string" ? query.state : null,
        origin,
      });
      page = connectedProviderCallbackPage({
        connected: Boolean(outcome && typeof outcome === "object" && "provider" in outcome),
        label: outcome?.provider ? connectedProviderLabel(outcome.provider) : null,
      });
    } catch (error) {
      // The hub-side audit row already speaks the refusal; the page stays
      // plain. Only the typed E_VALIDATION refusal's own family language
      // renders as the body's detail line (the never-silent class) —
      // anything else renders the generic refusal copy, never internals.
      page = connectedProviderCallbackPage({
        connected: false,
        detail: error?.code === "E_VALIDATION" && typeof error.message === "string" && error.message.trim().length > 0 ? error.message : null,
      });
    }
    res.status(200).set("cache-control", "no-store").set("content-type", "text/html; charset=utf-8").send(page);
  };

  #body(req) {
    return typeof req.body === "object" && req.body !== null ? req.body : {};
  }
}
