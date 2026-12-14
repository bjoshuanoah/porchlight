import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

/**
 * Encrypted Matter fabric backup/restore (PORCH-185, 008 TS 1 "Matter
 * adapter contract": the hub's fabric material — root/intermediate CA,
 * controller operational certificate, commissioned peer records — is
 * provisioned and held hub-local by the matter.js SDK under the
 * controller's storage directory; this service turns that directory into
 * a single encrypted backup file and back).
 *
 * Custody law: the fabric never leaves the hub in the clear. A backup
 * file is AES-256-GCM sealed with a key derived (scrypt) from the
 * operator's `PORCHLIGHT_MATTER_BACKUP_KEY`; wrong keys and tampered
 * files refuse with plain language. Backups live wherever the operator
 * points `outFile`, written atomically at mode 0600 — never into an
 * application database and never to any cloud surface. If the fabric
 * material itself is lost with no backup, the recovery is to
 * re-commission the fleet onto a newly created Porchlight fabric (the
 * devices' other fabrics are never removed by Porchlight).
 *
 * The workflow is a hub-operator primitive: the Matter controller must be
 * stopped before a restore (MatterAdapter.close()); the next commission
 * re-hydrates the controller from the restored storage, and the
 * `matter:<peerId>` device bindings persist because the commissioned peer
 * records ride the backup.
 */

const FORMAT = "porchlight-matter-fabric-backup";
const VERSION = 1;
const MAGIC = Buffer.from("PFAB1\n");
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SCRYPT = { N: 1 << 14, r: 8, p: 1 }; // ~16 MiB derivation cost, inside Node's default scrypt memory cap
const MIN_KEY_CHARS = 16;

function deriveKey(key, salt) {
  return scryptSync(String(key ?? ""), salt, 32, SCRYPT);
}

function fail(code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

/** The operator's backup key, validated loudly — an unconfigured key never silently backs up fabric keys in the clear. */
export function fabricBackupKeyFromEnv(env = process.env) {
  const key = env.PORCHLIGHT_MATTER_BACKUP_KEY;
  if (typeof key !== "string" || key.length < MIN_KEY_CHARS) {
    throw fail("E_MATTER_BACKUP_KEY_REQUIRED", `Set PORCHLIGHT_MATTER_BACKUP_KEY to a strong secret (${MIN_KEY_CHARS}+ characters) before encrypting Matter fabric backups.`);
  }
  return key;
}

async function walkFiles(root, directory = "", files = []) {
  const entries = await readdir(directory ? join(root, directory) : root, { withFileTypes: true });
  for (const entry of entries) {
    const rel = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await walkFiles(root, rel, files);
      files.push({ path: rel, kind: "dir", mode: (await stat(join(root, rel))).mode & 0o777 });
    } else {
      files.push({
        path: rel,
        kind: "file",
        mode: (await stat(join(root, rel))).mode & 0o777,
        data: (await readFile(join(root, rel))).toString("base64"),
      });
    }
  }
  return files;
}

/** Path entries carry structure only; every path must be relative and inside the storage directory. */
function assertSafePath(rel) {
  if (typeof rel !== "string" || rel.length === 0 || rel.startsWith("/")
    || rel.split("/").some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw fail("E_MATTER_BACKUP_INVALID", "The backup file looks tampered — restore refused.");
  }
}

/**
 * Seal the controller's storage directory into one encrypted backup file.
 * Files ride in base64; the envelope is magic header + salt + IV +
 * GCM ciphertext (auth tag appended). Written atomically: a failed backup
 * never half-replaces the previous one.
 */
