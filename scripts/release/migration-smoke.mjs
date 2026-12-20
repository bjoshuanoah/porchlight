#!/usr/bin/env node
// migration-smoke.mjs — the migration-class release gate (PORCH-295 ac-2, ac-3).
//
// Fresh installs never run migrations, which is why the 3-OS matrix passed
// the 1.0.1 cut while the field crashed: the 1.0.1 update-time data migration
// died on Brian's Mac loading pdfjs-dist, whose @napi-rs/canvas binding had
// folded into the payload with the pack runner's Linux trees only. This gate
// exercises the class explicitly, on the OS it runs on, against the INSTALLED
// cut:
//   1. the entry import of record: the installed @porchlight/server entry in
//      --migrate mode loads its whole import graph (the pdf chain pdf-parse →
//      pdfjs-dist → @napi-rs/canvas rides it statically) and reaches its
//      config guard — the exact 1.0.1 crash point — refusing only with the
//      plain no-config error;
//   2. the pdf/canvas exercise of record: the workspace parse seam from the
//      installed tree parses a small PDF with pdfjs-dist + @napi-rs/canvas
//      resolved from the target's own install tree;
//   3. a representative data migration: the jobs-engine-cutover step of
//      record copies seeded legacy member_jobs rows into the engine's jobs
//      collection through the hub's own migration runner and store adapter
//      (Mongo from mongodb-memory-server-core, the installed tree's own dep),
//      retires the retired source collection, and the ledger records the
//      step once-only (a re-run finds the pending set empty).
//
// Usage: node scripts/release/migration-smoke.mjs --pkg <porchlight-package-dir>
//        node scripts/release/migration-smoke.mjs              (resolves the
//        globally installed porchlight via `npm root -g`)

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";

const args = process.argv.slice(2);
let pkgFlag = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--pkg") pkgFlag = args[i + 1];
}

function fail(message) {
  process.stderr.write(`migration smoke FAILED (${process.platform}/${process.arch}): ${message}\n`);
  process.exit(1);
}

let porchlightRoot = pkgFlag ?? null;
if (porchlightRoot === null) {
  // Windows: Node ≥24 hardening rejects spawnSync of a .cmd/.bat without a
  // shell (the class media-smoke hit on the first windows legs, PORCH-071) —
  // spawn through the shell there; args are fixed literals so the shell adds
  // no quoting surface. POSIX keeps the direct spawn.
  const npmRoot = spawnSync("npm", ["root", "-g"], { encoding: "utf8", shell: process.platform === "win32" });
  const globalRoot = String(npmRoot.stdout ?? "").trim();
  porchlightRoot = globalRoot ? join(globalRoot, "porchlight") : null;
  if (!globalRoot || !porchlightRoot) fail("could not resolve the globally installed porchlight tree (pass --pkg <dir>)");
}
if (!readFileSyncSafe(join(porchlightRoot, "package.json"))) {
  fail(`no porchlight package tree at ${porchlightRoot}`);
}

