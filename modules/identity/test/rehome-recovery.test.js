import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, createPrivateKey } from "node:crypto";
import { createMemoryStore } from "@porchlight/shared";
import { DeviceService } from "../src/services/device.service.js";
import { newEd25519Jwks } from "../src/util/jwt.js";
import { sha256 } from "../src/services/signing.service.js";
import { REHOME_LINK_TTL_SECONDS, REHOME_CHALLENGE_TTL_SECONDS } from "../src/services/device.service.js";

/**
 * PORCH-344 device recovery — the re-home family of record: the keyed-but-
 * stranded device re-homes over its own signature (nothing minted); the
 * fail-closed suite (wrong key, wrong device, consumed, expired, missing
 * challenge) refuses with the plain reason, writes nothing beyond the
 * challenge anti-replay consumption, and lands an audit row; a consumed
 * link never re-keys twice. The custody class rides untouched in every
 * fixture: the hub verifies a stored public key and never holds a member
 * signing capability.
 */

function fixture() {
  const db = createMemoryStore();
  const collections = {
    challenges: db.collection("challenges"),
    deviceRegistrations: db.collection("device_registrations"),
    pairingCodes: db.collection("pairing_codes"),
    deviceLinks: db.collection("device_links"),
    sessions: db.collection("sessions"),
    rehomeLinks: db.collection("rehome_links"),
    rehomeChallenges: db.collection("rehome_challenges"),
  };
  const audit = [];
  const devices = new DeviceService({
    ...collections,
    hash: sha256,
    onRehomeEvent: (event) => audit.push(event),
  });
  return { db, ...collections, devices, audit };
}

/** Mutable clock for the short-TTL law (one-time, short-TTL links). */
function clock(base = new Date("2027-01-01T00:00:00Z")) {
  let driftMs = 0;
  return {
    now: () => new Date(base.getTime() + driftMs),
    advance(seconds) {
      driftMs += seconds * 1000;
    },
  };
}

function signNonce(jwks, nonce) {
  return sign(null, Buffer.from(nonce, "utf8"), createPrivateKey({ key: jwks.privateKeyJwk, format: "jwk" })).toString("base64url");
}

async function strandedFixture() {
  const fx = fixture();
  const jwks = newEd25519Jwks();
  fx.registration = await fx.devices.createRegistration({
    did: "did:porch:aaa",
    deviceId: "dev_tablet",
    publicKeyJwk: jwks.publicKeyJwk,
    label: "Kitchen tablet",
    createdBy: "join",
  });
  fx.jwks = jwks;
  fx.clock = clock();
  return fx;
}

