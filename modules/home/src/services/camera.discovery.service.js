import { fail } from "./errors.js";
import { requireSignedSession, requireSession } from "../util/writes.js";
import { withStreamCredentials, mergeCameraCandidates } from "./discovery.camera.scanners.js";

/**
 * Camera discovery service (PORCH-160, 008 PRD 2 / TS 2: Discovery and
 * onboarding, discovery first, never URL entry). The hub scans the home
 * network for camera-class services — ONVIF device discovery first-class
 * (WS-Discovery), the camera-class mDNS/SSDP advertisements, and
 * RTSP-class probing of the discovered hosts — and returns found candidates
 * {source address, vendor, discovery protocol, candidate stream URLs}. The
 * owner confirms candidates ONE at a time: credentials are requested ONLY
 * when the camera demands them (once, remembered by the hub's own store),
 * and onboarding rides the ONE camera register path (engine RTSP
 * validation, live-video verify, recording enable, home/area association)
 * — exactly like a manual add, never a second mechanics. Nothing
 * auto-joins: registration is confirmation-gated, and EVERY
 * discovery/onboarding action lands an audit row (audit type `discovery`,
 * the TS 1 audit family, detail carrying the camera kind).
 *
 * Manual stream-URL entry stays available as the explicit fallback through
 * the existing camera register route — never the front door.
 *
 * The scan seam (the camera pipeline) is injected by assembly; an absent
 * pipeline fails closed with plain language — camera discovery never
 * reports an empty network as if it had scanned.
 */
export const CAMERA_DISCOVERY_STATUS = { FOUNDED: "found", CONFIRMED: "confirmed" };

/** The credential adapter name the hub remembers camera credentials under. */
const CAMERA_CREDENTIAL_ADAPTER = "camera";

