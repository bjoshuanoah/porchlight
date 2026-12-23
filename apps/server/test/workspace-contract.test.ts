import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { sign, generateKeyPairSync, randomUUID } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

const pExecFile = promisify(execFile);
/** The npm-delivered ffmpeg binary of record (the media pipeline's own). */
const ffmpegBin = createRequire(import.meta.url)("ffmpeg-static") as string;

/**
 * PORCH-190/213 transport contract: the member workspace over the running hub
 * — the project-mirror browser and intake (owner-scoped in this hub, the
 * only account a fresh hub carries), view + download serving with the
 * own-workspace-only resolution (a path outside the requesting member's
 * root resolves nothing), and the owner's per-member quota governance.
 * The cross-member isolation and forged-reference refusals are pinned at
 * the module level (modules/agent/test/workspace.test.js); here the
 * transport vocabulary (401/404/413 typed refusals, dispositions, the
 * governance REST shape) is what is on trial.
 */

interface Json { [key: string]: unknown }

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

function mutableConfig() {
	return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
}

function testHub() {
	const db = createMemoryStore();
	const config = mutableConfig();
	const bootstrap = new BootstrapService(db, config, `/tmp/porchlight-workspace-test-${randomUUID()}`);
	const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap });
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	return { db, port: promise, close: () => { listener.closeIdleConnections(); listener.close(); } };
}

type DevicePair = { deviceId: string; privateKey: KeyObject; publicKeyJwk: Json };

function homePair(deviceId: string): DevicePair {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	return { deviceId, privateKey, publicKeyJwk: publicKey.export({ format: "jwk" }) as Json };
}

async function homeSession(hub: { port: Promise<number> | number }, device: DevicePair): Promise<{ token: string; did: string }> {
	const port = await hub.port;
	const created = await fetch(`http://127.0.0.1:${port}/api/identity/bootstrap/account`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ firstName: "Porch", lastName: "Owner", device: { deviceId: device.deviceId, publicKeyJwk: device.publicKeyJwk } }),
	});
	assert.equal(created.status, 201);
	const createdBody = (await created.json()) as Json;
	const did = ((createdBody.account as Json) ?? createdBody).did as string;
	const challenge = await fetch(`http://127.0.0.1:${port}/api/identity/session/challenge`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did }),
	});
	const nonce = ((await challenge.json()) as Json).nonce as string;
	const session = await fetch(`http://127.0.0.1:${port}/api/identity/session`, {
		method: "POST", headers: { "content-type": "application/json" },
		body: JSON.stringify({ did, deviceId: device.deviceId, nonce, signature: sign(null, Buffer.from(nonce, "utf8"), device.privateKey).toString("base64url") }),
	});
	assert.equal(session.status, 201);
	return { token: ((await session.json()) as Json).accessToken as string, did };
}

interface World {
	port: number
	owner: { token: string; did: string }
	callAsJson: (path: string, method?: string, payload?: unknown) => Promise<{ status: number; body: Json; text: string }>
	/** The intake lane of record (PORCH-218): raw file bytes + headers — the exact shape the member chat composer sends. */
	callIntake: (file: { name: string; mime?: string | null; session?: string | null; bytes: Buffer }) => Promise<{ status: number; body: Json; text: string }>
	getBytes: (path: string) => Promise<{ status: number; bytes: Buffer; disposition: string }>
}

