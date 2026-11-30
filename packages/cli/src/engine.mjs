// `porchlight engine connect` — the CLI half of engine↔hub pairing
// (PORCH-170). The operator types the pairing code the engine is showing on
// its own screen; the hub verifies that code with the camera engine, records
// the pairing, and this command prints plain family language for what
// happened and where to go next.
//
// The pair is a machine-local, operator-authenticated act: it speaks to the
// hub's LOCAL listener only — never the tunnel URL — with the same 0600 ops
// token reauth carries. The command performs no domain logic and records
// nothing of its own: the hub owns the pairing. Its printed surface is
// family copy only — no config, JSON, port, URL, or secret vocabulary, and
// never the pairing code's inner workings.
import { join } from "node:path";
import { readJson } from "./state.mjs";
import { loadHomeConfig, hubBases } from "./httpx.mjs";

const ENGINE_CONNECT_PATH = "/api/engine/connect";
const USAGE = "usage: porchlight engine connect <pairing-code>";

/** The machine-local ops token the hub minted for its own CLI (0600 file). */
function opsToken(paths) {
  const row = readJson(join(paths.state, "ops-token.json"));
  return row?.token ?? null;
}

/**
 * The local listener base — machine-local by construction. The tunnel URL
 * is deliberately absent: pairing this machine's hub must never depend on
 * the tunnel being up, and the code the operator types travels on the hub's
 * own listener only.
 */
function localBase(config) {
  return `http://127.0.0.1:${config.hub.httpPort}`;
}

async function hubLocalJson(config, path, init = {}) {
  const base = localBase(config);
  const response = await fetch(new URL(path, base), init);
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("json")) {
    throw new Error(`non-JSON response from the hub (HTTP ${response.status})`);
  }
  return { status: response.status, body: await response.json() };
}

function localHeaders(paths) {
  const token = opsToken(paths);
  return { "content-type": "application/json", ...(token ? { "x-porchlight-ops-token": token } : {}) };
}

async function connectEngine({ paths, config, impl, fail, write, code }) {
  const init = { method: "POST", headers: localHeaders(paths), body: JSON.stringify({ code }) };
  let reply;
  try {
    reply = impl.fetch
      ? await impl.fetch(config, ENGINE_CONNECT_PATH, init)
      : await hubLocalJson(config, ENGINE_CONNECT_PATH, init);
  } catch (error) {
    fail([
      `the hub is not reachable on this machine (${error.message}). Start the hub with ` +
        `porchlight start and run this again. Nothing was changed.`,
    ]);
    return;
  }
  if (reply.status < 200 || reply.status >= 300) {
    fail([reply.body?.error ?? "the hub refused the pair — nothing was changed."]);
    return;
  }
  const body = reply.body ?? {};
  if (body.state === "degraded") {
    write(`Paired, but the engine isn't answering yet${body.reason ? ` — ${body.reason}` : ""}\n`);
    return;
  }
  write(`Connected — the camera engine "${body.engine?.name}" is paired with this hub.\n`);
  write("Open the Cameras page at your hub's address to finish setting up cameras.\n");
}

export async function run(args = {}, impl = {}) {
  const write = impl.write ?? ((line) => process.stdout.write(line));
  const fail = (lines) => {
    for (const line of lines) write(`porchlight engine: ${line}\n`);
    process.exitCode = 1;
  };

  const [subcommand = "", rawCode = ""] = args._ ?? [];
  if (subcommand !== "connect") {
    fail([`unknown engine command: ${subcommand || "(none)"} — ${USAGE}`]);
    return;
  }
  const code = String(rawCode ?? "").trim();
  if (!code) {
    fail([USAGE]);
    return;
  }

  let paths;
  let config;
  try {
    ({ paths, config } = loadHomeConfig(args));
  } catch (error) {
    fail([error.message]);
    return;
  }
  const hubBasesChecked = hubBases(config);
  const local = hubBasesChecked[hubBasesChecked.length - 1];
  if (!local) {
    fail(["no local hub listener is configured — run `porchlight setup` first."]);
    return;
  }

  await connectEngine({ paths, config, impl, fail, write, code });
}

export default run;
