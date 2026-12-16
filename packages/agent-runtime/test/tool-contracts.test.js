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
	toolContractImplementation,
} from "../src/tool-contracts.js";

test("the four generic families declare contracts with real parameter schemas", () => {
	assert.deepEqual(Object.keys(TOOL_CONTRACTS).sort(), ["artifacts", "jobs", "web", "workspace"]);
	assert.equal(WEB_TOOL_CONTRACT.family, "web");
	assert.equal(ARTIFACTS_TOOL_CONTRACT.family, "artifacts");
	assert.equal(JOBS_TOOL_CONTRACT.family, "jobs");
	// The workspace contract carries the full behavior contract: list, read,
	// create + update (write), delete, parse, deliver.
	assert.deepEqual(WORKSPACE_TOOL_CONTRACT.methods, ["list", "read", "create", "update", "delete", "parse", "deliver"]);
	for (const [name, tool] of Object.entries(TOOL_CONTRACT_TOOLS)) {
		assert.equal(typeof name, "string");
		assert.ok(tool.parameters && typeof tool.parameters === "object", `${name} declares a real parameter schema`);
		assert.ok(typeof tool.description === "string" && tool.description.length > 0, `${name} describes itself in plain language`);
	}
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
	assert.equal(byTool.workspace_write, "workspace");
	assert.deepEqual([...TOOL_GATE_FAMILIES], ["workspace", "search", "fetch", "reader", "pdf", "image", "social", "jobs"]);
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
