// PORCH-137 wire contract for the Home tab's actions half. The hub verifies
// every /home route with the device-bound IDENTITY session (see
// apps/server/router.ts assembleHomeModule — verifyAccessTokenWithDevice),
// so every home call must present the open identity's own token, never the
// membership session. This pins that plane plus the route/method/body
// shapes and the honest connection guard.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import test from "node:test";
import assert from "node:assert/strict";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const tmpRoot = join(webRoot, "test", `.tmp-home-wire`);

const ACTIONS_STUB = [
  'const record = [];',
  'export { record };',
  'async function request(connection, path, init = {}) {',
  '  const target = new URL(`/api/${String(path).replace(/^\\/+/, "")}`, connection.url);',
  '  record.push({',
  '    connection,',
  '    url: target.toString(),',
  '    method: init.method ?? "GET",',
  '    body: init.body ? JSON.parse(init.body) : null,',
  '  });',
  '  return { ok: true };',
  '}',
  'async function signDevicePayload() { return "sig"; }',
].join("\n");

async function bundledActions() {
  const real = await readFile(join(webRoot, "src/home-actions.js"), "utf8");
  const seeded = real
    .replace('import { request } from "./api.js";', "")
    .replace('import { signDevicePayload } from "./device.js";', ACTIONS_STUB);
  assert.notEqual(seeded, real, "the api.js/device.js imports are the stub seams");
  const outfile = join(tmpRoot, "actions.built.mjs");
  await build({
    stdin: {
      contents: `${seeded}\n`,
      resolveDir: webRoot, loader: "js", sourcefile: "home-actions.js",
    },
    bundle: true, format: "esm", platform: "neutral",
    outfile, logLevel: "silent",
  });
  return await import(outfile);
}

test("wire ac: every home route rides the identity session token with the exact path, method, body", async () => {
  const { createHomeActions, record } = await bundledActions();
  const active = { url: "https://hub.family", token: "member-token", identityToken: "identity-token", identity: { id: "did_owner" }, deviceId: "dev" };

  const actions = createHomeActions(active);
  record.length = 0;
  const run = async (label, promise, expected) => {
    await promise;
    const call = record.pop();
    assert.ok(call, label);
    assert.equal(call.connection.token, "identity-token", `${label} rides the identity session token (the plane the hub verifies home with)`);
    assert.equal(call.url, expected.url, label);
    assert.equal(call.method, expected.method ?? "GET", label);
    if (expected.body) assert.deepEqual(call.body, expected.body, label);
  };
  const base = "https://hub.family/api/home";
  await run("homes-read", actions.loadHomes(), { url: `${base}/homes` });
  await run("home-create", actions.createHome("Willow"), {
    method: "POST", url: `${base}/homes`, body: { payload: { name: "Willow" }, signature: "sig" },
  });
  await run("home-rename", actions.renameHome("h1", "Briar"), {
    method: "PUT", url: `${base}/homes/h1`, body: { payload: { name: "Briar" }, signature: "sig" },
  });
  await run("home-read", actions.loadHome("h1"), { url: `${base}/homes/h1` });
  await run("scene-run", actions.runScene("s1"), { method: "POST", url: `${base}/scenes/s1/run` });
  await run("grants-read", actions.loadGrants("h1"), { url: `${base}/homes/h1/grants` });
  await run("grant-create", actions.createGrant({ homeId: "h1", granteeDid: "g1", scopes: ["entry"] }), {
    method: "POST", url: `${base}/homes/h1/grants`,
    body: { payload: { granteeDid: "g1", scopes: ["entry"] }, signature: "sig" },
  });
  await run("grant-revoke", actions.revokeGrant({ grantId: "g1" }), {
    method: "POST", url: `${base}/grants/g1/revoke`, body: { payload: {}, signature: "sig" },
  });
  await run("camera-view", actions.openViewSession("h1"), { method: "POST", url: `${base}/homes/h1/cameras/view` });
  assert.equal(record.length, 0, "each action rode exactly one request");

  // No open identity session: the honest guard, never a silent no-op — and a
  // connection carrying only the membership token cannot operate the plane.
  assert.throws(() => createHomeActions(null).loadHomes(), /Connect this device/);
  assert.throws(() => createHomeActions({ url: "https://hub.family", token: "member-token", identity: { id: "did_owner" }, deviceId: "dev" }).loadHomes(), /Connect this device/);
});
