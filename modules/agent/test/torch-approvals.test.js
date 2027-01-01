// PORCH-330: the approval control's server seams — the decision write
// rides the ONE approval the apply seam evaluates (the gate's own
// ledger; no second store), the decision and its consumed mark re-render
// live on the existing event channel (the conversation fan-out family,
// no polling), text alone never satisfies the gate, refused applies stay
// pending and consume nothing, and the access model + member-context
// firewall carry unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";

import { makeAgentHub } from "./helpers/fixture.js";
import { TORCH_MEMBER_ID, TORCH_AGENT_TYPE } from "../src/services/torch.service.js";

const OWNER = "did:porch:admin";
const DELEGATE = "did:porch:dele";
const ALICE = "did:porch:alice";

async function setup({ applyVerticals = null } = {}) {
  const fanned = [];
  const hub = makeAgentHub({
    admins: [OWNER],
    inferenceProviders: { "local-server": { name: "stub", providerClass: "local-server", complete: async () => ({ text: "hub checks out green." }) } },
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === OWNER ? "Hub Owner" : did === DELEGATE ? "Delegated Admin" : null })),
    torch: {
      ownerDid: () => Promise.resolve(OWNER),
      emit: (did, envelope) => fanned.push({ did, envelope }),
      verticals: {
        hubStatus: async () => ({ status: "ok", deps: { mongo: "ok", redis: "ok" } }),
        bootstrapStatus: async () => ({ resumable: false, steps: { account: { status: "complete" } }, diagnostics: [] }),
        tunnelStatus: async () => ({ tunnelUrl: "https://hub.example.trycloudflare.com" }),
        llmEndpoints: async () => ({ endpoints: [] }),
        apply: applyVerticals ?? (async ({ action, detail }) => ({ action, detail, applied: true })),
      },
    },
  });
  const mod = hub.mod;
  const profile = await mod.profileService.define({
    actorDid: OWNER,
    isAdmin: true,
    name: "Hub GLM",
    providerClass: "local-server",
    modelId: "hub-model",
  });
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profile._id });
  await mod.torch.service.ensureEntity();
  await mod.torch.service.setChatGrant({ actorDid: OWNER, memberId: DELEGATE, granted: true });
  return { hub, mod, fanned };
}

const torchAuthority = { memberId: TORCH_MEMBER_ID, scopes: ["hub-admin"] };

function auditRows(mod, type) {
  return (async () => (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === type))();
}

// ---------------------------------------------------------------------------
// ac-2 — the decision writes the gate's own ledger and the change executes
// exactly once through the shipped seam
// ---------------------------------------------------------------------------

