import { fail } from "./errors.js";
import { requireSession, requireSignedSession } from "../util/writes.js";
import { ACCESS_OWNER_ONLY } from "./scopes.js";

/**
 * Discovery service (PORCH-161, 008 PRD 1 / TS 1: Smart device onboarding,
 * discovery first, never address entry). The hub scans the home network for
 * device advertisements — Matter commissioning candidates first-class,
 * mDNS/SSDP advertisements, hub-protocol scans where a connected adapter
 * exposes them — and returns found candidates {address, vendor, device
 * class, capabilities where readable}. The owner confirms candidates one at
 * a time: credentials are requested ONLY when the device demands them (once,
 * remembered by the hub), and onboarding rides the normal device register +
 * read-back path (capability read, room/area assignment, live state
 * read-back, adapter binding). Nothing auto-joins: registration is
 * confirmation-gated, and EVERY discovery/onboarding action lands an audit
 * row (audit type `discovery`, the TS 1 audit family extended by this task).
 *
 * Manual entry stays available as the explicit fallback through the
 * existing device register route — it is never the front door.
 *
 * The scan seam (DeviceDiscoveries) and the adapter registry's optional
 * per-adapter discover() are injected by assembly; an empty registry fails
 * closed with plain language — discovery never reports an empty network as
 * if it had scanned.
 */
export const DISCOVERY_STATUS = { FOUNDED: "found", CONFIRMED: "confirmed" };

const CREDENTIAL_FIELD_MAX = 256;

