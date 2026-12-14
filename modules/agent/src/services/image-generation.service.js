// image-generation.service.js — the image family's hub implementation
// (PORCH-192, PORCH-I-013 pair 4). The runtime package declares the
// contract (ARTIFACTS_TOOL_CONTRACT: image_generate); this service rides
// the hub's inference machinery — the SAME profile resolution chain the
// conversation rides (the member-specific assignment, the agent-type
// default, the admin availability gate, the parental narrowing) — and
// produces an image through the V1 shapes of record:
//
//   1. Local generation: the member's resolved profile points at the
//      deployment's endpoint. For an openai-spec endpoint, the STANDARD
//      images-generation path rides the same stored credential seam —
//      the member's own compute, never an external service.
//   2. Model file output: a multimodal model's own emitted file. When
//      the generation path refuses, the service asks the model over its
//      chat protocol (through the profile-routed inference seam) and
//      lands whatever file the model's answer carries (the wire's image
//      payload carrier).
//
// External image APIs are ABSENT in V1 (the source pin): no external
// service is ever called, no key field exists, no spend surface exists.
// An answer that only carries an external image URL refuses — the bytes
// are never fetched from outside the hub. With no image-capable model,
// the honest-capability law holds: the service reports exactly what the
// endpoint said, the tool answers honestly, and NO image is fabricated.
import { imageBytesOf } from "./image-bytes.js";
import { AGENT_TYPE_HOUSEHOLD_MEMBER } from "../inference/profile-provider.js";
/** The generation ceiling of record [assumed at build: 60s; confirm at user-testing]. */
export const IMAGE_GENERATE_TIMEOUT_MS = 60_000;

export class ImageGenerationService {
	/**
	 * @param {{
	 *   resolve: (input: { memberId: string, agentType?: string | null }) => Promise<object>,
	 *     The ResolutionService seam — the SAME chain the conversation rides,
	 *     never a parallel path.
	 *   agentTypeFor?: (memberId: string) => string | Promise<string> | null,
	 *   endpoints: { findOne: (query: object) => Promise<object | null> },
	 *     The inference_endpoints store of record (a REFERENCE store: the
	 *     row carries serviceAddress and credentialRef, never credential
	 *     text).
	 *   secrets?: { findOne: (query: object) => Promise<object | null> } | null,
	 *   inference?: { complete: (request: object) => Promise<object> } | (() => object) | null,
	 *     The profile-routed inference seam of record (composition seam 1) —
	 *     the model-file-output shape rides it. Accepts the assembled seam
	 *     or a () => seam thunk (the assembly wires the router after this
	 *     service constructs; the thunk resolves it at first use).
	 *   fetch?: typeof fetch,
	 *     The endpoint transport seam (tests inject; the hub's own transport
	 *     reaches the deployment's own endpoint, never an external service).
	 *   timeoutMs?: number,
	 * }} deps
	 */
	constructor({ resolve, agentTypeFor = null, endpoints, secrets = null, inference = null, fetch: fetchImpl = fetch, timeoutMs = IMAGE_GENERATE_TIMEOUT_MS } = {}) {
		if (typeof resolve !== "function") {
			throw new TypeError("ImageGenerationService: resolve (the one resolution seam) is required — images resolve profiles the same way compute does, no parallel path");
		}
		if (!endpoints || typeof endpoints.findOne !== "function") {
			throw new TypeError("ImageGenerationService: the inference_endpoints store of record is required — an endpoint resolves behind every profile");
		}
		if (!fetchImpl || typeof fetchImpl !== "function") {
			throw new TypeError("ImageGenerationService: fetchImpl must be a fetch implementation");
		}
		if (inference != null && typeof inference !== "function" && typeof inference.complete !== "function") {
			throw new TypeError("ImageGenerationService: inference must be the profile-routed inference seam (complete) or a () => seam thunk");
		}
		this.resolve = resolve;
		this.agentTypeFor = agentTypeFor;
		this.endpoints = endpoints;
		this.secrets = secrets;
		this.inference = inference;
		this.fetchImpl = fetchImpl;
		this.timeoutMs = timeoutMs;
	}

	/**
	 * Generate one image for the acting member. The RETURN is the
	 * honest-capability shape: { generated: false, reason } — plain
	 * language the turn relays — or { generated: true, bytes, mime, via,
	 * profileId } for the tool to land through the workspace seam (the
	 * tool owns quarantine-free landing: quota, jail, audit).
	 *
	 * @param {{ memberId: string, prompt: string, sessionId?: string | null }} input
	 */
	async generate({ memberId, prompt, sessionId = null }) {
		if (typeof prompt !== "string" || prompt.trim().length === 0) {
			return { generated: false, reason: "An image needs a prompt — say what the image shows and try again." };
		}
		const agentType = (this.agentTypeFor ? await this.agentTypeFor(memberId) : null) ?? AGENT_TYPE_HOUSEHOLD_MEMBER;
		const resolution = await this.resolve({ memberId, agentType });
		if (resolution.state !== "resolved" || !resolution.profile) {
			return { generated: false, reason: `No image was generated: ${resolution.reason ?? "the member's model profile did not resolve."}` };
		}
		const profile = resolution.profile;
		const endpointRow = profile.endpointRef ? await this.endpoints.findOne({ _id: profile.endpointRef }) : null;
		if (!endpointRow || typeof endpointRow.serviceAddress !== "string" || endpointRow.serviceAddress.length === 0) {
			return {
				generated: false,
				reason: `No image was generated: the endpoint behind the member's model (model ${profile.modelId}, ${describeClass(profile.providerClass)}) is no longer configured — the hub admin needs to re-point it in LLM Settings.`,
			};
		}

		const shapes = [];
		if (profile.providerClass === "openai-spec") {
			const viaGeneration = await this.#generateViaImagesApi({ profile, endpointRow, prompt });
			if (viaGeneration.generated) return viaGeneration;
			shapes.push(viaGeneration.reason);
		}
		const viaEmission = await this.#generateViaModelEmission({ profile, prompt, sessionId, memberId });
		if (viaEmission.generated) return viaEmission;
		shapes.push(viaEmission.reason);
		return {
			generated: false,
			reason: `No image was generated: the member's model (${profile.modelId}, ${describeClass(profile.providerClass)}) has no image-generation path on this hub — ${shapes.join("; ")}. The image wasn't fabricated: the answer says so honestly.`,
		};
	}

