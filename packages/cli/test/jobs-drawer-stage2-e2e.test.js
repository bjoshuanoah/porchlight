// PORCH-202 stage 2 — deployed-hub shape: real daemons (mongo/redis binaries
// from `porchlight setup`), real hub process (the built apps/server boot the
// supervisor spawns), real workspace storage, real HTTP + real socket. Every
// client route the agent Jobs drawer and the workspace panel call, exercised
// end to end (the Oct 12 verification contract):
//   GET    /api/jobs                                     (the drawer's list)
//   POST   /api/jobs                                     (the New-job affordance)
//   PUT    /api/jobs/:jobId                              (edit title/instructions/schedule; pause/resume)
//   GET    /api/jobs/:jobId/runs                         (the run history)
//   DELETE /api/jobs/:jobId                              (delete of record)
//   WS jobs:subscribe → jobs-event                       (jobs.job.created / run envelopes fan out to the owner only)
//   WS workspace:subscribe → workspace-event             (one change envelope per jailed write/delete)
//   GET    /api/agent/me/workspace/mirror                (the workspace panel's browser)
//   GET    /api/agent/me/workspace/file?path=&mode=      (the open/download serving route — PORCH-225)
//   POST   /api/agent/me/workspace/files                 (the intake write → the live change)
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
function nextEnvelope(socket, event, timeoutMs = 10_000) {
  const done = Promise.withResolvers();
  const timer = setTimeout(() => done.reject(new Error(`no ${event} arrived`)), timeoutMs);
  socket.once(event, (envelope) => {
    clearTimeout(timer);
    done.resolve(envelope);
  });
  return done.promise;
}

