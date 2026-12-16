import { Router } from "express";

/**
 * The Automations surface's REST routes of record (PORCH-203): the
 * owner-gated, house-scoped rule builder mounted beside /api/jobs —
 * the same ONE engine underneath (the house rides the `houseId` query
 * parameter on every open and mutation; the surface refuses without it).
 */
export function createAutomationsApiRouter(controllers) {
	const router = Router();
	router.get("/automations", controllers.automations.list);
	router.post("/automations", controllers.automations.create);
	router.get("/automations/:ruleId", controllers.automations.read);
	router.put("/automations/:ruleId", controllers.automations.update);
	router.delete("/automations/:ruleId", controllers.automations.remove);
	router.get("/automations/:ruleId/runs", controllers.automations.listRuns);
	return router;
}
