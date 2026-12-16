import { Router } from "express";

/**
 * The jobs module's REST surface of record (the drawer + Automations' API
 * over the ONE engine). Every route is member-scoped through the
 * device-bound identity verifier injected at assembly; a cross-member
 * reference resolves nothing.
 */
export function createJobsApiRouter(controllers) {
	const router = Router();
	router.get("/jobs", controllers.jobs.list);
	router.post("/jobs", controllers.jobs.create);
	router.get("/jobs/:jobId", controllers.jobs.read);
	router.put("/jobs/:jobId", controllers.jobs.update);
	router.delete("/jobs/:jobId", controllers.jobs.remove);
	router.get("/jobs/:jobId/runs", controllers.jobs.listRuns);
	return router;
}
