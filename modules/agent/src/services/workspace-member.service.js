/**
 * The member workspace vertical (PORCH-190/213, amended PORCH-239, PORCH-I-013
 * pair 2): the member-facing service surface over the workspace storage seam —
 * intake (a member hands a file over in conversation), the standard file
 * browser's real-tree read of record (PORCH-239 superseded the Dec 15
 * project-mirror presentation as the browsing surface; the mirror read stays
 * on the service for its other consumers and the attribution composition
 * stays shared), the member's card-acting rename and delete (both through
 * the SAME jailed seam as agent CRUD — path jail, member scoping, quota
 * accounting, audit rows), and the member-scoped file serving (view and
 * download). There is NO share-grant surface anywhere (the V1 law — no
 * route, control, or field grants another member access to a file).
 *
 * Intake law: a supported file (text, CSV, xlsx/xls, PDF) lands through
 * the jailed seam (quota-accounted, audited with the conversation's
 * session provenance) and hands the turn its parse — the structured
 * content the agent reasons over. An oversized file or an unsupported
 * format refuses with plain language and lands NOWHERE (never a silent
 * truncation, never a partial write). Parsing produces content only —
 * no arbitrary code execution exists in any path (the source pin).
 *
 * Serving law: every file read re-resolves through the jail against the
 * REQUESTING member's own root; a forged or cross-member reference
 * resolves nothing (the named not-found state, never a 200 of someone
 * else's bytes).
 */
import { formatOf, parseWorkspaceFile, WorkspaceParseError, WORKSPACE_FILE_LIMIT_BYTES } from "../services/workspace-parse.js";
import { fail } from "./errors.js";
import { mimeOfPath } from "./workspace.service.js";
import { randomBytes } from "node:crypto";

/** The plain-language guidance per media kind the hand-off and the intake
 * turn note both read (one source beside the kind of record). */
export function mediaKindGuidance(kind) {
  if (kind === "image") return "Its pixels ride the turn's prompt — describe what you see, and if your model cannot take images, say so plainly.";
  if (kind === "video") return "Its frames ride the turn's prompt as sampled images — reason over them; say plainly if you cannot view them.";
  if (kind === "audio") return "Its transcript of record is composed at send time by the transcription stage.";
  return "The file lives in the member's workspace.";
}

/**
 * The member-scoped html-serving grant machinery (PORCH-240): the ambient
 * session credential the served page's browser rides. The member's click
 * (a bearer-authenticated call) mints ONE grant bound to the verified
 * member; the serving family resolves every request's grant to a member
 * and serves only that member's own root (the member scoping is the
 * grant→did resolve, never URL state, never a path segment).
 */
export const WORKSPACE_SERVING_COOKIE = "porchlight_workspace_view";
/** The grant's lifetime — renewed on every html click. */
export const WORKSPACE_SERVING_TTL_MS = 24 * 60 * 60 * 1000;

/** The html family of record (the served-live family): text/html by mime. */
export function htmlFamilyOf(mime = "") {
	return mime === "text/html";
}

export class MemberWorkspaceService {
  #grants = new Map();

  /**
   * @param {{
   *   workspace: import("./workspace.service.js").WorkspaceService,
   *   conversations: import("./conversation.service.js").ConversationService | null,
   *   projects?: import("./projects.service.js").MemberProjectsService | null,
   *     PORCH-212/213: the member's projects — with their conversation
   *     memberships — group the mirror at read time. Null → the mirror
   *     simply carries no project groups (nothing invented).
   *   media?: import("./media-intake.service.js") | null,
   *     PORCH-218: the member attachment's media lane — video frame rows
   *     (hub-side bundled ffmpeg). Null → a video attachment lands and the
   *     hand-off notes the lane's absence plainly (never a silent skip).
   *   transcription?: import("./transcription.service.js").TranscriptionService | null,
   *     PORCH-218: the member attachment's audio transcription stage (the
   *     whisper-class local stage of record). Null → an audio attachment
   *     lands and the hand-off composes the stage's plain-language
   *     unprovisioned note (never silent, never a fabricated transcript).
   * }} deps
   */
  constructor({ workspace, conversations, projects = null, media = null, transcription = null }) {
    if (!workspace || typeof workspace.mirror !== "function") {
      throw new TypeError("MemberWorkspaceService: the workspace storage seam of record is required");
    }
    this.projects = projects;
    this.workspace = workspace;
    this.conversations = conversations ?? null;
    this.media = media;
    this.transcription = transcription;
  }

