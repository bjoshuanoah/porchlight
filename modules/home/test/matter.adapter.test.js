import { test } from "node:test";
import assert from "node:assert/strict";
import { OnOffClient } from "@matter/main/behaviors/on-off";
import { LevelControlClient } from "@matter/main/behaviors/level-control";
import { MatterAdapter } from "../src/services/matter.adapter.js";

function matterPeer() {
  const callbacks = new Map();
  const state = new Map([
    [OnOffClient, { onOff: false }],
    [LevelControlClient, { currentLevel: 42 }],
  ]);
  const endpoint = {
    behaviors: { has: (behavior) => state.has(behavior) },
    stateOf: (behavior) => state.get(behavior),
    eventsOf: (_behavior) => ({
      onOff$Changed: { on: (callback) => callbacks.set("onOff", callback) },
      currentLevel$Changed: { on: (callback) => callbacks.set("currentLevel", callback) },
    }),
    commandsOf: (behavior) => behavior === OnOffClient ? {
      on: async () => { state.get(OnOffClient).onOff = true; },
      off: async () => { state.get(OnOffClient).onOff = false; },
    } : {
      moveToLevel: async ({ level }) => { state.get(LevelControlClient).currentLevel = level; },
    },
  };
  const peer = {
    id: "peer-1",
    lifecycle: { isCommissioned: false, isConnected: true },
    parts: { values: () => [] },
    ...endpoint,
    delete: async () => { peer.deleted = true; },
    decommission: async () => { peer.decommissioned = true; },
    start: async () => {},
    commission: async (options) => { peer.options = options; peer.lifecycle.isCommissioned = true; },
  };
  return { peer, state, callbacks };
}

function fixture({ failCommission = false } = {}) {
  const { peer, state, callbacks } = matterPeer();
  const controller = {
    peers: {
      forDescriptor: async ({ addresses }) => { controller.addresses = addresses; return peer; },
      commission: async () => {},
    },
    close: async () => {},
  };
  if (failCommission) peer.commission = async () => { throw new Error("Pairing code was rejected"); };
  return { adapter: new MatterAdapter({ controller, now: () => "2026-12-13T12:00:00Z" }), controller, peer, state, callbacks };
}

test("Matter commissioning consumes the transient code, reads capabilities/state before onboarding, and controls through read-back", async () => {
  const fx = fixture();
  const phases = [];
  const commissioned = await fx.adapter.commission({ address: "192.168.1.44:5540", pairingCode: "12345678901", onProgress: (phase) => phases.push(phase) });

  assert.deepEqual(fx.controller.addresses, [{ ip: "192.168.1.44", port: 5540, type: "udp" }]);
  assert.deepEqual(fx.peer.options, { pairingCode: "12345678901", autoSubscribe: true });
  assert.deepEqual(commissioned.capabilities, ["switch", "light"]);
  assert.deepEqual(commissioned.state, { on: false, level: 42 });
  assert.equal(commissioned.at, "2026-12-13T12:00:00Z");
  assert.deepEqual(phases, ["pairing", "setting-up", "confirming", "confirmed"]);

  const result = await fx.adapter.send({ device: { name: "Lamp", adapter: { binding: commissioned.binding } }, command: "turnOn" });
  assert.deepEqual(result.state, { on: true, level: 42 });
  assert.equal(result.at, "2026-12-13T12:00:00Z");
  assert.equal(fx.adapter.supportsCommand({ device: { capabilities: ["light"] }, command: "setLevel:128" }), true);
  assert.equal(fx.adapter.supportsCommand({ device: { capabilities: ["light"] }, command: "setLevel:255" }), false);
  const dimmed = await fx.adapter.send({ device: { name: "Lamp", adapter: { binding: commissioned.binding } }, command: "setLevel:128" });
  assert.deepEqual(dimmed.state, { on: true, level: 128 });
  await assert.rejects(() => fx.adapter.commission({ address: "192.168.1.44:5540", pairingCode: "12345678901" }), { code: "E_MATTER_ALREADY_COMMISSIONED" });
});

test("Matter attribute reports deliver device state changes through the adapter reporting seam", async () => {
  const fx = fixture();
  const reports = [];
  fx.adapter.onReport((report) => reports.push(report));
  const commissioned = await fx.adapter.commission({ address: "192.168.1.45:5540", pairingCode: "12345678901" });

  fx.state.get(OnOffClient).onOff = true;
  fx.callbacks.get("onOff")();
  assert.deepEqual(reports, [{ deviceRef: commissioned.binding, state: { on: true }, source: "physical" }]);
});

test("a failed Matter pairing removes the uncommissioned peer and never creates an adapter binding", async () => {
  const fx = fixture({ failCommission: true });
  await assert.rejects(
    () => fx.adapter.commission({ address: "192.168.1.46:5540", pairingCode: "12345678901" }),
    (error) => error.code === "E_MATTER_WRONG_CODE" && /check the code/i.test(error.message),
  );
  assert.equal(fx.peer.deleted, true);
  assert.equal(fx.peer.decommissioned, undefined);
  await assert.rejects(
    () => fx.adapter.readState({ device: { name: "Lamp", adapter: { binding: "matter:not-joined" } } }),
    (error) => error.code === "E_DEVICE_UNREACHABLE",
  );
});
