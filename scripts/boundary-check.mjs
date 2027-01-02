// Module boundary enforcement (PORCH-001 AC-3).
//
// Fails the build (exit code 1) when:
//   1. a module reaches into another module's source tree (a cross-module
//      import, resolved from the importing file's own path).
//   2. a module reaches into another module's models (imports another
//      module's `models.js`).
//   3. a model is shared between the identity and social domains.
//
// Runs with Node's standard library only; no external runtime required.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");

const MODULES = ["identity", "social", "home", "agent"];

/** Resolve a relative import specifier from the importing file's directory.
 *  Checks the specifier as written first (the target's real extension may be
 *  .js even though the importer is .ts), then falls back to a .ts sibling. */
function resolveRelative(specifier, fromDir) {
  if (!specifier.startsWith(".")) return null;
  const candidates = [specifier, specifier.replace(/\.js$/, ".ts")];
  for (const c of candidates) {
    const resolved = resolve(fromDir, c);
    if (existsSync(resolved)) return resolved;
  }
  return null;
}

/** Recursively gather every .js/.ts file under a module's source tree,
 *  returning [{ file, dir }] so import specifiers can be resolved in context. */
function collectModuleContexts(moduleDir) {
  const target = join(repoRoot, "modules", moduleDir);
  const out = [];
  if (!existsSync(target)) return out;
  const stack = [target];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(file);
      else if (/\.(js|ts)$/.test(entry.name)) out.push({ file, dir });
    }
  }
  return out;
}

function rel(p) {
  return p.startsWith(repoRoot) ? p.slice(repoRoot.length + 1) : p;
}

function resolveToFile(resolved) {
  let current = resolved;
  while (existsSync(current) && statSync(current).isDirectory()) {
    current = join(current, "index.ts");
  }
  return current;
}

const errors = [];
for (const moduleDir of MODULES) {
  for (const { file, dir } of collectModuleContexts(moduleDir)) {
    const source = readFileSync(file, "utf8");
    // Cover every import form: `import x from "..."` / `export ... from "..."`,
    // side-effect `import "..."` (no from clause), and dynamic `import("...")`.
    const re = /(?:from\s+|\bimport\s+|\bimport\(\s*)['"]([^'"]+)['"]/g;
    let match;
    while ((match = re.exec(source))) {
      const specifier = match[1];

      if (specifier.startsWith(".")) {
        const resolved = resolveRelative(specifier, dir);
        if (resolved) {
          const target = resolveToFile(resolved);
          for (const other of MODULES) {
            if (other === moduleDir) continue;
            if (target.includes(`/modules/${other}/`)) {
              errors.push(
                `${moduleDir}: cross-module import "${specifier}" from ${rel(file)} (reach into ${other})`,
              );
            }
          }
        }
        continue;
      }

      // Bare package specifier. Only @porchlight/shared is a permitted
      // cross-module import; importing another @porchlight/<module> name
      // (internal path) is a cross-module import.
      if (specifier.startsWith("@porchlight/")) {
        const seg = specifier.split("/").filter(Boolean);
        if (
          seg[0] === "@porchlight" &&
          MODULES.includes(seg[1]) &&
          seg[1] !== "shared"
        ) {
          errors.push(
            `${moduleDir}: cross-module import "${specifier}" (reach into ${seg[1]})`,
          );
        }
        continue;
      }
    }
  }
}

// Cross-module model sharing: a model object name defined in both modules.
const identityText = readFileSync(
  join(repoRoot, "modules/identity/src/models.js"),
  "utf8",
);
const socialText = readFileSync(
  join(repoRoot, "modules/social/src/models.js"),
  "utf8",
);
for (const decl of socialText.match(/export const (\w+)/g) || []) {
  const name = decl.replace("export const ", "");
  if (new RegExp(`export const ${name}`).test(identityText)) {
    errors.push(`shared model "${name}" appears in both identity and social`);
  }
}

// --- PORCH-132: HAL isolation (ac-2) --------------------------------------
//
// The platform HAL (packages/hal) is the thin native integration layer: OS
// frameworks (Vision, AVFoundation, CoreML, Metal, VideoToolbox, …) and
// native platform bindings are importable ONLY inside packages/hal. Every
// engine service stays pure TS/Node and asks the HAL contract what the host
// provides — that is what keeps the platform portable with Apple Silicon as
// the default-best target.
//
// Fails the build when any source outside packages/hal:
//   1. imports an Apple/Linux OS framework directly (Swift/ObjC import or a
//      framework token inside JS/TS),
//   2. imports a native platform-binding package (FFI/desktop hooks), or
//   3. contains OS-framework-capable source at all (Swift/Objective-C files
//      belong to the HAL's native components, e.g. swift/VisionHelper.swift).

const HAL_PACKAGE_DIR = join(repoRoot, "packages", "hal");

const OS_FRAMEWORK_IMPORT = /^\s*import\s+(AppKit|AVFoundation|AVKit|Cocoa|CoreAudio|AudioToolbox|CoreFoundation|CoreGraphics|CoreImage|CoreLocation|CoreML|CoreText|CoreVideo|CreateML|Foundation|ImageIO|IOKit|Metal|MetalKit|MetalPerformanceShaders|NaturalLanguage|OpenGL|QuartzCore|SceneKit|SwiftUI|UIKit|VideoToolbox|Vision)\b/m;

const NATIVE_BINDING_PACKAGES = ["fsevents", "koffi", "ffi-napi", "ref-napi", "node-objc"];

const HAL_SCAN_EXTS = /\.(js|mjs|cjs|ts|mts|cts|tsx|jsx|swift|m|mm|h|hpp|c|cpp)$/;

/** Every source file under the workspace trees, packages/hal excluded. */
function collectHalScanFiles() {
  const roots = ["apps", "modules", "packages"];
  const out = [];
  for (const rootName of roots) {
    const root = join(repoRoot, rootName);
    if (!existsSync(root)) continue;
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      if (dir === HAL_PACKAGE_DIR) continue; // the HAL itself owns OS frameworks
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".") || entry.name === "dist") continue;
        const file = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(file);
        else if (HAL_SCAN_EXTS.test(entry.name)) out.push(file);
      }
    }
  }
  return out;
}

