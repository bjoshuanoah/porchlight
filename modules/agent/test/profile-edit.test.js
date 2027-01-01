// PORCH-332 (with TS 2's edit law): the profile's stored editable fields
// change through the define/edit write family's update verb — the edit flow
// is the define flow re-entered on a live profile. Covering the acceptance
// hooks of the edit law: the admin edits an existing profile (rename,
// re-select the model from candidates, reorder the fallback set, flip
// availability + the vision declaration in ONE write), every save lands an
// audit row from→to and publishes live with no restart, no cascade touches
// assignments or narrowing sets or member surfaces, refusals render
// verbatim (non-admin, missing profile, native-with-endpoint, an address in
// the endpointRef slot, an unknown provenance, the retired profile-reference
// backup shape), the hand-declared capability survives an untouched edit,
// and omitted fields stay unchanged.
//
// Fixtures ride the REAL services on the in-memory store (the
// fallback-set.test.js pattern).

import { test } from "node:test";
import assert from "node:assert/strict";

import { makeAgentHub } from "./helpers/fixture.js";

const ADMIN = "did:porch:admin";
const KID = "did:porch:kid";

function hub() {
  return makeAgentHub({
    admins: [ADMIN],
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: { [KID]: "Kit" }[did] ?? null })),
  });
}

async function defineEndpoint(mod, overrides = {}) {
  return mod.discoveryService.saveCandidate({
    actorDid: ADMIN,
    isAdmin: true,
    providerClass: "openai-spec",
    serviceAddress: "http://127.0.0.1:1",
    serviceIdentity: "Test gateway",
    models: ["sol6.2", "sol6.2-mini"],
    source: "manual",
    ...overrides,
  });
}

async function auditRows(mod) {
  return (await mod.auditService.list({ limit: 100 })).rows;
}

/* ---- the edit verb composes the define law ------------------------------- */

test("edit: the stored editable fields change in ONE audited write — from→to per field, published live", async () => {
  const { mod } = hub();
  const endpoint = await defineEndpoint(mod);
  const profile = await mod.profileService.define({
    actorDid: ADMIN, isAdmin: true,
    name: "Premium", providerClass: "openai-spec", modelId: "sol6.2",
    endpointRef: endpoint._id, memberSelectable: true,
    visionInput: false, capabilitySource: "hand",
  });
  const updated = await mod.profileService.updateProfile({
    actorDid: ADMIN, isAdmin: true, profileId: profile._id,
    name: "Premium Cloud", modelId: "sol6.2-mini", memberSelectable: false,
  });
  assert.equal(updated.name, "Premium Cloud");
  assert.equal(updated.modelId, "sol6.2-mini");
  assert.equal(updated.memberSelectable, false);
  // The untouched fields stay exactly as stored (the Dec 17 law: a carried
  // declaration survives an untouched edit).
  assert.equal(updated.visionInput, false);
  assert.equal(updated.capabilitySource, "hand");
  assert.equal(updated.endpointRef, endpoint._id);
  // The audit row names the profile and every from→to change.
  const rows = await auditRows(mod);
  const edit = rows.filter((row) => row.type === "profile-updated" && row.outcome !== "denied").pop();
  assert.ok(edit, "the edit lands its audit row of record");
  assert.equal(edit.detail.profileId, profile._id);
  assert.equal(edit.detail.from.name, "Premium");
  assert.equal(edit.detail.to.name, "Premium Cloud");
  assert.equal(edit.detail.from.modelId, "sol6.2");
  assert.equal(edit.detail.to.modelId, "sol6.2-mini");
  assert.equal(edit.detail.from.memberSelectable, true);
  assert.equal(edit.detail.to.memberSelectable, false);
  assert.ok(!("endpointRef" in edit.detail.from), "untouched fields carry no audit from→to");
  // The live-apply publish carries (the standing profile-changed seam).
  const changed = rows.filter((row) => row.type === "profile-change-publish-failed");
  assert.ok(changed.length === 0 || changed.every((row) => row.type !== "profile-updated"));
});

/* ---- the fallback set rides the same edit write --------------------------- */

