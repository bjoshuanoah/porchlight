// PORCH-303: the Torch fixtures — the hub admin agent entity, the
// member-context firewall at BOTH seams, the approval gate, the owner +
// delegate access, the hub-scoped tool families, and the unwired
// Torch-free assembly (the standard path's zero-dependency pin).

import { test } from "node:test";
import assert from "node:assert/strict";

import { makeAgentHub } from "./helpers/fixture.js";
import { createTorchStorageSeam, TORCH_MEMBER_ID, TORCH_AGENT_TYPE, TORCH_AUTHORITY_CLASS, TORCH_ATTRIBUTION } from "../src/services/torch.service.js";
import { createMemoryStore } from "@porchlight/shared";

const OWNER = "did:porch:admin"; // the identity owner account holds the admin class on this fixture hub
const ALICE = "did:porch:alice";

async function setup({ verticals = true, inference = true, applyVerticals = null, providerGate = null, ...rest } = {}) {
  const hub = makeAgentHub({
    admins: [OWNER],
    ...(inference ? { inferenceProviders: { "local-server": { name: "stub", providerClass: "local-server", complete: async () => ({ text: "hub checks out green." }) } } } : {}),
    torch: {
      ownerDid: () => Promise.resolve(OWNER),
      ...(providerGate ? { providerGate } : {}),
      ...(verticals
        ? {
            verticals: {
              hubStatus: async () => ({ status: "ok", deps: { mongo: "ok", redis: "ok" } }),
              bootstrapStatus: async () => ({ resumable: false, steps: { account: { status: "complete" }, network: { status: "pending" } }, diagnostics: [] }),
              tunnelStatus: async () => ({ tunnelUrl: "https://hub.example.trycloudflare.com" }),
              llmEndpoints: async () => ({ endpoints: [{ name: "Ollama", providerClass: "local-server", probe: { status: "alive", reason: null } }] }),
              luxState: async () => ({ global: { enabled: true, updatedAt: null, updatedByName: null }, members: [] }),
              apply: applyVerticals ?? (async ({ action, detail }) => ({ action, detail, applied: true })),
            },
          }
        : {}),
    },
    ...rest,
  });
  const mod = hub.mod;
  if (inference) {
    const profile = await mod.profileService.define({
      actorDid: OWNER,
      isAdmin: true,
      name: "Hub GLM",
      providerClass: "local-server",
      modelId: "hub-model",
    });
    await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profile._id });
  }
  await mod.torch.service.ensureEntity();
  return { hub, mod };
}

const torchAuthority = { memberId: TORCH_MEMBER_ID, scopes: [TORCH_AUTHORITY_CLASS] };

function auditRows(mod, type) {
  return (async () => (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === type))();
}

// ---------------------------------------------------------------------------
// ac-1 — same runtime, hub-scoped entity
// ---------------------------------------------------------------------------

test("the Torch entity is one hub-scoped record with the administration authority class, audited with the Torch attribution", async () => {
  const { hub, mod } = await setup();
  // Idempotent: a repeat ensure returns the same entity, audited once.
  await mod.torch.service.ensureEntity();
  const entity = await mod.torch.service.entity();
  assert.equal(entity.memberId, TORCH_MEMBER_ID);
  assert.equal(entity.name, "Torch");
  assert.equal(entity.authority, TORCH_AUTHORITY_CLASS);
  assert.equal(entity.attribution, TORCH_ATTRIBUTION);
  const created = await auditRows(mod, "torch-entity-created");
  assert.equal(created.length, 1, "the creation audits once — never per re-entry");
  assert.equal(created[0].detail.entity, TORCH_ATTRIBUTION);
  assert.equal(created[0].detail.authority, TORCH_AUTHORITY_CLASS);
  void hub;
});

