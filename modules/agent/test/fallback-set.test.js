// PORCH-305: the profile's ordered backup entries — the rework of record
// (Brian, December 2026): the fallback set is an ordered list of
// provider/model/endpoint entries TYPED LIKE THE PRIMARY (the canonical
// example: premium = primary openai/sol6.2, backups [ollama/glm5.4,
// ollama-local/qwen4]) — never a profile reference. Covering the acceptance
// hooks: entry-shaped writes (define + set/replace, audited + published), the
// profile-reference shape refused at write with the conversion pointer, the
// conversion preview/apply seam (admin review before any write), the ordered
// walk over entries with per-hop provenance, the bounded walk (entries
// reference nothing, so nothing re-enters; legacy profile-reference rows
// never fire), no posture police across classes, the empty-set honest state,
// and the member-facing privacy law.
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

/** A real endpoint record of record (discovery's own save path) for entry validation. */
async function defineEndpoint(mod, overrides = {}) {
  return mod.discoveryService.saveCandidate({
    actorDid: ADMIN,
    isAdmin: true,
    providerClass: "openai-spec",
    serviceAddress: "http://127.0.0.1:1",
    serviceIdentity: "Test gateway",
    models: [],
    source: "manual",
    ...overrides,
  });
}

const ENTRY_NATIVE = (modelId) => ({ providerClass: "native-mlx", modelId, endpointRef: null });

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

