// PORCH-216 stage 2 — deployed-hub shape: real daemons (mongo/redis binaries
// from `porchlight setup`), the real hub process the supervisor spawns
// (`porchlight start --foreground --no-tunnel`), real HTTP. The job_read
// tool rides NO new routes — its read family of record is the Jobs drawer's
// own GET verticals, and this file re-verifies every member-facing call of
// that family against the deployed hub (the Oct 12 verification contract):
//   GET /api/jobs             (the member-scoped list)
//   GET /api/jobs/:jobId      (the one job's full contract)
//   GET /api/jobs/:jobId/runs (the run history)
// each re-verified for method → path → auth: the member's own device-bound
// identity token reads; a tokenless call refuses 401; a cross-member
// reference resolves NOTHING (404, never another member's job); the list
// carries the engine's own projections (title, plain-language readback,
// status, nextRunAt). No new route was added anywhere.
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import { sign, generateKeyPairSync, createPrivateKey } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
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

test("job_read's GET vertical family, deployed-hub stage 2: method → path → auth for every read the tool rides", { skip: process.env.PORCHLIGHT_S2 === "1" ? false : "runs only with PORCHLIGHT_S2=1" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "porch216-s2-"));
  const keep = process.env.PORCHLIGHT_S2_KEEP === "1";
  let hub = null;
  try {
    console.log("stage-2 home:", home);
    const setup = await runStep("porchlight setup (real daemons downloaded)", execFileP(process.execPath, [BIN, "setup", "--home", home]));
    process.stdout.write(setup.stdout.split("\n").slice(-4).join("\n") + "\n");

    const seed = 10_000 + (process.pid % 20_000) * 3;
    const httpPort = 21_400 + (seed % 20_000);
    const mongoPort = 31_400 + (seed % 20_000);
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

    // The owner bootstraps, the member joins through the console link — the
    // same real member path every stage-2 file exercises.
    const ownerPair = generateKeyPairSync("ed25519");
    const created = await runStep("bootstrap account", (async () => {
      const res = await fetch(`${base}/api/identity/bootstrap/account`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: "dev_a", publicKeyJwk: jwkOf(ownerPair) } }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const ownerDid = created.account.did;
    const ownerIdentityToken = await runStep("owner identity session", openSession(base, ownerDid, "dev_a", ownerPair));
    const memberPair = generateKeyPairSync("ed25519");

    await runStep("network bootstrap", execFileP(process.execPath, [BIN, "bootstrap", "--home", home, "--network", "Family"]).then((r) => (process.stdout.write(r.stdout), r)));
    await rm(join(home, "state", "processes", "hub.json"), { force: true });
    const ownerToken = await runStep("owner membership session restored", (async () => {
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
        body: JSON.stringify({ code, firstName: "Ada", lastName: "Reads", device: { deviceId: "dev_ws_b", label: "Ada's phone", publicKeyJwk: jwkOf(memberPair) } }),
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      return body;
    })());
    const memberDid = joined.account.did;
    await runStep("member admits through the join link", (async () => {
      const session = await openSession(base, memberDid, "dev_ws_b", memberPair);
      const res = await fetch(`${base}/api/social/join/admit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          identityAccessToken: session,
          deviceId: "dev_ws_b",
          devicePublicKeyJwk: jwkOf(memberPair),
          signature: signNonce(memberPrivJwk, `porchlight-join:${code}`),
        }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const memberIdentityToken = await runStep("member identity session", openSession(base, memberDid, "dev_ws_b", memberPair));

    // The second member rides the same real join path (the cross-member
    // silence's other half).
    const otherPair = generateKeyPairSync("ed25519");
    const otherPrivJwk = otherPair.privateKey.export({ format: "jwk" });
    const otherInvite = await runStep("second console invite minted", (async () => {
      const res = await fetch(`${base}/api/social/console/invites`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ role: "member", maxUses: 1 }),
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      return body.invite;
    })());
    const otherCode = otherInvite.code ?? otherInvite.token;
    const otherJoined = await runStep("second member identity birth", (async () => {
      const res = await fetch(`${base}/api/bootstrap/join-member`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: otherCode, firstName: "June", lastName: "Elsewhere", device: { deviceId: "dev_ws_c", label: "June's phone", publicKeyJwk: jwkOf(otherPair) } }),
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      return body;
    })());
    const otherDid = otherJoined.account.did;
    await runStep("second member admits", (async () => {
      const session = await openSession(base, otherDid, "dev_ws_c", otherPair);
      const res = await fetch(`${base}/api/social/join/admit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: otherCode,
          identityAccessToken: session,
          deviceId: "dev_ws_c",
          devicePublicKeyJwk: jwkOf(otherPair),
          signature: signNonce(otherPrivJwk, `porchlight-join:${otherCode}`),
        }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const otherIdentityToken = await runStep("second member identity session", openSession(base, otherDid, "dev_ws_c", otherPair));

    const memberCall = async (path, method = "GET", payload = null, token = memberIdentityToken) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        ...(payload === null ? {} : { body: JSON.stringify(payload) }),
      });
      const text = await res.text();
      let body;
      try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
      return { status: res.status, body };
    };

    // Seed through the drawer's own create write (the read verticals need a
    // job of record; the create write is the drawer's, not a new route).
    const seeded = await runStep("POST /api/jobs (the read family's seed)", memberCall("/api/jobs", "POST", {
      title: "Drink water", instructions: "Remind Ada to drink water.",
      schedule: { class: "daily", time: "15:00" }, timezone: "America/Chicago", action: "agent-check",
    }));
    assert.ok([200, 201].includes(seeded.status), JSON.stringify(seeded.body));
    const jobId = seeded.body.job.jobId;
    assert.equal(seeded.body.job.title, "Drink water");
    assert.equal(seeded.body.job.schedule?.tz, "America/Chicago");

    // ── The read verticals of record (GET /api/jobs, /:jobId, /:jobId/runs) ──
    await runStep("GET /api/jobs (the member's list, the engine's projections)", (async () => {
      const list = await memberCall("/api/jobs");
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.deepEqual(list.body.jobs.map((job) => job.jobId), [jobId], "member-scoped exactly");
      const job = list.body.jobs[0];
      assert.equal(job.title, "Drink water", "the title rides the entry");
      assert.equal(job.scheduleReadback, "Daily at 3:00 PM", "the plain-language readback rides the entry");
      assert.equal(job.status, "active", "the status rides the entry");
      assert.ok(typeof job.nextRunAt === "string" && job.nextRunAt, "the next run rides the entry");
    })());

    await runStep("GET /api/jobs/:jobId (the full contract)", (async () => {
      const read = await memberCall(`/api/jobs/${jobId}`);
      assert.equal(read.status, 200, JSON.stringify(read.body));
      const job = read.body.job;
      assert.equal(job.jobId, jobId);
      assert.equal(job.title, "Drink water");
      assert.equal(job.instructions, "Remind Ada to drink water.", "the instructions ride the contract");
      assert.deepEqual(job.schedule?.spec, { class: "daily", time: "15:00" }, "the structured spec of record rides the contract");
      assert.equal(job.schedule?.tz, "America/Chicago");
      assert.equal(job.status, "active");
      assert.equal(job.origin?.via, "jobs-surface", "the provenance rides the contract");
      assert.ok("delivery" in job, "the delivery config rides the contract");
    })());

    await runStep("GET /api/jobs/:jobId/runs (the run history, honestly empty)", (async () => {
      const runs = await memberCall(`/api/jobs/${jobId}/runs`);
      assert.equal(runs.status, 200, JSON.stringify(runs.body));
      assert.equal(Array.isArray(runs.body.runs), true);
      assert.equal(runs.body.total, 0, "a job that never fired carries an empty, honest history");
    })());

    await runStep("GET /api/jobs (a tokenless call refuses 401 across the family)", (async () => {
      for (const path of ["/api/jobs", `/api/jobs/${jobId}`, `/api/jobs/${jobId}/runs`]) {
        const anon = await memberCall(path, "GET", null, null);
        assert.equal(anon.status, 401, `${path}: ${JSON.stringify(anon.body)}`);
        assert.equal(anon.body.code, "E_MUST_SIGN_IN", `${path}: the named signed-in refusal`);
      }
    })());

    await runStep("GET /api/jobs/:jobId (a cross-member reference resolves NOTHING)", (async () => {
      const foreignJob = await memberCall(`/api/jobs/${jobId}`, "GET", null, otherIdentityToken);
      assert.equal(foreignJob.status, 404, JSON.stringify(foreignJob.body));
      assert.equal(foreignJob.body.code, "E_JOB_NOT_FOUND", "never another member's job (a 404, not a 200)");
      const foreignRuns = await memberCall(`/api/jobs/${jobId}/runs`, "GET", null, otherIdentityToken);
      assert.equal(foreignRuns.status, 404, JSON.stringify(foreignRuns.body));
      const foreignList = await memberCall("/api/jobs", "GET", null, otherIdentityToken);
      assert.equal(foreignList.status, 200);
      assert.deepEqual(foreignList.body.jobs, [], "the other member's list carries none of the member's jobs");
    })());
  } catch (error) {
    if (hub && !keep) { hub.kill(); void rm(home, { recursive: true, force: true }).catch(() => {}); }
    throw error;
  }
});
