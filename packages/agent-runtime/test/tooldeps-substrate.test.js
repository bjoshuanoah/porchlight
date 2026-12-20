// tooldeps-substrate.test.js — the tool-dependency substrate of record
// (PORCH-214). The hub installs tool dependencies from the runtime package's
// install closure: the engine's npm seam is playwright-core (browser-engine.js
// resolves it from this package; the PDF print path rides the same engine),
// and the parsers of record are pdf-parse and xlsx (workspace-parse; CSV and
// text ride Node's stdlib). The release-cut machinery (scripts/release/
// fold-gate.mjs, the single-package folded route) gates the packed porchlight
// closure on exactly this manifest's declared
// production dependencies — the live Dec 16 class (the published v0.5.3 cut
// predates these declarations, so no installed 0.5.3 hub can ever provision
// the engine or load the reader) is what this pin and the cut gate retire.
// The dependency set lives in `dependencies` of record: a reclassification
// (optionalDependencies/devDependencies) would silently drop it from every
// installed closure; the pin locks the production set, the cut gate locks the
// packed tree.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));

test("the tool-dependency substrate of record: production dependencies carry the engine seam and the parsers", () => {
	const deps = manifest.dependencies ?? {};
	assert.deepEqual(
		Object.keys(deps).sort(),
		["pdf-parse", "playwright-core", "xlsx"],
		"@porchlight/agent-runtime's tool-dependency substrate of record is exactly the engine's npm seam (playwright-core) and the parsers of record (pdf-parse, xlsx)",
	);
	// The engine seam of record must never leave the production set: every
	// installed closure of a cut reads it from here (the substrate gate
	// consumes this manifest verbatim).
	assert.ok(
		!manifest.devDependencies?.["playwright-core"] && !manifest.optionalDependencies?.["playwright-core"],
		"playwright-core stays a production dependency",
	);
});

test("the engine's npm seam resolves from the runtime package's closure", () => {
	// The way browser-engine.js resolves it: createRequire anchored on this
	// package's manifest.
	const requireFromRuntime = createRequire(join(here, "..", "package.json"));
	assert.doesNotThrow(() => requireFromRuntime.resolve("playwright-core"));
});
