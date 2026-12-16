/**
 * The jobs domain's one failure shape (the module-local fail helper, the
 * agent and home modules' pattern): typed code + plain language. `fail`
 * throws — `return fail(...)` never falls through. The typed codes map
 * onto HTTP in the controllers' transport layer.
 */
export function fail(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  throw error;
}

/**
 * The non-throwing constructor for typed error objects a caller hands
 * BACK deliberately (a fire path recording its failure before rethrowing).
 */
export function typed(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}
