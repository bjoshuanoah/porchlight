// Browser-local preferences and cached reads are scoped by the hub origin.
const prefix = "porchlight:v1:";

export const storagePrefix = prefix;

export function readLocal(storage, origin, field, fallback) {
  try {
    const value = storage.getItem(`${prefix}${origin}:${field}`);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function writeLocal(storage, origin, field, value) {
  storage.setItem(`${prefix}${origin}:${field}`, JSON.stringify(value));
}

export function hiddenPosts(storage, origin) {
  return new Set(readLocal(storage, origin, "hidden", []));
}

export function hidePost(storage, origin, id) {
  const ids = hiddenPosts(storage, origin);
  ids.add(id);
  writeLocal(storage, origin, "hidden", [...ids]);
  return ids;
}

export function unhidePost(storage, origin, id) {
  const ids = hiddenPosts(storage, origin);
  ids.delete(id);
  writeLocal(storage, origin, "hidden", [...ids]);
  return ids;
}

export function cachedTimeline(storage, origin, now = Date.now(), ttl = 24 * 60 * 60 * 1000) {
  const cached = readLocal(storage, origin, "timeline", null);
  return cached && now - cached.savedAt < ttl ? cached.posts : [];
}

export function saveTimeline(storage, origin, posts, now = Date.now()) {
  writeLocal(storage, origin, "timeline", { posts, savedAt: now });
}

export function readConnections(storage, origin) {
  return readLocal(storage, origin, "connections", []);
}

export function saveConnections(storage, origin, connections) {
  writeLocal(storage, origin, "connections", connections);
}

// Token custody keys: where renewed token sets are published between tabs
// (PORCH-028) and which tab is currently renewing for this origin.
export function connectionsStorageKey(origin) {
  return `${prefix}${origin}:connections`;
}

export function renewSlotKey(origin) {
  return `${prefix}${origin}:renew-slot`;
}

/**
 * PORCH-344: the stored-state re-key for ONE re-homed device binding.
 * The connection row (its identity, tokens, and membership credentials)
 * moves from the dead origin's rows to the hub's current origin with its
 * `url` re-pointed in place — the same stored-address seam the hub-state
 * record re-key uses; the identity session it carries was never
 * invalidated, so no re-login rides the move. The named caches (timeline,
 * hidden) copy across so the reopened surface is not emptied by the move.
 * Returns { from, to } (the rows written); null when the member has no
 * connection row at the dead origin (nothing to move — nothing lost).
 */
export function rehomeConnectionState(storage, fromOrigin, toOrigin, did) {
  const rows = readConnections(storage, fromOrigin);
  const index = rows.findIndex((item) => item.identity?.id === did);
  if (index === -1) return null;
  const row = { ...rows[index], url: toOrigin };
  const leaving = rows.filter((_item, at) => at !== index);
  const arriving = readConnections(storage, toOrigin).filter((item) => item.identity?.id !== did);
  saveConnections(storage, fromOrigin, leaving);
  saveConnections(storage, toOrigin, [...arriving, row]);
  for (const field of ["timeline", "hidden"]) {
    const value = readLocal(storage, `${fromOrigin}:${did}`, field, null);
    if (value !== null) writeLocal(storage, `${toOrigin}:${did}`, field, value);
  }
  return { from: leaving, to: [...arriving, row] };
}
