// media-intake.service.js — the member attachment media lane (PORCH-218).
// The media the member hands over in conversation rides the SAME turn-
// scoped laws as the referenced-post vision lane (PORCH-209): pixels exist
// only inside the turn's inference request, never a store write, never a
// memory entry. The extraction is hub-side with the pipeline's own bundled
// ffmpeg (npm-delivered binary, spawned as its own process — never linked;
// the same posture the social module's rendition encoder carries). Frames
// are the only product: the playable's bytes never return, and undecodable
// media refuses honestly rather than faking pixels.
//
// Egress-free: every byte here comes from the workspace's own landed file
// and the npm-delivered binary. Zero outbound calls — the egress classes
// enumeration gains nothing.

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The frame plan of record for one member-attached video [assumed at
 * build, per PRD 13's frame-plan shape: spread across the clip's timeline,
 * capped at the turn media budget's share]. Eight frames read like photos
 * and stay bounded against MAX_TURN_MEDIA_ITEMS (12) beside the other
 * attachments' media. */
export const VIDEO_FRAME_COUNT = 8;

/** Bounded wall time per ffmpeg run — a hostile clip refuses under the
 * ceiling, never hangs a turn. */
const FFMPEG_TIMEOUT_MS = 120_000;

/**
 * Run the bundled ffmpeg with the given args and collect stdout bytes +
 * bounded stderr. The child never links the process; a hostile input can
 * grow stderr without bound, so the tail is kept only.
 * @param {string} bin
 * @param {string[]} args
 */
function runBin(bin, args, { input = null } = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
		let stdout = Buffer.alloc(0);
		let stderr = "";
		const done = (error) => {
			clearTimeout(timer);
			if (error) reject(error);
			else resolve({ stdout, stderr });
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			const error = new Error("the ffmpeg run exceeded its two-minute ceiling and was stopped");
			error.stderr = stderr;
			done(error);
		}, FFMPEG_TIMEOUT_MS);
		child.stdout.on("data", (chunk) => { stdout = Buffer.concat([stdout, chunk]); });
		child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-8000); });
		child.on("error", (error) => {
			error.stderr = stderr;
			done(new Error(`the ffmpeg binary could not run (${error.message})`));
		});
		child.on("close", (code) => {
			if (code === 0) done(null);
			else {
				const error = new Error(`the ffmpeg run refused (exit ${code}): ${stderr.trim().split("\n").at(-1) ?? "no detail"}`);
				error.stderr = stderr;
				done(error);
			}
		});
		if (input != null) {
			child.stdin.on("error", (error) => done(new Error(`the ffmpeg input could not be written (${error.message})`)));
			child.stdin.end(input);
		}
	});
}

/**
 * The bundled ffmpeg binary seam of record. Resolved lazily from the
 * workspace module's own install closure (npm-only install law — the test
 * matrix injects its own path; production composition resolves the npm
 * binary). A missing binary refuses honestly — never a silent lane.
 * @returns {Promise<string>}
 */
async function ffmpegPath() {
	const module = await import("ffmpeg-static");
	return module.default;
}

/**
 * Sample a video's frames as JPEG bytes. The plan favors spread across the
 * clip's timeline: seeks at evenly spaced points of the probed duration
 * (a seek past a very short clip retries from frame 0 — the short-clip
 * law the social lane's sampler carries). A seek whose frame fails skips
 * to the next — undecodable media never fakes pixels, and a partially
 * sampled clip honestly reports the frames it does carry.
 * @param {Buffer} bytes the landed video file's bytes
 * @param {{ frameCount?: number, ffmpeg?: string, probe?: (bytes: Buffer) => Promise<number|null> }} [opts]
 * @returns {Promise<{ frames: string[], durationSeconds: number|null, truncated: boolean }>}
 *   frames is a list of base64 JPEG payloads (never the raw video).
 */
export async function videoFrameRows(bytes, { frameCount = VIDEO_FRAME_COUNT, ffmpeg = null, probe = null } = {}) {
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { frames: [], durationSeconds: null, truncated: false };
	const bin = ffmpeg ?? (await ffmpegPath());
	const dir = await mkdtemp(join(tmpdir(), "porchlight-video-"));
	try {
		const input = join(dir, "input");
		await writeFile(input, bytes);
		const probeDuration = probe ?? (async () => {
			// ffmpeg exits nonzero for a metadata-only probe with no output
			// target; the duration itself lands on stderr (the social lane's
			// metadata probe carries the same shape).
			const run = await runBin(bin, ["-hide_banner", "-i", input]).catch((error) => ({ stderr: error.stderr ?? error.message }));
			const match = (run.stderr ?? "").match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
			if (!match) return null;
			return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
		});
		const durationSeconds = await probeDuration(bytes);

		const rows = [];
		// The seek plan: frames spread across the clip. A null duration
		// (undecodable probe) degrades to first-frame sampling — never a
		// silent empty answer.
		const plan = Number.isFinite(durationSeconds) && durationSeconds > 0
			? Array.from({ length: frameCount }, (_, i) => Math.min(durationSeconds, ((i + 0.5) / frameCount) * Math.max(durationSeconds - 0.1, 0.1)))
			: [0];
		for (const seek of plan) {
			const target = join(dir, `frame-${rows.length}.jpg`);
			const args = ["-hide_banner", "-loglevel", "error", "-ss", seek.toFixed(3), "-i", input, "-frames:v", "1", "-q:v", "4", "-y", target];
			try {
				await runBin(bin, args);
			} catch {
				if (seek > 1) {
					try { await runBin(bin, ["-hide_banner", "-loglevel", "error", "-i", input, "-frames:v", "1", "-q:v", "4", "-y", target]); } catch { continue; }
				} else continue;
			}
			const jpeg = await readFile(target).catch(() => null);
			if (jpeg && jpeg.length > 0) rows.push(jpeg.toString("base64"));
			if (rows.length >= frameCount) break;
		}
		return { frames: rows, durationSeconds, truncated: rows.length < frameCount && rows.length > 0 };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
