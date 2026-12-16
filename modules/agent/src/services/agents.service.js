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
    if (!["settings", "agent-tool"].includes(via)) {
      return fail("E_VALIDATION", "A profile write rides the member's editor or the agent's tool — nothing else.");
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
   * PORCH-199 → PORCH-211 (pair 9): the migration seeding path — the
   * ingestion head's user-description material lands as the member's
   * starting PROFILE KEYS: the unattributed prose rides the custom key of
   * record (About me) so nothing confirmed drops; the default keys
   * (Interests, Hobbies) ride empty. Name and timezone NEVER seed from
   * the workspace — they stay settings-resolved. Unattributable (or
   * over-long) material blocks nothing: it simply does not land. A
   * populated profile is never overwritten — the seed only fills an
   * empty set (the member's own words always win).
   * @returns {Promise<{ seeded: boolean, existing?: boolean }>}
   */
  async seedProfileKeys({ memberId, userDescription, at = null } = {}) {
    const text = typeof userDescription === "string" ? userDescription.trim() : "";
    if (!text || text.length > PROFILE_MIGRATION_MAX) return { seeded: false };
    const existing = await this.forMember(memberId);
    if (!existing) return { seeded: false };
    if (profileKeyProjection(existing.profileKeys).some((pair) => typeof pair.value === "string" && pair.value.trim())) {
      return { seeded: false, existing: true };
    }
    const seeds = PROFILE_DEFAULT_KEYS.map((key) => ({ key, value: "", addedBy: "member", updatedAt: at ?? this.now() }));
    seeds.push({ key: PROFILE_ABOUT_KEY, value: text, addedBy: "member", updatedAt: at ?? this.now() });
    await this.memberAgents.updateOne({ memberId }, { $set: { profileKeys: seeds, profileUpdatedAt: at ?? this.now() } });
    await this.audit.record({
      type: "agent-profile-seeded",
      actorIdentityRef: memberId,
      detail: { agentId: existing._id, memberId, origin: "migration", keys: seeds.map((seed) => seed.key) },
      outcome: "recorded",
    });
    return { seeded: true };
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
/** The conversion/migration prose bound of record — the shipped PORCH-199 description bound carries under the KVP shape so nothing confirmed drops. */
const PROFILE_MIGRATION_MAX = 4000;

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
