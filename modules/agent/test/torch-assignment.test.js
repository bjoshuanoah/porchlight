// PORCH-318: the Torch profile-assignment write and its audit of record —
// the assign affordance's server seams. Pins of record:
//  - ac-1: the assignment write lands the audited from→to row with RESOLVED
//    names (actor display name + the hub-admin agent's name, never DIDs);
//    the write is the ONE profile-assignments path (POST /agent/assignments
//    → AssignmentService.assign), replace semantics, live apply from the
//    next resolution with no restart.
//  - ac-2: reassignment replaces live with no cascade (one row per target);
//    the unassigned state stays the explicit copy, never a silent default.
//  - ac-3: the row's model read (TorchService.modelView) names the
//    degraded state through the ONE resolution seam + the provenance of
//    record — no default is invented.
//  - ac-4: the model read is chat-access gated; an ungranted member refuses
//    with the audited plain-language denial.
//  - ac-5: the source assertion — every profile-assignment write resolves
//    through the ONE assignment service, and the routes file carries the
//    one write route (no parallel Torch write path exists anywhere).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";

import { makeAgentHub } from "./helpers/fixture.js";
import { TORCH_MEMBER_ID, TORCH_AGENT_TYPE, TORCH_ATTRIBUTION } from "../src/services/torch.service.js";

const OWNER = "did:porch:admin";
const ALICE = "did:porch:alice";
const here = dirname(fileURLToPath(import.meta.url));

async function hubWithFixture() {
  const hub = makeAgentHub({
    admins: [OWNER],
    // The identity-plane member-name seam hub-side: names, never DIDs.
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === OWNER ? "Brian" : null })),
    inferenceProviders: { "local-server": { name: "stub", providerClass: "local-server", complete: async () => ({ text: "hub checks out green." }) } },
    torch: {
      ownerDid: () => Promise.resolve(OWNER),
      verticals: {},
    },
  });
  const mod = hub.mod;
  const profileA = await mod.profileService.define({
    actorDid: OWNER, isAdmin: true,
    name: "Hub GLM", providerClass: "local-server", modelId: "hub-model",
  });
  const profileB = await mod.profileService.define({
    actorDid: OWNER, isAdmin: true,
    name: "Backup GLM", providerClass: "local-server", modelId: "hub-model-2",
  });
  await mod.torch.service.ensureEntity();
  return { hub, mod, profileA, profileB };
}

function auditRows(mod, type) {
  return (async () => (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === type))();
}

// ---------------------------------------------------------------------------
// ac-1 — the audited from→to assignment row with resolved names
// ---------------------------------------------------------------------------

test("the assignment write lands the audited from→to row with resolved names, never DIDs", async () => {
  const { mod, profileA, profileB } = await hubWithFixture();
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profileA._id });
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profileB._id });

  const rows = await auditRows(mod, "profile-assigned");
  assert.equal(rows.length, 2, "both swaps land their own audited row");
  const first = rows.find((r) => r.detail.to.profileName === "Hub GLM");
  const second = rows.find((r) => r.detail.to.profileName === "Backup GLM");
  assert.ok(first && second, "each row names the profile it writes");

  // The first selection: nothing prior — from null, the to pair full.
  assert.equal(first.detail.from, null);
  assert.deepEqual(first.detail.to, { profileName: "Hub GLM", modelId: "hub-model" });
  // The reassignment: the swap's from is the profile it replaced.
  assert.deepEqual(second.detail.from, { profileName: "Hub GLM", modelId: "hub-model" });
  assert.deepEqual(second.detail.to, { profileName: "Backup GLM", modelId: "hub-model-2" });

  // Resolved names, never DIDs: the actor's display name and the
  // hub-admin agent's name ride the detail.
  assert.equal(first.detail.actorName, "Brian");
  assert.equal(first.detail.agentName, TORCH_ATTRIBUTION);
  assert.doesNotMatch(JSON.stringify(second.detail), /did:/, "no DID rides the audit detail");
});

// ---------------------------------------------------------------------------
// ac-2 — reassignment replaces live, no cascade; unassigned copy verbatim
// ---------------------------------------------------------------------------

test("reassignment replaces live with no cascade — one row per target, the next resolution rides the new profile", async () => {
  const { mod, hub, profileA, profileB } = await hubWithFixture();
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profileA._id });
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profileB._id });

  // Replace semantics: exactly ONE current assignment row for the target.
  const rows = await mod.assignmentService.assignments.find({ agentType: TORCH_AGENT_TYPE });
  assert.equal(rows.length, 1, "the swap is the write — no competing rows");
  assert.equal(rows[0].profileRef, profileB._id);

  // Live apply from the next resolution with no restart: the ONE resolution
  // seam, read at Torch's own id, composes the new profile.
  const view = await mod.torch.service.modelView(OWNER);
  assert.equal(view.state, "running");
  assert.equal(view.model.name, "Backup GLM");

  // The live-apply change seam publishes per swap for the hub-admin type.
  const changed = hub.events.filter((event) => event.type === "profile-changed" && event.agentType === TORCH_AGENT_TYPE);
  assert.equal(changed.length, 2, "every swap publishes its profile-changed change");
});

