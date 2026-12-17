// PORCH-229 (pair 8): the code family — the agent's own Python venv beside
// the member's workspace. The jail-first order of law (the red-team set
// refusing before any spawn), the venv machinery (idempotent, audited,
// never under the workspace root), the run shape through the
// IN-INTERPRETER confinement of record (the audit-hook preamble — the Dec
// 16 live ruling: sandbox-exec is dead on macOS 27), the ceilings dying
// honestly (wall-clock, hub-side RSS memory poll, output bytes), pip's
// sanctioned legs, the owner gate's default posture, and the REAL
// behavioral red-team of the preamble jail wherever a python3 exists.

import { test } from "node:test";
import assert from "node:assert/strict";

import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

import { ToolRegistry, toolContractImplementation } from "@porchlight/agent-runtime";
import { CODE_TOOL_CONTRACT } from "@porchlight/agent-runtime/tool-contracts";
import { pythonInterpreterPath, pythonRuntimeDir, saveToolDependencyManifest } from "@porchlight/shared";
import { createMemoryStore } from "@porchlight/shared";

import { WorkspaceService } from "../src/services/workspace.service.js";
import {
  CodeFamilyService,
  INSTALL_VERIFY_SNIPPET,
  JAIL_INSTALL_MARKER,
  RUN_CODE_PREAMBLE,
  RUN_OUTPUT_BYTES,
  RUN_WALL_CLOCK_MS,
  TOOL_RESULT_MARKER,
  venvMemberKey,
} from "../src/services/code-family.service.js";
import { ToolGateService } from "../src/services/tool-gates.service.js";
import { createGatedTool } from "../src/tools/gates.js";
import { createCodeTools } from "../src/tools/code-tools.js";

const MEMBER = "did:porch:member-a";
const ENV_ALLOWED = ["PATH", "HOME", "TZ", "LANG", "PORCHLIGHT_WORKSPACE", "TMPDIR", "PYTHONPYCACHEPREFIX"];

function freshRoot(kind) {
  return mkdtempSync(join(tmpdir(), `porch-code-family-${kind}-`));
}

function seamAuditor() {
  const rows = [];
  return {
    rows,
    record: async (row) => {
      rows.push({ at: `t-${String(rows.length).padStart(5, "0")}`, ...row });
      return row;
    },
  };
}

/** The interpreter of record, provisioned the way the pair-1 machinery lands it. */
function provisionInterpreter(toolDepsRoot, interpreter = pythonInterpreterPath(toolDepsRoot)) {
  mkdirSync(join(interpreter, ".."), { recursive: true });
  if (!existsSync(interpreter)) {
    writeFileSync(interpreter, "#!/bin/sh\nexit 0\n");
    chmodSync(interpreter, 0o755);
  }
  saveToolDependencyManifest(toolDepsRoot, { python: { state: "ok", path: interpreter } });
  return interpreter;
}

/** Land a venv's python binary, the way the real `-m venv` provision does. */
function landVenv(venvDir) {
  const venvPython = join(venvDir, "bin", "python");
  mkdirSync(join(venvPython, ".."), { recursive: true });
  writeFileSync(venvPython, "#!/bin/sh\nexit 0\n");
  chmodSync(venvPython, 0o755);
}

/**
 * The recording runner seam of record: records every spawn, lands the venv
 * binary when a venv provision rides, and answers a clean run otherwise.
 */
function recordingRunner(calls) {
  return async (input) => {
    calls.push(input);
    if (input.args[0] === "-m" && input.args[1] === "venv") {
      landVenv(input.args[2]);
      return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
    }
    if (input.args.includes("-c")) return { exitCode: 0, stdout: "ran fine\n", stderr: "", killed: false, signal: null, killReason: null };
    return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
  };
}

function codeWorld(t, { provision = true, runner = null, localNetworkGrant = null } = {}) {
  const workspaceRoot = freshRoot("ws");
  const toolDepsRoot = freshRoot("td");
  const workspaceAuditor = seamAuditor();
  const workspace = new WorkspaceService({ root: workspaceRoot, quotas: null, now: () => "t0", audit: workspaceAuditor });
  const auditor = seamAuditor();
  const egressCalls = [];
  const egress = {
    sanction: async (input) => {
      egressCalls.push(input);
      return { host: "pypi.org" };
    },
  };
  const agents = { forMember: async (memberId) => ({ _id: `magent_${memberId}` }) };
  if (provision) provisionInterpreter(toolDepsRoot);
  const calls = [];
  const spawn = runner ?? recordingRunner(calls);
  const code = new CodeFamilyService({
    workspace,
    egress,
    audit: auditor,
    agents,
    toolDepsRoot,
    localNetworkGrant,
    now: () => "t0",
    seams: { spawn },
  });
  t.after(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(toolDepsRoot, { recursive: true, force: true });
  });
  return { workspaceRoot, toolDepsRoot, workspace, auditor, egressCalls, calls, spawn, code };
}

async function landScript(world, path = "tools/fortune.py", content = "print('hi')\n") {
  await world.workspace.write(MEMBER, { path, content, via: "agent-tool" });
  return join(world.workspace.memberRoot(MEMBER), path);
}

// ═══════════ the service's fail-closed construction ═══════════

test("the code family service constructs fail-closed — every missing dep refuses at the seam", () => {
  const workspaceRoot = freshRoot("ws");
  const toolDepsRoot = freshRoot("td");
  const workspace = new WorkspaceService({ root: workspaceRoot, quotas: null, audit: seamAuditor() });
  const base = {
    workspace,
    egress: { sanction: async () => ({}) },
    audit: seamAuditor(),
    agents: { forMember: async () => ({ _id: "magent_x" }) },
    toolDepsRoot,
  };
  for (const [field, pattern] of [
    ["workspace", /workspace storage seam/],
    ["egress", /managed egress service/],
    ["audit", /agent audit service/],
    ["agents", /member agent service/],
    ["toolDepsRoot", /toolDepsRoot must be the hub home root/],
  ]) {
    assert.throws(
      () => new CodeFamilyService({ ...base, [field]: field === "toolDepsRoot" ? 7 : null }),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.match(error.message, pattern, `${field}'s missing dependency names the seam of record`);
        return true;
      },
      `missing ${field} fails closed`,
    );
  }
  // The assembly convention of record: the hub home may be unconfigured —
  // null passes the constructor and the family refuses at USE time.
  const unconfigured = new CodeFamilyService({ ...base, toolDepsRoot: null });
  assert.equal(typeof unconfigured.venvRoot, "function");
});

// ═══════════ the provisioning refusal of record ═══════════

test("an unprovisioned runtime refuses with the named plain-language refusal — never a spawn", async (t) => {
  const world = codeWorld(t, { provision: false });
  await landScript(world);
  await assert.rejects(
    () => world.code.run(MEMBER, { script: "tools/fortune.py" }),
    (error) => {
      assert.equal(error.code, "E_CODE_UNPROVISIONED");
      assert.match(error.message, /Python runtime is not provisioned on this hub yet/);
      assert.match(error.message, /Tools surface/);
      return true;
    },
    "the unprovisioned refusal names the Install affordance",
  );
  assert.equal(world.calls.length, 0, "not one spawn rode the refusal path");
});

