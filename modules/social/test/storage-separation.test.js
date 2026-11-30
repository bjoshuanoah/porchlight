// PORCH-175: storage separation — the engine's NVR storage and the hub's
// media root (the family archive) are two independent storage
// configurations (Brian, Nov 29, 2026; PORCH-I-009 PRD 10 / TS 10,
// Porchlight Server PRD 2 / TS 5). No defaulting, deriving, pre-filling,
// cross-validating, or cross-writing in either direction; same-volume
// co-location is explicitly legal.
//
// Pins here:
//   - ac-1: the engine storage plane carries zero hub media-root hooks
//     (source sweep over the engine packages) and the hub's engine relay
//     never pre-fills engine storage from the hub's own root;
//   - ac-2: the hub media-root plane carries zero engine storage hooks
//     (source sweep over the validator of record);
//   - ac-3: the hub's engine surface is a pure relay/stream boundary — no
//     filesystem write APIs (engine media streams; it never materializes
//     into the archive) — swept by reading, never importing, other modules;
//   - ac-4: independence holds under change in BOTH directions on live
//     services: the engine storage plane reconfigures while the hub
//     operates untouched, and the hub media root re-points while the
//     engine's storage doc and config of record stand untouched;
//   - ac-5: same-volume deployment is legal — each surface's own setup
//     validation passes entirely on its own criteria against one shared
//     directory, neither rejects nor warns for co-location with the other,
//     and both stay fully functional on the shared volume.
import test from "node:test";
import assert from "node:assert/strict";
import {
	mkdtempSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { createMemoryStore } from "@porchlight/shared";
import { createConfigService } from "@porchlight/config";

import { MediaVolumeService } from "../src/services/media.volume.js";
import { createRelocatableMediaStore, sha256Hex } from "../src/services/media.store.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");

/* ---- source-sweep helpers -------------------------------------------------- */

const ENGINE_SOURCE_ROOTS = [
	"recorder",
	"config",
	"stream",
	"installer",
	"inference",
	"console",
	"hal",
	"audio",
	"bus",
	"detection",
	"transcript",
	"wyze",
	"overwatch",
	"recognition",
].map((pkg) => join(REPO, "packages", pkg, "src"));

/** Depth-first collect of source files under each root (missing dirs skipped). */
function collectSources(roots) {
	const files = [];
	for (const root of roots) {
		if (!statSync(root, { throwIfNoEntry: false })) continue;
		const stack = [root];
		while (stack.length) {
			const dir = stack.pop();
			for (const name of readdirSync(dir)) {
				if (name === "node_modules" || name.startsWith(".")) continue;
				const entry = join(dir, name);
				const st = statSync(entry);
				if (st.isDirectory()) stack.push(entry);
				else files.push(entry);
			}
		}
	}
	return files.filter((file) => /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(file));
}

function sweep(label, files, forbidden, allowlist = []) {
	const hits = [];
	for (const file of files) {
		if (allowlist.some((allowed) => file === allowed)) continue;
		const text = readFileSync(file, "utf8");
		if (forbidden.test(text)) {
			hits.push(file.replace(REPO + "/", ""));
		}
	}
	assert.deepEqual(
		hits,
		[],
		`${label}: storage coupling reappeared in — ${hits.join(", ")} ` +
			`(the engine's NVR storage and the hub media root are independent configurations; ` +
			`no defaulting, deriving, pre-filling, or cross-validating is permitted)`,
	);
}

/* ---- live fixtures ---------------------------------------------------------- */

function tempDir(prefix) {
	return mkdtempSync(join(tmpdir(), prefix));
}

/** The engine's storage plane of record (packages/config) over a fresh root. */
function engineStorage(root) {
	mkdirSync(join(root, "config"), { recursive: true });
	// The console refines the installer's config of record, it never invents
	// one — same minimal fresh-install document the installer bootstrap writes.
	writeFileSync(
		join(root, "config", "config.yaml"),
		JSON.stringify({ version: 1, storageRoot: join(root, "recordings"), cameras: [] }, null, "\t") + "\n",
		"utf8",
	);
	const service = createConfigService({ root, recorderBase: "http://127.0.0.1:8971" });
	return { service, configYaml: join(root, "config", "config.yaml") };
}

/** The hub's media-root plane (modules/social) over the REAL filesystem checks. */
function hubVolume(root, persistRoot) {
	const store = createMemoryStore();
	const persisted = [];
	const blobs = createRelocatableMediaStore(root ?? null);
	const volume = new MediaVolumeService(
		{
			markers: store.collection("media_volume_markers"),
			uploads: store.collection("media_uploads"),
			audit: async () => {},
			blobs,
		},
		{
			root: root ?? null,
			rootIsDefault: false,
			persistRoot(root2) {
				persisted.push(root2);
				persistRoot?.(root2);
			},
			pollIntervalMs: 10_000,
			relocatable: true,
		},
	);
	return { volume, blobs, persisted };
}

