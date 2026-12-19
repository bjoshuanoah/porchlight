// PORCH-281: the profile-level fallback set — the ordered `fallbackProfileRefs`
// array of record, its admin write family (set/replace = append/remove/reorder,
// audited + published), the bounded ordered walk over the store of record, and
// the per-entry enforcement seam. Covering the acceptance hooks: set-control,
// walk-fire with per-hop rows, narrowing skip + sibling isolation, exhausted
// walk, cycle/self/duplicate refusals + audit, empty-set unchanged, candidate
// existence, mixed-class sets (NO posture police), and the member-facing
// privacy law (a member-facing surface never renders a host).
//
// Fixtures ride the REAL services on the in-memory store (the
// degradation.test.js / profile-removal.test.js patterns): the walk fires
// through the assembled profile-routed inference seam exactly as the
// conversation rides it.

import { test } from "node:test";
import assert from "node:assert/strict";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

const ADMIN = "did:porch:admin";
const KID = "did:porch:kid";
const SIB = "did:porch:sib";
const PARENT = "did:porch:parent";
const FAMILY = { _id: "family-1", name: "The Fam", parentIdentityRefs: [PARENT], memberIdentityRefs: [KID, SIB] };

function hub() {
  return makeAgentHub({ admins: [ADMIN], families: [FAMILY], memberNames: async (dids) => dids.map((did) => ({ did, displayName: { [KID]: "Kit", [SIB]: "Sy" }[did] ?? null })) });
}

async function defineProfile(mod, name, overrides = {}) {
  return mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name, providerClass: "local-server", modelId: "glm-5.3", ...overrides });
}

/** Providers: local-server always down; the other classes answer their model id. */
function answeringProviders(overrides = {}) {
  return {
    "local-server": { name: "ollama", providerClass: "local-server", complete: async () => { throw new Error("connection refused"); } },
    "openai-spec": { name: "spec", providerClass: "openai-spec", complete: async ({ modelId }) => ({ text: `openai answered ${modelId}` }) },
    "native-mlx": { name: "mlx", providerClass: "native-mlx", complete: async ({ modelId }) => ({ text: `native answered ${modelId}` }) },
    ...overrides,
  };
}

/** The member's provenance rows in the order they landed (insertion order). */
async function memberRows(mod, memberId) {
  return mod.provenanceService.provenance.find({ memberId });
}

async function auditRows(mod) {
  return (await mod.auditService.list({ limit: 100 })).rows;
}

// ---------------------------------------------------------------- set-control

test("set-control: define accepts the ordered set, stores it on the profile of record, and the define audit row carries it", async () => {
  const { mod } = hub();
  const backup = await defineProfile(mod, "Backup MLX", { providerClass: "native-mlx", modelId: "gemma4:mlx" });
  const primary = await defineProfile(mod, "Primary GLM", { fallbackProfileRefs: [backup._id] });

  assert.deepEqual(primary.fallbackProfileRefs, [backup._id], "the ordered set stores on the profile");
  const defined = (await auditRows(mod)).find((row) => row.type === "profile-defined" && row.detail.profileId === primary._id);
  assert.deepEqual(defined.detail.fallbackProfileRefs, [backup._id], "the audit detail carries the set");

  // A duplicate entry refuses at define.
  await assert.rejects(
    () => defineProfile(mod, "Dup GLM", { fallbackProfileRefs: [backup._id, backup._id] }),
    /appears more than once once in the fallback set/,
  );
  // A candidate that does not exist refuses at define, naming it.
  await assert.rejects(
    () => defineProfile(mod, "Ghosty", { fallbackProfileRefs: ["iprofile_ghost"] }),
    /does not exist \(iprofile_ghost\)/,
  );
  // Not an array of strings refuses.
  await assert.rejects(
    () => defineProfile(mod, "Not a set", { fallbackProfileRefs: "Backup MLX" }),
    /ordered array of profile references/,
  );
  const rows = await mod.profileService.profiles.find({});
  assert.ok(rows.every((row) => !["Dup GLM", "Ghosty", "Not a set"].includes(row.name)), "a refused define stores nothing");
});

