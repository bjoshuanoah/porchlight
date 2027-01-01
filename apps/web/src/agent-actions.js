// PORCH-150: the Agent tab's wire half — one `request(connection, "agent/…")`
// per action over the family model-profile surfaces. The agent module rides
// the hub's SAME identity perimeter as the family organizer: every call uses
// the SAME open identity's own session token (the home-actions
// identityConnection pattern — never the home module's device signing), the
// hub verifies each session and refuses anything beyond it with plain
// language the screens render verbatim. All screen-testable logic lives in
// agent-model.js. No parallel enforcement, ever: every write rides
// PORCH-148's one assignment path.

import { markUnreachable, request } from "./api.js";
import { fallbackEntriesPayload } from "./agent-model.js";
import { destinationCandidates } from "./jobs-editor-model.js";

const enc = encodeURIComponent;

/** PORCH-319: the torch entries page read's query — the member entries
 * route's own before/topic params (the deep-link topic pointer rides the
 * same seam), a bare history read when neither carries. */
function torchEntriesQuery(conversationId, before = null, topic = null) {
  const query = [
    before ? `before=${enc(before)}` : "",
    topic ? `topic=${enc(topic)}` : "",
  ].filter(Boolean).join("&");
  // PORCH-319: the torch entries page read's query — the member entries
  // route's own before/topic params (the deep-link topic pointer rides the
  // same seam), a bare history read when neither carries. PORCH-320: the
  // path carries the SAME /entries segment the member read rides (the
  // missing segment 404'd every landed read).
  return `agent/me/torch/conversations/${enc(conversationId)}/entries${query ? `?${query}` : ""}`;
}

function identityConnection(active) {
  if (!active?.url || !active.identityToken || !active.identity?.id) {
    throw new Error("Open your connected identity on this device first.");
  }
  return { ...active, token: active.identityToken };
}
// PORCH-190: the workspace file bytes ride the same identity perimeter as
// every other agent action (the serving route is an AUTHORIZED endpoint —
// an anchor href cannot carry the bearer), so the view/download fetches
// ride the authorized-GET pattern of record (identity/avatars
// loadAvatarRendition's shape: bearer in the header, bytes as a blob,
// refusals parsed and thrown named).
// PORCH-225: the bytes fetch joins the /api mount the same way api.js's
// attempt() composes every other call (the bare path fell outside the
// hub's /api reserved class, so the static/SPA fallback answered
// index.html with a 200 — the view face opened the app's boot lantern
// instead of the file, and the download face saved the shell's bytes).
async function authorizedBlob(connection, path) {
  const base = new URL(connection.url || window.location.origin);
  const target = new URL(`/api/${path.replace(/^\/+/, "")}`, base);
  let response;
  try {
    response = await fetch(target, {
      headers: { ...(connection.token ? { authorization: `Bearer ${connection.token}` } : {}) },
    });
  } catch (cause) {
    throw markUnreachable(cause);
  }
  if (!response.ok) {
    const refused = await response.json().catch(() => ({}));
    const error = new Error(refused.error || `The hub returned ${response.status}.`);
    error.code = refused.code;
    error.status = response.status;
    throw error;
  }
  return response.blob();
}


