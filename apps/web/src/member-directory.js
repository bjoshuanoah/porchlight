/**
 * Member directory view helpers. Pure mapping between the hub's console
 * payloads and the surfaces' render rows, so the member views stay
 * deterministic and unit-testable without a DOM.
 *
 * PORCH-159 (DID visibility law): this module also owns the one name
 * resolver every member-facing surface shares — a DID renders to a member
 * nowhere; the helpers below turn the hub's directory rows (or the
 * identity name-search the picker rides) into the name every surface
 * renders instead.
 */

/** Whether the viewer is the network's owner. The console members response
 * is owner-only at the hub, so the viewer seeing themselves listed there as
 * owner IS the owner — the SPA holds no other owner signal, and a
 * non-owner's failed console read falls back to empty. */
export function viewerIsOwner(data) {
  return viewerRole(data) === "owner";
}

/** The viewer's ladder role from the directory row (PORCH-053): the same
 * console read, read back from the self row — "owner" | "delegate" | null. */
export function viewerRole(data) {
  return (data?.members || []).find(
    (entry) => entry?.did === data?.identity?.id && entry?.state !== "revoked",
  )?.role ?? null;
}

/** Family-language role display: Member / Delegate / Owner. */
export function roleLabel(role) {
  return role === "owner" ? "Owner" : role === "delegate" ? "Delegate" : "Member";
}

/** Copy the resolved link to the OS clipboard (plain-HTTP hub fallback). */
export async function copyLink(text) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const field = document.createElement("textarea");
      field.value = text;
      field.setAttribute("readonly", "");
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.appendChild(field);
      field.select();
      const ok = document.execCommand("copy");
      field.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * One member's family-facing name from a directory-shaped row set
 * (console members rows, identity name-search candidates — anything
 * carrying { did, name }). The DID never renders: an un-resolvable member
 * renders the surface's family-language fallback ("A family member").
 * @param {Array<{did?: string|null, name?: string|null}>} rows
 * @param {string|null} did
 * @param {string} [fallback='A family member']
 */
export function memberNameOf(rows, did, fallback = "A family member") {
  if (!did) return fallback;
  // The lookup rides either shape the surfaces hold: the raw directory rows
  // (an array of { did, name }) or a resolved did→name table (a Map).
  if (rows instanceof Map) return rows.get(did) || fallback;
  const row = (Array.isArray(rows) ? rows : []).find((entry) => entry?.did === did);
  return row?.name || fallback;
}

/**
 * A did→name lookup table over a directory-shaped row set, for the surfaces
 * that resolve many refs (family cards, grant distributions, picker chips).
 * The viewer themselves rides an optional self row — the caller owns "you".
 * @param {Array<{did?: string|null, name?: string|null}>} rows
 * @returns {Map<string,string>}
 */
export function memberNamesByDid(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.did && row.name) map.set(row.did, row.name);
  }
  return map;
}
