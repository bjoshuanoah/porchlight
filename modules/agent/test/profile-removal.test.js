// PORCH-169: guarded model-profile removal over the REAL services and the
// real express vertical (the endpoints.test.js pattern — the endpoint removal
// law mirrored at the profile level). A profile referenced by any live
// ProfileAssignment (agent-type or member-level) or named in any member's
// parental permissive-set narrowing refuses deletion naming every reference
// in plain language (member names, never DIDs), fail closed, audited — the
// profile stays fully functional for its references. An unreferenced profile
// deletes clean and audited, never a cascade. The removal control rides the
// admin profile list (Settings → AI → Agents); its rendering pins live in
// apps/web/test/profile-removal.test.js.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";
import { ProfileService } from "../src/services/profiles.service.js";

const NAMES = {
  "did:porch:admin": "Sam Admin",
  "did:porch:kid": "Ada Pemberton",
  "did:porch:parent": "Pat Pemberton",
};
const memberNames = async (dids) => dids.map((did) => ({ did, displayName: NAMES[did] ?? null }));

const FAMILY = {
  _id: "family-1",
  name: "The Pembertons",
  parentIdentityRefs: ["did:porch:parent"],
  memberIdentityRefs: ["did:porch:kid"],
};

function makeRemovalHub(extra = {}) {
  return makeAgentHub({
    admins: ["did:porch:admin"],
    families: [FAMILY],
    memberNames,
    ...extra,
  });
}

async function defineProfile(hub, name = "Kids GLM", overrides = {}) {
  return hub.mod.profileService.define({
    actorDid: "did:porch:admin",
    isAdmin: true,
    name,
    providerClass: "local-server",
    modelId: "glm-5.3-flash",
    ...overrides,
  });
}

async function countRows(store, name) {
  return (await store.collection(name).find({})).length;
}

test("ac-1: a type-assigned profile refuses deletion naming the agent type in plain language (never the schema key), fail closed, audited — the profile keeps working", async () => {
  const hub = makeRemovalHub();
  const profile = await defineProfile(hub);
  await hub.mod.assignmentService.assign({
    actorDid: "did:porch:admin",
    isAdmin: true,
    target: { agentType: hub.mod.agentType, memberId: null },
    profileId: profile._id,
  });

  const refusal = await assertDenied(
    await hub.mod.profileService.deleteProfile({ actorDid: "did:porch:admin", isAdmin: true, profileId: profile._id }).catch((e) => e),
    "E_PROFILE_DELETE_REFERENCED",
    /can't be removed yet/,
  );
  assert.match(refusal.message, /Personal agents \(per member\)/, "the refusal names the agent type, plain language");
  assert.ok(!refusal.message.includes("household-member"), "the schema key never renders — the naming law");
  assert.match(refusal.message, /Kids GLM/, "the refusal names the profile itself");

  // The refused profile is untouched and fully functional for its reference.
  const listing = await hub.mod.profileService.adminList();
  assert.ok(listing.some((row) => row._id === profile._id), "the profile still renders after the refused attempt");
  assert.equal((await hub.mod.assignmentService.list({ agentType: hub.mod.agentType })).state, "assigned");

  // The refusal and the attempt land audit rows (actor, profile, references).
  const trail = await hub.mod.auditService.list({ limit: 20 });
  const refused = trail.rows.find((row) => row.type === "profile-deleted" && row.outcome === "denied");
  assert.ok(refused, "the refusal is an audit row");
  assert.equal(refused.actorIdentityRef, "did:porch:admin");
  assert.equal(refused.detail.profileId, profile._id);
  assert.equal(refused.detail.name, "Kids GLM");
  assert.deepEqual(refused.detail.referenceLabels, ["Personal agents (per member)"]);
  assert.ok(Array.isArray(refused.detail.referencedBy) && refused.detail.referencedBy.length === 1,
    "every named reference rides the row");
});

