/**
 * MemberImportantInfoService (PORCH-268, pair 7 — the important-info
 * entries surface). Brian, Dec 18, 2026: "memory.md has no place. but
 * maybe it should be stored in the agent's 'important info' settings?
 * maybe." The member agent's durable-facts store (the runtime's
 * important-info seam) renders member-side in the agent's settings block
 * beside the profile editors: storage is the store the agent's
 * important_info tool and the migration's conversion already read and
 * write — one store, per-member keyed, hub-local, no parallel copy
 * anywhere. The member edits and removes entries member-side; removal is
 * member-only (the engine's tool family has no delete, the migration
 * writes rows only), lands an audit row, applies from the next turn's
 * recomposition, and never rewrites conversation history or writes a
 * personality version. The owner never reads a member's entries (the
 * pair-3 posture; no owner surface exists).
 */

import { fail } from "./errors.js";
import { agentProjection } from "./agents.service.js";

const STORE_NOT_WIRED =
  "Agent conversation storage is not wired on this hub yet — the hub did not connect its member store. Nothing was stored or sent.";

/** The label bound of record (the profile editors' key law carried): a label stays short, plain, and store-legal. */
const LABEL_MAX = 60;

/**
 * The label discipline of record: plain language, short, and inside the
 * runtime store's own namespace rules (no path separators, no traversal
 * fragments, never a member-namespace forgery — the isolation seam fails
 * closed on those characters, and the editor refuses them with family
 * wording instead of a raw isolation error).
 * @returns {boolean}
 */
function labelStoreIllegal(label) {
  return label.includes("/") || label.includes("..") || label.includes("member:");
}

/**
 * The member-facing entry projection of record: {label, value, addedBy,
 * updatedAt} exactly as the store holds it (no internal field names, no
 * machinery). addedBy projects the store's attribution: "member",
 * "agent", or "migration"; a row without one is an agent-tool write (the
 * runtime's important_info tool never carries the field).
 * @returns {Array<{label: string, value: string, addedBy: string, updatedAt: string | null}>}
 */
function entryProjection(rows) {
  return (rows ?? []).map((row) => ({
    label: row.key,
    value: typeof row.value === "string" ? row.value : String(row.value ?? ""),
    addedBy: row.addedBy === "member" ? "member" : row.addedBy === "migration" ? "migration" : "agent",
    updatedAt: row.updatedAt ?? row.at ?? null,
  }));
}

export class MemberImportantInfoService {
  /**
   * @param {{
   *   conversations: import("./conversation.service.js").ConversationService,
   *     The conversation service of record — its one runtime owns the
   *     member entities; the entries read and write exactly that
   *     runtime's facts store (no parallel store anywhere).
   *   agents: import("./agents.service.js").MemberAgentService,
   *   audit: import("./audit.service.js").AgentAuditService,
   *   now?: () => string,
   * }} deps
   */
  constructor({ conversations, agents, audit, now = () => new Date().toISOString() }) {
    if (!conversations || typeof conversations.memberEntity !== "function") {
      throw new TypeError("MemberImportantInfoService: the conversation service is required — the entries ride the member's one runtime store");
    }
    if (!agents || typeof agents.forMember !== "function") {
      throw new TypeError("MemberImportantInfoService: the member agent entity service is required — creation gates the settings block");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("MemberImportantInfoService: the audit service is required — every member write lands its audit row");
    }
    this.conversations = conversations;
    this.agents = agents;
    this.audit = audit;
    this.now = now;
  }

