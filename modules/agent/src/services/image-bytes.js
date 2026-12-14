// image-bytes.js — the image byte carriers of record (PORCH-192). One
// decode point for every image payload shape the V1 image shapes ride:
// data URIs, base64 strings, and the wire's object carriers ({b64_json},
// {base64}, {image_url:{url}}). A url-only payload decodes to NOTHING —
// the external image-API absence pin of record: image bytes are never
// fetched from outside the hub, and an external URL is never followed.
//
// Magic-byte sniffing of record: the landed extension and mime name what
// the bytes actually are — never a guessed format.

const MAGIC = Object.freeze([
	{ test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), ext: "png", mime: "image/png" },
	{ test: (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), ext: "jpg", mime: "image/jpeg" },
	{ test: (b) => b.subarray(0, 6).toString("latin1").startsWith("GIF87a") || b.subarray(0, 6).toString("latin1").startsWith("GIF89a"), ext: "gif", mime: "image/gif" },
	{ test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP", ext: "webp", mime: "image/webp" },
]);

/** The magic-byte sniff of record for landed image bytes. */
export function imageOf(bytes) {
	for (const magic of MAGIC) {
		if (bytes instanceof Buffer && bytes.byteLength >= 12 && magic.test(bytes)) return { ext: magic.ext, mime: magic.mime };
	}
	return { ext: "img", mime: null };
}

/**
 * One payload of record → { bytes } (Buffer), or null:
 *   - "data:image/png;base64,xxxx"
 *   - raw base64 (the Ollama-class image carrier, or a bare b64 string)
 *   - { b64_json: "..." } / { base64: "..." } / { image_url: { url: ... } }
 * A data-URI-less plain URL (http/https/anything) NEVER fetches: null.
 * @param {unknown} payload
 * @returns {{ bytes: Buffer } | null}
 */
export function imageBytesOf(payload) {
	if (typeof payload === "string") {
		const dataUri = /^data:(image\/[a-z0-9.+-]+)\s*;\s*base64\s*,(.+)$/i.exec(payload.trim());
		if (dataUri) {
			const bytes = Buffer.from(dataUri[2].replace(/\s+/g, ""), "base64");
			return bytes.byteLength > 0 ? { bytes } : null;
		}
		const compact = payload.replace(/\s+/g, "");
		if (/^[A-Za-z0-9+/]+={0,2}$/.test(compact) && compact.length >= 16) {
			const bytes = Buffer.from(compact, "base64");
			return bytes.byteLength > 0 ? { bytes } : null;
		}
		return null; // a URL, a path, prose — never fetched, never guessed
	}
	if (payload && typeof payload === "object") {
		const b64 = typeof payload.b64_json === "string" ? payload.b64_json : typeof payload.base64 === "string" ? payload.base64 : null;
		if (b64) return imageBytesOf(b64);
		const inner = payload.image_url;
		if (inner && typeof inner === "object") return imageBytesOf(inner.url ?? null);
		return null;
	}
	return null;
}
