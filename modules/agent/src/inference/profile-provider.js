/**
 * The profile-routed inference provider (PORCH-148 ac-4/ac-5). This IS the
 * InferenceProvider the agent runtime's inference seam consumes (PORCH-147
 * composition seam 1; no parallel inference path): at every call it
 * re-resolves the member's profile through the ONE resolution function —
 * that per-call re-resolution IS the live-apply — then rides the per-class
 * provider implementation of the resolved profile's compute class.
 *
 * Never silent:
 *  - unassigned / unavailable / parental-blocked resolutions refuse with
 *    plain-language typed errors (never a default model);
 *  - a provider that cannot answer names the degraded state: the failure is
 *    recorded on the provenance trail and rethrown typed, the session and
 *    admin surfaces carry it — no silent model fallback beyond the primary
 *    profile's own declared backup entries (`fallbackEntries`, PORCH-305's
 *    rework of record). The set is an ordered list of provider/model/endpoint
 *    entries typed like the primary (never a profile reference, never an
 *    endpoint picker): each entry rides its own provider class and endpoint
 *    selection from the endpoint store of record, a down entry advances the
 *    walk with its provenance row, the first responder serves
 *    provenance-marked as a fallback, and an exhausted walk lands the honest
 *    degraded state naming every attempt and its reason — nothing invents an
 *    answer. The walk is bounded: only the primary's own ordered entries,
 *    walked once — entries reference nothing, so nothing re-enters.
 */
import { PROVIDER_CLASSES } from "@porchlight/agent-runtime";
import { fail, typed } from "../services/errors.js";
// PORCH-283 (pair 15 amendment): the active-window composition bound of
// record — scope parse, trailing-topic count, and the assembled-request
// window clip ride the one shared seam module side (the runtime library
// stays untouched).
import { ACTIVE_WINDOW_BOUND_MESSAGES, assembledScopeOf, clipAssembledWindow, trailingTopicRowCount } from "../services/context-budget.service.js";

export const PROFILE_PROVIDER_NAME = "porchlight-profile-router";

/**
 * PORCH-209: the loop-supplied direction a turn carries when the turn's
 * media (a referenced post's, a composer attachment's, or a mid-turn tool
 * result's promoted pixels) would reach the model but the resolved
 * profile's model does not accept image input. The gate skips passing the
 * media (it never reaches the prompt); this direction rides the turn's
 * context in its place so the answer NEVER fails silently and NEVER
 * invents content about media it could not see — the plain family-facing
 * "can't take a look" class of record, supplied by the loop, never
 * invented per-turn. Wording stays origin-neutral: the turn's media can
 * come from the member's referenced post, their composer attachment, or
 * the agent's own workspace read, and the direction never names a wrong
 * origin.
 */
export const NON_VISION_MEDIA_DIRECTIVE =
  "One or more images or videos are part of this turn, but your current model cannot receive images, so none were shown to you. Answer plainly that you cannot take a look at photos or videos right now, and ask them to describe it if they want help. Never invent, guess, or imply anything about what the media contains.";

/** The one default agent type on the hub (Porchlight Agent TS 1: per member, a household-member agent). */
export const AGENT_TYPE_HOUSEHOLD_MEMBER = "household-member";