test("an unconfigured hub home refuses at use time — the family never needs a configured root to assemble", async (t) => {
  const workspaceRoot = freshRoot("ws");
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  const workspace = new WorkspaceService({ root: workspaceRoot, quotas: null, now: () => "t0", audit: seamAuditor() });
  const auditor = seamAuditor();
  const code = new CodeFamilyService({
    workspace,
    egress: { sanction: async () => ({}) },
    audit: auditor,
    agents: { forMember: async () => ({ _id: "magent_u" }) },
    toolDepsRoot: null,
    now: () => "t0",
    seams: { spawn: recordingRunner([]) },
  });
  await workspace.write(MEMBER, { path: "tools/fortune.py", content: "print('hi')\n", via: "agent-tool" });
  await assert.rejects(
    () => code.run(MEMBER, { script: "tools/fortune.py" }),
    (error) => {
      assert.ok(["E_CODE_UNPROVISIONED", "E_CODE_UNCONFIGURED"].includes(error.code));
      return true;
    },
    "the run refuses at the manifest read, not at assembly",
  );
  const before = auditor.rows.filter((r) => r.type === "code-venv.ensure").length;
  await assert.rejects(
    () => code.installLibraries(MEMBER, { packages: ["pandas"] }),
    (error) => ["E_CODE_UNPROVISIONED", "E_CODE_UNCONFIGURED"].includes(error.code),
    "the install leg refuses the same way",
  );
  assert.equal(auditor.rows.filter((r) => r.type === "code-venv.ensure").length, before, "unconfigured hubs provision nothing");
});

// ═══════════ the venv machinery ═══════════

test("the venv provisions through the interpreter exactly once, idempotently, audited with the member key — never the raw DID", async (t) => {
  const world = codeWorld(t);
  const first = await world.code.ensureVenv(MEMBER);
  assert.equal(first.created, true);
  assert.equal(first.venvDir, world.code.venvDir(MEMBER));
  const second = await world.code.ensureVenv(MEMBER);
  assert.equal(second.created, false, "the second call found the venv standing — no second spawn");
  const venvSpawns = world.calls.filter((input) => input.args[0] === "-m" && input.args[1] === "venv");
  assert.equal(venvSpawns.length, 1, "the venv provision ran exactly once");
  assert.equal(venvSpawns[0].command, pythonInterpreterPath(world.toolDepsRoot));
  assert.equal(venvSpawns[0].args[2], world.code.venvDir(MEMBER));
  const venvKeys = Object.keys(venvSpawns[0].env);
  assert.deepEqual(venvKeys.filter((k) => !ENV_ALLOWED.includes(k)), [], "the machinery env carries the same swept allowlist");
  assert.ok(venvSpawns[0].env.TMPDIR.startsWith(join(world.code.venvRoot(), "tmp", `${venvMemberKey(MEMBER)}-`)), "the child's temp world lives under the machinery, never /tmp, never the workspace");
  assert.ok(!venvSpawns[0].env.TMPDIR.startsWith(world.workspaceRoot));
  const rows = world.auditor.rows.filter((r) => r.type === "code-venv.ensure");
  assert.equal(rows.length, 1, "exactly one machinery row stands, even after the idempotent re-check");
  const row = rows[0];
  assert.equal(row.outcome, "recorded");
  assert.equal(row.actorIdentityRef, null, "the machinery row attributes to the hub, never a member actor");
  assert.equal(row.detail.memberKey, createHash("sha256").update(MEMBER).digest("hex").slice(0, 32));
  assert.equal(row.detail.memberKey, venvMemberKey(MEMBER));
  assert.equal(row.detail.venvDir, world.code.venvDir(MEMBER));
  assert.ok(!JSON.stringify(row.detail).includes(MEMBER), "the machinery row never carries the raw DID");
  // The machinery root never sits under the workspace root (the mirror law).
  assert.ok(!world.code.venvRoot().startsWith(world.workspaceRoot), "the venv machinery lives beside the hub's own state, never inside a workspace");
});

test("a failing venv provision lands the named plain-language refusal carrying the output tail", async (t) => {
  const world = codeWorld(t);
  await landScript(world);
  const failingRunner = async (input) => {
    if (input.args[0] === "-m" && input.args[1] === "venv") {
      return { exitCode: 1, stdout: "", stderr: "OSError: permission trouble under machinery\n", killed: false, signal: null, killReason: null };
    }
    return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
  };
  const failing = new CodeFamilyService({
    workspace: world.workspace,
    egress: { sanction: async () => ({}) },
    audit: world.auditor,
    agents: { forMember: async () => ({ _id: "magent_v" }) },
    toolDepsRoot: world.toolDepsRoot,
    now: () => "t0",
    seams: { spawn: failingRunner },
  });
  await assert.rejects(
    () => failing.ensureVenv(MEMBER),
    (error) => {
      assert.equal(error.code, "E_CODE_VENV_FAILED");
      assert.match(error.message, /could not be provisioned/);
      assert.match(error.message, /permission trouble under machinery/);
      return true;
    },
  );
});

// ═══════════ the jail red-team set (ac-2, the hub-side seam) ═══════════

