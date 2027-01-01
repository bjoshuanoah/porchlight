// PORCH-190, amended PORCH-239: the member workspace's pure half — the
// same pure-module discipline the conversation state machine rides
// (agent-conversation.js): no socket, no DOM, no React import — node
// --test loads it without a loader. The JSX surfaces render these
// projections anywhere they are fed.
//
// The concerns ride this module: (1) the standard file browser's render
// tree (PORCH-239) — the REAL folder tree over the tree read's entries
// (the store never reorganizes; the tree IS the agent's real paths), the
// bare-row render names, and the per-file-type family kinds; (2) the
// persisted folder-expansion state (client-local per member and surface
// origin); (3) the delivery row of record — a role:"tool" memory entry
// whose tool is workspace_deliver renders as a file row riding the
// conversation stream; (4) the intake attachment payload — the next
// conversation:send carries the landed file's path and nothing else.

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

/* ─────────────── the standard browser's render tree (PORCH-239) ────────────── */

/** The bare-row render name of record: the file's name WITHOUT its
 * extension — the stem before the last dot when that dot is a real
 * separator (a leading-dot name like ".gitignore" renders whole). */
export function renderNameOf(name) {
  if (typeof name !== "string" || name.length === 0) return "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return name;
  return name.slice(0, dot);
}

/** The row's file-type family of record — ONE prefix icon per family, a
 * generic file icon for the unknown (never a broken image, never a
 * fetch: the icons ride the app's own bundle). Mime decides; the
 * extension settles the unknowns. */