export function createAgentActions({ active } = {}) {
  const connection = () => identityConnection(active);

  return {
    // The member-facing surface of record: which model is running (per the
    // never-silent law) and the profiles a member may select — withheld
    // profiles render nowhere by the hub's own projection. PORCH-162: the
    // member's own agent entity (the member-chosen name) plus its creation.
    loadMyModel: () => request(connection(), "agent/me/model"),
    loadSelectableProfiles: () => request(connection(), "agent/me/profiles"),
    chooseModel: (profileId) => request(connection(), "agent/me/model", {
      method: "POST", body: JSON.stringify({ profileId }),
    }),
    loadMyAgent: () => request(connection(), "agent/me/agent"),
    createMyAgent: (name) => request(connection(), "agent/me/agent", {
      method: "POST", body: JSON.stringify({ name }),
    }),
    renameMyAgent: (name) => request(connection(), "agent/me/agent", {
      method: "PUT", body: JSON.stringify({ name }),
    }),
    // PORCH-211 (pair 9, the KVP conversion carrier; amended PORCH-221):
    // the user profile — the per-key editor's read (the KVP set on the
    // member agent entity plus the settings-resolved system keys, rendered
    // read-only) and the ONE write path; the save applies from the agent's
    // next turn. removedKeys is the member's explicit per-key removal
    // (ruling 18) — the agent-tool seam refuses it, so it rides only here.
    loadProfile: () => request(connection(), "agent/me/profile"),
    saveProfile: ({ keys, removedKeys } = {}) => request(connection(), "agent/me/profile", {
      method: "PUT",
      body: JSON.stringify({
        keys: (Array.isArray(keys) ? keys : []).map((row) => ({ key: String(row?.key ?? ""), value: String(row?.value ?? "") })),
        ...(Array.isArray(removedKeys) && removedKeys.length > 0 ? { removedKeys: removedKeys.map((row) => String(row ?? "")) } : {}),
      }),
    }),

    // PORCH-268 (pair 7): the important-info entries surface — the member
    // settings block's read (every entry, label and content, beside the
    // profile editors) and the ONE member write path (the settings save;
    // removedLabels is the member's explicit removal — member-only and
    // audited hub-side; the agent's tool family adds and updates only,
    // so the removal rides only here). The save applies from the agent's
    // next turn.
    loadImportantInfo: () => request(connection(), "agent/me/important-info"),
    saveImportantInfo: ({ entries, removedLabels } = {}) => request(connection(), "agent/me/important-info", {
      method: "PUT",
      body: JSON.stringify({
        entries: (Array.isArray(entries) ? entries : []).map((row) => ({ label: String(row?.label ?? ""), value: String(row?.value ?? "") })),
        ...(Array.isArray(removedLabels) && removedLabels.length > 0 ? { removedLabels: removedLabels.map((row) => String(row ?? "")) } : {}),
      }),
    }),

    // PORCH-211 (pair 9, ac-2): the timezone controller of record — the
    // account self view carries the member's timezone of record; the
    // settings save writes it (browser-seeded at first view, member-
    // editable). The profile's timezone system key and every per-turn
    // composition read this single value live from the next turn.
    loadMyAccount: () => request(connection(), "identity/accounts/me"),
    saveTimezone: (timezone) => request(connection(), "identity/account/timezone", {
      method: "POST", body: JSON.stringify({ did: active.identity?.id, timezone }),
    }),

    // PORCH-165/172: the member agent's conversation — the conversations
    // list (a projection over the runtime session index), one
    // conversation's page-bounded history, a fresh conversation, the
    // member rename, and one send per turn (the send names the conversation
    // it rides). The typed degradation (E_PROVIDER_DEGRADED, 503) rides the
    // thrown error's code and renders NAMED in the pane — never a silent
    // fallback. PORCH-176: the fork left the surface (topics are the
    // conversation organization of record); the topics of record read the
    // runtime topic model through the one store.
    loadConversations: () => request(connection(), "agent/me/conversations"),
    // PORCH-242: the channel-destination enumeration the delivery editors'
    // pickers ride (jobs-editor-model.js destinationCandidates) — the
    // member's own conversations plus the groups they hold, the exact
    // families the write path can deliver to live. A failed read resolves
    // its family empty on the client — never an option the picker cannot
    // back.
    loadDestinations: async () => {
      const [conversationsRead, groupsRead] = await Promise.all([
        request(connection(), "agent/me/conversations").catch(() => null),
        request(connection(), "social/groups").catch(() => null),
      ]);
      return destinationCandidates(conversationsRead, groupsRead);
    },
    loadConversationEntries: (conversationId, { before, topic } = {}) => {
      const params = new URLSearchParams();
      if (before) params.set("before", enc(before));
      // PORCH-235: the deep link's topic pointer of record rides the same
      // read (the member-scoped entries route).
      if (topic) params.set("topic", enc(topic));
      const qs = params.toString();
      return request(connection(), `agent/me/conversations/${enc(conversationId)}/entries${qs ? `?${qs}` : ""}`);
    },
    startConversation: (label = null) => request(connection(), "agent/me/conversations", {
      method: "POST", body: JSON.stringify({ label: label ?? null }),
    }),
    renameConversation: (conversationId, label) => request(connection(), `agent/me/conversations/${enc(conversationId)}`, {
      method: "PUT", body: JSON.stringify({ label: String(label ?? "") }),
    }),
    // PORCH-288: the member delete of record — the hub's audited delete,
    // the confirm riding the body ({ confirm: true }); there is no bare
    // unconfirmed delete path, so the UI contract (an explicit confirm act
    // behind the dialog) is the only way this action composes.
    deleteConversation: (conversationId) => request(connection(), `agent/me/conversations/${enc(conversationId)}`, {
      method: "DELETE", body: JSON.stringify({ confirm: true }),
    }),
    loadTopics: () => request(connection(), "agent/me/topics"),
    // PORCH-212: the member projects vertical — the panel's list of
    // record, the create, and the membership writes (the conversations
    // ride the sessions model's real ids). Every write is member-scoped
    // and additive to the conversation envelope family; the hub's
    // refusals render verbatim.
    loadProjects: () => request(connection(), "agent/me/projects"),
    createProject: (name) => request(connection(), "agent/me/projects", {
      method: "POST", body: JSON.stringify({ name: String(name ?? "") }),
    }),
    addProjectConversation: (projectId, conversationId) => request(connection(), `agent/me/projects/${enc(projectId)}/conversations`, {
      method: "POST", body: JSON.stringify({ conversationId }),
    }),
    removeProjectConversation: (projectId, conversationId) =>
      request(connection(), `agent/me/projects/${enc(projectId)}/conversations/${enc(conversationId)}`, { method: "DELETE" }),
    // PORCH-181: the REST message-send action retired from the wire — the
    // pane's sends ride the socket plane (the conversationSend /
    // conversationStop seam the app-scope stream exposes), never an HTTP
    // response body.

    // PORCH-190, amended PORCH-239: the workspace — the standard file
    // browser's tree read (the member's real paths, the browsing surface
    // of record), the intake (a file handed over in conversation: its
    // answer carries the landed file's path the NEXT send composes as
    // attachment), the member's card rename and delete (through the hub's
    // jailed storage seam), and the authorized serving route (view +
    // download ride the blob lane — never an anchor href, per PORCH-225).
    loadWorkspaceTree: () => request(connection(), "agent/me/workspace/tree"),
    renameWorkspaceFile: (path, name) => request(connection(), "agent/me/workspace/file", {
      method: "PUT", body: JSON.stringify({ path, name }),
    }),
    // PORCH-248: the member-acting move route — the drag's drop composes the
    // destination (folder + name, or the bare name at the root) and the ONE
    // jailed seam move the agent's workspace_move tool uses executes.
    moveWorkspaceFile: (path, destination) => request(connection(), "agent/me/workspace/move", {
      method: "PUT", body: JSON.stringify({ path, destination }),
    }),
    deleteWorkspaceFile: (path) => request(connection(), `agent/me/workspace/file?path=${enc(path)}`, {
      method: "DELETE",
    }),
    intakeWorkspaceFile: async (file, sessionId = null) => {
      if (!file || typeof file.arrayBuffer !== "function") throw new Error("Choose a file to hand to your agent.");
      // PORCH-218: the intake is the binary lane of record — raw file bytes
      // with the name/mime/session in headers (the migration lane's shape).
      // The base64-in-JSON body met the hub's app-wide JSON limit and 413'd
      // every real file above ~73 KB; raw bytes need no intermediate encoding.
      const bytes = await file.arrayBuffer();
      return request(connection(), "agent/me/workspace/files", {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "x-workspace-file-name": encodeURIComponent(file.name || "file"),
          ...(typeof file.type === "string" && file.type ? { "x-workspace-file-mime": file.type } : {}),
          ...(sessionId ? { "x-workspace-session": String(sessionId) } : {}),
        },
        body: bytes,
      });
    },
    workspaceFileBytes: (path, mode = "view") => authorizedBlob(
      connection(),
      `agent/me/workspace/file?path=${enc(path)}&mode=${mode === "download" ? "download" : "view"}`,
    ),
    // PORCH-240: the html view-click of record — the bearer session mints
    // the member-bound serving grant (the reply's cookie carries it) and
    // returns the member-scoped URL the member's browser opens in a new
    // tab; the page and its references ride the same origin-root serving
    // family, member-scoped.
    workspaceHtmlLink: (path) => request(connection(), "agent/me/workspace/html-link", {
      method: "POST", body: JSON.stringify({ path }),
    }),

    // PORCH-190 → PORCH-274: the quotas and grant states ride the merged
    // roster projection (loadAgentRoster → GET agent/roster); no second
    // per-member governance list exists. The ONE quota write (positive
    // bytes or a clear with null) and the one grant flip stay — the
    // verticals' single write paths, called from the roster rows.
    setWorkspaceQuota: (memberId, quotaBytes) => request(connection(), `agent/workspace-governance/${enc(memberId)}/quota`, {
      method: "PUT", body: JSON.stringify({ quotaBytes }),
    }),
    // PORCH-252: the owner's per-member local-network grant/revoke write —
    // the flip the roster row's Grant/Revoke controls call.
    setLocalNetworkGrant: (memberId, granted) => request(connection(), `agent/workspace-governance/${enc(memberId)}/local-network`, {
      method: "PUT", body: JSON.stringify({ granted }),
    }),

    // PORCH-306: the Lux enablement family — every write rides the ONE lux
    // vertical hub-side. The owner's global toggle (the whole household) and
    // the owner's per-member toggle land on the roster's surfaces; the
    // member's own self-toggle rides the composed /me surface (the response
    // reports the composed state and its layer facts, never an owner
    // attribution member-side).
    setLuxGlobal: (enabled) => request(connection(), "agent/lux", {
      method: "PUT", body: JSON.stringify({ enabled: Boolean(enabled) }),
    }),
    setLuxMember: (memberId, enabled) => request(connection(), `agent/lux/${enc(memberId)}`, {
      method: "PUT", body: JSON.stringify({ enabled: Boolean(enabled) }),
    }),
    loadMyLux: () => request(connection(), "agent/me/lux"),
    setMyLux: (enabled) => request(connection(), "agent/me/lux", {
      method: "PUT", body: JSON.stringify({ enabled: Boolean(enabled) }),
    }),

    // PORCH-201: the member's jobs tab — cut over to the ONE jobs engine's
    // own vertical (the list read at /jobs and the three management writes
    // at /jobs/:jobId). The engine's row projection carries what (the
    // title), when (the schedule + its plain readback), and the next run;
    // pause/resume ride the active flag. Every write is owner-scoped; the
    // hub's refusals render verbatim (never silently, never invented
    // client-side).
    loadJobs: () => request(connection(), "jobs"),
    // PORCH-244 (silent runs are member-visible): the drawer's run history
    // read — the engine's own GET /jobs/:jobId/runs vertical, the same
    // runs read the Automations surface serves; one read per expansion and
    // per run envelope for the expanded job, never a parallel store.
    loadJobRuns: (jobId) => request(connection(), `jobs/${enc(jobId)}/runs?limit=20`),
    // PORCH-202 (the reopened schedule editor, Brian, Dec 2026): the
    // editor's class controls resolve into the STRUCTURED recurrence spec
    // of record client-side (jobs-editor-model.js specOfEditorDraft) and
    // the spec rides the wire as-is — no free-text schedule exists on the
    // jobs surface, nothing re-parses. The draft's zone (create: the
    // browser timezone — the job's zone of record) and the two delivery
    // switches (the config object only; execution is PORCH-204's carrier)
    // ride beside it.
    createJob: ({ title, instructions, schedule, timezone, delivery } = {}) => {
      return request(connection(), "jobs", {
        method: "POST", body: JSON.stringify({
          title: typeof title === "string" ? title : null,
          instructions: typeof instructions === "string" ? instructions : null,
          schedule: schedule ?? null,
          action: "agent-check",
          ...(timezone ? { timezone } : {}),
          ...(delivery ? { delivery } : {}),
        }),
      });
    },
    pauseJob: (jobId) => request(connection(), `jobs/${enc(jobId)}`, {
      method: "PUT", body: JSON.stringify({ active: false }),
    }),
    resumeJob: (jobId, timezone = null) => request(connection(), `jobs/${enc(jobId)}`, {
      method: "PUT", body: JSON.stringify({ active: true, ...(timezone ? { timezone } : {}) }),
    }),
    editJob: (jobId, { title, instructions, schedule, timezone, delivery } = {}) => {
      return request(connection(), `jobs/${enc(jobId)}`, {
        method: "PUT", body: JSON.stringify({
          // PORCH-202: the display title rides its own field — the editor's
          // separate short name, never instruction text.
          ...(typeof title === "string" ? { title } : {}),
          ...(typeof instructions === "string" ? { instructions } : {}),
          ...(schedule ? { schedule } : {}),
          ...(timezone ? { timezone } : {}),
          ...(delivery ? { delivery } : {}),
        }),
      });
    },
    // PORCH-202 (the drawer pair 2 pre-save preview): the draft spec
    // resolves through the engine's own scheduler resolution — the
    // plain-language readback + the next run in the job's zone; the one
    // source, never a client-side reimplementation.
    previewJobSchedule: ({ schedule, timezone } = {}) => {
      return request(connection(), "jobs/schedule-preview", {
        method: "POST", body: JSON.stringify({
          schedule: schedule ?? null,
          ...(timezone ? { timezone } : {}),
        }),
      });
    },
    deleteJob: (jobId) => request(connection(), `jobs/${enc(jobId)}`, { method: "DELETE" }),

    // PORCH-174 → PORCH-210: agent personality, member-shaped — the
    // per-key editor's read and the ONE write path (the confirmed KVP set
    // serializing into the newest versioned instance; the guided flow's
    // confirm rides the audited update_my_personality tool over the same
    // seam). The latest applies live; no second mechanism, no admin path.
    // PORCH-221: removedKeys is the member's explicit per-key removal
    // (ruling 18) — the agent-tool seam refuses it, so it rides only here.
    loadPersonality: () => request(connection(), "agent/me/personality"),
    savePersonality: ({ keys, removedKeys } = {}) => request(connection(), "agent/me/personality", {
      method: "PUT",
      body: JSON.stringify({
        keys: (Array.isArray(keys) ? keys : []).map((row) => ({ key: String(row?.key ?? ""), value: String(row?.value ?? "") })),
        ...(Array.isArray(removedKeys) && removedKeys.length > 0 ? { removedKeys: removedKeys.map((row) => String(row ?? "")) } : {}),
      }),
    }),

    // PORCH-182: the topic tri-state curation of record — remember (promote
    // to carry-forward), set-down (stop the carry), retire (deprecate), and
    // the member-only un-retire. Each write rides the one runtime curation
    // path with its manual-set guards; the member's choices are protected
    // hub-side. The retired member memory view (PORCH-173's honest panel)
    // died with the surface rebuild — one store, no parallel surface.
    curateTopic: (topic, action) => request(connection(), "agent/me/memory/topics", {
      method: "POST", body: JSON.stringify({ topic: String(topic ?? ""), action: String(action ?? "") }),
    }),

    // PORCH-162: the discovery-led create-profile flow — every scan rides
    // the hub's own discovery service; the confirm write turns the picked
    // candidate (or the labeled advanced hand-entry) into the endpoint of
    // record the profile references. No address is ever typed to create.
    loadDiscovery: () => request(connection(), "agent/discovery/inference"),
    confirmDiscoveryEndpoint: (candidate) => request(connection(), "agent/discovery/endpoints", {
      method: "POST",
      body: JSON.stringify({
        providerClass: candidate?.providerClass ?? "",
        serviceAddress: candidate?.serviceAddress ?? null,
        serviceIdentity: candidate?.serviceIdentity ?? null,
        models: Array.isArray(candidate?.models) ? candidate.models : [],
        source: candidate?.source === "advanced" ? "advanced" : "discovery",
      }),
    }),

    // PORCH-164: LLM Settings endpoint management — the SAME endpoint
    // vertical every write rides hub-side. The add carries the credential
    // text exactly once; the hub lands a secret REFERENCE and never record
    // text. The address is typed here only, by the hub admin.
    loadEndpoints: () => request(connection(), "agent/endpoints"),
    addEndpoint: (draft) => request(connection(), "agent/endpoints", {
      method: "POST",
      body: JSON.stringify({
        providerClass: draft?.providerClass ?? "",
        serviceAddress: (draft?.serviceAddress ?? "").trim() || null,
        serviceIdentity: (draft?.name ?? "").trim() || null,
        models: Array.isArray(draft?.models) ? draft.models.map(String) : [],
        source: draft?.source === "discovery" ? "discovery" : "manual",
        ...(String(draft?.credential ?? "").trim() ? { credential: String(draft.credential).trim() } : {}),
      }),
    }),
    updateEndpoint: (endpointId, draft) => request(connection(), `agent/endpoints/${enc(endpointId)}`, {
      method: "PUT",
      body: JSON.stringify({
        name: (draft?.name ?? "").trim() || null,
        serviceAddress: (draft?.serviceAddress ?? "").trim() || null,
        models: Array.isArray(draft?.models) ? draft.models.map(String) : [],
        ...(String(draft?.credential ?? "").trim() ? { credential: String(draft.credential).trim() } : {}),
      }),
    }),
    removeEndpoint: (endpointId) =>
      request(connection(), `agent/endpoints/${enc(endpointId)}`, { method: "DELETE" }),

    // PORCH-304: Setup & Diagnostics — the shared progress record's later
    // home. The reads and owner-gated writes ride the hub's setup surface;
    // the live setup stream's credential read rides the connection's own
    // device-bound token.
    loadSetupProgress: () => request(connection(), "setup/progress"),
    setSetupPath: (path) => request(connection(), "setup/path", {
      method: "POST", body: JSON.stringify({ path: path === "assisted" ? "assisted" : "wizard" }),
    }),
    declareSetupAccess: (input) => request(connection(), "setup/access", {
      method: "POST", body: JSON.stringify(input ?? {}),
    }),
    noteSetupModel: (by) => request(connection(), "setup/model", {
      method: "POST", body: JSON.stringify({ by: String(by ?? "wizard") }),
    }),
    setupAuth: () => (active?.identityToken ? { token: active.identityToken } : null),
    setupOrigin: () => new URL(active?.url || window.location.origin).origin,

    // The hub-admin surface: profile definitions with provider class and
    // model named; the availability flip (memberSelectable); assignments to
    // an agent type or member with the explicit unassigned state; revocation.
    loadAdminProfiles: () => request(connection(), "agent/profiles"),
    defineProfile: (profile) => request(connection(), "agent/profiles", {
      method: "POST",
      body: JSON.stringify({
        name: profile?.name ?? "",
        providerClass: profile?.providerClass ?? "",
        modelId: profile?.modelId ?? "",
        endpointRef: (profile?.endpointRef ?? "") || null,
        memberSelectable: profile?.memberSelectable !== false,
        visionInput: Boolean(profile?.visionInput),
        // PORCH-251: the declaration provenance — "discovered" when the
        // define flow pre-filled from the probe's learning, "hand" otherwise.
        capabilitySource: profile?.capabilitySource === "discovered" ? "discovered" : "hand",
        // PORCH-305: the ordered backup ENTRIES the define flow carries
        // beside the capability declarations — provider/model/endpoint
        // choices typed like the primary (never profile references: the
        // retired shape refuses hub-side with copy pointing at the
        // conversion review, and this editor never submits it); empty falls
        // out to the server's own empty-set default.
        ...(fallbackEntriesPayload(profile?.fallbackEntries).length > 0
          ? { fallbackEntries: fallbackEntriesPayload(profile.fallbackEntries) }
          : {}),
      }),
    }),
    // TS 2's edit law: the profile's stored editable fields change through
    // the edit verb inside the define/edit write family — audited from→to
    // hub-side, published live, omitted fields unchanged, and the ordered
    // backup set rides the same entries the define flow writes.
    updateProfile: (profileId, draft) => request(connection(), `agent/profiles/${enc(profileId)}`, {
      method: "PUT",
      body: JSON.stringify({
        name: draft?.name,
        providerClass: draft?.providerClass,
        modelId: draft?.modelId,
        endpointRef: draft?.endpointRef ?? null,
        memberSelectable: draft?.memberSelectable !== false,
        visionInput: Boolean(draft?.visionInput),
        capabilitySource: draft?.capabilitySource === "discovered" ? "discovered" : "hand",
        fallbackEntries: fallbackEntriesPayload(draft?.fallbackEntries),
      }),
    }),
    setProfileAvailability: (profileId, memberSelectable) =>
      request(connection(), `agent/profiles/${enc(profileId)}/availability`, {
        method: "PUT", body: JSON.stringify({ memberSelectable: Boolean(memberSelectable) }),
      }),
    // PORCH-209: the vision declaration flip (audited) — a profile whose
    // model receives image input must declare it, or the turn's media never
    // rides. The flip corrects a profile's declaration live.
    setProfileVision: (profileId, visionInput) =>
      request(connection(), `agent/profiles/${enc(profileId)}/vision-input`, {
        method: "PUT", body: JSON.stringify({ visionInput: Boolean(visionInput) }),
      }),
    // PORCH-281 → PORCH-305: the fallback-set write of record — the ordered
    // backup ENTRIES the profile's degraded primary walks, admin-gated
    // hub-side. The body carries the ordered provider/model/endpoint entries
    // only; every deeper law (the endpoint record's existence, posture) and
    // the retired profile-reference shape's refusal (which points at the
    // conversion review) is the hub's, and it renders verbatim.
    setProfileFallback: (profileId, fallbackEntries) =>
      request(connection(), `agent/profiles/${enc(profileId)}/fallback-set`, {
        method: "PUT", body: JSON.stringify({ fallbackEntries: fallbackEntriesPayload(fallbackEntries) }),
      }),
    // PORCH-305: the fallback-conversion review — the read of the stored
    // profile-reference backup sets with each ref's proposed concrete
    // entry, and the ONE write that lands ONLY the rows the admin reviewed
    // and submitted (each audited per profile hub-side).
    loadFallbackConversions: () => request(connection(), "agent/profiles/fallback-conversions"),
    applyFallbackConversions: (conversions) => request(connection(), "agent/profiles/fallback-conversions", {
      method: "PUT",
      body: JSON.stringify({
        conversions: (Array.isArray(conversions) ? conversions : []).map((row) => ({
          profileId: String(row?.profileId ?? ""),
          entries: fallbackEntriesPayload(row?.entries),
        })),
      }),
    }),
    // PORCH-305: the owner-connected Big-3 providers — the honest rows read
    // (states and the hub's verbatim reasons/flags, never a token), the
    // connect that opens the provider's authorize URL (anthropic carries the
    // owner's registered OAuth client id with the call; openai/xai take
    // none), and the guarded removal whose refusal names the referencing
    // profiles verbatim.
    loadConnectedProviders: () => request(connection(), "agent/connected-providers"),
    connectProvider: (providerId, clientId) => request(connection(), `agent/connected-providers/${enc(providerId)}/connect`, {
      method: "POST",
      body: JSON.stringify(String(clientId ?? "").trim() ? { clientId: String(clientId).trim() } : {}),
    }),
    // PORCH-326: the model-discovery re-run of record (the endpoint row's
    // retry affordance) — the hub re-runs the provider's own listing and the
    // endpoint's model list + discovery stamp update to exactly what it
    // answered; the refusal renders verbatim.
    rediscoverProviderModels: (providerId) =>
      request(connection(), `agent/connected-providers/${enc(providerId)}/rediscover`, { method: "POST", body: JSON.stringify({}) }),
    removeConnectedProvider: (providerId) =>
      request(connection(), `agent/connected-providers/${enc(providerId)}`, { method: "DELETE" }),
    // PORCH-169: guarded profile removal — the hub's refusal names every
    // referencing assignment or family setting in plain language and renders
    // in place on the profile list.
    deleteProfile: (profileId) =>
      request(connection(), `agent/profiles/${enc(profileId)}`, { method: "DELETE" }),
    loadAssignments: ({ agentType } = {}) =>
      request(connection(), `agent/assignments${agentType ? `?agentType=${enc(agentType)}` : ""}`),
    assignProfile: (target, profileId) => request(connection(), "agent/assignments", {
      method: "POST", body: JSON.stringify({ target, profileId }),
    }),
    revokeAssignment: (assignmentId) =>
      request(connection(), `agent/assignments/${enc(assignmentId)}`, { method: "DELETE" }),
    // PORCH-187: owner roster actions. The assignment write deliberately
    // remains the existing POST /agent/assignments path.
    loadAgentRoster: () => request(connection(), "agent/roster"),
    renameRosterAgent: (memberId, name) => request(connection(), `agent/roster/${enc(memberId)}/name`, {
      method: "PUT", body: JSON.stringify({ name: String(name ?? "") }),
    }),
    // PORCH-283: the owner context-control writes of record — the budget
    // number and the per-part caps-table numbers ONLY (numbers in,
    // numbers out; no member context content ever rides these paths).
    setRosterContextBudget: (memberId, budget) => request(connection(), `agent/roster/${enc(memberId)}/context-budget`, {
      method: "PUT", body: JSON.stringify({ budget }),
    }),
    setRosterContextAllotments: (memberId, allotments) => request(connection(), `agent/roster/${enc(memberId)}/context-allotments`, {
      method: "PUT", body: JSON.stringify({ allotments }),
    }),
    migrateRosterAgent: async (memberId, file) => {
      if (!file || typeof file.arrayBuffer !== "function") throw new Error("Choose a workspace zip first.");
      return request(connection(), `agent/roster/${enc(memberId)}/migrate`, {
        method: "POST",
        headers: {
          "content-type": "application/zip",
          "x-workspace-file-name": file.name || "workspace.zip",
        },
        body: await file.arrayBuffer(),
      });
    },
    // PORCH-258: the migration view's read seam — the member's migration
    // rows with their detail records, ided by the one-line state's row.
    loadMigrationRows: (memberId, id = "all") =>
      request(connection(), `agent/roster/${enc(memberId)}/migrations/${enc(String(id ?? "all"))}`),
    createRosterAgent: (memberId, name) => request(connection(), "agent/agents", {
      method: "POST", body: JSON.stringify({ memberId, name: String(name ?? "") }),
    }),

    // PORCH-200: the owner Tools surface — the families' read (gate + dependency
    // state + capability + activity + provisioning status in ONE read off the
    // pair-1 documents), the ONE gate flip (the existing pair-1 write path —
    // no new gate semantics), and the provision trigger (the hub's own
    // runtime-setup provisioning for one dependency; owner-authenticated).
    loadToolSurface: () => request(connection(), "agent/tool-gates"),
    setToolGate: (toolKey, enabled) => request(connection(), `agent/tool-gates/${enc(toolKey)}`, {
      method: "PUT", body: JSON.stringify({ enabled: Boolean(enabled) }),
    }),
    provisionToolDependency: (dependency) => request(connection(), "agent/tool-gates/provision", {
      method: "POST", body: JSON.stringify({ dependency: String(dependency ?? "") }),
    }),


    // The family organizer's narrowing surface — the ONE parental write
    // (rendered by FamilyCard in home.jsx via these same actions; no parental
    // profile control exists anywhere else).
    loadNarrowing: (familyId, memberId) =>
      request(connection(), `agent/families/${enc(familyId)}/members/${enc(memberId)}/permitted-profiles`),
    setNarrowing: (familyId, memberId, profileIds) =>
      request(connection(), `agent/families/${enc(familyId)}/members/${enc(memberId)}/permitted-profiles`, {
        method: "POST", body: JSON.stringify({ profileIds: Array.isArray(profileIds) ? profileIds : [] }),
      }),

    // PORCH-312: the standing interface's reads and admin rows — every one
    // rides the Torch REST surface the owner console composes; the reads
    // are chat-access gated hub-side (owner + owner-granted delegates only,
    // one audited plain-language refusal family rendered verbatim).
    loadTorchStatus: () => request(connection(), "agent/me/torch"),
    loadTorchConversations: () => request(connection(), "agent/me/torch/conversations"),
    loadTorchEntries: (conversationId, { before = null, topic = null } = {}) =>
      request(connection(), torchEntriesQuery(conversationId, before, topic)),
    // PORCH-319: the standing surface's conversation writes ride the ONE
    // conversation write family keyed to torch:hub (the same machinery the
    // member pane's own actions rides) — confirm-then-delete at the surface's
    // dialog, the label write the member rename rides.
    startTorchConversation: (label = null) =>
      request(connection(), "agent/me/torch/conversations", {
        method: "POST", body: JSON.stringify({ label: label ?? null }),
      }),
    renameTorchConversation: (conversationId, label) =>
      request(connection(), `agent/me/torch/conversations/${enc(conversationId)}`, {
        method: "PUT", body: JSON.stringify({ label: String(label ?? "") }),
      }),
    deleteTorchConversation: (conversationId, confirm = false) =>
      request(connection(), `agent/me/torch/conversations/${enc(conversationId)}`, {
        method: "DELETE", body: JSON.stringify({ confirm: confirm === true }),
      }),
    loadTorchTopics: () => request(connection(), "agent/me/torch/topics"),
    loadTorchProjects: () => request(connection(), "agent/me/torch/projects"),
    loadTorchWorkspaceTree: () => request(connection(), "agent/me/torch/workspace/tree"),
    loadTorchJobs: () => request(connection(), "agent/me/torch/jobs"),
    loadTorchGrants: () => request(connection(), "agent/me/torch/grants"),
    setTorchGrant: (memberId, granted) =>
      request(connection(), `agent/me/torch/grants/${enc(memberId)}`, {
        method: "PUT", body: JSON.stringify({ granted: Boolean(granted) }),
      }),
    // PORCH-330: the approval-control family — the ledger read (the
    // control's status of record on attach) and the decision write (the
    // Approve/Decline row's PUT; the ONE approval write route the gate's
    // ledger evaluates, audited `torch-approval-decision`).
    loadTorchApprovals: () => request(connection(), "agent/me/torch/approvals"),
    decideTorchApproval: (approvalId, approved) =>
      request(connection(), `agent/me/torch/approvals/${enc(approvalId)}`, {
        method: "PUT", body: JSON.stringify({ approved: Boolean(approved) }),
      }),
  };
}
