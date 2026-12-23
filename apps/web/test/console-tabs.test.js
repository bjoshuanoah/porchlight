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
	// The ruled groups and their items, verbatim from the Nov 28 ruling.
	assert.deepEqual(settingsGroups.map((group) => group.id), ["platform", "social", "home", "ai"]);
	assert.deepEqual(settingsGroups.find((g) => g.id === "platform").items.map((i) => i.id), ["server", "setup", "storage", "updates", "address"]);
	assert.deepEqual(settingsGroups.find((g) => g.id === "social").items.map((i) => i.id), ["invitations", "members", "families"]);
	assert.deepEqual(settingsGroups.find((g) => g.id === "home").items.map((i) => i.id), ["homes", "camera", "devices", "overwatch", "watchlists", "people"]);
	assert.deepEqual(settingsGroups.find((g) => g.id === "ai").items.map((i) => i.id), ["agents", "tools", "llm-settings"]);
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
