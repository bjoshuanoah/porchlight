// PORCH-349: the member send's credential seam of record.
//
// The hub's device-bound identity access token lives ~10 minutes (the
// identity plane's ACCESS_TTL_SECONDS = 600; refreshing rides the session)
// and re-credentialing is the device's own signature mint — not a re-entry
// ceremony. A stored token set older than the TTL minus a margin is
// expired-or-expiring, and presenting it at conversation:send hands the send
// to the hub's 401-class refusal — the seam that rendered the sign-in gate
// and dropped the member's words (the reported defect). This client seam:
//
//   1. mints BEFORE the send whenever the presented set is stale (the
//      custody slot serializes the mint; fresh sets skip silently);
//   2. on a refused ack, runs ONE custody recovery — exactly the REST 401
//      seam's adopt-then-re-credential, force-renewing on at-rest refusal
//      evidence (PORCH-061's law) — and retries the send once;
//   3. surfaces what survives: the refusal on a genuinely unauthenticated
//      device, named in the hub's own family copy. Never a poll, never a
//      second invented recovery, never a re-send loop; never a mid-chat
//      sign-in prompt — Porchlight carries no sign-in to offer.
//
// Pure logic plus an injectable environment so the seam runs under
// node --test without a browser.

/** The hub's identity access-token TTL of record (~10 minutes, the standing OIDC assumption). */
export const IDENTITY_ACCESS_TTL_MS = 10 * 60 * 1000;
/** Renew when the presented set's age is inside this margin of the TTL — the send never presents an expiring set. */
export const SEND_FRESH_MARGIN_MS = 60 * 1000;

/** The hub's 401-class auth-refusal code (the wire's only auth code on the send ack). */
export const AUTH_REFUSAL_CODE = "E_MUST_SIGN_IN";

/** Age of the connection's stored token set: unknown stamp (or no set) reads as unpresentable staleness, never a guess. */
export function credentialAgeMs(connection, now = Date.now()) {
  if (!connection?.identityToken) return Number.POSITIVE_INFINITY;
  if (!connection.renewedAt) return Number.POSITIVE_INFINITY;
  return Math.max(0, now - connection.renewedAt);
}

/** A send must not present an expired-or-expiring set (a no-token set presents whatever the hub already knows). */
export function sendNeedsFreshCredentials(connection, { now = Date.now(), ttlMs = IDENTITY_ACCESS_TTL_MS, marginMs = SEND_FRESH_MARGIN_MS } = {}) {
  const age = credentialAgeMs(connection, now);
  return Number.isFinite(age) && age >= ttlMs - marginMs;
}

/**
 * The send of record with the credential seam around it. `send` presents
 * the live stored credential at emit time; `renew` and `recover` are the
 * custody's own renewal and 401 seams.
 */
export async function sendWithCredentialSeam({
  message,
  send,
  renew,
  recover,
  readConnection,
  ttlMs = IDENTITY_ACCESS_TTL_MS,
  marginMs = SEND_FRESH_MARGIN_MS,
  now = Date.now,
} = {}) {
  const presented = readConnection?.() ?? null;
  if (sendNeedsFreshCredentials(presented, { now: now(), ttlMs, marginMs })) {
    await renew?.();
  }
  let ack = await send(message);
  if (ack && ack.ok === false && ack.code === AUTH_REFUSAL_CODE) {
    // At-rest refusal evidence: the presented identity token did not verify.
    // The recovery keeps the IDENTITY plane (the send presented it) — the
    // same plane-keeping law the REST 401 recover() rides (the plane is the
    // failed request's own token).
    const plane = presented
      ? { ...presented, token: presented.identityToken }
      : {};
    const replacement = await recover?.({
      connection: plane,
      error: { status: 401 },
    });
    if (replacement) ack = await send(message);
  }
  return ack;
}

/**
 * ac-2: the draft-restore decision of record. A refused send re-arms the
 * exact text the member composed — the composer preserved at the gate, the
 * words never retyped — but never clobbers a new draft the member composed
 * while the send was settling.
 */
export function restoredDraftAfterAck(ack, draftNow, sentText) {
  if (!ack || ack.ok !== false) return null;
  const current = typeof draftNow === "string" ? draftNow.trim() : "";
  if (current) return null;
  return typeof sentText === "string" && sentText.length > 0 ? sentText : null;
}
