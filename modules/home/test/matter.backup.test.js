// PORCH-185: the Matter fabric's encrypted custody — 008 TS 1 ("Matter
// adapter contract", the [Assumed until documented] clause). The backup of
// record seals the controller's hub-local storage directory AES-256-GCM;
// this suite pins the round-trip, the refusal classes, and the restore's
// file-for-file fidelity (bytes, permissions, no leftovers), plus the
// operator key's validation law.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exportFabricBackup, fabricBackupKeyFromEnv, restoreFabricBackup } from "../src/services/matter.backup.js";
import { scryptSync } from "node:crypto";

const KEY = "back-up-pass-phrase-32b";

/** Mirror matter.backup.js's derivation: a validly-sealed but malicious document still fails the path check. */
function scryptKey(key, salt) {
  return scryptSync(key, salt, 32, { N: 1 << 14, r: 8, p: 1 });
}

async function storageFixture() {
  const root = await mkdtemp(join(tmpdir(), "pfab-src-"));
  const storagePath = join(root, "matter", "porchlight-controller");
  await mkdir(join(storagePath, "fabrics"), { recursive: true, mode: 0o700 });
  await mkdir(join(storagePath, "peers"), { mode: 0o700 });
  await writeFile(join(storagePath, "fabrics", "root-key.json"), JSON.stringify({ fabric: "keys" }), { mode: 0o600 });
  await writeFile(join(storagePath, "peers", "docked-2026.json"), JSON.stringify({ peerId: "peer-1" }), { mode: 0o600 });
  await writeFile(join(storagePath, "controller.json"), JSON.stringify({ vendor: "Porchlight", vendorId: 0xfff2 }), { mode: 0o600 });
  return { root, storagePath };
}

/** Recursive listing as {path, isDir, mode, data} rows, storage-directory relative. */
async function tree(root) {
  const rows = [];
  async function walk(rel) {
    const entries = await readdir(rel ? join(root, rel) : root, { withFileTypes: true });
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        rows.push({ path: child, isDir: true, mode: (await stat(join(root, child))).mode & 0o777 });
        await walk(child);
      } else {
        rows.push({ path: child, isDir: false, mode: (await stat(join(root, child))).mode & 0o777, data: (await readFile(join(root, child))).toString("utf8") });
      }
    }
  }
  await walk("");
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}

test("the fabric backup round-trips file-for-file — bytes, permissions, and the directory structure", async () => {
  const { root, storagePath } = await storageFixture();
  const outFile = join(root, "backups", "porchlight-fabric.pfab");
  const summary = await exportFabricBackup({ storagePath, outFile, key: KEY, at: "2026-12-13T12:00:00Z" });
  assert.equal(summary.files, (await tree(storagePath)).length, "every file rode the backup");
  assert.equal(summary.createdAt, "2026-12-13T12:00:00Z");
  const blob = (await stat(outFile)).mode & 0o777;
  assert.equal(blob, 0o600, "the backup file is owner-only readable");
  assert.equal(((await stat(join(root, "backups"))).mode & 0o777) & 0o077, 0, "no group/world bits on the backup directory");

  // Tamper-check the plaintext absence: the fabric keys must not appear
  // anywhere in the sealed file.
  const sealed = (await readFile(outFile)).toString("latin1");
  assert.ok(!sealed.includes("fabric"), "fabric key bytes never ride the file in the clear");

  // Mutate the live storage, then restore: the restore is the state change
  // of record and lands the backed-up content exactly.
  await writeFile(join(storagePath, "controller.json"), JSON.stringify({ vendor: "other", vendorId: 1 }), { mode: 0o600 });
  await writeFile(join(storagePath, "leftover.txt"), "not from the backup", { mode: 0o600 });
  const restored = await restoreFabricBackup({ backupFile: outFile, storagePath, key: KEY });
  assert.equal(restored.files, summary.files, "every file and directory rode both ways");
  const rows = await tree(storagePath);
  assert.equal(rows.length, restored.files);
  const rootKey = rows.find((row) => row.path === "fabrics/root-key.json");
  assert.deepEqual(JSON.parse(rootKey.data), { fabric: "keys" }, "the fabric keys round-trip byte-for-byte");
  assert.equal(rootKey.mode, 0o600, "permissions ride the backup");
  assert.equal(rows.find((row) => row.path === "leftover.txt"), undefined, "a restore replaces the directory — nothing stale survives");
  await rm(root, { recursive: true, force: true });
});