async function setupWorld(t: { after(fn: () => unknown): unknown }): Promise<World> {
	const hub = testHub();
	t.after(hub.close);
	const port = await hub.port;
	const ownerPair = homePair("workspace-dev-owner");
	const owner = await homeSession(hub, ownerPair);
	const auth = { "content-type": "application/json", authorization: `Bearer ${owner.token}` };

	const callAsJson = async (path: string, method = "GET", payload: unknown = null): Promise<{ status: number; body: Json; text: string }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: auth,
			...(payload === null ? {} : { body: JSON.stringify(payload) }),
		});
		const text = await res.text();
		const body = (text ? JSON.parse(text) : {}) as Json;
		return { status: res.status, body, text };
	};

	const callIntake = async (file: { name: string; mime?: string | null; session?: string | null; bytes: Buffer }): Promise<{ status: number; body: Json; text: string }> => {
		const res = await fetch(`http://127.0.0.1:${port}/api/agent/me/workspace/files`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${owner.token}`,
				"content-type": "application/octet-stream",
				"x-workspace-file-name": encodeURIComponent(file.name),
				...(file.mime ? { "x-workspace-file-mime": file.mime } : {}),
				...(file.session ? { "x-workspace-session": file.session } : {}),
			},
			body: file.bytes,
		});
		const text = await res.text();
		const body = (text ? JSON.parse(text) : {}) as Json;
		return { status: res.status, body, text };
	};

	const getBytes = async (path: string): Promise<{ status: number; bytes: Buffer; disposition: string }> => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${owner.token}` } });
		return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()), disposition: res.headers.get("content-disposition") ?? "" };
	};

	return { port, owner, callAsJson, callIntake, getBytes };
}

test("the workspace rides the member perimeter: unsigned refuses, intake lands with its parse, serving resolves own-workspace only", async (t) => {
	const world = await setupWorld(t);
	// Unsigned → the device-bound identity perimeter holds (401, like every member vertical).
	const unsigned = await fetch(`http://127.0.0.1:${world.port}/api/agent/me/workspace/mirror`);
	assert.equal(unsigned.status, 401);
	// A supported intake lands and shows in the member's mirror (the binary
	// lane of record — raw bytes + headers, PORCH-218).
	const csv = "item,packed\ntowel,yes";
	const landed = await world.callIntake({ name: "todo.csv", mime: "text/csv", session: "default", bytes: Buffer.from(csv, "utf8") });
	assert.equal(landed.status, 200, landed.text);
	const read = await world.callAsJson("/api/agent/me/workspace/mirror");
	assert.equal(read.status, 200);
	assert.deepEqual((read.body.unfiled as Json[]).map((file) => file.path), ["todo.csv"], "no conversation store wired: the file renders unfiled, never hidden");
	// Serving resolves for the file's own member (view mode, inline).
	const serve = await world.getBytes("/api/agent/me/workspace/file?path=todo.csv&mode=view");
	assert.equal(serve.status, 200);
	assert.equal(serve.bytes.toString("utf8"), csv);
	// A path outside the requesting member's own root resolves nothing (404, never a 200 of someone else's bytes).
	const foreign = await world.getBytes("/api/agent/me/workspace/file?path=seeded%2Fnotes.txt");
	assert.equal(foreign.status, 404);
});

test("intake lands a supported file with its parse and refuses oversized or unsupported in plain language", async (t) => {
	const world = await setupWorld(t);
	const csv = "item,packed\ntowel,yes";
	const landed = await world.callIntake({ name: "todo.csv", mime: "text/csv", session: "default", bytes: Buffer.from(csv, "utf8") });
	assert.equal(landed.status, 200, landed.text);
	const file = landed.body.file as Json;
	assert.equal(file.mime, "text/csv");
	assert.deepEqual(((landed.body.parse as Json).rows) as string[][], [["item", "packed"], ["towel", "yes"]]);
	// The landed file serves right back member-scoped (download disposition).
	const download = await world.getBytes(`/api/agent/me/workspace/file?path=${encodeURIComponent(file.path as string)}&mode=download`);
	assert.equal(download.status, 200);
	assert.equal(download.bytes.toString("utf8"), csv);
	assert.match(download.disposition, /^attachment;/);
	// An unsupported format refuses plainly (400), storing nothing.
	const unsupported = await world.callIntake({ name: "app.exe", mime: "application/octet-stream", session: "default", bytes: Buffer.from("MZ stub", "utf8") });
	assert.equal(unsupported.status, 400);
	assert.equal(unsupported.body.code, "E_PARSE_UNSUPPORTED");
	assert.match(unsupported.body.error as string, /format/);
	// A name collision never overwrites: the intake lands a suffixed variant.
	const again = await world.callIntake({ name: "todo.csv", mime: "text/csv", session: "default", bytes: Buffer.from("b\n2", "utf8") });
	assert.equal(again.status, 200);
	assert.equal((again.body.file as Json).path, "todo-2.csv");
});

