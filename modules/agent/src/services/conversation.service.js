/**
 * The member conversation service (PORCH-165). The member's agent
 * conversation IS the runtime memory stream — ONE AgentRuntime session per
 * service, its inference seam exactly the profile router (composition seam
 * 1), its storage seam the injected per-member backend over the hub's own
 * store (the SAME stream a migration import writes; no parallel chat
 * store, ever).
 *
 * Never silent: a provider degradation rethrows the router's typed,
 * family-facing verdict — the user's message stays in the stream (the
 * honest record) and the POST names the state rather than pretending.
 * The agent entity is a prerequisite: before the member names their agent,
 * the conversation refuses with E_AGENT_REQUIRED — never a nameless
 * surrogate.
 *
 * Live fan-out rides the injected emit seam (closed vocabulary):
 *   - `conversation.entry` {did, session, entry} — the member's OWN did key only
 *     (client routing for multi-session fan-out; never another member's
 *     data), with the settled memory entry of record; `session` names the
 *     conversation (a runtime session on the member's memory stream,
 *     PORCH-172) the entry belongs to;
 *   - `conversation.token` {did, session, turnId, delta} — one per streamed delta;
 *   - `conversation.tool` {did, session, turnId, entry} (PORCH-168) — one per tool
 *     entry the runtime loop appends as it executes: successes AND hub-side
 *     refusals, so the pane renders the turn's real tool activity live
 *     (refusals render their plain language inline);
 *   - `conversation.state` {did, session, turnId, provenance} — the settle state of
 *     record (provider/class/model of what actually answered); PORCH-280
 *     (pair 15) carries the turn's context measurement summary additively
 *     on the same settle frame (`context`: counts, labels, and shares
 *     only — never a prompt content string; the pane caches it as the
 *     gauge's last-turn summary);
 *   - `conversation.label` {did, session, label, namedBy} (PORCH-172) — the
 *     conversation's label of record when the agent names it from its first
 *     exchange or the member renames it; every subscribed session of the
 *     member learns the name live;
 *   - `conversation.topic` {did, session, topic} (PORCH-176) — a topic of the
 *     member's stream appeared or changed (a turn's topic created or counted,
 *     a remember/set-down landing anywhere): topic identity beside session
 *     identity; the member surfaces re-read their topics of record from the
 *     one store on arrival.
 *   - `conversation.delete` {did, session} (PORCH-288) — the member deleted
 *     the conversation (confirm-then-delete, member-only, complete removal):
 *     every subscribed surface of the member drops the row live (the
 *     conversation list, the projects panel) with no reload; the open pane
 *     follows its entry law (it picks up the member's other live
 *     conversation — never a blank pane), and the deleted id resolves
 *     nowhere after (deep links included).
 *   - `agent.renamed` (PORCH-184) — the member renamed their agent (the
 *     entity of record moved): the member's surfaces render the new name
 *     live (nav item, header) and the agent's standing context carries it
 *     from the next turn (the identity line recomposes per turn).
 * Envelopes carry content only: no endpoint addresses, tokens, refs, other
 * members' keys.
 */
import { randomUUID } from "node:crypto";
import { AgentRuntime, MemberStore, SESSION_DEFAULT, WAKE_TRIGGER_KIND, triggerEnvelopeNote } from "@porchlight/agent-runtime";
import { isMachineryTitle } from "@porchlight/shared/title-hygiene";
import { fail } from "./errors.js";
import { agentProjection } from "./agents.service.js";
import { topicProjection } from "./memory.service.js";
import { CONTEXT_BACKBONE_CAP, clipBlockCopy, TOPIC_SUMMARY_TOPIC_CAP_CHARS } from "./context-budget.service.js";
import { BACKBONE_TOOL_NAMES } from "../tools/backbone-tools.js";
import { MAX_TURN_MEDIA_ITEMS, postReferencesOf, turnMediaRowsOf, visionNotesOf, subjectAskOf, subjectNotesOf, IMAGE_MEMORY_NOTES_LAW } from "./vision.js";

/**
 * PORCH-229 (pair 9): the skill library's on-demand load tool of record
 * (modules/agent/src/tools/skills-tools.js carries the implementation).
 * Skills are loaded, never executed: a load's body rides the load tool's
 * result into the acting turn's context alone, and NO activity row rides
 * it either live (the onTool/onEvent fan-out drops it below) or in the
 * settled payload (the toolEntries filter drops it below). The memory
 * stream still records the load (the turn's context needs the body).
 */
const SKILL_LOAD_TOOL = "skill_load";

/**
 * PORCH-168: the honest-capability law of record — the standing context
 * every conversation turn rides. It names no capability set (advertisement
 * derives ONLY from the live registry verdicts a tool call returns): the
 * agent states what it can actually reach, admits an unconnected home
 * honestly, and never narrates a result no tool produced. Family language:
 * no system internals, no scope strings.
 */
export const CAPABILITY_LAW = [
  "Your reach into the home comes only from the Porchlight home tools, one real call at a time.",
  "Never claim you looked at, changed, or reached anything in the home unless a home tool actually answered during this conversation — and never invent a result.",
  "When asked what you can see or do around the home, call a home tool and answer from its live answer or refusal. If nothing is reachable, say exactly that.",
].join(" ");

const STORE_NOT_WIRED =
  "Agent conversation storage is not wired on this hub yet — the hub did not connect its member store. Nothing was stored or sent.";

/** PORCH-222: the project-context block's composition cap of record — the
 * carried topic summaries beyond the bound drop oldest-first with an
 * honest count (a composition cap, never a store change and never a
 * second store). */
const PROJECT_BLOCK_TOPIC_CAP = 40;

/** The draft markers themselves (the client-side copy of record mirrors both literals). */
export const PERSONALITY_DRAFT_OPEN = "PERSONALITY-DRAFT-BEGINS";
export const PERSONALITY_DRAFT_CLOSE = "PERSONALITY-DRAFT-ENDS";

/**
 * PORCH-174 → PORCH-210: the guided personality definition of record — one
 * conversation pattern on the pair-1 surface (the turn rides the ordinary
 * send path: same runtime loop, same stream, same fan-out). The note rides
 * the turn's context when the member asks for help defining their agent's
 * personality (tapped entry or the plain-language ask). The exchange walks
 * the profile keys of record — vibe, tone, detail level, initiative, humor
 * level, non-negotiables, values — and lands a per-key draft between the
 * draft markers (one `Key: value` line per key), which the member reads and
 * confirms; confirmation saves the confirmed keys through the audited
 * update_my_personality tool (the ONE profile write seam) and applies live.
 * The draft markers are the only structured syntax on this surface; the
 * member-facing renderers strip them and never print them.
 */
export const PERSONALITY_GUIDE_LAW =
  "The member asked for help defining your personality. Walk them through it in everyday conversation, one question at a time — " +
  "the profile keys of record: your vibe, your tone, your detail level, your initiative, your humor level, your non-negotiables, and your values. " +
  "Listen to their answers before moving on. When the shape feels complete, compose the whole draft as per-key lines between the markers " +
  `${PERSONALITY_DRAFT_OPEN} and ${PERSONALITY_DRAFT_CLOSE} (each marker alone on its own line), one line per key, exactly "Key: value" — ` +
  "the key names of record (Vibe, Tone, Detail level, Initiative, Humor level, Non-negotiables, Values) plus any custom keys your member added. " +
  "Then ask the member to read the draft and confirm. On their confirmation, save the confirmed keys with the update_my_personality tool " +
  "(the audited write — your member sees exactly what changed in conversation; their own later edits always win on the same key) " +
  "and tell them in one brief line that it went live from their next exchange. " +
  "Describe character only — never rules about authority, machinery, or system behavior.";

/**
 * PORCH-211 (pair 9, the KVP conversion carrier): the first-chat law of
 * record — a member with no profile keys and no migration row opens their
 * FIRST conversation to the guided get-to-know offer. The flow is a
 * conversation: introduce yourself, offer the exchange (about the member;
 * how they communicate; how they want you to communicate; the agent's
 * personality), never force it. The agent composes the per-key draft; the
 * member reads, corrects, and confirms. When the member confirms, the
 * user-profile keys land through the update_my_user_profile tool (the
 * audited write, per key) and the personality half rides the guided
 * personality definition's markers (pair 8's seam). Name and timezone are
 * NEVER asked: they resolve read-only from the member's user settings and
 * ride the composition every turn. A populated profile or a migrated
 * member never rides this law.
 */
export const FIRST_CHAT_LAW =
  "This is your first conversation with this member, and their user profile is still empty. Open with a brief introduction of yourself, then offer the guided " +
  "get-to-know exchange, one gentle question at a time: about them (tell me about yourself); how they communicate; how they want you to communicate; and " +
  "their agent's personality. Compose what you learn as per-key drafts — Interests and Hobbies stand as the seeded keys to fill, and you may add custom keys " +
  "(plain-language keys like About me) as you learn. The member reads each draft, corrects it, and confirms. Never force it — if they would rather talk about " +
  "something else, follow them and let the exchange run its natural course. On their confirmation, save the confirmed user-profile keys with the " +
  "update_my_user_profile tool (per key — the audited write; the member's own later edits always win) and tell them in one brief line that it saved. " +
  "NEVER ask your member for their name or their timezone — both resolve read-only from their settings and ride your context already. " +
  "For the personality half, the guided personality definition's markers and flow apply (walk them through it whenever they want it).";

/**
 * PORCH-205 (pair 10): the goal directive grammar of record — the member
 * sets goals in conversation via the /goal-class directive, and
 * turn-composition parses it against the active conversation (one
 * deterministic detection point, never a model judgment that could
 * activate a goal the member never asked for). Three conservative forms:
 * the slash command ("/goal …"), the possessive statement ("my goal is
 * …"), and the explicit set phrasing ("set a goal …", requiring the set
 * verb with "goal" as its object). Anything else stays an ordinary
 * message — the agent may discuss goals, but only these forms create one.
 */
export const GOAL_DIRECTIVE = /^\s*(?:\/goal\b|(?:my|our)\s+goal\s+is\b|(?:set|start|create|make)\s+(?:a|an|the)?\s*(?:new\s+)?goal\b)/i;

/**
 * PORCH-205: the proposal-confirmation grammar of record — a staged agent
 * proposal activates ONLY on the member's explicit confirmation in the
 * conversation that carried it (nothing activates unconfirmed). Both the
 * confirm intent and the word "goal" must ride the same line (near each
 * other), so an ordinary yes never activates a goal the member was
 * confirming something else about.
 */
export const GOAL_CONFIRM = /\b(?:confirm|confirmed|accept(?:ed)?|adopt(?:ed)?|approve[d]?|go ahead|do it|yes|yep|that works?|sounds good)\b[^\n]{0,120}?\bgoal\b|\bgoal\b[^\n]{0,120}?\b(?:confirm|confirmed|accept(?:ed)?|adopt(?:ed)?|approve[d]?|go ahead|do it|yes|yep)\b/i;

/** The cross-session scope words (the member's own scoping vocabulary). */
const GOAL_SCOPE_CROSS = /\b(?:cross-?\s?session|every\s+(?:conversation|session|chat)|all\s+(?:conversations|sessions|chats)|from\s+now\s+on|forever|for\s+good|always|long-?term|ongoing)\b/i;
/** The session scope words (bounded to the active conversation). */
const GOAL_SCOPE_SESSION = /\b(?:just\s+|only\s+)?(?:(?:this|the\s+current|the\s+whole)\s+(?:conversation|session|chat)|for\s+(?:this|the)\s+(?:conversation|session|chat)|while\s+(?:we(?:'re)?|i(?:'m|\s+am))\s+(?:in|during)\s+(?:this|the)\s+(?:conversation|session|chat))\b/i;

/**
 * Parse ONE goal directive's words: the objective and completion
 * condition from the member's own words, the scope from their scoping
 * vocabulary. [Assumed, per TS 10 "scoped per the member's words"]:
 * scoping words choose the scope; no scoping words default to
 * cross-session (Brian's example — "My goal is to get the user to say
 * 'underwear'" — is named the cross-session example of record);
 * a completion clause ("until/when …") splits the condition from the
 * objective, and without one the condition of record is the objective's
 * own words ("met when <objective>").
 * @returns {{ objective: string, completionCondition: string, scope: string }}
 */
export function parseGoalDirective(text) {
  const stripped = text
    .replace(/^\s*\/goal\b/i, "")
    .replace(/^\s*(?:my|our)\s+goal\s+is\b/i, "")
    .replace(/^\s*(?:set|start|create|make)\s+(?:a|an|the)?\s*(?:new\s+)?goal\b/i, "")
    .replace(/^\s*(?:new\s+)?goal\s*[:-]\s*/i, "")
    .replace(/^\s*(?:\s*(?:is|:|—|-|,))?\s*/, "")
    .replace(/^to\s+/i, "")
    .trim();
  if (!stripped) {
    throw new Error("Say what the goal is after '/goal' — an empty goal is not a directive.");
  }
  const conditionSplit = stripped.match(/\b(?:until|done when|complete when|consider (?:it )?(?:done|achieved|met) when|when)\b\s*(.*)$/i);
  let objective = stripped;
  let completionCondition = "";
  if (conditionSplit) {
    objective = stripped.slice(0, conditionSplit.index ?? stripped.length).trim();
    completionCondition = (conditionSplit[1] ?? "").replace(/^[\s,;:—-]+/, "").trim();
  }
  if (completionCondition && !objective) {
    throw new Error("The goal needs its objective before its completion clause — say what you are going for, then the condition.");
  }
  if (!completionCondition) {
    completionCondition = objective.replace(/^\W+/, "").replace(/[.!?]+$/, "");
  }
  let scope = "cross-session";
  for (const re of [GOAL_SCOPE_SESSION, GOAL_SCOPE_CROSS]) {
    for (const match of stripped.match(new RegExp(re.source, "gi")) ?? []) {
      scope = re === GOAL_SCOPE_SESSION ? "session" : "cross-session";
      const escaped = match.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      objective = objective.replace(new RegExp(`[,;]?\\s*${escaped}[.!?]*\\s*`, "i"), " ");
      completionCondition = completionCondition.replace(new RegExp(`[,;]?\\s*${escaped}[.!?]*\\s*`, "i"), " ");
    }
  }
  objective = objective.replace(/\s{2,}/g, " ").replace(/^[\s,;:—-]+|[\s,;:—-]+$/g, "").replace(/[.!?]+$/, "");
  completionCondition = completionCondition.replace(/\s{2,}/g, " ").replace(/^[\s,;:—-]+|[\s,;:—-]+$/g, "").replace(/[.!?]+$/, "");
  if (!objective) {
    throw new Error("The goal needs its objective — say what you are going for.");
  }
  return { objective, completionCondition, scope };
}

/**
 * PORCH-314 (the never-silent record-seam degradation): classify a storage-seam
 * write failure — the out-of-range record write (the bson/driver bound family:
 * RangeError ERR_OUT_OF_RANGE "offset out of range") and the BSON size-bound
 * family the driver raises past the 16,777,216-byte document limit. These
 * compose as their own NAMED degradation (E_RECORD_SEAM) on the member's pane
 * with plain family language: the raw driver copy (the leaked ERR_OUT_OF_RANGE
 * "The value of \"offset\" is out of range…" block of record) never renders,
 * and the real failure detail rides the runtime's audit trail instead.
 * @param {unknown} failure the thrown compose failure
 * @returns {{ code: string, message: string } | null} the named record-seam
 *   degradation, or null when the failure is of another family
 */
export function classifyRecordSeam(failure) {
  if (!failure || typeof failure !== "object") return null;
  const code =
    typeof failure.code === "string" ? failure.code : typeof failure.cause?.code === "string" ? failure.cause.code : null;
  const message = typeof failure.message === "string" ? failure.message : "";
  const outOfRange = failure.name === "RangeError" && (code === "ERR_OUT_OF_RANGE" || /out of range/i.test(message));
  const sizeBound = /BSONObjectTooLarge|object to serialize too large|maximum( allowed)? document|exceeds maximum size/i.test(message);
  if (!outOfRange && !sizeBound) return null;
  return {
    code: "E_RECORD_SEAM",
    message:
      "Your agent composed this turn but could not save its tool activity to the conversation's record — one record exceeded what the conversation's memory store can hold (E_RECORD_SEAM). Your message stays on this conversation's record; sending it again is safe. Nothing was saved as a reply.",
  };
}

/** Extract the last complete drafted personality section from a turn's reply. */
export function personalityDraftOf(text) {
  if (typeof text !== "string") return null;
  const spans = [...text.matchAll(new RegExp(`${PERSONALITY_DRAFT_OPEN}([\\s\\S]*?)${PERSONALITY_DRAFT_CLOSE}`, "g"))];
  const last = spans.at(-1)?.[1];
  return last ? last.trim() : null;
}

/** Remove the draft markers (and any marker run) from rendered text — internals render nowhere. */
export function stripPersonalityDrafts(text) {
  if (typeof text !== "string") return text;
  return text
    .replace(new RegExp(`${PERSONALITY_DRAFT_OPEN}[\\s\\S]*?${PERSONALITY_DRAFT_CLOSE}`, "g"), "")
    .replace(new RegExp(`${PERSONALITY_DRAFT_OPEN}|${PERSONALITY_DRAFT_CLOSE}`, "g"), "")
    .trim();
}

/** The plain-language ask of record (ac-1): a member typing anything in
 * this family rides the guided law without any client flag. Deliberately
 * narrow to the define-my-agent family — a passing mention of the word
 * never rewrites the turn.
 */
export const PERSONALITY_INTENT = /(?:help me|let's|lets|can we|i want to|i'd like to|help)\s+(?:.*\s+)?define (?:my|the) agent'?s personality|^help me define my agent|define (?:my|the) agent'?s personality/i;

/**
 * PORCH-194: the browser-timezone note of record — the client's own zone
 * name (the device's Intl resolution) riding every turn it is sent with,
 * a context note only (never a stored profile, never a schedule guess):
 * a scheduled job the member asks for interprets in this zone.
 */