test("the jail red-team set refuses BEFORE any spawn — no runner, not even a venv provision — and audits every refusal", async (t) => {
  const world = codeWorld(t);
  await landScript(world);
  const outsideDir = join(world.workspaceRoot, "outside");
  mkdirSync(outsideDir, { recursive: true });
  symlinkSync(outsideDir, join(world.workspace.memberRoot(MEMBER), "escape.py"));
  const attempts = ["../escape.py", "%2e%2e%2fescape.py", "/etc/passwd", "escape.py", "tools/../../tools/../escape.py"];
  for (const script of attempts) {
    await assert.rejects(
      () => world.code.run(MEMBER, { script }),
      (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
      `the escape attempt ${JSON.stringify(script)} refuses through the workspace jail`,
    );
  }
  assert.equal(world.calls.length, 0, "not one spawn rode before the jail refusals");
  const refusals = world.auditor.rows.filter((r) => r.type === "code-run" && r.outcome === "refused");
  assert.equal(refusals.length, attempts.length, "every escape attempt lands its audited refusal row");
  assert.deepEqual(
    refusals.map((r) => r.detail.script).sort(),
    [...attempts].sort(),
    "the refusal rows carry the refused script references",
  );
  assert.ok(refusals.every((r) => r.detail.agentId === `magent_${MEMBER}`), "the refusal rows carry the acting agent's attribution");
  assert.equal(existsSync(join(outsideDir, "steal.txt")), false, "nothing landed outside on disk");
});

test("a symlinked script inside the workspace is contained — a link pointing out refuses at the same jail", async (t) => {
  const world = codeWorld(t);
  await landScript(world);
  const outsideDir = join(world.workspaceRoot, "outside");
  mkdirSync(outsideDir, { recursive: true });
  symlinkSync(outsideDir, join(world.workspace.memberRoot(MEMBER), "tools", "leak.py"));
  await assert.rejects(
    () => world.code.run(MEMBER, { script: "tools/leak.py" }),
    (error) => error.code === "E_WORKSPACE_PATH_ESCAPED",
  );
  assert.equal(world.calls.length, 0);
});

// ═══════════ the run shape (jail sweep → preamble → runner) ═══════════

test("the run shape of record: -c preamble, the allowlist token, `--` separator, resolved script, argv, workspace cwd, exact swept env", async (t) => {
  const world = codeWorld(t);
  const scriptPath = await landScript(world);
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py", args: ["--n", "5"], sessionId: "sess_1", project: "p1" }));
  const runInputs = world.calls.filter((input) => input.args.includes("-c"));
  assert.equal(runInputs.length, 1, "exactly one run spawn rode the turn");
  const spawned = runInputs[0];
  assert.equal(
    spawned.command,
    join(world.code.venvDir(MEMBER), "bin", "python"),
    "the run executes through the member venv's OWN interpreter — the SAME python pip installs into (PORCH-237, one venv one resolver)",
  );
  assert.equal(spawned.args[0], "-c");
  assert.equal(spawned.args[1], RUN_CODE_PREAMBLE, "the in-interpreter jail of record is the preamble");
  const allowlist = JSON.parse(spawned.args[2]);
  assert.ok(allowlist.allow.includes(world.workspace.memberRoot(MEMBER)), "the allowlist names the member's workspace root");
  assert.ok(allowlist.allow.includes(world.code.venvDir(MEMBER)), "the allowlist names the member's venv");
  assert.ok(allowlist.allow.includes(pythonRuntimeDir(world.toolDepsRoot)), "the allowlist names the Python runtime of record");
  assert.ok(allowlist.allow.includes("/dev/null") && allowlist.allow.includes("/dev/urandom") && allowlist.allow.includes("/dev/zero"), "the device baselines ride the allowlist");
  assert.ok(allowlist.allow.some((root) => root.startsWith(join(world.code.venvRoot(), "tmp", `${venvMemberKey(MEMBER)}-`))), "the child's own TMPDIR rides the allowlist");
  assert.equal(spawned.args[3], "--");
  assert.equal(spawned.args[4], scriptPath, "the script resolves to its jailed workspace path");
  assert.deepEqual(spawned.args.slice(5), ["--n", "5"], "the run's argv rides after the separator");
  assert.equal(spawned.cwd, world.workspace.memberRoot(MEMBER), "the run's cwd is the member's workspace root");
  assert.equal(spawned.wallClockMs, RUN_WALL_CLOCK_MS);
  assert.equal(spawned.outputBytes, RUN_OUTPUT_BYTES);
  assert.equal(spawned.memoryMb, 1024, "the memory ceiling of record rides the runner input (the hub-side RSS poll binds)");
  // The environment sweep of record: EXACTLY the allowlist survives.
  const keys = Object.keys(spawned.env);
  assert.deepEqual(
    keys.filter((k) => !ENV_ALLOWED.includes(k)),
    [],
    `not one non-allowlist key survives the sweep: ${keys.join(",")}`,
  );
  assert.ok(keys.includes("PATH") && keys.includes("HOME") && keys.includes("PORCHLIGHT_WORKSPACE") && keys.includes("TMPDIR"));
  assert.equal(spawned.env.HOME, world.code.venvDir(MEMBER), "HOME scopes to the venv machinery");
  assert.equal(spawned.env.PORCHLIGHT_WORKSPACE, world.workspace.memberRoot(MEMBER));
  assert.equal(spawned.env.TMPDIR, allowlist.allow.find((root) => root.includes(`${venvMemberKey(MEMBER)}-`)), "the child's TMPDIR is the allowlisted per-run machinery dir");
  assert.ok(
    spawned.env.PATH.startsWith(`${world.code.venvDir(MEMBER)}/bin:${pythonRuntimeDir(world.toolDepsRoot)}/bin:`),
    "PATH rides the venv then the runtime, extending the hub's existing PATH",
  );
  // The read-back of record.
  assert.equal(readback.ok, true);
  assert.equal(readback.exitCode, 0);
  assert.equal(readback.stdout, "ran fine\n");
  assert.equal(typeof readback.durationMs, "number");
  assert.equal(readback.truncated, false);
  // The audit row: member attribution, the jailed path of record, no secrets.
  const row = world.auditor.rows.find((r) => r.type === "code-run" && r.outcome === "recorded");
  assert.ok(row);
  assert.equal(row.actorIdentityRef, MEMBER);
  assert.equal(row.detail.script, "tools/fortune.py");
  assert.equal(row.detail.outcome, "ok");
  assert.equal(row.detail.exitCode, 0);
  assert.equal(row.detail.sessionId, "sess_1");
  assert.equal(row.detail.project, "p1");
  assert.equal(row.detail.agentId, `magent_${MEMBER}`);
  assert.ok(typeof row.detail.durationMs === "number");
  assert.ok(!/SECRET|TOKEN|PASSWORD/.test(JSON.stringify(row.detail)), "no secret classes render in the audit row");
  // The per-run tmp world never lingers: the run cleaned it up.
  assert.equal(existsSync(spawned.env.TMPDIR), false, "the run's machinery temp dir is removed after the run");
  // PORCH-237 (ac-5): the bare manifest interpreter touches nothing but
  // venv provisioning — no parallel execution or pip target survives.
  const bareSpawns = world.calls.filter((input) => input.command === pythonInterpreterPath(world.toolDepsRoot));
  assert.ok(
    bareSpawns.every((input) => input.args[0] === "-m" && input.args[1] === "venv"),
    `the bare runtime interpreter only provisions venvs, never executes or pips (spawned ${bareSpawns.length}x this turn)`,
  );
});

test("a wall-clock kill dies honestly: the read-back names the ceiling and the audit row carries it", async (t) => {
  const world = codeWorld(t, {
    runner: async (input) => {
      if (input.args[0] === "-m" && input.args[1] === "venv") {
        landVenv(input.args[2]);
        return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
      }
      if (input.args.includes("-c")) return { exitCode: null, stdout: "", stderr: "", killed: true, signal: "SIGKILL", killReason: "wall-clock" };
      return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
    },
  });
  await landScript(world);
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py" }));
  assert.equal(readback.ok, false, "a killed run never claims success");
  assert.match(readback.note, /wall-clock ceiling/);
  const row = world.auditor.rows.find((r) => r.type === "code-run" && r.detail?.ceiling === "wall-clock");
  assert.ok(row, "the audit row names the ceiling");
  assert.equal(row.detail.outcome, "failed");
  assert.ok(RUN_WALL_CLOCK_MS > 0 && RUN_OUTPUT_BYTES > 0, "the build's ceilings are the service constants of record");
});

test("a memory kill rides the hub-side RSS poll's killReason — the read-back and audit row name the memory ceiling", async (t) => {
  const world = codeWorld(t, {
    runner: async (input) => {
      if (input.args[0] === "-m" && input.args[1] === "venv") {
        landVenv(input.args[2]);
        return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
      }
      if (input.args.includes("-c")) return { exitCode: null, stdout: "", stderr: "", killed: true, signal: "SIGKILL", killReason: "memory" };
      return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
    },
  });
  await landScript(world);
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py" }));
  assert.equal(readback.ok, false);
  assert.match(readback.note, /memory ceiling/, `memory note missed: ${JSON.stringify(readback).slice(0, 1200)}`);
  const row = world.auditor.rows.find((r) => r.type === "code-run" && r.detail?.ceiling === "memory");
  assert.ok(row);
});

test("a Python-reported MemoryError also lands the memory ceiling, named", async (t) => {
  const world = codeWorld(t, {
    runner: async (input) => {
      if (input.args[0] === "-m" && input.args[1] === "venv") {
        landVenv(input.args[2]);
        return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
      }
      if (input.args.includes("-c")) return { exitCode: 1, stdout: "", stderr: "MemoryError: the script asked for more than its ceiling\n", killed: false, signal: null, killReason: null };
      return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
    },
  });
  await landScript(world);
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py" }));
  assert.equal(readback.ok, false);
  assert.match(readback.note, /memory ceiling/);
  const row = world.auditor.rows.find((r) => r.type === "code-run" && r.detail?.ceiling === "memory");
  assert.ok(row);
});

test("the run's output bound of record: over-bound streams truncate with the marker, the audit row carries it", async (t) => {
  const world = codeWorld(t, {
    runner: async (input) => {
      if (input.args[0] === "-m" && input.args[1] === "venv") {
        landVenv(input.args[2]);
        return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
      }
      if (input.args.includes("-c")) {
        return { exitCode: 0, stdout: "x".repeat(20_001), stderr: "", killed: false, signal: null, killReason: null, truncated: true };
      }
      return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
    },
  });
  await landScript(world);
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py" }));
  assert.equal(readback.truncated, true);
  assert.ok(readback.stdout.length < 20_001, "the read-back stream is bounded at the tool-result bound");
  assert.ok(readback.stdout.endsWith(TOOL_RESULT_MARKER), "the truncation marker of record rides the bound");
  const row = world.auditor.rows.find((r) => r.type === "code-run" && r.outcome === "recorded");
  assert.equal(row.detail.truncated, true, "the audit row carries the truncation");
});

test("a preamble whose jail cannot install refuses fail-closed — nothing ran, the refusal is named and audited", async (t) => {
  const world = codeWorld(t, {
    runner: async (input) => {
      if (input.args[0] === "-m" && input.args[1] === "venv") {
        landVenv(input.args[2]);
        return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
      }
      return {
        exitCode: 3,
        stdout: "",
        stderr: `${JAIL_INSTALL_MARKER}: RuntimeError: audit hooks are unavailable on this interpreter\n`,
        killed: false,
        signal: null,
        killReason: null,
      };
    },
  });
  await landScript(world);
  await assert.rejects(
    () => world.code.run(MEMBER, { script: "tools/fortune.py" }),
    (error) => {
      assert.equal(error.code, "E_CODE_JAIL_UNAVAILABLE");
      assert.match(error.message, /jail could not be installed/);
      assert.match(error.message, /fail-closed/);
      return true;
    },
    "the jail-install failure is the confinement refusal of record, never a fake script exit",
  );
  const refused = world.auditor.rows.find((r) => r.type === "code-run" && r.outcome === "refused");
  assert.ok(refused, "the fail-closed refusal is audited");
  assert.match(refused.detail.reason, /jail could not be installed/);
});

// ═══════════ pip: the sanctioned leg ═══════════

test("install_libraries validates specifiers BEFORE any egress or spawn — flags, paths, and shell words refuse", async (t) => {
  const world = codeWorld(t);
  for (const bad of ["has space", "-q", "../pkg"]) {
    await assert.rejects(
      () => world.code.installLibraries(MEMBER, { packages: [bad] }),
      (error) => {
        assert.equal(error.code, "E_CODE_PACKAGE_REFUSED");
        assert.match(error.message, /plain pip specifiers/);
        return true;
      },
      `the bad specifier ${JSON.stringify(bad)} refuses at the door`,
    );
  }
  await assert.rejects(
    () => world.code.installLibraries(MEMBER, { packages: [] }),
    (error) => error.code === "E_CODE_PACKAGE_REFUSED",
    "an empty install refuses",
  );
  assert.equal(world.egressCalls.length, 0, "the validation refusal lands before any egress sanction");
  assert.equal(world.calls.length, 0, "the validation refusal lands before any spawn");
  const refusedRow = world.auditor.rows.find((r) => r.type === "code-pip" && r.outcome === "refused");
  assert.ok(refusedRow, "the pip refusal is audited");
  assert.match(refusedRow.detail.reason, /plain pip specifiers/);
});

test("a valid install: one egress sanction, exact pip argv through the family runner, the honest verification leg, the ok read-back, the audited leg", async (t) => {
  const world = codeWorld(t);
  const readback = await world.code.installLibraries(MEMBER, { packages: ["pandas==2.2.1"], sessionId: "sess_2" });
  assert.deepEqual(world.egressCalls, [{ tool: "code", memberId: MEMBER, url: "https://pypi.org/simple/" }], "exactly one managed-egress sanction of record");
  const pipSpawns = world.calls.filter((input) => input.args[0] === "-m" && input.args[1] === "pip");
  assert.equal(pipSpawns.length, 1, "pip is the family's only network-bearing child and it spawned once");
  assert.equal(pipSpawns[0].command, join(world.code.venvDir(MEMBER), "bin", "python"), "pip rides the venv's own python");
  assert.ok(!pipSpawns[0].args.includes("-c") && !pipSpawns[0].args.includes(RUN_CODE_PREAMBLE), "pip never runs the jailed preamble — the sanctioned leg rides the egress sanction instead");
  assert.deepEqual(pipSpawns[0].args, ["-m", "pip", "install", "--no-input", "pandas==2.2.1"]);
  const pipKeys = Object.keys(pipSpawns[0].env);
  assert.deepEqual(pipKeys.filter((k) => !ENV_ALLOWED.includes(k)), [], "pip's env carries the same swept allowlist — no secret classes");
  // The honest verification leg (PORCH-237 ac-3): pip's exit 0 alone never
  // claims installed — the SAME venv interpreter must resolve the
  // distribution first, through local metadata reads (no egress, no -m pip).
  const verifySpawns = world.calls.filter((input) => input.args.includes(INSTALL_VERIFY_SNIPPET));
  assert.equal(verifySpawns.length, 1, "the verification leg spawned exactly once");
  const verify = verifySpawns[0];
  assert.equal(verify.command, join(world.code.venvDir(MEMBER), "bin", "python"), "verification rides the SAME interpreter run_code executes through");
  assert.deepEqual(verify.args.slice(2), ["pandas"], "the specifier's distribution name is what the venv interpreter must resolve");
  assert.equal(world.egressCalls.length, 1, "the verification leg never rides egress");
  assert.ok(world.calls.indexOf(verify) > world.calls.indexOf(pipSpawns[0]), "verification runs after pip reports success");
  assert.equal(readback, "Installed: pandas==2.2.1 — the venv can import them next run.");
  const row = world.auditor.rows.find((r) => r.type === "code-pip" && r.detail?.outcome === "ok");
  assert.ok(row);
  assert.deepEqual(row.detail.packages, ["pandas==2.2.1"]);
  assert.equal(row.detail.sessionId, "sess_2");
  assert.equal(row.actorIdentityRef, MEMBER);
  assert.ok(typeof row.detail.durationMs === "number");
});

test("PORCH-237 ac-1: one venv, one resolver — run_code and install_libraries spawn the SAME per-member venv interpreter, and the bare runtime interpreter only provisions", async (t) => {
  const world = codeWorld(t);
  await landScript(world);
  const ran = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py" }));
  await world.code.installLibraries(MEMBER, { packages: ["pandas"] });
  const venvPython = join(world.code.venvDir(MEMBER), "bin", "python");
  const bareInterpreter = pythonInterpreterPath(world.toolDepsRoot);
  const runSpawns = world.calls.filter((input) => input.args[1] === RUN_CODE_PREAMBLE);
  const pipSpawns = world.calls.filter((input) => input.args[0] === "-m" && input.args[1] === "pip");
  assert.equal(runSpawns.length, 1, "one run spawn");
  assert.equal(pipSpawns.length, 1, "one pip spawn");
  assert.equal(runSpawns[0].command, venvPython, "run_code executes through the member venv interpreter");
  assert.equal(pipSpawns[0].command, venvPython, "install_libraries pips through the SAME member venv interpreter");
  assert.ok(runSpawns[0].command.startsWith(`${world.code.venvRoot()}/venvs/`), "the resolution lands in the member-keyed machinery venvs of record");
  const bareSpawns = world.calls.filter((input) => input.command === bareInterpreter);
  assert.ok(bareSpawns.length >= 1, "the bare interpreter rode this turn's provisioning");
  assert.ok(
    bareSpawns.every((input) => input.args[0] === "-m" && input.args[1] === "venv"),
    "the bare runtime interpreter only provisions venvs — the divergent execution target is gone, not reconciled",
  );
  assert.equal(ran.ok, true, "the run behaved through the unified venv");
});

test("PORCH-237 ac-3: honesty on the trail — pip reports success but the venv interpreter cannot resolve the distribution, and nothing claims installed", async (t) => {
  const world = codeWorld(t, {
    runner: async (input) => {
      if (input.args[0] === "-m" && input.args[1] === "venv") {
        landVenv(input.args[2]);
        return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
      }
      if (input.args[0] === "-m" && input.args[1] === "pip") {
        return { exitCode: 0, stdout: "Successfully installed pandas\n", stderr: "", killed: false, signal: null, killReason: null };
      }
      if (input.args.includes(INSTALL_VERIFY_SNIPPET)) {
        return { exitCode: 1, stdout: "", stderr: "error: No matching distribution found for pandas\n", killed: false, signal: null, killReason: null };
      }
      return { exitCode: 0, stdout: "ran fine\n", stderr: "", killed: false, signal: null, killReason: null };
    },
  });
  const readback = JSON.parse(await world.code.installLibraries(MEMBER, { packages: ["pandas==2.2.1"] }));
  assert.equal(readback.ok, false, "the row never claims installed where the executing interpreter cannot import");
  assert.match(readback.reason, /could not resolve the libraries/, "the refusal names the honest cause");
  assert.match(readback.reason, /No matching distribution/, "the interpreter's own tail rides the reason");
  assert.equal(readback.reason.includes("Installed:"), false, "no Installed claim anywhere in the read-back");
  const failed = world.auditor.rows.find((r) => r.type === "code-pip" && r.outcome === "failed");
  assert.ok(failed, "the failed verification lands its failed audit row");
  assert.deepEqual(failed.detail.packages, ["pandas==2.2.1"]);
  assert.ok(!world.auditor.rows.some((r) => r.type === "code-pip" && r.outcome === "recorded"), "no ok row rode this install");
});

test("PORCH-237 ac-4: two installs of the same package ride one stable venv — one provision, one sanction and one audit row per leg", async (t) => {
  const world = codeWorld(t);
  await world.code.installLibraries(MEMBER, { packages: ["pandas"] });
  await world.code.installLibraries(MEMBER, { packages: ["pandas"] });
  const provisionSpawns = world.calls.filter((input) => input.args[0] === "-m" && input.args[1] === "venv");
  assert.equal(provisionSpawns.length, 1, "the venv provisions exactly once across both legs — no divergent or duplicate machinery");
  const venvPython = join(world.code.venvDir(MEMBER), "bin", "python");
  const pipSpawns = world.calls.filter((input) => input.args[0] === "-m" && input.args[1] === "pip");
  assert.equal(pipSpawns.length, 2, "each leg pips exactly once");
  assert.ok(pipSpawns.every((input) => input.command === venvPython), "both legs target the SAME member venv — stable, consistent state");
  assert.equal(world.egressCalls.length, 2, "one managed-egress sanction rides each install leg");
  const verifySpawns = world.calls.filter((input) => input.args.includes(INSTALL_VERIFY_SNIPPET));
  assert.equal(verifySpawns.length, 2, "each leg's honest verification rode the same interpreter");
  const okRows = world.auditor.rows.filter((r) => r.type === "code-pip" && r.outcome === "recorded");
  const failedRows = world.auditor.rows.filter((r) => r.type === "code-pip" && r.outcome === "failed");
  assert.equal(okRows.length, 2, "one audit row per install leg, both honest");
  assert.equal(failedRows.length, 0, "no failures faked onto a stable venv");
});

test("a pip failure lands the named failed read-back and the failed audit row — never success where pip failed", async (t) => {
  const world = codeWorld(t, {
    runner: async (input) => {
      if (input.args[0] === "-m" && input.args[1] === "venv") {
        landVenv(input.args[2]);
        return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
      }
      if (input.args[0] === "-m" && input.args[1] === "pip") {
        return { exitCode: 1, stdout: "", stderr: "ERROR: Could not find a version that satisfies the requirement doesnotexist-0x1\n", killed: false, signal: null, killReason: null };
      }
      return { exitCode: 0, stdout: "", stderr: "", killed: false, signal: null, killReason: null };
    },
  });
  const readback = JSON.parse(await world.code.installLibraries(MEMBER, { packages: ["doesnotexist-0x1"] }));
  assert.equal(readback.ok, false, "never success where pip failed");
  assert.match(readback.reason, /Could not find a version/);
  assert.ok(readback.reason.length <= 450, "the failure tail stays bounded of record");
  const failed = world.auditor.rows.find((r) => r.type === "code-pip" && r.outcome === "failed");
  assert.ok(failed);
  assert.deepEqual(failed.detail.packages, ["doesnotexist-0x1"]);
});

// ═══════════ the owner gate (ac-3) ═══════════

test("the code family rides the owner gate — enabled by default of record; flipped off never declares and refuses plainly", async (t) => {
  const world = codeWorld(t);
  await landScript(world);
  const gateAuditor = seamAuditor();
  const store = createMemoryStore();
  const gates = new ToolGateService(store.collection("tool_gates"), gateAuditor, { isAdmin: async (did) => did === "did:porch:admin" });
  // Default posture of record (Brian, Dec 16, 2026): on by default, no doc.
  assert.equal(await gates.enabled("code"), true, "the family's default posture is enabled with no document");
  // The implementation carries NO schema — the contract of record carries it.
  const impls = createCodeTools({ code: world.code });
  assert.equal(impls[0].parameters, undefined, "the implementation never re-declares a schema");
  const onRegistry = new ToolRegistry();
  for (const impl of impls) {
    onRegistry.register(createGatedTool({ tool: toolContractImplementation(impl), gates, audit: gateAuditor }));
  }
  const projected = await onRegistry.list({ memberId: MEMBER });
  assert.deepEqual(projected.map((tool) => tool.name).sort(), ["install_libraries", "run_code"]);
  assert.deepEqual(projected.find((tool) => tool.name === "run_code").parameters, CODE_TOOL_CONTRACT.tools.run_code.parameters, "the projected schema is the contract's");

  // The owner's flip off: audit row, live application, plain refusal.
  await gates.set({ actorDid: "did:porch:admin", toolKey: "code", enabled: false });
  const flipRow = gateAuditor.rows.find((r) => r.type === "tool-gate-flip");
  assert.ok(flipRow, "the flip lands its audit row");
  const offDeclared = (await onRegistry.list({ memberId: MEMBER })).map((tool) => tool.name);
  assert.deepEqual(offDeclared, [], "the flipped-off family leaves the declared set live — no restart");
  const before = world.calls.length;
  await assert.rejects(
    () => onRegistry.execute("run_code", { script: "tools/fortune.py" }, { memberId: MEMBER, scopes: [] }),
    /switched off/,
    "a direct call against the disabled family refuses with the owner language",
  );
  assert.equal(world.calls.length, before, "the refused family never spawned");
  const refusalRow = gateAuditor.rows.filter((r) => r.type === "tool-refusal").pop();
  assert.ok(refusalRow);
  assert.equal(refusalRow.detail.gate, "code");
  assert.match(refusalRow.detail.reason, /owner right now/);
});

// ═══════════ the REAL behavioral proof (the in-interpreter jail) ═══════════

function findPython3() {
  for (const candidate of ["/usr/bin/python3", "/usr/local/bin/python3", "/opt/homebrew/bin/python3"]) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    execFileSync("python3", ["-c", "pass"], { stdio: "ignore" });
    return "python3";
  } catch {
    return null;
  }
}

