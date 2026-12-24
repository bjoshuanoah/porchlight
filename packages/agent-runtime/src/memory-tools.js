// memory-tools.js — the memory tool family of record (PORCH-178).
//
// The named enumeration the loop declares to the model with real
// parameter schemas (the contract the wire projection renders verbatim):
//
//   get_topic_messages    full topic lookup by ID
//   search_session_messages  substring search across the session's topics
//   get_session_messages  full session recall grouped by topic
//   search_conversations  substring search across EVERY conversation — the
//                         member's whole own store, each match carrying its
//                         conversation and topic identity (PORCH-315)
//   manage_topic_memory   tri-state curation — promote/demote automatic,
//                         deprecate REQUIRES member confirmation (the
//                         ask-first rule), manual-set guards protected,
//                         un-deprecation member-only (no agent path)
//   notes                 topic-scoped working context: set/read/update
//   important_info        durable key-value facts the member manages from
//                         their agent's settings (the same one store)
//
// These are the agent's own stream operations: the loop executes them
// through the engine, never through the tool registry, the delegation
// checks, or any audit machinery.

const MEMORY_SCHEMA_READONLY = "object", MEMORY_SCHEMA_ADDITIONAL = false;

/** The memory tool names of record — the loop dispatches these to the engine, never to the registry. */
export const MEMORY_TOOL_NAMES = Object.freeze([
	"get_topic_messages",
	"search_session_messages",
	"get_session_messages",
	"search_conversations",
	"manage_topic_memory",
	"notes",
	"important_info",
]);

/** The family descriptors of record — schemas registered in the loop. */
export const MEMORY_TOOLS = Object.freeze({
	get_topic_messages: Object.freeze({
		name: "get_topic_messages",
		description: "Pull a topic's full messages from memory by its [topicId] — every word of one conversation thread, when a summary is not enough.",
		parameters: Object.freeze({
			type: MEMORY_SCHEMA_READONLY,
			properties: {
				topicId: { type: "string", description: "The topic's [id] from the [Memory] section or a topic line." },
			},
			required: ["topicId"],
			additionalProperties: MEMORY_SCHEMA_ADDITIONAL,
		}),
	}),
	search_session_messages: Object.freeze({
		name: "search_session_messages",
		description: "Search one conversation's topics for a substring. Returns the matching messages grouped by topic, each group carrying its [topicId] for a topic lookup.",
		parameters: Object.freeze({
			type: MEMORY_SCHEMA_READONLY,
			properties: {
				query: { type: "string", description: "The substring to search for." },
				sessionId: { type: "string", description: "The conversation to search; defaults to this one." },
			},
			required: ["query"],
			additionalProperties: MEMORY_SCHEMA_ADDITIONAL,
		}),
	}),
	get_session_messages: Object.freeze({
		name: "get_session_messages",
		description: "Recall one conversation in full, grouped by topic. Use when earlier entries of a conversation were not carried in full.",
		parameters: Object.freeze({
			type: MEMORY_SCHEMA_READONLY,
			properties: {
				sessionId: { type: "string", description: "The conversation to recall; defaults to this one." },
			},
			required: [],
			additionalProperties: MEMORY_SCHEMA_ADDITIONAL,
		}),
	}),
	search_conversations: Object.freeze({
		name: "search_conversations",
		description:
			"Search across ALL of the member's conversations — every conversation on record, not just the one you are in — for a substring. " +
			"Returns the matches grouped by conversation and topic: each conversation carries its sessionId and the member's label for it, each topic group its [topicId]. " +
			"Follow up with get_session_messages (sessionId) or get_topic_messages ([topicId]) to pull a matched thread in full. " +
			"An empty result means nothing is on record anywhere — say so honestly; never invent content.",
		parameters: Object.freeze({
			type: MEMORY_SCHEMA_READONLY,
			properties: {
				query: { type: "string", description: "The substring to search for." },
			},
			required: ["query"],
			additionalProperties: MEMORY_SCHEMA_ADDITIONAL,
		}),
	}),
	manage_topic_memory: Object.freeze({
		name: "manage_topic_memory",
		description: "Curate one topic's memory state: promote (carry its summary into every conversation), demote (stop carrying it), or deprecate (retire it). Retiring asks: the member must confirm from the topic itself — you never retire on your own, and only the member can return a retired topic.",
		parameters: Object.freeze({
			type: MEMORY_SCHEMA_READONLY,
			properties: {
				action: { type: "string", description: "One of: promote, demote, deprecate.", enum: ["promote", "demote", "deprecate"] },
				topicId: { type: "string", description: "The topic's [id] — from the [Memory] section or a topic line." },
				topic: { type: "string", description: "The topic's name, when no [id] is at hand." },
			},
			required: ["action"],
			additionalProperties: MEMORY_SCHEMA_ADDITIONAL,
		}),
	}),
	notes: Object.freeze({
		name: "notes",
		description: "Your working notes on one topic: set a note, read the topic's notes, or update one by id. Topic-scoped working context — yours alone.",
		parameters: Object.freeze({
			type: MEMORY_SCHEMA_READONLY,
			properties: {
				mode: { type: "string", enum: ["set", "read", "update"], description: "set adds a new note; read lists the topic's notes; update rewrites one note by id." },
				topic: { type: "string", description: "The topic's name." },
				topicId: { type: "string", description: "The topic's [id] — defaults to the current topic when neither name nor id is given." },
				noteId: { type: "string", description: "The note's id — required for update." },
				text: { type: "string", description: "The note's text — required for set and update." },
			},
			required: ["mode"],
			additionalProperties: MEMORY_SCHEMA_ADDITIONAL,
		}),
	}),
	important_info: Object.freeze({
		name: "important_info",
		description: "Durable key-value facts you keep about the family: set a key, get one, or list what you hold. The member sees this same store in their agent's settings — write plainly.",
		parameters: Object.freeze({
			type: MEMORY_SCHEMA_READONLY,
			properties: {
				mode: { type: "string", enum: ["set", "get", "list"], description: "set stores key → value; get reads one; list shows what you hold." },
				key: { type: "string", description: "The fact's key — required for set and get." },
				value: { type: "string", description: "The fact's text — required for set." },
			},
			required: ["mode"],
			additionalProperties: MEMORY_SCHEMA_ADDITIONAL,
		}),
	}),
});

/** The family's descriptors in a projection-safe, sorted array. */
export function memoryToolDescriptors() {
	return [...Object.values(MEMORY_TOOLS)].sort((a, b) => a.name.localeCompare(b.name));
}
