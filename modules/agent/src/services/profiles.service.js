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
import { fail, typed } from "./errors.js";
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
   *   endpoints?: import("@porchlight/shared").CollectionLike,
   *     The inference endpoint store of record (PORCH-305): every
   *     provider/model/endpoint backup entry resolves against one endpoint
   *     record here — entries are independently resolvable at write time.
   *     Absent → an entry needing a record refuses fail closed.
   * }} [seam]
   * @param {() => string} [now]
   */
  constructor(profiles, audit, seam = {}, now = defaultNow) {
    this.profiles = profiles;
    this.audit = audit;
    this.publishChange = typeof seam.publishChange === "function" ? seam.publishChange : null;
    this.removal = seam.removal ?? null;
    this.endpoints = seam.endpoints ?? null;
    this.now = now;
  }

  /**
   * PORCH-305: the ordered backup entries of record — each entry is
   * {providerClass, modelId, endpointRef}, typed like the primary (Brian's
   * canonical example: premium = primary openai/sol6.2, backups
   * [ollama/glm5.4, ollama-local/qwen4]). Validation:
   *  - the shape is entries ONLY: an ordered array of objects. A submitted
   *    array of strings is the retired profile-reference shape — refused at
   *    write with plain-language copy (a backup never points at another
   *    profile);
   *  - each entry names one of the engine's provider classes (which now
   *    includes the connected OAuth class), a model id, and — for every
   *    class except native-mlx — an endpoint REFERENCE (never an address)
   *    that resolves against an endpoint record of record (entries are
   *    independently resolvable); native entries carry no endpoint ref;
   *  - no posture police: entries ride their own provider classes and
   *    endpoint selections, so a profile's bundle may span machines and
   *    providers freely.
   * @param {unknown[]} entries
   * @returns {Promise<{ error?: object, entries?: object[] }>} the validated
   *   entries or the first plain-language refusal (as a `fail()` result).
   */
  async #validateFallbackEntries(entries) {
    if (!Array.isArray(entries)) {
      return { error: typed("E_VALIDATION", "The backup set must be an ordered list of provider/model/endpoint entries.") };
    }
    if (entries.some((entry) => typeof entry === "string")) {
      return { error: typed(
        "E_VALIDATION",
        "Backups no longer point at other profiles — each backup is its own provider, model, and endpoint choice (typed like the primary). Use the conversion review to turn stored profile backups into concrete provider/model/endpoint entries.",
      ) };
    }
    const out = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return { error: typed("E_VALIDATION", "Every backup entry carries a provider class, a model, and (except native) an endpoint record reference.") };
      }
      const providerClass = entry.providerClass;
      if (!PROVIDER_CLASSES.includes(providerClass)) {
        return { error: typed("E_VALIDATION", `A backup entry's provider class must be one of ${PROVIDER_CLASSES.join(", ")}.`) };
      }
      if (typeof entry.modelId !== "string" || !entry.modelId.trim()) {
        return { error: typed("E_VALIDATION", "Every backup entry names the model that answers at that hop.") };
      }
      const endpointRef = entry.endpointRef ?? null;
      if (endpointRef !== null && (typeof endpointRef !== "string" || endpointRef.includes("://"))) {
        return { error: typed("E_VALIDATION", "A backup entry's endpointRef is a reference into the LLM Settings endpoint store, never an address.") };
      }
      if (providerClass === "native-mlx") {
        if (endpointRef !== null) {
          return { error: typed("E_VALIDATION", "Native entries ride the platform's own runtime — they carry no endpoint reference.") };
        }
      } else {
        if (typeof endpointRef !== "string" || endpointRef.length === 0) {
          return { error: typed("E_VALIDATION", `This backup entry's class (${providerClass}) resolves against an endpoint record — pick one from the LLM Settings endpoint store.`) };
        }
        if (!this.endpoints || typeof this.endpoints.findOne !== "function") {
          return { error: typed("E_VALIDATION", "The endpoint records are unreachable from the hub right now — the backup entry cannot be confirmed resolvable, so the write refuses (fail closed)." ) };
        }
        const row = await this.endpoints.findOne({ _id: endpointRef });
        if (!row) {
          return { error: typed("E_VALIDATION", `A backup entry resolves against an endpoint record that does not exist (${endpointRef}) — pick one from the LLM Settings endpoint store.`) };
        }
      }
      out.push({
        providerClass,
        modelId: entry.modelId.trim(),
        endpointRef,
      });
    }
    return { entries: out };
  }

  /**
   * An admin defines a profile: name, model + provider class named, optional
   * endpoint ref (a REFERENCE into the server's existing secrets handling —
   * never a URL with credentials; native classes use the platform's own
   * runtime and carry none), memberSelectable default true.
   */
  async define({ actorDid, isAdmin, name, providerClass, modelId, endpointRef = null, memberSelectable = true, safetyFields = {}, fallbackEntries = [], visionInput = false, capabilitySource = "hand" } = {}) {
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
    // PORCH-305: the ordered backup set of record, edited in this same
    // write family beside the capability declarations. The legacy
    // profile-reference shape refuses at write (the conversion review is
    // its only path forward). Entries may mix provider classes — no
    // validation step ever compares provider classes.
    const validated = await this.#validateFallbackEntries(fallbackEntries);
    if (validated.error) throw validated.error;
    const profile = {
      _id: `iprofile_${crypto.randomUUID()}`,
      name: trimmed,
      providerClass,
      endpointRef,
      modelId: modelId.trim(),
      memberSelectable: Boolean(memberSelectable),
      safetyFields,
      fallbackEntries: validated.entries,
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
    await this.profiles.insertOne(profile);
    await this.audit.record({
      type: "profile-defined",
      actorIdentityRef: actorDid,
      detail: { profileId: profile._id, name: trimmed, providerClass, modelId: profile.modelId, memberSelectable: profile.memberSelectable, fallbackEntries: profile.fallbackEntries, visionInput: profile.visionInput, capabilitySource: profile.capabilitySource },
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

  /**
   * The edit law of record (TS 2, Brian: "we need to be able to edit an LLM
   * profile"): the profile's stored editable fields change through this ONE
   * update verb inside the SAME define/edit write family — audited from→to
   * per field, published live (applies from the next inference resolution,
   * no restart), and no cascade anywhere (references resolve live by
   * identity, so an edit never mutates assignments, narrowing sets, or
   * other profiles). Validation mirrors define exactly (the define
   * constraints re-checked for the fields the edit carries — presence rules
   * only; nothing invents validation beyond the store's own law) and the
   * ordered fallback set rides the same #validateFallbackEntries entries
   * the define flow writes. Omitted fields stay unchanged; a carried
   * hand-declared capability survives untouched (the Dec 17 law).
   */
  async updateProfile({ actorDid, isAdmin, profileId, name, providerClass, modelId, endpointRef, memberSelectable, visionInput, capabilitySource, fallbackEntries } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "profile-update" });
    const profile = await this.get(profileId);
    if (!profile) return fail("E_PROFILE_NOT_FOUND", "That profile does not exist.");
    const next = { ...profile };
    const from = {};
    const to = {};
    const deny = async (reason) => {
      await this.audit.record({
        type: "profile-update",
        actorIdentityRef: actorDid,
        outcome: "denied",
        detail: { profileId: profile._id, name: profile.name, reason },
      });
      return fail("E_VALIDATION", reason);
    };
    if (name !== undefined) {
      const trimmed = typeof name === "string" ? name.trim() : "";
      if (!trimmed) return deny("A profile needs a name.");
      next.name = trimmed;
    }
    if (capabilitySource !== undefined) {
      if (capabilitySource !== "discovered" && capabilitySource !== "hand") return deny("capabilitySource must be \"discovered\" or \"hand\".");
      next.capabilitySource = capabilitySource;
    }
    if (providerClass !== undefined) {
      if (!PROVIDER_CLASSES.includes(providerClass)) return deny(`The provider class must be one of ${PROVIDER_CLASSES.join(", ")} (the engine's compute classes).`);
      next.providerClass = providerClass;
    }
    if (modelId !== undefined) {
      if (typeof modelId !== "string" || !modelId.trim()) return deny("A profile names the model that answers.");
      next.modelId = modelId.trim();
    }
    if (endpointRef !== undefined) {
      if (endpointRef !== null && (typeof endpointRef !== "string" || endpointRef.includes("://"))) {
        return deny("endpointRef is a reference into the server's secrets handling, never an address — profiles never carry an address.");
      }
      next.endpointRef = endpointRef;
    }
    if (next.providerClass === "native-mlx" && next.endpointRef !== null) {
      return fail("E_VALIDATION", "Native classes use the platform's own runtime — no endpoint ref.");
    }
    if (memberSelectable !== undefined) {
      if (typeof memberSelectable !== "boolean") return deny("memberSelectable must be true or false.");
      next.memberSelectable = memberSelectable;
    }
    if (visionInput !== undefined) {
      if (typeof visionInput !== "boolean") return deny("visionInput must be true or false.");
      next.visionInput = visionInput;
    }
    if (fallbackEntries !== undefined) {
      const validated = await this.#validateFallbackEntries(fallbackEntries);
      if (validated.error) throw validated.error;
      next.fallbackEntries = validated.entries;
    }
    // Only the carried fields ride the write; the audit names each change.
    const set = {};
    for (const field of Object.keys(next)) {
      if (field === "_id" || field === "createdAt" || field === "createdBy" || field === "fallbackProfileRefs") continue;
      if (field === "fallbackEntries") continue; // audited separately below
      if (next[field] !== profile[field]) {
        set[field] = next[field];
        from[field] = profile[field];
        to[field] = next[field];
      }
    }
    if (next.fallbackEntries !== profile.fallbackEntries) {
      set.fallbackEntries = next.fallbackEntries;
      from.fallbackEntries = profile.fallbackEntries;
      to.fallbackEntries = next.fallbackEntries;
    }
    if (Object.keys(set).length === 0) return adminProjection(profile);
    await this.profiles.updateOne({ _id: profile._id }, { $set: set });
    await this.audit.record({
      type: "profile-updated",
      actorIdentityRef: actorDid,
      detail: { profileId: profile._id, name: next.name, from, to },
    });
    this.#publish({ type: "profile-changed", profileId: profile._id });
    return adminProjection({ ...profile, ...set });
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
   * PORCH-305: the ordered backup-set write of record — the admin saves a
   * profile's `fallbackEntries` (set/replace: append, remove, and reorder
   * all ride this one write). Admin-gated, audited, and published live
   * exactly like the availability flip. Validation is structure + endpoint
   * resolution ONLY: the profile exists, entries are the typed
   * provider/model/endpoint shape, and each entry resolves against an
   * endpoint record of record. A submitted profile-reference shape refuses
   * at write pointing at the conversion review. There is NO cycle,
   * self-reference, or visited-set machinery: entries never reference
   * profiles, so nothing can loop. No cross-entry posture check exists
   * (entries ride their own provider classes; no refusal ever compares
   * provider classes). Every refusal lands its audit row.
   */
  async updateFallbackSet({ actorDid, isAdmin, profileId, fallbackEntries } = {}) {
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
    const validated = await this.#validateFallbackEntries(fallbackEntries);
    if (validated.error) {
      return deny(validated.error.message, { submittedShape: Array.isArray(fallbackEntries) ? (fallbackEntries.some((e) => typeof e === "string") ? "profile-reference" : "unknown") : typeof fallbackEntries });
    }
    const updated = { ...profile, fallbackEntries: validated.entries };
    // The previous set is snapped BEFORE the store write: the in-memory
    // collection hands back the live row, so the audit's from-value must
    // never read the profile object after updateOne mutated it.
    const fromEntries = Array.isArray(profile.fallbackEntries) ? [...profile.fallbackEntries] : [];
    await this.profiles.updateOne({ _id: profile._id }, { $set: { fallbackEntries: validated.entries, fallbackProfileRefs: null } });
    await this.audit.record({
      type: "profile-fallback-set",
      actorIdentityRef: actorDid,
      detail: { profileId: profile._id, name: profile.name, from: fromEntries, to: validated.entries },
    });
    this.#publish({ type: "profile-changed", profileId: profile._id });
    return adminProjection(updated);
  }

  /**
   * PORCH-305 ac-2: the conversion preview of record — every stored profile
   * whose backup set still carries the retired profile-reference shape, each
   * ref converted to the concrete provider/model/endpoint entry its target
   * profile records (providerClass, modelId, endpointRef verbatim). The
   * admin reviews THIS table before any write lands; nothing is written
   * here — this is the review read only. Each row names its flags honestly:
   * a reference naming a profile that no longer exists, a self-reference,
   * or a ref appearing more than once renders its own noted condition
   * rather than a silently dropped or silently duplicated row.
   */
  async fallbackConversionPreview({ actorDid, isAdmin } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "profile-fallback-conversion-preview" });
    const all = await this.profiles.find({});
    const rows = [];
    for (const profile of all ?? []) {
      if (!Array.isArray(profile.fallbackProfileRefs) || profile.fallbackProfileRefs.length === 0) continue;
      const converted = [];
      for (const ref of profile.fallbackProfileRefs) {
        const target = ref === profile._id ? null : await this.get(ref);
        const convertedEntry = target ? { providerClass: target.providerClass, modelId: target.modelId, endpointRef: target.endpointRef ?? null } : null;
        // The honest flag of record: a target whose own shape would refuse
        // entry validation — an endpoint-backed class (every class except
        // native-mlx) carrying no endpoint record — cannot convert into a
        // resolvable backup entry (PORCH-305: entries are independently
        // resolvable against endpoint records).
        const unconvertible = target && target.providerClass !== "native-mlx" && !target.endpointRef;
        converted.push({
          profileRef: ref,
          targetName: target?.name ?? null,
          convertedEntry,
          flag: ref === profile._id
            ? "self-reference — a profile's backup set named itself; no concrete entry exists to convert (drop the row)"
            : !target
              ? "the referenced profile no longer exists — nothing can be converted from it (drop the row)"
              : unconvertible
                ? `the referenced profile has no endpoint record behind it (its class ${target.providerClass} resolves against one) — it cannot convert into a resolvable backup entry (drop the row, or give the referenced profile an endpoint first)`
                : null,
        });
      }
      rows.push({
        profileId: profile._id,
        profileName: profile.name,
        storedRefs: [...profile.fallbackProfileRefs],
        converted,
      });
    }
    return { pending: rows.length > 0, rows };
  }

  /**
   * PORCH-305 ac-2: the conversion write of record — ONLY the rows the admin
   * reviewed and submitted land. Admin-gated and audited per profile (the
   * audit row carries the retired profile-reference set and the concrete
   * entries that replace it); each row's entries ride the same backup-entry
   * validation the define/set writes use. Cycle/self-reference machinery
   * retired entirely: entries reference nothing, so nothing can loop.
   * @param {{ profileId: string, entries: object[] }[]} conversions
   */
  async applyFallbackConversions({ actorDid, isAdmin, conversions } = {}) {
    await requireAdmin({ actorDid, isAdmin, audit: this.audit, action: "profile-fallback-conversion" });
    if (!Array.isArray(conversions)) {
      return fail("E_VALIDATION", "The conversion write carries the reviewed table rows.");
    }
    const applied = [];
    for (const row of conversions) {
      const profile = await this.get(row?.profileId);
      if (!profile) {
        return fail("E_PROFILE_NOT_FOUND", `The conversion table names a profile that does not exist (${String(row?.profileId ?? "")}).`);
      }
      const validated = await this.#validateFallbackEntries(row.entries ?? []);
      if (validated.error) {
        await this.audit.record({
          type: "profile-fallback-conversion",
          actorIdentityRef: actorDid,
          outcome: "denied",
          detail: { profileId: profile._id, name: profile.name, reason: validated.error.message },
        });
        throw validated.error;
      }
      const from = Array.isArray(profile.fallbackProfileRefs) ? [...profile.fallbackProfileRefs] : [];
      await this.profiles.updateOne({ _id: profile._id }, { $set: { fallbackEntries: validated.entries, fallbackProfileRefs: null } });
      await this.audit.record({
        type: "profile-fallback-conversion",
        actorIdentityRef: actorDid,
        detail: { profileId: profile._id, name: profile.name, from, to: validated.entries },
      });
      this.#publish({ type: "profile-changed", profileId: profile._id });
      applied.push({ profileId: profile._id, profileName: profile.name, entries: validated.entries });
    }
    return { applied };
  }

  /**
   * PORCH-169: the admin removes a model profile — the endpoint removal law
   * at the profile level. A profile referenced by any live ProfileAssignment
   * row (agent-type or member-level target) or named in any member's
   * parental permissive-set narrowing refuses deletion naming every
   * reference in plain language, fail closed; the refusal and the attempt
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
    // PORCH-305: the fallback-set reference class of PORCH-281 retires with
    // the profile-reference shape — backup entries carry no profile
    // identity, so no other profile can reference this one. The guardrail
    // retains assignments and parental narrowing sets exactly as before.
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
