// PORCH-307: hub address change — the automatic identity transfer, run on
// the REAL apps/server vertical (the production-shaped harness of the
// reauth-console suite: real config file, real module assembles, real HTTP).
//
//  - ac-1: one owner action (console address) orchestrates the transfer —
//    DID document service entries re-point, the issuer transition records
//    through the re-pin machinery (claim → verifyHandoff), and canonical
//    identity never moves (DIDs, keys, memberships byte-identical).
//  - ac-2 (server half): /.well-known/porchlight-hub-state serves the
//    address of record + issuer + instance identity + last transfer — the
//    record a reachable device re-keys from.
//  - ac-4: restart on the same address runs zero identity transfer work —
//    records exactly as left (before and after a transfer both hold).
//  - ac-5: the transfer audits owner-attributed steps with before/after
//    values; a step failure stops honestly (partial record names the
//    remaining step on the owner surface, never a silent half-apply).
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore, DEFAULT_CONFIG, loadConfig, normalizeConfig, saveConfig, type PorchlightConfig, type StoreLike } from "@porchlight/shared";
import { TrustService } from "@porchlight/identity";
import { createServer, type ServerOptions } from "../src/router.js";
import { ReauthService } from "../src/services/reauth.service.js";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import type { Probe } from "../src/dependencies.js";

const OLD_ORIGIN = "https://ephemeral-port.example";
const NEW_ORIGIN = "https://new.porch.love";
const INSTANCE_ID = "iid-porch307-test";

function mutableConfig(): PorchlightConfig {
  const config = normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as PorchlightConfig);
  config.hub.instanceId = INSTANCE_ID;
  return config;
}

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

interface Json {
  [key: string]: unknown;
}

interface TestHub {
  db: StoreLike;
  config: PorchlightConfig;
  configDir: string;
  homeRoot: string;
  opsToken: string;
  close: () => void;
  port: Promise<number>;
  fetchImpl: typeof fetch;
}

function testHub(): TestHub {
  const db = createMemoryStore();
  const config = mutableConfig();
  const configDir = mkdtempSync(join(tmpdir(), "porchlight-transfer-"));
  const homeRoot = mkdtempSync(join(tmpdir(), "porchlight-transfer-home-"));
  config.hub.tunnel.url = OLD_ORIGIN;
  saveConfig(configDir, config);
  const bootstrap = new BootstrapService(db, config, configDir);
  // The pre-commit verification consults the candidate's /api/health over a
  // fake fetch (the harness hub serves 127.0.0.1, never the real candidate).
  const fetchImpl = (async (input: Parameters<typeof fetch>[0] | URL) => {
    const target = String(input);
    if (!target.endsWith("/api/health")) throw new Error(`unexpected consult ${target}`);
    return new Response(
      JSON.stringify({ service: "porchlight-server", instanceId: INSTANCE_ID }),
      { status: 200, headers: { "content-type": "application/json" } },
    ) as Response;
  }) as typeof fetch;
  const options: ServerOptions = {
    store: db,
    readiness: OK_PROBES,
    config,
    bootstrap,
    hubUrl: () => loadConfig(configDir)?.hub.tunnel.url ?? null,
    version: "9.9.9-test",
    homeRoot,
    verifyFetchImpl: fetchImpl,
  };
  const app = createServer(options);
  const { promise, resolve } = Promise.withResolvers<number>();
  const listener = app.listen(0, () => resolve((listener.address() as { port: number }).port));
  mkdirSync(join(homeRoot, "state"), { recursive: true });
  return {
    db,
    config,
    configDir,
    homeRoot,
    opsToken: (JSON.parse(readFileSync(join(homeRoot, "state", "ops-token.json"), "utf8")) as Json).token as string,
    close: () => {
      listener.closeIdleConnections();
      listener.close();
    },
    port: promise,
    fetchImpl,
  };
}

async function call(port: number, path: string, init?: RequestInit): Promise<{ status: number; body: Json }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  return { status: res.status, body: (await res.json()) as Json };
}

type Auth = { "content-type": string; authorization: string };

