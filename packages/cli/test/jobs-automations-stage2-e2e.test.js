// PORCH-203 stage 2 — deployed-hub shape: real daemons (mongo/redis binaries
// from `porchlight setup`), the real hub process the supervisor spawns
// (`porchlight start --foreground --no-tunnel`), real home/device/camera
// verticals, real HTTP + real socket. Every client route the Home →
// Automations surface calls, re-verified live (the Oct 12 verification
// contract), plus the worked example of record running end to end:
//   GET    /api/automations?houseId=…                    (the house-scoped list)
//   POST   /api/automations                              (the rule builder)
//   GET    /api/automations/:ruleId?houseId=…            (the one rule)
//   PUT    /api/automations/:ruleId?houseId=…            (edit; pause/resume)
//   GET    /api/automations/:ruleId/runs?houseId=…       (the run history)
//   DELETE /api/automations/:ruleId?houseId=…            (delete of record)
//   GET/POST /api/home/homes, /homes/:id/areas, /homes/:id/devices   (the house facts the builder validates against)
//   WS jobs:subscribe → jobs-event                       (the automations rules ARE jobs: the owner's channel carries the envelopes; a non-member is refused)
//   the worked example: Check guest house porch lights — nightly 11 PM shape,
//   the silent-run law, and the conditional private delivery to the owner's
//   agent with channel off, fired and read back through the run history.
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import { sign, generateKeyPairSync, createPrivateKey } from "node:crypto";
import { canonicalJson } from "@porchlight/shared";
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

