// PORCH-159: the settings IA model of record — the four ruled groups and
// their items ride the Nov 28, 2026 work-review ruling. Grouping is the
// builder's call within the shipped surfaces; the acceptance contract pins
// REACHABILITY, not the grouping, so this module is the model of record:
// the settings shell renders its side-nav from this list, and the co-located
// test pins that every shipped owner capability maps to exactly one item —
// a regrouping edit cannot silently strand an owner action. Pure data, no
// DOM, no React import: node --test loads it without a loader.
export const settingsGroups = [
	{
		id: 'platform',
		label: 'Platform',
		items: [
			// The ruled Server item carries the hub's own identity card and the
			// audit trail (the owner console's Activity panel re-hosted here).
			{ id: 'server', label: 'Server', sections: ['Server'] },
			{ id: 'storage', label: 'Storage', sections: ['Space and limits', 'Media storage'] },
			{ id: 'updates', label: 'Updates', sections: ['Updates'] },
			{ id: 'address', label: 'Address', sections: ["Your hub's address"] },
		],
	},
	{
		id: 'social',
		label: 'Social Network',
		items: [
			{ id: 'invitations', label: 'Invitations', sections: ['Invitations'] },
			{ id: 'members', label: 'Members', sections: ['Members', 'Your devices', 'Member devices', 'Device links sent'] },
			{ id: 'families', label: 'Families', sections: ['Family organizer'] },
		],
	},
	{
		id: 'home',
		label: 'Home Management',
		items: [
			{ id: 'homes', label: 'Homes', sections: ['Rooms and areas'] },
			{ id: 'camera', label: 'Camera', sections: ['Cameras'] },
			{ id: 'devices', label: 'Devices', sections: ['Devices'] },
			// The security items keep two entry points: the same component
			// renders under Settings → Home Management and top-level Security —
			// one screen per concern, never duplicates.
			{ id: 'overwatch', label: 'Overwatch', sections: ['Overwatch'] },
			{ id: 'watchlists', label: 'Watchlists', sections: ['Watchlists'] },
			// The Nov 28 ruling: People & Things leaves the top level into
			// Settings; the natural shelf is the registry-adjacent Home
			// Management group.
			{ id: 'people', label: 'People & Things', sections: ['People & Things'] },
		],
	},
	{
		id: 'ai',
		label: 'AI',
		items: [
			{ id: 'agents', label: 'Agents', sections: ['Agent assignments'] },
			// PORCH-174: agent personality, member-shaped — the plain editor
			// of the member's own agent's personality (plain language only;
			// the guided flow lives in the conversation).
			{ id: 'personality', label: 'Personality', sections: ['Agent personality'] },
			// LLM Settings: the hub admin's LLM endpoints (add/manage, PORCH-164)
			// and the model profiles the admin defines and keeps available or
			// withheld.
			{ id: 'llm-settings', label: 'LLM Settings', sections: ['LLM endpoints', 'Model profiles'] },
		],
	},
];

/** Every capability the owner surfaces ship today, mapped to the settings
 * item (or to 'chrome' — reachable from an owner surface outside any single
 * item) that must keep it reachable. The keys are the reviewer-facing
 * vocabulary of the reachability list. */
export const consoleCapabilities = {
	// platform/invitations
	issueJoinLink: 'social/invitations',
	revokeInvite: 'social/invitations',
	readInviteStatus: 'social/invitations',
	// social/members
	readMemberRoster: 'social/members',
	setMemberRole: 'social/members',
	revokeMemberAccess: 'social/members',
	purgeMemberAndPosts: 'social/members',
	sendDeviceLink: 'social/members',
	withdrawDeviceLink: 'social/members',
	readOwnDeviceRegistrations: 'social/members',
	revokeDevice: 'social/members',
	readMemberDevices: 'social/members',
	revokeAnyDevice: 'social/members',
	// platform/storage
	readDiskStatus: 'platform/storage',
	editStorageCeiling: 'platform/storage',
	editRetentionDays: 'platform/storage',
	editMediaRoot: 'platform/storage',
	downloadArchive: 'platform/storage',
	readBackupStatus: 'platform/storage',
	// platform/updates
	readReleaseStatus: 'platform/updates',
	applyUpdate: 'platform/updates',
	// platform/address (PORCH-066)
	readHubAddress: 'platform/address',
	readReauthStatus: 'platform/address',
	changeHubAddress: 'platform/address',
	// platform/server (the re-hosted Activity panel)
	readAuditLog: 'platform/server',
	// Settings chrome: reachable from the owner surfaces, outside any single item
	backToProfile: 'chrome',
	// User management's identity reveal (PORCH-159): the audited per-member
	// ask-to-see action lives on the Members item.
 revealIdentity: 'social/members',
	// ai/llm-settings (PORCH-164): the LLM endpoints management of record.
	readLlmEndpoints: 'ai/llm-settings',
	addLlmEndpoint: 'ai/llm-settings',
	editLlmEndpoint: 'ai/llm-settings',
	removeLlmEndpoint: 'ai/llm-settings',
	// ai/personality (PORCH-174): the member's own agent personality, plain
	// language only; the guided definition flow lives in the conversation.
	editAgentPersonality: 'ai/personality',
};

/** Resolve the group/item pair for a deep-linkable settings route fragment
 * ("/settings/platform/server" → { group: 'platform', item: 'server' }),
 * falling back to the first ruled item. Pure. */
export function settingsRouteOf(group, item) {
	const resolvedGroup = settingsGroups.find((entry) => entry.id === group) ?? settingsGroups[0];
	const resolvedItem = resolvedGroup.items.find((entry) => entry.id === item) ?? resolvedGroup.items[0];
	return { group: resolvedGroup.id, item: resolvedItem.id };
}
