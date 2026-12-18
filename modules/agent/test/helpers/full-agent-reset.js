// PORCH-266: the one-time full-agent reset run for the bobby-bones test
// member — verification tooling, not a product surface. The ruling of
// record (Brian, Dec 18, 2026, correcting the workspace-only reset
// framing): the run wipes ONE test member's agent state end to end — all
// conversations (sessions, topics, messages, per-topic curation state),
// important-info entries, the agent- and member-profile KVP arrays with
// versioned persona instances, the skills library, the member-agent's
// jobs, the todo/goal backbone records, all workspace file material, and
// the migration state so the already-migrated refusal clears and the same
// zip re-imports from zero — and persists the member account, the agent
// entity, member/user settings, and the audit history, landing ONE audit
// row naming actor, member, and per-store cleared counts (resolved names,
// never DIDs). Shape guards: no reusable reset action, no owner-facing
// affordance, no confirmation UI, no general wipe path — this run lives
// ONLY here as verification tooling; nothing outside the member's agent
// state is reachable (every deletion below is member-scoped).

/**
 * The one-time full-agent reset run, dependency-injected so the module
 * verification suite (the migrate → inspect → reset → migrate again
 * workflow of record) and a hub-level verification driver drive the same
 * member-scoped wipe. Every deletion is exactly one member's scope:
 *
 * - the runtime member namespace deletes every key under
 *   `member:<memberId>:` (memory stream, topics with their curation
 *   state, sessions, soul doc + versioned persona instances, keyset,
 *   working notes, important-info facts),
 * - the member-keyed hub rows delete by `memberId` (todos, goals, skills,
 *   projects, migration rows — clearing the one-time import refusal),
 * - the KVP arrays clear to empty through the ONE entity write path
 *   (restoreProfileSnapshot, the migration family's own audited write),
 * - jobs delete through the jobs engine's own owner-scoped path when a
 *   jobs surface rides the hub,
 * - workspace files delete through the jailed workspace seam when a
 *   workspace root is configured (the quota document of the member rides
 *   the workspace seam and stays — governance, not agent state),
 * - the summary audit row carries per-store cleared counts with resolved
 *   names (never DIDs) in its detail.
 *
 * @param {{
 *   memberId: string,
 *   actorDid: string,
 *   actorName?: string | null,
 *   memberName?: string | null,
 *   agentName?: string | null,
 *   backend: import("@porchlight/agent-runtime").KeyValueBackend,
 *   collections: {
 *     todos: { deleteMany: (query: object) => Promise<{ deletedCount: number }> },
 *     goals: { deleteMany: (query: object) => Promise<{ deletedCount: number }> },
 *     skills: { deleteMany: (query: object) => Promise<{ deletedCount: number }> },
 *     projects: { deleteMany: (query: object) => Promise<{ deletedCount: number }> },
 *     migrations: { deleteMany: (query: object) => Promise<{ deletedCount: number }> },
 *   },
 *   agents: { forMember: (memberId: string) => Promise<object | null>, restoreProfileSnapshot: (args: object) => Promise<object> },
 *   jobsEngine?: { listJobs: (actorDid: string) => Promise<object[]>, removeJob: (args: object) => Promise<object> } | null,
 *   workspace?: { list: (memberId: string, args?: object) => Promise<{ files: object[] }>, deleteTree: (memberId: string, args: object) => Promise<object>, delete: (memberId: string, args: object) => Promise<object> } | null,
 *   audit: { record: (args: object) => Promise<object> },
 * }} args
 * @returns {Promise<{ cleared: {
 *   runtimeStores: Record<string, number>, conversations: number,
 *   importantInfo: number, personaInstances: number, kvpKeys: boolean,
 *   skills: number, jobs: number, todos: number, goals: number,
 *   projects: number, migrations: number, workspaceFiles: number,
 * }>, auditRow: object}>}
 */