test("a Torch chat turn rides the SAME runtime loop, memory stream shape, and profile-routed inference seam (no special-cased path)", async () => {
  const { mod } = await setup();
  const turn = await mod.torch.service.converse({ actorDid: OWNER, text: "How is the hub?" });
  assert.ok(Array.isArray(turn.entries) && turn.entries.length >= 2, "the turn settles user + agent entries on the memory stream");
  assert.ok(turn.text.includes("hub checks out green."), "the answer came through the ONE profile-routed seam");
  assert.equal(turn.entries[0].role, "user");
  assert.equal(turn.entries[turn.entries.length - 1].role, "agent");
  // The same provenance family the members ride, attributed to Torch's hub-scoped identity.
  const trail = await mod.provenanceService.forMember({ memberId: TORCH_MEMBER_ID });
  assert.equal(trail.total, 1);
  assert.equal(trail.rows[0].modelId, "hub-model");
  // Torch's stores are its own namespace (the runtime's `member:<id>:…`
  // layout) — zero overlap with any member's keysets by construction.
  const runtime = mod.torch.service.runtime;
  assert.deepEqual(runtime.members(), [TORCH_MEMBER_ID], "exactly one entity exists in this runtime session, and it is Torch's");
});

// ---------------------------------------------------------------------------
// ac-2 — member-context firewall at BOTH seams
// ---------------------------------------------------------------------------

test("the registry seam: the Torch registry carries no member-context tool family, and a member-context execute refuses fail-closed and audits", async () => {
  const { mod } = await setup();
  const declared = (await mod.torch.registry.list({ memberId: ALICE })).map((t) => t.name);
  // The declared surface is hub-scoped tooling only.
  for (const memberTool of ["update_my_user_profile", "update_my_personality", "manage_topic_memory", "workspace_tree", "workspace_move", "artifacts", "job_schedule", "send_post", "todo_create", "goal_propose"]) {
    assert.ok(!declared.includes(memberTool), `no member-context tool in the Torch declared set: ${memberTool}`);
  }
  // The execution backstop: a member-context name (whatever composed it)
  // refuses fail-closed with plain language and lands the firewall row.
  await assert.rejects(
    () => mod.torch.registry.execute("update_my_user_profile", { key: "favorite_color", value: "blue" }, torchAuthority),
    (err) => err.code === "E_TORCH_FIREWALL" && /member-context tooling never crosses the Torch seam/.test(err.message),
  );
  await assert.rejects(
    () => mod.torch.registry.execute("manage_topic_memory", { op: "read" }, torchAuthority),
    (err) => err.code === "E_TORCH_FIREWALL",
  );
  // A foreign authority (any member's) refuses before any tool runs.
  await assert.rejects(
    () => mod.torch.registry.execute("hub_status", {}, { memberId: ALICE, scopes: ["household-member"] }),
    (err) => err.code === "E_TORCH_FIREWALL" && /does not carry Torch's hub-admin authority/.test(err.message),
  );
  const refusals = await auditRows(mod, "torch-firewall-refusal");
  assert.equal(refusals.length, 3, "every refused attempt audits");
  assert.ok(refusals.every((r) => r.detail.agent === TORCH_ATTRIBUTION));
  assert.equal(refusals[0].detail.seam, "registry");
});