test("the unassigned state stays the explicit copy — never a silent default", async () => {
  const { mod } = await hubWithFixture();
  const state = await mod.assignmentService.list({ agentType: TORCH_AGENT_TYPE });
  assert.equal(state.state, "unassigned");
  assert.equal(
    state.detail,
    "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default.",
  );
});

// ---------------------------------------------------------------------------
// ac-3 — the row's model read names the degraded state, never a default
// ---------------------------------------------------------------------------

test("the row's model read names the degraded state from the provenance of record — no default is invented", async () => {
  const { mod, profileA } = await hubWithFixture();
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profileA._id });
  // A degraded primary attempt rides the provenance of record (what an
  // actual failing turn records).
  await mod.provenanceService.record({
    memberId: TORCH_MEMBER_ID, sessionId: "sess",
    profile: profileA, providerName: "stub", modelId: "hub-model",
    degraded: { reason: "local-server could not answer — the provider was down." },
  });
  const view = await mod.torch.service.modelView(OWNER);
  assert.equal(view.state, "degraded", "the hub's named degraded state rides");
  assert.match(view.reason, /local-server could not answer — the provider was down\./, "the hub's own reason renders");
  assert.equal(view.model.name, profileA.name, "the assigned profile of record names itself");
  assert.equal(view.fallback, null, "no fallback was configured — none is invented");
});

test("before any assignment the model read stays unassigned — never a silent default model", async () => {
  const { mod } = await hubWithFixture();
  const view = await mod.torch.service.modelView(OWNER);
  assert.equal(view.state, "unassigned");
  assert.match(view.reason, /No model profile is assigned/);
});

// ---------------------------------------------------------------------------
// ac-4 — the model read is chat-access gated, refusal audited
// ---------------------------------------------------------------------------

test("the model read refuses an ungranted member with the audited plain-language denial", async () => {
  const { mod } = await hubWithFixture();
  await assert.rejects(
    () => mod.torch.service.modelView(ALICE),
    (error) => {
      assert.equal(error.code, "E_NOT_PERMITTED");
      assert.match(error.message, /Only the owner — and the admin delegates the owner grants — can chat with it/);
      return true;
    },
  );
  const refusals = await auditRows(mod, "torch-chat-refusal");
  assert.equal(refusals.length, 1, "the refusal lands its audit row");
  assert.match(refusals[0].detail.reason, /neither the owner class nor an owner-granted Torch chat grant/);
});

test("GET /agent/me/torch carries the row's model state for the owner and no invented state for the ungranted", async () => {
  const { hub, mod, profileA } = await hubWithFixture();
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profileA._id });
  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const call = async (did) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent/me/torch`, { headers: { authorization: `Bearer ${hub.sign(did)}` } });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  try {
    const ownerCall = await call(OWNER);
    assert.equal(ownerCall.status, 200);
    assert.equal(ownerCall.body.model.state, "running", "the owner reads the row's honest model state");
    assert.equal(ownerCall.body.model.model.name, profileA.name);
    const memberCall = await call(ALICE);
    assert.equal(memberCall.body.model, undefined, "no model state renders for an ungranted caller");
    assert.equal(memberCall.body.access.role, null, "the ungranted caller's access verdict stays null");
  } finally {
    listener.close();
  }
});

// ---------------------------------------------------------------------------
// ac-5 — the source assertion: ONE profile-assignments write path
// ---------------------------------------------------------------------------

test("the source assertion: every profile-assignment write resolves through the ONE assignment service (no parallel Torch write path)", async () => {
  const srcRoot = join(here, "../src");
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]
  ));
  const writers = [];
  for (const file of walk(srcRoot).filter((f) => f.endsWith(".js"))) {
    const source = readFileSync(file, "utf8");
    // Any write to the profile-assignments collection handle — insert,
    // replace, delete, or update — must live in the assignment service.
    if (/this\.assignments\.(insertOne|replaceOne|updateOne|findOneAndReplace|deleteMany|deleteOne)\(/.test(source)) {
      writers.push(basename(file));
    }
    if (/profileAssignments\.(insertOne|replaceOne|updateOne|deleteMany|deleteOne)\(/.test(source)) {
      writers.push(basename(file));
    }
  }
  assert.deepEqual(
    [...new Set(writers)].sort(),
    ["assignments.service.js"],
    "assign, selfAssign, and revoke are the assignment store's only writers — no parallel Torch write path exists",
  );
});

test("the source assertion: the routes file carries the ONE assignment write route and no torch-specific assignment write", async () => {
  const routes = readFileSync(join(here, "../src/routes.js"), "utf8");
  assert.match(routes, /router\.post\("\/assignments", governance\.assign\)/, "the one profile-assignments write route of record");
  assert.equal((routes.match(/router\.post\("\/assignments"/g) ?? []).length, 1);
  assert.doesNotMatch(routes, /torch[^\n]*assignments/i, "no torch-prefixed assignment write route exists");
});
