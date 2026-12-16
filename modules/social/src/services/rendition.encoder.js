/**
 * Codec-backed rendition encoder (PORCH-044, media pipeline TS 5: "every
 * lower-quality shareable version is generated on the hub server, never on
 * a device").
 *
 * The hub is the one party that decodes original media and produces the
 * rendition set; member devices never transcode. Two encoder families:
 *
 * - Images: sharp (libvips) resizes into the width-rung ladder and encodes
 *   WebP (broad browser support) with EXIF orientation baked in.
 * - Video: ffmpeg (npm-delivered ffmpeg-static binary, spawned as its own
 *   process — never linked) produces the video rendition set — a JPEG
 *   poster frame plus one playable H.264/AAC MP4 rendition; original-
 *   quality playback stays the explicit archive action.
 *
 * Determinism note: encoders are production codecs, not fixtures. Tests
 * verify decodability + dimensions + budget, never byte equality of
 * encoded output (codec output is version-stable, not byte-stable).
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegStatic from "ffmpeg-static";
import sharp from "sharp";
import { typedError } from "./media.service.js";

/** Rendition format of record: rendition asset rows carry `format` (v2). */
export const RENDITION_FORMAT_V2 = "porchlight-rendition/2";

const UNDECODABLE_MESSAGE = "The hub cannot decode this media.";

function undecodable(extra = {}) {
  return typedError("E_MEDIA_UNDECODABLE", UNDECODABLE_MESSAGE, { httpStatus: 415, ...extra });
}

/**
 * Run a codec binary with optional stdin input and collect buffer output.
 * stdin is CLOSED right after the input write (EOF finalizes the ffmpeg
 * read of a piped original); the bytes never touch server-local staging.
 */
