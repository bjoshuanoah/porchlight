declare module "@porchlight/identity" {
  export interface IdentityModule {
    api: import("express").Router;
    wellKnown: import("express").Router;
    controllers: unknown;
    signing: unknown;
    didService: {
      /** PORCH-065: the DID half of the self-reference re-point. */
      repointAllDocuments(options: { hubUrl: string }): Promise<{ repointed: number; hubUrl: string }>;
      /** PORCH-065: the status surface's residue scan. */
      staleServiceEntries(options: { hubUrl: string }): Promise<Array<{ kind: string; ref: string; endpoint: string | null }>>;
    };
    accountService: {
      /** Member identity birth at the front door (PORCH-010): DID + device binding. Required names (PORCH-024). */
      createMemberAccount(options: { firstName?: string; lastName?: string; device: { deviceId: string; label?: string | null; publicKeyJwk: Record<string, unknown> } | null }): Promise<{
        account: { _id: string; did: string; firstName: string | null; lastName: string | null; displayName: string };
        didDocument: unknown;
        registration: Record<string, unknown>;
      }>;
      /** Member display names by DID for the owner's member directory (PORCH-029); rows carry the avatar stamps (PORCH-070). */
      namesFor(dids: string[]): Promise<Array<{ did: string; displayName: string | null; avatar: Record<string, unknown> | null }>>;
      /** PORCH-187: owner roster member projection through identity services. */
      memberRoster(): Promise<Array<{ memberId: string; memberName: string }>>;
      /** PORCH-211 (pair 9): the member-record timezone of record by DID — the composition's live read. */
      timezonesFor(dids: string[]): Promise<Array<{ did: string; timezone: string | null }>>;
      /** PORCH-138: the existing-identity resolve the grant flow rides (never a mint). */
      resolveByDid(did: string): Promise<{ did: string; displayName: string } | null>;
      /** The hub's first account (bootstrap offer row) — the hub-admin fact resolves against it. */
      get(): Promise<{ _id: string; did: string; [key: string]: unknown } | null>;
    };
    /** PORCH-138: the identity-plane family organizer (family governance ruling). */
    familyService: {
      /** The familyRef resolve of a family grant. */
      familyById(familyId: string): Promise<{ _id: string; name: string; [key: string]: unknown } | null>;
      /** The governed members a family grant resolves against. */
      familiesForMember(did: string): Promise<Array<{ _id: string; name: string; [key: string]: unknown }>>;
      /** PORCH-196: the actor's own families by role (designated parent, governed member, or the administering creator — PORCH-310) — the household standing-context resolve. */
      familiesForActor(did: string): Promise<Array<{ _id: string; name: string; [key: string]: unknown }>>;
    };
    /** PORCH-070: the member avatar plane (service + its routes' controller). */
    avatarService: {
      /** Ingest/upload: treat hub-side and hold the per-identity pending set. */
      ingest(args: Record<string, unknown>): Promise<Record<string, unknown>>;
      /** Commit a pending set as the current avatar; prior set retires. */
      commit(args: Record<string, unknown>): Promise<Record<string, unknown>>;
      /** Clear to the no-avatar state. */
      clear(args: Record<string, unknown>): Promise<Record<string, unknown>>;
      /** Serve one rung (member-token gated; pending previews owner-only). */
      serveRung(args: Record<string, unknown>): Promise<Record<string, unknown>>;
      /** The member-purge cascade hook. */
      retireFor(did: string): Promise<{ removed: number }>;
    };
    authService: {
      /** Opaque-token session verification (identity plane, DID resolution). */
      verifyAccessToken(token: string): Promise<{ did: string; sessionId: unknown } | null>;
      /** The (did, deviceId) pair the session's own device resolves to — the pair a member-issued home write signature verifies against (PORCH-137). */
      verifyAccessTokenWithDevice(token: string | null): Promise<{ did: string; sessionId: unknown; deviceId?: string } | null>;
      /** Active device registration row for (did, deviceId) — the possession-proven public key. */
      activeDeviceRegistration(did: string, deviceId: string): Promise<{ deviceId: string; did: string; publicKeyJwk: Record<string, unknown>; [key: string]: unknown } | null>;
    };
    deviceService: import("./routes/frontdoor.routes.js").FrontDoorDeviceService;
    webfingerService: unknown;
    trustService: unknown;
    migrationService: unknown;
    /** PORCH-307: the address-change transfer surface (issuer transitions + re-pin claims). */
    addressTransferService: {
      /** Record an owner-driven address move (the transfer's issuer step). */
      recordTransition(options: { transferId: string; from: string; to: string; at: string; status: string }): Promise<unknown>;
      /** Claim a fresh re-pin attestation against a recorded transition. */
      claimHandoff(options: { did: string; oldIssuer: string }): Promise<{ handoffToken: string; did: string; oldIssuer: string; newIssuer: string; transferId: string; expiresAt: string }>;
    };
  }
  export function assembleIdentityModule(
    store: { collection(name: string): unknown },
    options?: { hubUrl?: () => string | null; ledger?: { record: (step: string, detail?: { detail?: string; inviteId?: string }) => Promise<void>; hubUrl?: () => string | null }; adoptionEnabled?: boolean; /** PORCH-019: auth-failure capture sink. */ log?: ((line: string) => void) | null; /** PORCH-059: the device-notifications observer (social push wiring). */ onDeviceLinkMinted?: (event: { did: string; grantId: string }) => unknown; /** PORCH-065: the consumed-grant observer (address re-point trigger; awaits the returned promise). */ onDeviceLinkConsumed?: (event: { grantId: string; did: string; purpose: string | null; serveOrigin: string | null }) => unknown; /** PORCH-344: the re-home family's audit observer (every mint, consumption, refusal, and re-key). */ onRehomeEvent?: (event: { kind: "mint" | "consumed" | "refused"; linkId?: string | null; registrationId?: string | null; did?: string | null; deviceId?: string | null; mintedBy?: string | null; serveOrigin?: string | null; reason?: string | null }) => unknown; /** PORCH-307: the late-bound /.well-known/porchlight-hub-state provider (address of record + issuer + instance identity + last transfer). */ hubState?: (() => { hubUrl?: string | null; issuer?: string | null; instanceId?: string | null; transfer?: unknown } | null) | null; /** PORCH-070: the member avatar plane (byte store + serving verifier; null blobs refuses plainly). */ avatar?: { blobs: { put: (key: string, bytes: Buffer) => Promise<unknown>; get: (key: string) => Promise<Buffer | null>; has: (key: string) => Promise<boolean>; delete: (key: string) => Promise<boolean> } | null; verifyMemberToken?: (token: string | null) => Promise<{ did: string } | null> } },
  ): IdentityModule;
  export function createWellKnownRouter(wellKnownController: unknown): import("express").Router;
  /** PORCH-070/088: the member-avatar ingest treatment of record (the
   *  identity plane's public entry) — wired into the social module's
   *  group-avatar write path. */
  export function treatAvatar(
    bytes: Buffer,
    contentType: string,
  ): Promise<Array<{ kind: string; width: number; height: number; contentType: string; bytes: Buffer }>>;
  export class TrustService {
    constructor(options?: { authCodes?: unknown; sessions?: unknown; signing?: unknown; hubUrlFn?: (() => string | null) | null });
    /** Receiving-network verification: pinned issuer, fixed EdDSA, fail-closed kid set. */
    verifyMemberToken(
      token: string,
      options: { pinnedIssuer: string; audience: string; nonce?: string | null; pinnedKids?: string[]; transport?: unknown },
    ): Promise<{ did: string; claims: Record<string, unknown> }>;
    verifyHandoff(token: string, options: { oldIssuer: string; transport?: unknown }): Promise<{ header: unknown; payload: Record<string, unknown> }>;
  }
}

