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
			// PORCH-304: Setup & Diagnostics — the shared progress record's
			// later home: the live progress list, remaining setup steps with
			// resume, the model hand-off, and the assistant reopen.
			{ id: 'setup', label: 'Setup', sections: ['Setup & Diagnostics'] },
			{ id: 'storage', label: 'Storage', sections: ['Space and limits', 'Media storage'] },
			{ id: 'updates', label: 'Updates', sections: ['Updates'] },
			{ id: 'address', label: 'Address', sections: ["Your hub's address"] },
		],
	},
	{
		// PORCH-306: the Lux & AI settings ride the core-offering region —
		// beside Platform, the family the owner meets first (no longer the
		// shell's bottom shelf). The group's global Lux toggle and the merged
		// roster's per-member Lux column render here.
		id: 'ai',
		label: 'Lux & AI Settings',
		items: [
			{ id: 'agents', label: 'Agents', sections: ['Agent assignments'] },
			// PORCH-200: the owner Tools surface — one row per tool family with
			// the gate control (the pair-1 gate path), the dependency state +
			// reason, the one-line capability description, recent activity,
			// and the Install button on unprovisioned dependencies.
			{ id: 'tools', label: 'Tools', sections: ['Tools'] },
			// The composed Inference surface (PORCH-332): provider connections,
			// model endpoints and their discovery, and the model-profile
			// define/edit flow ride ONE tabbed owner surface under this item.
			{ id: 'llm-settings', label: 'Inference', sections: ['Model profiles', 'Providers'] },
			// PORCH-312: Torch's standing interface home — the owner-settings
			// nav item hosting the standing chat, the combined panel (Torch's
			// own sessions, topics, projects, workspace, jobs, hub-scoped),
			// and the governing admin rows (grant list, profile assignment,
			// entity state). Owner-side only.
			{ id: 'torch', label: 'Torch', sections: ['Torch'] },
			// PORCH-184: the member's own personality editor moved home — the
			// agent block in user settings (the specced home of the plain
			// editor; pair 8). This governance shell carries hub
			// administration only, never duplicate member surfaces.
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
			{ id: 'homes', label: 'Homes', sections: ['Rooms and areas', 'Surface visibility'] },
			{ id: 'camera', label: 'Camera', sections: ['Cameras'] },
			{ id: 'devices', label: 'Devices', sections: ['Devices'] },
			// The security items keep two entry points: the same component
			// renders under Settings → Home Management and top-level Security —
			// one screen per concern, never duplicates.
			{ id: 'overwatch', label: 'Overwatch', sections: ['Overwatch'] },
			// PORCH-308: the merge ruling (Brian, Nov 28, 2026) — Faces,
			// Vehicles, and trainable Things are ONE registry surface; the
			// separate Watchlists and People items retire onto it. The
			// registry keeps two entry points with Security, never duplicates.
			{ id: 'registry', label: 'People & Things', sections: ['People & Things'] },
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
	// platform/setup (PORCH-304 Setup & Diagnostics)
	readSetupProgress: 'platform/setup',
	resumeSetupSteps: 'platform/setup',
	declareSetupAccess: 'platform/setup',
	noteSetupModel: 'platform/setup',
	reopenSetupAssistant: 'platform/setup',
	noteSetupPath: 'platform/setup',
	// Settings chrome: reachable from the owner surfaces, outside any single item
	backToProfile: 'chrome',
	// User management's identity reveal (PORCH-159): the audited per-member
	// ask-to-see action lives on the Members item.
 revealIdentity: 'social/members',
	// ai/agents (PORCH-190 → PORCH-274): workspace governance rides the
	// merged roster on this AI settings item — the per-member governance
	// columns are the roster's own; the quota write and the grant flip
	// call the verticals' single write paths from the rows.
	setWorkspaceQuota: 'ai/agents',
	setLocalNetworkGrant: 'ai/agents',
	// ai/llm-settings (PORCH-164): the LLM endpoints management of record.
	readLlmEndpoints: 'ai/llm-settings',
	addLlmEndpoint: 'ai/llm-settings',
	editLlmEndpoint: 'ai/llm-settings',
	removeLlmEndpoint: 'ai/llm-settings',
	// ai/tools (PORCH-200): the owner tool families' surface — the surface
	// read, the gate flips (the pair-1 write path), and the provision
	// trigger over the hub's runtime-setup provisioning.
	readToolSurface: 'ai/tools',
	flipToolGate: 'ai/tools',
	provisionToolDependency: 'ai/tools',
	// ai/torch (PORCH-312): the standing interface — the visibility reads,
	// the owner-managed chat grant flips, and the standing chat itself.
	readTorchInterface: 'ai/torch',
	flipTorchChatGrant: 'ai/torch',
	chatWithTorch: 'ai/torch',
};

/** Resolve the group/item pair for a deep-linkable settings route fragment
 * ("/settings/platform/server" → { group: 'platform', item: 'server' }),
 * falling back to the first ruled item. Pure. */
export function settingsRouteOf(group, item) {
	const resolvedGroup = settingsGroups.find((entry) => entry.id === group) ?? settingsGroups[0];
	const resolvedItem = resolvedGroup.items.find((entry) => entry.id === item) ?? resolvedGroup.items[0];
	return { group: resolvedGroup.id, item: resolvedItem.id };
}

/**
 * PORCH-184: the delegation gate over the governance shell, riding the ONE
 * capability table (the social capability ladder — no new permission class
 * the member family holds): every item carries its grant — either a console
 * capability the ladder hands the viewer's role, or `role: 'owner'` for the
 * surfaces only the network owner may reach (the AI governance surfaces and
 * the network configuration; the hub admin of record is the owner). The
 * delegated member sees exactly the granted surfaces and nothing more; a
 * plain member rides nothing (the shell renders nowhere for them).
 */
export const settingsItemGrants = {
	'platform/server': { role: 'owner' },
	'platform/storage': { role: 'owner' },
	'platform/updates': { role: 'owner' },
	'platform/address': { role: 'owner' },
	// PORCH-304: Setup & Diagnostics is an owner act end to end.
	'platform/setup': { role: 'owner' },
	'platform/visibility': { role: 'owner' },
	'social/invitations': { capability: ['invites_read', 'invite_issue', 'invite_revoke'] },
	'social/members': { capability: ['members_read'] },
	'social/families': { role: 'owner' },
	'home/homes': { role: 'owner' },
	'home/camera': { role: 'owner' },
	'home/devices': { role: 'owner' },
	'home/overwatch': { role: 'owner' },
	// PORCH-308: the merged People & Things registry item — the standalone
	// watchlists and people grants retire onto it.
	'home/registry': { role: 'owner' },
	'ai/agents': { role: 'owner' },
	'ai/llm-settings': { role: 'owner' },
	// PORCH-312: the standing interface home is an owner act end to end —
	// only the owner reaches the item (a delegate's chat access is Torch's
	// own owner-managed grant list on that item, and the hub still refuses
	// every non-granted principal on every surface).
	'ai/torch': { role: 'owner' },
	// PORCH-200: the Tools surface is an owner act end to end — members
	// never see the item and the hub refuses their calls.
	'ai/tools': { role: 'owner' },
};

/** Pure check: does the viewer's role hold the item's grant? Owner rides
 * everything; a delegate rides only the capability-granted items; anything
 * else rides nothing. */
export function settingsItemAllowed(role, group, item) {
	const grant = settingsItemGrants[`${group}/${item}`];
	if (!grant) return role === 'owner'; // unknown item: owner-class by default
	if (role === 'owner') return true;
	if (role !== 'delegate') return false;
	return Array.isArray(grant.capability) && grant.capability.some((capability) => capabilityLadderDelegate().includes(capability));
}

/** The delegate ladder's granted console capabilities (the ONE table's
 * delegate rung; kept in lockstep with packages' membership capability
 * ladder — the hub refuses with the same list). Pure. */
export function capabilityLadderDelegate() {
	return ['members_read', 'invites_read', 'invite_issue', 'invite_revoke', 'device_links_read', 'device_link_issue', 'device_link_revoke', 'member_remove'];
}

/** The settings groups a viewer's role may see, in ruled order, items
 * filtered per the grants (pure; the shell renders navigation and the item
 * switch from this resolved list only). */
export function visibleSettingsGroups(role, groups = settingsGroups) {
	return groups
		.map((entry) => ({ ...entry, items: entry.items.filter((item) => settingsItemAllowed(role, entry.id, item.id)) }))
		.filter((entry) => entry.items.length > 0);
}
/** The member's own settings shell: existing identity/device settings remain
 * together, while agent controls have their ruled home in a separate item. */
export const userSettingsGroups = [
	{
		id: 'you',
		label: 'You',
		items: [
			{ id: 'personal', label: 'Personal settings' },
			{ id: 'agent', label: 'Your agent' },
		],
	},
];