export const THE_BROWSER_TIMEZONE_NOTE = (timezone) =>
  `Context: the member's browser timezone is ${timezone} — a scheduled job they ask you to set interprets its schedule in that zone, and you carry that zone name in the job's timezone field.`;


/**
 * PORCH-172 pagination of record: history serving is page-bounded (the
 * full-fidelity stream is never compacted, so a long conversation reads one
 * bounded window — the oldest-first pages ride the client's `before`
 * cursor). The fetch-robustness family owns the transient posture
 * client-side; the server refuses only real limits, plainly.
 */
export const CONVERSATION_PAGE_DEFAULT = 100;
export const CONVERSATION_PAGE_MAX = 200;

/**
 * PORCH-172: the naming law the agent's first-exchange naming call rides —
 * a plain-language conversation name, family facing, nothing clever.
 */
export const NAMING_LAW =
  "When asked to name a conversation, reply with a short plain-language name (two to six everyday words) that captures its opening exchange. Reply with the name only — no quotes, no punctuation around it, no explanation.";

/**
 * PORCH-239 (pair 2, Brian Dec 17, the flat-structure correction): the
 * workspace browser renders the member's REAL paths as a standard folder
 * tree, so the agent's file composition organizes into real folder
 * structures within the member root. Guidance only — no enforced taxonomy
 * is invented anywhere, and the browser always shows reality as written.
 * The line composes fresh every turn at the standing-note seam (never a
 * memory or history write) so a rename or refresh never drops it.
 */
export const WORKSPACE_ORGANIZATION_LAW =
  "The member's workspace renders for them as a standard folder tree over your real file paths. When you create, update, or deliver workspace files, organize them into real folder structures inside their workspace — a folder per topic or project, named naturally (for example “snek/castles/report.html” instead of a loose pile of files in the root). When the conversation you are in belongs to one of their projects, file that project's deliverables under the project's own workspace directory — every project carries a directory named for it, and your context names its path when it applies. This is guidance, never a rule: there is no enforced taxonomy, and their browser shows reality exactly as written — so file things where they make sense, keep related files beside each other, and tell them where each landed file went.";

/** The session projection of record: family-facing fields, nothing internal.
 * `preview` (PORCH-182) is the conversation's last message line for the
 * sidebar's row — the caller's projection over the one store, never a
 * second read. */
export function sessionProjection(row, preview = null) {
  return row
    ? {
        id: row.id,
        label: row.label ?? null,
        createdAt: row.createdAt ?? null,
        updatedAt: row.updatedAt ?? null,
        ...(row.origin ? { origin: { session: row.origin.session, entry: row.origin.entry } } : {}),
        ...(preview ? { preview } : {}),
      }
    : null;
}

export class ConversationService {
  /**
   * @param {{
   *   inference: import("@porchlight/agent-runtime").InferenceProvider,
   *     The one profile-routed inference seam (built by the module's own
   *     createProfileInference over the hub's per-class providers).
   *   backend: import("@porchlight/agent-runtime").KeyValueBackend | null,
   *     The per-member storage seam of record (member:<did>:... keying).
   *     Null → the service fails closed: nothing is stored, nothing
   *     fetched — no parallel in-memory chat store pretends otherwise.
   *   agents: import("./agents.service.js").MemberAgentService,
   *   resolution: import("./resolution.service.js").ResolutionService,
   *   provenance: import("./provenance.service.js").ProvenanceService,
   *   tools?: object | null,
   *     The MCP-for-the-home registry when the hub wires it.
   *   authority?: ((memberId: string) => Promise<{memberId: string, scopes: string[]}> | {memberId: string, scopes: string[]}) | null,
   *   emit?: ((memberId: string, event: object) => void) | null,
   *     The live fan-out seam (the hub's channel registry); default no-op.
   *   curate?: ((input: { did: string, topic: string }) => Promise<{refused?: boolean}>) | null,
   *     PORCH-173: the agent's own memory curation seam, called after each
   *     settled turn — the agent curates on its own as it works, and a
   *     member-protected topic refuses and audits (never a silent drop).
   *   now?: () => string,
   *     PORCH-224: the hub clock of record — the composed-fresh current-time
   *     line reads it at turn composition in the member's timezone. Absent →
   *     the process clock.
   *   memberNames?: ((dids: string[]) => Promise<Array<{ did: string, displayName: string | null }>>) | null,
   *     The identity-plane member name resolver (PORCH-184, pair 3): the
   *     identity line names the owning member from user info of record,
   *     never an opaque identifier.
   *   memberTimezones?: ((dids: string[]) => Promise<Array<{ did: string, timezone: string | null }>>) | null,
   *     PORCH-211 (pair 9): the identity-plane member-timezone resolver —
   *     the member record's controller write is the timezone of record, and
   *     the profile's timezone system key resolves it live from the next
   *     turn (no second timezone store anywhere). Absent → the row omits
   *     (nothing invented).
   *   attachmentNotes?: ((memberId: string, attachment: { path: string }, session: string) => Promise<string[]>) | null,
   *   PORCH-190: the workspace intake's turn hand-off — the landed
   *     file's parse composed as context notes the turn rides (the agent
   *     answers from the real file content). Absent → an attachment-carrying
   *     send refuses closed (never a turn that lost its file silently).
  *   household?: HouseholdContextService | null,
  *     PORCH-196 (pair 3): the household standing-context resolver — the
  *     member's households, roles, stated relationships, and reachable homes
  *     composed fresh per turn beside the identity line. Absent →
  *     no household block composes.
  *   backbone?: import("./backbone.service.js").BackboneService | null,
  *     PORCH-205 (pair 10): the todo/goal backbone service — the standing
  *     block composes from its stored records per turn, the registry tool
  *     mutations refresh it within the turn, and the /goal-class directive
  *     writes through it. Absent → no block composes, no directives
  *     parse, and no registry-execute instrumentation rides.
  *   migrated?: ((memberId: string) => Promise<boolean>) | null,
  *     PORCH-199 (pair 9): the migration-row resolver behind the first-chat
  *     predicate — a migrated member never rides the first-chat law. Absent
  *     → the predicate rests on the profile keys alone.
  *   notifyAgentEntry?: ((input: { did: string, sessionId: string, turnId: string, entryId: string | null, source: string | null, jobId: string | null, text: string }) => void | Promise<void>) | null,
  *     PORCH-207: the settled agent-entry notification seam — ONE emission
  *     point for the general agent-message law. Called once per settled
  *     turn that produced an agent reply, carrying the settled entry's
  *     identity (entryId — the emission idempotency key of record) and its
  *     provenance (source/jobId from the trigger envelope when the turn
  *     rode one). Absent → nothing notifies (a hub that never wires the
  *     seam sits honestly silent); the call never errors the settled turn.
  *   vision?: {
  *     resolvePostMedia: ({ did: string, postId: string }) => Promise<object | null>,
  *     resolveSubjectMedia?: ({ did: string, subject: string }) => Promise<{ matched: Array<object>, matchedCount: number, truncated: boolean } | null>,
  *   } | null,
  *     PORCH-209: the social module's vision media surface — the member-
  *     scoped read path behind the turn-time media resolution step. A
  *     member-referenced post id grants exactly one read as that member
  *     (their scopes gate it; nothing resolves without a reference, and no
  *     browse/scan/list surface exists). Absent → referenced posts still
  *     resolve nothing, and the turn says so honestly (never silent).
  *     PORCH-309 (pair-13 subject arm): a member-asked subject ask in a
  *     reference-free turn ("what did Sarah post?" class) resolves through
  *     resolveSubjectMedia when the surface carries it — the member's own
  *     scopes gate the enumeration, and the resolved posts read through
  *     the same authorized-read pipeline as references. Absent or
  *     subject-less → the ask resolves nothing and the turn says so
  *     honestly (never silent, never autonomous).
  *   projects?: (() => import("./projects.service.js").MemberProjectsService | null) | null,
  *     PORCH-222 (pair 1, the Dec 16 reshape): the member projects
  *     resolver behind the project-context block — the active session's
  *     project membership plus the project's topic summaries composed
  *     fresh per turn beside the identity line. Lazily wired (the
  *     projects service composes below the conversation machinery; the
  *     getter resolves it per turn). Absent or unwired → no block
  *     composes (the graceful pattern the household block carries).
  *   budget?: import("./context-budget.service.js").ContextBudgetService | null,
  *     PORCH-280 (pair 15): the member context budget's composition
  *     service — the fit pass clamps each standing block's copy at this
  *     seam (machinery truncate with honest bound lines; member-authored
  *     fit-then-flag), the provider seam measures the final assembled
  *     request, and the settle carries the additive measurement summary.
  *     Absent → the composition rides unclamped and no context frame
  *     rides (the graceful pattern every seam option carries).
  *   audit?: import("./audit.service.js").AgentAuditService | null,
  *     PORCH-288: the module's append-only audit family — the conversation
  *     delete's row carrier (the acting member and the conversation
  *     deleted, no member-authored content in the row; cross-member and
  *     foreign-id refusals land their denied rows). Absent → the delete
  *     still runs (the graceful pattern every seam option carries).
  * }} deps
  */
  constructor({ inference, backend, agents, resolution, provenance, tools = null, authority = null, emit = null, curate = null, loopCap = null, memberNames = null, memberTimezones = null, now = null, attachmentNotes = null, household = null, migrated = null, backbone = null, notifyAgentEntry = null, vision = null, projects = null, skills = null, budget = null, audit = null, lux = null }) {
    if (!agents || typeof agents.forMember !== "function") {
      throw new TypeError("ConversationService: the member agent entity service is required — creation gates the conversation");
    }
    if (!resolution || typeof resolution.memberModelView !== "function") {
      throw new TypeError("ConversationService: the resolution service is required — the running model read is the member surface of record");
    }
    if (!inference || typeof inference.name !== "string" || !inference.name) {
      throw new TypeError("ConversationService: inference (the profile router) is required — no parallel inference path");
    }
    this.backend = backend ?? null;
    this.agents = agents;
    this.resolution = resolution;
    this.provenance = provenance;
    this.emit = typeof emit === "function" ? emit : null;
    // PORCH-173: the agent's own curation hook (see the curate dep doc).
    this.#curate = typeof curate === "function" ? curate : null;
    // PORCH-184 (pair 3): the identity line's member-name resolver — the
    // owning member rides every turn by name, resolved from user info of
    // record (never an opaque identifier). Absent → the line carries the
    // agent's own name alone (graceful, never blank).
    this.#memberNames = typeof memberNames === "function" ? memberNames : null;
    // PORCH-211 (pair 9): the member-record timezone resolver — the
    // profile's timezone system key and every per-turn composition read
    // this live (the member settings controller is the single source).
    this.#memberTimezones = typeof memberTimezones === "function" ? memberTimezones : null;
    // PORCH-224: the hub clock of record behind the composed-fresh
    // current-time line — the line reads THIS clock at turn composition in
    // the member's timezone (never a session-start timestamp, never a
    // cached read, never a stored key). Unwired → the process clock.
    this.#now = typeof now === "function" ? now : () => new Date().toISOString();
    // PORCH-190: the workspace intake's turn hand-off (the landed file's
    // parse as the turn's context note).
    this.#attachmentNotes = typeof attachmentNotes === "function" ? attachmentNotes : null;
    // PORCH-196 (pair 3): the household standing-context resolver beside
    // the identity line — nothing resolvable, nothing renders (never
    // invented).
    this.#household = typeof household?.standingBlock === "function" ? household : null;
    // PORCH-222 (pair 1, the Dec 16 reshape): the member projects resolver
    // (lazy getter; the service composes later) — the project-context
    // block's seam, same graceful posture: nothing resolvable, nothing
    // composes.
    this.#projects = typeof projects === "function" ? projects : null;
    // PORCH-199 (pair 9): the migration-row resolver behind the first-chat
    // predicate — a migrated member never fires the guided offer.
    this.#migrated = typeof migrated === "function" ? migrated : null;
    // PORCH-205 (pair 10): the todo/goal backbone — the standing block
    // composes from its stored records per turn, registry tool mutations
    // refresh it within the turn, and the /goal-class directive writes
    // through it. Absent → none of the three ride (nothing invented).
    this.#backbone = typeof backbone?.standingNotes === "function" ? backbone : null;
    // PORCH-229 (pair 9): the agent's skill library — the standing block's
    // header composition (name + description + when-to-use ONLY; never a
    // body) and the on-demand load seam's member scoping ride it. Absent →
    // no skills block (nothing invented).
    this.#skills = typeof skills?.header === "function" && typeof skills?.load === "function" ? skills : null;
    // PORCH-280 (pair 15): the member context budget's composition service
    // — the fit pass, the provider-seam measure, and the settle's additive
    // measurement summary all ride it. Absent → the composition rides
    // unclamped (the graceful pattern every seam option carries).
    this.#budget = typeof budget?.planTurn === "function" && typeof budget?.budgetFor === "function" ? budget : null;
    // PORCH-288: the module's audit family — the delete's row carrier.
    // Absent → the write still runs; nothing audits.
    this.#audit = audit && typeof audit.record === "function" ? audit : null;
    // PORCH-306 (pair 5): the Lux availability seam behind the non-REST
    // conversation entries — the member's socket send (converse), the
    // scheduled fires (scheduledTurn), and the delivery-law writes
    // (deliverPost) compose the enablement predicate here, where the REST
    // handlers' gate cannot reach. Absent → the enabled defaults carry
    // (no toggle document = every layer open).
    this.#lux = lux;
    // PORCH-207: the settled agent-entry notification seam (the general
    // agent-message law) — one emission point per settled reply.
    this.#notifyAgentEntry = typeof notifyAgentEntry === "function" ? notifyAgentEntry : null;
    // PORCH-209: the vision media surface behind the turn-time resolution
    // step — one member-scoped read per referenced post, nothing without a
    // reference. Absent → the honest unwired note rides instead.
    this.#vision = vision ?? null;
    // The user's own entry rides the runtime loop's observational seam
    // (runTurn's `onUserEntry`, PORCH-236): the entry surfaces exactly as
    // the loop appends it — by value, per its turn — so the emission never
    // guesses whose first inference appended it (per-conversation
    // connections run a member's turns in parallel now).
    this.#inference = inference;
    // PORCH-236: the in-flight turn map keyed PER CONVERSATION (did:session)
    // — conversations run in parallel on their own connections; a turn's
    // live state never reaches across conversations.
    this.#active = new Map();
    // PORCH-181 ac-4: the tool-call cap of record is configurable per
    // member — the option may be a number or a (memberId) resolver; null
    // rides the loop's default of 50.
    this.#loopCap = typeof loopCap === "function" ? loopCap : null;
    this.#loopCapNumber = typeof loopCap === "number" && Number.isInteger(loopCap) && loopCap > 0 ? loopCap : null;
    // PORCH-181 ac-9: the pending-steer queues of record (member:session
    // keys) — a send-during-turn drains here and enters the loop's context
    // at the next iteration boundary.
    this.#steering = new Map();
    this.#runtime = new AgentRuntime({
      inference: {
        name: inference.name,
        ...(Array.isArray(inference.providerClasses)
          ? { providerClasses: [...inference.providerClasses] }
          : inference.providerClass
            ? { providerClass: inference.providerClass }
            : {}),
        complete: (request) => this.#inference.complete(request),
      },
      ...(tools ? { tools: this.#instrumentedTools(tools) } : {}),
      ...(authority ? { authority } : {}),
      backend: this.backend ?? undefined,
      // PORCH-183: the drift pipeline's topic lifecycle rides the member
      // fan-out — a drift fork announces the new active topic live (the new
      // topic arrives in the conversation scroll and on the topics list
      // without a reload), and a label refresh (regenerate_label or the JIT
      // summarization's fresh title) re-announces its topic the same way.
      // The surfaces re-read their topics of record from the one store on
      // arrival; the event carries the topic name and, when a turn carried
      // it, the session beside it — the same envelope shape memberCurate
      // already emits.
      onTopicEvent: (event) => {
        if (typeof this.emit !== "function") return;
        const topic = event?.type === "fork" ? event.to : event?.topic;
        if (typeof topic !== "string" || !topic.trim()) return;
        try {
          this.emitTopic(event.memberId, { topic, session: event.session ?? null });
        } catch {
          // An unreachable fan-out never becomes an error on the engine's
          // settled write: the topics re-read on the next arrival instead.
        }
      },
    });
  }

  #inference;
  #active;
  #runtime;
  // PORCH-236: the per-conversation settle chains (did:session keys) —
  // each conversation's turns queue behind their own conversation only;
  // conversation B's turn never waits behind conversation A's.
  #pending = new Map();
  #curate;
  // PORCH-184 (pair 3): the identity line's member-name resolver.
  #memberNames;

  /** PORCH-211 (pair 9): the member-record timezone resolver (the timezone of record, per-turn live). */
  #memberTimezones;

  /** PORCH-224: the hub clock of record behind the composed-fresh current-time line (turn-composition reads). */
  #now;

  /** PORCH-196 (pair 3): the household standing-context resolver. */
  #household;

  /** PORCH-222 (pair 1, the Dec 16 reshape): the member projects resolver
   * behind the project-context block (lazy getter; absent → nothing). */
  #projects;

  /** PORCH-199 (pair 9): the migration-row resolver behind the first-chat predicate. */
  #migrated;

  /** PORCH-205 (pair 10): the todo/goal backbone service (absent → nothing rides). */
  #backbone;

  /** PORCH-288: the module's append-only audit family (absent → the write runs un-audited). */
  #audit;

  /** PORCH-229 (pair 9): the agent's skill library service (absent → no block, no load). */
  #skills;

  /** PORCH-280 (pair 15): the member context budget's composition service (absent → nothing clamps, nothing measures). */
  #budget;

  /** PORCH-207: the settled agent-entry notification seam (absent → nothing notifies). */
  #notifyAgentEntry;

  /** PORCH-306: the Lux availability seam behind the non-REST conversation entries (absent → the enabled defaults carry). */
  #lux;

