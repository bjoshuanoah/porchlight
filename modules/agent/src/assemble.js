import { ProfileService } from "./services/profiles.service.js";
import { AssignmentService } from "./services/assignments.service.js";
import { ResolutionService } from "./services/resolution.service.js";
import { ProvenanceService } from "./services/provenance.service.js";
import { MigrationService } from "./services/migration.service.js";
import { createMemberKvBackend } from "./services/member-kv-backend.js";
import { InferenceDiscoveryService } from "./services/discovery.service.js";
import { RosterService } from "./services/roster.service.js";
import { MemberAgentService } from "./services/agents.service.js";
import { AgentAuditService } from "./services/audit.service.js";
import { GovernanceController } from "./controllers/governance.controller.js";
import { MemberController } from "./controllers/member.controller.js";
import { createAgentRouter, createWorkspaceServingRouter } from "./routes.js";
import { createProfileInferenceProvider, AGENT_TYPE_HOUSEHOLD_MEMBER } from "./inference/profile-provider.js";
import { createHubInferenceProviders } from "./inference/providers.js";
// PORCH-305, the December 2026 rework of record, Brian: the Big-3 connected
// providers — the service of record over `connected_providers` plus the
// per-class transport.
import { ConnectedProvidersService } from "./services/connected-providers.service.js";
import { LuxService } from "./services/lux.service.js";
import { createConnectedOauthProvider } from "./inference/connected-oauth.js";
import { ConversationService } from "./services/conversation.service.js";
import { ContentSafetyPostureService, ContentSafetyGateService } from "./services/content-safety.service.js";
import { HouseholdContextService } from "./services/household.service.js";
import { MemberMemoryService } from "./services/memory.service.js";
// PORCH-280 (pair 15): the member context budget's shared service of record.
import { ContextBudgetService } from "./services/context-budget.service.js";
import { MemberPersonalityService } from "./services/personality.service.js";
import { MemberImportantInfoService } from "./services/important-info.service.js";
import { ToolGateService } from "./services/tool-gates.service.js";
import { NetworkGrantsService } from "./services/network-grants.service.js";
import { ToolProvisionService } from "./services/tool-provision.service.js";
import { ManagedEgressService } from "./services/egress.service.js";
import { ToolDelegationService } from "./tools/delegation.service.js";
import { createWorkspaceTools } from "./tools/workspace-tools.js";
import { WorkspaceService } from "./services/workspace.service.js";
import { MemberWorkspaceService } from "./services/workspace-member.service.js";
import { TranscriptionService } from "./services/transcription.service.js";
import { videoFrameRows } from "./services/media-intake.service.js";
import { ReaderService } from "./services/reader.service.js";
import { createWebTools } from "./tools/web-tools.js";
import { PdfCompositionService } from "./services/pdf-composition.service.js";
import { ImageGenerationService } from "./services/image-generation.service.js";
import { createArtifactsTools } from "./tools/artifacts-tools.js";
import { createSocialTools } from "./tools/social-tools.js";
import { createDuckDuckGoSearchProvider } from "./tools/search-providers/duckduckgo.js";
import { fireInstruction } from "@porchlight/jobs";
import { createJobsTools } from "./tools/jobs-tools.js";
import { ToolRegistry, toolContractImplementation } from "@porchlight/agent-runtime";
// PORCH-303: the hub admin agent — Torch. Same runtime, hub-scoped entity.
import { TORCH_AGENT_TYPE, TORCH_MEMBER_ID, TorchService, TorchToolRegistry, createTorchStorageSeam } from "./services/torch.service.js";
import { createTorchHubTools } from "./tools/torch-tools.js";
import { TorchController } from "./controllers/torch.controller.js";
import { createGatedTool } from "./tools/gates.js";
import { createIdentityTools } from "./tools/identity-tools.js";
import { createPersonalityTools } from "./tools/personality-tools.js";
import { createBackboneTools } from "./tools/backbone-tools.js";
// PORCH-222: the projects registry tool family — the agent's self-management
// of the member's projects (create; file/move conversations), the ruled
// additive registry family riding the member projects vertical.
import { createProjectsTools } from "./tools/projects-tools.js";
import { BackboneService } from "./services/backbone.service.js";
// PORCH-212: the member projects service — the member's projects of record
// (create, member-added conversations, the agent's filing seam).
import { MemberProjectsService } from "./services/projects.service.js";
// PORCH-229 (pair 8): the code family — the agent's own Python venv beside
// the workspace, the jailed run machinery, and the registry tool family.
import { CodeFamilyService } from "./services/code-family.service.js";
import { createCodeTools } from "./tools/code-tools.js";
// PORCH-229 (pair 9): the agent-created skills library — the member-keyed
// record family, the audited authoring seam, and the registry tool family.
import { SkillsService } from "./services/skills.service.js";
import { createSkillsTools } from "./tools/skills-tools.js";
import { HeartbeatService } from "./services/heartbeat.service.js";