test("set-control: define accepts the ordered entries, stores them on the profile of record, and the define audit row carries them", async () => {
  const { mod } = hub();
  const endpoint = await defineEndpoint(mod);
  const primary = await defineProfile(mod, "Premium", {
    providerClass: "openai-spec",
    modelId: "sol6.2",
    fallbackEntries: [
      ENTRY_NATIVE("gemma4:mlx"),
      { providerClass: "local-server", modelId: "qwen4", endpointRef: endpoint._id },
    ],
  });

  assert.deepEqual(
    primary.fallbackEntries,
    [ENTRY_NATIVE("gemma4:mlx"), { providerClass: "local-server", modelId: "qwen4", endpointRef: endpoint._id }],
    "the ordered entries store verbatim on the profile",
  );
  const defined = (await auditRows(mod)).find((row) => row.type === "profile-defined" && row.detail.profileId === primary._id);
  assert.deepEqual(defined.detail.fallbackEntries, primary.fallbackEntries, "the audit detail carries the entries");

  // A string-shaped set is the retired profile-reference shape — refused at
  // write with the copy pointing at the conversion review.
  await assert.rejects(
    () => defineProfile(mod, "Legacy Refs", { fallbackEntries: ["iprofile_ghost"] }),
    /no longer point at other profiles.*conversion review/s,
  );
  // An entry without a provider class, model, or class-valid endpoint refuses.
  await assert.rejects(() => defineProfile(mod, "No Class", { fallbackEntries: [ { modelId: "m" } ] }), /provider class must be one of/);
  await assert.rejects(() => defineProfile(mod, "No Model", { fallbackEntries: [ ENTRY_NATIVE("") ] }), /names the model that answers/);
  await assert.rejects(() => defineProfile(mod, "Native Endpoint", { fallbackEntries: [ { ...ENTRY_NATIVE("m"), endpointRef: "endpoint_x" } ] }), /Native entries ride the platform's own runtime/);
  await assert.rejects(() => defineProfile(mod, "Endpointless OAI", { fallbackEntries: [ { providerClass: "openai-spec", modelId: "m", endpointRef: null } ] }), /resolves against an endpoint record/);
  await assert.rejects(() => defineProfile(mod, "Typed Address", { fallbackEntries: [ { providerClass: "openai-spec", modelId: "m", endpointRef: "http://x" } ] }), /reference into the LLM Settings endpoint store, never an address/);
  const rows = await mod.profileService.profiles.find({});
  assert.ok(rows.every((row) => !["Legacy Refs", "No Class", "No Model", "Native Endpoint", "Endpointless OAI", "Typed Address"].includes(row.name)), "a refused define stores nothing");
});

test("refusals: an entry resolving against an endpoint record that does not exist refuses, naming the record — entries are independently resolvable", async () => {
  const { mod } = hub();
  await defineEndpoint(mod);
  await defineProfile(mod, "Named Fine", { providerClass: "openai-spec", modelId: "m", fallbackEntries: [ENTRY_NATIVE("n:mlx")] });
  const namedFine = (await mod.profileService.adminList()).find((row) => row.name === "Named Fine");
  await assert.rejects(
    async () => mod.profileService.updateFallbackSet({
      actorDid: ADMIN, isAdmin: true, profileId: namedFine._id,
      fallbackEntries: [ { providerClass: "openai-spec", modelId: "m", endpointRef: "endpoint_ghost" } ],
    }),
    /endpoint record that does not exist \(endpoint_ghost\)/,
  );
});

test("set-control: the fallback-set write applies set/replace (append, remove, reorder), audited and published each time", async () => {
  const { mod, events } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const endpointA = await defineEndpoint(mod);
  const endpointB = await defineEndpoint(mod);

  // Publish counting rides the events AFTER the defines (the define's own
  // profile-changed publish predates the writes).
  const baseline = events.length;

  // Append.
  const first = await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackEntries: [ { providerClass: "openai-spec", modelId: "a:oai", endpointRef: endpointA._id } ],
  });
  assert.deepEqual(first.fallbackEntries, [ { providerClass: "openai-spec", modelId: "a:oai", endpointRef: endpointA._id } ]);
  // Append again (replace with a longer set).
  const second = await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [ { providerClass: "openai-spec", modelId: "a:oai", endpointRef: endpointA._id }, ENTRY_NATIVE("b:mlx") ],
  });
  assert.deepEqual(second.fallbackEntries, [ { providerClass: "openai-spec", modelId: "a:oai", endpointRef: endpointA._id }, ENTRY_NATIVE("b:mlx") ]);
  // Reorder: the ordered list is the walk order of record.
  const third = await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [ ENTRY_NATIVE("b:mlx"), { providerClass: "openai-spec", modelId: "a:oai", endpointRef: endpointA._id } ],
  });
  assert.deepEqual(third.fallbackEntries, [ ENTRY_NATIVE("b:mlx"), { providerClass: "openai-spec", modelId: "a:oai", endpointRef: endpointA._id } ]);
  // Remove.
  const fourth = await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackEntries: [ { providerClass: "openai-spec", modelId: "a:oai", endpointRef: endpointB._id } ],
  });
  assert.deepEqual(fourth.fallbackEntries, [ { providerClass: "openai-spec", modelId: "a:oai", endpointRef: endpointB._id } ]);
  // Clear.
  const cleared = await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackEntries: [],
  });
  assert.deepEqual(cleared.fallbackEntries, []);
  assert.deepEqual((await mod.profileService.get(primary._id)).fallbackEntries, [], "every write lands on the store of record");

  // Each write published live on the change seam.
  const published = events.slice(baseline).filter((event) => event.type === "profile-changed" && event.profileId === primary._id);
  assert.equal(published.length, 5, "every set-control write published profile-changed");

  // Every write audited with from/to (success rows carry the audit
  // service's recorded outcome; refusals are the denied rows).
  const writes = (await auditRows(mod)).filter((row) => row.type === "profile-fallback-set" && row.detail.profileId === primary._id && row.outcome !== "denied");
  assert.equal(writes.length, 5, "every write lands its audit row");
  assert.ok(writes.every((row) => Array.isArray(row.detail.to)), "each write's record carries its to-set");
});