export function fileIconKindOf(entry) {
  const name = typeof entry?.name === "string" ? entry.name : "";
  const mime = typeof entry?.mime === "string" ? entry.mime : "";
  const dot = name.lastIndexOf(".");
  const ext = dot > -1 ? name.slice(dot).toLowerCase() : "";
  if (mime.startsWith("image/") || [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"].includes(ext)) return "image";
  if (mime.startsWith("video/") || [".mp4", ".mov", ".webm", ".m4v", ".mkv"].includes(ext)) return "video";
  if (mime.startsWith("audio/") || [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".flac", ".opus"].includes(ext)) return "audio";
  if (mime === "application/pdf" || ext === ".pdf") return "pdf";
  if (mime.includes("spreadsheet") || mime.includes("ms-excel") || ext === ".xlsx" || ext === ".xls" || ext === ".csv") return "sheet";
  if (mime === "application/zip" || ext === ".zip") return "archive";
  if (["application/json", "text/csv"].includes(mime) || [".json", ".js", ".ts", ".py", ".css", ".html", ".htm", ".xml", ".yml", ".yaml", ".sh"].includes(ext)) return "code";
  if (mime.startsWith("text/") || [".txt", ".md", ".rtf"].includes(ext)) return "doc";
  return "file";
}

/** The html family of record (PORCH-240): the served-live family — a page
 * the member's own browser renders in a new tab at its member-scoped URL
 * with its references resolving natively (never a blob source dump). */
export function isHtmlFamilyOf(entry) {
  const mime = typeof entry?.mime === "string" ? entry.mime : "";
  if (mime === "text/html") return true;
  const name = typeof entry?.rawName === "string" ? entry.rawName : (typeof entry?.path === "string" ? entry.path.split("/").at(-1) ?? "" : "");
  return /\.(html|htm)$/i.test(name);
}

/** One entry normalized from the tree read (GET /agent/me/workspace/tree):
 * the server's own projection fields only — nothing invented; rows
 * without a renderable path are dropped, never guessed into shape. */
function treeEntryOf(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.path !== "string" || !entry.path) return null;
  const kind = entry.kind === "dir" ? "dir" : "file";
  const rawName = typeof entry.name === "string" && entry.name ? entry.name : (entry.path.split("/").filter(Boolean).at(-1) ?? "");
  const provenance = entry.provenance && typeof entry.provenance === "object"
    ? {
        label: typeof entry.provenance.label === "string" && entry.provenance.label ? entry.provenance.label : null,
        via: typeof entry.provenance.via === "string" ? entry.provenance.via : null,
        at: typeof entry.provenance.at === "string" ? entry.provenance.at : null,
      }
    : null;
  return {
    path: entry.path,
    kind,
    rawName,
    name: kind === "file" ? renderNameOf(rawName) : rawName,
    size: kind === "file" && Number.isFinite(entry.size) ? entry.size : null,
    at: typeof entry.at === "string" ? entry.at : null,
    mime: kind === "file" && typeof entry.mime === "string" ? entry.mime : null,
    provenance,
    // PORCH-248: the fading presentation of a row that just left — a
    // render-only mark the panel's ghost rows ride (never real data).
    ...(entry.ghost === true ? { ghost: true } : {}),
  };
}

/**
 * The standard browser's render tree of record: the REAL folder tree over
 * the read's entries — folders carry their children (files render inside
 * their real folders), the store never reorganizes, and no second
 * hierarchy is invented (this composes the tree exactly as the paths
 * hold it). Order settles per level: folders first, then files, each by
 * display name. A folder node carries the count of the files beneath it
 * (any depth) — meta only, never a row.
 * @returns {Array<object>} the root-level nodes
 */
export function workspaceTreeNodes(entries) {
  const normalized = (Array.isArray(entries) ? entries : []).map(treeEntryOf).filter(Boolean);
  const dirByPath = new Map(); // dir path → node
  const rootNodes = [];
  const ensureDir = (path, rawName) => {
    if (dirByPath.has(path)) return dirByPath.get(path);
    const parentPath = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const node = { path, kind: "dir", rawName, name: rawName, children: [] };
    dirByPath.set(path, node);
    if (parentPath) ensureDir(parentPath, parentPath.split("/").filter(Boolean).at(-1)).children.push(node);
    else rootNodes.push(node);
    return node;
  };
  for (const entry of normalized) {
    if (entry.kind === "dir") ensureDir(entry.path, entry.rawName);
    else {
      const parentPath = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
      if (parentPath) ensureDir(parentPath, parentPath.split("/").filter(Boolean).at(-1)).children.push(entry);
      else rootNodes.push(entry);
    }
  }
  const sortLevel = (nodes) => {
    nodes.sort((a, b) => (a.kind === b.kind ? String(a.name).localeCompare(String(b.name)) : a.kind === "dir" ? -1 : 1));
    for (const node of nodes) if (node.kind === "dir") sortLevel(node.children);
  };
  sortLevel(rootNodes);
  const fileCountOf = (node) => {
    let count = 0;
    for (const child of node.children) count += child.kind === "file" ? 1 : fileCountOf(child);
    return count;
  };
  for (const node of dirByPath.values()) node.fileCount = fileCountOf(node);
  return rootNodes;
}

/** Every file node in one list (the sweep: rows render bare — icon and
 * name only — everywhere in the tree). */
export function treeFileNodes(nodes) {
  const files = [];
  const walk = (level) => {
    for (const node of level ?? []) {
      if (node.kind === "file") files.push(node);
      else walk(node.children);
    }
  };
  walk(nodes);
  return files;
}

/** The honest empty state: a tree with no file rows renders empty — a
 * structure of empty folders is not a workspace of files. */
export function treeIsEmpty(nodes) {
  return treeFileNodes(nodes).length === 0;
}

/* ─────────────── the live in-place tree update (PORCH-248) ─────────────− */

/**
 * One workspace.change envelope applied to the tree read's entries IN
 * PLACE (the animated-tree law, Brian, Dec 17, 2026: the tree updates at
 * the affected node on the event — never a poll, never a full refetch).
 * Pure: the input array is never mutated; the next entries array returns
 * with the animation targets the row render reads.
 *
 * - added: the envelope's own kind of record decides (the write and the
 *   dir-seed envelopes carry kind). An envelope without a kind lands
 *   nothing — the store's real tree read stays the truth, never a guess.
 * - edited: the row at the path takes the envelope's size/mime/time meta,
 *   its provenance carrying through (read-time attribution follows the
 *   next full read).
 * - removed: the row at the path drops (its subtree prefix as guard — a
 *   removal is a file; a folder never removes by envelope).
 * - renamed: the row at `from` re-derives at `to` (name and render name
 *   follow the new path; the file's own meta carries — bytes never ride
 *   the event). A directory rename re-homes EVERY descendant path with
 *   the prefix rewrite — the subtree lands under the new name on the one
 *   event, exactly as the seam's move carried it on disk.
 *
 * @returns {{ entries: Array<object>, arrived: Array<string>, left: Array<string>, changed: boolean }}
 */
export function entriesAfterEnvelope(entries, envelope) {
  const current = (Array.isArray(entries) ? entries : []).filter(
    (entry) => entry && typeof entry === "object" && typeof entry.path === "string" && entry.path,
  );
  const action = typeof envelope?.action === "string" ? envelope.action : "";
  const path = typeof envelope?.path === "string" ? envelope.path : "";
  const arrived = [];
  const left = [];
  const entryRowOf = (newPath, kind) => {
    const rawName = newPath.split("/").filter(Boolean).at(-1) ?? "";
    return kind === "dir"
      ? { path: newPath, kind: "dir", rawName, name: rawName }
      : {
          path: newPath,
          kind: "file",
          rawName,
          name: renderNameOf(rawName),
          size: Number.isFinite(envelope?.bytes) ? envelope.bytes : null,
          at: typeof envelope?.at === "string" && envelope.at ? envelope.at : null,
          mime: typeof envelope?.mime === "string" && envelope.mime ? envelope.mime : null,
          provenance: null,
        };
  };
  const renamedRowOf = (entry, newPath) => {
    const rawName = newPath.split("/").filter(Boolean).at(-1) ?? "";
    if (entry.kind === "dir") return { ...entry, path: newPath, rawName, name: rawName };
    return { ...entry, path: newPath, rawName, name: renderNameOf(rawName) };
  };
  const unchanged = { entries: current, arrived, left, changed: false };
  if ((action === "added" || action === "edited") && !path) return unchanged;
  if (action === "added" || action === "edited") {
    const existing = current.filter((entry) => entry.path === path);
    const kind = envelope?.kind === "dir" || envelope?.kind === "file"
      ? envelope.kind
      : (existing.length === 1 && existing[0].kind) || null;
    if (!kind) return unchanged; // no kind of record: the never-guess law
    const next = current.filter((entry) => entry.path !== path);
    if (action === "edited" && existing.length === 1) {
      const row = existing[0];
      next.push({
        ...row,
        size: kind === "file" && Number.isFinite(envelope?.bytes) ? envelope.bytes : row.size,
        at: typeof envelope?.at === "string" && envelope.at ? envelope.at : row.at,
        mime: kind === "file" && typeof envelope?.mime === "string" && envelope.mime ? envelope.mime : row.mime,
      });
    } else {
      next.push(entryRowOf(path, kind));
    }
    arrived.push(path);
    return { entries: next, arrived, left, changed: true };
  }
  if (action === "removed" && path) {
    const prefix = `${path}/`;
    const next = current.filter((entry) => entry.path !== path && !entry.path.startsWith(prefix));
    if (next.length === current.length) return unchanged; // nothing the tree holds went away
    left.push(path);
    return { entries: next, arrived, left, changed: true };
  }
  if (action === "renamed" && path && typeof envelope?.to === "string" && envelope.to) {
    const to = envelope.to;
    const directory = envelope.directory === true;
    const prefix = `${path}/`;
    const next = [];
    for (const entry of current) {
      if (entry.path === path) {
        next.push(renamedRowOf(entry, to));
        arrived.push(to);
        left.push(path);
      } else if (directory && entry.path.startsWith(prefix)) {
        next.push({ ...entry, path: `${to}${entry.path.slice(path.length)}` });
      } else {
        next.push(entry);
      }
    }
    if (arrived.length === 0) return unchanged; // the tree never held the row — no in-place fact
    return { entries: next, arrived, left, changed: true };
  }
  return unchanged;
}

/**
 * The row animation targets of one envelope, derived purely from the
 * envelope (the pulse the panel renders): the affected node's paths that
 * arrived and left. Presentation-layer only — the animation adds no data
 * flow and never reorders beyond the real tree.
 */
export function envelopePulseOf(envelope) {
  const path = typeof envelope?.path === "string" ? envelope.path : "";
  if (envelope?.action === "renamed" && path && typeof envelope.to === "string" && envelope.to) {
    return { arrived: [envelope.to], left: [path] };
  }
  if ((envelope?.action === "added" || envelope?.action === "edited") && path) {
    return { arrived: [path], left: [] };
  }
  if (envelope?.action === "removed" && path) {
    return { arrived: [], left: [path] };
  }
  return { arrived: [], left: [] };
}

/* ─────────── the drop's composed destination (PORCH-248, amended
   PORCH-248 Dec 18: the enclosing-folder drop is the honest no-op) ─────────── */

/** The file row's drop sentinel of record: a file-to-file drop is the
 * deliberate no-op (the store carries real paths; no per-folder ordering
 * exists anywhere). */
export const FILE_ROW_DROPPABLE = "__file-row-noop__";

/** The path's parent folder of record: the segments before the last
 * separator. A root-level row (or a bare name) parents at the root. Pure. */
export function parentOf(path) {
  const raw = typeof path === "string" ? path : "";
  const cut = raw.lastIndexOf("/");
  return cut > 0 ? raw.slice(0, cut) : "";
}

/** The composed destination of a drop into one folder (the root composes
 * the bare name), under the never-false-move guards. Pure. */
function destinationPathOf(from, folderPath) {
  const name = from.split("/").filter(Boolean).at(-1) ?? "";
  if (!name) return null;
  if (folderPath === "" && parentOf(from) === "") return null; // already at the root — nothing moves
  if (from === folderPath) return null; // the row dropped onto itself
  if (folderPath !== "" && `${folderPath}/`.startsWith(`${from}/`)) return null; // never into its own subtree
  if (folderPath !== "" && parentOf(from) === folderPath) return null; // already there — nothing moves
  return folderPath === "" ? name : `${folderPath}/${name}`;
}

/** The drop's composed destination of record: a folder zone composes the
 * folder path plus the dragged row's own name; the tree's root zone
 * composes the bare name (the drag-out's drop of record). The zone that IS
 * the row's own containing folder composes NOTHING — dropping memory.md
 * onto its own memory folder stays put (the Dec 18 ruling of record: never
 * a one-level-up). A file-row zone, the row dropped onto itself, a folder
 * into its own subtree, and the row's already-there spot are all the
 * honest no-ops: null composes nothing, nothing calls, nothing moves.
 * @returns {string | null} the full destination path, or null (no-op) */
export function destinationOf(from, zonePath) {
  if (!from || zonePath == null || zonePath === FILE_ROW_DROPPABLE) return null;
  return destinationPathOf(from, zonePath);
}

/* ─────────────── the persisted folder expansion (PORCH-239) ────────────── */

/** The expansion state's storage key of record: client-local, keyed per
 * surface origin and per member scope (the scope arrives from the entry's
 * own identity seam; a bare scope keys the default slot). Never server
 * state — the open/closed folders survive navigation and reload because
 * they ride the browser's own storage, and one member's tree never leaks
 * into another's. */
export function expandedFoldersKeyOf(origin, scopeKey) {
  const scope = typeof scopeKey === "string" && scopeKey ? scopeKey : "default";
  const base = typeof origin === "string" && origin ? origin : "";
  return ["porchlight", base, "agent-workspace-expanded", scope].filter(Boolean).join(":");
}

/** The open-folder set of record read from the storage-like (localStorage
 * in the app; a Map-backed stand-in in tests). Anything unreadable reads
 * as the empty set — the honest default. */
export function loadExpandedFolders(storage, key) {
  if (!storage || typeof storage.getItem !== "function") return new Set();
  try {
    const raw = storage.getItem(key);
    const parsed = typeof raw === "string" && raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((path) => typeof path === "string" && path) : []);
  } catch {
    return new Set();
  }
}