test("the sealed backup refuses the wrong key, and a tampered file reads plainly refused", async () => {
  const { root, storagePath } = await storageFixture();
  const outFile = join(root, "fabric.pfab");
  await exportFabricBackup({ storagePath, outFile, key: KEY });
  await assert.rejects(
    () => restoreFabricBackup({ backupFile: outFile, storagePath, key: "a-different-pass-phrase" }),
    (error) => error.code === "E_MATTER_BACKUP_INVALID" && /wrong for this key or was tampered/.test(error.message),
  );
  // Flip one byte in the sealed body → tamper → the same refusal class.
  const bytes = await readFile(outFile);
  bytes[bytes.length - 5] ^= 0xff;
  await writeFile(outFile, bytes);
  await assert.rejects(
    () => restoreFabricBackup({ backupFile: outFile, storagePath, key: KEY }),
    (error) => error.code === "E_MATTER_BACKUP_INVALID",
  );
  await rm(root, { recursive: true, force: true });
});

test("the backup path refuses what it cannot honestly do — no key, no storage, and a pre-replace half-write never lands", async () => {
  const { root, storagePath } = await storageFixture();
  const outFile = join(root, "fabric.pfab");
  await assert.rejects(
    () => exportFabricBackup({ storagePath, outFile, key: "short" }),
    (error) => error.code === "E_MATTER_BACKUP_KEY_REQUIRED" && /16\+ characters/.test(error.message),
  );
  await assert.rejects(
    () => exportFabricBackup({ storagePath: join(root, "not-there"), outFile, key: KEY }),
    (error) => error.code === "E_MATTER_STORAGE_MISSING",
  );
  await assert.rejects(
    () => restoreFabricBackup({ backupFile: join(root, "absent.pfab"), storagePath, key: KEY }),
    (error) => error.code === "E_MATTER_BACKUP_MISSING" && /doesn't exist/.test(error.message),
  );
  // A path-traversal entry in a hand-corrupted document (the same key, so
  // decryption succeeds) must refuse before anything is written.
  const { createCipheriv, randomBytes } = await import("node:crypto");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", scryptKey(KEY, salt), iv);
  const document = JSON.stringify({ format: "porchlight-matter-fabric-backup", version: 1, createdAt: "2026-12-13T12:00:00Z", files: [{ path: "../escape.json", kind: "file", mode: 0o600, data: "e30=" }] });
  const sealed = Buffer.concat([
    Buffer.from("PFAB1\n", "latin1"), salt, iv,
    cipher.update(Buffer.from(document, "utf8")), cipher.final(), cipher.getAuthTag(),
  ]);
  const evil = join(root, "evil.pfab");
  await writeFile(evil, sealed, { mode: 0o600 });
  const before = await tree(storagePath);
  await assert.rejects(
    () => restoreFabricBackup({ backupFile: evil, storagePath, key: KEY }),
    (error) => error.code === "E_MATTER_BACKUP_INVALID" && /tampered/.test(error.message),
  );
  assert.deepEqual(await tree(storagePath), before, "the live storage directory is untouched by the refusal");
  await rm(root, { recursive: true, force: true });
});

test("the operator's backup key comes from PORCHLIGHT_MATTER_BACKUP_KEY and refuses to be absent or too short", () => {
  assert.equal(fabricBackupKeyFromEnv({ PORCHLIGHT_MATTER_BACKUP_KEY: "long-enough-secret-phrase" }), "long-enough-secret-phrase");
  assert.throws(() => fabricBackupKeyFromEnv({}), /Set PORCHLIGHT_MATTER_BACKUP_KEY/);
  assert.throws(() => fabricBackupKeyFromEnv({ PORCHLIGHT_MATTER_BACKUP_KEY: "short" }), /16\+ characters/);
});
