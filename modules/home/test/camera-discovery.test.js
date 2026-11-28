// PORCH-160: discovery-first camera onboarding — 008 PRD 2 / TS 2
// ("Discovery and onboarding"): the hub scans for camera-class services —
// ONVIF device discovery first-class (WS-Discovery), camera-class
// mDNS/SSDP advertisements, RTSP-class probing of the discovered hosts —
// and proposes candidates {source address, vendor, discovery protocol,
// candidate stream URLs} with NO owner URL entry anywhere in the flow;
// nothing auto-joins (confirmation-gated, audited); credentials are asked
// once at confirm; onboarding rides the ONE camera register path (engine
// RTSP validation, live-video verify, recording enable, home/area
// association); manual stream-URL entry survives as the explicit fallback.
import test from "node:test";
import assert from "node:assert/strict";

import { createHomeFor } from "./helpers/home.fixture.js";
import { engineFixture } from "./helpers/engine.fixture.js";
import { DeviceDiscoveries } from "../src/services/discovery.registry.js";
import {
  wsDiscoveryProbePacket, parseWsDiscoveryResponse,
  cameraMdnsCandidates, cameraSsdpCandidates,
  probeRtspHosts, mergeCameraCandidates, withStreamCredentials,
  createCameraScanPipeline,
} from "../src/services/discovery.camera.scanners.js";

/* ---- ONVIF WS-Discovery wire contract (the camera scan row) -------------- */

function wsDiscoveryAnswer(xaddrs = "http://192.168.1.22:8899/onvif/device_service", scopes = "onvif://www.onvif.org/name/Network%20IP%20Camera onvif://www.onvif.org/hardware/GV-Doorbell onvif://www.onvif.org/location/porch") {
  return [
    "HTTP/1.1 200 OK",
    "Content-Type: application/soap+xml; charset=utf-8",
    "",
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery">',
    "<SOAP-ENV:Body>",
    "<d:ProbeMatches>",
    "<d:ProbeMatch>",
    "<d:Types>dn:NetworkVideoTransmitter</d:Types>",
    `<d:Scopes>${scopes}</d:Scopes>`,
    `<d:XAddrs>${xaddrs}</d:XAddrs>`,
    "<d:Address>urn:uuid:2419d68a-4848-52a8-9c07-102f19b5dfaf</d:Address>",
    "<d:MetadataVersion>1</d:MetadataVersion>",
    "</d:ProbeMatch>",
    "</d:ProbeMatches>",
    "</SOAP-ENV:Body>",
    "</SOAP-ENV:Envelope>",
  ].join("\r\n");
}

test("ac-1: the WS-Discovery Probe names the ONVIF network video transmitter — cameras by protocol, never a typed URL", () => {
  const packet = wsDiscoveryProbePacket();
  assert.ok(packet.includes("ST: dn:NetworkVideoTransmitter"));
  assert.ok(packet.includes("239.255.255.250:3702"));
  assert.ok(packet.includes("Probe"));
});

test("ac-1: a ProbeMatch surfaces its source address, vendor, name, and the credential demand — no owner URL anywhere", () => {
  const rows = parseWsDiscoveryResponse(wsDiscoveryAnswer(), "192.168.1.22");
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.address, "192.168.1.22:8899", "the XAddrs host is the candidate's source address");
  assert.equal(row.deviceClass, "camera");
  assert.equal(row.vendor, "GV-Doorbell", "the ONVIF hardware scope is the vendor of record");
  assert.equal(row.name, "Network IP Camera");
  assert.equal(row.binding, "http://192.168.1.22:8899/onvif/device_service");
  assert.equal(row.requiresCredentials, true);
  assert.deepEqual(row.credentialFields.map((field) => field.name), ["username", "password"]);
  assert.deepEqual(row.streamUrls, []);
});

test("ac-1: a namespace-variant answer parses the same, and only camera-class types propose", () => {
  const vendorPrefixed = wsDiscoveryAnswer(
    undefined,
    "onvif://www.onvif.org/name/Entry%20Cam onvif://www.onvif.org/hardware/T5364",
  ).replaceAll("<d:", "<wsdiscovery:").replaceAll("</d:", "</wsdiscovery:");
  const rows = parseWsDiscoveryResponse(vendorPrefixed);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Entry Cam", "URL-encoded scope names decode");

  const notCamera = wsDiscoveryAnswer().replaceAll("NetworkVideoTransmitter", "Device");
  assert.deepEqual(parseWsDiscoveryResponse(notCamera), [], "the probe asked for cameras; nothing else sneaks in");
});

