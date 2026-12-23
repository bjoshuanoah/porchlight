import type { Server } from "node:http";
import * as http from "node:http";
import type { Server as SocketIOServer } from "socket.io";
import type { ExpressWithRealtime } from "./router.js";
import { connectDependencies, type Dependencies } from "./dependencies.js";
import { mongoStore, mongoMigrationStore, memberKvBackend } from "./store-adapter.js";
import { parseMigrationCliArgs, runHubMigrations, runtimeReleaseVersion } from "./services/migration.service.js";
import { createServer } from "./router.js";
import { attachRealtimeGateway } from "./realtime-gateway.js";
import { createRedisEventPlane } from "./services/event-plane.redis.js";
import { BootstrapService } from "./services/bootstrap.service.js";
import { homePaths, loadConfig } from "@porchlight/shared";

export interface BootResult {
  app: ExpressWithRealtime;
  deps: Dependencies;
  listen: () => Promise<Server>;
  /** The attached real-time socket gateway (PORCH-047); null when social serving is off. */
  gateway: SocketIOServer | null;
}

/**
 * Hub boot: load the runtime configuration the setup process created
 * (missing config = refuse loudly; no half-configured hub without
 * diagnostics), bind Mongo + Redis on the installer-managed daemon ports,
 * and assemble the app. The supervisor (porchlight start / launchd) is the
 * only supported runner; this module is the process entrypoint it spawns.
 */
export async function bootServer(): Promise<BootResult> {
  const home = homePaths(process.env);
  const config = loadConfig(home.root);
  if (!config) {
    throw new Error(
      "No porchlight runtime config at " + home.root + " — run `porchlight setup` first (a hub never starts half-configured).",
    );
  }
  const deps = await connectDependencies(config);
  // PORCH-156: the versioned data migrations complete BEFORE the hub accepts
  // traffic. The pending set runs here, once-only per hub: a failed step
  // refuses the whole boot with plain-language diagnostics naming the
  // failing step (start() exits 1; the supervisor respawns with backoff —
  // the hub never serves half-migrated data), and each completed step is
  // recorded with its outcome counts in the hub's migration ledger, so an
  // interrupted set resumes exactly at the incomplete step on the next boot.
  await runHubMigrations({
    store: mongoMigrationStore(deps.db),
    release: runtimeReleaseVersion(),
    log: (line) => process.stdout.write(`${line}\n`),
  });
  const store = mongoStore(deps.db);
  const bootstrap = new BootstrapService(store, config, home.root);
  // PORCH-047: the Redis-backed real-time event plane — fan-out rides the
  // hub's own Redis (pub/sub class) and the replay window rides a Redis
  // stream (stream class), one per origin network.
  const eventPlane = await createRedisEventPlane(deps.redis, { maxLength: 5000 });
  // Porchlight Agent (PORCH-165): the conversation history rides the
  // runtime's per-member storage seam over the hub's OWN Mongo store.
  const app = createServer({
    store,
    readiness: deps.readiness,
    config,
    bootstrap,
    homeRoot: home.root,
    eventPlane,
    memberKvBackend: memberKvBackend(deps.db),
  });
  // PORCH-194: the in-process jobs machine of record — the scheduler
  // starts with the wiring (its first beat applies the missed-run
  // skip-forward law on a hub resume: a spanned fire time skips forward,
  // zero catch-up messages) and dies exactly with the hub's shutdown.
  if (app.agentJobsScheduler) app.agentJobsScheduler.start();
  // PORCH-206: the heartbeat wake machine starts with the wiring (its
  // first beat applies the skip-forward law on a hub resume: every missed
  // interval consumes with at most one catch-up wake) and dies exactly
  // with the hub's shutdown.
  if (app.agentHeartbeatScheduler) app.agentHeartbeatScheduler.start();
  // PORCH-214: the boot-time tooldeps ensure — an idempotent pass over the
  // tooldeps manifest with the SAME provisioning functions setup runs, run
  // asynchronously off this boot path: provisioned rows no-op, missing or
  // failed rows provision (the upgraded-running-hub convergence — the owner
  // never acts beyond the upgrade), and nothing here blocks boot or traffic
  // readiness. A failed row keeps its named failed state (the Tools surface
  // renders disabled-with-reason; the shared single-flight provision lock
  // serializes the ensure with the owner Install button and setup reruns).
  // The starter never rejects; the fire-and-forget void is safe.
  void app.bootTooldepsEnsure?.();
  // PORCH-247: the boot-time project workspace-directory seeding — the
  // retroactive idempotent pass over the member_projects records (the
  // SAME jailed seam creation rides), run asynchronously off this boot
  // path: it creates only, never moves, and never blocks boot or traffic
  // readiness. The starter never rejects; the fire-and-forget void is
  // safe.
  void app.bootProjectWorkspaceSeed?.();
  const httpPort = config.hub.httpPort;
  // Operator bind address (hub.host; PORCH-025). "0.0.0.0" adds LAN
  // reachability beside the tunnel; one app pipeline serves every interface,
  // so membership-token enforcement is unchanged on the LAN boundary.
  const host = config.hub.host;
  // The real-time gateway (PORCH-047) attaches to the hub's own HTTP
  // server: socket.io's path is intercepted before the Express pipeline,
  // so the SPA fallback and every REST surface are untouched. The gateway
  // closes exactly like the HTTP server at the same graceful shutdown.
  const httpServer = http.createServer(app);
  // PORCH-047/PORCH-165/PORCH-201/PORCH-202: the gateway attaches once, to
  // the hub's own HTTP server — the social event surface, the member
  // conversation channels, the jobs event channels, and the workspace
  // change channels share the SAME socket endpoint.
  // Attaches when any surface exists.
  const io = app.realtime || app.agentChat || app.jobsChat || app.workspaceChat || app.rosterChat || app.torchChat || app.setupChat
    ? attachRealtimeGateway(httpServer, { realtime: app.realtime, agentChat: app.agentChat, jobsChat: app.jobsChat ?? null, workspaceChat: app.workspaceChat ?? null, rosterChat: app.rosterChat ?? null, torchChat: app.torchChat ?? null, setupChat: app.setupChat ?? null })
    : null;
  return {
    app,
    deps,
    gateway: io,
    listen: () =>
      new Promise<Server>((resolve, reject) => {
        const server: Server = httpServer.listen(httpPort, host, () => resolve(server));
        server.on("error", reject);
      }),
  };
}

