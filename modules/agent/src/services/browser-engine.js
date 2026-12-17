// browser-engine.js — the headless browser engine's shared seams (PORCH-192).
//
// The engine is the ONE rendering engine of record: runtime setup installs
// it (playwright-core's chrome-headless-shell from the runtime package's
// install closure, the npm-only law), the tooldeps manifest carries its
// state, and no sidecar process ships anywhere. Both reader-side consumers
// (the page reader, PORCH-191) and artifact-side consumers (the PDF
// composition print path, PORCH-192) resolve the same binary through this
// module — one probe, one launch, never a second engine or a stale copy.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

/**
 * The provisioned engine binary of record, re-probed at every use (never a
 * stale copy). Throws the family's own plain-language refusal when the
 * engine is not provisioned — the family label names whose capability is
 * missing.
 * @param {unknown} manifest the tooldeps manifest of record
 * @param {{ family: string }} labels
 * @returns {string} the engine executable path
 */
export function engineExecutable(manifest, { family }) {
	const engine = manifest && typeof manifest === "object" ? manifest.engine : null;
	if (!engine || engine.state !== "ok" || typeof engine.path !== "string" || engine.path.length === 0 || !existsSync(engine.path)) {
		throw new Error(
			`${family} isn't available on this hub: the headless browser engine is not provisioned yet — the owner can install it from the Tools surface (Install).`,
		);
	}
	return engine.path;
}

/**
 * The engine's npm seam: playwright-core resolves from the runtime
 * package's install closure — the hub's runtime setup provisions the
 * binary beside it, and the module carries no parallel install path.
 * The resolution is the provisioning entrance's anchor of record (the
 * bare `@porchlight/agent-runtime` specifier, then playwright-core from
 * the resolved runtime entry): resolving the package.json subpath
 * instead diverges from the provisioning entrance — with an `exports`
 * map present, `.../package.json` is not an exported subpath and the
 * reader refused playwright-core in the same boot a provisioned engine
 * row landed (PORCH-256).
 * @returns {Promise<object | null>} the playwright chromium seam (null when the package is absent)
 */
export async function loadChromium() {
	try {
		const requireFromRuntime = createRequire(createRequire(import.meta.url).resolve("@porchlight/agent-runtime"));
		const playwright = requireFromRuntime("playwright-core");
		return playwright.chromium ?? null;
	} catch {
		return null;
	}
}
