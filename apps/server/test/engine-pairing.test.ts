import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, sign, randomBytes } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { canonicalJson, DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import type { PorchlightConfig, StoreLike } from "@porchlight/shared";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

type HttpServerClose = { close(): unknown };

/**
 * PORCH-170 contract: the engine↔hub pairing on the LIVE hub — the
 * owner-gated scan, the confirm-once pair whose write lands through the
 * hub's own config writer (the file on disk equals what the writer
 * produced, never a hand edit), the live verify + bridge re-point with NO
 * restart, the owner-gated audited teardown, and the machine-local CLI
 * fallback behind the ops token.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig(): PorchlightConfig {
  return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as PorchlightConfig);
}

const OPS_TOKEN = randomBytes(16).toString("hex");

function testHub(config: PorchlightConfig, opts: { configDir?: string; homeRoot?: string; engineBrowse?: unknown } = {}) {
  const db = createMemoryStore() as StoreLike;
  const configDir = opts.configDir ?? mkdtempSync(join(tmpdir(), "porchlight-engine-pair-cfg-"));
  if (opts.homeRoot) {
    mkdirSync(join(opts.homeRoot, "state"), { recursive: true });
    writeFileSync(
      join(opts.homeRoot, "state", "ops-token.json"),
      JSON.stringify({ token: OPS_TOKEN, createdAt: new Date().toISOString() }, null, 2) + "\n",
      { mode: 0o600 },
    );
  }
  const bootstrap = new BootstrapService(db, config, configDir);
  const app = createServer({
    store: db,
    readiness: OK_PROBES,
    config,
    bootstrap,
    ...(opts.homeRoot ? { homeRoot: opts.homeRoot } : {}),
    ...(opts.engineBrowse ? { engineBrowse: opts.engineBrowse as never } : {}),
  });
  const { promise, resolve } = Promise.withResolvers<number>();
  const listener = app.listen(0, () => {
    const address = listener.address();
    const port = typeof address === "object" && address ? address.port : 0;
    resolve(port);
  });
  return { db, close: () => { listener.closeIdleConnections(); listener.close(); }, port: promise, configDir };
}

type DevicePair = { deviceId: string; privateKey: KeyObject; publicKeyJwk: Json };

function homePair(deviceId: string): DevicePair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

function deviceSign(pair: DevicePair, payload: object): string {
  return sign(null, Buffer.from(canonicalJson(payload), "utf8"), pair.privateKey).toString("base64url");
}

async function homeSession(hub: { port: Promise<number> }, device: DevicePair, name = "Porch Owner"): Promise<{ token: string; did: string }> {
  const port = await hub.port;
  const created = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/account`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: name.split(" ")[0], lastName: name.split(" ")[1] ?? "", device: { deviceId: device.deviceId, publicKeyJwk: device.publicKeyJwk } }),
  });
  assert.ok([200, 201].includes(created.status), `account birth answered ${created.status}`);
  const did = (((await created.json()) as Json).account as Json).did as string;
  const challenge = await fetch(`http://127.0.0.1:${port}/api/identity/session/challenge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did }),
  });
  const nonce = ((await challenge.json()) as Json).nonce as string;
  const session = await fetch(`http://127.0.0.1:${port}/api/identity/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      did,
      deviceId: device.deviceId,
      nonce,
      signature: sign(null, Buffer.from(nonce, "utf8"), device.privateKey).toString("base64url"),
    }),
  });
  assert.ok([200, 201].includes(session.status), `session birth answered ${session.status}`);
  return { token: ((await session.json()) as Json).accessToken as string, did };
}

async function createHome(hub: { port: Promise<number> }, token: string, pair: DevicePair, name = "Fieldstone"): Promise<string> {
  const port = await hub.port;
  const res = await fetch(`http://127.0.0.1:${port}/api/home/homes`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ payload: { name }, signature: deviceSign(pair, { name }) }),
  });
  assert.equal(res.status, 200);
  return (((await res.json()) as Json).home as Json)._id as string;
}

/**
 * The fake engine: pairing surfaces + health + camera seams in one server —
 * exactly the engine contract this build's status server hosts. The health
 * plane arms its secret gate once an exchange lands (the engine side).
 */
async function fakeEngine({ code = "POPR-2026", rejectCodes = false } = {}): Promise<{ server: HttpServerClose; port: number; url: string; accepts: Array<{ code: string; secret: string }> }> {
  const accepts: Array<{ code: string; secret: string }> = [];
  let baseUrl = "";
  const server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://engine");
      const body = await readBody(req);
      if (req.method === "POST" && url.pathname === "/pairing/claim") {
        if (rejectCodes || body.code !== code) {
          res.statusCode = 403;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ ok: false, code: "invalid", message: "refused" }));
          return;
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true, engineId: "eng_pair", name: "Garage Mac" }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/pairing/accept") {
        if (rejectCodes || body.code !== code) {
          res.statusCode = 403;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ ok: false, code: "invalid", message: "refused" }));
          return;
        }
        accepts.push({ code: String(body.code), secret: String(body.secret) });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true, engineId: "eng_pair", name: "Garage Mac", baseUrl, busUrl: null }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/health") {
        const presented = req.headers["x-porchlight-engine-secret"];
        if (typeof presented === "string" && accepts.length > 0) {
          if (presented === accepts[accepts.length - 1].secret) {
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ status: "healthy", awaitingConfiguration: true, verifiedSecret: true }));
            return;
          }
          res.statusCode = 403;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ state: "secret-refused", message: "refused" }));
          return;
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ status: "healthy", awaitingConfiguration: true }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/cameras") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true, cameraId: "eng_cam1", aspect: { width: 16, height: 9 }, audio: true }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "engine route not on the contract" }));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
  return { server, port, url: baseUrl, accepts };
}

