/**
 * Identity-owned models. Identity shares zero models with social: social
 * references identity by identifier (the DID) only and MUST NOT import this
 * file. Every identity in the system — human or agent — carries a DID minted
 * at identity birth, never reissued.
 */

/**
 * identities — the account record (owned by the user, hosted by one hub at a
 * time). The hub hosts the bytes; the account is the identity record the DID
 * points at, never the identity itself.
 */
export const identityModel = {
  type: "object",
  required: ["_id", "did", "actorType", "displayName"],
  properties: {
    _id: { type: "string" },
    /** Canonical identifier: `did:porch:<opaque>`, minted at birth, never reissued. */
    did: { type: "string" },
    /** First-class actors: humans and agents share the same account records. */
    actorType: { type: "string", enum: ["human", "agent"] },
    /** Family-facing names (PORCH-024): first and last are required at every human identity-creation surface; agents carry nulls. */
    firstName: { type: ["string", "null"] },
    lastName: { type: ["string", "null"] },
    /** The presentation layer over the required names, composed at birth. */
    displayName: { type: "string" },
    email: { type: ["string", "null"] },
    /** Presentation-plane handle: changeable, resolves to the DID. No global registry. */
    handle: { type: ["string", "null"] },
    profile: { type: "object" },
    /**
     * PORCH-211 (pair 9): the member's timezone of record — the user
     * settings' timezone controller writes it (browser-seeded at first
     * view member-side, member-editable, a plain IANA zone name); the
     * profile's timezone system key and every per-turn composition read
     * this single value live from the next turn. No second timezone
     * store exists anywhere.
     */
    timezone: { type: ["string", "null"] },
    /**
     * PORCH-070: the member's profile photo — the treated square rendition
     * set (rungs with content-addressed sha256 + blob keys, square geometry
     * stamps) plus the one pre-confirm pending slot. Written ONLY by the
     * avatar service; null is the no-avatar state.
     */
    avatar: { type: ["object", "null"] },
    /** Exactly one home: "home" while hosted here, "moved" after migration. */
    homingStatus: { type: "string", enum: ["home", "moved"] },
    /** Issuer of the new home after a migration handoff (null otherwise). */
    migratedToIssuer: { type: ["string", "null"] },
    createdAt: { type: "string" },
  },
};

/**
 * did_documents — the homing pointer: the standards-form service-discovery
 * record (W3C DID Core shape) served by the hub that currently hosts the
 * identity. Service entries re-point on migration; the DID never changes.
 */
export const didDocumentModel = {
  type: "object",
  required: ["did", "document"],
  properties: {
    did: { type: "string" },
    document: { type: "object" },
    updatedAt: { type: "string" },
  },
};

/**
 * device_registrations — per identity, never per physical device: a device
 * serving several identities holds one registration per identity, each with
 * its own public key. The hub stores and verifies public keys only; private
 * keys are device-bound and never transported. Retired (revoked) rows remain
 * visible in the owner's member view.
 */
export const deviceRegistrationModel = {
  type: "object",
  required: ["_id", "did", "deviceId", "publicKeyJwk", "status"],
  properties: {
    _id: { type: "string" },
    did: { type: "string" },
    deviceId: { type: "string" },
    label: { type: ["string", "null"] },
    /** Public half only (OKP JWK); the private key never leaves the device/host. */
    publicKeyJwk: { type: "object" },
    /** createdBy: first-account | pairing | device-link */
    createdBy: { type: ["string", "null"] },
    status: { type: "string", enum: ["active", "revoked"] },
    revokedAt: { type: ["string", "null"] },
    createdAt: { type: "string" },
  },
};

/**
 * challenges — one-time auth challenges: the device signs the nonce with its
 * device-held key; the hub verifies and issues session tokens.
 */
export const challengeModel = {
  type: "object",
  required: ["_id", "did", "nonce", "expiresAt", "consumed"],
  properties: {
    _id: { type: "string" },
    did: { type: "string" },
    nonce: { type: "string" },
    expiresAt: { type: "string" },
    consumed: { type: "boolean" },
    createdAt: { type: "string" },
  },
};

