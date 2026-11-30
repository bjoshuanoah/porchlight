/**
 * The member conversation service (PORCH-165). The member's agent
 * conversation IS the runtime memory stream — ONE AgentRuntime session per
 * service, its inference seam exactly the profile router (composition seam
 * 1), its storage seam the injected per-member backend over the hub's own
 * store (the SAME stream a migration import writes; no parallel chat
 * store, ever).
 *
 * Never silent: a provider degradation rethrows the router's typed,
 * family-facing verdict — the user's message stays in the stream (the
 * honest record) and the POST names the state rather than pretending.
 * The agent entity is a prerequisite: before the member names their agent,
 * the conversation refuses with E_AGENT_REQUIRED — never a nameless
 * surrogate.
 *
 * Live fan-out rides the injected emit seam (closed vocabulary):
 *   - `conversation.entry` {did, entry} — the member's OWN did key only
 *     (client routing for multi-session fan-out; never another member's
 *     data), with the settled memory entry of record;
 *   - `conversation.token` {did, turnId, delta} — one per streamed delta;
 *   - `conversation.tool` {did, turnId, entry} (PORCH-168) — one per tool
 *     entry the runtime loop appends as it executes: successes AND hub-side
 *     refusals, so the pane renders the turn's real tool activity live
 *     (refusals render their plain language inline);
 *   - `conversation.state` {did, turnId, provenance} — the settle state of
 *     record (provider/class/model of what actually answered).
 * Envelopes carry content only: no endpoint addresses, tokens, refs, other
 * members' keys.
 */
import { randomUUID } from "node:crypto";
import { AgentRuntime } from "@porchlight/agent-runtime";
import { fail } from "./errors.js";
import { agentProjection } from "./agents.service.js";

/**
 * PORCH-168: the honest-capability law of record — the standing context
 * every conversation turn rides. It names no capability set (advertisement
 * derives ONLY from the live registry verdicts a tool call returns): the
 * agent states what it can actually reach, admits an unconnected home
 * honestly, and never narrates a result no tool produced. Family language:
 * no system internals, no scope strings.
 */
export const CAPABILITY_LAW = [
  "Your reach into the home comes only from the Porchlight home tools, one real call at a time.",
  "Never claim you looked at, changed, or reached anything in the home unless a home tool actually answered during this conversation — and never invent a result.",
  "When asked what you can see or do around the home, call a home tool and answer from its live answer or refusal. If nothing is reachable, say exactly that.",
].join(" ");

const STORE_NOT_WIRED =
  "Agent conversation storage is not wired on this hub yet — the hub did not connect its member store. Nothing was stored or sent.";