test("set-control: the fallback-set write applies set/replace (append, remove, reorder), audited and published each time", async () => {
  const { mod, events } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const a = await defineProfile(mod, "Backup A", { providerClass: "native-mlx", modelId: "a:mlx" });
  const b = await defineProfile(mod, "Backup B", { providerClass: "openai-spec", modelId: "b:oai" });

  // Publish counting rides the events AFTER the defines (the define's own
  // profile-changed publish predates the writes).
  const baseline = events.length;

  // Append.
  const first = await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [a._id] });
  assert.deepEqual(first.fallbackProfileRefs, [a._id]);
  // Append again (replace with a longer set).
  const second = await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [a._id, b._id] });
  assert.deepEqual(second.fallbackProfileRefs, [a._id, b._id]);
  // Reorder.
  const third = await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [b._id, a._id] });
  assert.deepEqual(third.fallbackProfileRefs, [b._id, a._id]);
  // Remove.
  const fourth = await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [b._id] });
  assert.deepEqual(fourth.fallbackProfileRefs, [b._id]);
  // Clear.
  const cleared = await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [] });
  assert.deepEqual(cleared.fallbackProfileRefs, []);
  assert.deepEqual((await mod.profileService.get(primary._id)).fallbackProfileRefs, [], "every write lands on the store of record");

  // Each write published live on the change seam.
  const published = events.slice(baseline).filter((event) => event.type === "profile-changed" && event.profileId === primary._id);
  assert.equal(published.length, 5, "every set-control write published profile-changed");

  // Every write audited with from/to (success rows carry the audit
  // service's recorded outcome; refusals are the denied rows).
  const writes = (await auditRows(mod)).filter((row) => row.type === "profile-fallback-set" && row.detail.profileId === primary._id && row.outcome !== "denied");
  // The audit trail reads newest-first (each burst write's ISO `at`
  // carries millisecond granularity — same-millisecond writes tie and
  // read in the store's insertion order), so these five burst writes read
  // in a race order on a fast clock. The writes themselves pin
  // order-free: every write's from/to record present, and the chain's
  // first write the one that appends from EMPTY.
  assert.deepEqual(
    writes.map((row) => JSON.stringify(row.detail.to)).sort(),
    [[a._id], [a._id, b._id], [b._id, a._id], [b._id], []].map((set) => JSON.stringify(set)).sort(),
    "every set-control write's record lands with its from/to preserved",
  );
  assert.deepEqual(
    writes.find((row) => Array.isArray(row.detail.from) && row.detail.from.length === 0)?.detail.to,
    [a._id],
    "the chain's first write appends the set from EMPTY",
  );
});

test("refusals: candidate existence, duplicate, self-reference, and the cross-profile cycle each refuse with an audited denial and nothing mutated", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const a = await defineProfile(mod, "Backup A", { providerClass: "native-mlx", modelId: "a:mlx" });
  const b = await defineProfile(mod, "Backup B", { providerClass: "openai-spec", modelId: "b:oai" });
  await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [a._id] });

  const auditDeniedReasons = async () => {
    const rows = (await auditRows(mod)).filter((row) => row.type === "profile-fallback-set" && row.outcome === "denied");
    return rows.map((row) => [row.actorIdentityRef, row.detail.profileId, row.detail.reason]);
  };
  const storedSet = async (profile) => (await mod.profileService.get(profile._id)).fallbackProfileRefs;

  // Candidate existence.
  await assertDenied(
    await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: ["iprofile_ghost"] }).catch((e) => e),
    "E_VALIDATION",
    "does not exist \\(iprofile_ghost\\)",
  );
  // Duplicate.
  await assertDenied(
    await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [a._id, a._id] }).catch((e) => e),
    "E_VALIDATION",
    "appears more than once once in the fallback set",
  );
  // Self-reference.
  await assertDenied(
    await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [primary._id] }).catch((e) => e),
    "E_VALIDATION",
    "A profile cannot name itself in its own fallback set.",
  );
  assert.deepEqual(await storedSet(primary), [a._id], "a refused write mutates nothing");

  // Cross-profile cycle: direct (A's own set walks back to the primary) and
  // indirect (A → B → A).
  const direct = await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: a._id, fallbackProfileRefs: [primary._id] }).catch((e) => e);
  assertDenied(direct, "E_VALIDATION", "would create a fallback loop with: Primary GLM → Backup A");
  await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: a._id, fallbackProfileRefs: [b._id] });
  const indirect = await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: b._id, fallbackProfileRefs: [primary._id] }).catch((e) => e);
  assertDenied(indirect, "E_VALIDATION", "would create a fallback loop with: Primary GLM → Backup A → Backup B");
  assert.deepEqual(await storedSet(a), [b._id], "the indirect-cycle refusal left A's set untouched");
  assert.deepEqual(await storedSet(b), [], "the indirect-cycle refusal stored nothing on B");

  // EVERY refusal landed its audit row naming the profile and the reason.
  const reasons = await auditDeniedReasons();
  assert.equal(reasons.length, 5, "each refusal audited (existence, duplicate, self, direct cycle, indirect cycle)");
  assert.ok(reasons.every(([actor, profileId]) => actor === ADMIN && profileId != null));
  assert.ok(reasons.every(([, , reason]) => typeof reason === "string" && reason.length > 0));
  // No refusal copy ever names a provider class of a fallback entry.
  assert.ok(reasons.every(([, , reason]) => !reason.includes("native-mlx") && !reason.includes("openai-spec")), "never a posture-class reason");

  // Non-admins refuse the write entirely.
  await assertDenied(
    await mod.profileService.updateFallbackSet({ actorDid: "did:porch:member", isAdmin: false, profileId: primary._id, fallbackProfileRefs: [] }).catch((e) => e),
    "E_NOT_PERMITTED",
    /Only the hub admin/,
  );
});

 // ---------------------------------------------------------------- walk-fire