function bearerAuth(token: string): Auth {
  return { "content-type": "application/json", authorization: `Bearer ${token}` };
}

interface DevicePair {
  deviceId: string;
  privateKey: import("node:crypto").KeyObject;
  publicKeyJwk: Json;
}

function devicePair(deviceId: string): DevicePair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

function signNonce(pair: DevicePair, nonce: string): string {
  return sign(null, Buffer.from(nonce, "utf8"), pair.privateKey).toString("base64url");
}

async function identitySession(port: number, did: string, pair: DevicePair): Promise<string> {
  const challenge = await call(port, "/api/identity/session/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did }),
  });
  const session = await call(port, "/api/identity/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      did,
      deviceId: pair.deviceId,
      nonce: challenge.body.nonce,
      signature: signNonce(pair, challenge.body.nonce as string),
    }),
  });
  if (session.status !== 201) throw new Error(`identity session failed: ${JSON.stringify(session.body)}`);
  return session.body.accessToken as string;
}

interface BootedOwner {
  did: string;
  pair: DevicePair;
  auth: Auth;
}

/** Owner boot: first account → network (ownerDid bound) → invite admission. */
async function bootOwner(port: number): Promise<BootedOwner> {
  const pair = devicePair("dev_owner");
  const account = await call(port, "/api/identity/bootstrap/account", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: pair.deviceId, publicKeyJwk: pair.publicKeyJwk } }),
  });
  if (account.status !== 201) throw new Error(`account bootstrap failed: ${account.status} ${JSON.stringify(account.body)}`);
  const did = (account.body.account as Json).did as string;
  const identityToken = await identitySession(port, did, pair);
  const network = await call(port, "/api/social/bootstrap/network", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Home", ownerDid: did }),
  });
  if (network.status !== 201) throw new Error(`network bootstrap failed: ${JSON.stringify(network.body)}`);
  const invite = await call(port, "/api/social/bootstrap/invite", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role: "member", maxUses: 1 }),
  });
  const code = ((invite.body.joinUrl as string).split("/join/")[1]) as string;
  const admitted = await call(port, "/api/social/join/admit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      identityAccessToken: identityToken,
      deviceId: pair.deviceId,
      devicePublicKeyJwk: pair.publicKeyJwk,
      signature: sign(null, Buffer.from(`porchlight-join:${code}`, "utf8"), pair.privateKey).toString("base64url"),
    }),
  });
  if (admitted.status !== 201) throw new Error(`admission failed: ${JSON.stringify(admitted.body)}`);
  return { did, pair, auth: bearerAuth(admitted.body.accessToken as string) };
}

function configs(configDir: string): Json {
  return loadConfig(configDir) as unknown as Json;
}

/** Identity-adjacent stores, snapshot to plain JSON for byte-comparison. */
async function identityAdjacentSnapshot(hub: TestHub): Promise<Json> {
  const pruneTimestamps = (row: Json): Json => {
    const copy = { ...row };
    delete copy.updatedAt;
    return copy;
  };
  return {
    identities: (await hub.db.collection("identities").find({})).map(pruneTimestamps),
    deviceRegistrations: await hub.db.collection("device_registrations").find({}),
  };
}

