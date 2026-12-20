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
//   2. the tool-dependency substrate of record (pdf-parse, playwright-core,
//      xlsx — @porchlight/agent-runtime's declared production dependencies,
//      PORCH-214 PR 310) is packed with the closure;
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
//      ffprobe-static, mongodb-memory-server-core) with no lookup for any
//      first-party name, and the porchlight binary runs and self-reports
//      the cut version.
//
// Prune-to-fit (PORCH-067) stays retired under this fold: the first-party
// trees are plain code (~12 MB unpacked) and the heavy third-party class
// resolves from the registry at install, so the payload is small by
// construction. Evidence line: folded listing + size verdict.
//
// Usage: node scripts/release/fold-gate.mjs --tarball <porchlight-<v>.tgz> [--skip-install]

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
try {
  for (const name of foldedFirstParty) {
    execFileSync("tar", ["xzf", tarballPath, "-C", scratch, `package/node_modules/${name}/package.json`]);
    const manifest = JSON.parse(readFileSync(join(scratch, `package/node_modules/${name}/package.json`), "utf8"));
    if (manifest.version !== cutVersion) {
      gateFailure(
        `folded ${name} carries version ${manifest.version}, the cut of record is ${cutVersion} — re-run scripts/release/version.mjs so one version stamps everywhere`,
      );
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// ---- 2. tool-dependency substrate gate (PORCH-214 PR 310) -------------------
const substrateManifest = JSON.parse(readFileSync(join(repoRoot, "packages", "agent-runtime", "package.json"), "utf8"));
const substrateDeps = Object.keys(substrateManifest.dependencies ?? {});
if (substrateDeps.length === 0) {
  gateFailure(
    "@porchlight/agent-runtime declares no production dependencies — the tool-dependency substrate of record " +
      "(the engine's npm seam: playwright-core; the parsers: pdf-parse, xlsx) can never resolve from any " +
      "installed closure of this cut; the reader/PDF engine and engine provisioning would be permanently broken on installs",
  );
}
const substrateMissing = substrateDeps.filter((dep) => !foldedTops.has(dep));
if (substrateMissing.length > 0) {
  gateFailure(
    `packed tarball misses the runtime package's tool-dependency substrate: ${substrateMissing.join(", ")} — ` +
      "the hub's engine/reader/parser seams cannot load from any install of this cut (PORCH-214: the closure must carry @porchlight/agent-runtime's declared production dependencies)",
  );
}

// ---- platform-binary class (the media machinery) ----------------------------
// The platform-binary class of the fold resolves from the REGISTRY at install:
// a bundled sharp/@img tree carries only the pack runner's platform binaries,
// and npm treats a bundled node's own optionals as claimed by the payload, so
// every other install OS loads an empty placeholder tree (the media smoke of
// the 3-OS matrix caught exactly this on the dry-run's darwin and win32
// legs). sharp therefore rides the root manifest's registry class, and the
// packed payload must carry NO @img tree and no folded sharp.
for (const name of foldedTops.keys()) {
  if (name === "sharp" || name === "@img") {
    gateFailure(
      `the fold carries the platform-binary class name ${name} — the payload's binary trees would be the pack runner's platform only, and the installer would never fetch the per-OS trees (bundled optionals are claimed by the payload); move the class to the root manifest's registry dependencies so every install OS fetches its own platform trees`,
    );
  }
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
      ...FIRST_PARTY_PACKAGES,
      "@matter/main",
      "@huggingface/transformers",
      "ffmpeg-static",
      "ffprobe-static",
      "mongodb-memory-server-core",
      "sharp",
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
    `substrate gate: ${substrateDeps.join(", ")} packed with the closure; ` +
    `packed payload ${packedMB.toFixed(2)} MB packed / below the ${SIZE_WALL_MB} MB wall of record\n`,
);
process.stdout.write(`fold gate: zero symlinks, zero nested tarballs, README/LICENSE/CHANGELOG ride at package root\n`);

if (installPrefix) rmSync(installPrefix, { recursive: true, force: true });