test("agent jobs drawer + workspace panel, deployed-hub stage 2: every client route the two families call", { skip: process.env.PORCHLIGHT_S2 === "1" ? false : "runs only with PORCHLIGHT_S2=1" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "porch202-s2-"));
  const keep = process.env.PORCHLIGHT_S2_KEEP === "1";
  let hub = null;
  try {
    console.log("stage-2 home:", home);
    const setup = await runStep("porchlight setup (real daemons downloaded)", execFileP(process.execPath, [BIN, "setup", "--home", home]));
    process.stdout.write(setup.stdout.split("\n").slice(-4).join("\n") + "\n");

    const seed = 10_000 + (process.pid % 20_000) * 3;
    const httpPort = 20_400 + (seed % 20_000);
    const mongoPort = 30_400 + (seed % 20_000);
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

    // Two members on the real membership path: the owner bootstraps, the
    // network drives, and the member joins through the console link.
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

    // The member joins through the real surfaces: the console join link,
    // the member's identity birth at the join route, then admit — the SAME
    // real member path every stage-2 file exercises (the drawer's member
    // rides this, never a seeded row).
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
        body: JSON.stringify({ code, firstName: "Ada", lastName: "Jobs", device: { deviceId: "dev_ws_b", label: "Ada's phone", publicKeyJwk: jwkOf(memberPair) } }),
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

    // A second member for the cross-member silence — the same real join
    // path (one invite per member).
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

    // ── The drawer's REST route family ──────────────────────────────
    const createdJob = await runStep("POST /api/jobs (the New-job affordance)", memberCall("/api/jobs", "POST", {
      title: "Bins out Sunday", instructions: "Set the bins out before bedtime Sunday.",
      schedule: { class: "weekly", weekday: 0, time: "18:00" }, timezone: "America/Chicago", action: "agent-check",
    }));
    assert.ok([200, 201].includes(createdJob.status), JSON.stringify(createdJob.body));
    const jobId = createdJob.body.job.jobId;
    assert.equal(createdJob.body.job.scheduleReadback, "Weekly at 6:00 PM on Sunday");
    assert.deepEqual(createdJob.body.job.schedule?.spec, { class: "weekly", weekday: 0, time: "18:00" }, "the storage is the structured recurrence spec of record — never a free-text string");
    assert.equal(createdJob.body.job.schedule?.tz, "America/Chicago", "the job's zone of record rides the schedule");

    await runStep("POST /api/jobs (a free-text schedule string refuses, plain and coded)", (async () => {
      const refused = await memberCall("/api/jobs", "POST", {
        title: "String schedule", instructions: "The engine reads the structured spec.",
        schedule: "daily at 09:30", timezone: "America/Chicago", action: "agent-check",
      });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.code, "E_JOB_SCHEDULE_INVALID", "the refusal's code rides the JSON body");
      assert.match(refused.body.error, /never a free-text schedule string/, "the string-schedule refusal is the ruled copy");
    })());

    await runStep("GET /api/jobs (the list)", (async () => {
      const list = await memberCall("/api/jobs");
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.deepEqual(list.body.jobs.map((job) => job.jobId), [jobId]);
    })());

    await runStep("PUT /api/jobs/:jobId (the edit: title rides its own field, the spec re-derives nextRunAt)", (async () => {
      const edit = await memberCall(`/api/jobs/${jobId}`, "PUT", { title: "Bins out early", instructions: "Set the bins out by 6 PM.", schedule: { class: "weekly", weekday: 0, time: "17:00" }, timezone: "America/Chicago" });
      assert.equal(edit.status, 200, JSON.stringify(edit.body));
      assert.equal(edit.body.job.title, "Bins out early", "the display title edited in its own field");
      assert.deepEqual(edit.body.job.schedule?.spec, { class: "weekly", weekday: 0, time: "17:00" }, "the edit stores the structured spec of record");
      assert.equal(edit.body.job.scheduleReadback, "Weekly at 5:00 PM on Sunday");
      assert.notEqual(edit.body.job.nextRunAt, createdJob.body.job.nextRunAt, "the edit re-derives the next run from the edited spec");
    })());

    await runStep("PUT /api/jobs/:jobId (pause, then resume)", (async () => {
      const paused = await memberCall(`/api/jobs/${jobId}`, "PUT", { active: false });
      assert.equal(paused.status, 200);
      assert.equal(paused.body.job.active, false, "the when line's · Paused state reads from the engine");
      const resumed = await memberCall(`/api/jobs/${jobId}`, "PUT", { active: true, timezone: "America/Chicago" });
      assert.equal(resumed.status, 200);
      assert.equal(resumed.body.job.active, true);
    })());

    // ── The schedule editor's pre-save preview (PORCH-202 pair 2) ───
    await runStep("POST /api/jobs/schedule-preview (the monthly ordinal path)", (async () => {
      const preview = await memberCall("/api/jobs/schedule-preview", "POST", {
        schedule: { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" },
        timezone: "America/Chicago",
      });
      assert.ok([200, 201].includes(preview.status), JSON.stringify(preview.body));
      assert.equal(preview.body.schedule.tz, "America/Chicago", "the draft's zone rides the preview");
      assert.deepEqual(preview.body.schedule.spec, { class: "monthly-ordinal", ordinal: "fourth", weekday: 0, time: "23:00" }, "the editor's controls resolve into the spec of record");
      assert.equal(preview.body.schedule.readback, "The fourth Sunday of each month at 23:00", "the engine's own readback of record — one source, never a client-side mirror");
      assert.match(preview.body.schedule.nextRunAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, "the concrete next occurrence resolves in the job's zone");
    })());
    await runStep("POST /api/jobs/schedule-preview (a refused draft names its field)", (async () => {
      const refused = await memberCall("/api/jobs/schedule-preview", "POST", { schedule: { class: "weekly", time: "18:00" }, timezone: "America/Chicago" });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.code, "E_JOB_SCHEDULE_INVALID");
      assert.equal(refused.body.field, "schedule.weekday", "the refusal's field rides the body — the editor renders it AT the control");
      assert.equal(refused.body.error, "Choose a day of the week.");
      const pastOnce = await memberCall("/api/jobs/schedule-preview", "POST", { schedule: { class: "once", at: "2020-01-01T09:00" }, timezone: "America/Chicago" });
      assert.equal(pastOnce.status, 400);
      assert.equal(pastOnce.body.field, "schedule.at", "a past one-time moment refuses at the time field before saving");
      assert.equal(pastOnce.body.error, "Pick a time in the future.");
    })());
    await runStep("POST /api/jobs (a missing weekday refuses AT the field on the create write too)", (async () => {
      const refused = await memberCall("/api/jobs", "POST", {
        title: "No weekday", instructions: "The field refusal of record.",
        schedule: { class: "weekly", time: "18:00" }, timezone: "America/Chicago", action: "agent-check",
      });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.field, "schedule.weekday", "field refusals land at the field on every write of the family");
    })());

    // ── The once-delayMs timer form (PORCH-217: the conversational face) ──
    let timerJobId = null;
    let timerNextRunAt = null;
    await runStep("POST /api/jobs (the once-delayMs timer write materializes its absolute moment)", (async () => {
      const before = Date.now();
      const timer = await memberCall("/api/jobs", "POST", {
        title: "Stretch timer", instructions: "Nudge the member to stand and stretch.",
        schedule: { class: "once", delayMs: 6 * 3_600_000 }, timezone: "Pacific/Kiritimati", action: "agent-check",
      });
      assert.ok([200, 201].includes(timer.status), JSON.stringify(timer.body));
      timerJobId = timer.body.job.jobId;
      timerNextRunAt = timer.body.job.nextRunAt;
      assert.deepEqual(timer.body.job.schedule?.spec, { class: "once", delayMs: 6 * 3_600_000 }, "the storage is the delay spec of record");
      assert.equal(timer.body.job.scheduleReadback, "Fires in ~6 hours", "the duration-style readback of record — never a fabricated clock time");
      assert.equal(timer.body.job.schedule?.tz, "Pacific/Kiritimati", "the zone rides; the delay form itself is timezone-independent");
      assert.ok(timerNextRunAt, JSON.stringify(timer.body));
      const offsetSec = Math.round((new Date(timerNextRunAt).getTime() - before) / 1_000) - 6 * 3_600;
      assert.ok(Math.abs(offsetSec) < 30, `nextRunAt is write moment + delay (offset ${offsetSec}s)`);
      assert.match(timerNextRunAt, /^\d{4}-\d{2}-\d{2}T.*Z?$/, "the materialized absolute moment is stored, never a recomputed relative anchor");
    })());
    await runStep("POST /api/jobs/schedule-preview (the timer's duration-style readback of record)", (async () => {
      const preview = await memberCall("/api/jobs/schedule-preview", "POST", {
        schedule: { class: "once", delayMs: 120_000 }, timezone: "America/Chicago",
      });
      assert.ok([200, 201].includes(preview.status), JSON.stringify(preview.body));
      assert.deepEqual(preview.body.schedule.spec, { class: "once", delayMs: 120_000 });
      assert.equal(preview.body.schedule.readback, "Fires in ~2 minutes", "the ruled readback copy of record");
      const nextMs = new Date(preview.body.schedule.nextRunAt).getTime();
      assert.ok(Math.abs(nextMs - Date.now() - 120_000) < 30_000, "the preview resolves the concrete materialized moment in the job's zone");
    })());
    await runStep("POST /api/jobs (the timer's exactly-one-of refusals name the field)", (async () => {
      const both = await memberCall("/api/jobs", "POST", {
        title: "Both faces", instructions: "The both-fields refusal.",
        schedule: { class: "once", at: "2030-01-05T09:00", delayMs: 120_000 }, timezone: "America/Chicago", action: "agent-check",
      });
      assert.equal(both.status, 400, JSON.stringify(both.body));
      assert.equal(both.body.code, "E_JOB_SCHEDULE_INVALID");
      assert.equal(both.body.field, "schedule.delayMs");
      assert.match(both.body.error, /exactly one of at \/ delayMs|exactly one of/, "the refusal names both fields");
      const noDuration = await memberCall("/api/jobs", "POST", {
        title: "No duration", instructions: "The neither-fields refusal.", action: "agent-check",
        schedule: { class: "once" }, timezone: "America/Chicago",
      });
      assert.equal(noDuration.status, 400);
      assert.equal(noDuration.body.field, "schedule.delayMs");
      const nonInteger = await memberCall("/api/jobs", "POST", {
        title: "Half delay", instructions: "The non-integer refusal.", action: "agent-check",
        schedule: { class: "once", delayMs: 2.5 }, timezone: "America/Chicago",
      });
      assert.equal(nonInteger.status, 400);
      assert.equal(nonInteger.body.field, "schedule.delayMs");
    })());
    await runStep("PUT /api/jobs/:jobId (pause and resume never re-anchor a pending timer; a timezone-only edit keeps the materialized moment)", (async () => {
      const paused = await memberCall(`/api/jobs/${timerJobId}`, "PUT", { active: false });
      assert.equal(paused.status, 200, JSON.stringify(paused.body));
      const resumed = await memberCall(`/api/jobs/${timerJobId}`, "PUT", { active: true });
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
      assert.equal(resumed.body.job.nextRunAt, timerNextRunAt, "resume consumes the materialized moment of record");
      const reZone = await memberCall(`/api/jobs/${timerJobId}`, "PUT", { timezone: "Asia/Tokyo" });
      assert.equal(reZone.status, 200, JSON.stringify(reZone.body));
      assert.equal(reZone.body.job.nextRunAt, timerNextRunAt, "a timezone-only edit never re-anchors the timer to the edit moment");
      assert.deepEqual(reZone.body.job.schedule?.spec, { class: "once", delayMs: 6 * 3_600_000 });
    })());
    await runStep("PUT /api/jobs/:jobId (the two delivery switches ride the config object)", (async () => {
      const delivery = await memberCall(`/api/jobs/${jobId}`, "PUT", { delivery: { notify: { enabled: true, recipients: [memberDid] }, channel: { enabled: false, destination: null } } });
      assert.equal(delivery.status, 200, JSON.stringify(delivery.body));
      assert.equal(delivery.body.job.delivery?.notify?.enabled, true, "the notify switch is on and names its recipient");
      assert.deepEqual(delivery.body.job.delivery?.notify?.recipients, [memberDid], "the recipients ride the member's dids — never a DID rendered");
      assert.equal(delivery.body.job.delivery?.channel?.enabled, false, "the channel switch stays its own independent switch");
      // PORCH-259 ac-1: the write LANDS — the read-back across a reload
      // (the drawer's own list read) carries the resolved selection, and a
      // refused save names its reason (never a silent gray button). The
      // enabling write persists; the refusal refuses with the engine's own
      // copy; the family restores to both-off for the later steps.
      const readBack = await memberCall("/api/jobs");
      assert.equal(readBack.status, 200, JSON.stringify(readBack.body));
      const readBackJob = readBack.body.jobs.find((job) => job.jobId === jobId);
      assert.equal(readBackJob?.delivery?.notify?.enabled, true, "the enabled notification config persists across the reload face");
      assert.deepEqual(readBackJob?.delivery?.notify?.recipients, [memberDid], "the resolved recipients persist");
      const refused = await memberCall(`/api/jobs/${jobId}`, "PUT", { delivery: { notify: { enabled: true, recipients: [] }, channel: { enabled: false, destination: null } } });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.code, "E_JOB_BODY");
      assert.match(refused.body.error, /names who receives the notification/, "a refused delivery save states its reason — the editor renders it, the button re-arms");
      const bothOff = await memberCall(`/api/jobs/${jobId}`, "PUT", { delivery: { notify: { enabled: false, recipients: [] }, channel: { enabled: false, destination: null } } });
      assert.equal(bothOff.status, 200, JSON.stringify(bothOff.body));
      assert.equal(bothOff.body.job.delivery?.notify?.enabled, false, "both off = the job still runs and records its work");
    })());

    // ── The socket families ─────────────────────────────────────────
    const port = httpPort;
    const mine = await runStep("jobs:subscribe (verified channel)", subscribeFamily(base, port, memberIdentityToken, "jobs", "did"));
    t.after(() => mine.socket.close());
    const expectedEvent = nextEnvelope(mine.socket, "jobs-event");
    await runStep("POST /api/jobs (second job → live envelope)", memberCall("/api/jobs", "POST", {
      title: "Water the plants", instructions: "Check the plants and water the dry ones.",
      schedule: { class: "daily", time: "09:30" }, timezone: "America/Chicago", action: "agent-check",
    }));
    const envelope = await expectedEvent;
    assert.equal(envelope.type, "jobs.job.created");
    assert.equal(envelope.ownerId, memberDid, "the member's own channel receives its family's envelopes keyed by the owner did");
    assert.equal(envelope.job?.title, "Water the plants", "the envelope carries the engine's own projection (the drawer's no-refresh merge)");

    // The unauthenticated perimeter + the cross-member silence.
    await runStep("refused subscribe (no valid token)", (async () => {
      const done = Promise.withResolvers();
      const socket = ioClient(`http://127.0.0.1:${port}`, { transports: ["websocket"] });
      const timer = setTimeout(() => done.reject(new Error("jobs:subscribe never acked")), 10_000);
      socket.on("connect", () => socket.emit("jobs:subscribe", { token: "not-a-real-token" }, (ack) => { clearTimeout(timer); done.resolve(ack); }));
      const ack = await done.promise;
      socket.close();
      assert.equal(ack.ok, false);
      assert.equal(ack.code, "E_MUST_SIGN_IN");
    })());
    const others = await runStep("second member's jobs channel", subscribeFamily(base, port, otherIdentityToken, "jobs", "did"));
    t.after(() => others.socket.close());
    const crossed = { type: null };
    others.socket.on("jobs-event", (e) => { crossed.type = e?.type; });
    await runStep("member-run (no cross member event)", memberCall(`/api/jobs/${jobId}`, "PUT", { title: "Bins out Sunday", instructions: "Set the bins out before bedtime Sunday.", schedule: { class: "weekly", weekday: 0, time: "18:00" }, timezone: "America/Chicago" }));
    await new Promise((wait) => setTimeout(wait, 700));
    assert.equal(crossed.type, null, "a cross-member channel receives nothing");

    // ── The workspace panel's route family ──────────────────────────
    const wsChannel = await runStep("workspace:subscribe (verified channel)", subscribeFamily(base, port, memberIdentityToken, "workspace", "did"));
    t.after(() => wsChannel.socket.close());
    const expectedChange = nextEnvelope(wsChannel.socket, "workspace-event");
    let planPath = null;
    await runStep("POST /api/agent/me/workspace/files (the intake write, the PORCH-218 binary lane at a real size)", (async () => {
      // Raw file bytes + headers — the exact wire shape the member chat
      // composer sends (never base64-in-JSON, which 413'd real files). A
      // real-sized 1 MiB document proves the deployed hub takes real payloads.
      const res = await fetch(`${base}/api/agent/me/workspace/files`, {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          authorization: `Bearer ${memberIdentityToken}`,
          "x-workspace-file-name": "plan.txt",
          "x-workspace-file-mime": "text/plain",
          "x-workspace-session": "conv-a",
        },
        body: Buffer.alloc(1024 * 1024, 0x70),
      });
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.file?.name, "plan.txt");
      planPath = body.file?.path;
    })());
    const change = await expectedChange;
    assert.equal(change.type, "workspace.change");
    assert.equal(change.action, "added");
    assert.equal(change.did, memberDid);
    // ── PORCH-218: the wide intake over the deployed hub ────────────
    await runStep("the wide intake: a real image, audio, and zip land through the chat composer's lane (Brian's Dec 16 ruling)", (async () => {
      // A real PNG (a valid magic-marked image payload at a real size).
      const png = Buffer.alloc(600 * 1024, 0);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
      // A real WAV header + PCM body at a real size (~4 s of speech class).
      const wav = Buffer.alloc(600 * 1024, 0);
      wav.write("RIFF", 0);
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(16000, 24);
      wav.writeUInt32LE(32000, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write("data", 36);
      wav.writeUInt32LE(wav.length - 44, 40);
      const zip = Buffer.from("504b0304140000000008deadbeef", "hex"); // a real zip local-file-header start
      const wide = [
        { name: "sunset.png", mime: "image/png", bytes: png },
        { name: "voice-memo.wav", mime: "audio/wav", bytes: wav },
        { name: "receipts.zip", mime: "application/zip", bytes: zip },
      ];
      for (const file of wide) {
        const res = await fetch(`${base}/api/agent/me/workspace/files`, {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            authorization: `Bearer ${memberIdentityToken}`,
            "x-workspace-file-name": file.name,
            "x-workspace-file-mime": file.mime,
            "x-workspace-session": "conv-a",
          },
          body: file.bytes,
        });
        const body = await res.json();
        assert.equal(res.status, 200, `${file.name}: ${JSON.stringify(body).slice(0, 200)}`);
        assert.equal(body.file?.mime, file.mime, `${file.name} carries its honest mime`);
      }
      // A truly unhandled format still refuses in plain language on the deployed hub.
      const refused = await fetch(`${base}/api/agent/me/workspace/files`, {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          authorization: `Bearer ${memberIdentityToken}`,
          "x-workspace-file-name": "setup.exe",
          "x-workspace-file-mime": "application/octet-stream",
          "x-workspace-session": "conv-a",
        },
        body: Buffer.from("MZ stub"),
      });
      const refusedBody = await refused.json();
      assert.equal(refused.status, 400);
      assert.equal(refusedBody.code, "E_PARSE_UNSUPPORTED");
      assert.match(refusedBody.error, /images, video, audio/);
    })());
    const mirror = await runStep("GET /api/agent/me/workspace/mirror", memberCall("/api/agent/me/workspace/mirror"));
    assert.equal(mirror.status, 200, JSON.stringify(mirror.body));
    assert.ok(JSON.stringify(mirror.body).includes("plan.txt"), "the live change renders in the mirror of record");

    // ── PORCH-225: the open/download face's serving route, re-verified ──
    // The member workspace's open and download both ride this ONE route
    // (GET /api/agent/me/workspace/file?path=&mode=). The defect Brian hit
    // lived client-side (the fetch that skipped the /api join), and its
    // symptom was the SPA shell standing in for the file — the blank app
    // surface with the loading lantern. This step proves the route itself
    // never serves shell bytes and that both modes resolve honestly.
    await runStep("GET /api/agent/me/workspace/file (view serves the file's bytes inline; download serves the attachment disposition)", (async () => {
      const view = await fetch(`${base}/api/agent/me/workspace/file?path=${encodeURIComponent(planPath)}&mode=view`, {
        headers: { authorization: `Bearer ${memberIdentityToken}` },
      });
      const viewBytes = Buffer.from(await view.arrayBuffer());
      assert.equal(view.status, 200, `view: ${view.status}`);
      assert.notEqual(viewBytes.subarray(0, 15).toString("utf8"), "<!doctype html>", "the SPA shell never substitutes for the file's bytes");
      assert.equal(view.headers.get("content-type")?.startsWith("text/plain"), true, "the view face serves the file's own content type");
      assert.equal(view.headers.get("content-disposition"), "inline; filename*=UTF-8''plan.txt", "the view face serves inline");
      const download = await fetch(`${base}/api/agent/me/workspace/file?path=${encodeURIComponent(planPath)}&mode=download`, {
        headers: { authorization: `Bearer ${memberIdentityToken}` },
      });
      const downloadBytes = Buffer.from(await download.arrayBuffer());
      assert.equal(download.status, 200, `download: ${download.status}`);
      assert.deepEqual(downloadBytes.length, viewBytes.length, "download serves the same real bytes view serves");
      assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/, "the download face serves the attachment disposition — a real download, never a navigation");
      // Unauthorized reads refuse on the deployed hub (the fail-closed carry).
      const anonymous = await fetch(`${base}/api/agent/me/workspace/file?path=${encodeURIComponent(planPath)}&mode=view`);
      assert.equal(anonymous.status, 401, `anonymous: ${anonymous.status}`);
      // A path outside the member's own workspace resolves nothing (the
      // jail carries: the escaped path refuses E_WORKSPACE_PATH_ESCAPED).
      const escaped = await fetch(`${base}/api/agent/me/workspace/file?path=${encodeURIComponent("../outside/x")}&mode=view`, {
        headers: { authorization: `Bearer ${memberIdentityToken}` },
      });
      const escapedBody = await escaped.json();
      assert.equal(escaped.status, 400, `escaped path: ${escaped.status} ${JSON.stringify(escapedBody)}`);
      assert.equal(escapedBody.code, "E_WORKSPACE_PATH_ESCAPED", "the escaped path fails closed at the jail");
    })());

    await runStep("GET /api/jobs/:jobId/runs", (async () => {
      const runs = await memberCall(`/api/jobs/${jobId}/runs`);
      assert.equal(runs.status, 200, JSON.stringify(runs.body));
      assert.equal(Array.isArray(runs.body.runs), true);
    })());
    await runStep("DELETE /api/jobs/:jobId", (async () => {
      const gone = await memberCall(`/api/jobs/${jobId}`, "DELETE");
      assert.equal(gone.status, 200, JSON.stringify(gone.body));
      const after = await memberCall("/api/jobs");
      assert.ok(!after.body.jobs.some((job) => job.jobId === jobId), "the deleted job is gone from the list of record");
    })());
  } catch (error) {
    if (hub && !keep) { hub.kill(); void rm(home, { recursive: true, force: true }).catch(() => {}); }
    throw error;
  }
});
