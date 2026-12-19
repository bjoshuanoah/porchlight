/**
 * Member agent entities (PORCH-162, PRD 2 "Agent-type naming and the member
 * agent experience"): creating a member's agent is a REAL flow — the member
 * (or the hub admin, on the member's behalf) chooses the name; the entity
 * persists per member, one per member per hub. Surfaces render the
 * member-chosen name at the top level; the internal agentType keys stay
 * stable ('household-member') and never render as user-facing vocabulary.
 */
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { DEFAULT_PROFILE_KEYS } from "./personality-defaults.js";
// PORCH-280 (pair 15): the measurement summary's band law rides the same
// shape the composition service composes (counts, labels, shares only).
// PORCH-283: the caps table's ids and allotment ceiling ride the same
// constants every consumer reads — no second cap list anywhere.
import { bandOf, CONTEXT_ALLOTMENT_MAX, CONTEXT_BLOCKS } from "./context-budget.service.js";

/** The known context-part ids of record (the caps table's own keys). */
const KNOWN_CONTEXT_ALLOTMENT_IDS = new Set(CONTEXT_BLOCKS.map((block) => block.id));

/** The stored allotments table as the audit's "from" reads it: the known
 * ids only, whole-number values 1..ceiling or null. */
function normalizeAllotmentsOf(stored) {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const normalized = {};
  for (const [id, value] of Object.entries(stored)) {
    if (!KNOWN_CONTEXT_ALLOTMENT_IDS.has(id)) continue;
    if (value === null) {
      normalized[id] = null;
      continue;
    }
    if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= CONTEXT_ALLOTMENT_MAX) normalized[id] = value;
  }
  return normalized;
}

/** The context budget's upper bound of record (the owner tuning guard). */
const CONTEXT_BUDGET_MAX = 500_000;

/**
 * The measurement summary shape guard of record — counts, labels, and
 * shares only. A value that does not exactly match the additive settle
 * summary's shape composes nothing (never a guess, never a content
 * string).
 * @param {unknown} summary
 * @returns {object | null}
 */
function normalizeContextSummary(summary) {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return null;
  const budget = Number(summary.budget);
  const total = Number(summary.total);
  const percent = Number(summary.percent);
  if (!Number.isFinite(budget) || budget < 1 || !Number.isFinite(total) || total < 0 || !Number.isInteger(percent) || percent < 0) return null;
  const band = summary.band;
  if (band !== "green" && band !== "yellow" && band !== "red") return null;
  // PORCH-289: the honest percentage carries no ceiling — an over-budget
  // turn rides its true quotient (bandOf still binds the band honestly:
  // past 80% the band is red, at any magnitude).
  if (band !== bandOf(percent)) return null;
  if (!Array.isArray(summary.rows) || summary.rows.length === 0) return null;
  const rows = [];
  for (const row of summary.rows) {
    const tokens = Number(row?.tokens);
    if (!row || typeof row.id !== "string" || !row.id || typeof row.label !== "string" || !row.label || !Number.isFinite(tokens) || tokens < 0) return null;
    const cap = row.cap === null || row.cap === undefined ? null : Number(row.cap);
    if (cap !== null && (!Number.isFinite(cap) || cap < 0)) return null;
    rows.push({ id: row.id, label: row.label, tokens: Math.round(tokens), ...(cap === null ? {} : { cap: Math.round(cap) }), ...(row.flagged === true ? { flagged: true } : {}) });
  }
  const sessionId = typeof summary.sessionId === "string" && summary.sessionId.length > 0 ? summary.sessionId : null;
  const at = typeof summary.at === "string" && summary.at.length > 0 ? summary.at : null;
  return { budget: Math.round(budget), total: Math.round(total), percent, band, sessionId, ...(at ? { at } : {}), rows };
}

