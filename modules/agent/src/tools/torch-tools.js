// torch-tools.js — the hub-scoped admin tool families (PORCH-303 ac-3/ac-5,
// PORCH-I-015 pair 1). Every tool rides an EXISTING module service vertical
// through the injected seam of record — no new write path, no sidecar
// surface, no new inference surface (these families never touch inference).
// The registry that executes them is the TorchToolRegistry (the
// registry-seam firewall), and every call lands the module's audit family
// attributed to Torch.
//
// Mutations: propose_admin_action renders the intended action in plain
// language and changes nothing; apply_admin_action executes only on an
// approved, unconsumed approval row whose fingerprint matches — proposal,
// approval, refusal, and refused execution all audit (the approval gate's
// own law carries). PORCH-331: the Lux enablement family rides the same
// gate — lux_state reads the roster projection's verdicts, and
// set_lux_global / set_lux_member propose the owner's global and
// per-member flips (execution rides apply_admin_action only).

/**
 * @param {{
 *   approvals: () => { propose: Function, assertApproval: Function, decide: Function, listApprovals: Function },
 *     The TorchService approval gate lazily wired (the registry builds
 *     before the service that owns the ledger): mutations never bypass
 *     the gate, and the getter resolves the owning service at call time.
 *   audit: import("../services/audit.service.js").AgentAuditService,
 *   verticals?: { hubStatus?() => Promise<object>, bootstrapStatus?() => Promise<object>,
 *     tunnelStatus?() => Promise<object>, llmEndpoints?() => Promise<object>,
 *     luxState?() => Promise<object>, apply: (Function) | null },
 *     The existing service verticals of record, injected by the hub. A
 *     read family without its seam never declares (gates decide existence
 *     — the owner gate's own composition law).
 *   now?: () => string,
 * }} deps
 * @returns {Array} registry-ready tool implementations for TorchToolRegistry
 */