test("the owner sets per-member quotas and usage renders against them on the merged roster projection", async (t) => {
	const world = await setupWorld(t);
	const set = await world.callAsJson(
		`/api/agent/workspace-governance/${encodeURIComponent(world.owner.did)}/quota`,
		"PUT",
		{ quotaBytes: 200 },
	);
	assert.equal(set.status, 200, set.text);
	assert.equal(set.body.quotaBytes, 200);
	// A within-quota intake lands; the exceeding one refuses with 413.
	const within = await world.callIntake({ name: "small.csv", mime: "text/csv", session: "default", bytes: Buffer.from("a,b\n1,2", "utf8") });
	assert.equal(within.status, 200, within.text);
	const refused = await world.callIntake({ name: "big.csv", mime: "text/csv", session: "default", bytes: Buffer.alloc(300, 0x61) });
	assert.equal(refused.status, 413);
	assert.equal(refused.body.code, "E_WORKSPACE_QUOTA_EXCEEDED");
	assert.match(refused.body.error as string, /quota/);
	// The owner's merged roster projection renders the usage against the
	// quota (PORCH-274: the governance columns ride GET /agent/roster —
	// no second per-member governance read exists).
	const govern = await world.callAsJson("/api/agent/roster");
	assert.equal(govern.status, 200, govern.text);
	const rows = (govern.body.rows ?? []) as Json[];
	const ownRow = (rows.find((row) => row.memberId === world.owner.did) ?? {}) as Json;
	assert.equal(ownRow.workspaceQuota, 200);
	assert.ok((ownRow.workspaceUsage as number) >= 7, "usage renders from the jailed store");
	// Clearing works (null = unrestricted of record) — the next big intake lands.
	const clear = await world.callAsJson(
		`/api/agent/workspace-governance/${encodeURIComponent(world.owner.did)}/quota`,
		"PUT",
		{ quotaBytes: null },
	);
	assert.equal(clear.status, 200);
	assert.equal(clear.body.quotaBytes, null);
	const freed = await world.callIntake({ name: "big2.csv", mime: "text/csv", session: "default", bytes: Buffer.alloc(300, 0x62) });
	assert.equal(freed.status, 200, freed.text);
});