  /**
   * PORCH-209: the social module's vision media surface behind the
   * turn-time media resolution step (absent → referenced posts resolve
   * nothing, noted honestly — never silent).
   */
  #vision;

  /** The workspace intake's turn hand-off note builder (PORCH-190). */
  #attachmentNotes;
  #loopCap;
  #loopCapNumber;
  #steering;
  // PORCH-178: the member's last-active conversation of record — when the
  // member's next turn (or open) names a different conversation, the
  // previous one settles its memories (the session-exit summarization
  // trigger, fire-and-forget, never erroring the settled turn).
  #lastSession = new Map();
  // PORCH-174: the guided personality flows of record (member:session keys)
  // — the law rides every turn of an in-flight definition until its draft
  // lands. Service-instance state: the conversation history still carries
  // the exchange across a reload; a resumed definition re-rides on the
  // member's next ask.
  #guidedFlows = new Set();

  /**
   * The member's ONE runtime entity of record (PORCH-173): the memory
   * service reads and curates through exactly this — no second runtime, no
   * second store path. Gated upstream by the agent-entity existence check.
   * @returns {import("@porchlight/agent-runtime").AgentEntity}
   */
  memberEntity(did) {
    return this.#runtime.agentFor(did);
  }

  /**
   * PORCH-224 (ac-3 evidence read): the per-member time-context staleness
   * trail — the runtime's session log lines carrying the staleness
   * detections this service logged at turn composition (the same trail the
   * curation and notification misses ride).
   * @param {string} did
   * @returns {Array<{at: string, memberId: string, line: string}>}
   */
  timeStaleness(did) {
    return this.#runtime.logsForMember(did).filter((l) => l.line.startsWith("time-context staleness"));
  }

  /**
   * The member's conversation surface of record: their agent entity (the
   * member-chosen name), the running model read, and the history — read
   * straight off the runtime memory stream (the member's runtime memory
   * IS the conversation; reloads surface identical entries).
   * @returns {Promise<{agent: object | null, model: object, entries: object[]}>}
   */
  async surface(did) {
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    const model = await this.resolution.memberModelView({ memberId: did, provenance: this.provenance });
    if (!agent) {
      return { agent: null, model, entries: [] };
    }
    // The single pane of record (PORCH-165) is the member's standing
    // conversation: the default session on their memory stream (pre-session
    // history coalesces there — the same one store, PORCH-172).
    const entries = await this.#runtime.agentFor(did).memory.bySession(SESSION_DEFAULT);
    return { agent: agentProjection(agent), model, entries };
  }

  /**
   * The member's one-send seam, steer-aware (PORCH-181) and per-conversation
   * (PORCH-236). When the TARGET conversation already carries a live turn,
   * the message joins that conversation's pending-steer queue (ac-9:
   * drained at the loop's next iteration boundary, entering the turn's
   * context) and the ack names it steered; otherwise the turn opens (send).
   * Each conversation keys its own connection (Brian, Dec 16, 2026: "each
   * chat MUST be its own unique connection"): a send aimed at conversation
   * B while conversation A's turn runs opens B's own turn — conversations
   * run in parallel, never queued behind one another, and A's in-flight
   * state never reaches across conversations.
   * @returns {Promise<{steered?: boolean, turnId?: string, session?: string} | {turnId: string, user: object, answer: object, provenance: object, toolsUsed: string[], toolEntries: object[], session: string} | {code: string, message: string}>}
   */
  async converse({ did, text, session, guided = false, attachment = null, onEvent = null, timezone = null } = {}) {
    if (typeof did !== "string" || did.length === 0) {
      return fail("E_VALIDATION", "Every conversation turn names its member.");
    }
    if (typeof text !== "string" || text.trim().length === 0) {
      return fail("E_VALIDATION", "Type a message before sending.");
    }
    // PORCH-306: the member agent's chat plane composes the enablement
    // predicate live — a closed member's send refuses with the layer's
    // plain family language (the gateway acks it as the named refusal)
    // and the refusal lands its audited row.
    if (this.#lux) await this.#lux.requireEnabled(did, { action: "chat-send" });
    const sid = await this.#resolveSession(did, session);
    const active = this.#active.get(this.#turnKey(did, sid));
    if (active) {
      const steerKey = `${did}:${sid}`;
      const queue = this.#steering.get(steerKey) ?? [];
      queue.push(text.trim());
      this.#steering.set(steerKey, queue);
      return { steered: true, turnId: active.turnId, session: sid };
    }
    return this.send({ did, text, session, guided, attachment, onEvent, timezone });
  }

  /**
   * The member's stop (PORCH-181 ac-7; PORCH-236): aborts the named
   * conversation's active turn through the abort seam — the loop preserves
   * the partial content, settles the turn honestly (never an error), and
   * relays the stop live (the turn_end event names it). `session` names the
   * conversation of record when the caller carries it; without one the
   * member's one live turn is addressed (the plane's own fallback). True
   * when a turn was running.
   */
  stopTurn(did, session = null) {
    if (typeof session === "string" && session.trim().length > 0) {
      const named = this.#active.get(this.#turnKey(did, session));
      if (!named) return { stopped: false };
      named.controller.abort(new Error("The member stopped this turn."));
      return { stopped: true, turnId: named.turnId, session: named.session };
    }
    // The member-level fallback: exactly the turn the plane's stop reaches
    // when the caller names no conversation — the one live turn of the
    // member (any conversation; at most one is found, the live map's own
    // truth).
    for (const [key, turn] of this.#active) {
      if (!key.startsWith(`${did}:`)) continue;
      turn.controller.abort(new Error("The member stopped this turn."));
      return { stopped: true, turnId: turn.turnId, session: turn.session };
    }
    return { stopped: false };
  }

  /** PORCH-236: the per-conversation map key (did:session) — the active-turn and settle-chain keys. */
  #turnKey(did, session) {
    return `${did}:${session}`;
  }