test("empty-set: the degraded state keeps the shipped shape — E_PROVIDER_DEGRADED, provenance names it, no ride, no invented answer", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  const inference = mod.createProfileInference({ providers: answeringProviders() });

  await assert.rejects(
    () => inference.complete({ memberId: SIB, messages: [], tools: [] }),
    (error) => {
      assert.equal(error.code, "E_PROVIDER_DEGRADED");
      assert.match(error.message, /This profile's provider \(local-server model glm-5\.3\) could not answer: connection refused/);
      assert.doesNotMatch(error.message, /fallback walk/, "an empty set never claims a walk happened");
      return true;
    },
  );
  const rows = await memberRows(mod, SIB);
  assert.equal(rows.length, 1, "exactly the degraded attempt row");
  assert.equal(rows[0].profileRef, primary._id);
  assert.equal(rows[0].degraded != null, true);
  assert.equal(rows[0].fallback, null, "no fallback ride is claimed where none is configured");
  assert.equal(rows[0].modelId, null, "no model answer is claimed");
});

test("walk-fire: the set walks IN ORDER with per-hop provenance — the degraded primary attempt row, a down row for a gone profile, a down row for a dead provider, and the serving row carrying the full hop ledger", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const downSpec = await defineProfile(mod, "Down Spec", { providerClass: "openai-spec", modelId: "down:oai" });
  const servesNative = await defineProfile(mod, "Serving MLX", { providerClass: "native-mlx", modelId: "serving:mlx" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [downSpec._id, servesNative._id],
  });
  // Prepend a gone profile to the stored set (the walk must name it and advance).
  await mod.profileService.profiles.updateOne({ _id: primary._id }, { $set: { fallbackProfileRefs: ["iprofile_ghost", downSpec._id, servesNative._id] } });

  const inference = mod.createProfileInference({ providers: answeringProviders({ "openai-spec": { name: "spec", providerClass: "openai-spec", complete: async () => { throw new Error("down spec exploded"); } } }) });
  const result = await inference.complete({ memberId: SIB, messages: [], tools: [] });
  assert.match(result.text, /native answered serving:mlx/, "the first responder serves");
  assert.equal(result.profileId, servesNative._id);

  const rows = await memberRows(mod, SIB);
  assert.equal(rows.length, 4, "the primary attempt + one hop row per down entry + the serving row");
  const serving = rows.find((row) => row.fallback);
  const ghostRow = rows.find((row) => row.profileRef === "iprofile_ghost");
  const downSpecRow = rows.find((row) => row.profileRef === downSpec._id);
  const primaryRow = rows.find((row) => row.profileRef === primary._id && !row.fallback);

  assert.ok(primaryRow, "hop row 1: the degraded primary attempt ALWAYS lands");
  assert.match(primaryRow.degraded.reason, /could not answer: connection refused/);
  assert.equal(primaryRow.fallback, null);

  assert.ok(ghostRow, "the gone profile lands its own hop row");
  assert.equal(ghostRow.degraded.reason, "Down — The fallback profile does not exist.");

  assert.ok(downSpecRow, "the dead provider lands its own hop row");
  assert.match(downSpecRow.degraded.reason, /Down — The fallback entry \(Down Spec\) also could not answer: down spec exploded/);

  assert.ok(serving, "the serving row is provenance-marked as a fallback");
  assert.equal(serving.fallback.profileId, servesNative._id);
  assert.equal(serving.fallback.profileName, "Serving MLX", "the fallback context names the PROFILE — never a host");
  assert.match(serving.fallback.reason, /Primary GLM.*could not answer: connection refused/);
  assert.deepEqual(serving.fallback.hops, [
    { profileId: "iprofile_ghost", profileName: "iprofile_ghost", disposition: "down", reason: "The fallback profile does not exist." },
    { profileId: downSpec._id, profileName: "Down Spec", disposition: "down", reason: "The fallback entry (Down Spec) also could not answer: down spec exploded" },
  ], "the serving row carries the walk's hop ledger in order");
});