test("refusals: the profile-reference shape refuses at write with the conversion pointer, audited, nothing mutated; every refusal lands its audit row", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const a = await defineProfile(mod, "Backup A", { providerClass: "native-mlx", modelId: "a:mlx" });
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackEntries: [ENTRY_NATIVE("a:mlx")],
  });

  const storedEntries = async (profile) => (await mod.profileService.get(profile._id)).fallbackEntries;

  await assertDenied(
    await mod.profileService.updateFallbackSet({ actorDid: ADMIN, isAdmin: true, profileId: primary._id, fallbackEntries: [a._id] }).catch((e) => e),
    "E_VALIDATION",
    "no longer point at other profiles",
  );
  const denial = (await auditRows(mod)).find((row) => row.type === "profile-fallback-set" && row.outcome === "denied");
  assert.ok(denial, "the refusal lands its audited denial");
  assert.equal(denial.detail.profileId, primary._id);
  assert.ok(denial.detail.reason.includes("conversion review"));
  assert.deepEqual(await storedEntries(primary), [ENTRY_NATIVE("a:mlx")], "a refused write mutates nothing");

  // Non-admins refuse the write entirely.
  await assertDenied(
    await mod.profileService.updateFallbackSet({ actorDid: "did:porch:member", isAdmin: false, profileId: primary._id, fallbackEntries: [] }).catch((e) => e),
    "E_NOT_PERMITTED",
    /Only the hub admin/,
  );
});

// ---------------------------------------------------------------- conversion

