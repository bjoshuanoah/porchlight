// `porchlight setup` — the dependency-complete bring-up prep (ac-1).
// Idempotent, re-runnable: creates the porchlight home, writes the runtime
// config the server later consumes (no extensive first-use config step),
// and downloads the installer-managed daemon + tunnel binaries. Every step
// reports progress; a failed step is re-run without redoing satisfied ones.
import { loadConfig, saveConfig, ensureToolDependencies } from "@porchlight/shared";
import { ensureCloudflared, ensureMongod, ensureRedis } from "./binaries.mjs";
import { ensureDirs, home, logsPath } from "./state.mjs";
import { serverEntryPath } from "./supervisor.mjs";
import { appendFileSync } from "node:fs";

const log = (paths, message) => {
  const line = `[${new Date().toISOString()}] setup: ${message}`;
  process.stdout.write(line + "\n");
  appendFileSync(logsPath(paths, "setup"), line + "\n");
};

export async function run(args = {}) {
  const paths = home({ PORCHLIGHT_HOME: args.home ?? process.env.PORCHLIGHT_HOME });
  ensureDirs(paths);

  let config = loadConfig(paths.root);
  if (!config) {
    config = saveConfig(paths.root, {});
    log(paths, `runtime config written to ${paths.root}/config.json (defaults; the bootstrap page can change quota/mode later)`);
  } else {
    log(paths, `runtime config found at ${paths.root}/config.json — keeping existing settings`);
  }

  log(paths, "ensuring daemons (Mongo, Redis) and tunnel binary…");
  const mongod = await ensureMongod(paths.root, (m) => log(paths, m));
  log(paths, `mongod ready: ${mongod}`);
  const redisServer = await ensureRedis(paths.root, (m) => log(paths, m));
  log(paths, `redis-server ready: ${redisServer}`);
  const cloudflared = args.tunnel ? await ensureCloudflared(paths.root, (m) => log(paths, m)) : null;
  log(paths, `cloudflared ready: ${cloudflared}`);

  // PORCH-189: the tools' dependencies provision beside the daemons (the
  // green-field law — nothing pre-deployed, no sidecars). PORCH-214: the
  // provisioning functions of record live in shared (the hub's own provision
  // trigger and every boot ensure run these SAME functions), and a failed
  // dependency never aborts setup — its named state lands in the tooldeps
  // manifest (nothing half-lands), the affected families render
  // disabled-with-reason on the Tools surface, and a re-run is the repair.
  const manifest = await ensureToolDependencies(paths.root, (m) => log(paths, m), { resolveFrom: serverEntryPath() });
  for (const [dependency, row] of Object.entries(manifest ?? {})) {
    if (row.state !== "ok") {
      log(paths, `tools: ${dependency} ${row.state} — ${row.reason ?? "unavailable"} (the affected families render disabled-with-reason; re-run \`porchlight setup\` to repair)`);
    }
  }

  process.stdout.write(
    `setup complete.\nNext: run \`porchlight start\` — the server starts with this config and prints the hub URL for remote bootstrap.\n` +
      `Tunnel: \`start\` re-binds the persisted tunnel identity on every boot (PORCH-017). Before binding a persistent one: ` +
      "`cloudflared tunnel login` once, then `porchlight tunnel mint --hostname <your-host>`; until then a fresh ephemeral URL is minted per boot.\n",
  );
  return config;
}