export class ConversationService {
  /**
   * @param {{
   *   inference: import("@porchlight/agent-runtime").InferenceProvider,
   *     The one profile-routed inference seam (built by the module's own
   *     createProfileInference over the hub's per-class providers).
   *   backend: import("@porchlight/agent-runtime").KeyValueBackend | null,
   *     The per-member storage seam of record (member:<did>:... keying).
   *     Null → the service fails closed: nothing is stored, nothing
   *     fetched — no parallel in-memory chat store pretends otherwise.
   *   agents: import("./agents.service.js").MemberAgentService,
   *   resolution: import("./resolution.service.js").ResolutionService,
   *   provenance: import("./provenance.service.js").ProvenanceService,
   *   tools?: object | null,
   *     The MCP-for-the-home registry when the hub wires it.
   *   authority?: ((memberId: string) => Promise<{memberId: string, scopes: string[]}> | {memberId: string, scopes: string[]}) | null,
   *   emit?: ((memberId: string, event: object) => void) | null,
   *     The live fan-out seam (the hub's channel registry); default no-op.
   *   now?: () => string,
   * }} deps
   */
  constructor({ inference, backend, agents, resolution, provenance, tools = null, authority = null, emit = null }) {
    if (!agents || typeof agents.forMember !== "function") {
      throw new TypeError("ConversationService: the member agent entity service is required — creation gates the conversation");
    }
    if (!resolution || typeof resolution.memberModelView !== "function") {
      throw new TypeError("ConversationService: the resolution service is required — the running model read is the member surface of record");
    }
    if (!inference || typeof inference.name !== "string" || !inference.name) {
      throw new TypeError("ConversationService: inference (the profile router) is required — no parallel inference path");
    }
    this.backend = backend ?? null;
    this.agents = agents;
    this.resolution = resolution;
    this.provenance = provenance;
    this.emit = typeof emit === "function" ? emit : null;
    // The user-entry emission rides the first inference call of the turn —
    // the runtime appends the member's input itself (the loop of record),
    // and by the time the seam opens, the honest entry (its own id, time,
    // topic) sits at the tail of the stream. The wrapper is permanent and
    // member-keyed, so concurrent turns of different members never interleave.
    this.#inference = inference;
    this.#active = new Map();
    this.#runtime = new AgentRuntime({
      inference: {
        name: inference.name,
        ...(Array.isArray(inference.providerClasses)
          ? { providerClasses: [...inference.providerClasses] }
          : inference.providerClass
            ? { providerClass: inference.providerClass }
            : {}),
        complete: async (request) => {
          const turn = this.#active.get(request?.memberId);
          if (turn && !turn.userEntryEmitted) {
            turn.userEntryEmitted = true;
            const entity = this.#runtime.agentFor(request.memberId);
            const rows = await entity.memory.all();
            const entry = rows[rows.length - 1];
            if (entry?.role === "user") turn.sink({ type: "conversation.entry", did: request.memberId, entry });
          }
          return this.#inference.complete(request);
        },
      },
      ...(tools ? { tools } : {}),
      ...(authority ? { authority } : {}),
      backend: this.backend ?? undefined,
    });
  }

  #inference;
  #active;
  #runtime;
  #pending = new Map();

  /**
   * The member's conversation surface of record: their agent entity (the
   * member-chosen name), the running model read, and the history — read
   * straight off the runtime memory stream (the member's runtime memory
   * IS the conversation; reloads surface identical entries).
   * @returns {Promise<{agent: object | null, model: object, entries: object[]}>}
   */
  async surface(did) {
    this.#requireStore();
    const agent = await this.agents.forMember(did);
    const model = await this.resolution.memberModelView({ memberId: did, provenance: this.provenance });
    if (!agent) {
      return { agent: null, model, entries: [] };
    }
    const entries = await this.#runtime.agentFor(did).memory.all();
    return { agent: agentProjection(agent), model, entries };
  }

  /**
   * One member conversation turn. Emits to the injected fan-out seam as
   * the turn lives: the user entry, every streamed token delta, every tool
   * entry (success or refusal), the agent entry, the settle state. Returns
   * AFTER settle.
   * @returns {Promise<{turnId: string, user: object, answer: object, provenance: object, toolsUsed: string[], toolEntries: object[]}>}
   */
  async send({ did, text, onEvent = null } = {}) {
    if (typeof did !== "string" || did.length === 0) {
      return fail("E_VALIDATION", "Every conversation turn names its member.");
    }
    if (typeof text !== "string" || text.trim().length === 0) {
      return fail("E_VALIDATION", "Type a message before sending — an empty turn is not a conversation.");
    }
    const agent = await this.agents.forMember(did);
    if (!agent) {
      return fail("E_AGENT_REQUIRED", "Name your agent first — the conversation opens once it exists.");
    }
    this.#requireStore();
    // One turn at a time per member: the turn's emissions stay in order,
    // and the memory stream never races itself.
    const pending = (this.#pending.get(did) ?? Promise.resolve()).catch(() => {});
    const result = pending.then(() => this.#runTurn({ did, text, onEvent }));
    this.#pending.set(did, result.catch(() => {}));
    return result;
  }

  async #runTurn({ did, text, onEvent }) {
    const turnId = randomUUID();
    const entity = this.#runtime.agentFor(did);
    // The settled entries of THIS turn — sliced against the pre-turn tail
    // so the response records the honest appended rows (ids and times are
    // the stream's, not ours).
    const before = (await entity.memory.all()).length;
    const sink = (event) => {
      if (this.emit) this.emit(did, event);
      if (typeof onEvent === "function") onEvent(event);
    };
    const turn = { turnId, sink, userEntryEmitted: false };
    this.#active.set(did, turn);
    try {
      const result = await entity.runTurn({
        text,
        onToken: (delta) => sink({ type: "conversation.token", did, turnId, delta }),
        // PORCH-168: every tool entry reports AS the loop appends it —
        // successes and hub-side refusals alike — so the pane renders the
        // turn's real tool activity live and a refusal never sits silent.
        onTool: ({ entry }) => sink({ type: "conversation.tool", did, turnId, entry }),
        // PORCH-168: the honest-capability law rides every turn's context —
        // capability questions answer from live registry verdicts.
        notes: [CAPABILITY_LAW],
      });
      const fresh = (await entity.memory.all()).slice(before);
      const answer = [...fresh].reverse().find((entry) => entry.role === "agent") ?? null;
      const user = fresh.find((entry) => entry.role === "user") ?? null;
      const settled = { turnId, user, answer, provenance: { provider: result.provenance.provider, providerClass: result.provenance.providerClass, modelId: result.provenance.modelId, at: result.provenance.at }, toolsUsed: Array.isArray(result.toolsUsed) ? result.toolsUsed : [], toolEntries: fresh.filter((entry) => entry.role === "tool") };
      if (answer) sink({ type: "conversation.entry", did, entry: answer });
      sink({ type: "conversation.state", did, turnId, provenance: settled.provenance });
      return settled;
    } finally {
      this.#active.delete(did);
    }
  }

  /** Fail closed when the hub never wired its storage seam — never a fake in-memory history. */
  #requireStore() {
    if (!this.backend) {
      return fail("E_STORE_NOT_CONFIGURED", STORE_NOT_WIRED);
    }
  }
}
