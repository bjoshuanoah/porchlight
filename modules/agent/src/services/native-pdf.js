// native-pdf.js — the native PDF composition of record (PORCH-192,
// PORCH-I-013 pair 4). TEXT and MARKDOWN render NATIVELY (in-process, no
// engine); rich layouts ride the provisioned headless renderer's
// print-to-PDF path (see pdf-composition.service.js). The writer emits a
// real PDF 1.4 document — standard-14 Helvetica/Courier fonts, WinAnsi
// text, letter pages, word-wrapped — with no third-party dependency and
// no execution of the content's bytes: composition is typesetting only.
//
// The markdown projection is deliberately honest structure: headings,
// paragraphs, bullet and numbered lists, code blocks, and horizontal
// rules render with their hierarchy (inline emphasis markers strip to
// their text; the emphasis carries in the structure — bold headings,
// monospace code). Exotic markdown (tables, footnotes, images) renders
// as its literal lines — never a fabricated layout, never a silent drop.

/** The page geometry of record: US Letter, 54pt margins. */
const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 54;
const CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN;
const LEADING_RATIO = 1.25;

const FONTS = Object.freeze({
	regular: { ref: "F1", base: "Helvetica", width: 0.52 },
	bold: { ref: "F2", base: "Helvetica-Bold", width: 0.56 },
	mono: { ref: "F3", base: "Courier", width: 0.6 },
});

/** The text styles of record per markdown block kind. */
const STYLES = Object.freeze({
	paragraph: { size: 11, font: "regular" },
	h1: { size: 18, font: "bold", before: 16 },
	h2: { size: 15, font: "bold", before: 13 },
	h3: { size: 13, font: "bold", before: 10 },
	h4: { size: 11, font: "bold", before: 8 },
	code: { size: 10, font: "mono", before: 4 },
});

/**
 * The markdown (or plain text) block projection of record.
 * @param {string} source
 * @param {{ textOnly?: boolean }} [options] plain text skips markdown syntax
 * @returns {Array<object>} blocks: paragraph | heading{level} | list{ordered,items} | code | rule
 */