export class MemberAgentService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} memberAgents
   * @param {import("./audit.service.js").AgentAuditService} audit
   * @param {() => string} [now]
   * @param {(memberId: string, projection: object) => void} [onRenamed]
   *   PORCH-184: the rename fan-out seam — a successful rename fans the
   *   member-scoped `agent.renamed` envelope (the member's OWN routing key)
   *   so every subscribed session re-renders the name live from the entity
   *   of record.
   */
  constructor(memberAgents, audit, now = defaultNow, onRenamed = null, identity = null) {
    if (!memberAgents || typeof memberAgents.findOne !== "function" || typeof memberAgents.insertOne !== "function") {
      throw new TypeError("MemberAgentService: memberAgents collection required");
    }
    if (!audit || typeof audit.record !== "function") {
      throw new TypeError("MemberAgentService: audit service required — creations are audited");
    }
    this.memberAgents = memberAgents;
    this.audit = audit;
    this.now = now;
    this.onRenamed = typeof onRenamed === "function" ? onRenamed : null;
    // PORCH-211 (pair 9): the identity-plane seams of record — the member's
    // name and timezone resolve read-only from the user's settings of
    // record through these callbacks (identity is consumed, never imported
    // across modules). Absent seams degrade gracefully (no system row
    // composes, nothing invented).
    this.identity = {
      memberNames: typeof identity?.memberNames === "function" ? identity.memberNames : null,
      memberTimezones: typeof identity?.memberTimezones === "function" ? identity.memberTimezones : null,
    };
  }

  /**
   * Create the agent entity for the acting member (or, admin-only, for a
   * named member: forMemberId). One entity per member — a repeat creation
   * refuses with the agent's existing name, plainly.
   */
  async create({ actorDid, isAdmin = false, name, forMemberId = null } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    if (typeof forMemberId === "string" && forMemberId.trim() && !isAdmin) {
      return fail("E_NOT_PERMITTED", "Only the hub admin can create an agent for another member.");
    }
    const memberId = forMemberId?.trim() ? forMemberId.trim() : actorDid;
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      return fail("E_NAME_REQUIRED", "Give your agent a name — that is what every surface will call it.");
    }
    if (trimmed.length > 64) {
      return fail("E_VALIDATION", "Agent names stay under 64 characters.");
    }
    const existing = await this.memberAgents.findOne({ memberId });
    if (existing) {
      return fail("E_AGENT_EXISTS", `You already have an agent — it is named “${existing.name}”.`);
    }
    const row = {
      _id: `magent_${randomUUID()}`,
      memberId,
      name: trimmed,
      createdAt: this.now(),
      createdBy: actorDid,
      // PORCH-210 (pair 8): the personality profile seeds at creation — the
      // seven Lux-persona defaults, the platform's creation write (never an
      // agent write), through BOTH creation paths. Start of record, never a
      // lock: the member overwrites any key through the per-key editor and
      // the guided flow. Agents created before the ruling carry no array;
      // the lazy conversion of record (PORCH-219, Brian, Dec 16, 2026)
      // converts them at their first profile read or write.
      personalityKeys: DEFAULT_PROFILE_KEYS.map((seed) => ({
        key: seed.key,
        value: seed.value,
        addedBy: seed.addedBy,
        updatedAt: this.now(),
      })),
      // PORCH-211 (pair 9): the user profile seeds at creation with the
      // default keys EMPTY (Interests; Hobbies rows, values unfilled) —
      // the creation seed, never a lock; customs append and an edit
      // overwrites by key. System keys (name, timezone) never ride here.
      profileKeys: PROFILE_DEFAULT_KEYS.map((key) => ({
        key,
        value: "",
        addedBy: "member",
        updatedAt: this.now(),
      })),
    };
    await this.memberAgents.insertOne(row);
    await this.audit.record({
      type: "agent-created",
      actorIdentityRef: actorDid,
      detail: { agentId: row._id, memberId, name: trimmed, forMember: memberId !== actorDid },
    });
    return row;
  }

  /**
   * The member's agent entity, or null when the member has not created one.
   * PORCH-211 (pair 9): every read rides the KVP conversion — a row still
   * carrying the PORCH-199 prose description converts once at first read:
   * the confirmed prose lands in the "About me" custom key (addedBy
   * "member" — the member's own confirmed words), the legacy prose field
   * is cleared in the same write, so the description stores nowhere twice
   * and nothing confirmed drops. Idempotent: a cleaned row reads through
   * untouched.
   */
  async forMember(memberId) {
    if (typeof memberId !== "string" || memberId.length === 0) return null;
    const row = await this.memberAgents.findOne({ memberId });
    if (!row) return null;
    const prose = typeof row.description === "string" ? row.description.trim() : "";
    if (!prose) return row;
    return this.#convertLegacyDescription({ memberId, row, prose });
  }

  /**
   * The one-time prose → KVP conversion (PORCH-211 ac-1): the existing
   * confirmed description prose lands as the custom key of record (About
   * me) — appended after the seed defaults, keeping everything the member
   * or their agent already confirmed — and the retired prose field
   * (description, descriptionUpdatedAt) clears in the same write. Nothing
   * confirmed drops: the prose rides full-fidelity in its custom key.
   * @returns {Promise<object>} the converted row
   */
  async #convertLegacyDescription({ memberId, row, prose }) {
    const keys = Array.isArray(row.profileKeys)
      ? row.profileKeys.map((pair) => ({ ...pair }))
      : PROFILE_DEFAULT_KEYS.map((key) => ({ key, value: "", addedBy: "member", updatedAt: this.now() }));
    if (!keys.some((pair) => pair.key === PROFILE_ABOUT_KEY)) {
      keys.push({ key: PROFILE_ABOUT_KEY, value: prose, addedBy: "member", updatedAt: this.now() });
    }
    const update = {
      profileKeys: keys,
      profileUpdatedAt: typeof row.descriptionUpdatedAt === "string" ? row.descriptionUpdatedAt : this.now(),
      // The prose shape retires: the field clears, the words live on in
      // the custom key (nothing stores twice).
      description: "",
      descriptionUpdatedAt: null,
    };
    const result = await this.memberAgents.updateOne({ memberId }, { $set: update });
    const converted = result?.matchedCount > 0 ? { ...row, ...update } : await this.memberAgents.findOne({ memberId });
    await this.audit.record({
      type: "agent-profile-converted",
      actorIdentityRef: memberId,
      detail: {
        agentId: converted?._id ?? row._id,
        memberId,
        origin: "kvp-conversion",
        keys: keys.map((pair) => pair.key),
      },
      outcome: "recorded",
    });
    return converted ?? row;
  }

  /**
   * PORCH-184: the member renames their own agent (pair 3's write path).
   * The name of record lives on the member agent entity — ONE source for
   * every rendering surface and the agent's own self-knowledge — and the
   * rename never writes a personality version and never rewrites history:
   * only this entity row moves. A successful rename lands its audit row and
   * fans the member-scoped `agent.renamed` envelope (live propagation).
   * @returns {Promise<object|null>} the updated projection
   */
  async rename({ actorDid, name } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) {
      return fail("E_VALIDATION", "Type a name before saving — an empty name is not a rename.");
    }
    if (trimmed.length > 64) {
      return fail("E_VALIDATION", "Agent names stay under 64 characters.");
    }
    const existing = await this.memberAgents.findOne({ memberId: actorDid });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — a rename happens once an agent exists.");
    }
    if (trimmed === existing.name) {
      return agentProjection(existing);
    }
    // Capture the previous name up front: the store row is a live object
    // (the memory store mutates in place), so the audit's from/to must be
    // resolved before the write lands.
    const previousName = existing.name;
    const update = { name: trimmed };
    const result = await this.memberAgents.updateOne({ memberId: actorDid }, { $set: update });
    const renamed = result?.matchedCount > 0
      ? { ...existing, ...update }
      : await this.memberAgents.findOne({ memberId: actorDid });
    if (!renamed || renamed.name !== trimmed) {
      return fail("E_INTERNAL", "The rename could not be written. Nothing was changed.");
    }
    await this.audit.record({
      type: "agent-renamed",
      actorIdentityRef: actorDid,
      detail: { agentId: renamed._id, from: previousName, to: trimmed },
    });
    // Live propagation: every subscribed session of THIS member learns the
    // name in the same frame (the entity of record is the source).
    if (this.onRenamed) {
      try {
        this.onRenamed(actorDid, agentProjection(renamed));
      } catch {
        // A fan-out failure never rolls back the entity write; the surfaces
        // re-read the entity of record on their next open.
      }
    }
    return agentProjection(renamed);
  }
  /** Owner rename for a member's agent; the same entity and event path as member rename. */
  async renameForMember({ actorDid, isAdmin = false, memberId, name } = {}) {
    if (!actorDid) return fail("E_MUST_SIGN_IN", "Sign in first.");
    if (!isAdmin) return fail("E_NOT_PERMITTED", "Only the hub owner can rename a member's agent.");
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) return fail("E_VALIDATION", "Type a name before saving — an empty name is not a rename.");
    if (trimmed.length > 64) return fail("E_VALIDATION", "Agent names stay under 64 characters.");
    const existing = await this.memberAgents.findOne({ memberId });
    if (!existing) return fail("E_AGENT_REQUIRED", "Create this member's agent before renaming it.");
    if (existing.name === trimmed) return agentProjection(existing);
    const previousName = existing.name;
    const result = await this.memberAgents.updateOne({ memberId }, { $set: { name: trimmed } });
    const renamed = result?.matchedCount > 0 ? { ...existing, name: trimmed } : await this.memberAgents.findOne({ memberId });
    if (!renamed || renamed.name !== trimmed) return fail("E_INTERNAL", "The rename could not be written. Nothing was changed.");
    await this.audit.record({
      type: "agent-renamed",
      actorIdentityRef: actorDid,
      detail: { agentId: renamed._id, memberId, from: previousName, to: trimmed, ownerAction: true },
    });
    try {
      this.onRenamed?.(memberId, agentProjection(renamed));
    } catch {
      // The entity and audit row remain authoritative if fan-out is unavailable.
    }
    return agentProjection(renamed);
  }


  /**
   * PORCH-206: the heartbeat interval's tuning knob of record — the
   * member's or owner's per-agent cadence ("configurable per agent in
   * existing agent settings"; stored per agent on the entity row). A
   * zeroed interval (0) disables the wake — the same zeroing a disabled
   * or suspended agent carries ("zeroed for disabled or suspended
   * agents"). The write lands on the entity of record, is audited, and
   * takes effect on the scheduler's next beat (live, never a restart).
   * @param {{ actorDid: string, isAdmin?: boolean, memberId?: string | null, minutes: number }} input
   * @returns {Promise<object>} the updated projection
   */
  async setHeartbeatInterval({ actorDid, isAdmin = false, memberId = null, minutes } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    const target = typeof memberId === "string" && memberId.length > 0 ? memberId : actorDid;
    if (target !== actorDid && !isAdmin) {
      return fail("E_NOT_PERMITTED", "Only the hub owner tunes another member's agent cadence.");
    }
    const value = Number(minutes);
    if (!Number.isInteger(value) || value < 0 || value > HEARTBEAT_MINUTES_MAX) {
      return fail("E_VALIDATION", `The wake cadence is a whole number of minutes between 0 and ${HEARTBEAT_MINUTES_MAX} — 0 switches the wake off.`);
    }
    const existing = await this.memberAgents.findOne({ memberId: target });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the heartbeat cadence rides the agent of record.");
    }
    const previous = typeof existing.heartbeatMinutes === "number" ? existing.heartbeatMinutes : null;
    if (previous === value) {
      return agentProjection(existing);
    }
    await this.memberAgents.updateOne({ memberId: target }, { $set: { heartbeatMinutes: value } });
    await this.audit.record({
      type: "agent-heartbeat-interval",
      actorIdentityRef: actorDid,
      detail: { agentId: existing._id, memberId: target, from: previous, to: value, ownerAction: target !== actorDid },
    });
    return agentProjection({ ...existing, heartbeatMinutes: value });
  }

  /**
   * PORCH-280 (pair 15): the owner's per-member context budget write of
   * record — a number on the member agent entity of record (no parallel
   * config store), admin-gated over another member, audited, applying
   * from the member's next turn with no restart (the composition reads
   * it live per turn — the freshness law the rest of the seam carries).
   * The route accepts and writes the budget number ONLY: it never reads
   * a member's assembled prompt or any context content (the privacy
   * posture; the read refusal is ownerContextContentRefusal's).
   * @param {{ actorDid: string, isAdmin?: boolean, memberId?: string | null, budget: number }} input
   * @returns {Promise<object>} the updated projection
   */
  async setContextBudget({ actorDid, isAdmin = false, memberId = null, budget } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    const target = typeof memberId === "string" && memberId.length > 0 ? memberId : actorDid;
    if (target !== actorDid && !isAdmin) {
      // PORCH-283: a refused non-owner write lands its audited
      // plain-language denial (the refusal trail the owner boundary keeps).
      await this.#auditContextWriteRefusal(actorDid, "agent-context-budget-refusal");
      return fail("E_NOT_PERMITTED", "Only the hub owner tunes another member's context budget.");
    }
    const value = Number(budget);
    if (!Number.isInteger(value) || value < 1 || value > CONTEXT_BUDGET_MAX) {
      return fail("E_VALIDATION", `The context budget is a whole number of tokens between 1 and ${CONTEXT_BUDGET_MAX.toLocaleString("en")}.`);
    }
    const existing = await this.memberAgents.findOne({ memberId: target });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Create this member's agent first — the context budget rides the agent of record.");
    }
    const previous = typeof existing.contextBudget === "number" && Number.isFinite(existing.contextBudget) && existing.contextBudget >= 1 ? existing.contextBudget : null;
    await this.memberAgents.updateOne({ memberId: target }, { $set: { contextBudget: value } });
    await this.audit.record({
      type: "agent-context-budget",
      actorIdentityRef: actorDid,
      // PORCH-283 (pair 15 correction, per profile): the audit detail
      // carries the owner and the target profile by RESOLVED NAME, never
      // a DID — the owner through the identity-plane name resolver, the
      // target through the member agent entity's chosen name of record.
      detail: { agentId: existing._id, agentName: existing.name, ownerName: await this.#memberNameOf(actorDid), from: previous, to: value, ownerAction: target !== actorDid },
    });
    return agentProjection({ ...existing, contextBudget: value });
  }

  /**
   * PORCH-283 (pair 15, Brian December 2026; corrected per profile): the
   * owner's per-part context allotments write of record — the caps table
   * stored on the member agent entity of record (the target profile), one
   * allotment per assembled part (identity/standing, agent persona, user
   * persona, important info, topic summaries, backbone, skills/tools,
   * active conversation window, active message). Same owner-scoped,
   * audited, live-apply class as the budget write: admin-gated over
   * another member, applying from the profile's next turn with no
   * restart (the composition merges the table over the platform defaults
   * per turn), writing the caps table ONLY — never a member's assembled
   * prompt or any context content.
   *
   * Validation: every named block id must sit on the platform's cap
   * table; every value is a whole number between 1 and the allotment
   * ceiling, or null (composes the platform default). An unknown id or a
   * bad value refuses plainly without touching the stored table.
   * @param {{ actorDid: string, isAdmin?: boolean, memberId?: string | null, allotments: object }} input
   * @returns {Promise<object>} the updated projection
   */
  async setContextAllotments({ actorDid, isAdmin = false, memberId = null, allotments } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    const target = typeof memberId === "string" && memberId.length > 0 ? memberId : actorDid;
    if (target !== actorDid && !isAdmin) {
      // The same audited plain-language denial the budget refusal carries.
      await this.#auditContextWriteRefusal(actorDid, "agent-context-allotments-refusal");
      return fail("E_NOT_PERMITTED", "Only the hub owner tunes another member's context allotments.");
    }
    if (!allotments || typeof allotments !== "object" || Array.isArray(allotments) || Object.keys(allotments).length === 0) {
      return fail("E_VALIDATION", "The context allotments ride the caps table — pass at least one block's allotment.");
    }
    const normalized = {};
    for (const [id, value] of Object.entries(allotments)) {
      if (!KNOWN_CONTEXT_ALLOTMENT_IDS.has(id)) {
        return fail("E_VALIDATION", `“${id}” is not a context part on the caps table.`);
      }
      if (value === null) {
        normalized[id] = null;
        continue;
      }
      const number = Number(value);
      if (!Number.isInteger(number) || number < 1 || number > CONTEXT_ALLOTMENT_MAX) {
        return fail("E_VALIDATION", `The “${id}” context part's allotment is a whole number of tokens between 1 and ${CONTEXT_ALLOTMENT_MAX.toLocaleString("en")}.`);
      }
      normalized[id] = number;
    }
    const existing = await this.memberAgents.findOne({ memberId: target });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Create this member's agent first — the context allotments ride the agent of record.");
    }
    const previous = normalizeAllotmentsOf(existing.contextAllotments);
    await this.memberAgents.updateOne({ memberId: target }, { $set: { contextAllotments: normalized } });
    await this.audit.record({
      type: "agent-context-allotments",
      actorIdentityRef: actorDid,
      // The same resolved-name law the budget row carries: owner and
      // target profile by name, never a DID.
      detail: { agentId: existing._id, agentName: existing.name, ownerName: await this.#memberNameOf(actorDid), from: previous, to: normalized, ownerAction: target !== actorDid },
    });
    return agentProjection({ ...existing, contextAllotments: normalized });
  }

  /**
   * PORCH-283: the refused context-control write's audited plain-language
   * denial — the refusal trail every owner-boundary write keeps (no
   * target identifier ever rides the row; the target profile's identity
   * is the owner's knowledge, not the refusal's payload).
   */
  async #auditContextWriteRefusal(actorDid, type) {
    try {
      await this.audit.record({
        type,
        actorIdentityRef: actorDid,
        detail: { ownerName: await this.#memberNameOf(actorDid), refusal: "a non-owner attempt to tune another member's context controls" },
        outcome: "refused",
      });
    } catch {
      // An audit write that itself fails never masks the typed refusal.
    }
  }

  /**
   * The identity-plane name resolution the audit rows carry (best
   * effort): the owner's display name from user info of record. An
   * unwired resolver or an unresolvable name composes nothing — the
   * audit detail never substitutes a DID.
   */
  async #memberNameOf(did) {
    const resolver = this.identity?.memberNames;
    if (typeof resolver !== "function") return null;
    try {
      const rows = await resolver([did]);
      const mine = Array.isArray(rows) ? rows.find((row) => row?.did === did) : null;
      return typeof mine?.displayName === "string" && mine.displayName.trim() ? mine.displayName.trim() : null;
    } catch {
      return null;
    }
  }

  /**
   * PORCH-280 (pair 15): the settled turn's measurement summary lands on
   * the member agent entity of record — the most recent turn's gauge, so
   * a member entering mid-conversation sees it (their surface reads it
   * live on arrival). Mechanical instrumentation, never a member action:
   * counts, labels, and shares only — no prompt content string ever
   * stores here (the gauge family's source pin). Never audited (the same
   * posture the session's activity stamps carry); callers treat this
   * fire-and-forget (a write failure never errors the settled turn).
   * @param {string} memberId
   * @param {object | null} summary {budget, total, percent, band, rows, sessionId, at}
   * @returns {Promise<void>}
   */
  async recordContextSummary(memberId, summary) {
    if (typeof memberId !== "string" || memberId.length === 0) return;
    const normalized = normalizeContextSummary(summary);
    if (!normalized) return; // a shape that does not validate composes nothing — counts and labels only, never a guess
    await this.memberAgents.updateOne({ memberId }, { $set: { contextSummary: normalized } });
  }

  /** The owner refusal of record for reading a member's context content: the hub owner sets and reads the budget number alone — never a member's assembled prompt, conversation, or any context content. */
  ownerContextContentRefusal() {
    return fail(
      "E_NOT_PERMITTED",
      "The hub owner sets and reads a member's context budget number alone — the member's context content itself is never readable by the owner.",
    );
  }

  /** The agent entities for a set of members (assignment rows name the member's chosen agent, never the schema key). */
  async forMembers(memberIds) {
    const wanted = (memberIds ?? []).filter((id) => typeof id === "string" && id.length > 0);
    return Promise.all(wanted.map((id) => this.forMember(id)));
  }

  /**
   * PORCH-211 (pair 9, the KVP conversion carrier): the member's own user
   * profile read of record — the KVP set as stored on the member agent
   * entity (the per-key editor's render), plus the system keys resolved
   * READ-ONLY from the user's settings of record (the name from identity
   * services, the timezone from the member record's controller write).
   * System keys never store on the profile and profile edits cannot
   * contradict them (save refuses the system keys outright). Plain
   * language only; nothing renders to the hub owner.
   * @returns {Promise<object>} { agent, profile: { keys, updatedAt, system } }
   */
  async profileView({ actorDid } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    const agent = await this.forMember(actorDid);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — your profile opens once it exists.");
    }
    return {
      agent: agentProjection(agent),
      profile: {
        keys: profileKeyProjection(agent.profileKeys),
        updatedAt: agent.profileUpdatedAt ?? null,
        system: await this.#systemKeys(actorDid),
      },
    };
  }

  /**
   * The system keys of record, resolved live from the user's settings
   * (never stored on the profile, never asked of the agent): the member's
   * name (identity services of record) and the member's timezone (the
   * member record's controller write — the single source of record). An
   * unreachable seam or an unset value simply omits the row — nothing
   * invented, never a DID.
   * @returns {Promise<Array<{ key: string, value: string }>>}
   */
  async #systemKeys(actorDid) {
    const rows = [];
    if (this.identity.memberNames) {
      try {
        const found = await this.identity.memberNames([actorDid]);
        const mine = Array.isArray(found) ? found.find((row) => row?.did === actorDid) : null;
        if (typeof mine?.displayName === "string" && mine.displayName.trim()) {
          rows.push({ key: SYSTEM_NAME_KEY, value: mine.displayName.trim() });
        }
      } catch {
        // An unreachable identity seam omits the row — nothing invented.
      }
    }
    if (this.identity.memberTimezones) {
      try {
        const found = await this.identity.memberTimezones([actorDid]);
        const mine = Array.isArray(found) ? found.find((row) => row?.did === actorDid) : null;
        if (typeof mine?.timezone === "string" && mine.timezone.trim()) {
          rows.push({ key: SYSTEM_TIMEZONE_KEY, value: mine.timezone.trim() });
        }
      } catch {
        // An unreachable identity seam omits the row — nothing invented.
      }
    }
    return rows;
  }

  /**
   * PORCH-211 (pair 9, ac-2/ac-4; amended PORCH-221): the ONE user-profile
   * write path of record — the settings surface's per-key editor
   * (via="settings") and the agent's update_my_user_profile registry tool
   * (via="agent-tool") both ride it. The write merges per key onto the
   * member agent entity of record (customs append; an edit overwrites by
   * key; the later write wins — the member's own edit always beats the
   * agent's, and the agent works from the live entity every turn, never a
   * cached copy) and drops the member's explicitly removed keys
   * (removedKeys — member-only per ruling 18: the agent-tool via refuses
   * them. The system keys (name, timezone) refuse outright as authored
   * keys: profile edits cannot contradict settings — those resolve
   * read-only from the settings of record; a removedKeys name that was
   * never stored removes nothing. The write applies from the next turn
   * (the turn-composition seam re-reads the entity every turn), never
   * rewrites history, and never writes a personality version.
   * @returns {Promise<object|null>} the updated member view (or a failure)
   */
  async saveMyProfile({ actorDid, keys, via = "settings", removedKeys } = {}) {
    if (!actorDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    // PORCH-249: "migration" is the workspace conversion's write path of
    // record — the landing's persona-of-the-user material rides the ONE
    // member profile write path (never a parallel store), with the write's
    // audit detail naming the migration as via.
    if (!["settings", "agent-tool", "migration"].includes(via)) {
      return fail("E_VALIDATION", "A profile write rides the member's editor, the agent's tool, or the migration landing — nothing else.");
    }
    const removals = normalizeProfileRemovals({ removedKeys, via });
    const updates = Array.isArray(keys) && keys.length > 0
      ? normalizeProfileInputs({ keys, via })
      : null;
    if (!updates && removals.removed.length === 0) {
      fail("E_VALIDATION", "Write the profile as key-value pairs — an empty set is not a change.");
    }
    const existing = await this.forMember(actorDid);
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — your profile rides the agent of record.");
    }
    let base = Array.isArray(existing.profileKeys)
      ? existing.profileKeys
      : PROFILE_DEFAULT_KEYS.map((key) => ({ key, value: "", addedBy: "member", updatedAt: this.now() }));
    if (removals.removed.length > 0) {
      base = base.filter((row) => !removals.removed.includes(String(row?.key ?? "").trim().toLowerCase()));
    }
    const merged = updates
      ? mergeProfileKeys(base, updates.pairs, { addedBy: updates.addedBy, now: this.now() })
      : base;
    if (merged.length === 0) {
      fail(
        "E_VALIDATION",
        "Your profile is a key-value set — removing the last key is not a state it can hold.",
      );
    }
    const update = { profileKeys: merged, profileUpdatedAt: this.now() };
    const result = await this.memberAgents.updateOne({ memberId: actorDid }, { $set: update });
    const saved = result?.matchedCount > 0
      ? { ...existing, ...update }
      : await this.forMember(actorDid);
    if (!saved || saved.profileKeys !== merged) {
      return fail("E_INTERNAL", "Your profile could not be written. Nothing was changed.");
    }
    await this.audit.record({
      type: "agent-user-profile-updated",
      actorIdentityRef: actorDid,
      detail: {
        agentId: saved._id,
        memberId: actorDid,
        via,
        source: updates ? updates.addedBy : "member",
        keys: updates ? updates.pairs.map((pair) => pair.key) : [],
        ...(removals.removed.length ? { removedKeys: removals.removed } : {}),
      },
      outcome: "recorded",
    });
    return memberAgentView(saved);
  }

  /**
   * PORCH-199 → PORCH-249: the migration conversion's compensating
   * snapshot restore — a failed landing's rollback writes the member agent
   * entity's KVP arrays back verbatim to what stood before the conversion
   * (retry updates in place, never duplicates). This is the migration
   * family's own write (audited as such), never a member write path: the
   * landing never half-lands and the member's own words never lose.
   * @returns {Promise<object>} the restored entity row
   */
  async restoreProfileSnapshot({ memberId, personalityKeys = undefined, profileKeys = undefined } = {}) {
    if (!memberId) return fail("E_MUST_SIGN_IN", "Sign in first.");
    const existing = await this.forMember(memberId);
    if (!existing) return fail("E_AGENT_REQUIRED", "Create the member's agent first — the profile rides the entity of record.");
    const update = {};
    if (personalityKeys !== undefined) update.personalityKeys = personalityKeys;
    if (profileKeys !== undefined) update.profileKeys = profileKeys;
    if (!Object.keys(update).length) return existing;
    update.profileUpdatedAt = this.now();
    await this.memberAgents.updateOne({ memberId }, { $set: update });
    await this.audit.record({
      type: "agent-profile-restored",
      actorIdentityRef: memberId,
      detail: { agentId: existing._id, memberId, origin: "migration-rollback", keys: Object.keys(update).filter((key) => key !== "profileUpdatedAt") },
      outcome: "recorded",
    });
    return { ...existing, ...update };
  }

  /**
   * PORCH-210 (pair 8): the KVP profile's entity-row write — called ONLY by
   * the MemberPersonalityService's one save seam. The write replaces the
   * personalityKeys array on the member agent entity of record; it never
   * touches identity (the name), history, rename, or any other machinery,
   * and it lands no audit row of its own — the ONE seam's audit row (with
   * the agent-or-member attribution and the changed keys) is the write's
   * row of record.
   * @returns {Promise<object>} the updated entity row
   */
  async replacePersonalityKeys({ memberDid, keys } = {}) {
    if (!memberDid) {
      return fail("E_MUST_SIGN_IN", "Sign in first.");
    }
    if (!Array.isArray(keys) || keys.length === 0) {
      return fail("E_VALIDATION", "The profile is a key-value set — an empty set is not a state.");
    }
    const existing = await this.memberAgents.findOne({ memberId: memberDid });
    if (!existing) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the personality profile rides the agent of record.");
    }
    const update = { personalityKeys: keys };
    const result = await this.memberAgents.updateOne({ memberId: memberDid }, { $set: update });
    const saved = result?.matchedCount > 0
      ? { ...existing, ...update }
      : await this.memberAgents.findOne({ memberId: memberDid });
    if (!saved || saved.personalityKeys !== keys) {
      return fail("E_INTERNAL", "The personality profile could not be written. Nothing was changed.");
    }
    return saved;
  }

  /**
   * PORCH-211 (pair 9, privacy): the owner-invisibility refusal of record —
   * there is no owner read path for the member's own user profile, and an
   * owner read attempt through an owner surface refuses plainly.
   * Member-read-only-plus-agent: member-scoped, hub-local, owner-invisible.
   * @returns {object} the refusal
   */
  ownerProfileRefusal() {
    return fail(
      "E_NOT_PERMITTED",
      "A member's user profile is the member's own store — the hub owner never reads it.",
    );
  }

  /**
   * PORCH-210 (pair 8, privacy): the owner-invisibility refusal of record —
   * there is no owner read path for the member's agent personality profile,
   * and an owner read attempt through an owner surface refuses plainly.
   * Member-scoped, hub-local: the one profile per member renders only on
   * its member's own surfaces, identically from any device.
   * @returns {object} the refusal
   */
  ownerPersonalityRefusal() {
    return fail(
      "E_NOT_PERMITTED",
      "An agent's personality profile is the member's own store — the hub owner never reads it.",
    );
  }
}

