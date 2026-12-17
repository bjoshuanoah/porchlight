// PORCH-189: the runtime package's generic tool-family contracts — the
// interface definitions of record for workspace, web, artifacts, and jobs
// (the code-home split: the runtime DEFINES; the hub MODULE implements).

import { test } from "node:test";
import assert from "node:assert/strict";

import {
	TOOL_GATE_FAMILIES,
	TOOL_CONTRACTS,
	TOOL_CONTRACT_TOOLS,
	WORKSPACE_TOOL_CONTRACT,
	WEB_TOOL_CONTRACT,
	ARTIFACTS_TOOL_CONTRACT,
	JOBS_TOOL_CONTRACT,
	CODE_TOOL_CONTRACT,
	toolContractImplementation,
} from "../src/tool-contracts.js";

test("the five generic families declare contracts with real parameter schemas", () => {
	assert.deepEqual(Object.keys(TOOL_CONTRACTS).sort(), ["artifacts", "code", "jobs", "web", "workspace"]);
	assert.equal(WEB_TOOL_CONTRACT.family, "web");
	assert.equal(ARTIFACTS_TOOL_CONTRACT.family, "artifacts");
	assert.equal(JOBS_TOOL_CONTRACT.family, "jobs");
	assert.equal(CODE_TOOL_CONTRACT.family, "code");
	// The workspace contract carries the full behavior contract: list, read,
	// create + update (write), delete, parse, deliver.
	assert.deepEqual(WORKSPACE_TOOL_CONTRACT.methods, ["list", "read", "create", "update", "delete", "parse", "deliver", "move"]);
	for (const [name, tool] of Object.entries(TOOL_CONTRACT_TOOLS)) {
		assert.equal(typeof name, "string");
		assert.ok(tool.parameters && typeof tool.parameters === "object", `${name} declares a real parameter schema`);
		assert.ok(typeof tool.description === "string" && tool.description.length > 0, `${name} describes itself in plain language`);
	}
});

test("job_schedule declares the structured recurrence spec schema — never a free-text grammar (PORCH-201)", () => {
	const tool = TOOL_CONTRACT_TOOLS.job_schedule;
	assert.deepEqual([...tool.parameters.required], ["prompt", "kind", "schedule"]);
	assert.deepEqual([...tool.parameters.properties.kind.enum], ["reminder", "recurring"]);
	const schedule = tool.parameters.properties.schedule;
	assert.equal(schedule.type, "object");
	assert.deepEqual([...schedule.required], ["class"]);
	assert.deepEqual([...schedule.properties.class.enum], ["once", "interval", "daily", "weekly", "monthly-ordinal"]);
	// The grammar's fields ride the schema, each named to its class of record.
	assert.equal(schedule.properties.at.type, "string", "once — the wall-clock moment");
	assert.equal(schedule.properties.delayMs.type, "integer", "once — the relative timer (PORCH-217, exactly one of at / delayMs)");
	assert.match(schedule.properties.delayMs.description, /exactly one of at \/? delayMs/);
	assert.match(schedule.properties.at.description, /Exactly one of/);
	assert.equal(schedule.properties.hours.type, "number", "interval — every N hours");
	assert.equal(schedule.properties.time.type, "string", "daily/weekly/monthly-ordinal — the time of day");
	assert.equal(schedule.properties.weekday.type, "integer", "weekly/monthly-ordinal — ONE weekday (multi-day is retired)");
	assert.deepEqual([...schedule.properties.ordinal.enum], ["first", "second", "third", "fourth", "fifth", "last"]);
	assert.ok(!Object.keys(schedule.properties).includes("text"), "no free-text schedule field — the plain-text grammar is retired");
	assert.equal(schedule.additionalProperties, false);
});