const halScanErrors = [];
for (const file of collectHalScanFiles()) {
  const where = rel(file);
  // Rule 3: Swift/Objective-C is OS-framework-capable source by construction;
  // native components live in the HAL (packages/hal/swift/VisionHelper.swift).
  if (/\.(swift|m|mm)$/.test(file)) {
    halScanErrors.push(`${where}: native-component source may only live inside packages/hal`);
    continue;
  }
  const text = readFileSync(file, "utf8");
  // Rule 1: a direct OS-framework import.
  const m = text.match(OS_FRAMEWORK_IMPORT);
  if (m) halScanErrors.push(`${where}: OS-framework import "${m[1]}" — go through @porchlight/hal instead`);
  // Rule 2: a native platform-binding package import (import or require).
  const importLines = text
    .split("\n")
    .filter((l) => /^\s*import\b/.test(l) || /\brequire\s*\(/.test(l));
  const importSpecifiers = importLines.flatMap((l) =>
    [...l.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]),
  );
  for (const spec of importSpecifiers) {
    const s = spec[1];
    const base = s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0];
    if (NATIVE_BINDING_PACKAGES.includes(base)) {
      halScanErrors.push(`${where}: native platform binding "${base}" — go through @porchlight/hal instead`);
    }
  }
}
errors.push(...halScanErrors.map((e) => `hal isolation (PORCH-132 ac-2): ${e}`));

// --- PORCH-189: the runtime-package boundary (the code-home split) ---------
//
// The agent runtime library (packages/agent-runtime, the MIT open-source
// unit) DEFINES the generic tool families' interfaces (tool-contracts.js:
// workspace, web, artifacts, jobs) and imports nothing hub-specific — no
// @porchlight module package, no module source tree, and never the social
// module's connectors. Hub implementations (storage, browser engine wiring,
// providers, the social connectors) live in modules/agent only.
//
// Fails the build when:
//   1. the runtime package imports any @porchlight package (the library
//      carries zero hub code — compositions ride injected seams);
//   2. the runtime package imports a modules/<name> source path; or
//   3. the runtime package carries social-connector material (the
//      connectors resolve hub-side; nothing of them belongs in the runtime).
//   4. the agent module's tools layer takes a direct socket path (the
//      managed egress law: every outbound call rides the single egress
//      service — no node:http/https/net/dns import in the tools/egress
//      paths, the direct-socket source pin).

const RUNTIME_PACKAGE_DIR = join(repoRoot, "packages", "agent-runtime");
const PORCHLIGHT_PACKAGE_IMPORT = /(?:from\s+|\bimport\s+|\bimport\(\s*)["']@porchlight\/([^"']+)?["']/g;
const SOCIAL_CONNECTOR_TOKENS = [
  ["createSocialTools", "the social connector factory belongs to modules/agent (hub-side)"],
  ["social_connector", "social connector material belongs to modules/agent (hub-side)"],
];

/** Every .js/.ts file under the runtime package's src (test fixtures ride the unit tests, not the boundary). */
function collectRuntimeFiles() {
  const target = join(RUNTIME_PACKAGE_DIR, "src");
  const out = [];
  if (!existsSync(target)) return out;
  const stack = [target];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(file);
      else if (/\.(js|ts)$/.test(entry.name)) out.push(file);
    }
  }
  return out;
}

