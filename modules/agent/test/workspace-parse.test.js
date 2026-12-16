// PORCH-190: the workspace parse seam (hub-side implementation; the parser packages ride the runtime package's provisioned closure) — structured content only, resource
// ceilings enforced, NO code execution anywhere in the intake path (source
// pin), and plain-language refusals on unsupported/oversized material.

import { test } from "node:test";
import assert from "node:assert/strict";

import * as XLSX from "xlsx";
import {
	parseWorkspaceFile,
	parseCsv,
	formatOf,
	WorkspaceParseError,
	WORKSPACE_FILE_LIMIT_BYTES,
	PARSE_OUTPUT_LIMIT_BYTES,
} from "../src/services/workspace-parse.js";

function xlsxBuffer(rows) {
	const sheet = XLSX.utils.aoa_to_sheet(rows);
	const book = XLSX.utils.book_new();
	XLSX.utils.book_append_sheet(book, sheet, "Packing");
	return XLSX.write(book, { type: "buffer", bookType: "xlsx" });
}

/** A minimal real PDF of record (one page, one text run) with a correct /Length. */
function pdfBuffer(text) {
	const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
	const page = `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj
4 0 obj << /Length ${stream.length} >> stream
${stream}
endstream endobj
trailer << /Root 1 0 R >>`;
	return Buffer.from(`%PDF-1.4\n${page}\n%%EOF`);
}

const rejects = (promise, code, extra = null) =>
	assert.rejects(promise, (error) => {
		if (error.code !== code) return false;
		if (extra && !extra.test(error.message)) return false;
		return true;
	});

test("text parses to plain bounded text; CSV parses into structured rows", async () => {
	const text = await parseWorkspaceFile({ fileName: "notes.txt", bytes: Buffer.from("two swimsuits\nsunscreen") });
	assert.equal(text.format, "text");
	assert.equal(text.text, "two swimsuits\nsunscreen");

	const rows = await parseWorkspaceFile({ fileName: "todo.csv", bytes: Buffer.from('item,packed\n"towel, big",yes\nswimsuit,""') });
	assert.equal(rows.format, "csv");
	assert.deepEqual(rows.rows, [
		["item", "packed"],
		["towel, big", "yes"],
		["swimsuit", ""],
	]);
	assert.equal(parseCsv('a,"b""c"').flat().join("|"), 'a|b"c');
});

test("spreadsheets parse into named sheets and bounded rows", async () => {
	const parsed = await parseWorkspaceFile({ fileName: "packing.xlsx", bytes: xlsxBuffer([["item", "qty"], ["swimsuit", 2], ["sunscreen", 1]]) });
	assert.equal(parsed.format, "spreadsheet");
	assert.deepEqual(parsed.sheetNames, ["Packing"]);
	const rows = parsed.sheets[0].rows;
	assert.equal(rows.length, 3);
	assert.equal(rows[1][0], "swimsuit");
});

test("PDFs parse to readable text — content extraction, never a screenshot readout", async () => {
	const parsed = await parseWorkspaceFile({ fileName: "list.pdf", bytes: pdfBuffer("Packing list two swimsuits") });
	assert.equal(parsed.format, "pdf");
	assert.equal(parsed.pages, 1);
	assert.match(parsed.text, /Packing list two swimsuits/);
});

test("an oversized file refuses with plain language naming the limit — nothing truncates", async () => {
	const bytes = Buffer.alloc(WORKSPACE_FILE_LIMIT_BYTES + 1, 0x61);
	await rejects(
		parseWorkspaceFile({ fileName: "huge.csv", bytes }),
		"E_WORKSPACE_FILE_TOO_LARGE",
		/file limit/,
	);
});

test("unsupported formats refuse plainly and binary content never parses as text", async () => {
	await rejects(parseWorkspaceFile({ fileName: "notes.exe", mime: "application/octet-stream", bytes: Buffer.from("MZ stub") }), "E_PARSE_UNSUPPORTED");
	await rejects(parseWorkspaceFile({ fileName: "photo.bin", bytes: Buffer.from([0x00, 0x01, 0x02]) }), "E_PARSE_UNSUPPORTED");
	// PORCH-218: the member's media formats are handled kinds now — a .zip
	// answer is the archive kind (its bounded manifest), never a refusal.
	assert.equal(formatOf("archive.zip", "application/zip"), "archive");
});

test("file materials parse honestly — a text payload named .xlsx reads as the sheet its bytes truly carry; a non-PDF-bytes .pdf refuses", async () => {
	const parsed = await parseWorkspaceFile({ fileName: "notes.xlsx", bytes: Buffer.from("item,qty\nswimsuit,2") });
	assert.equal(parsed.sheets[0].rows[1][0], "swimsuit", "the parse reflects the real bytes, never invented rows");
	await rejects(parseWorkspaceFile({ fileName: "fake.pdf", bytes: Buffer.from("PK some zip wearing a pdf name") }), "E_PARSE_UNSUPPORTED");
});

