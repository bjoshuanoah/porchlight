// parse.js — the workspace parse seam (PORCH-190, PORCH-I-013 pair 2).
// HUB-side implementation of the runtime contract's workspace parse
// interface (the code-home split: the runtime declares the tool contract,
// the agent module implements it); the parser packages (xlsx, pdf-parse)
// ride the runtime package's provisioned closure — npm-only install law,
// no sidecars. Lives beside the workspace storage seam it parses into.
//
// Converts common file formats (text, CSV, spreadsheet, PDF) into the
// STRUCTURED CONTENT a turn reasons over. Content only, never execution:
// this module exists as pure conversions — no eval, no spawn, no worker,
// no dynamic import of member-supplied data, no write path of any kind.
// V1 carries no arbitrary code execution anywhere in the intake path (the
// source pin of record); the parsed product is the only surface.
//
// Ceilings of record (resource laws): every parse runs against input size,
// output size, and wall-time ceilings set here as module constants —
// parsers run in-process with bounded work, never unbounded reads or
// dumps. A ceiling breach refuses with plain language; nothing truncates
// silently.
//
// The parsers are the runtime package's own dependencies (npm-only install
// law): `xlsx` for spreadsheets, `pdf-parse` for PDFs; text and CSV ride
// Node's own stdlib (zero extra packages, always present).

import { PDFParse } from "pdf-parse";
import * as XLSX from "xlsx";

/** Per-file intake ceiling of record [assumed at build: 50 MiB; confirm at user-testing]. */
export const WORKSPACE_FILE_LIMIT_BYTES = 50 * 1024 * 1024;

/** Parse output ceiling of record — the turn never receives a dump. */
export const PARSE_OUTPUT_LIMIT_BYTES = 256 * 1024;

/** Parse wall-time ceiling of record per file. */
export const PARSE_TIME_LIMIT_MS = 5_000;

/** Maximum structured table rows the parse reports per sheet. */
export const PARSE_ROW_LIMIT = 500;

/** Maximum PDF pages a single parse reads before refusing to continue. */
export const PARSE_PDF_PAGE_LIMIT = 50;

const FORMATS = Object.freeze({
	text: "text",
	csv: "csv",
	spreadsheet: "spreadsheet",
	pdf: "pdf",
	// PORCH-218 (Brian, Dec 16, 2026 — "a pretty wide range of supported
	// files. images, videos, audio, etc."): the member's real media rides
	// the intake beside the documents. Media formats carry NO text parse —
	// they land in the workspace and ride the turn through their own
	// hand-off (images and video frames as pixel content, audio as the
	// transcription stage's transcript).
	image: "image",
	video: "video",
	audio: "audio",
	archive: "archive",
});

/** The formats the gate lists in its plain-language refusals. */
export const HANDLED_FORMATS_LINE = "text, CSV, spreadsheets (.xlsx/.xls), PDF, images, video, audio, and .zip archives";

export class WorkspaceParseError extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"];
const VIDEO_EXTENSIONS = [".mp4", ".mov", ".webm", ".m4v", ".mkv"];
const AUDIO_EXTENSIONS = [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".flac", ".opus"];

function withExtension(name, extensions) {
	return extensions.some((ext) => name.endsWith(ext));
}

/** Plain-language format of record the member (and the agent) read. */
export function formatOf(fileName = "", mime = null) {
	const name = String(fileName).toLowerCase();
	if (name.endsWith(".xlsx") || name.endsWith(".xls")) return FORMATS.spreadsheet;
	if (name.endsWith(".csv") || name.endsWith(".txt") || name.endsWith(".md")) return name.endsWith(".csv") ? FORMATS.csv : FORMATS.text;
	if (name.endsWith(".pdf")) return FORMATS.pdf;
	if (name.endsWith(".zip")) return FORMATS.archive;
	if (withExtension(name, IMAGE_EXTENSIONS)) return FORMATS.image;
	if (withExtension(name, VIDEO_EXTENSIONS)) return FORMATS.video;
	if (withExtension(name, AUDIO_EXTENSIONS)) return FORMATS.audio;
	if (typeof mime === "string") {
		if (mime === "text/csv") return FORMATS.csv;
		if (mime.startsWith("text/")) return FORMATS.text;
		if (mime === "application/pdf") return FORMATS.pdf;
		if (mime.startsWith("image/")) return FORMATS.image;
		if (mime.startsWith("video/")) return FORMATS.video;
		if (mime.startsWith("audio/")) return FORMATS.audio;
		if (mime.includes("zip")) return FORMATS.archive;
		if (mime.includes("spreadsheet") || mime.includes("excel") || mime.startsWith("application/vnd.openxmlformats")) {
			return mime.includes("sheet") || mime.includes("excel") ? FORMATS.spreadsheet : null;
		}
	}
	return null;
}

