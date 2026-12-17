/**
 * The code family's hub machinery (PORCH-229, pair 8): the agent's own
 * Python venv beside the member's workspace, executing only agent-written
 * scripts that live in the member's workspace — "I think it would be
 * beneficial for the agent to have its own python venv that it can run
 * from the workspace. That way it can run tools that it creates as it
 * needs." (Brian, Dec 16, 2026.)
 *
 * THE CONFINEMENT MECHANISM OF RECORD (the Dec 16 live ruling: sandbox-exec
 * is present but dead on macOS 27 — under (deny default) it refuses every
 * confined child exec, so there is no OS-level SBPL path): the
 * IN-INTERPRETER JAIL. RUN_CODE_PREAMBLE installs a Python audit hook
 * BEFORE the script runs; the hook refuses network events (socket.*), child
 * processes (subprocess.Popen, os.system/fork/exec/spawn families), native
 * loading beyond the family's world (ctypes.dlopen/dlsym — a dlopen whose
 * target is the interpreter's own main-program handle or resolves INSIDE
 * the allowlist set of record rides, since packages the venv legitimately
 * installed ride that world — numpy's own ctypes use among them, PORCH-237;
 * anything beyond it refuses), and every filesystem event (open,
 * listdir, scandir, stat, mkdir, remove, rename, rmdir) whose resolved real
 * path falls OUTSIDE the allowlist set of record — the member's workspace
 * root, the member's venv, the Python runtime, /dev/null, /dev/urandom,
 * /dev/zero, and the child's per-run TMPDIR. The hook fires inside the
 * runtime BEFORE the operation executes — the refuse-before-touch law,
 * layered above the hub-side workspace jail (which still resolves every
 * script path the HUB names; the hook guards everything the CHILD names).
 * Fail-closed at the mechanism level: if the audit hook cannot install,
 * the run refuses before the script ever runs (the jail-install refusal).
 * No confinement binary exists anywhere in this family.
 *
 * THE ORDER OF LAW on run(): the script resolves through the pair-2
 * workspace jail FIRST (any traversal, encoded path, symlink, or
 * out-of-root input refuses before any other work), then the per-member
 * venv resolves through the ONE resolver of record (PORCH-237 — the venv
 * interpreter pip installs into is the interpreter the run executes
 * through; the bare runtime interpreter only provisions venvs), then the
 * run executes under the
 * ceilings of record (wall-clock, RSS-polled memory, output bytes) and the
 * environment sweep. Every run lands an audit row; the read-back string is
 * what re-enters the turn's context.
 *
 * THE NO FREE SOCKET law: pip is the ONLY network-bearing child in this
 * family, and it exists ONLY inside installLibraries, behind a
 * ManagedEgressService sanction and the owner's egress gate — pip never
 * runs the preamble jail and never rides the jailed run path. Executed
 * code has no network anywhere — the audit hook refuses every socket.*.
 */

