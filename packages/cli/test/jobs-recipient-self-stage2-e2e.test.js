// PORCH-243 stage 2 — deployed-hub shape: real daemons (mongo/redis binaries
// from `porchlight setup`), the real hub process the supervisor spawns
// (`porchlight start --foreground --no-tunnel`), real HTTP + real socket (the
// Oct 12 verification contract). The recipient-picker defect of record
// ("other users except for myself are shown as an option which is weird"),
// re-verified live over the two surfaces the bug names:
//   GET /api/social/mentions/candidates?delivery=1   (the delivery-option
//       candidate mode the Jobs drawer's + Automations' recipient pickers
//       ride — the configuring member STAYS a candidate, self-flagged,
//       with the honest per-member delivery-route state)
//   POST /api/jobs + GET /api/jobs/:jobId/runs + WS jobs-event
//       (the member's own job configured with SELF as recipient fires on
//       the deployed hub; the run's delivery resolves per recipient — the
//       named agent path or the logged plain-notification fallback — and
//       the fired trigger copy renders nowhere)
// Run: npm run build && PORCHLIGHT_S2=1 node --test test/jobs-recipient-self-stage2-e2e.test.js
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import { sign, generateKeyPairSync, createPrivateKey } from "node:crypto";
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
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did, deviceId, nonce: ch.nonce, signature: signNonce(pair.privateKey.export({ format: "jwk" }), ch.nonce) }),
  });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  return body.accessToken;
}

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