function runBin(bin, args, { timeoutMs, input = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"] });
    const stdout = [];
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`codec binary timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => {
      // ffmpeg prints stream info on stderr; keep only the tail (a hostile
      // input cannot grow it unboundedly).
      stderr = (stderr + chunk.toString("utf8")).slice(-8000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const out = Buffer.concat(stdout);
      if (code !== 0 && out.length === 0) {
        reject(Object.assign(new Error(`${bin} exited ${code}`), { stderr }));
        return;
      }
      resolve({ stdout: out, stderr, code });
    });
    if (input !== null) {
      child.stdin.end(input);
    }
  });
}

/**
 * Effective display dimensions of an image the way browsers see them: the
 * EXIF orientation is honored (flipped orientations swap width/height).
 */
export async function imageMetadata(originalBytes) {
  let meta;
  try {
    meta = await sharp(originalBytes, { pages: -1 }).metadata();
  } catch {
    throw undecodable();
  }
  if (!meta?.width || !meta?.height) {
    throw undecodable();
  }
  const swap = meta.orientation >= 5 && meta.orientation <= 8;
  return {
    width: swap ? meta.height : meta.width,
    height: swap ? meta.width : meta.height,
    animated: (meta.pages ?? 1) > 1,
    sourceFormat: meta.format ?? null,
  };
}

/*
 * Video operations need a SEEKABLE demuxer (mp4/webm/mov commonly carry
 * their index at the end of the stream — "partial file" errors on a pipe).
 * The original spools to a temp file for the encoder lifetime, deleted in
 * the finally — the only staging in the pipeline, encoder-local, never a
 * rendition or archive path.
 */
async function withVideoSpooled(originalBytes, work) {
  const dir = await mkdtemp(join(tmpdir(), "porchlight-video-"));
  const input = join(dir, "original");
  try {
    await writeFile(input, originalBytes);
    return await work(input, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Video metadata via the bundled ffmpeg: display dimensions + duration. */
export async function videoMetadata(originalBytes) {
  return withVideoSpooled(originalBytes, async (input) => {
    let stderr = "";
    try {
      const result = await runBin(ffmpegPath(), ["-hide_banner", "-i", input], { timeoutMs: 30_000 });
      stderr = result.stderr;
    } catch (error) {
      // ffmpeg exits nonzero for a probe with no output target; the
      // metadata itself lands on stderr. Hard failures fall through.
      stderr = error.stderr ?? "";
    }
    // PORCH-121: the stamp of record is the DISPLAY geometry (models.js:
    // "the probe's effective display dims, EXIF-rotated"). The stream line
    // states the coded dims; a phone-portrait clip encodes as 1920x1080
    // landscape and carries the portrait display matrix. ffmpeg repeats
    // the rotation as an indented "displaymatrix: rotation of N degrees"
    // side-data line inside the stream's block (the legacy `rotate` tag
    // surfaces through the same line on the demuxer), so the probe reads
    // stream-wise and swaps the dims when the rotation is a quarter-turn.
    const dims = { width: null, height: null, rotated: false };
    let inVideoStream = false;
    for (const line of stderr.split("\n")) {
      if (/Input #|Output #|Stream #/.test(line)) {
        inVideoStream = /Stream #\S+.*Video: /.test(line);
        if (inVideoStream) {
          const match = /, (\d+)x(\d+)/.exec(line);
          dims.width = match ? Number(match[1]) : null;
          dims.height = match ? Number(match[2]) : null;
          dims.rotated = false;
        }
      } else if (inVideoStream && /displaymatrix/.test(line)) {
        const rotation = /rotation of (-?[\d.]+) degrees/.exec(line);
        dims.rotated = Boolean(rotation) && Math.abs(Math.round(Number(rotation[1]))) % 180 === 90;
      }
    }
    if (dims.width == null) {
      throw undecodable();
    }
    if (dims.rotated) {
      const width = dims.width;
      dims.width = dims.height;
      dims.height = width;
    }
    const duration = /Duration: (\d+):(\d+):(\d+\.?\d*)/.exec(stderr);
    return {
      width: dims.width,
      height: dims.height,
      durationSeconds: duration
        ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])
        : null,
      hasAudio: /Stream #\S+.*Audio: /.test(stderr),
    };
  });
}

/** ffmpeg binary path (ffmpeg-static's npm-delivered per-platform binary). */
function ffmpegPath() {
  return ffmpegStatic;
}

/**
 * One image rung of the ladder (TS 5 responsive rendition ladder). The
 * rung width is clamped to the original (never upscaled — a surface must
 * not fetch a rendition materially larger than it renders), rotation is
 * baked per EXIF, and the pixels encode WebP.
 */
export async function encodeImageRendition(originalBytes, targetWidth) {
  let meta;
  let rendered;
  try {
    meta = await sharp(originalBytes, { pages: -1 }).metadata();
    rendered = await sharp(originalBytes, { pages: -1 })
      .rotate()
      .resize({ width: Math.min(targetWidth, meta.width || targetWidth), withoutEnlargement: true })
      .webp({ quality: 80, effort: 4 })
      .toBuffer({ resolveWithObject: true });
  } catch (error) {
    throw undecodable({ cause: error });
  }
  return {
    bytes: rendered.data,
    width: rendered.info.width,
    height: rendered.info.height,
    contentType: "image/webp",
  };
}

function evenWidth(width, sourceWidth) {
  return Math.min(Math.max(2, width), sourceWidth) % 2 === 0
    ? Math.min(Math.max(2, width), sourceWidth)
    : Math.min(Math.max(2, width), sourceWidth) - 1;
}

/**
 * One playable video rendition (H.264/AAC MP4, faststart) scaled to the
 * rung width (clamped to the source, even dimensions) — the timeline's
 * inline playback quality. Audio streams ride along at 96k.
 */
export async function encodeVideoPlayable(originalBytes, source, targetWidth) {
  return withVideoSpooled(originalBytes, async (input, dir) => {
    const output = join(dir, "playable.mp4");
    await runBin(
      ffmpegPath(),
      [
        "-hide_banner", "-loglevel", "error", "-y",
        "-i", input,
        "-vf", `scale=${evenWidth(targetWidth, source.width)}:-2`,
        "-c:v", "libx264", "-crf", "28", "-preset", "veryfast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "96k",
        "-movflags", "+faststart",
        output,
      ],
      { timeoutMs: 600_000 },
    );
    const bytes = await readFile(output);
    if (bytes.length === 0) throw undecodable();
    // The rendition row carries the playable's own display dims (the
    // scaled stream, not the original) — the client's media width source.
    const meta = await videoMetadata(bytes);
    return {
      bytes,
      width: meta.width,
      height: meta.height,
      durationSeconds: meta.durationSeconds,
      contentType: "video/mp4",
    };
  });
}

/**
 * Poster frame (JPEG) for a video post, taken at ~10% into the clip (a
 * moment mid-action beats a black first frame) and scaled to the poster
 * rung width (never upscaled). A failed near-end seek retries from frame 0.
 */
export async function encodeVideoPoster(originalBytes, source, targetWidth) {
  const args = (input, output, seek) => [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", seek, "-i", input,
    "-frames:v", "1",
    "-vf", `scale=${evenWidth(targetWidth, Math.max(2, source.width))}:-2`,
    "-q:v", "3", output,
  ];
  return withVideoSpooled(originalBytes, async (input, dir) => {
    const output = join(dir, "poster.jpg");
    const seekSeconds = source.durationSeconds ? String(Math.max(0.1, source.durationSeconds * 0.1)) : "0";
    try {
      await runBin(ffmpegPath(), args(input, output, seekSeconds), { timeoutMs: 120_000 });
    } catch {
      // A short clip can fail the near-end seek; retry from frame 0.
      await runBin(ffmpegPath(), args(input, output, "0"), { timeoutMs: 120_000 }).catch((error) => {
        error.httpStatus = 415;
        throw error;
      });
    }
    const bytes = await readFile(output);
    if (bytes.length === 0) throw undecodable();
    const shape = await sharp(bytes).metadata();
    return { bytes, width: shape.width, height: shape.height, contentType: "image/jpeg" };
  });
}

/**
 * PORCH-209 (vision on referenced media): the frame count a clip carries
 * into the agent's turn — spread across the clip's timeline, density
 * extras at longer durations, capped at six (the build frame-plan decision:
 * 3 frames reads a short clip like photos, long clips earn up to three
 * extra spread samples; never a raw video pass).
 * @param {number|null} durationSeconds
 * @returns {number}
 */
export function visionFrameCount(durationSeconds) {
  const seconds = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
  if (seconds <= 12) return 3;
  if (seconds <= 60) return 4;
  if (seconds <= 300) return 5;
  return 6;
}

/**
 * The seek timestamps of the frame plan: evenly spread from the clip's
 * start to just before its end (the last frame's seek avoids the tail).
 * @param {number|null} durationSeconds
 * @param {number} count
 * @returns {number[]}
 */
export function visionFrameTimes(durationSeconds, count) {
  const duration = Math.max(0, Number(durationSeconds) || 0);
  const n = Math.max(1, Math.min(12, Math.round(Number(count) || 1)));
  const last = Math.max(0, duration - 0.05);
  if (n === 1) return [duration > 0 ? last / 2 : 0];
  return Array.from({ length: n }, (_, index) => (last * index) / (n - 1));
}

/**
 * Sample a playable video's agent-vision frames (PORCH-209): the clip's
 * timeline spread reads like photos — one JPEG per planned seek, extracted
 * hub-side with the pipeline's bundled ffmpeg. The playable's bytes never
 * return; frames are the only product (a failing seek's frames skip to the
 * encoder's honest failure — undecodable media never fakes pixels).
 * @param {Buffer} playableBytes the playable rendition's bytes
 * @param {{ durationSeconds?: number | null }} source
 * @returns {Promise<Array<{ bytes: Buffer, contentType: "image/jpeg" }>>}
 */
export async function sampleVisionFrames(playableBytes, { durationSeconds = null } = {}) {
  const seconds = Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0 ? Number(durationSeconds) : null;
  const count = seconds != null ? visionFrameCount(seconds) : 3;
  const times = seconds != null ? visionFrameTimes(seconds, count) : Array.from({ length: count }, (_, index) => index);
  const seekArgs = (input, output, seek) => [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", String(seek), "-i", input,
    "-frames:v", "1",
    "-q:v", "3", output,
  ];
  return withVideoSpooled(playableBytes, async (input, dir) => {
    const frames = [];
    for (const [index, seek] of times.entries()) {
      const output = join(dir, `frame-${index}.jpg`);
      try {
        await runBin(ffmpegPath(), seekArgs(input, output, seek), { timeoutMs: 120_000 });
      } catch {
        // A seek past a very short clip can fail; retry from frame 0 so a
        // plan whose tail exceeds the container still reads its frames.
        await runBin(ffmpegPath(), seekArgs(input, output, 0), { timeoutMs: 120_000 });
      }
      const bytes = await readFile(output).catch(() => null);
      if (!bytes || bytes.length === 0) continue;
      frames.push({ bytes, contentType: "image/jpeg" });
    }
    if (frames.length === 0) throw undecodable();
    return frames;
  });
}
