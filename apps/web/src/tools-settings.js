// PORCH-200: the owner Tools surface's pure model — the honest presentation
// of one tool-family row's three truths (the gate, the dependency, the
// capability) and the provisioning-run status. Every rule of record (the
// pair-1 gate path, the dependency reporter, the provisioning trigger) is
// enforced hub-side in the agent module; this module NEVER re-enforces it.
// Its job is honest presentation: label the states, name the fix path, and
// never dress a missing dependency up as anything but missing.
// Zero DOM, no React: node --test loads it without a loader.

/** One tool-family row's state: the runnable fact and the severity the row
 * renders its dependency line in (ok / missing / failed / none). */
export function toolRowState(row) {
	const r = row ?? {};
	const state = r.dependency?.state ?? "none";
	const severity = state === "failed" ? "error" : state === "missing" ? "warning" : "default";
	return {
		runnable: r.runnable === true,
		gateEnabled: r.enabled === true,
		severity,
		state,
	};
}

/** The plain-language dependency line: provisioned with its stamp, missing
 * or failed with the hub's own reason (never an invented stand-in). */
export function dependencyLine(row) {
	const dependency = row?.dependency ?? null;
	if (!dependency) return "No dependency of record for this family.";
	if (dependency.state === "provisioned") {
		return dependency.installedAt ? `Provisioned ${familyTimeCopy(dependency.installedAt)}.` : "Provisioned.";
	}
	const reason = typeof dependency.reason === "string" && dependency.reason.length > 0 ? dependency.reason : null;
	if (reason) return reason;
	return dependency.state === "failed" ? "Provisioning failed — Install to try again." : "Not provisioned yet — Install to provision it.";
}

/** The one recent-activity line for a flip or install row (the audit rows'
 * own actor and time; the outcome rides the verb). */
export function activityLine(activity) {
	const row = activity ?? {};
	const actor = typeof row.by === "string" && row.by.length > 0 ? row.by : "the owner";
	const when = row.at ? familyTimeCopy(row.at) : "";
	const verb = row.type === "install" ? (row.outcome === "failed" ? "Install failed" : "Install ran") : row.outcome === "recorded" ? "Gate flipped" : "Gate change";
	return `${verb} by ${actor}${when ? ` · ${when}` : ""}`;
}

/** The provisioning-run status line beside the rows (the poll's read):
 * running names the dependency, a settled run names the outcome, idle
 * renders nothing. */
export function provisionStatusLine(provision) {
	const run = provision ?? null;
	if (!run) return null;
	if (run.running === true) return `Provisioning ${run.dependency}… this can take a couple of minutes; the families flip live when it lands.`;
	if (run.state === "ok") return `Provisioning ${run.dependency} finished ${familyTimeCopy(run.finishedAt)} — the affected families are live on the next read.`;
	return `Provisioning ${run.dependency} failed: ${run.reason ?? "the run did not land."} Install again to retry.`;
}

/** The date rendering of record for stamps (the hub's UTC stamp in plain
 * form; deterministic across devices, never a relative-time guess). */
export function familyTimeCopy(at) {
	if (typeof at !== "string" || !at) return "";
	const parsed = new Date(at);
	if (Number.isNaN(parsed.getTime())) return at;
	const pad = (n) => String(n).padStart(2, "0");
	return `${parsed.getUTCFullYear()}-${pad(parsed.getUTCMonth() + 1)}-${pad(parsed.getUTCDate())} ${pad(parsed.getUTCHours())}:${pad(parsed.getUTCMinutes())} UTC`;
}

/** True when the row's blocking dependency is one the owner can install
 * (the dependency key of record, not the family key). */
export function installDependencyOf(row) {
	const dependency = row?.dependency ?? null;
	if (!dependency) return null;
	const name = dependency.dependency;
	return typeof name === "string" && name.length > 0 ? name : null;
}