	/**
	 * V1 shape 1: the deployment endpoint's standard images-generation
	 * path (openai-spec class). The stored credential seam resolves the
	 * authorization; a refusal is NEVER surfaced as endpoint internals.
	 */
	async #generateViaImagesApi({ profile, endpointRow, prompt }) {
		let response;
		try {
			const auth = await this.#credentialHeaders(endpointRow);
			const body = { model: profile.modelId, prompt, n: 1, response_format: "b64_json" };
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), this.timeoutMs);
			try {
				response = await this.fetchImpl(new URL("images/generations", endpointRow.serviceAddress), {
					method: "POST",
					headers: { "content-type": "application/json", ...auth },
					body: JSON.stringify(body),
					signal: controller.signal,
				});
			} finally {
				clearTimeout(timer);
			}
		} catch (cause) {
			if (cause?.code === "E_IMAGE_CREDENTIAL") return { generated: false, reason: `the endpoint's stored credential didn't resolve (${plain(cause)})` };
			return { generated: false, reason: `the images-generation call didn't reach the endpoint (${cause?.name === "AbortError" ? "the generation ceiling elapsed" : plain(cause)})` };
		}
		if (!response.ok) {
			return { generated: false, reason: `the endpoint refused the images-generation call (HTTP ${String(response.status)})` };
		}
		const doc = await response.json().catch(() => null);
		const entry = Array.isArray(doc?.data) ? doc.data[0] : null;
		const externalUrl = entry && typeof entry === "object" && typeof entry.url === "string" && !entry.b64_json && (entry.url.startsWith("http://") || entry.url.startsWith("https://"));
		if (externalUrl) {
			return { generated: false, reason: "the endpoint answered with an external image URL — V1 has no external image-API path, so the bytes were never fetched" };
		}
		const decoded =
			imageBytesOf(typeof entry?.b64_json === "string" ? entry.b64_json : null) ??
			imageBytesOf(typeof entry?.base64 === "string" ? entry.base64 : null);
		if (!decoded || decoded.bytes.byteLength === 0) {
			return { generated: false, reason: "the endpoint's answer carried no usable image bytes" };
		}
		return this.#landed(decoded, profile, "images-api");
	}

	/**
	 * V1 shape 2: the model's own file output. The prompt rides the
	 * profile-routed inference seam (the same router the conversation
	 * rides); a multimodal model's emitted payload decodes to bytes.
	 */
	async #generateViaModelEmission({ profile, prompt, sessionId, memberId }) {
		if (!this.inference) {
			return { generated: false, reason: "the model file-output path has no inference seam wired" };
		}
		const seam = typeof this.inference === "function" ? this.inference() : this.inference;
		if (!seam || typeof seam.complete !== "function") {
			return { generated: false, reason: "the model file-output path has no inference seam wired" };
		}
		try {
			const response = await seam.complete({ memberId, sessionId, messages: [{ role: "user", content: prompt.trim() }] });
			const payloads = Array.isArray(response?.images) ? response.images : [];
			for (const payload of payloads) {
				const decoded = imageBytesOf(payload) ?? imageBytesOf(payload?.image_url ?? null);
				if (decoded && decoded.bytes.byteLength > 0) return this.#landed(decoded, profile, "model-file-output");
			}
			return { generated: false, reason: "the model's answer carried no image file output" };
		} catch (cause) {
			return { generated: false, reason: `the model chat ride didn't answer (${plain(cause)})` };
		}
	}

	#landed({ bytes }, profile, via) {
		return { generated: true, bytes, via, profileId: profile._id, modelId: profile.modelId };
	}

	/**
	 * The credential law of record (the same refusal language the per-class
	 * providers carry): the endpoint store holds a REFERENCE; the resolved
	 * text rides the authorization header and nothing else — never a log
	 * line, never a refusal, never a provenance row.
	 */
	async #credentialHeaders(endpointRow) {
		if (!endpointRow.credentialRef) return {};
		const REFUSAL_SUFFIX = " — the hub admin needs to re-save the credential in LLM Settings.";
		if (!this.secrets || typeof this.secrets.findOne !== "function") {
			throw Object.assign(new Error(`The endpoint behind this profile has a stored credential the hub cannot resolve${REFUSAL_SUFFIX}`), { code: "E_IMAGE_CREDENTIAL" });
		}
		const secretRow = await this.secrets.findOne({ _id: endpointRow.credentialRef });
		if (!secretRow || typeof secretRow.credential !== "string" || secretRow.credential.length === 0) {
			throw Object.assign(new Error(`The endpoint behind this profile has a stored credential the hub cannot resolve${REFUSAL_SUFFIX}`), { code: "E_IMAGE_CREDENTIAL" });
		}
		return { authorization: `Bearer ${secretRow.credential}` };
	}
}

function describeClass(providerClass) {
	return providerClass === "native-mlx" ? "the platform's native compute class" : providerClass;
}

function plain(cause) {
	return cause?.message && typeof cause.message === "string" && cause.message.length > 0 ? cause.message : "unknown failure";
}
