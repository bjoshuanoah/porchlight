import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, createMemoryStore } from "@porchlight/shared";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { SetupProgressService, STEP_ATTRIBUTIONS, type SetupProgressView } from "../src/services/setup-progress.service.js";

function must<T>(value: T | null | undefined): T {
  assert.ok(value);
  return value;
}

function fixtures(overrides = {}) {
  const db = createMemoryStore();
  const config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  const bootstrap = new BootstrapService(db, config, "/tmp/porchlight-test-home");
  const deps = {
    bootstrap,
    health: async () => ({ deps: { mongo: "ok", redis: "ok" } }),
    publicOrigin: () => null,
    reachability: async () => ({ ok: true }),
    lanEnabled: () => false,
    modelEndpoints: async () => [],
    assistant: async () => null,
    availability: async () => null,
    ...overrides,
  };
  return { db, config, bootstrap, progress: new SetupProgressService(deps), deps };
}

test("the shared record carries per-step attribution, timestamped, on both doors' writes", async () => {
  const { bootstrap } = fixtures();
  await bootstrap.record("network", { detail: "network created with owner binding", by: "wizard" });
  await bootstrap.record("account", { detail: "owner account created", by: "assisted" });
  const status = await bootstrap.status();
  assert.equal(status.steps.network.by, "wizard");
  assert.equal(status.steps.account.by, "assisted");
  assert.ok(status.steps.network.at);
  // The wizard front door defaults; only named assisted writes carry their own.
  await bootstrap.record("account", { detail: "retry" });
  assert.equal((await bootstrap.status()).steps.account.by, "wizard");
});

test("optional steps never gate completion: a zero-model, tunnel-decided-free hub completes validly", async () => {
  const { bootstrap } = fixtures();
  await bootstrap.record("account", { by: "wizard", detail: "owner account created" });
  await bootstrap.record("network", { by: "wizard", detail: "network created" });
  const status = await bootstrap.status();
  assert.equal(status.resumable, false);
  assert.equal(status.steps.model, undefined);
  // The earned none state rides beside the completed flow — recorded, never failure.
  await bootstrap.declareAccess("not-configured", { by: "wizard", detail: "LAN-only household" });
  const after = await bootstrap.status();
  assert.equal(must(after.access).decision, "not-configured");
  assert.equal(after.resumable, false);
});

test("the remote-access decision is re-enterable: re-declaring replaces the row of record", async () => {
  const { bootstrap } = fixtures();
  await bootstrap.declareAccess("not-configured", { by: "wizard" });
  await bootstrap.declareAccess("alternative", { by: "wizard", origin: "http://private-origin.test:8530", detail: "VPN of the household's choosing" });
  const status = await bootstrap.status();
  assert.equal(must(status.access).decision, "alternative");
  assert.equal(must(status.access).origin, "http://private-origin.test:8530");
  await bootstrap.declareAccess("tunnel", { by: "assisted", detail: "now rides the tunnel" });
  const second = must((await bootstrap.status()).access);
  assert.equal(second.decision, "tunnel");
  assert.equal(second.by, "assisted");
  assert.equal(second.detail, "now rides the tunnel");
});

test("the path of record is a presentation note: switching never migrates state", async () => {
  const { bootstrap } = fixtures();
  await bootstrap.record("network", { by: "wizard" });
  await bootstrap.notePath("assisted");
  let status = await bootstrap.status();
  assert.equal(status.pathOfRecord, "assisted");
  assert.equal(status.steps.network.by, "wizard");
  await bootstrap.notePath("wizard");
  status = await bootstrap.status();
  assert.equal(status.pathOfRecord, "wizard");
});

