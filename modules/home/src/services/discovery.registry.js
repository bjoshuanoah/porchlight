import { fail } from "./errors.js";

/**
 * Device discovery seam (PORCH-161, 008 PRD 1 / TS 1: discovery-first
 * device onboarding). The home module owns the scan machinery and the
 * candidate contract; scan implementations register by protocol at
 * assembly (Matter commissioning candidates via multi-admin DNS-SD, mDNS/
 * SSDP advertisements, and hub-protocol scans where a connected hub
 * exposes them — vendor adapter implementations may also ride the adapter
 * registry's optional discover()). Nothing here is built to a specific
 * vendor fleet.
 *
 * Discoverer contract (implementations must satisfy, contract-tested):
 *   name: string — the implementer's label for the scan report rows.
 *   protocol: string — the discovery protocol this implementer covers
 *     ("matter" | "mdns" | "ssdp" | …); candidates from one discoverer
 *     carry it verbatim.
 *   scan() → candidate[] — the found candidates, ideally each:
 *   address: string — the device's source address (host or ip[:port]).
 *     adapterName: string — the device adapter onboarding should bind.
 *     vendor?, name?, deviceClass?, capabilities?, binding?,
 *     requiresCredentials?, credentialFields?, credentialTransient? —
 *     capabilities only "where readable" (PRD 1): an empty array is a
 *     valid candidate, onboarding asks the owner at confirm.
 *     streamUrls? (PORCH-160 camera candidates) — the candidate's probed
 *     or advertised stream URLs of record; camera onboarding validates ONE
 *     of them against the engine at confirm.
 *
 * A stalled discoverer must fail FAST: every scan is race-bounded, so one
 * dead scan source degrades to an error row instead of a spinner to
 * nowhere — the hub's best-effort, explained-state law on the scan path.
 */
export const DEVICE_SCAN_TIMEOUT_MS = 8_000;
export const MAX_CANDIDATE_TEXT = 160;

export class DeviceDiscoveries {
  constructor({ scanTimeoutMs = DEVICE_SCAN_TIMEOUT_MS } = {}) {
    this.discoverers = new Map();
    this.scanTimeoutMs = scanTimeoutMs;
  }

  /** The number of registered discoverers — the fail-closed check rides it. */
  get size() {
    return this.discoverers.size;
  }

  /** Register one discoverer implementation by protocol. */
  register(discoverer) {
    const name = discoverer?.name;
    if (typeof name !== "string" || !name || typeof discoverer.protocol !== "string" || !discoverer.protocol) {
      return fail("E_DISCOVERY_INVALID", "A device discoverer needs a name and a protocol.");
    }
    if (typeof discoverer.scan !== "function") {
      return fail("E_DISCOVERY_INVALID", `Device discoverer ${name} doesn't implement the scan contract.`);
    }
    this.discoverers.set(discoverer.protocol, discoverer);
    return discoverer;
  }

  /**
   * One bounded scan across every registered discoverer. Each discoverer
   * degrades independently: its failure (throw, non-array, or stall) lands
   * as that row's error while the others' candidates still return.
   */
  async scan({ timeoutMs = this.scanTimeoutMs } = {}) {
    const candidates = new Map(); // `${protocol}:${address}` → candidate
    const scans = [];
    for (const discoverer of this.discoverers.values()) {
      try {
        const found = await bounded(
          Promise.resolve().then(() => discoverer.scan()),
          timeoutMs,
          `${discoverer.name} didn't finish its scan in time.`,
        );
        const rows = Array.isArray(found) ? found : [];
        let count = 0;
        for (const row of rows) {
          const candidate = normalizeCandidate(row, discoverer.protocol);
          if (!candidate) continue;
          count += 1;
          const key = `${candidate.protocol}:${candidate.address}`;
          const existing = candidates.get(key);
          // One device can advertise on several protocols; the richer row
          // (readable capabilities) wins, the lighter one survives as vendor.
          if (existing && (existing.capabilities?.length ?? 0) >= (candidate.capabilities?.length ?? 0)) continue;
          candidates.set(key, candidate);
        }
        scans.push({ name: discoverer.name, protocol: discoverer.protocol, count });
      } catch (cause) {
        scans.push({
          name: discoverer.name,
          protocol: discoverer.protocol,
          count: 0,
          error: String(cause?.message ?? cause ?? "The scan source didn't answer."),
        });
      }
    }
    return { candidates: [...candidates.values()], scans };
  }
}

function bounded(promise, timeoutMs, timeoutMessage) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The candidate of record: text-bounded, protocol-stamped, never guessed. */
function normalizeCandidate(row, protocol) {
  const address = typeof row?.address === "string" ? row.address.trim().slice(0, MAX_CANDIDATE_TEXT) : "";
  if (!address) return null;
  const candidate = { address, protocol: String(protocol) };
  for (const field of ["name", "vendor", "deviceClass", "adapterName", "binding"]) {
    if (typeof row?.[field] === "string" && row[field].trim()) {
      candidate[field] = row[field].trim().slice(0, MAX_CANDIDATE_TEXT);
    }
  }
  if (Array.isArray(row?.capabilities)) {
    candidate.capabilities = row.capabilities
      .filter((capability) => typeof capability === "string" && capability.trim())
      .map((capability) => capability.trim().slice(0, 64))
      .slice(0, 8);
  } else {
    candidate.capabilities = [];
  }
  // PORCH-160: the camera candidates' probed/advertised stream URLs of
  // record — bounded text, at most four; onboarding validates exactly one
  // of them against the engine at confirm.
  if (Array.isArray(row?.streamUrls)) {
    candidate.streamUrls = row.streamUrls
      .filter((url) => typeof url === "string" && url.trim())
      .map((url) => url.trim().slice(0, MAX_CANDIDATE_TEXT))
      .slice(0, 4);
  }
  if (row?.requiresCredentials === true) {
    candidate.requiresCredentials = true;
    candidate.credentialFields = (Array.isArray(row?.credentialFields) ? row.credentialFields : [])
      .filter((field) => typeof field?.name === "string" && field.name.trim())
      .slice(0, 4)
      .map((field) => ({
        name: field.name.trim().slice(0, 64),
        label: typeof field?.label === "string" && field.label.trim() ? field.label.trim().slice(0, 120) : field.name.trim(),
      }));
    // Matter pairing codes are one-time use — demanded again at the next
    // confirm; a remembered password (credentialTransient absent/falsy) is
    // the stored-once kind.
    candidate.credentialTransient = row?.credentialTransient === true;
  }
  return candidate;
}

export default DeviceDiscoveries;
