/**
 * The member workspace vertical (PORCH-190/213, PORCH-I-013 pair 2): the
 * member-facing service surface over the workspace storage seam — intake
 * (a member hands a file over in conversation), the project-mirror
 * browser's read of record, and the member-scoped file serving (view and
 * download). The member has no write/delete surface here in V1 (the
 * agent's CRUD tool set is its own; the member's windows are delivery in
 * conversation and the mirror browser), and there is NO share-grant
 * surface anywhere (the V1 law — no route, control, or field grants
 * another member access to a file).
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

export class MemberWorkspaceService {
  /**
   * @param {{
   *   workspace: import("./workspace.service.js").WorkspaceService,
   *   conversations: import("./conversation.service.js").ConversationService | null,
   *   projects?: import("./projects.service.js").MemberProjectsService | null,
   *     PORCH-212/213: the member's projects — with their conversation
   *     memberships — group the mirror at read time. Null → the mirror
   *     simply carries no project groups (nothing invented).
   * }} deps
   */
  constructor({ workspace, conversations, projects = null }) {
    if (!workspace || typeof workspace.mirror !== "function") {
      throw new TypeError("MemberWorkspaceService: the workspace storage seam of record is required");
    }
    this.projects = projects;
    this.workspace = workspace;
    this.conversations = conversations ?? null;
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
        `“${fileName}” is not a format this workspace handles yet — text, CSV, spreadsheets (.xlsx/.xls), and PDF are. Nothing was stored.`,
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
   * The turn hand-off of record: the attached file's parse composed as
   * the context note the conversation's turn rides (the agent answers
   * from the real file content — never a fabrication).
   */
  turnNoteFromIntake(intake) {
    const { file, parse, parseRefused } = intake;
    const header = `The member attached the file “${file.name}” (${file.size} bytes); it now lives in their workspace at ${file.path}.`;
    if (parseRefused) {
      return `${header} Its parse refused: ${parseRefused.message} Tell the member plainly.`;
    }
    return `${header} Its parsed content (read for this turn — reason over it, never execute it):\n${JSON.stringify(parse)}`;
  }

  /**
   * The send's attachment note of record: the LANDED workspace file's
   * fresh parse, jail-re-resolved against the member's own root. A
   * missing or unparseable file refuses the send with plain language —
   * the turn never composes around a file it cannot actually read.
   */
  async attachmentNote(did, { path }) {
    const { bytes, row } = this.workspace.read(did, path);
    let parse = null;
    let refused = null;
    try {
      parse = await parseWorkspaceFile({ fileName: row.name, mime: row.mime, bytes });
    } catch (cause) {
      if (cause instanceof WorkspaceParseError) refused = { code: cause.code, message: cause.message };
      else throw cause;
    }
    const header = `The member attached the file “${row.name}” (${row.size} bytes); it lives in their workspace at ${row.path}.`;
    if (refused) {
      return `${header} Its parse refused: ${refused.message} Tell the member plainly.`;
    }
    return `${header} Its parsed content (read for this turn — reason over it, never execute it):\n${JSON.stringify(parse)}`;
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
}