/** The member-facing projection of a MemberAgent — no member identity strings beyond the name's owner. */
export function agentProjection(row) {
  if (!row) return null;
  return { agentId: row._id, name: row.name, createdAt: row.createdAt };
}

/** The member-facing view on the member's OWN surface: the entity
 * projection plus the user profile of record ({profile: {keys, updatedAt}}).
 * Owner surfaces carry the plain projection only — the profile never rides
 * it (the privacy posture). */
export function memberAgentView(row) {
  if (!row) return null;
  return {
    ...agentProjection(row),
    // PORCH-280 (pair 15): the most recent settled turn's measurement
    // summary (counts, labels, shares — a projection over the turn's
    // composition measurement). The member surface reads it on arrival:
    // a member entering mid-conversation sees the most recent turn's
    // gauge. Owner surfaces carry the plain projection only (the budget
    // number is the owner's control; the summary never rides them).
    contextSummary: row.contextSummary ?? null,
    profile: {
      keys: profileKeyProjection(row.profileKeys),
      updatedAt: row.profileUpdatedAt ?? null,
    },
  };
}

/**
 * PORCH-211 (pair 9): the user profile's plain-language bounds of record —
 * plain keys and bounded prose, nothing structured.
 */
const PROFILE_KEY_MAX = 60;
const PROFILE_VALUE_MAX = 2000;
const PROFILE_KEYS_MAX = 64;

