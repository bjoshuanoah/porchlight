// PORCH-140: the Overwatch tab's wire half — one `request(connection, "overwatch/…")`
// per action, riding the open identity's device-bound session token — the
// plane the hub verifies Overwatch with (agent-actions pattern; every
// Overwatch route is owner-only hub-side, so a non-owner's 403 is the
// error the screen renders). Body shapes are the route contract verbatim:
// plain JSON — { polygon: [[x, y]…] }, { pairs }, { updates }, { frameRate },
// { fromEntityId, toEntityId } — no signing envelope. All screen-testable
// logic lives in overwatch-model.js.

import { request } from "./api.js";

const enc = encodeURIComponent;

function requireConnection(active) {
  // The overwatch plane verifies the device-bound IDENTITY session
  // server-side, so every overwatch call presents the identity's own token
  // (the agent-actions pattern), not the membership session.
  if (!active?.url || !active.identityToken || !active.identity?.id) {
    throw new Error("Connect this device to your family's hub to manage Overwatch.");
  }
  return { ...active, token: active.identityToken };
}

const queryString = (params) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value != null) search.set(key, String(value));
  }
  const suffix = search.toString();
  return suffix ? `?${suffix}` : "";
};

/** The plane's updates shape of record: an object keyed by sorted pair key
 *  ("a|b" → { min, max }). Accepts either the model's [{ key, min, max }]
 *  rows or an already-keyed map; malformed rows never reach the wire. */
function travelUpdatesWire(updates) {
  const rows = Array.isArray(updates)
    ? updates.map((row) => [row?.key, row])
    : Object.entries(updates ?? {}).map(([key, row]) => [key, { key, ...row }]);
  const map = {};
  for (const [key, row] of rows) {
    const pair = String(key ?? "");
    if (!pair.includes("|")) continue;
    map[pair] = { min: Number(row?.min), max: Number(row?.max) };
  }
  return map;
}

/** The visits list window the plane requires (epoch seconds). No explicit
 *  window reads the last 24 hours of the hub's clock. */
const VISIT_WINDOW_SEC = 24 * 60 * 60;

export function createOverwatchActions({ active, homeId: initialHomeId = null } = {}) {
  const connection = () => requireConnection(active);
  // The overwatch plane authorizes EVERY route against the ?homeId= query
  // param and fails closed on its absence (bare 403 E_NOT_PERMITTED), so the
  // screen's resolved home rides every call: the screen calls setHomeId once
  // its homes read lands, and every route below carries the homeId.
  let activeHomeId = initialHomeId;
  const route = (path, params = {}) =>
    `${path}${queryString(activeHomeId == null ? params : { ...params, homeId: activeHomeId })}`;

  return {
    /** The resolved home of record for scoping — set before the first loads. */
    setHomeId: (homeId) => { activeHomeId = homeId ?? null; },

    // (a) The property map's state of record: zones, cameras, adjacency,
    // travel times, and the dial's current fact.
    loadState: () => request(connection(), route("overwatch/state")),

    saveZone: (cameraId, polygon) => request(connection(), route(`overwatch/zones/${enc(cameraId)}`), {
      method: "PUT", body: JSON.stringify({ polygon: Array.isArray(polygon) ? polygon : [] }),
    }),

    deleteZone: (cameraId) => request(connection(), route(`overwatch/zones/${enc(cameraId)}`), { method: "DELETE" }),

    saveAdjacency: (pairs) => request(connection(), route("overwatch/adjacency"), {
      method: "PUT", body: JSON.stringify({ pairs: Array.isArray(pairs) ? pairs : [] }),
    }),

    saveTravelTime: (updates) => request(connection(), route("overwatch/travel-time"), {
      method: "PUT", body: JSON.stringify({ updates: travelUpdatesWire(updates) }),
    }),

    // (d) The overview dial. The server clamps to capFps and answers
    // { frameRate, clamped } — the screen renders that answer.
    loadDial: () => request(connection(), route("overwatch/dial")),

    saveDial: (frameRate) => request(connection(), route("overwatch/dial"), {
      method: "PUT", body: JSON.stringify({ frameRate: Number(frameRate) }),
    }),

    // (b) Tracked objects, the per-entity follow flag, and the followed
    // entity's stream (current state + ordered clips).
    loadTracked: () => request(connection(), route("overwatch/tracked")),

    followEntity: (entityId) => request(connection(), route(`overwatch/tracked/${enc(entityId)}/follow`), { method: "POST" }),

    unfollowEntity: (entityId) => request(connection(), route(`overwatch/tracked/${enc(entityId)}/follow`), { method: "DELETE" }),

    loadEntityStream: (entityId) => request(connection(), route(`overwatch/tracked/${enc(entityId)}/stream`)),

    // (c) Visits and their ordered timelines. The plane requires the window
    // (epoch seconds); no explicit window reads the last 24 hours.
    loadVisits: ({ from, to } = {}) => {
      // The plane requires epoch seconds; epoch numbers pass through and ISO
      // stamps convert. No explicit window reads the last 24 hours.
      const coerce = (value) => {
        if (value == null) return null;
        const num = Number(value);
        return Number.isFinite(num) ? num : Date.parse(value) / 1000;
      };
      const toNum = coerce(to);
      const fromNum = coerce(from);
      const windowTo = Number.isFinite(toNum) ? Math.floor(toNum) : Math.floor(Date.now() / 1000);
      const windowFrom = Number.isFinite(fromNum) ? Math.floor(fromNum) : windowTo - VISIT_WINDOW_SEC;
      return request(connection(), route("overwatch/visits", { from: windowFrom, to: windowTo }));
    },

    loadVisitTimeline: (visitId) => request(connection(), route(`overwatch/visits/${enc(visitId)}/timeline`)),

    // (e) The two-entity association flag ("keep separate").
    flagAssociation: ({ fromEntityId, toEntityId } = {}) => request(connection(), route("overwatch/association/flag"), {
      method: "POST", body: JSON.stringify({ fromEntityId: String(fromEntityId ?? ""), toEntityId: String(toEntityId ?? "") }),
    }),

    // The Overwatch audit trail, newest first, windowed like the home audit.
    loadAudit: ({ type, limit } = {}) => request(connection(), route("overwatch/audit", { type, limit })),
  };
}