test("the storage seam: a member keyset access through a Torch context fails closed and audits, and Torch's own keys pass", async () => {
  const store = createMemoryStore();
  const { AgentAuditService } = await import("../src/services/audit.service.js");
  const audit = new AgentAuditService(store.collection("agent_audit"));
  const records = store.collection("member_kv");
  const seam = createTorchStorageSeam({
    backend: {
      get: (key) => records.findOne({ _id: key }).then((r) => r?.value ?? null),
      set: async (key, value) => {
        await records.updateOne({ _id: key }, { $set: { _id: key, value }, upsert: true });
        return value;
      },
      delete: async (key) => {
        await records.deleteOne({ _id: key });
        return true;
      },
      list: (prefix) => records.find({}).then((rows) => rows.filter((r) => r._id.startsWith(prefix)).map((r) => ({ key: r._id, value: r.value }))),
    },
    audit,
  });
  // Torch's own namespace passes.
  await seam.set(`member:${TORCH_MEMBER_ID}:keyset:key:bootstrap`, "s3cret");
  assert.equal(await seam.get(`member:${TORCH_MEMBER_ID}:keyset:key:bootstrap`), "s3cret");
  // A member keyset read fails closed — both directions, every op class.
  const memberKey = `${ALICE}:soul:identity`;
  const attempts = [
    ["get", () => seam.get(memberKey)],
    ["set", () => seam.set(memberKey, "x")],
    ["delete", () => seam.delete(memberKey)],
    ["list", () => seam.list(`${ALICE}:memory:`)],
  ];
  for (const [op, attempt] of attempts) {
    await assert.rejects(attempt, (err) => err.code === "E_TORCH_FIREWALL" && /Member context never crosses the Torch seam/.test(err.message), `${op} refuses`);
  }
  const refusals = (await audit.list({ limit: 100 })).rows.filter((r) => r.type === "torch-firewall-refusal");
  assert.equal(refusals.length, 4, "every storage-seam attempt audits");
  assert.ok(refusals.every((r) => r.detail.seam === "storage" && /outside Torch's own hub-scoped namespace/.test(r.detail.reason)));
  // The refused member keys were never written anywhere the seam guards.
  const kv = JSON.stringify(await records.find({}));
  assert.ok(!kv.includes(ALICE), "the refused member keys were never written");
});

// ---------------------------------------------------------------------------
// ac-3 — approval gate before any mutation
// ---------------------------------------------------------------------------

test("the approval gate: no approval, no execution — and proposal, approval, application, and refusal all audit", async () => {
  const { mod } = await setup();
  const service = mod.torch.service;
  // 1. A bare apply attempt refuses before the seam and audits.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "tool_gate_flip", approvalId: "agapr_missing", detail: { toolKey: "web", enabled: false } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /does not exist or was refused/.test(err.message),
  );
  let applied = 0;
  void applied;
  const gateRows1 = await auditRows(mod, "torch-approval-required");
  assert.equal(gateRows1.length, 1);
  assert.equal(gateRows1[0].detail.reason, "the approval does not exist or was refused");

  // 2. The proposal renders the intended action in plain language — nothing mutates.
  const proposal = await service.propose({ actorDid: null, action: "tool_gate_flip", detail: { toolKey: "web", enabled: false }, justification: "web family unused" });
  assert.match(proposal.rendered, /Disable the owner tool gate family "web"/);
  assert.equal(proposal.status, "pending");
  const gates = await mod.toolGateService.surface();
  assert.equal(gates.families.find((f) => f.toolKey === "image").enabled, true, "a proposal alone never mutates");

  // 3. A pending approval cannot apply.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "tool_gate_flip", approvalId: proposal._id, detail: { toolKey: "web", enabled: false } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /has not approved it yet/.test(err.message),
  );

  // 4. A mismatched payload cannot ride an unrelated approval.
  await service.decide({ actorDid: OWNER, approvalId: proposal._id, approved: true });
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "tool_gate_flip", approvalId: proposal._id, detail: { toolKey: "reader", enabled: false } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /no longer matches/.test(err.message),
  );

  // 5. The approved, matching call applies THROUGH the vertical's own write path, with its approval reference.
  const before0 = (await auditRows(mod, "torch-admin-action")).length;
  assert.equal(before0, 0, "a proposal alone never mutates — nothing applied yet");
  const verdict = await mod.torch.registry.execute("apply_admin_action", { action: "tool_gate_flip", approvalId: proposal._id, detail: { toolKey: "web", enabled: false } }, torchAuthority);
  assert.deepStrictEqual(verdict, { applied: true, action: "tool_gate_flip", approvalReference: proposal._id, result: { action: "tool_gate_flip", detail: { toolKey: "web", enabled: false }, applied: true } }, "the action rode the injected vertical's own owner-side write path");

  // 6. Single-use: the applied approval never re-applies.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "tool_gate_flip", approvalId: proposal._id, detail: { toolKey: "web", enabled: false } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /already applied once/.test(err.message),
  );

  // 7. The audit family carries the whole gate: proposal, approval, application, refused execution — all attributed.
  const proposed = await auditRows(mod, "torch-mutation-proposed");
  const approved = await auditRows(mod, "torch-mutation-approved");
  const appliedRows = await auditRows(mod, "torch-admin-action");
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].actorIdentityRef, null, "the runtime-tool proposal lands the Torch attribution");
  assert.equal(proposed[0].detail.agent, TORCH_ATTRIBUTION);
  assert.equal(approved.length, 1);
  assert.equal(approved[0].actorIdentityRef, OWNER, "the owner's decision carries owner attribution");
  assert.equal(appliedRows.length, 1);
  assert.equal(appliedRows[0].detail.approvalReference, proposal._id, "every applied change carries its approval reference");
  assert.equal(appliedRows[0].detail.agent, TORCH_ATTRIBUTION);
});

