// PORCH-150: the Agent tab's pure half — copy and shape helpers only.
// Every profile rule of record (provider classes, endpointRef law,
// memberSelectable availability, the assignment targets) is enforced
// hub-side in @porchlight/agent's own services; this model NEVER
// re-enforces it ("no parallel enforcement, ever"). Its job is honest
// presentation: label the three compute classes, shape the wire payloads
// exactly as the routes carry them, and name the member-facing states the
// hub already resolved — the never-silent law rendered, not enforced.

/** The engine's three compute classes (PORCH-I-009 TS 1 family). */
export const PROVIDER_CLASSES = ["native-mlx", "openai-spec", "local-server"];

export function providerClassLabel(providerClass) {
  const labels = {
    "native-mlx": "Native on-device (MLX)",
    "openai-spec": "OpenAI-spec endpoint",
    "local-server": "Ollama-class server (local or Ollama Cloud)",
  };
  return labels[providerClass] ?? String(providerClass ?? "Unknown class");
}

/**
 * Create-form gating: field presence only — a submit button disables until
 * the fields the route requires carry text. Whether an endpointRef is legal
 * is the server's law (a REFERENCE into the server's secrets handling, never
 * an address; native classes carry none); the form just hides the field for
 * native classes and the server's own refusal renders verbatim. The field
 * itself stays optional — adding a requirement here would be a second,
 * client-side enforcement of the hub's law.
 */
export function profileFormReady(draft) {
  const name = String(draft?.name ?? "").trim().length > 0;
  const modelId = String(draft?.modelId ?? "").trim().length > 0;
  return name && modelId && PROVIDER_CLASSES.includes(draft?.providerClass);
}

/**
 * PORCH-162 discovery-led gating: an advanced hand-entry draft is ready when
 * the name and the hand-typed model carry text (and the class is one of the
 * engine's compute classes) — presence only; hub-side law enforcement is
 * never duplicated here.
 */
export function advancedFormReady(draft) {
  return profileFormReady(draft);
}

/**
 * The discovery scan payload the create flow renders: candidates (picked and
 * model-chosen) and unreachable rows are separate — the never-silent law
 * keeps a stopped-answering service visible with its reason rather than
 * quietly dropped from the list.
 */
export function discoveryShape(result) {
  return {
    candidates: Array.isArray(result?.candidates) ? result.candidates : [],
    unreachable: Array.isArray(result?.unreachable) ? result.unreachable : [],
    at: result?.at ?? null,
  };
}

/** The capability learning the probe earned for a picked model (an empty or
 * missing entry: the model's protocol revealed nothing learnable — honest
 * zero, never guessed). */
export function learnedCapabilities(candidate, modelId) {
  const learned = candidate?.modelCapabilities?.[modelId];
  return Array.isArray(learned) ? learned : [];
}

/** A picked candidate yields the define payload: provider class and model
 * from the discovered list, endpoint REFERENCE from the confirmed endpoint
 * (never the address), the availability default, the declaration
 * provenance — "discovered" when the define flow pre-filled from the probe's
 * learning, "hand" otherwise (never guessed) — and PORCH-281's ordered
 * fallback set (profile references, never a typed model id or an endpoint
 * reference). */
export function candidatePayload({ name, candidate, modelId, memberSelectable = true, endpointRef, visionInput = false, capabilitySource = "hand", fallbackProfileRefs = [] }) {
  return {
    name,
    providerClass: candidate?.providerClass ?? "",
    modelId,
    endpointRef: endpointRef ?? null,
    memberSelectable,
    visionInput: Boolean(visionInput),
    capabilitySource: capabilitySource === "discovered" ? "discovered" : "hand",
    fallbackProfileRefs: fallbackSetPayload(fallbackProfileRefs),
  };
}

/**
 * The assignment payload exactly as POST /agent/assignments carries it:
 * exactly one target — an agent type or a member. The hub refuses anything
 * else (E_ASSIGNMENT_TARGET_INVALID); this only shapes the wire.
 */
export function assignmentPayload(target, profileId) {
  if (target?.agentType) return { target: { agentType: String(target.agentType) }, profileId };
  if (target?.memberId) return { target: { memberId: String(target.memberId) }, profileId };
  return { target: {}, profileId };
}

/**
 * PORCH-162 naming law: the internal schema key ('household-member') never
 * renders as user-facing vocabulary — every surface names the member's agent
 * the member-friendly way. Wire keys stay stable; labels are human.
 */
