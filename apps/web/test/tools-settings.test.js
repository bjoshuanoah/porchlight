// PORCH-200: the owner Tools surface — the pure model exercised directly
// (row state, dependency lines, activity lines, provisioning status copy),
// and the wiring contracts as source pins (the settings-shell case, the
// actions' one read/one flip/one provision, the ruled Tools item). The hub
// owns every rule; these tests pin honest presentation and the ONE write
// path per concern.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import {
	activityLine,
	dependencyLine,
	installDependencyOf,
	latestActivityLine,
	provisionStatusLine,
	toolRowState,
	familyTimeCopy,
} from "../src/tools-settings.js";

const webRoot = join(dirname(fileURLToPath(new URL(import.meta.url))), "..");
const src = async (file) => await readFile(join(webRoot, file), "utf8");

const provisionedRow = (extra = {}) => ({
	toolKey: "jobs",
	enabled: true,
	runnable: true,
	capabilityLine: "Reminders and recurring agent turns on schedules the member manages.",
	dependency: { dependency: "scheduler", state: "provisioned", reason: null, installedAt: "2026-12-15T13:00:00.000Z" },
	recentActivity: [{ type: "gate-flip", by: "did:porch:owner", at: "2026-12-15T10:00:00.000Z", outcome: "recorded" }],
	...extra,
});

const missingRow = (extra = {}) => ({
	toolKey: "pdf",
	enabled: true,
	runnable: false,
	capabilityLine: "Composes text and rich-layout documents as PDFs into the workspace.",
	dependency: { dependency: "engine", state: "missing", reason: "the headless browser engine has not been provisioned yet — use the Install button on the Tools surface.", installedAt: null },
	recentActivity: [],
	...extra,
});

test("the row state rides the dependency of record: failed and missing render warning/error, no state renders nothing", () => {
	assert.deepEqual(toolRowState(provisionedRow()), { runnable: true, gateEnabled: true, severity: "default", state: "provisioned" });
	assert.equal(toolRowState(missingRow()).severity, "warning");
	assert.equal(toolRowState(missingRow({ dependency: { dependency: "engine", state: "failed", reason: "the engine could not install" } })).severity, "error");
	assert.equal(toolRowState({ toolKey: "search", dependency: null }).state, "none");
	assert.equal(toolRowState(null).state, "none");
});

test("the dependency line is the hub's own reason verbatim; provisioned rows carry the stamp; no line is invented", () => {
	const missing = missingRow();
	assert.equal(dependencyLine(missing), missing.dependency.reason, "the hub's plain language rides verbatim");
	assert.equal(dependencyLine(provisionedRow()), "Provisioned 2026-12-15 13:00 UTC.");
	assert.equal(dependencyLine({ dependency: { state: "provisioned", reason: null, installedAt: null } }), "Provisioned.");
	// A failed row with a hub reason keeps it; without one, the line names
	// the retry affordance instead of staying silent.
	assert.equal(dependencyLine({ dependency: { state: "failed", reason: "the engine could not install: unreachable" } }), "the engine could not install: unreachable");
	assert.match(dependencyLine({ dependency: { state: "failed", reason: null } }), /Install to try again/);
	assert.match(dependencyLine({ dependency: null }), /No dependency of record/);
	// The member-facing fix path is the owner at every turn: a missing
	// family's line never says "broken", it says what stands between the
	// member and the tool.
	assert.match(dependencyLine(missingRow({ dependency: { state: "missing", reason: null } })), /Install to provision/);
});

test("the latest-status line renders the newest row only — display names, never DIDs, no run-on history", () => {
	// A gate flip names the actor resolved hub-side (a display name of
	// record, never a DID) and the time.
	assert.equal(
		activityLine({ type: "gate-flip", by: "Brian Noah", at: "2026-12-15T10:00:00.000Z", outcome: "recorded" }),
		"Gate flipped by Brian Noah · 2026-12-15 10:00 UTC",
	);
	// A failed install keeps the pattern of record with the resolved name.
	assert.equal(
		activityLine({ type: "install", by: "Brian Noah", at: "2026-12-15T11:00:00.000Z", outcome: "failed" }),
		"Install failed by Brian Noah · 2026-12-15 11:00 UTC",
	);
	// A null actor is the hub's own boot/setup attribution — never a DID.
	assert.equal(
		activityLine({ type: "install", by: null, at: "2026-12-15T11:00:00.000Z", outcome: "failed" }),
		"Install failed by the hub · 2026-12-15 11:00 UTC",
	);
	// A successful install renders the provisioned status itself — the
	// stamp is the status, no actor line invented.
	assert.equal(activityLine({ type: "install", by: "Brian Noah", at: "2026-12-15T13:00:00.000Z", outcome: "succeeded" }), "Provisioned 2026-12-15 13:00 UTC.");
});

test("latestActivityLine rides the newest row and never duplicates the provisioned stamp", () => {
	// The newest row only: an older flip beneath a newer flip never renders.
	assert.equal(
		latestActivityLine({ dependency: null, recentActivity: [
			{ type: "gate-flip", by: "Brian Noah", at: "2026-12-15T12:00:00.000Z", outcome: "recorded" },
			{ type: "gate-flip", by: "Ada", at: "2026-12-15T10:00:00.000Z", outcome: "recorded" },
		] }),
		"Gate flipped by Brian Noah · 2026-12-15 12:00 UTC",
	);
	// A provisioned family whose latest row is the provisioning success
	// hides the line: "Provisioned <time>." already rides the dependency
	// line — the status never renders twice.
	assert.equal(latestActivityLine(provisionedRow({ recentActivity: [{ type: "install", by: "Brian Noah", at: "2026-12-15T13:00:00.000Z", outcome: "succeeded" }] })), "");
	assert.equal(latestActivityLine(missingRow()), "");
});

