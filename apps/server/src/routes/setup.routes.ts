import { Router } from "express";
import type { SetupProgressService } from "../services/setup-progress.service.js";
import type { BootstrapService } from "../services/bootstrap.service.js";
import { setupController, type SetupGuards } from "../controllers/setup.controller.js";

/** The setup progress surface (PORCH-304): the ONE read seam over the
 *  shared progress record plus the owner-gated note writes. Sits in the
 *  existing system route family; the read stays reachable pre-auth (the
 *  wizard reads it before the owner signs in, exactly like the bootstrap
 *  state read), and every write rides the owner gate of record. */
export function createSetupRouter(
  progress: SetupProgressService,
  bootstrap: BootstrapService,
  guards: SetupGuards,
): Router {
  const router = Router();
  const controller = setupController(progress, bootstrap, guards);
  router.get("/progress", (req, res) => void controller.progress(req, res));
  router.post("/path", (req, res) => void controller.choosePath(req, res));
  router.post("/access", (req, res) => void controller.declareAccess(req, res));
  router.post("/model", (req, res) => void controller.noteModel(req, res));
  return router;
}

export default createSetupRouter;