  /**
   * One member conversation turn. Emits to the injected fan-out seam as
   * as the turn lives: the user entry, every streamed token delta, every tool
   * entry (success or refusal), the agent entry, the settle state — each
   * naming the conversation (`session`) it belongs to. Returns AFTER
   * settle. PORCH-174: `guided` rides the guided personality-definition law
   * into this turn's context (the tapped entry or the plain-language ask) —
   * one conversation pattern, no separate chat mechanism.
   * @returns {Promise<{turnId: string, user: object, answer: object, provenance: object, toolsUsed: string[], toolEntries: object[], session: string}>}
   */
  async send({ did, text, session, onEvent = null, guided = false, attachment = null, timezone = null } = {}) {
    if (typeof did !== "string" || did.length === 0) {
      return fail("E_VALIDATION", "Every conversation turn names its member.");
    }
    if (typeof text !== "string" || text.trim().length === 0) {
      return fail("E_VALIDATION", "Type a message before sending.");
    }
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first.");
    }
    this.#requireStore();
    const sid = await this.#resolveSession(did, session);
    // PORCH-178 session-exit: the member left their previous conversation
    // (they send into, or open, a different one) — the runtime settles
    // that conversation's touched memories on the summarization pipeline.
    // Fire-and-forget: a summarization failure is on the runtime's trail,
    // never an error on this turn.
    const previous = this.#lastSession.get(did);
    if (previous && previous !== sid) {
      this.#runtime
        .agentFor(did)
        .engine.exitSession(previous)
        .catch((failure) => this.#runtime.logLine(did, `session-exit settlement skipped: ${failure?.message ?? "unknown failure"}`));
      // PORCH-205 (pair 10): the session-exit close also expires the
      // backbone's session-scoped todos and goals silently
      // (fire-and-forget, never erroring the member's turn; the
      // cross-session records are never touched here).
      if (this.#backbone) {
        this.#backbone
          .expireSession({ memberId: did, sessionId: previous })
          .catch((failure) => this.#runtime.logLine(did, `backbone session expiry skipped: ${failure?.message ?? "unknown failure"}`));
      }
    }
    this.#lastSession.set(did, sid);
    // PORCH-205 (pair 10): the member's goal directive rides before the
    // turn opens — the goal (or the confirmed proposal) is a record of
    // the store by the time the turn's backbone block composes, and the
    // activation note rides the turn's context.
    const directiveNotes = await this.#applyBackboneDirectives(did, text, sid);
    // PORCH-211 (pair 9, the KVP conversion carrier): the first-chat
    // predicate of record — no populated profile key on the entity, no
    // migration row, and an empty stream (the member's own first
    // conversation opening). A populated profile or a migrated member
    // never fires the offer (the predicate pin).
    const firstChatRide = await this.#firstChatPredicate(did, agent);
    // PORCH-236: one turn at a time PER CONVERSATION — the turn's emissions
    // stay in order, and the memory stream never races itself (the stream's
    // own append chain carries the parallel guarantee). Conversation B's
    // turn never queues behind conversation A's; each conversation waits
    // only its own chain here.
    // PORCH-174: the member's personality ask rides the guided law — the
    // tapped entry's explicit flag or the plain-language ask detected right
    // here (one detection point, one conversation pattern, no separate
    // mechanism). The law then rides the WHOLE guided exchange (every
    // follow-up turn of that conversation) until the exchange lands its
    // draft: the flow of record is the conversation's own, not a one-turn
    // note. A fresh service instance over the same store simply does not
    // know an in-flight flow — the history still carries it; a resumed
    // definition re-rides on the member's next ask.
    const guidedRide = guided === true || PERSONALITY_INTENT.test(text);
    const key = `${did}:${sid}`;
    if (guidedRide) this.#guidedFlows.add(key);
    const guidedLawRides = guidedRide || this.#guidedFlows.has(key);
    // PORCH-190: an attached file's parse rides the turn as context notes
    // (the landed workspace file's real content). Fail closed BEFORE the
    // turn opens: a missing file or an absent hand-off seam refuses the
    // send plainly — never a turn that answers without its file silently.
    const attachmentNotes = [];
    let attachmentMedia = [];
    if (attachment) {
      if (!this.#attachmentNotes) {
        return fail("E_STORE_NOT_CONFIGURED", "Attachments aren't wired on this hub yet. Nothing was sent.");
      }
      if (typeof attachment !== "object" || typeof attachment.path !== "string" || !attachment.path.trim()) {
        return fail("E_VALIDATION", "Name the attached file's workspace path — the turn reads its content from the workspace.");
      }
      // PORCH-190: the hand-off of record. PORCH-218 kind-aware shape: the
      // seam returns { notes, media } (a plain string is the pre-kind
      // seam's shape). Media rows are image payloads for the member's own
      // attachment — they merge into the turn's vision payload below; the
      // notes ride the turn's composition either way.
      const handoff = await this.#attachmentNotes(did, { path: attachment.path }, sid);
      const notes = typeof handoff === "string" ? [handoff] : Array.isArray(handoff?.notes) ? handoff.notes : null;
      if (!notes || notes.length === 0) {
        return fail("E_STORE_NOT_CONFIGURED", "The workspace intake hand-off is not wired on this hub yet — the attached file could not reach the turn. Nothing was sent.");
      }
      attachmentNotes.push(...notes);
      if (handoff && typeof handoff === "object" && Array.isArray(handoff.media)) attachmentMedia = handoff.media;
    }
    const pending = (this.#pending.get(key) ?? Promise.resolve()).catch(() => {});
    const result = pending.then(() => this.#runTurn({ did, text, session: sid, onEvent, guided: guidedLawRides, guidedKey: key, attachmentNotes, attachmentMedia, timezone, firstChat: firstChatRide, directiveNotes }));
    this.#pending.set(key, result.catch(() => {}));
    return result;
  }

  /**
   * The member's conversations of record (PORCH-172): the session index —
   * a projection over the member's own runtime stream, recent-first. The
   * default (standing) conversation is minted on first read; nothing else
   * is invented.
   * @returns {Promise<{agent: object, conversations: object[]}>}
   */
  async conversations(did) {
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the conversations open once it exists.");
    }
    await this.#ensureDefault(did);
    const entity = this.#runtime.agentFor(did);
    const [rows, stream] = await Promise.all([
      entity.sessions.list(),
      entity.memory.all(),
    ]);
    // The sidebar's last-message previews (PORCH-182): one pass over the
    // member's own stream — the last non-curation entry per session is
    // that conversation's preview line. No parallel store, no second read.
    const previews = new Map();
    for (const entry of stream) {
      if (!entry || typeof entry.text !== "string" || !entry.text.trim()) continue;
      if (entry.role === "curation") continue;
      previews.set(entry.session ?? "default", entry.text.trim().slice(0, 240));
    }
    return { agent: agentProjection(agent), conversations: rows.map((row) => sessionProjection(row, previews.get(row.id) ?? null)) };
  }

  /**
   * The member's scheduled-fire seam of record (PORCH-194, the reopened
   * trigger-envelope law). ONE agent turn per firing, riding the runtime's
   * trigger envelope — structured, invisible-to-user turn context carrying
   * its provenance (job id, originating conversation id) — so the job's
   * prompt never rides a member message and renders nowhere in the
   * transcript, and the agent's reply lands as its own run-time message in
   * the conversation the job was scheduled from (ac-7: a job created in
   * conversation A while the member stands in B replies in A; B receives
   * nothing). The turn queues behind ITS conversation's own turn pipeline
   * (PORCH-236: the per-conversation settle chain — a fire during that
   * conversation's live turn waits its beat, never steers, never races;
   * other conversations' turns are unaffected).
   * A scheduled fire of a job whose originating conversation no longer
   * exists refuses closed (E_CONVERSATION_NOT_FOUND) — nothing invented,
   * the hold lands the scheduler's own audited failure row. PORCH-215
   * containment: a fire with no originating conversation rides the member's
   * most recent conversation and never mints one; a member with no live
   * conversation refuses closed (a hub path with no conversation to ride
   * never mints a session).
   * @returns {Promise<{turnId: string, session: string, answer: object | null, user: null, provenance: object, toolsUsed: string[], toolEntries: object[], trigger: object}>}
   */
  async scheduledTurn({ did, jobId, conversationId = null, instruction, firedAt = null, jobKind = null, schedule = null, action = null } = {}) {
    if (typeof did !== "string" || did.length === 0) {
      return fail("E_VALIDATION", "Every scheduled fire names its member.");
    }
    // PORCH-306: a disabled member's agent never composes — for the
    // engine's own fires the skip row lands in the engine's pre-fire
    // check; THIS compose is the delivery family's recipient-side
    // verdict (the run history records the refusal), never silent.
    if (this.#lux) await this.#lux.requireEnabled(did, { action: "scheduled-turn" });
    if (typeof jobId !== "string" || jobId.trim().length === 0) {
      return fail("E_VALIDATION", "Every scheduled fire carries its job of record.");
    }
    if (typeof instruction !== "string" || instruction.trim().length === 0) {
      return fail("E_VALIDATION", "A scheduled fire carries the job's instruction — the work the agent runs.");
    }
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the conversation opens once it exists.");
    }
    this.#requireStore();
    let sid;
    // PORCH-215 containment: a scheduled fire is a hub-initiated turn — it
    // rides the job's originating conversation when one names it, else the
    // member's most recent, and it never mints a conversation. A hub path
    // with no live conversation to ride refuses closed (nothing invented,
    // the hold lands the scheduler's own audited failure row).
    if (typeof conversationId === "string" && conversationId.trim()) {
      sid = await this.#resolveSession(did, conversationId.trim());
    } else {
      const rows = await this.#runtime.agentFor(did).sessions.list();
      const recent = Array.isArray(rows) ? rows[0] : null;
      if (!recent?.id) {
        return fail("E_CONVERSATION_NOT_FOUND", "There is no conversation for this job to reply in — nothing was sent.");
      }
      sid = recent.id;
    }
    const trigger = {
      source: "jobs-engine",
      jobId: jobId.trim(),
      conversationId: sid,
      instruction: instruction.trim(),
      ...(typeof firedAt === "string" && firedAt.trim() ? { firedAt: firedAt.trim() } : {}),
      // PORCH-201: the fired job's kind, schedule, and action ride the
      // envelope's provenance (job kind + schedule readable in-turn, so the
      // agent never disowns the fire) — carried when the engine carries them.
      ...(typeof jobKind === "string" && jobKind.trim() ? { jobKind: jobKind.trim() } : {}),
      ...(schedule != null && typeof schedule === "object" && !Array.isArray(schedule) ? { schedule } : {}),
      ...(action != null && typeof action === "object" && !Array.isArray(action) ? { action } : {}),
    };
    const pendingKey = this.#turnKey(did, sid);
    const pending = (this.#pending.get(pendingKey) ?? Promise.resolve()).catch(() => {});
    const result = pending.then(() => this.#runTurn({ did, session: sid, onEvent: null, trigger }));
    this.#pending.set(pendingKey, result.catch(() => {}));
    return result;
  }

  /**
   * The live-loop rule's read (PORCH-206): true while the member has a
   * turn running — a heartbeat wake never fires mid-turn (the scheduler
   * defers the due beat; the next interval takes it). PORCH-236: any
   * conversation's live turn holds the wake (the member is busy).
   * @returns {boolean}
   */
  isMidTurn(did) {
    for (const key of this.#active.keys()) {
      if (key.startsWith(`${did}:`)) return true;
    }
    return false;
  }

  /**
   * The heartbeat wake's execution seam of record (PORCH-206). ONE agent
   * turn per wake, riding the same runtime trigger envelope machinery as
   * the scheduled fire — the wake's own class (structured fields: wake id,
   * kind todo_review, review instruction, provenance): never a member
   * send, the instruction renders nowhere member-visible, and the wake is
   * provenance-bound so the agent never disowns it.
   *
   * The report target of record [Assumed, TS 11: most-recent-conversation,
   * tuned at build]: the member's MOST RECENT conversation (the
   * recent-first session index). PORCH-215 containment: a wake is a
   * hub-initiated turn and never mints a conversation — a member with no
   * live conversation to ride falls quiet (nothing renders, nothing
   * delivers, no session stores), waiting for the member's first
   * conversation rather than fabricating one. The turn queues behind ITS
   * conversation's own turn pipeline (PORCH-236: the per-conversation
   * settle chain — a wake during that conversation's live turn waits its
   * beat, never steers, never races; other conversations' turns are
   * unaffected).
   *
   * The verdict of record classifies what the loop actually did:
   *   - act: grounded registry tool calls were made;
   *   - report: a settled agent message landed (its own message in the
   *     conversation — rendered and stored by the loop's ordinary path);
   *   - quiet: neither — the review instruction's quiet close composes
   *     empty, and the loop's empty-composition contract stores no agent
   *     row: nothing renders, nothing delivers, and the loop's ordinary
   *     stream record (provenance, settle machinery) is the only trace.
   * @returns {Promise<{turnId: string, session: string, verdict: string, reported: boolean, toolsUsed: string[], toolEntryCount: number, trigger: object}>}
   */
  async heartbeatTurn({ did, wakeId, instruction, firedAt = null } = {}) {
    if (typeof did !== "string" || did.length === 0) {
      return fail("E_VALIDATION", "Every heartbeat wake names its member.");
    }
    if (typeof wakeId !== "string" || wakeId.trim().length === 0) {
      return fail("E_VALIDATION", "Every heartbeat wake carries its wake id of record.");
    }
    if (typeof instruction !== "string" || instruction.trim().length === 0) {
      return fail("E_VALIDATION", "A heartbeat wake carries its review instruction — the self-review the agent runs.");
    }
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "The heartbeat wakes an agent that exists — name your agent first.");
    }
    this.#requireStore();
    const entity = this.#runtime.agentFor(did);
    const rows = await entity.sessions.list();
    const recent = Array.isArray(rows) ? rows[0] : null;
    // PORCH-215 containment: the wake is a hub-initiated turn — no live
    // conversation to ride falls quiet rather than minting a session.
    if (!recent?.id) {
      return { turnId: null, session: null, verdict: "quiet", reported: false, toolsUsed: [], toolEntryCount: 0, trigger: null };
    }
    const sid = recent.id;
    const trigger = {
      source: "agent-heartbeat",
      kind: WAKE_TRIGGER_KIND,
      wakeId: wakeId.trim(),
      conversationId: sid,
      instruction: instruction.trim(),
      ...(typeof firedAt === "string" && firedAt.trim() ? { firedAt: firedAt.trim() } : {}),
    };
    const wakeKey = this.#turnKey(did, sid);
    const pending = (this.#pending.get(wakeKey) ?? Promise.resolve()).catch(() => {});
    const settled = await pending.then(() => this.#runTurn({ did, session: sid, onEvent: null, trigger }));
    const toolsUsed = Array.isArray(settled.toolsUsed) ? settled.toolsUsed : [];
    // PORCH-340: the pass facts return to the waking machinery (the class
    // law lives THERE — heartbeat.service is the settle machinery of
    // record). The pass itself stored no conversation rows; the composed
    // final rides `passText` (empty when the runtime's effective-emptiness
    // gate filtered it or the loop closed silently), the journal carries
    // the pass's tool/narration records for provenance, and the loop-fact
    // classification (act = grounded tool calls; report candidate = a
    // composed final; quiet = neither) stays the raw input to the
    // machinery's exit decision — never the exit itself.
    const passText = typeof settled.passText === "string" ? settled.passText.trim() : "";
    return {
      turnId: settled.turnId,
      session: settled.session,
      verdict: toolsUsed.length > 0 ? "act" : passText.length > 0 ? "report" : "quiet",
      reported: false,
      passText,
      silenceReason: settled.silenceReason ?? null,
      wakeJournal: Array.isArray(settled.wakeJournal) ? settled.wakeJournal : [],
      toolsUsed,
      toolEntryCount: 0,
      trigger,
    };
  }

  /**
   * PORCH-340: the qualifying wake post's seam of record. The waking
   * machinery (heartbeat.service) delivers ONLY a passed verdict here:
   * the post is family copy spoken on the agent's own watch, stored as
   * the agent's own entry in the RELEVANT conversation (resolved at
   * settle from the conversation's own stored state: provenance linkage,
   * subject match, recency — the most-recent-conversation resolution is
   * the tie-breaker fallback, never the shape), fanned out live on the
   * conversation.entry envelope, and carried to the agent-entry
   * notification seam with its heartbeat provenance. A post that cannot
   * find its conversation never mints one (the PORCH-215 containment:
   * silence instead of an invented session). Not the per-conversation
   * turn chain: the delivery resolves on its own wake machinery's clock.
   * @returns {Promise<{ delivered: boolean, sessionId: string | null, signal: string | null, entry: object | null }>}
   */
  async deliverWakePost({ did, text, wakeId = null, sessionId = null } = {}) {
    if (typeof did !== "string" || did.length === 0) {
      return fail("E_VALIDATION", "Every wake post names its member.");
    }
    if (typeof text !== "string" || text.trim().length === 0) {
      return fail("E_VALIDATION", "A wake post carries its text — nothing posts silently.");
    }
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "The wake post lands in a conversation your agent holds — name your agent first.");
    }
    this.#requireStore();
    const entity = this.#runtime.agentFor(did);
    const routed = await this.#resolveWakeRoute(did, entity, text.trim(), sessionId);
    if (!routed) {
      return { delivered: false, sessionId: null, signal: null, entry: null };
    }
    const entry = await entity.memory.append({
      role: "agent",
      text: text.trim(),
      session: routed.sessionId,
      ...(wakeId ? { wakeAttribution: { source: "agent-heartbeat", ref: wakeId.trim() } } : {}),
    });
    this.#emit(did, routed.sessionId, { type: "conversation.entry", did, session: routed.sessionId, entry });
    if (this.#notifyAgentEntry && !(await this.#luxClosedForNotify(did))) {
      const report = {
        did,
        sessionId: routed.sessionId,
        turnId: null,
        entryId: typeof entry.id === "string" && entry.id ? entry.id : null,
        source: "agent-heartbeat",
        jobId: null,
        text: text.trim(),
      };
      try {
        const riding = this.#notifyAgentEntry(report);
        if (riding && typeof riding.catch === "function") {
          riding.catch((failure) => this.#runtime.logLine(did, `agent-entry notification skipped: ${failure?.message ?? "unknown failure"}`));
        }
      } catch (failure) {
        this.#runtime.logLine(did, `agent-entry notification skipped: ${failure?.message ?? "unknown failure"}`);
      }
    }
    return { delivered: true, sessionId: routed.sessionId, signal: routed.signal, entry };
  }

  /**
   * PORCH-340: the wake post's relevance resolution of record — the
   * target conversation composes from the conversation's own stored
   * state: (1) provenance linkage (a pass's tool payload naming a
   * conversation id outranks everything), (2) subject match (significant
   * token overlap between the post and a conversation's label; two
   * matches outrank one), (3) the most-recent-conversation resolution as
   * the tie-breaker fallback of record — never a standing default, only
   * the fall-through when no signal resolves. No conversation on the
   * member's stream resolves null (the pass never mints one).
   * @returns {Promise<{sessionId: string, signal: string} | null>}
   */
  async #resolveWakeRoute(did, entity, text, provenanceRider = null) {
    const rows = await entity.sessions.list();
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const STOP = new Set(["the", "and", "for", "with", "that", "this", "your", "you", "have", "from", "about", "what", "when", "where", "should", "their", "they", "want", "into", "would", "there"]);
    const tokensOf = (value) =>
      new Set(String(value ?? "").toLowerCase().match(/[a-z][a-z'’-]{2,}/g)?.filter((token) => !STOP.has(token)) ?? []);
    const textTokens = tokensOf(text);
    const candidates = rows.map((row, index) => {
      let subject = 0;
      const labelTokens = tokensOf(row.label);
      for (const token of textTokens) {
        if (labelTokens.has(token)) subject += 1;
      }
      return { sessionId: row.id, subject: Math.min(subject, 3), recencyRank: index };
    });
    // Provenance linkage: a conversation the wake's rider/provenance names
    // outranks subject overlap — where the change happened is the relevant
    // conversation.
    const provenanceHit = candidates.find((candidate) => provenanceRider && candidate.sessionId === provenanceRider);
    const best = (provenanceHit ?? [...candidates].sort((a, b) => (b.subject - a.subject) || (a.recencyRank - b.recencyRank))[0]);
    if (!best) return null;
    const fallback = candidates[0];
    if (provenanceHit) return { sessionId: provenanceHit.sessionId, signal: "provenance" };
    if (best.subject > 0) return { sessionId: best.sessionId, signal: "subject" };
    return { sessionId: fallback.sessionId, signal: "recency" };
  }

  /**
   * PORCH-340: the wake post's relevance resolution, exposed for the
   * waking machinery (heartbeat.service) — a check-in candidate composes
   * its target BEFORE the ladder gate (the held copy remembers where it
   * belongs). Same resolution the delivery rides.
   * @returns {Promise<{sessionId: string, signal: string} | null>}
   */
  async resolveWakeRoute({ did, text } = {}) {
    if (typeof did !== "string" || did.length === 0) return null;
    if (typeof text !== "string" || text.trim().length === 0) return null;
    const entity = this.#runtime.agentFor(did);
    if (!entity) return null;
    return this.#resolveWakeRoute(did, entity, text.trim(), null);
  }

  /**
   * PORCH-340: the member's most recent engagement in one
   * conversation — the member's own last message on that conversation's
   * record (deliveries awaiting a reply and agent rows never count as
   * engagement). ISO timestamp or null when the member never spoke there.
   * @returns {Promise<string | null>}
   */
  async lastMemberMessageAt(did, sessionId) {
    if (typeof did !== "string" || did.length === 0) return null;
    if (typeof sessionId !== "string" || sessionId.trim().length === 0) return null;
    const entity = this.#runtime.agentFor(did);
    if (!entity) return null;
    const entries = await entity.memory.bySession(sessionId.trim());
    for (let index = (entries ?? []).length - 1; index >= 0; index--) {
      if (entries[index]?.role === "user") return entries[index].at ?? null;
    }
    return null;
  }

  /**
   * PORCH-242: the automation-post-into-conversation seam of record — the
   * delivery law's channel path when the job's explicit destination is a
   * conversation the member is part of. ONE write: the delivered post
   * appends into that conversation's transcript as an automation-attributed
   * entry (role "agent" text carrying `automationAttribution` — the
   * automation face, never the agent's own voice, never a member message),
   * fans out live on the conversation.entry envelope (the same fan-out the
   * turn machinery rides), and never mints a conversation. A destination
   * conversation that does not exist (or is gone) refuses closed —
   * E_CONVERSATION_NOT_FOUND — and the delivery layer lands the refusal as
   * the run's own failed delivery row. The engine's channel destination
   * family ("conversation:<sessionId>") is the caller's; the member's own
   * scoping rides the store keying (a foreign session resolves nowhere —
   * the containment posture PORCH-172 carries).
   * @returns {Promise<{sessionId: string, entry: object}>}
   */
  async deliverPost({ did, sessionId, text, automationRef } = {}) {
    if (typeof did !== "string" || did.length === 0) {
      return fail("E_VALIDATION", "Every delivered automation post names its member.");
    }
    // PORCH-306: a disabled member's conversation carries no automation
    // posts — the delivery writes refuse plainly and the run history
    // records it (never silent).
    if (this.#lux) await this.#lux.requireEnabled(did, { action: "delivery-post" });
    if (!(typeof sessionId === "string" && sessionId.trim().length > 0)) {
      return fail("E_VALIDATION", "A delivered automation post names its conversation — the destination of record.");
    }
    if (typeof text !== "string" || text.trim().length === 0) {
      return fail("E_VALIDATION", "A delivered automation post carries its text — nothing posts silently.");
    }
    if (typeof automationRef !== "string" || automationRef.trim().length === 0) {
      return fail("E_VALIDATION", "A delivered automation post carries its automation attribution — no attribution, no write.");
    }
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "The delivery lands in a conversation your agent holds — name your agent first.");
    }
    this.#requireStore();
    const sid = await this.#resolveSession(did, sessionId.trim());
    const entity = this.#runtime.agentFor(did);
    // NOT the per-conversation turn chain: the delivery resolution can run
    // MID-TURN — job_complete settles its verdict (and the delivery with
    // it) while the fired turn is still live, so waiting on the turn chain
    // here would deadlock against the settle itself. Entry order is the
    // stream's own append chain (PORCH-236): every append serializes on it,
    // so the delivered post lands after whatever entries already exist.
    const entry = await entity.memory.append({
      role: "agent",
      text,
      session: sid,
      automationAttribution: { source: "jobs-engine", ref: automationRef.trim() },
    });
    this.#emit(did, sid, { type: "conversation.entry", did, session: sid, entry });
    return { sessionId: sid, entry };
  }

  /**
   * One conversation's history (PORCH-172), page-bounded. `before` (a
   * memory entry id) pages back through the stream; the served window is
   * the newest `limit` entries not newer than it. `hasMore` names whether
   * an older page exists.
   *
   * PORCH-235: deep-link resolution. `topic` (when carried) is the
   * runtime topic's real id of record. The pointer is member-scoped —
   * ids confer nothing: the read rides the acting member's own store and
   * a foreign session already refuses above. The topic id resolves
   * against the member's topic records; a topic that does not exist, or
   * one whose entries never appear in this session (a topic contradicting
   * its session), fails closed with E_CONVERSATION_NOT_FOUND — the
   * surface's fall-through signal (the entry law of record, never a
   * blank pane). A resolving topic scopes the served window at the
   * topic's own last entry — the topic's messages rendered from the one
   * store at its current state, ending exactly at that topic's reading
   * position — and names itself in the response's `topic` field (the
   * resolved topic identity the surface anchors against). The view is a
   * pointer, never a snapshot: every read renders the store's current
   * state, connection-independent.
   * @returns {Promise<{session: object, entries: object[], hasMore: boolean, topic?: string}>}
   */
  async conversationEntries(did, sessionId, { before = null, limit, topic = null } = {}) {
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the conversations open once it exists.");
    }
    if (typeof sessionId !== "string" || sessionId.trim().length === 0) {
      return fail("E_CONVERSATION_NOT_FOUND", "That conversation is not on your agent's stream.");
    }
    await this.#resolveSession(did, sessionId);
    const entity = this.#runtime.agentFor(did);
    const record = await entity.sessions.get(sessionId);
    return agentEntriesPage({ entity, record, sessionId, before, limit, topic });
  }

  /**
   * Start a fresh conversation (PORCH-172): a new runtime session on the
   * member's memory stream — no history, no parallel store, named at its
   * first exchange.
   * @returns {Promise<{agent: object, conversation: object}>}
   */
  async createConversation(did, { label = null, agent = undefined } = {}) {
    this.#requireStore();
    // PORCH-319: the standing caller may pass the agent row of record
    // directly (Torch's hub entity rides a different identity family); the
    // member path resolves its own.
    const agentRow = agent !== undefined ? agent : await this.agents.forMember(did);
    if (!agentRow) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the conversations open once it exists.");
    }
    if (label !== null && (typeof label !== "string" || label.trim().length === 0)) {
      return fail("E_VALIDATION", "A conversation label is plain words — an empty one never stores.");
    }
    const row = await this.#runtime.agentFor(did).sessions.create({ label: normalizeLabelOrNothing(label) });
    return { agent: agentProjection(agentRow), conversation: sessionProjection(row) };
  }

  /**
   * The member renames a conversation (PORCH-172): the label of record is
   * the member's choice from then on — the agent's first-exchange naming
   * never touches a member-set label (the same protection law pair 7
   * carries for memory, applied to the name).
   * @returns {Promise<{agent: object, conversation: object}>}
   */
  async renameConversation(did, sessionId, label, { agent = undefined } = {}) {
    this.#requireStore();
    const agentRow = agent !== undefined ? agent : await this.agents.forMember(did);
    if (!agentRow) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the conversations open once it exists.");
    }
    if (typeof label !== "string" || label.trim().length === 0) {
      return fail("E_VALIDATION", "Type a name before saving — an empty label is not a rename.");
    }
    await this.#resolveSession(did, sessionId);
    const renamed = await this.#runtime.agentFor(did).sessions.rename(sessionId, label);
    this.#emit(did, sessionId, { type: "conversation.label", did, session: sessionId, label: renamed.label, namedBy: "member" });
    return { agent: agentProjection(agentRow), conversation: sessionProjection(renamed) };
  }

  /**
   * The member's conversation deletion of record (PORCH-288, pair 6 amended
   * Dec 20, 2026: "I need to be able to delete a conversation."). Member-only
   * and member-scoped: the acting member's identity gates the write and the
   * read rides their OWN store — a foreign id resolves nothing there, never
   * deletes, never leaks (the pair-1 identity-perimeter class carries; the
   * denial audits). Confirm-then-delete: `confirm === true` is the only
   * path that lands the write — a bare call never deletes (the surface's
   * confirm dialog is the one act of record); no bulk, no auto-cleanup.
   * Bounded in-flight: a delete while a turn is actively running in THAT
   * conversation refuses with the plain family reason and retries clean
   * after settle — no delete ever interrupts or abandons a mid-turn loop
   * (the work-continuity law carries; hub-initiated turns ride the same
   * live map, so one guard covers member sends and the agent's own turns).
   * Complete removal, nothing orphaned: the session's record, every memory
   * entry carrying its tag (messages, tool rows, automation deliveries),
   * topics referenced nowhere else on the member's stream (their titles,
   * summaries, curation trails going with them — a topic another live
   * conversation still carries is untouched, byte-identical), and the
   * topic-scoped notes of the removed topics. Profiles, identity, persona
   * instances, important-info entries, cross-session backbone todos and
   * goals, skills, and every other conversation's memories ride untouched.
   * The session-scoped backbone records expire through the backbone
   * service's own session-close law; the project memberships land the
   * member_projects strip. Idempotent: a retry reads the deletion marker
   * and re-deletes clean; the write never half-lands (the session record
   * goes LAST — any failure before it leaves every read resolvable and the
   * retry completes).
   * @returns {Promise<{ deleted: boolean, alreadyGone?: boolean }>}
   */
  async deleteConversation(did, sessionId, { confirm = false, agent = undefined } = {}) {
    if (typeof did !== "string" || did.length === 0) {
      return fail("E_VALIDATION", "Every conversation deletion names its member.");
    }
    if (typeof sessionId !== "string" || sessionId.trim().length === 0) {
      return fail("E_CONVERSATION_NOT_FOUND", "That conversation is not on your agent's stream.");
    }
    const sid = sessionId.trim();
    this.#requireStore();
    // PORCH-319: the standing caller may pass the agent row of record directly
    // (a surface whose entity rides a different identity family — Torch's hub
    // entity has no memberAgents row); the caller OWNS that verification. The
    // member path resolves its own.
    const agentRow = agent !== undefined ? agent : await this.agents.forMember(did);
    if (!agentRow) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the conversations open once it exists.");
    }
    const entity = this.#runtime.agentFor(did);
    const stores = this.#removalStores(did);
    // The member's own store is the only resolution: a session record
    // absent there is a foreign id, a junk id, or a conversation the
    // member already deleted (the marker of record disambiguates — the
    // idempotent retry re-deletes clean, the foreign id refuses).
    const record = sid === SESSION_DEFAULT ? await entity.sessions.get(SESSION_DEFAULT) : await entity.sessions.get(sid);
    if (!record) {
      const marker = await stores.sessions.get(`deleted:${sid}`);
      if (marker) return { deleted: false, alreadyGone: true };
      // The audited plain-language denial of record (AC-4): the attempt
      // resolved nothing on the acting member's store — names, never DIDs,
      // and no existence fact about anyone else's stream leaks.
      if (this.#audit) {
        await this.#audit.record({
          type: "conversation-delete-refused",
          actorIdentityRef: did,
          detail: { conversationId: sid, ...(await this.#memberDetailName(did)) },
          outcome: "refused",
        });
      }
      return fail("E_CONVERSATION_NOT_FOUND", "That conversation is not on your agent's stream.");
    }
    if (confirm !== true) {
      return fail(
        "E_CONVERSATION_DELETE_UNCONFIRMED",
        "Deleting a conversation takes your explicit confirmation — nothing was deleted.",
      );
    }
    // The in-flight guard of record (AC-4): a turn actively running in THAT
    // conversation (a member send or a hub-initiated turn — the live map is
    // the one truth) names the refusal plainly and never interrupts it.
    if (this.#active.get(this.#turnKey(did, sid))) {
      return fail(
        "E_CONVERSATION_TURN_IN_FLIGHT",
        "Your agent is mid-turn in that conversation — try again once it finishes.",
      );
    }
    // The complete-removal plan: the session's own entries, and the topics
    // those entries carried that no OTHER live stream region references.
    // Curation rides its topics: a removed topic's trail rows go with it; a
    // surviving topic's state never moves.
    const allEntries = (await entity.memory.all()) ?? [];
    const deletedEntries = allEntries.filter(
      (e) => e && e.role !== "curation" && (e.session ?? SESSION_DEFAULT) === sid && typeof e.id === "string",
    );
    const deletedIds = new Set(deletedEntries.map((e) => e.id));
    const deletedTopicNames = [...new Set(deletedEntries.map((e) => e?.topic).filter((t) => typeof t === "string" && t))];
    const survivingTopicNames = new Set(
      allEntries
        .filter((e) => e && e.role !== "curation" && !deletedIds.has(e.id))
        .map((e) => e?.topic)
        .filter((t) => typeof t === "string" && t),
    );
    const topicRows = (await entity.topics.list()) ?? [];
    const topicsToDelete = topicRows.filter(
      (t) => t && deletedTopicNames.includes(t.name) && !survivingTopicNames.has(t.name),
    );
    const topicIdsToDelete = new Set(topicsToDelete.map((t) => t.id));
    // Curation rides its topics: a removed topic's trail rows (the member's
    // remember/set-down records for it) go with the topic — nothing
    // orphaned; a surviving topic's trail never moves.
    const topicNameToId = new Map(topicRows.map((t) => [t.name, t.id]));
    const trailRows = allEntries.filter(
      (e) => e && e.role === "curation" && typeof e.id === "string" && topicIdsToDelete.has(topicNameToId.get(e.topic)),
    );
    // The project memberships strip FIRST (fail-closed): a failure here
    // refuses the whole delete with nothing moved — never a half-landed
    // conversation id left dangling in a project row.
    const projects = typeof this.#projects === "function" ? this.#projects() : null;
    if (projects && typeof projects.retireConversation === "function") {
      // PORCH-319: the standing caller's agent row of record threads through
      // (Torch's hub entity rides a different identity family); the member
      // path resolves its own inside the service.
      await projects.retireConversation({ memberId: did, conversationId: sid, ...(agent !== undefined ? { agent: agentRow } : {}) });
    }
    // The store removals — per-key writes, each idempotent, the session
    // record last so a mid-write failure leaves every read resolvable and
    // the retry completes (never half-lands).
    for (const e of [...deletedEntries, ...trailRows]) {
      await stores.memory.delete(`entry:${e.id}`);
    }
    for (const t of topicsToDelete) {
      await stores.topics.delete(`topic:${t.id}`);
      // The notes and working context scoped to a removed topic ride its
      // namespace (the runtime's topic-scoped notes seam) and go with it.
      const noteRows = (await stores.notes.list(`note:${t.name}:`)) ?? [];
      for (const row of noteRows) {
        await stores.notes.delete(row.key);
      }
    }
    await stores.sessions.delete(`session:${sid}`);
    await stores.sessions.set(`deleted:${sid}`, { deletedAt: this.#now() });
    // The session-scoped backbone records expire through the backbone
    // service's own session-close law (never a second delete path; the
    // cross-session records are never touched here).
    if (this.#backbone) {
      try {
        await this.#backbone.expireSession({ memberId: did, sessionId: sid });
      } catch (failure) {
        this.#runtime.logLine(did, `backbone session expiry skipped: ${failure?.message ?? "unknown failure"}`);
      }
    }
    // The carry cache composes topic summaries from the one store — the
    // removed topics leave it stale; invalidation is the cache's own law
    // (the next turn re-fetches fresh).
    entity.engine?.invalidateCarry?.();
    // The steering left a queue only under a live turn (guarded above); the
    // guided flow keyed to this conversation never rides again.
    this.#steering.delete(`${did}:${sid}`);
    this.#guidedFlows.delete(`${did}:${sid}`);
    // The audited row of record (AC-1): acting member and conversation
    // deleted — no member-authored content renders in the row.
    if (this.#audit) {
      await this.#audit.record({
        type: "conversation-deleted",
        actorIdentityRef: did,
        detail: {
          conversationId: sid,
          ...(await this.#memberDetailName(did)),
          entriesRemoved: deletedEntries.length,
          topicsRemoved: topicsToDelete.length,
        },
        outcome: "recorded",
      });
    }
    // The live fan-out of record (AC-2): every subscribed surface of the
    // member drops the row without a reload; the id resolves nowhere after.
    this.#emit(did, sid, { type: "conversation.delete", did, session: sid });
    return { deleted: true };
  }

  /**
   * PORCH-288: the member-scoped removal stores over the SAME backend the
   * runtime's own stores jail on — the module-side delete family of record
   * (a member-scoped vertical over the member session store; no second
   * backend, no parallel store). Every key stays inside the member's own
   * namespace (the runtime's isolation jail carries; an escaping key
   * refuses on the runtime's refusal trail).
   */
  #removalStores(did) {
    const refuse = (attempt) => this.#runtime.logRefusal({ kind: "isolation", ...attempt });
    const store = (scope) => new MemberStore({ memberId: did, scope, backend: this.backend, refuse });
    return { sessions: store("sessions"), memory: store("memory"), topics: store("topics"), notes: store("notes") };
  }