/** The open-folder set written back in full (the set is the state; there
 * is no incremental delta). A failed write never disturbs the browser's
 * render — the state survives the session in memory either way. */
export function saveExpandedFolders(storage, key, expanded) {
  if (!storage || typeof storage.setItem !== "function") return;
  try {
    storage.setItem(key, JSON.stringify([...(expanded ?? [])]));
  } catch {
    // Storage may be full or unavailable.
  }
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

/**
 * PORCH-333 (the member side panel's storage field): the owner sets or
 * clears the quota in MB or GB (or bare bytes), and the panel converts the
 * entry to the BYTES the existing workspace quota write carries — the
 * conversion happens at the API boundary, unit math only, never
 * validation. "500 MB", "1.5 GB", "2gb", and bare byte numbers all land
 * bytes; an empty or unparseable entry is undefined. Pure.
 * @returns {number | undefined} — undefined is "not a valid entry"
 */
export function quotaBytesFromUnits(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed.length === 0) return undefined;
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*(kb|mb|gb)$/i);
  if (match) {
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value <= 0) return undefined;
    const scale = match[2].toLowerCase() === "kb" ? 1024 : match[2].toLowerCase() === "mb" ? 1024 * 1024 : 1024 * 1024 * 1024;
    return Math.floor(value * scale);
  }
  const parsed = quotaByteValue(trimmed);
  return parsed === null || parsed === undefined ? undefined : parsed;
}