export async function fullAgentReset({
	memberId,
	actorDid,
	actorName = null,
	memberName = null,
	agentName = null,
	backend,
	collections,
	agents,
	jobsEngine = null,
	workspace = null,
	audit,
}) {
	if (!memberId) throw new Error("fullAgentReset: memberId is required — the run touches exactly one member's agent state.");
	if (!actorDid) throw new Error("fullAgentReset: actorDid is required — the audit row attributes the run.");
	if (!backend?.list || !backend?.delete) throw new Error("fullAgentReset: a member KeyValueBackend is required — the runtime stores clear through it.");
	if (!collections?.todos || !collections?.goals || !collections?.skills || !collections?.projects || !collections?.migrations) {
		throw new Error("fullAgentReset: the member-keyed collections (todos, goals, skills, projects, migrations) are required.");
	}
	if (!agents?.restoreProfileSnapshot || !audit?.record) {
		throw new Error("fullAgentReset: the member agent service and the audit seam are required.");
	}

	// 1. The runtime member namespace: every key under member:<memberId>:
	//    (memory stream entries, topics with their per-topic curation
	//    state, sessions, soul doc + versioned persona instances, keyset,
	//    working notes, important-info facts). Counted per scope, then
	//    deleted key by key — never a prefix-wide blind delete. The scope
	//    reads from the remainder AFTER the member prefix: a member id is
	//    a did and carries colons, so parsing by split(":") would lie.
	const memberPrefix = `member:${memberId}:`;
	const allKeys = await backend.list(memberPrefix);
	const runtimeStores = {};
	for (const row of allKeys) {
		const scope = row.key.slice(memberPrefix.length).split(":")[0] ?? "unknown";
		runtimeStores[scope] = (runtimeStores[scope] ?? 0) + 1;
	}
	for (const row of allKeys) {
		await backend.delete(row.key);
	}

	const importantInfo = runtimeStores.facts ?? 0;
	const personaInstances = runtimeStores.soul ?? 0;
	const conversations = (runtimeStores.sessions ?? 0) + (runtimeStores.topics ?? 0) + (runtimeStores.memory ?? 0);

	// 2. The member-keyed hub rows, each by memberId only.
	const todos = (await collections.todos.deleteMany({ memberId })).deletedCount ?? 0;
	const goals = (await collections.goals.deleteMany({ memberId })).deletedCount ?? 0;
	const skills = (await collections.skills.deleteMany({ memberId })).deletedCount ?? 0;
	const projects = (await collections.projects.deleteMany({ memberId })).deletedCount ?? 0;
	// Migration state: the one-time import refusal reads these rows —
	// clearing them lets the same workspace zip re-import from zero.
	const migrations = (await collections.migrations.deleteMany({ memberId })).deletedCount ?? 0;

	// 3. The KVP arrays clear to empty through the ONE entity write path
	//    of record; the agent entity itself persists (renamed anew at the
	//    next migration's wizard naming step).
	let kvpKeys = false;
	const entity = await agents.forMember(memberId);
	if (entity) {
		await agents.restoreProfileSnapshot({ memberId, personalityKeys: [], profileKeys: [] });
		kvpKeys = true;
	}

	// 4. The member-agent's jobs through the jobs engine's own
	//    owner-scoped delete of record (converted crons included; each
	//    delete lands the engine's own audited row in its family).
	let jobs = 0;
	if (jobsEngine) {
		const rows = (await jobsEngine.listJobs(memberId)) ?? [];
		for (const job of rows) {
			// The engine's list returns projections (jobId), raw rows (_id).
			await jobsEngine.removeJob({ actorDid: memberId, jobId: job.jobId ?? job._id });
			jobs += 1;
		}
	}

	// 5. All workspace file material through the jailed workspace seam,
	//    top level by top level (the member root itself stands; the usage
	//    projection walks the live store and reads zero). A top-level
	//    entry is a directory when its projection reaches deeper than
	//    itself (deletes take their subtree, counted file by file), else
	//    a file (removed by its own delete).
	let workspaceFiles = 0;
	if (workspace) {
		const { files } = await workspace.list(memberId);
		const topLevel = new Set((files ?? []).map((file) => file.path.split("/")[0]));
		for (const entry of topLevel) {
			const probe = await workspace.list(memberId, { path: entry });
			if (probe.files.some((file) => file.path !== entry)) {
				await workspace.deleteTree(memberId, { path: entry, via: "full-agent-reset" });
				workspaceFiles += probe.files.length;
			} else {
				await workspace.delete(memberId, { path: entry, via: "full-agent-reset" });
				workspaceFiles += 1;
			}
		}
	}

	// 6. The ONE audit row of the run: actor, member, per-store cleared
	//    counts — resolved names in the detail, never DIDs.
	const auditRow = await audit.record({
		type: "member-agent-full-reset",
		actorIdentityRef: actorDid,
		detail: {
			member: memberName,
			memberAgent: agentName,
			actor: actorName,
			via: "one-time full-agent reset (PORCH-266) — verification tooling, not a product surface",
			counts: {
				conversations,
				runtimeStores,
				importantInfo,
				personaInstances,
				kvpKeys,
				skills,
				jobs,
				todos,
				goals,
				projects,
				migrations,
				workspaceFiles,
			},
		},
		outcome: "recorded",
	});

	return {
		cleared: {
			runtimeStores,
			conversations,
			importantInfo,
			personaInstances,
			kvpKeys,
			skills,
			jobs,
			todos,
			goals,
			projects,
			migrations,
			workspaceFiles,
		},
		auditRow,
	};
}