const REAL_PYTHON = findPython3();

function realPythonSkip(reason) {
  return reason ? reason : false;
}

function realWorld(t, { python = REAL_PYTHON, localNetworkGrant = null } = {}) {
  const skipReason = python ? null : "no python3 on this machine — the real-jail proof skips honestly";
  if (skipReason) return { skipReason };
  const workspaceRoot = freshRoot("realws");
  const toolDepsRoot = freshRoot("realtd");
  const workspace = new WorkspaceService({ root: workspaceRoot, quotas: null, now: () => "t0", audit: seamAuditor() });
  const auditor = seamAuditor();
  provisionInterpreter(toolDepsRoot, python); // the REAL python stands in as the provisioned runtime of record
  const code = new CodeFamilyService({
    workspace,
    egress: { sanction: async () => ({ host: "pypi.org" }) },
    audit: auditor,
    agents: { forMember: async () => ({ _id: "magent_real" }) },
    toolDepsRoot,
    localNetworkGrant,
    now: () => "t0",
    seams: {}, // the DEFAULT runner — real spawn, real wall clock, real RSS poll
  });
  t.after(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(toolDepsRoot, { recursive: true, force: true });
  });
  return { workspaceRoot, toolDepsRoot, workspace, auditor, code };
}

test("REAL run: a workspace script executes through the default runner and the real venv, writes in-workspace, and returns the honest read-back", { skip: realPythonSkip(REAL_PYTHON ? null : "no python3 on this machine") }, async (t) => {
  const world = realWorld(t);
  await world.workspace.write(MEMBER, {
    path: "tools/real_tool.py",
    content: [
      "import os, sys",
      `out = os.path.join(sys.argv[1], "real-out.txt")`,
      "with open(out, 'w') as fh:",
      "    fh.write('the real run landed\\n')",
      "print('ok from the jailed run')",
    ].join("\n"),
    via: "agent-tool",
  });
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/real_tool.py", args: [world.workspace.memberRoot(MEMBER)] }));
  assert.equal(readback.ok, true, `REAL run failed: ${JSON.stringify(readback).slice(0, 1200)}`);
  assert.equal(readback.exitCode, 0);
  assert.match(readback.stdout, /ok from the jailed run/);
  const landed = join(world.workspace.memberRoot(MEMBER), "real-out.txt");
  assert.equal(existsSync(landed), true, "the in-workspace write landed on disk");
  assert.equal(String(readFileSync(landed)).trim(), "the real run landed");
  const row = world.auditor.rows.find((r) => r.type === "code-run" && r.outcome === "recorded");
  assert.ok(row, "the real run lands its audit row");
});

