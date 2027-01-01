// important-info-facts.test.js — PORCH-268 (pair 7): the durable
// important-info facts seam the member settings surface reads and writes.
// The runtime's facts store is the ONE store: the engine's important_info
// tool family writes set/get/list rows on it (the tool family of record,
// unchanged — no remove mode exists in the family, ever), and the member
// editor's read/edit/removal ride the entity's own accessors (the only
// delete path the store carries). Rows carry the entry shape of record
// and stable, backend-order-free listing.

import { test } from "node:test";
import assert from "node:assert/strict";

import { AgentRuntime, MapBackend, SESSION_DEFAULT } from "../src/index.js";
import { MEMORY_TOOLS } from "../src/memory-tools.js";

const inferenceDouble = {
	name: "stub",
	providerClass: "local-server",
	complete: async () => ({ text: "settled answer", modelId: "glm-5.3" }),
};

test("the facts store reads stable and full-fidelity: the engine tool's rows ride as {key, value, at} and the member editor's rows carry attribution", async () => {
	const runtime = new AgentRuntime({ inference: inferenceDouble, backend: new MapBackend(), engine: { windowSize: 60, floor: 5, driftBatchSize: 5, summarizeDebounceMs: 0 } });
	const entity = runtime.agentFor("member-1");

	// The tool family of record (unchanged): set/get/list rows, exactly as
	// the shipped machinery writes them.
	await entity.engine.executeMemoryTool("important_info", { mode: "set", key: "sister's birthday", value: "Dec 24" }, { session: SESSION_DEFAULT });
	await entity.engine.executeMemoryTool("important_info", { mode: "set", key: "nov2026 decision", value: "keep the porch gate latched" }, { session: SESSION_DEFAULT });
	const list = await entity.engine.executeMemoryTool("important_info", { mode: "list" }, { session: SESSION_DEFAULT });
	assert.deepEqual(
		new Set(list.facts.map((row) => JSON.stringify([row.key, row.value]))),
		new Set([
			JSON.stringify(["nov2026 decision", "keep the porch gate latched"]),
			JSON.stringify(["sister's birthday", "Dec 24"]),
		]), "tool rows read what was set — the listing never rides the backend's own order");

	// The member editor's read accessor reads the SAME rows (one store).
	const mine = await entity.importantInfo();
	assert.deepEqual(mine.map((row) => row.key).sort(), ["nov2026 decision", "sister's birthday"]);
	assert.equal(mine.find((row) => row.key === "sister's birthday").addedBy, undefined, "tool rows carry no attribution field — the projection names them agent writes");

	// The member's own edit: attribution + edit time; the creation stamp
	// (`at`) is never rewritten. The edit stamp rides the machine clock's
	// future (never a hard-coded instant — 2027-01-01T10:00:00.000Z passed
	// the clock today and time-bombed the pin).
	const memberEditStamp = new Date(Date.now() + 60_000).toISOString();
	const edited = await entity.setImportantInfo("sister's birthday", "Dec 24, evening", { addedBy: "member", at: memberEditStamp });
	assert.ok(!Number.isNaN(Date.parse(edited.at)) && Date.parse(edited.at) < Date.parse(edited.updatedAt), "the creation stamp survives the member's edit");
	assert.equal(edited.updatedAt, memberEditStamp);
	assert.equal(edited.addedBy, "member");
	const got = await entity.engine.executeMemoryTool("important_info", { mode: "get", key: "sister's birthday" }, { session: SESSION_DEFAULT });
	assert.equal(got.fact.value, "Dec 24, evening", "the tool's own read sees the member's words — never a parallel copy");

	// A brand-new member entry lands attributed, stamped deterministically
	// so ordering stays assertable.
	await entity.setImportantInfo("backup gate code", "the code rides inside the blue folder", { addedBy: "member", at: "2027-01-02T10:05:00.000Z" });
	await entity.setImportantInfo("aa-gate note", "the gate swings out, not in", { addedBy: "member", at: "2027-01-03T10:05:00.000Z" });
	const after = await entity.importantInfo();
	assert.equal(after.length, 4, "the store stays one set — no parallel store anywhere");
	assert.equal(after.find((row) => row.key === "backup gate code").addedBy, "member");

	// The store's rendering order is stable and chronological (write time,
	// then key) — never the backend's own list order.
	const ordered = await entity.importantInfo();
	const stamps = ordered.map((row) => String(row.at ?? ""));
	assert.deepEqual(stamps, [...stamps].sort(), "the member read lists rows in write order");
	const sequence = ordered.map((row) => row.key);
	assert.ok(sequence.indexOf("backup gate code") < sequence.indexOf("aa-gate note"), "the later member write lists later");
	assert.ok(sequence.indexOf("nov2026 decision") < sequence.indexOf("backup gate code"), "the engine's earlier write lists earlier");

	// The removal half: the only delete the store carries, and the tool's
	// list sees it gone.
	await entity.removeImportantInfo("backup gate code");
	const afterRemove = await entity.engine.executeMemoryTool("important_info", { mode: "list" }, { session: SESSION_DEFAULT });
	assert.ok(!afterRemove.facts.some((row) => row.key === "backup gate code"), "the removed entry reads gone from the same store");
});

test("the important_info tool family of record carries set/get/list only — no remove mode exists anywhere in the family (the member-only removal pin)", () => {
	// The descriptor is the family the loop declares with real parameter
	// schemas; its modes are the family's whole surface.
	assert.deepEqual([...MEMORY_TOOLS.important_info.parameters.properties.mode.enum], ["set", "get", "list"],
		"the family adds and updates only — removal is never an agent capability");
});
