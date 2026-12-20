#!/usr/bin/env node
// fold-gate.mjs — the single-package fold's release gate (PORCH-255).
//
// The route of record (Brian, Dec 2026): the product ships as ONE published
// package, `porchlight`, whose tarball is npm's own packing of the committed
// checkout with the first-party @porchlight/* closure folded inside via the
// root manifest's bundleDependencies. No pre-staged tree, no release-assets
// set, no bundle-cli assembly anywhere (those classes stay retired).
//
// This gate runs on the packed tarball BEFORE publish and proves, loudly:
//   1. the ten first-party workspace packages are folded inside the payload
//      with their manifests, and @porchlight/server's dist entrypoint rides;
//   2. the pure-JS tool-dependency substrate of record (playwright-core,
//      xlsx) is packed with the closure, while every dependency that carries
//      platform-specific native binaries (the sharp/libvips class, the
//      @napi-rs/canvas class of pdfjs-dist, the ffmpeg class, and everything
//      else the sweep finds) does NOT fold: it rides the root manifest's
//      plain dependency class and resolves from the registry on the target
//      (pdf-parse and its pdfjs-dist → @napi-rs/canvas chain do exactly
//      that — the swept refuse-fold law, PORCH-295 ac-1);
//   3. the payload's node_modules carries no symlink (the registry rejects
//      symlinks with E415 — the first v0.1.1 cut hit it, PORCH-062);
//   4. the README v1, the LICENSE, and the CHANGELOG ride at package root
//      (the registry page renders the tarball's README — PORCH-071 ac-3);
//   5. every folded first-party manifest carries the cut version of record;
//   6. no @porchlight/* scoped tarball or nested @porchlight registry
//      package exists beyond the folded trees (zero registry entries are
//      ever created — Brian: "we Will NEVER have 9 sub modules");
//   7. the packed payload sits inside the npm size wall of record (the
//      empirical registry 413 ceiling of PORCH-067: 168.2 MB passed,
//      186.1 MB failed — the gate caps at 168 MB);
//   8. a clean isolated install of the packed bytes resolves the entire
//      first-party closure plus the registry-resolved heavy class
//      (@matter/main, @huggingface/transformers, ffmpeg-static,
//      ffprobe-static, mongodb-memory-server-core, pdf-parse and its
//      pdfjs-dist → @napi-rs/canvas chain) with no lookup for any
//      first-party name, and the porchlight binary runs and self-reports
//      the cut version;
//   9. the swept refuse-fold law (PORCH-295 ac-1): an automated sweep
//      proves no folded package carries platform-specific native binaries —
//      every folded payload tree and every platform-binary carrier of the
//      production closure is screened, a hit refuses the fold with the
//      package named plainly in build output, and the package resolves from
//      the registry on the target instead. The ledger of every screened
//      package and its disposition prints in build output (ac-4).
//
// Prune-to-fit (PORCH-067) stays retired under this fold: the first-party
// trees are plain code (~12 MB unpacked) and the heavy third-party class
// resolves from the registry at install, so the payload is small by
// construction. Evidence line: folded listing + size verdict.
//
// Usage: node scripts/release/fold-gate.mjs --tarball <porchlight-<v>.tgz> [--skip-install]

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, openSync, readSync, closeSync, readFileSync, readdirSync, statSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const tarballArg = args.indexOf("--tarball");
const tarballPath = tarballArg >= 0 ? resolve(args[tarballArg + 1]) : null;
const skipInstall = args.includes("--skip-install");
if (!tarballPath || !existsSync(tarballPath)) {
  process.stderr.write(`usage: node scripts/release/fold-gate.mjs --tarball <porchlight-<version>.tgz> [--skip-install]\n`);
  process.exit(1);
}

const repoRoot = resolve(new URL("../..", import.meta.url).pathname);
const rootManifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
const cutVersion = rootManifest.version;

const failures = [];
function gateFailure(message) {
  failures.push(message);
}

const TAR_LISTING_MAX_BUFFER = 512 * 1024 * 1024;
const tarNames = execFileSync("tar", ["tzf", tarballPath], { encoding: "utf8", maxBuffer: TAR_LISTING_MAX_BUFFER })
  .split("\n").filter(Boolean);
const tarDetail = execFileSync("tar", ["tvzf", tarballPath], { encoding: "utf8", maxBuffer: TAR_LISTING_MAX_BUFFER })
  .split("\n");

