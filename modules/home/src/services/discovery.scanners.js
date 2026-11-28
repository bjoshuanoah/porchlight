import dgram from "node:dgram";
import { fail } from "./errors.js";

/**
 * Built-in network discovery scanners (PORCH-161, 008 TS 1: discovery-first
 * device onboarding). Real LAN protocol code, dependency-free on Node's
 * UDP stack:
 *
 *   - DNS-SD browse (`createMdnsDiscoverer`) over multicast DNS, covering
 *     the Matter commissioning advertisements (`_matterc._udp` — the
 *     multi-admin candidate path of record, first-class) alongside the
 *     other device-class advertisements the hub browses (HomeKit `_hap`,
 *     ESPHome `_esphomelib`), reading vendor/device-class/capability hints
 *     from TXT records where they are readable.
 *   - SSDP M-SEARCH (`createSsdpDiscoverer`) over UPnP-class advertisements
 *     (the protocol-scan row of record).
 *
 * Candidate capabilities are "where readable": an advertisement without a
 * readable class still proposes with an empty capability list — the owner
 * names the device's abilities at confirm, and onboarding never guesses a
 * capability the device didn't advertise.
 *
 * Both scanners take an injectable `createSocket` so tests drive the parse
 * and candidate assembly deterministically without touching a real socket;
 * the live defaults ride node:dgram (LAN-first: scanning never leaves the
 * home network by design).
 */

export const MDNS_MULTICAST = "224.0.0.251";
export const MDNS_PORT = 5353;
export const SSDP_MULTICAST = "239.255.255.250";
export const SSDP_PORT = 1900;

/** The device-class service browse set of record (Matter first-class). */
export const BROWSE_SERVICES = [
  { service: "_matterc._udp", protocol: "matter", adapterName: "matter" },
  { service: "_matter._tcp", protocol: "matter", adapterName: "matter" },
  { service: "_hap._tcp", protocol: "mdns", adapterName: "matter" },
  { service: "_esphomelib._tcp", protocol: "mdns", adapterName: "esphome" },
];

/** The DNS-SD meta-query that enumerates every advertised browse type. */
const META_SERVICE = "_services._dns-sd._udp.local";

/** Matter TXT keys of record: vendor+product pair and the device type. */
const MATTER_DEVICE_TYPES = new Map([
  [10, "lock"], [81, "switch"], [256, "light"], [257, "light"],
  [769, "thermostat"], [771, "thermostat"],
]);

/** HomeKit accessory category ids → device classes (PRD 1's device classes). */
const HAP_CATEGORIES = new Map([
  [5, "light"], [6, "lock"], [7, "thermostat"], [10, "switch"],
]);

/**
 * Encode one mDNS PTR-browse query (one question per service, class IN,
 * ID 0 per RFC 6762 §11; the meta-query rides along so multi-record
 * responses surface browse types this build doesn't name yet).
 */
export function mdnsQueryPacket(serviceNames = [...BROWSE_SERVICES.map((entry) => entry.service), META_SERVICE]) {
  const questions = [];
  for (const service of serviceNames) {
    const body = service.split(".").map((part) => {
      const bytes = Buffer.from(part, "utf8");
      if (bytes.length === 0 || bytes.length > 63) fail("E_DISCOVERY_INVALID", `A service label must be 1..63 bytes: "${part}"`);
      return Buffer.concat([Buffer.from([bytes.length]), bytes]);
    });
    questions.push(Buffer.concat([
      ...body,
      Buffer.from([0]),
      Buffer.from([0, 12, 0, 1]), // QTYPE PTR (12), QCLASS IN (1)
    ]));
  }
  // Header: ID 0, QR=0/OPCODE=0/RCODE=0 flags 0, QDCOUNT=len(questions).
  const header = Buffer.alloc(12);
  header.writeUInt16BE(questions.length, 10);
  return Buffer.concat([header, ...questions]);
}

