// PORCH-189: the owner tool gates at the module level — one ToolGate
// document per family, the composition at the registry seam (a disabled
// family never declares, a direct call refuses with plain language and an
// audited row), flips applying on the next resolve with no restart, and
// the delegation law composing underneath (gates decide existence, scopes
// decide reach).

import { test } from "node:test";
import assert from "node:assert/strict";

import { ToolRegistry } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";

function gatedProofTool({ calls = [] } = {}) {
  return {
    name: "web_search",
    gateKey: "search",
    description: "Search the web",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    run: async (args, authority) => {
      calls.push({ query: args.query, memberId: authority.memberId });
      return { ok: true, query: args.query };
    },
  };
}

test("owner gates: every family of record renders enabled by default with its empty flip history", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  const gates = hub.mod.toolGateService;
  const surface = await gates.surface();
  assert.deepEqual(
    surface.families.map((f) => f.toolKey).sort(),
    ["code", "fetch", "image", "jobs", "pdf", "reader", "search", "social", "workspace"],
  );
  assert.deepEqual(surface.history, []);
});

test("owner gates: a disabled family never declares (allowed false) and a direct call refuses plainly with an audited row", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  const gates = hub.mod.toolGateService;
  await gates.set({ actorDid: "did:porch:admin", toolKey: "search", enabled: false });
  const calls = [];
  const registry = new ToolRegistry();
  registry.register(hub.mod.gateTool(gatedProofTool({ calls })));
  const context = { memberId: "did:porch:member" };

  // Declaration: the disabled family leaves the declared set entirely —
  // never advertised, never seen by the model.
  const declared = (await registry.list(context)).map((t) => t.name);
  assert.deepEqual(declared, []);

  // The backstop: a direct call against the disabled family refuses.
  const refusal = registry.execute("web_search", { query: "weather" }, { memberId: "did:porch:member", scopes: [] });
  await assert.rejects(() => refusal, /switched off/);
  const rows = (await hub.mod.auditService.list({ limit: 50 })).rows;
  const gateRow = rows.find((r) => r.type === "tool-refusal");
  assert.ok(gateRow, "the gate refusal is audited");
  assert.equal((gateRow.detail ?? {}).gate, "search");
  assert.match(String((gateRow.detail ?? {}).reason), /owner right now/);
  assert.equal(calls.length, 0, "the disabled family's run never executed");
});

test("owner gates: the flip lands an audit row and applies on the next resolve with no restart", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  const gates = hub.mod.toolGateService;
  const calls = [];
  const registry = new ToolRegistry();
  registry.register(hub.mod.gateTool(gatedProofTool({ calls })));
  const context = { memberId: "did:porch:member" };

  assert.deepEqual((await registry.list(context)).map((t) => t.name), ["web_search"]);

  const flip = await gates.set({ actorDid: "did:porch:admin", toolKey: "search", enabled: false });
  assert.equal(flip.enabled, false);
  const rows = (await hub.mod.auditService.list({ limit: 50 })).rows;
  const auditRow = rows.find((r) => r.type === "tool-gate-flip");
  assert.ok(auditRow, "the flip lands an audit row");
  assert.deepEqual((auditRow.detail ?? {}).toolKey, "search");
  assert.equal((auditRow.detail ?? {}).from, true);
  assert.equal((auditRow.detail ?? {}).to, false);

  // Live: the SAME registry, next resolve, no restart — the tool is gone.
  assert.deepEqual((await registry.list(context)).map((t) => t.name), []);

  // And back on: it re-appears on the next resolve.
  await gates.set({ actorDid: "did:porch:admin", toolKey: "search", enabled: true });
  assert.deepEqual((await registry.list(context)).map((t) => t.name), ["web_search"]);
});

test("owner gates: gates compose with the delegation law underneath — an enabled tool still only runs inside the member's scopes", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  const calls = [];
  let scopeVerdict = false;
  const registry = new ToolRegistry();
  registry.register(
    hub.mod.gateTool({
      ...gatedProofTool({ calls }),
      allowed: (_context) => scopeVerdict,
    }),
  );
  const context = { memberId: "did:porch:member" };

  // Enabled gate + beyond-scope member: the tool never declares (gates
  // decide existence, scopes decide reach — no tool family carries its own
  // permission logic).
  assert.deepEqual((await registry.list(context)).map((t) => t.name), []);

  scopeVerdict = true;
  assert.deepEqual((await registry.list(context)).map((t) => t.name), ["web_search"]);

  // And the execution path keeps the run behind the tool's own run.
  const result = await registry.execute("web_search", { query: "s" }, { memberId: "did:porch:member", scopes: [] });
  assert.deepEqual(result, { ok: true, query: "s" });
  assert.equal(calls.length, 1);
});

test("owner gates: unknown family keys refuse, non-admin flips refuse, equal flips land no row", async () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  const gates = hub.mod.toolGateService;
  await assert.rejects(
    () => gates.set({ actorDid: "did:porch:admin", toolKey: "home", enabled: false }),
    /Unknown tool family/,
  );
  await assert.rejects(
    () => gates.set({ actorDid: "did:porch:member", toolKey: "search", enabled: false }),
    /Only the hub admin/,
  );
  // An equal flip is a no-op that lands no flip row.
  await gates.set({ actorDid: "did:porch:admin", toolKey: "search", enabled: true });
  const rows = (await hub.mod.auditService.list({ limit: 50 })).rows;
  assert.deepEqual(rows, []);
  // The surface names the family state and its history reads clean.
  const surface = await gates.surface();
  assert.equal(surface.families.find((f) => f.toolKey === "search").runnable, true);
});

test("gated registration requires the contract of record — an off-contract gate key refuses", () => {
  const hub = makeAgentHub({ admins: ["did:porch:admin"] });
  assert.throws(
    () => hub.mod.gateTool({ name: "custom_tool", run: async () => ({}) }),
    /family gate of record/,
  );
});
