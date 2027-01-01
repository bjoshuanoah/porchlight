// PORCH-150: the Agent tab's pure half — copy and shape helpers only.
// Every profile rule of record (provider classes, endpointRef law,
// memberSelectable availability, the assignment targets) is enforced
// hub-side in @porchlight/agent's own services; this model NEVER
// re-enforces it ("no parallel enforcement, ever"). Its job is honest
// presentation: label the three compute classes, shape the wire payloads
// exactly as the routes carry them, and name the member-facing states the
// hub already resolved — the never-silent law rendered, not enforced.

/** The engine's compute classes of record (PORCH-I-009 TS 1 family; PORCH-305
 * adds the owner-connected Big-3 provider, OAuth). */
export const PROVIDER_CLASSES = ["native-mlx", "openai-spec", "local-server", "connected-oauth"];

/** The classes an admin-hand-added endpoint record can carry — the
 * connected-oauth endpoint rows land ONLY through the owner's connect flow
 * (PORCH-305's connected section), never through the manual add form, so the
 * add/edit forms enumerate these three: a profile's primary class and every
 * backup entry stay typed from PROVIDER_CLASSES. */
export const ENDPOINT_CLASSES = ["native-mlx", "openai-spec", "local-server"];

export function providerClassLabel(providerClass) {
  const labels = {
    "native-mlx": "Native on-device (MLX)",
    "openai-spec": "OpenAI-spec endpoint",
    "local-server": "Ollama-class server (local or Ollama Cloud)",
    "connected-oauth": "Connected provider (OAuth)",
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
 * learning, "hand" otherwise (never guessed) — and PORCH-305's ordered
 * backup ENTRIES (provider/model/endpoint choices typed like the primary,
 * never profile references — those retired through the conversion review,
 * never resubmitted). */
export function candidatePayload({ name, candidate, modelId, memberSelectable = true, endpointRef, visionInput = false, capabilitySource = "hand", fallbackEntries = [] }) {
  return {
    name,
    providerClass: candidate?.providerClass ?? "",
    modelId,
    endpointRef: endpointRef ?? null,
    memberSelectable,
    visionInput: Boolean(visionInput),
    capabilitySource: capabilitySource === "discovered" ? "discovered" : "hand",
    fallbackEntries: fallbackEntriesPayload(fallbackEntries),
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

/* ---- PORCH-281 → PORCH-305: the ordered backup ENTRIES ------------------- */

/**
 * Entry presence law (PORCH-305): a control row is ready to submit when it
 * names a class of record and a model, and — for every class except
 * native-mlx — an endpoint record it resolves against. PRESENCE ONLY: every
 * deeper law (the endpoint record's existence, duplicates, reachability,
 * posture) is the hub's own and its refusal renders verbatim — this model
 * never re-enforces it.
 */
export function fallbackEntryReady(entry) {
  const providerClass = String(entry?.providerClass ?? "");
  if (!PROVIDER_CLASSES.includes(providerClass)) return false;
  if (String(entry?.modelId ?? "").trim().length === 0) return false;
  if (providerClass === "native-mlx") return true;
  return String(entry?.endpointRef ?? "").trim().length > 0;
}

/**
 * The payload helper: the ordered control rows shape exactly as the wire
 * carries them — an ordered array of {providerClass, modelId, endpointRef}
 * entries typed like the primary. Backups no longer point at other profiles
 * (PORCH-305): a stored profile-reference shape rides the conversion review,
 * never this editor. An empty endpointRef and a missing one both ride null —
 * the native entries' shape of record. Shaping only: the hub validates every
 * entry and its refusal renders verbatim.
 */
export function fallbackEntriesPayload(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return null;
      const endpointRef = row.endpointRef == null || String(row.endpointRef) === "" ? null : String(row.endpointRef);
      return { providerClass: String(row.providerClass ?? ""), modelId: String(row.modelId ?? "").trim(), endpointRef };
    })
    .filter(Boolean);
}

/**
 * One reorder on the ordered entries: the row at the given index moves one
 * place in the given direction, boundaries hold. Pure control mechanics —
 * never validation.
 */
export function moveFallbackRow(rows, index, delta) {
  if (!Array.isArray(rows)) return [];
  const list = [...rows];
  const from = Number(index);
  if (!Number.isInteger(from) || from < 0 || from >= list.length) return list;
  const to = from + delta;
  if (to < 0 || to >= list.length) return list;
  const [row] = list.splice(from, 1);
  list.splice(to, 0, row);
  return list;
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
  if (!ENDPOINT_CLASSES.includes(providerClass)) return false;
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

/* ---- PORCH-332: the composed Inference surface helpers ------------------- */

/**
 * The runtime badge label of a connection row (presentation only — the
 * wizard's provider rows and the Providers tab rows carry it as their
 * secondary word: MLX, Ollama, OpenAI-spec, or the connected provider's
 * own runtime name). Never a URL, never a credential reference.
 */
export function runtimeLabel(providerClass, connectedProvider = "") {
  if (providerClass === "native-mlx") return "MLX";
  if (providerClass === "local-server") return "Ollama";
  if (providerClass === "openai-spec") return "OpenAI-spec";
  if (providerClass === "connected-oauth") {
    const provider = String(connectedProvider ?? "").toLowerCase();
    if (provider.includes("openai")) return "Codex";
    if (provider.includes("anthropic")) return "Claude";
    if (provider.includes("xai") || provider.includes("grok")) return "Grok";
    return "OAuth account";
  }
  return "Unknown runtime";
}

/**
 * The Local/Cloud grouping of a connection row — presentation only (zero
 * new machinery, zero re-enforcement): a connected account or an endpoint
 * carrying an API-key credential renders under Cloud ("Connected account"
 * / "API key"), the hub's own runtime and the household-network servers
 * render under Local. Never rendered as an address; the address never
 * leaves the hub's own admin view.
 */
export function connectionGroup(endpoint) {
  if (endpoint?.providerClass === "connected-oauth") return "Cloud";
  if (endpoint?.credentialRef) return "Cloud";
  if (endpoint?.providerClass === "openai-spec") return "Cloud";
  return "Local";
}

/** The row sub-label beneath the connection name (family language only). */
export function connectionSubLabel(endpoint) {
  if (endpoint?.providerClass === "native-mlx") return "On this hub";
  if (endpoint?.providerClass === "connected-oauth") return "Connected account";
  if (endpoint?.credentialRef) return "API key";
  return "On your network";
}

/**
 * The connection display name of record for a profile row or a picker
 * candidate: the endpoint record's name (the connection's own display
 * name — "Mac Studio", "Ollama Cloud", "OpenAI (Codex)"), never a URL and
 * never an internal credential reference; native classes render "This hub";
 * a reference that no longer resolves renders the honest unknown.
 */
export function providerDisplayName(providerClass, endpointRef, endpoints = []) {
  if (providerClass === "native-mlx") return "This hub";
  const endpoint = (Array.isArray(endpoints) ? endpoints : []).find((row) => row?._id === endpointRef);
  return endpoint?.name ?? null;
}

/**
 * The client-side profile-list search: plain text over the profile name,
 * the exact model id, and the provider connection display name. Pure
 * filter over the already-read projection — no new read seam.
 */
export function profileMatches(profile, endpoints, text) {
  const needle = String(text ?? "").trim().toLowerCase();
  if (!needle) return true;
  const provider = providerDisplayName(profile?.providerClass, profile?.endpointRef, endpoints) ?? "";
  return [profile?.name, profile?.modelId, provider].some((field) =>
    String(field ?? "").toLowerCase().includes(needle));
}

/**
 * The connected provider's family-language display name (presentation
 * only): the hub's stored provider key renders as the provider's own name.
 * Unknown keys render verbatim — nothing invented.
 */
export function providerDisplayLabel(provider) {
  if (!provider) return null;
  const map = { openai: "OpenAI", anthropic: "Anthropic", xai: "xAI" };
  return map[String(provider).toLowerCase()] ?? String(provider);
}
