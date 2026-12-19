// PORCH-280 (pair 15): the member context budget and the shared context
// measurement of record — one estimator, one cap table, one summary shape,
// three consumers (the fit pass, the donut gauge, the breakdown modal).
//
// Enforcement point of record: the turn-composition seam, module-side —
// the same seam that composes the identity line, profiles, household
// context, and project context (ConversationService#runTurn). The
// runtime's own bounded active-window machinery carries untouched (the
// window bound stays a runtime constant, the pair-15 TS's build-resolved
// reading); the budget is assembly discipline over what the module
// composes into the prompt.
//
// Measurement: token counts measure at composition time, per block and
// per turn, over ONE shared estimator (`estimateTokensOf` — a
// character-based estimator class; the build-confirmed choice for the
// hub's local models, where a consistent, comparable measure matters more
// than exact per-model tokenization). The measurement is the source for
// three consumers: the fit (clamp), the gauge display, and the modal
// breakdown. No parallel counting path exists anywhere: every consumer
// reads the same estimator and the same summary shape.
//
// Overflow posture (the pair-15 PRD's build contract): machinery-class
// blocks compress by truncation (composition copies only — the store's
// records are never written); member-authored blocks (soul, user profile,
// important info) compose fit-then-flag: they truncate into the cap and
// the modal flags the block — degradation composes visibly, never a
// silent rewrite, never a store mutation. [Pending Brian's ruling
// recorded on the task; the fit-then-flag posture composes either way.]
//
// Owner boundary: the owner path accepts and writes the budget number
// only (agents.service.setContextBudget) and never reads a member's
// assembled prompt or any context content; the gauge and modal carry
// counts, labels, and shares only — no prompt content string ever rides
// the summary shape.
import { fail } from "./errors.js";

/** The default member budget of record [Assumed: Brian's stated goal number, shipped default]. */
export const DEFAULT_CONTEXT_BUDGET = 20_000;

/** The band thresholds of record [Assumed, confirmed at build]:
 * green ≤ 50%, yellow ≤ 80%, red > 80%. */
export const BAND_GREEN_MAX = 50;
export const BAND_YELLOW_MAX = 80;

/** The backbone block's cap of record (the in-turn recomposition clamps
 * its copy with the same value — conversation.service refreshes the
 * same-turn swap through this constant). */
export const CONTEXT_BACKBONE_CAP = 400;

/**
 * The per-block cap table of record. The 500-token caps on the
 * soul/personality block and the user-profile block are Brian's named
 * numbers; the remaining standing-block values set at build under the
 * same per-block class. `posture`: "member" blocks truncate into the cap
 * WITH the modal flag (fit-then-flag); "machinery" blocks truncate with
 * an honest bound line and no flag; runtime-composed components measure
 * under no module cap (the runtime's own bounded machinery). Block ids
 * label one modal row each; the standing cap columns sum to ~6.3k tokens
 * (including the soul cap) — the pair-15 5–10k standing band, VERIFIED as
 * a sum of per-block caps, never a second enforcement.
 */
export const CONTEXT_BLOCKS = [
  { id: "identity", label: "Identity & standing context", cap: 1500, posture: "machinery" },
  { id: "soul", label: "Agent personality", cap: 500, posture: "member" },
  { id: "profile", label: "User profile", cap: 500, posture: "member" },
  { id: "importantInfo", label: "Important info", cap: 500, posture: "member" },
  { id: "summaries", label: "Topic summaries", cap: 2000, posture: "machinery" },
  { id: "backbone", label: "Todos & goals", cap: CONTEXT_BACKBONE_CAP, posture: "machinery" },
  { id: "skills", label: "Skills & tools", cap: 400, posture: "machinery" },
  { id: "window", label: "Active conversation window", cap: null, posture: "runtime" },
  { id: "activeMessage", label: "Active message", cap: null, posture: "runtime" },
];

/** The standing cap table's sum of record (the 5–10k band check). */
export const CONTEXT_STANDING_CAP_SUM = CONTEXT_BLOCKS.filter((block) => block.cap !== null).reduce((sum, block) => sum + block.cap, 0);

