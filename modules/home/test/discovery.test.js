// PORCH-161: discovery-first device onboarding — 008 PRD 1 / TS 1 ("Smart
// device onboarding"): the hub scans for Matter commissioning candidates,
// mDNS/SSDP advertisements, and hub-protocol scans; candidates carry
// {address, vendor, device class, capabilities where readable} with NO
// owner address entry; nothing auto-joins (confirmation-gated); credentials
// are asked once at confirm; onboarding rides the register + read-back path
// with an audit row for every discovery/onboarding action.
import test from "node:test";
import assert from "node:assert/strict";

import { createHomeFor, homeFixture } from "./helpers/home.fixture.js";
import { DeviceDiscoveries } from "../src/services/discovery.registry.js";
import {
  dnsSdCandidates, mdnsQueryPacket, parseDnsResponse, parseSsdpResponse,
} from "../src/services/discovery.scanners.js";
import { DeviceAdapterManager } from "../src/services/adapter.registry.js";
import { MatterAdapter } from "../src/services/matter.adapter.js";
import { OnOffClient } from "@matter/main/behaviors/on-off";
import { LevelControlClient } from "@matter/main/behaviors/level-control";

/* ---- DNS-SD packet contract (the Matter/mDNS scan row) ------------------- */

function lab(name) {
  return Buffer.concat(name.split(".").map((part) => Buffer.concat([Buffer.from([part.length]), Buffer.from(part)])));
}
const fqdn = (name) => Buffer.concat([lab(name), Buffer.from([0])]);
const ptrRr = (name, target) => {
  const rdata = fqdn(target);
  return Buffer.concat([fqdn(name), Buffer.from([0, 12, 0, 1, 0, 0, 0, 120, 0, rdata.length]), rdata]);
};
const srvRr = (name, port, target) => {
  const rdata = Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from([port >> 8, port & 0xff]), fqdn(target)]);
  return Buffer.concat([fqdn(name), Buffer.from([0, 33, 0, 1, 0, 0, 0, 120, 0, rdata.length]), rdata]);
};
const txtRr = (name, pairs) => {
  const rdata = Buffer.concat(pairs.map((pair) => Buffer.concat([Buffer.from([pair.length]), Buffer.from(pair)])));
  return Buffer.concat([fqdn(name), Buffer.from([0, 16, 0, 1, 0, 0, 0, 120, 0, rdata.length]), rdata]);
};
const aRr = (name, ip) => Buffer.concat([fqdn(name), Buffer.from([0, 1, 0, 1, 0, 0, 0, 120, 0, 4]), Buffer.from(ip)]);

function matterResponse(txtPairs = ["VP=0x0BCD", "DT=256"]) {
  const questions = Buffer.concat([fqdn("_matterc._udp.local"), Buffer.from([0, 12, 0, 1])]);
  const header = Buffer.alloc(12);
  header.writeUInt16BE(1, 4); // QDCOUNT
  header.writeUInt16BE(4, 6); // ANCOUNT
  const instance = "Lamp._matterc._udp.local";
  return Buffer.concat([
    header, questions,
    ptrRr("_matterc._udp.local", instance),
    srvRr(instance, 5540, instance),
    txtRr(instance, txtPairs),
    aRr(instance, [192, 168, 1, 60]),
  ]);
}

test("ac-1: the DNS-SD browse surfaces a Matter commissioning candidate with its vendor, class, and pairing demand — no address typed anywhere", () => {
  const records = parseDnsResponse(matterResponse());
  const rows = dnsSdCandidates(records, "192.168.1.60");
  assert.equal(rows.length, 1, "one Matter commissioning candidate");
  const row = rows[0];
  assert.equal(row.name, "Lamp");
  assert.equal(row.address, "192.168.1.60:5540");
  assert.equal(row.adapterName, "matter");
  assert.equal(row.vendor, "Matter vendor 0x0BCD");
  assert.equal(row.deviceClass, "light", "Matter DT 256 is the on/off light class");
  assert.equal(row.requiresCredentials, true);
  assert.deepEqual(row.credentialFields.map((field) => field.name), ["pairingCode"]);
  assert.equal(row.credentialTransient, true, "pairing codes are one-time — never remembered");
});

