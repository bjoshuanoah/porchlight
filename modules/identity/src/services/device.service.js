import { randomUUID, randomBytes } from "node:crypto";
// PORCH-344: the re-home family verifies with the ONE shared member
// signature path — the same device-key possession proof session-open uses.
import { verifyDeviceSignatureRaw } from "./auth.service.js";

/** Pairing codes: one-time, 10 minutes. */
export const PAIRING_TTL_SECONDS = 600;
/** Device links: one-time continuity token, 24 hours. */
export const DEVICE_LINK_TTL_SECONDS = 24 * 60 * 60;
/** PORCH-344 re-home links: one-time, short-TTL handed-link path. */
export const REHOME_LINK_TTL_SECONDS = 15 * 60;
/** Re-home consume challenges: one-time nonce round, two minutes. */
export const REHOME_CHALLENGE_TTL_SECONDS = 120;

function typedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isoPlus(date, seconds) {
  return new Date(date.getTime() + seconds * 1000).toISOString();
}

/**
 * Device registrations and continuity. The hub registers per-identity device
 * PUBLIC keys only — private key material (`d`) is device-bound custody and is
 * rejected on every entry point. Registrations are never deduped across
 * identities: shared hardware means N registrations, N keys, N session scopes.
 */
export class DeviceService {
  /**
   * @param {object} deps
   * @param {import("@porchlight/shared").CollectionLike} deps.deviceRegistrations
   * @param {import("@porchlight/shared").CollectionLike} deps.pairingCodes
   * @param {import("@porchlight/shared").CollectionLike} deps.deviceLinks
   * @param {import("@porchlight/shared").CollectionLike} deps.sessions
   * @param {(value: string) => string} deps.hash sha256 of the code/token value
   * @param {(event: { did: string, grantId: string }) => unknown} [deps.onDeviceLinkMinted]
   *   PORCH-059: device notifications — invoked when an owner-routed
   *   device link is minted so the origin networks' owners can be pushed.
   *   Fire-and-observe; mint behavior never depends on the hook.
   * @param {(event: { grantId: string, did: string, purpose: string | null, serveOrigin: string | null }) => unknown | Promise<unknown>} [deps.onDeviceLinkConsumed]
   *   PORCH-065: consumed-grant observer — invoked after a successful device
   *   link consume with the grant row's purpose plus `serveOrigin` (the origin
   *   the consume request arrived on, derived transport-side from the request's
   *   bind — never owner-typed input). The hub runtime wires this to the
   *   address re-point: a self-reauth grant's consumption on the owner's device
   *   triggers the idempotent re-point. The same fire-and-observe class as the
   *   mint hook; consume behavior never depends on it.
   * @param {(event: { kind: "mint" | "consumed" | "refused", linkId?: string, registrationId?: string, did?: string | null, deviceId?: string | null, mintedBy?: string | null, serveOrigin?: string | null, reason?: string | null }) => unknown} [deps.onRehomeEvent]
   *   PORCH-344: the re-home family's audit observer — every mint, consumption,
   *   refusal, and re-key lands exactly one event; the hub runtime wires it to
   *   the audit writer (resolved names, never rendered DIDs). Fire-and-observe;
   *   recovery behavior never depends on it.
   */
  constructor({ deviceRegistrations, pairingCodes, deviceLinks, sessions, hash, onDeviceLinkMinted, onDeviceLinkConsumed, rehomeLinks, rehomeChallenges, onRehomeEvent }) {
    this.deviceRegistrations = deviceRegistrations;
    this.pairingCodes = pairingCodes;
    this.deviceLinks = deviceLinks;
    this.sessions = sessions;
    this.hash = hash;
    this.onDeviceLinkMinted = onDeviceLinkMinted ?? null;
    this.onDeviceLinkConsumed = onDeviceLinkConsumed ?? null;
    this.rehomeLinks = rehomeLinks ?? null;
    this.rehomeChallenges = rehomeChallenges ?? null;
    this.onRehomeEvent = onRehomeEvent ?? null;
    if (!this.rehomeLinks || !this.rehomeChallenges) {
      // PORCH-344: the re-home family requires its own stores; assemble
      // wires them every surface carries. Absent stores mean the family is
      // not assembled here (an older release riding the same module): the
      // family's routes refuse fail-closed, never silently no-op.
      this.rehomeFamilyReady = false;
    } else {
      this.rehomeFamilyReady = true;
    }
  }