test("ac-1: one owner action transfers the service plane; canonical identity never moves", async () => {
  const hub = testHub();
  const port = await hub.port;
  try {
    const owner = await bootOwner(port);

    // A member session row and registration ride the transfer untouched.
    const before = await identityAdjacentSnapshot(hub);

    const action = await call(port, "/api/social/console/address", {
      method: "POST",
      headers: owner.auth,
      body: JSON.stringify({ host: "new.porch.love" }),
    });
    assert.equal(action.status, 200);
    assert.equal(action.body.origin, NEW_ORIGIN);
    const repoint = action.body.repoint as Json;
    const transferId = repoint.transferId as string;
    assert.ok(transferId);
    // Four audited steps, each applied, with before/after values.
    const steps = repoint.steps as Array<Json>;
    assert.deepEqual(steps.map((step) => step.step), ["config", "network", "did_documents", "issuer_transition"]);
    assert.equal((steps[0].before as string | null) ?? "", OLD_ORIGIN);
    assert.equal(steps[0].after, NEW_ORIGIN);
    assert.equal(steps[3].after, NEW_ORIGIN, "the issuer transition step applied");

    // DID documents re-pointed.
    const didDocs = await hub.db.collection("did_documents").find({});
    assert.ok(didDocs.length >= 1);
    for (const row of didDocs) {
      for (const entry of ((row.document as Json).service as Array<Json>) ?? []) {
        assert.equal(entry.serviceEndpoint, NEW_ORIGIN);
      }
    }

    // The issuer transition recorded through the re-pin machinery: one row.
    const transitions = await hub.db.collection("address_transitions").find({});
    assert.equal(transitions.length, 1);
    assert.equal(transitions[0].transferId, transferId);
    assert.equal(transitions[0].from, OLD_ORIGIN);
    assert.equal(transitions[0].to, NEW_ORIGIN);

    // The owner-attributed audit line carries the transfer's steps.
    const audits = await hub.db.collection("audit_events").find({});
    const repointEvents = audits.filter((row) => row.action === "address_repoint");
    assert.equal(repointEvents.length, 1);
    assert.equal(repointEvents[0].did, owner.did);
    const detail = repointEvents[0].detail as Json;
    assert.equal(detail.status, "complete");
    assert.equal((detail.transferId as string) ?? "", transferId);

    // Nothing identity-adjacent moved: DIDs, keys, registrations byte-equal.
    const after = await identityAdjacentSnapshot(hub);
    assert.deepEqual(after, before);
    // The owner's DID string is exactly what it was before — never a domain name.
    assert.ok((after.identities as Array<Json>).some((row) => row.did === owner.did));

    // The re-pin claim: a fresh did-doc-plane attestation against the
    // recorded transition, verified per the standing verifyHandoff contract
    // (the old issuer serves the same hub's did-doc keys during the move).
    const claim = await call(port, "/api/identity/migration/address-handoff/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ did: owner.did, oldIssuer: OLD_ORIGIN }),
    });
    assert.equal(claim.status, 201);
    const handoffToken = claim.body.handoffToken as string;
    assert.ok(handoffToken);
    const trust = new TrustService({ signing: null, authCodes: null, sessions: null, hubUrlFn: null });
    const transport = async (url: string | URL) => {
      const target = String(url).replace(OLD_ORIGIN, `http://127.0.0.1:${port}`);
      return fetch(target);
    };
    const verified = await trust.verifyHandoff(handoffToken, { oldIssuer: OLD_ORIGIN, transport });
    assert.equal((verified.payload.did as string) ?? "", owner.did);
    assert.equal((verified.payload.oldIssuer as string) ?? "", OLD_ORIGIN);
    assert.equal((verified.payload.newIssuer as string) ?? "", NEW_ORIGIN);

    // Claims fail closed against an unrecorded move.
    const foreign = await call(port, "/api/identity/migration/address-handoff/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ did: owner.did, oldIssuer: "https://elsewhere.example" }),
    });
    assert.equal(foreign.status, 409);
  } finally {
    hub.close();
  }
});

test("ac-1/ac-2: the hub-state record serves the address of record, issuer, instance identity, and the transfer", async () => {
  const hub = testHub();
  const port = await hub.port;
  try {
    const owner = await bootOwner(port);
    // Before any transfer: the record names the address of record, no
    // transfer, and nothing identity-bearing rides it.
    const before = await call(port, "/.well-known/porchlight-hub-state");
    assert.equal(before.status, 200);
    assert.equal(before.body.service, "porchlight-hub-state");
    assert.equal(before.body.hubUrl, OLD_ORIGIN);
    assert.equal(before.body.issuer, OLD_ORIGIN);
    assert.equal(before.body.instanceId, INSTANCE_ID);
    assert.equal(before.body.transfer, null);

    await call(port, "/api/social/console/address", {
      method: "POST",
      headers: owner.auth,
      body: JSON.stringify({ host: "new.porch.love" }),
    });

    const after = await call(port, "/.well-known/porchlight-hub-state");
    assert.equal(after.status, 200);
    assert.equal(after.body.hubUrl, NEW_ORIGIN, "the device-rekey record names the new address of record");
    assert.equal(after.body.issuer, NEW_ORIGIN);
    assert.equal((after.body.transfer as Json).to, NEW_ORIGIN);
    // Nothing identity-bearing rides the record — no DIDs, no keys.
    const bodyText = JSON.stringify(after.body);
    assert.doesNotMatch(bodyText, /did:porch:/);
  } finally {
    hub.close();
  }
});

