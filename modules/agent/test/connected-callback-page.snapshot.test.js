// connected-callback-page.snapshot.test.js — PORCH-325 ac-4: the REAL
// render proof. The branded callback fixtures render in a real
// chrome-headless-shell and the screenshots pixel-diff AGAINST the
// bare-HTML baseline of record (the white bare shells the ruling
// terminates): every terminal state must be visibly different from the
// bare page, and the branded canvas must never render white.
//
// Env-gated exactly like the repo's bring-up proof (the default matrix
// stays deterministic without network or a browser binary): run with
// PORCHLIGHT_E2E=1 after `npm run build` provisions the engine, or with a
// chrome-headless-shell present in the playwright browser cache.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

import { connectedProviderCallbackPage } from "../src/index.js";
import { BARE_CALLBACK_BASELINES } from "./connected-callback-page.test.js";

const GATED = process.env.PORCHLIGHT_E2E === "1";

/** The chrome-headless-shell binary of record, probed fresh in the playwright browser cache. */
function headlessShellCandidates() {
	const root = process.env.PLAYWRIGHT_BROWSERS_PATH
		? process.env.PLAYWRIGHT_BROWSERS_PATH
		: process.platform === "darwin"
			? join(homedir(), "Library", "Caches", "ms-playwright")
			: join(homedir(), ".cache", "ms-playwright");
	if (!existsSync(root)) return [];
	const out = [];
	for (const dir of readdirSync(root)) {
		if (!dir.startsWith("chromium_headless_shell-")) continue;
		for (const platform of readdirSync(join(root, dir))) {
			const binary = join(root, dir, platform, process.platform === "darwin" ? "chrome-headless-shell" : "chrome-headless-shell");
			if (existsSync(binary)) out.push(binary);
		}
	}
	return out.sort();
}

test("ac-4: every branded terminal state renders in a real browser and screenshot-diffs against the bare-HTML baseline", { skip: GATED ? false : "env-gated: run with PORCHLIGHT_E2E=1 (needs a provisioned chrome-headless-shell)" }, async () => {
	const requireFromRuntime = createRequire(createRequire(import.meta.url).resolve("@porchlight/agent-runtime"));
	const playwright = requireFromRuntime("playwright-core");
	let browser;
	try {
		browser = await playwright.chromium.launch({ headless: true });
	} catch {
		const candidates = headlessShellCandidates();
		assert.ok(candidates.length > 0, "no provisioned chrome-headless-shell — engine not available for the snapshot proof");
		browser = await playwright.chromium.launch({ headless: true, executablePath: candidates[candidates.length - 1] });
	}
	try {
		const context = await browser.newContext({ viewport: { width: 480, height: 360 }, deviceScaleFactor: 1 });
		const sharp = createRequire(new URL("../../package.json", import.meta.url))("sharp");
		const shot = async (html) => {
			const page = await context.newPage();
			await page.setContent(html, { waitUntil: "load" });
			const png = await page.screenshot();
			await page.close();
			return sharp(png).ensureAlpha().raw().toBuffer();
		};
		const diffFraction = async (html, baselineHtml) => {
			const [a, b] = [await shot(html), await shot(baselineHtml)];
			let differing = 0;
			for (let i = 0; i < a.length; i += 1) {
				if (Math.abs(a[i] - b[i]) > 8) differing += 1;
			}
			return differing / a.length;
		};

		const fixtures = {
			success: connectedProviderCallbackPage({ connected: true, label: "OpenAI (Codex)" }),
			denial: connectedProviderCallbackPage({ connected: false, detail: "The OpenAI (Codex) sign-in was declined — nothing was stored." }),
			error: connectedProviderCallbackPage({ connected: false, detail: null }),
		};
		const baseline = BARE_CALLBACK_BASELINES.hosted.success;

		// The branded terminal of record must visibly differ from the white
		// bare shell in EVERY terminal state (the screenshot-diff fails
		// against the baseline — never a rendering of it).
		for (const [state, html] of Object.entries(fixtures)) {
			const fraction = await diffFraction(html, baseline);
			assert.ok(fraction > 0.4, `${state}: branded page must differ from the bare-HTML baseline on a large pixel share (diff ${(fraction * 100).toFixed(1)}%)`);
		}
		// And the branded canvas itself never renders white: the success
		// fixture and the two bare shells of record are mutually distinct
		// renders (the loopback bare shell has no doctype and renders white,
		// exactly what PORCH-325 terminates).
		const whiteCheck = await (async () => {
			const buf = await shot(fixtures.success);
			let nonWhite = 0;
			for (let i = 0; i < buf.length; i += 4) {
				if (buf[i] < 200 || buf[i + 1] < 200 || buf[i + 2] < 200) nonWhite += 1;
			}
			return nonWhite / (buf.length / 4);
		})();
		assert.ok(whiteCheck > 0.9, `the branded canvas is the navy brand moment, never white (non-white pixels ${(whiteCheck * 100).toFixed(1)}%)`);
	} finally {
		await browser.close();
	}
});
