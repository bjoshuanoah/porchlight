import type { Request, Response } from "express";
import type { SetupProgressService, SetupProgressView, SetupChecker } from "../services/setup-progress.service.js";
import { STEP_ATTRIBUTIONS } from "../services/setup-progress.service.js";
import type { BootstrapService, BootstrapStatus, AccessDecision } from "../services/bootstrap.service.js";

/** The authorized call inputs the setup surface accepts. */
export interface SetupGuards {
  /** Bearer session verification (the device-bound read the same socket seams ride); null when no valid session. */
  verifySession: (token: string | null) => Promise<{ did: string } | null>;
  /** The hub owner's DID of record (null before an owner exists). */
  ownerDid: () => Promise<string | null>;
  /** The connect-and-test gate of record: confirms a live, tested model endpoint exists before a model step records. */
  verifyModelConnect: () => Promise<{ ok: boolean; detail: string | null }>;
}

export interface SetupController {
  progress(req: Request, res: Response): Promise<void>;
  choosePath(req: Request, res: Response): Promise<void>;
  declareAccess(req: Request, res: Response): Promise<void>;
  noteModel(req: Request, res: Response): Promise<void>;
}

function bearer(req: Request): string | null {
  const header = req.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : null;
}

/** The owner gate of record (owner settings): a valid session whose DID is the owner's, plain refusals otherwise. */
async function requireOwner(guards: SetupGuards, req: Request, res: Response): Promise<{ did: string } | null> {
  const session = await guards.verifySession(bearer(req)).catch(() => null);
  if (!session?.did) {
    res.status(401).json({ error: "E_MUST_SIGN_IN", message: "Sign in as the hub owner to change setup progress." });
    return null;
  }
  const owner = await guards.ownerDid();
  if (!owner || owner !== session.did) {
    res.status(403).json({ error: "E_NOT_PERMITTED", message: "Only the hub owner records setup progress." });
    return null;
  }
  return session;
}

function checkerOf(value: unknown): SetupChecker | null {
  return typeof value === "string" && (STEP_ATTRIBUTIONS as ReadonlyArray<string>).includes(value) ? (value as SetupChecker) : null;
}

/**
 * Transport-specific controller for the two-path setup surface. No domain
 * logic: it exposes the shared progress read and the owner-gated note
 * writes (path of record, remote-access declaration, connected-model
 * step) over the single progress record.
 */
export const setupController = (
  progress: SetupProgressService,
  bootstrap: BootstrapService,
  guards: SetupGuards,
): SetupController => ({
  async progress(_req, res) {
    const view: SetupProgressView = await progress.rows();
    res.json(view);
  },
  async choosePath(req, res) {
    const session = await requireOwner(guards, req, res);
    if (!session) return;
    const body = (req.body ?? {}) as { path?: unknown };
    if (body.path !== "wizard" && body.path !== "assisted") {
      res.status(400).json({ error: "E_VALIDATION", message: "Choose one of the two setup front doors." });
      return;
    }
    await bootstrap.notePath(body.path as BootstrapStatus["pathOfRecord"]);
    res.json({ ok: true, pathOfRecord: body.path });
  },
  async declareAccess(req, res) {
    const session = await requireOwner(guards, req, res);
    if (!session) return;
    const body = (req.body ?? {}) as { decision?: unknown; origin?: unknown; detail?: unknown; by?: unknown };
    const decision = body.decision === "tunnel" || body.decision === "alternative" || body.decision === "not-configured"
      ? (body.decision as AccessDecision["decision"])
      : null;
    if (!decision) {
      res.status(400).json({ error: "E_VALIDATION", message: "The remote-access decision names one of the three declared states." });
      return;
    }
    const by = checkerOf(body.by) ?? "wizard";
    if (body.origin != null && typeof body.origin !== "string") {
      res.status(400).json({ error: "E_VALIDATION", message: "A declared alternative carries the origin to verify." });
      return;
    }
    const row = await bootstrap.declareAccess(decision, {
      origin: typeof body.origin === "string" ? body.origin : undefined,
      detail: typeof body.detail === "string" ? body.detail : undefined,
      by,
    });
    // The declared origin never renders or echoes: respond with the row of
    // record minus the origin string; the reachability machinery verifies
    // it on later reads.
    res.json({ ok: true, access: { decision: row.decision, detail: row.detail, at: row.at, by: row.by, reachability: row.reachability ?? null } });
  },
  async noteModel(req, res) {
    const session = await requireOwner(guards, req, res);
    if (!session) return;
    const verdict = await guards.verifyModelConnect().catch(() => ({ ok: false, detail: "The connect-and-test gate could not read the model endpoints of record." }));
    if (!verdict.ok) {
      res.status(409).json({ error: "E_MODEL_NOT_READY", message: verdict.detail ?? "No tested model endpoint stands behind this hub yet — connect and test one first." });
      return;
    }
    const body = (req.body ?? {}) as { by?: unknown };
    const by = checkerOf(body.by) ?? "wizard";
    await bootstrap.record("model", {
      detail: verdict.detail ?? "A model is connected and its live test passed.",
      source: "setup",
      by,
    });
    res.json({ ok: true });
  },
});

export default setupController;
