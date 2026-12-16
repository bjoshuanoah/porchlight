// PORCH-229 (pairs 8 + 9): the conversation-level proofs of record. The
// turn IS the loop: the skills family rides the standing composition
// (headers ONLY — name + description + when-to-use; never an instruction
// body), the skill_load step delivers its body into the acting turn's
// context alone and renders NO activity row, and the code family executes
// a workspace script through the registry inside a real turn — the run's
// result re-enters the loop's context, the audit row lands, and the
// stored tool runs again without rebuilding.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";

import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pythonInterpreterPath, saveToolDependencyManifest } from "@porchlight/shared";
import { TOOL_CONTRACT_TOOLS } from "@porchlight/agent-runtime/tool-contracts";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:kiki";

const SKILL_BODY = "Step one: read the workspace CSV. Step two: summarize its columns. Step three: write the report.";

/** A scriptable provider of record: each settle pulls the next scripted frame; the post-turn drift cycle's extra call settles plain. */
function scriptedProvider(frames) {
	const calls = [];
	const provider = {
		name: "scripted-local",
		providerClass: "local-server",
		complete: async (request) => {
			calls.push(request);
			const next = frames.shift();
			return next ? next() : { text: "Nothing else pending — settled." };
		},
	};
	return { provider, calls };
}

const toolCall = (name, args, text = "") => ({
	text,
	toolCalls: [{ name, args }],
});

/**
 * The code family's machinery lands the way boot provisioning does: a
 * manifest 'python' row pointing at a shell interpreter stub, the venv
 * python binary standing in place. The run itself rides the REAL default
 * runner (the in-child behavioral jail evidence lives in
 * code-family.test.js against a real python3).
 */
function provisionMachinery(toolDepsRoot, venvDir) {
	const interpreter = pythonInterpreterPath(toolDepsRoot);
	mkdirSync(join(interpreter, ".."), { recursive: true });
	writeFileSync(interpreter, "#!/bin/sh\nexit 0\n");
	chmodSync(interpreter, 0o755);
	saveToolDependencyManifest(toolDepsRoot, { python: { state: "ok", path: interpreter } });
	const venvPython = join(venvDir, "bin", "python");
	mkdirSync(join(venvPython, ".."), { recursive: true });
	writeFileSync(venvPython, "#!/bin/sh\nexit 0\n");
	chmodSync(venvPython, 0o755);
}

async function hubFor(frames) {
	const workspaceRoot = mkdtempSync(join(tmpdir(), "porch229-ws-"));
	const toolDepsRoot = mkdtempSync(join(tmpdir(), "porch229-td-"));
	const { provider, calls } = scriptedProvider(frames);
	const wires = [];
	const hub = makeAgentHub({
		admins: [ADMIN],
		memberBackend: new MapBackend(),
		conversationEmit: (did, event) => wires.push({ did, event }),
		inferenceProviders: { "local-server": provider, "native-mlx": { name: "stub-mlx", providerClass: "native-mlx", complete: async () => ({ text: "native answered" }) } },
		workspaceRoot,
		toolDepsRoot,
	});
	const { mod } = hub;
	const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
	await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
	await mod.memberAgentService.create({ actorDid: MEMBER, name: "Wren" });
	return {
		mod,
		calls,
		wires,
		workspaceRoot,
		toolDepsRoot,
		cleanup: () => {
			rmSync(workspaceRoot, { recursive: true, force: true });
			rmSync(toolDepsRoot, { recursive: true, force: true });
		},
	};
}

/** The inference request that rode ONE member ask (by its user text — drift-cycle calls carry none). */
function requestsFor(world, text) {
	return world.calls.filter((request) => JSON.stringify(request.messages).includes(text));
}