test("job_read declares the read-only schema of record — the member's jobs, never a parallel store (PORCH-216)", () => {
	assert.deepEqual([...JOBS_TOOL_CONTRACT.methods], ["schedule", "complete", "read"]);
	const tool = TOOL_CONTRACT_TOOLS.job_read;
	assert.equal(tool.gateKey, "jobs");
	// The whole parameter surface is one optional jobId: omit it to list the
	// member's jobs; name it to read that job's contract + its run history.
	assert.deepEqual([...(tool.parameters.required ?? [])], [], "the list read carries no required argument");
	assert.equal(tool.parameters.properties.jobId.type, "string");
	assert.ok(!tool.parameters.properties.text, "no free-text filter rides the read");
});

test("the family gate keys of record ride the contracts and match the owner-gate family list", () => {
	const byTool = Object.fromEntries(Object.entries(TOOL_CONTRACT_TOOLS).map(([name, tool]) => [name, tool.gateKey]));
	assert.equal(byTool.web_search, "search");
	assert.equal(byTool.web_fetch, "fetch");
	assert.equal(byTool.web_read, "reader");
	assert.equal(byTool.pdf_render, "pdf");
	assert.equal(byTool.image_generate, "image");
	assert.equal(byTool.job_schedule, "jobs");
	assert.equal(byTool.job_complete, "jobs");
	assert.equal(byTool.job_read, "jobs");
	assert.equal(byTool.run_code, "code");
	assert.equal(byTool.install_libraries, "code");
	assert.equal(byTool.workspace_write, "workspace");
	assert.deepEqual([...TOOL_GATE_FAMILIES], ["workspace", "search", "fetch", "reader", "pdf", "image", "social", "jobs", "code"]);
	// A deployed contract key is never invented beyond the family list.
	assert.ok(Object.values(byTool).every((gateKey) => TOOL_GATE_FAMILIES.includes(gateKey)));
});

test("toolContractImplementation projects the contract of record and refuses off-contract or gate-mislabeled implementations", () => {
	const projected = toolContractImplementation({
		name: "workspace_read",
		run: async () => ({}),
	});
	assert.deepEqual(projected.gateKey, "workspace");
	assert.equal(projected.parameters, TOOL_CONTRACT_TOOLS.workspace_read.parameters, "one schema of record — the contract's, never a re-declaration");
	assert.throws(
		() => toolContractImplementation({ name: "custom_family_tool", run: async () => ({}) }),
		/not a contract tool of record/,
	);
	assert.throws(() => toolContractImplementation({ name: "workspace_read" }), /must carry a run/, "the contract stays an interface — a tool without its hub implementation is nothing");
	assert.throws(
		() => toolContractImplementation({ name: "web_search", gateKey: "workspace", run: async () => ({}) }),
		/family gate of record is search/,
	);
});

/* ---- PORCH-220 (pair 14): the presentation phrase field of record -------- */

test("every contract tool carries its presentation phrase beside the schema (PORCH-220)", () => {
	for (const [name, descriptor] of Object.entries(TOOL_CONTRACT_TOOLS)) {
		assert.equal(typeof descriptor.phrase, "string", `${name} carries a phrase beside its parameter schema`);
		assert.ok(descriptor.phrase.trim().length > 0, `${name}'s phrase is non-empty family copy`);
		assert.ok(!TOOL_GATE_FAMILIES.includes(descriptor.phrase), `${name}'s phrase is family LANGUAGE, never a family key`);
	}
});

test("the jobs family's exemplar phrases render verbatim (PORCH-220, ruling of record)", () => {
	assert.equal(TOOL_CONTRACT_TOOLS.job_read.phrase, "Reviewed your jobs list");
	assert.equal(TOOL_CONTRACT_TOOLS.job_schedule.phrase, "Scheduled a job");
	assert.equal(TOOL_CONTRACT_TOOLS.job_complete.phrase, "Marked the job done");
});

test("toolContractImplementation projects the presentation phrase with the descriptor (PORCH-220)", () => {
	const projected = toolContractImplementation({ name: "job_read", run: async () => ({}) });
	assert.equal(projected.phrase, "Reviewed your jobs list");
});
