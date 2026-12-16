// Constrained markdown parser (PORCH-111): unit tests for the block/inline
// shapes the release-notes renderers consume. Pure data, no node imports.
import { test } from "node:test";
import assert from "node:assert/strict";

import { parseMarkdownBlocks, inline } from "../src/markdown.js";

test("headings, bullets, bold, links, and code spans parse to structured blocks", () => {
  const blocks = parseMarkdownBlocks(
    ["## v0.5.0 — 2026-10-20", "", "- a **bold** claim with [a link](https://example.com) and `code`", "- second bullet", "", "plain paragraph"].join("\n"),
  );
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["heading", "list", "paragraph"],
  );
  assert.deepEqual(blocks[0], { kind: "heading", level: 2, runs: [{ text: "v0.5.0 — 2026-10-20" }] });
  const list = blocks[1];
  assert.equal(list.ordered, false);
  assert.deepEqual(list.items[0].runs, [
    { text: "a " },
    { bold: true, text: "bold" },
    { text: " claim with " },
    { href: "https://example.com", text: "a link" },
    { text: " and " },
    { code: true, text: "code" },
  ]);
  assert.deepEqual(list.items[1].runs, [{ text: "second bullet" }]);
});

test("ordered lists and one nesting level via indentation parse as structured items", () => {
  const blocks = parseMarkdownBlocks(["1. first", "   - nested note", "2. second"].join("\n"));
  const list = blocks[0];
  assert.equal(list.kind, "list");
  assert.equal(list.ordered, true);
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items[0].items[0].runs, [{ text: "nested note" }]);
  assert.deepEqual(list.items[1].runs, [{ text: "second" }]);
});

test("raw HTML inside note content stays literal text data — never markup", () => {
  const blocks = parseMarkdownBlocks("- legit <script>alert('x')</script> tail and <b>tag soup</b>");
  assert.deepEqual(blocks[0].items[0].runs, [
    { text: "legit <script>alert('x')</script> tail and <b>tag soup</b>" },
  ]);
});

test("unmatched markdown delimiters stay literal readable text", () => {
  assert.deepEqual(inline("a **broken pair and a [lonely](hook("), [
    { text: "a **broken pair and a [lonely](hook(" },
  ]);
  assert.deepEqual(inline("snake_case_files_ stay whole"), [{ text: "snake_case_files_ stay whole" }]);
});

test("soft-wrapped list items ride their bullet; blank lines and rules become blocks", () => {
  const blocks = parseMarkdownBlocks(["- a bullet that keeps", "  wrapping onto the next line", "", "---"].join("\n"));
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0].items[0].runs, [{ text: "a bullet that keeps wrapping onto the next line" }]);
  assert.deepEqual(blocks[1], { kind: "rule" });
});

test("fenced code becomes a pre block with its line structure preserved", () => {
  const blocks = parseMarkdownBlocks(["before", "", "```bash", "npm install -g porchlight", "porchlight start", "```", "", "after"].join("\n"));
  assert.deepEqual(blocks.map((block) => block.kind), ["paragraph", "pre", "paragraph"]);
  assert.deepEqual(blocks[1], { kind: "pre", text: ["npm install -g porchlight", "porchlight start"].join("\n") });
});

test("italics, bold nesting inside text, and empty input behave", () => {
  assert.deepEqual(inline("*emphasis* and **strong**"), [
    { italic: true, text: "emphasis" },
    { text: " and " },
    { bold: true, text: "strong" },
  ]);
  assert.deepEqual(inline("**x**"), [{ bold: true, text: "x" }]);
  assert.deepEqual(parseMarkdownBlocks(""), []);
  assert.deepEqual(parseMarkdownBlocks(null), []);
});
/* ---- PORCH-220: tables ---------------------------------------------------- */

test("a pipe-table parses to a real table block: header, columns, rows, alignment", () => {
  const blocks = parseMarkdownBlocks(
    [
      "Here is today's plan:",
      "",
      "| Room | Task | Done |",
      "| :--- | ---: | :---: |",
      "| porch | check lights | **yes** |",
      "| garage | sweep | no |",
      "",
      "See you at six.",
    ].join("\n"),
  );
  assert.deepEqual(blocks.map((block) => block.kind), ["paragraph", "table", "paragraph"]);
  const table = blocks[1];
  assert.equal(table.kind, "table");
  assert.deepEqual(table.align, ["left", "right", "center"]);
  assert.deepEqual(table.head, [[{ text: "Room" }], [{ text: "Task" }], [{ text: "Done" }]]);
  assert.deepEqual(table.rows, [
    [[{ text: "porch" }], [{ text: "check lights" }], [{ bold: true, text: "yes" }]],
    [[{ text: "garage" }], [{ text: "sweep" }], [{ text: "no" }]],
  ]);
});

test("rows with fewer or more columns than the header never parse as a table — the text degrades, never an error state", () => {
  const ragged = ["| A | B |", "| --- | --- |", "| only one |"];
  const blocks = parseMarkdownBlocks(ragged.join("\n"));
  assert.deepEqual(blocks.map((block) => block.kind), ["paragraph"], "a ragged table degrades to its text");
  assert.ok(blocks[0].runs.some((run) => run.text.includes("| only one |")), "the literal lines ride the degraded paragraph");
  const blocksBoth = parseMarkdownBlocks(["| A | B |", "| --- |", "| x |"].join("\n"));
  assert.deepEqual(blocksBoth.map((block) => block.kind), ["paragraph"], "a delimiter mismatched to the header degrades too");
});

test("a pipe line without a delimiter row beneath stays a plain paragraph", () => {
  const blocks = parseMarkdownBlocks(["costs | weights | totals"].join("\n"));
  assert.deepEqual(blocks, [{ kind: "paragraph", runs: [{ text: "costs | weights | totals" }] }]);
});

test("escaped pipes stay literal inside cells; tables ride beside other blocks", () => {
  const blocks = parseMarkdownBlocks(
    ["- note one", "| Kind | Detail |", "| --- | --- |", "| pipe | a \\| b |"].join("\n"),
  );
  assert.deepEqual(blocks.map((block) => block.kind), ["list", "table"]);
  assert.deepEqual(blocks[1].rows, [[[{ text: "pipe" }], [{ text: "a | b" }]]]);
});

test("a table inside a code fence stays literal text — fences win", () => {
  const blocks = parseMarkdownBlocks(["```", "| A | B |", "| --- | --- |", "| x | y |", "```"].join("\n"));
  assert.deepEqual(blocks, [{ kind: "pre", text: ["| A | B |", "| --- | --- |", "| x | y |"].join("\n") }]);
});
