// PORCH-304: the two-path setup model — resume discipline, earned states,
// checker attribution, and the Continue-with-standard-setup affordance.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ACCESS_DECISIONS,
  PROVIDER_REFUSAL_CODES,
  SETUP_PATHS,
  accessStateOf,
  assistantUnlocked,
  checkerLabel,
  currentSetupStep,
  providerRefused,
  rowIsFailure,
  stepCompleted,
} from "../src/setup-model.js";

const status = (steps, extra = {}) => ({ steps, ...extra });

test("the two front doors are the only paths of record", () => {
  assert.deepEqual([...SETUP_PATHS].sort(), ["assisted", "wizard"]);
});

test("mid-setup switches resume at the first incomplete step — a completed step never re-runs", () => {
  // Nothing complete: the flow starts at the network name.
  assert.equal(currentSetupStep(status({})), "network");
  assert.equal(currentSetupStep(null), "network");
  // The network recorded on the wizard door: switching to the assisted
  // door resumes at the who-you-are step — never a re-run of the network.
  assert.equal(
    currentSetupStep(status({ network: { status: "complete" } })),
    "account",
  );
  assert.equal(
    currentSetupStep(status({ network: { status: "complete" }, account: { status: "complete" } })),
    "model",
  );
  assert.equal(
    currentSetupStep(status({
      network: { status: "complete" },
      account: { status: "complete" },
      model: { status: "complete" },
    })),
    "remote-access",
  );
  assert.equal(
    currentSetupStep(status({
      network: { status: "complete" },
      account: { status: "complete" },
      model: { status: "complete" },
      "remote-access": { status: "complete" },
    })),
    "landed",
  );
});

test("a failed gating step never reads as complete — resume lands on the failed step", () => {
  assert.equal(currentSetupStep(status({ network: { status: "failed" }, account: { status: "complete" } })), "network");
  assert.equal(stepCompleted(status({ network: { status: "failed" } }), "network"), false);
});

test("the assisted door unlocks only once a tested model stands behind the hub", () => {
  assert.equal(assistantUnlocked(status({
    network: { status: "complete" }, account: { status: "complete" },
  }), []), false, "no recorded model step, no unlock");
  assert.equal(assistantUnlocked(status({
    network: { status: "complete" },
    account: { status: "complete" },
    model: { status: "complete" },
  }), []), true, "the recorded model step unlocks");
  assert.equal(assistantUnlocked(status({}), [
    { key: "connected-model", state: "connected" },
  ]), true, "a live connected-model row unlocks");
  assert.equal(assistantUnlocked(status({}), [
    { key: "connected-model", state: "not-connected" },
  ]), false);
});

test("the Continue-with-standard-setup affordance renders beside the provider refusals only", () => {
  for (const code of PROVIDER_REFUSAL_CODES) assert.equal(providerRefused(code), true);
  assert.equal(providerRefused("E_TORCH_PROVIDER_NOT_READY"), true, "the gate refusal of record");
  assert.equal(providerRefused("E_NOT_PERMITTED"), false);
  assert.equal(providerRefused(null), false);
});

test("earned states only: transient and optional states never render as failure", () => {
  assert.equal(rowIsFailure({ state: "failed" }), true);
  assert.equal(rowIsFailure({ state: "down" }), true);
  assert.equal(rowIsFailure({ state: "connected-unreachable" }), true);
  assert.equal(rowIsFailure({ state: "not-configured" }), false, "the earned none state");
  assert.equal(rowIsFailure({ state: "not-connected" }), false, "the optional model step");
  assert.equal(rowIsFailure({ state: "member-choice" }), false);
  assert.equal(rowIsFailure({ state: "awaiting-tunnel" }), false, "a decision awaiting its machinery");
  assert.equal(rowIsFailure({ state: "unverified" }), false, "a transient probe state");
  assert.equal(rowIsFailure(null), false);
});

test("every verdict renders attributed to its checker", () => {
  assert.equal(checkerLabel("wizard"), "Built-in check");
  assert.equal(checkerLabel("assisted"), "the assistant");
  assert.equal(checkerLabel("assisted", "Torch"), "Torch");
  assert.equal(checkerLabel("system"), "Hub system");
});

test("the remote-access families are the three declared states", () => {
  assert.deepEqual(ACCESS_DECISIONS.map((option) => option.decision), ["tunnel", "alternative", "not-configured"]);
  // The recorded decision falls back to the earned not-configured state.
  assert.equal(accessStateOf({}), "not-configured");
  assert.equal(accessStateOf({ access: { decision: "tunnel" } }), "tunnel");
  assert.equal(accessStateOf({ access: { decision: "not-configured" } }), "not-configured");
});
