import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJoinCode, parseDeviceGrant, readJoinQuery, splitJoinLink, hubOrigin, joinLinkMismatch, verifyFailure, FAILURE_STATES, parseRehomeGrant, rehomeTokenFromInput } from "../src/frontdoor.js";

test("join and device links parse their embedded one-time values", () => {
  assert.equal(parseJoinCode("/join/inv-code_123"), "inv-code_123");
  assert.equal(parseJoinCode("/join/"), "");
  assert.equal(parseJoinCode("/timeline"), "");
  assert.equal(parseDeviceGrant("/device-link/dl-grant-token"), "dl-grant-token");
  assert.equal(parseDeviceGrant("/device-link"), "");
  assert.equal(parseDeviceGrant("/join/x"), "");
});

test("the invite id rides the query string too (PORCH-023)", () => {
  assert.equal(readJoinQuery("?invite=inv-code_123"), "inv-code_123");
  assert.equal(readJoinQuery("?code=fallback_123"), "fallback_123");
  assert.equal(readJoinQuery("?invite=primary&code=other"), "primary");
  assert.equal(readJoinQuery(""), "");
  assert.equal(readJoinQuery("?unrelated=x"), "");
  // The qs shape skips entry: pasted or landed, it splits into both fields.
  assert.deepEqual(splitJoinLink("https://porchlight.home/join?invite=inv-code_123"), { url: "https://porchlight.home", code: "inv-code_123" });
  assert.deepEqual(splitJoinLink("https://porchlight.home?invite=inv-code_123"), { url: "https://porchlight.home", code: "inv-code_123" });
  assert.equal(splitJoinLink("https://example.com/other/x?invite=inv-code_123"), null);
});

test("a landing invite names its hub mismatch only across origins (PORCH-023)", () => {
  const visited = "https://visited.example";
  assert.deepEqual(
    joinLinkMismatch("https://noahfamily.example/join/inv_1", visited),
    { named: "https://noahfamily.example", visited, joinUrl: "https://noahfamily.example/join/inv_1" },
  );
  assert.equal(joinLinkMismatch("https://visited.example/join/inv_1", visited), null);
  // A relative joinUrl names no hub — the invite recorded no URL.
  assert.equal(joinLinkMismatch("/join/inv_1", visited), null);
  assert.equal(joinLinkMismatch("", visited), null);
  assert.equal(joinLinkMismatch(undefined, visited), null);
  // A wrong path on the same host still compares as that host (pathname is
  // not part of a hub's identity) — only the origin is the network.
  assert.equal(joinLinkMismatch("https://visited.example/other", visited), null);
});

test("a pasted join link fills both front-door fields", () => {
  assert.deepEqual(splitJoinLink("https://porchlight.home/join/someinvitecode"), { url: "https://porchlight.home", code: "someinvitecode" });
  assert.deepEqual(splitJoinLink("  https://hub.family:8443/join/c%20oded  "), { url: "https://hub.family:8443", code: "c oded" });
  assert.equal(splitJoinLink("https://example.com/other/x"), null);
  assert.equal(splitJoinLink("not a link"), null);
  assert.equal(splitJoinLink("https://example.com/join/"), null);
});

test("hub addresses reduce to their origin or name the failure", () => {
  assert.equal(hubOrigin(" https://porchlight.example:8443 "), "https://porchlight.example:8443");
  assert.equal(hubOrigin("http://localhost:4000"), "http://localhost:4000");
  assert.throws(() => hubOrigin("nonsense"), TypeError);
  assert.throws(() => hubOrigin("ftp://hub.example"), TypeError);
});

test("verification failures name their state in plain language", () => {
  // Hub answered the front-door route with a typed invite failure.
  assert.equal(verifyFailure({ code: "E_INVITE_NOT_FOUND", body: { valid: false, code: "E_INVITE_NOT_FOUND" } }), "invalid");
  assert.equal(verifyFailure({ body: { valid: false, code: "E_INVITE_REVOKED" } }), "revoked");
  assert.equal(verifyFailure({ body: { valid: false, code: "E_INVITE_EXHAUSTED" } }), "used");
  // The verify route does not exist at that address.
  assert.equal(verifyFailure({ status: 404, body: {} }), "wrongUrl");
  // Transport failure — the hub is unreachable.
  assert.equal(verifyFailure(new TypeError("Failed to fetch")), "unreachable");
  // 200-but-not-a-Porchlight-front-door answer.
  assert.equal(verifyFailure({ body: {} }), "wrongUrl");
  assert.ok(FAILURE_STATES.includes("invalid") && FAILURE_STATES.includes("wrongUrl"));
});
test("a re-home link token parses from its deep path or a pasted full link (PORCH-344)", () => {
  assert.equal(parseRehomeGrant("/re-home/rh-abc123"), "rh-abc123");
  assert.equal(parseRehomeGrant("/re-home/rh-a%2Fb"), "rh-a/b");
  assert.equal(parseRehomeGrant("/re-home/"), "");
  assert.equal(parseRehomeGrant("/timeline"), "");
  assert.equal(parseRehomeGrant("/join/inv_1"), "");
  // The pasted form carries the hub's CURRENT origin in its URL part; only
  // the token is needed (the stranded device is already at the new home).
  assert.equal(rehomeTokenFromInput("https://hub.new/re-home/rh-abc123"), "rh-abc123");
  assert.equal(rehomeTokenFromInput("https://hub.new/re-home/"), "");
  assert.equal(rehomeTokenFromInput("/re-home/rh-abc123"), "rh-abc123");
  assert.equal(rehomeTokenFromInput("rh-abc123"), "rh-abc123");
  // Anything ambiguous is no token at all, never a guess.
  assert.equal(rehomeTokenFromInput("https://hub.new/device-link/dl_1"), "");
  assert.equal(rehomeTokenFromInput("a/b"), "");
  assert.equal(rehomeTokenFromInput("two tokens"), "");
  assert.equal(rehomeTokenFromInput("  "), "");
  assert.equal(rehomeTokenFromInput(12), "");
});
