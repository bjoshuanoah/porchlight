// media-intake + transcription tests (PORCH-218): the media hand-off's
// machinery of record against REAL bytes — a real ffmpeg-rendered MP4
// decodes to real JPEG frames, a real WAV decodes to PCM float rows. The
// spawn seams ride the npm-delivered binaries (never linked, never
// networked); where the machine differs the injected seam keeps the
// contract testable.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import ffmpegStatic from "ffmpeg-static";
import { TranscriptionService, TRANSCRIBE_SAMPLE_RATE } from "../src/services/transcription.service.js";
import { videoFrameRows, VIDEO_FRAME_COUNT } from "../src/services/media-intake.service.js";

const pExecFile = promisify(execFile);

/** A real, decodable sample video: ffmpeg renders an H.264/AAC MP4 clip
 * with sound (the same fixture discipline the social pipeline tests ride). */
async function sampleVideoBytes({ seconds = 2 } = {}) {
	const dir = await mkdtemp(join(tmpdir(), "porchlight-media-test-"));
	const out = join(dir, "clip.mp4");
	try {
		await pExecFile(ffmpegStatic, [
			"-hide_banner", "-loglevel", "error", "-y",
			"-f", "lavfi", "-i", `testsrc2=size=320x240:rate=12:duration=${seconds}`,
			"-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
			"-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-pix_fmt", "yuv420p",
			"-c:a", "aac", "-shortest",
			out,
		]);
		return { bytes: await readFile(out), cleanup: () => rm(dir, { recursive: true, force: true }) };
	} catch (error) {
		await rm(dir, { recursive: true, force: true });
		throw error;
	}
}

/** A real WAV (16-bit PCM sine) the decode consumes. */
function wavBytes({ seconds = 1, sampleRate = 16000, frequency = 500 } = {}) {
	const samples = Math.round(seconds * sampleRate);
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
	for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin((i * frequency) / sampleRate) * 10000), 44 + i * 2);
	return pcm;
}

test("PORCH-218 a real MP4 samples into real JPEG frames spread across the clip — never the playable bytes", async (t) => {
	const { bytes, cleanup } = await sampleVideoBytes({ seconds: 2 });
	t.after(cleanup);
	const sampled = await videoFrameRows(bytes);
	assert.equal(sampled.frames.length, VIDEO_FRAME_COUNT, "the frame plan of record lands its frames");
	assert.ok(sampled.durationSeconds != null && sampled.durationSeconds >= 1.5, `the probe read the real duration (${sampled.durationSeconds})`);
	for (const frame of sampled.frames) {
		const jpeg = Buffer.from(frame, "base64");
		assert.ok(jpeg.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), "every sampled frame is a real JPEG payload");
	}
	// Spread: distinct frames across a moving-pattern clip differ.
	assert.ok(new Set(sampled.frames).size > 1, "the frames differ — the plan favors the clip's timeline");
	// Junk bytes degrade honestly: no frames, no fake pixels.
	const junk = await videoFrameRows(Buffer.from("not a video at all"));
	assert.equal(junk.frames.length, 0);
});

test("PORCH-218 the transcription stage's decode turns a real WAV into 16 kHz mono f32 rows", async () => {
	// The unprovisioned posture (no manifest root): the stage's plain-language answer.
	const stageWithFakeEngine = new TranscriptionService({
		toolDepsRoot: null,
		loadPipeline: async () => { throw new Error("not reached"); },
	});
	const refusal = await stageWithFakeEngine.transcribe({ bytes: wavBytes(), fileName: "memo.wav" });
	assert.equal(refusal.text, null);
	assert.match(refusal.refused, /not provisioned on this hub yet/i, "the unprovisioned posture is the stage's plain-language answer");
	assert.doesNotMatch(refusal.refused, /porchlight setup|re-run/i, "no reason text ever instructs a terminal command (PORCH-214 ac-8)");

	// The provisioned posture with a real decode and a stub engine: the
	// stage's decode shape (16 kHz mono f32) drives the stub's answer.
	const seen = { audio: null };
	const provisioned = new TranscriptionService({
		toolDepsRoot: "/x",
		loadToolDeps: () => ({ whisper: { state: "ok", path: "/models/whisper" } }),
		loadPipeline: async () => ({
			transcribe: async (audio) => {
				seen.audio = audio;
				assert.ok(audio instanceof Float32Array);
				return { text: "hello there" };
			},
		}),
	});
	const out = await provisioned.transcribe({ bytes: wavBytes({ seconds: 1, frequency: 500 }), fileName: "memo.wav" });
	assert.equal(out.text, "hello there");
	assert.equal(out.refused, null);
	assert.ok(Math.abs(seen.audio.length / TRANSCRIBE_SAMPLE_RATE - 1) < 0.1, `the decode read the real duration (${seen.audio.length / TRANSCRIBE_SAMPLE_RATE}s)`);
	assert.ok(seen.audio.length >= TRANSCRIBE_SAMPLE_RATE - 1, "one second of audio decodes to the full 16 kHz sample count");
});

test("PORCH-218 the transcription stage's posture: the manifest row gates every transcription with plain language", async () => {
	const missing = new TranscriptionService({ toolDepsRoot: "/no-such-root", loadPipeline: async () => null });
	const posture = missing.status();
	assert.equal(posture.provisioned, false);
	// A failed provision row carries its reason into the refusal verbatim.
	const failedRow = new TranscriptionService({
		toolDepsRoot: "/x",
		loadPipeline: async () => null,
		loadToolDeps: () => ({ whisper: { state: "failed", reason: "the model download failed once" } }),
	});
	const failed = await failedRow.transcribe({ bytes: Buffer.alloc(10), fileName: "memo.wav" });
	assert.equal(failed.text, null);
	assert.match(failed.refused, /the model download failed once/, "the manifest's own reason is the member's answer, never a generic shrug");
});
