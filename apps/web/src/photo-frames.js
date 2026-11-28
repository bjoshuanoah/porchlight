/**
 * The one file → recognition-frame path for every People & Things upload
 * (PORCH-141 requeue, Nov 28, 2026). Enrollment and watchlist-example
 * dialogs all upload up to three JPEG frames as base64 in JSON, and the
 * recognition plane's body cap of record is 10 MiB — full-resolution phone
 * JPEGs (1–5 MB each) ride base64 ×4/3, so three raw frames can exceed the
 * cap even with the hub's scoped parser fixed. Every dialog therefore
 * downsizes to a detector-appropriate long edge BEFORE encoding, through
 * this helper. One code path: no per-dialog FileReader duplicates.
 *
 * The dialogs' refused handling is preserved verbatim: non-JPEG picks (and
 * decode failures) mark `refused`, and the caller shows "Use a JPEG photo."
 * only when nothing usable was picked.
 */

/** Detection-friendly resolution of record for uploaded frames: the local
 * detector stages (YuNet-class face detection, OCR-class plate reads) work
 * from a few hundred pixels; 1600 keeps phone-photo detail at a frame size
 * three of which always fit the 10 MiB cap. */
const LONG_EDGE = 1600;
const JPEG_QUALITY = 0.85;
const FRAME_LIMIT = 3;

/**
 * Decode → resize → re-encode one JPEG to the plane's frame shape
 * ({ format: "jpeg", data: <base64> }), long edge bounded to LONG_EDGE.
 * Null = not a decodable JPEG.
 */
async function jpegFrame(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    const scale = Math.min(1, LONG_EDGE / Math.max(bitmap.width, bitmap.height, 1));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return { format: "jpeg", data: btoa(binary) };
  } finally {
    bitmap.close?.();
  }
}

/**
 * The dialogs' pick handler of record: one file list → { frames, refused },
 * capped at three frames. A non-file entry (or a file that is not real
 * JPEG-formatted content) refuses without discarding the usable frames
 * picked alongside it — the caller's copy rules stay unchanged.
 */
export async function framesFromFiles(files) {
  const picked = (Array.isArray(files) ? files : Array.from(files ?? [])).slice(0, FRAME_LIMIT);
  const frames = [];
  let refused = false;
  for (const file of picked) {
    if (!file || file.type !== "image/jpeg") {
      refused = true;
      continue;
    }
    const frame = await jpegFrame(file);
    if (frame) frames.push(frame);
    else refused = true;
  }
  return { frames, refused };
}