/**
 * sessions — per identity per device; issuing for the same (did, deviceId)
 * supersedes the prior session (fresh registration supersedes a stuck one).
 * Access tokens carry ~10 minutes (the standing OIDC assumption), refresh
 * rides longer-lived tokens. Token values are stored as SHA-256 hashes.
 */
export const sessionModel = {
  type: "object",
  required: ["_id", "did", "deviceId", "accessTokenHash", "status"],
  properties: {
    _id: { type: "string" },
    did: { type: "string" },
    deviceId: { type: "string" },
    accessTokenHash: { type: "string" },
    refreshTokenHash: { type: "string" },
    accessExpiresAt: { type: "string" },
    refreshExpiresAt: { type: "string" },
    /** active | superseded | revoked (revocation wipes the whole identity's sessions) */
    status: { type: "string", enum: ["active", "superseded", "revoked"] },
    createdAt: { type: "string" },
  },
};

/** pairing_codes — short-lived, one-time add-device codes from a working device. */
export const pairingCodeModel = {
  type: "object",
  required: ["_id", "did", "code", "expiresAt", "consumed"],
  properties: {
    _id: { type: "string" },
    did: { type: "string" },
    code: { type: "string" },
    expiresAt: { type: "string" },
    consumed: { type: "boolean" },
    createdAt: { type: "string" },
  },
};

/**
 * device_links — owner-routed continuity when no working device exists: the
 * link targets the member's existing DID, never mints a new identity.
 */
export const deviceLinkModel = {
  type: "object",
  required: ["_id", "did", "token", "expiresAt", "consumed"],
  properties: {
    _id: { type: "string" },
    did: { type: "string" },
    token: { type: "string" },
    expiresAt: { type: "string" },
    consumed: { type: "boolean" },
    createdAt: { type: "string" },
  },
};

/**
 * PORCH-344: address fields stamped on a re-keyed (re-homed) registration.
 * The row is unchanged beyond these fields — same registration, same key,
 * same sessions, nothing superseded and nothing minted.
 */
deviceRegistrationModel.properties.addressOfRecord = {
  properties: {
    /** The current serving origin (the hub's address of record when last re-keyed). */
    serveOrigin: { type: ["string", "null"] },
    /** Address fields are the ONLY mutation a re-home applies. */
    addressRekeyedAt: { type: ["string", "null"] },
  },
};

/**
 * rehome_links — PORCH-344, the device-recovery family of record (Brian,
 * January 2027). The owner- (or a working-device-) minted, one-time,
 * short-TTL link that targets an EXISTING device registration: a
 * keyed-but-stranded device (its stored hub address is dead, its registered
 * key intact) re-homes — it signs the hub's challenge with its own existing
 * device key and the stored hub address re-keys in place. Nothing is minted:
 * the registration, the key, the sessions, and the history survive. A
 * genuinely lost key re-pairs instead (the device_links fresh-bind path);
 * a recovery family that cannot tell the two states apart is the defect
 * class of record.
 */
export const rehomeLinkModel = {
  type: "object",
  required: ["_id", "registrationId", "did", "deviceId", "token", "expiresAt", "consumed"],
  properties: {
    _id: { type: "string" },
    /** The targeted existing registration (never a fresh-bind target). */
    registrationId: { type: "string" },
    did: { type: "string" },
    deviceId: { type: "string" },
    /** Stored as SHA-256 hash; the plaintext rides the mint response once. */
    token: { type: "string" },
    /** Short TTL of record for the handed-link path. */
    expiresAt: { type: "string" },
    consumed: { type: "boolean" },
    /** Audit fields of record (owner attribution at mint; consume stamps). */
    mintedBy: { type: ["string", "null"] },
    servedOrigin: { type: ["string", "null"] },
    consumedAt: { type: ["string", "null"] },
    createdAt: { type: "string" },
  },
};

/**
 * issuer_keys — the hub-adjacent operator keystore. Two key planes, never
 * conflated: the "member-auth" plane signs member-verification ID tokens
 * (published via JWKS, kid-based rotation); the "did-doc" plane signs
 * infrastructure attestations only — the DID document and migration handoff
 * tokens — and is never exposed on any member surface.
 */