test("the parse output ceiling holds: an oversized CSV payload shrinks bounded with an honest truncation marker", async () => {
	const wide = Buffer.from(`a,b\n${"x".repeat(PARSE_OUTPUT_LIMIT_BYTES + 1024)},y\n`);
	const parsed = await parseWorkspaceFile({ fileName: "wide.csv", bytes: wide });
	assert.equal(parsed.truncated, true);
	assert.ok(JSON.stringify(parsed).length <= PARSE_OUTPUT_LIMIT_BYTES * 1.1, "the bounded parse stays near the ceiling");
});

test("WorkspaceParseError carries typed codes for the transport's HTTP mapping", () => {
	const error = new WorkspaceParseError("E_PARSE_LIMIT", "too much");
	assert.equal(error.code, "E_PARSE_LIMIT");
});

// ═════════════════ PORCH-218: the wide formats ═════════════════

test("PORCH-218 the media format gate answers real member file kinds — extension and mime classes alike", () => {
	assert.equal(formatOf("sunset.png"), "image");
	assert.equal(formatOf("sunset.JPG"), "image");
	assert.equal(formatOf("clip.mp4"), "video");
	assert.equal(formatOf("voice-memo.m4a"), "audio");
	assert.equal(formatOf("field-recording.flac", "audio/flac"), "audio");
	assert.equal(formatOf("mystery.mp4", "video/mp4"), "video");
	assert.equal(formatOf("no-extension", "image/webp"), "image");
	assert.equal(formatOf("docs.zip"), "archive");
	assert.equal(formatOf("docs.zip", "application/x-zip-compressed"), "archive");
	// A truly unhandled format still refuses (the gate's lawful floor).
	assert.equal(formatOf("installer.exe"), null);
	assert.equal(formatOf("notes.bin"), null);
});

test("PORCH-218 media files parse to their kind descriptor — landing content, never a text parse, never a refusal", async () => {
	const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
	const image = await parseWorkspaceFile({ fileName: "sunset.png", mime: "image/png", bytes: tinyPng });
	assert.equal(image.format, "image");
	assert.equal(image.kind, "image");
	assert.equal(image.size, tinyPng.byteLength);
	const video = await parseWorkspaceFile({ fileName: "clip.mp4", mime: "video/mp4", bytes: Buffer.from("ftypmoov-ish bytes") });
	assert.deepEqual([video.format, video.kind], ["video", "video"]);
	const audio = await parseWorkspaceFile({ fileName: "voice-memo.mp3", mime: "audio/mpeg", bytes: Buffer.from([0xff, 0xfb, 0x90, 0x00]) });
	assert.deepEqual([audio.format, audio.kind], ["audio", "audio"]);
});

test("PORCH-218 a .zip archive parses to its bounded entry manifest — names and sizes, nothing extracted", async () => {
	const AdmZip = (await import("adm-zip")).default;
	const zip = new AdmZip();
	zip.addFile("receipts/cafe.csv", Buffer.from("item,total\nlatte,4.50"));
	zip.addFile("receipts/brunch.csv", Buffer.from("item,total\nomelette,12"));
	zip.addFile("empty-folder/", Buffer.alloc(0));
	const bytes = zip.toBuffer();
	const parsed = await parseWorkspaceFile({ fileName: "receipts.zip", mime: "application/zip", bytes });
	assert.equal(parsed.format, "archive");
	assert.equal(parsed.kind, "archive");
	assert.equal(parsed.entryCount, 3);
	assert.ok(parsed.entries.some((entry) => entry.name === "receipts/cafe.csv" && entry.size > 10));
	assert.ok(!JSON.stringify(parsed).includes("latte,4.50"), "the manifest carries names and sizes, never the entries' contents");
	// Bounded: a manifest over the entry limit truncates with its honest marker.
	const big = new AdmZip();
	for (let i = 0; i < 130; i++) big.addFile(`file-${i}.txt`, Buffer.from("x"));
	const bigParsed = await parseWorkspaceFile({ fileName: "big.zip", mime: "application/zip", bytes: big.toBuffer() });
	assert.equal(bigParsed.truncated, true);
	// Bytes that are not a zip at all refuse plainly — never a fake manifest.
	await rejects(parseWorkspaceFile({ fileName: "junk.zip", bytes: Buffer.from("this is not a zip") }), "E_PARSE_UNSUPPORTED");
});
