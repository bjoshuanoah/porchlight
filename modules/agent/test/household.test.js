// PORCH-196: the household + identity standing context at the
// turn-composition seam. The member's household world — the households and
// roles the records resolve, the stated relationships beside them, and the
// homes the member's access records reach — composes as per-turn context
// notes beside the PORCH-184 identity line: fresh EVERY turn (a revoked
// grant or a changed membership drops out of the next turn), names and
// roles only (no DIDs, no opaque identifiers), nothing invented for a
// member with no households, and the delegation seam byte-identical with
// and without the block (awareness is not permission).

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub, assertDenied } from "./helpers/fixture.js";

const KID = "did:porch:kid";
const DAD = "did:porch:dad";
const MOM = "did:porch:mom";
const SIS = "did:porch:sis";
const ADMIN = "did:porch:admin";

/** A streaming stub provider recording the loop's request contexts. */
function recordingProviders() {
	const calls = [];
	return {
		calls,
		providers: {
			"local-server": {
				name: "stub-local",
				providerClass: "local-server",
				complete: async (call) => {
					calls.push(call);
					return { text: "Household awareness answering", modelId: call?.modelId };
				},
			},
		},
	};
}

/** The household world of record used across the scenarios. */
function noahFamily({ parents = [DAD], members = [KID] } = {}) {
	return { _id: "fam_noah", name: "Noah", parentIdentityRefs: [...parents], memberIdentityRefs: [...members] };
}

const HOMES = [
	{ homeId: "home_maple", name: "Maple House", accessClass: "owner-membership", role: "owner", scopes: null },
	{ homeId: "home_beach", name: "Beach Cottage", accessClass: "individual-grant", role: null, scopes: ["home:home_beach:list"] },
];

const allNames = async (dids) =>
	dids.map((did) => ({
		did,
		displayName: { [KID]: "April", [DAD]: "Brian", [MOM]: "Priya", [SIS]: "Sunny" }[did] ?? null,
	}));

function makeHouseholdHub({ families = [noahFamily()], homes = HOMES, homesByDid = null, memberNames = allNames, homesFail = false, familiesFail = false } = {}) {
	const { calls, providers } = recordingProviders();
	const state = { families: [...families], homes };
	// The household resolver of record reads the LIVE family state per call:
	// a mutation between turns (a membership removed) composes fresh — the
	// per-turn freshness the block carries is the fixture seam's contract.
	const reach = homesByDid ?? (() => homes ?? []);
	const { mod } = makeAgentHub({
		admins: [ADMIN],
		families: state.families,
		familiesForActor: async (did) => {
			if (familiesFail) throw new Error("family seam down");
			return state.families
				.filter((f) => f.parentIdentityRefs.includes(did) || f.memberIdentityRefs.includes(did) || f.createdBy === did)
				.map((f) => ({ ...f, parentIdentityRefs: [...f.parentIdentityRefs], memberIdentityRefs: [...f.memberIdentityRefs] }));
		},
		memberBackend: new MapBackend(),
		memberNames,
		inferenceProviders: providers,
		homeSurface: {
			homes: async ({ did } = {}) => {
				if (homesFail) throw new Error("home seam down");
				return reach(did).map((block) => ({ ...block }));
			},
			status: async () => { throw new Error("unwired in this test"); },
			listDevices: async () => { throw new Error("unwired in this test"); },
			sendCommand: async () => { throw new Error("unwired in this test"); },
			runScene: async () => { throw new Error("unwired in this test"); },
			reviewEvents: async () => { throw new Error("unwired in this test"); },
		},
	});
	const ready = (async () => {
		const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
		await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
	})();
	return { mod, calls, state, ready };
}

const systemOf = (call) => call?.messages?.find((message) => message.role === "system")?.content ?? "";