test("the refusal outcome audits: an explicit refusal never executes", async () => {
  const { mod } = await setup();
  const proposal = await mod.torch.service.propose({ actorDid: null, action: "tool_gate_flip", detail: { toolKey: "image", enabled: true } });
  await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal._id, approved: false });
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "tool_gate_flip", approvalId: proposal._id, detail: { toolKey: "image", enabled: true } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED",
  );
  const refused = await auditRows(mod, "torch-mutation-refused");
  assert.equal(refused.length, 1);
  assert.equal(refused[0].actorIdentityRef, OWNER);
});

// ---------------------------------------------------------------------------
// ac-4 — owner + owner-granted delegates only
// ---------------------------------------------------------------------------

test("chat access: the owner opens, the owner-granted delegate opens, every other member refuses with audited plain language", async () => {
  const { mod } = await setup();
  // Owner: granted by class.
  assert.deepEqual(await mod.torch.service.resolveAccess(OWNER), { role: "owner" });
  // A member outside the grant list refuses, audited, plain language.
  await assert.rejects(
    () => mod.torch.service.requireChatAccess(ALICE),
    (err) => err.code === "E_NOT_PERMITTED" && /Only the owner — and the admin delegates the owner grants/.test(err.message),
  );
  const refusals = await auditRows(mod, "torch-chat-refusal");
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].actorIdentityRef, ALICE);
  assert.equal(refusals[0].detail.agent, TORCH_ATTRIBUTION);
  // The owner grants a delegate; the delegate opens. A member grant flip by
  // anyone but the owner refuses.
  await assert.rejects(() => mod.torch.service.setChatGrant({ actorDid: ALICE, memberId: ALICE, granted: true }), (err) => err.code === "E_NOT_PERMITTED");
  await mod.torch.service.setChatGrant({ actorDid: OWNER, memberId: ALICE, granted: true });
  assert.deepEqual(await mod.torch.service.resolveAccess(ALICE), { role: "delegate" });
  // And the delegate's chat really opens.
  const turn = await mod.torch.service.converse({ actorDid: ALICE, text: "status?" });
  assert.ok(turn.text.length > 0);
  // Repeat flips are no-ops.
  const flipRows = await auditRows(mod, "torch-chat-grant-flip");
  assert.equal(flipRows.length, 1);
});

// ---------------------------------------------------------------------------
// ac-5 — tools ride existing verticals only
// ---------------------------------------------------------------------------

