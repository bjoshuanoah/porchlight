import { Router } from "express";

/**
 * Agent routes. Thin REST surface that owns no domain logic — the server
 * (or the test assembly) injects the fully assembled controllers. The
 * module rides the hub's /api/agent prefix.
 *
 * Governance paths (profiles, assignments, provenance, the family
 * organizer's permitted-profile write) carry the hub-admin gate in their
 * services; the parental paths carry the family-facts parent check.
 *
 * @param {{
 *   governance: import("./controllers/governance.controller.js").GovernanceController,
 *   member: import("./controllers/member.controller.js").MemberController,
 * }} controllers
 */
export function createAgentRouter({ governance, member, torch = null }) {
  const router = Router();

  // The Torch surface (PORCH-303): the hub admin agent's REST reads, the
  // owner-managed grant list, and the approval-gate surface. The chat
  // send rides the socket plane's torch seam (the conversation seam's
  // verbatim shape) — no REST send exists. Registered only when the hub
  // wired the Torch entity (absent → zero Torch routes: the standard
  // path stays Torch-free by construction, CI-pinned).
  if (torch) {
    router.get("/me/torch", torch.status);
    router.put("/me/torch/grants/:memberId", torch.setGrant);
    router.get("/me/torch/grants", torch.grants);
    router.get("/me/torch/conversations", torch.conversations);
    router.post("/me/torch/conversations", torch.createConversation);
    router.put("/me/torch/conversations/:id", torch.rename);
    router.get("/me/torch/conversations/:id/entries", torch.entries);
    router.delete("/me/torch/conversations/:id", torch.destroy);
    router.get("/me/torch/approvals", torch.approvals);
    router.put("/me/torch/approvals/:id", torch.decideApproval);
    // PORCH-312: the standing interface's visibility-panel reads (the
    // combined panel's topics, projects, workspace, and jobs rows) — the
    // same read families the member-experience panels ride, resolved to
    // Torch's own keyset/id only, chat-access gated in the service.
    router.get("/me/torch/topics", torch.topics);
    router.get("/me/torch/projects", torch.projects);
    router.get("/me/torch/workspace/tree", torch.workspaceTree);
    router.get("/me/torch/jobs", torch.jobs);
  }

  // Profiles: admin definitions, the availability flip (audited), the vision
  // declaration flip (PORCH-209 — audited), the ordered fallback-set write
  // (PORCH-281 — audited, refuses self/cycle/duplicate), and the guarded
  // removal (PORCH-169 — refuses while referenced, fail closed).
  router.post("/profiles", governance.createProfile);
  router.get("/profiles", governance.listProfiles);
  // The edit law's update verb (TS 2) — the define/edit write family's
  // stored-fields change, audited from→to, live apply, no cascade.
  router.put("/profiles/:profileId", governance.updateProfile);
  router.put("/profiles/:profileId/availability", governance.setAvailability);
  router.put("/profiles/:profileId/vision-input", governance.setVisionInput);
  router.put("/profiles/:profileId/fallback-set", governance.updateFallbackSet);
  // PORCH-305: the stored profile-reference backup sets convert to concrete
  // provider/model/endpoint entries ONLY through the admin-reviewed table:
  // the read shows the proposed conversion per ref; the write lands ONLY
  // the reviewed rows (each audited per profile).
  router.get("/profiles/fallback-conversions", governance.fallbackConversionPreview);
  router.put("/profiles/fallback-conversions", governance.applyFallbackConversions);
  router.delete("/profiles/:profileId", governance.deleteProfile);

  // PORCH-305: the Big-3 connected providers — the honest connection list
  // (carrying the connect options + redirect constraints of record, PORCH-311),
  // the connect write ({authorizeUrl} back; the redirect resolves from the
  // hub's own served origin where the provider's verified contract accepts a
  // hosted origin, the loopback listener's bound shape otherwise; Anthropic
  // and xAI start no flow — hidden per ruling), and the guarded removal
  // (refuses while profiles reference the endpoint, fail closed). The admin
  // gate rides the services.
  router.get("/connected-providers", governance.connectedProviderList);
  router.post("/connected-providers/:provider/connect", governance.connectedProviderConnect);
  // PORCH-326: the model-discovery re-run of record (the retry affordance) —
  // the admin re-runs the connected provider's own listing and the endpoint's
  // model list + discovery stamp update to exactly what it answered.
  router.post("/connected-providers/:provider/rediscover", governance.connectedProviderRediscover);
  router.delete("/connected-providers/:provider", governance.connectedProviderRemove);
  // PORCH-311: the hosted-origin callback of record — where a flow minted
  // its redirect against the hub's own served origin, the provider's
  // redirect lands HERE (in the owner's browser, at the hub's address). The
  // validation is the flow's state token plus complete()'s origin check
  // against the minted origin; the flow carries its own actor, so no
  // session gate rides the path. The browser gets the plain completion
  // page, never transport JSON.
  router.get("/connected-providers/:provider/callback", governance.connectedProviderCallback);

  // Assignments: type defaults, member-specific overrides, revocation, and
  // the explicit unassigned state for a queried type.
  router.post("/assignments", governance.assign);
  router.delete("/assignments/:assignmentId", governance.revokeAssignment);
  router.get("/assignments", governance.listAssignments);

  // Provenance: the admin-visible trail (which model answered, under which
  // profile, at which time — plus degradations).
  router.get("/provenance", governance.provenanceList);

  // The family organizer's narrowing surface (PORCH-150 renders it; the
  // enforcement of every narrowing runs here, in the assignment path).
  router.post("/families/:familyId/members/:memberId/permitted-profiles", governance.parentalSet);
  router.get("/families/:familyId/members/:memberId/permitted-profiles", governance.parentalGet);

  // The member agent entity (PORCH-162): the real creation flow with the
  // member-chosen name, plus the entity read the top-level surfaces resolve.
  // PORCH-184: the rename write path — pair 3's rename affordance in user
  // settings writes the entity of record and applies live (fan-out + the
  // next turn's identity line); no personality version, no history write.
  router.get("/me/agent", member.myAgent);
  router.post("/me/agent", member.createMyAgent);
  router.put("/me/agent", member.renameMyAgent);
  // PORCH-211 (pair 9, the KVP conversion carrier): the user profile of
  // record — the per-key read (the KVP set on the entity of record plus
  // the settings-resolved system keys) and the ONE write path (the
  // per-key editor's save; the guided flow's confirm rides the audited
  // update_my_user_profile tool over the same seam). The write applies
  // from the next turn and never rewrites history or personality
  // instances. Member-scoped throughout; the prose description route
  // retired with the prose shape.
  router.get("/me/profile", member.myProfile);
  router.put("/me/profile", member.myProfileSave);

  // PORCH-268 (pair 7): the important-info entries of record — the
  // member settings block's read (label + content per entry, beside the
  // profile editors) and the ONE member write path (the settings save;
  // removal member-only, audited). The agent's important_info tool
  // family is unchanged over its own runtime seam; no owner surface
  // exists on this vertical. Member-scoped throughout.
  router.get("/me/important-info", member.myImportantInfo);
  router.put("/me/important-info", member.myImportantInfoSave);
  router.post("/agents", governance.createMemberAgent);

  // Inference service discovery (PORCH-162): the scan that powers the
  // discovery-led create-profile flow, and the confirm write that turns a
  // picked candidate (or the labeled advanced hand-entry) into the endpoint
  // of record. The admin-gated scan always lands its audit row.
  router.get("/discovery/inference", governance.discoverInferenceServices);
  router.post("/discovery/endpoints", governance.saveDiscoveryEndpoint);

  // PORCH-164: LLM Settings endpoint management — the SAME endpoint vertical
  // and store the confirm write above lands (never two endpoint worlds). The
  // admin section read re-probes and names live state; add rides the confirm
  // write path of record; edits re-probe; deletes refuse while referenced.
  router.get("/endpoints", governance.listEndpoints);
  router.post("/endpoints", governance.addEndpoint);
  router.put("/endpoints/:endpointId", governance.updateEndpoint);
  router.delete("/endpoints/:endpointId", governance.removeEndpoint);

  // Owner roster: one projection plus per-agent rename and zip migration.
  // Every write stays owner-gated in the controller/service.
  router.get("/roster", governance.rosterList);
  // PORCH-258: the migration view's read seam — the member's migration rows
  // with their detail records, opened from the roster row's migration state.
  router.get("/roster/:memberId/migrations/:id", governance.migrationView);
  router.put("/roster/:memberId/name", governance.renameRosterAgent);
  // PORCH-280 (pair 15): the owner's per-member context budget write —
  // the budget NUMBER only (the owner path never reads a member's
  // assembled prompt or any context content), admin-gated, audited,
  // applying from the member's next turn with no restart.
  router.put("/roster/:memberId/context-budget", governance.setMemberContextBudget);
  // PORCH-283 (pair 15, December 2026): the owner's per-part context
  // allotments write — the caps-table NUMBERS only (same owner-scoped,
  // audited, live-apply class as the budget write; no member context
  // content ever rides the owner path).
  router.put("/roster/:memberId/context-allotments", governance.setMemberContextAllotments);
  router.post("/roster/:memberId/migrate", governance.migrateRosterAgent);

  // Migration (PORCH-151): the explicit per-member import of a nanobot-class
  // export artifact, and the per-member migration state the admin surface
  // renders. Admin-only in the service; the artifact is the only input.
  router.post("/migrations", governance.importMember);
  router.get("/migrations", governance.migrationStatus);

  // PORCH-306 (pair 5): the Lux enablement write seams — the owner's
  // global Lux & AI Settings toggle and the owner's per-member flip on the
  // merged governance roster. Admin-gated in the service; audited flips;
  // live from the next composed read with no restart.
  router.put("/lux", governance.setLuxGlobal);
  router.put("/lux/:memberId", governance.setLuxMember);
  // The member self-toggle and its Lux family view (member settings). The
  // view stays open while the member's surfaces close — the toggle is how
  // a member resumes their own state, and the view renders the disabled
  // state with the plain family explanation (the deciding owner layer
  // never renders member-side).
  router.get("/me/lux", member.myLux);
  router.put("/me/lux", member.setMyLux);

  // Owner tool gates (PORCH-189): every family's gate of record with its
  // dependency state + flip history, and the ONE flip write — admin-gated,
  // audited, applying on the next resolve with no restart. PORCH-200: the
  // provision trigger — the hub's own runtime-setup provisioning for ONE
  // dependency, owner-gated, audited, single-flight.
  router.get("/tool-gates", governance.listToolGates);
  router.put("/tool-gates/:toolKey", governance.setToolGate);
  router.post("/tool-gates/provision", governance.provisionToolDependency);

  // PORCH-190/213: the workspace — the member browser and intake; the
  // owner's per-member quota governance beside the tool gates it
  // administers. The file route serves member-scoped (view + download);
  // no share-grant surface exists in V1 (no route grants another member
  // access to a file). PORCH-239 amended the browsing surface: the
  // standard file browser reads the member's REAL paths through
  // /me/workspace/tree, and the member's card rename/delete act through
  // the jailed storage seam (PUT/DELETE /me/workspace/file, audited with
  // member attribution); the project-mirror read stays served for its
  // other consumers, superseded only as the browser's presentation.
  router.get("/me/workspace/tree", member.workspaceTree);
  router.put("/me/workspace/file", member.workspaceRename);
  // PORCH-248: the member-acting move route — the drag-and-drop trigger rides the
  // SAME jailed storage-seam move the agent's workspace_move tool uses (one
  // operation, two consumers), audited with the member's attribution.
  router.put("/me/workspace/move", member.workspaceMove);
  router.delete("/me/workspace/file", member.workspaceDelete);
  router.get("/me/workspace/mirror", member.workspaceMirror);
  router.post("/me/workspace/files", member.workspaceIntake);
  router.get("/me/workspace/file", member.workspaceFile);
  // PORCH-240: the html view-click of record — the bearer session mints the
  // member-bound serving grant and the member-scoped URL the member's own
  // browser opens in a new tab.
  router.post("/me/workspace/html-link", member.workspaceHtmlLink);
  // PORCH-274: the GET /workspace-governance read retires — the roster
  // read (GET /roster) is the one per-member governance projection of
  // record. The two write seams stay (the verticals' single write paths;
  // the roster row controls call exactly these).
  // PORCH-252: the owner's per-member local-network grant/revoke write —
  // the flip writes the member-keyed grant document, lands its audited
  // owner row, and applies live (no restart).
  router.put("/workspace-governance/:memberId/local-network", governance.setLocalNetworkGrant);
  router.put("/workspace-governance/:memberId/quota", governance.setWorkspaceQuota);

  // PORCH-194: the member's jobs tab REST vertical (GET/PUT/DELETE /me/jobs)
  // moved to the jobs module (PORCH-201) — the assembled jobs-module surface
  // carries the routes now; creation stays the agent's ruled seam
  // (job_schedule in conversation).

  // The member surface: the running model read, the selectable list, and the
  // self-selection attempt. Withheld profiles are invisible throughout.
  router.get("/me/model", member.myModel);
  router.get("/me/profiles", member.mySelectableProfiles);
  router.post("/me/model", member.myModelSet);

  // PORCH-165: the member conversation — the surface read (agent entity +
  // running model + the history off the runtime memory stream). The send
  // path of record is the SOCKET plane (PORCH-181, Brian Dec 13: "the REST
  // send was NEVER the design. it was supposed to be socket driven from day
  // one." / "this should be 100% sockets."): the REST message-send route
  // carries no member sends from the pane and returns no settled turn; the
  // synchronous REST turn path is retired from the wire.
  router.get("/me/conversation", member.conversation);

  // PORCH-172: the full conversation model — the list (a projection over
  // the runtime session index), one conversation's page-bounded history, a
  // fresh conversation, and the member rename. PORCH-176: the fork left the
  // product — the path refuses fail-closed in plain language, creates
  // nothing, and the parent renders byte-identical (historical origin rows
  // stay on the stream, rendered in place, never rewritten).
  router.get("/me/conversations", member.listConversations);
  router.get("/me/conversations/:id/entries", member.readConversationEntries);
  router.post("/me/conversations", member.createMemberConversation);
  router.put("/me/conversations/:id", member.renameMemberConversation);
  // PORCH-288 (pair 6, Dec 20, 2026): the member deletes their own
  // conversation — confirm-then-delete (the {confirm:true} act is the only
  // path that lands the write; a bare call never deletes), member-only,
  // audited, live fan-out, idempotent.
  router.delete("/me/conversations/:id", member.deleteMemberConversation);
  router.post("/me/conversations/:id/fork", member.retiredFork);

  // PORCH-212: the member's projects — the ruled projects concept served
  // additively beside the conversation vertical (create, the list, the
  // member-added conversations riding the sessions model by real ids).
  // Member-scoped throughout; no admin path exists.
  router.get("/me/projects", member.listMemberProjects);
  router.post("/me/projects", member.createMemberProject);
  router.post("/me/projects/:projectId/conversations", member.addProjectConversation);
  router.delete("/me/projects/:projectId/conversations/:conversationId", member.removeProjectConversation);

  // PORCH-176: the member-visible topics of record — the runtime library's
  // topic model rendered named and live from the one store (read through
  // the memberBackend storage seam; no topic collection invented), per-topic
  // remember/set-down riding the pair-7 protected-curation path above.
  router.get("/me/topics", member.listTopics);

  // PORCH-173: member memory view — full history (read-only) and remembered
  // topics with attribution, plus the member's own remember/set-down writes.
  // The member's choices are protected curation of record; agent curation
  // never overrides them (refusals audit hub-side). No admin path exists:
  // administration never reads a member's memory.
  router.get("/me/memory", member.memoryView);
  router.post("/me/memory/topics", member.memoryCurate);

  // PORCH-174 → PORCH-210: agent personality, member-shaped — the plain KVP
  // read of record (the key-value set on the entity of record plus the live
  // instance version) and the ONE save path (the per-key editor's save; the
  // guided flow's confirm rides the audited profile tool over the same
  // seam). The change applies live (the next turn carries it); no admin
  // path exists.
  router.get("/me/personality", member.myPersonality);
  router.put("/me/personality", member.myPersonalitySave);

  return router;
}

