import test from "node:test";
import assert from "node:assert/strict";
import { SurfaceVisibilityService } from "../src/services/surface-visibility.service.js";

function fixture() {
  let config = { home: false, security: false };
  const audit = [];
  const events = [];
  const service = new SurfaceVisibilityService({
    readConfig: async () => config,
    writeConfig: async (next) => { config = { ...next }; },
    audit: { record: async (row) => audit.push(row) },
    realtime: { broadcastControl: async (networkId, event) => events.push({ networkId, event }) },
    now: () => "2026-12-13T12:00:00.000Z",
  });
  return { service, audit, events, config: () => config };
}

test("PORCH-186: each owner flip persists independently, audits all fields, and emits an ephemeral live update", async () => {
  const fx = fixture();
  const home = await fx.service.set({ networkId: "net-a", did: "did:owner", surface: "home", enabled: true });
  assert.deepEqual(home, { home: true, security: false });
  assert.deepEqual(fx.config(), { home: true, security: false });
  assert.deepEqual(fx.audit[0], {
    networkId: "net-a", did: "did:owner", action: "surface_visibility",
    detail: { actor: "did:owner", surface: "home", old: false, new: true, timestamp: "2026-12-13T12:00:00.000Z" },
  });
  assert.deepEqual(fx.events[0], {
    networkId: "net-a",
    event: { type: "surface.visibility.updated", content: { surface: "home", enabled: true }, createdAt: "2026-12-13T12:00:00.000Z" },
  });
  const security = await fx.service.set({ networkId: "net-a", did: "did:owner", surface: "security", enabled: true });
  assert.deepEqual(security, { home: true, security: true });
  assert.equal(fx.audit.length, 2);
  assert.equal(fx.events.length, 2);
});

test("PORCH-186: invalid changes are rejected before config, audit, or live event mutation", async () => {
  const fx = fixture();
  await assert.rejects(
    fx.service.set({ networkId: "net-a", did: "did:owner", surface: "agent", enabled: true }),
    { code: "E_SURFACE_VISIBILITY_INVALID" },
  );
  await assert.rejects(
    fx.service.set({ networkId: "net-a", did: "did:owner", surface: "security", enabled: "yes" }),
    { code: "E_SURFACE_VISIBILITY_INVALID" },
  );
  assert.deepEqual(fx.config(), { home: false, security: false });
  assert.deepEqual(fx.audit, []);
  assert.deepEqual(fx.events, []);
});
