/**
 * The workspace storage seam (PORCH-190, PORCH-I-013 pair 2): the member's
 * agent-managed, programmatically sandboxed file store. One member-root
 * directory per member under a hub-configurable workspace root (its own
 * storage configuration, independent of the social media root and the NVR
 * storage — the storage-separation law); every operation resolves
 * member-keyed and every path resolves through the jail BEFORE the
 * filesystem is touched.
 *
 * The jail (the path law of record): normalization, traversal refusal,
 * percent-decoded variant refusal, and symlink resolution with refusal on
 * any link that leaves the member root. Any path escape fails closed with
 * plain language; no write path bypasses this seam (the source pin — every
 * agent file operation, intake, and migration write resolves HERE).
 *
 * The quota law (owner-set per member): every write path accounts bytes
 * against the member's quota; an exceeding write refuses with plain
 * language naming the quota — it never truncates and never partially
 * lands.
 *
 * The audit law (the mirror's provenance of record): every workspace
 * write, delete, and delivery lands one audit row carrying the acting
 * turn's session context; the project-mirror browser is a READ-TIME
 * projection over these rows composed with the projects' conversation
 * memberships — the store itself never reorganizes (no second
 * hierarchy, no session or project folders).
 *
 * Member scoping is structural: this service names ONE member per call
 * and its roots are member-keyed — cross-member access never resolves.
 */
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	readdirSync,
	statSync,
	unlinkSync,
	writeFileSync,
	renameSync,
	rmdirSync,
	rmSync,
} from "node:fs";
import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

const MIME_BY_EXT = new Map([
	[".txt", "text/plain"],
	[".md", "text/markdown"],
	[".csv", "text/csv"],
	[".json", "application/json"],
	[".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
	[".xls", "application/vnd.ms-excel"],
	[".pdf", "application/pdf"],
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".gif", "image/gif"],
	[".webp", "image/webp"],
	[".bmp", "image/bmp"],
	[".zip", "application/zip"],
	// PORCH-240: the html family — the rendered-live serving family of
	// record (the served page carries its own text/html; never a source
	// dump, never an octet-stream fall-through). The page's references
	// resolve as the browser applies them: a served stylesheet/script/image
	// carries its own mime, never an octet-stream (the browser refuses an
	// octet-stream stylesheet and the page loses its look).
	[".html", "text/html"],
	[".htm", "text/html"],
	[".css", "text/css"],
	[".js", "application/javascript"],
	[".svg", "image/svg+xml"],
	// PORCH-218: the member's media formats — landed files carry honest
	// mimes (the serving lane's view class reads them).
	[".mp4", "video/mp4"],
	[".mov", "video/quicktime"],
	[".webm", "video/webm"],
	[".m4v", "video/x-m4v"],
	[".mkv", "video/x-matroska"],
	[".mp3", "audio/mpeg"],
	[".wav", "audio/wav"],
	[".m4a", "audio/mp4"],
	[".aac", "audio/aac"],
	[".ogg", "audio/ogg"],
	[".oga", "audio/ogg"],
	[".flac", "audio/flac"],
	[".opus", "audio/opus"],
]);

export function mimeOfPath(path = "") {
	const index = path.lastIndexOf(".");
	return MIME_BY_EXT.get(index === -1 ? "" : path.slice(index).toLowerCase()) ?? "application/octet-stream";
}

/** The plain-language jail refusal of record (fail closed, never convention). */
export function escapeRefusal(rawPath) {
	return `That path is outside your workspace — the agent's file reach ends at the member's own workspace, so “${describePath(rawPath)}” was refused and nothing was written, read, or deleted.`;
}