declare module "@porchlight/social" {
  export interface SocialModule {
    networkService: NetworkService;
    inviteService: InviteService;
    membershipService: MembershipService;
    quotaService: QuotaService;
    auditService: AuditService;
    /** PORCH-193: the agent connector surface the social connector tools ride (reads ride the module's service verticals; audit lands with agent attribution). */
    agentConnectorSurface: Record<string, unknown>;
    /** PORCH-209: the vision media surface the turn-time media resolution rides (one member-scoped read per member-referenced post; audit lands with agent attribution). */
    visionMediaSurface: Record<string, unknown>;
    groupService: GroupService;
    postService: PostService;
    interactionService: InteractionService;
    notificationService: NotificationService;
    /** PORCH-054: the media pipeline service (ingest/serving/disk guard). */
    mediaService: unknown;
    /** PORCH-054: the pipeline's content-addressed blob store (media root; re-pointable). Identity's avatar plane late-binds to it (PORCH-070). */
    blobs: {
      put: (key: string, bytes: Buffer) => Promise<string>;
      get: (key: string) => Promise<Buffer | null>;
      has: (key: string) => Promise<boolean>;
      delete: (key: string) => Promise<boolean>;
    };
    /** PORCH-054: the media root's readiness state machine (status/changeRoot). */
    mediaVolume: {
      status: () => Promise<{
        root: string | null;
        state: string;
        check: string | null;
        reason: string | null;
        flag: string | null;
      }>;
    };
    /** PORCH-059: the Web Push send pipeline (identity-scoped subscriptions + settings). */
    pushService: PushService;
    /** PORCH-047: the real-time event surface (subscribe/catch-up/revoke). */
    /** PORCH-186: owner-controlled Home/Security entry-point visibility. */
    surfaceVisibilityService: unknown;
    /** PORCH-047: the realtime surface — control-plane publishes are live-only. */
    realtimeService: {
      /** Ephemeral control-plane events share the live origin channel but never enter the content replay log. */
      broadcastControl(networkId: string, envelope: Record<string, unknown>): Promise<void>;
    };
    /** PORCH-079: the OG unfurl composer (images + the og: tag resolver). */
    ogService: {
      image(input: { kind: "post" | "invite"; id: string }): Promise<{ bytes: Buffer; key: string; composed: boolean }>;
      tags(input: { kind: "post" | "invite"; id: string; origin?: string | null }): Promise<{ title: string; image: string; url: string } | null>;
    };
    controllers: unknown;
    api: import("express").Router;
  }
  export function canonicalJson(value: object): string;
  export function createSocialRouter(controllers: {
    bootstrap: unknown;
    content: unknown;
    membership: unknown;
    console: unknown;
    media: unknown;
  }): import("express").Router;
  export function assembleSocialModule(
    store: { collection(name: string): unknown },
    options?: {
      hubUrl?: () => string | null;
      ledger?: { record: (step: string, detail?: object) => Promise<void> };
      system?: {
        release: { service: string; version: string | null };
        launch: () => Promise<{
          resumable: boolean;
          lastError: string | null;
          steps: Record<string, { status: string }>;
          diagnostics: Array<{ at: string; source: string; message: string }>;
        }>;
      };
      surfaceVisibility?: {
        read: () => Promise<{ home: boolean; security: boolean }>;
        write: (visibility: { home: boolean; security: boolean }) => Promise<unknown>;
      };
      verifyMemberIdToken?: (idToken: string | null) => Promise<{ did: string } | null>;
      registeredDeviceKey?: (did: string, deviceId: string) => Promise<{ publicKeyJwk: Record<string, unknown> } | null>;
      /** PORCH-029: identity-plane name resolver for the member directory. */
      memberNames?: (dids: string[]) => Promise<Array<{ did: string; displayName: string | null }>>;
      /** PORCH-243: agent-plane presence seam behind the delivery candidates'
       *  eligibility state (recipient pickers); unwired → agentEnabled null. */
      agentPresence?: (dids: string[]) => Promise<Array<{ did: string; hasAgent: boolean }>>;
      /** PORCH-031: identity-plane device-link mint for the owner-bind handoff. */
      mintOwnerDeviceLink?: (did: string) => Promise<{ grantId: string; token: string; expiresAt: string }>;
      /** PORCH-070: the member-purge cascade step — identity-side avatar retirement (late-bind). */
      purgeAvatar?: (did: string) => Promise<{ removed: number }>;
      /** PORCH-088: the group-avatar write path — the identity plane's
       *  member-avatar ingest treatment, wired from the public entry. */
      groupAvatar?: {
        treatImage?: (
          bytes: Buffer,
          contentType: string,
        ) => Promise<Array<{ kind: string; width: number; height: number; contentType: string; bytes: Buffer }>>;
      };
      /** PORCH-019: auth-failure capture sink. */
      log?: ((line: string) => void) | null;
      media?: {
        /** PORCH-054: the configured media root (runtime configuration). */
        mediaRoot?: string;
        /** PORCH-054: true when the root is the hub data-directory default. */
        mediaRootIsDefault?: boolean;
        /** PORCH-054: persists the owner's media-root edit into the config file. */
        persistRoot?: (root: string) => void;
        /** PORCH-054 [Assumed: 10s]: the ready-and-waiting poll interval. */
        volumePollIntervalMs?: number;
        store?: {
          put: (key: string, bytes: Buffer) => Promise<string>;
          get: (key: string) => Promise<Buffer | null>;
          has: (key: string) => Promise<boolean>;
          delete: (key: string) => Promise<boolean>;
        };
        diskProbe?: () => Promise<{ totalBytes: number; freeBytes: number }>;
        softUsedRatio?: number;
        hardUsedRatio?: number;
        chunkSize?: number;
        /** PORCH-044: the rendition ladder rungs (owner-readable config). */
        renditions?: { image?: Record<string, number>; video?: Record<string, number> };
      };
      /** PORCH-047: the real-time event plane + replay window (hub runtime wiring). */
      realtime?: {
        plane?: unknown | null;
        replayHours?: number;
      };
      /** PORCH-059: the Web Push transport (hub runtime wiring). */
      push?: {
        /** The hub's VAPID material (runtime-setup state); null skips sending. */
        vapid?: { publicKey: string; privateKey: string; subject: string } | null;
        /** Injected send transport; defaults to the web-push client. */
        sender?: (options: { subscription: unknown; plaintext: unknown }) => Promise<unknown>;
      };
    },
  ): SocialModule;
  export function createMemoryEventPlane(options?: { maxEntries?: number }): {
    append(networkId: string, event: Record<string, unknown>): Promise<{ seq: string }>;
    readSince(networkId: string, cursor: string | null): Promise<{
      events: Record<string, unknown>[];
      stale: boolean;
      cursor: string | null;
    }>;
    publish(networkId: string, envelope: Record<string, unknown>): Promise<void>;
    onInbound(handler: (networkId: string, envelope: Record<string, unknown>) => void): () => void;
    close(): void;
  };
  export class PostService {
    create(options?: { accessToken?: string | null; payload?: object; signature?: string }): Promise<{ post: Record<string, unknown> }>;
    get(options?: { accessToken?: string | null; postId?: string }): Promise<{ post: Record<string, unknown> }>;
    list(options?: { accessToken?: string | null }): Promise<{ posts: Array<Record<string, unknown>> }>;
    deletePost(options?: { accessToken?: string | null; postId?: string; signature?: string }): Promise<{ deleted: boolean; postId: string; tombstoneId: string }>;
    /** PORCH-093 ac-4: the author's silent one-text-field edit (PORCH-157). */
    editPost(options?: { accessToken?: string | null; postId?: string; payload?: object; signature?: string }): Promise<{ post: Record<string, unknown> }>;
    memberContentSweep(options?: { accessToken?: string | null; signature?: string }): Promise<{ sweptPosts: number }>;
    /** PORCH-204: the automation-attributed post write (the jobs delivery law's channel path); destination = a group id or null timeline, automationRef required. */
    createFromAutomation(options?: { networkId?: string; did?: string | null; text?: string | null; groupId?: string | null; automationRef?: string | null }): Promise<{ post: Record<string, unknown> | null; automationRef: string }>;
    cascadePost(post: Record<string, unknown>, options?: { actorDid?: string | null; deletedByRole?: "author" | "owner" | "group-manager" }): Promise<{ deleted: boolean; postId: string; tombstoneId: string }>;
    recount(options?: { postId?: string; networkId?: string }): Promise<void>;
  }
  export class InteractionService {
    comment(options?: { accessToken?: string | null; payload?: object; signature?: string }): Promise<{ comment: Record<string, unknown> }>;
    react(options?: { accessToken?: string | null; payload?: object; signature?: string }): Promise<{ reaction: Record<string, unknown> }>;
    vote(options?: { accessToken?: string | null; payload?: object; signature?: string }): Promise<{ vote: Record<string, unknown> }>;
    commentThread(options?: { accessToken?: string | null; postId?: string }): Promise<{ comments: Array<Record<string, unknown>> }>;
    reactionsFor(options?: { accessToken?: string | null; postId?: string }): Promise<{ reactions: Array<Record<string, unknown>> }>;
    /** PORCH-093 ac-1: author/owner comment delete with the reply-tree cascade. */
    deleteComment(options?: { accessToken?: string | null; postId?: string; commentId?: string; signature?: string }): Promise<{ deleted: boolean; commentId: string; tombstoneId: string; cascadedReplies: number }>;
    /** PORCH-093 ac-4: the author's silent text edit. */
    editComment(options?: { accessToken?: string | null; postId?: string; commentId?: string; payload?: object; signature?: string }): Promise<{ comment: Record<string, unknown> }>;
  }
  /** PORCH-093: the content lifecycle — owner restore + the day-30 reaper. */
  export class LifecycleService {
    sweep(options?: { now?: () => Date }): Promise<{ purged: number; due: number }>;
    restore(options?: { accessToken?: string | null; tombstoneId?: string }): Promise<{ restored: boolean; subjectType: string; subjectId: string; restoredRows: number; renditionsRegenerated: number; renditionFailures: Array<Record<string, unknown>> }>;
  }
  export class NotificationService {
    inbox(options?: { accessToken?: string | null }): Promise<{ notifications: Array<Record<string, unknown>> }>;
  }
  /** PORCH-059: the device-notifications send pipeline. */
  export class PushService {
    vapidKey(): { publicKey: string | null; available: boolean };
    registerSubscription(options?: { accessToken?: string | null; endpoint?: string }): Promise<{ subscription: Record<string, unknown> }>;
    unregisterSubscription(options?: { accessToken?: string | null; endpoint?: string }): Promise<{ removed: boolean }>;
    memberSettings(options?: { accessToken?: string | null }): Promise<{ settings: { enabled: boolean; events: Record<string, boolean>; mutes: string[] } }>;
    updateSettings(options?: { accessToken?: string | null; enabled?: boolean; events?: Record<string, boolean>; mutes?: string[] }): Promise<{ settings: { enabled: boolean; events: Record<string, boolean>; mutes: string[] } }>;
    notify(options?: Record<string, unknown>): Promise<{ sent: number; skipped: number; failed?: boolean }>;
    notifyNewMember(options?: { networkId?: string; did?: string }): Promise<{ sent: number; skipped: number }>;
    notifyDeviceLink(options?: { did?: string }): Promise<{ sent: number; skipped: number }>;
  }
  export class GroupService {
    constructor(deps: { groups: unknown; memberships: unknown });
    create(options?: { networkId?: string; name?: string; members?: string[] }): Promise<Record<string, unknown>>;
    list(options?: { networkId?: string }): Promise<Array<Record<string, unknown>>>;
  }
  export class NetworkService {
    constructor(networks: unknown);
    get(): Promise<{ _id: string; name?: string | null; hubUrl?: string | null; ownerDid?: string | null } | null>;
    createNetwork(options?: { name?: string; ownerAccountId?: string | null }): Promise<{ created: boolean; network: { _id: string; name: string; [key: string]: unknown } }>;
    /** PORCH-065: the network half of the self-reference re-point. */
    recordHubUrl(url: string): Promise<Record<string, unknown> | null>;
  }
  export class InviteService {
    constructor(invites: unknown);
    issue(options?: { networkId?: string; role?: string; maxUses?: number; hubUrl?: string | null }): Promise<{ _id: string; token: string; state: string; joinUrl?: string; [key: string]: unknown }>;
    revoke(options: { inviteId: string }): Promise<{ revoked: boolean; invite: { _id: string; state: string; [key: string]: unknown } }>;
    list(options?: { networkId?: string }): Promise<Array<Record<string, unknown>>>;
    verify(code: string): Promise<{ valid: boolean; code?: string; message?: string; invite?: Record<string, unknown> }>;
    redeem(code: string): Promise<{ _id: string; networkId: string; useCount: number; [key: string]: unknown }>;
  }
  export class MembershipService {
    constructor(deps: {
      memberships: unknown;
      membershipSessions: unknown;
      deviceKeys: unknown;
      invites: InviteService;
      verifyMemberIdToken?: (idToken: string | null) => Promise<{ did: string } | null>;
      networks?: unknown;
      audit?: (action: string, detail?: object) => void;
      registeredDeviceKey?: (did: string, deviceId: string) => Promise<{ publicKeyJwk: Record<string, unknown> } | null> | null;
    });
    verifyJoinLink(code: string): Promise<{ valid: boolean; code?: string; message?: string; invite?: Record<string, unknown> }>;
    bindFounder(options?: { network?: unknown; did?: string | null }): Promise<Record<string, unknown> | null>;
    admit(options: { code: string; identityAccessToken: string; deviceId: string; devicePublicKeyJwk: Record<string, unknown>; signature: string }): Promise<{
      membership: Record<string, unknown>;
      networkId: string;
      accessToken: string;
      refreshToken: string;
      membershipSessionId: string;
    }>;
    refresh(options?: { refreshToken?: string; now?: () => Date }): Promise<{ accessToken: string; networkId: string; did: string }>;
    verifyAccessToken(token: string, options?: { networkId?: string; now?: () => Date; surface?: string | null }): Promise<{ membership: Record<string, unknown>; session: Record<string, unknown> } | null>;
    /** PORCH-019: failing-step diagnosis for the 401 capture. */
    diagnoseAccessToken(token: string, options?: { networkId?: string | null; now?: () => Date }): Promise<Record<string, unknown> | null>;
    diagnoseRefreshToken(token: string, options?: { now?: () => Date }): Promise<Record<string, unknown> | null>;
    verifyMemberWrite(options: { networkId: string; did: string; deviceId: string; payload: unknown; signature: string }): Promise<{ verified: boolean }>;
    activeMembership(options: { networkId: string; did: string }): Promise<Record<string, unknown> | null>;
    restoreSession(options: { identityAccessToken: string; deviceId?: string | null }): Promise<{ did: string; sessions: Array<{ networkId: string; role: string; accessToken: string; refreshToken: string }> }>;
    revokeMember(options?: { networkId?: string; did?: string; memberId?: string }): Promise<{ revoked: boolean; membership: Record<string, unknown> }>;
    listMembers(options?: { networkId?: string }): Promise<Array<Record<string, unknown>>>;
    /** PORCH-029: membership rows joined with identity display names for the member directory. */
    listMemberViews(options?: { networkId?: string }): Promise<Array<Record<string, unknown>>>;
  }
  export class QuotaService {
    constructor(deps: { artifacts: unknown; networks: unknown; audit?: (action: string, detail?: object) => void });
    limits(options: { networkId: string }): Promise<{ storageCeilingMb: number | null; retentionDays: number | null }>;
    setLimits(options: { networkId: string; storageCeilingMb?: number | null; retentionDays?: number | null }): Promise<{ networkId: string; quota: { storageCeilingMb: number | null; retentionDays: number | null } }>;
    usage(options: { networkId: string }): Promise<{ networkId: string; usedBytes: number; ceilingMb: unknown }>;
    admitUpload(options: { networkId: string; bytes: number; kind?: string }): Promise<{ admitted: boolean; usedBytes: number; ceilingMb: number | null; unset: boolean }>;
    recordArtifact(options: { networkId: string; kind: string; bytes: number; retentionDays?: number | null; sourceId?: string | null }): Promise<Record<string, unknown>>;
    sweep(options?: { networkId?: string; now?: () => Date }): Promise<{ swept: number; bytesFreed: number; at: string }>;
  }
  export class AuditService {
    constructor(auditEvents: unknown, bootstrapLedger?: { record: (step: string, detail?: object) => Promise<void> });
    record(options: { networkId: string; did?: string | null; action: string; detail?: object }): Promise<Record<string, unknown>>;
    /** PORCH-058: newest first, bounded page (?limit= ?offset=). */
    list(options: { networkId: string; limit?: unknown; offset?: unknown }): Promise<{
      events: Array<Record<string, unknown>>; total: number; limit: number; offset: number; hasMore: boolean;
    }>;
  }
}
declare module "@porchlight/home" {
  export interface HomeModule {
    api: import("express").Router;
  /** PORCH-170: the membership surface the machine-local CLI actor resolution reads (homes for a did). */
  homeService: {
    homesForActor(input: { did: string }): Promise<Array<{ homeId?: string; _id?: string; [key: string]: unknown }>>;
    /** PORCH-203: the house membership resolution the Automations surface's house law rides (authorizeMember, live per call). */
    authorizeMember(input: { did: string; homeId: string }): Promise<{ did: string; home?: unknown; role?: string | null; access: { accessClass: string; role?: string | null; scopes?: unknown } }>;
  };
  areaService: unknown;
  /** PORCH-203: the device vertical's actor subsets the hub's houseFacts validation rides. */
  deviceService: {
    listForActor(input: { did: string; homeId: string; detail?: object | null }): Promise<{ devices: Array<{ _id: string; homeId: string; [key: string]: unknown }> }>;
  };
  sceneService: unknown;
  automationService: unknown;
  /** PORCH-138: the grant layer of the access model (individual + family grants). */
  grantService: unknown;
  auditService: unknown;
  adapters: unknown;
  /** PORCH-161: the discovery-first onboarding service. */
  discoveryService: unknown;
  /** PORCH-139: the camera bridge and the family event/alert pipeline. */
  cameraService: CameraServiceLike;
  /** The camera association's refs subset the hub's recognition-trigger validation rides (PORCH-203). */
  /** PORCH-170: the engine↔hub pairing flow of record (scan/pair/unpair/status + the machine-local connect). */
  enginePairingService: EnginePairingServiceLike;
  eventService: unknown;
  /** PORCH-149: the session-free actor tool surface the agent registry rides. */
  toolSurface: Record<string, unknown>;
  }
  /** The device adapter registry class of record (the hub builds it from its transports; tests register scripted adapters through ServerOptions.deviceAdapters). */
  export class DeviceAdapterManager {
    constructor(options?: { commandTimeoutMs?: number });
    register(adapter: { name: string; commandsFor: (device: unknown) => string[] | Promise<string[]>; send: (input: { device: unknown; command: string }) => Promise<{ state: object; at?: string | null }>; readState: (device: unknown) => Promise<{ state: object }>; onReport?: (handler: (event: object) => void) => void }): unknown;
  }
  /** PORCH-161: the device-discovery scan seam (a registered discoverer per protocol). */
  export class DeviceDiscoveries {
    constructor(options?: { scanTimeoutMs?: number });
    register(discoverer: { name: string; protocol: string; scan: () => Promise<unknown[]> | unknown[] }): unknown;
    get size(): number;
    scan(options?: { timeoutMs?: number }): Promise<{
      candidates: DiscoveryCandidate[];
      scans: Array<{ name: string; protocol: string; count: number; error?: string }>;
    }>;
  }
  /** PORCH-161: the discovered-device candidate of record (the TS 1 shape). */
  export interface DiscoveryCandidate {
    address: string;
    protocol: string;
    adapterName?: string;
    name?: string | null;
    vendor?: string | null;
    deviceClass?: string | null;
    capabilities?: string[];
    binding?: string;
    requiresCredentials?: boolean;
    credentialFields?: Array<{ name: string; label?: string }>;
    credentialTransient?: boolean;
  }
  /** PORCH-161: the built-in LAN scanners (DNS-SD Matter/mDNS first-class, SSDP). */
  export function createMdnsDiscoverer(options?: {
    createSocket?: (type: string) => unknown;
    timeoutMs?: number;
    services?: Array<{ service: string; protocol: string; adapterName: string }>;
  }): { name: string; protocol: string; scan(): Promise<DiscoveryCandidate[]> };
  export function createSsdpDiscoverer(options?: {
    createSocket?: (type: string) => unknown;
    timeoutMs?: number;
    searchTarget?: string;
  }): { name: string; protocol: string; scan(): Promise<DiscoveryCandidate[]> };
  /** PORCH-160: the camera discovery candidate of record (the TS 2 shape). */
  export interface CameraDiscoveryCandidate {
    address: string;
    protocol: string;
    name?: string | null;
    vendor?: string | null;
    deviceClass?: string | null;
    binding?: string | null;
    streamUrls?: string[];
    requiresCredentials?: boolean;
    credentialFields?: Array<{ name: string; label?: string }>;
  }
  /** PORCH-160: the camera-class scan pipeline (ONVIF WS-Discovery, camera
   *  mDNS/SSDP, the RTSP probe of the discovered hosts). */
  export function createCameraScanPipeline(options?: {
    discoverers?: Array<{ name: string; protocol: string; scan(): Promise<unknown[]> }>;
    connect?: unknown;
    scanTimeoutMs?: number;
    probeTimeoutMs?: number;
  }): {
    get size(): number;
    scan(options?: { timeoutMs?: number }): Promise<{
      candidates: CameraDiscoveryCandidate[];
      scans: Array<{ name: string; protocol: string; count: number; error?: string }>;
    }>;
  };
  /** PORCH-203: the camera bridge subset the hub composes against. */
  export interface CameraServiceLike {
    homeForEngineCamera(engineCameraId: string): Promise<{ homeId: string; cameraId: string; cameraName?: string } | null>;
    /** PORCH-203: the house's camera refs of record (the recognition-trigger validation's actor seam). */
    listRefsForActor(input: { did: string; homeId: string }): Promise<{ cameras: Array<{ _id: string; engineCameraId: string | null; name: string | null }> }>;
  }
  /** PORCH-139: the engine seam contract (see camera.service.js docs). */
  export interface EngineAdapter {
    validateCamera(input: { url: string }): Promise<{ ok: true; cameraId: string; aspect?: { width: number; height: number } | null; audio?: boolean } | { ok: false; reason: string }>;
    liveFeed(engineCameraId: string): Promise<{ upstreamId: string | null; path: string; audio: boolean }>;
    openMedia(path: string): Promise<{ body: unknown; contentType?: string } | { gap: string }>;
    segments(input: { cameraId: string; from: number; to: number }): Promise<Array<Record<string, unknown>>>;
    segmentAt(input: { cameraId: string; at: number }): Promise<{ ref: string; path: string; kind?: string } | { gap: string }>;
    evidenceAt(input: { cameraId: string; at: number }): Promise<{ kind?: string; ref?: string; path?: string | null } | { gap: string }>;
    health(engineCameraId: string): Promise<{ recording?: { state: string }; playback?: { state: string }; detection?: { state: string } }>;
    serviceHealth(): Promise<{ state: string; detail?: unknown }>;
    storage(): Promise<{ state: string; detail?: unknown }>;
    /** PORCH-170: the live facade's connectivity read (absent on static adapters = always connected). */
    connectivity?(): { connected: boolean };
  }
  /** PORCH-170: the engine connection of record the hub's config seam reads/writes. */
  export interface EngineSeamConfig {
    baseUrl: string | null;
    busUrl: string | null;
    secret: string | null;
    statusUrl?: string | null;
  }
  /** PORCH-170: the hub's config.engine seam of record (the supported write path). */
  export interface EngineConfigSeam {
    read(): EngineSeamConfig;
    write(engine: EngineSeamConfig | null): Promise<EngineSeamConfig>;
  }
  /** PORCH-170: the engine pairing service surface the hub composes against. */
  export interface EnginePairingServiceLike {
    connectForMachine(input: { code: string }): Promise<{ state: string; engine: { id?: string | null; name?: string | null; host?: string | null }; verified?: boolean; reason?: string | null }>;
  }
  /** PORCH-170: the engine announcement browse of record (_porchlight-engine._tcp). */
  export function createEngineBrowse(options?: {
    bonjour?: object | null;
    browseTimeMs?: number;
    healthTimeoutMs?: number;
    fetchImpl?: typeof fetch;
    log?: ((line: string) => void) | null;
  }): { size: number; scan(): Promise<{ engines: Array<{ id: string; name: string | null; host: string; port: number; health: { reachable: boolean; state: string; summary?: string | null } }>; scans: Array<{ source: string; ok: boolean; detail: string }> }> };
  /** PORCH-139: the engine's MQTT detection-bus consumer (DetectedObject facts). */
  /** PORCH-142: the engine detections topic contract of record (one copy, home-owned). */
  export const ENGINE_DETECTIONS_PREFIX: string;
  export function createMqttEngineConsumer(options: {
    url: string;
    clientId?: string;
    log?: (line: string) => void;
    onEvent: (detection: Record<string, unknown>) => Promise<unknown>;
  }): { status(): Record<string, unknown>; close(): Promise<void> };
  export function createHttpEngineAdapter(options: { baseUrl: string }): EngineAdapter;
  /** PORCH-185: hub-side matter.js adapter; controller creation stays lazy until a Matter confirm. */
  export class MatterAdapter {
    constructor(options: { controller: object | Promise<object> | (() => Promise<object>) });
    close(): Promise<void>;
  }
  export function createMatterController(options?: {
    id?: string;
    adminFabricLabel?: string;
    adminVendorId?: number;
    storagePath?: string;
  }): Promise<object>;

