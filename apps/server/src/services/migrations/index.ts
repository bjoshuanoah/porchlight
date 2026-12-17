import type { MigrationStep } from "../migration.service.js";
import { POST_TEXT_CONSOLIDATION_V1 } from "./caption-consolidation.migration.js";
import { JOBS_ENGINE_CUTOVER_V2 } from "./jobs-engine-cutover.migration.js";
import { JOBS_PHANTOM_REMEDIATION_V4 } from "./jobs-phantom-remediation.migration.js";
import { JOBS_STRUCTURED_SCHEDULE_V3 } from "./jobs-structured-schedule.migration.js";

/**
 * The hub's versioned migration catalog. Every data change that requires a
 * migration declares exactly one entry here, ordered by declared version —
 * the runner's execution order — and the catalog is the only registration
 * surface a migration has (a change without an entry runs; never).
 *
 * Current entries, in version order:
 * - v1  post-text-consolidation — the caption retirement's data passenger
 *       (PORCH-157), declared first per the mixed-media amendment; inert on
 *       hub updates until the consolidation cut stamps its activating
 *       release (the release-ledger call stays Brian's).
 * - v2  jobs-engine-cutover — the member_jobs → jobs engine retirement
 *       (PORCH-201's data passenger): every legacy member job copies into
 *       the shared jobs engine's `jobs` collection under the recorded
 *       field mapping, and the dead member_jobs collection retires in the
 *       same pass (no second job collection exists afterwards).
 * - v3  jobs-structured-schedule — the structured-schedule ruling's data
 *       passenger (PORCH-201's reopened scope, Brian, Dec 2026): every
 *       jobs row the prior build stored with a legacy spec shape converts
 *       in place to the structured recurrence spec of record (field-by-
 *       field classes; wall-clock one-times; one-weekday weeklies), never
 *       a second collection.
 * - v4  jobs-phantom-remediation — the in-flight verification-pass bugs'
 *       data passenger (PORCH-241): every skipped-forward run carrying
 *       the phantom signature (its firedAt inside a settled sibling's
 *       fire-to-settle window) retires, the job's false missedAt clears,
 *       and the consumed one-shot's stale past nextRunAt normalizes —
 *       the genuinely-unfired misses the old law stamped honestly stay.
 */
export const HUB_MIGRATIONS: MigrationStep[] = [POST_TEXT_CONSOLIDATION_V1, JOBS_ENGINE_CUTOVER_V2, JOBS_STRUCTURED_SCHEDULE_V3, JOBS_PHANTOM_REMEDIATION_V4];
