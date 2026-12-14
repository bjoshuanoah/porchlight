// PORCH-185: the app's commissioning progress carrier — the hub is the
// network actor, the client only watches (the family-language mapping lives
// in matter-progress.js too). Pins: publish routes to subscribers verbatim,
// an unsubscribe stops delivery, a broken listener never blocks the rest,
// and malformed envelopes are dropped, never thrown into views.
import test from "node:test";
import assert from "node:assert/strict";
import { matterPhaseLabel, publishMatterProgress, subscribeMatterProgress } from "../src/matter-progress.js";

test("progress publishes to every subscriber and the unsubscribe stops it", () => {
  const seen = [];
  const seenOff = subscribeMatterProgress((event) => seen.push(event));
  const late = [];
  const lateOff = subscribeMatterProgress((event) => late.push(event));
  publishMatterProgress({ homeId: "home-1", candidateId: "dsc_1", phase: "pairing" });
  publishMatterProgress({ homeId: "other-home", candidateId: "dsc_2", phase: "setting-up" });
  lateOff();
  publishMatterProgress({ homeId: "home-1", candidateId: "dsc_1", phase: "confirming" });
  seenOff();
  assert.deepEqual(seen.map((event) => event.phase), ["pairing", "setting-up", "confirming"], "the subscribed listener got its events");
  assert.deepEqual(late.map((event) => event.phase), ["pairing", "setting-up"], "an unsubscribed listener never sees later delivery");
});

test("a throwing listener never blocks the rest of the stream", () => {
  const seen = [];
  subscribeMatterProgress(() => { throw new Error("a broken view"); });
  subscribeMatterProgress((event) => seen.push(event.phase));
  publishMatterProgress({ homeId: "home-1", candidateId: "dsc_1", phase: "confirming" });
  assert.deepEqual(seen, ["confirming"]);
});

test("malformed envelopes are dropped, never thrown — and hub phases map to family language with no PASE/CASE words", () => {
  assert.doesNotThrow(() => {
    publishMatterProgress(null);
    publishMatterProgress({});
    publishMatterProgress({ candidateId: 17 });
  }, "garbage on the wire never reaches a view");
  assert.equal(matterPhaseLabel("pairing"), "Found the device — pairing…");
  assert.equal(matterPhaseLabel("setting-up"), "Paired — setting it up…");
  assert.equal(matterPhaseLabel("confirming"), "Confirming the device's controls…");
  assert.equal(matterPhaseLabel("mystery"), null, "an unmapped phase renders as plain loading, never jargon");
  const mapped = Object.values({ pairing: "pairing", setup: "setting-up", confirming: "confirming" })
    .map((phase) => matterPhaseLabel(phase))
    .join(" ");
  assert.ok(mapped.length > 0 && !/PASE|CASE|attestation|certificate|commission/i.test(mapped),
    "the family-language labels carry no protocol vocabulary");
});