export const MEMBER_AGENT_TYPE_LABEL = "Personal agents (per member)";

export function agentTypeLabel(agentType) {
  return agentType === "household-member" ? MEMBER_AGENT_TYPE_LABEL : String(agentType ?? "Unknown agent type");
}

/** PORCH-159 DID visibility law: an assignment row names its member, never
 * the identity reference; names resolve against the directory rows the
 * surface holds (the assignments screen passes the did→name table). When the
 * member has named their agent, the row names the agent too (the member's
 * chosen name is the top-level name of record). */
export function assignmentTargetLabel(target, names = null, fallback = "A family member", agentName = null) {
  if (target?.agentType) return agentTypeLabel(target.agentType);
  if (target?.memberId) {
    const name = (Array.isArray(names) ? names.find((row) => row?.did === target.memberId)?.name : names?.get?.(target.memberId)) || fallback;
    return agentName ? `Member · ${name} — “${agentName}”` : `Member · ${name}`;
  }
  return "Unknown target";
}

/** PORCH-162 reopen ruling (Brian, Nov 29, 2026): the owner must be able to
 * assign a withheld LLM profile to themselves. Composition law of record
 * (PRD 2): the availability gate is on member self-selection and
 * member-facing availability, never on the admin's own assignment power —
 * and a self-assignment made through the admin surface IS that power, so
 * the assignment target picker must offer the acting member's own row.
 * The hub's member name-search excludes self by design (the
 * mention-composer law: you never mention yourself), so the surface carries
 * the self row itself. Pure: the write resolves the did hub-side; nothing
 * here renders a DID.
 * @param {Array<{did?: string|null, name?: string|null, role?: string|null}>|null} members
 * @param {{did: string, name?: string|null, role?: string|null}|null} selfRow
 */
export function assignmentPickerCandidates(members, selfRow = null) {
  const candidates = (Array.isArray(members) ? members : [])
    .filter((row) => row?.did && row.did !== selfRow?.did)
    .map((row) => ({ did: row.did, name: row?.name ?? null, role: row?.role ?? null }));
  if (selfRow?.did) candidates.unshift({ did: selfRow.did, name: selfRow?.name ?? null, role: selfRow?.role ?? null });
  return candidates;
}

/** The assignment rows' name-resolution table also carries self, so the
 * admin's own assignment renders their name — never the family-language
 * fallback, never a DID. Same shape contract as the picker roster above. */
export function assignmentNameRows(members, selfRow = null) {
  return assignmentPickerCandidates(members, selfRow);
}

/**
 * The member-facing card copy per the hub's own resolution state
 * (memberModelView): the running model and its class named, every earned
 * state (degraded, unassigned, parental-blocked, unavailable) named with
 * the hub's own reason — never a silent fallback.
 */
export function memberStateCopy(view) {
  const v = view ?? {};
  const state = v.state ?? "unavailable";
  if (state === "running") {
    return {
      tone: "success",
      line: `Running ${v.model?.modelId} — ${providerClassLabel(v.model?.providerClass)}`,
      reason: null,
    };
  }
  if (state === "degraded") {
    return {
      tone: "warning",
      line: v.model?.modelId
        ? `Degraded — ${providerClassLabel(v.model?.providerClass)} could not answer`
        : "Degraded — the assigned profile's provider could not answer",
      reason: v.reason ?? null,
    };
  }
  if (state === "parental-blocked") {
    return {
      tone: "info",
      line: "Family settings choose this agent's model",
      reason: v.reason ?? "Your family settings do not include this model profile.",
    };
  }
  if (state === "unassigned") {
    return {
      tone: "info",
      line: "No model assigned yet",
      reason: v.reason ?? "No model profile is assigned — there is no silent default model.",
    };
  }
  return {
    tone: "warning",
    line: "This agent's model is not available right now",
    reason: v.reason ?? null,
  };
}

/** A choice is member-visible only when there is a real choice to make. */
export function memberModelChoiceVisible(profiles) {
  return Array.isArray(profiles) && profiles.length > 1;
}

/**
 * The narrowing dialog's options ARE the parent's available set: the rows
 * the hub's member-facing list already serves (memberSelectable enforced
 * server-side — a withheld profile is not in the list by construction, and
 * this model never re-adds one). Narrowing payload: ids among those rows
 * only, in list order, no duplicates — wire shaping, not enforcement.
 */