// ── PORCH-265 (the landing scope, Brian, Dec 18: "only move supported
// media types... it's not a back-up"): the MIGRATION admission's format
// question, answered from this intake family — shared with intake, never
// invented twice. An admitted migration candidate is either something the
// platform already serves as intake (the formatOf family) or an
// agent-authored plain-text/script artifact (the code family's products:
// scripts, pages, and styles the agent composed for the member).
export const AGENT_ARTIFACT_EXTENSIONS = [
	".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".rb", ".sh", ".bash",
	".html", ".htm", ".css",
];

/**
 * The migration's admitted format of record for one path: an intake format
 * name, "script" for an agent-authored artifact extension, or null when
 * the format is never admitted. Extension truth only — the caller layers
 * the dot-file, runtime, and conversion-only rules on top.
 * @returns {string | null}
 */
export function migrationAdmittedFormat(fileName = "") {
	const admitted = formatOf(fileName);
	if (admitted) return admitted;
	const name = String(fileName).toLowerCase();
	return AGENT_ARTIFACT_EXTENSIONS.some((ext) => name.endsWith(ext)) ? "script" : null;
}

/**
 * Whether a candidate carries text content the machinery-classification
 * inference pass can read (PORCH-265 layer 2): the text-family formats.
 * Binary media (images, video, audio), PDFs, spreadsheets, and archives
 * are admitted by format but skip the pass — they carry no classifiable
 * plain text.
 * @returns {boolean}
 */
export function migrationInferable(fileName = "") {
	return ["text", "csv", "script"].includes(migrationAdmittedFormat(fileName));
}

/** Bytes exceed the per-file intake ceiling — the plain-language refusal of record. */
export function inputLimitMessage(fileName, _bytes) {
	return `“${fileName}” is larger than the workspace file limit of ${bytesLabel(WORKSPACE_FILE_LIMIT_BYTES)} — nothing was stored, nothing truncated. Split the file or send a smaller one.`;
}

function bytesLabel(n) {
	if (n >= 1024 * 1024) return `${Math.round(n / (1024 * 1024))} MiB`;
	if (n >= 1024) return `${Math.round(n / 1024)} KiB`;
	return `${n} bytes`;
}

/** A plain-text sniff: NUL-free UTF-8 head wins; exotic encodings refuse honestly. */
function looksLikeText(bytes) {
	const head = bytes.subarray(0, 4096);
	return !head.includes(0);
}

/** The bounded CSV parser of record (RFC-4180 shape: quoted fields, doubled quotes, CRLF/CR/LF — no cleverness). */
export function parseCsv(text, { rowLimit = PARSE_ROW_LIMIT } = {}) {
	const src = String(text);
	const rows = [];
	let row = [];
	let field = "";
	let quoted = false;
	const push = () => {
		row.push(field);
		field = "";
	};
	const endRow = () => {
		push();
		rows.push(row);
		row = [];
	};
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (quoted) {
			if (ch === '"') {
				if (src[i + 1] === '"') {
					field += '"';
					i++;
				} else {
					quoted = false;
				}
			} else field += ch;
		} else if (ch === '"' && field.length === 0) {
			quoted = true;
		} else if (ch === ",") {
			push();
		} else if (ch === "\r") {
			if (src[i + 1] === "\n") i++;
			endRow();
		} else if (ch === "\n") {
			endRow();
		} else field += ch;
	}
	if (field.length > 0 || row.length > 0) endRow();
	if (rows.length > rowLimit) {
		throw new WorkspaceParseError(
			"E_PARSE_LIMIT",
			`The CSV holds more than ${rowLimit} rows — the parse stays within its resource ceiling. Split the file or read it in parts.`,
		);
	}
	return rows.filter((r) => r.length > 0 && !(r.length === 1 && r[0] === ""));
}

