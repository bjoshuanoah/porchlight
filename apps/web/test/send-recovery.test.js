import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTH_REFUSAL_CODE,
  credentialAgeMs,
  restoredDraftAfterAck,
  sendNeedsFreshCredentials,
  sendWithCredentialSeam,
} from "../src/send-recovery.js";

const CONNECTION = (identityToken, renewedAt) => ({
  url: "https://hub.example",
  identity: { id: "did:porchlight:brian", name: "Brian" },
  deviceId: "dev_1",
  token: "membership-1",
  identityToken,
  renewedAt,
});

test("credentialAgeMs and sendNeedsFreshCredentials read the stored stamp, never a guess", () => {
  const now = 1_800_000_000_000;
  // A fresh set (minted 60s ago) never needs a pre-send mint.
  const fresh = CONNECTION("id-token-1", now - 60_000);
  assert.equal(credentialAgeMs(fresh, now), 60_000);
  assert.equal(sendNeedsFreshCredentials(fresh, { now }), false);
  // Inside the TTL but inside the one-minute margin: the send must mint
  // before presenting — an expiring set can still refuse.
  assert.equal(sendNeedsFreshCredentials(fresh, { now: now + 9 * 60_000 }), true);
  // No stamp and no token: unpresentable staleness, never a guessed age.
  assert.equal(credentialAgeMs(null, now), Number.POSITIVE_INFINITY);
  assert.equal(sendNeedsFreshCredentials({}, { now }), false, "presenting nothing is not freshness — the send simply goes and names whatever the hub answers");
});

test("a stale set mints BEFORE the send; a fresh set never delays it", async () => {
  const now = 1_800_000_000_000;
  const order = [];
  const ack = await sendWithCredentialSeam({
    message: { text: "hello" },
    send: async (message) => {
      order.push(`send:${message.text}`);
      return { ok: true };
    },
    renew: async (args) => {
      order.push(`renew:${args?.force ?? false}`);
      return true;
    },
    recover: async () => {
      order.push("recover");
      return null;
    },
    readConnection: () => CONNECTION("id-token-1", now - 9.5 * 60_000),
    now: () => now,
  });
  assert.deepEqual(order, ["renew:false", "send:hello"], "an expiring set re-credentials before the send presents it");
  assert.deepEqual(ack, { ok: true });

  const freshOrder = [];
  await sendWithCredentialSeam({
    message: { text: "hello" },
    send: async () => {
      freshOrder.push("send");
      return { ok: true };
    },
    renew: async () => {
      freshOrder.push("renew");
      return true;
    },
    recover: async () => null,
    readConnection: () => CONNECTION("id-token-1", now - 60_000),
    now: () => now,
  });
  assert.deepEqual(freshOrder, ["send"], "the idle fresh path stays free: no mint, no recovery, one send");
});

test("a refused send runs ONE custody recovery and retries once — the gate never reaches the member as a re-send demand", async () => {
  const now = 1_800_000_000_000;
  const fresh = () => CONNECTION("id-token-1", now - 60_000);
  const events = [];
  let sendCount = 0;
  const ack = await sendWithCredentialSeam({
    message: { text: "hello" },
    send: async () => {
      sendCount += 1;
      return sendCount === 1 ? { ok: false, code: AUTH_REFUSAL_CODE, message: "refused" } : { ok: true, steered: false };
    },
    renew: async () => {
      events.push("renew");
      return false;
    },
    recover: async ({ connection, error }) => {
      events.push(`recover:${connection.identityToken}:${error.status}`);
      return { ...connection, identityToken: "id-token-2" };
    },
    readConnection: () => fresh(),
    now: () => now,
  });
  assert.deepEqual(ack, { ok: true, steered: false }, "the retried send lands — the member's words ride one silent recovery");
  assert.equal(sendCount, 2);
  assert.deepEqual(events, ["recover:id-token-1:401"], "recovery rides the identity plane the send presented, and the stale-set pre-mint never fired for a fresh set");
});

test("a terminal refusal surfaces honestly: no retry when recovery publishes nothing, never a second send", async () => {
  const now = 1_800_000_000_000;
  let sendCount = 0;
  const ack = await sendWithCredentialSeam({
    message: { text: "hello" },
    send: async () => {
      sendCount += 1;
      return { ok: false, code: AUTH_REFUSAL_CODE, message: "This device isn't connected to your family's hub right now — reconnect it to reach your agent." };
    },
    renew: async () => false,
    recover: async () => null,
    readConnection: () => CONNECTION("id-token-1", now - 60_000),
    now: () => now,
  });
  assert.equal(ack.ok, false);
  assert.equal(ack.code, AUTH_REFUSAL_CODE);
  assert.equal(sendCount, 1, "the one recovery resolved nothing: the refusal is what survives, named, never a re-send loop");
});

test("a non-auth refusal is never a recovery trigger", async () => {
  const now = 1_800_000_000_000;
  let recoverCount = 0;
  const ack = await sendWithCredentialSeam({
    message: { text: "hello" },
    send: async () => ({ ok: false, code: "E_AGENT_CHAT_UNAVAILABLE", message: "unavailable" }),
    renew: async () => false,
    recover: async () => {
      recoverCount += 1;
      return null;
    },
    readConnection: () => CONNECTION("id-token-1", now - 60_000),
    now: () => now,
  });
  assert.equal(ack.code, "E_AGENT_CHAT_UNAVAILABLE");
  assert.equal(recoverCount, 0);
});

test("restoredDraftAfterAck: a refused send re-arms the exact text and never clobbers a newer draft", () => {
  const refused = { ok: false, code: AUTH_REFUSAL_CODE };
  assert.equal(restoredDraftAfterAck(refused, "", "my words"), "my words");
  assert.equal(restoredDraftAfterAck(refused, "   ", "my words"), "my words");
  // The member composed something new while the send was settling: their
  // newer words win, the older text is served by the conversation's own
  // recovery, never typed over.
  assert.equal(restoredDraftAfterAck(refused, "newer draft", "my words"), null);
  // An accepted (or absent) ack restores nothing — the words are landing.
  assert.equal(restoredDraftAfterAck({ ok: true }, "", "my words"), null);
  assert.equal(restoredDraftAfterAck(null, "", "my words"), null);
  assert.equal(restoredDraftAfterAck(refused, "", ""), null);
});
