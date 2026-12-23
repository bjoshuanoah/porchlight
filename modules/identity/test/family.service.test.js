/**
 * Family service tests (PORCH-138; amended PORCH-310, the creation-of-record
 * amendment). The identity-plane family organizer under the law of record:
 * family creation carries NO implicit parent — the creator is never
 * auto-assigned into parentIdentityRefs, parents are designated explicitly,
 * and administration (create, rename, designate/correct parents) is distinct
 * from parenting (membership governance), which begins at designation. The
 * appended designation history records every structure mutation with the
 * actor's holding role.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "@porchlight/shared";
import { FamilyService } from "../src/services/family.service.js";

function fixture() {
  const store = createMemoryStore();
  const families = store.collection("families");
  const identities = store.collection("identities");
  const audit = store.collection("family_audit");
  const now = () => "2026-11-26T12:00:00.000Z";
  const service = new FamilyService(families, { identities, audit }, now);
  return { service, families, identities, audit };
}

async function seedIdentity(service, did, displayName = did.replace("did:porch:", "")) {
  // Families are relations between EXISTING identities — the tests seed the
  // identity rows the way the identity plane's account service would.
  return service.identities.insertOne({
    _id: `ident_${did.slice(-6)}`,
    did,
    actorType: "human",
    displayName,
    createdAt: "2026-11-26T00:00:00.000Z",
  });
}

async function seededFixture(dids) {
  const fx = fixture();
  for (const did of dids) await seedIdentity(fx, did);
  return fx;
}

test("ac-1: creation never seeds a parent — the creator is not auto-assigned; explicit designation is a write", async () => {
  const { service } = await seededFixture(["did:porch:creator", "did:porch:kid", "did:porch:parent"]);
  // No designation at creation: parentIdentityRefs stores EMPTY.
  const { family } = await service.create({
    actorDid: "did:porch:creator",
    name: "River",
    memberIdentityRefs: ["did:porch:kid"],
  });
  assert.equal(family.name, "River");
  assert.deepEqual(family.parentIdentityRefs, [], "the creator is never auto-assigned as parent");
  assert.deepEqual(family.memberIdentityRefs, ["did:porch:kid"]);
  assert.equal(family.createdBy, "did:porch:creator");

  // A member creating their own household may designate themselves — the
  // designation is a write, never a birth assumption.
  const { family: selfDesigated } = await service.create({
    actorDid: "did:porch:creator",
    name: "Own House",
    parentIdentityRefs: ["did:porch:creator"],
    memberIdentityRefs: ["did:porch:kid"],
  });
  assert.deepEqual(selfDesigated.parentIdentityRefs, ["did:porch:creator"]);

  // An owner creating a family for another household designates that
  // household's parents without ever appearing among them.
  const { family: otherHouse } = await service.create({
    actorDid: "did:porch:creator",
    name: "Neighbor",
    parentIdentityRefs: ["did:porch:parent"],
    memberIdentityRefs: ["did:porch:kid"],
  });
  assert.deepEqual(otherHouse.parentIdentityRefs, ["did:porch:parent"]);

  // An identity that doesn't exist is refused — families never mint one.
  await assert.rejects(
    () => service.create({ actorDid: "did:porch:ghost", name: "Ghost" }),
    (error) => error.code === "E_IDENTITY_NOT_FOUND",
  );
  await assert.rejects(
    () => service.create({ actorDid: "did:porch:creator", name: "River 2", parentIdentityRefs: ["did:porch:ghost"] }),
    (error) => error.code === "E_IDENTITY_NOT_FOUND",
  );
});

test("ac-2: administration is distinct from parenting — the creator-designated admin designates parents but never governs members", async () => {
  const { service } = await seededFixture(["did:porch:owner", "did:porch:parent", "did:porch:kid", "did:porch:second", "did:porch:newcomer"]);
  // The owner creates a family for another household and designates the
  // household's parent — the owner is NOT one of them.
  const { family } = await service.create({
    actorDid: "did:porch:owner",
    name: "Neighbor",
    parentIdentityRefs: ["did:porch:parent"],
    memberIdentityRefs: ["did:porch:kid"],
  });

  // The administrator manages structure: designating another parent works.
  const { family: grown } = await service.addParent({ actorDid: "did:porch:owner", familyId: family._id, did: "did:porch:second" });
  assert.deepEqual(grown.parentIdentityRefs, ["did:porch:parent", "did:porch:second"]);
  assert.deepEqual(grown.memberIdentityRefs, ["did:porch:kid"], "a promoted member leaves the governed list");
  const { family: renamed } = await service.rename({ actorDid: "did:porch:owner", familyId: family._id, name: "Neighbor House" });
  assert.equal(renamed.name, "Neighbor House");

  // …but never parental authority: membership mutations are refused.
  await assert.rejects(
    () => service.addMember({ actorDid: "did:porch:owner", familyId: family._id, did: "did:porch:kid" }),
    (error) => error.code === "E_FORBIDDEN" && /designated parents govern its membership/.test(error.message),
  );
  await assert.rejects(
    () => service.removeMember({ actorDid: "did:porch:owner", familyId: family._id, did: "did:porch:kid" }),
    (error) => error.code === "E_FORBIDDEN",
  );

  // A governed member holds neither administration nor parenting.
  await assert.rejects(
    () => service.addParent({ actorDid: "did:porch:kid", familyId: family._id, did: "did:porch:kid" }),
    (error) => error.code === "E_FORBIDDEN" && /manage the family's structure/.test(error.message),
  );

  // The designated parent keeps the full parental authority — membership
  // governance rides designation, never creation.
  const updated = await service.addMember({ actorDid: "did:porch:parent", familyId: family._id, did: "did:porch:newcomer" });
  assert.deepEqual(updated.family.memberIdentityRefs, ["did:porch:kid", "did:porch:newcomer"]);
  // Members and parents stay disjoint at the write too.
  await assert.rejects(
    () => service.addMember({ actorDid: "did:porch:parent", familyId: family._id, did: "did:porch:second" }),
    (error) => error.code === "E_ALREADY_IN_ROLE",
  );
});

test("ac-2: the last-parent rule composes — no correction ever orphans a family", async () => {
  const { service } = await seededFixture(["did:porch:creator", "did:porch:second"]);
  // A family created with exactly one designated parent.
  const { family } = await service.create({
    actorDid: "did:porch:creator",
    name: "River",
    parentIdentityRefs: ["did:porch:creator"],
  });
  await assert.rejects(
    () => service.removeParent({ actorDid: "did:porch:creator", familyId: family._id, did: "did:porch:creator" }),
    (error) => error.code === "E_LAST_PARENT",
  );
  // Designate another parent first, then the correction composes.
  await service.addParent({ actorDid: "did:porch:creator", familyId: family._id, did: "did:porch:second" });
  const { family: stepped } = await service.removeParent({ actorDid: "did:porch:creator", familyId: family._id, did: "did:porch:creator" });
  assert.deepEqual(stepped.parentIdentityRefs, ["did:porch:second"]);
  assert.deepEqual(stepped.memberIdentityRefs, []);
  // The creator still administers after stepping out of the parenting role.
  const { family: renamed } = await service.rename({ actorDid: "did:porch:creator", familyId: family._id, name: "Renamed" });
  assert.equal(renamed.name, "Renamed");
  await assert.rejects(
    () => service.addMember({ actorDid: "did:porch:creator", familyId: family._id, did: "did:porch:second" }),
    (error) => error.code === "E_FORBIDDEN",
  );
});

test("ac-4: existing auto-seeded labels are correctable — the administrator removes the creator designation, the correction lands an append-only audit row", async () => {
  const { service, families, audit } = await seededFixture(["did:porch:creator", "did:porch:parent", "did:porch:kid"]);
  // A family created under the shipped PORCH-138 behavior: the creator was
  // auto-seeded as parent. The row is planted as the build history left it.
  const familyId = "fam_legacy";
  await families.insertOne({
    _id: familyId,
    name: "Legacy",
    parentIdentityRefs: ["did:porch:creator"],
    memberIdentityRefs: ["did:porch:kid"],
    createdBy: "did:porch:creator",
    createdAt: "2026-11-01T00:00:00.000Z",
  });
  // The creator (auto-seeded sole parent) designates the real parent, then
  // corrects away their own seeded label — the last-parent rule composes.
  await service.addParent({ actorDid: "did:porch:creator", familyId, did: "did:porch:parent" });
  const { family: corrected } = await service.removeParent({ actorDid: "did:porch:creator", familyId, did: "did:porch:creator" });
  assert.deepEqual(corrected.parentIdentityRefs, ["did:porch:parent"], "the seeded label is gone; the designated parent remains");

  // Every correction lands an audit row, appended in write order.
  const rows = await audit.find({});
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => [row.action, row.actorRole, row.actorDid]),
    [
      ["family-designate", "parent", "did:porch:creator"],
      ["family-undesignate", "administrator", "did:porch:creator"],
    ],
    "the correction row carries the actor's holding role: administrator, never parent",
  );
  // Append-only: nothing updates or removes a row — an audit write is the
  // row's birth, never its mutation (the service exposes no mutation path).
  for (const row of rows) assert.ok(row._id && row.at, "every row carries its identity and stamp");
});

test("ac-3: the designation history reads newest first with resolved names and the acting roles (never a DID, never invented)", async () => {
  const fx = await seededFixture(["did:porch:owner", "did:porch:parent", "did:porch:guardian"]);
  // A clock that advances per write — the stamps give the sort a real key.
  let tick = 0;
  fx.service.now = () => `2026-11-26T12:00:${String(tick++).padStart(2, "0")}.000Z`;
  const { service } = fx;
  const { family } = await service.create({
    actorDid: "did:porch:owner",
    name: "River",
    parentIdentityRefs: ["did:porch:parent"],
  });
  await service.addParent({ actorDid: "did:porch:owner", familyId: family._id, did: "did:porch:guardian" });
  await service.rename({ actorDid: "did:porch:owner", familyId: family._id, name: "River House" });
  const { events } = await service.designationAudit({ actorDid: "did:porch:owner", familyId: family._id });
  assert.deepEqual(
    events.map((event) => [event.action, event.actorRole, event.actorName, event.subjectName]),
    [
      ["family-rename", "administrator", "owner", null],
      ["family-designate", "administrator", "owner", "guardian"],
      ["family-create", "administrator", "owner", null],
    ],
    "actorRole names the administrator for every act — the distinction rides every row",
  );
  for (const event of events) {
    assert.ok(!/did:porch:/.test(event.actorName ?? ""), "no DID ever renders as a name");
  }

  // A family created with a self-designation records the parent role.
  const { family: own } = await service.create({
    actorDid: "did:porch:owner",
    name: "Own",
    parentIdentityRefs: ["did:porch:owner"],
  });
  const ownEvents = await service.designationAudit({ actorDid: "did:porch:owner", familyId: own._id });
  assert.equal(ownEvents.events.at(-1).actorRole, "parent", "self-designation is the write it is");

  // Members and outsiders are refused the read hub-side.
  await assert.rejects(
    () => service.designationAudit({ actorDid: "did:porch:parent", familyId: own._id }),
    (error) => error.code === "E_FORBIDDEN",
  );
});

test("the fact resolution surfaces answer exactly what the family-grant chain consumes", async () => {
  const { service } = await seededFixture(["did:porch:parent", "did:porch:kid", "did:porch:outside"]);
  const { family } = await service.create({
    actorDid: "did:porch:parent",
    name: "River",
    memberIdentityRefs: ["did:porch:kid"],
  });
  // familyById resolves the familyRef of a family grant.
  assert.equal((await service.familyById(family._id)).name, "River");
  assert.equal(await service.familyById("fam_missing"), null);
  // familiesForMember: the governed members only — a designated parent of
  // the family is not implicitly a member (the envelope never applies).
  assert.deepEqual((await service.familiesForMember("did:porch:kid")).map((row) => row._id), [family._id]);
  assert.deepEqual(await service.familiesForMember("did:porch:parent"), []);
  assert.deepEqual(await service.familiesForMember("did:porch:outside"), []);
  // familiesForActor (PORCH-196): the actor's own families in ANY holding
  // role — designated parent, governed member, or the administering creator
  // (who may be none of the former, PORCH-310). Full view rows, never
  // another household.
  const parentFamilies = await service.familiesForActor("did:porch:parent");
  assert.deepEqual(parentFamilies.map((row) => row._id), [family._id]);
  assert.equal(parentFamilies[0].name, "River");
  assert.deepEqual(parentFamilies[0].parentIdentityRefs, []);
  assert.deepEqual(parentFamilies[0].createdBy, "did:porch:parent");
  assert.deepEqual((await service.familiesForActor("did:porch:kid")).map((row) => row._id), [family._id]);
  assert.deepEqual(await service.familiesForActor("did:porch:outside"), []);
  assert.deepEqual(await service.familiesForActor(null), []);
});

test("ac-3: the organizer read shows the caller's families — governed, governing, or administered", async () => {
  const { service } = await seededFixture(["did:porch:owner", "did:porch:parent", "did:porch:kid", "did:porch:other"]);
  const { family } = await service.create({
    actorDid: "did:porch:owner",
    name: "River",
    parentIdentityRefs: ["did:porch:parent"],
    memberIdentityRefs: ["did:porch:kid"],
  });
  // The creator who is no designated parent still sees the family they
  // administer — administration never rides the parent refs.
  const adminList = await service.list({ actorDid: "did:porch:owner" });
  assert.deepEqual(adminList.families.map((row) => row._id), [family._id]);
  const parentList = await service.list({ actorDid: "did:porch:parent" });
  assert.deepEqual(parentList.families.map((row) => row._id), [family._id]);
  const kidList = await service.list({ actorDid: "did:porch:kid" });
  assert.deepEqual(kidList.families.map((row) => row._id), [family._id]);
  const otherList = await service.list({ actorDid: "did:porch:other" });
  assert.deepEqual(otherList.families, []);
});
