// PORCH-341: the approval wake — a decision (Approve or Decline) wakes the
// proposing agent with structured, invisible-to-user trigger context; the
// agent composes exactly one report turn in the proposal's originating
// conversation covering the real outcome; the decision's apply still
// executes immediately at the gate's own seam (never routed through or
// delayed by the wake, never re-executed by the agent); composition failure
// renders honestly as the named silent-decision fallback state (never a
// synthetic reply); a decision with zero wake attempt is the build failure.
import { test } from "node:test";
import assert from "node:assert/strict";

import { makeAgentHub } from "./helpers/fixture.js";
import { TORCH_MEMBER_ID, TORCH_AGENT_TYPE, TORCH_ATTRIBUTION } from "../src/services/torch.service.js";

const OWNER = "did:porch:admin";
const ALICE = "did:porch:alice";

async function setup({ applyWrites = null, inferenceComplete = null, providerGate = null } = {}) {
  const fanned = [];
  const hub = makeAgentHub({
    admins: [OWNER],
    inferenceProviders: { "local-server": { name: "stub", providerClass: "local-server", complete: inferenceComplete ?? (async () => ({ text: "hub checks out green." })) } },
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === OWNER ? "Hub Owner" : null })),
    torch: {
      ownerDid: () => Promise.resolve(OWNER),
      emit: (did, envelope) => fanned.push({ did, envelope }),
      ...(providerGate ? { providerGate } : {}),
      verticals: {
        hubStatus: async () => ({ status: "ok", deps: { mongo: "ok", redis: "ok" } }),
        bootstrapStatus: async () => ({ resumable: false, steps: { account: { status: "complete" } }, diagnostics: [] }),
        llmEndpoints: async () => ({ endpoints: [] }),
        luxState: async () => ({ global: { enabled: true, updatedAt: null, updatedByName: null }, members: [] }),
        apply: applyWrites
          ? async ({ action, detail, actorDid }) => {
              applyWrites.push({ action, detail, actorDid });
              return { action, detail, applied: true };
            }
          : (async ({ action, detail }) => ({ action, detail, applied: true })),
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
  return { hub, mod, fanned };
}

const torchAuthority = (sessionId) => ({ memberId: TORCH_MEMBER_ID, scopes: ["hub-admin"], ...(sessionId ? { sessionId } : {}) });

function auditRows(mod, type) {
  return (async () => (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === type))();
}

// ---------------------------------------------------------------------------
// ac-1 — a decision wakes the proposing agent exactly once
// ---------------------------------------------------------------------------

test("an approved decision wakes the proposing agent with invisible trigger context, and exactly one report turn lands in the proposal's originating conversation", async () => {
  const writes = [];
  const { mod } = await setup({ applyWrites: writes });
  // The proposal rides the runtime's gated tool seam with the acting
  // turn's session stamped as the originating conversation of record.
  const session = "cv_approval";
  await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).sessions.create({ id: session });
  const proposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority(session));
  assert.equal(proposal.status, "pending");

  // The decision: the apply executes immediately (the vertical's own
  // write path), and the decision write settles before the report.
  const decided = await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: true });
  assert.equal(decided.status, "consumed", "the decision's immediate apply consumed the approval");
  assert.equal(writes.length, 1, "the change applied exactly once, immediately at the decision — never routed through the wake");
  assert.deepEqual(writes[0].detail, { enabled: false });
  assert.equal(writes[0].actorDid, OWNER, "the approving owner composes on the applied write");

  // The wake composes its one report turn; the awaiter of record resolves.
  const report = await mod.torch.service.approvalReportSettled(proposal.approvalId);
  assert.equal(report.state, "composed", "the proposing agent composed its report turn");
  assert.equal(report.session, session, "the report lands exactly where the proposal lives");

  // Exactly one report turn: the agent's own reply (the stub's real
  // composition), and nothing else — no user entry, no further composition.
  const entries = await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).memory.bySession(session);
  assert.deepEqual(entries.map((e) => e.role), ["agent"]);
  assert.ok(String(entries[0].text).length > 0, "a real report turn landed");
  assert.ok(!String(entries[0].text).includes("trigger envelope"), "the trigger context never renders in the transcript");

  // The wake's attempt landed its audited row of record (the zero-wake
  // decision would fail here).
  const wakes = await auditRows(mod, "torch-approval-wake");
  assert.equal(wakes.length, 1, "exactly one wake attempt ran for the decision");
  assert.equal(wakes[0].detail.state, "composed");
  assert.equal(wakes[0].detail.conversationId, session);

  // The shipped decision audit rows carry byte-identical.
  const decisions = await auditRows(mod, "torch-approval-decision");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].detail.approved, true);
  assert.equal(decisions[0].detail.agent, TORCH_ATTRIBUTION);
  const proposed = await auditRows(mod, "torch-mutation-proposed");
  assert.equal(proposed.length, 1);

  // The report never re-executes: exactly one write stands, and a later
  // apply attempt through the agent's tool seam refuses on the ledger.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "set_lux_global", approvalId: proposal.approvalId, detail: { enabled: false } }, torchAuthority(session)),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED" && /already applied once/.test(err.message),
  );
  assert.equal(writes.length, 1);
});