async function sampleVideoBytes(): Promise<Buffer> {
	const dir = await mkdtemp(join(tmpdir(), "porchlight-wc-"));
	const out = join(dir, "clip.mp4");
	try {
		await pExecFile(ffmpegBin, [
			"-hide_banner", "-loglevel", "error", "-y",
			"-f", "lavfi", "-i", "testsrc2=size=320x240:rate=12:duration=1",
			"-f", "lavfi", "-i", "sine=frequency=440:duration=1",
			"-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-pix_fmt", "yuv420p",
			"-c:a", "aac", "-shortest",
			out,
		]);
		return await readFile(out);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function sampleImageBytes(): Promise<Buffer> {
	const dir = await mkdtemp(join(tmpdir(), "porchlight-wc-"));
	const out = join(dir, "photo.png");
	try {
		await pExecFile(ffmpegBin, [
			"-hide_banner", "-loglevel", "error", "-y",
			"-f", "lavfi", "-i", "testsrc2=size=480x320:rate=1:duration=0.2,scale=480:320",
			"-frames:v", "1",
			out,
		]);
		return await readFile(out);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** A family-sized WAV of record: real PCM bytes (mono 16 kHz, ~5 s of speech-shaped signal). */
function sampleWavBytes(): Buffer {
	const sampleRate = 16000;
	const samples = sampleRate * 5;
	const pcm = Buffer.alloc(44 + samples * 2);
	pcm.write("RIFF", 0);
	pcm.writeUInt32LE(36 + samples * 2, 4);
	pcm.write("WAVEfmt ", 8);
	pcm.writeUInt32LE(16, 16);
	pcm.writeUInt16LE(1, 20);
	pcm.writeUInt16LE(1, 22);
	pcm.writeUInt32LE(sampleRate, 24);
	pcm.writeUInt32LE(sampleRate * 2, 28);
	pcm.writeUInt16LE(2, 32);
	pcm.writeUInt16LE(16, 34);
	pcm.write("data", 36);
	pcm.writeUInt32LE(samples * 2, 40);
	for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin((i * 220) / sampleRate) * 9000), 44 + i * 2);
	return pcm;
}

test("PORCH-218 the wide intake: real images, video, and audio land through the binary lane with their kind of record", async (t) => {
	const world = await setupWorld(t);
	const image = await sampleImageBytes();
	const landedImage = await world.callIntake({ name: "sunset.png", mime: "image/png", session: "default", bytes: image });
	assert.equal(landedImage.status, 200, landedImage.text.slice(0, 200));
	const imageParse = landedImage.body.parse as Json;
	assert.equal(imageParse.format, "image");
	assert.equal(imageParse.kind, "image");
	const servedImage = await world.getBytes(`/api/agent/me/workspace/file?path=${encodeURIComponent((landedImage.body.file as Json).path as string)}&mode=download`);
	assert.ok(servedImage.bytes.equals(image), "the image serves back byte-identical");

	const video = await sampleVideoBytes();
	const landedVideo = await world.callIntake({ name: "clip.mp4", mime: "video/mp4", session: "default", bytes: video });
	assert.equal(landedVideo.status, 200, landedVideo.text.slice(0, 200));
	const videoParse = landedVideo.body.parse as Json;
	assert.equal(videoParse.kind, "video");
	const servedVideo = await world.getBytes(`/api/agent/me/workspace/file?path=${encodeURIComponent((landedVideo.body.file as Json).path as string)}&mode=view`);
	assert.ok(servedVideo.bytes.equals(video), "the clip serves back intact (inline view class)");

	const wav = sampleWavBytes();
	const landedWav = await world.callIntake({ name: "voice-memo.wav", mime: "audio/wav", session: "default", bytes: wav });
	assert.equal(landedWav.status, 200, landedWav.text.slice(0, 200));
	const wavParse = landedWav.body.parse as Json;
	assert.equal(wavParse.kind, "audio");
	const servedWav = await world.getBytes(`/api/agent/me/workspace/file?path=${encodeURIComponent((landedWav.body.file as Json).path as string)}&mode=download`);
	assert.ok(servedWav.bytes.equals(wav), "the recording serves back byte-identical");

	// The truly unhandled format still refuses in plain language with the
	// wide handled-set named.
	const unknown = await world.callIntake({ name: "setup.exe", mime: "application/octet-stream", session: "default", bytes: Buffer.from("MZ stub") });
	assert.equal(unknown.status, 400);
	assert.equal(unknown.body.code, "E_PARSE_UNSUPPORTED");
	assert.match(unknown.body.error as string, /images, video, audio/);
});

test("PORCH-218 the intake rides the binary lane at real family-file sizes: a multi-MiB document lands intact, never 413", async (t) => {
	const world = await setupWorld(t);
	// A real-sized document (2 MiB) — far above the old defect's ceiling
	// (a file above ~73 KB base64-expanded met the app-wide ~100 kb JSON
	// limit and 413'd). The parse may refuse its output ceiling in plain
	// language; the file itself must land through the lane, never at the
	// parse layer.
	const bytes = Buffer.alloc(2 * 1024 * 1024, 0x61);
	for (let i = 0; i < bytes.length; i += 4096) bytes[i] = 0x21 + (i & 0x1f);
	const landed = await world.callIntake({ name: "family-visit.log", mime: "text/plain", session: "default", bytes });
	assert.equal(landed.status, 200, landed.text.slice(0, 200));
	const file = landed.body.file as Json;
	assert.equal(file.size, bytes.byteLength);
	// Serving returns every byte — the payload reached storage intact.
	const serve = await world.getBytes(`/api/agent/me/workspace/file?path=${encodeURIComponent(file.path as string)}&mode=download`);
	assert.equal(serve.status, 200);
	assert.ok(serve.bytes.equals(bytes), "the served bytes are the uploaded bytes, untruncated, untransformed");
});

test("PORCH-218 over the hub upload limit the intake refuses in plain language — a raw status code is never the trace", async (t) => {
	const db = createMemoryStore();
	const config = mutableConfig();
	config.workspace.uploadLimitBytes = 4096;
	const bootstrap = new BootstrapService(db, config, `/tmp/porchlight-workspace-test-${randomUUID()}`);
	const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap });
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	t.after(() => { listener.closeIdleConnections(); listener.close(); });
	const port = await promise;
	const ownerPair = homePair("workspace-limit-owner");
	const owner = await homeSession({ port }, ownerPair);
	// An 8 KB body against a 4 KiB lane cap: the parse-layer refusal answers
	// as plain-language JSON with the limit named — never body-parser's HTML.
	const res = await fetch(`http://127.0.0.1:${port}/api/agent/me/workspace/files`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${owner.token}`,
			"content-type": "application/octet-stream",
			"x-workspace-file-name": "big.log",
		},
		body: Buffer.alloc(8 * 1024, 0x61),
	});
	const body = (await res.json()) as Json;
	assert.equal(res.status, 413);
	assert.equal(body.code, "E_WORKSPACE_UPLOAD_TOO_LARGE");
	assert.match(body.error as string, /larger than the hub upload limit of 0 MiB|hub upload limit/);
	assert.match(body.error as string, /Send a smaller file/);
	// And the composer stays usable: a small file lands right after the refusal.
	const small = await fetch(`http://127.0.0.1:${port}/api/agent/me/workspace/files`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${owner.token}`,
			"content-type": "application/octet-stream",
			"x-workspace-file-name": "small.txt",
			"x-workspace-file-mime": "text/plain",
			"x-workspace-session": "default",
		},
		body: Buffer.from("a small hand-over", "utf8"),
	});
	assert.equal(small.status, 200);
});

