// native-pdf.js — the native PDF composition of record (PORCH-192,
// PORCH-I-013 pair 4; fidelity corrective ac-4/ac-5, Brian 12/15). TEXT
// and MARKDOWN render NATIVELY (in-process, no engine); rich layouts ride
// the provisioned headless renderer's print-to-PDF path (see
// pdf-composition.service.js). The writer emits a real PDF 1.4 document —
// standard-14 Helvetica/Courier fonts, WinAnsi text, letter pages, word-
// wrapped — with no third-party dependency and no execution of the
// content's bytes: composition is typesetting only.
//
// The content-class fidelity law (ac-4): the artifact READS as produced.
// Monospace-class blocks (fenced code, markdown's own indented
// preformatted rows, preformatted/ASCII art) ride the dedicated Courier
// face the document carries: every glyph advances identically (Courier's
// fixed 600/1000-em pitch — the uniform per-glyph advance of record),
// leading whitespace is preserved verbatim, each source row is one PDF
// row (never wrapped mid-line), and the block is sized down to fit the
// page width at or above the smallest readable size. Prose renders
// proportionally with wrapping, heading scale, rules, and margins. A
// composition the native path cannot honor at that bar (a monospace row
// that fits no readable size; a malformed shape directive) REFUSES with
// its earned plain-language error before any bytes exist — the degraded
// artifact never lands (ac-5; earned degradation extends earned error).
//
// Minimal vector primitives of record (Brian's scope ruling, 12/15): a
// ```shape fence carries a `canvas <w> <h>` row plus `circle cx cy r`,
// `cross cx cy r`, `line x1 y1 x2 y2`, and `rect x y w h` rows, drawn as
// real PDF vector operators — shape-class asks render as graphics on any
// hub, engine or not. Bear-class content stays engine/image-generation
// class, honestly named.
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

/** The shape canvas's own ceiling: a shape never exceeds one full page of content height. */
const MAX_SHAPE_HEIGHT = PAGE_HEIGHT - 2 * MARGIN;

