// social-tools.test.js — the social connector family unit tests (PORCH-193):
// registration only where the social connector surface is wired, the
// `social` owner gate composes at registration and applies live, the
// allowed-only declaration verdict (no membership → never declared), the
// honest refusals (a withheld scope answers unknown, never a peek), the
// draft handoff's plain-language validation, the audited scope-refusal
// rows, and the family's source pins (no publish path, no draft store, no
// runtime-contract material, no direct sockets).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { ToolRegistry } from "@porchlight/agent-runtime";
import { createGatedTool } from "../src/tools/gates.js";
import { SOCIAL_TOOLS, SOCIAL_GATE_KEY, createSocialTools } from "../src/tools/social-tools.js";
import { createMemoryStore } from "@porchlight/shared";
import { assembleAgentModule } from "../src/index.js";
import { ToolDelegationService } from "../src/tools/delegation.service.js";

const here = dirname(fileURLToPath(import.meta.url));

/** A fake social connector surface: the seam shape the social module's
 * real surface carries, with verdicts the tests drive. */
function fakeSurface({ memberships = [{ did: "did-member-1", networkId: "net-1", role: "member" }], throwOnGroup = null } = {}) {
  const calls = [];
  return {
    calls,
    networks: async ({ did }) => calls.push(["networks", { did }]) && memberships.filter((m) => m.did === did).map((m) => ({ networkId: m.networkId, role: m.role })),
    timeline: async ({ did, agentTool }) => calls.push(["timeline", { did, agentTool }]) && ({ posts: [{ id: "p1", author: "Ana", text: "Pics from the lake", at: "2026-12-14T10:00:00Z", inGroup: null, upCount: 3, replyTotal: 1, replies: [] }], total: 1, truncated: false }),
    search: async ({ did, query, agentTool }) => calls.push(["search", { did, query, agentTool }]) && ({ query, posts: [], total: 0, truncated: false }),
    groupList: async ({ did, agentTool }) => calls.push(["groupList", { did, agentTool }]) && ({ groups: [{ id: "g1", name: "Cousins", visibility: "private", isMember: true, memberCount: 4 }] }),
    groupRead: async ({ did, groupId, agentTool }) => {
      calls.push(["groupRead", { did, groupId, agentTool }]);
      if (throwOnGroup && throwOnGroup.groupId === groupId) {
        const error = new Error(throwOnGroup.message);
        error.code = throwOnGroup.code;
        throw error;
      }
      return { group: { id: groupId, name: "Cousins", visibility: "private", isMember: true, memberCount: 4 }, posts: [], total: 0, truncated: false };
    },
    draftHandoff: async ({ did, text, groupId }) => calls.push(["draftHandoff", { did, text, groupId }]) && ({ handed: true, text, groupId: groupId ?? null }),
  };
}

function registerFamily({ surface, audit, gates }) {
  const registry = new ToolRegistry();
  for (const impl of createSocialTools({ social: surface, audit })) {
    registry.register(createGatedTool({ tool: impl, gates, audit }));
  }
  return registry;
}

