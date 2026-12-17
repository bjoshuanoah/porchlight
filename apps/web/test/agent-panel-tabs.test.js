// PORCH-234: the reported repro — on the member agent surface's left
// panel, clicking the conversations tab from the projects tab flashed and
// reverted (a second click was needed). Root cause: selectPanel navigates
// to /agent (the conversations home base's URL of record), the route
// props all flip false, and the deep-link echo effect derived the
// all-false default (the projects tab) — reverting the member's own
// click. The fix arms the member's selection with the landing route-prop
// key it will itself produce; the echo recognizes that landing and
// yields. These tests run the PRODUCTION decision helpers
// (apps/web/src/agent-panel-tabs.js) and pin the wiring in agent.jsx.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { panelTabOfProps, propsKeyOf, propsKeyOfTab } from "../src/agent-panel-tabs.js";

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const agentSource = await readFile(join(webRoot, "src/agent.jsx"), "utf8");
const tabsSource = await readFile(join(webRoot, "src/agent-panel-tabs.js"), "utf8");

test("porch-234 ac-1: the member's own tab selection survives the deep-link echo — the first click navigates (the reported projects-tab repro)", () => {
	// The reported repro, expressed on the production decision code: the
	// member sits on /agent/projects (the route props f/f/t), clicks the
	// conversations tab, and the selection lands on /agent (f/f/f). The
	// props genuinely change — the echo effect DOES fire — and the armed
	// landing key equals the landed key, so the echo yields and the
	// member's selection stands: ONE click navigates.
	const onProjects = propsKeyOf(false, false, true);
	const conversationsLanding = propsKeyOfTab("conversations");
	assert.notEqual(onProjects, conversationsLanding, "the navigate genuinely flips the route props (the echo fires on the click)");
	assert.equal(conversationsLanding, "false|false|false", "the conversations tab lands on /agent — the home base's URL of record");
	assert.equal(onProjects, "false|false|true", "the projects tab sits on the /agent/projects deep link");
	// The whole defect class, not just the reported pair: conversations
	// reachable from every deep-link tab lands the same all-false key the
	// echo used to re-derive as projects.
	for (const from of ["workspace", "jobs", "projects"]) {
		const fromKey = propsKeyOf(from === "workspace", from === "jobs", from === "projects");
		assert.equal(fromKey, propsKeyOfTab(from), `the ${from} deep link's landing key round-trips`);
		assert.notEqual(fromKey, conversationsLanding, "conversations from every tab fires the echo (every first click must navigate)");
	}
});

test("porch-234 ac-2: the mount and deep-link laws are unchanged — projects default on entry, the deep links seed their own tab, one panel at a time", () => {
	// The entry law (the Dec 16 reshape): plain /agent mounts on projects.
	assert.equal(panelTabOfProps(false, false, false), "projects", "plain /agent entry mounts the projects tab (the promoted main tab)");
	// The deep links seed their own tab on arrival.
	assert.equal(panelTabOfProps(true, false, false), "workspace", "/agent/workspace seeds the workspace tab");
	assert.equal(panelTabOfProps(false, true, false), "jobs", "/agent/jobs seeds the jobs tab");
	assert.equal(panelTabOfProps(false, false, true), "projects", "/agent/projects seeds the projects tab");
	// The one-at-a-time law by construction: exactly ONE tab key carries
	// each landing — no tab lands on another tab's route props.
	const keys = ["projects", "conversations", "jobs", "workspace"].map((tab) => propsKeyOfTab(tab));
	assert.equal(new Set(keys).size, 4, "each tab lands on its own route props (one-at-a-time by construction)");
});

test("porch-234 ac-3: the yield choreography is wired in the surface — the click arms its landing, the echo yields to it, the derivation only rides genuine prop changes", () => {
	// selectPanel arms the member's click with its landing key BEFORE the
	// navigate (the URL the tab's state of record rides).
	assert.match(agentSource, /const landing = propsKeyOfTab\(tab\);/, "the armed tab carries the route-prop key it will itself produce");
	assert.match(agentSource, /panelNavRef\.current = propsKeyOf\(workspaceActive, jobsActive, projectsActive\) !== landing \? \{ tab, landing \} : null;/,
		"the click arms only when the navigate flips the route props (same-route selects arm nothing)");
	assert.match(agentSource, /setPanel\(tab\);\s*\/\/ PORCH-234[\s\S]*?navigate\(trackedAgentHref\(tab === "conversations" \? "\/agent" : `\/agent\/\$\{tab\}`, selectedIdRef\.current, topicFocus\?\.id \?\? null\)\);/,
		"the tab's URL of record stays its own route family — one URL per tab, the conversations home base on /agent (PORCH-235 composes the carried reading position into it)");
	// The echo yields to the member's own landing and derives on genuine
	// external prop changes (the deep links still seed their tab).
	assert.match(agentSource, /const armed = panelNavRef\.current;\s*panelNavRef\.current = null;\s*if \(armed !== null && armed\.landing === propsKeyOf\(workspaceActive, jobsActive, projectsActive\)\) return;/,
		"the echo yields exactly when the landed key is the member's own click's landing (the first click navigates)");
	assert.match(agentSource, /setPanel\(panelTabOfProps\(workspaceActive, jobsActive, projectsActive\)\);/,
		"the echo's derivation rides the ONE production derivation (the deep links seed their tab)");
	// The entry law rides the ONE derivation too — no duplicated ternary
	// can drift from the echo's.
	assert.match(agentSource, /const \[panel, setPanel\] = useState\(\(\) => panelTabOfProps\(workspaceActive, jobsActive, projectsActive\)\);/,
		"the mount law rides the ONE production derivation (projects default on entry)");
	// The helper is itself the truth of the derivation (no parallel copy).
	assert.match(tabsSource, /if \(workspaceActive\) return "workspace";\s*if \(jobsActive\) return "jobs";\s*return "projects";/,
		"the production derivation carries the deep-link seeds and the projects default");
});