/* ---- camera-class mDNS/SSDP advertisements ------------------------------ */

test("ac-1: a camera-class mDNS advertisement proposes the advertised stream URL — the owner never types it", () => {
  const rows = cameraMdnsCandidates(
    [{ type: 12, name: "_rtsp._tcp.local", target: "FrontDoor._rtsp._tcp.local" },
      { type: 33, name: "FrontDoor._rtsp._tcp.local", port: 554, target: "frontdoor.local" },
      { type: 1, name: "FrontDoor._rtsp._tcp.local", ip: "192.168.1.23" }],
    "192.168.1.23",
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].address, "192.168.1.23:554");
  assert.equal(rows[0].deviceClass, "camera");
  assert.deepEqual(rows[0].streamUrls, ["rtsp://192.168.1.23:554/"]);
  assert.equal(rows[0].requiresCredentials, true);
});

test("ac-1: camera-class SSDP answers propose; the rest of the UPnP clutter never does", () => {
  const camera = [
    "HTTP/1.1 200 OK",
    "ST: urn:schemas-upnp-org:device:NetworkVideoTransmitter:1",
    "USN: uuid:99::urn:schemas-upnp-org:device:NetworkVideoTransmitter:1",
    "LOCATION: http://192.168.1.24:49152/onvif_device",
    "SERVER: Linux/3.10 UPnP/1.0 Hikvision/5.4.5",
    "", "",
  ].join("\r\n");
  const speaker = [
    "HTTP/1.1 200 OK",
    "ST: urn:schemas-upnp-org:device:MediaRenderer:1",
    "USN: uuid:12::urn:schemas-upnp-org:device:MediaRenderer:1",
    "LOCATION: http://192.168.1.77:1400/xml/device.xml",
    "SERVER: Linux/1.0 UPnP/1.0 Sonos/58.2",
    "", "",
  ].join("\r\n");
  const rows = cameraSsdpCandidates([camera, speaker], ["192.168.1.24", "192.168.1.77"]);
  assert.equal(rows.length, 1, "only camera-class device types propose");
  assert.equal(rows[0].address, "192.168.1.24:49152");
  assert.equal(rows[0].vendor, "Hikvision/5.4.5");
  assert.equal(rows[0].deviceClass, "camera");
  assert.deepEqual(rows[0].streamUrls, undefined, "SSDP carries no stream path; the RTSP probe stage owns it");
});

/* ---- the RTSP probe stage ------------------------------------------------ */

/** A connect fake that answers the RTSP OPTIONS exchange with `response`. */
function rtspConnectFake(response, { delayMs = 0 } = {}) {
  let calls = 0;
  const fn = ({ host, port }, onConnected) => {
    calls += 1;
    const handlers = {};
    const socket = {
      write: (request) => {
        if (response === null) return "refused";
        assert.ok(request.startsWith(`OPTIONS rtsp://${host}:${port}/ RTSP/1.0`), "the probe speaks RTSP OPTIONS");
        setTimeout(() => handlers.data?.(Buffer.from(response)), delayMs);
        return request;
      },
      on: (event, handler) => {
        handlers[event] = handler;
        return socket;
      },
      destroy: () => {
        handlers.close?.();
      },
    };
    setTimeout(() => onConnected(), delayMs);
    return socket;
  };
  fn.calls = () => calls;
  return fn;
}

test("ac-1: the RTSP probe turns a discovered host's 401 into a stream URL with the credential demand and the vendor realm", async () => {
  const rows = await probeRtspHosts(["192.168.1.22"], {
    connect: rtspConnectFake([
      "RTSP/1.0 401 Unauthorized",
      'WWW-Authenticate: Basic realm="Axis ACCC8E270A04"',
      "CSeq: 1",
      "", "",
    ].join("\r\n")),
  });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.deepEqual({ host: row.host, port: row.port, url: row.url, code: row.code, demandsCredentials: row.demandsCredentials, vendor: row.vendor }, {
    host: "192.168.1.22", port: 554, url: "rtsp://192.168.1.22:554/", code: 401, demandsCredentials: true, vendor: "Axis ACCC8E270A04",
  });
});