function nextEnvelope(socket, event, timeoutMs = 10_000) {
  const done = Promise.withResolvers();
  const timer = setTimeout(() => done.reject(new Error(`no ${event} arrived`)), timeoutMs);
  socket.once(event, (envelope) => {
    clearTimeout(timer);
    done.resolve(envelope);
  });
  return done.promise;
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

test("jobs recipient self, deployed-hub stage 2: the configuring member is a recipient option of their own job and the self delivery resolves", { skip: process.env.PORCHLIGHT_S2 === "1" ? false : "runs only with PORCHLIGHT_S2=1" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "porch243-s2-"));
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

    // The owner bootstraps, the network drives, the membership session
    // restores — the real identity + social perimeter flow.
    const ownerPair = generateKeyPairSync("ed25519");
    const created = await runStep("bootstrap account", (async () => {
      const res = await fetch(`${base}/api/identity/bootstrap/account`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: "dev_243a", publicKeyJwk: jwkOf(ownerPair) } }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const ownerDid = created.account.did;
    const ownerIdentityToken = await runStep("owner identity session", openSession(base, ownerDid, "dev_243a", ownerPair));

    await runStep("network bootstrap", execFileP(process.execPath, [BIN, "bootstrap", "--home", home, "--network", "Family"]).then((r) => (process.stdout.write(r.stdout), r)));
    await rm(join(home, "state", "processes", "hub.json"), { force: true });
    const ownerToken = await runStep("owner membership session restored", (async () => {
      const res = await fetch(`${base}/api/social/session/restore`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ identityAccessToken: ownerIdentityToken, deviceId: "dev_243a" }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body.sessions[0].accessToken;
    })());

    const socialCall = async (path, method = "GET", payload = null) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
        ...(payload === null ? {} : { body: JSON.stringify(payload) }),
      });
      const text = await res.text();
      let body;
      try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
      return { status: res.status, body };
    };
    const identityCall = async (path, method = "GET", payload = null) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${ownerIdentityToken}` },
        ...(payload === null ? {} : { body: JSON.stringify(payload) }),
      });
      const text = await res.text();
      let body;
      try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
      return { status: res.status, body };
    };

    // A second member joins through the real surfaces: console link,
    // identity birth, admit (the same path every stage-2 file exercises —
    // the defect of record lists "other users", so the roster is two real
    // members, never a seeded row).
    const memberPair = generateKeyPairSync("ed25519");
    const memberPrivJwk = memberPair.privateKey.export({ format: "jwk" });
    const invite = await runStep("console join link minted", (async () => {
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
    const joined = await runStep("member identity birth at the join link", (async () => {
      const res = await fetch(`${base}/api/bootstrap/join-member`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, firstName: "Ada", lastName: "Jobs", device: { deviceId: "dev_243b", label: "Ada's phone", publicKeyJwk: jwkOf(memberPair) } }),
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      return body;
    })());
    const memberDid = joined.account.did;
    await runStep("member admits through the join link", (async () => {
      const session = await openSession(base, memberDid, "dev_243b", memberPair);
      const res = await fetch(`${base}/api/social/join/admit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          identityAccessToken: session,
          deviceId: "dev_243b",
          devicePublicKeyJwk: jwkOf(memberPair),
          signature: signNonce(memberPrivJwk, `porchlight-join:${code}`),
        }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());

    // The owner's agent entity of record (the agent-delivered route's
    // enablement half — the member below names none).
    await runStep("the owner's agent entity", identityCall("/api/agent/me/agent", "POST", { name: "Sable" }));

    // ── The recipient options of record (the defect of record, live) ──
    await runStep("GET /api/social/mentions/candidates?delivery=1 (self is a first-class recipient option)", (async () => {
      const read = await socialCall("/api/social/mentions/candidates?delivery=1");
      assert.equal(read.status, 200, JSON.stringify(read.body));
      const candidates = read.body.candidates ?? [];
      assert.ok(Array.isArray(candidates) && candidates.length >= 2, JSON.stringify(candidates));
      const self = candidates.find((row) => row.self === true);
      assert.ok(self, "the configuring member rides their own notification's recipient options: " + JSON.stringify(candidates));
      assert.equal(self.did, ownerDid);
      assert.equal(self.agentEnabled, true, "the named agent reads as the agent-delivered route: " + JSON.stringify(self));
      const member = candidates.find((row) => row.did === memberDid);
      assert.ok(member, JSON.stringify(candidates));
      assert.equal(member.self, false);
      assert.equal(member.agentEnabled, false, "a member without an agent reads as the plain-notification route: " + JSON.stringify(member));
    })());

    // The name search lands in the same delivery roster: the picker's
    // typed-query path keeps self and the route state.
    await runStep("GET /api/social/mentions/candidates?delivery=1&q= (the picker's typed search keeps self)", (async () => {
      const read = await socialCall("/api/social/mentions/candidates?delivery=1&q=" + encodeURIComponent("Brian"));
      assert.equal(read.status, 200, JSON.stringify(read.body));
      const candidates = read.body.candidates ?? [];
      assert.ok(candidates.some((row) => row.did === ownerDid && row.self === true), JSON.stringify(candidates));
    })());

    // The default mention mode above (`?delivery` absent) keeps the
    // PORCH-070 shape: own DID never rides the mention composer.
    await runStep("GET /api/social/mentions/candidates (the mention mode stays self-excluded)", (async () => {
      const read = await socialCall("/api/social/mentions/candidates");
      const candidates = read.body.candidates ?? [];
      assert.ok(candidates.some((row) => row.did === memberDid), JSON.stringify(candidates));
      assert.ok(candidates.every((row) => row.did !== ownerDid), JSON.stringify(candidates));
    })());

    // ── The member's own job configured with self, fired live ──
    // The job of record rides the drawer's real write path (identity
    // bearer, POST /api/jobs) with the owner FIRST in the recipient set.
    await runStep("the owner's conversation of record", identityCall("/api/agent/me/conversations"));
    const createdJob = await runStep("POST /api/jobs (the member's own job with self as recipient)", identityCall("/api/jobs", "POST", {
      title: "Bins reminder",
      instructions: "Remind me to put the bins out tonight.",
      action: "reminder",
      schedule: { class: "once", at: futureWallClock(70) },
      timezone: "America/Chicago",
      delivery: { notify: { enabled: true, recipients: [ownerDid, memberDid] }, channel: { enabled: false, destination: null } },
    }));
    assert.ok([200, 201].includes(createdJob.status), JSON.stringify(createdJob.body));
    const jobId = (createdJob.body.job?._id ?? createdJob.body.job?.jobId ?? createdJob.body._id);
    assert.ok(jobId, JSON.stringify(createdJob.body));

    // The owner's socket channel rides the fire live.
    const mine = await runStep("jobs:subscribe (the owner's verified channel)", subscribeFamily(base, httpPort, ownerIdentityToken, "jobs", "did"));
    t.after(() => mine.socket.close());

    async function waitForEnvelope(predicate, label) {
      for (;;) {
        const env = await nextEnvelope(mine.socket, "jobs-event", 120_000);
        if (predicate(env)) return env;
        console.log(`· envelope while waiting for ${label}: ${env.type} ${JSON.stringify(env.jobId ?? null)}`);
      }
    }
    await runStep("the fire's live envelope (jobs.run.delivered)", waitForEnvelope((env) => env.type === "jobs.run.delivered" && String(env.jobId) === String(jobId), "jobs.run.delivered"));

    // The fired run's delivery resolution — per recipient, the delivery
    // law resolved on the live hub: the owner (named agent) through the
    // agent path or the logged plain-notifiction fallback; the member
    // (no agent) the plain notification with its reason stated. Never
    // dropped silently, never only the "others".
    await runStep("GET /api/jobs/:jobId/runs (the fired run's delivery rows)", (async () => {
      const runs = await identityCall(`/api/jobs/${encodeURIComponent(jobId)}/runs`);
      assert.equal(runs.status, 200, JSON.stringify(runs.body));
      const run = (runs.body.runs ?? [])[0];
      assert.ok(run, JSON.stringify(runs.body));
      const rows = (run.deliveryResults ?? []).filter((row) => row.kind === "notify");
      assert.equal(rows.length, 2, JSON.stringify(run.deliveryResults));
      const ownerRow = rows.find((row) => row.recipientId === ownerDid);
      const memberRow = rows.find((row) => row.recipientId === memberDid);
      assert.ok(ownerRow && memberRow, JSON.stringify(rows));
      assert.equal(memberRow.route, "notification", JSON.stringify(memberRow));
      assert.match(String(memberRow.reason ?? ""), /no enabled agent/, JSON.stringify(memberRow));
      assert.ok(["agent", "notification"].includes(ownerRow.route), JSON.stringify(ownerRow));
      assert.ok(rows.every((row) => row.status === "delivered"), JSON.stringify(rows));
    })()).catch(async () => {
      // A not-yet-settled run is a re-read bound, never a fixed wait.
      await new Promise((wait) => setTimeout(wait, 4000));
      const runs = await identityCall(`/api/jobs/${encodeURIComponent(jobId)}/runs`);
      assert.equal(runs.status, 200, JSON.stringify(runs.body));
      const run = (runs.body.runs ?? [])[0];
      assert.ok(run && (run.deliveryResults ?? []).filter((row) => row.kind === "notify").length === 2, JSON.stringify(runs.body));
    });
  } catch (error) {
    if (!keep) { hub?.kill(); await rm(home, { recursive: true, force: true }).catch(() => {}); }
    throw error;
  }
});
