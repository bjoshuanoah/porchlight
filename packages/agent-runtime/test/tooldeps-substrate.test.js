// tooldeps-substrate.test.js — the tool-dependency substrate of record
// (PORCH-214; the swept law, PORCH-295). The hub installs tool dependencies
// from the runtime package's install closure: the engine's npm seam is
// playwright-core (browser-engine.js resolves it from this package; the PDF
// print path rides the same engine), and the parsers of record are xlsx and
// pdf-parse (workspace-parse; CSV and text ride Node's stdlib). The
// dependency set lives in `dependencies` of record, so a reclassification
// (optionalDependencies/devDependencies) would silently drop it from every
// installed closure; this pin locks the production set.
//
// The swept refuse-fold law splits the substrate's dispositions
// (PORCH-295 ac-1): everything that folds stays pure JS. pdf-parse no
// longer declares here — its pdfjs-dist → @napi-rs/canvas chain carries
// platform-specific native binaries, and a bundled binary chain claims only
// the pack runner's platform trees on every other install OS (the 1.0.1
// field crash: Linux-only canvas trees in the payload, Brian's Mac died at
// the update-time data migration). pdf-parse rides the ROOT manifest's
// plain dependency class instead: the payload never folds it, and every
// install OS resolves it (with its own platform's pdfjs/canvas trees) from
// the registry. The release machinery holds both halves: this pin (what
// folds), the fold gate's sweep + clean-install resolution (what must not
// fold and must resolve on the target).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));

test("the tool-dependency substrate of record: the folded production set is exactly the engine seam and the pure-JS parser", () => {
	const deps = manifest.dependencies ?? {};
	assert.deepEqual(
		Object.keys(deps).sort(),
		["playwright-core", "xlsx"],
		"@porchlight/agent-runtime's folded tool-dependency substrate is exactly the engine's npm seam (playwright-core) and the pure-JS parser (xlsx) — pdf-parse rides the root manifest's plain dependency class (the swept refuse-fold law: its pdfjs/canvas chain carries platform binaries, PORCH-295)",
	);
	// The engine seam of record must never leave the production set: every
	// installed closure of a cut reads it from here (the substrate gate
	// consumes this manifest verbatim).
	assert.ok(
		!manifest.devDependencies?.["playwright-core"] && !manifest.optionalDependencies?.["playwright-core"],
		"playwright-core stays a production dependency",
	);
	// The platform-binary carrier class never re-enters a folded manifest:
	// a bundled binary chain claims only the pack runner's platform trees.
	for (const place of ["dependencies", "devDependencies", "optionalDependencies"]) {
		assert.ok(!manifest[place]?.["pdf-parse"], `pdf-parse rides the root manifest's plain dependency class, not this package's ${place}`);
	}
});

test("the engine's npm seam resolves from the runtime package's closure", () => {
	// The way browser-engine.js resolves it: createRequire anchored on this
	// package's manifest.
	const requireFromRuntime = createRequire(join(here, "..", "package.json"));
	assert.doesNotThrow(() => requireFromRuntime.resolve("playwright-core"));
});