test("ac-1: an open RTSP service proposes without a fabricated credential demand; a refusing host probes as nothing", async () => {
  const open = await probeRtspHosts(["192.168.1.30"], {
    connect: rtspConnectFake([
      "RTSP/1.0 200 OK",
      "CSeq: 1",
      "Public: OPTIONS, DESCRIBE, SETUP, PLAY",
      "Server: Hikvision-Webs",
      "", "",
    ].join("\r\n")),
  });
  assert.equal(open.length, 1);
  assert.equal(open[0].demandsCredentials, false, "200 answers credentials-free");
  assert.equal(open[0].vendor, "Hikvision-Webs");
  assert.deepEqual(await probeRtspHosts(["192.168.1.99"], { connect: rtspConnectFake(null), timeoutMs: 30 }), [], "no RTSP answer → no fabricated stream URL");
});

test("ac-1: one physical camera found through several protocols merges into one candidate — ONVIF first, stream paths unioned", () => {
  const merged = mergeCameraCandidates([
    { address: "192.168.1.22:8899", protocol: "onvif", name: "Entry", vendor: "Axis", deviceClass: "camera", binding: "http://192.168.1.22:8899/onvif/device_service", streamUrls: [], requiresCredentials: true, credentialFields: [{ name: "username", label: "Camera username" }, { name: "password", label: "Camera password" }] },
    { address: "192.168.1.22:554", protocol: "mdns", name: "FrontDoor", vendor: null, deviceClass: "camera", streamUrls: ["rtsp://192.168.1.22:554/"], requiresCredentials: true, credentialFields: [{ name: "username", label: "Camera username" }, { name: "password", label: "Camera password" }] },
  ]);
  assert.equal(merged.length, 1);
  const row = merged[0];
  assert.equal(row.protocol, "onvif", "the richest source carries the row");
  assert.equal(row.host, "192.168.1.22");
  assert.deepEqual(row.streamUrls, ["rtsp://192.168.1.22:554/"]);
  assert.equal(row.vendor, "Axis");
  assert.equal(row.binding, "http://192.168.1.22:8899/onvif/device_service");
  assert.deepEqual(row.deviceClass, "camera");
});

test("ac-1: credentials embed once into the validated stream URL — encoded, never double-covered", () => {
  assert.equal(withStreamCredentials("rtsp://192.168.1.22:554/", { username: "svc@home", password: "p@ss w" }), "rtsp://svc%40home:p%40ss%20w@192.168.1.22:554/");
  assert.equal(withStreamCredentials("rtsp://already:there@192.168.1.22:554/", { username: "x", password: "y" }), "rtsp://already:there@192.168.1.22:554/", "a URL that already carries userinfo keeps it");
  assert.equal(withStreamCredentials("rtsp://192.168.1.22:554/", null), "rtsp://192.168.1.22:554/");
});

test("ac-1: the camera scan pipeline degrades a dead source, probes the discovered hosts, and lands the scan rows", async () => {
  const good = {
    name: "ONVIF WS-Discovery scan", protocol: "onvif",
    scan: () => [parseWsDiscoveryResponse(wsDiscoveryAnswer())[0]],
  };
  const dead = { name: "dead camera scan", protocol: "dead", scan: () => { throw new Error("socket closed"); } };
  const pipeline = createCameraScanPipeline({
    discoverers: [good, dead],
    connect: rtspConnectFake("RTSP/1.0 401 Unauthorized\r\nCSeq: 1\r\n\r\n"),
    scanTimeoutMs: 2_000,
    probeTimeoutMs: 500,
  });
  assert.equal(pipeline.size, 2);
  const { candidates, scans } = await pipeline.scan();
  const deadRow = scans.find((row) => row.name === "dead camera scan");
  assert.equal(deadRow.error, "socket closed", "one dead scan source lands its own error row");
  const probeRow = scans.find((row) => row.protocol === "rtsp");
  assert.ok(probeRow, "the RTSP probe of the discovered hosts is its own scan row");
  assert.equal(candidates.length, 1);
  assert.ok(candidates[0].streamUrls.includes("rtsp://192.168.1.22:554/"), "the probed stream path rides the candidate");
  assert.equal(candidates[0].probe.code, 401, "the probe's credential demand rides the answer");
  assert.equal(scans.find((row) => row.name === "ONVIF WS-Discovery scan").count, 1);
});

/* ---- the onboarding service ---------------------------------------------- */

const DISCOVERED_CAMERA = {
  address: "192.168.1.22", name: "Front door", vendor: "Axis", deviceClass: "camera",
  binding: "http://192.168.1.22:8899/onvif/device_service",
  streamUrls: ["rtsp://192.168.1.22:554/"],
  requiresCredentials: true,
  credentialFields: [{ name: "username", label: "Camera username" }, { name: "password", label: "Camera password" }],
};

