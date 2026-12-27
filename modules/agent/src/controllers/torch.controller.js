/**
 * Torch controller — the hub admin agent's REST surface of record
 * (PORCH-303). Transport-thin: the acting principal resolves through the
 * SAME device-bound identity verifier every agent surface rides, and the
 * domain behavior lives in TorchService (the module's assembled service).
 * Chat sends ride the socket plane's torch seam (the conversation seam's
 * verbatim shape) — no REST send exists (PORCH-181's wire law carries);
 * this controller carries the reads, the owner-managed grant list, and
 * the approval-gate surface.
 */
import { delegate, memberError } from "./transport.js";

export class TorchController {
	/**
	 * @param {{
	 *   torch: import("../services/torch.service.js").TorchService,
	 *   verifySession: (token: string | null) => Promise<{ did: string, deviceId?: string } | null>,
	 * }} deps
	 */
	constructor({ torch, verifySession }) {
		if (!torch || typeof torch.requireChatAccess !== "function") {
			throw new TypeError("TorchController: the TorchService is required");
		}
		if (typeof verifySession !== "function") {
			throw new TypeError("TorchController: the device-bound session verifier is required");
		}
		this.torch = torch;
		this.verifySession = verifySession;
	}

	bearer(req) {
		const header = req.headers?.authorization ?? "";
		return header.startsWith("Bearer ") ? header.slice(7) : null;
	}

	async #actorDid(req) {
		const session = await this.verifySession(this.bearer(req));
		if (!session?.did) {
			const error = new Error("Sign in first.");
			error.code = "E_MUST_SIGN_IN";
			throw error;
		}
		return session.did;
	}

	/** GET /me/torch — the caller's access verdict beside the entity of record (null before first use). */
	status = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			const access = await this.torch.resolveAccess(did);
			return {
				entity: await this.torch.entity(),
				access: access ?? { role: null },
				// PORCH-318: the assignment row's never-silent model state (owner
				// and granted delegates only; the assignment WRITE stays the
				// owner/admin gate on the one /agent/assignments path). The
				// ungranted caller's refusal renders from the access verdict.
				...(access ? { model: await this.torch.modelView(did) } : {}),
			};
		});
	};

	/** PUT /me/torch/grants/:memberId {granted} — the owner's chat-grant flip (owner-gated, audited). */
	setGrant = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			const memberId = String(req.params?.memberId ?? "");
			return { grant: await this.torch.setChatGrant({ actorDid: did, memberId, granted: req.body?.granted === true }) };
		});
	};

	/** GET /me/torch/grants — the owner's grant list (member names, never DIDs). */
	grants = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			await this.torch.requireChatAccess(did);
			return { grants: await this.torch.listGrants() };
		});
	};

	/** GET /me/torch/conversations — the chat conversations of record. */
	conversations = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			// PORCH-320: the service result rides VERBATIM — it already
			// carries { conversations } (the projection's own shape). The
			// extra re-wrap here keyed this route nested
			// ({ conversations: { conversations } }), so the client's
			// list parser composed an empty row list — the standing
			// surface's conversations panel never saw a row, and with
			// nothing landed (PORCH-320's pane law) a live turn rendered
			// nowhere.
			return this.torch.conversations({ actorDid: did });
		});
	};

	/** POST /me/torch/conversations {label?} — start a fresh conversation on Torch's stream (the one create family). */
	createConversation = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			const body = typeof req.body === "object" && req.body !== null ? req.body : {};
			return this.torch.startConversation({ actorDid: did, label: body.label ?? null });
		});
	};

	/** PUT /me/torch/conversations/:id {label} — rename a conversation on Torch's stream (the one label write family). */
	rename = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			return this.torch.renameConversation({ actorDid: did, session: String(req.params?.id ?? ""), label: req.body?.label });
		});
	};

	/** GET /me/torch/conversations/:id/entries — one conversation's history page (actor-gated; the shared page shape the member read composes). */
	entries = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			return this.torch.entries({ actorDid: did, session: String(req.params?.id ?? "") });
		});
	};

	/** DELETE /me/torch/conversations/:id {confirm} — the owner-class confirm-then-delete of a Torch conversation (actor-gated, audited in the one delete family). */
	destroy = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			const body = typeof req.body === "object" && req.body !== null ? req.body : {};
			return this.torch.deleteConversation({ actorDid: did, session: String(req.params?.id ?? ""), confirm: body.confirm === true });
		});
	};

	/** GET /me/torch/approvals — the approval ledger (newest first, bounded). */
	approvals = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			return { approvals: await this.torch.listApprovals({ actorDid: did }) };
		});
	};

	// ── PORCH-312: the standing interface's visibility-panel reads ─────
	// Read-only, chat-access gated in the service (owner + owner-granted
	// delegates only, one audited refusal family), every one resolving
	// through Torch's own keyset or Torch's own id on an existing family.

	/** GET /me/torch/topics — the runtime topic model read through Torch's own stores. */
	topics = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			return this.torch.topics({ actorDid: did });
		});
	};

	/** GET /me/torch/projects — Torch's own projects rows from the module's one projects family. */
	projects = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			return this.torch.listProjects({ actorDid: did });
		});
	};

	/** GET /me/torch/workspace/tree — the jailed storage seam of record read at Torch's own root. */
	workspaceTree = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			return this.torch.workspaceTree({ actorDid: did });
		});
	};

	/** GET /me/torch/jobs — Torch's own jobs rows from the assembled jobs engine's own list read. */
	jobs = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			return this.torch.jobs({ actorDid: did });
		});
	};

	/** PUT /me/torch/approvals/:id {approved} — the chat-surface decision on a pending proposal (audited). */
	decideApproval = async (req, res) => {
		return delegate(res, async () => {
			const did = await this.#actorDid(req);
			return { approval: await this.torch.decide({ actorDid: did, approvalId: String(req.params?.id ?? ""), approved: req.body?.approved === true }) };
		});
	};

	/** The transport mapping (the module's own error family). */
	error = memberError;
}
