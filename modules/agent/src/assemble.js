import { ProfileService } from "./services/profiles.service.js";
import { AssignmentService } from "./services/assignments.service.js";
import { ResolutionService } from "./services/resolution.service.js";
import { ProvenanceService } from "./services/provenance.service.js";
import { MigrationService } from "./services/migration.service.js";
import { InferenceDiscoveryService } from "./services/discovery.service.js";
import { MemberAgentService } from "./services/agents.service.js";
import { AgentAuditService } from "./services/audit.service.js";
import { GovernanceController } from "./controllers/governance.controller.js";
import { MemberController } from "./controllers/member.controller.js";
import { createAgentRouter } from "./routes.js";
import { createProfileInferenceProvider, AGENT_TYPE_HOUSEHOLD_MEMBER } from "./inference/profile-provider.js";
import { ToolDelegationService } from "./tools/delegation.service.js";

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
 *   familyFacts?: {
 *     familiesForMember: (did: string) => Promise<Array<{ _id: string, name?: string, parentIdentityRefs: string[], memberIdentityRefs: string[] }>>,
 *       The identity-plane family facts the parental narrowing resolves
 *       against (consumed via identity services, never a model import).
 *   },
 *   onProfileChange?: (event: object) => void,
 *     The live-apply change seam: every profile/assignment/narrowing write
 *     publishes here (the wiring onto the hub's realtime transport rides
 *     the consuming surface). Live-apply itself is inherent — inference
 *     re-resolves the profile on every call, no restart.
 *   agentTypeFor?: (memberId: string) => string | Promise<string>,
 *     The member's agent type resolver; default AGENT_TYPE_HOUSEHOLD_MEMBER.
 *   migrationBackend?: import("@porchlight/agent-runtime").KeyValueBackend,
 *     PORCH-151: the per-member storage-seam backend the migration import
 *     writes through (createMemberStores member:<id>:<scope> keying over the
 *     hub's own KV store). Absent → the migration surface fails closed with
 *     an explicit not-configured state; nothing else in the module needs it.
 *   discoverySeam?: {
 *     discoverServices?: (timeoutMs: number) => Promise<Array<{providerClass, serviceAddress, serviceIdentity, models}>>,
 *     probeService?: (endpoint: object, timeoutMs: number) => Promise<{status: "alive"|"unreachable", models: string[], reason: string|null}>,
 *     timeoutMs?: number,
 *   },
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

  const audit = new AgentAuditService(agentAudit, now);
  const publishChange = typeof options.onProfileChange === "function" ? options.onProfileChange : null;
  const profiles = new ProfileService(inferenceProfiles, audit, { publishChange }, now);
  const isAdmin = options.adminFacts?.isAdmin ?? (() => false);
  const assignments = new AssignmentService(
    profileAssignments,
    memberProfilePermissive,
    profiles,
    audit,
    {
      isAdmin,
      familiesForMember: options.familyFacts?.familiesForMember ?? null,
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
  const discovery = new InferenceDiscoveryService(inferenceEndpoints, audit, options.discoverySeam ?? {}, now, inferenceProfiles);

  // PORCH-162: the per-member agent entity — the real naming/creation flow.
  const agents = new MemberAgentService(memberAgents, audit, now);

  // PORCH-151: the per-member nanobot-class migration service. The export
  // artifact is the ONLY input surface (one-time artifact, never a bridge,
  // never a coexistence path); the import writes the member's topics/memory/
  // soul/keyset through @porchlight/agent-runtime's own per-member stores
  // over the injected backend. Without a backend the migration fails closed
  // with an explicit not-configured state.
  const migration = new MigrationService({
    backend: options.migrationBackend ?? null,
    migrations: collection("agent_migrations"),
    audit,
    now,
  });

  // PORCH-149: the MCP-for-the-home tool registry. When the home module's
  // actor seams are injected, the registry rides the agent runtime
  // library's tool-execution seam (composition seam 2): the delegation law
  // enforced hub-side — identity + scopes resolved per call, refusals
  // fail-closed, plain language, audited with agent attribution — and the
  // tools executing the home-module services the UI routes resolve to.
  const delegation = options.homeSurface
    ? new ToolDelegationService({ surface: options.homeSurface, audit, now })
    : null;

  const controllers = {
    governance: new GovernanceController({ profiles, assignments, provenance, migration, discovery, agents, verifySession: options.verifySession }),
    member: new MemberController({ profiles, assignments, resolution, provenance, agents, verifySession: options.verifySession }),
  };

  return {
    api: createAgentRouter(controllers),
    controllers,
    profileService: profiles,
    assignmentService: assignments,
    resolutionService: resolution,
    provenanceService: provenance,
    auditService: audit,
    /** PORCH-151: the per-member nanobot-class migration service. */
    migrationService: migration,
    /** PORCH-162: the inference-service discovery service (the scan + endpoint-of-record store). */
    discoveryService: discovery,
    /** PORCH-162: the per-member agent-entity service (the naming/creation flow). */
    memberAgentService: agents,
    /** The profile-routed inference seam consumer (composition seam 1). */
    createProfileInference: ({ providers, log = null } = {}) =>
      createProfileInferenceProvider({
        resolve: (input) => resolution.resolve({ ...input, agentType: input.agentType ?? (agentTypeFor ? agentTypeFor(input.memberId) : null) }),
        providers,
        provenance,
        profiles,
        agentTypeFor,
        log,
        now,
      }),
    /** PORCH-149: the MCP-for-the-home registry (null without homeSurface). */
    toolRegistry: delegation?.registry ?? null,
    delegationService: delegation,
    /** Composition seam 2: (memberId) => { memberId, scopes } — pass into AgentRuntime's authority opt. */
    authorityResolver: delegation ? ((memberId) => delegation.authorityFor(memberId)) : null,
    agentType: AGENT_TYPE_HOUSEHOLD_MEMBER,
  };
}

export default assembleAgentModule;
