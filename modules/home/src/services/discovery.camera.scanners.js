import dgram from "node:dgram";
import net from "node:net";
import { parseDnsResponse, parseSsdpResponse, mdnsQueryPacket, MDNS_MULTICAST, MDNS_PORT, SSDP_MULTICAST, SSDP_PORT } from "./discovery.scanners.js";

/**
 * Camera-class network discovery sources (PORCH-160, 008 PRD 2 / TS 2:
 * discovery first, never URL entry). The hub scans the home network for
 * camera-class services — ONVIF device discovery first-class (WS-Discovery),
 * the camera-class mDNS/SSDP advertisements, and RTSP-class probing of the
 * discovered hosts — and proposes candidates {source address, vendor,
 * discovery protocol, candidate stream URLs}. Nothing here asks the owner
 * for anything: the owner sees names, vendors, and the stream paths
 * discovery actually observed; manual stream-URL entry is the fallback
 * elsewhere in the flow, never this surface.
 *
 * Every scanner is dependency-light (node:dgram / node:net, the PORCH-161
 * posture) and degrades alone: a dead scan source lands an error row in the
 * scan report while the others' candidates still return.
 */

export const WS_DISCOVERY_MULTICAST = "239.255.255.250";
export const WS_DISCOVERY_PORT = 3702;

/** The camera-class service browse set of record. */
export const CAMERA_MDNS_SERVICES = ["_axis-video._tcp", "_rtsp._tcp"];

/** SSDP device classes that are camera-class (the scan ignores the rest). */
const SSDP_CAMERA_CLASSES = new Set(["networkvideotransmitter", "videocamera"]);

/** The default RTSP ports the probe class checks on a discovered host. */
export const RTSP_PROBE_PORTS = [554, 8554];

const CAMERA_CREDENTIAL_FIELDS = [
  { name: "username", label: "Camera username" },
  { name: "password", label: "Camera password" },
];

/**
 * The WS-Discovery Probe of record: ONVIF's device discovery rides UDP
 * multicast 239.255.255.250:3702; the Probe names the ONVIF network video
 * transmitter type, every compliant device answers with a ProbeMatch.
 */
export function wsDiscoveryProbePacket(messageId = `urn:uuid:${crypto.randomUUID()}`) {
  return [
    "M-SEARCH * HTTP/1.1",
    `HOST: ${WS_DISCOVERY_MULTICAST}:${WS_DISCOVERY_PORT}`,
    'MAN: "ssdp:discover"',
    "MX: 2",
    "ST: dn:NetworkVideoTransmitter",
    "", "",
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"`,
    ` xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing"`,
    ` xmlns:tns="http://schemas.xmlsoap.org/ws/2005/04/discovery">`,
    "<soap:Header>",
    `<wsa:MessageID>${messageId}</wsa:MessageID>`,
    "<wsa:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</wsa:To>",
    "<wsa:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</wsa:Action>",
    "</soap:Header>",
    "<soap:Body>",
    `<tns:Probe xmlns:dn="http://www.onvif.org/ver10/network/wsdl">`,
    "<tns:Types>dn:NetworkVideoTransmitter</tns:Types>",
    "</tns:Probe>",
    "</soap:Body>",
    "</soap:Envelope>",
  ].join("\r\n");
}

/** The XML tag's text for any namespace prefix — ONVIF vendors vary the prefix. */
function xmlTagXml(xml, tag) {
  const match = new RegExp(`<(?:[\\w.-]+:)?${tag}\\s*>([^<]*)<`, "i").exec(xml);
  return match ? match[1].trim() : "";
}

/** Every XAddrs value in the XML ( vendors send one ProbeMatch per device ). */
function xmlTagList(xml, tag) {
  const rows = [];
  const re = new RegExp(`<(?:[\\w.-]+:)?${tag}\\s*>([^<]*)<`, "gi");
  for (const match of xml.matchAll(re)) {
    const value = match[1].trim();
    if (value) rows.push(value);
  }
  return rows;
}

