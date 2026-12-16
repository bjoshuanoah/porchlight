// agent-chat-reconnect.js — PORCH-228 (Dec 16, 2026 second UI round, PRD 1
// "Conversation status surfaces of record"): the reconnecting affordance's
// grace-window math, pure render-layer state (no socket, no DOM — node
// --test loads it without a loader).
//
// Laws of record (Brian, live use):
// - Earned visibility: the toast never fires on a transient blip — it
//   appears only after the connection has been failing for
//   RECONNECT_GRACE_MS (20 seconds [Assumed, confirm at build]); a failure
//   that self-heals inside the window renders nothing at all.
// - Toast, never a layout shift: the affordance floats over the surface
//   (the component renders it in a portal-positioned overlay); it never
//   occupies layout space and dismisses on recovery with zero reflow.
// - The earned failure state (the pane's outage render past the standing
//   attempts bound, stale-recovery.js) is never the toast's substitute —
//   the toast only spans the re-arming window.

/** The grace window of record: how long a connection failure stays
 * invisible before the toast earns its render. 20 seconds per the ruling
 * [Assumed, confirm at build/user-testing]. */
export const RECONNECT_GRACE_MS = 20_000;

/**
 * Whether the reconnecting toast is due: the connection has been failing
 * since `failingSince` (epoch ms) and the grace window has fully elapsed.
 * A blip that self-heals inside the window never satisfies this (the
 * surface clears the timing on recovery).
 * @param {{ failingSince: number | null | undefined, now?: number }} input
 * @returns {boolean}
 */
export function reconnectToastDue({ failingSince, now = Date.now() }) {
	if (typeof failingSince !== "number" || failingSince <= 0) return false;
	return now - failingSince >= RECONNECT_GRACE_MS;
}
