// PORCH-307 — hub address change: the identity transfer surface. The DID
// never changes anywhere; the transfer moves only the service plane:
// the recorded issuer transitions (owner-driven, one row per move) and the
// re-pin claims (fresh did-doc-plane handoff attestations against a
// recorded transition, verified by re-pinning networks through the standing
// verifyHandoff contract).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "@porchlight/shared";
import { AddressTransferService } from "../src/services/address-transfer.service.js";
import { DidService } from "../src/services/did.service.js";
import { HubSigningService } from "../src/services/signing.service.js";
import { TrustService } from "../src/services/trust.service.js";

const OLD_ISSUER = "https://porch.love";
const NEW_ISSUER = "https://porch.example";

function fixture({ hubUrlFn = () => NEW_ISSUER } = {}) {
  const db = createMemoryStore();
  const signing = new HubSigningService(db.collection("issuer_keys"));
  const dids = new DidService({ identities: db.collection("identities"), didDocuments: db.collection("did_documents"), signing });
  const transfers = new AddressTransferService({
    identities: db.collection("identities"),
    addressTransitions: db.collection("address_transitions"),
    signing,
    hubUrlFn,
  });
  return { db, signing, dids, transfers };
}

async function homedIdentity(dids, { actorType = "human" } = {}) {
  const row = await dids.createIdentity({ actorType, displayName: "Susan", firstName: "Susan", lastName: "Noah" });
  await dids.putDocument(row.did, { hubUrlFn: () => OLD_ISSUER });
  return row;
}

test("the owner action records an issuer transition: one row per transfer, idempotent on re-run", async () => {
  const { transfers } = fixture();
  const first = await transfers.recordTransition({ transferId: "xfer_1", from: OLD_ISSUER, to: NEW_ISSUER, at: "2026-12-23T00:00:00.000Z" });
  assert.equal(first.recorded, true);
  assert.equal(first.transition.transferId, "xfer_1");
  assert.equal(first.transition.from, OLD_ISSUER);
  assert.equal(first.transition.to, NEW_ISSUER);
  assert.equal(first.transition.status, "complete");
  // The same transfer re-recorded (an idempotent re-run of the owner
  // action) never inserts a second row.
  const again = await transfers.recordTransition({ transferId: "xfer_1", from: OLD_ISSUER, to: NEW_ISSUER, at: "2026-12-23T00:00:01.000Z" });
  assert.equal(again.recorded, false);
  assert.equal((await transfers.listTransitions()).length, 1);
});

test("a claimed re-pin attestation verifies through the standing handoff machinery", async () => {
  const { signing, dids, transfers } = fixture();
  const identity = await homedIdentity(dids);
  await transfers.recordTransition({ transferId: "xfer_1", from: OLD_ISSUER, to: NEW_ISSUER, at: "2026-12-23T00:00:00.000Z" });

  const claim = await transfers.claimHandoff({ did: identity.did, oldIssuer: OLD_ISSUER });
  assert.equal(claim.did, identity.did, "the DID never changes: the same did re-pins");
  assert.equal(claim.oldIssuer, OLD_ISSUER);
  assert.equal(claim.newIssuer, NEW_ISSUER);

  // The re-pinning network verifies against the OLD issuer's published
  // did-doc keys (TrustService.verifyHandoff's standing contract).
  const trust = new TrustService({ authCodes: null, sessions: null, signing, hubUrlFn: null });
  const transport = async (url) => {
    if (!url.endsWith("/.well-known/identity-keys.json")) throw new Error(`unexpected consult ${url}`);
    return new Response(JSON.stringify(await signing.didDocPublicKeys()), { status: 200, headers: { "content-type": "application/json" } });
  };
  const { payload } = await trust.verifyHandoff(claim.handoffToken, { oldIssuer: OLD_ISSUER, transport });
  assert.equal(payload.typ, "porchlight-handoff");
  assert.equal(payload.did, identity.did);
  assert.equal(payload.oldIssuer, OLD_ISSUER);
  assert.equal(payload.newIssuer, NEW_ISSUER);
});

test("claims fail closed: no recorded transition, no attestation", async () => {
  const { dids, transfers } = fixture();
  const identity = await homedIdentity(dids);
  // No transition recorded at all.
  await assert.rejects(() => transfers.claimHandoff({ did: identity.did, oldIssuer: OLD_ISSUER }), { code: "E_NO_SUCH_TRANSITION" });
  // A recorded move never claims to an issuer that was not its target.
  await transfers.recordTransition({ transferId: "xfer_1", from: OLD_ISSUER, to: NEW_ISSUER, at: "2026-12-23T00:00:00.000Z" });
  await assert.rejects(() => transfers.claimHandoff({ did: identity.did, oldIssuer: "https://elsewhere.example" }), { code: "E_NO_SUCH_TRANSITION" });
});

test("claims fail closed: unknown, migrated, and missing-field requests never mint", async () => {
  const { dids, transfers } = fixture();
  const identity = await homedIdentity(dids);
  await transfers.recordTransition({ transferId: "xfer_1", from: OLD_ISSUER, to: NEW_ISSUER, at: "2026-12-23T00:00:00.000Z" });
  // Unknown did.
  await assert.rejects(() => transfers.claimHandoff({ did: "did:porch:unknown", oldIssuer: OLD_ISSUER }), { code: "E_IDENTITY_NOT_FOUND" });
  // Homed here but the same issuer pair is not a transition (same-hub
  // same-address is the restart case: zero identity work).
  await assert.rejects(() => transfers.claimHandoff({ did: identity.did, oldIssuer: NEW_ISSUER }), { code: "E_NO_SUCH_TRANSITION" });
  await assert.rejects(() => transfers.claimHandoff({ did: identity.did }), { code: "E_TRANSFER_FIELDS_REQUIRED" });
  await assert.rejects(() => transfers.claimHandoff({}), { code: "E_TRANSFER_FIELDS_REQUIRED" });
});

test("a hub with no issuer of record records and claims nothing", async () => {
  const { dids, transfers } = fixture({ hubUrlFn: () => null });
  const identity = await homedIdentity(dids);
  await assert.rejects(() => transfers.claimHandoff({ did: identity.did, oldIssuer: OLD_ISSUER }), { code: "E_HUB_URL_REQUIRED" });
});

test("recordTransition refuses missing fields", async () => {
  const { transfers } = fixture();
  await assert.rejects(() => transfers.recordTransition({ transferId: "xfer_1", from: OLD_ISSUER }), { code: "E_TRANSFER_FIELDS_REQUIRED" });
});

test("service-plane sweep: after a full transition the identity row and its document carry no hostname-encoded state", async () => {
  const { db, signing, dids, transfers } = fixture();
  const identity = await homedIdentity(dids);
  await transfers.recordTransition({ transferId: "xfer_1", from: OLD_ISSUER, to: NEW_ISSUER, at: "2026-12-23T00:00:00.000Z" });
  await dids.repointDocument(identity.did, { hubUrlFn: () => NEW_ISSUER });
  const identityRow = await db.collection("identities").findOne({ did: identity.did });
  const document = await dids.getDocument(identity.did);
  // The DID is untouched, still opaque and hub-independent.
  assert.equal(identityRow.did, identity.did);
  assert.equal(identityRow.homingStatus, "home");
  assert.equal(document.id, identity.did);
  // The service plane moved — and only hostname material lives there.
  for (const entry of document.service) {
    assert.equal(entry.serviceEndpoint, NEW_ISSUER);
  }
  void signing;
});