test("conversion: the preview proposes the concrete entries for every stored profile-reference set, flags honestly, and the write lands ONLY the reviewed rows (audited per profile)", async () => {
  const { mod, events } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const targetA = await defineProfile(mod, "Backup A", { providerClass: "native-mlx", modelId: "a:mlx" });
  const targetB = await defineProfile(mod, "Backup B", { providerClass: "openai-spec", modelId: "b:oai" });
  // Stored legacy rows (the data the rework converts).
  await mod.profileService.profiles.updateOne({ _id: primary._id }, { $set: { fallbackProfileRefs: [targetA._id, targetB._id] } });
  await mod.profileService.profiles.updateOne({ _id: targetA._id }, { $set: { fallbackProfileRefs: ["iprofile_ghost", targetA._id] } });

  const baseline = events.length;
  const preview = await mod.profileService.fallbackConversionPreview({ actorDid: ADMIN, isAdmin: true });
  assert.equal(preview.pending, true);
  const primaryRow = preview.rows.find((row) => row.profileId === primary._id);
  const targetARow = preview.rows.find((row) => row.profileId === targetA._id);
  assert.deepEqual(primaryRow.converted.map((entry) => entry.convertedEntry), [
    { providerClass: "native-mlx", modelId: "a:mlx", endpointRef: null },
    { providerClass: "openai-spec", modelId: "b:oai", endpointRef: null },
  ], "each stored ref converts to the concrete provider/model/endpoint entry its target profile records");
  assert.equal(primaryRow.converted[0].flag, null, "the healthy rows carry no flag");
  assert.match(primaryRow.converted[1].flag, /no endpoint record behind it.*cannot convert into a resolvable backup entry/, "a target that would refuse entry validation flags honestly");
  assert.equal(targetARow.converted[0].flag, "the referenced profile no longer exists — nothing can be converted from it (drop the row)", "a ghost ref flags honestly");
  assert.match(targetARow.converted[1].flag, /self-reference/, "a self-reference flags honestly");

  // The admin applies the REVIEWED table: the healthy proposal survives,
  // every flagged row is dropped by the admin (nothing invented).
  const applied = await mod.profileService.applyFallbackConversions({
    actorDid: ADMIN, isAdmin: true,
    conversions: [
      { profileId: primary._id, entries: [ENTRY_NATIVE("a:mlx")] },
      { profileId: targetA._id, entries: [] },
    ],
  });
  assert.equal(applied.applied.length, 2);
  const afterPrimary = await mod.profileService.get(primary._id);
  assert.deepEqual(afterPrimary.fallbackEntries, [ENTRY_NATIVE("a:mlx")]);
  assert.equal(afterPrimary.fallbackProfileRefs, null, "the retired field clears with the write");
  const afterA = await mod.profileService.get(targetA._id);
  assert.deepEqual(afterA.fallbackEntries, []);
  assert.equal(afterA.fallbackProfileRefs, null);

  // Audited per profile (the retired reference set and the entries that
  // replace it both carry), published live; the dropped flagged rows never
  // landed (nothing invented on the admin's behalf).
  const audit = (await auditRows(mod)).filter((row) => row.type === "profile-fallback-conversion" && row.outcome !== "denied");
  assert.equal(audit.length, 2, "each applied profile lands one audited row");
  const fromA = audit.find((row) => row.detail.profileId === targetA._id).detail.from;
  assert.deepEqual(fromA, ["iprofile_ghost", targetA._id], "the audit carries the retired profile-reference set");
  assert.equal(events.slice(baseline).filter((event) => event.type === "profile-changed" && (event.profileId === primary._id || event.profileId === targetA._id)).length, 2);

  // The preview is the review read only: it writes nothing (a second
  // preview reads empty — every legacy set is converted).
  const settled = await mod.profileService.fallbackConversionPreview({ actorDid: ADMIN, isAdmin: true });
  assert.equal(settled.pending, false, "no pending conversions remain after the reviewed write");

  // A row naming a profile that does not exist refuses; entries ride the
  // same validation (a profile-reference entry inside the conversion write
  // refuses with the ordinary copy); a non-admin refuses outright.
  await assertDenied(
    await mod.profileService.applyFallbackConversions({ actorDid: ADMIN, isAdmin: true, conversions: [{ profileId: "iprofile_ghost", entries: [] }] }).catch((e) => e),
    "E_PROFILE_NOT_FOUND",
    /does not exist/,
  );
  await assertDenied(
    await mod.profileService.applyFallbackConversions({ actorDid: ADMIN, isAdmin: true, conversions: [{ profileId: primary._id, entries: [primary._id] }] }).catch((e) => e),
    "E_VALIDATION",
    /no longer point at other profiles/,
  );
  await assertDenied(
    await mod.profileService.applyFallbackConversions({ actorDid: "did:porch:member", isAdmin: false, conversions: [] }).catch((e) => e),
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

test("legacy profile-reference rows never fire: unconverted stored data degrades honestly, it never rides a retired reference shape", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const legacyTarget = await defineProfile(mod, "Legacy Target", { providerClass: "native-mlx", modelId: "legacy:mlx" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  // Stored legacy data: a profile-reference set (the pre-rework shape).
  await mod.profileService.profiles.updateOne({ _id: primary._id }, { $set: { fallbackProfileRefs: [legacyTarget._id] } });
  // The conversion surfaces it (preview pending) — and the walk, reading
  // ONLY the typed entries, lands the honest empty-set state.
  const preview = await mod.profileService.fallbackConversionPreview({ actorDid: ADMIN, isAdmin: true });
  assert.equal(preview.pending, true, "the stored legacy set surfaces in the conversion review");
  const inference = mod.createProfileInference({ providers: answeringProviders() });
  await assert.rejects(() => inference.complete({ memberId: SIB, messages: [], tools: [] }), (error) => error.code === "E_PROVIDER_DEGRADED");
  const rows = await memberRows(mod, SIB);
  assert.equal(rows.length, 1, "no hop rides a profile reference — the walk never re-enters retired machinery");
});

test("walk-fire: the entries walk IN ORDER with per-hop provenance — the degraded primary attempt row, a down row per dead entry, and the serving row carrying the full hop ledger", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const oaiEndpoint = await defineEndpoint(mod);
  // The walk names typed entries, not profiles: the walk's entries are
  // {providerClass, modelId, endpointRef} rows on the primary.
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [
      { providerClass: "openai-spec", modelId: "down:oai", endpointRef: oaiEndpoint._id },
      { providerClass: "native-mlx", modelId: "serving:mlx", endpointRef: null },
    ],
  });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });

  const inference = mod.createProfileInference({ providers: answeringProviders({ "openai-spec": { name: "spec", providerClass: "openai-spec", complete: async () => { throw new Error("down spec exploded"); } } }) });
  const result = await inference.complete({ memberId: SIB, messages: [], tools: [] });
  assert.match(result.text, /native answered serving:mlx/, "the first responder serves");
  assert.equal(result.profileId, "backup_1", "the serving ride carries the serving entry's hop identity");

  const rows = await memberRows(mod, SIB);
  assert.equal(rows.length, 3, "the primary attempt + one down row per dead entry + the serving row");
  const serving = rows.find((row) => row.fallback);
  const downSpecRow = rows.find((row) => row.profileRef === "backup_0");
  const primaryRow = rows.find((row) => row.profileRef === primary._id && !row.fallback);

  assert.ok(primaryRow, "hop row 1: the degraded primary attempt ALWAYS lands");
  assert.match(primaryRow.degraded.reason, /could not answer: connection refused/);
  assert.equal(primaryRow.fallback, null);

  assert.ok(downSpecRow, "the dead entry lands its own hop row");
  assert.match(downSpecRow.degraded.reason, /Down — The backup \(down:oai \(openai-spec\)\) also could not answer: down spec exploded/);

  assert.ok(serving, "the serving row is provenance-marked as a fallback");
  assert.equal(serving.fallback.profileId, "backup_1");
  assert.equal(serving.fallback.profileName, "serving:mlx (native-mlx)", "the fallback context names the MODEL and CLASS — never a host");
  assert.match(serving.fallback.reason, /Primary GLM.*could not answer: connection refused/);
  assert.deepEqual(serving.fallback.hops, [
    { profileId: "backup_0", profileName: "down:oai (openai-spec)", disposition: "down", reason: "The backup (down:oai (openai-spec)) also could not answer: down spec exploded" },
  ], "the serving row carries the walk's hop ledger in order");
});