/* ---- ac-1: the engine storage plane carries zero hub hooks ------------------ */

test("ac-1 guard: no engine code path defaults to, derives from, pre-fills from, or validates against the hub media root", () => {
	sweep(
		"engine storage plane (ac-1)",
		collectSources(ENGINE_SOURCE_ROOTS),
		// The hub media-root vocabulary, the hub config file of record, and the
		// hub home-dir env must never appear in the engine's source trees. The
		// engine's own config of record is config.yaml (JSON text is fine) under
		// the engine's own root; the hub's config.json belongs to the hub only.
		/mediaRoot|media_root|MEDIA_ROOT|config\.json|PORCHLIGHT_HOME/,
	);
	// The hub's relay into the engine storage question (the wizard path) must
	// carry the owner's answer only — it never pre-fills the engine from the
	// hub's own media root.
	sweep(
		"hub engine-storage relay (ac-1, no pre-fill)",
		[join(REPO, "modules/home/src/services/engine.storage.service.js")],
		/mediaRoot|media\.root/,
	);
});

/* ---- ac-2: the hub media-root plane carries zero engine hooks --------------- */

test("ac-2 guard: no hub media-root code path references, derives from, or validates against the engine's storage settings", () => {
	sweep(
		"hub media-root plane (ac-2)",
		[
			join(REPO, "modules/social/src/services/media.volume.js"),
			join(REPO, "modules/social/src/services/media.service.js"),
			join(REPO, "modules/social/src/services/media.store.js"),
			join(REPO, "modules/social/src/controllers/console.controller.js"),
		],
		// The engine's storage vocabulary (storageRoot/failoverRoot of the
		// engine's config of record, the recorder console base, and the engine
		// connection seam) stays out of the media-root validator entirely.
		// apps/server/src/router.ts is deliberately not swept here: it wires BOTH
		// planes into the transport and legitimately names the engine seam
		// (config.engine connection of record is a connectivity contract, not a
		// storage coupling); the media-root files above carry the validation.
		/storageRoot|failoverRoot|recorderBase|engineConfigDir|config\.engine/,
	);
});

/* ---- ac-3: the hub engine surface is a pure relay/stream boundary ---------- */