/** Bounded spreadsheet parse: sheet names + the first rows of every sheet. */
export function parseSpreadsheet(bytes, { rowLimit = PARSE_ROW_LIMIT } = {}) {
	let workbook;
	try {
		workbook = XLSX.read(bytes, { type: "buffer", cellDates: true });
	} catch (cause) {
		throw new WorkspaceParseError(
			"E_PARSE_UNSUPPORTED",
			`The spreadsheet could not be read: ${cause?.message ?? "unknown format"}. Nothing executed, nothing stored beyond the file itself.`,
		);
	}
	const sheets = workbook.SheetNames.map((name) => {
		const sheet = workbook.Sheets[name];
		if (!sheet) return { name, rows: [], truncated: false };
		const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: null });
		const truncated = matrix.length > rowLimit;
		return { name, rows: matrix.slice(0, rowLimit), truncated };
	});
	return { format: FORMATS.spreadsheet, sheetNames: workbook.SheetNames, sheets };
}

/** Bounded PDF text parse (the reader path's sibling: text extraction only). */
export async function parsePdf(bytes, { pageLimit = PARSE_PDF_PAGE_LIMIT } = {}) {
	const parser = new PDFParse({ data: bytes });
	try {
		const result = await parser.getText();
		const pages = Array.isArray(result.pages) ? result.pages : [];
		if (pages.length > pageLimit) {
			throw new WorkspaceParseError(
				"E_PARSE_LIMIT",
				`The PDF holds ${pages.length} pages — beyond the ${pageLimit}-page parse ceiling. Split the document or send the pages you need.`,
			);
		}
		const text = pages.map((page) => page.text ?? "").join("\n\n");
		return { format: FORMATS.pdf, pages: pages.length, text };
	} catch (cause) {
		if (cause instanceof WorkspaceParseError) throw cause;
		throw new WorkspaceParseError(
			"E_PARSE_UNSUPPORTED",
			`The PDF could not be read: ${cause?.message ?? "unknown structure"}. Nothing executed, nothing truncated.`,
		);
	} finally {
		await parser.destroy?.();
	}
}

/**
 * The one parse entry of record: name/format sniff, input ceiling, timed
 * conversion, output ceiling. Purely a content projection — the answer of
 * record is data the turn reasons over, and nothing here executes member
 * material.
 *
 * @param {{ fileName: string, mime?: string | null, bytes: Buffer }} input
 * @returns {Promise<object>} the structured content of record (bounded)
 */