export async function exportFabricBackup({ storagePath, outFile, key, at = new Date().toISOString() } = {}) {
  if (typeof key !== "string" || key.length < MIN_KEY_CHARS) {
    throw fail("E_MATTER_BACKUP_KEY_REQUIRED", `A backup key of ${MIN_KEY_CHARS}+ characters is required — fabric material never leaves the hub in the clear.`);
  }
  const root = resolve(String(storagePath ?? ""));
  const rootStat = await stat(root).catch(() => null);
  if (!rootStat?.isDirectory()) {
    throw fail("E_MATTER_STORAGE_MISSING", "The Matter controller's storage directory does not exist yet — commission a device first, then back up.");
  }
  const files = await walkFiles(root);
  if (files.length === 0) {
    throw fail("E_MATTER_STORAGE_EMPTY", "The Matter controller's storage directory is empty — nothing to back up yet.");
  }
  const document = { format: FORMAT, version: VERSION, createdAt: at, root: root, files };
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(key, salt), iv);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(document), "utf8")),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  await mkdir(dirname(outFile), { recursive: true, mode: 0o700 });
  const temp = `${outFile}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, Buffer.concat([MAGIC, salt, iv, ciphertext]), { mode: 0o600 });
  await rename(temp, outFile);
  await chmod(outFile, 0o600);
  return { file: String(outFile), files: files.length, createdAt: at };
}

/** Open and authenticate a backup file; every failure mode reads as one plainly-worded invalid/tampered answer. */
async function unseal({ backupFile, key }) {
  const blob = await readFile(String(backupFile)).catch(() => {
    throw fail("E_MATTER_BACKUP_MISSING", "The Matter fabric backup file doesn't exist — point the restore at the backup the hub wrote.");
  });
  if (blob.length < MAGIC.length + SALT_BYTES + IV_BYTES + TAG_BYTES || !blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw fail("E_MATTER_BACKUP_INVALID", "That file isn't a Porchlight Matter fabric backup — restore refused.");
  }
  const salt = blob.subarray(MAGIC.length, MAGIC.length + SALT_BYTES);
  const iv = blob.subarray(MAGIC.length + SALT_BYTES, MAGIC.length + SALT_BYTES + IV_BYTES);
  const body = blob.subarray(MAGIC.length + SALT_BYTES + IV_BYTES);
  let decipher;
  try {
    decipher = createDecipheriv("aes-256-gcm", deriveKey(key, salt), iv);
    decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
    return JSON.parse(Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_BYTES)), decipher.final()]).toString("utf8"));
  } catch {
    throw fail("E_MATTER_BACKUP_INVALID", "The backup is wrong for this key or was tampered with — restore refused.");
  }
}

/**
 * Restore a sealed backup over the controller's storage directory. Stage,
 * swap, and clean in that order: the old directory moves aside first, the
 * staged tree renames in, and the aside copy is removed — a crash never
 * leaves the storage directory half-written (the aside copy survives for
 * inspection). The Matter controller must be closed before this runs;
 * the next commission rebuilds it from the restored material.
 */
export async function restoreFabricBackup({ backupFile, storagePath, key } = {}) {
  const document = await unseal({ backupFile, key });
  if (document?.format !== FORMAT || document?.version !== VERSION || !Array.isArray(document.files) || document.files.length === 0) {
    throw fail("E_MATTER_BACKUP_INVALID", "The backup file is not a Porchlight Matter fabric backup — restore refused.");
  }
  const root = resolve(String(storagePath ?? ""));
  const rootStat = await stat(root).catch(() => null);
  if (!rootStat?.isDirectory()) {
    throw fail("E_MATTER_STORAGE_MISSING", "The Matter controller's storage directory doesn't exist — run the hub once, then restore.");
  }
  const stage = `${root}.restore-${randomBytes(6).toString("hex")}`;
  const aside = `${root}.replaced-${randomBytes(6).toString("hex")}`;
  await mkdir(stage, { recursive: true, mode: 0o700 });
  for (const entry of document.files) {
    assertSafePath(entry.path);
    const target = resolve(root, entry.path);
    if (!target.startsWith(root + sep)) {
      throw fail("E_MATTER_BACKUP_INVALID", "The backup file looks tampered — restore refused.");
    }
    if (entry.kind === "dir") {
      await chmod(target, typeof entry.mode === "number" ? entry.mode & 0o777 : 0o700).catch(() => {});
      continue;
    }
    if (entry.data == null) throw fail("E_MATTER_BACKUP_INVALID", "The backup file looks tampered — restore refused.");
    const stageTarget = resolve(stage, entry.path);
    if (!stageTarget.startsWith(stage + sep)) {
      throw fail("E_MATTER_BACKUP_INVALID", "The backup file looks tampered — restore refused.");
    }
    await mkdir(dirnameSafe(stageTarget), { recursive: true, mode: 0o700 });
    await writeFile(stageTarget, Buffer.from(String(entry.data), "base64"), { mode: 0o600 });
    await chmod(stageTarget, (typeof entry.mode === "number" ? entry.mode & 0o777 : 0o600) | 0o600);
  }
  await chmod(stage, 0o700);
  await rename(root, aside);
  try {
    await rename(stage, root);
  } finally {
    await chmod(root, 0o700).catch(() => {});
  }
  await rm(aside, { recursive: true, force: true });
  return { storagePath: root, files: document.files.length, createdAt: document.createdAt ?? null };
}

function dirnameSafe(rel) {
  const index = rel.lastIndexOf("/");
  return index === -1 ? "." : rel.slice(0, index);
}