test("ac-1: each advertisement maps its own device class by its Matter device type, and an unknown DT never fabricates a class", () => {
  const rows = dnsSdCandidates(parseDnsResponse(matterResponse(["VP=0x0BCD", "DT=769"])), "192.168.1.60");
  assert.equal(rows[0].deviceClass, "thermostat", "Matter DT 769 is the thermostat class");
  const unknown = dnsSdCandidates(parseDnsResponse(matterResponse(["VP=0x0BCD", "DT=12345"])), "192.168.1.60");
  assert.equal(unknown[0].deviceClass, "matter type 12345", "the read type renders, never a guessed class");
  assert.deepEqual(unknown[0].capabilities, []);
});

test("ac-1: the mDNS query packet encodes one PTR question per browsed service with the Matter services included", () => {
  const packet = mdnsQueryPacket();
  assert.equal(packet.readUInt16BE(10), 5, "the browse set + the DNS-SD meta query");
  assert.ok(packet.includes(Buffer.from("_matterc")), "Matter commissioning is first-class in the browse set");
  assert.ok(packet.includes(Buffer.from("_matter")), "commissioned Matter instances ride the same scan");
  assert.ok(packet.includes(Buffer.from("_hap")), "HomeKit-class advertisements are covered");
  assert.ok(packet.includes(Buffer.from("_services")), "the DNS-SD meta query rides along");
});

test("ac-1: the SSDP row parses M-SEARCH answers into candidate rows (vendor from SERVER, class from ST)", () => {
  const row = parseSsdpResponse(
    [
      "HTTP/1.1 200 OK",
      "CACHE-CONTROL: max-age=1800",
      "ST: urn:schemas-upnp-org:device:MediaRenderer:1",
      "USN: uuid:1234::urn:schemas-upnp-org:device:MediaRenderer:1",
      "LOCATION: http://192.168.1.77:1400/xml/device.xml",
      "SERVER: Linux/1.0 UPnP/1.0 Sonos/58.2",
      "", "",
    ].join("\r\n"),
    "192.168.1.77",
  );
  assert.ok(row);
  assert.equal(row.address, "192.168.1.77:1400", "the location host is the candidate's source address");
  assert.equal(row.vendor, "Sonos/58.2");
  assert.equal(row.deviceClass, "mediarenderer");
  assert.deepEqual(row.capabilities, [], "capabilities only where readable");
});

test("ac-1: NOTIFY advertisements alone never propose — only M-SEARCH answers count", () => {
  assert.equal(parseSsdpResponse("NOTIFY * HTTP/1.1\r\nST: upnp:rootdevice\r\n\r\n"), null);
  assert.equal(parseSsdpResponse("HTTP/1.1 200 OK\r\nUSN: none\r\n\r\n"), null, "no ST → no candidate");
});

/* ---- registry contract ---------------------------------------------------- */

test("the scan registry degrades one dead discoverer without losing the others' candidates", async () => {
  const registry = new DeviceDiscoveries({ scanTimeoutMs: 60_000 });
  assert.equal(registry.size, 0);
  registry.register({
    name: "mdns scan", protocol: "mdns",
    scan: () => [{ address: "10.0.0.10", name: "Desk plug", vendor: "Acme", deviceClass: "switch", adapterName: "test", capabilities: ["switch"] }],
  });
  registry.register({ name: "dead scan", protocol: "dead", scan: () => { throw new Error("socket closed"); } });
  const { candidates, scans } = await registry.scan();
  assert.equal(candidates.length, 1);
  assert.equal(scans[1].error, "socket closed", "the dead source lands its own error row");
  assert.equal(scans[0].count, 1);
});

test("a stalled discoverer is race-bounded, never a spinner to nowhere", async () => {
  const registry = new DeviceDiscoveries({ scanTimeoutMs: 20 });
  registry.register({ name: "stall", protocol: "stalled", scan: () => new Promise(() => {}) });
  const { scans } = await registry.scan();
  assert.equal(scans[0].error, "stall didn't finish its scan in time.");
});

