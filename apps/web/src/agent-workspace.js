// PORCH-190: the member workspace's pure half — the same pure-module
// discipline the conversation state machine rides (agent-conversation.js):
// no socket, no DOM, no React import — node --test loads it without a
// loader. The JSX surfaces render these projections anywhere they are fed.
//
// Three concerns ride this module: (1) the project mirror of record — the
// member's files grouped under their projects, the groups in the server's
// newest-activity-first order (nothing re-guessed here), the files within
// a project settling by time; (2) the delivery row of record — a role:
// "tool" memory entry whose tool is workspace_deliver renders as a file
// row riding the conversation stream; (3) the intake attachment payload —
// the next conversation:send carries the landed file's path and nothing
// else.

/** The one tool whose tool entries render as file rows (delivery window —
 * the pane's generic tool row stays for every other tool). */
export const WORKSPACE_DELIVER_TOOL = "workspace_deliver";

/** The file's rendering name: the reference's own name-of-record — the
 * path's last segment. A path that carries no segment renders nothing. */
export function fileNameOf(path) {
  if (typeof path !== "string" || path.length === 0) return null;
  return path.split("/").filter(Boolean).at(-1) ?? null;
}

/**
 * The delivery-row fact of a role: "tool" memory entry with
 * `tool === "workspace_deliver"`: the file's workspace path and the
 * optional note ride the entry's args (the call's argument payload of
 * record). Every other tool — or a delivery entry without a nameable
 * path — returns null and stays the pane's generic tool row.
 * @returns {{ path: string, name: string, note: string | null } | null}
 */
export function workspaceDeliveryFile(entry) {
  if (entry?.role !== "tool" || entry?.tool !== WORKSPACE_DELIVER_TOOL) return null;
  let args = entry.args ?? null;
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { args = null; }
  }
  if (!args || typeof args !== "object") return null;
  const path = typeof args.path === "string" ? args.path : null;
  if (!path) return null;
  const name = fileNameOf(path) ?? fileNameOf(args.name ?? null);
  if (!name) return null;
  return {
    path,
    name,
    note: typeof args.note === "string" && args.note.trim().length > 0 ? args.note : null,
  };
}

/** One mirror file row as the surfaces render it: the server's own
 * projection fields only (path, name, at, size, mime, and the attributed
 * acting conversation's label where the row carries it) — nothing
 * invented. Rows without a renderable path are dropped, never guessed
 * into shape. */
function mirrorFileRow(file) {
  if (!file || typeof file !== "object" || typeof file.path !== "string" || !file.path) return null;
  return {
    path: file.path,
    name: typeof file.name === "string" && file.name ? file.name : fileNameOf(file.path) ?? "",
    at: typeof file.at === "string" ? file.at : null,
    size: Number.isFinite(file.size) ? file.size : null,
    mime: typeof file.mime === "string" ? file.mime : null,
    sessionLabel: typeof file.sessionLabel === "string" && file.sessionLabel ? file.sessionLabel : null,
  };
}

function sortedFiles(files) {
  return (Array.isArray(files) ? files : [])
    .map(mirrorFileRow)
    .filter(Boolean)
    .sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")) || a.name.localeCompare(b.name));
}

/**
 * The project mirror of record (GET /agent/me/workspace/mirror, PORCH-213)
 * as the browser's render projection. The server already groups and
 * orders — the projects render newest-activity-first and stay exactly as
 * read; the files within a project settle by time (newest first) so a
 * delivered file lands where the member just looked. Files whose
 * attribution cannot resolve ride the ONE unfiled bucket, in the same
 * time order — nothing is dropped, nothing is double-claimed.
 * @returns {{ projects: Array, unfiled: Array }}
 */
export function workspaceMirrorFromRead(read) {
  const projects = (Array.isArray(read?.projects) ? read.projects : [])
    .filter((row) => row && typeof row === "object" && typeof row.id === "string" && row.id)
    .map((row) => ({
      id: row.id,
      name: typeof row.name === "string" && row.name ? row.name : null,
      files: sortedFiles(row.files),
    }));
  const unfiled = sortedFiles(read?.unfiled);
  return { projects, unfiled };
}

/** All mirror file rows in one list (the private-eyes sweep: the browser
 * renders view and download on EVERY row — projects and unfiled alike). */
export function mirrorFileRows(mirror) {
  const projects = Array.isArray(mirror?.projects) ? mirror.projects : [];
  return [...projects.flatMap((row) => row.files), ...(Array.isArray(mirror?.unfiled) ? mirror.unfiled : [])];
}

/** Any empty shape renders the honest empty state (the never-silent law). */
export function mirrorIsEmpty(mirror) {
  return mirrorFileRows(mirror).length === 0;
}

/**
 * The intake answer (POST /agent/me/workspace/files) as the pending
 * attachment of record: the pane keeps the landed file's `file.path` (and
 * its name for the chip) and composes it into the NEXT conversation:send.
 * A refusal answer builds no attachment.
 * @returns {{ name: string, path: string } | null}
 */
export function attachmentFromIntake(answer) {
  const file = answer?.file;
  if (!file || typeof file !== "object" || typeof file.path !== "string" || !file.path) return null;
  return {
    path: file.path,
    name: typeof file.name === "string" && file.name ? file.name : fileNameOf(file.path) ?? "",
  };
}

/**
 * The conversation:send attachment payload: the landed workspace path and
 * NOTHING else (the socket seam passes it through unchanged). A pending
 * attachment without a path — a refused intake, a cleared chip — sends
 * nothing.
 * @returns {{ path: string } | null}
 */
export function attachmentPayloadOf(attachment) {
  if (!attachment || typeof attachment !== "object") return null;
  if (typeof attachment.path !== "string" || attachment.path.length === 0) return null;
  return { path: attachment.path };
}

/** The plain-language rendering copy of parse refusals (the intake's
 * optional parseRefused envelope): the server's own message verbatim —
 * never an invented stand-in. */
export function parseRefusalCopy(intakeAnswer) {
  const row = intakeAnswer?.parseRefused;
  if (!row || typeof row !== "object") return null;
  return typeof row.message === "string" && row.message.trim().length > 0 ? row.message : null;
}

/** The byte scale naming law: whole-byte numbers under the round unit
 * steps ride the decimal scale the browser files ride. Pure. */
export function bytesCopy(n) {
  if (!Number.isFinite(n) || n == null || n < 0) return "";
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1).replace(/\.0$/, "") : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, "") : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb < 10 ? gb.toFixed(1).replace(/\.0$/, "") : Math.round(gb)} GB`;
}

/** One governance row's usage line: the numbers only — usage against the
 * quota, named plainly; an unquantified member says so instead of a zero. */
export function quotaUsageLine(row) {
  const used = bytesCopy(row?.usedBytes);
  if (!used) return "No files yet";
  const quota = row?.quotaBytes;
  if (quota === null || quota === undefined) {
    return `${used} used — no quota set`;
  }
  return `${used} of ${bytesCopy(quota)} used`;
}

/** The quota edit field's commit value: a positive byte quota or a clear
 * (null) from a cleared field. Anything else is not a valid edit. Pure.
 * @returns {number | null | undefined} — undefined is "not an edit" */
export function quotaByteValue(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed.length === 0) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}
