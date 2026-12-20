/**
 * Migration service (PORCH-151) — the per-member nanobot-class import into
 * the driftless-native stores. The source runtime is never a post-migration
 * dependency (the founding ruling: migration, not coexistence): the ONLY
 * input surface is a one-time export ARTIFACT — a plain document validated
 * against the schema check below BEFORE any write. There is no process
 * bridge, no socket, no live hand-off: a document that carries anything
 * beyond the artifact shape is materially different from the expected shape
 * and blocks with an explicit state rather than a lossy guess (TS 3).
 *
 * Per-member mechanics of record (TS 3):
 *   - imports are explicit per-member actions (admin-gated) with a READ-BACK;
 *   - a failed import stops that member's migration with a plain-language
 *     reason, retryable, never half-landed (the write plan tracks every key
 *     it touches and rolls the member's own namespace back on any failure);
 *   - the landed shape IS the driftless-native shape: topics + memory +
 *     soul + keyset ride @porchlight/agent-runtime's own per-member stores
 *     (MemberStore member:<id>:<scope> keying), so the member's first agent
 *     session carries the imported topics with no translation step;
 *   - re-migration of an already-migrated member refuses with the explicit
 *     already-migrated state; a failed import leaves nothing landed and
 *     retries freely.
 */
import { fail } from "./errors.js";
import { requireAdmin } from "./profiles.service.js";
import { ingestWorkspaceZip, MACHINERY_CLASSES, FILE_EXCLUSION_CLASSES, isMachineryTopicName } from "./workspace-ingestion.js";
import {
  composeAgentPersonaMapping,
  composeUserProfileMapping,
  draftUserProfilePrompt,
  parseDraftedKeys,
  machineryClassifyPrompt,
  parseMachineryVerdicts,
  MACHINERY_TEXT_CLASS_LIMIT,
} from "./migration-composition.js";
import {
  topicAnalysisRead,
  topicSegmentPrompt,
  parseTopicSegments,
  dateTopicSegments,
  topicSummaryWindows,
  topicMemoryPrompt,
  composeTopicSummary,
  composeTopicKeep,
  TOPIC_SEGMENT_ENTRY_LIMIT,
  TOPIC_SEGMENT_CHAR_LIMIT,
  TOPIC_SUMMARY_LIMIT,
} from "./migration-composition.js";
import { PROFILE_ABOUT_KEY } from "./agents.service.js";
import { MemoryStream, TopicsStore, KeysetStore, SessionsStore, createMemberStores, normalizeSoul, SESSION_DEFAULT, SUMMARIZER_LAW, parseTopicSummaryLines } from "@porchlight/agent-runtime";
import { WORKSPACE_FILE_LIMIT_BYTES, migrationInferable } from "./workspace-parse.js";

/** The one export schema of record this import accepts. */
export const MIGRATION_FORMAT = "porchlight-agent-migration/1";

/** Source runtimes accepted by the owner workspace ingestion head. */
export const MIGRATION_SOURCES = ["nanobot-class", "nanobot", "hermes", "openclaw"];