/** Vendor and name from the ONVIF scope set (URL-encoded, space-separated). */
function onvifScopes(scopes) {
  let vendor = null;
  let name = null;
  for (const scope of String(scopes).split(/\s+/).filter(Boolean)) {
    let text = scope;
    try {
      text = decodeURIComponent(scope);
    } catch { /* keep the raw scope */ }
    const nameMatch = /onvif:\/\/(?:www\.)?onvif\.org\/(?:name|hardware)\/(.+)$/i.exec(text);
    if (!nameMatch) continue;
    if (/onvif\.org\/hardware\//i.test(text)) vendor = vendor ?? nameMatch[1].trim();
    else name = name ?? nameMatch[1].trim();
  }
  return { vendor, name };
}

/**
 * Parse one WS-Discovery ProbeMatch answer into camera candidates. A single
 * answer may carry several ProbeMatches; each XAddrs becomes one candidate
 * row. Only answers that name the network video transmitter type propose —
 * the probe asked for cameras, and nothing else may sneak in.
 */
export function parseWsDiscoveryResponse(text, sourceAddress = "") {
  const xml = String(text).slice(String(text).indexOf("<"));
  if (!xml || !/<(?:[\w.-]+:)?ProbeMatches?\b/i.test(xml)) return [];
  const types = xmlTagXml(xml, "Types");
  if (types && !/NetworkVideoTransmitter|VideoEncoder/i.test(types)) return [];
  // Namespace prefixes vary by vendor — find the body block for XAddrs.
  const matches = [];
  for (const xaddrs of xmlTagList(xml, "XAddrs")) {
    const first = xaddrs.split(/\s+/)[0];
    let host = null;
    try {
      host = new URL(first).host;
    } catch { /* unmapped XAddr: fall back to the datagram's source */ }
    const { vendor, name } = onvifScopes(xmlTagXml(xml, "Scopes"));
    matches.push({
      address: host ?? sourceAddress ?? "",
      name: name || null,
      vendor,
      deviceClass: "camera",
      binding: first,
      capabilities: [],
      streamUrls: [],
      requiresCredentials: true,
      credentialFields: CAMERA_CREDENTIAL_FIELDS.map((field) => ({ ...field })),
    });
  }
  return matches.filter((row) => row.address);
}

/**
 * The live ONVIF scan: one bounded WS-Discovery Probe window. `createSocket`
 * is injectable for deterministic tests (bind/send/close/on/addMembership).
 */
export function createOnvifWsDiscoverer({
  createSocket = (type) => dgram.createSocket(type),
  timeoutMs = 3_000,
} = {}) {
  return {
    name: "ONVIF WS-Discovery scan",
    protocol: "onvif",
    async scan() {
      const datagrams = [];
      const addresses = [];
      const socket = createSocket("udp4");
      try {
        socket.on("message", (packet, rinfo) => {
          datagrams.push(packet.toString("utf8"));
          addresses.push(rinfo?.address ?? "");
        });
        await new Promise((resolve, reject) => {
          socket.once("error", reject);
          socket.bind(() => {
            socket.setMulticastLoopback(false);
            socket.addMembership(WS_DISCOVERY_MULTICAST);
            socket.send(wsDiscoveryProbePacket(), WS_DISCOVERY_PORT, WS_DISCOVERY_MULTICAST, (error) => {
              if (error) reject(error);
              else resolve();
            });
          });
        });
        await new Promise((resolve) => setTimeout(resolve, timeoutMs));
      } finally {
        if (typeof socket.close === "function") socket.close();
      }
      return datagrams.flatMap((text, index) => parseWsDiscoveryResponse(text, addresses[index]));
    },
  };
}

/**
 * Camera-class DNS-SD candidates: SRV port gives the stream port, the A
 * record the host; a `_rtsp._tcp` or `_axis-video._tcp` advertisement IS a
 * camera-class advertisement (vendor from the well-known service, otherwise
 * unknown). Every RTSP stream demands credentials until proven otherwise —
 * onboarding asks once at confirm.
 */
export function cameraMdnsCandidates(records, sourceAddress = "") {
  const byName = new Map();
  for (const record of records) {
    if (!byName.has(record.name)) byName.set(record.name, []);
    byName.get(record.name).push(record);
  }
  const answerAll = [...byName.values()].flat();
  const candidates = new Map();
  for (const service of CAMERA_MDNS_SERVICES) {
    const suffix = `${service}.local`;
    const ptrs = answerAll.filter((record) => {
      const lower = String(record.name ?? "").toLowerCase();
      return record.type === 12 && (lower === suffix || lower.endsWith(`.${suffix}`));
    });
    for (const ptr of ptrs) {
      const target = String(ptr.target ?? "");
      const split = target.toLowerCase().indexOf(`.${suffix}`);
      if (split <= 0) continue;
      const instance = target.slice(0, split);
      const rows = byName.get(target) ?? [];
      const srv = rows.find((record) => record.type === 33);
      const a = rows.find((record) => record.type === 1);
      const host = a?.ip ?? sourceAddress ?? srv?.target ?? null;
      if (!host) continue;
      const port = srv?.port ?? null;
      const streamUrl = `rtsp://${host}${port ? `:${port}` : ""}/`;
      const vendor = service === "_axis-video._tcp" ? "Axis" : null;
      const key = `${service}:${host}`;
      if (candidates.has(key)) continue;
      candidates.set(key, {
        address: `${host}${port ? `:${port}` : ""}`,
        name: instance,
        vendor,
        deviceClass: "camera",
        capabilities: [],
        streamUrls: [streamUrl],
        requiresCredentials: true,
        credentialFields: CAMERA_CREDENTIAL_FIELDS.map((field) => ({ ...field })),
      });
    }
  }
  return [...candidates.values()];
}

/** The live camera mDNS scan: the camera-class browse window. */
export function createCameraMdnsDiscoverer({
  createSocket = (type) => dgram.createSocket(type),
  timeoutMs = 4_000,
} = {}) {
  return {
    name: "mDNS camera scan",
    protocol: "mdns",
    async scan() {
      const packets = [];
      const socket = createSocket("udp4");
      try {
        socket.on("message", (packet) => packets.push(packet));
        await new Promise((resolve, reject) => {
          socket.once("error", reject);
          socket.bind(() => {
            socket.setMulticastLoopback(false);
            socket.addMembership(MDNS_MULTICAST);
            socket.send(mdnsQueryPacket(CAMERA_MDNS_SERVICES), MDNS_PORT, MDNS_MULTICAST, (error) => {
              if (error) reject(error);
              else resolve();
            });
          });
        });
        await new Promise((resolve) => setTimeout(resolve, timeoutMs));
      } finally {
        if (typeof socket.close === "function") socket.close();
      }
      return packets.flatMap((packet) => cameraMdnsCandidates(parseDnsResponse(packet)));
    },
  };
}

/**
 * Camera-class SSDP: M-SEARCH answers whose ST is a camera-class device
 * (the ONVIF network video transmitter class among them). Everything else
 * the network advertises is not a camera and never proposes.
 */
export function cameraSsdpCandidates(datagrams, addresses = []) {
  return datagrams
    .map((text, index) => ({ row: parseSsdpResponse(text, addresses[index] ?? ""), index }))
    .filter(({ row }) => row && SSDP_CAMERA_CLASSES.has(String(row.deviceClass ?? "")))
    .map(({ row, index }) => ({
      address: row.address,
      name: row.name ?? null,
      vendor: row.vendor ?? null,
      deviceClass: "camera",
      capabilities: [],
      requiresCredentials: true,
      credentialFields: CAMERA_CREDENTIAL_FIELDS.map((field) => ({ ...field })),
      sourceAddress: addresses[index] ?? "",
    }));
}

/** The live camera SSDP scan: ssdp:all, camera-class answers only. */
export function createCameraSsdpDiscoverer({
  createSocket = (type) => dgram.createSocket(type),
  timeoutMs = 3_000,
} = {}) {
  return {
    name: "SSDP camera scan",
    protocol: "ssdp",
    async scan() {
      const datagrams = [];
      const addresses = [];
      const socket = createSocket("udp4");
      try {
        socket.on("message", (packet, rinfo) => {
          datagrams.push(packet.toString("utf8"));
          addresses.push(rinfo?.address ?? "");
        });
        await new Promise((resolve, reject) => {
          socket.once("error", reject);
          socket.bind(() => {
            const request = [
              "M-SEARCH * HTTP/1.1",
              `HOST: ${SSDP_MULTICAST}:${SSDP_PORT}`,
              'MAN: "ssdp:discover"',
              "MX: 2",
              "ST: ssdp:all",
              "", "",
            ].join("\r\n");
            socket.send(request, SSDP_PORT, SSDP_MULTICAST, (error) => {
              if (error) reject(error);
              else resolve();
            });
          });
        });
        await new Promise((resolve) => setTimeout(resolve, timeoutMs));
      } finally {
        if (typeof socket.close === "function") socket.close();
      }
      return cameraSsdpCandidates(datagrams, addresses);
    },
  };
}

/**
 * RTSP-class probing of the discovered hosts (TS 2): a TCP connect to the
 * host's RTSP port with an RTSP OPTIONS exchange. A cam that answers — 200
 * open, or 401 demanding credentials — proves a live RTSP service and yields
 * a candidate stream URL; the vendor rides the Server or auth realm
 * header when answered. A host that refuses or never answers probes as
 * nothing — never a fabricated stream URL. `connect` is injectable for
 * deterministic tests.
 */
export async function probeRtspHosts(hosts, {
  connect = net.createConnection,
  timeoutMs = 2_000,
  ports = RTSP_PROBE_PORTS,
} = {}) {
  const rows = await Promise.all(
    [...new Set(hosts)].map((host) => probeOneRtspHost(host, { connect, timeoutMs, ports })),
  );
  return rows.filter(Boolean);
}

function hostOnly(address) {
  const text = String(address ?? "").trim();
  if (!text) return null;
  if (text.includes("://")) {
    try {
      return new URL(text).hostname;
    } catch {
      return null;
    }
  }
  // `ip[:port]` — IPv4 keeps the split trivial; bracketed IPv6 rides the
  // bracket-off split.
  return text.replace(/^\[|\]$/g, "").split(":")[0] || null;
}

function probeOneRtspHost(host, { connect, timeoutMs, ports }) {
  if (!host) return null;
  const attempts = ports.map((port) => probeOneRtspPort(host, port, { connect, timeoutMs }));
  // First port that answers wins — a camera serves its RTSP on one port.
  return Promise.race([
    (async () => {
      for (const attempt of attempts) {
        const row = await attempt;
        if (row) return row;
      }
      return null;
    })(),
  ]);
}

async function probeOneRtspPort(host, port, { connect, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const finish = (row) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch { /* already gone */ }
      resolve(row);
    };
    const request = `OPTIONS rtsp://${host}:${port}/ RTSP/1.0\r\nCSeq: 1\r\n\r\n`;
    let socket;
    try {
      socket = connect({ host, port }, () => socket.write(request));
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("error", () => finish(null));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (!buffer.includes("\r\n\r\n")) return;
      const status = /^RTSP\/1\.[01]\s+(\d{3})/m.exec(buffer);
      if (!status) return finish(null);
      const code = Number(status[1]);
      const header = (name) => {
        const match = new RegExp(`^${name}\\s*:\\s*(.+)$`, "im").exec(buffer);
        return match ? match[1].trim() : null;
      };
      const vendor = header("Server")
        ?? (/Realm="(.*?)"/i.exec(buffer)?.[1] ?? null);
      finish({
        host,
        port,
        url: `rtsp://${host}:${port}/`,
        code,
        demandsCredentials: code !== 200,
        vendor,
      });
    });
  });
}