  /**
   * The project mirror of record (PORCH-213): the member's files
   * grouped under the member's projects — the newest workspace-touch
   * audit row's project key first (the agent's explicit filing), else
   * the acting conversation's project membership, else the ONE unfiled
   * bucket. Read-time composition over the jailed enumeration + the
   * audit provenance + the membership records — never a storage
   * change, never a second hierarchy; re-filing is a membership edit
   * re-projected on the next read.
   */
  async mirror(did) {
    const files = this.workspace.list(did).files;
    const provenance = await this.workspace.provenanceFor(did);
    let sessionRows = [];
    if (this.conversations) {
      try {
        sessionRows = (await this.conversations.conversations(did)).conversations ?? [];
      } catch (cause) {
        // A member whose agent (or store) has not landed yet has no
        // conversation list to mirror into: every file renders unfiled —
        // the never-hidden law, never an invented session.
        if (!["E_AGENT_REQUIRED", "E_STORE_NOT_CONFIGURED"].includes(cause?.code)) throw cause;
      }
    }
    // PORCH-212/213: the member's projects ride the same read-time
    // projection — filed material and the conversations' project
    // membership render their files under the project (the browser
    // family's grouping key of record).
    let projectRows = [];
    if (this.projects) {
      try {
        projectRows = (await this.projects.list(did)).projects ?? [];
      } catch (cause) {
        if (!["E_AGENT_REQUIRED"].includes(cause?.code)) throw cause;
      }
    }
    return this.workspace.mirror(files, sessionRows, provenance, projectRows);
  }

  /**
   * Intake of record: the member hands a file over in conversation. The
   * ceiling and the format check precede the landing (nothing oversized
   * or unsupported ever stores) and a landed file audits with the
   * acting conversation's session context (the mirror's provenance).
   *
   * @returns {Promise<{ file: object, parse: object | null, parseRefused?: { code: string, message: string } }>}
   */
  async intake(did, { fileName, mime = null, bytes, session }) {
    if (typeof fileName !== "string" || fileName.trim().length === 0) {
      return fail("E_VALIDATION", "Name the file you're handing to your agent.");
    }
    if (typeof session !== "string" || session.trim().length === 0) {
      return fail("E_VALIDATION", "A file lands in a conversation — send it from the conversation it belongs to.");
    }
    if (!bytes || !Buffer.isBuffer(bytes) || bytes.length === 0) {
      return fail("E_VALIDATION", "That upload carried no file material.");
    }
    if (bytes.length > WORKSPACE_FILE_LIMIT_BYTES) {
      return fail(
        "E_WORKSPACE_FILE_TOO_LARGE",
        `That file is larger than the workspace file limit of ${Math.round(WORKSPACE_FILE_LIMIT_BYTES / (1024 * 1024))} MiB — nothing was stored and nothing was truncated. Send a smaller or split file.`,
      );
    }
    if (!formatOf(fileName, mime)) {
      return fail(
        "E_PARSE_UNSUPPORTED",
        `“${fileName}” is not a format this workspace handles yet — text, CSV, spreadsheets (.xlsx/.xls), PDF, images, video, audio, and .zip archives are. Nothing was stored.`,
      );
    }
    const path = this.#landingName(did, fileName.trim());
    const file = await this.workspace.write(did, { path, content: bytes, via: "intake", session });
    let parse = null;
    let parseRefused = null;
    try {
      parse = await parseWorkspaceFile({ fileName: file.name, mime: file.mime ?? mime, bytes });
    } catch (cause) {
      if (cause instanceof WorkspaceParseError) parseRefused = { code: cause.code, message: cause.message };
      else throw cause;
    }
    return { file, parse, ...(parseRefused ? { parseRefused } : {}) };
  }

  /**
   * The turn hand-off of record: the attached file's content composed as
   * the context notes the conversation's turn rides (the agent answers
   * from the real file content — never a fabrication).
   */
  turnNoteFromIntake(intake) {
    const { file, parse, parseRefused } = intake;
    const header = `The member attached the file “${file.name}” (${file.size} bytes); it now lives in their workspace at ${file.path}.`;
    if (parseRefused) {
      return `${header} Its parse refused: ${parseRefused.message} Tell the member plainly.`;
    }
    if (parse?.kind && parse.kind !== "text" && parse.kind !== "csv" && parse.kind !== "spreadsheet" && parse.kind !== "pdf") {
      // PORCH-218: media/kind descriptors ride as their hand-off notes do —
      // the same kind-aware composition the send hand-off composes.
      return `${header} File kind: ${parse.kind}. ${mediaKindGuidance(parse.kind)}`;
    }
    return `${header} Its parsed content (read for this turn — reason over it, never execute it):\n${JSON.stringify(parse)}`;
  }