describe("social connector family (PORCH-193)", () => {
  test("registers four tools with gateKey social and real parameter schemas", async () => {
    const surface = fakeSurface();
    const audit = { record: async () => ({}) };
    const gates = { enabled: async () => true };
    const registry = registerFamily({ surface, audit, gates });
    const declared = (await registry.list({ memberId: "did-member-1", scopes: [] })).map((t) => t.name).sort();
    assert.deepEqual(declared, ["social_draft_post", "social_read_feed", "social_read_group", "social_read_groups"]);
    const feed = (await registry.list({ memberId: "did-member-1", scopes: [] })).find((t) => t.name === SOCIAL_TOOLS.readFeed.name);
    assert.equal(feed.parameters.type, "object");
    assert.ok(feed.parameters.properties.query, "the search schema field of record rides the descriptor");
  });

  test("the source pins hold: no publish path, no draft store, no runtime contract, no sockets", () => {
    const source = readFileSync(join(here, "../src/tools/social-tools.js"), "utf8");
    // The registry's no-publish pin: the family carries exactly the four
    // read/draft names — no write-verb tool name may exist anywhere.
    const names = Object.values(SOCIAL_TOOLS).map((tool) => tool.name).sort();
    assert.deepEqual(names, ["social_draft_post", "social_read_feed", "social_read_group", "social_read_groups"]);
    assert.ok(!/social_(post|publish|comment|react|write)|post_write|comment_write|reaction_write/.test(source), "no publish path rides the connector family");
    assert.ok(!/social_(post|publish|comment|react|write)|post_write|comment_write|reaction_write/.test(JSON.stringify(names)), "no write-verb tool exists in the family");
    // The no-draft-store pin: no store, no persistence, no document write.
    assert.ok(!/draft_store|draftStore|insertOne|saveDraft|storeDraft|localStorage/.test(source), "no draft store rides the connector family");
    // The runtime-package pin: the family never rides the contracts.
    assert.ok(!/toolContractImplementation|WEB_TOOL_CONTRACT|WORKSPACE_TOOL_CONTRACT|TOOL_CONTRACT/i.test(source), "the connectors never ride the runtime contracts");
    // The direct-socket pin (PORCH-189's boundary rule): no transport imports.
    assert.ok(!/node:(http|https|net|dns)/.test(source), "no direct socket transport rides the family");
  });

  test("the family never registers without the social connector surface", () => {
    assert.throws(() => createSocialTools({}),
      /the social connector surface is required/);
  });

  test("a member with no social membership is never declared the connectors (allowed-only law)", async () => {
    const surface = fakeSurface({ memberships: [] });
    const audit = { record: async () => ({}) };
    const gates = { enabled: async () => true };
    const registry = registerFamily({ surface, audit, gates });
    const declared = await registry.list({ memberId: "did-outside-1", scopes: [] });
    assert.equal(declared.length, 0, "no membership → no connector tool ever advertises");
    // The verdict exercised the member's perimeter of record (the injected
    // surface's live check), not invented logic here.
    assert.ok(surface.calls.some(([kind]) => kind === "networks"));
  });

  test("a direct call beyond the member's reach refuses with the audited plain refusal", async () => {
    const surface = fakeSurface({
      throwOnGroup: { groupId: "g-private-other", code: "E_GROUP_UNKNOWN", message: "That group doesn't exist in this network." },
    });
    const rows = [];
    const audit = { record: async (row) => rows.push(row) };
    const gates = { enabled: async () => true };
    const registry = registerFamily({ surface, audit, gates });
    await assert.rejects(
      () => registry.execute("social_read_group", { groupId: "g-private-other" }, { memberId: "did-member-1", scopes: [] }),
      /doesn't exist in this network/,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, "tool-refusal");
    assert.equal(rows[0].outcome, "refused");
    assert.equal(rows[0].actorIdentityRef, "did-member-1");
    assert.equal(rows[0].detail.via, "agent-tool");
    assert.equal(rows[0].detail.tool, "social_read_group");
  });

  test("a flipped owner gate never declares the family and refuses a direct call plainly", async () => {
    let enabled = false;
    const surface = fakeSurface({ memberships: [{ did: "did-member-1", networkId: "net-1", role: "member" }] });
    const rows = [];
    const audit = { record: async (row) => rows.push(row) };
    const gates = { enabled: async () => enabled };
    const registry = registerFamily({ surface, audit, gates });
    assert.equal((await registry.list({ memberId: "did-member-1", scopes: [] })).length, 0, "the disabled family never advertises");
    await assert.rejects(
      () => registry.execute("social_read_feed", {}, { memberId: "did-member-1", scopes: [] }),
      /switched off by the household's owner/,
    );
    assert.ok(rows.some((row) => row.type === "tool-refusal" && row.detail.gate === SOCIAL_GATE_KEY));
    // The live flip: the next composition declares with no restart.
    enabled = true;
    assert.equal((await registry.list({ memberId: "did-member-1", scopes: [] })).length, 4);
  });

  test("read tools ride the injected surface with the acting member and the tool attribution", async () => {
    const surface = fakeSurface({ memberships: [{ did: "did-member-1", networkId: "net-1", role: "member" }] });
    const audit = { record: async () => ({}) };
    const gates = { enabled: async () => true };
    const registry = registerFamily({ surface, audit, gates });
    const timeline = await registry.execute("social_read_feed", {}, { memberId: "did-member-1", scopes: [] });
    assert.equal(timeline.posts[0].text, "Pics from the lake");
    const search = await registry.execute("social_read_feed", { query: "lake" }, { memberId: "did-member-1", scopes: [] });
    assert.equal(search.query, "lake");
    const groups = await registry.execute("social_read_groups", {}, { memberId: "did-member-1", scopes: [] });
    assert.equal(groups.groups[0].name, "Cousins");
    const group = await registry.execute("social_read_group", { groupId: "g1" }, { memberId: "did-member-1", scopes: [] });
    assert.equal(group.group.id, "g1");
    assert.deepEqual(
      surface.calls.map(([kind, input]) => [kind, input.agentTool]),
      [
        ["timeline", "social_read_feed"],
        ["search", "social_read_feed"],
        ["groupList", "social_read_groups"],
        ["groupRead", "social_read_group"],
      ],
    );
    assert.ok(surface.calls.every(([, input]) => input.did === "did-member-1"));
  });

  test("the draft handoff validates plain language and never stores the draft", async () => {
    const surface = fakeSurface({ memberships: [{ did: "did-member-1", networkId: "net-1", role: "member" }] });
    const audit = { record: async () => ({}) };
    const gates = { enabled: async () => true };
    const registry = registerFamily({ surface, audit, gates });
    await assert.rejects(
      () => registry.execute("social_draft_post", {}, { memberId: "did-member-1", scopes: [] }),
      /A draft needs some text to hand over/,
    );
    await assert.rejects(
      () => registry.execute("social_draft_post", { text: "   " }, { memberId: "did-member-1", scopes: [] }),
      /A draft needs some text to hand over/,
    );
    const handed = await registry.execute("social_draft_post", { text: "See you Sunday at noon!" }, { memberId: "did-member-1", scopes: [] });
    assert.deepEqual(handed, { handed: true, text: "See you Sunday at noon!", groupId: null, posted: false, note: "The compose surface holds your draft — review it and post it yourself; I never post." });
    const targeted = await registry.execute("social_draft_post", { text: "Cousins dinner?", groupId: "g1" }, { memberId: "did-member-1", scopes: [] });
    assert.equal(targeted.groupId, "g1");
    assert.ok(surface.calls.some(([kind, input]) => kind === "draftHandoff" && input.text === "See you Sunday at noon!"));
  });

  test("the handoff target carries the compose surface's own refusals (unknown group, non-member)", async () => {
    const surface = fakeSurface({ memberships: [{ did: "did-member-1", networkId: "net-1", role: "member" }] });
    surface.groupRead = surface.draftHandoff = null;
    const rows = [];
    const audit = { record: async (row) => rows.push(row) };
    const gates = { enabled: async () => true };
    const registry = new ToolRegistry();
    for (const impl of createSocialTools({
      social: {
        networks: surface.networks,
        timeline: surface.timeline,
        search: surface.search,
        groupList: surface.groupList,
        draftHandoff: async () => {
          const error = new Error("Only members of the group can post into it.");
          error.code = "E_GROUP_NOT_MEMBER";
          throw error;
        },
      },
      audit,
    })) {
      registry.register(createGatedTool({ tool: impl, gates, audit }));
    }
    await assert.rejects(
      () => registry.execute("social_draft_post", { text: "hi", groupId: "g-other" }, { memberId: "did-member-1", scopes: [] }),
      (error) => error.code === "E_NOT_PERMITTED" && /Only members of the group can post into it/.test(error.message),
    );
    assert.equal(rows.length, 1, "the refusal lands the audited row with agent attribution");
    assert.equal(rows[0].detail.tool, "social_draft_post");
  });

  test("the family assembles through the module's shared path when only the social surface is wired", async () => {
    const surface = fakeSurface({ memberships: [{ did: "did-member-1", networkId: "net-1", role: "member" }] });
    const { mod } = (function build() {
      const store = createMemoryStore();
      const mod = assembleAgentModule(store, {
        socialSurface: surface,
      });
      return { mod };
    })();
    const names = (await mod.toolRegistry.list({ memberId: "did-member-1", scopes: [] })).map((t) => t.name);
    assert.deepEqual(names.filter((n) => n.startsWith("social_")).sort(),
      ["social_draft_post", "social_read_feed", "social_read_group", "social_read_groups"]);
  });

  test("the delegation service carries the family where the home surface is wired", async () => {
    const surface = fakeSurface({ memberships: [{ did: "did-member-1", networkId: "net-1", role: "member" }] });
    const audit = { record: async () => ({}) };
    const gates = { enabled: async () => true, surface: async () => ({ families: [], history: [] }) };
    const homeSurface = {
      homes: async () => [{ homeId: "h1", name: "Cabin", accessClass: "owner-membership", scopes: null }],
      status: async () => ({}),
      listDevices: async () => ({ devices: [] }),
      sendCommand: async () => ({}),
      runScene: async () => ({}),
      reviewEvents: async () => ({ events: [] }),
    };
    const delegation = new ToolDelegationService({ surface: homeSurface, audit, gates, social: createSocialTools({ social: surface, audit }) });
    const names = (await delegation.registry.list({ memberId: "did-member-1", scopes: [] })).map((t) => t.name);
    assert.deepEqual(names.filter((n) => n.startsWith("social_")).sort(),
      ["social_draft_post", "social_read_feed", "social_read_group", "social_read_groups"]);
  });
});