/** Merge one physical camera's protocol rows into a single candidate row. */
export function mergeCameraCandidates(candidates) {
  const PRIORITY = { onvif: 0, mdns: 1, ssdp: 2 };
  const byHost = new Map();
  for (const row of candidates) {
    const host = hostOnly(row.address);
    if (!host) continue;
    const rank = PRIORITY[row.protocol] ?? 9;
    const existing = byHost.get(host);
    if (existing) {
      existing.sources.push(rank);
      existing.streamUrls = union(existing.streamUrls, row.streamUrls);
      existing.vendor = existing.vendor ?? row.vendor ?? null;
      existing.name = existing.name ?? row.name ?? null;
      existing.binding = existing.binding ?? row.binding ?? null;
      existing.requiresCredentials = existing.requiresCredentials || row.requiresCredentials === true;
      existing.credentialFields = mergeCredentialFields(existing.credentialFields, row.credentialFields);
    } else {
      byHost.set(host, {
        address: row.address,
        protocol: row.protocol,
        host,
        sources: [rank],
        name: row.name ?? null,
        vendor: row.vendor ?? null,
        deviceClass: "camera",
        binding: row.binding ?? null,
        streamUrls: [...(row.streamUrls ?? [])],
        requiresCredentials: row.requiresCredentials === true,
        credentialFields: (row.credentialFields ?? []).map((field) => ({ ...field })),
      });
    }
  }
  for (const row of byHost.values()) {
    // One camera, several protocols: the richest source (ONVIF first) is the
    // discovery protocol of record the UI reports.
    const best = Math.min(...row.sources);
    row.protocol = Object.keys(PRIORITY).find((key) => PRIORITY[key] === best) ?? row.protocol;
    delete row.sources;
  }
  return [...byHost.values()];
}

