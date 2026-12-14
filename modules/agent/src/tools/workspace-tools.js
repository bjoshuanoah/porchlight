import { WORKSPACE_TOOL_CONTRACT } from "@porchlight/agent-runtime";
import { parseWorkspaceFile } from "../services/workspace-parse.js";

/**
 * The workspace family's hub implementations (PORCH-190, the code-home
 * split): the runtime package declares the contract
 * (WORKSPACE_TOOL_CONTRACT — list, read, write, delete, parse, deliver);
 * the agent module implements behind it over the workspace storage seam.
 * Every run calls THIS module's WorkspaceService — the jail, the quota,
 * the audit provenance, and member scoping ride the seam, never the tool:
 * no tool family carries its own sandbox or permission logic. The owner
 * gate (`workspace`) composes at registration (registerGatedTool); the
 * member's own workspace resolves from the acting member's authority —
 * the tools simply cannot name a different member's store.
 *
 * @param {{ workspace: import("../services/workspace.service.js").WorkspaceService }} deps
 * @returns {Array<{ name: string, run: (args: object, authority: object) => Promise<unknown> }>}
 */
export function createWorkspaceTools({ workspace }) {
	if (!workspace || typeof workspace.write !== "function") {
		throw new TypeError("createWorkspaceTools: the workspace storage seam is required — no tool invents its own sandbox");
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
					return {
						...row,
						content: null,
						note: "This file is binary content — read it with workspace_parse (spreadsheets and PDFs) or deliver it to the member.",
					};
				}
				case "workspace_write": {
					const row = await workspace.write(memberId, { path: input.path, content: input.content, via: "agent-tool", session });
					return { written: true, ...row };
				}
				case "workspace_delete": {
					return workspace.delete(memberId, { path: input.path });
				}
				case "workspace_parse": {
					const { bytes, row } = workspace.read(memberId, input.path);
					const parsed = await parseWorkspaceFile({ fileName: row.name, mime: row.mime, bytes });
					return { path: row.path, parsed };
				}
				case "workspace_deliver": {
					return workspace.deliver(memberId, { path: input.path, note: input.note ?? null, session });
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