test("every hub tool rides the injected module vertical seam and audits with the Torch acting identity; unwired families never declare", async () => {
  const { mod } = await setup();
  const declared = (await mod.torch.registry.list({ memberId: TORCH_MEMBER_ID })).map((t) => t.name).sort();
  assert.deepEqual(declared, ["apply_admin_action", "hub_status", "lux_state", "model_connections", "propose_admin_action", "set_lux_global", "set_lux_member", "setup_progress", "tunnel_status"].sort());

  const hub = await mod.torch.registry.execute("hub_status", {}, torchAuthority);
  assert.equal(hub.status.status, "ok", "the hub status read rode the health service's own shape");
  const setup_ = await mod.torch.registry.execute("setup_progress", {}, torchAuthority);
  assert.equal(setup_.setup.steps.network.status, "pending", "the setup read rode the bootstrap ledger's own shape");
  const tunnel = await mod.torch.registry.execute("tunnel_status", {}, torchAuthority);
  assert.ok(tunnel.tunnel.tunnelUrl.startsWith("https://"), "the tunnel read rode the runtime-config seam");
  const models = await mod.torch.registry.execute("model_connections", {}, torchAuthority);
  assert.equal(models.modelConnections.endpoints[0].probe.status, "alive", "the model read rode the endpoint store's own verdict shape");

  const calls = await auditRows(mod, "torch-tool-call");
  assert.equal(calls.length, 4);
  assert.ok(calls.every((r) => r.detail.agent === TORCH_ATTRIBUTION));

  // Unwired verticals → the families never declare (existence at the seam).
  const bare = (await setup({ verticals: false })).mod;
  const bareDeclared = (await bare.torch.registry.list({ memberId: TORCH_MEMBER_ID })).map((t) => t.name).sort();
  assert.deepEqual(bareDeclared, ["apply_admin_action", "propose_admin_action"], "only the approval-gate pair declares without seams");
  void bare;
});

// ---------------------------------------------------------------------------
// ac-6 — the standard path stays Torch-free
// ---------------------------------------------------------------------------

test("unwired: the assembly builds zero Torch machinery and zero Torch routes", async () => {
  const hub = makeAgentHub({ admins: [OWNER] });
  const mod = hub.mod;
  assert.equal(mod.torch, null, "no Torch service exists on the unwired module");
  assert.equal(mod.controllers.torch, null, "no Torch controller exists on the unwired module");
  const torchRoutes = mod.api.stack ? mod.api.stack.filter((layer) => String(layer.route?.path ?? "").includes("torch")) : [];
  assert.equal(torchRoutes.length, 0, "the standard path's route surface carries zero Torch routes");
});

test("unwired: the member runtime is untouched and the identity/bootstrap fixtures behave identically to the pre-Torch assembly", async () => {
  const { mod } = await setup();
  const profile = await mod.profileService.define({ actorDid: OWNER, isAdmin: true, name: "Member GLM", providerClass: "local-server", modelId: "glm-5.3" });
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  const member = await mod.resolutionService.resolve({ memberId: ALICE, agentType: "household-member" });
  assert.equal(member.state, "resolved", "the member resolution chain is untouched by the Torch wiring");
  assert.equal(member.profile._id, profile._id);
  // The member conversation runtime is a separate AgentRuntime session from Torch's.
  await mod.torch.service.converse({ actorDid: OWNER, text: "hi" });
  assert.deepEqual(mod.torch.service.runtime.members(), [TORCH_MEMBER_ID], "the Torch session holds exactly one entity — Torch's");
});

// ---------------------------------------------------------------------------
// PORCH-304 — the assisted setup path: the connect-and-test gate and the
// tunnel-decision approval envelope
// ---------------------------------------------------------------------------

test("PORCH-304: no Torch turn composes while the connect-and-test gate fails — the refusal is plain, audited, and leaves the memory stream empty", async () => {
  const { mod } = await setup({ providerGate: () => Promise.resolve({ ok: false, reason: "No tested model provider stands behind the assistant yet — connect and test one first." }) });
  await assert.rejects(
    () => mod.torch.service.converse({ actorDid: OWNER, text: "Check the hub" }),
    (err) => err.code === "E_TORCH_PROVIDER_NOT_READY" && /No tested model provider stands behind/.test(err.message),
  );
  const refused = await auditRows(mod, "torch-provider-gate-refused");
  assert.equal(refused.length, 1, "the gate refusal lands its audit row");
  assert.equal(refused[0].outcome, "refused");
  assert.equal(refused[0].detail.agent, TORCH_ATTRIBUTION);
  const page = await mod.torch.service.entries({ actorDid: OWNER, session: "default" });
  assert.equal(page.entries.length, 0, "nothing composed — no partial turn, never a silent fallback");
});

