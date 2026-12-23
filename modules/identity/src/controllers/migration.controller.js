
import { requireSessionOr401 } from "../util/session-guard.js";

/**
 * Migration controller: transport only. Identity mobility is first-class:
 * the outgoing hub issues an operator-signed handoff token and marks the
 * homing pointer moved; the receiving hub ingests the identity after
 * verifying the handoff (ac-4). PORCH-307 adds the address-change claim:
 * the same handoff token family, minted against a recorded owner-driven
 * hub address transition, for networks re-pinning a member's issuer.
 */
export class MigrationController {
  /**
   * @param {import("migrationService").MigrationService} migrationService
   * @param {import("authService").AuthService} authService
   * @param {((line: string) => void) | null} [log] - auth-failure capture sink (PORCH-019).
   * @param {import("addressTransferService").AddressTransferService | null} [addressTransferService]
   *        PORCH-307: the address-change transfer service (claims). Null in
   *        test assemblies that never carry the transfer surface.
   */
  constructor(migrationService, authService, log = null, addressTransferService = null) {
    this.migrationService = migrationService;
    this.authService = authService;
    this.log = log;
    this.addressTransferService = addressTransferService;
  }

  /** Resolve the Bearer access token to a session identity or fail closed (401). */
  async requireSession(req, res) {
    return requireSessionOr401({ req, res, authService: this.authService, log: this.log });
  }

  /**
   * POST /migration/handoff {did, newIssuer} — issuing a handoff token moves a
   * homing pointer; that is an identity write, so it is session-bound to the
   * did: a member migrates only their own identity. (Receiving stays
   * token-verified — the signed handoff token is the receiving hub's proof.)
   */
  issueHandoff = async (req, res) => {
    const session = await this.requireSession(req, res);
    if (!session) return;
    const { did, newIssuer } = req.body ?? {};
    if (!did || !newIssuer) return res.status(400).json({ error: "did and newIssuer required", code: "E_FIELDS_REQUIRED" });
    if (did !== session.did) {
      return res.status(403).json({ error: "handoff tokens are issued only for your own identity", code: "E_FORBIDDEN" });
    }
    try {
      const result = await this.migrationService.issueHandoff({ did, newIssuer });
      res.status(201).json(result);
    } catch (error) {
      if (error.code === "E_IDENTITY_NOT_FOUND") return res.status(404).json({ error: error.message, code: error.code });
      res.status(500).json({ error: error.message, code: error.code ?? "E_INTERNAL" });
    }
  };

  /** POST /migration/receive {handoffToken, did, envelope, oldIssuer} — new hub ingests after verification. */
  receiveMigration = async (req, res) => {
    const { handoffToken, did, envelope, oldIssuer } = req.body ?? {};
    if (!handoffToken || !did || !envelope || !oldIssuer) {
      return res.status(400).json({ error: "handoffToken, did, envelope and oldIssuer required", code: "E_FIELDS_REQUIRED" });
    }
    try {
      const result = await this.migrationService.receiveMigration({ handoffToken, did, envelope, oldIssuer });
      res.status(result.adopted === "existing" ? 200 : 201).json(result);
    } catch (error) {
      const statusByCode = {
        E_HANDOFF_INVALID: 401,
        E_HANDOFF_EXPIRED: 401,
        E_HANDOFF_MISMATCH: 401,
        E_OLD_HUB_KEYSET_MISMATCH: 401,
        E_HANDOFF_DID_MISMATCH: 401,
      };
      res.status(statusByCode[error.code] ?? 500).json({ error: error.message, code: error.code ?? "E_INTERNAL" });
    }
  };

  /**
   * POST /migration/address-handoff/claim {did, oldIssuer} — PORCH-307: the
   * degenerate-case re-pin. Same-hub-new-address is the issuer transition of
   * the migration flow: a network pinned to the old issuer claims a fresh
   * did-doc-plane attestation ({did, oldIssuer, newIssuer}) and re-pins only
   * after verifying it against the old hub's published did-doc keys
   * (TrustService.verifyHandoff's standing contract). The hub attests only
   * what an owner action recorded — no transition, no mint; the DID never
   * changes anywhere.
   */
  claimAddressHandoff = async (req, res) => {
    if (!this.addressTransferService) {
      return res.status(501).json({ error: "this hub carries no address transfer surface", code: "E_TRANSFER_UNAVAILABLE" });
    }
    const { did, oldIssuer } = req.body ?? {};
    if (!did || !oldIssuer) {
      return res.status(400).json({ error: "did and oldIssuer required", code: "E_FIELDS_REQUIRED" });
    }
    try {
      const result = await this.addressTransferService.claimHandoff({ did, oldIssuer: String(oldIssuer) });
      res.status(201).json(result);
    } catch (error) {
      const statusByCode = {
        E_TRANSFER_FIELDS_REQUIRED: 400,
        E_NO_SUCH_TRANSITION: 409,
        E_IDENTITY_NOT_FOUND: 404,
        E_HUB_URL_REQUIRED: 503,
      };
      res.status(statusByCode[error.code] ?? 500).json({ error: error.message, code: error.code ?? "E_INTERNAL" });
    }
  };
}

export default MigrationController;