// PORCH-235: the deep links of record — the member agent surface's
// addressability helpers (pure; every consumer rides them). The URL
// shape of record ([Assumed, confirmed at build and pinned here]):
// QUERY PARAMETERS on the surface's own paths — `/agent?session=<id>`
// and, scoped, `/agent?session=<id>&topic=<topic id>`, extending the
// shipped PORCH-207 query vocabulary (`agentSessionPath`); the path
// segments stay reserved for the panel tabs (/agent/workspace, …). The
// carried values are the conversation records' own ids — the runtime's
// real session ids and the runtime topic records' ids of record — never
// invented ids, never a member identity key, never a DID (the
// never-ask-for-DID law extends to the address bar).

/** One deep link's read: the session and topic ids a URL carries.
 * Defensive by construction ([Assumed, PORCH-207 law carried]): junk,
 * empty, or absent values fall through as null — never a bogus pointer. */
export function agentDeepLinkOf(search) {
  if (typeof search !== "string" || search.length === 0) return { session: null, topic: null };
  let params = null;
  try {
    params = new URLSearchParams(search);
  } catch {
    return { session: null, topic: null };
  }
  const clean = (value) => (typeof value === "string" && value.trim().length ? value : null);
  return { session: clean(params.get("session")), topic: clean(params.get("topic")) };
}

/** The tracked address of record: the surface path + the member's current
 * reading position (session, and the topic of record when one is scoped —
 * a topic pointer only ever addresses its own session). No position: the
 * plain path — the no-parameter entry's exact shape, one law at two
 * depths; the tracker never writes junk (`?session=`). */
export function trackedAgentHref(pathname, sessionId = null, topicId = null) {
  const params = new URLSearchParams();
  if (typeof sessionId === "string" && sessionId.trim().length) {
    params.set("session", sessionId);
    if (typeof topicId === "string" && topicId.trim().length) params.set("topic", topicId);
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : `${pathname ?? "/agent"}`;
}