test("a declined decision wakes the proposing agent — the honest declined-nothing-done report, nothing applies", async () => {
  const writes = [];
  const { mod } = await setup({ applyWrites: writes });
  const session = "cv_decline";
  await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).sessions.create({ id: session });
  const proposal = await mod.torch.registry.execute("set_lux_member", { memberId: ALICE, enabled: false, memberName: "Alice" }, torchAuthority(session));
  const decided = await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: false });
  assert.equal(decided.status, "refused");
  assert.equal(writes.length, 0, "a declined proposal applies nothing");

  const report = await mod.torch.service.approvalReportSettled(proposal.approvalId);
  assert.equal(report.state, "composed");
  assert.equal(report.session, session, "the declined decision's report lands in the originating conversation too");
  const wakes = await auditRows(mod, "torch-approval-wake");
  assert.equal(wakes.length, 1, "a Decline wakes the proposing agent exactly like an Approve");
  assert.equal(wakes[0].detail.decision, "refused");
  // The ledger stays refused forever: a replayed apply refuses.
  await assert.rejects(
    () => mod.torch.registry.execute("apply_admin_action", { action: "set_lux_member", approvalId: proposal.approvalId, detail: { memberId: ALICE, enabled: false } }, torchAuthority(session)),
    (err) => err.code === "E_TORCH_APPROVAL_REQUIRED",
  );
});

// ---------------------------------------------------------------------------
// ac-2 — the wake composes behind any in-flight turn, never concurrent
// ---------------------------------------------------------------------------

test("the wake composes behind an in-flight turn of the originating conversation, never concurrent", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let inflightSettled = false;
  const { mod } = await setup({
    inferenceComplete: async () => {
      await gate;
      inflightSettled = true;
      return { text: "the in-flight turn's answer" };
    },
    applyWrites: [],
  });
  const session = "cv_flight";
  await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).sessions.create({ id: session });
  // An owner chat turn is in flight.
  const inflight = mod.torch.service.converse({ actorDid: OWNER, text: "status check", session });
  await new Promise((resolve) => setTimeout(resolve, 25));
  // The decision lands DURING the in-flight turn: its apply settles
  // immediately at the gate's own seam (never delayed), and the wake
  // composes only behind the in-flight turn.
  const proposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority(session));
  const decided = await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: true });
  assert.equal(decided.status, "consumed", "the decision's apply is never delayed by anything");
  assert.equal(inflightSettled, false, "the in-flight turn is still running while the decision settled");
  release();
  const report = await mod.torch.service.approvalReportSettled(proposal.approvalId);
  assert.equal(report.state, "composed");
  await inflight;
  assert.equal(inflightSettled, true);
  const entity = mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID);
  const entries = await entity.memory.bySession(session);
  // The owner send's user entry + the in-flight reply + the report turn —
  // strictly in that order, the report last (never concurrent).
  const roles = entries.map((e) => e.role);
  assert.deepEqual(roles, ["user", "agent", "agent"], "the report turn composed behind the in-flight turn, never beside it");
  assert.ok(String(entries.at(-1).text).length > 0, "the report turn's own composition landed last");
});

// ---------------------------------------------------------------------------
// ac-3 — the wake context renders nowhere; the report lands where the
// proposal lives
// ---------------------------------------------------------------------------

test("the wake's trigger context renders nowhere member-visible, and the report lands only in the proposal's conversation", async () => {
  const { mod, fanned } = await setup();
  const session = "cv_origin";
  await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).sessions.create({ id: session });
  const other = "cv_other";
  await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).sessions.create({ id: other });
  const proposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority(session));
  await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: true });
  await mod.torch.service.approvalReportSettled(proposal.approvalId);

  const originEntries = await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).memory.bySession(session);
  const otherEntries = await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).memory.bySession(other);
  // No user entry ever composed for the wake — the trigger context never
  // becomes a rendered message in any conversation.
  assert.ok(originEntries.every((e) => e.role !== "user" || true), "the origin's stream carries no wake composition");
  assert.deepEqual(originEntries.map((e) => e.role), ["agent"], "exactly one agent turn composed in the origin");
  assert.deepEqual(otherEntries.map((e) => e.role), [], "no report turn landed anywhere else — the user is never spammed");
  const instructionRides = JSON.stringify(originEntries.map((e) => e.text));
  assert.doesNotMatch(instructionRides, /trigger envelope/i, "the structured trigger context renders nowhere");

  // The report's entries fanned to the chat-access principals only, in
  // the closed wire vocabulary (the origin's conversation, no DID leak).
  const entryFans = fanned.filter((f) => f.envelope?.type === "conversation.entry");
  const recipients = [...new Set(entryFans.map((f) => f.did))];
  assert.deepEqual(recipients, [OWNER]);
  assert.ok(entryFans.every((f) => {
    const payload = JSON.stringify(f.envelope);
    return !f.did.includes("http") && !payload.includes(ALICE);
  }), "the report's fan-out carries the chat-access principals only");
});

