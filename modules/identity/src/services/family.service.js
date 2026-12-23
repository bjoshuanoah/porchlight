/**
 * Family service (PORCH-138, the family governance ruling; amended PORCH-310,
 * the creation-of-record amendment, Brian December 2026). Families are
 * first-class units in the access model. THE LAW OF RECORD: family creation
 * carries no implicit parent — the creator (owner or member) is never
 * auto-assigned into parentIdentityRefs; parents are designated explicitly.
 * Administration (the creator's owner scope: create, rename, designate or
 * correct parents, manage structure) is distinct from parenting (member
 * governance, PORCH-I-011 PRD 2's agent/profile narrowing), which begins at
 * designation, never at creation. The home module resolves these facts ONLY
 * through the injected server-wired callbacks (familyById,
 * familiesForMember); it never imports this file (identity/social/home
 * share zero models, and identity owns this one).
 */
export class FamilyService {
  /**
   * @param {import("@porchlight/shared").CollectionLike} families
   * @param {object} deps
   * @param {import("@porchlight/shared").CollectionLike} deps.identities
   *   The identity-plane rows every parent/member ref is validated against —
   *   a family is a relation between EXISTING identities, never a mint.
   * @param {import("@porchlight/shared").CollectionLike | null} [deps.audit]
   *   The family audit family (append-only designation history). Optional:
   *   absent on bare fixtures, never on a live hub. The service inserts only
   *   — nothing updates or removes a row (append-only by construction).
   * @param {() => string} [now]
   */
  constructor(families, { identities, audit = null }, now = defaultNow) {
    this.families = families;
    this.identities = identities;
    this.audit = audit;
    this.now = now;
  }

