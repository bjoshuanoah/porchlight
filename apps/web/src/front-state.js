/**
 * Device front state (PORCH-055): zero open sessions is a first-class
 * device state. A registered device that explicitly signed out (Switch
 * included) rides a client-local, per-origin marker in browser-local
 * storage: the next open renders the WhoIsHere front state instead of a
 * semi-usable app shell. Devices that never sign out keep the
 * forever-logged-in silent reopen. Helpers are pure; the screens own the
 * member-facing copy.
 */
import { readJoinQuery } from "./frontdoor.js";
import { readLocal, writeLocal, storagePrefix } from "./store.js";

function signedOutKey(origin) {
  return `${storagePrefix}${origin}:signed-out`;
}

/** True only while an explicit sign-out (or Switch) is marked on this device. */
export function readSignedOut(storage, origin) {
  return readLocal(storage, origin, "signed-out", false) === true;
}

export function markSignedOut(storage, origin) {
  try {
    writeLocal(storage, origin, "signed-out", true);
  } catch { /* storage unavailable: the forever-logged-in route stays */ }
}

export function clearSignedOut(storage, origin) {
  try {
    storage.removeItem(signedOutKey(origin));
  } catch { /* nothing was stored */ }
}

/**
 * Boot routing.
 * 1. A deep path passes through untouched: the join and device link routes
 *    own their grant consumption wherever the device is.
 * 2. A device that owns no registration boots the join front door — except
 *    an installed home-screen app (PORCH-074): its own browser context
 *    carries nothing from the browser that installed it, so its first
 *    launch should lead with the pairing prompt, not the join form. A join
 *    link in the query still wins (grant consumption over the front state).
 *    A device link arriving as a deep path already passes through (rule 1).
 * 3. A signed-out registered device renders the front state; grant
 *    consumption wins over the chooser, so a join link tapped on the front
 *    state routes into its flow immediately (never a dead chooser).
 * 4. A device that never signed out keeps the shared-device chooser rule
 *    (multiple registrations, or a pinned face) or the direct timeline.
 */
/**
 * The self-grant redirect's arrival marker (PORCH-066). The console path's
 * redirect to the new origin carries `?reauth=1`: the authenticated console
 * action already was the confirmation, so that arrival auto-consumes with
 * no additional owner input. A device link arriving by any other channel
 * never carries the marker and keeps the normal consume screen.
 */
export function selfGrantArrival(search) {
  return new URLSearchParams(search ?? '').get('reauth') === '1';
}

// PORCH-234: the route state of record is pathname-shaped. The in-app
// navigate may carry the surface's own query vocabulary (the PORCH-235
// deep links — ?session=&topic= riding the tracked address), but the
// route state itself dispatches panels and pages by PATH ONLY, exactly
// the shape bootRoute produces and the popstate listener re-derives. The
// reported defect: the conversations tab's navigate carried its tracked
// query straight into setRoute, and the dispatch's exact `route ===
// "/agent"` match missed it — the member agent surface never mounted and
// the timeline fall-through rendered (the URL string read unchanged, the
// page jumped to the timeline).
export function routePathOf(href) {
  const text = typeof href === "string" ? href : "";
  const cut = text.indexOf("?");
  return cut === -1 ? text : text.slice(0, cut);
}

export function bootRoute({ pathname, search, connections, signedOut = false, pinned = false, standalone = false }) {
  if (pathname && pathname !== "/") return pathname;
  if (!connections.length) {
    // PORCH-074: the installed app's first launch is the pairing front
    // state; every other zero-registration context (and a join link in the
    // URL) stays the join front door.
    return standalone && !readJoinQuery(search) ? "/who-is-here" : "/join";
  }
  if (signedOut) return readJoinQuery(search) ? "/join" : "/who-is-here";
  return connections.length > 1 || pinned ? "/who-is-here" : "/timeline";
}