  /** Fail closed when the hub never wired its storage seam — never a fake view. */
  #requireStore() {
    if (!this.conversations.backend) {
      return fail("E_STORE_NOT_CONFIGURED", STORE_NOT_WIRED);
    }
  }

  /** The member's agent-gated runtime entity (E_AGENT_REQUIRED before creation). */
  async #entity(did) {
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — its important info opens once it exists.");
    }
    return this.conversations.memberEntity(did);
  }

  /**
   * The member's important-info read of record (the settings block's
   * render): every entry, label and content, current state only — no
   * version browsing (matching the profile editors). Plain language; the
   * store's member namespace and its machinery render nowhere.
   * @returns {Promise<{agent: object, importantInfo: object}>}
   */
  async view(did) {
    this.#requireStore();
    const entity = await this.#entity(did);
    const rows = await entity.importantInfo();
    return {
      agent: agentProjection(await this.agents.forMember(did)),
      importantInfo: { entries: entryProjection(rows), updatedAt: rows.at(-1)?.updatedAt ?? null },
    };
  }

  /**
   * The member's ONE important-info write path of record (ac-2): the
   * settings block's editor save and removal ride it. Entries edit or add
   * by label (the member's own correction always wins from their next
   * edit); removedLabels drop rows — member-only, audited, and the only
   * delete the facts store carries (the agent's tool family adds and
   * updates only and the migration writes only: no agent or migration
   * path removes an entry — enforced hub-side here, never just
   * client-side, the ruling's source pin). The write never touches
   * conversation history and never writes a personality version.
   * @returns {Promise<{agent: object, importantInfo: object}>}
   */
  async save(did, { entries, removedLabels, via = "member" } = {}) {
    // The source pin of record: the settings editor is the ONLY caller of
    // the removal half of this store — the agent's important_info tool
    // family adds and updates over its own runtime seam and the migration
    // writes rows only, so any other via refuses fail closed here (never
    // just client-side).
    if (via !== "member") {
      return fail("E_VALIDATION", "The important-info editor is the member's own work — the agent's tool family adds and updates over its own seam, and removing entries is always the member's choice in settings.");
    }
    this.#requireStore();
    const entity = await this.#entity(did);
    const updates = Array.isArray(entries) ? entries : [];
    const requested = Array.isArray(removedLabels) ? removedLabels : [];
    if (updates.length === 0 && requested.length === 0) {
      return fail("E_VALIDATION", "Name the entry to save or remove — an empty set is not a change.");
    }
    if (updates.length > 64) {
      return fail("E_VALIDATION", "The block stays readable — up to 64 entries at once.");
    }
    if (requested.length > 64) {
      return fail("E_VALIDATION", "The block stays readable — up to 64 removals at once.");
    }
    const pairs = [];
    for (const entry of updates) {
      const label = typeof entry?.label === "string" ? entry.label.trim() : "";
      const value = typeof entry?.value === "string" ? entry.value : "";
      if (!label || !value.trim()) {
        return fail("E_VALIDATION", "Every entry needs a label and its words — neither may be empty.");
      }
      if (label.length > LABEL_MAX) {
        return fail("E_VALIDATION", `Labels stay short — up to ${LABEL_MAX} characters.`);
      }
      if (labelStoreIllegal(label)) {
        return fail("E_VALIDATION", "Labels stay plain words — no slashes or system fragments.");
      }
      pairs.push({ label, value });
    }
    const labels = [];
    for (const entry of requested) {
      const label = typeof entry === "string" ? entry.trim() : "";
      if (!label || labels.includes(label.toLowerCase())) continue;
      labels.push(label.toLowerCase());
    }
    // The member's own correction wins: each label's later write is the
    // write of record; a label both saved and removed in one call saves
    // its new words (the save follows the removal — removals name entries
    // the member is putting aside, edits name entries they are keeping).
    let stored = updates.length === 0 ? await entity.importantInfo() : null;
    const removed = [];
    for (const label of labels) {
      const rows = stored ?? (stored = await entity.importantInfo());
      const hit = rows.find((row) => String(row.key ?? "").trim().toLowerCase() === label);
      if (!hit) continue; // a label that was never stored removes nothing silently
      await entity.removeImportantInfo(hit.key);
      removed.push(hit.key);
    }
    const saved = [];
    for (const pair of pairs) {
      await entity.setImportantInfo(pair.label, pair.value, { addedBy: "member", at: this.now() });
      saved.push(pair.label);
    }
    if (removed.length || saved.length) {
      await this.audit.record({
        type: "agent-important-info-updated",
        actorIdentityRef: did,
        detail: {
          via: "member",
          ...(saved.length ? { labels: saved } : {}),
          ...(removed.length ? { removedLabels: removed } : {}),
        },
        outcome: "recorded",
      });
    }
    const rows = await entity.importantInfo();
    return {
      agent: agentProjection(await this.agents.forMember(did)),
      importantInfo: { entries: entryProjection(rows), updatedAt: rows.at(-1)?.updatedAt ?? null },
    };
  }

  /**
   * PORCH-268 (privacy): the owner-invisibility refusal of record — there
   * is no owner read path for a member's important-info entries, and an
   * owner read attempt through an owner surface refuses plainly
   * (the pair-3 posture; the roster projection carries none of it).
   * @returns {object} the refusal
   */
  ownerImportantInfoRefusal() {
    return fail(
      "E_NOT_PERMITTED",
      "A member's important-info entries are the member's own store — the hub owner never reads them.",
    );
  }
}

export default MemberImportantInfoService;