  /**
   * PORCH-288: the audit attribution of record — the acting member's
   * resolved display name beside the ids (names, never DIDs). Nothing
   * resolvable renders nothing (never an invented name).
   */
  async #memberDetailName(did) {
    if (typeof this.#memberNames !== "function") return { member: null };
    try {
      const rows = await this.#memberNames([did]);
      const row = Array.isArray(rows) ? rows.find((r) => r?.did === did) : null;
      return { member: row?.displayName ?? null };
    } catch {
      return { member: null };
    }
  }

  /**
   * PORCH-176: a topic of the member's stream appeared or changed — one
   * member-scoped `conversation.topic` envelope (topic identity beside
   * session identity when a turn carries it; a null session for a curation
   * change, which rides no conversation). The hub's channel registry fans
   * it to every subscribed session of the member; the surfaces re-read
   * their topics of record from the one store on arrival. The fork
   * capability this event's sibling once carried is retired (PORCH-172's
   * `forkConversation`/`#copyFork` left the service per the Nov 30 ruling
   * of record — "That's what topics are for"): historical origin rows on
   * the stream render in place, never rewritten (append-only law).
   * @returns {void}
   */
  emitTopic(did, { topic, session = null } = {}) {
    if (typeof topic !== "string" || !topic.trim()) return;
    this.#emit(did, session, { type: "conversation.topic", topic });
  }