test("skip + sibling isolation: a parental narrowing skips the excluded entry for its member while the sibling (no narrowing) fires it normally — the walk advances, never silent", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const entryA = await defineProfile(mod, "Kids Only OAI", { providerClass: "openai-spec", modelId: "kids:oai" });
  const entryB = await defineProfile(mod, "Everyone MLX", { providerClass: "native-mlx", modelId: "everyone:mlx" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [entryA._id, entryB._id],
  });
  // The kid's narrowing permits the primary and entryB — NOT entryA.
  await mod.assignmentService.parentalSet({
    actorDid: PARENT, familyId: FAMILY._id, memberId: KID, profileIds: [primary._id, entryB._id],
  });

  const inference = mod.createProfileInference({ providers: answeringProviders() });

  // The kid: entryA skipped (hop row lands), the walk advances to entryB.
  const kidResult = await inference.complete({ memberId: KID, messages: [], tools: [] });
  assert.match(kidResult.text, /native answered everyone:mlx/, "the walk advanced past the excluded entry");
  const kidRows = await memberRows(mod, KID);
  assert.equal(kidRows.length, 3, "the primary attempt + the skip row + the serving row");
  const kidServing = kidRows.find((row) => row.fallback);
  const skipRow = kidRows.find((row) => row.profileRef === entryA._id);
  assert.ok(skipRow, "the excluded entry lands its own skip row");
  assert.match(skipRow.degraded.reason, /Skipped — This member's family settings do not include this model profile — the fallback walk skips it\./);
  assert.ok(kidServing, "the serving row is provenance-marked as a fallback");
  assert.deepEqual(kidServing.fallback.hops, [
    { profileId: entryA._id, profileName: "Kids Only OAI", disposition: "skipped", reason: "This member's family settings do not include this model profile — the fallback walk skips it." },
  ], "the serving row carries the skip in its hop ledger");

  // The sibling (no narrowing): the same entryA fires normally first.
  const sibResult = await inference.complete({ memberId: SIB, messages: [], tools: [] });
  assert.match(sibResult.text, /openai answered kids:oai/, "the sibling rides the first entry — enforcement is per-member");
  const sibRows = await memberRows(mod, SIB);
  assert.equal(sibRows.length, 2, "the primary attempt + the serving row — no skip for the unnarrowed member");
  const sibServing = sibRows.find((row) => row.fallback);
  assert.ok(sibServing);
  assert.deepEqual(sibServing.fallback.hops, [], "nothing was skipped for the sibling");
  assert.equal(sibServing.fallback.profileId, entryA._id);
});

test("availability never gates an admin-configured fallback fire: a memberSelectable-false entry excluded by a narrowing STILL serves", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const withheld = await defineProfile(mod, "Withheld MLX", { providerClass: "native-mlx", modelId: "withheld:mlx", memberSelectable: false });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [withheld._id],
  });
  // A narrowing that does name the primary and NOT the withheld entry: the
  // withholding never reaches the walk's gate either way.
  await mod.assignmentService.parentalSet({
    actorDid: PARENT, familyId: FAMILY._id, memberId: KID, profileIds: [primary._id],
  });

  const inference = mod.createProfileInference({ providers: answeringProviders() });
  const result = await inference.complete({ memberId: KID, messages: [], tools: [] });
  assert.match(result.text, /native answered withheld:mlx/, "memberSelectable NEVER gates an admin-configured fallback fire");
  const rows = await memberRows(mod, KID);
  assert.equal(rows.length, 2, "the primary attempt + the serving row — no skip, no down");
  const serving = rows.find((row) => row.fallback);
  assert.ok(serving);
  assert.equal(serving.fallback.profileId, withheld._id);
  assert.deepEqual(serving.fallback.hops, []);
});

