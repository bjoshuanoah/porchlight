/**
 * PORCH-307 — hub address change: the identity-transfer service of record.
 *
 * The founding identity law: nothing identity-bearing is ever stored at the
 * domain-name level. DIDs are opaque, hub-independent identifiers by
 * construction, so a hub address change moves ONLY the service plane — the
 * DID document's service entries and the OIDC issuer (issuer = serving
 * origin, so a domain change is an issuer change).
 *
 * This service owns the two identity-plane parts of that move:
 *
 * - the recorded issuer transition. The hub's re-point orchestration
 *   (apps/server reauth service, composition layer) records every owner-
 *   driven address move here: {transferId, from, to, at}. The record is
 *   what makes the transition verifiable afterward — a re-pinning network
 *   may claim a fresh handoff attestation only against a transition that
 *   was actually recorded by an owner action.
 * - the re-pin attestations. Same-hub-new-address is the degenerate case of
 *   the identity-migration flow: a network pinned to the old issuer re-pins
 *   to the new issuer against a did-doc-plane handoff token signed by this
 *   hub's operator-held identity-plane key — the same token family
 *   `MigrationService` signs and `TrustService.verifyHandoff` verifies.
 *   Nothing identity-adjacent moves: the DID never changes, the identity
 *   row stays homed here, keys and memberships are untouched.
 */
export class AddressTransferService {
  /**
   * @param {object} deps
   * @param {import("@porchlight/shared").CollectionLike} deps.identities `identities`
   * @param {import("@porchlight/shared").CollectionLike} deps.addressTransitions `address_transitions`
   * @param {import("./signing.service.js").HubSigningService} deps.signing
   * @param {() => string|null} deps.hubUrlFn this hub's issuer provider.
   */
  constructor({ identities, addressTransitions, signing, hubUrlFn }) {
    this.identities = identities;
    this.addressTransitions = addressTransitions;
    this.signing = signing;
    this.hubUrlFn = hubUrlFn;
  }

  #resolveOldIssuer() {
    const issuer = this.hubUrlFn?.() ?? null;
    if (!issuer) {
      const error = new Error("hub URL provider returned no issuer; refusing to record an address transition");
      error.code = "E_HUB_URL_REQUIRED";
      throw error;
    }
    return issuer;
  }

  /**
   * Record an owner-driven address move (the owner action's issuer-transition
   * step). One row per move: {transferId, from, to, at, status}. The transfer
   * id comes from the orchestrating owner action; the old issuer is the hub's
   * issuer as read when the action was verified — passed in by the caller,
   * never derived after the fact. Idempotent per transferId: a re-run of the
   * same transfer never inserts a second row.
   * → { recorded: boolean, transition }.
   */
  async recordTransition({ transferId, from, to, at, status = "complete" } = {}) {
    if (!transferId || !from || !to || !at) {
      const error = new Error("transferId, from, to and at are required to record an address transition");
      error.code = "E_TRANSFER_FIELDS_REQUIRED";
      throw error;
    }
    const existing = await this.addressTransitions.findOne({ transferId });
    if (existing) {
      return { recorded: false, transition: existing };
    }
    const transition = {
      _id: `xfer_${transferId}`,
      transferId: String(transferId),
      from: String(from),
      to: String(to),
      at: String(at),
      status: status === "partial" ? "partial" : "complete",
      createdAt: new Date().toISOString(),
    };
    await this.addressTransitions.insertOne(transition);
    return { recorded: true, transition };
  }

  /** Every recorded transition, newest last (owner-surface and diagnostics reads). */
  async listTransitions() {
    return this.addressTransitions.find({});
  }

  /**
   * The recorded transition that carried this hub from `from` to the CURRENT
   * issuer. Claims only ever re-pin to issuers the hub actually moved to, by
   * an owner-recorded action — never a minted-from-nothing attestation.
   */
  async #recordedTransitionFor({ from, to }) {
    if (!from || !to) return null;
    if (String(from) === String(to)) return null;
    const rows = await this.addressTransitions.find({});
    return (
      rows
        .filter((row) => row.from === String(from) && row.to === String(to))
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] ?? null
    );
  }

  /**
   * The re-pin claim: a fresh did-doc-plane handoff attestation for one homed
   * identity, issued only against a recorded owner-driven transition that
   * carried the hub from `oldIssuer` to the CURRENT issuer. Fails closed —
   * unknown identity, foreign issuer pair, no such transition, or a hub with
   * no issuer to attest never mint. The DID is unchanged by construction:
   * the attestation carries {did, oldIssuer, newIssuer} and nothing else.
   * → { handoffToken, did, oldIssuer, newIssuer, expiresAt }.
   */
  async claimHandoff({ did, oldIssuer } = {}) {
    if (!did || !oldIssuer) {
      const error = new Error("did and oldIssuer are required to claim a re-pin attestation");
      error.code = "E_TRANSFER_FIELDS_REQUIRED";
      throw error;
    }
    const newIssuer = this.#resolveOldIssuer();
    const identity = await this.identities.findOne({ did });
    if (!identity || identity.homingStatus !== "home") {
      const error = new Error(`no identity homed here for did "${did}" — nothing to attest`);
      error.code = "E_IDENTITY_NOT_FOUND";
      throw error;
    }
    const transition = await this.#recordedTransitionFor({ from: oldIssuer, to: newIssuer });
    if (!transition) {
      const error = new Error(
        `no recorded address transition carried this hub from "${oldIssuer}" to "${newIssuer}" — the claim is refused`,
      );
      error.code = "E_NO_SUCH_TRANSITION";
      throw error;
    }
    const handoffToken = await this.signing.signHandoffToken({ did, oldIssuer: String(oldIssuer), newIssuer });
    const { exp } = await this.signing.verifyHandoffToken(handoffToken);
    return {
      handoffToken,
      did,
      oldIssuer: String(oldIssuer),
      newIssuer,
      transferId: transition.transferId,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }
}

export default AddressTransferService;