  async #runTurn({ did, text, session, onEvent, guided = false, guidedKey = null, attachmentNotes = [], attachmentMedia = [], timezone = null, firstChat = false, trigger = null, directiveNotes = [] }) {
    const turnId = randomUUID();
    // PORCH-209: the turn-time media resolution step. The member's message
    // is the only grant: each referenced post id resolves exactly one read
    // through the social module's member-scoped surface, and with no
    // reference nothing resolves on any path. The resolved media rides the
    // turn's inference request as base64 rows and never persists — never a
    // memory entry, never a context document beyond this turn.
    const visionPlan = await this.#resolveVision(did, text);
    const entity = this.#runtime.agentFor(did);
    // PORCH-184: the identity line resolves the agent's name from the
    // entity of record at turn composition (a rename carries from here on).
    const identity = await this.agents.forMember(did);
    // The settled entries of THIS turn — sliced against the pre-turn tail
    // so the response records the honest appended rows (ids and times are
    // the stream's, not ours).
    const before = (await entity.memory.bySession(session)).length;
    // PORCH-340 (pair 11, "heartbeat is not a conversation"): a heartbeat
    // wake pass renders nowhere — the rendered row class is dead on this
    // pass as a pass-kind gate (never a per-tool filter): no streaming
    // tokens, no inline activity rows, no pane activity, no settle frame,
    // no degradation card. The rows land their ordinary audit records
    // (registry machinery, owner-visible), and the pass's only exit that
    // touches the family is a qualifying post through the waking
    // machinery's post seam (heartbeat.service). The suppression is a
    // rendering-seam gate only: the loop runs exactly as on any turn.
    const wakePass = trigger != null && trigger.kind === WAKE_TRIGGER_KIND;
    const sink = wakePass ? () => {} : (event) => this.#emit(did, session, event, onEvent);
    // PORCH-181 ac-7: the turn's abort seam — the stop control aborts the
    // controller; the loop preserves the partial and settles honestly.
    const turnKey = this.#turnKey(did, session);
    const controller = new AbortController();
    const turn = { turnId, sink, session, controller };
    this.#active.set(turnKey, turn);
    // PORCH-205 (pair 10): the turn's note array is the backbone same-turn
    // invalidation seam's carrier — the block composes once now and any
    // backbone registry mutation during the loop swaps its element in
    // place (the loop re-assembles from this same array every round), so
    // the injected list state is never stale within a turn.
    // The backbone block rides beside the identity line and the
    // household/profile blocks — open cross-session todos and active
    // goals composed straight from the stored records (session-scoped
    // ones while their session is active), refreshed in-place on tool
    // mutations. An unreachable seam or nothing recorded → no block
    // (nothing invented, never an error on a turn).
    let backboneLine = null;
    try {
      const block = await this.#backboneBlock(did, session);
      backboneLine = block[0] ?? null;
    } catch {
      backboneLine = null;
    }
    // PORCH-229 (pair 9): the skills header block composes beside the
    // backbone block at the same turn-composition seam — active skills'
    // name + description + when-to-use ONLY (never an instruction body;
    // the body loads on demand with skill_load into the acting turn and
    // never rides the standing carry). Nothing recorded → no block.
    let skillsLine = null;
    try {
      skillsLine = this.#skills ? await this.#skillsNote(did) : null;
    } catch {
      skillsLine = null;
    }
    // PORCH-280 (pair 15): the turn's standing composition composes as
    // LABELED BLOCK GROUPS — the same ordered composition as before (the
    // flat notes array below carries the exact same texts in the exact
    // same order; the runtime joins every note with its own block
    // separator, so one joined group composes identically to its parts).
    // Each group carries its modal row id so the context budget's fit
    // pass measures and clamps its copy, and the breakdown modal labels
    // it. Unwired budget → the groups flatten straight through (the
    // shipped unclamped composition).
    const compositionGroups = [
      // PORCH-168: the honest-capability law; PORCH-184 (pair 3): the
      // identity line of record — the agent's own name resolved from the
      // member agent entity of record at turn composition and the owning
      // member's name from user info of record through the injected
      // resolver. PORCH-174: the guided personality-definition law rides
      // the member's ask.
      {
        id: "identity",
        parts: [
          ...(guided ? [PERSONALITY_GUIDE_LAW] : []),
          ...(await this.#turnNotes()),
          ...(await this.#identityLine(did, identity?.name ?? null)),
        ],
      },
      // PORCH-205 (pair 10): the todo/goal backbone block — open
      // cross-session todos and active goals composed straight from the
      // stored records (session-scoped ones while their session is
      // active), refreshed in-place on tool mutations.
      { id: "backbone", parts: backboneLine ? [backboneLine] : [] },
      // PORCH-229 (pair 9): the skills header block — active skills'
      // name + description + when-to-use ONLY (never an instruction
      // body; the body loads on demand with skill_load into the acting
      // turn and never rides the standing carry).
      { id: "skills", parts: skillsLine ? [skillsLine] : [] },
      // PORCH-196 (pair 3, Brian Dec 13): the household/role block
      // composes beside the identity line at the same turn-composition
      // seam, fresh per turn — households, roles, stated
      // relationships, and reachable homes ride the standing context
      // by name only; awareness, never permission.
      { id: "identity", parts: [...(await this.#householdBlock(did))] },
      // PORCH-211 (pair 9, the KVP conversion carrier): the member's own
      // user profile rides EVERY turn's composed context beside the
      // identity line and the household block — the stored keys
      // full-fidelity (never summarized away), re-read from the entity of
      // record each turn (the member's edit and the agent's write both
      // carry from the next one), and the system keys (name, timezone)
      // resolved READ-ONLY from the user's settings of record, live.
      { id: "profile", parts: [...(await this.#profileBlock(did))] },
      // PORCH-268 (pair 7): the important-info block composes beside the
      // identity and profile lines — the member agent's durable-facts
      // entries ride the standing context full-fidelity (label + value,
      // nothing summarized away, never a cached copy: the one store is
      // re-read at turn composition, so the agent's own important_info
      // write, the member's settings edit, and the member's removal all
      // carry from the next turn). Nothing recorded → no block.
      { id: "importantInfo", parts: [...(await this.#importantInfoBlock(did))] },
      // PORCH-222 (pair 1, the Dec 16 reshape, Brian Dec 16): the
      // project-context block composes beside the identity and profile
      // lines — a conversation belonging to a project carries the
      // project's other conversations' topic summaries plus the explicit
      // in-context line; the unfiled group composes nothing extra.
      { id: "summaries", parts: [...(await this.#projectBlock(did, session))] },
    ];
    // PORCH-205 (pair 10): the directive activation note rides the turn's
    // context (the member's /goal-class directive or the confirmed agent
    // proposal) so the agent answers from the activation of record.
    compositionGroups.push({ id: "identity", parts: directiveNotes });
    // PORCH-199 (pair 9): the guided get-to-know offer rides the
    // member's first conversation only — the first-chat predicate's
    // law (no populated profile keys, no migration row, first exchange).
    if (firstChat) compositionGroups.push({ id: "identity", parts: [FIRST_CHAT_LAW] });
    // PORCH-190: an attached file's parse rides the turn as context
    // notes (the landed workspace file's real content).
    compositionGroups.push({ id: "identity", parts: attachmentNotes });
    // PORCH-209: the media resolution outcome's notes ride the turn's
    // composition (what resolved and how to treat it, what the member's
    // access refused, what could not be read) — the media itself rides the
    // inference request, never these notes, never the stream.
    compositionGroups.push({ id: "identity", parts: visionPlan.notes });
    // PORCH-218: the member's own attached image/video-frame rows merge
    // beside the referenced-post rows under the turn media cap of record —
    // an overflow drops the tail with an honest stated note, never a
    // silent loss of pixels the member handed over.
    const mergedMedia = [...(visionPlan.media ?? []), ...(attachmentMedia ?? [])];
    const turnMedia = mergedMedia.slice(0, MAX_TURN_MEDIA_ITEMS);
    if (mergedMedia.length > turnMedia.length) {
      compositionGroups.push({ id: "identity", parts: [`Only the first ${MAX_TURN_MEDIA_ITEMS} attached/referenced images and frames ride this turn (the turn media cap); ${(mergedMedia.length - turnMedia.length)} were left out this turn — state that plainly, never silently.`] });
    }
    // PORCH-279 (pair 13, the image-memory law): when this turn's
    // composition carries media, the notes duty rides with it — the turn
    // records what its images show through the runtime's notes seam, and
    // later turns recall from the notes record with zero byte re-sends.
    // A turn whose media arrives only mid-turn (the workspace-read
    // promotion arm) carries the duty inside the read's own outcome note.
    if (turnMedia.length > 0) compositionGroups.push({ id: "identity", parts: [IMAGE_MEMORY_NOTES_LAW] });
    // PORCH-194: the member's browser timezone rides the turn's
    // context (the client sends it with its messages) — a scheduled
    // job they ask for interprets its schedule in this zone, never a
    // hub guess.
    if (typeof timezone === "string" && timezone.trim()) {
      compositionGroups.push({ id: "identity", parts: [THE_BROWSER_TIMEZONE_NOTE(timezone.trim())] });
    }
    // PORCH-280 (pair 15): the context budget's fit pass — the standing
    // blocks measure and clamp at this seam before any of it rides the
    // turn: machinery-class groups truncate with honest bound lines,
    // member-authored groups truncate with the modal flag, and a
    // standing side over the member's own budget compresses in the shed
    // order. COPY-ONLY: nothing here writes any store (the byte-safety
    // pins). The composed result is the SAME flat notes array in the
    // SAME order; a clamped group composes as its single copy.
    turn.notes = compositionGroups.flatMap((group) => group.parts);
    let backboneGroupAt = -1;
    if (this.#budget) {
      const budget = this.#budget.budgetFor(identity);
      let soulText = "";
      try {
        soulText = await entity.soulInjection();
      } catch {
        soulText = "";
      }
      const plan = this.#budget.planTurn({
        budget,
        soul: soulText,
        blocks: compositionGroups
          .map((group) => ({ id: group.id, text: group.parts.filter((part) => typeof part === "string" && part.length > 0).join("\n\n") }))
          .filter((block) => block.text),
        // PORCH-283: the per-profile caps table of record — the entity's
        // stored allotments (advanced mode) merged over the platform
        // defaults, read live per composition (the freshness law).
        caps: this.#budget.capsFor(identity),
        triggerNote: trigger != null ? triggerEnvelopeNote(trigger) : null,
      });
      turn.notes = plan.copies;
      backboneGroupAt = plan.ids.indexOf("backbone");
      this.#budget.setPlan(did, plan);
    } else {
      const backboneGroupAtGroup = compositionGroups.findIndex(
        (group) => group.id === "backbone" && group.parts.some((part) => typeof part === "string" && part.length > 0),
      );
      // The flat index of the backbone group's first part in turn.notes.
      backboneGroupAt =
        backboneGroupAtGroup >= 0
          ? compositionGroups
              .slice(0, backboneGroupAtGroup)
              .reduce((sum, group) => sum + group.parts.filter((part) => typeof part === "string" && part.length > 0).length, 0)
          : -1;
    }
    // PORCH-205 (pair 10): record the block's position in the active turn
    // so the in-loop recomposition can find and swap it (the position of
    // the backbone block's copy in the composed array).
    turn.backboneIndex = backboneGroupAt >= 0 ? backboneGroupAt : null;
    // PORCH-181 ac-8: the activity family rides the live envelope fan-out
    // as the loop emits it — thinking, tool_call_start/end,
    // provider_retry, turn_end — each naming its turn.
    const liveEvent = (event) => {
      const { type: kind, ...fields } = event ?? {};
      if (typeof kind !== "string") return;
      // PORCH-229 (pair 9): skills are loaded, never executed — a skill
      // load's mechanics render no activity row (no tool row, no
      // start/end activity family row).
      if (kind.startsWith("tool_call") && fields.tool === SKILL_LOAD_TOOL) return;
      sink({ type: `conversation.${kind}`, did, session, turnId, ...fields });
    };
    // PORCH-181 ac-9: the pending-steer drain rides the loop's iteration
    // boundary — the queue empties into the loop (the runtime appends the
    // entries and reports each one here).
    const steerKey = `${did}:${session}`;
    const drainSteer = async () => {
      const queued = this.#steering.get(steerKey) ?? [];
      this.#steering.delete(steerKey);
      return queued;
    };
    let result;
    try {
      result = await entity.runTurn({
        // PORCH-194 ac-6: a trigger turn rides the structured trigger
        // envelope (no user entry appended; the instruction rides the
        // invisible system composition). A member turn rides its text.
        ...(trigger != null ? { trigger } : { text }),
        session,
        signal: controller.signal,
        onToken: (delta) => sink({ type: "conversation.token", did, session, turnId, delta }),
        // PORCH-168: every tool entry reports AS the loop appends it —
        // successes and hub-side refusals alike — so the pane renders the
        // turn's real tool activity live and a refusal never sits silent.
        // PORCH-229 (pair 9): a skill load never renders an activity row —
        // the body rides its result into the turn's context alone.
        onTool: ({ entry }) => {
          if (entry?.tool === SKILL_LOAD_TOOL) return;
          sink({ type: "conversation.tool", did, session, turnId, entry });
        },
        // PORCH-165 reopen (Brian, Dec 15, 2026 — the turn rendering of
        // record): EVERY agent entry the loop appends reports AS it
        // appends — the per-round narration rows and the final answer
        // alike — so the pane renders the turn's real sequence live
        // (message / tool rows / message / tool rows / final message) and
        // the in-turn content persists through settle. The settle's own
        // answer emission below rides for the send-session contract and
        // dedupes by entry id.
        onAgentEntry: (entry) => sink({ type: "conversation.entry", did, session, entry }),
        // PORCH-236: the member's own entry surfaces at the loop's append
        // itself (the observational seam) — the emission rides its turn's
        // conversation by construction, never a member-keyed guess at the
        // inference seam (parallel turns of one member need no guess).
        onUserEntry: (entry) => sink({ type: "conversation.entry", did, session, entry }),
        onEvent: liveEvent,
        onSteer: drainSteer,
        onSteered: (entry) => sink({ type: "conversation.entry", did, session, entry, steered: true }),
        // PORCH-168: the honest-capability law rides every turn's context —
        // capability questions answer from live registry verdicts.
        // PORCH-184 (pair 3): the identity line rides every turn too —
        // the agent's own name recomposed per turn so a rename carries
        // from the next one. PORCH-173: the remembered topics ride the
        // engine's own assembly. PORCH-205 (pair 10): the notes above are
        // precomputed into `turn.notes` (with the backbone block's recorded
        // position for the same-turn invalidation).
        notes: turn.notes,
        // PORCH-209: the turn's resolved vision payload (base64 rows) rides
        // the loop's pass-through to the inference seam — never stored.
        // PORCH-218: the member's own attachment media rides beside it.
        ...(turnMedia.length > 0 ? { media: turnMedia } : {}),
        // PORCH-181 ac-4: the cap of record — configurable per member
        // (the option may resolve live); null rides the loop's default 50.
        ...(this.#loopCap !== null ? { maxToolTurns: await this.#loopCap(did) } : this.#loopCapNumber !== null ? { maxToolTurns: this.#loopCapNumber } : {}),
      });
    } catch (failure) {
      // PORCH-300 (never-silent compose degradation): a failed compose
      // (the storage-seam refusal at assembly, an isolation refusal, a
      // provider refusal at resolution) renders a NAMED, family-facing
      // degradation on the member's pane — the failure class rides the
      // envelope, a log row records the class on the runtime's trail —
      // and the activity family's turn_end keeps its settled+empty shape
      // so the pane folds its composing state and streaming bubble (a
      // refused turn never leaves a stuck Stop control or a lingering
      // Thinking row). The member's own words never sit in the record
      // with silence where a plain-language failure should be.
      // PORCH-314: a storage-SEAM record failure (the out-of-range/BSON
      // bound family the member_kv write raised on s000008-87867819)
      // composes as its own named degradation — the driver's raw copy
      // (ERR_OUT_OF_RANGE, "The value of \"offset\" ...") never renders
      // on the member's pane; the real detail rides the audit trail.
      const seam = classifyRecordSeam(failure);
      const code = seam ? seam.code : typeof failure?.code === "string" && failure.code ? failure.code : "E_TURN_COMPOSE_FAILED";
      const composeReason = typeof failure?.message === "string" && failure.message.trim() ? failure.message.trim() : "unknown failure";
      this.#runtime.logLine(did, `turn compose degradation (${failure?.name ?? "Error"}/${code}): ${composeReason}`);
      sink({
        type: "conversation.degradation",
        did,
        session,
        turnId,
        code,
        message: seam
          ? seam.message
          : `Your agent could not compose this turn (${code}) — ${composeReason}. Your message stays on this conversation's record; sending it again is safe. Nothing was saved as a reply.`,
      });
      // A failed turn still settles honestly for the member's surface: the
      // activity family's turn_end rides the existing settled+empty shape,
      // so the pane folds its composing state and streaming bubble. The
      // named degradation rides the pane above; the throw keeps the typed
      // carrier for the scheduled-turn paths' own audit rows.
      sink({ type: "conversation.turn_end", did, session, turnId, reason: "settled", empty: true });
      throw failure;
    } finally {
      this.#active.delete(turnKey);
    }
    const fresh = (await entity.memory.bySession(session)).slice(before);
    const answer = [...fresh].reverse().find((entry) => entry.role === "agent") ?? null;
    const user = fresh.find((entry) => entry.role === "user") ?? null;
    const settled = { turnId, session, user, answer, provenance: { provider: result.provenance.provider, providerClass: result.provenance.providerClass, modelId: result.provenance.modelId, at: result.provenance.at }, toolsUsed: (Array.isArray(result.toolsUsed) ? result.toolsUsed : []).filter((name) => name !== SKILL_LOAD_TOOL), toolEntries: fresh.filter((entry) => entry.role === "tool" && entry.tool !== SKILL_LOAD_TOOL), ...(result.stopped ? { stopped: true, stopReason: result.stopReason ?? "member" } : {}), ...(result.capped ? { capped: true } : {}), ...(trigger != null ? { trigger } : {}) };
    // PORCH-340: a heartbeat pass carries its output through the settle as
    // pass facts — the composed final (the pass never stored agent rows),
    // the silence reason when the runtime's effective-emptiness gate
    // filtered it, and the in-turn journal (the pass's tool and narration
    // records, for provenance and owner-visible machinery reads). None of
    // it is conversation content.
    if (wakePass) {
      const silenceReason = result.silence === "effective-empty" ? "effective-empty" : (String(result.text ?? "").trim().length === 0 ? "empty" : null);
      settled.passText = silenceReason ? "" : String(result.text ?? "");
      settled.silenceReason = silenceReason;
      settled.wakeJournal = Array.isArray(result.journal) ? result.journal : [];
    }
    // The topic this turn actually rode: a member turn's own entry, or —
    // for a trigger turn (no user entry, PORCH-194) — the conversation's
    // own topic as the settled entries carried it. "general" only when
    // nothing resolved (a trigger turn with no settled entries).
    const turnTopic = user?.topic ?? fresh[fresh.length - 1]?.topic ?? "general";
    // PORCH-174: the guided exchange completes when its draft lands — the
    // law stops riding and the conversation returns to normal.
    if (guided && answer && personalityDraftOf(answer.text) && guidedKey) this.#guidedFlows.delete(guidedKey);
    // PORCH-165 reopen (Dec 15, 2026): the turn's agent entries fan out AS
    // the loop appends them (onAgentEntry above) — the settle no longer
    // re-emits the answer (one emission per entry; the closed vocabulary).
    // The answer still rides the returned settle for the send path.
    // PORCH-280 (pair 15): the turn's context measurement summary rides
    // the SAME settle frame additively (counts, labels, and shares only —
    // never a prompt content string). The composition plan plus the
    // inference seam's final assembled-request measurement compose it;
    // the gauge's last-turn summary cache lands on the member agent
    // entity of record so the member's next arrival read sees it (a
    // write failure never errors the settled turn).
    let contextSummary = null;
    if (this.#budget) {
      const plan = this.#budget.takePlan(did);
      contextSummary = plan ? this.#budget.takeSummary(did, plan.budget, plan) : null;
      if (contextSummary) {
        contextSummary = { ...contextSummary, sessionId: session, at: this.#now() };
        try {
          await this.agents.recordContextSummary(did, contextSummary);
        } catch (failure) {
          this.#runtime.logLine(did, `gauge summary skipped: ${failure?.message ?? "unknown failure"}`);
        }
      }
      this.#budget.setPlan(did, null);
    }
    settled.context = contextSummary ?? undefined;
    sink({
      type: "conversation.state",
      did,
      session,
      turnId,
      provenance: settled.provenance,
      ...(contextSummary ? { context: contextSummary } : {}),
    });
    // PORCH-207: the general agent-message law's ONE emission point. Every
    // settled turn that produced an agent reply reports here — conversation
    // replies, a scheduled job's reply landing in its originating
    // conversation (the trigger envelope law), and delivery-law turns that
    // ride the same scheduled-turn machinery. Job provenance never creates
    // a special fire path: the trigger envelope's provenance rides the
    // report, and the active-view ruling is evaluated by the receiving
    // seam (the hub), never here. entryId is the emission idempotency key
    // of record — a repeated evaluation of the same settled entry never
    // re-fires. Fire-and-forget: the notification never gates a settled
    // turn, and a missing seam sits honestly silent.
    if (answer && !(await this.#luxClosedForNotify(did)) && !wakePass && this.#notifyAgentEntry) {
      const report = {
        did,
        sessionId: session,
        turnId,
        entryId: typeof answer.id === "string" && answer.id ? answer.id : null,
        source: typeof settled.trigger?.source === "string" ? settled.trigger.source : null,
        jobId: typeof settled.trigger?.jobId === "string" && settled.trigger.jobId ? settled.trigger.jobId : null,
        text: typeof answer.text === "string" ? answer.text : "",
      };
      try {
        const riding = this.#notifyAgentEntry(report);
        if (riding && typeof riding.catch === "function") {
          riding.catch((failure) => this.#runtime.logLine(did, `agent-entry notification skipped: ${failure?.message ?? "unknown failure"}`));
        }
      } catch (failure) {
        this.#runtime.logLine(did, `agent-entry notification skipped: ${failure?.message ?? "unknown failure"}`);
      }
    }
    // PORCH-176: the turn's topic arrived (created or counted on the member's
    // stream) — the topic event rides the fan-out beside the turn's session
    // so the member's topics render live from the one store. A heartbeat
    // pass announces no topic churn (PORCH-340: the pass renders nowhere),
    // reorders no surface, and curates nothing (its work is a review,
    // never a curation act on the family's topics).
    const record = wakePass ? null : await entity.sessions.touch(session);
    if (!wakePass) {
      this.emitTopic(did, { topic: turnTopic, session });
      // PORCH-173: the agent curates on its own as it works — the topic
      // this turn rode joins the remembered set unless the member's own
      // choice of record protects it (the hook refuses, audits, and
      // returns refused: true — never silent, never an error on a settled
      // turn).
      if (this.#curate) {
        try {
          await this.#curate({ did, topic: turnTopic });
        } catch (failure) {
          // The curation seam itself failing is an environment failure, never
          // a reason to error a settled turn: the turn stands honestly. The
          // member-protected refusal is NOT this case (the hook returns
          // refused and audits); this catch keeps the turn whole and names
          // the miss on the runtime's own trail so it is never silent.
          this.#runtime.logRefusal({
            kind: "curation",
            memberId: did,
            topic: turnTopic,
            reason: `post-turn curation could not complete: ${failure?.message ?? "unknown failure"}`,
          });
        }
      }
    }
    // PORCH-172: the agent names the conversation from its first exchange —
    // only while no label of record exists; a member-set label is never
    // overridden (the pair-7 protection law applied to the name). A
    // trigger turn never names: its work is a scheduled firing, not an
    // opening exchange (PORCH-194).
    if (before === 0 && record && record.label === null && trigger == null) {
      const label = await this.#nameFromFirstExchange(entity, record.id, user, answer);
      if (label) {
        const named = await entity.sessions.rename(record.id, label);
        this.#emit(did, session, { type: "conversation.label", did, session: record.id, label: named.label, namedBy: "agent" });
      }
    }
    // PORCH-182: the steering queue's leftovers of record — a send whose
    // ack named it steered may outlive the turn's boundaries (a turn that
    // settles before its next iteration boundary has no drain point). The
    // member's words were QUEUED, never lost: each leftover note opens its
    // own turn (the same send path, chained on the settle order) and lands
    // in the record with its answer.
    const leftoverSteerKey = `${did}:${session}`;
    const leftovers = this.#steering.get(leftoverSteerKey);
    if (Array.isArray(leftovers) && leftovers.length > 0) {
      this.#steering.delete(leftoverSteerKey);
      for (const note of leftovers) {
        const noteText = typeof note === "string" ? note : (note?.text ?? "");
        if (typeof noteText !== "string" || noteText.trim().length === 0) continue;
        this.send({ did, text: noteText, session, onEvent, guided }).catch(() => {});
      }
    }
    return settled;
  }

  /**
   * PORCH-209: the turn-time media resolution step. The member's message is
   * read for post references (the reference token grammar of record is the
   * post id of record itself, bare or inside its /posts deep link); every
   * resolved reference is the grant for exactly one read of that post as
   * the member through the injected vision surface — the member's own
   * scopes gate the read (delegation law: the agent's sight structurally
   * cannot exceed the member's vision), and with no reference NOTHING
   * resolves on any path (the no-browse law: this is a read of the member's
   * own words, never a listing, a search, or a scan of anything).
   *
   * PORCH-309 (pair-13 subject arm), beside the reference arm: a
   * reference-free turn whose message carries a member-asked subject ask —
   * "what did Sarah post?" class, the narrow grammar of record in
   * vision.js — resolves through the surface's member-gated enumeration
   * and every match reads through the SAME authorized-read pipeline as a
   * reference. A turn with neither a reference nor a subject ask resolves
   * nothing on any path; the member asks, or the member points — the
   * agent never looks on its own initiative.
   *
   * Outcome shape: `media` — the turn's base64 rows for the inference
   * request, truncated at the turn cap; `notes` — the honest outcome lines
   * the turn's composition carries (what resolved, what the member's access
   * refused, what could not be read, the unwired or capped states). The
   * media itself NEVER rides a note, never persists anywhere.
   * @returns {Promise<{ media: Array<{ mime: string, imageBase64: string }>, notes: string[] }>}
   */
  async #resolveVision(did, text) {
    const refs = postReferencesOf(text);
    // PORCH-309: the subject arm fires only in a reference-free turn — the
    // reference grammar keeps its precedence as the grant of record.
    const ask = refs.length === 0 ? subjectAskOf(text) : null;
    if (refs.length === 0 && !ask) return { media: [], notes: [] };
    if (!this.#vision || typeof this.#vision.resolvePostMedia !== "function") {
      // Fail honest, not silent: the member referenced posts and no
      // resolution path is wired on this hub.
      return { media: [], notes: visionNotesOf({ unwired: true }) };
    }
    if (ask) {
      if (typeof this.#vision.resolveSubjectMedia !== "function") {
        // Fail honest, not silent: the member asked a subject question and
        // this hub's surface carries no subject arm.
        return { media: [], notes: subjectNotesOf({ subject: ask.subject, unwired: true }) };
      }
      return this.#resolveSubjectArm(did, ask);
    }
    const media = [];
    const resolved = [];
    const unread = [];
    const unresolvable = [];
    const noMedia = [];
    let truncated = false;
    for (const postId of refs) {
      if (media.length >= MAX_TURN_MEDIA_ITEMS) {
        truncated = true;
        break;
      }
      const result = await this.#vision.resolvePostMedia({ did, postId });
      if (!result) {
        unresolvable.push(postId);
        continue;
      }
      const items = Array.isArray(result.media) ? result.media : [];
      const broken = items.filter((item) => item?.unreadable);
      if (broken.length === items.length && items.length > 0) {
        unread.push({ postId, reason: broken.map((item) => item.reason ?? "unreadable").join(", ") });
        continue;
      }
      const { rows, truncated: capped } = turnMediaRowsOf(items, { max: MAX_TURN_MEDIA_ITEMS - media.length });
      if (capped) truncated = true;
      if (rows.length === 0) {
        // A real post under the member's access that holds no photos or
        // videos: nothing to see, said plainly (never invented).
        noMedia.push(postId);
        continue;
      }
      media.push(...rows);
      resolved.push({
        postId,
        images: items.filter((item) => item?.kind === "image" && !item?.unreadable).length,
        videos: items.filter((item) => item?.kind === "video" && !item?.unreadable).length,
        frames: items
          .filter((item) => item?.kind === "video" && !item?.unreadable)
          .reduce((count, item) => count + (Array.isArray(item?.frames) ? item.frames.length : 0), 0),
      });
    }
    const notes = [...visionNotesOf({ resolved, unread, unresolvable, truncated })];
    if (noMedia.length > 0) {
      const suffix = noMedia.length === 1 ? " resolved and carries no photos or videos" : " resolved and carry no photos or videos";
      notes.push(`Referenced post${noMedia.length === 1 ? "" : "s"} ${noMedia.join(", ")}${suffix} — describe their words only, and invent no media.`);
    }
    return { media, notes };
  }

  /**
   * PORCH-309 (pair-13 subject arm): the member-asked resolution's turn
   * assembly. The ask is the member's grant; every matched post already
   * read through the SAME authorized-read and frame pipeline (the
   * social-side surface runs the reference arm's own post read per match).
   * This step shapes the turn's payload: base64 rows under the turn media
   * cap, plus the honest subject notes (what resolved, what resolved
   * without media, what could not be read, nothing-matched, capped).
   * Pixels ride the inference request exactly once and never persist.
   * @returns {Promise<{ media: Array<{ mime: string, imageBase64: string }>, notes: string[] }>}
   */
  async #resolveSubjectArm(did, ask) {
    const result = await this.#vision.resolveSubjectMedia({ did, subject: ask.subject });
    if (!result) {
      // The surface holds the subject arm but refused the ask itself —
      // never a silent skip; the honest nothing-resolved note answers.
      return { media: [], notes: subjectNotesOf({ subject: ask.subject }) };
    }
    const matches = Array.isArray(result.matched) ? result.matched : [];
    const media = [];
    let resolvedCount = 0;
    let noMediaCount = 0;
    let unreadCount = 0;
    for (const match of matches) {
      const items = Array.isArray(match?.media) ? match.media : [];
      const broken = items.filter((item) => item?.unreadable);
      if (items.length > 0 && broken.length === items.length) {
        unreadCount += 1;
        continue;
      }
      const { rows, truncated: capped } = turnMediaRowsOf(items, { max: MAX_TURN_MEDIA_ITEMS - media.length });
      if (rows.length === 0) {
        // A real post under the member's access that holds no photos or
        // videos: nothing to see, said plainly (never invented).
        noMediaCount += 1;
        if (capped) break;
        continue;
      }
      media.push(...rows);
      resolvedCount += 1;
      if (capped) break;
    }
    return {
      media,
      notes: subjectNotesOf({
        subject: ask.subject,
        resolvedCount,
        noMediaCount,
        unreadCount,
        truncated: Boolean(result.truncated),
      }),
    };
  }

  /**
   * The agent's first-exchange naming call (PORCH-172): the profile-routed
   * seam composes a plain-language name for the conversation. A naming
   * failure never errors the settled turn — the honest fallback names the
   * conversation from the exchange's own words. PORCH-215 (source
   * exclusion at the write seam): only a content-derived name writes — a
   * reply carrying the machinery-vocabulary or positional-ghost class
   * (setup-flow vocabulary, machinery labels, structural phrases) is
   * refused and the label of record stays null, so the member's list never
   * gains a machinery-titled conversation ("PERSONALITY SETUP AND
   * TESTING" cannot store); the member's own words name the conversation
   * when the model's reply refuses.
   */
  async #nameFromFirstExchange(entity, sessionId, user, answer) {
    let generated = null;
    try {
      const response = await this.#inference.complete({
        memberId: entity.memberId,
        sessionId,
        messages: [
          ...[NAMING_LAW].map((content) => ({ role: "system", content })),
          { role: "user", content: `Name this conversation. Its opening exchange:\n\nMember: ${excerptLabel(user?.text) ?? "(nothing)"}\nAgent: ${excerptLabel(answer?.text) ?? "(nothing yet)"}` },
        ],
      });
      generated = nameOfRecord(response?.text);
    } catch (failure) {
      if (failure?.code === "E_PROFILE_UNASSIGNED" || failure?.code === "E_STORE_NOT_CONFIGURED") throw failure;
      generated = null;
    }
    if (generated && !isMachineryTitle(generated)) return generated;
    const fallback = excerptLabel(user?.text);
    return fallback && !isMachineryTitle(fallback) ? fallback : null;
  }

  /**
   * The standing laws of one turn: the capability law of record (PORCH-168)
   * and, when the member asked, the guided personality law (PORCH-174).
   * PORCH-178 moved the memory carry out of the module entirely — the
   * runtime's memory engine assembles the [Memory] section (remembered
   * topics ride title + summary + topicId cross-session; retired topics
   * title-only; demoted ones ride nothing; the bounded active window is
   * the only full-fidelity context and the prefix never carries raw full
   * history). The module no longer rides memory content — one assembly,
   * the runtime's, never a member-side copy.
   */
  async #turnNotes() {
    return [CAPABILITY_LAW, WORKSPACE_ORGANIZATION_LAW];
  }

  /**
   * PORCH-184 (pair 3, Brian Dec 13): the identity line of record — the
   * agent's own name resolved from the member agent entity of record (the
   * ONE source the agent settings block reads and writes; never a surface
   * copy) and the owning member's name resolved from user info of record
   * through the injected resolver (never an opaque identifier). It
   * recomposes EVERY turn, so a rename carries from the next turn without
   * a personality-version write and without touching history, and the name
   * is never only a surface label.
   * @returns {Promise<string[]>} the line (none when the agent is unknown)
   */
  async #identityLine(did, agentName) {
    if (typeof agentName !== "string" || !agentName.trim()) return [];
    let memberPart = "";
    if (this.#memberNames) {
      try {
        const rows = await this.#memberNames([did]);
        const mine = Array.isArray(rows) ? rows.find((row) => row?.did === did) : null;
        if (typeof mine?.displayName === "string" && mine.displayName.trim()) {
          memberPart = ` You belong to ${mine.displayName.trim()} — you know the member by name, from their user info of record.`;
        }
      } catch {
        // An unreachable identity seam never errors a settled turn: the
        // line rides with the agent's own name alone.
      }
    }
    return [
      `Identity of record: your name is “${agentName.trim()}” — the name comes from this agent's own settings and is current as of this turn, never only a label on a screen.` + memberPart,
    ];
  }

  /**
   * PORCH-205 (pair 10): the same-turn invalidation law's seam — the
   * registry's execute seam wrapped so a backbone tool mutation refreshes
   * the turn's backbone block before the loop's next assembly, so the
   * injected list state is never stale within a turn. The `list` surface
   * passes through verbatim; the wrapper is observational on every
   * non-backbone call. When no backbone is wired the tools seam returns
   * unchanged.
   * @param {{ list: (context?: object) => Promise<unknown[]>, execute: (name: string, args: object, authority: object) => Promise<unknown> }} tools
   * @returns {object}
   */
  #instrumentedTools(tools) {
    if (!this.#backbone) return tools;
    return {
      list: (context) => tools.list(context),
      execute: async (name, args, authority) => {
        const result = await tools.execute(name, args, authority);
        if (BACKBONE_TOOL_NAMES.includes(name)) {
          // PORCH-236: the mutation's own turn is addressed per conversation
          // (the authority carries the acting turn's session) — a parallel
          // turn of another conversation is never touched.
          await this.#refreshBackboneBlock(authority?.memberId, authority?.sessionId ?? null);
        }
        return result;
      },
    };
  }

  /**
   * PORCH-283: the recomposition's backbone cap of record — the profile's
   * own allotment (advanced mode) read live from the entity of record;
   * an unset allotment, an unreachable seam, or a missing budget composes
   * the platform default (never an error on a turn).
   */
  async #backboneCapFor(did) {
    try {
      const caps = this.#budget?.capsFor(await this.agents.forMember(did));
      return typeof caps?.backbone === "number" && caps.backbone >= 1 ? caps.backbone : CONTEXT_BACKBONE_CAP;
    } catch {
      return CONTEXT_BACKBONE_CAP;
    }
  }

  /**
   * PORCH-205 (pair 10): recompose the active turn's backbone block after
   * a registry mutation. The block rides the turn's notes array at its
   * recorded index — the loop re-assembles from the same array every
   * round, so swapping the element in place is the invalidation. An empty
   * recomposition removes the element (nothing invented); a recomposition
   * failure keeps the previous block (never errors a landed mutation).
   * @returns {Promise<void>}
   */
  async #refreshBackboneBlock(did, sessionId = null) {
    // PORCH-236: the refresh addresses the acting turn by its conversation
    // (did:session). A sessionless authority falls back to the member's one
    // live turn (any conversation) — the same fallback the stop plane uses.
    let turn = null;
    if (typeof sessionId === "string" && sessionId.trim().length > 0) {
      turn = this.#active.get(this.#turnKey(did, sessionId)) ?? null;
    } else {
      for (const [key, candidate] of this.#active) {
        if (key.startsWith(`${did}:`)) {
          turn = candidate;
          break;
        }
      }
    }
    if (!turn || turn.backboneIndex == null || !Array.isArray(turn.notes)) return;
    try {
      let block = await this.#backboneNote(did, turn.session);
      // PORCH-280 (pair 15): the budgeted composition clamps even the
      // in-turn recomposed copy (copy-side only — the store's records
      // never change to fit). PORCH-283: the clamp reads the profile's
      // own allotment of record (advanced mode), live per recomposition.
      if (block && this.#budget) {
        block = clipBlockCopy({ text: block, cap: await this.#backboneCapFor(did) }).text ?? block;
      }
      if (block) {
        turn.notes[turn.backboneIndex] = block;
      } else {
        turn.notes.splice(turn.backboneIndex, 1);
        turn.backboneIndex = null;
      }
    } catch {
      // An unreachable backbone seam during the recomposition keeps the
      // previous block — the mutation stands (it was audited at the
      // service), the note catches up on the next turn.
    }
  }

  /**
   * PORCH-205 (pair 10): the backbone standing block of record — the open
   * cross-session todos and the active goals (cross-session, plus the
   * session-scoped ones while their session is active), composed straight
   * from the stored records per call (title plus one-line status; never a
   * cached copy, never a summary substitution). Absent service or an
   * unreachable seam → no block (the graceful pattern the identity line
   * and household block already carry).
   * @returns {Promise<string[]>}
   */
  async #backboneBlock(did, session) {
    if (!this.#backbone) return [];
    const note = await this.#backboneNote(did, session);
    return note ? [note] : [];
  }

  async #backboneNote(did, session) {
    const lines = await this.#backbone.standingNotes({ memberId: did, sessionId: session });
    return lines.length > 0 ? lines.join("\n") : null;
  }

  /**
   * PORCH-229 (pair 9): the skills header block of record — the agent's own
   * skill library composed straight from the active records each turn,
   * headers ONLY (name, description, when-to-use). A skill's full
   * instructions never ride the standing context anywhere (source pin);
   * the on-demand load is the skill_load registry tool, whose result
   * re-enters this turn alone. Absent service or an unreachable seam →
   * no block.
   * @returns {Promise<string|null>}
   */
  async #skillsNote(did) {
    const headers = await this.#skills.header({ memberId: did });
    if (!Array.isArray(headers) || headers.length === 0) return null;
    const lines = headers.map((skill) =>
      `- ${skill.name} — ${skill.description}${skill.whenToUse ? ` (when to use: ${skill.whenToUse})` : ""}`,
    );
    return [
      "Your skill library — skills you wrote and keep for this member. Each line is a skill's header: name, description, and when to use it.",
      "When the moment matches a skill's when-to-use, load its full instructions with the skill_load tool; the body rides that turn alone and never persists here.",
      ...lines,
    ].join("\n");
  }

  /**
   * PORCH-205 (pair 10): the member's goal-directive detection point —
   * turn composition parses the /goal-class directive against the active
   * conversation and creates the goal record scoped per the member's
   * words; a staged agent proposal activates only on the member's explicit
   * confirmation in the conversation that carried it. Both activations
   * happen BEFORE the turn opens, so the injected backbone block of this
   * very turn already carries the goal. The returned note rides the turn's
   * context so the agent answers from the activation of record (never a
   * second invented write).
   * @returns {Promise<string[]>} the directive notes the turn rides
   */
  async #applyBackboneDirectives(did, text, session) {
    if (!this.#backbone) return [];
    const pending = this.#backbone.pendingProposal({ memberId: did, sessionId: session });
    if (pending && GOAL_CONFIRM.test(text)) {
      const confirmed = await this.#backbone.confirmProposal({ memberId: did, sessionId: session });
      if (confirmed) {
        return [
          `The member just confirmed the goal you proposed — it is active of record now: “${confirmed.objective}” (${confirmed.scope}; completion: ${confirmed.completionCondition}). ` +
            "Announce the goal as live and work it through your todo and goal tools.",
        ];
      }
    }
    if (!GOAL_DIRECTIVE.test(text)) return [];
    const parsed = parseGoalDirective(text);
    const record = await this.#backbone.createGoal({ memberId: did, sessionId: session, objective: parsed.objective, completionCondition: parsed.completionCondition, scope: parsed.scope });
    return [
      `The member set this goal in their own words just now — it is active of record already: “${record.objective}” (${record.scope}; completion: ${record.completionCondition}). ` +
        "Acknowledge it plainly; work it through your todo and goal tools, and mark it achieved with its evidence-of-record in the conversation when the condition is met.",
    ];
  }

  /**
   * PORCH-196 (pair 3, Brian Dec 13): the household standing-context
   * block of record — the member's households and roles in each, the
   * stated relationships the records resolve, and the homes the member's
   * access records reach, composed beside the identity line at the same
   * turn-composition seam (the hub's own records, resolved fresh EVERY
   * turn so a revoked grant, changed membership, or rename carries from
   * the next one; never a cached read, never a parallel store, never a
   * personality-version write). Awareness is not permission: the block
   * names and roles only, resolves exactly the member's own world, and
   * touches nothing in the delegation seam. Absent resolver, an
   * unreachable seam, or nothing resolvable → no block (nothing
   * invented, never a guessed relationship).
   * @returns {Promise<string[]>} the per-turn household lines
   */
  async #householdBlock(did) {
    if (!this.#household) return [];
    try {
      return await this.#household.standingBlock(did);
    } catch {
      // A resolver that itself fails never errors a settled turn — the
      // graceful pattern the identity line already carries.
      return [];
    }
  }

  /**
   * PORCH-222 (pair 1, the Dec 16 reshape, Brian Dec 16: "update memory
   * model to send all topic summaries for the project (unless it's
   * general) indicate that the user is specifically in the context of a
   * project"): the project-context block of record — composed at the
   * turn-composition seam beside the identity and profile lines, fresh
   * EVERY turn (dynamic per turn: renames, conversation moves, and
   * membership edits re-compose from the next one; never written into
   * personality instances; no DIDs, no secret strings).
   *
   * The active session's project membership resolves from the projects
   * records: the unfiled group (no membership) composes NOTHING extra
   * (no invented project framing). A project membership composes the
   * block: the explicit statement that the member is working in the
   * context of that project, plus the topic summaries of the project's
   * OTHER conversations read from the one store (the runtime's refreshed
   * title/summary records through this conversation's own entity — no
   * second store, no parallel memory read). Member curation carries
   * unchanged: a retired (deprecated) topic never enters the block; the
   * runtime's manual-set guards hold everywhere; nothing here writes.
   *
   * The block is bounded (a composition cap, never a store change and
   * never a second store): summaries beyond the cap drop oldest-first
   * with an honest count — their topics stay retrievable through the
   * runtime's retrieval machinery. Absent resolver, an unreachable seam,
   * or a member with no store → no block (nothing invented, never an
   * error on a turn).
   * @returns {Promise<string[]>}
   */
  async #projectBlock(did, session) {
    if (!this.#projects) return [];
    try {
      const service = this.#projects();
      if (!service || typeof service.projectForConversation !== "function") return [];
      const hit = await service.projectForConversation(did, session);
      if (!hit || !hit.name) return []; // the unfiled group composes no block
      const others = (Array.isArray(hit.conversationIds) ? hit.conversationIds : []).filter((id) => id !== session);
      const head = `Project context: the conversation you are in belongs to the member's project “${hit.name}” — the member is working in the context of that project.`;
      // PORCH-247 (the context anchor of record): when the project's
      // workspace directory has been seeded, the block carries its path —
      // the agent files the project's work under it without being told.
      // A project with no directory claim yet (unconfigured workspace, a
      // skipped seeding) anchors nothing — never an invented path.
      const anchor = hit.workspaceDir
        ? `Project anchor: the project's workspace directory is “${hit.workspaceDir}/” — file the work you do for this project there.`
        : null;
      if (others.length === 0) return anchor ? [head, anchor] : [head];
      const entity = this.memberEntity(did);
      const seen = new Set();
      const rows = [];
      for (const otherSession of others) {
        const topics = new Set();
        try {
          const entries = await entity.memory.bySession(otherSession);
          for (const entry of entries ?? []) {
            if (typeof entry?.topic === "string" && entry.topic) topics.add(entry.topic);
          }
        } catch {
          // A session that cannot be read this turn composes nothing of
          // its topics — the block stays honest to what the store gave.
        }
        for (const name of topics) {
          if (seen.has(name)) continue;
          seen.add(name);
          const record = await entity.topics.byName(name);
          // Curation carries: a retired (deprecated) topic never enters
          // the block; a topic with no summary yet renders its title.
          if (!record || record.deprecated) continue;
          const title = typeof record.title === "string" && record.title.trim() ? record.title.trim() : name;
          // PORCH-283 (Brian, December 19, 2026): the per-topic bound of
          // record — each summaries ENTRY's composed copy clamps to the
          // 100-token per-topic bound (mechanical truncation, machinery
          // class) before the block's aggregate bound applies. Copy-only:
          // the topic record renders byte-identical (the store never
          // sees a clamp).
          const entry = `- ${title}${typeof record.summary === "string" && record.summary.trim() ? ` — ${record.summary.trim()}` : ""}`;
          rows.push(entry.length > TOPIC_SUMMARY_TOPIC_CAP_CHARS ? entry.slice(0, TOPIC_SUMMARY_TOPIC_CAP_CHARS) : entry);
        }
      }
      const bounded = rows.slice(0, PROJECT_BLOCK_TOPIC_CAP);
      const lines = [
        "The project's conversations, by their topics (from the one store, current as of this turn — the member's curation choices stand):",
        ...bounded,
      ];
      if (rows.length > bounded.length) {
        lines.push(`(${rows.length - bounded.length} further topics of the project sit beyond this block's bound — their full record stays retrievable.)`);
      }
      return [head, ...(anchor ? [anchor] : []), ...lines];
    } catch {
      // An unreachable projects seam never errors a settled turn — the
      // graceful pattern the identity line and household block carry.
      return [];
    }
  }

  /**
   * PORCH-268 (pair 7): the important-info block of record — the member
   * agent's durable important-info entries compose full-fidelity into
   * the turn's context beside the identity and profile lines (label +
   * value, nothing summarized away, never a cached copy: the one store
   * is re-read at turn composition, so the agent's own important_info
   * write, the member's settings edit, and the member's removal all
   * carry from the next turn). Nothing recorded composes nothing (the
   * honest zero); an unreachable seam or an agent that exists but has
   * never stored an entry never errors the settled turn — the graceful
   * pattern the identity line and household block carry.
   * @returns {Promise<string[]>}
   */
  async #importantInfoBlock(did) {
    try {
      const entity = this.#runtime.agentFor(did);
      const rows = await entity.importantInfo();
      const entries = rows
        .filter((row) => typeof row?.key === "string" && row.key.trim() && typeof row?.value === "string" && row.value.trim())
        .map((row) => `${row.key.trim()}: ${row.value.trim()}`);
      if (entries.length === 0) return [];
      return [
        `Important info you keep about the member and their household — current as of this turn, nothing summarized away: ${entries.join("; ")}. They can see, edit, or remove these entries from your agent settings; their choices stand.`,
      ];
    } catch {
      return [];
    }
  }

  /**
   * PORCH-211 (pair 9, the KVP conversion carrier): the user-profile block
   * of record — the member's own profile, composed full-fidelity into the
   * turn's context beside the identity line (never summarized away, never
   * a cached copy: the entity of record is re-read at turn composition, so
   * the member's settings edit and the agent's audited tool write both
   * carry from the next turn). The stored keys ride in plain key-value
   * rows (unfilled seeds and empty values render nothing — nothing
   * invented); the system keys (name, timezone) resolve READ-ONLY from
   * the user's settings of record, live per turn; and the composed-fresh
   * current-time line (PORCH-224) rides beside them EVERY turn — fresh
   * when the timezone of record resolves, honestly degraded when it does
   * not. The stored keys and the name never invent anything.
   * @returns {Promise<string[]>}
   */
  async #profileBlock(did) {
    const identity = await this.agents.forMember(did);
    const rows = Array.isArray(identity?.profileKeys)
      ? identity.profileKeys.filter((pair) => typeof pair?.key === "string" && pair.key.trim() && typeof pair?.value === "string" && pair.value.trim())
      : [];
    const stored = rows.map((pair) => `${pair.key.trim()}: ${pair.value.trim()}`).join("; ");
    // The system keys of record, resolved live from the user's settings of
    // record: the identity services' name and the member record's
    // controller-written timezone. Unreachable seams and unset values omit
    // their row (never invented, never a DID, never a second store).
    const system = [];
    let timezone = null;
    if (this.#memberNames) {
      try {
        const found = await this.#memberNames([did]);
        const mine = Array.isArray(found) ? found.find((row) => row?.did === did) : null;
        if (typeof mine?.displayName === "string" && mine.displayName.trim()) {
          system.push(`Name: ${mine.displayName.trim()}`);
        }
      } catch {
        // An unreachable identity seam omits the row — nothing invented.
      }
    }
    if (this.#memberTimezones) {
      try {
        const found = await this.#memberTimezones([did]);
        const mine = Array.isArray(found) ? found.find((row) => row?.did === did) : null;
        if (typeof mine?.timezone === "string" && mine.timezone.trim()) {
          timezone = mine.timezone.trim();
          system.push(`Timezone: ${timezone}`);
        }
      } catch {
        // An unreachable identity seam omits the row — nothing invented.
      }
    }
    // PORCH-224: the composed-fresh current-time line rides beside the
    // profile rows (pair 9's current-time ruling; the Dec 16 clock-drift
    // carrier) — EVERY turn, fresh or honestly degraded, never absent.
    const timeNote = this.#currentTimeNote(did, timezone);
    if (!system.length && !stored) return [timeNote];
    const parts = [];
    if (system.length) {
      parts.push(`from their settings, read-only (never asked): ${system.join("; ")}`);
    }
    if (stored) {
      parts.push(`their keys, in their own words: ${stored}`);
    }
    return [
      `About the member you serve — their profile, current as of this turn, ${parts.join(". ")}.`,
      timeNote,
    ];
  }

  /**
   * PORCH-224: the composed-fresh current-time line of record (pair 9's
   * current-time ruling; the Dec 16 clock-drift defect carrier). Reads the
   * hub clock AT turn composition, formatted in the member's timezone of
   * record — never a session-start timestamp, never a cached read, never a
   * stored key (both profile write paths already refuse a current-time
   * key). A source that is missing (no timezone of record), unresolvable
   * (an invalid zone), or unreadable (the clock read fails) composes the
   * honest degradation marker instead of a specific time — a wrong-but-
   * quiet composition never ships — and the staleness detection lands on
   * the runtime's per-member trail.
   * @param {string} did
   * @param {string | null} timezone the member's timezone of record (null when unset)
   * @returns {string} the per-turn current-time note
   */
  #currentTimeNote(did, timezone) {
    const zone = typeof timezone === "string" && timezone.trim() ? timezone.trim() : null;
    let stamp = null;
    try {
      stamp = this.#now();
    } catch {
      stamp = null;
    }
    if (typeof stamp !== "string" || !stamp.trim() || Number.isNaN(Date.parse(stamp))) {
      // A wrong-but-quiet composition never ships (ac-3): the note degrades
      // honestly and the detection lands on the trail.
      this.#logTimeStaleness(did, "the hub clock could not be read at turn composition");
      return "Current time: unknown — the hub clock could not be read for this turn. Do not state a specific current time or date this turn; if the member asks the time, say the hub clock is not answering, and hedge every relative time framing.";
    }
    if (!zone) {
      this.#logTimeStaleness(did, "the member's timezone of record is unset — no local-time composition is possible");
      return "Current time: unknown — the member's timezone of record is not configured, so their local time cannot be stated reliably. Never assert a specific current local time; if they ask, say you can't tell their local time accurately until their timezone is set in their settings.";
    }
    let formatted;
    try {
      formatted = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(new Date(stamp));
    } catch {
      this.#logTimeStaleness(did, `the member's timezone of record (${zone}) is not a resolvable zone`);
      return `Current time: unknown — the member's timezone of record (${zone}) does not resolve to a real zone, so their local time cannot be stated reliably. Never assert a specific current local time.`;
    }
    return `Current time: ${formatted} (${zone}) — read fresh from the hub clock as this turn composed. Treat it as the current time for this whole turn, and never state a current time carried from an earlier turn, an earlier context row, or your own memory of one.`;
  }

  /**
   * PORCH-224 (ac-3): the staleness-detection event of record — the
   * runtime's per-member trail (the same seam the curation and
   * notification misses ride), never a member-visible render and never a
   * turn error.
   * @param {string} did
   * @param {string} reason
   * @returns {void}
   */
  #logTimeStaleness(did, reason) {
    try {
      this.#runtime.logLine(did, `time-context staleness detected at turn composition: ${reason}`);
    } catch {
      // The trail row is hygiene; a dead seam never errors a turn.
    }
  }

