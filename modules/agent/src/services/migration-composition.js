/**
 * Migration composition (PORCH-249): the persona→KVP mapping and the skills
 * conversion that compose behind PORCH-187's workspace ingestion head
 * (Brian's December 2026 ruling: skills migration + persona material
 * converting to KVPs, "might need to use inference"). This module is the
 * PURE mapping layer: no stores, no audit, no inference calls — the
 * migration service composes these outputs through the module's real
 * write seams (the ONE personality save seam, the member profile editor's
 * write path, and the skills library storage seam), so there is no
 * parallel store and no parallel write path anywhere.
 *
 * Laws held here, structural first:
 *   - structural mapping first wherever the source material maps by
 *     structure (per-runtime layout + labeled document structure);
 *   - where prose does not map by structure, the mapping MAY ride the
 *     migration-time analysis pass (the migration service decides — this
 *     module only builds the prompt and parses the draft);
 *   - unmappable prose lands a custom key, never dropped;
 *   - name and timezone are never produced from the workspace (the
 *     settings-resolved single-source law) — this layer never emits them;
 *   - honest zero: no persona material maps to no rows; an unparseable
 *     skill-shaped file flags with a plain reason, never guessed.
 */

// PORCH-267: the pure schedule helpers of the shared jobs engine of record
// (its published surface): the spec classes of record and the instant →
// once-wall-clock conversion the structural cron mapping composes onto.
// PORCH-285: the runtime's clamp of record — the summarization pass's
// window-composition clamp IS the loop's own summary clamp law, never a
// second clamp.
import { SPEC_CLASSES, instantToWallClock } from "@porchlight/jobs";
import { clampSummary as clampTopicSummaryText } from "@porchlight/agent-runtime";

/** The custom key of record the agent persona's unmappable prose lands in (never dropped). */
export const PERSONA_NOTES_KEY = "Persona notes";

/** The skill field caps of record — the skills library's own caps, mirrored so the artifact validator refuses the same shape the storage seam would. */
export const SKILL_CAPS = { name: 80, description: 400, whenToUse: 400, instructions: 20000 };

/** Structural keyword classes mapping SOUL/persona law lines onto the seven default KVP keys. First match wins. */
const LAW_CLASSES = [
  {
    key: "Non-negotiables",
    pattern: /never (?:share|reveal|expose|publish|post)|private|confidential|permission|authoriz|consent|protect|secret|privacy|ask (?:before|first)|confirm before|without (?:asking|permission)/i,
  },
  { key: "Humor level", pattern: /humor|humour|playful|one-?liners?|joke|witty|funny|dry wit/i },
  { key: "Detail level", pattern: /concise|brief|to the point|answer first|first, then|verbosity|brevity|short answers|detail level/i },
  { key: "Tone", pattern: /tone|voice|conversational|everyday language|familiar|casual|formal|speak with|address (?:the user|them|her|him)|courteous|warm/i },
  { key: "Initiative", pattern: /proactive|follow.?through|flag|worth (?:their|the|your) attention|remind|anticipat|on your own|unsolicited/i },
];

/** The user-document heading/label classes mapping onto the user profile's default keys. */
const USER_SECTION_CLASSES = [
  { key: "Interests", pattern: /interests?|likes|enjoys|loves|into\b/i },
  { key: "Hobbies", pattern: /hobbies|pastimes?|free time|spare time|spends? (?:the|her|his|their)? ?(?:free|spare) time/i },
];

/** The name and timezone system keys — never produced from a workspace (settings-resolved single-source law, enforced here by absence). */
const FORBIDDEN_KEYS = ["name", "timezone"];

function forbidden(key) {
  return FORBIDDEN_KEYS.includes(String(key ?? "").trim().toLowerCase());
}

function valueBound(text, max = 2000) {
  const clean = String(text ?? "").trim();
  return clean.length > max ? clean.slice(0, max).trimEnd() : clean;
}

function keyBound(key, max = 60) {
  const clean = String(key ?? "").trim().replace(/\s+/g, " ");
  if (!clean) return null;
  return clean.length > max ? clean.slice(0, max).trimEnd() : clean;
}

/**
 * The agent persona's structural mapping onto the agent profile's KVP set
 * (the seven default keys where mappable; everything else rides the
 * Persona notes custom key — never dropped). The source persona of record
 * is the landed SOUL material: { identity?: string, law?: string[] }.
 * The identity line never duplicates into a KVP when the unmapped prose
 * bucket is empty (it lives in the runtime's soul instance, which is its
 * mapped home); with unmapped prose it rides beside it so nothing drops.
 *
 * @returns {Array<{ key: string, value: string, custom?: boolean }>}
 */
export function composeAgentPersonaMapping(soul) {
  if (!soul || typeof soul !== "object") return [];
  const buckets = new Map();
  const leftover = [];
  const law = Array.isArray(soul.law) ? soul.law : [];
  for (const raw of law) {
    const line = String(raw ?? "").trim();
    if (!line) continue;
    const match = LAW_CLASSES.find(({ pattern }) => pattern.test(line));
    if (match) {
      if (!buckets.has(match.key)) buckets.set(match.key, []);
      buckets.get(match.key).push(line);
    } else {
      leftover.push(line);
    }
  }
  const keys = [];
  for (const [key, lines] of buckets) {
    const value = valueBound(lines.join("\n"));
    if (value) keys.push({ key, value });
  }
  const prose = [];
  const identity = String(soul.identity ?? "").trim();
  if (leftover.length) prose.push(...leftover);
  if (identity && (leftover.length || !buckets.size)) prose.push(identity);
  if (prose.length) {
    keys.push({ key: PERSONA_NOTES_KEY, value: valueBound(prose.join("\n")), custom: true });
  }
  return keys;
}

/**
 * The user-document's structural mapping onto the user profile's keys:
 * labeled sections (markdown headings or label-colon lines) map by class
 * onto Interests/Hobbies; any other labeled section becomes a custom key
 * named by its own label; the document's own identity headings ("User",
 * "About", "Profile" — the document naming ITS SUBJECT, not a key) fold
 * into the unmapped prose the caller lands in the never-dropped custom
 * key; text with no labels does not map at all.
 *
 * @returns {{ keys: Array<{ key: string, value: string, custom?: boolean }>, unmapped: string }}
 */