/**
 * @param {{
 *   resolve: ResolutionService["resolve"],
 *   providers: Partial<Record<ProviderClass, import("…types.js").InferenceProvider>>,
 *     The per-class provider implementations (the engine's InferenceProvider
 *     family: native MLX, OpenAI-spec, local server, and PORCH-305's
 *     connected OAuth class) injected by the hub; the resolved profile's
 *     modelId (and endpointRef reference, where one exists) rides the
 *     request as inference context.
 *   provenance: import("../services/provenance.service.js").ProvenanceService,
 *   endpoints?: import("@porchlight/shared").CollectionLike | null,
 *     The endpoint store of record — the backup walk's fire-time capability
 *     filtering (a declared capability serves through an entry exactly when
 *     that entry's provider demonstrates it, PORCH-305) reads the entry's
 *     endpoint record's discovered learning through it. Absent → entries
 *     with endpoint-backed classes never demonstrate media (the honest
 *     zero: the hop composes text, never pixels).
 *   evaluateEntry?: ({ memberId: string, entry: object }) =>
 *     Promise<{ permitted: boolean, reason?: string }> | null,
 *     The fallback walk's per-entry enforcement seam — the resolution
 *     service's evaluateFallbackEntry. Admin-configured backup entries
 *     carry no profile identity (PORCH-305's rework of record), so no
 *     member-selection gate rides the hops; the seam stays as the ONE
 *     per-entry verdict path for the walk.
 *     Required to be a function when provided.
 *   agentTypeFor?: (memberId: string) => string | Promise<string>,
 *   log?: (memberId: string, line: string) => void,
 *     The member-tagged log sink — the hub wires runtime.logLine here, and
 *     the profile identity lands in the agent's EXISTING inference logs.
 *   now?: () => string,
 * }}
 */