  /**
   * The send's attachment hand-off of record: the LANDED workspace file
   * re-read, jail-re-resolved against the member's own root, and composed
   * into the turn's notes + media rows by its kind (PORCH-190's note law,
   * PORCH-218's kind additions):
   *
   * - text/CSV/spreadsheet/PDF: the bounded parse as the context note.
   * - image: the file's own bytes as ONE vision media row (the inference
   *   seam's turn-scoped payload; a non-vision model receives nothing
   *   structurally and the loop directs the plain "can't take a look" answer).
   * - video: hub-side sampled frames (bundled ffmpeg) as vision rows.
   * - audio: the transcription stage's transcript of record as the note.
   * - archive: its bounded entry manifest as the note.
   *
   * A missing file refuses the send with plain language — the turn never
   * composes around a file it cannot actually read. Media exists only
   * inside the turn being processed (never a memory entry, never a
   * context document).
   *
   * @returns {Promise<{ notes: string[], media: Array<{ mime: string, imageBase64: string }> }>}
   */
  async attachmentNote(did, { path }) {
    const { bytes, row } = this.workspace.read(did, path);
    const kind = formatOf(row.name, row.mime);
    const header = `The member attached the file “${row.name}” (${row.size} bytes); it lives in their workspace at ${row.path}.`;
    if (kind === "image") {
      let mime = row.mime ?? "image/jpeg";
      if (!String(mime).startsWith("image/")) mime = "image/jpeg";
      return {
        notes: [`${header} Its pixels ride this turn's prompt — describe what you see, and if your model cannot take images, say so plainly.`],
        media: [{ mime, imageBase64: bytes.toString("base64") }],
      };
    }
    if (kind === "video") {
      if (!this.media || typeof this.media.videoFrameRows !== "function") {
        return { notes: [`${header} Video frame sampling is not available on this hub yet — the file itself is unchanged in the workspace. Tell the member plainly.`], media: [] };
      }
      const sampled = await this.media.videoFrameRows(bytes);
      if (sampled.frames.length === 0) {
        return { notes: [`${header} Its bytes could not be decoded into frames — nothing was sampled, nothing faked. Tell the member plainly.`], media: [] };
      }
      return {
        notes: [
          `${header} ${sampled.frames.length} frame${sampled.frames.length === 1 ? "" : "s"} sampled from the video ride this turn's prompt as pixel content${sampled.durationSeconds != null ? ` (the clip runs ${sampled.durationSeconds.toFixed(1)}s)` : ""} — reason over the frames, never pretend to hear or play it. If your model cannot take images, say so plainly.`,
          ...(sampled.truncated ? ["Some planned frames did not sample (a short or undecodable stretch) — the frames present are the video's sight for this turn, stated honestly."] : []),
        ],
        media: sampled.frames.map((imageBase64) => ({ mime: "image/jpeg", imageBase64 })),
      };
    }
    if (kind === "audio") {
      let answer;
      if (this.transcription && typeof this.transcription.transcribe === "function") {
        answer = await this.transcription.transcribe({ bytes, fileName: row.name });
      } else {
        answer = { text: null, refused: "Audio transcription isn't wired on this hub yet — the stage's seam is absent." };
      }
      if (answer.text != null) {
        const transcript = answer.text.length > 0 ? answer.text : "(no speech heard)";
        return {
          notes: [`${header} Its transcript of record (the transcription stage read it for this turn — reason over it, never invent beyond it):\n${transcript}`],
          media: [],
        };
      }
      return {
        notes: [`${header} It is an audio recording. Its transcription refused: ${answer.refused}`],
        media: [],
      };
    }
    let parse = null;
    let refused = null;
    try {
      parse = await parseWorkspaceFile({ fileName: row.name, mime: row.mime, bytes });
    } catch (cause) {
      if (cause instanceof WorkspaceParseError) refused = { code: cause.code, message: cause.message };
      else throw cause;
    }
    if (refused) {
      return { notes: [`${header} Its parse refused: ${refused.message} Tell the member plainly.`], media: [] };
    }
    if (parse?.kind === "archive") {
      return { notes: [`${header} A .zip archive — its entry manifest (bounded) is this turn's read; reason over the names, never execute anything from it:\n${JSON.stringify(parse)}`], media: [] };
    }
    return { notes: [`${header} Its parsed content (read for this turn — reason over it, never execute it):\n${JSON.stringify(parse)}`], media: [] };
  }