function readFileSyncSafe(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

const serverDist = join(porchlightRoot, "node_modules", "@porchlight", "server", "dist");
const serverEntry = join(serverDist, "index.js");
if (!readFileSyncSafe(serverEntry)) {
  fail(`the installed cut carries no @porchlight/server dist entry at ${serverEntry}`);
}

// ---- 1. the entry import of record ------------------------------------------
// The --migrate entry must LOAD its whole import graph on this OS — the class
// of machinery the 1.0.1 field update ran at update time. With an empty
// PORCHLIGHT_HOME the runner has no config to run against and refuses with
// its plain-language guard; reaching that guard (exit 1, the exact message)
// proves the import graph — pdf-parse through pdfjs-dist through
// @napi-rs/canvas — loaded with every native binding resolved from this
// target's install tree. A crash or a different refusal here means the
// platform closure of this OS is incomplete in the installed cut.
const importHome = mkdtempSync(join(tmpdir(), "porch-migration-import-"));
try {
  const imported = spawnSync(process.execPath, [serverEntry, "--migrate"], {
    encoding: "utf8",
    env: { ...process.env, PORCHLIGHT_HOME: importHome },
    maxBuffer: 8 * 1024 * 1024,
  });
  const stderr = String(imported.stderr ?? "");
  if (imported.status !== 1 || !stderr.includes("No porchlight runtime config")) {
    fail(
      `the installed cut's --migrate entry did not reach its config guard (exit ${imported.status}) — ` +
        `the whole import graph, the pdf chain through @napi-rs/canvas included, must load on ${process.platform}: ` +
        (stderr.trim() || String(imported.stdout ?? "").trim() || "no output"),
    );
  }
  process.stdout.write(
    `entry import OK: the --migrate import graph loaded on ${process.platform}, reaching the plain no-config guard\n`,
  );
} finally {
  rmSync(importHome, { recursive: true, force: true });
}

// ---- the installed closure's own modules ------------------------------------
const { createRequire } = await import("node:module");
const requireFromInstall = createRequire(join(porchlightRoot, "package.json"));
const migrationService = await import(pathToFileURL(join(serverDist, "services", "migration.service.js")).href);
const migrationsCatalog = await import(pathToFileURL(join(serverDist, "services", "migrations", "index.js")).href);
const storeAdapter = await import(pathToFileURL(join(serverDist, "store-adapter.js")).href);
const workspaceParse = await import(
  pathToFileURL(join(porchlightRoot, "node_modules", "@porchlight", "agent", "src", "services", "workspace-parse.js")).href
);
const { MongoClient } = requireFromInstall("mongodb");
const memoryServerModule = requireFromInstall("mongodb-memory-server-core");
const MongoMemoryServer = memoryServerModule.MongoMemoryServer ?? memoryServerModule.default?.MongoMemoryServer;
if (typeof MongoMemoryServer !== "function") fail("mongodb-memory-server-core exposes no MongoMemoryServer from the installed tree");

// ---- 2. the pdf/canvas exercise of record -----------------------------------
// parsePdf runs pdfjs-dist through @napi-rs/canvas from THIS OS's install
// tree — the exact load that died at the 1.0.1 field update.
function minimalPdfBytes(text) {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

const pdfText = "hello from the porch migration smoke";
let pdfResult;
try {
  pdfResult = await workspaceParse.parsePdf(minimalPdfBytes(pdfText));
} catch (error) {
  fail(
    `the workspace parse seam could not read a small PDF on ${process.platform} — ` +
      `pdfjs-dist/@napi-rs/canvas must run from the target's own install tree (the 1.0.1 crash class): ` +
      (error?.message ?? String(error)),
  );
}
if (!pdfResult?.text || !String(pdfResult.text).includes("porch migration smoke") || pdfResult.pages !== 1) {
  fail(`the pdf exercise of record parsed the wrong content (${JSON.stringify(pdfResult)})`);
}
process.stdout.write(`pdf exercise OK: parsePdf read 1 page of pdfjs/canvas-rendered text on ${process.platform}\n`);

// ---- 3. the representative data migration of record --------------------------
// jobs-engine-cutover (v2): legacy member_jobs rows copy into the engine's
// jobs collection, the retired source collection dies, and the hub's ledger
// records the step once-only.
const release = migrationService.runtimeReleaseVersion();
if (!release) fail("the installed tree's migration runner sees no release version");

const memoryServer = await MongoMemoryServer.create({ instance: { dbName: "porchlight-migration-smoke", ip: "127.0.0.1" } });
const mongoClient = new MongoClient(memoryServer.getUri(), { serverSelectionTimeoutMS: 30_000 });
try {
  await mongoClient.connect();
  const db = mongoClient.db();
  const now = "2026-01-01T00:00:00.000Z";
  const legacyRows = [
    {
      _id: "smoke-reminder",
      memberId: "smoke-member",
      kind: "reminder",
      prompt: "Water the porch plants before noon.",
      nextRunAt: "2027-06-01T12:00:00.000Z",
      timezone: "UTC",
      active: true,
      conversationId: "smoke-conv",
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: "smoke-recurring",
      memberId: "smoke-member",
      kind: "recurring",
      prompt: "Check the hub dashboard.",
      schedule: "every 6 hours",
      timezone: null,
      active: true,
      conversationId: "smoke-conv",
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: "smoke-recurring-paused",
      memberId: "smoke-member",
      kind: "recurring",
      prompt: "Turn on the porch light.",
      schedule: "daily at 09:30",
      timezone: "America/New_York",
      active: false,
      conversationId: "smoke-conv",
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: "smoke-recurring-lost",
      memberId: "smoke-member",
      kind: "recurring",
      prompt: "Water the garden weekly.",
      schedule: "the third frost of winter",
      timezone: null,
      active: true,
      conversationId: "smoke-conv",
      createdAt: now,
      updatedAt: now,
    },
  ];
  const seed = storeAdapter.mongoMigrationStore(db);
  for (const row of legacyRows) await seed.collection("member_jobs").insertOne(row);
  const outcome = await migrationService.runHubMigrations({
    store: seed,
    release,
    log: (line) => process.stderr.write(`${line}\n`),
  });
  const cutover = (outcome.applied ?? []).filter((applied) => Number(applied.version) === 2);
  if (cutover.length !== 1) {
    fail(`the jobs-engine-cutover step did not apply exactly once (applied: ${(outcome.applied ?? []).map((a) => `v${a.version} ${a.name}`).join(", ") || "none"})`);
  }
  const counts = cutover[0].outcome ?? {};
  if (Number(counts.read) !== legacyRows.length || Number(counts.written) !== legacyRows.length || Number(counts.collisions) !== 0) {
    fail(`the jobs-engine-cutover outcome is wrong: read=${counts.read} written=${counts.written} collisions=${counts.collisions}, want ${legacyRows.length}/${legacyRows.length}/0`);
  }
  const memberJobs = await db.collection("member_jobs").countDocuments();
  const jobRows = await db.collection("jobs").find({}).toArray();
  if (memberJobs !== 0) fail(`the retired member_jobs collection still carries ${memberJobs} row(s) — the cutover never retired the source`);
  if (jobRows.length !== legacyRows.length) fail(`the jobs engine carries ${jobRows.length} row(s), want ${legacyRows.length}`);
  const byId = new Map(jobRows.map((row) => [String(row._id), row]));
  const reminder = byId.get("smoke-reminder");
  const recurring = byId.get("smoke-recurring");
  const paused = byId.get("smoke-recurring-paused");
  const lost = byId.get("smoke-recurring-lost");
  for (const row of ["smoke-reminder", "smoke-recurring", "smoke-recurring-paused", "smoke-recurring-lost"]) {
    if (!byId.has(row)) fail(`the jobs engine never copied ${row}`);
  }
  const shapeFailures = [];
  if (reminder.ownerId !== "smoke-member" || reminder.kind !== "scheduled" || reminder.action?.type !== "reminder") {
    shapeFailures.push("smoke-reminder (owner/kind/action mapping)");
  }
  if (recurring.action?.type !== "agent-check" || recurring.schedule?.spec?.class !== "interval" || Number(recurring.schedule?.spec?.hours) !== 6) {
    shapeFailures.push("smoke-recurring (agent-check + structured interval spec)");
  }
  if (paused.schedule?.spec?.class !== "daily" || paused.schedule?.spec?.time !== "09:30" || paused.schedule?.tz !== "America/New_York") {
    shapeFailures.push("smoke-recurring-paused (structured daily spec + tz)");
  }
  if (lost.schedule?.spec !== null) shapeFailures.push("smoke-recurring-lost (the unreadable legacy spec must clear, never invent)");
  for (const row of [reminder, recurring, paused, lost]) {
    if (row.origin?.via !== "member-jobs-surface") shapeFailures.push(`${String(row._id)} (origin of record)`);
  }
  if (shapeFailures.length > 0) fail(`the cutover's field mapping of record broke: ${shapeFailures.join("; ")}`);
  const ledgerRows = await db.collection(migrationService.MIGRATION_LEDGER_COLLECTION).find({}).toArray();
  const ledgerVersions = new Set(ledgerRows.map((row) => Number(row.version)));
  if (!ledgerVersions.has(2)) fail("the hub's migration ledger never recorded the applied cutover step");
  const rerun = await migrationService.runHubMigrations({ store: seed, release, log: () => {} });
  if ((rerun.applied ?? []).length !== 0) {
    fail(`the migration ledger's once-only law broke: the re-run applied ${(rerun.applied ?? []).map((a) => `v${a.version}`).join(", ")}`);
  }
  process.stdout.write(
    `migration OK (release ${release}): ${outcome.applied.length} step(s) applied — the cutover copied ${legacyRows.length} legacy member_jobs row(s) into the jobs engine, ` +
      `retired the source, and the ledger's once-only law held on the re-run\n`,
  );
} finally {
  await mongoClient.close().catch(() => {});
  await memoryServer.stop().catch(() => {});
}

process.stdout.write(
  `migration smoke OK (${process.platform}/${process.arch}): entry import + pdf exercise + jobs-engine-cutover data migration all green on the installed cut at ${porchlightRoot}\n`,
);