/**
 * Parse one mDNS response packet (RFC 1035 §4.1 with §4.1.4 compression).
 * Returns one record per answer/additional record:
 *   { type, name (decoded), target?, port?, txt?, ... }
 */
export function parseDnsResponse(buffer) {
  if (buffer.length < 12) return [];
  const records = [];
  const qdcount = buffer.readUInt16BE(4);
  const ancount = buffer.readUInt16BE(6);
  const arcount = buffer.readUInt16BE(10);
  let offset = 12;
  // Skip the question section verbatim.
  for (let i = 0; i < qdcount; i += 1) {
    offset = skipName(buffer, offset);
    offset += 4;
  }
  const totals = ancount + arcount;
  for (let i = 0; i < totals; i += 1) {
    // LAN advertisements can be malformed — a record that doesn't fit
    // degrades to what was already parsed, never a RangeError.
    if (offset + 10 > buffer.length) break;
    const name = readName(buffer, offset);
    offset = name.nextOffset;
    if (offset + 10 > buffer.length) break;
    const type = buffer.readUInt16BE(offset);
    offset += 2 + 2 + 4; // TYPE + CLASS + TTL
    const rdlength = buffer.readUInt16BE(offset);
    offset += 2;
    const rdata = buffer.subarray(offset, offset + rdlength);
    const record = { type, name: name.value };
    if (type === 12) { // PTR: rdata is a domain name
      const target = readName(buffer, offset);
      record.target = target.value;
    } else if (type === 33 && rdlength >= 6) { // SRV: priority, weight, port, target
      record.port = rdata.readUInt16BE(4);
      const target = readName(buffer, offset + 6);
      if (target.value) record.target = target.value;
    } else if (type === 16) { // TXT: rdata is character-strings
      record.txt = [];
      let cursor = 0;
      while (cursor < rdlength) {
        const length = rdata[cursor];
        if (cursor + 1 + length > rdlength) break;
        record.txt.push(safeText(rdata.subarray(cursor + 1, cursor + 1 + length)));
        cursor += 1 + length;
      }
    } else if (type === 1 && rdlength === 4) { // A
      record.ip = `${rdata[0]}.${rdata[1]}.${rdata[2]}.${rdata[3]}`;
    }
    offset += rdlength;
    records.push(record);
  }
  return records;
}

/** Parse the TXT record's key=value pairs ("VP=0x0BCD" → { VP: "0x0BCD" }). */
export function parseTxtPairs(txt = []) {
  const pairs = {};
  for (const entry of txt) {
    const eq = entry.indexOf("=");
    if (eq === -1) continue;
    pairs[safeText(Buffer.from(entry.slice(0, eq)))] = safeText(Buffer.from(entry.slice(eq + 1)));
  }
  return pairs;
}

/**
 * Assemble DNS-SD candidates from parsed browse responses: a PTR answer
 * naming one of the browsed services proposes one candidate per instance,
 * enriched by the instance's SRV (port/target), TXT (hints), and A (ip)
 * records where they ride along. Capabilities are only ever what was read.
 */