test("the approve click writes the audited decision on the gate's ledger, and the decision executes the change exactly once through the gate's own seam carrying its approval reference", async () => {
  const { mod, fanned } = await setup();
  const proposal = await mod.torch.service.propose({
    actorDid: null,
    action: "tool_gate_flip",
    detail: { toolKey: "web", enabled: false },
    justification: "the web family is unused here",
  });
  assert.equal(proposal.status, "pending");

  // The decision write (the Approve row's PUT seam): owner-attributed on
  // the ledger the apply seam evaluates. PORCH-341: the same decision
  // immediately consumed the approval (the returned row is the ledger's
  // post-apply state — the decision carries in the audit trail below).
  const decided = await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal._id, approved: true });
  assert.equal(decided.status, "consumed");
  const rows = (await mod.auditService.list({ limit: 500 })).rows;
  const decisionRows = rows.filter((r) => r.type === "torch-approval-decision");
  assert.equal(decisionRows.length, 1, "the decision lands its own audited row of record");
  assert.equal(decisionRows[0].actorIdentityRef, OWNER);
  assert.equal(decisionRows[0].detail.approvalId, proposal._id);
  assert.equal(decisionRows[0].detail.approved, true);
  assert.equal(decisionRows[0].detail.actor, "Hub Owner", "the actor's resolved name rides the audit row — never a bare DID as the name");
  assert.equal(decisionRows[0].detail.agent, "Torch (hub admin)", "the decision row carries the agent attribution");

  // PORCH-341: the approved decision executed the change IMMEDIATELY
  // through the gate's own seam — the same registry apply machinery
  // carrying its approval reference (once-only consumption inside the
  // decision, before any agent turn rides it).
  const appliedRows = rows.filter((r) => r.type === "torch-admin-action");
  assert.equal(appliedRows.length, 1, "the approved decision applied the change exactly once through the shipped apply seam");
  assert.equal(appliedRows[0].detail.approvalReference, proposal._id, "the applied change carries its approval reference");
  assert.equal(appliedRows[0].detail.agent, "Torch (hub admin)");
  const consumed = fanned.filter((f) => f.envelope?.approval?.id === proposal._id && f.envelope.approval.status === "consumed");
  assert.ok(consumed.length >= 1, "the consumed mark re-renders live on the event channel");
  const ledgerRows = await mod.torch.service.listApprovals({ actorDid: OWNER });
  assert.equal(ledgerRows.find((r) => r._id === proposal._id).status, "consumed", "the decision's immediate apply consumed the approval exactly once");
  // Single-use: a replayed apply refuses and consumes nothing further.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "tool_gate_flip", approvalId: proposal._id, detail: { toolKey: "web", enabled: false } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /already applied once/.test(err.message),
  );
});

test("the decision re-renders live on the event channel to every chat-access principal — no polling — and the envelope carries no DID, key, token, or URL", async () => {
  const { mod, fanned } = await setup();
  const proposal = await mod.torch.service.propose({ actorDid: null, action: "torch_chat_grant_flip", detail: { memberId: ALICE, granted: true } });
  const before = fanned.length;
  await mod.torch.service.decide({ actorDid: DELEGATE, approvalId: proposal._id, approved: false });
  const fan = fanned.slice(before).filter((f) => f.envelope?.approval?.id === proposal._id);
  const recipients = fan.map((f) => f.did).sort();
  assert.deepEqual(recipients, [OWNER, DELEGATE], "the owner and the granted delegate receive the live re-render");
  assert.ok(!recipients.includes(ALICE), "an ungranted principal never receives anything");
  const first = fan[0].envelope;
  assert.equal(first.type, "conversation.approval");
  assert.equal(first.approval.status, "refused");
  assert.equal(first.approval.decidedBy, "Delegated Admin", "the decision's actor composes as the resolved name");
  const payload = JSON.stringify(first.approval);
  assert.doesNotMatch(payload, /did:/, "a DID string never rides the approval payload");
  assert.doesNotMatch(payload, /sk-[a-zA-Z0-9]|bearer\s/i, "no key or token shape rides the payload");
  assert.doesNotMatch(payload, /https?:\/\//, "no URL rides the payload");
  // Refused proposals never execute afterward — the ledger carries the
  // decision the apply seam refuses on (the shipped fail-closed shape).
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "torch_chat_grant_flip", approvalId: proposal._id, detail: { memberId: ALICE, granted: true } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED",
  );
  const gateRows = await auditRows(mod, "torch-approval-required");
  assert.equal(gateRows.length, 1);
  assert.match(gateRows[0].detail.reason, /does not exist or was refused/);
});

test("an already-decided proposal never re-decides and an unknown id refuses plainly", async () => {
  const { mod } = await setup();
  const proposal = await mod.torch.service.propose({ actorDid: null, action: "tool_gate_flip", detail: { toolKey: "image", enabled: true } });
  await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal._id, approved: true });
  await assert.rejects(
    () => mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal._id, approved: true }),
    (err) => err.code === "E_VALIDATION" && /already decided/.test(err.message),
  );
  await assert.rejects(
    () => mod.torch.service.decide({ actorDid: OWNER, approvalId: "agapr_missing", approved: true }),
    (err) => err.code === "E_NOT_FOUND",
  );
});