test("PORCH-298 roster migrate transport: the over-cap refusal names the CONFIGURED cap, imports nothing, and never advises slimming", async (t) => {
	const db = createMemoryStore();
	const config = mutableConfig();
	config.workspace.uploadLimitBytes = 4 * 1024 * 1024;
	const bootstrap = new BootstrapService(db, config, `/tmp/porchlight-migrate-cap-test-${randomUUID()}`);
	const app = createServer({ store: db, readiness: OK_PROBES, config, bootstrap });
	const { promise, resolve } = Promise.withResolvers<number>();
	const listener = app.listen(0, () => {
		const address = listener.address();
		const port = typeof address === "object" && address ? address.port : 0;
		resolve(port);
	});
	t.after(() => { listener.closeIdleConnections(); listener.close(); });
	const port = await promise;
	// A 5 MB zip-class body against a 4 MiB roster migrate cap: the real hub
	// transport answers the parse-layer refusal as plain-language JSON — the
	// CONFIGURED limit's number named (never a stale default), nothing
	// imported, the cap stated as hub-side configurable, and zero owner
	// slimming advice ("choose a smaller zip" retired of record).
	const res = await fetch(`http://127.0.0.1:${port}/api/agent/roster/did:porch:member/migrate`, {
		method: "POST",
		headers: { "content-type": "application/zip", "x-workspace-file-name": "pemberton.zip" },
		body: Buffer.alloc(5 * 1024 * 1024, 0x61),
	});
	const body = (await res.json()) as Json;
	assert.equal(res.status, 413);
	assert.equal(body.code, "E_MIGRATION_UPLOAD_TOO_LARGE");
	assert.match(body.error as string, /upload limit of 4 MiB/, "the configured limit's number renders, not the default");
	assert.match(body.error as string, /nothing was imported/i);
	assert.match(body.error as string, /configurable on the hub side/i);
	assert.doesNotMatch(body.error as string, /smaller zip|leave out.*transient caches/i, "zero owner-slimming advice renders");
});
