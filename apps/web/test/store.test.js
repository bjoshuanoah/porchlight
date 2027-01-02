import test from "node:test";
import assert from "node:assert/strict";
import { cachedTimeline, hiddenPosts, hidePost, unhidePost, saveTimeline, readConnections, saveConnections, rehomeConnectionState } from "../src/store.js";

function storage() {
  const entries = new Map();
  return { getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) };
}

test("hidden items stay isolated by hub origin and survive re-opening the app", () => {
  const local = storage();
  hidePost(local, "https://family.example", "https://family.example:post-1");
  assert.equal(hiddenPosts(local, "https://family.example").has("https://family.example:post-1"), true);
  assert.equal(hiddenPosts(local, "https://cousins.example").size, 0);
});

test("showing a hidden item again removes exactly that item and nothing else", () => {
  const local = storage();
  hidePost(local, "https://family.example", "https://family.example:post-1");
  hidePost(local, "https://family.example", "https://family.example:post-2");
  const shown = unhidePost(local, "https://family.example", "https://family.example:post-1");
  assert.equal(shown.has("https://family.example:post-1"), false);
  assert.equal(shown.has("https://family.example:post-2"), true);
  assert.equal(hiddenPosts(local, "https://family.example").size, 1);
  assert.equal(hiddenPosts(local, "https://cousins.example").size, 0);
});

test("saved timeline expires and never leaks to another origin", () => {
  const local = storage();
  saveTimeline(local, "https://family.example", [{ _id: "post-1" }], 1000);
  assert.deepEqual(cachedTimeline(local, "https://family.example", 1999, 1000), [{ _id: "post-1" }]);
  assert.deepEqual(cachedTimeline(local, "https://family.example", 2000, 1000), []);
  assert.deepEqual(cachedTimeline(local, "https://cousins.example", 1500, 1000), []);
});

test("connections remain scoped to the hosting hub", () => {
  const local = storage();
  saveConnections(local, "https://family.example", [{ url: "https://family.example", token: "member" }]);
  assert.equal(readConnections(local, "https://family.example")[0].token, "member");
  assert.deepEqual(readConnections(local, "https://cousins.example"), []);
});

test("the re-home re-key moves one connection in place: tokens ride, the dead origin row leaves, the url re-points (PORCH-344)", () => {
  const local = storage();
  saveConnections(local, "https://old.example", [
    { identity: { id: "did:porch:aaa", name: "Sophie" }, url: "https://old.example", identityToken: "t1", token: "m1" },
    { identity: { id: "did:porch:bbb", name: "June" }, url: "https://old.example", identityToken: "t2" },
  ]);
  saveConnections(local, "https://new.example", [
    { identity: { id: "did:porch:ccc", name: "Brian" }, url: "https://new.example" },
  ]);
  saveTimeline(local, "https://old.example:did:porch:aaa", [{ _id: "post-1" }], 1000);
  const result = rehomeConnectionState(local, "https://old.example", "https://new.example", "did:porch:aaa");
  assert.ok(result, "a held connection moves");
  // The dead origin keeps only its other member; the arriving row carries
  // its tokens (sessions survive) and names the hub's new address.
  assert.deepEqual(readConnections(local, "https://old.example").map((row) => row.identity.id), ["did:porch:bbb"]);
  const moved = readConnections(local, "https://new.example").find((row) => row.identity?.id === "did:porch:aaa");
  assert.equal(moved.url, "https://new.example");
  assert.equal(moved.identityToken, "t1", "the identity session was never invalidated");
  assert.equal(moved.token, "m1", "the membership tokens ride");
  assert.deepEqual(readConnections(local, "https://new.example").map((row) => row.identity.id), ["did:porch:ccc", "did:porch:aaa"]);
  assert.deepEqual(cachedTimeline(local, "https://new.example:did:porch:aaa", 1999, 1000), [{ _id: "post-1" }], "the timeline cache copies across");
});

test("the re-home re-key overprints a stale arriving row for the same identity and reports when there is nothing to move", () => {
  const local = storage();
  saveConnections(local, "https://old.example", [{ identity: { id: "did:porch:aaa" }, url: "https://old.example" }]);
  saveConnections(local, "https://new.example", [{ identity: { id: "did:porch:aaa" }, url: "https://new.example", stale: true }]);
  const result = rehomeConnectionState(local, "https://old.example", "https://new.example", "did:porch:aaa");
  assert.equal(result.from.length, 0, "the dead origin drains");
  assert.equal(readConnections(local, "https://new.example").length, 1, "one row per identity, never a duplicate");
  assert.equal(readConnections(local, "https://new.example")[0].stale, undefined);

  const empty = storage();
  assert.equal(rehomeConnectionState(empty, "https://old.example", "https://new.example", "did:porch:xxx"), null, "no connection row: nothing moved, nothing lost");
  assert.deepEqual(readConnections(empty, "https://new.example"), []);
});