  /** The re-home family refuses on a hub that never assembled its stores. */
  #requireRehomeStores() {
    if (this.rehomeFamilyReady) return;
    throw typedError("E_REHOME_UNAVAILABLE", "this hub has not assembled the device-recovery family");
  }

  /** Owner/member view: active AND revoked rows stay visible. */
  async listRegistrations({ did }) {
    return this.deviceRegistrations.find({ did });
  }

  /** Owner console view: every registration row, any identity. */
  async listAllRegistrations() {
    return this.deviceRegistrations.find({});
  }

  /** Fetch one registration row by id (any status), or null. */
  async getRegistration({ registrationId }) {
    if (!registrationId) return null;
    return this.deviceRegistrations.findOne({ _id: registrationId });
  }

  /**
   * Register a device-held Ed25519 PUBLIC key for the DID. Rejects private
   * key material (E_PRIVATE_KEY_REJECTED) and anything that is not an OKP
   * Ed25519 JWK (E_KEY_TYPE_REJECTED).
   */
  async createRegistration({ did, deviceId, publicKeyJwk, label = null, createdBy = null }) {
    assertAcceptableKey(publicKeyJwk);
    const now = new Date();
    const row = {
      _id: `reg_${randomUUID()}`,
      did,
      deviceId,
      label,
      // Structured copy keeps caller-owned objects from leaking in by reference.
      publicKeyJwk: JSON.parse(JSON.stringify(publicKeyJwk)),
      createdBy,
      status: "active",
      revokedAt: null,
      createdAt: now.toISOString(),
    };
    await this.deviceRegistrations.insertOne(row);
    return row;
  }

  /** One-time 10-minute pairing code from a working device. Stored hashed, returned plaintext once. */
  async mintPairingCode({ did, now = () => new Date() }) {
    const at = now();
    const code = randomBytes(6).toString("base64url");
    const row = {
      _id: `pc_${randomUUID()}`,
      did,
      code: this.hash(code),
      expiresAt: isoPlus(at, PAIRING_TTL_SECONDS),
      consumed: false,
      createdAt: at.toISOString(),
    };
    await this.pairingCodes.insertOne(row);
    return { code, expiresAt: row.expiresAt };
  }

  /**
   * Bind the NEW device's own (device-held) public key to the SAME did the
   * code was minted for. One-time; the new device never receives or sends
   * private material — only its public JWK travels here.
   */
  async consumePairingCode({ code, deviceId, publicKeyJwk, label, now = () => new Date() }) {
    const link = await this.consumeOneTimeRow({
      collection: this.pairingCodes,
      valueField: "code",
      value: code,
      ttlSeconds: PAIRING_TTL_SECONDS,
      now,
      unknownCode: "E_PAIRING_CODE_UNKNOWN",
      expiredCode: "E_PAIRING_CODE_EXPIRED",
      consumedCode: "E_PAIRING_CODE_CONSUMED",
    });
    assertAcceptableKey(publicKeyJwk);
    await this.pairingCodes.updateOne({ _id: link._id }, { $set: { consumed: true } });
    await this.supersedeDeviceSlot({ did: link.did, deviceId });
    return this.createRegistration({
      did: link.did,
      deviceId,
      publicKeyJwk,
      label: label ?? null,
      createdBy: "pairing",
    });
  }

  /**
   * One-time 24-hour owner-routed device link. Stored hashed, returned
   * plaintext once. `purpose` (PORCH-065) marks a self-reauth grant —
   * address-change grant class: the server-side consume observer keys on it
   * to trigger the idempotent re-point; ordinary owner-routed links carry
   * null and flow unchanged.
   */
  async mintDeviceLink({ did, purpose = null, now = () => new Date() }) {
    const at = now();
    const token = randomBytes(32).toString("base64url");
    const row = {
      _id: `dl_${randomUUID()}`,
      did,
      token: this.hash(token),
      expiresAt: isoPlus(at, DEVICE_LINK_TTL_SECONDS),
      consumed: false,
      revokedAt: null,
      purpose: purpose ?? null,
      createdAt: at.toISOString(),
    };
    await this.deviceLinks.insertOne(row);
    // PORCH-059: device notifications observe the mint — fire-and-observe;
    // mint behavior never depends on the hook.
    try {
      this.onDeviceLinkMinted?.({ did, grantId: row._id });
    } catch {
      // Never fail the mint over an observer.
    }
    return { grantId: row._id, token, expiresAt: row.expiresAt };
  }

  /**
   * Owner console device-link lifecycle: instant revocation, same mechanics
   * class as join links. An owner-revoked link is dead the moment it happens.
   */
  async revokeDeviceLink({ grantId, now = () => new Date() } = {}) {
    if (!grantId) throw typedError("E_DEVICE_LINK_UNKNOWN", "no device link presented");
    const row = await this.deviceLinks.findOne({ _id: grantId });
    if (!row) throw typedError("E_DEVICE_LINK_UNKNOWN", `no device link ${grantId}`);
    if (row.revokedAt || row.consumed) return { revoked: false, grantId, alreadyDead: true };
    const revokedAt = now().toISOString();
    await this.deviceLinks.updateOne({ _id: grantId }, { $set: { revokedAt } });
    return { revoked: true, grantId, revokedAt };
  }

  /** Owner console list: grant rows with derived lifecycle states, no hashes. */
  async listDeviceLinks({ now = () => new Date() } = {}) {
    const at = now().getTime();
    return (await this.deviceLinks.find({})).map((row) => ({
      _id: row._id,
      did: row.did,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      status: row.revokedAt ? "revoked" : row.consumed ? "used" : new Date(row.expiresAt).getTime() <= at ? "expired" : "unused",
    }));
  }

  /**
   * One grant row (any lifecycle state), no hashes — the accessor the
   * network-scope authorization (PORCH-053) needs before a revoke: the
   * console resolves the link's member and gates it against that network's
   * live membership.
   */
  async getGrant({ grantId } = {}) {
    if (!grantId) return null;
    return this.deviceLinks.findOne({ _id: grantId });
  }

  /**
   * Continuity without a working device: binds the new device's key to the
   * UNCHANGED existing DID. Never mints a new identity — the did comes only
   * from the link row.
   */
  async consumeDeviceLink({ token, deviceId, publicKeyJwk, label, serveOrigin = null, now = () => new Date() }) {
    const link = await this.consumeOneTimeRow({
      collection: this.deviceLinks,
      valueField: "token",
      value: token,
      ttlSeconds: DEVICE_LINK_TTL_SECONDS,
      now,
      unknownCode: "E_DEVICE_LINK_UNKNOWN",
      expiredCode: "E_DEVICE_LINK_EXPIRED",
      consumedCode: "E_DEVICE_LINK_CONSUMED",
      revokedCode: "E_DEVICE_LINK_REVOKED",
    });
    assertAcceptableKey(publicKeyJwk);
    await this.deviceLinks.updateOne({ _id: link._id }, { $set: { consumed: true } });
    await this.supersedeDeviceSlot({ did: link.did, deviceId });
    const registration = await this.createRegistration({
      did: link.did,
      deviceId,
      publicKeyJwk,
      label: label ?? null,
      createdBy: "device-link",
    });
    // PORCH-065: the consumed-grant observer sees the grant row (including
    // its purpose). Same fire-and-observe class as the mint hook — the
    // rebind above is complete either way.
    try {
      await this.onDeviceLinkConsumed?.({ grantId: link._id, did: link.did, purpose: link.purpose ?? null, serveOrigin: serveOrigin ?? null });
    } catch {
      // Never fail the consume over an observer.
    }
    // The response's registration copy ALSO carries the grant's purpose as
    // a UI marker only (never stored on the registration) — a self-reauth
    // grant auto-consumes on the address-change redirect; grants by any
    // other channel present purpose null (normal screen).
    return { ...registration, purpose: link.purpose ?? null };
  }

  /**
   * PORCH-344 — the re-home link of record: one-time, short-TTL, audited at
   * mint with owner attribution, targeting an EXISTING keyed device
   * registration. A stranded device (dead stored hub address, intact key)
   * re-homes through it; a genuinely lost key re-pairs through the device
   * link path instead. The hub never mints a registration or a key here.
   */
  async mintRehomeLink({ registrationId, mintedBy = null, now = () => new Date() } = {}) {
    this.#requireRehomeStores();
    const registration = registrationId
      ? await this.deviceRegistrations.findOne({ _id: registrationId })
      : null;
    if (!registration) throw typedError("E_REHOME_REGISTRATION_UNKNOWN", "no device registration to re-home");
    if (registration.status !== "active") {
      throw typedError("E_REHOME_REGISTRATION_INACTIVE", "only an active device registration can be re-homed");
    }
    const at = now();
    const token = randomBytes(32).toString("base64url");
    const row = {
      _id: `rh_${randomUUID()}`,
      registrationId: registration._id,
      did: registration.did,
      deviceId: registration.deviceId,
      token: this.hash(token),
      expiresAt: isoPlus(at, REHOME_LINK_TTL_SECONDS),
      consumed: false,
      mintedBy: mintedBy ?? null,
      servedOrigin: null,
      consumedAt: null,
      createdAt: at.toISOString(),
    };
    await this.rehomeLinks.insertOne(row);
    try {
      await this.onRehomeEvent?.({
        kind: "mint", linkId: row._id, registrationId: row.registrationId,
        did: row.did, deviceId: row.deviceId, mintedBy: row.mintedBy, serveOrigin: null,
      });
    } catch {
      // Never fail the mint over an observer.
    }
    return { linkId: row._id, registrationId: row.registrationId, token, expiresAt: row.expiresAt };
  }

  /**
   * PORCH-344 — the consume seam's challenge round: the stranded device
   * proves it holds the link AND the registered key before anything re-keys.
   * The link itself is only read here (never consumed by a challenge).
   */
  async rehomeChallenge({ token, did, deviceId, now = () => new Date() } = {}) {
    this.#requireRehomeStores();
    const link = await this.#liveRehomeLink({ token, now });
    if (did !== link.did || deviceId !== link.deviceId) {
      // Fail-closed with the plain reason: this link binds one device only.
      await this.#refuseRehome({ link, reason: "E_REHOME_LINK_NOT_FOR_THIS_DEVICE", did, deviceId, now });
      throw typedError("E_REHOME_LINK_NOT_FOR_THIS_DEVICE", "this link is issued for a different device registration");
    }
    const registration = await this.deviceRegistrations.findOne({ _id: link.registrationId, status: "active" });
    if (!registration) {
      await this.#refuseRehome({ link, reason: "E_NO_REGISTRATION", did, deviceId, now });
      throw typedError("E_NO_REGISTRATION", "that device registration is not active");
    }
    const at = now();
    const nonce = randomBytes(32).toString("base64url");
    const row = {
      _id: `rch_${randomUUID()}`,
      did,
      deviceId,
      nonce,
      expiresAt: isoPlus(at, REHOME_CHALLENGE_TTL_SECONDS),
      consumed: false,
      createdAt: at.toISOString(),
    };
    await this.rehomeChallenges.insertOne(row);
    return { nonce, expiresAt: row.expiresAt };
  }

  /**
   * PORCH-344 — the fail-closed consume: the presenting device signs the
   * hub's challenge with its own existing device key; the hub verifies the
   * signature against the registration's stored public key BEFORE anything
   * re-keys. Verification success re-keys the stored address in place —
   * address fields only: the registration, key, and sessions are untouched,
   * no new registration and no key is minted, and a consumed link never
   * re-keys twice. Refusals (wrong key, wrong device, consumed, expired,
   * revoked link, missing challenge) write nothing beyond the challenge
   * row's anti-replay consumption and land an audit row.
   */
  async consumeRehomeLink({ token, did, deviceId, nonce, signature, serveOrigin = null, now = () => new Date() } = {}) {
    this.#requireRehomeStores();
    const link = await this.#liveRehomeLink({ token, now });
    if (did !== link.did || deviceId !== link.deviceId) {
      await this.#refuseRehome({ link, reason: "E_REHOME_LINK_NOT_FOR_THIS_DEVICE", did, deviceId, now });
      throw typedError("E_REHOME_LINK_NOT_FOR_THIS_DEVICE", "this link is issued for a different device registration");
    }
    const registration = await this.deviceRegistrations.findOne({ _id: link.registrationId, status: "active" });
    if (!registration) {
      await this.#refuseRehome({ link, reason: "E_NO_REGISTRATION", did, deviceId, now });
      throw typedError("E_NO_REGISTRATION", "that device registration is not active");
    }
    // The presented key must be the registration's own key over the
    // challenge nonce: possession is the only proof this family accepts.
    const challenge = await this.rehomeChallenges.findOne({ did, deviceId, nonce, consumed: false });
    if (!challenge || new Date(challenge.expiresAt).getTime() <= now().getTime()) {
      await this.#refuseRehome({ link, reason: "E_CHALLENGE_REQUIRED", did, deviceId, now });
      throw typedError("E_CHALLENGE_REQUIRED", "no unconsumed, unexpired re-home challenge for this device");
    }
    await this.rehomeChallenges.updateOne({ _id: challenge._id }, { $set: { consumed: true } });
    if (!challengeDidVerify(registration.publicKeyJwk, nonce, signature)) {
      await this.#refuseRehome({ link, reason: "E_SIGNATURE_INVALID", did, deviceId, now });
      throw typedError("E_SIGNATURE_INVALID", "the device signature over the challenge does not verify");
    }
    const at = now();
    // The re-key rides the stored-address seam in place: address fields
    // only, never a new registration row, never a key, never a superseded
    // session — sessions survive untouched.
    await this.rehomeLinks.updateOne(
      { _id: link._id },
      { $set: { consumed: true, consumedAt: at.toISOString(), servedOrigin: serveOrigin ?? null } },
    );
    await this.deviceRegistrations.updateOne(
      { _id: registration._id },
      { $set: { addressOfRecord: { serveOrigin: serveOrigin ?? null, addressRekeyedAt: at.toISOString() } } },
    );
    try {
      await this.onRehomeEvent?.({
        kind: "consumed", linkId: link._id, registrationId: registration._id, did, deviceId,
        mintedBy: link.mintedBy ?? null, serveOrigin: serveOrigin ?? null,
      });
    } catch {
      // Never fail the re-key over an observer.
    }
    return { rehomed: true, registrationId: registration._id, did, deviceId, servedOrigin: serveOrigin ?? null };
  }

  /** One LIVE re-home link row lookup: unknown / expired / revoked / consumed, fail-closed. */
  async #liveRehomeLink({ token, now }) {
    if (!token) {
      await this.#refuseRehome({ link: null, reason: "E_REHOME_LINK_UNKNOWN", did: null, deviceId: null, now });
      throw typedError("E_REHOME_LINK_UNKNOWN", "no re-home link presented");
    }
    const row = token ? await this.rehomeLinks.findOne({ token: this.hash(token) }) : null;
    if (!row) {
      await this.#refuseRehome({ link: null, reason: "E_REHOME_LINK_UNKNOWN", did: null, deviceId: null, now });
      throw typedError("E_REHOME_LINK_UNKNOWN", "no such re-home link");
    }
    if (new Date(row.expiresAt).getTime() <= now().getTime()) {
      await this.#refuseRehome({ link: row, reason: "E_REHOME_LINK_EXPIRED", did: row.did, deviceId: row.deviceId, now });
      throw typedError("E_REHOME_LINK_EXPIRED", "re-home link expired");
    }
    if (row.consumed) {
      // A consumed link never re-keys twice.
      await this.#refuseRehome({ link: row, reason: "E_REHOME_LINK_CONSUMED", did: row.did, deviceId: row.deviceId, now });
      throw typedError("E_REHOME_LINK_CONSUMED", "re-home link already consumed");
    }
    return row;
  }

  /** Audit observer for every refusal — landed, awaited, never fatal. */
  async #refuseRehome({ link, reason, did = null, deviceId = null, now = () => new Date() }) {
    try {
      await this.onRehomeEvent?.({
        kind: "refused", linkId: link?._id ?? null, registrationId: link?.registrationId ?? null,
        did: did ?? link?.did ?? null, deviceId: deviceId ?? null,
        mintedBy: link?.mintedBy ?? null, serveOrigin: null, reason,
      });
    } catch {
      // Never fail the refusal over an observer.
    }
    return now();
  }

  /**
   * Re-bind discipline (ac-12/ac-13): one ACTIVE key registration per
   * (did, deviceId). When a fresh registration lands on a slot that already
   * holds an active one — the same physical device re-binding (forgotten-PIN
   * unblock via the owner-routed link) — the prior row is retired as
   * "revoked" (it stays visible in the member view) and its active session
   * is superseded.
   */
  async supersedeDeviceSlot({ did, deviceId }) {
    const active = await this.deviceRegistrations.find({ did, deviceId, status: "active" });
    for (const row of active) {
      await this.deviceRegistrations.updateOne(
        { _id: row._id },
        { $set: { status: "revoked", revokedAt: new Date().toISOString() } },
      );
      await this.sessions.updateOne({ did, deviceId, status: "active" }, { $set: { status: "superseded" } });
    }
    return active.length;
  }

  /**
   * Revoke one device registration and supersede its (did, deviceId) active
   * sessions. The identity itself is untouched — revocation ends access for
   * this device scope only.
   */
  async revokeRegistration({ registrationId }) {
    const registration = await this.deviceRegistrations.findOne({ _id: registrationId });
    if (!registration) {
      throw typedError("E_REGISTRATION_UNKNOWN", `no device registration ${registrationId}`);
    }
    await this.deviceRegistrations.updateOne(
      { _id: registrationId },
      { $set: { status: "revoked", revokedAt: new Date().toISOString() } },
    );
    const active = await this.sessions.find({ did: registration.did, deviceId: registration.deviceId, status: "active" });
    for (const row of active) {
      await this.sessions.updateOne({ _id: row._id }, { $set: { status: "superseded" } });
    }
    return { revoked: registrationId, supersededSessions: active.length };
  }

  /**
   * Shared one-time-row lookup: unknown / expired / consumed, stored value is
   * a sha256 hash of the presented plaintext.
   */
  async consumeOneTimeRow({ collection, valueField, value, now, unknownCode, expiredCode, consumedCode, revokedCode = null }) {
    if (!value) throw typedError(unknownCode, "no value presented");
    const row = await collection.findOne({ [valueField]: this.hash(value) });
    if (!row) throw typedError(unknownCode, "no such one-time value");
    if (new Date(row.expiresAt).getTime() <= now().getTime()) {
      throw typedError(expiredCode, "one-time value expired");
    }
    if (revokedCode && row.revokedAt) throw typedError(revokedCode, "one-time value was revoked");
    if (row.consumed) throw typedError(consumedCode, "one-time value already consumed");
    return row;
  }
}

/** PORCH-344: the challenge-round device signature check. */
function challengeDidVerify(publicKeyJwk, nonce, signature) {
  if (!publicKeyJwk || !nonce || !signature) return false;
  return verifyDeviceSignatureRaw({ publicKeyJwk, message: nonce, signature });
}

/** Custody invariant: OKP Ed25519 public JWK only — no `d`, no other key types. */
function assertAcceptableKey(publicKeyJwk) {
  if (!publicKeyJwk || typeof publicKeyJwk !== "object") {
    throw typedError("E_KEY_TYPE_REJECTED", "publicKeyJwk must be an OKP Ed25519 JWK");
  }
  if (publicKeyJwk.kty !== "OKP" || publicKeyJwk.crv !== "Ed25519") {
    throw typedError("E_KEY_TYPE_REJECTED", "device keys must be OKP Ed25519 JWKs");
  }
  if ("d" in publicKeyJwk || publicKeyJwk.d != null) {
    throw typedError("E_PRIVATE_KEY_REJECTED", "device keys are public-only: private key material (d) is never accepted");
  }
}

export default DeviceService;