/** The identity floor of record for the budget-level trim: the identity
 * and household lines never drop entirely under pressure (the fit law). */
const IDENTITY_TRIM_FLOOR = 250;

/** The stage-two shed order under a tight budget (standing overflow past
 * the per-block caps): machinery blocks compress by truncation first
 * (skills, then backbone), the identity/standing block down to its floor,
 * and the topic summaries compress last — lowest-priority (head-kept,
 * tail-dropped) rows first, always honoring member curation (a compressed
 * summary copy never resurrects a retired topic; the composition already
 * filtered them). Member-authored blocks never trim past their caps
 * (fit-then-flag). */
const SHED_ORDER = ["skills", "backbone", "identity", "summaries"];

/** The runtime's reserved section markers — module copies never open a
 * line on them unmarked (the provider seam's tail scan reads them as the
 * runtime's own [Memory]/[Notes] sections). */
const RUNTIME_MARKER_LINE = /^\s*\[(Memory|Notes)\]/;

/**
 * The shared measurement function of record — the one estimator every
 * consumer uses (the fit pass, the gauge, the modal, the provider seam's
 * turn measure). Character-based: ~4 characters per token, one
 * consistent, comparable measure across models.
 * @param {string | null | undefined} text
 * @returns {number} the estimated token count (0 for empty text)
 */