import { randomUUID, createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

import { loadToolDependencyManifest, pythonRuntimeDir } from "@porchlight/shared";

import { fail } from "./errors.js";

/**
 * The ceilings of record — the build's values (PORCH-229, pair 8; the
 * memory ceiling binds by the hub-side RSS poll, darwin refuses finite
 * RLIMIT_AS, so the in-preamble memory rlimit is not relied on; wall-clock
 * and output are hard).
 */
export const RUN_WALL_CLOCK_MS = 60_000;
export const RUN_OUTPUT_BYTES = 200_000;
/** The memory ceiling of record: child RSS (KB) ceiling — the runner polls `ps` and SIGKILLs past it. */
export const RUN_MEMORY_MB = 1024;
/** The RSS poll interval of record (build value). */
export const RUN_MEMORY_POLL_MS = 250;
/** The pip install leg's wall-clock ceiling of record (build value). */
export const PIP_WALL_CLOCK_MS = 300_000;
/**
 * The install-verification leg's wall-clock ceiling of record (build
 * value): generous above a cold first import of the largest wheel the
 * canonical flow uses (pandas), never a ceiling that manufactures
 * dishonest failures on a slow disk.
 */
export const INSTALL_VERIFY_WALL_CLOCK_MS = 120_000;
/** The tool-result bound of record: what of a run's streams re-enters the turn. */
export const TOOL_RESULT_BOUND = 16_000;
/** The tool-result truncation marker. */
export const TOOL_RESULT_MARKER = "…(truncated at the family's 16,000-character tool-result bound)";

/** RLIMIT_CPU of record: the wall clock plus slack (a hard in-process kill where the OS honors it). */
const RUN_CPU_LIMIT_SECONDS = Math.floor(RUN_WALL_CLOCK_MS / 1000) + 5;
/** RLIMIT_FSIZE of record: a per-file write bound generous above the output ceiling (build value). */
const RUN_FSIZE_LIMIT_BYTES = 512 * 1024 * 1024;
/** The stderr marker of record for a jail that could not install (the run refuses BEFORE the script). */
export const JAIL_INSTALL_MARKER = "the code family's jail could not be installed on this run";

/**
 * The child-side refusal copy of record for the outbound confinement
 * (PORCH-252): without the member's grant, executed code reaches NO
 * network — the message names the owner as the fix path (the ac-1/family
 * fix-path law, child-side twin of the egress guard's copy). With the
 * grant, the child reaches the member's LOCAL network only: loopback and
 * private/LAN ranges admit (the engine's local model host at 127.0.0.1 is
 * the named motivating target), link-local and every public target refuse,
 * and internet targets ride the hub's tools, never the child.
 */
export const PY_NET_REFUSAL_NO_GRANT =
	"local network access is owner-managed — the hub's owner turns it on per member in the owner settings. Until then the jail refuses network access for this member by default (no grant held).";
export const PY_NET_REFUSAL_LOCAL_ONLY =
	"the code family's jail admits the member's local network only — loopback and private/LAN ranges (link-local refuses everywhere), while internet targets ride the hub's tools, never the jail's child";

/**
 * The pip specifier's distribution name of record: the name part of a
 * plain specifier ("pandas==2.2.1" → "pandas"). Plain specifiers only —
 * the tool's validation already refused extras, flags, and paths.
 */
function distributionName(specifier) {
	return String(specifier).split(/[=<>!~]/, 1)[0].trim();
}

/**
 * The install-verification snippet of record (PORCH-237 ac-3): spawned as
 * `venvPython -c <this> <distribution-names...>` against the SAME member
 * venv interpreter run_code executes through. Every name must resolve
 * through importlib.metadata — local package-metadata reads only, never
 * egress, never the network. Distribution-name matching normalizes
 * case/-/_ per the packaging registry rules, so "Pillow" resolves.
 */
export const INSTALL_VERIFY_SNIPPET = [
	"import sys",
	"from importlib.metadata import distribution",
	"for _name in sys.argv[1:]:",
	"    distribution(_name)",
].join("\n");

/** The machinery-tmp cleanup of record — best-effort, never a failure source. */
function cleanMachineryTmp(dir) {
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch {
		/* best-effort machinery cleanup */
	}
}

/**
 * The Python preamble of record for run_code (the in-interpreter jail):
 * reads its allowlist of record from argv (the hub passes one JSON token —
 * paths are not credentials), installs the audit-hook jail (fail-closed:
 * an un-installable hook exits named, never runs the script), sets the
 * best-effort rlimits (darwin refuses finite RLIMIT_AS — the hub's
 * wall-clock and RSS ceilings bind there), rebuilds sys.argv from the
 * launcher's `--` separator, and runs the script as __main__. Spawned as
 * `python3 -c <this> <allowlist-json> -- <script> <args...>`.
 */
export const RUN_CODE_PREAMBLE = [
	"import json, os, resource, runpy, sys, sysconfig",
	"",
	`_JAIL = ${JSON.stringify(JAIL_INSTALL_MARKER)}`,
	`_NET_REFUSAL_NO_GRANT = ${JSON.stringify(PY_NET_REFUSAL_NO_GRANT)}`,
	`_NET_REFUSAL = ${JSON.stringify(PY_NET_REFUSAL_LOCAL_ONLY)}`,
	"try:",
	"    _config = json.loads(sys.argv[1])",
	"    _args = sys.argv[sys.argv.index(\"--\") + 1:]",
	"    # The containment law of record compares REAL paths on BOTH sides —",
	"    # roots and targets — so a /tmp→/private/tmp-style symlink can never",
	"    # make an outside path read as inside (the workspace seam's law).",
	"    _roots = [os.path.realpath(str(root)) for root in _config[\"allow\"]]",
	"    # The interpreter's OWN runtime is part of the family's world of",
	"    # record: the prefixes it resolves, its stdlib, and its site trees —",
	"    # a stdlib import (a runner's 3.14 runpy reads pkgutil.py) is the",
	"    # interpreter running, never an escape. A system interpreter's roots",
	"    # are still outside the hub's own world (its home, its config, the",
	"    # workspace, the other members) — those refuse exactly as ever.",
	"    for _runtime in (sys.prefix, getattr(sys, \"base_prefix\", None), sysconfig.get_path(\"stdlib\"), sysconfig.get_path(\"platstdlib\"), sysconfig.get_path(\"purelib\"), sysconfig.get_path(\"platlib\")):",
	"        if _runtime:",
	"            _roots.append(os.path.realpath(str(_runtime)))",
	"    _inside = False",
	"",
	"    def _contained(raw):",
	"        global _inside",
	"        if _inside:",
	"            return True  # the jail's own machinery never jails itself",
	"        _inside = True",
	"        try:",
	"            if isinstance(raw, bytes):",
	"                raw = os.fsdecode(raw)",
	"            real = os.path.realpath(str(raw))",
	"        except Exception:",
	"            return False",
	"        finally:",
	"            _inside = False",
	"        for root in _roots:",
	"            if real == root or real.startswith(root + os.sep):",
	"                return True",
	"        return False",
	"",
	"    def _refuse(event, target):",
	"        raise RuntimeError(\"That operation is refused inside the code family's jail — it would reach outside the family's world: the member's workspace, the agent's own venv, and nothing else. No child processes, no native-code bypass, and no path beyond the jail. (\" + event + \": \" + str(target)[:200] + \")\")",
	"",
	"    # PORCH-252: the outbound confinement composes with the per-member",
	"    # local-network grant (the grant flag rides the allowlist argv token —",
	"    # paths and a boolean, never a credential). No grant: executed code",
	"    # reaches NO network, exactly as the standing jail law — the message",
	"    # names the owner as the fix path. Grant: the child reaches the",
	"    # member's LOCAL network only — loopback and private/LAN ranges admit",
	"    # (the engine's local model host at 127.0.0.1 is the named motivating",
	"    # target), link-local and every public target refuse, and internet",
	"    # targets ride the hub's tools, never the child's own sockets.",
	"    def _net_strings(obj, depth=0):",
	"        if depth > 4:",
	"            return",
	"        if isinstance(obj, str):",
	"            yield obj",
	"        elif isinstance(obj, (bytes, bytearray)):",
	"            try:",
	"                yield bytes(obj).decode(\"ascii\")",
	"            except Exception:",
	"                pass",
	"        elif isinstance(obj, (tuple, list)):",
	"            for _item in obj:",
	"                yield from _net_strings(_item, depth + 1)",
	"",
	"    def _admitted_ip(host):",
	"        try:",
	"            import ipaddress as _ipa",
	"            _ip = _ipa.ip_address(host)",
	"        except Exception:",
	"            return None  # not an IP literal — a hostname or other string",
	"        return bool(_ip.is_loopback or (_ip.is_private and not _ip.is_link_local))",
	"",
	"    def _refuse_net(event, target):",
	"        raise RuntimeError(\"The code family's executed code cannot make that network call — \" + str(target)[:160] + \". \" + _NET_REFUSAL + \" (\" + event + \")\")",
	"",
	"    def _net_verdict(event, args):",
	"        global _inside",
	"        _strings = list(_net_strings(args))",
	"        _ips = [(_s, _admitted_ip(_s)) for _s in _strings]",
	"        for _s, _admitted in _ips:",
	"            if _admitted is False:",
	"                _refuse_net(event, \"a non-local target (\" + _s[:120] + \")\")",
	"        for _host in [_s for _s, _admitted in _ips if _admitted is None]:",
	"            _inside = True",
	"            try:",
	"                import socket as _sock",
	"                _infos = _sock.getaddrinfo(_host, None)",
	"            except Exception:",
	"                _inside = False",
	"                _refuse_net(event, \"the target did not resolve inside the member's local network (\" + _host[:120] + \")\")",
	"            _inside = False",
	"            for _info in _infos:",
	"                if not _admitted_ip(_info[4][0]):",
	"                    _refuse_net(event, \"the target resolved to a non-local address (\" + _host[:120] + \")\")",
	"        return",
	"",
	"    def _hook(event, args):",
	"        global _inside",
	"        if _inside:",
	"            return",
	"        if event == \"open\":",
	"            target = args[0] if args else None",
	"            if target is None or isinstance(target, int):",
	"                return",
	"            if not _contained(target):",
	"                _refuse(event, target)",
	"            return",
	"        if event in (\"os.listdir\", \"os.scandir\", \"os.stat\", \"os.mkdir\", \"os.remove\", \"os.rename\", \"os.rmdir\"):",
	"            for arg in args:",
	"                if arg is None or isinstance(arg, int):",
	"                    continue",
	"                if not _contained(arg):",
	"                    _refuse(event, arg)",
	"            return",
	"        if event.startswith(\"socket.\"):",
	"            if _config.get(\"localNetwork\"):",
	"                _net_verdict(event, args)",
	"                return",
	"            _refuse(event, _NET_REFUSAL_NO_GRANT + \" (\" + event + \")\")",
	"        if event in (\"os.system\", \"os.fork\", \"os.forkpty\", \"subprocess.Popen\") or event.startswith(\"os.exec\") or event.startswith(\"os.spawn\") or event.startswith(\"os.posix_spawn\"):",
	"            _refuse(event, \"a child process\")",
	"        if event == \"ctypes.dlopen\":",
	"            target = args[0] if args else None",
	"            # The law of the family's world (PORCH-237): the interpreter's",
	"            # OWN main-program handle is part of the world (ctypes itself",
	"            # initializes through it — numpy's plain `import ctypes` rides),",
	"            # and so is any target inside the allowlist set. A library blob",
	"            # that lives outside the world refuses — the native-code escape.",
	"            if target is None or isinstance(target, int) or _contained(target):",
	"                return",
	"            _refuse(event, \"native code loading beyond the family's world\")",
	"        if event == \"ctypes.dlsym\":",
	"            _refuse(event, \"a native symbol resolution\")",
	"        return",
	"",
	"    sys.addaudithook(_hook)",
	"except SystemExit:",
	"    raise",
	"except Exception as _cause:",
	"    sys.stderr.write(_JAIL + \": \" + str(_cause) + \"\\n\")",
	"    sys.exit(3)",
	"# Beyond this line the jail stands; an un-installable hook never reaches it.",
	`try:`,
	`    resource.setrlimit(resource.RLIMIT_CPU, (${RUN_CPU_LIMIT_SECONDS}, ${RUN_CPU_LIMIT_SECONDS}))`,
	"except (OSError, ValueError, PermissionError):",
	"    pass  # best-effort; the hub's wall-clock ceiling binds regardless",
	`try:`,
	`    resource.setrlimit(resource.RLIMIT_FSIZE, (${RUN_FSIZE_LIMIT_BYTES}, ${RUN_FSIZE_LIMIT_BYTES}))`,
	"except (OSError, ValueError, PermissionError):",
	"    pass  # best-effort; the hub's output ceilings bind regardless",
	"sys.argv = _args",
	"runpy.run_path(sys.argv[0], run_name=\"__main__\")",
].join("\n");

/**
 * The environment sweep of record (the AC-6 law): the child's environment
 * is EXACTLY this allowlist — PATH (the venv's bin, then the Python
 * runtime's bin, then the hub's own PATH for the dynamic linker's needs),
 * HOME scoped to the venv, TZ and LANG copied from the hub process when
 * they are set, PORCHLIGHT_WORKSPACE (the member's workspace root), TMPDIR
 * scoped to the run's own machinery temp dir (the confinement allowlist
 * names the child's TMPDIR), and PYTHONPYCACHEPREFIX scoped to the SAME
 * temp dir — bytecode caches are scratch, and the child's may not write
 * outside the jail's world (a system Python's pycache prefix would reach
 * the user cache). Paths are not credentials — no endpoint, token, key,
 * or secret-ref value ever rides the child.
 */
function sweptEnvironment({ venvDir, workspaceRoot, toolDepsRoot, tmpDir }) {
	const pathParts = [join(venvDir, "bin"), join(pythonRuntimeDir(toolDepsRoot), "bin"), process.env.PATH ?? ""].filter(Boolean);
	const env = {
		PATH: pathParts.join(":"),
		HOME: venvDir,
		PORCHLIGHT_WORKSPACE: workspaceRoot,
		TMPDIR: tmpDir,
		PYTHONPYCACHEPREFIX: tmpDir,
	};
	if (typeof process.env.TZ === "string" && process.env.TZ.length > 0) env.TZ = process.env.TZ;
	if (typeof process.env.LANG === "string" && process.env.LANG.length > 0) env.LANG = process.env.LANG;
	return env;
}

/** Plain-language cause of record: a message, never a bare non-string. */
function plainCause(cause) {
	return typeof cause?.message === "string" && cause.message.length > 0 ? cause.message : "unknown failure";
}

/** A one-line, bounded tail of record (at most 400 characters, whitespace flattened — never a raw command line). */
function boundedTail(text, max = 400) {
	const flat = String(text ?? "").replace(/\s+/g, " ").trim();
	return flat.length > max ? flat.slice(0, max) : flat;
}

/** The tool-result bound of record: each stream truncates at the bound with its marker. */
function boundForReadBack(text) {
	return String(text ?? "").length > TOOL_RESULT_BOUND ? `${String(text).slice(0, TOOL_RESULT_BOUND)}${TOOL_RESULT_MARKER}` : String(text ?? "");
}

/**
 * The venv directory of record's member key (machinery-side): a sha256
 * truncation of the member's DID — the audit memberKey, never the raw DID,
 * rides the machinery row.
 */
export function venvMemberKey(memberId) {
	return createHash("sha256").update(String(memberId), "utf8").digest("hex").slice(0, 32);
}

export class CodeFamilyService {
	#workspace;
	#egress;
	#audit;
	#agents;
	#toolDepsRoot;
	#localNetworkGrant;
	#now;
	#log;
	#seams;
	/** The per-member in-flight venv provision memo (memberDid → Promise). */
	#venvs = new Map();

	/**
	 * @param {{
	 *   workspace: import("./workspace.service.js").WorkspaceService,
	 *   egress: import("./egress.service.js").ManagedEgressService,
	 *   audit: import("./audit.service.js").AgentAuditService,
	 *   agents: import("./agents.service.js").MemberAgentService,
	 *   toolDepsRoot: string | null,   // the hub home root: the tooldeps manifest + the Python runtime + the venv MACHINERY root; null while the hub home is unconfigured — the family refuses at use time (the reader/pdf/transcription convention)
	 *   localNetworkGrant?: ((memberId: string) => Promise<boolean>) | null,   // PORCH-252: the per-member local-network grant read LIVE per run (the owner-governance grant class); absent seam = no member is granted (the ungranted default), never the admission
	 *   now?: () => string,
	 *   log?: (message: string) => void | null,
	 *   seams?: {
	 *     spawn?: (input: { command: string, args: string[], cwd: string, env: object, wallClockMs: number, outputBytes: number, memoryMb: number }) => Promise<{ exitCode: number | null, stdout: string, stderr: string, killed: boolean, signal?: string | null, truncated?: boolean, killReason?: "wall-clock" | "memory" | null }>,
	 *   },
	 * }} deps
	 */
	constructor({ workspace, egress, audit, agents, toolDepsRoot, localNetworkGrant = null, now = () => new Date().toISOString(), log = null, seams = {} } = {}) {
		if (!workspace || typeof workspace.resolveJailed !== "function" || typeof workspace.memberRoot !== "function") {
			throw new TypeError("CodeFamilyService: the workspace storage seam (the pair-2 jail) is required — run_code's scripts resolve only through it, nowhere else");
		}
		if (!egress || typeof egress.sanction !== "function") {
			throw new TypeError("CodeFamilyService: the managed egress service is required — pip is the family's only network-bearing child and it rides the sanctioned path");
		}
		if (!audit || typeof audit.record !== "function") {
			throw new TypeError("CodeFamilyService: the agent audit service is required — every run is audited, never silent");
		}
		if (!agents || typeof agents.forMember !== "function") {
			throw new TypeError("CodeFamilyService: the member agent service is required — the audit rows carry the acting agent's attribution");
		}
		if (toolDepsRoot != null && (typeof toolDepsRoot !== "string" || toolDepsRoot.trim().length === 0)) {
			// The module convention (reader / pdf / transcription): the hub
			// home root may be unconfigured at assembly — null passes the
			// constructor and the family refuses at use time, fail-closed.
			throw new TypeError("CodeFamilyService: toolDepsRoot must be the hub home root (string) or null while unconfigured — never a blank or non-string root");
		}
		if (localNetworkGrant != null && typeof localNetworkGrant !== "function") {
			throw new TypeError("CodeFamilyService: localNetworkGrant must be a (memberId) => Promise<boolean> seam (the per-member local-network grant, read live per run)");
		}
		if (typeof now !== "function") {
			throw new TypeError("CodeFamilyService: a now() clock is required — every audit row carries its moment");
		}
		if (log != null && typeof log !== "function") {
			throw new TypeError("CodeFamilyService: log must be a (message) => void seam when given");
		}
		if (!seams || typeof seams !== "object") {
			throw new TypeError("CodeFamilyService: seams must be the runner seam object when given");
		}
		this.#workspace = workspace;
		this.#egress = egress;
		this.#audit = audit;
		this.#agents = agents;
		this.#toolDepsRoot = toolDepsRoot ?? null;
		this.#localNetworkGrant = localNetworkGrant;
		this.#now = now;
		this.#log = log;
		this.#seams = seams ?? {};
	}

	// ─────────────────────── the machinery paths ───────────────────────

	/**
	 * The code family's venv MACHINERY root of record under the hub home —
	 * deliberately NEVER under any workspace root (the mirror law: the
	 * workspace store mirrors into the products it mirrors into; machinery
	 * belongs with the hub's own state).
	 */
	venvRoot() {
		if (!this.#toolDepsRoot) {
			throw fail("E_CODE_UNCONFIGURED", "The code family's venv machinery has no hub home configured on this hub yet — ask the hub's owner to set up the hub home, then try again.");
		}
		return join(this.#toolDepsRoot, "machinery", "code");
	}

	/** One member's venv directory of record (member-keyed, never the raw DID in a path). */
	venvDir(memberId) {
		return join(this.venvRoot(), "venvs", venvMemberKey(memberId));
	}

	/** The per-run child temp world of record under the machinery (never /tmp, never the workspace). */
	#runTmpDir(memberId) {
		const dir = join(this.venvRoot(), "tmp", `${venvMemberKey(memberId)}-${randomUUID()}`);
		mkdirSync(dir, { recursive: true });
		return dir;
	}

	/**
	 * The confinement allowlist of record for one run — the paths the
	 * in-interpreter jail permits, handed to the preamble as one JSON argv
	 * token (paths, not credentials; PORCH-252 rides the same token: the
	 * member's local-network grant state as a plain boolean, never a
	 * credential, never an environment variable).
	 */
	runJailAllowlist({ workspaceRoot, venvDir, tmpDir, localNetwork = false }) {
		return JSON.stringify({
			// The system timezone data rides the read-only world of record (the
			// interpreter's own locale/time facts — dateutil and zoneinfo
			// resolve through them, PORCH-237); the paths are root-owned on
			// the host, and the child holds no privileges to write there.
			allow: [workspaceRoot, venvDir, pythonRuntimeDir(this.#toolDepsRoot), "/dev/null", "/dev/urandom", "/dev/zero", "/usr/share/zoneinfo", "/etc/localtime", tmpDir],
			localNetwork: localNetwork === true,
		});
	}

	/**
	 * The per-member local-network grant, read LIVE per run (a flip applies
	 * from the member's next run with no restart). An absent or failed seam
	 * read refuses fail-closed: no grant is the ungranted default of every
	 * member, never an admission the seam could not support.
	 */
	async #memberLocalNetwork(memberId) {
		if (typeof this.#localNetworkGrant !== "function") return false;
		try {
			return (await this.#localNetworkGrant(String(memberId ?? ""))) === true;
		} catch {
			return false;
		}
	}

	// ───────────────────── interpreter + venv provision ─────────────────────

	/**
	 * The provisioned interpreter path of record from the tooldeps manifest
	 * (the pair-1 dependency machinery owns its landing). Unprovisioned →
	 * the plain-language refusal of record with E_CODE_UNPROVISIONED.
	 *
	 * PROVISIONING SOURCE ONLY (PORCH-237): this bare interpreter exists to
	 * `-m venv` the member venvs and for nothing else — never execution,
	 * never pip. Both tools resolve through ensureVenv's member venv.
	 */
	interpreterPath() {
		if (!this.#toolDepsRoot) {
			throw fail("E_CODE_UNPROVISIONED", "The code family's Python runtime is not provisioned on this hub yet — the hub home carries no tooldeps manifest of record, so there is nothing provisioned to read. The owner's Tools surface carries its Install affordance, and every boot's ensure re-provisions it.");
		}
		const manifest = loadToolDependencyManifest(this.#toolDepsRoot);
		const row = manifest?.python;
		if (row?.state === "ok" && typeof row.path === "string" && row.path && existsSync(row.path)) {
			return row.path;
		}
		throw fail("E_CODE_UNPROVISIONED", "The code family's Python runtime is not provisioned on this hub yet — the owner's Tools surface carries its Install affordance, and every boot's ensure re-provisions it.");
	}

	/**
	 * The per-member venv, idempotent by machinery: when the venv's Python
	 * binary stands (and runs as its owner), nothing re-provisions; when it
	 * does not, the interpreter provisions it (`-m venv`) and the
	 * machinery row lands audited (memberKey, never the raw DID here).
	 *
	 * THE ONE RESOLVER OF RECORD (PORCH-237): both code-family tools
	 * resolve their Python through this seam and through nothing else —
	 * run_code executes `{ python }`, install_libraries pips `{ python }`.
	 * Exactly one per-member venv exists and both targets are it.
	 */
	async ensureVenv(memberId) {
		const memo = this.#venvs.get(memberId);
		if (memo) return memo;
		const promise = this.#provisionVenv(memberId);
		this.#venvs.set(memberId, promise);
		try {
			return await promise;
		} finally {
			// The memo covers only CONCURRENT calls (one provision at a
			// time); once settled, every call re-checks the standing binary —
			// the idempotence of record is the venv python's own existence.
			this.#venvs.delete(memberId);
		}
	}

	async #provisionVenv(memberId) {
		const dir = this.venvDir(memberId);
		const venvPython = join(dir, "bin", "python");
		if (existsSync(venvPython) && isExecutableFile(venvPython)) {
			return { venvDir: dir, python: venvPython, created: false };
		}
		const interpreter = this.interpreterPath();
		mkdirSync(this.venvRoot(), { recursive: true });
		const tmpDir = this.#runTmpDir(memberId);
		this.#log?.(`[${this.#now()}] code family: provisioning the member venv at ${dir}`);
		let spawned;
		try {
			spawned = await awaitRunner({
				seams: this.#seams,
				input: {
					command: interpreter,
					args: ["-m", "venv", dir],
					cwd: this.venvRoot(),
					env: sweptEnvironment({ venvDir: dir, workspaceRoot: this.#workspace.memberRoot(memberId), toolDepsRoot: this.#toolDepsRoot, tmpDir }),
					wallClockMs: 120_000,
					outputBytes: RUN_OUTPUT_BYTES,
					memoryMb: RUN_MEMORY_MB,
				},
			});
		} catch (cause) {
			throw fail("E_CODE_VENV_FAILED", `The agent's Python venv could not be provisioned on this hub — ${plainCause(cause)}.`);
		} finally {
			cleanMachineryTmp(tmpDir);
		}
		if (spawned.killed) {
			throw fail("E_CODE_VENV_FAILED", `The agent's Python venv could not be provisioned on this hub — the run hit the wall-clock ceiling and no venv landed.`);
		}
		if (spawned.exitCode !== 0 || !existsSync(venvPython)) {
			throw fail("E_CODE_VENV_FAILED", `The agent's Python venv could not be provisioned on this hub — output ended with: ${boundedTail(spawned.stderr.length > 0 ? spawned.stderr : spawned.stdout)}`);
		}
		await this.#audit.record({
			type: "code-venv.ensure",
			actorIdentityRef: null,
			detail: { memberKey: venvMemberKey(memberId), venvDir: dir },
			outcome: "recorded",
		});
		this.#log?.(`[${this.#now()}] code family: member venv ready at ${dir}`);
		return { venvDir: dir, python: venvPython, created: true };
	}

	// ─────────────────────────── the jailed run ───────────────────────────

	/**
	 * One jailed, ceiling-bounded, in-interpreter-confined run of an
	 * agent-written workspace script. The order of law: (1) the jail — any
	 * escape refuses BEFORE any other work; (2) the member venv, the one
	 * resolver of record; (3) the
	 * ceilings of record; (4) the environment sweep; (5) the preamble jail
	 * + allowlist argv; (6) the bounded runner with the RSS memory poll;
	 * (7) the honest outcome; (8) the audit row; (9) the read-back string.
	 *
	 * @param {string} memberId
	 * @param {{ script: string, args?: string[], sessionId?: string | null, project?: string | null }} input
	 * @returns {Promise<string>} the JSON read-back re-entering the turn's context
	 */
	async run(memberId, { script, args = [], sessionId = null, project = null } = {}) {
		// (1) THE JAIL FIRST — every escape refuses before any other work,
		// before the interpreter, before the venv, before any spawn.
		let jailed = null;
		try {
			jailed = this.#workspace.resolveJailed(memberId, script, { mustExist: true });
		} catch (cause) {
			const agentId = await this.#agentIdFor(memberId);
			await this.#audit.record({
				type: "code-run",
				actorIdentityRef: memberId,
				detail: { agentId, script: String(script ?? ""), reason: plainCause(cause) },
				outcome: "refused",
			});
			throw cause; // the jail's own plain language, unwrapped
		}

		const started = Date.now();
		// (2) THE MEMBER VENV THROUGH THE ONE RESOLVER OF RECORD (PORCH-237,
		// ac-1): the run executes through the SAME venv interpreter pip
		// installs into — never the bare runtime interpreter. Packages
		// reported installed are importable on the very next run.
		const { venvDir, python: venvPython } = await this.ensureVenv(memberId);
		const workspaceRoot = this.#workspace.memberRoot(memberId);
		const tmpDir = this.#runTmpDir(memberId);

		const env = sweptEnvironment({ venvDir, workspaceRoot, toolDepsRoot: this.#toolDepsRoot, tmpDir });
		const localNetwork = await this.#memberLocalNetwork(memberId);
		const allowlist = this.runJailAllowlist({ workspaceRoot, venvDir, tmpDir, localNetwork });

		let spawned;
		try {
			spawned = await awaitRunner({
				seams: this.#seams,
				input: {
					command: venvPython,
					args: ["-c", RUN_CODE_PREAMBLE, allowlist, "--", jailed.resolved, ...args],
					cwd: workspaceRoot,
					env,
					wallClockMs: RUN_WALL_CLOCK_MS,
					outputBytes: RUN_OUTPUT_BYTES,
					memoryMb: RUN_MEMORY_MB,
				},
			});
		} finally {
			cleanMachineryTmp(tmpDir);
		}

		// (7) the honest outcome, ceiling-named. A preamble whose jail could
		// not install is the confinement refusal of record — the run stopped
		// BEFORE the script ran, and nothing executed unsandboxed.
		const stderrText = String(spawned.stderr ?? "");
		if (stderrText.includes(JAIL_INSTALL_MARKER)) {
			const reason = "The code family's in-interpreter jail could not be installed on this run — the run refuses fail-closed, and nothing ran unsandboxed.";
			await this.#audit.record({
				type: "code-run",
				actorIdentityRef: memberId,
				detail: { agentId: await this.#agentIdFor(memberId), script: jailed.path, reason, sessionId, project },
				outcome: "refused",
			});
			throw fail("E_CODE_JAIL_UNAVAILABLE", reason);
		}

		const durationMs = Date.now() - started;
		let outcome = "ok";
		let ceiling = null;
		let note = null;
		if (spawned.killed && spawned.killReason === "memory") {
			outcome = "failed";
			ceiling = "memory";
			note = "The run exceeded the family's memory ceiling — the hub's RSS watch stopped it, and the failure is honest.";
		} else if (stderrText.includes("MemoryError")) {
			outcome = "failed";
			ceiling = "memory";
			note = "The run exceeded the family's memory ceiling — Python reported MemoryError.";
		} else if (spawned.killed) {
			outcome = "failed";
			ceiling = "wall-clock";
			note = "The run was stopped by the family's wall-clock ceiling — the failure is honest, nothing claims success.";
		} else if (spawned.exitCode !== 0) {
			outcome = "failed";
			note = `The script ended with exit code ${String(spawned.exitCode)} — its own output above is the story.`;
		}
		const truncated = Boolean(spawned.truncated);

		// (8) the audit row of record — member attribution, no hub env, no secrets.
		await this.#audit.record({
			type: "code-run",
			actorIdentityRef: memberId,
			detail: {
				agentId: await this.#agentIdFor(memberId),
				script: jailed.path,
				outcome,
				exitCode: spawned.exitCode ?? null,
				durationMs,
				// PORCH-252: the per-execution row carries the local-target
				// outcome — the confinement composition the run rode (the
				// grant state resolved live at run time; "local-only" admits
				// loopback + private/LAN, "none" is the standing no-network
				// posture), never a claim the child's own traffic asserted.
				localNetwork: { grant: localNetwork, posture: localNetwork ? "local-only" : "none" },
				...(truncated ? { truncated } : {}),
				...(ceiling ? { ceiling } : {}),
				sessionId,
				project,
			},
			outcome: outcome === "ok" ? "recorded" : outcome === "failed" ? "failed" : "refused",
		});

		// (9) the read-back string — the turn's context of record.
		return JSON.stringify({
			ok: outcome === "ok",
			exitCode: spawned.exitCode ?? null,
			stdout: boundForReadBack(spawned.stdout),
			stderr: boundForReadBack(spawned.stderr),
			durationMs,
			truncated,
			...(note ? { note } : {}),
		});
	}

	// ────────────────────── the sanctioned pip leg ──────────────────────

	/**
	 * The ONLY network-bearing leg in this family. Validate → sanction →
	 * ensureVenv → pip through the same runner → the honest verification
	 * leg (PORCH-237: pip's exit 0 alone never claims "installed" — the
	 * member venv's own interpreter must resolve every distribution first).
	 * pip never runs the jail preamble; no secret classes ride the env.
	 *
	 * @param {string} memberId
	 * @param {{ packages: string[], sessionId?: string | null }} input
	 * @returns {Promise<string>} the read-back for the turn
	 */
	async installLibraries(memberId, { packages, sessionId = null } = {}) {
		const wanted = Array.isArray(packages) ? packages.filter((name) => typeof name === "string") : [];
		// (1) VALIDATE FIRST — anything beyond a plain package specifier
		// refuses before any egress work, any sanction, any spawn.
		const bad = wanted.filter((name) => !/^[A-Za-z0-9][A-Za-z0-9._\-=+]*$/.test(name));
		if (bad.length > 0 || wanted.length === 0) {
			const reason = wanted.length === 0
				? "Name at least one package to install — the family installs plain pip specifiers (e.g. \"pandas\" or \"pandas==2.2.1\"), never flags or paths."
				: `The family installs plain pip specifiers only — ${bad.map((name) => `“${name}”`).join(", ")} ${bad.length === 1 ? "is not one" : "are not ones"} (no flags, no paths, no shell words). Nothing was touched.`;
			await this.#audit.record({
				type: "code-pip",
				actorIdentityRef: memberId,
				detail: { agentId: await this.#agentIdFor(memberId), packages: wanted, reason },
				outcome: "refused",
			});
			throw fail("E_CODE_PACKAGE_REFUSED", reason);
		}

		// (2) THE SANCTION — one managed-egress audit row per install leg,
		// the guard set composing at the service.
		await this.#egress.sanction({ tool: "code", memberId, url: "https://pypi.org/simple/" });

		// (3) ensureVenv + pip through the family runner — pip rides the
		// venv's own python, the SAME interpreter the next run_code resolves
		// through (the one resolver of record, PORCH-237).
		const started = Date.now();
		const { venvDir, python: venvPython } = await this.ensureVenv(memberId);
		const tmpDir = this.#runTmpDir(memberId);
		const env = sweptEnvironment({ venvDir, workspaceRoot: this.#workspace.memberRoot(memberId), toolDepsRoot: this.#toolDepsRoot, tmpDir });
		let spawned;
		try {
			spawned = await awaitRunner({
				seams: this.#seams,
				input: {
					command: venvPython,
					args: ["-m", "pip", "install", "--no-input", ...wanted],
					cwd: venvDir,
					env,
					wallClockMs: PIP_WALL_CLOCK_MS,
					outputBytes: RUN_OUTPUT_BYTES,
					memoryMb: RUN_MEMORY_MB,
				},
			});
		} catch (cause) {
			const durationMs = Date.now() - started;
			cleanMachineryTmp(tmpDir);
			await this.#audit.record({
				type: "code-pip",
				actorIdentityRef: memberId,
				detail: { agentId: await this.#agentIdFor(memberId), packages: wanted, outcome: "failed", reason: plainCause(cause), durationMs, sessionId },
				outcome: "failed",
			});
			return JSON.stringify({ ok: false, exitCode: null, reason: plainCause(cause), durationMs });
		}

		const durationMs = Date.now() - started;
		if (spawned.exitCode === 0 && !spawned.killed) {
			// (4) THE HONEST OUTCOME OF RECORD (PORCH-237 ac-3): pip's exit 0
			// never stands alone — the row claims "installed" only when the
			// member venv's own interpreter, the SAME interpreter run_code
			// executes through, resolves every installed distribution. The
			// leg reads local metadata only: no egress sanction rides it, no
			// network child exists here.
			const verify = await awaitRunner({
				seams: this.#seams,
				input: {
					command: venvPython,
					args: ["-c", INSTALL_VERIFY_SNIPPET, ...wanted.map(distributionName)],
					cwd: venvDir,
					env,
					wallClockMs: INSTALL_VERIFY_WALL_CLOCK_MS,
					outputBytes: RUN_OUTPUT_BYTES,
					memoryMb: RUN_MEMORY_MB,
				},
			});
			cleanMachineryTmp(tmpDir);
			if (verify.exitCode === 0 && !verify.killed) {
				await this.#audit.record({
					type: "code-pip",
					actorIdentityRef: memberId,
					detail: { agentId: await this.#agentIdFor(memberId), packages: wanted, outcome: "ok", durationMs, sessionId },
					outcome: "recorded",
				});
				return `Installed: ${wanted.join(", ")} — the venv can import them next run.`;
			}
			const reason = verify.killed
				? "pip reported the install, but the verification leg hit the wall-clock ceiling before the agent's venv interpreter resolved the libraries — the row stays honest, nothing claims installed."
				: `pip reported the install, but the agent's venv interpreter could not resolve the libraries — the row stays honest: ${boundedTail(verify.stderr.length > 0 ? verify.stderr : verify.stdout)}`;
			await this.#audit.record({
				type: "code-pip",
				actorIdentityRef: memberId,
				detail: { agentId: await this.#agentIdFor(memberId), packages: wanted, outcome: "failed", reason, durationMs, sessionId },
				outcome: "failed",
			});
			return JSON.stringify({ ok: false, exitCode: spawned.exitCode ?? null, reason, durationMs });
		}
		cleanMachineryTmp(tmpDir);
		const reason = spawned.killed
			? "pip was stopped by the family's wall-clock ceiling — the failure is honest, nothing claims success."
			: `pip could not install the libraries (exit ${String(spawned.exitCode)}) — output ended with: ${boundedTail(spawned.stderr.length > 0 ? spawned.stderr : spawned.stdout)}`;
		await this.#audit.record({
			type: "code-pip",
			actorIdentityRef: memberId,
			detail: { agentId: await this.#agentIdFor(memberId), packages: wanted, outcome: "failed", reason, durationMs, sessionId },
			outcome: "failed",
		});
		return JSON.stringify({ ok: false, exitCode: spawned.exitCode ?? null, reason, durationMs });
	}

	/** The acting agent's attribution of record (null when none stands). */
	async #agentIdFor(memberId) {
		try {
			const agent = await this.#agents.forMember(memberId);
			return agent?._id ?? null;
		} catch {
			return null;
		}
	}
}