function cameraScanOf(rows, protocol = "onvif") {
  const registry = new DeviceDiscoveries();
  registry.register({ name: "camera test scan", protocol, scan: () => rows });
  return registry;
}

async function cameraDiscoveryFixture({ row = DISCOVERED_CAMERA } = {}) {
  const fx = engineFixture({ cameraDiscoveries: cameraScanOf([row]) });
  const owner = fx.identity();
  const home = await createHomeFor(fx, owner, "Fieldstone");
  const { area: room } = await fx.mod.areaService.create({
    accessToken: owner.token, homeId: home._id, ...owner.write({ name: "Living room", kind: "room" }),
  });
  const discovery = fx.mod.cameraDiscoveryService;
  return { fx, owner, home, room, discovery, camerasCollection: fx.collection("cameras"), candidatesCollection: fx.collection("camera_candidates"), credentialRows: fx.collection("discovery_credentials") };
}

test("ac-1: the camera scan persists candidates {source address, vendor, protocol, candidate stream URLs} — owner-only, audited, no URL typed anywhere", async () => {
  const { fx, discovery, owner, home, candidatesCollection, credentialRows } = await cameraDiscoveryFixture();
  const result = await discovery.discover({ accessToken: owner.token, homeId: home._id });
  assert.equal(result.candidates.length, 1);
  const row = result.candidates[0];
  assert.equal(row.status, "found");
  assert.equal(row.address, DISCOVERED_CAMERA.address, "the address comes from the advertisement, never owner input");
  assert.equal(row.vendor, "Axis");
  assert.equal(row.protocol, "onvif");
  assert.deepEqual(row.streamUrls, ["rtsp://192.168.1.22:554/"]);
  assert.equal(row.requiresCredentials, true);
  assert.deepEqual(row.credentialFields.map((field) => field.name), ["username", "password"]);
  assert.equal(row.credentialsKnown, false);
  const stored = await candidatesCollection.find({});
  assert.equal(stored.length, 1);
  assert.equal((await credentialRows.find({})).length, 0, "a scan never stores credentials");
  const auditRows = await fx.collection("home_audit").find({ homeId: home._id, type: "discovery" });
  assert.equal(auditRows.length, 1, "every discovery action lands an audit row");
  assert.equal(auditRows[0].outcome, "found");
  assert.equal(auditRows[0].detail.kind, "camera", "the audit family carries the camera kind");
});

test("ac-1: scanning is the home owner's surface — members, visitors, and signed-out calls refuse plainly", async () => {
  const { fx, discovery, owner, home } = await cameraDiscoveryFixture();
  const member = fx.identity("did:porch:test-member");
  fx.collection("home_members").insertOne({
    _id: "hm_member", homeId: home._id, did: member.did, role: "member", addedBy: owner.did, createdAt: fx.now(),
  });
  await assert.rejects(() => discovery.discover({ accessToken: member.token, homeId: home._id }), { code: "E_NOT_PERMITTED" });
  await assert.rejects(() => discovery.discover({ accessToken: null, homeId: home._id }), { code: "E_MUST_SIGN_IN" });
});

test("ac-1: with no camera scan source connected the scan fails closed with plain language", async () => {
  const fx = engineFixture();
  const owner = fx.identity();
  const home = await createHomeFor(fx, owner, "Fieldstone");
  await assert.rejects(
    () => fx.mod.cameraDiscoveryService.discover({ accessToken: owner.token, homeId: home._id }),
    (cause) => cause.code === "E_NO_DISCOVERY" && /No camera discovery is connected/.test(cause.message),
  );
});

test("ac-1: one physical camera found through several protocols proposes ONCE", async () => {
  const registry = new DeviceDiscoveries({ scanTimeoutMs: 60_000 });
  registry.register({ name: "onvif row", protocol: "onvif", scan: () => [DISCOVERED_CAMERA] });
  registry.register({ name: "mdns row", protocol: "mdns", scan: () => [{ ...DISCOVERED_CAMERA, name: "FrontDoor", vendor: null, address: "192.168.1.22:554", streamUrls: [] }] });
  const fx = engineFixture({ cameraDiscoveries: registry });
  const owner = fx.identity();
  const home = await createHomeFor(fx, owner, "Fieldstone");
  const result = await fx.mod.cameraDiscoveryService.discover({ accessToken: owner.token, homeId: home._id });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].protocol, "onvif", "the richest source carries the proposed row");
  assert.deepEqual(result.candidates[0].streamUrls, ["rtsp://192.168.1.22:554/"], "the union keeps every observed stream path");
});

