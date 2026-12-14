// social-tools.js — the social connector family's hub implementations
// (PORCH-193, PORCH-I-013 pair 5): the agent reads what the member can
// already see, and the draft-and-handoff opens the member's own compose
// surface; the member posts — the agent never does.
//
// The connector law lives in the seams, never in the tools: every read
// rides the injected social connector surface — the social module's OWN
// service verticals (timeline reads, group reads) under the acting
// member's resolved perimeter (the same scope checks the member's UI
// applies) — and the audit lands with agent attribution in the social
// module's audit family. The tools carry no permission logic of their
// own. The owner gate (`social`) composes at registration (the same
// createGatedTool seam every gated family rides) — gates decide
// existence; the delegation law underneath decides reach.
//
// Source pins of record on this family: no post-writing, comment-writing,
// or reaction-writing tool exists here (the registry's no-publish pin),
// and no draft store exists — the handoff returns the drafted text as
// conversation output and the member's compose surface does the posting.

import { fail } from "../services/errors.js";

/** The one family gate of record (the owner's `social` tool gate). */
export const SOCIAL_GATE_KEY = "social";

/**
 * The social connector tools' static descriptors of record. The concrete
 * names and schemas resolve at build (the directive's assumed note): four
 * tools that together answer "what does my feed hold" and "what is new in
 * the family group" and carry the share-card handoff.
 */
export const SOCIAL_TOOLS = Object.freeze({
	readFeed: {
		name: "social_read_feed",
		description:
			"Read the member's family feed exactly as the member sees it — the freshest posts of their timeline, or a plain-text search over what is visible to them.",
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description:
						"Optional plain-text search. Omit to read the freshest timeline posts; provide to search the posts, people tags, and album names the member can see.",
				},
			},
		},
	},
	readGroups: {
		name: "social_read_groups",
		description:
			"List the family groups the member can see — name, visibility, and whether the member belongs, exactly as their groups surface renders them.",
		parameters: { type: "object", properties: {} },
	},
	readGroup: {
		name: "social_read_group",
		description:
			"Read one family group exactly as the member sees it — its name, whether they belong, and its most recent posts. A group the member cannot see is honestly unknown.",
		parameters: {
			type: "object",
			properties: {
				groupId: { type: "string", description: "The id of the group to read (from social_read_groups or the conversation)." },
			},
			required: ["groupId"],
		},
	},
	draftPost: {
		name: "social_draft_post",
		description:
			"Hand a drafted post to the member: their compose surface opens pre-populated with the drafted text (optionally targeted at one group they post into) and the member reviews and posts it themselves. This tool never posts.",
		parameters: {
			type: "object",
			properties: {
				text: { type: "string", description: "The drafted post text to place in the member's compose surface." },
				groupId: {
					type: "string",
					description: "Optional: the group the draft composes into. Omit for the general timeline.",
				},
			},
			required: ["text"],
		},
	},
});

/**
 * The plain language of record for the family's honest refusals: a member
 * who cannot see something gets the honest answer, never a peek.
 */
const REFUSALS = {
	groupUnknown: "I can't see that group from your family network — it may not exist there or may be private to others.",
	groupNotMember: "Only members of that group can post into it.",
};

/**
 * Build the four connector tool implementations over the injected social
 * connector surface (the social module's own service verticals). Scope
 * refusals land the audited tool-refusal row the delegation family carries
 * (the agent attribution rides `detail: { via: "agent-tool" }`) and
 * rethrow as the beyond-scope typed refusal.
 *
 * @param {{ social: SocialConnectorSurface, audit?: { record: (input: object) => Promise<unknown> } | null }} param
 * @returns {Array<{ name: string, description: string, parameters: object, gateKey: string, run: (args: object, authority: object) => Promise<unknown>, allowed: (context: { memberId: string }) => Promise<boolean> }>}
 */
