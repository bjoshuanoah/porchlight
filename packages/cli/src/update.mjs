// `porchlight update` — the CLI half of the two owner-initiated update
// surfaces (PORCH-040). Running the command IS the owner action: it drives
// the hub's ONE shared update service over HTTP — the same npm-backed path
// the owner console's update button uses — then waits for the hub to come
// back healthy after the supervised restart. Nothing runs on a timer and the
// hub is never touched when the owner does not run this command. Already-
// latest is a version statement only; a failed apply changes nothing and the
// prior release keeps serving. When a newer release is pending, the command
// prints its release notes (PORCH-077 — the same shared source chain the
// console's Updates card reads) before any apply; notes never gate the apply.
import { join } from "node:path";
import { readJson } from "./state.mjs";
import { loadHomeConfig, hubJson, hubUrl } from "./httpx.mjs";
// Release notes render terminal-readable (PORCH-111): the same shared
// constrained markdown parser the console card reads, mapped to plain
// terminal lines here. Nothing in the payload changes (ac-4); with a
// non-TTY stdout the formatter's plain fallback carries the copy.
import { formatReleaseNotes } from "./notes.mjs";

const UPDATE_PATH = "/api/social/console/update";
const HEALTH_PATH = "/api/health";

/** The machine-local ops token the hub minted for its own CLI (0600 file). */
function opsToken(paths) {
  const row = readJson(join(paths.state, "ops-token.json"));
  return row?.token ?? null;
}

export async function run(args = {}, impl = {}) {
  const write = impl.write ?? ((line) => process.stdout.write(line));
  const delay = impl.delay ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const waitMs = impl.waitMs ?? 150_000;
  const fail = (lines) => {
    for (const line of lines) write(`porchlight update: ${line}\n`);
    process.exitCode = 1;
  };

  let paths;
  let config;
  try {
    ({ paths, config } = loadHomeConfig(args));
  } catch (error) {
    fail([error.message]);
    return;
  }
  const headers = (() => {
    const token = opsToken(paths);
    return token ? { "x-porchlight-ops-token": token } : {};
  })();

  let check;
  try {
    const response = impl.fetchStatus
      ? await impl.fetchStatus(config, headers)
      : await hubJson(config, UPDATE_PATH, { headers });
    if (response.status === 401 || response.status === 403) {
      fail([
        "the hub refused this command — no owner session and no machine ops token. " +
          `If this was run on another machine, open the owner console instead; ops token file: ${join(paths.state, "ops-token.json")}`,
      ]);
      return;
    }
    check = response.body;
  } catch (error) {
    fail([
      `the hub is unreachable (${error.message}). porchlight update applies updates through the running hub, ` +
        "so nothing was checked or changed. If an earlier update failed to start, run `porchlight status` — " +
        "a named fallback state names the failure and the recovery there.",
    ]);
    return;
  }

  const release = check?.release ?? {};
  if (release.latest == null) {
    write(`running release: v${release.current ?? "unknown"} (the hub's processes)\n`);
    if (release.diverged) {
      write(`installed on disk: v${release.installed} — the running hub picks it up at its next restart\n`);
    }
    fail([release.note ?? "the npm registry could not be reached — nothing was checked further"]);
    return;
  }
  if (!release.updateAvailable) {
    write(
      `porchlight v${release.current} is the latest release — nothing to do.\n` +
        (release.diverged
          ? `The hub's running processes serve v${release.current}; the installed tree on disk reads v${release.installed} — a hub restart applies it.\n`
          : ""),
    );
    return;
  }

  // Release notes (PORCH-077): the same shared source chain the console's
  // Updates card reads, printed before any apply — terminal-formatted from
  // the notes' own markdown since PORCH-111 (plain text when stdout is not
  // a terminal). Notes never gate or alter the apply path — an unavailable
  // chain still applies cleanly.
  const notes = release.notes;
  if (notes?.text) {
    if (notes.source === "unavailable") {
      write(`${notes.text}\n`);
    } else {
      const source =
        notes.source === "github-release"
          ? "GitHub release"
          : "the published package's changelog";
      write(`release notes for v${release.latest} (from the ${source}):\n`);
      write("\n");
      write(
        formatReleaseNotes(notes.text, {
          color: impl.color ?? (process.stdout.isTTY ?? false) === true,
        }) + "\n\n",
      );
    }
  }

  write(`running release: v${release.current} (the hub's processes)\n`);
  if (release.diverged) {
    write(
      `installed on disk: v${release.installed} — the installed tree is ahead of the running hub ` +
        "(this run's restart converges it)\n",
    );
  }
  write(`latest release:  v${release.latest} (npm registry)\n`);
  write("applying the update through the hub's update service...\n");

  let applied;
  try {
    const response = impl.fetchApply
      ? await impl.fetchApply(config, headers)
      : await hubJson(config, UPDATE_PATH, {
          headers: { ...headers, "content-type": "application/json" },
          method: "POST",
          body: JSON.stringify({}),
        });
    if (response.status === 401 || response.status === 403) {
      fail(["the hub refused this command — no owner session and no machine ops token."]);
      return;
    }
    applied = response.body;
  } catch (error) {
    fail([`the apply request itself failed (${error.message}) — nothing is known changed`]);
    return;
  }

  if (applied?.status === "failed") {
    fail([applied.error ?? "the update could not be applied"]);
    return;
  }
  if (applied?.status === "latest") {
    write(`porchlight v${applied.release?.current ?? release.current} is the latest release — nothing to do.\n`);
    return;
  }

  const from = applied?.release?.from ?? release.current;
  const to = applied?.release?.to ?? release.latest;
  write(`update applied — the installed disk reads v${to}; the hub is restarting (v${from} → v${to})...\n`);
  if (applied?.migration != null) {
    write(`data migration: complete (${applied.migration} step(s) applied)\n`);
  }

  const cameBack = await (impl.waitForHub ??
    ((deadline) => waitUntilHealthy(config, deadline, delay)))(waitMs);
  if (!cameBack) {
    fail([
      `the hub has not come back healthy within ${Math.round(waitMs / 1000)}s of the restart. ` +
        "It may still be starting, or the new release may not reach readiness — run `porchlight status`, " +
        "which names any fallback state and its recovery.",
    ]);
    return;
  }
  if (cameBack.served && cameBack.served !== to) {
    fail([
      `the hub came back healthy serving v${cameBack.served}, not the target v${to} — ` +
        "the disk reads v" + to + ", so run `porchlight status` and restart the hub to converge it.",
    ]);
    return;
  }
  write(`porchlight updated: v${from} → v${to} — the hub serves v${to} again at ${hubUrl(config)}\n`);
}

/**
 * Poll the hub's health surface (no credentials, no tunnel dependency beyond
 * the CLI's own base resolution) until the restarted release answers, and
 * return the release version the recovered hub names (PORCH-296: the served
 * fact the CLI verifies against the target) — null when nothing came back or
 * the hub predates the release field. The supervisor's readiness deadline is
 * 90s; the wait is the apply-side mirror of that budget, ending in a
 * plain-language report either way.
 */
async function waitUntilHealthy(config, deadlineMs, delay) {
  const startedAt = Date.now();
  for (;;) {
    await delay(2000);
    try {
      const response = await hubJson(config, HEALTH_PATH);
      if (response.status === 200) return { served: response.body?.release ?? null };
    } catch {
      // still restarting
    }
    if (Date.now() - startedAt >= deadlineMs) return null;
  }
}