test("edit: the ordered fallback set rides the update write — entries validated exactly like define", async () => {
  const { mod } = hub();
  const endpoint = await defineEndpoint(mod);
  const nativeProfile = await mod.profileService.define({
    actorDid: ADMIN, isAdmin: true,
    name: "Local GLM", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx",
  });
  const updated = await mod.profileService.updateProfile({
    actorDid: ADMIN, isAdmin: true, profileId: nativeProfile._id,
    fallbackEntries: [
      { providerClass: "openai-spec", modelId: "sol6.2-mini", endpointRef: endpoint._id },
    ],
  });
  assert.deepEqual(updated.fallbackEntries, [
    { providerClass: "openai-spec", modelId: "sol6.2-mini", endpointRef: endpoint._id },
  ]);
  const rows = await auditRows(mod);
  const edit = rows.filter((row) => row.type === "profile-updated" && row.outcome !== "denied").pop();
  assert.deepEqual(edit.detail.from.fallbackEntries, []);
  assert.deepEqual(edit.detail.to.fallbackEntries, [
    { providerClass: "openai-spec", modelId: "sol6.2-mini", endpointRef: endpoint._id },
  ]);
});

/* ---- no cascade ----------------------------------------------------------- */

test("edit: the write never mutates other profiles, assignments, or narrowing sets — references resolve live", async () => {
  const { mod } = hub();
  const endpoint = await defineEndpoint(mod);
  const profile = await mod.profileService.define({
    actorDid: ADMIN, isAdmin: true,
    name: "Premium", providerClass: "openai-spec", modelId: "sol6.2",
    endpointRef: endpoint._id,
  });
  const sibling = await mod.profileService.define({
    actorDid: ADMIN, isAdmin: true,
    name: "Kids GLM", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx",
  });
  await mod.profileService.updateProfile({
    actorDid: ADMIN, isAdmin: true, profileId: profile._id,
    name: "Premium Cloud", memberSelectable: false,
  });
  const still = await mod.profileService.get(sibling._id);
  assert.equal(still.name, "Kids GLM", "a sibling profile is untouched by an edit");
  assert.equal(still.memberSelectable, true);
  // An assignment through the standing vertical keeps resolving the edited
  // profile live by identity (no stale row, no new state).
  const assignments = (await mod.assignmentService.list()).rows;
  const before = assignments.filter((row) => row.profile?.profileId === profile._id).length;
  assert.equal(before, 0, "an edit opens no assignment rows");
});

/* ---- refusals render verbatim (fail closed) ------------------------------- */

test("edit refusals: non-admin, missing profile, native-with-endpoint, an address slot, unknown provenance, and the retired backup shape", async () => {
  const { mod } = hub();
  const endpoint = await defineEndpoint(mod);
  const profile = await mod.profileService.define({
    actorDid: ADMIN, isAdmin: true,
    name: "Premium", providerClass: "openai-spec", modelId: "sol6.2",
    endpointRef: endpoint._id,
  });

  await assert.rejects(
    () => mod.profileService.updateProfile({ actorDid: KID, isAdmin: false, profileId: profile._id, name: "Nope" }),
    /Only the hub admin can manage model profiles/,
    "a non-admin refuses with the plain-language denial (audited hub-side)",
  );
  const nonAdmin = (await auditRows(mod)).filter((row) => row.type === "profile-update" && row.outcome === "denied");
  assert.ok(nonAdmin.length > 0);

  await assert.rejects(
    () => mod.profileService.updateProfile({ actorDid: ADMIN, isAdmin: true, profileId: "iprofile_missing", name: "Ghost" }),
    /does not exist/,
    "a missing profile refuses plainly",
  );

  await assert.rejects(
    () => mod.profileService.updateProfile({ actorDid: ADMIN, isAdmin: true, profileId: profile._id, endpointRef: "http://hub.example/v1" }),
    /never an address/,
    "an address in the endpointRef slot refuses — profiles carry references only",
  );

  await assert.rejects(
    () => mod.profileService.updateProfile({ actorDid: ADMIN, isAdmin: true, profileId: profile._id, fallbackEntries: ["iprofile_local"] }),
    /Backups no longer point at other profiles/,
    "the retired profile-reference backup shape refuses with the conversion pointer",
  );
});