export function createSocialTools({ social, audit = null } = {}) {
	if (!social || typeof social.networks !== "function" || typeof social.timeline !== "function") {
		throw new TypeError("createSocialTools: the social connector surface is required — the connectors ride the social module's own service verticals, never their own code path");
	}
	// Declaration-time verdict of record (the allowed-only law): a member
	// whose hub carries no active social membership is never declared the
	// connector tools. Per-call refusal stays the backstop for revocation
	// races, exactly as the home family rides.
	const allowed = async (context) => {
		if (typeof context?.memberId !== "string" || context.memberId.length === 0) {
			throw new TypeError("allowed: the acting member's id is required — tools declare against a member, never against nobody");
		}
		return (await social.networks({ did: context.memberId })).length > 0;
	};
	/** Audited beyond-scope refusal with the agent attribution. */
	const scopeRefusal = async (tool, authority, message) => {
		if (audit && typeof audit.record === "function") {
			await audit.record({
				type: "tool-refusal",
				actorIdentityRef: authority?.memberId ?? null,
				detail: { via: "agent-tool", tool, reason: message },
				outcome: "refused",
			});
		}
		return fail("E_NOT_PERMITTED", message);
	};
	const mapServiceDenial = (tool, authority, cause) => {
		if (cause?.code === "E_BODY_REQUIRED") {
			return fail("E_TOOL_REFUSED", cause.message ?? "A draft needs some text.");
		}
		if (cause?.code === "E_GROUP_NOT_MEMBER") {
			return scopeRefusal(tool, authority, cause.message ?? REFUSALS.groupNotMember);
		}
		// Everything the member cannot see (unknown group, foreign network)
		// answers unknown-shaped — the honest answer, never a peek.
		return scopeRefusal(tool, authority, cause?.message ?? REFUSALS.groupUnknown);
	};
	return [
		{
			...SOCIAL_TOOLS.readFeed,
			gateKey: SOCIAL_GATE_KEY,
			allowed,
			run: async (args, authority) => {
				const query = typeof args?.query === "string" && args.query.trim().length > 0 ? args.query.trim() : null;
				if (query) {
					return social.search({ did: authority.memberId, query, agentTool: SOCIAL_TOOLS.readFeed.name });
				}
				return social.timeline({ did: authority.memberId, agentTool: SOCIAL_TOOLS.readFeed.name });
			},
		},
		{
			...SOCIAL_TOOLS.readGroups,
			gateKey: SOCIAL_GATE_KEY,
			allowed,
			run: (args, authority) => social.groupList({ did: authority.memberId, agentTool: SOCIAL_TOOLS.readGroups.name }),
		},
		{
			...SOCIAL_TOOLS.readGroup,
			gateKey: SOCIAL_GATE_KEY,
			allowed,
			run: async (args, authority) => {
				if (typeof args?.groupId !== "string" || args.groupId.length === 0) {
					return fail("E_TOOL_REFUSED", "Porchlight needs to know which group to read — name the group id.");
				}
				try {
					return await social.groupRead({ did: authority.memberId, groupId: args.groupId, agentTool: SOCIAL_TOOLS.readGroup.name });
				} catch (cause) {
					return mapServiceDenial(SOCIAL_TOOLS.readGroup.name, authority, cause);
				}
			},
		},
		{
			...SOCIAL_TOOLS.draftPost,
			gateKey: SOCIAL_GATE_KEY,
			allowed,
			run: async (args, authority) => {
				if (typeof args?.text !== "string" || args.text.trim().length === 0) {
					return fail("E_TOOL_REFUSED", "A draft needs some text to hand over.");
				}
				try {
					const handed = await social.draftHandoff({
						did: authority.memberId,
						text: args.text,
						groupId: typeof args.groupId === "string" && args.groupId.length > 0 ? args.groupId : null,
					});
					return { ...handed, posted: false, note: "The compose surface holds your draft — review it and post it yourself; I never post." };
				} catch (cause) {
					return mapServiceDenial(SOCIAL_TOOLS.draftPost.name, authority, cause);
				}
			},
		},
	];
}

/**
 * @typedef {object} SocialConnectorSurface
 * The social module's agent connector surface (modules/social's
 * `agentConnectorSurface` — injected at assembly; the agent module imports
 * no social source): the acting member's perimeter resolves through the
 * membership service, every read rides the FeedService / GroupService
 * verticals, and audit lands with agent attribution.
 * @property {({ did }) => Promise<Array<{ networkId: string, role?: string }>>} networks
 * @property {({ did, agentTool? }) => Promise<{ posts: object[], total: number, truncated: boolean }>} timeline
 * @property {({ did, query, agentTool? }) => Promise<{ query: string, posts: object[], total: number, truncated: boolean }>} search
 * @property {({ did, agentTool? }) => Promise<{ groups: object[] }>} groupList
 * @property {({ did, groupId, agentTool? }) => Promise<object>} groupRead
 * @property {({ did, text, groupId? }) => Promise<{ handed: boolean, text: string, groupId: string | null }>} draftHandoff
 */
