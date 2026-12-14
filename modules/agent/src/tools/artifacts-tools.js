// artifacts-tools.js — the composed-artifacts family's hub implementations
// (PORCH-192, PORCH-I-013 pair 4, the code-home split): the runtime package
// declares the contract (ARTIFACTS_TOOL_CONTRACT — pdf_render,
// image_generate); the agent module implements behind it over the PDF
// composition service, the image generation service, and the workspace
// storage seam.
//
// Every artifact lands through the workspace interface — one write path,
// one quota, one jail, one audited provenance row (the seam carries the
// laws; the tools carry no sandbox, no quota, and no path logic of their
// own). A rendering failure throws its earned plain-language error and
// lands NOTHING: never a silent no-file, never a fabricated document. A
// composition that cannot be attempted (no image-capable model) returns
// the honest refusal the turn relays — never a fabricated generation.
// Landing names never overwrite a member's file: a collision lands a
// suffixed variant (the intake rule of record).
import { ARTIFACTS_TOOL_CONTRACT } from "@porchlight/agent-runtime";
import { imageOf } from "../services/image-bytes.js";

/**
 * @param {{
 *   pdf: import("../services/pdf-composition.service.js").PdfCompositionService,
 *   images: import("../services/image-generation.service.js").ImageGenerationService,
 *   workspace: import("../services/workspace.service.js").WorkspaceService,
 * }} deps
 * @returns {Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createArtifactsTools({ pdf, images, workspace }) {
	if (!pdf || typeof pdf.compose !== "function") {
		throw new TypeError("createArtifactsTools: the PDF composition service is required — no tool invents its own renderer");
	}
	if (!images || typeof images.generate !== "function") {
		throw new TypeError("createArtifactsTools: the image generation service is required — no tool invents its own generation path");
	}
	if (!workspace || typeof workspace.write !== "function") {
		throw new TypeError("createArtifactsTools: the workspace storage seam is required — every artifact lands through the one jailed write path");
	}

	const names = Object.keys(ARTIFACTS_TOOL_CONTRACT.tools);
	return names.map((name) => ({
		name,
		run: async (args, authority) => {
			const memberId = authority?.memberId;
			const session = typeof authority?.sessionId === "string" ? authority.sessionId : null;
			const input = args && typeof args === "object" ? args : {};
			switch (name) {
				case "pdf_render":
					return renderPdf({ pdf, workspace, memberId, session, input });
				case "image_generate":
					return generateImage({ images, workspace, memberId, session, input });
				default:
					throw new Error(`artifacts tool ${name} has no run of record`);
			}
		},
	}));
}

/**
 * pdf_render: compose the document (text and markdown natively; rich
 * layouts through the one provisioned engine's print-to-PDF path) and
 * land it as a viewable, downloadable, quota-accounted workspace file. A
 * rendering failure throws the earned error and lands nothing.
 */
async function renderPdf({ pdf, workspace, memberId, session, input }) {
	if (typeof input.content !== "string" || input.content.trim().length === 0) {
		throw Object.assign(
			new Error("The render needs the document's content — an empty document renders no PDF. Hand the full text, markdown, or rich-layout document to pdf_render."),
			{ code: "E_PDF_INPUT" },
		);
	}
	const { bytes, pageCount, via } = await pdf.compose({ content: input.content, format: input.format });
	const path = await landingPath(workspace, memberId, input.filename, { ext: "pdf" });
	const row = await workspace.write(memberId, { path, content: bytes, via: "agent-tool", session });
	return {
		rendered: true,
		...row,
		pageCount: pageCount ?? null,
		via,
		mime: "application/pdf",
		note: `The PDF landed in the workspace at ${row.path}${pageCount != null ? ` (${pageCount} page${pageCount === 1 ? "" : "s"}, ${via === "engine" ? "rich-layout render through the engine" : "rendered natively in-process"})` : ""}. Put it in front of the member with workspace_deliver.`,
	};
}

/**
 * image_generate: the V1 shapes (local generation through the inference
 * machinery, or the model's own file output) produce a real image file in
 * the workspace; a hub with no image-capable model answers honestly — the
 * result carries the plain reason and NOTHING is fabricated or landed.
 */
async function generateImage({ images, workspace, memberId, session, input }) {
	const result = await images.generate({ memberId, prompt: input.prompt, sessionId: session });
	if (!result.generated) return result;
	const magic = imageOf(result.bytes);
	const path = await landingPath(workspace, memberId, input.filename, { ext: magic.ext });
	const row = await workspace.write(memberId, { path, content: result.bytes, via: "agent-tool", session });
	return {
		generated: true,
		...row,
		mime: magic.mime,
		model: result.modelId,
		shape: result.via,
		note: `The image landed in the workspace at ${row.path}. Put it in front of the member with workspace_deliver.`,
	};
}

/**
 * The landing path of record: the member's file name of record (the base
 * segment only — the jail's containment still applies), the artifact's
 * extension enforced, and a collision suffixed rather than overwritten
 * (the intake rule: a member's existing file never clobbers silently).
 * The jail resolves the final path (a refused name rides the jail's own
 * plain-language refusal).
 */
async function landingPath(workspace, memberId, desired, { ext }) {
	const base = sanitizeBase(desired) || defaultBase(ext);
	const withExt = base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
	let candidate = withExt;
	for (let attempt = 0; attempt < 50; attempt++) {
		try {
			await workspace.stat(memberId, candidate);
		} catch {
			return candidate; // absent (or the jail refused a malicious name — its refusal rides)
		}
		candidate = suffixVariant(withExt, attempt + 2);
	}
	throw Object.assign(new Error("Every candidate name for this artifact is already taken in the workspace — give the artifact a distinct name."), { code: "E_PDF_INPUT" });
}

function sanitizeBase(desired) {
	if (typeof desired !== "string") return "";
	const segment = desired.trim().split(/[\\/]/).pop() ?? "";
	return [...segment].filter((ch) => ch.charCodeAt(0) >= 32).join("").trim();
}

function defaultBase(ext) {
	const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "");
	return ext === "pdf" ? `document-${stamp}` : `image-${stamp}`;
}

function suffixVariant(withExt, n) {
	const dot = withExt.lastIndexOf(".");
	if (dot <= 0) return `${withExt} (${n})`;
	return `${withExt.slice(0, dot)} (${n})${withExt.slice(dot)}`;
}