test("no posture police: a set mixing every provider class succeeds at the write and walks across classes; the walk is bounded — entries reference nothing, so nothing re-enters", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const oaiEndpoint = await defineEndpoint(mod);
  const saved = await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [
      ENTRY_NATIVE("n:mlx"),
      { providerClass: "openai-spec", modelId: "o:oai", endpointRef: oaiEndpoint._id },
      { providerClass: "local-server", modelId: "l:local", endpointRef: oaiEndpoint._id },
    ],
  });
  assert.deepEqual(
    saved.fallbackEntries,
    [ENTRY_NATIVE("n:mlx"), { providerClass: "openai-spec", modelId: "o:oai", endpointRef: oaiEndpoint._id }, { providerClass: "local-server", modelId: "l:local", endpointRef: oaiEndpoint._id }],
    "a provider-class-mixing set stores as declared — entries ride their own classes",
  );
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  const rows = (await auditRows(mod)).filter((row) => row.type === "profile-fallback-set" && row.outcome !== "denied");
  assert.equal(rows.length, 1, "the mixed-class write lands an ordinary audited success — no posture row exists to land");

  // The walk rides across classes: the native entry answers a down primary,
  // and the walk fires each entry AT MOST ONCE (three entries → at most
  // three hop rides, none repeated, nothing re-entered).
  const inference = mod.createProfileInference({ providers: answeringProviders() });
  const result = await inference.complete({ memberId: SIB, messages: [], tools: [] });
  assert.match(result.text, /native answered n:mlx/);
  assert.equal(result.providerClass, "native-mlx", "the serving row's class is the entry's own class — entries may mix provider classes");
  const allRows = await memberRows(mod, SIB);
  const served = allRows.find((row) => row.fallback);
  assert.equal(served.profileRef, "backup_0", "the first entry served");
  assert.equal(allRows.some((row) => ["backup_1", "backup_2"].includes(row.profileRef)), false, "the walk never advanced past the entry that served — no re-entry, each entry fired at most once");
});