/**
 * Agent module assembly (PORCH-148). Builds the full route → controller →
 * service → model path from an injected domain store — the same pure-DI
 * shape the other modules assemble with. The agent domain owns every agent
 * collection; identity is referenced only through the injected callbacks
 * (the module imports no identity source — CI-enforced by the boundary
 * check), and the profile-routed inference rides @porchlight/agent-runtime's
 * composition seam 1 exactly.
 *
 * @param {import("@porchlight/shared").StoreLike} store
 * @param {{
 *   verifySession: (token: string | null) => Promise<{ did: string, deviceId?: string } | null>,
 *     The identity-plane access-token verifier (assembled into every module
 *     the same way — the device-bound identity plane is the only auth
 *     surface).
 *   adminFacts?: {
 *     isAdmin: (did: string) => Promise<boolean> | boolean,
 *       The hub-admin fact of record (who defines profiles, assigns them,
 *       and flips availability). Unwired → the admin operations fail closed.
 *   },
  familyFacts?: {
     *     familiesForMember: (did: string) => Promise<Array<{ _id: string, name?: string, parentIdentityRefs: string[], memberIdentityRefs: string[] }>>,
     *       The identity-plane family facts the parental narrowing resolves
     *       against (consumed via identity services, never a model import).
     *   },
   *   memberNames?: (dids: string[]) => Promise<Array<{ did: string, displayName: string | null }>>,
   *     PORCH-169: the identity-plane member-name resolver the profile
   *     removal guardrail renders its plain-language refusals through
   *     (member names, never DIDs). Unwired → refusals fall back to the
   *     agent's member-chosen name or "A family member", never a DID.
   *   memberTimezones?: (dids: string[]) => Promise<Array<{ did: string, timezone: string | null }>>,
   *     PORCH-211 (pair 9): the identity-plane member-timezone resolver —
   *     the member record's controller write is the timezone of record;
   *     the profile's timezone system key and the per-turn composition
   *     resolve it live. Unwired → the row omits (nothing invented).
 *   onProfileChange?: (event: object) => void,
 *     The live-apply change seam: every profile/assignment/narrowing write
 *     publishes here (the wiring onto the hub's realtime transport rides
 *     the consuming surface). Live-apply itself is inherent — inference
 *     re-resolves the profile on every call, no restart.
 *   agentTypeFor?: (memberId: string) => string | Promise<string>,
 *     The member's agent type resolver; default AGENT_TYPE_HOUSEHOLD_MEMBER.
 *   migrationBackend?: import("@porchlight/agent-runtime").KeyValueBackend,
 *     PORCH-151: an optional optimized per-member storage seam for
 *     migration imports. When absent, PORCH-187 auto-provisions the same
 *     member_kv store through the injected domain store; no CLI setup is
 *     required and the import remains durable and member-keyed.
 *   discoverySeam?: {
 *     discoverServices?: (timeoutMs: number) => Promise<Array<{providerClass, serviceAddress, serviceIdentity, models}>>,
 *     probeService?: (endpoint: object, timeoutMs: number) => Promise<{status: "alive"|"unreachable", models: string[], reason: string|null}>,
 *     timeoutMs?: number,
 *   },
  *   memberRoster?: () => Promise<Array<{ memberId?: string, did?: string, memberName?: string, displayName?: string, name?: string }>>,
  *     Owner roster identity projection; identity is consumed through this
  *     callback and never imported as a model.
 *     PORCH-162: the injectable scan seam behind inference-service discovery
 *     (defaults probe the deployment host's well-known inference ports; the
 *     native runtime rides this hub's own runtime).
 *   homeSurface?: import("./tools/home-tools.js").HomeToolSurface,
 *     PORCH-149: the home module's session-free actor seams (its
 *     `toolSurface`). Present → the module builds the MCP-for-the-home tool
 *     registry over them — the agent runtime library's tool-execution seam
 *     (composition seam 2) with the delegation law enforced hub-side — and
 *     returns `toolRegistry`, `delegationService`, and `authorityResolver`
 *     for the runtime wiring. Absent → no registry is built (the profiles
 *     machinery stands alone).
 *   memberBackend?: import("@porchlight/agent-runtime").KeyValueBackend,
 *     PORCH-165: the per-member storage seam behind the conversation (the
 *     SAME stream a migration import writes over). Absent → the conversation
 *     fails closed with the named E_STORE_NOT_CONFIGURED state on every
 *     surface/send — never a fake in-memory history.
 *   conversationEmit?: (memberId: string, event: object) => void,
 *     PORCH-165: the conversation fan-out seam (the hub's channel
 *     registry); the module emits the closed conversation event vocabulary
 *     to it and nothing else. Default no-op.
 *   workspaceEmit?: (memberId: string, event: object) => void,
 *     PORCH-202: the workspace fan-out seam (the hub's workspace channel
 *     registry); the module emits the closed workspace change vocabulary
 *     (one envelope per jailed write/delete) and nothing else. Default
 *     no-op.
 *   migrationEmit?: (actorDid: string, event: object) => void,
 *     PORCH-264: the migration's own stage-report seam (the hub's roster
 *     channel registry — the wizard family's channel). The FIRST argument
 *     is the ACTOR's did (the owner wizard's routing key); the subject
 *     member rides the envelope's memberId. The module emits the closed
 *     migration.stage vocabulary (one envelope per real stage transition)
 *     and nothing else. Default no-op (the import reports nothing).
 *   inferenceProviders?: { [providerClass: string]: import("@porchlight/agent-runtime").InferenceProvider },
 *     PORCH-165: per-class provider implementations overriding the hub's
 *     network providers (tests, or a hub that routes a class elsewhere).
 *     Absent → the hub builds createHubInferenceProviders over the
 *     inference_endpoints collection of record.
 *   connectedProvidersSeam?: {
 *     fetchImpl?: typeof fetch,
 *     listener?: (opts: { ports: number[], path: string, onCallback: (query: object) => void }) =>
 *       Promise<{ port: number, close: () => void }>,
 *   },
 *     PORCH-305: the Big-3 connected providers' transport seam — the OAuth
 *     fetch and the loopback callback listener ride the hub's own transport
 *     layer (the agent module imports no socket transport, boundary law
 *     PORCH-189). Absent → the connect write refuses plainly (fail closed)
 *     while complete({code, state}) stays testable through the injected
 *     exchange seam.
 *   onConnectedChange?: (event: object) => void,
 *     PORCH-329: the connect completion's event seam — the hub's existing
 *     event channel (the roster channel registry's fan-out). The module
 *     emits the ONE member-safe `connected-provider.completed` envelope
 *     after a successful exchange lands (the connection, the provider, and
 *     the row fields the surface renders; never a token or secret) and
 *     nothing else. Default no-op (the surface learns through the
 *     re-check affordance exactly as before).
 *   log?: (memberId: string, line: string) => void | null,
 *     The member-tagged log sink the profile router rides. Zero telemetry
 *     default (null).
 *   agentLoopCap?: number | ((memberId: string) => Promise<number> | number) | null,
 *     PORCH-181: the member agent loop's tool-call cap (default 50 at the
 *     runtime loop); a per-member resolver or fixed number rides this when
 *     the hub sets one [assumed: admin-set].
 *   workspaceRoot?: string | null,
 *     PORCH-190: the hub-configurable workspace root of record — the
 *     workspace's OWN storage configuration (independent of the media
 *     root and NVR storage). Absent → every workspace surface fails
 *     closed with the named E_WORKSPACE_UNCONFIGURED state.
 *   imagesFetch?: typeof fetch,
 *     PORCH-192: the image family's endpoint transport seam (tests inject;
 *     the hub's own transport reaches the deployment's own endpoint).
 *     Absent → the ambient fetch of record.
 *   pdfLaunch?: () => Promise<object>,
 *     PORCH-192: the PDF compositor's engine launch seam (tests inject
 *     their own browser seam). Absent → the provisioned playwright-core
 *     binary of record.
 *   toolDepsRoot?: string | null,
 *     PORCH-191: the hub state root the tooldeps manifest of record loads
 *     from — the reader's engine state (a missing root refuses the reader's
 *     calls plainly; the owner gate surface already renders the
 *     dependency-down state beside the family).
 *   provisionToolDependency?: (dependency: string) => Promise<{ state: string, reason?: string | null, path?: string | null, at?: string }>,
 *     PORCH-200: the hub's runtime-setup provisioning seam of record (the
 *     shared ensureToolDependency — the SAME functions `porchlight setup`
 *     runs). Present → the owner Tools surface carries the provision
 *     trigger (one run per hub; audit rows; live manifest flips). Absent →
 *     the trigger refuses with the named E_PROVISION_UNAVAILABLE state.
 *   now?: () => string,
 * }} [options]
 */