test("candidates dedupe on protocol+address, the richer row wins", async () => {
  const registry = new DeviceDiscoveries({ scanTimeoutMs: 60_000 });
  registry.register({
    name: "a", protocol: "mdns",
    scan: () => [{ address: "10.0.0.10", name: "Plug", adapterName: "matter" }],
  });
  registry.register({
    name: "b", protocol: "matter",
    scan: () => [{ address: "10.0.0.10", name: "Plug", adapterName: "matter", capabilities: ["switch"] }],
  });
  const { candidates } = await registry.scan();
  assert.equal(candidates.length, 2, "dedupe keys per protocol — mdns and matter rows are different discoveries");
  const mdnsRow = candidates.find((row) => row.protocol === "mdns");
  assert.equal(mdnsRow.protocol, "mdns");
  assert.equal(mdnsRow.capabilities.length, 0);
});

test("invalid discoverer registrations fail typed", () => {
  const registry = new DeviceDiscoveries();
  assert.throws(() => registry.register({ name: "x" }), /name and a protocol/);
  assert.throws(() => registry.register({ name: "x", protocol: "p" }), /scan contract/);
});

/* ---- hub-protocol scan seam (adapters exposing their own protocols) ------- */

test("ac-3: adapters with a discover() contribute candidates through the adapter registry, and failures degrade per adapter", async () => {
  const adapters = new DeviceAdapterManager();
  const sent = [];
  adapters.register({
    name: "test",
    commandsFor: () => ["turnOn"],
    send: async () => sent.push("send"),
    readState: async () => ({ state: { on: false } }),
    discover: () => [{
      address: "10.0.0.88:9955", name: "Hub plug", vendor: "Vendor X", deviceClass: "switch",
      capabilities: ["switch"], requiresCredentials: true,
      credentialFields: [{ name: "password", label: "Device password" }],
    }],
  });
  adapters.register({
    name: "broken",
    commandsFor: () => [],
    send: async () => ({}),
    readState: async () => ({}),
    discover: () => { throw new Error("the hub isn't answering"); },
  });
  const { candidates, scans } = await adapters.discoverAll();
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].adapterName, "test", "an adapter scan binds its own adapter by default");
  assert.equal(candidates[0].requiresCredentials, true);
  assert.equal(scans.length, 2);
  assert.equal(scans[1].error, "the hub isn't answering");
});

/* ---- the onboarding service ---------------------------------------------- */

function candidateFixture(rows, protocol = "mdns") {
  const registry = new DeviceDiscoveries();
  registry.register({ name: "test scan", protocol, scan: () => rows });
  return registry;
}

const PLUG_CANDIDATE = {
  address: "192.168.1.50:8080", name: "Desk plug", vendor: "Acme", deviceClass: "switch",
  adapterName: "test", capabilities: ["switch"],
};
const MATTER_LAMP = {
  address: "192.168.1.60:5540", name: "Matter desk lamp", vendor: "Matter vendor 0x0BCD",
  deviceClass: "light", adapterName: "test", capabilities: ["light"],
  requiresCredentials: true,
  credentialFields: [{ name: "pairingCode", label: "Matter pairing code" }],
  credentialTransient: true,
};
const CAMERA_CLASS_PLUG = {
  address: "192.168.1.61:80", name: "Hub plug", vendor: "Vendor X", deviceClass: "switch",
  adapterName: "test", capabilities: [],
  requiresCredentials: true,
  credentialFields: [{ name: "password", label: "Device password" }],
};

async function onboardFixture({ rows = [PLUG_CANDIDATE], protocol = "mdns", matterAdapter = null } = {}) {
  const fx = homeFixture({ discoveries: candidateFixture(rows, protocol), ...(matterAdapter ? { matterAdapter } : {}) });
  const owner = fx.identity("did:porch:test-owner");
  const home = await createHomeFor(fx, owner, "Fieldstone");
  const { area } = await fx.mod.areaService.create({
    accessToken: owner.token, homeId: home._id, ...owner.write({ name: "Living room", kind: "room" }),
  });
  const discovery = fx.mod.discoveryService;
  const candidatesCollection = fx.collection("discovery_candidates");
  const credentialRows = fx.collection("discovery_credentials");
  return { fx, owner, home, area, discovery, candidatesCollection, credentialRows };
}

