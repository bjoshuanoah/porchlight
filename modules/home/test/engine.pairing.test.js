// PORCH-170: the engine↔hub pairing flow of record (paired with PORCH-I-009
// PRD 14 / TS 14). Here: the owner-gated scan (name + live health, no
// address entry), the confirm-once pair (mint → exchange → write through
// the injected config seam → live verify, device-signed and audited), the
// owner-gated audited teardown, the family-facing connection states
// (unpaired/connected/degraded), and the machine-local CLI fallback
// resolved by walking the discovered engines with the pairing code.
import test from "node:test";
import assert from "node:assert/strict";

import { homeFixture, createHomeFor } from "./helpers/home.fixture.js";

/* ---- fake transport seams (the hub injects browse + client + config) ---- */

function fakeBrowse(engines = []) {
  const calls = { scans: 0 };
  return {
    calls,
    size: 1,
    scan: async () => {
      calls.scans += 1;
      return {
        engines: engines.map((engine) => ({ ...engine })),
        scans: [{ source: "porchlight-engine", ok: true, detail: `${engines.length} engine announcement(s) answered` }],
      };
    },
  };
}

function fakeEngineClient({ acceptResult = null, verify = { verified: true }, liveness = { state: "reachable", name: "Garage Mac" }, claimImpl = null } = {}) {
  const calls = { accept: [], claim: [], verify: [], liveness: [] };
  return {
    calls,
    async liveness(engine) {
      calls.liveness.push({ key: engine?.id ?? engine?.host ?? null });
      return typeof liveness === "function" ? liveness(engine) : liveness;
    },
    async claim(engine, { code }) {
      calls.claim.push({ engineId: engine.id, code });
      if (claimImpl) return claimImpl(engine, code);
      return { ok: true, engineId: engine.id, name: engine.name ?? "Garage Mac" };
    },
    async accept(engine, { code, secret }) {
      calls.accept.push({ engineId: engine.id, code, secret });
      if (acceptResult) return acceptResult;
      // The default engine answers the exchange OK and offers its LAN
      // usable connection points for a loopback hub.
      return {
        ok: true,
        engineId: engine.id,
        name: engine.name ?? "Garage Mac",
        baseUrl: `http://127.0.0.1:${engine.port + 1}`,
        busUrl: "mqtt://127.0.0.1:1883",
      };
    },
    async verifyHealth(engine, { secret }) {
      calls.verify.push({ engineId: engine.id, secret });
      return verify;
    },
  };
}

function fakeEngineConfig() {
  const calls = { writes: [], readCount: 0 };
  let engine = null;
  return {
    calls,
    read: () => {
      calls.readCount += 1;
      return engine;
    },
    write: async (next) => {
      calls.writes.push(next === null ? null : { ...next });
      engine = next === null ? null : { ...next };
      return engine;
    },
  };
}

const ANNOUNCED = [
  { id: "eng_1", name: "Garage Mac", host: "192.168.1.40", port: 8970, health: { reachable: true, state: "healthy", summary: "running" } },
  { id: "eng_2", name: "Attic Mini", host: "192.168.1.41", port: 8970, health: { reachable: true, state: "healthy", summary: "running — no cameras set up yet" } },
];

function fixture({ engines = ANNOUNCED, browse = null, client = null, claimImpl = null, verify = undefined, liveness = undefined, machineOwner = "default" } = {}) {
  const machineRef = { value: null };
  const fx = homeFixture({
    enginePairing: {
      browse: browse ?? fakeBrowse(engines),
      client: client
        ?? fakeEngineClient({ claimImpl, ...(verify !== undefined ? { verify } : {}), ...(liveness !== undefined ? { liveness } : {}) }),
      engineConfig: fakeEngineConfig(),
      machineOwner: machineOwner === "default"
        ? async () => machineRef.value
        : machineOwner,
    },
  });
  fx.machineRef = machineRef;
  return fx;
}

/** Wire a fixture up to a paired owner/home and expose the injected seams. */
async function wire(fx) {
  const owner = fx.identity();
  const home = await createHomeFor(fx, owner);
  fx.machineRef.value = { did: owner.did, homeId: String(home._id) };
  const service = fx.mod.enginePairingService;
  // The deps ride the service's own fields (injected at construction) —
  // assertion-only reach, no production state.
  return { fx, owner, home, service, seams: { client: service.client, config: service.engineConfig } };
}