export function composeUserProfileMapping(text) {
  const source = String(text ?? "");
  const lines = source.split(/\r?\n/);
  const sections = [];
  let current = null;
  for (const raw of lines) {
    const heading = raw.match(/^\s*(?:#{1,6}\s+|\*\*)([^#\n*]+?)(?:\*\*)?\s*(?::)?\s*$/);
    const labeled = raw.match(/^\s*(?:\*\*)?([^*\n:]{1,60}?)(?:\*\*)?\s*:\s*(.*)$/);
    if (heading) {
      if (current) sections.push(current);
      current = { label: heading[1].trim(), lines: [] };
    } else if (labeled) {
      if (current) sections.push(current);
      current = { label: labeled[1].trim(), lines: [labeled[2]].filter((s) => s.trim()), inline: true };
    } else if (current) {
      current.lines.push(raw);
    }
  }
  if (current) sections.push(current);

  if (!sections.length) return { keys: [], unmapped: source.trim() };
  const keys = [];
  const leftover = [];
  for (const section of sections) {
    if (IDENTITY_HEADINGS.test(section.label.trim())) {
      const body = section.lines.join("\n").trim();
      if (body) leftover.push(body);
      continue;
    }
    const label = keyBound(section.label) ?? "About me";
    const value = valueBound(section.lines.join("\n"));
    if (!value) continue;
    const match = USER_SECTION_CLASSES.find(({ pattern }) => pattern.test(section.label));
    keys.push({ key: match ? match.key : label, value, ...(match ? {} : { custom: true }) });
  }
  return { keys, unmapped: leftover.join("\n\n").trim() };
}

/** The document's own identity headings — its naming of its subject, never a key label. */
const IDENTITY_HEADINGS = /^(?:about(?:\s+the)?|user(?:\s+profile)?|profile|about\s+me|about the user)$/i;

// ── PORCH-265 (Brian, Dec 18, 2026: "deterministic exclusions are great.
// but we want to run inference over it as well. The 1-2 punch."): layer 2
// of the two-layer machinery filter — the machinery-classification pass's
// prompt and verdict parser. Pure like the rest of this module: no store,
// no audit, no inference call; the migration service composes the pass
// through the ONE profile-routed inference seam. The classification
// targets the machinery pattern family of record — the landed-history
// exclusion classes (Porchlight Agent pair 3: one pattern family, two
// consumers, no drift): consolidation-engine outputs and artifacts,
// scaffolding and meta material, tool-internal residue.

/** One candidate's bounded classification head (the pass reads the head, never a dump). */
const MACHINERY_TEXT_LIMIT = 4000;

export const MACHINERY_TEXT_CLASS_LIMIT = MACHINERY_TEXT_LIMIT;

/**
 * The machinery-classification prompt of record for one bounded batch of
 * candidate files. Never names providers, endpoints, keys, or tokens.
 * @param {Array<{ path: string, text: string }>} rows batch rows, text pre-truncated
 * @returns {string}
 */
export function machineryClassifyPrompt(rows) {
	return [
		"A family member is migrating their personal agent's workspace into this hub. The workspace files below already passed a format check; some may be the OLD agent runtime's own machinery hiding behind an ordinary file name.",
		"The machinery classes: the old runtime's memory-consolidation engine outputs and artifacts (operating prompts like \"you are a memory consolidation engine\", condensation digests), system and meta scaffolding, and tool-internal meta material — runtime plumbing, not the member's own words.",
		"For EACH file, answer its verdict: \"machinery\" if its content is the old runtime's own machinery; \"content\" if it carries member-valuable material; \"uncertain\" if you cannot decide — never guess between machinery and content, because the import is one-time and a lost file cannot be recovered.",
		'Answer with ONLY a JSON array of objects with exactly the fields "file" (the file path as given), "verdict" ("machinery", "content", or "uncertain"), and "reason" (one plain-language sentence) — no prose, no code fence.',
		"",
		...rows.flatMap((row) => [`--- FILE: ${row.path} ---`, row.text ?? "", ""]),
	].join("\n");
}

/**
 * The machinery pass's verdict parser: pulls the JSON verdict rows out of
 * the composed answer, keeps only the three honest verdicts, and returns
 * a ledger row for every candidate — a candidate the answer names poorly
 * or omits reads "uncertain" (never a silent guess either direction, the
 * content-protective lean of record).
 *
 * @param {string} text the model's composed answer
 * @param {Array<{ path: string }>} rows the batch candidates, in prompt order
 * @returns {Array<{ subject: string, reason: string, verdict: "machinery" | "content" | "uncertain" }>}
 */
export function parseMachineryVerdicts(text, rows) {
	const raw = String(text ?? "").replace(/```(?:json)?/gi, "");
	const match = raw.match(/\[\s*\{[\s\S]*\}\s*\]/);
	let parsed = null;
	if (match) {
		try {
			parsed = JSON.parse(match[0]);
		} catch {
			parsed = null;
		}
	}
	const byName = new Map();
	if (Array.isArray(parsed)) {
		for (const entry of parsed) {
			const name = typeof entry?.file === "string" ? entry.file.trim() : null;
			if (name && !byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), entry);
		}
	}
	return rows.map((row) => {
		const path = String(row?.path ?? "");
		const entry = byName.get(path.toLowerCase());
		const verdict = typeof entry?.verdict === "string" ? entry.verdict.trim().toLowerCase() : null;
		if (verdict === "machinery" || verdict === "content" || verdict === "uncertain") {
			const reason = typeof entry?.reason === "string" && entry.reason.trim() ? entry.reason.trim() : "the classification pass named no reason";
			return { subject: path, reason, verdict };
		}
		return {
			subject: path,
			reason: byName.size
				? "the classification pass named no usable verdict for this file — it lands flagged rather than guessed"
				: "the classification pass returned no usable answer — the file lands flagged rather than guessed",
			verdict: "uncertain",
		};
	});
}

/**
 * The migration-time analysis pass's prompt of record: drafts the member's
 * user-profile key rows from the persona-of-the-user prose where no
 * structure maps. The draft rides the member's assigned profile (the
 * migration service passes it through the ONE profile-routed inference
 * seam); the prompt introduces no provider, key, endpoint, or credential
 * material anywhere.
 */
export function draftUserProfilePrompt(text) {
  return [
    "A family member is migrating their personal agent's workspace into this hub.",
    "Below is the persona-of-the-user material that source carried. Map it into the member's key-value profile: plain-language keys (for example Interests, Hobbies, About me) with short plain values.",
    "Rules: never invent facts the material does not carry; keep each value under 2000 characters; never include names of services, model names, addresses, tokens, keys, or credentials in any value.",
    "Answer with ONLY a JSON array of objects with exactly the fields \"key\" and \"value\" — no prose, no code fence.",
    "",
    text.trim(),
  ].join("\n");
}

/**
 * The analysis pass's response parser: pulls the JSON array of drafted
 * rows out of the composed answer, validates the shape plainly, and drops
 * nothing silently — a response that parses to nothing returns no rows
 * (the caller then lands the never-dropped fallback).
 *
 * @returns {Array<{ key: string, value: string }>}
 */
export function parseDraftedKeys(text) {
  const raw = String(text ?? "");
  const match = raw.match(/\[\s*\{[\s\S]*\}\s*\]/);
  if (!match) return [];
  let parsed;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const rows = [];
  for (const entry of parsed.slice(0, 24)) {
    const key = typeof entry?.key === "string" ? keyBound(entry.key) : null;
    const value = typeof entry?.value === "string" ? valueBound(entry.value) : "";
    if (!key || !value || forbidden(key)) continue;
    rows.push({ key, value });
  }
  return rows.slice(0, 12);
}

/**
 * The workspace's skill-material detector: skill-header and skill-module
 * files in the nanobot, hermes, and openclaw layouts — markdown/txt files
 * inside a `skills` directory at any depth, or files named
 * `skill<something>` / `skills<something>` at any level. A candidate that
 * parses to a complete skill header lands; a skill-shaped candidate that
 * does not parse flags with its plain reason (the never-a-lossy-guess
 * law: never guessed into a skill).
 *
 * @param {Array<{ name: string, text: string }>} files
 * @returns {{ skills: Array<{ name: string, description: string, whenToUse: string, instructions: string }>, flags: Array<{ file: string, reason: string }> }}
 */
export function composeSkillsFromWorkspace(files) {
  const skills = [];
  const flags = [];
  const seen = new Set();
  for (const file of Array.isArray(files) ? files : []) {
    const path = String(file?.name ?? "").replaceAll("\\", "/");
    const base = path.split("/").pop() ?? "";
    if (!/\.(md|markdown|txt)$/i.test(base)) continue;
    const inSkillsDir = /(?:^|\/)skills\/[^/]+$/i.test(path);
    const skillNamed = /^skills?(?:[-_ ].+)?\.(?:md|markdown|txt)$/i.test(base);
    if (!inSkillsDir && !skillNamed) continue;
    const parsed = parseSkillDocument(String(file?.text ?? ""), path);
    if (parsed.skill) {
      if (seen.has(parsed.skill.name.toLowerCase())) {
        flags.push({ file: path, reason: `a skill named “${parsed.skill.name}” was already converted from this workspace — the duplicate file was not converted again` });
        continue;
      }
      seen.add(parsed.skill.name.toLowerCase());
      skills.push(parsed.skill);
    } else if (parsed.reason) {
      flags.push({ file: path, reason: parsed.reason });
    }
  }
  return { skills, flags };
}

/**
 * One skill document's structural parse. Accepts the two honest shapes the
 * runtimes carry: a front matter block (--- key: value ---) with the body
 * as the instructions, and a heading-led markdown document (the first `#`
 * heading is the name, the leading paragraph the description, a
 * "When to use" label the whenToUse, the remainder the instructions).
 *
 * @returns {{ skill?: object, reason?: string }}
 */
export function parseSkillDocument(text, fileName = "") {
  const source = String(text ?? "");
  if (!source.trim()) {
    return { reason: couldNotParse(fileName, "it carries no readable skill material") };
  }
  const fields = {};
  let body = source;

  // Shape 1: a front matter block (--- key: value ---) whose remainder is
  // the instructions body. The accepted front matter keys are name,
  // description, and whenToUse (hyphen/underscore variants included).
  const front = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (front) {
    for (const line of front[1].split(/\r?\n/)) {
      const pair = line.match(/^\s*([A-Za-z_-]+)\s*:\s*(.*)$/);
      if (!pair) continue;
      const key = pair[1].toLowerCase().replaceAll("-", "").replaceAll("_", "");
      const value = pair[2].trim();
      if (!value) continue;
      if (key === "name") fields.name = value;
      else if (key === "description") fields.description = value;
      else if (key === "whentouse") fields.whenToUse = value;
    }
    body = source.slice(front[0].length);
  }

  // Shared body read: the name falls back to the first `#` heading; the
  // description to the leading paragraph (front matter and heading lines
  // never start it); the whenToUse to a labeled "When to use" line; the
  // instructions to the body with the heading and the label line removed.
  const headingIndex = body.search(/^#\s+\S/m);
  if (!fields.name && headingIndex >= 0) {
    fields.name = body.slice(headingIndex).split(/\r?\n/, 1)[0].replace(/^#+\s+/, "").trim();
  }
  if (!fields.description) {
    const bodyLines = body.split(/\r?\n/);
    const paragraph = [];
    let started = false;
    for (const line of bodyLines) {
      if (!line.trim() && !started) continue;
      if (/^#{1,6}\s/.test(line) || WHEN_TO_USE_LINE.test(line)) {
        if (started) break;
        continue;
      }
      if (!line.trim() && started) break;
      started = true;
      paragraph.push(line.trim());
    }
    if (paragraph.length) fields.description = paragraph.join(" ");
  }
  if (!fields.whenToUse) {
    const labelMatch = body.match(WHEN_TO_USE_LINE);
    if (labelMatch) {
      fields.whenToUse = labelMatch[1].trim();
      body = body.replaceAll(labelMatch[0], "").trim();
    }
  }

  let instructions = body
    .split(/\r?\n/)
    .filter((line) => !/^#{1,6}\s/.test(line))
    .join("\n")
    .trim();
  if (instructions && !fields.instructions) fields.instructions = instructions;

  for (const label of ["name", "description", "whenToUse", "instructions"]) {
    const value = String(fields[label] ?? "").trim();
    if (!value) {
      return { reason: couldNotParse(fileName, `no readable ${label === "whenToUse" ? "when-to-use" : label} could be found`) };
    }
    if (value.length > SKILL_CAPS[label]) {
      return { reason: couldNotParse(fileName, `its ${label === "whenToUse" ? "when-to-use" : label} runs over the library's ${SKILL_CAPS[label]}-character cap`) };
    }
    fields[label] = value;
  }
  return { skill: fields };
}

const WHEN_TO_USE_LINE = /^\s*(?:[-*]\s*)?\**\s*when[ -_]?to[ -_]?use\**\s*:\s*(.+)$/im;

function couldNotParse(fileName, detail) {
  const name = fileName ? `“${fileName}” ` : "";
  return `The file ${name}looks like skill material, but ${detail} — it was not converted rather than guessed into a skill.`;
}

// ── PORCH-267 (Brian, Dec 18, 2026): the memory→important-info conversion
// and the crons→jobs structural mapping. Pure like everything above: no
// stores, no audit, no inference calls — the ingestion head composes these
// outputs into the artifact and the migration service rides the member's
// own seams (the runtime's important-info facts store and the ONE shared
// jobs engine's own creation path), so there is no parallel store and no
// parallel write path anywhere.
//   memory (Brian: "memory.md has no place... but maybe it should be
//   stored in the agent's 'important info' settings"): VERBATIM structural
//   mapping — sections and facts land as entries exactly as written;
//   the source runtime's bracket tags and the appended consolidation
//   digest tail never convert (machinery residue); nothing schedules,
//   jobs, or reminds from content; a memory-free workspace is an honest
//   zero; unheaded blocks carry their heading or leading line as the
//   label (the build-resolved label derivation), never dropped.
//   crons (Brian: "Yup. crons need to move to jobs. but not dream. there
//   is no 'dream' job on driftless. no need."): one job per member-authored
//   scheduled item through the engine's own creation path; the nearest
//   structural spec; source timezone preserved where carried; instruction
//   material verbatim; the dream class and the runtime's machinery crons
//   excluded and ledger-recorded, never adopted.

/** The source-runtime bracket tags of record (TS 3's residue list) — stripped from every memory line. */
const MEMORY_BRACKET_TAG_RE = /\s*\[(?:skip|correction|permanent|durable|ephemeral)\]/gi;

/** The consolidation digest tail's heading class ("Conversation History" machinery log) — everything from it on never converts. */
const MEMORY_DIGEST_TAIL_RE = /^\s*(?:#{1,6}\s+)?\**\s*conversation[ _-]?history\b/i;

/** The memory-document candidates: the MEMORY.md class under a memory/memories directory at any depth, or a memory-named basename. */
const MEMORY_DOC_SEGMENT = /^(?:memory|memories)$/i;
const MEMORY_DOC_BASENAME = /^(?:memory|memories)(?:[-_. ][^/]*)?\.(?:md|markdown|txt)$/i;

/** The member-authored scheduled items' collection keys of record — the source's own cron declarations, never the runtime's trigger-machinery paths. */
const CRON_ROW_KEYS = ["crons", "cron", "scheduled", "schedules"];

/** The crontab-format text file (classic 5-field lines with the instruction trailing). */
const CRONTAB_BASENAME = /^crontab(?:[-_. ].*)?$/i;

/** The dream-class cron's name pattern (Brian's "but not dream" ruling). */
const DREAM_CRON_TITLE_RE = /dream|(?:^|[^a-z])night\s*fantasy/i;

/** The machinery cron's name patterns: the memory-consolidation engine's cron among them (never adopted as hub machinery). */
const MACHINERY_CRON_TITLE_PATTERNS = [
	/\bconsolidat(?:e|ion|ing|es)\b/i,
	/\bmemory\s+(?:consolidation|compaction|digest|tidying|cleanup)\b/i,
	/\bcompaction\b/i,
];

/**
 * One memory document's structural parse into important-info entries:
 * headings label their body; bullet/numbered lines carry their own entry
 * (the label derived from their leading words, the value verbatim);
 * `Label: value` lines carry label and value verbatim; unlabeled prose
 * lands one entry per contiguous run, the label derived from its leading
 * line. Residue strips before parsing: the digest tail cut and the
 * bracket tags removed.
 * @returns {Array<{ label: string, value: string }>}
 */
export function parseMemoryDocument(text) {
	const lines = String(text ?? "").split(/\r?\n/);
	// Residue strip 1: the consolidation digest tail — the machinery log
	// appended to the document never converts.
	const tailIndex = lines.findIndex((line) => MEMORY_DIGEST_TAIL_RE.test(line));
	const body = tailIndex >= 0 ? lines.slice(0, tailIndex) : lines;
	// Residue strip 2: the bracket tags — machinery classing the source
	// runtime carried inside the lines, never a hub fact.
	const cleaned = body
		.map((line) => {
			const stripped = line.replace(MEMORY_BRACKET_TAG_RE, "");
			return /^\s*\[\]?\s*$/.test(stripped) ? "" : stripped;
		})
		.filter((line) => line.trim().length > 0 || line.length === 0)
		.map((line) => line.replace(/[ \t]+$/, ""));

	const entries = [];
	const seen = new Map();
	let heading = null;
	let prose = null;
	const derivedLabel = (line) => {
		const label = line.replace(/\s+/g, " ").trim().replace(/[;,.]+$/, "");
		return label ? (label.length > 60 ? `${label.slice(0, 57).trimEnd()}…` : label) : null;
	};
	const unique = (label) => {
		const count = seen.get(label.toLowerCase()) ?? 0;
		seen.set(label.toLowerCase(), count + 1);
		return count ? `${label} (${count + 1})` : label;
	};
	const flushProse = () => {
		if (!prose) return;
		const value = prose.lines.join("\n").trim();
		if (value) {
			const label = unique(heading ?? derivedLabel(prose.lines.find((line) => line.trim()) ?? "") ?? "Memory notes");
			entries.push({ label, value });
		}
		prose = null;
	};
	for (const line of cleaned) {
		const trimmed = line.trim();
		if (!trimmed) {
			flushProse();
			continue;
		}
		const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
		const bulletMatch = trimmed.match(/^(?:[-*]|\d+[.)])\s+(.+)$/);
		const labeledMatch = trimmed.match(/^\s*\**([^*\n:]{1,60}?)\**\s*:\s*(.+)$/);
		if (headingMatch) {
			flushProse();
			heading = headingMatch[1].replace(/\s+/g, " ").trim();
			continue;
		}
		if (bulletMatch) {
			flushProse();
			const bulletText = bulletMatch[1].trim();
			// A labeled bullet ("sister's birthday: Dec 24") splits: the
			// label rides the leading words, the value the remainder —
			// verbatim material paired with its own label, never doubled.
			const bulletLabel = bulletText.match(/^\**([^*\n:]{1,60}?)\**\s*:\s*(.+)$/);
			// A bold-headed bullet ("- **Label** (anything): the rest…")
			// carries its label from the bold head alone — the head is the
			// fact's own naming; the remainder rides verbatim as the value.
			// (The Pepper workspace's real memory bullets carry this shape.)
			const boldHead = !bulletLabel ? bulletText.match(/^\*\*([^*\n]{1,80}?)\*\*\s*([\s\S]*)$/) : null;
			const text = bulletLabel ? bulletLabel[2].trim() : (boldHead ? (boldHead[2].trim() || boldHead[1].trim()) : bulletText);
			const labelSource = bulletLabel ? bulletLabel[1] : (boldHead ? boldHead[1] : bulletText);
			const label = unique(derivedLabel(labelSource) ?? heading ?? "Memory notes");
			entries.push({ label, value: text });
			continue;
		}
		if (labeledMatch) {
			flushProse();
			const label = labeledMatch[1].replace(/\s+/g, " ").trim();
			const inline = labeledMatch[2].trim();
			const label2 = unique(derivedLabel(label) ?? "Memory notes");
			// The labeled line's own content rides; following lines that
			// belong to it arrive in the next prose run under the same
			// heading (nothing dropped, nothing re-bucketed).
			entries.push({ label: label2, value: inline });
			continue;
		}
		if (!prose) prose = { lines: [] };
		prose.lines.push(line.trimEnd());
	}
	flushProse();
	return entries;
}

/**
 * The workspace's memory material → important-info entries (the
 * MEMORY.md class and per-runtime equivalents under a memory/memories
 * directory at any depth, or a memory-named basename). Candidates parse
 * structurally, residue stripped; entries de-duplicate their labels
 * across documents (a repeated label suffixes, never overwrites). A
 * memory-free workspace returns the honest zero (an empty list, no
 * invented placeholder rows).
 * @param {Array<{ name: string, text: string }>} files the layout-normalized zip entries
 * @returns {Array<{ label: string, value: string }>}
 */
export function composeImportantInfoFromWorkspace(files) {
	const rows = [];
	const seen = new Map();
	for (const file of Array.isArray(files) ? files : []) {
		const path = String(file?.name ?? "").replaceAll("\\", "/");
		if (!/\.(?:md|markdown|txt)$/i.test(path)) continue;
		const segments = path.split("/").filter(Boolean);
		const base = segments[segments.length - 1] ?? "";
		const inMemoryDir = segments.slice(0, -1).some((segment) => MEMORY_DOC_SEGMENT.test(segment));
		if (!inMemoryDir && !MEMORY_DOC_BASENAME.test(base)) continue;
		for (const entry of parseMemoryDocument(String(file?.text ?? ""))) {
			const count = seen.get(entry.label.toLowerCase()) ?? 0;
			seen.set(entry.label.toLowerCase(), count + 1);
			rows.push(count ? { ...entry, label: `${entry.label} (${count + 1})` } : entry);
		}
	}
	return rows;
}

/**
 * One cron row's schedule → the jobs engine's nearest structural spec.
 * Structural truth, never a guess:
 *   already-structured (the engine's own grammar classes) passes through;
 *   a legacy one-field numeric interval / time-only / time+weekday shape
 *   maps onto its matching class; a one-time `at` resolves to the once
 *   wall clock in the job's zone (YYYY-MM-DDTHH:mm carried verbatim where
 *   it already is; a full instant converts in the job's zone); a cron
 *   expression maps the five-field nearest form:
 *     daily (fixed minute+hour), weekly (fixed minute+hour+weekday),
 *     interval (hour-step or minute-step; `0 <step> * * *` class),
 *   and every shape no class carries (a fixed calendar day, an annual
 *   field, a year field, a minute past the hour on a recurring hourly
 *   run) refuses with its plain reason — never guessed into a different
 *   recurrence.
 * @returns {{ spec?: object, at?: string, tz?: string | null, reason?: string }}
 */
function mappedScheduleOf(raw, fallbackTz) {
	const tz = (() => {
		const source = raw?.tz ?? raw?.timezone ?? null;
		return typeof source === "string" && source.trim() ? source.trim() : fallbackTz ?? null;
	})();
	const schedule = raw?.cron ?? raw?.schedule ?? raw?.spec ?? raw?.when ?? raw?.interval ?? null;
	if (schedule == null) return { reason: "the scheduled item carries no schedule at all — the import never invents one", tz };
	// Already the engine's shape (possibly wrapped {spec, tz}): a spec whose
	// class is one of the engine's passes through and the engine's own
	// validation refuses a genuinely bad class. Legacy field families map
	// onto their matching class; shapes none carries refuse plainly.
	if (typeof schedule === "object" && !Array.isArray(schedule)) {
		const spec = schedule.spec != null && typeof schedule.spec === "object" ? schedule.spec : schedule;
		const wrappedTz = typeof schedule.tz === "string" && schedule.tz.trim() ? schedule.tz.trim() : null;
		const resolvedTz = wrappedTz ?? tz;
		if (spec && typeof spec === "object" && typeof spec.class === "string" && SPEC_CLASSES.includes(spec.class)) {
			return { spec, tz: resolvedTz };
		}
		// A one-time moment: the once wall clock carried verbatim where it
		// already is the engine's shape; a full instant converts in the
		// job's own zone; anything else refuses (never guessed).
		const at = typeof (spec?.at ?? spec?.when ?? spec?.moment) === "string" ? (spec.at ?? spec.when ?? spec.moment) : null;
		if (at && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) return { spec: { class: "once", at }, tz: resolvedTz };
		if (at) {
			const instant = new Date(at).getTime();
			return Number.isFinite(instant)
				? { spec: { class: "once", at: instantToWallClock(instant, resolvedTz ?? "UTC") ?? undefined }, tz: resolvedTz }
				: { reason: "the scheduled item's one-time moment is neither a wall clock nor a readable instant", tz: resolvedTz };
		}
		const time = spec?.time;
		const weekday = spec?.weekday;
		const hours = Number(spec?.hours ?? spec?.intervalHours ?? spec?.interval);
		if (time != null && weekday != null) return { spec: { class: "weekly", weekday: Number(weekday), time: String(time) }, tz: resolvedTz };
		if (time != null) return { spec: { class: "daily", time: String(time) }, tz: resolvedTz };
		if (Number.isFinite(hours) && hours > 0 && (spec?.hours != null || spec?.intervalHours != null || spec?.interval != null)) {
			return { spec: { class: "interval", hours }, tz: resolvedTz };
		}
		return { reason: "the scheduled item's schedule carries no field this hub's scheduler's classes match — it was not converted rather than guessed", tz: resolvedTz };
	}
	if (typeof schedule === "object") {
		return { reason: "the scheduled item's schedule is neither a spec object nor a cron expression", tz };
	}
	const src = String(schedule).trim();
	const fields = src.split(/\s+/);
	const shorthand = fields.length === 1 && src.toLowerCase().match(/^@(hourly|daily|midnight|weekly)$/i);
	if (shorthand) {
		const word = src.replace(/^@/, "").toLowerCase();
		if (word === "hourly") return { spec: { class: "interval", hours: 1 }, tz };
		if (word === "weekly") return { spec: { class: "weekly", weekday: 0, time: "00:00" }, tz };
		return { spec: { class: "daily", time: "00:00" }, tz };
	}
	if (typeof schedule === "string" && /^\d+$/.test(src)) {
		// A bare number names an interval in hours (the legacy one-field shape).
		const hours = Number(src);
		return hours > 0 ? { spec: { class: "interval", hours }, tz } : { reason: "the interval must be a positive number of hours", tz };
	}
	// A legacy object-like field family rides above; here: the cron
	// expression's five-field nearest form.
	if (fields.length < 5 || fields.length > 6) {
		return { reason: `the schedule is not a cron expression (five fields) nor a structured spec — this engine's classes are once, interval, daily, weekly, and monthly-ordinal`, tz };
	}
	if (fields.length === 6) {
		return { reason: "the cron carries a year field — no hub class schedules by year, and the import does not guess one", tz };
	}
	const [minute, hour, dom, month, dow] = fields;
	// One cron field's truth: a `*`/N step reads as its step value, a lone
	// `*` reads as "any", a single number reads as its value, and any other
	// list/range shape refuses.
	const single = (field) => {
		const f = String(field);
		const step = f.match(/^\*\/(\d+)$/);
		if (step) return { step: Math.max(1, Number(step[1])) };
		if (f === "*") return {};
		if (/^\d+$/.test(f)) return { value: Number(f) };
		return null;
	};
	let minutePart;
	let hourPart;
	let domPart;
	let monthPart;
	let dowPart;
	[minutePart, hourPart, domPart, monthPart, dowPart] = [single(minute), single(hour), single(dom), single(month), single(dow)];
	if (!minutePart || !hourPart || !domPart || !monthPart || !dowPart) {
		return { reason: "the cron's fields carry lists or ranges — the scheduler's classes carry one time, one day, or a step, not several", tz };
	}
	const pad = (n) => String(n).padStart(2, "0");
	const minuteFixed = minutePart.value != null;
	const minuteStep = minutePart.step ?? null;
	const minuteAny = minutePart.value == null && minuteStep == null;
	const hourFixed = hourPart.value != null;
	const hourStep = hourPart.step ?? null;
	const hourAny = hourPart.value == null && hourStep == null;
	const domFixed = domPart.value != null;
	const domStep = domPart.step ?? null;
	const monthFixed = monthPart.value != null;
	const monthStep = monthPart.step ?? null;
	const dowFixed = dowPart.value != null;
	const dowStep = dowPart.step ?? null;
	// Calendar-day and annual shapes: the scheduler's monthly class pairs
	// an ordinal weekday, never a fixed date, and nothing schedules by
	// year — never guessed into a different recurrence.
	if (monthFixed || monthStep || domFixed || domStep || dowStep) {
		return { reason: "the cron's day/month fields carry a fixed calendar day, a step, or a weekday step — the scheduler's classes carry none of those forms, so it was not converted rather than guessed", tz };
	}
	if (hourFixed && minuteFixed) {
		const time = `${pad(hourPart.value % 24)}:${pad(minutePart.value % 60)}`;
		if (dowFixed) return { spec: { class: "weekly", weekday: dowPart.value % 7, time }, tz };
		return { spec: { class: "daily", time }, tz };
	}
	if (hourFixed && minuteStep != null) {
		return { reason: `the cron repeats every ${minuteStep} minute${minuteStep === 1 ? "" : "s"} inside one hour — the interval class counts whole hours from its write moment, and the import does not guess a different recurrence`, tz };
	}
	if (hourStep != null && minuteFixed && minutePart.value === 0) {
		return { spec: { class: "interval", hours: hourStep }, tz };
	}
	if (hourStep != null && minuteFixed && minutePart.value !== 0) {
		return { reason: `the cron fires part-past the hour (minute ${minutePart.value}) every ${hourStep} hours — the interval class anchors at its write moment and cannot carry that minute mark, and the import does not guess it away`, tz };
	}
	if (hourStep != null && (minuteStep != null || minuteAny)) {
		return { reason: `the cron repeats through the minute field across stepping hours — the interval class carries whole-hour steps only, so it was not converted rather than guessed`, tz };
	}
	if (hourAny && minuteStep != null) {
		return { spec: { class: "interval", hours: Math.round((60 / minuteStep) * 100) / 100 }, tz };
	}
	if (hourAny && minuteFixed && minutePart.value === 0) {
		return { spec: { class: "interval", hours: 1 }, tz };
	}
	if (hourAny && minuteFixed && minutePart.value !== 0) {
		return { reason: `the cron fires part-past the hour (minute ${minutePart.value}) on every hour — the interval class anchors at its write moment and cannot carry that minute mark, and the import does not guess it away`, tz };
	}
	if (hourAny && minuteAny) {
		return { spec: { class: "interval", hours: 1 / 60 }, tz };
	}
	return { reason: "the cron's shape has no matching form in this hub's scheduler's classes — it was not converted rather than guessed", tz };
}

/**
 * One cron row's instruction material — the text the job carries verbatim.
 * @returns {string | null}
 */
function instructionOf(raw) {
	const candidates = [raw?.prompt, raw?.instruction, raw?.message, raw?.text, typeof raw?.action === "string" ? raw.action : null, raw?.action?.payload?.instruction, raw?.action?.payload?.message];
	for (const candidate of candidates) {
		if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
	}
	return null;
}

/** One cron row's title — its own name when carried, else the instruction's leading words (the engine's own title law, never invented). */
function titleOf(raw) {
	const name = typeof raw?.name === "string" ? raw.name.trim() : typeof raw?.title === "string" ? raw.title.trim() : typeof raw?.label === "string" ? raw.label.trim() : "";
	if (name) return name.slice(0, 80);
	const instruction = instructionOf(raw) ?? "";
	const lead = instruction.split(/[.!?;\n]/)[0]?.trim() ?? "";
	return (lead || instruction).slice(0, 40).trim();
}

/**
 * The workspace's member-authored crons → the structural job rows, the
 * dream/machinery exclusions, and the never-guessed flags. Sources of
 * record: the parsed JSON records' own scheduled-items collections (the
 * `crons`-class keys — never the runtime's trigger-machinery paths,
 * which stay excluded), plus a classic crontab-format text file at any
 * depth. Dream names and machinery names classify on the row's own name —
 * the exclusion rulings ride the ledger; the rest map structurally.
 * @param {Array<{ name: string, value: object }>} parsed the zip's JSON records
 * @param {Array<{ name: string, text: string }>} files the layout-normalized zip entries
 * @returns {{ jobRows: Array<{ title: string, instructions: string, spec: object, tz: string | null, kind: "scheduled" }>, exclusions: Array<{ subject: string, reason: string, class: "dream" | "machinery" }>, flags: Array<{ subject: string, reason: string }> }}
 */
export function composeJobsFromWorkspace(parsed = [], files = []) {
	const raws = [];
	for (const { value, name } of Array.isArray(parsed) ? parsed : []) {
		if (!value || typeof value !== "object") continue;
		for (const key of CRON_ROW_KEYS) {
			const block = value[key];
			if (Array.isArray(block)) {
				for (const row of block) raws.push({ origin: `${name}#${key}`, row });
			} else if (block && typeof block === "object") {
				for (const [id, row] of Object.entries(block)) {
					raws.push({ origin: `${name}#${key}.${id}`, row, ...(typeof row !== "object" ? { bareText: row } : {}) });
				}
			}
		}
	}
	for (const file of Array.isArray(files) ? files : []) {
		const path = String(file?.name ?? "").replaceAll("\\", "/");
		const base = path.split("/").pop() ?? "";
		if (!CRONTAB_BASENAME.test(base)) continue;
		raws.push({ origin: path, crontab: String(file?.text ?? "") });
	}
	const jobRows = [];
	const exclusions = [];
	const flags = [];
	const seenTitles = new Set();
	for (const { origin, row, bareText, crontab } of raws) {
		const rowsOf = crontab != null ? crontabRowsOf(crontab) : [row ?? (bareText != null ? { prompt: String(bareText) } : null)];
		for (const raw of rowsOf) {
			if (!raw || typeof raw !== "object") continue;
			const title = titleOf(raw);
			const subject = title || origin;
			const key = title.toLowerCase() || origin.toLowerCase();
			if (seenTitles.has(key)) continue; // the same scheduled item named twice in the source rides once
			seenTitles.add(key);
			const dreamy = typeof title === "string" && title && DREAM_CRON_TITLE_RE.test(title);
			const machinery = MACHINERY_CRON_TITLE_PATTERNS.some((pattern) => pattern.test(title));
			if (dreamy) {
				exclusions.push({
					subject,
					reason: `their old scheduled item “${title}” is the old agent's dream kind — the hub has no dream job (no driftless equivalent), so nothing of it moved.`,
					class: "dream",
				});
				continue;
			}
			if (machinery) {
				exclusions.push({
					subject,
					reason: `their old scheduled item “${title}” was the old agent's own maintenance machinery — its internal plumbing never migrates, so nothing of it moved.`,
					class: "machinery",
				});
				continue;
			}
			const mapped = mappedScheduleOf(raw, null);
			const instructions = instructionOf(raw);
			if (mapped.reason || !instructions) {
				if (!instructions) flags.push({ subject, reason: `their old scheduled item “${subject}” carries no instruction to run — there was nothing to move, and nothing was invented.` });
				else flags.push({ subject: `${subject} (${String(raw?.cron ?? raw?.schedule ?? raw?.spec ?? raw?.when ?? raw?.interval ?? "").trim()})`, reason: `their old scheduled item “${subject}” has a schedule this hub's scheduler has no matching form for${mapped.reason ? ` — ${mapped.reason}` : ""}.` });
				continue;
			}
			jobRows.push({
				title,
				instructions,
				spec: mapped.spec,
				tz: mapped.tz,
				kind: "scheduled",
			});
		}
	}
	return { jobRows, exclusions, flags };
}

/** A crontab-format file's structural rows: the TZ= zone line applies to the lines below it; each 5-field line's trailing text is the instruction; comments and blanks never convert. */
function crontabRowsOf(text) {
	const rows = [];
	let tz = null;
	for (const line of String(text ?? "").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const zone = trimmed.match(/^TZ\s*=\s*(\S+)$/i);
		if (zone) {
			tz = zone[1];
			continue;
		}
		const fields = trimmed.split(/\s+/);
		const schedule = fields.slice(0, 5).join(" ");
		const instruction = fields.slice(5).join(" ").trim();
		rows.push({ cron: schedule, prompt: instruction, ...(tz ? { tz } : {}) });
	}
	return rows;
}

// ── PORCH-276 (the topic and drift analysis at migration, Brian,
// Dec 18, 2026: "migrated history never lands unorganized" + the
// fallback-order ruling: "if conversation is over 30 turns and it's over
// multiple days, and no topics are derived via LLM, split via date" /
// "If all in one date, try the LLM again clarifying what to do"). The
// segment pass's bounded read, prompt, verdict parser, and the
// date-driven fallback. Pure like everything above: no stores, no audit,
// no inference calls — the migration service composes the pass through
// the ONE profile-routed inference seam and resolves every failure
// through the ruled shape-aware order.

/** The shape-aware pass's bounded read: a session above either cap rides the "oversized" fallback class directly (the Dec 18 ruling names "too large" a fallback case). */
export const TOPIC_SEGMENT_ENTRY_LIMIT = 200;
export const TOPIC_SEGMENT_CHAR_LIMIT = 60000;
/** The per-entry excerpt bound the pass reads (the machinery pass's bounded read, mirrored). */
export const TOPIC_INPUT_EXCERPT_LIMIT = 240;
/** The landed topic title and summary bounds (the runtime's summary clamp, mirrored so the artifact carries the stored shape). */
export const TOPIC_TITLE_LIMIT = 80;
export const TOPIC_SUMMARY_LIMIT = 400;

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The plain family-language date of record (UTC, from the entries' own timestamps) — "October 12, 2026"; null when the timestamp parses to nothing. */
export function plainDateOf(iso) {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return null;
	return `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/** The day key of record (UTC) — "2026-10-12"; null when the timestamp parses to nothing. */
function utcDayOf(iso) {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return null;
	return date.toISOString().slice(0, 10);
}

/**
 * The date-range group title of record: one active day names that day
 * ("October 12, 2026"); adjacent active days in one month group as one
 * range ("October 12–14, 2026"); a range crossing months names both ends
 * ("October 12 – November 3, 2026"). Titles derive from dates only —
 * never from machinery text, never "new conversation".
 */
export function plainDateRangeOf(fromIso, toIso) {
	const from = new Date(fromIso);
	const to = new Date(toIso);
	if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null;
	const fromDay = `${MONTH_NAMES[from.getUTCMonth()]} ${from.getUTCDate()}`;
	const toDay = `${MONTH_NAMES[to.getUTCMonth()]} ${to.getUTCDate()}`;
	const fromYear = from.getUTCFullYear();
	const toYear = to.getUTCFullYear();
	if (fromYear !== toYear) return `${fromDay}, ${fromYear} – ${toDay}, ${toYear}`;
	if (from.getUTCMonth() !== to.getUTCMonth()) return `${fromDay} – ${toDay}, ${toYear}`;
	if (from.getUTCDate() === to.getUTCDate()) return `${fromDay}, ${toYear}`;
	return `${fromDay}–${to.getUTCDate()}, ${toYear}`;
}

/**
 * The shape-aware pass's bounded read: one row per entry (index, role,
 * UTC date, excerpt). Returns null when the session is oversized —
 * either cap exceeded ("too large" is the Dec 18 fallback class; the
 * pass never reads a dump).
 */
export function topicAnalysisRead(entries, { entryLimit = TOPIC_SEGMENT_ENTRY_LIMIT, charLimit = TOPIC_SEGMENT_CHAR_LIMIT, excerptLimit = TOPIC_INPUT_EXCERPT_LIMIT } = {}) {
	const list = Array.isArray(entries) ? entries : [];
	let chars = 0;
	for (const entry of list) chars += String(entry?.text ?? "").length;
	if (list.length > entryLimit || chars > charLimit) return null;
	return list.map((entry, index) => ({
		index,
		role: entry?.role ?? "user",
		date: utcDayOf(entry?.at) ?? "",
		text: String(entry?.text ?? "").replace(/\s+/g, " ").trim().slice(0, excerptLimit),
	}));
}

/**
 * The segment pass's prompt of record for one session's bounded read.
 * The clarified variant (the fallback-order ruling's one retry) states
 * what a topic is and what the pass must produce.
 * @param {Array<{index: number, role: string, date: string, text: string}>} rows
 * @param {{ clarified?: boolean }} [options]
 * @returns {string}
 */
export function topicSegmentPrompt(rows, { clarified = false } = {}) {
	const roster = (Array.isArray(rows) ? rows : [])
		.map((row) => `${row.index}. [${row.date}] ${row.role}: ${row.text}`)
		.join("\n");
	const clarifiedBlock = clarified
		? "\nA TOPIC is a stretch of the conversation about one distinct subject — planter care, a birthday, a troubleshooting problem — not a mechanical slice and not the whole conversation unless it truly covers one subject. The pass MUST produce at least one such topic segment. When the conversation covers one subject throughout, produce that one segment and name it from its subject — never a placeholder like \"general\" or \"new conversation\" or the conversation's date."
		: "";
	return [
		"You organize a family member's migrated conversation history into topics. Below is one conversation; every numbered line is one entry.",
		"",
		roster,
		"",
		"Produce JSON ONLY — a JSON array of topic segments, each {\"start\", \"end\", \"title\", \"summary\"}:",
		"- \"start\" and \"end\" are the numbered entries, zero-based and inclusive; segments list in order, contiguous, together covering every entry; a segment carries at least one entry.",
		`- "title": plain family language naming that stretch's own subject, at most ${TOPIC_TITLE_LIMIT} characters, derived from what was actually said.`,
		`- "summary": one to three sentences, at most ${TOPIC_SUMMARY_LIMIT} characters, summarizing what was said in that stretch.`,
		"- Never invent what was not said, and never use the conversation's date as a title when its content names one.",
		clarifiedBlock,
	];
}

/**
 * The segment pass's verdict parser: pulls the JSON segment rows out of
 * the response, screens each title through the caller's machinery screen
 * (machinery text never names or titles a topic), then repairs the
 * surviving rows into a contiguous, order-preserving, full-coverage
 * segmentation (an uncovered head folds into the first segment, an
 * uncovered tail into the last; same-titled adjacent rows merge).
 * Returns [] when nothing usable was derived.
 * @param {unknown} text the inference response
 * @param {number} entryCount the session's entry count
 * @param {((candidate: string) => boolean) | null} [screen]
 * @returns {Array<{start: number, end: number, title: string, summary: string}>}
 */
export function parseTopicSegments(text, entryCount, screen = null) {
	const count = Math.max(0, Math.floor(Number(entryCount) || 0));
	if (!count || typeof text !== "string") return [];
	const open = text.indexOf("[");
	const close = text.lastIndexOf("]");
	if (open === -1 || close <= open) return [];
	let rows;
	try {
		rows = JSON.parse(text.slice(open, close + 1));
	} catch {
		return [];
	}
	if (!Array.isArray(rows)) return [];
	const candidates = [];
	for (const row of rows) {
		if (!row || typeof row !== "object" || Array.isArray(row)) continue;
		const start = Number(row.start);
		const end = Number(row.end);
		if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) continue;
		const title = String(row.title ?? "").replace(/\s+/g, " ").trim().slice(0, TOPIC_TITLE_LIMIT);
		if (!title) continue;
		if (screen && screen(title)) continue;
		candidates.push({ start, end, title, summary: String(row.summary ?? "").replace(/\s+/g, " ").trim().slice(0, TOPIC_SUMMARY_LIMIT) });
	}
	if (!candidates.length) return [];
	candidates.sort((a, b) => a.start - b.start || a.end - b.end);
	const segments = [];
	let cursor = 0;
	for (const row of candidates) {
		if (row.end < cursor) continue;
		// An uncovered head folds into the first segment; a covered prefix
		// clamps forward from the cursor.
		const start = segments.length === 0 ? 0 : Math.max(row.start, cursor);
		const end = Math.min(row.end, count - 1);
		if (end < start) continue;
		const last = segments[segments.length - 1];
		if (last && last.title.toLowerCase() === row.title.toLowerCase()) {
			last.end = Math.max(last.end, end);
		} else {
			segments.push({ start, end, title: row.title, summary: row.summary });
		}
		cursor = segments[segments.length - 1].end + 1;
		if (cursor >= count) break;
	}
	if (!segments.length) return [];
	if (cursor < count) segments[segments.length - 1].end = count - 1;
	return segments;
}

/**
 * The date-driven fallback of record (Brian, Dec 18, 2026: "we should
 * fall back to date driven topics"): entries group into date ranges —
 * each run of consecutive active days is one topic — with plain date
 * titles and date-derived summaries, ordered and readable. Never a blob,
 * never machinery text, never "new conversation".
 * @param {Array<{at: string}>} entries
 * @returns {Array<{start: number, end: number, title: string, summary: string}>}
 */
export function dateTopicSegments(entries) {
	const list = Array.isArray(entries) ? entries : [];
	const groups = [];
	for (const [index, entry] of list.entries()) {
		const day = utcDayOf(entry?.at);
		if (!day) continue;
		const last = groups[groups.length - 1];
		const lastDay = last ? utcDayOf(list[last.end]?.at) : null;
		const previousDay = toDayKey(dayMs(day) - 86_400_000);
		if (last && (lastDay === day || lastDay === previousDay)) last.end = index;
		else groups.push({ start: index, end: index });
	}
	return groups.map((group) => {
		const from = list[group.start]?.at ?? "";
		const to = list[group.end]?.at ?? "";
		const title = plainDateRangeOf(from, to) ?? plainDateOf(from) ?? "their conversation";
		const span = group.end - group.start + 1;
		const multiDay = utcDayOf(from) !== utcDayOf(to);
		const summary = `${span} ${span === 1 ? "message" : "messages"} ${multiDay ? "from" : "on"} ${title}`;
		return { ...group, title, summary };
	});
}

/** The day key's epoch-day ms. */
function dayMs(day) {
	return new Date(`${day}T00:00:00.000Z`).getTime();
}

/** The day key of an epoch-day ms. */
function toDayKey(ms) {
	return new Date(ms).toISOString().slice(0, 10);
}

// ── PORCH-285 (loop-grade summarization + keep-in-memory on migrated
// topics, Brian, Dec 19, 2026: "we need to use the same topic
// summarization and 'keep in memory' logic as the loop"). The windowing
// and prompt helpers of the migration's two landing passes: the
// summarization pass composes the SAME transcript shape the loop's JIT
// summarizer composes over windows, each window inside the segment
// pass's bounded-read class (an oversized session stops the single-pass
// attempt, never summarization itself), and the curation pass lands the
// loop's KEEP verdict through the runtime's curation machinery. Pure:
// no stores, no audit, no inference calls.

/**
 * The summarization pass's windowing of record: one row per entry in the
 * SAME shape as the segment pass's bounded read, split into as many
 * windows as the bounded-read class requires — each window carries at
 * most entryLimit rows and at most charLimit characters (accounted on
 * the raw entry text exactly like topicAnalysisRead counts), and every
 * window carries at least one row (a single entry over the char cap is
 * still read, excerpted — the bounded read never empties).
 * @param {Array<{at: string, text: string, role: string}>} entries
 * @param {{ entryLimit?: number, charLimit?: number, excerptLimit?: number }} [options]
 * @returns {Array<Array<{index: number, role: string, date: string, text: string}>>}
 */
export function topicSummaryWindows(entries, { entryLimit = TOPIC_SEGMENT_ENTRY_LIMIT, charLimit = TOPIC_SEGMENT_CHAR_LIMIT, excerptLimit = TOPIC_INPUT_EXCERPT_LIMIT } = {}) {
	const list = Array.isArray(entries) ? entries : [];
	const rows = list.map((entry, index) => ({
		index,
		role: entry?.role ?? "user",
		date: utcDayOf(entry?.at) ?? "",
		text: String(entry?.text ?? "").replace(/\s+/g, " ").trim().slice(0, excerptLimit),
	}));
	const windows = [];
	let window = [];
	let chars = 0;
	for (const row of list.length ? rows : []) {
		const cost = String(list[row.index]?.text ?? "").length;
		if (window.length && (window.length >= entryLimit || chars + cost > charLimit)) {
			windows.push(window);
			window = [];
			chars = 0;
		}
		window.push(row);
		chars += cost;
	}
	if (window.length) windows.push(window);
	return windows;
}

/**
 * The summarization pass's prompt of record for one window: the SAME
 * transcription the loop composes over a live topic's rows (migration
 * service asks the member's assigned profile with the runtime's own
 * SUMMARIZER_LAW verbatim), no dates, no indices, no machinery framing.
 * @param {string} topicName the landed topic's name
 * @param {Array<{role: string, text: string}>} rows one window's rows
 * @returns {string} the user message content
 */
export function topicMemoryPrompt(topicName, rows) {
	const transcript = (Array.isArray(rows) ? rows : [])
		.map((row) => (row.role === "user" ? `the member said: ${row.text}` : row.role === "tool" ? `a tool answered: ${row.text}` : `you answered: ${row.text}`))
		.join("\n");
	return `Topic name: ${JSON.stringify(topicName)}\n\nTranscript:\n${transcript}`;
}

/**
 * The windowed topic summary's composition of record: the windows'
 * summaries joined (the loop's own two-to-four-sentence shape per
 * window), clamped to the summary bound of record — the same word-
 * boundary clamp the runtime's PORCH-271 law carries, at the migration
 * composition's TOPIC_SUMMARY_LIMIT.
 * @param {string[]} windowSummaries
 * @returns {string} the composed summary ("" when nothing was derived)
 */
export function composeTopicSummary(windowSummaries) {
	return clampTopicSummaryText((Array.isArray(windowSummaries) ? windowSummaries : []).filter((s) => typeof s === "string" && s.trim()).join(" "), TOPIC_SUMMARY_LIMIT);
}

/**
 * The windowed KEEP verdict's composition of record: the window verdicts
 * ride the loop's own inference judgment — the topic carries material
 * worth remembering when ANY window's analysis says yes (the inference
 * decides per window slice; this is the aggregation of the verdicts, not
 * a recency or default heuristic, which the mechanism ruling retires).
 * @param {(boolean | null)[]} windowKeeps
 * @returns {{ verdict: boolean | null, verdicts: number }} the composed
 *   verdict (null when no window carried a KEEP line) and how many
 *   windows returned a readable verdict at all
 */
export function composeTopicKeep(windowKeeps) {
	const verdicts = (Array.isArray(windowKeeps) ? windowKeeps : []).filter((keep) => keep === true || keep === false);
	return { verdict: verdicts.includes(true) ? true : verdicts.length ? false : null, verdicts: verdicts.length };
}
