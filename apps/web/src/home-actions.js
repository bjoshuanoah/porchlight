// PORCH-137: the Home tab's wire half — one `request(connection, "home/…")`
// per action, signed writes riding the device signing (the same
// member-actions shape: Ed25519 base64url over the canonical payload, the
// body `{ payload, signature }`, the did/deviceId from the open connection
// row). All screen-testable logic lives in home-model.js.

import { request } from "./api.js";
import { signDevicePayload } from "./device.js";

const enc = encodeURIComponent;

function requireConnection(active) {
  // The home plane verifies the device-bound IDENTITY session server-side
  // (verifyAccessTokenWithDevice), so every home call presents the open
  // identity's own token — the agent-actions pattern — never the membership
  // session (membership tokens 401 here: E_MUST_SIGN_IN gate everywhere).
  if (!active?.url || !active.identityToken || !active.identity?.id || !active.deviceId) {
    throw new Error("Connect this device to your family's hub to manage your home.");
  }
  return { ...active, token: active.identityToken };
}

export function createHomeActions(active, { navigate: _navigate } = {}) {
  // The Home tab does not route on its own (switching homes swaps the view
  // in place); navigate is accepted for action-factory parity and left
  // unused deliberately.
  const sign = async (payload) => {
    const connection = requireConnection(active);
    return signDevicePayload(new URL(connection.url).origin, connection.identity.id, connection.deviceId, payload);
  };

  async function signed(path, payload, method = "POST") {
    const connection = requireConnection(active);
    const signature = await sign(payload);
    return request(connection, path, { method, body: JSON.stringify({ payload, signature }) });
  }

  // The identity plane (family organizer) rides the SAME open identity's
  // own session token — the established pattern for identity/… writes in
  // this app (device.js, main.jsx) — never the home module's device signing.
  function identityConnection() {
    if (!active?.url || !active.identityToken || !active.identity?.id) {
      throw new Error("Open your connected identity on this device first.");
    }
    return { ...active, token: active.identityToken };
  }

  function jsonPost(path, body) {
    return request(identityConnection(), path, { method: "POST", body: JSON.stringify(body) });
  }

  return {
    loadHomes: () => request(requireConnection(active), "home/homes"),

    createHome: (name) => signed("home/homes", { name: String(name ?? "").trim() }),

    renameHome: (homeId, name) => signed(
      `home/homes/${enc(homeId)}`,
      { name: String(name ?? "").trim() },
      "PUT",
    ),

    loadHome: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}`),

    createArea: (homeId, { name, kind, order } = {}) => signed(
      `home/homes/${enc(homeId)}/areas`,
      order == null ? { name, kind } : { name, kind, order },
    ),

    renameArea: (areaId, patch = {}) => signed(`home/areas/${enc(areaId)}`, patch, "PUT"),

    registerDevice: (homeId, { name, areaId, capabilities, adapter } = {}) => signed(
      `home/homes/${enc(homeId)}/devices`,
      { name, areaId, capabilities: Array.isArray(capabilities) ? capabilities : [], adapter },
    ),

    // PORCH-161: discovery-first onboarding — the POST scan reads the hub's
    // fresh scan (owner-only hub-side), and the signed confirm is the ONE
    // write that joins a discovered device (nothing auto-joins). The scan
    // rides the open identity session; the confirm rides the device-signed
    // write envelope like every other home mutation.
    discoverDevices: (homeId) => request(
      requireConnection(active),
      `home/homes/${enc(homeId)}/devices/discovery`,
      { method: "POST" },
    ),

    confirmDiscoveredDevice: (homeId, draft = {}) => {
      const payload = { ...draft };
      for (const key of Object.keys(payload)) {
        if (payload[key] === undefined) delete payload[key];
      }
      return signed(`home/homes/${enc(homeId)}/devices/discovery/confirm`, payload);
    },

    updateDevice: (deviceId, patch = {}) => signed(`home/devices/${enc(deviceId)}`, patch, "PUT"),
    refreshDeviceState: (homeId, deviceId) => request(
      requireConnection(active),
      `home/homes/${enc(homeId)}/devices/${enc(deviceId)}/state`,
    ),

    // The contract answers 200 confirmed / 502 E_DEVICE_UNREACHABLE (the
    // throw carries the device row on `body`) / 403 E_NOT_PERMITTED. The
    // screen classifies on `failure.code` — the machine never flips to
    // confirmed from anything but this resolved response.
    sendDeviceCommand: (deviceId, command) => signed(`home/devices/${enc(deviceId)}/command`, { command }),

    runScene: (sceneId) => request(requireConnection(active), `home/scenes/${enc(sceneId)}/run`, { method: "POST" }),

    createScene: (homeId, { name, actions } = {}) => signed(
      `home/homes/${enc(homeId)}/scenes`,
      { name, actions: Array.isArray(actions) ? actions : [] },
    ),

    createAutomation: (homeId, { name, trigger, actions, enabled } = {}) => signed(
      `home/homes/${enc(homeId)}/automations`,
      {
        name,
        trigger,
        actions: Array.isArray(actions) ? actions : [],
        ...(enabled === undefined ? {} : { enabled: enabled === true }),
      },
    ),

    updateAutomation: (automationId, patch = {}) => signed(`home/automations/${enc(automationId)}`, patch, "PUT"),

    // PORCH-203: the jobs-engine Automations surface's reads and writes —
    // the ONE engine's rule vertical beside /api/jobs. The house scopes
    // every call (houseId), and these ride the open identity session
    // (plain Bearer, never the device signing): the owner gate resolves
    // server-side per call and refuses with its own plain copy.
    loadAutomations: (homeId) => request(requireConnection(active), `automations?houseId=${enc(homeId)}`),

    createAutomationRule: (homeId, draft = {}) => request(requireConnection(active), "automations", {
      method: "POST",
      body: JSON.stringify({ houseId: homeId, ...draft }),
    }),

    updateAutomationRule: (ruleId, homeId, patch = {}) => request(requireConnection(active), `automations/${enc(ruleId)}`, {
      method: "PUT",
      body: JSON.stringify({ houseId: homeId, ...patch }),
    }),

    deleteAutomationRule: (ruleId, homeId) => request(
      requireConnection(active),
      `automations/${enc(ruleId)}?houseId=${enc(homeId)}`,
      { method: "DELETE" },
    ),

    loadAutomationRuns: (ruleId, homeId, { limit, offset } = {}) => {
      const params = new URLSearchParams({ houseId: String(homeId ?? "") });
      if (limit != null) params.set("limit", String(limit));
      if (offset != null) params.set("offset", String(offset));
      return request(requireConnection(active), `automations/${enc(ruleId)}/runs?${params.toString()}`);
    },

    loadAudit: (homeId, { limit, offset } = {}) => {
      const params = new URLSearchParams();
      if (limit != null) params.set("limit", String(limit));
      if (offset != null) params.set("offset", String(offset));
      const suffix = params.toString() ? `?${params.toString()}` : "";
      return request(requireConnection(active), `home/homes/${enc(homeId)}/audit${suffix}`);
    },

    // Grants (PORCH-138): the owner's Access surface of record, the signed
    // visit write, the early revoke, and the acting parent's envelope
    // distribution. Exactly one of granteeDid / familyId names the visit.
    loadGrants: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}/grants`),

    createGrant: ({ homeId, granteeDid, familyId, scopes, expiresAt } = {}) => signed(
      `home/homes/${enc(homeId)}/grants`,
      {
        ...(familyId ? { familyId: String(familyId) } : { granteeDid: String(granteeDid ?? "") }),
        scopes: Array.isArray(scopes) ? scopes : [],
        expiresAt,
      },
    ),

    revokeGrant: ({ grantId } = {}) => signed(`home/grants/${enc(grantId)}/revoke`, {}),

    distributeGrant: ({ grantId, memberIdentityRef, scopes } = {}) => signed(
      `home/grants/${enc(grantId)}/distributions`,
      {
        memberIdentityRef: String(memberIdentityRef ?? ""),
        scopes: Array.isArray(scopes) ? scopes : [],
      },
    ),

    // Families (PORCH-138): the session-bound organizer surface — identity-plane
    // JSON writes, deliberately NOT device-signed.
    loadFamilies: () => request(identityConnection(), "identity/families"),

    createFamily: ({ name, parentIdentityRefs, memberIdentityRefs } = {}) => jsonPost("identity/families", {
      name: String(name ?? "").trim(),
      ...(Array.isArray(parentIdentityRefs)
        ? { parentIdentityRefs: parentIdentityRefs.map((did) => String(did).trim()).filter(Boolean) }
        : {}),
      ...(Array.isArray(memberIdentityRefs)
        ? { memberIdentityRefs: memberIdentityRefs.map((did) => String(did).trim()).filter(Boolean) }
        : {}),
    }),

    addFamilyMember: (familyId, did) => jsonPost(`identity/families/${enc(familyId)}/members`, { did: String(did ?? "").trim() }),

    removeFamilyMember: (familyId, did) => jsonPost(`identity/families/${enc(familyId)}/members/remove`, { did: String(did ?? "").trim() }),

    addFamilyParent: (familyId, did) => jsonPost(`identity/families/${enc(familyId)}/parents`, { did: String(did ?? "").trim() }),

    removeFamilyParent: (familyId, did) => jsonPost(`identity/families/${enc(familyId)}/parents/remove`, { did: String(did ?? "").trim() }),

    // PORCH-310: the administration seam — the family rename write and the
    // appended designation-history read (the hub refuses anyone but the
    // family's parents and its administrator).
    renameFamily: (familyId, name) => jsonPost(`identity/families/${enc(familyId)}/rename`, { name: String(name ?? "").trim() }),
    loadFamilyAudit: (familyId) => request(identityConnection(), `identity/families/${enc(familyId)}/audit`),

    // Cameras (PORCH-139): the bridge's surfaces — the association store's
    // reads, the owner's add/validate and recording controls, the scoped
    // view session (minted engine token + standing feed descriptors), and
    // the playback/event reads that render from the engine's contract.
    // PORCH-160: discovery-first camera onboarding — the POST scan reads the
    // hub's camera-class scan (owner-only hub-side), and the signed confirm
    // is the ONE write that joins a discovered camera (nothing auto-joins;
    // credentials ride the payload only when the camera demands them). The
    // scan rides the open identity session; the confirm rides the
    // device-signed write envelope like every other camera mutation.
    discoverCameras: (homeId) => request(
      requireConnection(active),
      `home/homes/${enc(homeId)}/cameras/discovery`,
      { method: "POST" },
    ),

    confirmDiscoveredCamera: (homeId, draft = {}) => {
      const payload = { ...draft };
      for (const key of Object.keys(payload)) {
        if (payload[key] === undefined) delete payload[key];
      }
      return signed(`home/homes/${enc(homeId)}/cameras/discovery/confirm`, payload);
    },

    // PORCH-170: the family engine pairing — the status read and the POST
    // scan ride the open identity session; pair (payload { engineId, code })
    // and unpair are the device-signed writes, the same envelope as the
    // camera discovery confirm. Pair refusals arrive as the code classes
    // (E_ENGINE_*); the view model renders them as earned states.
    engineStatus: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}/engine/status`),

    engineScan: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}/engine/scan`, { method: "POST" }),

    pairEngine: (homeId, { engineId, code } = {}) => signed(
      `home/homes/${enc(homeId)}/engine/pair`,
      { engineId: String(engineId ?? ""), code: String(code ?? "").trim() },
    ),

    unpairEngine: (homeId) => signed(`home/homes/${enc(homeId)}/engine/unpair`, {}),

    // PORCH-171: the storage question rides the bring-up wizard. The status
    // read and the write-test ride the open identity session; the answer
    // writes device-signed (the same envelope as engine pair) and lands the
    // same configuration of record the engine console owns.
    engineStorageStatus: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}/engine/storage`),

    engineStorageTest: (homeId, location) => request(requireConnection(active), `home/homes/${enc(homeId)}/engine/storage/test`, {
      method: "POST",
      body: JSON.stringify({ location: String(location ?? "").trim() }),
    }),

    engineStorageConfigure: (homeId, { primary, failover, eventRetentionDays } = {}) => {
      const answer = {
        primary: String(primary ?? "").trim(),
        ...(String(failover ?? "").trim() ? { failover: String(failover).trim() } : {}),
        ...(Number.isInteger(eventRetentionDays) && eventRetentionDays >= 1 ? { eventRetentionDays } : {}),
      };
      return signed(`home/homes/${enc(homeId)}/engine/storage`, answer);
    },

    loadCameras: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}/cameras`),

    openViewSession: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}/cameras/view`, { method: "POST" }),

    cameraHealth: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}/cameras/health`),

    addCamera: ({ homeId, name, areaId, rtsp } = {}) => signed(
      `home/homes/${enc(homeId)}/cameras`,
      { name: String(name ?? "").trim(), areaId: areaId ?? null, rtsp: String(rtsp ?? "").trim() },
    ),

    updateCamera: (cameraId, patch = {}) => signed(`home/cameras/${enc(cameraId)}`, patch),

    setCameraRecording: (cameraId, enabled) => signed(`home/cameras/${enc(cameraId)}/recording`, { enabled: enabled === true }),

    bulkCameraRecording: ({ homeId, enabled, cameraIds } = {}) => signed(
      `home/homes/${enc(homeId)}/cameras/recording`,
      {
        enabled: enabled === true,
        ...(Array.isArray(cameraIds) ? { cameraIds } : {}),
      },
    ),

    grantCameraAccess: ({ homeId, did } = {}) => signed(
      `home/homes/${enc(homeId)}/camera-access`,
      { did: String(did ?? "").trim() },
    ),

    loadCameraAccess: (homeId) => request(requireConnection(active), `home/homes/${enc(homeId)}/camera-access`),

    revokeCameraAccess: (accessId) => signed(`home/camera-access/${enc(accessId)}/revoke`, {}),

    loadTimeline: (homeId, { from, to, cameraId } = {}) => {
      const params = new URLSearchParams({ from: String(from), to: String(to) });
      if (cameraId) params.set("cameraId", String(cameraId));
      return request(requireConnection(active), `home/homes/${enc(homeId)}/timeline?${params.toString()}`);
    },

    seekCamera: (homeId, { cameraId, at } = {}) => {
      const params = new URLSearchParams({ cameraId: String(cameraId), at: String(at) });
      return request(requireConnection(active), `home/homes/${enc(homeId)}/seek?${params.toString()}`);
    },

    loadCameraEvents: (homeId, { limit, offset } = {}) => {
      const params = new URLSearchParams();
      if (limit != null) params.set("limit", String(limit));
      if (offset != null) params.set("offset", String(offset));
      const suffix = params.toString() ? `?${params.toString()}` : "";
      return request(requireConnection(active), `home/homes/${enc(homeId)}/events${suffix}`);
    },

    flagCameraEvent: (eventId) => request(requireConnection(active), `home/events/${enc(eventId)}/flag`, { method: "POST" }),
  };
}