export class CameraDiscoveryService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} candidates — the
   *     camera discovery candidate store (per home, never a secret carrier).
   * @param {import("@porchlight/shared").CollectionLike} credentials — the
   *     hub's OWN discovery credential store (camera rows keyed
   *     adapterName "camera").
   * @param {import("./home.service.js").HomeService} homes
   * @param {import("./camera.service.js").CameraService} cameraService — the
   *     ONE onboarding path of record (registerForActor + live-video verify).
   * @param {import("./audit.service.js").HomeAuditService} audit
   * @param {{ size: number, scan: () => Promise<{candidates: object[], scans: object[]}> } | null} cameraDiscoveries
   * @param {{ verifySession, registeredDeviceKey }} identity
   * @param {() => string} [now]
   */
  constructor(cameraCandidates, credentials, homes, cameraService, audit, cameraDiscoveries, identity, now = defaultNow) {
    this.candidates = cameraCandidates;
    this.credentials = credentials;
    this.homes = homes;
    this.cameraService = cameraService;
    this.audit = audit;
    this.discoveries = cameraDiscoveries ?? null;
    this.verifySession = identity.verifySession;
    this.registeredDeviceKey = identity.registeredDeviceKey ?? null;
    this.now = now;
  }

  /**
   * POST /homes/:homeId/cameras/discovery — the owner's scan. Owner-only
   * (the add-camera surface is the owner's), merged across every camera
   * scan source with each degrading alone. Candidates persist per home;
   * an already-onboarded camera never re-proposes.
   */
  async discover({ accessToken, homeId } = {}) {
    const { did } = await requireSession({ accessToken, verifySession: this.verifySession });
    const authorized = await this.homes.authorizeMember({ did, homeId });
    if (authorized.access?.accessClass !== "owner-membership" || authorized.role !== "owner") {
      return fail("E_NOT_PERMITTED", "Scanning for cameras is the home owner's surface — ask them to open add-camera.");
    }
    if (!this.discoveries || this.discoveries.size === 0) {
      return fail("E_NO_DISCOVERY", "No camera discovery is connected to this hub yet — connect the camera scan source and try again, or add the camera with manual entry.");
    }
    const { candidates: found, scans } = await this.discoveries.scan();
    // One physical camera found through several protocols proposes ONCE —
    // the richest source (ONVIF first) carries the row of record; the
    // probed/advertised stream paths union into it.
    const merged = mergeCameraCandidates(found);
    const known = new Map();
    for (const row of await this.credentials.find({ adapterName: CAMERA_CREDENTIAL_ADAPTER })) {
      if (row.homeId !== String(homeId)) continue;
      known.set(String(row.address), true);
    }
    const proposed = [];
    for (const foundRow of merged) {
      if (!foundRow.address) continue;
      const existing = await this.candidates.findOne({ homeId: String(homeId), protocol: foundRow.protocol, address: foundRow.address });
      if (existing?.status === CAMERA_DISCOVERY_STATUS.CONFIRMED) continue; // never re-propose an onboarded camera
      const set = {
        homeId: String(homeId),
        protocol: foundRow.protocol,
        address: foundRow.address,
        binding: foundRow.binding ?? null,
        vendor: foundRow.vendor ?? null,
        name: foundRow.name ?? null,
        deviceClass: foundRow.deviceClass ?? "camera",
        streamUrls: (foundRow.streamUrls ?? []).slice(0, 4),
        requiresCredentials: foundRow.requiresCredentials === true,
        credentialFields: foundRow.credentialFields ?? [],
        credentialsKnown: known.has(String(foundRow.address)),
        status: existing?.status ?? CAMERA_DISCOVERY_STATUS.FOUNDED,
        discoveredAt: this.now(),
      };
      let row = existing;
      if (existing) {
        // A store's updateOne answers its stats, never the row — re-read the
        // updated candidate of record.
        await this.candidates.updateOne({ _id: existing._id }, { $set: set });
        row = (await this.candidates.findOne({ _id: existing._id })) ?? { ...existing, ...set };
      } else {
        row = { _id: `camd_${crypto.randomUUID()}`, ...set };
        await this.candidates.insertOne(row);
        row = (await this.candidates.findOne({ _id: row._id })) ?? row;
      }
      proposed.push(row);
    }
    await this.audit.record({
      type: "discovery",
      homeId,
      actorIdentityRef: did,
      detail: { kind: "camera", count: proposed.length, scans },
      outcome: "found",
    });
    return {
      candidates: proposed.sort(byName).map((row) => this.view(row)),
      scans,
      scannedAt: this.now(),
    };
  }

  /**
   * POST /homes/:homeId/cameras/discovery/confirm — the owner confirms ONE
   * candidate. Payload: { candidateId, areaId, name?, streamUrl?,
   * credentials? }. The stream URL of record comes from the candidate's
   * discovery-observed list (the owner may pick one of THOSE — never type a
   * new one here; the manual route is the fallback for that). Credentials
   * are demanded only when the camera demands them and the hub doesn't
   * already remember them; a remembered credential is reused silently
   * (asked once). Onboarding rides the ONE camera register path: engine
   * RTSP validation (nothing joins unvalidated), recording enable, and the
   * home/area association; then the live-video verify outcome reports.
   */
  async confirm({ accessToken, homeId, payload, signature } = {}) {
    const { did } = await requireSignedSession({
      accessToken, payload, signature,
      verifySession: this.verifySession,
      registeredDeviceKey: this.registeredDeviceKey,
    });
    const authorized = await this.homes.authorizeMember({ did, homeId });
    if (authorized.access?.accessClass !== "owner-membership" || authorized.role !== "owner") {
      return fail("E_NOT_PERMITTED", "Adding a camera is the home owner's surface — ask them to open add-camera.");
    }
    const candidate = await this.candidates.findOne({ _id: String(payload?.candidateId ?? ""), homeId: String(homeId) });
    if (!candidate) {
      return fail("E_CANDIDATE_NOT_FOUND", "That candidate isn't on this home's discovery list — scan again and confirm from the fresh list.");
    }
    if (candidate.status === CAMERA_DISCOVERY_STATUS.CONFIRMED) {
      return fail("E_CANDIDATE_CONFIRMED", "That camera already joined this home.");
    }
    const streamUrls = Array.isArray(candidate.streamUrls) ? candidate.streamUrls : [];
    if (streamUrls.length === 0) {
      return fail("E_NO_STREAM", "Discovery never found a stream path on that camera — add it with manual entry instead.");
    }
    let streamUrl = streamUrls[0];
    if (typeof payload?.streamUrl === "string" && payload.streamUrl.trim()) {
      if (!streamUrls.includes(payload.streamUrl.trim())) {
        return fail("E_VALIDATION", "Choose one of the stream paths the scan found for this camera — for anything else, manual entry is the fallback.");
      }
      streamUrl = payload.streamUrl.trim();
    }
    let credentials = null;
    let remembered = null;
    if (candidate.requiresCredentials) {
      remembered = await this.credentials.findOne({
        homeId: String(homeId), adapterName: CAMERA_CREDENTIAL_ADAPTER, address: candidate.address,
      });
      const supplied = payload?.credentials && typeof payload.credentials === "object"
        && typeof payload.credentials.username === "string" && payload.credentials.username.trim()
        && typeof payload.credentials.password === "string" && payload.credentials.password.trim();
      if (!supplied) {
        if (!remembered) {
          return fail("E_CREDENTIALS_REQUIRED", "This camera needs its credentials to join — username and password. Enter them once; Porchlight remembers them for this camera.");
        }
        credentials = Object.fromEntries((remembered.fields ?? []).map((field) => [field.name, field.value]));
      } else {
        credentials = { username: payload.credentials.username.trim(), password: payload.credentials.password.trim() };
      }
    }
    const validatedUrl = withStreamCredentials(streamUrl, credentials);
    // The ONE camera onboarding path of record: engine RTSP validation
    // refuses anything the engine can't open — nothing joins unvalidated —
    // recording enables, and the home/area association lands.
    const name = typeof payload?.name === "string" && payload.name.trim()
      ? payload.name.trim()
      : candidate.name ?? `${candidate.vendor ?? "Camera"} ${candidate.address}`;
    const { camera } = await this.cameraService.registerForActor({
      did, homeId,
      payload: { name, areaId: payload?.areaId, rtsp: validatedUrl },
    });
    // Credentials once, at confirm — the hub remembers (its OWN store; no
    // other surface ever holds camera credentials). Remembered only when
    // the onboarding landed, and only when they weren't already remembered.
    if (credentials && !remembered) {
      await this.credentials.insertOne({
        _id: `dcred_${crypto.randomUUID()}`,
        homeId: String(homeId),
        adapterName: CAMERA_CREDENTIAL_ADAPTER,
        address: candidate.address,
        fields: [{ name: "username", value: credentials.username }, { name: "password", value: credentials.password }],
        createdAt: this.now(),
      });
    }
    const candidateSet = {
      status: CAMERA_DISCOVERY_STATUS.CONFIRMED,
      cameraId: camera._id,
      streamUrl,
      confirmedAt: this.now(),
    };
    await this.candidates.updateOne({ _id: candidate._id }, { $set: candidateSet });
    const candidateView = this.view({ ...candidate, ...candidateSet });
    // The live-video verify of record — the feed descriptor answers and its
    // media path opens; anything else reports the reason, never a silent or
    // optimistic "verified".
    const video = await this.cameraService.verifyLive(camera);
    await this.audit.record({
      type: "discovery",
      homeId,
      deviceId: camera._id,
      actorIdentityRef: did,
      detail: {
        kind: "camera",
        candidateId: candidate._id,
        protocol: candidate.protocol,
        address: candidate.address,
        vendor: candidate.vendor,
        video: video.outcome,
      },
      outcome: "confirmed",
    });
    return { camera, video, candidate: candidateView };
  }

  /** The candidate view the add-camera surface renders — no secrets. */
  view(candidate) {
    return {
      _id: candidate._id,
      homeId: candidate.homeId,
      protocol: candidate.protocol,
      address: candidate.address,
      name: candidate.name ?? null,
      vendor: candidate.vendor ?? null,
      deviceClass: candidate.deviceClass ?? "camera",
      streamUrls: Array.isArray(candidate.streamUrls) ? candidate.streamUrls : [],
      requiresCredentials: candidate.requiresCredentials === true,
      credentialFields: candidate.credentialFields ?? [],
      credentialsKnown: candidate.credentialsKnown === true,
      status: candidate.status ?? CAMERA_DISCOVERY_STATUS.FOUNDED,
      cameraId: candidate.cameraId ?? null,
      discoveredAt: candidate.discoveredAt ?? null,
    };
  }
}

function byName(a, b) {
  return String(a.name ?? "").localeCompare(String(b.name ?? ""))
    || String(a.address).localeCompare(String(b.address));
}

function defaultNow() {
  return new Date().toISOString();
}

export default CameraDiscoveryService;