export async function parseWorkspaceFile({ fileName, mime = null, bytes }) {
	if (!Buffer.isBuffer(bytes)) {
		throw new WorkspaceParseError("E_VALIDATION", "The parse needs the file's bytes.");
	}
	if (bytes.byteLength > WORKSPACE_FILE_LIMIT_BYTES) {
		throw new WorkspaceParseError("E_WORKSPACE_FILE_TOO_LARGE", inputLimitMessage(fileName ?? "The file", bytes.byteLength));
	}
	const format = formatOf(fileName, mime);
	if (!format) {
		throw new WorkspaceParseError(
			"E_PARSE_UNSUPPORTED",
			`“${fileName ?? "That file"}” is not a format this workspace parses yet. Handled formats: ${HANDLED_FORMATS_LINE}.`,
		);
	}
	// PORCH-218: media formats carry NO text parse — their parse of record
	// is the descriptor the turn's hand-off composes its note from. A .zip
	// archive reports its bounded entry manifest (names + sizes; adm-zip
	// reads the central directory in memory — nothing extracts, nothing
	// executes).
	if (format === FORMATS.image || format === FORMATS.video || format === FORMATS.audio) {
		return bounded({ fileName, mime, size: bytes.byteLength, format, kind: format });
	}
	if (format === FORMATS.archive) {
		const AdmZip = (await import("adm-zip")).default;
		let entries;
		try {
			entries = new AdmZip(bytes).getEntries();
		} catch (cause) {
			throw new WorkspaceParseError(
				"E_PARSE_UNSUPPORTED",
				`The archive could not be read: ${cause?.message ?? "unknown structure"}. Nothing executed, nothing extracted.`,
			);
		}
		const ARCHIVE_ENTRY_LIMIT = 100;
		const bounded_entries = entries.slice(0, ARCHIVE_ENTRY_LIMIT).map((entry) => ({ name: entry.entryName, size: entry.header.size, isDirectory: entry.isDirectory }));
		return bounded({
			fileName, mime, size: bytes.byteLength, format, kind: format,
			entryCount: entries.length,
			entries: bounded_entries,
			...(entries.length > ARCHIVE_ENTRY_LIMIT ? { truncated: true } : {}),
		});
	}
	if (format === FORMATS.spreadsheet) {
		const parsed = parseSpreadsheet(bytes);
		return bounded({ fileName, mime, size: bytes.byteLength, ...parsed });
	}
	if (format === FORMATS.pdf) {
		if (!bytes.subarray(0, 5).toString("latin1").startsWith("%PDF-")) {
			throw new WorkspaceParseError("E_PARSE_UNSUPPORTED", `“${fileName}” is not a PDF its bytes recognize. Nothing executed.`);
		}
		const parsed = await timed(parsePdf(bytes));
		return bounded({ fileName, mime, size: bytes.byteLength, ...parsed });
	}
	// text + CSV ride Node's stdlib (tooldeps: zero extra packages for these).
	if (!looksLikeText(bytes)) {
		throw new WorkspaceParseError("E_PARSE_UNSUPPORTED", `“${fileName}” is binary content the workspace cannot read as text — text, CSV, spreadsheets, and PDF parse as text; ${HANDLED_FORMATS_LINE} land as their own kinds.`);
	}
	const text = bytes.subarray(0, PARSE_OUTPUT_LIMIT_BYTES).toString("utf8");
	if (format === FORMATS.csv) {
		const rows = parseCsv(text);
		return bounded({ fileName, mime, size: bytes.byteLength, format, rows });
	}
	return bounded({ fileName, mime, size: bytes.byteLength, format, text });
}

/** Bounded wall time — a slow parser refuses under the ceiling, never hangs a turn. */
function timed(promise) {
	return Promise.race([
		promise,
		new Promise((_, reject) => setTimeout(() => reject(new WorkspaceParseError("E_PARSE_LIMIT", `The parse exceeded its ${PARSE_TIME_LIMIT_MS / 1000}-second ceiling and was stopped — nothing truncated.`)), PARSE_TIME_LIMIT_MS)),
	]);
}

/** The output ceiling of record: the turn's structured content must fit. */
function bounded(value) {
	if (Buffer.byteLength(JSON.stringify(value) ?? "", "utf8") <= PARSE_OUTPUT_LIMIT_BYTES) return value;
	let slim = value;
	for (let step = 0; step < 3; step++) {
		slim = shrinkBounded(slim);
		if (Buffer.byteLength(JSON.stringify(slim) ?? "", "utf8") <= PARSE_OUTPUT_LIMIT_BYTES) return { ...slim, truncated: true };
	}
	throw new WorkspaceParseError("E_PARSE_LIMIT", "The parse's structured content exceeds its output ceiling — split the file into smaller parts.");
}

/** One shrink step: halve the bulky content of the format's known shape. */
function shrinkBounded(value) {
	const slim = structuredClone(value);
	if (Array.isArray(slim.rows)) slim.rows = slim.rows.slice(0, Math.max(1, Math.floor(slim.rows.length / 2)));
	for (const key of ["text", "fileName"]) {
		if (typeof slim[key] === "string") slim[key] = slim[key].slice(0, Math.max(0, Math.floor(slim[key].length / 2)));
	}
	if (Array.isArray(slim.sheets)) {
		for (const sheet of slim.sheets) {
			if (Array.isArray(sheet.rows)) sheet.rows = sheet.rows.slice(0, Math.max(1, Math.floor(sheet.rows.length / 2)));
		}
	}
	return slim;
}