// ---- 3. symlinks (registry E415) + 6. staged foreign trees ------------------
const symlinkLines = tarDetail.filter((line) => line.startsWith("l"));
if (symlinkLines.length > 0) {
  gateFailure(
    `${symlinkLines.length} symlink(s) in the packed tarball — the npm registry rejects symlinks (E415):\n  ` +
      symlinkLines.join("\n  "),
  );
}
const foreignScopedTarballs = tarNames.filter((name) => name.endsWith(".tgz"));
if (foreignScopedTarballs.length > 0) {
  gateFailure(
    `the pack carries nested tarball(s) — no payload artifact may ride the fold:\n  ` +
      foreignScopedTarballs.join("\n  "),
  );
}

// ---- 1. first-party fold listing -------------------------------------------
const FIRST_PARTY_PACKAGES = [
  "@porchlight/agent",
  "@porchlight/agent-runtime",
  "@porchlight/home",
  "@porchlight/identity",
  "@porchlight/jobs",
  "@porchlight/overwatch",
  "@porchlight/recognition",
  "@porchlight/server",
  "@porchlight/shared",
  "@porchlight/social",
];
const foldedTops = new Map();
for (const name of tarNames) {
  const m = /^package\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(name);
  if (m) foldedTops.set(m[1], (foldedTops.get(m[1]) ?? 0) + 1);
}
const foldedFirstParty = [];
for (const name of FIRST_PARTY_PACKAGES) {
  const manifestEntry = foldedTops.get(name) !== undefined &&
    tarNames.includes(`package/node_modules/${name}/package.json`);
  if (!manifestEntry) {
    gateFailure(
      `the fold misses the first-party workspace package ${name} — the installed closure would not resolve it and the hub/boot path breaks (single-package law: the whole first-party closure rides the payload)`,
    );
    continue;
  }
  const manifestBytes = tarNames
    .filter((n) => n === `package/node_modules/${name}/package.json`).length;
  if (manifestBytes !== 1) {
    gateFailure(`the fold carries ${name} without exactly one package.json`);
    continue;
  }
  foldedFirstParty.push(name);
}
const serverEntry = tarNames.includes("package/node_modules/@porchlight/server/dist/index.js");
if (!serverEntry) {
  gateFailure(
    "the fold carries no @porchlight/server/dist/index.js — the hub runtime's dist entrypoint must ride the payload",
  );
}

