// PORCH-203: the home module's device-state and home-event seams of
// record — every CONFIRMED device-attribute change fans ONE event through
// the injected onDeviceStateChange seam (the shared jobs engine's
// device-state rules subscribe there); a freshly CREATED engine detection
// event (the dedup window's opening fact) fans through onHomeEvent with
// the camera ref and tracked class of record. A dead seam never blocks
// any state write or ingest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { homeFixture, createHomeFor, seedHomeDevices } from "./helpers/home.fixture.js";

test("device-state: a confirmed attribute change fans ONE event on the diff — a re-confirm of the same value fans nothing", async () => {
  const events = [];
  const fx = homeFixture({
    onDeviceStateChange: (event) => { events.push(event); },
  });
  const owner = fx.identity();
  const home = await createHomeFor(fx, owner);
  const { devices } = await seedHomeDevices(fx, owner, home);
  const lamp = devices.light;

  // The physical path: someone flips the wall switch on (a first-ever state
  // on a registered-stateless device carries no previous).
  await fx.mod.deviceService.reportState({ deviceId: lamp._id, state: { on: true }, source: "physical", at: "2026-11-26T10:00:00.000Z" });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    homeId: home._id,
    deviceId: lamp._id,
    attribute: "on",
    value: true,
    previous: null,
    at: "2026-11-26T10:00:00.000Z",
    source: "physical",
  });

  // The same value confirmed again — nothing fans (no phantom change).
  await fx.mod.deviceService.reportState({ deviceId: lamp._id, state: { on: true }, source: "physical", at: "2026-11-26T10:01:00.000Z" });
  assert.equal(events.length, 1);

  // The command path feeds the same seam: turning the lamp off emits the change
  // (the command's read-back carries no at — the hub clock stamps it).
  await fx.mod.deviceService.command({ accessToken: owner.token, homeId: home._id, deviceId: lamp._id, ...owner.write({ command: "turnOff" }) });
  assert.equal(events.length, 2);
  assert.deepEqual({ ...events[1], at: undefined }, {
    homeId: home._id,
    deviceId: lamp._id,
    attribute: "on",
    value: false,
    previous: true,
    at: undefined,
    source: "command",
  });

  // A first-ever state on a stateless device carries no previous.
  await fx.mod.deviceService.reportState({ deviceId: devices.outdoor._id, state: { on: true }, source: "physical", at: "2026-11-26T10:02:00.000Z" });
  assert.equal(events.length, 3);
  assert.deepEqual([events[2].attribute, events[2].value, events[2].previous, events[2].homeId], ["on", true, null, home._id]);
});

test("device-state: a dead seam never blocks the state write", async () => {
  const fx = homeFixture({
    onDeviceStateChange: () => { throw new Error("the seam is down"); },
  });
  const owner = fx.identity();
  const home = await createHomeFor(fx, owner);
  const { devices } = await seedHomeDevices(fx, owner, home);
  const reported = await fx.mod.deviceService.reportState({ deviceId: devices.light._id, state: { on: true }, source: "physical", at: "2026-11-26T10:00:00.000Z" });
  assert.deepEqual(reported.device.lastKnownState, { on: true });
  const list = await fx.mod.deviceService.list({ accessToken: owner.token, homeId: home._id });
  assert.ok(list.devices.some((device) => device._id === devices.light._id && device.lastKnownState.on === true));
});

test("home-event: a freshly CREATED detection event fans the camera ref and class of record — updates inside the dedup window fan nothing", async () => {
  let engineHandler = null;
  const homeEvents = [];
  const fx = homeFixture({
    onEngineEvent: (register) => { engineHandler = register; },
    onHomeEvent: (event) => { homeEvents.push(event); },
  });
  const owner = fx.identity();
  const home = await createHomeFor(fx, owner);
  await seedHomeDevices(fx, owner, home);
  // One registered camera: the association joins engineCameraId → homeId.
  await fx.collection("cameras").insertOne({
    _id: "cam_doc_1",
    homeId: home._id,
    engineCameraId: "cam_guest_driveway",
    name: "Guest driveway",
    createdAt: "2026-11-26T09:00:00.000Z",
  });
  assert.equal(typeof engineHandler, "function");

  // The dedup window sweeps against the hub's own clock — the facts ride
  // in with wall-clock epoch seconds.
  const t0 = Math.floor(Date.now() / 1000);
  const answer = await engineHandler({ camera: "cam_guest_driveway", trackId: "trk_1", cls: "vehicle", conf: 0.9, t: t0 });
  assert.equal(answer.created, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(homeEvents.length, 1);
  assert.equal(homeEvents[0].homeId, home._id);
  assert.equal(homeEvents[0].cameraRef, "cam_guest_driveway");
  assert.equal(homeEvents[0].cls, "vehicle");
  assert.equal(homeEvents[0].event, answer.event._id);

  // The same track arriving inside the dedup window updates the open event —
  // the fan-out stays quiet (no phantom re-fire of the rule).
  const merged = await engineHandler({ camera: "cam_guest_driveway", trackId: "trk_1", cls: "vehicle", conf: 0.8, t: t0 + 30 });
  assert.equal(merged.created, false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(homeEvents.length, 1);
});