async function auditActionsOf(fx, homeId) {
  const page = await fx.mod.auditService.list({ homeId: String(homeId) });
  return page.events;
}

test("ac-1: the owner's scan lists announced engines by name and live health — no address entry and one audit row", async () => {
  const { fx, owner, home, service } = await wire(fixture());
  const result = await service.scan({ accessToken: owner.token, homeId: home._id });
  assert.equal(result.engines.length, 2);
  const row = result.engines[0];
  assert.equal(row.id, "eng_1");
  assert.equal(row.name, "Garage Mac");
  assert.equal(row.health.reachable, true);
  assert.equal(row.health.state, "healthy");
  // The family surface never carries address vocabulary — the announced
  // host renders nowhere in the scan rows.
  assert.equal(JSON.stringify(result.engines).includes("192.168.1.40"), false, "announced hosts never render in the scan rows");
  assert.match(result.fallback.copy, /pairing code/i);
  const actions = await auditActionsOf(fx, home._id);
  const scanRow = actions.find((event) => event.type === "discovery" && event.detail?.kind === "engine");
  assert.ok(scanRow, "the scan earned its audit row");
  assert.equal(scanRow.outcome, "found");
});

test("ac-1: a member without the owner role never scans", async () => {
  const fx = fixture();
  const { owner, home } = await wire(fx);
  // A second device signed in as the same owner DID still fails the device-
  // signature gate below; here a stranger DID simply isn't a member.
  const stranger = fx.identity("did:porch:stranger");
  await assert.rejects(
    () => fx.mod.enginePairingService.scan({ accessToken: stranger.token, homeId: home._id }),
    (error) => ["E_NOT_PERMITTED", "E_HOME_NOT_FOUND", "E_MEMBER_UNKNOWN"].includes(error.code ?? ""),
    "non-members never reach the pairing scan",
  );
  void owner;
});

test("ac-1: discovery that never connected refuses with the named fallback", async () => {
  const fx = fixture({ browse: fakeBrowse([]), client: fakeEngineClient() });
  const service = fx.mod.enginePairingService;
  // The browse seam removed entirely: the scan fails closed and names the
  // pairing-code fallback.
  const bare = homeFixture({ enginePairing: { browse: null, client: fakeEngineClient(), engineConfig: fakeEngineConfig(), machineOwner: async () => null } });
  const ownerBare = bare.identity("did:porch:test-owner");
  const homeBare = await createHomeFor(bare, ownerBare);
  await assert.rejects(
    () => bare.mod.enginePairingService.scan({ accessToken: ownerBare.token, homeId: homeBare._id }),
    (error) => error.code === "E_ENGINE_SCAN_UNAVAILABLE"
      && /porchlight engine connect/.test(error.message)
      && !/\bhttp\b|\bport\b/i.test(error.message),
  );
  void fx;
  void service;
});

test("ac-2: the confirm-once pair mints, exchanges, writes through the config seam, and verifies live — one audit row", async () => {
  const { fx, owner, home, service, seams } = await wire(fixture());
  const result = await service.pair({
    accessToken: owner.token,
    homeId: home._id,
    ...owner.write({ engineId: "eng_1", code: "ABCD-1234" }),
  });
  assert.equal(result.state, "connected");
  assert.equal(result.verified, true);
  assert.equal(result.engine.name, "Garage Mac");
  // The exchange rode ONE call carrying the minted secret and the code.
  assert.equal(seams.client.calls.accept.length, 1);
  assert.equal(seams.client.calls.accept[0].code, "ABCD-1234");
  assert.match(seams.client.calls.accept[0].secret, /^[0-9a-f]{64}$/, "the bridge secret is a fresh 32-byte hex secret");
  // The write went through the config seam of record — never a hand edit.
  assert.equal(seams.config.calls.writes.length, 1);
  assert.equal(seams.config.calls.writes[0].baseUrl, "http://127.0.0.1:8971");
  assert.equal(seams.config.calls.writes[0].busUrl, "mqtt://127.0.0.1:1883");
  assert.equal(seams.config.calls.writes[0].secret, seams.client.calls.accept[0].secret);
  assert.equal(seams.config.calls.writes[0].statusUrl, "http://192.168.1.40:8970");
  // Verification of record: the health plane answering WITH the issued secret.
  assert.equal(seams.client.calls.verify[0].secret, seams.config.calls.writes[0].secret);
  const actions = await auditActionsOf(fx, home._id);
  const pairRow = actions.find((event) => event.type === "discovery" && event.detail?.action === "pair");
  assert.ok(pairRow, "the pairing audited");
  assert.equal(pairRow.outcome, "paired");
  assert.ok(pairRow.deviceSignature != null, "owner-issued calls carry the device signature");
});