test("rows of record: the founding set renders with live states and checker attribution", async () => {
  const { bootstrap, progress } = fixtures({
    availability: async () => ({ members: 2, agents: 1 }),
  });
  await bootstrap.record("account", { by: "wizard", detail: "owner account created" });
  await bootstrap.record("network", { by: "wizard", detail: "network created" });
  const view = await progress.rows();
  const keys = view.rows.map((row) => row.key);
  for (const key of ["hub-network", "owner-account", "mongo", "redis", "remote-access", "connected-model", "assistant", "member-agents"]) {
    assert.ok(keys.includes(key), `row of record missing: ${key}`);
  }
  const account = must(view.rows.find((row) => row.key === "owner-account"));
  assert.equal(account.checker, "wizard");
  assert.equal(account.state, "complete");
  const mongo = must(view.rows.find((row) => row.key === "mongo"));
  assert.equal(mongo.checker, "system");
  assert.equal(mongo.state, "ready");
  const modelRow = must(view.rows.find((row) => row.key === "connected-model"));
  assert.equal(modelRow.state, "not-connected");
  const availabilityRow = must(view.rows.find((row) => row.key === "member-agents"));
  assert.equal(availabilityRow.state, "member-choice");
  assert.match(availabilityRow.detail ?? "", /each member enables their own/);
});

// PORCH-343 (ac-5): the ONE GET record drives every derived presentation
// client-side — the view carries the decided rows and the access
// projection, and it deliberately carries NO steps map (the Remaining
// derivation and every gate line compute from rows + access over this same
// read, never a parallel read or a second calc source).
test("PORCH-343: the progress view carries the derivation's full input — decided rows, the access projection, no steps map", async () => {
  const { bootstrap, progress } = fixtures({
    modelEndpoints: async () => [{ name: "Hub Ollama", providerClass: "local-server", models: ["qwen3"], verdict: "alive", reason: null }],
  });
  await bootstrap.record("account", { by: "wizard", detail: "owner account created" });
  await bootstrap.record("network", { by: "wizard", detail: "network created" });
  await bootstrap.declareAccess("not-configured", { by: "wizard", detail: "LAN-only household" });
  const view: SetupProgressView = await progress.rows();
  const stateOf = (key: string) => must(view.rows.find((row) => row.key === key)).state;
  assert.equal(stateOf("hub-network"), "complete");
  assert.equal(stateOf("owner-account"), "complete");
  assert.equal(stateOf("connected-model"), "connected", "the live tested endpoint reads as the row's state");
  assert.equal(stateOf("remote-access"), "not-configured", "the decided optional step reads as its recorded family");
  assert.equal(must(view.access).decision, "not-configured", "the access projection rides the same view");
  assert.ok(!("steps" in view), "no steps map rides the client view — the derivation over the rows is the one source");
});

test("the remote-access row renders the declared family: tunnel with substates, alternative with reachability, and the earned not-configured state", async () => {
  {
    const { progress } = fixtures({
      publicOrigin: () => "http://private-origin-of-record.invalid:8530",
      reachability: async () => ({ ok: true }),
    });
    const view = await progress.rows();
    const row = must(view.rows.find((row2) => row2.key === "remote-access"));
    assert.equal(row.state, "tunnel-enabled");
    const substates = Object.fromEntries((row.substates ?? []).map((sub) => [sub.key, sub.state]));
    assert.equal(substates["reachability"], "reachable");
    assert.equal(substates["re-bind"], "held");
  }
  {
    const reached: Array<string> = [];
    const { bootstrap, progress } = fixtures({
      reachability: async (origin: string) => {
        reached.push(origin);
        return { ok: false };
      },
    });
    await bootstrap.declareAccess("alternative", { origin: "http://private-origin-of-record.invalid:8530", by: "wizard" });
    const view = await progress.rows();
    const row = must(view.rows.find((row2) => row2.key === "remote-access"));
    assert.equal(row.state, "declared-alternative");
    assert.equal(row.substates?.[0]?.state, "unreachable");
    assert.equal(reached.length, 1);
    // An unreachable declared alternative is the owner's fact of record —
    // the row names it plainly, never as a setup failure.
    assert.notEqual(row.state, "failed");
  }
  {
    const { progress } = fixtures();
    const view = await progress.rows();
    const row = must(view.rows.find((row2) => row2.key === "remote-access"));
    assert.equal(row.state, "not-configured");
  }
});

