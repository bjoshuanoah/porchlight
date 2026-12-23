/**
 * Shared transport error mapping for the agent module's controllers (the
 * ONE member-facing failure vocabulary: typed code → HTTP status + the
 * plain-language message, never an internal message leak).
 */
const STATUS_BY_CODE = {
  E_MUST_SIGN_IN: 401,
  E_NOT_PERMITTED: 403,
  E_PROFILE_NOT_FOUND: 404,
  E_PROFILE_UNAVAILABLE: 403,
  E_PROFILE_UNASSIGNED: 503,
  E_PARENTAL_BLOCKED: 403,
  E_PROVIDER_DEGRADED: 503,
  E_PROVIDER_UNCONFIGURED: 503,
  E_ASSIGNMENT_NOT_FOUND: 404,
  E_ASSIGNMENT_TARGET_INVALID: 400,
  E_FAMILY_NOT_FOUND: 404,
  E_FAMILY_MEMBER_UNKNOWN: 404,
  E_NAME_REQUIRED: 400,
  E_PROVIDER_CLASS_INVALID: 400,
  E_MODEL_REQUIRED: 400,
  E_VALIDATION: 400,
  // PORCH-151: the per-member migration vocabulary.
  E_MIGRATION_REJECTED: 400,
  E_MIGRATION_ALREADY_MIGRATED: 409,
  // PORCH-287: a second import while one run is still in flight — one
  // import at a time per member, refused plainly.
  E_MIGRATION_RUNNING: 409,
  E_MIGRATION_NOT_CONFIGURED: 503,
  E_MIGRATION_FAILED: 500,
  // PORCH-258: the migration view's read seam — a migration id that is no
  // row of this member resolves to nothing (a 404, never 200).
  E_MIGRATION_NOT_FOUND: 404,
  // PORCH-162: the member-agent entity vocabulary.
  E_AGENT_EXISTS: 409,
  // PORCH-165: the member conversation vocabulary — the conversation opens
  // once the member's named agent exists, and the hub's member-storage
  // seam being unwired is a 503 named state, never a fake store.
  E_AGENT_REQUIRED: 409,
  E_STORE_NOT_CONFIGURED: 503,
  // PORCH-172: the conversations vocabulary — a foreign conversation or
  // branch point is simply not on the member's own stream (named plainly,
  // never guessed), and a bad page bound is a 400.
  E_CONVERSATION_NOT_FOUND: 404,
  E_CONVERSATION_ENTRY_NOT_FOUND: 404,
  // PORCH-176: the fork retired from the surface — the path refuses
  // fail-closed (a gone state, nothing created, the parent untouched).
  E_FORK_RETIRED: 410,
  // PORCH-288: the conversation-deletion vocabulary — a bare call without
  // the member's confirmation act is a 400 (nothing moved), a foreign id is
  // a 404 (the identity perimeter, audited), and an in-flight-turn refusal
  // is a 409 (retry after settle).
  E_CONVERSATION_DELETE_UNCONFIRMED: 400,
  E_CONVERSATION_TURN_IN_FLIGHT: 409,
  // PORCH-164: the LLM Settings endpoint-management vocabulary.
  E_ENDPOINT_NOT_FOUND: 404,
  E_ENDPOINT_DELETE_REFERENCED: 409,
  // PORCH-169: the guarded model-profile removal vocabulary (the endpoint
  // removal law at the profile level).
  E_PROFILE_DELETE_REFERENCED: 409,
  // PORCH-190: the workspace vocabulary — the jail refuses closed (an
  // escape is a client-facing 400 in plain language), a quota refusal
  // names the quota (413), and a not-on-this-workspace file is a 404
  // (a forged reference resolves nothing, never 200).
  E_WORKSPACE_UNCONFIGURED: 503,
  E_WORKSPACE_PATH_ESCAPED: 400,
  E_WORKSPACE_FILE_NOT_FOUND: 404,
  E_WORKSPACE_QUOTA_EXCEEDED: 413,
  E_WORKSPACE_FILE_TOO_LARGE: 413,
  // PORCH-239: the member's card rename/delete vocabulary — a rename onto
  // an occupied path refuses in plain language and nothing moves (a 409,
  // never an overwrite).
  E_WORKSPACE_NAME_COLLISION: 409,
  // PORCH-248: the member-acting move vocabulary — a move into a folder's
  // own subtree is a bad destination (a 400 in plain language), and a move
  // that failed at the filesystem is the 500 named state (source intact).
  E_WORKSPACE_MOVE_INTO_SELF: 400,
  E_WORKSPACE_MOVE_FAILED: 500,
  E_PARSE_UNSUPPORTED: 400,
  E_PARSE_LIMIT: 413,
  // PORCH-194: the scheduled-jobs vocabulary — the member's job documents
  // are member-scoped (a cross-member reference resolves NOTHING, a 404,
  // never 200), a disabled family refuses at the 503 named state, and a
  // schedule/timezone refusal is a 400 in plain language.
  E_JOBS_DISABLED: 503,
  E_JOB_NOT_FOUND: 404,
  E_JOB_SCHEDULE_INVALID: 400,
  E_JOB_TIMEZONE_INVALID: 400,
  E_JOB_BODY: 400,
  // PORCH-201: the completion surface's vocabulary — completing a fire with
  // no open run (not a scheduled fire you are running) resolves nothing, a
  // 404 in plain language, never 200.
  E_RUN_NOT_FOUND: 404,
  // PORCH-200: the owner Tools surface's provisioning vocabulary — an
  // unknown dependency is a 400 in plain language, a run already in
  // flight is a 409 (single flight, the running run completes), and the
  // hub with no provisioning seam wired is a 503 named state.
  E_TOOL_DEPENDENCY_UNKNOWN: 400,
  E_PROVISION_IN_FLIGHT: 409,
  E_PROVISION_UNAVAILABLE: 503,
  // PORCH-252: the per-member local-network grant vocabulary — a malformed
  // flip body is a 400 in plain language, and the seam being unwired is
  // the 503 named state.
  E_GRANT_BODY: 400,
  E_GRANT_UNCONFIGURED: 503,
  // PORCH-306, the Lux enablement vocabulary: a closed member's agent
  // surface refuses at the 403 named state (the layer's plain family
  // language rides the message), and a malformed toggle body is a 400.
  E_LUX_DISABLED: 403,
  E_LUX_BODY: 400,
  // PORCH-305, the December 2026 rework of record, Brian: the Big-3
  // connected-provider vocabulary — a live duplicate connect is a 409 (one
  // connection per provider), a missing connection is a 404, and the
  // guarded removal refusal names its references (a 409, never 500).
  E_CONNECTED_PROVIDER_EXISTS: 409,
  E_CONNECTED_PROVIDER_NOT_FOUND: 404,
  E_CONNECTED_PROVIDER_REFERENCED: 409,
};

export function memberError(res, error) {
  const status = STATUS_BY_CODE[error?.code];
  if (status) {
    return res.status(status).json({ error: error.message, code: error.code });
  }
  return res.status(500).json({ error: "The agent surface hit an unexpected error." });
}

export function delegate(res, run) {
  return run()
    .then((result) => res.json(result))
    .catch((error) => memberError(res, error));
}