export function dnsSdCandidates(records, sourceAddress, { services = BROWSE_SERVICES } = {}) {
  const byName = new Map();
  for (const record of records) {
    if (!byName.has(record.name)) byName.set(record.name, []);
    byName.get(record.name).push(record);
  }
  const candidates = new Map(); // `${protocol}:${address}` → candidate
  for (const entry of services) {
    const lowerService = entry.service.toLowerCase();
    const answerAll = [...byName.values()].flat();
    const ptrs = answerAll.filter((record) =>
      record.type === 12
      && (record.name.toLowerCase() === `${lowerService}.local`
        || record.name.toLowerCase().endsWith(`.${lowerService}.local`)));
    for (const ptr of ptrs) {
      const target = String(ptr.target ?? "");
      const suffix = `.${lowerService}.local`;
      const lowerTarget = target.toLowerCase();
      const split = lowerTarget.indexOf(suffix);
      if (split <= 0 && lowerTarget !== `${lowerService}.local`) continue;
      const instance = split > 0 ? target.slice(0, split) : ptr.name.split(".")[0];
      const instanceRecords = byName.get(target) ?? [];
      const srv = instanceRecords.find((record) => record.type === 33);
      const a = instanceRecords.find((record) => record.type === 1);
      const txt = instanceRecords.find((record) => record.type === 16);
      const pairs = txt ? parseTxtPairs(txt.txt ?? []) : {};
      const host = a?.ip ?? sourceAddress ?? srv?.target ?? null;
      if (!host) continue;
      const candidate = {
        address: `${host}${srv?.port ? `:${srv.port}` : ""}`,
        name: instance,
        adapterName: entry.adapterName,
        binding: srv?.target ?? target,
        vendor: null,
        deviceClass: null,
        capabilities: [],
      };
      if (entry.protocol === "matter") {
        // Matter commissioning-advertisement TXT: VP (vendor+product, hex),
        // DT (device type, decimal), CM (commissioning mode). A `_matterc`
        // instance is a commissioning candidate — onboarding needs its
        // pairing code at confirm (transient: pairing codes are one-time).
        const vendor = typeof pairs.VP === "string" ? pairs.VP.split("#")[0] : null;
        candidate.vendor = vendor ? `Matter vendor ${vendor}` : "Matter";
        const deviceType = Number(pairs.DT);
        candidate.deviceClass = MATTER_DEVICE_TYPES.get(Number.isInteger(deviceType) ? deviceType : -1)
          ?? (pairs.DT !== undefined ? `matter type ${pairs.DT}` : null);
        candidate.requiresCredentials = true;
        candidate.credentialFields = [{ name: "pairingCode", label: "Matter pairing code" }];
        candidate.credentialTransient = true;
      } else if (entry.service === "_hap._tcp") {
        // HomeKit TXT: md (model), id (accessory id); the category id maps
        // to a device class where readable, and every category stays a class.
        candidate.name = pairs.md || instance;
        candidate.vendor = pairs.id ? `HomeKit accessory ${pairs.id.slice(0, 4)}` : "HomeKit";
        const category = Number(pairs.ci);
        candidate.deviceClass = HAP_CATEGORIES.get(Number.isInteger(category) ? category : -1)
          ?? (pairs.ci !== undefined ? `homekit category ${pairs.ci}` : "homekit accessory");
      } else if (entry.service === "_esphomelib._tcp") {
        candidate.vendor = "ESPHome";
      }
      const key = `${entry.protocol}:${candidate.address}`;
      const existing = candidates.get(key);
      if (existing && (existing.capabilities?.length ?? 0) >= 1) continue;
      candidates.set(key, candidate);
    }
  }
  return [...candidates.values()];
}

/**
 * The live DNS-SD scan: one bounded browse window; every advertisement
 * heard inside it becomes a candidate. `createSocket` is injectable for
 * deterministic tests (the fake must expose bind/send/close/on/addMembership).
 */
export function createMdnsDiscoverer({
  createSocket = (type) => dgram.createSocket(type),
  timeoutMs = 4_000,
  services = BROWSE_SERVICES,
} = {}) {
  return {
    name: "mdns scan",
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
            socket.send(mdnsQueryPacket(services.map((entry) => entry.service)), MDNS_PORT, MDNS_MULTICAST, (error) => {
              if (error) reject(error);
              else resolve();
            });
          });
        });
        await new Promise((resolve) => setTimeout(resolve, timeoutMs));
      } finally {
        if (typeof socket.close === "function") socket.close();
      }
      return packets.flatMap((packet) =>
        dnsSdCandidates(parseDnsResponse(packet), null, { services }));
    },
  };
}

/**
 * Parse one SSDP M-SEARCH response ("HTTP/1.1 200 OK" + ST/USN/LOCATION/
 * SERVER headers) into one candidate; only M-SEARCH answers count —
 * NOTIFY advertisements alone don't propose.
 */
