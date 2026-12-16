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

/** The one recent-activity line — the family's LATEST status (the owner's
 * cleanup ruling, Dec 16 2026: no run-on audit history, just the latest
 * status). A successful install renders the provisioned status itself (no
 * actor: the stamp is the status); a failure keeps the pattern of record
 * ("Install failed by <name>") with the hub-resolved display name; a gate
 * flip names who flipped. The hub resolves the actor at the seam — this
 * line never renders a DID. */
export function activityLine(activity) {
	const row = activity ?? {};
	const when = row.at ? ` · ${familyTimeCopy(row.at)}` : "";
	if (row.type === "install") return row.outcome === "failed" ? `Install failed by ${actorLabel(row.by)}${when}` : `Provisioned ${familyTimeCopy(row.at)}.`;
	return `${row.outcome === "recorded" ? "Gate flipped" : "Gate change"} by ${actorLabel(row.by)}${when}`;
}

/** The actor label of record: the hub sends the resolved display name;
 * a null actor is the hub's own boot/setup attribution ("the hub") —
 * never a DID, never an invented stand-in. */
function actorLabel(by) {
	if (typeof by !== "string" || by.length === 0) return "the hub";
	return by;
}

/** The row's latest-status line: the newest audit row only, or "" when
 * there is no line to render (e.g. an install that provisioned the family
 * — its "Provisioned <time>." stamp IS the dependency line's status, never
 * a duplicate). */
export function latestActivityLine(row) {
	const latest = (Array.isArray(row?.recentActivity) ? row.recentActivity : [])[0] ?? null;
	if (!latest) return "";
	// A successful install never rides the line: the dependency stamp IS
	// the provisioned status ("Provisioned <time>." on the dependency line),
	// never a duplicate — and never a provisioned claim when the manifest
	// says otherwise.
	if (latest.type === "install" && latest.outcome !== "failed") return "";
	return activityLine(latest);
}

/** The provisioning-run status line beside the rows (the poll's read):
 * running names the dependency, a settled run names the outcome, idle
 * renders nothing. PORCH-214 ac-9: no finished/success line renders while
 * a failed row stands — the report names the still-failed rows' causes
 * (the hub reads them from the manifest of record after the run); success
 * copy renders only when nothing failed. */
export function provisionStatusLine(provision) {
	const run = provision ?? null;
	if (!run) return null;
	if (run.running === true) return `Provisioning ${run.dependency}… this can take a couple of minutes; the families flip live when it lands.`;
	if (run.state !== "ok") return `Provisioning ${run.dependency} failed: ${run.reason ?? "the run did not land."} Install again to retry.`;
	const stillFailed = (Array.isArray(run.failedRows) ? run.failedRows : [])
		.filter((failedRow) => typeof failedRow?.dependency === "string" && failedRow.dependency.length > 0);
	if (stillFailed.length > 0) {
		const named = stillFailed
			.map((failedRow) => `${failedRow.dependency} — ${failedRow.reason ?? "the cause is not available"}`)
			.join("; ");
		return `Provisioning ${run.dependency} finished ${familyTimeCopy(run.finishedAt)}, but not everything is provisioned yet — still failed: ${named}.`;
	}
	return `Provisioning ${run.dependency} finished ${familyTimeCopy(run.finishedAt)} — the affected families are live on the next read.`;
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