export function markdownToBlocks(source, { textOnly = false } = {}) {
	const rows = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
	const blocks = [];
	if (textOnly) {
		for (const row of rows) {
			if (row.trim().length > 0) blocks.push({ kind: "paragraph", text: row.trim() });
		}
		return blocks;
	}
	let paragraph = [];
	let list = null; // { ordered, items }
	let fence = null; // pending code row strings
	const flushParagraph = () => {
		if (paragraph.length > 0) {
			blocks.push({ kind: "paragraph", text: paragraph.join(" ").trim() });
			paragraph = [];
		}
	};
	const flushList = () => {
		if (list && list.items.length > 0) blocks.push({ kind: "list", ordered: list.ordered, items: list.items });
		list = null;
	};
	const pushHeading = (level, text) => blocks.push({ kind: "heading", level, text: inlineOf(text) });
	for (const row of rows) {
		const line = row.replace(/\t/g, "    ");
		if (fence) {
			if (/^```$/.test(line.trim())) {
				if (fence.length > 0) blocks.push({ kind: "code", text: fence.join("\n") });
				fence = null;
			} else fence.push(line);
			continue;
		}
		if (/^\s*```/.test(line)) {
			flushParagraph();
			flushList();
			fence = [];
			continue;
		}
		if (line.trim().length === 0) {
			flushParagraph();
			flushList();
			continue;
		}
		const heading = /^(#{1,6})\s+(.*)$/.exec(line);
		if (heading) {
			flushParagraph();
			flushList();
			pushHeading(Math.min(heading[1].length, 4), heading[2]);
			continue;
		}
		if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
			flushParagraph();
			flushList();
			blocks.push({ kind: "rule" });
			continue;
		}
		const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
		if (bullet) {
			flushParagraph();
			if (!list || list.ordered) {
				flushList();
				list = { ordered: false, items: [] };
			}
			list.items.push(inlineOf(bullet[1]));
			continue;
		}
		const ordered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
		if (ordered) {
			flushParagraph();
			if (!list || !list.ordered) {
				flushList();
				list = { ordered: true, items: [] };
			}
			list.items.push(inlineOf(ordered[2]));
			continue;
		}
		if (list) {
			// A wrapped list row continues its item.
			list.items[list.items.length - 1] += ` ${inlineOf(line.trim())}`;
			continue;
		}
		paragraph.push(inlineOf(line.trim()));
	}
	flushParagraph();
	flushList();
	if (fence && fence.length > 0) blocks.push({ kind: "code", text: fence.join("\n") });
	return blocks;
}

/** Inline markdown projection: emphasis and code markers strip to their text. */
function inlineOf(text) {
	return String(text)
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1")
		.replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?![*\w])/g, "$1$2")
		.replace(/(^|[^_\w])_([^_\s][^_]*)_(?![_\w])/g, "$1$2")
		.replace(/`([^`]+)`/g, "$1")
		.trim();
}

/**
 * The PDF of record.
 * @param {Array<object>} blocks the typeset block sequence
 * @returns {{ bytes: Buffer, pageCount: number }}
 */
export function composeNativePdf(blocks) {
	const lines = typeset(blocks);
	if (lines.length === 0) lines.push({ kind: "text", font: "regular", size: STYLES.paragraph.size, text: "", before: 0 });

	const pages = [];
	let current = [];
	let y = PAGE_HEIGHT - MARGIN;
	for (const line of lines) {
		const advance = line.size * LEADING_RATIO;
		if (y - line.before - advance < MARGIN && current.length > 0) {
			pages.push(current);
			current = [];
			y = PAGE_HEIGHT - MARGIN;
		}
		y -= line.before;
		if (line.kind === "rule") {
			current.push({ kind: "rule", y: y - line.size });
			y -= line.size;
			continue;
		}
		current.push({ kind: "text", font: line.font, size: line.size, text: line.text, y });
		y -= advance;
	}
	if (current.length > 0) pages.push(current);

	// Object layout of record: 1 catalog, 2 pages tree, 3-5 the three
	// standard fonts, then page/content pairs.
	const FONT_START = 3;
	const PAGE_START = FONT_START + Object.keys(FONTS).length;
	const pageCount = pages.length;
	const fontBody = (font) => `<< /Type /Font /Subtype /Type1 /BaseFont /${font.base} /Encoding /WinAnsiEncoding >>`;
	const fontNumbers = Object.fromEntries(Object.values(FONTS).map((font, index) => [font.ref, FONT_START + index]));
	const fontResource = Object.values(FONTS).map((font) => `/${font.ref} ${fontNumbers[font.ref]} 0 R`).join(" ");

	const objects = [{ number: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" }];
	objects.push({
		number: 2,
		body: `<< /Type /Pages /Kids [${pages.map((_, index) => `${PAGE_START + index * 2} 0 R`).join(" ")}] /Count ${pageCount} >>`,
	});
	Object.values(FONTS).forEach((font, index) => objects.push({ number: FONT_START + index, body: fontBody(font) }));
	pages.forEach((pageLines, index) => {
		objects.push({
			number: PAGE_START + index * 2,
			body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${PAGE_START + index * 2 + 1} 0 R /Resources << /Font << ${fontResource} >> >> >>`,
		});
		const stream = textStreamOf(pageLines, fontNumbers);
		objects.push({
			number: PAGE_START + index * 2 + 1,
			body: `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
		});
	});

	// The byte assembly of record: header, bodies with running offsets, xref,
	// trailer — offsets are computed over the exact latin-1 bytes emitted.
	let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
	const offsets = [];
	for (const object of objects) {
		offsets.push(Buffer.byteLength(pdf, "latin1"));
		pdf += `${object.number} 0 obj\n${object.body}\nendobj\n`;
	}
	const xrefAt = Buffer.byteLength(pdf, "latin1");
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const at of offsets) pdf += `${String(at).padStart(10, "0")} 00000 n \n`;
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
	return { bytes: Buffer.from(pdf, "latin1"), pageCount };
}

/** One PDF text operator stream per page (the draw order of record). */
function textStreamOf(pageLines, fontNumbers) {
	const operators = [];
	let currentFont = null;
	let currentSize = null;
	for (const line of pageLines) {
		if (line.kind === "rule") {
			operators.push(`0.6 w\n${MARGIN} ${line.y.toFixed(2)} m ${PAGE_WIDTH - MARGIN} ${line.y.toFixed(2)} l S`);
			continue;
		}
		const fontNumber = fontNumbers[FONTS[line.font].ref];
		if (fontNumber !== currentFont || line.size !== currentSize) {
			operators.push(`/F${fontNumber - 3 + 1} ${line.size} Tf`);
			currentFont = fontNumber;
			currentSize = line.size;
		}
		operators.push(`BT 1 0 0 1 ${MARGIN} ${line.y.toFixed(2)} Tm (${escapeLine(line.text)}) Tj ET`);
	}
	return operators.join("\n");
}

/** WinAnsi projection: latin-1 safe, PDF string escaped (non-latin1 is a '?'). */
function escapeLine(text) {
	return String(text)
		.replace(/\u2022/g, "-")
		.replace(/[^\x20-\x7E\xA0-\xFF]/g, "?")
		.replace(/\\/g, "\\\\")
		.replace(/\(/g, "\\(")
		.replace(/\)/g, "\\)");
}

/** The layout projection of record: blocks → positioned lines. */
function typeset(blocks) {
	const lines = [];
	const push = (text, styleKind, extra = {}) => {
		const style = STYLES[styleKind] ?? STYLES.paragraph;
		for (const segment of wrap(text, CONTENT_WIDTH, FONTS[style.font].width * style.size)) {
			if (lines.length === 0 && segment.trim().length === 0) continue; // a lead space never renders
			lines.push({ kind: "text", font: style.font, size: style.size, text: segment, before: extra.before ?? 0 });
			extra.before = 0; // the block's before-gap rides only its first line
		}
	};
	for (const block of blocks) {
		if (block.kind === "rule") {
			lines.push({ kind: "rule", size: 14, before: 8 });
			continue;
		}
		if (block.kind === "code") {
			for (const row of String(block.text).split("\n")) push(row, "code", { before: 4 });
			continue;
		}
		if (block.kind === "heading") {
			push(block.text, `h${block.level}`, { before: STYLES[`h${block.level}`].before });
			continue;
		}
		if (block.kind === "list") {
			block.items.forEach((item, index) =>
				push(`${block.ordered ? `${index + 1}.` : "-"} ${item}`, "paragraph", { before: index === 0 ? 2 : 0 }),
			);
			continue;
		}
		push(block.text, "paragraph", { before: 4 });
	}
	return lines;
}

/** Greedy word wrap: words never split; a long word rides alone. */
function wrap(text, maxWidth, charWidth) {
	const out = [];
	let line = "";
	for (const word of String(text ?? "").split(/\s+/).filter((word) => word.length > 0)) {
		const candidate = line.length === 0 ? word : `${line} ${word}`;
		if (candidate.length * charWidth <= maxWidth || line.length === 0) line = candidate;
		else {
			out.push(line);
			line = word;
		}
	}
	if (line.length > 0) out.push(line);
	return out.length > 0 ? out : [""];
}