/**
 * PORCH-211 (pair 9): the user profile's default keys of record — seeded
 * EMPTY at creation; the member fills them, the agent may add as it learns.
 */
export const PROFILE_DEFAULT_KEYS = ["Interests", "Hobbies"];

/**
 * PORCH-211 (pair 9): the custom key of record the prose→KVP conversion
 * and the migration seed land confirmed prose into (the [Assumed] label of
 * record, confirmed at build). Nothing confirmed ever drops.
 */
export const PROFILE_ABOUT_KEY = "About me";

/** The system keys of record — resolved read-only from the member's
 * settings, never stored on the profile, never authored through it. */
const SYSTEM_NAME_KEY = "Name";
const SYSTEM_TIMEZONE_KEY = "Timezone";

/**
 * The plain-language discipline of record: no template syntax, no system
 * internals in keys or values (the member-typed prose stays theirs; the
 * refusal names only what can never ride the profile).
 * @returns {boolean}
 */
function carriesTemplateSyntax(text) {
  return /\{\{|\}\}|\$\{|<%|%>/u.test(text);
}

/**
 * The user profile's KVP merge of record: customs append; an edit
 * overwrites by key and the later write wins (the member's own later edit
 * beats an agent write — the agent always re-reads the entity of record
 * every turn, never a cached copy). New keys append; the seeds and customs
 * render in stored order.
 * @returns {Array<{key: string, value: string, addedBy: string, updatedAt: string}>}
 */
export function mergeProfileKeys(current, updates, { addedBy, now }) {
  const merged = current.map((row) => ({ ...row }));
  for (const update of updates) {
    const existing = merged.find((row) => row.key === update.key);
    if (existing) {
      existing.value = update.value;
      existing.addedBy = addedBy;
      existing.updatedAt = now;
    } else {
      merged.push({ key: update.key, value: update.value, addedBy, updatedAt: now });
    }
  }
  return merged;
}

/**
 * The member-facing KVP projection: {key, value, addedBy, updatedAt} rows
 * exactly as stored (no internal field names, no machinery). Empty values
 * render as themselves — an unfilled default key is a real state.
 * @returns {Array<object>}
 */
function profileKeyProjection(keys) {
  return (keys ?? []).map((row) => ({
    key: row.key,
    value: typeof row.value === "string" ? row.value : "",
    addedBy: row.addedBy === "agent" ? "agent" : "member",
    updatedAt: row.updatedAt ?? null,
  }));
}

/**
 * Plain-text discipline for the editor's and the tool's inputs: per-key
 * updates, each a plain key/value pair, bounded, nothing structured.
 * addedBy follows the write path of record (the member's editor or the
 * agent's audited tool). Empty values ride (the default keys stand
 * unfilled until the member fills them); the system keys of record refuse
 * outright — profile edits cannot contradict settings.
 * @returns {{ pairs: Array<{key: string, value: string}>, addedBy: string }}
 */
function normalizeProfileInputs({ keys, via } = {}) {
  if (!Array.isArray(keys) || keys.length === 0) {
    fail("E_VALIDATION", "Write the profile as key-value pairs — an empty set is not a change.");
  }
  if (keys.length > PROFILE_KEYS_MAX) {
    fail("E_VALIDATION", `The profile stays a readable set — up to ${PROFILE_KEYS_MAX} keys.`);
  }
  const pairs = [];
  for (const entry of keys) {
    const key = typeof entry?.key === "string" ? entry.key.trim() : "";
    const value = typeof entry?.value === "string" ? entry.value.trim() : "";
    if (!key) {
      fail("E_VALIDATION", "Every profile key needs a plain key — a keyless row is not an edit.");
    }
    if (key.length > PROFILE_KEY_MAX) {
      fail("E_VALIDATION", `Keys stay short — up to ${PROFILE_KEY_MAX} characters.`);
    }
    if (value.length > PROFILE_VALUE_MAX) {
      fail("E_VALIDATION", `Values stay plain and brief — up to ${PROFILE_VALUE_MAX} characters.`);
    }
    if (carriesTemplateSyntax(key) || carriesTemplateSyntax(value)) {
      fail("E_VALIDATION", "Plain words only — template syntax and system internals never ride the profile.");
    }
    if (key.toLowerCase() === SYSTEM_NAME_KEY.toLowerCase() || key.toLowerCase() === SYSTEM_TIMEZONE_KEY.toLowerCase()) {
      fail(
        "E_VALIDATION",
        `“${key}” is a system key — it resolves read-only from your settings and never stores in the profile.`,
      );
    }
    pairs.push({ key, value });
  }
  return { pairs, addedBy: via === "agent-tool" ? "agent" : "member" };
}

/**
 * PORCH-221 (pairs 8+9, ruling 18): the per-key removal inputs of record —
 * the member's editor alone removes keys. The agent's audited tool adds
 * and updates only: no agent path removes keys, enforced hub-side here and
 * never just client-side (the source pin). Names match the stored set
 * case-insensitively and dedupe; a name that was never stored (including
 * the settings-resolved system keys, which never store) removes nothing.
 * @returns {{ removed: Array<string> }} lowercase names to drop
 */
function normalizeProfileRemovals({ removedKeys, via } = {}) {
  const requested = Array.isArray(removedKeys) ? removedKeys : [];
  if (requested.length === 0) return { removed: [] };
  if (via === "agent-tool") {
    fail(
      "E_VALIDATION",
      "The agent's profile tool adds and updates keys only — removing keys is the member's own work in settings.",
    );
  }
  if (requested.length > PROFILE_KEYS_MAX) {
    fail("E_VALIDATION", `The profile stays a readable set — up to ${PROFILE_KEYS_MAX} keys.`);
  }
  const seen = new Set();
  const removed = [];
  for (const entry of requested) {
    const key = typeof entry === "string" ? entry.trim() : "";
    if (!key || key.length > PROFILE_KEY_MAX || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    removed.push(key.toLowerCase());
  }
  return { removed };
}

/** PORCH-206: the heartbeat interval's top bound (one day), in minutes. Zero disables. */
const HEARTBEAT_MINUTES_MAX = 1440;

function defaultNow() {
  return new Date().toISOString();
}

export default MemberAgentService;