test("ac-4: restart on the same address runs zero identity transfer work", async () => {
  const hub = testHub();
  const port = await hub.port;
  const owner = await bootOwner(port);
  // Transfer once, so the "nothing changes on an unchanged restart" claim
  // is exercised over an already-transferred hub as well.
  await call(port, "/api/social/console/address", {
    method: "POST",
    headers: owner.auth,
    body: JSON.stringify({ host: "new.porch.love" }),
  });
  hub.close();

  const before = {
    didDocuments: JSON.stringify(await hub.db.collection("did_documents").find({})),
    identities: JSON.stringify(await hub.db.collection("identities").find({})),
    transitions: JSON.stringify(await hub.db.collection("address_transitions").find({})),
    audits: JSON.stringify(await hub.db.collection("audit_events").find({})),
    lastTransfer: JSON.stringify((configs(hub.configDir) as { hub: { lastTransfer: Json } }).hub.lastTransfer),
  };

  // Restart: fresh server on the SAME store and config, unchanged address.
  const restartConfig = loadConfig(hub.configDir) as PorchlightConfig;
  const restartedHub = testHubRestarted(hub.db, restartConfig, hub.configDir, hub.homeRoot, hub.fetchImpl);
  try {
    const port2 = await restartedHub.port;
    const status = await call(port2, "/api/reauth/status", { headers: { "content-type": "application/json", "x-porchlight-ops-token": hub.opsToken } as Record<string, string> });
    assert.equal(status.status, 200);
    assert.equal((status.body.lastTransfer as Json).to, NEW_ORIGIN, "the transfer record survived the restart untouched");
    assert.deepEqual(status.body.residue, [], "no residue: nothing stale after the unchanged restart");

    const after = {
      didDocuments: JSON.stringify(await hub.db.collection("did_documents").find({})),
      identities: JSON.stringify(await hub.db.collection("identities").find({})),
      transitions: JSON.stringify(await hub.db.collection("address_transitions").find({})),
      audits: JSON.stringify(await hub.db.collection("audit_events").find({})),
      lastTransfer: JSON.stringify((configs(hub.configDir) as { hub: { lastTransfer: Json } }).hub.lastTransfer),
    };
    assert.deepEqual(after, before, "restart on the same address: records exactly as left");
  } finally {
    restartedHub.close();
  }
});

