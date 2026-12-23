/**
 * The household standing-context resolver of record (PORCH-196, pair 3 —
 * Brian, Dec 13, 2026: "the agent should be aware of the households and
 * roles the member holds"). The member's household world composes as
 * per-turn context notes at the turn-composition seam, exactly beside the
 * PORCH-184 identity line: the households the member belongs to (as family
 * creator, governed member, or home access grant), the member's role in
 * each, and the stated relationships the records carry — the family's
 * creators are the household's parents of record, its members the governed
 * members — resolved fresh EVERY call from the hub's own records (a revoked
 * grant, a removed membership, or a renamed family drops out of the block
 * the next turn), never a cached read, never a parallel store.
 *
 * Awareness is not permission: this service composes names and roles only,
 * resolves exactly the acting member's own world (their own households,
 * never another household's roster), and never touches the delegation
 * seam — the authority resolver byte-identical with and without the block.
 *
 * Names only (the never-ask-for-DID law): DIDs never render in the block —
 * a member whose identity has no resolvable display name is omitted from
 * the name lists, never rendered by DID. A resolver that fails or is
 * absent never errors a turn: that source is simply absent from the block
 * (the identity line's graceful pattern), and a member with no resolvable
 * household world composes no block at all — nothing invented (never a
 * guessed relationship).
 *
 * Every dependency is injected through the cross-module callback boundary:
 *  - familiesForActor(did) → the families where the did governs or belongs
 *    (the identity module's family records, familyView rows).
 *  - memberNames(dids) → [{ did, displayName }] — user info of record,
 *    the identity line's own resolver.
 *  - homesReach(did) → the home access blocks { name, accessClass, role,
 *    scopes } the home module's one homes read of record resolves (the
 *    same read the Home surface and the agent's homes tool ride; no audit
 *    rows: a standing-context resolve is not a served read).
 */
export class HouseholdContextService {
	/**
	 * @param {object} deps
	 * @param {((did: string) => Promise<Array<{ _id: string, name: string, parentIdentityRefs?: string[], memberIdentityRefs?: string[] }>>) | null} deps.familiesForActor
	 *   The identity-plane family facts: the actor's own families, by role.
	 * @param {((dids: string[]) => Promise<Array<{ did: string, displayName: string | null }>>)} [deps.memberNames]
	 *   The identity-plane member-name resolver (user info of record).
	 * @param {((did: string) => Promise<Array<{ name: string, accessClass: string, role?: string | null, scopes?: string[] | null }>>) | null} deps.homesReach
	 *   The home module's one homes read of record (session-free actor seam).
	 */
	constructor({ familiesForActor = null, memberNames = null, homesReach = null } = {}) {
		this.#familiesForActor = typeof familiesForActor === "function" ? familiesForActor : null;
		this.#memberNames = typeof memberNames === "function" ? memberNames : null;
		this.#homesReach = typeof homesReach === "function" ? homesReach : null;
	}

	#familiesForActor;
	#memberNames;
	#homesReach;

	/**
	 * The household/role block of record for one member, composed fresh —
	 * family language only, names and roles beside no identifier of record
	 * beyond them. Returns lines (none when no record resolves anything).
	 * @param {string} did The acting member.
	 * @returns {Promise<string[]>} the per-turn standing-context lines
	 */
	async standingBlock(did) {
		if (typeof did !== "string" || !did.trim()) return [];
		const [families, homes] = await Promise.all([
			this.#resolveFamilies(did),
			this.#resolveHomes(did),
		]);
		return [...families, ...homes].filter((line) => typeof line === "string" && line.trim().length > 0);
	}

	/** The member's households and roles, with the stated relationships of record. */
	async #resolveFamilies(did) {
		if (!this.#familiesForActor) return [];
		let rows;
		try {
			rows = await this.#familiesForActor(did);
		} catch {
			// An unreachable family seam never errors a turn — the block
			// simply carries no household lines (nothing invented instead).
			return [];
		}
		if (!Array.isArray(rows)) return [];
		const lines = [];
		for (const family of rows) {
			if (!family || typeof family.name !== "string" || !family.name.trim()) continue;
			// The administration/parenting seam (PORCH-310): the creator is the
			// family's administrator of record, a designated parent only by
			// explicit designation — never by creation.
			const parentRefs = (family.parentIdentityRefs ?? []).filter((ref) => ref !== did);
			const memberRefs = (family.memberIdentityRefs ?? []).filter((ref) => ref !== did);
			const creatorRef = typeof family.createdBy === "string" && family.createdBy.trim() ? family.createdBy : null;
			const isCreator = creatorRef === did;
			const isParent = (family.parentIdentityRefs ?? []).includes(did);
			const isMember = (family.memberIdentityRefs ?? []).includes(did);
			if (!isCreator && !isMember && !isParent) continue;
			const [parents, members, admin] = [
				await this.#namesOf(parentRefs),
				await this.#namesOf(memberRefs),
				creatorRef && creatorRef !== did && !(family.parentIdentityRefs ?? []).includes(creatorRef)
					? (await this.#namesOf([creatorRef]))[0] ?? null
					: null,
			];
			const parts = [];
			if (isParent) parts.push("you are a designated parent of this household");
			else if (isCreator) parts.push("you administer this household as its creator (you are not a parent of it)");
			else parts.push("you are a governed member of this household");
			if (parents.length > 0) parts.push(`its designated parents: ${parents.join(", ")}`);
			if (admin) parts.push(`its administrator: ${admin}`);
			if (members.length > 0) parts.push(`its members: ${members.join(", ")}`);
			lines.push(`${family.name.trim()} household — ${parts.join("; ")}.`);
		}
		return lines;
	}

	/** The homes the member's access records resolve — names and access classes only. */
	async #resolveHomes(did) {
		if (!this.#homesReach) return [];
		let blocks;
		try {
			blocks = await this.#homesReach(did);
		} catch {
			// An unreachable home seam never errors a turn — the homes line
			// simply stays absent; capability questions still answer from the
			// live tool verdicts (the honest-capability law of the turn).
			return [];
		}
		if (!Array.isArray(blocks)) return [];
		const described = blocks
			.filter((block) => block && typeof block.name === "string" && block.name.trim())
			.map((block) => `${block.name.trim()} (${accessWording(block)})`);
		if (described.length === 0) return [];
		return [
			`${described.length === 1 ? "The one home" : "The homes"} you can reach right now: ${described.join(", ")}.`,
		];
	}

	/** Display names for DIDs — a did with no resolvable name is omitted, never rendered by did. */
	async #namesOf(refs) {
		if (refs.length === 0) return [];
		if (!this.#memberNames) return [];
		let rows;
		try {
			rows = await this.#memberNames(refs);
		} catch {
			return [];
		}
		const named = new Map((Array.isArray(rows) ? rows : []).map((row) => [row?.did, row?.displayName]));
		const out = [];
		for (const ref of refs) {
			const name = named.get(ref);
			if (typeof name === "string" && name.trim()) out.push(name.trim());
		}
		return out;
	}
}

/**
 * The family-language access wording of one home access block: the
 * membership role of record, or the grant's class — never a scope string,
 * never an identifier.
 */
function accessWording(block) {
	if (block.role === "owner") return "the home's owner";
	if (block.role === "member") return "a member";
	if (block.accessClass === "individual-grant") return "an individual visit grant";
	if (block.accessClass === "family-grant") return "a family visit grant";
	if (block.accessClass === "owner-membership") return "a household membership";
	return "a visit grant";
}

export default HouseholdContextService;
