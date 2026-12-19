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
 *    profile's own declared fallback set (`fallbackProfileRefs`, PORCH-281).
 *    The set is an ordered walk over the profile store of record ONLY (the
 *    primary itself excluded, never a typed model id, never an endpoint
 *    picker): each entry resolves the acting member's enforcement first
 *    (the injected evaluateEntry — parental narrowing only; availability
 *    never gates an admin-configured fallback fire), an excluded entry is
 *    skipped with its provenance row, a down entry advances the walk with
 *    its provenance row, the first responder serves provenance-marked as a
 *    fallback, and an exhausted walk lands the honest degraded state naming
 *    every attempt and its reason — nothing invents an answer. The walk is
 *    bounded: only the primary's own declared set, never re-entering
 *    assignment resolution or another profile's set.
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
 *     family: native MLX, OpenAI-spec, local server) injected by the hub;
 *     the resolved profile's modelId (and endpointRef reference, where one
 *     exists) rides the request as inference context.
 *   provenance: import("../services/provenance.service.js").ProvenanceService,
 *   profiles: import("../services/profiles.service.js").ProfileService,
 *     The profile store of record — the fallback walk's entries (the
 *     primary profile's `fallbackProfileRefs`, PORCH-281) resolve through
 *     it, never a typed model id, never an endpoint picker.
 *   evaluateEntry?: ({ memberId: string, profile: object }) =>
 *     Promise<{ permitted: boolean, reason?: string }> | null,
 *     The fallback walk's per-entry enforcement seam (PORCH-281) — the
 *     resolution service's evaluateFallbackEntry. The acting member's
 *     parental narrowing is the ONLY gate: an excluded entry is skipped
 *     (its provenance row lands, the walk advances); memberSelectable
 *     (availability) NEVER gates an admin-configured fallback fire.
 *     Required to be a function when provided.
 *   agentTypeFor?: (memberId: string) => string | Promise<string>,
 *   log?: (memberId: string, line: string) => void,
 *     The member-tagged log sink — the hub wires runtime.logLine here, and
 *     the profile identity lands in the agent's EXISTING inference logs.
 *   now?: () => string,
 * }}
 */
export function createProfileInferenceProvider({ resolve, providers, provenance, profiles, evaluateEntry = null, agentTypeFor = null, log = null, now = defaultNow, contextBudget = null, windowBound = null }) {
  if (typeof resolve !== "function") {
    throw new TypeError("createProfileInferenceProvider: resolve (the one resolution function) is required — no parallel path");
  }
  if (evaluateEntry != null && typeof evaluateEntry !== "function") {
    throw new TypeError("createProfileInferenceProvider: evaluateEntry (the fallback walk's per-entry enforcement seam) must be a function when given — no parallel enforcement path");
  }
  if (!provenance || typeof provenance.record !== "function") {
    throw new TypeError("createProfileInferenceProvider: provenance service required — every inference is recorded");
  }
  if (!profiles || typeof profiles.get !== "function") {
    throw new TypeError("createProfileInferenceProvider: profiles service required — the configured fallback resolves through the store of record");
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

        // PORCH-281: the ordered fallback walk. The degraded primary attempt
        // ALWAYS lands its provenance row first (hop row 1), then the
        // primary's own declared set walks IN ORDER: each entry resolves the
        // acting member's enforcement first (parental narrowing only —
        // availability never gates an admin-configured fallback fire), an
        // excluded entry is skipped with its row, a down entry advances the
        // walk, and the first responder serves provenance-marked as a
        // fallback with the full hop ledger. Bounded: only this primary's
        // own set — never re-entering assignment resolution or another
        // profile's set. Nothing invents an answer.
        const reason = `This profile's provider (${primary.providerClass} model ${primary.modelId}) could not answer: ${String(error?.message ?? "unreachable")}`;
        await recordDegraded(provenance, request, primary, reason);

        const set = Array.isArray(primary.fallbackProfileRefs) ? primary.fallbackProfileRefs : [];
        // An empty set is the shipped never-silent degraded state, unchanged:
        // the degradation is recorded and rethrown — no invented default.
        if (set.length === 0) {
          throw fail("E_PROVIDER_DEGRADED", reason);
        }
        const hops = [];
        for (const ref of set) {
          const entryProfile = await profiles.get(ref);
          if (!entryProfile) {
            // The entry's profile record is gone: the honest row names the
            // state (a minimal shape keeps recordDegraded working), the walk
            // advances — never silent, never invented.
            const hopReason = "The fallback profile does not exist.";
            hops.push({ profileId: ref, profileName: ref, disposition: "down", reason: hopReason });
            await recordDegraded(provenance, request, { _id: ref, name: ref, providerClass: "unknown" }, `Down — ${hopReason}`);
            continue;
          }
          const verdict = evaluateEntry ? await evaluateEntry({ memberId, profile: entryProfile }) : { permitted: true };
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
            const entryReason = `The fallback entry (${entryProfile.name}) also could not answer: ${String(entryError?.message ?? "unreachable")}`;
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
