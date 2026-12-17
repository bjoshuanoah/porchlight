// PORCH-242 stage 2 — deployed-hub shape: real daemons (mongo/redis binaries
// from `porchlight setup`), real hub process (the built apps/server boot the
// supervisor spawns), real HTTP + real socket. The channel destination route
// family this task changes, re-verified per the Oct 12 verification contract
// before user-testing:
//   POST /api/jobs                        (the drawer's Post-to-channel save:
//                                         a destination no family supports
//                                         refuses with the reason named; the
//                                         resolved `conversation:<sessionId>`
//                                         ref saves)
//   GET  /api/agent/me/conversations      (the picker's conversation family)
//   WS   jobs:subscribe → jobs-event      (jobs.run.fired / jobs.run.delivered
//                                         fan out to the member)
//   GET  /api/agent/me/conversations/:id/entries (the delivered post appears
//                                         in that conversation's transcript,
//                                         automation-attributed — never a
//                                         human member's post, never the
//                                         agent's own voice)
//   GET  /api/jobs/:jobId/runs            (the run record's honest channel
//                                         delivery row)
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import { createPrivateKey, sign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { io as ioClient } from "socket.io-client";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/porchlight.mjs", import.meta.url));

function runStep(name, promise) {
  return promise.then(
    (value) => { console.log(`✓ ${name}`); return value; },
    (error) => { console.error(`✗ ${name}`); console.error(error && (error.message ?? error)); throw error });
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
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did, deviceId, nonce: ch.nonce, signature: signNonce(pair.privateKey.export({ format: "jwk" }), ch.nonce) }),
  });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  return body.accessToken;
}

/** A device-bound socket with one family subscribed. The ack's `did` IS the
 * verified member — the drawer's routing key of record. */
function subscribeFamily(base, port, token, family, ackKey) {
  const done = Promise.withResolvers();
  const socket = ioClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
  const timer = setTimeout(() => done.reject(new Error(`${family}:subscribe never acked`)), 10_000);
  socket.on("connect", () => {
    socket.emit(`${family}:subscribe`, { token }, (ack) => {
      clearTimeout(timer);
      if (ack?.ok && ack[ackKey]) done.resolve({ socket, did: ack[ackKey] });
      else done.reject(new Error(`${family}:subscribe refused: ${JSON.stringify(ack)}`));
    });
  });
  socket.on("connect_error", (error) => { clearTimeout(timer); done.reject(error); });
  return done.promise;
}

/** The next envelope event on a subscribed socket. The timeout guard is a
 * failure bound, never a fixed wait. */
function nextEnvelope(socket, event, timeoutMs = 90_000) {
  const done = Promise.withResolvers();
  const timer = setTimeout(() => done.reject(new Error(`no ${event} arrived`)), timeoutMs);
  socket.once(event, (envelope) => {
    clearTimeout(timer);
    done.resolve(envelope);
  });
  return done.promise;
}

/** Reads envelopes until one matches the predicate (each read carries its
 * own failure bound — never a fixed wait). */
async function waitForEnvelope(socket, predicate, label) {
  for (;;) {
    const env = await nextEnvelope(socket, "jobs-event");
    if (predicate(env)) return env;
    console.log(`· envelope while waiting for ${label}: ${env.type} ${JSON.stringify(env.jobId ?? null)}`);
  }
}

function futureWallClock(seconds, tz = "America/Chicago") {
  // The one-time spec's at carries the WALL CLOCK in the job's own zone,
  // never an absolute ISO — aligned to the next whole minute at least
  // `seconds` ahead so the engine's future check passes and the fire lands
  // within the envelope wait.
  const target = Date.now() + seconds * 1000;
  const onMinute = new Date(target - (target % 60_000));
  const wall = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(onMinute);
  return wall.replace(", ", "T");
}