test("ac-5: a failing step stops the transfer honestly and names the remaining step", async () => {
  // Unit-level composition: the transfer's step machinery under a
  // did-service that throws (identity surface unreachable).
  const configDir = mkdtempSync(join(tmpdir(), "porchlight-transfer-partial-"));
  const config = mutableConfig();
  config.hub.tunnel.url = OLD_ORIGIN;
  saveConfig(configDir, config);
  const audits: Array<Json> = [];
  const now = () => new Date("2026-12-23T10:00:00.000Z");
  const service = new ReauthService({
    configDir,
    networks: {
      get: async () => ({ _id: "net_1", ownerDid: "did:porch:owner", hubUrl: OLD_ORIGIN }),
      recordHubUrl: async (url: string) => void url,
    },
    deviceService: { mintDeviceLink: async (options: { did: string }) => ({ grantId: "g1", token: "t1", expiresAt: "2030-01-01T00:00:00.000Z", targetDid: options.did, consumeUrl: "" }) },
    didService: {
      repointAllDocuments: async () => {
        throw new Error("did surface unreachable");
      },
      staleServiceEntries: async () => [],
    },
    addressTransfer: {
      recordTransition: async () => ({ recorded: true }),
    },
    audit: async (record: { action: string; did?: string | null; detail?: object }) => {
      audits.push({ action: record.action, did: record.did ?? null, detail: record.detail ?? {} });
      return {};
    },
    hubUrl: () => OLD_ORIGIN,
    now,
  });

  await assert.rejects(() => service.repoint({ newOrigin: NEW_ORIGIN, surface: "console", actorDid: "did:porch:owner" }), { code: "E_TRANSFER_PARTIAL" });

  const configAfter = configs(configDir) as { hub: { lastTransfer: Json } };
  const transfer = configAfter.hub.lastTransfer;
  assert.equal(transfer.status, "partial");
  assert.equal(transfer.remainingStep, "did_documents");
  assert.equal((transfer.to as string) ?? "", NEW_ORIGIN);
  const steps = transfer.steps as Array<Json>;
  assert.deepEqual(steps.map((step) => `${step.step}:${step.applied}`), ["config:true", "network:true", "did_documents:false"], "what applied stays applied, honestly recorded");
  // The audit carries the partial state (owner-surface read).
  const partial = audits.filter((row) => (row.detail as Json).status === "partial");
  assert.equal(partial.length, 1);
  assert.equal((partial[0].did as string) ?? "", "did:porch:owner");
  // The owner surface names the remaining step plainly.
  const status = await service.status();
  assert.equal(status.lastTransfer?.remainingStep, "did_documents");
  // A re-run that succeeds replaces the partial record.
  const serviceFixed = new ReauthService({
    configDir,
    networks: {
      get: async () => ({ _id: "net_1", ownerDid: "did:porch:owner", hubUrl: OLD_ORIGIN }),
      recordHubUrl: async (url: string) => void url,
    },
    deviceService: { mintDeviceLink: async (options: { did: string }) => ({ grantId: "g2", token: "t2", expiresAt: "2030-01-01T00:00:00.000Z", targetDid: options.did, consumeUrl: "" }) },
    didService: {
      repointAllDocuments: async ({ hubUrl }: { hubUrl: string }) => ({ repointed: 3, hubUrl }),
      staleServiceEntries: async () => [],
    },
    addressTransfer: {
      recordTransition: async () => ({ recorded: true }),
    },
    audit: async (record: { action: string; did?: string | null; detail?: object }) => {
      audits.push({ action: record.action, did: record.did ?? null, detail: record.detail ?? {} });
      return {};
    },
    hubUrl: () => OLD_ORIGIN,
    now,
  });
  const result = await serviceFixed.repoint({ newOrigin: NEW_ORIGIN, surface: "cli", actorDid: "did:porch:owner" });
  assert.equal(result.didDocumentsRepointed, 3);
  const complete = configs(configDir) as { hub: { lastTransfer: Json; lastRepoint: Json } };
  assert.equal(complete.hub.lastTransfer.status, "complete");
  assert.equal(complete.hub.lastTransfer.transferId, result.transferId);
  assert.ok(complete.hub.lastRepoint, "a completed transfer records the standing re-point");
});

/** A restarted hub with the same store/config dir (fresh runtime instance on the persisted state). */
function testHubRestarted(db: StoreLike, config: PorchlightConfig, configDir: string, homeRoot: string, fetchImpl: typeof fetch): TestHub {
  const bootstrap = new BootstrapService(db, config, configDir);
  const options: ServerOptions = {
    store: db,
    readiness: OK_PROBES,
    config,
    bootstrap,
    hubUrl: () => loadConfig(configDir)?.hub.tunnel.url ?? null,
    version: "9.9.9-test",
    homeRoot,
    verifyFetchImpl: fetchImpl,
  };
  const app = createServer(options);
  const { promise, resolve } = Promise.withResolvers<number>();
  const listener = app.listen(0, () => resolve((listener.address() as { port: number }).port));
  return {
    db,
    config,
    configDir,
    homeRoot,
    opsToken: (JSON.parse(readFileSync(join(homeRoot, "state", "ops-token.json"), "utf8")) as Json).token as string,
    close: () => {
      listener.closeIdleConnections();
      listener.close();
    },
    port: promise,
    fetchImpl,
  };
}
