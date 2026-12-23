import { test } from "node:test";
import assert from "node:assert/strict";
import { fullName, joinNameErrors, resumedDetail } from "../src/setup-state.js";
// PORCH-304: the stage mapping of record is currentSetupStep (setup-model.js)
// — one shared record, two front doors; the retired wizard-only mapping moves
// alongside it in test/setup-model.test.js.

test("first and last names compose the family-facing name", () => {
  assert.equal(fullName("Brian", "Noah"), "Brian Noah");
  assert.equal(fullName("  Brian ", ""), "Brian");
  assert.equal(fullName(), "");
});

test("a submit missing a name shows the error on that empty field (PORCH-024)", () => {
  const both = joinNameErrors("", "");
  assert.equal(both.first, "Add your first name — this is who your family sees.");
  assert.equal(both.last, "Add your last name — this is who your family sees.");

  const firstOnly = joinNameErrors("Brian", "   ");
  assert.equal(firstOnly.first, "");
  assert.equal(firstOnly.last, "Add your last name — this is who your family sees.");

  const lastOnly = joinNameErrors("  ", "Noah");
  assert.equal(lastOnly.first, "Add your first name — this is who your family sees.");
  assert.equal(lastOnly.last, "");

  const complete = joinNameErrors("Brian", "Noah");
  assert.deepEqual(complete, { first: "", last: "" }, "a complete form carries no field errors");
});

test("resumed-setup copy never renders a data dump", () => {
  assert.equal(resumedDetail('quota settings: {"storageCeilingMb":1024}'), "Setup paused here earlier. Nothing was lost — continue below.");
  assert.equal(resumedDetail('network "Family" created'), 'Setup paused here earlier: network "Family" created. Continue below — nothing was lost.');
  assert.equal(resumedDetail(""), "");
  assert.equal(resumedDetail(null), "");
});