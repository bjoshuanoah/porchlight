import { AuthService } from "./services/auth.service.js";
import { DeviceService } from "./services/device.service.js";
import { DidService } from "./services/did.service.js";
import { WebfingerService } from "./services/webfinger.service.js";
import { AccountService } from "./services/account.service.js";
import { FamilyService } from "./services/family.service.js";
import { AvatarService } from "./services/avatar.service.js";
import { TrustService } from "./services/trust.service.js";
import { MigrationService } from "./services/migration.service.js";
import { HubSigningService, sha256 } from "./services/signing.service.js";
import { AddressTransferService } from "./services/address-transfer.service.js";
import { AuthController } from "./controllers/auth.controller.js";
import { AccountController } from "./controllers/account.controller.js";
import { FamilyController } from "./controllers/family.controller.js";
import { AvatarController } from "./controllers/avatar.controller.js";
import { DeviceController } from "./controllers/device.controller.js";
import { DidController } from "./controllers/did.controller.js";
import { OidcController } from "./controllers/oidc.controller.js";
import { MigrationController } from "./controllers/migration.controller.js";
import { WellKnownController } from "./controllers/well-known.controller.js";
import { createIdentityRouter, createWellKnownRouter } from "./routes.js";

/**
 * Identity module assembly. Builds the full route → controller → service →
 * model path from an injected domain store (+ optional hub-URL provider):
 * the identity module owns every identity collection; social references
 * identity by DID only and never imports this file's internals.
 *
 * @param {import("@porchlight/shared").StoreLike} store
 * @param {{ hubUrl?: () => string|null, ledger?: { record: (step: string, detail?: object) => Promise<void> }, adoptionEnabled?: boolean, log?: ((line: string) => void) | null, onDeviceLinkMinted?: (event: { did: string, grantId: string }) => unknown, hubState?: (() => { hubUrl?: string|null, issuer?: string|null, instanceId?: string|null, transfer?: object|null } | null) | null }} [options]
 *        `adoptionEnabled` (PORCH-026) re-enters second-hub identity
 *        adoption: flag-hidden by default (V1 build offers creation only).
 *        `log` (PORCH-019) is the auth-failure capture sink; defaults to
 *        console.log (the hub supervisor pipes it into logs/hub.log).
 *        `onDeviceLinkMinted` (PORCH-059) is the device-notifications
 *        observer the hub runtime wires to the social push pipeline.
 `hubState` (PORCH-307) is the hub runtime's late-bound provider
 for the /.well-known/porchlight-hub-state record — the address of
 record + issuer + instance identity + last owner-driven transfer.
 `onRehomeEvent` (PORCH-344) is the device-recovery audit observer:
 every re-home mint, consumption, refusal, and re-key lands exactly
 one event; the hub runtime wires it to the audit writer.
 */
export function assembleIdentityModule(store, options = {}) {
  const hubUrlFn = options.hubUrl ?? (() => null);
  const ledger = options.ledger ?? { record: async () => {} };
  const collection = store.collection.bind(store);
  const signing = new HubSigningService(collection("issuer_keys"));
  const didService = new DidService({ identities: collection("identities"), didDocuments: collection("did_documents"), signing });
  const deviceService = new DeviceService({
    deviceRegistrations: collection("device_registrations"),
    pairingCodes: collection("pairing_codes"),
    deviceLinks: collection("device_links"),
    // PORCH-344 device recovery: the re-home family's own one-time rows —
    // mint links target an existing registration; consume challenges carry
    // the signature round (the challengeModel shape, separate collection).
    rehomeLinks: collection("rehome_links"),
    rehomeChallenges: collection("rehome_challenges"),
    sessions: collection("sessions"),
    hash: sha256,
    onDeviceLinkMinted: options.onDeviceLinkMinted ?? null,
    // PORCH-065: the hub runtime wires the self-reauth consume → address
    // re-point trigger here; absent (null) everywhere else.
    onDeviceLinkConsumed: options.onDeviceLinkConsumed ?? null,
    // PORCH-344: every re-home mint, consumption, refusal, and re-key lands
    // an audit event through this observer (resolved names, never rendered
    // DIDs); fire-and-observe.
    onRehomeEvent: options.onRehomeEvent ?? null,
  });
  const authService = new AuthService({
    challenges: collection("challenges"),
    sessions: collection("sessions"),
    deviceRegistrations: collection("device_registrations"),
    hash: sha256,
  });
  const webfingerService = new WebfingerService({ didService, hubUrlFn });
  const accountService = new AccountService({
    identities: collection("identities"),
    didService,
    deviceRegistrations: collection("device_registrations"),
    adoptionEnabled: options.adoptionEnabled === true,
  });
  // PORCH-138: the family organizer of record (family governance ruling).
  // Families are identity-plane relations between existing identities; the
  // home access model consumes their facts through server-wired callbacks.
  const familyService = new FamilyService(
    collection("families"),
    // The family audit family: the append-only designation history (PORCH-310).
    { identities: collection("identities"), audit: collection("family_audit") },
  );
  // PORCH-070: the member avatar plane — the byte store is wired by the hub
  // runtime to the media pipeline's content-addressed store (same root,
  // shared re-point); absent, every surface refuses plainly and nothing is
  // stored. SERVING accepts any member token of this hub through the wired
  // verifier (identity sessions always; social membership tokens late-bound
  // by the hub router, since social assembles after identity).
  const avatarOptions = options.avatar ?? {};
  const avatarService = new AvatarService({
    identities: collection("identities"),
    authService,
    blobs: avatarOptions.blobs ?? null,
    verifyMemberToken: avatarOptions.verifyMemberToken ?? null,
  });
  const trustService = new TrustService({
    authCodes: collection("auth_codes"),
    sessions: collection("sessions"),
    signing,
    hubUrlFn,
  });
  const migrationService = new MigrationService({
    identities: collection("identities"),
    didDocuments: collection("did_documents"),
    deviceRegistrations: collection("device_registrations"),
    signing,
    didService,
    hubUrlFn,
  });
  // PORCH-307: hub address change — the recorded issuer transitions + the
  // re-pin attestations (did-doc plane, signed by the shared keystore).
  const addressTransferService = new AddressTransferService({
    identities: collection("identities"),
    addressTransitions: collection("address_transitions"),
    signing,
    hubUrlFn,
  });

  const controllers = {
    auth: new AuthController(authService, didService, options.log ?? null),
    account: new AccountController(accountService, authService, ledger, options.log ?? null),
    family: new FamilyController(familyService, authService, options.log ?? null),
    avatar: new AvatarController(accountService, avatarService, options.log ?? null),
    device: new DeviceController(deviceService, authService, options.log ?? null),
    did: new DidController(didService),
    oidc: new OidcController(trustService, authService, options.log ?? null),
    migration: new MigrationController(migrationService, authService, options.log ?? null, addressTransferService),
    wellKnown: new WellKnownController({ webfingerService, signing, hubUrlFn, hubState: options.hubState ?? null }),
  };

  return {
    signing,
    didService,
    accountService,
    familyService,
    avatarService,
    authService,
    deviceService,
    webfingerService,
    trustService,
    migrationService,
    addressTransferService,
    controllers,
    api: createIdentityRouter(controllers),
    wellKnown: createWellKnownRouter(controllers.wellKnown),
  };
}

export default assembleIdentityModule;