export class DiscoveryService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} candidates — the
   *     discovered-candidate store (home-scoped, nothing auto-joins).
   * @param {import("@porchlight/shared").CollectionLike} credentials — the
   *     hub's own credential store (device passwords remembered at confirm;
   *     nothing here is shared with any cloud-hub surface — ac-4).
   * @param {import("./home.service.js").HomeService} homes
   * @param {import("./device.service.js").DeviceService} devices — the
   *     onboarding path of record (register + read-back, one code path).
   * @param {import("./audit.service.js").HomeAuditService} audit
   * @param {import("./discovery.registry.js").DeviceDiscoveries} discoveries
   * @param {() => string} [now]
   * @param {import("./matter.adapter.js").MatterAdapter|null} [matterAdapter]
   * @param {(({ homeId, candidate, phase, at }) => void | Promise<void>) | null} [progress]
   *     The commissioning progress publisher (the hub's live event channel,
   *     wired by assembly). Each Matter phase runs hub-side and is
   *     published as it happens; the app is a control surface only and
   *     never performs a network exchange. Absent → phases ride the HTTP
   *     confirm lifecycle only.
   */
  constructor(candidates, credentials, homes, devices, audit, discoveries, identity, now = defaultNow, matterAdapter = null, progress = null) {
    this.candidates = candidates;
    this.credentials = credentials;
    this.homes = homes;
    this.devices = devices;
    this.audit = audit;
    this.discoveries = discoveries ?? null;
    this.verifySession = identity.verifySession;
    this.registeredDeviceKey = identity.registeredDeviceKey ?? null;
    this.now = now;
    this.matterAdapter = matterAdapter;
    this.progress = progress;
  }

  /**
   * POST /homes/:homeId/devices/discovery — the owner's scan. Owner-only
   * (the add-device surface is the owner's), merged across every registered
   * discoverer plus any hub adapters exposing their own protocol scans.
   * Candidates persist per home; already-onboarded devices never re-propose.
   */
  async discover({ accessToken, homeId } = {}) {
    const { did } = await requireSession({ accessToken, verifySession: this.verifySession });
    const authorized = await this.homes.authorizeMember({ did, homeId });
    if (authorized.access?.accessClass !== "owner-membership") {
      return fail("E_NOT_PERMITTED", ACCESS_OWNER_ONLY);
    }
    const { candidates: found, scans } = await this.#scan();
    if (scans.length === 0) {
      return fail("E_NO_DISCOVERY", "No device discovery is connected to this hub yet — connect a discovery source (network scan or a device adapter) and try again.");
    }
    const known = new Map();
    for (const credentialRow of await this.credentials.find({})) {
      if (credentialRow.homeId !== String(homeId)) continue;
      known.set(`${credentialRow.adapterName}:${credentialRow.address}`, true);
    }
    const proposed = [];
    for (const candidate of found) {
      const existing = await this.candidates.findOne({ homeId: String(homeId), protocol: candidate.protocol, address: candidate.address });
      if (existing?.status === DISCOVERY_STATUS.CONFIRMED) continue; // never re-propose an onboarded device
      const set = {
        homeId: String(homeId),
        protocol: candidate.protocol,
        address: candidate.address,
        adapterName: candidate.adapterName,
        binding: candidate.binding ?? candidate.address,
        vendor: candidate.vendor ?? null,
        name: candidate.name ?? null,
        deviceClass: candidate.deviceClass ?? null,
        capabilities: candidate.capabilities ?? [],
        requiresCredentials: candidate.requiresCredentials === true,
        credentialFields: candidate.credentialFields ?? [],
        credentialTransient: candidate.credentialTransient === true,
        credentialsKnown: known.has(`${candidate.adapterName}:${candidate.address}`),
        status: existing?.status ?? DISCOVERY_STATUS.FOUNDED,
        discoveredAt: this.now(),
      };
      let row = existing;
      if (existing) {
        row = await this.candidates.updateOne({ _id: existing._id }, { $set: set });
        if (row === false) row = { ...existing, ...set };
      } else {
        row = {
          _id: `dsc_${crypto.randomUUID()}`,
          ...set,
        };
        await this.candidates.insertOne(row);
        row = await this.candidates.findOne({ _id: row._id }) ?? row;
      }
      proposed.push(row);
    }
    await this.audit.record({
      type: "discovery",
      homeId,
      actorIdentityRef: did,
      detail: { count: proposed.length, scans },
      outcome: "found",
    });
    return { candidates: proposed.sort(byName).map((row) => this.view(row)), scans, scannedAt: this.now() };
  }

  /**
   * POST /homes/:homeId/devices/discovery/confirm — the owner confirms ONE
   * candidate. Payload: { candidateId, areaId, name?, capabilities?,
   * credentials? }. Credentials are demanded only when the candidate
   * requires them and the hub doesn't already remember them; a remembered
   * credential is reused silently (asked once). Onboarding rides the device
   * register path (capability read, area assignment, adapter binding), then
   * the live state read-back answers confirmed or failed with the reason —
   * the same three-state law the command path uses.
   */
  async confirm({ accessToken, homeId, payload, signature } = {}) {
    const { did } = await requireSignedSession({
      accessToken, payload, signature,
      verifySession: this.verifySession,
      registeredDeviceKey: this.registeredDeviceKey,
    });
    const authorized = await this.homes.authorizeMember({ did, homeId });
    if (authorized.access?.accessClass !== "owner-membership") {
      return fail("E_NOT_PERMITTED", ACCESS_OWNER_ONLY);
    }
    const candidate = await this.candidates.findOne({ _id: String(payload?.candidateId ?? ""), homeId: String(homeId) });
    if (!candidate) {
      return fail("E_CANDIDATE_NOT_FOUND", "That candidate isn't on this home's discovery list — scan again and confirm from the fresh list.");
    }
    if (candidate.status === DISCOVERY_STATUS.CONFIRMED) {
      return fail("E_CANDIDATE_CONFIRMED", "That device already joined this home.");
    }
    if (candidate.requiresCredentials) {
      const fields = candidate.credentialFields ?? [];
      const missing = fields.filter((field) => !readField(payload?.credentials, field.name));
      if (missing.length > 0) {
        const remembered = await this.credentials.findOne({ homeId: String(homeId), adapterName: candidate.adapterName, address: candidate.address });
        if (!remembered) {
          return fail("E_CREDENTIALS_REQUIRED", `This device needs its credentials to join — ${fields.map((field) => field.label ?? field.name).join(", ")}. Enter them once; Porchlight remembers them for this device.`);
        }
      }
    }
    let commissioned = null;
    if (candidate.adapterName === "matter") {
      if (!this.matterAdapter) {
        return fail("E_MATTER_UNAVAILABLE", "The Matter controller is not ready on this hub. Check the hub setup, then try again.");
      }
      const pairingCode = readField(payload?.credentials, "pairingCode");
      if (!pairingCode) return fail("E_CREDENTIALS_REQUIRED", "Enter this device's 11-digit pairing code to continue.");
      // PORCH-185: every phase publishes as the hub's own operation produces
      // it — the app renders progress in family language and watches; the
      // exchanges themselves never leave the hub (the hub is the network
      // actor, source-blind: at-home and through-the-tunnel add identically).
      const onProgress = this.progress
        ? (phase) => {
            try {
              void this.progress({ homeId, candidate: this.view(candidate), phase, at: this.now() });
            } catch {
              // A progress-publishing failure never breaks the commissioning
              // itself; the HTTP lifecycle still carries the outcome.
            }
          }
        : undefined;
      commissioned = await this.matterAdapter.commission({ address: candidate.address, pairingCode, onProgress });
    }
    const regPayload = {
      name: typeof payload?.name === "string" && payload.name.trim() ? payload.name : candidate.name ?? `${candidate.vendor ?? candidate.deviceClass ?? "Discovered device"} ${candidate.address}`,
      areaId: payload?.areaId,
      capabilities: commissioned?.capabilities ?? (candidate.capabilities?.length ? candidate.capabilities : (Array.isArray(payload?.capabilities) ? payload.capabilities : [])),
      adapter: {
        name: candidate.adapterName,
        binding: commissioned?.binding ?? candidate.binding ?? candidate.address,
      },
    };
    let device;
    try {
      ({ device } = await this.devices.registerForActor({
        did, homeId, payload: regPayload,
        ...(commissioned ? { initialState: commissioned.state, stateConfirmedAt: commissioned.at } : {}),
      }));
    } catch (cause) {
      if (commissioned) await this.matterAdapter.rollback(commissioned.binding);
      throw cause;
    }
    if (candidate.requiresCredentials && !candidate.credentialTransient
      && (payload?.credentials && typeof payload.credentials === "object")) {
      // Credentials once, at confirm — the hub remembers (its OWN store; no
      // cloud-hub surface ever holds device credentials). Remembered only
      // when the onboarding lands.
      const fields = candidate.credentialFields ?? [];
      const complete = fields.length > 0 && fields.every((field) => readField(payload.credentials, field.name));
      if (complete) {
        await this.credentials.insertOne({
          _id: `dcred_${crypto.randomUUID()}`,
          homeId: String(homeId),
          adapterName: candidate.adapterName,
          address: candidate.address,
          fields: fields.map((field) => ({ name: field.name, value: readField(payload.credentials, field.name) })),
          createdAt: this.now(),
        });
      }
    }
    const candidateSet = { status: DISCOVERY_STATUS.CONFIRMED, deviceId: device._id, confirmedAt: this.now() };
    const updated = await this.candidates.updateOne({ _id: candidate._id }, { $set: candidateSet });
    const candidateView = this.view(updated === false ? { ...candidate, ...candidateSet } : { ...candidate, ...candidateSet });
    // The live state read-back of record — confirmed state or the plain
    // stale reason, never an optimistic flip.
    let read;
    try {
      ({ read } = await this.devices.readState({ accessToken, homeId, deviceId: device._id }));
    } catch (cause) {
      read = { outcome: "failed", reason: cause?.message ?? "The device didn't report its state." };
    }
    await this.audit.record({
      type: "discovery",
      homeId,
      deviceId: device._id,
      actorIdentityRef: did,
      detail: { candidateId: candidate._id, protocol: candidate.protocol, address: candidate.address, vendor: candidate.vendor, readBack: read?.outcome ?? "failed" },
      outcome: "confirmed",
    });
    return { device, read: read ?? { outcome: "failed", reason: "The device didn't report its state." }, candidate: candidateView };
  }

  /** The candidate view the add-device surface renders — no secrets. */
  view(candidate) {
    return {
      _id: candidate._id,
      homeId: candidate.homeId,
      protocol: candidate.protocol,
      address: candidate.address,
      adapterName: candidate.adapterName,
      name: candidate.name ?? null,
      vendor: candidate.vendor ?? null,
      deviceClass: candidate.deviceClass ?? null,
      capabilities: candidate.capabilities ?? [],
      requiresCredentials: candidate.requiresCredentials === true,
      credentialFields: candidate.credentialFields ?? [],
      credentialTransient: candidate.credentialTransient === true,
      credentialsKnown: candidate.credentialsKnown === true,
      status: candidate.status ?? DISCOVERY_STATUS.FOUNDED,
      deviceId: candidate.deviceId ?? null,
      discoveredAt: candidate.discoveredAt ?? null,
    };
  }

  /** Every registered discoverer plus hub adapters exposing their own scans. */
  async #scan() {
    const scan = this.discoveries && this.discoveries.size > 0
      ? await this.discoveries.scan()
      : { candidates: [], scans: [] };
    const adapterRow = this.devices?.adapters ? await this.devices.adapters.discoverAll() : { candidates: [], scans: [] };
    return {
      candidates: [...scan.candidates, ...adapterRow.candidates],
      scans: [...scan.scans, ...adapterRow.scans],
    };
  }
}

function readField(credentials, name) {
  if (!credentials || typeof credentials !== "object") return null;
  const value = credentials[name];
  if (typeof value !== "string" || !value.trim() || value.length > CREDENTIAL_FIELD_MAX) return null;
  return value.trim();
}

function byName(a, b) {
  return String(a.name ?? "").localeCompare(String(b.name ?? "")) || String(a.address).localeCompare(String(b.address));
}

function defaultNow() {
  return new Date().toISOString();
}

export default DiscoveryService;
