// PORCH-150: the Agent tab's wire half — one `request(connection, "agent/…")`
// per action over the family model-profile surfaces. The agent module rides
// the hub's SAME identity perimeter as the family organizer: every call uses
// the SAME open identity's own session token (the home-actions
// identityConnection pattern — never the home module's device signing), the
// hub verifies each session and refuses anything beyond it with plain
// language the screens render verbatim. All screen-testable logic lives in
// agent-model.js. No parallel enforcement, ever: every write rides
// PORCH-148's one assignment path.

import { request } from "./api.js";

const enc = encodeURIComponent;

function identityConnection(active) {
  if (!active?.url || !active.identityToken || !active.identity?.id) {
    throw new Error("Open your connected identity on this device first.");
  }
  return { ...active, token: active.identityToken };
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

    // PORCH-165/172: the member agent's conversation — the conversations
    // list (a projection over the runtime session index), one
    // conversation's page-bounded history, a fresh conversation, the
    // member rename, the fork from any point, and one send per turn (the
    // send names the conversation it rides). The typed degradation
    // (E_PROVIDER_DEGRADED, 503) rides the thrown error's code and renders
    // NAMED in the pane — never a silent fallback.
    loadConversations: () => request(connection(), "agent/me/conversations"),
    loadConversationEntries: (conversationId, { before } = {}) =>
      request(connection(), `agent/me/conversations/${enc(conversationId)}/entries${before ? `?before=${enc(before)}` : ""}`),
    startConversation: (label = null) => request(connection(), "agent/me/conversations", {
      method: "POST", body: JSON.stringify({ label: label ?? null }),
    }),
    renameConversation: (conversationId, label) => request(connection(), `agent/me/conversations/${enc(conversationId)}`, {
      method: "PUT", body: JSON.stringify({ label: String(label ?? "") }),
    }),
    forkConversation: (conversationId, throughEntryId) => request(connection(), `agent/me/conversations/${enc(conversationId)}/fork`, {
      method: "POST", body: JSON.stringify({ throughEntryId: String(throughEntryId ?? "") }),
    }),
    sendMessage: (text, sessionId, guided = false) => request(connection(), "agent/me/conversation/messages", {
      method: "POST", body: JSON.stringify({ text: String(text ?? ""), ...(sessionId ? { session: String(sessionId) } : {}), ...(guided ? { guided: true } : {}) }),
    }),

    // PORCH-174: agent personality, member-shaped — the plain editor's read
    // and the ONE write path (the guided flow's confirm and this editor's
    // save both ride it). The latest versioned instance applies live; no
    // second mechanism, no admin path.
    loadPersonality: () => request(connection(), "agent/me/personality"),
    savePersonality: ({ description, guidance } = {}) => request(connection(), "agent/me/personality", {
      method: "PUT", body: JSON.stringify({ description: String(description ?? ""), ...(Array.isArray(guidance) ? { guidance: guidance.map(String) } : {}) }),
    }),

    // PORCH-173: member memory management — the honest view (full history,
    // remembered topics with attribution, essentials) and the member's own
    // remember/set-down writes ("agent remembers this topic"). The member's
    // choices of record are protected from agent curation hub-side.
    loadMemory: ({ before } = {}) =>
      request(connection(), `agent/me/memory${before ? `?before=${enc(before)}` : ""}`),
    rememberTopic: (topic) => request(connection(), "agent/me/memory/topics", {
      method: "POST", body: JSON.stringify({ topic: String(topic ?? ""), action: "remember" }),
    }),
    setDownTopic: (topic) => request(connection(), "agent/me/memory/topics", {
      method: "POST", body: JSON.stringify({ topic: String(topic ?? ""), action: "set-down" }),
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
      }),
    }),
    setProfileAvailability: (profileId, memberSelectable) =>
      request(connection(), `agent/profiles/${enc(profileId)}/availability`, {
        method: "PUT", body: JSON.stringify({ memberSelectable: Boolean(memberSelectable) }),
      }),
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

    // The family organizer's narrowing surface — the ONE parental write
    // (rendered by FamilyCard in home.jsx via these same actions; no parental
    // profile control exists anywhere else).
    loadNarrowing: (familyId, memberId) =>
      request(connection(), `agent/families/${enc(familyId)}/members/${enc(memberId)}/permitted-profiles`),
    setNarrowing: (familyId, memberId, profileIds) =>
      request(connection(), `agent/families/${enc(familyId)}/members/${enc(memberId)}/permitted-profiles`, {
        method: "POST", body: JSON.stringify({ profileIds: Array.isArray(profileIds) ? profileIds : [] }),
      }),
  };
}
