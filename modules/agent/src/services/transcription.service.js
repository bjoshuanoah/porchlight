// transcription.service.js — the member audio attachment's transcription
// stage of record (PORCH-218, Brian Dec 16, 2026: "What if I want my agent
// to transcribe an audio file for me?").
//
// A member hands an audio file to their agent in conversation; this stage
// turns its speech into the transcript text the turn reasons over. The
// machinery of record:
//
// - Decode: the pipeline's bundled ffmpeg binary decodes ANY member audio
//   container (mp3/m4a/ogg/flac/wav…) to 16 kHz mono f32le PCM — the one
//   shape every whisper-class engine consumes. npm-only, no sidecars.
// - Model: the whisper-class ONNX model of record, provisioned into the
//   hub's model cache by the SAME provisioning functions `porchlight
//   setup` runs (the shared tool-dependency family of record — the model
//   downloads ONCE at provision time, the stage's only outbound call).
// - The turn-time transcription is EGRESS-FREE: model on disk, decode on
//   the hub's own compute, no network anywhere (remote model loads are
//   disabled at composition). An unprovisioned stage refuses with plain
//   language — never a download inside a turn, never a silent failure —
//   and the hub's Tools surface renders the family's provisioned state
//   beside every other dependency.

import { spawn } from "node:child_process";
import { loadToolDependencyManifest, WHISPER_MODEL_ID, whisperModelCacheDir } from "@porchlight/shared";

/** The audio duration ceiling of record [assumed at build: a member audio
 * attachment transcribes a clip up to 30 minutes; longer refuses with the
 * plain next step]. Whisper-class transcription is O(duration); a bounded
 * ceiling keeps a turn from hanging on a two-hour recording. */
export const MAX_AUDIO_DURATION_SECONDS = 30 * 60;

/** Bounded wall time for the decode run — a hostile file refuses under the
 * ceiling, never hangs a turn. */
const DECODE_TIMEOUT_MS = 120_000;

/** The f32le PCM rate the decode produces (the whisper-class input rate). */
export const TRANSCRIBE_SAMPLE_RATE = 16_000;

/**
 * Run the ffmpeg binary with the given args; write `input` bytes to stdin
 * when given, collect stdout bytes, keep only a bounded stderr tail (a
 * hostile input cannot grow it unboundedly — the repo's runBin shape).
 * @param {string} bin
 * @param {string[]} args
 * @param {{ input?: Buffer | null }} [opts]
 */
function runBin(bin, args, { input = null } = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, { stdio: input != null ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"] });
		let stdout = Buffer.alloc(0);
		let stderr = "";
		const done = (error) => {
			clearTimeout(timer);
			if (error) reject(error);
			else resolve({ stdout, stderr });
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			done(new Error("the audio decode exceeded its two-minute ceiling and was stopped"));
		}, DECODE_TIMEOUT_MS);
		child.stdout.on("data", (chunk) => { stdout = Buffer.concat([stdout, chunk]); });
		child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-8000); });
		child.on("error", (error) => done(new Error(`the ffmpeg binary could not run (${error.message})`)));
		child.on("close", (code) => {
			if (code === 0) done(null);
			else done(new Error(`the audio decode refused (exit ${code}): ${stderr.trim().split("\n").at(-1) ?? "unknown container"}`));
		});
		if (input != null) {
			child.stdin.on("error", (error) => done(new Error(`the audio bytes could not be written (${error.message})`)));
			child.stdin.end(input);
		}
	});
}

async function ffmpegPath() {
	const module = await import("ffmpeg-static");
	return module.default;
}

/**
 * The transcription stage of record. Composed per hub with the tooldeps
 * root of record; the manifest's `whisper` row (the shared provision
 * family) gates every transcription with the never-claims-unprovisioned
 * law. The pipeline load is lazy on first use and cached in-process.
 */
export class TranscriptionService {
	/**
	 * @param {{
	 *   toolDepsRoot: string | null,
	 *   loadToolDeps?: (root: string) => unknown,
	 *   ffmpeg?: string,
	 *   loadPipeline?: (() => Promise<{ transcribe: (audio: Float32Array) => Promise<{ text: string | null }> }>) | null,
	 *   maxDurationSeconds?: number,
	 *   log?: (...args: unknown[]) => void,
	 * }} deps
	 */
	constructor({ toolDepsRoot, loadToolDeps = loadToolDependencyManifest, ffmpeg = null, loadPipeline = null, maxDurationSeconds = MAX_AUDIO_DURATION_SECONDS, log = () => {} } = {}) {
		this.toolDepsRoot = toolDepsRoot ?? null;
		this.loadToolDeps = loadToolDeps;
		this.ffmpeg = ffmpeg;
		this.loadPipeline = loadPipeline;
		this.maxDurationSeconds = maxDurationSeconds;
		this.log = log;
		/** @type {Promise<object> | null} the in-process pipeline cache */
		this.pipelinePromise = null;
	}