/**
 * The effective-profile line of record for one roster row (PORCH-333):
 * the composed profile name with its source label — "Assigned" for a
 * member's own override, "Household default" for the type-level
 * inheritance, "Unassigned" when nothing is assigned. Rows without the
 * composed field fall back to the running-model profile name. Pure.
 */
export function effectiveProfileCopy(row) {
  const composed = row?.effectiveProfile ?? null;
  if (composed) {
    return {
      name: composed.name ?? "Unassigned",
      source: composed.state === "assigned" ? "Assigned" : composed.state === "household-default" ? "Household default" : "Unassigned",
    };
  }
  const name = row?.profileName ?? null;
  return {
    name: name ?? "Unassigned",
    source: name ? (row?.profileState === "assigned" ? "Assigned" : null) : "Unassigned",
  };
}

/** The local-network grant line of record for one member row: plain
 * language naming the state and its attribution (resolved names, never
 * DIDs); an unset grant says the default plainly. PORCH-274: the helper
 * rides the merged roster's governance columns. Pure. */
export function localNetworkStateLine(row) {
  const grant = row?.localNetwork ?? null;
  if (grant?.granted) {
    return grant.updatedByName
      ? `Granted${grant.updatedAt ? ` — by ${grant.updatedByName}${grant.updatedAt ? `, ${new Date(grant.updatedAt).toLocaleString()}` : ""}` : ""}`
      : "Granted";
  }
  return "Off — the default; local addresses refuse for this member's agent until the owner grants access.";
}
