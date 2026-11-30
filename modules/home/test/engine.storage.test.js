// PORCH-171: the storage question's hub relay (paired with PORCH-I-008
// PRD 2's wizard consuming contract). The wizard consumes the engine
// console's validated setup plane of record (PORCH-136: GET /api/storage,
// POST /api/storage/test, PUT /api/storage with its write-test); the hub
// carries the family app's traffic to it and never reimplements the
// machinery. Here: the owner gate on every path, the verbatim relay
// (status read, write-test passthrough, configure refusing with the
// engine's own reason), the device-signed configure envelope, and the
// fail-closed states when the engine connection of record is absent.
import test from "node:test";
import assert from "node:assert/strict";

import { homeFixture, createHomeFor } from "./helpers/home.fixture.js";

/* ---- the engine double: records every storageConsole relay call ---- */

function fakeEngineStorageConsole({ statusAnswer = null, testAnswer = null, configureAnswer = null } = {}) {
  const calls = [];
  return {
    calls,
    async storageConsole(input) {
      calls.push(input);
      const { method = "GET", path = "" } = input ?? {};
      if (method === "POST" && path === "test") {
        return testAnswer ?? { status: 200, body: { ok: true, location: input?.body?.location } };
      }
      if (method === "PUT") return configureAnswer ?? { status: 201, body: { configured: true } };
      return statusAnswer ?? { status: 200, body: { configured: false, state: "not-configured", primary: null } };
    },
  };
}

function fixture(engineOptions = {}) {
  const engine = fakeEngineStorageConsole(engineOptions);
  const fx = homeFixture({ engine });
  return { fx, engine };
}

async function wire(fx) {
  const owner = fx.identity();
  const member = fx.identity("did:porch:test-member");
  const home = await createHomeFor(fx, owner);
  return { owner, member, home };
}

test("status is the owner-gated GET relay — a member is refused", async () => {
  const { fx, engine } = fixture();
  const { owner, member, home } = await wire(fx);

  const answer = await fx.mod.engineStorageService.status({ accessToken: owner.token, homeId: home._id });
  assert.equal(answer.configured, false);
  assert.equal(answer.state, "not-configured");
  assert.deepEqual(engine.calls, [{ method: "GET" }]);

  await assert.rejects(
    () => fx.mod.engineStorageService.status({ accessToken: member.token, homeId: home._id }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
});

test("testLocation relays the engine's write-test verbatim; an empty location refuses plainly", async () => {
  const { fx } = fixture({
    testAnswer: { status: 200, body: { ok: false, reason: "permission denied" } },
  });
  const { owner, home } = await wire(fx);

  const refusal = await fx.mod.engineStorageService.testLocation({ accessToken: owner.token, homeId: home._id, location: "/Volumes/Recordings" });
  assert.deepEqual(refusal, { ok: false, reason: "permission denied" });

  await assert.rejects(
    () => fx.mod.engineStorageService.testLocation({ accessToken: owner.token, homeId: home._id, location: "" }),
    (error) => error.code === "E_VALIDATION",
  );
});

test("configure is the signed owner write — the engine's refusal passes back verbatim, nothing is invented", async () => {
  const { fx } = fixture({
    configureAnswer: { status: 422, body: { error: "storage location test failed: permission denied" } },
  });
  const { owner, home } = await wire(fx);

  await assert.rejects(
    () => fx.mod.engineStorageService.configure({
      accessToken: owner.token,
      homeId: home._id,
      ...owner.write({ primary: "/Volumes/Broken" }),
    }),
    (error) => {
      assert.equal(error.code, "E_STORAGE_REFUSED");
      assert.equal(error.message, "storage location test failed: permission denied");
      return true;
    },
  );

  // A missing signature never reaches the relay.
  await assert.rejects(
    () => fx.mod.engineStorageService.configure({
      accessToken: owner.token,
      homeId: home._id,
      payload: { primary: "/Volumes/Recordings" },
      signature: "",
    }),
    (error) => ["E_SIGNATURE_REQUIRED", "E_SIGNATURE_INVALID", "E_MUST_SIGN_IN"].includes(error.code),
  );
});

test("an accepted owner answer lands configured, primary and failover carried through — audited", async () => {
  const { fx, engine } = fixture();
  const { owner, home } = await wire(fx);

  const answer = await fx.mod.engineStorageService.configure({
    accessToken: owner.token,
    homeId: home._id,
    ...owner.write({ primary: "/Volumes/Recordings", failover: "/Volumes/Spare", eventRetentionDays: 14 }),
  });
  assert.equal(answer.configured, true);
  const relayCall = engine.calls.find((call) => call.method === "PUT");
  assert.deepEqual(relayCall.body, { primary: "/Volumes/Recordings", failover: "/Volumes/Spare", eventRetentionDays: 14 });
  // The audit law carries: the actor who issued the signed write lands in the trail.
  const rows = await fx.collection("home_audit").find({ homeId: home._id });
  const configured = (rows ?? []).find((row) => row?.detail?.kind === "storage" && row?.detail?.action === "configure");
  assert.ok(configured, "the configure lands an audit row");
  assert.equal(configured.actorIdentityRef, owner.did);
  assert.equal(configured.outcome, "configured");
  assert.ok(configured.deviceSignature, "the member-issued signature rides the audit row");
});

test("an absent engine seam fails closed on the status path with the wizard's step-one pointer", async () => {
  const fx = homeFixture({});
  const owner = fx.identity();
  const home = await createHomeFor(fx, owner);

  await assert.rejects(
    () => fx.mod.engineStorageService.status({ accessToken: owner.token, homeId: home._id }),
    (error) => {
      assert.equal(error.code, "E_ENGINE_UNPAIRED");
      assert.match(error.message, /Connect the camera engine first/);
      return true;
    },
  );
});