export const issuerKeyModel = {
  type: "object",
  required: ["kid", "plane", "publicKeyJwk", "privateKeyJwk", "status"],
  properties: {
    kid: { type: "string" },
    /** member-auth | did-doc */
    plane: { type: "string", enum: ["member-auth", "did-doc"] },
    algorithm: { type: "string", enum: ["Ed25519"] },
    publicKeyJwk: { type: "object" },
    privateKeyJwk: { type: "object" },
    /** active (signing) | published (rotated out, still served) | retired (pruned) */
    status: { type: "string", enum: ["active", "published", "retired"] },
    createdAt: { type: "string" },
  },
};

/**
 * auth_codes — the short-lived one-time authorization codes of the OIDC
 * code path (nonce + PKCE S256 bound). Carries no membership data: tokens
 * assert identity only ("this is Susan"), never "Susan may".
 */
export const authCodeModel = {
  type: "object",
  required: ["_id", "did", "clientId", "codeHash", "codeChallenge", "codeChallengeMethod", "nonce", "expiresAt", "consumed"],
  properties: {
    _id: { type: "string" },
    did: { type: "string" },
    /** The receiving network this code is bound to (id_token audience). */
    clientId: { type: "string" },
    codeHash: { type: "string" },
    codeChallenge: { type: "string" },
    codeChallengeMethod: { type: "string", enum: ["S256"] },
    nonce: { type: "string" },
    expiresAt: { type: "string" },
    consumed: { type: "boolean" },
    createdAt: { type: "string" },
  },
};

/**
 * families — the identity-plane family (PORCH-138, family governance ruling,
 * Brian Nov 25 2026; amended PORCH-310, the creation-of-record amendment,
 * Brian December 2026). Family creation carries no implicit parent: the
 * creator is never auto-assigned into parentIdentityRefs — parents are
 * designated explicitly, and administration (the creator's owner scope) is
 * distinct from parenting, which begins at designation. Parents are the
 * governing authority of their members' access in both domains (home +
 * agent/profile); this model carries the social graph the access model
 * consumes. Home and agent modules resolve family facts through identity
 * services via server-wired callbacks, never a model import across modules.
 */
export const familyModel = {
  type: "object",
  required: ["_id", "name", "parentIdentityRefs", "memberIdentityRefs", "createdBy", "createdAt"],
  properties: {
    _id: { type: "string" },
    /** Any family-chosen label. */
    name: { type: "string" },
    /** The designated parents (their DIDs) — explicit designations of record, never seeded at creation; possibly none until designated. */
    parentIdentityRefs: { type: "array", items: { type: "string" } },
    /** The governed members (member DIDs) — disjoint from the parents. */
    memberIdentityRefs: { type: "array", items: { type: "string" } },
    /** The family's administrator of record (the creator's DID): creates, names, designates/corrects parents — a designated parent only by explicit designation. */
    createdBy: { type: "string" },
    createdAt: { type: "string" },
  },
};

/**
 * family_audit — the family's append-only designation history (PORCH-310).
 * One row per family-structure mutation; the service inserts only — nothing
 * updates or removes a row. Every row carries the actor's holding role at
 * write time (administrator when the creator acts without a designated
 * parent role, parent otherwise) so every rendered surface and audit row
 * reads the administration/parenting distinction.
 */
export const familyAuditModel = {
  type: "object",
  required: ["_id", "familyId", "action", "actorDid", "actorRole", "at"],
  properties: {
    _id: { type: "string" },
    familyId: { type: "string" },
    /** family-create | family-designate | family-undesignate | family-rename */
    action: { type: "string" },
    /** The acting DID. */
    actorDid: { type: "string" },
    /** How the actor held the family at write time: administrator or designated parent. */
    actorRole: { type: "string", enum: ["administrator", "parent"] },
    /** The mutation's payload of record (designated/undesignated DID + resolved name, rename from/to). */
    detail: { type: "object" },
    at: { type: "string" },
  },
};

const identityModels = {
  identityModel,
  didDocumentModel,
  deviceRegistrationModel,
  challengeModel,
  sessionModel,
  pairingCodeModel,
  deviceLinkModel,
  rehomeLinkModel,
  issuerKeyModel,
  authCodeModel,
  familyModel,
  familyAuditModel,
};

export default identityModels;