  /**
   * The standard browser's read of record (PORCH-239): the member's REAL
   * workspace tree — the directories the agent's writes created, rooted
   * at the member root, every live file inside them. The store itself
   * never reorganizes and no second hierarchy is invented (the tree IS
   * the agent's real paths). Files carry the meta the hover card renders
   * (size, modified time, mime) plus the originating-conversation
   * provenance composed through the audit attribution with the ONE
   * conversation list of record — resolved names only, never DIDs, and
   * provenance that resolves nowhere renders the client's plain fallback.
   *
   * @returns {Promise<{ entries: Array<object> }>}
   */
  async tree(did) {
    const read = this.workspace.tree(did);
    const files = read.entries.filter((entry) => entry.kind === "file");
    if (files.length === 0) return read;
    const provenance = await this.workspace.provenanceFor(did);
    const attributed = this.workspace.attributionOf(files, provenance);
    let sessionRows = [];
    if (this.conversations) {
      try {
        sessionRows = (await this.conversations.conversations(did)).conversations ?? [];
      } catch (cause) {
        // A member whose agent (or store) has not landed yet has no
        // conversation list to attribute against: provenance renders the
        // plain fallback — the never-invented law, never a fabricated
        // conversation.
        if (!["E_AGENT_REQUIRED", "E_STORE_NOT_CONFIGURED"].includes(cause?.code)) throw cause;
      }
    }
    const sessionLabels = new Map(
      (sessionRows ?? []).filter((s) => s && typeof s.id === "string").map((s) => [s.id, s.label ?? null]),
    );
    return {
      entries: read.entries.map((entry) => {
        if (entry.kind !== "file") return entry;
        const info = attributed.get(entry.path);
        if (!info) return { ...entry, provenance: null };
        const sessionLabel = info.session != null ? sessionLabels.get(info.session) ?? null : null;
        return { ...entry, provenance: { label: sessionLabel || null, via: info.via ?? null, session: info.session ?? null, at: info.at ?? null } };
      }),
    };
  }

  /**
   * The member's rename (PORCH-239, the card action): a member-acting
   * operation through the SAME jailed seam as agent CRUD — the path jail
   * on both endpoints, member scoping (the member names only their own
   * workspace), quota accounting, and the audit row with the member's
   * attribution. The card renames in place: the target folder is the
   * file's own; the new name is one plain name (no directories, no
   * escapes). Refusals ride the family's plain language.
   *
   * PORCH-248 (the directory-rename ruling, Brian, Dec 17, 2026: "A user
   * should be able to rename a directory though"): a DIRECTORY re-homes
   * through the same seam's move — the whole subtree lands under the new
   * name (every child path moves with it), jailed on both resolved paths
   * before any filesystem touch, collision-refusing, quota-neutral,
   * member-attributed. One operation, two shapes; never two mechanisms.
   */
  async renameFile(did, { path, name }) {
    if (typeof name !== "string" || name.trim().length === 0) {
      return fail("E_VALIDATION", "Name the file's new name — an unnamed rename renames nothing.");
    }
    const trimmed = name.trim();
    if (trimmed === "." || trimmed === ".." || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("\0")) {
      return fail("E_VALIDATION", "A file name is one name — it carries no folders and no path escapes.");
    }
    const from = typeof path === "string" ? path : "";
    if (from.trim().length === 0) {
      return fail("E_VALIDATION", "Name the workspace file to rename.");
    }
    const folder = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
    const to = folder ? `${folder}/${trimmed}` : trimmed;
    const row = this.workspace.stat(did, from);
    if (row.kind === "dir") {
      return this.workspace.move(did, { path: from, destination: to, via: "member" });
    }
    return this.workspace.rename(did, { path: from, to, via: "member" });
  }

  /**
   * The member's delete (PORCH-239, the card action): a member-acting
   * operation through the SAME jailed seam as agent CRUD — the path jail,
   * member scoping, and the audited, irreversible-in-V1 shape (no trash,
   * no versioning is invented). The confirm rides the card's own dialog;
   * here the act lands.
   *
   * PORCH-248 (the directory-delete carry): a FOLDER's confirmed delete
   * carries its subtree through the seam's jailed deleteTree — every file
   * beneath goes with the folder under the same irreversibility, one
   * audit row, the member's attribution.
   */
  async deleteFile(did, { path }) {
    const from = typeof path === "string" ? path.trim() : "";
    const row = this.workspace.stat(did, from);
    if (row.kind === "dir") {
      return this.workspace.deleteTree(did, { path: from, via: "member" });
    }
    return this.workspace.delete(did, { path: from, via: "member" });
  }