test("household block: a member's households, roles, stated relationships, and reachable homes ride the turn's standing context (ac-1)", async () => {
	const { mod, calls, ready } = makeHouseholdHub();
	await ready;
	await mod.memberAgentService.create({ actorDid: KID, name: "April's Agent" });
	await mod.conversationService.send({ did: KID, text: "hi there" });

	const system = systemOf(calls.at(-1));
	// The household line, beside the identity line (PORCH-184's own note).
	assert.match(system, /Noah household — you are a governed member of this household/, "the member's role in the household rides the block");
	assert.match(system, /its designated parents: Brian/, "the stated relationship of record (the household's designated parents ride beside the member)");
	// The homes line: names and access classes, never scope strings.
	assert.match(system, /The homes you can reach right now: Maple House \(the home's owner\), Beach Cottage \(an individual visit grant\)/, "the homes the member's access records resolve, in family words");
	assert.doesNotMatch(system, /home:home_beach/, "no scope string ever rides the standing context");
	// Beside, not instead: the identity line still rides the same turn.
	assert.match(system, /your name is “April's Agent”/);
});

test("household block: composed fresh every turn — a revoked grant or changed membership drops out the next turn (ac-1)", async () => {
	const { mod, calls, state, ready } = makeHouseholdHub();
	await ready;
	await mod.memberAgentService.create({ actorDid: KID, name: "April's Agent" });
	await mod.conversationService.send({ did: KID, text: "turn one" });
	assert.match(systemOf(calls.at(-1)), /Noah household/, "the household rides the first turn");

	// The record of record changes between turns (a membership removed).
	state.families.splice(0, state.families.length);
	await mod.conversationService.send({ did: KID, text: "turn two" });
	assert.doesNotMatch(systemOf(calls.at(-1)), /Noah household/, "the changed record drops out of the composition the next turn — never cached");
});

test("household block: awareness without telling — the daughter's agent is told who the household's parents of record are, from the records alone (ac-2)", async () => {
	const { mod, calls, ready } = makeHouseholdHub({ families: [noahFamily({ parents: [DAD], members: [KID] })] });
	await ready;
	await mod.memberAgentService.create({ actorDid: KID, name: "April's Agent" });
	// The composed context carries the household answer BEFORE any exchange
	// about the family: no conversation history taught the agent anything.
	assert.equal((await mod.conversationService.memberEntity(KID).memory.all()).length, 0, "no history exists to teach the agent the family from");
	await mod.conversationService.send({ did: KID, text: "hello" });
	const system = systemOf(calls.at(-1));
	assert.match(system, /Noah household — you are a governed member of this household; its designated parents: Brian\./, "the records' own relationship rides the first turn's context");
});

test("household block: a member with no household membership or reachable home composes no block — nothing invented (ac-3)", async () => {
	const { mod, calls, ready } = makeHouseholdHub({ families: [], homes: [] });
	await ready;
	await mod.memberAgentService.create({ actorDid: KID, name: "April's Agent" });
	const result = await mod.conversationService.send({ did: KID, text: "hello" });
	const system = systemOf(calls.at(-1));
	assert.doesNotMatch(system, /Noah household/, "no household context is invented for a bare member");
	assert.doesNotMatch(system, /homes you can reach/, "no reach is invented");
	// The turn still settled honestly — the identity line still rides.
	assert.equal(typeof result.user.id, "string");
	assert.match(system, /your name is “April's Agent”/);
});

test("household block: names only, never DIDs — an unresolvable member name is omitted, never rendered by did (ac-4)", async () => {
	const { mod, calls, ready } = makeHouseholdHub();
	await ready;
	await mod.memberAgentService.create({ actorDid: KID, name: "April's Agent" });
	await mod.conversationService.send({ did: KID, text: "hello" });
	const system = systemOf(calls.at(-1));
	assert.doesNotMatch(system, /did:porch:/, "no DID renders anywhere in the composed block");
	assert.match(system, /Noah household/, "the roles of record still ride");
	const noNameHub = makeHouseholdHub({ memberNames: async () => ([]) });
	await noNameHub.ready;
	await noNameHub.mod.memberAgentService.create({ actorDid: KID, name: "April's Agent" });
	await noNameHub.mod.conversationService.send({ did: KID, text: "hello" });
	const noNameSystem = systemOf(noNameHub.calls.at(-1));
	assert.doesNotMatch(noNameSystem, /did:porch:/, "an unresolvable roster is omitted, never rendered by did");
	assert.doesNotMatch(noNameSystem, /Brian/, "no name is invented when the resolver is absent");
});

test("household block: unreachable family seam never errors a turn — the block stays honest, the rest composes (ac-3 graceful)", async () => {
	// No home surface wired: the homes line simply stays absent (the homes
	// read rides the same seam the loop's tool declaration already resolves;
	// the block's own grace is about ITS resolvers — a failing family resolve
	// never errors the turn).
	const { mod, calls, ready } = makeHouseholdHub({ homes: [], familiesFail: true, homesByDid: () => [] });
	await ready;
	await mod.memberAgentService.create({ actorDid: KID, name: "April's Agent" });
	const result = await mod.conversationService.send({ did: KID, text: "hello" });
	const system = systemOf(calls.at(-1));
	assert.doesNotMatch(system, /Noah household/, "an unreachable family seam contributes no lines");
	assert.doesNotMatch(system, /homes you can reach/, "an unreachable home seam contributes no lines");
	assert.match(system, /your name is “April's Agent”/, "the identity line still rides");
	assert.equal(typeof result.user.id, "string");
});

test("household block: the administration/parenting seam — a creator who designated no parent renders as administrator, never as parent (PORCH-310 ac-3)", async () => {
	const { mod, calls, ready } = makeHouseholdHub({
		families: [{ _id: "fam_noah", name: "Noah", parentIdentityRefs: [MOM], memberIdentityRefs: [KID, SIS], createdBy: DAD }],
	});
	await ready;
	await mod.memberAgentService.create({ actorDid: DAD, name: "The Family Agent" });
	await mod.conversationService.send({ did: DAD, text: "hello" });
	const system = systemOf(calls.at(-1));
	assert.match(system, /you administer this household as its creator \(you are not a parent of it\)/, "the creator-administrator role of record rides");
	assert.match(system, /its designated parents: Priya/, "the designated parents — the sole governing authority — ride by name");
	assert.match(system, /its members: April, Sunny/, "the household's members ride by name");
	assert.doesNotMatch(system, /did:porch:dad/, "the actor's own DID never rides");
	assert.doesNotMatch(system, /governing parent of record/, "the shipped creator-as-parent wording is gone");
});

test("household block: a designated parent composes their governing words beside the governed members (ac-3)", async () => {
	const { mod, calls, ready } = makeHouseholdHub({
		families: [{ _id: "fam_noah", name: "Noah", parentIdentityRefs: [DAD, MOM], memberIdentityRefs: [KID, SIS], createdBy: MOM }],
	});
	await ready;
	await mod.memberAgentService.create({ actorDid: DAD, name: "The Family Agent" });
	await mod.conversationService.send({ did: DAD, text: "hello" });
	const system = systemOf(calls.at(-1));
	assert.match(system, /Noah household — you are a designated parent of this household/, "the designated parents' authority rides designation, never creation");
	assert.match(system, /its designated parents: Priya/, "the co-parent rides by name");
	assert.match(system, /its members: April, Sunny/, "the household's members ride by name");
	assert.doesNotMatch(system, /did:porch:dad/, "the actor's own DID never rides");
});

test("household block: awareness without permission — the delegation seam is byte-identical with and without the household world (ac-3)", async () => {
	const { mod, ready } = makeHouseholdHub({
		homesByDid: (did) => (did === KID ? HOMES : []),
	});
	await ready;
	// The authority resolver returns EXACTLY what the home records resolve —
	// the household block composes names from the same world it never widens.
	const authority = await mod.delegationService.authorityFor(KID);
	assert.deepEqual(authority, { memberId: KID, scopes: ["home:home_maple:owner-membership", "home:home_beach:individual-grant"] }, "the scopes the home records resolve — exactly, never widened by the standing block");
	// A beyond-reach did resolves nothing: no cross-household roster ride.
	const stranger = await mod.delegationService.authorityFor("did:porch:stranger");
	assert.deepEqual(stranger, { memberId: "did:porch:stranger", scopes: [] });
	// The standingBlock composes the same world's names only — side by side
	// with authority, never merged with it.
	const block = await mod.householdContextService.standingBlock(KID);
	assert.deepEqual(block.filter((line) => line.includes("home:")), [], "no authority string enters the composed block");
});

test("household block: the block rides the member send seam of record; a nameless member still refuses plainly", async () => {
	const { mod, calls, ready } = makeHouseholdHub({ homesByDid: (did) => (did === KID ? HOMES : []) });
	await ready;
	await assertDenied(
		await mod.conversationService.send({ did: "did:porch:nobody", text: "hi" }).catch((error) => error),
		"E_AGENT_REQUIRED",
		"Name your agent first",
	);
	await mod.memberAgentService.create({ actorDid: KID, name: "April's Agent" });
	await mod.conversationService.send({ did: KID, text: "hello" });
	assert.match(systemOf(calls.at(-1)), /Noah household/, "the standing block rides the normal send seam");
});
