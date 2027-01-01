// PORCH-331: the Lux enablement family in the Torch registry — the read
// of record (lux_state, riding the LuxService read seam through the
// merged governance roster projection) and the approval-gated action
// family (set_lux_global / set_lux_member proposing through the ONE
// approval gate; the approved flips applying through the LuxService
// owner-side write paths with Torch's attribution riding in the flip
// row's actor detail).
//
// Tests of record:
//   ac-1 — the lux_state read answers the question; the global-toggle
//          proposal renders through the approval-control row contract;
//   ac-2 — the approved toggles apply through the LuxService write paths
//          (audited flips, acting principal composed, Torch attribution
//          in the actor detail; exactly the toggled scope closes; Torch
//          and admin surfaces keep working; a full cycle is
//          byte-identical — no purge);
//   ac-3 — the member-context firewall and the access refusals pass
//          unchanged with the Lux tools present;
//   ac-4 — the registry honesty: the declared surface names the Lux
//          enablement family, absent-family asks refuse honest, and no
//          parental-narrowing / profile-ceiling family exists.

import { test } from "node:test";
import assert from "node:assert/strict";

import { makeAgentHub } from "./helpers/fixture.js";
import { TORCH_MEMBER_ID, TORCH_AGENT_TYPE, TORCH_AUTHORITY_CLASS, TORCH_ATTRIBUTION } from "../src/services/torch.service.js";

const OWNER = "did:porch:admin"; // the identity owner account holds the admin class on this fixture hub
const ALICE = "did:porch:alice";
const BOB = "did:porch:bob";

// The registry fixture authority: Torch's own hub-admin runtime identity
// (the same authority every hub tool executes under).
const torchAuthority = { memberId: TORCH_MEMBER_ID, scopes: [TORCH_AUTHORITY_CLASS] };

// The Lux read vertical of record, composed EXACTLY as the hub's Torch
// seam wires it (apps/server router.ts): the ONE merged governance roster
// projection's global state plus the per-member composed verdicts —
// member names resolved hub-side, never DIDs as names.
function makeLuxStateSeam() {
  let modRef = null;
  return {
    bind(mod) {
      modRef = mod;
    },
    async read() {
      if (!modRef?.luxService || !modRef?.rosterService) {
        return { global: { enabled: true, updatedAt: null, updatedByName: null }, members: [] };
      }
      const projection = await modRef.rosterService.list({ actorDid: OWNER, isAdmin: true });
      return {
        global: projection.global,
        members: projection.rows.map((row) => ({
          memberId: row.memberId,
          memberName: row.memberName,
          enabled: row.lux?.enabled ?? true,
          self: row.lux?.self ?? true,
          composed: row.lux?.composed ?? true,
          updatedAt: row.lux?.updatedAt ?? null,
          updatedByName: row.lux?.updatedByName ?? null,
        })),
      };
    },
  };
}

// The Lux apply vertical of record, composed EXACTLY as the hub's Torch
// seam wires it (apps/server router.ts): the approved flips ride the
// LuxService owner-side write paths verbatim, with Torch's attribution
// riding in the flip row's actor detail beside the approving owner's.
function makeLuxApplySeam() {
  let modRef = null;
  return {
    bind(mod) {
      modRef = mod;
    },
    async apply({ action, detail, actorDid }) {
      const agent = modRef;
      if (!agent) {
        throw Object.assign(new Error("The administrative action seams are not wired on this hub yet — nothing applies."), { code: "E_ADMIN_ACTION_UNKNOWN" });
      }
      if (!actorDid) {
        throw Object.assign(new Error("The owner identity of record is unavailable — the action cannot attribute, so nothing applies."), { code: "E_ADMIN_ACTION_UNKNOWN" });
      }
      if (action === "set_lux_global") {
        return agent.luxService.setGlobal({ actorDid, enabled: detail.enabled === true, attribution: TORCH_ATTRIBUTION });
      }
      if (action === "set_lux_member") {
        return agent.luxService.setForMember({ actorDid, memberId: String(detail.memberId ?? ""), enabled: detail.enabled === true, attribution: TORCH_ATTRIBUTION });
      }
      throw Object.assign(new Error(`Unknown administrative action ${JSON.stringify(action)} — nothing applies.`), { code: "E_ADMIN_ACTION_UNKNOWN" });
    },
  };
}