export function assembleAgentModule(store, options = {}) {
  const now = options.now ?? (() => new Date().toISOString());
  const collection = store.collection.bind(store);
  const inferenceProfiles = collection("inference_profiles");
  const profileAssignments = collection("profile_assignments");
  const memberProfilePermissive = collection("member_profile_permissive");
  const inferenceProvenance = collection("inference_provenance");
  const agentAudit = collection("agent_audit");
  // PORCH-162: the disclosed inference endpoints (discovery/advanced) and the
  // per-member agent entities (the member-chosen names).
  const inferenceEndpoints = collection("inference_endpoints");
  const memberAgents = collection("member_agents");
  // PORCH-164 amendment (Nov 29 user report: a dead secref made credentialed
  // endpoints lie — probe reachable, inference 401): the hub's credential
  // store of record. Endpoint rows keep only the `secref_…` reference; the
  // text lives HERE, rides the probe and the Authorization header, and
  // renders nowhere (member surfaces never touch this collection).
  const inferenceSecrets = collection("inference_secrets");
  // PORCH-305, the December 2026 rework of record, Brian: the Big-3
  // connected providers — one row per provider (openai/anthropic/xai);
  // token refs only, tokens themselves live in inference_secrets.
  const connectedProviders = collection("connected_providers");
  // PORCH-205 (pair 10): the backbone's one collection family of record —
  // todos and goals on the member agent; no new indexes beyond
  // memberId+agentId+status (the reads lead with that triple).
  const backboneTodos = collection("agent_todos");
  const backboneGoals = collection("agent_goals");
  // PORCH-212: the member projects of record — one document per project,
  // conversation membership riding the sessions model by real session ids.
  const memberProjects = collection("member_projects");
  // PORCH-229 (pair 9): the agent's own skill library — one member-keyed
  // document family (the backbone storage law), never a parallel store.
  const agentSkills = collection("agent_skills");

  const audit = new AgentAuditService(agentAudit, now);
  // PORCH-189: the owner tool gates (one ToolGate document per family) and
  // the single managed egress path — the platform layer every generic tool
  // family composes with. Gates decide existence (a disabled family never
  // declares, a direct call refuses plainly, flips apply on the next
  // resolve with an audited row and no restart); egress carries the path
  // law for every egress-class call (internal-range guards, ceilings,
  // hub-local audit rows — never telemetry).
  const toolGates = new ToolGateService(collection("tool_gates"), audit, {
    isAdmin: options.adminFacts?.isAdmin ?? null,
    dependencies: typeof options.toolDependencies === "function" ? options.toolDependencies : null,
    // PORCH-200: recent-activity actors resolve to display names at the
    // surface seam (member names, never DIDs) through the same
    // identity-plane resolver every other identity read rides.
    names: typeof options.memberNames === "function" ? options.memberNames : null,
  }, now);
  // PORCH-252 (PORCH-I-013 PRD 1 + TS 1): the per-member local-network
  // grants of record — one member-keyed document in the owner-governance
  // family, read LIVE by the egress guard and the code family's confinement
  // at call time (a flip applies with no restart), every flip landed as an
  // owner-attributed audit row with resolved display names.
  const networkGrants = new NetworkGrantsService(collection("agent_network_grants"), audit, {
    isAdmin: options.adminFacts?.isAdmin ?? null,
    names: typeof options.memberNames === "function" ? options.memberNames : null,
  }, now);
  // PORCH-306 (pair 5): the Lux enablement service of record — the owner
  // global toggle hub doc + one member-keyed doc per member (owner toggle
  // + member self-toggle on one family), the ONE composed availability
  // predicate evaluated live at every gated seam (no cache outlives a
  // write), and every flip/refusal audited. The hub's roster-event seam
  // re-renders the owner surfaces live (no polling).
  const lux = new LuxService(collection("agent_lux"), audit, {
    isAdmin: options.adminFacts?.isAdmin ?? null,
    names: typeof options.memberNames === "function" ? options.memberNames : null,
    emit: typeof options.onLuxChange === "function" ? options.onLuxChange : null,
  }, now);
  // PORCH-200: the owner Tools surface's provisioning trigger — the ONE
  // wiring surface over the hub's own runtime-setup provisioning functions
  // (single-flight, audited). No seam wired → the trigger refuses with the
  // named E_PROVISION_UNAVAILABLE state; `porchlight setup` stays the CLI
  // entrance to the same functions.
  const toolProvision = new ToolProvisionService({
    provision: typeof options.provisionToolDependency === "function" ? options.provisionToolDependency : null,
    audit,
    now,
    // PORCH-214 ac-9: the settled run record names the manifest of record's
    // still-failed rows — the same state root the reader/engine state reads.
    manifestRoot: typeof options.toolDepsRoot === "string" && options.toolDepsRoot.length > 0 ? options.toolDepsRoot : null,
  });
  const egress = new ManagedEgressService({
    audit,
    selfOrigins: Array.isArray(options.egressSelfOrigins) ? options.egressSelfOrigins : [],
    // PORCH-252: the internal-range guard consults the acting member's
    // local-network grant (read live, no restart) before admitting or
    // refusing a private-range target.
    grants: (memberId) => networkGrants.grantedFor(memberId),
    ...(options.egressTimeoutMs != null ? { timeoutMs: options.egressTimeoutMs } : {}),
    ...(options.egressMaxBytes != null ? { maxBytes: options.egressMaxBytes } : {}),
    ...(options.egressFetch ? { fetch: options.egressFetch } : {}),
    ...(options.egressResolve ? { resolve: options.egressResolve } : {}),
    now,
  });
  // PORCH-191: the web-access family's seams of record — the free search
  // provider (DuckDuckGo, the build-time pick behind the runtime's swappable
  // WebSearchProvider interface: no key, no account, no cost anywhere), the
  // page reader (the provisioned engine loaded over the egress sanction),
  // and the three contract tools composed over both — every outbound call
  // rides the one managed egress path, never a tool's own transport.
  const webReader = new ReaderService({
    egress,
    toolDepsRoot: typeof options.toolDepsRoot === "string" && options.toolDepsRoot.length > 0 ? options.toolDepsRoot : null,
    // The engine launch seam (the hub's runtime-install closure is the
    // default; tests inject their own through the same public options).
    ...(options.readerLaunch ? { launch: options.readerLaunch } : {}),
  });
  const webTools = createWebTools({ egress, reader: webReader, searchProvider: createDuckDuckGoSearchProvider({ egress }) });
  // PORCH-192: the composed-artifacts family's seams of record — the PDF
  // compositor (the native text/markdown renderer in-process; rich layouts
  // through the ONE provisioned engine's print-to-PDF path) and the image
  // generation path (the profile-routed inference machinery — the same
  // resolution chain the conversation rides; the inference seam rides the
  // assembly's profile router — the thunk resolves it after the assembly
  // finishes building it, never a parallel path).
  const pdfCompositor = new PdfCompositionService({
    toolDepsRoot: typeof options.toolDepsRoot === "string" && options.toolDepsRoot.length > 0 ? options.toolDepsRoot : null,
    ...(options.pdfLaunch ? { launch: options.pdfLaunch } : {}),
  });
  const publishChange = typeof options.onProfileChange === "function" ? options.onProfileChange : null;
  // PORCH-162: the per-member agent entity — the real naming/creation flow.
  // (Constructed ahead of the profile service: the removal guardrail reads
  // the member-chosen agent names for its plain-language refusals.)
  // PORCH-184: a rename fans the member-scoped `agent.renamed` envelope
  // through the same emit seam the conversation uses.
  const agents = new MemberAgentService(memberAgents, audit, now, options.conversationEmit
    ? (memberId, projection) => options.conversationEmit(memberId, { type: "agent.renamed", agent: projection })
    : null,
  // PORCH-211 (pair 9, the KVP conversion carrier): the identity-plane
  // seams of record — the profile view's system keys (name, timezone)
  // resolve read-only from the user's settings of record through the same
  // injected callbacks every other identity read rides.
  {
    memberNames: typeof options.memberNames === "function" ? options.memberNames : null,
    memberTimezones: typeof options.memberTimezones === "function" ? options.memberTimezones : null,
  });
  // PORCH-205 (pair 10): the todo/goal backbone — the agent module's own
  // record family (todos + goals), every mutation audited under the
  // delegation law.
  const backbone = new BackboneService(backboneTodos, backboneGoals, audit, agents, now);
  // PORCH-229 (pair 9): the agent's own skill library — the member-keyed
  // record family the composition's skills header block and the audited
  // manage_skills seam ride; skills are records, never tool executions.
  const skills = new SkillsService(agentSkills, audit, agents, now);
  const profiles = new ProfileService(inferenceProfiles, audit, {
    publishChange,
    // PORCH-305: the endpoint store of record — every provider/model/
    // endpoint backup entry resolves against one endpoint record here at
    // write time (entries are independently resolvable; fail closed when
    // the store is unreachable).
    endpoints: inferenceEndpoints,
    // PORCH-169: the removal guardrail's reference stores — the assignment
    // rows, the parental narrowing rows, the agent entities, and the
    // identity-plane member-name seam (refusals name members, never DIDs).
    removal: {
      assignments: profileAssignments,
      permissive: memberProfilePermissive,
      agents,
      memberNames: typeof options.memberNames === "function" ? options.memberNames : null,
    },
  }, now);
  // PORCH-305, the December 2026 rework of record, Brian: the Big-3
  // connected providers' service of record — connect flows (xAI flagged,
  // never a flow), token refs, the refresh/revocation machinery, the
  // guarded removal. The seam (listener + fetch) rides `options`
  // connectedProvidersSeam so tests drive the exchange through
  // complete({code, state}) without any real network.
  const connectedProvidersService = new ConnectedProvidersService(connectedProviders, audit, {
    endpoints: inferenceEndpoints,
    secrets: inferenceSecrets,
    profiles: inferenceProfiles,
    // PORCH-329: the connect completion's member-safe envelope rides the
    // hub's existing event channel (the roster channel registry's
    // fan-out) — every open connect surface re-renders the row live, no
    // refresh, no polling. A test seam that carries its own `emit`
    // overrides (the spread stays last, the standing order).
    emit: typeof options.onConnectedChange === "function" ? options.onConnectedChange : null,
    ...(options.connectedProvidersSeam ?? {}),
  }, now);
  const isAdmin = options.adminFacts?.isAdmin ?? (() => false);
  const assignments = new AssignmentService(
    profileAssignments,
    memberProfilePermissive,
    profiles,
    audit,
    {
      isAdmin,
      familiesForMember: options.familyFacts?.familiesForMember ?? null,
      // PORCH-318: the from→to audit rows' resolved names ride the SAME
      // identity-plane seam every other service resolves names through.
      memberNames: typeof options.memberNames === "function" ? options.memberNames : null,
      publishChange,
    },
    now,
  );
  const resolution = new ResolutionService(profileAssignments, memberProfilePermissive, profiles, isAdmin, now);
  const provenance = new ProvenanceService(inferenceProvenance, now);
  const agentTypeFor = options.agentTypeFor ?? null;

  // PORCH-162: inference service discovery — the scan the discovery-led
  // create-profile flow rides; the scan seam (probes) is injectable and the
  // defaults probe the deployment host's well-known inference ports. Every
  // scan lands an audit row; a disclosed endpoint that stops answering scans
  // out with the named unreachable state (never silent). PORCH-164: the
  // profile collection rides in for the removal guardrail — a referenced
  // endpoint delete refuses, never cascades.
  const discovery = new InferenceDiscoveryService(inferenceEndpoints, audit, options.discoverySeam ?? {}, now, inferenceProfiles, inferenceSecrets);

  // PORCH-190: the workspace storage seam of record — the member's
  // agent-managed sandboxed file store. Its own storage configuration
  // (options.workspaceRoot) rides every surface below: the tools' jailed
  // write path, the intake landing, the migration's file material, and
  // the member browser's read-time mirror.
  const workspace = new WorkspaceService({
    root: options.workspaceRoot ?? null,
    quotas: collection("agent_workspace_quotas"),
    audit,
    // PORCH-202: the workspace live-update fan-out (the drawer's no-refresh
    // law) — one change envelope per jailed write/delete; default no-op.
    emit: options.workspaceEmit ?? null,
    now,
  });

  // PORCH-229 (pair 8): the code family's hub machinery — the per-member
  // venv under the hub's machinery paths (never inside the workspace
  // store), the jailed run through the pair-2 workspace seam, the ceilings
  // and environment sweep, pip's managed-egress legs, and the per-run
  // audit rows. Scripts resolve ONLY at the workspace seam and the run
  // refuses fail-closed where no confinement mechanism exists.
  const codeFamily = new CodeFamilyService({
    workspace,
    egress,
    audit,
    agents,
    toolDepsRoot: typeof options.toolDepsRoot === "string" && options.toolDepsRoot.length > 0 ? options.toolDepsRoot : null,
    // PORCH-252: the outbound confinement composes with the same grant
    // document the egress guard rides (read live per run; pip unaffected).
    localNetworkGrant: (memberId) => networkGrants.grantedFor(memberId),
    now,
    ...(options.log ? { log: options.log } : {}),
  });
  const codeTools = createCodeTools({ code: codeFamily });

  // PORCH-151/PORCH-187: the per-member nanobot-class migration service. The
  // export artifact is the ONLY input surface (one-time artifact, never a
  // bridge, never a coexistence path); the import writes the member's
  // topics/memory/soul/keyset through @porchlight/agent-runtime's own
  // per-member stores. A production boot may inject the optimized Mongo
  // adapter; otherwise the module auto-provisions the same member_kv
  // collection through the domain store, so owners never need CLI setup.
  const migrationBackend = options.migrationBackend ?? createMemberKvBackend(store);
  // PORCH-285: the lazy wire onto the member's own AgentEntity (the
  // conversation runtime's entity of record over the SAME per-member
  // storage seam the import writes) — the keep-in-memory curation pass
  // writes through the runtime's agent curation machinery, never a
  // parallel write path. Late-bound: the conversation service composes a
  // few blocks below (the import runs long after assembly).
  let conversationEntityFor = null;
  const migration = new MigrationService({
    backend: migrationBackend,
    migrations: collection("agent_migrations"),
    audit,
    // PORCH-190: the migration's file material lands through the SAME
    // jailed workspace path (quota-accounted, per-member isolated) —
    // the workspace is the landing home of record.
    workspace,
    // PORCH-211 (pair 9) → PORCH-249 (the migration composition): the
    // persona-of-the-user material lands as the member's PROFILE KEYS
    // through the ONE member profile write path (labeled structure maps
    // to Interests-class keys and customs; prose that maps by no
    // structure lands the About me custom key, never dropped); name and
    // timezone never seed from the workspace.
    agents,
    // PORCH-249 (the migration composition): the skills conversion lands
    // through the library storage seam (ACTIVE), the persona mapping rides
    // the ONE versioned personality save seam (a lazy wire — the
    // conversation runtime builds after this service), and the
    // migration-time analysis pass rides the ONE profile-routed inference
    // seam under the member's assigned profile (lazy wire, zero new
    // credentials).
    skills,
    personality: () => memberPersonality,
    resolution,
    inference: () => profileInferenceSeam,
    // PORCH-285: the curation pass rides the runtime's agent curation
    // machinery through the member's own entity (late-bound below).
    entity: (memberId) => (conversationEntityFor ? conversationEntityFor(memberId) : null),
    // PORCH-267: the crons' conversion rides the ONE shared jobs engine's
    // own creation path — the same assembled surface the job_schedule tool
    // rides, never a parallel job store. Absent → the conversion refuses
    // fail-closed (a one-time import never drops a member's scheduled
    // work; the wizard's phase failure carries the plain reason).
    jobs: options.jobs?.engine ?? null,
    // PORCH-264: the import's own live stage reporting — the migration
    // wizard's phase states ride the hub's roster channel registry through
    // this seam (the migrationEmit option; routing key = the ACTOR's did,
    // the owner wizard's channel; the subject member rides the envelope).
    report: typeof options.migrationEmit === "function" ? options.migrationEmit : null,
    now,
  });
  const roster = new RosterService({
    memberRoster: options.memberRoster,
    agents,
    resolution,
    migration,
    audit,
    // PORCH-274: the merged governance columns ride the verticals' own
    // reads — the roster renders them, the writes stay on the workspace
    // quota path and the grant-document path.
    workspace,
    networkGrants,
    // PORCH-306 (pair 5): the per-member Lux enablement facts compose on
    // the governance rows (the one per-member list of record) beside the
    // owner global state.
    lux,
    // PORCH-333: the effective-profile composition reads the ONE
    // assignments vertical (the type default and the member overrides).
    assignments,
  });

  // PORCH-149: the MCP-for-the-home tool registry. When the home module's
  // actor seams are injected, the registry rides the agent runtime
  // library's tool-execution seam (composition seam 2): the delegation law
  // enforced hub-side — identity + scopes resolved per call, refusals
  // fail-closed, plain language, audited with agent attribution — and the
  // tools executing the home-module services the UI routes resolve to.
  // PORCH-189: the owner tool gates of record compose beside the scopes
  // (gates decide existence, scopes decide reach) and generic families
  // register through registerGatedTool.
  // PORCH-190: the workspace family rides the SAME shared registry and its
  // owner gate with or without a wired home surface.
  // PORCH-192: the image generation path's seam of record — the profile
  // resolution chain (and agent-type narrowing) EXACTLY as the conversation
  // rides it, the endpoint/credential stores of record, and the assembly's
  // own profile-routed inference seam for the model-file-output shape (the
  // thunk resolves the seam after the assembly finishes building it — never
  // a parallel inference path).
  const imageGenerator = new ImageGenerationService({
    resolve: (input) => resolution.resolve({ ...input, agentType: input.agentType ?? (agentTypeFor ? agentTypeFor(input.memberId) : null) }),
    agentTypeFor,
    endpoints: inferenceEndpoints,
    secrets: inferenceSecrets,
    inference: () => profileInferenceSeam,
    ...(options.imagesFetch ? { fetch: options.imagesFetch } : {}),
  });
  const sharedRegistry = new ToolRegistry();
  // PORCH-211 (pair 9, the KVP conversion carrier): the identity tool
  // family — update_my_user_profile (the retitled update_my_description)
  // rides the registry verbatim: always-declared core tooling
  // (identity-adjacent — never owner-gated, never egress-class), declared
  // and executable for every member in every turn, the write audited and
  // the brief in-conversation notice fanned on the conversation emit seam.
  // It registers on the SHARED registry so the same instance stands
  // whether or not a home surface wired the delegation layer (the
  // delegation service composes onto this same registry).
  for (const impl of createIdentityTools({ agents, emit: options.conversationEmit ?? null })) {
    sharedRegistry.register(impl);
  }
  // PORCH-210 (pair 8): the personality profile tool family —
  // update_my_personality rides the registry verbatim: always-declared core
  // tooling (identity-adjacent — never owner-gated, never egress-class), the
  // guided definition flow's confirmation path, every write audited with
  // agent attribution and fanned as the brief in-conversation notice. The
  // profile service is lazily wired (it needs the conversation machinery);
  // a turn's execution resolves it through the getter.
  let memberPersonality = null;
  // PORCH-268 (pair 7): the important-info entries service lazily wired
  // beside the personality service (the conversation runtime builds after
  // this declaration point).
  let memberImportantInfo = null;
  for (const impl of createPersonalityTools({ personality: () => memberPersonality, emit: options.conversationEmit ?? null })) {
    sharedRegistry.register(impl);
  }
  // PORCH-205 (pair 10) / PORCH-257: the backbone tool family — todo_create,
  // todo_list (the id read path of record), todo_update, goal_propose,
  // goal_achieve, goal_abandon ride the registry
  // verbatim (the agent's own records: always-declared core tooling, never
  // owner-gated, never egress-class; every mutation audited with the agent
  // attribution beneath the acting member's identity).
  // PORCH-212: the member projects service is built below the conversation
  // machinery it projects against — the workspace filing seam reaches it
  // lazily (the projects getter below turns non-null once assembled).
  let projectsService = null;
  const projectsGet = () => projectsService;
  for (const impl of createBackboneTools({ backbone })) {
    sharedRegistry.register(impl);
  }
  // PORCH-229 (pair 9): the skills registry tool family — manage_skills
  // (create/update/retire, the audited authoring seam) and skill_load (the
  // on-demand body load into the acting turn). Always-declared core tooling
  // (the profile-family class: member-scoped, audited on writes, never
  // owner-gated; skills are loaded, never executed).
  for (const impl of createSkillsTools({ skills })) {
    sharedRegistry.register(impl);
  }
  // PORCH-222: the projects tool family — project_create and
  // project_move_conversation ride the registry verbatim (the agent's
  // self-management of the member's projects: create a project; file or
  // re-file a conversation between projects, or unfile it). The member's
  // own panel moves ride the SAME audited membership move; the family
  // never mints a conversation (the containment law carries — a foreign
  // conversation id refuses plainly). The service is lazily wired (built
  // below the conversation machinery) — a turn's execution resolves it
  // through the getter.
  for (const impl of createProjectsTools({ projects: projectsGet })) {
    sharedRegistry.register(impl);
  }
  // PORCH-192: the artifacts family's contract implementations over the
  // PDF compositor, the image generation service, and the workspace seam.
  const artifactsTools = createArtifactsTools({ pdf: pdfCompositor, images: imageGenerator, workspace });
  // PORCH-193: the social connector family's implementations over the
  // injected social connector surface (the social module's agentConnector
  // surface — the module's own service verticals under the acting member's
  // perimeter). No surface wired → the family never registers.
  const socialTools = options.socialSurface ? createSocialTools({ social: options.socialSurface, audit }) : null;
  // PORCH-194 → PORCH-201: the scheduled-jobs family's hub machinery — the
  // jobs engine, its audit vertical, and the member job documents all live
  // in the jobs module now (assembled once at the hub and injected here as
  // options.jobs — the full assembled surface { engine, audit, controllers,
  // api }; no second jobs store, no parallel scheduler in the agent store).
  // The owner gate of record ("jobs") still decides the family's existence:
  // the tools register behind it, and the engine's own gate law carries the
  // disabled state. No jobs surface wired → the family never registers and
  // nothing fires (gate-off existence decision, fail closed).
  const jobsTools = createJobsTools({ jobs: options.jobs?.engine ?? null });
  // PORCH-229 (pair 8): the code family's contract implementations under
  // the `code` owner gate (default ON — Brian's ruling of record, Dec 16,
  // 2026; no gate document = the family's enabled default).
  const delegation = options.homeSurface
    ? new ToolDelegationService({ surface: options.homeSurface, audit, now, gates: toolGates, registry: sharedRegistry, workspace, projects: projectsGet, web: webTools, artifacts: artifactsTools, social: socialTools, jobs: jobsTools.length ? jobsTools : null, code: codeTools })
    : null;
  if (!delegation) {
    // No home surface wired: the workspace family still registers through
    // the contract + gate composition (the code-home split's seam).
    for (const impl of createWorkspaceTools({ workspace, projects: projectsGet })) {
      sharedRegistry.register(createGatedTool({ tool: toolContractImplementation(impl), gates: toolGates, audit, family: "workspace" }));
    }
    // PORCH-191: the web family rides the same gate composition — each
    // tool's own contract gateKey (search / fetch / reader) names its gate.
    for (const impl of webTools) {
      sharedRegistry.register(createGatedTool({ tool: toolContractImplementation(impl), gates: toolGates, audit }));
    }
    // PORCH-192: the artifacts family — each tool's own contract gateKey
    // (pdf / image) names its owner gate.
    for (const impl of artifactsTools) {
      sharedRegistry.register(createGatedTool({ tool: toolContractImplementation(impl), gates: toolGates, audit }));
    }
    // PORCH-193: the social connectors — hub-side only (never runtime
    // contracts), under the `social` owner gate with their own declaration
    // verdicts (a member with no social membership is never declared them).
    for (const impl of socialTools ?? []) {
      sharedRegistry.register(createGatedTool({ tool: impl, gates: toolGates, audit }));
    }
    // PORCH-194: the scheduled-jobs family rides the same contract + gate
    // composition — job_schedule under the `jobs` owner gate; management
    // (pause/edit/delete) stays the member's ruled jobs-tab surface, never
    // agent tools.
    for (const impl of jobsTools) {
      sharedRegistry.register(createGatedTool({ tool: toolContractImplementation(impl), gates: toolGates, audit }));
    }
    // PORCH-229 (pair 8): the code family — run_code and install_libraries
    // under the `code` owner gate. Without a home surface the family still
    // registers through the contract + gate composition.
    for (const impl of codeTools) {
      sharedRegistry.register(createGatedTool({ tool: toolContractImplementation(impl), gates: toolGates, audit }));
    }
  }
  const toolRegistry = delegation?.registry ?? sharedRegistry;
  // Composition seam 2: home-scope verdicts resolve through the
  // delegation service; a member whose hub carries no home surface gets
  // member-derived authority with empty scopes (the workspace family
  // reads its member scoping from the storage seam, never from scopes).
  const authorityResolver = (memberId, sessionId = null) => (delegation ? delegation.authorityFor(memberId, sessionId) : ({ memberId, scopes: [], ...(sessionId != null ? { sessionId } : {}) }));

  // PORCH-280 (pair 15): the member context budget service of record —
  // one instance shared by the composition seam (the conversation fit
  // pass and the settle's measurement summary) and the inference seam
  // (the provider payload inspection). One measurement path, no parallel
  // counting anywhere.
  const contextBudget = new ContextBudgetService();

  // PORCH-303: the hub admin agent's type of record — the ONE profile seam
  // resolves Torch's memberId to the hub-admin agent type (the owner
  // assigns its model profile through the same admin assignment surface);
  // every member ride stays exactly as it was.
  const torchAwareAgentTypeFor = (memberId) => (memberId === TORCH_MEMBER_ID ? TORCH_AGENT_TYPE : agentTypeFor ? agentTypeFor(memberId) : null);

  /** The profile-routed inference seam consumer (composition seam 1). */
  const createProfileInference = ({ providers, log = null } = {}) =>
    createProfileInferenceProvider({
      resolve: (input) => resolution.resolve({ ...input, agentType: input.agentType ?? (torchAwareAgentTypeFor ? torchAwareAgentTypeFor(input.memberId) : null) }),
      providers,
      provenance,
      // PORCH-305: the endpoint store of record — the backup walk's
      // fire-time capability filtering reads the entries' endpoint records
      // through it.
      endpoints: inferenceEndpoints,
      // PORCH-305: the backup walk's per-entry enforcement seam — entries
      // carry no profile identity, so no member-selection gate rides the
      // hops; the seam stays the walk's single per-entry verdict path.
      evaluateEntry: (input) => resolution.evaluateFallbackEntry(input),
      agentTypeFor: torchAwareAgentTypeFor,
      log,
      now,
      contextBudget,
      // PORCH-283 (pair 15 amendment): the active-window composition
      // bound's seams — the one store's session rows (through the
      // conversation service's own runtime entity) and the member's live
      // budget/allotments (the entity of record, read per ride — the
      // freshness law). Lazy wires: the conversation service composes a
      // few lines below; the reads run only when a turn asks.
      windowBound: {
        scopeRows: async (memberId, session) => conversationService.memberEntity(memberId).memory.bySession(session),
        budgetFor: async (memberId) => contextBudget.budgetFor(await agents.forMember(memberId)),
        windowAllotmentFor: async (memberId) => {
          const caps = contextBudget.capsFor(await agents.forMember(memberId));
          return typeof caps.window === "number" && caps.window >= 1 ? Math.floor(caps.window) : null;
        },
      },
    });
  // The assembly's ONE profile-routed inference seam of record: the
  // conversation's turns ride it and the image family's model-file-output
  // shape rides the same seam (no parallel inference path anywhere).
  // PORCH-305, the December 2026 rework of record, Brian: the
  // "connected-oauth" class joins the per-class providers here — the
  // profile router validates class names against PROVIDER_CLASSES, which
  // already carries the connected class.
  const connectedOAuthProvider = createConnectedOauthProvider({
    connectedService: connectedProvidersService,
    endpoints: inferenceEndpoints,
    fetchImpl: options.connectedProvidersSeam?.fetchImpl ?? fetch,
  });
  const conversationProviders = options.inferenceProviders ?? {
    ...createHubInferenceProviders({ endpoints: inferenceEndpoints, secrets: inferenceSecrets, log: null }),
    "connected-oauth": connectedOAuthProvider,
  };
  const profileInferenceSeam = createProfileInference({ providers: conversationProviders, log: options.log ?? null });

  // PORCH-208 (pair 12): the whole-loop content-safety gate — the hub-wide
  // family rating screening every composed agent output at the ONE
  // inference seam on its way out (conversation answers, heartbeat-wake
  // reports, scheduled-job replies all settle through this seam; no
  // per-path guard forks, no bypass). Post-loop, pre-emission: the screen
  // runs on each composed round before the runtime loop stores it to any
  // transcript or fans it to any surface; a decline replaces the output
  // with the plain family-facing refusal (the answer of record) and lands
  // an agent-attributed audit row — the only trace in V1.
  const contentSafetyPosture = new ContentSafetyPostureService(collection("content_safety_posture"), now);
  const contentSafetyGate = new ContentSafetyGateService({ posture: contentSafetyPosture, audit, log: options.log ?? null, now });
  const familyRatedInference = contentSafetyGate.wrap(profileInferenceSeam);

  // PORCH-303: the hub admin agent — Torch. One entity per hub, its own
  // memory stream and keyset namespace (`member:torch:hub: …`), the
  // hub-admin authority class, and the SAME profile-routed inference seam
  // (ac-1's no-special-case law). Unwired → zero Torch machinery exists:
  // every Torch route, tool, and service is absent by construction (the
  // standard setup path stays Torch-free, CI-pinned).
  let torch = null;
  const torchOptions = options.torch ?? null;
  if (torchOptions && typeof torchOptions.ownerDid === "function") {
    // Belt-and-backstop backend: the ONE member storage seam behind the
    // Torch storage-seam guard — any key outside Torch's own namespace
    // fails closed, audited (the registry seam's refusal copy lives in
    // TorchToolRegistry).
    const torchBackend = createTorchStorageSeam({
      backend: options.memberBackend ?? createMemberKvBackend(store),
      audit,
    });
    let torchService = null;
    const torchRegistry = new TorchToolRegistry({ audit, now });
    for (const impl of createTorchHubTools({ approvals: () => torchService, audit, verticals: torchOptions.verticals ?? {} })) {
      torchRegistry.register(impl);
    }
    torchService = new TorchService({
      torch: collection("agent_torch"),
      chatGrants: collection("agent_torch_grants"),
      approvals: collection("agent_torch_approvals"),
      audit,
      backend: torchBackend,
      inference: familyRatedInference,
      tools: torchRegistry,
      ownerDid: torchOptions.ownerDid,
      emit: typeof torchOptions.emit === "function" ? torchOptions.emit : null,
      memberNames: typeof options.memberNames === "function" ? options.memberNames : null,
      providerGate: typeof torchOptions.providerGate === "function" ? torchOptions.providerGate : null,
      // PORCH-312: the standing interface's visibility-panel seams — each
      // RIDES an existing vertical (no new write path, no parallel store):
      // the module's own member_projects family (keyed by Torch's id in
      // the queries), the jailed workspace storage seam of record (Torch's
      // own root; unwired hubs refuse in the family's own plain language),
      // and the assembled jobs engine's own list read keyed to Torch's id.
      projects: memberProjects,
      workspace,
      jobsList: options.jobs?.engine
        ? async () => ({ jobs: await options.jobs.engine.listJobs(TORCH_MEMBER_ID), serverNow: options.jobs.engine.now() })
        : null,
      // PORCH-318: the assignment row's never-silent model state reads
      // through the module's ONE resolution seam + provenance of record.
      resolution,
      provenance,
      // PORCH-319: the standing chat's history page and the audited
      // conversation delete ride the ONE member conversation machinery
      // (lazy-wired — the conversation service assembles below this block;
      // the getter resolves it per ride, never a second page or delete
      // family).
      conversations: () => conversationService,
      now,
    });
    torch = {
      service: torchService,
      registry: torchRegistry,
      controller: new TorchController({ torch: torchService, verifySession: options.verifySession }),
    };
  }

  // PORCH-196 (pair 3): the household standing-context resolver — the
  // member's households and roles (the identity family records), the
  // stated relationships (creators/members), and the reachable homes
  // (the home module's one homes read of record, no audit rows), all
  // injected through the same callback boundaries the hub already wires.
  const householdContext = new HouseholdContextService({
    familiesForActor: options.familyFacts?.familiesForActor ?? null,
    memberNames: typeof options.memberNames === "function" ? options.memberNames : null,
    homesReach: options.homeSurface?.homes ? ((did) => options.homeSurface.homes({ did })) : null,
  });

  // PORCH-165: the member conversation — ONE runtime session whose
  // inference seam is exactly the profile router over the per-class
  // providers of record, whose memory stream is the member's runtime
  // memory (the injected backend), and whose live fan-out rides the emit
  // seam. No backend → fail closed, never a fake in-memory history.
  // PORCH-173: conversation carries the agent's own post-turn memory
  // curation hook (a lazy wire — the memory service is built below and
  // reads/curates through this conversation's one runtime).
  let memberMemory = null;
  // PORCH-190: the workspace intake's turn hand-off (a lazy wire — the
  // member workspace vertical is built below; its parse note rides the
  // send path from the conversation's next turn on).
  let memberWorkspace = null;
  const conversationService = new ConversationService({
    inference: familyRatedInference,
    backend: options.memberBackend ?? null,
    agents,
    resolution,
    provenance,
    tools: toolRegistry,
    authority: authorityResolver,
    emit: options.conversationEmit ?? null,
    // PORCH-184 (pair 3, sharpened): the identity line rides every turn —
    // the agent's own name resolves from the member agent entity of record
    // (the agent settings' ONE source) and the owning member's name from
    // user info of record through this resolver (member names, never
    // opaque identifiers).
    memberNames: typeof options.memberNames === "function" ? options.memberNames : null,
    // PORCH-196 (pair 3): the household standing-context block composes
    // beside the identity line at the same turn-composition seam —
    // households, roles, relationships, and reachable homes by name only.
    household: householdContext,
    // PORCH-199 (pair 9): the migration-row resolver behind the first-chat
    // predicate — a migrated member never fires the guided offer, even
    // before their seeded profile is read back.
    migrated: async (memberId) => {
      const state = await migration.stateFor(memberId);
      return state?.state === "migrated";
    },
    // PORCH-211 (pair 9, ac-2/ac-3): the member-record timezone resolver —
    // the profile's timezone system key and every per-turn composition
    // read the settings of record live from the next turn (the single
    // source; no second timezone store anywhere).
    memberTimezones: typeof options.memberTimezones === "function" ? options.memberTimezones : null,
    // PORCH-224: the hub clock of record rides the conversation service —
    // the composed-fresh current-time line reads it at turn composition in
    // the member's timezone (never a session-start value, never cached).
    now: typeof options.now === "function" ? options.now : null,
    curate: (input) => (memberMemory ? memberMemory.agentCuratedTopic(input) : Promise.resolve({})),
    // PORCH-181 ac-4: the tool-call cap of record — default 50 at the
    // loop; the hub may set a member resolver or a fixed cap here
    // [assumed per directive: admin-set]. null rides the default.
    loopCap: options.agentLoopCap ?? null,
    // PORCH-190: the workspace intake's turn hand-off — the landed file's
    // fresh parse as the turn's context note (lazy wire onto the member
    // workspace vertical built below).
    attachmentNotes: async (memberId, attachment, session) =>
      memberWorkspace ? memberWorkspace.attachmentNote(memberId, { path: attachment?.path ?? "", session }) : null,
    // PORCH-205 (pair 10): the backbone service — the standing block
    // composes beside the identity line per turn, the registry tool
    // mutations refresh it within the turn, and the /goal-class directive
    // writes goals through it.
    backbone,
    // PORCH-207: the settled agent-entry notification seam — the general
    // agent-message law rides the ONE same conversation settle (conversation
    // replies, scheduled-job replies in their originating conversation, and
    // delivery-law turns alike; job provenance never creates a special path).
    // The hub wires the seam late-bound to the social module's push pipeline
    // exactly like the device-link mint observer. Absent → nothing notifies.
    notifyAgentEntry: typeof options.notifyAgentEntry === "function" ? options.notifyAgentEntry : null,
    // PORCH-209 (vision on referenced media; PORCH-309 the subject arm):
    // the social module's vision media surface — the turn-time media
    // resolution step rides it for one member-scoped read per
    // member-referenced post, and for a member-asked subject ask in a
    // reference-free turn ("what did Sarah post?" — the member's own ask
    // is that arm's grant, enumerated through the feed service's
    // member-visible read path). Absent → referenced posts and subject
    // asks resolve nothing, and the turns say so honestly.
    vision: options.visionMedia ?? null,
    // PORCH-222: the member projects resolver behind the project-context
    // block — lazily wired (the projects service composes below the
    // conversation machinery; the getter resolves it per turn). The block
    // composes the active session's project membership and the project's
    // other conversations' topic summaries beside the identity line.
    projects: projectsGet,
    // PORCH-229 (pair 9): the agent's skill library — the standing block's
    // header composition rides it (name + description + when-to-use ONLY,
    // never a body) and the on-demand skill_load seam reads through it.
    skills,
    // PORCH-280 (pair 15): the member context budget — the fit pass,
    // the provider-seam measure, and the settle's additive measurement
    // summary ride the one shared service.
    budget: contextBudget,
    // PORCH-306 (pair 5): the non-REST conversation entries compose the
    // enablement predicate (the socket send, the scheduled fires, the
    // delivery-law writes, and the settled notification emission).
    lux,
    // PORCH-288: the module's audit family — the conversation delete's row
    // carrier (the acting member and the conversation deleted, resolved
    // names, no member-authored content in the row) and the cross-member /
    // foreign-id refusals' denied rows.
    audit,
  });
  // PORCH-285: the late-bound member entity resolver of record — the
  // migration curation pass's carrier, set once the conversation service
  // exists (the import runs long after assembly). Bound only when the
  // member storage seam is configured: without it the conversation
  // runtime rides a scratch backend, and the curation marks of a landing
  // would vanish — the ledger records the unwired seam instead (never
  // silent, never a parallel store).
  conversationEntityFor = options.memberBackend ? (memberId) => conversationService.memberEntity(memberId) : null;

  // PORCH-173: member memory management — the history and topic view plus
  // the member's own remember/set-down writes over the conversation's ONE
  // runtime; agent curation refusals audit here like delegation refusals.
  memberMemory = new MemberMemoryService({
    conversations: conversationService,
    agents,
    audit,
    now,
  });

  // PORCH-206 (pair 11): the heartbeat wake — the per-agent cadence
  // machine (never a jobs component): the scheduler reads the agent
  // entities of record, defers a due wake whose agent is mid-turn (the
  // live-loop rule), fires the invisible structured wake turn through the
  // ONE conversation machine, and lands its owner-visible audit rows.
  // start()/stop() ride the returned heartbeatScheduler (the hub boot's
  // shape beside the jobs scheduler).
  const heartbeat = new HeartbeatService({
    memberAgents,
    conversations: conversationService,
    backbone,
    audit,
    // PORCH-306 (pair 5): a disabled member's wake review skips with its
    // recorded skip row (never silent) and never consumes its interval.
    availability: (memberId) => lux.enabledFor(memberId),
    now,
  });

  // PORCH-174: agent personality, member-shaped — the plain read of record
  // and the ONE versioned-instance write path (the guided flow's confirm
  // and the plain editor's save) over the conversation's ONE runtime; the
  // internal word of record renders nowhere member-side (source-pinned).
  memberPersonality = new MemberPersonalityService({
    conversations: conversationService,
    agents,
    audit,
    now,
  });

  // PORCH-268 (pair 7): the important-info entries surface — the member
  // settings block's read + the ONE member write seam over the runtime's
  // important-info facts store (the same store the agent's tool family
  // and the migration conversion write; removal member-only and audited).
  memberImportantInfo = new MemberImportantInfoService({
    conversations: conversationService,
    agents,
    audit,
    now,
  });

  // PORCH-212: the member's projects of record — the create/list surface,
  // the member-added conversations riding the sessions model, and the
  // agent's filing seam; every mutation audited. Built BEFORE the member
  // workspace service so the mirror's read-time projection carries real
  // project rows from the served hub (the PORCH-213 wiring of record: a
  // still-null seam here left every project bucket empty in production).
  projectsService = new MemberProjectsService({
    projects: memberProjects,
    conversations: conversationService,
    agents,
    audit,
    now,
    // PORCH-238: membership moves fan out live on the member's own
    // conversation channels (the additive envelope family — no new
    // transport, the panel re-reads on arrival).
    emit: options.conversationEmit ?? null,
    // PORCH-247: the workspace storage seam rides creation — every
    // project creation (member panel or agent registry tool) seeds the
    // project's workspace directory through the jailed ensureDir seam
    // (machinery-attributed, idempotent, never a mover); the retroactive
    // pass composes over the same seam at boot.
    workspace,
  });

  // PORCH-190: the member workspace vertical — intake, the project
  // mirror, and member-scoped serving over the workspace storage seam.
  // PORCH-218: the member attachment's media lane and transcription stage
  // ride beside it — the video frame sampler (bundled ffmpeg) and the
  // whisper-class transcription stage over the tooldeps manifest root of
  // record. The stage's posture reads live; an unprovisioned stage
  // composes its plain-language note (never silent, never a fabricate).
  memberWorkspace = new MemberWorkspaceService({
    workspace,
    conversations: conversationService,
    // PORCH-212/213: the member's projects ride the mirror's read-time
    // projection (filed material and membership-attributed material
    // render under their project).
    projects: projectsService,
    media: { videoFrameRows },
    transcription: new TranscriptionService({
      toolDepsRoot: typeof options.toolDepsRoot === "string" && options.toolDepsRoot.length > 0 ? options.toolDepsRoot : null,
    }),
  });

  // PORCH-194 → PORCH-201: the jobs fire path wires through the injected
  // jobs engine — the scheduled-fire seam rides the ONE conversation machine
  // (the trigger envelope: structured, invisible turn context with job +
  // originating-conversation provenance, never a member message; the reply
  // lands in the conversation the job was scheduled from). One fire, one
  // execution; never a parallel turn path. The engine's fireInstruction of
  // record composes the work (the carried old laws per action kind).
  if (options.jobs?.engine) {
    options.jobs.engine.bindFire((job) =>
      conversationService.scheduledTurn({
        did: job.ownerId,
        jobId: job._id,
        conversationId: job.origin?.conversationId ?? null,
        instruction: fireInstruction(job),
        firedAt: new Date().toISOString(),
        jobKind: job.kind,
        schedule: job.schedule,
        action: job.action,
      }),
    );
  }

  const controllers = {
    governance: new GovernanceController({ profiles, assignments, provenance, migration, discovery, agents, roster, toolGates, toolProvision, workspace, networkGrants, connectedProviders: connectedProvidersService, verifySession: options.verifySession, lux }),
    member: new MemberController({ profiles, assignments, resolution, provenance, agents, conversations: conversationService, memory: memberMemory, personality: memberPersonality, importantInfo: memberImportantInfo, workspace: memberWorkspace, projects: projectsService, verifySession: options.verifySession, lux }),
    // PORCH-303: the Torch surface (null without a wired Torch hub seam —
    // the router registers zero Torch routes in that case).
    torch: torch?.controller ?? null,
  };

  return {
    api: createAgentRouter(controllers),
    /** PORCH-240: the workspace virtual directory's origin-root serving family (the member-scoped html + reference serving). */
    workspaceServingRouter: createWorkspaceServingRouter(controllers),
    controllers,
    profileService: profiles,
    assignmentService: assignments,
    resolutionService: resolution,
    provenanceService: provenance,
    /** PORCH-208 (pair 12): the hub-wide family-rating posture and the settle-point gate. */
    contentSafetyPosture,
    contentSafetyGate,
    auditService: audit,
    /** PORCH-305, the December 2026 rework of record, Brian: the Big-3 connected providers' service of record (connect/complete/list/remove; tests reach it here). */
    connectedProvidersService,
    /** PORCH-151: the per-member nanobot-class migration service. */
    migrationService: migration,
    /** PORCH-162: the inference-service discovery service (the scan + endpoint-of-record store). */
    discoveryService: discovery,
    /** PORCH-162: the per-member agent-entity service (the naming/creation flow). */
    memberAgentService: agents,
    rosterService: roster,
    /** PORCH-165: the member conversation service (the surface read + the send path). */
    conversationService,
    /** PORCH-173: the member memory service (the honest view + the member's remember/set-down writes). */
    memberMemoryService: memberMemory,
    /** PORCH-196: the household standing-context resolver (the per-turn block beside the identity line). */
    householdContextService: householdContext,
    /** PORCH-205: the todo/goal backbone service (the record family, the standing block, the directive writes). */
    backboneService: backbone,
    /** PORCH-206: the heartbeat wake service (the per-agent cadence machine, the owner-visible audit rows). */
    heartbeatService: heartbeat,
    /** PORCH-174: the member personality service (the plain read + the ONE versioned-instance save path). */
    memberPersonalityService: memberPersonality,
    /** PORCH-268 (pair 7): the important-info entries service (the member settings block's read + the ONE member write seam, removal member-only and audited). */
    memberImportantInfoService: memberImportantInfo,
    /** PORCH-190: the member workspace vertical (intake, mirror, member-scoped serving). */
    memberWorkspaceService: memberWorkspace,
    /** PORCH-212: the member projects service (create/list, member-added conversations, the filing seam). */
    memberProjectsService: projectsService,
    /** PORCH-229 (pair 9): the agent's skill library service (the member-keyed record family, the audited authoring seam, the load seam). */
    skillsService: skills,
    /** PORCH-229 (pair 8): the code family service (the per-member venv machinery, the jailed run, the pip egress legs). */
    codeFamilyService: codeFamily,
    /** PORCH-194 → PORCH-201: the scheduled-jobs machinery of record — the
     * injected assembled jobs-module surface ({ engine, audit, controllers,
     * api }); the engine is the start()/stop()/bindFire scheduler holder.
     * null without a jobs surface wired (fail closed: the family never
     * declares, never fires). */
    jobsSurface: options.jobs ?? null,
    /** PORCH-206: the heartbeat wake's in-process scheduler of record —
     * start()/stop() by the boot and its graceful shutdown (the jobs
     * scheduler's shape; its own cadence machine, never a jobs component). */
    heartbeatScheduler: { start: () => heartbeat.start(), stop: () => heartbeat.stop() },
    /** The profile-routed inference seam consumer (composition seam 1). */
    createProfileInference,
    /** PORCH-149: the MCP-for-the-home registry (null without homeSurface). */
    toolRegistry,
    delegationService: delegation,
    /** PORCH-189: the owner tool gates of record (one document per family; flips audited, live). */
    toolGateService: toolGates,
    /** PORCH-200: the owner Tools surface's provisioning trigger (single-flight, audited). */
    toolProvisionService: toolProvision,
    /** PORCH-190: the workspace storage seam of record (jail, quota, audit provenance, mirror projection). */
    workspaceService: workspace,
    /** PORCH-252: the per-member local-network grants of record (owner-managed, read live by the guard + the code family's confinement). */
    networkGrantService: networkGrants,
    /** PORCH-306: the Lux enablement service of record (the composed availability predicate, the owner/member/self toggle writes, the audited refusals). */
    luxService: lux,
    /** PORCH-189: the single managed egress path (guards, ceilings, hub-local audit). */
    egressService: egress,
    /** PORCH-189: the gated-tool registration seam the generic families ride (contract descriptor + gate composition). */
    registerGatedTool: delegation ? ((impl) => delegation.registerGatedTool(impl)) : null,
    gateTool: (tool) => createGatedTool({ tool, gates: toolGates, audit }),
    /** Composition seam 2: (memberId, sessionId) => { memberId, scopes } — pass into AgentRuntime's authority opt. */
    authorityResolver,
    agentType: AGENT_TYPE_HOUSEHOLD_MEMBER,
    /** PORCH-303: the hub admin agent — null without a wired Torch hub seam. */
    torch,
  };
}

export default assembleAgentModule;