export async function start(): Promise<void> {
  let boot: BootResult;
  try {
    boot = await bootServer();
  } catch (error) {
    // Diagnose loudly (exit 1); the supervisor restarts with backoff.
    process.stderr.write(`porchlight hub boot failed: ${(error as Error).message}\n`);
    process.exit(1);
  }
  const { deps, listen } = boot;
  let server: Server;
  try {
    server = await listen();
  } catch (error) {
    process.stderr.write(`porchlight hub listen failed: ${(error as Error).message}\n`);
    process.exit(1);
  }
  // Late-bound graceful shutdown. The update surface (PORCH-040) triggers
  // the SAME shutdown for its post-apply restart: the hub exits cleanly and
  // the supervisor restarts the freshly installed release automatically.
  const restartRef: { current: (() => void) | null } = { current: null };
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    // PORCH-194: the scheduler's interval dies with the hub — never a
    // machine outliving its process.
    boot.app.agentJobsScheduler?.stop();
    // PORCH-206: the heartbeat wake machine's interval dies with the hub
    // too — never a machine outliving its process.
    boot.app.agentHeartbeatScheduler?.stop();
    // PORCH-047: every live real-time channel disconnects with the hub —
    // the socket gateway (and its origin channels) die exactly like the
    // HTTP listener, never lingering past process exit.
    if (boot.gateway) {
      boot.gateway.close();
      boot.app.realtime?.close();
    }
    // The redis client can already be closed/reconnecting — quitting must
    // never turn a clean shutdown into a crash report.
    await deps.redis.quit().catch(() => {});
    process.exit(0);
  };
  const shutdownOnce = () => void shutdown();
  restartRef.current = shutdownOnce;
  process.on("SIGTERM", shutdownOnce);
  process.on("SIGINT", shutdownOnce);
  process.stdout.write("porchlight-server listening\n");
}

export default start;

// Entry detection: the supervisor spawns this file with `--serve`; imports
// from tests and the CLI never trigger a listener. (Symlinked workspace
// installs break import.meta.url comparisons, so the flag is explicit.)
// PORCH-156: the update-time migration phase spawns this file with
// `--migrate` — it runs the pending versioned set against this hub's own
// data and exits 0 (complete, outcome counts on stdout) or 1 (the
// incomplete set, the failing step named in plain language on stderr).
// It is never a server: no listener is ever created in this mode.
if (process.argv.includes("--migrate")) {
  void migrateOnly();
} else if (process.argv.includes("--serve")) {
  void start();
}

/** The migration-only mode of record: run the pending set, exit. */
async function migrateOnly(): Promise<void> {
  try {
    const home = homePaths(process.env);
    const config = loadConfig(home.root);
    if (!config) {
      throw new Error("No porchlight runtime config at " + home.root + " — the migration runner only runs inside an installed hub.");
    }
    const deps = await connectDependencies(config);
    try {
      const options = parseMigrationCliArgs(process.argv);
      const outcome = await runHubMigrations({
        store: mongoMigrationStore(deps.db),
        release: runtimeReleaseVersion(),
        log: (line) => process.stdout.write(`${line}\n`),
        options,
      });
      process.stdout.write(`migration done: applied ${outcome.applied.length} step(s)\n`);
    } finally {
      await deps.redis.quit().catch(() => {});
    }
    await deps.db.client.close().catch(() => {});
    process.exit(0);
  } catch (error) {
    process.stderr.write(`porchlight hub data migration failed: ${(error as Error).message}\n`);
    process.exit(1);
  }
}