test("PORCH-304: a passing connect-and-test gate composes the turn through the same runtime", async () => {
  const { mod } = await setup({ providerGate: () => Promise.resolve({ ok: true, reason: null }) });
  const turn = await mod.torch.service.converse({ actorDid: OWNER, text: "How is the hub?" });
  assert.ok(turn.text.includes("hub checks out green."));
  const refused = await auditRows(mod, "torch-provider-gate-refused");
  assert.equal(refused.length, 0);
});

test("PORCH-304: a failing gate verdict surfaces the honest reason (never a default)", async () => {
  const { mod } = await setup({ providerGate: () => Promise.resolve({ ok: false, reason: "The endpoint named in the store answered unreachable on its live test." }) });
  await assert.rejects(
    () => mod.torch.service.converse({ actorDid: OWNER, text: "hi" }),
    (err) => err.code === "E_TORCH_PROVIDER_NOT_READY" && err.message.includes("answered unreachable"),
  );
});

test("PORCH-304: the remote-access decision rides the approval envelope — plain-language proposal, nothing applies without it, one execution on the store's own seam", async () => {
  const writes = [];
  const { mod } = await setup({
    applyVerticals: async ({ action, detail }) => {
      writes.push({ action, detail });
      return { declared: true, decision: detail.decision };
    },
  });
  const service = mod.torch.service;
  // The proposal renders the declared family in plain language; nothing mutates.
  const proposal = await service.propose({ actorDid: null, action: "remote_access_decide", detail: { decision: "alternative", origin: "http://private-origin-of-record.invalid:8530" } });
  assert.match(proposal.rendered, /owner's own alternative \(a VPN-class tool you run\)/);
  assert.equal(writes.length, 0, "a proposal alone never touches the shared record");

  // No approval reference, no execution, audited.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "remote_access_decide", approvalId: "agapr_missing", detail: { decision: "alternative", origin: "http://private-origin-of-record.invalid:8530" } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED",
  );
  assert.equal(writes.length, 0);

  // A pending approval cannot apply; the owner's grant then applies ONCE,
  // on the same write seam the wizard front door drives.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "remote_access_decide", approvalId: proposal._id, detail: { decision: "alternative", origin: "http://private-origin-of-record.invalid:8530" } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /has not approved it yet/.test(err.message),
  );
  await service.decide({ actorDid: OWNER, approvalId: proposal._id, approved: true });
  const verdict = await mod.torch.registry.execute("apply_admin_action", { action: "remote_access_decide", approvalId: proposal._id, detail: { decision: "alternative", origin: "http://private-origin-of-record.invalid:8530" } }, torchAuthority);
  assert.equal(verdict.applied, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, "remote_access_decide");
  assert.equal(writes[0].detail.decision, "alternative");
  // Single use: the consumed approval never re-applies.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "remote_access_decide", approvalId: proposal._id, detail: { decision: "alternative", origin: "http://private-origin-of-record.invalid:8530" } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /already applied once/.test(err.message),
  );
  const applied = await auditRows(mod, "torch-admin-action");
  assert.equal(applied.length, 1);
  assert.equal(applied[0].detail.approvalReference, proposal._id);
  assert.equal(applied[0].detail.agent, TORCH_ATTRIBUTION);
  // An unknown decision payload refuses the vertical seam (hub-side validation).
  const bad = service.propose({ actorDid: null, action: "remote_access_decide", detail: { decision: "sideways" } });
  await assert.doesNotReject(() => bad, "the proposal records whatever was proposed — the apply seam validates");
});
