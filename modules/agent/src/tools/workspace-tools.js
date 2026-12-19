import { WORKSPACE_TOOL_CONTRACT } from "@porchlight/agent-runtime";
import { parseWorkspaceFile } from "../services/workspace-parse.js";
import { imageOf } from "../services/image-bytes.js";

/**
 * The workspace family's hub implementations (PORCH-190, the code-home
 * split): the runtime package declares the contract
 * (WORKSPACE_TOOL_CONTRACT — list, read, write, delete, parse, deliver,
 * move);
 * the agent module implements behind it over the workspace storage seam.
 * Every run calls THIS module's WorkspaceService — the jail, the quota,
 * the audit provenance, and member scoping ride the seam, never the tool:
 * no tool family carries its own sandbox or permission logic. The owner
 * gate (`workspace`) composes at registration (registerGatedTool); the
 * member's own workspace resolves from the acting member's authority —
 * the tools simply cannot name a different member's store.
 *
 * @param {{ workspace: import("../services/workspace.service.js").WorkspaceService,
 *             projects?: () => import("../services/projects.service.js").MemberProjectsService | null }} deps
 * @returns {Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createWorkspaceTools({ workspace, projects = null }) {
	if (!workspace || typeof workspace.write !== "function") {
		throw new TypeError("createWorkspaceTools: the workspace storage seam is required — no tool invents its own sandbox");
	}

	/**
	 * PORCH-212: the agent files its material into the member's projects.
	 * The optional `project` argument names one of the member's projects;
	 * an unknown name refuses plainly (never a silent misfiling), nothing
	 * is filed without one. The resolution rides the member projects' own
	 * service seam; no hub carries an invented project store.
	 */
	async function resolveProjectForFiling(memberId, rawName) {
		const name = typeof rawName === "string" ? rawName.trim() : "";
		if (!name) return null;
		const service = typeof projects === "function" ? projects() : null;
		if (!service || typeof service.resolveForFiling !== "function") {
			throw new Error("This hub carries no projects filing yet — deliver the file without a project.");
		}
		const found = await service.resolveForFiling(memberId, name);
		if (!found) {
			throw new Error(`The member has no project named “${name}” — file the material under one of their project names of record, or deliver it without a project.`);
		}
		return found;
	}

	/** The contract descriptors of record, projected for registration. */
	const names = Object.keys(WORKSPACE_TOOL_CONTRACT.tools);

	return names.map((name) => ({
		name,
		run: async (args, authority) => {
			const memberId = authority?.memberId;
			const session = typeof authority?.sessionId === "string" ? authority.sessionId : null;
			const input = args && typeof args === "object" ? args : {};
			// Typed workspace refusals (jail, quota, parse) carry their own
			// plain language; an unexpected failure rides the loop's refusal
			// render (never a silent no-op). The member's own workspace
			// resolves from the authority — the tools never name another
			// member's store.
			switch (name) {
				case "workspace_list": {
					const { files } = workspace.list(memberId, { path: input.path ?? "" });
					return { files };
				}
				case "workspace_read": {
					const { bytes, row } = workspace.read(memberId, input.path);
					if (isTextual(bytes)) {
						return { ...row, content: bytes.subarray(0, 256 * 1024).toString("utf8"), truncated: bytes.byteLength > 256 * 1024 };
					}
					// PORCH-209 tool-sight: an image file's pixels ride the
					// result as a media row (the same { mime?, imageBase64 }
					// shape the turn's media payload carries) — the loop
					// promotes them into the turn's inference rounds, so an
					// opened image is seen, never a metadata-only receipt.
					// The magic-byte sniff of record (image-bytes.js) names
					// what the bytes actually are; a non-image binary keeps
					// the parse/deliver note below. Pixel payloads never
					// store: the loop strips media rows from the stream of
					// record before the entry lands.
					// The note of record stays honest under the declaration
					// gate (PORCH-209 round 4): the loop's gate strips the
					// promoted pixels for a non-vision profile and carries
					// NON_VISION_MEDIA_DIRECTIVE — so the note never claims
					// pixels are attached unconditionally (the live Dec 17
					// contradiction: note claimed attachment, gate delivered
					// none). The claim is conditional on exactly the fact the
					// gate decides, and the fallback line matches the
					// directive's plain family-facing language.
					const sniffed = imageOf(bytes);
					const imageMime = sniffed.mime ?? (typeof row.mime === "string" && row.mime.startsWith("image/") ? row.mime : null);
					if (imageMime) {
						return {
							...row,
							content: null,
							note: `This file is an image. Its pixels ride this turn only when your model accepts images — describe only what you can actually see, never invent, never guess at what you cannot see. If your model cannot receive images, say plainly that you cannot take a look and ask the member to describe it. When the pixels do ride this turn, record what this image shows — its path (${row.path}) and what it shows — in your notes (mode: set), text only: on later turns answer from your notes and re-read this file only when fresh pixels genuinely matter (PORCH-279: the notes are your image memory, pixels ride their turn only).`,
							media: [{ mime: imageMime, imageBase64: bytes.toString("base64") }],
						};
					}
					return {
						...row,
						content: null,
						note: "This file is binary content — read it with workspace_parse (spreadsheets and PDFs) or deliver it to the member.",
					};
				}
				case "workspace_write": {
					const project = await resolveProjectForFiling(memberId, input.project);
					const row = await workspace.write(memberId, { path: input.path, content: input.content, via: "agent-tool", session, project: project?.id ?? null });
					return { written: true, ...row, ...(project ? { filedUnder: project.name } : {}) };
				}
				case "workspace_delete": {
					// PORCH-278: the agent-attributed delete of record — the
					// tool's own via carries the agent's act into the audit
					// row and the change envelope (files and EMPTY
					// directories only; the seam refuses the rest).
					return workspace.delete(memberId, { path: input.path, via: "agent-tool", session });
				}
				case "workspace_move": {
					// The move ruling (PORCH-246): the tool names the seam's
					// move — binary-safe, atomic, metadata-preserving, both
					// paths jailed, quota-neutral, audited. Nothing else.
					return workspace.move(memberId, { path: input.path, destination: input.destination, via: "agent-tool", session });
				}
				case "workspace_parse": {
					const { bytes, row } = workspace.read(memberId, input.path);
					const parsed = await parseWorkspaceFile({ fileName: row.name, mime: row.mime, bytes });
					return { path: row.path, parsed };
				}
				case "workspace_deliver": {
					const project = await resolveProjectForFiling(memberId, input.project);
					const delivered = await workspace.deliver(memberId, { path: input.path, note: input.note ?? null, session, project: project?.id ?? null });
					return { ...delivered, ...(project ? { filedUnder: project.name } : {}) };
				}
				default:
					throw new Error(`workspace tool ${name} has no run of record`);
			}
		},
	}));
}

function isTextual(bytes) {
	const head = bytes.subarray(0, 4096);
	return !head.includes(0);
}
