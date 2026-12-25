// record-seam-contract.test.ts — PORCH-314: the member_kv record seam's real
// BsonError bounds, pinned against the bson serialization bound the live hub
// raised (the s000008-87867819 wedge: ERR_OUT_OF_RANGE, bound 17825792 =
// 17 MiB, received 17825794). The recorded trigger shape FAILS at the bound;
// the capped record shape the runtime now writes SERIALIZES — and the cap
// rides under both the 17 MiB common serialization buffer and bson's
// 16,777,216-byte document limit.

import { test } from "node:test";
import assert from "node:assert/strict";

import { BSON } from "mongodb";
import { capToolRecord, TOOL_RECORD_TEXT_CAP } from "@porchlight/agent-runtime";

/** The recorded trigger shape of s000008-87867819 (PORCH-316's evidence of record): one get_session_messages tool entry with entry text 22,377,198 chars, stored as one member_kv document. */
function recordedWedgeDocument(): Record<string, unknown> {
	const head = JSON.stringify({
		ok: true,
		result: { session: "s000008-87867819", topics: [{ topicId: "t1", topic: "general", messages: [{ role: "agent", text: "x" }] }] },
	});
	const text = `${head}${"_".repeat(Math.max(22_377_198 - head.length, 0))}`;
	const entry = {
		id: "e000032413",
		role: "tool",
		text,
		topic: "general",
		at: "2026-12-24T00:00:00.000Z",
		session: "s000008-87867819",
		tool: "get_session_messages",
		args: { sessionId: "s000008-87867819" },
	};
	return { _id: "entry:e000032413", value: entry };
}

test("the recorded trigger shape throws the verbatim out-of-range write at the 17 MiB bound", () => {
	try {
		BSON.serialize(recordedWedgeDocument() as never);
		assert.fail("the recorded trigger shape must not serialize");
	} catch (err) {
		assert.ok(err instanceof RangeError, `a RangeError of record, got: ${(err as Error)?.name}`);
		assert.equal((err as { code?: string }).code, "ERR_OUT_OF_RANGE");
		const message = (err as Error).message;
		assert.match(message, /17825792/, "the 17 MiB bound of record renders in the throw");
		assert.match(message, /out of range/, "the out-of-range write family of record renders in the throw");
	}
});

test("the record cap rides well under both real bounds and its shape serializes", () => {
	assert.ok(TOOL_RECORD_TEXT_CAP < 16_777_216, `the cap ${TOOL_RECORD_TEXT_CAP} rides under bson's 16,777,216-byte document limit`);
	assert.ok(TOOL_RECORD_TEXT_CAP < 17_825_792, `the cap ${TOOL_RECORD_TEXT_CAP} rides under the 17 MiB common serialization buffer`);
	const oversized = { ok: true, result: { session: "s000008-87867819", topics: [{ topic: "general", messages: [{ role: "agent", text: "z".repeat(TOOL_RECORD_TEXT_CAP + 1024) }] }] } };
	const capped = capToolRecord(oversized) as Record<string, unknown>;
	assert.ok(capped, "an oversized outcome is capped before the record write");
	const entry = {
		id: "e000033001",
		role: "tool",
		text: JSON.stringify(capped),
		topic: "general",
		at: "2026-12-24T00:00:00.000Z",
		session: "s000008-87867819",
		tool: "get_session_messages",
		args: { sessionId: "s000008-87867819" },
	};
	const bytes = BSON.serialize({ _id: "entry:e000033001", value: entry } as never);
	assert.ok(bytes.length < 16_777_216, `the capped member_kv document serializes (${bytes.length} bytes, under the document limit)`);
});