test("ac-8 + ac-9: the skill library rides the composition headers-only, loads on demand, and the load renders no activity row", async (t) => {
	const frames = [
		() => toolCall("manage_skills", {
			action: "create",
			name: "csv-report",
			description: "Summarize a workspace CSV into a clean report",
			whenToUse: "When the member hands over a CSV and asks for a summary",
			instructions: SKILL_BODY,
		}),
		() => ({ text: "Noted — the csv-report skill is in your library." }),
		() => ({ text: "You keep the csv-report skill." }),
		() => toolCall("skill_load", { name: "csv-report" }),
		() => ({ text: "Loaded it — reporting the columns now." }),
	];
	const world = await hubFor(frames);
	t.after(() => world.cleanup());
	const { mod } = world;

	const turn1 = await mod.conversationService.send({ did: MEMBER, text: "Keep this as a skill: turn a CSV into a report." });
	assert.ok(turn1.toolsUsed.includes("manage_skills"), "the authoring seam executed through the registry");

	// The audit row of record: the created skill, resolved NAME beside the id.
	const rows = (await mod.auditService.list({ limit: 100 })).rows;
	const created = rows.find((row) => row.type === "skill.create");
	assert.ok(created, "the write landed its audited row");
	assert.equal(created.detail.name, "csv-report");
	assert.equal(created.actorIdentityRef, MEMBER);

	// The NEXT turn ("What skills do you keep?") composes the header block —
	// and never the body.
	await mod.conversationService.send({ did: MEMBER, text: "What skills do you keep?" });
	const headerRequest = requestsFor(world, "What skills do you keep?").at(-1);
	assert.ok(headerRequest, "the ask rode the loop");
	const composedSystem = headerRequest.messages.find((message) => message.role === "system")?.content ?? "";
	assert.ok(composedSystem.includes("Your skill library"), "the skills header block rides the composition");
	assert.ok(composedSystem.includes("csv-report"), "the header names the skill");
	assert.ok(composedSystem.includes("Summarize a workspace CSV"), "the header carries the description");
	assert.ok(composedSystem.includes("when to use:"), "the header carries the when-to-use");
	assert.ok(!composedSystem.includes(SKILL_BODY), "no skill body rides the standing context (source pin)");

	// The load step: the body enters THIS turn's context through the load
	// result — and no activity row rides it.
	const turn3 = await mod.conversationService.send({ did: MEMBER, text: "Now write the report for the columns file." });
	assert.ok(!turn3.toolsUsed.includes("skill_load"), "the load never reports as a used tool");
	assert.deepEqual((turn3.toolEntries ?? []).map((entry) => entry.tool).filter((name) => name === "skill_load"), [], "the settled payload carries no skill_load row");
	const toolWires = world.wires.filter((wire) => wire.did === MEMBER && wire.event.type === "conversation.tool");
	assert.ok(!toolWires.some((wire) => wire.event.entry?.tool === "skill_load"), "no live conversation.tool envelope rode the load");
	// The body DID enter the turn's context: the second round's window
	// carries the load result (the runtime's memory stream row).
	const reloadRequest = requestsFor(world, "Now write the report").at(-1);
	assert.ok(JSON.stringify(reloadRequest.messages).includes(SKILL_BODY), "the loaded body rode the acting turn's context");
	// The load was never audited (loads carry no row, no egress).
	const loadRows = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.detail?.name === "csv-report" && row.type !== "skill.create" && row.type !== "skill.update");
	assert.deepEqual(loadRows, [], "the load landed no audit row");
});