async function setup() {
  const luxStateSeam = makeLuxStateSeam();
  const luxApplySeam = makeLuxApplySeam();
  const hub = makeAgentHub({
    admins: [OWNER],
    memberRoster: async () => [
      { memberId: ALICE, memberName: "Alice Spring" },
      { memberId: BOB, memberName: "Bob Lane" },
    ],
    inferenceProviders: {
      "local-server": { name: "stub", providerClass: "local-server", complete: async () => ({ text: "hub checks out green." }) },
    },
    torch: {
      ownerDid: () => Promise.resolve(OWNER),
      verticals: {
        hubStatus: async () => ({ status: "ok", deps: { mongo: "ok", redis: "ok" } }),
        bootstrapStatus: async () => ({ resumable: false, steps: { account: { status: "complete" }, network: { status: "pending" } }, diagnostics: [] }),
        tunnelStatus: async () => ({ tunnelUrl: null }),
        llmEndpoints: async () => ({ endpoints: [] }),
        luxState: () => luxStateSeam.read(),
        apply: (input) => luxApplySeam.apply(input),
      },
    },
  });
  const mod = hub.mod;
  luxStateSeam.bind(mod);
  luxApplySeam.bind(mod);
  const profile = await mod.profileService.define({ actorDid: OWNER, isAdmin: true, name: "Hub GLM", providerClass: "local-server", modelId: "hub-model" });
  await mod.assignmentService.assign({ actorDid: OWNER, isAdmin: true, target: { agentType: TORCH_AGENT_TYPE }, profileId: profile._id });
  await mod.torch.service.ensureEntity();
  return { hub, mod, luxStateSeam, luxApplySeam };
}

async function auditRows(mod, type) {
  return (async () => (await mod.auditService.list({ limit: 500 })).rows.filter((r) => r.type === type))();
}

// ---------------------------------------------------------------------------
// ac-1 — the read family answers the question; the proposal rides the
// approval control row contract
// ---------------------------------------------------------------------------

test("lux_state declares with its seam, answers from the LuxService read seam, and resolves member names (never DIDs as names)", async () => {
  const { mod } = await setup();
  const declared = (await mod.torch.registry.list({ memberId: TORCH_MEMBER_ID })).map((t) => t.name);
  for (const name of ["lux_state", "set_lux_global", "set_lux_member"]) {
    assert.ok(declared.includes(name), `the Lux family declares ${name}`);
  }

  // The composed verdicts render through the read seam: per-member rows,
  // names resolved from the identity projection.
  const state = await mod.torch.registry.execute("lux_state", {}, torchAuthority);
  assert.equal(state.lux.global.enabled, true, "the default state is open at the global layer");
  const alice = state.lux.members.find((m) => m.memberName === "Alice Spring");
  const bob = state.lux.members.find((m) => m.memberName === "Bob Lane");
  assert.ok(alice && bob, "every roster member answers with their resolved name");
  assert.equal(alice.composed, true, "the composed verdict rides the row");
  assert.equal(alice.memberId, ALICE, "the row carries the member key the approved flip targets");

  // The same rows after flips compose live through the SAME read seam.
  await mod.luxService.setGlobal({ actorDid: OWNER, enabled: false });
  const closed = await mod.torch.registry.execute("lux_state", {}, torchAuthority);
  assert.equal(closed.lux.global.enabled, false);
  assert.ok(closed.lux.members.every((m) => m.composed === false), "a closed global layer closes every composed verdict");
  const calls = await auditRows(mod, "torch-tool-call");
  assert.ok(calls.every((r) => r.detail.agent === TORCH_ATTRIBUTION), "the reads audit with the Torch attribution");
});

