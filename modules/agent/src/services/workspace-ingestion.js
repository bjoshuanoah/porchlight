import AdmZip from "adm-zip";

import { isMachineryTitle, isMachineryVocabulary } from "@porchlight/shared/title-hygiene";

import { composeJobsFromWorkspace, composeSkillsFromWorkspace, composeImportantInfoFromWorkspace, plainDateOf } from "./migration-composition.js";
import { migrationAdmittedFormat } from "./workspace-parse.js";

const RUNTIMES = ["nanobot", "hermes", "openclaw"];
const ROLE_MAP = new Map([
  ["human", "user"],
  ["user", "user"],
  ["assistant", "agent"],
  ["agent", "agent"],
  ["model", "agent"],
  ["tool", "tool"],
  ["function", "tool"],
]);

function textOf(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join("\n");
  if (value && typeof value === "object") return textOf(value.text ?? value.content ?? value.value ?? value.output ?? "");
  return "";
}

function safeId(value, fallback) {
  const clean = String(value ?? "").trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean || fallback;
}

function iso(value, fallback) {
  const date = new Date(value ?? fallback);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function runtimeFromValue(value) {
  if (!value || typeof value !== "object") return null;
  const candidate = String(value.runtime ?? value.runtimeName ?? value.sourceRuntime ?? value.engine ?? "").toLowerCase();
  return RUNTIMES.find((runtime) => candidate.includes(runtime)) ?? null;
}
function normalizeZipLayout(entries) {
  const names = entries.map((entry) => entry.name.replaceAll("\\", "/").replace(/^\/+/, ""));
  const roots = names.map((name) => name.split("/")[0]).filter(Boolean);
  const root = roots.length > 0 && roots.every((candidate) => candidate === roots[0]) && names.every((name) => name.includes("/")) ? roots[0] : null;
  if (!root) return { entries: entries.map((entry, index) => ({ ...entry, name: names[index] })), layoutRoot: null };
  const prefix = `${root}/`;
  return {
    entries: entries.map((entry, index) => ({ ...entry, name: names[index].startsWith(prefix) ? names[index].slice(prefix.length) : names[index] })),
    layoutRoot: root,
  };
}

/**
 * PORCH-258 (the migration view's rejection diagnostic): the nanobot-class
 * layout detector's own marker patterns, named for the view's family
 * rendering — the checklist records each one's evaluation against the
 * owner's own zip (found paths ride verbatim, absent ride the evaluated
 * pattern's path).
 */
const NANOBOT_MARKER_PATTERNS = [
  { label: "SOUL.md — the agent's persona", pattern: /(?:^|\/)soul\.md$/ },
  { label: "USER.md — notes about the person", pattern: /(?:^|\/)user\.md$/ },
  { label: "memory/history.jsonl — the memory journal", pattern: /(?:^|\/)memory\/history\.jsonl$/ },
  { label: "a session journal under sessions/", pattern: /(?:^|\/)sessions\/[^/]+\/[^/]+\.jsonl$/ },
];

/**
 * PORCH-258: the runtime-detection evidence of record — every detector's
 * evaluation (found or absent) as a per-runtime marker checklist. The
 * shape of the migration row's detail record: {runtime, markers:
 * [{name, path, found}]} per detector. Recorded at rejection only.
 * @returns {Array<{ runtime: string, markers: Array<{ name: string, path: ?string, found: boolean }> }>}
 */
export function detectionEvidence(rawFiles, parsed = [], layoutRoot = null) {
  const paths = rawFiles.map(({ name }) => ({ raw: name, lower: String(name).toLowerCase().replaceAll("\\", "/") }));
  return RUNTIMES.map((runtime) => {
    const markers = [];
    // The folder-name detector: a single root folder named for the runtime.
    markers.push({
      name: `a workspace folder named ${runtime}`,
      path: layoutRoot ?? "(zip root)",
      found: Boolean(layoutRoot && String(layoutRoot).toLowerCase().includes(runtime)),
    });
    // The path-segment detector: the runtime's name woven into file paths
    // (a folder segment, an <runtime>-workspace / <runtime>_workspace name).
    const woven = paths.find(({ lower, raw: _raw }) => lower.split("/").includes(runtime) || lower.includes(`${runtime}-workspace`) || lower.includes(`${runtime}_workspace`));
    markers.push({
      name: "the runtime's name inside a file path",
      path: woven ? woven.raw : null,
      found: Boolean(woven),
    });
    // The named-in-record detector: one of the workspace's records naming
    // the runtime in its own fields.
    let namedIn = null;
    for (const { value, name } of parsed) {
      const candidate = String(value?.runtime ?? value?.runtimeName ?? value?.sourceRuntime ?? value?.engine ?? "").toLowerCase();
      if (candidate.includes(runtime)) { namedIn = name; break; }
    }
    markers.push({
      name: "a settings record naming the runtime",
      path: namedIn ?? null,
      found: Boolean(namedIn),
    });
    // The nanobot-class layout detector: the four layout markers of record,
    // evaluated individually (the Pepper exemplar: the zip carried them and
    // the detection of the day read nothing of them — the checklist proves
    // what detection actually examined, in one diagnostic read).
    if (runtime === "nanobot") {
      for (const { label, pattern } of NANOBOT_MARKER_PATTERNS) {
        const hit = paths.find(({ lower }) => pattern.test(lower));
        markers.push({ name: label, path: hit ? hit.raw : null, found: Boolean(hit) });
      }
    }
    return { runtime, markers };
  });
}

function detectRuntime(files, parsed, layoutRoot = null) {
  const rootRuntime = runtimeFromValue({ runtime: layoutRoot });
  if (rootRuntime) return rootRuntime;
  const names = files.map(({ name }) => name.toLowerCase().replaceAll("\\", "/"));
  const hasNanobotMarkers = names.some((name) => /(?:^|\/)soul\.md$/i.test(name))
    && names.some((name) => /(?:^|\/)user\.md$/i.test(name))
    && names.some((name) => /(?:^|\/)memory\/history\.jsonl$/i.test(name))
    && names.some((name) => /(?:^|\/)sessions\/[^/]+\/[^/]+\.jsonl$/i.test(name));
  if (hasNanobotMarkers) return "nanobot";
  for (const runtime of RUNTIMES) {
    if (names.some((name) => name.split(/[\\/]/).includes(runtime) || name.includes(`${runtime}-workspace`) || name.includes(`${runtime}_workspace`))) return runtime;
  }
  for (const value of parsed) {
    const runtime = runtimeFromValue(value.value);
    if (runtime) return runtime;
  }
  throw new Error(`The workspace structure could not be attributed to nanobot, hermes, or openclaw (the hub examined the zip's layout under ${layoutRoot ? `"${layoutRoot}/"` : "the zip root"}, files including ${names.filter(Boolean).slice(0, 3).join(", ") || "none"}). Nothing was imported; choose a known runtime workspace and retry.`);
}

function roleOf(message) {
  const role = String(message?.role ?? message?.author?.role ?? message?.sender?.role ?? message?.type ?? "").toLowerCase();
  return ROLE_MAP.get(role) ?? null;
}

function normalizeEntry(message, sessionId, index, fallbackTopic = "general") {
  const role = roleOf(message);
  const text = textOf(message?.text ?? message?.content ?? message?.message ?? message?.body ?? message?.output);
  if (!role || !text) return null;
  const topic = String(message.topic ?? message.topicName ?? message.thread ?? fallbackTopic).trim() || fallbackTopic;
  const at = iso(message.at ?? message.timestamp ?? message.createdAt ?? message.time, new Date(0).toISOString());
  return {
    role,
    text,
    topic,
    at,
    session: sessionId,
    ...(role === "tool" ? { tool: String(message.tool ?? message.name ?? "tool") } : {}),
    _index: index,
  };
}

/** The raw message's conversational text, extracted exactly the way normalizeEntry does. */
function messageTextOf(message) {
  return textOf(message?.text ?? message?.content ?? message?.message ?? message?.body ?? message?.output);
}

// ── PORCH-263 (the landed-history composition, Brian, Dec 18): the
// source-runtime machinery classes of record. The exclusion is a clean
// SUBTRACTION at the ingestion head — ahead of session mapping, conversation
// naming, and the topic/drift analysis — never an adoption: the source
// runtime's consolidation machinery never becomes hub machinery, and the
// migration never performs its own work through member-visible
// conversations (the hub's own memory model runs post-landing). Classes:
//   consolidation-prompt — the source consolidator's operating prompt (the
//     "you are a memory consolidation engine" class)
//   consolidation-output — the consolidator's own output turns, detected
//     STRUCTURALLY as the agent turn(s) an operating prompt closes with
//     (inside the machinery exchange, until the next member turn)
//   tool-meta            — tool-internal meta turns inside a machinery
//     exchange
//   meta                 — system/meta scaffolding: a role outside the
//     three landable roles, or an empty-voiced scaffolding line
// [Assumed, per TS 3]: the content pattern classes confirm at build against
// the real workspace shapes (the Dec 18 nanobot history carrying the
// consolidation-prompt class; Pepper).
export const MACHINERY_CLASSES = ["consolidation-prompt", "consolidation-output", "tool-meta", "meta"];

const CONSOLIDATION_PROMPT_PATTERNS = [
  /\bmemory\s+consolidation\s+engine\b/i,
  /\byou\s+are\s+(?:a|an|the)\b[^\n]{0,200}\bconsolidat(?:e|ion|ing|es|ed)\b/i,
  /\bconsolidat(?:e|ion|ing)\s+(?:your|the)\s+memor(?:y|ies)\b/i,
  // PORCH-276 (the Pepper exemplar of record, Brian's Dec 18 exhibit): the
  // live workspace's machinery prompt class — "YOU ARE RUNNING DREAM.
  // CONSOLIDATE THE CONVERSATION HISTORY BELOW INTO CONCISE," — and its
  // "you're running dream consolidation" message family. None of the
  // original patterns matched the exhibit verbatim; the class carries.
  /\byou\s+are\b[^\n]{0,40}\brunning\s+(?:a\s+)?dream\b/i,
  /\byou(?:'|’)re\b[^\n]{0,40}\brunning\s+(?:a\s+)?dream\b/i,
  /\brunning\s+dream\s+consolidation\b/i,
  /\bconsolidat(?:e|ion|ing)\s+the\s+conversation\s+history\b/i,
];

/** The setup-definition class ("you're a _ agent that does etc…", Brian, Dec 18): the old agent's own setup talk about the agent itself, not the member's history. */
const SETUP_DEFINITION_PATTERNS = [
  /\byou\s+are\s+(?:a|an|the|my)\b[^\n]{0,120}\bagent\b/i,
  /\byou(?:'|’)re\s+(?:a|an|the|my)\b[^\n]{0,120}\bagent\b/i,
];

/**
 * The ruling's own short-conversation boundary for the setup class
 * ("don't migrate 'you're a _ agent that does etc' if it's a SHORT
 * conversation"): a session of at most this many landable exchanges whose
 * content (or whose source label) carries the setup class is machinery,
 * not history. [Assumed: the boundary confirms at build against the real
 * workspace shapes.]
 */
const SHORT_SETUP_BOUNDARY = 4;

/**
 * One session's machinery classification (PORCH-263). Returns the class of
 * each message (null when the message is member-authored history that
 * lands) plus per-class counts. The consolidation exchange walks
 * structurally: a member-role consolidation operating prompt opens it, the
 * agent turn(s) and tool turns inside it are the consolidator's own
 * plumbing, and the next member turn closes it.
 * @param {Array<object>} messages raw source messages of one session
 * @returns {{ classes: (string|null)[], counts: Record<string, number> }}
 */
function classifySessionMessages(messages) {
  const classes = new Array(messages.length).fill(null);
  const counts = Object.fromEntries(MACHINERY_CLASSES.map((name) => [name, 0]));
  let inConsolidation = false;
  for (const [index, message] of messages.entries()) {
    const role = roleOf(message);
    const text = messageTextOf(message);
    if (role === "user" && CONSOLIDATION_PROMPT_PATTERNS.some((pattern) => pattern.test(text))) {
      classes[index] = "consolidation-prompt";
      inConsolidation = true;
      continue;
    }
    if (!role || !text.trim()) {
      // System/meta scaffolding: roles outside the landable set, and
      // empty-voiced scaffold lines (previously dropped uncounted).
      classes[index] = "meta";
      continue;
    }
    if (role === "user") {
      inConsolidation = false;
      continue;
    }
    if (inConsolidation) {
      classes[index] = role === "tool" ? "tool-meta" : "consolidation-output";
      continue;
    }
  }
  for (const index of classes.keys()) if (classes[index]) counts[classes[index]] += 1;
  return { classes, counts };
}

/** Whether a landable message carries the setup-definition class. */
function isSetupDefinition(message) {
  const text = messageTextOf(message);
  return SETUP_DEFINITION_PATTERNS.some((pattern) => pattern.test(text));
}

/** @returns {string | null} one bounded, single-line excerpt of an entry (the conversation-name bound of record). */
function excerptLabel(text) {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > 60 ? `${line.slice(0, 57)}…` : line;
}

/** The source label placeholder class ("new conversation", Brian's live exemplar — never a name). */
const PLACEHOLDER_LABEL = /^\s*(?:a\s+)?(?:new|untitled|unnamed)\s*(?:conversation|chat|thread|session)?\s*$/i;

/**
 * PORCH-276: the derived/candidate topic-name screen of record — the
 * consolidation-prompt class (this module's own patterns) beside the
 * shared machinery-vocabulary class. Machinery text never names, titles,
 * or summaries a landed topic. (Placeholder labels screen at the caller.)
 * @param {string | null | undefined} text
 * @returns {boolean}
 */
export function isMachineryTopicName(text) {
	const candidate = String(text ?? "");
	return CONSOLIDATION_PROMPT_PATTERNS.some((pattern) => pattern.test(candidate)) || isMachineryVocabulary(candidate);
}

/**
 * The content-derived conversation name of record (PORCH-263 ac: every
 * landed conversation carries a name derived from its content). The
 * member's own words name it first, then the agent's; a machinery-titled
 * or placeholder candidate never names a conversation (the title-hygiene
 * laws of record); a genuine source label (e.g. a title the old runtime
 * actually derived from content) stands.
 * @param {Array<{role: string, text: string}>} entries the session's kept, normalized entries
 * @param {string | null} sourceLabel the source session's own label, verbatim
 * @returns {string | null}
 */
function conversationName(entries, sourceLabel) {
  const real = typeof sourceLabel === "string" && sourceLabel.trim()
    && !PLACEHOLDER_LABEL.test(sourceLabel) && !isMachineryTitle(sourceLabel)
    ? sourceLabel.trim() : null;
  if (real) return real;
  for (const role of ["user", "agent"]) {
    for (const entry of entries.filter((candidate) => candidate.role === role)) {
      const label = excerptLabel(entry.text);
      if (label && !isMachineryTitle(label)) return label;
    }
  }
  // Last resort inside a landed conversation: the exchange always names
  // itself by its own words; the screen only ever refuses machinery
  // vocabulary, and a landed session carries member-authored content (pure
  // artifact sessions already skipped), so the raw excerpt stands.
  for (const role of ["user", "agent"]) {
    for (const entry of entries.filter((candidate) => candidate.role === role)) {
      const label = excerptLabel(entry.text);
      if (label) return label;
    }
  }
  return null;
}

/**
 * The flagged ledger's subject of record for one source session: the
 * source's own label when it names content, else the session's own source
 * id (the owner's own zip naming — the member-privacy class law).
 * @param {{ id: string, label: string | null }} src
 * @returns {string}
 */
function sessionLabelOf(src) {
  const label = typeof src.label === "string" && src.label.trim() && !PLACEHOLDER_LABEL.test(src.label) ? src.label.trim() : null;
  if (label) return label;
  const tail = String(src.id ?? "").split("/").filter(Boolean).pop();
  return tail || "an unnamed conversation";
}

function messageArray(value) {
  if (!value || typeof value !== "object") return [];
  for (const key of ["messages", "entries", "history", "turns", "conversation"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  return [];
}

function sourceSessions(parsed) {
  const found = [];
  for (const { value, name } of parsed) {
    const collections = [];
    if (Array.isArray(value?.sessions)) collections.push(...value.sessions);
    else if (value?.sessions && typeof value.sessions === "object") collections.push(...Object.entries(value.sessions).map(([id, session]) => ({ id, ...session })));
    if (Array.isArray(value?.conversations)) collections.push(...value.conversations);
    if (messageArray(value).length) collections.push({ id: name, label: value.title ?? value.name, messages: messageArray(value) });
    for (const session of collections) {
      if (!session || typeof session !== "object") continue;
      const messages = messageArray(session);
      if (!messages.length) continue;
      found.push({
        id: safeId(session.id ?? session.sessionId ?? session.name ?? session.title ?? name, `source-${found.length + 1}`),
        label: session.label ?? session.title ?? session.name ?? null,
        messages,
      });
    }
  }
  if (found.length) return found;

  // Nanobot stores one conversation per JSONL file under
  // sessions/<workspace-id>/<session>.jsonl. The metadata line is not a
  // message; every subsequent role-bearing line is the source entry.
  const files = new Map();
  for (const { value, name } of parsed) {
    const normalizedName = name.replaceAll("\\", "/");
    if (!/(?:^|\/)sessions\/[^/]+\/[^/]+\.jsonl$/i.test(normalizedName) || !roleOf(value)) continue;
    const current = files.get(normalizedName) ?? {
      id: safeId(normalizedName.replace(/\.jsonl$/i, ""), `source-${files.size + 1}`),
      label: null,
      messages: [],
    };
    current.messages.push(value);
    files.set(normalizedName, current);
  }
  if (files.size) return [...files.values()];

  const messages = parsed.flatMap(({ value }) => messageArray(value));
  return messages.length ? [{ id: "source-main", label: null, messages }] : [];
}
function soulOf(files) {
  const file = files.find(({ name }) => /(?:^|\/)soul\.md$/i.test(name.replaceAll("\\", "/")));
  if (!file) return null;
  const lines = String(file.text ?? "").split(/\r?\n/);
  const identityLine = lines.find((line) => {
    const text = line.trim();
    return text && !/^#+\s/.test(text) && !/^[-*]\s+/.test(text);
  });
  const identity = identityLine?.trim().replace(/^I am\s+/i, "").trim();
  if (!identity) return null;
  const law = lines
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, "").trim())
    .filter(Boolean);
  return { identity, ...(law.length ? { law } : {}) };
}
function configOf(parsed, files = []) {
  const result = {};
  for (const { value } of parsed) {
    const candidate = value?.config ?? value?.settings ?? value;
    if (!candidate || typeof candidate !== "object") continue;
    const soul = candidate.soul ?? candidate.persona ?? candidate.personality;
    const keyset = candidate.keyset ?? candidate.secrets ?? candidate.credentials;
    if (result.soul === undefined && soul !== undefined && soul !== null) result.soul = soul;
    if (result.keyset === undefined && keyset !== undefined && keyset !== null) result.keyset = keyset;
  }
  const authoredSoul = soulOf(files);
  if (authoredSoul) result.soul = authoredSoul;
  return result;
}

/**
 * PORCH-276: the topic-name hygiene of record over one session's kept
 * entries — a machinery-named or placeholder-named topic group lands
 * under a name derived from the group's own member content (the same
 * role order the conversation naming uses), never under the machinery
 * text; the group's own date names it only when every text candidate
 * screens out. Same-artifact name collisions suffix, never merge.
 * @param {Array<{role: string, text: string, topic: string, at: string}>} entries
 * @returns {void} the entries' topic names are rewritten in place
 */
function screenTopicNames(entries) {
	const raws = [...new Set(entries.map((entry) => entry.topic))];
	const replacements = new Map();
	const used = new Set();
	for (const raw of raws) {
		if (typeof raw !== "string" || !raw.trim() || (!PLACEHOLDER_LABEL.test(raw) && !isMachineryTopicName(raw))) {
			used.add(raw.toLowerCase());
			continue;
		}
		const group = entries.filter((entry) => entry.topic === raw);
		let name = null;
		for (const role of ["user", "agent"]) {
			for (const entry of group.filter((candidate) => candidate.role === role)) {
				const label = excerptLabel(entry.text);
				if (label && !PLACEHOLDER_LABEL.test(label) && !isMachineryTopicName(label)) {
					name = label;
					break;
				}
			}
			if (name) break;
		}
		if (!name) name = plainDateOf(group[0]?.at) ?? raw;
		let final = name;
		for (let n = 2; used.has(final.toLowerCase()); n += 1) final = `${name} (${n})`;
		used.add(final.toLowerCase());
		replacements.set(raw, final);
	}
	for (const entry of entries) {
		const replacement = replacements.get(entry.topic);
		if (replacement) entry.topic = replacement;
	}
}

function topicRows(entries) {
  const rows = new Map();
  const previousTopicBySession = new Map();
  for (const entry of entries) {
    const current = rows.get(entry.topic) ?? { name: entry.topic, createdAt: entry.at, entries: [], driftBoundaries: 0 };
    if (previousTopicBySession.has(entry.session) && previousTopicBySession.get(entry.session) !== entry.topic) current.driftBoundaries += 1;
    previousTopicBySession.set(entry.session, entry.topic);
    current.entries.push(entry);
    if (entry.at < current.createdAt) current.createdAt = entry.at;
    rows.set(entry.topic, current);
  }
  const titleFor = (group) => {
    const first = group.entries.find((entry) => entry.role === "user") ?? group.entries[0];
    return String(first?.text ?? group.name).replace(/\s+/g, " ").trim().slice(0, 80) || group.name;
  };
  return [...rows.values()].map((group) => ({
    name: group.name,
    createdAt: group.createdAt,
    title: titleFor(group),
    summary: group.entries.map((entry) => entry.text).join(" ").replace(/\s+/g, " ").trim().slice(0, 300),
    ...(group.driftBoundaries ? { driftBoundaries: group.driftBoundaries } : {}),
  }));
}

/**
 * PORCH-199 (pair 9): the user-description material of record a workspace
 * may carry — the source runtime's user.md document and its equivalent
 * persona-of-the-user material. Candidate zip entries: the user.md
 * document family (the nanobot-class layout's own name for this document;
 * basename `user.md` or an explicit user-description variant). JSON
 * persona-of-the-user material rides the parsed documents' `user` /
 * `personaOfUser` objects (the string `about`-family fields).
 * Unattributable material blocks nothing: it simply does not land.
 */
const PERSONA_USER_FIELDS = ["user", "personaOfUser", "about_user", "aboutUser"];
const USER_ABOUT_FIELDS = ["about", "bio", "description", "summary", "persona", "notes", "text", "content"];
/** The user.md document family's own basename (the nanobot-class layout's name for the document, plus the explicit description variants). */
const USER_MD_BASENAME = /^user(?:[-_. ]?desc(?:ription)?)?\.md$/i;

/**
 * The user-description text a workspace carries, if any (one document per
 * member — the first attributable material in deterministic zip order wins;
 * whitespace-trimmed, bounded later by the seeding path).
 * @returns {{ text: string, origin: string, at?: string } | null}
 */
export function userDescriptionOf(files, parsed = []) {
	for (const file of files) {
		const base = file.name.split(/[\\/]/).pop() ?? "";
		if (/\.md$/i.test(base) && USER_MD_BASENAME.test(base)) {
			const text = textOf(file.text).trim();
			if (text) return { text, origin: file.name };
		}
	}
	for (const { value, name } of parsed) {
		for (const holder of PERSONA_USER_FIELDS) {
			const block = value?.[holder];
			if (!block || typeof block !== "object" || Array.isArray(block)) continue;
			for (const field of USER_ABOUT_FIELDS) {
				const text = textOf(block[field]).trim();
				if (text) return { text, origin: `${name}#${holder}.${field}` };
			}
		}
	}
	return null;
}

// ── PORCH-265 (the landing scope, Brian, Dec 18, 2026: "everything from
// the file is being injected into workspace including .ds store, sessions,
// triggers, .git, llm_usage. all the .files shouldn't be moved. only move
// supported media types. this isn't a back-up"): the workspace arm's
// DETERMINISTIC admission filter — layer 1 of the two-layer machinery
// filter, applied recursively to every path candidate BEFORE any write.
// Exclusion classes of record: their counts ride the migration row's
// detail by class (never silent — the honest zero rides); per-file ledger
// rows are layer 2's (the inference pass's) shape.
export const FILE_EXCLUSION_CLASSES = Object.freeze({
  dot: "dot-file or dot-directory (.git with any committed hooks, .DS_Store, hidden editor/OS state)",
  runtime: "the source runtime's own machinery paths (sessions, triggers, config, llm_usage-class ledgers)",
  conversion: "skills, memory, persona, and credential material — they convert through their ruled seams, never land as files",
  format: "not a supported media, document, or agent-authored plain-text/script format",
});

/**
 * PORCH-297 (the archive tolerance): the per-file curator reasons of
 * record. The class counts stay the honest accounting of the row's
 * detail; every excluded file additionally rides the flagged-item ledger
 * AS ITSELF — its own owner-zipped path beside its plain-language reason —
 * so a skip is a legible curation verdict, never a silent count.
 */
const FILE_SKIP_REASONS = Object.freeze({
  dot: "an OS or hidden working file (a dot-file or dot-directory) — not agent material, so it was left out",
  runtime: "the source runtime's own machinery path (its config, operating ledgers, and run state), not member material, so it was left out",
  conversion: "profile, skill, memory, persona, or credential material — it converts through the migration's own seams, so it did not land as a loose file",
  format: "a file type this import does not carry — not agent material the landing needs, so it was left out",
});

/** Every path segment that is a dot-file or dot-directory is excluded, at any nesting depth. */
const DOT_SEGMENT = /^\./;
/**
 * The per-runtime machinery deny list, the same names across the three
 * source runtimes of record: the sessions, triggers, and config home of
 * every runtime (directory names, at any depth), and the llm_usage-class
 * ledger both by directory and by file basename. [Assumed, confirmed at
 * build against the real workspace shapes: the Dec 18 nanobot workspace
 * (Pepper) — sessions/, triggers/, config files, llm_usage ledgers.]
 */
const RUNTIME_MACHINERY_SEGMENTS = new Set([
  "sessions", "session", "triggers", "trigger", "config", "configs",
  "llm_usage", "llm-usage", "llmusage",
]);
const RUNTIME_MACHINERY_BASENAME = /^(?:llm[-_. ]?usage)(?:[-_. ].*)?$/i;
/** The memory-material home (the MEMORY.md class and per-runtime equivalents). */
const MEMORY_SEGMENT = /^(?:memory|memories)$/;
const MEMORY_BASENAME = /^(?:memory|memories)(?:[-_.].*)?\.(?:md|markdown|txt)$/i;
/** Persona files: the soul document, the user.md family, persona/personality documents. */
const PERSONA_BASENAMES = [/^soul\.md$/i, /^persona(?:[-_.].*)?\.md$/i, /^personality(?:[-_.].*)?\.md$/i];
/** The skills detector's own candidates (mirroring composeSkillsFromWorkspace — never a second rule). */
const SKILLS_DIR_CHILD = /(?:^|\/)skills\/[^/]+$/i;
const SKILL_NAMED = /^skills?(?:[-_ ].+)?\.(?:md|markdown|txt)$/i;
/** Credential/keyset-adjacent material: the shipped keyset path only. */
const CREDENTIAL_BASENAME = /^(?:keysets?|secrets?|credentials?)(?:[-_. ].*)?$/i;

/**
 * Layer 1 of the two-layer machinery filter: the deterministic admission
 * verdict for one candidate path. Name, path, and extension truth — no
 * content, no judgment call. The JSON/JSONL conversation-record diversion
 * happens before this filter (those files parse into the landed history,
 * never into the workspace arm's candidates).
 * @returns {{ class: string } | null} the exclusion class, or null when the path is admitted
 */
export function workspaceAdmissionDenial(path) {
  const norm = String(path ?? "").replaceAll("\\", "/");
  if (!norm || norm.endsWith("/")) return null;
  const segments = norm.split("/").filter(Boolean);
  const base = segments[segments.length - 1];
  // Dot-files and dot-directories: excluded at ANY depth (.git with any
  // committed hooks, .DS_Store, hidden editor/runtime state).
  if (segments.some((segment) => DOT_SEGMENT.test(segment))) return { class: "dot" };
  // The source runtime's own machinery paths: never land as files.
  if (segments.some((segment) => RUNTIME_MACHINERY_SEGMENTS.has(segment.toLowerCase())) || RUNTIME_MACHINERY_BASENAME.test(base)) {
    return { class: "runtime" };
  }
  // Conversion-only classes: skills (PORCH-249's library), memory and
  // persona material (the profile mapping composition), credentials (the
  // shipped keyset path). They never land as workspace files even where
  // their names would pass the format filter.
  if (SKILLS_DIR_CHILD.test(norm) || SKILL_NAMED.test(base)) return { class: "conversion" };
  if (segments.some((segment) => MEMORY_SEGMENT.test(segment)) || MEMORY_BASENAME.test(base)) return { class: "conversion" };
  if (PERSONA_BASENAMES.some((pattern) => pattern.test(base)) || USER_MD_BASENAME.test(base)) return { class: "conversion" };
  if (CREDENTIAL_BASENAME.test(base) || CREDENTIAL_BASENAME.test(base.replace(/\.[^.]+$/, ""))) return { class: "conversion" };
  // Format admission rides the platform's existing intake format family
  // (shared with intake, never invented twice); the agent-authored
  // plain-text/script artifacts land beside them.
  if (!migrationAdmittedFormat(base)) return { class: "format" };
  return null;
}

/**
 * Parse one owner-provided workspace zip into the artifact consumed by the
 * existing migration landing path. The zip bytes are not returned or stored.
 */
export function ingestWorkspaceZip(input, { memberId } = {}) {
  if (!memberId || !/^(?:did:[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*|[A-Za-z0-9_-]+)$/.test(memberId)) {
    throw new Error("The migration target member is invalid; the workspace was not retained or imported.");
  }
  let bytes;
  try {
    bytes = Buffer.isBuffer(input) ? input : Buffer.from(input instanceof Uint8Array ? input : String(input ?? ""), typeof input === "string" ? "base64" : undefined);
    if (!bytes.length) throw new Error("the uploaded workspace zip is empty");
  } catch (error) {
    throw new Error(`The workspace upload could not be read: ${error.message}`);
  }
  let zip;
  try {
    zip = new AdmZip(bytes);
  } catch (error) {
    throw new Error(`The workspace upload is not a readable zip: ${error.message}`);
  }
  const rawZipEntries = zip.getEntries()
    .filter((entry) => !entry.isDirectory)
    .map((entry) => ({ name: entry.entryName, text: entry.getData().toString("utf8"), bytes: entry.getData(), at: entry.header?.time ?? null }));
  if (!rawZipEntries.length) throw new Error("The workspace zip contains no files; nothing was imported.");
  // Normalize the two owner-produced layouts before runtime detection:
  // either the workspace folder itself or its contents may be at zip root.
  const { entries: zipEntries, layoutRoot } = normalizeZipLayout(rawZipEntries);
  const rawFiles = rawZipEntries.map(({ bytes: _bytes, at: _at, ...rest }) => rest);
  const files = zipEntries.map(({ bytes: _bytes, at: _at, ...rest }) => rest);
  // PORCH-190 (the zip's runtime records): the JSON/JSONL conversation
  // record parses into the landed history — never a workspace-file
  // candidate, so it leaves BEFORE the admission filter.
  // PORCH-265: the workspace arm's deterministic admission filter (layer
  // 1 of the two-layer machinery filter) — only admitted file material is
  // a landing candidate, and every exclusion class counts on the artifact
  // (the migration row's detail ledger, honest zeros included, never
  // silent). Layer 2 (the machinery-classification inference pass) runs
  // at the landing, before any write (PORCH-265 ac-3/ac-4).
  const fileMaterial = [];
  const fileExclusions = Object.fromEntries(Object.keys(FILE_EXCLUSION_CLASSES).map((className) => [className, 0]));
  // PORCH-297 (the archive tolerance): every excluded file rides the
  // flagged-item ledger itself — its own owner-zipped path beside its
  // plain-language curator reason (the class counts above stay the row's
  // honest accounting). A skip is a legible curation verdict, never a
  // silent number and never import-fatal.
  const fileSkipFlags = [];
  for (const entry of zipEntries) {
    if (/\.(json|jsonl|ndjson)$/i.test(entry.name)) continue;
    const denial = workspaceAdmissionDenial(entry.name);
    if (denial) {
      fileExclusions[denial.class] += 1;
      fileSkipFlags.push({ subject: entry.name, reason: FILE_SKIP_REASONS[denial.class] });
      continue;
    }
    fileMaterial.push({
      path: entry.name,
      bytes: entry.bytes,
      ...(entry.at ? { at: entry.at.toISOString() } : {}),
    });
  }
  if (!files.length) throw new Error("The workspace zip contains no files; nothing was imported.");
  // PORCH-297 (the archive tolerance, the JSON-class rule): an unreadable
  // record is a skip-and-flag, never an import refusal. A whole-file JSON
  // record that cannot be read flags with its plain reason; inside a
  // JSONL-class file the parseable lines land in member-authored order
  // and each bad line flags individually; a file whose lines all fail
  // flags whole. Every row is a recorded refusal to read — never an
  // invented reading (nothing parses out of unreadable content).
  const parsed = [];
  const parseFlags = [];
  for (const file of zipEntries) {
    if (!/\.(json|jsonl|ndjson)$/i.test(file.name)) continue;
    if (/\.(jsonl|ndjson)$/i.test(file.name)) {
      const lines = file.text.split(/\r?\n/);
      let landed = 0;
      const failures = [];
      for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        try {
          parsed.push({ name: file.name, value: JSON.parse(line) });
          landed += 1;
        } catch {
          failures.push(index + 1);
        }
      }
      if (!landed && failures.length) {
        // A file whose lines all fail flags whole: one recorded refusal to
        // read, never per-line noise and never an invented reading.
        parseFlags.push({ subject: file.name, reason: unreadableFileReason(file) });
      } else {
        for (const index of failures) {
          parseFlags.push({ subject: `${file.name} line ${index}`, reason: "an unreadable record line — it was left out rather than read as something else, and its neighbouring lines landed in order" });
        }
      }
    } else {
      try {
        parsed.push({ name: file.name, value: JSON.parse(file.text) });
      } catch {
        parseFlags.push({ subject: file.name, reason: unreadableFileReason(file) });
      }
    }
  }
  // PORCH-258: the detection evidence is computed before any evaluation so
  // a rejection (unattributable structure, no recognizable sessions or
  // entries) persists the checklist of record with the error; a NORMAL
  // import carries no checklist at all. Since PORCH-297 an unreadable
  // JSON-class record is no longer a rejection class: it skips-and-flags
  // (above), and the evidence reads only what could be read — the
  // records-not-read marker stays honest.
  const evidence = detectionEvidence(rawFiles, parsed, layoutRoot);
  try {
    return buildArtifactFromZip({ memberId, files, parsed, fileMaterial, fileExclusions, fileSkipFlags, parseFlags, rawFiles, layoutRoot });
  } catch (error) {
    error.evidence = error.evidence ?? evidence;
    throw error;
  }
}

/**
 * PORCH-297: the plain-language refusal of record for a JSON-class file
 * the reader could not read — a recorded refusal (the honest content
 * class named), never an invented reading of binary or foreign material.
 */
function unreadableFileReason(file) {
  const head = file.bytes.subarray(0, 256);
  let control = 0;
  for (const byte of head) if (byte === 0 || (byte < 9) || (byte > 13 && byte < 32)) control += 1;
  const contentClass = control > 8 ? "binary material" : "content this reader could not parse";
  return `the file sits at a JSON-class path but carries ${contentClass} — the hub refuses to read it by guessing, so it was skipped whole with this flag and nothing was invented from it`;
}

/** The post-parse artifact build of record (the zip bytes never survive it). */
function buildArtifactFromZip({ memberId, files, parsed, fileMaterial, fileExclusions, fileSkipFlags, parseFlags, rawFiles, layoutRoot }) {
  const runtime = detectRuntime(files, parsed, layoutRoot);
  const source = "nanobot-class";
  // PORCH-249 (the migration composition): the workspace's skill material
  // — skill-header and skill-module files in the source runtime's layout —
  // parses structurally here; unparseable skill-shaped files flag with
  // their plain reason and never guess into a skill (the never-a-lossy-
  // guess law). The zip bytes themselves are never returned or stored.
  const { skills, flags: skillFlags } = composeSkillsFromWorkspace(files);
  // PORCH-267: the memory→important-info entries and the crons→jobs
  // conversion compose beside the skills conversion, at the ingestion
  // head, before any landing write.
  const importantInfo = composeImportantInfoFromWorkspace(files);
  const { jobRows, exclusions: cronExclusions, flags: cronFlags } = composeJobsFromWorkspace(parsed, files);
  // PORCH-297 (the brevity-gates-retired ruling of record, Brian,
  // migration shake-out, December 2026: "let the agent prune it. don't
  // limit it on ingestion. my daughter has lots of info."): no
  // per-document brevity gate exists at ingestion — an over-length user
  // description LANDS WHOLE into the profile keys (never dropped), and
  // its tidying is post-migration member or agent work through the
  // update-my-user-profile seam. The retired cap's number lives on only
  // as the ledger flag's marker: the import flags the over-length
  // document with its reason and carries it verbatim.
  const described = userDescriptionOf(rawFiles, parsed);
  if (described && described.text.length > 4000) {
    fileSkipFlags.push({
      subject: described.origin ?? "their user document",
      reason: `their user document runs long (${described.text.length} characters) — it landed whole as written (never cut at the move), and its tidying is theirs or their agent's to do afterwards on the agent's settings`,
      landed: true,
    });
  }
  const userDescription = described ?? null;
  const sources = sourceSessions(parsed);
  if (!sources.length) {
    // The refusal copy names the file(s) it examined (the owner could
    // never tell which files the reader tripped on — the scope ruling of
    // record, PORCH-297: every import refusal names what it examined).
    const examined = files.slice(0, 4).map(({ name }) => name);
    throw new Error(`The ${runtime} workspace contains no recognizable conversation sessions across ${files.length} files (examined: ${examined.join(", ") || "no readable record files"}); nothing was imported.`);
  }
  // PORCH-263 (the landed-history composition): EXCLUSION RUNS FIRST.
  // Source-runtime machinery never reaches the landed history, and a
  // session with no member-authored exchange after the exclusion skips
  // entirely — the flagged-item ledger records every skip with its reason
  // and the migration row's detail carries the excluded counts by class.
  // Session mapping and conversation naming then run over the cleaned
  // landed history (the single survivor still becomes the member's main
  // conversation; every landed conversation carries a content-derived
  // name, never "new conversation").
  const excluded = Object.fromEntries(MACHINERY_CLASSES.map((name) => [name, 0]));
  const sessionFlags = [];
  const surviving = [];
  for (const src of sources) {
    const { classes, counts } = classifySessionMessages(src.messages);
    for (const name of MACHINERY_CLASSES) excluded[name] += counts[name];
    const kept = [];
    for (const [index, message] of src.messages.entries()) {
      if (classes[index]) continue;
      const entry = normalizeEntry(message, src.id, index, String(message.topic ?? message.topicName ?? "general"));
      if (entry) kept.push(entry);
    }
    const authored = kept.filter((entry) => entry.role === "user" || entry.role === "agent");
    const plainSubject = sessionLabelOf(src);
    if (!authored.length) {
      sessionFlags.push({
        subject: plainSubject,
        reason: "only the old agent's own machinery after the exclusion — no conversation of theirs carried in this one, so it was not moved",
      });
      continue;
    }
    const setupLabel = typeof src.label === "string" && isMachineryVocabulary(src.label);
    if (kept.length <= SHORT_SETUP_BOUNDARY && (authored.some(isSetupDefinition) || setupLabel)) {
      sessionFlags.push({
        subject: plainSubject,
        reason: 'a short conversation about the old agent itself ("you\'re a ___ agent that does …") — the old agent\'s setup talk, not their history, so it was not moved',
      });
      continue;
    }
    surviving.push({ src, entries: kept });
  }
  // PORCH-276: the topic-name hygiene of record — the source-carried
  // topic names ride the landed topics as names, and a machinery-named or
  // placeholder-named group never lands under that machinery text (the
  // exhibit's single "YOU ARE RUNNING DREAM..." topic name recurs in no
  // landed state). The group's own member content names it, the group's
  // own date naming it only when every text candidate screens out.
  for (const { entries: kept } of surviving) {
    screenTopicNames(kept);
  }
  const single = surviving.length === 1;
  const sessionRows = surviving.map(({ src, entries: kept }, index) => ({
    id: safeId(src.id, `source-${index + 1}`),
    label: conversationName(kept, src.label ?? null),
  }));
  const entries = [];
  for (const [index, row] of sessionRows.entries()) {
    const target = single ? "default" : `migrated-${safeId(row.id, `session-${index + 1}`)}`;
    for (const entry of surviving[index].entries) {
      entry.session = target;
      entries.push(entry);
    }
  }
  const now = new Date().toISOString();
  return {
    format: "porchlight-agent-migration/1",
    source,
    sourceRuntime: runtime,
    memberId,
    exportId: `workspace-${runtime}-${Date.now()}`,
    exportedAt: now,
    config: configOf(parsed, files),
    sessions: sessionRows.map((row, index) => ({
      id: single ? "default" : `migrated-${safeId(row.id, `session-${index + 1}`)}`,
      label: row.label,
    })),
    memory: { entries: entries.map(({ _index, ...entry }) => entry) },
    topics: topicRows(entries),
    // PORCH-263: the excluded-machinery counts by class (never silent —
    // the honest zero rides when nothing was excluded) and the flagged-item
    // ledger rows for every skipped pure-artifact session.
    excluded,
    ...(sessionFlags.length ? { sessionFlags } : {}),
    // PORCH-190: the file material of record (binary Buffers, in-memory
    // only — the landing writes them through the workspace seam and the
    // zip bytes themselves are never retained).
    files: fileMaterial,
    // PORCH-265: the deterministic admission filter's exclusion counts by
    // class — the honest zero rides when nothing was excluded (never
    // silent). Layer 2's per-file verdict rows are the landing's ledger.
    fileExclusions,
    // PORCH-297: the archive tolerance's per-file rows — every curated-out
    // file as itself (path + plain reason) beside every unreadable
    // JSON-class record. Absent keys ride the honest zero (nothing was
    // skipped, nothing was unreadable; never silence, never invented rows).
    ...(fileSkipFlags.length ? { fileSkipFlags } : {}),
    ...(parseFlags.length ? { parseFlags } : {}),
    // PORCH-249 (the migration composition): the detected skill material
    // of record — each row a complete skill header the migration landing
    // converts into the member's ACTIVE library records; unparseable
    // skill-shaped files ride skillFlags (flags on the migration row,
    // never guessed skills). A skill-free workspace rides neither.
    ...(skills.length ? { skills } : {}),
    ...(skillFlags.length ? { skillFlags } : {}),
    // PORCH-199 (pair 9): the user-description material of record — the
    // source runtime's user.md document (and its persona-of-the-user
    // equivalents) mapped into the member's starting description at the
    // landing, whole and uncut for any length (the brevity-gates-retired
    // ruling; the over-length case flags on the ledger above). Absent →
    // the key never rides (unattributable material blocks nothing).
    ...(userDescription ? { userDescription } : {}),
    // PORCH-267 (the memory→important-info conversion): the memory
    // material's entries converted at the ingestion head — the MEMORY.md
    // class and per-runtime equivalents parsed structurally with the
    // bracket tags and the digest tail stripped. Absent → the key never
    // rides (the honest zero, no invented placeholder entries).
    ...(importantInfo.length ? { importantInfo } : {}),
    // PORCH-267 (crons → jobs): the member-authored scheduled items —
    // each converted to the structural job row the landing writes through
    // the ONE shared jobs engine's own creation path; the dream class and
    // the runtime's machinery crons excluded and ledger-recorded, never
    // adopted; shapes no scheduler class carries flagged, never guessed.
    // Absent → the keys never ride (the honest zero rides at the landing).
    ...(jobRows.length ? { cronJobs: jobRows } : {}),
    ...(cronExclusions.length ? { cronExclusions } : {}),
    ...(cronFlags.length ? { cronFlags } : {}),
  };
}

export function detectWorkspaceRuntime(files, parsed = []) {
  return detectRuntime(files, parsed);
}
