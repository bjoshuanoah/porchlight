// reader.service.js — the page reader (PORCH-191, PORCH-I-013 pair 3).
//
// Strictly a READER, never an actor: the interface exposes load and read —
// no click, no type, no submit, no navigation beyond the load (the
// actor-mode seam simply does not exist in this surface; the
// owner-configurable actor mode is future scope and nothing here builds
// toward it silently).
//
// The byte transport is the provisioned headless browser engine (runtime
// setup installs it into the tooldeps manifest — the npm-only, no-sidecar
// law), while the target SANCTION rides the single managed egress path:
// every read asks the ManagedEgressService to run its guard set (scheme,
// hostname, every resolved address, the hub's own origins) and land the
// hub-local tool-egress audit row before the engine touches the page —
// a refused target never reaches the engine.
//
// Ceilings hold under slow pages: the load carries a timeout; a page that
// outlasts the render ceiling refuses with the plain earned language, never
// a hang, and the extraction returns readable TEXT (never a screenshot-only
// readout when text extraction is possible).
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadToolDependencyManifest } from "@porchlight/shared";

/** Ceilings of record (build-pinned): the load ceiling and the render wait. */
export const DEFAULT_LOAD_TIMEOUT_MS = 20_000;
export const DEFAULT_RENDER_WAIT_MS = 8_000;
/** The readable-text bound: extraction is bounded for context, never dumped. */
export const DEFAULT_MAX_CHARS = 250_000;

/**
 * The reader service of record.
 *
 * @param {{
 *   egress: { sanction: (input: object) => Promise<object> },
 *   toolDepsRoot: string | null,
 *     The hub state root the tooldeps manifest of record loads from.
 *   loadToolDeps?: (root: string) => unknown,
 *     The manifest loader of record (defaults to the shared loader).
 *   launch?: () => Promise<object>,
 *     The engine launch seam (defaults to playwright-core from the runtime
 *     package's install closure); tests inject their own browser seam.
 *   loadTimeoutMs?: number, renderWaitMs?: number, maxChars?: number,
 * }} deps
 */
export class ReaderService {
	constructor({ egress, toolDepsRoot = null, loadToolDeps = loadToolDependencyManifest, launch = null, loadTimeoutMs = DEFAULT_LOAD_TIMEOUT_MS, renderWaitMs = DEFAULT_RENDER_WAIT_MS, maxChars = DEFAULT_MAX_CHARS } = {}) {
		if (!egress || typeof egress.sanction !== "function") {
			throw new TypeError("ReaderService: the managed egress service is required — every read sanctions through the one managed path before the engine loads");
		}
		if (launch != null && typeof launch !== "function") {
			throw new TypeError("ReaderService: launch must be a () => browser seam");
		}
		this.egress = egress;
		this.toolDepsRoot = toolDepsRoot;
		this.loadToolDeps = loadToolDeps;
		this.launchImpl = launch;
		this.loadTimeoutMs = loadTimeoutMs;
		this.renderWaitMs = renderWaitMs;
		this.maxChars = maxChars;
	}