  /**
   * The member's move of record (PORCH-248, the drag-and-drop carrier):
   * the member-acting consumer of the ONE jailed storage-seam move the
   * agent's workspace_move tool rides (the drag is the member-facing
   * trigger; the agent tool is the agent-facing one; one operation, two
   * consumers, never two mechanisms). The drop composes the destination —
   * a folder path plus the row's own name (the row moves into it) or the
   * bare name at the root (the row moves up a level) — and the seam keeps
   * every law: the jail on both resolved paths (normalization, traversal
   * and symlink refusal, member scoping), the collision refusal in plain
   * language before any touch, quota-neutral intra-member accounting, audit
   * rows with the member's attribution, and whole-directory carries.
   */
  async moveFile(did, { path, destination }) {
    const from = typeof path === "string" ? path.trim() : "";
    if (from.length === 0) {
      return fail("E_VALIDATION", "Name the workspace file or folder to move — the drag moved nothing.");
    }
    if (typeof destination !== "string" || destination.trim().length === 0) {
      return fail("E_VALIDATION", "Name the destination path — a move lands somewhere, or it is not a move.");
    }
    return this.workspace.move(did, {
      path: from,
      destination: destination.trim(),
      via: "member",
    });
  }

  /**
   * The intake's landing name of record: the file's own name when free;
   * a suffixed variant when the workspace already holds it (an intake
   * never overwrites the agent's files, and never truncates anything).
   */
  #landingName(did, fileName) {
    const dot = fileName.lastIndexOf(".");
    const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
    const ext = dot > 0 ? fileName.slice(dot) : "";
    for (let n = 1; n < 100; n++) {
      const candidate = n === 1 ? fileName : `${stem}-${n}${ext}`;
      try {
        this.workspace.stat(did, candidate);
      } catch (cause) {
        if (cause?.code === "E_WORKSPACE_FILE_NOT_FOUND") return candidate;
        throw cause;
      }
    }
    return fail("E_VALIDATION", "This workspace already holds that member's file under every variant of the name — clean up with your agent first.");
  }

  /**
   * Member-scoped serving of record: the file's bytes + mime, jail-re-
   * resolved against the REQUESTING member's root (view inline with the
   * safe mimes; the caller sets the Content-Disposition).
   */
  fileForServing(did, path) {
    const { bytes, row } = this.workspace.read(did, path);
    return { bytes, mime: row.mime ?? mimeOfPath(row.path), row };
  }

  /**
   * The html view-link of record (PORCH-240, the member's click, amended of
   * record Dec 18/19: the URL carries the member id — "needs to have userid
   * in the URL"): the file resolves through the JAILED serving seam first
   * (an escape refuses, a missing file answers the family's not-found), the
   * html family alone composes the link, and ONE serving grant mints —
   * bound to the verified member the bearer session resolved, never to a
   * caller-supplied identity (a member grants nobody: the no-share-grant
   * law carries). The URL is the member-scoped virtual-directory shape:
   * `/<member id>/<workspace path>` — the member names whose workspace the
   * page lives in, and the serving family refuses any grant that does not
   * belong to that member.
   *
   * @returns {{ url: string, cookie: { name: string, value: string, maxAgeSeconds: number } }}
   */
  htmlLink(did, path) {
    if (typeof path !== "string" || path.trim().length === 0) {
      return fail("E_VALIDATION", "Name the workspace page to open.");
    }
    const served = this.fileForServing(did, path);
    if (!htmlFamilyOf(served.mime)) {
      return fail("E_VALIDATION", `“${served.row.path}” is not an html page — only the html family renders live in a new tab.`);
    }
    const token = randomBytes(24).toString("hex");
    this.#pruneGrants();
    this.#grants.set(token, { did, expiresAt: Date.now() + WORKSPACE_SERVING_TTL_MS });
    return {
      url: `/${encodeURIComponent(did)}/${served.row.path.split("/").map(encodeURIComponent).join("/")}`,
      cookie: { name: WORKSPACE_SERVING_COOKIE, value: token, maxAgeSeconds: Math.round(WORKSPACE_SERVING_TTL_MS / 1000) },
    };
  }

  /**
   * The serving grant's member resolve: the token a served page's browser
   * carries resolves to the ONE member it was minted for — unknown, expired,
   * or absent grants resolve nothing (the family's anonymous refusal class,
   * never an unauthenticated serve).
   */
  resolveServingGrant(token) {
    if (typeof token !== "string" || token.length === 0) return null;
    const grant = this.#grants.get(token);
    if (!grant) return null;
    if (Date.now() > grant.expiresAt) {
      this.#grants.delete(token);
      return null;
    }
    return grant.did;
  }

  #pruneGrants() {
    const now = Date.now();
    for (const [token, grant] of this.#grants) {
      if (now > grant.expiresAt) this.#grants.delete(token);
    }
  }
}