test("exhausted walk: every configured backup down lands the honest degraded state naming EVERY attempt and its reason — nothing invents an answer", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const downSpec = await defineProfile(mod, "Down Spec", { providerClass: "openai-spec", modelId: "d:oai" });
  const downNative = await defineProfile(mod, "Down MLX", { providerClass: "native-mlx", modelId: "d:mlx" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [downSpec._id, downNative._id],
  });

  const inference = mod.createProfileInference({
    providers: answeringProviders({
      "openai-spec": { name: "spec", providerClass: "openai-spec", complete: async () => { throw new Error("down spec exploded"); } },
      "native-mlx": { name: "mlx", providerClass: "native-mlx", complete: async () => { throw new Error("down native melted"); } },
    }),
  });
  await assert.rejects(
    () => inference.complete({ memberId: SIB, messages: [], tools: [] }),
    (error) => {
      assert.equal(error.code, "E_PROVIDER_DEGRADED");
      assert.match(error.message, /The fallback walk tried every configured backup and none could answer/);
      assert.match(error.message, /Primary GLM.*could not answer: connection refused/, "the primary attempt is named");
      assert.match(error.message, /Down Spec.*down spec exploded/, "each down entry is named with its own reason");
      assert.match(error.message, /Down MLX.*down native melted/);
      return true;
    },
  );
  const rows = await memberRows(mod, SIB);
  assert.equal(rows.length, 4, "the primary attempt + one down row per entry + the final degraded row");
  const final = rows.find((row) => row.profileRef === primary._id && !row.fallback && row.degraded.reason.includes("every configured backup"));
  assert.ok(final, "the exhausted state records against the primary profile");
  assert.equal(final.providerClass, "local-server");
  assert.equal(final.modelId, null, "no model answer is claimed");
  assert.match(final.degraded.reason, /Down Spec/);
  assert.match(final.degraded.reason, /Down MLX/);
  assert.equal(final.fallback, null, "nothing rode");
});

test("no posture police: a set mixing every provider class succeeds at the write and walks across classes", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const nativeEntry = await defineProfile(mod, "Native entry", { providerClass: "native-mlx", modelId: "n:mlx" });
  const oaiEntry = await defineProfile(mod, "OpenAI-spec entry", { providerClass: "openai-spec", modelId: "o:oai" });
  const localEntry = await defineProfile(mod, "Local-server entry", { providerClass: "local-server", modelId: "l:local" });

  const saved = await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [nativeEntry._id, oaiEntry._id, localEntry._id],
  });
  assert.deepEqual(saved.fallbackProfileRefs, [nativeEntry._id, oaiEntry._id, localEntry._id], "a provider-class-mixing set stores as declared");
  assert.deepEqual((await mod.profileService.get(primary._id)).fallbackProfileRefs, [nativeEntry._id, oaiEntry._id, localEntry._id]);
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  const rows = (await auditRows(mod)).filter((row) => row.type === "profile-fallback-set" && row.outcome !== "denied");
  assert.equal(rows.length, 1, "the mixed-class write lands an ordinary audited success — no posture row exists to land");

  // The walk rides across classes: the native entry answers a down primary.
  const inference = mod.createProfileInference({ providers: answeringProviders() });
  const result = await inference.complete({ memberId: SIB, messages: [], tools: [] });
  assert.match(result.text, /native answered n:mlx/);
  assert.equal(result.providerClass, "native-mlx", "the serving row's class is the entry's own class — entries may mix provider classes");
});

test("hostless: the member-facing fallback composition carries the profile name and class only — zero endpoint, token, or address strings anywhere in the member-side read", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM", { endpointRef: "engine:secret-ref-1" });
  const serving = await defineProfile(mod, "Backup OAI", { providerClass: "openai-spec", modelId: "b:oai", endpointRef: "engine:secret-ref-2" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackProfileRefs: [serving._id],
  });

  const inference = mod.createProfileInference({ providers: answeringProviders() });
  await inference.complete({ memberId: SIB, messages: [], tools: [] });

  // The member model view renders the fallback ride at model/profile level.
  const view = await mod.resolutionService.memberModelView({ memberId: SIB, agentType: "household-member", provenance: mod.provenanceService });
  assert.equal(view.state, "degraded");
  assert.match(view.reason, /Running the explicitly configured fallback \(Backup OAI\)/);
  assert.equal(view.fallback.profileName, "Backup OAI");
  assert.equal(view.model.name, "Backup OAI", "the fallback line is at model/profile level");
  assert.equal(view.model.providerClass, "openai-spec");

  // The privacy sweep: member-visible data carries no endpoint field name,
  // no credential field name, no address — the fallback context included.
  const rows = await memberRows(mod, SIB);
  const visible = JSON.stringify([view, rows.map((row) => ({ ...row, _id: undefined }))]);
  for (const forbidden of ["endpointRef", "credentialRef", "serviceAddress", "engine:secret-ref", "http://", "https://"]) {
    assert.equal(visible.includes(forbidden), false, `member-visible fallback surfaces carry no "${forbidden}"`);
  }
});