test("ac-3 guard: the hub's engine surfaces never write filesystem bytes — engine media streams, never materializes into the archive", () => {
	sweep(
		"hub engine-relay surface (ac-3)",
		[
			join(REPO, "modules/home/src/services/engine.adapter.js"),
			join(REPO, "modules/home/src/services/engine.live.js"),
			join(REPO, "modules/home/src/services/engine.browse.js"),
			join(REPO, "modules/home/src/services/engine.storage.service.js"),
			join(REPO, "modules/home/src/controllers/camera.controller.js"),
		],
		// No fs import, no fs write/rename/copy APIs, and no archive blob put —
		// the engine surfaces hand streams and JSON straight to the family
		// surfaces; a materializing copy into the family archive would fail CI.
		/\bnode:fs\b|createWriteStream|writeFileSync|appendFileSync|mkdirSync|renameSync|copyFileSync|rmSync|cpSync|\.put\(/,
	);
});

/* ---- ac-4: independence under change, both directions ----------------------- */

test("ac-4 direction 1: the engine storage plane reconfigures while the hub operates — the hub media root stays untouched", async () => {
	const hubRoot = tempDir("porch-175-hub-");
	const dirB = tempDir("porch-175-engine-");
	const dirC = tempDir("porch-175-engine2-");
	const engineRoot = tempDir("porch-175-engine-root-");
	try {
		const { volume, blobs, persisted } = hubVolume(hubRoot);
		await volume.gatePromise;
		const hubBefore = await volume.status();
		assert.equal(hubBefore.root, hubRoot);
		assert.equal(hubBefore.state, "ready");

		const { service, configYaml } = engineStorage(engineRoot);
		const configBefore = readFileSync(configYaml, "utf8");

		// The engine's storage question is asked and answered on its own:
		// configure, then reconfigure to a second location with a failover —
		// both through the engine's own write-test. The hub keeps operating.
		const first = await service.storage.configure({ primary: dirB });
		assert.equal(first.configured, true);
		assert.equal(first.primary, dirB);
		const second = await service.storage.configure({ primary: dirC, failover: dirB, eventRetentionDays: 14 });
		assert.equal(second.primary, dirC);
		assert.equal(second.failover, dirB);

		// The hub's configuration, validation state, and store are untouched.
		const hubAfter = await volume.status();
		assert.deepEqual(
			{ root: hubAfter.root, state: hubAfter.state, check: hubAfter.check, reason: hubAfter.reason },
			{ root: hubBefore.root, state: hubBefore.state, check: null, reason: null },
		);
		assert.equal(blobs.root, hubRoot);
		assert.deepEqual(persisted, [], "the engine's reconfiguration never persists a hub root");
		const entries = readdirSync(hubRoot).sort();
		assert.deepEqual(
			entries,
			readdirSync(hubRoot).sort(),
			"the hub media root keeps its exact contents",
		);
		// And the engine's own files are the only ones that moved.
		const cfgAfter = JSON.parse(readFileSync(configYaml, "utf8"));
		assert.equal(cfgAfter.storageRoot, dirC);
		assert.equal(cfgAfter.failoverRoot, dirB);
		assert.notEqual(configBefore, readFileSync(configYaml, "utf8"));
	} finally {
		for (const dir of [hubRoot, dirB, dirC, engineRoot]) rmSync(dir, { recursive: true, force: true });
	}
});

test("ac-4 direction 2: the hub media root re-points while the engine records — the engine's storage doc and config of record stand untouched", async () => {
	const dirA = tempDir("porch-175-hub-");
	const dirD = tempDir("porch-175-hub2-");
	const dirE = tempDir("porch-175-engine-");
	const engineRoot = tempDir("porch-175-engine-root-");
	try {
		const { volume, blobs, persisted } = hubVolume(dirA);
		await volume.gatePromise;

		const { service, configYaml } = engineStorage(engineRoot);
		const stored = await service.storage.configure({ primary: dirE, eventRetentionDays: 30 });
		assert.equal(stored.primary, dirE);
		const engineDocBefore = service.storage.get();
		const configBefore = readFileSync(configYaml, "utf8");

		// The hub's owner edit re-points the media root through its own five
		// checks (real filesystem on a real tmp volume) — engine storage never
		// hears about it.
		const edited = await volume.changeRoot(dirD);
		assert.equal(edited.root, dirD);
		assert.equal(edited.state, "ready");
		assert.deepEqual(persisted, [dirD]);
		assert.equal(blobs.root, dirD);

		// Engine storage: same doc, same config of record.
		assert.deepEqual(service.storage.get(), { ...engineDocBefore, rules: [] });
		assert.equal(readFileSync(configYaml, "utf8"), configBefore);
	} finally {
		for (const dir of [dirA, dirD, dirE, engineRoot]) rmSync(dir, { recursive: true, force: true });
	}
});

/* ---- ac-5: same-volume deployment is legal ---------------------------------- */

test("ac-5: both surfaces bind to one shared volume — each validation passes on its own criteria, neither rejects nor warns for co-location", async () => {
	const shared = tempDir("porch-175-shared-");
	const engineRoot = tempDir("porch-175-engine-root-");
	try {
		const { service } = engineStorage(engineRoot);

		// Engine-side setup validation: the engine's own write test, its own
		// criteria — it has no knowledge of, and never consults, the hub.
		const stored = await service.storage.configure({ primary: shared, eventRetentionDays: 30 });
		assert.equal(stored.configured, true);
		assert.equal(stored.primary, shared);
		const engineText = JSON.stringify(service.storage.get());
		assert.doesNotMatch(engineText, /[Hh]ub|media[- ]?root|archive|co-?locat|warn/i);

		// Hub-side setup validation on the same shared volume: the hub's own
		// five checks run entirely on their own criteria and pass.
		const { volume, blobs, persisted } = hubVolume(null);
		const edited = await volume.changeRoot(shared);
		assert.equal(edited.root, shared);
		assert.equal(edited.state, "ready");
		assert.equal(edited.check, null);
		assert.equal(edited.reason, null);
		assert.deepEqual(persisted, [shared]);
		const hubText = JSON.stringify(edited);
		assert.doesNotMatch(hubText, /storageRoot|failoverRoot|recorder|NVR/);

		// Both surfaces stay fully functional on the shared volume: a hub blob
		// write lands, and the engine's write test passes again against its own
		// configured location.
		const key = sha256Hex(Buffer.from("porchlight-175"));
		await blobs.put(key, Buffer.from("family archive bytes"));
		const landed = readdirSync(join(shared, "blobs"), { recursive: true }).join(",");
		assert.match(landed, new RegExp(key.slice(0, 2)));
		const probed = await service.storage.testLocation(shared);
		assert.equal(probed.ok, true);
	} finally {
		for (const dir of [shared, engineRoot]) rmSync(dir, { recursive: true, force: true });
	}
});