const SSDP_SKIP_TOKENS = /(upnp|^linux|^windows|^mac\s?os|^unix|^freebsd|^posix)/i;

export function parseSsdpResponse(text, sourceAddress = "") {
  const lines = String(text).split(/\r?\n/);
  if (!/^HTTP\/1\.[01]\s+200/i.test(lines[0] ?? "")) return null;
  const headers = {};
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    headers[line.slice(0, colon).trim().toUpperCase()] = line.slice(colon + 1).trim();
  }
  const target = headers.ST;
  if (!target) return null;
  let address = sourceAddress;
  if (headers.LOCATION) {
    try {
      address = new URL(headers.LOCATION).host;
    } catch { /* keep the source address */ }
  }
  if (!address) return null;
  let vendor = null;
  const serverTokens = (headers.SERVER ?? "").split(/\s+/).filter(Boolean);
  const vendorToken = serverTokens.filter((token) => !SSDP_SKIP_TOKENS.test(token)).pop();
  if (vendorToken) vendor = vendorToken;
  const deviceMatch = /:device:([a-z0-9-]+):/i.exec(target);
  return {
    address,
    name: headers.FRIENDLYNAME ?? headers.USN ?? null,
    vendor,
    deviceClass: deviceMatch ? deviceMatch[1].toLowerCase() : null,
    capabilities: [],
  };
}

/** The live SSDP scan: one bounded M-SEARCH window against ssdp:all. */
export function createSsdpDiscoverer({
  createSocket = (type) => dgram.createSocket(type),
  timeoutMs = 3_000,
  searchTarget = "ssdp:all",
} = {}) {
  return {
    name: "ssdp scan",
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
              `ST: ${searchTarget}`,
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
      return datagrams
        .map((text, index) => parseSsdpResponse(text, addresses[index]))
        .filter(Boolean)
        .map((row) => ({ ...row, adapterName: "upnp", protocol: "ssdp" }));
    },
  };
}

function safeText(bytes) {
  // Strip control characters without a control-regex: DNS labels are byte
  // strings, and lint bans control-regex ranges for good readbility.
  const decoded = Buffer.from(bytes).toString("utf8");
  let text = "";
  for (const char of decoded) {
    const code = char.charCodeAt(0);
    text += (code < 32 || code === 127) && char !== "\t" ? " " : char;
  }
  return text.trim();
}

/** Skip a (possibly compressed) domain name; returns the name's end offset. */
function skipName(buffer, offset) {
  let guard = 40;
  while (guard-- > 0 && offset < buffer.length) {
    const length = buffer[offset];
    if (length === 0) return offset + 1;
    if ((length & 0xc0) === 0xc0) return offset + 2;
    offset += 1 + length;
  }
  return offset;
}

/** Read a (possibly compressed) domain name with a hop-limited pointer chase. */
function readName(buffer, offset) {
  const labels = [];
  let end = offset;
  let hops = 20;
  let cursor = offset;
  while (hops-- > 0 && cursor < buffer.length) {
    const length = buffer[cursor];
    if (length === 0) {
      // The zero terminator closes the name — the type field follows it.
      end = cursor + 1;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      // RFC 1035 §4.1.4: a pointer can only close a name, never precede
      // labels — the end offset is already settled by the label run.
      if (end === offset) end = cursor + 2;
      cursor = ((length & 0x3f) << 8) | buffer[cursor + 1];
      continue;
    }
    if (cursor + 1 + length > buffer.length) {
      // A label that overruns the packet: stop the chase here rather than
      // walk off the wire — the name is garbage, the packet is malformed.
      break;
    }
    labels.push(safeText(buffer.subarray(cursor + 1, cursor + 1 + length)));
    end = Math.min(cursor + 1 + length, buffer.length);
    cursor += 1 + length;
  }
  return { value: labels.join("."), nextOffset: end };
}