  export function assembleHomeModule(
    store: { collection(name: string): unknown },
    options?: {
      /** The identity-plane access-token verifier (with its own device). */
      verifySession: (token: string | null) => Promise<{ did: string; deviceId?: string } | null>;
      /** The possession-proven device key behind member-signed writes. */
      registeredDeviceKey?: ((did: string, deviceId: string) => Promise<{ publicKeyJwk: object } | null>) | null;
      /** Hub installation org of record, stamped on homes. */
      orgId?: (() => string | null) | null;
      /** PORCH-138: the grant flow's identity-plane facts — the existing-identity
       *  resolve and the family facts, always injected, never imported. */
      identityFacts?: {
        /** Grants ride EXISTING Porchlight identities; absent/never a mint. */
        resolveIdentity: (did: string) => Promise<{ did: string; displayName?: string | null } | null>;
        /** The familyRef of a family grant resolves through the family organizer. */
        familyById: (familyId: string) => Promise<{ _id: string; name: string; [key: string]: unknown } | null>;
        /** The governed members a family grant resolves against. */
        familiesForMember: (did: string) => Promise<Array<{ _id: string; [key: string]: unknown }>>;
      };
      /** PORCH-139: the engine adapter seam; null = fail closed. */
      engine?: EngineAdapter | null;
      /** PORCH-170: the LIVE engine adapter resolution — the pairing write
       *  re-points the connection of record after boot; wins over `engine`. */
      engineProvider?: (() => EngineAdapter | null) | null;
      /** PORCH-170: the live bridge-secret resolution for the engine-token issuer. */
      engineSecretProvider?: (() => string | null) | null;
      /** PORCH-170: the engine↔hub pairing flow's injected seams (the hub owns transport + config). */
      enginePairing?: {
        browse?: { size: number; scan(): Promise<{ engines: Array<{ id: string; name: string | null; host: string; port: number; health: { reachable: boolean; state: string; summary?: string | null } }>; scans: Array<{ source: string; ok: boolean; detail: string }> }> | null } | null;
        client?: object | null;
        engineConfig?: EngineConfigSeam | null;
        machineOwner?: (() => Promise<{ did: string; homeId: string } | null>) | null;
      } | null;
      /** PORCH-139: the shared engine-token secret (must pair with engine). */
      engineSecret?: string | null;
      /** PORCH-139: the engine detection bus subscription (both family consumers). */
      onEngineEvent?: (handler: (detection: Record<string, unknown>) => Promise<unknown>) => void;
      /** PORCH-203: the device-state seam of record — every CONFIRMED device-attribute change fans here ({homeId, deviceId, attribute, value, previous, at, source}); the hub resolves the shared jobs engine's device-state rules on it. */
      onDeviceStateChange?: ((event: Record<string, unknown>) => unknown) | null;
      /** PORCH-203: the home-event fan-out — a freshly CREATED detection event fans here ({homeId, areaId, event, cameraRef, cls, at}); the hub resolves the jobs engine's recognition rules on it. */
      onHomeEvent?: ((event: Record<string, unknown>) => unknown) | null;
      /** The transport-level device adapter registry override (tests inject scripted adapters; production builds the default empty registry + the Matter adapter). */
      adapters?: DeviceAdapterManager;
      /** PORCH-161: the device-discovery seam implementations; absent/empty fails closed. */
      discoveries?: DeviceDiscoveries;
      /** PORCH-185: hub-side Matter commissioning and device adapter. */
      matterAdapter?: MatterAdapter;
      /** PORCH-185: the hub's commissioning progress publisher (the live event
       *  channel): each phase of the hub-side operation, never the code. */
      matterProgress?: ((progress: {
        homeId?: string;
        candidate?: { _id?: string; name?: string | null; vendor?: string | null };
        phase: string;
        at?: string;
      }) => void | Promise<void>) | null;
      /** PORCH-160: the camera-class scan pipeline; absent fails closed. */
      cameraDiscoveries?: {
        size: number;
        scan(options?: { timeoutMs?: number }): Promise<{
          candidates: CameraDiscoveryCandidate[];
          scans: Array<{ name: string; protocol: string; count: number; error?: string }>;
        }>;
      } | null;
      /** PORCH-139: the dedup window seconds override (tests; default 300). */
      dedupWindowSec?: number;
      /** Auth-failure capture sink (PORCH-019 shape). */
      log?: ((line: string) => void) | null;
    },
  ): HomeModule;
  export function createHomeRouter(controllers: unknown): import("express").Router;
}
declare module "@porchlight/overwatch" {
  /** PORCH-140 scope-law constants of record; PORCH-142 adds the derived trained-vocabulary extension. */
  export const TRACKED_CLASSES: string[];
  export const FOLLOWABLE_CLASSES: string[];
  export function extendTrackedVocabulary(labels: string[]): void;
  export function resetTrackedVocabulary(): void;
  /** PORCH-140: the overwatch data-plane services (plain-JS package, typed here). */
  export function createConfigStore(options: {
    path: string;
    now?: () => string;
    defaults?: Record<string, unknown>;
  }): {
    getState(): Record<string, unknown>;
    update(mutation: ((draft: Record<string, unknown>) => void) | object): Record<string, unknown>;
    reload(): Record<string, unknown>;
    setZone(cameraId: string, polygon: number[][], meta?: { authoredBy?: string }): Record<string, unknown>;
    removeZone(cameraId: string): Record<string, unknown>;
    eligibleCameraIds(): string[];
    correlationConfig(): Record<string, unknown>;
  };
  export function createAuditLog(options?: { path?: string | null; now?: () => string }): {
    record(input: { type: string; actorIdentityRef?: string | null; detail?: object; outcome?: string; homeId?: string | null }): Record<string, unknown>;
    list(filters?: { type?: string; homeId?: string; limit?: number }): Array<Record<string, unknown>>;
    path: string | null;
  };
  export function createDial(options: { store: unknown; audit: unknown; now?: () => Date; capFps?: number }): {
    capFps: number;
    set(input: { frameRate: number; actorIdentityRef?: string | null; homeId?: string | null }): { frameRate: number; clamped: boolean; changed: boolean };
    get(): { frameRate: number; capFps: number };
    effectiveFrameRateFor(cameraId: string, activeFollowBumps?: string[] | Set<string>): number;
  };
  export function createTrackedObjectsService(options?: {
    chainsProvider?: () => unknown[];
    followService?: unknown;
  }): {
    list(options?: { at?: number }): { tracked: Array<Record<string, unknown>> };
    get(options: { entityId: string; at?: number }): Record<string, unknown> | null;
  };
  export function createFollowService(options?: {
    audit?: AuditLog | null;
    compositor?: { setFollowBump: (cameraId: string, engaged: boolean) => unknown } | null;
    clipsProvider?: (chain: unknown) => Array<{ cameraId: string; path: string; from: number; to: number }> | undefined;
    resolveState?: (entityId: string, at?: number) => string;
    chainsProvider?: () => unknown[];
    auditBumps?: boolean;
    now?: () => number;
  }): {
    follow(input: { entityId: string; cls: string; activeCameraId?: string; actorIdentityRef?: string }): Record<string, unknown>;
    exit(input: { entityId: string; cameraId?: string; nextCameraId?: string; actorIdentityRef?: string }): Record<string, unknown> | null;
    unfollow(input: { entityId: string; actorIdentityRef?: string }): boolean;
    subscriptions(): Array<Record<string, unknown>>;
    stream(input: { entityId: string; chain?: unknown; at?: number }): Record<string, unknown>;
  };
  export function createVisitService(options?: {
    store?: { eligibleCameraIds?: () => string[] } | null;
    chainsProvider?: () => unknown[];
    clipsProvider?: (chain: unknown) => Array<{ cameraId: string; path: string; from: number; to: number }> | undefined;
    outagesProvider?: () => Array<{ cameraId: string; from: number; to: number }>;
    unexplainedGapSec?: number;
  }): {
    listVisits(options: { from: number; to: number }): Array<Record<string, unknown>>;
    timeline(options: { visitId: string; at?: number }): Array<Record<string, unknown>>;
    openVisitSurface(options: { chain: unknown }): Record<string, unknown>;
  };
}

