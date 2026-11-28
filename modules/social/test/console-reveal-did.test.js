import { test } from "node:test";
import assert from "node:assert/strict";
import { device, fixture } from "./helpers/content.fixture.js";
import { assembleSocialModule } from "../src/assemble.js";

const OWNER = "did:porchlight:owner";
const DELEGATE = "did:porchlight:delegate";
const MEMBER = "did:porchlight:member";
const FAMILY = "net_family";

/**
 * Directory fixture (PORCH-159): the assembled social module on a memory
 * store with the founder recorded, an owner, a delegate (promoted through
 * the ladder's own path), and a plain member.
 */
async function revealFixture() {
  const fx = fixture({ networkIds: [FAMILY], memberNames: async (dids) => dids.map((did) => ({ did, displayName: null })) });
  await fx.collections.networks.updateOne({ _id: FAMILY }, { $set: { ownerDid: OWNER } });
  const mod = assembleSocialModule(fx.store, {
    verifyMemberIdToken: (token) => (token ? { did: token } : null),
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: null })),
  });

  const admit = async (did, dev, role = "member") => {
    const invite = await mod.inviteService.issue({ networkId: FAMILY, role });
    return mod.membershipService.admit({
      code: invite.token,
      identityAccessToken: did,
      deviceId: dev.deviceId,
      devicePublicKeyJwk: dev.publicKeyJwk,
      signature: dev.sign(`porchlight-join:${invite.token}`),
    });
  };

  const ownerDev = device("dev_owner");
  const delegateDev = device("dev_delegate");
  const memberDev = device("dev_member");
  const owner = await admit(OWNER, ownerDev);
  const delegate = await admit(DELEGATE, delegateDev);
  const member = await admit(MEMBER, memberDev);
  assert.equal(owner.membership.role, "owner");
  assert.equal(member.membership.role, "member");

  // The delegate exists through the ladder's own path: the owner promoted them.
  await mod.membershipService.setMemberRole({
    networkId: FAMILY,
    memberId: delegate.membership._id,
    to: "delegate",
    actor: { session: { did: OWNER } },
  });

  return { ...fx, mod, owner, delegate, member, ownerDev, delegateDev, memberDev };
}

/** Minimal express app serving the assembled social module. */
async function serve(mod) {
  const express = (await import("express")).default;
  const app = express();
  app.use(express.json());
  app.use("/api/social", mod.api);
  let server;
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function call(base, path, { method = "GET", token = null, body = null } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, body: json };
}

/* ---- PORCH-159: the audited DID reveal ----------------------------------- */

test("reveal-did: the owner reveals a member's DID, and the read lands in the audit trail", async () => {
  const fx = await revealFixture();
  const hub = await serve(fx.mod);
  try {
    const reveal = await call(hub.base, "/api/social/console/members/reveal-did", {
      method: "POST", token: fx.owner.accessToken, body: { memberId: fx.member.membership._id },
    });
    assert.equal(reveal.status, 200);
    assert.deepEqual(reveal.body, { did: MEMBER });

    // The delegate rides the same directory capability (members_read).
    const delegateReveal = await call(hub.base, "/api/social/console/members/reveal-did", {
      method: "POST", token: fx.delegate.accessToken, body: { memberId: fx.owner.membership._id },
    });
    assert.equal(delegateReveal.status, 200);
    assert.deepEqual(delegateReveal.body, { did: OWNER });

    // Every reveal is audited with the acting actor and the revealed subject.
    const trail = (await call(hub.base, "/api/social/console/audit", { token: fx.owner.accessToken })).body.events;
    const reveals = trail.filter((row) => row.action === "identity_reveal");
    assert.equal(reveals.length, 2);
    assert.ok(reveals.some((row) => row.did === OWNER && row.detail.memberId === fx.member.membership._id && row.detail.memberDid === MEMBER));
    assert.ok(reveals.some((row) => row.did === DELEGATE && row.detail.memberId === fx.owner.membership._id && row.detail.memberDid === OWNER));
    // The reveal is read-only: the subject membership is unchanged.
    const subject = await fx.mod.membershipService.resolveMemberDid({ networkId: FAMILY, memberId: fx.member.membership._id });
    assert.equal(subject.state, "active");
  } finally {
    await hub.close();
  }
});

test("reveal-did: an anonymous request is 401 with session language", async () => {
  const fx = await revealFixture();
  const hub = await serve(fx.mod);
  try {
    const reveal = await call(hub.base, "/api/social/console/members/reveal-did", {
      method: "POST", body: { memberId: fx.member.membership._id },
    });
    assert.equal(reveal.status, 401);
    assert.equal(reveal.body.code, "E_SESSION_REQUIRED");
    assert.ok(reveal.body.error, "carries member-language text");
  } finally {
    await hub.close();
  }
});

test("reveal-did: a plain member session is 403 (members_read, directory language)", async () => {
  const fx = await revealFixture();
  const hub = await serve(fx.mod);
  try {
    const reveal = await call(hub.base, "/api/social/console/members/reveal-did", {
      method: "POST", token: fx.member.accessToken, body: { memberId: fx.owner.membership._id },
    });
    assert.equal(reveal.status, 403);
    assert.equal(reveal.body.code, "E_FORBIDDEN");
    assert.equal(reveal.body.error, "The member directory belongs to the network's owner and delegates.");
    // The refused reveal wrote no audit row.
    const trail = (await call(hub.base, "/api/social/console/audit", { token: fx.owner.accessToken })).body.events;
    assert.equal(trail.filter((row) => row.action === "identity_reveal").length, 0);
  } finally {
    await hub.close();
  }
});

test("reveal-did: an unknown or foreign member id is 404 in plain language, and nothing is audited", async () => {
  const fx = await revealFixture();
  const hub = await serve(fx.mod);
  try {
    const unknownMember = await call(hub.base, "/api/social/console/members/reveal-did", {
      method: "POST", token: fx.owner.accessToken, body: { memberId: "mem_nobody" },
    });
    assert.equal(unknownMember.status, 404);
    assert.equal(unknownMember.body.code, "E_MEMBER_NOT_FOUND");
    assert.equal(unknownMember.body.error, "No such member on this network.");
    // A missing member id resolves to nothing — never the first row.
    const noMemberId = await call(hub.base, "/api/social/console/members/reveal-did", {
      method: "POST", token: fx.owner.accessToken, body: {},
    });
    assert.equal(noMemberId.status, 404);
    assert.equal(noMemberId.body.code, "E_MEMBER_NOT_FOUND");
    const trail = (await call(hub.base, "/api/social/console/audit", { token: fx.owner.accessToken })).body.events;
    assert.equal(trail.filter((row) => row.action === "identity_reveal").length, 0);
  } finally {
    await hub.close();
  }
});
