// PORCH-207 stage 2 — deployed-hub shape: real daemons (mongo/redis binaries
// from `porchlight setup`), real hub process (the built apps/server boot the
// supervisor spawns), real inference provider path (a local Ollama-class
// /api/chat stand-in the hub's own provider machinery drives end to end),
// real HTTP, and the production web-push sender carrying real VAPID +
// RFC 8291 ciphertext to a local TLS capture relay — the vendor-relay
// stand-in. The route families this task changes, re-verified per the Oct 12
// verification contract before user-testing:
//   GET/PUT /api/social/push/settings    (the agent-message row: defaults-map
//                                         default-ON read, governed OFF write,
//                                         full-row-replace reset to default)
//   POST /api/social/push/subscriptions  (the walked enable → registration)
//   POST /api/agent/endpoints + profiles + assignments (the admin vertical the
//                                         settled turn rides)
//   POST /api/agent/me/agent             (the member's agent entity)
//   socket conversation:send             (a settled agent reply with the member
//                                         AWAY — the ac-1 row: the production
//                                         sender lands one agentMessage push
//                                         on the capture relay; the composed
//                                         plaintext rides sessionId and names
//                                         the agent)
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import https from "node:https";
import { io as ioClient } from "socket.io-client";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/porchlight.mjs", import.meta.url));

function runStep(name, promise) {
  return promise.then(
    (value) => { console.log(`✓ ${name}`); return value; },
    (error) => { console.error(`✗ ${name}`); console.error(error && (error.message ?? error)); throw error; });
}

const execFileP = (file, args, opts) => new Promise((resolve, reject) =>
  execFile(file, args, { maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr }))));