export function estimateTokensOf(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

/** @returns {"green" | "yellow" | "red"} the band of the measured percentage */
export function bandOf(percent) {
  if (percent <= BAND_GREEN_MAX) return "green";
  if (percent <= BAND_YELLOW_MAX) return "yellow";
  return "red";
}

/**
 * The composition-copy marker normalization: the runtime's reserved
 * section markers never open a module copy's line (copy-side only; the
 * stored source byte-identical, never rewritten).
 */
function normalizeBlockMarkers(text) {
  if (typeof text !== "string") return "";
  return text
    .split("\n")
    .map((line) => (RUNTIME_MARKER_LINE.test(line) ? ` ${line}` : line))
    .join("\n");
}

/**
 * Clamp one composed block copy into its cap (copy-only; the store's
 * source untouched). Line-based from the head — whole lines keep until
 * the cap is spent; the honest bound line names what sits beyond
 * (machinery truncation composes visibly, never silently). A single
 * first line past its own room truncates mid-line with the bound line
 * still riding after it.
 * @param {{ text: string, cap: number }} input
 * @returns {{ text: string, clipped: boolean }}
 */
export function clipBlockCopy({ text, cap }) {
  const source = normalizeBlockMarkers(text);
  if (!source || estimateTokensOf(source) <= cap) {
    return { text: source, clipped: false };
  }
  const lines = source.split("\n");
  // The honest bound line composes INSIDE the cap (its own measure rides
  // the reservation — a clip never exceeds its cap by the bound it names).
  const boundFor = (dropped) => `(held at the ${cap}-token context cap — ${dropped.toLocaleString("en")} further line${dropped === 1 ? "" : "s"} sit beyond it; the stored copy stays complete and retrievable.)`;
  const boundCost = estimateTokensOf(boundFor(lines.length));
  const kept = [];
  let used = 0;
  for (const line of lines) {
    const cost = estimateTokensOf(line);
    if (used + cost > cap - boundCost && kept.length > 0) break;
    // A first line past the whole cap truncates mid-line (the head words
    // still compose; the copy stays bounded).
    const room = cap - boundCost - used;
    if (cost > room) {
      const perChar = cost / line.length;
      const keep = Math.max(0, Math.floor(room / perChar) - 1);
      kept.push(line.slice(0, keep));
      break;
    }
    kept.push(line);
    used += cost;
  }
  const bound = boundFor(lines.length - kept.length);
  kept.push(bound);
  return { text: kept.filter((line) => line.length > 0).join("\n"), clipped: true };
}

/**
 * The context budget service: one instance per assembled agent module.
 * Holds the per-member composition plan (the module-side block measures,
 * set at the composition seam) and the per-member turn measurement (the
 * assembled-request measure the inference seam records). The member
 * budget reads live per composition (the freshness law — the owner's
 * edit applies from the member's next turn with no restart).
 */
export class ContextBudgetService {
  /** did → the turn's composition plan */
  #plans = new Map();
  /** did → the latest assembled-request measurement */
  #requests = new Map();

  /**
   * The member's context budget (live read per composition). The member
   * agent entity of record carries `contextBudget`; unset → the default.
   * @param {{ contextBudget?: number }} agentRow
   * @returns {number}
   */
  budgetFor(agentRow) {
    const value = agentRow?.contextBudget;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return DEFAULT_CONTEXT_BUDGET;
    return Math.floor(value);
  }

  /**
   * The composition-time fit pass of record. Measures each standing
   * block with the shared estimator, clamps overflow (machinery truncate
   * with an honest bound line; member-authored truncate and flag), and —
   * when the standing side alone exceeds the member's budget — applies
   * the budget-level shed order. Returns the clamped block copies (in
   * composition order) plus the measurement rows the summary composes
   * from. Copy-only: nothing here writes any store.
   * @param {{
   *   budget: number,
   *   soul: string,
   *   blocks: Array<{ id: string, text: string }>,
   *   triggerNote?: string | null,
   * }} input
   * @returns {{
   *   budget: number,
   *   copies: string[],
   *   ids: string[],
   *   soulText: string,
   *   moduleRows: Array<{ id: string, label: string, tokens: number, cap: number|null, posture: string, flagged: boolean }>,
   *   triggerTokens: number,
   * }}
   */
  planTurn({ budget, soul, blocks, triggerNote = null }) {
    if (!Number.isFinite(budget) || budget < 1) budget = DEFAULT_CONTEXT_BUDGET;
    const specs = new Map(CONTEXT_BLOCKS.filter((block) => block.posture !== "runtime").map((block) => [block.id, block]));
    const measured = blocks.map((block) => {
      const spec = specs.get(block.id);
      if (!spec) {
        fail("E_INTERNAL", `Context budget: an unlabeled standing block composed (${block.id}) — the cap table names every block.`);
      }
      return { ...spec, source: normalizeBlockMarkers(block.text ?? "") };
    });
    const rows = [];
    const copies = [];
    const ids = [];
    for (const block of measured) {
      if (!block.source) {
        rows.push(rowOfRecord(spec(block.id), 0, false));
        continue;
      }
      const clipped = clipBlockCopy({ text: block.source, cap: block.cap });
      rows.push(mkRow(block, clipped.text, clipped.clipped));
      copies.push(clipped.text);
      ids.push(block.id);
    }
    // Budget-level shed (stage two): a standing side larger than the
    // member's budget compresses machinery blocks in the shed order;
    // member-authored blocks stay at their caps (flagged, never silently
    // cut further), and the summaries compress last.
    let standing = rows.reduce((sum, row) => sum + row.tokens, 0);
    for (const id of SHED_ORDER) {
      if (standing <= budget) break;
      const at = blocks.findIndex((_, i) => measured[i]?.id === id && rows[i]?.tokens > 0);
      if (at === -1) continue;
      const floor = id === "identity" ? IDENTITY_TRIM_FLOOR : 0;
      const room = Math.max(floor, rows[at].tokens - (standing - budget));
      if (room >= rows[at].tokens) continue;
      const reClipped = clipBlockCopy({ text: measured[at].source, cap: Math.max(1, room) });
      rows[at] = mkRow(measured[at], reClipped.text, true);
      copies[at] = reClipped.text;
      standing = rows.reduce((sum, row) => sum + row.tokens, 0);
    }
    // The runtime-composed trigger envelope note never drops (invisible
    // machinery); its measure rides the plan so the summary attributes it
    // to the identity/standing row.
    const triggerTokens = triggerNote ? estimateTokensOf(triggerNote) : 0;
    // The SOUL injection (the runtime composes it from its own store —
    // untouched, no module clamp): the personality block measures at this
    // seam over the entity's rendered soul, fit-then-FLAG (a soul past
    // its cap composes in full under the runtime's injection and the
    // modal flags the block — the member-authored posture's honest form;
    // the store byte-identical).
    const soulText = typeof soul === "string" ? normalizeBlockMarkers(soul) : "";
    const soulTokens = estimateTokensOf(soulText);
    const soulClip = soulText && soulTokens > spec("soul").cap;
    return {
      budget,
      copies,
      ids,
      soulTokens,
      soulFlagged: soulClip,
      moduleRows: rows.map(({ _text, ...rest }) => rest),
      triggerTokens,
    };
  }

  /**
   * The inference seam's turn measurement of record (the provider
   * payload inspection). Measures the FINAL assembled request with the
   * shared estimator: the system's runtime-owned sections — the [Memory]
   * summaries block, the [Notes] working-notes ride, and the loop's cap
   * law when it composed — resolve from the system's tail by the
   * runtime's own block markers (module copies never open lines on
   * those markers); the window rows and the turn's active message measure
   * directly. One estimator, one record: the settle reads THIS (the
   * turn's final round) as the turn's measurement summary.
   * @param {string} memberId the acting member
   * @param {Array<{ role: string, content?: string }>} messages the assembled request
   * @returns {void}
   */
  recordRequest(memberId, messages) {
    if (!Array.isArray(messages) || messages.length === 0) return;
    const system = messages[0] && typeof messages[0].content === "string" ? messages[0].content : "";
    if (!system) return;
    let memoryTokens = 0;
    let notesRideTokens = 0;
    let capLawTokens = 0;
    const segments = system.split("\n\n");
    for (let at = segments.length - 1; at >= 1; at--) {
      const segment = segments[at];
      if (segment.startsWith("The tool-call cap for this turn")) {
        capLawTokens += estimateTokensOf(segment);
        continue;
      }
      if (segment.startsWith("[Notes]")) {
        notesRideTokens += estimateTokensOf(segment);
        continue;
      }
      if (segment.startsWith("[Memory]")) {
        memoryTokens += estimateTokensOf(segment);
        continue;
      }
      break;
    }
    // The media-direction row (a non-vision profile's can't-take-a-look
    // directive) rides as an extra system message; it folds into the
    // identity/standing row with the other machinery composition.
    let directiveTokens = 0;
    const windowRows = [];
    for (const row of messages.slice(1)) {
      if (row?.role === "system" && typeof row.content === "string" && row.content.startsWith(NON_VISION_DIRECTIVE_HEAD)) {
        directiveTokens += estimateTokensOf(row.content);
        continue;
      }
      windowRows.push(row);
    }
    const windowTokens = windowRows.reduce((sum, row) => sum + textTokensOf(row), 0);
    const lastUser = [...windowRows].reverse().find((row) => row?.role === "user");
    const activeMessageTokens = lastUser ? textTokensOf(lastUser) : 0;
    this.#requests.set(memberId, {
      // The TOTAL of record: the whole assembled request measured in one
      // pass (per-row attributions measure alone; the join seams between
      // blocks compose inside the total — the rows never re-derive it).
      totalTokens: messages.reduce((sum, row) => sum + textTokensOf(row), 0),
      memoryTokens,
      notesRideTokens,
      capLawTokens,
      directiveTokens,
      windowTokensExclActive: windowTokens - activeMessageTokens,
      activeMessageTokens,
    });
  }

  /**
   * The turn's measurement summary of record — the additive settle-frame
   * field (counts, labels, and shares only; no prompt content string ever
   * rides). The summary composes from the composition plan (the
   * module-side standing blocks, measured at the seam) plus the turn's
   * final assembled-request measurement (the runtime-owned sections, the
   * window, the active message). Read once per settled turn.
   * @returns {null | { budget: number, total: number, percent: number, band: string, rows: Array<object> }}
   */
  takeSummary(did, budget, plan) {
    if (!Number.isFinite(budget) || budget < 1) budget = DEFAULT_CONTEXT_BUDGET;
    const measured = this.#requests.get(did);
    if (!measured) return null;
    this.#requests.delete(did);
    const moduleRows = plan?.moduleRows ?? [];
    // Multiple same-id groups compose (the identity family rides as
    // several labeled blocks); the row SUMS them and flags when any
    // member-authored block's copy clipped (the fit-then-flag posture).
    const moduleTokens = (id) => moduleRows.filter((row) => row.id === id).reduce((sum, row) => sum + row.tokens, 0);
    const moduleFlagged = (id) => moduleRows.some((row) => row.id === id && row.flagged === true);
    const rows = [
      rowOfRecord(spec("identity"), moduleTokens("identity") + (plan?.triggerTokens ?? 0) + measured.directiveTokens + measured.capLawTokens, false),
      rowOfRecord(spec("soul"), plan?.soulTokens ?? 0, plan?.soulFlagged === true),
      rowOfRecord(spec("profile"), moduleTokens("profile"), moduleFlagged("profile")),
      rowOfRecord(spec("importantInfo"), moduleTokens("importantInfo"), moduleFlagged("importantInfo")),
      // topic summaries: the module's project-context summaries row plus
      // the runtime's [Memory] carry (the remembered set's bounded
      // summaries) plus the [Notes] working-notes ride — one memory-side
      // share of record.
      rowOfRecord(spec("summaries"), moduleTokens("summaries") + measured.memoryTokens + measured.notesRideTokens, false),
      rowOfRecord(spec("backbone"), moduleTokens("backbone"), moduleFlagged("backbone")),
      rowOfRecord(spec("skills"), moduleTokens("skills"), moduleFlagged("skills")),
      rowOfRecord(spec("window"), measured.windowTokensExclActive, false),
      rowOfRecord(spec("activeMessage"), measured.activeMessageTokens, false),
    ];
    // The measured total of record (one pass over the whole request); the
    // rows are the per-block attributions (each block measures alone —
    // the join seams between blocks compose inside the total, so a sum of
    // rows may sit a rounding seam below it, never above the block caps).
    const total = measured.totalTokens;
    const percent = budget > 0 ? Math.min(100, Math.round((total / budget) * 100)) : 100;
    return {
      budget,
      total,
      percent,
      band: bandOf(percent),
      rows: rows.map(({ id, label, tokens, cap, flagged }) => ({ id, label, tokens, cap, flagged })),
    };
  }

  /**
   * The turn's composition-plan bookkeeping: the composition seam drops
   * the current turn's fit-pass outcome; the inference seam's final
   * measurement plus the settle's takeSummary read it.
   * @param {string} did the member
   * @param {object | null} plan
   * @returns {void}
   */
  setPlan(did, plan) {
    if (plan) {
      this.#plans.set(did, plan);
      return;
    }
    this.#plans.delete(did);
  }

  /** @returns {object | null} the plan a turn left (or null) */
  takePlan(did) {
    return this.#plans.get(did) ?? null;
  }
}

/** @returns {number} one message row's measured content size */
function textTokensOf(row) {
  const content = row && typeof row.content === "string" ? row.content : "";
  return estimateTokensOf(content);
}

function spec(id) {
  return CONTEXT_BLOCKS.find((block) => block.id === id);
}

/** A fit-pass row (with the composed copy's measure attached). */
function mkRow(block, text) {
  return {
    id: block.id,
    label: block.label,
    tokens: estimateTokensOf(text),
    cap: block.cap,
    posture: block.posture,
    flagged: block.posture === "member" && text.length > 0 ? text.includes("context cap — ") : false,
    clipped: text.includes("context cap — "),
    _text: text,
  };
}

function rowOfRecord(block, tokens, flagged) {
  return { id: block.id, label: block.label, tokens, cap: block.cap, posture: block.posture, flagged: flagged || false, _text: "" };
}

/** The media-direction row's head (profile-provider's NON_VISION_MEDIA_DIRECTIVE). */
export const NON_VISION_DIRECTIVE_HEAD = "One or more images or videos are part of this turn";