function describePath(rawPath) {
	const text = String(rawPath ?? "");
	return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

/**
 * The workspace service. The jail, the quota, the audit, and the mirror
 * projection ride injected seams so the service stays the one code path
 * every workspace write resolves through (tool call, intake, migration).
 *
 * @param {{
 *   root: string | null,
 *     The hub-configurable workspace root of record (its own storage
 *     configuration). Null → fail closed: nothing stores.
 *   quotas: object,
 *     The per-member quota collection of record (documents keyed by member).
 *   audit: { record: (input: object) => Promise<object> },
 *     The agent audit service of record (the mirror's provenance).
 *   emit?: (memberId: string, event: object) => void,
 *     PORCH-202: the workspace live-update fan-out seam (the hub's channel
 *     registry); the service emits the closed workspace change vocabulary
 *     (one envelope per write/delete, carrying did + path + action) and
 *     nothing else. Default no-op. A delivery writes nothing — deliveries
 *     emit nowhere.
 *   now?: () => string,
 * }} deps
 */
export class WorkspaceService {
	#root;
	#quotas;
	#audit;
	#emit;
	#now;

	constructor({ root, quotas, audit, emit = null, now = defaultNow }) {
		if (quotas && typeof quotas !== "object") throw new TypeError("WorkspaceService: quotas must be the per-member quota collection");
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("WorkspaceService: the agent audit service is required (provenance is never silent)");
		}
		// The root validation rides the config plane; here null means the
		// hub has not configured workspace storage — the service fails
		// closed (nothing stores, nothing is browsed, every call refuses).
		this.#root = typeof root === "string" && root.trim().length > 0 ? resolve(root) : null;
		this.#quotas = quotas ?? null;
		this.#audit = audit;
		this.#emit = typeof emit === "function" ? emit : null;
		this.#now = now;
	}

	/** The live workspace change channel: one envelope per jailed write or
	 * delete (the drawer's no-refresh law, PORCH-202). Routing key first —
	 * the member's own did rides every envelope — then the closed change
	 * vocabulary; an emit failure never disturbs the operation (the audit
	 * row is the record; the socket is the courtesy). */
	#change(memberId, event) {
		if (!this.#emit) return;
		try {
			this.#emit(memberId, { type: "workspace.change", did: memberId, at: this.#now(), ...event });
		} catch {
			// transport-local delivery failure; the change is already recorded
		}
	}

	/** The hub-configurable root of record (or null — storage not configured). */
	get root() {
		return this.#root;
	}

	#configured() {
		if (!this.#root) {
			throw failWorkspace("E_WORKSPACE_UNCONFIGURED", "Workspace storage is not configured on this hub yet — ask the hub's owner to set it up, then try again.");
		}
		mkdirSync(this.#root, { recursive: true });
	}

	/** The member-keyed root directory of record for one member. */
	memberRoot(memberId) {
		this.#configured();
		if (typeof memberId !== "string" || memberId.trim().length === 0) {
			throw failWorkspace("E_VALIDATION", "Every workspace operation names its member.");
		}
		const key = keyOf(memberId);
		return realpathExisting(join(this.#root, key)) ?? join(this.#root, key);
	}

	/** Alias of record for the member-root read (the code family's run
	 * composes its jailed script resolution over this read; same root). */
	workspacePath(memberId) {
		return this.memberRoot(memberId);
	}

	/**
	 * The code family's script-resolution seam (PORCH-229, pair 8): one
	 * jailed resolve through the pair-2 jail — the ONLY path a run_code
	 * script may enter by. { mustExist: true } applies every containment
	 * guarantee the write/read paths ride: traversal refusal (raw AND
	 * percent-decoded variants), null-byte refusal, absolute-path refusal,
	 * and symlink containment. Any escape refuses fail-closed with the
	 * jail's plain language — the caller audits and rethrows, never wraps.
	 */
	resolveJailed(memberId, rawPath, { mustExist = false } = {}) {
		return this.#jail(memberId, rawPath, { mustExist });
	}

	// ───────────────────────────── the jail ─────────────────────────────

	/**
	 * Resolve one workspace-relative path against the member root:
	 * normalization, traversal refusal (raw AND percent-decoded variants),
	 * null-byte refusal, and post-write/realpath containment. Returns the
	 * absolute path. Throws fail-closed plain language on ANY escape.
	 */
	#jail(memberId, rawPath, { mustExist = false } = {}) {
		const root = this.memberRoot(memberId);
		const raw = typeof rawPath === "string" ? rawPath : null;
		if (!raw || raw.trim().length === 0) {
			throw failWorkspace("E_VALIDATION", "Name the workspace file. An unnamed path resolves nowhere.");
		}
		if (raw.includes("\0")) {
			throw failWorkspace("E_WORKSPACE_PATH_ESCAPED", `That path is not a workspace path — “${describePath(raw)}” carries characters no workspace file name holds.`);
		}
		const variants = new Set([raw]);
		try {
			const decoded = decodeURIComponent(raw);
			if (decoded !== raw) variants.add(decoded);
		} catch {
			// Malformed escapes: keep the raw variant only.
		}
		const members = [];
		for (const variant of variants) {
			const normalized = normalize(variant).replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
			const parts = normalized.split("/").filter((part) => part.length > 0);
			const traverses = parts.some((part) => part === "..");
			if (traverses || isAbsolute(normPath(variant))) {
				throw failWorkspace("E_WORKSPACE_PATH_ESCAPED", escapeRefusal(raw));
			}
			members.push({ variant, normalized: parts.join("/") });
		}
		// Two variants agreeing with each other but disagreeing in bytes
		// (an encoded path the raw path shadows) stay one of record: the
		// resolved name is the RAW path; the decoded check passed the jail
		// above. Resolve the raw path.
		const resolved = resolve(root, members[0].normalized || ".");
		if (resolved !== root && relative(root, resolved).startsWith("..")) {
			throw failWorkspace("E_WORKSPACE_PATH_ESCAPED", escapeRefusal(raw));
		}
		if (mustExist) {
			if (!existsSync(resolved)) {
				// A dangling path THROUGH an escape link is still an escape (the
				// link's own presence at the resolved spot is the reach): fail
				// closed with the escape refusal, never the not-found mask.
				const linkProbe = deepestExisting(resolved, root);
				if (linkProbe && linkProbe !== root && lstatSync(linkProbe).isSymbolicLink()) {
					const rootReal = realpathExisting(root) ?? root;
					if (relative(rootReal, realpathSync(linkProbe)).startsWith("..")) {
						throw failWorkspace("E_WORKSPACE_PATH_ESCAPED", escapeRefusal(raw));
					}
				}
				throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(members[0].normalized)}” is not in this workspace — nothing was read, delivered, or deleted.`);
			}
			// Symlink containment: the file's realpath must stay inside the
			// member root's realpath — a link that leaves refuses closed.
			const rootReal = realpathSync(root);
			const real = realpathSync(resolved);
			if (relative(rootReal, real).startsWith("..") || relative(rootReal, real) === "") {
				throw failWorkspace("E_WORKSPACE_PATH_ESCAPED", escapeRefusal(raw));
			}
		} else {
			// Refuse a write whose existing path is a link leaving the member
			// root, INCLUDING a dangling link (its own presence at the target
			// spot is the reach — the write branch never follows it).
			const rootReal = realpathExisting(root) ?? root;
			try {
				const targetLstat = lstatSync(resolved);
				if (targetLstat?.isSymbolicLink()) {
					const targetReal = realpathExisting(resolved);
					if (targetReal == null || relative(rootReal, targetReal).startsWith("..")) {
						throw failWorkspace("E_WORKSPACE_PATH_ESCAPED", escapeRefusal(raw));
					}
				}
			} catch (cause) {
				if (cause?.code === "E_WORKSPACE_PATH_ESCAPED") throw cause;
			}
			let deepest = root;
			let probe = resolved;
			while (probe !== root) {
				const linkHere = lstatSafe(probe);
				if (linkHere) {
					deepest = probe;
					break;
				}
				const parent = resolve(probe, "..");
				if (parent === probe) break;
				probe = parent;
			}
			if (deepest !== root) {
				const real = realpathExisting(deepest);
				// A dangling link has no real target at all: it refuses exactly
				// like a link that leaves the member root (fail closed).
				if (real == null || relative(rootReal, real).startsWith("..") || lstatSync(deepest).isSymbolicLink()) {
					throw failWorkspace("E_WORKSPACE_PATH_ESCAPED", escapeRefusal(raw));
				}
			}
		}
		return { root, resolved, path: members[0].normalized, raw };
	}

	// ───────────────────────────── the quota ─────────────────────────────

	/** The owner-set quota of record for one member (null = unrestricted). */
	async quotaFor(memberId) {
		if (!this.#quotas) return null;
		const doc = await this.#quotas.findOne({ _id: keyOf(memberId) });
		return doc ? (doc.quotaBytes === null ? null : Number(doc.quotaBytes)) : null;
	}

	/** Usage of record: the member root's on-disk sum. */
	async usageFor(memberId) {
		return walkSize(this.memberRoot(memberId));
	}

	/** The owner's governance surface rows: quota + usage per member. */
	async usageForMany(memberIds) {
		const rows = [];
		for (const memberId of memberIds) {
			let usedBytes = 0;
			let quotaBytes = null;
			try {
				usedBytes = await this.usageFor(memberId);
			} catch (failure) {
				if (failure?.code !== "E_WORKSPACE_UNCONFIGURED") throw failure;
			}
			try {
				quotaBytes = await this.quotaFor(memberId);
			} catch (failure) {
				if (failure?.code !== "E_WORKSPACE_UNCONFIGURED") throw failure;
			}
			rows.push({ memberId, quotaBytes, usedBytes });
		}
		return rows;
	}

	/**
	 * The owner sets (or clears) one member's storage quota. Governed, not
	 * browsed: the surface carries numbers of record only.
	 */
	async setQuota({ memberId, quotaBytes, adminId }) {
		if (typeof memberId !== "string" || memberId.trim().length === 0) {
			throw failWorkspace("E_VALIDATION", "Name the member whose quota changes.");
		}
		if (quotaBytes !== null && quotaBytes !== undefined) {
			if (!Number.isFinite(Number(quotaBytes)) || Number(quotaBytes) <= 0) {
				throw failWorkspace("E_VALIDATION", "A storage quota is a positive number of bytes (or cleared).");
			}
			quotaBytes = Math.floor(Number(quotaBytes));
		} else {
			quotaBytes = null;
		}
		const key = keyOf(memberId);
		if (!this.#quotas) throw failWorkspace("E_WORKSPACE_UNCONFIGURED", "Workspace storage is not configured on this hub yet — quotas have nowhere of record to rest.");
		const existing = await this.#quotas.findOne({ _id: key });
		if (existing) await this.#quotas.updateOne({ _id: key }, { $set: { quotaBytes, updatedBy: adminId ?? null, updatedAt: this.#now() } });
		else await this.#quotas.insertOne({ _id: key, memberId, quotaBytes, updatedBy: adminId ?? null, updatedAt: this.#now() });
		await this.#audit.record({
			type: "workspace-quota",
			actorIdentityRef: adminId ?? null,
			detail: { memberId, quotaBytes },
			outcome: "recorded",
		});
		return { memberId, quotaBytes };
	}

	/**
	 * Quota enforcement of record: would this write exceed the quota?
	 * Projects the post-write usage (current − replaced + incoming) against
	 * the member's quota. A refusal names the quota in plain language and
	 * NEVER truncates or partially lands (the check precedes the write).
	 */
	async #checkQuota(memberId, incomingBytes, replacedBytes) {
		const quotaBytes = await this.quotaFor(memberId);
		if (quotaBytes === null || quotaBytes === undefined) return;
		const used = await walkSize(this.memberRoot(memberId));
		const projected = used - replacedBytes + incomingBytes;
		if (projected > quotaBytes) {
			throw failWorkspace(
				"E_WORKSPACE_QUOTA_EXCEEDED",
				`That write would pass this member's workspace storage quota — the quota of record is ${bytesLabel(quotaBytes)} and the workspace would hold ${bytesLabel(projected)} (now ${bytesLabel(used)}). Nothing was written and nothing was truncated.`,
			);
		}
	}

	// ─────────────────────────── the operations ───────────────────────────

	/**
	 * One jailed write (the tool write, an intake landing, and a migration
	 * write all resolve through HERE — one write path, one quota, one
	 * jail). Creates parent directories inside the member root; updates
	 * replace in place (the same path, the same file of record).
	 * @returns {Promise<{ path: string, name: string, size: number, at: string, created: boolean }>}
	 */
	async write(memberId, { path, content, via, session = null, project = null }) {
		const jailed = this.#jail(memberId, path);
		const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ""), "utf8");
		const existed = existsSync(jailed.resolved) && statSync(jailed.resolved).isFile();
		const replaced = existed ? statSync(jailed.resolved).size : 0;
		await this.#checkQuota(memberId, bytes.byteLength, replaced);
		mkdirSync(resolve(jailed.resolved, ".."), { recursive: true });
		writeFileSync(jailed.resolved, bytes);
		const at = this.#now();
		const row = {
			path: jailed.path,
			name: jailed.path.split("/").pop(),
			size: bytes.byteLength,
			mime: mimeOfPath(jailed.path),
			at,
			created: !existed,
		};
		await this.#audit.record({
			type: "workspace-write",
			actorIdentityRef: memberId,
			detail: { via: via ?? "unknown", path: jailed.path, bytes: bytes.byteLength, replaced, session: session ?? null, project: project ?? null },
			outcome: "recorded",
		});
		// The live workspace change (PORCH-202): one envelope per write — a
		// first landing reads "added", an in-place update reads "edited".
		// PORCH-248: the envelopes carry the row meta the browser's in-place
		// tree update applies on arrival (kind, mime, modified time) — the
		// animated tree never refetches to place a new row.
		this.#change(memberId, {
			action: existed ? "edited" : "added",
			path: jailed.path,
			name: jailed.path.split("/").pop(),
			kind: "file",
			bytes: bytes.byteLength,
			mime: mimeOfPath(jailed.path),
			at,
			session: session ?? null,
			via: via ?? "unknown",
		});
		return row;
	}

	/** One jailed read: the file's bytes (existence and containment enforced). */
	read(memberId, path) {
		const jailed = this.#jail(memberId, path, { mustExist: true });
		if (!statSync(jailed.resolved).isFile()) {
			throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(jailed.path)}” is not a file in this workspace.`);
		}
		return { bytes: readFileSync(jailed.resolved), row: statRow(jailed) };
	}

	/** One jailed stat (existence + containment, no content). */
	stat(memberId, path) {
		const jailed = this.#jail(memberId, path, { mustExist: true });
		return statRow(jailed);
	}

	/**
	 * The agent's list: the member's workspace files (by path and size),
	 * optionally beneath one subpath. The enumeration itself rides the
	 * jail: a list subpath that escapes refuses exactly like a write.
	 */
	list(memberId, { path: subpath = "" } = {}) {
		const root = this.memberRoot(memberId);
		const base = subpath ? this.#jail(memberId, subpath).resolved : root;
		if (!existsSync(base)) {
			// A member whose jail has never written anything yet holds an
			// empty workspace — an honest empty list, never an error. A
			// named subpath that resolves nowhere is the named not-found.
			if (!subpath) return { files: [] };
			throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(subpath)}” is not in this workspace.`);
		}
		const files = [];
		visit(base, (full, stat) => {
			if (!stat.isFile()) return;
			const path = relative(root, full).split(sep).join("/");
			files.push({ path, name: path.split("/").pop(), size: stat.size, at: stat.mtimeMs ? new Date(stat.mtimeMs).toISOString() : null, mime: mimeOfPath(path) });
		});
		files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		return { files };
	}

	/**
	 * One jailed delete. Audited and irreversible in V1 — the store keeps
	 * the workspace as the agent left it; no trash, no versioning.
	 *
	 * PORCH-278: the delete extends to directories under the empty-only
	 * class (Brian, Dec 18: "Agent should only be able to delete empty
	 * dirs."). An empty directory removes through the same seam — audited
	 * with its `directory` fact, the removal envelope driving the pane's
	 * animated re-render. A populated directory refuses PRE-TOUCH with
	 * plain language naming the emptiness requirement and nothing is
	 * touched (dot-files count as content; the agent empties the folder
	 * through its own file deletes first, then removes the directory).
	 * Populated-subtree removal stays member-browser-only (the confirmed
	 * deleteTree path — the member's confirm is the guard rail). The jail
	 * holds exactly as before: normalization, traversal, symlink refusal
	 * before any filesystem touch, and cross-member paths resolve nothing.
	 */
	async delete(memberId, { path, via = null, session = null }) {
		const jailed = this.#jail(memberId, path, { mustExist: true });
		const stat = statSync(jailed.resolved);
		if (stat.isDirectory()) {
			// The empty-only guard of record: the check reads the directory
			// (dot-files included — readdirSync carries them) BEFORE any
			// filesystem touch; a populated directory refuses and the
			// store stays byte-identical.
			if (readdirSync(jailed.resolved).length > 0) {
				throw failWorkspace(
					"E_WORKSPACE_DIR_NOT_EMPTY",
					`“${describePath(jailed.path)}” is not empty — remove the files inside it first, then delete the directory itself.`,
				);
			}
			const name = jailed.path.split("/").pop();
			rmdirSync(jailed.resolved);
			await this.#audit.record({
				type: "workspace-delete",
				actorIdentityRef: memberId,
				detail: { path: jailed.path, bytes: 0, directory: true, session: session ?? null, via: via ?? null },
				outcome: "recorded",
			});
			this.#change(memberId, { action: "removed", path: jailed.path, name, bytes: 0, session: session ?? null, via: via ?? "delete" });
			return { deleted: true, path: jailed.path, bytes: 0, directory: true };
		}
		if (!stat.isFile()) {
			throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(jailed.path)}” is not a file or an empty directory in this workspace.`);
		}
		const size = stat.size;
		unlinkSync(jailed.resolved);
		await this.#audit.record({
			type: "workspace-delete",
			actorIdentityRef: memberId,
			detail: { path: jailed.path, bytes: size, session: session ?? null, via: via ?? null },
			outcome: "recorded",
		});
		this.#change(memberId, { action: "removed", path: jailed.path, name: jailed.path.split("/").pop(), bytes: size, session: session ?? null, via: via ?? "delete" });
		return { deleted: true, path: jailed.path, size };
	}

	/**
	 * One jailed subtree delete (PORCH-248, the directory-delete carry of
	 * the context-menu ruling: "a directory delete carries its subtree
	 * under the confirm-and-irreversible-in-V1 law"). The member-acting
	 * delete of a FOLDER removes the directory and every file beneath it
	 * — the agent-facing delete stays file-by-file (the agent's contract
	 * is unchanged); this is the member surface's confirmed irreversible
	 * shape. The path resolves through the SAME jail first (existence and
	 * containment before any filesystem touch — an escape or a link that
	 * leaves refuses fail-closed), nothing is invented, no trash is kept,
	 * and ONE audit row carries the whole operation with the acting
	 * attribution and the removed byte count. Quota: the deleted bytes
	 * free the usage projection by ceasing to exist — the next write's
	 * check projects the live store.
	 * @returns {Promise<{ deleted: boolean, path: string, name: string, bytes: number, directory: boolean }>}
	 */
	async deleteTree(memberId, { path, via = null }) {
		const jailed = this.#jail(memberId, path, { mustExist: true });
		if (!lstatSync(jailed.resolved).isDirectory()) {
			throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(jailed.path)}” is not a folder in this workspace — files delete one at a time.`);
		}
		const bytes = walkSize(jailed.resolved);
		const name = jailed.path.split("/").pop();
		rmSync(jailed.resolved, { recursive: true });
		await this.#audit.record({
			type: "workspace-delete",
			actorIdentityRef: memberId,
			detail: { path: jailed.path, bytes, directory: true, via: via ?? null },
			outcome: "recorded",
		});
		this.#change(memberId, { action: "removed", path: jailed.path, name, bytes, session: null, via: via ?? "delete" });
		return { deleted: true, path: jailed.path, name, bytes, directory: true };
	}

	/**
	 * One jailed rename (PORCH-239): the member's card action and any
	 * future mover both resolve through HERE — the path jail holds on BOTH
	 * endpoints (source must-exist; target fail-closed), a collision
	 * refuses in plain language and nothing moves, and the accounting is
	 * byte-neutral (incoming == replaced, so the usage projection never
	 * moves for a rename that does not). Parent directories inside the
	 * member root are created for a rename that lands in a new folder.
	 * Audited with the acting attribution; one change envelope rides the
	 * closed vocabulary's renamed action.
	 * @returns {Promise<{ renamed: boolean, from: string, to: string, name: string, size: number }>}
	 */
	async rename(memberId, { path, to, via = null, session = null }) {
		const source = this.#jail(memberId, path, { mustExist: true });
		if (!statSync(source.resolved).isFile()) {
			throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(source.path)}” is not a file in this workspace — files rename one at a time.`);
		}
		const target = this.#jail(memberId, to);
		if (existsSync(target.resolved)) {
			throw failWorkspace(
				"E_WORKSPACE_NAME_COLLISION",
				`Your workspace already holds something at “${target.path}” — the rename refused and nothing moved. Choose another name.`,
			);
		}
		const size = statSync(source.resolved).size;
		await this.#checkQuota(memberId, size, size);
		mkdirSync(resolve(target.resolved, ".."), { recursive: true });
		renameSync(source.resolved, target.resolved);
		await this.#audit.record({
			type: "workspace-rename",
			actorIdentityRef: memberId,
			detail: { from: source.path, to: target.path, bytes: size, via: via ?? "unknown", session: session ?? null },
			outcome: "recorded",
		});
		this.#change(memberId, {
			action: "renamed",
			path: source.path,
			to: target.path,
			name: target.path.split("/").pop(),
			directory: false,
			bytes: size,
			session: session ?? null,
			via: via ?? "rename",
		});
		return { renamed: true, from: source.path, to: target.path, name: target.path.split("/").pop(), size };
	}

	/**
	 * The move seam (PORCH-246, Brian's Dec 17 “mv has been a command
	 * since 1971” ruling, PORCH-I-013 pair 2): ONE jailed move with the
	 * consumers of record — the agent's workspace_move registry tool, the
	 * member-acting move route the drag-and-drop gesture calls (PORCH-248),
	 * and future surfaces only by ruling. The operation is the move:
	 *
	 * - Binary-safe (bytes move under the seam — a rename, never a
	 *   read-into-context rewrite — so PNGs, PDFs, and any binary move
	 *   identically to text files).
	 * - Atomic (a destination collision refuses with plain language naming
	 *   it before any write; a mid-operation failure rolls the parent
	 *   directories the move itself created back and leaves the source
	 *   intact — no partial state, no half-lands, no temp artifact).
	 * - Metadata preserved (renameSync keeps the modified timestamp and the
	 *   bytes byte-identical; MIME derives from the destination extension —
	 *   unchanged extension, unchanged type).
	 * - The standing laws on BOTH resolved paths: the jail (normalization,
	 *   traversal, encoded-path, symlink refusal) before any filesystem
	 *   touch, quota-neutral intra-member (incoming == replaced, the usage
	 *   projection never moves), audit rows with the acting attribution,
	 *   member scoping structural (a cross-member path resolves nothing).
	 * - A whole-directory move carries the subtree intact under the same
	 *   laws (one rename, one audit row); a directory refuses to move into
	 *   its own subtree.
	 *
	 * @returns {Promise<{ moved: boolean, from: string, to: string, name: string, size: number, directory: boolean }>}
	 */
	async move(memberId, { path, destination, via = null, session = null }) {
		const source = this.#jail(memberId, path, { mustExist: true });
		if (!source.path) {
			throw failWorkspace("E_VALIDATION", "Name the workspace path to move — the workspace root itself never moves.");
		}
		const target = this.#jail(memberId, destination);
		if (!target.path) {
			throw failWorkspace("E_VALIDATION", "Name the destination path — a move lands somewhere, or it is not a move.");
		}
		const sourceStat = lstatSync(source.resolved);
		const directory = sourceStat.isDirectory();
		if (!directory && !sourceStat.isFile()) {
			throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(source.path)}” is not a file or folder in this workspace — nothing moved.`);
		}
		if (existsSync(target.resolved)) {
			// A directory source collides the same way (a rename onto an
			// existing empty directory never merges silently).
			throw failWorkspace(
				"E_WORKSPACE_NAME_COLLISION",
				`Your workspace already holds something at “${target.path}” — the move refused and nothing moved. Choose another destination.`,
			);
		}
		if (directory && target.resolved.startsWith(source.resolved + sep)) {
			throw failWorkspace(
				"E_WORKSPACE_MOVE_INTO_SELF",
				`“${target.path}” sits inside “${source.path}” — a folder never moves into itself, so nothing moved.`,
			);
		}
		const size = directory ? walkSize(source.resolved) : sourceStat.size;
		// Quota-neutral of record: a move re-accounts nothing (incoming ==
		// replaced), so the projection never moves and never refuses an
		// intra-member move.
		await this.#checkQuota(memberId, size, size);
		// The parent directories the move itself creates are tracked so a
		// mid-operation failure rolls them back (no empty half-landed dirs,
		// no temp artifact rendered anywhere).
		const created = [];
		try {
			let made = mkdirSync(resolve(target.resolved, ".."), { recursive: true });
			if (made) {
				// recursive: true returns every directory it created, deepest
				// first — exactly the rollback set (only when the parent did
				// not already exist).
				for (const dir of made) created.push(resolve(dir));
			}
			renameSync(source.resolved, target.resolved);
		} catch {
			for (const dir of created.reverse()) {
				try {
					rmdirSync(dir);
				} catch {
					// The dir gained other content after creation: leave it —
					// never rmdir anything we did not create empty.
				}
			}
			throw failWorkspace(
				"E_WORKSPACE_MOVE_FAILED",
				`The move of “${describePath(source.path)}” to “${describePath(target.path)}” did not go through — nothing moved, the file stands where it was.`,
			);
		}
		await this.#audit.record({
			type: "workspace-move",
			actorIdentityRef: memberId,
			detail: { from: source.path, to: target.path, bytes: size, directory, via: via ?? "unknown", session: session ?? null },
			outcome: "recorded",
		});
		// The live workspace change (PORCH-202) — one envelope, and the
		// CLOSED change vocabulary carries it: a move is a path change, so
		// it rides the renamed action's from/to shape; the browser re-reads
		// the real tree on the envelope either way.
		this.#change(memberId, {
			action: "renamed",
			path: source.path,
			to: target.path,
			name: target.path.split("/").pop(),
			directory,
			bytes: size,
			session: session ?? null,
			via: via ?? "move",
		});
		return { moved: true, from: source.path, to: target.path, name: target.path.split("/").pop(), size, directory };
	}

	/**
	 * One jailed directory creation (PORCH-247, the project seeding): the
	 * machinery seam that ensures the member's workspace holds a
	 * directory. Created ONLY — seeding is never a mover: nothing
	 * existing ever relocates, reorganizes, or is overwritten. The path
	 * resolves through the SAME jail the writes ride before any
	 * filesystem touch; a directory already present no-ops idempotently;
	 * a FILE at the path refuses plainly (the store keeps reality as
	 * written). Quota rides untouched (a directory holds no bytes; files
	 * inside stay quota-accounted on their own writes). The audit row
	 * carries machinery attribution (actorIdentityRef null — renders
	 * "the hub", never a member or agent name, never a DID); a no-op
	 * repeat lands no audit row (the boot-ensure law: no-op rows land
	 * nothing).
	 *
	 * @param {{ path: string, via?: string, project?: string|null, session?: string|null }} input
	 * @returns {Promise<{ created: boolean, path: string, name: string }>}
	 */
	async ensureDir(memberId, { path, via = "project-seed", project = null, session = null }) {
		const jailed = this.#jail(memberId, path);
		const exists = existsSync(jailed.resolved);
		if (exists && statSync(jailed.resolved).isDirectory()) {
			return { created: false, path: jailed.path, name: jailed.path.split("/").pop() };
		}
		if (exists) {
			throw failWorkspace(
				"E_WORKSPACE_NAME_COLLISION",
				`The workspace already holds a file at “${jailed.path}” — the directory seeding refused and nothing was written, moved, or overwritten (the store keeps reality as written).`,
			);
		}
		mkdirSync(jailed.resolved, { recursive: true });
		await this.#audit.record({
			type: "workspace-dir-seed",
			// Machinery attribution of record: null renders "the hub" —
			// seeding is the hub's own act beside every member or agent one.
			actorIdentityRef: null,
			detail: { path: jailed.path, name: jailed.path.split("/").pop(), via: via ?? "project-seed", project: project ?? null, session: session ?? null },
			outcome: "recorded",
		});
		// The live workspace change (PORCH-202): the browser re-reads the
		// real tree on arrival — the seeded directory is an ordinary real
		// folder the store already holds (no special casing).
		this.#change(memberId, {
			action: "added",
			path: jailed.path,
			name: jailed.path.split("/").pop(),
			kind: "dir",
			bytes: 0,
			session: session ?? null,
			via: via ?? "project-seed",
		});
		return { created: true, path: jailed.path, name: jailed.path.split("/").pop() };
	}

	/**
	 * The standard browser's tree read (PORCH-239): the member's REAL
	 * workspace structure — the directories the agent's writes actually
	 * created and every live file inside them, rooted at the member root.
	 * The enumeration rides the jail (the store stays the jail's: a
	 * symlink never expands, it lists nowhere), entries carry the file
	 * meta the hover card renders (size, modified time, mime), folders
	 * carry nothing but their name. THIS METHOD WRITES NOTHING — the tree
	 * IS the agent's real paths; no second hierarchy is invented anywhere.
	 *
	 * @param {{ path?: string }} [options]
	 *   An optional jailed subpath (a subpath that escapes refuses exactly
	 *   like a write).
	 * @returns {{ entries: Array<{ path: string, kind: "dir"|"file", name: string, size?: number, at?: string|null, mime?: string }> }}
	 */
	tree(memberId, { path: subpath = "" } = {}) {
		const root = this.memberRoot(memberId);
		const jailed = subpath ? this.#jail(memberId, subpath) : null;
		const base = jailed ? jailed.resolved : root;
		const prefix = jailed ? jailed.path : "";
		if (!existsSync(base)) {
			// A member whose jail has never written anything yet holds an
			// empty workspace — an honest empty tree, never an error. A named
			// subpath that resolves nowhere is the named not-found.
			if (!jailed) return { entries: [] };
			throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(subpath)}” is not in this workspace.`);
		}
		const entries = [];
		const walk = (dir, pathPrefix) => {
			let dirEntries;
			try {
				dirEntries = readdirSync(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of dirEntries) {
				const full = join(dir, entry.name);
				let stat = null;
				try {
					stat = lstatSync(full);
				} catch {
					continue;
				}
				if (stat.isSymbolicLink()) continue;
				const path = pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name;
				if (stat.isDirectory()) {
					entries.push({ path, kind: "dir", name: entry.name });
					walk(full, path);
				} else if (stat.isFile()) {
					entries.push({
						path,
						kind: "file",
						name: entry.name,
						size: stat.size,
						at: stat.mtimeMs ? new Date(stat.mtimeMs).toISOString() : null,
						mime: mimeOfPath(path),
					});
				}
			}
		};
		walk(base, prefix);
		entries.sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : a.path.toLowerCase() > b.path.toLowerCase() ? 1 : 0));
		return { entries };
	}

	// ─────────────────── delivery + the project mirror ───────────────────

	/**
	 * Delivery of record: the agent puts a stored workspace file in front
	 * of the member in conversation. Delivery WRITES NOTHING — the file's
	 * home is the workspace; the row references it and one audited row
	 * carries the provenance (the acting turn's session context).
	 */
	async deliver(memberId, { path, note = null, session = null, project = null }) {
		const jailed = this.#jail(memberId, path, { mustExist: true });
		if (!statSync(jailed.resolved).isFile()) {
			throw failWorkspace("E_WORKSPACE_FILE_NOT_FOUND", `“${describePath(jailed.path)}” is not a file in this workspace — nothing was delivered.`);
		}
		const row = statRow(jailed);
		await this.#audit.record({
			type: "workspace-deliver",
			actorIdentityRef: memberId,
			detail: { path: jailed.path, bytes: row.size, note: note ?? null, session: session ?? null, project: project ?? null },
			outcome: "recorded",
		});
		return { delivered: true, ...row, note: note ?? null };
	}

	// ─────────────────── attribution + the standard browser ───────────────────

	/**
	 * The attribution composition of record (the provenance substrate the
	 * mirror's grouping AND the standard browser's hover card both read):
	 * the newest workspace-touch audit row per LIVE file path. A delete
	 * row clears the path's attribution; every other workspace-* row re-
	 * keys it, carrying the acting turn's session context, the explicit
	 * project filing key, the operation's via, and the row's time. The
	 * composition is read-time over the jail's enumeration and the audit
	 * rows — the store itself never reorganizes. THIS METHOD WRITES
	 * NOTHING.
	 *
	 * @param {Array<{ path: string, at?: string|null }>} files
	 *   The workspace's real files (the jailed enumeration).
	 * @param {Array<{ type: string, detail: object, at: string }>} provenance
	 *   The member's workspace audit rows (the workspace-* family).
	 * @returns {Map<string, { session: string|null, project: string|null, via: string|null, at: string|null }>}
	 */
	attributionOf(files, provenance) {
		const live = new Map((files ?? []).map((file) => [file.path, file]));
		const attributed = new Map(); // path → { session, project, via, at }
		for (const row of [...(provenance ?? [])].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
			// A rename touches the NEW path only: the old path's attribution
			// clears (nothing lives there) and the new path carries the
			// rename's own context forward. A move (PORCH-246) carries the
			// same re-key — and a whole-directory move re-keys every live
			// file under the destination tree, so the subtree's provenance
			// carries through the move (the row is the newest touch each
			// child has).
			if (row.type === "workspace-rename" || row.type === "workspace-move") {
				const from = row?.detail?.from;
				const to = row?.detail?.to;
				if (typeof from === "string" && from) attributed.delete(from);
				const context = { session: row.detail.session ?? null, project: row.detail.project ?? null, via: row.detail.via ?? null, at: row.at };
				if (typeof to === "string" && to && live.has(to)) {
					attributed.set(to, context);
				}
				if (row.type === "workspace-move" && row.detail.directory === true && typeof to === "string" && to) {
					const movedTo = `${to}/`;
					for (const path of live.keys()) {
						if (path.startsWith(movedTo)) attributed.set(path, context);
					}
				}
				continue;
			}
			const path = row?.detail?.path;
			if (typeof path !== "string" || path.length === 0 || !live.has(path)) continue;
			if (row.type === "workspace-delete") {
				attributed.delete(path);
				continue;
			}
			attributed.set(path, { session: row.detail.session ?? null, project: row.detail.project ?? null, via: row.detail.via ?? null, at: row.at });
		}
		return attributed;
	}

	/**
	 * The project mirror (the read-time projection of record, PORCH-213):
	 * the member's workspace files grouped under the member's projects.
	 * Attribution resolves at read time from the newest workspace-touch
	 * audit row per path: the row's project key (the agent's explicit
	 * filing of record) wins first; otherwise the row's acting-session
	 * context composes with the projects' conversation-membership
	 * records — the conversation's project is the grouping key. Sessions
	 * stay the provenance substrate, never the rendered grouping (the
	 * PORCH-190 session-mirror grouping is superseded here). Files whose
	 * attribution cannot resolve render under the unfiled bucket — never
	 * hidden, never invented into a project; a file written or delivered
	 * in a conversation of project A never renders under project B. Re-
	 * filing is a membership edit re-projected on the next read (nothing
	 * moves in storage, no rebuild runs). Projects render
	 * newest-activity-first; files within a project by time (the client
	 * settles the row order). Read-time only: no storage change, no
	 * second hierarchy, no physical project folders. THIS METHOD WRITES
	 * NOTHING.
	 *
	 * @param {Array<{ path: string, at?: string|null }>} files
	 *   The workspace's real files (the jailed enumeration).
	 * @param {Array<{ id: string, label?: string|null, updatedAt?: string|null }>} sessionRows
	 *   The conversation list of record (the member's sessions) — the
	 *   mirror's provenance substrate and the row-level conversation
	 *   labels' source.
	 * @param {Array<{ type: string, detail: object, at: string }>} provenance
	 *   The member's workspace audit rows (the workspace-* family).
	 * @param {Array<{ id: string, name: string, conversationIds?: string[], updatedAt?: string|null }>} [projectRows]
	 *   PORCH-212/213: the member's projects of record with their
	 *   conversation memberships. A file whose newest workspace row
	 *   carries the project's id renders under that project; otherwise
	 *   the file's acting conversation's project membership claims it.
	 */
	mirror(files, sessionRows, provenance, projectRows = []) {
		// The newest workspace-touch row per path decides attribution: the
		// provenance of record is the acting turn's session context. The
		// mirror lists only files THAT EXIST now (the enumeration is the
		// store; a deleted path holds no row).
		const attributed = this.attributionOf(files, provenance);
		// PORCH-213: the projects of record with their conversation
		// memberships. One project per conversation at a time resolves at
		// build as: the member's newest-updated project holding the
		// conversation claims it (deterministic, membership-edit keyed —
		// the edit's updatedAt is the re-filing lever).
		const validProjects = (projectRows ?? []).filter(
			(row) => typeof row?.id === "string" && row.id,
		);
		const projectGroups = validProjects
			.map((row) => ({ id: row.id, name: row.name, files: [] }));
		const byProject = new Map(projectGroups.map((group) => [group.id, group]));
		const projectOfConversation = new Map(); // conversation id → project id
		for (const row of [...validProjects].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))) {
			for (const conversationId of Array.isArray(row.conversationIds) ? row.conversationIds : []) {
				if (typeof conversationId === "string" && conversationId && !projectOfConversation.has(conversationId)) {
					projectOfConversation.set(conversationId, row.id);
				}
			}
		}
		// The row-level conversation labels resolve from the ONE
		// conversation list (the provenance substrate); the label renders
		// where the row carries it.
		const sessionLabels = new Map(
			(sessionRows ?? []).filter((s) => s && typeof s.id === "string").map((s) => [s.id, s.label ?? null]),
		);
		const unfiled = [];
		const live = new Map((files ?? []).map((file) => [file.path, file]));
		for (const [path, info] of [...attributed.entries()].sort((a, b) => String(a[1].at).localeCompare(String(b[1].at)))) {
			const row = live.get(path) ?? { path };
			const sessionLabel = info.session != null ? sessionLabels.get(info.session) ?? null : null;
			const file = {
				...row,
				...(info.session != null ? { session: info.session, sessionLabel } : {}),
				at: info.at,
			};
			// The filing of record: a resolvable project key wins the
			// bucket; an unresolvable one falls through to the conversation's
			// project membership, then to the unfiled bucket (never hidden,
			// never invented into a project).
			const byKey = typeof info.project === "string" ? byProject.get(info.project) ?? null : null;
			const projectGroup = byKey ?? (info.session != null
				? byProject.get(projectOfConversation.get(info.session) ?? "") ?? null
				: null);
			if (projectGroup) projectGroup.files.push(file);
			else unfiled.push(file);
		}
		// Newest-activity-first: a project renders by its newest file's
		// time; files within a project by time, newest first. Only
		// non-empty projects render (the mirror carries the files, never
		// the org chart).
		const projects = projectGroups
			.filter((group) => group.files.length > 0)
			.map((group) => ({
				...group,
				files: [...group.files].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? ""))),
			}))
			.sort((a, b) =>
				String(b.files[0].at ?? "").localeCompare(String(a.files[0].at ?? "")) ||
				String(b.id).localeCompare(String(a.id)),
			);
		return {
			projects,
			// The ONE unfiled bucket — project-less conversations' files and
			// unresolvable attribution — newest first, like every group.
			unfiled: unfiled.sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? ""))),
		};
	}

	/** Provenance page of record for one member: the workspace audit rows. */
	async provenanceFor(memberId) {
		const rows = await this.#audit.list({ limit: 5000, offset: 0 });
		return (rows.rows ?? []).filter(
			(row) => row.actorIdentityRef === memberId && typeof row.type === "string" && row.type.startsWith("workspace-"),
		);
	}
}

function statRow(jailed) {
	const stat = statSync(jailed.resolved);
	return {
		path: jailed.path,
		name: jailed.path.split("/").pop(),
		kind: stat.isDirectory() ? "dir" : "file",
		size: stat.size,
		at: stat.mtimeMs ? new Date(stat.mtimeMs).toISOString() : null,
		mime: mimeOfPath(jailed.path),
	};
}

function defaultNow() {
	return new Date().toISOString();
}

function failWorkspace(code, message) {
	const error = new Error(message);
	error.code = code;
	return error;
}

function keyOf(memberId) {
	return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 24);
}

function normPath(p) {
	return String(p).replaceAll("\\", "/");
}

function realpathExisting(p) {
	try {
		return realpathSync(p);
	} catch {
		return null;
	}
}

/** Anything that exists on the path (a dangling symlink included), else null. */
function lstatSafe(p) {
	try {
		return lstatSync(p);
	} catch {
		return null;
	}
}

/**
 * The deepest path component of `resolved` that exists on disk (walking
 * from the member root inward). Returns the root itself when nothing
 * along the path exists.
 */
function deepestExisting(resolved, root) {
	let probe = resolved;
	while (probe !== root) {
		if (existsSync(probe)) return probe;
		const parent = resolve(probe, "..");
		if (parent === probe) return root;
		probe = parent;
	}
	return root;
}

function visit(dir, visitor) {
	let entries = [];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const full = join(dir, entry.name);
		let stat = null;
		try {
			stat = lstatSync(full);
		} catch {
			continue;
		}
		if (stat.isSymbolicLink()) {
			// Links never expand the enumeration: the store stays the jail's
			// (an in-root link lists as its literal self, never its target's
			// world).
			continue;
		}
		if (stat.isDirectory()) visit(full, visitor);
		else if (stat.isFile()) visitor(full, stat);
	}
}

function walkSize(dir) {
	let total = 0;
	visit(dir, (_full, stat) => {
		total += stat.size;
	});
	return total;
}

function bytesLabel(n) {
	if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GiB`;
	if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
	if (n >= 1024) return `${Math.round(n / 1024)} KiB`;
	return `${n} bytes`;
}