async function waitHealthy(base, timeoutMs = 90_000) {
  const startedAt = Date.now();
  for (;;) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`hub not healthy: ${base}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return res.json();
    } catch { /* retry */ }
    await new Promise((wait) => setTimeout(wait, 500));
  }
}

const signNonce = (priv, msg) => sign(null, Buffer.from(msg, "utf8"), createPrivateKey({ key: priv, format: "jwk" })).toString("base64url");
const jwkOf = (pair) => pair.publicKey.export({ format: "jwk" });

async function openSession(base, did, deviceId, pair) {
  const ch = await (await fetch(`${base}/api/identity/session/challenge`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ did }) })).json();
  const res = await fetch(`${base}/api/identity/session`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ did, deviceId, nonce: ch.nonce, signature: signNonce(pair.privateKey.export({ format: "jwk" }), ch.nonce) }),
  });
  const body = await res.json();
  assert.ok([200, 201].includes(res.status), JSON.stringify(body));
  return body.accessToken;
}

/** A device-held Web Push keypair: the client half of RFC 8291 (real ECDH). */
function pushClientKeys() {
  const client = createECDH("prime256v1");
  client.generateKeys();
  return { client, p256dh: client.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

/** Decrypt a captured aes128gcm record with the device's private half. */
function decryptRecord(client, p256dh, auth, body) {
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const senderPub = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const hkdfExpand = (prk, info, length) => {
    const blocks = [];
    let t = Buffer.alloc(0);
    let counter = 1;
    while (Buffer.concat(blocks).length < length) {
      t = createHmac("sha256", prk).update(Buffer.concat([t, info, Uint8Array.of(counter)])).digest();
      blocks.push(t);
      counter += 1;
    }
    return Buffer.concat(blocks).subarray(0, length);
  };
  const ek = createHmac("sha256", Buffer.from(auth, "base64url")).update(client.computeSecret(senderPub)).digest();
  const secret = hkdfExpand(ek, Buffer.concat([Buffer.from("WebPush: info\0"), Buffer.from(p256dh, "base64url"), senderPub]), 32);
  const prk = createHmac("sha256", salt).update(secret).digest();
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0"), 12);
  const decipher = createDecipheriv("aes-128-gcm", cek, Buffer.from(nonce));
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  let end = padded.length - 1;
  while (padded[end] === 0 && end > 0) end -= 1;
  assert.equal(padded[end], 2, "the aes128gcm padding delimiter");
  return JSON.parse(Buffer.from(padded.subarray(0, end)).toString("utf8"));
}

/** The vendor-relay stand-in over real TLS: per-path response classes. */
function tlsRelay() {
  const captured = [];
  const handler = (req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      captured.push({ endpoint: req.url, body: Buffer.concat(chunks) });
      res.writeHead(201, { location: "https://web.push.apple.com/" });
      res.end();
    });
  };
  return { captured, handler };
}

/** The Ollama-class stand-in: the real deployed-hub provider machinery drives
 * this end to end (GET /api/tags enumerates; POST /api/chat streams NDJSON). */
function ollamaStub() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString("utf8") });
      if (req.method === "GET" && req.url.startsWith("/api/tags")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "stub-glm:latest" }] }));
        return;
      }
      if (req.method === "POST" && req.url.startsWith("/api/chat")) {
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const lines = [
          JSON.stringify({ model: "stub-glm:latest", message: { content: "Hello from your agent" }, done: false }),
          JSON.stringify({ model: "stub-glm:latest", message: { content: " — the porch light is on." }, done: true }),
        ];
        res.end(lines.join("\n") + "\n");
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });
  });
  return {
    calls,
    server,
    start: () => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server))),
    stop: () => {
      // The hub's keep-alive sockets would hold server.close forever; the
      // explicit release is the test's own teardown, not the subject.
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/** The hub's structured push lines, as the supervisor pipes them into logs/hub.log. */
const kindsOf = (logText) =>
  logText
    .split("\n")
    .filter((line) => line.includes('"kind":"push"'))
    .map((line) => JSON.parse(line.slice(line.indexOf("{"))));

test("agent-message device notifications, deployed-hub stage 2: the agent-message settings family and the settled agent reply's row", {
  skip: process.env.PORCHLIGHT_S2 === "1" ? false : "runs only with PORCHLIGHT_S2=1",
  timeout: 900_000,
}, async () => {
  const home = await mkdtemp(join(tmpdir(), "porch207-s2-"));
  let hub = null;
  let relay = null;
  let stub = null;
  try {
    console.log("stage-2 home:", home);
    await runStep("porchlight setup (real daemons)", execFileP(process.execPath, [BIN, "setup", "--home", home]));

    // The vendor-relay stand-in: self-signed TLS so the hub's real sender
    // (web-push, https-only) ships its exact ciphertext to the capture.
    const relayDir = join(home, "relay");
    await mkdir(relayDir, { recursive: true });
    const keyPath = join(relayDir, "key.pem");
    const certPath = join(relayDir, "cert.pem");
    await runStep("relay cert", execFileP("/usr/bin/openssl", [
      "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-keyout", keyPath, "-out", certPath, "-days", "2", "-nodes",
      "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
    ]));
    const [key, cert] = await Promise.all([readFile(keyPath, "utf8"), readFile(certPath, "utf8")]);
    const { captured, handler } = tlsRelay();
    relay = https.createServer({ key, cert }, handler);
    await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve));
    const relayBase = `https://127.0.0.1:${relay.address().port}`;
    const okEndpoint = `${relayBase}/push/ok`;

    // The Ollama-class stand-in the hub's REAL provider machinery calls.
    stub = ollamaStub();
    await runStep("ollama-class stub up", stub.start());
    const stubBase = `http://127.0.0.1:${stub.server.address().port}`;

    const seed = 12_000 + (process.pid % 20_000) * 3;
    const httpPort = 22_000 + (seed % 20_000);
    await execFileP(process.execPath, ["-e", `
      const { loadConfig, saveConfig } = await import("@porchlight/shared");
      const config = loadConfig(${JSON.stringify(home)});
      config.daemons.mongoPort = ${32_000 + (seed % 20_000)};
      config.daemons.redisPort = ${32_000 + (seed % 20_000) + 1};
      config.hub.httpPort = ${httpPort};
      saveConfig(${JSON.stringify(home)}, config);
    `], { cwd: process.cwd() });
    const base = `http://127.0.0.1:${httpPort}`;

    // The relay cert is machine-local test material, trusted by this hub
    // boot only through the node CA env — the production sender path itself
    // (web-push over https) runs unmodified.
    hub = spawn(process.execPath, [BIN, "start", "--foreground", "--no-tunnel", "--home", home], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: certPath },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const health = await runStep("hub healthy (mongo ok, redis ok)", waitHealthy(base));
    assert.equal(health.deps?.mongo, "ok");
    assert.equal(health.deps?.redis, "ok");

    // Owner bootstrap, network, member join — the real surfaces (as the
    // push stage-2 pass rides them).
    const ownerPair = generateKeyPairSync("ed25519");
    const created = await runStep("bootstrap account", (async () => {
      const res = await fetch(`${base}/api/identity/bootstrap/account`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: "dev_a", publicKeyJwk: jwkOf(ownerPair) } }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const ownerDid = created.account.did;
    const ownerIdentityToken = await runStep("owner identity session", openSession(base, ownerDid, "dev_a", ownerPair));

    await runStep("bootstrap network", execFileP(process.execPath, [BIN, "bootstrap", "--home", home, "--network", "Family"]).then((r) => process.stdout.write(r.stdout)));
    await rm(join(home, "state", "processes", "hub.json"), { force: true });
    const ownerToken = await runStep("owner membership session", (async () => {
      const res = await fetch(`${base}/api/social/session/restore`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ identityAccessToken: ownerIdentityToken, deviceId: "dev_a" }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body.sessions[0].accessToken;
    })());

    const invite = await runStep("console join link minted", (async () => {
      const res = await fetch(`${base}/api/social/console/invites`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ role: "member", maxUses: 1 }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body.invite;
    })());
    const code = invite.code ?? invite.token;
    const memberPair = generateKeyPairSync("ed25519");
    const memberPrivJwk = memberPair.privateKey.export({ format: "jwk" });
    const member = await runStep("member identity birth at the join link", (async () => {
      const res = await fetch(`${base}/api/bootstrap/join-member`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, firstName: "Linda", lastName: "Brown", device: { deviceId: "dev_b", label: "Linda's phone", publicKeyJwk: jwkOf(memberPair) } }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const memberDid = member.account.did;
    const memberIdentity = await runStep("member identity session", openSession(base, memberDid, "dev_b", memberPair));
    const admit = await runStep("member admits through the join link", (async () => {
      const res = await fetch(`${base}/api/social/join/admit`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          identityAccessToken: memberIdentity,
          deviceId: "dev_b",
          devicePublicKeyJwk: jwkOf(memberPair),
          signature: signNonce(memberPrivJwk, `porchlight-join:${code}`),
        }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const memberToken = admit.accessToken;

    const social = `${base}/api/social`;
    const socialCall = async (path, token, body, method = "POST") => {
      const res = await fetch(`${social}${path}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const agentCall = async (path, token, body, method = "POST") => {
      const res = await fetch(`${base}/api/agent${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: body === null ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
      return { status: res.status, body: parsed };
    };

    // ---- PORCH-207: the admin vertical the settled turn rides ----------
    const endpoint = await runStep("admin discloses the Ollama-class endpoint", (async () => {
      const res = await agentCall("/endpoints", ownerIdentityToken, {
        providerClass: "local-server",
        serviceAddress: stubBase,
        serviceIdentity: "Porchlight stage-2 stub",
        source: "manual",
      });
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
      const row = (res.body.endpoint ?? res.body);
      assert.equal(row.probe?.status, "alive", JSON.stringify(row.probe));
      return row;
    })());
    const profile = await runStep("admin defines the profile", (async () => {
      const res = await agentCall("/profiles", ownerIdentityToken, {
        name: "Family GLM", providerClass: "local-server", modelId: "stub-glm:latest", endpointRef: endpoint._id,
      });
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
      return (res.body.profile ?? res.body);
    })());
    const assignment = await runStep("admin assigns the household-member type", agentCall("/assignments", ownerIdentityToken, { target: { agentType: "household-member" }, profileId: profile._id }));
    assert.ok([200, 201].includes(assignment.status), JSON.stringify(assignment.body));

    await runStep("member names their agent", (async () => {
      const res = await agentCall("/me/agent", memberIdentity, { name: "Rosie" });
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
    })());

    // ---- PORCH-207: the agent-message settings family -------------------
    await runStep("the agent-message row reads default-on in the defaults map", (async () => {
      const res = await socialCall("/push/settings", memberToken, null, "GET");
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
      assert.equal(res.body.settings.events.agentMessage, true, "the shipped default ON, read over the deployed hub");
    })());
    const putOff = await runStep("the member's explicit OFF persists", socialCall("/push/settings", memberToken, { enabled: true, events: { agentMessage: false } }, "PUT"));
    assert.ok([200, 201].includes(putOff.status), JSON.stringify(putOff.body));
    const readOff = await socialCall("/push/settings", memberToken, null, "GET");
    assert.equal(readOff.body.settings.events.agentMessage, false, "the governed row writes");
    // Full-row-replace: a PUT omitting the key resets it to the default.
    const putNoKey = await runStep("a full-row PUT omitting the key", socialCall("/push/settings", memberToken, { enabled: true, events: { reply: true } }, "PUT"));
    assert.ok([200, 201].includes(putNoKey.status), JSON.stringify(putNoKey.body));
    const readReset = await socialCall("/push/settings", memberToken, null, "GET");
    assert.equal(readReset.body.settings.events.agentMessage, true, "the omitted key resolved the shipped ON default (the PORCH-108 pattern)");

    // The walked enable → registration (the opt-in law).
    await runStep("Linda PUT settings enabled:true", socialCall("/push/settings", memberToken, { enabled: true }, "PUT"));
    const lindaKeys = pushClientKeys();
    const regLinda = await runStep("Linda registers (relay /ok)", socialCall("/push/subscriptions", memberToken, { endpoint: okEndpoint, keys: { p256dh: lindaKeys.p256dh, auth: lindaKeys.auth } }));
    assert.ok([200, 201].includes(regLinda.status), JSON.stringify(regLinda.body));

    // ---- PORCH-207: the settled agent reply's row — the member AWAY -----
    // The member's socket carries the send WITHOUT a conversation:subscribe:
    // no live channel — the active-view guard disarms, the emission fires.
    const socket = ioClient(`http://127.0.0.1:${httpPort}`, { transports: ["websocket"] });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("socket never connected")), 10_000);
      socket.on("connect", () => { clearTimeout(timer); resolve(); });
    });
    const sendAck = await new Promise((resolve) => {
      socket.emit("conversation:send", { token: memberIdentity, text: "What about the porch lights?" }, (ack) => resolve(ack));
    });
    assert.equal(sendAck?.ok, true, `the send acked: ${JSON.stringify(sendAck)}`);

    // The bounded wait for the settled emission's outcome line (never a
    // fixed sleep as the assertion — the loop IS the wait).
    let okLine = null;
    const logPath = join(home, "logs", "hub.log");
    const deadline = Date.now() + 90_000;
    for (;;) {
      let logText = "";
      try { logText = await readFile(logPath, "utf8"); } catch { /* the file may not exist yet */ }
      const lines = kindsOf(logText);
      okLine = lines.find((l) => l.event === "push.send.ok" && l.identityId === memberDid);
      if (okLine || Date.now() > deadline) break;
      await new Promise((wait) => setTimeout(wait, 500));
    }
    assert.ok(okLine, "the agent-message send landed at the production sender (push.send.ok in hub.log)");

    const captures = captured.filter((c) => c.endpoint === "/push/ok");
    assert.equal(captures.length, 1, "exactly one real push rode the settled reply");
    const plaintext = decryptRecord(lindaKeys.client, lindaKeys.p256dh, lindaKeys.auth, captures[0].body);
    assert.equal(plaintext.type, "agentMessage");
    // PORCH-207's copy: the platform-voiced line names the agent; the agent's
    // own words ride the excerpt slot beneath.
    assert.equal(plaintext.title, "Family");
    assert.equal(plaintext.body, "Your agent Rosie has a new message\nHello from your agent — the porch light is on.", JSON.stringify(plaintext));
    // The tap target of record rides the composed envelope: the conversation
    // holding the message (ac-5).
    assert.equal(typeof plaintext.sessionId, "string");
    assert.ok(plaintext.sessionId.length > 0, "the composed envelope carries the holding conversation's session reference");
    socket.disconnect();
  } finally {
    relay?.close();
    await stub?.stop();
    if (hub) {
      hub.kill("SIGTERM");
      await new Promise((resolve) => hub.once("exit", resolve));
      await new Promise((resolve) => execFile("pkill", ["-f", home], () => resolve()));
    }
    if (process.env.PORCHLIGHT_S2_KEEP !== "1") await rm(home, { recursive: true, force: true });
  }
});