	/**
	 * The stage's posture of record for the surface that asks: is the
	 * transcription stage provisioned on this hub? The manifest row reads
	 * live (re-probed at every use — never a stale copy). Nothing invented:
	 * an absent manifest is the unprovisioned state.
	 */
	status() {
		const row = this.#manifestRow();
		if (row?.state === "ok") return { provisioned: true };
		return {
			provisioned: false,
			reason: row?.reason ?? "the transcription stage is not provisioned on this hub yet — the hub provisions it at runtime setup and re-provisions it on every boot",
		};
	}

	#manifestRow() {
		if (!this.toolDepsRoot) return null;
		try {
			const manifest = this.loadToolDeps(this.toolDepsRoot);
			return manifest?.whisper ?? null;
		} catch {
			return null;
		}
	}

	/**
	 * Transcribe one landed member audio file. Returns the transcript the
	 * turn's hand-off note composes, or the plain-language refusal shape
	 * (never a throw into the composer's socket, never a silent skip).
	 * @param {{ bytes: Buffer, fileName: string }} input
	 * @returns {Promise<{ text: string, refused: null } | { text: null, refused: string }>}
	 */
	async transcribe({ bytes, fileName }) {
		void fileName;
		const stage = this.status();
		if (!stage.provisioned) {
			return { text: null, refused: `Audio transcription isn't available on this hub yet. ${stage.reason} The file itself lives in the member's workspace unchanged.` };
		}
		if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
			return { text: null, refused: "The audio file's bytes could not be read back from the workspace — nothing was transcribed." };
		}
		let audio;
		try {
			audio = await this.#decode(bytes);
		} catch (cause) {
			return { text: null, refused: `The audio could not be decoded: ${cause?.message ?? "unknown container"}. Tell the member plainly — nothing was transcribed.` };
		}
		if (audio.floats.length === 0) {
			return { text: null, refused: "The audio file decoded empty — nothing was transcribed. Tell the member plainly." };
		}
		if (audio.durationSeconds > this.maxDurationSeconds) {
			return {
				text: null,
				refused:
					`The audio runs ${Math.round(audio.durationSeconds / 60)} minutes — beyond the ${Math.round(this.maxDurationSeconds / 60)}-minute transcription ceiling (the stage's bounded work). ` +
					"Tell the member to send a shorter clip; nothing was transcribed and nothing was truncated.",
			};
		}
		const pipe = await this.#ensurePipeline();
		try {
			const result = await pipe.transcribe(audio.floats);
			const text = typeof result?.text === "string" ? result.text.trim() : "";
			if (text.length === 0) {
				return { text: null, refused: "The transcription heard no speech in the file — the explicit no-speech answer, never a silent skip." };
			}
			return { text: text.length > 0 ? text : null, refused: null };
		} catch (cause) {
			return { text: null, refused: `The transcription stage refused: ${cause?.message ?? "unknown failure"}. Tell the member plainly — nothing was transcribed.` };
		}
	}

	/** Decode any member container to 16 kHz mono f32le PCM bytes. */
	async #decode(bytes) {
		const bin = this.ffmpeg ?? (await ffmpegPath());
		const run = await runBin(bin, [
			"-hide_banner", "-loglevel", "error",
			"-i", "-",
			"-ac", "1", "-ar", String(TRANSCRIBE_SAMPLE_RATE), "-f", "f32le", "-",
		], { input: bytes });
		const flat = new Float32Array(run.stdout.byteLength / 4);
		for (let i = 0; i < flat.length; i++) flat[i] = run.stdout.readFloatLE(i * 4);
		return { floats: flat, durationSeconds: flat.length / TRANSCRIBE_SAMPLE_RATE };
	}

	/** The whisper-class pipeline of record: lazy first use, cached. The
	 * model reads ONLY the hub's provisioned cache — remote model loads are
	 * disabled at composition (the egress-free turn law). */
	async #ensurePipeline() {
		if (!this.pipelinePromise) {
			this.pipelinePromise = (async () => {
				if (this.loadPipeline) return this.loadPipeline();
				const { pipeline, env } = await import("@huggingface/transformers");
				// The model reads ONLY the hub's provisioned cache of record (the
				// shared whisper family laid it down) — remote model loads are
				// disabled at composition (the egress-free turn law).
				env.cacheDir = whisperModelCacheDir(this.toolDepsRoot);
				env.localModelPath = whisperModelCacheDir(this.toolDepsRoot);
				env.allowRemoteModels = false;
				return {
					async transcribe(audio) {
						const pipe = await pipeline("automatic-speech-recognition", WHISPER_MODEL_ID, { dtype: "q8" });
						const out = await pipe(audio, { chunk_length_s: 30, stride_length_s: 5 });
						return { text: typeof out?.text === "string" ? out.text : String(out?.text ?? "") };
					},
				};
			})();
		}
		return this.pipelinePromise;
	}
}
