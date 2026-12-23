/**
 * The jobs module's transport error mapping (the ONE surface-facing
 * failure vocabulary: typed code → HTTP status + the plain-language
 * message, never an internal message leak — the agent modules' pattern).
 */
const STATUS_BY_CODE = {
  E_MUST_SIGN_IN: 401,
  E_NOT_PERMITTED: 403,
  E_VALIDATION: 400,
  E_STORE_NOT_CONFIGURED: 503,
  // The jobs vocabulary of record (carried from the superseded member_jobs
  // vertical): the job documents are owner-scoped (a cross-member
  // reference resolves NOTHING, a 404, never 200), a disabled family
  // refuses at the 503 named state, and a schedule/timezone/body refusal
  // is a 400 in plain language.
  E_JOBS_DISABLED: 503,
  E_JOB_NOT_FOUND: 404,
  E_JOB_SCHEDULE_INVALID: 400,
  E_JOB_TIMEZONE_INVALID: 400,
  E_JOB_BODY: 400,
  // PORCH-306: the Lux enablement vocabulary — a member whose enablement
  // chain composes closed refuses the jobs surface at the 403 named state
  // (the layer's plain family language rides the message).
  E_LUX_DISABLED: 403,
  // The completion surface's vocabulary: completing a fire with no open
  // run resolves nothing, a 404 in plain language, never 200.
  E_RUN_NOT_FOUND: 404,
  // PORCH-203: the Automations surface's own vocabulary — a cross-house
  // rule reference resolves NOTHING, a 404, never a 200.
  E_RULE_NOT_FOUND: 404,
};

export function surfaceError(res, error) {
  const status = STATUS_BY_CODE[error?.code];
  if (status) {
    // The editor's field law (PORCH-202): an engine refusal that names its
    // field ("schedule.weekday", "schedule.at") carries the path on the
    // body, so the surface rejects at the field, not at the form.
    return res.status(status).json({
      error: error.message,
      code: error.code,
      ...(typeof error.field === "string" && error.field ? { field: error.field } : {}),
    });
  }
  return res.status(500).json({ error: "The jobs surface hit an unexpected error." });
}

export function delegate(res, run) {
  return run()
    .then((result) => res.json(result))
    .catch((error) => surfaceError(res, error));
}