test("ac-2: a member-level assignment refusal names the member and their agent — member names and agent names, never DIDs", async () => {
  const hub = makeRemovalHub();
  const profile = await defineProfile(hub);
  await hub.mod.memberAgentService.create({ actorDid: "did:porch:admin", isAdmin: true, name: "Nova", forMemberId: "did:porch:kid" });
  await hub.mod.assignmentService.assign({
    actorDid: "did:porch:admin",
    isAdmin: true,
    target: { agentType: null, memberId: "did:porch:kid" },
    profileId: profile._id,
  });

  const refusal = await assertDenied(
    await hub.mod.profileService.deleteProfile({ actorDid: "did:porch:admin", isAdmin: true, profileId: profile._id }).catch((e) => e),
    "E_PROFILE_DELETE_REFERENCED",
    /Ada Pemberton \(their agent “Nova”\)/,
  );
  assert.ok(!refusal.message.includes("did:porch"), "no DID renders anywhere in the refusal");
});

test("ac-2: a parental narrowing refusal names the family member, plain language — server-side, never client-side-only", async () => {
  const hub = makeRemovalHub();
  const profile = await defineProfile(hub);
  await hub.mod.assignmentService.parentalSet({
    actorDid: "did:porch:parent",
    familyId: FAMILY._id,
    memberId: "did:porch:kid",
    profileIds: [profile._id],
  });

  const refusal = await assertDenied(
    await hub.mod.profileService.deleteProfile({ actorDid: "did:porch:admin", isAdmin: true, profileId: profile._id }).catch((e) => e),
    "E_PROFILE_DELETE_REFERENCED",
    /the family settings for Ada Pemberton/,
  );
  assert.ok(!refusal.message.includes("did:porch"), "no DID renders anywhere in the refusal");
});

test("ac-2: every reference class rides the server-side stores — the guardrail refuses across classes together and fail closed without its stores", async () => {
  const hub = makeRemovalHub();
  const profile = await defineProfile(hub);
  await hub.mod.assignmentService.assign({
    actorDid: "did:porch:admin",
    isAdmin: true,
    target: { agentType: hub.mod.agentType, memberId: null },
    profileId: profile._id,
  });
  await hub.mod.assignmentService.assign({
    actorDid: "did:porch:admin",
    isAdmin: true,
    target: { agentType: null, memberId: "did:porch:kid" },
    profileId: profile._id,
  });
  await hub.mod.memberAgentService.create({ actorDid: "did:porch:admin", isAdmin: true, name: "Nova", forMemberId: "did:porch:kid" });
  await hub.mod.assignmentService.parentalSet({
    actorDid: "did:porch:parent",
    familyId: FAMILY._id,
    memberId: "did:porch:kid",
    profileIds: [profile._id],
  });

  await assertDenied(
    await hub.mod.profileService.deleteProfile({ actorDid: "did:porch:admin", isAdmin: true, profileId: profile._id }).catch((e) => e),
    "E_PROFILE_DELETE_REFERENCED",
    /Personal agents \(per member\), Ada Pemberton \(their agent “Nova”\), the family settings for Ada Pemberton/,
  );
  const trail = await hub.mod.auditService.list({ limit: 20 });
  const refused = trail.rows.find((row) => row.type === "profile-deleted" && row.outcome === "denied");
  assert.equal(refused.detail.referenceLabels.length, 3, "every reference of every class is named");

  // Fail closed: a profile service without its reference stores refuses the
  // same way a live reference does — never an optimistic delete.
  const bare = new ProfileService(hub.store.collection("inference_profiles"), hub.mod.auditService);
  await assertDenied(
    await bare.deleteProfile({ actorDid: "did:porch:admin", isAdmin: true, profileId: profile._id }).catch((e) => e),
    "E_PROFILE_DELETE_REFERENCED",
    /can't be removed yet/,
  );
});