const runtimeErrors = [];
for (const file of collectRuntimeFiles()) {
  const where = rel(file);
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(PORCHLIGHT_PACKAGE_IMPORT)) {
    runtimeErrors.push(`${where}: @porchlight/${m[1] ?? ""} import — the runtime package imports nothing hub-specific (compositions ride injected seams)`);
  }
  for (const m of text.matchAll(/(?:from\s+|require\(\s*|import\(\s*)["'](?:\.\.?\/)*modules\/([^"']+)/g)) {
    runtimeErrors.push(`${where}: modules/${m[1]} import — hub implementation source never enters the runtime package`);
  }
  for (const [token, why] of SOCIAL_CONNECTOR_TOKENS) {
    if (text.includes(token)) runtimeErrors.push(`${where}: "${token}" — ${why}`);
  }
}

// The direct-socket source pin: the agent module's tools + egress paths
// carry NO direct outbound transport — fetch and DNS arrive as injected
// seams (the single managed egress path in the hub wiring).
const AGENT_SOCKET_SCOPE = ["modules", "agent", "src"];
const AGENT_SOCKET_EXTS = /\.(js|ts)$/;
const DIRECT_SOCKET_IMPORT = /(?:from\s+|require\(\s*|import\(\s*)["']node:(?:http|https|net|dns)(?:\/.*)?["']/;
function collectAgentSocketFiles() {
  const out = [];
  const root = join(repoRoot, ...AGENT_SOCKET_SCOPE);
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(file);
      else if (AGENT_SOCKET_EXTS.test(entry.name)) out.push(file);
    }
  }
  return out;
}
for (const file of collectAgentSocketFiles()) {
  const text = readFileSync(file, "utf8");
  if (DIRECT_SOCKET_IMPORT.test(text)) {
    runtimeErrors.push(`${rel(file)}: direct socket transport import — every egress-class call rides the single managed egress path (injected fetch/resolve seams; source pin PORCH-189)`);
  }
}

errors.push(...runtimeErrors.map((e) => `runtime-package boundary (PORCH-189): ${e}`));

// PORCH-303 ac-6: the standard (non-Torch) first-run setup path ships with a
// zero-Torch, zero-model-dependency pin. The standard setup path's own
// server-side files — the bootstrap ledger, its controller, the system and
// setup routes the wizard drives, the setup progress read seam, and the
// CLI's bootstrap driver — must import nothing Torch-shaped or model-
// shaped: no Torch token, no agent-module import, and no textual model-
// provider reference from the standard path (PORCH-304 ac-3: the standard
// completion path fires no model dependency anywhere). A future edit that
// quietly grows either dependency into the standard setup path fails the
// build here.
const TORCH_FREE_SETUP_PATH = ["apps/server/src/services/bootstrap.service.ts", "apps/server/src/controllers/bootstrap.controller.ts", "apps/server/src/routes/system.routes.ts", "apps/server/src/controllers/setup.controller.ts", "apps/server/src/routes/setup.routes.ts", "packages/cli/src/bootstrap.mjs"];
const TORCH_FREE_SETUP_READ_SEAM = "apps/server/src/services/setup-progress.service.ts";
const torchFreeErrors = [];
for (const relFile of [...TORCH_FREE_SETUP_PATH, TORCH_FREE_SETUP_READ_SEAM]) {
  const file = join(repoRoot, relFile);
  if (!existsSync(file)) {
    torchFreeErrors.push(`the standard-setup-path file of record is missing: ${relFile}`);
    continue;
  }
  const text = readFileSync(file, "utf8");
  if (/torch/i.test(text)) {
    torchFreeErrors.push(`${relFile}: the standard setup path carries a Torch reference (PORCH-303 ac-6 pins it Torch-free)`);
  }
  if (/inference/i.test(text)) {
    torchFreeErrors.push(`${relFile}: the standard setup path carries a model-provider reference (PORCH-304 ac-3 pins the completion path model-free)`);
  }
  for (const [line, specifier] of text.split("\n").map((raw, i) => [i + 1, (raw.match(/(?:from|import)\s+["']([^"']+)["']/) ?? [])[1]])) {
    if (!specifier) continue;
    if (/^@porchlight\/agent\b/.test(specifier) || /^modules\/agent/.test(specifier) || /\.\.\/.*(modules\/agent)/.test(specifier)) {
      torchFreeErrors.push(`${relFile}:${line}: imports ${specifier} — the setup path imports no agent-module code (it wraps the shipped steps over HTTP)`);
    }
  }
}
errors.push(...torchFreeErrors.map((e) => `standard-setup-path Torch-free pin (PORCH-303 ac-6): ${e}`));

// PORCH-331: the Lux enablement family's single write-seam pin. The
// `agent_lux` collection (the one owner-governance doc family — the
// global doc plus one member-keyed doc per member) is assembled at exactly
// ONE site, and the flip audit rows are recorded ONLY inside LuxService's
// own setGlobal/setForMember writes — zero parallel write path, zero
// sidecar store anywhere on the Torch path or elsewhere. A future edit
// that opens a second Lux write path fails the build here.
function collectLuxScopeFiles() {
  const out = [];
  const stack = [join(repoRoot, "modules", "agent", "src"), join(repoRoot, "apps", "server", "src")];
  while (stack.length) {
    const dir = stack.pop();
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(file);
      else if (/\.(js|ts)$/.test(entry.name)) out.push(file);
    }
  }
  return out;
}
const LUX_SERVICE_FILE = join(repoRoot, "modules", "agent", "src", "services", "lux.service.js");
const luxErrors = [];
for (const file of collectLuxScopeFiles()) {
  if (file === LUX_SERVICE_FILE) continue;
  const where = rel(file);
  const text = readFileSync(file, "utf8");
  // modules/agent/src/assemble.js IS the one assembly site (the ONE LuxService over the ONE store).
  if (/collection\(\s*["']agent_lux["']/.test(text) && where !== "modules/agent/src/assemble.js") {
    luxErrors.push(`${where}: assembles the agent_lux collection — the ONE Lux store is assembled once in modules/agent/src/assemble.js (single write seam, PORCH-331)`);
  }
  if (/lux-global-flip|lux-member-flip/.test(text)) {
    luxErrors.push(`${where}: records or names the Lux flip audit types outside LuxService — every flip row is the LuxService's own audited write (single flip writer, PORCH-331)`);
  }
}
errors.push(...luxErrors.map((e) => `lux single-write-seam pin (PORCH-331): ${e}`));

// PORCH-349: the sign-in gate copy of record retired verbatim. Porchlight
// carries no sign-in mechanism anywhere (founding identity ruling: entry is
// server URL + invite code; the device is authenticated or it is not — no
// mid-session "please sign in" state exists to render). The copy's own
// render site was the member chat's send-refusal pane error; the string is
// now absent from the member chat client and the wire's conversation seams,
// and a future edit that re-introduces it fails the build here.
const RETIRED_SIGNIN_GATE_SCOPE = ["apps/web/src", "apps/server/src"];
const RETIRED_SIGNIN_GATE_COPY = "Sign in to send your agent a message.";
const signinGateErrors = [];
for (const dir of RETIRED_SIGNIN_GATE_SCOPE) {
  const stack = [join(repoRoot, ...dir.split("/"))];
  while (stack.length) {
    const current = stack.pop();
    if (!existsSync(current)) continue;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
      const file = join(current, entry.name);
      if (entry.isDirectory()) stack.push(file);
      else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
        if (readFileSync(file, "utf8").includes(RETIRED_SIGNIN_GATE_COPY)) {
          signinGateErrors.push(`${rel(file)}: carries the retired sign-in gate copy — Porchlight has no sign-in mechanism; the member chat names real states only (PORCH-349 ac-3)`);
        }
      }
    }
  }
}
errors.push(...signinGateErrors.map((e) => `retired sign-in gate copy pin (PORCH-349 ac-3): ${e}`));

if (errors.length) {
  console.error("\nREPOSITORY BOUNDARY VIOLATION:\n");
  for (const e of errors) console.error("  \u2717 " + e);
  console.error(
    "\nidentity and social MUST own their models separately and never import each other's internals.",
  );
  if (halScanErrors.length) {
    console.error(
      "\nOS frameworks and native bindings are importable ONLY inside packages/hal (PORCH-132 ac-2).",
    );
  }
  if (runtimeErrors.length) {
    console.error(
      "\nThe runtime package defines the generic tool interfaces and carries NO hub code; implementations and social connectors live in modules/agent (PORCH-189).",
    );
  }
  process.exit(1);
}

console.log(
  "boundary check passed: no cross-module imports or shared models; HAL isolation clean (no OS-framework usage outside packages/hal); runtime-package boundary clean (interfaces in the runtime package, hub implementations in the agent module)",
);
