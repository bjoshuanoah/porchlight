// conversation-record-seam.test.js — PORCH-314: the never-silent record-seam
// degradation. The out-of-range/BSON bound family the member_kv write raised
// (the s000008-87867819 wedge: ERR_OUT_OF_RANGE, bound 17825792, received
// 17825794) composes as its own named degradation with plain family
// language — the driver's raw copy never leaks on the member's pane, and
// the member's own words stay on the record.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { classifyRecordSeam } from "../src/services/conversation.service.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";

/** A provider that calls the notes tool, then composes. */
function toolProvider() {
  let calls = 0;
  return {
    name: "stub-local",
    providerClass: "local-server",
    complete: async () => {
      calls++;
      if (calls === 1) return { text: "", toolCalls: [{ name: "notes", args: { mode: "read" } }] };
      return { text: "settled after the tool step", modelId: "stub-local" };
    },
  };
}

/** The storage seam of record under the recorded failure: tool-row writes raise the driver's out-of-range family. */
class OutOfRangeBackend extends MapBackend {
  async set(key, value) {
    if (value && typeof value === "object" && value.role === "tool") {
      const err = new RangeError('The value of "offset" is out of range. It must be >= 0 && <= 17825792. Received 17825794.');
      err.code = "ERR_OUT_OF_RANGE";
      throw err;
    }
    return super.set(key, value);
  }
}

async function setupHub({ backend, emit }) {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: backend,
    conversationEmit: (did, event) => emit({ did, event }),
    inferenceProviders: { "local-server": toolProvider() },
  });
  const profile = await hub.mod.profileService.define({
    actorDid: ADMIN,
    isAdmin: true,
    name: "Family GLM",
    providerClass: "local-server",
    modelId: "glm-5.3",
    endpointRef: "endpoint_secret_ref",
  });
  await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await hub.mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  return hub;
}

test("classifyRecordSeam: the out-of-range and BSON bound families name the record-seam degradation — other families stay theirs", () => {
  const rangeError = new RangeError('The value of "offset" is out of range. It must be >= 0 && <= 17825792. Received 17825794.');
  rangeError.code = "ERR_OUT_OF_RANGE";
  const seam = classifyRecordSeam(rangeError);
  assert.ok(seam, "the recorded wedge family classifies");
  assert.equal(seam.code, "E_RECORD_SEAM", "the named degradation class of record");
  assert.match(seam.message, /E_RECORD_SEAM/);
  assert.match(seam.message, /Your message stays on this conversation's record/);
  assert.doesNotMatch(seam.message, /ERR_OUT_OF_RANGE|offset/i, "the raw driver copy never renders through the seam's own message");

  const codeLessRange = new RangeError('The value of "offset" is out of range. It must be >= 0 && <= 17825792.');
  assert.ok(classifyRecordSeam(codeLessRange), "a code-less out-of-range RangeError still classifies by family");

  assert.ok(classifyRecordSeam(new Error("BSONObjectTooLarge: Size 22377198 is larger than MaxDocumentSize 16777216")), "the size-bound family classifies");
  assert.equal(classifyRecordSeam(new Error("connection refused")), null);
  assert.equal(classifyRecordSeam(null), null);
});

test("PORCH-314: an out-of-range record write renders the named family degradation — never the raw ERR_OUT_OF_RANGE block", async () => {
  const streamed = [];
  const { mod } = await setupHub({ backend: new OutOfRangeBackend(), emit: (row) => streamed.push(row) });

  await assert.rejects(() => mod.conversationService.send({ did: MEMBER, text: "say hi" }));
  const events = streamed.map((row) => row.event);
  const degradation = events.find((event) => event.type === "conversation.degradation");
  const turnEnd = events.find((event) => event.type === "conversation.turn_end");
  assert.ok(degradation, "the named degradation rode the pane envelope");
  assert.ok(turnEnd, "the activity fold still settles honestly");
  assert.equal(degradation.code, "E_RECORD_SEAM", "the record-seam family carries its own class");
  assert.match(degradation.message, /E_RECORD_SEAM/);
  assert.match(degradation.message, /Your message stays on this conversation's record/);
  assert.doesNotMatch(degradation.message, /ERR_OUT_OF_RANGE/, "the driver's raw code never leaks");
  assert.doesNotMatch(degradation.message, /offset/i, "the driver's raw offset copy never leaks");
  assert.equal(turnEnd.reason, "settled");
  assert.equal(turnEnd.empty, true);
  assert.ok(events.indexOf(degradation) < events.indexOf(turnEnd), "the degradation renders before the empty settle");
  // The member's own words stay on the record (the user row landed before
  // the failing tool-row write; no reply row was invented).
  const entries = (await mod.conversationService.surface(MEMBER)).entries;
  assert.deepEqual(
    entries.filter((entry) => entry.role === "user").map((entry) => entry.text),
    ["say hi"],
  );
  assert.equal(entries.some((entry) => entry.role === "agent"), false, "no reply row was invented for the dead record write");
});

test("PORCH-314: a size-bound record write names the same family on the member's pane", async () => {
  const streamed = [];
  class TooLargeBackend extends MapBackend {
    async set(key, value) {
      if (value && typeof value === "object" && value.role === "tool") {
        throw new Error("BsonError: BSON document too large for serialization — object to serialize too large");
      }
      return super.set(key, value);
    }
  }
  const { mod } = await setupHub({ backend: new TooLargeBackend(), emit: (row) => streamed.push(row) });
  await assert.rejects(() => mod.conversationService.send({ did: MEMBER, text: "say hi" }));
  const degradation = streamed.map((row) => row.event).find((event) => event.type === "conversation.degradation");
  assert.equal(degradation.code, "E_RECORD_SEAM");
  assert.doesNotMatch(degradation.message, /BsonError|too large for serialization/i, "the raw size-bound copy never leaks");
});
