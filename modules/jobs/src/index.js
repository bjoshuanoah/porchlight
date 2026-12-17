/**
 * @porchlight/jobs — the public entry of record (the shared jobs engine's
 * cross-module surface). Anything not exported here is module-internal:
 * other modules compose over THIS surface or through injected callbacks,
 * never the source tree.
 */
export { assembleJobsModule } from "./assemble.js";
export { createJobsApiRouter } from "./routes.js";
export { createAutomationsApiRouter } from "./automations.routes.js";
export { JobEngineService, JOBS_GATE_KEY, JOBS_DISABLED_COPY } from "./services/jobs-engine.service.js";
export { JobsAuditService } from "./services/audit.service.js";
export { AutomationsService, AUTOMATIONS_MEMBERS_ONLY_COPY } from "./services/automations.service.js";
export { JobDeliveryService, deliveryInstruction, jobResultCopy, TIMELINE_DESTINATION, CONVERSATION_DESTINATION_PREFIX, destinationFamily } from "./services/delivery.service.js";
export { assertScheduleSpec, nextOccurrence, describeSchedule, fireInstruction, wallClockToInstant, instantToWallClock, SPEC_CLASSES, SPEC_ORDINALS } from "./services/schedule.js";
export { jobProjection, runProjection } from "./services/projection.js";
export { jobModels } from "./models.js";