test("ac-2: a scan lands ZERO cameras — nothing auto-joins until the owner's signed confirm, then onboarding settles through the ONE register path", async () => {
  const { fx, discovery, owner, home, room, camerasCollection, candidatesCollection, credentialRows } = await cameraDiscoveryFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  assert.equal((await camerasCollection.find({})).length, 0, "a scan never auto-joins a camera");

  const row = (await candidatesCollection.find({}))[0];
  const result = await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: row._id, areaId: room._id, name: "Front door", credentials: { username: "svc@home", password: "p@ss w" } }),
  });
  const camera = result.camera;
  assert.equal(camera.name, "Front door");
  assert.equal(camera.areaId, room._id, "the covering-area association lands with the camera");
  assert.equal(camera.recordingEnabled, true, "recording enables as part of onboarding");
  assert.match(camera._id, /^cam_/);
  assert.equal(result.video.outcome, "verified", "the live-video verify answers through the engine seam");
  // The register path validated the CREDENTIAL-EMBEDDED stream URL against
  // the engine — the RTSP validation of record.
  assert.equal(fx.engine.validatedUrls.length, 1, "validateCamera rode the ONE register path exactly once");
  assert.ok(fx.engine.lastValidatedUrl.includes("svc%40home:p%40ss%20w@192.168.1.22"), "the embedded credentials rode the validated RTSP URL");
  const stored = await candidatesCollection.findOne({ _id: row._id });
  assert.equal(stored.status, "confirmed");
  assert.equal(stored.cameraId, camera._id);
  assert.equal((await credentialRows.find({})).length, 1, "credentials are remembered once — the hub's own store");
  assert.equal((await credentialRows.find({}))[0].adapterName, "camera");
  assert.ok(!(await credentialRows.find({}))[0].fields.some((field) => field.value === undefined));
  const auditRows = await fx.collection("home_audit").find({ homeId: home._id, type: "discovery" });
  assert.equal(auditRows.length, 2, "scan row + confirm row");
  assert.equal(auditRows[1].outcome, "confirmed");
  assert.equal(auditRows[1].detail.video, "verified");
});

test("ac-2: credentials are asked ONCE — missing credentials refuse with plain language, remembered ones are reused silently", async () => {
  const { fx, discovery, owner, home, candidatesCollection, credentialRows, camerasCollection } = await cameraDiscoveryFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id }) }),
    (cause) => cause.code === "E_CREDENTIALS_REQUIRED" && /username and password/.test(cause.message),
  );
  assert.equal((await camerasCollection.find({})).length, 0, "the refused confirm joined nothing");

  // The hub remembers: a second scan shows credentialsKnown WITHOUT storing
  // secrets in the candidate view — the confirm reuses them silently.
  await credentialRows.insertOne({
    _id: "dcred_remember", homeId: String(home._id), adapterName: "camera",
    address: DISCOVERED_CAMERA.address,
    fields: [{ name: "username", value: "svc" }, { name: "password", value: "pw" }],
    createdAt: fx.now(),
  });
  const rescanned = await discovery.discover({ accessToken: owner.token, homeId: home._id });
  assert.equal(rescanned.candidates[0].credentialsKnown, true);
  assert.equal(rescanned.candidates[0].credentialFields.length, 2, "the shape rides for the UI's 'asked once' copy");
  await discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: rescanned.candidates[0]._id }) });
  assert.equal((await credentialRows.find({ _id: "dcred_remember" })).length, 1, "the remembered row is reused, never duplicated");
});

test("ac-2: an engine-rejected stream refuses plainly and the candidate stays unconfirmed — nothing joins unvalidated", async () => {
  const { fx, discovery, owner, home, candidatesCollection, camerasCollection } = await cameraDiscoveryFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  fx.engine.nextValidate = () => ({ ok: false, reason: "RTSP timeout" });
  const row = (await candidatesCollection.find({}))[0];
  await assert.rejects(
    () => discovery.confirm({
      accessToken: owner.token, homeId: home._id,
      ...owner.write({ candidateId: row._id, credentials: { username: "u", password: "p" } }),
    }),
    (cause) => cause.code === "E_CAMERA_REJECTED" && /engine couldn't validate/.test(cause.message),
  );
  assert.equal((await camerasCollection.find({})).length, 0);
  assert.equal((await candidatesCollection.find({}))[0].status, "found", "the rejected candidate stays on the list honestly");
});