const ARTIFACT_KEYS = new Set(["format", "source", "sourceRuntime", "memberId", "exportId", "exportedAt", "config", "memory", "sessions", "topics", "files", "userDescription", "skills", "skillFlags", "excluded", "sessionFlags", "fileExclusions", "fileSkipFlags", "parseFlags", "importantInfo", "cronJobs", "cronExclusions", "cronFlags"]);
/** PORCH-267: the important-info entry row and the cron job row + exclusion/flag keys of record. */
const IMPORTANT_INFO_KEYS = new Set(["label", "value"]);
const CRON_JOB_KEYS = new Set(["title", "instructions", "spec", "tz", "kind"]);
const CRON_EXCLUSION_CLASSES = new Set(["dream", "machinery"]);
const CRON_EXCLUSION_KEYS = new Set(["subject", "reason", "class"]);
const DESCRIPTION_KEYS = new Set(["text", "at", "origin"]);
const CONFIG_KEYS = new Set(["soul", "keyset"]);
/** PORCH-249: the skill record keys + caps of record — the library's own caps, mirrored at the schema check. */
const SKILL_KEYS = new Set(["name", "description", "whenToUse", "instructions"]);
const SKILL_CAPS = { name: 80, description: 400, whenToUse: 400, instructions: 20000 };
const SKILL_FLAG_KEYS = new Set(["file", "reason"]);
/** PORCH-263: the excluded-machinery class keys + the skip-flags keys of record. */
const EXCLUDED_KEYS = new Set(MACHINERY_CLASSES);
const SESSION_FLAG_KEYS = new Set(["subject", "reason"]);
/** PORCH-265: the deterministic landing-scope exclusion class keys (the workspace arm's filter). */
const FILE_EXCLUSION_KEYS = new Set(Object.keys(FILE_EXCLUSION_CLASSES));
/** PORCH-297: the archive tolerance's per-file curator rows — {subject, reason, landed?}, bounded. */
const FILE_SKIP_FLAG_KEYS = new Set(["subject", "reason", "landed"]);
const PARSE_FLAG_KEYS = new Set(["subject", "reason"]);
const CURATION_ROW_LIMIT = 5000;
/** The machinery-classification pass's bounded batch shape (per inference call). */
const MACHINERY_BATCH = 4;
/** PORCH-276: the topic-name screen of record (the consolidation-prompt class beside the shared machinery-vocabulary class). */
const topicNameMachinery = isMachineryTopicName;
const ENTRY_ROLES = new Set(["user", "agent", "tool"]);
const MEMORY_KEYS = new Set(["entries"]);
const ENTRY_KEYS = new Set(["role", "text", "topic", "at", "tool", "session"]);
const FILE_ENTRY_KEYS = new Set(["path", "at", "bytes"]);
const TOPIC_KEYS = new Set(["name", "createdAt", "title", "summary", "driftBoundaries"]);
const SESSION_KEYS = new Set(["id", "label"]);
const MEMBER_ID = /^(?:did:[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*|[A-Za-z0-9_-]+)$/;

function isIso(value) {
  return typeof value === "string" && value.length > 0 && !Number.isNaN(Date.parse(value));
}

function plainKeys(keys) {
  return keys.map((k) => `"${k}"`).join(", ");
}

/**
 * The migration schema check of record for ac-1 (TS 3: validated against a
 * schema check before writing; a failed import stops that member's
 * migration with a plain-language reason). Strict on purpose: exact known
 * keys at every level. Unknown or missing required fields are materially
 * different from the expected shape → block with an explicit reason.
 *
 * @param {unknown} doc the export artifact document
 * @returns {{
 *   memberId: string, exportId: string, source: string, exportedAt: string,
 *   soul: object|null, keyset: Record<string, string>|null,
 *   entries: object[], topics: object[],
 * }}
 */
export function validateExport(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    const what = doc === null ? "null" : Array.isArray(doc) ? "an array" : typeof doc;
    return fail("E_MIGRATION_REJECTED", `The export must be a JSON object (an export artifact document), not ${what}.`);
  }
  const unknown = Object.keys(doc).filter((k) => !ARTIFACT_KEYS.has(k));
  if (unknown.length) {
    return fail(
      "E_MIGRATION_REJECTED",
      `This export is not a ${MIGRATION_FORMAT} artifact: unexpected field(s) ${plainKeys(unknown)}. The import does not guess at foreign shapes — reshape the source runtime's export into the artifact of record first.`,
    );
  }
  if (doc.format !== MIGRATION_FORMAT) {
    return fail("E_MIGRATION_REJECTED", `Unrecognized export format ${JSON.stringify(doc.format ?? null)}; this hub imports ${MIGRATION_FORMAT} artifacts only.`);
  }
  if (typeof doc.source !== "string" || !MIGRATION_SOURCES.includes(doc.source)) {
    return fail("E_MIGRATION_REJECTED", `Unknown or missing export source ${JSON.stringify(doc.source ?? null)}; expected one of ${MIGRATION_SOURCES.join(", ")}.`);
  }
  if (doc.sourceRuntime !== undefined && (typeof doc.sourceRuntime !== "string" || !["nanobot", "hermes", "openclaw"].includes(doc.sourceRuntime))) {
    return fail("E_MIGRATION_REJECTED", `Unknown source runtime ${JSON.stringify(doc.sourceRuntime)}; expected nanobot, hermes, or openclaw.`);
  }
  if (typeof doc.memberId !== "string" || !MEMBER_ID.test(doc.memberId)) {
    return fail("E_MIGRATION_REJECTED", "The export's memberId must be a plain identifier (letters, digits, dash, underscore) — it names the member's storage namespace.");
  }
  if (typeof doc.exportId !== "string" || doc.exportId.trim().length === 0) {
    return fail("E_MIGRATION_REJECTED", "The export artifact must carry an exportId — its one-time identity.");
  }
  if (!isIso(doc.exportedAt)) {
    return fail("E_MIGRATION_REJECTED", "The export artifact must carry an exportedAt ISO-8601 timestamp.");
  }
  if (doc.config !== undefined && (!doc.config || typeof doc.config !== "object" || Array.isArray(doc.config))) {
    return fail("E_MIGRATION_REJECTED", "The export's config must be an object with soul and/or keyset.");
  }
  if (doc.topics !== undefined && !Array.isArray(doc.topics)) {
    return fail("E_MIGRATION_REJECTED", "The export's topics must be an array of {name, createdAt?}.");
  }
  if (!doc.memory || typeof doc.memory !== "object" || Array.isArray(doc.memory)) {
    return fail("E_MIGRATION_REJECTED", "The export must carry a memory section (the member's interaction stream).");
  }
  const memoryUnknown = Object.keys(doc.memory).filter((k) => !MEMORY_KEYS.has(k));
  if (memoryUnknown.length) {
    return fail("E_MIGRATION_REJECTED", `Unknown field(s) in the export's memory section: ${plainKeys(memoryUnknown)}.`);
  }
  if (!Array.isArray(doc.memory.entries)) {
    return fail("E_MIGRATION_REJECTED", "The export's memory.entries must be an array of interaction entries.");
  }
  const sessions = (doc.sessions ?? [{ id: SESSION_DEFAULT, label: "Main conversation" }]).map((session, i) => {
    if (!session || typeof session !== "object" || Array.isArray(session)) {
      return fail("E_MIGRATION_REJECTED", `sessions[${i}] must be an object with id and optional label.`);
    }
    const bad = Object.keys(session).filter((k) => !SESSION_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in sessions[${i}]: ${plainKeys(bad)}.`);
    if (typeof session.id !== "string" || !session.id.trim() || session.id.includes("/")) {
      return fail("E_MIGRATION_REJECTED", `sessions[${i}].id must be a non-empty key-safe session id.`);
    }
    if (session.label !== undefined && session.label !== null && typeof session.label !== "string") {
      return fail("E_MIGRATION_REJECTED", `sessions[${i}].label must be a string when present.`);
    }
    return { id: session.id, label: session.label ?? null };
  });
  const sessionIds = new Set(sessions.map((session) => session.id));
  if (sessionIds.size !== sessions.length) return fail("E_MIGRATION_REJECTED", "The export cannot map duplicate session ids.");

  const config = doc.config ?? {};
  const configUnknown = Object.keys(config).filter((k) => !CONFIG_KEYS.has(k));
  if (configUnknown.length) {
    return fail("E_MIGRATION_REJECTED", `Unknown field(s) in the export's config: ${plainKeys(configUnknown)}.`);
  }
  let soul = null;
  if (config.soul !== undefined) {
    try {
      soul = normalizeSoul(config.soul);
    } catch {
      return fail("E_MIGRATION_REJECTED", "The export's config.soul is not a valid SOUL document (identity required; optional voice string and law list).");
    }
  }
  let keyset = null;
  if (config.keyset !== undefined) {
    if (!config.keyset || typeof config.keyset !== "object" || Array.isArray(config.keyset)) {
      return fail("E_MIGRATION_REJECTED", "The export's config.keyset must be an object of name → secret.");
    }
    keyset = { ...config.keyset };
    for (const [name, secret] of Object.entries(keyset)) {
      if (typeof secret !== "string") {
        return fail("E_MIGRATION_REJECTED", `The export's config.keyset entry "${name}" must map the name to a string secret.`);
      }
    }
  }

  const entries = doc.memory.entries.map((e, i) => {
    if (!e || typeof e !== "object" || Array.isArray(e)) {
      return fail("E_MIGRATION_REJECTED", `memory.entries[${i}] must be an object.`);
    }
    const bad = Object.keys(e).filter((k) => !ENTRY_KEYS.has(k));
    if (bad.length) {
      return fail("E_MIGRATION_REJECTED", `Unknown field(s) in memory.entries[${i}]: ${plainKeys(bad)}.`);
    }
    if (!ENTRY_ROLES.has(e.role)) {
      return fail("E_MIGRATION_REJECTED", `memory.entries[${i}].role ${JSON.stringify(e.role ?? null)} is not one of user, agent, tool.`);
    }
    if (e.role === "tool" && typeof e.tool !== "string") {
      return fail("E_MIGRATION_REJECTED", `memory.entries[${i}] has role "tool" and must carry the tool name.`);
    }
    if (typeof e.text !== "string") {
      return fail("E_MIGRATION_REJECTED", `memory.entries[${i}].text must be a string.`);
    }
    if (typeof e.topic !== "string" || !e.topic.trim()) {
      return fail("E_MIGRATION_REJECTED", `memory.entries[${i}].topic must be a non-empty topic name.`);
    }
    if (!isIso(e.at)) {
      return fail("E_MIGRATION_REJECTED", `memory.entries[${i}].at must be an ISO-8601 timestamp.`);
    }
    if (e.session !== undefined && (typeof e.session !== "string" || !sessionIds.has(e.session))) {
      return fail("E_MIGRATION_REJECTED", `memory.entries[${i}].session must reference one of the export's sessions.`);
    }
    return e;
  });

  const topics = (doc.topics ?? []).map((t, i) => {
    if (!t || typeof t !== "object" || Array.isArray(t)) {
      return fail("E_MIGRATION_REJECTED", `topics[${i}] must be an object {name, createdAt?}.`);
    }
    const bad = Object.keys(t).filter((k) => !TOPIC_KEYS.has(k));
    if (bad.length) {
      return fail("E_MIGRATION_REJECTED", `Unknown field(s) in topics[${i}]: ${plainKeys(bad)}.`);
    }
    if (typeof t.name !== "string" || !t.name.trim()) {
      return fail("E_MIGRATION_REJECTED", `topics[${i}].name must be a non-empty topic name.`);
    }
    if (t.createdAt !== undefined && !isIso(t.createdAt)) {
      return fail("E_MIGRATION_REJECTED", `topics[${i}].createdAt must be an ISO-8601 timestamp when present.`);
    }
    for (const field of ["title", "summary"]) {
      if (t[field] !== undefined && t[field] !== null && typeof t[field] !== "string") {
        return fail("E_MIGRATION_REJECTED", `topics[${i}].${field} must be a string when present.`);
      }
    }
    if (t.driftBoundaries !== undefined && (!Number.isInteger(t.driftBoundaries) || t.driftBoundaries < 0)) {
      return fail("E_MIGRATION_REJECTED", `topics[${i}].driftBoundaries must be a non-negative integer when present.`);
    }
    return t;
  });

  // PORCH-190: the workspace file material — an optional array of
  // {path, at, bytes}; the landing writes it through the workspace
  // storage seam (the SAME jailed path, quota-accounted). Path safety is
  // the jail's at landing time; the schema check refuses only the
  // materially-wrong shapes here.
  const files = (doc.files ?? []).map((file, i) => {
    if (!file || typeof file !== "object" || Array.isArray(file)) {
      return fail("E_MIGRATION_REJECTED", `files[${i}] must be an object {path, at?, bytes}.`);
    }
    const bad = Object.keys(file).filter((k) => !FILE_ENTRY_KEYS.has(k));
    if (bad.length) {
      return fail("E_MIGRATION_REJECTED", `Unknown field(s) in files[${i}]: ${plainKeys(bad)}.`);
    }
    if (typeof file.path !== "string" || file.path.trim().length === 0) {
      return fail("E_MIGRATION_REJECTED", `files[${i}].path must be a non-empty workspace path.`);
    }
    if (file.at !== undefined && !isIso(file.at)) {
      return fail("E_MIGRATION_REJECTED", `files[${i}].at must be an ISO-8601 timestamp when present.`);
    }
    if (file.bytes != null && !(file.bytes instanceof Uint8Array)) {
      return fail("E_MIGRATION_REJECTED", `files[${i}].bytes must be the file's binary material when present.`);
    }
    return file;
  });
  if (files.length > 5000) {
    return fail("E_MIGRATION_REJECTED", "The export's file material exceeds 5000 files — split the migration or trim the workspace zip.");
  }

  // PORCH-249 (the migration composition): the workspace's detected skill
  // material — validated when present; every row must parse to the
  // library record shape the storage seam accepts (the same caps), and
  // the unparseable-skill flags ride as plain-language rows so the
  // migration row can name them. Absent → an honest zero.
  const skills = (doc.skills ?? []).map((skill, i) => {
    if (!skill || typeof skill !== "object" || Array.isArray(skill)) {
      return fail("E_MIGRATION_REJECTED", `skills[${i}] must be an object {name, description, whenToUse, instructions}.`);
    }
    const bad = Object.keys(skill).filter((k) => !SKILL_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in skills[${i}]: ${plainKeys(bad)}.`);
    for (const field of ["name", "description", "whenToUse", "instructions"]) {
      if (typeof skill[field] !== "string" || skill[field].trim().length === 0) {
        return fail("E_MIGRATION_REJECTED", `skills[${i}].${field} must be non-empty plain-language skill material.`);
      }
      if (skill[field].trim().length > SKILL_CAPS[field]) {
        return fail("E_MIGRATION_REJECTED", `skills[${i}].${field} runs over the library's ${SKILL_CAPS[field]}-character cap.`);
      }
    }
    return { name: skill.name.trim(), description: skill.description.trim(), whenToUse: skill.whenToUse.trim(), instructions: skill.instructions.trim() };
  });
  if (skills.length > 500) {
    return fail("E_MIGRATION_REJECTED", "The export's skill material exceeds 500 skills — trim the workspace before migrating.");
  }
  const skillNames = new Set(skills.map((skill) => skill.name.toLowerCase()));
  if (skillNames.size !== skills.length) {
    return fail("E_MIGRATION_REJECTED", "The export's skill material carries duplicate skill names — the library keeps names unique per member.");
  }
  const skillFlags = (doc.skillFlags ?? []).map((flag, i) => {
    if (!flag || typeof flag !== "object" || Array.isArray(flag)) {
      return fail("E_MIGRATION_REJECTED", `skillFlags[${i}] must be an object {file, reason}.`);
    }
    const bad = Object.keys(flag).filter((k) => !SKILL_FLAG_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in skillFlags[${i}]: ${plainKeys(bad)}.`);
    if (typeof flag.file !== "string" || flag.file.trim().length === 0 || typeof flag.reason !== "string" || flag.reason.trim().length === 0) {
      return fail("E_MIGRATION_REJECTED", `skillFlags[${i}] must name the file and the plain-language reason it did not convert.`);
    }
    return { file: flag.file.trim(), reason: flag.reason.trim() };
  });

  // PORCH-263 (the landed-history composition): the excluded-machinery
  // counts by class and the skipped-artifact-session ledger ride with the
  // artifact — validated when present (the ingestion head always carries
  // them; an artifact without them is honest at the zeros).
  const excluded = Object.fromEntries(MACHINERY_CLASSES.map((name) => [name, 0]));
  if (doc.excluded !== undefined) {
    if (!doc.excluded || typeof doc.excluded !== "object" || Array.isArray(doc.excluded)) {
      return fail("E_MIGRATION_REJECTED", "The export's excluded must be an object of machinery class → excluded count.");
    }
    const bad = Object.keys(doc.excluded).filter((k) => !EXCLUDED_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in excluded: ${plainKeys(bad)}.`);
    for (const [key, value] of Object.entries(doc.excluded)) {
      if (!Number.isInteger(value) || value < 0) {
        return fail("E_MIGRATION_REJECTED", `excluded.${key} must be a non-negative integer count.`);
      }
      excluded[key] = value;
    }
  }
  const sessionFlags = (doc.sessionFlags ?? []).map((flag, i) => {
    if (!flag || typeof flag !== "object" || Array.isArray(flag)) {
      return fail("E_MIGRATION_REJECTED", `sessionFlags[${i}] must be an object {subject, reason}.`);
    }
    const bad = Object.keys(flag).filter((k) => !SESSION_FLAG_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in sessionFlags[${i}]: ${plainKeys(bad)}.`);
    if (typeof flag.subject !== "string" || !flag.subject.trim() || typeof flag.reason !== "string" || !flag.reason.trim()) {
      return fail("E_MIGRATION_REJECTED", `sessionFlags[${i}] must name the conversation and the plain-language reason it did not move.`);
    }
    return { subject: flag.subject.trim(), reason: flag.reason.trim() };
  });

  // PORCH-265 (the landing scope): the workspace arm's deterministic
  // admission-filter exclusion counts by class — validated when present
  // (the ingestion head always carries them; an artifact without them is
  // honest at the zeros).
  const fileExclusions = Object.fromEntries([...FILE_EXCLUSION_KEYS].map((className) => [className, 0]));
  if (doc.fileExclusions !== undefined) {
    if (!doc.fileExclusions || typeof doc.fileExclusions !== "object" || Array.isArray(doc.fileExclusions)) {
      return fail("E_MIGRATION_REJECTED", "The export's fileExclusions must be an object of exclusion class → excluded count.");
    }
    const bad = Object.keys(doc.fileExclusions).filter((k) => !FILE_EXCLUSION_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in fileExclusions: ${plainKeys(bad)}.`);
    for (const [key, value] of Object.entries(doc.fileExclusions)) {
      if (!Number.isInteger(value) || value < 0) {
        return fail("E_MIGRATION_REJECTED", `fileExclusions.${key} must be a non-negative integer count.`);
      }
      fileExclusions[key] = value;
    }
  }

  // PORCH-297 (the archive tolerance): the per-file rows of record —
  // every curated-out file (OS/hidden junk, runtime machinery paths,
  // conversion-class material, uncarried formats) and every unreadable
  // JSON-class record as {subject, reason}, validated like the
  // sessionFlags law (absent → the honest zero; never invented rows).
  const fileSkipFlags = (doc.fileSkipFlags ?? []).map((flag, i) => {
    if (!flag || typeof flag !== "object" || Array.isArray(flag)) {
      return fail("E_MIGRATION_REJECTED", `fileSkipFlags[${i}] must be an object {subject, reason}.`);
    }
    const bad = Object.keys(flag).filter((k) => !FILE_SKIP_FLAG_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in fileSkipFlags[${i}]: ${plainKeys(bad)}.`);
    if (typeof flag.subject !== "string" || !flag.subject.trim() || typeof flag.reason !== "string" || !flag.reason.trim()) {
      return fail("E_MIGRATION_REJECTED", `fileSkipFlags[${i}] must name the skipped file (the owner's own zip path) and the plain-language reason it was left out.`);
    }
    if (flag.landed !== undefined && typeof flag.landed !== "boolean") {
      return fail("E_MIGRATION_REJECTED", `fileSkipFlags[${i}].landed must be a boolean when present (the material landed whole and the row flags it, never curates it out).`);
    }
    return { subject: flag.subject.trim(), reason: flag.reason.trim(), ...(flag.landed ? { landed: true } : {}) };
  });
  if (fileSkipFlags.length > CURATION_ROW_LIMIT) {
    return fail("E_MIGRATION_REJECTED", `The export's per-file skip ledger exceeds ${CURATION_ROW_LIMIT} rows — the workspace carries too much curated-out material to name one by one.`);
  }
  const parseFlags = (doc.parseFlags ?? []).map((flag, i) => {
    if (!flag || typeof flag !== "object" || Array.isArray(flag)) {
      return fail("E_MIGRATION_REJECTED", `parseFlags[${i}] must be an object {subject, reason}.`);
    }
    const bad = Object.keys(flag).filter((k) => !PARSE_FLAG_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in parseFlags[${i}]: ${plainKeys(bad)}.`);
    if (typeof flag.subject !== "string" || !flag.subject.trim() || typeof flag.reason !== "string" || !flag.reason.trim()) {
      return fail("E_MIGRATION_REJECTED", `parseFlags[${i}] must name the unreadable record and the plain-language reason nothing was read from it.`);
    }
    return { subject: flag.subject.trim(), reason: flag.reason.trim() };
  });
  if (parseFlags.length > CURATION_ROW_LIMIT) {
    return fail("E_MIGRATION_REJECTED", `The export's unreadable-record ledger exceeds ${CURATION_ROW_LIMIT} rows — the workspace carries too much unreadable material to name one by one.`);
  }

  // PORCH-199 (pair 9): the user-description material of record — optional;
  // validated when present (one plain-language document, the source
  // runtime's user.md material). Absent → nothing lands, nothing blocks.
  let userDescription = null;
  if (doc.userDescription !== undefined && doc.userDescription !== null) {
    const ud = doc.userDescription;
    if (!ud || typeof ud !== "object" || Array.isArray(ud)) {
      return fail("E_MIGRATION_REJECTED", "The export's userDescription must be an object {text, at?, origin?}.");
    }
    const bad = Object.keys(ud).filter((k) => !DESCRIPTION_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in userDescription: ${plainKeys(bad)}.`);
    if (typeof ud.text !== "string" || ud.text.trim().length === 0) {
      return fail("E_MIGRATION_REJECTED", "The export's userDescription.text must be the plain-language document (non-empty).");
    }
    // PORCH-297 (the brevity-gates-retired ruling of record): no
    // per-document brevity gate exists at ingestion — an over-length user
    // description lands whole into the profile keys (never dropped,
    // never refused), flagged on the flagged-item ledger; its tidying is
    // post-migration member or agent work through the
    // update-my-user-profile seam.
    if (ud.at !== undefined && !isIso(ud.at)) {
      return fail("E_MIGRATION_REJECTED", "The export's userDescription.at must be an ISO-8601 timestamp when present.");
    }
    if (ud.origin !== undefined && (typeof ud.origin !== "string" || ud.origin.trim().length === 0)) {
      return fail("E_MIGRATION_REJECTED", "The export's userDescription.origin must name the source document when present.");
    }
    userDescription = { text: ud.text.trim(), ...(ud.at ? { at: ud.at } : {}), ...(ud.origin ? { origin: ud.origin } : {}) };
  }

  // PORCH-267 (the memory→important-info conversion): the memory
  // material's entries — {label, value} rows of verbatim material;
  // validated when present (the ingestion head composes them; a
  // hand-built artifact without them is honest at the zero).
  const importantInfo = (doc.importantInfo ?? []).map((row, i) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return fail("E_MIGRATION_REJECTED", `importantInfo[${i}] must be an object {label, value}.`);
    }
    const bad = Object.keys(row).filter((k) => !IMPORTANT_INFO_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in importantInfo[${i}]: ${plainKeys(bad)}.`);
    if (typeof row.label !== "string" || row.label.trim().length === 0 || row.label.trim().length > 60) {
      return fail("E_MIGRATION_REJECTED", `importantInfo[${i}].label must be a plain-language fact label of at most 60 characters.`);
    }
    if (typeof row.value !== "string" || row.value.trim().length === 0) {
      return fail("E_MIGRATION_REJECTED", `importantInfo[${i}].value must carry the fact's own material.`);
    }
    return { label: row.label.trim(), value: row.value };
  });

  // PORCH-267 (crons → jobs): the member-authored scheduled items, the
  // dream/machinery exclusions, and the never-guessed flags — validated
  // when present (absent → the honest zero; the conversion lands nothing).
  const cronJobs = (doc.cronJobs ?? []).map((row, i) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return fail("E_MIGRATION_REJECTED", `cronJobs[${i}] must be an object {title, instructions, spec, tz, kind}.`);
    }
    const bad = Object.keys(row).filter((k) => !CRON_JOB_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in cronJobs[${i}]: ${plainKeys(bad)}.`);
    if (typeof row.title !== "string" || row.title.trim().length === 0 || row.title.trim().length > 80) {
      return fail("E_MIGRATION_REJECTED", `cronJobs[${i}].title must be the job's own title of at most 80 characters.`);
    }
    if (typeof row.instructions !== "string" || row.instructions.trim().length === 0) {
      return fail("E_MIGRATION_REJECTED", `cronJobs[${i}].instructions must carry the job's instruction material verbatim.`);
    }
    if (!row.spec || typeof row.spec !== "object" || Array.isArray(row.spec) || typeof row.spec.class !== "string" || row.spec.class.length === 0) {
      return fail("E_MIGRATION_REJECTED", `cronJobs[${i}].spec must be the structured schedule spec the engine reads (its class naming a recurrence class).`);
    }
    return { title: row.title.trim(), instructions: row.instructions, spec: row.spec, tz: row.tz ?? null, kind: row.kind ?? "scheduled" };
  });
  const cronExclusions = (doc.cronExclusions ?? []).map((row, i) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return fail("E_MIGRATION_REJECTED", `cronExclusions[${i}] must be an object {subject, reason, class}.`);
    }
    const bad = Object.keys(row).filter((k) => !CRON_EXCLUSION_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in cronExclusions[${i}]: ${plainKeys(bad)}.`);
    if (typeof row.subject !== "string" || !row.subject.trim() || typeof row.reason !== "string" || !row.reason.trim()) {
      return fail("E_MIGRATION_REJECTED", `cronExclusions[${i}] must name the scheduled item and the plain-language exclusion reason.`);
    }
    if (!CRON_EXCLUSION_CLASSES.has(row.class)) {
      return fail("E_MIGRATION_REJECTED", `cronExclusions[${i}].class must be one of ${[...CRON_EXCLUSION_CLASSES].join(", ")}.`);
    }
    return { subject: row.subject.trim(), reason: row.reason.trim(), class: row.class };
  });
  const cronFlags = (doc.cronFlags ?? []).map((flag, i) => {
    if (!flag || typeof flag !== "object" || Array.isArray(flag)) {
      return fail("E_MIGRATION_REJECTED", `cronFlags[${i}] must be an object {subject, reason}.`);
    }
    const bad = Object.keys(flag).filter((k) => !SESSION_FLAG_KEYS.has(k));
    if (bad.length) return fail("E_MIGRATION_REJECTED", `Unknown field(s) in cronFlags[${i}]: ${plainKeys(bad)}.`);
    if (typeof flag.subject !== "string" || !flag.subject.trim() || typeof flag.reason !== "string" || !flag.reason.trim()) {
      return fail("E_MIGRATION_REJECTED", `cronFlags[${i}] must name the scheduled item and the plain-language reason it did not convert.`);
    }
    return { subject: flag.subject.trim(), reason: flag.reason.trim() };
  });

  return { memberId: doc.memberId, exportId: doc.exportId, source: doc.source, sourceRuntime: doc.sourceRuntime ?? null, exportedAt: doc.exportedAt, soul, keyset, entries, sessions, hasSessions: Array.isArray(doc.sessions), topics, files: doc.files ?? [], skills, skillFlags, excluded, sessionFlags, fileExclusions, fileSkipFlags, parseFlags, importantInfo, cronJobs, cronExclusions, cronFlags, userDescription: userDescription ?? (doc.userDescription === undefined ? undefined : null) };
}

/**
 * The topics the import lands: the union of the exported topic list and the
 * topics the entries ride, each with its (optional) original createdAt.
 * @returns {Array<[string, string | undefined]>} [name, createdAt?]
 */
export function topicPlan(shape) {
  const plan = new Map();
  for (const t of shape.topics) {
    if (!plan.has(t.name)) plan.set(t.name, t.createdAt);
  }
  for (const e of shape.entries) {
    if (!plan.has(e.topic)) plan.set(e.topic, undefined);
  }
  return [...plan];
}

/**
 * The migration service of record. One explicit per-member import at a
 * time, admin-gated; migration failures isolate to the member (ac-5).
 */
export class MigrationService {
  /** PORCH-287: the run-ids of this process's imports still in flight. */
  #activeRuns;

  /**
   * @param {{
   *   backend: (import("@porchlight/agent-runtime").KeyValueBackend) | null,
   *     The per-member storage-seam backend the import writes through
   *     (createMemberStores member:<id>:<scope> keying). Null → migration
   *     fails closed with an explicit not-configured state.
   *   migrations: import("@porchlight/shared").CollectionLike,
   *     The module's agent_migrations rows: the per-member explicit states
   *     (imported | failed), the read-back record, the admin surface.
   *   audit: import("./audit.service.js").AgentAuditService,
   *   workspace?: import("./workspace.service.js").WorkspaceService | null,
   *     PORCH-190: the workspace storage seam the file material lands
   *     through (the SAME jailed path, quota-accounted). Absent → the
   *     artifact's file material is refused before any write (nothing
   *     lands, the migration stays retryable).
   *   agents?: import("./agents.service.js").MemberAgentService | null,
   *     PORCH-211 (pair 9, the KVP conversion carrier): the member agent
   *     entity service — the user-description material seeds the member's
   *     starting profile keys through it. Absent → the material does not
   *     land (nothing blocks).
   *   skills?: import("./skills.service.js").SkillsService | null,
   *     PORCH-249: the skill library storage seam the converted skill
   *     material lands through (the ACTIVE conversion). Absent → skill
   *     material flags on the migration row and does not convert.
   *   personality?: () => import("./personality.service.js").MemberPersonalityService | null,
   *     PORCH-249: the agent profile's ONE versioned-save seam (a lazy
   *     wire — the conversation runtime and the personality service build
   *     after this service in the assembly). Absent or unresolved → the
   *     agent persona flags on the migration row and does not convert.
  resolution?: (input: object) => Promise<{ state: string }> | null,
     PORCH-249: the profile resolution read the analysis pass gates on
     (the pass rides the member's assigned profile ONCE ASSIGNED); the
     PORCH-265 machinery-classification pass gates on the same read.
  inference?: () => { complete: (request) => Promise<object> } | null,
     PORCH-249: the ONE profile-routed inference seam (a lazy wire to
     the assembly's seam — zero new credentials: the pass rides the
     member's assigned profile, never a provider key of its own); it also
     carries the PORCH-265 machinery-classification pass.
   *   entity?: (memberId: string) => { engine: { agentCurate(input): Promise<object> } } | null,
     PORCH-285 (Brian, Dec 19, 2026: loop-grade summarization + keep-in-
     memory on migrated topics): the lazy wire onto the member's own
     AgentEntity — the curation pass writes keepInMemory through the
     runtime's AGENT curation machinery (`engine.agentCurate`: the tri-
     state guard, the attributed curation record, the carry
     invalidation), never a parallel write path of its own. Absent → the
     summarization pass still rides, and the curation pass records its
     unavailability on the ledger (never silent).
   *   now?: () => string,
   *   report?: ((actorDid: string, envelope: object) => void) | null,
   *     PORCH-264: the import's own live stage reporting (the migration
   *     wizard's phase states). One envelope per real stage transition,
   *     best-effort — an unreachable fan-out never disturbs the import.
   *     The FIRST argument is the ACTOR's did (the owner wizard's routing
   *     key); the subject member rides the envelope's memberId (a routing
   *     key, read to filter — never rendered). Absent → no reporting, the
   *     import runs exactly as before (no second path, nothing invented).
   * }} deps
   */
  constructor({ backend, migrations, audit, workspace = null, agents = null, skills = null, personality = null, resolution = null, inference = null, entity = null, jobs = null, report = null, now = defaultNow }) {
    this.backend = backend ?? null;
    this.migrations = migrations;
    this.audit = audit;
    this.workspace = workspace;
    this.agents = agents ?? null;
    this.skills = skills ?? null;
    this.personality = typeof personality === "function" ? personality : null;
    this.resolution = resolution ?? null;
    this.inference = typeof inference === "function" ? inference : null;
    // PORCH-285: the lazy wire onto the member's own AgentEntity (the
    // runtime curation machinery's carrier). Absent → the curation pass
    // records its unavailability on the ledger, never silence.
    this.entity = typeof entity === "function" ? entity : null;
    // PORCH-267: the ONE shared jobs engine of record (the @porchlight/jobs
    // surface's engine) — the crons' converts ride its own creation path,
    // never a parallel job store, never a parallel write path.
    this.jobs = jobs ?? null;
    this.report = typeof report === "function" ? report : null;
    this.now = now;
    // PORCH-287: the run-ids of THIS process's imports still in flight. The
    // in-flight truth rides the persisted "running" agent_migrations row;
    // this set only separates a genuinely running run from a row a dead
    // process left behind (the hub restarted mid-migration).
    this.#activeRuns = new Set();
  }

  /** PORCH-287: the running import row of one member, if any. */
  async #runningRowFor(memberId) {
    if (!memberId) return null;
    return this.migrations.findOne({ memberId, state: "running" }) ?? null;
  }

  /**
   * PORCH-287: a "running" row whose runId no longer rides this
   * process's active set is a run a dead process left behind (the hub
   * restarted or crashed mid-migration). The landing committed nothing
   * after its rollback plan — nothing landed, the run stopped. The
   * reconcile finalizes the row to the explicit failed state (retryable)
   * so no surface ever renders a finished import as still running.
   * @returns {Promise<object>} the finalized failed row
   */
  async #reconcileStaleRun(row) {
    const at = this.now();
    await this.migrations.updateOne({ _id: row._id }, {
      $set: {
        state: "failed",
        reason: "The hub restarted while this migration was running — the run stopped with nothing landed (a failed mid-landing run rolls its writes back). Retry the migration freely.",
        retryable: true,
        at,
      },
    });
    return { ...row, state: "failed", reason: "The hub restarted while this migration was running — the run stopped with nothing landed (a failed mid-landing run rolls its writes back). Retry the migration freely.", retryable: true, at };
  }

  /**
   * The import's own stage-report envelope of record (PORCH-264). The
   * closed vocabulary: { type: "migration.stage", memberId, phase, state,
   * at, code?, reason?, detail? }. Best-effort throughout: a delivery
   * failure never disturbs the import and never lands anywhere.
   */
  #stageReport(actorDid, envelope) {
    if (!this.report) return;
    try {
      this.report(actorDid, { type: "migration.stage", ...envelope, at: this.now() });
    } catch {
      // transport-local delivery failure; the import and its audit rows
      // are the record, the wire is the courtesy.
    }
  }
  async stateFor(memberId) {
    // PORCH-287: the in-flight truth renders first — a run in flight shows
    // running (the roster row never shows a landed state while the import
    // runs, and the landed state arrives only when the import lands). A
    // running row this process is no longer executing reconciles to the
    // explicit failed state before it renders (never still-running).
    const running = await this.#runningRowFor(memberId);
    if (running) {
      if (running.runId && this.#activeRuns.has(running.runId)) {
        return { id: running._id ?? null, state: "running", startedAt: running.at ?? null, stage: running.stage ?? null, retryable: false };
      }
      const stale = await this.#reconcileStaleRun(running);
      return { id: stale._id ?? null, state: "failed", reason: stale.reason, retryable: true, at: stale.at };
    }
    const imported = await this.migrations.findOne({ memberId, state: "imported" });
    if (imported) {
      return {
        // PORCH-258: the row's own id — the roster's clickable migration
        // state opens the view seam with it.
        id: imported._id ?? null,
        state: "migrated",
        sourceRuntime: imported.sourceRuntime ?? imported.source ?? null,
        counts: imported.counts ?? null,
        ...(Array.isArray(imported.flags) && imported.flags.length ? { flags: imported.flags } : {}),
        at: imported.at ?? null,
        retryable: false,
      };
    }
    const failed = await this.migrations.findOne({ memberId, state: "failed" });
    if (failed) return { id: failed._id ?? null, state: "failed", reason: failed.reason, retryable: true, at: failed.at ?? null };
    return { state: "not-migrated", retryable: false };
  }

  /** Owner-only zip entry point. The bytes are parsed and immediately discarded. */
  async importWorkspace({ actorDid, isAdmin, memberId, workspaceZip, fileName = "workspace.zip" } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "member-migration" });
    // The wizard's upload-and-detect phase (PORCH-264): the zip's parse and
    // the source-runtime detection are the ingestion head's own stages; the
    // import reports them AS they run, never from a side path.
    this.#stageReport(actorDid, { memberId: memberId ?? null, phase: "upload-and-detect", state: "started" });
    let artifact;
    try {
      artifact = ingestWorkspaceZip(workspaceZip, { memberId, fileName });
    } catch (error) {
      const reason = String(error?.message ?? error);
      this.#stageReport(actorDid, {
        memberId: memberId ?? null,
        phase: "upload-and-detect",
        state: "failed",
        code: "E_MIGRATION_REJECTED",
        reason,
      });
      if (typeof memberId === "string" && MEMBER_ID.test(memberId)) {
        await this.migrations.insertOne({
          _id: `agmig_${crypto.randomUUID()}`,
          memberId,
          exportId: null,
          source: null,
          sourceRuntime: null,
          state: "failed",
          reason,
          counts: null,
          // PORCH-258: the rejection diagnostic — the marker checklist per
          // detector, recorded as the evidence detection actually evaluated
          // (found or absent). This detail record persists at rejection
          // only; a normal import persists landing + flags.
          ...(Array.isArray(error?.evidence) && error.evidence.length ? { detail: { rejection: { checklist: error.evidence } } } : {}),
          at: this.now(),
          actorIdentityRef: actorDid ?? null,
          retryable: true,
        });
      }
      await this.audit.record({
        type: "member-migration",
        actorIdentityRef: actorDid ?? null,
        detail: { memberId: memberId ?? null, state: "failed", reason },
        outcome: "denied",
      });
      return fail("E_MIGRATION_REJECTED", reason, { memberId: memberId ?? null });
    }
    // The detection verdict of record rides the wizard's phase states
    // (PORCH-264): the runtime named the row and what detection actually
    // found, in the import's own reporting — invented totals never ride.
    this.#stageReport(actorDid, {
      memberId,
      phase: "upload-and-detect",
      state: "complete",
      detail: {
        sourceRuntime: artifact.sourceRuntime ?? artifact.source ?? null,
        sessionsFound: Array.isArray(artifact.sessions) ? artifact.sessions.length : 0,
        entries: Array.isArray(artifact.memory?.entries) ? artifact.memory.entries.length : 0,
        topics: Array.isArray(artifact.topics) ? artifact.topics.length : 0,
      },
    });
    return this.importOne({ actorDid, isAdmin, export: artifact });
  }


  /**
   * The explicit per-member import. Admin-gated (the closed question this
   * session: no automatic backfill, no silent bulk migration — every
   * member's migration is an individually confirmed action). Validates the
   * artifact BEFORE any write, writes the member's topics/memory/soul/
   * keyset through the runtime's own per-member stores, reads every
   * written key back verbatim, and only then records the imported state.
   * Any failure — schema, write, or read-back mismatch — rolls the
   * member's namespace back and stops THAT member's migration with a
   * plain-language reason (ac-3, never half-landed).
   */
  async importOne({ actorDid, isAdmin, export: artifact } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "member-migration" });
    if (!this.backend) {
      const notice = "Member migration is not configured on this hub yet — no member storage backend is wired. Nothing was imported.";
      this.#stageReport(actorDid, { memberId: artifact?.memberId ?? null, phase: "map", state: "failed", code: "E_MIGRATION_NOT_CONFIGURED", reason: notice });
      return fail("E_MIGRATION_NOT_CONFIGURED", notice);
    }
    // The workspace file material is a landing prerequisite (PORCH-190):
    // the workspace is the landing home of record, and a member cannot
    // migrate file material where no workspace exists.
    if ((artifact?.files ?? []).length > 0 && !this.workspace) {
      const notice = "This export carries workspace file material, but the hub's workspace storage is not configured yet — nothing was imported, and the migration stays retryable once workspace storage lands.";
      this.#stageReport(actorDid, { memberId: artifact?.memberId ?? null, phase: "map", state: "failed", code: "E_MIGRATION_NOT_CONFIGURED", reason: notice });
      return fail("E_MIGRATION_NOT_CONFIGURED", notice);
    }

    // The explicit per-member failed state (ac-3), even for artifacts the
    // schema check refuses: a member-attributable rejection stops THAT
    // member's migration with the reason of record. An artifact we cannot
    // attribute to any member still audits, but cannot name a row.
    let shape;
    try {
      shape = validateExport(artifact);
    } catch (error) {
      const reason = String(error?.message ?? error);
      this.#stageReport(actorDid, { memberId: artifact?.memberId ?? null, phase: "map", state: "failed", code: "E_MIGRATION_REJECTED", reason });
      if (error?.code === "E_MIGRATION_REJECTED" && typeof artifact?.memberId === "string" && MEMBER_ID.test(artifact.memberId)) {
        await this.migrations.insertOne({
          _id: `agmig_${crypto.randomUUID()}`,
          memberId: artifact.memberId,
          exportId: typeof artifact?.exportId === "string" ? artifact.exportId : null,
          source: typeof artifact?.source === "string" ? artifact.source : null,
          sourceRuntime: typeof artifact?.sourceRuntime === "string" ? artifact.sourceRuntime : null,
          state: "failed",
          reason,
          rollback: { undid: 0, failedKeys: [] },
          at: this.now(),
          actorIdentityRef: actorDid ?? null,
          retryable: true,
        });
      }
      await this.audit.record({
        type: "member-migration",
        actorIdentityRef: actorDid ?? null,
        detail: { memberId: artifact?.memberId ?? null, state: "failed", reason },
        outcome: "denied",
      });
      throw error;
    }

    const prior = await this.migrations.findOne({ memberId: shape.memberId, state: "imported" });
    if (prior) {
      const refusal = `Member ${shape.memberId} already migrated on ${prior.at} (export ${prior.exportId}) — imports are one-time per-member actions, and one-time artifacts cannot re-migrate them.`;
      this.#stageReport(actorDid, { memberId: shape.memberId, phase: "map", state: "failed", code: "E_MIGRATION_ALREADY_MIGRATED", reason: refusal });
      return fail(
        "E_MIGRATION_ALREADY_MIGRATED",
        refusal,
        { memberId: shape.memberId },
      );
    }

    // PORCH-287: the in-flight run of record — ONE persisted "running"
    // agent_migrations row per import, refreshing its stage snapshot as
    // the run reports. The row is the in-flight truth every surface reads
    // (the roster row, the migration view, a reopened wizard), and the
    // landed state arrives only when the import lands. A second import on
    // the same member while one runs refuses plainly; a row a dead process
    // left behind (the hub restarted mid-run) reconciles to the explicit
    // failed state first — an import never blocks on a run that is not
    // executing, and no surface ever renders a finished import as
    // still-running.
    const priorRun = await this.#runningRowFor(shape.memberId);
    if (priorRun && priorRun.runId && this.#activeRuns.has(priorRun.runId)) {
      const refusal = `A migration for member ${shape.memberId} is already running — its live states ride the roster channel and the row of record. Wait for the run to land; it cannot run twice at once.`;
      this.#stageReport(actorDid, { memberId: shape.memberId, phase: "map", state: "failed", code: "E_MIGRATION_RUNNING", reason: refusal });
      return fail("E_MIGRATION_RUNNING", refusal, { memberId: shape.memberId });
    }
    if (priorRun) {
      await this.#reconcileStaleRun(priorRun);
    }
    const runId = `run_${crypto.randomUUID()}`;
    const runRowId = `agmig_${crypto.randomUUID()}`;
    await this.migrations.insertOne({
      _id: runRowId,
      memberId: shape.memberId,
      exportId: shape.exportId,
      source: shape.source,
      sourceRuntime: shape.sourceRuntime,
      exportedAt: shape.exportedAt,
      state: "running",
      runId,
      stage: null,
      at: this.now(),
      actorIdentityRef: actorDid ?? null,
      retryable: false,
    });
    this.#activeRuns.add(runId);
    try {
      return await this.#runImport({ actorDid, shape, runRowId });
    } finally {
      this.#activeRuns.delete(runId);
    }
  }

  /**
   * PORCH-287: the import run's own body — the map, analyze-and-land, and
   * the landing work behind them, run under the ONE in-flight row of
   * record (runRowId). Every stage envelope fans out through the wizard's
   * seam AND refreshes the running row's stage snapshot, so a surface
   * that closed and reopens reads the same live truth from the row. The
   * landing's success and failure both finalize the SAME row (the id
   * stays the migration's id of record behind the roster's clickable
   * state and the view seam). The live sub-step reports ride below (each
   * names what is happening as it happens — the extended landing work
   * never runs hidden behind a static phase).
   */
  async #runImport({ actorDid, shape, runRowId }) {
    const reportStage = (envelope) => {
      this.#stageReport(actorDid, envelope);
      const stage = { type: "migration.stage", ...envelope, at: this.now() };
      this.migrations.updateOne({ _id: runRowId }, { $set: { stage } }).catch(() => {
        // the snapshot is the wire's courtesy — the envelopes and the audit rows are the record
      });
    };
    // The wizard's map phase (PORCH-264): session mapping is the ingestion
    // head's own stage; the import reports it AS it runs.
    reportStage({ memberId: shape.memberId, phase: "map", state: "started" });

    // The rollback baseline: the set of keys that already exist in THIS
    // member's namespace before the import touches anything. A failed
    // import deletes exactly the keys that are new since this snapshot —
    // nothing landed, nothing half-landed, and the member's own prior
    // state is never touched. One query touches one member's records.
    const baseline = new Set((await this.backend.list(`member:${shape.memberId}:`)).map((r) => r.key));

    const refuse = [];
    const stores = createMemberStores({
      memberId: shape.memberId,
      backend: this.backend,
      refuse: (attempt) => refuse.push(attempt),
    });
    const topics = new TopicsStore({ store: stores.topics });
    const memory = new MemoryStream({ store: stores.memory, topics });
    const keyset = new KeysetStore({ store: stores.keyset });
    const sessions = new SessionsStore({ store: stores.sessions });

    /** Every key the write plan touches — the rollback plan too. */
    const plan = [];
    /** The workspace file material landed in THIS import — the rollback plan's file half. */
    let workspaceLanded = [];
    // PORCH-265 (layer 2): the machinery pass's ledger rows and its
    // precondition note — the detail build reads them after the landing.
    let machineryRows = [];
    let uncertainRows = [];
    let classificationNote = null;
    // PORCH-276: the topic analysis's own ledger rows and accounting — the
    // detail build reads them after the landing (null when no session
    // needed the pass).
    let landedAnalysis = null;
    /** PORCH-249: the composition conversion's before-images and its landed record — the conversion halves' own rollback input. */
    let compositionBefore = null;
    /** PORCH-249: the conversion's landing state — the mid-failure rollback restores from it. */
    let compositionState = null;
    let composition = null;
    // The wizard's phase the run currently rides (PORCH-264): every stage
    // event carries it, so a failure renders in-phase, never phaseless.
    let reportedPhase = "map";
    let stage = "writing the member's topics";
    try {
      // Session mapping is explicit: one source session becomes the member's
      // main conversation; multiple source sessions become separate rows.
      for (const sourceSession of shape.sessions) {
        const row = await sessions.create({ id: sourceSession.id, label: sourceSession.label });
        plan.push({ store: stores.sessions, key: `session:${row.id}`, value: row });
      }
      // The map phase's honest completion — what mapping actually produced,
      // never an invented total (nothing renders as success where nothing
      // happened, PORCH-264).
      reportStage({
        memberId: shape.memberId,
        phase: "map",
        state: "complete",
        detail: {
          sessionsMapped: shape.sessions.length,
          singleSessionToMain: shape.sessions.length === 1,
        },
      });
      // The analyze-and-land phase (PORCH-264): the topic and drift
      // analysis (the artifact's landed topic rows: titles, summaries, and
      // drift boundaries) ride the landing write — the phase reports AS
      // the landing runs, through its own stages.
      reportedPhase = "analyze-and-land";
      // PORCH-287: the phase's live sub-steps — each names what the run is
      // doing as it does it, so the flow never reads as a static phase
      // while the landing works.
      reportStage({ memberId: shape.memberId, phase: "analyze-and-land", state: "started", detail: { step: "Organizing their conversations and naming their topics" } });
      // PORCH-276 (the topic and drift analysis of record): the shape-aware
      // pass over the CLEANED landed history — the exclusion already ran at
      // the ingestion head (the ruled composition order: exclusion first;
      // analysis and naming run over what remains). Content-derived topics
      // derive where the member's assigned profile serves; every analysis
      // failure resolves through the ruled shape-aware order and lands
      // ledger-recorded (never silent, never a blob).
      landedAnalysis = await this.#analyzeLandedTopics(shape, {
        onProgress: ({ sessionsDone, sessionsTotal }) => {
          reportStage({
            memberId: shape.memberId,
            phase: "analyze-and-land",
            state: "started",
            detail: { step: `Organizing their conversations and naming their topics — ${sessionsDone} of ${sessionsTotal} reviewed` },
          });
        },
      });
      // Topics are landed before entries, then receive the imported title and
      // summary so the first member open is organized, not an undifferentiated blob.
      const topicByName = new Map(shape.topics.map((topic) => [topic.name, topic]));
      for (const [name, createdAt] of topicPlan(shape)) {
        const row = await topics.ensure(name);
        plan.push({ store: stores.topics, key: `topic:${row.id}`, value: row });
        const imported = topicByName.get(name);
        let landed = row;
        if (createdAt && createdAt !== row.createdAt) {
          landed = { ...landed, createdAt };
          await stores.topics.set(`topic:${row.id}`, landed);
        }
        if (imported?.title || imported?.summary || imported?.driftBoundaries) {
          landed = await topics.setFields(row.id, {
            ...(imported?.title ? { title: imported.title } : {}),
            ...(imported?.summary ? { summary: imported.summary } : {}),
            ...(imported?.driftBoundaries ? { lastDriftVerdict: "fork", lastDriftEvalAtTurns: landed.entryCount } : {}),
          });
        }
        plan[plan.length - 1].value = landed;
      }
      // SOUL + keyset config.
      if (shape.soul) {
        await stores.soul.set("doc", shape.soul);
        plan.push({ store: stores.soul, key: "doc", value: shape.soul });
      }
      if (shape.keyset) {
        stage = "writing the member's keyset config";
        for (const [name, secret] of Object.entries(shape.keyset)) {
          await keyset.set(name, secret);
          plan.push({ store: stores.keyset, key: `key:${name}`, value: String(secret) });
        }
      }
      // The memory stream, in export order — entries ride their own topics
      // via the stream's own append (the driftless-native write path: ids,
      // sequencing, and topic counts are the runtime's, not ours).
      stage = "writing the member's memory stream";
      // PORCH-287: the conversation-history copy reports its own progress
      // (a Pepper-class landed history is thousands of messages).
      const copiesTotal = shape.entries.length;
      reportStage({
        memberId: shape.memberId,
        phase: "analyze-and-land",
        state: "started",
        detail: { step: `Copying their conversation history into their new memory${copiesTotal ? ` — 0 of ${copiesTotal} messages` : ""}` },
      });
      let copiesDone = 0;
      for (const e of shape.entries) {
        const entry = await memory.append({
          role: e.role,
          text: e.text,
          topic: e.topic,
          at: e.at,
          session: e.session ?? (shape.sessions.length === 1 ? shape.sessions[0].id : SESSION_DEFAULT),
          ...(e.role === "tool" ? { tool: e.tool } : {}),
        });
        plan.push({ store: stores.memory, key: `entry:${entry.id}`, value: entry });
        copiesDone += 1;
        if (copiesDone % 500 === 0) {
          reportStage({
            memberId: shape.memberId,
            phase: "analyze-and-land",
            state: "started",
            detail: { step: `Copying their conversation history into their new memory — ${copiesDone} of ${copiesTotal} messages` },
          });
        }
        // Durable backends return fresh documents on every read. Refresh the
        // topic's expected value after MemoryStream.touch increments its
        // entry count, so read-back verifies the stored document rather than
        // relying on MapBackend's object-reference behavior.
        const topic = await topics.byName(e.topic ?? "general");
        const topicPlanRow = plan.find(({ store, key }) => store === stores.topics && key === `topic:${topic?.id}`);
        if (topicPlanRow && topic) topicPlanRow.value = topic;
      }

      // PORCH-190 (the migration landing): the source workspace's file
      // material lands through the SAME jailed workspace path — quota-
      // accounted and per-member isolated — never a parallel store, never
      // outside the member root. Each landing write
      // audits with that session context (the artifact's landing
      // session, [Assumed, confirm at build]) so the PORCH-213 project
      // mirror groups the landed files under the landing conversation's
      // project — or the unfiled bucket when it carries none; the
      // PORCH-190 session-mirror "main session" grouping line is
      // superseded.
      // PORCH-265 (the landing scope): the deterministic filter has
      // already narrowed the candidates at the ingestion head; the
      // two-layer machinery filter's INFERENCE pass runs here, BEFORE any
      // write — verdicts resolve (machinery excluded, uncertain flagged)
      // before anything exists in the member's workspace, and a thrown
      // inference call fails the phase with the workspace byte-identical
      // (nothing half-lands).
      let landingFiles = shape.files ?? [];
      if (this.workspace && landingFiles.length > 0) {
        stage = "classifying the workspace file material";
        // PORCH-287: the file review is slow inference work — it reports.
        reportStage({ memberId: shape.memberId, phase: "analyze-and-land", state: "started", detail: { step: `Reviewing their ${shape.files.length} workspace files before anything lands` } });
        ({ files: landingFiles, machinery: machineryRows, uncertain: uncertainRows, note: classificationNote } = await this.#classifyWorkspaceFiles(shape, landingFiles));
      }
      if (this.workspace && landingFiles.length > 0) {
        stage = "landing the member's workspace file material";
        const mainSession = shape.sessions.length > 0 ? shape.sessions[0].id : null;
        for (const file of landingFiles) {
          if (Buffer.isBuffer(file.bytes) && file.bytes.byteLength > WORKSPACE_FILE_LIMIT_BYTES) {
            throw new Error(
              `workspace file ${file.path} is larger than the ${Math.round(WORKSPACE_FILE_LIMIT_BYTES / (1024 * 1024))} MiB per-file workspace limit — the landing refused it plainly and nothing half-landed`,
            );
          }
          const landed = await this.workspace.write(shape.memberId, {
            path: file.path,
            content: file.bytes,
            via: "migration",
            session: mainSession,
          });
          workspaceLanded.push(landed);
        }
        // The landing's own read-back: every landed file must stat back at
        // its byte size (a half-landed file is a failure like any other).
        for (const landed of workspaceLanded) {
          const stat = this.workspace.stat(shape.memberId, landed.path);
          if (stat.size !== landed.size) {
            throw new Error(`workspace file ${landed.path} did not read back at its landed byte size (${stat.size} ≠ ${landed.size})`);
          }
        }
      }

      // The read-back of record: every written key, re-read and compared
      // verbatim. A mismatch is a failure like any other — rollback, then
      // the explicit state.
      stage = "the read-back";
      // PORCH-287: the verification pass reports (it reads every written
      // key before the landing commits).
      reportStage({ memberId: shape.memberId, phase: "analyze-and-land", state: "started", detail: { step: "Verifying everything landed exactly as it was" } });
      for (const { store, key, value } of plan) {
        const got = await store.get(key);
        if (JSON.stringify(got) !== JSON.stringify(value)) {
          return fail(
            "E_MIGRATION_FAILED",
            `Read-back verification failed while importing member ${shape.memberId} (key ${key} did not read back as written). Nothing was landed for this member; the migration can be retried.`,
            { memberId: shape.memberId, rollbackKeys: plan.length },
          );
        }
      }
      if (refuse.length) {
        throw new Error(`${refuse.length} isolation refusal(s) at the storage seam during the import`);
      }

      // PORCH-249 (the migration composition): the persona→KVP mapping and
      // the skills conversion ride the SAME landing write, compositing
      // behind the landed history — after the member-store read-back and
      // the isolation check, so any conversion failure rolls the whole
      // import back (never half-landed, nothing duplicated). Structural
      // mapping first; the analysis pass rides the member's assigned
      // profile only where prose maps by no structure; honest zeros ride
      // as absent counts and unparseable skill shapes flag on the row.
      stage = "converting the workspace persona, skills, memory, and crons";
      // PORCH-287: the conversion's inference pass reports.
      reportStage({ memberId: shape.memberId, phase: "analyze-and-land", state: "started", detail: { step: "Preparing their agent's personality, profile, and skills" } });
      compositionBefore = await this.#compositionBefore(shape.memberId, shape.skills ?? []);
      // The conversion writes ITS OWN landing state object (owned here, so
      // a mid-conversion failure still restores every half that landed).
      compositionState = { ...this.#emptyComposition(shape.skillFlags) };
      composition = await this.#convertComposition(shape, { actorDid, beforeImage: compositionBefore, state: compositionState, stores });
      await this.#compositionReadBack(shape.memberId, composition, shape, stores);
    } catch (error) {
      const rollback = await this.#rollbackTo(shape.memberId, baseline);
      // The wizard's in-phase failure of record (PORCH-264): the phase the
      // run rode when it stopped, with the plain reason — the wizard's
      // class-by-class resolution copy renders from it, never invented.
      reportStage({
        memberId: shape.memberId,
        phase: reportedPhase,
        state: "failed",
        code: "E_MIGRATION_FAILED",
        reason: String(error?.message ?? error),
      });
      // PORCH-190: the landing's file half rolls back through the SAME
      // jailed seam (each delete is its own audited row) — nothing half-
      // landed, nothing half-landed outside the member root.
      const undidFiles = [];
      for (const landed of workspaceLanded) {
        try {
          await this.workspace.delete(shape.memberId, { path: landed.path });
          undidFiles.push(landed.path);
        } catch {
          // A rollback delete that cannot complete still leaves the
          // explicit failed state (retryable) — never swallowed silently.
        }
      }
      // PORCH-249: the conversion halves undo their own writes — the
      // entity's profile rows restore verbatim from the before-images,
      // converted skills restore their prior record or soft-retire (the
      // library's nothing-deletes law holds), so nothing half-lands and a
      // retry updates in place rather than duplicating.
      let compositionRolled = null;
      if (compositionBefore && compositionState) {
        compositionRolled = await this.#rollbackComposition(shape.memberId, compositionBefore, compositionState);
      }
      const reason = String(error?.message ?? error);
      const at = this.now();
      // The explicit failed state of record (ac-3): the member's migration
      // stopped, nothing landed, and the reason + retryable flag ride the
      // row the admin surface renders.
      await this.migrations.updateOne({ _id: runRowId }, {
        $set: {
          memberId: shape.memberId,
          exportId: shape.exportId,
          source: shape.source,
          sourceRuntime: shape.sourceRuntime,
          state: "failed",
        reason,
        rollback: {
          ...rollback,
          ...(undidFiles.length ? { undidFiles } : {}),
          ...(compositionRolled ? { composition: compositionRolled } : {}),
        },
        at,
        actorIdentityRef: actorDid ?? null,
          retryable: true,
        },
      });
      await this.audit.record({
        type: "member-migration",
        actorIdentityRef: actorDid ?? null,
        detail: { memberId: shape.memberId, exportId: shape.exportId, state: "failed", reason, rollback },
        outcome: "denied",
        at,
      });
      return fail(
        "E_MIGRATION_FAILED",
        `Member ${shape.memberId}'s migration failed${stage ? ` while ${stage}` : ""}: ${reason}. Nothing was landed for this member — the migration stopped with an explicit state and can be retried.`,
        { memberId: shape.memberId },
      );
    }

    // PORCH-249 (the migration composition, superseding the PORCH-211
    // seeding block as the conversion of record): the persona and skills
    // conversions already rode the SAME landing write above — their landed
    // counts and any unparseable-skill flags ride the migration row (the
    // flags render plainly; the audit row carried the resolved names).
    // The converted state read back inside the composition; a conversion
    // failure never reaches this block (it rolls the import back).

    // PORCH-285 (Brian, Dec 19, 2026, the loop-grade landing passes): the
    // summarization and keep-in-memory curation over the LANDED topics, on
    // every topic path alike. The landing has committed past its
    // rollback plan, so a pass failure never fails the import — every
    // pass state trails on the ledger instead (never silent).
    let topicMemoryPass = null;
    try {
      // PORCH-287: the loop-grade passes are the run's slowest inference
      // leg (per-topic windowed summarization over the whole landed
      // history) — they report at start and per conversation.
      const sessionCount = new Set(
        (await memory.all())
          .filter((entry) => entry?.role !== "curation")
          .map((entry) => entry?.session ?? SESSION_DEFAULT),
      ).size;
      reportStage({
        memberId: shape.memberId,
        phase: "analyze-and-land",
        state: "started",
        detail: { step: `Summarizing their conversations and marking what their agent keeps in memory — 0 of ${sessionCount} reviewed` },
      });
      topicMemoryPass = await this.#topicMemoryPass({
        memberId: shape.memberId,
        topics,
        memory,
        sessions,
        onProgress: ({ sessionsDone }) => {
          reportStage({
            memberId: shape.memberId,
            phase: "analyze-and-land",
            state: "started",
            detail: { step: `Summarizing their conversations and marking what their agent keeps in memory — ${sessionsDone} of ${sessionCount} reviewed` },
          });
        },
      });
    } catch (error) {
      // The pass itself could not run (a store seam failing) — the honest
      // ledger row and the honest zero counts, never an invented pass.
      topicMemoryPass = {
        ledger: [{ subject: "the landed topics", reason: `the loop-grade summarization and keep-in-memory pass could not run (${String(error?.message ?? error)}) — the landed topics keep their landed state`, class: "topic-memory-unavailable", disposition: "by-design" }],
        analysis: { sessions: 0, summariesDerived: 0, topicsRemembered: 0, windowsRun: 0, unavailable: 0, failed: 0, errored: String(error?.message ?? error) },
      };
    }

    // The imported-state read-back the admin surface renders (ac-2): the
    // member's own stores, read through the runtime's own views. Curation
    // rows are memory-management records, never conversation turns — the
    // entries count reads the conversation entries only.
    const landedTopics = await topics.list();
    const landedEntries = (await memory.all()).filter((entry) => entry?.role !== "curation");
    const landedSessions = await sessions.list();
    const counts = {
      ...(shape.hasSessions ? { sessions: landedSessions.length } : {}),
      topics: landedTopics.length,
      entries: landedEntries.length,
      soul: shape.soul ? 1 : 0,
      keys: shape.keyset ? Object.keys(shape.keyset).length : 0,
      ...(composition ? {
        personaKeys: composition.personaKeys.length,
        profileKeys: composition.profileKeys.length,
        skills: composition.skills.length,
        // PORCH-267: the memory and crons conversions' counts (the honest
        // zero rides; never silent).
        importantInfo: composition.importantInfo.length,
        jobs: composition.jobs.length,
      } : {}),
    };
    // PORCH-258 (the migration view's detail record): document-additive,
    // beside the existing state fields, written at import time. landing
    // carries the full what-landed detail (credential material excluded:
    // the honest zero, never silence); flags is the per-item flagged-item
    // ledger ({subject, reason}). This is the ONLY success-side detail
    // write — a normal import persists landing + flags and never a
    // rejection checklist.
    const landingTopics = new Map((shape.topics ?? []).map((topic) => [topic.name, topic]));
    // PORCH-263: the flagged-item ledger of record — the landed-history
    // skips (pure-artifact sessions, excluded BY DESIGN: the old agent's
    // own machinery, never carried) beside the conversion flags. Each row
    // carries its disposition so the view's resolution honesty renders:
    // a by-design skip is the exclusion ruling, never re-zip advice, and
    // never hub fix work.
    const ledger = [
      ...(shape.sessionFlags ?? []).map((flag) => ({ subject: flag.subject, reason: flag.reason, disposition: "by-design" })),
      // PORCH-297: the archive tolerance's curator rows — every file the
      // ingestion curated out rides as itself (the owner's own zip path
      // beside its plain reason, by-design: the hub-is-the-curator
      // ruling), and every unreadable JSON-class record rides its own
      // unreadable disposition (a recorded refusal to read, never an
      // invented reading — and never a hub-fix claim: no re-zip advice
      // and no hub work, the file is the source's own content).
      ...(shape.fileSkipFlags ?? []).map((row) => row.landed
        ? ({ subject: row.subject, reason: row.reason, disposition: "landed" })
        : ({ subject: row.subject, reason: row.reason, disposition: "by-design", kind: "file" })),
      ...(shape.parseFlags ?? []).map((row) => ({ subject: row.subject, reason: row.reason, disposition: "unreadable" })),
      // PORCH-267: the crons conversions' ledger rows — the dream-class
      // and machinery exclusions ride BY-DESIGN (the owner's rulings of
      // record), the never-guessed schedule shapes ride their own class
      // (the import never guesses a different recurrence), and a seeded
      // important-info skip rides its protection class (their own words
      // stood). Each carries its per-row reason; never silent.
      ...(composition?.jobExclusions ?? []).map((row) => ({ subject: row.subject, reason: row.reason, disposition: "by-design", class: row.class })),
      ...(composition?.cronFlags ?? []).map((row) => ({ subject: row.subject, reason: row.reason, disposition: "source-shape" })),
      ...(composition?.flags ?? []).map((flag) => ({ subject: flag.file ?? flag.subject ?? null, reason: flag.reason, disposition: flag.protection === "member-words" ? "protected" : "hub-fix" })),
      // PORCH-265 (layer 2's ledger rows): the machinery verdict excludes
      // the file pre-write — the flagged-item family, verdict-source named;
      // an uncertain verdict lands FLAGGED (the content-protective lean:
      // one-time import, a lost file is unrecoverable, residue caught late
      // is member-cleanable — never a silent drop).
      ...(machineryRows ?? []).map((row) => ({ subject: row.subject, reason: row.reason, disposition: "by-design", verdict: "inference" })),
      ...(uncertainRows ?? []).map((row) => ({ subject: row.subject, reason: row.reason, verdict: "uncertain" })),
      ...(classificationNote ? [classificationNote] : []),
      // PORCH-276: the topic analysis's own ledger rows — every path the
      // composition walked per session (segmented, the direct date split,
      // the one clarified retry, the date fallback end-state), each with
      // its failure class and the affected session (never silent).
      ...(landedAnalysis?.ledger ?? []),
      // PORCH-285: the loop-grade passes' own ledger rows — the per-session
      // {summaries derived, topics remembered, windows run} accounting of
      // record beside the per-topic failure rows (never silent).
      ...(topicMemoryPass?.ledger ?? []),
    ];
    const detail = {
      landing: {
        runtime: shape.sourceRuntime ?? null,
        sessions: landedSessions.length,
        topics: {
          count: landedTopics.length,
          titled: landedTopics.filter((topic) => landingTopics.get(topic.name)?.title).length,
          summarized: landedTopics.filter((topic) => landingTopics.get(topic.name)?.summary).length,
          // PORCH-285: the topics carrying a keep-in-memory mark at landing
          // (the landed remembered set — the member's starting curation
          // state) ride beside the titles+summaries-present counts.
          remembered: landedTopics.filter((topic) => topic.keepInMemory).length,
          pass: topicMemoryPass ? { ...topicMemoryPass.analysis } : null,
        },
        entries: landedEntries.length,
        profileKeys: {
          agent: (composition?.personaKeys ?? []).map((key) => key),
          member: (composition?.profileKeys ?? []).map((key) => key),
        },
        skills: composition ? composition.skills.length : 0,
        // PORCH-267: the conversions of record in the what-landed detail —
        // the important-info entries (count and labels) and the landed
        // jobs (count and titles); the honest zero rides as an explicit
        // zero count, never silence, never an invented placeholder.
        importantInfo: {
          count: composition ? composition.importantInfo.length : 0,
          labels: composition ? composition.importantInfo.map((row) => row.label) : [],
        },
        jobs: {
          count: composition ? composition.jobs.length : 0,
          titles: composition ? composition.jobs.map((row) => row.title) : [],
        },
        credentials: 0,
        // PORCH-263: the excluded-machinery counts by class — honest zeros
        // included (never silent), the composition run at the ingestion
        // head before session mapping, naming, and analysis.
        machinery: { ...shape.excluded },
        // PORCH-265: the workspace arm's landing accounting — the landed
        // count beside the deterministic exclusion counts by class (the
        // honest zero rides; never silent) and the inference layer's
        // verdict counts, deterministic first, then classified.
        files: {
          landed: workspaceLanded.length,
          excluded: { ...shape.fileExclusions },
          // PORCH-297: the per-file tolerance accounting beside the class
          // counts — unreadable JSON-class records (the parseFlags rows
          // ride the flags ledger verbatim; never silent).
          unreadable: (shape.parseFlags ?? []).length,
          machineryInference: machineryRows.length,
          uncertain: uncertainRows.length,
        },
        // PORCH-276: the topic analysis's own accounting — the paths the
        // composition walked across the landed sessions (the honest zero
        // rides when the pass ran and the composition carried the source's
        // own organization; null when no session needed the pass).
        analysis: landedAnalysis?.analysis ?? null,
      },
      ...(ledger.length ? { flags: ledger } : {}),
    };
    const row = {
      memberId: shape.memberId,
      exportId: shape.exportId,
      source: shape.source,
      sourceRuntime: shape.sourceRuntime,
      exportedAt: shape.exportedAt,
      /** imported | failed — the explicit per-member states of record. */
      state: "imported",
      counts,
      ...(ledger.length ? { flags: ledger } : {}),
      detail,
      at: this.now(),
      actorIdentityRef: actorDid ?? null,
      retryable: false,
    };
    await this.migrations.updateOne({ _id: runRowId }, { $set: row });
    await this.audit.record({
      type: "member-migration",
      actorIdentityRef: actorDid ?? null,
      detail: { memberId: shape.memberId, exportId: shape.exportId, counts },
      outcome: "recorded",
    });
    // The analyze-and-land phase's honest completion (PORCH-264): the
    // landed counts, exactly what the row carries — never an invented
    // progress line, never a success where nothing happened.
    reportStage({
      memberId: shape.memberId,
      phase: "analyze-and-land",
      state: "complete",
      detail: {
        sessions: counts.sessions ?? 0,
        topics: counts.topics ?? 0,
        topicsTitled: detail.landing.topics.titled,
        topicsSummarized: detail.landing.topics.summarized,
        // PORCH-285: the loop-grade passes' counts ride the stage report
        // beside the landed counts (the wizard's analysis phase state).
        topicsRemembered: detail.landing.topics.remembered,
        topicPass: detail.landing.topics.pass,
        entries: counts.entries ?? 0,
        skills: counts.skills ?? 0,
        // PORCH-267: the wizard's landed counts carry both conversions.
        importantInfo: counts.importantInfo ?? 0,
        jobs: counts.jobs ?? 0,
        machinery: { ...detail.landing.machinery },
      },
    });

    return {
      memberId: shape.memberId,
      exportId: shape.exportId,
      source: shape.source,
      sourceRuntime: shape.sourceRuntime,
      state: "imported",
      sessions: landedSessions,
      topics: landedTopics.map((t) => {
        const imported = shape.topics.find((topic) => topic.name === t.name);
        return {
          name: t.name,
          entryCount: t.entryCount,
          createdAt: t.createdAt,
          ...(imported?.title ? { title: imported.title } : {}),
          ...(imported?.summary ? { summary: imported.summary } : {}),
          ...(imported?.driftBoundaries ? { driftBoundaries: imported.driftBoundaries } : {}),
        };
      }),
      entries: landedEntries.length,
      soulIdentity: shape.soul?.identity ?? null,
      keysetNames: shape.keyset ? Object.keys(shape.keyset).sort() : [],
      readBack: "verified",
      counts,
      ...(ledger.length ? { flags: ledger } : {}),
      detail,
    };
  }

  /**
   * The explicit per-member migration state for the admin surface: not
   * migrated / failed (with the plain-language reason, retryable) /
   * imported (with the read-back counts).
   */
  async statusFor({ actorDid, isAdmin, memberId } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "member-migration-status" });
    if (typeof memberId !== "string" || !memberId) {
      return fail("E_VALIDATION", "memberId is required.");
    }
    // PORCH-287: the same in-flight truth as stateFor — running while the
    // import works, failure-on-reconcile for a dead process's row.
    const running = await this.#runningRowFor(memberId);
    if (running) {
      if (running.runId && this.#activeRuns.has(running.runId)) {
        return { memberId, state: "running", startedAt: running.at ?? null, stage: running.stage ?? null, retryable: false };
      }
      const stale = await this.#reconcileStaleRun(running);
      return { memberId, state: "failed", reason: stale.reason, retryable: true, at: stale.at };
    }
    const failedRow = await this.migrations.findOne({ memberId, state: "failed" });
    const imported = await this.migrations.findOne({ memberId, state: "imported" });
    if (imported) {
      return {
        memberId,
        state: "imported",
        exportId: imported.exportId,
        source: imported.source,
        sourceRuntime: imported.sourceRuntime ?? imported.source ?? null,
        counts: imported.counts,
        ...(Array.isArray(imported.flags) && imported.flags.length ? { flags: imported.flags } : {}),
        at: imported.at,
        retryable: false,
      };
    }
    if (failedRow) {
      return { memberId, state: "failed", reason: failedRow.reason, exportId: failedRow.exportId, sourceRuntime: failedRow.sourceRuntime ?? null, retryable: true, at: failedRow.at };
    }
    return { memberId, state: "not-migrated", retryable: false };
  }

  /**
   * PORCH-258 (the migration view's read seam): every migration row for ONE
   * member, newest first, each carrying its additive detail record (the
   * landing detail, the flagged-item ledger, and the rejection checklist
   * where one was recorded). Owner-gated like the roster read; the
   * requested id (`all`, or one row's own id) names the row the view was
   * opened from — the seam still returns the member's full record so the
   * view renders the whole history, an id that belongs to no row of this
   * member refusing plainly.
   */
  async rowsForMember({ actorDid, isAdmin, memberId, id = null } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "member-migration-view" });
    if (typeof memberId !== "string" || !memberId) {
      return fail("E_VALIDATION", "memberId is required.");
    }
    const stored = await this.migrations.find({ memberId });
    // PORCH-287: the view renders the rows of record — a running row rides
    // through as running while its run executes; a dead process's row
    // reconciles to the explicit failed state first (never still-running).
    const rows = [];
    for (const row of [...stored].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))) {
      if (row.state === "running" && !(row.runId && this.#activeRuns.has(row.runId))) {
        const stale = await this.#reconcileStaleRun(row);
        rows.push({ ...stale, runId: row.runId ?? null, stage: row.stage ?? null });
      } else {
        rows.push(row);
      }
    }
    const requested = typeof id === "string" && id && id !== "all" ? id : null;
    if (requested && !rows.some((row) => row._id === requested)) {
      return fail("E_MIGRATION_NOT_FOUND", `No migration record for that member matches the requested migration id — the member's state of record is${rows.length ? " their migration history below" : " not migrated yet"}. Nothing was changed.`);
    }
    return {
      memberId,
      ...(requested ? { matchedId: requested } : {}),
      rows: rows.map((row) => ({
        id: row._id ?? null,
        memberId: row.memberId,
        exportId: row.exportId,
        source: row.source,
        sourceRuntime: row.sourceRuntime ?? row.source ?? null,
        state: row.state,
        counts: row.counts ?? null,
        // PORCH-287: the running row's latest reported stage — the view
        // renders what the run is doing right now, never a static phase.
        ...(row.state === "running" ? { stage: row.stage ?? null, startedAt: row.at ?? null } : {}),
        ...(Array.isArray(row.flags) && row.flags.length ? { flags: row.flags } : {}),
        reason: row.reason ?? null,
        retryable: row.retryable ?? null,
        at: row.at,
        ...(row.detail ? { detail: row.detail } : {}),
      })),
    };
  }

  /** Every migration row, newest first (the admin surface's migration list). */
  async list({ actorDid, isAdmin, limit = 50, offset = 0 } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "member-migration-status" });
    const stored = await this.migrations.find({});
    // PORCH-287: the list never renders a dead process's run as running.
    const rows = [];
    for (const row of [...stored].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))) {
      if (row.state === "running" && !(row.runId && this.#activeRuns.has(row.runId))) {
        const stale = await this.#reconcileStaleRun(row);
        rows.push({ ...stale, runId: row.runId ?? null, stage: row.stage ?? null });
      } else {
        rows.push(row);
      }
    }
    const page = rows.slice(offset, offset + Math.max(1, limit));
    return { rows: page.map(publicRow), total: rows.length };
  }

  /**
   * The compensating rollback that keeps a failed import from half-landing
   * (never half-lands, TS 3): delete every key that appeared in the
   * member's namespace since the pre-import baseline, best-effort — a
   * rollback delete that itself fails is named on the failure row, never
   * silently swallowed. Keys that pre-existed are never touched.
   */
  async #rollbackTo(memberId, baseline) {
    const nowKeys = (await this.backend.list(`member:${memberId}:`)).map((r) => r.key);
    const undid = [];
    const failedKeys = [];
    for (const key of nowKeys) {
      if (baseline.has(key)) continue;
      try {
        await this.backend.delete(key);
        undid.push(key);
      } catch (error) {
        failedKeys.push({ key, reason: String(error?.message ?? error) });
      }
    }
    return { undid: undid.length, failedKeys };
  }

  /**
   * PORCH-249: the composition conversion's before-image — the member
   * agent entity's KVP arrays and each artifact skill name's prior library
   * record, snapshot verbatim so a failed landing restores exactly what
   * stood before (retry updates in place, never duplicates).
   * @returns {Promise<{ agent: object | null, skills: Map<string, object | null> }>}
   */
  async #compositionBefore(memberId, skills) {
    const before = { agent: null, skills: new Map() };
    if (!this.agents) return before;
    try {
      const agent = await this.agents.forMember(memberId);
      if (agent) {
        before.agent = {
          _id: agent._id,
          name: agent.name,
          personalityKeys: Array.isArray(agent.personalityKeys) ? agent.personalityKeys.map((row) => ({ ...row })) : (agent.personalityKeys ?? null),
          profileKeys: Array.isArray(agent.profileKeys) ? agent.profileKeys.map((row) => ({ ...row })) : (agent.profileKeys ?? null),
        };
      }
    } catch {
      before.agent = null; // the conversion then flags the absent entity
    }
    if (this.skills && Array.isArray(this.skills.skills)) {
      for (const skill of skills) {
        try {
          before.skills.set(skill.name, await this.skills.skills.findOne({ memberId, name: skill.name }));
        } catch {
          before.skills.set(skill.name, null);
        }
      }
    }
    return before;
  }

  /**
   * PORCH-249 (ac-3): the skills conversion — every artifact skill row
   * lands ACTIVE through the skills library storage seam (the idempotent
   * create law: a same-name record updates in place, never duplicating).
   * A conversion write that refuses throws — the landing rolls back whole.
   */
  async #convertSkills(shape, composed) {
    if (!this.skills) {
      if ((shape.skills ?? []).length) {
        composed.flags.push({ file: "skills", reason: "the hub's skill library seam is not wired yet — the workspace's skill material did not convert; retry the migration once it is" });
      }
      return;
    }
    for (const skill of shape.skills ?? []) {
      await this.skills.create({
        memberId: shape.memberId,
        sessionId: null,
        name: skill.name,
        description: skill.description,
        whenToUse: skill.whenToUse,
        instructions: skill.instructions,
      });
      composed.skills.push(skill.name);
    }
    if (composed.skills.length) composed.skillsDone = true;
  }

  /**
   * PORCH-249 (ac-1, the agent profile half): the landed SOUL persona
   * maps onto the agent profile's KVP set through the ONE versioned save
   * seam — mapped persona values ride the seven default keys where
   * mappable, the Persona notes custom key where not (never dropped);
   * name and timezone never ride this path. The pair-8 Lux-seeding
   * conversion never fires for a migrated agent: she arrives MAPPED.
   */
  async #convertAgentPersona(shape, composed) {
    if (!shape.soul) return;
    const personality = this.personality ? this.personality() : null;
    if (!personality || typeof personality.save !== "function") {
      composed.flags.push({ file: "agent", reason: "the agent profile's conversion seam is not wired yet — the workspace's persona material did not map onto the profile keys; retry the migration once it is" });
      return;
    }
    const keys = composeAgentPersonaMapping(shape.soul);
    if (!keys.length) return; // honest zero: nothing mappable, nothing invented
    try {
      await personality.save(shape.memberId, { keys, via: "migration" });
    } catch (error) {
      // PORCH-211's law carries: a conversion the hub cannot ride yet never
      // fails a landed migration — the unwired profile store flags plainly
      // on the migration row and a retry lands the mapping once wired. Any
      // other write refusal is a real conversion failure: the landing
      // rolls back whole (never half-landed).
      if (error?.code !== "E_STORE_NOT_CONFIGURED") throw error;
      composed.flags.push({ file: "agent", reason: "the agent profile store is not wired on this hub yet — the workspace's persona material did not map onto the profile keys; retry the migration once it is" });
      return;
    }
    composed.personaRows = keys;
    composed.personaKeys = keys.map((key) => key.key);
    composed.personaDone = true;
  }

  /**
   * PORCH-249 (ac-1/ac-2, the user profile half): the persona-of-the-user
   * material seeds the member's user profile keys — labeled structure
   * maps onto Interests-class keys and customs; where prose maps by no
   * structure the migration-time analysis pass drafts the keys riding the
   * member's ASSIGNED profile (zero new credentials — the ONE
   * profile-routed seam, never a provider key of its own); where no
   * profile resolves the prose lands verbatim in the About me custom key,
   * never dropped. The member edits anything that landed: seeded keys
   * only fill EMPTY keys — the member's own words always win.
   * @returns {Promise<void>}
   */
  async #convertUserPersona(shape, composed) {
    if (!shape.userDescription?.text || !this.agents) return;
    const agent = await this.agents.forMember(shape.memberId);
    if (!agent) return; // the conversion flags the absent entity below or in the caller
    const existing = Array.isArray(agent.profileKeys) ? agent.profileKeys : [];
    const mapped = composeUserProfileMapping(shape.userDescription.text);
    let rows = mapped.keys;
    if (!rows.length) {
      const draft = await this.#draftPersonaKeys(shape.memberId, mapped.unmapped || shape.userDescription.text, composed);
      if (draft.used) {
        rows = draft.keys;
        composed.inference = "assigned-profile analysis pass";
      } else {
        rows = [{ key: PROFILE_ABOUT_KEY, value: mapped.unmapped || shape.userDescription.text }];
      }
    }
    // Seed-into-empty: a key the member already filled is never overwritten.
    const updates = [];
    const filled = [];
    for (const row of rows) {
      const existingRow = existing.find((pair) => String(pair?.key ?? "").trim().toLowerCase() === row.key.toLowerCase());
      if (existingRow && String(existingRow?.value ?? "").trim()) continue;
      updates.push(row);
      filled.push(row.key);
    }
    if (!updates.length) return;
    await this.agents.saveMyProfile({ actorDid: shape.memberId, keys: updates, via: "migration" });
    composed.profileRows = updates;
    composed.profileKeys = filled;
    composed.profileDone = true;
  }

  /**
   * PORCH-267 (the memory→important-info conversion): the artifact's
   * important-info entries land into the member agent's facts store —
   * the runtime's important-info seam, member-visible and member-
   * manageable (Member Agent Experience pair 7's store of record) —
   * through the member kv plane the store rides. Seed-into-empty: a fact
   * key the member already holds is never overwritten (their own words
   * win); the conversion flags the row instead and lands nothing
   * half-turned. Every write is verbatim (label → fact key, value →
   * fact value); no schedule, job, or reminder is ever written from
   * content — nothing infers intent at migration time. Attribution:
   * the composition's ONE `member-migration-composed` audit row names
   * the labels beside the resolved member/agent names (never DIDs
   * rendered); a retry updates entries in place (the same fact key
   * writes the same row, never duplicating).
   */
  async #convertImportantInfo(shape, composed, stores) {
    const rows = shape.importantInfo ?? [];
    if (!rows.length || !stores?.facts) return; // the honest zero: no memory material, no invented placeholders
    for (const row of rows) {
      // The facts key of record: the entry's own label. A label carrying
      // the store's namespace-hostile characters ("/", "..") lands under a
      // sanitized key (the character class the store's own isolation law
      // refuses) — the entry never drops, the value rides verbatim, and
      // the substitution ledger-records (never silent).
      const hostile = /\/|\.\./.test(row.label);
      const factKey = hostile ? row.label.replace(/\.{2,}/g, "…").replace(/[/]/g, "·").replace(/\s+/g, " ").trim() : row.label;
      if (hostile) {
        composed.flags.push({
          file: `important info: ${row.label}`,
          subject: row.label,
          protection: "member-words",
          reason: `their old agent's memory entry “${row.label}” carries path-like characters their important-info labels keep out — the entry landed verbatim under the key “${factKey}”`,
        });
      }
      const existing = await stores.facts.get(`fact:${factKey}`);
      if (existing && typeof existing === "object" && typeof existing.value === "string" && existing.value.trim()) {
        composed.flags.push({
          file: `important info: ${row.label}`,
          subject: row.label,
          protection: "member-words",
          reason: `their old agent's memory material carries “${row.label}”, and their important info already holds an entry under that label — their own words stand, and this entry did not overwrite them`,
        });
        continue;
      }
      // PORCH-268: the entry's attribution of record — the migration is
      // never projected as an agent write. Retry idempotence is a fresh
      // object with the same words, so the attribution never churns.
      const fact = { key: factKey, value: row.value, at: this.now(), addedBy: "migration" };
      await stores.facts.set(`fact:${factKey}`, fact);
      composed.importantInfo.push({ label: factKey, value: row.value });
    }
    if (composed.importantInfo.length) composed.importantInfoDone = true;
  }

  /**
   * PORCH-267 (crons → jobs): each member-authored scheduled item lands
   * ONE job through the ONE shared jobs engine's own creation path
   * (PORCH-I-014) — the engine resolves the structured spec {tz, spec,
   * nextRunAt} itself (nextRunAt materializes by the engine's own rules;
   * nothing fires at landing), audit rows land in the engine's own
   * family with `via: "migration"` beside the engine's job-created rows,
   * and the instruction material rides verbatim. The delivery posture is
   * the engine's own creation defaults; the member tunes the job like
   * any other. A wired engine whose write refuses (the family gate
   * switched off) FAILS THE PHASE — the landing rolls back whole, so a
   * one-time import never silently drops a member's scheduled work;
   * a retry rides once the family runs again.
   */
  async #convertJobs(shape, composed) {
    const rows = shape.cronJobs ?? [];
    if (!rows.length) return; // the honest zero: no member-authored crons, no jobs
    if (!this.jobs || typeof this.jobs.createJob !== "function") {
      throw new Error("the hub's shared jobs engine is not wired on this hub yet — the workspace's scheduled items cannot convert, and a one-time import never drops them; the migration stopped with nothing landed and can be retried once the jobs family runs");
    }
    for (const row of rows) {
      const recurring = row.spec?.class !== "once";
      const created = await this.jobs.createJob({
        ownerId: shape.memberId,
        title: row.title,
        instructions: row.instructions,
        kind: "scheduled",
        // The reminder form delivers its message at the time; the
        // recurring form composes fresh work from the instruction (the
        // engine's own action laws, mirrored from the job_schedule tool).
        action: recurring
          ? { type: "agent-check", payload: { instruction: row.instructions } }
          : { type: "reminder", payload: { message: row.instructions } },
        schedule: { spec: row.spec, tz: row.tz ?? null },
        timezone: row.tz ?? null,
        conversationId: null,
        // The conversion's provenance of record: the created job's own
        // audit row names this seam.
        via: "migration",
        createdAgentRefs: [shape.memberId],
      });
      composed.jobIds.push(created.job._id);
      composed.jobs.push({ title: row.title, jobId: created.job._id, instructions: row.instructions, schedule: created.job.schedule ?? null });
      composed.jobsDone = true;
    }
  }

  /**
   * PORCH-249 (ac-2): the migration-time analysis pass — where persona
   * prose maps by no structure, the pass drafts the member's user-profile
   * key values through the ONE profile-routed inference seam. It resolves
   * the member's assigned profile first (unassigned → the pass does not
   * run: the prose lands its never-dropped fallback instead) and never
   * carries a credential: the seam rides the assigned profile's own
   * endpoint secret refs, never a new one.
   */
  async #draftPersonaKeys(memberId, text, composed) {
    const seam = this.inference ? this.inference() : null;
    if (!seam || typeof seam.complete !== "function" || !this.resolution) return { used: false, keys: [] };
    const resolve = typeof this.resolution === "function" ? this.resolution : this.resolution.resolve.bind(this.resolution);
    if (typeof resolve !== "function") return { used: false, keys: [] };
    let resolution = null;
    try {
      resolution = await resolve({ memberId, agentType: "household-member" });
    } catch {
      resolution = null;
    }
    if (!resolution || resolution.state !== "resolved") {
      composed.flags.push({
        file: "profile",
        reason: `no model profile was assigned to this member (${resolution?.state ?? "unresolvable"}) — the persona-of-the-user prose landed unmodified in its custom key instead of drafted keys`,
      });
      return { used: false, keys: [] };
    }
    try {
      const response = await seam.complete({
        memberId,
        sessionId: null,
        messages: [{ role: "user", content: draftUserProfilePrompt(text) }],
      });
      const keys = parseDraftedKeys(response?.text);
      if (keys.length) return { used: true, keys };
      composed.flags.push({ file: "profile", reason: "the analysis pass returned no usable key drafts — the persona-of-the-user prose landed verbatim in its custom key instead" });
      return { used: false, keys: [] };
    } catch (error) {
      composed.flags.push({
        file: "profile",
        reason: `the analysis pass could not ride the member's assigned profile (${String(error?.message ?? error)}) — the persona-of-the-user prose landed verbatim in its custom key instead`,
      });
      return { used: false, keys: [] };
    }
  }

  /**
   * PORCH-265 ac-4 (the two-layer machinery filter, layer 2 — Brian,
   * Dec 18: "deterministic exclusions are great. but we want to run
   * inference over it as well. The 1-2 punch."): candidates that pass the
   * deterministic filter and carry text content run the machinery-
   * classification inference pass on the hub's inference machinery — the
   * migration's analysis class riding the member's ASSIGNED profile (the
   * ONE profile-routed seam, zero new credentials). Verdicts resolve
   * BEFORE any write:
   *   machinery → excluded pre-write, ledger row {subject, reason, verdict: inference};
   *   content   → lands byte-identical, unchanged;
   *   uncertain → lands FLAGGED on the ledger, never silently dropped
   *               (content-protective lean: one-time import, a lost file
   *               is unrecoverable, residue caught late is member-cleanable);
   *   unresolved profile or unwired seam → the pass does not run; the
   *               files land unclassified with the ledger note naming it
   *               (the shipped precondition posture of the persona
   *               analysis pass — never silent);
   *   a thrown inference call → FAILS THE PHASE with its named cause;
   *               the landing write's atomicity keeps the workspace
   *               byte-identical (nothing half-lands, retry re-runs).
   * Binary supported media skips the pass: admitted by format, no text to
   * classify.
   * @param {object} shape the validated artifact
   * @param {Array<{ path: string, bytes?: Uint8Array }>} files the deterministic layer's surviving candidates
   * @returns {Promise<{ files: object[], machinery: object[], uncertain: object[], note: object | null }>}
   */
  async #classifyWorkspaceFiles(shape, files) {
    const candidates = files.filter((file) => migrationInferable(String(file?.path ?? "")));
    if (!candidates.length) return { files, machinery: [], uncertain: [], note: null };
    const seam = this.inference ? this.inference() : null;
    const resolver = this.resolution
      ? (typeof this.resolution === "function" ? this.resolution : this.resolution.resolve?.bind(this.resolution))
      : null;
    let resolution = null;
    if (seam && typeof seam.complete === "function" && typeof resolver === "function") {
      try {
        resolution = await resolver({ memberId: shape.memberId, agentType: "household-member" });
      } catch {
        resolution = null;
      }
    }
    if (!seam || typeof seam.complete !== "function" || typeof resolver !== "function" || !resolution || resolution.state !== "resolved") {
      const why = !resolution || resolution.state !== "resolved"
        ? `no model profile was assigned to this member (${resolution?.state ?? "unresolvable"})`
        : "the hub's inference seam is not wired";
      return {
        files,
        machinery: [],
        uncertain: [],
        note: {
          subject: `${candidates.length} workspace file${candidates.length === 1 ? "" : "s"} with text content`,
          reason: `the machinery-classification pass did not run (${why}) — the files landed unclassified; retry the migration once a profile is assigned and the pass re-runs over the same candidates`,
          verdict: "uncertain",
        },
      };
    }
    const machinery = [];
    const uncertain = [];
    for (let start = 0; start < candidates.length; start += MACHINERY_BATCH) {
      const batch = candidates.slice(start, start + MACHINERY_BATCH);
      const rows = batch.map((file) => ({
        path: file.path,
        text: Buffer.isBuffer(file.bytes) || file.bytes instanceof Uint8Array
          ? Buffer.from(file.bytes).toString("utf8").slice(0, MACHINERY_TEXT_CLASS_LIMIT)
          : "",
      }));
      let response;
      try {
        response = await seam.complete({
          memberId: shape.memberId,
          sessionId: null,
          messages: [{ role: "user", content: machineryClassifyPrompt(rows) }],
        });
      } catch (error) {
        // The inference failure of record: the phase fails with its named
        // cause, nothing has been written, the workspace stays
        // byte-identical, and a retry re-runs the pass (never silent,
        // never half-lands).
        throw new Error(`the machinery-classification pass could not ride the member's assigned profile (${String(error?.message ?? error)}) — nothing was written and the workspace is unchanged; the migration can be retried`);
      }
      for (const row of parseMachineryVerdicts(response?.text, rows)) {
        if (row.verdict === "machinery") machinery.push(row);
        else if (row.verdict === "uncertain") uncertain.push(row);
      }
    }
    if (!machinery.length) return { files, machinery, uncertain, note: null };
    const excludedPaths = new Set(machinery.map((row) => row.subject));
    return { files: files.filter((file) => !excludedPaths.has(String(file.path ?? ""))), machinery, uncertain, note: null };
  }

  /**
   * PORCH-276 (the topic and drift analysis at migration, Brian, Dec 18,
   * 2026): the shape-aware pass over the cleaned landed history — the
   * exclusion already ran at the ingestion head, so the analysis and
   * naming run over what remains (the ruled composition order). A session
   * whose source carried two or more machinery-clean topic names rides
   * UNCHANGED — it is already organized (the analysis-success law: its
   * content-derived topics keep exactly what they were). Every other
   * session splits through the segment pass riding the member's ASSIGNED
   * profile over the ONE profile-routed inference seam (zero new
   * credentials; the same posture as the machinery pass and the persona
   * pass). Every analysis failure resolves through the ruled shape-aware
   * order: a multi-day conversation splits via date directly (the 30-turn
   * law spends no LLM retry); a one-date conversation receives exactly
   * ONE clarified retry (instructions stating what a topic is and what
   * the pass must produce) before the date-driven fallback end-state (a
   * date-range group with a date title — ordered and readable, never a
   * blob, machinery text and a placeholder naming or titling nothing).
   * The ledger records every path walked with its failure class and the
   * affected session (never silent).
   *
   * @param {object} shape the validated artifact; `shape.topics` and the
   *   analyzed sessions' entry topic names are updated in place
   * @param {object} [input]
   * @param {({ sessionsDone: number, sessionsTotal: number }) => void} [input.onProgress]
   *   PORCH-287: called before each analyzed session so the run's live
   *   states carry the pass's actual progress.
   * @returns {Promise<{ ledger: object[], analysis: object | null }>}
   */
  async #analyzeLandedTopics(shape, { onProgress } = {}) {
    const sessionRows = Array.isArray(shape.sessions) ? shape.sessions : [];
    const labelOf = (id) => {
      const row = sessionRows.find((candidate) => candidate?.id === id);
      const label = typeof row?.label === "string" && row.label.trim() && !topicNameMachinery(row.label) ? row.label.trim() : null;
      return label || id;
    };
    const groups = new Map();
    for (const entry of shape.entries) {
      const id = typeof entry.session === "string" && entry.session ? entry.session : (sessionRows[0]?.id ?? "default");
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(entry);
    }
    const carried = [];
    const analyze = [];
    const carriedNames = new Set();
    for (const [id, entries] of groups) {
      const clean = new Set(entries.map((entry) => entry.topic).filter((name) => !topicNameMachinery(name)));
      if (clean.size >= 2) {
        carried.push({ id, entries, rawNames: [...new Set(entries.map((entry) => entry.topic))] });
        for (const entry of entries) carriedNames.add(String(entry.topic ?? "").toLowerCase());
      } else {
        analyze.push({ id, entries, rawNames: [...new Set(entries.map((entry) => entry.topic))] });
      }
    }
    if (!analyze.length) return { ledger: [], analysis: null };
    // The pass's bounded accounting of record plus the ledger rows.
    const analysis = { sessions: analyze.length, segmented: 0, directSplit: 0, dateFallback: 0, unavailable: 0, oversized: 0 };
    const ledger = [];
    const derivedRows = [];
    // Name collisions never merge topics: every derived and carried name
    // enters one registry, same-named rows suffix (the artifact's
    // topicPlan merges by name — the suffix keeps the groups distinct).
    const supersededNames = new Set();
    for (const session of analyze) for (const raw of session.rawNames) supersededNames.add(String(raw ?? "").toLowerCase());
    const usedNames = new Set(
      shape.topics
        .map((row) => String(row?.name ?? ""))
        .filter((name) => name && (!supersededNames.has(name.toLowerCase()) || carriedNames.has(name.toLowerCase())))
        .map((name) => name.toLowerCase()),
    );
    const uniqueName = (base) => {
      const clean = String(base ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || "their conversation";
      let name = clean;
      for (let n = 2; usedNames.has(name.toLowerCase()); n += 1) name = `${clean} (${n})`;
      usedNames.add(name.toLowerCase());
      return name;
    };
    // One resolution of the seam and the member's assigned profile, shared
    // by every session's pass (unavailable → the fallback of record runs
    // per session with the reason, never silence).
    const seam = this.inference ? this.inference() : null;
    const resolver = this.resolution ? (typeof this.resolution === "function" ? this.resolution : this.resolution.resolve?.bind(this.resolution)) : null;
    let resolution = null;
    if (seam && typeof seam.complete === "function" && typeof resolver === "function") {
      try {
        resolution = await resolver({ memberId: shape.memberId, agentType: "household-member" });
      } catch {
        resolution = null;
      }
    }
    const unavailableReason = !seam || typeof seam.complete !== "function" || typeof resolver !== "function" || !resolution || resolution.state !== "resolved"
      ? (!resolution || resolution.state !== "resolved"
        ? `no model profile was assigned to this member (${resolution?.state ?? "unresolvable"})`
        : "the hub's inference seam is not wired")
      : null;

    /** Landed derived or date topics for one session: unique rows, the entries remapped by segment range, drift boundaries at every split. */
    const landSegments = (session, segments, kind) => {
      const nameByRange = [];
      for (const [index, segment] of segments.entries()) {
        const name = uniqueName(segment.title);
        derivedRows.push({
          name,
          createdAt: session.entries[segment.start]?.at ?? session.entries[0]?.at,
          title: segment.title,
          summary: segment.summary,
          ...(index > 0 ? { driftBoundaries: 1 } : {}),
        });
        nameByRange.push([segment.start, segment.end, name]);
      }
      for (const [index, entry] of session.entries.entries()) {
        const match = nameByRange.find(([start, end]) => index >= start && index <= end) ?? nameByRange[nameByRange.length - 1];
        if (match) entry.topic = match[2];
      }
      if (kind === "derived") analysis.segmented += 1;
    };

    let analyzedDone = 0;
    for (const session of analyze) {
      analyzedDone += 1;
      const subject = labelOf(session.id);
      // PORCH-287: the run's live states carry the analysis's actual
      // progress before each session's review starts.
      analyzedDone += 1;
      onProgress?.({ sessionsDone: analyzedDone - 1, sessionsTotal: analyze.length });
      const turns = session.entries.length;
      const multiDay = new Set(session.entries.map((entry) => String(entry.at ?? "").slice(0, 10))).size > 1;
      const landDates = (failureClass, reason, path) => {
        const segments = dateTopicSegments(session.entries);
        if (segments.length) landSegments(session, segments, "dates");
        if (path === "direct-split") analysis.directSplit += 1;
        else analysis.dateFallback += 1;
        ledger.push({ subject, reason, class: failureClass, path, disposition: "by-design", turns });
      };
      if (unavailableReason) {
        analysis.unavailable += 1;
        landDates(
          "analysis-unavailable",
          `their conversation was not re-organized by the topic pass — ${unavailableReason}; the date-driven fallback kept it organized (never a blob) instead`,
          multiDay ? "direct-split" : "date-fallback",
        );
        continue;
      }
      const read = topicAnalysisRead(session.entries);
      if (!read) {
        analysis.oversized += 1;
        landDates(
          "oversized-history",
          `their conversation was too large for the topic pass (over ${TOPIC_SEGMENT_ENTRY_LIMIT} turns or ${TOPIC_SEGMENT_CHAR_LIMIT} characters) — the date-driven fallback organized it (never a blob) instead`,
          multiDay ? "direct-split" : "date-fallback",
        );
        continue;
      }
      let segments = [];
      let firstError = null;
      try {
        const response = await seam.complete({
          memberId: shape.memberId,
          sessionId: null,
          messages: [{ role: "user", content: topicSegmentPrompt(read) }],
        });
        segments = parseTopicSegments(response?.text, session.entries.length, topicNameMachinery);
      } catch (error) {
        firstError = String(error?.message ?? error);
      }
      if (segments.length) {
        landSegments(session, segments, "derived");
        ledger.push({ subject, reason: "their conversation's topics were derived from its own words", class: "topics-derived", path: "segmented", disposition: "by-design", turns });
        continue;
      }
      const failureClass = firstError ? "inference-error" : "no-topics-derived";
      const failureNote = firstError
        ? `the topic pass could not ride the member's assigned profile (${firstError})`
        : "the topic pass derived no usable topics from the conversation";
      if (multiDay) {
        landDates(failureClass, `${failureNote} — their conversation spans multiple days, so it split via date directly (the ruling spends no retry on that shape)`, "direct-split");
        continue;
      }
      // The one-date shape: exactly ONE clarified retry before the fallback.
      let retry = [];
      let retryError = null;
      try {
        const response = await seam.complete({
          memberId: shape.memberId,
          sessionId: null,
          messages: [{ role: "user", content: topicSegmentPrompt(read, { clarified: true }) }],
        });
        retry = parseTopicSegments(response?.text, session.entries.length, topicNameMachinery);
      } catch (error) {
        retryError = String(error?.message ?? error);
      }
      if (retry.length) {
        landSegments(session, retry, "derived");
        ledger.push({ subject, reason: `${failureNote}; the one clarified retry derived their topics from the conversation's own words`, class: failureClass, path: "clarified-retry", disposition: "by-design", turns });
        continue;
      }
      const retryNote = retryError ? `the clarified retry could not ride the member's assigned profile (${retryError})` : "the one clarified retry derived nothing usable";
      landDates(
        failureClass,
        `${failureNote}; ${retryNote}, so their conversation lands as its own date-range group — ordered and readable, never a blob`,
        "date-fallback",
      );
    }
    // Original topic rows superseded by the pass (their names rode only
    // the re-organized sessions) never land; every other original row
    // (the carried names — including names the analyzed sessions shared —
    // and the entry-free topics) stands unchanged.
    shape.topics = [
      ...shape.topics.filter((row) => {
        const name = String(row?.name ?? "").toLowerCase();
        return !supersededNames.has(name) || carriedNames.has(name);
      }),
      ...derivedRows,
    ];
    return { ledger, analysis };
  }

  /**
   * PORCH-285 (Brian, Dec 19, 2026: "we need to use the same topic
   * summarization and 'keep in memory' logic as the loop"): the two
   * loop-grade passes over the LANDED topics, on every topic path
   * (segmented, direct-split, date-fallback, clarified-retry, and the
   * carried source organization alike). Runs after the landing commit —
   * the topic records and their entries are the landed store's own — so
   * a pass failure never rolls the import back; every pass state lands
   * on the ledger instead (never silent).
   *
   * - Summarization pass: per landed topic, the loop's own JIT
   *   summarization machinery — the runtime's SUMMARIZER_LAW verbatim,
   *   the loop's own transcript composition ("the member said:" / "a
   *   tool answered:" / "you answered:"), the one parse of record —
   *   windowed so each window rides inside the segment pass's
   *   bounded-read class. The content summary is written to the topic
   *   record (date-derived fallback summaries superseded; titles carry
   *   unchanged — the loop's TITLE line is read but never applied).
   * - Curation pass: the loop's OWN inference judgment lands as
   *   keepInMemory through the runtime's agent curation machinery
   *   (engine.agentCurate — the tri-state guard, the attributed
   *   curation record, the carry invalidation), per topic, riding the
   *   member's assigned profile inference. The landed remembered set is
   *   the member's starting curation state; a member's later manual-set
   *   choice is never overwritten afterwards (the guard IS the
   *   machinery — its refusal trails on the ledger, never a failure).
   * - Ledger: per session {summaries derived, topics remembered, windows
   *   run} beside per-topic failure rows; no pass runs without its
   *   ledger row.
   *
   * @param {object} input
   * @param {string} input.memberId
   * @param {import("@porchlight/agent-runtime").TopicsStore} input.topics
   * @param {import("@porchlight/agent-runtime").MemoryStream} input.memory
   * @param {import("@porchlight/agent-runtime").SessionsStore} input.sessions
   * @param {({ sessionsDone: number }) => void} [input.onProgress] PORCH-287:
   *     called before each session's review so the run's live states carry
   *     the pass's actual progress (never hidden behind a static phase).
   * @returns {Promise<{ ledger: object[], analysis: object }>}
   */
  async #topicMemoryPass({ memberId, topics, memory, sessions, onProgress }) {
    const analysis = { sessions: 0, summariesDerived: 0, topicsRemembered: 0, windowsRun: 0, unavailable: 0, failed: 0 };
    const ledger = [];
    const entries = (await memory.all()).filter((entry) => entry?.role !== "curation");
    const topicRows = await topics.list();
    const byName = new Map(topicRows.map((row) => [row.name, row]));
    const sessionRows = await sessions.list();
    const labelOf = (id) => {
      const row = sessionRows.find((candidate) => candidate?.id === id);
      const label = typeof row?.label === "string" && row.label.trim() && !topicNameMachinery(row.label) ? row.label.trim() : null;
      return label || id;
    };
    // Group the landed entries by session, then by topic name (the runtime
    // default topic name for entries that carried none).
    const groupsBySession = new Map();
    for (const entry of entries) {
      const sid = entry?.session ?? SESSION_DEFAULT;
      if (!groupsBySession.has(sid)) groupsBySession.set(sid, new Map());
      const topics_ = groupsBySession.get(sid);
      const name = entry?.topic ?? "general";
      if (!topics_.has(name)) topics_.set(name, []);
      topics_.get(name).push(entry);
    }
    // One resolution of the seam over the member's ASSIGNED profile,
    // shared by every window (unavailable → honest ledger rows, the
    // landed summaries and default marks stand; no invented memory).
    const seam = this.inference ? this.inference() : null;
    const resolver = this.resolution ? (typeof this.resolution === "function" ? this.resolution : this.resolution.resolve?.bind(this.resolution)) : null;
    let resolution = null;
    if (seam && typeof seam.complete === "function" && typeof resolver === "function") {
      try {
        resolution = await resolver({ memberId, agentType: "household-member" });
      } catch {
        resolution = null;
      }
    }
    const unavailableReason = !seam || typeof seam.complete !== "function" || typeof resolver !== "function" || !resolution || resolution.state !== "resolved"
      ? (!resolution || resolution.state !== "resolved"
        ? `no model profile was assigned to this member (${resolution?.state ?? "unresolvable"})`
        : "the hub's inference seam is not wired")
      : null;
    // The curation seam of record: the member's own AgentEntity — the
    // runtime's agent curation machinery carries the tri-state guard, the
    // attributed record, and the carry invalidation. Absent → the mark
    // never lands through a parallel path; the ledger names the state.
    let entity = null;
    try {
      entity = typeof this.entity === "function" ? this.entity(memberId) : null;
    } catch {
      entity = null;
    }
    const curationReady = Boolean(entity?.engine && typeof entity.engine.agentCurate === "function");
    const curationNote = curationReady ? null : "the runtime's curation seam is not wired, so no keep-in-memory mark could land";

    for (const [sid, topics_] of groupsBySession) {
      const subject = labelOf(sid);
      // PORCH-287: the run's live states carry the pass's actual progress
      // before each conversation's review starts.
      onProgress?.({ sessionsDone: analysis.sessions });
      const turns = [...topics_.values()].reduce((sum, list) => sum + list.length, 0);
      analysis.sessions += 1;
      if (!curationReady) {
        // Never silent: the curation half is named as not riding, per
        // session, BEFORE anything else is counted for it.
        ledger.push({ subject, reason: `the keep-in-memory curation pass could not ride the landed topics — ${curationNote}`, class: "topic-memory-unavailable", disposition: "by-design", turns });
      }
      if (unavailableReason) {
        analysis.unavailable += 1;
        ledger.push({
          subject,
          reason: `the loop-grade summarization pass could not ride the member's assigned profile — ${unavailableReason}; the landed topics keep their landed summaries and unset marks`,
          class: "topic-memory-unavailable",
          disposition: "by-design",
          turns,
        });
        continue;
      }
      let summariesDerived = 0;
      let topicsRemembered = 0;
      let windowsRun = 0;
      let topicsWithVerdicts = 0;
      for (const [name, topicEntries] of topics_) {
        const topicRow = byName.get(name);
        if (!topicRow || !topicEntries.length) continue;
        const windows = topicSummaryWindows(topicEntries);
        const windowSummaries = [];
        const windowKeeps = [];
        for (const window of windows) {
          windowsRun += 1;
          try {
            const response = await seam.complete({
              memberId,
              sessionId: null,
              messages: [
                { role: "system", content: SUMMARIZER_LAW },
                { role: "user", content: topicMemoryPrompt(name, window) },
              ],
            });
            const parsed = parseTopicSummaryLines(String(response?.text ?? ""), { maxChars: TOPIC_SUMMARY_LIMIT });
            if (parsed) {
              if (parsed.summary) windowSummaries.push(parsed.summary);
              if (parsed.keep !== null) windowKeeps.push(parsed.keep);
            }
          } catch (error) {
            analysis.failed += 1;
            ledger.push({
              subject: name,
              reason: `the summarization pass could not ride the member's assigned profile over this topic (${String(error?.message ?? error)}) — its landed summary stands`,
              class: "summarization-error",
            });
          }
        }
        if (windowSummaries.length) {
          try {
            const lastEntry = topicEntries[topicEntries.length - 1];
            await topics.setFields(topicRow.id, {
              summary: composeTopicSummary(windowSummaries),
              summarizedAt: this.now(),
              ...(lastEntry?.id ? { summarizedSeq: lastEntry.id } : {}),
            });
            summariesDerived += 1;
          } catch (error) {
            analysis.failed += 1;
            ledger.push({
              subject: name,
              reason: `the derived content summary could not be written to its topic record (${String(error?.message ?? error)}) — its landed summary stands`,
              class: "summarization-error",
            });
          }
        }
        // The curation verdict — the loop's own inference judgment, per
        // topic, composed across the windows (any window judging durable
        // material remembers the topic; no no-verdict window ever moves
        // the flag alone).
        const keep = composeTopicKeep(windowKeeps);
        if (curationReady && keep.verdict !== null) {
          topicsWithVerdicts += 1;
          try {
            await entity.engine.agentCurate({ action: keep.verdict ? "remember" : "set-down", topic: name });
            if (keep.verdict) topicsRemembered += 1;
          } catch (error) {
            // The manual-set guard's refusal IS the guard working (the
            // member's choice of record holds — a fresh landing carries
            // none, the law still carries verbatim); a curation error
            // trails its reason, never silence.
            ledger.push({
              subject: name,
              reason: `the keep-in-memory curation did not land on this topic (${String(error?.message ?? error)}) — the topic's flag of record stands`,
              class: "curation-refused",
            });
          }
        }
      }
      ledger.push({
        subject,
        reason: `${summariesDerived} topic ${summariesDerived === 1 ? "summary" : "summaries"} derived from the exchanges, ${topicsRemembered} ${topicsRemembered === 1 ? "topic rides" : "topics ride"} the member's keep-in-memory curation, ${windowsRun} windowed pass ${windowsRun === 1 ? "call" : "calls"} ran over the landed topics${topicsWithVerdicts ? `, ${topicsWithVerdicts} ${topicsWithVerdicts === 1 ? "topic carries" : "topics carry"} the summary pass's keep-in-memory verdict` : ""}`,
        class: "topic-memory-pass",
        disposition: "by-design",
        turns,
        summaries: summariesDerived,
        remembered: topicsRemembered,
        windows: windowsRun,
        verdicts: topicsWithVerdicts,
      });
      analysis.summariesDerived += summariesDerived;
      analysis.topicsRemembered += topicsRemembered;
      analysis.windowsRun += windowsRun;
    }
    return { ledger, analysis };
  }

  /**
   * PORCH-249 (ac-4): the conversion's migration-attributed audit row — the
   * resolved display names beside the ids (the identity plane's
   * member-name seam; an unreachable seam carries nulls, never a raw DID
   * rendered as a name).
   */
  async #resolveNames(memberId, agent) {
    let memberName = null;
    const resolver = this.agents?.identity?.memberNames;
    if (typeof resolver === "function") {
      try {
        const rows = await resolver([memberId]);
        const mine = Array.isArray(rows) ? rows.find((row) => row?.did === memberId) : null;
        if (typeof mine?.displayName === "string" && mine.displayName.trim()) memberName = mine.displayName.trim();
      } catch {
        memberName = null;
      }
    }
    return {
      memberName,
      agentName: typeof agent?.name === "string" && agent.name.trim() ? agent.name.trim() : null,
    };
  }

  /** The empty composition landing state of record (the counts' shape). */
  #emptyComposition(skillFlags = []) {
    return {
      personaDone: false,
      profileDone: false,
      skillsDone: false,
      personaKeys: [],
      personaRows: [],
      profileKeys: [],
      profileRows: [],
      skills: [],
      // PORCH-267: the memory→important-info and crons→jobs halves — the
      // landed rows (read-back and rollback inputs), the created job ids,
      // and the ledger rows the exclusions carry.
      importantInfo: [],
      importantInfoDone: false,
      jobs: [],
      jobIds: [],
      jobsDone: false,
      jobExclusions: [],
      cronFlags: [],
      inference: "not used",
      flags: [...(skillFlags ?? [])],
    };
  }

  /**
   * PORCH-249: the composition of the persona and skills conversions —
   * both halves ride the SAME landing write; the never-a-lossy-guess and
   * honest-zero laws ride as absent counts and plain flags. The state
   * object is owned by the caller (importOne) so a mid-conversion
   * failure still restores every half that landed.
   */
  async #convertComposition(shape, { actorDid, beforeImage, state, stores }) {
    const composed = state ?? this.#emptyComposition(shape.skillFlags);
    // The exclusions ride regardless of the conversion seams: the dream
    // machinery rulings are ledger facts, never conditional on the agent
    // entity or the engine's wiring.
    composed.jobExclusions = [...(shape.cronExclusions ?? [])];
    composed.cronFlags = [...(shape.cronFlags ?? [])];
    const agent = beforeImage?.agent ?? null;
    if (!agent) {
      composed.flags.push({
        file: "agent",
        reason: "this member has no agent entity of record yet — the persona material and skills have nowhere to convert; create the member's agent and retry the migration",
      });
      return composed;
    }
    await this.#convertSkills(shape, composed);
    await this.#convertAgentPersona(shape, composed);
    await this.#convertUserPersona(shape, composed);
    await this.#convertImportantInfo(shape, composed, stores);
    await this.#convertJobs(shape, composed);
    const names = await this.#resolveNames(shape.memberId, agent);
    await this.audit.record({
      type: "member-migration-composed",
      actorIdentityRef: actorDid ?? null,
      detail: {
        memberId: shape.memberId,
        agentId: agent._id,
        ...(names.memberName ? { memberName: names.memberName } : {}),
        ...(names.agentName ? { agentName: names.agentName } : {}),
        sourceRuntime: shape.sourceRuntime ?? null,
        origin: "migration",
        ...(composed.personaKeys.length ? { personaKeys: composed.personaKeys } : {}),
        ...(composed.profileKeys.length ? { profileKeys: composed.profileKeys } : {}),
        ...(composed.skills.length ? { skills: composed.skills } : {}),
        ...(composed.importantInfo.length ? { importantInfo: composed.importantInfo.map((row) => row.label) } : {}),
        ...(composed.importantInfoDone ? { importantInfoConverted: composed.importantInfo.length } : {}),
        ...(composed.jobs.length ? { jobs: composed.jobs.map((row) => row.title) } : {}),
        ...(composed.jobsDone ? { jobsConverted: composed.jobs.length } : {}),
        ...(composed.jobExclusions.length ? { cronExclusions: composed.jobExclusions.map((row) => ({ subject: row.subject, class: row.class })) } : {}),
        ...(composed.cronFlags.length ? { cronFlags: composed.cronFlags.map((row) => row.subject) } : {}),
        ...(composed.inference !== "not used" ? { inference: composed.inference } : {}),
        ...(composed.flags.length ? { flags: composed.flags } : {}),
      },
      outcome: "recorded",
    });
    return composed;
  }

  /**
   * PORCH-249: the conversion read-back of record — every converted key
   * and library record re-read against the entity of record; a mismatch
   * throws and the whole import rolls back (never half-landed).
   */
  async #compositionReadBack(memberId, composed, shape, stores) {
    if (this.agents && typeof this.agents.forMember === "function") {
      const agent = await this.agents.forMember(memberId);
      for (const row of composed.personaRows ?? []) {
        const landed = (Array.isArray(agent?.personalityKeys) ? agent.personalityKeys : []).find((pair) => String(pair?.key ?? "").toLowerCase() === row.key.toLowerCase());
        if (!landed || String(landed.value ?? "") !== row.value) {
          throw new Error(`the agent profile key “${row.key}” did not read back as written`);
        }
      }
      for (const row of composed.profileRows ?? []) {
        const landed = (Array.isArray(agent?.profileKeys) ? agent.profileKeys : []).find((pair) => String(pair?.key ?? "").toLowerCase() === row.key.toLowerCase());
        if (!landed || String(landed.value ?? "") !== row.value) {
          throw new Error(`the user profile key “${row.key}” did not read back as written`);
        }
      }
    }
    if (this.skills) {
      for (const skill of shape.skills ?? []) {
        const landed = await this.skills.load({ memberId, name: skill.name });
        if (!landed || landed.status !== "active" || landed.description !== skill.description || landed.whenToUse !== skill.whenToUse || landed.instructions !== skill.instructions) {
          throw new Error(`the converted skill “${skill.name}” did not read back as an active library record`);
        }
      }
    }
    // PORCH-267: the conversion halves' read-back of record — every
    // important-info fact re-read verbatim through the facts store; every
    // landed job re-read through the engine's own owner-scoped read
    // (title, instructions, and the engine-resolved schedule). A mismatch
    // throws and the whole import rolls back (never half-landed).
    if (stores?.facts) {
      for (const row of composed.importantInfo ?? []) {
        const landed = await stores.facts.get(`fact:${row.label}`);
        if (!landed || landed.value !== row.value || landed.key !== row.label) {
          throw new Error(`the converted important-info entry “${row.label}” did not read back as written`);
        }
      }
    }
    if (this.jobs && typeof this.jobs.getJob === "function") {
      for (const job of composed.jobs ?? []) {
        const read = await this.jobs.getJob({ actorDid: memberId, jobId: job.jobId });
        const landed = read?.job ?? read;
        if (!landed || landed.ownerId !== memberId || landed.title !== job.title || landed.instructions !== job.instructions) {
          throw new Error(`the converted job “${job.title}” did not read back as written`);
        }
      }
    }
  }

  /**
   * PORCH-249: the conversion halves' rollback — the entity's KVP arrays
   * restore verbatim from the before-images (the profile write path's own
   * compensating restore), created skills soft-retire and updated skills
   * restore their prior values (the library's nothing-deletes law: the
   * record stays as the audit trail). A rollback half that fails names
   * itself on the failure row, never silently.
   */
  async #rollbackComposition(memberId, before, composition) {
    const rolled = { personalityKeys: false, profileKeys: false, skills: [] };
    // PORCH-267: the conversion's job half — created jobs remove through
    // the engine's OWN owner-scoped path (each removal lands the engine's
    // audited row in its family), so a failed import never leaves a
    // scheduled job behind.
    if (composition?.jobs?.length && this.jobs && typeof this.jobs.removeJob === "function") {
      rolled.jobs = [];
      for (const job of composition.jobs) {
        try {
          await this.jobs.removeJob({ actorDid: memberId, jobId: job.jobId });
          rolled.jobs.push(job.title);
        } catch (error) {
          rolled.jobs.push({ title: job.title, reason: `the job rollback failed: ${String(error?.message ?? error)}` });
        }
      }
    }
    if (this.agents && typeof this.agents.restoreProfileSnapshot === "function" && before.agent) {
      try {
        if (composition?.personaDone || composition?.profileDone) {
          await this.agents.restoreProfileSnapshot({
            memberId,
            ...(composition.personaDone ? { personalityKeys: before.agent.personalityKeys } : {}),
            ...(composition.profileDone ? { profileKeys: before.agent.profileKeys } : {}),
          });
        }
        if (composition?.personaDone) rolled.personalityKeys = true;
        if (composition?.profileDone) rolled.profileKeys = true;
      } catch (error) {
        rolled.error = `the profile snapshot restore failed: ${String(error?.message ?? error)}`;
      }
    }
    if (composition?.skills.length && this.skills) {
      for (const name of composition.skills) {
        try {
          const prior = before.skills.get(name) ?? null;
          if (prior) {
            await this.skills.update({
              memberId,
              name,
              description: prior.description,
              whenToUse: prior.whenToUse,
              instructions: prior.instructions,
            });
            if (prior.status === "retired") await this.skills.retire({ memberId, name });
          } else {
            await this.skills.retire({ memberId, name });
          }
          rolled.skills.push(name);
        } catch (error) {
          rolled.skills.push({ name, reason: `the skill rollback failed: ${String(error?.message ?? error)}` });
        }
      }
    }
    return rolled;
  }
}

function publicRow(row) {
  return { memberId: row.memberId, exportId: row.exportId, source: row.source, sourceRuntime: row.sourceRuntime ?? row.source ?? null, state: row.state, counts: row.counts, ...(Array.isArray(row.flags) && row.flags.length ? { flags: row.flags } : {}), at: row.at };
}

function defaultNow() {
  return new Date().toISOString();
}