test("exhausted walk: every configured backup down lands the honest degraded state naming EVERY attempt and its reason — nothing invents an answer", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM");
  const oaiEndpoint = await defineEndpoint(mod);
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [
      { providerClass: "openai-spec", modelId: "d:oai", endpointRef: oaiEndpoint._id },
      ENTRY_NATIVE("d:mlx"),
    ],
  });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });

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
      assert.match(error.message, /d:oai \(openai-spec\).*down spec exploded/, "each down entry is named with its own reason");
      assert.match(error.message, /d:mlx \(native-mlx\).*down native melted/);
      return true;
    },
  );
  const rows = await memberRows(mod, SIB);
  assert.equal(rows.length, 4, "the primary attempt + one down row per entry + the final degraded row");
  const final = rows.find((row) => row.profileRef === primary._id && !row.fallback && row.degraded.reason.includes("every configured backup"));
  assert.ok(final, "the exhausted state records against the primary profile");
  assert.equal(final.providerClass, "local-server");
  assert.equal(final.modelId, null, "no model answer is claimed");
  assert.match(final.degraded.reason, /d:oai \(openai-spec\)/);
  assert.match(final.degraded.reason, /d:mlx \(native-mlx\)/);
  assert.equal(final.fallback, null, "nothing rode");
});

test("entries never gate on member selection: a narrowed member's backup walk serves the admin-configured entries unchanged; a per-entry verdict seam stays the walk's single gate", async () => {
  // Direct provider construction with an refusing evaluateEntry seam: the
  // ONE per-entry verdict path the walk consults — a refused entry skips
  // with its row, the walk advances, never silent.
  const { mod } = hub();
  const { createProfileInferenceProvider } = await import("../src/inference/profile-provider.js");
  const oaiEndpoint = await defineEndpoint(mod);
  const primary = await defineProfile(mod, "Primary GLM");
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [ { providerClass: "openai-spec", modelId: "gate:oai", endpointRef: oaiEndpoint._id }, ENTRY_NATIVE("serving:mlx") ],
  });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  const skipNote = "This member's family settings do not include this backup — the walk skips it.";
  const inference = createProfileInferenceProvider({
    resolve: (input) => mod.resolutionService.resolve(input),
    providers: answeringProviders(),
    provenance: mod.provenanceService,
    endpoints: mod.profileService.endpoints ?? null,
    evaluateEntry: async ({ memberId, entry }) => (entry.modelId === "gate:oai" && memberId === KID ? { permitted: false, reason: skipNote } : { permitted: true }),
    agentTypeFor: () => "household-member",
  });

  const result = await inference.complete({ memberId: KID, messages: [], tools: [] });
  assert.match(result.text, /native answered serving:mlx/, "the walk advanced past the refused entry");
  const rows = await memberRows(mod, KID);
  assert.equal(rows.length, 3, "the primary attempt + the skip row + the serving row");
  const skipRow = rows.find((row) => row.profileRef === "backup_0");
  assert.ok(skipRow, "the refused entry lands its own skip row");
  assert.match(skipRow.degraded.reason, new RegExp(`Skipped — ${skipNote}`));
  const serving = rows.find((row) => row.fallback);
  assert.deepEqual(serving.fallback.hops, [
    { profileId: "backup_0", profileName: "gate:oai (openai-spec)", disposition: "skipped", reason: skipNote },
  ], "the serving row carries the skip in its hop ledger");

  // The ungated entry fires for the same member: the seam is the only gate.
  const sibResult = await inference.complete({ memberId: SIB, messages: [], tools: [] });
  assert.match(sibResult.text, /openai answered gate:oai/, "an ungated member rides the first entry — enforcement is the seam's, per entry");
});

