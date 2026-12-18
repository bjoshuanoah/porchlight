import AdmZip from "adm-zip";

import { composeSkillsFromWorkspace } from "./migration-composition.js";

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

function parseJson(text, name) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`The workspace file ${name} is not valid JSON: ${error.message}`);
  }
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
  throw new Error("The workspace structure could not be attributed to nanobot, hermes, or openclaw. Nothing was imported; choose a known runtime workspace and retry.");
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
  // PORCH-190: the zip's file material — every entry that is not the
  // runtime's JSON/JSONL conversation record — lands in the member's
  // workspace through the jailed seam at import (the migration landing).
  const fileMaterial = zipEntries
    .filter((entry) => !/\.(json|jsonl|ndjson)$/i.test(entry.name))
    .map((entry) => ({
      path: entry.name,
      bytes: entry.bytes,
      ...(entry.at ? { at: entry.at.toISOString() } : {}),
    }));
  if (!files.length) throw new Error("The workspace zip contains no files; nothing was imported.");
  let parsed = [];
  try {
    parsed = files.flatMap((file) => {
      if (!/\.(json|jsonl|ndjson)$/i.test(file.name)) return [];
      if (/\.(jsonl|ndjson)$/i.test(file.name)) {
        return file.text.split(/\r?\n/).filter(Boolean).map((line) => ({ name: file.name, value: parseJson(line, file.name) }));
      }
      return [{ name: file.name, value: parseJson(file.text, file.name) }];
    });
  } catch (error) {
    // PORCH-258: a record that cannot be read is a rejection like any other
    // — the checklist still records what the file names evidence about the
    // detectors (an unreadable record evaluates every path marker, found
    // from the owner's own zip, and the records-not-read marker stays honest).
    error.evidence = detectionEvidence(rawFiles, [], layoutRoot);
    throw error;
  }
  // PORCH-258: the detection evidence is computed before any evaluation so
  // a rejection (unattributable structure, no recognizable sessions or
  // entries, an unreadable record) persists the checklist of record with
  // the error; a NORMAL import carries no checklist at all.
  const evidence = detectionEvidence(rawFiles, parsed, layoutRoot);
  try {
    return buildArtifactFromZip({ memberId, files, parsed, fileMaterial, rawFiles, layoutRoot });
  } catch (error) {
    error.evidence = error.evidence ?? evidence;
    throw error;
  }
}

/** The post-parse artifact build of record (the zip bytes never survive it). */
function buildArtifactFromZip({ memberId, files, parsed, fileMaterial, rawFiles, layoutRoot }) {
  const runtime = detectRuntime(files, parsed, layoutRoot);
  const source = "nanobot-class";
  // PORCH-249 (the migration composition): the workspace's skill material
  // — skill-header and skill-module files in the source runtime's layout —
  // parses structurally here; unparseable skill-shaped files flag with
  // their plain reason and never guess into a skill (the never-a-lossy-
  // guess law). The zip bytes themselves are never returned or stored.
  const { skills, flags: skillFlags } = composeSkillsFromWorkspace(files);
  const sources = sourceSessions(parsed);
  if (!sources.length) throw new Error(`The ${runtime} workspace contains no recognizable conversation sessions; nothing was imported.`);
  const sessionRows = sources.map((session, index) => ({
    id: safeId(session.id, `source-${index + 1}`),
    label: session.label,
  }));
  const single = sessionRows.length === 1;
  const entries = [];
  for (let index = 0; index < sources.length; index += 1) {
    const target = single ? "default" : `migrated-${safeId(sessionRows[index].id, `session-${index + 1}`)}`;
    for (const [messageIndex, message] of sources[index].messages.entries()) {
      const entry = normalizeEntry(message, target, messageIndex, String(message.topic ?? message.topicName ?? "general"));
      if (entry) entries.push(entry);
    }
  }
  if (!entries.length) throw new Error(`The ${runtime} workspace contains no recognizable conversation entries; nothing was imported.`);
  const now = new Date().toISOString();
  return {
    format: "porchlight-agent-migration/1",
    source,
    sourceRuntime: runtime,
    memberId,
    exportId: `workspace-${runtime}-${Date.now()}`,
    exportedAt: now,
    config: configOf(parsed, files),
    sessions: sessionRows.map((session, index) => ({
      id: single ? "default" : `migrated-${safeId(session.id, `session-${index + 1}`)}`,
      label: session.label ?? (single ? "Main conversation" : null),
    })),
    memory: { entries: entries.map(({ _index, ...entry }) => entry) },
    topics: topicRows(entries),
    // PORCH-190: the file material of record (binary Buffers, in-memory
    // only — the landing writes them through the workspace seam and the
    // zip bytes themselves are never retained).
    files: fileMaterial,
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
    // landing. Absent → the key never rides (unattributable material
    // blocks nothing).
    ...(userDescriptionOf(rawFiles, parsed) ? { userDescription: userDescriptionOf(rawFiles, parsed) } : {}),
  };
}

export function detectWorkspaceRuntime(files, parsed = []) {
  return detectRuntime(files, parsed);
}
