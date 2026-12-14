import test from "node:test";
import assert from "node:assert/strict";
import { ConsoleController } from "../src/controllers/console.controller.js";

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function controller() {
  const writes = [];
  const visibility = {
    get: async () => ({ home: false, security: false }),
    set: async (input) => { writes.push(input); return { home: input.surface === "home" && input.enabled, security: false }; },
  };
  const instance = new ConsoleController({
    networks: { get: async () => ({ _id: "net-a" }) },
    membership: {
      verifyAccessToken: async (token) => token === "owner"
        ? { membership: { role: "owner" }, session: { did: "did:owner" } }
        : { membership: { role: "member" }, session: { did: "did:member" } },
    },
    surfaceVisibility: visibility,
  });
  return { instance, writes };
}

const request = (token, body = {}) => ({ headers: { authorization: `Bearer ${token}` }, body });

test("PORCH-186: members can read default-off visibility, but only the owner can flip a toggle", async () => {
  const fx = controller();
  const memberRead = response();
  await fx.instance.getSurfaceVisibility(request("member"), memberRead);
  assert.deepEqual(memberRead.body, { surfaceVisibility: { home: false, security: false } });

  const refused = response();
  await fx.instance.setSurfaceVisibility(request("member", { surface: "home", enabled: true }), refused);
  assert.equal(refused.statusCode, 403);
  assert.deepEqual(fx.writes, []);

  const accepted = response();
  await fx.instance.setSurfaceVisibility(request("owner", { surface: "home", enabled: true }), accepted);
  assert.deepEqual(accepted.body, { surfaceVisibility: { home: true, security: false } });
  assert.deepEqual(fx.writes, [{ networkId: "net-a", did: "did:owner", surface: "home", enabled: true }]);
});