test("capability filtering: an entry's provider demonstrates vision only through its endpoint record's own learning — an undeclared/undemonstrated model composes text, never pixels", async () => {
  const { mod } = hub();
  const { createProfileInferenceProvider } = await import("../src/inference/profile-provider.js");
  let requestedMedia = null;
  const oaiEndpoint = await defineEndpoint(mod);
  // The endpoint's discovered learning of record: ONE model demonstrates
  // vision; the other carries the honest zero.
  await mod.profileService.endpoints.updateOne({ _id: oaiEndpoint._id }, { $set: { modelCapabilities: { "visionary:oai": ["vision"] } } });
  const primary = await defineProfile(mod, "Primary GLM", { visionInput: true });
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [
      { providerClass: "openai-spec", modelId: "honest:oai", endpointRef: oaiEndpoint._id },
      { providerClass: "openai-spec", modelId: "visionary:oai", endpointRef: oaiEndpoint._id },
    ],
  });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });
  const media = [{ kind: "image", ref: "ws:photo.jpg" }];
  const inference = createProfileInferenceProvider({
    resolve: (input) => mod.resolutionService.resolve(input),
    providers: answeringProviders({
      "openai-spec": { name: "spec", providerClass: "openai-spec", complete: async (call) => {
        requestedMedia = Array.isArray(call?.media) ? call.media.length : 0;
        return { text: `openai answered ${call.modelId}` };
      } },
    }),
    provenance: mod.provenanceService,
    endpoints: mod.profileService.endpoints,
    evaluateEntry: null,
    agentTypeFor: () => "household-member",
  });

  // Hop 1: the model's learning demonstrates no vision → no media rides,
  // the plain can't-take-a-look direction composes instead (never silent).
  const first = await inference.complete({ memberId: SIB, messages: [], tools: [], media });
  assert.match(first.text, /openai answered honest:oai/);
  assert.equal(requestedMedia, 0, "an undemonstrated entry receives no media structurally");

  // Hop 2 (fresh walk): the demonstrated model receives the media.
  await mod.profileService.profiles.updateOne({ _id: primary._id }, { $set: { fallbackEntries: [ { providerClass: "openai-spec", modelId: "visionary:oai", endpointRef: oaiEndpoint._id } ] } });
  const second = await inference.complete({ memberId: SIB, messages: [], tools: [], media });
  assert.match(second.text, /openai answered visionary:oai/);
  assert.equal(requestedMedia, 1, "a demonstrated entry receives the media the primary declared");
});

test("hostless: the member-facing fallback composition carries the model + class only — zero endpoint, token, or address strings anywhere in the member-side read", async () => {
  const { mod } = hub();
  const primary = await defineProfile(mod, "Primary GLM", { endpointRef: "engine:secret-ref-1" });
  const oaiEndpoint = await defineEndpoint(mod);
  await mod.profileService.updateFallbackSet({
    actorDid: ADMIN, isAdmin: true, profileId: primary._id,
    fallbackEntries: [ { providerClass: "openai-spec", modelId: "b:oai", endpointRef: oaiEndpoint._id } ],
  });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: primary._id });

  const inference = mod.createProfileInference({ providers: answeringProviders() });
  await inference.complete({ memberId: SIB, messages: [], tools: [] });

  // The member model view renders the fallback ride at model/profile level.
  const view = await mod.resolutionService.memberModelView({ memberId: SIB, agentType: "household-member", provenance: mod.provenanceService });
  assert.equal(view.state, "degraded");
  assert.match(view.reason, /Running the explicitly configured fallback \(b:oai \(openai-spec\)\)/);
  assert.equal(view.fallback.profileName, "b:oai (openai-spec)");
  assert.equal(view.model.name, "b:oai (openai-spec)", "the fallback line is at model/class level");
  assert.equal(view.model.providerClass, "openai-spec");

  // The privacy sweep: member-visible data carries no endpoint field name,
  // no credential field name, no address — the fallback context AND every
  // hop row included. The entries' endpointRef never lands member-side.
  const rows = await memberRows(mod, SIB);
  const visible = JSON.stringify([view, rows.map((row) => ({ ...row, _id: undefined }))]);
  assert.equal(visible.includes(oaiEndpoint._id), false, "the entries' endpoint record id never rides member-visible surfaces");
  for (const forbidden of ["endpointRef", "credentialRef", "serviceAddress", "engine:secret-ref", "http://", "https://"]) {
    assert.equal(visible.includes(forbidden), false, `member-visible fallback surfaces carry no "${forbidden}"`);
  }
});