// ---------------------------------------------------------------------------
// ac-3 — text alone never satisfies the gate; a refused apply stays pending
// ---------------------------------------------------------------------------

test("a typed approval never writes a decision and the gate refuses the apply — the pinned prose-approval regression", async () => {
  const { mod } = await setup();
  const proposal = await mod.torch.service.propose({
    actorDid: null,
    action: "tool_gate_flip",
    detail: { toolKey: "web", enabled: false },
  });
  // The owner types the prose approval INTO the conversation itself.
  const turn = await mod.torch.service.converse({ actorDid: OWNER, text: `I approve ${proposal._id} — go ahead and apply it.` });
  assert.ok(turn.text.includes("hub checks out green."), "the settled turn rides the runtime as shipped");
  // The ledger the gate evaluates: still pending — prose never wrote a
  // decision (the decision write family is the Approve row's write, never
  // text).
  const ledger = await mod.torch.service.listApprovals({ actorDid: OWNER });
  const row = ledger.find((r) => r._id === proposal._id);
  assert.equal(row.status, "pending", "the typed approval never wrote a decision");
  assert.equal(row.decidedBy, undefined, "no decision principal ever composed");
  // The refused apply: the gate refuses as shipped, the proposal stays
  // pending, and the refused apply consumes nothing.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "tool_gate_flip", approvalId: proposal._id, detail: { toolKey: "web", enabled: false } }, torchAuthority),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /the owner has not approved it yet/.test(err.message),
  );
  const after = await mod.torch.service.listApprovals({ actorDid: OWNER });
  assert.equal(after.find((r) => r._id === proposal._id).status, "pending", "the proposal stays pending until decided");
  const decisions = await auditRows(mod, "torch-approval-decision");
  assert.equal(decisions.length, 0, "no decision ever landed from prose");
});

// ---------------------------------------------------------------------------
// ac-4 — the access model and the member-context firewall carry unchanged
// ---------------------------------------------------------------------------

test("a non-owner, ungranted principal's decision attempt refuses with the audited plain-language denial", async () => {
  const { mod } = await setup();
  const proposal = await mod.torch.service.propose({ actorDid: null, action: "tool_gate_flip", detail: { toolKey: "web", enabled: false } });
  await assert.rejects(
    () => mod.torch.service.decide({ actorDid: ALICE, approvalId: proposal._id, approved: true }),
    (err) => err.code === "E_NOT_PERMITTED"
      && /Only the owner — and the admin delegates the owner grants — can chat with it/.test(err.message),
  );
  const refusals = await auditRows(mod, "torch-chat-refusal");
  assert.equal(refusals.length, 1, "the refusal audits");
  assert.match(refusals[0].detail.reason, /neither the owner class nor an owner-granted Torch chat grant/);
  // The ledger composes nothing from a refused write — the proposal is
  // untouched (the gate stays pending).
  const ledger = await mod.torch.service.listApprovals({ actorDid: OWNER });
  assert.equal(ledger.find((r) => r._id === proposal._id).status, "pending");
});

test("the approval family's new seams pass the member-context firewall unchanged — the storage seam and registry refusals carry verbatim", async () => {
  const { mod } = await setup();
  // The decision write rides the Torch service seam only; the Torch
  // registry still carries zero member-context tools (the firewall's
  // registry-absence pin over the family's presence).
  const declared = (await mod.torch.registry.list({ memberId: ALICE })).map((t) => t.name);
  assert.ok(!declared.some((name) => name.toLowerCase().includes("member") || name.toLowerCase().includes("conversation")), "no member-context tool family arrived with the approval family");
  await assert.rejects(
    () => mod.torch.registry.execute("manage_topic_memory", { op: "read" }, torchAuthority),
    (err) => err.code === "E_TORCH_FIREWALL",
  );
});