test("agent jobs channel destinations, deployed-hub stage 2: a conversation destination delivers into that conversation", { skip: process.env.PORCHLIGHT_S2 === "1" ? false : "runs only with PORCHLIGHT_S2=1" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "porch242-s2-"));
  const keep = process.env.PORCHLIGHT_S2_KEEP === "1";
  let hub = null;
  try {
    console.log("stage-2 home:", home);
    const setup = await runStep("porchlight setup (real daemons downloaded)", execFileP(process.execPath, [BIN, "setup", "--home", home]));
    process.stdout.write(setup.stdout.split("\n").slice(-4).join("\n") + "\n");

    const seed = 10_000 + (process.pid % 20_000) * 3;
    const httpPort = 22_400 + (seed % 20_000);
    const mongoPort = 32_400 + (seed % 20_000);
    await execFileP(process.execPath, ["-e", `
      const { loadConfig, saveConfig } = await import("@porchlight/shared");
      const config = loadConfig(${JSON.stringify(home)});
      config.daemons.mongoPort = ${mongoPort};
      config.daemons.redisPort = ${mongoPort + 1};
      config.hub.httpPort = ${httpPort};
      saveConfig(${JSON.stringify(home)}, config);
    `], { cwd: process.cwd() });
    const base = `http://127.0.0.1:${httpPort}`;

    hub = spawn(process.execPath, [BIN, "start", "--foreground", "--no-tunnel", "--home", home], { stdio: ["ignore", "pipe", "pipe"] });
    hub.stdout.on("data", (c) => process.env.PORCHLIGHT_S2_VERBOSE && process.stdout.write(`[hub] ${c}`));
    hub.stderr.on("data", (c) => process.stdout.write(`[hub:err] ${c}`));
    const health = await runStep("hub healthy (mongo ok, redis ok)", waitHealthy(base));
    assert.equal(health.deps?.mongo, "ok");
    assert.equal(health.deps?.redis, "ok");
    t.after(() => {
      if (keep) return;
      hub?.kill();
      void rm(home, { recursive: true, force: true }).catch(() => {});
    });

    // The owner's real identity + membership session, then the network.
    const ownerPair = generateKeyPairSync("ed25519");
    const created = await runStep("bootstrap account", (async () => {
      const res = await fetch(`${base}/api/identity/bootstrap/account`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: "dev_242o", publicKeyJwk: jwkOf(ownerPair) } }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const ownerDid = created.account.did;
    const ownerIdentityToken = await runStep("owner identity session", openSession(base, ownerDid, "dev_242o", ownerPair));

    await runStep("network bootstrap", execFileP(process.execPath, [BIN, "bootstrap", "--home", home, "--network", "Family"]).then((r) => (process.stdout.write(r.stdout), r)));
    await rm(join(home, "state", "processes", "hub.json"), { force: true });
    await runStep("owner membership session restored", (async () => {
      const res = await fetch(`${base}/api/social/session/restore`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ identityAccessToken: ownerIdentityToken, deviceId: "dev_242o" }),
      });
      assert.ok([200, 201].includes(res.status), await res.text());
    })());

    // The member joins through the real surfaces (the drawer's member rides
    // this path, never a seeded row).
    const memberPair = generateKeyPairSync("ed25519");
    const invite = await runStep("console join link minted", (async () => {
      const ownerToken = (await (await fetch(`${base}/api/social/session/restore`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ identityAccessToken: ownerIdentityToken, deviceId: "dev_242o" }),
      })).json()).sessions[0].accessToken;
      const res = await fetch(`${base}/api/social/console/invites`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ role: "member", maxUses: 1 }),
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      return body.invite;
    })());
    const code = invite.code ?? invite.token;
    assert.ok(code, JSON.stringify(invite));
    const memberPrivJwk = memberPair.privateKey.export({ format: "jwk" });
    const joined = await runStep("member identity birth at the join link", (async () => {
      const res = await fetch(`${base}/api/bootstrap/join-member`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, firstName: "Ada", lastName: "Jobs", device: { deviceId: "dev_242b", label: "Ada's phone", publicKeyJwk: jwkOf(memberPair) } }),
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      return body;
    })());
    const memberDid = joined.account.did;
    await runStep("member admits through the join link", (async () => {
      const session = await openSession(base, memberDid, "dev_242b", memberPair);
      const res = await fetch(`${base}/api/social/join/admit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          identityAccessToken: session,
          deviceId: "dev_242b",
          devicePublicKeyJwk: jwkOf(memberPair),
          signature: signNonce(memberPrivJwk, `porchlight-join:${code}`),
        }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const memberIdentityToken = await runStep("member identity session", openSession(base, memberDid, "dev_242b", memberPair));

    const memberCall = async (path, method = "GET", payload = null) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${memberIdentityToken}` },
        ...(payload === null ? {} : { body: JSON.stringify(payload) }),
      });
      const text = await res.text();
      let body;
      try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
      return { status: res.status, body };
    };

    // The member's agent + their conversation of record (the delivery law
    // writes into the member's own conversations; the picker enumerates
    // them from this same read).
    await runStep("GET /api/agent/me/agent + POST (the member's agent)", (async () => {
      const res = await memberCall("/api/agent/me/agent", "POST", { name: "Rosie" });
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
      return res;
    })());
    const conversations = await runStep("GET /api/agent/me/conversations (the picker's family)", (async () => {
      const read = await memberCall("/api/agent/me/conversations");
      assert.equal(read.status, 200, JSON.stringify(read.body));
      assert.ok((read.body.conversations ?? []).length >= 1, JSON.stringify(read.body));
      return read.body.conversations;
    })());
    const sessionId = conversations[0].id;

    // ── The destination-refusal face (the defect of record) ─────────
    await runStep("POST /api/jobs (a destination no family supports refuses with the reason named)", (async () => {
      const refused = await memberCall("/api/jobs", "POST", {
        title: "Unsupported destination", instructions: "never delivered",
        action: "agent-check", schedule: { class: "once", at: futureWallClock(70) }, timezone: "America/Chicago",
        delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: "chat:somewhere" } },
      });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.match(String(refused.body.error), /not one this hub can deliver/i, JSON.stringify(refused.body));
    })());

    // ── The conversation destination saves under its resolved ref ───
    const createdJob = await runStep("POST /api/jobs (the conversation destination saves)", memberCall("/api/jobs", "POST", {
      title: "Transcript post",
      instructions: "Post the run's result into my conversation.",
      action: "agent-check", schedule: { class: "once", at: futureWallClock(70) }, timezone: "America/Chicago",
      delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: true, destination: `conversation:${sessionId}` } },
    }));
    assert.ok([200, 201].includes(createdJob.status), JSON.stringify(createdJob.body));
    const jobId = createdJob.body.job.jobId;
    assert.equal(createdJob.body.job.delivery?.channel?.destination, `conversation:${sessionId}`, JSON.stringify(createdJob.body.job.delivery));

    // ── The socket family: the member's channel carries the envelopes ──
    const mine = await runStep("jobs:subscribe (the member's verified channel)", subscribeFamily(base, httpPort, memberIdentityToken, "jobs", "did"));
    t.after(() => mine.socket.close());

    const firedEnvelope = await runStep("the fire's live envelope (jobs.run.fired — the deployed hub's own scheduler)", (async () => {
      const pending = waitForEnvelope(mine.socket, (env) => env.type === "jobs.run.fired" && env.jobId === jobId, "jobs.run.fired");
      const read = await memberCall("/api/jobs");
      const job = (read.body.jobs ?? []).find((row) => row.jobId === jobId);
      assert.ok(job?.nextRunAt, JSON.stringify(read.body.jobs));
      assert.equal(job.nextRunAt, createdJob.body.job.nextRunAt, "the stored next run never re-anchors");
      return pending;
    })());
    assert.equal(firedEnvelope.jobId, jobId);

    const deliveredEnvelope = await runStep("the delivery's live envelope (jobs.run.delivered)", waitForEnvelope(mine.socket, (env) => env.type === "jobs.run.delivered" && env.jobId === jobId, "jobs.run.delivered"));
    const envelopeRows = deliveredEnvelope.deliveryResults ?? [];
    assert.ok(Array.isArray(envelopeRows), JSON.stringify(deliveredEnvelope));

    // ── The transcript face: the delivered post, automation-attributed ──
    await runStep("GET /api/agent/me/conversations/:id/entries (the delivered post in the conversation's transcript)", (async () => {
      const page = await memberCall(`/api/agent/me/conversations/${encodeURIComponent(sessionId)}/entries`);
      assert.equal(page.status, 200, JSON.stringify(page.body));
      const rows = (page.body.entries ?? []).filter((entry) => entry.automationAttribution?.ref === jobId);
      assert.ok(rows.length >= 1, `the delivered post landed: ${JSON.stringify((page.body.entries ?? []).at(-1))}`);
      assert.equal(rows.at(-1).role, "agent", JSON.stringify(rows.at(-1)));
      assert.deepEqual(rows.at(-1).automationAttribution, { source: "jobs-engine", ref: jobId }, JSON.stringify(rows.at(-1)));
      return rows;
    })());

    // ── The run record's honest channel row ─────────────────────────
    await runStep("GET /api/jobs/:jobId/runs (the channel delivery row of record)", (async () => {
      const runs = await memberCall(`/api/jobs/${encodeURIComponent(jobId)}/runs`);
      assert.equal(runs.status, 200, JSON.stringify(runs.body));
      const run = (runs.body.runs ?? [])[0];
      assert.ok(run, JSON.stringify(runs.body));
      const channelRow = (run.deliveryResults ?? []).find((row) => row.kind === "channel");
      assert.ok(channelRow, JSON.stringify(run));
      assert.equal(channelRow.status, "delivered", JSON.stringify(channelRow));
      assert.equal(channelRow.destination, `conversation:${sessionId}`, JSON.stringify(channelRow));
      return channelRow;
    })());

    console.log("Jobs channel destinations stage-2 checklist complete: refusal face, conversation save, delivered transcript post, honest run record.");
  } catch (error) {
    console.error(error);
    if (!keep) {
      hub?.kill();
      void rm(home, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  }
});