declare module "@porchlight/overwatch/server" {
  /**
   * PORCH-140: the zero-framework overwatch REST plane (packages/overwatch).
   * The services block is the plane's design of record — see server.js.
   */
  /** The audit-log seam the plane and the follow service share. */
  type AuditLog = {
    record: (input: { type: string; actorIdentityRef?: string | null; detail?: object; outcome?: string; homeId?: string | null }) => unknown;
    list: (filters?: object) => Array<Record<string, unknown>>;
  };

  export function createOverwatchHandler(parts: {
    services: {
      store: unknown;
      dial: unknown;
      audit: AuditLog;
      trackedService: unknown;
      followService: unknown;
      visitService: unknown;
      now?: () => number;
      entityService?: { vetoPair: (signature: string) => unknown } | null;
    };
    authorize?: ((args: { req: unknown; action: string; resource: string }) => Promise<unknown> | unknown) | null;
    log?: ((line: string) => void) | null;
  }): (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
    prepared?: { body?: object | null },
  ) => Promise<void>;
  export function createOverwatchServer(parts: Parameters<typeof createOverwatchHandler>[0]): import("node:http").Server;
}
declare module "@porchlight/recognition" {
  /** PORCH-141: the People & Things services (plain-JS package, typed here). */
  /** The recognition audit-log seam (overwatch's AuditLog shape + homeId). */
  export interface VisionProvider {
    name: string;
    describeFaces(frame: unknown): Promise<Array<{ descriptor: number[]; conf?: number; box?: number[] }>>;
    readPlates?(frame: unknown): Promise<Array<{ text: string; conf?: number; box?: number[] }>>;
    /** PORCH-142: the watchlist exemplar embedder stage (qwen3-embedding-class). */
    embedImage?(frame: unknown): Promise<number[][]>;
    status?(): { engine: string; [key: string]: unknown };
    close?(): Promise<void>;
  }
  export function createAuditLog(options?: { path?: string | null; now?: () => string }): {
    record(input: { type: string; actorIdentityRef?: string | null; detail?: object; outcome?: string; homeId?: string | null }): Record<string, unknown>;
    list(filters?: { type?: string; homeId?: string; limit?: number }): Array<Record<string, unknown>>;
    path: string | null;
  };
  export class VisionProviderRegistry {
    register(name: string, factory: () => VisionProvider): { replaced: boolean };
    has(name: string): boolean;
    names(): string[];
    create(name: string, opts?: { provider?: VisionProvider }): VisionProvider;
  }
  export function createRecognitionPipeline(options?: {
    registry?: VisionProviderRegistry;
    metrics?: unknown;
  }): {
    registry: VisionProviderRegistry;
    metrics: { snapshot(): { descriptorComputations: number; plateReads: number; recognitionRuns: number; refusedDisabled: number } };
    computeDescriptor(req: { enabled: boolean; provider: VisionProvider; frame: unknown }): Promise<{ provider: string; embeddings: Array<{ descriptor: number[]; conf?: number }> }>;
    computePlates(req: { enabled: boolean; provider: VisionProvider; frame: unknown }): Promise<{ provider: string; plates: Array<{ text: string; conf?: number }> }>;
  };
  export function createRegistryService(options: { store: unknown; audit?: unknown | null; now?: () => number }): {
    settingsOf(homeId: string): Promise<{ homeId: string; enabled: boolean; assertThreshold: number | null; updatedAt: string | null; updatedBy: string | null }>;
    setEnabled(input: { homeId: string; enabled: boolean; actorDid?: string | null }): Promise<Record<string, unknown>>;
    setThreshold(input: { homeId: string; assertThreshold: number | null; actorDid?: string | null }): Promise<Record<string, unknown>>;
    listEntries(homeId: string, kind?: "face" | "vehicle"): Promise<Array<Record<string, unknown>>>;
    getEntry(homeId: string, entryId: string): Promise<Record<string, unknown>>;
    enroll(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    updateEntry(input: { homeId: string; entryId: string; name?: string; plateText?: string }): Promise<Record<string, unknown>>;
    purgeEntry(input: { homeId: string; entryId: string; actorDid?: string | null }): Promise<{ purged: Record<string, number | string> }>;
    recordSighting(homeId: string, entryId: string, sighting: Record<string, unknown>): Promise<void>;
    annotate(note: Record<string, unknown>): Promise<Record<string, unknown>>;
    listAnnotations(filters: Record<string, string | undefined>): Promise<Array<Record<string, unknown>>>;
    exportRegistry(homeId: string): Promise<Record<string, unknown>>;
  };
  export function createRecognitionService(options: { registry: unknown; pipeline: unknown; providerName?: string }): {
    enabled(homeId: string): Promise<boolean>;
    enroll(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    matchFace(input: { homeId: string; descriptor: number[] }): Promise<{ decision: string; entryId: string | null; name: string | null; confidence: number }>;
    matchVehicle(input: { homeId: string; descriptor?: number[]; plateText?: string }): Promise<{ decision: string; entryId: string | null; name: string | null; confidence: number }>;
    recognize(intake: Record<string, unknown>): Promise<{ outcome: { decision: string; entryId: string | null; name: string | null; confidence: number }; annotated: boolean; annotationId: string | null }>;
    metrics(): { descriptorComputations: number; plateReads: number; recognitionRuns: number; refusedDisabled: number };
  };
  /** PORCH-142: the household-trained few-shot classifier (see watchlists.js). */
  export function createWatchlistService(options: {
    store: unknown;
    audit?: unknown | null;
    trackedClasses?: string[];
    providerRef?: (() => Promise<VisionProvider>) | null;
    providerName?: string;
    now?: () => number;
  }): {
    createClass(req: Record<string, unknown>): Promise<{ view: Record<string, unknown>; expectedAccuracy: Record<string, unknown>; heldReplay: Record<string, unknown> | null }>;
    retrain(req: Record<string, unknown>): Promise<{ view: Record<string, unknown>; heldReplay: Record<string, unknown> }>;
    classify(req: { homeId: string; descriptor?: number[]; cameraId?: string; trackId?: string; eventId?: string; t?: number }): Promise<{ decision: "asserted" | "looks-like"; label: string; classId: string; confidence: number; similarity: number; shouldEmit: boolean } | null>;
    correct(req: Record<string, unknown>): Promise<{ view: Record<string, unknown>; correction: Record<string, unknown> }>;
    setClassThreshold(req: Record<string, unknown>): Promise<Record<string, unknown>>;
    getClass(homeId: string, classId: string): Promise<Record<string, unknown>>;
    listClasses(homeId: string): Promise<Array<Record<string, unknown>>>;
    listDetections(req: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
    deleteClass(req: Record<string, unknown>): Promise<{ purged: Record<string, number | string> }>;
    vocabulary(homeId: string): Promise<{ builtIn: Array<Record<string, unknown>>; trained: Array<Record<string, unknown>> }>;
    trackedTrainedLabels(homeId?: string): Promise<string[]>;
  };
}
declare module "@porchlight/recognition/server" {
  /**
   * PORCH-141: the zero-framework People & Things REST plane
   * (packages/recognition). The services block is the plane's design of
   * record — see server.js.
   */
  /** The plane's request-body cap of record (base64-frame enrollment JSON); the hub's parse plan carries it verbatim. */
  export const MAX_BODY_BYTES: 10_000_000;
  export function createRecognitionHandler(parts: {
    services: {
      registry: unknown;
      recognition: unknown;
      /** PORCH-142: the household-trained few-shot classifier (required). */
      watchlists: unknown;
      /** Fire-and-forget mutation side-channel (the derived vocabulary refresh). */
      hooks?: { onWatchlistMutated?: () => unknown } | null;
    };
    authorize?: ((args: { req: unknown; action: string; resource: string; homeId?: string | null }) => Promise<unknown> | unknown) | null;
    log?: ((line: string) => void) | null;
  }): (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
    prepared?: { body?: object | null },
  ) => Promise<void>;
  export function createRecognitionServer(parts: Parameters<typeof createRecognitionHandler>[0]): import("node:http").Server;
}

declare module "@porchlight/agent-runtime" {
	/** PORCH-147: the runtime's namespaced per-member key/value storage seam. */
	export interface KeyValueBackend {
		get(key: string): Promise<unknown>;
		set(key: string, value: unknown): Promise<unknown>;
		delete(key: string): Promise<unknown>;
		list(prefix: string): Promise<Array<{ key: string; value: unknown }>>;
	}
	/** PORCH-147: the MIT-licensed runtime library the agent registry consumes. */
	export class ToolRegistry {
		register(tool: object): ToolRegistry;
		has(name: string): boolean;
		/** PORCH-181: context-filtered declaration of record (allowed-only). */
		list(context?: { memberId?: string; sessionId?: string | null } | null): Promise<Array<{ name: string; description?: string; parameters?: object; gateKey?: string | null }>>;
		execute(name: string, args?: unknown, authority?: { memberId: string; scopes: string[]; sessionId?: string | null }): Promise<unknown>;
	}
	export class MapBackend implements KeyValueBackend {
		constructor(seed?: Map<string, string>);
		get(key: string): Promise<unknown>;
		set(key: string, value: unknown): Promise<unknown>;
		delete(key: string): Promise<unknown>;
		list(prefix: string): Promise<Array<{ key: string; value: unknown }>>;
	}
	export interface RuntimeEntity {
		runTurn(input: { text: string; topic?: string; maxToolTurns?: number }): Promise<{ text: string; provenance: object; toolsUsed: string[] }>;
		memory: { all(): Promise<Array<{ role: string; text: string; tool?: string }>> };
		lastProvenance: object | null;
	}
	export class AgentRuntime {
		constructor(opts: {
			backend?: unknown;
			inference: { name: string; providerClass?: string; providerClasses?: string[]; complete(request: object): Promise<object> };
			tools?: unknown;
			authority?: ((memberId: string) => Promise<{ memberId: string; scopes: string[] }>) | null;
			onRefusal?: ((entry: object) => void) | null;
			sessionId?: string;
		});
		agentFor(memberId: string): RuntimeEntity;
	}
	/** PORCH-314: the tool-record cap of record (well under the storage seam's bson bounds) and its capper. */
	export const TOOL_RECORD_TEXT_CAP: number;
	export function capToolRecord(outcome: unknown, cap?: number): Record<string, unknown> | null;
	/** PORCH-235 test seam: the runtime's member-scoped store group (the read-time seeding discipline). */
	export function createMemberStores(opts: { memberId: string; backend: KeyValueBackend; refuse?: () => void }): {
		memory: unknown;
		topics: unknown;
		[key: string]: unknown;
	};
	/** PORCH-235 test seam: the runtime's one memory stream (topic- and session-tagged appends). */
	export class MemoryStream {
		constructor(opts: { store: unknown; topics: unknown });
		append(input: { role: string; text: string; topic?: string; session?: string }): Promise<{ id: string; role: string; text: string; topic: string; session: string }>;
	}
	/** PORCH-235 test seam: the runtime's topic records (the topic ids of record). */
	export class TopicsStore {
		constructor(opts: { store: unknown });
		ensure(name: string): Promise<{ id: string; name: string }>;
	}
}

declare module "@porchlight/jobs" {
  /** PORCH-201: the jobs engine's live-event envelope (the socket channel's payload). */
  export interface JobsEventEnvelope {
    type: "jobs.job.created" | "jobs.job.updated" | "jobs.job.removed" | "jobs.run.fired" | "jobs.run.settled" | "jobs.run.delivered";
    ownerId: string;
    houseId?: string | null;
    jobId?: string;
    job?: Record<string, unknown>;
    runId?: string;
    firedAt?: string;
    outcome?: string | null;
    // PORCH-204's delivery event (the resolver emits it after a verdict settles).
    deliveryResults?: Array<Record<string, unknown>>;
  }
  /** PORCH-242: the conversation destination family prefix of record. */
  export const CONVERSATION_DESTINATION_PREFIX: "conversation:";
  /** PORCH-242: the destination family of a stored channel destination — "timeline" | "conversation" | "group", null when unsupported. */
  export function destinationFamily(destination: unknown): "timeline" | "conversation" | "group" | null;
  /** PORCH-201: the ONE shared job engine's services of record (plain-JS, typed once at the hub boundary). */
  export interface JobEngineServiceLike {
    createJob(input: {
      ownerId: string;
      networkId?: string | null;
      houseId?: string | null;
      title?: string | null;
      instructions?: string | null;
      kind?: "scheduled" | "event";
      action?: { type: string; payload?: Record<string, unknown> } | string | null;
      schedule?: Record<string, unknown> | { spec: Record<string, unknown>; tz?: string | null } | string | null;
      timezone?: string | null;
      trigger?: Record<string, unknown> | null;
      delivery?: Record<string, unknown> | null;
      conversationId?: string | null;
      via?: string | null;
      createdAgentRefs?: string[];
    }): Promise<{ job: Record<string, unknown> }>;
    updateJob(input: { actorDid: string; jobId: string; title?: string | null; instructions?: string | null; schedule?: Record<string, unknown> | { spec: Record<string, unknown>; tz?: string | null } | string | null; timezone?: string | null; delivery?: Record<string, unknown> | null; active?: boolean | null }): Promise<{ job: Record<string, unknown> }>;
    removeJob(input: { actorDid: string; jobId: string }): Promise<{ deleted: true }>;
    getJob(input: { actorDid: string; jobId: string }): Promise<{ job: Record<string, unknown>; projection: Record<string, unknown> }>;
    listJobs(actorDid: string): Promise<Array<Record<string, unknown>>>;
    listRuns(input: { actorDid: string; jobId: string; limit?: number | string; offset?: number | string; day?: string | null }): Promise<{ runs: Array<Record<string, unknown>>; total: number; limit: number; offset: number }>;
    recordCompletion(input: { memberId: string; jobId: string; outcome: "success" | "failure"; log?: string | null; actorAgentRef?: string | null }): Promise<{ run: Record<string, unknown> }>;
    tick(nowInput?: string | number | null): Promise<{ fired: number; skipped: number; deferred: number; held: string | null }>;
    start(): void;
    stop(): void;
    /** The restart-recovery write of record (PORCH-241): the boot settles
     * every crash-orphaned open run as its non-outcome and re-derives the
     * schedule from the fired truth — start() runs it before the first beat. */
    settleCrashOrphans(nowInput?: string | number | null): Promise<{ recovered: number }>;
    bindFire(fire: (job: Record<string, unknown>) => Promise<object>): void;
    /** PORCH-204: the bound delivery layer of record (the resolver runs after every run verdict). */
    readonly delivery: unknown;
    /** The bound fire seam (the agent assembly's trigger-envelope wire — the only writer). */
    fire: ((job: Record<string, unknown>) => Promise<object>) | null;
    fireEvent(input: { jobId: string; event?: Record<string, unknown> | null }): Promise<{ fired: true }>;
    /** PORCH-203: the device-state seam — matching active event rules fire through the ONE fireEvent path. */
    fireDeviceState(input: { homeId?: string | null; deviceId?: string | null; attribute?: string | null; value?: unknown; at?: string | null }): Promise<{ fired: number; results: Array<{ jobId: string; fired: boolean; error?: string }> }>;
    /** PORCH-203: the recognition seam — matching active event rules fire through the ONE fireEvent path. */
    fireRecognition(input: { homeId?: string | null; cameraRef?: string | null; cls?: string | null; at?: string | null }): Promise<{ fired: number; results: Array<{ jobId: string; fired: boolean; error?: string }> }>;
    readonly now: () => string;
  }
  /** PORCH-201: the jobs audit trail of record (rows _id-prefixed "jaudit_" in "job_audit"). */
  export interface JobsAuditServiceLike {
    record(input: { type: string; actorIdentityRef?: string | null; detail?: Record<string, unknown>; outcome?: string }): Promise<Record<string, unknown>>;
    list(input?: { limit?: number; offset?: number }): Promise<Array<Record<string, unknown>>>;
  }
  /** The assembled jobs module's surface of record (what the hub injects into the agent and mounts). */
  export interface JobsModuleSurface {
    engine: JobEngineServiceLike;
    audit: JobsAuditServiceLike;
    /** PORCH-203: the Automations surface's service of record (the owner-gated, house-scoped rule builder over the ONE engine). */
    automations: unknown;
    controllers: unknown;
    api: import("express").Router;
    /** PORCH-203: the Automations REST routes of record (mounted beside api at the /api root). */
    automationsApi: import("express").Router;
  }
  /** PORCH-201: the jobs module's schedule-engine pure exports of record (the structured recurrence spec's validation, the occurrence/readback computations, and the wall-clock conversions). */
  export function assertScheduleSpec(spec: unknown, options?: { timezone?: string | null; after?: number | null }): Record<string, unknown>;
  export function nextOccurrence(schedule: { spec: unknown; tz?: string | null }, after: number): number | null;
  export function describeSchedule(spec: unknown, options?: { timezone?: string | null; now?: number }): string | null;
  export function fireInstruction(job: Record<string, unknown>): string;
  export function wallClockToInstant(at: unknown, timeZone?: string | null): number;
  export function instantToWallClock(ms: number, timeZone?: string | null): string | null;
  export const SPEC_CLASSES: string[];
  export const SPEC_ORDINALS: string[];
  export const jobModels: unknown;
  export function assembleJobsModule(
    store: { collection(name: string): unknown },
    options?: {
      now?: () => string;
      /** The device-bound identity verifier (the agent REST surface's seam). */
      verifySession: (token: string | null) => Promise<{ did: string } | null>;
      log?: ((line: string) => void) | null;
      networkId?: string | null;
      /** The owner tool gates (family "jobs"); a thunk defers to the agent module's gate service — resolved live per check. */
      gates?: { enabled: (key: string) => Promise<boolean> } | (() => { enabled: (key: string) => Promise<boolean> } | null | undefined);
      /** PORCH-203: the house membership resolution behind the Automations surface (the home module's authorizeMember, wired by the hub) — resolved live per open and mutation. */
      authorizeHouse?: ((input: { did: string; houseId: string }) => Promise<{ access?: { accessClass?: string | null }; role?: string | null }>) | null;
      /** PORCH-203: the home vertical's contract-level validation for the rule builder (device-visibility and camera-visibility resolutions, wired live by the hub). */
      houseFacts?: {
        deviceVisible?: ((input: { did: string; houseId: string; deviceId: string }) => Promise<Record<string, unknown> | null>) | null;
        cameraVisible?: ((input: { did: string; houseId: string; cameraRef: string }) => Promise<Record<string, unknown> | null>) | null;
      } | null;
      fire?: ((job: Record<string, unknown>) => Promise<object>) | null;
      /** PORCH-204: the recipient agent's delivery turn seam (the agent module's trigger-envelope machinery keyed to the recipient's own agent) — resolved live per delivery. PORCH-335: it resolves with the turn's settled result of record — `reported` (the verdict family) or the raw settled `answer` entry — and the notify resolver stamps `delivered` only on that visible reply; a turn without it takes the delivery-law fallback. Absent → every recipient routes through the plain-notification law, honestly. */
      deliverTurn?: ((input: { did: string; job: Record<string, unknown>; run: Record<string, unknown> | null; instruction: string }) => Promise<{ reported?: boolean; answer?: { text?: string } | null } | unknown> | Promise<unknown>) | null;
      /** PORCH-204: the plain-notification seam (the social module's push send pipeline: master switch, per-event toggle, `jobResult` class, live membership per member at send time). */
      notify?: ((input: { networkId: string; targetDids: string[]; excerpt: string | null }) => Promise<{ sent: number; skipped: number; failed?: boolean }>) | null;
      /** PORCH-204, amended PORCH-242: the automation-attributed post write — destination "timeline" names the origin timeline (groupId null), a group id its containment-checked group, "conversation:<sessionId>" (PORCH-242) the member's conversation write through the agent module's deliverPost seam. */
      post?: ((input: { job: Record<string, unknown>; run: Record<string, unknown> | null; destination: string; text: string }) => Promise<{ postId: string | null }>) | null;
      /** PORCH-204: the origin network of record resolver for notification/post delivery (the social plane's network row). */
      resolveNetworkId?: (() => Promise<string | null>) | null;
      /** The live-events seam: the hub's job channel registry fan-out closure. */
      emit?: ((envelope: JobsEventEnvelope) => void) | null;
      /** PORCH-306: the Lux enablement seam — the ONE composed availability predicate resolved live per member (a disabled owner's fire skips with its recorded run row); unwired → open. */
      availability?: ((memberId: string) => Promise<boolean> | boolean) | null;
    },
  ): JobsModuleSurface;
}

declare module "@porchlight/agent" {
  /** PORCH-325: the OAuth family's ONE branded callback terminal — the hosted callback route AND the hub's loopback transport render the same page. */
  export function connectedProviderCallbackPage(verdict?: { connected: boolean; label?: string | null; detail?: string | null }): string;
  /** PORCH-305: the connected-providers service of record (the loopback contract e2e composes the real service with the real transport). */
  export const ConnectedProvidersService: new (
    connections: unknown,
    audit: unknown,
    seam?: Record<string, unknown>,
    now?: () => string,
  ) => {
    connect(input: { actorDid: string; isAdmin?: boolean; provider: string; clientId?: string | null }): Promise<{ authorizeUrl: string; callbackAddress: string; redirectConstraint?: string | null }>;
  };
  /** PORCH-148: the agent module's model-profile machinery. */
  export const agentModels: Record<string, unknown>;
  /** PORCH-149: the five MCP-for-the-home tool descriptors of record. */
  export const HOME_TOOLS: Record<string, { name: string; description: string; uiRoute: string }>;
  export function assembleAgentModule(
    store: { collection(name: string): unknown },
    options?: {
      /** The identity-plane access-token verifier (with its own device). */
      verifySession?: (token: string | null) => Promise<{ did: string; deviceId?: string } | null>;
      /** The hub-admin fact of record (resolution's availability gate rides it). */
      adminFacts?: { isAdmin: (did: string) => Promise<boolean> | boolean };
      /** The identity-plane family facts the parental narrowing composes against. */
      familyFacts?: {
        familiesForMember?: (did: string) => Promise<Array<{ _id: string; parentIdentityRefs?: string[]; memberIdentityRefs?: string[]; [key: string]: unknown }>>;
        /** PORCH-196: the household standing-context block's family resolve — the actor's own households by role (creator or governed member). */
        familiesForActor?: (did: string) => Promise<Array<{ _id: string; name: string; parentIdentityRefs?: string[]; memberIdentityRefs?: string[]; [key: string]: unknown }>>;
      };
      /** PORCH-169: the identity-plane member-name resolver the profile removal guardrail's plain-language refusals ride (member names, never DIDs). */
      memberNames?: (dids: string[]) => Promise<Array<{ did: string; displayName: string | null }>>;
      /** PORCH-211 (pair 9): the identity-plane member-timezone resolver — the member record's controller write is the timezone of record; composition resolves it live. */
      memberTimezones?: (dids: string[]) => Promise<Array<{ did: string; timezone: string | null }>>;
      /** PORCH-187: owner roster member projection through identity services. */
      memberRoster?: () => Promise<Array<{ memberId?: string; did?: string; memberName?: string; displayName?: string; name?: string }>>;
      /** The live-apply change seam (every profile write publishes). */
      onProfileChange?: (event: object) => void;
      /** The member's agent type resolver; default the household-member agent. */
      agentTypeFor?: (memberId: string) => string | Promise<string>;
      /** PORCH-149: the home module's toolSurface — the MCP-for-the-home seams. */
      homeSurface?: Record<string, unknown>;
      /** PORCH-193: the social module's agent connector surface — the social connector family's injected seam (absent → the family never registers). */
      socialSurface?: Record<string, unknown>;
      /** PORCH-209: the social module's vision media surface — the turn-time media resolution step's member-scoped read path (absent → referenced posts resolve nothing and the turn says so honestly). */
      visionMedia?: Record<string, unknown>;
      /** PORCH-151: the per-member storage seam behind migration imports. */
      migrationBackend?: KeyValueBackend;
      /** PORCH-165: the per-member storage seam behind the conversation history; absent → fail closed (E_STORE_NOT_CONFIGURED). */
      memberBackend?: KeyValueBackend;
      /** PORCH-165: the conversation live fan-out seam (the hub's member channel registry). */
      conversationEmit?: (memberId: string, event: object) => void;
      /** PORCH-306: the Lux enablement flip's roster fan-out seam — each flip emits { type: "lux.changed" } so the owner surfaces re-render live (no polling). */
      onLuxChange?: (envelope: object) => void;
      /** PORCH-207: the settled agent-entry notification seam — the general agent-message law's ONE emission point. */
      notifyAgentEntry?: (input: { did: string; sessionId: string; turnId: string; entryId: string | null; source: string | null; jobId: string | null; text: string }) => void | Promise<void>;
      /** PORCH-165: per-class providers overriding the hub's network providers (test seam through the same public options). */
      inferenceProviders?: Record<string, { name: string; providerClass: string; complete(request: object): Promise<{ text?: string; modelId?: string; [key: string]: unknown }> }>;
      /** The member-tagged log sink the profile router rides. */
      log?: ((memberId: string, line: string) => void) | null;
      /** PORCH-189: the hub's own origins the managed egress path refuses (hub-origin guard). */
      egressSelfOrigins?: string[];
      /** PORCH-189: the tool-dependency state provider of record (runtime setup's provisioning manifest, re-probed at read). */
      toolDependencies?: () => Promise<Array<{ toolKey: string; dependency: string; state: "provisioned" | "missing" | "failed"; reason: string | null; installedAt: string | null }>>;
      /** PORCH-200: the hub's runtime-setup provisioning seam of record (the shared ensureToolDependency, one dependency at a time). */
      provisionToolDependency?: (dependency: string) => Promise<{ state: "ok" | "missing" | "failed"; path?: string | null; reason?: string | null; at?: string | null }>;
      /** PORCH-189: egress ceiling seams (tests). */
      egressTimeoutMs?: number;
      egressMaxBytes?: number;
      egressFetch?: typeof fetch;
      egressResolve?: (host: string) => Promise<Array<{ address: string; family: number }>>;
      /** PORCH-190: the member workspace's own storage root of record (jail, quota, mirror). */
      workspaceRoot?: string | null;
      /** PORCH-202: the workspace live fan-out seam (the hub's workspace channel registry); one change envelope per jailed write/delete. */
      workspaceEmit?: (memberId: string, event: object) => void;
      /** PORCH-264: the migration's own stage-report seam (the hub's roster channel registry); the routing key is the ACTOR's did — the owner wizard's channel — and the subject member rides the envelope's memberId. */
      migrationEmit?: (actorDid: string, event: object) => void;
      /** PORCH-329: the connect completion's fan-out seam (the hub's roster channel registry) — the connected-provider exchange's ONE member-safe `connected-provider.completed` envelope (the connection, the provider, and the row fields the surface renders; never a token or secret), fanned so every open connect surface re-renders live (no polling, no refresh). */
      onConnectedChange?: (envelope: object) => void;
      /** PORCH-305: the Big-3 connected providers' transport seam — the OAuth fetch and the loopback callback listener ride the hub's own transport layer (boundary law PORCH-189). PORCH-311: the seam also carries the hub's own SERVED origin of record (the front-tunnel address, re-read fresh per call) for the hosted-redirect resolution. Absent → the connect write refuses plainly (fail closed). */
      connectedProvidersSeam?: {
        fetchImpl?: typeof fetch;
        listener?: (opts: { ports: number[]; path: string; onCallback: (query: Record<string, string>) => Promise<{ connected: boolean; label?: string | null; detail?: string | null } | void> | { connected: boolean; label?: string | null; detail?: string | null } | void }) => Promise<{ port: number; origin: string; close: () => void }>;
        publicOrigin?: () => string | null;
      };
      /** PORCH-191: the hub state root the tooldeps manifest of record loads from (the reader's engine state). */
      toolDepsRoot?: string | null;
      /** PORCH-303: the Torch hub seam — the hub admin agent (the owner and owner-granted delegates chat; the tool seams ride the hub's own verticals).
       *   Unwired → the module builds zero Torch machinery. */
      torch?: {
        /** The hub-admin fact of record: the identity owner account's DID (the same equality the admin surfaces resolve). */
        ownerDid: () => Promise<string | null>;
        /** The Torch turn fan-out, keyed by the ACTOR's own DID. */
        emit?: (actorDid: string, event: object) => void;
        /** The hub verticals the Torch tools read; each absent family never declares. */
        verticals?: {
          hubStatus?: () => Promise<object>;
          bootstrapStatus?: () => Promise<object>;
          tunnelStatus?: () => Promise<object>;
          llmEndpoints?: () => Promise<object>;
          /** PORCH-304: the connect-and-test gate of record (live endpoint verdict; no assistant turn composes while it fails). */
          providerGate?: () => Promise<{ ok: boolean; reason: string | null }>;
          /** PORCH-331: the Lux enablement read of record — the merged governance roster projection's global state and per-member composed verdicts (names never DIDs). */
          luxState?: () => Promise<object>;
          /** The administrative actions of record — each rides an existing vertical's owner-side write path, on an approved, consumed-once approval. */
          apply?: (input: { action: string; detail: Record<string, unknown>; actorDid: string | null }) => Promise<unknown>;
        };
      };
      /** PORCH-191: the reader's engine launch seam (tests inject their own browser). */
      readerLaunch?: () => Promise<object>;
      /** PORCH-201: the assembled @porchlight/jobs surface the hub injects — the fire wire, the job tools, and the ONE engine ride it. */
      jobs?: import("@porchlight/jobs").JobsModuleSurface;
      now?: () => string;
    },
  ): AgentModuleServices;
  /** The assembled agent module's services of record (the named contract the consumers import). */
  export interface AgentModuleServices {
    api: import("express").Router;
    /** PORCH-240: the workspace virtual directory's origin-root serving family (the member-scoped html + reference serving). */
    workspaceServingRouter: import("express").Router;
    controllers: unknown;
    profileService: unknown;
    assignmentService: {
      list(input: { agentType?: string | null }): Promise<{ state?: string; detail?: string; rows: Array<Record<string, unknown>> }>;
      resolvesAdmin(did: string): Promise<boolean>;
    };
    resolutionService: { memberModelView(input: object): Promise<object> };
    provenanceService: unknown;
    auditService: {
      record(input: object): Promise<unknown>;
      list(input?: { limit?: number; offset?: number }): Promise<{ rows: Array<Record<string, unknown>>; total?: number }>;
    };
    /** PORCH-212/247: the member projects service — create/list, the membership move, and the retroactive workspace-directory seeding pass the boot runs. */
    memberProjectsService: {
      create(input: { memberId: string; name: string }): Promise<Record<string, unknown>>;
      list(memberId: string): Promise<{ projects: Array<Record<string, unknown>> }>;
      projectForConversation(memberId: string, conversationId: string): Promise<{ id: string; name: string; conversationIds: string[]; workspaceDir?: string | null } | null>;
      ensureWorkspaceDirs(): Promise<{ seeded: string[]; present: string[] }>;
    };
    /** PORCH-162: the per-member agent-entity service (the naming/creation flow). */
    memberAgentService: {
      create(input: { actorDid: string; name: string }): Promise<unknown>;
      forMember(did: string): Promise<{ name?: string | null } | null>;
      /** PORCH-243: the presence set the delivery candidates' eligibility resolves through. */
      forMembers(dids: string[]): Promise<Array<{ memberId: string } | null>>;
    };
    /** PORCH-165/181: the member conversation service (surface read; the socket-plane send/stop seams). */
    conversationService: {
      surface(did: string): Promise<{ agent: { agentId: string; name: string; createdAt: string } | null; model: object; entries: Array<object> }>;
      send(input: { did: string; text: string; session?: string | null; onEvent?: (event: object) => void; guided?: boolean; timezone?: string | null }): Promise<{ turnId: string; user: object; answer: object | null; provenance: { provider: string; providerClass: string; modelId: string | null; at: string }; toolsUsed: string[]; toolEntries: Array<{ id?: string; text?: string; tool?: string }>; stopped?: boolean; stopReason?: string; capped?: boolean; session?: string }>;
      /**
       * PORCH-181: the steer-aware send seam the socket plane rides — a
       * send during an active turn queues as pending-steer and acks only
       * the steer fact; a send with no active turn opens the turn. The
       * settled turn never returns through this ack path.
       */
      converse(input: { did: string; text: string; session?: string | null; guided?: boolean; timezone?: string | null }): Promise<{ steered?: boolean; turnId?: string; session?: string; code?: string; message?: string }>;
      /** PORCH-181: the member's stop through the abort seam; PORCH-236: the conversation of record names the turn. */
      stopTurn(did: string, session?: string | null): { stopped: boolean; turnId?: string; session?: string };
      /** PORCH-172: the member's conversations of record. */
      conversations(did: string): Promise<{ agent: unknown; conversations: Array<{ id: string; label: string | null; updatedAt: string }> }>;
      /** PORCH-172: one conversation's history (page-bounded). */
      conversationEntries(did: string, sessionId: string, options?: { before?: string | null; limit?: number }): Promise<{ session: unknown; entries: Array<{ id?: string; role?: string; text?: string; [key: string]: unknown }>; hasMore: boolean }>;
      /** PORCH-172: a fresh conversation of record. */
      createConversation(did: string, options?: { label?: string | null }): Promise<{ agent: unknown; conversation: { id: string; label: string | null; updatedAt: string } }>;
      renameConversation(did: string, sessionId: string, label: string): Promise<{ agent: unknown; conversation: { id: string; label: string | null; updatedAt: string } }>;
      /** PORCH-194: the scheduled-fire seam of record (the trigger envelope — never a member message; the reply lands in the originating conversation). */
      scheduledTurn(input: { did: string; jobId: string; conversationId?: string | null; instruction: string; firedAt?: string | null; jobKind?: string | null; schedule?: object | null; action?: object | null }): Promise<{ turnId: string; session: string; user: null; answer: object | null; provenance: { provider: string; providerClass: string; modelId: string | null; at: string }; toolsUsed: string[]; toolEntries: Array<object>; trigger: object }>;
      /** PORCH-242: the delivered automation post write — the jobs channel path's conversation destination writes the automation-attributed entry into the member's conversation; refusal never mints a session. */
      deliverPost(input: { did: string; sessionId: string; text: string; automationRef: string }): Promise<{ sessionId: string; entry: { id?: string; [key: string]: unknown } }>;
    };
    /** PORCH-201: the injected @porchlight/jobs surface — the ONE jobs engine of record rides it (the hub's scheduler holder is its engine; null when the hub serves no jobs engine). */
    jobsSurface: import("@porchlight/jobs").JobsModuleSurface | null;
    /** PORCH-206: the heartbeat wake service (the per-agent cadence machine; the owner-visible audit rows). */
    heartbeatService: {
      start(): void;
      stop(): void;
      beat(): Promise<{ fired: number; deferred: number; firedWakes: Array<Record<string, unknown>> }>;
      intervalMinutesOf(entity: Record<string, unknown> | null | undefined): number;
    };
    /** PORCH-206: the heartbeat wake's in-process scheduler of record — the boot starts/stops it beside the jobs scheduler. */
    heartbeatScheduler: { start: () => void; stop: () => void };
    /** The profile-routed inference seam consumer (composition seam 1). */
    createProfileInference(input: { providers?: Record<string, { name: string; providerClass: string; complete(r: object): Promise<object> }>; log?: (memberId: string, line: string) => void }): unknown;
    /** PORCH-149: the MCP-for-the-home registry (null without homeSurface). */
    toolRegistry: import("@porchlight/agent-runtime").ToolRegistry | null;
    delegationService: {
      authorityFor?(memberId: string): Promise<{ memberId: string; scopes: string[] }>;
      registerGatedTool?(impl: { name: string; run: (args: object, authority: object) => Promise<unknown> }): void;
    };
    /** PORCH-189: the owner tool gates of record (live flips, audited). */
    toolGateService: {
      enabled(toolKey: string): Promise<boolean>;
      set(input: { actorDid: string; toolKey: string; enabled: boolean }): Promise<{ toolKey: string; enabled: boolean }>;
      surface(): Promise<{ families: Array<{ toolKey: string; enabled: boolean; runnable: boolean; capabilityLine: string | null; dependency: { dependency: string; state: string; reason: string | null; installedAt: string | null } | null; recentActivity: Array<{ type: string; by: string | null; at: string; outcome: string | null }>; }>; history: Array<Record<string, unknown>> }>;
    };
    /** PORCH-200: the owner Tools surface's provisioning trigger (single-flight, audited). */
    toolProvisionService: {
      run(input: { actorDid: string; dependency: string }): { dependency: string; startedAt: string };
      status(): { dependency: string; startedAt: string; finishedAt?: string; state?: string; reason?: string | null; failedRows?: Array<{ dependency: string; reason: string | null }>; running: boolean } | null;
      settling: Promise<{ dependency: string; state: string; reason: string | null; startedAt: string; finishedAt: string; failedRows?: Array<{ dependency: string; reason: string | null }> }> | null;
    };
    /** PORCH-189: the single managed egress path (guards, ceilings, hub-local audit). */
    egressService: unknown;
    /** PORCH-252: the per-member local-network grants of record (the owner-side flip the Torch apply seam rides). */
    networkGrantService?: {
      set(input: { actorDid: string; memberId: string; granted: boolean }): Promise<{ memberId: string; granted: boolean; updatedAt?: string | null }>;
    };
    /** PORCH-306: the Lux enablement service of record (the composed availability predicate the jobs engine and the emission seams dereference late). */
    luxService: {
      enabledFor(memberId: string): Promise<boolean>;
      requireEnabled(memberId: string, input?: { action?: string | null }): Promise<void>;
      /** PORCH-331: the owner-side flip seams of record (Torch's approved apply rides them; attribution rides the flip row's actor detail). */
      setGlobal(input: { actorDid: string; isAdmin?: boolean; enabled: boolean; attribution?: string | null }): Promise<{ enabled: boolean; updatedAt: string | null; updatedByName: string | null }>;
      setForMember(input: { actorDid: string; isAdmin?: boolean; memberId: string; enabled: boolean; attribution?: string | null }): Promise<{ memberId: string; enabled: boolean; updatedAt: string | null }>;
    };
    /** PORCH-274: the merged governance roster projection — the one per-member list of record the Torch lux read rides (the lux projection rides the same rows). */
    rosterService?: {
      list(input: { actorDid: string; isAdmin: boolean }): Promise<{
        rows: Array<{ memberId: string; memberName: string; lux: { enabled: boolean; self: boolean; composed: boolean; updatedAt: string | null; updatedByName: string | null } }>;
        global: { enabled: boolean; updatedAt: string | null; updatedByName: string | null };
      }>;
    };
    /** PORCH-162: the inference-service discovery service (the endpoint store of record; the Torch model read rides its live list). */
    discoveryService?: {
      listEndpointsLive(input: { actorDid: string | null; isAdmin: boolean }): Promise<{ endpoints: Array<Record<string, unknown>> }>;
      /** PORCH-304: the stored endpoint rows of record (the setup read seam's sub-second projection source; re-probed rows ride listEndpointsLive). */
      listEndpoints(): Promise<Array<Record<string, unknown>>>;
    };
    /** PORCH-303: the hub admin agent — service + registry. Null without a wired Torch hub seam. */
    torch?: {
      service: {
        converse(input: { actorDid: string; text: string; session?: string | null }): Promise<{ text: string; entries: Array<object>; toolsUsed: string[]; session: string }>;
        stopTurn(input: { actorDid: string; session?: string | null }): { stopped: boolean };
        setChatGrant(input: { actorDid: string; memberId: string; granted: boolean }): Promise<{ memberId: string; granted: boolean; updatedAt?: string | null }>;
        /** PORCH-304: the entity of record read (null before first use). */
        entity(): Promise<Record<string, unknown> | null>;
      } | null;
      registry: unknown;
    } | null;
    /** PORCH-189: the gated-tool registration seam the generic families ride. */
    registerGatedTool: ((impl: { name: string; run: (args: object, authority: object) => Promise<unknown> }) => void) | null;
    /** PORCH-189: wrap one tool under its owner gate without registering it. */
    gateTool: (tool: object) => object;
    /** Composition seam 2: (memberId) => { memberId, scopes }. */
    authorityResolver: ((memberId: string) => Promise<{ memberId: string; scopes: string[] }>) | null;
  };
  /** PORCH-168: the honest-capability law of record (the standing turn context). */
  export const CAPABILITY_LAW: string;
  /** PORCH-331: the Torch hub-admin attribution the Lux flip rows carry in their actor detail. */
  export const TORCH_ATTRIBUTION: string;
  /** PORCH-165: the conversation service class itself (the hub composes it; tests may drive it directly). */
  export class ConversationService {
    readonly backend: KeyValueBackend | null;
    constructor(options: {
      inference: { name: string; providerClass?: string; providerClasses?: string[]; complete(request: object): Promise<object> };
      backend?: KeyValueBackend;
      agents: unknown;
      resolution: { memberModelView(input: object): Promise<object> };
      provenance: unknown;
      tools?: import("@porchlight/agent-runtime").ToolRegistry | null;
      authority?: ((memberId: string) => Promise<{ memberId: string; scopes: string[] }> | { memberId: string; scopes: string[] }) | null;
      emit?: ((memberId: string, event: object) => void) | null;
      /** PORCH-181: the tool-call cap of record (default 50 at the runtime loop). */
      loopCap?: number | ((memberId: string) => Promise<number> | number) | null;
    });
    surface(did: string): Promise<{ agent: { agentId: string; name: string; createdAt: string } | null; model: object; entries: Array<object> }>;
    send(input: { did: string; text: string; onEvent?: (event: object) => void }): Promise<{ turnId: string; user: object; answer: object | null; provenance: { provider: string; providerClass: string; modelId: string | null; at: string }; toolsUsed: string[]; toolEntries: Array<{ id?: string; text?: string; tool?: string }>; stopped?: boolean; stopReason?: string; capped?: boolean; session?: string }>;
    /** PORCH-181: the steer-aware send seam the socket plane rides. */
    converse(input: { did: string; text: string; session?: string | null; guided?: boolean; timezone?: string | null }): Promise<{ steered?: boolean; turnId?: string; session?: string; code?: string; message?: string }>;
    /** PORCH-181: the member's stop through the abort seam; PORCH-236: the conversation of record names the turn. */
    stopTurn(did: string, session?: string | null): { stopped: boolean; turnId?: string; session?: string };
  }
}