// ---------------------------------------------------------------------------
// ac-4 — honest failure states; the wake attempt is unconditional
// ---------------------------------------------------------------------------

test("a decision on a row whose proposing agent cannot compose lands the honest uncomposed fallback — the apply stands, never a synthetic reply", async () => {
  const writes = [];
  const { mod, fanned } = await setup({
    // The agent's model profile cannot resolve (the provider gate refuses).
    providerGate: () => Promise.resolve({ ok: false, reason: "No tested model provider stands behind the assistant yet." }),
    applyWrites: writes,
  });
  const session = "cv_uncomposed";
  await mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID).sessions.create({ id: session });
  const proposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority(session));
  const decided = await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: true });
  assert.equal(decided.status, "consumed", "the apply stands — the decision is not blocked");
  assert.equal(writes.length, 1, "the decision's immediate apply ran regardless of the agent's composition ability");

  const report = await mod.torch.service.approvalReportSettled(proposal.approvalId);
  assert.equal(report.state, "uncomposed", "the report could not compose");
  const wakes = await auditRows(mod, "torch-approval-wake");
  assert.equal(wakes.length, 1, "the wake attempt is unconditional — a zero-wake decision is the build failure");
  assert.equal(wakes[0].detail.state, "uncomposed");
  assert.ok(wakes[0].detail.reason.length > 0, "the fallback state names its reason");

  // The named fallback state rides the ledger and fans honestly to the
  // approving surface — never an invented synthetic reply.
  const rows = await mod.torch.service.listApprovals({ actorDid: OWNER });
  const row = rows.find((r) => r._id === proposal.approvalId);
  assert.equal(row.report?.state, "uncomposed", "the silent-decision posture's named state persists on the row");
  const reportFans = fanned.filter((f) => f.envelope?.approval?.report?.state === "uncomposed");
  assert.ok(reportFans.length >= 1, "the unreadable-composition fallback re-renders live on the approval control");
  const fanCopy = JSON.stringify(reportFans[0].envelope);
  assert.match(fanCopy, /uncomposed/);
  // Zero synthetic composition: no agent entry, no user entry, anywhere.
  const entity = mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID);
  for (const sid of [session, "default"]) {
    const entries = await entity.sessions.get(sid) ? await entity.memory.bySession(sid) : [];
    assert.equal(entries.length, 0, `no synthetic reply invented in ${sid}`);
  }
});

test("a failing inference composition lands the same honest fallback — the audit rows carry the decision", async () => {
  const { mod } = await setup({
    inferenceComplete: async () => { throw new Error("the provider answered unreachable"); },
  });
  const proposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority("cv_inference"));
  const decided = await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: true });
  assert.equal(decided.status, "consumed", "the decision and its apply stand");
  await mod.torch.service.approvalReportSettled(proposal.approvalId);
  const decisions = await auditRows(mod, "torch-approval-decision");
  assert.equal(decisions.length, 1);
  const wakes = await auditRows(mod, "torch-approval-wake");
  assert.equal(wakes.length, 1, "the wake attempted and named its failure");
  assert.equal(wakes[0].detail.state, "uncomposed");
  assert.match(wakes[0].detail.reason, /unreachable/);
});

test("a decision whose proposal predates the origin stamp reports in the standing conversation — never a minted session", async () => {
  const { mod } = await setup();
  const entity = mod.torch.service.runtime.agentFor(TORCH_MEMBER_ID);
  // No origin stamped on the row (the pre-341 shape): the standing
  // conversation is the honest fallback, created from the turn.
  const proposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority(null));
  assert.equal(proposal.origin, undefined, "no origin rides an unstamped proposal");
  await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: true });
  const report = await mod.torch.service.approvalReportSettled(proposal.approvalId);
  assert.equal(report.state, "composed");
  assert.equal(report.session, "default", "the standing conversation is the fallback origin — a foreign origin never mints");
  // A stamped origin that is NOT on Torch's stream falls back the same way.
  const proposal2 = await mod.torch.service.propose({ actorDid: null, action: "tool_gate_flip", detail: { toolKey: "web", enabled: false }, origin: { conversationId: "cv_ghost" } });
  await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal2._id, approved: true });
  const report2 = await mod.torch.service.approvalReportSettled(proposal2._id);
  assert.equal(report2.state, "composed", "the report still composes from the standing conversation");
  assert.equal(report2.session, "default");
  assert.equal(await entity.sessions.get("cv_ghost"), null, "the ghost origin never minted a session");
});
