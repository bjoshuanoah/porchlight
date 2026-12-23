/**
 * PORCH-307 — the device half of the hub address change: a device that
 * successfully contacts the hub reads the /.well-known/porchlight-hub-state
 * record and re-keys its stored hub address to the current one. Sessions
 * survive (they live server-side; nothing is invalidated by an address
 * change beyond what session rotation already does) — no re-login.
 *
 * The same-hub proof is the instance identity: a connection carries the
 * instanceId it observed on a previous contact, and its stored address is
 * re-keyed only when the freshly-read record shows the same instance. A
 * device contacting a different hub never re-keys. A restart on the same
 * address reads the same record and writes nothing (ac-4: zero work).
 */

/** Normalize an origin-like address to its origin form (trailing slash off). */
function originOf(value) {
  const text = String(value ?? "").trim().replace(/\/+$/, "");
  return text || null;
}

/**
 * Read the hub-state record from the hub a connection just successfully
 * contacted. Resolves parsed JSON on success, null on any transport or
 * shape failure (an unreachable hub is never an app failure).
 */
export async function fetchHubState(url, fetchImpl = globalThis.fetch) {
  const base = originOf(url);
  if (!base || typeof fetchImpl !== "function") return null;
  try {
    const response = await fetchImpl(`${base}/.well-known/porchlight-hub-state`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (!body || body.service !== "porchlight-hub-state") return null;
    return body;
  } catch {
    return null;
  }
}

/**
 * The stored-state update for ONE connection row, given the record its hub
 * served. Rules of record:
 *  - the row's observed instanceId (absent → adopted from the record; the
 *    device reached THIS hub to read it);
 *  - same instance + different stored address → re-key: `url` moves to the
 *    record's address of record, stamped `addressRekeyedAt`;
 *  - same instance + same address (the restart case) → untouched;
 *  - different instance → untouched: that row points at another hub.
 * Returns { row (the possibly-updated copy), rekeyed, adopted }.
 */
export function rekeyConnectionFromHubState(row, state) {
  const record = state ?? null;
  const hubUrl = originOf(record?.hubUrl);
  const instanceId = record?.instanceId ?? null;
  if (!row || !hubUrl) return { row, rekeyed: false, adopted: false };
  const next = { ...row };
  const observed = next.instanceId ?? null;
  const adopted = !observed && Boolean(instanceId);
  if (observed && instanceId !== observed) return { row, rekeyed: false, adopted: false };
  if (adopted) next.instanceId = instanceId;
  const rekeyed = originOf(next.url) !== hubUrl;
  if (rekeyed) {
    next.url = hubUrl;
    next.addressRekeyedAt = new Date().toISOString();
  } else if (!adopted) {
    return { row: next, rekeyed: false, adopted: false };
  }
  return { row: next, rekeyed, adopted };
}
