#!/usr/bin/env node
// browser-smoke.mjs — the working-browser release gate (PORCH-255 ac-5,
// Brian's words of record: "I can't release something that doesn't work";
// the PORCH-214 ac-12 live defect's release-carrier check).
//
// Prove that a clean install of the CUT completes the reader's end to end on
// the cut's own bytes: from the INSTALLED porchlight closure —
//   1. the boot-time ensure machinery (packages/shared's
//      ensureToolDependency — the same entrance the hub boot runs) provisions
//      the engine row: playwright-core resolves from the INSTALLED
//      agent-runtime closure and chrome-headless-shell fetches through the
//      sanctioned provisioning egress class into the hub home;
//   2. the parsers row converges from the installed closure (the runtime
//      parse seam of pdf-parse + xlsx resolves);
//   3. the hub's OWN reader (the @porchlight/agent ReaderService — the same
//      service web_read routes through) opens that engine and returns
//      readable content from a JS-heavy page (content composed by the
//      page's script at render time, so a parser-only fetch of the bytes
//      would read nothing).
//
// The 0.5.3-closure refusal ("the headless browser engine (playwright-core)
// is not installed" — the published cut predates the substrate declarations)
// cannot recur on this cut: the substrate ships inside the fold (the
// fold-gate's substrate check), and this smoke proves it LIVE on install
// bytes, per OS of the 3-OS verify-install matrix. This check failing holds
// the release.
//
// Usage: node scripts/release/browser-smoke.mjs --pkg <porchlight-package-dir>
//        node scripts/release/browser-smoke.mjs              (resolves the
//        globally installed porchlight via `npm root -g`)

import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
let pkgFlag = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--pkg") pkgFlag = args[i + 1];
}

function fail(message) {
  process.stderr.write(`browser smoke FAILED (${process.platform}/${process.arch}): ${message}\n`);
  process.exit(1);
}

let porchlightRoot = pkgFlag ?? null;
if (porchlightRoot === null) {
  // Windows: spawn npm through the shell (the .cmd hardening, PORCH-071).
  const globalRoot = execFileSync("npm", ["root", "-g"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  }).trim();
  porchlightRoot = join(globalRoot, "porchlight");
}

const sharedEntry = join(porchlightRoot, "node_modules", "@porchlight", "shared", "src", "index.js");
const readerEntry = join(
  porchlightRoot,
  "node_modules",
  "@porchlight",
  "agent",
  "src",
  "services",
  "reader.service.js",
);
const serverEntry = join(porchlightRoot, "node_modules", "@porchlight", "server", "dist", "index.js");
for (const entryPath of [sharedEntry, readerEntry, serverEntry]) {
  try {
    readFileSync(entryPath);
  } catch {
    fail(`installed closure entry not found at ${entryPath} — the fold is incomplete on this install`);
  }
}

let shared;
try {
  shared = await import(pathToFileURL(sharedEntry).href);
} catch (error) {
  fail(`the installed @porchlight/shared would not load: ${error.message}`);
}
const { ensureToolDependency, loadToolDependencyManifest } = shared;

const home = mkdtempSync(join(tmpdir(), "porch-browser-smoke-"));
const logger = { last: [] };
const log = (message) => {
  logger.last.push(message);
  if (logger.last.length > 400) logger.last.shift();
  process.stdout.write(`[tooldeps] ${message}\n`);
};

// 1+2. the boot-time ensure, from the installed closure. resolveFrom is the
// hub runtime path the hub itself passes at boot — the closure guard reads it
// as a file:// URL and the provision machinery resolves the runtime module
// from there (PORCH-214 round-3 closure-guard fix).
try {
  await ensureToolDependency(home, "engine", { resolveFrom: serverEntry, logger: log });
  await ensureToolDependency(home, "parsers", { resolveFrom: serverEntry, logger: log });
} catch (error) {
  fail(`the boot-time ensure could not run from the installed closure: ${error.message}\n  ${logger.last.slice(-3).join("\n  ")}`);
}

const manifest = loadToolDependencyManifest(home) ?? {};
if (!manifest.engine || manifest.engine.state !== "ok" || !manifest.engine.path) {
  fail(
    `the engine row did not provision from the installed closure (state ${manifest.engine?.state ?? "absent"}): ${manifest.engine?.reason ?? manifest.engine?.path ?? "no row"}\n  ${logger.last.slice(-3).join("\n  ")}`,
  );
}
if (!manifest.parsers || manifest.parsers.state !== "ok") {
  fail(`the parsers row did not converge from the installed closure (state ${manifest.parsers?.state ?? "absent"}): ${manifest.parsers?.reason ?? "no row"}`);
}

// 3. the reader on the cut's own bytes. The page's content is composed by
// the page's own script at render time (a parser-only fetch of the bytes
// reads the "rendering…" marker, never the assertion), served fresh on the
// loopback so engine egress is machine-local by construction.
const ASSERT_SECRET = `The engine rendered this page — Sunday night is collection night (${process.platform}/${process.arch}).`;
const pageHtml = `<!doctype html>
<html><head><title>Release gate page</title></head>
<body><div id="served">rendering&hellip;</div>
<script>
document.getElementById("served").textContent = ${JSON.stringify(ASSERT_SECRET)};
</script></body></html>`;

const server = createServer((request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(pageHtml);
});
await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/release-gate`;

let reader;
try {
  const readerModule = await import(pathToFileURL(readerEntry).href);
  reader = new readerModule.ReaderService({
    // The release gate rides the hub's own sanction seam shape; the guard
    // itself is out of scope here (the read's engine path is the subject).
    egress: { sanction: async () => ({}) },
    toolDepsRoot: home,
  });
} catch (error) {
  server.close();
  fail(`the installed reader would not wire: ${error.message}`);
}

let answer;
try {
  answer = await reader.read({ memberId: "release-browser-gate", url: pageUrl });
} catch (error) {
  server.close();
  fail(`the reader refused on the cut's own bytes: ${error.message}\n  ${logger.last.slice(-3).join("\n  ")}`);
}
server.close();

if (answer.title !== "Release gate page") {
  fail(`the reader returned the wrong title: ${JSON.stringify(answer.title)}`);
}
const text = answer.text ?? "";
if (!text.includes("The engine rendered this page") || !text.includes(ASSERT_SECRET)) {
  fail(`the readable extraction is not the rendered content: ${JSON.stringify(text.slice(0, 200))}`);
}

process.stdout.write(
  `browser smoke OK (${process.platform}/${process.arch}): engine ${manifest.engine.path}; ` +
    `reader read "${answer.title}" (${answer.chars} chars, rendered content matched) from the installed closure at ${porchlightRoot}\n`,
);