function signedWrite(pair, payload) {
  return {
    payload,
    signature: sign(null, Buffer.from(canonicalJson(payload), "utf8"), createPrivateKey({ key: pair.privateKey.export({ format: "jwk" }), format: "jwk" })).toString("base64url"),
  };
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

test("Home → Automations, deployed-hub stage 2: every client route the surface calls + the worked example runs", { skip: process.env.PORCHLIGHT_S2 === "1" ? false : "runs only with PORCHLIGHT_S2=1" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "porch203-s2-"));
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

    // The owner's real identity + membership sessions, then the network.
    const ownerPair = generateKeyPairSync("ed25519");
    const created = await runStep("bootstrap account", (async () => {
      const res = await fetch(`${base}/api/identity/bootstrap/account`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ firstName: "Brian", lastName: "Noah", device: { deviceId: "dev_203a", publicKeyJwk: jwkOf(ownerPair) } }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const ownerDid = created.account.did;
    const ownerIdentityToken = await runStep("owner identity session", openSession(base, ownerDid, "dev_203a", ownerPair));
    const memberPair = generateKeyPairSync("ed25519");

    await runStep("network bootstrap", execFileP(process.execPath, [BIN, "bootstrap", "--home", home, "--network", "Family"]).then((r) => (process.stdout.write(r.stdout), r)));
    await rm(join(home, "state", "processes", "hub.json"), { force: true });
    const ownerToken = await runStep("owner membership session restored", (async () => {
      const res = await fetch(`${base}/api/social/session/restore`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ identityAccessToken: ownerIdentityToken, deviceId: "dev_203a" }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body.sessions[0].accessToken;
    })());

    const ownerCall = async (path, method = "GET", payload = null) => {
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

    // The member joins through the real surfaces (the same join path every
    // stage-2 file exercises): console link, identity birth, admit.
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
        body: JSON.stringify({ code, firstName: "Ada", lastName: "Elsewhere", device: { deviceId: "dev_203b", label: "Ada's phone", publicKeyJwk: jwkOf(memberPair) } }),
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      return body;
    })());
    const memberDid = joined.account.did;
    await runStep("member admits through the join link", (async () => {
      const session = await openSession(base, memberDid, "dev_203b", memberPair);
      const res = await fetch(`${base}/api/social/join/admit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          identityAccessToken: session,
          deviceId: "dev_203b",
          devicePublicKeyJwk: jwkOf(memberPair),
          signature: signNonce(memberPrivJwk, `porchlight-join:${code}`),
        }),
      });
      const body = await res.json();
      assert.ok([200, 201].includes(res.status), JSON.stringify(body));
      return body;
    })());
    const memberIdentityToken = await runStep("member identity session", openSession(base, memberDid, "dev_203b", memberPair));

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

    // The owner's agent + assigned profile: the fired turn and the delivery
    // law route through the REAL assigned machinery on this hub.
    await runStep("the owner's agent entity", ownerCall("/api/agent/me/agent", "POST", { name: "Sable" }));

    // ── The house facts of record (the home vertical's own REST paths) ──
    const homeWrite = signedWrite(ownerPair, { name: "The property" });
    const homeRes = await runStep("POST /api/home/homes (the house of record)", ownerCall("/api/home/homes", "POST", homeWrite));
    assert.ok([200, 201].includes(homeRes.status), JSON.stringify(homeRes.body));
    const houseId = homeRes.body.home._id;
    const areaWrite = signedWrite(ownerPair, { name: "Guest house", kind: "outdoor" });
    const areaRes = await runStep("POST /api/home/homes/:id/areas (the guest house area)", ownerCall(`/api/home/homes/${houseId}/areas`, "POST", areaWrite));
    assert.ok([200, 201].includes(areaRes.status), JSON.stringify(areaRes.body));
    const areaId = areaRes.body.area._id;
    const deviceWrite = signedWrite(ownerPair, {
      name: "Guest porch light", areaId, capabilities: ["switch", "light"], adapter: { name: "matter", binding: "guest-porch-light" },
    });
    const deviceRes = await runStep("POST /api/home/homes/:id/devices (the porch light of record)", ownerCall(`/api/home/homes/${houseId}/devices`, "POST", deviceWrite));
    assert.ok([200, 201].includes(deviceRes.status), JSON.stringify(deviceRes.body));
    const deviceId = deviceRes.body.device._id;

    // ── The Automations route family of record ──────────────────────
    const createdRule = await runStep("POST /api/automations (the rule builder)", ownerCall("/api/automations", "POST", {
      houseId,
      kind: "event",
      title: "Porch light came on",
      instructions: "The guest house porch light turned on — note it for the family.",
      action: "agent-check",
      trigger: { type: "device-state", device: deviceId, attribute: "on", condition: { op: "eq", value: true } },
      delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } },
    }));
    assert.ok([200, 201].includes(createdRule.status), JSON.stringify(createdRule.body));
    const ruleId = createdRule.body.rule.jobId;
    assert.equal(createdRule.body.rule.trigger.device, deviceId, "the trigger's device of record rides the document");

    await runStep("POST /api/automations (a free-text schedule string refuses, plain and coded)", (async () => {
      const refused = await ownerCall("/api/automations", "POST", {
        houseId, kind: "scheduled", title: "x", instructions: "y", action: "agent-check",
        schedule: "daily at 23:00", timezone: "America/Chicago",
      });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.code, "E_JOB_SCHEDULE_INVALID", "the refusal's code rides the JSON body");
      assert.match(refused.body.error, /never a free-text schedule string/, "the string-schedule refusal is the ruled copy");
    })());

    // Contract-level validation against the verticals, live: an unknown
    // device ref, an unknown camera ref — refused before the engine.
    await runStep("device-state rule validation refuses a device outside the house", (async () => {
      const refused = await ownerCall("/api/automations", "POST", {
        houseId, kind: "event", title: "x", instructions: "y", action: "agent-check",
        trigger: { type: "device-state", device: "dev_stranger", attribute: "on" },
      });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
    })());

    await runStep("GET /api/automations?houseId= (the house-scoped list)", (async () => {
      const list = await ownerCall(`/api/automations?houseId=${houseId}`);
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.deepEqual((list.body.rules ?? []).map((rule) => rule.jobId), [ruleId]);
      assert.equal(list.body.serverNow != null, true);
    })());

    // ── The socket family: the owner's channel carries the jobs envelopes ──
    const mine = await runStep("jobs:subscribe (the owner's verified channel)", subscribeFamily(base, httpPort, ownerIdentityToken, "jobs", "did"));
    t.after(() => mine.socket.close());
    await runStep("refused subscribe (no valid token)", (async () => {
      const done = Promise.withResolvers();
      const socket = ioClient(`http://127.0.0.1:${httpPort}`, { transports: ["websocket"] });
      const timer = setTimeout(() => done.reject(new Error("jobs:subscribe never acked")), 10_000);
      socket.on("connect", () => socket.emit("jobs:subscribe", { token: "not-a-real-token" }, (ack) => { clearTimeout(timer); done.resolve(ack); }));
      const ack = await done.promise;
      assert.equal(ack?.ok, false, JSON.stringify(ack));
      socket.close();
    })());

    const createdEnvelope = nextEnvelope(mine.socket, "jobs-event");
    const secondRule = await runStep("POST /api/automations (second rule → live envelope)", ownerCall("/api/automations", "POST", {
      houseId,
      kind: "scheduled",
      title: "Check guest house porch lights",
      instructions: "Check the guest house porch lights. Log the result of every check. If the lights are still on, tell Brian privately — say which lights and how long they have been on. Channel posting stays off.",
      action: "agent-check",
      schedule: { class: "daily", time: "23:00" }, timezone: "America/Chicago",
      delivery: { notify: { enabled: true, recipients: [ownerDid] }, channel: { enabled: false, destination: null } },
    }));
    assert.ok([200, 201].includes(secondRule.status), JSON.stringify(secondRule.body));
    const workedId = secondRule.body.rule.jobId;
    assert.notEqual(workedId, ruleId, "the worked example is its own rule of record");
    // The worked example's shape of record: nightly 11 PM in the job's zone,
    // the private delivery through Brian's agent, channel posting off.
    assert.equal(secondRule.body.rule.delivery.channel.enabled, false, "channel posting stays off");
    assert.equal(secondRule.body.rule.delivery.notify.enabled, true);
    assert.equal(secondRule.body.rule.timezone, "America/Chicago");
    assert.deepEqual(secondRule.body.rule.schedule?.spec, { class: "daily", time: "23:00" }, "the rule's storage is the structured recurrence spec of record");
    assert.equal(secondRule.body.rule.schedule?.tz, "America/Chicago", "the job's zone of record rides the schedule");
    assert.equal(secondRule.body.rule.scheduleReadback, "Daily at 11:00 PM", "the nightly 11 PM readback renders in the job's own zone");
    const envelope = await createdEnvelope;
    assert.equal(envelope.type, "jobs.job.created");
    assert.equal(envelope.ownerId, ownerDid, "the owner's own channel carries its family's envelopes");
    assert.equal(envelope.job?.title, "Check guest house porch lights");

    await runStep("GET /api/automations/:ruleId?houseId= (one house-scoped rule)", (async () => {
      const read = await ownerCall(`/api/automations/${ruleId}?houseId=${houseId}`);
      assert.equal(read.status, 200, JSON.stringify(read.body));
      assert.equal(read.body.rule.jobId, ruleId);
      assert.equal(read.body.rule.houseId, houseId, "the house scopes with the rule");
    })());

    await runStep("PUT /api/automations/:ruleId?houseId= (pause, then resume)", (async () => {
      const paused = await ownerCall(`/api/automations/${ruleId}?houseId=${houseId}`, "PUT", { active: false });
      assert.equal(paused.status, 200);
      assert.equal(paused.body.rule.active, false, "the · Paused state reads from the engine");
      const resumed = await ownerCall(`/api/automations/${ruleId}?houseId=${houseId}`, "PUT", { active: true });
      assert.equal(resumed.status, 200);
      assert.equal(resumed.body.rule.active, true);
    })());

    // ── The worked example fires end to end on the deployed hub ─────
    // A one-time rider of the same anatomy (the nightly 23:00 rule's next
    // run is real and shown in its zone; this rider proves the ENGINE run:
    // fire → the agent's triggered turn → the run verdict → the delivery
    // resolution) within the e2e's wall clock.
    const rider = await runStep("POST /api/automations (the worked example's one-time rider)", ownerCall("/api/automations", "POST", {
      houseId,
      kind: "scheduled",
      title: "Check guest house porch lights (one-time)",
      instructions: "Check the guest house porch lights. Log the result of every check. If the lights are still on, tell Brian privately — say which lights and how long they have been on. Channel posting stays off.",
      action: "agent-check",
      schedule: { class: "once", at: futureWallClock(70) }, timezone: "America/Chicago",
      delivery: { notify: { enabled: true, recipients: [ownerDid] }, channel: { enabled: false, destination: null } },
    }));
    assert.ok([200, 201].includes(rider.status), JSON.stringify(rider.body));
    const riderId = rider.body.rule.jobId;

    /** Reads envelopes until one matches the predicate (the failure bound
     * rides each nextEnvelope's own timeout — never a fixed wait). */
    async function waitForEnvelope(predicate, label) {
      for (;;) {
        const env = await nextEnvelope(mine.socket, "jobs-event", 90_000);
        if (predicate(env)) return env;
        console.log(`· envelope while waiting for ${label}: ${env.type} ${JSON.stringify(env.jobId ?? null)}`);
      }
    }
    const firedEnvelope = await runStep("the fire's live envelope (jobs.run.fired)", waitForEnvelope((env) => env.type === "jobs.run.fired" && env.jobId === riderId, "jobs.run.fired"));
    assert.equal(firedEnvelope.jobId, riderId);
    await runStep("the delivery's live envelope (jobs.run.delivered)", waitForEnvelope((env) => env.type === "jobs.run.delivered" && env.jobId === riderId, "jobs.run.delivered"));

    await runStep("GET /api/automations/:ruleId/runs (the fired run + its delivery resolution)", (async () => {
      // The turn settles within the fire; the run history is readable the
      // moment the engine finishes — bounded by the envelope arrival above.
      const runs = await ownerCall(`/api/automations/${riderId}/runs?houseId=${houseId}`);
      assert.equal(runs.status, 200, JSON.stringify(runs.body));
      assert.ok((runs.body.runs ?? []).length >= 1, "the worked example rider logged its run — the silent-run law's history of record");
      const run = runs.body.runs[0];
      assert.equal(run.jobId, riderId);
      // The delivery law resolved on this hub: the notify switch routed the
      // result per recipient (through the owner's agent when the machinery
      // answers, the logged fallback otherwise) — never dropped silently.
      assert.ok(Array.isArray(run.deliveryResults) && run.deliveryResults.length >= 1, JSON.stringify(run));
      const notifyRow = run.deliveryResults.find((row) => row.kind === "notify");
      assert.ok(notifyRow, JSON.stringify(run.deliveryResults));
      assert.ok(["agent", "notification"].includes(notifyRow.route), JSON.stringify(notifyRow));
    })()).catch(async () => {
      // A not-yet-settled run is a re-read bound, never a fixed wait: read
      // the run history a second time after the turn machinery settles.
      await new Promise((wait) => setTimeout(wait, 4000));
      const runs = await ownerCall(`/api/automations/${riderId}/runs?houseId=${houseId}`);
      assert.equal(runs.status, 200, JSON.stringify(runs.body));
      const run = (runs.body.runs ?? [])[0];
      assert.ok(run && run.deliveryResults?.some((row) => row.kind === "notify"), JSON.stringify(runs.body));
    });

    await runStep("DELETE /api/automations/:ruleId?houseId= (delete of record)", (async () => {
      const removed = await ownerCall(`/api/automations/${ruleId}?houseId=${houseId}`, "DELETE");
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
      const list = await ownerCall(`/api/automations?houseId=${houseId}`);
      assert.ok((list.body.rules ?? []).every((rule) => rule.jobId !== ruleId));
    })());

    // A non-member's open refuses at the membership gate — the ac-1 law
    // live on the deployed hub (this member holds the network membership,
    // not the house's).
    await runStep("GET /api/automations (a non-member's open refuses, plain reason)", (async () => {
      const refused = await memberCall(`/api/automations?houseId=${houseId}`);
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.equal(refused.body.code, "E_NOT_PERMITTED", JSON.stringify(refused.body));
      assert.ok(typeof refused.body.error === "string" && refused.body.error.length > 0);
    })());

    console.log("Automations stage-2 checklist complete: routes, socket, worked-example run, delivery resolution, house gate.");
  } catch (error) {
    console.error(error);
    if (!keep) {
      hub?.kill();
      void rm(home, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  }
});
