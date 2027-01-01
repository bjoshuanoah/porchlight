// PORCH-308: the ONE trainable registry surface — People, Things, and
// Watchlists merge under one screen. Pins of record:
//   ac-1: the merged screen renders the switch at the registry head with the
//         Faces/Vehicles/Things sections; no standalone Watchlist vocabulary
//         renders anywhere;
//   ac-2: the retired /settings/home/{people,watchlists} and
//         /security/watchlists deep links resolve to the merged registry
//         surface and the IA pins update;
//   ac-3: the merge composes the People and Watchlists screens — zero
//         duplicated enrollment or training handlers;
//   ac-6: the structural sweep proves the one recognition path (every web
//         recognition call rides people-actions.js / watchlists-actions.js
//         onto the one /api/recognition plane) and no separate watchlist
//         subsystem or second recognizer exists in code.
// The real screen bundles with esbuild and renders with stubbed actions (the
// people.test.js render-sweep pattern) — no fetch, no MUI theme Provider,
// SSR-safe surface.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const srcRead = async (file) => await readFile(join(webRoot, file), "utf8");
const registrySource = await srcRead("src/registry.jsx");
const mainSource = await srcRead("src/main.jsx");
const tabsSource = await srcRead("src/console-tabs.js");
const securityShellSource = await srcRead("src/security-shell.jsx");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];