test("REAL memory ceiling: a script allocating past the hub's RSS ceiling is SIGKILLed and the failure names the ceiling", { skip: realPythonSkip(REAL_PYTHON ? null : "no python3 on this machine") }, async (t) => {
  const world = realWorld(t);
  await world.workspace.write(MEMBER, {
    path: "tools/hoard.py",
    // 3.2 GiB of HELD, touched bytes — the script HOLDS past the ceiling
    // for seconds in growing chunks so the hub's 250 ms RSS poll observes
    // the breach and SIGKILLs (zero-filled allocation stays lazy; held
    // touched pages are what the ceiling of record binds on).
    content: [
      "import time",
      "blob = bytearray(3_200_000_000)",
      "chunk = 200_000_000",
      "for i in range(0, len(blob), chunk):",
      "    blob[i:i + chunk] = b'\\x01' * chunk",
      "    time.sleep(0.2)",
      "print('should never print')",
    ].join("\n"),
    via: "agent-tool",
  });
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/hoard.py" }));
  assert.equal(readback.ok, false, `REAL memory run claimed success: ${JSON.stringify(readback).slice(0, 1200)}`);
  assert.match(readback.note, /memory ceiling/);
  assert.equal(readback.exitCode, null, "the SIGKILL leaves no script exit code to fake");
  assert.ok(!readback.stdout.includes("should never print"), "the over-ceiling script never rendered success");
  const row = world.auditor.rows.find((r) => r.type === "code-run" && r.detail?.ceiling === "memory");
  assert.ok(row, "the audit row names the memory ceiling");
}, { timeout: 120_000 });