test("the provisioning status copy names the run, the live flip, and the failure's retry", () => {
	assert.match(provisionStatusLine({ dependency: "engine", running: true }), /Provisioning engine…/);
	assert.match(provisionStatusLine({ dependency: "engine", running: true, startedAt: "x" }), /flip live when it lands/, "the running line promises the honest no-restart flip");
	assert.match(provisionStatusLine({ dependency: "engine", running: false, state: "ok", finishedAt: "2026-12-15T13:00:00.000Z" }), /finished|next read/);
	const failed = provisionStatusLine({ dependency: "engine", running: false, state: "failed", reason: "the engine could not install" });
	assert.match(failed, /failed/);
	assert.match(failed, /the engine could not install/);
	assert.match(failed, /Install again to retry/);
	assert.equal(provisionStatusLine(null), null, "an idle hub renders no provisioning line");
});

test("PORCH-214 ac-9: no finished/success line renders while a failed row stands — the report names the failures", () => {
	// The live Dec 16 case of record: a finished announcement beside a
	// failed family. With failed rows standing, the run report names them
	// with their causes and never claims the families are live.
	const mixed = provisionStatusLine({
		dependency: "parsers",
		running: false,
		state: "ok",
		finishedAt: "2026-12-16T16:25:00.000Z",
		failedRows: [
			{ dependency: "whisper", reason: "the runtime package's transcription stage could not resolve — the hub re-provisions it on its next boot" },
		],
	});
	assert.match(mixed, /still failed: whisper — the runtime package's transcription stage could not resolve/);
	assert.doesNotMatch(mixed, /the affected families are live/, "no success line against a failed row");
	assert.doesNotMatch(mixed, /porchlight|re-run|terminal/, "no command-line instruction renders anywhere");
	// A run whose touched row failed keeps the failure line — never a
	// finished announcement.
	const touchedFailed = provisionStatusLine({
		dependency: "engine",
		running: false,
		state: "failed",
		reason: "the headless browser engine could not install (exit 1): download failed",
		failedRows: [{ dependency: "engine", reason: "the headless browser engine could not install (exit 1): download failed" }],
	});
	assert.match(touchedFailed, /Provisioning engine failed/);
	assert.doesNotMatch(touchedFailed, /finished/, "a failed run never announces finished");
	// Missing/empty failedRows (an older hub or an unresolvable manifest)
	// keeps the honest success line — nothing invented.
	const clean = provisionStatusLine({ dependency: "parsers", running: false, state: "ok", finishedAt: "2026-12-16T17:00:00.000Z" });
	assert.match(clean, /the affected families are live on the next read/);
	const noRows = provisionStatusLine({ dependency: "parsers", running: false, state: "ok", finishedAt: "2026-12-16T17:00:00.000Z", failedRows: [] });
	assert.match(noRows, /the affected families are live on the next read/);
});

test("the Install affordance targets the FAMILY'S dependency key, never the family key", () => {
	assert.equal(installDependencyOf(provisionedRow()), "scheduler");
	assert.equal(installDependencyOf(missingRow()), "engine");
	assert.equal(installDependencyOf({ toolKey: "search", dependency: null }), null, "a family with no dependency carries no Install");
});

test("stamps render in plain UTC form (deterministic across devices); unparsable stamps stay verbatim", () => {
	assert.equal(familyTimeCopy("2026-12-15T13:00:00.000Z"), "2026-12-15 13:00 UTC");
	assert.equal(familyTimeCopy("not-a-stamp"), "not-a-stamp");
	assert.equal(familyTimeCopy(""), "");
});

test("the component wiring pins: the ONE read, the ONE gate write path, and the provision trigger", async () => {
	const component = await src("src/tools-settings.jsx");
	// Nothing renders provisioned at half-landing: the Install button hides
	// while a run is in flight, and the failed state keeps its line.
	assert.match(component, /provisionRunning \|\| busy/);
	// The poll rides the surface's own provision status (the ONE read).
	assert.match(component, /loadToolSurface/);
	assert.match(component, /setInterval\(\(\) => void read\(\), 1000\)/);
	// The activity line is the latest status of record (no run-on audit
	// chain) with the hub-resolved display names — never a DID.
	assert.match(component, /latestActivityLine\(row\)/);
	assert.doesNotMatch(component, /did:porch:/);
	// The gate write and the provision write ride the actions' named paths.
	assert.match(component, /actions\.setToolGate\(row\.toolKey, checked\)/);
	assert.match(component, /actions\.provisionToolDependency\(dependency\)/);

	const actions = await src("src/agent-actions.js");
	assert.match(actions, /loadToolSurface: \(\) => request\(connection\(\), "agent\/tool-gates"\)/);
	assert.match(actions, /setToolGate: \(toolKey, enabled\) => request\(connection\(\), `agent\/tool-gates\/\$\{enc\(toolKey\)\}`/);
	assert.match(actions, /provisionToolDependency: \(dependency\) => request\(connection\(\), "agent\/tool-gates\/provision"/);

	const shell = await src("src/settings-shell.jsx");
	assert.match(shell, /case 'ai\/tools':/);
	assert.match(shell, /ToolSettingsScreen/);
});