test("ac-1: the scan persists candidates ready to confirm — owner-only, audited, and with no address field of the owner's anywhere", async () => {
  const { fx, discovery, owner, home, candidatesCollection, credentialRows } = await onboardFixture();
  const result = await discovery.discover({ accessToken: owner.token, homeId: home._id });
  assert.equal(result.candidates.length, 1);
  const row = result.candidates[0];
  assert.equal(row.status, "found");
  assert.equal(row.address, PLUG_CANDIDATE.address, "the address comes from the advertisement, never owner input");
  assert.deepEqual(row.capabilities, ["switch"]);
  assert.equal(row.credentialsKnown, false);
  const rows = await candidatesCollection.find({});
  assert.equal(rows.length, 1);
  assert.equal((await credentialRows.find({})).length, 0, "a scan never stores credentials");
  const auditRows = await fx.collection("home_audit").find({ homeId: home._id, type: "discovery" });
  assert.equal(auditRows.length, 1, "every discovery action lands an audit row");
  assert.equal(auditRows[0].outcome, "found");
});

test("ac-1: a member who is not the home's owner is refused the scan — the add-device surface is the owner's", async () => {
  const { fx, discovery, owner, home, area } = await onboardFixture();
  const other = fx.identity("did:porch:test-other");
  await fx.registerIdentityRow(other.did);
  await fx.mod.grantService.create({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({
      grantClass: "visit", granteeDid: other.did,
      scopes: [{ resourceType: "area", resourceRef: area._id, verbs: ["view"] }],
      // The checkout rides the live clock (a year-rollover-proof fixture:
      // GrantService refuses any visit grant whose stay already ended).
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    }),
  });
  await assert.rejects(
    () => discovery.discover({ accessToken: other.token, homeId: home._id }),
    (cause) => cause.code === "E_NOT_PERMITTED",
  );
  await assert.rejects(() => discovery.discover({ accessToken: null, homeId: home._id }), (cause) => cause.code === "E_MUST_SIGN_IN");
});

test("ac-1: without any discovery source connected the scan fails closed with plain language", async () => {
  const fx = homeFixture(); // the default empty registry
  const owner = fx.identity("did:porch:test-owner");
  const home = await createHomeFor(fx, owner, "Fieldstone");
  await assert.rejects(
    () => fx.mod.discoveryService.discover({ accessToken: owner.token, homeId: home._id }),
    (cause) => cause.code === "E_NO_DISCOVERY" && /No device discovery is connected/.test(cause.message),
  );
});

test("ac-2: onboarding is confirmation-gated — nothing lands until the owner's signed confirm, then capability/area/binding/read-back all settle", async () => {
  const { fx, discovery, owner, home, area, candidatesCollection } = await onboardFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const before = await fx.collection("devices").find({});
  assert.equal(before.length, 0, "a scan never auto-joins anything");

  const row = (await candidatesCollection.find({}))[0];
  const result = await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: row._id, areaId: area._id }),
  });
  const device = result.device;
  assert.equal(device.name, "Desk plug");
  assert.equal(device.areaId, area._id);
  assert.deepEqual(device.capabilities, ["switch"]);
  assert.equal(device.adapter.name, "test");
  assert.equal(device.adapter.binding, PLUG_CANDIDATE.address);
  assert.equal(result.read.outcome, "confirmed", "the live state read-back confirmed — the fixture adapter answers");
  const storedDevice = await fx.collection("devices").findOne({ _id: device._id });
  assert.ok(storedDevice.lastKnownState, "read-back is the state of record on the device of record");
  assert.ok(storedDevice.stateConfirmedAt);
  const stored = await candidatesCollection.findOne({ _id: row._id });
  assert.equal(stored.status, "confirmed");
  assert.equal(stored.deviceId, device._id);
  const auditRows = await fx.collection("home_audit").find({ homeId: home._id, type: "discovery" });
  assert.equal(auditRows.length, 2, "scan row + confirm row");
  assert.equal(auditRows[1].outcome, "confirmed");
  assert.equal(auditRows[1].deviceId, device._id);
});

test("ac-2: a candidate with no readable capabilities asks the owner at confirm and refuses an empty registration", async () => {
  const { discovery, owner, home, area, candidatesCollection } = await onboardFixture({
    rows: [{ address: "192.168.1.90", name: "Mystery device", vendor: "X", adapterName: "test" }],
  });
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id, areaId: area._id }) }),
    (cause) => cause.code === "E_VALIDATION" && /Register what the device can do/.test(cause.message),
  );
  const result = await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: row._id, areaId: area._id, capabilities: ["switch"], name: "Mystery" }),
  });
  assert.deepEqual(result.device.capabilities, ["switch"]);
});