/**
 * The runner seam of record: the seamed spawn when the tests inject one,
 * else the default node child_process runner — the wall clock enforced by
 * AbortSignal.timeout with a SIGKILL kill signal, the MEMORY ceiling
 * enforced by the hub-side RSS poll (`ps -p <pid> -o rss=` every 250 ms; a
 * child past the ceiling is SIGKILLed), and per-stream capture bounded at
 * outputBytes with the truncated flag named. The honest killed outcome
 * carries its killReason ("wall-clock" | "memory").
 */
async function awaitRunner({ seams, input }) {
	if (typeof seams.spawn === "function") {
		return await seams.spawn(input);
	}
	return await defaultSpawnRunner(input);
}

async function probeRssKb(pid) {
	const { execFile } = await import("node:child_process");
	return await new Promise((resolve) => {
		execFile("ps", ["-p", String(pid), "-o", "rss="], { encoding: "utf8", timeout: 2_000 }, (cause, stdout) => {
			if (cause) {
				resolve(null);
				return;
			}
			const kb = Number.parseInt(String(stdout).trim().split(/\s+/).pop() ?? "", 10);
			resolve(Number.isFinite(kb) ? kb : null);
		});
	});
}

async function defaultSpawnRunner({ command, args, cwd, env, wallClockMs, outputBytes, memoryMb }) {
	return await new Promise((resolve, reject) => {
		const signal = AbortSignal.timeout(wallClockMs);
		let killReason = null;
		const child = spawn(command, args, {
			cwd,
			env,
			signal,
			killSignal: "SIGKILL",
			stdio: ["ignore", "pipe", "pipe"],
		});
		// The memory ceiling of record: the hub polls the child's RSS and
		// SIGKILLs past it — darwin refuses finite RLIMIT_AS, so this poll
		// is the binding memory ceiling of the family.
		const poll = setInterval(() => {
			if (killReason !== null || child.pid == null) return;
			probeRssKb(child.pid).then((kb) => {
				if (kb != null && memoryMb > 0 && kb > memoryMb * 1024) {
					killReason = "memory";
					child.kill("SIGKILL");
				}
			}).catch(() => {});
		}, RUN_MEMORY_POLL_MS);
		let stdout = "";
		let stderr = "";
		let stdoutBytes = 0;
		let stderrBytes = 0;
		let truncated = false;
		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk) => {
			stdoutBytes += Buffer.byteLength(chunk, "utf8");
			if (stdoutBytes <= outputBytes) stdout += chunk;
			else truncated = true;
		});
		child.stderr?.on("data", (chunk) => {
			stderrBytes += Buffer.byteLength(chunk, "utf8");
			if (stderrBytes <= outputBytes) stderr += chunk;
			else truncated = true;
		});
		let settled = false;
		child.on("error", (cause) => {
			if (settled) return;
			settled = true;
			clearInterval(poll);
			reject(cause);
		});
		child.on("close", (code, sig) => {
			if (settled) return;
			settled = true;
			clearInterval(poll);
			resolve({
				exitCode: code,
				stdout,
				stderr,
				killed: signal.aborted || killReason === "memory",
				signal: sig ?? null,
				truncated,
				killReason: killReason ?? (signal.aborted ? "wall-clock" : null),
			});
		});
	});
}

/** The executable-file check of record (owner/any x-bit on darwin/linux). */
function isExecutableFile(path) {
	try {
		return Boolean(statSync(path).mode & 0o111);
	} catch {
		return false;
	}
}