// ---- 5. cut version on the folded manifests --------------------------------
const scratch = mkdtempSync(join(tmpdir(), "porch-fold-gate-"));
const foldedManifests = new Map();
try {
  for (const name of foldedFirstParty) {
    execFileSync("tar", ["xzf", tarballPath, "-C", scratch, `package/node_modules/${name}/package.json`]);
    const manifest = JSON.parse(readFileSync(join(scratch, `package/node_modules/${name}/package.json`), "utf8"));
    foldedManifests.set(name, manifest);
    if (manifest.version !== cutVersion) {
      gateFailure(
        `folded ${name} carries version ${manifest.version}, the cut of record is ${cutVersion} — re-run scripts/release/version.mjs so one version stamps everywhere`,
      );
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// ---- 2. tool-dependency substrate gate (PORCH-214 PR 310; swept, PORCH-295).
// The substrate law is now two dispositions, not one name list:
//   (a) every production dependency a FOLDED workspace declares must be
//       satisfied by the closure's union: its tree rides the payload (the
//       pure-JS class), OR the root manifest declares it as a plain
//       dependency (the registry class it resolves from on the target). A
//       dep in neither place names itself in this gate's failure — the
//       installed closure could never load it.
//   (b) @porchlight/agent-runtime's declared production dependencies that
//       DO fold (playwright-core, xlsx) stay packed with the closure;
//       anything of its chain the sweep refuses (a platform-binary carrier)
//       must ride the root manifest's plain dependency class.
const substrateManifest = JSON.parse(readFileSync(join(repoRoot, "packages", "agent-runtime", "package.json"), "utf8"));
const substrateDeps = Object.keys(substrateManifest.dependencies ?? {});
if (substrateDeps.length === 0) {
  gateFailure(
    "@porchlight/agent-runtime declares no production dependencies — the tool-dependency substrate of record " +
      "(the engine's npm seam: playwright-core; the parsers: xlsx) can never resolve from any " +
      "installed closure of this cut; the reader/spreadsheet engine and engine provisioning would be permanently broken on installs",
  );
}
const substrateMissing = substrateDeps.filter((dep) => !foldedTops.has(dep));
if (substrateMissing.length > 0) {
  gateFailure(
    `packed tarball misses the runtime package's tool-dependency substrate: ${substrateMissing.join(", ")} — ` +
      "the hub's engine/parser seams cannot load from any install of this cut (PORCH-214: every pure-JS substrate dependency rides the payload)",
  );
}

// (a) the folded closure's union check — direct production deps of every
// folded first-party manifest: payload tree, root plain dependency class, or
// a nested tree inside the same folded workspace (npm resolves conflicts
// nested under the consuming tree).
for (const [name, manifest] of foldedManifests) {
  for (const dep of Object.keys(manifest.dependencies ?? {})) {
    const satisfied = foldedTops.has(dep) ||
      Object.prototype.hasOwnProperty.call(rootManifest.dependencies ?? {}, dep) ||
      tarNames.some((tarName) => tarName.startsWith(`package/node_modules/${name}/node_modules/${dep}/`));
    if (!satisfied) {
      gateFailure(
        `folded ${name} declares production dependency ${dep}, which neither rides the payload nor the root manifest's ` +
          "plain dependency class — no install of this cut could resolve it (the closure's union: payload trees + root registry class). " +
          "Fold it (pure JS), or move it to the root manifest's dependencies so it resolves from the registry on the target",
      );
    }
  }
}

// ---- the swept refuse-fold law (PORCH-295 ac-1) -----------------------------
// The refusal rule is a pack-time SWEEP, never a hand-maintained name list:
// the 1.0.1 list carried the sharp/@img class but not @napi-rs/canvas, so the
// payload folded pdfjs-dist's canvas binding with the pack runner's Linux
// trees only, and Brian's Mac died loading pdfjs-dist at the 1.0.1 data
// migration. The sweep screens for platform-specific native binaries — the
// .node/.so/.dylib/.dll trees, and extensionless executables carrying
// ELF/Mach-O/PE magic (the ffmpeg-static/ffprobe-static class) — across:
//   (a) every folded tree of the packed payload (npm's bundle walk, nested
//       trees included), and
//   (b) every platform-binary carrier of the pack's PRODUCTION closure (the
//       lockfile-reachable install tree), folded or not.
// A folded carrier REFUSES the fold: the package is named plainly in build
// output and the cut cannot publish; the package rides the root manifest's
// plain dependency class and resolves from the registry on the target
// instead. Every screened package lands on the sweep ledger in build output
// (PORCH-295 ac-4).
const NATIVE_BINARY_SUFFIXES = [".node", ".so", ".dylib", ".dll"];
const BINARY_MAGICS = [
  { kind: "ELF", bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { kind: "Mach-O", bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { kind: "Mach-O (byte-swapped)", bytes: [0xc7, 0xfa, 0xed, 0xfe] },
  { kind: "Mach-O (byte-swapped 32)", bytes: [0xce, 0xfa, 0xed, 0xfe] },
  { kind: "PE/COFF", bytes: [0x4d, 0x5a] },
];
const MIN_EXECUTABLE_BYTES = 64;

/** Why this file is a platform-binary carrier, or null when it is plain code. */
function nativeBinaryHit(absFile, fileName) {
  const base = fileName.toLowerCase();
  for (const suffix of NATIVE_BINARY_SUFFIXES) {
    if (base.endsWith(suffix)) return `native binding suffix "${suffix}"`;
  }
  const stats = statSync(absFile);
  if ((stats.mode & 0o111) === 0 || stats.size < MIN_EXECUTABLE_BYTES) return null;
  const head = Buffer.alloc(4);
  const fd = openSync(absFile, "r");
  try {
    readSync(fd, head, 0, 4, 0);
  } finally {
    closeSync(fd);
  }
  for (const magic of BINARY_MAGICS) {
    if (magic.bytes.every((byte, index) => head[index] === byte)) return `executable image (${magic.kind} magic)`;
  }
  return null;
}

/** The top-level package trees of a node_modules root: [name, dir] pairs (scopes flattened; symlinks skipped). */
function topLevelTrees(nodeModulesRoot) {
  const trees = [];
  for (const entry of readdirSync(nodeModulesRoot, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name.startsWith("@")) {
      for (const inner of readdirSync(join(nodeModulesRoot, entry.name), { withFileTypes: true })) {
        if (inner.isDirectory()) trees.push([`${entry.name}/${inner.name}`, join(nodeModulesRoot, entry.name, inner.name)]);
      }
      continue;
    }
    if (entry.isDirectory()) trees.push([entry.name, join(nodeModulesRoot, entry.name)]);
  }
  return trees;
}

/** The package family of record a carrier tree belongs to: the platform/arch suffixes strip off the name, so the ledger speaks of the packages, never their platform variants ("@napi-rs/canvas-darwin-arm64" → "@napi-rs/canvas"). */
function platformFamilyOf(name) {
  const PLATFORM_TOKENS = new Set([
    "linux", "darwin", "win32", "android", "sunos", "freebsd", "openbsd", "aix", "glibc", "musl", "msvc", "gnu",
    "emscripten", "universal", "wasm32", "web", "jni", "libvips", "aot",
    "x64", "x86", "x86_64", "x64_uwp", "x86_uwp", "i386", "ia32", "arm", "arm64", "arm64e", "arm64ec", "arm64_uwp",
    "armv6", "armv7", "armv7s", "armel", "armhf", "ppc", "ppc64", "ppc64le", "riscv", "riscv64", "s390", "s390x",
    "loong64", "loongarch64", "mips", "mips64", "mips64el", "mipsel", "thumbv7", "arm32v7", "eabi",
  ]);
  const scopeIndex = name.indexOf("/");
  const scope = scopeIndex >= 0 ? `${name.slice(0, scopeIndex)}/` : "";
  let segments = (scopeIndex >= 0 ? name.slice(scopeIndex + 1) : name).split("-");
  while (segments.length > 1 && PLATFORM_TOKENS.has(segments[segments.length - 1])) {
    segments = segments.slice(0, -1);
  }
  return `${scope}${segments.join("-")}`;
}

/** Screen one installed tree for platform-binary carriers; symlinks pass untouched (check 3 holds the payload's no-symlink law). */
function screenTree(treeName, treeDir) {
  const hits = [];
  const stack = [treeDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const why = nativeBinaryHit(full, entry.name);
      if (why) {
        const rel = full.startsWith(treeDir) ? full.slice(treeDir.length + 1) : entry.name;
        hits.push({ file: join(treeName, rel), why });
      }
    }
  }
  return hits;
}

/** The pack's production closure: root manifest dependencies (registry class + bundled first-party) via the lockfile of record. */
function productionClosureNames() {
  const lock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8"));
  const entries = lock.packages ?? {};
  const topLevelByName = new Map();
  for (const [key, entry] of Object.entries(entries)) {
    const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(key);
    if (m !== null && !topLevelByName.has(m[1])) topLevelByName.set(m[1], entry);
  }
  const closure = new Set();
  const queue = [
    ...Object.keys(rootManifest.dependencies ?? {}),
    ...(Array.isArray(rootManifest.bundleDependencies) ? rootManifest.bundleDependencies : []),
  ];
  while (queue.length > 0) {
    const name = queue.pop();
    if (closure.has(name)) continue;
    closure.add(name);
    const entry = topLevelByName.get(name);
    if (!entry) continue;
    queue.push(...Object.keys(entry.dependencies ?? {}), ...Object.keys(entry.optionalDependencies ?? {}));
  }
  return closure;
}

// (a) the payload sweep: extract the packed node_modules once, screen every
// folded tree (npm packs only the bundle walk's trees).
const payloadCarriers = new Map();
const foldedClean = [];
const sweepScratch = mkdtempSync(join(tmpdir(), "porch-fold-sweep-"));
try {
  execFileSync("tar", ["xzf", tarballPath, "-C", sweepScratch, "package/node_modules"], { maxBuffer: TAR_LISTING_MAX_BUFFER });
  const payloadNodeModules = join(sweepScratch, "package", "node_modules");
  for (const [name, treeDir] of topLevelTrees(payloadNodeModules)) {
    const hits = screenTree(name, treeDir);
    if (hits.length > 0) payloadCarriers.set(name, hits);
    else foldedClean.push(name);
  }
} finally {
  rmSync(sweepScratch, { recursive: true, force: true });
}

// The refusal of record (a folded carrier names itself plainly; the fold
// refuses the cut): the package moves to the root manifest's plain
// dependency class and resolves from the registry on the target instead.
const sweepRefused = [...payloadCarriers.keys()];
for (const name of sweepRefused) {
  const hits = payloadCarriers.get(name);
  gateFailure(
    `the fold carries the platform-binary class package ${name} (${hits.length} native binary file(s)) — ` +
      "the payload would hold the pack runner's platform trees only, and the installer would never fetch the per-OS trees " +
      "(bundled binaries are claimed by the payload; every other install OS loads an empty placeholder tree). " +
      "Move the package to the root manifest's plain dependency class so it resolves from the registry on the target. The sweep's evidence:\n" +
      hits.slice(0, 8).map((hit) => `  node_modules/${hit.file} — ${hit.why}`).join("\n") +
      (hits.length > 8 ? `\n  …and ${hits.length - 8} more` : ""),
  );
}

// (b) the closure sweep: every platform-binary carrier of the pack's
// production closure — folded or not — is screened and lands on the ledger.
// Carriers that folded are named in the refusal above; the rest are the
// packages the sweep screens out of the fold, and each rides the root
// manifest's plain dependency class (it resolves from the registry on the
// target). No devDependency tree screens here: the ledger speaks for the
// closure npm would actually fold.
const repoNodeModules = join(repoRoot, "node_modules");
const closureCarrierFamilies = new Set();
let closureCarriersScreened = 0;
if (existsSync(repoNodeModules)) {
  const closure = productionClosureNames();
  for (const [name, treeDir] of topLevelTrees(repoNodeModules)) {
    if (!closure.has(name) || payloadCarriers.has(name) || foldedClean.includes(name)) continue;
    const hits = screenTree(name, treeDir);
    if (hits.length > 0) {
      closureCarriersScreened += 1;
      closureCarrierFamilies.add(platformFamilyOf(name));
    }
  }
}

// The ledger of record: every screened package and its disposition
// (PORCH-295 ac-4) — folded as plain dependency, refused-and-unfolded, or
// refused outright by the sweep above.
if (sweepRefused.length > 0) {
  process.stdout.write(
    `sweep ledger (PORCH-295): refused — folded carrier(s) the fold refuses: ${sweepRefused.join(", ")}\n`,
  );
}
process.stdout.write(
  `sweep ledger (PORCH-295): folded as plain dependency — ${foldedClean.length} folded tree(s) swept clean of platform binaries: ${foldedClean.join(", ")}\n`,
);
if (existsSync(repoNodeModules)) {
  process.stdout.write(
    `sweep ledger (PORCH-295): refused-and-unfolded — resolution from the registry on the target (the root manifest's plain dependency class), ` +
      `${closureCarriersScreened} carrier tree(s) screened across ${closureCarrierFamilies.size} package family/families: ${[...closureCarrierFamilies].sort().join(", ")}\n`,
  );
} else {
  process.stdout.write("sweep ledger (PORCH-295): closure sweep unavailable (no local install tree) — the payload sweep stands alone\n");
}

// ---- 4. README / LICENSE / CHANGELOG at package root ------------------------
const rootRide = [
  ["README.md", "the registry page renders the tarball's README (PORCH-071 ac-3) — the README v1 of PORCH-253 must ride"],
  ["LICENSE", "every published package ships MIT (repository contract: root LICENSE; the fold lifts it with the payload)"],
  ["CHANGELOG.md", "the family-facing changelog of record rides the payload and the update surfaces read it"],
];
for (const [file, why] of rootRide) {
  if (!tarNames.includes(`package/${file}`)) {
    gateFailure(`the payload carries no package/${file} — ${why}`);
  }
}

// ---- 7. size wall (PORCH-067 empirical 413 ceiling) ------------------------
const packedBytes = statSync(tarballPath).size;
const packedMB = packedBytes / (1024 * 1024);
const SIZE_WALL_MB = 168;
if (packedMB > SIZE_WALL_MB) {
  gateFailure(
    `packed payload ${packedMB.toFixed(1)} MB exceeds the npm size wall of record (empirical registry 413 ceiling: 168.2 MB passed, 186.1 MB failed — gate cap ${SIZE_WALL_MB} MB, PORCH-067) — prune-to-fit stays retired: the fold is lean by construction, so over-size means wrong class content in the closure`,
  );
}

// ---- 8. clean isolated install proof ---------------------------------------
function installFailure(message) {
  gateFailure(`clean install: ${message}`);
}
let installPrefix = null;
if (!skipInstall) {
  installPrefix = mkdtempSync(join(tmpdir(), "porch-fold-install-"));
  const installed = spawnSync("npm", ["install", "-g", "--prefix", installPrefix, tarballPath], {
    encoding: "utf8",
    maxBuffer: TAR_LISTING_MAX_BUFFER,
  });
  if (installed.status !== 0) {
    installFailure(`npm install -g of the packed bytes failed:\n  ${(installed.stderr || installed.stdout || "").trim().split("\n").slice(-8).join("\n  ")}`);
  } else {
    const installedRoot = join(installPrefix, "lib", "node_modules", "porchlight");
    const bin = join(installPrefix, "bin", "porchlight");
    const versionRun = spawnSync(bin, ["--version"], { encoding: "utf8" });
    const versionOut = String(versionRun.stdout ?? "").trim();
    const reported = /\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?/.exec(versionOut)?.[0];
    if (!installPrefix || versionRun.status !== 0 || reported !== cutVersion) {
      installFailure(`the installed binary never reported the cut version (exit ${versionRun.status}, said ${versionOut || "nothing"}, want ${cutVersion})`);
    }
    const resolver = `
      const { createRequire } = require("node:module");
      const req = createRequire(${JSON.stringify(join(installedRoot, "packages/cli/bin/porchlight.mjs"))});
      const fs = require("node:fs");
      const names = JSON.parse(process.argv[1]);
      const missing = [];
      for (const name of names) { try { req.resolve(name); } catch { missing.push(name); } }
      if (missing.length) { console.error("MISSING: " + missing.join(", ")); process.exit(1); }
      console.log("payload node_modules entries: " + fs.readdirSync(require("node:path").join(${JSON.stringify(installedRoot)}, "node_modules")).length);
    `;
    const resolutionNames = [
      ...new Set([
        ...FIRST_PARTY_PACKAGES,
        ...Object.keys(rootManifest.dependencies ?? {}),
        // The pdf carrier chain of record (the crash that stopped the 1.0.1
        // prod update) is resolution evidence on every clean install: the
        // plain dependency class must supply pdf-parse, pdfjs-dist, and
        // @napi-rs/canvas for THIS OS's install tree.
        "pdf-parse",
        "pdfjs-dist",
        "@napi-rs/canvas",
      ]),
    ];
    const resolution = spawnSync("node", ["-e", resolver, JSON.stringify(resolutionNames)], { encoding: "utf8" });
    if (resolution.status !== 0) {
      installFailure(
        `the installed closure misses names (every @porchlight/* must resolve from inside the payload; the heavy registry class from the root manifest):\n  ${(resolution.stderr || "").trim()}`,
      );
    }
    process.stdout.write(`clean install: binary self-reports ${cutVersion}; ${resolution.stdout.trim()}\n`);
    // The media op of record runs from the INSTALLED tree — the platform-binary
    // class (sharp + its per-OS trees) just resolved at install; the gate
    // proves the real webp rung on the install bytes (the 3-OS matrix repeats
    // it on the published cut).
    const media = spawnSync("node", [join(repoRoot, "scripts", "release", "media-smoke.mjs"), "--pkg", installedRoot], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    if (media.status !== 0) {
      installFailure(`the installed closure's hub media operation failed on this OS:\n  ${(media.stderr || media.stdout || "").trim()}`);
    }
    process.stdout.write(`clean install: ${(media.stdout ?? "").trim().split("\n").at(-1)}\n`);
  }
}

// ---- summary / evidence lines ----------------------------------------------
if (failures.length > 0) {
  process.stderr.write(
    `fold gate: ${foldedFirstParty.length}/${FIRST_PARTY_PACKAGES.length} first-party workspace packages folded; ` +
      `${substrateMissing.length === 0 ? `substrate (${substrateDeps.join(", ")}) packed` : "substrate MISSING"}; ` +
      `packed payload ${packedMB.toFixed(2)} MB\n` +
      `FOLD GATE FAILED (${failures.length} finding(s)):\n` +
      failures.map((f) => `  - ${f}`).join("\n") + "\n",
  );
  if (installPrefix) rmSync(installPrefix, { recursive: true, force: true });
  process.exit(1);
}
process.stdout.write(
  `fold gate: ${foldedFirstParty.length} first-party workspace packages folded (${FIRST_PARTY_PACKAGES.join(", ")}); ` +
    `${foldedTops.size} packed top-level trees total; ` +
    `substrate gate: ${substrateDeps.join(", ")} packed with the closure (the swept law keeps every platform-binary carrier on the registry class); ` +
    `packed payload ${packedMB.toFixed(2)} MB packed / below the ${SIZE_WALL_MB} MB wall of record\n`,
);
process.stdout.write(`fold gate: zero symlinks, zero nested tarballs, README/LICENSE/CHANGELOG ride at package root\n`);

if (installPrefix) rmSync(installPrefix, { recursive: true, force: true });