/**
 * The virtual-directory serving family's transport of record (PORCH-240, the
 * member-scoped origin-root mount; amended of record Dec 18/19 per Brian's
 * correction "needs to have userid in the URL"): every GET shaped like
 * `/<member id>/<workspace path>` whose final segment carries a file
 * extension claims the member workspace's own URL namespace — the page is
 * served at its workspace path under the member's id segment, so the browser
 * resolves its references (sibling, parent-directory, child-directory,
 * from-root) natively against the document's URL base through THIS family,
 * no resolver built.
 *
 * Claim law: the hub-reserved prefixes (/api, /.well-known, /bootstrap),
 * extension-less paths, and member-less paths (a single segment or any
 * shape with no member id leading it — they are the hub's own surface; the
 * SPA's static asset namespace and client routes live there) NEVER claim;
 * the family is the last mount on the hub app, so anything the hub serves
 * itself wins ahead of it. Every claimed GET rides the member controller's
 * grant-keyed serving (anonymous refusal, member match, jail, not-found —
 * the isolation matrix lives in the controller, the one serving seam).
 *
 * @param {{ member: import("./controllers/member.controller.js").MemberController }} controllers
 */
export function createWorkspaceServingRouter({ member }) {
  const router = Router();
  const RESERVED = /^\/(?:api|\.well-known|bootstrap)(?:\/|$)/;
  router.get("*", (req, res, next) => {
    if (req.path === "/" || RESERVED.test(req.path)) return next();
    const last = req.path.slice(req.path.lastIndexOf("/") + 1);
    if (!last.includes(".")) return next();
    const segments = req.path.replace(/^\/+/, "").split("/");
    if (segments.length < 2) return next();
    return member.workspaceVirtualFile(req, res);
  });
  return router;
}

export default createAgentRouter;
