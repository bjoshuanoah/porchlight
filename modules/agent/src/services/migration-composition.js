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