test("ac-3: an unreferenced delete succeeds clean and audited — the profile disappears from every read surface and nothing else changes", async () => {
  const hub = makeRemovalHub();
  const doomed = await defineProfile(hub, "Doomed profile");
  const keeper = await defineProfile(hub, "Keeper profile");
  await hub.mod.assignmentService.assign({
    actorDid: "did:porch:admin",
    isAdmin: true,
    target: { agentType: hub.mod.agentType, memberId: null },
    profileId: keeper._id,
  });
  await hub.mod.assignmentService.parentalSet({
    actorDid: "did:porch:parent",
    familyId: FAMILY._id,
    memberId: "did:porch:kid",
    profileIds: [keeper._id],
  });
  await hub.mod.discoveryService.saveCandidate({
    actorDid: "did:porch:admin", isAdmin: true,
    providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Studio Ollama", models: ["glm-5.3"],
    source: "manual",
  });

  const assignmentsBefore = await countRows(hub.store, "profile_assignments");
  const permissiveBefore = await countRows(hub.store, "member_profile_permissive");
  const endpointsBefore = await countRows(hub.store, "inference_endpoints");
  const profilesBefore = await countRows(hub.store, "inference_profiles");

  const result = await hub.mod.profileService.deleteProfile({ actorDid: "did:porch:admin", isAdmin: true, profileId: doomed._id });
  assert.deepEqual(result, { deleted: true, profileId: doomed._id, name: "Doomed profile" });

  // Gone from every read surface: the admin list, the member model picker,
  // and the family-organizer narrowing picker — no stale row.
  assert.ok(!(await hub.mod.profileService.adminList()).some((row) => row._id === doomed._id));
  assert.ok(!(await hub.mod.profileService.memberList()).some((row) => row.profileId === doomed._id));
  const narrowing = await hub.mod.assignmentService.narrowingView("did:porch:kid");
  assert.ok(!narrowing.profiles.some((row) => row.profileId === doomed._id));

  // Cascade absence: no assignment, narrowing, endpoint, or other profile row changed.
  assert.equal(await countRows(hub.store, "profile_assignments"), assignmentsBefore);
  assert.equal(await countRows(hub.store, "member_profile_permissive"), permissiveBefore);
  assert.equal(await countRows(hub.store, "inference_endpoints"), endpointsBefore);
  assert.equal(await countRows(hub.store, "inference_profiles"), profilesBefore - 1, "exactly the removed profile row left");
  assert.ok((await hub.mod.profileService.adminList()).some((row) => row._id === keeper._id), "the other profile is untouched");
  assert.equal((await hub.mod.assignmentService.list({ agentType: hub.mod.agentType })).assignment.profileRef, keeper._id);

  // The success lands its audit row (actor, profile).
  const trail = await hub.mod.auditService.list({ limit: 20 });
  const success = trail.rows.find((row) => row.type === "profile-deleted" && row.outcome !== "denied");
  assert.ok(success, "the removal is an audit row");
  assert.equal(success.actorIdentityRef, "did:porch:admin");
  assert.deepEqual(success.detail, { profileId: doomed._id, name: "Doomed profile", providerClass: "local-server", modelId: "glm-5.3-flash" });
  assert.ok(hub.events.some((event) => event.type === "profile-changed" && event.profileId === doomed._id),
    "the removal publishes on the live-apply change seam like every profile write");
});

