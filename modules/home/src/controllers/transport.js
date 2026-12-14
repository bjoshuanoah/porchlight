/**
 * Shared transport error mapping for the home module's controllers (the
 * ONE member-facing failure vocabulary: typed code → status + plain
 * language, never an internal message leak).
 */
const STATUS_BY_CODE = {
  E_MUST_SIGN_IN: 401,
  E_SIGNATURE_REQUIRED: 401,
  E_SIGNATURE_INVALID: 403,
  E_NOT_PERMITTED: 403,
  E_HOME_NOT_FOUND: 404,
  E_AREA_NOT_FOUND: 404,
  E_DEVICE_NOT_FOUND: 404,
  E_SCENE_NOT_FOUND: 404,
  E_AUTOMATION_NOT_FOUND: 404,
  E_GRANT_NOT_FOUND: 404,
  E_GRANT_ALREADY_REVOKED: 409,
  E_CAMERA_NOT_FOUND: 404,
  E_CAMERA_ACCESS_NOT_FOUND: 404,
  E_CAMERA_ACCESS_ALREADY_REVOKED: 409,
  E_CAMERA_ACCESS_EXISTS: 409,
  E_CAMERA_MEMBER_UNKNOWN: 404,
  E_CAMERA_ACCESS_REQUIRED: 403,
  E_CAMERA_TOKEN_INVALID: 401,
  E_CAMERA_REJECTED: 400,
  E_ENGINE_NOT_CONNECTED: 503,
  E_ENGINE_UNAVAILABLE: 502,
  E_EVENT_NOT_FOUND: 404,
  E_GRANTEE_UNKNOWN: 404,
  E_FAMILY_NOT_FOUND: 404,
  E_FAMILY_MEMBER_UNKNOWN: 404,
  E_ENVELOPE_EXCEEDED: 403,
  E_NAME_REQUIRED: 400,
  E_NAME_TOO_LONG: 400,
  E_VALIDATION: 400,
  E_COMMAND_UNKNOWN: 400,
  E_DEVICE_UNREACHABLE: 502,
  E_NO_ADAPTER: 409,
  E_ADAPTER_INVALID: 400,
  // PORCH-161: the discovery path's typed failures.
  E_NO_DISCOVERY: 503,
  E_DISCOVERY_INVALID: 400,
  E_CANDIDATE_NOT_FOUND: 404,
  E_CANDIDATE_CONFIRMED: 409,
  E_CREDENTIALS_REQUIRED: 428,
  // PORCH-170: the engine pairing path's typed failures.
  E_ENGINE_NOT_FOUND: 404,
  E_ENGINE_CODE_INVALID: 403,
  E_ENGINE_CODE_EXPIRED: 410,
  E_ENGINE_CODE_USED: 409,
  E_ENGINE_SCAN_UNAVAILABLE: 503,
  E_PAIR_WRITE: 500,
  // PORCH-171: the storage question's relay failures.
  E_ENGINE_UNPAIRED: 409,
  E_STORAGE_REFUSED: 422,
  E_STORAGE_UNAVAILABLE: 503,
  E_AUDIT_REQUIRED: 400,
  // PORCH-185: the Matter path's typed failures (the plain-language
  // commissioning vocabulary the app renders as earned failure classes).
  E_MATTER_UNAVAILABLE: 503,
  E_MATTER_VENDOR_ID_REQUIRED: 503,
  E_MATTER_INVALID_CODE: 400,
  E_MATTER_WRONG_CODE: 400,
  E_MATTER_WINDOW_CLOSED: 410,
  E_MATTER_ALREADY_COMMISSIONED: 409,
  E_MATTER_UNSUPPORTED: 422,
  E_MATTER_INVALID_PEER: 400,
};

/** Map one typed domain error onto its member-facing HTTP answer. */
export function memberError(res, error) {
  const status = STATUS_BY_CODE[error?.code];
  if (status) {
    return res.status(status).json({
      error: error.message,
      code: error.code,
      ...(error.device ? { device: error.device } : {}),
    });
  }
  return res.status(500).json({ error: "The home surface hit an unexpected error." });
}

/** Controller delegation: run the service, answer JSON or the error map.
 *  A synchronous throw inside `run` (constructor/wiring defects like `this`
 *  resolving to undefined) must land on the SAME error map as rejections —
 *  an escaping sync throw crashes the hub (express 4 never catches async
 *  handler rejections), so the call is forced through the promise chain. */
export function delegate(res, run) {
  return (async () => run())()
    .then((result) => res.json(result))
    .catch((error) => memberError(res, error));
}
