// PORCH-307 — the compliance sweep, CI-pinned: zero hostname-encoded
// identity references anywhere in identity surfaces. Fixture-backed over
// production-shaped stores (rows built by the REAL DidService), with the
// negative class: a hostname-shaped ref in any store fails the sweep, and
// thus the CI check — violations are build fixes, never grandfathered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "@porchlight/shared";
import { checkIdentityRef, sweepIdentityReferences } from "../src/services/compliance.service.js";
import { DidService } from "../src/services/did.service.js";
import { HubSigningService } from "../src/services/signing.service.js";

async function productionShapedFixture() {
  const db = createMemoryStore();
  const signing = new HubSigningService(db.collection("issuer_keys"));
  const dids = new DidService({ identities: db.collection("identities"), didDocuments: db.collection("did_documents"), signing });
  const identities = [];
  for (const [index, actorType] of ["human", "agent", "human"].entries()) {
    const row = await dids.createIdentity({ actorType, displayName: `Member ${index}`, firstName: `First${index}`, lastName: "Noah" });
    await dids.putDocument(row.did, { hubUrlFn: () => "https://porch.love" });
    identities.push({ did: row.did, deviceId: `dev-${index}` });
  }
  return {
    identities: await db.collection("identities").find({}),
    didDocuments: await db.collection("did_documents").find({}),
    deviceRegistrations: identities.map(({ did, deviceId }) => ({ did, deviceId })),
    membershipReferences: identities.map(({ did }, index) => ({ identityRef: did, memberId: `rem_${index}`, roles: ["member"], status: "active" })),
  };
}

test("the sweep over production-shaped fixtures returns zero violations (ac-3)", async () => {
  const stores = await productionShapedFixture();
  const violations = sweepIdentityReferences(stores);
  assert.deepEqual(violations, []);
});

test("every identity-reference slot carries DID-form refs in clean fixtures (ac-3)", async () => {
  const stores = await productionShapedFixture();
  for (const row of stores.identities) assert.match(row.did, /^did:porch:[0-9a-f]{40}$/);
  for (const row of stores.didDocuments) assert.match(row.did, /^did:porch:[0-9a-f]{40}$/);
  for (const row of stores.deviceRegistrations) assert.match(row.did, /^did:porch:[0-9a-f]{40}$/);
  for (const row of stores.membershipReferences) assert.match(row.identityRef, /^did:porch:[0-9a-f]{40}$/);
});

test("a hostname-shaped ref in any store fails the sweep (ac-3, negative class)", () => {
  // URL-encoded identity ref (the exact failure Brian named: DIDs stored at
  // the domain-name level).
  assert.deepEqual(sweepIdentityReferences({ identities: [{ did: "https://porch.love/api/identity/did:porch:aa11" }] }).length, 1);
  // A handle in a reference slot.
  assert.deepEqual(sweepIdentityReferences({ membershipReferences: [{ identityRef: "susan" }] }).length, 1);
  // A naked hostname.
  assert.deepEqual(sweepIdentityReferences({ deviceRegistrations: [{ did: "porch.love/susan" }] }).length, 1);
  // The hostname-derived method class (did:web derives its identifier from
  // a DNS name — a DID-method violation for the registry-class of record).
  assert.deepEqual(sweepIdentityReferences({ identities: [{ did: "did:web:porch.love:susan" }] }).length, 1);
  // A dot-bearing identifier inside an otherwise did-shaped ref.
  assert.deepEqual(sweepIdentityReferences({ identities: [{ did: "did:porch:hub.example:aa11" }] }).length, 1);
  // Each hit names its store kind.
  const hit = sweepIdentityReferences({ identities: [{ did: "https://porch.love" }] })[0];
  assert.equal(hit.kind, "identity");
});

test("DID-form URLs with fragment refs (document keys, service ids) sweep clean", () => {
  assert.equal(checkIdentityRef("did_document_service", "did:porch:" + "a".repeat(40) + "#porchlight-home"), null);
  assert.equal(checkIdentityRef("did_document_verification_method", "did:porch:" + "a".repeat(40) + "#identity-plane-key"), null);
  assert.deepEqual(sweepIdentityReferences({ didDocuments: [] }), []);
});

test("absent stores default to empty and null slots never trip the sweep", () => {
  assert.deepEqual(sweepIdentityReferences(), []);
  assert.deepEqual(sweepIdentityReferences({ identities: [{}] }), []);
});
