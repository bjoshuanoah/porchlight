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
	assert.equal(formatOf("archive.zip", "application/zip"), null);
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
