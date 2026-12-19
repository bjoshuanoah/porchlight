/**
 * Profile service (PORCH-148 ac-1/ac-3). The InferenceProfile store of
 * record: admin definitions with provider class and model named; the
 * admin availability gate (memberSelectable, Brian's ruling) flips here —
 * audited, and published on the module's change seam for live-apply.
 *
 * Privacy law of record (TS 2): members never see endpoints, keys, or
 * tokens in profile surfaces. The member-facing projection carries the
 * model and the provider CLASS, never the address. A withheld profile
 * (memberSelectable false) renders nowhere in member-facing surfaces: not
 * selectable, not listed, not leaked by existence.
 */
import { fail } from "./errors.js";
import { PROVIDER_CLASSES } from "@porchlight/agent-runtime";

/**
 * The plain-language agent-type labels of record (the naming law: the
 * schema key 'household-member' never renders — every surface names the
 * member's agent the member-friendly way). Unknown types render their own
 * key, exactly as the web surface's labeler does.
 */
const AGENT_TYPE_LABELS = { "household-member": "Personal agents (per member)" };

export function agentTypeLabel(agentType) {
  return AGENT_TYPE_LABELS[agentType] ?? String(agentType ?? "Unknown agent type");
}

/** The one member-facing projection of an InferenceProfile — never the address. */
export function memberProjection(profile) {
  return {
    profileId: profile._id,
    name: profile.name,
    providerClass: profile.providerClass,
    modelId: profile.modelId,
    selectable: Boolean(profile.memberSelectable),
  };
}