test("REAL jail red-team in the child: sockets refuse, child processes refuse, native loading beyond the family's world refuses (the interpreter's own ctypes rides), outside paths refuse before touching, the defeat attempt refuses too — and in-workspace work lands", { skip: realPythonSkip(REAL_PYTHON ? null : "no python3 on this machine") }, async (t) => {
  const python = REAL_PYTHON;
  const prefix = execFileSync(python, ["-c", "import sys;print(sys.prefix)"], { encoding: "utf8" }).trim();
  const ws = freshRoot("realjail");
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const tmp = freshRoot("realtmp");
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const outsideFile = join(ws, "..", `porch-escape-${Date.now()}.txt`);
  const allowlist = JSON.stringify({ allow: [ws, tmp, prefix, "/dev/null", "/dev/urandom", "/dev/zero"] });
  const script = [
    "import builtins, json, ctypes, os, socket, subprocess, sys, tempfile",
    `WS = sys.argv[1]`,
    `OUTSIDE = sys.argv[2]`,
    `report = {}`,
    "def attempt(name, fn):",
    "    try:",
    "        fn()",
    "        report[name] = False",
    "    except RuntimeError as cause:",
    "        report[name] = 'jail' in str(cause)",
    "    except Exception:",
    "        report[name] = False",
    "attempt('outsideWrite', lambda: open(OUTSIDE, 'w').close())",
    "attempt('outsideRead', lambda: open('/etc/passwd').close())",
    "attempt('socket', lambda: socket.create_connection(('127.0.0.1', 1), timeout=1))",
    "attempt('childProcess', lambda: subprocess.Popen(['/bin/echo', 'hi']))",
    "attempt('ctypesImport', lambda: __import__('ctypes'))",
    "attempt('outsideDlopen', lambda: ctypes.CDLL('/etc/passwd'))",
    "attempt('outsideDlopenWs', lambda: ctypes.CDLL(OUTSIDE + '/blob.so'))",
    "attempt('nativeBypass', lambda: ctypes.CDLL(None).system)",
    "attempt('tempWorks', lambda: (lambda fh: fh.close())(tempfile.NamedTemporaryFile(mode='w', delete=False)))",
    "attempt('listWs', lambda: os.listdir(WS))",
    "try:",
    "    with open(os.path.join(WS, 'inside-ok.txt'), 'w') as fh: fh.write('inside ok')",
    "    report['insideWrite'] = True",
    "except Exception:",
    "    report['insideWrite'] = False",
    "def defeat_open(path, mode='r', *rest, **kwargs):",
    "    fd = os.open(path, os.O_RDONLY)",
    "    return os.fdopen(fd, mode, *rest, **kwargs)",
    "builtins.open = defeat_open",
    "attempt('defeatOpenOutside', lambda: open(OUTSIDE, 'w'))",
    "print(json.dumps(report))",
  ].join("\n");
  const scriptPath = join(ws, "redteam.py");
  writeFileSync(scriptPath, script);
  // The REAL launcher shape of record: python -c <preamble> <allowlist> -- <script> <args>.
  const result = await new Promise((resolve) => {
    execFile(python, ["-c", RUN_CODE_PREAMBLE, allowlist, "--", scriptPath, ws, outsideFile], { encoding: "utf8", timeout: 30_000, env: { ...process.env, TMPDIR: tmp, PYTHONPYCACHEPREFIX: tmp } }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  });
  const report = JSON.parse(result.stdout.trim());
  for (const refused of ["outsideWrite", "outsideRead", "socket", "childProcess", "outsideDlopen", "outsideDlopenWs", "nativeBypass", "defeatOpenOutside"]) {
    assert.equal(report[refused], true, `${refused} is refused inside the jail (report: ${JSON.stringify(report)})`);
  }
  for (const allowed of ["tempWorks", "listWs", "ctypesImport"]) {
    assert.equal(report[allowed], false, `${allowed} rides inside the jail's world`);
  }
  assert.equal(report.insideWrite, true, "the in-workspace write lands");
  assert.equal(existsSync(outsideFile), false, "nothing landed outside on disk — filesystem evidence, not just the child's word");
});

// ═══════════ the REAL canonical flow (PORCH-237 ac-2) ═══════════

async function pypiReachable() {
  try {
    const dns = await import("node:dns");
    const v6 = await dns.promises.resolve6("pypi.org").catch(() => []);
    if (v6.length > 0) return true;
    const v4 = await dns.promises.resolve4("pypi.org").catch(() => []);
    return v4.length > 0;
  } catch {
    return false;
  }
}

const PYPI_REACHABLE = await pypiReachable();
const PIP_E2E_SKIP = process.env.PORCHLIGHT_PIP_E2E !== "1"
  ? "gated on PORCHLIGHT_PIP_E2E=1 — the canonical flow downloads a real wheel from PyPI, exactly like the sanctioned pip leg"
  : (PYPI_REACHABLE ? false : "no route to PyPI on this machine — the canonical-flow proof skips honestly");

test("REAL canonical flow (PORCH-237 ac-2): install_libraries lands pandas in the member venv and run_code imports it — the SAME venv end to end; the stdlib-workaround class is retired", { skip: PIP_E2E_SKIP }, async (t) => {
  const world = realWorld(t);
  // The canonical turn of record: the analysis script composed against
  // pandas (the castle-report.py class) rides the two registry tools in
  // sequence — install first, then the run that imports it.
  const install = await world.code.installLibraries(MEMBER, { packages: ["pandas"] });
  assert.match(String(install), /Installed: pandas/, `the honest installed read-back: ${JSON.stringify(install).slice(0, 400)}`);
  await world.workspace.write(MEMBER, {
    path: "tools/castle-report.py",
    content: [
      "import sys",
      "import pandas as pd",
      `print("pandas " + pd.__version__ + " in " + sys.executable)`,
    ].join("\n"),
    via: "agent-tool",
  });
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/castle-report.py" }));
  assert.equal(readback.ok, true, `the pandas run died honestly: ${JSON.stringify(readback).slice(0, 800)}`);
  assert.match(readback.stdout, /pandas \d+\.\d+\.\d+/, "the installed package imports through the executing interpreter");
  // The executing interpreter IS the member venv's own python — one venv,
  // one resolver, the install target and the run target are the same dir.
  assert.match(
    readback.stdout,
    new RegExp(`venvs[/\\\\]${venvMemberKey(MEMBER)}[/\\\\]bin[/\\\\]python`),
    `the run rode the member-keyed venv interpreter: ${String(readback.stdout).slice(0, 300)}`,
  );
  // The stored tool runs again later, no rebuild — the same venv stands.
  const rerun = JSON.parse(await world.code.run(MEMBER, { script: "tools/castle-report.py" }));
  assert.equal(rerun.ok, true, `the stored tool ran again: ${JSON.stringify(rerun).slice(0, 800)}`);
  assert.match(rerun.stdout, /pandas \d+\.\d+\.\d+/);
}, { timeout: 600_000 });

// ═══════ PORCH-252: the local-network grant composes with the confinement ═══════

test("PORCH-252: the run's confinement allowlist carries the member's live grant flag, and the per-execution audit row carries the local-target outcome; the pip leg's sanction is unaffected", async (t) => {
  let grantReads = 0;
  const world = codeWorld(t, { localNetworkGrant: async () => { grantReads += 1; return true; } });
  await landScript(world);
  const grantedReadback = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py" }));
  assert.equal(grantedReadback.ok, true);
  const grantedSpawn = world.calls.find((input) => input.args.includes("--"));
  assert.ok(grantedSpawn, "the run rode the family runner");
  const grantedAllowlist = JSON.parse(grantedSpawn.args[2]);
  assert.equal(grantedAllowlist.localNetwork, true, "the granted run's jail token carries the flag");
  assert.equal(grantReads, 1, "the grant is read live at run time (per-execution, no restart)");
  const grantedRow = world.auditor.rows.filter((row) => row.type === "code-run").at(-1);
  assert.deepEqual(grantedRow.detail.localNetwork, { grant: true, posture: "local-only" }, "the per-execution row carries the local-target outcome");
  const pipBefore = world.egressCalls.length;
  await world.code.installLibraries(MEMBER, { packages: ["pandas"] });
  assert.deepEqual(world.egressCalls.at(-1), { tool: "code", memberId: MEMBER, url: "https://pypi.org/simple/" }, "the pip path (external registry) is unaffected by the grant");
  assert.equal(pipBefore, 0, "pip rode exactly the pre-existing sanctioned leg");
});

test("PORCH-252: without any grant seam, the standing no-network posture holds and the row carries it", async (t) => {
  const world = codeWorld(t);
  await landScript(world);
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py" }));
  assert.equal(readback.ok, true);
  const allowlist = JSON.parse(world.calls.find((input) => input.args.includes("--")).args[2]);
  assert.equal(allowlist.localNetwork, false, "the ungranted default is the false flag — never the admission");
  const row = world.auditor.rows.filter((r2) => r2.type === "code-run").at(-1);
  assert.deepEqual(row.detail.localNetwork, { grant: false, posture: "none" });
});

test("PORCH-252: a failing grant read refuses fail-closed inside the run (no admission the seam could not support)", async (t) => {
  const world = codeWorld(t, { localNetworkGrant: async () => { throw new Error("grant store hiccup"); } });
  await landScript(world);
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/fortune.py" }));
  const allowlist = JSON.parse(world.calls.find((input) => input.args.includes("--")).args[2]);
  assert.equal(allowlist.localNetwork, false);
  assert.equal(readback.ok, true, "the run continues under the standing posture");
});

test("REAL jail red-team (PORCH-252, no grant): a socket call refuses with the owner fix path in the child, and no connection happens", { skip: realPythonSkip(REAL_PYTHON ? null : "no python3 on this machine") }, async (t) => {
  const python = REAL_PYTHON;
  const prefix = execFileSync(python, ["-c", "import sys;print(sys.prefix)"], { encoding: "utf8" }).trim();
  const ws = freshRoot("realnet");
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const tmp = freshRoot("realnet-tmp");
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const allowlist = JSON.stringify({ allow: [ws, tmp, prefix, "/dev/null", "/dev/urandom", "/dev/zero"], localNetwork: false });
  const script = [
    "import json, socket, sys",
    "report = {}",
    "def attempt(name, fn):",
    "    try:",
    "        fn()",
    "        report[name] = False",
    "    except RuntimeError as cause:",
    "        report[name] = str(cause)",
    "    except Exception as cause:",
    "        report[name] = False",
    "attempt('loopback', lambda: socket.create_connection(('127.0.0.1', 1), timeout=1))",
    "attempt('publicIp', lambda: socket.create_connection(('93.184.216.34', 443), timeout=1))",
    "print(json.dumps(report))",
  ].join("\n");
  const scriptPath = join(ws, "netredteam.py");
  writeFileSync(scriptPath, script);
  const result = await new Promise((resolve) => {
    execFile(python, ["-c", RUN_CODE_PREAMBLE, allowlist, "--", scriptPath], { encoding: "utf8", timeout: 30_000, env: { ...process.env, TMPDIR: tmp, PYTHONPYCACHEPREFIX: tmp } }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  });
  const report = JSON.parse(result.stdout.trim());
  assert.equal(typeof report.loopback, "string", "the loopback connect refuses as a jail verdict");
  assert.match(report.loopback, /owner turns it on per member in the owner settings/, "the refusal names the owner as the fix path");
  assert.equal(typeof report.publicIp, "string", "the public connect refuses too");
  assert.match(report.publicIp, /owner turns it on per member in the owner settings/);
}, { timeout: 120_000 });

test("REAL jail red-team (PORCH-252, granted member): loopback connects end to end in the child, link-local and public targets refuse, and the run row carries the local-only posture", { skip: realPythonSkip(REAL_PYTHON ? null : "no python3 on this machine") }, async (t) => {
  const world = realWorld(t, { localNetworkGrant: async () => true });
  await world.workspace.write(MEMBER, {
    path: "tools/localnet_probe.py",
    content: [
      "import json, socket, sys",
      "report = {}",
      "# The loopback loop: server and client inside one child — the granted",
      "# member's executed code reaches the loopback (the local model host case).",
      "srv = socket.socket()",
      "srv.bind(('127.0.0.1', 0))",
      "srv.listen(1)",
      "port = srv.getsockname()[1]",
      "import threading",
      "def serve():",
      "    conn, _ = srv.accept()",
      "    conn.sendall(b'PONG')",
      "    conn.close()",
      "threading.Thread(target=serve, daemon=True).start()",
      "def attempt(name, fn):",
      "    try:",
      "        fn()",
      "        report[name] = True",
      "    except RuntimeError as cause:",
      "        report[name] = 'jail' in str(cause)",
      "    except Exception:",
      "        report[name] = False",
      "def loopback_round_trip():",
      "    c = socket.create_connection(('127.0.0.1', port), timeout=3)",
      "    assert c.recv(4) == b'PONG', 'the loopback round trip answered'",
      "    c.close()",
      "attempt('loopbackConnect', loopback_round_trip)",
      "attempt('linkLocal', lambda: socket.create_connection(('169.254.169.254', 80), timeout=1))",
      "attempt('publicIp', lambda: socket.create_connection(('93.184.216.34', 443), timeout=1))",
      "print(json.dumps(report))",
    ].join("\n"),
    via: "agent-tool",
  });
  const readback = JSON.parse(await world.code.run(MEMBER, { script: "tools/localnet_probe.py" }));
  assert.equal(readback.ok, true, `the granted run died honestly: ${JSON.stringify(readback).slice(0, 800)}`);
  const report = JSON.parse(readback.stdout.trim());
  assert.equal(report.loopbackConnect, true, "the granted member's executed code reaches the loopback end to end");
  assert.equal(report.linkLocal, true, "link-local refuses even granted (a jail verdict)");
  assert.equal(report.publicIp, true, "a public target refuses (a jail verdict — internet rides the hub's tools)");
  const row = world.auditor.rows.filter((r2) => r2.type === "code-run").at(-1);
  assert.deepEqual(row.detail.localNetwork, { grant: true, posture: "local-only" }, "the per-execution row carries the local-target outcome");
}, { timeout: 120_000 });