test("the set_lux_global proposal renders through the approval control row contract — plain copy, one ledger row, nothing applied", async () => {
  const { mod } = await setup();
  const proposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority);
  assert.equal(proposal.status, "pending", "the proposal stays pending until decided");
  assert.match(proposal.rendered, /Disable Lux for everyone on the hub — the owner's global toggle/);
  assert.equal(proposal.action, "set_lux_global");

  // The approval-control contract of record: the row lands on the ONE
  // approval ledger the conversation and console converge on, its copy
  // renders the change in plain language, nothing applied while pending.
  const ledger = await mod.torch.service.listApprovals({ actorDid: OWNER });
  const row = ledger.find((r) => r._id === proposal.approvalId);
  assert.ok(row, "the proposal rides the approval gate's own ledger");
  assert.equal(row.agent, TORCH_ATTRIBUTION);
  assert.equal(row.status, "pending");
  assert.equal(await mod.luxService.globalState().then((s) => s.enabled), true, "a proposal alone never changes hub state");
  const flips = await auditRows(mod, "lux-global-flip");
  assert.equal(flips.length, 0, "no flip exists before the owner's decision");

  // The per-member proposal carries the member's resolved name in its
  // copy and stays pending the same way.
  const memberProposal = await mod.torch.registry.execute("set_lux_member", { memberId: ALICE, enabled: false, memberName: "Alice Spring" }, torchAuthority);
  assert.match(memberProposal.rendered, /Disable Lux for Alice Spring — the owner's per-member toggle/);
  assert.equal(memberProposal.status, "pending");
  assert.equal((await auditRows(mod, "lux-member-flip")).length, 0, "no member flip exists before approval");
});

// ---------------------------------------------------------------------------
// ac-2 — the approved toggles execute through the LuxService owner-side
// write paths
// ---------------------------------------------------------------------------

test("an approved set_lux_global proposal flips the hub-global doc through LuxService — audited with the composed acting principal and Torch attribution", async () => {
  const { mod } = await setup();
  const proposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority);
  await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: true });
  const verdict = await mod.torch.registry.execute("apply_admin_action", { action: "set_lux_global", approvalId: proposal.approvalId, detail: { enabled: false } }, torchAuthority);
  assert.equal(verdict.applied, true, "the approved flip applied");

  // The flip rode the LuxService write path of record: audited
  // lux-global-flip semantics, the acting principal composed on the row,
  // Torch's attribution riding in the actor detail beside the owner's.
  const flips = await auditRows(mod, "lux-global-flip");
  assert.equal(flips.length, 1);
  assert.equal(flips[0].actorIdentityRef, OWNER, "the acting owner composes on the flip row");
  assert.deepEqual(flips[0].detail, { from: true, to: false, agent: TORCH_ATTRIBUTION });

  // Exactly the global scope closed: every member's composed verdict is
  // closed; Torch and admin surfaces keep working.
  assert.equal(await mod.luxService.enabledFor(ALICE), false);
  assert.equal(await mod.luxService.enabledFor(BOB), false);
  const state = await mod.torch.registry.execute("lux_state", {}, torchAuthority);
  assert.equal(state.lux.global.enabled, false, "the post-apply state re-reads and renders honestly");
  // Torch is unaffected: its chat composes and its reads answer.
  const turn = await mod.torch.service.converse({ actorDid: OWNER, text: "How is the hub?" });
  assert.ok(turn.text.length > 0, "Torch keeps working through the one inference seam");
  const roster = await mod.rosterService.list({ actorDid: OWNER, isAdmin: true });
  assert.ok(Array.isArray(roster.rows), "the owner roster read keeps working");
});

test("an approved set_lux_member proposal closes exactly that member — the sibling continues, the row renders the resolved name", async () => {
  const { mod } = await setup();
  const proposal = await mod.torch.registry.execute("set_lux_member", { memberId: ALICE, enabled: false, memberName: "Alice Spring" }, torchAuthority);
  await mod.torch.service.decide({ actorDid: OWNER, approvalId: proposal.approvalId, approved: true });
  const verdict = await mod.torch.registry.execute("apply_admin_action", { action: "set_lux_member", approvalId: proposal.approvalId, detail: { memberId: ALICE, enabled: false, memberName: "Alice Spring" } }, torchAuthority);
  assert.equal(verdict.applied, true);

  const flips = await auditRows(mod, "lux-member-flip");
  assert.equal(flips.length, 1, "one audited member flip");
  assert.equal(flips[0].actorIdentityRef, OWNER, "the acting owner composes on the flip row");
  assert.deepEqual(flips[0].detail, { memberId: ALICE, from: true, to: false, agent: TORCH_ATTRIBUTION }, "Torch's attribution rides in the actor detail");

  // Exactly that member closed; exactly the sibling continues; the read
  // answers with resolved names.
  assert.equal(await mod.luxService.enabledFor(ALICE), false);
  assert.equal(await mod.luxService.enabledFor(BOB), true, "the sibling continues");
  const state = await mod.torch.registry.execute("lux_state", {}, torchAuthority);
  const alice = state.lux.members.find((m) => m.memberName === "Alice Spring");
  const bob = state.lux.members.find((m) => m.memberName === "Bob Lane");
  assert.equal(alice.composed, false);
  assert.equal(bob.composed, true);
});