test("privacy sweep: zero DID, key, token, or URL strings ride any rendered row", async () => {
  const { bootstrap, progress } = fixtures({
    publicOrigin: () => "http://private-origin-of-record.invalid:8530",
    reachability: async () => ({ ok: true }),
  });
  await bootstrap.record("account", { by: "wizard", detail: "owner account created" });
  await bootstrap.record("network", { by: "wizard", detail: "network created" });
  await bootstrap.declareAccess("alternative", { origin: "http://private-origin-of-record.invalid:8530", by: "wizard" });
  const view = await progress.rows();
  const serialized = JSON.stringify(view);
  assert.doesNotMatch(serialized, /https?:\/\//);
  assert.doesNotMatch(serialized, /did:[A-Za-z0-9]/);
  assert.doesNotMatch(serialized, /secref_|Bearer /i);
});

test("live updates ride the write: each shared-record write re-rows and fans out", async () => {
  const { bootstrap, progress } = fixtures();
  const seen: SetupProgressView[] = [];
  progress.attach((view) => seen.push(view));
  await bootstrap.record("network", { by: "wizard", detail: "network created" });
  await bootstrap.declareAccess("not-configured", { by: "wizard" });
  // The broadcast is fire-and-forget by write law (a failed delivery never
  // errors the write) — drain the event loop before asserting the seats.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(seen.length, 2);
  assert.ok(seen[1].rows.some((row) => row.key === "remote-access" && row.state === "not-configured"));
});

test("the checker attribution vocabulary fixes what may render beside a verdict", () => {
  assert.deepEqual([...STEP_ATTRIBUTIONS].sort(), ["assisted", "system", "wizard"]);
});

test("the model step's connect-and-test gate: the step records only when a live endpoint from the store of record answers, never a parallel store", async () => {
  const { setupController } = await import("../src/controllers/setup.controller.js");
  const owner = "did:porch:owner-of-record";
  const writes: string[] = [];
  const bootstrapWithGate = {
    record: async (step: string, options?: { by?: string }) => { writes.push(`${step}:${options?.by ?? ""}`); },
  } as unknown as BootstrapService;
  const service = new SetupProgressService({
    bootstrap: bootstrapWithGate, health: async () => ({ deps: { mongo: "ok", redis: "ok" } }), publicOrigin: () => null, reachability: async () => ({ ok: true }), lanEnabled: () => false, modelEndpoints: async () => [], assistant: async () => null, availability: async () => null,
  });
  const session = { headers: { authorization: "Bearer t" } as Record<string, unknown>, body: { by: "assisted" } } as never;

  // No live endpoint: the note refuses with plain language and nothing records.
  const refusal: { status?: number; body?: Record<string, unknown> } = {};
  const gated = setupController(service, bootstrapWithGate, {
    verifySession: async () => ({ did: owner }),
    ownerDid: async () => owner,
    verifyModelConnect: async () => ({ ok: false, detail: "No tested model endpoint stands behind this hub yet — connect and test one first." }),
  });
  await gated.noteModel(
    session,
    {
      status(code: number) { refusal.status = code; return { json(body: Record<string, unknown>) { refusal.body = body; } }; },
    } as never,
    );
  assert.equal(refusal.status, 409);
  assert.match(String(refusal.body?.message), /connect and test one first/);
  assert.equal(writes.length, 0);

  // A live endpoint records the step with the caller's attribution.
  const verified = setupController(service, bootstrapWithGate, {
    verifySession: async () => ({ did: owner }),
    ownerDid: async () => owner,
    verifyModelConnect: async () => ({ ok: true, detail: "My Ollama — local-server · llama3.2 — the live test passed." }),
  });
  const accepted: { body?: Record<string, unknown> } = {};
  await verified.noteModel(
    session,
    {
      json(body: Record<string, unknown>) { accepted.body = body; },
    } as never,
  );
  assert.equal(accepted.body?.ok, true);
  assert.deepEqual(writes, ["model:assisted"]);
});
