// PORCH-333: the Agents owner-settings redesign's pure half — the per-panel
// operation collection (the save loop's drafts → ONE sequential write each,
// through the hub's existing operations) and the your-agent row's copy.
// Zero parallel enforcement: every wire call is named by the caller's
// handler map and rides one existing vertical; this module shapes, never
// validates — quota unit math rides agent-workspace.js's
// quotaBytesFromUnits, and the hub refuses anything beyond it with plain
// language the panel renders verbatim.

/** The panel's "Use household default" sentinel value. */
export const HOUSEHOLD_SENTINEL = "__household__";

/**
 * Collects one side panel's changed settings as ordered operations. The
 * caller passes the drafts (undefined = the field is untouched — the
 * existing value is kept, never re-written) and the one handler per
 * vertical; the returned ops are {id, label, run} — the panel's save loop
 * runs them strictly in order and groups the results. A quota draft that
 * does not parse yields {validation: string} with NO ops — the value stays
 * in its field and nothing writes. Pure.
 * @param {object} input
 * @param {object} input.member — the roster row of record
 * @param {object|null} input.ownAssignment — the member's own assignment
 *   row from the admin assignment list ({ _id, profile: {profileId, name} })
 * @param {Array} input.profiles — the owner-managed eligible profiles
 * @param {object} input.drafts — {name, profileId, lux, quota, quotaClear, network}
 * @param {object} input.handlers — {onRename, onCreate, onAssign,
 *   onClearOverride, onSetLux, onSetQuota, onSetLocalNetwork}
 * @returns {{ ops: Array<{id, label, run}>, validation: string|null }}
 */
export function collectPanelOperations({
  member,
  ownAssignment = null,
  profiles = [],
  drafts = {},
  handlers = {},
  quotaBytesFromUnits = null,
}) {
  const ops = [];
  const untouched = (draft) => draft === undefined;

  const trimmedName = String(drafts.name ?? "").trim();
  if (member.agentName && trimmedName && trimmedName !== member.agentName) {
    ops.push({ id: "name", label: `Rename the agent to “${trimmedName}”`, run: () => handlers.onRename?.(member, trimmedName) });
  } else if (!member.agentName && !untouched(drafts.name) && trimmedName) {
    ops.push({ id: "name", label: `Create the agent “${trimmedName}” for ${member.memberName}`, run: () => handlers.onCreate?.(member, trimmedName) });
  }

  if (!untouched(drafts.profileId)) {
    if (drafts.profileId === HOUSEHOLD_SENTINEL) {
      if (ownAssignment) {
        ops.push({
          id: "profile",
          label: `Use the household default (removing ${member.memberName}'s own profile assignment)`,
          run: () => handlers.onClearOverride?.(member),
        });
      }
    } else if (ownAssignment?.profile?.profileId !== drafts.profileId) {
      const profile = (Array.isArray(profiles) ? profiles : []).find((row) => row._id === drafts.profileId);
      ops.push({
        id: "profile",
        label: `Assign the profile “${profile?.name ?? drafts.profileId}” to ${member.memberName}'s agent`,
        run: () => handlers.onAssign?.(member, drafts.profileId),
      });
    }
  }

  if (!untouched(drafts.lux) && drafts.lux !== (member.lux?.enabled ?? true)) {
    ops.push({
      id: "lux",
      label: drafts.lux ? `Turn Lux on for ${member.memberName}` : `Turn Lux off for ${member.memberName}`,
      run: () => handlers.onSetLux?.(member, drafts.lux),
    });
  }

  let validation = null;
  if (!untouched(drafts.quota) && drafts.quotaClear !== true) {
    const bytes = quotaBytesFromUnits ? quotaBytesFromUnits(drafts.quota) : undefined;
    if (bytes === undefined || bytes === null) {
      // Fail closed: an unparseable quota entry writes nothing — the value
      // stays in its field for the owner to fix.
      return {
        ops: [],
        validation: "A storage quota is a positive amount in MB or GB (for example 500 MB or 2 GB), or a bare number of bytes. Clear it with Clear quota.",
      };
    }
    if (bytes !== (member.workspaceQuota ?? null)) {
      ops.push({ id: "quota", label: `Set ${member.memberName}'s storage quota to ${String(drafts.quota).trim()}`, run: () => handlers.onSetQuota?.(member, bytes) });
    }
  } else if (drafts.quotaClear === true && member.workspaceQuota != null) {
    ops.push({ id: "quota", label: `Clear ${member.memberName}'s storage quota`, run: () => handlers.onSetQuota?.(member, null) });
  }

  if (!untouched(drafts.network) && drafts.network !== (member.localNetwork?.granted === true)) {
    ops.push({
      id: "network",
      label: drafts.network ? `Grant local-network access for ${member.memberName}` : `Revoke local-network access for ${member.memberName}`,
      run: () => handlers.onSetLocalNetwork?.(member, drafts.network),
    });
  }

  return { ops, validation };
}

/**
 * The your-agent row's state line of record: what runs now (the hub's own
 * confirming report), what applies on the next turn after a save (the
 * never-before confirmation — the "running" verdict waits for the hub),
 * or the hub's earned state named. Pure.
 */
export function yourAgentLine(model, pendingModelName, memberStateCopy) {
  const confirmed = Boolean(pendingModelName) && model?.state === "running" && model?.model?.name === pendingModelName;
  if (confirmed || !pendingModelName) return memberStateCopy(model).line;
  return `Next turn: ${pendingModelName} — the hub applies your choice from your next turn.`;
}