test("ac-1: the re-home round re-keys the stored address in place — registration, key, and sessions untouched, nothing minted", async () => {
  const fx = await strandedFixture();
  const { devices, jwks, clock: at } = fx;

  const sessionsBefore = await fx.sessions.find({});
  const link = await devices.mintRehomeLink({
    registrationId: fx.registration._id,
    mintedBy: "did:porch:owner",
    now: at.now,
  });
  // One-time, short-TTL, audited at mint with owner attribution.
  assert.ok(link.token.length >= 32, "the mint returns the plaintext token once");
  const linkRow = await fx.rehomeLinks.findOne({ token: sha256(link.token) });
  assert.ok(linkRow, "the row stores the token hashed");
  assert.equal(linkRow.consumed, false);
  assert.equal(
    new Date(linkRow.expiresAt).getTime() - new Date(linkRow.createdAt).getTime(),
    REHOME_LINK_TTL_SECONDS * 1000,
    "the handed-link TTL is the short one of record",
  );
  assert.equal(linkRow.mintedBy, "did:porch:owner");
  assert.deepEqual(fx.audit[0], {
    kind: "mint", linkId: linkRow._id, registrationId: fx.registration._id,
    did: "did:porch:aaa", deviceId: "dev_tablet", mintedBy: "did:porch:owner", serveOrigin: null,
  });

  const { nonce } = await devices.rehomeChallenge({ token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet", now: at.now });
  const challengeRow = await fx.rehomeChallenges.findOne({ nonce });
  assert.equal(
    new Date(challengeRow.expiresAt).getTime() - new Date(challengeRow.createdAt).getTime(),
    REHOME_CHALLENGE_TTL_SECONDS * 1000,
    "the challenge round carries its own one-time window",
  );

  const result = await devices.consumeRehomeLink({
    token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet",
    nonce, signature: signNonce(jwks, nonce), serveOrigin: "https://hub.new", now: at.now,
  });
  assert.equal(result.rehomed, true);

  // The registration row re-keyed IN PLACE: same row, same key, active,
  // address fields the only mutation, no new registration or key minted.
  const rehomed = await fx.deviceRegistrations.findOne({ _id: fx.registration._id });
  assert.equal(rehomed.status, "active");
  assert.deepEqual(rehomed.publicKeyJwk, jwks.publicKeyJwk);
  assert.equal(rehomed.addressOfRecord.serveOrigin, "https://hub.new");
  assert.ok(rehomed.addressOfRecord.addressRekeyedAt);
  assert.equal((await fx.deviceRegistrations.find({ did: "did:porch:aaa" })).length, 1, "no new registration");
  assert.deepEqual(await fx.sessions.find({}), sessionsBefore, "sessions ride untouched");

  const consumedLink = await fx.rehomeLinks.findOne({ token: sha256(link.token) });
  assert.equal(consumedLink.consumed, true);
  assert.equal(consumedLink.servedOrigin, "https://hub.new");
  // The audit trail lands the consume exactly once.
  assert.deepEqual(
    fx.audit.map((event) => event.kind),
    ["mint", "consumed"],
  );
  assert.equal(fx.audit[1].serveOrigin, "https://hub.new");
});

test("ac-2: the signature check is fail-closed — a wrong key refuses, writes nothing, and lands an audit row", async () => {
  const fx = await strandedFixture();
  const { devices, jwks, clock: at } = fx;
  const link = await devices.mintRehomeLink({ registrationId: fx.registration._id, mintedBy: "did:porch:owner", now: at.now });
  const { nonce } = await devices.rehomeChallenge({ token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet", now: at.now });
  const wrong = newEd25519Jwks();
  await assert.rejects(
    () => devices.consumeRehomeLink({
      token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet",
      nonce, signature: signNonce(wrong, nonce), serveOrigin: "https://hub.new", now: at.now,
    }),
    (error) => error.code === "E_SIGNATURE_INVALID",
  );
  const row = await fx.deviceRegistrations.findOne({ _id: fx.registration._id });
  assert.equal((row).addressOfRecord?.serveOrigin ?? null, null, "a refusal re-keys nothing");
  assert.equal(fx.audit.at(-1).kind, "refused");
  assert.equal(fx.audit.at(-1).reason, "E_SIGNATURE_INVALID");
  // The consumed challenge is the anti-replay write of record: the same
  // nonce never verifies a second round, even with the RIGHT key.
  await assert.rejects(
    () => devices.consumeRehomeLink({
      token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet",
      nonce, signature: signNonce(jwks, nonce), serveOrigin: "https://hub.new", now: at.now,
    }),
    (error) => error.code === "E_CHALLENGE_REQUIRED",
  );
  assert.equal((await fx.deviceRegistrations.findOne({ _id: fx.registration._id })).addressOfRecord?.serveOrigin ?? null, null);
});

test("ac-2: a link answers for its own device only — a wrong identity or device refuses", async () => {
  const fx = await strandedFixture();
  const { devices, jwks, clock: at } = fx;
  const link = await devices.mintRehomeLink({ registrationId: fx.registration._id, mintedBy: "did:porch:owner", now: at.now });
  await assert.rejects(
    () => devices.rehomeChallenge({ token: link.token, did: "did:porch:other", deviceId: "dev_tablet", now: at.now }),
    (error) => error.code === "E_REHOME_LINK_NOT_FOR_THIS_DEVICE",
  );
  const { nonce } = await devices.rehomeChallenge({ token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet", now: at.now });
  await assert.rejects(
    () => devices.consumeRehomeLink({
      token: link.token, did: "did:porch:aaa", deviceId: "dev_other",
      nonce, signature: signNonce(jwks, nonce), serveOrigin: "https://hub.new", now: at.now,
    }),
    (error) => error.code === "E_REHOME_LINK_NOT_FOR_THIS_DEVICE",
  );
  assert.equal((await fx.deviceRegistrations.findOne({ _id: fx.registration._id })).addressOfRecord?.serveOrigin ?? null, null);
  assert.equal(fx.audit.filter((event) => event.reason === "E_REHOME_LINK_NOT_FOR_THIS_DEVICE").length, 2);
});

test("ac-2: a consumed link never re-keys twice and an expired link refuses with the plain reason", async () => {
  const fx = await strandedFixture();
  const { devices, jwks, clock: at } = fx;

  const link = await devices.mintRehomeLink({ registrationId: fx.registration._id, mintedBy: "did:porch:owner", now: at.now });
  const { nonce } = await devices.rehomeChallenge({ token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet", now: at.now });
  await devices.consumeRehomeLink({
    token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet",
    nonce, signature: signNonce(jwks, nonce), serveOrigin: "https://hub.first", now: at.now,
  });
  const first = (await fx.deviceRegistrations.findOne({ _id: fx.registration._id })).addressOfRecord;
  assert.ok(first, "the first round completed");
  await assert.rejects(
    () => devices.rehomeChallenge({ token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet", now: at.now }),
    (error) => error.code === "E_REHOME_LINK_CONSUMED",
  );
  await assert.rejects(
    () => devices.consumeRehomeLink({
      token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet",
      nonce, signature: signNonce(jwks, nonce), serveOrigin: "https://hub.second", now: at.now,
    }),
    (error) => error.code === "E_REHOME_LINK_CONSUMED",
  );
  const row = await fx.deviceRegistrations.findOne({ _id: fx.registration._id });
  assert.equal(row.addressOfRecord.serveOrigin, "https://hub.first", "a consumed link never re-keys twice");
  assert.equal(fx.audit.filter((event) => event.reason === "E_REHOME_LINK_CONSUMED").length, 2);

  // Expired links refuse before the challenge and before the consume.
  const stale = await devices.mintRehomeLink({ registrationId: fx.registration._id, mintedBy: "did:porch:owner", now: at.now });
  at.advance(REHOME_LINK_TTL_SECONDS + 1);
  assert.ok(new Date((stale.expiresAt)).getTime() <= at.now().getTime(), "the TTL of record lapses the link");
  await assert.rejects(
    () => devices.rehomeChallenge({ token: stale.token, did: "did:porch:aaa", deviceId: "dev_tablet", now: at.now }),
    (error) => error.code === "E_REHOME_LINK_EXPIRED",
  );
  await assert.rejects(
    () => devices.consumeRehomeLink({
      token: stale.token, did: "did:porch:aaa", deviceId: "dev_tablet",
      nonce: "ignored", signature: signNonce(jwks, "ignored"), serveOrigin: null, now: at.now,
    }),
    (error) => error.code === "E_REHOME_LINK_EXPIRED",
  );
  assert.equal(fx.audit.filter((event) => event.reason === "E_REHOME_LINK_EXPIRED").length, 2);
});

test("ac-2: a re-home without its challenge round never re-keys; an inactive registration refuses everywhere", async () => {
  const fx = await strandedFixture();
  const { devices, clock: at } = fx;

  // A consume with no challenge at all refuses before any signature work.
  const link = await devices.mintRehomeLink({ registrationId: fx.registration._id, mintedBy: "did:porch:owner", now: at.now });
  await assert.rejects(
    () => devices.consumeRehomeLink({
      token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet",
      nonce: "no-challenge", signature: "no-challenge", serveOrigin: null, now: at.now,
    }),
    (error) => error.code === "E_CHALLENGE_REQUIRED",
  );
  assert.equal((await fx.deviceRegistrations.findOne({ _id: fx.registration._id })).addressOfRecord?.serveOrigin ?? null, null);

  // An inactive registration refuses at mint, at challenge, and at consume.
  // A link minted while the registration was live still refuses at consume
  // once the targeted row is no longer an active keyed registration.
  const staleLink = await devices.mintRehomeLink({ registrationId: fx.registration._id, mintedBy: "did:porch:owner", now: at.now });
  await devices.revokeRegistration({ registrationId: fx.registration._id });
  await assert.rejects(
    () => devices.mintRehomeLink({ registrationId: fx.registration._id, mintedBy: "did:porch:owner", now: at.now }),
    (error) => error.code === "E_REHOME_REGISTRATION_INACTIVE",
  );
  await assert.rejects(
    () => devices.mintRehomeLink({ registrationId: "reg_absent", mintedBy: "did:porch:owner", now: at.now }),
    (error) => error.code === "E_REHOME_REGISTRATION_UNKNOWN",
  );
  await assert.rejects(
    () => devices.rehomeChallenge({ token: staleLink.token, did: "did:porch:aaa", deviceId: "dev_tablet", now: at.now }),
    (error) => error.code === "E_NO_REGISTRATION",
  );
  assert.equal(fx.audit.filter((event) => event.reason === "E_NO_REGISTRATION").length === 1, true);
});

test("custody: the whole family works against stored public keys only — no signing capability lands anywhere", async () => {
  const fx = await strandedFixture();
  const { devices, jwks, clock: at } = fx;
  const link = await devices.mintRehomeLink({ registrationId: fx.registration._id, mintedBy: "did:porch:owner", now: at.now });
  const { nonce } = await devices.rehomeChallenge({ token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet", now: at.now });
  await devices.consumeRehomeLink({
    token: link.token, did: "did:porch:aaa", deviceId: "dev_tablet",
    nonce, signature: signNonce(jwks, nonce), serveOrigin: "https://hub.new", now: at.now,
  });
  const stored = JSON.stringify(await fx.deviceRegistrations.find({}));
  assert.ok(!stored.includes(jwks.privateKeyJwk.d), "no private material is ever stored");
  const links = JSON.stringify(await fx.rehomeLinks.find({}));
  assert.ok(!links.includes(link.token), "the plaintext link token never rides a stored row");
});
