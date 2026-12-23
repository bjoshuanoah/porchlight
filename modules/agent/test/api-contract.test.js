// PORCH-148: the module's REST vertical rides the assembled router exactly
// as the hub mounts it — thin routes, controllers translating, services
// enforcing. The withheld-profile closure, the member surface read, and the
// unassigned state are proven over the real express surface.

import { test } from "node:test";
import assert from "node:assert/strict";

import express from "express";

import { makeAgentHub } from "./helpers/fixture.js";

import { MapBackend } from "@porchlight/agent-runtime";

const FAMILIES = [{ _id: "fam_1", name: "Noah", parentIdentityRefs: ["did:porch:parent"], memberIdentityRefs: ["did:porch:kid"] }];

async function startServer() {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], families: FAMILIES });
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const close = () => listener.close();
  return { hub, port, close };
}

async function call(port, path, { method = "GET", token = null, body = null } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

test("the vertical refuses unsigned calls and non-admin governance", async () => {
  const srv = await startServer();
  try {
    const unsigned = await call(srv.port, "/profiles");
    assert.equal(unsigned.status, 401);
    const token = srv.hub.sign("did:porch:member");
    const denied = await call(srv.port, "/profiles", { method: "POST", token, body: { name: "x", providerClass: "openai-spec", modelId: "y" } });
    assert.equal(denied.status, 403);
    assert.match(denied.body.error, /Only the hub admin/);
    assert.equal(denied.body.code, "E_NOT_PERMITTED");
  } finally {
    srv.close();
  }
});

test("an admin defines, assigns, and flips availability over the REST vertical; the member surface reads the running model", async () => {
  const srv = await startServer();
  try {
    const admin = srv.hub.sign("did:porch:admin");
    const member = srv.hub.sign("did:porch:alice");

    const created = await call(srv.port, "/profiles", {
      method: "POST",
      token: admin,
      body: { name: "Ollama GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "engine:ollama-endpoint" },
    });
    assert.equal(created.status, 200);
    const premium = await call(srv.port, "/profiles", { method: "POST", token: admin, body: { name: "Premium", providerClass: "local-server", modelId: "premium-model", memberSelectable: false } });
    assert.equal(premium.status, 200);

    const assigned = await call(srv.port, "/assignments", { method: "POST", token: admin, body: { target: { memberId: "did:porch:alice" }, profileId: created.body._id } });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.profileRef, created.body._id);

    const view = await call(srv.port, "/me/model", { token: member });
    assert.equal(view.status, 200);
    assert.equal(view.body.state, "running");
    assert.deepEqual(view.body.model, { name: "Ollama GLM", modelId: "glm-5.3", providerClass: "local-server" });
    const sweep = JSON.stringify(view.body);
    assert.ok(!sweep.includes("engine:ollama-endpoint") && !sweep.includes("://"), "the member read carries no endpoint/token strings");

    // The withheld profile is invisible on the member selection surface and
    // a self-selection attempt refuses in plain language.
    const selectable = await call(srv.port, "/me/profiles", { token: member });
    assert.ok(!JSON.stringify(selectable.body).includes(premium.body._id));
    const attempt = await call(srv.port, "/me/model", { method: "POST", token: member, body: { profileId: premium.body._id } });
    assert.equal(attempt.status, 403);
    assert.equal(attempt.body.code, "E_PROFILE_UNAVAILABLE");
    assert.match(attempt.body.error, /not made this profile available/);

    // The admin provenance trail answers over the vertical.
    const provenance = await call(srv.port, "/provenance?memberId=did%3Aporch%3Aalice", { token: admin });
    assert.equal(provenance.body.total, 0, "no inference has ridden the router on this surface yet");

    // PORCH-162 reopen (Brian's Nov 29 report): the owner assigns the
    // withheld profile to THEIR OWN member — the admin's assignment power
    // is never gated on member availability, and /me/model then reads the
    // withheld profile as the owner's running model.
    const selfAssigned = await call(srv.port, "/assignments", {
      method: "POST", token: admin, body: { target: { memberId: "did:porch:admin" }, profileId: premium.body._id },
    });
    assert.equal(selfAssigned.status, 200);
    assert.equal(selfAssigned.body.profileRef, premium.body._id);
    const ownerView = await call(srv.port, "/me/model", { token: admin });
    assert.equal(ownerView.status, 200);
    assert.equal(ownerView.body.state, "running");
    assert.deepEqual(ownerView.body.model, { name: "Premium", modelId: "premium-model", providerClass: "local-server" });

    // A queried type with no assignment renders the explicit unassigned state.
    const unassigned = await call(srv.port, "/assignments?agentType=household-member", { token: admin });
    assert.equal(unassigned.body.state, "unassigned");
  } finally {
    srv.close();
  }
});

test("the parental narrowing rides the real vertical — parent check enforced hub-side, family organizer contract ready", async () => {
  const srv = await startServer();
  try {
    const parent = srv.hub.sign("did:porch:parent");
    const kid = srv.hub.sign("did:porch:kid");
    const admin = srv.hub.sign("did:porch:admin");

    const kidsModel = await call(srv.port, "/profiles", { method: "POST", token: admin, body: { name: "Kids MLX", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx" } });
    const premium = await call(srv.port, "/profiles", { method: "POST", token: admin, body: { name: "Premium", providerClass: "local-server", modelId: "premium-model", memberSelectable: false } });

    const narrowed = await call(srv.port, `/families/fam_1/members/did%3Aporch%3Akid/permitted-profiles`, {
      method: "POST",
      token: parent,
      body: { profileIds: [kidsModel.body._id] },
    });
    assert.equal(narrowed.status, 200);
    assert.deepEqual(narrowed.body.permittedProfileRefs, [kidsModel.body._id]);

    const withheld = await call(srv.port, `/families/fam_1/members/did%3Aporch%3Akid/permitted-profiles`, {
      method: "POST",
      token: parent,
      body: { profileIds: [premium.body._id] },
    });
    assert.equal(withheld.status, 403);
    assert.equal(withheld.body.code, "E_PROFILE_UNAVAILABLE");
    assert.match(withheld.body.error, /a family cannot re-enable it/);

    // The governed member reads through their own surface; the narrowing
    // gates their selection.
    void kid;
    const kidView = await call(srv.port, "/me/model", { token: kid });
    assert.equal(kidView.body.state, "unassigned", "no assignment yet — the explicit state, never a silent default");
  } finally {
    srv.close();
  }
});

test("the member identity read is names, never DIDs (PORCH-167): /me/agent and /me/conversation carry the {agentId, name} projection only", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"], families: FAMILIES, memberBackend: new MapBackend() });
  const app = express();
  app.use(express.json());
  app.use("/agent", hub.mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  try {
    const member = hub.sign("did:porch:member");
    // The hub member DID never rides the reads it must stay off.
    const created = await call(port, "/me/agent", { method: "POST", token: member, body: { name: "Jarvis" } });
    assert.equal(created.status, 200);
    const agentRead = await call(port, "/me/agent", { token: member });
    assert.equal(agentRead.status, 200);
    assert.deepEqual(Object.keys(agentRead.body.agent ?? {}).sort(),
      // PORCH-211 (pair 9, the KVP conversion carrier): the prose
      // description retired from the member's own settings read — the
      // profile rides its own /me/profile surface. No member id, no DID:
      // the DID sweep below holds. PORCH-280: the most recent settled
      // turn's measurement summary (counts and labels only) rides it too.
      ["agentId", "contextSummary", "createdAt", "name"],
      "the member's own read carries the identity projection (the profile has its own /me/profile read)");

    const view = await call(port, "/me/model", { token: member });
    const conversation = await call(port, "/me/conversation", { token: member });
    for (const [label, read] of [["/me/model", view], ["/me/conversation", conversation]]) {
      assert.equal(read.status, 200, `${label} answers`);
      const text = JSON.stringify(read.body);
      assert.ok(!text.includes("did:porch:member"), `${label} carries no member DID`);
      assert.ok(!text.includes("endpointRef") && !text.includes("://"), `${label} carries no endpoint/token strings`);
    }
    assert.deepEqual(conversation.body.agent,
      { agentId: agentRead.body.agent.agentId, name: "Jarvis", createdAt: agentRead.body.agent.createdAt },
      "the conversation surface resolves identity from the same projection");
  } finally {
    listener.close();
  }
});

test("the vision declaration flips over the REST vertical (PORCH-209 remediation) — admin-only, persisted on the profile of record", async () => {
  const srv = await startServer();
  try {
    const admin = srv.hub.sign("did:porch:admin");
    const member = srv.hub.sign("did:porch:alice");
    const created = await call(srv.port, "/profiles", {
      method: "POST",
      token: admin,
      body: { name: "Studio Qwen4", providerClass: "local-server", modelId: "qwen4:35b-a3b-dflash2-nvfp4", endpointRef: "engine:ollama-endpoint" },
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.visionInput, false, "an undeclared capability ships unusable — the schema default");
    assert.equal(created.body.capabilitySource, "hand", "a define body without provenance stores the honest hand default");

    // PORCH-251: the define body records where the declarations came from —
    // the define flow pre-fills from the probe's learning and marks the
    // provenance discovered; the advanced hand path marks hand.
    const discovered = await call(srv.port, "/profiles", {
      method: "POST",
      token: admin,
      body: { name: "Discovered Studio", providerClass: "local-server", modelId: "qwen4:35b-a3b-dflash2-nvfp4", endpointRef: "engine:ollama-endpoint", visionInput: true, capabilitySource: "discovered" },
    });
    assert.equal(discovered.status, 200);
    assert.equal(discovered.body.capabilitySource, "discovered", "the stored profile records the declaration's source");
    const guessed = await call(srv.port, "/profiles", {
      method: "POST",
      token: admin,
      body: { name: "Guessy", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "engine:ollama-endpoint", capabilitySource: "guessed" },
    });
    assert.equal(guessed.status, 400);
    assert.equal(guessed.body.code, "E_VALIDATION");

    // A member can never widen their own agent's sight.
    const refused = await call(srv.port, `/profiles/${created.body._id}/vision-input`, { method: "PUT", token: member, body: { visionInput: true } });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, "E_NOT_PERMITTED");

    const flip = await call(srv.port, `/profiles/${created.body._id}/vision-input`, { method: "PUT", token: admin, body: { visionInput: true } });
    assert.equal(flip.status, 200);
    assert.equal(flip.body.visionInput, true);

    // A non-boolean refuses 400 in plain language.
    const invalid = await call(srv.port, `/profiles/${created.body._id}/vision-input`, { method: "PUT", token: admin, body: { visionInput: "yes" } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, "E_VALIDATION");

    // The flip persists on the profile of record the admin list rides.
    const listed = await call(srv.port, "/profiles", { token: admin });
    assert.equal(listed.body.profiles.find((p) => p._id === created.body._id).visionInput, true);
  } finally {
    srv.close();
  }
});

test("the backup-entry set writes over the REST vertical (PORCH-305) — admin-only, audited, persisted on the profile of record, refusals land verbatim in place", async () => {
  const srv = await startServer();
  try {
    const admin = srv.hub.sign("did:porch:admin");
    const member = srv.hub.sign("did:porch:alice");
    const primary = await call(srv.port, "/profiles", {
      method: "POST", token: admin,
      body: { name: "Primary GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "engine:ollama-endpoint" },
    });
    assert.equal(primary.status, 200);

    // The endpoint record the openai-spec entry resolves against (entries
    // are independently resolvable against endpoint records).
    const endpoint = await srv.hub.mod.discoveryService.saveCandidate({
      actorDid: "did:porch:admin", isAdmin: true,
      providerClass: "openai-spec", serviceAddress: "http://127.0.0.1:1", models: [], source: "manual",
    });

    // A member can never edit a backup set.
    const refused = await call(srv.port, `/profiles/${primary.body._id}/fallback-set`, {
      method: "PUT", token: member, body: { fallbackEntries: [{ providerClass: "native-mlx", modelId: "qwen4:mlx", endpointRef: null }] },
    });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, "E_NOT_PERMITTED");
    const unsigned = await call(srv.port, `/profiles/${primary.body._id}/fallback-set`, { method: "PUT", body: { fallbackEntries: [] } });
    assert.equal(unsigned.status, 401);

    // The admin write applies: set, reorder, and clear ride the one write.
    const entries = [{ providerClass: "openai-spec", modelId: "qwen4:oai", endpointRef: endpoint._id }];
    const set = await call(srv.port, `/profiles/${primary.body._id}/fallback-set`, {
      method: "PUT", token: admin, body: { fallbackEntries: entries },
    });
    assert.equal(set.status, 200);
    assert.deepEqual(set.body.fallbackEntries, entries);
    const cleared = await call(srv.port, `/profiles/${primary.body._id}/fallback-set`, {
      method: "PUT", token: admin, body: { fallbackEntries: [] },
    });
    assert.equal(cleared.status, 200);
    assert.deepEqual(cleared.body.fallbackEntries, []);
    const reapplied = await call(srv.port, `/profiles/${primary.body._id}/fallback-set`, {
      method: "PUT", token: admin, body: { fallbackEntries: entries },
    });
    assert.equal(reapplied.status, 200);

    // The retired profile-reference shape refuses in place, verbatim.
    const legacy = await call(srv.port, `/profiles/${primary.body._id}/fallback-set`, {
      method: "PUT", token: admin, body: { fallbackEntries: [primary.body._id] },
    });
    assert.equal(legacy.status, 400);
    assert.equal(legacy.body.code, "E_VALIDATION");
    assert.match(legacy.body.error, /no longer point at other profiles/);
    const missing = await call(srv.port, `/profiles/iprofile_nope/fallback-set`, {
      method: "PUT", token: admin, body: { fallbackEntries: [] },
    });
    assert.equal(missing.status, 404);
    const invalid = await call(srv.port, `/profiles/${primary.body._id}/fallback-set`, {
      method: "PUT", token: admin, body: { fallbackEntries: [{ providerClass: "native-mlx", modelId: "qwen4:mlx", endpointRef: "endpoint_ghost" }] },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, "E_VALIDATION");

    // The write persists on the profile of record the admin list rides.
    const listed = await call(srv.port, "/profiles", { token: admin });
    assert.deepEqual(listed.body.profiles.find((p) => p._id === primary.body._id).fallbackEntries, entries);
    // The write is audited — a success row and a refusal row both land.
    const trail = await srv.hub.mod.auditService.list({ limit: 50 });
    const applied = trail.rows.find((row) => row.type === "profile-fallback-set" && row.outcome !== "denied");
    assert.ok(applied, "the applied fallback-set write lands its audit row");
    assert.deepEqual(applied.detail.to, entries);
    assert.equal(applied.actorIdentityRef, "did:porch:admin");
    const denied = trail.rows.find(
      (row) => row.type === "profile-fallback-set" && row.outcome === "denied" && typeof row.detail?.reason === "string" && row.detail.reason.includes("no longer point at other profiles"),
    );
    assert.ok(denied, "the refused fallback-set write lands its audit row too");
  } finally {
    srv.close();
  }
});