test("ac-2: wrong, expired, and already-used codes refuse in family language and mutate nothing", async (t) => {
  for (const [engineCode, expectedCode, phrase] of [
    ["invalid", "E_ENGINE_CODE_INVALID", "doesn't match"],
    ["expired", "E_ENGINE_CODE_EXPIRED", "has expired"],
    ["used", "E_ENGINE_CODE_USED", "already used"],
  ]) {
    await t.test(`${engineCode} → ${expectedCode}`, async () => {
      const client = fakeEngineClient({ acceptResult: { ok: false, code: engineCode, message: "refused" } });
      const { owner, home, seams, service } = await wire(fixture({ client }));
      await assert.rejects(
        () => service.pair({
          accessToken: owner.token,
          homeId: home._id,
          ...owner.write({ engineId: "eng_1", code: "NOPE-0000" }),
        }),
        (error) => error.code === expectedCode && error.message.includes(phrase),
      );
      assert.deepEqual(seams.config.calls.writes, [], `no config write on a ${engineCode} code`);
    });
  }
});

test("ac-2: pairing verification failure lands degraded with the repair copy, write intact", async () => {
  const client = fakeEngineClient({ verify: { verified: false, state: "unreachable" } });
  const { owner, home, seams, service } = await wire(fixture({ client }));
  const result = await service.pair({
    accessToken: owner.token,
    homeId: home._id,
    ...owner.write({ engineId: "eng_1", code: "ABCD-1234" }),
  });
  assert.equal(result.state, "degraded");
  assert.equal(result.verified, false);
  assert.match(result.reason, /isn't answering after pairing/);
  assert.equal(seams.config.calls.writes.length, 1, "the connection of record still wrote (fail-closed states explain, not erase)");
});

test("ac-2: an engine that offers no connection point refuses before any write", async () => {
  const client = fakeEngineClient({ acceptResult: { ok: true, engineId: "eng_1", name: "Garage Mac", baseUrl: null, busUrl: null } });
  const { owner, home, seams, service } = await wire(fixture({ client }));
  await assert.rejects(
    () => service.pair({
      accessToken: owner.token,
      homeId: home._id,
      ...owner.write({ engineId: "eng_1", code: "ABCD-1234" }),
    }),
    (error) => error.code === "E_ENGINE_UNAVAILABLE",
  );
  assert.deepEqual(seams.config.calls.writes, []);
});

test("ac-4: the family status names every state; unpair is owner-gated, audited, and returns all-null", async () => {
  const client = fakeEngineClient();
  const { fx, owner, home, service, seams } = await wire(fixture({ client }));
  // Unpaired first.
  assert.deepEqual(
    await service.status({ accessToken: owner.token, homeId: home._id }),
    { state: "unpaired", engine: null, reason: null },
  );
  // Pair, then read connected live.
  await service.pair({ accessToken: owner.token, homeId: home._id, ...owner.write({ engineId: "eng_1", code: "ABCD-1234" }) });
  const paired = await service.status({ accessToken: owner.token, homeId: home._id });
  assert.equal(paired.state, "connected");
  assert.equal(paired.engine.name, "Garage Mac");
  // Engine stops answering → degraded, family language, repair path.
  client.liveness = async () => ({ state: "unreachable" });
  const degraded = await service.status({ accessToken: owner.token, homeId: home._id });
  assert.equal(degraded.state, "degraded");
  assert.match(degraded.reason, /isn't answering/);
  // Unpair (signed, owner) → all-null + audit.
  const result = await service.unpair({ accessToken: owner.token, homeId: home._id, ...owner.write({}) });
  assert.equal(result.state, "unpaired");
  assert.deepEqual(seams.config.calls.writes.at(-1), null, "teardown clears the seam to all-null");
  assert.equal((await service.status({ accessToken: owner.token, homeId: home._id })).state, "unpaired");
  const actions = await auditActionsOf(fx, home._id);
  assert.ok(actions.find((event) => event.type === "discovery" && event.detail?.action === "unpair" && event.outcome === "unpaired"), "the teardown audited");
  // A pre-pairing (hand-edit era) connection explains itself as degraded.
  await seams.config.write({ baseUrl: "http://127.0.0.1:8971", busUrl: null, secret: "hand-edit" });
  const legacy = await service.status({ accessToken: owner.token, homeId: home._id });
  assert.equal(legacy.state, "degraded");
  assert.match(legacy.reason, /reconnect/);
});

test("ac-4: a family member reads the connection state; the writes stay owner-only", async () => {
  const fx = fixture();
  const homeService = fx.mod.homeService;
  const owner = fx.identity();
  const member = fx.identity("did:porch:partner");
  const home = await (async () => {
    const created = await homeService.create({ accessToken: owner.token, ...owner.write({ name: "Fieldstone" }) });
    return created.home;
  })();
  // A real member row of record: members read the family surfaces.
  await fx.collection("home_members").insertOne({
    _id: "hm_partner",
    homeId: home._id,
    did: member.did,
    role: "member",
    addedBy: owner.did,
    createdAt: fx.now(),
  });
  const service = fx.mod.enginePairingService;
  // The member reads.
  const status = await service.status({ accessToken: member.token, homeId: home._id });
  assert.equal(status.state, "unpaired");
  // …and never writes: pair and unpair both refuse.
  await assert.rejects(
    () => service.unpair({ accessToken: member.token, homeId: home._id, ...member.write({}) }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
  await assert.rejects(
    () => service.pair({ accessToken: member.token, homeId: home._id, ...member.write({ engineId: "eng_1", code: "ABCD-1234" }) }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
});

test("ac-3: the machine-local connect walks the announcements with the code — the same mint → exchange → write", async () => {
  const claimImpl = (engine, code) => (code === "ABCD-1234" && engine.id === "eng_2" ? { ok: true, engineId: engine.id } : { ok: false, code: "invalid" });
  const client = fakeEngineClient({ claimImpl });
  const { seams, service } = await wire(fixture({ client, engines: [...ANNOUNCED].reverse() }));
  const result = await service.connectForMachine({ code: "ABCD-1234" });
  assert.equal(result.state, "connected");
  assert.equal(seams.client.calls.accept.length, 1);
  assert.equal(seams.client.calls.accept[0].engineId, "eng_2", "the code claimed exactly ONE engine");
  assert.equal(seams.config.calls.writes[0].secret, seams.client.calls.accept[0].secret);
  assert.equal(seams.config.calls.writes[0].baseUrl, "http://127.0.0.1:8971", "the exchange answered the hub's usable connection points");
});

test("ac-3: wrong codes over the CLI path refuse naming the state; a silent LAN answers not-found", async () => {
  const client = fakeEngineClient({ claimImpl: () => ({ ok: false, code: "invalid" }) });
  const { service: refused } = await wire(fixture({ client }));
  await assert.rejects(
    () => refused.connectForMachine({ code: "NOPE-0000" }),
    (error) => error.code === "E_ENGINE_CODE_INVALID" && /doesn't match/.test(error.message),
  );
  const { service: none } = await wire(fixture({ engines: [], client: fakeEngineClient() }));
  await assert.rejects(
    () => none.connectForMachine({ code: "ABCD-1234" }),
    (error) => error.code === "E_ENGINE_NOT_FOUND",
  );
});

test("ac-3 + ac-4: the machine-local path refuses closed without the hub's owner resolution", async () => {
  const fx = fixture({ machineOwner: async () => null });
  await assert.rejects(
    () => fx.mod.enginePairingService.connectForMachine({ code: "ABCD-1234" }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
  const bare = homeFixture({
    enginePairing: { browse: fakeBrowse(ANNOUNCED), client: fakeEngineClient(), engineConfig: fakeEngineConfig(), machineOwner: null },
  });
  await assert.rejects(
    () => bare.mod.enginePairingService.connectForMachine({ code: "ABCD-1234" }),
    (error) => error.code === "E_NOT_PERMITTED",
  );
});