  /**
   * PORCH-211 (pair 9, the KVP conversion carrier): the first-chat
   * predicate of record. The guided get-to-know offer fires ONLY when the
   * member holds no profile keys (beyond the seeded-empty defaults —
   * Interests/Hobbies stand empty at creation, so "no keys" means no
   * key carries a populated value), no migration of record exists, and
   * their stream is still empty (their first conversation opening). A
   * populated profile never fires it; a migrated member never fires it;
   * an ongoing conversation never re-fires it. An unreachable migration
   * seam never errors a turn — the predicate rests on the keys in that
   * case.
   * @returns {Promise<boolean>}
   */
  async #firstChatPredicate(did, agent) {
    if (!agent) return false;
    const populated = Array.isArray(agent.profileKeys)
      ? agent.profileKeys.some((pair) => typeof pair?.value === "string" && pair.value.trim())
      : false;
    if (populated) return false;
    if (this.#migrated) {
      try {
        if (await this.#migrated(did)) return false;
      } catch {
        // Unreachable seam — treated as not migrated; the keys' own
        // emptiness still gates the ride.
      }
    }
    const rows = await this.#runtime.agentFor(did).memory.all();
    return rows.length === 0;
  }

  /** The default (standing) conversation record of record — minted on demand. */
  async #ensureDefault(did) {
    const entity = this.#runtime.agentFor(did);
    const existing = await entity.sessions.get(SESSION_DEFAULT);
    return existing ?? entity.sessions.create({ id: SESSION_DEFAULT });
  }

  /**
   * Resolve (and register, for the standing conversation) the session a
   * call rides. Anything else must be a real session on the member's own
   * stream — a foreign id is simply not there.
   * @returns {Promise<string>}
   */
  async #resolveSession(did, session) {
    if (session === undefined || session === null) return SESSION_DEFAULT;
    if (typeof session !== "string" || session.trim().length === 0) {
      return fail("E_VALIDATION", "A conversation ride-along must name a real conversation of yours.");
    }
    if (session === SESSION_DEFAULT) {
      await this.#ensureDefault(did);
      return session;
    }
    const record = await this.#runtime.agentFor(did).sessions.get(session);
    if (!record) {
      return fail("E_CONVERSATION_NOT_FOUND", "That conversation is not on your agent's stream.");
    }
    return session;
  }

  /** The single fan-out point: the member's did is the routing key of record. */
  #emit(did, session, event, onEvent = null) {
    const envelope = { ...event, did, session };
    if (this.emit) this.emit(did, envelope);
    if (typeof onEvent === "function") onEvent(envelope);
  }

  /** Fail closed when the hub never wired its storage seam — never a fake in-memory history. */
  #requireStore() {
    if (!this.backend) {
      return fail("E_STORE_NOT_CONFIGURED", STORE_NOT_WIRED);
    }
  }
  /**
   * PORCH-306: the notification emission's availability gate (the
   * PORCH-207 settle point composes it live): a closed member's settled
   * agent-entry notification never sends, and the skip records on the
   * one audit trail (never silent).
   */
  async #luxClosedForNotify(did) {
    if (!this.#lux) return false;
    if (await this.#lux.enabledFor(did)) return false;
    if (this.#audit) {
      await this.#audit.record({
        type: "lux-notify-skipped",
        actorIdentityRef: did,
        detail: { did, reason: "lux-disabled" },
        outcome: "recorded",
      });
    }
    return true;
  }

}