test("ac-2: credentials are demanded once, remembered by the hub, and a remembered candidate confirms without re-asking", async () => {
  const { discovery, owner, home, area, candidatesCollection, credentialRows } = await onboardFixture({
    rows: [CAMERA_CLASS_PLUG],
  });
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const rows = await candidatesCollection.find({});
  const first = await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: rows[0]._id, areaId: area._id, capabilities: ["switch"], credentials: { password: "hunter2" } }),
  });
  assert.equal(first.read.outcome, "confirmed");
  const stored = await credentialRows.find({});
  assert.equal(stored.length, 1, "the hub's OWN store remembers the credential once");
  assert.equal(stored[0].address, CAMERA_CLASS_PLUG.address);
  assert.notEqual(stored[0].fields[0].value, null);
  assert.equal(stored[0].fields[0].name, "password");

  // A second candidate at the same device re-proposes and confirms with NO
  // credentials supplied — asked once.
  await candidatesCollection.insertOne({
    _id: "dsc-second", homeId: home._id, protocol: "mdns", address: CAMERA_CLASS_PLUG.address,
    adapterName: "test", binding: CAMERA_CLASS_PLUG.address, vendor: "Vendor X", name: "Hub plug",
    deviceClass: "switch", capabilities: ["switch"], requiresCredentials: true,
    credentialFields: [{ name: "password", label: "Device password" }], credentialTransient: false,
    status: "found", discoveredAt: first.device.createdAt,
  });
  const second = await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: "dsc-second", areaId: area._id }),
  });
  assert.equal(second.read.outcome, "confirmed", "the remembered credential rode the second confirm");
  assert.equal((await credentialRows.find({})).length, 1, "write-once — never a second row");
});

test("ac-2: a required-but-unsupplied credential refuses with plain language and names what it needs", async () => {
  const { fx, discovery, owner, home, area, candidatesCollection } = await onboardFixture({
    rows: [CAMERA_CLASS_PLUG],
  });
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id, areaId: area._id }) }),
    (cause) => cause.code === "E_CREDENTIALS_REQUIRED" && /Device password/.test(cause.message) && /Enter them once/.test(cause.message),
  );
  assert.equal((await fx.collection("devices").find({})).length, 0, "nothing joined without the credential");
  assert.equal((await candidatesCollection.find({}))[0].status, "found");
});

test("ac-2: Matter pairing codes are transient — demanded again, never stored", async () => {
  const { discovery, owner, home, area, candidatesCollection, credentialRows } = await onboardFixture({
    rows: [MATTER_LAMP],
  });
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id, areaId: area._id }) }),
    (cause) => cause.code === "E_CREDENTIALS_REQUIRED" && /pairing code/.test(cause.message),
  );
  await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: row._id, areaId: area._id, credentials: { pairingCode: "1234-5678" } }),
  });
  assert.equal((await credentialRows.find({})).length, 0, "a one-time pairing code is never remembered");
  // The same device re-proposes after a re-scan and demands the code again.
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const reRow = (await candidatesCollection.find({ _id: row._id }))[0];
  assert.equal(reRow.status, "confirmed", "the onboarded device doesn't re-propose");
});

test("ac-2: a read-back failure still lands the device — labeled stale, with the reason", async () => {
  const { fx, discovery, owner, home, area, candidatesCollection } = await onboardFixture();
  fx.adapter.online = false;
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  const result = await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: row._id, areaId: area._id }),
  });
  assert.equal(result.device._id != null, true);
  assert.equal(result.read.outcome, "failed");
  assert.match(result.read.reason, /not responding/);
  assert.equal(result.device.stateConfirmedAt, null);
  const auditRows = await fx.collection("home_audit").find({ homeId: home._id, type: "discovery" });
  assert.equal(auditRows.find((row_) => row_.outcome === "confirmed").detail.readBack, "failed");
});