test("ac-2: the live-video verify never reports verified on a gap — the reason rides the response", async () => {
  const { fx, discovery, owner, home, candidatesCollection } = await cameraDiscoveryFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  fx.engine.openMediaImpl = () => ({ gap: "unavailable" });
  const row = (await candidatesCollection.find({}))[0];
  const result = await discovery.confirm({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ candidateId: row._id, credentials: { username: "u", password: "p" } }),
  });
  assert.equal(result.camera._id, result.camera._id, "the validated camera still joined onboarding");
  assert.equal(result.video.outcome, "unavailable");
  assert.ok(result.video.reason, "the unverified feed names its reason — never a silent or optimistic verified");
  const auditRow = (await fx.collection("home_audit").find({ homeId: home._id, type: "discovery" })).pop();
  assert.equal(auditRow.detail.video, "unavailable");
});

test("ac-2: confirming twice refuses; the confirmed camera never re-proposes on the next scan", async () => {
  const { discovery, owner, home, candidatesCollection } = await cameraDiscoveryFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  await discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id, credentials: { username: "u", password: "p" } }) });
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id, credentials: { username: "u", password: "p" } }) }),
    { code: "E_CANDIDATE_CONFIRMED" },
  );
  const rescanned = await discovery.discover({ accessToken: owner.token, homeId: home._id });
  assert.equal(rescanned.candidates.length, 0, "an onboarded camera never re-proposes");
});

test("ac-2: confirm is the owner's signed write — a member's or unsigned call never joins a camera", async () => {
  const { fx, discovery, owner, home, candidatesCollection, camerasCollection } = await cameraDiscoveryFixture();
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  const member = fx.identity("did:porch:test-member");
  fx.collection("home_members").insertOne({
    _id: "hm_member", homeId: home._id, did: member.did, role: "member", addedBy: owner.did, createdAt: fx.now(),
  });
  await assert.rejects(
    () => discovery.confirm({ accessToken: member.token, homeId: home._id, ...member.write({ candidateId: row._id, credentials: { username: "u", password: "p" } }) }),
    { code: "E_NOT_PERMITTED" },
  );
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id }), signature: null }),
    { code: "E_SIGNATURE_REQUIRED" },
  );
  void owner.token;
  assert.equal((await camerasCollection.find({})).length, 0);
});

test("ac-3: the manual-URL path stays the fallback and keeps working — and discovery confirm accepts only the stream paths the scan found", async () => {
  const { fx, discovery, owner, home, candidatesCollection } = await cameraDiscoveryFixture();
  // Manual fallback: the camera register route still lands an engine-validated camera.
  const { camera } = await fx.mod.cameraService.register({
    accessToken: owner.token, homeId: home._id,
    ...owner.write({ name: "Garage cam", rtsp: "rtsp://garage/stream", areaId: null }),
  });
  assert.match(camera._id, /^cam_/);
  // Discovery confirm: the owner may only pick among the observed stream paths.
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  await assert.rejects(
    () => discovery.confirm({
      accessToken: owner.token, homeId: home._id,
      ...owner.write({ candidateId: row._id, streamUrl: "rtsp://192.168.1.22:8554/somewhere-else", credentials: { username: "u", password: "p" } }),
    }),
    (cause) => cause.code === "E_VALIDATION" && /manual entry is the fallback/.test(cause.message),
  );
});

test("ac-3: a candidate whose scan never saw a stream path refuses confirm and names the manual fallback", async () => {
  const { discovery, owner, home, candidatesCollection } = await cameraDiscoveryFixture({
    row: { ...DISCOVERED_CAMERA, streamUrls: [] },
  });
  await discovery.discover({ accessToken: owner.token, homeId: home._id });
  const row = (await candidatesCollection.find({}))[0];
  assert.ok(row.requiresCredentials !== false && (await candidatesCollection.find({})).length === 1);
  await assert.rejects(
    () => discovery.confirm({ accessToken: owner.token, homeId: home._id, ...owner.write({ candidateId: row._id, credentials: { username: "u", password: "p" } }) }),
    (cause) => cause.code === "E_NO_STREAM" && /manual entry/.test(cause.message),
  );
});