  /**
   * POST /families — any authorized creator administers the creation and
   * designates its parents EXPLICITLY. The creator is never auto-assigned as
   * a parent (PORCH-310): a member creating their own household may include
   * themselves in parentIdentityRefs, and that designation is a write, never
   * a birth assumption. Every named ref must resolve to an existing
   * identity. Members and parents stay disjoint: parents govern, members are
   * governed.
   */
  async create({ actorDid, name, parentIdentityRefs = [], memberIdentityRefs = [] } = {}) {
    const actor = await this.#identityOf(actorDid, "Sign in to create a family.");
    const parents = await this.#cleanRefs(
      parentIdentityRefs,
      "Every parent is a real identity — check the DIDs and try again.",
    );
    const members = await this.#cleanRefs(
      memberIdentityRefs,
      "Every family member is a real identity — check the DIDs and try again.",
    );
    const clean = cleanFamilyName(name);
    const overlap = members.filter((did) => parents.includes(did));
    if (overlap.length > 0) {
      return fail("E_FAMILY_ROLE_OVERLAP", "Parents govern this family and members are governed by them — keep the two lists apart.");
    }
    const family = {
      _id: `fam_${crypto.randomUUID()}`,
      name: clean,
      parentIdentityRefs: parents,
      memberIdentityRefs: members,
      createdBy: actor.did,
      createdAt: this.now(),
    };
    await this.families.insertOne(family);
    await this.#record(family, "family-create", actor.did, {
      name: clean,
      parentIdentityRefs: parents,
      memberIdentityRefs: members,
    });
    return { family: this.familyView(family) };
  }

  /** GET /families — the caller's families: the ones they govern, belong to, or administer. */
  async list({ actorDid } = {}) {
    const actor = await this.#identityOf(actorDid, "Sign in to see your families.");
    return { families: (await this.#familiesOfActor(actor.did)).map((family) => this.familyView(family)) };
  }

  /** POST /families/:familyId/members {did} — a designated parent adds a member. */
  async addMember({ actorDid, familyId, did } = {}) {
    return this.#mutate({ actorDid, familyId }, (family) => this.#extendList(family, did, "member"), "governance");
  }

  /** POST /families/:familyId/members/remove {did} — a designated parent removes a member. */
  async removeMember({ actorDid, familyId, did } = {}) {
    return this.#mutate({ actorDid, familyId }, async (family) => {
      if (!(family.memberIdentityRefs ?? []).includes(did)) {
        return fail("E_NOT_A_MEMBER", "That person isn't a member of this family.");
      }
      return {
        parentIdentityRefs: family.parentIdentityRefs,
        memberIdentityRefs: family.memberIdentityRefs.filter((row) => row !== did),
      };
    }, "governance");
  }

  /**
   * POST /families/:familyId/parents {did} — a designated parent or the
   * family's administrator designates another parent (governing authority
   * grows only by an explicit designation, never at creation). A promoted
   * member leaves the governed member list — one role per person per family.
   */
  async addParent({ actorDid, familyId, did } = {}) {
    return this.#mutate({ actorDid, familyId }, (family) => this.#extendList(family, did, "parent"), "administration", (actorDid) => async (before, after) => {
      await this.#record(after, "family-designate", actorDid, {
        did,
        subjectName: await this.#displayName(did),
        parents: after.parentIdentityRefs,
      });
    });
  }

  /** POST /families/:familyId/parents/remove {did} — a family keeps at least one designated parent. */
  async removeParent({ actorDid, familyId, did } = {}) {
    return this.#mutate({ actorDid, familyId }, async (family) => {
      if (!(family.parentIdentityRefs ?? []).includes(did)) {
        return fail("E_NOT_A_PARENT", "That person isn't a parent of this family.");
      }
      if (family.parentIdentityRefs.length === 1) {
        return fail("E_LAST_PARENT", "A family keeps at least one parent — designate another parent before stepping down.");
      }
      return {
        parentIdentityRefs: family.parentIdentityRefs.filter((row) => row !== did),
        memberIdentityRefs: family.memberIdentityRefs,
      };
    }, "administration", (actorDid) => async (before, after) => {
      await this.#record(after, "family-undesignate", actorDid, {
        did,
        subjectName: await this.#displayName(did),
        parents: after.parentIdentityRefs,
      });
    });
  }

  /**
   * POST /families/:familyId/rename {name} — an administration right of
   * record (create, rename, designate/correct parents, manage structure).
   * A designated parent or the family's administrator renames it; governed
   * members never do.
   */
  async rename({ actorDid, familyId, name } = {}) {
    return this.#mutate({ actorDid, familyId }, async (family) => {
      const clean = cleanFamilyName(name);
      if (clean === family.name) return { name: family.name };
      return { name: clean };
    }, "administration", (actorDid) => async (before, after) => {
      if (after.name === before.name) return;
      await this.#record(after, "family-rename", actorDid, {
        from: before.name,
        to: after.name,
      });
    });
  }

  /**
   * GET /families/:familyId/audit — the family's appended designation
   * history, newest first, with the acting role riding every row: a
   * designation act names whether the actor held the family as its
   * administrator or as one of its designated parents. Actor and subject
   * render resolved names — never a DID. Readable by the family's
   * designated parents and its administrator; every other caller refused.
   */
  async designationAudit({ actorDid, familyId } = {}) {
    const actor = await this.#identityOf(actorDid, "Sign in to see a family's history.");
    const family = familyId ? await this.families.findOne({ _id: familyId }) : null;
    if (!family) return fail("E_FAMILY_NOT_FOUND", "That family isn't registered on this hub anymore.");
    if (!this.#isAdmin(actor.did, family) && !this.#isParent(actor.did, family)) {
      return fail("E_FORBIDDEN", "Only this family's administrator or its designated parents read its history.");
    }
    const rows = await (this.audit?.find({ familyId: String(family._id) }) ?? []);
    const events = (Array.isArray(rows) ? rows : [])
      .sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(b._id).localeCompare(String(a._id)))
      .map((row) => ({
        _id: row._id,
        familyId: row.familyId,
        action: row.action,
        at: row.at,
        actorDid: row.actorDid,
        actorRole: row.actorRole,
        actorName: row.actorName ?? null,
        subjectDid: row.detail?.did ?? null,
        subjectName: row.detail?.subjectName ?? null,
        detail: {
          name: row.detail?.name ?? null,
          from: row.detail?.from ?? null,
          to: row.detail?.to ?? null,
          parentIdentityRefs: row.detail?.parents ?? undefined,
        },
      }));
    return { events };
  }

  // ---- The cross-module fact resolution surfaces (server-wired callbacks) ----

  /** One family by id, or null (the home module's familyRef resolve). */
  async familyById(familyId) {
    if (typeof familyId !== "string" || !familyId) return null;
    return this.families.findOne({ _id: familyId });
  }

  /** The families where the DID is a governed member (the family-grant resolve). */
  async familiesForMember(did) {
    if (typeof did !== "string" || !did) return [];
    const rows = await this.families.find({});
    return rows.filter((family) => (family.memberIdentityRefs ?? []).includes(did));
  }

  /**
   * The families where the DID governs, belongs, or administers (PORCH-196:
   * the household standing-context resolve beside the PORCH-184 identity
   * line): the actor's own households by role — designated parent, governed
   * member, or the administering creator (who may be none of the former,
   * PORCH-310). Full view rows. Resolves exactly the actor's own world per
   * turn, never another household's roster — and never cached.
   */
  async familiesForActor(did) {
    if (typeof did !== "string" || !did) return [];
    return (await this.#familiesOfActor(did)).map((family) => this.familyView(family));
  }

  // ---- internals ----

  async #familiesOfActor(did) {
    const rows = await this.families.find({});
    return rows.filter((family) =>
      this.#isParent(did, family)
      || this.#isMember(did, family)
      || this.#isAdmin(did, family));
  }

  /** The actor holds the family as one of its designated parents. */
  #isParent(did, family) {
    return (family.parentIdentityRefs ?? []).includes(did);
  }

  /** The actor holds the family as one of its governed members. */
  #isMember(did, family) {
    return (family.memberIdentityRefs ?? []).includes(did);
  }

  /** The actor holds the family as its administrator (the creator of record). */
  #isAdmin(did, family) {
    return family.createdBy === did;
  }

  async #mutate({ actorDid, familyId }, mutate, scope = "governance", afterAudit = null) {
    const actor = await this.#identityOf(actorDid, "Sign in to manage your families.");
    const family = familyId ? await this.families.findOne({ _id: familyId }) : null;
    if (!family) return fail("E_FAMILY_NOT_FOUND", "That family isn't registered on this hub anymore.");
    const parent = this.#isParent(actor.did, family);
    const admin = this.#isAdmin(actor.did, family);
    // A memory-store findOne hands back the LIVE row, so updateOne below
    // mutates it in place: snapshot the pre-mutation state, or the audit
    // trail would read the post-write world as "before".
    const before = {
      ...family,
      parentIdentityRefs: [...(family.parentIdentityRefs ?? [])],
      memberIdentityRefs: [...(family.memberIdentityRefs ?? [])],
    };
    // The administration/parenting seam (PORCH-310): membership governance
    // is the designated parents' authority alone; family structure — parent
    // designation and the name — the administrator or a designated parent
    // manages. An administrator never governs members.
    if (scope === "governance" && !parent) {
      return fail("E_FORBIDDEN", "Only this family's designated parents govern its membership.");
    }
    if (scope === "administration" && !parent && !admin) {
      return fail("E_FORBIDDEN", "Only this family's administrator or its designated parents manage the family's structure.");
    }
    const next = await mutate(family); // an updated ref list, or a typed plain-language refusal
    await this.families.updateOne({ _id: family._id }, { $set: next });
    if (afterAudit) await afterAudit(actor.did)(before, { ...family, ...next });
    return { family: this.familyView({ ...family, ...next }) };
  }

  /**
   * Add a DID to the parents or members (role-validated, deduped,
   * identity-checked): a promoted member leaves the governed list.
   */
  async #extendList(family, did, role) {
    const clean = typeof did === "string" ? did.trim() : "";
    if (!clean) return fail("E_VALIDATION", "Name the person by their Porchlight identity (DID).");
    await this.#identityOf(clean, "Every parent and member is an existing Porchlight identity — check that DID and try again.");
    const parents = family.parentIdentityRefs ?? [];
    const members = family.memberIdentityRefs ?? [];
    if (role === "parent") {
      if (parents.includes(clean)) {
        return fail("E_ALREADY_IN_ROLE", "That person is already a parent of this family.");
      }
      return { parentIdentityRefs: [...parents, clean], memberIdentityRefs: members.filter((row) => row !== clean) };
    }
    if (members.includes(clean)) {
      return fail("E_ALREADY_IN_ROLE", "That person is already an official member of this family.");
    }
    if (parents.includes(clean)) {
      return fail("E_ALREADY_IN_ROLE", "That person governs this family — parents aren't governed members of it.");
    }
    return { parentIdentityRefs: parents, memberIdentityRefs: [...members, clean] };
  }

  async #cleanRefs(refs, message) {
    const wanted = [...new Set((Array.isArray(refs) ? refs : [])
      .map((did) => (typeof did === "string" ? did.trim() : ""))
      .filter(Boolean))];
    for (const did of wanted) {
      await this.#identityOf(did, message);
    }
    return wanted;
  }

  async #identityOf(did, message) {
    if (typeof did !== "string" || !did.trim()) return fail("E_IDENTITY_REQUIRED", message);
    const row = await this.identities.findOne({ did: did.trim() });
    if (!row) return fail("E_IDENTITY_NOT_FOUND", message);
    return row;
  }

  /** Resolved family-facing name for a DID — the audit rows never render a raw DID. */
  async #displayName(did) {
    if (typeof did !== "string" || !did.trim()) return null;
    const row = await this.identities.findOne({ did: did.trim() });
    return row?.displayName ?? null;
  }

  /**
   * One append-only audit row per family-structure mutation. The actorRole
   * rides every row so every rendered surface reads the administration /
   * parenting distinction: the creator acting without a designated parent
   * role is the family's administrator, never a parent.
   */
  async #record(family, action, actorDid, detail) {
    if (!this.audit) return;
    await this.audit.insertOne({
      _id: `faudit_${crypto.randomUUID()}`,
      familyId: family._id,
      action,
      actorDid,
      actorName: await this.#displayName(actorDid),
      actorRole: this.#isAdmin(actorDid, family) && !this.#isParent(actorDid, family) ? "administrator" : "parent",
      detail,
      at: this.now(),
    });
  }

  familyView(family) {
    return {
      _id: family._id,
      name: family.name,
      parentIdentityRefs: family.parentIdentityRefs ?? [],
      memberIdentityRefs: family.memberIdentityRefs ?? [],
      createdBy: family.createdBy,
      createdAt: family.createdAt,
    };
  }
}

function cleanFamilyName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) return fail("E_NAME_REQUIRED", "Give this family a name — any household label works.");
  if (name.length > 120) return fail("E_NAME_TOO_LONG", "That name is too long — 120 characters or fewer, please.");
  return name;
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function defaultNow() {
  return new Date().toISOString();
}

export default FamilyService;