test("a full on/off toggle cycle through the approved path is byte-identical — the no-purge law carries on the Torch path", async () => {
  const { hub, mod } = await setup();
  await mod.memberAgentService.create({ actorDid: ALICE, name: "Compass" });
  const snapshot = async () => JSON.stringify({
    agents: await hub.store.collection("member_agents").find({}),
    // The toggle docs of record reduce to their semantic state rows; the
    // absence IS the enabled default, so an all-open end state is the
    // empty set in both snapshots (the end-state assertions below pin the
    // open verdicts).
    lux: (await hub.store.collection("agent_lux").find({}))
      .map(({ _id, memberId, enabled, self }) => ({ _id, memberId, enabled, self }))
      .filter((row) => row.enabled === false || row.self === false),
  });

  const before = await snapshot();
  for (let i = 0; i < 2; i++) {
    const globalProposal = await mod.torch.registry.execute("set_lux_global", { enabled: false }, torchAuthority);
    await mod.torch.service.decide({ actorDid: OWNER, approvalId: globalProposal.approvalId, approved: true });
    await mod.torch.registry.execute("apply_admin_action", { action: "set_lux_global", approvalId: globalProposal.approvalId, detail: { enabled: false } }, torchAuthority);
    const globalOn = await mod.torch.registry.execute("set_lux_global", { enabled: true }, torchAuthority);
    await mod.torch.service.decide({ actorDid: OWNER, approvalId: globalOn.approvalId, approved: true });
    await mod.torch.registry.execute("apply_admin_action", { action: "set_lux_global", approvalId: globalOn.approvalId, detail: { enabled: true } }, torchAuthority);

    const memberOff = await mod.torch.registry.execute("set_lux_member", { memberId: ALICE, enabled: false, memberName: "Alice Spring" }, torchAuthority);
    await mod.torch.service.decide({ actorDid: OWNER, approvalId: memberOff.approvalId, approved: true });
    await mod.torch.registry.execute("apply_admin_action", { action: "set_lux_member", approvalId: memberOff.approvalId, detail: { memberId: ALICE, enabled: false, memberName: "Alice Spring" } }, torchAuthority);
    const memberOn = await mod.torch.registry.execute("set_lux_member", { memberId: ALICE, enabled: true, memberName: "Alice Spring" }, torchAuthority);
    await mod.torch.service.decide({ actorDid: OWNER, approvalId: memberOn.approvalId, approved: true });
    await mod.torch.registry.execute("apply_admin_action", { action: "set_lux_member", approvalId: memberOn.approvalId, detail: { memberId: ALICE, enabled: true, memberName: "Alice Spring" } }, torchAuthority);
  }
  const after = await snapshot();
  assert.equal(after, before, "the toggles wrote booleans, attribution, and audit rows — nothing else; zero deletion code on any path");

  // Everything open again at the end, and the member's own state resumes.
  assert.equal(await mod.luxService.enabledFor(ALICE), true);
  assert.equal(await mod.luxService.enabledFor(BOB), true);
});

test("the unwired seam never declares the Lux family (existence at the seam law)", async () => {
  const hub = makeAgentHub({
    admins: [OWNER],
    torch: {
      ownerDid: () => Promise.resolve(OWNER),
      verticals: {
        hubStatus: async () => ({ status: "ok" }),
        apply: async () => ({ applied: true }),
      },
    },
    inferenceProviders: { "local-server": { name: "stub", providerClass: "local-server", complete: async () => ({ text: "ok" }) } },
  });
  const declared = (await hub.mod.torch.registry.list({ memberId: TORCH_MEMBER_ID })).map((t) => t.name);
  for (const name of ["lux_state", "set_lux_global", "set_lux_member"]) {
    assert.ok(!declared.includes(name), `the unwired Lux family never declares: ${name}`);
  }
  void hub;
});