test("ac-1/ac-3: the REST vertical serves the guarded delete — referenced refuses 409 with the named references, clean deletes 200, non-admins refuse", async () => {
  const hub = makeRemovalHub();
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  try {
    const call = async (path, { method = "GET", token = null, body = null } = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };
    const adminToken = hub.sign("did:porch:admin");
    const memberToken = hub.sign("did:porch:kid");

    const referenced = await defineProfile(hub, "Referenced profile");
    await hub.mod.assignmentService.assign({
      actorDid: "did:porch:admin", isAdmin: true,
      target: { agentType: hub.mod.agentType, memberId: null }, profileId: referenced._id,
    });
    const refused = await call(`/profiles/${referenced._id}`, { method: "DELETE", token: adminToken });
    assert.equal(refused.status, 409, "a referenced delete refuses with the guardrail's own status");
    assert.equal(refused.body.code, "E_PROFILE_DELETE_REFERENCED");
    assert.match(refused.body.error, /Referenced profile/);
    assert.match(refused.body.error, /Personal agents \(per member\)/, "the refusal text carries the named references verbatim");

    const memberTry = await call(`/profiles/${referenced._id}`, { method: "DELETE", token: memberToken });
    assert.equal(memberTry.status, 403, "only the hub admin removes profiles");
    const unsigned = await call(`/profiles/${referenced._id}`, { method: "DELETE" });
    assert.equal(unsigned.status, 401);

    const free = await defineProfile(hub, "Free profile");
    const clean = await call(`/profiles/${free._id}`, { method: "DELETE", token: adminToken });
    assert.equal(clean.status, 200);
    assert.deepEqual(clean.body, { deleted: true, profileId: free._id, name: "Free profile" });

    const missing = await call("/profiles/iprofile_nope", { method: "DELETE", token: adminToken });
    assert.equal(missing.status, 404);
  } finally {
    listener.close();
  }
});

// PORCH-281: the fallback-set reference class rides the same removal
// guardrail — a profile named in any OTHER profile's ordered fallback set
// (fallbackProfileRefs) refuses deletion with a plain-language label, the
// refusal is audited, and never a cascade: the referencing profile's set is
// untouched (the admin clears the entry through the fallback-set write).
test("PORCH-281: a profile named in another profile's fallback set refuses deletion naming the fallback set — the referencing profile is never edited (never a cascade)", async () => {
  const hub = makeRemovalHub();
  const backup = await defineProfile(hub, "Backup GLM");
  const primary = await defineProfile(hub, "Primary GLM");
  const saved = await hub.mod.profileService.updateFallbackSet({
    actorDid: "did:porch:admin",
    isAdmin: true,
    profileId: primary._id,
    fallbackProfileRefs: [backup._id],
  });
  assert.deepEqual(saved.fallbackProfileRefs, [backup._id]);

  const refusal = await assertDenied(
    await hub.mod.profileService.deleteProfile({ actorDid: "did:porch:admin", isAdmin: true, profileId: backup._id }).catch((e) => e),
    "E_PROFILE_DELETE_REFERENCED",
    /the fallback set of “Primary GLM”/,
  );
  assert.match(refusal.message, /these assignments, family settings, or fallback sets still use it/);
  assert.ok(!refusal.message.includes("did:porch"), "no DID renders anywhere in the refusal");

  // The refusal is audited with the fallback-set reference named.
  const trail = await hub.mod.auditService.list({ limit: 20 });
  const refused = trail.rows.find((row) => row.type === "profile-deleted" && row.outcome === "denied");
  assert.ok(refused, "the refusal is an audit row");
  assert.equal(refused.detail.profileId, backup._id);
  assert.deepEqual(refused.detail.referenceLabels, ["the fallback set of “Primary GLM”"]);
  assert.deepEqual(refused.detail.referencedBy, [primary._id]);

  // Never a cascade: the referencing profile's set is untouched and the
  // removal succeeds once the admin clears the fallback entry themselves.
  assert.deepEqual((await hub.mod.profileService.get(primary._id)).fallbackProfileRefs, [backup._id]);
  await hub.mod.profileService.updateFallbackSet({
    actorDid: "did:porch:admin", isAdmin: true, profileId: primary._id, fallbackProfileRefs: [],
  });
  const clean = await hub.mod.profileService.deleteProfile({ actorDid: "did:porch:admin", isAdmin: true, profileId: backup._id });
  assert.deepEqual(clean, { deleted: true, profileId: backup._id, name: "Backup GLM" });
});