test("ac-1: the code family's create-and-run — a workspace script executes through the registry inside the turn, its result re-enters the context, and the stored tool runs again without rebuilding", async (t) => {
	const world = await hubFor([
		() => toolCall("run_code", { script: "tools/fortune.py", args: [] }),
		() => ({ text: "The script ran — here is what it printed." }),
		() => toolCall("run_code", { script: "tools/fortune.py", args: [] }),
		() => ({ text: "Ran it again straight from the stored tool." }),
	]);
	t.after(() => world.cleanup());
	const { mod } = world;

	provisionMachinery(world.toolDepsRoot, mod.codeFamilyService.venvDir(MEMBER));
	// The agent writes its tool into the workspace through the storage seam.
	await mod.workspaceService.write(MEMBER, { path: "tools/fortune.py", content: "print('fortune')\n", via: "agent-tool" });

	const turn1 = await mod.conversationService.send({ did: MEMBER, text: "You wrote that fortune script last session — run it." });
	assert.ok(turn1.toolsUsed.includes("run_code"), "run_code declared and executed inside the loop");
	const ran = JSON.parse(String(turn1.toolEntries.find((entry) => entry.tool === "run_code")?.text ?? "{}"));
	assert.equal(ran.ok, true, "the run's honest outcome rode the turn's context");
	const readBack = typeof ran.result === "string" ? JSON.parse(ran.result) : (ran.result ?? {});
	assert.equal(typeof readBack.stdout, "string", "the structured run result carried the captured output");

	const rows = (await mod.auditService.list({ limit: 100 })).rows;
	const codeRuns = rows.filter((row) => row.type === "code-run");
	assert.equal(codeRuns.length, 1, "the execution landed its per-run audit row");
	assert.equal(codeRuns[0].actorIdentityRef, MEMBER);
	assert.equal(codeRuns[0].detail.outcome, "ok");
	assert.equal(codeRuns[0].detail.script, "tools/fortune.py");

	// The stored tool runs again on the next ask — no rebuild, a second
	// code-run row, the venv machinery never re-provisioned (idempotent).
	await mod.conversationService.send({ did: MEMBER, text: "Run it once more, please." });
	const rows2 = (await mod.auditService.list({ limit: 100 })).rows;
	const again = rows2.filter((row) => row.type === "code-run");
	assert.equal(again.length, 2, "the stored tool ran again through the registry");
	assert.deepEqual(again.map((row) => row.detail.outcome), ["ok", "ok"]);
	const venvRows = rows2.filter((row) => row.type === "code-venv.ensure");
	assert.equal(venvRows.length, 0, "the standing venv machinery was reused on both runs — never re-created (a real provision audits once, code-family.test.js pins that)");
	// The pane's family phrase of record rides the contract bank (pair 14).
	assert.equal(TOOL_CONTRACT_TOOLS.run_code.phrase, "Ran a script in your workspace");
});

test("ac-3: the gated family never declares when the owner flips it, and the direct call refuses plainly in the same live turn loop", async (t) => {
	const world = await hubFor([
		() => toolCall("run_code", { script: "tools/fortune.py", args: [] }),
		() => ({ text: "The owner switched it off — standing down." }),
		() => toolCall("run_code", { script: "tools/fortune.py", args: [] }),
		() => ({ text: "Back available — ran it." }),
	]);
	t.after(() => world.cleanup());
	const { mod } = world;

	provisionMachinery(world.toolDepsRoot, mod.codeFamilyService.venvDir(MEMBER));
	await mod.workspaceService.write(MEMBER, { path: "tools/fortune.py", content: "print('fortune')\n", via: "agent-tool" });

	assert.equal((await mod.toolGateService.set({ actorDid: ADMIN, toolKey: "code", enabled: false })).enabled, false);
	const flipRow = (await mod.auditService.list({ limit: 100 })).rows.find((row) => row.type === "tool-gate-flip" && row.detail?.toolKey === "code");
	assert.ok(flipRow, "the flip landed its audited row");

	const turn = await mod.conversationService.send({ did: MEMBER, text: "Run the fortune script." });
	const declared = turn; // the provider payload assertion rides the calls of record
	assert.ok(!turn.toolsUsed || !turn.toolsUsed.includes("run_code"), "the refused call never reports as used");
	const refusal = JSON.parse(String(declared.toolEntries.find((entry) => entry.tool === "run_code")?.text ?? "{}"));
	assert.equal(refusal.ok, false, "the direct call refused");
	assert.match(String(refusal.error), /switched off by the household's owner/, "the refusal's plain language");
	// The disabled family never enters the declared set (provider payload).
	const payload = requestsFor(world, "Run the fortune script.").at(0);
	const declaredNames = (payload?.tools ?? []).map((tool) => tool.name);
	assert.ok(!declaredNames.includes("run_code"), "the disabled family never declares");
	// The flip back applies live, no restart.
	assert.equal((await mod.toolGateService.set({ actorDid: ADMIN, toolKey: "code", enabled: true })).enabled, true);
	const turnOn = await mod.conversationService.send({ did: MEMBER, text: "Run it now, for real." });
	assert.ok(turnOn.toolsUsed.includes("run_code"), "the re-enabled family declares and executes again — live");
	const ran = JSON.parse(String(turnOn.toolEntries.find((entry) => entry.tool === "run_code")?.text ?? "{}"));
	assert.equal(ran.ok, true, "the stored tool ran right after the flip back");
});