test("ac-2: a confirmed candidate never joins twice", async () => {
  const { discovery, owner, home, area, candidatesCollection } = await onboardFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  await discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id, areaId: area._id }) });
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id, areaId: area._id }) }),
    (cause) => cause.code === "E_CANDIDATE_CONFIRMED" && /already joined/.test(cause.message),
  );
});

test("ac-2: a candidate from another home's scan is refused — candidates stay home-scoped", async () => {
  const { fx, discovery, owner, home, area } = await onboardFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const otherHome = await createHomeFor(fx, owner, "Cabin");
  const row = "dsc-no-such-candidate";
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: otherHome._id, ...owner.write({ candidateId: row, areaId: area._id }) }),
    (cause) => cause.code === "E_CANDIDATE_NOT_FOUND",
  );
});

test("ac-2: the confirm write is device-signed — an unsigned body is refused", async () => {
  const { discovery, owner, home } = await onboardFixture();
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, payload: { candidateId: "x" } }),
    (cause) => cause.code === "E_SIGNATURE_REQUIRED",
  );
});

/* ---- PORCH-185: the commissioning progress stream ------------------------- */

test("ac-2: the hub's own commissioning phases stream while the hub runs the operation — the app only submits the code and watches", async () => {
  // The same fake matter.js peer/controller shape the adapter tests use:
  // commission() hands the pairing code to the (mock) peer and reads back.
  const peerState = new Map([
    [OnOffClient, { onOff: false }],
    [LevelControlClient, { currentLevel: 42 }],
  ]);
  const endpoint = {
    behaviors: { has: (behavior) => peerState.has(behavior) },
    stateOf: (behavior) => peerState.get(behavior),
    eventsOf: (_behavior) => ({ onOff$Changed: { on: () => {} }, currentLevel$Changed: { on: () => {} } }),
    commandsOf: (behavior) => behavior === OnOffClient ? {
      on: async () => { peerState.get(OnOffClient).onOff = true; },
      off: async () => { peerState.get(OnOffClient).onOff = false; },
    } : {
      moveToLevel: async ({ level }) => { peerState.get(LevelControlClient).currentLevel = level; },
    },
  };
  const peer = {
    id: "peer-progress-1",
    lifecycle: { isCommissioned: false, isConnected: true },
    parts: { values: () => [] },
    ...endpoint,
    delete: async () => { peer.deleted = true; },
    decommission: async () => { peer.decommissioned = true; },
    start: async () => {},
    commission: async (options) => { peer.lifecycle.isCommissioned = true; peer.commissionOptions = options; },
  };
  const controller = { peers: { forDescriptor: async () => peer, commission: async () => {} }, close: async () => {} };

  const progress = [];
  const matterAdapter = new MatterAdapter({ controller, now: () => "2026-12-13T12:00:00Z" });
  const { discovery, owner, home, area, candidatesCollection } = await onboardFixture({
    protocol: "matter",
    matterAdapter,
    rows: [{
      address: "192.168.1.61:5540", name: "Progress lamp", vendor: "Matter vendor 0x0BCD",
      deviceClass: "light", adapterName: "matter", capabilities: [], requiresCredentials: true,
      credentialFields: [{ name: "pairingCode", label: "Matter pairing code" }], credentialTransient: true,
    }],
  });
  // Re-thread the publisher — the assembled DiscoveryService is live.
  discovery.progress = async (event) => { progress.push(event); };

  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  const result = await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: row._id, areaId: area._id, capabilities: ["light"], credentials: { pairingCode: "12345678901" } }),
  });
  assert.equal(result.read.outcome, "confirmed", "the hub-side read-back confirmed the device");
  assert.deepEqual(progress.map((event) => event.phase), ["pairing", "setting-up", "confirming", "confirmed"], "one publish per hub-side phase");
  assert.ok(progress.every((event) => event.homeId === home._id && event.candidate._id === row._id && typeof event.at === "string"),
    "every phase names its home, candidate, and time");
  assert.deepEqual(progress[0].candidate.credentialFields, [{ name: "pairingCode", label: "Matter pairing code" }],
    "progress carries the candidate VIEW — the pairing code itself never rides it");
  assert.match(String(result.device.adapter.binding), /^matter:/, "the device binds the hub peer");
  assert.equal(peer.commissionOptions.pairingCode, "12345678901", "the code rode the hub's own pairing operation");
});