export function narrowingPayload(profiles, picks) {
  const allowed = new Set((Array.isArray(profiles) ? profiles : []).map((p) => String(p?.profileId)));
  const picked = new Set((Array.isArray(picks) ? picks : []).map(String));
  return (Array.isArray(profiles) ? profiles : []).map((p) => String(p?.profileId)).filter((id) => allowed.has(id) && picked.has(id));
}

/* ---- PORCH-281: the ordered fallback set (backup models) ----------------- */

/**
 * The fallback-set control's candidate list: the admin profile list of
 * record minus the profile the set belongs to (a set never names its own
 * profile — self excluded; a define flow without a stored profile id
 * excludes nothing). Presentation only: the hub validates every write.
 */
export function fallbackCandidates(profiles, selfId = null) {
  return (Array.isArray(profiles) ? profiles : [])
    .filter((profile) => Boolean(profile?._id) && profile._id !== selfId);
}

/**
 * The payload helper: the ordered control rows shape exactly as the wire
 * carries them — an ordered array of InferenceProfile references (ids).
 * Never a typed model id, never an endpoint reference: each entry resolves
 * its own provider/endpoint hub-side. Rows ride strings as-is; profile
 * objects reduce to their id; blank entries fall out (wire shaping, never
 * validation — duplicates and cycles refuse hub-side).
 */
export function fallbackSetPayload(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => (typeof row === "string" ? row : String(row?._id ?? row?.profileId ?? "")))
    .filter(Boolean);
}

/**
 * One reorder on the ordered rows: the ref moves one place in the given
 * direction, boundaries hold. Pure control mechanics — never validation.
 */
export function moveFallbackRow(rows, ref, delta) {
  const list = Array.isArray(rows) ? rows : [];
  const index = list.indexOf(ref);
  const target = index + delta;
  if (index === -1 || target < 0 || target >= list.length) return list;
  const next = [...list];
  next.splice(index, 1);
  next.splice(target, 0, ref);
  return next;
}

/**
 * The ordered row's honest label: name · model · provider class. Privacy
 * law: names/ids/classes only — never an endpoint, never a host, never a
 * token (each entry's provider resolves hub-side).
 */
export function fallbackRowLabel(profile) {
  return `${profile?.name ?? "Unknown backup"} · ${String(profile?.modelId ?? "")} · ${providerClassLabel(profile?.providerClass)}`;
}

/* ---- PORCH-164: LLM Settings endpoint management ------------------------- */

/**
 * Endpoint-draft gating: field presence only — the hub's laws (the address
 * is an http(s) URL, native classes carry none, the credential is optional
 * and lands as a secret ref) are enforced hub-side and never duplicated
 * here. A native-class draft is ready without an address; any network class
 * needs the address to submit.
 */
export function endpointFormReady(draft) {
  const providerClass = String(draft?.providerClass ?? "");
  if (!PROVIDER_CLASSES.includes(providerClass)) return false;
  if (providerClass === "native-mlx") return true;
  return String(draft?.serviceAddress ?? "").trim().length > 0;
}

/** The comma-separated model text shapes exactly as the wire carries it:
 * trimmed, non-empty tokens only — wire shaping, never validation. An array
 * rides through unchanged (the scan candidates carry enumerated lists). */
export function modelsFromText(text) {
  if (Array.isArray(text)) return text.map((model) => String(model).trim()).filter((model) => model.length > 0);
  return String(text ?? "").split(",").map((model) => model.trim()).filter((model) => model.length > 0);
}

/** The live-state copy of an endpoint of record: the hub's own verdict named
 * (reachable/unreachable), with the hub's verbatim reason riding unreachable
 * rows — the never-silent law rendered, not restated. */
export function endpointStateCopy(row) {
  if (row?.state === "unreachable") {
    return { tone: "warning", line: "Unreachable", reason: row?.reason ?? null };
  }
  return { tone: "success", line: "Reachable", reason: null };
}

/** The save verdict copy the add/edit flow renders: an unreachable save is a
 * saved state, never a refusal — the row keeps its named state and the
 * hub's verbatim reason. */
export function endpointSaveCopy(saved) {
  if (saved?.probe?.status === "unreachable") {
    return {
      tone: "warning",
      line: "Saved as unreachable — the hub keeps this endpoint of record with this state.",
      reason: saved?.probe?.reason ?? null,
    };
  }
  return { tone: "success", line: "Saved — the hub reached the endpoint.", reason: null };
}
