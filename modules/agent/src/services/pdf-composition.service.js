// pdf-composition.service.js — the PDF family's hub implementation
// (PORCH-192, PORCH-I-013 pair 4). The runtime package declares the
// contract (ARTIFACTS_TOOL_CONTRACT: pdf_render); this service renders
// the document of record:
//
//   - format "text" and "markdown" render NATIVELY, in-process — the
//     native writer of record (native-pdf.js), no engine, no dependency,
//     no execution of the content.
//   - format "layout" (a rich-layout HTML document) rides the ONE
//     provisioned headless renderer's print-to-PDF path — the same
//     engine runtime setup provisions for the page reader, never a
//     second renderer, never a sidecar. The engine print runs OFF the
//     network: every remote resource load is aborted (the composed
//     document renders from what it carries — data URIs), so no
//     unmanaged outbound fetch can ride the layout path.
//
// A rendering failure throws its earned plain-language error — the turn
// names what failed and nothing was landed: never a silent no-file, and
// never a fabricated document. The service composes BYTES only: the
// landing (quota, jail, audit, delivery) is the tool's workspace-seam
// job, never duplicated here.
import { markdownToBlocks, composeNativePdf } from "./native-pdf.js";
import { engineExecutable, loadChromium } from "./browser-engine.js";
import { loadToolDependencyManifest } from "@porchlight/shared";

/** Ceilings of record (build-pinned, the reader path's ceilings). */
export const PDF_LOAD_TIMEOUT_MS = 20_000;
export const PDF_RENDER_WAIT_MS = 10_000;

/** The accepted formats of record (the contract's enum). */
const FORMATS = Object.freeze(["text", "markdown", "layout"]);

/**
 * The PDF composition service of record.
 *
 * @param {{
 *   toolDepsRoot?: string | null,
 *     The hub state root the tooldeps manifest of record loads from.
 *   loadToolDeps?: (root: string) => unknown,
 *   launch?: () => Promise<object>,
 *     The engine launch seam (defaults to the provisioned playwright-core
 *     binary); tests inject their own browser seam.
 *   loadTimeoutMs?: number, renderWaitMs?: number,
 * }} deps
 */
export class PdfCompositionService {
	constructor({ toolDepsRoot = null, loadToolDeps = loadToolDependencyManifest, launch = null, loadTimeoutMs = PDF_LOAD_TIMEOUT_MS, renderWaitMs = PDF_RENDER_WAIT_MS } = {}) {
		if (launch != null && typeof launch !== "function") {
			throw new TypeError("PdfCompositionService: launch must be a () => browser seam");
		}
		this.toolDepsRoot = toolDepsRoot;
		this.loadToolDeps = loadToolDeps;
		this.launchImpl = launch;
		this.loadTimeoutMs = loadTimeoutMs;
		this.renderWaitMs = renderWaitMs;
	}

	/**
	 * Compose the PDF bytes of record. TEXT and MARKDOWN ride the native
	 * writer (no engine required); LAYOUT rides the provisioned engine's
	 * print-to-PDF path.
	 *
	 * @param {{ content: string, format?: "text" | "markdown" | "layout" }} input
	 * @returns {Promise<{ bytes: Buffer, pageCount?: number, via: "native" | "engine" }>}
	 */
	async compose({ content, format = "markdown" }) {
		if (!FORMATS.includes(format)) {
			throw Object.assign(
				new Error(`That composition format isn't one this tool renders (the formats of record: ${FORMATS.join(", ")}).`),
				{ code: "E_PDF_FORMAT" },
			);
		}
		if (typeof content !== "string" || content.trim().length === 0) {
			throw Object.assign(new Error("The composition needs the document's content — an empty document renders no PDF."), { code: "E_PDF_INPUT" });
		}
		if (format === "layout") return this.#composeViaEngine(content);
		const { bytes, pageCount } = composeNativePdf(markdownToBlocks(content, { textOnly: format === "text" }));
		return { bytes, pageCount, via: "native" };
	}

	/**
	 * The rich-layout print path of record: the ONE provisioned engine,
	 * offline — every remote resource load aborts, so the layout renders
	 * from what it carries (data URIs), never an unmanaged outbound fetch.
	 */
	async #composeViaEngine(html) {
		if (!this.toolDepsRoot) {
			throw new Error("This PDF composition isn't wired on this hub yet: the engine's provisioning state has no root of record, so the render refuses rather than guess. Text and markdown compositions render natively without it.");
		}
		const enginePath = engineExecutable(await this.loadToolDeps(this.toolDepsRoot), { family: "Rich-layout PDF composition" });
		let browser;
		try {
			browser = await this.#launchBrowser(enginePath);
		} catch (cause) {
			throw new Error(
				`The PDF render could not open its engine: ${cause?.message ?? "unknown launch failure"}. If the engine's binary is missing, the owner can install it from the Tools surface (Install).`,
			);
		}
		try {
			const page = await browser.newPage();
			try {
				// The offline law of the print path: only data URIs (and the
				// document's own load) ride; every remote scheme aborts.
				await page.route("**/*", (route) => {
					const request = route.request?.() ?? route;
					let scheme = "";
					try {
						scheme = new URL(request.url?.() ?? "").protocol.replace(":", "");
					} catch {
						scheme = "";
					}
					if (scheme === "data" || scheme === "about" || scheme === "blob") return route.continue ? route.continue() : undefined;
					return route.abort ? route.abort() : undefined;
				});
				try {
					await page.setContent(html, { timeout: this.loadTimeoutMs, waitUntil: "load" });
				} catch (cause) {
					if (cause?.name === "TimeoutError") {
						throw new Error(
							`The document took longer than the ${Math.round(this.loadTimeoutMs / 1000)}-second composition ceiling to render — the render refused rather than hang.`,
							{ cause },
						);
					}
					throw cause;
				}
				await page.waitForLoadState("networkidle", { timeout: this.renderWaitMs }).catch(() => {});
				const bytes = await page.pdf({ printBackground: true });
				const buffer = Buffer.from(bytes ?? "");
				if (buffer.byteLength === 0 || buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
					throw new Error("The engine's print path returned no usable PDF — the render failed and nothing was landed.");
				}
				return { bytes: buffer, via: "engine" };
			} finally {
				await page.close().catch(() => {});
			}
		} finally {
			await browser.close().catch(() => {});
		}
	}

	/** The engine launch (the one provisioned binary — see browser-engine.js). */
	async #launchBrowser(enginePath) {
		if (this.launchImpl) return this.launchImpl();
		const chromium = await loadChromium();
		if (!chromium) {
			throw new Error("Rich-layout PDF composition isn't available on this hub: the headless engine (playwright-core) is not installed — the owner can install it from the Tools surface (Install).");
		}
		return chromium.launch({
			executablePath: enginePath,
			headless: true,
			args: ["--disable-dev-shm-usage", "--disable-background-networking", "--mute-audio", "--no-default-browser-check"],
		});
	}
}