export function createProfileInferenceProvider({ resolve, providers, provenance, endpoints = null, evaluateEntry = null, agentTypeFor = null, log = null, now = defaultNow, contextBudget = null, windowBound = null }) {
  if (typeof resolve !== "function") {
    throw new TypeError("createProfileInferenceProvider: resolve (the one resolution function) is required — no parallel path");
  }
  if (evaluateEntry != null && typeof evaluateEntry !== "function") {
    throw new TypeError("createProfileInferenceProvider: evaluateEntry (the fallback walk's per-entry enforcement seam) must be a function when given — no parallel enforcement path");
  }
  if (!provenance || typeof provenance.record !== "function") {
    throw new TypeError("createProfileInferenceProvider: provenance service required — every inference is recorded");
  }
  if (endpoints != null && typeof endpoints.findOne !== "function") {
    throw new TypeError("createProfileInferenceProvider: endpoints (the endpoint store of record) must carry findOne when given — the backup entries' fire-time capability filtering resolves through it");
  }
  // PORCH-280 (pair 15): the context measurement seam — the assembled
  // request measures HERE (the final provider payload inspection), once
  // per ride, before the per-class provider answers. The service reads
  // the turn-composition plan plus this measure at the settle. Absent →
  // nothing measures (the graceful pattern every seam option carries).
  if (contextBudget != null && typeof contextBudget.recordRequest !== "function") {
    throw new TypeError("createProfileInferenceProvider: contextBudget (the ContextBudgetService of record) must carry recordRequest when given");
  }
  // PORCH-283 (pair 15 amendment): the window-bound seams — scopeRows
  // (the one store's session rows for the assembled payload's scope) and
  // budgetFor (the member's live budget) — clip the composed window at
  // THIS seam. Absent → the runtime's own bounded window rides untouched
  // (the graceful pattern every seam option carries).
  if (windowBound != null && (typeof windowBound.scopeRows !== "function" || typeof windowBound.budgetFor !== "function")) {
    throw new TypeError("createProfileInferenceProvider: windowBound must carry scopeRows and budgetFor when given");
  }
  const classes = Object.keys(providers ?? {});
  for (const providerClass of classes) {
    if (!PROVIDER_CLASSES.includes(providerClass)) {
      throw new TypeError(`createProfileInferenceProvider: unknown provider class "${providerClass}" (the engine's three compute classes)`);
    }
  }
  // PORCH-305: the backup walk's fire-time capability filter — a declared
  // capability serves through an entry exactly when that entry's provider
  // DEMONSTRATES it against the endpoint record's own discovered learning
  // (PORCH-251; never guessed, honest zero stays zero). Native entries ride
  // the platform's own runtime, which demonstrates directly.
  const entryDemonstratesVision = async (entry) => {
    if (!endpoints) return false;
    const row = await endpoints.findOne({ _id: entry.endpointRef });
    const learned = row?.modelCapabilities?.[entry.modelId];
    return Array.isArray(learned) && learned.includes("vision");
  };

  return {
    name: PROFILE_PROVIDER_NAME,
    providerClasses: [...PROVIDER_CLASSES],
    async complete(request) {
      const memberId = request?.memberId;
      if (typeof memberId !== "string" || memberId.length === 0) {
        throw fail("E_VALIDATION", "Every inference call carries the acting member's identity.");
      }
      const agentType = (agentTypeFor ? await agentTypeFor(memberId) : null) ?? AGENT_TYPE_HOUSEHOLD_MEMBER;
      const resolution = await resolve({ memberId, agentType });
      if (resolution.state === "unassigned") {
        throw fail("E_PROFILE_UNASSIGNED", resolution.reason);
      }
      if (resolution.state === "unavailable") {
        throw fail("E_PROFILE_UNAVAILABLE", resolution.reason);
      }
      if (resolution.state === "parental-blocked") {
        throw fail("E_PARENTAL_BLOCKED", resolution.reason);
      }

      const ride = async (profile, context = null) => {
        const provider = providers?.[profile.providerClass];
        if (!provider || typeof provider.complete !== "function") {
          const message = `No provider implementation is configured for this profile's class (${profile.providerClass}) — naming the state, never degrading silently.`;
          await recordDegraded(provenance, request, profile, message);
          throw typed("E_PROVIDER_UNCONFIGURED", message);
        }
        // PORCH-283 (pair 15 amendment, Brian Dec 19, 2026): the
        // active-window composition bound of record — the window the turn
        // composes clips HERE, at the final assembled payload (assembly
        // discipline at the seam; the runtime library stays untouched).
        // The ruled shape: the current topic only (the payload's own
        // [Memory] scope line names the session and topic of record; the
        // one store's trailing run scopes the keep), at most the last 20
        // messages of that topic (tool rows and results riding inside
        // that set), bounded further by the member's budget cap
        // (oldest-first within the set) and any window allotment the
        // owner set. Prior topics ride as summaries only — the [Memory]
        // carry, untouched here. A bound-resolution failure never errors
        // the turn: the window rides the runtime's own bounded assembly
        // untouched (the graceful pattern every seam option carries).
        let requestMessages = Array.isArray(request.messages) ? request.messages : [];
        // The clip gates on the chat window's own size (a runtime
        // machinery ride — the drift evaluator, boundary scan, title and
        // checkpoint audits — composes a system+user payload and never
        // clips; the member conversation's window rides system + the
        // bounded window). A 2-row payload has no window to bound.
        if (windowBound && requestMessages.length > 2) {
          try {
            const system = typeof requestMessages[0]?.content === "string" ? requestMessages[0].content : "";
            const scope = assembledScopeOf(system);
            const rows = scope ? await windowBound.scopeRows(memberId, scope.session) : null;
            const trailing = scope && Array.isArray(rows) ? trailingTopicRowCount(rows, scope.topic) : null;
            const budget = await windowBound.budgetFor(memberId);
            const allotment = typeof windowBound.windowAllotmentFor === "function" ? await windowBound.windowAllotmentFor(memberId) : null;
            const maxRows =
              typeof allotment === "number" && allotment >= 1 ? Math.min(ACTIVE_WINDOW_BOUND_MESSAGES, Math.floor(allotment)) : ACTIVE_WINDOW_BOUND_MESSAGES;
            requestMessages = clipAssembledWindow({
              messages: requestMessages,
              maxRows,
              trailingTopicRows: trailing != null && trailing > 0 ? trailing : null,
              budgetCap: budget,
            }).messages;
          } catch {
            // Never fatal on a turn (see above).
          }
        }
        // The seam request the per-class provider receives: identity rides every
        // call, plus the profile's inference context (model, and the endpoint
        // REFERENCE only — refs resolve in the server's secrets handling).
        // PORCH-209: the turn's vision payload rides ONLY when the resolved
        // profile declares image input (visionInput). A non-vision profile
        // receives no media structurally and carries the loop's plain
        // "can't take a look" direction instead — the model is never handed
        // pixels it cannot accept, and never answers silently.
        const turnMedia = Array.isArray(request.media) ? request.media : [];
        const mediaAccepted = turnMedia.length > 0 && profile.visionInput === true;
        const call = {
          memberId: request.memberId,
          sessionId: request.sessionId ?? null,
          messages: mediaAccepted
            ? requestMessages
            : turnMedia.length > 0
              ? [...requestMessages, { role: "system", content: NON_VISION_MEDIA_DIRECTIVE }]
              : requestMessages,
          tools: request.tools ?? [],
          ...(mediaAccepted ? { media: turnMedia } : {}),
          modelId: profile.modelId,
          endpointRef: profile.endpointRef ?? null,
          profileId: profile._id,
          // Streaming pass-through (the seam's optional onToken): the per-class
          // provider MAY stream deltas; provenance still records once per ride
          // on the settled response.
          ...(typeof request.onToken === "function" ? { onToken: request.onToken } : {}),
          // PORCH-181: the turn's abort signal and the provider-retry
          // reporter ride every inference call — the abort seam carries
          // through the router to the wire, and a retry reports into the
          // turn's activity family, never silently.
          ...(request.signal ? { signal: request.signal } : {}),
          ...(typeof request.onRetry === "function" ? { onRetry: request.onRetry } : {}),
        };
        // The never-silent carry: an aborted call stops here (the abort is
        // the member's stop, not a degradation) — no provenance row for a
        // ride that never composed, never an E_PROVIDER_DEGRADED standing
        // where the member stopped their own agent's turn.
        // PORCH-280 (pair 15): the FINAL assembled-request measure rides
        // here — the provider payload inspection (the whole request, the
        // system prefix with its runtime sections, the window, and the
        // turn's active message), one shared estimator. The measurement
        // never leaves the hub (internal processing, never a new egress
        // class).
        if (contextBudget) {
          try {
            contextBudget.recordRequest(request.memberId, call.messages);
          } catch {
            // A measurement failure never errors the turn: the gauge just
            // keeps the last measured summary (never silent, never fatal).
          }
        }
        const response = await provider.complete(call);
        if (response?.aborted && request.signal?.aborted) {
          // The never-silent carry: an aborted call stops here (the abort is
          // the member's stop, not a degradation) — no provenance row for a
          // ride that never composed, never an E_PROVIDER_DEGRADED standing
          // where the member stopped their own agent's turn.
          return {
            text: typeof response.text === "string" ? response.text : "",
            modelId: response?.modelId ?? profile.modelId ?? null,
            providerClass: profile.providerClass,
            profileId: profile._id,
            aborted: true,
          };
        }
        const modelId = response?.modelId ?? profile.modelId ?? null;
        const at = now();
        await provenance.record({
          memberId: request.memberId,
          sessionId: call.sessionId,
          profile,
          providerName: provider.name,
          providerClass: profile.providerClass,
          modelId,
          fallback: context,
        });
        const line = context
          ? `profiles: ${request.memberId} rode fallback profile ${profile.name} (${profile.providerClass}) model ${modelId ?? "unspecified"} — primary provider down, fallback explicitly configured`
          : `profiles: ${request.memberId} rode profile ${profile.name} (${profile.providerClass} model ${profile.modelId}) — profile ${profile._id}`;
        if (log) log(request.memberId, line);
        return { ...response, text: response?.text ?? "", providerClass: profile.providerClass, modelId, profileId: profile._id, at };
      };

      const primary = resolution.profile;
      try {
        return await ride(primary);
      } catch (error) {
        // Already a typed, named domain verdict — rethrow unchanged; the
        // typed paths name and record their own states.
        if (error?.code) throw error;

        // PORCH-305: the ordered fallback walk. The degraded primary attempt
        // ALWAYS lands its provenance row first (hop row 1), then the
        // primary's own declared backup entries walk IN ORDER: each entry
        // {providerClass, modelId, endpointRef} is typed like the primary —
        // it never references another profile (PORCH-305's rework of
        // record), rides its own provider class and endpoint selection from
        // the endpoint store of record, and the first responder serves
        // provenance-marked as a fallback with the full hop ledger.
        // Bounded (ac-6): only this primary's own ordered list, walked once,
        // with no recursion and nothing to re-enter — entries reference no
        // set of their own, so the walk can never loop. Nothing invents an
        // answer.
        const reason = `This profile's provider (${primary.providerClass} model ${primary.modelId}) could not answer: ${String(error?.message ?? "unreachable")}`;
        await recordDegraded(provenance, request, primary, reason);

        const set = Array.isArray(primary.fallbackEntries) ? primary.fallbackEntries : [];
        // An empty set is the shipped never-silent degraded state, unchanged:
        // the degradation is recorded and rethrown — no invented default.
        if (set.length === 0) {
          throw fail("E_PROVIDER_DEGRADED", reason);
        }
        const hops = [];
        for (const entry of set) {
          const entryPosition = set.indexOf(entry);
          const entryProfile = {
            _id: `backup_${entryPosition}`,
            name: `${entry.modelId} (${entry.providerClass})`,
            providerClass: entry.providerClass,
            modelId: entry.modelId,
            endpointRef: entry.endpointRef ?? null,
            // Capability filtering (the rework's law of record): a declared
            // capability serves through a backup entry exactly when that
            // entry's provider demonstrates it at fire time — the entry's
            // endpoint record's own learning (PORCH-251's discovered
            // capabilities, never guessed) must demonstrate vision before
            // this hop receives the turn's media. Native entries ride the
            // platform's own runtime, which demonstrates directly. An empty
            // learning is the honest zero: the hop composes text, never
            // pixels.
            visionInput: primary.visionInput === true
              && (entry.providerClass === "native-mlx" || (await entryDemonstratesVision(entry))),
          };
          const verdict = evaluateEntry ? await evaluateEntry({ memberId, entry }) : { permitted: true };
          if (verdict?.permitted === false) {
            hops.push({ profileId: entryProfile._id, profileName: entryProfile.name, disposition: "skipped", reason: verdict.reason });
            await recordDegraded(provenance, request, entryProfile, `Skipped — ${verdict.reason}`);
            continue;
          }
          try {
            return await ride(entryProfile, {
              profileId: entryProfile._id,
              profileName: entryProfile.name,
              reason: `The primary profile (${primary.name}) could not answer: ${String(error?.message ?? "unreachable")}`,
              hops,
            });
          } catch (entryError) {
            const entryReason = `The backup (${entryProfile.name}) also could not answer: ${String(entryError?.message ?? "unreachable")}`;
            hops.push({ profileId: entryProfile._id, profileName: entryProfile.name, disposition: "down", reason: entryReason });
            await recordDegraded(provenance, request, entryProfile, `Down — ${entryReason}`);
          }
        }
        // The walk is exhausted: the honest degraded state names EVERY
        // attempt and its reason — the primary and every hop — and nothing
        // invents an answer.
        const hopList = hops.map((hop) => `“${hop.profileName}” (${hop.disposition}): ${hop.reason}`).join(" ");
        const full = `The fallback walk tried every configured backup and none could answer. The primary attempt (${primary.name}): ${reason}. Every hop: ${hopList}.`;
        await recordDegraded(provenance, request, primary, full);
        throw fail("E_PROVIDER_DEGRADED", full);
      }
    },
  };
}

async function recordDegraded(provenance, request, profile, reason) {
  await provenance.record({
    memberId: request.memberId,
    sessionId: request.sessionId ?? null,
    profile,
    providerName: null,
    providerClass: profile.providerClass,
    modelId: null,
    degraded: { reason },
  });
}

function defaultNow() {
  return new Date().toISOString();
}