/**
 * PORCH-319: the shared entries-page assembler — ONE page shape (the
 * member-experience history read) whose single builder every chat surface
 * consumes: the member read above and the Torch standing surface's read
 * alike feed the pane from the same {session, entries, hasMore, topics}
 * page. Topic pointer resolution, the topic index, and the page window
 * ride the same code — read-only, no writes, no second shape anywhere.
 * @param {{ entity: object, record: object, sessionId: string, before?: string | null, limit?: unknown, topic?: string | null }} input
 * @returns {Promise<{session: object, entries: object[], hasMore: boolean, topics: object[], topic?: string}>}
 */
export async function agentEntriesPage({ entity, record, sessionId, before = null, limit, topic = null }) {
  let entries = await entity.memory.bySession(sessionId);
  // PORCH-284: the session's COMPLETE topic index rides every entries
  // read — the selector's read path of record is the one store's full
  // topic set for this session, never bounded by the served messages
  // window (the pane's loaded window is its own rendering state). Built
  // from the full session stream before any windowing or slicing, in the
  // stream's first-appearance order; rows ride the shared memory
  // projection (id of record, title, curation state) exactly as the
  // memory view's topics read renders them. Read-only: nothing in the
  // store is reorganized or rewritten by this index.
  const [topicRows, curation] = await Promise.all([
    entity.topics.list(),
    entity.memory.curationState(),
  ]);
  const indexNames = [];
  entries.forEach((entry) => {
    const name = entry?.topic;
    if (typeof name === "string" && name && !indexNames.includes(name)) indexNames.push(name);
  });
  const topicRowByName = new Map(topicRows.map((row) => [row.name, row]));
  // Every session entry's topic has a store row (the runtime's ensure
  // precedes its append), so the map resolves; an unresolvable name
  // renders nowhere rather than inventing a row.
  const topicIndex = indexNames
    .filter((name) => topicRowByName.has(name))
    .map((name) => {
      const row = topicRowByName.get(name);
      return topicProjection(row, curation.get(row.name) ?? null);
    });
  // PORCH-235: the topic pointer's resolution and session-consistency
  // check, resolved against this read's topic rows of record.
  let scopedTopicName = null;
  if (topic !== null && topic !== undefined && topic !== "") {
    if (typeof topic !== "string" || !topic.trim()) {
      return fail("E_CONVERSATION_NOT_FOUND", "That conversation pointer does not resolve on your stream.");
    }
    const topicRow = topicRows.find((row) => row?.id === topic) ?? null;
    if (!topicRow) {
      return fail("E_CONVERSATION_NOT_FOUND", "That conversation pointer does not resolve on your stream.");
    }
    let lastTopicIndex = -1;
    entries.forEach((entry, index) => {
      if (entry?.topic === topicRow.name) lastTopicIndex = index;
    });
    if (lastTopicIndex < 0) {
      return fail("E_CONVERSATION_NOT_FOUND", "That topic is not part of this conversation.");
    }
    scopedTopicName = topicRow.name;
    // The window of record ends at the topic's own last entry: the
    // landed view opens at the topic's reading position.
    entries = entries.slice(0, lastTopicIndex + 1);
  }
  const cap = pageLimit(limit);
  const cursor = typeof before === "string" && before ? before : null;
  const eligible = cursor ? entries.filter((e) => String(e.id).localeCompare(cursor) < 0) : entries;
  const windowStart = Math.max(0, eligible.length - cap);
  const window = eligible.slice(windowStart);
  return {
    session: sessionProjection(record),
    entries: window,
    hasMore: windowStart > 0,
    // PORCH-284: the complete session topic index — every topic of the
    // session, regardless of the served window.
    topics: topicIndex,
    ...(scopedTopicName ? { topic: scopedTopicName } : {}),
  };
}

/** @returns {number} a page bound: the caller's limit clamped to the record */
function pageLimit(limit) {
  const n = Number(limit ?? CONVERSATION_PAGE_DEFAULT);
  if (!Number.isInteger(n) || n < 1) {
    return fail("E_VALIDATION", "History serving takes a whole-number page size.");
  }
  return Math.min(n, CONVERSATION_PAGE_MAX);
}

/** @returns {string | null} the label a creation may carry (null when absent) */
function normalizeLabelOrNothing(label) {
  if (label === null || label === undefined) return null;
  if (typeof label !== "string") {
    return fail("E_VALIDATION", "A conversation label is plain words.");
  }
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** @returns {string | null} one bounded, single-line excerpt of an exchange */
function excerptLabel(text) {
  if (typeof text !== "string") return null;
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > 60 ? `${line.slice(0, 57)}…` : line;
}

/** @returns {string | null} the model's naming reply as the label of record */
function nameOfRecord(text) {
  if (typeof text !== "string") return null;
  const cleaned = text.replace(/^["'\u201c\u201d\s]+|["'\u201c\u201d\s]+$/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > 80) return null;
  return cleaned.length > 60 ? excerptLabel(cleaned) : cleaned;
}
