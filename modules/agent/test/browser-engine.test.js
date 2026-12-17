// browser-engine.test.js — the headless browser engine's shared seams
// (PORCH-256). The ONE engine resolution contract of record: the reader's
// engine loader (loadChromium) resolves playwright-core through the same
// anchor the provisioning entrance resolves the runtime closure with (the
// bare `@porchlight/agent-runtime` specifier, then playwright-core from
// the resolved runtime entry) — so a provisioned engine row never
// coexists with a reader launch refusal in the same boot.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { loadChromium } from "../src/services/browser-engine.js";

test("loadChromium returns the runtime closure's playwright-core chromium seam (ac-2)", async () => {
	const chromium = await loadChromium();
	assert.ok(chromium, "the reader's engine loader resolves the provisioned engine seam — loadChromium() must return the runtime closure's chromium, never null when playwright-core is in the install closure");
	assert.equal(typeof chromium.launch, "function", "the returned seam carries the launch verb the reader and pdf print paths use");
});

test("the reader's engine anchor is the provisioning entrance's anchor of record (ac-2)", async () => {
	// Both entrances resolve @porchlight/agent-runtime from their own file
	// location with the bare specifier and load playwright-core from the
	// resolved runtime entry. Their resolved runtime entries must be the
	// same install (one anchor of record) and the loaded seam must be that
	// closure's module — a divergent anchor (e.g. the former
	// `.../package.json` resolve, which exports maps block) is what made a
	// provisioned row and a reader refusal coexist in one boot.
	const fromEngine = createRequire(new URL("../src/services/browser-engine.js", import.meta.url));
	const engineAnchor = fromEngine.resolve("@porchlight/agent-runtime");
	const provisioningAnchor = createRequire(new URL("../../../apps/server/src/index.ts", import.meta.url)).resolve("@porchlight/agent-runtime");
	assert.equal(engineAnchor, provisioningAnchor, "the reader's loader and the provisioning entrance resolve the same @porchlight/agent-runtime install");
	assert.equal(await loadChromium(), createRequire(engineAnchor)("playwright-core").chromium, "loadChromium returns the playwright-core module resolved from that one anchor");
	assert.ok(createRequire(engineAnchor).resolve("playwright-core/package.json").includes("playwright-core"), "playwright-core resolves from the runtime entry's closure, the seam the provisioning entrance guards");
});
