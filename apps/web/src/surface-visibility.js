const HOME_INDEX = 3;
const SECURITY_INDEX = 4;
// PORCH-306 (follow-up): the member agent's primary entry rides the
// viewer's OWN composed Lux state — a closed member's agent has no
// navigation URL. The Lux options themselves stay where they ruled in
// (owner settings' Lux & AI Settings family, member settings' own
// Lux block); only the primary nav entry closes with the agent.
const AGENT_INDEX = 5;

/**
 * Hidden surfaces have no primary entry point for any role. `agentVisible`
 * carries the viewer's own Lux composed verdict: false drops the agent
 * entry (no navigation URL to a closed agent), every other value keeps it.
 */
export function visiblePrimaryEntries(primary, visibility = {}, agentVisible = true) {
  return primary
    .map((path, index) => ({ path, index }))
    .filter(({ index }) => index !== HOME_INDEX || visibility.home === true)
    .filter(({ index }) => index !== SECURITY_INDEX || visibility.security === true)
    .filter(({ index }) => index !== AGENT_INDEX || agentVisible !== false);
}
