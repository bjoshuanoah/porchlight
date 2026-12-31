/**
 * Agent-owned models (Porchlight Agent initiative, PRD 2 / TS 2 of record —
 * PORCH-148). These types are owned by the agent domain only. identity, social,
 * and home MUST NOT import this file; the domains share zero models.
 *
 * The schemas are the TS 2 configuration architecture of record: profiles are
 * configuration documents the inference routing reads per agent type at
 * session start and at switch time. Every field note below is one element of
 * TS 2 (6b073359549901c58e054c1b) carried verbatim as its schema note.
 */
export const agentModels = {
  /**
   * MemberAgent — the persisted per-member agent entity (Brian's work review,
   * Nov 28, 2026): creating a member's agent is a real flow with a
   * member-chosen name. One entity per member per hub (a member creates at
   * most one). The internal `agentType` keys stay stable
   * ('household-member'); the schema carries no user-facing vocabulary —
   * surfaces render the member-chosen name, and 'household-member' never
   * renders as user-facing copy.
   */
  memberAgent: {
    type: "object",
    required: ["_id", "memberId", "name", "createdAt", "createdBy"],
    properties: {
      _id: { type: "string" },
      /** The owning member — one agent entity per member. */
      memberId: { type: "string" },
      /** The member-chosen agent name — rendered at the top level. */
      name: { type: "string" },
      createdAt: { type: "string" },
      /** Actor DID of the creator (the member or the admin). */
      createdBy: { type: "string" },
      /**
       * PORCH-211 (pair 9, the KVP conversion carrier): the member's own
       * user profile of record — a key-value array {key, value, addedBy:
       * member|agent, updatedAt} on the member agent entity, the successor
       * shape of the PORCH-199 prose description (which retires through the
       * conversion: existing confirmed prose lands in the "About me"
       * custom key, nothing confirmed drops). Default keys (Interests;
       * Hobbies) seed EMPTY at creation; customs append; an edit
       * overwrites by key and the later write wins (the member's own edit
       * beats the agent's). System keys (name, timezone) never store here:
       * they resolve read-only from the user's settings of record at the
       * turn-composition seam. One profile per member; no tiering, no
       * summary, no parallel store. Never rendered to the hub owner (no
       * owner read path).
       */
      profileKeys: {
        type: "array",
        items: {
          type: "object",
          required: ["key", "value", "addedBy", "updatedAt"],
          properties: {
            key: { type: "string" },
            value: { type: "string" },
            addedBy: { type: "string", enum: ["member", "agent"] },
            updatedAt: { type: "string" },
          },
        },
      },
      /** PORCH-211: the user profile's last write time (ISO-8601). */
      profileUpdatedAt: { type: "string" },
      /**
       * PORCH-280 (pair 15): the member's context budget of record —
       * the owner-set token budget bounding the member's assembled
       * prompt at the turn-composition seam (unset → the platform
       * default of 32,000, Brian-ruled December 19, 2026; superseding
       * the 20,000 build default). A number on the member agent entity of
       * record (no parallel config store); the owner write path
       * accepts and writes this number only and never reads a
       * member's assembled prompt or any context content; the value
       * reads live per composition (the owner's edit applies from
       * the member's next turn with no restart).
       */
      contextBudget: { type: "number" },
      /**
       * PORCH-283 (pair 15, Brian December 2026): the member agent
       * entity's per-part context allotments of record — the owner's
       * advanced-mode caps table, per profile (one entity per agent
       * profile; never a member-account field and never a parallel
       * config store). A map of block id → token cap (whole number);
       * an unset block id rides the platform default of record,
       * `null` composes it too. The composition reads the table live
       * per turn (the owner's edit applies from the profile's next
       * turn with no restart); the owner write is audited and
       * owner-scoped like the budget, accepting and writing caps
       * numbers only — never a member's context content.
       */
      contextAllotments: {
        type: "object",
        additionalProperties: { type: ["number", "null"] },
      },
      /**
       * PORCH-280 (pair 15): the most recent settled turn's context
       * measurement summary — a projection over that turn's
       * composition measurement: counts, labels, and shares only
       * ({budget, total, percent, band, rows, sessionId, at}). No
       * prompt content string ever stores here (the gauge family's
       * source pin). Read live by the member surface on entry (a
       * member entering mid-conversation sees the most recent
       * turn's gauge); never rendered to the hub owner (the owner's
       * control is the budget setting alone).
       */
      contextSummary: {
        type: "object",
        required: ["budget", "total", "percent", "band", "rows"],
        properties: {
          budget: { type: "number" },
          total: { type: "number" },
          percent: { type: "number" },
          band: { type: "string", enum: ["green", "yellow", "red"] },
          sessionId: { type: ["string", "null"] },
          at: { type: "string" },
          rows: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "label", "tokens"],
              properties: {
                id: { type: "string" },
                label: { type: "string" },
                tokens: { type: "number" },
                cap: { type: ["number", "null"] },
                flagged: { type: "boolean" },
              },
            },
          },
        },
      },
      /**
       * PORCH-210 (pair 8): the agent personality profile of record — a
       * key-value array {key, value, addedBy: member|agent, updatedAt}. The
       * seven defaults (Vibe; Tone; Detail level; Initiative; Humor level;
       * Non-negotiables; Values) seed at creation through both creation
       * paths carrying the Lux persona of record verbatim (the platform's
       * creation write, never an agent write); customs append; an edit
       * overwrites by key and the later write wins (the member's own edit
       * beats the agent's). One profile per member; no tiering, no summary,
       * no parallel store, no free-prose authoring field. Never rendered to
       * the hub owner (no owner read path).
       */
      personalityKeys: {
        type: "array",
        items: {
          type: "object",
          required: ["key", "value", "addedBy", "updatedAt"],
          properties: {
            key: { type: "string" },
            value: { type: "string" },
            addedBy: { type: "string", enum: ["member", "agent"] },
            updatedAt: { type: "string" },
          },
        },
      },
    },
  },

  /**
   * InferenceProfile — TS 2 Schema of record: {_id, name, providerClass:
   * native-mlx|openai-spec|local-server (one of the engine's compute classes
   * per PORCH-I-009 TS 1), endpointRef (optional; endpoint refs for
   * openai-spec/local-server classes; native classes use the platform's own
   * runtime), modelId, safetyFields (build-defined), memberSelectable:
   * true|false (the availability gate, Brian's ruling; default true,
   * admin-flippable, audited)}.
   */
  inferenceProfile: {
    type: "object",
    required: ["_id", "name", "providerClass", "modelId", "memberSelectable", "createdAt"],
    properties: {
      _id: { type: "string" },
      /** Profile definitions: name. */
      name: { type: "string" },
      /** One of the engine's compute classes per PORCH-I-009 TS 1, extended
       * with PORCH-305's connected OAuth class (the Big-3 providers). */
      providerClass: { type: "string", enum: ["native-mlx", "openai-spec", "local-server", "connected-oauth"] },
      /**
       * Endpoint refs for openai-spec/local-server classes; native classes
       * use the platform's own runtime (null). A REFERENCE into the server's
       * existing secrets handling — never a URL, never a key, never a token:
       * members never see endpoints, keys, or tokens in profile UIs.
       */
      endpointRef: { type: ["string", "null"] },
      /** Which model answers under this profile. */
      modelId: { type: "string" },
      /**
       * The availability gate (Brian's ruling): default true, admin-flippable,
       * audited. false = withheld: members never select it, never see it
       * listed, and member-facing surfaces never leak its existence; the gate
       * is on member self-selection and member-facing availability, never on
       * the admin's own assignment power.
       */
      memberSelectable: { type: "boolean" },
      /**
       * safetyFields (build-defined): reserved build-defined safety metadata
       * rendered with the profile of record. The legacy single-backup and
       * profile-reference fallback machinery retired: PORCH-305 (the
       * December 2026 rework, Brian) carries the backup set below.
       */
      safetyFields: { type: "object" },
      /** PORCH-305 (the December 2026 rework of record, Brian): the ordered
       * fallback set — an ordered list of provider/model/endpoint entries
       * TYPED LIKE THE PRIMARY (the canonical example of record: premium =
       * primary openai/sol6.2, backups [ollama/glm5.4, ollama-local/qwen4]).
       * Each entry is {providerClass, modelId, endpointRef} — it never
       * references another profile (profile-to-profile backup chains retire;
       * a submitted profile reference refuses at write in plain language),
       * rides its own provider class and endpoint selection from the endpoint
       * store of record, and is independently resolvable against endpoint
       * records. No cycle, self-reference, or visited-set machinery exists
       * because nothing references anything. The primary degrades → the
       * entries walk in order (first responder serves, per-hop provenance,
       * never silent). Empty set = the shipped never-silent degraded state
       * unchanged. */
      fallbackEntries: {
        type: "array",
        items: {
          type: "object",
          required: ["providerClass", "modelId"],
          properties: {
            providerClass: { type: "string", enum: ["native-mlx", "openai-spec", "local-server", "connected-oauth"] },
            /** Which model answers at this hop. */
            modelId: { type: "string" },
            /** The endpoint record this hop resolves against (null for native-mlx). */
            endpointRef: { type: ["string", "null"] },
          },
        },
      },
      /**
       * visionInput (PORCH-209): whether this profile's resolved model
       * accepts image input. Default false (an undeclared capability is
       * never used): a profile whose member references a post resolves NO
       * media into its prompt, and the loop directs the plainly-worded
       * "can't take a look" answer instead — never silent, never invented.
       */
      visionInput: { type: "boolean" },
      /**
       * capabilitySource (PORCH-251): where the define-time capability
       * declarations came from — "discovered" when the define flow pre-filled
       * them from the probe's learning (the admin reviews and keeps or flips
       * down at define time), "hand" otherwise (the advanced hand-entry path,
       * or a model whose protocol reported nothing: the fields stay at the
       * schema defaults, never guessed). The flip affordance on the profile
       * row remains the review surface for both sources.
       */
      capabilitySource: { type: "string", enum: ["discovered", "hand"] },
      createdAt: { type: "string" },
      /** Actor DID of the admin who defined the profile. */
      createdBy: { type: "string" },
    },
  },

  /**
   * ProfileAssignment — TS 2 Schema of record: {_id, target: {agentType |
   * memberId}, profileRef, assignedBy, assignedAt}. Resolution: member-
   * specific assignment wins over agent-type assignment; unassigned members
   * fall to the agent-type default, and an agent type with no assignment
   * renders an explicit unassigned state in the admin surface (never a silent
   * default model).
   */
  profileAssignment: {
    type: "object",
    required: ["_id", "target", "profileRef", "assignedBy", "assignedAt"],
    properties: {
      _id: { type: "string" },
      /**
       * Exactly one of agentType (type default) or memberId (member-specific)
       * — a target naming both, or neither, is invalid at write.
       */
      target: {
        type: "object",
        properties: {
          agentType: { type: ["string", "null"] },
          memberId: { type: ["string", "null"] },
        },
      },
      /** The InferenceProfile _id this assignment rides. */
      profileRef: { type: "string" },
      /** Actor DID of the admin (or the self-assigning member) who assigned. */
      assignedBy: { type: "string" },
      assignedAt: { type: "string" },
    },
  },

  /**
   * Member profile set — the parental permissive-set narrowing (Brian's
   * session ruling, TS 2 "Parental member profile set"): the family
   * structure comes through identity services (never a model import), and
   * the agent module's assignment path owns the narrowing's enforcement.
   * One narrowing document per member; the permitted set never includes an
   * admin-withheld profile (a parental write attempting to enable one is
   * refused at write with plain language, fail closed).
   */
  memberProfilePermissive: {
    type: "object",
    required: ["_id", "memberId", "familyRef", "permittedProfileRefs", "updatedBy", "updatedAt"],
    properties: {
      _id: { type: "string" },
      /** The governed member (actor DID). */
      memberId: { type: "string" },
      /** The identity-plane family whose parents narrowed the set. */
      familyRef: { type: "string" },
      /** The profiles the parents permit, within the admin's available set. */
      permittedProfileRefs: { type: "array", items: { type: "string" } },
      updatedBy: { type: "string" },
      updatedAt: { type: "string" },
    },
  },

  /**
   * Inference provenance — the admin-visible provenance of record (TS 2):
   * every inference call records the resolved profile's identity — which
   * model answered, under which profile, at which time. Rows never carry
   * endpoint refs, keys, or tokens.
   */
  inferenceProvenance: {
    type: "object",
    required: ["_id", "memberId", "profileRef", "providerName", "providerClass", "modelId", "at"],
    properties: {
      _id: { type: "string" },
      memberId: { type: "string" },
      sessionId: { type: ["string", "null"] },
      /** The resolved InferenceProfile _id the call rode. */
      profileRef: { type: "string" },
      profileName: { type: "string" },
      providerName: { type: "string" },
      providerClass: { type: "string", enum: ["native-mlx", "openai-spec", "local-server", "connected-oauth"] },
      modelId: { type: ["string", "null"] },
      at: { type: "string" },
      /**
       * Never-silent degradation: null when the call ran; when the profile's
       * provider could not answer, the named reason rides here.
       */
      degraded: { type: ["object", "null"] },
      /**
       * An EXPLICITLY configured fallback ride only (the primary profile's
       * declared `fallbackEntries` set, PORCH-305's rework of record), always
       * rendered as a fallback — never silent. The context carries
       * {profileId, profileName, reason, hops}: every hop of the ordered walk
       * (the degraded primary attempt, each skipped or down entry, the
       * serving entry) lands its own provenance row beside it.
       */
      fallback: { type: ["object", "null"] },
    },
  },

  /**
   * AgentMigration — the per-member migration state of record (PORCH-151,
   * agent initiative PRD 3 / TS 3): one explicit per-member import action.
   * State imported = the read-back verified (counts of what landed);
   * state failed = that member's migration stopped with a plain-language
   * reason, retryable, nothing landed.
   */
  agentMigration: {
    type: "object",
    required: ["_id", "memberId", "exportId", "source", "state", "at"],
    properties: {
      _id: { type: "string" },
      memberId: { type: "string" },
      /** The one-time export artifact's identity. */
      exportId: { type: "string" },
      source: { type: "string" },
      exportedAt: { type: "string" },
      state: { type: "string", enum: ["imported", "failed"] },
      counts: { type: "object" },
      /** Failed imports only: the plain-language reason and the retry flag. */
      reason: { type: "string" },
      retryable: { type: "boolean" },
      rollback: { type: "object" },
      /**
       * PORCH-258: the flagged-item shape of the roster's one-line copy
       * (composition flags ride unchanged; the detail record's ledger
       * carries {subject, reason}).
       */
      flags: { type: "array" },
      /**
       * PORCH-258: the migration view's additive detail record — landing
       * (what landed, credentials excluded as the honest zero), the
       * flagged-item ledger, and the rejection marker checklist where one
       * was recorded (at rejection only). Beside the state fields, never
       * replacing them.
       */
      detail: { type: "object" },
      at: { type: "string" },
      actorIdentityRef: { type: ["string", "null"] },
    },
  },

  /**
   * InferenceEndpoint — PORCH-164's endpoint records of record (the LLM
   * Settings surfaces and the profile-creation flow consume the SAME rows,
   * never two endpoint worlds): {_id, name, providerClass, serviceAddress,
   * serviceIdentity, models, source (discovery|advanced|manual),
   * credentialRef (a REFERENCE into the hub's secrets handling — never the
   * credential text), probe {status, reason, at} (the provider-class probe
   * verdict of record: reachable/unreachable with the hub's verbatim
   * reason), disclosedAt, disclosedBy}.
   */
  inferenceEndpoint: {
    type: "object",
    required: ["_id", "name", "providerClass", "serviceAddress", "source", "disclosedAt"],
    properties: {
      _id: { type: "string" },
      /** The admin-facing name of record (the LLM Settings row label). For
       * rows whose class is "connected-oauth", the name names the connected
       * provider's models of record (e.g. "OpenAI (Codex)"). */
      name: { type: "string" },
      providerClass: { type: "string", enum: ["native-mlx", "openai-spec", "local-server", "connected-oauth"] },
      /** The hub's call address; native classes carry none. Admin-only rendering. */
      serviceAddress: { type: ["string", "null"] },
      /** The service's own identity where discovery supplied one. */
      serviceIdentity: { type: ["string", "null"] },
      /** The last-known model list the endpoint enumerated. */
      models: { type: "array", items: { type: "string" } },
      /**
       * The last-known per-model capability learning the probe earned over
       * the provider's own protocol (PORCH-251; Ollama-class POST /api/show
       * `capabilities`, e.g. { "glm-5.3": ["completion", "vision"] }) —
       * learned, never guessed: models whose protocol reveals nothing carry
       * nothing.
       */
      modelCapabilities: {
        type: "object",
        additionalProperties: { type: "array", items: { type: "string" } },
      },
      /** discovery | advanced | manual — how the row landed, explicitly labeled. */
      source: { type: "string" },
      /** Secrets handling reference — never record text. */
      credentialRef: { type: ["string", "null"] },
      /** The provider-class probe verdict of record; unreachable rows carry the hub's reason. */
      probe: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["alive", "unreachable"] },
          reason: { type: ["string", "null"] },
          at: { type: "string" },
        },
      },
      /**
       * PORCH-326: the connected-provider listing state of record
       * (connected-oauth rows only) — the outcome of the provider's own
       * model listing call: { state: "listed" | "unreachable", reason, at }.
       * Absent/null on rows that have never run a listing. An unreachable
       * listing keeps the last-known model list beside the named
       * plain-language reason — existing stored ids never drop, never
       * silent. Zero credential material on this stamp, ever.
       */
      modelDiscovery: {
        type: ["object", "null"],
        properties: {
          state: { type: "string", enum: ["listed", "unreachable"] },
          reason: { type: ["string", "null"] },
          at: { type: "string" },
        },
      },
      disclosedAt: { type: "string" },
      disclosedBy: { type: ["string", "null"] },
    },
  },

  /**
   * ConnectedProvider — PORCH-305 (the December 2026 rework, Brian): the
   * owner-authenticated Big-3 connection of record. One row per provider
   * ("openai" Codex local-systems OAuth class, "anthropic", "xai"); the
   * OAuth tokens ride the hub's secrets handling as REFERENCE fields only
   * (never token text on this record, never rendered anywhere), and the
   * connection is owner-owned, hub-scoped, revocable. The row's endpoint
   * record (endpointRef) carries the models the OAuth entitlements serve —
   * the discovery-led candidate flows read it beside the other classes.
   */
  connectedProvider: {
    type: "object",
    required: ["_id", "provider", "state", "createdAt", "createdBy"],
    properties: {
      _id: { type: "string" },
      /** The Big-3 provider of record for this connection. */
      provider: { type: "string", enum: ["openai", "anthropic", "xai"] },
      /** connected | revoked | flagged — "flagged" names an OAuth contract
       * term the published docs cannot verify (PORCH-305 ac-4: anything
       * unverifiable flags for Brian's ruling, never ships on assumption). */
      state: { type: "string", enum: ["connected", "revoked", "flagged"] },
      /** Why a connection sits in the flagged/revoked state — the hub's
       * verbatim reason, never silent. */
      reason: { type: ["string", "null"] },
      /** The OAuth client id the flow authenticates with (a public client;
       * never a secret, never bearer material). */
      clientId: { type: ["string", "null"] },
      /** Secrets-handling reference to the current access token — never the
       * token itself. */
      credentialRef: { type: ["string", "null"] },
      /** Secrets-handling reference to the refresh token (rotated on each
       * refresh) — never the token itself. */
      refreshRef: { type: ["string", "null"] },
      /** When the stored access token expires (ISO-8601). */
      expiresAt: { type: ["string", "null"] },
      /** The endpoint record of record carrying the connection's models and
       * service address (providerClass "connected-oauth"). */
      endpointRef: { type: ["string", "null"] },
      /** The provider contract flags of record (ac-4): each names the
       * unverified term {term, detail} rendered on the connect surface and
       * cited on the trail — never silently shipped. */
      flags: {
        type: "array",
        items: {
          type: "object",
          required: ["term", "detail"],
          properties: { term: { type: "string" }, detail: { type: "string" } },
        },
      },
      /** The last successful refresh time (ISO-8601), for the honest state row. */
      lastRefreshAt: { type: ["string", "null"] },
      createdAt: { type: "string" },
      createdBy: { type: "string" },
      updatedAt: { type: ["string", "null"] },
    },
  },

  /**
   * Agent audit — the module's audit family of record: profile definitions,
   * availability flips, assignments, self-assignment refusals, and parental
   * narrowing writes (including refused writes) land one append-only row:
   * who, what, when, outcome.
   */
  agentAudit: {
    type: "object",
    required: ["_id", "type", "actorIdentityRef", "detail", "outcome", "at"],
    properties: {
      _id: { type: "string" },
      type: { type: "string" },
      actorIdentityRef: { type: ["string", "null"] },
      detail: { type: "object" },
      /** recorded | denied — refusals are audited rows too. */
      outcome: { type: "string", enum: ["recorded", "denied"] },
      at: { type: "string" },
    },
  },

  /**
   * Owner tool gates (PORCH-189): one document per tool family, flipped by
   * the hub admin from the AI settings family. A disabled family never
   * enters the agent's declared set, a direct call refuses with plain
   * language, every flip lands a tool-gate-flip audit row, and the flip
   * applies on the next resolve with no restart.
   */
  toolGate: {
    type: "object",
    required: ["_id", "enabled", "updatedBy", "updatedAt"],
    properties: {
      _id: { type: "string" },
      enabled: { type: "boolean" },
      updatedBy: { type: "string" },
      updatedAt: { type: "string" },
    },
  },

  /**
   * BackboneTodo — PORCH-205 (pair 10) TS 10 verbatim: { memberId, agentId,
   * title, scope: turn | session | cross-session, status: open | done |
   * dropped, goalRef?, createdAt, updatedAt }. Session-scoped records carry
   * sessionId and expire silently when the session closes. Turn-scoped
   * items never enter the collection: intra-turn todos ride the member's
   * in-turn working notes exactly as the driftless agent uses them today.
   */
  backboneTodo: {
    type: "object",
    required: ["_id", "memberId", "agentId", "title", "scope", "status", "createdAt", "updatedAt"],
    properties: {
      _id: { type: "string" },
      memberId: { type: "string" },
      agentId: { type: "string" },
      title: { type: "string" },
      scope: { type: "string", enum: ["turn", "session", "cross-session"] },
      status: { type: "string", enum: ["open", "done", "dropped"] },
      /** Session-scoped records only: the conversation they live in. */
      sessionId: { type: "string" },
      /** Optional link to a goal of record the todo serves. */
      goalRef: { type: "string" },
      createdAt: { type: "string" },
      updatedAt: { type: "string" },
    },
  },

  /**
   * MemberProject — PORCH-212 (the Dec 15 projects of record): { memberId,
   * agentId, name, conversationIds[], createdAt, updatedAt }. One document
   * per member project; conversation membership rides the runtime's real
   * session ids (the sessions model), never invented ids. No delete in V1
   * (the conversation-list law carries: nothing here deletes member
   * material). Agent filing resolves by name through the service's
   * resolveForFiling seam (workspace_deliver / workspace_write with a
   * project argument).
   */
  memberProject: {
    type: "object",
    required: ["_id", "memberId", "agentId", "name", "conversationIds", "createdAt", "updatedAt"],
    properties: {
      _id: { type: "string" },
      memberId: { type: "string" },
      agentId: { type: "string" },
      name: { type: "string" },
      /** The member-added conversations of record (real session ids). */
      conversationIds: { type: "array", items: { type: "string" } },
      createdAt: { type: "string" },
      updatedAt: { type: "string" },
    },
  },

  /**
   * BackboneGoal — PORCH-205 (pair 10) TS 10 verbatim: { memberId, agentId,
   * objective, completionCondition, scope: session | cross-session, status:
   * active | achieved | abandoned, evidenceOfRecord?, createdAt, updatedAt
   * }. Session-scoped goals carry sessionId. Achieved goals keep their
   * record (audit trail); abandoned goals keep theirs.
   */
  backboneGoal: {
    type: "object",
    required: ["_id", "memberId", "agentId", "objective", "completionCondition", "scope", "status", "createdAt", "updatedAt"],
    properties: {
      _id: { type: "string" },
      memberId: { type: "string" },
      agentId: { type: "string" },
      objective: { type: "string" },
      completionCondition: { type: "string" },
      scope: { type: "string", enum: ["session", "cross-session"] },
      status: { type: "string", enum: ["active", "achieved", "abandoned"] },
      /** Session-scoped records only: the conversation they live in. */
      sessionId: { type: "string" },
      /** The one-line evidence of record (written when achieved). */
      evidenceOfRecord: { type: "string" },
      createdAt: { type: "string" },
      updatedAt: { type: "string" },
    },
  },

  /**
   * SkillRecord — PORCH-229 (pair 9): the per-member-agent skill record
   * of record: { memberId, agentId, name, description, whenToUse,
   * instructions, status: active | retired, updatedBy, createdAt,
   * updatedAt }. Member-keyed documents in the agent_skills collection
   * (the storage law: no parallel chat store, no memory-stream entries);
   * names are unique within the member's library, a re-created name
   * updates the record in place; retire is soft (the record stays as the
   * audit trail). Skills are loaded, never executed.
   */
  skillRecord: {
    type: "object",
    required: ["_id", "memberId", "agentId", "name", "description", "whenToUse", "instructions", "status", "updatedBy", "createdAt", "updatedAt"],
    properties: {
      _id: { type: "string" },
      memberId: { type: "string" },
      agentId: { type: "string" },
      name: { type: "string" },
      description: { type: "string" },
      whenToUse: { type: "string" },
      instructions: { type: "string" },
      status: { type: "string", enum: ["active", "retired"] },
      updatedBy: { type: "string" },
      createdAt: { type: "string" },
      updatedAt: { type: "string" },
    },
  },

  /**
   * Lux global state — PORCH-306 (pair 5): the hub-level Lux toggle of
   * record (the Lux & AI Settings owner flip). ONE fixed-id document in
   * the agent_lux collection; absence IS the enabled default (a hub that
   * never flipped a toggle has every Lux layer open, the pre-Lux behavior
   * of every surface). No-purge law: the flip writes the boolean and its
   * attribution — zero deletion code on any toggle path.
   */
  luxGlobal: {
    type: "object",
    required: ["_id", "enabled", "updatedBy", "updatedAt"],
    properties: {
      _id: { type: "string", enum: ["global"] },
      enabled: { type: "boolean" },
      updatedBy: { type: "string" },
      updatedAt: { type: "string" },
    },
  },

  /**
   * Lux per-member state — PORCH-306 (pair 5): the member-keyed
   * owner-governance document (the agent_network_grants pattern) carrying
   * TWO independent fields with their own attribution: the owner's
   * per-member toggle (`enabled`, roster write seam) and the member's own
   * self-toggle (`self`, member settings write family). Absence IS the
   * enabled default at both layers; the composed predicate lives in
   * LuxService.
   */
  luxMember: {
    type: "object",
    required: ["_id", "memberId"],
    properties: {
      _id: { type: "string" },
      memberId: { type: "string" },
      /** The owner's per-members enablement (roster row write seam). */
      enabled: { type: "boolean" },
      updatedBy: { type: "string" },
      updatedAt: { type: "string" },
      /** The member's own self-toggle (member settings Lux family). */
      self: { type: "boolean" },
      selfUpdatedBy: { type: "string" },
      selfUpdatedAt: { type: "string" },
    },
  },
};

export default agentModels;
