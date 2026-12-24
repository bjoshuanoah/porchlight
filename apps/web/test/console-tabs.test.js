// PORCH-159: the settings IA model of record. The Nov 28, 2026 ruling's
// groups and items ride settingsGroups; the reachability law stands — every
// shipped owner capability maps to exactly one ruled item, and a regrouping
// edit cannot silently strand an owner action. Pure data, no DOM, no React
// import: node --test loads it without a loader.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsGroups, consoleCapabilities, settingsRouteOf, settingsItemAllowed, visibleSettingsGroups } from "../src/console-tabs.js";

test("ac-1: every console area is named by exactly one ruled item's section list", () => {
	// One area, one item — never a duplicate concern between groups.
	const sections = settingsGroups.flatMap((group) => group.items.flatMap((item) => item.sections));
	assert.deepEqual([...new Set(sections)], sections);
	// The ruled groups and their items, verbatim from the Nov 28 ruling as
	// amended by PORCH-306: the Lux & AI group rides the core-offering region
	// beside Platform, no longer the shell's bottom shelf.
	assert.deepEqual(settingsGroups.map((group) => group.id), ["platform", "ai", "social", "home"]);
	assert.deepEqual(settingsGroups.find((g) => g.id === "platform").items.map((i) => i.id), ["server", "setup", "storage", "updates", "address"]);
	assert.deepEqual(settingsGroups.find((g) => g.id === "social").items.map((i) => i.id), ["invitations", "members", "families"]);
	// PORCH-308: the merged People & Things registry item replaces the
	// standalone watchlists and people items.
	assert.deepEqual(settingsGroups.find((g) => g.id === "home").items.map((i) => i.id), ["homes", "camera", "devices", "overwatch", "registry"]);
	assert.deepEqual(settingsGroups.find((g) => g.id === "ai").items.map((i) => i.id), ["agents", "tools", "llm-settings", "torch"]);
});

test("PORCH-306 ac-5: the Lux & AI group rides the top region beside the primary families — the owner meets Lux first, not at the shell's bottom", () => {
	assert.equal(settingsGroups[0]?.id, "platform", "Platform stays the first family");
	assert.equal(settingsGroups[1]?.id, "ai", "the Lux & AI group sits directly beside Platform in the core-offering region");
	assert.equal(settingsGroups[settingsGroups.length - 1]?.id, "home", "the AI group no longer trails the ruled order");
	assert.equal(settingsGroups.find((group) => group.id === "ai")?.label, "Lux & AI Settings", "the group names Lux beside its AI surfaces");
	assert.deepEqual(settingsGroups.find((group) => group.id === "ai")?.items.map((item) => item.id), ["agents", "tools", "llm-settings", "torch"], "the relocation strands no item");
});

test("ac-2: every shipped console capability maps to a rendered ruled item (or to the shell chrome)", () => {
	const ids = new Set(settingsGroups.flatMap((group) => group.items.map((item) => `${group.id}/${item.id}`)));
	ids.add("chrome"); // capability surfaces reachable from owner chrome, outside any single item
	for (const [capability, target] of Object.entries(consoleCapabilities)) {
		assert.ok(
			ids.has(target),
			`${capability} must stay reachable in the ${target} surface, which no longer renders`,
		);
	}
	const covered = new Set(Object.values(consoleCapabilities));
	const ownerItems = ["platform/server", "platform/storage", "platform/updates", "platform/address", "social/invitations", "social/members"];
	for (const id of ownerItems) {
		assert.ok(covered.has(id), `${id} must keep its shipped owner capabilities reachable`);
	}
});

test("ac-3: ruled items stay single-line short and deep-linkably routed", () => {
	for (const group of settingsGroups) {
		assert.ok(group.id.length > 0 && group.label.length > 0);
		for (const item of group.items) {
			assert.ok(item.id.length > 0 && item.label.length > 0);
			assert.ok(item.label.length <= 16, `label "${item.label}" stays a short side-nav row`);
		}
	}
	// Deep links resolve: /settings/<group>/<item> through the shell maps a
	// fragment back to a ruled default rather than an empty page.
	assert.deepEqual(settingsRouteOf("platform", "server"), { group: "platform", item: "server" });
	assert.deepEqual(settingsRouteOf("nowhere", "nada"), { group: "platform", item: "server" }, "unknown fragments fall back to the first ruled item");
});

test("PORCH-184 delegation exposes only existing granted governance surfaces", () => {
	assert.deepEqual(visibleSettingsGroups("member"), []);
	assert.deepEqual(visibleSettingsGroups("delegate").map((group) => [group.id, group.items.map((item) => item.id)]), [
		["social", ["invitations", "members"]],
	]);
	assert.equal(settingsItemAllowed("owner", "ai", "llm-settings"), true);
	assert.equal(settingsItemAllowed("delegate", "ai", "llm-settings"), false);
	assert.equal(settingsItemAllowed("delegate", "home", "homes"), false);
	assert.equal(settingsItemAllowed("delegate", "social", "invitations"), true);
	assert.equal(settingsItemAllowed("delegate", "social", "members"), true);
	assert.equal(settingsItemAllowed("owner", "home", "homes"), true);
	assert.equal(settingsItemAllowed("delegate", "home", "homes"), false);
});