export class ProfileService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} profiles
   * @param {import("./audit.service.js").AgentAuditService} audit
   * @param {{
   *   publishChange?: (event: object) => void,
   *   removal?: {
   *     assignments: import("@porchlight/shared").CollectionLike,
   *       The ProfileAssignment rows of record (PORCH-169's removal guardrail
   *       refuses while any agent-type or member-level target references the
   *       profile).
   *     permissive: import("@porchlight/shared").CollectionLike,
   *       The parental permissive-set narrowing rows (a member's narrowing
   *       naming the profile is the second reference class).
   *     agents?: import("./agents.service.js").MemberAgentService,
   *       The member agent entities — the member-chosen agent names the
   *       plain-language refusal renders beside the member's name.
   *     memberNames?: (dids: string[]) => Promise<Array<{ did: string, displayName: string | null }>>,
   *       The identity-plane member-name seam (the same injected-callback
   *       boundary every module reads names through — never a model import):
   *       refusals name members, never DIDs.
   *   },
   * }} [seam]
   * @param {() => string} [now]
   */
  constructor(profiles, audit, seam = {}, now = defaultNow) {
    this.profiles = profiles;
    this.audit = audit;
    this.publishChange = typeof seam.publishChange === "function" ? seam.publishChange : null;
    this.removal = seam.removal ?? null;
    this.now = now;
  }

  /**
   * An admin defines a profile: name, model + provider class named, optional
   * endpoint ref (a REFERENCE into the server's existing secrets handling —
   * never a URL with credentials; native classes use the platform's own
   * runtime and carry none), memberSelectable default true.
   */
  async define({ actorDid, isAdmin, name, providerClass, modelId, endpointRef = null, memberSelectable = true, safetyFields = {}, fallbackProfileRefs = [], visionInput = false, capabilitySource = "hand" } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "profile-define" });
    if (capabilitySource !== "discovered" && capabilitySource !== "hand") {
      return fail("E_VALIDATION", `capabilitySource must be "discovered" or "hand".`);
    }
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed) return fail("E_NAME_REQUIRED", "A profile needs a name.");
    if (!PROVIDER_CLASSES.includes(providerClass)) {
      return fail(
        "E_PROVIDER_CLASS_INVALID",
        `The provider class must be one of ${PROVIDER_CLASSES.join(", ")} (the engine's compute classes).`,
      );
    }
    if (typeof modelId !== "string" || !modelId.trim()) {
      return fail("E_MODEL_REQUIRED", "A profile names the model that answers.");
    }
    if (endpointRef !== null && (typeof endpointRef !== "string" || endpointRef.includes("://"))) {
      return fail(
        "E_VALIDATION",
        "endpointRef is a reference into the server's secrets handling, never an address — profiles never carry an address.",
      );
    }
    if (providerClass === "native-mlx" && endpointRef !== null) {
      return fail("E_VALIDATION", "Native classes use the platform's own runtime — no endpoint ref.");
    }
    if (typeof safetyFields !== "object" || safetyFields === null || Array.isArray(safetyFields)) {
      return fail("E_VALIDATION", "safetyFields must be an object.");
    }
    // PORCH-281: the ordered fallback set of record, edited in this same
    // write family beside the capability declarations. Validation is
    // resolution + structure ONLY — array of strings, no duplicate entry,
    // no self-reference (the generated id is guarded too), every candidate
    // existing on the hub. NEVER a posture check: entries may mix provider
    // classes, and no validation step ever compares provider classes.
    const refs = Array.isArray(fallbackProfileRefs) ? fallbackProfileRefs : null;
    if (refs === null || refs.some((ref) => typeof ref !== "string")) {
      return fail("E_VALIDATION", "fallbackProfileRefs must be an ordered array of profile references.");
    }
    const seenRefs = new Set();
    for (const ref of refs) {
      if (seenRefs.has(ref)) {
        return fail("E_VALIDATION", `Profile ${ref} appears more than once once in the fallback set.`);
      }
      seenRefs.add(ref);
    }
    for (const ref of refs) {
      if (!(await this.get(ref))) {
        return fail("E_VALIDATION", `The fallback set names a profile that does not exist (${ref}).`);
      }
    }
    const profile = {
      _id: `iprofile_${crypto.randomUUID()}`,
      name: trimmed,
      providerClass,
      endpointRef,
      modelId: modelId.trim(),
      memberSelectable: Boolean(memberSelectable),
      safetyFields,
      fallbackProfileRefs: refs,
      // PORCH-209: the vision capability flag of record — the admin declares
      // the model's image-input support at definition; an undeclared profile
      // never receives reference-resolved media.
      visionInput: Boolean(visionInput),
      // PORCH-251: where the define-time declarations came from —
      // "discovered" (pre-filled from the probe's learning, reviewed at
      // define time) or "hand" (the advanced path, or a model whose protocol
      // reported nothing — honest zero, never guessed).
      capabilitySource: capabilitySource === "discovered" ? "discovered" : "hand",
      createdAt: this.now(),
      createdBy: actorDid,
    };
    // A NEW profile cannot name itself: the generated id is guarded too.
    if (refs.includes(profile._id)) {
      return fail("E_VALIDATION", "A profile cannot name itself in its own fallback set.");
    }
    await this.profiles.insertOne(profile);
    await this.audit.record({
      type: "profile-defined",
      actorIdentityRef: actorDid,
      detail: { profileId: profile._id, name: trimmed, providerClass, modelId: profile.modelId, memberSelectable: profile.memberSelectable, fallbackProfileRefs: profile.fallbackProfileRefs, visionInput: profile.visionInput, capabilitySource: profile.capabilitySource },
    });
    this.#publish({ type: "profile-changed", profileId: profile._id });
    return profile;
  }

  /** @returns {Promise<object|null>} the profile row or null */
  async get(profileId) {
    if (typeof profileId !== "string" || profileId.length === 0) return null;
    return this.profiles.findOne({ _id: profileId });
  }

  /** The admin surface list: every profile, including withheld ones. */
  async adminList() {
    return (await this.profiles.find({})).map(adminProjection);
  }

  /**
   * The member-selectable list — the availability gate IS this read (the
   * single source of record: memberSelectable of the schema, never a
   * parallel control). Withheld profiles render nowhere: not listed, and
   * their existence never leaks. The projection never carries endpointRef.
   */
  async memberList() {
    return (await this.profiles.find({ memberSelectable: true })).map(memberProjection);
  }

  /**
   * The admin availability flip (Brian's ruling, audited): who flipped what,
   * from what, to what. Withheld profiles may still be used by admin-assigned
   * targets — the gate is on member self-selection and member-facing
   * availability, never on the admin's own assignment power.
   */
  /**
   * PORCH-209: the vision declaration flip. visionInput is the capability
   * declaration the profile-routed provider gate consumes (media rides only
   * when the resolved profile declares image input) — admin-declared at
   * define, correctable here. The live defect this closes: every profile
   * predating the PORCH-209 schema field (and every profile defined through
   * a surface that never declared it) carries visionInput false forever, so
   * a multimodal model's agent could never receive reference-resolved media.
   * Audited exactly like the availability flip; published live.
   */
  async updateVisionInput({ actorDid, isAdmin, profileId, visionInput } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "profile-vision-input" });
    if (typeof visionInput !== "boolean") {
      return fail("E_VALIDATION", "visionInput must be true or false.");
    }
    const profile = await this.get(profileId);
    if (!profile) return fail("E_PROFILE_NOT_FOUND", "That profile does not exist.");
    const from = profile.visionInput;
    if (from === visionInput) return adminProjection(profile);
    const updated = { ...profile, visionInput };
    await this.profiles.updateOne({ _id: profile._id }, { $set: { visionInput } });
    await this.audit.record({
      type: "profile-vision-input",
      actorIdentityRef: actorDid,
      detail: { profileId: profile._id, name: profile.name, from, to: visionInput },
    });
    this.#publish({ type: "profile-changed", profileId: profile._id });
    return adminProjection(updated);
  }

  async updateAvailability({ actorDid, isAdmin, profileId, memberSelectable } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "profile-availability" });
    if (typeof memberSelectable !== "boolean") {
      return fail("E_VALIDATION", "memberSelectable must be true or false.");
    }
    const profile = await this.get(profileId);
    if (!profile) return fail("E_PROFILE_NOT_FOUND", "That profile does not exist.");
    const from = profile.memberSelectable;
    if (from === memberSelectable) return adminProjection(profile);
    const updated = { ...profile, memberSelectable };
    await this.profiles.updateOne({ _id: profile._id }, { $set: { memberSelectable } });
    await this.audit.record({
      type: "profile-availability",
      actorIdentityRef: actorDid,
      detail: { profileId: profile._id, name: profile.name, from, to: memberSelectable },
    });
    this.#publish({ type: "profile-changed", profileId: profile._id });
    return adminProjection(updated);
  }

  /**
   * PORCH-281: the ordered fallback set write of record — the admin saves a
   * profile's `fallbackProfileRefs` (set/replace: append, remove, and
   * reorder all ride this one write). Admin-gated, audited, and published
   * live exactly like the availability flip. Validation is resolution +
   * structure ONLY: the profile exists, entries are an ordered array of
   * references that exist on the hub, no duplicate entry, no self-reference,
   * and no cross-profile cycle (a stored entry whose own set walks back to
   * this profile). NEVER a posture check: entries may mix provider classes
   * and no refusal EVER names or compares provider classes. Every refusal
   * lands its audit row.
   */
  async updateFallbackSet({ actorDid, isAdmin, profileId, fallbackProfileRefs } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "profile-fallback-set" });
    const profile = await this.get(profileId);
    if (!profile) return fail("E_PROFILE_NOT_FOUND", "That profile does not exist.");
    const deny = async (reason, detail = {}) => {
      await this.audit.record({
        type: "profile-fallback-set",
        actorIdentityRef: actorDid,
        outcome: "denied",
        detail: { profileId: profile._id, name: profile.name, reason, ...detail },
      });
      return fail("E_VALIDATION", reason);
    };
    const refs = Array.isArray(fallbackProfileRefs) ? fallbackProfileRefs : null;
    if (refs === null || refs.some((ref) => typeof ref !== "string")) {
      return deny("The fallback set must be an ordered array of profile references.");
    }
    const seenRefs = new Set();
    for (const ref of refs) {
      if (seenRefs.has(ref)) {
        return deny(`Profile ${ref} appears more than once once in the fallback set.`);
      }
      seenRefs.add(ref);
    }
    if (refs.includes(profile._id)) {
      return deny("A profile cannot name itself in its own fallback set.");
    }
    const candidates = [];
    for (const ref of refs) {
      const candidate = await this.get(ref);
      if (!candidate) {
        return deny(`The fallback set names a profile that does not exist (${ref}).`);
      }
      candidates.push(candidate);
    }
    // The cross-profile cycle check: from every candidate, walk forward
    // through the STORED fallback sets (the visited set backstops the walk
    // no matter what the stored graph holds); if any walk reaches this
    // profile, the write would create a fallback loop — refused in plain
    // language naming the profiles on the path.
    const all = await this.profiles.find({});
    const rowById = new Map((all ?? []).map((row) => [row._id, row]));
    const setOf = new Map((all ?? []).map((row) => [row._id, Array.isArray(row.fallbackProfileRefs) ? row.fallbackProfileRefs : []]));
    const loopFrom = (startId) => {
      const stack = [{ ref: startId, path: [startId] }];
      const visited = new Set();
      while (stack.length > 0) {
        const step = stack.pop();
        if (step.ref === profile._id) return step.path;
        if (visited.has(step.ref)) continue;
        visited.add(step.ref);
        for (const next of setOf.get(step.ref) ?? []) {
          if (!visited.has(next)) stack.push({ ref: next, path: [...step.path, next] });
        }
      }
      return null;
    };
    for (const candidate of candidates) {
      const loop = loopFrom(candidate._id);
      if (loop) {
        // The reached path already ends at this profile — every name on the
        // loop is named, plain language.
        const names = loop.map((ref) => rowById.get(ref)?.name ?? ref);
        return deny(
          `Setting this fallback set would create a fallback loop with: ${names.join(" → ")} — a fallback entry's own set must never walk back to this profile.`,
          { loopPath: names },
        );
      }
    }
    const updated = { ...profile, fallbackProfileRefs: refs };
    // The previous set is snapped BEFORE the store write: the in-memory
    // collection hands back the live row, so the audit's from-value must
    // never read the profile object after updateOne mutated it.
    const fromRefs = Array.isArray(profile.fallbackProfileRefs) ? [...profile.fallbackProfileRefs] : [];
    await this.profiles.updateOne({ _id: profile._id }, { $set: { fallbackProfileRefs: refs } });
    await this.audit.record({
      type: "profile-fallback-set",
      actorIdentityRef: actorDid,
      detail: { profileId: profile._id, name: profile.name, from: fromRefs, to: refs },
    });
    this.#publish({ type: "profile-changed", profileId: profile._id });
    return adminProjection(updated);
  }

  /**
   * PORCH-169: the admin removes a model profile — the endpoint removal law
   * at the profile level. A profile referenced by any live ProfileAssignment
   * row (agent-type or member-level target), named in any member's parental
   * permissive-set narrowing, or named in any OTHER profile's fallback set
   * (PORCH-281) refuses deletion naming every reference in plain language,
   * fail closed; the refusal and the attempt
   * land audit rows (actor, profile, every named reference), and the profile
   * stays fully functional for its references. An unreferenced profile
   * deletes clean and audited — never a cascade: no assignment, narrowing,
   * endpoint, or other profile row changes.
   */
  async deleteProfile({ actorDid, isAdmin, profileId } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "profile-delete" });
    const profile = await this.get(profileId);
    if (!profile) return fail("E_PROFILE_NOT_FOUND", "That profile does not exist.");
    const references = await this.#removalReferences(profile);
    if (references.length > 0) {
      const labels = references.map((row) => row.label);
      await this.audit.record({
        type: "profile-deleted",
        actorIdentityRef: actorDid,
        outcome: "denied",
        detail: {
          profileId: profile._id,
          name: profile.name,
          referencedBy: references.map((row) => row.ref),
          referenceLabels: labels,
        },
      });
      return fail(
        "E_PROFILE_DELETE_REFERENCED",
        `“${profile.name}” can't be removed yet — these assignments, family settings, or fallback sets still use it: ${labels.join(", ")}. Unassign those targets or update the family settings first.`,
      );
    }
    await this.profiles.deleteOne({ _id: profile._id });
    await this.audit.record({
      type: "profile-deleted",
      actorIdentityRef: actorDid,
      detail: { profileId: profile._id, name: profile.name, providerClass: profile.providerClass, modelId: profile.modelId },
    });
    this.#publish({ type: "profile-changed", profileId: profile._id });
    return { deleted: true, profileId: profile._id, name: profile.name };
  }

  /**
   * Every live reference to the profile, each as a plain-language label:
   * type assignments name the agent type (the schema key never renders);
   * member-level assignments name the member and their agent; parental
   * narrowing rows name the family member. Member names ride the identity
   * seam — never DIDs. The guardrail rides the real stores; a missing store
   * refuses the same way a live reference does (fail closed, never an
   * optimistic delete).
   */
  async #removalReferences(profile) {
    const referenced = [];
    // PORCH-281: the fallback-set reference class — any OTHER profile whose
    // ordered fallback set names this profile refuses the removal. The scan
    // rides the profile store of record directly and NEVER edits the
    // referencing profile (never a cascade; the admin clears the entry
    // themselves through the fallback-set write).
    const allProfiles = await this.profiles.find({});
    for (const other of allProfiles ?? []) {
      if (other._id === profile._id) continue;
      if (Array.isArray(other.fallbackProfileRefs) && other.fallbackProfileRefs.includes(profile._id)) {
        referenced.push({ ref: other._id, label: `the fallback set of “${other.name}”` });
      }
    }
    const removal = this.removal ?? {};
    if (
      !removal.assignments || typeof removal.assignments.find !== "function" ||
      !removal.permissive || typeof removal.permissive.find !== "function"
    ) {
      return [
        ...referenced,
        { ref: profile._id, label: "the hub's assignment records (unreachable — nothing can be confirmed unassigned)" },
      ];
    }
    const assignmentRows = await removal.assignments.find({ profileRef: profile._id });
    const memberIds = new Set();
    for (const row of assignmentRows) {
      if (row.target?.agentType) {
        referenced.push({ ref: row._id, label: agentTypeLabel(row.target.agentType) });
      } else if (row.target?.memberId) {
        memberIds.add(row.target.memberId);
      }
    }
    // The narrowing list rides the member's own document — the membership
    // check resolves in the read, not in a store-specific array filter.
    const permissiveRows = await removal.permissive.find({});
    for (const row of permissiveRows) {
      if (Array.isArray(row.permittedProfileRefs) && row.permittedProfileRefs.includes(profile._id) && row.memberId) {
        memberIds.add(row.memberId);
      }
    }
    const memberLabels = await this.#memberLabels([...memberIds], removal);
    for (const row of assignmentRows) {
      if (row.target?.memberId) {
        referenced.push({ ref: row._id, label: memberLabels.get(row.target.memberId) ?? "A family member" });
      }
    }
    for (const row of permissiveRows) {
      if (Array.isArray(row.permittedProfileRefs) && row.permittedProfileRefs.includes(profile._id) && row.memberId) {
        referenced.push({ ref: row._id, label: `the family settings for ${memberLabels.get(row.memberId) ?? "a family member"}` });
      }
    }
    return referenced;
  }

  /** Plain-language member labels, deduped across the reference classes. */
  async #memberLabels(memberIds, removal) {
    const labels = new Map();
    if (memberIds.length === 0) return labels;
    const agentRows = removal.agents && typeof removal.agents.forMembers === "function"
      ? await removal.agents.forMembers(memberIds)
      : [];
    const agentByMember = new Map((agentRows.filter(Boolean) ?? []).map((row) => [row.memberId, row.name]));
    const nameRows = typeof removal.memberNames === "function" ? await removal.memberNames(memberIds) : [];
    const nameByMember = new Map((nameRows ?? []).map((row) => [row.did, row.displayName]));
    for (const memberId of memberIds) {
      const name = nameByMember.get(memberId) ?? null;
      const agentName = agentByMember.get(memberId) ?? null;
      const person = typeof name === "string" && name.trim() ? name.trim() : null;
      labels.set(memberId, person && agentName ? `${person} (their agent “${agentName}”)` : (person ?? (agentName ? `${agentName} (the member's agent)` : null)));
    }
    return labels;
  }
  #publish(event) {
    if (!this.publishChange) return;
    try {
      this.publishChange({ ...event, at: this.now() });
    } catch (error) {
      // Best-effort fan-out: governance writes never fail on publish, but the
      // failure is never silent — it lands on the audit trail.
      void this.audit
        .record({
          type: "profile-change-publish-failed",
          actorIdentityRef: null,
          detail: { event, reason: String(error?.message ?? error) },
        })
        .catch(() => {});
    }
  }
}

/** The admin projection of an InferenceProfile — the admin rides the full record. */
export function adminProjection(profile) {
  return { ...profile };
}

async function requireAdmin({ actorDid, isAdmin, audit, action }) {
  if (!actorDid) {
    if (audit) await audit.record({ type: action, actorIdentityRef: null, detail: { reason: "unsigned" }, outcome: "denied" });
    return fail("E_MUST_SIGN_IN", "Sign in first.");
  }
  if (!isAdmin) {
    if (audit) await audit.record({ type: action, actorIdentityRef: actorDid, detail: { reason: "not the hub admin" }, outcome: "denied" });
    return fail("E_NOT_PERMITTED", "Only the hub admin can manage model profiles.");
  }
  return null;
}

export { requireAdmin };

function defaultNow() {
  return new Date().toISOString();
}