/** The monospace fidelity constants of record: Courier's fixed pitch (every glyph, spaces included, advances 600/1000 em) and the smallest readable size the fit-the-width scaling may reach. */
const MONO_ADVANCE = 0.6;
const MIN_MONO_SIZE = 6;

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
 * @returns {Array<object>} blocks: paragraph | heading{level} | list{ordered,items} | code | rule | shape{canvas,items}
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
	let fence = null; // { kind: "code" | "shape", rows: [] }
	let indent = null; // pending indented (markdown's own preformatted) code rows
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
	const flushFence = () => {
		if (fence && fence.rows.length > 0) blocks.push(blockOfFence(fence));
		fence = null;
	};
	const flushIndent = () => {
		if (indent && indent.length > 0) {
			while (indent.length > 0 && indent[indent.length - 1].trim().length === 0) indent.pop();
			if (indent.length > 0) blocks.push({ kind: "code", text: indent.join("\n") });
		}
		indent = null;
	};
	const pushHeading = (level, text) => blocks.push({ kind: "heading", level, text: inlineOf(text) });
	for (const row of rows) {
		const line = row.replace(/\t/g, "    ");
		if (fence) {
			if (/^\s*```\s*$/.test(line)) {
				flushFence();
			} else fence.rows.push(line);
			continue;
		}
		const open = /^\s*```(.*)$/.exec(line);
		if (open) {
			flushParagraph();
			flushList();
			flushIndent();
			fence = { kind: /^\s*shape\s*$/i.test(open[1]) ? "shape" : "code", rows: [] };
			continue;
		}
		if (indent) {
			// The preformatted class's continuation rows: indent 4+ and the
			// row rides verbatim (its leading whitespace is the content).
			if (/^ {4,}\S/.test(line)) {
				indent.push(line.slice(4));
				continue;
			}
			flushIndent();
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
		// Markdown's own preformatted class: a 4+-space-indented row outside
		// any fence, list, or paragraph is a monospace-class block; its
		// relative indentation IS the content (the fidelity bar).
		if (/^ {4,}\S/.test(line) && paragraph.length === 0) {
			indent = [line.slice(4)];
			continue;
		}
		paragraph.push(inlineOf(line.trim()));
	}
	flushParagraph();
	flushList();
	flushIndent();
	flushFence();
	return blocks;
}

/** The fence kind → block: code rides verbatim; shape rows parse into the vector block of record (a malformed directive refuses with its earned error — never a silent drop). */
function blockOfFence(fence) {
	if (fence.kind === "shape") return parseShapeBlock(fence.rows);
	return { kind: "code", text: fence.rows.join("\n") };
}

/** The minimal vector-primitive block of record (Brian's 12/15 scope ruling): `canvas <w> <h>`, then `circle cx cy r`, `cross cx cy r`, `line x1 y1 x2 y2`, `rect x y w h` rows. Every primitive draws inside the canvas; anything else refuses plainly. */
function parseShapeBlock(rows) {
	let canvas = null;
	const items = [];
	const fail = (why) => {
		throw Object.assign(
			new Error(
				`The shape composition isn't one the native render can draw: ${why} The shape block composes as a \`canvas <width> <height>\` row followed by \`circle cx cy r\`, \`cross cx cy r\`, \`line x1 y1 x2 y2\`, or \`rect x y w h\` rows that stay inside that canvas.`,
			),
			{ code: "E_PDF_SHAPE" },
		);
	};
	const numbersOf = (row, count, what) => {
		const tokens = row.split(/\s+/).slice(1);
		if (tokens.length !== count || tokens.some((token) => !Number.isFinite(Number(token)))) fail(`${what} must carry ${count} numbers (the row: "${row}")`);
		return tokens.map(Number);
	};
	for (const raw of rows) {
		const row = raw.trim();
		if (row.length === 0) continue;
		if (!canvas) {
			if (!/^canvas\b/i.test(row)) fail(`the block must open with a "canvas <width> <height>" row (found "${row}")`);
			const [width, height] = numbersOf(row, 2, "the canvas row");
			if (width <= 0 || height <= 0) fail("the canvas must be positive in both dimensions");
			canvas = { width, height };
			continue;
		}
		const kind = row.split(/\s+/)[0].toLowerCase();
		if (kind === "circle" || kind === "cross") {
			const [cx, cy, r] = numbersOf(row, 3, `the ${kind} row`);
			items.push({ kind, cx, cy, r });
		} else if (kind === "line") {
			const [x1, y1, x2, y2] = numbersOf(row, 4, "the line row");
			items.push({ kind, x1, y1, x2, y2 });
		} else if (kind === "rect") {
			const [x, y, w, h] = numbersOf(row, 4, "the rect row");
			items.push({ kind, x, y, w, h });
		} else fail(`the row "${row}" starts with "${kind}" — one of canvas, circle, cross, line, rect`);
	}
	if (!canvas) fail('the block never opened with a "canvas <width> <height>" row');
	const insideX = (x) => x >= 0 && x <= canvas.width;
	const insideY = (y) => y >= 0 && y <= canvas.height;
	for (const item of items) {
		if (item.kind === "line") {
			for (const [x, y] of [[item.x1, item.y1], [item.x2, item.y2]]) {
				if (!insideX(x) || !insideY(y)) fail(`a line escapes the canvas (${item.x1} ${item.y1} → ${item.x2} ${item.y2})`);
			}
		} else if (item.kind === "rect") {
			if (item.w <= 0 || item.h <= 0 || !insideX(item.x) || !insideY(item.y) || !insideX(item.x + item.w) || !insideY(item.y + item.h)) {
				fail(`a rect escapes the canvas or isn't positively sized (${item.x} ${item.y} ${item.w} ${item.h})`);
			}
		} else {
			if (item.r <= 0 || !insideX(item.cx - item.r) || !insideX(item.cx + item.r) || !insideY(item.cy - item.r) || !insideY(item.cy + item.r)) {
				fail(`a ${item.kind} escapes the canvas or has no positive radius (${item.cx} ${item.cy} ${item.r})`);
			}
		}
	}
	return { kind: "shape", canvas, items };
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
		const advance = line.kind === "shape" ? line.height : line.size * LEADING_RATIO;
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
		if (line.kind === "shape") {
			current.push({ kind: "shape", items: line.items, canvas: line.canvas, scale: line.scale, top: y });
			y -= advance;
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

/** The vector primitives of record, canvas-space → page-space: circle (four bézier arcs), line, rect, and cross (two perpendicular strokes through the center) — real PDF vector operators, stroked black. */
function shapeStreamOf(entry) {
	const s = entry.scale;
	const px = (x) => (Math.round((MARGIN + x * s) * 100) / 100).toString();
	const py = (y) => (Math.round((entry.top - y * s) * 100) / 100).toString();
	const operators = ["q 0.75 w 0 0 0 RG"];
	for (const item of entry.items) {
		if (item.kind === "line") {
			operators.push(`${px(item.x1)} ${py(item.y1)} m ${px(item.x2)} ${py(item.y2)} l S`);
		} else if (item.kind === "rect") {
			operators.push(`${px(item.x)} ${py(item.y + item.h)} ${(Math.round(item.w * s * 100) / 100).toString()} ${(Math.round(item.h * s * 100) / 100).toString()} re S`);
		} else if (item.kind === "cross") {
			operators.push(`${px(item.cx - item.r)} ${py(item.cy)} m ${px(item.cx + item.r)} ${py(item.cy)} l S`);
			operators.push(`${px(item.cx)} ${py(item.cy - item.r)} m ${px(item.cx)} ${py(item.cy + item.r)} l S`);
		} else {
			const r = item.r * s;
			const cx = Math.round((MARGIN + item.cx * s) * 100) / 100;
			const cy = Math.round((entry.top - item.cy * s) * 100) / 100;
			const k = 0.552284749831 * r;
			const at = (x, y) => `${(Math.round(x * 100) / 100).toString()} ${(Math.round(y * 100) / 100).toString()}`;
			operators.push(
				`${at(cx + r, cy)} m ${at(cx + r, cy + k)} ${at(cx + k, cy + r)} ${at(cx, cy + r)} c ` +
					`${at(cx - k, cy + r)} ${at(cx - r, cy + k)} ${at(cx - r, cy)} c ` +
					`${at(cx - r, cy - k)} ${at(cx - k, cy - r)} ${at(cx, cy - r)} c ` +
					`${at(cx + k, cy - r)} ${at(cx + r, cy - k)} ${at(cx + r, cy)} c S`,
			);
		}
	}
	operators.push("Q");
	return operators.join("\n");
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
		if (line.kind === "shape") {
			operators.push(shapeStreamOf(line));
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
			// The monospace fidelity law (ac-4): each source row is ONE PDF
			// row — never wrapped mid-line, leading whitespace preserved
			// verbatim — on the Courier face the document carries, sized to
			// fit the page width at or above the smallest readable size. A
			// row that fits no readable size refuses here, before any bytes
			// exist: the degraded artifact never lands (ac-5).
			const rows = String(block.text).split("\n");
			const maxLen = rows.reduce((max, row) => Math.max(max, row.length), 0);
			const size = maxLen === 0 ? STYLES.code.size : Math.min(STYLES.code.size, CONTENT_WIDTH / (maxLen * MONO_ADVANCE));
			if (size < MIN_MONO_SIZE) {
				throw Object.assign(
					new Error(
						`The native render can't honor this composition at readable fidelity: a monospace row of ${maxLen} characters can't fit the page width even at the smallest readable size (${MIN_MONO_SIZE}pt). The degraded render would be unreadable, so it refuses — nothing lands. Compose the monospace content shorter, or render this document as a rich layout through the hub's provisioned engine (porchlight setup).`,
					),
					{ code: "E_PDF_FIDELITY" },
				);
			}
			rows.forEach((row, index) => lines.push({ kind: "text", font: "mono", size, text: row, before: index === 0 ? 4 : 0 }));
			continue;
		}
		if (block.kind === "shape") {
			// The vector block rides as one page-area graphic, scaled to fit
			// the content width (and never more than one page tall).
			const scale = Math.min(CONTENT_WIDTH / block.canvas.width, MAX_SHAPE_HEIGHT / block.canvas.height);
			lines.push({ kind: "shape", items: block.items, canvas: block.canvas, scale, height: block.canvas.height * scale, before: 6 });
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