function union(a = [], b = []) {
  return [...new Set([...a, ...b])];
}

function mergeCredentialFields(a = [], b = []) {
  const byName = new Map(a.map((field) => [field.name, field]));
  for (const field of b ?? []) byName.set(field.name, byName.get(field.name) ?? field);
  return [...byName.values()];
}

/**
 * Embed remembered-confirm credentials into a candidate's stream URL —
 * never stored, only handed to the engine's RTSP validation with
 * percent-encoded userinfo. A URL that already carries userinfo keeps it.
 */
export function withStreamCredentials(url, credentials) {
  if (!credentials || typeof credentials !== "object") return url;
  const username = typeof credentials.username === "string" ? encodeURIComponent(credentials.username) : "";
  const password = typeof credentials.password === "string" ? encodeURIComponent(credentials.password) : "";
  if (!username && !password) return url;
  try {
    const parsed = new URL(String(url));
    if (parsed.username || parsed.password) return parsed.toString();
    if (username) parsed.username = username;
    if (password) parsed.password = password;
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * The camera scan pipeline of record (TS 2): the three camera-class scan
 * sources (ONVIF WS-Discovery first-class, the camera mDNS/SSDP browse) run
 * as one bounded scan with per-source fail-soft rows, the discovered hosts
 * ride the RTSP probe, and one physical camera found through several
 * protocols merges into one candidate. Returns {candidates, scans} — the
 * same contract DeviceDiscoveries serves the device path.
 */
export function createCameraScanPipeline({
  discoverers = [],
  connect = net.createConnection,
  scanTimeoutMs = 8_000,
  probeTimeoutMs = 2_500,
} = {}) {
  const sources = discoverers.length ? discoverers : [
    createOnvifWsDiscoverer(),
    createCameraMdnsDiscoverer(),
    createCameraSsdpDiscoverer(),
  ];
  const bounded = (promise) => Promise.race([
    promise,
    new Promise((_resolve, reject) =>
      setTimeout(() => reject(new Error("didn't finish its scan in time.")), scanTimeoutMs)),
  ]);
  return {
    /** The number of registered camera scan sources — the fail-closed check rides it. */
    get size() {
      return sources.length;
    },
    async scan({ timeoutMs = scanTimeoutMs } = {}) {
      const rows = [];
      const scans = [];
      await Promise.all(sources.map(async (source) => {
        try {
          const found = await bounded(Promise.resolve().then(() => source.scan()), timeoutMs);
          const list = Array.isArray(found) ? found : [];
          scans.push({ name: source.name, protocol: source.protocol, count: list.length });
          rows.push(...list.map((row) => ({ ...row, protocol: source.protocol })));
        } catch (cause) {
          scans.push({ name: source.name, protocol: source.protocol, count: 0, error: String(cause?.message ?? cause ?? "the scan source didn't answer") });
        }
      }));
      const merged = mergeCameraCandidates(rows);
      // RTSP-class probing of the discovered hosts: the hosts discovery
      // already saw ride the probe; nothing else is probed.
      let probeRows = [];
      if (merged.length) {
        try {
          probeRows = await probeRtspHosts(merged.map((row) => row.host), {
            connect,
            timeoutMs: probeTimeoutMs,
          });
        } catch { /* the probe degrades alone — advertisement candidates stay */ }
      }
      if (probeRows.length) {
        scans.push({
          name: "RTSP probe",
          protocol: "rtsp",
          count: probeRows.length,
        });
      }
      const probeByHost = new Map(probeRows.map((row) => [row.host, row]));
      return {
        candidates: merged.map((row) => {
          const probe = probeByHost.get(row.host);
          return {
            ...row,
            streamUrls: probe
              ? union(row.streamUrls ?? [], [probe.url])
              : (row.streamUrls ?? []),
            vendor: row.vendor ?? probe?.vendor ?? null,
            requiresCredentials: row.requiresCredentials || probe?.demandsCredentials === true,
            probe: probe ? { port: probe.port, code: probe.code } : null,
          };
        }),
        scans,
      };
    },
  };
}