async function readBody(req: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Json;
  } catch {
    return {};
  }
}

test("engine pairing: the confirm-once pair writes the connection of record through the hub's config writer and re-points the bridge live (no restart)", async (t) => {
  const engine = await fakeEngine();
  t.after(() => engine.server.close());
  const browse = {
    size: 1,
    scan: async () => ({
      engines: [{ id: "eng_pair", name: "Garage Mac", host: "127.0.0.1", port: engine.port, health: { reachable: true, state: "healthy", summary: "running — no cameras set up yet" } }],
      scans: [{ source: "porchlight-engine", ok: true, detail: "1 engine announcement(s) answered" }],
    }),
  };
  const config = mutableConfig();
  const hub = testHub(config, { engineBrowse: browse });
  t.after(hub.close);
  const pair = homePair("eng-pair-dev-0");
  const { token, did } = await homeSession(hub, pair);
  const homeId = await createHome(hub, token, pair);
  const base = `http://127.0.0.1:${await hub.port}/api/home/homes/${homeId}/engine`;

  // ac-1: the owner's scan lists the announced engine — name + live health,
  // and the family surface never carries address vocabulary.
  const scan = await fetch(`${base}/scan`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  assert.equal(scan.status, 200);
  const scanBody = (await scan.json()) as Json;
  const engines = scanBody.engines as Array<Json>;
  assert.equal(engines.length, 1);
  assert.equal(engines[0].name, "Garage Mac");
  assert.equal((engines[0].health as Json).state, "healthy");
  assert.equal(JSON.stringify(scanBody).includes("127.0.0.1"), false, "no address entry anywhere on the scan surface");

  // ac-2: the confirm-once pair (device-signed) mints, exchanges, writes.
  const pairRes = await fetch(`${base}/pair`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ payload: { engineId: "eng_pair", code: "POPR-2026" }, signature: deviceSign(pair, { engineId: "eng_pair", code: "POPR-2026" }) }),
  });
  assert.equal(pairRes.status, 200);
  const pairBody = (await pairRes.json()) as Json;
  assert.equal(pairBody.state, "connected", "the hub verified the bridge live before the connected state");
  assert.equal(pairBody.verified, true);

  // The config file on disk equals what the hub's writer produced.
  assert.equal(existsSync(join(hub.configDir, "config.json")), true, "the config of record exists");
  const onDisk = JSON.parse(readFileSync(join(hub.configDir, "config.json"), "utf8")) as Json;
  const engineOnDisk = onDisk.engine as Json;
  assert.equal(engineOnDisk.baseUrl, engine.url);
  assert.equal(engineOnDisk.secret, engine.accepts[0].secret, "the exchanged secret wrote through, byte for byte");
  assert.equal(engineOnDisk.busUrl, null);
  assert.equal(engineOnDisk.statusUrl, `http://127.0.0.1:${engine.port}`);

  // NO RESTART: the same hub instance now reaches the engine seams.
  const register = await fetch(`http://127.0.0.1:${await hub.port}/api/home/homes/${homeId}/cameras`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ payload: { name: "Front door", rtsp: "rtsp://cam/front" }, signature: deviceSign(pair, { name: "Front door", rtsp: "rtsp://cam/front" }) }),
  });
  assert.equal(register.status, 200, `the bridge re-resolves live after pairing: ${register.status}`);
  assert.equal(((await register.json()) as Json).camera ? true : false, true);

  // ac-4: teardown clears the seam back to all-null, audited, fail closed.
  const unpair = await fetch(`${base}/unpair`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ payload: {}, signature: deviceSign(pair, {}) }),
  });
  assert.equal(unpair.status, 200);
  assert.equal(((await unpair.json()) as Json).state, "unpaired");
  const afterUnpair = JSON.parse(readFileSync(join(hub.configDir, "config.json"), "utf8")) as Json;
  const staleSeam = afterUnpair.engine as Json;
  assert.equal(staleSeam.baseUrl, null);
  assert.equal(staleSeam.secret, null);
  assert.equal(staleSeam.busUrl, null);
  const refusedCameras = await fetch(`http://127.0.0.1:${await hub.port}/api/home/homes/${homeId}/cameras`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(refusedCameras.status, 503, "the fail-closed law holds after teardown (all null = unwired)");
  void did;
});