export function createTorchHubTools({ approvals, audit, verticals = {} }) {
	if (typeof approvals !== "function") {
		throw new TypeError("createTorchHubTools: the Torch approval-gate getter is required — mutations never bypass the gate");
	}
	if (!audit || typeof audit.record !== "function") {
		throw new TypeError("createTorchHubTools: the agent audit service is required — tool calls and refusals audit, never silent");
	}
	const tools = [];

	// The hub status read: services, versions, boot state — the ONE health
	// vertical of record, read-only.
	const hubStatus = verticals?.hubStatus;
	if (typeof hubStatus === "function") {
		tools.push({
			name: "hub_status",
			description: "Read the hub's status of record: probe states for Mongo and Redis, the running release and mode, and the hub URL. Read-only.",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			run: async () => {
				const status = await hubStatus();
				return { status: status ?? null };
			},
		});
	}

	// The bootstrap progress read: the setup ledger's step states — the
	// same record the setup surfaces render.
	const bootstrapStatus = verticals?.bootstrapStatus;
	if (typeof bootstrapStatus === "function") {
		tools.push({
			name: "setup_progress",
			description: "Read first-run setup's progress of record: the bootstrap ledger's step states (account, network), resumability, and the last diagnostic. Read-only.",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			run: async () => {
				const status = await bootstrapStatus();
				return { setup: status ?? null };
			},
		});
	}

	// The tunnel read: the persistent tunnel's live bound URL and the LAN
	// bind state — reads only from the existing config plane, never a held
	// copy (the supervisor rewrites the runtime config when the tunnel
	// binds; the config file stays the single source of truth).
	const tunnelStatus = verticals?.tunnelStatus;
	if (typeof tunnelStatus === "function") {
		tools.push({
			name: "tunnel_status",
			description: "Read the tunnel's state of record: the persistent tunnel's currently bound public URL (null when not established since last start) and the LAN bind state. Read-only.",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			run: async () => {
				const status = await tunnelStatus();
				return { tunnel: status ?? null };
			},
		});
	}

	// The model connection read: the endpoint store of record re-probed
	// live — provider, model list, and the test verdict per endpoint. The
	// connect+test verdict rides the SAME store the owner console's LLM
	// Settings surface reads.
	const llmEndpoints = verticals?.llmEndpoints;
	if (typeof llmEndpoints === "function") {
		tools.push({
			name: "model_connections",
			description: "Read the hub's connected inference endpoints of record, re-probed live: name, provider class, models, and each endpoint's reachability verdict and reason. Read-only.",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			run: async () => {
				const status = await llmEndpoints();
				return { modelConnections: status ?? null };
			},
		});
	}

	// The Lux enablement read (PORCH-331): the hub-global state and every
	// member's composed enablement verdict — the merged governance roster
	// projection the owner's AI-settings surface reads, names never DIDs.
	// Read-only, riding the same read seam (no parallel read path).
	const luxState = verticals?.luxState;
	if (typeof luxState === "function") {
		tools.push({
			name: "lux_state",
			description: "Read the Lux enablement state of record: the owner's hub-wide global toggle and every member's composed enablement verdict — the owner's per-member toggle, the member's own self toggle, and the composed open or closed verdict — with member names resolved. Read-only.",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			run: async () => {
				const state = await luxState();
				return { lux: state ?? null };
			},
		});
	}

	// The Lux enablement toggles (PORCH-331): the owner's global toggle and
	// the owner's per-member toggle. Both declare themselves mutating and
	// apply NOTHING here — each proposes through the ONE approval gate (the
	// propose/apply pair above); the approved flip executes through the
	// LuxService owner-side write paths of record in apply_admin_action's
	// vertical dispatch, attributed to the approving principal with Torch's
	// attribution riding in the flip row's actor detail.
	const luxToggle = (name, description, parameters, toDetail) => {
		tools.push({
			name,
			description,
			parameters,
			run: async (args, authority) => {
				const row = await approvals().propose({
					actorDid: authority.actorDid ?? null,
					action: name,
					detail: toDetail(args),
					// PORCH-341: the proposal's originating conversation of
					// record — the wake rides the conversation the proposal
					// was proposed from, never an invented one.
					origin: { conversationId: authority.sessionId ?? null },
				});
				await audit.record({
					type: "torch-tool-call",
					actorIdentityRef: null,
					detail: { tool: name, agent: "Torch (hub admin)", approvalId: row._id },
					outcome: "recorded",
				});
				return { approvalId: row._id, status: row.status, rendered: row.rendered, action: row.action };
			},
		});
	};

	// Gates decide existence: the family declares only where its Lux
	// enablement seam of record is wired (the owner gate's own law).
	if (typeof luxState === "function") {
		luxToggle(
			"set_lux_global",
			"Turn Lux on or off for everyone on the hub — the owner's global toggle for the household's member agents. Mutating: nothing applies here — it proposes the flip in the conversation as an approval control row, and the flip only executes once the owner approves it (then apply_admin_action runs it through the hub's Lux enablement write path).",
			{
				type: "object",
				properties: {
					enabled: { type: "boolean", description: "The state of record to set: true enables Lux, false disables it for everyone." },
				},
				required: ["enabled"],
				additionalProperties: false,
			},
			(args) => ({ enabled: args?.enabled === true }),
		);

		luxToggle(
			"set_lux_member",
			"Turn Lux on or off for ONE member — the owner's per-member toggle from the merged governance roster. Mutating: nothing applies here — it proposes the flip in the conversation as an approval control row, and the flip only executes once the owner approves it (then apply_admin_action runs it through the hub's Lux enablement write path). Exactly that member's surfaces open or close; every other member continues.",
			{
				type: "object",
				properties: {
					memberId: { type: "string", description: "The member key from lux_state's member rows." },
					enabled: { type: "boolean", description: "The state of record to set: true enables Lux, false disables it for this member." },
					memberName: { type: "string", description: "The member's resolved display name from lux_state, for the approval row's plain-language copy." },
				},
				required: ["memberId", "enabled"],
				additionalProperties: false,
			},
			(args) => {
				const detail = { memberId: typeof args?.memberId === "string" ? args.memberId : "", enabled: args?.enabled === true };
				if (typeof args?.memberName === "string" && args.memberName.trim()) detail.memberName = args.memberName.trim();
				return detail;
			},
		);
	}

	// The proposal step of the approval gate: the intended action renders
	// in the conversation (its returned row carries the plain-language
	// copy) and NOTHING changes here.
	tools.push({
		name: "propose_admin_action",
		description: "Propose an administrative change for the owner's approval. Nothing applies — the proposal renders the intended action in plain language in the conversation and waits for the owner's explicit approval before apply_admin_action may run.",
		parameters: {
			type: "object",
			properties: {
				action: { type: "string", description: "The administrative action of record (see apply_admin_action's action list)." },
				justification: { type: "string", description: "Why the change is being proposed, for the owner." },
				detail: { type: "object", description: "The exact change payload of record." },
			},
			required: ["action", "detail"],
		},
		run: async (args, authority) => {
			const row = await approvals().propose({
				actorDid: authority.actorDid ?? null,
				action: args?.action,
				justification: args?.justification ?? null,
				detail: args?.detail ?? {},
				// PORCH-341: the proposal's originating conversation of
				// record — the decision's report turn lands exactly where
				// the proposal was proposed from.
				origin: { conversationId: authority.sessionId ?? null },
			});
			await audit.record({
				type: "torch-tool-call",
				actorIdentityRef: null,
				detail: { tool: "propose_admin_action", agent: "Torch (hub admin)", approvalId: row._id },
				outcome: "recorded",
			});
			return { approvalId: row._id, status: row.status, rendered: row.rendered, action: row.action };
		},
	});

	// The apply step of the approval gate: executes the action through the
	// vertical's existing owner-side service seam, only on an approved,
	// unconsumed, fingerprint-matching approval. Everything else refuses
	// before the seam is reached; outcomes audit.
	tools.push({
		name: "apply_admin_action",
		description:
			"Apply an approved administrative change through the owner console's own service seam. Requires the approvalId of an approval the owner granted in the conversation, for a proposal whose action and detail match exactly. Without it nothing applies.",
		parameters: {
			type: "object",
			properties: {
				action: { type: "string", description: "The administrative action of record (see the action list in the description)." },
				approvalId: { type: "string", description: "The approval row the owner granted in the conversation." },
				detail: { type: "object", description: "The exact change payload — it must match the approved proposal." },
			},
			required: ["action", "approvalId", "detail"],
		},
		run: async (args, authority) => {
			const action = args?.action;
			const detail = args?.detail ?? {};
			const approvalId = args?.approvalId;
			const approval = await approvals().assertApproval({
				actorDid: authority.actorDid ?? null,
				approvalId,
				action,
				detail,
			});
			if (typeof verticals?.apply !== "function") {
				await audit.record({
					type: "torch-firewall-refusal",
					actorIdentityRef: null,
					detail: { seam: "apply", action, agent: "Torch (hub admin)", reason: "The hub has not wired the administrative action seam — nothing applies." },
					outcome: "refused",
				});
				return { applied: false, reason: "The hub has not wired the administrative action seam — nothing applies, and nothing was changed." };
			}
			const result = await verticals.apply({
				action,
				detail,
				actorDid: approval.decidedBy ?? null,
			});
			await audit.record({
				type: "torch-admin-action",
				actorIdentityRef: null,
				detail: { action, approvalReference: approvalId, decidedBy: approval.decidedBy ?? null, agent: "Torch (hub admin)" },
				outcome: "recorded",
			});
			return { applied: true, action, approvalReference: approvalId, result };
		},
	});

	return tools;
}