// ---------------------------------------------------------------------------
// ac-3 — the firewall and the access model pass unchanged with the Lux
// family present
// ---------------------------------------------------------------------------

test("the registry seam still carries zero member-context tool families with the Lux family registered", async () => {
  const { mod } = await setup();
  const declared = (await mod.torch.registry.list({ memberId: ALICE })).map((t) => t.name);
  for (const memberTool of ["update_my_user_profile", "update_my_personality", "manage_topic_memory", "workspace_tree", "workspace_move", "artifacts", "job_schedule", "send_post", "todo_create", "goal_propose"]) {
    assert.ok(!declared.includes(memberTool), `no member-context tool in the Torch declared set beside the Lux family: ${memberTool}`);
  }
  // The Lux tools themselves read governance state only — a member-context
  // execute through the registry still refuses fail closed and audits.
  await assert.rejects(
    () => mod.torch.registry.execute("manage_topic_memory", { op: "read" }, torchAuthority),
    (err) => err.code === "E_TORCH_FIREWALL",
  );
  const refusals = await auditRows(mod, "torch-firewall-refusal");
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0].detail.agent, TORCH_ATTRIBUTION);
});

test("an ungranted principal attempting a Lux action receives the audited plain-language denial — the access model is unchanged", async () => {
  const { mod } = await setup();
  await assert.rejects(
    () => mod.torch.service.converse({ actorDid: ALICE, text: "turn off Lux for everyone" }),
    (err) => err.code === "E_NOT_PERMITTED" && /Torch is the hub owner's admin agent/.test(err.message),
  );
  const denial = await auditRows(mod, "torch-chat-refusal");
  assert.equal(denial.length, 1, "the denial audits");
  assert.equal(denial[0].detail.agent, TORCH_ATTRIBUTION);
  assert.equal((await auditRows(mod, "lux-global-flip")).length, 0, "nothing applied from an ungranted principal");
});

// ---------------------------------------------------------------------------
// ac-4 — registry honesty: the family named once it exists, absent asks
// refuse honest
// ---------------------------------------------------------------------------

test("the declared registry names the Lux enablement family with its ownership copy, and carries no Lux-adjacent family", async () => {
  const { mod } = await setup();
  const tools = await mod.torch.registry.list({ memberId: TORCH_MEMBER_ID });
  const names = tools.map((t) => t.name);
  assert.ok(names.includes("lux_state"), "the read family is named in the registry");
  assert.ok(names.includes("set_lux_global") && names.includes("set_lux_member"), "the action family is named in the registry");
  const familyCopy = tools
    .filter((t) => ["lux_state", "set_lux_global", "set_lux_member"].includes(t.name))
    .map((t) => t.description)
    .join("\n");
  assert.ok(familyCopy.includes("Lux enablement state of record"), "the read names the enablement state of record");
  assert.ok(familyCopy.includes("the owner's global toggle") && familyCopy.includes("the owner's per-member toggle"), "the action family carries its owner-side copy verbatim");
  assert.ok(familyCopy.includes("member agents"), "the toggles name what they govern — member agents only");

  // The Lux-adjacent admin surfaces are NOT Torch tools: no parental
  // narrowing, no profile ceilings — the honest answer names only what the
  // registry carries.
  for (const absent of ["parental_narrowing", "profile_ceiling", "lux_ceiling", "set_lux_self"]) {
    assert.ok(!names.includes(absent), `no invented Lux-adjacent tool in the registry: ${absent}`);
    await assert.rejects(
      () => mod.torch.registry.execute(absent, {}, torchAuthority),
      (err) => err.code === "E_TORCH_FIREWALL" && /Torch does not carry that tool/.test(err.message),
      `the absent-family ask refuses honest: ${absent}`,
    );
  }
  const refusals = await auditRows(mod, "torch-firewall-refusal");
  assert.ok(refusals.length >= 4, "every absent-family attempt audits");
  assert.ok(refusals.every((r) => r.detail.agent === TORCH_ATTRIBUTION));
});