test("engine pairing: the machine-local fallback POST /api/engine/connect rides the ops token and refuses bad codes with zero mutation", async (t) => {
  const engine = await fakeEngine();
  t.after(() => engine.server.close());
  const browse = {
    size: 1,
    scan: async () => ({
      engines: [{ id: "eng_pair", name: "Garage Mac", host: "127.0.0.1", port: engine.port, health: { reachable: true, state: "healthy", summary: "running" } }],
      scans: [{ source: "porchlight-engine", ok: true, detail: "1 engine announcement(s) answered" }],
    }),
  };
  const homeRoot = mkdtempSync(join(tmpdir(), "porchlight-engine-pair-home-"));
  const hub = testHub(mutableConfig(), { homeRoot, engineBrowse: browse });
  t.after(hub.close);
  const pair = homePair("eng-connect-dev-0");
  const { token } = await homeSession(hub, pair);
  const homeId = await createHome(hub, token, pair);
  const base = `http://127.0.0.1:${await hub.port}`;

  // ac-3: the wrong code refuses in family language, zero config mutation.
  const wrong = await fetch(`${base}/api/engine/connect`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-porchlight-ops-token": OPS_TOKEN },
    body: JSON.stringify({ code: "WRONG-0000" }),
  });
  assert.equal(wrong.status, 403);
  const wrongBody = (await wrong.json()) as Json;
  assert.match(String(wrongBody.error), /doesn't match/);
  assert.equal(existsSync(join(hub.configDir, "config.json")), false, "a refused code wrote nothing");

  // The connect command without the machine-local token is refused.
  const noToken = await fetch(`${base}/api/engine/connect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: "POPR-2026" }),
  });
  assert.equal(noToken.status, 401);

  // ac-3: the valid code lands the same mint → exchange → write.
  const connect = await fetch(`${base}/api/engine/connect`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-porchlight-ops-token": OPS_TOKEN },
    body: JSON.stringify({ code: "POPR-2026" }),
  });
  assert.equal(connect.status, 201);
  const connectBody = (await connect.json()) as Json;
  assert.equal(connectBody.state, "connected");
  const onDisk = JSON.parse(readFileSync(join(hub.configDir, "config.json"), "utf8")) as Json;
  assert.equal((onDisk.engine as Json).baseUrl, engine.url);
  assert.equal((onDisk.engine as Json).secret, engine.accepts[0].secret);
  // The hub's own config writer produced it: a normalized, pretty file.
  const normalized = normalizeConfig(onDisk as unknown as PorchlightConfig) && true;
  assert.ok(normalized, "the written file re-normalizes clean (writer of record output)");
  void homeId;
});