	/**
	 * Load one page and return its readable content of record. LOAD and READ
	 * are this service's only verbs: one goto, one bounded settle, one text
	 * extraction — no click, no type, no submit, no navigation beyond the
	 * load.
	 *
	 * @param {{ memberId: string, url: string, loadTimeoutMs?: number, renderWaitMs?: number }} input
	 * @returns {Promise<{ title: string, text: string, truncated: boolean, chars: number }>}
	 */
	async read({ memberId, url, loadTimeoutMs = null, renderWaitMs = null }) {
		// The single managed path first: guards + the hub-local audit row. A
		// refusal throws E_EGRESS_REFUSED with its plain language before the
		// engine exists.
		await this.egress.sanction({ tool: "web_read", memberId, url });
		if (!this.toolDepsRoot) {
			throw new Error("The web reader isn't wired on this hub yet: the browser engine's provisioning state has no root of record, so the read refuses rather than guess.");
		}
		const enginePath = this.#engineExecutable(await this.loadToolDeps(this.toolDepsRoot));
		let browser;
		try {
			browser = await this.#launchBrowser(enginePath);
		} catch (cause) {
			throw new Error(
				`The web reader failed to open its engine: ${cause?.message ?? "unknown launch failure"}. Re-run \`porchlight setup\` if the engine's binary is missing, then try again.`,
			);
		}
		try {
			// LOAD: the goto is the reader's one navigation, under its ceiling.
			const page = await browser.newPage();
			try {
				const loadTimeout = loadTimeoutMs ?? this.loadTimeoutMs;
				try {
					await page.goto(url, { timeout: loadTimeout, waitUntil: "load" });
				} catch (cause) {
					if (cause?.name === "TimeoutError") {
						throw new Error(
							`That page took longer than the reader's ${Math.round(loadTimeout / 1000)}-second load ceiling to answer — the read refused rather than hang. Try it again, or fetch it with web_fetch.`,
						);
					}
					throw cause;
				}
				// The bounded settle: JS-heavy pages get their render window; a
				// page that never goes quiet binds at the wait ceiling and the
				// read proceeds with what rendered (a wait binds, never hangs).
				await page.waitForLoadState("networkidle", { timeout: renderWaitMs ?? this.renderWaitMs }).catch(() => {});
				// READ: readable text of record — bounded for context, never
				// dumped, never a screenshot-only readout.
				const extracted = await page.evaluate(READABLE_EXTRACTION);
				const text = typeof extracted?.text === "string" ? extracted.text : "";
				return {
					title: typeof extracted?.title === "string" ? extracted.title : "",
					text: text.slice(0, this.maxChars),
					truncated: text.length > this.maxChars,
					chars: text.length,
				};
			} finally {
				await page.close().catch(() => {});
			}
		} finally {
			await browser.close().catch(() => {});
		}
	}

	/** The provisioned engine binary of record, re-probed at every read (never a stale copy). */
	#engineExecutable(manifest) {
		const engine = manifest && typeof manifest === "object" ? manifest.engine : null;
		if (!engine || engine.state !== "ok" || typeof engine.path !== "string" || engine.path.length === 0 || !existsSync(engine.path)) {
			throw new Error(
				"The web reader isn't available on this hub: the headless browser engine is not provisioned. Run `porchlight setup` to install it, then try again.",
			);
		}
		return engine.path;
	}

	/**
	 * The engine launch: playwright-core from the runtime package's install
	 * closure (the one engine runtime setup provisions — no second renderer,
	 * no sidecar), pointed at the provisioned chrome-headless-shell binary.
	 * @param {string} enginePath
	 */
	async #launchBrowser(enginePath) {
		if (this.launchImpl) return this.launchImpl();
		const chromium = await loadPlaywrightChromium();
		if (!chromium) {
			throw new Error(
				"The web reader isn't available on this hub: the headless browser engine (playwright-core) is not installed. Run `porchlight setup` to install it, then try again.",
			);
		}
		return chromium.launch({
			executablePath: enginePath,
			headless: true,
			// A quiet engine: the reader renders and reads; it downloads
			// nothing and runs nothing beyond the page's own load.
			args: [
				"--disable-dev-shm-usage",
				"--disable-background-networking",
				"--mute-audio",
				"--no-default-browser-check",
			],
		});
	}
}

/**
 * The readable-content extraction of record (evaluated in the page — its
 * source rides the engine, the module carries no DOM globals):
 * document text, never imagery — text extraction is possible on real
 * pages, so the readout is text.
 */
const READABLE_EXTRACTION = `(() => {
	const body = document.body ?? document.documentElement;
	return {
		title: typeof document.title === "string" ? document.title : (document.location ? document.location.href : ""),
		text: (body && body.innerText) ? body.innerText : "",
	};
})()`;

/**
 * The engine's npm seam: playwright-core resolves from the runtime package's
 * install closure — the hub's runtime setup provisions the binary beside it,
 * and the module carries no parallel install path.
 */
async function loadPlaywrightChromium() {
	try {
		const requireFromRuntime = createRequire(
			fileURLToPath(createRequire(import.meta.url).resolve("@porchlight/agent-runtime/package.json")),
		);
		const playwright = requireFromRuntime("playwright-core");
		return playwright.chromium ?? null;
	} catch {
		return null;
	}
}
