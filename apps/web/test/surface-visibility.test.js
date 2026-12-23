import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { visiblePrimaryEntries } from "../src/surface-visibility.js";

const primary = ["/timeline", "/groups", "/compose", "/home", "/security", "/agent"];

test("PORCH-186 ac-4: agent chat's render condition is independent of surface visibility", () => {
  const mainSource = readFileSync(fileURLToPath(new URL("../src/main.jsx", import.meta.url)), "utf8");
  assert.match(mainSource, /const chatSurface =\s*\(route === "\/agent" \|\| route\.startsWith\("\/agent\/workspace"\) \|\| route\.startsWith\("\/agent\/jobs"\) \|\| route\.startsWith\("\/agent\/projects"\)\) && agentChatActive;/);
  const chatRenderCondition = mainSource.match(/const chatSurface = ([^;]+);/)?.[1] ?? "";
  assert.doesNotMatch(chatRenderCondition, /surfaceVisibility|visibility/);
});
const paths = (visibility) => visiblePrimaryEntries(primary, visibility).map(({ path }) => path);

test("PORCH-186 ac-1: default-off member navigation contains neither Home nor Security", () => {
  assert.deepEqual(paths({ home: false, security: false }), ["/timeline", "/groups", "/compose", "/agent"]);
  assert.deepEqual(paths(undefined), ["/timeline", "/groups", "/compose", "/agent"]);
});

test("PORCH-186: disabled surfaces disappear from owner and member primary navigation", () => {
  assert.deepEqual(paths({ home: false, security: false }), ["/timeline", "/groups", "/compose", "/agent"]);
  assert.deepEqual(paths({ home: true, security: false }), ["/timeline", "/groups", "/compose", "/home", "/agent"]);
  assert.deepEqual(paths({ home: false, security: true }), ["/timeline", "/groups", "/compose", "/security", "/agent"]);
  assert.deepEqual(paths({ home: true, security: true }), primary);
});

test("PORCH-186: visibility controls are hosted in Home Management settings", () => {
  const shell = readFileSync(fileURLToPath(new URL("../src/settings-shell.jsx", import.meta.url)), "utf8");
  const settings = readFileSync(fileURLToPath(new URL("../src/console-tabs.js", import.meta.url)), "utf8");
  assert.match(shell, /case 'home\/homes':[\s\S]*SurfaceVisibilitySettings/);
  assert.doesNotMatch(shell, /case 'platform\/visibility'/);
  assert.match(settings, /id: 'homes', label: 'Homes', sections: \['Rooms and areas', 'Surface visibility'\]/);
  assert.doesNotMatch(settings, /id: 'visibility', label: 'Visibility'/);
});

/* ---- PORCH-306 (follow-up): the /agent entry rides the composed Lux ---- */

const pathsWithAgent = (visibility, agentVisible) =>
  visiblePrimaryEntries(primary, visibility, agentVisible).map(({ path }) => path);

test("PORCH-306 follow-up: a closed Lux verdict drops the /agent entry — no navigation URL for a closed agent, on either nav form", () => {
  assert.deepEqual(pathsWithAgent({ home: true, security: true }, false),
    ["/timeline", "/groups", "/compose", "/home", "/security"]);
  assert.deepEqual(pathsWithAgent({ home: false, security: false }, false),
    ["/timeline", "/groups", "/compose"]);
});

test("PORCH-306 follow-up: an open verdict and every unread state keep the agent entry — the close is never guessed", () => {
  assert.deepEqual(pathsWithAgent({ home: true, security: true }, true), primary);
  assert.deepEqual(pathsWithAgent({ home: false, security: false }, true),
    ["/timeline", "/groups", "/compose", "/agent"]);
  assert.deepEqual(pathsWithAgent({ home: true, security: true }, undefined), primary);
  assert.deepEqual(pathsWithAgent({}, undefined), ["/timeline", "/groups", "/compose", "/agent"]);
  // The two-arg call shape (the pre-Lux callers) keeps the entry unchanged.
  assert.deepEqual(paths({ home: true, security: true }), primary);
});