const tmpRoot = join(here, `.tmp308-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

/** The bundled Registry entry for the screen sweep. */
let Surface = null;
async function screenSurface() {
  if (Surface) return Surface;
  const outfile = join(tmpRoot, "registry.built.mjs");
  await build({
    stdin: {
      contents: `
import React from "react";
export { Registry } from "./src/registry.jsx";
`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", platform: "neutral",
    external: EXTERNALS,
    outfile, logLevel: "silent",
  });
  Surface = await import(outfile);
  return Surface;
}

/** The whole actions spread the registry's two section screens own — the
 * sweep stub answers nothing and records nothing (SSR never runs effects). */
const stubActions = new Proxy({}, { get: () => async () => ({}) });

test("screen ac-1: the merged registry opens as ONE surface — one heading, the switch at the head, Faces/Vehicles/Things, no watchlist vocabulary", async () => {
  const { Registry } = await (await screenSurface());
  const html = renderToString(React.createElement(Registry, {
    data: { server: { url: "https://hub.family" } }, actions: stubActions,
  }));
  // ONE heading of record over the merged surface (the merge ruling's one
  // trainable registry surface).
  const headings = [...html.matchAll(/<h4[^>]*>([^<]*)<\/h4>/g)].map((m) => m[1].trim());
  assert.deepEqual(headings.map((h) => h.replace(/&#x26;|&amp;/, "&")), ["People & Things"], "exactly one surface heading renders");
  assert.match(html, /People, vehicles, and things, taught together on this hub\./);
  // The switch of record renders at the registry head — before the Faces
  // section the People screen owns, and before anything the Things screen owns.
  const switchAt = html.indexOf('type="checkbox"');
  assert.notEqual(switchAt, -1, "the recognition switch renders");
  assert.ok(switchAt < html.indexOf(">Faces<"), "the switch rides the registry head");
  // The three trainable families present under the one heading.
  assert.match(html, />Faces</);
  assert.match(html, />Vehicles</);
  assert.match(html, />Things</, "the trainable classes render as the Things section");
  assert.match(html, /Train a new thing/, "the few-shot training verb rides the merged surface");
  // ac-1's ruling clause: no separate watchlist concept renders anywhere.
  assert.doesNotMatch(html, /watchlist/i);
  // SSR renders without fetch churn; reads are effects.
});

test("merge ac-3: the merge composes the section screens and duplicates no enrollment or training handlers", () => {
  // One composition point; both halves ride in.
  assert.match(registrySource, /<People data=\{data\} actions=\{actions\} \/>/);
  assert.match(registrySource, /<Watchlists data=\{data\} actions=\{actions\} \/>/);
  // No duplicated enrollment, training, correction, purge, or export handler
  // anywhere in the merged surface — the section screens own every verb.
  assert.doesNotMatch(
    registrySource,
    /enrollEntry|renameEntry|deleteEntry|exportRegistry|createWatchlistClass|retrainWatchlistClass|deleteWatchlistClass|correctFromFlaggedEvent|loadAnnotations|validateEnrollDraft|validateClassDraft|framesFromFiles|downloadBlob|request\(|fetch\(/,
    "the merged surface composes; it never restates a wire or training handler",
  );
});

test("IA ac-2: the merged registry mounts at Settings → Home Management and top-level Security; the retired deep links resolve to it", () => {
  // The ONE settings item replaces the standalone watchlists and people items.
  assert.match(tabsSource, /\{ id: 'registry', label: 'People & Things', sections: \['People & Things'\] \}/);
  assert.doesNotMatch(tabsSource, /id: 'watchlists'|id: 'people'/);
  assert.match(tabsSource, /'home\/registry': \{ role: 'owner' \}/);
  assert.doesNotMatch(tabsSource, /'home\/watchlists'|'home\/people'/);
  // Both shells mount the merged surface; the standalone imports retire.
  assert.match(securityShellSource, /\{ id: 'registry', label: 'People & Things' \}/);
  assert.doesNotMatch(securityShellSource, /id: 'watchlists'/);
  // The standalone deep links ride the registry of record.
  assert.match(mainSource, /\["people", "watchlists"\]\.includes\(parts\[2\]\)/);
  assert.match(mainSource, /parts\[1\] === "watchlists" \? "registry" : parts\[1\]/);
});

test("sweep ac-6: no separate watchlist subsystem or second recognition path exists in code", async () => {
  // 1) Web plane: every source file that names a recognition route rides the
  //    ONE wire halves pair onto the /api/recognition plane — no screen, no
  //    helper, no second actions module speaks recognition directly.
  const webDir = await readdir(join(webRoot, "src"), { withFileTypes: true });
  const webFiles = webDir.filter((entry) => entry.isFile() && /\.(js|jsx)$/.test(entry.name)).map((entry) => entry.name);
  const wireHalf = new Set(["people-actions.js", "watchlists-actions.js"]);
  const speakers = [];
  for (const file of webFiles) {
    const content = await readFile(join(webRoot, "src", file), "utf8");
    if (/recognition\//.test(content) && !wireHalf.has(file)) speakers.push(file);
  }
  assert.deepEqual(speakers, [], `files outside the two wire halves speak recognition routes directly: ${speakers.join(", ")}`);

  // 2) No second recognition transport: the section screens never call the
  //    hub behind the actions spread (the wire is the one transport seam).
  for (const screen of ["people.jsx", "watchlists.jsx"]) {
    const content = await srcRead(`src/${screen}`);
    assert.doesNotMatch(content, /from "\.\/api\.js"|fetch\(/, `${screen} rides the actions spread, never a second transport`);
  }

  // 3) Repo structure: the recognition subsystem is ONE package — no second
  //    recognizer package, no separate watchlist subsystem directory exists
  //    anywhere in the monorepo's packages or domain modules.
  for (const root of ["packages", "modules"]) {
    const entries = await readdir(join(repoRoot, root), { withFileTypes: true });
    const offenders = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => /recogni|watchlist/i.test(name) && !(root === "packages" && name === "recognition"));
    assert.deepEqual(offenders, [], `${root}/ carries no second recognizer or separate watchlist subsystem: ${offenders.join(", ")}`);
  }
  // The trainable classes live INSIDE the one recognition package (the one
  // subsystem's trained-things half), never beside it.
  const recognitionFiles = await readdir(join(repoRoot, "packages", "recognition", "src"));
  assert.match(recognitionFiles.join(","), /watchlists\.js/, "the trainable-classes service stays inside the one recognition subsystem");
  assert.match(recognitionFiles.join(","), /server\.js|index\.js/, "the one plane's transport stays mounted");

  // 4) No standalone /people or /watchlists route branch renders anywhere in
  //    the route ladder — the surfaces exist only inside the merged registry.
  assert.doesNotMatch(mainSource, /route === "\/people"|route === "\/watchlists"|route\.startsWith\("\/people"|route\.startsWith\("\/watchlists"/);
});
