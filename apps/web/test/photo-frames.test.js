// PORCH-141 requeue: the one file → recognition-frame path every People &
// Things upload rides (enrollment + watchlist examples). The helper needs
// browser decode/encode primitives; the test injects deterministic fakes
// (a fixed-size fake bitmap, a fake canvas that records its drawImage
// target, a counting btoa) and pins the REAL behavior: downscale-to-long-
// edge geometry, JPEG re-encode, base64 payload shape of record, the
// refusal rules the dialogs' copy depends on, and the three-frame cap.
import { test } from "node:test";
import assert from "node:assert/strict";

/** A fake ImageBitmap: only width/height matter for the geometry. */
function bitmap(width, height) {
  return { width, height, closed: false, close() { this.closed = true; } };
}

/** The base64 of record for the fake canvas output. */
const PAYLOAD = "b64(" + [..."frame-bytes"].reduce((n, ch) => n + (ch.charCodeAt(0) & 0xff), 0) + ")";
const jpegFile = () => ({ type: "image/jpeg" });

/** Browser-primitive stubs of record; returns the recorded encodes/draws. */
function stubBrowser({ undecodable = false, size = [3200, 2400] } = {}) {
  const recordings = { draws: [], encodes: [] };
  globalThis.createImageBitmap = async () => (undecodable ? Promise.reject(new Error("corrupt")) : bitmap(size[0], size[1]));
  globalThis.document = {
    createElement() {
      const canvas = { width: 0, height: 0 };
      const element = {
        getContext: () => ({
          drawImage: (_bmp, x, y, w, h) => recordings.draws.push({ width: canvas.width, height: canvas.height, x, y, w, h }),
        }),
        toBlob: (resolve, type, quality) => {
          recordings.encodes.push({ type, quality });
          resolve({ arrayBuffer: async () => new TextEncoder().encode("frame-bytes").buffer });
        },
      };
      Object.defineProperty(element, "width", { get: () => canvas.width, set: (v) => { canvas.width = v; } });
      Object.defineProperty(element, "height", { get: () => canvas.height, set: (v) => { canvas.height = v; } });
      return element;
    },
  };
  globalThis.btoa = (binary) => "b64(" + [...binary].reduce((n, ch) => n + (ch.charCodeAt(0) & 0xff), 0) + ")";
  return recordings;
}

const loadHelper = async () => await import("../src/photo-frames.js");

test("frames: a JPEG pick downsizes to the 1600 long edge and re-encodes jpeg", async () => {
  const recordings = stubBrowser();
  const { framesFromFiles } = await loadHelper();
  const { frames, refused } = await framesFromFiles([jpegFile()]);
  assert.equal(refused, false);
  assert.equal(frames.length, 1);
  // 3200×2400 scales to 1600×1200 (the long edge of record is the cap).
  assert.deepEqual(recordings.draws, [{ width: 1600, height: 1200, x: 0, y: 0, w: 1600, h: 1200 }]);
  assert.deepEqual(recordings.encodes, [{ type: "image/jpeg", quality: 0.85 }]);
  assert.deepEqual(frames[0], { format: "jpeg", data: PAYLOAD });
});

test("frames: a small image passes through at its own size, never upscaled", async () => {
  const recordings = stubBrowser({ size: [640, 480] });
  const { framesFromFiles } = await loadHelper();
  const { frames, refused } = await framesFromFiles([jpegFile()]);
  assert.equal(refused, false);
  assert.deepEqual(recordings.draws, [{ width: 640, height: 480, x: 0, y: 0, w: 640, h: 480 }]);
  assert.deepEqual(frames[0], { format: "jpeg", data: PAYLOAD });
});

test("frames: non-JPEG picks refuse without discarding usable companions", async () => {
  stubBrowser();
  const { framesFromFiles } = await loadHelper();
  assert.deepEqual(await framesFromFiles([{ type: "image/png" }]), { frames: [], refused: true });
  const mixed = await framesFromFiles([jpegFile(), { type: "image/png" }]);
  assert.equal(mixed.frames.length, 1);
  assert.equal(mixed.refused, true);
  assert.deepEqual(mixed.frames[0], { format: "jpeg", data: PAYLOAD });
});

test("frames: an undecodable file counts as refused, not a guessed frame", async () => {
  stubBrowser({ undecodable: true });
  const { framesFromFiles } = await loadHelper();
  assert.deepEqual(await framesFromFiles([jpegFile()]), { frames: [], refused: true });
});

test("frames: the pick cap of record is three frames", async () => {
  stubBrowser();
  const { framesFromFiles } = await loadHelper();
  const { frames } = await framesFromFiles(Array.from({ length: 5 }, jpegFile));
  assert.equal(frames.length, 3);
});
