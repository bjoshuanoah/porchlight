/**
 * PORCH-307 — the compliance sweep: zero hostname-encoded identity refs.
 *
 * Build-time assertion of the founding law: nothing identity-bearing is ever
 * stored at the domain-name level. Identity references are DID-form only —
 * opaque, hub-independent, hostname-free by construction. A violation is a
 * build fix, never a grandfathered data patch.
 *
 * Sweep scope (every identity-reference store):
 *  - identity rows (the DID itself)
 *  - DID documents (id + verificationMethod + service entry ids)
 *  - device registrations (the device-bound key's identity ref)
 *  - membership references ({identityRef, ...} network-held rows)
 *
 * A ref violates when any of these holds:
 *  - it is not DID-form at all (must start "did:") — a URL, a handle, a
 *    naked hostname, anything;
 *  - it encodes a hostname inside the identifier segment (dot or slash or
 *    path — the did:web class derives its identifier from a DNS name and is
 *    a DID-method violation for this registry-class method of record).
 *
 * The sweep returns every violation found; the CI test pins zero on
 * production-shaped fixtures and fails on any hostname-shaped fixture row.
 */

/** DID form this registry-class method admits: did:method:opaque-identifier. */
const DID_FORM = /^did:[a-z0-9]+:[A-Za-z0-9_-]+$/;

/** The hostname-derived method classes the sweep refuses by construction. */
const HOSTNAME_METHODS = new Set(["web"]);

function violation(kind, ref, reason) {
  return { kind, ref: String(ref), reason };
}

/** One identity-reference slot: the sweep's unit. Returns null when clean. */
export function checkIdentityRef(kind, value) {
  if (value === null || value === undefined) return null;
  const ref = String(value);
  // A DID URL fragment (`did:porch:<hex>#identity-plane-key`) rides an
  // otherwise-clean DID: only the base part is checked.
  const base = ref.includes("#") ? ref.slice(0, ref.indexOf("#")) : ref;
  if (!base.startsWith("did:")) {
    return violation(kind, ref, "not DID-form: identity references carry DIDs, never hostnames, URLs, or handles");
  }
  if (!DID_FORM.test(base)) {
    return violation(kind, ref, "DID identifier carries hostname-shaped material (dot, slash, or path)");
  }
  const method = base.slice(4).split(":")[0];
  if (HOSTNAME_METHODS.has(method)) {
    return violation(kind, ref, `the "${method}" method derives its identifier from a DNS name — a hostname-encoded DID`);
  }
  return null;
}

/**
 * Sweep a production-shaped set of identity stores. Each argument is an
 * array of rows (any store shape with the documented reference fields);
 * absent stores default to empty. → the violation list, empty when clean.
 */
export function sweepIdentityReferences({ identities = [], didDocuments = [], deviceRegistrations = [], membershipReferences = [] } = {}) {
  const violations = [];

  for (const row of identities) {
    const hit = checkIdentityRef("identity", row?.did);
    if (hit) violations.push(hit);
  }

  for (const row of didDocuments) {
    const document = row?.document ?? {};
    const hit = checkIdentityRef("did_document", row?.did ?? document.id);
    if (hit) violations.push(hit);
    for (const entry of Array.isArray(document.verificationMethod) ? document.verificationMethod : []) {
      const methodHit = checkIdentityRef("did_document_verification_method", entry?.id);
      if (methodHit) violations.push(methodHit);
    }
    for (const entry of Array.isArray(document.service) ? document.service : []) {
      const serviceHit = checkIdentityRef("did_document_service", entry?.id);
      if (serviceHit) violations.push(serviceHit);
    }
  }

  for (const row of deviceRegistrations) {
    const hit = checkIdentityRef("device_registration", row?.did);
    if (hit) violations.push(hit);
  }

  for (const row of membershipReferences) {
    const hit = checkIdentityRef("membership_reference", row?.identityRef ?? row?.ref ?? row);
    if (hit) violations.push(hit);
  }

  return violations;
}

export default { checkIdentityRef, sweepIdentityReferences };
